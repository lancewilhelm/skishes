import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { LoginStart } from "@skishes/protocol";
import { VERSION } from "../../config.ts";

// ChatGPT sign-in as Codex and Hermes Agent do it: OpenAI's device-code flow with Codex's
// public OAuth client. Skishes keeps its own tokens and never reads Codex's.
const ISSUER = "https://auth.openai.com";
const CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
/** Refresh an access token this long before it expires. */
const REFRESH_SKEW_MS = 120_000;
const LOGIN_TIMEOUT_MS = 15 * 60_000;

/** What Skishes saves after a sign-in. The file is the only copy, so a CLI sign-in reaches a running host. */
interface SavedTokens {
  access_token: string;
  refresh_token: string;
  id_token?: string;
}

/** OpenAI's answer once the person has entered the code. */
interface DeviceCode {
  authorization_code?: string;
  code_verifier?: string;
}

export interface Credentials {
  accessToken: string;
  /** The ChatGPT workspace that the token belongs to, sent as `ChatGPT-Account-ID`. */
  accountId: string | null;
  /** Workspace region header for residency-enforced ChatGPT accounts, when present in the JWT. */
  residency?: string | null;
}

export class ChatGptAuthError extends Error {}

interface ChatGptAuthOptions {
  /** The tokens file, ~/.skishes/auth/chatgpt.json. */
  file: string;
  fetch?: typeof fetch;
  /** Seconds between polls while a person signs in. Tests set it to 0. */
  pollIntervalSeconds?: number;
  now?: () => number;
}

export class ChatGptAuth {
  private refreshing: Promise<Credentials> | null = null;
  private readonly fetch: typeof fetch;
  private readonly now: () => number;

  constructor(private readonly options: ChatGptAuthOptions) {
    this.fetch = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
  }

  signedIn(): boolean {
    return this.read() !== null;
  }

  /** The signed-in account's email address, when the ID token has one. */
  account(): string | null {
    const tokens = this.read();
    const email = tokens?.id_token ? claims(tokens.id_token).email : undefined;
    return typeof email === "string" ? email : null;
  }

  /**
   * Starts a device-code sign-in. The person opens `url` and enters `code`; `done` settles
   * when the tokens are saved or the sign-in fails.
   */
  async startLogin(): Promise<LoginStart & { code: string; done: Promise<void> }> {
    const res = await this.post(`${ISSUER}/api/accounts/deviceauth/usercode`, { client_id: CLIENT_ID });
    const device = (await res.json()) as { device_auth_id?: string; user_code?: string; interval?: string | number };
    if (!device.device_auth_id || !device.user_code) throw new ChatGptAuthError("OpenAI did not return a sign-in code.");
    const interval = this.options.pollIntervalSeconds ?? Math.max(3, Number(device.interval ?? 5));
    const done = this.finishLogin(device.device_auth_id, device.user_code, interval);
    // A caller that only shows the code may never await `done`; keep a failure from going unhandled.
    done.catch(() => {});
    return { url: `${ISSUER}/codex/device`, code: device.user_code, done };
  }

  /** A current access token, refreshed first when it is about to expire. */
  async credentials(): Promise<Credentials> {
    const tokens = this.read();
    if (!tokens) throw new ChatGptAuthError("Not signed in to ChatGPT. Sign in under Settings → Providers, or run `skishes login chatgpt`.");
    const expires = claims(tokens.access_token).exp;
    if (typeof expires === "number" && expires * 1000 - REFRESH_SKEW_MS > this.now()) return toCredentials(tokens);
    return this.refresh();
  }

  /**
   * Gets a new access token. Concurrent callers share one request, because OpenAI replaces
   * the refresh token on every refresh and a second request with the old one would fail.
   */
  refresh(): Promise<Credentials> {
    this.refreshing ??= this.doRefresh().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  private async doRefresh(): Promise<Credentials> {
    const tokens = this.read();
    if (!tokens) throw new ChatGptAuthError("Not signed in to ChatGPT.");
    const res = await this.fetch(`${ISSUER}/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: CLIENT_ID }),
    });
    if (!res.ok) {
      const reason = res.status === 429 ? "OpenAI is limiting requests. Try again in a minute." : "Sign in to ChatGPT again under Settings → Providers.";
      throw new ChatGptAuthError(`ChatGPT refused to refresh Skishes' sign-in (HTTP ${res.status}). ${reason}`);
    }
    const next = (await res.json()) as Partial<SavedTokens>;
    if (!next.access_token) throw new ChatGptAuthError("ChatGPT's token refresh returned no access token.");
    const saved: SavedTokens = {
      access_token: next.access_token,
      refresh_token: next.refresh_token || tokens.refresh_token,
      ...((next.id_token ?? tokens.id_token) ? { id_token: next.id_token ?? tokens.id_token } : {}),
    };
    this.write(saved);
    return toCredentials(saved);
  }

  private async finishLogin(deviceAuthId: string, userCode: string, intervalSeconds: number): Promise<void> {
    const deadline = this.now() + LOGIN_TIMEOUT_MS;
    let code: DeviceCode | null = null;
    while (code === null) {
      if (this.now() > deadline) throw new ChatGptAuthError("The ChatGPT sign-in timed out after 15 minutes.");
      await Bun.sleep(intervalSeconds * 1000);
      const res = await this.fetch(`${ISSUER}/api/accounts/deviceauth/token`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ device_auth_id: deviceAuthId, user_code: userCode }),
      });
      // 403 and 404 mean that the person has not finished signing in yet.
      if (res.status === 403 || res.status === 404) continue;
      if (!res.ok) throw new ChatGptAuthError(`ChatGPT sign-in failed (HTTP ${res.status}).`);
      code = (await res.json()) as DeviceCode;
    }
    if (!code.authorization_code || !code.code_verifier) throw new ChatGptAuthError("ChatGPT's sign-in answer was incomplete.");
    const res = await this.fetch(`${ISSUER}/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: code.authorization_code,
        redirect_uri: `${ISSUER}/deviceauth/callback`,
        client_id: CLIENT_ID,
        code_verifier: code.code_verifier,
      }),
    });
    if (!res.ok) throw new ChatGptAuthError(`ChatGPT sign-in failed while exchanging the code (HTTP ${res.status}).`);
    const tokens = (await res.json()) as Partial<SavedTokens>;
    if (!tokens.access_token || !tokens.refresh_token) throw new ChatGptAuthError("ChatGPT's sign-in returned no tokens.");
    this.write({ access_token: tokens.access_token, refresh_token: tokens.refresh_token, ...(tokens.id_token ? { id_token: tokens.id_token } : {}) });
  }

  private async post(url: string, body: unknown): Promise<Response> {
    const res = await this.fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (res.status === 429) throw new ChatGptAuthError("OpenAI is limiting sign-in requests. Try again in a minute.");
    if (!res.ok) throw new ChatGptAuthError(`ChatGPT sign-in could not start (HTTP ${res.status}).`);
    return res;
  }

  private read(): SavedTokens | null {
    if (!existsSync(this.options.file)) return null;
    const tokens = JSON.parse(readFileSync(this.options.file, "utf8")) as Partial<SavedTokens>;
    return tokens.access_token && tokens.refresh_token ? (tokens as SavedTokens) : null;
  }

  private write(tokens: SavedTokens): void {
    mkdirSync(dirname(this.options.file), { recursive: true, mode: 0o700 });
    // Write a new file and rename it, so a reader never sees half a file.
    const temp = `${this.options.file}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(tokens, null, 2), { mode: 0o600 });
    chmodSync(temp, 0o600);
    renameSync(temp, this.options.file);
  }
}

/**
 * Sends a request to ChatGPT's backend with the sign-in's headers, then `headers`. When ChatGPT
 * says that the token is stale (HTTP 401), it sends the request once more with a fresh token.
 */
export async function sendSignedIn(
  auth: Pick<ChatGptAuth, "credentials" | "refresh">,
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  headers: Record<string, string>,
): Promise<Response> {
  const send = (credentials: Credentials) =>
    fetchImpl(url, {
      ...init,
      headers: {
        authorization: `Bearer ${credentials.accessToken}`,
        // OpenAI asks other harnesses to name themselves instead of posing as Codex.
        originator: "skishes",
        "user-agent": `Skishes/${VERSION}`,
        ...(credentials.accountId ? { "ChatGPT-Account-ID": credentials.accountId } : {}),
        ...(credentials.residency ? { "x-openai-internal-codex-residency": credentials.residency } : {}),
        ...headers,
      },
    });
  const res = await send(await auth.credentials());
  if (res.status !== 401) return res;
  void res.body?.cancel().catch(() => {});
  return send(await auth.refresh());
}

/** The claims of a JWT, without checking its signature. Skishes only reads its own tokens. */
function claims(token: string): Record<string, unknown> {
  try {
    return JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function toCredentials(tokens: SavedTokens): Credentials {
  const auth = claims(tokens.access_token)["https://api.openai.com/auth"] as
    | {
        chatgpt_account_id?: unknown;
        chatgpt_data_residency?: unknown;
        chatgpt_compute_residency?: unknown;
      }
    | undefined;
  const residencyRaw =
    typeof auth?.chatgpt_data_residency === "string" && auth.chatgpt_data_residency.trim()
      ? auth.chatgpt_data_residency.trim()
      : typeof auth?.chatgpt_compute_residency === "string" && auth.chatgpt_compute_residency.trim()
        ? auth.chatgpt_compute_residency.trim()
        : null;
  return {
    accessToken: tokens.access_token,
    accountId: typeof auth?.chatgpt_account_id === "string" ? auth.chatgpt_account_id : null,
    residency: residencyRaw,
  };
}

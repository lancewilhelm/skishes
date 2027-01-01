import { createHash } from "node:crypto";
import {
  GOOGLE_SERVICES,
  type GoogleIntegrationStatus,
  type GoogleServiceId,
  type StartGoogleConnectResponse,
} from "@skishes/protocol";
import type { EventBus } from "../bus.ts";
import { ChatError } from "../chat.ts";
import { redactSecretHint, type SecretStore } from "../secrets.ts";
import { DEFAULT_PERSON_ID } from "../store.ts";

// The keys keep their Gmail names, because live installs already store secrets under them.
const GOOGLE_CLIENT_ID_KEY = "gmail.client_id";
const GOOGLE_CLIENT_SECRET_KEY = "gmail.client_secret";
const GOOGLE_TOKENS_KEY = "gmail.oauth_tokens";

/** The OAuth scopes that each Google service needs. A service is granted when the token has all of them. */
const GOOGLE_SERVICE_SCOPES: Record<GoogleServiceId, readonly string[]> = {
  gmail: ["https://www.googleapis.com/auth/gmail.modify", "https://www.googleapis.com/auth/gmail.send"],
  calendar: [
    "https://www.googleapis.com/auth/calendar.readonly",
    "https://www.googleapis.com/auth/calendar.events",
  ],
};

function grantedServices(scopes: readonly string[]): GoogleServiceId[] {
  return GOOGLE_SERVICES.map((service) => service.id).filter((id) =>
    GOOGLE_SERVICE_SCOPES[id].every((scope) => scopes.includes(scope)),
  );
}

function serviceName(service: GoogleServiceId): string {
  return GOOGLE_SERVICES.find((item) => item.id === service)!.name;
}

interface GoogleEndpoints {
  auth: string;
  token: string;
  /** The REST base URL of each service's API. */
  apis: Record<GoogleServiceId, string>;
  /** Gmail's base URL for uploads, which takes an email of up to 35 MB. The REST one refuses large requests. */
  gmailUpload: string;
}

/** The most that Skishes reads of one answer. An attachment of 25 MB takes about 34 MB as base64 in JSON. */
const MAX_RESPONSE_BYTES = 40 * 1024 * 1024;

/**
 * Google's endpoints, or a fake Google's when `base` is set (SKISHES_GOOGLE_API_BASE). The fake serves
 * every endpoint under one origin, with the same paths that Google uses.
 */
export function googleEndpoints(base?: string | null): GoogleEndpoints {
  if (base) {
    const root = base.replace(/\/$/, "");
    return {
      auth: `${root}/o/oauth2/v2/auth`,
      token: `${root}/token`,
      apis: { gmail: `${root}/gmail/v1/users/me`, calendar: `${root}/calendar/v3` },
      gmailUpload: `${root}/upload/gmail/v1/users/me`,
    };
  }
  return {
    auth: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    apis: {
      gmail: "https://gmail.googleapis.com/gmail/v1/users/me",
      calendar: "https://www.googleapis.com/calendar/v3",
    },
    gmailUpload: "https://gmail.googleapis.com/upload/gmail/v1/users/me",
  };
}

const STATE_TTL_MS = 15 * 60 * 1000;

interface StoredTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  scopes: string[];
  email: string | null;
  connectedAt: number;
}

interface PendingOAuthState {
  personId: string;
  codeVerifier: string;
  redirectUri: string;
  scopes: string[];
  createdAt: number;
  /** The person's connection generation when this sign-in started. */
  generation: number;
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

interface GoogleAccountOptions {
  secrets: SecretStore;
  bus: EventBus;
  getServerOrigin: () => string | null;
  fetchImpl?: FetchLike;
  endpoints?: GoogleEndpoints;
}

/**
 * A person's one Google connection: the OAuth client, the PKCE sign-in, and the stored tokens.
 * The Gmail and Calendar modules call Google through `fetchJson`, which checks that the person
 * granted that service.
 *
 * Keeps all credentials and OAuth tokens in Skishes' host-only `SecretStore`
 * (`~/.skishes/secrets.json`), never in agent workspaces or chat transcripts.
 */
export class GoogleAccount {
  readonly endpoints: GoogleEndpoints;
  private readonly pendingStates = new Map<string, PendingOAuthState>();
  private readonly fetchImpl: FetchLike;
  private readonly refreshing = new Map<string, Promise<StoredTokens>>();
  /**
   * Counts each person's connection changes (sign-in, disconnect, revoked refresh). A request
   * that started under an older generation must not write or delete that person's tokens.
   */
  private readonly generations = new Map<string, number>();

  constructor(private readonly options: GoogleAccountOptions) {
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
    this.endpoints = options.endpoints ?? googleEndpoints();
  }

  /** Computes the callback URL for OAuth redirects given an optional request origin. */
  redirectUri(origin?: string | null): string {
    const base = (origin || this.options.getServerOrigin() || "http://127.0.0.1:4280").replace(/\/$/, "");
    return `${base}/api/plugins/gmail/callback`;
  }

  private resolveClientCredentials(personId: string): {
    clientId: string | null;
    clientSecret: string | null;
    usingSharedClient: boolean;
    hasOwnCredentials: boolean;
  } {
    const ownId = this.options.secrets.getValue(GOOGLE_CLIENT_ID_KEY, personId);
    const ownSecret = this.options.secrets.getValue(GOOGLE_CLIENT_SECRET_KEY, personId);
    if (!(ownId && ownSecret) && personId !== DEFAULT_PERSON_ID) {
      const sharedId = this.options.secrets.getValue(GOOGLE_CLIENT_ID_KEY, DEFAULT_PERSON_ID);
      const sharedSecret = this.options.secrets.getValue(GOOGLE_CLIENT_SECRET_KEY, DEFAULT_PERSON_ID);
      if (sharedId && sharedSecret) {
        return {
          clientId: sharedId,
          clientSecret: sharedSecret,
          usingSharedClient: true,
          hasOwnCredentials: false,
        };
      }
    }
    return {
      clientId: ownId,
      clientSecret: ownSecret,
      usingSharedClient: false,
      hasOwnCredentials: Boolean(ownId && ownSecret),
    };
  }

  /** Safe public status for Settings UI, API, and conversational setup tools. */
  getStatus(origin?: string | null, personId = DEFAULT_PERSON_ID): GoogleIntegrationStatus {
    const creds = this.resolveClientCredentials(personId);
    const tokens = this.readTokens(personId);
    const configured = Boolean(creds.clientId && creds.clientSecret);
    const connected = Boolean(configured && tokens?.refreshToken);
    const scopes = tokens?.scopes ?? [];
    return {
      configured,
      connected,
      email: tokens?.email ?? null,
      clientIdHint: creds.clientId ? redactSecretHint(creds.clientId) : null,
      clientSecretHint: creds.clientSecret ? redactSecretHint(creds.clientSecret) : null,
      usingSharedClient: creds.usingSharedClient,
      hasOwnCredentials: creds.hasOwnCredentials,
      redirectUri: this.redirectUri(origin),
      scopes,
      services: connected ? grantedServices(scopes) : [],
      connectedAt: tokens?.connectedAt ?? null,
    };
  }

  /** Whether the person is connected and granted this service. */
  hasService(service: GoogleServiceId, personId = DEFAULT_PERSON_ID): boolean {
    return this.getStatus(undefined, personId).services.includes(service);
  }

  /** Saves Google Cloud OAuth client credentials into the host secret store. */
  saveCredentials(
    input: { clientId: string; clientSecret: string },
    origin?: string | null,
    personId = DEFAULT_PERSON_ID,
  ): GoogleIntegrationStatus {
    const clientId = input.clientId.trim();
    const clientSecret = input.clientSecret.trim();
    if (!clientId) throw new ChatError(400, "Enter your Google OAuth Client ID.");
    if (!clientSecret) throw new ChatError(400, "Enter your Google OAuth Client Secret.");

    this.options.secrets.set(
      {
        key: GOOGLE_CLIENT_ID_KEY,
        label: "Google OAuth Client ID",
        value: clientId,
        source: "settings",
      },
      personId,
    );
    this.options.secrets.set(
      {
        key: GOOGLE_CLIENT_SECRET_KEY,
        label: "Google OAuth Client Secret",
        value: clientSecret,
        source: "settings",
      },
      personId,
    );
    this.options.bus.publish({ type: "secrets.changed" }, personId);
    // When the host owner updates shared OAuth client credentials, notify everyone.
    this.options.bus.publish({ type: "integrations.changed" }, personId === DEFAULT_PERSON_ID ? null : personId);
    return this.getStatus(origin, personId);
  }

  /**
   * Starts a PKCE OAuth2 sign-in that asks for these services and returns the Google sign-in URL.
   * Google keeps the services that the person granted before (`include_granted_scopes`), so adding
   * Calendar to a Gmail connection asks for consent once more and keeps Gmail.
   */
  startConnect(
    services: readonly GoogleServiceId[],
    origin?: string | null,
    personId = DEFAULT_PERSON_ID,
  ): StartGoogleConnectResponse {
    this.pruneStates();
    if (services.length === 0) throw new ChatError(400, "Choose at least one Google service to connect.");
    const { clientId, clientSecret } = this.resolveClientCredentials(personId);
    if (!clientId || !clientSecret) {
      throw new ChatError(
        409,
        "Save your Google OAuth Client ID and Client Secret first (in Settings → Google or through Skishes' private secret card).",
      );
    }

    const state = randomBase64Url(24);
    const codeVerifier = randomBase64Url(48);
    const redirectUri = this.redirectUri(origin);
    const scopes = [...new Set(services.flatMap((service) => GOOGLE_SERVICE_SCOPES[service]))];

    this.pendingStates.set(state, {
      personId,
      codeVerifier,
      redirectUri,
      scopes,
      createdAt: Date.now(),
      generation: this.generationOf(personId),
    });

    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: scopes.join(" "),
      access_type: "offline",
      include_granted_scopes: "true",
      prompt: "consent",
      state,
      code_challenge: sha256Base64Url(codeVerifier),
      code_challenge_method: "S256",
    });
    const email = this.readTokens(personId)?.email;
    if (email) params.set("login_hint", email);

    return {
      url: `${this.endpoints.auth}?${params.toString()}`,
      redirectUri,
    };
  }

  /** Handles Google's OAuth2 callback, exchanges the code for tokens, and stores them privately. */
  /**
   * Finishes a sign-in. `signedIn` is the person whose Skishes session the returning browser
   * carries. Only the person who started the sign-in can finish it. Any other caller uses the
   * sign-in up, so that a stolen or replayed callback saves nothing.
   */
  async handleCallback(params: {
    code?: string | null;
    state?: string | null;
    error?: string | null;
    errorDescription?: string | null;
    signedIn: string | null;
  }): Promise<{ email: string | null; services: GoogleServiceId[] }> {
    this.pruneStates();
    if (params.error) {
      const detail = params.errorDescription ? `: ${params.errorDescription}` : "";
      throw new ChatError(400, `Google sign-in was cancelled or denied (${params.error}${detail}).`);
    }
    const state = params.state?.trim() ?? "";
    const code = params.code?.trim() ?? "";
    if (!state || !code) {
      throw new ChatError(400, "Missing OAuth code or state in callback.");
    }
    const pending = this.pendingStates.get(state);
    if (!pending) {
      throw new ChatError(400, "That Google sign-in session expired or was already used. Start connecting again.");
    }
    this.pendingStates.delete(state);
    if (params.signedIn !== pending.personId) {
      throw new ChatError(
        403,
        "Open the Google sign-in in a browser that is signed in to Skishes as the person who started it. Start connecting again.",
      );
    }

    const personId = pending.personId;
    const { clientId, clientSecret } = this.resolveClientCredentials(personId);
    if (!clientId || !clientSecret) {
      throw new ChatError(409, "Google OAuth credentials were removed before sign-in finished.");
    }

    const { res: tokenRes, body: tokenBody } = await this.postToken({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: pending.redirectUri,
      grant_type: "authorization_code",
      code_verifier: pending.codeVerifier,
    });
    if (!tokenRes.ok || typeof tokenBody.access_token !== "string") {
      const msg = oauthError(tokenBody, `Token exchange failed (${tokenRes.status}).`);
      throw new ChatError(502, `Google rejected the OAuth code: ${msg}`);
    }

    const existing = this.readTokens(personId);
    const refreshToken =
      typeof tokenBody.refresh_token === "string" && tokenBody.refresh_token.trim()
        ? tokenBody.refresh_token.trim()
        : existing?.refreshToken ?? "";
    if (!refreshToken) {
      throw new ChatError(
        502,
        "Google did not return a refresh token. Disconnect this app in your Google account security settings and try again.",
      );
    }

    const expiresIn = typeof tokenBody.expires_in === "number" ? tokenBody.expires_in : 3600;
    // Google lists every scope that the token carries, including earlier grants. Without that
    // list, assume that it carries what this sign-in asked for and what was granted before.
    const scopes =
      typeof tokenBody.scope === "string" && tokenBody.scope.trim()
        ? tokenBody.scope.trim().split(/\s+/)
        : [...new Set([...(existing?.scopes ?? []), ...pending.scopes])];
    const services = grantedServices(scopes);

    const email = (await this.fetchEmail(tokenBody.access_token, services)) ?? existing?.email ?? null;
    const stored: StoredTokens = {
      accessToken: tokenBody.access_token,
      refreshToken,
      expiresAt: Date.now() + expiresIn * 1000,
      scopes,
      email,
      connectedAt: Date.now(),
    };
    if (this.generationOf(personId) !== pending.generation) {
      throw new ChatError(
        409,
        "Google was disconnected or reconnected while this sign-in was finishing. Start connecting again.",
      );
    }
    this.startGeneration(personId);
    this.writeTokens(stored, personId);
    this.options.bus.publish({ type: "secrets.changed" }, personId);
    this.options.bus.publish({ type: "integrations.changed" }, personId);
    return { email, services };
  }

  /** Disconnects Google by deleting stored OAuth tokens (and optionally this person's own OAuth client credentials). */
  disconnect(clearCredentials = false, origin?: string | null, personId = DEFAULT_PERSON_ID): GoogleIntegrationStatus {
    this.startGeneration(personId);
    for (const [state, pending] of this.pendingStates) {
      if (pending.personId === personId) this.pendingStates.delete(state);
    }
    this.options.secrets.delete(GOOGLE_TOKENS_KEY, personId);
    if (clearCredentials) {
      this.options.secrets.delete(GOOGLE_CLIENT_ID_KEY, personId);
      this.options.secrets.delete(GOOGLE_CLIENT_SECRET_KEY, personId);
    }
    this.options.bus.publish({ type: "secrets.changed" }, personId);
    this.options.bus.publish(
      { type: "integrations.changed" },
      clearCredentials && personId === DEFAULT_PERSON_ID ? null : personId,
    );
    return this.getStatus(origin, personId);
  }

  /**
   * Calls one of a service's REST endpoints with the person's access token and returns the JSON
   * body. Fails without calling Google when the person has not granted that service.
   */
  fetchJson<T = Record<string, unknown>>(
    service: GoogleServiceId,
    path: string,
    init: RequestInit = {},
    personId = DEFAULT_PERSON_ID,
  ): Promise<T> {
    return this.requestJson<T>(service, `${this.endpoints.apis[service]}${path}`, init, personId);
  }

  /** Like `fetchJson`, for Gmail's upload endpoint. The caller sets the content type of the body. */
  fetchGmailUploadJson<T = Record<string, unknown>>(
    path: string,
    init: RequestInit,
    personId = DEFAULT_PERSON_ID,
  ): Promise<T> {
    return this.requestJson<T>("gmail", `${this.endpoints.gmailUpload}${path}`, init, personId);
  }

  private async requestJson<T>(
    service: GoogleServiceId,
    url: string,
    init: RequestInit,
    personId: string,
  ): Promise<T> {
    const name = serviceName(service);
    if (!this.hasService(service, personId)) {
      throw new ChatError(
        409,
        service === "gmail"
          ? "Gmail is not connected yet. Connect your Gmail account once in Settings → Google (or ask Skishes to help set up Gmail)."
          : `${name} is not connected yet. Add ${name} to your Google connection in Settings → Google.`,
      );
    }
    const token = await this.getValidAccessToken(personId);
    const res = await this.fetchImpl(url, {
      ...init,
      headers: {
        authorization: `Bearer ${token}`,
        ...(init.body ? { "content-type": "application/json" } : {}),
        ...(init.headers as Record<string, string> | undefined),
      },
    });
    if (res.status === 204) return {} as T;
    const text = await readBoundedText(res, name, init.method);
    let parsed: Record<string, unknown> = {};
    if (text) {
      try {
        parsed = JSON.parse(text) as Record<string, unknown>;
      } catch {
        // Non-JSON error body.
      }
    }
    if (!res.ok) {
      const errObj = parsed.error as Record<string, unknown> | undefined;
      const reason =
        typeof errObj?.message === "string" ? errObj.message : text.trim() || `${name} API error (${res.status}).`;
      if (res.status === 401) {
        throw new ChatError(401, `${name} sign-in expired or was revoked. Reconnect Google in Settings → Google. (${reason})`);
      }
      throw new ChatError(res.status >= 400 && res.status < 500 ? res.status : 502, `${name} API failed: ${reason}`);
    }
    return parsed as T;
  }

  private async getValidAccessToken(personId: string): Promise<string> {
    const tokens = this.readTokens(personId);
    if (!tokens) throw new ChatError(409, "Google was disconnected. Connect it again in Settings → Google.");
    if (Date.now() < tokens.expiresAt - 60_000 && tokens.accessToken) {
      return tokens.accessToken;
    }
    return (await this.refreshAccessToken(tokens, personId)).accessToken;
  }

  private async refreshAccessToken(current: StoredTokens, personId: string): Promise<StoredTokens> {
    const inflight = this.refreshing.get(personId);
    if (inflight) return inflight;
    const generation = this.generationOf(personId);
    const promise = (async () => {
      const { clientId, clientSecret } = this.resolveClientCredentials(personId);
      if (!clientId || !clientSecret) {
        throw new ChatError(409, "Google OAuth credentials are missing. Re-save them in Settings → Google.");
      }

      const { res, body } = await this.postToken({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: current.refreshToken,
        grant_type: "refresh_token",
      });
      if (this.generationOf(personId) !== generation) {
        throw new ChatError(409, "Google was disconnected or reconnected while this request was running. Try again.");
      }
      if (!res.ok || typeof body.access_token !== "string") {
        if (body.error === "invalid_grant") {
          this.startGeneration(personId);
          this.options.secrets.delete(GOOGLE_TOKENS_KEY, personId);
          this.options.bus.publish({ type: "integrations.changed" }, personId);
          throw new ChatError(
            401,
            "Your Google authorization expired or was revoked. Reconnect Google in Settings → Google.",
          );
        }
        const msg = oauthError(body, `Token refresh failed (${res.status}).`);
        throw new ChatError(502, `Could not refresh the Google token: ${msg}`);
      }

      const expiresIn = typeof body.expires_in === "number" ? body.expires_in : 3600;
      const updated: StoredTokens = {
        ...current,
        accessToken: body.access_token,
        expiresAt: Date.now() + expiresIn * 1000,
      };
      this.writeTokens(updated, personId);
      return updated;
    })();
    this.refreshing.set(personId, promise);

    try {
      return await promise;
    } finally {
      if (this.refreshing.get(personId) === promise) this.refreshing.delete(personId);
    }
  }

  /** Posts a form to Google's token endpoint, and returns the response with its JSON body. */
  private async postToken(form: Record<string, string>): Promise<{ res: Response; body: Record<string, unknown> }> {
    const res = await this.fetchImpl(this.endpoints.token, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form).toString(),
    });
    return { res, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
  }

  private generationOf(personId: string): number {
    return this.generations.get(personId) ?? 0;
  }

  /** Begins a new connection generation, so requests from the previous one cannot change tokens. */
  private startGeneration(personId: string): void {
    this.generations.set(personId, this.generationOf(personId) + 1);
    this.refreshing.delete(personId);
  }

  /** Looks up the account's address through a service that the token can read. */
  private async fetchEmail(accessToken: string, services: GoogleServiceId[]): Promise<string | null> {
    const lookup = services.includes("gmail")
      ? { url: `${this.endpoints.apis.gmail}/profile`, field: "emailAddress" }
      : services.includes("calendar")
        ? { url: `${this.endpoints.apis.calendar}/calendars/primary`, field: "id" }
        : null;
    if (!lookup) return null;
    try {
      const res = await this.fetchImpl(lookup.url, { headers: { authorization: `Bearer ${accessToken}` } });
      if (!res.ok) return null;
      const value = ((await res.json()) as Record<string, unknown>)[lookup.field];
      return typeof value === "string" && value.trim() ? value.trim() : null;
    } catch {
      return null;
    }
  }

  private readTokens(personId: string): StoredTokens | null {
    const raw = this.options.secrets.getValue(GOOGLE_TOKENS_KEY, personId);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as Partial<StoredTokens>;
      if (parsed && typeof parsed.refreshToken === "string" && parsed.refreshToken) {
        return {
          accessToken: typeof parsed.accessToken === "string" ? parsed.accessToken : "",
          refreshToken: parsed.refreshToken,
          expiresAt: typeof parsed.expiresAt === "number" ? parsed.expiresAt : 0,
          // Tokens saved before Calendar existed carry only Gmail.
          scopes: Array.isArray(parsed.scopes) ? (parsed.scopes as string[]) : [...GOOGLE_SERVICE_SCOPES.gmail],
          email: typeof parsed.email === "string" ? parsed.email : null,
          connectedAt: typeof parsed.connectedAt === "number" ? parsed.connectedAt : Date.now(),
        };
      }
    } catch {
      // Malformed token JSON treated as disconnected.
    }
    return null;
  }

  private writeTokens(tokens: StoredTokens, personId: string): void {
    this.options.secrets.set(
      {
        key: GOOGLE_TOKENS_KEY,
        label: tokens.email ? `Google OAuth (${tokens.email})` : "Google OAuth token",
        value: JSON.stringify(tokens),
        source: "oauth",
      },
      personId,
    );
  }

  private pruneStates(): void {
    const cutoff = Date.now() - STATE_TTL_MS;
    for (const [key, item] of this.pendingStates) {
      if (item.createdAt < cutoff) this.pendingStates.delete(key);
    }
  }
}

/**
 * Reads an answer as text, and stops as soon as it is larger than `MAX_RESPONSE_BYTES`. The error says when the
 * request's `method` may have changed something, so that nobody sends the same mail twice.
 */
async function readBoundedText(res: Response, name: string, method = "GET"): Promise<string> {
  const mayHaveRun = method !== "GET" && method !== "HEAD"
    ? " Google may already have completed this action, so check before you try it again."
    : "";
  const tooLarge = () =>
    new ChatError(413, `${name} sent an answer larger than ${MAX_RESPONSE_BYTES / 1024 / 1024} MB, so Skishes stopped reading it.${mayHaveRun}`);
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    if (Number(res.headers.get("content-length") ?? 0) > MAX_RESPONSE_BYTES) throw tooLarge();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) throw tooLarge();
      chunks.push(value);
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/** Google's error text from a token response, or `fallback`. */
function oauthError(body: Record<string, unknown>, fallback: string): string {
  return typeof body.error_description === "string"
    ? body.error_description
    : typeof body.error === "string"
      ? body.error
      : fallback;
}

function randomBase64Url(numBytes: number): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(numBytes))).toString("base64url");
}

function sha256Base64Url(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("base64url");
}

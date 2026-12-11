import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventBus } from "../src/bus.ts";
import { Gmail } from "../src/plugins/gmail.ts";
import { GoogleAccount } from "../src/plugins/google.ts";
import { SecretStore } from "../src/secrets.ts";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const PROFILE_URL = "https://gmail.googleapis.com/gmail/v1/users/me/profile";
const LABELS_URL = "https://gmail.googleapis.com/gmail/v1/users/me/labels";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A fake Google whose token endpoint can hold a reply until the test releases it. */
function createFakeGoogle() {
  const held: Array<{ grant: string | null; release: (res: Response) => void }> = [];
  let holdNext = false;
  let tokenCount = 0;

  const fetchImpl = async (input: string, init?: RequestInit): Promise<Response> => {
    if (input === TOKEN_URL) {
      const grant = new URLSearchParams(typeof init?.body === "string" ? init.body : "").get("grant_type");
      if (holdNext) {
        holdNext = false;
        return new Promise<Response>((release) => held.push({ grant, release }));
      }
      tokenCount++;
      return Response.json({
        access_token: `access-${tokenCount}`,
        refresh_token: `refresh-${tokenCount}`,
        expires_in: 3600,
      });
    }
    if (input === PROFILE_URL) return Response.json({ emailAddress: "alex@example.com" });
    if (input === LABELS_URL) return Response.json({ labels: [] });
    return new Response("not found", { status: 404 });
  };

  return {
    fetchImpl,
    /** Makes the next token request wait until `releaseHeld` answers it. */
    holdNextTokenRequest() {
      holdNext = true;
    },
    async waitForHeld(): Promise<string | null> {
      while (held.length === 0) await Bun.sleep(1);
      return held[0]!.grant;
    },
    releaseHeld(res: Response) {
      held.shift()!.release(res);
    },
  };
}

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "skishes-gmail-disconnect-"));
  dirs.push(dir);
  const secrets = new SecretStore(join(dir, "secrets.json"));
  const google = createFakeGoogle();
  const account = new GoogleAccount({
    secrets,
    bus: new EventBus(),
    getServerOrigin: () => "http://127.0.0.1:4280",
    fetchImpl: google.fetchImpl,
  });
  account.saveCredentials({ clientId: "client-id", clientSecret: "client-secret" });
  return { account, gmail: new Gmail(account), google, secrets };
}

function stateOf(url: string): string {
  return new URL(url).searchParams.get("state")!;
}

async function connect(account: GoogleAccount): Promise<void> {
  const { url } = account.startConnect(["gmail"]);
  await account.handleCallback({ code: "code", state: stateOf(url) });
}

/** Marks the stored access token as expired so the next Gmail call refreshes it. */
function expireAccessToken(secrets: SecretStore): void {
  const tokens = JSON.parse(secrets.getValue("gmail.oauth_tokens")!) as Record<string, unknown>;
  secrets.set({ key: "gmail.oauth_tokens", value: JSON.stringify({ ...tokens, expiresAt: 0 }), source: "oauth" });
}

describe("Gmail disconnect with requests in flight", () => {
  test("disconnect invalidates a sign-in that has not returned yet", async () => {
    const { account } = setup();
    const { url } = account.startConnect(["gmail"]);

    account.disconnect();

    await expect(account.handleCallback({ code: "code", state: stateOf(url) })).rejects.toThrow(/expired/);
    expect(account.getStatus().connected).toBe(false);
  });

  test("a sign-in that finishes after disconnect does not store tokens", async () => {
    const { account, google } = setup();
    const { url } = account.startConnect(["gmail"]);
    google.holdNextTokenRequest();
    const callback = account.handleCallback({ code: "code", state: stateOf(url) });
    expect(await google.waitForHeld()).toBe("authorization_code");

    account.disconnect();
    google.releaseHeld(Response.json({ access_token: "late-access", refresh_token: "late-refresh", expires_in: 3600 }));

    await expect(callback).rejects.toThrow(/disconnected/);
    expect(account.getStatus().connected).toBe(false);
  });

  test("a token refresh that finishes after disconnect does not reconnect Gmail", async () => {
    const { account, gmail, google, secrets } = setup();
    await connect(account);
    expireAccessToken(secrets);
    google.holdNextTokenRequest();
    const request = gmail.listLabels();
    expect(await google.waitForHeld()).toBe("refresh_token");

    account.disconnect();
    google.releaseHeld(Response.json({ access_token: "late-access", expires_in: 3600 }));

    await expect(request).rejects.toThrow(/disconnected/);
    expect(account.getStatus().connected).toBe(false);
    expect(secrets.getValue("gmail.oauth_tokens")).toBeNull();
  });

  test("a late refresh failure does not delete a newer connection", async () => {
    const { account, gmail, google, secrets } = setup();
    await connect(account);
    expireAccessToken(secrets);
    google.holdNextTokenRequest();
    const request = gmail.listLabels();
    expect(await google.waitForHeld()).toBe("refresh_token");

    account.disconnect();
    await connect(account);
    const newer = secrets.getValue("gmail.oauth_tokens");
    google.releaseHeld(Response.json({ error: "invalid_grant" }, { status: 400 }));

    await expect(request).rejects.toThrow();
    expect(account.getStatus().connected).toBe(true);
    expect(secrets.getValue("gmail.oauth_tokens")).toBe(newer);
  });

  test("a late refresh does not overwrite tokens from a newer sign-in", async () => {
    const { account, gmail, google, secrets } = setup();
    await connect(account);
    expireAccessToken(secrets);
    google.holdNextTokenRequest();
    const request = gmail.listLabels();
    expect(await google.waitForHeld()).toBe("refresh_token");

    await connect(account);
    const newer = secrets.getValue("gmail.oauth_tokens");
    google.releaseHeld(Response.json({ access_token: "late-access", expires_in: 3600 }));

    await expect(request).rejects.toThrow();
    expect(secrets.getValue("gmail.oauth_tokens")).toBe(newer);
    // The newer connection still works.
    await expect(gmail.listLabels()).resolves.toEqual([]);
  });
});

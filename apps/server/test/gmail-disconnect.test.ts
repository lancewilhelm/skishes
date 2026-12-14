import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { EventBus } from "../src/bus.ts";
import { Gmail } from "../src/plugins/gmail.ts";
import { GoogleAccount } from "../src/plugins/google.ts";
import { SecretStore } from "../src/secrets.ts";
import { testHosts } from "./fixtures/test-app.ts";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const PROFILE_URL = "https://gmail.googleapis.com/gmail/v1/users/me/profile";
const LABELS_URL = "https://gmail.googleapis.com/gmail/v1/users/me/labels";

const { tempHome } = testHosts();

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
    /** How many token requests Google answered. */
    get tokenRequests() {
      return tokenCount;
    },
  };
}

function setup() {
  const dir = tempHome();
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
  await account.handleCallback({ code: "code", state: stateOf(url), signedIn: "default" });
}

/**
 * Connects Gmail and marks the stored access token as expired, then starts a Gmail call whose token
 * refresh the fake Google holds.
 */
async function heldRefresh() {
  const context = setup();
  await connect(context.account);
  const tokens = JSON.parse(context.secrets.getValue("gmail.oauth_tokens")!) as Record<string, unknown>;
  context.secrets.set({ key: "gmail.oauth_tokens", value: JSON.stringify({ ...tokens, expiresAt: 0 }), source: "oauth" });
  context.google.holdNextTokenRequest();
  const request = context.gmail.listLabels();
  expect(await context.google.waitForHeld()).toBe("refresh_token");
  return { ...context, request };
}

describe("Google sign-in callback", () => {
  test("only the person who started a sign-in can finish it, and any other attempt uses it up", async () => {
    for (const signedIn of [null, "someone-else"]) {
      const { account, google, secrets } = setup();
      const { url } = account.startConnect(["gmail"]);
      await expect(account.handleCallback({ code: "code", state: stateOf(url), signedIn })).rejects.toThrow(/signed in to Skishes as the person/);
      // The right person cannot finish it afterwards either, so a replay saves nothing.
      await expect(account.handleCallback({ code: "code", state: stateOf(url), signedIn: "default" })).rejects.toThrow(/expired/);
      expect(google.tokenRequests).toBe(0);
      expect(secrets.getValue("gmail.oauth_tokens")).toBeNull();
      expect(account.getStatus().connected).toBe(false);
    }
  });
});

describe("Gmail disconnect with requests in flight", () => {
  test("disconnect invalidates a sign-in that has not returned yet", async () => {
    const { account } = setup();
    const { url } = account.startConnect(["gmail"]);

    account.disconnect();

    await expect(account.handleCallback({ code: "code", state: stateOf(url), signedIn: "default" })).rejects.toThrow(/expired/);
    expect(account.getStatus().connected).toBe(false);
  });

  test("a sign-in that finishes after disconnect does not store tokens", async () => {
    const { account, google } = setup();
    const { url } = account.startConnect(["gmail"]);
    google.holdNextTokenRequest();
    const callback = account.handleCallback({ code: "code", state: stateOf(url), signedIn: "default" });
    expect(await google.waitForHeld()).toBe("authorization_code");

    account.disconnect();
    google.releaseHeld(Response.json({ access_token: "late-access", refresh_token: "late-refresh", expires_in: 3600 }));

    await expect(callback).rejects.toThrow(/disconnected/);
    expect(account.getStatus().connected).toBe(false);
  });

  test("a token refresh that finishes after disconnect does not reconnect Gmail", async () => {
    const { account, google, secrets, request } = await heldRefresh();

    account.disconnect();
    google.releaseHeld(Response.json({ access_token: "late-access", expires_in: 3600 }));

    await expect(request).rejects.toThrow(/disconnected/);
    expect(account.getStatus().connected).toBe(false);
    expect(secrets.getValue("gmail.oauth_tokens")).toBeNull();
  });

  test("a late refresh failure does not delete a newer connection", async () => {
    const { account, google, secrets, request } = await heldRefresh();

    account.disconnect();
    await connect(account);
    const newer = secrets.getValue("gmail.oauth_tokens");
    google.releaseHeld(Response.json({ error: "invalid_grant" }, { status: 400 }));

    await expect(request).rejects.toThrow();
    expect(account.getStatus().connected).toBe(true);
    expect(secrets.getValue("gmail.oauth_tokens")).toBe(newer);
  });

  test("a late refresh does not overwrite tokens from a newer sign-in", async () => {
    const { account, gmail, google, secrets, request } = await heldRefresh();

    await connect(account);
    const newer = secrets.getValue("gmail.oauth_tokens");
    google.releaseHeld(Response.json({ access_token: "late-access", expires_in: 3600 }));

    await expect(request).rejects.toThrow();
    expect(secrets.getValue("gmail.oauth_tokens")).toBe(newer);
    // The newer connection still works.
    await expect(gmail.listLabels()).resolves.toEqual([]);
  });
});

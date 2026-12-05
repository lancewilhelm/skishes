import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChatGptLoopAdapter } from "../src/harness/chatgpt/adapter.ts";
import { ChatGptAuth } from "../src/harness/chatgpt/auth.ts";
import type { HarnessEvent, TurnRequest } from "../src/harness/types.ts";
import { Store } from "../src/store.ts";

/** A JWT with the claims that Staf reads. The signature is never checked. */
function jwt(claims: Record<string, unknown>): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "none" })}.${part(claims)}.sig`;
}

const hourFromNow = () => Math.floor(Date.now() / 1000) + 3600;
const accessToken = (exp = hourFromNow()) => jwt({ exp, "https://api.openai.com/auth": { chatgpt_account_id: "acct-1" } });

function sse(events: unknown[]): Response {
  return new Response(events.map((event) => `event: x\ndata: ${JSON.stringify(event)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}

/** OpenAI's sign-in and ChatGPT's Codex endpoint, answering from a script. */
function fakeOpenAi(handlers: Record<string, (body: any, call: number, headers: Headers) => Response>) {
  const calls: Array<{ path: string; body: any; headers: Headers }> = [];
  const fake = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const path = url.pathname + url.search;
    const raw = typeof init?.body === "string" ? init.body : init?.body ? String(init.body) : "";
    const body = raw.startsWith("{") ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw));
    const headers = new Headers(init?.headers);
    const key = Object.keys(handlers).find((prefix) => path.startsWith(prefix));
    if (!key) throw new Error(`Unexpected request to ${path}`);
    calls.push({ path, body, headers });
    return handlers[key]!(body, calls.filter((call) => call.path.startsWith(key)).length, headers);
  }) as typeof fetch;
  return { fetch: fake, calls };
}

function setup(handlers: Parameters<typeof fakeOpenAi>[0], tokens: Record<string, string> | null = {
  access_token: accessToken(),
  refresh_token: "refresh-1",
  id_token: jwt({ email: "sam@example.com" }),
}) {
  const dir = mkdtempSync(join(tmpdir(), "staf-chatgpt-"));
  const file = join(dir, "auth", "chatgpt.json");
  if (tokens) {
    mkdirSync(join(dir, "auth"));
    writeFileSync(file, JSON.stringify(tokens));
  }
  const openai = fakeOpenAi(handlers);
  const auth = new ChatGptAuth({ file, fetch: openai.fetch, pollIntervalSeconds: 0 });
  const store = new Store(join(dir, "staf.db"));
  const adapter = new ChatGptLoopAdapter({ auth, history: store, fetch: openai.fetch });
  return { adapter, auth, store, file, calls: openai.calls };
}

function turn(overrides: Partial<TurnRequest> = {}) {
  const events: HarnessEvent[] = [];
  const request: TurnRequest = {
    sessionId: null,
    cwd: "/tmp/agent",
    access: { network: true, harnessApps: [], writableFolders: [] },
    instructions: "Be brief.",
    model: "gpt-test",
    effort: null,
    fast: false,
    input: "What's for dinner?",
    signal: new AbortController().signal,
    emit: (event) => events.push(event),
    ...overrides,
  };
  return { request, events };
}

const answer = (text: string, reasoning = "Checked the pantry.") => [
  { type: "response.output_item.added", item: { type: "reasoning", id: "rs_1" } },
  { type: "response.reasoning_summary_text.delta", item_id: "rs_1", delta: reasoning },
  { type: "response.output_item.done", item: { type: "reasoning", id: "rs_1", encrypted_content: "secret", summary: [] } },
  { type: "response.output_text.delta", delta: text.slice(0, 4) },
  { type: "response.output_text.delta", delta: text.slice(4) },
  { type: "response.output_item.done", item: { type: "message", role: "assistant", content: [{ type: "output_text", text }] } },
  {
    type: "response.completed",
    response: { model: "gpt-test", usage: { input_tokens: 10, output_tokens: 5, input_tokens_details: { cached_tokens: 2 }, output_tokens_details: { reasoning_tokens: 3 } } },
  },
];

describe("ChatGPT sign-in", () => {
  test("signs in with a device code and saves the tokens privately", async () => {
    const { auth, file } = setup(
      {
        "/api/accounts/deviceauth/usercode": () => Response.json({ device_auth_id: "dev-1", user_code: "ABCD-1234", interval: "5" }),
        // The first poll comes before the person has finished.
        "/api/accounts/deviceauth/token": (_body, call) =>
          call === 1 ? new Response(null, { status: 403 }) : Response.json({ authorization_code: "code-1", code_verifier: "verifier-1" }),
        "/oauth/token": (body) => {
          expect(body).toMatchObject({ grant_type: "authorization_code", code: "code-1", code_verifier: "verifier-1" });
          return Response.json({ access_token: accessToken(), refresh_token: "refresh-1", id_token: jwt({ email: "sam@example.com" }) });
        },
      },
      null,
    );
    expect(auth.signedIn()).toBe(false);

    const { url, code, done } = await auth.startLogin();
    expect({ url, code }).toEqual({ url: "https://auth.openai.com/codex/device", code: "ABCD-1234" });
    await done;

    expect(auth.signedIn()).toBe(true);
    expect(auth.account()).toBe("sam@example.com");
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  test("refreshes an expiring token once for concurrent turns and keeps the new refresh token", async () => {
    const { auth, file, calls } = setup(
      { "/oauth/token": () => Response.json({ access_token: accessToken(), refresh_token: "refresh-2" }) },
      { access_token: accessToken(Math.floor(Date.now() / 1000) + 30), refresh_token: "refresh-1" },
    );

    const [a, b] = await Promise.all([auth.credentials(), auth.credentials()]);

    expect(calls.filter((call) => call.path === "/oauth/token")).toHaveLength(1);
    expect(a).toEqual(b);
    expect(a.accountId).toBe("acct-1");
    expect(JSON.parse(readFileSync(file, "utf8")).refresh_token).toBe("refresh-2");
  });
});

describe("Staf's agent loop on ChatGPT", () => {
  test("streams the answer and its reasoning, then replays the whole history on the next turn", async () => {
    const { adapter, calls } = setup({
      "/backend-api/codex/responses": (_body, call) => sse(call === 1 ? answer("Fried rice.") : answer("With scallions.")),
    });

    const first = turn();
    const outcome = await adapter.runTurn(first.request);
    expect(outcome).toMatchObject({
      status: "completed",
      report: { resolvedModel: "gpt-test", usage: { inputTokens: 10, outputTokens: 5, cachedInputTokens: 2, reasoningTokens: 3 } },
    });
    const session = first.events.find((event) => event.type === "session");
    expect(session).toBeDefined();
    const text = first.events.flatMap((event) => (event.type === "text" ? [event.text] : [])).join("");
    expect(text).toBe("Fried rice.");
    const steps = first.events.flatMap((event) => (event.type === "activity" ? [event.activity] : []));
    expect(steps.at(-1)).toMatchObject({ id: "rs_1", kind: "reasoning", status: "done", detail: "Checked the pantry." });

    const request = calls[0]!;
    expect(request.headers.get("originator")).toBe("staf");
    expect(request.headers.get("ChatGPT-Account-ID")).toBe("acct-1");
    expect(request.body).toMatchObject({ model: "gpt-test", instructions: "Be brief.", store: false, stream: true });

    const second = turn({ sessionId: (session as { sessionId: string }).sessionId, input: "Anything green?" });
    await adapter.runTurn(second.request);
    expect(second.events.some((event) => event.type === "session")).toBe(false);
    const replayed = calls[1]!.body.input as Array<{ type: string; role?: string; encrypted_content?: string }>;
    expect(replayed.map((item) => item.role ?? item.type)).toEqual(["user", "reasoning", "assistant", "user"]);
    expect(replayed[1]!.encrypted_content).toBe("secret");
  });

  test("retries once with a fresh token when ChatGPT rejects the old one", async () => {
    const { adapter, calls } = setup({
      "/oauth/token": () => Response.json({ access_token: accessToken(), refresh_token: "refresh-2" }),
      "/backend-api/codex/responses": (_body, call) => (call === 1 ? new Response("expired", { status: 401 }) : sse(answer("Hi."))),
    });

    const { request } = turn();
    expect((await adapter.runTurn(request)).status).toBe("completed");
    expect(calls.map((call) => call.path)).toEqual(["/backend-api/codex/responses", "/oauth/token", "/backend-api/codex/responses"]);
  });

  test("starts over with the conversation as text when the saved session is gone", async () => {
    const { adapter, calls } = setup({ "/backend-api/codex/responses": () => sse(answer("Hi.")) });

    const { request, events } = turn({ sessionId: "gone", inputWithHistory: "Earlier: hello\n\nNow: what's for dinner?" });
    const outcome = await adapter.runTurn(request);

    expect(outcome).toMatchObject({ status: "completed", report: { sessionAction: "recovered" } });
    expect(events.some((event) => event.type === "session")).toBe(true);
    expect(calls[0]!.body.input).toEqual([
      { type: "message", role: "user", content: [{ type: "input_text", text: "Earlier: hello\n\nNow: what's for dinner?" }] },
    ]);
  });

  test("reports ChatGPT's usage limit as a failed turn, and deleting the session forgets it", async () => {
    const { adapter, store } = setup({
      "/backend-api/codex/responses": () => Response.json({ detail: "Try again at 5 PM." }, { status: 429 }),
    });

    const { request, events } = turn();
    const outcome = await adapter.runTurn(request);
    expect(outcome).toMatchObject({ status: "failed", error: "ChatGPT's usage limit is reached. Try again at 5 PM." });

    const sessionId = (events.find((event) => event.type === "session") as { sessionId: string }).sessionId;
    expect(store.loopItems(sessionId)).toHaveLength(1);
    await adapter.deleteSession(sessionId);
    expect(store.loopItems(sessionId)).toEqual([]);
  });

  test("lists the models that ChatGPT shows, with their reasoning levels and fast mode", async () => {
    const { adapter, calls } = setup({
      "/backend-api/codex/models": () =>
        Response.json({
          models: [
            { slug: "gpt-b", display_name: "GPT B", visibility: "list", priority: 2, supported_reasoning_levels: [{ effort: "low" }] },
            { slug: "hidden", visibility: "hide", priority: 0 },
            {
              slug: "gpt-a",
              display_name: "GPT A",
              visibility: "list",
              priority: 1,
              default_reasoning_level: "low",
              supported_reasoning_levels: [{ effort: "low" }, { effort: "high" }],
              service_tiers: [{ id: "priority", description: "2x speed" }],
            },
          ],
        }),
    });

    expect(await adapter.listModels()).toEqual([
      { id: "gpt-a", name: "GPT A", isDefault: true, efforts: ["low", "high"], defaultEffort: "low", fast: true, fastNote: "2x speed" },
      { id: "gpt-b", name: "GPT B" },
    ]);
    expect(calls[0]!.path).toBe("/backend-api/codex/models?client_version=99.0.0");
  });
});

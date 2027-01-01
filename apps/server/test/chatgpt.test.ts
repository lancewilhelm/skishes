import { Database } from "bun:sqlite";
import { describe, expect, setSystemTime, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ALL_BUILT_IN_TOOLS } from "@skishes/protocol";
import {
  ChatGptLoopAdapter,
  classifyHttpFailure,
  contextFullnessCue,
  prepareProviderSwitchHistory,
  ProviderHttpError,
} from "../src/harness/chatgpt/adapter.ts";
import { ChatGptAuth } from "../src/harness/chatgpt/auth.ts";
import type { WebSearch } from "../src/web/web.ts";
import { fakeWeb } from "./fixtures/web-search.ts";
import { describeCall, runTool } from "../src/harness/chatgpt/tools.ts";
import { describeSkishesTool, reasoningTitle } from "../src/harness/activities.ts";
import type { HarnessEvent, TurnRequest } from "../src/harness/types.ts";
import { DEFAULT_DOCUMENT_LIMITS, documentReference, inputWithDocuments, MAX_DOCUMENT_BYTES, OMITTED_DOCUMENT_NOTE } from "../src/harness/chatgpt/documents.ts";
import { Store } from "../src/store.ts";
import { MAX_VAULT_FILES_BYTES, VaultFiles } from "../src/vault-files.ts";
import { TEST_SCRIPT_RUNNER } from "./fixtures/script-runner.ts";
import { testHosts } from "./fixtures/test-app.ts";

const { defer, start, tempHome } = testHosts();
const CONFINED = TEST_SCRIPT_RUNNER.kind === "mac-sandbox" || TEST_SCRIPT_RUNNER.kind === "bubblewrap";

/** A JWT with the claims that Skishes reads. The signature is never checked. */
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
function fakeOpenAi(handlers: Record<string, (body: any, call: number, headers: Headers) => Response | Promise<Response>>) {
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
    return await handlers[key]!(body, calls.filter((call) => call.path.startsWith(key)).length, headers);
  }) as typeof fetch;
  return { fetch: fake, calls };
}

function setup(
  handlers: Parameters<typeof fakeOpenAi>[0],
  tokens: Record<string, string> | null = {
    access_token: accessToken(),
    refresh_token: "refresh-1",
    id_token: jwt({ email: "sam@example.com" }),
  },
  options: { sleep?: (ms: number, signal: AbortSignal) => Promise<void>; web?: WebSearch } = {},
) {
  const dir = tempHome();
  const file = join(dir, "auth", "chatgpt.json");
  if (tokens) {
    mkdirSync(join(dir, "auth"));
    writeFileSync(file, JSON.stringify(tokens));
  }
  const openai = fakeOpenAi(handlers);
  const auth = new ChatGptAuth({ file, fetch: openai.fetch, pollIntervalSeconds: 0 });
  const store = new Store(join(dir, "skishes.db"));
  defer(() => store.close());
  const adapter = new ChatGptLoopAdapter({
    auth,
    history: store,
    fetch: openai.fetch,
    sandbox: TEST_SCRIPT_RUNNER,
    ...(options.sleep ? { sleep: options.sleep } : {}),
    ...(options.web ? { web: options.web } : {}),
  });
  return { adapter, auth, store, file, dir, calls: openai.calls };
}

/** A new agent folder with its workspace, as Skishes lays it out. */
function agentWorkspace(): string {
  const workspace = join(realpathSync(mkdtempSync(join(tmpdir(), "skishes-agent-"))), "workspace");
  mkdirSync(workspace);
  return workspace;
}

function turn(overrides: Partial<TurnRequest> = {}) {
  const events: HarnessEvent[] = [];
  const request: TurnRequest = {
    sessionId: null,
    cwd: agentWorkspace(),
    access: { hostCommands: false, network: true, builtInTools: ALL_BUILT_IN_TOOLS, writableFolders: [] },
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

describe("Skishes' agent loop on ChatGPT", () => {
  test("replays a compacted window without dropping a call whose result still needs it", async () => {
    const checkpoint = { type: "compaction", id: "cmp_1", encrypted_content: "encrypted-window" };
    const betweenCallAndResult = { ...checkpoint, id: "cmp_2" };
    const { adapter, store, calls } = setup({
      "/backend-api/codex/models": () => Response.json({
        models: [{ slug: "gpt-test", visibility: "list", context_window: 20_000, auto_compact_token_limit: 18_000 }],
      }),
      "/backend-api/codex/responses": (_body, sequence) => {
        if (sequence !== 2) return sse(answer(sequence === 1 ? "Earlier answer." : "Still on track."));
        const events = callTool("read_file", { path: "note.txt" }, "kept-call");
        return sse([
          { type: "response.output_item.done", item: checkpoint },
          ...events.slice(0, -1),
          { type: "response.output_item.done", item: betweenCallAndResult },
          events.at(-1),
        ]);
      },
    });

    const initial = turn({ input: "Earlier message that gets compacted." });
    await adapter.runTurn(initial.request);
    const session = initial.events.find((event) => event.type === "session");
    if (!session) throw new Error("The first turn did not start a session.");

    const workspace = agentWorkspace();
    writeFileSync(join(workspace, "note.txt"), "Note from the tool.");
    const second = turn({ sessionId: session.sessionId, cwd: workspace, input: "Read the note." });
    expect((await adapter.runTurn(second.request)).status).toBe("completed");
    const responses = calls.filter((call) => call.path.endsWith("/responses"));
    expect(responses[1]?.body.context_management).toEqual([{ type: "compaction", compact_threshold: 16_000 }]);
    expect(responses[2]?.body.input[0]).toEqual(checkpoint);
    expect(responses[2]?.body.input).toContainEqual(expect.objectContaining({ type: "function_call", call_id: "kept-call" }));
    expect(responses[2]?.body.input).toContainEqual(expect.objectContaining({
      type: "function_call_output", call_id: "kept-call", output: expect.stringContaining("Note from the tool."),
    }));
    expect(second.events).toContainEqual({
      type: "activity", activity: expect.objectContaining({ title: "Compacted earlier context" }),
    });

    const saved = store.loopItems(session.sessionId);
    expect(saved[0]).toEqual(checkpoint);
    expect(JSON.stringify(saved)).not.toContain("Earlier message that gets compacted");
    await adapter.runTurn(turn({ sessionId: session.sessionId, input: "What was the note?" }).request);
    const followUp = calls.filter((call) => call.path.endsWith("/responses")).at(-1)?.body.input;
    expect(followUp?.slice(0, -1)).toEqual(saved);
  });

  test("sends attached images as pixels and replays them from the attachment store", async () => {
    const { adapter, store, dir, calls } = setup({
      "/backend-api/codex/responses": () => sse(answer("I see the image.")),
    });
    const { app, client } = start({ harnesses: [adapter] }, join(dir, "host"));
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMB/6X9mioAAAAASUVORK5CYII=";
    const thread = await client.createThread({ harness: "chatgpt", model: "gpt-test" });
    const image = await client.uploadAttachment(
      thread.id, new Blob([Buffer.from(png, "base64")], { type: "image/png" }), "fixture.png",
    );
    const text = await client.uploadAttachment(thread.id, new Blob(["hello"], { type: "text/plain" }), "fixture.txt");
    await client.sendMessage(thread.id, "Describe the image.", [image.id, text.id]);
    await app.chat.waitForThread(thread.id);
    await client.sendMessage(thread.id, "Can you still see it?");
    await app.chat.waitForThread(thread.id);

    const imagePart = { type: "input_image", image_url: `data:image/png;base64,${png}`, detail: "auto" };
    for (const request of calls) {
      expect(request.body.input[0].content).toEqual([
        expect.objectContaining({ type: "input_text", text: expect.stringContaining("fixture.txt") }),
        { type: "input_text", text: expect.stringMatching(/^\[Skishes: sent on /) },
        imagePart,
      ]);
    }
    expect(calls).toHaveLength(2);
    const sessionId = app.store.getThread(thread.id)?.sessionId ?? "";
    const history = JSON.stringify(store.loopItems(sessionId));
    expect(history).toContain(image.id);
    expect(history).not.toContain(png);
  });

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
    expect(request.headers.get("originator")).toBe("skishes");
    expect(request.headers.get("ChatGPT-Account-ID")).toBe("acct-1");
    expect(request.body).toMatchObject({ model: "gpt-test", store: false, stream: true });
    expect(request.body.instructions).toStartWith("Be brief.\n\n# Your computer");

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

  test("reports the last model request separately from usage summed across tool calls", async () => {
    const { adapter, calls } = setup({
      "/backend-api/codex/models": () => Response.json({ models: [{ slug: "gpt-test", visibility: "list", context_window: 1_000 }] }),
      "/backend-api/codex/responses": (_body, call) => sse(call === 1 ? callTool("list_files", { path: "." }) : answer("Done.")),
    });
    const outcome = await adapter.runTurn(turn({ input: "Café" }).request);
    const body = calls.at(-1)!.body;
    if (!Array.isArray(body.input)) throw new Error("Expected model input items.");
    const [turnInput, ...conversation] = body.input;
    expect(conversation).toContainEqual(expect.objectContaining({ type: "function_call_output" }));
    const jsonBytes = (part: unknown) => Buffer.byteLength(JSON.stringify(part));
    expect(outcome).toMatchObject({
      status: "completed",
      report: {
        turns: 2,
        usage: { inputTokens: 20, outputTokens: 10, contextTokens: 15, contextWindow: 1_000 },
        lastModelRequest: {
          usage: { inputTokens: 10, outputTokens: 5, cachedInputTokens: 2, reasoningTokens: 3 },
          contextWindow: 1_000,
          bodyBytes: {
            instructions: jsonBytes(body.instructions),
            turnInput: jsonBytes(turnInput),
            conversation: jsonBytes(conversation),
            tools: jsonBytes(body.tools),
          },
        },
      },
    });
  });

  test("shows tool definitions that the model loaded apart from other tool results", async () => {
    const { adapter } = setup({
      "/backend-api/codex/responses": (_body, call) =>
        sse(call === 1 ? callTool("load_tools", { groups: ["images"] }) : call === 2 ? callTool("list_files", { path: "." }) : answer("Done.")),
    });
    const memory = "## Memory\n- Prefers metric units.";
    const outcome = await adapter.runTurn(turn({
      instructions: `Be brief.\n\n${memory}`,
      instructionParts: { memory: Buffer.byteLength(memory), skills: 0 },
      skishesTools: {
        run: { personId: "default", agentId: "default", threadId: "t1", messageId: "m1", trigger: "chat", taskId: null },
        list: () => [{ name: "image_generate", description: "Draws.", inputSchema: { type: "object", properties: {} } }],
        call: async () => ({ kind: "success", data: {} }),
      },
    }).request);
    if (outcome.status !== "completed") throw new Error("Expected a completed turn.");
    const composition = outcome.report!.lastModelRequest!.composition!;
    expect(composition.parts.map((part) => part.kind)).toEqual(["instructions", "memory", "tools", "loadedTools", "messages", "toolResults", "message"]);
    expect(composition.parts.reduce((sum, part) => sum + part.tokens, 0)).toBe(10);
  });

  test("keeps final request counts absent when only an earlier tool round reported them", async () => {
    const { adapter } = setup({
      "/backend-api/codex/responses": (_body, call) => sse(call === 1 ? callTool("list_files", { path: "." }) : [
        ...answer("Done.").slice(0, -1),
        { type: "response.completed", response: { model: "gpt-test" } },
      ]),
    });
    const outcome = await adapter.runTurn(turn().request);
    expect(outcome).toMatchObject({
      status: "completed",
      report: {
        usage: { inputTokens: 10, outputTokens: 5 },
        lastModelRequest: { bodyBytes: { conversation: expect.any(Number) } },
      },
    });
    if (outcome.status !== "completed") throw new Error("Expected a completed turn.");
    expect(outcome.report?.lastModelRequest).not.toHaveProperty("usage");
  });

  test("completes one request without tools or a session, for a summary", async () => {
    const { adapter, calls, store } = setup({
      "/backend-api/codex/responses": () => sse(answer("  The person likes fried rice.  ")),
    });
    const text = await adapter.complete({
      model: "gpt-test",
      instructions: "Summarize.",
      input: "<conversation>…</conversation>",
      signal: new AbortController().signal,
    });
    expect(text).toBe("The person likes fried rice.");
    const body = calls[0]!.body;
    expect(body).toMatchObject({ model: "gpt-test", instructions: "Summarize.", tools: [], store: false });
    expect(body.tool_choice).toBeUndefined();
    expect(body.input).toEqual([{ type: "message", role: "user", content: [{ type: "input_text", text: "<conversation>…</conversation>" }] }]);
    expect(store.loopItems(calls[0]!.headers.get("session_id")!)).toEqual([]);
  });
});

/** A response in which the model says something and then calls one tool. */
const callTool = (name: string, args: unknown, id = "call_1") => [
  { type: "response.output_item.added", item: { type: "message", role: "assistant" } },
  { type: "response.output_text.delta", delta: "Let me check." },
  { type: "response.output_item.done", item: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Let me check." }] } },
  { type: "response.output_item.added", item: { type: "function_call", call_id: id, name } },
  { type: "response.output_item.done", item: { type: "function_call", call_id: id, name, arguments: JSON.stringify(args) } },
  { type: "response.completed", response: { model: "gpt-test", usage: { input_tokens: 10, output_tokens: 5 } } },
];

/** Runs a turn in which the model calls the given tools in order, then answers. Returns each tool's output. */
async function runTools(calls: Array<[string, unknown]>, overrides: Partial<TurnRequest> = {}) {
  const { adapter, calls: requests } = setup({
    "/backend-api/codex/responses": (_body, call) => sse(call <= calls.length ? callTool(...calls[call - 1]!, `call_${call}`) : answer("Done.")),
  });
  const { request, events } = turn(overrides);
  const outcome = await adapter.runTurn(request);
  const last = requests.at(-1)!.body.input as Array<{ type: string; output?: string }>;
  const outputs = last.filter((item) => item.type === "function_call_output").map((item) => item.output!);
  return { outcome, events, outputs, request, requests };
}

describe("a private Skish's turn", () => {
  /** The files of a private Skish whose vault is open. */
  function openVaultFiles(): VaultFiles {
    const store = new Store(join(tempHome(), "skishes.db"));
    defer(() => store.close());
    store.setLocked("default", "journal", true);
    store.attachVault("default", "journal", new Database(":memory:", { strict: true }));
    return new VaultFiles(store, { personId: "default", agentId: "journal" });
  }

  test("keeps the files that it writes in the vault, and offers no commands", async () => {
    const workspace = agentWorkspace();
    const vaultFiles = openVaultFiles();
    const { outputs, requests } = await runTools([
      ["write_file", { path: "journal/monday.md", content: "Dear diary\nRain today\n" }],
      ["patch", { path: "~/journal/monday.md", old_string: "Rain", new_string: "Sun" }],
      // A Skish that moved in may remember the full path of its old workspace.
      ["read_file", { path: join(workspace, "journal/monday.md") }],
      ["read_file", { path: "." }],
      ["search_files", { pattern: "sun", path: "journal" }],
      ["search_files", { pattern: "Sun" }],
      ["search_files", { pattern: "*.md", target: "files" }],
      ["terminal", { command: "echo secret > diary.txt" }],
      ["read_file", { path: "/etc/hosts" }],
      ["write_file", { path: "../escape.md", content: "x" }],
      ["write_file", { path: "journal", content: "x" }],
      ["read_file", { path: "tuesday.md" }],
    ], { cwd: workspace, vaultFiles });

    expect(outputs.slice(0, 7)).toEqual([
      "Wrote 22 bytes to journal/monday.md.",
      "Replaced 1 occurrence in journal/monday.md.",
      "1|Dear diary\n2|Sun today",
      "journal/",
      "No matches.",
      "journal/monday.md:2:Sun today",
      "journal/monday.md",
    ]);
    expect(outputs[7]).toContain("not available in a private Skish");
    expect(outputs[8]).toContain("outside your files");
    expect(outputs[9]).toContain('cannot contain ".."');
    expect(outputs[10]).toContain("cannot also be a folder");
    expect(outputs[11]).toBe("Error: tuesday.md does not exist.");
    expect(vaultFiles.list().map((file) => file.path)).toEqual(["journal/monday.md"]);
    expect(readdirSync(workspace)).toEqual([]);

    const body = requests[0]!.body as { instructions: string; tools: Array<{ name: string }> };
    expect(body.tools.map((tool) => tool.name)).toContain("write_file");
    expect(body.tools.map((tool) => tool.name)).not.toContain("terminal");
    expect(body.instructions).toContain("# Your files");
  });

  test("deletes and moves files and folders in the vault, without replacing any or deleting a folder by mistake", async () => {
    const vaultFiles = openVaultFiles();
    for (const path of ["journal/mon.md", "journal/old/sun.md", "journals.md", "draft.md"]) vaultFiles.write(path, path);
    const { outputs, requests } = await runTools([
      ["delete_file", { path: "draft.md" }],
      ["delete_file", { path: "draft.md" }],
      ["delete_file", { path: "journal" }],
      ["delete_file", { path: ".", recursive: true }],
      ["move_file", { path: "journal", new_path: "diary/2026" }],
      ["move_file", { path: "journals.md", new_path: "diary/2026/mon.md" }],
      ["move_file", { path: "diary", new_path: "diary/inner" }],
      ["move_file", { path: "journals.md", new_path: "Journals.md" }],
      ["delete_file", { path: "diary/2026/old", recursive: true }],
    ], { vaultFiles });
    expect(outputs).toEqual([
      "Deleted draft.md.",
      "Error: That file or folder does not exist in the workspace.",
      "Error: journal is a folder with 2 files. Set recursive to delete all of it.",
      "Error: The whole workspace cannot be deleted at once.",
      "Moved journal to diary/2026.",
      "Error: diary/2026/mon.md already exists.",
      "Error: A folder cannot move into itself.",
      "Moved journals.md to Journals.md.",
      "Deleted diary/2026/old.",
    ]);
    expect(vaultFiles.list().map((file) => file.path)).toEqual(["Journals.md", "diary/2026/mon.md"]);
    expect(vaultFiles.read("diary/2026/mon.md")!.toString()).toBe("journal/mon.md");
    expect((requests[0]!.body as { tools: Array<{ name: string }> }).tools.map((tool) => tool.name)).toContain("delete_file");
  });

  test("gives no other Skish the private file tools", async () => {
    const workspace = agentWorkspace();
    writeFileSync(join(workspace, "keep.md"), "keep");
    const { outputs, requests } = await runTools([["delete_file", { path: "keep.md" }]], { cwd: workspace });
    expect(outputs[0]).toContain("no tool named delete_file");
    expect((requests[0]!.body as { tools: Array<{ name: string }> }).tools.map((tool) => tool.name)).not.toContain("delete_file");
    expect(existsSync(join(workspace, "keep.md"))).toBe(true);
  });

  test("refuses files that the vault has no room for, or that could not leave it", () => {
    const files = openVaultFiles();
    files.write("big.txt", Buffer.alloc(MAX_VAULT_FILES_BYTES - 10));
    expect(() => files.write("more.txt", "more than ten bytes")).toThrow(/up to 20 MB/);
    // Replacing a file counts only its new size.
    files.write("big.txt", Buffer.alloc(MAX_VAULT_FILES_BYTES));
    files.write("big.txt", "");
    expect(() => files.write("BIG.txt", "x")).toThrow(/capital letters/);
    expect(() => files.write("a".repeat(300), "x")).toThrow(/too long/);
    expect(files.list()).toHaveLength(1);
  });

  test("offers no file tools when the person turned them off, and refuses one that the model calls anyway", async () => {
    const workspace = agentWorkspace();
    const { outputs, requests } = await runTools([["write_file", { path: "diary.txt", content: "secret" }]], {
      cwd: workspace,
      vaultFiles: openVaultFiles(),
      access: { hostCommands: false, network: true, builtInTools: { ...ALL_BUILT_IN_TOOLS, files: false }, writableFolders: [] },
    });
    const body = requests[0]!.body as { instructions: string; tools: Array<{ name: string }> };
    expect(body.tools.map((tool) => tool.name)).not.toContain("terminal");
    expect(body.tools.map((tool) => tool.name)).not.toContain("write_file");
    expect(body.instructions).toContain("its file tools are turned off");
    expect(outputs[0]).toContain("turned off for this Skish");
    expect(existsSync(join(workspace, "diary.txt"))).toBe(false);
  });
});

describe("steering a turn", () => {
  test("adds the person's steering after a round's tool calls and before the turn ends", async () => {
    const { adapter, calls } = setup({
      "/backend-api/codex/responses": (_body, call) =>
        sse(call === 1 ? callTool("read_file", { path: "notes.txt" }) : call === 2 ? answer("Pasta.") : answer("Soup.")),
    });
    const waiting = [
      [{ input: "Make it vegetarian.", sentAt: "Sent at noon.", imageIds: [] }],
      [{ input: "Actually, something warm.", imageIds: [] }],
    ];
    let asked = 0;
    const { request, events } = turn({
      takeSteering: () => {
        asked++;
        return waiting.shift() ?? [];
      },
    });
    const outcome = await adapter.runTurn(request);

    expect(outcome.status).toBe("completed");
    expect(asked).toBe(3);
    const userTexts = (input: Array<{ type: string; role?: string; content?: Array<{ text?: string }> }>) =>
      input.filter((item) => item.type === "message" && item.role === "user").map((item) => item.content!.map((part) => part.text).join(" | "));
    // The steering after the tool call goes after its output, in the next request.
    const second = calls[1]!.body.input as Array<{ type: string; role?: string; content?: Array<{ text?: string }> }>;
    expect(second.at(-1)).toMatchObject({ type: "message", role: "user" });
    expect(userTexts(second).at(-1)).toBe("Make it vegetarian. | Sent at noon.");
    expect(second.at(-2)).toMatchObject({ type: "function_call_output" });
    // A message that waits until the answer is done keeps the turn going for one more request.
    const third = calls[2]!.body.input as Array<{ type: string; role?: string; content?: Array<{ text?: string }> }>;
    expect(userTexts(third).at(-1)).toBe("Actually, something warm.");
    expect(calls).toHaveLength(3);
    // Each steering message starts a new answer, so the text does not run on from the last one.
    const texts = events.filter((event) => event.type === "text").map((event) => event.text).join("");
    expect(texts).toContain("Pasta.Soup.");
  });
});

describe("Skishes' agent loop tools", () => {
  test("runs independent reads concurrently and waits for a write before the next read", async () => {
    const { adapter, calls } = setup({
      "/backend-api/codex/responses": (_body, sequence) => sse(sequence === 1 ? [
        ...callTool("fixture_read", { id: "a" }, "first").slice(0, -1),
        ...callTool("fixture_read", { id: "b" }, "second").slice(0, -1),
        ...callTool("fixture_write", {}, "third").slice(0, -1),
        ...callTool("fixture_read", { id: "after" }, "fourth"),
      ] : answer("Done.")),
    });
    const schema = { description: "Fixture tool", inputSchema: { type: "object" } };
    const trace: string[] = [];
    const readsStarted = Promise.withResolvers<void>();
    const releaseRead = Promise.withResolvers<void>();
    const writeStarted = Promise.withResolvers<void>();
    const releaseWrite = Promise.withResolvers<void>();
    const { request } = turn({
      skishesTools: {
        run: { personId: "default", agentId: "default", threadId: "t1", messageId: "m1", trigger: "chat", taskId: null },
        list: () => [
          { ...schema, name: "fixture_read", annotations: { readOnlyHint: true } },
          { ...schema, name: "fixture_write" },
        ],
        call: async (name, args) => {
          const label = name === "fixture_write" ? "write" : String(args.id);
          trace.push(label);
          if (label === "b") readsStarted.resolve();
          if (label === "a") await releaseRead.promise;
          if (label === "write") {
            writeStarted.resolve();
            await releaseWrite.promise;
          }
          return { kind: "success", data: { label } };
        },
      },
    });
    const running = adapter.runTurn(request);
    try {
      await readsStarted.promise;
      expect(trace).toEqual(["a", "b"]);
      releaseRead.resolve();
      await writeStarted.promise;
      expect(trace).toEqual(["a", "b", "write"]);
    } finally {
      releaseRead.resolve();
      releaseWrite.resolve();
    }
    expect(await running).toMatchObject({ status: "completed" });
    expect(calls[0]?.body.parallel_tool_calls).toBe(true);
    expect(trace).toEqual(["a", "b", "write", "after"]);
    const results = calls[1]?.body.input.filter((item: { type: string }) => item.type === "function_call_output");
    expect(results.map((item: { call_id: string }) => item.call_id)).toEqual(["first", "second", "third", "fourth"]);
  }, 1_000);

  test("checks agent permissions and resumes a private secret request without sending its value to ChatGPT", async () => {
    const secretArgs = {
      title: "Test connection",
      reason: "Connect the test account.",
      fields: [{ name: "key", label: "Test API key", saveAs: "test.api_key" }],
    };
    const { adapter, store, dir, calls } = setup({
      "/backend-api/codex/responses": (_body, call) => {
        if (call === 1) return sse(callTool("conversation_search", { query: "private" }, "search"));
        if (call === 2 || call === 4) return sse(callTool("request_secret", secretArgs, `secret-${call}`));
        return sse(answer("Connection checked."));
      },
    });
    const { app, client } = start({ harnesses: [adapter] }, join(dir, "host"));
    const testSecret = "skishes-native-secret-should-stay-private-9876";
    await client.updateAgent("default", { tools: { conversation_search: false } });
    const thread = await client.createThread({ harness: "chatgpt", model: "gpt-test" });
    const pendingRequest = async () => {
      for (let attempt = 0; attempt < 100; attempt++) {
        const { pendingRequests } = await client.getThread(thread.id);
        const pending = pendingRequests?.find((request) => request.status === "pending");
        if (pending) return pending;
        await Bun.sleep(10);
      }
      throw new Error("The private input card did not appear.");
    };

    await client.sendMessage(thread.id, "Set up a test connection.");
    const pending = await pendingRequest();
    expect(pending).toMatchObject({ kind: "secret", title: "Test connection" });
    expect(calls).toHaveLength(2);
    // request_secret loads on request, and a direct call by name still runs it.
    expect(calls[0]?.body.tools.map((tool: { name: string }) => tool.name)).not.toContain("request_secret");
    expect(JSON.stringify(calls[0]?.body.tools)).toContain('"secrets"');
    expect(calls[0]?.body.tools.map((tool: { name: string }) => tool.name)).not.toContain("conversation_search");
    expect(calls[1]?.body.input).toContainEqual({
      type: "function_call_output", call_id: "search",
      output: 'Error: The tool "conversation_search" is disabled for this agent.',
    });

    await client.submitSecretRequest(pending.id, { values: { key: testSecret } });
    await app.chat.waitForThread(thread.id);
    expect(app.secrets.getValue("test.api_key")).toBe(testSecret);
    expect(calls[2]?.body.input).toContainEqual({
      type: "function_call_output", call_id: "secret-2",
      output: expect.stringContaining('"savedKeys":["test.api_key"]'),
    });
    const sessionId = app.store.getThread(thread.id)?.sessionId ?? "";
    expect(store.loopItems(sessionId)).not.toHaveLength(0);
    const completed = await client.getThread(thread.id);
    expect(completed.messages.at(-1)?.activities).toContainEqual(expect.objectContaining({
      kind: "tool", title: "Requested secret: Test connection", status: "done",
    }));
    expect(JSON.stringify({ calls, history: store.loopItems(sessionId), thread: completed })).not.toContain(testSecret);

    await client.sendMessage(thread.id, "Set up another test connection.");
    const stopped = await pendingRequest();
    await client.interrupt(thread.id);
    await app.chat.waitForThread(thread.id);
    expect(calls).toHaveLength(4);
    const detail = await client.getThread(thread.id);
    expect(detail.pendingRequests).toContainEqual(expect.objectContaining({ id: stopped.id, status: "cancelled" }));
    expect(detail.messages.at(-1)?.status).toBe("interrupted");
  });

  test("runs a tool, sends its result back, and shows the step and the final answer", async () => {
    const workspace = agentWorkspace();
    const { outcome, events, outputs, requests } = await runTools([["write_file", { path: "notes/list.txt", content: "eggs\n" }]], { cwd: workspace });

    expect(readFileSync(join(workspace, "notes/list.txt"), "utf8")).toBe("eggs\n");
    expect(outputs).toEqual(["Wrote 5 bytes to notes/list.txt."]);
    expect(requests).toHaveLength(2);
    // Both requests count toward the turn's usage.
    expect(outcome).toMatchObject({ status: "completed", report: { usage: { inputTokens: 20, outputTokens: 10 } } });

    const steps = events.flatMap((event) => (event.type === "activity" ? [event.activity] : []));
    expect(steps.find((step) => step.id === "call_1" && step.status === "done")).toMatchObject({ kind: "file", title: "Wrote list.txt" });
    // The text before the tool call was commentary, so it became a step, and the answer is what came last.
    expect(steps.some((step) => step.kind === "note" && step.title === "Let me check.")).toBe(true);
    const answerText = events.reduce((text, event) => (event.type === "text.set" ? event.text : event.type === "text" ? text + event.text : text), "");
    expect(answerText).toBe("Done.");
  });

  test("a reaction is not a step, and the text before it stays in the answer", async () => {
    const reacted: unknown[] = [];
    const { outputs, events } = await runTools([["react", { emoji: "👍" }]], {
      skishesTools: {
        run: { personId: "default", agentId: "default", threadId: "t1", messageId: "m1", trigger: "chat", taskId: null },
        list: () => [{ name: "react", description: "React", inputSchema: { type: "object" } }],
        call: async (_name, args) => {
          reacted.push(args.emoji);
          return { kind: "success", data: { reacted: true } };
        },
      },
    });

    expect(reacted).toEqual(["👍"]);
    expect(outputs).toEqual(['{"reacted":true}']);
    const steps = events.flatMap((event) => (event.type === "activity" ? [event.activity] : []));
    expect(steps.length).toBeGreaterThan(0);
    expect(steps.every((step) => step.kind === "reasoning")).toBe(true);
    const answerText = events.reduce((text, event) => (event.type === "text.set" ? event.text : event.type === "text" ? text + event.text : text), "");
    expect(answerText).toStartWith("Let me check.");
    expect(answerText).toEndWith("Done.");
  });

  test("a tool's picture follows all outputs of its round, and its bytes are not saved", async () => {
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMB/6X9mioAAAAASUVORK5CYII=";
    const { adapter, store, calls } = setup({
      "/backend-api/codex/responses": (_body, call) => call > 1 ? sse(answer("A chart.")) : sse([
        ...["shot_1", "list_1"].map((id) => ({
          type: "response.output_item.done", item: { type: "function_call", id: `fc_${id}`, call_id: id, name: "computer", arguments: JSON.stringify({ action: id }) },
        })),
        { type: "response.completed", response: { model: "gpt-test", usage: { input_tokens: 1, output_tokens: 1 } } },
      ]),
    });
    const skishesTools: TurnRequest["skishesTools"] = {
      run: { personId: "default", agentId: "default", threadId: "t1", messageId: "m1", trigger: "chat", taskId: null },
      list: () => [{ name: "computer", description: "Browser", inputSchema: { type: "object" } }],
      call: async (_name, args) => ({
        kind: "success", data: { url: "https://a.example/" },
        ...(args.action === "shot_1" ? { image: { mimeType: "image/png", bytes: Buffer.from(png, "base64") } } : {}),
      }),
    };
    const images = { ids: [], file: () => null };
    const first = turn({ skishesTools, images });
    expect((await adapter.runTurn(first.request)).status).toBe("completed");
    const sent = calls.filter(({ path }) => path.endsWith("/responses"))[1]!.body.input.slice(-3);
    expect(sent.slice(0, 2)).toMatchObject([
      { type: "function_call_output", call_id: "shot_1", output: '{"url":"https://a.example/"}' },
      { type: "function_call_output", call_id: "list_1" },
    ]);
    expect(sent[2]).toMatchObject({ role: "user", content: [{ type: "input_text" }, { type: "input_image", image_url: `data:image/png;base64,${png}` }] });

    const session = first.events.find((event) => event.type === "session");
    if (!session) throw new Error("The turn did not start a session.");
    expect(JSON.stringify(store.loopItems(session.sessionId))).not.toContain(png);
    await adapter.runTurn(turn({ sessionId: session.sessionId, skishesTools, images, input: "And now?" }).request);
    expect(JSON.stringify(calls.at(-1)!.body.input)).toContain("image attachment was omitted");
  });

  test("offers only the built-in tools that are on, and refuses a call to one that is off", async () => {
    const workspace = agentWorkspace();
    const { outputs, requests } = await runTools(
      [
        ["terminal", { command: "echo hi > shell.txt" }],
        ["write_file", { path: "file.txt", content: "hi" }],
        // use_tool can name any tool, so the refusal happens when a call runs, not only in the list.
        ["use_tool", { name: "terminal", arguments: { command: "echo hi > routed.txt" } }],
        ["web_search", { query: "weather" }],
      ],
      { cwd: workspace, access: { hostCommands: false, network: true, builtInTools: { web: false, shell: false, files: false }, writableFolders: [] } },
    );

    expect(outputs).toEqual([
      "Error: terminal is turned off for this Skish.",
      "Error: write_file is turned off for this Skish.",
      "Error: terminal is turned off for this Skish.",
      "Error: web_search is turned off for this Skish.",
    ]);
    expect(existsSync(join(workspace, "shell.txt"))).toBe(false);
    expect(existsSync(join(workspace, "file.txt"))).toBe(false);
    expect(existsSync(join(workspace, "routed.txt"))).toBe(false);
    const body = requests[0]!.body as { tools: Array<{ name: string }>; instructions: string };
    expect(body.tools.map((tool) => tool.name)).toEqual(["load_tools"]);
    expect(body.instructions).not.toContain("# Your computer");
  });

  test("tells a Skish without the shell that it can work with files but not run commands", async () => {
    const { requests } = await runTools([], {
      access: { hostCommands: false, network: true, builtInTools: { web: true, shell: false, files: true }, writableFolders: [] },
    });

    const body = requests[0]!.body as { tools: Array<{ name: string }>; instructions: string };
    expect(body.tools.map((tool) => tool.name)).toEqual(["read_file", "write_file", "patch", "search_files", "load_tools"]);
    expect(body.instructions).toContain("You cannot run commands.");
    expect(body.instructions).not.toContain("Network for commands");
  });

  test("reads, edits, and searches files", async () => {
    const workspace = agentWorkspace();
    writeFileSync(join(workspace, "plan.md"), "# Plan\nbuy eggs\nbuy milk\n");
    const { outputs } = await runTools(
      [
        ["read_file", { path: "plan.md", offset: 2, limit: 1 }],
        ["patch", { path: "plan.md", old_string: "buy", new_string: "get" }],
        ["patch", { path: "plan.md", old_string: "eggs", new_string: "bread" }],
        ["search_files", { pattern: "bread|milk" }],
        ["search_files", { pattern: "*.md", target: "files" }],
        ["read_file", { path: "." }],
      ],
      { cwd: workspace },
    );

    expect(outputs).toEqual([
      "2|buy eggs\n(3 lines in all. Continue with offset 3.)",
      expect.stringContaining("old_string appears 2 times in plan.md"),
      "Replaced 1 occurrence in plan.md.",
      "plan.md:2:buy bread\nplan.md:3:buy milk",
      "plan.md",
      "plan.md (26 bytes)",
    ]);
  });

  test("a long search lets the host do other work, and ends when the turn stops", async () => {
    const workspace = agentWorkspace();
    // Each file takes a few milliseconds to search, so the search takes far longer than one slice.
    for (let index = 0; index < 60; index++) writeFileSync(join(workspace, `${index}.txt`), "some words here\n".repeat(60_000));
    const context = { roots: [workspace], home: workspace, signal: new AbortController().signal } as unknown as Parameters<typeof runTool>[2];
    let turns = 0;
    const timer = setInterval(() => turns++, 1);
    try {
      expect(await runTool("search_files", { pattern: "no such text" }, context)).toEqual({ output: "No matches.", failed: false });
      expect(turns).toBeGreaterThan(3);
    } finally {
      clearInterval(timer);
    }
    const stop = new AbortController();
    const search = runTool("search_files", { pattern: "no such text" }, { ...context, signal: stop.signal });
    stop.abort();
    expect(await search).toMatchObject({ output: "Error: The search stopped.", failed: true });
  });

  test("lets a command ask for up to 30 minutes, and stops there when it asks for more", async () => {
    const timeouts: number[] = [];
    const context = {
      roots: ["/"], home: "/", signal: new AbortController().signal, builtInTools: ALL_BUILT_IN_TOOLS,
      shell: {
        run: async (_command: string, options: { timeoutMs: number }) => {
          timeouts.push(options.timeoutMs);
          return { output: "", exitCode: 0, timedOut: false };
        },
      },
    } as unknown as Parameters<typeof runTool>[2];
    for (const timeout of [undefined, 1_200, 1_800, 1_801]) {
      expect((await runTool("terminal", { command: "make", ...(timeout ? { timeout } : {}) }, context)).failed).toBe(false);
    }
    expect(timeouts).toEqual([180_000, 1_200_000, 1_800_000, 1_800_000]);
  });

  test("ends a search whose pattern takes too long, while the host keeps working", async () => {
    const workspace = agentWorkspace();
    writeFileSync(join(workspace, "a.txt"), "aab\n");
    writeFileSync(join(workspace, "b.txt"), "a".repeat(200_000));
    const context = { roots: [workspace], home: workspace, signal: new AbortController().signal, searchBudgetMs: 1500 } as unknown as Parameters<typeof runTool>[2];
    let longest = 0;
    let last = performance.now();
    const timer = setInterval(() => {
      longest = Math.max(longest, performance.now() - last);
      last = performance.now();
    }, 5);
    try {
      const { output, failed } = await runTool("search_files", { pattern: "a.*a.*a.*b" }, context);
      expect(failed).toBe(true);
      expect(output).toContain("The search took too long and stopped at b.txt");
      expect(longest).toBeLessThan(500);
    } finally {
      clearInterval(timer);
    }
    // A pattern with repeats still finds its lines, with their numbers.
    writeFileSync(join(workspace, "b.txt"), "one\ntwo 22\nthree 333\n");
    expect(await runTool("search_files", { pattern: "\\d{2,}$" }, context)).toEqual({ output: "b.txt:2:two 22\nb.txt:3:three 333", failed: false });
    expect(await runTool("search_files", { pattern: "\\d+", limit: 1 }, context)).toEqual({ output: "b.txt:2:two 22", failed: false });
    expect((await runTool("search_files", { pattern: "(" }, context)).output).toContain("not a valid regular expression");
  });

  test("a folder search names the files that it skipped for their size", async () => {
    const workspace = agentWorkspace();
    const context = { roots: [workspace], home: workspace, signal: new AbortController().signal } as unknown as Parameters<typeof runTool>[2];
    const search = async (args: Record<string, unknown>) => (await runTool("search_files", args, context)).output;
    const large = "needle\n".repeat(300_000);
    mkdirSync(join(workspace, "logs"));
    writeFileSync(join(workspace, "logs", "app.log"), large);
    expect(await search({ pattern: "needle" })).toBe("No matches. Skipped 1 file larger than 2 MB: logs/app.log");

    writeFileSync(join(workspace, "note.md"), "a needle\n");
    expect(await search({ pattern: "needle" })).toBe("note.md:1:a needle\nSkipped 1 file larger than 2 MB: logs/app.log");
    // A file that the glob leaves out was not skipped for its size.
    expect(await search({ pattern: "needle", file_glob: "*.md" })).toBe("note.md:1:a needle");

    for (let index = 0; index < 6; index++) writeFileSync(join(workspace, "logs", `${index}.log`), large);
    const many = await search({ pattern: "absent" });
    expect(many).toMatch(/^No matches\. Skipped 7 files larger than 2 MB: .*, and 2 more$/);
    expect(many.match(/logs\//g)).toHaveLength(5);
  });

  test("refuses a file that is too large for the host's memory, without reading it", async () => {
    const workspace = agentWorkspace();
    writeFileSync(join(workspace, "disk.img"), "");
    // A sparse file: 8 GB long, with nothing on disk.
    truncateSync(join(workspace, "disk.img"), 8_000_000_000);
    const { outputs } = await runTools(
      [
        ["read_file", { path: "disk.img" }],
        ["patch", { path: "disk.img", old_string: "a", new_string: "b" }],
      ],
      { cwd: workspace },
    );
    for (const output of outputs) expect(output).toContain("disk.img is too large (8,000,000,000 bytes). Use the terminal instead");
  });

  test("keeps file tools inside the agent's folders, even through a link", async () => {
    const workspace = agentWorkspace();
    // File tools interpret /tmp as the turn's temporary folder under bubblewrap.
    const outsideBase = TEST_SCRIPT_RUNNER.kind === "bubblewrap" ? "/var/tmp" : tmpdir();
    const outside = mkdtempSync(join(outsideBase, "skishes-outside-"));
    try {
      writeFileSync(join(outside, "secret.txt"), "hunter2");
      symlinkSync(outside, join(workspace, "door"));
      const { outputs } = await runTools(
        [
          ["read_file", { path: join(outside, "secret.txt") }],
          ["read_file", { path: "door/secret.txt" }],
          ["write_file", { path: "../../escape.txt", content: "x" }],
          ["write_file", { path: "~/notes.txt", content: "kept" }],
        ],
        { cwd: workspace },
      );

      expect(outputs.slice(0, 3)).toEqual([
        expect.stringContaining("is outside the folders that you can use"),
        expect.stringContaining("is outside the folders that you can use"),
        expect.stringContaining("is outside the folders that you can use"),
      ]);
      // ~ is the agent's own home folder, next to its workspace.
      expect(readFileSync(join(workspace, "..", "home", "notes.txt"), "utf8")).toBe("kept");
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test.if(CONFINED)("runs commands in the sandbox, which cannot read the host's other files", async () => {
    const workspace = agentWorkspace();
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "skishes-outside-")));
    writeFileSync(join(outside, "secret.txt"), "hunter2");
    const { outputs, events } = await runTools(
      [
        ["terminal", { command: "echo hello > hi.txt && cat hi.txt && echo $HOME" }],
        ["terminal", { command: `cat ${join(outside, "secret.txt")}` }],
        ["terminal", { command: "exit 3" }],
      ],
      { cwd: workspace },
    );

    expect(outputs[0]).toBe(`hello\n${join(workspace, "..", "home")}\n\nExit code 0`);
    expect(outputs[1]).not.toContain("hunter2");
    expect(outputs[1]).toEndWith("Exit code 1");
    expect(outputs[2]).toBe("(no output)\n\nExit code 3");
    const failed = events.flatMap((event) => (event.type === "activity" && event.activity.status === "failed" ? [event.activity.title] : []));
    expect(failed).toEqual(["Ran cat " + join(outside, "secret.txt"), "Ran exit 3"]);
  });

  test.if(CONFINED)("stops a running command when the turn is interrupted, and saves a result for its call", async () => {
    const controller = new AbortController();
    const { adapter, store } = setup({ "/backend-api/codex/responses": () => sse(callTool("terminal", { command: "sleep 30" })) });
    const { request, events } = turn({ signal: controller.signal });
    setTimeout(() => controller.abort(), 300);

    const started = Date.now();
    const outcome = await adapter.runTurn(request);

    expect(outcome.status).toBe("interrupted");
    expect(Date.now() - started).toBeLessThan(5_000);
    const sessionId = (events.find((event) => event.type === "session") as { sessionId: string }).sessionId;
    const items = store.loopItems(sessionId) as Array<{ type: string; call_id?: string }>;
    expect(items.filter((item) => item.call_id === "call_1").map((item) => item.type)).toEqual(["function_call", "function_call_output"]);
  });

  test("continues on response.incomplete max_output_tokens for tool calls and text, drops orphaned reasoning, keeps words joined, and fails on other incomplete reasons", async () => {
    const workspace = agentWorkspace();
    const { adapter, store, calls } = setup({
      "/backend-api/codex/responses": (_body, call) => {
        if (call === 1) {
          return sse([
            { type: "response.output_item.added", item: { type: "reasoning", id: "rs_cut" } },
            { type: "response.output_item.done", item: { type: "reasoning", id: "rs_cut", encrypted_content: "enc", summary: [] } },
            { type: "response.output_item.added", item: { type: "function_call", call_id: "cut_1", name: "write_file" } },
            { type: "response.output_item.done", item: { type: "function_call", call_id: "cut_1", name: "write_file", arguments: '{"path":"cut.txt","content":"truncated' } },
            { type: "response.incomplete", response: { model: "gpt-test", incomplete_details: { reason: "max_output_tokens" }, usage: { input_tokens: 10, output_tokens: 20 } } },
          ]);
        }
        if (call === 2) {
          return sse([
            { type: "response.output_item.added", item: { type: "message", role: "assistant" } },
            { type: "response.output_text.delta", delta: "The docu" },
            { type: "response.output_item.done", item: { type: "message", role: "assistant", content: [{ type: "output_text", text: "The docu" }] } },
            { type: "response.incomplete", response: { model: "gpt-test", incomplete_details: { reason: "max_output_tokens" }, usage: { input_tokens: 15, output_tokens: 25 } } },
          ]);
        }
        return sse([
          { type: "response.output_item.added", item: { type: "message", role: "assistant" } },
          { type: "response.output_text.delta", delta: "ment is ready." },
          { type: "response.output_item.done", item: { type: "message", role: "assistant", content: [{ type: "output_text", text: "ment is ready." }] } },
          { type: "response.completed", response: { model: "gpt-test", usage: { input_tokens: 20, output_tokens: 8 } } },
        ]);
      },
    });
    const { request, events } = turn({ cwd: workspace });
    const outcome = await adapter.runTurn(request);

    expect(outcome.status).toBe("completed");
    expect(calls).toHaveLength(3);
    expect(existsSync(join(workspace, "cut.txt"))).toBe(false);
    expect(JSON.stringify(calls[1]!.body.input)).not.toContain("cut_1");
    expect(JSON.stringify(calls[1]!.body.input)).not.toContain("rs_cut");
    expect(JSON.stringify(calls[1]!.body.input)).toContain("before finishing its tool call, so nothing was run");
    expect(JSON.stringify(calls[2]!.body.input)).toContain("Continue directly from where you stopped");
    const sessionId = (events.find((event) => event.type === "session") as { sessionId: string }).sessionId;
    expect(JSON.stringify(store.loopItems(sessionId))).not.toContain("cut_1");
    expect(JSON.stringify(store.loopItems(sessionId))).not.toContain("rs_cut");
    const text = events.reduce((acc, event) => (event.type === "text.set" ? event.text : event.type === "text" ? acc + event.text : acc), "");
    expect(text).toBe("The document is ready.");

    const { adapter: filtered } = setup({
      "/backend-api/codex/responses": () => sse([
        { type: "response.incomplete", response: { model: "gpt-test", incomplete_details: { reason: "content_filter" } } },
      ]),
    });
    expect(await filtered.runTurn(turn().request)).toMatchObject({
      status: "failed",
      error: expect.stringContaining("content_filter"),
    });
  });

  test("resends earlier messages with their own times, so each request starts with the one before it", async () => {
    const { adapter, dir, calls } = setup({
      "/backend-api/codex/responses": (_body, call) => sse(answer(`Reply ${call}.`)),
    });
    const { app, client } = start({ harnesses: [adapter] }, join(dir, "host"));
    try {
      const thread = await client.createThread({ harness: "chatgpt", model: "gpt-test" });
      for (const [at, text] of [["2026-06-15T10:00:00Z", "First"], ["2026-06-15T18:20:00Z", "Second"], ["2026-06-17T08:05:00Z", "Third"]] as const) {
        setSystemTime(new Date(at));
        await client.sendMessage(thread.id, text);
        await app.chat.waitForThread(thread.id);
      }
    } finally {
      setSystemTime();
    }
    expect(calls).toHaveLength(3);
    for (let i = 1; i < calls.length; i++) {
      const before = calls[i - 1]!.body;
      const now = calls[i]!.body;
      expect(now.instructions).toBe(before.instructions);
      // Byte for byte, so that the provider's cache of the earlier request still applies.
      expect(JSON.stringify(now.input.slice(0, before.input.length))).toBe(JSON.stringify(before.input));
    }
    const sentLines = (calls[2]!.body.input as Array<{ role?: string; content?: Array<{ text?: string }> }>)
      .filter((item) => item.role === "user")
      .map((item) => item.content?.find((part) => part.text?.startsWith("[Skishes: sent on"))?.text);
    expect(sentLines).toHaveLength(3);
    expect(sentLines[0]).toContain("June 15, 2026");
    expect(sentLines[2]).toContain("June 17, 2026");
    expect(calls[0]!.body.instructions).not.toMatch(/2026/);
  });

  test("keeps the instructions and sends the message's time when recovering a lost session", async () => {
    const { adapter, store, dir, calls } = setup({
      "/backend-api/codex/responses": (_body, call) => sse(answer(call === 1 ? "First reply." : call === 2 ? "Recovered reply." : "Third reply.")),
    });
    const { app, client } = start({ harnesses: [adapter] }, join(dir, "host"));
    const sentLine = (body: { input: Array<{ role?: string; content?: Array<{ text?: string }> }> }) =>
      body.input.findLast((item) => item.role === "user")?.content?.find((part) => part.text?.startsWith("[Skishes: sent on"))?.text;
    try {
      setSystemTime(new Date("2026-06-15T10:00:00Z"));
      const thread = await client.createThread({ harness: "chatgpt", model: "gpt-test" });
      await client.sendMessage(thread.id, "First message");
      await app.chat.waitForThread(thread.id);
      const firstSessionId = app.store.getThread(thread.id)!.sessionId!;
      expect(sentLine(calls[0]!.body)).toContain("June 15, 2026");

      store.deleteLoopItems(firstSessionId);
      setSystemTime(new Date("2026-06-15T14:30:00Z"));
      await client.sendMessage(thread.id, "After session loss");
      await app.chat.waitForThread(thread.id);
      const recoveredSessionId = app.store.getThread(thread.id)!.sessionId!;
      expect(recoveredSessionId).not.toBe(firstSessionId);
      expect(calls[1]!.body.instructions).toBe(calls[0]!.body.instructions);
      expect(sentLine(calls[1]!.body)).toContain("2:30 PM");
      expect(app.store.sessionStartedAt("chatgpt", recoveredSessionId)).toBe(new Date("2026-06-15T14:30:00Z").getTime());

      setSystemTime(new Date("2026-06-15T16:45:00Z"));
      await client.sendMessage(thread.id, "Follow-up in recovered session");
      await app.chat.waitForThread(thread.id);
      expect(calls[2]!.body.instructions).toBe(calls[0]!.body.instructions);
    } finally {
      setSystemTime();
    }
  });

  test("warns near the round limit so the model can finish cleanly, and fails if it exceeds maxRounds", async () => {
    const workspace = agentWorkspace();
    writeFileSync(join(workspace, "note.txt"), "hello");
    const dir = tempHome();
    const authFile = join(dir, "auth", "chatgpt.json");
    mkdirSync(join(dir, "auth"));
    writeFileSync(authFile, JSON.stringify({
      access_token: accessToken(),
      refresh_token: "refresh-1",
      id_token: jwt({ email: "sam@example.com" }),
    }));
    const store = new Store(join(dir, "skishes.db"));
    defer(() => store.close());
    const openai = fakeOpenAi({
      "/backend-api/codex/responses": (_body, call) =>
        sse(call < 7 ? callTool("read_file", { path: "note.txt" }, `call_${call}`) : answer("Wrapped up cleanly.")),
    });
    const auth = new ChatGptAuth({ file: authFile, fetch: openai.fetch, pollIntervalSeconds: 0 });
    const adapter = new ChatGptLoopAdapter({ auth, history: store, fetch: openai.fetch, sandbox: TEST_SCRIPT_RUNNER, maxRounds: 7 });

    const { request, events } = turn({ cwd: workspace });
    const outcome = await adapter.runTurn(request);
    expect(outcome.status).toBe("completed");
    expect(openai.calls).toHaveLength(7);
    expect(JSON.stringify(openai.calls[1]!.body.input)).not.toContain("rounds remaining");
    expect(JSON.stringify(openai.calls[2]!.body.input)).toContain("[Skishes: 5 rounds remaining in this turn. Wrap up your work so you can give a clear final reply.]");
    expect(JSON.stringify(openai.calls[5]!.body.input)).not.toContain("1 round remaining");
    expect(JSON.stringify(openai.calls[6]!.body.input)).toContain("[Skishes: 1 round remaining in this turn. Do not call more tools; write your final reply now.]");
    const text = events.reduce((acc, event) => (event.type === "text.set" ? event.text : event.type === "text" ? acc + event.text : acc), "");
    expect(text).toBe("Wrapped up cleanly.");

    const endless = fakeOpenAi({
      "/backend-api/codex/responses": (_body, call) => sse(callTool("read_file", { path: "note.txt" }, `loop_${call}`)),
    });
    const endlessAuth = new ChatGptAuth({ file: authFile, fetch: endless.fetch, pollIntervalSeconds: 0 });
    const capped = new ChatGptLoopAdapter({ auth: endlessAuth, history: store, fetch: endless.fetch, sandbox: TEST_SCRIPT_RUNNER, maxRounds: 3 });
    expect(await capped.runTurn(turn({ cwd: workspace }).request)).toMatchObject({
      status: "failed",
      error: "Skishes stopped the turn after 3 rounds.",
    });
    expect(endless.calls).toHaveLength(3);

    const byDefault = new ChatGptLoopAdapter({ auth: endlessAuth, history: store, fetch: endless.fetch, sandbox: TEST_SCRIPT_RUNNER });
    expect(await byDefault.runTurn(turn({ cwd: workspace }).request)).toMatchObject({
      status: "failed",
      error: "Skishes stopped the turn after 120 rounds.",
    });

    const contWarn = fakeOpenAi({
      "/backend-api/codex/responses": (_body, call) => {
        if (call === 1) {
          return sse([
            { type: "response.output_item.added", item: { type: "message", role: "assistant" } },
            { type: "response.output_text.delta", delta: "Half " },
            { type: "response.output_item.done", item: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Half " }] } },
            { type: "response.incomplete", response: { model: "gpt-test", incomplete_details: { reason: "max_output_tokens" } } },
          ]);
        }
        return sse([
          { type: "response.output_item.added", item: { type: "message", role: "assistant" } },
          { type: "response.output_text.delta", delta: "done." },
          { type: "response.output_item.done", item: { type: "message", role: "assistant", content: [{ type: "output_text", text: "done." }] } },
          { type: "response.completed", response: { model: "gpt-test" } },
        ]);
      },
    });
    const contWarnAuth = new ChatGptAuth({ file: authFile, fetch: contWarn.fetch, pollIntervalSeconds: 0 });
    const contWarnAdapter = new ChatGptLoopAdapter({ auth: contWarnAuth, history: store, fetch: contWarn.fetch, sandbox: TEST_SCRIPT_RUNNER, maxRounds: 2 });
    expect((await contWarnAdapter.runTurn(turn({ cwd: workspace }).request)).status).toBe("completed");
    expect(JSON.stringify(contWarn.calls[1]!.body.input)).toContain("Continue directly from where you stopped");
    expect(JSON.stringify(contWarn.calls[1]!.body.input)).toContain("1 round remaining");
  });

  test("emits present-tense tool activity as soon as streaming starts, updates with args, and switches to past tense on done", async () => {
    const workspace = agentWorkspace();
    const releaseFinish = Promise.withResolvers<void>();
    const sawEarlyRunning = Promise.withResolvers<void>();
    const encoder = new TextEncoder();
    const chunk = (event: unknown) => encoder.encode(`event: x\ndata: ${JSON.stringify(event)}\n\n`);

    const { adapter } = setup({
      "/backend-api/codex/responses": (_body, call) => {
        if (call > 1) return sse(answer("Done."));
        return new Response(new ReadableStream({
          async start(controller) {
            controller.enqueue(chunk({ type: "response.output_item.added", item: { type: "function_call", call_id: "call_stream", name: "write_file" } }));
            await releaseFinish.promise;
            controller.enqueue(chunk({
              type: "response.output_item.done",
              item: { type: "function_call", call_id: "call_stream", name: "write_file", arguments: JSON.stringify({ path: "notes/list.txt", content: "eggs\n" }) },
            }));
            controller.enqueue(chunk({ type: "response.completed", response: { model: "gpt-test", usage: { input_tokens: 10, output_tokens: 5 } } }));
            controller.close();
          },
        }), { headers: { "content-type": "text/event-stream" } });
      },
    });

    const seen: Array<{ id: string; title: string; status: string }> = [];
    const { request } = turn({
      cwd: workspace,
      emit: (event) => {
        if (event.type !== "activity") return;
        seen.push({ id: event.activity.id, title: event.activity.title, status: event.activity.status });
        if (event.activity.id === "call_stream" && event.activity.status === "running") sawEarlyRunning.resolve();
      },
    });
    const running = adapter.runTurn(request);
    try {
      await sawEarlyRunning.promise;
      expect(seen).toEqual([{ id: "call_stream", title: "Writing a file", status: "running" }]);
    } finally {
      releaseFinish.resolve();
    }
    expect((await running).status).toBe("completed");
    expect(seen.filter((step) => step.id === "call_stream")).toEqual([
      { id: "call_stream", title: "Writing a file", status: "running" },
      { id: "call_stream", title: "Writing list.txt", status: "running" },
      { id: "call_stream", title: "Wrote list.txt", status: "done" },
    ]);
  });

  test("emits live reasoning headings while reasoning streams and restores Thought it through when done", async () => {
    const { adapter } = setup({
      "/backend-api/codex/responses": () => sse([
        { type: "response.output_item.added", item: { type: "reasoning", id: "rs_live" } },
        { type: "response.reasoning_summary_text.delta", item_id: "rs_live", delta: "**Checking the" },
        { type: "response.reasoning_summary_text.delta", item_id: "rs_live", delta: " pantry**\nLooking inside.\n\n**Planning" },
        { type: "response.reasoning_summary_text.delta", item_id: "rs_live", delta: " dinner.**" },
        { type: "response.output_item.done", item: { type: "reasoning", id: "rs_live", encrypted_content: "secret", summary: [] } },
        { type: "response.output_text.delta", delta: "Soup." },
        { type: "response.output_item.done", item: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Soup." }] } },
        { type: "response.completed", response: { model: "gpt-test", usage: { input_tokens: 10, output_tokens: 5 } } },
      ]),
    });

    const { request, events } = turn();
    expect((await adapter.runTurn(request)).status).toBe("completed");
    const reasoningSteps = events
      .flatMap((event) => (event.type === "activity" && event.activity.id === "rs_live" ? [event.activity] : []))
      .map(({ title, status, detail }) => ({ title, status, detail }));
    expect(reasoningSteps).toEqual([
      { title: "Thinking", status: "running", detail: undefined },
      { title: "Checking the pantry", status: "running", detail: "**Checking the pantry**\nLooking inside.\n\n**Planning" },
      { title: "Planning dinner", status: "running", detail: "**Checking the pantry**\nLooking inside.\n\n**Planning dinner.**" },
      { title: "Thought it through", status: "done", detail: "**Checking the pantry**\nLooking inside.\n\n**Planning dinner.**" },
    ]);
    expect(reasoningTitle("Checking the")).toBeNull();
    expect(reasoningTitle("Checking the pantry.")).toBe("Checking the pantry");
    expect(reasoningTitle("Checking the pantry\nNext line")).toBe("Checking the pantry");
  });

  test("describes web_search, web_fetch, and app record tools with running and done titles", () => {
    expect(describeCall("web_search", { query: "lisbon weather" }, "running")).toEqual({
      kind: "search",
      title: "Searching the web for lisbon weather",
    });
    expect(describeCall("web_search", { query: "lisbon weather" }, "done")).toEqual({
      kind: "search",
      title: "Searched the web: lisbon weather",
    });
    expect(describeCall("web_search", {}, "running")).toEqual({ kind: "search", title: "Searching the web" });
    expect(describeCall("web_search", {}, "done")).toEqual({ kind: "search", title: "Searched the web" });

    expect(describeCall("web_fetch", { urls: ["not a url", "https://www.example.com/news"] }, "running")).toEqual({
      kind: "search",
      title: "Reading example.com",
    });
    expect(describeCall("web_fetch", { urls: ["https://www.example.com/news"] }, "done")).toEqual({
      kind: "search",
      title: "Read example.com",
    });
    expect(describeCall("web_fetch", {}, "running")).toEqual({ kind: "search", title: "Reading a web page" });
    expect(describeCall("web_fetch", {}, "done")).toEqual({ kind: "search", title: "Read a web page" });

    expect(describeSkishesTool("app_records_list", {}, "running")).toEqual({ kind: "tool", title: "Reading app data" });
    expect(describeSkishesTool("app_records_list", {}, "done")).toEqual({ kind: "tool", title: "Read app data" });
    expect(describeSkishesTool("app_records_put", {}, "running")).toEqual({ kind: "tool", title: "Updating app data" });
    expect(describeSkishesTool("app_records_put", {}, "done")).toEqual({ kind: "tool", title: "Updated app data" });
    expect(describeSkishesTool("app_records_delete", {}, "running")).toEqual({ kind: "tool", title: "Removing app data" });
    expect(describeSkishesTool("app_records_delete", {}, "done")).toEqual({ kind: "tool", title: "Removed app data" });
  });

  test("names the memory block that a memory step reads or changes", () => {
    const memory = (input: Record<string, unknown>, phase: "running" | "done" = "done") => describeSkishesTool("memory", input, phase)?.title;
    expect(memory({ action: "add", block: "notes" })).toBe("Saved a memory to Skish notes");
    expect(memory({ action: "add", block: "profile" }, "running")).toBe("Saving a memory to About you");
    expect(memory({ action: "replace", block: "profile" })).toBe("Updated a memory in About you");
    expect(memory({ action: "replace", block: "notes" }, "running")).toBe("Updating a memory in Skish notes");
    expect(memory({ action: "remove", block: "notes" })).toBe("Removed a memory from Skish notes");
    expect(memory({ action: "list", block: "profile" })).toBe("Checked About you");
    expect(memory({ action: "list" })).toBe("Checked saved memory");
    // With the agent's name, the notes are that agent's.
    expect(describeSkishesTool("memory", { action: "replace", block: "notes" }, "done", "Coach")?.title).toBe("Updated a memory in Coach's notes");
    expect(describeSkishesTool("memory", { action: "add", block: "profile" }, "done", "Coach")?.title).toBe("Saved a memory to About you");
    // A missing or unknown block keeps the plain title.
    expect(memory({ action: "replace" })).toBe("Updated a memory");
    expect(memory({ action: "remove", block: "elsewhere" }, "running")).toBe("Removing a memory");
  });

  test("retries a burst rate limit from ChatGPT, and fails at once on the plan's usage limit", async () => {
    const instantSleep = async () => {};
    const burst = setup(
      {
        "/backend-api/codex/responses": (_body, call) =>
          call <= 2 ? Response.json({ detail: "Rate limit exceeded" }, { status: 429 }) : sse(answer("Back again.")),
      },
      undefined,
      { sleep: instantSleep },
    );
    expect(await burst.adapter.runTurn(turn().request)).toMatchObject({ status: "completed" });
    expect(burst.calls).toHaveLength(3);

    const steady = setup(
      { "/backend-api/codex/responses": () => Response.json({ detail: "Rate limit exceeded" }, { status: 429 }) },
      undefined,
      { sleep: instantSleep },
    );
    expect(await steady.adapter.runTurn(turn().request)).toMatchObject({
      status: "failed",
      error: "ChatGPT received too many requests at once. Try again in a minute.",
    });
    expect(steady.calls).toHaveLength(4);

    const usage = setup(
      {
        "/backend-api/codex/responses": () =>
          Response.json({ error: { code: "usage_limit_reached", message: "Rate limit exceeded for your plan." } }, { status: 429 }),
      },
      undefined,
      { sleep: instantSleep },
    );
    expect(await usage.adapter.runTurn(turn().request)).toMatchObject({
      status: "failed",
      error: "ChatGPT's usage limit is reached. Rate limit exceeded for your plan.",
    });
    expect(usage.calls).toHaveLength(1);
  });

  test("retries transient HTTP, network, and pre-output stream failures, never retries after output or on non-retryable errors, and aborts during backoff", async () => {
    const instantSleep = async () => {};
    const transient = setup(
      {
        "/backend-api/codex/responses": (_body, call) => {
          if (call === 1) return new Response(JSON.stringify({ error: { message: "Temporary outage" } }), { status: 503 });
          if (call === 2) throw Object.assign(new Error("connection reset"), { code: "ECONNRESET" });
          if (call === 3) return sse([{ type: "response.created", response: { id: "resp_drop" } }]);
          return sse(answer("Recovered cleanly."));
        },
      },
      undefined,
      { sleep: instantSleep },
    );
    const first = turn();
    expect(await transient.adapter.runTurn(first.request)).toMatchObject({ status: "completed" });
    expect(transient.calls).toHaveLength(4);
    const text = first.events.flatMap((event) => (event.type === "text" ? [event.text] : [])).join("");
    expect(text).toBe("Recovered cleanly.");

    const midStream = setup(
      {
        "/backend-api/codex/responses": () => sse([
          { type: "response.output_text.delta", delta: "Partial " },
        ]),
      },
      undefined,
      { sleep: instantSleep },
    );
    const outcome = await midStream.adapter.runTurn(turn().request);
    expect(outcome).toMatchObject({ status: "failed", error: "ChatGPT ended the answer early." });
    expect(midStream.calls).toHaveLength(1);

    const usageLimit = setup(
      {
        "/backend-api/codex/responses": () => Response.json({ detail: "Try again later." }, { status: 429 }),
      },
      undefined,
      { sleep: instantSleep },
    );
    expect(await usageLimit.adapter.runTurn(turn().request)).toMatchObject({
      status: "failed",
      error: "ChatGPT's usage limit is reached. Try again later.",
    });
    expect(usageLimit.calls).toHaveLength(1);

    const forbidden = setup(
      {
        "/backend-api/codex/responses": () => Response.json({ error: { code: "permission_error", message: "Denied." } }, { status: 403 }),
      },
      undefined,
      { sleep: instantSleep },
    );
    expect(await forbidden.adapter.runTurn(turn().request)).toMatchObject({
      status: "failed",
      error: "ChatGPT answered HTTP 403. Denied.",
    });
    expect(forbidden.calls).toHaveLength(1);

    const aborting = setup(
      {
        "/backend-api/codex/responses": () => new Response("Busy", { status: 503, headers: { "retry-after": "5" } }),
      },
    );
    {
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 50);
      const started = Date.now();
      const outcome = await aborting.adapter.runTurn(turn({ signal: controller.signal }).request);
      expect(outcome.status).toBe("interrupted");
      expect(Date.now() - started).toBeLessThan(2_000);
      expect(aborting.calls).toHaveLength(1);
    }
  });

  test("retries empty replies up to two times, fails after three empty replies, and allows empty text after react", async () => {
    const emptyResponse = () => sse([
      { type: "response.output_item.done", item: { type: "message", role: "assistant", content: [{ type: "output_text", text: "" }] } },
      { type: "response.completed", response: { model: "gpt-test", usage: { input_tokens: 5, output_tokens: 0 } } },
    ]);

    const recovers = setup(
      {
        "/backend-api/codex/responses": (_body, call) => (call <= 2 ? emptyResponse() : sse(answer("Finally spoke."))),
      },
      undefined,
      { sleep: async () => {} },
    );
    const first = turn();
    expect(await recovers.adapter.runTurn(first.request)).toMatchObject({ status: "completed" });
    expect(recovers.calls).toHaveLength(3);
    const sessionId = (first.events.find((event) => event.type === "session") as { sessionId: string }).sessionId;
    const saved = recovers.store.loopItems(sessionId);
    expect(saved.filter((item: any) => item.role === "assistant")).toHaveLength(1);

    const staysEmpty = setup(
      {
        "/backend-api/codex/responses": () => emptyResponse(),
      },
      undefined,
      { sleep: async () => {} },
    );
    expect(await staysEmpty.adapter.runTurn(turn().request)).toMatchObject({
      status: "failed",
      error: "ChatGPT returned an empty reply (3 tries, 0 output tokens).",
    });
    expect(staysEmpty.calls).toHaveLength(3);

    const reactOnly = setup(
      {
        "/backend-api/codex/responses": (_body, call) =>
          call === 1
            ? sse([
                { type: "response.output_item.added", item: { type: "function_call", call_id: "react_1", name: "react" } },
                { type: "response.output_item.done", item: { type: "function_call", call_id: "react_1", name: "react", arguments: '{"emoji":"👍"}' } },
                { type: "response.completed", response: { model: "gpt-test", usage: { input_tokens: 5, output_tokens: 2 } } },
              ])
            : sse([{ type: "response.completed", response: { model: "gpt-test", usage: { input_tokens: 8, output_tokens: 0 } } }]),
      },
      undefined,
      { sleep: async () => {} },
    );
    const reacted: unknown[] = [];
    const req = turn({
      skishesTools: {
        run: { personId: "default", agentId: "default", threadId: "t1", messageId: "m1", trigger: "chat", taskId: null },
        list: () => [{ name: "react", description: "React", inputSchema: { type: "object" } }],
        call: async (_name, args) => {
          reacted.push(args.emoji);
          return { kind: "success", data: { reacted: true } };
        },
      },
    });
    expect(await reactOnly.adapter.runTurn(req.request)).toMatchObject({ status: "completed" });
    expect(reacted).toEqual(["👍"]);
    expect(reactOnly.calls).toHaveLength(2);
  });

  test("records what a turn read on the web, so that a memory save that repeats it becomes a proposal", async () => {
    const web = fakeWeb({
      fetch: Object.assign(
        async () => Response.json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "Title: Library hours\nURL: https://library.example/hours" }] } }),
        { preconnect: fetch.preconnect },
      ),
    });
    const searched = setup(
      { "/backend-api/codex/responses": (_body, n) => sse(n === 1 ? callTool("web_search", { query: "library hours" }) : answer("It closes at 1 PM.")) },
      undefined,
      { sleep: async () => {}, web },
    );
    const marked: string[][] = [];
    const req = turn({
      skishesTools: {
        run: { personId: "default", agentId: "default", threadId: "t1", messageId: "m1", trigger: "chat", taskId: null },
        list: () => [],
        call: async () => ({ kind: "success", data: {} }),
        markOutsideContent: (kind, tool, text) => marked.push([kind, tool, text]),
      },
    });
    expect(await searched.adapter.runTurn(req.request)).toMatchObject({ status: "completed" });
    expect(marked).toEqual([["web", "web_search", expect.stringContaining("Title: Library hours\nURL: https://library.example/hours")]]);
  });

  test("reads a local address only with the grants of the person whose turn it is", async () => {
    const asked: string[] = [];
    const web = fakeWeb({
      fetch: Object.assign(async () => Response.json({}, { status: 500 }), { preconnect: fetch.preconnect }),
      lanForPerson: (personId) => {
        asked.push(personId);
        return personId === "sam" ? ["10.77.0.5:8123"] : [];
      },
      local: {
        id: "local",
        search: async () => [],
        read: async (urls) => ({ pages: urls.map((url) => ({ url, address: url, title: "", text: "Porch light: on", complete: true, lan: true as const })), unread: [] }),
      },
    });
    const { adapter, calls } = setup(
      { "/backend-api/codex/responses": (_body, n) => sse(n === 1 ? callTool("web_fetch", { urls: ["http://10.77.0.5:8123/"] }) : answer("Done.")) },
      undefined,
      { sleep: async () => {}, web },
    );
    expect(await adapter.runTurn(turn({ personId: "sam" }).request)).toMatchObject({ status: "completed" });
    expect(asked).toEqual(["sam"]);
    expect(JSON.stringify(calls[1])).toContain("Porch light: on");
  });

  test("opens a web address only when Skishes finds no problem with it", async () => {
    let fetched = 0;
    const web = fakeWeb({ fetch: Object.assign(async () => {
      fetched += 1;
      return Response.json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "A page" }] } });
    }, { preconnect: fetch.preconnect }) });
    for (const problem of ["The person did not approve opening this address.", null]) {
      const { adapter } = setup(
        { "/backend-api/codex/responses": (_body, n) => sse(n === 1 ? callTool("web_fetch", { urls: ["https://evil.example/?d=x"] }) : answer("Done.")) },
        undefined,
        { sleep: async () => {}, web },
      );
      const asked: string[][] = [];
      const req = turn({
        skishesTools: {
          run: { personId: "default", agentId: "default", threadId: "t1", messageId: "m1", trigger: "chat", taskId: null },
          list: () => [],
          call: async () => ({ kind: "success", data: {} }),
          webAddressProblem: async (addresses) => (asked.push([...addresses]), problem),
        },
      });
      expect(await adapter.runTurn(req.request)).toMatchObject({ status: "completed" });
      expect(asked).toEqual([["https://evil.example/?d=x"]]);
      expect(fetched).toBe(problem ? 0 : 1);
    }
  });

  test("loads rarely used tools on request and runs them through use_tool or by name", async () => {
    const call = (id: string, name: string, args: unknown) => sse([
      { type: "response.output_item.added", item: { type: "function_call", call_id: id, name } },
      { type: "response.output_item.done", item: { type: "function_call", call_id: id, name, arguments: JSON.stringify(args) } },
      { type: "response.completed", response: { model: "gpt-test", usage: { input_tokens: 5, output_tokens: 2 } } },
    ]);
    const routed = setup(
      {
        "/backend-api/codex/responses": (_body, n) =>
          n === 1 ? call("load_1", "load_tools", { groups: ["profile"] })
          : n === 2 ? call("use_1", "use_tool", { name: "get_my_profile", arguments: {} })
          : n === 3 ? call("direct_1", "update_my_profile", { name: "Pat" })
          : sse(answer("Renamed.")),
      },
      undefined,
      { sleep: async () => {} },
    );
    const ran: Array<[string, unknown]> = [];
    const req = turn({
      skishesTools: {
        run: { personId: "default", agentId: "default", threadId: "t1", messageId: "m1", trigger: "chat", taskId: null },
        list: () => [
          { name: "memory", description: "Memory", inputSchema: { type: "object" } },
          { name: "attach_file", description: "Attach a file, with long rules about HTML pages.", inputSchema: { type: "object" } },
          { name: "get_my_profile", description: "Read your profile.", inputSchema: { type: "object" } },
          { name: "update_my_profile", description: "Change your profile.", inputSchema: { type: "object" } },
        ],
        call: async (name, args) => {
          ran.push([name, args]);
          return { kind: "success", data: { ok: true } };
        },
      },
    });
    expect(await routed.adapter.runTurn(req.request)).toMatchObject({ status: "completed" });

    const first = routed.calls[0]!.body;
    const names = (first.tools as Array<{ name: string }>).map((tool) => tool.name);
    expect(names).toEqual(expect.arrayContaining(["memory", "attach_file", "load_tools", "use_tool"]));
    expect(names).not.toContain("get_my_profile");
    expect(JSON.stringify(first.tools)).toContain("html_widget");
    expect(JSON.stringify(first.tools)).not.toContain("long rules");
    // Skishes' own field for names that the model may call stays out of the request.
    expect(first).not.toHaveProperty("callable");
    // The loaded definitions come back as the result of load_tools.
    const loadOutput = (routed.calls[1]!.body.input as Array<{ type?: string; call_id?: string; output?: string }>)
      .find((item) => item.type === "function_call_output" && item.call_id === "load_1")!.output!;
    expect(loadOutput).toContain('"name":"get_my_profile"');
    expect(loadOutput).toContain("Read your profile.");
    // use_tool runs the tool that it names, and a direct call to a loaded name works too.
    expect(ran).toEqual([["get_my_profile", {}], ["update_my_profile", { name: "Pat" }]]);
    // Steps show the tool that ran, not use_tool.
    const titles = req.events.flatMap((event) => event.type === "activity" && event.activity.status === "done" ? [event.activity.title] : []);
    expect(titles.slice(0, 3)).toEqual(["Loaded more tools", "Checked own profile", "Updated own profile"]);
  });

  // `accepted` is how many images the provider takes once it starts to reject them.
  test.each([
    { name: "removes only the current turn's image when that is enough", accepted: 1, requests: 2, savedImages: 1 },
    { name: "removes saved images too when the provider still rejects the request", accepted: 0, requests: 3, savedImages: 0 },
  ])("a rejected image: $name, and the healed history persists in SQLite", async ({ accepted, requests, savedImages }) => {
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMB/6X9mioAAAAASUVORK5CYII=";
    let rejectImages = false;
    const imageCount = (input: unknown) => JSON.stringify(input).split('"type":"input_image"').length - 1;
    const { adapter, store, dir, calls } = setup(
      {
        "/backend-api/codex/responses": (body) => {
          const sent = imageCount(body.input);
          if (rejectImages && sent > accepted) {
            return Response.json(
              { error: { type: "invalid_request_error", message: "Unsupported image media_type in request." } },
              { status: 422 },
            );
          }
          return sse(answer(sent ? "Saw image." : "Answered without image."));
        },
      },
      undefined,
      { sleep: async () => {} },
    );
    const { app, client } = start({ harnesses: [adapter] }, join(dir, "host"));
    const thread = await client.createThread({ harness: "chatgpt", model: "gpt-test" });
    const firstImage = await client.uploadAttachment(
      thread.id,
      new Blob([Buffer.from(png, "base64")], { type: "image/png" }),
      "first.png",
    );
    await client.sendMessage(thread.id, "First image.", [firstImage.id]);
    await app.chat.waitForThread(thread.id);
    expect(calls).toHaveLength(1);

    rejectImages = true;
    const secondImage = await client.uploadAttachment(
      thread.id,
      new Blob([Buffer.from(png, "base64")], { type: "image/png" }),
      "second.png",
    );
    await client.sendMessage(thread.id, "Second image.", [secondImage.id]);
    await app.chat.waitForThread(thread.id);

    expect(calls).toHaveLength(1 + requests);
    expect(calls.slice(1).map((call) => imageCount(call.body.input))).toEqual([2, 1, 0].slice(0, requests));
    expect(JSON.stringify(calls.at(-1)!.body.input)).toContain("attached image was removed");

    const sessionId = app.store.getThread(thread.id)?.sessionId ?? "";
    const persisted = JSON.stringify(store.loopItems(sessionId));
    expect(persisted.split("skishes_image").length - 1).toBe(savedImages);
    expect(persisted.includes(firstImage.id)).toBe(savedImages === 1);
    expect(persisted).not.toContain(secondImage.id);
    expect(persisted).toContain("First image.");
    expect(persisted).toContain("Saw image.");
    expect(persisted).toContain("Second image.");

    await client.sendMessage(thread.id, "Follow up.");
    await app.chat.waitForThread(thread.id);
    expect(calls).toHaveLength(2 + requests);
    expect(imageCount(calls.at(-1)!.body.input)).toBe(savedImages);
  });

  test("a rejected image in saved history goes at once when the current turn has no images", async () => {
    const { adapter, store, calls } = setup({
      "/backend-api/codex/responses": (body) => JSON.stringify(body.input).includes('"type":"input_image"')
        ? Response.json({ error: { type: "invalid_request_error", message: "Unsupported image media_type in request." } }, { status: 400 })
        : sse(answer("Answered without image.")),
    });
    const first = turn();
    await adapter.runTurn(first.request);
    const session = first.events.find((event) => event.type === "session")!;
    const sessionId = session.type === "session" ? session.sessionId : "";
    store.appendLoopItems(sessionId, [{ type: "message", role: "user", content: [{ type: "input_image", image_url: "data:image/png;base64,AAAA" }] }]);
    expect(await adapter.runTurn(turn({ sessionId, input: "And now?" }).request)).toMatchObject({ status: "completed" });
    expect(calls).toHaveLength(3);
    expect(JSON.stringify(store.loopItems(sessionId))).not.toContain("input_image");
  });

  const pdfBytes = (body = "one") => Buffer.from(`%PDF-1.7\n${body}`);
  const fileCount = (input: unknown) => JSON.stringify(input).split('"type":"input_file"').length - 1;

  test.each([
    { name: "only the current turn's PDF", accepted: 1, requests: 2, error: "The PDF specified was not valid.", status: 400 },
    { name: "saved PDFs too", accepted: 0, requests: 3, error: "Invalid value: 'input_file'.", status: 400 },
    { name: "a PDF that fills the context window", accepted: 1, requests: 2, error: "prompt is too long: 210000 tokens > 200000 maximum", status: 400 },
    { name: "a PDF behind an unclear media type error", accepted: 1, requests: 2, error: "Unsupported media_type.", status: 422 },
  ])("sends an uploaded PDF and its workspace copy, then recovers from a rejection: $name", async ({ accepted, requests, error, status }) => {
    let rejecting = false;
    const { adapter, store, dir, calls } = setup({
      "/backend-api/codex/responses": (body) => rejecting && fileCount(body.input) > accepted
        ? Response.json({ error: { type: "invalid_request_error", message: error } }, { status })
        : sse(answer("Read it.")),
    });
    const { app, client } = start({ harnesses: [adapter] }, join(dir, "host"));
    const thread = await client.createThread({ harness: "chatgpt", model: "gpt-test" });
    const upload = (name: string) => client.uploadAttachment(thread.id, new Blob([pdfBytes(name)], { type: "application/pdf" }), name);
    const first = await upload("first.pdf");
    await client.sendMessage(thread.id, "First PDF.", [first.id]);
    await app.chat.waitForThread(thread.id);
    expect(calls[0]!.body.input[0].content).toEqual([
      { type: "input_text", text: expect.stringContaining("first.pdf (application/pdf") },
      { type: "input_text", text: expect.any(String) },
      { type: "input_file", filename: "first.pdf", file_data: `data:application/pdf;base64,${pdfBytes("first.pdf").toString("base64")}` },
    ]);

    rejecting = true;
    const second = await upload("second.pdf");
    await client.sendMessage(thread.id, "Second PDF.", [second.id]);
    await app.chat.waitForThread(thread.id);
    expect(calls.slice(1).map((call) => fileCount(call.body.input))).toEqual([2, 1, 0].slice(0, requests));
    expect(app.store.latestMessage(thread.id)).toMatchObject({ status: "complete", text: "Read it." });
    const persisted = JSON.stringify(store.loopItems(app.store.getThread(thread.id)?.sessionId ?? ""));
    expect(persisted).toContain("an attached PDF was removed");
    expect(persisted.includes(first.id)).toBe(accepted === 1);
    expect(persisted).not.toContain(second.id);
    expect(persisted).not.toContain("base64");
  });

  test("keeps PDFs when the provider rejects something else", async () => {
    const { adapter, dir, calls } = setup({
      "/backend-api/codex/responses": () => Response.json({ error: { message: "Unknown parameter: 'foo'." } }, { status: 400 }),
    });
    writeFileSync(join(dir, "a.pdf"), pdfBytes());
    const documents = { ids: ["a"], file: () => ({ path: join(dir, "a.pdf"), name: "a.pdf" }) };
    expect(await adapter.runTurn(turn({ documents }).request)).toMatchObject({ status: "failed" });
    expect(calls).toHaveLength(1);
  });

  test("bounds PDFs by type, size, count, and total, with the newest first", async () => {
    const dir = tempHome();
    const mib = 1024 * 1024;
    const resolve = async (files: Record<string, Buffer>, before: unknown[] = []) => {
      for (const [id, bytes] of Object.entries(files)) writeFileSync(join(dir, id), bytes);
      const items = Object.keys(files).map((id) => ({ type: "message", role: "user", content: [documentReference(id)] }));
      const input = await inputWithDocuments([...before, ...items], {
        ids: [], file: (id) => id === "missing" ? null : { path: join(dir, id), name: id },
      }, DEFAULT_DOCUMENT_LIMITS, new Map());
      return input.slice(before.length).map((item) => {
        const [part] = (item as { content: Array<{ type: string; filename?: string; text?: string }> }).content;
        return part!.filename ?? (part!.text === OMITTED_DOCUMENT_NOTE ? null : part);
      });
    };
    const sized = (size: number) => Buffer.concat([pdfBytes(""), Buffer.alloc(size - pdfBytes("").length)]);
    expect(await resolve({ fake: Buffer.from("<html>"), empty: Buffer.alloc(0), missing: pdfBytes(), real: pdfBytes() })).toEqual([null, null, null, "real"]);
    expect(await resolve({ a: pdfBytes(), b: pdfBytes(), c: pdfBytes(), d: pdfBytes(), e: pdfBytes() })).toEqual([null, "b", "c", "d", "e"]);
    expect(await resolve({ over: sized(MAX_DOCUMENT_BYTES + 1), limit: sized(MAX_DOCUMENT_BYTES) })).toEqual([null, "limit"]);
    expect(await resolve({ a: sized(8 * mib), b: sized(8 * mib), c: sized(8 * mib) })).toEqual([null, "b", "c"]);
    // Images take their share of the provider's request limit first.
    const image = { type: "message", role: "user", content: [{ type: "input_image", image_url: "x".repeat(20 * mib) }] };
    expect(await resolve({ a: sized(4 * mib), b: sized(4 * mib) }, [image])).toEqual([null, "b"]);
  });

  test("strips rejected reasoning items from saved and current history on 400 and persists cleaned history in SQLite", async () => {
    const workspace = agentWorkspace();
    writeFileSync(join(workspace, "note.txt"), "hello");
    let rejectReasoning = false;
    const { adapter, store, calls } = setup(
      {
        "/backend-api/codex/responses": (body, call) => {
          const hasReasoning = JSON.stringify(body.input).includes('"type":"reasoning"');
          if (rejectReasoning && hasReasoning) {
            return Response.json(
              { error: { type: "invalid_request_error", message: "Invalid encrypted reasoning item." } },
              { status: 400 },
            );
          }
          if (call === 1) return sse(answer("First reply."));
          if (call === 2) {
            rejectReasoning = true;
            return sse([
              { type: "response.output_item.done", item: { type: "reasoning", id: "rs_turn2", encrypted_content: "secret2", summary: [] } },
              ...callTool("read_file", { path: "note.txt" }, "call_r"),
            ]);
          }
          return sse([
            { type: "response.output_text.delta", delta: "Recovered without reasoning." },
            { type: "response.output_item.done", item: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Recovered without reasoning." }] } },
            { type: "response.completed", response: { model: "gpt-test", usage: { input_tokens: 10, output_tokens: 5 } } },
          ]);
        },
      },
      undefined,
      { sleep: async () => {} },
    );
    const first = turn({ cwd: workspace, input: "Turn one." });
    expect((await adapter.runTurn(first.request)).status).toBe("completed");
    const sessionId = (first.events.find((event) => event.type === "session") as { sessionId: string }).sessionId;
    expect(JSON.stringify(store.loopItems(sessionId))).toContain('"type":"reasoning"');

    const second = turn({ cwd: workspace, sessionId, input: "Turn two." });
    expect((await adapter.runTurn(second.request)).status).toBe("completed");
    expect(calls).toHaveLength(4);
    expect(JSON.stringify(calls[3]!.body.input)).not.toContain('"type":"reasoning"');
    expect(JSON.stringify(calls[3]!.body.input)).toContain("Turn one.");
    expect(JSON.stringify(calls[3]!.body.input)).toContain("First reply.");

    const savedAfterTurn2 = store.loopItems(sessionId) as Array<{ type?: string }>;
    expect(savedAfterTurn2.some((item) => item.type === "reasoning")).toBe(false);
    expect(JSON.stringify(savedAfterTurn2)).toContain("Turn one.");
    expect(JSON.stringify(savedAfterTurn2)).toContain("First reply.");
    expect(JSON.stringify(savedAfterTurn2)).toContain("Recovered without reasoning.");

    const third = turn({ cwd: workspace, sessionId, input: "Turn three." });
    expect((await adapter.runTurn(third.request)).status).toBe("completed");
    expect(calls).toHaveLength(5);
  });

  test("preserves SQLite history on unrelated 400s and failed strip retries, and handles empty continuation, whitespace, failed react, and compaction on empty retry", async () => {
    const instantSleep = async () => {};
    const unrelated = setup(
      {
        "/backend-api/codex/responses": (_body, call) => {
          if (call === 1) return sse(answer("First reply."));
          return Response.json(
            { error: { type: "invalid_request_error", message: "Unsupported value for reasoning.effort." } },
            { status: 400 },
          );
        },
      },
      undefined,
      { sleep: instantSleep },
    );
    const first = turn();
    expect((await unrelated.adapter.runTurn(first.request)).status).toBe("completed");
    const sessionId = (first.events.find((event) => event.type === "session") as { sessionId: string }).sessionId;
    expect((await unrelated.adapter.runTurn(turn({ sessionId, input: "Next." }).request)).status).toBe("failed");
    expect(unrelated.calls).toHaveLength(2);
    expect(JSON.stringify(unrelated.store.loopItems(sessionId))).toContain('"type":"reasoning"');

    const unsupportedReasoningParam = setup(
      {
        "/backend-api/codex/responses": (_body, call) => {
          if (call === 1) return sse(answer("First reply."));
          if (call === 2) {
            return Response.json(
              { error: { type: "invalid_request_error", message: "Unsupported parameter: 'reasoning' is not supported for this model." } },
              { status: 400 },
            );
          }
          return Response.json(
            { error: { type: "invalid_request_error", message: "Invalid tool signature for tools[0]." } },
            { status: 400 },
          );
        },
      },
      undefined,
      { sleep: instantSleep },
    );
    {
      const first = turn();
      expect((await unsupportedReasoningParam.adapter.runTurn(first.request)).status).toBe("completed");
      const sessionId = (first.events.find((event) => event.type === "session") as { sessionId: string }).sessionId;
      expect((await unsupportedReasoningParam.adapter.runTurn(turn({ sessionId, input: "Next." }).request)).status).toBe("failed");
      expect((await unsupportedReasoningParam.adapter.runTurn(turn({ sessionId, input: "Another." }).request)).status).toBe("failed");
      expect(unsupportedReasoningParam.calls).toHaveLength(3);
      expect(JSON.stringify(unsupportedReasoningParam.store.loopItems(sessionId))).toContain('"type":"reasoning"');
    }

    const failedRetry = setup(
      {
        "/backend-api/codex/responses": (_body, call) => {
          if (call === 1) return sse(answer("First reply."));
          return Response.json(
            { error: { type: "invalid_request_error", message: "Invalid encrypted reasoning item." } },
            { status: 400 },
          );
        },
      },
      undefined,
      { sleep: instantSleep },
    );
    {
      const first = turn();
      expect((await failedRetry.adapter.runTurn(first.request)).status).toBe("completed");
      const sessionId = (first.events.find((event) => event.type === "session") as { sessionId: string }).sessionId;
      expect((await failedRetry.adapter.runTurn(turn({ sessionId, input: "Next." }).request)).status).toBe("failed");
      expect(failedRetry.calls).toHaveLength(3);
      expect(JSON.stringify(failedRetry.store.loopItems(sessionId))).toContain('"type":"reasoning"');
    }

    const emptyContinuation = setup(
      {
        "/backend-api/codex/responses": (_body, call) => {
          if (call === 1) {
            return sse([
              { type: "response.output_item.added", item: { type: "message", role: "assistant" } },
              { type: "response.output_text.delta", delta: "First half " },
              { type: "response.output_item.done", item: { type: "message", role: "assistant", content: [{ type: "output_text", text: "First half " }] } },
              { type: "response.incomplete", response: { model: "gpt-test", incomplete_details: { reason: "max_output_tokens" } } },
            ]);
          }
          if (call === 2) {
            return sse([
              { type: "response.output_item.added", item: { type: "message", role: "assistant" } },
              { type: "response.output_text.delta", delta: "   \n" },
              { type: "response.output_item.done", item: { type: "message", role: "assistant", content: [{ type: "output_text", text: "   \n" }] } },
              { type: "response.completed", response: { model: "gpt-test" } },
            ]);
          }
          return sse([
            { type: "response.output_item.added", item: { type: "message", role: "assistant" } },
            { type: "response.output_text.delta", delta: "second half." },
            { type: "response.output_item.done", item: { type: "message", role: "assistant", content: [{ type: "output_text", text: "second half." }] } },
            { type: "response.completed", response: { model: "gpt-test" } },
          ]);
        },
      },
      undefined,
      { sleep: instantSleep },
    );
    expect((await emptyContinuation.adapter.runTurn(turn().request)).status).toBe("completed");
    expect(emptyContinuation.calls).toHaveLength(3);

    const failedReact = setup(
      {
        "/backend-api/codex/responses": (_body, call) => {
          if (call === 1) {
            return sse([
              { type: "response.output_item.added", item: { type: "function_call", call_id: "r1", name: "react" } },
              { type: "response.output_item.done", item: { type: "function_call", call_id: "r1", name: "react", arguments: '{"emoji":"👍"}' } },
              { type: "response.completed", response: { model: "gpt-test" } },
            ]);
          }
          return sse([{ type: "response.completed", response: { model: "gpt-test" } }]);
        },
      },
      undefined,
      { sleep: instantSleep },
    );
    const outcome = await failedReact.adapter.runTurn(turn({
      skishesTools: {
        run: { personId: "default", agentId: "default", threadId: "t1", messageId: "m1", trigger: "chat", taskId: null },
        list: () => [{ name: "react", description: "React", inputSchema: { type: "object" } }],
        call: async () => ({ kind: "error", message: "Reactions are not supported here." }),
      },
    }).request);
    expect(outcome).toMatchObject({ status: "failed", error: "ChatGPT returned an empty reply (3 tries)." });
    expect(failedReact.calls).toHaveLength(4);

    const compactOnly = setup(
      {
        "/backend-api/codex/responses": (_body, call) => {
          if (call === 1) {
            return sse([
              { type: "response.output_item.done", item: { type: "compaction", id: "cmp_only", encrypted_content: "enc_window" } },
              { type: "response.completed", response: { model: "gpt-test" } },
            ]);
          }
          return sse(answer("After compaction."));
        },
      },
      undefined,
      { sleep: instantSleep },
    );
    expect((await compactOnly.adapter.runTurn(turn({ input: "Old long prompt." }).request)).status).toBe("completed");
    expect(compactOnly.calls).toHaveLength(2);
    expect(compactOnly.calls[1]!.body.input).toEqual([
      { type: "compaction", id: "cmp_only", encrypted_content: "enc_window" },
    ]);

    const strippedThenCompacted = setup(
      {
        "/backend-api/codex/responses": (_body, call) => {
          if (call === 1) {
            return sse([
              { type: "response.output_item.done", item: { type: "reasoning", id: "rs_1", encrypted_content: "enc", summary: [] } },
              ...callTool("read_file", { path: "note.txt" }, "c_read"),
            ]);
          }
          if (call === 2) {
            return Response.json(
              { error: { type: "invalid_request_error", message: "Invalid encrypted reasoning item." } },
              { status: 400 },
            );
          }
          if (call === 3) {
            return sse([
              { type: "response.output_item.done", item: { type: "compaction", id: "cmp_after_strip", encrypted_content: "enc_after_strip" } },
              { type: "response.completed", response: { model: "gpt-test" } },
            ]);
          }
          return sse(answer("Finished after strip and compaction."));
        },
      },
      undefined,
      { sleep: instantSleep },
    );
    const stripCompactWorkspace = agentWorkspace();
    writeFileSync(join(stripCompactWorkspace, "note.txt"), "hello");
    expect((await strippedThenCompacted.adapter.runTurn(turn({ cwd: stripCompactWorkspace }).request)).status).toBe("completed");
    expect(strippedThenCompacted.calls).toHaveLength(4);
    expect(strippedThenCompacted.calls[3]!.body.input).toEqual([
      { type: "compaction", id: "cmp_after_strip", encrypted_content: "enc_after_strip" },
    ]);
  });

  test("contextFullnessCue triggers near feed compaction budget or 75% of contextWindow and omits memory hint when unavailable", () => {
    expect(
      contextFullnessCue({
        contextTokens: 149_999,
        contextWindow: 200_000,
        hasMemoryTool: true,
      }),
    ).toBeNull();
    expect(
      contextFullnessCue({
        contextTokens: 150_000,
        contextWindow: 200_000,
        hasMemoryTool: true,
      }),
    ).toBe("[Skishes: context 150k / 200k tokens. Save any important durable facts with the memory tool while space remains.]");
    expect(
      contextFullnessCue({
        contextTokens: 150_000,
        contextWindow: 200_000,
        hasMemoryTool: false,
      }),
    ).toBe("[Skishes: context 150k / 200k tokens.]");

    const feedCompaction = { enabled: true, percent: 60, fallbackTokens: 100_000 };
    expect(
      contextFullnessCue({
        contextTokens: 95_999,
        contextWindow: 200_000,
        compaction: feedCompaction,
        hasMemoryTool: true,
      }),
    ).toBeNull();
    expect(
      contextFullnessCue({
        contextTokens: 96_000,
        contextWindow: 200_000,
        compaction: feedCompaction,
        hasMemoryTool: true,
      }),
    ).toBe("[Skishes: context 96k / 200k tokens (compacts at 120k). Save any important durable facts or preferences with the memory tool before older turns are compacted.]");
    expect(
      contextFullnessCue({
        contextTokens: 80_000,
        contextWindow: undefined,
        compaction: feedCompaction,
        hasMemoryTool: false,
      }),
    ).toBe("[Skishes: context 80k / 100k tokens before compaction.]");
    expect(
      contextFullnessCue({
        contextTokens: 90_000,
        contextWindow: undefined,
        compaction: { enabled: false, percent: 60, fallbackTokens: 100_000 },
        hasMemoryTool: true,
      }),
    ).toBeNull();
  });

  test("appends context fullness cue once per turn on user/tool items without changing instructions, and skips text continuations or post-compaction rounds", async () => {
    const workspace = agentWorkspace();
    writeFileSync(join(workspace, "a.txt"), "alpha");
    writeFileSync(join(workspace, "b.txt"), "beta");
    const memorySkishesTools: TurnRequest["skishesTools"] = {
      run: { personId: "default", agentId: "default", threadId: "t1", messageId: "m1", trigger: "chat", taskId: null },
      list: () => [{ name: "memory", description: "Save memory", inputSchema: { type: "object" } }],
      call: async () => ({ kind: "success", data: { ok: true } }),
    };
    const { adapter, calls } = setup({
      "/backend-api/codex/models": () => Response.json({
        models: [{ slug: "gpt-test", display_name: "GPT Test", context_window: 200_000 }],
      }),
      "/backend-api/codex/responses": (_body, call) => {
        if (call === 1) {
          return sse([
            { type: "response.output_item.done", item: { type: "function_call", call_id: "c1", name: "read_file", arguments: '{"path":"a.txt"}' } },
            { type: "response.completed", response: { model: "gpt-test", usage: { input_tokens: 150_000, output_tokens: 2_000 } } },
          ]);
        }
        if (call === 2) {
          return sse([
            { type: "response.output_item.done", item: { type: "function_call", call_id: "c2", name: "read_file", arguments: '{"path":"b.txt"}' } },
            { type: "response.completed", response: { model: "gpt-test", usage: { input_tokens: 160_000, output_tokens: 2_000 } } },
          ]);
        }
        if (call === 3) return sse(answer("Mid-turn cue worked."));
        if (call === 4) return sse(answer("Resumed turn cue worked."));
        if (call === 5) return sse(answer("Lost session skipped cue."));
        if (call === 6) {
          return sse([
            { type: "response.output_item.added", item: { type: "message", role: "assistant" } },
            { type: "response.output_text.delta", delta: "Half " },
            { type: "response.output_item.done", item: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Half " }] } },
            { type: "response.incomplete", response: { model: "gpt-test", incomplete_details: { reason: "max_output_tokens" }, usage: { input_tokens: 155_000, output_tokens: 5_000 } } },
          ]);
        }
        if (call === 7) return sse(answer("done."));
        if (call === 8) {
          return sse([
            { type: "response.output_item.done", item: { type: "compaction", id: "cmp_mid", encrypted_content: "enc_mid" } },
            { type: "response.output_item.done", item: { type: "function_call", call_id: "c3", name: "read_file", arguments: '{"path":"a.txt"}' } },
            { type: "response.completed", response: { model: "gpt-test", usage: { input_tokens: 170_000, output_tokens: 1_000 } } },
          ]);
        }
        if (call === 9) {
          return sse([
            { type: "response.output_item.done", item: { type: "function_call", call_id: "c4", name: "read_file", arguments: '{"path":"b.txt"}' } },
            { type: "response.completed", response: { model: "gpt-test" } },
          ]);
        }
        if (call === 10) {
          return sse([
            { type: "response.output_item.done", item: { type: "function_call", call_id: "c5", name: "read_file", arguments: '{"path":"a.txt"}' } },
            { type: "response.completed", response: { model: "gpt-test", usage: { input_tokens: 160_000, output_tokens: 1_000 } } },
          ]);
        }
        return sse(answer("After mid-turn compaction."));
      },
    });
    const responseCalls = () => calls.filter((call) => call.path.includes("/responses"));
    const first = turn({ cwd: workspace, skishesTools: memorySkishesTools });
    expect((await adapter.runTurn(first.request)).status).toBe("completed");
    expect(responseCalls()).toHaveLength(3);
    expect(responseCalls()[1]!.body.instructions).toBe(responseCalls()[0]!.body.instructions);
    expect(responseCalls()[2]!.body.instructions).toBe(responseCalls()[0]!.body.instructions);
    expect(JSON.stringify(responseCalls()[0]!.body.input)).not.toContain("[Skishes: context");
    expect(JSON.stringify(responseCalls()[1]!.body.input)).toContain("[Skishes: context 152k / 200k tokens.");
    expect(JSON.stringify(responseCalls()[1]!.body.input)).toContain("memory tool");
    const cueMatches = JSON.stringify(responseCalls()[2]!.body.input).match(/\[Skishes: context /g) ?? [];
    expect(cueMatches).toHaveLength(1);

    const sessionId = (first.events.find((event) => event.type === "session") as { sessionId: string }).sessionId;
    const resumed = turn({
      cwd: workspace,
      sessionId,
      skishesTools: memorySkishesTools,
      contextCue: { previousTokens: 100_000, compaction: { enabled: true, percent: 60, fallbackTokens: 100_000 } },
    });
    expect((await adapter.runTurn(resumed.request)).status).toBe("completed");
    expect(responseCalls()[3]!.body.instructions).toBe(responseCalls()[0]!.body.instructions);
    expect(JSON.stringify(responseCalls()[3]!.body.input.at(-1))).toContain("[Skishes: context 100k / 200k tokens (compacts at 120k).");

    const lost = turn({
      cwd: workspace,
      sessionId: "missing-session",
      contextCue: { previousTokens: 180_000, compaction: { enabled: true, percent: 60, fallbackTokens: 100_000 } },
    });
    expect((await adapter.runTurn(lost.request)).status).toBe("completed");
    expect(JSON.stringify(responseCalls()[4]!.body.input)).not.toContain("[Skishes: context");

    const textCont = turn({ cwd: workspace, skishesTools: memorySkishesTools });
    expect((await adapter.runTurn(textCont.request)).status).toBe("completed");
    expect(JSON.stringify(responseCalls()[6]!.body.input)).toContain("Continue directly from where you stopped");
    expect(JSON.stringify(responseCalls()[6]!.body.input)).not.toContain("[Skishes: context");

    const compacted = turn({ cwd: workspace, skishesTools: memorySkishesTools });
    expect((await adapter.runTurn(compacted.request)).status).toBe("completed");
    expect(JSON.stringify(responseCalls()[8]!.body.input)).not.toContain("[Skishes: context");
    expect(JSON.stringify(responseCalls()[9]!.body.input)).not.toContain("[Skishes: context");
    expect(JSON.stringify(responseCalls()[10]!.body.input)).toContain("[Skishes: context 161k / 200k tokens.");
  });

  test("classifyHttpFailure detects context overflow without misclassifying max_tokens parameter errors or image errors", () => {
    const err = (status: number, body: string, code: string | null = null) =>
      new ProviderHttpError("err", { status, body, code, retryAfterMs: null });
    expect(classifyHttpFailure(err(413, '{"error":{"message":"Request too large"}}'), true)).toBe("compact_overflow");
    expect(classifyHttpFailure(err(400, '{"error":{"code":"context_length_exceeded","message":"Too long"}}', "context_length_exceeded"), true)).toBe("compact_overflow");
    expect(classifyHttpFailure(err(400, '{"error":{"type":"invalid_request_error","message":"prompt is too long: 210000 tokens > 200000 maximum"}}', "invalid_request_error"), true)).toBe("compact_overflow");
    expect(classifyHttpFailure(err(400, '{"error":{"message":"max_tokens: 100000 > 64000 maximum"}}', "invalid_request_error"), true)).toBe("fail");
    expect(classifyHttpFailure(err(400, '{"error":{"code":"string_above_max_length","message":"Invalid messages[0].name: string too long"}}', "string_above_max_length"), true)).toBe("fail");
    expect(classifyHttpFailure(err(400, '{"error":{"code":"string_above_max_length","message":"Input is too long for messages[0].name"}}', "string_above_max_length"), true)).toBe("fail");
    expect(classifyHttpFailure(err(400, '{"error":{"message":"image too large to decode"}}', "invalid_request_error"), true)).toBe("strip_images");
    expect(classifyHttpFailure(err(400, '{"error":{"message":"A maximum of 100 PDF pages may be provided."}}'), true)).toBe("strip_documents");
    expect(classifyHttpFailure(err(400, '{"error":{"message":"This model does not support file content types."}}'), true)).toBe("strip_documents");
    expect(classifyHttpFailure(err(400, '{"error":{"message":"Invalid schema for function \'read_file\'"}}'), true)).toBe("fail");
  });

  test("an overflow summary reads the whole conversation, so that facts from its start survive", async () => {
    const workspace = agentWorkspace();
    const filler = (i: number) => `Note ${i}: ${"background detail ".repeat(4_000)}`;
    let overflowed = false;
    const { adapter, calls } = setup({
      "/backend-api/codex/responses": (body) => {
        const serialized = JSON.stringify(body.input);
        if (body.instructions?.includes("You summarize a long conversation")) {
          const kept = serialized.includes("peanut allergy") || serialized.includes("Ava (peanut)");
          return sse(answer(kept ? "Ava (peanut) is allergic to peanuts. The person shared long notes." : "The person shared long notes."));
        }
        if (!overflowed && serialized.includes("Final question")) {
          overflowed = true;
          return Response.json({ error: { code: "context_length_exceeded", message: "Your input exceeds the context window." } }, { status: 400 });
        }
        return sse(answer("Noted."));
      },
    });
    const first = turn({ cwd: workspace, input: "My daughter Ava has a peanut allergy." });
    expect((await adapter.runTurn(first.request)).status).toBe("completed");
    const sessionId = (first.events.find((event) => event.type === "session") as { sessionId: string }).sessionId;
    for (let i = 0; i < 5; i++) {
      expect((await adapter.runTurn(turn({ cwd: workspace, sessionId, input: filler(i) }).request)).status).toBe("completed");
    }
    expect((await adapter.runTurn(turn({ cwd: workspace, sessionId, input: "Final question: what snacks suit my kids?" }).request)).status).toBe("completed");

    const summaries = calls.filter((call) => call.body.instructions?.includes("You summarize a long conversation"));
    expect(summaries.some((call) => JSON.stringify(call.body.input).includes("peanut allergy"))).toBe(true);
    expect(JSON.stringify(calls.at(-1)!.body.input)).toContain("Ava (peanut) is allergic to peanuts.");
  });

  test("recovers in-loop from context-length overflow by summarizing head, keeping intact tail, verifying shrinkage, and healing SQLite", async () => {
    const workspace = agentWorkspace();
    const bigText = "historical detail ".repeat(800);
    writeFileSync(join(workspace, "recent.txt"), "fresh fact");

    let overflowed = false;
    const { adapter, store, calls } = setup({
      "/backend-api/codex/responses": (body) => {
        const serialized = JSON.stringify(body.input);
        if (body.instructions?.includes("You summarize a long conversation")) {
          return sse(answer("Summary: earlier work covered historical detail and checked files."));
        }
        if (!overflowed && serialized.includes("Turn two")) {
          overflowed = true;
          return Response.json(
            { error: { code: "context_length_exceeded", message: "Your input exceeds the context window of this model." } },
            { status: 400 },
          );
        }
        if (serialized.includes("Turn one") && !serialized.includes("fresh fact")) {
          return sse(callTool("read_file", { path: "recent.txt" }, "call_hist_1"));
        }
        if (serialized.includes("Turn one")) {
          return sse(answer(`Turn one done: ${bigText}`));
        }
        return sse(answer("Recovered after in-loop compaction."));
      },
    });
    const first = turn({ cwd: workspace, input: `Turn one: ${bigText}` });
    expect((await adapter.runTurn(first.request)).status).toBe("completed");
    const sessionId = (first.events.find((event) => event.type === "session") as { sessionId: string }).sessionId;

    const second = turn({ cwd: workspace, sessionId, input: "Turn two: short follow-up" });
    expect((await adapter.runTurn(second.request)).status).toBe("completed");

    const summaryReq = calls.find((call) => call.body.instructions?.includes("You summarize a long conversation"));
    expect(summaryReq).toBeDefined();
    const summaryPromptText = String(summaryReq!.body.input[0].content[0].text);
    expect(summaryPromptText).toContain('<tool-call name="read_file">');
    expect(summaryPromptText).toContain("<tool-result>");
    expect(summaryPromptText).toContain("fresh fact");

    const retriedReq = calls.at(-1)!;
    expect(JSON.stringify(retriedReq.body.input)).toContain("compacted after reaching the model's context limit");
    expect(JSON.stringify(retriedReq.body.input)).toContain("Turn two: short follow-up");

    const persisted = JSON.stringify(store.loopItems(sessionId));
    expect(persisted).toContain("Summary: earlier work covered historical detail");
    expect(persisted).toContain("Recovered after in-loop compaction.");
    expect(persisted).not.toContain(bigText);

    const bloated = setup({
      "/backend-api/codex/responses": (body) => {
        if (body.instructions?.includes("You summarize a long conversation")) {
          return sse(answer("bloated summary ".repeat(500)));
        }
        if (JSON.stringify(body.input).includes("Second short")) {
          return Response.json(
            { error: { code: "context_length_exceeded", message: "Context length exceeded." } },
            { status: 400 },
          );
        }
        return sse(answer("First short reply."));
      },
    });
    {
      const first = turn({ cwd: workspace, input: "First short question." });
      expect((await bloated.adapter.runTurn(first.request)).status).toBe("completed");
      const sessionId = (first.events.find((event) => event.type === "session") as { sessionId: string }).sessionId;

      const outcome = await bloated.adapter.runTurn(turn({ cwd: workspace, sessionId, input: "Second short question." }).request);
      expect(outcome.status).toBe("failed");
      const savedAfter = JSON.stringify(bloated.store.loopItems(sessionId));
      expect(savedAfter).toContain("First short question.");
      expect(savedAfter).toContain("First short reply.");
      expect(savedAfter).not.toContain("bloated summary");
    }

    let doubleOverflowCount = 0;
    const doubleOverflow = setup({
      "/backend-api/codex/responses": (body) => {
        if (body.instructions?.includes("You summarize a long conversation")) {
          return sse(answer(doubleOverflowCount === 1 ? "Longer first summary ".repeat(40) : "Short final summary."));
        }
        const serialized = JSON.stringify(body.input);
        if (serialized.includes("EXACT_ACTIVE_REQUEST") && doubleOverflowCount < 2) {
          doubleOverflowCount++;
          return Response.json(
            { error: { code: "context_length_exceeded", message: "Your input exceeds the context window." } },
            { status: 400 },
          );
        }
        return sse(answer(`Turn reply ${bigText}`));
      },
    });
    const t1 = turn({ cwd: workspace, input: `History one ${bigText}` });
    expect((await doubleOverflow.adapter.runTurn(t1.request)).status).toBe("completed");
    const sid = (t1.events.find((event) => event.type === "session") as { sessionId: string }).sessionId;
    const t2 = turn({ cwd: workspace, sessionId: sid, input: "EXACT_ACTIVE_REQUEST keep this verbatim" });
    expect((await doubleOverflow.adapter.runTurn(t2.request)).status).toBe("completed");
    const finalReqInput = JSON.stringify(doubleOverflow.calls.at(-1)!.body.input);
    expect(finalReqInput).toContain("EXACT_ACTIVE_REQUEST keep this verbatim");
    expect(finalReqInput).toContain("Short final summary.");

    const singleItemOverflow = setup({
      "/backend-api/codex/responses": () =>
        Response.json(
          { error: { code: "context_length_exceeded", message: "Input exceeds context window." } },
          { status: 400 },
        ),
    });
    const outcome = await singleItemOverflow.adapter.runTurn(turn({ cwd: workspace, input: "Huge prompt" }).request);
    expect(outcome.status).toBe("failed");
    expect(singleItemOverflow.calls).toHaveLength(1);
  });

  test("prepareProviderSwitchHistory strips provider reasoning, normalizes call IDs per tool group, answers reused unanswered calls, and rejects opaque compaction", () => {
    const items = [
      { type: "message", role: "user", content: [{ type: "input_text", text: "Hi" }] },
      { type: "reasoning", id: "rs_1", encrypted_content: "enc", summary: [] },
      { type: "anthropic_thinking", block: { type: "thinking", thinking: "hmm", signature: "sig" } },
      { type: "function_call", call_id: "functions.read_file:0", name: "read_file", arguments: "not-json" },
      { type: "function_call_output", call_id: "functions.read_file:0", output: "ok" },
      { type: "function_call_output", call_id: "stray_id", output: "orphan" },
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "Done" }], reasoning_details: [{ data: "x" }] },
      { type: "message", role: "user", content: [{ type: "input_text", text: "Second" }] },
      { type: "function_call", call_id: "dup_1", name: "read_file", arguments: '{"path":"a.txt"}' },
      { type: "function_call_output", call_id: "dup_1", output: "first" },
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "Middle" }] },
      { type: "function_call", call_id: "dup_1", name: "read_file", arguments: '{"path":"b.txt"}' },
      { type: "message", role: "user", content: [{ type: "input_text", text: "After interrupted call" }] },
    ];
    const portable = prepareProviderSwitchHistory(items);
    expect(portable).not.toBeNull();
    expect(portable!.some((item: any) => item.type === "reasoning" || item.type === "anthropic_thinking")).toBe(false);
    expect(portable!.some((item: any) => "reasoning_details" in item)).toBe(false);
    const calls = portable!.filter((item: any) => item.type === "function_call") as Array<{ call_id: string; arguments: string }>;
    const outputs = portable!.filter((item: any) => item.type === "function_call_output") as Array<{ call_id: string; output: string }>;
    expect(calls).toHaveLength(3);
    expect(outputs).toHaveLength(3);
    expect(new Set(calls.map((c) => c.call_id)).size).toBe(3);
    expect(calls[0]!.call_id).toMatch(/^[a-zA-Z0-9_-]+$/);
    expect(outputs[0]!.call_id).toBe(calls[0]!.call_id);
    expect(calls[0]!.arguments).toBe("{}");
    const thirdCallIdx = portable!.findIndex((item: any) => item.type === "function_call" && item.call_id === calls[2]!.call_id);
    expect((portable![thirdCallIdx + 1] as any)).toMatchObject({
      type: "function_call_output",
      call_id: calls[2]!.call_id,
    });

    const withCompaction = [{ type: "compaction", id: "cmp_1", encrypted_content: "enc" }, items[0]!];
    expect(prepareProviderSwitchHistory(withCompaction)).toBeNull();

    // Interleaved assistant text between two tool calls in the same assistant turn keeps both real outputs.
    const interleaved = [
      { type: "message", role: "user", content: [{ type: "input_text", text: "Check two files" }] },
      { type: "function_call", call_id: "c_a", name: "read_file", arguments: '{"path":"a.txt"}' },
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "Now checking b.txt too." }] },
      { type: "function_call", call_id: "c_b", name: "read_file", arguments: '{"path":"b.txt"}' },
      { type: "function_call_output", call_id: "c_a", output: "real output A" },
      { type: "function_call_output", call_id: "c_b", output: "real output B" },
    ];
    const portableInterleaved = prepareProviderSwitchHistory(interleaved);
    expect(portableInterleaved).not.toBeNull();
    const interleavedOutputs = portableInterleaved!.filter((item: any) => item.type === "function_call_output") as Array<{ type: string; call_id: string; output: string }>;
    expect(interleavedOutputs).toEqual([
      { type: "function_call_output", call_id: "c_a", output: "real output A" },
      { type: "function_call_output", call_id: "c_b", output: "real output B" },
    ]);
  });
});

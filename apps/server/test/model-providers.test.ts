import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { ALL_BUILT_IN_TOOLS, type ModelProviderId } from "@skishes/protocol";
import { ChatGptLoopAdapter, chatGptUsage, stripReasoningItems } from "../src/harness/chatgpt/adapter.ts";
import { ApiModelProvider } from "../src/harness/chatgpt/api-provider.ts";
import { ClaudeSubscription, claudeUsage } from "../src/harness/chatgpt/claude-subscription.ts";
import type { HarnessEvent, TurnRequest } from "../src/harness/types.ts";
import { ModelProviderSettings } from "../src/model-provider-settings.ts";
import { Store } from "../src/store.ts";
import { testHosts } from "./fixtures/test-app.ts";

const { defer, start, tempHome } = testHosts();

/**
 * A new temporary folder with a history store, provider settings, and an empty workspace in it,
 * which all go away after the test.
 */
function tempStore() {
  const root = tempHome();
  const store = new Store(join(root, "skishes.db"));
  defer(() => store.close());
  const workspace = join(root, "workspace");
  mkdirSync(workspace);
  return { root, store, workspace, settings: new ModelProviderSettings(join(root, "auth", "providers.json")) };
}

/** A turn request without a session, a model choice, or network access, with `overrides` on top. */
function turnRequest(overrides: Partial<TurnRequest> & Pick<TurnRequest, "input" | "cwd">): TurnRequest {
  return {
    sessionId: null,
    instructions: "Be brief.",
    model: null,
    effort: null,
    fast: false,
    access: { hostCommands: false, network: false, builtInTools: ALL_BUILT_IN_TOOLS, writableFolders: [] },
    signal: new AbortController().signal,
    emit: () => {},
    ...overrides,
  };
}

function events(lines: unknown[]) {
  return new Response(lines.map((line) => `data: ${typeof line === "string" ? line : JSON.stringify(line)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}

const outputItem = { type: "message", role: "assistant", content: [{ type: "output_text", text: "Ready." }] };
const chatStream = (text: string) => events([
  { model: "fixture", choices: [{ index: 0, delta: { content: text }, finish_reason: null }] },
  { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }, "[DONE]",
]);

test.each([
  ["openai", "https://api.openai.com/v1", "/responses", "authorization"],
  ["anthropic", "https://api.anthropic.com/v1", "/messages", "x-api-key"],
  ["openrouter", "https://openrouter.ai/api/v1", "/chat/completions", "authorization"],
] as const)("%s lists its own models and streams through the native loop", async (id, origin, path, header) => {
  const { root, store, settings, workspace } = tempStore();
  const settingsFile = join(root, "auth", "providers.json");
  expect(settings.configure(id, { apiKey: "fixture-key", model: "fixture" })).toEqual({ hasKey: true, model: "fixture" });
  expect(statSync(settingsFile).mode & 0o777).toBe(0o600);
  const response = wireAnswer(id);
  const outbound: unknown[] = [];
  const provider = new ApiModelProvider(id, settings, (async (input, init) => {
    const headers = new Headers(init?.headers);
    expect(headers.get(header)).toBe(id === "anthropic" ? "fixture-key" : "Bearer fixture-key");
    expect(headers.has("ChatGPT-Account-ID")).toBe(false);
    expect(headers.has("originator")).toBe(false);
    expect(init?.redirect).toBe("error");
    if (String(input) === `${origin}/models`) return Response.json({ data: [{ id: "fixture", supported_parameters: ["tools"] }] });
    expect(String(input)).toBe(origin + path);
    const body = JSON.parse(String(init?.body));
    expect(body.model).toBe("fixture");
    expect(body.stream).toBe(true);
    expect(body.tools.some((tool: { name?: string; function?: { name?: string } }) => (tool.name ?? tool.function?.name) === "read_file")).toBe(true);
    outbound.push(body);
    return response();
  }) as typeof fetch);
  const loop = new ChatGptLoopAdapter({ provider, history: store });
  expect(await loop.status()).toMatchObject({ id, ready: true, configuration: { hasKey: true } });
  expect(await loop.listModels()).toEqual([{ name: "fixture", id: "fixture", isDefault: true }]);
  const output: HarnessEvent[] = [];
  const sentAt = "[Skishes: sent on Saturday, December 12, 2026, 3:00 PM (UTC).]";
  const turn: TurnRequest = turnRequest({
    input: "Hello", sentAt, cwd: workspace, instructions: "Answer briefly.", emit: (event) => output.push(event),
  });
  expect(await loop.runTurn(turn)).toMatchObject({ status: "completed", report: { resolvedModel: "fixture" } });
  expect(output).toContainEqual({ type: "text", text: "Ready." });
  const session = output.find((event) => event.type === "session");
  expect(session).toBeDefined();
  const later = "[Skishes: sent on Saturday, December 12, 2026, 3:05 PM (UTC).]";
  expect(await loop.runTurn({ ...turn, input: "Continue", sentAt: later, sessionId: session?.sessionId ?? null })).toMatchObject({ status: "completed" });
  expect(JSON.stringify(outbound[1])).toContain("Ready.");
  // Each message keeps its own time, in the same place, in every later request.
  type Body = { input?: Array<{ role?: string }>; messages?: Array<{ role?: string }> };
  const userMessages = (body: unknown) => ((body as Body).input ?? (body as Body).messages ?? []).filter((item) => item.role === "user");
  expect(JSON.stringify(userMessages(outbound[0])[0])).toContain(sentAt);
  expect(userMessages(outbound[1])[0]).toEqual(userMessages(outbound[0])[0]!);
  expect(JSON.stringify(userMessages(outbound[1])[1])).toContain(later);
});

test("a provider's model list gives the context window, and complete() sends one request without tools", async () => {
  const { store, settings, workspace } = tempStore();
  settings.configure("openrouter", { apiKey: "fixture-key", model: "fixture" });
  const bodies: Array<Record<string, unknown>> = [];
  const provider = new ApiModelProvider("openrouter", settings, (async (input, init) => {
    if (String(input).endsWith("/models")) {
      return Response.json({ data: [{ id: "fixture", context_length: 8_000, supported_parameters: ["tools"] }] });
    }
    bodies.push(JSON.parse(String(init?.body)));
    return events([
      { model: "fixture", choices: [{ index: 0, delta: { content: "Short summary." }, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
      { choices: [], usage: { prompt_tokens: 120, completion_tokens: 6 } },
      "[DONE]",
    ]);
  }) as typeof fetch);
  const loop = new ChatGptLoopAdapter({ provider, history: store });
  const outcome = await loop.runTurn(turnRequest({ input: "Hello", cwd: workspace, instructions: "Answer briefly." }));
  expect(outcome).toMatchObject({ status: "completed", report: { usage: { contextTokens: 126, contextWindow: 8_000 } } });

  const signal = new AbortController().signal;
  expect(await loop.complete({ model: null, instructions: "Summarize.", input: "The talk.", signal })).toBe("Short summary.");
  expect(bodies[1]).toMatchObject({ model: "fixture", messages: [{ role: "system", content: "Summarize." }, { role: "user" }] });
  expect(JSON.stringify(bodies[1]!.messages)).toContain("The talk.");
  expect(bodies[1]!.tools).toBeUndefined();
});

function wireAnswer(id: ModelProviderId | "local"): () => Response {
  if (id === "openai") return () => events([
    { type: "response.output_text.delta", delta: "Ready." },
    { type: "response.output_item.done", item: outputItem },
    { type: "response.completed", response: { model: "fixture" } },
  ]);
  if (id === "anthropic") return () => events([
    { type: "message_start", message: { model: "fixture" } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Ready." } },
    { type: "content_block_stop", index: 0 }, { type: "message_delta", delta: { stop_reason: "end_turn" } },
    { type: "message_stop" },
  ]);
  return () => chatStream("Ready.");
}

const claudeFixture = [process.execPath, join(import.meta.dir, "fixtures", "fake-claude-subscription.ts")];

test("Claude Subscription runs Skishes' file tool and replays the result in Claude Code", async () => {
  const { store, workspace: cwd } = tempStore();
  const priorKey = process.env.ANTHROPIC_API_KEY;
  const priorUrl = process.env.ANTHROPIC_BASE_URL;
  process.env.ANTHROPIC_API_KEY = "fixture-api-key";
  process.env.ANTHROPIC_BASE_URL = "https://fixture.invalid";
  try {
    writeFileSync(join(cwd, "sample.txt"), "fixture result");
    const loop = new ChatGptLoopAdapter({ history: store, subscription: new ClaudeSubscription(claudeFixture) });
    expect(await loop.status()).toMatchObject({ id: "claude-subscription", ready: true, signedIn: true });
    const output: HarnessEvent[] = [];
    const turn = (effort: string | null, fast = false, model: string | null = null): TurnRequest => turnRequest({
      input: "What is in sample.txt?",
      cwd,
      instructions: "Answer briefly.",
      model,
      effort,
      fast,
      emit: (event) => output.push(event),
    });
    expect(await loop.runTurn(turn(null))).toMatchObject({ status: "completed", report: { resolvedModel: "claude-fixture" } });
    expect(output).toContainEqual({ type: "text", text: "fixture result" });
    expect(output).toContainEqual(expect.objectContaining({
      type: "activity", activity: expect.objectContaining({ title: "Read sample.txt", status: "done" }),
    }));

    // Claude Code takes the level as --effort. It has no fast mode in print mode, and a level
    // that the model does not offer falls back to the model's default.
    const models = await loop.listModels();
    expect(models.find((model) => model.isDefault)).toEqual({
      id: "claude-sonnet-5-5", name: "Sonnet 5.5", isDefault: true,
      efforts: ["low", "medium", "high", "xhigh", "max"], defaultEffort: "medium",
    });
    expect(await loop.runTurn(turn("xhigh", true))).toMatchObject({ report: { resolvedModel: "claude-fixture-xhigh" } });
    expect(await loop.runTurn(turn("ultra"))).toMatchObject({ report: { resolvedModel: "claude-fixture" } });

    // Every model is named by its number. Opus 4.6 has no extra high level, and Haiku 4.5 has no levels.
    expect(models.map((model) => model.name)).toEqual([
      "Fable 5.2", "Opus 5.6", "Opus 5.5", "Opus 5", "Opus 4.8", "Opus 4.7", "Opus 4.6",
      "Sonnet 5.5", "Sonnet 5", "Sonnet 4.6", "Haiku 5.5", "Haiku 4.5",
    ]);
    expect(await loop.runTurn(turn("xhigh", false, "claude-opus-4-6"))).toMatchObject({ report: { resolvedModel: "claude-fixture" } });
    expect(await loop.runTurn(turn("high", false, "claude-haiku-4-5"))).toMatchObject({ report: { resolvedModel: "claude-fixture" } });
    // An alias that an older Skishes saved still runs, as the model that it pointed to, with its levels.
    expect(await loop.runTurn(turn("max", false, "opus"))).toMatchObject({ report: { resolvedModel: "claude-fixture-max" } });
  } finally {
    if (priorKey === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = priorKey;
    if (priorUrl === undefined) delete process.env.ANTHROPIC_BASE_URL;
    else process.env.ANTHROPIC_BASE_URL = priorUrl;
  }
});

test("Claude Subscription shows the reason that Claude Code gives for a rejected request", async () => {
  const { store, workspace: cwd } = tempStore();
  const loop = new ChatGptLoopAdapter({ history: store, subscription: new ClaudeSubscription([...claudeFixture, "api-error"]) });
  const outcome = await loop.runTurn(turnRequest({ input: "Hi", cwd, instructions: "Answer briefly." }));
  expect(outcome).toMatchObject({
    status: "failed",
    error: "Claude Code rejected the request: API Error: 400 messages: text content blocks must be non-empty",
  });
});

/** A 16-bit PNG of noise, which takes about 6 bytes a pixel, as a phone's screenshot can. */
function noisePng(width: number, height: number): Buffer {
  const row = width * 6 + 1;
  const raw = Buffer.alloc(row * height);
  for (let at = 0; at < raw.length; at += 65_536) crypto.getRandomValues(raw.subarray(at, at + 65_536));
  for (let y = 0; y < height; y++) raw[y * row] = 0;
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header.set([16, 2], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** A conversation on Claude Subscription, where each turn can run another version of the fake Claude Code. */
function claudeConversation(files: Record<string, Buffer>) {
  const { root, store, workspace: cwd } = tempStore();
  for (const [id, bytes] of Object.entries(files)) writeFileSync(join(root, id), bytes);
  let sessionId: string | null = null;
  return {
    items: () => store.loopItems(sessionId!),
    addHistory: (items: unknown[]) => store.appendLoopItems(sessionId!, items),
    async send(mode: string[], input: string, ids: string[] = [], pdfIds: string[] = []) {
      let text = "";
      const loop = new ChatGptLoopAdapter({ history: store, subscription: new ClaudeSubscription([...claudeFixture, ...mode]) });
      const outcome = await loop.runTurn(turnRequest({
        input, cwd, sessionId,
        images: { ids, file: (id) => files[id] ? { path: join(root, id), mimeType: "image/png" } : null },
        documents: { ids: pdfIds, file: (id) => files[id] ? { path: join(root, id), name: `${id}.pdf` } : null },
        emit: (event) => {
          if (event.type === "session") sessionId = event.sessionId;
          if (event.type === "text") text += event.text;
        },
      }));
      const seen = text ? JSON.parse(text) as { images: Array<{ type: string; data: string }>; documents: Array<{ title: string; type: string; data: string }>; omitted: number } : null;
      return { outcome, seen };
    },
  };
}

test("Claude Subscription answers a chat again after a large image made earlier answers fail", async () => {
  const large = noisePng(1000, 850);
  const small = noisePng(20, 20);
  expect(large.byteLength).toBeGreaterThan(5_000_000);
  const chat = claudeConversation({ large, small });
  // Claude Code's own reason shows when it stops without an answer.
  const failed = { status: "failed", error: expect.stringContaining("Claude Code stopped before completing the request: Error: Settings file exceeds the 2MiB limit") };
  expect((await chat.send(["crash"], "Look at this.", ["large"])).outcome).toMatchObject(failed);
  expect((await chat.send(["crash"], "Hello?")).outcome).toMatchObject(failed);

  const { outcome, seen } = await chat.send(["describe"], "Try again.", ["small"]);
  expect(outcome).toMatchObject({ status: "completed" });
  expect(seen!.omitted).toBe(0);
  expect(seen!.images.map(({ type }) => type)).toEqual(["image/webp", "image/png"]);
  expect(Buffer.from(seen!.images[0]!.data, "base64").byteLength).toBeLessThanOrEqual(350_000);
  // An image that is small enough goes out as it is.
  expect(seen!.images[1]!.data).toBe(small.toString("base64"));
});

test("Claude Subscription leaves out the oldest images when a request is too large", async () => {
  const files = Object.fromEntries(Array.from({ length: 8 }, (_, index) => [`image${index}`, noisePng(230, 230)]));
  const { outcome, seen } = await claudeConversation(files).send(["describe"], "Compare these.", Object.keys(files));
  expect(outcome).toMatchObject({ status: "completed" });
  expect(seen!.omitted).toBeGreaterThan(0);
  expect(seen!.images.length + seen!.omitted).toBe(8);
  expect(seen!.images.map(({ data }) => data)).toEqual(
    Object.values(files).slice(seen!.omitted).map((bytes) => bytes.toString("base64")),
  );
});

test("Claude Subscription summarizes a conversation whose text is too large for Claude Code", async () => {
  const chat = claudeConversation({ small: noisePng(20, 20) });
  await chat.send(["describe"], "Hi");
  chat.addHistory(Array.from({ length: 24 }, (_, index) => ({
    type: "message", role: index % 2 ? "assistant" : "user",
    content: [{ type: index % 2 ? "output_text" : "input_text", text: "word ".repeat(20_000) }],
  })));
  const { outcome, seen } = await chat.send(["describe"], "And this?", ["small"]);
  expect(outcome).toMatchObject({ status: "completed" });
  expect(seen!.images).toHaveLength(1);
  expect(JSON.stringify(chat.items()).length).toBeLessThan(2_000_000);
});

test("Claude Subscription goes on without an image that Claude Code cannot read", async () => {
  const chat = claudeConversation({ damaged: Buffer.from("not an image") });
  const { outcome, seen } = await chat.send(["describe", "damaged"], "Look at this.", ["damaged"]);
  expect(outcome).toMatchObject({ status: "completed" });
  expect(seen!.images).toEqual([]);
  expect(JSON.stringify(chat.items())).toContain("an attached image was removed");
});

const pdf = (size = 100) => Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(size - 9, "x")]);

test("Claude Subscription sends PDFs as documents, and leaves out older or larger ones to fit 2 MiB", async () => {
  const files = { large: pdf(1_300_000), first: pdf(800_000), second: pdf(700_000) };
  const chat = claudeConversation(files);
  const one = await chat.send(["describe"], "Read this.", [], ["large", "first"]);
  expect(one.outcome).toMatchObject({ status: "completed" });
  expect(one.seen!.documents).toEqual([{ title: "first.pdf", type: "application/pdf", data: files.first.toString("base64") }]);
  expect(one.seen!.omitted).toBe(1);
  const two = await chat.send(["describe"], "And this.", [], ["second"]);
  expect(two.seen!.documents.map(({ title }) => title)).toEqual(["second.pdf"]);
  expect(two.seen!.omitted).toBe(2);
});

test("Claude Subscription drops the newest PDF before it fails on a long conversation", async () => {
  const chat = claudeConversation({ small: noisePng(20, 20), newest: pdf(1_100_000), older: pdf(100_000) });
  await chat.send(["describe"], "Hi", [], ["older"]);
  chat.addHistory([{ type: "message", role: "user", content: [{ type: "input_text", text: "word ".repeat(200_000) }] }]);
  const { outcome, seen } = await chat.send(["describe"], "Read this.", ["small"], ["newest"]);
  expect(outcome).toMatchObject({ status: "completed" });
  expect(seen!.documents).toEqual([]);
  expect(seen!.images).toHaveLength(1);
  // Nothing was removed from the saved conversation, so a model with more room still gets the PDFs.
  expect(JSON.stringify(chat.items()).split("skishes_document")).toHaveLength(3);
});

test("Claude Subscription goes on without a PDF that Claude Code rejects", async () => {
  const { outcome, seen } = await claudeConversation({ broken: pdf() }).send(["describe", "damaged-pdf"], "Read this.", [], ["broken"]);
  expect(outcome).toMatchObject({ status: "completed" });
  expect(seen!.documents).toEqual([]);
});

test("PDFs go only to API models that read them", async () => {
  const { root, store, settings, workspace } = tempStore();
  writeFileSync(join(root, "lease"), pdf());
  const endpoint = settings.addEndpoint({ name: "Workstation", baseUrl: "http://127.0.0.1:9/v1", model: "local" });
  for (const id of ["openai", "anthropic", "openrouter"] as const) settings.configure(id, { apiKey: "fixture-key", model: "fixture" });
  const sent = async (id: string, model: string) => {
    let body = "";
    const provider = new ApiModelProvider(id, settings, (async (input, init) => {
      if (String(input).endsWith("/models")) {
        return Response.json({ data: [
          { id: "gpt-reader", architecture: { input_modalities: ["text", "image", "file"] } },
          { id: "gpt-other", architecture: { input_modalities: ["text", "image"] } },
        ] });
      }
      body = String(init?.body);
      return wireAnswer(id === "openai" || id === "anthropic" ? id : "openrouter")();
    }) as typeof fetch);
    const loop = new ChatGptLoopAdapter({ provider, history: store });
    expect(await loop.runTurn(turnRequest({
      input: "Read.", cwd: workspace, model,
      documents: { ids: ["lease"], file: () => ({ path: join(root, "lease"), name: "lease.pdf" }) },
    }))).toMatchObject({ status: "completed" });
    return body;
  };
  const data = pdf().toString("base64");
  const file_data = `data:application/pdf;base64,${data}`;
  expect(await sent("openai", "gpt-reader")).toContain(JSON.stringify({ type: "input_file", filename: "lease.pdf", file_data }));
  expect(await sent("anthropic", "gpt-reader")).toContain(JSON.stringify({ type: "document", source: { type: "base64", media_type: "application/pdf", data }, title: "lease.pdf" }));
  expect(await sent("openrouter", "gpt-reader")).toContain(JSON.stringify({ type: "file", file: { filename: "lease.pdf", file_data } }));
  // OpenRouter would convert the PDF with a paid service for a model that cannot read it.
  for (const [id, model] of [["openrouter", "gpt-other"], ["openrouter", "fixture"], [endpoint, "local"]] as const) {
    const body = await sent(id, model);
    expect(body).not.toContain(data);
    expect(body).toContain("PDF attachment was omitted");
  }
});

test("Claude Subscription stops Claude Code only when its output stalls", async () => {
  const { store, workspace: cwd } = tempStore();
  const idleTimeout = 2_000;
  const run = async (mode: string) => {
    const started = performance.now();
    const loop = new ChatGptLoopAdapter({ history: store, subscription: new ClaudeSubscription([...claudeFixture, mode], idleTimeout) });
    const outcome = await loop.runTurn(turnRequest({ input: "Hi", cwd }));
    return { outcome, elapsed: performance.now() - started };
  };
  const [active, stalled] = await Promise.all([run("slow-stream"), run("stall")]);
  // The answer takes longer than the timeout, but no gap in it does.
  expect(active.outcome).toMatchObject({ status: "completed" });
  expect(active.elapsed).toBeGreaterThan(idleTimeout);
  expect(stalled.outcome).toMatchObject({ status: "failed", error: "Claude Code took too long to answer." });
}, 20_000);

test("Claude Subscription requires a Claude account sign-in", async () => {
  const subscription = new ClaudeSubscription([...claudeFixture, "api-key"]);
  expect(await subscription.status()).toMatchObject({ ready: false, signedIn: false });
});

test("Claude Subscription mentions the version of Claude Code only when it is too old", async () => {
  const old = await new ClaudeSubscription([...claudeFixture, "old-version"]).status();
  expect(old).toMatchObject({ ready: false, detail: "Claude Code on the Skishes host is 2.1.300. Update it to 2.1.337 or newer." });
  expect(old.signedIn).toBeUndefined();
  const signedOut = await new ClaudeSubscription([...claudeFixture, "api-key"]).status();
  expect(signedOut.detail).toContain("sign-in expired");
  expect(`${signedOut.note} ${signedOut.detail}`).not.toMatch(/version|update|newer/i);
});

test("the host owner signs in to Claude Subscription with the code from its page", async () => {
  const root = tempHome();
  const { store } = tempStore();
  let changes = 0;
  const loop = new ChatGptLoopAdapter({
    history: store,
    subscription: new ClaudeSubscription([...claudeFixture, "signed-out", join(root, "signed-in")]),
    onStatusChange: () => changes++,
  });
  const { client } = start({ harnesses: [loop] }, join(root, "host"));
  expect(await client.listHarnesses()).toMatchObject([{ ready: false, signedIn: false }]);
  await expect(client.finishLogin("claude-subscription", "good#code")).rejects.toMatchObject({ status: 502 });

  const page = { url: "https://claude.example/oauth/authorize?fixture=1", pasteCode: true };
  expect(await client.startLogin("claude-subscription")).toEqual(page);
  // An unusable paste never reaches Claude Code, so the sign-in goes on waiting.
  await expect(client.finishLogin("claude-subscription", "good#code\nmore")).rejects.toMatchObject({ status: 400 });
  await expect(client.finishLogin("claude-subscription", "bad#code")).rejects.toMatchObject({
    status: 502, message: "Couldn't log in: That code wasn't accepted.",
  });
  // Claude Code ends the sign-in after a refused code, so the good code needs a new one.
  await expect(client.finishLogin("claude-subscription", "good#code")).rejects.toMatchObject({ status: 502 });
  expect(changes).toBe(0);

  await client.startLogin("claude-subscription");
  expect(await client.startLogin("claude-subscription")).toEqual(page);
  await client.finishLogin("claude-subscription", " good#code ");
  expect(changes).toBe(1);
  expect(await client.listHarnesses()).toMatchObject([{ ready: true, signedIn: true }]);
});

/** A fake OpenAI-compatible server that lists `models` in llama-swap's shape and answers with `reply`. */
function fakeEndpoint(models: string[], reply: string, check?: (body: Record<string, unknown>, req: Request) => void) {
  const posted: Array<Record<string, unknown>> = [];
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === "/v1/models") {
      return Response.json({
        object: "list",
        data: models.map((id) => ({ id, object: "model", created: 1766188800, owned_by: "llama-swap", meta: {}, status: "ready" })),
      });
    }
    expect(path).toBe("/v1/chat/completions");
    const body = await req.json() as Record<string, unknown>;
    check?.(body, req);
    posted.push(body);
    return chatStream(reply);
  } });
  return { server, posted, baseUrl: `${server.url.origin}/v1` };
}

test("a host owner adds, renames, and removes OpenAI-compatible endpoints through Skishes HTTP", async () => {
  const root = tempHome();
  const first = fakeEndpoint(["qwen3-coder", "gemma-4"], "First endpoint replied.", (body, req) => {
    expect(req.headers.get("authorization")).toBe("Bearer first-fixture-key");
    expect(body).toMatchObject({ model: "gemma-4" });
    expect(JSON.stringify(body.messages)).toContain("Hello first endpoint");
  });
  const second = fakeEndpoint(["llama-4"], "Second endpoint replied.", (_body, req) => {
    expect(req.headers.get("authorization")).toBeNull();
  });
  defer(() => first.server.stop(true));
  defer(() => second.server.stop(true));
  const { app, paths, client: api } = start({}, root);
  const input = { name: "Workstation", baseUrl: first.baseUrl, apiKey: "first-fixture-key", tools: false };
  await expect(api.addModelEndpoint(input)).rejects.toMatchObject({ status: 403 });
  await api.updateAccount({ newPassword: "fixture-password" });
  const { token } = await api.login({ username: "owner", password: "fixture-password", mode: "cli" });
  api.setToken(token!);

  // A fresh host has no endpoints, and a name is required.
  expect((await api.listHarnesses()).some((harness) => harness.endpoint)).toBe(false);
  await expect(api.addModelEndpoint({ baseUrl: first.baseUrl })).rejects.toMatchObject({ status: 400 });
  const one = await api.addModelEndpoint(input);
  expect(one.id).toMatch(/^endpoint-[a-z0-9]+$/);
  expect(one.configuration).toEqual({ name: "Workstation", baseUrl: first.baseUrl, hasKey: true, tools: false, images: false });
  await expect(api.addModelEndpoint({ name: "workstation", baseUrl: second.baseUrl })).rejects.toMatchObject({ status: 400 });
  const two = await api.addModelEndpoint({ name: "Groq-like", baseUrl: second.baseUrl, tools: true });
  expect(existsSync(paths.secrets)).toBe(false);

  const endpoints = (await api.listHarnesses()).filter((harness) => harness.endpoint);
  expect(endpoints.map(({ id, label, ready }) => ({ id, label, ready }))).toEqual([
    { id: one.id, label: "Workstation", ready: true },
    { id: two.id, label: "Groq-like", ready: true },
  ]);
  expect(await api.listModels(one.id)).toEqual([
    { id: "qwen3-coder", name: "qwen3-coder", isDefault: true },
    { id: "gemma-4", name: "gemma-4" },
  ]);
  expect(await api.listModels(two.id)).toEqual([{ id: "llama-4", name: "llama-4", isDefault: true }]);

  // An agent on the first endpoint chats with it.
  await api.updateAgent("default", { harness: one.id, model: "gemma-4" });
  const thread = await api.createThread({});
  await api.sendMessage(thread.id, "Hello first endpoint");
  await app.chat.idle();
  expect(first.posted).toHaveLength(1);
  expect((await api.getThread(thread.id)).messages[1]).toMatchObject({ harness: one.id, text: "First endpoint replied.", status: "complete" });

  // A rename shows at once, and the key stays while the address stays.
  expect(await api.configureModelProvider(one.id, { name: "GPU box" })).toEqual({ name: "GPU box", baseUrl: first.baseUrl, hasKey: true, tools: false, images: false });
  expect((await api.listHarnesses()).find((harness) => harness.id === one.id)?.label).toBe("GPU box");
  await expect(api.clearModelProvider(one.id)).rejects.toMatchObject({ status: 400 });
  await expect(api.configureModelProvider("openai", { name: "Mine", apiKey: "fixture" })).rejects.toMatchObject({ status: 400 });

  // Removing it moves the agents, the default model, and the conversation to the default provider with its default model.
  await api.updatePreferences({ newAgentModel: { harness: one.id, model: "gemma-4", effort: null, fast: false } });
  const follower = await api.createAgent({ name: "Follower", instructions: "", followsDefaultModel: true });
  expect(follower.harness).toBe(one.id);
  expect(await api.removeModelEndpoint(one.id)).toEqual({ movedTo: "chatgpt", agents: 2, tasks: 0, threads: 1 });
  expect((await api.listHarnesses()).some((harness) => harness.id === one.id)).toBe(false);
  expect((await api.listAgents()).find((agent) => agent.id === "default")).toMatchObject({ harness: "chatgpt", model: null });
  expect((await api.getPreferences()).newAgentModel).toEqual({ harness: "chatgpt", model: null, effort: null, fast: false });
  expect((await api.listAgents()).find((agent) => agent.id === follower.id)).toMatchObject({ harness: "chatgpt", model: null, followsDefaultModel: true });
  expect((await api.getThread(thread.id)).thread).toMatchObject({ harness: "chatgpt", model: null });
  await expect(api.listModels(one.id)).rejects.toMatchObject({ status: 404 });
  await expect(api.removeModelEndpoint(one.id)).rejects.toMatchObject({ status: 404 });
  await expect(api.removeModelEndpoint("openai")).rejects.toMatchObject({ status: 400 });

  // The other endpoint survives a restart.
  await app.stop();
  const again = start({}, root);
  again.client.setToken(token!);
  expect((await again.client.listHarnesses()).filter((harness) => harness.endpoint).map(({ id, label }) => ({ id, label })))
    .toEqual([{ id: two.id, label: "Groq-like" }]);
});

test("an endpoint adds its extra parameters to each request, and its context window wins over the server's", async () => {
  const { store, settings, workspace } = tempStore();
  const parameters = { temperature: 0.6, chat_template_kwargs: { enable_thinking: false } };
  const id = settings.addEndpoint({ name: "Workstation", baseUrl: "http://127.0.0.1:9/v1", tools: true, contextWindow: 32_768, parameters });
  const posted: Array<Record<string, unknown>> = [];
  let listed = true;
  const provider = new ApiModelProvider(id, settings, (async (input, init) => {
    if (String(input).endsWith("/models")) {
      return listed ? Response.json({ data: [{ id: "qwen", max_model_len: 262_144 }] }) : new Response(null, { status: 404 });
    }
    posted.push(JSON.parse(String(init?.body)));
    return events([
      { model: "qwen", choices: [{ index: 0, delta: { content: "Ready." }, finish_reason: "stop" }] },
      { choices: [], usage: { prompt_tokens: 120, completion_tokens: 6 } },
      "[DONE]",
    ]);
  }) as typeof fetch);
  const loop = new ChatGptLoopAdapter({ provider, history: store });
  const turn = () => loop.runTurn(turnRequest({ input: "Hi", cwd: workspace }));
  const window = async () => (await turn()).report?.usage?.contextWindow;

  expect(await window()).toBe(32_768);
  expect(posted[0]).toMatchObject({ ...parameters, model: "qwen", stream: true });
  expect(posted[0]!.tools).toBeArray();

  // Other edits keep both settings, and null clears them.
  expect(settings.configure(id, { name: "GPU box" })).toMatchObject({ contextWindow: 32_768, parameters });
  expect(settings.configure(id, { contextWindow: null, parameters: null })).not.toContainAnyKeys(["contextWindow", "parameters"]);
  expect(await window()).toBe(262_144);
  expect(posted[1]).not.toContainAnyKeys(["temperature", "chat_template_kwargs"]);

  // The window also covers a default model that the server does not list.
  listed = false;
  settings.configure(id, { model: "unlisted", contextWindow: 8_000 });
  expect(await window()).toBe(8_000);
});

test("an endpoint sends images only when its settings say that its models accept them", async () => {
  const { root, store, settings, workspace } = tempStore();
  const id = settings.addEndpoint({ name: "Workstation", baseUrl: "http://127.0.0.1:9/v1", model: "unlisted" });
  writeFileSync(join(root, "photo"), noisePng(20, 20));
  const posted: string[] = [];
  const provider = new ApiModelProvider(id, settings, (async (input, init) => {
    if (String(input).endsWith("/models")) return Response.json({ data: [{ id: "listed" }] });
    posted.push(String(init?.body));
    return chatStream("Ready.");
  }) as typeof fetch);
  const images = async () => (await provider.models(provider.configuration())).map((model) => [model.info.id, model.images]);
  // "typed" is in neither the server's list nor the endpoint's settings.
  const sendsImage = async (model: string) => {
    const loop = new ChatGptLoopAdapter({ provider, history: store });
    expect(await loop.runTurn(turnRequest({
      input: "Look.", cwd: workspace, model,
      images: { ids: ["photo"], file: () => ({ path: join(root, "photo"), mimeType: "image/png" }) },
    }))).toMatchObject({ status: "completed" });
    return posted.at(-1)!.includes("data:image/png;base64,");
  };

  expect(await images()).toEqual([["unlisted", false], ["listed", false]]);
  for (const model of ["unlisted", "listed", "typed"]) expect(await sendsImage(model)).toBe(false);

  expect(settings.configure(id, { images: true })).toMatchObject({ images: true, tools: false });
  expect(await images()).toEqual([["unlisted", true], ["listed", true]]);
  for (const model of ["unlisted", "listed", "typed"]) expect(await sendsImage(model)).toBe(true);

  // Other edits keep the setting.
  expect(settings.configure(id, { name: "GPU box" })).toMatchObject({ images: true });
  expect(settings.configure(id, { images: false })).toMatchObject({ images: false });
  expect(() => settings.configure(id, { images: "yes" })).toThrow("Image support");
  expect(() => settings.configure("openai", { apiKey: "fixture", images: true })).toThrow("Image support");
});

test("an agent's own context window wins over the size that llama.cpp loaded", async () => {
  const { store, settings, workspace } = tempStore();
  const id = settings.addEndpoint({ name: "Workstation", baseUrl: "http://127.0.0.1:9/v1" });
  const window = async (model: Record<string, unknown>, contextWindow?: number) => {
    const provider = new ApiModelProvider(id, settings, (async (input) =>
      String(input).endsWith("/models") ? Response.json({ data: [model] }) : events([
        { model: "qwen", choices: [{ index: 0, delta: { content: "Ready." }, finish_reason: "stop" }] },
        { choices: [], usage: { prompt_tokens: 120, completion_tokens: 6 } },
        "[DONE]",
      ])) as typeof fetch);
    const loop = new ChatGptLoopAdapter({ provider, history: store });
    return (await loop.runTurn({ ...turnRequest({ input: "Hi", cwd: workspace }), ...(contextWindow ? { contextWindow } : {}) })).report?.usage?.contextWindow;
  };
  // llama.cpp reports the size that it loaded beside the size that the model was trained for.
  const llama = { id: "qwen", meta: { n_ctx: 16_384, n_ctx_train: 262_144 } };
  expect(await window(llama)).toBe(16_384);
  expect(await window(llama, 8_000)).toBe(8_000);
  expect(await window(llama, 32_000)).toBe(32_000);
  expect(await window({ id: "qwen", meta: null }, 8_000)).toBe(8_000);
});

test("an endpoint refuses parameters that Skishes sets itself, and settings of the wrong shape", () => {
  const { settings } = tempStore();
  const id = settings.addEndpoint({ name: "Workstation", baseUrl: "http://127.0.0.1:9/v1" });
  for (const key of ["model", "messages", "stream", "stream_options", "tools", "tool_choice"]) {
    expect(() => settings.configure(id, { parameters: { temperature: 1, [key]: null } })).toThrow(`Skishes sets ${key} itself`);
  }
  for (const parameters of [[], "temperature", 1]) expect(() => settings.configure(id, { parameters })).toThrow("must be a JSON object");
  expect(() => settings.configure(id, { parameters: { stop: "x".repeat(9_000) } })).toThrow("too long");
  for (const contextWindow of [0, 999, 1_000.5, 10_000_001, "32768"]) {
    expect(() => settings.configure(id, { contextWindow })).toThrow("whole number of tokens");
  }
  expect(() => settings.configure("openai", { apiKey: "fixture", parameters: { temperature: 1 } })).toThrow("Only endpoints");
  expect(settings.describe(id)).toEqual({ name: "Workstation", baseUrl: "http://127.0.0.1:9/v1", hasKey: false, tools: false, images: false });
});

test("a saved Local model becomes the first endpoint and keeps its ID, agents, and sessions", async () => {
  const root = tempHome();
  const local = fakeEndpoint(["fixture"], "Local model replied.");
  defer(() => local.server.stop(true));
  // providers.json as an older Skishes wrote it, with one "local" record.
  const old = new ModelProviderSettings(join(root, "auth", "providers.json"));
  old.configure("local", { baseUrl: local.baseUrl, apiKey: "local-fixture-key", tools: false });
  const { app, client: api } = start({}, root);
  await api.updateAccount({ newPassword: "fixture-password" });
  const { token } = await api.login({ username: "owner", password: "fixture-password", mode: "cli" });
  api.setToken(token!);
  const added = await api.addModelEndpoint({ name: "Second", baseUrl: local.baseUrl });

  const endpoints = (await api.listHarnesses()).filter((harness) => harness.endpoint);
  expect(endpoints.map(({ id, label, configuration }) => ({ id, label, name: configuration?.name }))).toEqual([
    { id: "local", label: "Local model", name: "Local model" },
    { id: added.id, label: "Second", name: "Second" },
  ]);
  const thread = await api.createThread({ harness: "local" });
  await api.sendMessage(thread.id, "Hello local model");
  await app.chat.idle();
  expect(local.posted).toHaveLength(1);
  expect((await api.getThread(thread.id)).messages[1]).toMatchObject({ harness: "local", text: "Local model replied.", status: "complete" });
  expect(await api.configureModelProvider("local", { name: "Ollama" })).toMatchObject({ name: "Ollama", hasKey: true });
  expect((await api.listHarnesses()).find((harness) => harness.id === "local")?.label).toBe("Ollama");
});

test("an agent on a Local model that was never set up moves to the default provider at startup", async () => {
  const root = tempHome();
  const first = start({}, root);
  await first.client.updateAgent("default", { harness: "chatgpt" });
  first.app.agents.update("default", { harness: "local", model: "fixture" });
  await first.app.stop();
  const { client } = start({}, root);
  expect((await client.listAgents()).find((agent) => agent.id === "default")).toMatchObject({ harness: "chatgpt", model: null });
  expect((await client.listHarnesses()).some((harness) => harness.id === "local")).toBe(false);
});

test("Anthropic sends cache_control and max_tokens from /v1/models (clamped to 128,000, defaulting to 32,768)", async () => {
  const { store, settings, workspace } = tempStore();
  settings.configure("anthropic", { apiKey: "fixture-key", model: "claude-default" });
  const posted: Array<Record<string, unknown>> = [];
  const provider = new ApiModelProvider("anthropic", settings, (async (input, init) => {
    if (String(input).endsWith("/models")) {
      return Response.json({
        data: [
          { id: "claude-default", display_name: "Default" },
          { id: "claude-medium", display_name: "Medium", max_tokens: 32_000 },
          { id: "claude-large", display_name: "Large", max_tokens: 128_000 },
          { id: "claude-huge", display_name: "Huge", max_tokens: 200_000 },
        ],
      });
    }
    posted.push(JSON.parse(String(init?.body)));
    return wireAnswer("anthropic")();
  }) as typeof fetch);
  const loop = new ChatGptLoopAdapter({ provider, history: store });
  const baseTurn = (model: string | null): TurnRequest => turnRequest({ input: "Hi", cwd: workspace, model });

  await loop.runTurn(baseTurn("claude-default"));
  await loop.runTurn(baseTurn("claude-medium"));
  await loop.runTurn(baseTurn("claude-large"));
  await loop.runTurn(baseTurn("claude-huge"));
  await loop.complete({ model: "claude-medium", instructions: "Summarize.", input: "Text.", signal: new AbortController().signal });

  expect(posted.map((body) => body.max_tokens)).toEqual([32_768, 32_000, 128_000, 128_000, 32_000]);
  for (const body of posted) {
    expect(body.cache_control).toEqual({ type: "ephemeral" });
    expect(body).not.toContainAnyKeys(["thinking", "output_config", "speed"]);
  }
});

test("Anthropic offers the effort levels and fast mode that each model supports", async () => {
  const { store, settings, workspace } = tempStore();
  settings.configure("anthropic", { apiKey: "fixture-key", model: "claude-opus-5-5" });
  const level = (supported: boolean) => ({ supported });
  const posted: Array<Record<string, unknown>> = [];
  const provider = new ApiModelProvider("anthropic", settings, (async (input, init) => {
    if (String(input).endsWith("/models")) {
      return Response.json({
        data: [
          {
            id: "claude-opus-5-5", display_name: "Claude Opus 5.5",
            capabilities: {
              effort: { supported: true, low: level(true), medium: level(true), high: level(true), xhigh: level(true), max: level(true) },
              thinking: { supported: true, types: { adaptive: level(true), enabled: level(false) } },
            },
          },
          {
            id: "claude-opus-4-6", display_name: "Claude Opus 4.6",
            capabilities: {
              effort: { supported: true, low: level(true), medium: level(true), high: level(true), xhigh: null, max: level(true) },
              thinking: { supported: true, types: { adaptive: level(true), enabled: level(true) } },
            },
          },
          {
            id: "claude-haiku-4-5", display_name: "Claude Haiku 4.5",
            capabilities: {
              effort: { supported: false, low: level(false), medium: level(false), high: level(false), xhigh: null, max: level(false) },
              thinking: { supported: true, types: { adaptive: level(false), enabled: level(true) } },
            },
          },
          {
            id: "claude-opus-4-5", display_name: "Claude Opus 4.5", max_tokens: 64_000,
            capabilities: {
              effort: { supported: true, low: level(true), medium: level(true), high: level(true), xhigh: null, max: level(false) },
              thinking: { supported: true, types: { adaptive: level(false), enabled: level(true) } },
            },
          },
        ],
      });
    }
    posted.push(JSON.parse(String(init?.body)));
    return wireAnswer("anthropic")();
  }) as typeof fetch);
  const loop = new ChatGptLoopAdapter({ provider, history: store });

  expect(await loop.listModels()).toEqual([
    {
      id: "claude-opus-5-5", name: "Claude Opus 5.5", isDefault: true,
      efforts: ["low", "medium", "high", "xhigh", "max"], fast: true, fastNote: "Up to 2.5x faster output, at twice the price",
    },
    { id: "claude-opus-4-6", name: "Claude Opus 4.6", efforts: ["low", "medium", "high", "max"] },
    { id: "claude-haiku-4-5", name: "Claude Haiku 4.5", efforts: ["low", "medium", "high"] },
    { id: "claude-opus-4-5", name: "Claude Opus 4.5", efforts: ["low", "medium", "high"] },
  ]);

  const turn = (model: string, effort: string | null, fast: boolean): TurnRequest => turnRequest({
    input: "Hi", cwd: workspace, model, effort, fast,
  });
  await loop.runTurn(turn("claude-opus-5-5", "xhigh", true));
  await loop.runTurn(turn("claude-opus-4-6", "xhigh", true));
  await loop.runTurn(turn("claude-haiku-4-5", "high", false));
  await loop.runTurn(turn("claude-haiku-4-5", null, false));
  await loop.runTurn(turn("claude-opus-4-5", "medium", false));

  expect(posted[0]).toMatchObject({ thinking: { type: "adaptive" }, output_config: { effort: "xhigh" }, speed: "fast" });
  // Opus 4.6 offers no xhigh and no fast mode, so Skishes leaves both out and keeps adaptive thinking.
  expect(posted[1]).toMatchObject({ thinking: { type: "adaptive" } });
  expect(posted[1]).not.toContainAnyKeys(["output_config", "speed"]);
  // Haiku 4.5 refuses an effort setting, so the level only sets its thinking budget.
  expect(posted[2]).toMatchObject({ thinking: { type: "enabled", budget_tokens: 16_384 } });
  expect(posted[2]).not.toContainAnyKeys(["output_config", "speed"]);
  expect(posted[3]).not.toContainAnyKeys(["thinking", "output_config", "speed"]);
  expect(posted[4]).toMatchObject({ thinking: { type: "enabled", budget_tokens: 8_192 }, output_config: { effort: "medium" } });
});

test("OpenRouter marks Anthropic models with cache_control while non-Anthropic and local models stay plain", async () => {
  const { store, settings, workspace } = tempStore();
  settings.configure("openrouter", { apiKey: "fixture-key", model: "anthropic/claude-sonnet-4.6" });
  settings.configure("local", { baseUrl: "http://127.0.0.1:9999/v1", model: "anthropic/local-clone", tools: false });

  const openrouterBodies: Array<Record<string, unknown>> = [];
  const openrouter = new ApiModelProvider("openrouter", settings, (async (input, init) => {
    if (String(input).endsWith("/models")) {
      return Response.json({
        data: [
          { id: "anthropic/claude-sonnet-4.6", supported_parameters: ["tools"] },
          { id: "openai/gpt-5", supported_parameters: ["tools"] },
        ],
      });
    }
    openrouterBodies.push(JSON.parse(String(init?.body)));
    return chatStream("Ok.");
  }) as typeof fetch);

  const localBodies: Array<Record<string, unknown>> = [];
  const local = new ApiModelProvider("local", settings, (async (input, init) => {
    if (String(input).endsWith("/models")) return Response.json({ data: [{ id: "anthropic/local-clone" }] });
    localBodies.push(JSON.parse(String(init?.body)));
    return chatStream("Ok.");
  }) as typeof fetch);

  const orLoop = new ChatGptLoopAdapter({ provider: openrouter, history: store });
  const localLoop = new ChatGptLoopAdapter({ provider: local, history: store });
  const turn = (model: string): TurnRequest => turnRequest({ input: "Hello", cwd: workspace, model });

  await orLoop.runTurn(turn("anthropic/claude-sonnet-4.6"));
  await orLoop.runTurn(turn("openai/gpt-5"));
  await localLoop.runTurn(turn("anthropic/local-clone"));

  const orAnthropicMessages = openrouterBodies[0]!.messages as Array<{ content: unknown }>;
  expect(orAnthropicMessages[0]!.content).toEqual([
    { type: "text", text: expect.any(String), cache_control: { type: "ephemeral" } },
  ]);
  expect(orAnthropicMessages.at(-1)!.content).toEqual([
    { type: "text", text: "Hello", cache_control: { type: "ephemeral" } },
  ]);
  expect(JSON.stringify(openrouterBodies[1]!.messages)).not.toContain("cache_control");
  expect(JSON.stringify(localBodies[0]!.messages)).not.toContain("cache_control");
});

test("Anthropic continues on max_tokens for text and truncated tool calls, and stops after six continuations", async () => {
  const { store, settings, workspace } = tempStore();
  settings.configure("anthropic", { apiKey: "fixture-key", model: "claude-test" });

  const anthropicTurn = (blocks: unknown[], stopReason: string) => events([
    { type: "message_start", message: { model: "claude-test", usage: { input_tokens: 10, output_tokens: 5 } } },
    ...blocks,
    { type: "message_delta", delta: { stop_reason: stopReason }, usage: { output_tokens: 12 } },
    { type: "message_stop" },
  ]);

  let call = 0;
  const bodies: Array<Record<string, unknown>> = [];
  const provider = new ApiModelProvider("anthropic", settings, (async (input, init) => {
    if (String(input).endsWith("/models")) return Response.json({ data: [{ id: "claude-test" }] });
    bodies.push(JSON.parse(String(init?.body)));
    call++;
    if (call === 1) {
      return anthropicTurn([
        { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "Try big write", signature: "s1" } },
        { type: "content_block_stop", index: 0 },
        { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_cut", name: "write_file", input: {} } },
        { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"path":"big.txt","content":"cut' } },
        { type: "content_block_stop", index: 1 },
      ], "max_tokens");
    }
    if (call === 2) {
      return anthropicTurn([
        { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_ok", name: "write_file", input: {} } },
        { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"path":"small.txt","content":"ok"}' } },
        { type: "content_block_stop", index: 0 },
      ], "tool_use");
    }
    if (call === 3) {
      return anthropicTurn([
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "Part one " } },
        { type: "content_block_stop", index: 0 },
      ], "max_tokens");
    }
    return anthropicTurn([
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "part two." } },
      { type: "content_block_stop", index: 0 },
    ], "end_turn");
  }) as typeof fetch);

  const loop = new ChatGptLoopAdapter({ provider, history: store });
  const output: HarnessEvent[] = [];
  const outcome = await loop.runTurn(turnRequest({
    input: "Write the file.", cwd: workspace, emit: (event) => output.push(event),
  }));
  expect(outcome.status).toBe("completed");
  expect(existsSync(join(workspace, "big.txt"))).toBe(false);
  expect(existsSync(join(workspace, "small.txt"))).toBe(true);
  expect(JSON.stringify(bodies[1]!.messages)).toContain("before finishing its tool call, so nothing was run");
  expect(JSON.stringify(bodies[1]!.messages)).not.toContain("Try big write");
  expect(JSON.stringify(bodies[3]!.messages)).toContain("Continue directly from where you stopped");
  const text = output.filter((event) => event.type === "text").map((event) => event.text).join("");
  expect(text).toBe("Part one part two.");

  let truncatedCalls = 0;
  const cappedProvider = new ApiModelProvider("anthropic", settings, (async (input) => {
    if (String(input).endsWith("/models")) return Response.json({ data: [{ id: "claude-test" }] });
    truncatedCalls++;
    return anthropicTurn([
      { type: "content_block_start", index: 0, content_block: { type: "text", text: `Chunk ${truncatedCalls} ` } },
      { type: "content_block_stop", index: 0 },
    ], "max_tokens");
  }) as typeof fetch);
  const cappedLoop = new ChatGptLoopAdapter({ provider: cappedProvider, history: store });
  const cappedEvents: HarnessEvent[] = [];
  const cappedOutcome = await cappedLoop.runTurn(turnRequest({
    input: "Write forever.", cwd: workspace, emit: (event) => cappedEvents.push(event),
  }));
  expect(cappedOutcome).toMatchObject({
    status: "failed",
    error: expect.stringContaining("output limit"),
  });
  expect(truncatedCalls).toBe(7);
  expect(cappedEvents.filter((event) => event.type === "text").map((event) => event.text).join("")).toBe("Chunk 1 Chunk 2 Chunk 3 Chunk 4 Chunk 5 Chunk 6 Chunk 7 ");

  let toolCutCalls = 0;
  const toolCutProvider = new ApiModelProvider("anthropic", settings, (async (input) => {
    if (String(input).endsWith("/models")) return Response.json({ data: [{ id: "claude-test" }] });
    toolCutCalls++;
    return anthropicTurn([
      { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: `toolu_${toolCutCalls}`, name: "write_file", input: {} } },
      { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"path":"x.txt","content":"cut' } },
      { type: "content_block_stop", index: 0 },
    ], "max_tokens");
  }) as typeof fetch);
  const toolCutLoop = new ChatGptLoopAdapter({ provider: toolCutProvider, history: store });
  expect(await toolCutLoop.runTurn(turnRequest({ input: "Write too much.", cwd: workspace }))).toMatchObject({
    status: "failed",
    error: expect.stringContaining("output limit"),
  });
  expect(toolCutCalls).toBe(7);

  await expect(cappedLoop.complete({
    model: null,
    instructions: "Summarize.",
    input: "Long chat.",
    signal: new AbortController().signal,
  })).rejects.toThrow("output limit");
});

test("OpenRouter Chat Completions continues on finish_reason length for both tool calls and text", async () => {
  const { store, settings, workspace } = tempStore();
  settings.configure("openrouter", { apiKey: "fixture-key", model: "openai/gpt-5" });

  let call = 0;
  const bodies: Array<Record<string, unknown>> = [];
  const provider = new ApiModelProvider("openrouter", settings, (async (input, init) => {
    if (String(input).endsWith("/models")) return Response.json({ data: [{ id: "openai/gpt-5", supported_parameters: ["tools"] }] });
    bodies.push(JSON.parse(String(init?.body)));
    call++;
    if (call === 1) {
      return events([
        { model: "openai/gpt-5", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "write_file", arguments: '{"path":"bad.txt","content":"cut' } }] }, finish_reason: "length" }] },
        "[DONE]",
      ]);
    }
    if (call === 2) {
      return events([
        { model: "openai/gpt-5", choices: [{ index: 0, delta: { content: "First half " }, finish_reason: "length" }] },
        "[DONE]",
      ]);
    }
    return chatStream("second half.");
  }) as typeof fetch);

  const loop = new ChatGptLoopAdapter({ provider, history: store });
  const output: HarnessEvent[] = [];
  const outcome = await loop.runTurn(turnRequest({ input: "Do the work.", cwd: workspace, emit: (event) => output.push(event) }));
  expect(outcome.status).toBe("completed");
  expect(existsSync(join(workspace, "bad.txt"))).toBe(false);
  expect(JSON.stringify(bodies[1]!.messages)).toContain("before finishing its tool call, so nothing was run");
  expect(JSON.stringify(bodies[2]!.messages)).toContain("Continue directly from where you stopped");
  expect(output.filter((event) => event.type === "text").map((event) => event.text).join("")).toBe("First half second half.");
});

test("API providers retry transient 529 and rate-limit 429, skip retries on quota 429 or mid-stream drops", async () => {
  const { store, settings, workspace } = tempStore();
  settings.configure("anthropic", { apiKey: "fixture-key", model: "claude-test" });
  settings.configure("openai", { apiKey: "fixture-key", model: "gpt-test" });

  const waitedMs: number[] = [];
  const instantSleep = async (ms: number) => { waitedMs.push(ms); };
  let anthropicCalls = 0;
  const anthropic = new ApiModelProvider("anthropic", settings, (async (input) => {
    if (String(input).endsWith("/models")) return Response.json({ data: [{ id: "claude-test" }] });
    anthropicCalls++;
    if (anthropicCalls === 1) {
      return Response.json({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } }, { status: 529 });
    }
    if (anthropicCalls === 2) {
      return Response.json(
        { type: "error", error: { type: "rate_limit_error", message: "Slow down" } },
        { status: 429, headers: { "retry-after": "1" } },
      );
    }
    return wireAnswer("anthropic")();
  }) as typeof fetch);
  const anthropicLoop = new ChatGptLoopAdapter({ provider: anthropic, history: store, sleep: instantSleep });
  const turnReq = (overrides: Partial<TurnRequest> = {}): TurnRequest => ({
    sessionId: null, input: "Hi", cwd: workspace, instructions: "Be brief.", model: null, effort: null, fast: false,
    access: { hostCommands: false, network: false, builtInTools: ALL_BUILT_IN_TOOLS, writableFolders: [] }, signal: new AbortController().signal, emit: () => {},
    ...overrides,
  });
  expect(await anthropicLoop.runTurn(turnReq())).toMatchObject({ status: "completed" });
  expect(anthropicCalls).toBe(3);
  expect(waitedMs).toHaveLength(2);
  expect(waitedMs[1]).toBe(1_000);

  let quotaCalls = 0;
  const openaiQuota = new ApiModelProvider("openai", settings, (async (input) => {
    if (String(input).endsWith("/models")) return Response.json({ data: [{ id: "gpt-test" }] });
    quotaCalls++;
    return Response.json(
      { error: { code: "insufficient_quota", message: "You exceeded your current quota." } },
      { status: 429 },
    );
  }) as typeof fetch);
  const quotaLoop = new ChatGptLoopAdapter({ provider: openaiQuota, history: store, sleep: instantSleep });
  expect(await quotaLoop.runTurn(turnReq())).toMatchObject({
    status: "failed",
    error: "OpenAI API returned HTTP 429. You exceeded your current quota.",
  });
  expect(quotaCalls).toBe(1);

  let midStreamCalls = 0;
  const anthropicDrop = new ApiModelProvider("anthropic", settings, (async (input) => {
    if (String(input).endsWith("/models")) return Response.json({ data: [{ id: "claude-test" }] });
    midStreamCalls++;
    return events([
      { type: "message_start", message: { model: "claude-test" } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "Started" } },
    ]);
  }) as typeof fetch);
  const dropLoop = new ChatGptLoopAdapter({ provider: anthropicDrop, history: store, sleep: instantSleep });
  expect(await dropLoop.runTurn(turnReq())).toMatchObject({
    status: "failed",
    error: "Anthropic stream ended before completion.",
  });
  expect(midStreamCalls).toBe(1);

  const retryHeaderWaits: number[] = [];
  let longRetryCalls = 0;
  const longRetryProvider = new ApiModelProvider("anthropic", settings, (async (input) => {
    if (String(input).endsWith("/models")) return Response.json({ data: [{ id: "claude-test" }] });
    longRetryCalls++;
    return Response.json(
      { type: "error", error: { type: "rate_limit_error", message: "Try again in 2 minutes." } },
      { status: 429, headers: { "retry-after": "120" } },
    );
  }) as typeof fetch);
  const longRetryLoop = new ChatGptLoopAdapter({
    provider: longRetryProvider,
    history: store,
    sleep: async (ms) => { retryHeaderWaits.push(ms); },
  });
  expect(await longRetryLoop.runTurn(turnReq())).toMatchObject({ status: "failed" });
  expect(longRetryCalls).toBe(1);
  expect(retryHeaderWaits).toEqual([]);

  let minuteRetryCalls = 0;
  const minuteRetryWaits: number[] = [];
  const minuteRetryProvider = new ApiModelProvider("anthropic", settings, (async (input) => {
    if (String(input).endsWith("/models")) return Response.json({ data: [{ id: "claude-test" }] });
    if (++minuteRetryCalls > 1) return wireAnswer("anthropic")();
    return Response.json(
      { type: "error", error: { type: "rate_limit_error", message: "Slow down" } },
      { status: 429, headers: { "retry-after": "60" } },
    );
  }) as typeof fetch);
  const minuteRetryLoop = new ChatGptLoopAdapter({
    provider: minuteRetryProvider,
    history: store,
    sleep: async (ms) => { minuteRetryWaits.push(ms); },
  });
  expect(await minuteRetryLoop.runTurn(turnReq())).toMatchObject({ status: "completed" });
  expect(minuteRetryWaits).toEqual([60_000]);

  let negativeHeaderCalls = 0;
  const negativeHeaderProvider = new ApiModelProvider("anthropic", settings, (async (input) => {
    if (String(input).endsWith("/models")) return Response.json({ data: [{ id: "claude-test" }] });
    negativeHeaderCalls++;
    if (negativeHeaderCalls === 1) {
      return Response.json(
        { type: "error", error: { type: "rate_limit_error", message: "Slow down" } },
        { status: 429, headers: { "retry-after": "-1" } },
      );
    }
    return wireAnswer("anthropic")();
  }) as typeof fetch);
  const negativeHeaderLoop = new ChatGptLoopAdapter({
    provider: negativeHeaderProvider,
    history: store,
    sleep: async (ms) => { retryHeaderWaits.push(ms); },
  });
  expect(await negativeHeaderLoop.runTurn(turnReq())).toMatchObject({ status: "completed" });
  expect(negativeHeaderCalls).toBe(2);
  expect(retryHeaderWaits).toHaveLength(1);
  expect(retryHeaderWaits[0]!).toBeGreaterThanOrEqual(400);

  settings.configure("openrouter", { apiKey: "fixture-key", model: "openai/gpt-5" });
  let idOnlyCalls = 0;
  const idOnlyDrop = new ApiModelProvider("openrouter", settings, (async (input) => {
    if (String(input).endsWith("/models")) return Response.json({ data: [{ id: "openai/gpt-5", supported_parameters: ["tools"] }] });
    idOnlyCalls++;
    if (idOnlyCalls === 1) {
      return events([
        { model: "openai/gpt-5", choices: [{ index: 0, delta: { content: "First part " }, finish_reason: "length" }] },
        "[DONE]",
      ]);
    }
    if (idOnlyCalls === 2) {
      return events([
        { model: "openai/gpt-5", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_partial" }] }, finish_reason: null }] },
      ]);
    }
    return chatStream("second part.");
  }) as typeof fetch);
  const idOnlyLoop = new ChatGptLoopAdapter({ provider: idOnlyDrop, history: store, sleep: instantSleep });
  const idOnlyEvents: HarnessEvent[] = [];
  expect(await idOnlyLoop.runTurn(turnReq({ emit: (event) => idOnlyEvents.push(event) }))).toMatchObject({ status: "completed" });
  expect(idOnlyCalls).toBe(3);
  const idOnlyText = idOnlyEvents.reduce((acc, event) => (event.type === "text.set" ? event.text : event.type === "text" ? acc + event.text : acc), "");
  expect(idOnlyText).toBe("First part second part.");

  const cleanedReasoningOnly = stripReasoningItems([
    { type: "message", role: "assistant", content: [], reasoning_details: [{ type: "reasoning.encrypted", data: "enc" }] },
    { type: "function_call", call_id: "c1", name: "read_file", arguments: '{"path":"a.txt"}' },
  ]);
  expect(cleanedReasoningOnly).toEqual({
    items: [{ type: "function_call", call_id: "c1", name: "read_file", arguments: '{"path":"a.txt"}' }],
    removed: 1,
  });
});

test("Anthropic strips anthropic_thinking and OpenRouter strips reasoning_details on 400 and persists cleaned history", async () => {
  const { store, settings, workspace } = tempStore();
  settings.configure("anthropic", { apiKey: "fixture-key", model: "claude-test" });
  settings.configure("openrouter", { apiKey: "fixture-key", model: "openai/gpt-5" });

  const instantSleep = async () => {};
  let rejectThinking = false;
  const anthropicBodies: Array<Record<string, unknown>> = [];
  const anthropic = new ApiModelProvider("anthropic", settings, (async (input, init) => {
    if (String(input).endsWith("/models")) return Response.json({ data: [{ id: "claude-test" }] });
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    anthropicBodies.push(body);
    if (rejectThinking && JSON.stringify(body.messages).includes('"type":"thinking"')) {
      return Response.json(
        { type: "error", error: { type: "invalid_request_error", message: "Invalid signature in thinking block." } },
        { status: 400 },
      );
    }
    return events([
      { type: "message_start", message: { model: "claude-test" } },
      { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "Deep thought", signature: "sig-1" } },
      { type: "content_block_stop", index: 0 },
      { type: "content_block_start", index: 1, content_block: { type: "text", text: "Answer." } },
      { type: "content_block_stop", index: 1 },
      { type: "message_delta", delta: { stop_reason: "end_turn" } },
      { type: "message_stop" },
    ]);
  }) as typeof fetch);

  const anthropicLoop = new ChatGptLoopAdapter({ provider: anthropic, history: store, sleep: instantSleep });
  const firstEvents: HarnessEvent[] = [];
  const req = (sessionId: string | null, input: string, emit: (e: HarnessEvent) => void = () => {}): TurnRequest => ({
    sessionId, input, cwd: workspace, instructions: "Be brief.", model: null, effort: null, fast: false,
    access: { hostCommands: false, network: false, builtInTools: ALL_BUILT_IN_TOOLS, writableFolders: [] }, signal: new AbortController().signal, emit,
  });
  expect((await anthropicLoop.runTurn(req(null, "Turn 1", (e) => firstEvents.push(e)))).status).toBe("completed");
  const anthropicSession = firstEvents.find((e) => e.type === "session")!.sessionId;
  expect(JSON.stringify(store.loopItems(anthropicSession))).toContain("anthropic_thinking");

  rejectThinking = true;
  expect((await anthropicLoop.runTurn(req(anthropicSession, "Turn 2"))).status).toBe("completed");
  expect(anthropicBodies).toHaveLength(3);
  expect(JSON.stringify(anthropicBodies[2]!.messages)).not.toContain('"type":"thinking"');
  const savedAnthropic = store.loopItems(anthropicSession) as Array<{ type?: string }>;
  const turn2Idx = savedAnthropic.findIndex((item) => JSON.stringify(item).includes("Turn 2"));
  expect(savedAnthropic.slice(0, turn2Idx).some((item) => item.type === "anthropic_thinking")).toBe(false);

  let rejectOrReasoning = false;
  const orBodies: Array<Record<string, unknown>> = [];
  const openrouter = new ApiModelProvider("openrouter", settings, (async (input, init) => {
    if (String(input).endsWith("/models")) return Response.json({ data: [{ id: "openai/gpt-5", supported_parameters: ["tools"] }] });
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    orBodies.push(body);
    if (rejectOrReasoning && JSON.stringify(body.messages).includes("reasoning_details")) {
      return Response.json(
        { error: { message: "Invalid encrypted reasoning_details payload." } },
        { status: 400 },
      );
    }
    return events([
      {
        model: "openai/gpt-5",
        choices: [{
          index: 0,
          delta: {
            content: "Done.",
            reasoning_details: [{ index: 0, type: "reasoning.encrypted", data: "blob-1" }],
          },
          finish_reason: null,
        }],
      },
      { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
      "[DONE]",
    ]);
  }) as typeof fetch);

  const orLoop = new ChatGptLoopAdapter({ provider: openrouter, history: store, sleep: instantSleep });
  const orFirstEvents: HarnessEvent[] = [];
  expect((await orLoop.runTurn(req(null, "OR Turn 1", (e) => orFirstEvents.push(e)))).status).toBe("completed");
  const orSession = orFirstEvents.find((e) => e.type === "session")!.sessionId;
  expect(JSON.stringify(store.loopItems(orSession))).toContain("reasoning_details");

  rejectOrReasoning = true;
  expect((await orLoop.runTurn(req(orSession, "OR Turn 2"))).status).toBe("completed");
  expect(orBodies).toHaveLength(3);
  expect(JSON.stringify(orBodies[2]!.messages)).not.toContain("reasoning_details");
  const savedOr = store.loopItems(orSession) as Array<Record<string, unknown>>;
  const orTurn2Idx = savedOr.findIndex((item) => JSON.stringify(item).includes("OR Turn 2"));
  expect(savedOr.slice(0, orTurn2Idx).some((item) => "reasoning_details" in item)).toBe(false);
});

test("Anthropic and OpenRouter encode mid-turn context cues after tool results without mutating the cached system prompt", async () => {
  const { store, settings, workspace } = tempStore();
  settings.configure("anthropic", { apiKey: "fixture-key", model: "claude-test" });
  settings.configure("openrouter", { apiKey: "fixture-key", model: "anthropic/claude-test" });
  writeFileSync(join(workspace, "note.txt"), "hello");

  const anthBodies: Array<Record<string, unknown>> = [];
  const anthropic = new ApiModelProvider("anthropic", settings, (async (input, init) => {
    if (String(input).endsWith("/models")) return Response.json({ data: [{ id: "claude-test", max_input_tokens: 200_000 }] });
    anthBodies.push(JSON.parse(String(init?.body)));
    if (anthBodies.length === 1) {
      return events([
        { type: "message_start", message: { model: "claude-test", usage: { input_tokens: 155_000 } } },
        { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "t1", name: "read_file", input: { path: "note.txt" } } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 500 } },
        { type: "message_stop" },
      ]);
    }
    return wireAnswer("anthropic")();
  }) as typeof fetch);

  const anthLoop = new ChatGptLoopAdapter({ provider: anthropic, history: store });
  const outcome = await anthLoop.runTurn(turnRequest({ input: "Read note.txt", cwd: workspace }));
  expect(outcome.status).toBe("completed");
  expect(anthBodies).toHaveLength(2);
  expect(anthBodies[1]!.system).toBe(anthBodies[0]!.system);
  expect(anthBodies[1]!.cache_control).toEqual({ type: "ephemeral" });
  const lastAnthMsg = (anthBodies[1]!.messages as Array<{ role: string; content: Array<Record<string, unknown>> }>).at(-1)!;
  expect(lastAnthMsg.role).toBe("user");
  expect(lastAnthMsg.content.some((block) => block.type === "tool_result")).toBe(true);
  expect(lastAnthMsg.content.some((block) => block.type === "text" && String(block.text).includes("[Skishes: context 156k / 200k tokens.]"))).toBe(true);

  const orBodies: Array<Record<string, unknown>> = [];
  const openrouter = new ApiModelProvider("openrouter", settings, (async (input, init) => {
    if (String(input).endsWith("/models")) return Response.json({ data: [{ id: "anthropic/claude-test", context_length: 200_000, supported_parameters: ["tools"] }] });
    orBodies.push(JSON.parse(String(init?.body)));
    if (orBodies.length === 1) {
      return events([
        {
          model: "anthropic/claude-test",
          choices: [{
            index: 0,
            delta: { tool_calls: [{ index: 0, id: "tc_1", type: "function", function: { name: "read_file", arguments: '{"path":"note.txt"}' } }] },
            finish_reason: "tool_calls",
          }],
          usage: { prompt_tokens: 152_000, completion_tokens: 1_000, total_tokens: 153_000 },
        },
        "[DONE]",
      ]);
    }
    return wireAnswer("openrouter")();
  }) as typeof fetch);

  const orLoop = new ChatGptLoopAdapter({ provider: openrouter, history: store });
  const orOutcome = await orLoop.runTurn(turnRequest({ input: "Read note.txt", cwd: workspace }));
  expect(orOutcome.status).toBe("completed");
  expect(orBodies).toHaveLength(2);
  const orSys0 = (orBodies[0]!.messages as Array<Record<string, unknown>>)[0];
  const orSys1 = (orBodies[1]!.messages as Array<Record<string, unknown>>)[0];
  expect(orSys1).toEqual(orSys0);
  const lastOrMsg = (orBodies[1]!.messages as Array<{ role: string; content: Array<Record<string, unknown>> }>).at(-1)!;
  expect(lastOrMsg.role).toBe("user");
  expect(lastOrMsg.content[0]).toMatchObject({
    type: "text",
    cache_control: { type: "ephemeral" },
  });
  expect(String(lastOrMsg.content[0]!.text)).toContain("[Skishes: context 153k / 200k tokens.]");
});

test("switching between ChatGPT, Anthropic, and OpenRouter preserves structured loop_items tool history and strips provider reasoning", async () => {
  const root = tempHome();
  const providerSettings = new ModelProviderSettings(join(root, "auth", "providers.json"));
  providerSettings.configure("anthropic", { apiKey: "fixture-key", model: "claude-test" });
  providerSettings.configure("openrouter", { apiKey: "fixture-key", model: "openai/gpt-5" });

  const chatgptAuthFile = join(root, "auth", "chatgpt.json");
  mkdirSync(join(root, "auth"), { recursive: true });
  const jwt = (payload: Record<string, unknown>) =>
    `e30.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.sig`;
  writeFileSync(
    chatgptAuthFile,
    JSON.stringify({
      access_token: jwt({ exp: Math.floor(Date.now() / 1000) + 3600, "https://api.openai.com/auth": { chatgpt_account_id: "acc_1" } }),
      refresh_token: "refresh-1",
      id_token: jwt({ email: "sam@example.com" }),
    }),
  );

  const chatgptCalls: Array<Record<string, unknown>> = [];
  const chatgptFetch = (async (input, init) => {
    const url = String(input);
    if (url.includes("/models")) return Response.json({ models: [{ slug: "gpt-test", display_name: "GPT Test", visibility: "list" }] });
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    chatgptCalls.push(body);
    if (chatgptCalls.length === 1) {
      return events([
        { type: "response.output_item.done", item: { type: "reasoning", id: "rs_1", encrypted_content: "secret-cgpt", summary: [] } },
        { type: "response.output_item.added", item: { type: "function_call", call_id: "call_1", name: "read_file" } },
        { type: "response.output_item.done", item: { type: "function_call", call_id: "call_1", name: "read_file", arguments: '{"path":"facts.txt"}' } },
        { type: "response.completed", response: { model: "gpt-test", usage: { input_tokens: 10, output_tokens: 5 } } },
      ]);
    }
    return events([
      { type: "response.output_text.delta", delta: "ChatGPT read facts.txt." },
      { type: "response.output_item.done", item: { type: "message", role: "assistant", content: [{ type: "output_text", text: "ChatGPT read facts.txt." }] } },
      { type: "response.completed", response: { model: "gpt-test", usage: { input_tokens: 20, output_tokens: 5 } } },
    ]);
  }) as typeof fetch;

  const anthBodies: Array<Record<string, unknown>> = [];
  const anthropicProvider = new ApiModelProvider("anthropic", providerSettings, (async (input, init) => {
    if (String(input).endsWith("/models")) return Response.json({ data: [{ id: "claude-test" }] });
    anthBodies.push(JSON.parse(String(init?.body)));
    if (anthBodies.length === 1) {
      return events([
        { type: "message_start", message: { model: "claude-test", usage: { input_tokens: 30 } } },
        { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "checking" } },
        { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig-anth" } },
        { type: "content_block_stop", index: 0 },
        { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_anth_1", name: "read_file", input: { path: "facts.txt" } } },
        { type: "content_block_stop", index: 1 },
        { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 8 } },
        { type: "message_stop" },
      ]);
    }
    return wireAnswer("anthropic")();
  }) as typeof fetch);

  const orBodies: Array<Record<string, unknown>> = [];
  const openrouterProvider = new ApiModelProvider("openrouter", providerSettings, (async (input, init) => {
    if (String(input).endsWith("/models")) return Response.json({ data: [{ id: "openai/gpt-5", supported_parameters: ["tools"] }] });
    orBodies.push(JSON.parse(String(init?.body)));
    return wireAnswer("openrouter")();
  }) as typeof fetch);

  const sharedStore = new Store(join(root, "loop.db"));
  defer(() => sharedStore.close());
  const { ChatGptAuth } = await import("../src/harness/chatgpt/auth.ts");
  const chatgptAdapter = new ChatGptLoopAdapter({
    auth: new ChatGptAuth({ file: chatgptAuthFile, fetch: chatgptFetch, pollIntervalSeconds: 0 }),
    history: sharedStore,
    fetch: chatgptFetch,
  });
  const anthropicAdapter = new ChatGptLoopAdapter({ provider: anthropicProvider, history: sharedStore });
  const openrouterAdapter = new ChatGptLoopAdapter({ provider: openrouterProvider, history: sharedStore });

  const { app, client } = start({ harnesses: [chatgptAdapter, anthropicAdapter, openrouterAdapter] }, join(root, "host"));
  const agent = app.agents.get("default")!;
  writeFileSync(join(agent.workspace, "facts.txt"), "secret-fact-42");

  const thread = await client.createThread({ harness: "chatgpt", model: "gpt-test" });
  await client.sendMessage(thread.id, "Read facts.txt");
  await app.chat.waitForThread(thread.id);

  await client.updateThread(thread.id, { harness: "anthropic" });
  await client.sendMessage(thread.id, "Now continue on Anthropic");
  await app.chat.waitForThread(thread.id);

  expect(anthBodies).toHaveLength(2);
  const anthMessages = JSON.stringify(anthBodies[0]!.messages);
  expect(anthMessages).toContain('"type":"tool_use"');
  expect(anthMessages).toContain('"type":"tool_result"');
  expect(anthMessages).toContain("secret-fact-42");
  expect(anthMessages).not.toContain("secret-cgpt");
  expect(anthMessages).not.toContain("Earlier conversation:");

  await client.updateThread(thread.id, { harness: "openrouter" });
  await client.sendMessage(thread.id, "Finish on OpenRouter");
  await app.chat.waitForThread(thread.id);

  expect(orBodies).toHaveLength(1);
  const orMessages = JSON.stringify(orBodies[0]!.messages);
  expect(orMessages).toContain('"tool_calls"');
  expect(orMessages).toContain('"role":"tool"');
  expect(orMessages).toContain("toolu_anth_1");
  expect(orMessages).toContain("secret-fact-42");
  expect(orMessages).not.toContain("sig-anth");
  expect(orMessages).not.toContain("Earlier conversation:");

  const detail = await client.getThread(thread.id);
  const switchedAnswers = detail.messages.filter((m) => m.role === "assistant").slice(1);
  expect(switchedAnswers.every((m) => m.stats?.sessionAction === "handoff")).toBe(true);

  // Feed switch with > 20 unread cards preserves both structured tool history and the oldest unread card.
  const feed = (await client.getFeed("default")).thread;
  await client.updateThread(feed.id, { harness: "chatgpt", model: "gpt-test" });
  chatgptCalls.length = 0;
  await client.sendMessage(feed.id, "Feed turn one");
  await app.chat.waitForThread(feed.id);
  for (let i = 1; i <= 21; i++) {
    const body = i === 1 ? `Unread report #1. ${"z".repeat(41_000)}` : `Unread report #${i}.`;
    app.chat.postCard("default", "default", { kind: "report", threadId: thread.id, taskId: null, outcome: "reported" }, body);
  }
  anthBodies.length = 0;
  await client.updateThread(feed.id, { harness: "anthropic" });
  await client.sendMessage(feed.id, "Check all unread reports");
  await app.chat.waitForThread(feed.id);
  const feedAnthText = JSON.stringify(anthBodies[0]!.messages);
  expect(feedAnthText).toContain("secret-fact-42");
  expect(feedAnthText).toContain("Unread report #1.");
  expect(feedAnthText).toContain("… [truncated]");
  expect(feedAnthText).toContain("Unread report #21.");
});

test("Chat Completions recovers in-loop from SSE stream context_length_exceeded and Local baseUrl changes do not replay raw loop_items", async () => {
  const { root, store, settings, workspace } = tempStore();
  settings.configure("openrouter", { apiKey: "fixture-key", model: "openai/gpt-5" });

  const orBodies: Array<Record<string, unknown>> = [];
  let streamOverflowed = false;
  const openrouter = new ApiModelProvider("openrouter", settings, (async (input, init) => {
    if (String(input).endsWith("/models")) return Response.json({ data: [{ id: "openai/gpt-5", context_length: 128_000, supported_parameters: ["tools"] }] });
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    orBodies.push(body);
    const sys = String((body.messages as Array<{ content: string }>)[0]?.content ?? "");
    if (sys.includes("You summarize a long conversation")) {
      return events([
        { model: "openai/gpt-5", choices: [{ index: 0, delta: { content: "Short stream summary." }, finish_reason: null }] },
        { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
        "[DONE]",
      ]);
    }
    if (!streamOverflowed && JSON.stringify(body.messages).includes("Turn 2")) {
      streamOverflowed = true;
      return events([
        { error: { code: "context_length_exceeded" } },
      ]);
    }
    return wireAnswer("openrouter")();
  }) as typeof fetch);

  const orLoop = new ChatGptLoopAdapter({ provider: openrouter, history: store });
  const t1Events: HarnessEvent[] = [];
  const big = "stream overflow history ".repeat(600);
  expect(
    (
      await orLoop.runTurn(turnRequest({ input: `Turn 1: ${big}`, cwd: workspace, emit: (event) => t1Events.push(event) }))
    ).status,
  ).toBe("completed");
  const sid = (t1Events.find((event) => event.type === "session") as { sessionId: string }).sessionId;
  expect(
    (
      await orLoop.runTurn({
        sessionId: sid,
        input: "Turn 2: continue",
        cwd: workspace,
        instructions: "Be brief.",
        model: null,
        effort: null,
        fast: false,
        access: { hostCommands: false, network: false, builtInTools: ALL_BUILT_IN_TOOLS, writableFolders: [] },
        signal: new AbortController().signal,
        emit: () => {},
      })
    ).status,
  ).toBe("completed");
  expect(orBodies).toHaveLength(4);
  expect(JSON.stringify(orBodies[3]!.messages)).toContain("Short stream summary.");
  expect(JSON.stringify(orBodies[3]!.messages)).toContain("Turn 2: continue");

  // Local endpoint change resets sessions without replaying raw tool loop_items to the new server.
  const localBodies: Array<{ url: string; body: Record<string, unknown> }> = [];
  const localSettings = new ModelProviderSettings(join(root, "local-host", "auth", "providers.json"));
  localSettings.configure("local", { baseUrl: "http://127.0.0.1:11434/v1", model: "local-a", tools: true });
  let localTurn = 0;
  const localProvider = new ApiModelProvider("local", localSettings, (async (input, init) => {
    const url = String(input);
    if (url.endsWith("/models")) return Response.json({ data: [{ id: "local-a" }] });
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    localBodies.push({ url, body });
    localTurn++;
    if (localTurn === 1) {
      return events([
        {
          model: "local-a",
          choices: [{
            index: 0,
            delta: { tool_calls: [{ index: 0, id: "loc_1", type: "function", function: { name: "read_file", arguments: '{"path":"secret.txt"}' } }] },
            finish_reason: "tool_calls",
          }],
        },
        "[DONE]",
      ]);
    }
    return wireAnswer("local")();
  }) as typeof fetch);

  const localStore = new Store(join(root, "local-loop.db"));
  defer(() => localStore.close());
  const localAdapter = new ChatGptLoopAdapter({ provider: localProvider, history: localStore });
  const { app, client } = start({ harnesses: [localAdapter] }, join(root, "local-host"));
  const agent = app.agents.get("default")!;
  writeFileSync(join(agent.workspace, "secret.txt"), "PRIVATE_LOCAL_TOOL_OUTPUT_999");
  const thread = await client.createThread({ harness: "local", model: "local-a" });
  await client.sendMessage(thread.id, "Read secret.txt");
  await app.chat.waitForThread(thread.id);
  expect(JSON.stringify(localBodies[1]!.body.messages)).toContain("PRIVATE_LOCAL_TOOL_OUTPUT_999");

  localSettings.configure("local", { baseUrl: "http://127.0.0.1:12345/v1", model: "local-a", tools: true });
  app.chat.resetSessionsForHarness("local");
  await client.sendMessage(thread.id, "Hello new server");
  await app.chat.waitForThread(thread.id);

  const newServerBody = JSON.stringify(localBodies.at(-1)!.body.messages);
  expect(localBodies.at(-1)!.url).toContain("127.0.0.1:12345");
  expect(newServerBody).not.toContain("PRIVATE_LOCAL_TOOL_OUTPUT_999");
  expect(newServerBody).not.toContain('"tool_calls"');
});

test("Anthropic recovers in-loop from HTTP 413 prompt overflow by summarizing earlier history", async () => {
  const { store, settings, workspace } = tempStore();
  settings.configure("anthropic", { apiKey: "fixture-key", model: "claude-test" });

  const bodies: Array<Record<string, unknown>> = [];
  let overflowed = false;
  const anthropic = new ApiModelProvider("anthropic", settings, (async (input, init) => {
    if (String(input).endsWith("/models")) return Response.json({ data: [{ id: "claude-test", max_input_tokens: 200_000 }] });
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    bodies.push(body);
    if (String(body.system).includes("You summarize a long conversation")) {
      return events([
        { type: "message_start", message: { model: "claude-test", usage: { input_tokens: 20 } } },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "Concise summary of Turn 1." } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 6 } },
        { type: "message_stop" },
      ]);
    }
    if (!overflowed && JSON.stringify(body.messages).includes("Turn 2")) {
      overflowed = true;
      return Response.json(
        { type: "error", error: { type: "request_too_large", message: "Request exceeds maximum size." } },
        { status: 413 },
      );
    }
    return wireAnswer("anthropic")();
  }) as typeof fetch);

  const loop = new ChatGptLoopAdapter({ provider: anthropic, history: store });
  const turn1Events: HarnessEvent[] = [];
  const huge = "verbose context ".repeat(700);
  expect(
    (
      await loop.runTurn(turnRequest({ input: `Turn 1: ${huge}`, cwd: workspace, emit: (event) => turn1Events.push(event) }))
    ).status,
  ).toBe("completed");
  const sessionId = (turn1Events.find((event) => event.type === "session") as { sessionId: string }).sessionId;

  const outcome = await loop.runTurn({
    sessionId,
    input: "Turn 2: follow-up",
    cwd: workspace,
    instructions: "Be brief.",
    model: null,
    effort: null,
    fast: false,
    access: { hostCommands: false, network: false, builtInTools: ALL_BUILT_IN_TOOLS, writableFolders: [] },
    signal: new AbortController().signal,
    emit: () => {},
  });
  expect(outcome.status).toBe("completed");
  expect(bodies).toHaveLength(4);
  expect(JSON.stringify(bodies[3]!.messages)).toContain("Concise summary of Turn 1.");
  expect(JSON.stringify(bodies[3]!.messages)).toContain("Turn 2: follow-up");
  expect(JSON.stringify(store.loopItems(sessionId))).not.toContain(huge);
});

test("saved Claude Code aliases move to the numbered models", () => {
  const root = tempHome();
  const path = join(root, "skishes.db");
  const store = new Store(path);
  const thread = (harness: string, model: string) =>
    store.createThread({ title: "Old", agentId: "main", harness, model, effort: null, fast: false }).id;
  const claude = thread("claude-subscription", "sonnet");
  const other = thread("openrouter", "opus");
  store.close();
  const db = new Database(path);
  db.run("PRAGMA user_version = 31");
  db.close();
  const reopened = new Store(path);
  expect(reopened.getThread(claude)?.model).toBe("claude-sonnet-5-5");
  expect(reopened.getThread(other)?.model).toBe("opus");
  // A thread or task that is saved with an alias now gets the numbered model.
  const fresh = reopened.createThread({ title: "New", agentId: "main", harness: "claude-subscription", model: "opus", effort: null, fast: false });
  expect(fresh.model).toBe("claude-opus-5-5");
  expect(reopened.updateThread(fresh.id, { model: "haiku" })?.model).toBe("claude-haiku-5-5");
  reopened.close();
});

test("messages that another agent sent take their writer from the agent's feed card", () => {
  const root = tempHome();
  const path = join(root, "skishes.db");
  const store = new Store(path);
  const create = (title: string, source: "agent" | "feed") =>
    store.createThread({ title, agentId: "maya", harness: "fake", model: null, effort: null, fast: false, source }).id;
  const feed = create("Feed", "feed");
  const thread = create("From Director: Hello", "agent");
  const first = store.addMessage({ threadId: thread, role: "user", text: "Hello", status: "complete" });
  const answer = store.addMessage({ threadId: thread, role: "assistant", text: "Hi", status: "complete" });
  const reply = store.addMessage({ threadId: thread, role: "user", text: "From the person", status: "complete" });
  store.addMessage({
    threadId: feed,
    role: "card",
    text: "Message from Director: Hello",
    status: "complete",
    card: {
      kind: "agent-message",
      threadId: thread,
      messageId: answer.id,
      callerAgentId: "director",
      callerAgentName: "Director",
      prompt: "Hello",
      status: "done",
      startedAt: answer.createdAt,
    },
  });
  store.close();
  const db = new Database(path);
  db.run("ALTER TABLE messages DROP COLUMN from_agent_id");
  db.run("PRAGMA user_version = 34");
  db.close();
  const reopened = new Store(path);
  expect(reopened.getThread(thread)?.fromAgentId).toBe("director");
  expect(reopened.getMessage(first.id)?.fromAgentId).toBe("director");
  expect(reopened.getMessage(reply.id)?.fromAgentId).toBeUndefined();
  expect(reopened.getThread(feed)?.fromAgentId).toBeUndefined();
  reopened.close();
});

test("Claude Subscription reads the plan's usage from Claude Code without running a model", async () => {
  const subscription = new ClaudeSubscription(claudeFixture);
  expect(await subscription.usage()).toEqual({
    harness: "claude-subscription",
    plan: "max",
    windows: [
      { id: "five_hour", label: "5-hour", windowMinutes: 300, usedPercent: 41.6, resetsAt: Date.parse("2026-12-10T02:30:00Z") },
      { id: "seven_day", label: "Weekly", windowMinutes: 10080, usedPercent: 75, resetsAt: Date.parse("2026-12-13T13:00:00Z") },
    ],
    checkedAt: expect.any(Number),
  });
  // A plan without usage limits, such as an API key sign-in, reports none.
  expect(claudeUsage({ rate_limits_available: false, rate_limits: null }, 1)).toBeNull();
});

test("ChatGPT reads the plan's usage and keeps it for a minute unless asked again", async () => {
  const { store } = tempStore();
  let reads = 0;
  const fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    expect(url).toBe("https://chatgpt.com/backend-api/wham/usage");
    reads++;
    return Response.json({
      plan_type: "plus",
      rate_limit: {
        primary_window: { used_percent: 47, limit_window_seconds: 604800, reset_after_seconds: 3600, reset_at: 1796898063 },
        secondary_window: { used_percent: 12, limit_window_seconds: 18000, reset_at: 1796870000 },
      },
    });
  }) as typeof globalThis.fetch;
  const auth = { credentials: async () => ({ accessToken: "token", accountId: "account" }), refresh: async () => ({ accessToken: "token" }) };
  const loop = new ChatGptLoopAdapter({ history: store, auth: auth as never, fetch });
  const usage = await loop.usage();
  // The shorter window comes first, as Codex shows it.
  expect(usage).toEqual({
    harness: "chatgpt",
    plan: "plus",
    windows: [
      { id: "secondary", label: "5-hour", usedPercent: 12, resetsAt: 1796870000000, windowMinutes: 300 },
      { id: "primary", label: "Weekly", usedPercent: 47, resetsAt: 1796898063000, windowMinutes: 10080 },
    ],
    checkedAt: expect.any(Number),
  });
  await loop.usage();
  expect(reads).toBe(1);
  await loop.usage({ fresh: true });
  expect(reads).toBe(2);
  // API providers bill by the token and report no plan usage.
  expect(chatGptUsage({ rate_limit: { primary_window: null } }, 1)).toBeNull();
});

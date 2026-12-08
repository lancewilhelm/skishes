import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StafClient, type ModelProviderId } from "@staf/protocol";
import { createTestApp } from "./fixtures/test-app.ts";
import { resolvePaths } from "../src/config.ts";
import { ChatGptLoopAdapter } from "../src/harness/chatgpt/adapter.ts";
import { ApiModelProvider } from "../src/harness/chatgpt/api-provider.ts";
import { ClaudeSubscription } from "../src/harness/chatgpt/claude-subscription.ts";
import type { HarnessEvent, TurnRequest } from "../src/harness/types.ts";
import { ModelProviderSettings } from "../src/model-provider-settings.ts";
import { Store } from "../src/store.ts";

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
  const root = mkdtempSync(join(tmpdir(), "staf-provider-"));
  const store = new Store(join(root, "staf.db"));
  try {
    const settingsFile = join(root, "auth", "providers.json");
    const settings = new ModelProviderSettings(settingsFile);
    const workspace = join(root, "workspace");
    mkdirSync(workspace);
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
    const turn: TurnRequest = {
      sessionId: null, input: "Hello", cwd: workspace, instructions: "Answer briefly.", model: null, effort: null, fast: false,
      access: { network: false, writableFolders: [] }, signal: new AbortController().signal, emit: (event) => output.push(event),
    };
    expect(await loop.runTurn(turn)).toMatchObject({ status: "completed", report: { resolvedModel: "fixture" } });
    expect(output).toContainEqual({ type: "text", text: "Ready." });
    const session = output.find((event) => event.type === "session");
    expect(session).toBeDefined();
    expect(await loop.runTurn({ ...turn, input: "Continue", sessionId: session?.sessionId ?? null })).toMatchObject({ status: "completed" });
    expect(JSON.stringify(outbound[1])).toContain("Ready.");
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("a provider's model list gives the context window, and complete() sends one request without tools", async () => {
  const root = mkdtempSync(join(tmpdir(), "staf-provider-"));
  const store = new Store(join(root, "staf.db"));
  try {
    const settings = new ModelProviderSettings(join(root, "auth", "providers.json"));
    settings.configure("openrouter", { apiKey: "fixture-key", model: "fixture" });
    const workspace = join(root, "workspace");
    mkdirSync(workspace);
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
    const outcome = await loop.runTurn({
      sessionId: null, input: "Hello", cwd: workspace, instructions: "Answer briefly.", model: null, effort: null, fast: false,
      access: { network: false, writableFolders: [] }, signal: new AbortController().signal, emit: () => {},
    });
    expect(outcome).toMatchObject({ status: "completed", report: { usage: { contextTokens: 126, contextWindow: 8_000 } } });

    const signal = new AbortController().signal;
    expect(await loop.complete({ model: null, instructions: "Summarize.", input: "The talk.", signal })).toBe("Short summary.");
    expect(bodies[1]).toMatchObject({ model: "fixture", messages: [{ role: "system", content: "Summarize." }, { role: "user" }] });
    expect(JSON.stringify(bodies[1]!.messages)).toContain("The talk.");
    expect(bodies[1]!.tools).toBeUndefined();
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

function wireAnswer(id: ModelProviderId): () => Response {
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

test("Claude Subscription runs Staf's file tool and replays the result in Claude Code", async () => {
  const root = mkdtempSync(join(tmpdir(), "staf-subscription-test-"));
  const store = new Store(join(root, "staf.db"));
  const priorKey = process.env.ANTHROPIC_API_KEY;
  const priorUrl = process.env.ANTHROPIC_BASE_URL;
  process.env.ANTHROPIC_API_KEY = "fixture-api-key";
  process.env.ANTHROPIC_BASE_URL = "https://fixture.invalid";
  try {
    const cwd = join(root, "workspace");
    mkdirSync(cwd);
    writeFileSync(join(cwd, "sample.txt"), "fixture result");
    const loop = new ChatGptLoopAdapter({ history: store, subscription: new ClaudeSubscription(claudeFixture) });
    expect(await loop.status()).toMatchObject({ id: "claude-subscription", ready: true, signedIn: true });
    const output: HarnessEvent[] = [];
    const turn: TurnRequest = {
      sessionId: null, input: "What is in sample.txt?", cwd, instructions: "Answer briefly.", model: null,
      effort: null, fast: false, access: { network: false, writableFolders: [] },
      signal: new AbortController().signal, emit: (event) => output.push(event),
    };
    expect(await loop.runTurn(turn)).toMatchObject({ status: "completed", report: { resolvedModel: "claude-fixture" } });
    expect(output).toContainEqual({ type: "text", text: "fixture result" });
    expect(output).toContainEqual(expect.objectContaining({
      type: "activity", activity: expect.objectContaining({ title: "Read sample.txt", status: "done" }),
    }));
  } finally {
    if (priorKey === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = priorKey;
    if (priorUrl === undefined) delete process.env.ANTHROPIC_BASE_URL;
    else process.env.ANTHROPIC_BASE_URL = priorUrl;
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("Claude Subscription requires a Claude account sign-in", async () => {
  const subscription = new ClaudeSubscription([...claudeFixture, "api-key"]);
  expect(await subscription.status()).toMatchObject({ ready: false, signedIn: false });
});

test("a host owner configures a local provider and an agent uses it through Staf HTTP", async () => {
  const root = mkdtempSync(join(tmpdir(), "staf-local-model-"));
  let posted = 0;
  const endpoint = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === "/v1/models") return Response.json({ data: [{ id: "fixture" }] });
    expect(path).toBe("/v1/chat/completions");
    expect(req.headers.get("authorization")).toBe("Bearer local-fixture-key");
    const body = await req.json();
    expect(body).toMatchObject({ model: "fixture" });
    if (!body || typeof body !== "object" || !("messages" in body) || !Array.isArray(body.messages)) {
      throw new Error("The local provider request is missing its messages.");
    }
    expect(body.messages.at(-1)).toMatchObject({ content: [{ type: "text", text: "Hello local model" }] });
    posted++;
    return chatStream("Local model replied.");
  } });
  const paths = resolvePaths({ STAF_HOME: root });
  const app = createTestApp({ paths, hostname: "127.0.0.1", port: 0 });
  const api = new StafClient(app.url.origin);
  const config = { baseUrl: `${endpoint.url.origin}/v1`, apiKey: "local-fixture-key", tools: false };
  try {
    await expect(api.configureModelProvider("local", config)).rejects.toMatchObject({ status: 403 });
    await api.updateAccount({ newPassword: "fixture-password" });
    const { token } = await api.login({ username: "owner", password: "fixture-password", mode: "cli" });
    api.setToken(token!);
    expect(await api.configureModelProvider("local", config)).toEqual({ baseUrl: config.baseUrl, hasKey: true, tools: false });
    expect(existsSync(paths.secrets)).toBe(false);
    expect(await api.listModels("local")).toEqual([{ id: "fixture", name: "fixture", isDefault: true }]);
    const thread = await api.createThread({ harness: "local" });
    await api.sendMessage(thread.id, "Hello local model");
    await app.chat.idle();
    expect(posted).toBe(1);
    expect((await api.getThread(thread.id)).messages[1]).toMatchObject({ harness: "local", text: "Local model replied.", status: "complete" });
    await api.clearModelProvider("local");
    expect((await api.listHarnesses()).find((harness) => harness.id === "local")?.ready).toBe(false);
  } finally {
    await app.stop();
    await endpoint.stop(true);
    rmSync(root, { recursive: true, force: true });
  }
});

test("Anthropic sends cache_control and max_tokens from /v1/models (clamped to 64,000, defaulting to 16,384)", async () => {
  const root = mkdtempSync(join(tmpdir(), "staf-anthropic-caps-"));
  const store = new Store(join(root, "staf.db"));
  try {
    const settings = new ModelProviderSettings(join(root, "auth", "providers.json"));
    settings.configure("anthropic", { apiKey: "fixture-key", model: "claude-default" });
    const workspace = join(root, "workspace");
    mkdirSync(workspace);
    const posted: Array<Record<string, unknown>> = [];
    const provider = new ApiModelProvider("anthropic", settings, (async (input, init) => {
      if (String(input).endsWith("/models")) {
        return Response.json({
          data: [
            { id: "claude-default", display_name: "Default" },
            { id: "claude-medium", display_name: "Medium", max_tokens: 32_000 },
            { id: "claude-huge", display_name: "Huge", max_tokens: 128_000 },
          ],
        });
      }
      posted.push(JSON.parse(String(init?.body)));
      return wireAnswer("anthropic")();
    }) as typeof fetch);
    const loop = new ChatGptLoopAdapter({ provider, history: store });
    const baseTurn = (model: string | null): TurnRequest => ({
      sessionId: null, input: "Hi", cwd: workspace, instructions: "Be brief.", model, effort: null, fast: false,
      access: { network: false, writableFolders: [] }, signal: new AbortController().signal, emit: () => {},
    });

    await loop.runTurn(baseTurn("claude-default"));
    await loop.runTurn(baseTurn("claude-medium"));
    await loop.runTurn(baseTurn("claude-huge"));
    await loop.complete({ model: "claude-medium", instructions: "Summarize.", input: "Text.", signal: new AbortController().signal });

    expect(posted.map((body) => body.max_tokens)).toEqual([16_384, 32_000, 64_000, 32_000]);
    for (const body of posted) expect(body.cache_control).toEqual({ type: "ephemeral" });
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("OpenRouter marks Anthropic models with cache_control while non-Anthropic and local models stay plain", async () => {
  const root = mkdtempSync(join(tmpdir(), "staf-or-cache-"));
  const store = new Store(join(root, "staf.db"));
  try {
    const settings = new ModelProviderSettings(join(root, "auth", "providers.json"));
    settings.configure("openrouter", { apiKey: "fixture-key", model: "anthropic/claude-sonnet-4.6" });
    settings.configure("local", { baseUrl: "http://127.0.0.1:9999/v1", model: "anthropic/local-clone", tools: false });
    const workspace = join(root, "workspace");
    mkdirSync(workspace);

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
    const turn = (model: string): TurnRequest => ({
      sessionId: null, input: "Hello", cwd: workspace, instructions: "Be brief.", model, effort: null, fast: false,
      access: { network: false, writableFolders: [] }, signal: new AbortController().signal, emit: () => {},
    });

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
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("Anthropic continues on max_tokens for text and truncated tool calls, and stops after three continuations", async () => {
  const root = mkdtempSync(join(tmpdir(), "staf-anthropic-continue-"));
  const store = new Store(join(root, "staf.db"));
  try {
    const settings = new ModelProviderSettings(join(root, "auth", "providers.json"));
    settings.configure("anthropic", { apiKey: "fixture-key", model: "claude-test" });
    const workspace = join(root, "workspace");
    mkdirSync(workspace);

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
    const outcome = await loop.runTurn({
      sessionId: null, input: "Write the file.", cwd: workspace, instructions: "Be brief.", model: null, effort: null, fast: false,
      access: { network: false, writableFolders: [] }, signal: new AbortController().signal, emit: (event) => output.push(event),
    });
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
    const cappedOutcome = await cappedLoop.runTurn({
      sessionId: null, input: "Write forever.", cwd: workspace, instructions: "Be brief.", model: null, effort: null, fast: false,
      access: { network: false, writableFolders: [] }, signal: new AbortController().signal, emit: (event) => cappedEvents.push(event),
    });
    expect(cappedOutcome).toMatchObject({
      status: "failed",
      error: expect.stringContaining("output limit"),
    });
    expect(truncatedCalls).toBe(4);
    expect(cappedEvents.filter((event) => event.type === "text").map((event) => event.text).join("")).toBe("Chunk 1 Chunk 2 Chunk 3 Chunk 4 ");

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
    expect(await toolCutLoop.runTurn({
      sessionId: null, input: "Write too much.", cwd: workspace, instructions: "Be brief.", model: null, effort: null, fast: false,
      access: { network: false, writableFolders: [] }, signal: new AbortController().signal, emit: () => {},
    })).toMatchObject({
      status: "failed",
      error: expect.stringContaining("output limit"),
    });
    expect(toolCutCalls).toBe(4);

    await expect(cappedLoop.complete({
      model: null,
      instructions: "Summarize.",
      input: "Long chat.",
      signal: new AbortController().signal,
    })).rejects.toThrow("output limit");
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("OpenRouter Chat Completions continues on finish_reason length for both tool calls and text", async () => {
  const root = mkdtempSync(join(tmpdir(), "staf-chat-continue-"));
  const store = new Store(join(root, "staf.db"));
  try {
    const settings = new ModelProviderSettings(join(root, "auth", "providers.json"));
    settings.configure("openrouter", { apiKey: "fixture-key", model: "openai/gpt-5" });
    const workspace = join(root, "workspace");
    mkdirSync(workspace);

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
    const outcome = await loop.runTurn({
      sessionId: null, input: "Do the work.", cwd: workspace, instructions: "Be brief.", model: null, effort: null, fast: false,
      access: { network: false, writableFolders: [] }, signal: new AbortController().signal, emit: (event) => output.push(event),
    });
    expect(outcome.status).toBe("completed");
    expect(existsSync(join(workspace, "bad.txt"))).toBe(false);
    expect(JSON.stringify(bodies[1]!.messages)).toContain("before finishing its tool call, so nothing was run");
    expect(JSON.stringify(bodies[2]!.messages)).toContain("Continue directly from where you stopped");
    expect(output.filter((event) => event.type === "text").map((event) => event.text).join("")).toBe("First half second half.");
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

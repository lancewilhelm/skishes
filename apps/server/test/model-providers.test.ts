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
      access: { network: false, writableFolders: [], harnessApps: [] }, signal: new AbortController().signal, emit: (event) => output.push(event),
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
      access: { network: false, writableFolders: [], harnessApps: [] }, signal: new AbortController().signal, emit: () => {},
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
      effort: null, fast: false, access: { network: false, writableFolders: [], harnessApps: [] },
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

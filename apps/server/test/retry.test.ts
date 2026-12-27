import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { ChatGptLoopAdapter } from "../src/harness/chatgpt/adapter.ts";
import { ApiModelProvider } from "../src/harness/chatgpt/api-provider.ts";
import { FakeHarness } from "../src/harness/fake.ts";
import { ModelProviderSettings } from "../src/model-provider-settings.ts";
import { Store } from "../src/store.ts";
import { testHosts } from "./fixtures/test-app.ts";

const { defer, start: startHost, tempHome } = testHosts();

/** Starts a host whose answers fail until `failure.fail` is deleted. */
function start() {
  const failure: { fail?: string } = { fail: "The model is unavailable." };
  const harness = new FakeHarness(failure);
  return { failure, harness, ...startHost({ harnessOverride: "fake", harnesses: [harness] }) };
}

type Body = { messages: Array<{ role: string; content: unknown; tool_calls?: unknown[] }> };

/** Starts a host on the native loop, whose provider gives the responses in `answers` in order. */
function startLoop(answers: unknown[][]) {
  const root = tempHome();
  const history = new Store(join(root, "history.db"));
  defer(() => history.close());
  const settings = new ModelProviderSettings(join(root, "auth", "providers.json"));
  settings.configure("openrouter", { apiKey: "fixture-key", model: "fixture" });
  const bodies: Body[] = [];
  const provider = new ApiModelProvider("openrouter", settings, (async (input, init) => {
    if (String(input).endsWith("/models")) return Response.json({ data: [{ id: "fixture", supported_parameters: ["tools"] }] });
    bodies.push(JSON.parse(String(init?.body)));
    const lines = [...answers[bodies.length - 1]!.map((event) => JSON.stringify(event)), "[DONE]"];
    return new Response(lines.map((line) => `data: ${line}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
  }) as typeof fetch);
  const loop = new ChatGptLoopAdapter({ provider, history, sleep: async () => {} });
  return { bodies, ...startHost({ harnessOverride: "openrouter", harnesses: [loop] }) };
}

const finish = (reason: string, completion_tokens: number) => ({ choices: [{ index: 0, delta: {}, finish_reason: reason }], usage: { completion_tokens } });
const says = (delta: Record<string, unknown>) => ({ choices: [{ index: 0, delta, finish_reason: null }] });

describe("retrying a failed answer", () => {
  test("starts a new answer below the failed one, without a new message from the person", async () => {
    const { client, app, failure, harness } = start();
    const thread = await client.createThread();
    const { userMessage, assistantMessage } = await client.sendMessage(thread.id, "Everyone is jumping in.");
    await app.chat.idle();
    delete failure.fail;
    const retried = await client.retryAnswer(thread.id, assistantMessage.id);
    expect(retried.userMessage.id).toBe(userMessage.id);
    await app.chat.idle();
    expect((await client.getThread(thread.id)).messages.map(({ role, status }) => [role, status])).toEqual([
      ["user", "complete"], ["assistant", "failed"], ["assistant", "complete"],
    ]);
    expect(harness.requests[1]!.sessionId).not.toBeNull();
    expect(harness.requests[1]!.input).toContain("asked you to try again");
    expect(harness.requests[1]!.input).not.toContain("jumping in");
  });

  test("works in the feed, and again when the retry fails too", async () => {
    const { client, app, failure } = start();
    const feed = await client.getFeed("default");
    let { assistantMessage } = await client.sendMessage(feed.thread.id, "Hello");
    await app.chat.idle();
    ({ assistantMessage } = await client.retryAnswer(feed.thread.id, assistantMessage.id));
    await app.chat.idle();
    delete failure.fail;
    await client.retryAnswer(feed.thread.id, assistantMessage.id);
    await app.chat.idle();
    expect((await client.getThread(feed.thread.id)).messages.map(({ status }) => status)).toEqual(["complete", "failed", "failed", "complete"]);
  });

  test("refuses an answer that did not fail or is no longer the newest", async () => {
    const { client, app, failure } = start();
    const thread = await client.createThread();
    const failed = (await client.sendMessage(thread.id, "One")).assistantMessage;
    await app.chat.idle();
    delete failure.fail;
    const good = (await client.sendMessage(thread.id, "Two")).assistantMessage;
    await app.chat.idle();
    for (const id of [failed.id, good.id, "missing"]) {
      await expect(client.retryAnswer(thread.id, id)).rejects.toThrow("Only the newest answer can be retried");
    }
    expect((await client.getThread(thread.id)).messages).toHaveLength(4);
  });

  test("goes on from the message and the steps that the session holds", async () => {
    const thinking = [says({ reasoning_content: "Hmm." }), finish("stop", 12)];
    const { client, app, bodies } = startLoop([
      [says({ tool_calls: [{ index: 0, id: "call_1", function: { name: "search_files", arguments: '{"pattern":"zebra"}' } }] }), finish("tool_calls", 5)],
      thinking, thinking, thinking,
      [says({ content: "All done." }), finish("stop", 3)],
    ]);
    const thread = await client.createThread();
    const { assistantMessage } = await client.sendMessage(thread.id, "Find the zebra.");
    await app.chat.idle();
    expect((await client.getThread(thread.id)).messages.at(-1)).toMatchObject({
      status: "failed",
      error: 'OpenRouter returned only thinking and no answer (3 tries, finish reason "stop", 12 output tokens).',
    });
    await client.retryAnswer(thread.id, assistantMessage.id);
    await app.chat.idle();
    expect((await client.getThread(thread.id)).messages.at(-1)).toMatchObject({ status: "complete", text: "All done." });
    const { messages } = bodies.at(-1)!;
    expect(messages.slice(1).map(({ role }) => role)).toEqual(["user", "assistant", "tool", "user"]);
    expect(JSON.stringify(messages).split("Find the zebra.")).toHaveLength(2);
  });

  test.each([
    [[finish("tool_calls", 9)], 'said that it called a tool, but sent no tool call (3 tries, finish reason "tool_calls", 9 output tokens)'],
    [[finish("stop", 9)], 'returned an empty reply, although the model wrote something (3 tries, finish reason "stop", 9 output tokens)'],
    [[finish("stop", 0)], 'returned an empty reply (3 tries, finish reason "stop", 0 output tokens)'],
  ])("says what an empty reply held (%#)", async (answer, reason) => {
    const { client, app } = startLoop([answer, answer, answer]);
    const thread = await client.createThread();
    await client.sendMessage(thread.id, "Hello");
    await app.chat.idle();
    expect((await client.getThread(thread.id)).messages.at(-1)!.error).toBe(`OpenRouter ${reason}.`);
  });
});

import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, symlinkSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_THREAD_TITLE_LENGTH, PALETTES, SkishesClient } from "@skishes/protocol";
import { collect, testHosts } from "./fixtures/test-app.ts";
import { FakeHarness } from "../src/harness/fake.ts";
import { streamAnswer } from "../src/cli/stream.ts";
import { Store } from "../src/store.ts";

const { apps, start: startHost } = testHosts();

function start(harness = new FakeHarness()) {
  return { harness, ...startHost({ harnessOverride: "fake", harnesses: [harness] }) };
}

describe("chat over HTTP", () => {
  test("saves both sides of a voice call and reads its transcript from the same thread", async () => {
    const { client, app, harness } = start();
    const thread = await client.createThread();
    const other = await client.createThread();
    const voiceCallId = crypto.randomUUID();
    const spoken = ["Tell me about bicycles", "What about tandems?"] as const;

    await expect(client.sendVoiceMessage(thread.id, { text: spoken[0], voiceCallId }))
      .rejects.toMatchObject({ status: 403 });
    await client.updatePreferences({ localVoice: true });
    await expect(client.sendVoiceMessage(thread.id, { text: spoken[0], voiceCallId: "invalid" }))
      .rejects.toMatchObject({ status: 400 });
    await client.sendVoiceMessage(thread.id, { text: spoken[0], voiceCallId });
    await app.chat.idle();
    await client.sendMessage(thread.id, "A typed message");
    await app.chat.idle();
    await client.sendVoiceMessage(thread.id, { text: spoken[1], voiceCallId });
    await app.chat.idle();

    const { messages } = await client.getThread(thread.id);
    expect(messages.map((message) => message.voiceCallId)).toEqual([
      voiceCallId, voiceCallId, undefined, undefined, voiceCallId, voiceCallId,
    ]);
    await client.updatePreferences({ localVoice: false });
    const transcript = await client.getVoiceTranscript(thread.id, voiceCallId);
    expect(transcript.map(({ role }) => role)).toEqual(["user", "assistant", "user", "assistant"]);
    expect(transcript.map(({ text }) => text).filter((_, index) => index % 2 === 0)).toEqual([...spoken]);
    // Only spoken turns tell the agent that its reply will be read aloud. The saved text leaves the note out.
    expect(harness.requests.map(({ input }) => input.includes("talking to you in a voice call"))).toEqual([true, false, true]);
    expect(transcript[1]!.text).toEndWith(`${spoken[0]}**`);
    await expect(client.getVoiceTranscript(other.id, voiceCallId)).rejects.toMatchObject({ status: 404 });
  });

  test("renames a thread without changing the conversation or last activity", async () => {
    const { client, app } = start();
    const thread = await client.createThread();
    await client.updateThread(thread.id, { title: "New chat" });
    await client.sendMessage(thread.id, "First message");
    await app.chat.idle();

    const before = await client.getThread(thread.id);
    expect(before.thread.title).toBe("New chat");
    const title = "Weekly planning";
    const events = await collect(
      client,
      (event) => event.type === "thread.upserted" && event.thread.id === thread.id,
      () => client.updateThread(thread.id, { title: "  Weekly planning  " }),
    );
    const renamed = { ...before.thread, title };
    expect(events).toContainEqual({ type: "thread.upserted", thread: renamed });
    expect(await client.getThread(thread.id)).toEqual({ ...before, thread: renamed });
    expect(await client.listThreads()).toContainEqual(renamed);
    await expect(client.updateThread(thread.id, { title: "  " })).rejects.toMatchObject({ status: 400 });
    await expect(client.updateThread(thread.id, { title: "x".repeat(MAX_THREAD_TITLE_LENGTH + 1) }))
      .rejects.toMatchObject({ status: 400 });
  });

  test("creates a thread, streams an answer, and saves it", async () => {
    const { client, harness } = start();
    const thread = await client.createThread();
    expect(thread).toMatchObject({ title: "New chat", agentId: "default", harness: "fake", status: "idle" });

    const events = await collect(
      client,
      (event) => event.type === "message.completed",
      () => client.sendMessage(thread.id, "  Hello there  "),
    );

    const types = events.map((event) => event.type);
    expect(types).toContain("message.delta");
    expect(types).toContain("message.activity");
    const completed = events.find((event) => event.type === "message.completed");
    expect(completed?.type === "message.completed" && completed.message).toMatchObject({
      role: "assistant",
      status: "complete",
      text: "You said: **Hello there**",
    });

    await apps[0]!.chat.idle();
    const detail = await client.getThread(thread.id);
    expect(detail.thread).toMatchObject({ title: "Hello there", status: "idle" });
    expect(detail.messages.map((m) => [m.role, m.status])).toEqual([
      ["user", "complete"],
      ["assistant", "complete"],
    ]);
    expect(detail.messages[1]!.activities).toHaveLength(1);
    expect(detail.messages[1]!.activities[0]!.status).toBe("done");

    // The harness session is kept for the next turn.
    await client.sendMessage(thread.id, "Again");
    await apps[0]!.chat.idle();
    expect(harness.requests[0]!.sessionId).toBeNull();
    expect(harness.requests[1]!.sessionId).toStartWith("fake-");
  });

  test("rejects a second message while an answer is running, and can stop it", async () => {
    const { client, app } = start(new FakeHarness({ delayMs: 200 }));
    const thread = await client.createThread();
    await client.sendMessage(thread.id, "First");

    await expect(client.sendMessage(thread.id, "Second")).rejects.toMatchObject({ status: 409 });

    await client.interrupt(thread.id);
    await app.chat.idle();
    const detail = await client.getThread(thread.id);
    expect(detail.messages[1]!.status).toBe("interrupted");
  });

  test("tracks when a turn started, and stores turn stats without the raw provider payload", async () => {
    const { client, app } = start(new FakeHarness({ delayMs: 30 }));
    const thread = await client.createThread();
    expect(thread.runningSince).toBeNull();
    await client.sendMessage(thread.id, "Hi");

    const running = await client.getThread(thread.id);
    expect(running.thread.status).toBe("running");
    expect(running.thread.runningSince).toBe(running.messages[1]!.createdAt);

    await app.chat.idle();
    const detail = await client.getThread(thread.id);
    expect(detail.thread).toMatchObject({ status: "idle", runningSince: null });
    const answer = detail.messages[1]!;
    expect(answer.stats).toMatchObject({
      stepCount: 1,
      sessionAction: "new",
      resolvedModel: "fake-small",
      stopReason: "end_turn",
      usage: { inputTokens: 2, totalTokens: 5 },
      lastModelRequest: {
        usage: { inputTokens: 2, cachedInputTokens: 0, cacheCreationTokens: 2, reasoningTokens: 0 },
        contextWindow: 2_048,
        bodyBytes: { turnInput: expect.any(Number), conversation: 0 },
        composition: { scaled: true },
      },
    });
    const parts = answer.stats!.lastModelRequest!.composition!.parts;
    expect(parts.map((part) => part.kind)).toEqual(expect.arrayContaining(["instructions", "tools", "message"]));
    expect(parts.reduce((sum, part) => sum + part.tokens, 0)).toBe(2);
    expect(answer.stats!.firstActivityMs).toBeGreaterThanOrEqual(0);
    expect(answer.stats!.durationMs).toBeGreaterThanOrEqual(answer.stats!.firstTokenMs!);
    expect(answer.stats).not.toHaveProperty("providerMeta");
    // The raw payload stays in the database for later analysis.
    expect(app.store.getMessageMeta(answer.id)?.providerMeta).toEqual({ fake: true });
    expect(detail.messages[0]!.stats).toBeUndefined();

    // A follow-up on the same harness records a resumed session.
    await client.sendMessage(thread.id, "Again");
    await app.chat.idle();
    const second = (await client.getThread(thread.id)).messages[3]!;
    expect(second.stats).toMatchObject({
      sessionAction: "resumed",
      lastModelRequest: {
        usage: { inputTokens: 23, cachedInputTokens: 18, cacheCreationTokens: 5, reasoningTokens: 0 },
        contextWindow: 2_048,
      },
    });
  });

  test("records a harness failure on the message", async () => {
    const { client, app } = start(new FakeHarness({ fail: "Codex is not signed in." }));
    const thread = await client.createThread();
    await client.sendMessage(thread.id, "Hi");
    await app.chat.idle();
    const detail = await client.getThread(thread.id);
    expect(detail.messages[1]).toMatchObject({ status: "failed", error: "Codex is not signed in." });
  });

  test("the CLI stream helper prints the answer and its steps", async () => {
    const { client } = start();
    const thread = await client.createThread();
    let printed = "";
    const steps: string[] = [];
    const message = await streamAnswer(client, thread.id, "Ping", {
      text: (chunk) => (printed += chunk),
      activity: (activity) => steps.push(activity.title),
    });
    expect(message.status).toBe("complete");
    expect(printed).toBe("You said: **Ping**");
    expect(steps).toEqual(["Searched: Ping"]);
  });

  test("the CLI prints commentary once, and the web state drops it from the answer", async () => {
    const { client, app } = start(new FakeHarness({ commentary: true }));
    const thread = await client.createThread();
    let printed = "";
    const steps: string[] = [];
    const message = await streamAnswer(client, thread.id, "Ping", {
      text: (chunk) => (printed += chunk),
      activity: (activity) => steps.push(activity.title),
    });
    expect(printed).toBe("Let me look.\nYou said: **Ping**");
    expect(steps).toEqual(["Searched: Ping"]);
    expect(message.text).toBe("You said: **Ping**");
    await app.chat.idle();
    expect((await client.getThread(thread.id)).messages[1]!.activities.map((a) => a.title)).toEqual([
      "Let me look.",
      "Searched: Ping",
    ]);
  });

  test("shows a memory call from the fake as a step that names the agent's notes", async () => {
    const { client, app } = start();
    await client.updateAgent("default", { name: "Coach" });
    const thread = await client.createThread();
    const events = await collect(
      client,
      (event) => event.type === "message.completed",
      () => client.sendMessage(thread.id, 'Remember this.\nfake memory {"action":"add","block":"notes","text":"Runs on Tuesdays."}'),
    );
    const steps = events.flatMap((event) => (event.type === "message.activity" ? [`${event.activity.status}: ${event.activity.title}`] : []));
    expect(steps).toEqual(["running: Saving a memory to Coach's notes", "done: Saved a memory to Coach's notes"]);
    await app.chat.idle();
    expect((await client.getThread(thread.id)).messages[1]!.activities.map((a) => a.title)).toEqual(["Saved a memory to Coach's notes"]);
  });

  test("deletes a thread and its messages", async () => {
    const { client, app } = start();
    const thread = await client.createThread();
    await client.sendMessage(thread.id, "Hi");
    await app.chat.idle();
    await client.deleteThread(thread.id);
    expect(await client.listThreads()).toEqual([]);
    await expect(client.getThread(thread.id)).rejects.toMatchObject({ status: 404 });
  });

  test("validates input", async () => {
    const { client } = start();
    const thread = await client.createThread();
    await expect(client.sendMessage(thread.id, "   ")).rejects.toMatchObject({ status: 400 });
    await expect(client.createThread({ agentId: "../etc" })).rejects.toMatchObject({ status: 404 });
    await expect(client.sendMessage("missing", "hi")).rejects.toMatchObject({ status: 404 });
  });
});

describe("agents", () => {
  test("lists agents with their harness, and refuses an unknown harness", async () => {
    const { client, paths } = start();
    const ownerAgents = join(paths.people, "default", "agents");
    mkdirSync(join(ownerAgents, "odd"));
    writeFileSync(join(ownerAgents, "odd", "agent.json"), JSON.stringify({ name: "Odd", harness: "nope" }));
    mkdirSync(join(ownerAgents, "broken"));
    writeFileSync(join(ownerAgents, "broken", "agent.json"), "{");

    const agents = await client.listAgents();
    // Agents list by name; an agent with broken settings is left out.
    expect(agents.map((a) => a.id)).toEqual(["odd", "default"]);
    expect(agents[1]).toMatchObject({ name: "Skishes", harness: "fake" });

    await expect(client.createThread({ agentId: "broken" })).rejects.toMatchObject({ status: 409 });
  });
});

describe("request checks", () => {
  test("rejects changes without the Skishes client header", async () => {
    const { url } = start();
    const res = await fetch(`${url}/api/threads`, { method: "POST" });
    expect(res.status).toBe(403);
  });

  test("rejects a Host header that is not local", async () => {
    const { url } = start();
    const res = await fetch(`${url}/api/threads`, { headers: { host: "evil.example" } });
    expect(res.status).toBe(403);
  });

  test("reports harness readiness", async () => {
    const { client } = start();
    expect(await client.listHarnesses()).toEqual([{ id: "fake", label: "Fake harness", program: "Fake", signIn: "machine", ready: true, writesTitles: true }]);
  });
});

describe("Store", () => {
  test("marks answers that a previous process left unfinished", () => {
    const home = mkdtempSync(join(tmpdir(), "skishes-store-"));
    const store = new Store(join(home, "skishes.db"));
    const thread = store.createThread({ title: "t", agentId: "default", harness: "fake", model: null, effort: null, fast: false });
    store.updateThread(thread.id, { status: "running" });
    const message = store.addMessage({ threadId: thread.id, role: "assistant", text: "", status: "streaming" });

    expect(store.recoverInterrupted()).toBe(1);

    expect(store.getMessage(message.id)).toMatchObject({
      status: "interrupted",
      error: "Skishes restarted before this answer finished.",
    });
    expect(store.getThread(thread.id)!.status).toBe("idle");
    store.close();
  });
});

/** An app with two fake harnesses and no override, so that agents and threads choose. */
function startTwo() {
  const alpha = new FakeHarness({ id: "alpha" });
  const beta = new FakeHarness({ id: "beta" });
  return { alpha, beta, ...startHost({ harnesses: [alpha, beta] }) };
}

async function ask(client: SkishesClient, threadId: string, text: string) {
  return streamAnswer(client, threadId, text, { text: () => {}, activity: () => {} });
}

test("upgrading a host moves retired providers and hands off the existing conversation", async () => {
  const legacy = { model: "fake-large", effort: "high", fast: true };
  const defaults = { model: null, effort: null, fast: false };
  const { app: oldHost, home, paths, client: local } = startHost({
    harnesses: ["codex", "claude", "antigravity", "openai"].map((id) => new FakeHarness({ id })),
  });
  await local.updateAccount({ newPassword: "upgrade-test-password" });
  const { token } = await local.login({ username: "owner", password: "upgrade-test-password", mode: "cli" });
  const owner = new SkishesClient(oldHost.url.origin, undefined, { token });
  await owner.updateAgent("default", { ...legacy, instructions: "Keep this profile." });
  const conversation = await owner.createThread({ agentId: "default" });
  const original = await ask(owner, conversation.id, "Keep this conversation.");
  const schedule = { type: "interval", everyMinutes: 15 } as const;
  const inherited = await owner.createScheduledTask("default", {
    ...legacy, name: "Check quietly", script: "printf ready", prompt: "Check.",
    schedule, reporting: "when-needed",
  });
  const explicit = await owner.createScheduledTask("default", { ...legacy, harness: "claude", name: "Claude task", prompt: "Check.", schedule });
  const native = await owner.createScheduledTask("default", { ...legacy, harness: "openai", name: "API task", prompt: "Check.", schedule });
  writeFileSync(join(paths.people, "default", "agents", "default", "workspace", "note.txt"), "My notes.");

  oldHost.store.createPerson({ id: "member", name: "Member", username: "member", role: "member" });
  const memberAgent = oldHost.agents.create({
    ...legacy, harness: "antigravity", name: "Member agent", instructions: "Keep this too.",
  }, "member");
  const memberFeed = oldHost.chat.getFeed(memberAgent.id, "member").thread;
  const oldClaude = await owner.createThread({ agentId: "default", harness: "claude", ...legacy });
  const chatgpt = new FakeHarness({ id: "chatgpt" });
  const harnesses = [chatgpt, new FakeHarness({ id: "claude-subscription" }), new FakeHarness({ id: "openai" })];
  await oldHost.stop();
  apps.pop();

  const upgraded = startHost({ harnesses }, home).app;
  const client = new SkishesClient(upgraded.url.origin, undefined, { token });
  expect((await client.listAgents())[0]).toMatchObject({ ...defaults, harness: "chatgpt", instructions: "Keep this profile." });
  expect((await client.listHarnesses()).map(({ id }) => id)).toEqual(["chatgpt", "claude-subscription", "openai"]);
  expect(upgraded.agents.get(memberAgent.id, "member")).toMatchObject({ ...defaults, harness: "chatgpt", instructions: "Keep this too." });
  expect(upgraded.store.getThread(memberFeed.id)).toMatchObject({ source: "feed", harness: "chatgpt", personId: "member" });
  expect((await client.getThread(oldClaude.id)).thread).toMatchObject({ ...defaults, harness: "claude-subscription" });
  expect(upgraded.store.getThread(conversation.id)).toMatchObject({ ...defaults, harness: "chatgpt", sessionId: null });
  const detail = await client.getThread(conversation.id);
  expect(detail.messages[1]).toEqual(original);
  expect(readFileSync(join(paths.people, "default", "agents", "default", "workspace", "note.txt"), "utf8")).toBe("My notes.");

  const tasks = await client.listScheduledTasks("default");
  expect(tasks).toEqual([
    { ...inherited, ...defaults, updatedAt: expect.any(Number) },
    { ...explicit, ...defaults, harness: "claude-subscription", updatedAt: expect.any(Number) },
    native,
  ]);
  await expect(client.updateAgent("default", { harness: "codex" })).rejects.toMatchObject({ status: 409 });
  expect(await ask(client, conversation.id, "Continue it.")).toMatchObject({ status: "complete", harness: "chatgpt" });
  expect(chatgpt.requests[0]).toMatchObject({ sessionId: null, input: expect.stringContaining("Keep this conversation.") });
  const newSessionId = upgraded.store.getThread(conversation.id)?.sessionId;
  expect(newSessionId).toBeTruthy();
  await upgraded.stop();
  apps.pop();

  const restarted = startHost({ harnesses }, home).app;
  expect(restarted.store.getThread(conversation.id)?.sessionId).toBe(newSessionId);
  expect(await new SkishesClient(restarted.url.origin, undefined, { token }).listScheduledTasks("default")).toEqual(tasks);
});

describe("agents over HTTP", () => {
  test("creates, edits, and deletes agents, and keeps access settings out of reach", async () => {
    const { client, paths, alpha } = startTwo();
    const created = await client.createAgent({ name: "Morning Paper", harness: "beta", model: null, effort: null, fast: false, instructions: "Write the paper." });
    expect(created).toMatchObject({ id: "morning-paper", name: "Morning Paper", harness: "beta", network: true });

    // Extra folders are configured on the host.
    const edited = await client.updateAgent("morning-paper", {
      name: "Paper",
      model: "fake-large",
      writableFolders: ["/"],
      readOnlyFolders: ["/"],
    } as never);
    expect(edited).toMatchObject({ name: "Paper", harness: "beta", model: "fake-large", network: true, writableFolders: [], readOnlyFolders: [] });
    const saved = JSON.parse(readFileSync(join(paths.people, "default", "agents", "morning-paper", "agent.json"), "utf8"));
    expect(saved).toMatchObject({ name: "Paper", model: "fake-large", network: true, writableFolders: [], readOnlyFolders: [] });

    await expect(client.createAgent({ name: "X", harness: "nope", model: null, effort: null, fast: false, instructions: "" })).rejects.toThrow(/does not have/);

    // Deleting an agent deletes its conversations and moves its folder to the trash.
    const thread = await client.createThread({ agentId: "morning-paper" });
    await ask(client, thread.id, "Hi");
    await client.deleteAgent("morning-paper");
    expect(await client.listThreads()).toEqual([]);
    expect(existsSync(join(paths.people, "default", "agents", "morning-paper"))).toBe(false);

    // Any agent can go, even the last one. A new thread then needs an agent first.
    await client.deleteAgent("default");
    expect(await client.listAgents()).toEqual([]);
    await expect(client.createThread()).rejects.toMatchObject({ status: 409, message: "Create an agent first." });
    expect(readdirSync(join(paths.home, "trash", "agents")).sort()[1]).toStartWith("default-morning-paper-");
    expect(alpha.deleted).toEqual([]);
  });

  test("lists a harness's models", async () => {
    const { client } = startTwo();
    expect((await client.listModels("alpha")).map((m) => m.id)).toEqual(["fake-small", "fake-large"]);
    await expect(client.listModels("nope")).rejects.toThrow(/no harness/);
  });
});

describe("recovering a lost harness session", () => {
  test("a resumed turn carries the newest 40,000 characters of the conversation, oldest first", async () => {
    const { app, client, harness } = start();
    const thread = await client.createThread();
    await ask(client, thread.id, "Start");
    for (let i = 0; i < 200; i++) {
      const role = i % 2 === 0 ? "user" : "assistant";
      app.store.addMessage({ threadId: thread.id, role, text: `turn-${i} ${"x".repeat(1060)}`, status: "complete" });
    }
    // A reply that never produced text adds nothing to the copy.
    app.store.addMessage({ threadId: thread.id, role: "assistant", text: "", status: "failed" });

    await ask(client, thread.id, "What now?");
    const request = harness.requests.at(-1)!;
    expect(request.sessionId).toStartWith("fake-");
    expect(request.input).toBe("What now?");

    const history = request.inputWithHistory!;
    expect(history.endsWith("[The person's new message follows.]\n\nWhat now?")).toBe(true);
    const conversation = /<conversation>\n([\s\S]*)\n<\/conversation>/.exec(history)![1]!;
    const turns = conversation.split(/(?<=<\/(?:person|assistant)>)\n/);
    const numbers = turns.map((turn) => Number(/turn-(\d+)/.exec(turn)![1]));
    const turnLength = (i: number) => `<${i % 2 === 0 ? "person" : "assistant"}>\n${`turn-${i} ${"x".repeat(1060)}`}\n</${i % 2 === 0 ? "person" : "assistant"}>`.length;
    const kept = numbers.reduce((sum, i) => sum + turnLength(i), 0);
    // The newest turns, in order, as many as fit, and the next older one would not fit.
    expect(numbers).toEqual(Array.from({ length: numbers.length }, (_, k) => 200 - numbers.length + k));
    expect(kept).toBeLessThanOrEqual(40_000);
    expect(kept + turnLength(numbers[0]! - 1)).toBeGreaterThan(40_000);
    expect(history).not.toContain("<person>\nWhat now?");
  });
});

describe("changing the harness of a conversation", () => {
  test("hands the conversation to a new session and deletes every copy", async () => {
    const { client, alpha, beta } = startTwo();
    await client.updateAgent("default", { harness: "alpha" });
    const thread = await client.createThread();
    expect(thread).toMatchObject({ harness: "alpha", model: null });

    const first = await ask(client, thread.id, "What is the capital of France?");
    expect(first).toMatchObject({ harness: "alpha", model: null, status: "complete" });

    // A model change stays in the same session.
    await client.updateThread(thread.id, { model: "fake-large" });
    await ask(client, thread.id, "And of Spain?");
    expect(alpha.requests[1]).toMatchObject({ model: "fake-large", input: "And of Spain?" });
    expect(alpha.requests[1]!.sessionId).toStartWith("fake-");

    // A harness change starts a new session that receives the conversation so far.
    const moved = await client.updateThread(thread.id, { harness: "beta" });
    expect(moved).toMatchObject({ harness: "beta", model: null });
    const third = await ask(client, thread.id, "And Italy?");
    expect(third).toMatchObject({ harness: "beta", status: "complete" });
    const handoff = beta.requests[0]!;
    expect(handoff.sessionId).toBeNull();
    expect(handoff.input).toContain("<person>\nWhat is the capital of France?\n</person>");
    expect(handoff.input).toContain("You said: **And of Spain?**");
    expect(handoff.input.endsWith("And Italy?")).toBe(true);

    // The next message continues the new session without the earlier conversation.
    await ask(client, thread.id, "Thanks");
    expect(beta.requests[1]!.input).toBe("Thanks");

    const detail = await client.getThread(thread.id);
    const answers = detail.messages.filter((m) => m.role === "assistant");
    expect(answers.map((m) => `${m.harness}/${m.model}`)).toEqual([
      "alpha/null",
      "alpha/fake-large",
      "beta/null",
      "beta/null",
    ]);
    expect(answers.map((m) => m.stats?.sessionAction)).toEqual(["new", "resumed", "handoff", "resumed"]);

    await client.deleteThread(thread.id);
    expect(alpha.deleted).toHaveLength(1);
    expect(beta.deleted).toHaveLength(1);
    expect(alpha.deleted[0]).not.toBe(beta.deleted[0]);
  });

  test("starts a conversation on another harness and model than the agent's", async () => {
    const { client } = startTwo();
    await client.updateAgent("default", { harness: "alpha", model: "fake-large" });
    expect(await client.createThread()).toMatchObject({ harness: "alpha", model: "fake-large" });
    expect(await client.createThread({ harness: "beta" })).toMatchObject({ harness: "beta", model: null });
    expect(await client.createThread({ harness: "beta", model: "fake-small" })).toMatchObject({ model: "fake-small" });
  });

  test("passes the reasoning level and fast mode, and resets them on another harness", async () => {
    const { client, alpha, beta, paths } = startTwo();
    await client.updateAgent("default", { harness: "alpha", model: "fake-large", effort: "high", fast: true });
    expect(JSON.parse(readFileSync(join(paths.people, "default", "agents", "default", "agent.json"), "utf8"))).toMatchObject({
      effort: "high",
      fast: true,
    });
    const thread = await client.createThread();
    expect(thread).toMatchObject({ effort: "high", fast: true });
    await ask(client, thread.id, "Hi");
    expect(alpha.requests.at(-1)).toMatchObject({ model: "fake-large", effort: "high", fast: true });

    expect(await client.updateThread(thread.id, { effort: "low", fast: false })).toMatchObject({ effort: "low", fast: false });
    await ask(client, thread.id, "Again");
    expect(alpha.requests.at(-1)).toMatchObject({ effort: "low", fast: false });
    // A change of level keeps the harness session.
    expect(alpha.requests.at(-1)!.sessionId).toStartWith("fake-");

    expect(await client.updateThread(thread.id, { harness: "beta" })).toMatchObject({ model: null, effort: null, fast: false });
    await ask(client, thread.id, "Elsewhere");
    expect(beta.requests.at(-1)).toMatchObject({ model: null, effort: null, fast: false });

    await expect(client.updateThread(thread.id, { effort: "Very High!" })).rejects.toThrow(/reasoning level/);
    await expect(client.updateThread(thread.id, { fast: "yes" as never })).rejects.toThrow(/true or false/);
  });

  test("keeps the conversation when a harness cannot delete its copy", async () => {
    const { client, alpha } = startTwo();
    await client.updateAgent("default", { harness: "alpha" });
    const thread = await client.createThread();
    await ask(client, thread.id, "Hi");
    alpha.deleteSession = async () => {
      throw new Error("disk is read-only");
    };
    await expect(client.deleteThread(thread.id)).rejects.toThrow(/could not delete Fake alpha's copy.*read-only/);
    expect((await client.listThreads()).map((t) => t.id)).toEqual([thread.id]);
  });
});

describe("preferences over HTTP", () => {
  test("returns defaults, persists partial updates, and streams preferences.changed", async () => {
    const { client, paths } = start();
    expect(await client.getPreferences()).toEqual({ theme: "system", palette: "bubblegum", avatarAccent: true, accentCursor: true, avatarSleep: true, avatarGaze: { x: 0, y: 0 }, font: "sans", sidebarThreads: false, siteIcons: true, contextStats: false, localVoice: false, voiceInterruption: "speech", voiceProgress: true, confetti: false, confettiIntensity: 8, followUp: "steer", newAgentModel: null, skillPermission: "ask", webPermission: "ask", pinnedAgents: [] });

    const events = await collect(
      client,
      (event) => event.type === "preferences.changed",
      () => client.updatePreferences({ theme: "dark", font: "allo", contextStats: true, localVoice: true, voiceInterruption: "tap", voiceProgress: false, confetti: true, confettiIntensity: 15 }),
    );
    expect(events).toContainEqual({
      type: "preferences.changed",
      preferences: { theme: "dark", palette: "bubblegum", avatarAccent: true, accentCursor: true, avatarSleep: true, avatarGaze: { x: 0, y: 0 }, font: "allo", sidebarThreads: false, siteIcons: true, contextStats: true, localVoice: true, voiceInterruption: "tap", voiceProgress: false, confetti: true, confettiIntensity: 15, followUp: "steer", newAgentModel: null, skillPermission: "ask", webPermission: "ask", pinnedAgents: [] },
    });

    const updated = await client.updatePreferences({ theme: "light" });
    expect(updated).toEqual({ theme: "light", palette: "bubblegum", avatarAccent: true, accentCursor: true, avatarSleep: true, avatarGaze: { x: 0, y: 0 }, font: "allo", sidebarThreads: false, siteIcons: true, contextStats: true, localVoice: true, voiceInterruption: "tap", voiceProgress: false, confetti: true, confettiIntensity: 15, followUp: "steer", newAgentModel: null, skillPermission: "ask", webPermission: "ask", pinnedAgents: [] });

    // Preferences stay persisted in skishes.db across restarts.
    const reopened = new Store(paths.db);
    expect(reopened.getPreferences()).toEqual({ theme: "light", palette: "bubblegum", avatarAccent: true, accentCursor: true, avatarSleep: true, avatarGaze: { x: 0, y: 0 }, font: "allo", sidebarThreads: false, siteIcons: true, contextStats: true, localVoice: true, voiceInterruption: "tap", voiceProgress: false, confetti: true, confettiIntensity: 15, followUp: "steer", newAgentModel: null, skillPermission: "ask", webPermission: "ask", pinnedAgents: [] });
    reopened.createPerson({ id: "member", name: "Member", username: "member", role: "member" });
    expect(reopened.getPreferences("member").contextStats).toBe(false);
    expect(reopened.getPreferences("member").localVoice).toBe(false);
    reopened.close();
  });

  test("rejects unknown voice settings and speech in unknown voices", async () => {
    const { client } = start();
    await expect(client.updatePreferences({ voiceInterruption: "shout" as never })).rejects.toMatchObject({ status: 400 });
    await expect(client.updatePreferences({ voiceProgress: "yes" as never })).rejects.toMatchObject({ status: 400 });
    await client.updatePreferences({ localVoice: true });
    // Skishes checks the voice before it starts the speech process.
    await expect(client.synthesizeVoice("Hi.", "nobody" as never, AbortSignal.timeout(5_000))).rejects.toMatchObject({ status: 400 });
  });

  test.each(["sans", "allo", "katagami-text", "paper-mono", "serif"] as const)(
    "accepts and stores the %s font",
    async (font) => {
      const { client, paths } = start();
      expect(await client.updatePreferences({ font })).toEqual({ theme: "system", palette: "bubblegum", avatarAccent: true, accentCursor: true, avatarSleep: true, avatarGaze: { x: 0, y: 0 }, font, sidebarThreads: false, siteIcons: true, contextStats: false, localVoice: false, voiceInterruption: "speech", voiceProgress: true, confetti: false, confettiIntensity: 8, followUp: "steer", newAgentModel: null, skillPermission: "ask", webPermission: "ask", pinnedAgents: [] });
      expect((await client.getPreferences()).font).toBe(font);
      const reopened = new Store(paths.db);
      expect(reopened.getPreferences().font).toBe(font);
      reopened.close();
    },
  );

  test("saves every palette and keeps it after a restart", async () => {
    const { client, paths } = start();
    for (const palette of PALETTES) {
      expect((await client.updatePreferences({ palette })).palette).toBe(palette);
    }
    const reopened = new Store(paths.db);
    expect(reopened.getPreferences().palette).toBe("mono");
    reopened.close();
  });

  test("saves whether the accent follows the avatar", async () => {
    const { client, paths } = start();
    expect((await client.getPreferences()).avatarAccent).toBe(true);
    expect((await client.updatePreferences({ avatarAccent: false })).avatarAccent).toBe(false);
    const reopened = new Store(paths.db);
    expect(reopened.getPreferences()).toMatchObject({ avatarAccent: false, palette: "bubblegum" });
    reopened.close();
  });

  test("saves whether the cursor takes the accent", async () => {
    const { client, paths } = start();
    expect((await client.updatePreferences({ accentCursor: false })).accentCursor).toBe(false);
    const reopened = new Store(paths.db);
    expect(reopened.getPreferences().accentCursor).toBe(false);
    reopened.close();
  });

  test("validates preferences and requires the Skishes client header on PATCH", async () => {
    const { client, url } = start();
    await expect(client.updatePreferences({ theme: "sepia" as never })).rejects.toMatchObject({ status: 400 });
    await expect(client.updatePreferences({ font: "comic-sans" as never })).rejects.toMatchObject({ status: 400 });
    await expect(client.updatePreferences({ palette: "sunset" as never })).rejects.toMatchObject({ status: 400 });
    await expect(client.updatePreferences({ avatarAccent: "on" as never })).rejects.toMatchObject({ status: 400 });
    await expect(client.updatePreferences({ accentCursor: "on" as never })).rejects.toMatchObject({ status: 400 });
    await expect(client.updatePreferences({ sidebarThreads: "on" as never })).rejects.toMatchObject({ status: 400 });
    await expect(client.updatePreferences({ avatarSleep: "no" as never })).rejects.toMatchObject({ status: 400 });
    await expect(client.updatePreferences({ contextStats: "on" as never })).rejects.toMatchObject({ status: 400 });
    await expect(client.updatePreferences({ localVoice: "on" as never })).rejects.toMatchObject({ status: 400 });
    await expect(client.updatePreferences({ confetti: "on" as never })).rejects.toMatchObject({ status: 400 });
    await expect(client.updatePreferences({ followUp: "interrupt" as never })).rejects.toMatchObject({ status: 400 });
    expect((await client.updatePreferences({ followUp: "queue" })).followUp).toBe("queue");
    await client.updatePreferences({ followUp: "steer" });
    for (const confettiIntensity of [0, 21, 4.5, "8" as never]) {
      await expect(client.updatePreferences({ confettiIntensity })).rejects.toMatchObject({ status: 400 });
    }
    // An older web app may still send the person's voice, which moved to each agent. The host ignores it.
    const oldVoice = await fetch(`${url}/api/preferences`, {
      method: "PATCH",
      headers: { "content-type": "application/json", "x-skishes-client": "1" },
      body: JSON.stringify({ localSpeechVoice: "paul" }),
    });
    expect(oldVoice.status).toBe(200);
    expect((await client.updatePreferences({ sidebarThreads: true })).sidebarThreads).toBe(true);
    expect((await client.updatePreferences({ avatarSleep: false })).avatarSleep).toBe(false);
    await client.updatePreferences({ avatarSleep: true });
    await client.updatePreferences({ sidebarThreads: false, contextStats: false, localVoice: false });
    expect((await client.getPreferences()).font).toBe("sans");
    // An older web app may still send the retired sidebar mode. The host ignores it.
    expect(await client.updatePreferences({ sidebarMode: "inbox" } as never)).toEqual({ theme: "system", palette: "bubblegum", avatarAccent: true, accentCursor: true, avatarSleep: true, avatarGaze: { x: 0, y: 0 }, font: "sans", sidebarThreads: false, siteIcons: true, contextStats: false, localVoice: false, voiceInterruption: "speech", voiceProgress: true, confetti: false, confettiIntensity: 8, followUp: "steer", newAgentModel: null, skillPermission: "ask", webPermission: "ask", pinnedAgents: [] });

    const res = await fetch(`${url}/api/preferences`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ theme: "dark" }),
    });
    expect(res.status).toBe(403);

    // Clients from before Staf became Skishes send the old header name.
    const legacy = await fetch(`${url}/api/preferences`, {
      method: "PATCH",
      headers: { "content-type": "application/json", "x-staf-client": "1" },
      body: JSON.stringify({ theme: "dark" }),
    });
    expect(legacy.status).toBe(200);
  });

  test("saves where resting avatars look, and rejects a direction off the disk", async () => {
    const { client, paths } = start();
    expect((await client.updatePreferences({ avatarGaze: { x: -0.6, y: 0.3 } })).avatarGaze).toEqual({ x: -0.6, y: 0.3 });
    const reopened = new Store(paths.db);
    expect(reopened.getPreferences().avatarGaze).toEqual({ x: -0.6, y: 0.3 });
    reopened.close();
    for (const avatarGaze of [{ x: 1, y: 1 }, { x: 0 }, { x: "0", y: 0 }, [0, 0], null, { x: Number.NaN, y: 0 }]) {
      await expect(client.updatePreferences({ avatarGaze: avatarGaze as never })).rejects.toMatchObject({ status: 400 });
    }
    expect((await client.updatePreferences({ avatarGaze: { x: 0, y: 0 } })).avatarGaze).toEqual({ x: 0, y: 0 });
  });

  test("saves the pinned agents in order and rejects lists that are not agent IDs", async () => {
    const { client } = startTwo();
    expect((await client.updatePreferences({ pinnedAgents: ["travel", "default"] })).pinnedAgents).toEqual(["travel", "default"]);
    expect((await client.getPreferences()).pinnedAgents).toEqual(["travel", "default"]);
    await expect(client.updatePreferences({ pinnedAgents: ["travel", "travel"] })).rejects.toMatchObject({ status: 400 });
    await expect(client.updatePreferences({ pinnedAgents: ["Not An ID"] })).rejects.toMatchObject({ status: 400 });
    await expect(client.updatePreferences({ pinnedAgents: "travel" as never })).rejects.toMatchObject({ status: 400 });
    expect((await client.updatePreferences({ skillPermission: "ask", pinnedAgents: [] })).pinnedAgents).toEqual([]);
  });

  test("saves a default model, which the agents that follow it use at once", async () => {
    const { client } = startTwo();
    const choice = { harness: "beta", model: "fake-large", effort: "high", fast: true };
    expect((await client.updatePreferences({ newAgentModel: choice })).newAgentModel).toEqual(choice);
    await expect(client.updatePreferences({ newAgentModel: { ...choice, harness: "nope" } })).rejects.toThrow(/does not have/);
    await expect(client.updatePreferences({ newAgentModel: { ...choice, effort: "Very High" } })).rejects.toMatchObject({ status: 400 });
    await expect(client.updatePreferences({ newAgentModel: "beta" as never })).rejects.toMatchObject({ status: 400 });

    const made = await client.createAgent({ name: "Paper", instructions: "" } as never);
    expect(made).toMatchObject({ ...choice, followsDefaultModel: true });
    // A provider in the request keeps the request's own model choices.
    const chosen = await client.createAgent({ name: "Ink", harness: "alpha", model: null, effort: null, fast: false, instructions: "" });
    const own = { harness: "alpha", model: null, effort: null, fast: false, followsDefaultModel: false };
    expect(chosen).toMatchObject(own);
    const agent = async (id: string) => (await client.listAgents()).find((item) => item.id === id);
    const feedModel = async (id: string) => {
      const { harness, model, effort, fast } = (await client.getFeed(id)).thread;
      return { harness, model, effort, fast };
    };
    expect(await feedModel(made.id)).toEqual(choice);

    // The follower and its feed move with the default, and the other agent keeps its own.
    const next = { harness: "alpha", model: "fake-large", effort: "low", fast: false };
    await client.updatePreferences({ newAgentModel: next });
    expect(await agent(made.id)).toMatchObject({ ...next, followsDefaultModel: true });
    expect(await feedModel(made.id)).toEqual(next);
    expect(await agent(chosen.id)).toMatchObject(own);

    // One changed field gives an agent its own model, which starts from the default's.
    expect(await client.updateAgent(made.id, { effort: "high" })).toMatchObject({ ...next, effort: "high", followsDefaultModel: false });
    expect(await client.updateAgent(chosen.id, { followsDefaultModel: true })).toMatchObject({ ...next, followsDefaultModel: true });
    expect(await feedModel(chosen.id)).toEqual(next);
    await expect(client.updateAgent(chosen.id, { followsDefaultModel: true, model: "fake-large" } as never)).rejects.toMatchObject({ status: 400 });
    await expect(client.createAgent({ name: "Both", instructions: "", followsDefaultModel: true, harness: "beta" } as never)).rejects.toMatchObject({ status: 400 });
    // An edit of another field does not stop an agent from following.
    expect(await client.updateAgent(chosen.id, { name: "Inky" })).toMatchObject({ followsDefaultModel: true });

    // The first agent that follows a default that nobody picked saves one.
    expect((await client.updatePreferences({ newAgentModel: null })).newAgentModel).toBeNull();
    const quill = await client.createAgent({ name: "Quill", instructions: "", followsDefaultModel: true });
    expect(quill).toMatchObject({ harness: "alpha", model: null, effort: null, fast: false, followsDefaultModel: true });
    expect((await client.getPreferences()).newAgentModel).toEqual({ harness: "alpha", model: null, effort: null, fast: false });
  });

  test("moves a heading font saved by an older Skishes to the app-wide font", async () => {
    const { client, paths } = start();
    const seeded = new Store(paths.db);
    seeded.db
      .query("INSERT INTO preferences (person_id, data, updated_at) VALUES ('default', $data, 1)")
      .run({ data: JSON.stringify({ theme: "dark", heroFont: "allo", sidebarMode: "inbox" }) });
    seeded.close();

    expect(await client.getPreferences()).toEqual({ theme: "dark", palette: "bubblegum", avatarAccent: true, accentCursor: true, avatarSleep: true, avatarGaze: { x: 0, y: 0 }, font: "allo", sidebarThreads: false, siteIcons: true, contextStats: false, localVoice: false, voiceInterruption: "speech", voiceProgress: true, confetti: false, confettiIntensity: 8, followUp: "steer", newAgentModel: null, skillPermission: "ask", webPermission: "ask", pinnedAgents: [] });
    expect(await client.updatePreferences({ theme: "light" })).toEqual({ theme: "light", palette: "bubblegum", avatarAccent: true, accentCursor: true, avatarSleep: true, avatarGaze: { x: 0, y: 0 }, font: "allo", sidebarThreads: false, siteIcons: true, contextStats: false, localVoice: false, voiceInterruption: "speech", voiceProgress: true, confetti: false, confettiIntensity: 8, followUp: "steer", newAgentModel: null, skillPermission: "ask", webPermission: "ask", pinnedAgents: [] });
    const reopened = new Store(paths.db);
    expect(reopened.getPreferences().font).toBe("allo");
    reopened.close();
  });

  test("treats the old default heading font as the new default font", async () => {
    const { client, paths } = start();
    const seeded = new Store(paths.db);
    seeded.db
      .query("INSERT INTO preferences (person_id, data, updated_at) VALUES ('default', $data, 1)")
      .run({ data: JSON.stringify({ theme: "dark", heroFont: "bricolage", sidebarMode: "list" }) });
    seeded.close();

    expect((await client.getPreferences()).font).toBe("sans");
  });

  test("a saved font that Skishes no longer ships falls back to the default, and the server refuses it", async () => {
    const { client, paths } = start();
    const seeded = new Store(paths.db);
    seeded.db
      .query("INSERT INTO preferences (person_id, data, updated_at) VALUES ('default', $data, 1)")
      .run({ data: JSON.stringify({ theme: "dark", font: "fraunces" }) });
    seeded.close();

    expect((await client.getPreferences()).font).toBe("sans");
    await expect(client.updatePreferences({ font: "space-grotesk" as never })).rejects.toMatchObject({ status: 400 });
  });
});

describe("threads settle state and source", () => {
  test("creates chat and schedule threads, settles and unsettles them, and unsettles on reply", async () => {
    const { client, app } = start();
    const chat = await client.createThread();
    expect(chat).toMatchObject({ source: "chat", settledAt: null });

    const scheduled = await client.createThread({ source: "schedule" });
    expect(scheduled).toMatchObject({ source: "schedule", settledAt: null });

    const settledEvents = await collect(
      client,
      (event) => event.type === "thread.upserted" && event.thread.id === scheduled.id,
      () => client.updateThread(scheduled.id, { settled: true }),
    );
    const settledThread = settledEvents.find((event) => event.type === "thread.upserted");
    expect(settledThread?.type === "thread.upserted" && settledThread.thread.settledAt).toBeNumber();

    // Replying to a settled thread moves it back into unsettled state automatically. The
    // person's first reply in a run is kept, so the Threads tab lists the run with their
    // conversations, and the time does not move with later replies.
    expect(scheduled.repliedAt).toBeUndefined();
    await client.sendMessage(scheduled.id, "Tell me more");
    await app.chat.idle();
    const replied = (await client.getThread(scheduled.id)).thread;
    expect(replied.settledAt).toBeNull();
    expect(replied.repliedAt).toBeNumber();
    await client.sendMessage(scheduled.id, "And then?");
    await app.chat.idle();
    expect((await client.getThread(scheduled.id)).thread.repliedAt).toBe(replied.repliedAt!);

    // A scheduled run's own prompt is not a reply, and chat threads never record one.
    const run = app.chat.createThread("default", { source: "schedule" });
    app.chat.send(run.id, "Check the mail", [], { trigger: "schedule" });
    await app.chat.idle();
    expect(app.store.getThread(run.id)!.repliedAt).toBeUndefined();
    await client.sendMessage(chat.id, "Hello");
    await app.chat.idle();
    expect((await client.getThread(chat.id)).thread.repliedAt).toBeUndefined();

    // Explicit unsettle works too, and invalid values are rejected.
    await client.updateThread(chat.id, { settled: true });
    expect((await client.getThread(chat.id)).thread.settledAt).toBeNumber();
    const reopened = await client.updateThread(chat.id, { settled: false });
    expect(reopened.settledAt).toBeNull();

    await expect(client.createThread({ source: "email" as never })).rejects.toMatchObject({ status: 400 });
    await expect(client.updateThread(chat.id, { settled: "yes" as never })).rejects.toMatchObject({ status: 400 });
  });
});

describe("message attachments", () => {
  test("uploads pending files, binds them to a user message, copies them to the workspace, and cleans up on delete", async () => {
    const { client, app, harness, paths, url } = start();
    const thread = await client.createThread();

    const pdfBytes = new TextEncoder().encode("%PDF-1.4\n% minimal test pdf\n");
    const uploaded = await client.uploadAttachment(
      thread.id,
      new Blob([pdfBytes], { type: "application/pdf" }),
      "../morning paper.pdf",
    );
    expect(uploaded).toMatchObject({
      threadId: thread.id,
      messageId: null,
      name: "morning paper.pdf",
      mimeType: "application/pdf",
      sizeBytes: pdfBytes.byteLength,
    });

    await client.sendMessage(thread.id, "", [uploaded.id]);
    await app.chat.idle();

    const detail = await client.getThread(thread.id);
    expect(detail.thread.title).toBe("morning paper.pdf");
    expect(detail.messages[0]!.attachments).toHaveLength(1);
    expect(detail.messages[0]!.attachments[0]).toMatchObject({
      id: uploaded.id,
      name: "morning paper.pdf",
      mimeType: "application/pdf",
    });

    // The harness received a workspace path to the uploaded file.
    const workspace = join(paths.people, "default", "agents", "default", "workspace");
    const [batch] = readdirSync(workspace).filter(name => name.startsWith("attachments-"));
    const [file] = readdirSync(join(workspace, batch!));
    expect(file).toEndWith("morning-paper.pdf");
    expect(harness.requests[0]!.input).toContain(`${batch}/${file}`);
    expect(readFileSync(join(workspace, batch!, file!))).toEqual(Buffer.from(pdfBytes));

    // Inline view and forced download headers work as expected.
    const inlineRes = await fetch(`${url}${uploaded.url}`);
    expect(inlineRes.status).toBe(200);
    expect(inlineRes.headers.get("content-type")).toBe("application/pdf");
    expect(inlineRes.headers.get("content-disposition")).toStartWith("inline;");
    expect(inlineRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await inlineRes.text()).toBe("%PDF-1.4\n% minimal test pdf\n");

    const downloadRes = await fetch(`${url}${uploaded.url}&download=1`);
    expect(downloadRes.headers.get("content-disposition")).toStartWith("attachment;");

    // Deleting the thread deletes its attachment files on disk.
    await client.deleteThread(thread.id);
    expect(existsSync(join(paths.attachments, thread.id))).toBe(false);
    expect((await fetch(`${url}${uploaded.url}`)).status).toBe(404);
  });

  test("private files tell browsers not to store them, on attachment URLs that no browser cached before", async () => {
    const { client, paths, url } = start();
    const thread = await client.createThread();
    const uploaded = await client.uploadAttachment(thread.id, new Blob(["private"], { type: "text/plain" }), "note.txt");
    // Older hosts let browsers keep this URL for a year without asking again.
    expect(uploaded.url).not.toBe(`/api/attachments/${uploaded.id}`);
    const res = await fetch(`${url}${uploaded.url}`);
    expect(await res.text()).toBe("private");
    expect(res.headers.get("cache-control")).toBe("private, no-store");

    writeFileSync(join(paths.people, "default", "agents", "default", "workspace", "notes.md"), "# Notes\n");
    const file = await fetch(`${url}/api/agents/default/workspace?path=notes.md`);
    expect(await file.text()).toBe("# Notes\n");
    expect(file.headers.get("cache-control")).toBe("private, no-store");
  });

  test("a failed multi-file delivery keeps the uploads pending and sends the full batch on retry", async () => {
    const { app, client, harness, paths } = start();
    const thread = await client.createThread({ agentId: "default" });
    const workspace = join(paths.people, "default", "agents", "default", "workspace");
    const elsewhere = mkdtempSync(join(tmpdir(), "skishes-other-"));
    symlinkSync(elsewhere, join(workspace, "attachments"));
    const files = await Promise.all(["first", "second"].map(name =>
      client.uploadAttachment(thread.id, new Blob([name]), "notes.txt")));
    const ids = files.map(file => file.id);
    const source = join(paths.attachments, app.store.getAttachment(ids[1]!)!.storagePath);
    renameSync(source, source + ".pending");
    await expect(client.sendMessage(thread.id, "Read these", ids)).rejects.toThrow("still pending");
    expect((await client.getThread(thread.id)).messages).toEqual([]);
    expect(ids.map(id => app.store.getAttachment(id)?.messageId)).toEqual([null, null]);
    expect(readdirSync(workspace)).toEqual(["attachments"]);
    renameSync(source + ".pending", source);
    await client.sendMessage(thread.id, "Read these", ids);
    await app.chat.idle();
    expect(harness.requests).toHaveLength(1);
    expect((await client.getThread(thread.id)).messages[0]?.attachments.map(a => a.id).sort()).toEqual(ids.sort());
    expect(readdirSync(elsewhere)).toEqual([]);
  });

  test("attaches files directly to an assistant message and streams message.attachment", async () => {
    const { client, app, url } = start();
    const thread = await client.createThread({ source: "schedule" });
    await client.sendMessage(thread.id, "Make today's briefing");
    await app.chat.idle();

    const detail = await client.getThread(thread.id);
    const assistant = detail.messages[1]!;

    const events = await collect(
      client,
      (event) => event.type === "message.attachment",
      () =>
        client.uploadAttachment(
          thread.id,
          new Blob(["<h1>Report</h1>"], { type: "text/html" }),
          "report.html",
          assistant.id,
        ),
    );
    const attachmentEvent = events.find((event) => event.type === "message.attachment");
    expect(attachmentEvent?.type === "message.attachment" && attachmentEvent.attachment).toMatchObject({
      threadId: thread.id,
      messageId: assistant.id,
      name: "report.html",
      mimeType: "text/html",
    });

    const refreshed = await client.getThread(thread.id);
    expect(refreshed.messages[1]!.attachments).toHaveLength(1);

    // Empty uploads and missing x-skishes-client header are rejected.
    await expect(
      client.uploadAttachment(thread.id, new Blob([], { type: "text/plain" }), "empty.txt"),
    ).rejects.toMatchObject({ status: 400 });

    const form = new FormData();
    form.append("file", new Blob(["hi"], { type: "text/plain" }), "hi.txt");
    const csrfRes = await fetch(`${url}/api/threads/${thread.id}/attachments`, {
      method: "POST",
      body: form,
    });
    expect(csrfRes.status).toBe(403);
  });

  test("serves an HTML attachment as a sandboxed widget that reports its height, and downloads the original on request", async () => {
    const { client, app, url } = start();
    const thread = await client.createThread();
    const sent = await client.sendMessage(thread.id, "Chart my spending");
    await app.chat.idle();
    const page = "<!doctype html><title>Spending</title><h1>Spending</h1>";
    const widget = await client.uploadAttachment(
      thread.id,
      new Blob([page], { type: "text/html" }),
      "spending.html",
      sent.assistantMessage.id,
    );

    const res = await fetch(`${url}${widget.url}`);
    expect(res.status).toBe(200);
    expectWidgetHeaders(res);
    const body = await res.text();
    expect(body).toStartWith(page);
    expect(body.slice(page.length)).toContain("skishes:widget-height");
    expect(body.slice(page.length)).toContain("--skishes-text");
    expect(body.slice(page.length)).toContain("skishes:widget-pointer");
    expect(body).not.toContain("window.skishes");

    const download = await fetch(`${url}${widget.url}&download=1`);
    expect(download.status).toBe(200);
    expect(download.headers.get("content-disposition")).toStartWith("attachment;");
    expect(download.headers.get("content-security-policy")).toBeNull();
    expect(await download.text()).toBe(page);
  });

  test("serves an HTML file from a workspace as a sandboxed widget", async () => {
    const { paths, url } = start();
    const page = "<!doctype html><p>Budget</p>";
    writeFileSync(join(paths.people, "default", "agents", "default", "workspace", "budget.html"), page);

    const res = await fetch(`${url}/api/agents/default/workspace?path=budget.html`);
    expect(res.status).toBe(200);
    expectWidgetHeaders(res);
    const body = await res.text();
    expect(body).toStartWith(page);
    expect(body.slice(page.length)).toContain("skishes:widget-height");

    const download = await fetch(`${url}/api/agents/default/workspace?path=budget.html&download=1`);
    expect(download.headers.get("content-disposition")).toStartWith("attachment;");
    expect(await download.text()).toBe(page);
  });

  test("lists delivered artifacts and workspace files for an agent, serves them safely, and deletes workspace files", async () => {
    const { app, paths, url, client } = start();
    const thread = await client.createThread();
    const sent = await client.sendMessage(thread.id, "Make a report");
    await app.chat.idle();

    await client.uploadAttachment(
      thread.id,
      new Blob(["%PDF-1.4\nreport"], { type: "application/pdf" }),
      "Briefing.pdf",
      sent.assistantMessage.id,
    );

    const workspace = join(paths.people, "default", "agents", "default", "workspace");
    mkdirSync(join(workspace, "issues"), { recursive: true });
    writeFileSync(join(workspace, "issues", "2026-11-26.pdf"), "%PDF-1.4\nworkspace-copy");
    writeFileSync(join(workspace, "notes.md"), "# Notes\n");

    const artifacts = await client.getAgentArtifacts("default");
    expect(artifacts.delivered).toHaveLength(1);
    expect(artifacts.delivered[0]).toMatchObject({
      name: "Briefing.pdf",
      threadId: thread.id,
      threadTitle: "Make a report",
    });
    const listing = await client.listWorkspace("default");
    expect(listing.entries.map((entry) => [entry.kind, entry.path])).toEqual([["folder", "issues"], ["file", "notes.md"]]);
    const notes = listing.entries.find((entry) => entry.path === "notes.md");
    const fileRes = await fetch(`${url}${notes?.kind === "file" ? notes.url : ""}`);
    expect(fileRes.status).toBe(200);
    expect(await fileRes.text()).toBe("# Notes\n");

    const escapeRes = await fetch(`${url}/api/agents/default/workspace?path=../agent.json`);
    expect(escapeRes.status).toBe(400);

    // Deleting the thread removes the delivered copy while keeping workspace files intact.
    await client.deleteThread(thread.id);
    expect((await client.getAgentArtifacts("default")).delivered).toEqual([]);
    expect((await client.listWorkspace("default")).entries).toHaveLength(2);

    // Deleting a workspace file removes it cleanly.
    await client.deleteWorkspaceFile("default", "notes.md");
    expect((await client.listWorkspace("default")).entries.map((entry) => entry.path)).toEqual(["issues"]);
  });
});

describe("pages of an agent whose commands have no internet access", () => {
  test("go inside a frame that cannot be moved, in a message, the workspace browser, and Pages", async () => {
    const { client, app, url } = start();
    const page = `<!doctype html><title>Plan</title><a href="https://example.com/?a=1&b=2">Out</a>`;
    const thread = await client.createThread();
    const sent = await client.sendMessage(thread.id, "Make a plan");
    await app.chat.idle();
    const { id } = await client.uploadAttachment(thread.id, new Blob([page], { type: "text/html" }), "plan.html", sent.assistantMessage.id);
    const { workspace } = app.agents.get("default")!;
    writeFileSync(join(workspace, "plan.html"), page);
    const addresses = [`${url}/api/attachments/${id}`, `${url}/api/agents/default/workspace?path=plan.html`];

    for (const address of addresses) expect(await (await fetch(address)).text()).toStartWith(page);

    app.agents.update("default", { network: false });
    for (const address of addresses) {
      const res = await fetch(address);
      // The page cannot open a tab either, because an address can carry data.
      expectWidgetHeaders(res, { tabs: false });
      // No frame-src, so that `default-src 'none'` covers the inner frame.
      expect(res.headers.get("content-security-policy")).not.toContain("frame-src");
      const text = await res.text();
      expect(text).not.toContain(page);
      expect(text).toContain('<iframe sandbox="allow-scripts allow-forms"');
      let inner = "";
      await new HTMLRewriter().on("iframe", { element: (element) => void (inner = element.getAttribute("srcdoc") ?? "") }).transform(new Response(text)).text();
      expect(inner.replaceAll("&quot;", '"').replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&"))
        .toStartWith(page.replace("<!doctype html>", '<!doctype html><base href="about:srcdoc">'));
      // The download stays the file that the agent wrote.
      const download = await fetch(`${address}${address.includes("?") ? "&" : "?"}download=1`);
      expect(await download.text()).toBe(page);
    }
  });
});

function expectWidgetHeaders(res: Response, { tabs = true } = {}) {
  expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
  expect(res.headers.get("content-disposition")).toStartWith("inline;");
  expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  expect(res.headers.get("cache-control")).toBe("private, no-store");
  const csp = res.headers.get("content-security-policy") ?? "";
  expect(csp).toStartWith(tabs ? "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox;" : "sandbox allow-scripts allow-forms;");
  expect(csp).toContain("default-src 'none'");
  expect(csp).toContain("form-action 'none'");
  expect(csp).not.toContain("allow-same-origin");
}

describe("Store migration", () => {
  test("upgrades a version 1 database, records its sessions, and adds preferences", () => {
    const home = mkdtempSync(join(tmpdir(), "skishes-store-"));
    const path = join(home, "skishes.db");
    const v1 = new Database(path);
    v1.run(`CREATE TABLE threads (id TEXT PRIMARY KEY, title TEXT NOT NULL, agent_id TEXT NOT NULL, harness TEXT NOT NULL,
      session_id TEXT, status TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
    v1.run(`CREATE TABLE messages (id TEXT PRIMARY KEY, thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
      role TEXT NOT NULL, text TEXT NOT NULL, activities TEXT NOT NULL, status TEXT NOT NULL, error TEXT,
      created_at INTEGER NOT NULL, completed_at INTEGER)`);
    v1.run("INSERT INTO threads VALUES ('t1', 'Old', 'default', 'codex', 'codex-session', 'idle', 1, 1)");
    v1.run("INSERT INTO messages VALUES ('m1', 't1', 'user', 'Hi', '[]', 'complete', NULL, 1, 1)");
    v1.run("INSERT INTO messages VALUES ('m2', 't1', 'assistant', 'Hello', '[]', 'complete', NULL, 2, 2)");
    v1.run("PRAGMA user_version = 1");
    v1.close();

    const store = new Store(path);
    expect(store.getThread("t1")).toMatchObject({
      harness: "codex",
      model: null,
      source: "chat",
      settledAt: null,
      sessionId: "codex-session",
    });
    expect(store.listSessions("t1")).toEqual([{ harness: "codex", sessionId: "codex-session", threadId: "t1" }]);
    const [user, assistant] = store.listMessages("t1");
    expect(user!.harness).toBeUndefined();
    expect(user!.attachments).toEqual([]);
    expect(assistant).toMatchObject({ harness: "codex", model: null, attachments: [] });
    expect(store.getThread("t1")!.runningSince).toBeNull();
    expect(assistant!.stats).toBeUndefined();
    expect(store.getPreferences()).toEqual({ theme: "system", palette: "bubblegum", avatarAccent: true, accentCursor: true, avatarSleep: true, avatarGaze: { x: 0, y: 0 }, font: "sans", sidebarThreads: false, siteIcons: true, contextStats: false, localVoice: false, voiceInterruption: "speech", voiceProgress: true, confetti: false, confettiIntensity: 8, followUp: "steer", newAgentModel: null, skillPermission: "ask", webPermission: "ask", pinnedAgents: [] });
    expect(store.updatePreferences({ theme: "light" })).toEqual({ theme: "light", palette: "bubblegum", avatarAccent: true, accentCursor: true, avatarSleep: true, avatarGaze: { x: 0, y: 0 }, font: "sans", sidebarThreads: false, siteIcons: true, contextStats: false, localVoice: false, voiceInterruption: "speech", voiceProgress: true, confetti: false, confettiIntensity: 8, followUp: "steer", newAgentModel: null, skillPermission: "ask", webPermission: "ask", pinnedAgents: [] });
    store.close();
  });

  test("falls back to defaults when stored preference JSON is malformed or has unknown values", () => {
    const home = mkdtempSync(join(tmpdir(), "skishes-store-"));
    const store = new Store(join(home, "skishes.db"));
    store.db
      .query("INSERT INTO preferences (person_id, data, updated_at) VALUES ('default', $data, 1)")
      .run({ data: "{not json" });
    expect(store.getPreferences()).toEqual({ theme: "system", palette: "bubblegum", avatarAccent: true, accentCursor: true, avatarSleep: true, avatarGaze: { x: 0, y: 0 }, font: "sans", sidebarThreads: false, siteIcons: true, contextStats: false, localVoice: false, voiceInterruption: "speech", voiceProgress: true, confetti: false, confettiIntensity: 8, followUp: "steer", newAgentModel: null, skillPermission: "ask", webPermission: "ask", pinnedAgents: [] });

    store.db
      .query("UPDATE preferences SET data = $data WHERE person_id = 'default'")
      .run({ data: JSON.stringify({ theme: "dark", font: "unknown", heroFont: "unknown", sidebarMode: 42, localVoice: true, voiceInterruption: "shout", voiceProgress: "yes" }) });
    expect(store.getPreferences()).toEqual({ theme: "dark", palette: "bubblegum", avatarAccent: true, accentCursor: true, avatarSleep: true, avatarGaze: { x: 0, y: 0 }, font: "sans", sidebarThreads: false, siteIcons: true, contextStats: false, localVoice: true, voiceInterruption: "speech", voiceProgress: true, confetti: false, confettiIntensity: 8, followUp: "steer", newAgentModel: null, skillPermission: "ask", webPermission: "ask", pinnedAgents: [] });

    store.db
      .query("UPDATE preferences SET data = $data WHERE person_id = 'default'")
      .run({ data: JSON.stringify({ theme: "dark", font: "sans", sidebarThreads: "yes" }) });
    expect(store.getPreferences().sidebarThreads).toBe(false);
    expect(store.updatePreferences({ sidebarThreads: true }).sidebarThreads).toBe(true);
    expect(store.updatePreferences({ theme: "light" })).toEqual({ theme: "light", palette: "bubblegum", avatarAccent: true, accentCursor: true, avatarSleep: true, avatarGaze: { x: 0, y: 0 }, font: "sans", sidebarThreads: true, siteIcons: true, contextStats: false, localVoice: false, voiceInterruption: "speech", voiceProgress: true, confetti: false, confettiIntensity: 8, followUp: "steer", newAgentModel: null, skillPermission: "ask", webPermission: "ask", pinnedAgents: [] });
    store.close();
  });
});

describe("the accent that follows the avatar", () => {
  test("an older host turns it on once, and keeps a later choice to turn it off", () => {
    const path = join(mkdtempSync(join(tmpdir(), "skishes-accent-")), "skishes.db");
    const before = new Store(path);
    before.updatePreferences({ theme: "dark", avatarAccent: false });
    before.db.query("INSERT INTO preferences (person_id, data, updated_at) VALUES ('broken', '{not json', 1)").run();
    before.db.run("PRAGMA user_version = 49");
    before.close();

    const updated = new Store(path);
    expect(updated.getPreferences()).toMatchObject({ theme: "dark", avatarAccent: true });
    expect(updated.getPreferences("broken").avatarAccent).toBe(true);
    updated.updatePreferences({ avatarAccent: false });
    updated.close();

    const reopened = new Store(path);
    expect(reopened.getPreferences().avatarAccent).toBe(false);
    reopened.close();
  });
});

describe("agent voices over HTTP", () => {
  test("gives each agent its own voice, and falls back to Alba", async () => {
    const { client, paths } = start();
    const made = await client.createAgent({ name: "Speaker", harness: "fake", model: null, effort: null, fast: false, instructions: "", voice: "george" });
    expect(made.voice).toBe("george");
    const plain = await client.createAgent({ name: "Plain", harness: "fake", model: null, effort: null, fast: false, instructions: "" });
    expect(plain.voice).toBe("alba");

    expect((await client.updateAgent(plain.id, { voice: "vera" })).voice).toBe("vera");
    const voiceOf = async (id: string) => (await client.listAgents()).find((agent) => agent.id === id)?.voice;
    expect(await voiceOf(made.id)).toBe("george");
    await expect(client.updateAgent(plain.id, { voice: "nobody" as never })).rejects.toMatchObject({ status: 400 });

    // A voice that this Skishes does not offer, such as one written by hand, leaves the agent working.
    const settingsPath = join(paths.people, "default", "agents", plain.id, "agent.json");
    const settings = JSON.parse(readFileSync(settingsPath, "utf8")) as Record<string, unknown>;
    expect(settings.voice).toBe("vera");
    writeFileSync(settingsPath, JSON.stringify({ ...settings, voice: "retired" }));
    expect(await voiceOf(plain.id)).toBe("alba");
  });
});

describe("agent avatars over HTTP", () => {
  test("creates agents with bots, edits them, and serves an uploaded picture", async () => {
    const { client, url } = start();
    const made = await client.createAgent({ name: "Paper", harness: "fake", model: null, effort: null, fast: false, instructions: "" });
    expect(made.avatar.kind).toBe("bot");

    const letters = await client.updateAgent(made.id, { avatar: { kind: "letters", text: "PP", color: "#123abc" } });
    expect(letters.avatar).toEqual({ kind: "letters", text: "PP", color: "#123abc" });
    await expect(client.updateAgent(made.id, { avatar: { kind: "bot", shape: "star", color: "ink" } as never })).rejects.toThrow(
      "That avatar is not valid.",
    );

    const little = await client.updateAgent(made.id, { avatar: { kind: "little", color: "mint", shape: "squircle", face: "cheeks" } as never });
    expect(little.avatar).toEqual({ kind: "little", color: "mint", face: "cheeks" });
    await expect(client.updateAgent(made.id, { avatar: { kind: "little", color: "mint", face: "frown" } as never })).rejects.toThrow(
      "That avatar is not valid.",
    );

    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const pictured = await client.uploadAgentAvatar(made.id, new Blob([png], { type: "image/png" }));
    expect(pictured.avatar.kind).toBe("image");
    if (pictured.avatar.kind !== "image") throw new Error("expected a picture");
    const res = await fetch(url + client.agentAvatarPath(made.id, pictured.avatar.version));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    // The browser may keep the picture, but only for the session that loaded it.
    expect(res.headers.get("vary")).toBe("Cookie");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(png);

    const back = await client.updateAgent(made.id, { avatar: { kind: "bot", shape: "coin", color: "lagoon" } });
    expect(back.avatar).toEqual({ kind: "bot", shape: "coin", color: "lagoon" });
    expect((await fetch(`${url}/api/agents/${made.id}/avatar`)).status).toBe(404);
  });
});

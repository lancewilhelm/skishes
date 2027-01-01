import { describe, expect, setSystemTime, test } from "bun:test";
import { seedDefaultAgent, testHosts } from "./fixtures/test-app.ts";
import { handoffInput } from "../src/chat.ts";
import { FakeHarness } from "../src/harness/fake.ts";
import type { TurnOutcome, TurnRequest } from "../src/harness/types.ts";
import { browserClient } from "./fixtures/browser-client.ts";
import { TEST_SCRIPT_RUNNER } from "./fixtures/script-runner.ts";
import { callTool, type ToolReply } from "./fixtures/skishes-tools.ts";

const hosts = testHosts();

type CallTool = (name: string, args: Record<string, unknown>) => Promise<ToolReply>;

/** A fake model whose answer each test chooses, and which can call Skishes tools during its turn. */
class ModelHarness extends FakeHarness {
  answer: (request: TurnRequest) => string | Error = (request) => `Answered: ${request.input.slice(-40)}`;
  onTurn: ((callTool: CallTool) => Promise<void>) | null = null;
  /** How full the model's context is after each turn, or undefined to report nothing. */
  contextTokens: number | undefined = undefined;

  override async runTurn(request: TurnRequest): Promise<TurnOutcome> {
    this.requests.push(request);
    if (!request.sessionId) request.emit({ type: "session", sessionId: `${this.id}-${crypto.randomUUID()}` });
    if (this.onTurn) {
      await this.onTurn((name, args) => callTool(request, name, args));
    }
    const answer = this.answer(request);
    if (answer instanceof Error) return { status: "failed", error: answer.message };
    request.emit({ type: "text", text: answer });
    const contextTokens = this.contextTokens;
    return { status: "completed", ...(contextTokens === undefined ? {} : { report: { usage: { contextTokens } } }) };
  }
}

function start(id = "fake") {
  const model = new ModelHarness({ id });
  const other = new ModelHarness({ id: "other" });
  return { model, other, ...hosts.start({ harnessOverride: id, harnesses: [model, other], scriptRunner: TEST_SCRIPT_RUNNER }) };
}

const schedule = { type: "interval", everyMinutes: 15 } as const;

/** Runs a scheduled task now and waits until the run has finished. */
async function runTask(ctx: ReturnType<typeof start>, taskId: string) {
  await ctx.client.runScheduledTask(taskId);
  await ctx.app.scheduler.idle();
}

describe("the feed", () => {
  test("each person has one feed per agent, even when it is asked for at once", async () => {
    const { client, url, app } = start();
    const feeds = await Promise.all([client.getFeed("default"), client.getFeed("default"), client.getFeed("default")]);
    const feed = feeds[0]!.thread;
    expect(new Set(feeds.map((detail) => detail.thread.id)).size).toBe(1);
    expect(feed).toMatchObject({ title: "Feed", source: "feed", agentId: "default", harness: "fake", settledAt: null });
    expect(feeds[0]!.messages).toEqual([]);
    expect(await client.getThread(feed.id)).toEqual(feeds[0]!);
    expect((await client.listThreads()).filter((thread) => thread.source === "feed")).toEqual([feed]);

    const other = await client.createAgent({ name: "Other", harness: "fake", model: null, effort: null, fast: false, instructions: "" });
    expect((await client.getFeed(other.id)).thread.id).not.toBe(feed.id);
    await expect(client.getFeed("missing")).rejects.toMatchObject({ status: 404 });

    const owner = browserClient(url).client;
    await owner.updateAccount({ newPassword: "owner-password" });
    const { person } = await owner.createPerson({ name: "Member", username: "member", password: "member-password" });
    seedDefaultAgent(app, person.id);
    const member = browserClient(url).client;
    await member.login({ username: "member", password: "member-password" });
    const memberFeed = (await member.getFeed("default")).thread;
    expect(memberFeed.id).not.toBe(feed.id);
    expect((await member.getFeed("default")).thread.id).toBe(memberFeed.id);
    await expect(member.getThread(feed.id)).rejects.toMatchObject({ status: 404 });

    await owner.deletePerson(person.id);
    expect(app.store.listThreadsForPerson(person.id)).toEqual([]);
  });

  test("the feed cannot be renamed, settled, or deleted, but its model can change", async () => {
    const { client } = start();
    const { thread: feed } = await client.getFeed("default");
    await expect(client.updateThread(feed.id, { title: "Mine" })).rejects.toMatchObject({
      status: 400,
      message: "The feed cannot be renamed.",
    });
    await expect(client.updateThread(feed.id, { settled: true })).rejects.toMatchObject({
      status: 400,
      message: "The feed cannot be settled.",
    });
    await expect(client.deleteThread(feed.id)).rejects.toMatchObject({
      status: 400,
      message: "The feed cannot be deleted.",
    });
    expect(await client.updateThread(feed.id, { model: "fake-large" })).toMatchObject({ model: "fake-large", title: "Feed" });

    const other = await client.createAgent({ name: "Other", harness: "fake", model: null, effort: null, fast: false, instructions: "" });
    const { thread: otherFeed } = await client.getFeed(other.id);
    await client.deleteAgent(other.id);
    await expect(client.getThread(otherFeed.id)).rejects.toMatchObject({ status: 404 });
  });

  test("the feed follows its agent's model settings, after the current answer when one runs", async () => {
    const { client, app, model } = start();
    const { thread: feed } = await client.getFeed("default");
    await client.updateAgent("default", { model: "fake-large", effort: "high", fast: true });
    expect((await client.getFeed("default")).thread).toMatchObject({ model: "fake-large", effort: "high", fast: true });

    let release!: () => void;
    model.onTurn = () => new Promise((resolve) => (release = resolve));
    await client.sendMessage(feed.id, "Take your time");
    await client.updateAgent("default", { model: null, effort: null, fast: false });
    expect((await client.getFeed("default")).thread).toMatchObject({ model: "fake-large", status: "running" });
    release();
    await app.chat.idle();
    expect((await client.getFeed("default")).thread).toMatchObject({ model: null, effort: null, fast: false });
  });

  test("clearing empties the feed, deletes its attachments and sessions, and keeps its model", async () => {
    const ctx = start();
    const { client, app, model, url } = ctx;
    await client.clearFeed("default");
    expect(await client.listThreads()).toEqual([]);
    await expect(client.clearFeed("missing")).rejects.toMatchObject({ status: 404 });

    const task = await client.createScheduledTask("default", { name: "House check", prompt: "Check the house.", schedule });
    await runTask(ctx, task.id);
    const run = (await client.listThreads()).find((thread) => thread.source === "schedule")!;
    const { thread: feed } = await client.getFeed("default");
    await client.updateThread(feed.id, { model: "fake-large" });
    const file = await client.uploadAttachment(feed.id, new Blob(["feed attachment"]), "feed.txt");
    await client.sendMessage(feed.id, "Feed history to remove", [file.id]);
    await app.chat.idle();
    await client.compactThread(feed.id);
    await client.sendMessage(feed.id, "Feed history after the summary");
    await app.chat.idle();
    const sessions = app.store.listSessions(feed.id);
    expect(sessions).toHaveLength(2);
    expect((await fetch(url + file.url)).status).toBe(200);

    await client.clearFeed("default");
    await client.clearFeed("default");
    expect(await client.getFeed("default")).toMatchObject({
      thread: { id: feed.id, model: "fake-large", lastMessage: null },
      messages: [],
    });
    expect(app.store.listSessions(feed.id)).toEqual([]);
    expect(model.deleted).toEqual(expect.arrayContaining(sessions.map((session) => session.sessionId)));
    expect((await fetch(url + file.url)).status).toBe(404);
    expect((await client.getThread(run.id)).messages).toHaveLength(2);

    await client.sendMessage(feed.id, "Fresh message");
    await app.chat.idle();
    expect(model.requests.at(-1)).toMatchObject({ sessionId: null, model: "fake-large" });
    expect(model.requests.at(-1)!.input).not.toContain("Feed history");
  });

  test("an active turn blocks clearing, and clearing blocks new turns and summaries", async () => {
    const { client, app, model } = start();
    const { thread: feed } = await client.getFeed("default");
    const turn = gate();
    model.onTurn = () => turn.promise;
    await client.sendMessage(feed.id, "Running turn");
    try {
      await expect(client.clearFeed("default")).rejects.toMatchObject({ status: 409 });
    } finally {
      turn.open();
    }
    await app.chat.idle();

    const deleting = gate();
    const finishDelete = gate();
    model.deleteSession = async () => {
      deleting.open();
      await finishDelete.promise;
    };
    const clear = client.clearFeed("default");
    await Promise.race([deleting.promise, clear]);
    try {
      await expect(client.sendMessage(feed.id, "Racing turn")).rejects.toMatchObject({ status: 409 });
      await expect(client.compactThread(feed.id)).rejects.toMatchObject({ status: 409 });
    } finally {
      finishDelete.open();
      await clear;
    }
    expect((await client.getFeed("default")).messages).toEqual([]);
  });

  test("a thread summary carries the start of its newest message for the sidebar preview", async () => {
    const { client, app, model } = start();
    const { thread: feed } = await client.getFeed("default");
    expect(feed.lastMessage).toBeNull();

    model.answer = () => `Done. ${"x".repeat(400)}`;
    await client.sendMessage(feed.id, "Water the plants");
    await app.chat.idle();
    const summary = (await client.listThreads()).find((thread) => thread.id === feed.id)!;
    expect(summary.lastMessage).toEqual({ role: "assistant", text: `Done. ${"x".repeat(194)}` });
    expect((await client.getFeed("default")).thread.lastMessage).toEqual(summary.lastMessage!);
  });
});

describe("report cards", () => {
  test("a run that reports posts a card that links to the run's thread", async () => {
    const ctx = start();
    ctx.model.answer = () => "The garage door is open.";
    const task = await ctx.client.createScheduledTask("default", { name: "House check", prompt: "Check the house.", schedule });
    await runTask(ctx, task.id);

    const runThread = (await ctx.client.listThreads()).find((thread) => thread.source === "schedule")!;
    const { messages } = await ctx.client.getFeed("default");
    expect(messages).toEqual([
      expect.objectContaining({
        role: "card",
        status: "complete",
        text: "The garage door is open.",
        card: { kind: "report", threadId: runThread.id, taskId: task.id, outcome: "reported" },
      }),
    ]);
    // The run's thread stays a scheduled thread with the run's messages.
    expect((await ctx.client.getThread(runThread.id)).messages.map((message) => message.role)).toEqual(["user", "assistant"]);
  });

  test("a run that fails for good posts a failure card", async () => {
    const ctx = start();
    ctx.model.answer = () => new Error("The model is unavailable.");
    const task = await ctx.client.createScheduledTask("default", { name: "House check", prompt: "Check the house.", schedule });
    await runTask(ctx, task.id);

    const { messages } = await ctx.client.getFeed("default");
    expect(messages).toEqual([
      expect.objectContaining({
        role: "card",
        text: "The model is unavailable.",
        card: expect.objectContaining({ kind: "report", taskId: task.id, outcome: "failed" }),
      }),
    ]);
  });

  test("a quiet run posts nothing", async () => {
    const ctx = start();
    ctx.model.answer = () => "SKISHES_NO_REPORT";
    const task = await ctx.client.createScheduledTask("default", {
      name: "Mail check", prompt: "Check the mail.", reporting: "when-needed", schedule,
    });
    await runTask(ctx, task.id);
    expect(ctx.model.requests).toHaveLength(1);
    expect((await ctx.client.getFeed("default")).messages).toEqual([]);
  });

  test("a summary that will retry posts nothing until its last attempt fails", async () => {
    const ctx = start();
    ctx.model.answer = () => new Error("The model is unavailable.");
    const runAt = Date.now() + 60_000;
    await ctx.client.createScheduledTask("default", {
      name: "Mail tracker", script: "echo 'New mail: Your flight tomorrow'", prompt: "Summarize the new mail.",
      schedule: { type: "once", runAt },
    });

    await ctx.app.scheduler.tick(runAt + 1000);
    await ctx.app.scheduler.idle();
    expect(ctx.model.requests).toHaveLength(1);
    expect((await ctx.client.getFeed("default")).messages).toEqual([]);

    for (let hour = 1; hour < 4; hour += 1) {
      await ctx.app.scheduler.tick(runAt + 1000 + hour * 60 * 60_000);
      await ctx.app.scheduler.idle();
    }
    expect(ctx.model.requests).toHaveLength(4);
    const { messages } = await ctx.client.getFeed("default");
    expect(messages).toEqual([expect.objectContaining({ role: "card", card: expect.objectContaining({ outcome: "failed" }) })]);
    expect(messages[0]!.text).toContain("Skishes stopped trying after 4 attempts.");
  });
});

describe("feed turns", () => {
  test("a feed turn hears about new cards and open threads, and the next turn does not repeat the cards", async () => {
    const ctx = start();
    const { client, model, app } = ctx;
    model.answer = (request) => (request.input.includes("Check the house.") ? "The garage door is open." : "Noted.");
    const task = await client.createScheduledTask("default", { name: "House check", prompt: "Check the house.", schedule });
    await runTask(ctx, task.id);
    const runThread = (await client.listThreads()).find((thread) => thread.source === "schedule")!;
    await client.updateThread(runThread.id, { title: "Garage report" });

    const open = await client.createThread();
    await client.sendMessage(open.id, "Plan the vegetable garden");
    const settled = await client.createThread();
    await client.sendMessage(settled.id, "Book the dentist");
    await app.chat.idle();
    await client.updateThread(settled.id, { settled: true });

    const { thread: feed } = await client.getFeed("default");
    await client.sendMessage(feed.id, "What happened today?");
    await app.chat.idle();
    const first = model.requests.at(-1)!;
    expect(first.sessionId).toBeNull();
    expect(first.input).toContain(`Scheduled report: "Garage report" (thread ${runThread.id})`);
    expect(first.input).toContain("The garage door is open.");
    expect(first.input).toContain(`"Plan the vegetable garden" (thread ${open.id}), started in Skishes`);
    expect(first.input).not.toContain("Book the dentist");
    expect(first.input).not.toContain(`(thread ${runThread.id}), started in`);
    expect(first.input).toContain("Use read_thread to read a thread's messages");
    expect(first.input.endsWith("What happened today?")).toBe(true);

    const detail = await client.getThread(feed.id);
    expect(detail.thread.title).toBe("Feed");
    expect(detail.messages.map((message) => [message.role, message.text])).toEqual([
      ["card", "The garage door is open."],
      ["user", "What happened today?"],
      ["assistant", "Noted."],
    ]);

    await client.sendMessage(feed.id, "Anything else?");
    await app.chat.idle();
    const second = model.requests.at(-1)!;
    expect(second.sessionId).not.toBeNull();
    expect(second.input).not.toContain("The garage door is open.");
    expect(second.input).not.toContain("<updates>");
    expect(second.input).toContain("Plan the vegetable garden");
  });

  test("a feed that moves to another harness gets its history with cards as updates and the new cards once", async () => {
    const ctx = start();
    const { client, model, other, app } = ctx;
    let report = "First report.";
    model.answer = (request) => (request.input.includes("Check the house.") ? report : "Noted.");
    const task = await client.createScheduledTask("default", { name: "House check", prompt: "Check the house.", schedule });
    await runTask(ctx, task.id);
    const { thread: feed } = await client.getFeed("default");
    await client.sendMessage(feed.id, "Thanks");
    await app.chat.idle();

    report = "Second report.";
    await runTask(ctx, task.id);
    await client.updateThread(feed.id, { harness: "other" });
    await client.sendMessage(feed.id, "And now?");
    await app.chat.idle();

    const handoff = other.requests.at(-1)!;
    expect(handoff.sessionId).toBeNull();
    expect(handoff.input).toContain("<skishes-update>\nFirst report.\n</skishes-update>");
    expect(handoff.input).toContain("<person>\nThanks\n</person>");
    expect(handoff.input.split("Second report.")).toHaveLength(2);
    expect(handoff.input.indexOf("Second report.")).toBeGreaterThan(handoff.input.indexOf("</conversation>"));
    expect(handoff.input.endsWith("And now?")).toBe(true);
  });
});

describe("read_thread", () => {
  test("pages through one of the agent's threads with the person", async () => {
    const { app, client, model } = start();
    const thread = await client.createThread();
    for (let i = 1; i <= 24; i += 1) {
      app.store.addMessage({ threadId: thread.id, role: i % 2 ? "user" : "assistant", text: `Message ${i}`, status: "complete" });
    }
    app.store.addMessage({ threadId: thread.id, role: "assistant", text: "x".repeat(5000), status: "complete" });

    const pages: ToolReply[] = [];
    model.onTurn = async (call) => {
      pages.push(await call("read_thread", { threadId: thread.id, limit: 10 }));
      pages.push(await call("read_thread", { threadId: thread.id, limit: 10, cursor: pages[0]!.data.cursor }));
      pages.push(await call("read_thread", { threadId: thread.id, limit: 10, cursor: pages[1]!.data.cursor }));
      pages.push(await call("read_thread", { threadId: thread.id, limit: 51 }));
    };
    const reader = await client.createThread();
    await client.sendMessage(reader.id, "Read it");
    await app.chat.idle();

    const [newest, middle, oldest, tooMany] = pages;
    expect(newest!.data.thread).toMatchObject({ id: thread.id, title: "New chat", source: "chat", settled: false });
    expect(newest!.data.messages.map((m: { text: string }) => m.text.slice(0, 10))).toEqual([
      ...Array.from({ length: 9 }, (_, i) => `Message ${16 + i}`),
      "xxxxxxxxxx",
    ]);
    expect(newest!.data.messages.at(-1)).toMatchObject({ role: "assistant", truncated: true });
    expect(newest!.data.messages.at(-1).text).toHaveLength(4001);
    expect(newest!.data).toMatchObject({ hasEarlier: true, cursor: newest!.data.messages[0].id });
    expect(middle!.data.messages.map((m: { text: string }) => m.text)).toEqual(
      Array.from({ length: 10 }, (_, i) => `Message ${6 + i}`),
    );
    expect(oldest!.data.messages.map((m: { text: string }) => m.text)).toEqual(
      Array.from({ length: 5 }, (_, i) => `Message ${1 + i}`),
    );
    expect(oldest!.data).toMatchObject({ hasEarlier: false, cursor: null });
    expect(tooMany!.isError).toBe(true);
  });

  test("sees only the calling person's threads with the calling agent, and no unpublished reports", async () => {
    const ctx = start();
    const { app, client, model } = ctx;
    model.answer = (request) => (request.input.includes("Check the house.") ? "The garage door is open." : "Done.");
    const task = await client.createScheduledTask("default", { name: "House check", prompt: "Check the house.", schedule });
    await runTask(ctx, task.id);
    const { thread: feed } = await client.getFeed("default");

    const agent = await client.createAgent({ name: "Other", harness: "fake", model: null, effort: null, fast: false, instructions: "" });
    const otherAgent = await client.createThread({ agentId: agent.id });
    const fields = { agentId: "default", harness: "fake", model: null, effort: null, fast: false };
    const otherPerson = app.store.createThread({ ...fields, personId: "member", title: "Member's thread" });
    const draft = app.store.createThread({ ...fields, title: "Draft", source: "schedule", reportDraft: true });

    const replies: Record<string, ToolReply> = {};
    model.onTurn = async (call) => {
      replies.feed = await call("read_thread", { threadId: feed.id });
      for (const [name, id] of Object.entries({ otherAgent: otherAgent.id, otherPerson: otherPerson.id, draft: draft.id, missing: "nope" })) {
        replies[name] = await call("read_thread", { threadId: id });
      }
    };
    const reader = await client.createThread({ agentId: "default" });
    await client.sendMessage(reader.id, "Read them");
    await app.chat.idle();

    expect(replies.feed!.data.thread).toMatchObject({ id: feed.id, source: "feed", title: "Feed" });
    expect(replies.feed!.data.messages).toEqual([
      expect.objectContaining({ role: "card", card: "report", text: "The garage door is open." }),
    ]);
    for (const name of ["otherAgent", "otherPerson", "draft", "missing"]) {
      expect(replies[name]).toMatchObject({ isError: true, text: "That thread does not exist for this agent." });
    }
  });
});

/** A promise that the test settles when it chooses. */
function gate<T = void>() {
  let open!: (value: T) => void;
  const promise = new Promise<T>((resolve) => (open = resolve));
  return { promise, open };
}

/** Starts the feed's session with one short turn, since only a resumed session can compact. */
async function warmUp(ctx: ReturnType<typeof start>, feedId: string, text = "Hello") {
  const saved = ctx.model.contextTokens;
  ctx.model.contextTokens = 100;
  await ctx.client.sendMessage(feedId, text);
  await ctx.app.chat.idle();
  ctx.model.contextTokens = saved;
}

describe("compaction", () => {
  test("a feed turn past the budget writes a summary, and the next turn starts fresh from it", async () => {
    const { app, client, model } = start();
    expect(await client.getCompactionSettings()).toEqual({ enabled: true, percent: 60, fallbackTokens: 100_000 });
    await client.updateCompactionSettings({ fallbackTokens: 4_000 });
    const { thread: feed } = await client.getFeed("default");
    // A new session's first turn never compacts, even past the budget.
    model.contextTokens = 5_000;
    await client.sendMessage(feed.id, `An old note: ${"x".repeat(5_000)}`);
    await app.chat.idle();
    expect(model.completions).toEqual([]);

    // The next turn resumes the session, so it compacts.
    model.contextTokens = 5_000;
    await client.sendMessage(feed.id, "Plan the vegetable garden");
    await app.chat.idle();

    const detail = await client.getFeed("default");
    expect(detail.messages.map((message) => message.role)).toEqual(["user", "assistant", "user", "assistant", "card"]);
    const card = detail.messages.at(-1)!;
    expect(card.card).toEqual({ kind: "summary" });
    expect(card.text).toStartWith("**Fake summary**");
    expect(model.completions).toHaveLength(1);
    expect(model.completions[0]!.instructions).toStartWith("You summarize a long conversation");
    expect(model.completions[0]!.input).toContain("Plan the vegetable garden");
    expect(model.completions[0]!.input).not.toContain("<earlier-summary>");
    // The old session is gone, and the next turn renders the memory block again.
    expect(model.deleted).toHaveLength(1);
    expect(app.store.getThread(feed.id)).toMatchObject({ sessionId: null, memorySnapshot: null });
    // The sidebar still previews the conversation, not the summary.
    expect(detail.thread.lastMessage?.role).toBe("assistant");

    model.contextTokens = 50_000;
    await client.sendMessage(feed.id, "What should I plant first?");
    await app.chat.idle();
    const next = model.requests.at(-1)!;
    expect(next.sessionId).toBeNull();
    expect(next.input).toStartWith("[Skishes: this conversation continues in a new session. Here is Skishes' summary");
    expect(next.input).toContain(`<summary>\n${card.text}\n</summary>`);
    expect(next.input).toContain("Plan the vegetable garden");
    // The recent messages fit in a quarter of the 4,000-token budget, so the long old note is left out.
    expect(next.input).not.toContain("An old note");
    // The summary card is not repeated as a feed update or as an earlier message.
    expect(next.input).not.toContain("<skishes-update>");
    expect(next.input).not.toContain("<updates>");
    expect(model.completions).toHaveLength(1);
  });

  test("Skishes leaves the feed alone while it is under budget or compaction is off, and never compacts a thread", async () => {
    const { app, client, model } = start();
    await client.updateCompactionSettings({ fallbackTokens: 4_000 });
    const { thread: feed } = await client.getFeed("default");

    model.contextTokens = 3_999;
    await client.sendMessage(feed.id, "First");
    await app.chat.idle();
    await client.updateCompactionSettings({ enabled: false });
    model.contextTokens = 50_000;
    await client.sendMessage(feed.id, "Second");
    await app.chat.idle();
    await client.updateCompactionSettings({ enabled: true });
    const thread = await client.createThread({ agentId: "default" });
    await client.sendMessage(thread.id, "A side question");
    await app.chat.idle();

    expect(model.completions).toEqual([]);
    expect((await client.getFeed("default")).messages.some((message) => message.role === "card")).toBe(false);
    expect(model.deleted).toEqual([]);
  });

  test("the budget is a share of the model's context window when the harness reports one", async () => {
    const ctx = start();
    const { app, client, model } = ctx;
    await client.updateCompactionSettings({ percent: 50 });
    const { thread: feed } = await client.getFeed("default");
    await warmUp(ctx, feed.id);
    const runTurn = model.runTurn.bind(model);
    model.runTurn = async (request) => {
      const outcome = await runTurn(request);
      return { ...outcome, report: { usage: { contextTokens: 5_000, contextWindow: 10_000 } } };
    };
    await client.sendMessage(feed.id, "Half full");
    await app.chat.idle();
    expect(model.completions).toHaveLength(1);
  });

  test("an agent's own context window goes with its model on an endpoint, and sizes the summary requests", async () => {
    const { app, client, model } = start("local");
    expect((await client.updateAgent("default", { contextWindow: 8_000 })).contextWindow).toBe(8_000);
    const { thread: feed } = await client.getFeed("default");
    for (let i = 0; i < 3; i++) {
      await client.sendMessage(feed.id, `Note ${i}: ${"n".repeat(12_000)}`);
      await app.chat.idle();
    }
    expect(model.requests.at(-1)!.contextWindow).toBe(8_000);
    await client.compactThread(feed.id);
    // Half of 8,000 tokens is 16,000 characters, so each note needs a request of its own.
    expect(model.completions).toHaveLength(3);

    // A thread that uses another model has that model's own window.
    const thread = await client.createThread({ agentId: "default", model: "fake-large" });
    await client.sendMessage(thread.id, "Hello");
    await app.chat.idle();
    expect(model.requests.at(-1)!.contextWindow).toBeUndefined();

    // Other providers know their own windows, so a number that was set earlier does nothing.
    const cloud = start();
    await cloud.client.updateAgent("default", { contextWindow: 8_000 });
    await cloud.client.sendMessage((await cloud.client.getFeed("default")).thread.id, "Hello");
    await cloud.app.chat.idle();
    expect(cloud.model.requests.at(-1)!.contextWindow).toBeUndefined();

    await expect(client.updateAgent("default", { contextWindow: 999 })).rejects.toMatchObject({ status: 400 });
    expect((await client.updateAgent("default", { contextWindow: null })).contextWindow).toBeNull();
    await client.sendMessage(feed.id, "Hello");
    await app.chat.idle();
    expect(model.requests.at(-1)!.contextWindow).toBeUndefined();
  });

  test.each([
    ["fails", () => new Error("The model is unavailable.")],
    ["is empty", () => " "],
  ])("a summary that %s posts no card and keeps the session, and a later turn tries again", async (_, completion) => {
    const ctx = start();
    const { app, client, model } = ctx;
    await client.updateCompactionSettings({ fallbackTokens: 4_000 });
    const { thread: feed } = await client.getFeed("default");
    await warmUp(ctx, feed.id);
    const before = app.store.getThread(feed.id)!;
    expect(before.sessionId).not.toBeNull();
    const working = model.completion;
    model.completion = completion;
    model.contextTokens = 5_000;
    await client.sendMessage(feed.id, "Book the dentist");
    await app.chat.idle();

    expect(model.completions).toHaveLength(1);
    expect((await client.getFeed("default")).messages.some((message) => message.role === "card")).toBe(false);
    expect(app.store.getThread(feed.id)).toMatchObject({ sessionId: before.sessionId, memorySnapshot: before.memorySnapshot });
    expect(model.deleted).toEqual([]);

    model.completion = working;
    await client.sendMessage(feed.id, "Did you book it?");
    await app.chat.idle();
    expect(model.requests.at(-1)!.sessionId).toBe(before.sessionId);
    expect((await client.getFeed("default")).messages.at(-1)).toMatchObject({ role: "card", card: { kind: "summary" } });
    expect(model.completions.at(-1)!.input).toContain("Book the dentist");
    expect(app.store.getThread(feed.id)!.sessionId).toBeNull();
    expect(model.deleted).toEqual([before.sessionId!]);
  });

  test("a harness that cannot summarize starts a fresh session from the recent messages", async () => {
    const { app, client, model } = start();
    const { thread: feed } = await client.getFeed("default");
    await client.sendMessage(feed.id, "Book the dentist");
    await app.chat.idle();
    (model as { complete?: unknown }).complete = undefined;
    expect(await client.compactThread(feed.id)).toMatchObject({ role: "card", card: { kind: "summary" }, text: "" });

    await client.sendMessage(feed.id, "Did you book it?");
    await app.chat.idle();
    const next = model.requests.at(-1)!;
    expect(next.sessionId).toBeNull();
    expect(next.input).toStartWith("[Skishes: this conversation continues in a new session. Here are the most recent messages");
    expect(next.input).not.toContain("<summary>");
    expect(next.input).toContain("Book the dentist");
  });

  test("a long stretch is summarized in parts, oldest first, and a failed part changes nothing", async () => {
    const { app, client, model } = start();
    const { thread: feed } = await client.getFeed("default");
    // Three 70,000-character notes do not fit in one 200,000-character summary request.
    for (let i = 0; i < 3; i++) {
      await client.sendMessage(feed.id, `Note ${i}: ${"n".repeat(70_000)}`);
      await app.chat.idle();
    }
    let calls = 0;
    model.completion = (input) => `Summary ${++calls}${input.includes("<earlier-summary>") ? " (merged)" : ""}`;
    const card = await client.compactThread(feed.id);
    expect(model.completions.length).toBeGreaterThan(1);
    expect(model.completions[0]!.input).toContain("Note 0:");
    expect(model.completions[0]!.input).not.toContain("<earlier-summary>");
    expect(model.completions.at(-1)!.input).toContain("Note 2:");
    expect(model.completions.at(-1)!.input).toContain(`<earlier-summary>\nSummary ${calls - 1}`);
    expect(card.text).toBe(`Summary ${calls} (merged)`);

    // When a later part fails, the person gets an error, and the part that finished is not posted.
    for (let i = 3; i < 6; i++) {
      await client.sendMessage(feed.id, `Note ${i}: ${"n".repeat(70_000)}`);
      await app.chat.idle();
    }
    const { sessionId } = app.store.getThread(feed.id)!;
    expect(sessionId).not.toBeNull();
    const deleted = model.deleted.length;
    let parts = 0;
    model.completion = () => (++parts === 1 ? "Only the first part" : new Error("The model is unavailable."));
    await expect(client.compactThread(feed.id)).rejects.toMatchObject({
      status: 502,
      message: "Skishes could not summarize the feed, so it stays as it was. Try again later.",
    });
    expect(parts).toBe(2);
    const cards = (await client.getFeed("default")).messages.filter((message) => message.role === "card");
    expect(cards.map((message) => message.text)).toEqual([card.text]);
    expect(app.store.getThread(feed.id)!.sessionId).toBe(sessionId);
    expect(model.deleted).toHaveLength(deleted);
  });

  test("summarizes a feed on request, and a later summary builds on the earlier one", async () => {
    const { app, client, model } = start();
    const { thread: feed } = await client.getFeed("default");
    await expect(client.compactThread(feed.id)).rejects.toMatchObject({
      status: 409,
      message: "The feed has no new messages since it last started fresh.",
    });
    const thread = await client.createThread({ agentId: "default" });
    await expect(client.compactThread(thread.id)).rejects.toMatchObject({ status: 400 });

    await client.sendMessage(feed.id, "Remember the plumber on Tuesday");
    await app.chat.idle();
    const first = await client.compactThread(feed.id);
    expect(first).toMatchObject({ role: "card", card: { kind: "summary" } });
    expect(app.store.getThread(feed.id)!.sessionId).toBeNull();
    await expect(client.compactThread(feed.id)).rejects.toMatchObject({ status: 409 });

    model.completion = (input) => `Second summary of ${input.length} characters.`;
    await client.sendMessage(feed.id, "Also the electrician on Friday");
    await app.chat.idle();
    await client.compactThread(feed.id);
    const second = model.completions[1]!.input;
    expect(second).toContain(`<earlier-summary>\n${first.text}\n</earlier-summary>`);
    expect(second).toContain("Also the electrician on Friday");
    expect(second).not.toContain("Remember the plumber on Tuesday");
    expect(second).toEndWith("Write the updated summary.");
  });

  test("a summary that finishes during a turn takes effect after that turn", async () => {
    const ctx = start();
    const { app, client, model } = ctx;
    await client.updateCompactionSettings({ fallbackTokens: 4_000 });
    const { thread: feed } = await client.getFeed("default");
    await warmUp(ctx, feed.id);
    const summary = gate<string>();
    model.complete = async () => summary.promise;

    model.contextTokens = 5_000;
    await client.sendMessage(feed.id, "First message");
    await app.chat.waitForThread(feed.id);

    // The summary is still being written when the next message arrives, so that turn keeps the old session.
    const turn = gate();
    model.onTurn = () => turn.promise;
    model.contextTokens = 100;
    await client.sendMessage(feed.id, "Second message");
    const session = app.store.getThread(feed.id)!.sessionId;
    expect(session).not.toBeNull();
    expect(model.requests.at(-1)!.sessionId).toBe(session);

    summary.open("Late summary.");
    await Bun.sleep(20);
    expect((await client.getFeed("default")).messages.at(-1)).toMatchObject({ card: { kind: "summary" }, text: "Late summary." });
    expect(app.store.getThread(feed.id)!.sessionId).toBe(session);

    turn.open();
    await app.chat.idle();
    expect(app.store.getThread(feed.id)!.sessionId).toBeNull();
    expect(model.deleted).toContain(session!);
    model.onTurn = null;
    await client.sendMessage(feed.id, "Third message");
    await app.chat.idle();
    expect(model.requests.at(-1)!.input).toContain("<summary>\nLate summary.\n</summary>");
  });

  test("a new session after a compaction gets the summary and as many recent messages as fit", () => {
    const newestFirst = [
      { role: "assistant" as const, text: "a".repeat(500) },
      { role: "user" as const, text: "Older question" },
    ];
    const roomy = handoffInput(newestFirst, "Next?", { summary: "The summary.", length: 1_000 });
    expect(roomy).toContain("<summary>\nThe summary.\n</summary>");
    expect(roomy).toContain("<person>\nOlder question\n</person>");
    expect(roomy).toEndWith("[The person's new message follows.]\n\nNext?");

    // The newest message always comes along, cut to fit, even when it alone is too long.
    const tight = handoffInput(newestFirst, "Next?", { summary: "", length: 200 });
    expect(tight).toStartWith("[Skishes: this conversation continues in a new session. Here are the most recent messages");
    expect(tight).not.toContain("<summary>");
    expect(tight).not.toContain("Older question");
    expect(tight).toContain(`<assistant>\n${"a".repeat(160)}… [cut]\n</assistant>`);
  });

  test("only the host owner changes the compaction settings, within their limits", async () => {
    const { client, url } = start();
    await expect(client.updateCompactionSettings({ percent: 5 })).rejects.toMatchObject({
      status: 400,
      message: "The percentage must be a whole number from 20 to 90.",
    });
    await expect(client.updateCompactionSettings({ fallbackTokens: 1.5 })).rejects.toMatchObject({ status: 400 });
    await expect(client.updateCompactionSettings({ enabled: "yes" as unknown as boolean })).rejects.toMatchObject({ status: 400 });
    expect(await client.updateCompactionSettings({ percent: 75 })).toEqual({ enabled: true, percent: 75, fallbackTokens: 100_000 });

    const owner = browserClient(url).client;
    await owner.updateAccount({ newPassword: "owner-password" });
    await owner.createPerson({ name: "Member", username: "member", password: "member-password" });
    const member = browserClient(url).client;
    await member.login({ username: "member", password: "member-password" });
    await expect(member.getCompactionSettings()).rejects.toMatchObject({ status: 403 });
    await expect(member.updateCompactionSettings({ enabled: false })).rejects.toMatchObject({ status: 403 });
  });

  test("sends each message's time with the message, so the instructions stay the same across conversations", async () => {
    const { app, model, client } = start();
    try {
      setSystemTime(new Date("2026-06-15T10:00:00Z"));
      const feed = (await client.getFeed("default")).thread;
      await client.sendMessage(feed.id, "Turn one");
      await app.chat.idle();

      setSystemTime(new Date("2026-06-16T12:30:00Z"));
      await client.sendMessage(feed.id, "Turn two");
      await app.chat.idle();

      await client.clearFeed("default");
      setSystemTime(new Date("2026-06-17T14:45:00Z"));
      await client.sendMessage(feed.id, "Fresh feed turn");
      await app.chat.idle();

      const [first, second, fresh] = model.requests;
      expect(first!.sentAt).toContain("June 15, 2026");
      expect(second!.sentAt).toContain("June 16, 2026");
      expect(fresh!.sentAt).toContain("June 17, 2026");
      expect(second!.instructions).toBe(first!.instructions);
      expect(fresh!.instructions).toBe(first!.instructions);
    } finally {
      setSystemTime();
    }
  });

  test("passes previous session contextTokens and feed compaction settings in contextCue, and clears them after compaction or switch", async () => {
    const { app, model, other, client } = start();
    const feed = (await client.getFeed("default")).thread;

    model.contextTokens = 90_000;
    await client.sendMessage(feed.id, "Feed turn one");
    await app.chat.idle();
    expect(model.requests[0]!.contextCue).toEqual({
      compaction: { enabled: true, percent: 60, fallbackTokens: 100_000 },
    });

    model.contextTokens = 95_000;
    await client.sendMessage(feed.id, "Feed turn two");
    await app.chat.idle();
    expect(model.requests[1]!.contextCue).toEqual({
      previousTokens: 90_000,
      compaction: { enabled: true, percent: 60, fallbackTokens: 100_000 },
    });

    await client.compactThread(feed.id);
    await app.chat.idle();
    await client.sendMessage(feed.id, "Feed turn after compaction");
    await app.chat.idle();
    expect(model.requests[2]!.contextCue).toEqual({
      compaction: { enabled: true, percent: 60, fallbackTokens: 100_000 },
    });

    const thread = await client.createThread();
    model.contextTokens = 160_000;
    await client.sendMessage(thread.id, "Thread turn one");
    await app.chat.idle();
    expect(model.requests[3]!.contextCue).toBeUndefined();

    await client.sendMessage(thread.id, "Thread turn two");
    await app.chat.idle();
    expect(model.requests[4]!.contextCue).toEqual({ previousTokens: 160_000 });

    await client.updateThread(thread.id, { harness: "other" });
    await client.sendMessage(thread.id, "Thread after switch");
    await app.chat.idle();
    expect(other.requests[0]!.contextCue).toBeUndefined();

    // Same-millisecond session reset where the new session's first answer reports no usage must not inherit old tokens.
    setSystemTime(new Date("2026-06-15T19:00:00.000Z"));
    try {
      const sameMs = await client.createThread();
      model.contextTokens = 180_000;
      await client.sendMessage(sameMs.id, "Old session turn");
      await app.chat.idle();

      await client.updateThread(sameMs.id, { harness: "other" });
      await client.updateThread(sameMs.id, { harness: "fake" });
      model.contextTokens = undefined;
      await client.sendMessage(sameMs.id, "New session first turn without usage");
      await app.chat.idle();
      expect(model.requests.at(-1)!.contextCue).toBeUndefined();

      await client.sendMessage(sameMs.id, "New session second turn");
      await app.chat.idle();
      expect(model.requests.at(-1)!.contextCue).toBeUndefined();

      const detail = await client.getThread(sameMs.id);
      for (const message of detail.messages) {
        if (message.stats) expect("sessionId" in message.stats).toBe(false);
      }
    } finally {
      setSystemTime();
    }
  });

  test("feed compaction includes condensed tool steps from activities in the summary input", async () => {
    const { app, model, client } = start();
    const feed = (await client.getFeed("default")).thread;

    const origRun = model.runTurn.bind(model);
    model.runTurn = async (request) => {
      request.emit({
        type: "activity",
        activity: { id: "s1", kind: "command", title: "Ran git status", detail: "clean tree", status: "done", startedAt: Date.now() },
      });
      request.emit({
        type: "activity",
        activity: { id: "r1", kind: "reasoning", title: "Thought it through", detail: "private", status: "done", startedAt: Date.now() },
      });
      return origRun(request);
    };

    await client.sendMessage(feed.id, "Check repo status");
    await app.chat.idle();
    await client.compactThread(feed.id);
    await app.chat.idle();

    expect(model.completions).toHaveLength(1);
    expect(model.completions[0]!.input).toContain("<tool-step>Ran git status: clean tree</tool-step>");
    expect(model.completions[0]!.input).not.toContain("Thought it through");
  });
});

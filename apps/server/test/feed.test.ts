import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StafClient } from "@staf/protocol";
import { createApp, type App } from "../src/app.ts";
import { resolvePaths } from "../src/config.ts";
import { FakeHarness } from "../src/harness/fake.ts";
import type { TurnOutcome, TurnRequest } from "../src/harness/types.ts";
import { browserClient } from "./fixtures/browser-client.ts";
import { TEST_SCRIPT_RUNNER } from "./fixtures/script-runner.ts";

const apps: App[] = [];

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.stop()));
});

type ToolReply = { isError: boolean; text: string; data: any };
type CallTool = (name: string, args: Record<string, unknown>) => Promise<ToolReply>;

/** A fake model whose answer each test chooses, and which can call Staf tools during its turn. */
class ModelHarness extends FakeHarness {
  url = "";
  answer: (request: TurnRequest) => string | Error = (request) => `Answered: ${request.input.slice(-40)}`;
  onTurn: ((callTool: CallTool) => Promise<void>) | null = null;

  override async runTurn(request: TurnRequest): Promise<TurnOutcome> {
    this.requests.push(request);
    if (!request.sessionId) request.emit({ type: "session", sessionId: `${this.id}-${crypto.randomUUID()}` });
    if (this.onTurn) {
      const token = request.mcp!.env.STAF_RUN_TOKEN!;
      await this.onTurn((name, args) => callTool(this.url, token, name, args));
    }
    const answer = this.answer(request);
    if (answer instanceof Error) return { status: "failed", error: answer.message };
    request.emit({ type: "text", text: answer });
    return { status: "completed" };
  }
}

async function callTool(url: string, token: string, name: string, args: Record<string, unknown>): Promise<ToolReply> {
  const res = await fetch(`${url}/api/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "x-staf-client": "mcp-bridge" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const reply = (await res.json()) as { result: { isError: boolean; content: Array<{ text: string }> } };
  const text = reply.result.content[0]!.text;
  return { isError: reply.result.isError, text, data: reply.result.isError ? null : JSON.parse(text) };
}

function start() {
  const model = new ModelHarness({ id: "fake" });
  const other = new ModelHarness({ id: "other" });
  const home = mkdtempSync(join(tmpdir(), "staf-feed-"));
  const app = createApp({
    paths: resolvePaths({ STAF_HOME: home }),
    hostname: "127.0.0.1",
    port: 0,
    harnessOverride: "fake",
    harnesses: [model, other],
    scriptRunner: TEST_SCRIPT_RUNNER,
  });
  apps.push(app);
  const url = app.url.href.replace(/\/$/, "");
  model.url = url;
  other.url = url;
  return { app, model, other, url, client: new StafClient(url) };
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
    ctx.model.answer = () => "STAF_NO_REPORT";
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
    expect(messages[0]!.text).toContain("Staf stopped trying after 4 attempts.");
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
    expect(first.input).toContain(`"Plan the vegetable garden" (thread ${open.id}), started in Staf`);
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
    expect(handoff.input).toContain("<staf-update>\nFirst report.\n</staf-update>");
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
    const reader = await client.createThread();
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

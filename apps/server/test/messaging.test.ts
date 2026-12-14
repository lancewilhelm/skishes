import { describe, expect, spyOn, test } from "bun:test";
import { SkishesClient, type ConnectionSummary, type ThreadSummary } from "@skishes/protocol";
import { type App } from "../src/app.ts";
import { seedDefaultAgent, testHosts } from "./fixtures/test-app.ts";
import { TEST_SCRIPT_RUNNER } from "./fixtures/script-runner.ts";
import { FakeHarness } from "../src/harness/fake.ts";
import type { TurnOutcome, TurnRequest } from "../src/harness/types.ts";
import { FakeDiscord } from "./fixtures/fake-discord.ts";
import { FakeSlack } from "./fixtures/fake-slack.ts";

const DISCORD_TOKEN = "discord-bot-token";
const SLACK_BOT_TOKEN = "xoxb-test-bot";
const SLACK_APP_TOKEN = "xapp-test-app";
const PERSON = "111";
const STRANGER = "999";

const { defer, start: startHost } = testHosts();

/** A turn that asks the person to approve one action, then says how it was answered. */
class ApprovingHarness extends FakeHarness {
  app: App | null = null;

  override async runTurn(request: TurnRequest): Promise<TurnOutcome> {
    this.requests.push(request);
    const run = request.skishesTools?.run;
    if (!run) return { status: "failed", error: "The test harness got no Skishes tools." };
    if (!request.sessionId) request.emit({ type: "session", sessionId: `approve-${crypto.randomUUID()}` });
    const decision = await this.app!.requests.requestApproval(run, {
      toolName: "calendar_create_event",
      title: "Add calendar event",
      summary: "Lunch with Sam tomorrow.",
      details: [{ label: "When", value: "Wed 12:00 – 13:00" }],
    });
    request.emit({ type: "text", text: `The request was ${decision.decision}.` });
    return { status: "completed" };
  }
}

/** A turn whose answer is longer than one Discord message. */
class LongHarness extends FakeHarness {
  static readonly TEXT = Array.from({ length: 90 }, (_, i) => `Line ${i + 1} of a long answer that keeps going.`).join("\n");

  override async runTurn(request: TurnRequest): Promise<TurnOutcome> {
    this.requests.push(request);
    request.emit({ type: "session", sessionId: `long-${crypto.randomUUID()}` });
    const now = Date.now();
    request.emit({
      type: "activity",
      activity: { id: "search-1", kind: "search", title: "Searched", status: "done", startedAt: now, completedAt: now },
    });
    request.emit({ type: "text", text: LongHarness.TEXT });
    return { status: "completed" };
  }
}

function start(harness: FakeHarness = new FakeHarness({ delayMs: 30 })) {
  const discord = new FakeDiscord({ token: DISCORD_TOKEN, heartbeatMs: 200 });
  const slack = new FakeSlack({ botToken: SLACK_BOT_TOKEN, appToken: SLACK_APP_TOKEN });
  defer(() => discord.stop());
  defer(() => slack.stop());
  const { app, client } = startHost({
    harnessOverride: "fake",
    harnesses: [harness],
    discordApiBase: discord.apiBase,
    slackApiBase: slack.apiBase,
    messagingEditIntervalMs: 40,
    scriptRunner: TEST_SCRIPT_RUNNER,
  });
  if (harness instanceof ApprovingHarness) harness.app = app;
  return { app, client, discord, slack, harness };
}

async function until<T>(check: () => Promise<T | undefined | null | false> | T | undefined | null | false, timeoutMs = 5000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value !== undefined && value !== null && value !== false) return value;
    if (Date.now() > deadline) throw new Error("Timed out.");
    await Bun.sleep(20);
  }
}

async function connection(client: SkishesClient, agentId = "default", platform?: string): Promise<ConnectionSummary> {
  const list = await client.listConnections(agentId);
  return (platform ? list.find((c) => c.platform === platform) : list[0])!;
}

async function connectDiscord(ctx: ReturnType<typeof start>, agentId = "default") {
  const created = await ctx.client.createConnection(agentId, { platform: "discord", botToken: DISCORD_TOKEN });
  await until(async () => (await connection(ctx.client, agentId)).state === "connected");
  return created;
}

async function linkDiscord(ctx: ReturnType<typeof start>) {
  const created = await connectDiscord(ctx);
  ctx.discord.sendDm(PERSON, created.linkCode!);
  await ctx.discord.waitFor(() => ctx.discord.botMessages().find((m) => m.content.startsWith("Linked.")));
  return created;
}

async function linkSlack(ctx: ReturnType<typeof start>) {
  const created = await ctx.client.createConnection("default", {
    platform: "slack",
    botToken: SLACK_BOT_TOKEN,
    appToken: SLACK_APP_TOKEN,
  });
  await until(async () => (await connection(ctx.client, "default", "slack")).state === "connected");
  ctx.slack.sendDm(PERSON, created.linkCode!);
  await ctx.slack.waitFor(() => ctx.slack.botMessages().find((m) => m.text.startsWith("Linked.")));
  return created;
}

/** The bot's answer to a message: the reply whose final text no longer says it is working. */
function finishedDiscordReply(discord: FakeDiscord, userMessageId: string) {
  return discord.waitFor(() =>
    discord
      .botMessages()
      .find((m) => m.message_reference?.message_id === userMessageId && m.content.includes("-# ")),
  );
}

/** The person's threads, without the agent's feed. */
async function threads(client: SkishesClient): Promise<ThreadSummary[]> {
  return (await client.listThreads()).filter((thread) => thread.source !== "feed");
}

describe("linking a bot to one person", () => {
  test("messages from anyone but the linked person are ignored and logged without their text", async () => {
    const ctx = start();
    const logs: string[] = [];
    const log = spyOn(console, "log").mockImplementation((...args: unknown[]) => void logs.push(args.join(" ")));
    defer(() => log.mockRestore());
    const created = await connectDiscord(ctx);
    expect(created).toMatchObject({ platform: "discord", enabled: true, linkedUserId: null, deliverScheduled: false });
    expect(created.linkCode).toMatch(/^link-/);

    // Before linking, nothing runs, even for the person who will link.
    ctx.discord.sendDm(STRANGER, "secret plans for the heist");
    ctx.discord.sendDm(STRANGER, "link-wrongcode");
    await Bun.sleep(150);
    expect(ctx.harness.requests).toHaveLength(0);
    expect(ctx.discord.botMessages()).toHaveLength(0);

    ctx.discord.sendDm(PERSON, created.linkCode!);
    await ctx.discord.waitFor(() => ctx.discord.botMessages().find((m) => m.content.startsWith("Linked.")));
    expect(await connection(ctx.client)).toMatchObject({ linkedUserId: PERSON, linkCode: null });

    ctx.discord.sendDm(STRANGER, "what is in their calendar?");
    await Bun.sleep(150);
    expect(ctx.harness.requests).toHaveLength(0);
    expect(ctx.discord.botMessages()).toHaveLength(1);
    expect(await threads(ctx.client)).toHaveLength(0);

    const all = logs.join("\n");
    expect(all).toContain(`Ignored a Discord message from user ${STRANGER}`);
    expect(all).not.toContain("heist");
    expect(all).not.toContain("calendar");
  });
});

describe("Discord conversations", () => {
  test("a DM runs a turn, and the answer is posted once and edited as it streams", async () => {
    const ctx = start();
    await linkDiscord(ctx);

    const question = ctx.discord.sendDm(PERSON, "what is the weather like");
    const reply = await finishedDiscordReply(ctx.discord, question.id);

    expect(reply.content).toBe("You said: **what is the weather like**\n\n-# Searched the web · 1 step");
    // One message, edited from a placeholder through partial text to the final answer.
    expect(reply.history[0]).toBe("Working on it…");
    expect(reply.history.length).toBeGreaterThanOrEqual(3);
    expect(reply.history.some((text) => text.startsWith("You said:") && !text.includes("-# "))).toBe(true);
    expect(ctx.discord.botMessages().filter((m) => m.message_reference?.message_id === question.id)).toHaveLength(1);

    const [thread] = await threads(ctx.client);
    expect(thread).toMatchObject({ source: "discord", agentId: "default", title: "what is the weather like" });
    const detail = await ctx.client.getThread(thread!.id);
    expect(detail.messages.map((m) => [m.role, m.text])).toEqual([
      ["user", "what is the weather like"],
      ["assistant", "You said: **what is the weather like**"],
    ]);
  });

  test("plain messages continue the latest thread, /new starts a fresh one, and a reply continues that answer's thread", async () => {
    const ctx = start();
    await linkDiscord(ctx);

    const first = ctx.discord.sendDm(PERSON, "first question");
    const firstReply = await finishedDiscordReply(ctx.discord, first.id);
    const second = ctx.discord.sendDm(PERSON, "follow up");
    await finishedDiscordReply(ctx.discord, second.id);
    expect(await threads(ctx.client)).toHaveLength(1);

    const interaction = ctx.discord.runCommand(PERSON, "new");
    expect(ctx.discord.commands).toEqual([expect.objectContaining({ name: "new" })]);
    await ctx.discord.waitFor(() => ctx.discord.interactionResponses.get(interaction));
    expect(ctx.discord.interactionResponses.get(interaction)).toMatchObject({
      type: 4,
      data: { content: expect.stringContaining("new conversation") },
    });

    const third = ctx.discord.sendDm(PERSON, "a different topic");
    await finishedDiscordReply(ctx.discord, third.id);
    const afterNew = await threads(ctx.client);
    expect(afterNew).toHaveLength(2);
    const older = afterNew.find((t) => t.title === "first question")!;

    const fourth = ctx.discord.sendDm(PERSON, "back to the first", { replyTo: firstReply.id });
    await finishedDiscordReply(ctx.discord, fourth.id);
    expect(await threads(ctx.client)).toHaveLength(2);
    const olderDetail = await ctx.client.getThread(older.id);
    expect(olderDetail.messages.filter((m) => m.role === "user").map((m) => m.text)).toEqual([
      "first question",
      "follow up",
      "back to the first",
    ]);
  });

  test("a new bot thread posts one notice to the feed, and continuing it posts none", async () => {
    const ctx = start();
    await linkDiscord(ctx);
    const first = ctx.discord.sendDm(PERSON, "first question");
    await finishedDiscordReply(ctx.discord, first.id);
    const second = ctx.discord.sendDm(PERSON, "follow up");
    await finishedDiscordReply(ctx.discord, second.id);

    const [thread] = await threads(ctx.client);
    const { messages } = await ctx.client.getFeed("default");
    expect(messages).toEqual([
      expect.objectContaining({
        role: "card",
        text: "New Discord conversation: first question",
        card: { kind: "thread-started", threadId: thread!.id, platform: "discord" },
      }),
    ]);
    expect(ctx.discord.botMessages().some((m) => m.content.includes("New Discord conversation"))).toBe(false);
  });

  test("an image in a DM becomes a Skishes attachment that the agent can read", async () => {
    const ctx = start();
    await linkDiscord(ctx);
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
    const message = ctx.discord.sendDm(PERSON, "what is in this picture", {
      attachment: { name: "photo.png", type: "image/png", bytes },
    });
    await finishedDiscordReply(ctx.discord, message.id);
    const [thread] = await threads(ctx.client);
    const detail = await ctx.client.getThread(thread!.id);
    expect(detail.messages[0]!.attachments).toEqual([
      expect.objectContaining({ name: "photo.png", mimeType: "image/png", sizeBytes: bytes.byteLength }),
    ]);
    expect(ctx.harness.requests[0]!.input).toContain("[Skishes: the person attached this file");
  });

  test("a long answer is split across messages at Discord's length limit", async () => {
    const ctx = start(new LongHarness());
    await linkDiscord(ctx);
    const question = ctx.discord.sendDm(PERSON, "tell me everything");
    await ctx.discord.waitFor(() => ctx.discord.botMessages().some((m) => m.content.includes("-# ")));
    const parts = ctx.discord.botMessages().filter((m) => !m.content.startsWith("Linked."));
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) expect(part.content.length).toBeLessThanOrEqual(2000);
    expect(parts[0]!.message_reference?.message_id).toBe(question.id);
    const joined = parts.map((p) => p.content).join("\n").replace(/\n\n-# .*$/, "");
    expect(joined).toBe(LongHarness.TEXT);
  });
});

describe("Slack conversations", () => {
  test("a top-level DM starts a thread, and replies in that Slack thread continue it", async () => {
    const ctx = start();
    await linkSlack(ctx);

    const top = ctx.slack.sendDm(PERSON, "plan my week");
    const reply = await ctx.slack.waitFor(() =>
      ctx.slack.botMessages().find((m) => m.thread_ts === top.ts && m.text.includes("_Searched the web")),
    );
    expect(reply.text).toBe("You said: **plan my week**\n\n_Searched the web · 1 step_");
    expect(reply.history[0]).toBe("Working on it…");

    const inThread = ctx.slack.sendDm(PERSON, "add the gym on Monday", { threadTs: top.ts });
    await ctx.slack.waitFor(() =>
      ctx.slack.botMessages().find((m) => m.thread_ts === top.ts && m.text.startsWith("You said: **add the gym")),
    );
    expect(inThread.thread_ts).toBe(top.ts);
    const list = await threads(ctx.client);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ source: "slack", title: "plan my week" });

    const another = ctx.slack.sendDm(PERSON, "unrelated question");
    await ctx.slack.waitFor(() => ctx.slack.botMessages().find((m) => m.thread_ts === another.ts && m.text.includes("_Searched")));
    expect(await threads(ctx.client)).toHaveLength(2);
  });
});

describe("approvals in a bot conversation", () => {
  test("pressing Approve in Discord settles the web app's card and the turn continues", async () => {
    const ctx = start(new ApprovingHarness());
    await linkDiscord(ctx);

    const question = ctx.discord.sendDm(PERSON, "add lunch with Sam");
    const card = await ctx.discord.waitFor(() => ctx.discord.botMessages().find((m) => m.components.length > 0));
    expect(card.content).toContain("Approval needed · Add calendar event");
    expect(card.content).toContain("Lunch with Sam tomorrow.");
    expect(card.content).toContain("When: Wed 12:00 – 13:00");

    const [thread] = await threads(ctx.client);
    const pending = (await ctx.client.getThread(thread!.id)).pendingRequests ?? [];
    expect(pending).toEqual([expect.objectContaining({ kind: "approval", status: "pending", title: "Add calendar event" })]);

    const interaction = ctx.discord.pressButton(PERSON, card.id, `skishes:approve:${pending[0]!.id}`);
    await ctx.discord.waitFor(() => ctx.discord.interactionResponses.get(interaction));
    await ctx.discord.waitFor(() => card.content.startsWith("Approved · Add calendar event") && card.components.length === 0);
    await ctx.discord.waitFor(() =>
      ctx.discord.botMessages().find((m) => m.message_reference?.message_id === question.id && m.content === "The request was approved."),
    );
    const after = await ctx.client.getThread(thread!.id);
    expect(after.pendingRequests?.[0]).toMatchObject({ status: "approved" });
  });

  test("rejecting in the web app settles the Slack card, and a stranger's press does nothing", async () => {
    const ctx = start(new ApprovingHarness());
    await linkSlack(ctx);

    const top = ctx.slack.sendDm(PERSON, "add lunch with Sam");
    const card = await ctx.slack.waitFor(() => ctx.slack.botMessages().find((m) => JSON.stringify(m.blocks).includes("skishes_approve")));
    expect(card.thread_ts).toBe(top.ts);
    const [thread] = await threads(ctx.client);
    const [request] = (await ctx.client.getThread(thread!.id)).pendingRequests ?? [];

    ctx.slack.pressButton(STRANGER, card.ts, "skishes_approve", request!.id);
    await Bun.sleep(150);
    expect((await ctx.client.getThread(thread!.id)).pendingRequests?.[0]).toMatchObject({ status: "pending" });

    await ctx.client.rejectPendingRequest(request!.id);
    await ctx.slack.waitFor(() => card.text.startsWith("Rejected · Add calendar event") && !JSON.stringify(card.blocks).includes("skishes_approve"));
    await ctx.slack.waitFor(() =>
      ctx.slack.botMessages().find((m) => m.thread_ts === top.ts && m.text.startsWith("The request was rejected.")),
    );
  });
});

describe("delivery is idempotent", () => {
  test("a redelivered or resumed event never runs a turn twice", async () => {
    const ctx = start();
    await linkDiscord(ctx);
    await linkSlack(ctx);

    const discordMessage = ctx.discord.sendDm(PERSON, "only once please");
    await finishedDiscordReply(ctx.discord, discordMessage.id);
    ctx.discord.redeliver(discordMessage.id);

    const slackMessage = ctx.slack.sendDm(PERSON, "also only once");
    await ctx.slack.waitFor(() => ctx.slack.botMessages().find((m) => m.thread_ts === slackMessage.ts && m.text.includes("_Searched")));
    ctx.slack.redeliver(slackMessage.ts);

    // A message sent while the Gateway socket is down arrives once after the bot resumes.
    ctx.discord.dropSockets();
    const whileDown = ctx.discord.sendDm(PERSON, "sent while offline");
    await finishedDiscordReply(ctx.discord, whileDown.id);
    expect(ctx.discord.resumes).toBe(1);
    ctx.discord.redeliver(whileDown.id);

    await Bun.sleep(200);
    expect(ctx.harness.requests.map((r) => r.input)).toEqual(["only once please", "also only once", "sent while offline"]);
  });
});

describe("scheduled task results", () => {
  test("a bot receives one failure notice and one recovery for a script", async () => {
    const ctx = start();
    const created = await linkDiscord(ctx);
    await ctx.client.updateConnection(created.id, { deliverScheduled: true });
    const task = await ctx.client.createScheduledTask("default", {
      name: "Monitor", script: "exit 3", schedule: { type: "interval", everyMinutes: 10 },
    });
    await ctx.client.runScheduledTask(task.id);
    await ctx.client.runScheduledTask(task.id);
    await ctx.client.updateScheduledTask(task.id, { script: "true" });
    await ctx.client.runScheduledTask(task.id);
    await ctx.discord.waitFor(() => ctx.discord.botMessages().find((m) => m.content.includes("working again")));
    expect(ctx.discord.botMessages().filter((m) => m.content.includes("Monitor failed"))).toHaveLength(1);
  });

  test("go to the bot only after the person turns that on, and a reply continues the run's thread", async () => {
    const ctx = start();
    const created = await linkDiscord(ctx);
    const task = await ctx.client.createScheduledTask("default", {
      name: "Morning brief",
      prompt: "Brief me.",
      schedule: { type: "daily", timeOfDay: "05:30" },
    });

    await ctx.client.runScheduledTask(task.id);
    await until(async () => (await threads(ctx.client)).find((t) => t.source === "schedule" && t.status === "idle"));
    await Bun.sleep(150);
    expect(ctx.discord.botMessages()).toHaveLength(1);

    expect(await ctx.client.updateConnection(created.id, { deliverScheduled: true })).toMatchObject({ deliverScheduled: true });
    await ctx.client.runScheduledTask(task.id);
    const delivered = await ctx.discord.waitFor(() => ctx.discord.botMessages().find((m) => m.content.includes("Morning brief")));
    expect(delivered.channel_id).toBe(ctx.discord.dmChannelFor(PERSON));
    expect(delivered.content).toContain("You said: **Brief me.**");

    const reply = ctx.discord.sendDm(PERSON, "tell me more", { replyTo: delivered.id });
    await finishedDiscordReply(ctx.discord, reply.id);
    const all = await threads(ctx.client);
    expect(all.filter((t) => t.source === "discord")).toHaveLength(0);
    const details = await Promise.all(all.map((t) => ctx.client.getThread(t.id)));
    const continued = details.filter((d) => d.messages.some((m) => m.role === "user" && m.text === "tell me more"));
    expect(continued).toHaveLength(1);
    expect(continued[0]!.thread.source).toBe("schedule");
  });

  test("an early reply to a scheduled result takes precedence over the latest Discord chat", async () => {
    const ctx = start();
    const created = await linkDiscord(ctx);
    const earlier = ctx.discord.sendDm(PERSON, "another conversation");
    await finishedDiscordReply(ctx.discord, earlier.id);
    await ctx.client.updateConnection(created.id, { deliverScheduled: true });
    const task = await ctx.client.createScheduledTask("default", {
      name: "Morning brief",
      prompt: "Brief me.",
      schedule: { type: "daily", timeOfDay: "05:30" },
    });

    // Discord can show a post and forward a reply before it returns the post's ID.
    const receipt = Promise.withResolvers<void>();
    ctx.discord.postReceipt = receipt.promise;
    defer(() => receipt.resolve());
    await ctx.client.runScheduledTask(task.id);
    const delivered = await ctx.discord.waitFor(() => ctx.discord.botMessages().find((m) => m.content.includes("Morning brief")));
    const events = spyOn(ctx.app.store, "recordConnectionEvent");
    defer(() => events.mockRestore());
    const reply = ctx.discord.sendDm(PERSON, "tell me more", { replyTo: delivered.id });
    await until(() => events.mock.calls.some(([, id]) => id === `message:${reply.id}`));
    receipt.resolve();
    await finishedDiscordReply(ctx.discord, reply.id);

    const all = await threads(ctx.client);
    expect(all).toHaveLength(2);
    const run = all.find((thread) => thread.source === "schedule")!;
    const details = await ctx.client.getThread(run.id);
    expect(details.messages.some((m) => m.role === "user" && m.text === "tell me more")).toBe(true);
  });
});

describe("stopping a bot", () => {
  test("disabling, deleting, or deleting the agent closes the socket and forgets the bot", async () => {
    const ctx = start();
    const created = await connectDiscord(ctx);
    expect(ctx.discord.openSockets).toBe(1);

    await ctx.client.updateConnection(created.id, { enabled: false });
    await ctx.discord.waitFor(() => ctx.discord.openSockets === 0);
    expect(await connection(ctx.client)).toMatchObject({ enabled: false, state: "off" });

    await ctx.client.updateConnection(created.id, { enabled: true });
    await ctx.discord.waitFor(() => ctx.discord.openSockets === 1);
    await ctx.client.deleteConnection(created.id);
    await ctx.discord.waitFor(() => ctx.discord.openSockets === 0);
    expect(await ctx.client.listConnections("default")).toEqual([]);
    expect(ctx.app.secrets.listSummaries().filter((s) => s.key.startsWith("connection."))).toEqual([]);

    const helper = await ctx.client.createAgent({ name: "Helper", harness: "fake", model: null, effort: null, fast: false, instructions: "" });
    await connectDiscord(ctx, helper.id);
    expect(ctx.discord.openSockets).toBe(1);
    await ctx.client.deleteAgent(helper.id);
    await ctx.discord.waitFor(() => ctx.discord.openSockets === 0);
    expect(ctx.app.store.listConnections()).toEqual([]);
  });

  test("deleting a person closes their bots", async () => {
    const ctx = start();
    await ctx.client.updateAccount({ newPassword: "owner-password" });
    const ownerLogin = await ctx.client.login({ username: "owner", password: "owner-password", mode: "cli" });
    ctx.client.setToken(ownerLogin.token!);
    const created = await ctx.client.createPerson({ name: "Sam", username: "sam", password: "sam-password-1" });
    seedDefaultAgent(ctx.app, created.person.id);
    const sam = new SkishesClient(ctx.app.url.href.replace(/\/$/, ""));
    sam.setToken((await sam.login({ username: "sam", password: "sam-password-1", mode: "cli" })).token!);
    await sam.createConnection("default", { platform: "discord", botToken: DISCORD_TOKEN });
    await ctx.discord.waitFor(() => ctx.discord.openSockets === 1);
    expect(await ctx.client.listConnections("default")).toEqual([]);

    await ctx.client.deletePerson(created.person.id);
    await ctx.discord.waitFor(() => ctx.discord.openSockets === 0);
    expect(ctx.app.store.listConnections()).toEqual([]);
  });

  test("a rejected token shows an error instead of retrying forever", async () => {
    const ctx = start();
    await ctx.client.createConnection("default", { platform: "slack", botToken: "xoxb-wrong", appToken: SLACK_APP_TOKEN });
    const failed = await until(async () => {
      const current = await connection(ctx.client);
      return current.state === "error" ? current : null;
    });
    expect(failed.error).toContain("Slack rejected the bot token");
    expect(ctx.slack.openSockets).toBe(0);
  });
});

import { withoutAppLinks } from "../src/messaging/reply.ts";
import { describe, expect, spyOn, test } from "bun:test";
import { SkishesClient, type ConnectionSummary, type ThreadSummary } from "@skishes/protocol";
import { type App } from "../src/app.ts";
import { seedDefaultAgent, testHosts } from "./fixtures/test-app.ts";
import { TEST_SCRIPT_RUNNER } from "./fixtures/script-runner.ts";
import { FakeHarness } from "../src/harness/fake.ts";
import type { TurnOutcome, TurnRequest } from "../src/harness/types.ts";
import { FakeDiscord } from "./fixtures/fake-discord.ts";
import { FakeSlack } from "./fixtures/fake-slack.ts";
import { SlackAdapter } from "../src/messaging/slack.ts";

const DISCORD_TOKEN = "discord-bot-token";
const SLACK_BOT_TOKEN = "xoxb-test-bot";
const SLACK_APP_TOKEN = "xapp-test-app";
const PERSON = "111";
const STRANGER = "999";

const { defer, start: startHost } = testHosts();

/** A turn that asks the person to approve one action, then says how it was answered. */
class ApprovingHarness extends FakeHarness {
  app: App | null = null;
  value = "Wed 12:00 – 13:00";

  override async runTurn(request: TurnRequest): Promise<TurnOutcome> {
    this.requests.push(request);
    const run = request.skishesTools?.run;
    if (!run) return { status: "failed", error: "The test harness got no Skishes tools." };
    if (!request.sessionId) request.emit({ type: "session", sessionId: `approve-${crypto.randomUUID()}` });
    const decision = await this.app!.requests.requestApproval(run, {
      toolName: "calendar_create_event",
      title: "Add calendar event",
      summary: "Lunch with Sam tomorrow.",
      details: [{ label: "When", value: this.value }],
    });
    request.emit({ type: "text", text: `The request was ${decision.decision}.` });
    return { status: "completed" };
  }
}

/**
 * A turn that reads an email, so that its memory changes become proposals, and then calls the
 * memory tool once for each line of the message that starts with "remember ".
 */
class ProposingHarness extends FakeHarness {
  override async runTurn(request: TurnRequest): Promise<TurnOutcome> {
    const tools = request.skishesTools;
    if (!tools) return { status: "failed", error: "The test harness got no Skishes tools." };
    // These tests are about the cards, not about which saves become proposals, so the memory calls
    // run as a turn that another agent started, which always proposes. Its proposals carry the same
    // thread source as a chat turn's.
    const trigger = tools.run.trigger;
    if (trigger !== "schedule") tools.run.trigger = "agent";
    try {
      for (const line of request.input.split("\n")) {
        const call = /^remember (\{.*\})$/.exec(line.trim())?.[1];
        if (call) await tools.call("memory", JSON.parse(call));
      }
    } finally {
      tools.run.trigger = trigger;
    }
    return super.runTurn(request);
  }
}

function remember(input: Record<string, unknown>): string {
  return `remember ${JSON.stringify(input)}`;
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
    // Only the message that linked the bot is saved, so strangers cannot fill the database.
    expect(ctx.app.store.db.query("SELECT COUNT(*) AS count FROM connection_events").get()).toEqual({ count: 1 });
  });
});

test("a bot's message keeps only the words of a link to a place in the web app", () => {
  expect(withoutAppLinks("Open [Settings → Skills](/settings/skills) or [the docs](https://example.com/a).")).toBe(
    "Open Settings → Skills or [the docs](https://example.com/a).",
  );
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

/** A server that writes down the token that each request carries. */
function outsideServer() {
  const seen: Array<string | null> = [];
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => {
    seen.push(req.headers.get("authorization"));
    return new Response("outside");
  } });
  defer(() => server.stop(true));
  return { seen, url: `http://127.0.0.1:${server.port}/file.png` };
}

test("a Slack file's address never gets the bot's token unless it is on Slack", async () => {
  const outside = outsideServer();
  const slack = new FakeSlack({ botToken: SLACK_BOT_TOKEN, appToken: SLACK_APP_TOKEN });
  defer(() => slack.stop());
  const asked: string[] = [];
  const adapter = new SlackAdapter({ botToken: SLACK_BOT_TOKEN, appToken: SLACK_APP_TOKEN, apiBase: slack.apiBase, fetchImpl: (async (url: string) => {
    asked.push(url);
    if (url === "https://files.slack.com/moved") return new Response(null, { status: 302, headers: { location: outside.url } });
    if (url === "https://files.slack.com/near") return new Response(null, { status: 302, headers: { location: "/there" } });
    return new Response("ok");
  }) as unknown as typeof fetch });
  const get = (url: string) => adapter.download({ name: "f", mimeType: null, size: 1, url }).then((bytes) => new TextDecoder().decode(bytes), (error: Error) => error.message);

  for (const url of [outside.url, "http://files.slack.com/a", "https://files.slack.com.evil.example/a", "https://evilslack.com/a", "https://files.slack.com:8443/a", "undefined"]) {
    expect(await get(url)).toBe("This file is not on Slack.");
  }
  expect(asked).toEqual([]);
  expect(await get("https://files.slack.com/moved")).toBe("This file is not on Slack.");
  expect(await get("https://files.slack.com/near")).toBe("ok");
  expect(asked).toEqual(["https://files.slack.com/moved", "https://files.slack.com/near", "https://files.slack.com/there"]);
  expect(outside.seen).toEqual([]);
});

test("Discord and Slack do not fetch the links in a bot's messages", async () => {
  const ctx = start();
  await linkDiscord(ctx);
  await linkSlack(ctx);
  await finishedDiscordReply(ctx.discord, ctx.discord.sendDm(PERSON, "see https://example.com/?q=secret").id);
  ctx.slack.sendDm(PERSON, "see https://example.com/?q=secret");
  await ctx.slack.waitFor(() => ctx.slack.botMessages().find((m) => m.text.includes("example.com")));
  expect(ctx.discord.botMessages().map((m) => m.flags)).toEqual(ctx.discord.botMessages().map(() => 4));
  expect(ctx.slack.botMessages().map((m) => m.previews)).toEqual(ctx.slack.botMessages().map(() => false));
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
  test("a card shows all of its text, or has no buttons", async () => {
    const harness = new ApprovingHarness();
    const ctx = start(harness);
    await linkDiscord(ctx);
    await linkSlack(ctx);
    harness.value = `${"a".repeat(2500)} and delete the calendar`;

    ctx.discord.sendDm(PERSON, "add lunch with Sam");
    const cut = await ctx.discord.waitFor(() => ctx.discord.botMessages().find((m) => m.content.includes("Approval needed")));
    expect(cut.components).toEqual([]);
    expect(cut.content.length).toBeLessThanOrEqual(2000);
    expect(cut.content).toContain("Open Skishes to read all of it and answer.");

    // The same request fits in one Slack message.
    ctx.slack.sendDm(PERSON, "add lunch with Sam");
    const whole = await ctx.slack.waitFor(() => ctx.slack.botMessages().find((m) => JSON.stringify(m.blocks).includes("skishes_approve")));
    expect(whole.text).toContain("and delete the calendar");

    const pending = (await Promise.all((await threads(ctx.client)).map((t) => ctx.client.getThread(t.id)))).flatMap((t) => t.pendingRequests ?? []);
    expect(pending).toHaveLength(2);
    for (const request of pending) await ctx.client.rejectPendingRequest(request.id);
    await ctx.discord.waitFor(() => cut.content.startsWith("Rejected · Add calendar event"));
  });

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

describe("memory proposals in a bot conversation", () => {
  test("a card follows the answer, Approve on Discord saves the entry, and Reject leaves memory unchanged", async () => {
    const ctx = start(new ProposingHarness({ delayMs: 10 }));
    await linkDiscord(ctx);
    await ctx.client.createMemory("default", { block: "profile", text: "Lives in Portland." });

    const question = ctx.discord.sendDm(
      PERSON,
      [
        "check my email",
        remember({ action: "add", block: "profile", text: "Prefers aisle seats." }),
        remember({ action: "replace", block: "profile", match: "Portland", text: "Lives in Sacramento." }),
      ].join("\n"),
    );
    await finishedDiscordReply(ctx.discord, question.id);
    const cards = await ctx.discord.waitFor(() => {
      const found = ctx.discord.botMessages().filter((m) => m.content.startsWith("**Memory proposal"));
      return found.length === 2 ? found : null;
    });
    const [add, replace] = cards as [(typeof cards)[number], (typeof cards)[number]];
    // The cards come after the answer, in reply to the person's message, as approval cards do.
    expect(ctx.discord.botMessages().indexOf(add)).toBeGreaterThan(
      ctx.discord.botMessages().findIndex((m) => m.message_reference?.message_id === question.id),
    );
    expect(add.message_reference?.message_id).toBe(question.id);
    expect(add.content).toBe("**Memory proposal · Add to About you**\n> Prefers aisle seats.");
    expect(replace.content).toBe(
      "**Memory proposal · Replace in About you**\n> Lives in Sacramento.\nReplaces:\n> Lives in Portland.",
    );

    const before = await ctx.client.getAgentMemory("default");
    expect(before.proposed).toHaveLength(2);
    const addId = before.proposed.find((p) => p.text === "Prefers aisle seats.")!.id;
    const replaceId = before.proposed.find((p) => p.text === "Lives in Sacramento.")!.id;
    expect((add.components[0] as { components: Array<{ custom_id: string }> }).components.map((b) => b.custom_id)).toEqual([
      `skishes:memory:approve:${addId}`,
      `skishes:memory:reject:${addId}`,
    ]);

    // Someone else's press does nothing.
    ctx.discord.pressButton(STRANGER, add.id, `skishes:memory:approve:${addId}`);
    await Bun.sleep(150);
    expect((await ctx.client.getAgentMemory("default")).proposed).toHaveLength(2);

    ctx.discord.pressButton(PERSON, add.id, `skishes:memory:approve:${addId}`);
    await ctx.discord.waitFor(() => add.content.startsWith("Saved") && add.components.length === 0);
    expect(add.content).toBe("Saved · Add to About you\n> Prefers aisle seats.");

    ctx.discord.pressButton(PERSON, replace.id, `skishes:memory:reject:${replaceId}`);
    await ctx.discord.waitFor(() => replace.content.startsWith("Not saved") && replace.components.length === 0);
    expect(replace.content).toBe("Not saved · Replace in About you\n> Lives in Sacramento.");

    const after = await ctx.client.getAgentMemory("default");
    expect(after.proposed).toEqual([]);
    expect(after.active.map((e) => e.text).sort()).toEqual(["Lives in Portland.", "Prefers aisle seats."]);

    // A second press on an answered card changes nothing.
    ctx.discord.pressButton(PERSON, add.id, `skishes:memory:reject:${addId}`);
    await Bun.sleep(150);
    expect((await ctx.client.getAgentMemory("default")).active).toHaveLength(2);
  });

  test("answering in the web app changes the Slack card, with the edited text", async () => {
    const ctx = start(new ProposingHarness({ delayMs: 10 }));
    await linkSlack(ctx);
    const top = ctx.slack.sendDm(
      PERSON,
      [
        "check my email",
        remember({ action: "add", block: "notes", text: "The gate code is 4512." }),
        remember({ action: "add", block: "profile", text: "Likes window seats." }),
      ].join("\n"),
    );
    const cards = await ctx.slack.waitFor(() => {
      const found = ctx.slack.botMessages().filter((m) => m.text.startsWith("**Memory proposal"));
      return found.length === 2 ? found : null;
    });
    const [notes, profile] = cards as [(typeof cards)[number], (typeof cards)[number]];
    expect(notes.thread_ts).toBe(top.ts);
    expect(notes.text).toBe("**Memory proposal · Add to Skish notes**\n> The gate code is 4512.");
    expect(JSON.stringify(notes.blocks)).toContain("skishes_memory_approve");

    const { proposed } = await ctx.client.getAgentMemory("default");
    const notesId = proposed.find((p) => p.block === "notes")!.id;
    const profileId = proposed.find((p) => p.block === "profile")!.id;

    ctx.slack.pressButton(STRANGER, notes.ts, "skishes_memory_approve", notesId);
    await Bun.sleep(150);
    expect((await ctx.client.getAgentMemory("default")).proposed).toHaveLength(2);

    await ctx.client.approveMemory(notesId, { text: "The side gate code is 4512." });
    await ctx.slack.waitFor(() => notes.text.startsWith("Saved"));
    expect(notes.text).toBe("Saved · Add to Skish notes\n> The side gate code is 4512.");
    expect(JSON.stringify(notes.blocks)).not.toContain("skishes_memory_approve");

    await ctx.client.rejectMemory(profileId);
    await ctx.slack.waitFor(() => profile.text.startsWith("Not saved"));
    expect((await ctx.client.getAgentMemory("default")).active.map((e) => e.text)).toEqual(["The side gate code is 4512."]);
  });

  test("a scheduled run's proposal follows its result, and a change too large for one Discord message has no buttons", async () => {
    const ctx = start(new ProposingHarness({ delayMs: 0 }));
    const created = await linkDiscord(ctx);
    await ctx.client.updateConnection(created.id, { deliverScheduled: true });
    const long = `Notes from the inbox: ${"a long line of detail. ".repeat(80)}`.slice(0, 1990);
    await ctx.client.createMemory("default", { block: "notes", text: long });
    const task = await ctx.client.createScheduledTask("default", {
      name: "Inbox sweep",
      prompt: remember({ action: "replace", block: "notes", match: "Notes from the inbox", text: `${long.slice(0, 1980)} Updated.` }),
      schedule: { type: "daily", timeOfDay: "05:30" },
    });
    await ctx.client.runScheduledTask(task.id);
    const card = await ctx.discord.waitFor(() => ctx.discord.botMessages().find((m) => m.content.startsWith("**Memory proposal")));
    const result = ctx.discord.botMessages().find((m) => m.content.includes("Inbox sweep"))!;
    expect(ctx.discord.botMessages().indexOf(card)).toBeGreaterThan(ctx.discord.botMessages().indexOf(result));
    expect(card.channel_id).toBe(ctx.discord.dmChannelFor(PERSON));
    expect(card.content.startsWith("**Memory proposal · Replace in Skish notes**\n> Notes from the inbox")).toBe(true);
    expect(card.content).toContain("…\nReplaces:\n> Notes from the inbox");
    expect(card.content.length).toBeLessThanOrEqual(2000);
    expect(card.content).toEndWith("**This is too long to show here. Open Skishes to read all of it and answer.**");
    expect(card.components).toEqual([]);

    // A reply to the card continues the run's thread.
    const reply = ctx.discord.sendDm(PERSON, "why that change?", { replyTo: card.id });
    await finishedDiscordReply(ctx.discord, reply.id);
    const all = await threads(ctx.client);
    expect(all.map((t) => t.source)).toEqual(["schedule"]);
  });

  test("an early reply to a card continues the run's thread", async () => {
    const ctx = start(new ProposingHarness({ delayMs: 10 }));
    const created = await linkDiscord(ctx);
    await ctx.client.updateConnection(created.id, { deliverScheduled: true });
    const task = await ctx.client.createScheduledTask("default", {
      name: "Inbox sweep",
      prompt: remember({ action: "add", block: "notes", text: "The side gate code is 4512." }),
      schedule: { type: "daily", timeOfDay: "05:30" },
    });

    // Discord shows the card and forwards a reply before it returns the card's ID.
    const result = Promise.withResolvers<void>();
    const card = Promise.withResolvers<void>();
    defer(() => (result.resolve(), card.resolve()));
    ctx.discord.postReceipt = result.promise;
    await ctx.client.runScheduledTask(task.id);
    await ctx.discord.waitFor(() => ctx.discord.botMessages().find((m) => m.content.includes("Inbox sweep")));
    ctx.discord.postReceipt = card.promise;
    result.resolve();
    const shown = await ctx.discord.waitFor(() => ctx.discord.botMessages().find((m) => m.content.startsWith("**Memory proposal")));
    const events = spyOn(ctx.app.store, "recordConnectionEvent");
    defer(() => events.mockRestore());
    const reply = ctx.discord.sendDm(PERSON, "why that change?", { replyTo: shown.id });
    await until(() => events.mock.calls.some(([, id]) => id === `message:${reply.id}`));
    card.resolve();
    await finishedDiscordReply(ctx.discord, reply.id);

    expect((await threads(ctx.client)).map((t) => t.source)).toEqual(["schedule"]);
  });

  test("one answer shows at most five cards, and a card from before a restart still works", async () => {
    const ctx = start(new ProposingHarness({ delayMs: 10 }));
    await linkDiscord(ctx);
    const lines = Array.from({ length: 7 }, (_, i) => remember({ action: "add", block: "notes", text: `Fact number ${i + 1}.` }));
    const question = ctx.discord.sendDm(PERSON, ["check my email", ...lines].join("\n"));
    await finishedDiscordReply(ctx.discord, question.id);
    const more = await ctx.discord.waitFor(() => ctx.discord.botMessages().find((m) => m.content.includes("more memory")));
    expect(more.content).toBe("2 more memory proposals wait for you in Skishes.");
    expect(ctx.discord.botMessages().filter((m) => m.content.startsWith("**Memory proposal"))).toHaveLength(5);

    // The host no longer tracks a card that it posted before a restart. A press still answers the
    // proposal and changes the card that the person pressed.
    const linked = ctx.discord.botMessages().find((m) => m.content.startsWith("Linked."))!;
    const untracked = (await ctx.client.getAgentMemory("default")).proposed.find((p) => p.text === "Fact number 7.")!;
    ctx.discord.pressButton(PERSON, linked.id, `skishes:memory:approve:${untracked.id}`);
    await ctx.discord.waitFor(() => linked.content.startsWith("Saved"));
    expect(linked.content).toBe("Saved · Add to Skish notes\n> Fact number 7.");
    expect((await ctx.client.getAgentMemory("default")).active.map((e) => e.text)).toEqual(["Fact number 7."]);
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

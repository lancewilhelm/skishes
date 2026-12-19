import { describe, expect, test } from "bun:test";
import { createECDH, randomBytes } from "node:crypto";
import { join } from "node:path";
import { SkishesApiError, SkishesClient, type StreamEvent } from "@skishes/protocol";
import type { App } from "../src/app.ts";
import { FakeHarness } from "../src/harness/fake.ts";
import type { HarnessAdapter, TurnOutcome, TurnRequest } from "../src/harness/types.ts";
import { SCHEMA_VERSION, Store } from "../src/store.ts";
import { callTool, type ToolReply } from "./fixtures/skishes-tools.ts";
import { seedDefaultAgent, testHosts } from "./fixtures/test-app.ts";

const subscriber = createECDH("prime256v1");
subscriber.generateKeys();
const PUSH_KEY = subscriber.getPublicKey().toString("base64url");
const PUSH_AUTH = randomBytes(16).toString("base64url");

const hosts = testHosts();

function startHost(options: { harness?: HarnessAdapter; pushFetch?: (url: string) => void } = {}) {
  const harness = options.harness ?? new FakeHarness();
  const pushFetch = options.pushFetch;
  return hosts.start({
    harnesses: [harness],
    harnessOverride: harness.id,
    ...(pushFetch ? { pushFetch: async (url: string) => (pushFetch(url), new Response(null, { status: 201 })) } : {}),
  });
}

/** A harness whose turns call the react tool with each emoji in `reactions`, and say nothing. */
class ReactingHarness implements HarnessAdapter {
  readonly id = "reacting";
  readonly label = "Reacting";
  reactions: unknown[] = [];
  readonly replies: ToolReply[] = [];
  readonly instructions: string[] = [];
  async status() {
    return { id: this.id, label: this.label, program: "Fake", signIn: "machine" as const, ready: true };
  }
  async listModels() {
    return [{ id: "fake", name: "Fake", isDefault: true }];
  }
  async deleteSession() {}
  async close() {}
  async runTurn(request: TurnRequest): Promise<TurnOutcome> {
    this.instructions.push(request.instructions);
    for (const emoji of this.reactions) this.replies.push(await callTool(request, "react", { emoji }));
    return { status: "completed" };
  }
}

/** Sends a message, waits for the answer, and returns the thread's messages. */
async function exchange(app: App, client: SkishesClient, threadId: string, text: string) {
  await client.sendMessage(threadId, text);
  await app.chat.idle();
  return (await client.getThread(threadId)).messages;
}

async function statusOf(promise: Promise<unknown>): Promise<number> {
  try {
    await promise;
    return 200;
  } catch (error) {
    if (error instanceof SkishesApiError) return error.status;
    throw error;
  }
}

/** Collects the host's live events until `stop` is called. */
function listen(client: SkishesClient) {
  const events: StreamEvent[] = [];
  const controller = new AbortController();
  const done = (async () => {
    try {
      for await (const event of client.events(controller.signal)) events.push(event);
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    }
  })();
  return {
    events,
    async stop() {
      controller.abort();
      await done;
    },
  };
}

function openStore(path = join(hosts.tempHome(), "skishes.db")): Store {
  const store = new Store(path);
  hosts.defer(() => store.close());
  return store;
}

function threadWithAnswer(store: Store) {
  const thread = store.createThread({
    personId: "default",
    title: "Lunch",
    agentId: "default",
    harness: "fake",
    model: null,
    effort: null,
    fast: false,
  });
  const answer = store.addMessage({ threadId: thread.id, role: "assistant", text: "Try the noodle place.", status: "complete" });
  return { thread, answer };
}

describe("Stored reactions", () => {
  test("reactions are saved, read back with the thread, and removed one at a time", () => {
    const store = openStore();
    const { thread, answer } = threadWithAnswer(store);
    expect(store.getMessage(answer.id)!.reactions).toBeUndefined();

    const heart = { emoji: "❤️" };
    expect(store.setReaction(answer.id, heart, true)!.reactions).toEqual([heart]);
    expect(store.listMessages(thread.id)[0]!.reactions).toEqual([heart]);
    expect(store.pageMessages(thread.id, { limit: 10 })!.messages[0]!.reactions).toEqual([heart]);

    // Two agents of a group can use the same emoji, and adding a reaction twice changes nothing.
    const fromAda = { emoji: "❤️", agentId: "ada" };
    store.setReaction(answer.id, fromAda, true);
    expect(store.setReaction(answer.id, heart, true)!.reactions).toEqual([heart, fromAda]);
    expect(store.setReaction(answer.id, heart, false)!.reactions).toEqual([fromAda]);
    expect("reactions" in store.setReaction(answer.id, fromAda, false)!).toBe(false);
    expect(store.setReaction("missing", heart, true)).toBeNull();
  });

  test("the migration to version 48 keeps each side's old reaction", () => {
    const path = join(hosts.tempHome(), "skishes.db");
    const before = new Store(path);
    const { thread, answer } = threadWithAnswer(before);
    const thanks = before.addMessage({ threadId: thread.id, role: "user", text: "Thanks", status: "complete" });
    const plain = before.addMessage({ threadId: thread.id, role: "assistant", text: "Enjoy.", status: "complete" });
    before.db.run("DROP TABLE custom_emoji");
    before.db.run("ALTER TABLE messages DROP COLUMN reactions");
    before.db.run("ALTER TABLE messages ADD COLUMN reaction TEXT");
    before.db.run("ALTER TABLE messages ADD COLUMN reacted_at INTEGER");
    before.db.query("UPDATE messages SET reaction = '❤️', reacted_at = $at WHERE id = $id").run({ id: answer.id, at: thanks.createdAt + 1 });
    before.db.query("UPDATE messages SET reaction = '🙏', reacted_at = 1 WHERE id = $id").run({ id: thanks.id });
    before.db.run("PRAGMA user_version = 47");
    before.close();

    const store = openStore(path);
    expect(store.db.query("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
    expect(store.listMessages(thread.id).map((message) => message.reactions)).toEqual([
      [{ emoji: "❤️" }],
      [{ emoji: "🙏", agentId: "default" }],
      undefined,
    ]);
    // The agent still hears about a reaction that it had not heard about before the update.
    expect(store.reactionsSinceLastMessage(thread.id)).toMatchObject([{ emoji: ["❤️"], text: "Try the noodle place." }]);
    expect(store.setReaction(plain.id, { emoji: "👍" }, true)!.reactions).toEqual([{ emoji: "👍" }]);
  });
});

describe("The person's reactions", () => {
  test("the person adds and removes reactions on an answer, and each change streams live", async () => {
    const { app, client } = startHost();
    const thread = await client.createThread();
    const [question, answer] = await exchange(app, client, thread.id, "Where should we eat?");
    const live = listen(client);
    await Bun.sleep(20);

    expect((await client.setReaction(thread.id, answer!.id, "❤️", true)).reactions).toEqual([{ emoji: "❤️" }]);
    await client.setReaction(thread.id, answer!.id, "👍", true);
    expect((await client.getThread(thread.id)).messages[1]!.reactions).toEqual([{ emoji: "❤️" }, { emoji: "👍" }]);
    await client.setReaction(thread.id, answer!.id, "❤️", false);
    const removed = await client.setReaction(thread.id, answer!.id, "👍", false);
    expect(removed.reactions).toBeUndefined();
    expect((await client.getThread(thread.id)).messages[1]!.reactions).toBeUndefined();

    await Bun.sleep(20);
    await live.stop();
    const event = { type: "message.reactions", threadId: thread.id, messageId: answer!.id } as const;
    expect(live.events.filter((item) => item.type === "message.reactions")).toEqual([
      { ...event, reactions: [{ emoji: "❤️" }] },
      { ...event, reactions: [{ emoji: "❤️" }, { emoji: "👍" }] },
      { ...event, reactions: [{ emoji: "👍" }] },
      { ...event, reactions: [] },
    ]);

    // Only one emoji, only on the agent's answers, and only in this thread.
    expect(await statusOf(client.setReaction(thread.id, answer!.id, "ok", true))).toBe(400);
    expect(await statusOf(client.setReaction(thread.id, answer!.id, "👍👍", true))).toBe(400);
    expect(await statusOf(client.setReaction(thread.id, question!.id, "👍", true))).toBe(400);
    const other = await client.createThread();
    expect(await statusOf(client.setReaction(other.id, answer!.id, "👍", true))).toBe(404);
  });

  test("a person cannot react in another person's thread", async () => {
    const { app, client: owner } = startHost();
    await owner.updateAccount({ newPassword: "owner-strong-password" });
    owner.setToken((await owner.login({ username: "owner", password: "owner-strong-password", mode: "cli" })).token!);
    const sam = await owner.createPerson({ name: "Sam", username: "sam", password: "sam-strong-password" });
    seedDefaultAgent(app, sam.person.id);
    const samClient = new SkishesClient(app.url.origin);
    samClient.setToken((await samClient.login({ username: "sam", password: "sam-strong-password", mode: "cli" })).token!);

    const thread = await owner.createThread();
    const [, answer] = await exchange(app, owner, thread.id, "Hello");
    expect(await statusOf(samClient.setReaction(thread.id, answer!.id, "👍", true))).toBe(404);
    expect((await owner.getThread(thread.id)).messages[1]!.reactions).toBeUndefined();
  });

  test("the agent hears about a new reaction with the person's next message, once", async () => {
    const harness = new FakeHarness();
    const { app, client } = startHost({ harness });
    const thread = await client.createThread();
    const [, answer] = await exchange(app, client, thread.id, "Suggest a film");
    await client.setReaction(thread.id, answer!.id, "😂", true);
    await client.setReaction(thread.id, answer!.id, "🎉", true);
    expect(harness.requests).toHaveLength(1);

    await exchange(app, client, thread.id, "Another one?");
    expect(harness.requests[1]!.input).toStartWith(
      '[Skishes: since your last answer, the person reacted 😂 and 🎉 to your message: "You said: **Suggest a film**". Reactions are a light signal',
    );
    expect(harness.requests[1]!.input).toEndWith("One reaction alone rarely needs saving.]\n\nAnother one?");

    await exchange(app, client, thread.id, "Thanks");
    expect(harness.requests[2]!.input).toBe("Thanks");
  });

  test("the person can react to a scheduled report in the feed, and the feed's next turn hears about it", async () => {
    const harness = new FakeHarness();
    const { app, client } = startHost({ harness });
    const run = app.chat.createThread("default", { title: "Important email · Dec 10", source: "schedule" });
    const card = app.chat.postCard(
      "default",
      "default",
      { kind: "report", threadId: run.id, taskId: null, outcome: "reported" },
      "One email from the school needs an answer.",
    );
    const feed = (await client.getFeed("default")).thread;

    expect((await client.setReaction(feed.id, card.id, "👍", true)).reactions).toEqual([{ emoji: "👍" }]);
    await exchange(app, client, feed.id, "Thanks");
    const input = harness.requests.at(-1)!.input;
    expect(input).toContain(
      'the person reacted 👍 to your scheduled report "Important email · Dec 10": "One email from the school needs an answer."',
    );
    expect(input).toEndWith("Thanks");

    // A summary card is not something to react to.
    const summary = app.chat.postCard("default", "default", { kind: "summary" }, "Earlier talk.");
    expect(await statusOf(client.setReaction(feed.id, summary.id, "👍", true))).toBe(400);
  });
});

describe("The agent's reactions", () => {
  test("the agent reacts to the message that started its turn, and a second reaction joins the first", async () => {
    const harness = new ReactingHarness();
    const { app, client } = startHost({ harness });
    const thread = await client.createThread();
    await exchange(app, client, thread.id, "First");
    harness.reactions = ["👍", "🙏"];
    const messages = await exchange(app, client, thread.id, "Thanks, that worked");

    expect(harness.replies.map((reply) => reply.isError)).toEqual([false, false]);
    expect(harness.instructions.at(-1)).toContain("react tool");
    expect(messages.map((message) => [message.role, message.text, message.reactions])).toEqual([
      ["user", "First", undefined],
      ["assistant", "", undefined],
      ["user", "Thanks, that worked", [{ emoji: "👍", agentId: "default" }, { emoji: "🙏", agentId: "default" }]],
      ["assistant", "", undefined],
    ]);
    expect(messages[3]!.activities).toEqual([]);
    expect(app.store.getThread(thread.id)!.lastMessage).toEqual({ role: "user", text: "Thanks, that worked" });

    harness.reactions = ["nice"];
    await exchange(app, client, thread.id, "Again");
    expect(harness.replies.at(-1)!.isError).toBe(true);
  });

  test("the agent cannot react, and is not told it can, in a scheduled run or a Discord or Slack conversation", async () => {
    const harness = new ReactingHarness();
    harness.reactions = ["👍"];
    const { app } = startHost({ harness });
    for (const source of ["discord", "slack"] as const) {
      const thread = app.chat.createThread("default", { source });
      app.chat.send(thread.id, "Thanks");
      await app.chat.idle();
      expect(harness.replies.at(-1)).toMatchObject({ isError: true, text: expect.stringContaining("only in the Skishes app") });
      expect(app.store.listMessages(thread.id)[0]!.reactions).toBeUndefined();
      expect(harness.instructions.at(-1)).not.toContain("react tool");
    }
    const thread = app.chat.createThread("default", { source: "schedule" });
    app.chat.send(thread.id, "Check the weather", [], { trigger: "schedule" });
    await app.chat.idle();
    expect(harness.replies.at(-1)).toMatchObject({ isError: true, text: expect.stringContaining("only in the Skishes app") });
    expect(app.store.listMessages(thread.id)[0]!.reactions).toBeUndefined();
    expect(harness.instructions.at(-1)).not.toContain("react tool");
  });

  test("an answer that is only a reaction sends no notification, and one with text does", async () => {
    const pushed: string[] = [];
    const { app, client } = startHost({ pushFetch: (url) => pushed.push(url) });
    await client.subscribePush({ endpoint: "https://fcm.googleapis.com/phone", keys: { p256dh: PUSH_KEY, auth: PUSH_AUTH } });
    await client.updatePushPreferences({ replies: true });
    const thread = await client.createThread();

    const messages = await exchange(app, client, thread.id, "Thanks! fake react 👍");
    expect(messages[0]!.reactions).toEqual([{ emoji: "👍", agentId: "default" }]);
    await Bun.sleep(50);
    expect(pushed).toEqual([]);

    await exchange(app, client, thread.id, "What's next?");
    for (let waited = 0; pushed.length === 0 && waited < 2_000; waited += 10) await Bun.sleep(10);
    expect(pushed).toEqual(["https://fcm.googleapis.com/phone"]);
  });
});

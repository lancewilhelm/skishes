import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeHarness } from "../src/harness/fake.ts";
import { SCHEMA_VERSION, Store } from "../src/store.ts";
import { collect, testHosts } from "./fixtures/test-app.ts";

const { start: startHost } = testHosts();
const start = () => startHost({ harnessOverride: "fake", harnesses: [new FakeHarness()] });
const base = { agentId: "default", harness: "fake", model: null, effort: null, fast: false };

describe("unread messages", () => {
  test("a scheduled report is new in the feed until the person reads it, on every device", async () => {
    const { client, app } = start();
    const { thread: feed } = await client.getFeed("default");
    const run = app.store.createThread({ ...base, title: "Brief · Dec 30", source: "schedule" });
    app.store.addMessage({ threadId: run.id, role: "assistant", text: "Rain today.", status: "complete" });
    app.chat.postCard("default", "default", { kind: "report", threadId: run.id, taskId: "t", outcome: "reported" }, "Rain today.");

    expect((await client.getThread(feed.id)).thread).toMatchObject({ unread: 1 });
    // The card stands for the run, so the run is not new as well.
    expect((await client.getThread(run.id)).thread.unread).toBeUndefined();

    const events = await collect(
      client,
      (event) => event.type === "thread.upserted" && event.thread.id === feed.id,
      () => client.markThreadRead(feed.id),
    );
    const event = events.find((item) => item.type === "thread.upserted");
    if (event?.type !== "thread.upserted") throw new Error("No event");
    expect(event.thread.unread).toBeUndefined();
    expect(event.thread.readAt).toBeNumber();
  });

  test("an answer is new when it ends, and writing in a thread reads what came before", async () => {
    const { client, app } = start();
    const thread = await client.createThread();
    await client.sendMessage(thread.id, "Hello");
    await app.chat.idle();
    expect((await client.getThread(thread.id)).thread.unread).toBe(1);
    await Bun.sleep(2);
    const { userMessage } = await client.sendMessage(thread.id, "And again");
    await app.chat.idle();
    // Only the second answer is new, although the person never opened the thread after the first.
    expect((await client.getThread(thread.id)).thread).toMatchObject({ unread: 1, readAt: userMessage.createdAt });
  });

  test("counts only what an agent finished and showed", () => {
    const { app } = start();
    const thread = app.store.createThread({ ...base, title: "Chat" });
    const add = (role: "user" | "assistant" | "card", text: string, status: "complete" | "failed" | "interrupted" | "streaming", card?: { kind: "summary" }) =>
      app.store.addMessage({ threadId: thread.id, role, text, status, ...(card ? { card } : {}) });
    add("user", "Hi", "complete");
    add("assistant", "", "complete");
    add("assistant", "Stopped", "interrupted");
    add("assistant", "Still writing", "streaming");
    add("card", "Summary", "complete", { kind: "summary" });
    expect(app.store.getThread(thread.id)!.unread).toBeUndefined();
    add("assistant", "", "failed");
    add("assistant", "Done", "complete");
    expect(app.store.getThread(thread.id)!.unread).toBe(2);

    const bot = app.store.createThread({ ...base, title: "Bot", source: "discord" });
    app.store.addMessage({ threadId: bot.id, role: "assistant", text: "Sent there", status: "complete" });
    expect(app.store.getThread(bot.id)!.unread).toBeUndefined();
  });

  test("reading the feed also sees the proposals of the runs behind its cards, and keeps them pending", async () => {
    const { client, app } = start();
    const { thread: feed } = await client.getFeed("default");
    const run = app.store.createThread({ ...base, title: "Brief · Dec 30", source: "schedule" });
    const chat = app.store.createThread({ ...base, title: "Chat" });
    for (const { id } of [run, chat]) {
      app.store.db.run(
        `INSERT INTO memories (id, person_id, agent_id, block, text, status, source, thread_id, created_at, updated_at)
         VALUES (?1, 'default', 'default', 'notes', 'Likes tea', 'proposed', 'thread', ?1, ?2, ?2)`, [id, Date.now() - 5]);
    }
    expect(app.store.getThread(run.id)).toMatchObject({ pendingProposals: 1, unseenProposals: 1 });
    await client.markThreadRead(feed.id);
    expect(app.store.getThread(run.id)).toMatchObject({ pendingProposals: 1 });
    expect(app.store.getThread(run.id)!.unseenProposals).toBeUndefined();
    // The person's own thread has to be opened itself.
    expect(app.store.getThread(chat.id)!.unseenProposals).toBe(1);
  });

  test("a thread that does not exist cannot be read", async () => {
    const { client } = start();
    await expect(client.markThreadRead("nope")).rejects.toMatchObject({ status: 404 });
  });

  test("an older database starts with everything read", () => {
    const path = join(mkdtempSync(join(tmpdir(), "skishes-unread-")), "skishes.db");
    const before = new Store(path);
    const { id } = before.createThread({ ...base, title: "Old" });
    before.addMessage({ threadId: id, role: "assistant", text: "Old answer", status: "complete" });
    expect(before.getThread(id)!.unread).toBe(1);
    before.close();
    const old = new Database(path);
    old.run("DROP INDEX messages_by_arrival");
    old.run("ALTER TABLE threads DROP COLUMN read_at");
    old.run("PRAGMA user_version = 55");
    old.close();

    const store = new Store(path);
    expect(store.getThread(id)!.unread).toBeUndefined();
    expect(store.db.query("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
    const plan = store.db.query("EXPLAIN QUERY PLAN SELECT COUNT(*) FROM messages m WHERE m.thread_id = 'x' AND COALESCE(m.completed_at, m.created_at) > 5").all() as { detail: string }[];
    expect(plan[0]!.detail).toContain("messages_by_arrival");
    store.close();
  });
});
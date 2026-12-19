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

describe("pinned threads", () => {
  test("a pin is sent to every tab, keeps its time, and survives a new message", async () => {
    const { client, app } = start();
    const thread = await client.createThread();
    expect(thread.pinnedAt).toBeUndefined();

    const events = await collect(
      client,
      (event) => event.type === "thread.upserted" && event.thread.id === thread.id,
      () => client.updateThread(thread.id, { pinned: true }),
    );
    const event = events.find((item) => item.type === "thread.upserted");
    const pinnedAt = event?.type === "thread.upserted" ? event.thread.pinnedAt : undefined;
    expect(pinnedAt).toBeNumber();
    expect((await client.updateThread(thread.id, { pinned: true })).pinnedAt).toBe(pinnedAt!);

    await client.sendMessage(thread.id, "Still here?");
    await app.chat.idle();
    expect((await client.getThread(thread.id)).thread.pinnedAt).toBe(pinnedAt!);
    expect((await client.updateThread(thread.id, { pinned: false })).pinnedAt).toBeUndefined();
    expect((await client.getThread(thread.id)).thread.pinnedAt).toBeUndefined();
  });

  test("a settled thread is never pinned", async () => {
    const { client } = start();
    const thread = await client.createThread();
    await client.updateThread(thread.id, { pinned: true });
    const settled = await client.updateThread(thread.id, { settled: true });
    expect(settled.settledAt).toBeNumber();
    expect(settled.pinnedAt).toBeUndefined();

    const pinned = await client.updateThread(thread.id, { pinned: true });
    expect(pinned.settledAt).toBeNull();
    expect(pinned.pinnedAt).toBeNumber();
    await expect(client.updateThread(thread.id, { pinned: true, settled: true })).rejects.toMatchObject({ status: 400 });
    await expect(client.updateThread(thread.id, { pinned: "yes" as never })).rejects.toMatchObject({ status: 400 });
  });

  test("the feed and a conversation that agents share cannot be pinned", async () => {
    const { client } = start();
    const { thread: feed } = await client.getFeed("default");
    await expect(client.updateThread(feed.id, { pinned: true })).rejects.toMatchObject({ status: 400, message: "The feed cannot be pinned." });

    const base = { harness: "fake", model: null, effort: null, fast: false, instructions: "" };
    const members = [await client.createAgent({ ...base, name: "Atlas" }), await client.createAgent({ ...base, name: "Paper" })];
    const group = await client.createGroup({ memberIds: ["default", ...members.map((agent) => agent.id)] });
    await expect(client.updateThread(group.id, { pinned: true })).rejects.toMatchObject({ status: 400 });
  });

  test("an older database gets the column, with nothing pinned", () => {
    const path = join(mkdtempSync(join(tmpdir(), "skishes-pins-")), "skishes.db");
    const before = new Store(path);
    const { id } = before.createThread({ agentId: "default", title: "Old", harness: "fake", model: null, effort: null, fast: false });
    before.close();
    const old = new Database(path);
    old.run("ALTER TABLE threads DROP COLUMN pinned_at");
    old.run("PRAGMA user_version = 48");
    old.close();

    const store = new Store(path);
    expect(store.getThread(id)?.pinnedAt).toBeUndefined();
    expect(store.updateThread(id, { pinnedAt: 5 })?.pinnedAt).toBe(5);
    expect(store.getThread(id)?.pinnedAt).toBe(5);
    expect(store.db.query("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
    store.close();
  });
});

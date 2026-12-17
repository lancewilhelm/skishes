import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testHosts } from "./fixtures/test-app.ts";
import { FakeHarness } from "../src/harness/fake.ts";
import { Store } from "../src/store.ts";

const { start } = testHosts();

describe("thread activity", () => {
  test("moves when the person sends a message and when a turn ends, and not when a run starts", async () => {
    const { client, app } = start({ harnessOverride: "fake", harnesses: [new FakeHarness({ delayMs: 60 })] });
    const thread = await client.createThread();
    expect(thread.activeAt).toBeUndefined();

    const { userMessage } = await client.sendMessage(thread.id, "Plan dinner");
    expect((await client.getThread(thread.id)).thread.activeAt).toBe(userMessage.createdAt);
    const sent = await client.sendFollowUp(thread.id, "Make it vegetarian", "queue");
    if (!("followUp" in sent)) throw new Error("The message started a turn instead of waiting.");
    expect((await client.getThread(thread.id)).thread.activeAt).toBe(sent.followUp.createdAt);
    await app.chat.idle();
    let detail = await client.getThread(thread.id);
    expect(detail.thread.activeAt).toBe(detail.messages.at(-1)!.completedAt);

    // A scheduled run starting is not activity, but its answer ending is.
    const before = detail.thread.activeAt;
    app.chat.send(thread.id, "Brief me", [], { trigger: "schedule" });
    expect((await client.getThread(thread.id)).thread).toMatchObject({ status: "running", activeAt: before });
    await app.chat.idle();
    detail = await client.getThread(thread.id);
    expect(detail.thread.activeAt).toBe(detail.messages.at(-1)!.completedAt);
    expect(detail.thread.activeAt).toBeGreaterThan(before!);
  });

  test("an older database takes each thread's activity from its messages", () => {
    const path = join(mkdtempSync(join(tmpdir(), "skishes-activity-")), "skishes.db");
    const before = new Store(path);
    const base = { agentId: "default", harness: "fake", model: null, effort: null, fast: false };
    const answered = before.createThread({ ...base, title: "Answered" });
    const asked = before.createThread({ ...base, title: "Asked" });
    const empty = before.createThread({ ...base, title: "Empty" });
    const question = before.addMessage({ threadId: answered.id, role: "user", text: "Hi", status: "complete" });
    const answer = before.addMessage({ threadId: answered.id, role: "assistant", text: "", status: "streaming" });
    before.updateMessage(answer.id, { text: "Hello", status: "complete", completedAt: question.createdAt + 500 });
    before.addMessage({ threadId: answered.id, role: "card", text: "Later card", status: "complete", card: { kind: "summary" } });
    const waiting = before.addMessage({ threadId: asked.id, role: "user", text: "Still there?", status: "complete" });
    before.close();
    const old = new Database(path);
    old.run("ALTER TABLE threads DROP COLUMN active_at");
    old.run("PRAGMA user_version = 42");
    old.close();

    const store = new Store(path);
    expect(store.getThread(answered.id)?.activeAt).toBe(question.createdAt + 500);
    expect(store.getThread(asked.id)?.activeAt).toBe(waiting.createdAt);
    expect(store.getThread(empty.id)?.activeAt).toBeUndefined();
    store.close();
  });
});

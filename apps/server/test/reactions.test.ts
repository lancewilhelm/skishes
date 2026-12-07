import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SCHEMA_VERSION, Store } from "../src/store.ts";

const stores: Store[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

function openStore(path = join(mkdtempSync(join(tmpdir(), "staf-reactions-")), "staf.db")): Store {
  const store = new Store(path);
  stores.push(store);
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
  test("a reaction is saved, read back with the thread, replaced, and removed", () => {
    const store = openStore();
    const { thread, answer } = threadWithAnswer(store);
    expect(store.getMessage(answer.id)!.reaction).toBeUndefined();

    expect(store.setReaction(answer.id, "❤️")!.reaction).toBe("❤️");
    expect(store.listMessages(thread.id)[0]!.reaction).toBe("❤️");
    expect(store.pageMessages(thread.id, { limit: 10 })!.messages[0]!.reaction).toBe("❤️");

    expect(store.setReaction(answer.id, "😂")!.reaction).toBe("😂");
    const removed = store.setReaction(answer.id, null)!;
    expect("reaction" in removed).toBe(false);
    expect(store.setReaction("missing", "👍")).toBeNull();
  });

  test("the migration to version 28 keeps existing messages and lets them take reactions", () => {
    const path = join(mkdtempSync(join(tmpdir(), "staf-reactions-")), "staf.db");
    const before = new Store(path);
    const { answer } = threadWithAnswer(before);
    before.db.run("ALTER TABLE messages DROP COLUMN reaction");
    before.db.run("ALTER TABLE messages DROP COLUMN reacted_at");
    before.db.run("PRAGMA user_version = 27");
    before.close();

    const store = openStore(path);
    expect(store.db.query("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
    expect(store.getMessage(answer.id)).toMatchObject({ text: "Try the noodle place.", status: "complete" });
    expect(store.setReaction(answer.id, "👍")!.reaction).toBe("👍");
  });
});

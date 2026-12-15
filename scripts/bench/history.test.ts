// The behavior cases' older history: chats saved straight into the database are found by search,
// with their older dates.

import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../../apps/server/src/store.ts";
import { seedHistory } from "./run.ts";

const home = mkdtempSync(join(tmpdir(), "skishes-history-test-"));
afterAll(() => rmSync(home, { recursive: true, force: true }));

test("a seeded chat is found by conversation search, with its age", () => {
  const store = new Store(join(home, "skishes.db"));
  try {
    const threadId = seedHistory(home, {
      agentId: "agent-1",
      harness: "fake",
      turns: ["Can you remind me what to ask at my teeth cleaning with the hygienist on Friday?", "Ask about your gum health."],
      days: 5,
    });
    const hits = store.searchMessages("agent-1", "hygienist");
    expect(hits.map((hit) => hit.threadId)).toEqual([threadId]);
    const age = (Date.now() - hits[0]!.createdAt) / 86_400_000;
    expect(age).toBeGreaterThan(4.9);
    expect(age).toBeLessThan(5.1);
    expect(store.searchMessages("agent-2", "hygienist")).toEqual([]);
  } finally {
    store.close();
  }
});

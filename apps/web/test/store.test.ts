import { afterAll, expect, test } from "bun:test";
import type { AgentSummary, ThreadDetail } from "@skishes/protocol";
import { JSDOM } from "jsdom";

// The store reads the page as it loads, and asks the host who is signed in. That request never ends here.
const { window } = new JSDOM("", { url: "http://127.0.0.1:4280/" });
window.matchMedia = (() => ({ matches: false, addEventListener() {} })) as unknown as typeof window.matchMedia;
const { document, location, history, localStorage, sessionStorage } = window;
const globals = { window, document, location, history, localStorage, sessionStorage, fetch: () => new Promise(() => {}) };
const before = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
Object.assign(globalThis, globals);
afterAll(() => {
  for (const [key, value] of before) {
    delete (globalThis as Record<string, unknown>)[key];
    if (value) Object.defineProperty(globalThis, key, value);
  }
});
const { forgetClosed, getState, storeDetail } = await import("../src/store.ts");

const agent = (unlocked: boolean) => ({ id: "diary", name: "Diary", locked: true, unlocked }) as AgentSummary;
const detail = {
  thread: { id: "t1", agentId: "diary" },
  messages: [{ id: "m1", threadId: "t1", role: "user", text: "a secret", createdAt: 1 }],
  hasEarlier: false,
  pendingRequests: [{ id: "r1", messageId: "m1", status: "pending" }],
  proposals: [{ id: "p1" }],
  followUps: [{ id: "f1" }],
} as unknown as ThreadDetail;

test("locking a private Skish removes its messages, also when the thread list no longer has its threads", () => {
  const open = { ...getState(), agents: [agent(true)] };
  const loaded = { ...open, ...storeDetail(open, detail) };
  expect(JSON.stringify(loaded.messages)).toContain("a secret");
  expect(loaded.threads).toEqual([]);

  const locked = { ...loaded, ...forgetClosed(loaded, [agent(false)]) };
  for (const held of [locked.messages, locked.proposals, locked.pendingRequests, locked.followUps, locked.threadOwners]) expect(held).toEqual({});
});

test("a thread that arrives after its Skish locked is not kept", () => {
  expect(storeDetail({ ...getState(), agents: [agent(false)] }, detail)).toEqual({});
});

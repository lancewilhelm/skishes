import { afterAll, expect, test } from "bun:test";
import type { AgentSummary } from "@skishes/protocol";
import { JSDOM } from "jsdom";

// The store reads the page as it loads. The fake host below has one private space with two Skishes.
const { window } = new JSDOM("", { url: "http://127.0.0.1:4280/" });
window.matchMedia = (() => ({ matches: false, addEventListener() {} })) as unknown as typeof window.matchMedia;
let agents = [
  { id: "skishes", name: "Skishes" },
  { id: "diary", name: "Diary", locked: true, unlocked: false },
  { id: "ledger", name: "Ledger", locked: true, unlocked: false },
] as AgentSummary[];
const SPACE = { strength: "strong", passcodeChangedAt: 1, recoveryKeyMadeAt: 1, retryAt: null, passkeys: [] };
const spaceOpen = () => agents.some((agent) => agent.unlocked);
const created: unknown[] = [];
let preferences = {} as Record<string, unknown>;
const fakeFetch = async (input: string | URL | Request, init?: RequestInit) => {
  const { pathname } = new URL(input instanceof Request ? input.url : String(input), "http://127.0.0.1:4280");
  const method = input instanceof Request ? input.method : (init?.method ?? "GET");
  const action = /^\/api\/private-space\/(lock|unlock)$/.exec(pathname)?.[1];
  if (action && method === "POST") {
    if (action === "unlock" && !String(init?.body).includes("right")) return Response.json({ error: "That passcode is wrong." }, { status: 403 });
    agents = agents.map((agent) => (agent.locked ? { ...agent, unlocked: action === "unlock" } : agent));
    return new Response(null, { status: 204 });
  }
  if (pathname === "/api/private-space") return Response.json({ ...SPACE, open: spaceOpen() });
  if (pathname === "/api/agents" && method === "POST") {
    created.push(JSON.parse(String(init?.body)));
    return Response.json({ id: "new", name: "New", locked: true, unlocked: true });
  }
  if (pathname === "/api/agents") return Response.json(agents);
  if (pathname === "/api/preferences") {
    preferences = { ...preferences, ...(JSON.parse(String(init?.body)) as object) };
    return Response.json(preferences);
  }
  return new Promise<Response>(() => {});
};
const { document, location, history, localStorage, sessionStorage } = window;
const globals = { window, document, location, history, localStorage, sessionStorage, fetch: fakeFetch };
const before = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
Object.assign(globalThis, globals);
afterAll(() => {
  for (const [key, value] of before) {
    delete (globalThis as Record<string, unknown>)[key];
    if (value) Object.defineProperty(globalThis, key, value);
  }
});
const store = await import("../src/store.ts");
const { enterPrivateSpace, getState, inPrivateSpace, leavePrivateSpace, lockPrivateSpace, openAgent, reorderPinnedAgents, saveAgent, unlockPrivateSpace, updatePreferences } = store;
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const inside = () => inPrivateSpace(getState());

test("one passcode opens every private Skish, and leaving locks them all", async () => {
  preferences = { ...getState().preferences };
  // Unlocking loads the Skishes and the space, as the page does when it starts.
  await unlockPrivateSpace("right");
  await lockPrivateSpace();
  openAgent("skishes");
  expect(inside()).toBe(false);
  enterPrivateSpace();
  expect(inside()).toBe(true);
  // The lock screen shows, and nothing opens yet.
  expect(getState().view.agentId).toBe("skishes");
  expect((await unlockPrivateSpace("wrong"))?.error).toBe("That passcode is wrong.");
  expect(spaceOpen()).toBe(false);
  expect(await unlockPrivateSpace("right")).toBeNull();
  expect(getState().view.agentId).toBe("diary");
  // Another private Skish is still in the space, and neither is remembered for the next visit.
  openAgent("ledger");
  await settle();
  expect(spaceOpen()).toBe(true);
  expect(localStorage.getItem("skishes.agent")).toBe("skishes");

  leavePrivateSpace();
  await settle();
  expect(spaceOpen()).toBe(false);
  expect(inside()).toBe(false);
  expect(getState().view.agentId).toBe("skishes");
  expect(location.pathname).toBe("/");
});

test("opening another Skish leaves the space and locks it", async () => {
  enterPrivateSpace();
  await unlockPrivateSpace("right");
  openAgent("skishes");
  await settle();
  expect(spaceOpen()).toBe(false);
  expect(inside()).toBe(false);
});

test("going in from the You page opens the space, not the You page", async () => {
  store.openYou();
  enterPrivateSpace();
  expect(inside()).toBe(true);
  expect(getState().view.page.kind).toBe("feed");
  leavePrivateSpace();
  await settle();
});

test("a space that locks leaves the screen", async () => {
  enterPrivateSpace();
  await unlockPrivateSpace("right");
  await lockPrivateSpace();
  await settle();
  expect(inside()).toBe(false);
  expect(getState().view.agentId).toBe("skishes");
});

test("a Skish made in the open space is private, and one made outside is not", async () => {
  enterPrivateSpace();
  await unlockPrivateSpace("right");
  await saveAgent(null, { name: "New" });
  leavePrivateSpace();
  await settle();
  await saveAgent(null, { name: "Plain" });
  expect(created).toMatchObject([{ name: "New", private: true }, { name: "Plain" }]);
  expect(created[1]).not.toHaveProperty("private");
});

test("reordering the pins that show keeps the hidden ones", async () => {
  await updatePreferences({ pinnedAgents: ["diary", "skishes", "gone"] });
  await reorderPinnedAgents(["skishes"]);
  expect(getState().preferences.pinnedAgents).toEqual(["skishes", "diary"]);
});

// Runs the web app's store against a scripted host in a minimal browser stand-in, then prints
// what it requested and the state it ended with. loading.test.ts runs it in its own process,
// so the browser globals that it sets never reach other test files.
//
// Scenarios:
// - startup: the page opens on /t/t1, and the event stream says "ready".
// - stale: the same, except the first response for the thread list and for the thread is
//   slow and holds older data. While they wait, the stream reconnects and says "ready" again.
// - arrived: while the first response for the thread is on its way, a new answer starts, streams,
//   and finishes. The response was made before the answer, so it leaves the answer out.
// - streaming: an answer streams in pieces, the thread loads again in the middle, and more follows.
// - mcp-signout: the owner session changes while previous MCP requests are still in flight.
// - private: one of three Skishes is private and closed, and another locks on the host before the
//   page hears of it. The page asks for every Skish's apps, and then the second one shows as closed.
// - private-relock: a private Skish that is open locks itself after its apps have loaded.
// - arrive-root, arrive-thread, arrive-private: the page loads while this session has the private space
//   open, at the root address, at another Skish's thread, or at a private Skish's thread. The stream then
//   reconnects while the space is open again.

import { DEFAULT_PREFERENCES } from "@skishes/protocol";

const scenario = process.argv[2] ?? "startup";
const SLOW_MS = 150;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const storage = new Map<string, string>();
Object.assign(globalThis, {
  location: { origin: "http://skishes.test", pathname: scenario === "arrive-root" ? "/" : "/t/t1", search: "", replace() {} },
  history: { pushState() {}, replaceState() {} },
  localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  },
  document: {
    visibilityState: "hidden",
    addEventListener() {},
    documentElement: { dataset: {}, style: {} },
    querySelector: () => null,
    createElement: () => ({}),
    head: { append() {} },
  },
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  addEventListener() {},
});
Object.assign(globalThis, { window: globalThis });

const encoder = new TextEncoder();
let stream: ReadableStreamDefaultController<Uint8Array> | null = null;
const sendEvent = (event: unknown) => stream?.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));

const thread = (title: string) => ({
  id: "t1",
  title,
  agentId: scenario === "arrive-private" ? "diary" : "default",
  harness: "fake",
  model: null,
  effort: null,
  fast: false,
  source: "chat",
  taskId: null,
  settledAt: null,
  status: "idle",
  runningSince: null,
  createdAt: 1,
  updatedAt: 1,
});
const message = (text: string) => ({
  id: "m1",
  threadId: "t1",
  role: "assistant",
  text,
  activities: [],
  attachments: [],
  status: "complete",
  createdAt: 1,
});
const answer = (text: string, status: string) => ({ ...message(text), id: "m2", status, createdAt: 2 });
const delta = (text: string) => ({ type: "message.delta", threadId: "t1", messageId: "m2", text });
const json = (body: unknown) => Response.json(body);
const releaseMcp = Promise.withResolvers<void>();
let switchedAccount = false;

const arriving = scenario.startsWith("arrive-");
let spaceOpen = arriving;

const requests: Record<string, number> = {};
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : input.toString());
  const key = `${init?.method ?? "GET"} ${url.pathname}`;
  const count = (requests[key] = (requests[key] ?? 0) + 1);
  const old = (scenario === "stale" || scenario === "arrived") && count === 1;
  switch (url.pathname) {
    case "/api/auth/status":
      return json({
        streamScope: switchedAccount ? "scope-2" : "scope-1",
        authRequired: false,
        authenticated: true,
        ownerHasPassword: false,
        person: switchedAccount
          ? { id: "member", username: "member", name: "Member", role: "member", hasPassword: true, createdAt: 1, updatedAt: 1 }
          : { id: "default", username: "owner", name: "Owner", role: "owner", hasPassword: false, createdAt: 1, updatedAt: 1 },
      });
    case "/api/events":
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            stream = controller;
            sendEvent({ type: "ready" });
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    case "/api/threads":
      if (old) await sleep(SLOW_MS);
      return json([thread(old ? "Older title" : "Newer title")]);
    case "/api/threads/t1":
      if (scenario === "streaming" && count > 1) return json({ thread: thread("Newer title"), messages: [message("newer text"), answer("One two", "streaming")] });
      if (old) await sleep(SLOW_MS);
      return json({ thread: thread(old ? "Older title" : "Newer title"), messages: [message(old ? "older text" : "newer text")] });
    case "/api/harnesses":
      return json([]);
    case "/api/agents":
      if (scenario === "private") {
        return json([{ id: "default" }, { id: "closed", locked: true, unlocked: false }, { id: "relocked", locked: true, unlocked: count === 1 }]);
      }
      if (scenario === "private-relock") return json([{ id: "default" }, { id: "relocked", locked: true, unlocked: count === 1 }]);
      if (arriving) return json([{ id: "default" }, { id: "diary", locked: true, unlocked: spaceOpen }]);
      return json([]);
    case "/api/private-space":
      return json(arriving ? { strength: "strong", passcodeChangedAt: 1, recoveryKeyMadeAt: 1, retryAt: null, passkeys: [], open: spaceOpen } : null);
    case "/api/private-space/lock":
      spaceOpen = false;
      return new Response(null, { status: 204 });
    case "/api/unlocks/presence":
      return new Response(null, { status: 204 });
    case "/api/agents/default/apps":
      return json([]);
    case "/api/agents/closed/apps":
    case "/api/agents/relocked/apps":
      if (scenario === "private-relock") return json([]);
      return Response.json({ error: "This Skish is locked. Unlock it with its passcode first.", locked: true }, { status: 423 });
    case "/api/skills":
    case "/api/emoji":
      return json([]);
    case "/api/preferences":
      return json(DEFAULT_PREFERENCES);
    case "/api/integrations":
      return json({ google: { connected: false, services: [] } });
    case "/api/integrations/mcp":
      if (init?.method === "PATCH" || count > 1) await releaseMcp.promise;
      return json({
        hostEnabled: true,
        personEnabled: true,
        connections: [{ id: "private", name: "Owner service", endpoint: "https://service.test/mcp", authenticated: true, tools: [] }],
      });
    case "/api/agents/default/mcp":
      if (count > 1) await releaseMcp.promise;
      return json([{ connectionId: "private", tools: ["search"] }]);
    case "/api/people":
      if (switchedAccount) return Response.json({ error: "Session changed." }, { status: 401 });
      return json([]);
  }
  return Response.json({ error: `No route for ${key}` }, { status: 404 });
}) as typeof fetch;

const { getState, loadAllApps, loadMcpGrants, loadMcpSettings, loadPeople, loadThread, saveMcpHostAccess } = await import("../../src/store.ts");

if (scenario === "stale") {
  await sleep(SLOW_MS / 3);
  // The stream dropped and came back: the store reconciles with a fresh load.
  sendEvent({ type: "ready" });
}
if (scenario === "arrived") {
  await sleep(SLOW_MS / 3);
  sendEvent({ type: "message.created", message: answer("", "streaming") });
  sendEvent(delta("The answer"));
  sendEvent({ type: "message.completed", message: answer("The answer.", "complete") });
}
if (scenario === "streaming") {
  await sleep(SLOW_MS / 3);
  sendEvent({ type: "message.created", message: answer("", "streaming") });
  sendEvent(delta("One"));
  sendEvent(delta(" two"));
  await sleep(0);
  // The host made this copy after both pieces, so they must not be added to it again.
  await loadThread("t1");
  sendEvent(delta(" three"));
  sendEvent(delta(" four"));
}
if (scenario === "mcp-signout") {
  await sleep(SLOW_MS / 3);
  await Promise.all([loadMcpSettings(), loadMcpGrants("default")]);
  if (!getState().mcpSettings?.connections.length || !getState().mcpGrants.default?.length) {
    throw new Error("The owner must start with MCP settings and a grant loaded.");
  }
  const delayed = [loadMcpSettings(), loadMcpGrants("default"), saveMcpHostAccess(false)];
  switchedAccount = true;
  await loadPeople();
  await sleep(SLOW_MS / 3);
  releaseMcp.resolve();
  await Promise.all(delayed);
}
if (arriving) {
  await sleep(SLOW_MS);
  spaceOpen = true;
  sendEvent({ type: "ready" });
}
let appsBefore: string[] = [];
if (scenario === "private" || scenario === "private-relock") {
  await sleep(SLOW_MS / 3);
  await loadAllApps();
  appsBefore = Object.keys(getState().apps);
  sendEvent({ type: "agents.changed" });
  await sleep(SLOW_MS / 3);
  await loadAllApps();
}
await sleep(SLOW_MS * 2);

const state = getState();
console.log(
  JSON.stringify({
    requests,
    threads: state.threads.map((t) => t.title),
    messages: state.messages.t1?.map((m) => m.text) ?? null,
    connection: state.connection,
    error: state.error,
    appsBefore,
    apps: Object.keys(state.apps),
    authenticated: state.auth?.authenticated,
    mcpSettings: state.mcpSettings,
    mcpGrants: state.mcpGrants,
  }),
);
process.exit(0);

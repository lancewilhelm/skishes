// Runs the web app's store against a scripted host in a minimal browser stand-in, then prints
// what it requested and the state it ended with. loading.test.ts runs it in its own process,
// so the browser globals that it sets never reach other test files.
//
// Scenarios:
// - startup: the page opens on /t/t1, and the event stream says "ready".
// - stale: the same, except the first response for the thread list and for the thread is
//   slow and holds older data. While they wait, the stream reconnects and says "ready" again.

import { DEFAULT_PREFERENCES } from "@staf/protocol";

const scenario = process.argv[2] ?? "startup";
const SLOW_MS = 150;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const storage = new Map<string, string>();
Object.assign(globalThis, {
  location: { origin: "http://staf.test", pathname: "/t/t1", search: "", replace() {} },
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
  agentId: "default",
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
const json = (body: unknown) => Response.json(body);

const requests: Record<string, number> = {};
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : input.toString());
  const key = `${init?.method ?? "GET"} ${url.pathname}`;
  const count = (requests[key] = (requests[key] ?? 0) + 1);
  const old = scenario === "stale" && count === 1;
  switch (url.pathname) {
    case "/api/auth/status":
      return json({
        streamScope: "scope-1",
        authRequired: false,
        authenticated: true,
        ownerHasPassword: false,
        person: { id: "default", username: "owner", name: "Owner", role: "owner", hasPassword: false, createdAt: 1, updatedAt: 1 },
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
      if (old) await sleep(SLOW_MS);
      return json({ thread: thread(old ? "Older title" : "Newer title"), messages: [message(old ? "older text" : "newer text")] });
    case "/api/health":
      return json({ version: "test", harnesses: [] });
    case "/api/agents":
      return json([]);
    case "/api/preferences":
      return json(DEFAULT_PREFERENCES);
    case "/api/integrations":
      return json({ gmail: { connected: false } });
    case "/api/people":
      return json([]);
  }
  return Response.json({ error: `No route for ${key}` }, { status: 404 });
}) as typeof fetch;

const { getState } = await import("../../src/store.ts");

if (scenario === "stale") {
  await sleep(SLOW_MS / 3);
  // The stream dropped and came back: the store reconciles with a fresh load.
  sendEvent({ type: "ready" });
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
  }),
);
process.exit(0);

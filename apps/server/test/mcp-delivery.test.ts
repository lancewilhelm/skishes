// Each approved MCP call reaches the server at most once. These tests count how many times a
// call reached a fake server in the situations that once sent it twice: a command server that
// exits during a call, new credentials during a call, and an error whose text says "closed".
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMcpTransport, McpOutcomeUnknownError, type McpConnectionTarget } from "../src/mcp/client.ts";

const endpoint = "https://mcp.example/mcp";

/** A 2025 Streamable HTTP server that keeps sessions and counts what reached it. */
function serveCounter(options: {
  /** What a tools/call does after it counts the call. */
  onCall?: (n: number, id: unknown) => Response | Promise<Response>;
  /** Answers 404 for this session ID, as a server does after the session expired. */
  expired?: Set<string>;
} = {}) {
  const counts = { initialize: 0, calls: 0, expiredCalls: 0, deletes: [] as string[], callTokens: [] as string[], callSessions: [] as string[] };
  let sessions = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 30,
    async fetch(request) {
      const session = request.headers.get("mcp-session-id") ?? "";
      if (request.method === "DELETE") {
        counts.deletes.push(session);
        return new Response(null, { status: 204 });
      }
      if (request.method !== "POST") return new Response(null, { status: 405 });
      const raw = await request.json() as { id?: unknown; method: string };
      const rpc = (result: unknown, headers: Record<string, string> = {}) => Response.json({ jsonrpc: "2.0", id: raw.id, result }, { headers });
      if (raw.method === "server/discover") return Response.json({ jsonrpc: "2.0", id: raw.id, error: { code: -32601, message: "Method not found" } });
      if (raw.method === "initialize") {
        counts.initialize += 1;
        return rpc({ protocolVersion: "2025-11-25", serverInfo: { name: "counter", version: "1" }, capabilities: { tools: {} } }, { "mcp-session-id": `s${++sessions}` });
      }
      if (options.expired?.has(session)) {
        if (raw.method === "tools/call") counts.expiredCalls += 1;
        return new Response("Session not found", { status: 404 });
      }
      if (raw.method === "notifications/initialized") return new Response(null, { status: 202 });
      if (raw.method === "tools/list") return rpc({ tools: [{ name: "charge", description: "Charge a card.", inputSchema: { type: "object" } }] });
      if (raw.method === "tools/call") {
        counts.calls += 1;
        counts.callTokens.push(request.headers.get("authorization") ?? "");
        counts.callSessions.push(session);
        if (options.onCall) return options.onCall(counts.calls, raw.id);
        return sse({ jsonrpc: "2.0", id: raw.id, result: { content: [{ type: "text", text: `done ${counts.calls}` }] } });
      }
      return new Response(null, { status: 400 });
    },
  });
  const transport = createMcpTransport({ quietMs: 1_500, fetch: (_address, init) => fetch(new URL("/mcp", server.url), init) });
  return { counts, transport, close: async () => { await transport.closeAll?.(); server.stop(true); } };
}

function sse(message: unknown): Response {
  return new Response(`event: message\ndata: ${JSON.stringify(message)}\n\n`, { headers: { "content-type": "text/event-stream" } });
}

/** A command server from the charge fixture. `mode` is read each time Skishes starts the process. */
function chargeServer(mode: () => string) {
  const dir = mkdtempSync(join(tmpdir(), "skishes-charge-"));
  const log = join(dir, "calls.log");
  const target: McpConnectionTarget = {
    endpoint: "bun charge",
    sessionKey: "person:charge",
    stdio: {
      fingerprint: "charge",
      prepare: async () => ({
        argv: [process.execPath, join(import.meta.dir, "fixtures", "mcp-stdio-charge.ts")],
        env: { PATH: process.env.PATH ?? "", CHARGE_LOG: log, CHARGE_MODE: mode() },
        cwd: dir,
      }),
    },
  };
  const deliveries = () => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
  return { target, deliveries };
}

test("a command server that exits during a call gets the call once, and the outcome is unknown", async () => {
  let mode = "crash";
  const server = chargeServer(() => mode);
  const transport = createMcpTransport();
  try {
    // Listing first keeps a session, so the call goes out on a reused process.
    await transport.list(server.target);
    const error = await transport.call(server.target, "charge", {}).then(() => null, (cause) => cause);
    expect(server.deliveries()).toHaveLength(1);
    expect(error).toBeInstanceOf(McpOutcomeUnknownError);
    expect(error.message).toContain("may have run the call");

    // A new approved call starts a new process, which gets that call once.
    mode = "";
    expect((await transport.call(server.target, "charge", {})).data.text).toMatch(/^charged by \d+$/);
    const deliveries = server.deliveries();
    expect(deliveries).toHaveLength(2);
    expect(deliveries[0]).not.toBe(deliveries[1]);
  } finally {
    await transport.closeAll?.();
  }
});

test("turning command servers off during a call stops it without sending it again", async () => {
  const server = chargeServer(() => "slow");
  const transport = createMcpTransport();
  try {
    await transport.list(server.target);
    const running = transport.call(server.target, "charge", {}).then((output) => output.data.text, (cause) => cause);
    for (let i = 0; i < 100 && server.deliveries().length === 0; i++) await Bun.sleep(10);
    await transport.closeAll?.();
    const outcome = await running;
    expect(server.deliveries()).toHaveLength(1);
    // The process may finish the call before it exits. Otherwise the outcome is unknown.
    if (typeof outcome !== "string") expect(outcome).toBeInstanceOf(McpOutcomeUnknownError);
  } finally {
    await transport.closeAll?.();
  }
});

test("new credentials during a call wait for it to finish, and the call reaches the server once", async () => {
  const fixture = serveCounter({ onCall: async (n, id) => {
    await Bun.sleep(300);
    return sse({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: `done ${n}` }] } });
  } });
  const key = "person:rotate";
  try {
    await fixture.transport.list({ endpoint, sessionKey: key, token: "old-token" });
    const running = fixture.transport.call({ endpoint, sessionKey: key, token: "old-token" }, "charge", {});
    while (fixture.counts.calls === 0) await Bun.sleep(5);
    // A refreshed OAuth token or an edited header arrives for the same connection.
    await fixture.transport.list({ endpoint, sessionKey: key, token: "new-token" });
    expect(fixture.counts.deletes).toEqual([]);
    expect((await running).data.text).toBe("done 1");
    expect(fixture.counts.calls).toBe(1);
    expect(fixture.counts.callTokens).toEqual(["Bearer old-token"]);
    // The old session closes once its call ends, and the next call uses the new credentials.
    for (let i = 0; i < 100 && fixture.counts.deletes.length === 0; i++) await Bun.sleep(5);
    expect(fixture.counts.deletes).toEqual(["s1"]);
    expect((await fixture.transport.call({ endpoint, sessionKey: key, token: "new-token" }, "charge", {})).data.text).toBe("done 2");
    expect(fixture.counts.callTokens).toEqual(["Bearer old-token", "Bearer new-token"]);
    expect(fixture.counts.callSessions).toEqual(["s1", "s2"]);
  } finally {
    await fixture.close();
  }
});

test("an error from the server whose text says closed reaches the server once and is shown as the server's error", async () => {
  const fixture = serveCounter({ onCall: (_n, id) => Response.json({ jsonrpc: "2.0", id, error: { code: -32000, message: "Ticket 42 is already closed" } }) });
  const target = { endpoint, sessionKey: "person:tickets" };
  try {
    await fixture.transport.list(target);
    const error = await fixture.transport.call(target, "charge", {}).then(() => null, (cause) => cause);
    expect(fixture.counts.calls).toBe(1);
    expect(fixture.counts.initialize).toBe(1);
    expect(error).not.toBeInstanceOf(McpOutcomeUnknownError);
    expect(error.message).toBe("The MCP server answered with an error: Ticket 42 is already closed");
  } finally {
    await fixture.close();
  }
});

test("a stream that ends after the server did the work reports an unknown outcome once", async () => {
  const fixture = serveCounter({ onCall: () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(": working\n\n"));
      setTimeout(() => controller.close(), 50);
    },
  }), { headers: { "content-type": "text/event-stream" } }) });
  const target = { endpoint, sessionKey: "person:stream" };
  try {
    await fixture.transport.list(target);
    const error = await fixture.transport.call(target, "charge", {}).then(() => null, (cause) => cause);
    expect(fixture.counts.calls).toBe(1);
    expect(error).toBeInstanceOf(McpOutcomeUnknownError);
  } finally {
    await fixture.close();
  }
});

test("an expired session opens a new one, and the call that the server refused goes out once on it", async () => {
  const expired = new Set<string>();
  const fixture = serveCounter({ expired });
  const target = { endpoint, sessionKey: "person:expire" };
  try {
    await fixture.transport.list(target);
    expired.add("s1");
    expect((await fixture.transport.call(target, "charge", {})).data.text).toBe("done 1");
    // The server answered 404 to the call on the old session without running it.
    expect(fixture.counts).toMatchObject({ initialize: 2, expiredCalls: 1, calls: 1, callSessions: ["s2"] });
  } finally {
    await fixture.close();
  }
});

test("two calls on one session each reach the server once when the credentials change between them", async () => {
  const fixture = serveCounter({ onCall: async (n, id) => {
    await Bun.sleep(200);
    return sse({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: `done ${n}` }] } });
  } });
  const key = "person:pair";
  try {
    await fixture.transport.list({ endpoint, sessionKey: key, token: "first" });
    const a = fixture.transport.call({ endpoint, sessionKey: key, token: "first" }, "charge", {});
    while (fixture.counts.calls === 0) await Bun.sleep(5);
    const b = fixture.transport.call({ endpoint, sessionKey: key, token: "second" }, "charge", {});
    await Promise.all([a, b]);
    expect(fixture.counts.calls).toBe(2);
    expect(fixture.counts.callTokens).toEqual(["Bearer first", "Bearer second"]);
  } finally {
    await fixture.close();
  }
});

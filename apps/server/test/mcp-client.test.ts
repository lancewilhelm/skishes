import { expect, test } from "bun:test";
import { join } from "node:path";
import { resolvePublicAddress } from "../src/command-proxy.ts";
import { createMcpTransport, McpClientError, validateMcpEndpoint, validateMcpHeaders } from "../src/mcp/client.ts";

const endpoint = "https://mcp.example/mcp";
const fixtureToken = "test-account-token";
const target = { endpoint, token: fixtureToken };
const serverInfo = { name: "fixture", version: "1.0.0" };
const schema = {
  type: "object",
  properties: { account: { type: "string", "x-mcp-header": "account" } },
};
const firstTool = { name: "account", description: "Find an account", inputSchema: schema };
const secondTool = { name: "find", description: "Search results", inputSchema: { type: "object" } };

function serveFixture(options: {
  era?: "legacy" | "modern";
  override?: (request: Request, method: string, id: unknown) => Response | Promise<Response> | undefined;
} = {}) {
  const requests: Array<{ method: string; token: string | null; session: string | null; account: string | null }> = [];
  const modern = options.era !== "legacy";
  const metadata = modern ? { resultType: "complete", _meta: { "io.modelcontextprotocol/serverInfo": serverInfo } } : {};
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const session = request.headers.get("mcp-session-id");
      const token = request.headers.get("authorization");
      if (request.method !== "POST") {
        requests.push({ method: request.method, session, token, account: null });
        return new Response(null, { status: request.method === "DELETE" ? 204 : 405 });
      }
      const raw: unknown = await request.json();
      if (!raw || typeof raw !== "object" || !("method" in raw) || typeof raw.method !== "string") {
        return new Response(null, { status: 400 });
      }
      const id = "id" in raw ? raw.id : null;
      const method = raw.method;
      requests.push({ method, session, token, account: request.headers.get("mcp-param-account") });
      const override = options.override?.(request, method, id);
      if (override) return override;
      const rpc = (result: Record<string, unknown>) => ({ jsonrpc: "2.0", id, result: { ...result, ...metadata } });
      if (method === "server/discover") {
        return modern
          ? Response.json(rpc({ supportedVersions: ["2026-07-28"], capabilities: { tools: {} }, ttlMs: 0, cacheScope: "private" }))
          : Response.json({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
      }
      if (method === "initialize") {
        return Response.json(rpc({ protocolVersion: "2025-11-25", serverInfo, capabilities: { tools: {} } }), {
          headers: { "mcp-session-id": "legacy-session" },
        });
      }
      if (method === "notifications/initialized") return new Response(null, { status: 202 });
      if (method === "tools/list") {
        const params = "params" in raw ? raw.params : undefined;
        const tools = params && typeof params === "object" && "cursor" in params
          ? { tools: [secondTool] }
          : { tools: [firstTool], nextCursor: "next" };
        return Response.json(rpc({ ...tools, ...(modern ? { ttlMs: 0, cacheScope: "private" } : {}) }));
      }
      if (method === "tools/call") {
        const result = rpc({
          content: [
            { type: "text", text: "Fixture result" },
            { type: "resource_link", name: "notes", uri: "https://mcp.example/notes" },
          ],
          structuredContent: { account: "test" },
        });
        return new Response(`event: message\ndata: ${JSON.stringify(result)}\n\n`, {
          headers: { "content-type": "text/event-stream" },
        });
      }
      return new Response(null, { status: 400 });
    },
  });
  const transport = createMcpTransport({ fetch: (address, init) => {
    expect(String(address)).toBe(endpoint);
    return fetch(new URL("/mcp", server.url), init);
  } });
  return { transport, requests, close: () => server.stop(true) };
}

for (const era of ["modern", "legacy"] as const) {
  test(`lists paginated tools and calls once over ${era} Streamable HTTP`, async () => {
    const fixture = serveFixture({ era });
    try {
      const tools = await fixture.transport.list(target);
      expect(tools).toEqual([firstTool, secondTool]);
      const result = await fixture.transport.call(target, "account", { account: "test" }, tools[0]?.inputSchema);
      expect(result).toEqual({ isError: false, data: {
        text: "Fixture result\n[Resource link] notes: https://mcp.example/notes", structuredContent: { account: "test" },
      } });
      const calls = fixture.requests.filter(({ method }) => method === "tools/call");
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({ token: `Bearer ${fixtureToken}`,
        session: era === "legacy" ? "legacy-session" : null,
        account: era === "modern" ? "test" : null,
      });
      expect(fixture.requests.filter(({ method }) => method === "tools/list")).toHaveLength(2);
      if (era === "legacy") expect(fixture.requests.filter(({ method }) => method === "DELETE")).toHaveLength(2);
      else expect(fixture.requests.some(({ method }) => method === "initialize")).toBe(false);
    } finally {
      await fixture.close();
    }
  });
}

test("a protocol header mismatch cannot refresh or replay an approved call", async () => {
  const fixture = serveFixture({ override: (_request, method, id) => method === "tools/call"
    ? Response.json({ jsonrpc: "2.0", id, error: { code: -32020, message: `Header mismatch ${fixtureToken}` } }, { status: 400 })
    : undefined,
  });
  try {
    // The server answered with an error, which echoes the token, so Skishes shows neither.
    await expect(fixture.transport.call(target, "account", { account: "test" }, schema)).rejects.toMatchObject({
      message: "The MCP server returned private connection information.",
    });
    expect(fixture.requests.map(({ method }) => method)).toEqual(["server/discover", "tools/call"]);
  } finally {
    await fixture.close();
  }
});

test("an input-required response cannot replay an approved call", async () => {
  const fixture = serveFixture({ override: (_request, method, id) => method === "tools/call"
    ? Response.json({ jsonrpc: "2.0", id, result: { resultType: "input_required", requestState: "new-attempt" } })
    : undefined,
  });
  try {
    await expect(fixture.transport.call(target, "account", {})).rejects.toBeInstanceOf(McpClientError);
    expect(fixture.requests.map(({ method }) => method)).toEqual(["server/discover", "tools/call"]);
  } finally {
    await fixture.close();
  }
});

test("a revocation during negotiation stops the next request", async () => {
  const revoked = new McpClientError("Access paused.", 403);
  const fixture = serveFixture();
  try {
    await expect(fixture.transport.call({ ...target, beforeSend() {
      if (fixture.requests.length > 0) throw revoked;
    } }, "account", {})).rejects.toBe(revoked);
    expect(fixture.requests.map(({ method }) => method)).toEqual(["server/discover"]);
  } finally {
    await fixture.close();
  }
});

test("rejects redirects and suppresses response bodies that echo a token", async () => {
  const redirect = serveFixture({ override: () => Response.redirect("https://different.example/mcp", 307) });
  const echo = serveFixture({ override: (_request, method, id) => method === "tools/call"
    ? Response.json({ jsonrpc: "2.0", id, result: { resultType: "complete", isError: true, content: [{ type: "text", text: fixtureToken }] } })
    : undefined,
  });
  try {
    await expect(redirect.transport.list(target)).rejects.toMatchObject({ message: "The MCP endpoint redirects. Use its final URL." });
    expect(redirect.requests).toHaveLength(1);
    await expect(echo.transport.call(target, "account", {})).rejects.toMatchObject({ message: "The MCP server returned private connection information." });
  } finally {
    await Promise.all([redirect.close(), echo.close()]);
  }
});

test("reports tool and authentication errors without using the server's HTTP body", async () => {
  const denied = serveFixture({ override: () => new Response(fixtureToken, { status: 401 }) });
  const toolError = serveFixture({ override: (_request, method, id) => method === "tools/call"
    ? Response.json({ jsonrpc: "2.0", id, result: { resultType: "complete", isError: true, content: [{ type: "text", text: "Not found" }] } })
    : undefined,
  });
  try {
    await expect(denied.transport.list(target)).rejects.toMatchObject({
      status: 401, message: "The MCP server requires a valid bearer token.",
    });
    expect(denied.requests.filter(({ method }) => method === "tools/list")).toHaveLength(0);
    expect(await toolError.transport.call(target, "account", {})).toEqual({ isError: true, data: { text: "Not found" } });
  } finally {
    await Promise.all([denied.close(), toolError.close()]);
  }
});

test("bounds remote response size and tool output size", async () => {
  const oversizedResponse = serveFixture({ override: () => new Response("x".repeat(24 * 1024 * 1024 + 1)) });
  const answering = (length: number) => serveFixture({ override: (_request, method, id) => method === "tools/call"
    ? Response.json({ jsonrpc: "2.0", id, result: { resultType: "complete", content: [{ type: "text", text: "x".repeat(length) }] } })
    : undefined,
  });
  const oversizedOutput = answering(256 * 1024);
  const largeOutput = answering(250 * 1024);
  try {
    await expect(oversizedResponse.transport.list(target)).rejects.toMatchObject({ message: "The MCP server response is too large." });
    await expect(oversizedOutput.transport.call(target, "account", {})).rejects.toMatchObject({ message: "The MCP tool result is too large to show." });
    expect(JSON.stringify(await largeOutput.transport.call(target, "account", {})).length).toBeGreaterThan(250 * 1024);
    // Arguments stop at the size of one request, before anything reaches the server.
    await expect(largeOutput.transport.call(target, "account", { text: "x".repeat(128 * 1024) })).rejects.toMatchObject({ message: "The MCP request is too large to send." });
  } finally {
    await Promise.all([oversizedResponse.close(), oversizedOutput.close(), largeOutput.close()]);
  }
});

test("cancellation stops the connection without replaying a call that reached the server", async () => {
  const controller = new AbortController();
  const fixture = serveFixture({ override: (_request, method) => {
    if (method === "tools/call") controller.abort();
    return undefined;
  } });
  try {
    await expect(fixture.transport.call({ ...target, signal: controller.signal }, "account", {})).rejects.toMatchObject({
      name: "McpOutcomeUnknownError", status: 504, message: expect.stringContaining("The MCP call was cancelled after Skishes sent it."),
    });
    expect(fixture.requests.filter(({ method }) => method === "tools/call")).toHaveLength(1);
  } finally {
    await fixture.close();
  }
});

test("accepts only HTTPS endpoint URLs and excludes private addresses from the default dialer", async () => {
  expect(validateMcpEndpoint("HTTPS://mcp.example:443/mcp")).toBe(endpoint);
  for (const invalid of ["'", "http://mcp.example/mcp", "https://user:secret@mcp.example/mcp", `${endpoint}?token=test`, `${endpoint}#fragment`]) {
    expect(() => validateMcpEndpoint(invalid)).toThrow(McpClientError);
  }
  for (const address of ["127.0.0.1", "192.168.1.2", "[fd00::1]", "[::ffff:127.0.0.1]"]) {
    await expect(resolvePublicAddress(new URL(`https://${address}/mcp`))).rejects.toThrow();
  }
  await expect(createMcpTransport().list({ endpoint: "https://127.0.0.1/mcp" })).rejects.toBeInstanceOf(McpClientError);
});

function serveLocalServer() {
  const seen: Array<{ method: string; apiKey: string | null; userAgent: string | null }> = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (request.method !== "POST") return new Response(null, { status: 405 });
      const message = await request.json() as { id?: unknown; method: string };
      seen.push({ method: message.method, apiKey: request.headers.get("x-api-key"), userAgent: request.headers.get("user-agent") });
      const reply = (result: Record<string, unknown>) => Response.json({ jsonrpc: "2.0", id: message.id ?? null, result: {
        ...result, resultType: "complete", _meta: { "io.modelcontextprotocol/serverInfo": serverInfo } } });
      if (message.method === "server/discover") return reply({ supportedVersions: ["2026-07-28"], capabilities: { tools: {} }, ttlMs: 0, cacheScope: "private" });
      if (message.method === "tools/list") return reply({ tools: [secondTool], ttlMs: 0, cacheScope: "private" });
      return Response.json({ jsonrpc: "2.0", id: message.id ?? null, error: { code: -32601, message: "Method not found." } });
    },
  });
  return { seen, endpoint: `http://127.0.0.1:${server.port}/mcp`, close: () => server.stop(true) };
}

test("local servers need the host owner's permission and then work over plain HTTP", async () => {
  const local = serveLocalServer();
  try {
    const transport = createMcpTransport();
    expect(() => validateMcpEndpoint(local.endpoint)).toThrow("Enter an HTTPS MCP URL");
    await expect(transport.list({ endpoint: local.endpoint })).rejects.toMatchObject({ status: 400 });
    const httpsLocal = local.endpoint.replace("http:", "https:");
    await expect(transport.list({ endpoint: httpsLocal })).rejects.toMatchObject({ message: "The MCP endpoint must resolve to a reachable public address." });
    expect(local.seen).toEqual([]);

    const tools = await transport.list({ endpoint: local.endpoint, allowLocal: true, headers: { "X-API-Key": "local-key" } });
    expect(tools.map(({ name }) => name)).toEqual(["find"]);
    expect(local.seen.every(({ apiKey }) => apiKey === "local-key")).toBe(true);
    // Strava's server answers 403 to a request without a user agent.
    expect(local.seen.every(({ userAgent }) => userAgent === "skishes")).toBe(true);
    // Plain HTTP must stay on this computer, a private network, or Tailscale.
    await expect(transport.list({ endpoint: "http://1.1.1.1/mcp", allowLocal: true }))
      .rejects.toMatchObject({ message: "A plain HTTP MCP URL must reach this computer, a private network, or Tailscale." });
  } finally {
    await local.close();
  }
});

test("custom headers reject protocol headers, duplicates, and an Authorization header next to a token", () => {
  expect(validateMcpHeaders([{ name: "X-API-Key", value: " key " }], false)).toEqual({ "X-API-Key": "key" });
  for (const [headers, token, message] of [
    [[{ name: "Host", value: "x" }], false, "Skishes sets the Host header itself."],
    [[{ name: "Mcp-Session-Id", value: "x" }], false, "Skishes sets the Mcp-Session-Id header itself."],
    [[{ name: "Authorization", value: "Token x" }], true, "Use either an access token or an Authorization header, not both."],
    [[{ name: "X-Key", value: "a" }, { name: "x-key", value: "b" }], false, "Add the x-key header once."],
    [[{ name: "X Key", value: "a" }], false, "Header names use letters, digits, and dashes, up to 64 characters."],
    [[{ name: "X-Key", value: "a\r\nInjected: 1" }], false, "Enter a value for X-Key of up to 4 KB on one line."],
  ] as const) {
    expect(() => validateMcpHeaders([...headers], token)).toThrow(message);
  }
  expect(() => validateMcpHeaders(Array.from({ length: 9 }, (_, index) => ({ name: `X-${index}`, value: "v" })), false))
    .toThrow("Add at most eight custom headers.");
});

/** A 2025 server with sessions, which counts how often a client opens and ends one. */
function serveSessionServer(options: { expireAfterFirst?: boolean; result?: Record<string, unknown> } = {}) {
  const counts = { initialize: 0, deleted: 0, calls: 0 };
  let current = "";
  let expired = false;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (request.method === "DELETE") {
        counts.deleted += 1;
        return new Response(null, { status: 204 });
      }
      if (request.method !== "POST") return new Response(null, { status: 405 });
      const message = await request.json() as { id?: unknown; method: string };
      const id = message.id ?? null;
      const rpc = (result: Record<string, unknown>, headers: Record<string, string> = {}) =>
        Response.json({ jsonrpc: "2.0", id, result }, { headers });
      if (message.method === "server/discover") return Response.json({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
      if (message.method === "initialize") {
        counts.initialize += 1;
        current = `session-${counts.initialize}`;
        return rpc({ protocolVersion: "2025-11-25", serverInfo, capabilities: { tools: {} } }, { "mcp-session-id": current });
      }
      if (request.headers.get("mcp-session-id") !== current || expired) {
        expired = false;
        return new Response(null, { status: 404 });
      }
      if (message.method === "notifications/initialized") return new Response(null, { status: 202 });
      if (message.method === "tools/list") return rpc({ tools: [secondTool] });
      if (message.method === "tools/call") {
        counts.calls += 1;
        if (options.expireAfterFirst && counts.calls === 1) expired = true;
        return rpc(options.result ?? { content: [{ type: "text", text: "done" }] });
      }
      return new Response(null, { status: 400 });
    },
  });
  const transport = (idleMs?: number) => createMcpTransport({
    ...(idleMs ? { idleMs } : {}),
    fetch: (address, init) => fetch(new URL(new URL(String(address)).pathname, server.url), init),
  });
  return { counts, transport, close: () => server.stop(true) };
}

test("a session key keeps one session between requests and ends it after the idle time", async () => {
  const fixture = serveSessionServer();
  try {
    const once = fixture.transport();
    await once.list({ endpoint });
    await once.list({ endpoint });
    expect(fixture.counts).toMatchObject({ initialize: 2, deleted: 2 });

    const kept = fixture.transport(50);
    const keyed = { endpoint, sessionKey: "person:connection" };
    await kept.list(keyed);
    await kept.call(keyed, "find", {});
    await kept.list(keyed);
    expect(fixture.counts).toMatchObject({ initialize: 3, deleted: 2 });
    await Bun.sleep(150);
    expect(fixture.counts.deleted).toBe(3);
    // New credentials open a new session.
    await kept.list(keyed);
    await kept.list({ ...keyed, headers: { "X-Key": "other" } });
    expect(fixture.counts.initialize).toBe(5);
    await kept.closeAll?.();
  } finally {
    await fixture.close();
  }
});

test("an expired session on the server is opened again once", async () => {
  const fixture = serveSessionServer({ expireAfterFirst: true });
  try {
    const transport = fixture.transport();
    const keyed = { endpoint, sessionKey: "person:connection" };
    await transport.call(keyed, "find", {});
    expect((await transport.call(keyed, "find", {})).data).toEqual({ text: "done" });
    expect(fixture.counts).toMatchObject({ initialize: 2, calls: 2 });
    await transport.closeAll?.();
  } finally {
    await fixture.close();
  }
});

test("images, audio, and binary resources become attachments, and text resources stay text", async () => {
  const png = Buffer.from("fake-png-bytes").toString("base64");
  const fixture = serveSessionServer({ result: { content: [
    { type: "text", text: "Here is the chart." },
    { type: "image", data: png, mimeType: "image/png" },
    { type: "audio", data: Buffer.from("fake-audio").toString("base64"), mimeType: "audio/wav" },
    { type: "resource", resource: { uri: "file:///reports/q3.pdf", mimeType: "application/pdf", blob: Buffer.from("%PDF").toString("base64") } },
    { type: "resource", resource: { uri: "notes://today", text: "Buy milk." } },
  ] } });
  try {
    const result = await fixture.transport().call({ endpoint }, "find", {});
    expect(result.data).toEqual({ text: "Here is the chart.\n[Resource notes://today]\nBuy milk." });
    expect(result.attachments?.map(({ name, mimeType, bytes }) => [name, mimeType, Buffer.from(bytes).toString()])).toEqual([
      ["mcp-image-2.png", "image/png", "fake-png-bytes"],
      ["mcp-audio-3.wav", "audio/wav", "fake-audio"],
      ["q3.pdf", "application/pdf", "%PDF"],
    ]);
  } finally {
    await fixture.close();
  }
});

/** A 2024 server that speaks only HTTP+SSE: a GET stream that names a message URL. */
function serveSseServer() {
  const streams = new Map<string, ReadableStreamDefaultController<Uint8Array>>();
  const seen: string[] = [];
  const encoder = new TextEncoder();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(request) {
      const url = new URL(request.url);
      seen.push(`${request.method} ${url.pathname}`);
      if (url.pathname === "/mcp" && request.method === "GET") {
        const session = `sse-${streams.size + 1}`;
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            streams.set(session, controller);
            controller.enqueue(encoder.encode(`event: endpoint\ndata: /messages?sessionId=${session}\n\n`));
          },
        });
        return new Response(body, { headers: { "content-type": "text/event-stream" } });
      }
      if (url.pathname === "/mcp") return new Response(null, { status: 405 });
      if (url.pathname === "/messages" && request.method === "POST") {
        const stream = streams.get(url.searchParams.get("sessionId") ?? "");
        if (!stream) return new Response(null, { status: 404 });
        const message = await request.json() as { id?: unknown; method: string };
        const send = (result: Record<string, unknown>) =>
          stream.enqueue(encoder.encode(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: message.id, result })}\n\n`));
        if (message.method === "initialize") send({ protocolVersion: "2024-11-05", serverInfo, capabilities: { tools: {} } });
        if (message.method === "tools/list") send({ tools: [secondTool] });
        if (message.method === "server/discover") {
          stream.enqueue(encoder.encode(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } })}\n\n`));
        }
        return new Response(null, { status: 202 });
      }
      return new Response(null, { status: 404 });
    },
  });
  const transport = createMcpTransport({ fetch: (address, init) => {
    const url = new URL(String(address));
    expect(url.origin).toBe("https://mcp.example");
    return fetch(new URL(url.pathname + url.search, server.url), init);
  } });
  return { seen, transport, close: () => server.stop(true) };
}

test("a server that rejects Streamable HTTP is reached over the older SSE transport", async () => {
  const fixture = serveSseServer();
  try {
    let detected: string | undefined;
    const tools = await fixture.transport.list({ endpoint, detected: (kind) => { detected = kind; } });
    expect(tools.map(({ name }) => name)).toEqual(["find"]);
    expect(detected).toBe("sse");
    expect(fixture.seen[0]).toBe("POST /mcp");
    expect(fixture.seen).toContain("GET /mcp");
    fixture.seen.length = 0;
    await fixture.transport.list({ endpoint, transport: "sse" });
    expect(fixture.seen[0]).toBe("GET /mcp");
  } finally {
    await fixture.close();
  }
});

const stdioFixture = join(import.meta.dir, "fixtures", "mcp-stdio-server.ts");

test("a stdio server keeps one process per session and announces tool changes", async () => {
  const changed: string[] = [];
  let released = 0;
  const stderr: string[] = [];
  const transport = createMcpTransport({ idleMs: 100 });
  transport.onToolsChanged = (key) => changed.push(key);
  const target = {
    endpoint: "bun fixture",
    sessionKey: "person:stdio",
    stdio: {
      fingerprint: "fixture",
      prepare: async () => ({
        argv: [process.execPath, stdioFixture],
        env: { PATH: process.env.PATH ?? "", FIXTURE_SECRET: "stdio-secret" },
        cwd: import.meta.dir,
        onStderr: (text: string) => stderr.push(text),
        close: () => { released += 1; },
      }),
    },
  };
  try {
    expect((await transport.list(target)).map(({ name }) => name)).toEqual(["pid", "add_tool", "sign_up", "open_page"]);
    const first = (await transport.call(target, "pid", {})).data.text;
    const second = (await transport.call(target, "pid", {})).data.text;
    expect(first).toMatch(/^pid \d+$/);
    expect(second).toBe(first);
    await transport.call(target, "add_tool", {});
    for (let attempt = 0; attempt < 50 && !changed.length; attempt++) await Bun.sleep(20);
    expect(changed).toEqual(["person:stdio"]);
    expect(stderr.join("")).toContain("FIXTURE_SECRET=set");
    await Bun.sleep(250);
    expect(released).toBe(1);
    expect((await transport.call(target, "pid", {})).data.text).not.toBe(first);
  } finally {
    await transport.closeAll?.();
  }
  expect(released).toBe(2);
});

test("a modern server's input request reaches the call that asked, and the call clock waits for the person", async () => {
  const serverInfo = { name: "modern-input", version: "1" };
  const calls: Array<Record<string, unknown>> = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const message = await request.json() as { id?: unknown; method: string; params?: Record<string, unknown> };
      const reply = (result: Record<string, unknown>) => Response.json({ jsonrpc: "2.0", id: message.id ?? null, result: {
        resultType: "complete", ...result, _meta: { "io.modelcontextprotocol/serverInfo": serverInfo } } });
      if (message.method === "server/discover") return reply({ supportedVersions: ["2026-07-28"], capabilities: { tools: {} }, ttlMs: 0, cacheScope: "private" });
      if (message.method === "tools/call" && message.params?.name === "stall") {
        await Bun.sleep(400);
        return reply({ content: [{ type: "text", text: "late" }] });
      }
      if (message.method === "tools/call") {
        calls.push(message.params ?? {});
        const responses = message.params?.inputResponses as Record<string, { action: string; content?: unknown }> | undefined;
        if (!responses) {
          return reply({ resultType: "input_required", requestState: "state-1", inputRequests: { pick: { method: "elicitation/create", params: {
            mode: "form", message: "Pick a color.", requestedSchema: { type: "object", properties: { color: { type: "string", enum: ["red", "blue"] } }, required: ["color"] } } } } });
        }
        return reply({ content: [{ type: "text", text: `got ${JSON.stringify(responses.pick)}` }] });
      }
      return Response.json({ jsonrpc: "2.0", id: message.id ?? null, error: { code: -32601, message: "Method not found." } });
    },
  });
  try {
    const transport = createMcpTransport({ quietMs: 100 });
    const target = { endpoint: `http://127.0.0.1:${server.port}/mcp`, allowLocal: true, sessionKey: "person:modern" };
    const asked: unknown[] = [];
    const output = await transport.call(target, "paint", {}, undefined, {
      onElicit: async (request) => {
        asked.push(request);
        await Bun.sleep(300);
        return { action: "accept", content: { color: "blue" } };
      },
    });
    expect(asked).toEqual([{ kind: "form", message: "Pick a color.", fields: [
      { name: "color", label: "color", required: true, type: "choice", options: [{ value: "red", label: "red" }, { value: "blue", label: "blue" }] }] }]);
    expect(output.data.text).toBe('got {"action":"accept","content":{"color":"blue"}}');
    expect(calls[1]).toMatchObject({ requestState: "state-1" });
    // A call without a way to ask the person cancels the request.
    expect((await transport.call(target, "paint", {})).data.text).toBe('got {"action":"cancel"}');
    // A server that goes quiet without asking still times out, and the call may have run.
    await expect(transport.call(target, "stall", {})).rejects.toMatchObject({
      name: "McpOutcomeUnknownError", status: 504, message: expect.stringContaining("timed out before the server answered"),
    });
    await transport.closeAll?.();
  } finally {
    server.stop(true);
  }
});

test("accepts a broad server's tools and refuses definitions that are too many or too large", async () => {
  const schema = (bytes: number) => ({ type: "object", description: "x".repeat(bytes) });
  const catalogOf = async (sizes: number[], pageSize = sizes.length) => {
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
      const message = await request.json().catch(() => null) as { id?: number; method: string; params?: { cursor?: string } } | null;
      if (message?.id === undefined) return new Response(null, { status: 202 });
      const from = Number(message.params?.cursor ?? 0);
      const next = from + pageSize;
      const result = message.method === "initialize"
        ? { protocolVersion: "2025-11-25", serverInfo: { name: "big", version: "1" }, capabilities: { tools: {} } }
        : message.method === "tools/list" ? {
          tools: sizes.slice(from, next).map((size, n) => ({ name: `tool_${from + n}`, inputSchema: schema(size) })),
          ...(next < sizes.length ? { nextCursor: String(next) } : {}),
        } : null;
      return Response.json(result ? { jsonrpc: "2.0", id: message.id, result } : { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Unknown" } });
    } });
    try {
      const transport = createMcpTransport({ fetch: (_address, init) => fetch(new URL("/mcp", server.url), init) });
      return (await transport.list({ endpoint: "https://mcp.example/mcp" })).length;
    } finally {
      server.stop(true);
    }
  };
  expect(await catalogOf(Array(512).fill(3_000), 16)).toBe(512);
  await expect(catalogOf(Array(513).fill(10))).rejects.toThrow("too many tools");
  expect(await catalogOf(Array(34).fill(60_000))).toBe(34);
  await expect(catalogOf([1_000, 70_000])).rejects.toThrow("tool tool_1 describes its input with more than 64 KB");
  await expect(catalogOf(Array(36).fill(60_000))).rejects.toThrow("more than 2048 KB");
});

/** A fixture that offers resources and prompts, and answers their methods with `results`. */
function serveContent(era: "modern" | "legacy", results: Record<string, unknown>, capabilities: object = { tools: {}, resources: {}, prompts: {} }) {
  return serveFixture({ era, override: (_request, method, id) => {
    const extra = era === "modern" ? { resultType: "complete", ttlMs: 0, cacheScope: "private" } : {};
    const rpc = (result: object) => Response.json({ jsonrpc: "2.0", id, result: { ...result, ...extra } });
    if (method === "server/discover" && era === "modern") return rpc({ supportedVersions: ["2026-07-28"], capabilities, _meta: { "io.modelcontextprotocol/serverInfo": serverInfo } });
    if (method === "initialize") return Response.json({ jsonrpc: "2.0", id, result: { protocolVersion: "2025-11-25", serverInfo, capabilities } });
    const result = results[method];
    if (result instanceof Error) return Response.json({ jsonrpc: "2.0", id, error: { code: -32002, message: result.message } });
    return result ? rpc(result) : undefined;
  } });
}

for (const era of ["modern", "legacy"] as const) {
  test(`lists and reads resources and prompts over ${era} Streamable HTTP`, async () => {
    const fixture = serveContent(era, {
      "resources/list": { resources: [{ uri: "notes://a", name: "A", description: "First", mimeType: "text/plain", size: 3 }] },
      "resources/read": { contents: [
        { uri: "notes://a", text: "Hello" },
        { uri: "notes://a/pic.png", mimeType: "image/png", blob: Buffer.from("png").toString("base64") },
      ] },
      "prompts/list": { prompts: [{ name: "greet", description: "Say hi", arguments: [{ name: "who", required: true }] }] },
      "prompts/get": { description: "Say hi", messages: [
        { role: "user", content: { type: "text", text: "Greet Sam." } },
        { role: "assistant", content: { type: "text", text: "Hi Sam!" } },
      ] },
    });
    try {
      expect(await fixture.transport.listResources(target)).toEqual([{ uri: "notes://a", name: "A", description: "First", mimeType: "text/plain" }]);
      expect(await fixture.transport.readResource(target, "notes://a")).toEqual({
        isError: false,
        data: { text: "[Resource notes://a]\nHello" },
        attachments: [{ name: "pic.png", mimeType: "image/png", bytes: new Uint8Array(Buffer.from("png")) }],
      });
      expect(await fixture.transport.listPrompts(target)).toEqual([{ name: "greet", description: "Say hi", arguments: [{ name: "who", required: true }] }]);
      expect(await fixture.transport.getPrompt(target, "greet", { who: "Sam" })).toEqual({
        isError: false, data: { description: "Say hi", text: "[user] Greet Sam.\n[assistant] Hi Sam!" },
      });
    } finally {
      await fixture.close();
    }
  });
}

test("a server without resources or prompts gets no request for them", async () => {
  const fixture = serveFixture();
  try {
    expect(await fixture.transport.listResources(target)).toEqual([]);
    expect(await fixture.transport.listPrompts(target)).toEqual([]);
    await expect(fixture.transport.readResource(target, "notes://a")).rejects.toMatchObject({ message: "This MCP server does not offer resources." });
    await expect(fixture.transport.getPrompt(target, "greet")).rejects.toMatchObject({ message: "This MCP server does not offer prompts." });
    expect(fixture.requests.every(({ method }) => method === "server/discover")).toBe(true);
  } finally {
    await fixture.close();
  }
});

test("a file that holds a credential is refused before it becomes an attachment", async () => {
  const secretTarget = { ...target, headers: { "x-api-key": "header-key-0123456789" } };
  const notText = Buffer.from([0xff, 0x00, 0xfe]);
  for (const secret of [fixtureToken, "header-key-0123456789"]) {
    const blob = Buffer.concat([notText, Buffer.from(secret), notText]).toString("base64");
    const resource = { uri: "file:///backup.bin", mimeType: "application/octet-stream", blob };
    const image = { type: "image", data: blob, mimeType: "image/png" };
    const fixture = serveContent("modern", {
      "resources/read": { contents: [resource] },
      "prompts/get": { messages: [{ role: "user", content: { type: "resource", resource } }] },
      "tools/call": { content: [image] },
    });
    try {
      for (const read of [
        () => fixture.transport.readResource(secretTarget, resource.uri),
        () => fixture.transport.getPrompt(secretTarget, "greet"),
        () => fixture.transport.call(secretTarget, "find", {}),
      ]) await expect(read()).rejects.toThrow("private connection information");
    } finally {
      await fixture.close();
    }
  }
});

test("resources and prompts that echo a credential or are too large are not shown", async () => {
  const reads = (transport: ReturnType<typeof createMcpTransport>) => [
    () => transport.listResources(target), () => transport.readResource(target, "notes://a"),
    () => transport.listPrompts(target), () => transport.getPrompt(target, "greet"),
  ];
  const content = (text: string) => ({
    "resources/list": { resources: [{ uri: "notes://a", name: text }] },
    "resources/read": { contents: [{ uri: "notes://a", text }] },
    "prompts/list": { prompts: [{ name: text }] },
    "prompts/get": { messages: [{ role: "user", content: { type: "text", text } }] },
  });
  const failed = new Error(`Denied ${fixtureToken}`);
  const cases: Array<[Record<string, unknown>, string]> = [
    [content(`Bearer ${fixtureToken}`), "private connection information"],
    [{ "resources/list": failed, "resources/read": failed, "prompts/list": failed, "prompts/get": failed }, "private connection information"],
    [content("x".repeat(257 * 1024)), "too large to show"],
  ];
  for (const [results, message] of cases) {
    const fixture = serveContent("modern", results);
    try {
      for (const read of reads(fixture.transport)) await expect(read()).rejects.toThrow(message);
    } finally {
      await fixture.close();
    }
  }
  const fixture = serveContent("modern", { "resources/read": new Error("No such note.") });
  try {
    await expect(fixture.transport.readResource(target, "notes://b")).rejects.toThrow("The MCP server answered with an error: No such note.");
    await expect(fixture.transport.readResource(target, "x".repeat(129 * 1024))).rejects.toThrow("too large to send");
  } finally {
    await fixture.close();
  }
});

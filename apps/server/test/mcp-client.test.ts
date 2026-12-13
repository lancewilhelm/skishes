import { expect, test } from "bun:test";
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
        text: "Fixture result", structuredContent: { account: "test" }, note: "Skishes omitted non-text MCP content.",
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
    await expect(fixture.transport.call(target, "account", { account: "test" }, schema)).rejects.toMatchObject({
      message: "The server did not complete the MCP request.",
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
  const oversizedResponse = serveFixture({ override: () => new Response("x".repeat(1024 * 1024 + 1)) });
  const oversizedOutput = serveFixture({ override: (_request, method, id) => method === "tools/call"
    ? Response.json({ jsonrpc: "2.0", id, result: { resultType: "complete", content: [{ type: "text", text: "x".repeat(65536) }] } })
    : undefined,
  });
  try {
    await expect(oversizedResponse.transport.list(target)).rejects.toMatchObject({ message: "The MCP server response is too large." });
    await expect(oversizedOutput.transport.call(target, "account", {})).rejects.toMatchObject({ message: "The MCP tool result is too large to show." });
  } finally {
    await Promise.all([oversizedResponse.close(), oversizedOutput.close()]);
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
      status: 409, message: "The MCP request was cancelled.",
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
  const seen: Array<{ method: string; apiKey: string | null }> = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (request.method !== "POST") return new Response(null, { status: 405 });
      const message = await request.json() as { id?: unknown; method: string };
      seen.push({ method: message.method, apiKey: request.headers.get("x-api-key") });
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

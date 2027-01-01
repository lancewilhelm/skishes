import { createMcpTransport } from "../../src/mcp/client.ts";

export const MCP_FIXTURE_ENDPOINT = "https://mcp-fixture.example/mcp";
export const MCP_FIXTURE_ALICE_TOKEN = "fixture-alice-token";
export const MCP_FIXTURE_BOB_TOKEN = "fixture-bob-token";

interface McpFixtureRequest {
  method: string;
  account: string;
}

export function serveMcpAccountFixture(record?: (request: McpFixtureRequest) => void | Promise<void>) {
  const requests: McpFixtureRequest[] = [];
  let revision = 1;
  const serverInfo = { name: "account-fixture", version: "1.0.0" };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (request.method !== "POST" || new URL(request.url).pathname !== "/mcp") return new Response(null, { status: 405 });
      const token = request.headers.get("authorization");
      const account = token === `Bearer ${MCP_FIXTURE_ALICE_TOKEN}` ? "Alice"
        : token === `Bearer ${MCP_FIXTURE_BOB_TOKEN}` ? "Bob" : token === null ? "Anonymous" : null;
      if (!account) return new Response(null, { status: 401 });
      const message = await request.json();
      if (!message || typeof message !== "object" || !("method" in message) || typeof message.method !== "string") {
        return new Response(null, { status: 400 });
      }
      const { method } = message;
      const id = "id" in message ? message.id : null;
      const params = "params" in message ? message.params : null;
      const seen = { method, account };
      requests.push(seen);
      await record?.(seen);
      function reply(result: Record<string, unknown>) {
        return Response.json({ jsonrpc: "2.0", id, result: { ...result,
          resultType: "complete", _meta: { "io.modelcontextprotocol/serverInfo": serverInfo } } });
      }
      if (method === "server/discover") return reply({ supportedVersions: ["2026-07-28"], capabilities: { tools: {} }, ttlMs: 0, cacheScope: "private" });
      if (method === "tools/list") return reply({ tools: [{
        name: "current_account",
        description: "Return the connected account's name.",
        inputSchema: { type: "object", ...(revision > 1 ? { properties: { include: { type: "string" } } } : {}) },
      }], ttlMs: 0, cacheScope: "private" });
      if (method === "tools/call" && params && typeof params === "object" && "name" in params && params.name === "current_account") {
        return reply({ content: [{ type: "text", text: `Connected account is ${account}.` }], structuredContent: { account } });
      }
      return Response.json({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found." } });
    },
  });

  return {
    requests,
    url: new URL("/mcp", server.url),
    reviseTool: () => { revision += 1; },
    transport: createMcpTransport({ fetch: (input, init) => {
      if (String(input) !== MCP_FIXTURE_ENDPOINT) throw new Error("Only the synthetic MCP endpoint is supported by this fixture.");
      return fetch(new URL("/mcp", server.url), init);
    } }),
    close: () => server.stop(true),
  };
}

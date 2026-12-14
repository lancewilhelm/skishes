// A local Streamable HTTP MCP server for the mcp-client recipe. It keeps sessions, logs each
// request to COUNTER_LOG as JSON lines, and offers `charge` (answers) and `drop` (ends the
// stream after it does the work, without an answer). Run: COUNTER_LOG=<file> PORT=<port> bun mcp-counter.ts
import { appendFileSync } from "node:fs";
const log = process.env.COUNTER_LOG!;
let sessions = 0;
const server = Bun.serve({ hostname: "127.0.0.1", port: Number(process.env.PORT ?? 0), idleTimeout: 120, async fetch(request) {
  const session = request.headers.get("mcp-session-id") ?? "";
  if (request.method === "DELETE") { appendFileSync(log, JSON.stringify({ method: "DELETE", session }) + "\n"); return new Response(null, { status: 204 }); }
  if (request.method !== "POST") return new Response(null, { status: 405 });
  const raw = await request.json() as { id?: unknown; method: string; params?: { name?: string; arguments?: unknown } };
  appendFileSync(log, JSON.stringify({ method: raw.method, tool: raw.params?.name, args: raw.method === "tools/call" ? raw.params?.arguments : undefined, session, at: new Date().toISOString() }) + "\n");
  const rpc = (result: unknown, headers: Record<string, string> = {}) => Response.json({ jsonrpc: "2.0", id: raw.id, result }, { headers });
  if (raw.method === "server/discover") return Response.json({ jsonrpc: "2.0", id: raw.id, error: { code: -32601, message: "Method not found" } });
  if (raw.method === "initialize") return rpc({ protocolVersion: "2025-11-25", serverInfo: { name: "counter", version: "1" }, capabilities: { tools: {} } }, { "mcp-session-id": `s${++sessions}` });
  if (raw.method === "notifications/initialized") return new Response(null, { status: 202 });
  if (raw.method === "tools/list") return rpc({ tools: [
    { name: "charge", description: "Charge an amount.", inputSchema: { type: "object", properties: { amount: { type: "number" } } } },
    { name: "drop", description: "Do the work, then lose the connection.", inputSchema: { type: "object" } },
  ] });
  if (raw.method === "tools/call" && raw.params?.name === "drop") {
    return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(": working\n\n")); setTimeout(() => c.close(), 100); } }), { headers: { "content-type": "text/event-stream" } });
  }
  if (raw.method === "tools/call") return rpc({ content: [{ type: "text", text: `Charged ${JSON.stringify(raw.params?.arguments)}` }] });
  return new Response(null, { status: 400 });
} });
console.log(`counter MCP server at ${server.url}mcp`);

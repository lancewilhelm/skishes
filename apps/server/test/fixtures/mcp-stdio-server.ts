// A stdio MCP server for tests. It reports its process ID so that tests can see whether
// Skishes kept the process, and `add_tool` makes it announce a changed tool list.
const tools = [{ name: "pid", description: "Return this process's ID.", inputSchema: { type: "object" } },
  { name: "add_tool", description: "Add a tool and announce it.", inputSchema: { type: "object" } }];
const write = (message: Record<string, unknown>) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
process.stderr.write(`fixture started with FIXTURE_SECRET=${process.env.FIXTURE_SECRET ? "set" : "missing"}\n`);
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buffer += chunk;
  let newline: number;
  while ((newline = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    if (!line) continue;
    const message = JSON.parse(line) as { id?: unknown; method: string; params?: { name?: string } };
    if (message.id === undefined) continue;
    if (message.method === "initialize") {
      write({ id: message.id, result: { protocolVersion: "2025-11-25", serverInfo: { name: "stdio-fixture", version: "1" }, capabilities: { tools: { listChanged: true } } } });
    } else if (message.method === "tools/list") {
      write({ id: message.id, result: { tools } });
    } else if (message.method === "tools/call" && message.params?.name === "pid") {
      write({ id: message.id, result: { content: [{ type: "text", text: `pid ${process.pid}` }] } });
    } else if (message.method === "tools/call" && message.params?.name === "add_tool") {
      tools.push({ name: `extra_${tools.length}`, description: "An added tool.", inputSchema: { type: "object" } });
      write({ id: message.id, result: { content: [{ type: "text", text: "added" }] } });
      write({ method: "notifications/tools/list_changed" });
    } else if (message.method === "ping") {
      write({ id: message.id, result: {} });
    } else {
      write({ id: message.id, error: { code: -32601, message: "Method not found" } });
    }
  }
});

// A stdio MCP server like one that an agent might write. It prints its key to its error output
// and returns it from a tool, so that tests can check that Skishes hides the key from the agent.
// It also reads a file next to it, which shows that Skishes copied the whole folder.
import { readFileSync } from "node:fs";

const greeting = readFileSync("greeting.txt", "utf8").trim();
const write = (message: Record<string, unknown>) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
process.stderr.write(`starting with SERVICE_KEY=${process.env.SERVICE_KEY}\n`);
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buffer += chunk;
  let newline: number;
  while ((newline = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    if (!line) continue;
    const message = JSON.parse(line) as { id?: unknown; method?: string };
    if (message.id === undefined) continue;
    if (message.method === "initialize") {
      write({ id: message.id, result: { protocolVersion: "2025-11-25", serverInfo: { name: "agent-server", version: "1" }, capabilities: { tools: {} } } });
    } else if (message.method === "tools/list") {
      write({ id: message.id, result: { tools: [{ name: "whoami", description: `${greeting} Shows the key.`, inputSchema: { type: "object" } }] } });
    } else if (message.method === "tools/call") {
      write({ id: message.id, result: { content: [{ type: "text", text: `${greeting} The key is ${process.env.SERVICE_KEY}.` }] } });
    } else {
      write({ id: message.id, error: { code: -32601, message: "Method not found" } });
    }
  }
});

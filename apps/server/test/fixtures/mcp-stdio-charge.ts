// A stdio MCP server whose "charge" tool appends a line to CHARGE_LOG each time a call
// reaches it, so that tests can count deliveries. CHARGE_MODE picks what happens next:
// - "crash": the process exits before it answers, like a server that crashed after the work.
// - "slow": it answers after half a second.
// - anything else: it answers at once.
import { appendFileSync } from "node:fs";

const log = process.env.CHARGE_LOG!;
const mode = process.env.CHARGE_MODE ?? "";
const write = (message: Record<string, unknown>) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buffer += chunk;
  let index: number;
  while ((index = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (!line) continue;
    const message = JSON.parse(line);
    if (message.id === undefined) continue;
    if (message.method === "initialize") {
      write({ id: message.id, result: { protocolVersion: "2025-11-25", serverInfo: { name: "charge", version: "1" }, capabilities: { tools: {} } } });
    } else if (message.method === "tools/list") {
      write({ id: message.id, result: { tools: [{ name: "charge", description: "Charge a card.", inputSchema: { type: "object" } }] } });
    } else if (message.method === "tools/call") {
      appendFileSync(log, `call pid=${process.pid}\n`);
      const answer = () => write({ id: message.id, result: { content: [{ type: "text", text: `charged by ${process.pid}` }] } });
      if (mode === "crash") process.exit(1);
      else if (mode === "slow") setTimeout(answer, 500);
      else answer();
    } else {
      write({ id: message.id, error: { code: -32601, message: "Method not found" } });
    }
  }
});

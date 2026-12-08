import { appendFileSync } from "node:fs";
import { join } from "node:path";
import web from "../../../../apps/web/index.html";
import { createApp } from "../../../../apps/server/src/app.ts";
import { resolvePaths, resolvePort } from "../../../../apps/server/src/config.ts";
import { serveMcpAccountFixture } from "../../../../apps/server/test/fixtures/mcp-account.ts";

const evidenceDir = process.argv[2];
if (!evidenceDir || !process.env.STAF_HOME) throw new Error("Run this fixture through staf-verify.sh up --mcp.");
const fixture = serveMcpAccountFixture((request) =>
  appendFileSync(join(evidenceDir, "mcp-requests.jsonl"), JSON.stringify(request) + "\n"));
const app = createApp({
  paths: resolvePaths(),
  hostname: "127.0.0.1",
  port: resolvePort(),
  harnessOverride: process.env.STAF_HARNESS ?? null,
  mcpTransport: fixture.transport,
  web,
});

console.log(`Staf with the MCP fixture is running at ${app.url}`);
async function stop() {
  await app.stop();
  await fixture.close();
  process.exit(0);
}
process.once("SIGTERM", () => void stop());
process.once("SIGINT", () => void stop());

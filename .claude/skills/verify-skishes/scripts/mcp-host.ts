import { appendFileSync } from "node:fs";
import { join } from "node:path";
import web from "../../../../apps/web/index.html";
import { createApp } from "../../../../apps/server/src/app.ts";
import { resolvePaths, resolvePort } from "../../../../apps/server/src/config.ts";
import { createMcpTransport, type McpTransport } from "../../../../apps/server/src/mcp/client.ts";
import { MCP_FIXTURE_ENDPOINT, serveMcpAccountFixture } from "../../../../apps/server/test/fixtures/mcp-account.ts";
import { MCP_OAUTH_ENDPOINT, serveMcpOAuthFixture } from "../../../../apps/server/test/fixtures/mcp-oauth.ts";

const evidenceDir = process.argv[2];
if (!evidenceDir || !process.env.SKISHES_HOME) throw new Error("Run this fixture through skishes-verify.sh up --mcp.");
const fixture = serveMcpAccountFixture((request) =>
  appendFileSync(join(evidenceDir, "mcp-requests.jsonl"), JSON.stringify(request) + "\n"));
const oauth = serveMcpOAuthFixture();
// Other endpoints use the real client, for servers that a check starts on this computer.
const real = createMcpTransport();
const pick = (endpoint: string): McpTransport => {
  if (endpoint === MCP_FIXTURE_ENDPOINT) return fixture.transport;
  if (endpoint === MCP_OAUTH_ENDPOINT) return oauth.transport;
  return real;
};
const app = createApp({
  paths: resolvePaths(),
  hostname: "127.0.0.1",
  port: resolvePort(),
  harnessOverride: process.env.SKISHES_HARNESS ?? null,
  // Only the real client pools sessions, so closing and tool-change notices go to it.
  mcpTransport: {
    list: (target) => pick(target.endpoint).list(target),
    call: (target, ...rest) => pick(target.endpoint).call(target, ...rest),
    close: (key) => real.close?.(key) ?? Promise.resolve(),
    closeAll: () => real.closeAll?.() ?? Promise.resolve(),
    set onToolsChanged(listener: McpTransport["onToolsChanged"]) { real.onToolsChanged = listener; },
    get onToolsChanged() { return real.onToolsChanged; },
  },
  mcpOAuthFetch: oauth.oauthFetch,
  web,
});

// The OAuth fixture's sign-in page lives at https://auth-oauth.example, which a browser cannot
// open. This page plays it: it approves the sign-in and sends the browser to Skishes' callback.
const signInPage = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    const target = new URL(request.url).searchParams.get("url");
    if (!target) return new Response("Pass the sign-in link as ?url=.", { status: 400 });
    return Response.redirect(oauth.authorize(target), 302);
  },
});
appendFileSync(join(evidenceDir, "mcp-oauth-approve.txt"), `${signInPage.url}?url=\n`);

console.log(`Skishes with the MCP fixtures is running at ${app.url}`);
async function stop() {
  await app.stop();
  await fixture.close();
  await oauth.close();
  await signInPage.stop(true);
  process.exit(0);
}
process.once("SIGTERM", () => void stop());
process.once("SIGINT", () => void stop());

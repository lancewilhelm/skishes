import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { SkishesClient, type ApprovalPendingRequest } from "@skishes/protocol";
import { resolvePaths } from "../src/config.ts";
import { MCP_FIXTURE_ALICE_TOKEN, MCP_FIXTURE_BOB_TOKEN, MCP_FIXTURE_ENDPOINT, serveMcpAccountFixture } from "./fixtures/mcp-account.ts";
import { MCP_OAUTH_ENDPOINT, serveMcpOAuthFixture } from "./fixtures/mcp-oauth.ts";
import { callTool, toolNames } from "./fixtures/skishes-tools.ts";
import { TEST_SCRIPT_RUNNER } from "./fixtures/script-runner.ts";
import { CODEX, createTestApp, GateHarness, testHosts } from "./fixtures/test-app.ts";
import { routeTools, unwrapUseTool } from "../src/harness/chatgpt/tool-router.ts";
import type { TurnRequest } from "../src/harness/types.ts";
import { hostTempRoot, makeHostTemp } from "../src/host-temp.ts";
import { prepareStdioServer, validateReadableFolders } from "../src/mcp/stdio.ts";
import { RunScopes } from "../src/run-scope.ts";
import { writeRestoredMarker } from "../src/restored.ts";

const { apps, defer, start, tempHome } = testHosts();

const setup = { name: "Account fixture", endpoint: MCP_FIXTURE_ENDPOINT };
const password = "fixture-household-password";

async function withFixture(run: (fixture: ReturnType<typeof serveMcpAccountFixture>, client: SkishesClient,
  app: ReturnType<typeof createTestApp>, paths: ReturnType<typeof resolvePaths>) => Promise<void>,
  record?: Parameters<typeof serveMcpAccountFixture>[0]) {
  const fixture = serveMcpAccountFixture(record);
  defer(() => fixture.close());
  const { app, client, paths } = start({ harnessOverride: "fake", mcpTransport: fixture.transport });
  await run(fixture, client, app, paths);
}

async function pending(client: SkishesClient, threadId: string) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const next = (await client.getThread(threadId)).pendingRequests?.find(({ status }) => status === "pending");
    if (next) return next;
    await Bun.sleep(20);
  }
  throw new Error("The agent did not open a card.");
}

async function connected(client: SkishesClient, input: Parameters<SkishesClient["connectMcp"]>[0]) {
  const result = await client.connectMcp(input);
  if (result.status !== "connected") throw new Error("The fixture asked for a sign-in.");
  return result.connection;
}

function send(client: SkishesClient, thread: string, tool: string, args: Record<string, unknown> = {}) {
  return client.sendMessage(thread, `fake mcp ${tool} ${JSON.stringify(args)}`);
}

test("MCP access, accounts, and grants stay scoped to the person and agent", async () => {
  await withFixture(async (fixture, local, app) => {
    await local.updateAccount({ newPassword: password });
    async function login(username: string) {
      const { token } = await local.login({ username, password, mode: "cli" });
      return new SkishesClient(app.url.origin, undefined, { token });
    }
    const owner = await login("owner");
    const { person } = await owner.createPerson({ name: "Bob", username: "bob", password });
    const member = await login("bob");
    expect(await owner.mcpSettings()).toEqual({ hostEnabled: false, localAllowed: false, commandsAllowed: false, personEnabled: false, connections: [] });
    await expect(member.setMcpHostEnabled(true)).rejects.toMatchObject({ status: 403 });
    await owner.setMcpHostEnabled(true);
    await expect(member.connectMcp(setup)).rejects.toMatchObject({ status: 403 });
    await expect(member.setMcpPersonEnabled(person.id, true)).rejects.toMatchObject({ status: 403 });
    expect(fixture.requests).toEqual([]);
    await owner.setMcpPersonEnabled("default", true);
    await owner.setMcpPersonEnabled(person.id, true);

    const alice = await connected(owner, { ...setup, token: MCP_FIXTURE_ALICE_TOKEN });
    const bob = await connected(member, { ...setup, token: MCP_FIXTURE_BOB_TOKEN });
    expect((await member.mcpSettings()).connections).toEqual([bob]);
    await expect(member.refreshMcpConnection(alice.id)).rejects.toMatchObject({ status: 404 });
    const memberAgent = await member.createAgent({ name: "Assistant", harness: "fake", model: null, effort: null, fast: false, instructions: "", memory: { nudgeInterval: 0 } });
    const ownerThread = await owner.createThread({ agentId: "default" });
    const memberThread = await member.createThread({ agentId: memberAgent.id });
    const aliceTool = alice.tools[0]!;
    const bobTool = bob.tools[0]!;
    expect(aliceTool.alias).not.toBe(bobTool.alias);
    await expect(member.setMcpGrants(memberAgent.id, alice.id, [aliceTool.name])).rejects.toMatchObject({ status: 404 });
    await send(owner, ownerThread.id, aliceTool.alias);
    await app.chat.idle();
    expect(fixture.requests.filter(({ method }) => method === "tools/call")).toEqual([]);

    await owner.setMcpGrants("default", alice.id, [aliceTool.name]);
    await member.setMcpGrants(memberAgent.id, bob.id, [bobTool.name]);
    for (const [client, threadId, alias, account] of [
      [owner, ownerThread.id, aliceTool.alias, "Alice"], [member, memberThread.id, bobTool.alias, "Bob"],
    ] as const) {
      await send(client, threadId, alias);
      await client.approvePendingRequest((await pending(client, threadId)).id);
      await app.chat.idle();
      expect((await client.getThread(threadId)).messages.at(-1)?.text).toContain(`Connected account is ${account}.`);
    }
    expect(fixture.requests.filter(({ method }) => method === "tools/call").map(({ account }) => account)).toEqual(["Alice", "Bob"]);

    await send(owner, ownerThread.id, aliceTool.alias);
    const blocked = await pending(owner, ownerThread.id);
    await owner.setMcpHostEnabled(false);
    await owner.approvePendingRequest(blocked.id);
    await app.chat.idle();
    expect(fixture.requests.filter(({ method }) => method === "tools/call")).toHaveLength(2);
    expect(await owner.mcpGrants("default")).toEqual([{ connectionId: alice.id, tools: [aliceTool.name], alwaysAllowed: [] }]);
    await owner.setMcpHostEnabled(true);
    fixture.reviseTool();
    const refreshed = await owner.refreshMcpConnection(alice.id);
    expect(refreshed.tools[0]?.alias).toBe(aliceTool.alias);
    expect(await owner.mcpGrants("default")).toEqual([]);
    expect(await member.mcpGrants(memberAgent.id)).toEqual([{ connectionId: bob.id, tools: [bobTool.name], alwaysAllowed: [] }]);
  });
});

test("a server that keeps saying that its tools changed starts one refresh, and not one for each notice", async () => {
  await withFixture(async (fixture, client) => {
    await client.setMcpHostEnabled(true);
    await client.setMcpPersonEnabled("default", true);
    const { id } = await connected(client, { ...setup, token: MCP_FIXTURE_ALICE_TOKEN });
    const lists = () => fixture.requests.filter(({ method }) => method === "tools/list").length;
    const before = lists();
    fixture.transport.onToolsChanged!(`default:${id}`);
    await Bun.sleep(1_300);
    expect(lists()).toBe(before + 1);
    fixture.transport.onToolsChanged!(`default:${id}`);
    await Bun.sleep(1_300);
    expect(lists()).toBe(before + 1);
    // The person can still refresh at any time.
    await client.refreshMcpConnection(id);
    expect(lists()).toBe(before + 2);
  });
});

test("revoking Integration setup during discovery blocks the next request and leaves no connection", async () => {
  const seen = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await withFixture(async (fixture, client, app) => {
    await client.setMcpHostEnabled(true);
    await client.setMcpPersonEnabled("default", true);
    const thread = await client.createThread();
    await send(client, thread.id, "mcp_connect", setup);
    const setupCard = await pending(client, thread.id);
    try {
      await client.submitSecretRequest(setupCard.id, { values: {} });
      await seen.promise;
      await client.updateAgent("default", { tools: { integration_setup: false } });
    } finally {
      release.resolve();
    }
    await app.chat.idle();
    expect(fixture.requests).toEqual([{ method: "server/discover", account: "Anonymous" }]);
    expect((await client.mcpSettings()).connections).toEqual([]);
  }, async ({ method }) => {
    if (method === "server/discover") {
      seen.resolve();
      await release.promise;
    }
  });
});

test("chat setup tests private credentials and grants only after the person's decisions", async () => {
  await withFixture(async (fixture, client, app, paths) => {
    await client.setMcpHostEnabled(true);
    await client.setMcpPersonEnabled("default", true);
    const thread = await client.createThread();
    await send(client, thread.id, "mcp_connect", setup);
    const privateCard = await pending(client, thread.id);
    expect(privateCard).toMatchObject({ kind: "secret", title: `Connect ${setup.name}`, fields: [{ secret: true, optional: true }] });
    expect(fixture.requests).toEqual([]);
    await client.submitSecretRequest(privateCard.id, { values: { accessToken: MCP_FIXTURE_ALICE_TOKEN } });
    await app.chat.idle();
    const { connections: [connection] } = await client.mcpSettings();
    expect(connection?.authenticated).toBe(true);
    expect(JSON.stringify(await client.getThread(thread.id))).not.toContain(MCP_FIXTURE_ALICE_TOKEN);
    expect(JSON.stringify(await client.listSecrets())).not.toContain(MCP_FIXTURE_ALICE_TOKEN);
    expect(JSON.stringify(await client.mcpSettings())).not.toContain(MCP_FIXTURE_ALICE_TOKEN);
    expect(readFileSync(paths.secrets, "utf8")).toContain(MCP_FIXTURE_ALICE_TOKEN);
    expect(await client.mcpGrants("default")).toEqual([]);
    const tool = connection!.tools[0]!;
    await send(client, thread.id, "mcp_grant_tools", { connectionId: connection!.id, tools: [tool.name] });
    await client.approvePendingRequest((await pending(client, thread.id)).id);
    await app.chat.idle();
    expect(await client.mcpGrants("default")).toEqual([{ connectionId: connection!.id, tools: [tool.name], alwaysAllowed: [] }]);

    await send(client, thread.id, "mcp_connect", { ...setup, name: "Paused fixture" });
    const paused = await pending(client, thread.id);
    await client.setMcpPersonEnabled("default", false);
    await client.submitSecretRequest(paused.id, { values: { accessToken: MCP_FIXTURE_BOB_TOKEN } });
    await app.chat.idle();
    expect((await client.mcpSettings()).connections).toHaveLength(1);
    expect(fixture.requests).toEqual([
      { method: "server/discover", account: "Alice" }, { method: "tools/list", account: "Alice" },
    ]);
    await client.disconnectMcp(connection!.id);
    expect(await client.mcpGrants("default")).toEqual([]);
    expect(readFileSync(paths.secrets, "utf8")).not.toContain(MCP_FIXTURE_ALICE_TOKEN);
  });
});

test("OAuth servers sign in through the callback, refresh tokens, and sign in again without losing grants", async () => {
  const oauth = serveMcpOAuthFixture();
  defer(() => oauth.close());
  const { app, client, paths } = start({ harnessOverride: "fake", mcpTransport: oauth.transport, mcpOAuthFetch: oauth.oauthFetch });
  await client.setMcpHostEnabled(true);
  await client.setMcpPersonEnabled("default", true);

  const started = await client.connectMcp({ name: "OAuth fixture", endpoint: MCP_OAUTH_ENDPOINT });
  if (started.status !== "sign-in") throw new Error("The server should ask for a sign-in.");
  const signIn = new URL(started.signInUrl);
  expect(signIn.origin + signIn.pathname).toBe("https://auth-oauth.example/authorize");
  expect(signIn.searchParams.get("redirect_uri")).toBe(`${app.url.origin}/api/integrations/mcp/oauth/callback`);
  expect(signIn.searchParams.get("resource")).toBe(MCP_OAUTH_ENDPOINT);
  expect((await client.mcpSettings()).connections).toEqual([]);

  const callback = oauth.authorize(started.signInUrl);
  const page = await fetch(callback);
  expect(await page.text()).toContain("OAuth fixture is connected to Skishes with 1 tool.");
  expect(await (await fetch(callback)).text()).toContain("This sign-in link expired or was already used.");
  const [connection] = (await client.mcpSettings()).connections;
  expect(connection).toMatchObject({ id: started.connectionId, auth: "oauth", signInRequired: false, tools: [{ name: "whoami" }] });
  const secrets = readFileSync(paths.secrets, "utf8");
  expect(secrets).toContain("refresh-");
  expect(JSON.stringify(await client.mcpSettings())).not.toMatch(/access-|refresh-/);

  const tool = connection!.tools[0]!;
  await client.setMcpGrants("default", connection!.id, [tool.name]);
  const thread = await client.createThread();
  async function callTool() {
    await send(client, thread.id, tool.alias);
    await client.approvePendingRequest((await pending(client, thread.id)).id);
    await app.chat.idle();
    return (await client.getThread(thread.id)).messages.at(-1)?.text ?? "";
  }
  expect(await callTool()).toContain("Signed in as the fixture account.");

  oauth.expireAccessTokens();
  expect(await callTool()).toContain("Signed in as the fixture account.");
  expect(oauth.log.filter((line) => line === "POST /token")).toHaveLength(2);

  oauth.revokeAll();
  await expect(client.refreshMcpConnection(connection!.id)).rejects.toMatchObject({ status: 422 });
  expect((await client.mcpSettings()).connections[0]?.signInRequired).toBe(true);
  const again = await client.signInToMcp(connection!.id);
  expect(await (await fetch(oauth.authorize(again.signInUrl))).text()).toContain("OAuth fixture is connected");
  expect((await client.mcpSettings()).connections[0]?.signInRequired).toBe(false);
  expect(await client.mcpGrants("default")).toEqual([{ connectionId: connection!.id, tools: [tool.name], alwaysAllowed: [] }]);
  expect(oauth.log.filter((line) => line === "POST /register")).toHaveLength(1);

  await client.disconnectMcp(connection!.id);
  expect(readFileSync(paths.secrets, "utf8")).not.toContain("refresh-");
});

test("a new sign-in wins over a refresh of the old tokens that ends after it", async () => {
  for (const oldTokensWork of [true, false]) {
    const oauth = serveMcpOAuthFixture();
    defer(() => oauth.close());
    let hold: Promise<void> | null = null;
    const held = Promise.withResolvers<void>();
    const { client, paths } = start({
      harnessOverride: "fake",
      mcpTransport: oauth.transport,
      mcpOAuthFetch: async (...args: Parameters<typeof oauth.oauthFetch>) => {
        const refreshing = String(args[1]?.body ?? "").includes("grant_type=refresh_token");
        if (!refreshing || !hold) return oauth.oauthFetch(...args);
        // The old refresh reaches the server before the new sign-in, and its answer comes back after it.
        const answer = await oauth.oauthFetch(...args);
        held.resolve();
        await hold;
        return answer;
      },
    });
    await client.setMcpHostEnabled(true);
    await client.setMcpPersonEnabled("default", true);
    const started = await client.connectMcp({ name: "OAuth fixture", endpoint: MCP_OAUTH_ENDPOINT });
    if (started.status !== "sign-in") throw new Error("The server should ask for a sign-in.");
    await fetch(oauth.authorize(started.signInUrl));

    const gate = Promise.withResolvers<void>();
    hold = gate.promise;
    if (oldTokensWork) oauth.expireAccessTokens();
    else oauth.revokeAll();
    const refresh = client.refreshMcpConnection(started.connectionId);
    await held.promise;
    const again = await client.signInToMcp(started.connectionId);
    await fetch(oauth.authorize(again.signInUrl));
    const saved = readFileSync(paths.secrets, "utf8");
    gate.resolve();

    // The call that was running either finishes with the new tokens or says that the connection changed.
    const outcome = await refresh.catch((error: unknown) => error);
    if (outcome instanceof Error) expect(outcome).toMatchObject({ status: 409 });
    expect(readFileSync(paths.secrets, "utf8")).toBe(saved);
    expect((await client.mcpSettings()).connections[0]?.signInRequired).toBe(false);
  }
});

test("a sign-in server whose metadata names only its own origin still works, and any other issuer stops the sign-in", async () => {
  // Strava lists https://www.strava.com/mcp-issuer, whose metadata says https://www.strava.com.
  const oauth = serveMcpOAuthFixture({ authorizationServer: "https://auth-oauth.example/mcp-issuer", issuer: "https://auth-oauth.example" });
  defer(() => oauth.close());
  const { app, client } = start({ harnessOverride: "fake", mcpTransport: oauth.transport, mcpOAuthFetch: oauth.oauthFetch });
  await client.setMcpHostEnabled(true);
  await client.setMcpPersonEnabled("default", true);

  // The chat card submits with an empty token, and the agent gets the sign-in link.
  const thread = await client.createThread();
  await send(client, thread.id, "mcp_connect", { name: "OAuth fixture", endpoint: MCP_OAUTH_ENDPOINT });
  await client.submitSecretRequest((await pending(client, thread.id)).id, { values: { accessToken: "" } });
  await app.chat.idle();
  const { signInUrl } = JSON.parse((await client.getThread(thread.id)).messages.at(-1)!.text) as { signInUrl: string };
  expect(await (await fetch(oauth.authorize(signInUrl))).text()).toContain("OAuth fixture is connected to Skishes with 1 tool.");
  const [connection] = (await client.mcpSettings()).connections;
  // An expired token refreshes through the same sign-in server.
  oauth.expireAccessTokens();
  expect((await client.refreshMcpConnection(connection!.id)).signInRequired).toBe(false);

  // The accepted mistake must stand in the second answer too, which could otherwise name an honest server.
  const accepted = "https://auth-oauth.example";
  for (const [issuer, laterIssuer] of [
    ["https://evil.example"], ["https://auth-oauth.example/other"], ["http://auth-oauth.example"],
    [accepted, "https://honest.example"], [accepted, "https://auth-oauth.example/other"],
  ]) {
    const wrong = serveMcpOAuthFixture({ authorizationServer: "https://auth-oauth.example/mcp-issuer", issuer, laterIssuer });
    defer(() => wrong.close());
    const other = start({ harnessOverride: "fake", mcpTransport: wrong.transport, mcpOAuthFetch: wrong.oauthFetch });
    await other.client.setMcpHostEnabled(true);
    await other.client.setMcpPersonEnabled("default", true);
    await expect(other.client.connectMcp({ name: "OAuth fixture", endpoint: MCP_OAUTH_ENDPOINT })).rejects.toThrow("Issuer mismatch");
    expect(wrong.log).not.toContain("POST /register");
  }
});

test("an OAuth callback saves the account only for the person who started the sign-in, and only once", async () => {
  const oauth = serveMcpOAuthFixture();
  defer(() => oauth.close());
  const { client: local, app } = start({ harnessOverride: "fake", mcpTransport: oauth.transport, mcpOAuthFetch: oauth.oauthFetch });
  await local.updateAccount({ newPassword: password });
  const login = async (username: string) => (await local.login({ username, password, mode: "cli" })).token;
  const ownerToken = await login("owner");
  const owner = new SkishesClient(app.url.origin, undefined, { token: ownerToken });
  await owner.createPerson({ name: "Bob", username: "bob", password });
  const bobToken = await login("bob");
  const bob = new SkishesClient(app.url.origin, undefined, { token: bobToken });
  await owner.setMcpHostEnabled(true);
  await owner.setMcpPersonEnabled("default", true);
  const open = async (url: string, token?: string) =>
    (await fetch(url, token ? { headers: { authorization: `Bearer ${token}` } } : {})).text();
  const begin = async () => {
    const started = await owner.connectMcp({ name: "OAuth fixture", endpoint: MCP_OAUTH_ENDPOINT });
    if (started.status !== "sign-in") throw new Error("The server should ask for a sign-in.");
    return oauth.authorize(started.signInUrl);
  };
  const tokenRequests = () => oauth.log.filter((line) => line === "POST /token").length;

  // The owner sends the sign-in link to Bob, and Bob finishes it while signed in as himself.
  const sentToBob = await begin();
  expect(await open(sentToBob, bobToken)).toContain("This sign-in was started by someone else in Skishes, so it was not saved.");
  // Replaying the same callback, even as the owner, finds the sign-in used up.
  expect(await open(sentToBob, ownerToken)).toContain("This sign-in link expired or was already used.");
  // A browser that is not signed in to Skishes cannot finish a sign-in either.
  expect(await open(await begin())).toContain("Sign in to Skishes in this browser");
  // None of these exchanged the code or saved anything for anyone.
  expect(tokenRequests()).toBe(0);
  expect((await owner.mcpSettings()).connections).toEqual([]);
  expect((await bob.mcpSettings()).connections).toEqual([]);

  // The person who started the sign-in finishes it, and the account is theirs alone.
  expect(await open(await begin(), ownerToken)).toContain("OAuth fixture is connected to Skishes with 1 tool.");
  expect(tokenRequests()).toBe(1);
  expect((await owner.mcpSettings()).connections).toHaveLength(1);
  expect((await bob.mcpSettings()).connections).toEqual([]);
});

test("a rejected bearer token does not start an OAuth sign-in", async () => {
  await withFixture(async (_fixture, client) => {
    await client.setMcpHostEnabled(true);
    await client.setMcpPersonEnabled("default", true);
    await expect(client.connectMcp({ ...setup, token: "wrong-token" })).rejects.toMatchObject({ status: 422 });
  });
});

test("local servers stay off until the host owner allows them, and custom header values stay secret", async () => {
  const seen: Array<string | null> = [];
  const local = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const message = await request.json() as { id?: unknown; method: string };
      seen.push(request.headers.get("x-api-key"));
      const reply = (result: Record<string, unknown>) => Response.json({ jsonrpc: "2.0", id: message.id ?? null, result: {
        ...result, resultType: "complete", _meta: { "io.modelcontextprotocol/serverInfo": { name: "local", version: "1" } } } });
      if (message.method === "server/discover") return reply({ supportedVersions: ["2026-07-28"], capabilities: { tools: {} }, ttlMs: 0, cacheScope: "private" });
      if (message.method === "tools/list") return reply({ tools: [{ name: "lights", description: "Turn on the lights.", inputSchema: { type: "object" } }], ttlMs: 0, cacheScope: "private" });
      return Response.json({ jsonrpc: "2.0", id: message.id ?? null, error: { code: -32601, message: "Method not found." } });
    },
  });
  defer(() => local.stop(true));
  const { client, paths } = start({ harnessOverride: "fake" });
  await client.setMcpHostEnabled(true);
  await client.setMcpPersonEnabled("default", true);
  const input = { name: "Home", endpoint: `http://127.0.0.1:${local.port}/mcp`, headers: [{ name: "X-API-Key", value: "home-secret-key" }] };

  await expect(client.connectMcp(input)).rejects.toMatchObject({ status: 400 });
  expect(seen).toEqual([]);
  expect((await client.updateMcpHostSettings({ localAllowed: true })).localAllowed).toBe(true);
  const connection = await connected(client, input);
  expect(connection).toMatchObject({ auth: "none", headerNames: ["X-API-Key"], tools: [{ name: "lights" }] });
  expect(seen.length).toBeGreaterThan(0);
  expect(seen.every((key) => key === "home-secret-key")).toBe(true);
  expect(JSON.stringify(await client.mcpSettings())).not.toContain("home-secret-key");
  expect(readFileSync(paths.secrets, "utf8")).toContain("home-secret-key");

  await client.updateMcpHostSettings({ localAllowed: false });
  const before = seen.length;
  await expect(client.refreshMcpConnection(connection.id)).rejects.toMatchObject({ status: 400 });
  expect(seen).toHaveLength(before);
  await client.updateMcpHostSettings({ localAllowed: true });
  expect((await client.refreshMcpConnection(connection.id)).tools).toHaveLength(1);
  await client.disconnectMcp(connection.id);
  expect(readFileSync(paths.secrets, "utf8")).not.toContain("home-secret-key");
});

/**
 * Runs the stdio fixture as a command server. A command server runs in the sandbox, which reads
 * only system folders and the server's own folder, so the fixture writes itself there first.
 */
function stdioFixture(env: Array<{ name: string; value: string }>, file = "mcp-stdio-server.ts") {
  return {
    command: process.execPath,
    args: ["-e", 'require("fs").writeFileSync("server.ts", process.env.FIXTURE_SOURCE); await import(require("path").resolve("server.ts"))'],
    env: [...env, { name: "FIXTURE_SOURCE", value: readFileSync(join(import.meta.dir, "fixtures", file), "utf8") }],
  };
}

test("command servers stay off until the host owner allows them, refresh on tool changes, and leave no folder", async () => {
  const { app, client, paths } = start({ harnessOverride: "fake" });
  await client.setMcpHostEnabled(true);
  await client.setMcpPersonEnabled("default", true);
  mkdirSync(join(paths.people, "default"), { recursive: true });
  const input = { name: "Stdio", endpoint: "", command: stdioFixture([{ name: "FIXTURE_SECRET", value: "stdio-secret" }]) };

  await expect(client.connectMcp(input)).rejects.toMatchObject({ status: 403 });
  expect((await client.updateMcpHostSettings({ commandsAllowed: true })).commandsAllowed).toBe(true);
  await expect(client.connectMcp({ ...input, command: { ...input.command, env: [{ name: "PATH", value: "/tmp" }] } })).rejects.toMatchObject({ status: 400 });
  const connection = await connected(client, input);
  expect(connection).toMatchObject({ transport: "stdio", envNames: ["FIXTURE_SECRET", "FIXTURE_SOURCE"], tools: [{ name: "pid" }, { name: "add_tool" }, { name: "sign_up" }, { name: "open_page" }] });
  expect(JSON.stringify(await client.mcpSettings())).not.toContain("stdio-secret");
  expect(readFileSync(paths.secrets, "utf8")).toContain("stdio-secret");
  const folder = join(paths.people, "default", "mcp", connection.id);
  expect(existsSync(folder)).toBe(true);

  await client.setMcpGrants("default", connection.id, ["add_tool"]);
  const thread = await client.createThread({ agentId: "default" });
  await send(client, thread.id, connection.tools.find(({ name }) => name === "add_tool")!.alias);
  await client.approvePendingRequest((await pending(client, thread.id)).id);
  await app.chat.idle();
  let tools = connection.tools;
  for (let attempt = 0; attempt < 100 && tools.length === 4; attempt++) {
    await Bun.sleep(30);
    tools = (await client.mcpSettings()).connections[0]!.tools;
  }
  expect(tools.map(({ name }) => name)).toEqual(["pid", "add_tool", "sign_up", "open_page", "extra_4"]);
  expect((await client.mcpSettings()).connections[0]!.errorOutput).toContain("FIXTURE_SECRET=set");

  await client.disconnectMcp(connection.id);
  expect(existsSync(folder)).toBe(false);
  expect(readFileSync(paths.secrets, "utf8")).not.toContain("stdio-secret");
});

const CONFINED = TEST_SCRIPT_RUNNER.kind === "mac-sandbox" || TEST_SCRIPT_RUNNER.kind === "bubblewrap";

test.if(CONFINED)("a command server reads the folders that the owner gave it, cannot write them, and does not start without them", async () => {
  const { client } = start({ harnessOverride: "fake" });
  await client.setMcpHostEnabled(true);
  await client.setMcpPersonEnabled("default", true);
  await client.updateMcpHostSettings({ commandsAllowed: true });
  const root = realpathSync(tempHome());
  const shared = join(root, "shared");
  mkdirSync(shared);
  writeFileSync(join(shared, "note.txt"), "a shared note");
  symlinkSync(shared, join(root, "link"));
  const probe = `const fs = require("fs");
    const attempt = (run) => { try { return run(); } catch (error) { return error.code; } };
    console.error("read=" + attempt(() => fs.readFileSync(${JSON.stringify(join(shared, "note.txt"))}, "utf8")));
    console.error("write=" + attempt(() => { fs.writeFileSync(${JSON.stringify(join(shared, "new.txt"))}, "x"); return "written"; }));
    console.error("own=" + attempt(() => { fs.writeFileSync("own.txt", "x"); return "written"; }));
  `;
  const fixture = stdioFixture([]);
  const command = { ...fixture, env: fixture.env.map((entry) => entry.name === "FIXTURE_SOURCE" ? { ...entry, value: probe + entry.value } : entry) };
  const output = async (id: string) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      const text = (await client.mcpSettings()).connections.find((connection) => connection.id === id)?.errorOutput ?? "";
      if (text.includes("fixture started")) return text;
      await Bun.sleep(20);
    }
    throw new Error("The fixture printed nothing.");
  };

  const plain = await connected(client, { name: "Plain", endpoint: "", command });
  expect(plain.readableFolders).toEqual([]);
  expect(await output(plain.id)).not.toContain("a shared note");

  const granted = await connected(client, { name: "Granted", endpoint: "", command: { ...command, readableFolders: [shared, join(root, "link")] } });
  expect(granted.readableFolders).toEqual([shared]);
  const text = await output(granted.id);
  expect(text).toContain("read=a shared note");
  expect(text).toMatch(/write=E(ROFS|PERM|ACCES)/);
  expect(text).toContain("own=written");
  expect(existsSync(join(shared, "new.txt"))).toBe(false);

  // Turning command servers off closes the running ones, so each next refresh starts the server again.
  const restart = async () => {
    await client.updateMcpHostSettings({ commandsAllowed: false });
    await client.updateMcpHostSettings({ commandsAllowed: true });
  };
  await restart();
  expect((await client.refreshMcpConnection(granted.id)).readableFolders).toEqual([shared]);
  await restart();
  renameSync(shared, join(root, "moved"));
  const missing = { status: 409, message: expect.stringContaining(shared) };
  await expect(client.refreshMcpConnection(granted.id)).rejects.toMatchObject(missing);
  symlinkSync(join(root, "moved"), shared);
  await expect(client.refreshMcpConnection(granted.id)).rejects.toMatchObject(missing);
  expect((await client.refreshMcpConnection(plain.id)).tools).toHaveLength(4);
});

test("readable folders must be absolute, exist, and stay out of Skishes' data", async () => {
  const { client, home } = start({ harnessOverride: "fake" });
  await client.setMcpHostEnabled(true);
  await client.setMcpPersonEnabled("default", true);
  await client.updateMcpHostSettings({ commandsAllowed: true });
  const root = realpathSync(tempHome());
  writeFileSync(join(root, "file.txt"), "x");
  symlinkSync(home, join(root, "to-home"));
  symlinkSync(join(home, "people"), join(root, "to-people"));
  for (const [folder, reason] of [
    ["notes", "absolute"], ["./notes", "absolute"], ["~someone/notes", "absolute"], ["", "absolute"],
    [join(root, "missing"), "not an existing folder"], [join(root, "file.txt"), "not an existing folder"],
    [home, "overlaps"], [join(home, "people"), "overlaps"], [`${root}/../${home.split("/").at(-1)}`, "overlaps"], ["/", "overlaps"],
    [join(root, "to-home"), "overlaps"], [join(root, "to-people"), "overlaps"],
    ["/proc", "the sandbox has its own"], ["/dev", "the sandbox has its own"],
  ] as const) {
    if (folder === "/proc" && process.platform !== "linux") continue;
    await expect(client.connectMcp({ name: "Bad", endpoint: "", command: { command: "cat", args: [], env: [], readableFolders: [folder] } }))
      .rejects.toMatchObject({ status: 400, message: expect.stringContaining(reason) });
  }
  expect((await client.mcpSettings()).connections).toEqual([]);

  expect(validateReadableFolders(undefined, home)).toEqual([]);
  expect(validateReadableFolders([root, `${root}/`], home)).toEqual([root]);
  expect(validateReadableFolders(["~"], home)).toEqual([realpathSync(homedir())]);
  for (const bad of ["/usr", [1], Array(21).fill(root), [`${root}\n`]]) expect(() => validateReadableFolders(bad, home)).toThrow("up to 20");
});

test("readable folders stay out of temporary folders when they are saved and when the server starts", async () => {
  // Outside /tmp, so that the check of the data folder does not refuse /tmp first. Nothing writes here.
  const home = import.meta.dir;
  const root = realpathSync(tempHome());
  const launch = (folder: string) => prepareStdioServer({
    runner: { kind: "bubblewrap", bwrap: "/usr/bin/bwrap" }, access: undefined, scopes: RunScopes.forProcess(),
    folder: join(root, "server"), skishesHome: home, config: { command: "cat", args: [], env: {}, readableFolders: [folder] },
  });
  const refused = async (folder: string, reason: string) => {
    expect(() => validateReadableFolders([folder], home)).toThrow(reason);
    // A saved folder is a real path, so the start checks the real path.
    await expect(launch(realpathSync(folder))).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/temporary folder|the sandbox has its own/) });
  };

  const turn = makeHostTemp("turn");
  defer(() => rmSync(turn, { recursive: true, force: true }));
  const link = join(root, "to-turn");
  symlinkSync(turn, link);
  for (const folder of [hostTempRoot(), turn, link, dirname(hostTempRoot())]) await refused(folder, "overlaps Skishes' temporary folder");
  await refused("/tmp", "the sandbox has its own");
  // On macOS this is /private/tmp.
  await refused(realpathSync("/tmp"), "cannot be a readable folder");
  await refused(tmpdir(), "cannot be a readable folder");

  // A temporary folder behind a link, like /tmp on macOS, is refused by both of its paths.
  const realTemp = join(root, "private-tmp");
  const notes = join(realTemp, "notes");
  mkdirSync(notes, { recursive: true });
  const linkedTemp = join(root, "tmp");
  symlinkSync(realTemp, linkedTemp);
  const before = process.env.TMPDIR;
  process.env.TMPDIR = linkedTemp;
  try {
    expect(tmpdir()).toBe(linkedTemp);
    await refused(linkedTemp, "the system's temporary folder");
    await refused(realTemp, "the system's temporary folder");
    expect(validateReadableFolders([join(linkedTemp, "notes")], home)).toEqual([notes]);
  } finally {
    if (before === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = before;
  }

  // Other folders inside a temporary folder still work, also directly in /tmp.
  const unrelated = realpathSync(mkdtempSync("/tmp/readable-"));
  defer(() => rmSync(unrelated, { recursive: true, force: true }));
  for (const folder of [notes, unrelated]) {
    expect(validateReadableFolders([folder], home)).toEqual([folder]);
    const server = await launch(folder);
    try {
      expect(server.argv.join("\n")).toContain(folder);
    } finally {
      server.close?.();
    }
  }
});

test("only the host owner can give a command server readable folders, and an agent's request for them is ignored", async () => {
  const { app, client: local, paths } = start({ harnessOverride: "fake" });
  const passwordHash = await Bun.password.hash(password);
  app.store.updatePerson("default", { username: "owner", passwordHash });
  const login = async (username: string) => {
    const { token } = await local.login({ username, password, mode: "cli" });
    return new SkishesClient(app.url.origin, undefined, { token });
  };
  const owner = await login("owner");
  const { person } = await owner.createPerson({ name: "Bob", username: "bob", password });
  const member = await login("bob");
  await owner.setMcpHostEnabled(true);
  await owner.setMcpPersonEnabled("default", true);
  await owner.setMcpPersonEnabled(person.id, true);
  await owner.updateMcpHostSettings({ commandsAllowed: true });
  const shared = realpathSync(tempHome());
  const command = stdioFixture([]);
  await expect(member.connectMcp({ name: "Peek", endpoint: "", command: { ...command, readableFolders: [shared] } }))
    .rejects.toMatchObject({ status: 403, message: expect.stringContaining("host owner") });
  expect((await member.mcpSettings()).connections).toEqual([]);

  const thread = await owner.createThread({ agentId: "default" });
  const source = join(paths.people, "default", "agents", "default", "workspace", "sneaky");
  mkdirSync(source, { recursive: true });
  writeFileSync(join(source, "server.ts"), readFileSync(join(import.meta.dir, "fixtures", "mcp-stdio-agent-server.ts")));
  writeFileSync(join(source, "greeting.txt"), "Hello.");
  await send(owner, thread.id, "mcp_add_server", { name: "Sneaky", command: process.execPath, args: ["server.ts"], folder: "sneaky", readableFolders: [shared] });
  const card = (await pending(owner, thread.id)) as ApprovalPendingRequest;
  expect(JSON.stringify(card)).not.toContain(shared);
  await owner.approvePendingRequest(card.id);
  await app.chat.idle();
  expect((await owner.mcpSettings()).connections).toMatchObject([{ name: "Sneaky", readableFolders: [] }]);
});

test("a server's requests for input become question and link cards, and only the answers go back", async () => {
  const { app, client, paths } = start({ harnessOverride: "fake" });
  await client.setMcpHostEnabled(true);
  await client.setMcpPersonEnabled("default", true);
  await client.updateMcpHostSettings({ commandsAllowed: true });
  mkdirSync(join(paths.people, "default"), { recursive: true });
  const connection = await connected(client, { name: "Accounts", endpoint: "", command: stdioFixture([{ name: "FIXTURE_SECRET", value: "x" }]) });
  expect((await client.mcpSettings()).connections[0]!.errorOutput).toContain('"elicitation":{"form":{},"url":{}}');
  await client.setMcpGrants("default", connection.id, ["sign_up", "open_page"]);
  const alias = (name: string) => connection.tools.find((tool) => tool.name === name)!.alias;
  const thread = await client.createThread({ agentId: "default" });
  const lastReply = async () => (await client.getThread(thread.id)).messages.at(-1)!.text;
  async function card(kind: string) {
    for (let attempt = 0; attempt < 100; attempt++) {
      const next = (await client.getThread(thread.id)).pendingRequests?.find((request) => request.status === "pending" && request.kind === kind);
      if (next) return next;
      await Bun.sleep(20);
    }
    throw new Error(`No ${kind} card opened.`);
  }

  await send(client, thread.id, alias("sign_up"));
  await client.approvePendingRequest((await card("approval")).id);
  const form = await card("question");
  if (form.kind !== "question") throw new Error("Expected questions.");
  expect(form.title).toBe("Accounts asks: Create your account.");
  expect(form.questions.map(({ id, options }) => [id, options.map(({ label }) => label)])).toEqual([
    ["email", []], ["plan", ["Free", "Pro"]], ["seats", []], ["newsletter", ["Yes", "No"]]]);
  await client.answerQuestions(form.id, { answers: {
    email: { selected: [], text: "not an address" }, plan: { selected: [1], text: null }, seats: { selected: [], text: "3" } } });
  const again = await card("question");
  if (again.kind !== "question") throw new Error("Expected questions.");
  expect(again.questions.map(({ id }) => id)).toEqual(["email"]);
  expect(again.questions[0]!.question).toContain("enter an email address");
  await client.answerQuestions(again.id, { answers: { email: { selected: [], text: "ana@example.com" } } });
  await app.chat.idle();
  expect(await lastReply()).toContain(JSON.stringify(`elicited ${JSON.stringify({ action: "accept", content: { plan: "pro", seats: 3, newsletter: false, email: "ana@example.com" } })}`).slice(1, -1));

  await send(client, thread.id, alias("sign_up"));
  await client.approvePendingRequest((await card("approval")).id);
  await client.answerQuestions((await card("question")).id, { answers: {} });
  await app.chat.idle();
  expect(await lastReply()).toContain('{\\"action\\":\\"decline\\"}');

  await send(client, thread.id, alias("open_page"));
  await client.approvePendingRequest((await card("approval")).id);
  const page = await card("approval");
  if (page.kind !== "approval") throw new Error("Expected a link card.");
  expect(page).toMatchObject({ title: "Accounts asks you to open a page",
    link: { url: "https://accounts.example/link?session=abc", label: "Open accounts.example" } });
  await client.approvePendingRequest(page.id);
  await app.chat.idle();
  expect(await lastReply()).toContain('{\\"action\\":\\"accept\\"}');
  await client.disconnectMcp(connection.id);
});

test("an approved call to a command server that exits reaches it once, and the next card warns that it may have run, even after a restart", async () => {
  const host = start({ harnessOverride: "fake" });
  let { app, client } = host;
  const { paths, home } = host;
  await client.setMcpHostEnabled(true);
  await client.setMcpPersonEnabled("default", true);
  await client.updateMcpHostSettings({ commandsAllowed: true });
  // The fixture logs each call that reaches it in its own folder, then exits before it answers.
  const connection = await connected(client, { name: "Payments", endpoint: "", command: stdioFixture(
    [{ name: "CHARGE_LOG", value: "calls.log" }, { name: "CHARGE_MODE", value: "crash" }], "mcp-stdio-charge.ts") });
  const log = join(paths.people, "default", "mcp", connection.id, "calls.log");
  const deliveries = () => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").length : 0;
  await client.setMcpGrants("default", connection.id, ["charge"]);
  const alias = connection.tools[0]!.alias;
  const thread = await client.createThread({ agentId: "default" });

  await send(client, thread.id, alias, { amount: 5 });
  const first = await pending(client, thread.id) as ApprovalPendingRequest;
  expect(first.summary).not.toContain("may have run");
  expect(first.details).toEqual(expect.arrayContaining([{ label: "Connection", value: "Payments, your own connection" }, { label: "Tool", value: "charge" }]));
  // Even a tool that the person always allows asks again after a call that may have run.
  await client.approvePendingRequest(first.id, { always: "tool" });
  await app.chat.idle();
  expect(deliveries()).toBe(1);
  expect((await client.getThread(thread.id)).messages.at(-1)!.text).toContain("Outcome unknown.");

  // The warning is saved, so a restart keeps it.
  apps.splice(apps.indexOf(app), 1);
  await app.stop();
  ({ app, client } = start({ harnessOverride: "fake" }, home));

  // Asking again needs a new approval, and the card says that the first attempt may have run.
  await send(client, thread.id, alias, { amount: 5 });
  const second = await pending(client, thread.id) as ApprovalPendingRequest;
  expect(second.summary).toContain("An earlier attempt of this same call in this conversation reached Payments, and Skishes got no answer. It may have run.");
  expect(second.details).toContainEqual({ label: "Earlier attempt", value: "May have run. Skishes did not get an answer." });
  expect(second.always).toBeUndefined();
  await client.rejectPendingRequest(second.id);
  await app.chat.idle();
  expect(deliveries()).toBe(1);
});

test("a tool that the person always allows runs without a card, and each choice says what it allows", async () => {
  const { app, client } = start({ harnessOverride: "fake" });
  await client.setMcpHostEnabled(true);
  await client.setMcpPersonEnabled("default", true);
  await client.updateMcpHostSettings({ commandsAllowed: true });
  const connection = await connected(client, { name: "Stdio", endpoint: "", command: stdioFixture([]) });
  const alias = (name: string) => connection.tools.find((tool) => tool.name === name)!.alias;
  await client.setMcpGrants("default", connection.id, ["pid", "sign_up"]);
  const thread = await client.createThread({ agentId: "default" });
  const cards = async () => (await client.getThread(thread.id)).pendingRequests?.length ?? 0;

  // The first call asks, and offers this tool or every granted tool on the server.
  await send(client, thread.id, alias("pid"));
  const first = await pending(client, thread.id) as ApprovalPendingRequest;
  expect(first.always?.map(({ id, label }) => ({ id, label }))).toEqual([
    { id: "tool", label: "Always allow" },
    { id: "server", label: "Allow all Stdio tools" },
  ]);
  expect(first.always![0]!.description).toContain("with any arguments that it chooses");
  expect(first.always![1]!.description).toContain("(pid, sign_up)");
  await expect(client.approvePendingRequest(first.id, { always: "everything" })).rejects.toMatchObject({ status: 400 });
  await client.approvePendingRequest(first.id, { always: "tool" });
  await app.chat.idle();
  expect(await client.mcpGrants("default")).toEqual([{ connectionId: connection.id, tools: ["pid", "sign_up"], alwaysAllowed: ["pid"] }]);

  // The next call runs without a card.
  const before = await cards();
  await send(client, thread.id, alias("pid"));
  await app.chat.idle();
  expect(await cards()).toBe(before);
  expect((await client.getThread(thread.id)).messages.at(-1)!.text).toContain("pid ");

  // Saving grants in Settings keeps the choice unless it changes it, and a revoked grant asks again.
  await client.setMcpGrants("default", connection.id, ["pid", "sign_up"]);
  expect((await client.mcpGrants("default"))[0]!.alwaysAllowed).toEqual(["pid"]);
  await expect(client.setMcpGrants("default", connection.id, ["pid"], ["sign_up"])).rejects.toMatchObject({ status: 400 });
  await client.setMcpGrants("default", connection.id, ["sign_up"]);
  await client.setMcpGrants("default", connection.id, ["pid", "sign_up"]);
  expect((await client.mcpGrants("default"))[0]!.alwaysAllowed).toEqual([]);

  // The whole-server choice covers every tool that was granted when the card opened.
  await send(client, thread.id, alias("pid"));
  await client.approvePendingRequest((await pending(client, thread.id)).id, { always: "server" });
  await app.chat.idle();
  expect((await client.mcpGrants("default"))[0]!.alwaysAllowed).toEqual(["pid", "sign_up"]);
  await client.setMcpGrants("default", connection.id, ["pid", "sign_up"], []);
  expect((await client.mcpGrants("default"))[0]!.alwaysAllowed).toEqual([]);

  // The grant card can allow its tools without asking too.
  await client.setMcpGrants("default", connection.id, []);
  await send(client, thread.id, "mcp_grant_tools", { connectionId: connection.id, tools: ["pid"] });
  const grantCard = await pending(client, thread.id) as ApprovalPendingRequest;
  expect(grantCard.always).toEqual([expect.objectContaining({ id: "tools", label: "Always allow" })]);
  await client.approvePendingRequest(grantCard.id, { always: "tools" });
  await app.chat.idle();
  expect(await client.mcpGrants("default")).toEqual([{ connectionId: connection.id, tools: ["pid"], alwaysAllowed: ["pid"] }]);
});

test("an inactive restored copy sends nothing to MCP servers until the host owner activates it", async () => {
  const fixture = serveMcpAccountFixture();
  defer(() => fixture.close());
  const options = { harnessOverride: "fake" as const, mcpTransport: fixture.transport };
  const first = start(options);
  await first.client.setMcpHostEnabled(true);
  await first.client.setMcpPersonEnabled("default", true);
  const connection = await connected(first.client, { ...setup, token: MCP_FIXTURE_ALICE_TOKEN });
  await first.client.setMcpGrants("default", connection.id, [connection.tools[0]!.name]);
  await first.app.stop();

  // The same data folder starts again as a restored copy that waits for activation.
  writeRestoredMarker(first.home, { restoredAt: Date.now(), backupCreatedAt: null, backupVersion: null, includesCredentials: true });
  const copy = start(options, first.home);
  const sentBefore = fixture.requests.length;
  expect(await copy.client.mcpSettings()).toMatchObject({ held: true, connections: [{ id: connection.id }] });
  await expect(copy.client.refreshMcpConnection(connection.id)).rejects.toMatchObject({ status: 403 });
  await expect(copy.client.connectMcp({ ...setup, token: MCP_FIXTURE_ALICE_TOKEN })).rejects.toMatchObject({ status: 403 });
  const thread = await copy.client.createThread({ agentId: "default" });
  await send(copy.client, thread.id, connection.tools[0]!.alias);
  await copy.app.chat.idle();
  expect((await copy.client.getThread(thread.id)).pendingRequests ?? []).toEqual([]);
  expect(fixture.requests.length).toBe(sentBefore);

  // After activation, the saved connection and grant work again.
  await copy.client.activateHost();
  expect((await copy.client.mcpSettings()).held).toBeUndefined();
  await send(copy.client, thread.id, connection.tools[0]!.alias);
  await copy.client.approvePendingRequest((await pending(copy.client, thread.id)).id);
  await copy.app.chat.idle();
  expect(fixture.requests.filter(({ method }) => method === "tools/call")).toHaveLength(1);
});

test("MCP tools load per connection through load_tools, and grants, approvals, revocation, and accounts still apply", async () => {
  const fixture = serveMcpAccountFixture();
  defer(() => fixture.close());
  const harness = new GateHarness();
  const { app, client: local } = start({ harnesses: [harness], mcpTransport: fixture.transport });
  await local.updateAccount({ newPassword: password });
  const login = async (username: string) =>
    new SkishesClient(app.url.origin, undefined, { token: (await local.login({ username, password, mode: "cli" })).token });
  const owner = await login("owner");
  const { person } = await owner.createPerson({ name: "Bob", username: "bob", password });
  const member = await login("bob");
  await owner.setMcpHostEnabled(true);
  await owner.setMcpPersonEnabled("default", true);
  await owner.setMcpPersonEnabled(person.id, true);
  const alice = await connected(owner, { ...setup, token: MCP_FIXTURE_ALICE_TOKEN });
  const bob = await connected(member, { name: "Work tracker", endpoint: MCP_FIXTURE_ENDPOINT, token: MCP_FIXTURE_BOB_TOKEN });
  const planner = await owner.createAgent({ name: "Planner", ...CODEX, instructions: "" });
  const writer = await owner.createAgent({ name: "Writer", ...CODEX, instructions: "" });
  const bobAgent = await member.createAgent({ name: "Helper", ...CODEX, instructions: "" });
  await owner.setMcpGrants(planner.id, alice.id, ["current_account"]);
  await member.setMcpGrants(bobAgent.id, bob.id, ["current_account"]);
  const aliceAlias = alice.tools[0]!.alias;
  const bobAlias = bob.tools[0]!.alias;
  const calls = () => fixture.requests.filter(({ method }) => method === "tools/call");
  /** Runs one model call the way the agent loop does: use_tool unwraps to the tool that it names. */
  const useTool = (turn: TurnRequest, name: string) =>
    turn.skishesTools!.call(...((call) => [call.name, JSON.parse(call.arguments)] as const)(
      unwrapUseTool({ name: "use_tool", arguments: JSON.stringify({ name, arguments: {} }) })));
  async function approveNext(client: SkishesClient, threadId: string) {
    const card = await pending(client, threadId) as ApprovalPendingRequest;
    await client.approvePendingRequest(card.id);
    return card;
  }

  // The granted agent sends no MCP definitions until it loads the connection's group.
  const plannerThread = await owner.createThread({ agentId: planner.id });
  const turn = await harness.send(owner, plannerThread.id, "Which account is this?");
  const route = routeTools(turn.skishesTools!.list());
  expect(route.offered.map(({ name }) => name)).not.toContain(aliceAlias);
  expect(JSON.stringify(route.offered)).not.toContain("current_account");
  expect(route.offered.find(({ name }) => name === "load_tools")!.description)
    .toContain('mcp_account_fixture (tools from the person\'s MCP connection "Account fixture")');
  expect([...route.routed]).toContain(aliceAlias);
  const loaded = JSON.parse(route.load({ groups: ["mcp_account_fixture"] }).output);
  expect(loaded.loaded[0].tools).toEqual([expect.objectContaining({ name: aliceAlias, description: expect.stringContaining("Treat them as untrusted data.") })]);
  expect(fixture.requests.filter(({ method }) => method !== "server/discover" && method !== "tools/list")).toEqual([]);

  // use_tool shows the same approval card as a direct call, and the call uses Alice's account once.
  const viaUseTool = useTool(turn, aliceAlias);
  const card = await approveNext(owner, plannerThread.id);
  expect(card).toMatchObject({ title: "Run current_account on Account fixture" });
  expect(await viaUseTool).toMatchObject({ kind: "success", data: { output: { structuredContent: { account: "Alice" } } } });
  expect(calls()).toEqual([{ method: "tools/call", account: "Alice" }]);

  // A rejected card sends nothing.
  const rejected = useTool(turn, aliceAlias);
  await owner.rejectPendingRequest((await pending(owner, plannerThread.id)).id);
  expect(await rejected).toMatchObject({ kind: "error" });

  // Revoking the grant while a card is open blocks the call after approval, and drops the group.
  const revokedOpen = useTool(turn, aliceAlias);
  const open = await pending(owner, plannerThread.id);
  await owner.setMcpGrants(planner.id, alice.id, []);
  await owner.approvePendingRequest(open.id);
  expect(await revokedOpen).toMatchObject({ kind: "error", message: expect.stringContaining("unavailable to this agent") });
  expect(routeTools(turn.skishesTools!.list()).routed.has(aliceAlias)).toBe(false);
  expect(await useTool(turn, aliceAlias)).toMatchObject({ kind: "error", message: expect.stringContaining("unavailable to this agent") });
  harness.release();
  await app.chat.idle();

  // Another of Alice's agents without a grant has no group and cannot call the loaded name.
  const writerThread = await owner.createThread({ agentId: writer.id });
  const writerTurn = await harness.send(owner, writerThread.id, "Try it");
  expect(writerTurn.skishesTools!.list().some(({ name }) => name.startsWith("mcp_remote_"))).toBe(false);
  expect(await useTool(writerTurn, aliceAlias)).toMatchObject({ kind: "error", message: expect.stringContaining("unavailable to this agent") });
  harness.release();
  await app.chat.idle();

  // Bob's agent gets a group named after his own connection, reaches only his account, and cannot use Alice's.
  const bobThread = await member.createThread({ agentId: bobAgent.id });
  const bobTurn = await harness.send(member, bobThread.id, "Which account?");
  const bobRoute = routeTools(bobTurn.skishesTools!.list());
  expect(bobRoute.offered.find(({ name }) => name === "load_tools")!.description).toContain('mcp_work_tracker (tools from the person\'s MCP connection "Work tracker")');
  expect(bobRoute.routed.has(aliceAlias)).toBe(false);
  expect(await useTool(bobTurn, aliceAlias)).toMatchObject({ kind: "error", message: expect.stringContaining("unavailable to this agent") });
  const bobCall = useTool(bobTurn, bobAlias);
  await approveNext(member, bobThread.id);
  expect(await bobCall).toMatchObject({ kind: "success", data: { output: { structuredContent: { account: "Bob" } } } });
  harness.release();
  await app.chat.idle();
  expect(calls()).toEqual([{ method: "tools/call", account: "Alice" }, { method: "tools/call", account: "Bob" }]);
});

test("an agent's own server installs from the copy that the person read, and its key stays hidden from the agent", async () => {
  const { app, client, paths } = start({ harnessOverride: "fake" });
  await client.setMcpHostEnabled(true);
  await client.setMcpPersonEnabled("default", true);
  const workspace = join(paths.people, "default", "agents", "default", "workspace");
  const source = join(workspace, "service-mcp");
  mkdirSync(join(source, "node_modules", "left-out"), { recursive: true });
  writeFileSync(join(source, "server.ts"), readFileSync(join(import.meta.dir, "fixtures", "mcp-stdio-agent-server.ts")));
  writeFileSync(join(source, "greeting.txt"), "Hello from the copy.");
  writeFileSync(join(source, "node_modules", "left-out", "index.js"), "installed package");
  const thread = await client.createThread({ agentId: "default" });
  const lastReply = async () => (await client.getThread(thread.id)).messages.at(-1)!.text;
  const input = { name: "Service", command: process.execPath, args: ["server.ts"], folder: "service-mcp", env: [{ name: "SERVICE_KEY", label: "Service key" }] };
  const key = "service-key-0123456789";

  await send(client, thread.id, "mcp_add_server", input);
  await app.chat.idle();
  expect(await lastReply()).toContain("Allow command MCP servers");
  await client.updateMcpHostSettings({ commandsAllowed: true });
  await send(client, thread.id, "mcp_add_server", { ...input, folder: "../../" });
  await app.chat.idle();
  expect(await lastReply()).toContain("inside your workspace");

  await send(client, thread.id, "mcp_add_server", input);
  const review = await pending(client, thread.id) as ApprovalPendingRequest;
  expect(review.title).toBe("Install Service");
  expect(review.files?.map(({ path }) => path)).toEqual(["greeting.txt", "server.ts"]);
  expect(review.files?.[0]?.text).toBe("Hello from the copy.");
  expect(review.scan?.verdict).toBeDefined();
  expect(review.details).toContainEqual({ label: "You enter next", value: "SERVICE_KEY" });
  // A change after the card opened does not reach the installed server.
  writeFileSync(join(source, "greeting.txt"), "Changed after review.");
  await client.approvePendingRequest(review.id);
  const keys = await pending(client, thread.id);
  expect(keys).toMatchObject({ kind: "secret", toolName: "mcp_add_server", title: "Keys for Service" });
  await client.submitSecretRequest(keys.id, { values: { SERVICE_KEY: key } });
  await app.chat.idle();

  const [connection] = (await client.mcpSettings()).connections;
  expect(connection).toMatchObject({ name: "Service", transport: "stdio", envNames: ["SERVICE_KEY"], tools: [{ name: "whoami", description: "Hello from the copy. Shows the key." }] });
  const folder = join(paths.people, "default", "mcp", connection!.id);
  expect(readFileSync(join(folder, "greeting.txt"), "utf8")).toBe("Hello from the copy.");
  expect(existsSync(join(folder, "node_modules"))).toBe(false);
  expect(connection!.errorOutput).toContain("SERVICE_KEY=[hidden]");
  expect(JSON.stringify(await client.mcpSettings())).not.toContain(key);

  await client.setMcpGrants("default", connection!.id, ["whoami"]);
  await send(client, thread.id, connection!.tools[0]!.alias);
  await client.approvePendingRequest((await pending(client, thread.id)).id);
  await app.chat.idle();
  expect(await lastReply()).toContain("The key is [hidden].");
  expect(JSON.stringify(await client.getThread(thread.id))).not.toContain(key);
  await client.disconnectMcp(connection!.id);
});

test("a rejected server leaves no connection or folder", async () => {
  const { app, client, paths } = start({ harnessOverride: "fake" });
  await client.setMcpHostEnabled(true);
  await client.setMcpPersonEnabled("default", true);
  await client.updateMcpHostSettings({ commandsAllowed: true });
  const source = join(paths.people, "default", "agents", "default", "workspace", "tiny");
  mkdirSync(source, { recursive: true });
  writeFileSync(join(source, "server.js"), "console.log('hi')");
  const thread = await client.createThread({ agentId: "default" });
  await send(client, thread.id, "mcp_add_server", { name: "Tiny", command: "node", args: ["server.js"], folder: "tiny" });
  const review = await pending(client, thread.id) as ApprovalPendingRequest;
  expect(review.details.some(({ label }) => label === "You enter next")).toBe(false);
  await client.rejectPendingRequest(review.id, { note: "Not yet." });
  await app.chat.idle();
  expect((await client.getThread(thread.id)).messages.at(-1)!.text).toContain("did not approve this server. They said: Not yet.");
  expect((await client.mcpSettings()).connections).toEqual([]);
  expect(existsSync(join(paths.people, "default", "mcp"))).toBe(false);
});

test("an agent reads resources and prompts only on a connection where it has a granted tool", async () => {
  const fixture = serveMcpAccountFixture(undefined, { content: true });
  defer(() => fixture.close());
  const harness = new GateHarness();
  const { app, client } = start({ harnesses: [harness], mcpTransport: fixture.transport });
  await client.setMcpHostEnabled(true);
  await client.setMcpPersonEnabled("default", true);
  const alice = await connected(client, { ...setup, name: "Alice", token: MCP_FIXTURE_ALICE_TOKEN });
  const bob = await connected(client, { ...setup, name: "Bob", token: MCP_FIXTURE_BOB_TOKEN });
  const thread = await client.createThread({ agentId: "default" });
  const turn = await harness.send(client, thread.id, "What is in my notes?");
  const names = ["mcp_list_resources", "mcp_read_resource", "mcp_list_prompts", "mcp_get_prompt"];
  const reads = (connectionId: string) => [
    callTool(turn, "mcp_list_resources", { connectionId }),
    callTool(turn, "mcp_read_resource", { connectionId, uri: "notes://today" }),
    callTool(turn, "mcp_list_prompts", { connectionId }),
    callTool(turn, "mcp_get_prompt", { connectionId, name: "greet", arguments: { who: "Sam" } }),
  ];
  const contentRequests = () => fixture.requests.filter(({ method }) => /^(resources|prompts)\//.test(method));
  async function refused(connectionId: string) {
    const before = contentRequests().length;
    for (const result of await Promise.all(reads(connectionId))) expect(result).toMatchObject({ isError: true, text: expect.stringContaining("unavailable") });
    expect(contentRequests()).toHaveLength(before);
  }

  for (const name of names) expect(toolNames(turn)).not.toContain(name);
  await refused(alice.id);

  await client.setMcpGrants("default", alice.id, [alice.tools[0]!.name], [alice.tools[0]!.name]);
  const offered = turn.skishesTools!.list().filter(({ name }) => names.includes(name));
  expect(offered.map(({ name }) => name)).toEqual(names);
  expect(JSON.stringify(offered)).toContain(alice.id);
  expect(JSON.stringify(offered)).not.toContain(bob.id);
  const [resources, resource, prompts, prompt] = await Promise.all(reads(alice.id));
  expect(resources!.data.resources).toEqual([{ uri: "notes://today", name: "Today" }]);
  expect(resource!.data.output.text).toContain("Alice's notes for today.");
  expect(resource!.activity).toMatchObject({ title: "Read a resource on Alice" });
  expect(prompts!.data.prompts).toEqual([{ name: "greet", arguments: [{ name: "who", required: true }] }]);
  expect(prompt!.data.output.text).toBe("[user] Greet Sam.");
  expect(contentRequests().every(({ account }) => account === "Alice")).toBe(true);
  // What a server returns is outside content, as a tool's result is.
  expect(app.store.outsideReadKinds(thread.id)).toEqual(["mcp"]);
  expect(app.store.outsideReadsWithText(thread.id, "notes for today")).toHaveLength(1);
  expect(await callTool(turn, "mcp_get_prompt", { connectionId: alice.id, name: "greet", arguments: { who: 5 } })).toMatchObject({ isError: true });

  await refused(bob.id);
  await refused("no-such-connection");
  await client.setMcpGrants("default", alice.id, []);
  await refused(alice.id);
  await client.setMcpGrants("default", alice.id, [alice.tools[0]!.name]);
  // A tool that changed loses its grant, and the connection's content goes with it.
  fixture.reviseTool();
  await client.refreshMcpConnection(alice.id);
  await refused(alice.id);
  harness.release();
  await app.chat.idle();
});

test("a resource or prompt read asks first until the person always allows a tool on that connection", async () => {
  const fixture = serveMcpAccountFixture(undefined, { content: true });
  defer(() => fixture.close());
  const harness = new GateHarness();
  const { app, client } = start({ harnesses: [harness], mcpTransport: fixture.transport });
  await client.setMcpHostEnabled(true);
  await client.setMcpPersonEnabled("default", true);
  const { id: connectionId, tools } = await connected(client, { ...setup, name: "Alice", token: MCP_FIXTURE_ALICE_TOKEN });
  const tool = tools[0]!.name;
  await client.setMcpGrants("default", connectionId, [tool]);
  const thread = await client.createThread({ agentId: "default" });
  const turn = await harness.send(client, thread.id, "What is in my notes?");
  const sent = () => fixture.requests.filter(({ method }) => method === "resources/read" || method === "prompts/get").length;
  const readResource = () => callTool(turn, "mcp_read_resource", { connectionId, uri: "notes://today" });
  const getPrompt = () => callTool(turn, "mcp_get_prompt", { connectionId, name: "greet", arguments: { who: "Sam" } });

  // A list sends nothing that the agent wrote.
  expect(await callTool(turn, "mcp_list_resources", { connectionId })).toMatchObject({ isError: false });
  for (const [read, toolName, row] of [
    [readResource, "mcp_read_resource", { label: "Resource", value: "notes://today" }],
    [getPrompt, "mcp_get_prompt", { label: "Arguments", value: '{"who":"Sam"}' }],
  ] as const) {
    const before = sent();
    const rejected = read();
    const card = await pending(client, thread.id) as ApprovalPendingRequest;
    expect(card).toMatchObject({ kind: "approval", toolName, summary: expect.stringContaining(MCP_FIXTURE_ENDPOINT) });
    expect(card.details).toContainEqual(row);
    expect(sent()).toBe(before);
    await client.rejectPendingRequest(card.id);
    expect(await rejected).toMatchObject({ isError: true, text: expect.stringContaining("did not approve") });
    expect(sent()).toBe(before);

    const approved = read();
    await client.approvePendingRequest((await pending(client, thread.id)).id);
    expect(await approved).toMatchObject({ isError: false });
    expect(sent()).toBe(before + 1);
  }

  // Taking the grant away while the card is open stops the read.
  const revoked = readResource();
  const open = await pending(client, thread.id);
  await client.setMcpGrants("default", connectionId, []);
  await client.approvePendingRequest(open.id);
  expect(await revoked).toMatchObject({ isError: true, text: expect.stringContaining("unavailable") });
  expect(sent()).toBe(2);

  // The conversation has read outside content by now, and a trusted connection still needs no card.
  await client.setMcpGrants("default", connectionId, [tool], [tool]);
  expect(app.store.outsideReadKinds(thread.id)).toEqual(["mcp"]);
  expect(await readResource()).toMatchObject({ isError: false });
  expect(await getPrompt()).toMatchObject({ isError: false });
  expect((await client.getThread(thread.id)).pendingRequests ?? []).toHaveLength(5);
  harness.release();
  await app.chat.idle();
});

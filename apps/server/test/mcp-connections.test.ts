import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SkishesClient } from "@skishes/protocol";
import { resolvePaths } from "../src/config.ts";
import { MCP_FIXTURE_ALICE_TOKEN, MCP_FIXTURE_BOB_TOKEN, MCP_FIXTURE_ENDPOINT, serveMcpAccountFixture } from "./fixtures/mcp-account.ts";
import { createTestApp } from "./fixtures/test-app.ts";

const setup = { name: "Account fixture", endpoint: MCP_FIXTURE_ENDPOINT };
const password = "fixture-household-password";

async function withFixture(run: (fixture: ReturnType<typeof serveMcpAccountFixture>, client: SkishesClient,
  app: ReturnType<typeof createTestApp>, paths: ReturnType<typeof resolvePaths>) => Promise<void>,
  record?: Parameters<typeof serveMcpAccountFixture>[0]) {
  const home = mkdtempSync(join(tmpdir(), "skishes-mcp-integration-"));
  const paths = resolvePaths({ SKISHES_HOME: home });
  const fixture = serveMcpAccountFixture(record);
  const app = createTestApp({ paths, hostname: "127.0.0.1", port: 0, harnessOverride: "fake", mcpTransport: fixture.transport });
  try {
    await run(fixture, new SkishesClient(app.url.origin), app, paths);
  } finally {
    await app.stop();
    await fixture.close();
    rmSync(home, { recursive: true, force: true });
  }
}

async function pending(client: SkishesClient, threadId: string) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const next = (await client.getThread(threadId)).pendingRequests?.find(({ status }) => status === "pending");
    if (next) return next;
    await Bun.sleep(20);
  }
  throw new Error("The agent did not open a card.");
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
    expect(await owner.mcpSettings()).toEqual({ hostEnabled: false, personEnabled: false, connections: [] });
    await expect(member.setMcpHostEnabled(true)).rejects.toMatchObject({ status: 403 });
    await owner.setMcpHostEnabled(true);
    await expect(member.connectMcp(setup)).rejects.toMatchObject({ status: 403 });
    await expect(member.setMcpPersonEnabled(person.id, true)).rejects.toMatchObject({ status: 403 });
    expect(fixture.requests).toEqual([]);
    await owner.setMcpPersonEnabled("default", true);
    await owner.setMcpPersonEnabled(person.id, true);

    const alice = await owner.connectMcp({ ...setup, token: MCP_FIXTURE_ALICE_TOKEN });
    const bob = await member.connectMcp({ ...setup, token: MCP_FIXTURE_BOB_TOKEN });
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
    expect(await owner.mcpGrants("default")).toEqual([{ connectionId: alice.id, tools: [aliceTool.name] }]);
    await owner.setMcpHostEnabled(true);
    fixture.reviseTool();
    const refreshed = await owner.refreshMcpConnection(alice.id);
    expect(refreshed.tools[0]?.alias).toBe(aliceTool.alias);
    expect(await owner.mcpGrants("default")).toEqual([]);
    expect(await member.mcpGrants(memberAgent.id)).toEqual([{ connectionId: bob.id, tools: [bobTool.name] }]);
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
    expect(await client.mcpGrants("default")).toEqual([{ connectionId: connection!.id, tools: [tool.name] }]);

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

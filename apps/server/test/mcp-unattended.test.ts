// An agent's granted MCP tools in scheduled runs and in Discord and Slack threads, and how long a
// call's arguments may be with and without an approval card. Every server is a local fixture.
import { expect, test } from "bun:test";
import type { ApprovalPendingRequest, SkishesClient } from "@skishes/protocol";
import { EventBus } from "../src/bus.ts";
import { createMcpTransport } from "../src/mcp/client.ts";
import { McpConnections } from "../src/mcp/connections.ts";
import type { TurnRequest } from "../src/harness/types.ts";
import { callTool, toolNames } from "./fixtures/skishes-tools.ts";
import { MCP_FIXTURE_ENDPOINT, serveMcpAccountFixture } from "./fixtures/mcp-account.ts";
import { GateHarness, testHosts } from "./fixtures/test-app.ts";

const { defer, start } = testHosts();
const SETUP_TOOLS = ["mcp_connect", "mcp_add_server", "mcp_grant_tools"];

/** A host whose default agent has one granted tool. While `silent` is set, the server does the work and sends no answer. */
async function hostWithTool(options: { alwaysAllowed?: boolean } = {}) {
  const fixture = serveMcpAccountFixture();
  defer(() => fixture.close());
  const server = { silent: false };
  const transport = createMcpTransport({ fetch: async (_address, init) => {
    const response = await fetch(fixture.url, init);
    if (!server.silent || !String(init?.body).includes('"tools/call"')) return response;
    await response.arrayBuffer();
    throw new TypeError("The connection closed.");
  } });
  const harness = new GateHarness();
  const host = start({ harnesses: [harness], mcpTransport: transport });
  await host.client.setMcpHostEnabled(true);
  await host.client.setMcpPersonEnabled("default", true);
  const result = await host.client.connectMcp({ name: "Account", endpoint: MCP_FIXTURE_ENDPOINT });
  if (result.status !== "connected") throw new Error("The fixture asked for a sign-in.");
  const tool = result.connection.tools[0]!;
  await host.client.setMcpGrants("default", result.connection.id, [tool.name], options.alwaysAllowed ? [tool.name] : []);
  return {
    ...host, harness, server, alias: tool.alias, connectionId: result.connection.id,
    calls: () => fixture.requests.filter(({ method }) => method === "tools/call").length,
  };
}

type Host = Awaited<ReturnType<typeof hostWithTool>>;

function createTask(client: SkishesClient) {
  return client.createScheduledTask("default", { name: "Check", prompt: "Check the account.", schedule: { type: "daily", timeOfDay: "16:30" } });
}

async function runTask(host: Host, taskId: string): Promise<TurnRequest> {
  const turn = host.harness.nextTurn();
  await host.client.runScheduledTask(taskId);
  return turn;
}

async function endTurn({ harness, app }: Host) {
  harness.release();
  await app.chat.idle();
}

/** The access rules of this host, to check scopes that no turn in a test can have. */
function accessRules({ app }: Host) {
  return new McpConnections(app.store, app.secrets, createMcpTransport(), new EventBus(),
    { oauthFetch: fetch, getServerOrigin: () => app.url.origin } as unknown as ConstructorParameters<typeof McpConnections>[4]);
}

const cards = ({ app }: Host, request: TurnRequest) => app.requests.listForThread(request.skishesTools!.run.threadId) as ApprovalPendingRequest[];

async function pendingCard(host: Host, request: TurnRequest) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const card = cards(host, request).find(({ status }) => status === "pending");
    if (card) return card;
    await Bun.sleep(10);
  }
  throw new Error("No approval card opened.");
}

test("a scheduled run calls an always-allowed MCP tool without a card, and cannot set up servers or grants", async () => {
  const host = await hostWithTool({ alwaysAllowed: true });
  const task = await createTask(host.client);
  const run = await runTask(host, task.id);
  expect(run.skishesTools!.run.trigger).toBe("schedule");
  expect(toolNames(run)).toContain(host.alias);
  for (const name of SETUP_TOOLS) expect(toolNames(run)).not.toContain(name);

  expect(await callTool(run, host.alias)).toMatchObject({ isError: false });
  expect(host.calls()).toBe(1);
  const grant = await callTool(run, "mcp_grant_tools", { connectionId: host.connectionId, tools: ["current_account"] });
  expect(grant).toMatchObject({ isError: true, text: expect.stringContaining("only in a chat in the app") });
  expect(cards(host, run)).toEqual([]);

  // The person's switches apply during the run too.
  await host.client.setMcpPersonEnabled("default", false);
  expect(toolNames(run)).not.toContain(host.alias);
  expect(await callTool(run, host.alias)).toMatchObject({ isError: true });
  await host.client.setMcpPersonEnabled("default", true);
  await endTurn(host);

  // A scheduled script has no thread, so it gets no MCP tools.
  const script = host.app.runTokens.beginScriptRun({ agentId: "default", taskId: task.id });
  expect(accessRules(host).available(host.app.runTokens.verifyActiveRun(script.token)!)).toBe(false);
  script.end();
  expect(host.calls()).toBe(1);
});

test("a scheduled run asks before any other MCP tool, with a card that expires", async () => {
  const host = await hostWithTool();
  const run = await runTask(host, (await createTask(host.client)).id);
  const rejected = callTool(run, host.alias);
  const card = await pendingCard(host, run);
  expect(card.expiresAt).toBeGreaterThan(Date.now());
  expect(host.calls()).toBe(0);
  await host.client.rejectPendingRequest(card.id);
  expect(await rejected).toMatchObject({ isError: true, text: expect.stringContaining("did not approve") });
  expect(host.calls()).toBe(0);

  const approved = callTool(run, host.alias);
  await host.client.approvePendingRequest((await pendingCard(host, run)).id);
  expect(await approved).toMatchObject({ isError: false });
  expect(host.calls()).toBe(1);
  await endTurn(host);
});

test("after a scheduled call that may have run, the next runs of that task ask until the person approves", async () => {
  const host = await hostWithTool({ alwaysAllowed: true });
  const task = await createTask(host.client);
  const other = await createTask(host.client);
  const long = { text: "x".repeat(5_000) };

  host.server.silent = true;
  const first = await runTask(host, task.id);
  expect(await callTool(first, host.alias, { amount: 5 })).toMatchObject({ isError: true, text: expect.stringContaining("Outcome unknown.") });
  expect(host.calls()).toBe(1);
  await endTurn(host);
  host.server.silent = false;

  // The next run has a thread of its own, and still asks.
  const second = await runTask(host, task.id);
  expect(second.skishesTools!.run.threadId).not.toBe(first.skishesTools!.run.threadId);
  const rejected = callTool(second, host.alias, { amount: 5 });
  const card = await pendingCard(host, second);
  expect(card.summary).toContain("An earlier attempt of this same call in a run of this task reached Account");
  expect(card.always).toBeUndefined();
  await host.client.rejectPendingRequest(card.id);
  expect(await rejected).toMatchObject({ isError: true });
  // A call that is too long to review cannot skip the card.
  expect(await callTool(second, host.alias, long)).toMatchObject({ isError: true, text: expect.stringContaining("Use fewer arguments") });
  expect(host.calls()).toBe(1);
  await endTurn(host);

  // Another task has no unanswered call, so it does not ask.
  const unrelated = await runTask(host, other.id);
  expect(await callTool(unrelated, host.alias)).toMatchObject({ isError: false });
  expect(host.calls()).toBe(2);
  await endTurn(host);

  // An approved call that gets its answer clears the warning for later runs.
  const third = await runTask(host, task.id);
  const approved = callTool(third, host.alias, { amount: 5 });
  await host.client.approvePendingRequest((await pendingCard(host, third)).id);
  expect(await approved).toMatchObject({ isError: false });
  expect(await callTool(third, host.alias, long)).toMatchObject({ isError: false });
  expect(host.calls()).toBe(4);
  await endTurn(host);
});

test.each(["discord", "slack"] as const)("MCP tools work in the person's own %s threads, and setup stays in the app", async (source) => {
  const host = await hostWithTool({ alwaysAllowed: true });
  const thread = host.app.chat.createThread("default", { source }, "default");
  const turn = await host.harness.send(host.client, thread.id, "Which account?");
  expect(toolNames(turn)).toContain(host.alias);
  for (const name of SETUP_TOOLS) expect(toolNames(turn)).not.toContain(name);
  expect(await callTool(turn, host.alias)).toMatchObject({ isError: false });
  expect(await callTool(turn, "mcp_connect", { name: "Other", endpoint: MCP_FIXTURE_ENDPOINT })).toMatchObject({ isError: true });

  const rules = accessRules(host);
  const scope = { personId: "default", agentId: "default", threadId: thread.id, trigger: "chat" as const };
  expect(rules.available(scope)).toBe(true);
  expect(rules.available({ ...scope, personId: "someone-else" })).toBe(false);
  expect(rules.available({ ...scope, agentId: "another-agent" })).toBe(false);
  expect(rules.available({ ...scope, trigger: "agent" })).toBe(false);
  await endTurn(host);
});

test.each(["discord", "slack"] as const)("a shared %s channel's thread gets no MCP tools, also when the person continues or retries it in the app", async (source) => {
  const host = await hostWithTool({ alwaysAllowed: true });
  const thread = host.app.chat.createThread("default", { source, sharedChannel: true }, "default");
  const check = async (turn: TurnRequest) => {
    expect(toolNames(turn)).not.toContain(host.alias);
    expect(await callTool(turn, host.alias)).toMatchObject({ isError: true });
    await endTurn(host);
  };
  await check(await host.harness.send(host.client, thread.id, "Which account?"));
  const failed = host.app.store.latestMessage(thread.id)!;
  host.app.store.updateMessage(failed.id, { status: "failed", error: "The model is unavailable." });
  const retried = host.harness.nextTurn();
  await host.client.retryAnswer(thread.id, failed.id);
  await check(await retried);
  expect(host.calls()).toBe(0);

  const scope = { personId: "default", agentId: "default", threadId: thread.id, trigger: "chat" as const };
  expect(accessRules(host).available(scope)).toBe(false);
});

test("only a call that the person reviews has the 4,000-character limit on arguments", async () => {
  const host = await hostWithTool();
  const thread = await host.client.createThread({ agentId: "default" });
  const turn = await host.harness.send(host.client, thread.id, "Save this");
  const long = { text: "x".repeat(100_000) };
  expect(await callTool(turn, host.alias, long)).toMatchObject({ isError: true, text: expect.stringContaining("Use fewer arguments so the person can review") });
  expect(cards(host, turn)).toEqual([]);
  expect(host.calls()).toBe(0);

  await host.client.setMcpGrants("default", host.connectionId, ["current_account"], ["current_account"]);
  expect(await callTool(turn, host.alias, long)).toMatchObject({ isError: false });
  expect(host.calls()).toBe(1);
  expect(await callTool(turn, host.alias, { text: "x".repeat(128 * 1024) })).toMatchObject({ isError: true, text: expect.stringContaining("too large to send") });
  expect(host.calls()).toBe(1);

  // An unanswered long call saves a digest, not its arguments, and the same call still cannot run again unreviewed.
  host.server.silent = true;
  expect(await callTool(turn, host.alias, long)).toMatchObject({ isError: true, text: expect.stringContaining("Outcome unknown.") });
  expect(host.app.store.hostSetting("mcp-unknown-outcomes")!.length).toBeLessThan(1_000);
  expect(await callTool(turn, host.alias, long)).toMatchObject({ isError: true, text: expect.stringContaining("Use fewer arguments") });
  expect(host.calls()).toBe(2);
  await endTurn(host);
});

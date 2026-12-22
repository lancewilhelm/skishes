import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { callTool, type ToolReply } from "./fixtures/skishes-tools.ts";
import { testHosts } from "./fixtures/test-app.ts";
import { TEST_SCRIPT_RUNNER } from "./fixtures/script-runner.ts";
import type { HarnessAdapter, TurnOutcome, TurnRequest } from "../src/harness/types.ts";
import { McpOutcomeUnknownError } from "../src/mcp/client.ts";
import { McpConnections } from "../src/mcp/connections.ts";
import { MCP_UNKNOWN_OUTCOMES, mcpOutcomeKey } from "../src/store.ts";
import { FileDeviceKeys } from "../src/vault.ts";

const { startSignedIn, tempHome } = testHosts();
afterEach(() => mock.restore());
const PASSPHRASE = "correct horse battery staple";
const CANARY = `canary${crypto.randomUUID().replace(/-/g, "")}`;
const NEW_AGENT = { name: "Journal", harness: "fake", model: null, effort: null, fast: false, instructions: `Private words ${CANARY}` };

/** A fake provider that runs a script of tool calls for each agent, and records what each call answered. */
class ScriptedHarness implements HarnessAdapter {
  readonly id = "fake";
  readonly label = "Fake";
  readonly scripts = new Map<string, (request: TurnRequest) => Promise<void>>();
  async status() {
    return { id: this.id, label: this.label, program: "Fake", signIn: "machine" as const, ready: true };
  }
  async listModels() {
    return [{ id: "fake-1", name: "Fake 1", isDefault: true }];
  }
  async deleteSession() {}
  async close() {}
  async runTurn(request: TurnRequest): Promise<TurnOutcome> {
    await this.scripts.get(request.skishesTools!.run.agentId)?.(request);
    request.emit({ type: "text", text: `You said: ${request.input}` });
    return { status: "completed" };
  }
}

/** The files under `dir` that hold `text` as plain bytes. */
function filesWith(dir: string, text: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && readFileSync(join(entry.parentPath, entry.name)).includes(text))
    .map((entry) => join(entry.parentPath, entry.name));
}

async function hostWithLockedSkish() {
  const harness = new ScriptedHarness();
  const deviceKeys = new FileDeviceKeys(join(tempHome(), "device-key"));
  const host = await startSignedIn({ harnessOverride: "fake", harnesses: [harness], deviceKeys, scriptRunner: TEST_SCRIPT_RUNNER });
  const { app, client } = host;
  const { agent: journal } = await client.createLockedAgent(NEW_AGENT, PASSPHRASE);
  harness.scripts.set(journal.id, async (request) => {
    await callTool(request, "memory", { action: "add", block: "notes", text: `Note ${CANARY}` });
  });
  const thread = await client.createThread({ agentId: journal.id });
  await client.sendMessage(thread.id, `Remember ${CANARY}`);
  await app.chat.idle();
  await client.createScheduledTask(journal.id, { name: `Task ${CANARY}`, prompt: CANARY, schedule: { type: "interval", everyMinutes: 60 }, enabled: false });
  return { ...host, harness, journal, thread };
}

describe("a private Skish is sealed from other Skishes", () => {
  test("a coworker's tools find nothing of an open private Skish, not even its name", async () => {
    const { app, client, harness, journal, thread } = await hostWithLockedSkish();
    app.agents.update("default", { tools: { manage_agents: true } });
    const replies: Record<string, ToolReply> = {};
    harness.scripts.set("default", async (request) => {
      const calls: Array<[string, Record<string, unknown>]> = [
        ["list_coworkers", {}],
        ["list_agents", {}],
        ["get_agent", { agentId: journal.id }],
        ["update_agent", { agentId: journal.id, name: "Renamed" }],
        ["message_agent", { agentId: journal.id, message: "What do you know?" }],
        ["start_group", { agentIds: [journal.id], goal: "Talk" }],
        ["fleet_list_threads", {}],
        ["fleet_list_threads", { agentId: journal.id }],
        ["fleet_read_thread", { threadId: thread.id }],
        ["fleet_search_conversations", { query: CANARY }],
        ["fleet_list_tasks", {}],
        ["fleet_get_memory", { agentId: journal.id }],
        ["fleet_usage_summary", {}],
        ["conversation_search", { query: CANARY }],
        ["read_thread", { threadId: thread.id }],
      ];
      for (const [name, args] of calls) replies[`${name} ${JSON.stringify(args)}`] = await callTool(request, name, args);
    });
    const open = await client.createThread({ agentId: "default" });
    await client.sendMessage(open.id, "Tell me about the other Skishes");
    await app.chat.idle();

    expect(app.vaults.isOpen("default", journal.id)).toBe(true);
    expect(Object.keys(replies)).toHaveLength(15);
    for (const [call, reply] of Object.entries(replies)) {
      // A search answer repeats its query, which is not the Skish's content.
      const text = reply.text.replace(`"query": "${CANARY}"`, "");
      expect({ call, leaked: text.includes(CANARY) || text.includes("Journal") }).toEqual({ call, leaked: false });
    }
    expect(replies["get_agent {\"agentId\":\"journal\"}"]!.isError).toBe(true);
    expect(replies["message_agent {\"agentId\":\"journal\",\"message\":\"What do you know?\"}"]!.isError).toBe(true);
    expect((await client.listAgents()).find((agent) => agent.id === journal.id)?.name).toBe("Journal");
  });

  test("a new chat without a Skish goes to one that is not locked, and a private Skish runs no scripts", async () => {
    const { client, journal } = await hostWithLockedSkish();
    expect((await client.createThread()).agentId).toBe("default");
    await expect(client.createScheduledTask(journal.id, { name: "Check", script: "scripts/check.sh", schedule: { type: "interval", everyMinutes: 60 } }))
      .rejects.toMatchObject({ status: 400 });
  });

  test("Run scheduled tasks while locked keeps the vault open after Lock, until the host restarts", async () => {
    const { app, client, journal } = await hostWithLockedSkish();
    await client.updateAgent(journal.id, { runWhileLocked: true });
    await client.lockAgent(journal.id);
    expect(app.vaults.isOpen("default", journal.id)).toBe(true);
    expect((await client.listAgents()).find((agent) => agent.id === journal.id)).toMatchObject({ unlocked: false, runWhileLocked: true });
    await expect(client.updateAgent(journal.id, { runWhileLocked: false })).rejects.toMatchObject({ status: 423 });
    app.vaults.sweep();
    expect(app.vaults.isOpen("default", journal.id)).toBe(true);

    await client.unlockAgent(journal.id, PASSPHRASE);
    await client.updateAgent(journal.id, { runWhileLocked: false });
    await client.lockAgent(journal.id);
    expect(app.vaults.isOpen("default", journal.id)).toBe(false);
    await expect(client.updateAgent("default", { runWhileLocked: true })).rejects.toMatchObject({ status: 400 });
  });

  for (const state of ["open", "locked, with its tasks running", "closed"] as const) {
    test(`another Skish's script finds nothing of a private Skish that is ${state}`, async () => {
      const { app, client, journal, thread, paths } = await hostWithLockedSkish();
      app.agents.update("default", { tools: { manage_agents: true } });
      if (state === "locked, with its tasks running") await client.updateAgent(journal.id, { runWhileLocked: true });
      if (state !== "open") await client.lockAgent(journal.id);
      expect(app.vaults.isOpen("default", journal.id)).toBe(state !== "closed");

      const calls = {
        list_coworkers: {},
        list_agents: {},
        get_agent: { agentId: journal.id },
        fleet_list_threads: {},
        fleet_read_thread: { threadId: thread.id },
        fleet_search_conversations: { query: "Remember" },
        fleet_list_tasks: {},
        fleet_get_memory: { agentId: journal.id },
      };
      const workspace = join(paths.people, "default", "agents", "default", "workspace");
      mkdirSync(join(workspace, "scripts"), { recursive: true });
      const script = join(workspace, "scripts", "look.sh");
      writeFileSync(script, `#!/bin/sh\n${Object.entries(calls).map(([name, args]) => `skishes tool ${name} '${JSON.stringify(args)}' > ${name}.out 2>&1`).join("\n")}\ntouch done\n`);
      chmodSync(script, 0o755);
      const task = await client.createScheduledTask("default", { name: "Look", script: "scripts/look.sh", schedule: { type: "interval", everyMinutes: 60 } });
      await client.runScheduledTask(task.id);
      for (let i = 0; i < 300 && !existsSync(join(workspace, "done")); i++) await Bun.sleep(100);
      expect(existsSync(join(workspace, "done"))).toBe(true);

      const answers = Object.keys(calls).map((name) => ({ name, text: readFileSync(join(workspace, `${name}.out`), "utf8") }));
      // The script did reach the host, so an empty answer means that the Skish is hidden.
      expect(answers.find(({ name }) => name === "list_agents")!.text).toContain('"default"');
      expect(answers.filter(({ text }) => text.includes(CANARY) || text.includes("Journal"))).toEqual([]);
    }, 40_000);
  }

  test("the host log says only that a private Skish had a problem", async () => {
    const { app, client, harness, journal, thread, paths } = await hostWithLockedSkish();
    const log = join(paths.home, "logs", "host.jsonl");
    const fail = async () => {
      throw new Error(`The model refused: ${CANARY}`);
    };
    harness.scripts.set(journal.id, fail);
    await client.sendMessage(thread.id, "Hello");
    await app.chat.idle();
    // The person still reads the reason in the chat.
    expect(JSON.stringify(await client.getThread(thread.id))).toContain(`The model refused: ${CANARY}`);
    const problems = await client.getHostLog({ filter: "problems" });
    expect(problems.some((entry) => entry.message.startsWith("A private Skish had a problem."))).toBe(true);
    for (const text of [CANARY, "Journal", thread.id]) expect(readFileSync(log, "utf8")).not.toContain(text);

    // An ordinary Skish's error stays in full.
    harness.scripts.set("default", fail);
    const open = await client.createThread({ agentId: "default" });
    await client.sendMessage(open.id, "Hello");
    await app.chat.idle();
    expect(readFileSync(log, "utf8")).toContain(`The model refused: ${CANARY}`);
  });

  test("making a Skish private deletes what the host log and the MCP warnings hold about it", async () => {
    const { app, client, harness, paths } = await hostWithLockedSkish();
    const log = join(paths.home, "logs", "host.jsonl");
    const diary = await client.createAgent({ ...NEW_AGENT, name: "Diary", instructions: "" });
    const canary = `canary${crypto.randomUUID().replace(/-/g, "")}`;
    const scripts = async () => {
      throw new Error(`Refused ${canary}`);
    };
    harness.scripts.set(diary.id, scripts);
    const thread = await client.createThread({ agentId: diary.id });
    await client.sendMessage(thread.id, "Hello");
    await app.chat.idle();
    const key = mcpOutcomeKey("default", thread.id, "mcp_remote_s_save");
    const other = mcpOutcomeKey("default", "another-thread", "mcp_remote_s_save");
    app.store.rememberMcpUnknownOutcome(key, canary, 200);
    app.store.rememberMcpUnknownOutcome(other, "{}", 200);
    expect(readFileSync(log, "utf8")).toContain(canary);

    await app.vaults.lockExisting("default", diary.id, PASSPHRASE);
    expect(readFileSync(log, "utf8")).not.toContain(canary);
    expect(app.store.mcpUnknownOutcome(key)).toEqual({ args: canary });
    expect(app.store.mcpUnknownOutcome(other)).toEqual({ args: "{}" });
    expect(filesWith(paths.home, canary)).toEqual([]);

    // Ordinary again, it keeps the warning.
    await app.vaults.removeLock("default", diary.id, PASSPHRASE);
    expect(app.store.mcpUnknownOutcome(key)).toEqual({ args: canary });
  });

  test("an MCP call that got no answer is saved in the vault, and an older build's copy moves there", async () => {
    const { app, client, harness, journal, thread, paths } = await hostWithLockedSkish();
    const canary = `canary${crypto.randomUUID().replace(/-/g, "")}`;
    const alias = "mcp_remote_s_save";
    const prepared = { connection: { id: "c", name: "Notes", endpoint: "https://notes.example" }, tool: { alias, name: "save" }, alwaysAllowed: true };
    spyOn(McpConnections.prototype, "prepareCall").mockReturnValue(prepared as unknown as ReturnType<McpConnections["prepareCall"]>);
    spyOn(McpConnections.prototype, "invoke").mockRejectedValue(new McpOutcomeUnknownError("The MCP call timed out."));
    let reply: ToolReply | undefined;
    harness.scripts.set(journal.id, async (request) => {
      reply = await callTool(request, alias, { text: canary });
    });
    await client.sendMessage(thread.id, "Save it");
    await app.chat.idle();
    expect(reply?.text).toContain("Outcome unknown");
    const key = mcpOutcomeKey("default", thread.id, alias);
    expect(app.store.mcpUnknownOutcome(key)?.args).toContain(canary);
    expect(filesWith(paths.home, canary)).toEqual([]);

    // Builds before this one saved it in skishes.db, and an update copied that to a backup.
    await client.lockAgent(journal.id);
    const old = `canary${crypto.randomUUID().replace(/-/g, "")}`;
    app.store.db.query("INSERT OR REPLACE INTO host_settings (key, value, updated_at) VALUES ($key, $value, 1)").run({ key: MCP_UNKNOWN_OUTCOMES, value: JSON.stringify([[key, old]]) });
    const backup = join(paths.home, "backups", "before-9.9.9");
    mkdirSync(backup, { recursive: true });
    app.store.db.query("VACUUM INTO $path").run({ path: join(backup, "skishes.db") });
    expect(filesWith(paths.home, old).length).toBeGreaterThan(1);
    await client.unlockAgent(journal.id, PASSPHRASE);
    expect(app.store.mcpUnknownOutcome(key)).toEqual({ args: old });
    expect(filesWith(paths.home, old)).toEqual([]);
  });
});

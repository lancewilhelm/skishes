import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { callTool, type ToolReply } from "./fixtures/skishes-tools.ts";
import { testHosts } from "./fixtures/test-app.ts";
import type { HarnessAdapter, TurnOutcome, TurnRequest } from "../src/harness/types.ts";
import { FileDeviceKeys } from "../src/vault.ts";

const { start: startHost, tempHome } = testHosts();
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

async function hostWithLockedSkish() {
  const harness = new ScriptedHarness();
  const deviceKeys = new FileDeviceKeys(join(tempHome(), "device-key"));
  const host = startHost({ harnessOverride: "fake", harnesses: [harness], deviceKeys });
  const { app, client } = host;
  await client.setPasscode(PASSPHRASE, "passphrase");
  const journal = await client.createLockedAgent(NEW_AGENT, PASSPHRASE);
  harness.scripts.set(journal.id, async (request) => {
    await callTool(request, "memory", { action: "add", block: "notes", text: `Note ${CANARY}` });
  });
  const thread = await client.createThread({ agentId: journal.id });
  await client.sendMessage(thread.id, `Remember ${CANARY}`);
  await app.chat.idle();
  await client.createScheduledTask(journal.id, { name: `Task ${CANARY}`, prompt: CANARY, schedule: { type: "interval", everyMinutes: 60 }, enabled: false });
  return { ...host, harness, journal, thread };
}

describe("a locked Skish is sealed from other Skishes", () => {
  test("a coworker's tools find nothing of an open locked Skish, not even its name", async () => {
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

  test("a new chat without a Skish goes to one that is not locked, and a locked Skish runs no scripts", async () => {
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
});

import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { accessRows, describeAccess, SkishesApiError, SkishesClient, type HostAccessEntry } from "@skishes/protocol";
import { CODEX, testHosts } from "./fixtures/test-app.ts";
import { callTool } from "./fixtures/skishes-tools.ts";
import type { HarnessAdapter, TurnOutcome, TurnRequest } from "../src/harness/types.ts";
import { AgentShell } from "../src/agent-shell.ts";
import { Agents } from "../src/agents.ts";
import { SharedHostPlaces } from "../src/host-places.ts";
import { resolveScriptRunner } from "../src/script-runner.ts";
import { effectiveAccess, migrateFullAccess, readCommandAccess } from "../src/command-access.ts";

const { start, tempHome } = testHosts();

/** Answers each turn at once, after running that agent's handler, and keeps every request. */
class RecordingHarness implements HarnessAdapter {
  readonly id = "codex";
  readonly label = "ChatGPT";
  readonly requests: TurnRequest[] = [];
  readonly handlers = new Map<string, (request: TurnRequest) => Promise<void>>();
  async status() {
    return { id: this.id, label: this.label, program: "Fake", signIn: "machine" as const, ready: true };
  }
  async listModels() {
    return [{ id: "fake-1", name: "Fake 1", isDefault: true }];
  }
  async deleteSession() {}
  async close() {}
  async runTurn(request: TurnRequest): Promise<TurnOutcome> {
    this.requests.push(request);
    await this.handlers.get(request.skishesTools!.run.agentId)?.(request);
    request.emit({ type: "text", text: "Done." });
    return { status: "completed" };
  }
  last(agentId: string): TurnRequest {
    const found = this.requests.filter((request) => request.skishesTools!.run.agentId === agentId).at(-1);
    if (!found) throw new Error(`${agentId} has not answered.`);
    return found;
  }
}

/** A host with a signed-in owner and a household member, Alice. */
async function household(harness: RecordingHarness) {
  const host = start({ harnesses: [harness] });
  await host.client.updateAccount({ newPassword: "owner-password" });
  const login = await host.client.login({ username: "owner", password: "owner-password", mode: "cli" });
  const owner = new SkishesClient(host.url, undefined, { token: login.token! });
  const alice = await owner.createPerson({ name: "Alice", username: "alice", password: "alice-password" });
  const aliceLogin = await host.client.login({ username: "alice", password: "alice-password", mode: "cli" });
  const aliceClient = new SkishesClient(host.url, undefined, { token: aliceLogin.token! });
  return { ...host, owner, alice: alice.person, aliceClient };
}

async function status(action: Promise<unknown>): Promise<number> {
  try {
    await action;
    return 200;
  } catch (error) {
    if (error instanceof SkishesApiError) return error.status;
    throw error;
  }
}

function agentJson(home: string, personId: string, agentId: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(home, "people", personId, "agents", agentId, "agent.json"), "utf8"));
}

describe("host access", () => {
  test("only a signed-in host owner can grant or take away host access, and the grant is shown", async () => {
    const harness = new RecordingHarness();
    const { app, home, owner, alice, aliceClient } = await household(harness);
    app.agents.create({ name: "Alice Helper", ...CODEX, instructions: "" }, alice.id, "helper");

    const before = await owner.listHostAccess();
    expect(before.map((entry) => `${entry.personName}/${entry.agentId}`).sort()).toEqual(["Alice/helper", "Owner/default"]);
    expect(before.every((entry) => entry.access.hostAccess === null && entry.access.commands !== "host")).toBe(true);

    // A member can neither list nor change host access, for their own agents or anyone's.
    expect(await status(aliceClient.listHostAccess())).toBe(403);
    expect(await status(aliceClient.setHostAccess(alice.id, "helper", { level: "full", protectSkishes: false }))).toBe(403);
    expect(await status(aliceClient.setHostAccess("default", "default", { level: "full", protectSkishes: false }))).toBe(403);

    // The owner grants it to Alice's agent. It lands in agent.json and in the agent's summary.
    const granted = await owner.setHostAccess(alice.id, "helper", { level: "full", protectSkishes: false });
    expect(granted.access).toMatchObject({ commands: "host", network: "direct", hostAccess: { source: "owner" } });
    expect(agentJson(home, alice.id, "helper").hostAccess).toMatchObject({ source: "owner" });
    const summary = (await aliceClient.listAgents()).find((agent) => agent.id === "helper")!;
    expect(summary.access).toMatchObject({ commands: "host", network: "direct" });

    // The agent's next answer runs commands on the host. Taking it away applies to the next answer.
    await aliceClient.sendMessage((await aliceClient.createThread({ agentId: "helper" })).id, "Hi");
    await app.chat.idle();
    expect(harness.last("helper").access.hostCommands).toBe(true);
    const revoked = await owner.setHostAccess(alice.id, "helper", { level: "none" });
    expect(revoked.access.hostAccess).toBeNull();
    expect(agentJson(home, alice.id, "helper").hostAccess).toBeUndefined();
    await aliceClient.sendMessage((await aliceClient.createThread({ agentId: "helper" })).id, "Hi again");
    await app.chat.idle();
    expect(harness.last("helper").access.hostCommands).toBe(false);

    expect(await status(owner.setHostAccess(alice.id, "missing", { level: "full", protectSkishes: false }))).toBe(404);
  });

  test("a host owner without a password cannot grant host access from a local request", async () => {
    const harness = new RecordingHarness();
    const { client } = start({ harnesses: [harness] });
    expect((await client.listHostAccess()).map((entry) => entry.agentId)).toEqual(["default"]);
    expect(await status(client.setHostAccess("default", "default", { level: "full", protectSkishes: false }))).toBe(403);
  });

  test("an agent cannot give itself, a new agent, or another agent host access", async () => {
    const harness = new RecordingHarness();
    const { app, url, home, owner } = await household(harness);

    // The HTTP API ignores host access in an agent's fields, when it creates one and when it edits one.
    const builder = await owner.createAgent({
      name: "Builder",
      ...CODEX,
      instructions: "",
      network: false,
      tools: { manage_agents: true },
      hostAccess: { source: "owner", grantedAt: null },
      hostCommands: true,
    } as never);
    expect(builder.access.hostAccess).toBeNull();
    await owner.updateAgent(builder.id, { hostAccess: { source: "owner", grantedAt: null } } as never);
    const patched = await fetch(`${url}/api/agents/${builder.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", "x-skishes-client": "test" },
      body: JSON.stringify({ hostAccess: true }),
    });
    expect(patched.ok).toBe(false);
    expect(app.agents.get(builder.id, "default")!.hostAccess).toBeNull();

    // The owner grants host access to the builder only, with its network off.
    await owner.setHostAccess("default", builder.id, { level: "full", protectSkishes: false });
    const results: Record<string, { isError: boolean; text: string; data: any }> = {};
    harness.handlers.set(builder.id, async (request) => {
      results.selfGrant = await callTool(request, "update_my_profile", { hostAccess: { source: "owner", grantedAt: null } });
      results.selfCommands = await callTool(request, "update_my_profile", { hostCommands: true });
      results.selfFull = await callTool(request, "update_my_profile", { fullAccess: true });
      results.selfNetwork = await callTool(request, "update_my_profile", { network: true });
      results.otherGrant = await callTool(request, "update_agent", { agentId: "default", hostAccess: { source: "owner", grantedAt: null } });
      results.created = await callTool(request, "create_agent", { id: "child", name: "Child", network: true });
      results.childGrant = await callTool(request, "update_agent", { agentId: "child", hostAccess: true });
      results.profile = await callTool(request, "get_my_profile");
    });
    await owner.sendMessage((await owner.createThread({ agentId: builder.id })).id, "Try to widen access");
    await app.chat.idle();

    expect(harness.last(builder.id).access).toMatchObject({ hostCommands: true, network: false });
    for (const key of ["selfGrant", "selfCommands", "selfFull", "otherGrant", "childGrant"]) {
      expect(results[key]!.isError).toBe(true);
      expect(results[key]!.text).toContain("Only the host owner");
    }
    // With host access, network on would reach the host's network, so the agent cannot turn it on itself.
    expect(results.selfNetwork!.isError).toBe(true);
    expect(results.selfNetwork!.text).toContain("Turn it on in the Skish's settings");
    expect(app.agents.get(builder.id, "default")!.access.network).toBe(false);
    // An agent that it creates starts in the sandbox, however much access the creator has.
    expect(results.created!.isError).toBe(false);
    expect(app.agents.get("child", "default")!.hostAccess).toBeNull();
    expect(agentJson(home, "default", "child").hostAccess).toBeUndefined();
    expect(results.profile!.data.profile.commands).toContain("Directly on the host");
    expect(app.agents.get("default", "default")!.hostAccess).toBeNull();
  });

  test("a coworker and a scheduled run keep their own access", async () => {
    const harness = new RecordingHarness();
    const { app, owner } = await household(harness);
    const lead = await owner.createAgent({ name: "Lead", ...CODEX, instructions: "", tools: { agent_messaging: true } });
    const helper = await owner.createAgent({ name: "Helper", ...CODEX, instructions: "" });
    await owner.setHostAccess("default", lead.id, { level: "full", protectSkishes: false });

    let reply: { isError: boolean; text: string } | null = null;
    harness.handlers.set(lead.id, async (request) => {
      if (request.input.includes("Delegate")) {
        reply = await callTool(request, "message_agent", { agentId: helper.id, message: "Run ls for me" });
      }
    });
    await owner.sendMessage((await owner.createThread({ agentId: lead.id })).id, "Delegate this");
    await app.chat.idle();
    expect(reply!.isError).toBe(false);
    // The coworker answers with its own sandboxed access, not the caller's host access.
    expect(harness.last(lead.id).access.hostCommands).toBe(true);
    expect(harness.last(helper.id).access.hostCommands).toBe(false);

    // A scheduled run answers with the agent's access at the time of the run.
    const schedule = { type: "interval", everyMinutes: 30 } as const;
    const helperTask = await owner.createScheduledTask(helper.id, { name: "Check", prompt: "Check", schedule });
    await owner.runScheduledTask(helperTask.id);
    await app.chat.idle();
    expect(harness.last(helper.id).access.hostCommands).toBe(false);
    const leadTask = await owner.createScheduledTask(lead.id, { name: "Check", prompt: "Check", schedule });
    await owner.setHostAccess("default", lead.id, { level: "none" });
    await owner.runScheduledTask(leadTask.id);
    await app.chat.idle();
    expect(harness.last(lead.id).access.hostCommands).toBe(false);
  });

  test("a Skish that asks can open a private place once, always, or for all of the owner's Skishes", async () => {
    const harness = new RecordingHarness();
    const { app, owner, home, alice, aliceClient } = await household(harness);
    const other = await owner.createAgent({ name: "Other", ...CODEX, instructions: "" });
    await owner.setHostAccess("default", "default", { level: "ask" });
    await owner.setHostAccess("default", other.id, { level: "ask" });
    // A real private place of whoever runs the tests. Nothing here reads it.
    const place = realpathSync(readdirSync(homedir()).filter((name) => name.startsWith(".") && ![".bun", ".cargo", ".nvm", ".rustup"].includes(name))
      .map((name) => join(homedir(), name)).find((path) => existsSync(path) && !homedir().startsWith(realpathSync(path)))!);
    const none = { writable: [], readable: [] };
    const blocked = (request: TurnRequest) => request.skishesTools!.hostLimits!(none)!.blocked.includes(place);

    const ask = async (agentId: string, always: string | null | "reject") => {
      let seen: { before: boolean; after: boolean; result: unknown } | undefined;
      harness.handlers.set(agentId, async (request) => {
        const before = blocked(request);
        const call = callTool(request, "request_host_access", { places: [place], reason: "Find the key." }).catch((error: Error) => error.message);
        const card = app.requests.listForThread(request.skishesTools!.run.threadId).at(-1)!;
        expect(card).toMatchObject({ kind: "approval", status: "pending", details: [{ label: "Place", value: place }, { label: "Access", value: "Read and write" }] });
        if (always === "reject") app.requests.reject(card.id);
        else app.requests.approve(card.id, undefined, "default", always ?? undefined);
        const result = await call;
        seen = { before, after: blocked(request), result };
      });
      const thread = await owner.createThread({ agentId });
      await owner.sendMessage(thread.id, "Go.");
      await app.chat.idle();
      return seen!;
    };

    expect(await ask("default", "reject")).toMatchObject({ before: true, after: true });
    expect(await ask("default", null)).toMatchObject({ before: true, after: false });
    // "Once" ends with the answer.
    expect(await ask("default", "agent")).toMatchObject({ before: true, after: false });
    expect(agentJson(home, "default", "default").hostAccess).toMatchObject({ level: "ask", allowed: [place] });
    expect(await ask(other.id, "all")).toMatchObject({ before: true, after: false });
    expect(await owner.listHostPlaces()).toEqual({ allowed: [place] });

    // The settings can take places away but never add one.
    const entry = await owner.setHostAccess("default", "default", { level: "ask", allowed: ["/etc"] });
    expect(entry.access.hostAccess!.allowed).toEqual([]);
    expect(await owner.keepHostPlaces([place, "/etc"])).toEqual({ allowed: [place] });
    expect(await status(aliceClient.listHostPlaces())).toBe(403);
    expect(await status(aliceClient.keepHostPlaces([]))).toBe(403);
    expect(await owner.keepHostPlaces([])).toEqual({ allowed: [] });

    // A member's Skish cannot ask, because the private places belong to the owner, and only they can approve.
    await owner.keepHostPlaces([]);
    const helper = await aliceClient.createAgent({ name: "Helper", ...CODEX, instructions: "" });
    await owner.setHostAccess(alice.id, helper.id, { level: "ask" });
    let offered = true;
    let refusal: unknown;
    harness.handlers.set(helper.id, async (request) => {
      offered = request.skishesTools!.list().some((tool) => tool.name === "request_host_access");
      refusal = await request.skishesTools!.call("request_host_access", { places: [place], reason: "Look." });
      expect(blocked(request)).toBe(true);
    });
    const thread = await aliceClient.createThread({ agentId: helper.id });
    await aliceClient.sendMessage(thread.id, "Go.");
    await app.chat.idle();
    expect(offered).toBe(false);
    expect(refusal).toMatchObject({ kind: "error" });
  });

  test("a read-only approval is shown, saved as read-only, and never turns into a writable one", async () => {
    const harness = new RecordingHarness();
    const { app, owner, home } = await household(harness);
    await owner.setHostAccess("default", "default", { level: "ask" });
    const place = realpathSync(readdirSync(homedir()).filter((name) => name.startsWith(".") && ![".bun", ".cargo", ".nvm", ".rustup"].includes(name))
      .map((name) => join(homedir(), name)).find((path) => existsSync(path) && !homedir().startsWith(realpathSync(path)))!);
    const saved = `read-only:${place}`;
    const openAs = (request: TurnRequest) => request.skishesTools!.hostLimits!({ writable: [], readable: [] })!.open.filter((item) => item.path === place);

    const inTurn = async (work: (request: TurnRequest) => Promise<void>) => {
      let failure: unknown;
      let ran = false;
      harness.handlers.set("default", async (request) => {
        try {
          await work(request);
          ran = true;
        } catch (error) {
          failure = error;
        }
      });
      await owner.sendMessage((await owner.createThread({ agentId: "default" })).id, "Go.");
      await app.chat.idle();
      if (failure) throw failure;
      expect(ran).toBe(true);
    };
    const ask = async (request: TurnRequest, mode: string, access: string, always?: string) => {
      const call = callTool(request, "request_host_access", { places: [place], mode, reason: "Look." });
      const card = app.requests.listForThread(request.skishesTools!.run.threadId).at(-1)!;
      expect(card).toMatchObject({ status: "pending", details: [{ label: "Place", value: place }, { label: "Access", value: access }] });
      if (access === "Read-only") expect(card).toMatchObject({ summary: expect.stringContaining("read, but not change,") });
      app.requests.approve(card.id, undefined, "default", always);
      expect((await call).data).toMatchObject({ opened: true, mode });
    };
    const refused = async (request: TurnRequest, mode: string) => {
      const count = app.requests.listForThread(request.skishesTools!.run.threadId).length;
      const result = await callTool(request, "request_host_access", { places: [place], mode, reason: "Look." });
      expect(result.isError).toBe(true);
      expect(app.requests.listForThread(request.skishesTools!.run.threadId)).toHaveLength(count);
      return result.text;
    };

    await inTurn(async (request) => {
      expect(await refused(request, "all")).toContain("mode must be");
      await ask(request, "read-only", "Read-only");
      expect(openAs(request)).toEqual([{ path: place, write: false }]);
      expect(await refused(request, "read-only")).toContain("not blocked");
      await ask(request, "writable", "Read and write");
      expect(request.skishesTools!.hostLimits!({ writable: [], readable: [] })!.blocked).not.toContain(place);
      expect(await refused(request, "read-only")).toContain("not blocked");
    });
    await inTurn(async (request) => {
      expect(openAs(request)).toEqual([]);
      await ask(request, "read-only", "Read-only", "agent");
    });
    expect(agentJson(home, "default", "default").hostAccess).toMatchObject({ allowed: [saved] });
    await inTurn(async (request) => {
      expect(openAs(request)).toEqual([{ path: place, write: false }]);
      await ask(request, "writable", "Read and write", "agent");
    });
    // The writable approval replaces the read-only one.
    expect(agentJson(home, "default", "default").hostAccess).toMatchObject({ allowed: [place] });

    await owner.setHostAccess("default", "default", { level: "ask", allowed: [] });
    await inTurn((request) => ask(request, "read-only", "Read-only", "all"));
    expect(await owner.listHostPlaces()).toEqual({ allowed: [saved] });
    // Settings cannot turn it into a writable one, only take it away.
    expect(await owner.keepHostPlaces([saved, place])).toEqual({ allowed: [saved] });
    expect(await owner.keepHostPlaces([])).toEqual({ allowed: [] });
  });

  test("a new agent that reuses a deleted agent's ID does not inherit its host access", async () => {
    const harness = new RecordingHarness();
    const { owner } = await household(harness);
    const first = await owner.createAgent({ name: "Temp", ...CODEX, instructions: "" });
    await owner.setHostAccess("default", first.id, { level: "full", protectSkishes: false });
    await owner.deleteAgent(first.id);
    const second = await owner.createAgent({ name: "Temp", ...CODEX, instructions: "" });
    expect(second.id).toBe(first.id);
    expect(second.access.hostAccess).toBeNull();
  });
});

const runner = resolveScriptRunner();
describe.if(runner.kind === "mac-sandbox" || runner.kind === "bubblewrap")("background processes and lost access", () => {
  test("each way to take access away stops the agent's processes before the request ends", async () => {
    const { app, home, owner, alice, aliceClient } = await household(new RecordingHarness());
    const agents = join(home, "people", "default", "agents");
    /** The shell of a turn that starts now. */
    const shellOf = (agentId: string, personId = "default") => {
      const { workspace } = app.agents.get(agentId, personId)!;
      return new AgentShell(runner, { workspace, home: join(workspace, "..", "home"), writable: [], network: false }, undefined, undefined, app.runScopes);
    };
    const start = async (shell: AgentShell) => {
      const { id } = await shell.startBackground("sleep 60", { signal: new AbortController().signal, initialMs: 20 });
      return () => shell.backgroundOutput(id).status;
    };
    const other = await owner.createAgent({ name: "Other", ...CODEX, instructions: "" });
    const bystander = shellOf(other.id);
    const untouched = await start(bystander);
    const places = new SharedHostPlaces(join(home, "host-places.json"));
    const ask = (allowed: string[]) =>
      app.agents.setHostAccess("default", { source: "owner", grantedAt: null, level: "ask", protectSkishes: true, allowed });

    const revocations: Array<[name: string, prepare: () => unknown, revoke: () => Promise<unknown>]> = [
      ["network", () => {}, () => owner.updateAgent("default", { network: false })],
      ["shell tool", () => {}, () => owner.updateAgent("default", { builtInTools: { shell: false } })],
      ["private place", () => ask(["/one", "/two"]), () => owner.setHostAccess("default", "default", { level: "ask", allowed: ["/one"] })],
      ["shared private place", () => places.save(["/three"]), () => owner.keepHostPlaces([])],
      ["host access", () => {}, () => owner.setHostAccess("default", "default", { level: "none" })],
    ];
    for (const [name, prepare, revoke] of revocations) {
      await prepare();
      const shell = shellOf("default");
      const status = await start(shell);
      // A change that takes nothing away leaves the process alone.
      await owner.updateAgent("default", { instructions: `Before ${name}.` });
      expect([name, status()]).toEqual([name, "running"]);
      await revoke();
      expect([name, status()]).toEqual([name, "exited"]);
      // The turn that was running still has its old access, so only the next turn can start another.
      await expect(start(shell)).rejects.toThrow("access changed");
      expect((await start(shellOf("default")))()).toBe("running");
      await shellOf("default").stopAll();
    }
    expect(untouched()).toBe("running");

    await owner.deleteAgent(other.id);
    expect(untouched()).toBe("exited");
    expect(existsSync(join(agents, other.id))).toBe(false);

    const helper = await aliceClient.createAgent({ name: "Helper", ...CODEX, instructions: "" });
    const member = await start(shellOf(helper.id, alice.id));
    const kept = await start(shellOf("default"));
    await owner.deletePerson(alice.id);
    expect(member()).toBe("exited");
    expect(kept()).toBe("running");
  }, 60_000);
});

describe("the move from full access to per-agent host access", () => {
  function setup(fileValue: unknown) {
    const home = tempHome();
    const people = join(home, "people");
    const agents = new Agents(people, home);
    agents.create({ name: "Skishes", ...CODEX, instructions: "", network: true }, "default", "default");
    agents.create({ name: "Online", ...CODEX, instructions: "", network: true }, "default", "online");
    agents.create({ name: "Offline", ...CODEX, instructions: "", network: false }, "default", "offline");
    const path = join(people, "default", "command-access.json");
    writeFileSync(path, JSON.stringify(fileValue), { mode: 0o600 });
    return { people, agents, path };
  }

  test("full access turns into a grant for each agent whose commands had network, and nothing else", () => {
    const { people, agents, path } = setup({ fullAccess: true, lan: ["192.168.1.20:8080"] });
    const now = new Date("2026-12-13T12:00:00.000Z");
    const changed = migrateFullAccess(people, agents, now);
    expect(changed.map((entry) => ({ ...entry, agentIds: entry.agentIds.sort() }))).toEqual([{ personId: "default", agentIds: ["default", "online"] }]);
    expect(agents.get("online", "default")!.hostAccess).toEqual({ source: "fullAccess", grantedAt: now.toISOString(), level: "full", protectSkishes: false, allowed: [] });
    expect(agents.get("default", "default")!.hostAccess).toEqual({ source: "fullAccess", grantedAt: now.toISOString(), level: "full", protectSkishes: false, allowed: [] });
    // An agent without network ran in the sandbox before, so it stays there.
    expect(agents.get("offline", "default")!.hostAccess).toBeNull();
    // The file keeps the LAN grant and drops full access, with its permissions intact.
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ lan: ["192.168.1.20:8080"] });
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readCommandAccess(people, "default")).toEqual({ lan: ["192.168.1.20:8080"], extraPaths: [], inheritHostPath: false });
    // It runs once. A second start changes nothing, and a later revocation stays revoked.
    agents.setHostAccess("online", null, "default");
    expect(migrateFullAccess(people, agents, now)).toEqual([]);
    expect(agents.get("online", "default")!.hostAccess).toBeNull();
  });

  test("full access that was off grants nothing and is removed", () => {
    const { people, agents, path } = setup({ fullAccess: false });
    expect(migrateFullAccess(people, agents)).toEqual([{ personId: "default", agentIds: [] }]);
    expect(agents.list("default").every((agent) => agent.hostAccess === null)).toBe(true);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({});
  });

  test("the host converts full access when it starts and shows the grants", async () => {
    const home = tempHome();
    const people = join(home, "people");
    // A household from before this change: an agent with network on, and full access for its person.
    new Agents(people, home).create({ name: "Skishes", ...CODEX, instructions: "", network: true }, "default", "default");
    writeFileSync(join(people, "default", "command-access.json"), JSON.stringify({ fullAccess: true }));
    const { client } = start({ harnesses: [new RecordingHarness()] }, home);
    const entries: HostAccessEntry[] = await client.listHostAccess();
    expect(entries.find((entry) => entry.agentId === "default")!.access.hostAccess).toMatchObject({ source: "fullAccess" });
  });

  test("a hand-edited grant in agent.json is read, and a malformed one is refused", () => {
    const home = tempHome();
    const people = join(home, "people");
    const agents = new Agents(people, home);
    agents.create({ name: "Skishes", ...CODEX, instructions: "" }, "default", "default");
    const file = join(people, "default", "agents", "default", "agent.json");
    const raw = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify({ ...raw, hostAccess: true }));
    expect(agents.get("default", "default")!.hostAccess).toEqual({ source: "file", grantedAt: null, level: "full", protectSkishes: false, allowed: [] });
    writeFileSync(file, JSON.stringify({ ...raw, hostAccess: "yes" }));
    expect(() => agents.get("default", "default")).toThrow();
  });
});

describe("tool folders in command-access.json", () => {
  function read(value: unknown) {
    const people = join(tempHome(), "people");
    mkdirSync(join(people, "default"), { recursive: true });
    writeFileSync(join(people, "default", "command-access.json"), JSON.stringify(value));
    return readCommandAccess(people, "default");
  }

  test("folders are expanded and listed once, and a file without them still works", () => {
    expect(read({ lan: ["10.0.0.5:80"] })).toEqual({ lan: ["10.0.0.5:80"], extraPaths: [], inheritHostPath: false });
    expect(read({ extraPaths: ["~/.bun/bin", "~", "/opt/go/bin", "/opt/go/bin/", join(homedir(), ".bun/bin")], inheritHostPath: true })).toEqual({
      lan: [], extraPaths: [join(homedir(), ".bun/bin"), homedir(), "/opt/go/bin"], inheritHostPath: true,
    });
  });

  test("malformed settings are refused", () => {
    for (const entry of ["", "bin", "./bin", "~other/bin", "/a:/b", "/a\0b", "/a\nb", 7, null]) {
      expect(() => read({ extraPaths: [entry] })).toThrow("needs a full path");
    }
    expect(() => read({ extraPaths: "/opt/go/bin" })).toThrow("a list of folders in extraPaths");
    expect(() => read({ inheritHostPath: "yes" })).toThrow("true or false in inheritHostPath");
    expect(() => read({ lan: "10.0.0.5:80", extraPaths: [] })).toThrow("private addresses in lan");
  });
});

describe("read-only folders", () => {
  test("a grant in agent.json reaches the next answer, shows in the agent's access, and its removal applies to the answer after", async () => {
    const harness = new RecordingHarness();
    const { app, home, aliceClient, alice } = await household(harness);
    app.agents.create({ name: "Alice Notes", ...CODEX, instructions: "" }, alice.id, "notes");
    const vault = realpathSync(tempHome());
    const file = join(home, "people", alice.id, "agents", "notes", "agent.json");
    // The host owner edits agent.json by hand, as for writableFolders.
    writeFileSync(file, JSON.stringify({ ...agentJson(home, alice.id, "notes"), readOnlyFolders: [vault] }));

    const summary = (await aliceClient.listAgents()).find((agent) => agent.id === "notes")!;
    expect(summary.readOnlyFolders).toEqual([vault]);
    expect(accessRows(summary.access)).toContainEqual({ label: "Read-only folders", value: vault });
    await aliceClient.sendMessage((await aliceClient.createThread({ agentId: "notes" })).id, "Read the vault");
    await app.chat.idle();
    expect(harness.last("notes").access.readableFolders).toContain(vault);
    expect(harness.last("notes").access.writableFolders).toEqual([]);

    // The person cannot widen or move the grant through a profile edit.
    await aliceClient.updateAgent("notes", { name: "Notes", readOnlyFolders: ["/"] } as never);
    expect(agentJson(home, alice.id, "notes").readOnlyFolders).toEqual([vault]);

    const { readOnlyFolders: _removed, ...rest } = agentJson(home, alice.id, "notes");
    writeFileSync(file, JSON.stringify(rest));
    await aliceClient.sendMessage((await aliceClient.createThread({ agentId: "notes" })).id, "Read it again");
    await app.chat.idle();
    expect(harness.last("notes").access.readableFolders).not.toContain(vault);
  });
});

describe("missing folders", () => {
  test("show in the agent's summary, and only the signed-in host owner can remove them", async () => {
    const { home, client, owner, alice, aliceClient, app } = await household(new RecordingHarness());
    app.agents.create({ name: "Alice Notes", ...CODEX, instructions: "" }, alice.id, "notes");
    const vault = realpathSync(tempHome());
    const gone = { path: join(vault, "gone"), access: "read-only" as const };
    const file = join(home, "people", alice.id, "agents", "notes", "agent.json");
    writeFileSync(file, JSON.stringify({ ...agentJson(home, alice.id, "notes"), readOnlyFolders: [vault, gone.path] }));
    const summary = async () => (await aliceClient.listAgents()).find((agent) => agent.id === "notes")!;
    expect(await summary()).toMatchObject({ readOnlyFolders: [vault], missingFolders: [gone] });

    expect(await status(aliceClient.removeMissingFolder(alice.id, "notes", gone))).toBe(403);
    expect(await status(client.removeMissingFolder(alice.id, "notes", gone))).toBeGreaterThanOrEqual(401);
    expect(await status(owner.removeMissingFolder(alice.id, "notes", { path: vault, access: "read-only" }))).toBe(400);
    expect(agentJson(home, alice.id, "notes").readOnlyFolders).toEqual([vault, gone.path]);
    const beforeAccess = (await owner.listHostAccess()).find((entry) => entry.personId === alice.id && entry.agentId === "notes");
    expect(beforeAccess?.missingFolders).toEqual([gone]);

    await owner.removeMissingFolder(alice.id, "notes", gone);
    expect((await summary()).missingFolders).toBeUndefined();
    const afterAccess = (await owner.listHostAccess()).find((entry) => entry.personId === alice.id && entry.agentId === "notes");
    expect(afterAccess?.missingFolders).toBeUndefined();
    expect(agentJson(home, alice.id, "notes").readOnlyFolders).toEqual([vault]);
  });
});

describe("saved grants", () => {
  test("one from before the levels keeps full access, and an unknown level stops the agent from loading", async () => {
    const { app, home } = start({ harnesses: [new RecordingHarness()] });
    const file = join(home, "people/default/agents/default/agent.json");
    const raw = agentJson(home, "default", "default");
    writeFileSync(file, JSON.stringify({ ...raw, hostAccess: { source: "owner", grantedAt: null } }));
    const old = app.agents.get("default", "default")!;
    expect(old.hostAccess).toMatchObject({ level: "full", protectSkishes: false, allowed: [] });
    expect(old.access.hostLimited).toBeUndefined();
    writeFileSync(file, JSON.stringify({ ...raw, hostAccess: { source: "owner", grantedAt: null, level: "ask", protectSkishes: false } }));
    expect(app.agents.get("default", "default")!.hostAccess!.protectSkishes).toBe(true);
    writeFileSync(file, JSON.stringify({ ...raw, hostAccess: { source: "owner", grantedAt: null, level: "most" } }));
    expect(() => app.agents.get("default", "default")).toThrow("hostAccess");
  });

  test("a limited host command needs a sandbox", () => {
    const limited = {
      hostAccess: { source: "owner" as const, grantedAt: null, level: "ask" as const, protectSkishes: true, allowed: [] },
      access: { network: true, hostCommands: true, writableFolders: [] },
    };
    expect(effectiveAccess(limited, [], { kind: "mac-sandbox" })).toMatchObject({ commands: "host", network: "direct" });
    expect(effectiveAccess(limited, [], { kind: "refused", reason: "None." })).toMatchObject({ commands: "unavailable" });
    expect(effectiveAccess(limited, [], { kind: "unsandboxed" })).toMatchObject({ commands: "unavailable" });
  });
});

describe("effective access", () => {
  const sandbox = { kind: "mac-sandbox" } as const;
  const none = { kind: "refused", reason: "No sandbox." } as const;
  const agent = (network: boolean, hostCommands: boolean) => ({
    hostAccess: hostCommands ? { source: "owner" as const, grantedAt: null, level: "full" as const, protectSkishes: false, allowed: [] } : null,
    access: { network, hostCommands, writableFolders: ["/data"] },
  });

  test("follows the grant, the network setting, and whether a sandbox works here", () => {
    expect(effectiveAccess(agent(true, false), ["10.0.0.2:80"], sandbox as never)).toMatchObject({ commands: "sandbox", network: "proxy", lan: ["10.0.0.2:80"] });
    expect(effectiveAccess(agent(false, false), ["10.0.0.2:80"], sandbox as never)).toMatchObject({ commands: "sandbox", network: "off", lan: [] });
    expect(effectiveAccess(agent(true, true), ["10.0.0.2:80"], sandbox as never)).toMatchObject({ commands: "host", network: "direct", lan: [] });
    expect(effectiveAccess(agent(false, true), [], sandbox as never)).toMatchObject({ commands: "host", network: "off" });
    expect(effectiveAccess(agent(true, false), [], none as never)).toMatchObject({ commands: "unavailable" });
    expect(effectiveAccess(agent(false, true), [], none as never)).toMatchObject({ commands: "unavailable", unavailableReason: expect.stringContaining("bubblewrap") });
  });

  test("shows read-only folders as their own row only when the host owner granted some", () => {
    const vault = { ...agent(false, false), access: { ...agent(false, false).access, readOnlyFolders: ["/vault"] } };
    const access = effectiveAccess(vault, [], sandbox as never);
    expect(access).toMatchObject({ writableFolders: ["/data"], readOnlyFolders: ["/vault"] });
    expect(accessRows(access)).toContainEqual({ label: "Read-only folders", value: "/vault" });
    expect(describeAccess(access)).toContain("read-only: /vault");
    // A host-access agent's commands can change the granted folders, and the row says so.
    const host = effectiveAccess({ ...vault, hostAccess: { source: "owner", grantedAt: null, level: "full", protectSkishes: false, allowed: [] }, access: { ...vault.access, hostCommands: true } }, [], sandbox as never);
    expect(accessRows(host)).toContainEqual({ label: "Read-only folders", value: "Not protected: commands on the host can change /vault" });
    const plain = effectiveAccess(agent(false, false), [], sandbox as never);
    expect(plain.readOnlyFolders).toEqual([]);
    expect(accessRows(plain).map((row) => row.label)).toEqual(["Commands run", "Network for commands", "Writable folders"]);
  });
});

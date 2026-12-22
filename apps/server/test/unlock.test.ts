import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SkishesClient, type StreamEvent } from "@skishes/protocol";
import { testHosts } from "./fixtures/test-app.ts";
import { Agents } from "../src/agents.ts";
import { FakeHarness } from "../src/harness/fake.ts";
import { Store } from "../src/store.ts";
import { FileDeviceKeys, Vaults } from "../src/vault.ts";

const { defer, start: startHost, tempHome } = testHosts();
const PASSPHRASE = "correct horse battery staple";
const PASSWORD = "owner-test-password";
const INSTRUCTIONS = "Keep my journal private, word 7f3a.";
const NEW_AGENT = { name: "Journal", harness: "fake", model: null, effort: null, fast: false, instructions: INSTRUCTIONS };

/** A host with a password and two signed-in sessions of the owner, A and B. A has a private Skish open with a chat in it. */
async function twoSessions() {
  const deviceKeys = new FileDeviceKeys(join(tempHome(), "device-key"));
  const { app, url, client: local } = startHost({ harnessOverride: "fake", harnesses: [new FakeHarness()], deviceKeys });
  await local.updateAccount({ newPassword: PASSWORD });
  const signIn = async () => {
    const client = new SkishesClient(url);
    const { token } = await client.login({ username: "owner", password: PASSWORD, mode: "cli" });
    client.setToken(token!);
    return { client, token: token! };
  };
  const a = await signIn();
  const b = await signIn();
  const { agent } = await a.client.createLockedAgent(NEW_AGENT, PASSPHRASE);
  const canary = `canary${crypto.randomUUID().replace(/-/g, "")}`;
  const thread = await a.client.createThread({ agentId: agent.id });
  await a.client.sendMessage(thread.id, `Remember ${canary} for me`);
  await app.chat.idle();
  return { app, url, a: a.client, b: b.client, bToken: b.token, agent, thread, canary };
}

describe("unlocking a private Skish", () => {
  test("a session reads a private Skish only after it unlocks it, and Lock closes it everywhere", async () => {
    const { app, a, b, agent, thread, canary } = await twoSessions();
    const seenBy = async (client: SkishesClient) => (await client.listAgents()).find((entry) => entry.id === agent.id)!;
    expect(await seenBy(a)).toMatchObject({ locked: true, unlocked: true, instructions: INSTRUCTIONS });
    expect(await seenBy(b)).toMatchObject({ name: "Journal", locked: true, unlocked: false, instructions: "" });
    expect((await a.listThreads()).map((entry) => entry.id)).toContain(thread.id);
    expect((await b.listThreads()).map((entry) => entry.id)).not.toContain(thread.id);
    await expect(b.getThread(thread.id)).rejects.toMatchObject({ status: 404 });
    await expect(b.sendMessage(thread.id, "let me in")).rejects.toMatchObject({ status: 404 });
    await expect(b.createThread({ agentId: agent.id })).rejects.toMatchObject({ status: 423 });
    expect((await b.searchMessages(canary)).hits).toEqual([]);

    await expect(b.unlockAgent(agent.id, "not the passphrase at all")).rejects.toMatchObject({ status: 400 });
    await b.unlockAgent(agent.id, PASSPHRASE);
    expect((await b.getThread(thread.id)).messages[0]!.text).toContain(canary);

    await a.lockAgent(agent.id);
    expect(app.vaults.isOpen("default", agent.id)).toBe(false);
    await expect(a.getThread(thread.id)).rejects.toMatchObject({ status: 404 });
    await expect(b.getThread(thread.id)).rejects.toMatchObject({ status: 404 });
    expect(await seenBy(a)).toMatchObject({ unlocked: false, instructions: "" });
  });

  test("the feed of a closed Skish takes the new default model with its next message", async () => {
    const { app, a, agent } = await twoSessions();
    await a.updatePreferences({ newAgentModel: { harness: "fake", model: "fake-small", effort: null, fast: false } });
    await a.updateAgent(agent.id, { followsDefaultModel: true });
    const feed = (await a.getFeed(agent.id)).thread;
    expect(feed.model).toBe("fake-small");

    await a.lockAgent(agent.id);
    const next = { harness: "fake", model: "fake-large", effort: "high", fast: false };
    await a.updatePreferences({ newAgentModel: next });
    await a.unlockAgent(agent.id, PASSPHRASE);
    await a.sendMessage(feed.id, "Which model is this?");
    await app.chat.idle();
    expect((await a.getThread(feed.id)).thread).toMatchObject(next);
  });

  test("needs sign-in, so that no other program on this computer reads an open one", async () => {
    const { app, client, url } = startHost({ harnessOverride: "fake", harnesses: [new FakeHarness()], deviceKeys: new FileDeviceKeys(join(tempHome(), "key")) });
    await expect(client.createLockedAgent(NEW_AGENT, PASSPHRASE)).rejects.toMatchObject({ status: 403 });
    await expect(client.addLock("default", PASSPHRASE)).rejects.toMatchObject({ status: 403 });
    expect((await client.listAgents()).map((agent) => agent.id)).toEqual(["default"]);

    // One that an older build made without sign-in stays closed until the owner sets a password.
    const { agent } = await app.vaults.createAgent("default", NEW_AGENT, PASSPHRASE);
    await expect(client.unlockAgent(agent.id, PASSPHRASE)).rejects.toMatchObject({ status: 403 });
    expect(await (await fetch(`${url}/api/agents/${agent.id}`)).text()).not.toContain(INSTRUCTIONS);
    await client.updateAccount({ newPassword: PASSWORD });
    client.setToken((await client.login({ username: "owner", password: PASSWORD, mode: "cli" })).token!);
    await client.unlockAgent(agent.id, PASSPHRASE);
    expect((await client.listAgents()).find((entry) => entry.id === agent.id)?.instructions).toBe(INSTRUCTIONS);
    // Another program on this computer has no session.
    expect((await fetch(`${url}/api/agents/${agent.id}`)).status).toBe(401);
  });

  test("refuses the account password as a passcode", async () => {
    const { url, client: local } = startHost({ harnessOverride: "fake", harnesses: [new FakeHarness()], deviceKeys: new FileDeviceKeys(join(tempHome(), "key")) });
    await local.updateAccount({ newPassword: "a long account password" });
    const client = new SkishesClient(url);
    client.setToken((await client.login({ username: "owner", password: "a long account password", mode: "cli" })).token!);
    await expect(client.createLockedAgent(NEW_AGENT, "a long account password")).rejects.toMatchObject({ status: 400 });
    expect((await client.listAgents()).map((agent) => agent.name)).not.toContain("Journal");
  });

  test("sends a session no live event from a private Skish that it has not unlocked", async () => {
    const { a, b, agent, thread, canary } = await twoSessions();
    const events: StreamEvent[] = [];
    const stop = new AbortController();
    const stream = b.events(stop.signal)[Symbol.asyncIterator]();
    expect((await stream.next()).value).toEqual({ type: "ready" });
    const collect = (async () => {
      try {
        for (;;) {
          const next = await stream.next();
          if (next.done) break;
          events.push(next.value);
        }
      } catch {
        // The test stopped the stream.
      }
    })();
    await a.sendMessage(thread.id, `Again ${canary}`);
    await a.createThread({ agentId: agent.id });
    const open = await b.createThread({ agentId: "default" });
    await Bun.sleep(80);
    const seen = JSON.stringify(events);
    expect(seen).not.toContain(canary);
    expect(seen).not.toContain(thread.id);
    expect(seen).toContain(open.id);

    events.length = 0;
    await b.unlockAgent(agent.id, PASSPHRASE);
    await a.sendMessage(thread.id, `Once more ${canary}`);
    await Bun.sleep(80);
    stop.abort();
    await collect;
    expect(JSON.stringify(events)).toContain(canary);
  });

  test("ends an unlock after five idle minutes or a hidden minute, and closes the vault once its turns finish", async () => {
    let now = 1_000_000;
    const home = tempHome();
    const store = new Store(join(home, "skishes.db"));
    defer(() => store.close());
    const vaults = new Vaults({
      store,
      agents: new Agents(join(home, "people"), home),
      deviceKeys: new FileDeviceKeys(join(home, "key")),
      now: () => now,
      sweepMs: 0,
    });
    let busy = false;
    vaults.isBusy = () => busy;
    const { agent } = await vaults.createAgent("default", NEW_AGENT, PASSPHRASE, "s1");
    expect(vaults.isUnlocked("s1", "default", agent.id)).toBe(true);
    expect(vaults.isUnlocked("s2", "default", agent.id)).toBe(false);

    now += 4 * 60_000;
    vaults.touch("s1", "default", agent.id);
    now += 4 * 60_000;
    expect(vaults.isUnlocked("s1", "default", agent.id)).toBe(true);
    now += 60_000;
    expect(vaults.isUnlocked("s1", "default", agent.id)).toBe(false);
    busy = true;
    vaults.sweep();
    expect(vaults.isOpen("default", agent.id)).toBe(true);
    busy = false;
    vaults.sweep();
    expect(vaults.isOpen("default", agent.id)).toBe(false);

    await vaults.unlock("s1", "default", agent.id, PASSPHRASE);
    vaults.setPageVisible("s1", "tab-1", true);
    vaults.setPageVisible("s1", "tab-2", true);
    vaults.setPageVisible("s1", "tab-1", false);
    now += 5 * 60_000 - 1;
    vaults.touch("s1", "default", agent.id);
    expect(vaults.isUnlocked("s1", "default", agent.id)).toBe(true);
    vaults.setPageVisible("s1", "tab-2", false);
    now += 59_000;
    expect(vaults.isUnlocked("s1", "default", agent.id)).toBe(true);
    now += 1_000;
    expect(vaults.isUnlocked("s1", "default", agent.id)).toBe(false);
    vaults.setPageVisible("s1", "tab-2", true);
    expect(vaults.isUnlocked("s1", "default", agent.id)).toBe(true);

    // A reload hides the old page, and the new one has not reported yet. Unlocking again from it works.
    vaults.setPageVisible("s1", "tab-2", false);
    now += 2 * 60_000;
    expect(vaults.isUnlocked("s1", "default", agent.id)).toBe(false);
    await vaults.unlock("s1", "default", agent.id, PASSPHRASE);
    expect(vaults.isUnlocked("s1", "default", agent.id)).toBe(true);

    vaults.endSession("s1");
    expect(vaults.isUnlocked("s1", "default", agent.id)).toBe(false);
    expect(vaults.isOpen("default", agent.id)).toBe(false);
    vaults.closeAll();
  });
});

/**
 * Routes that the census does not call, with the reason. Every other route in http.ts is called with
 * each of its methods by a session that has not unlocked the Skish.
 */
const NOT_CALLED: Record<string, string> = {
  "/api/events": "a stream, which the live event test checks",
  "/api/auth/logout": "it would end the session that the census uses",
  "/api/skills/registry": "it searches the internet",
  "/api/skills/install/preview": "it downloads a skill",
  "/api/skills/install": "it downloads a skill",
  "/api/skills/import": "it downloads a skill",
  "/api/site-icons/:domain": "it asks a website for its icon",
  "/api/updates/check": "it asks GitHub for releases",
  "/api/updates/apply": "it downloads a release",
  "/api/settings/labs/speech/install": "it downloads a voice model",
  "/api/settings/labs/computers/install": "it downloads a computer image",
  "/api/voice/transcribe": "it starts local speech models",
  "/api/voice/speak": "it starts local speech models",
  "/api/plugins/gmail/connect": "it starts a Google sign-in",
  "/api/host/activate": "it switches the host to a restored copy",
  "/api/*": "the catch-all for unknown routes",
  "/api/agents/:id/lock": "any session may lock a Skish, and that would close the vault that the census reads",
};

/** Each API route in http.ts with its methods, read from the source so that a new route joins the census. */
function apiRoutes(): Array<{ path: string; methods: string[] }> {
  const source = readFileSync(join(import.meta.dir, "../src/http.ts"), "utf8");
  const keys = [...source.matchAll(/^ {4}"(\/api\/[^"]*)": /gm)];
  return keys.map((match, index) => {
    const block = source.slice(match.index!, keys[index + 1]?.index ?? source.length);
    const methods = [...new Set([...block.matchAll(/\b(GET|POST|PUT|PATCH|DELETE):/g)].map((found) => found[1]!))];
    return { path: match[1]!, methods };
  });
}

describe("the route census", () => {
  test("no route shows a private Skish's content to a session that has not unlocked it", async () => {
    const { app, url, a, bToken, agent, thread, canary } = await twoSessions();
    const memory = { personId: "default", agentId: agent.id, threadId: thread.id };
    app.memory.applyToolCall(memory as never, { action: "add", block: "notes", text: `Note ${canary}` });
    const task = await a.createScheduledTask(agent.id, { name: `Task ${canary}`, prompt: canary, schedule: { type: "interval", everyMinutes: 60 }, enabled: false });
    const { messages } = await a.getThread(thread.id);
    const noteId = app.store.asViewer({ session: null, vaults: new Set([`default/${agent.id}`]) }, () => app.store.listMemories(agent.id)[0]!.id);

    const fill = (path: string) =>
      path
        .replace(/^\/api\/agents\/:id/, `/api/agents/${agent.id}`)
        .replace(/^\/api\/threads\/:id/, `/api/threads/${thread.id}`)
        .replace(/^\/api\/memories\/:id/, `/api/memories/${noteId}`)
        .replace(/^\/api\/tasks\/:id/, `/api/tasks/${task.id}`)
        .replace(":messageId", messages[1]!.id)
        .replace(":agentId", agent.id)
        .replace(":personId", "default")
        .replace(/:\w+/g, "x");

    const routes = apiRoutes();
    expect(routes.length).toBeGreaterThan(100);
    for (const skipped of Object.keys(NOT_CALLED)) expect(routes.map((route) => route.path)).toContain(skipped);

    const leaks: string[] = [];
    const calls = routes.filter((route) => !(route.path in NOT_CALLED)).flatMap((route) => route.methods.map((method) => ({ ...route, method })));
    // Reads first, so that a change by another call cannot hide a leak.
    calls.sort((left, right) => Number(left.method !== "GET") - Number(right.method !== "GET"));
    for (const { path, method } of calls) {
      const response = await fetch(url + fill(path), {
        method,
        headers: { authorization: `Bearer ${bToken}`, "x-skishes-client": "1", "content-type": "application/json" },
        ...(method === "GET" ? {} : { body: "{}" }),
        signal: AbortSignal.timeout(5_000),
      });
      const text = await response.text();
      if (text.includes(canary) || text.includes("word 7f3a")) leaks.push(`${method} ${path} (${response.status})`);
    }
    expect(leaks).toEqual([]);
    // The calls changed nothing in the vault.
    expect((await a.getThread(thread.id)).messages[0]!.text).toContain(canary);
    expect((await a.listAgents()).find((entry) => entry.id === agent.id)?.instructions).toBe(INSTRUCTIONS);
  });
});

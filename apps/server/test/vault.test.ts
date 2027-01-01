import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { passcodeStrength, SkishesClient } from "@skishes/protocol";
import { GateHarness, testHosts } from "./fixtures/test-app.ts";
import { FakeHarness } from "../src/harness/fake.ts";
import { HOST_ONLY_METHODS, VAULT_ROUTES } from "../src/store-vaults.ts";
import { Store, VaultLockedError } from "../src/store.ts";
import { FileDeviceKeys } from "../src/vault.ts";
import { newKey, newRecoveryKey, open, parseRecoveryKey, passcodeProblem, seal, VaultCryptoError } from "../src/vault-crypto.ts";

const { defer, startSignedIn, tempHome } = testHosts();
const PASSPHRASE = "correct horse battery staple";

function tempStore(): Store {
  const store = new Store(join(tempHome(), "skishes.db"));
  defer(() => store.close());
  return store;
}

function newThread(store: Store, agentId: string) {
  return store.createThread({ title: "Chat", agentId, harness: "fake", model: null, effort: null, fast: false });
}

/** Every file under `root` whose bytes contain `word`, so that a test can prove that a word is nowhere on disk. */
function filesContaining(root: string, word: string): string[] {
  const needle = Buffer.from(word);
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && readFileSync(path).includes(needle)) found.push(path);
    }
  };
  if (existsSync(root)) walk(root);
  return found;
}

async function start() {
  const deviceKeys = new FileDeviceKeys(join(tempHome(), "device-key"));
  return { deviceKeys, ...(await startSignedIn({ harnessOverride: "fake", harnesses: [new FakeHarness()], deviceKeys })) };
}

const NEW_AGENT = { name: "Journal", harness: "fake", model: null, effort: null, fast: false, instructions: "Keep my journal private." };

describe("vault crypto", () => {
  test("opens what it sealed, and refuses another key or another label", () => {
    const key = newKey();
    const sealed = seal(key, Buffer.from("dear diary"), "label");
    expect(open(key, sealed, "label").toString()).toBe("dear diary");
    expect(() => open(newKey(), sealed, "label")).toThrow(VaultCryptoError);
    expect(() => open(key, sealed, "other")).toThrow(VaultCryptoError);
  });

  test("reads a recovery key as a person may type it", () => {
    const typed = newRecoveryKey();
    expect(typed).toMatch(/^([0-9A-Z]{4}-){5}[0-9A-Z]{4}$/);
    const bytes = parseRecoveryKey(typed)!;
    expect(bytes.length).toBe(15);
    expect(parseRecoveryKey(typed.toLowerCase().replace(/-/g, " "))).toEqual(bytes);
    expect(parseRecoveryKey("too short")).toBeNull();
  });

  test("needs six characters, and rates a passcode as the page's meter does", () => {
    expect(passcodeProblem("12345")).toMatch(/at least 6 characters/);
    expect(passcodeProblem("123456")).toBeNull();
    expect(passcodeStrength("12345")).toBeNull();
    expect(passcodeStrength("123456")).toBe("weak");
    expect(passcodeStrength("12345678901234")).toBe("weak");
    expect(passcodeStrength("otter#2")).toBe("weak");
    expect(passcodeStrength("otter#22")).toBe("fair");
    expect(passcodeStrength("abcdefghijkl")).toBe("strong");
    expect(passcodeStrength("four short words here")).toBe("strong");
    expect(passcodeStrength("Correct-horse-battery")).toBe("very strong");
    expect(passcodeStrength("five words is very strong")).toBe("very strong");
    // A short code with spaces, dashes, or full-width digits is still a short code.
    for (const code of ["1 2 3 4 5 6", "12-34-56-78", "1 2 3 4 5 6 7 8 9", "１２３４５６７８", "aaaaaaaaaaaa", "      1     "]) {
      expect(passcodeStrength(code)).toBe("weak");
    }
    expect(passcodeStrength("ab ab ab ab ab ab ab ab")).toBe("weak");
    expect(passcodeStrength("a b c d e f g h")).toBe("fair");
  });
});

describe("schema 56", () => {
  test("adds the private space's tables, and drops the locks from before it", () => {
    const path = join(tempHome(), "skishes.db");
    const tableNames = (db: Database) =>
      (db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((row) => row.name);
    new Store(path).close();
    const db = new Database(path);
    for (const table of ["vault_locks", "vault_passkeys", "private_keys", "passkey_wraps"]) db.run(`CREATE TABLE ${table} (person_id TEXT)`);
    for (const table of ["private_spaces", "private_space_passkeys"]) db.run(`DROP TABLE ${table}`);
    db.run("PRAGMA user_version = 55");
    db.close();
    const store = new Store(path);
    const names = tableNames(store.db);
    expect(names).toEqual(expect.arrayContaining(["private_spaces", "private_space_passkeys"]));
    for (const table of ["vault_locks", "vault_passkeys", "private_keys", "passkey_wraps"]) expect(names).not.toContain(table);
    store.close();
  });
});

describe("schema 59", () => {
  test("adds the shared channel mark to an older database, and keeps the mark", () => {
    const path = join(tempHome(), "skishes.db");
    const base = { agentId: "default", title: "Bot", harness: "fake", model: null, effort: null, fast: false, source: "discord" as const };
    const before = new Store(path);
    const old = before.createThread(base);
    before.close();
    const db = new Database(path);
    db.run("ALTER TABLE threads DROP COLUMN shared_channel");
    db.run("PRAGMA user_version = 58");
    db.close();
    const store = new Store(path);
    expect(store.isSharedChannelThread(old.id)).toBe(false);
    const { id } = store.createThread({ ...base, sharedChannel: true });
    store.updateThread(id, { title: "Renamed" });
    store.close();
    const again = new Store(path);
    expect(again.isSharedChannelThread(id)).toBe(true);
    expect(again.getThread(id)).toMatchObject({ title: "Renamed", sharedChannel: true });
    again.close();
  });
});

describe("store routing for private Skishes", () => {
  test("lists every public store method as routed or as host-only", () => {
    const methods = Object.getOwnPropertyNames(Store.prototype).filter((name) => {
      if (name === "constructor" || name === "db") return false;
      const descriptor = Object.getOwnPropertyDescriptor(Store.prototype, name)!;
      return typeof descriptor.value === "function";
    });
    const privateMethods = new Set([
      "all", "one", "migrate", "createMessageSearch", "pauseInterruptedWork", "writeAppSetting", "pruneAppVersions", "pauseUntiedPushSubscriptions", "mcpUnknownOutcomes",
      "hostSettings", "updateBackupsToKeep", "within", "sealed", "installVaultRoutes", "route", "scopedIterator",
      "setLocked", "isLocked", "isVaultOpen", "attachVault", "prepareVault", "detachVault", "openVaultKeys", "asViewer", "asAgent", "actsForPrivateSkish", "asHost", "canView", "hidesAgent", "vaultOfThread",
      "visibleVaults",
    ]);
    const known = new Set([...Object.keys(VAULT_ROUTES), ...HOST_ONLY_METHODS, ...privateMethods]);
    const unlisted = methods.filter((name) => !known.has(name) && !/^(createV1|migrateToV\d+)$/.test(name));
    expect(unlisted).toEqual([]);
  });

  test("keeps a private Skish's rows in its vault and out of skishes.db", () => {
    const store = tempStore();
    store.setLocked("default", "journal", true);
    const vault = new Database(":memory:", { strict: true });
    store.attachVault("default", "journal", vault);

    const open = newThread(store, "default");
    const secret = newThread(store, "journal");
    store.addMessage({ threadId: secret.id, role: "user", text: "my secret plan", status: "complete" });
    store.createMemory({ agentId: "journal", block: "notes", text: "prefers tea", status: "active", source: { kind: "person" } });

    expect(store.getThread(secret.id)?.title).toBe("Chat");
    expect(store.listMessages(secret.id).map((message) => message.text)).toEqual(["my secret plan"]);
    expect(store.listThreads("default").map((thread) => thread.id).sort()).toEqual([open.id, secret.id].sort());
    expect(store.searchMessages("journal", "secret").map((hit) => hit.threadId)).toEqual([secret.id]);
    expect(store.listMemories("journal").map((entry) => entry.text)).toEqual(["prefers tea"]);
    // Nothing of it is in skishes.db.
    const host = store.db;
    expect(host.query("SELECT COUNT(*) AS n FROM threads WHERE agent_id = 'journal'").get()).toEqual({ n: 0 });
    expect(host.query("SELECT COUNT(*) AS n FROM messages").get()).toEqual({ n: 0 });
    expect(host.query("SELECT COUNT(*) AS n FROM memories").get()).toEqual({ n: 0 });
    expect(vault.query("SELECT COUNT(*) AS n FROM messages").get()).toEqual({ n: 1 });
  });

  test("answers a closed vault's reads with nothing and refuses its writes", () => {
    const store = tempStore();
    store.setLocked("default", "journal", true);
    store.attachVault("default", "journal", new Database(":memory:", { strict: true }));
    const secret = newThread(store, "journal");
    store.detachVault("default", "journal");

    expect(store.getThread(secret.id)).toBeNull();
    expect(store.listThreadsForAgent("journal")).toEqual([]);
    expect(store.listMemories("journal")).toEqual([]);
    expect(() => newThread(store, "journal")).toThrow(VaultLockedError);
    // Another person's Skish with the same ID is not locked.
    expect(store.createThread({ personId: "maya", title: "Hers", agentId: "journal", harness: "fake", model: null, effort: null, fast: false }).title).toBe("Hers");
  });

  test("keeps About you in skishes.db, and a private Skish reads it beside its notes", () => {
    const store = tempStore();
    store.createMemory({ agentId: "default", block: "profile", text: "lives in Sacramento", status: "active", source: { kind: "person" } });
    store.setLocked("default", "journal", true);
    store.attachVault("default", "journal", new Database(":memory:", { strict: true }));
    store.createMemory({ agentId: "journal", block: "notes", text: "journals at night", status: "active", source: { kind: "person" } });
    expect(store.listMemories("journal").map((entry) => entry.text)).toEqual(["lives in Sacramento", "journals at night"]);
    expect(store.listMemories("default").map((entry) => entry.text)).toEqual(["lives in Sacramento"]);
  });

  test("reads a generator's rows in the vault", () => {
    const store = tempStore();
    store.setLocked("default", "journal", true);
    store.attachVault("default", "journal", new Database(":memory:", { strict: true }));
    const secret = newThread(store, "journal");
    store.addMessage({ threadId: secret.id, role: "user", text: "first", status: "complete" });
    store.addMessage({ threadId: secret.id, role: "user", text: "second", status: "complete" });
    expect([...store.recentMessageTexts(secret.id)].map((row) => row.text)).toEqual(["second", "first"]);
  });
});

describe("vaults", () => {
  test("saves a private Skish's chat only in its encrypted vault", async () => {
    const { app, client, home } = await start();
    const { recoveryKey } = await client.createPrivateSpace(PASSPHRASE);
    const agent = await client.createPrivateAgent(NEW_AGENT);
    expect(recoveryKey).toMatch(/^([0-9A-Z]{4}-){5}[0-9A-Z]{4}$/);
    expect(agent).toMatchObject({ locked: true, unlocked: true, instructions: "Keep my journal private." });
    expect(existsSync(join(app.agents.get(agent.id)!.dir, "AGENTS.md"))).toBe(false);

    const canary = `canary${crypto.randomUUID().replace(/-/g, "")}`;
    const thread = await client.createThread({ agentId: agent.id });
    await client.sendMessage(thread.id, `Remember ${canary} for me`);
    await app.chat.idle();
    const { messages } = await client.getThread(thread.id);
    expect(messages.map((message) => message.role)).toEqual(["user", "assistant"]);
    expect(messages[1]!.text).toContain(canary);

    app.vaults.lock("default");
    await app.stop();
    expect(statSync(app.vaults.vaultPath("default", agent.id)).mode & 0o777).toBe(0o600);
    expect(filesContaining(home, canary)).toEqual([]);
    expect(filesContaining(home, "Keep my journal private")).toEqual([]);
  });

  test("a private Skish's thread keeps the start of its first message, and never reaches the title model", async () => {
    const fake = new FakeHarness();
    fake.completion = () => "A title from the model";
    const { app, client } = await startSignedIn({
      harnessOverride: "fake",
      harnesses: [fake],
      deviceKeys: new FileDeviceKeys(join(tempHome(), "device-key")),
    });
    await client.updateTitleSettings({ harness: "fake" });
    await client.createPrivateSpace(PASSPHRASE);
    const agent = await client.createPrivateAgent(NEW_AGENT);
    const thread = await client.createThread({ agentId: agent.id });
    await client.sendMessage(thread.id, "Something only for you");
    await app.chat.waitForThread(thread.id);
    // A title request would run after the answer finishes.
    await Bun.sleep(20);
    expect((await client.getThread(thread.id)).thread.title).toBe("Something only for you");
    expect(fake.completions).toEqual([]);
  });

  test("opens a vault again with the passcode, after a restart", async () => {
    const first = await start();
    await first.client.createPrivateSpace(PASSPHRASE);
    const agent = await first.client.createPrivateAgent(NEW_AGENT);
    const thread = await first.client.createThread({ agentId: agent.id });
    await first.client.sendMessage(thread.id, "the plan");
    await first.app.chat.idle();
    await first.app.stop();

    const again = await startSignedIn({ harnessOverride: "fake", harnesses: [new FakeHarness()], deviceKeys: first.deviceKeys }, first.home);
    expect(again.app.agents.get(agent.id)).toMatchObject({ locked: true, instructions: "" });
    await expect(again.client.getThread(thread.id)).rejects.toMatchObject({ status: 404 });
    await expect(again.client.unlockPrivateSpace({ passcode: "wrong passphrase here" })).rejects.toMatchObject({ status: 400 });
    await again.client.unlockPrivateSpace({ passcode: PASSPHRASE });
    expect((await again.client.getThread(thread.id)).messages.map((message) => message.text)[0]).toBe("the plan");
    expect((await again.client.listAgents()).find((entry) => entry.id === agent.id)?.instructions).toBe("Keep my journal private.");
  });

  test("waits after five wrong passcodes, and keeps the count across a restart", async () => {
    let now = 1_000_000;
    const store = tempStore();
    const { Vaults } = await import("../src/vault.ts");
    const { Agents } = await import("../src/agents.ts");
    const home = tempHome();
    const vaults = new Vaults({ store, agents: new Agents(join(home, "people"), home), deviceKeys: new FileDeviceKeys(join(home, "key")), now: () => now });
    await vaults.createSpace("default", PASSPHRASE);
    vaults.createAgent("default", NEW_AGENT);
    vaults.lock("default");
    for (let i = 0; i < 4; i++) {
      await expect(vaults.unlock(null, "default", "wrong passphrase here")).rejects.toThrow("That passcode is wrong.");
    }
    await expect(vaults.unlock(null, "default", "wrong passphrase here")).rejects.toThrow("Try again in 30 seconds.");
    // Even the right passcode waits.
    await expect(vaults.unlock(null, "default", PASSPHRASE)).rejects.toThrow(/Too many wrong tries/);
    expect(store.getPrivateSpace("default")).toMatchObject({ failedTries: 5, retryAt: now + 30_000 });
    now += 30_000;
    await expect(vaults.unlock(null, "default", "wrong passphrase here")).rejects.toThrow("Try again in 60 seconds.");
    now += 60_000;
    await vaults.unlock(null, "default", PASSPHRASE);
    expect(store.getPrivateSpace("default")).toMatchObject({ failedTries: 0, retryAt: null });
  });

  test("counts wrong passcodes one by one when many arrive at once", async () => {
    const { app } = await start();
    await app.vaults.createSpace("default", PASSPHRASE);
    app.vaults.createAgent("default", NEW_AGENT);
    app.vaults.lock("default");
    const tries = await Promise.allSettled(Array.from({ length: 12 }, () => app.vaults.unlock(null, "default", "wrong passphrase here")));
    const reasons = tries.map((entry) => entry.status === "rejected" ? String(entry.reason) : "opened");
    expect(reasons.filter((reason) => reason.includes("That passcode is wrong"))).toHaveLength(5);
    expect(reasons.filter((reason) => reason.includes("Too many wrong tries"))).toHaveLength(7);
    expect(app.store.getPrivateSpace("default")).toMatchObject({ failedTries: 5 });
  });

  test("a new passcode locks the space in every other session", async () => {
    const { app } = await start();
    await app.vaults.createSpace("default", PASSPHRASE, "phone");
    app.vaults.createAgent("default", NEW_AGENT);
    await app.vaults.unlock("laptop", "default", PASSPHRASE);
    await app.vaults.changePasscode("default", { passcode: PASSPHRASE }, "another long passphrase", "laptop");
    expect(app.vaults.unlockedBy("laptop").size).toBe(1);
    expect(app.vaults.unlockedBy("phone").size).toBe(0);
  });

  test("a private Skish joins no shared conversation, and only an unlocked session changes what it can reach", async () => {
    const { app, client } = await start();
    await client.createPrivateSpace(PASSPHRASE);
    const agent = await client.createPrivateAgent(NEW_AGENT);
    const other = await client.createAgent({ ...NEW_AGENT, name: "Helper" });
    await expect(client.createGroup({ memberIds: [other.id, agent.id] })).rejects.toMatchObject({ status: 400 });
    // A conversation between the two that is older than the lock.
    const { thread } = app.store.createAgentPair({ title: "Old", agentId: other.id, harness: "fake", model: null, effort: null, fast: false, peerAgentId: agent.id });
    await expect(client.sendMessage(thread.id, "@Journal list your notes")).rejects.toMatchObject({ status: 400 });
    await client.lockPrivateSpace();
    await expect(client.updateAgent(agent.id, { tools: { gmail_read: true } })).rejects.toMatchObject({ status: 423 });
    await expect(client.updateAgent(agent.id, { network: true })).rejects.toMatchObject({ status: 423 });
    expect((await client.updateAgent(agent.id, { name: "Diary" })).name).toBe("Diary");
  });

  test("changes the passcode with the recovery key, and a weak passcode needs the device key", async () => {
    const { app, deviceKeys } = await start();
    const recoveryKey = await app.vaults.createSpace("default", PASSPHRASE);
    const agent = app.vaults.createAgent("default", NEW_AGENT);
    app.vaults.lock("default");
    expect(app.store.getPrivateSpace("default")).toMatchObject({ strength: "strong", device: false });
    await expect(app.vaults.changePasscode("default", { recoveryKey: newRecoveryKey() }, "123456"))
      .rejects.toThrow("That recovery key is wrong.");
    await app.vaults.changePasscode("default", { recoveryKey: recoveryKey.toLowerCase() }, "123456");
    expect(app.store.getPrivateSpace("default")).toMatchObject({ strength: "weak", device: true });
    await expect(app.vaults.unlock(null, "default", PASSPHRASE)).rejects.toThrow("That passcode is wrong.");
    await app.vaults.unlock(null, "default", "123456");
    expect(app.vaults.isOpen("default", agent.id)).toBe(true);
    app.vaults.lock("default");
    // Without the device key, the weak passcode alone opens nothing, and the recovery key still works.
    rmSync(deviceKeys.path);
    await expect(app.vaults.unlock(null, "default", "123456")).rejects.toThrow(/device key/);
    await app.vaults.changePasscode("default", { recoveryKey }, PASSPHRASE);
    await app.vaults.unlock(null, "default", PASSPHRASE);
  });

  test("one passcode opens every private Skish, and each vault still has a key of its own", async () => {
    const { app, client } = await start();
    const { recoveryKey } = await client.createPrivateSpace(PASSPHRASE);
    await expect(client.createPrivateSpace("another long passphrase")).rejects.toMatchObject({ status: 400 });
    const journal = await client.createPrivateAgent(NEW_AGENT);
    const diary = await client.createPrivateAgent({ ...NEW_AGENT, name: "Diary" });
    await client.lockPrivateSpace();
    expect(app.vaults.isOpen("default", journal.id)).toBe(false);
    await expect(client.createPrivateAgent({ ...NEW_AGENT, name: "Late" })).rejects.toMatchObject({ status: 423 });
    await client.unlockPrivateSpace({ passcode: PASSPHRASE });
    expect((await client.listAgents()).filter((agent) => agent.locked).map((agent) => agent.unlocked)).toEqual([true, true]);

    // A vault file that takes another Skish's place does not open, and does not keep the others closed.
    await client.lockPrivateSpace();
    writeFileSync(app.vaults.vaultPath("default", diary.id), readFileSync(app.vaults.vaultPath("default", journal.id)));
    await client.unlockPrivateSpace({ passcode: PASSPHRASE });
    expect(app.vaults.isOpen("default", journal.id)).toBe(true);
    expect(app.vaults.isOpen("default", diary.id)).toBe(false);

    // A new recovery key replaces the old one.
    const fresh = await client.newRecoveryKey(PASSPHRASE);
    await expect(client.changeSpacePasscode({ recoveryKey }, "a third passcode")).rejects.toMatchObject({ status: 400 });
    await client.changeSpacePasscode({ recoveryKey: fresh.recoveryKey }, "a third passcode");
  });

  test("keeps one person's private space apart from another's", async () => {
    const { app } = await start();
    app.store.createPerson({ id: "maya", name: "Maya", username: "maya", role: "member" });
    await app.vaults.createSpace("default", PASSPHRASE, "phone");
    const mine = app.vaults.createAgent("default", NEW_AGENT);
    await expect(app.vaults.unlock("maya-phone", "maya", PASSPHRASE)).rejects.toThrow("You have no private space yet.");
    await app.vaults.createSpace("maya", "another long passphrase", "maya-phone");
    const hers = app.vaults.createAgent("maya", NEW_AGENT);
    expect([...app.vaults.unlockedBy("phone")]).toEqual([`default/${mine.id}`]);
    expect([...app.vaults.unlockedBy("maya-phone")]).toEqual([`maya/${hers.id}`]);
    app.vaults.lock("default");
    expect(app.vaults.isOpen("maya", hers.id)).toBe(true);
  });

  test("a Skish that runs its tasks while locked stays open on the host, but not in the browser", async () => {
    const { app, client } = await start();
    await client.createPrivateSpace(PASSPHRASE);
    const journal = await client.createPrivateAgent(NEW_AGENT);
    const diary = await client.createPrivateAgent({ ...NEW_AGENT, name: "Diary" });
    await client.updateAgent(journal.id, { runWhileLocked: true });
    await client.lockPrivateSpace();
    expect(app.vaults.isOpen("default", journal.id)).toBe(true);
    expect(app.vaults.isOpen("default", diary.id)).toBe(false);
    expect((await client.listAgents()).filter((agent) => agent.unlocked)).toEqual([]);
    await client.unlockPrivateSpace({ passcode: PASSPHRASE });
    expect(app.vaults.isOpen("default", diary.id)).toBe(true);
  });

  test("the next start deletes private Skishes from before the private space, and no others", async () => {
    const first = await start();
    await first.client.createPrivateSpace(PASSPHRASE);
    const kept = await first.client.createPrivateAgent(NEW_AGENT);
    const old = await first.client.createPrivateAgent({ ...NEW_AGENT, name: "Old" });
    const damaged = await first.client.createPrivateAgent({ ...NEW_AGENT, name: "Damaged" });
    await first.app.stop();
    // A vault of version 2 had its own passcode.
    const file = readFileSync(first.app.vaults.vaultPath("default", old.id));
    writeFileSync(first.app.vaults.vaultPath("default", old.id), Buffer.from(file.toString("latin1").replace('"version":3', '"version":2'), "latin1"));
    writeFileSync(first.app.vaults.vaultPath("default", damaged.id), "not a vault");

    const again = await startSignedIn({ harnessOverride: "fake", harnesses: [new FakeHarness()], deviceKeys: first.deviceKeys }, first.home);
    for (let i = 0; i < 100 && again.app.agents.get(old.id); i++) await Bun.sleep(10);
    expect(again.app.agents.get(old.id)).toBeNull();
    expect(again.app.agents.get(kept.id)?.locked).toBe(true);
    expect(again.app.agents.get(damaged.id)?.locked).toBe(true);
    expect(readdirSync(join(first.home, "trash", "agents")).some((name) => name.startsWith(`default-${old.id}`))).toBe(true);
  });

  test("refuses a private Skish's instructions while its vault is closed", async () => {
    const { app } = await start();
    await app.vaults.createSpace("default", PASSPHRASE);
    const agent = app.vaults.createAgent("default", NEW_AGENT);
    app.agents.update(agent.id, { instructions: "New words" });
    expect(app.agents.get(agent.id)?.instructions).toBe("New words");
    app.vaults.lock("default");
    expect(() => app.agents.update(agent.id, { instructions: "While locked" })).toThrow(/locked/);
  });

  test("keeps a private Skish's files encrypted across a restart, and serves them only to a session that opened the space", async () => {
    const harness = new GateHarness("fake", "Fake", false);
    const deviceKeys = new FileDeviceKeys(join(tempHome(), "device-key"));
    const first = await startSignedIn({ harnessOverride: "fake", harnesses: [harness], deviceKeys });
    await first.client.createPrivateSpace(PASSPHRASE);
    const agent = await first.client.createPrivateAgent(NEW_AGENT);
    const thread = await first.client.createThread({ agentId: agent.id });
    await first.client.sendMessage(thread.id, "hello");
    await first.app.chat.idle();
    const word = `canary${crypto.randomUUID().replace(/-/g, "")}`;
    const files = harness.requests[0]!.vaultFiles!;
    first.app.store.asAgent("default", agent.id, () => {
      files.write("journal/monday.md", `Dear ${word}`);
      files.write(`journal/${word}.md`, "named");
      files.write(".draft", "hidden");
      files.write("page.html", "<p>page</p>");
    });
    // Another Skish's turn finds none of them, and cannot write any.
    first.app.store.asAgent("default", "default", () => {
      expect(files.list()).toEqual([]);
      expect(() => files.write("planted.md", "x")).toThrow(VaultLockedError);
    });

    const { token } = await first.client.login({ username: "owner", password: "owner-strong-password", mode: "cli" });
    const second = new SkishesClient(first.url);
    second.setToken(token!);
    await second.unlockPrivateSpace({ passcode: PASSPHRASE });
    // Its HTML is always in a frame that cannot leave with what it holds, whatever its network setting is.
    expect(first.app.agents.get(agent.id)!.access.network).toBe(true);
    expect(await (await fetch(`${first.url}/api/agents/${agent.id}/workspace?path=page.html`, { headers: { authorization: `Bearer ${token}` } })).text()).toContain("srcdoc=");

    const root = await first.client.listWorkspace(agent.id);
    expect(root.entries.map((entry) => [entry.kind, entry.path])).toEqual([["folder", "journal"], ["file", "page.html"]]);
    expect((await first.client.listWorkspace(agent.id, "", { hidden: true })).total).toBe(3);
    expect((await first.client.searchWorkspace(agent.id, "MONDAY")).entries.map((entry) => entry.path)).toEqual(["journal/monday.md"]);
    await first.client.deleteWorkspaceFile(agent.id, `journal/${word}.md`);
    expect((await first.client.listWorkspace(agent.id, "journal")).entries.map((entry) => entry.name)).toEqual(["monday.md"]);
    await expect(first.client.readWorkspaceText(agent.id, "journal/tuesday.md")).rejects.toMatchObject({ status: 404 });
    await first.app.stop();
    expect(filesContaining(first.home, word)).toEqual([]);

    const again = await startSignedIn({ harnessOverride: "fake", harnesses: [harness], deviceKeys }, first.home);
    await expect(again.client.listWorkspace(agent.id)).rejects.toMatchObject({ status: 423 });
    await expect(again.client.readWorkspaceText(agent.id, "journal/monday.md")).rejects.toMatchObject({ status: 423 });
    await again.client.unlockPrivateSpace({ passcode: PASSPHRASE });
    expect(await again.client.readWorkspaceText(agent.id, "journal/monday.md")).toBe(`Dear ${word}`);
  });

  test("gives a private Skish files in its vault, no attachments, no About you, and no tools that reach other Skishes", async () => {
    const harness = new GateHarness("fake", "Fake", false);
    const deviceKeys = new FileDeviceKeys(join(tempHome(), "device-key"));
    const { app, client } = await startSignedIn({ harnessOverride: "fake", harnesses: [harness], deviceKeys });
    await client.createPrivateSpace(PASSPHRASE);
    const agent = await client.createPrivateAgent(NEW_AGENT);
    expect(agent.tools).toMatchObject({ agent_messaging: false, manage_agents: false, attach_file: false, image_generation: false, app_records: false, skills: false });

    const thread = await client.createThread({ agentId: agent.id });
    await client.sendMessage(thread.id, "hello");
    await app.chat.idle();
    expect(harness.requests[0]!.vaultFiles).toBeDefined();
    expect(harness.requests[0]!.instructions).toContain("This Skish is private: its notes stay encrypted");
    expect(harness.requests[0]!.instructions).not.toContain("apps/<slug>/index.html");
    const open = await client.createThread({ agentId: "default" });
    await client.sendMessage(open.id, "hello");
    await app.chat.idle();
    expect(harness.requests[1]!.vaultFiles).toBeUndefined();

    await expect(client.uploadAttachment(thread.id, new Blob(["x"], { type: "text/plain" }), "note.txt"))
      .rejects.toMatchObject({ status: 400 });
    const run = { personId: "default", agentId: agent.id, threadId: thread.id };
    expect(() => app.memory.applyToolCall(run as never, { action: "add", block: "profile", text: "a secret" })).toThrow(/Skish notes/);
    app.memory.applyToolCall(run as never, { action: "add", block: "notes", text: "a private note" });
    expect(app.store.listMemories(agent.id).map((entry) => entry.text)).toEqual(["a private note"]);
  });
});

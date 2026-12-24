import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { passcodeStrength } from "@skishes/protocol";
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

describe("schema 54", () => {
  test("drops the shared passcode's tables when nobody set one, and keeps them when someone did", () => {
    const path = join(tempHome(), "skishes.db");
    const tableNames = (db: Database) =>
      (db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((row) => row.name);
    new Store(path).close();
    const db = new Database(path);
    expect(tableNames(db)).toEqual(expect.arrayContaining(["vault_locks", "vault_passkeys"]));
    expect(tableNames(db)).not.toContain("private_keys");
    // A host where someone set a shared passcode before schema 54.
    db.run("CREATE TABLE private_keys (person_id TEXT PRIMARY KEY, kind TEXT NOT NULL)");
    db.run("CREATE TABLE passkey_wraps (person_id TEXT NOT NULL, credential_id TEXT NOT NULL)");
    db.run("INSERT INTO private_keys VALUES ('default', 'code')");
    db.run("PRAGMA user_version = 53");
    db.close();
    const store = new Store(path);
    expect(tableNames(store.db)).toEqual(expect.arrayContaining(["private_keys", "passkey_wraps", "vault_locks"]));
    store.deletePersonData("default");
    expect(store.db.query("SELECT COUNT(*) AS n FROM private_keys").get()).toEqual({ n: 0 });
    store.close();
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
    const { agent, recoveryKey } = await client.createLockedAgent(NEW_AGENT, PASSPHRASE);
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

    app.vaults.closeVault("default", agent.id);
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
    const { agent } = await client.createLockedAgent(NEW_AGENT, PASSPHRASE);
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
    const { agent } = await first.client.createLockedAgent(NEW_AGENT, PASSPHRASE);
    const thread = await first.client.createThread({ agentId: agent.id });
    await first.client.sendMessage(thread.id, "the plan");
    await first.app.chat.idle();
    await first.app.stop();

    const again = await startSignedIn({ harnessOverride: "fake", harnesses: [new FakeHarness()], deviceKeys: first.deviceKeys }, first.home);
    expect(again.app.agents.get(agent.id)).toMatchObject({ locked: true, instructions: "" });
    await expect(again.client.getThread(thread.id)).rejects.toMatchObject({ status: 404 });
    await expect(again.client.unlockAgent(agent.id, "wrong passphrase here")).rejects.toMatchObject({ status: 400 });
    await again.client.unlockAgent(agent.id, PASSPHRASE);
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
    const { agent } = await vaults.createAgent("default", NEW_AGENT, PASSPHRASE);
    vaults.closeVault("default", agent.id);
    for (let i = 0; i < 4; i++) {
      await expect(vaults.openVault("default", agent.id, "wrong passphrase here")).rejects.toThrow("That passcode is wrong.");
    }
    await expect(vaults.openVault("default", agent.id, "wrong passphrase here")).rejects.toThrow("Try again in 30 seconds.");
    // Even the right passcode waits.
    await expect(vaults.openVault("default", agent.id, PASSPHRASE)).rejects.toThrow(/Too many wrong tries/);
    expect(store.getVaultLock("default", agent.id)).toMatchObject({ failedTries: 5, retryAt: now + 30_000 });
    now += 30_000;
    await expect(vaults.openVault("default", agent.id, "wrong passphrase here")).rejects.toThrow("Try again in 60 seconds.");
    now += 60_000;
    await vaults.openVault("default", agent.id, PASSPHRASE);
    expect(store.getVaultLock("default", agent.id)).toMatchObject({ failedTries: 0, retryAt: null });
  });

  test("counts wrong passcodes one by one when many arrive at once", async () => {
    const { app } = await start();
    const { agent } = await app.vaults.createAgent("default", NEW_AGENT, PASSPHRASE);
    app.vaults.closeVault("default", agent.id);
    const tries = await Promise.allSettled(Array.from({ length: 12 }, () => app.vaults.openVault("default", agent.id, "wrong passphrase here")));
    const reasons = tries.map((entry) => entry.status === "rejected" ? String(entry.reason) : "opened");
    expect(reasons.filter((reason) => reason.includes("That passcode is wrong"))).toHaveLength(5);
    expect(reasons.filter((reason) => reason.includes("Too many wrong tries"))).toHaveLength(7);
    expect(app.store.getVaultLock("default", agent.id)).toMatchObject({ failedTries: 5 });
  });

  test("a problem after the vault opened never saves it under another key", async () => {
    const home = tempHome();
    const store = tempStore();
    const { Vaults } = await import("../src/vault.ts");
    const { Agents } = await import("../src/agents.ts");
    const vaults = new Vaults({ store, home, agents: new Agents(join(home, "people"), home), deviceKeys: new FileDeviceKeys(join(home, "key")) });
    const { agent } = await vaults.createAgent("default", NEW_AGENT, PASSPHRASE);
    vaults.closeVault("default", agent.id);
    // The folder of update backups cannot be listed.
    writeFileSync(join(home, "backups"), "not a folder");
    await vaults.openVault("default", agent.id, PASSPHRASE);
    store.asHost(() => newThread(store, agent.id));
    vaults.closeVault("default", agent.id);
    await vaults.openVault("default", agent.id, PASSPHRASE);
    expect(store.asHost(() => store.listThreadsForAgent(agent.id, "default"))).toHaveLength(1);
  });

  test("a new passcode locks the Skish in every other session", async () => {
    const { app } = await start();
    const { agent } = await app.vaults.createAgent("default", NEW_AGENT, PASSPHRASE, "phone");
    await app.vaults.unlock("laptop", "default", agent.id, PASSPHRASE);
    await app.vaults.changePasscode("default", agent.id, { passcode: PASSPHRASE }, "another long passphrase", "laptop");
    expect(app.vaults.unlockedBy("laptop").size).toBe(1);
    expect(app.vaults.unlockedBy("phone").size).toBe(0);
  });

  test("a private Skish joins no shared conversation, and only an unlocked session changes what it can reach", async () => {
    const { app, client } = await start();
    const { agent } = await client.createLockedAgent(NEW_AGENT, PASSPHRASE);
    const other = await client.createAgent({ ...NEW_AGENT, name: "Helper" });
    await expect(client.createGroup({ memberIds: [other.id, agent.id] })).rejects.toMatchObject({ status: 400 });
    // A conversation between the two that is older than the lock.
    const { thread } = app.store.createAgentPair({ title: "Old", agentId: other.id, harness: "fake", model: null, effort: null, fast: false, peerAgentId: agent.id });
    await expect(client.sendMessage(thread.id, "@Journal list your notes")).rejects.toMatchObject({ status: 400 });
    await client.lockAgent(agent.id);
    await expect(client.updateAgent(agent.id, { tools: { gmail_read: true } })).rejects.toMatchObject({ status: 423 });
    await expect(client.updateAgent(agent.id, { network: true })).rejects.toMatchObject({ status: 423 });
    expect((await client.updateAgent(agent.id, { name: "Diary" })).name).toBe("Diary");
  });

  test("changes the passcode with the recovery key, and a weak passcode needs the device key", async () => {
    const { app, deviceKeys } = await start();
    const { agent, recoveryKey } = await app.vaults.createAgent("default", NEW_AGENT, PASSPHRASE);
    app.vaults.closeVault("default", agent.id);
    expect(app.store.getVaultLock("default", agent.id)).toMatchObject({ strength: "strong", device: false });
    await expect(app.vaults.changePasscode("default", agent.id, { recoveryKey: newRecoveryKey() }, "123456"))
      .rejects.toThrow("That recovery key is wrong.");
    await app.vaults.changePasscode("default", agent.id, { recoveryKey: recoveryKey.toLowerCase() }, "123456");
    expect(app.store.getVaultLock("default", agent.id)).toMatchObject({ strength: "weak", device: true });
    await expect(app.vaults.openVault("default", agent.id, PASSPHRASE)).rejects.toThrow("That passcode is wrong.");
    await app.vaults.openVault("default", agent.id, "123456");
    expect(app.vaults.isOpen("default", agent.id)).toBe(true);
    app.vaults.closeVault("default", agent.id);
    // Without the device key, the weak passcode alone opens nothing, and the recovery key still works.
    rmSync(deviceKeys.path);
    await expect(app.vaults.openVault("default", agent.id, "123456")).rejects.toThrow(/device key/);
    await app.vaults.changePasscode("default", agent.id, { recoveryKey }, PASSPHRASE);
    await app.vaults.openVault("default", agent.id, PASSPHRASE);
  });

  test("gives each private Skish its own passcode, recovery key, and wrong tries", async () => {
    const { app } = await start();
    const journal = await app.vaults.createAgent("default", NEW_AGENT, PASSPHRASE);
    const diary = await app.vaults.createAgent("default", { ...NEW_AGENT, name: "Diary" }, "another long passcode");
    expect(journal.recoveryKey).not.toBe(diary.recoveryKey);
    app.vaults.closeVault("default", journal.agent.id);
    app.vaults.closeVault("default", diary.agent.id);
    await expect(app.vaults.openVault("default", diary.agent.id, PASSPHRASE)).rejects.toThrow("That passcode is wrong.");
    await expect(app.vaults.changePasscode("default", diary.agent.id, { recoveryKey: journal.recoveryKey }, "a third passcode"))
      .rejects.toThrow("That recovery key is wrong.");
    expect(app.store.getVaultLock("default", diary.agent.id)?.failedTries).toBe(1);
    expect(app.store.getVaultLock("default", journal.agent.id)?.failedTries).toBe(0);
    await app.vaults.openVault("default", journal.agent.id, PASSPHRASE);
    await app.vaults.openVault("default", diary.agent.id, "another long passcode");
    // A new recovery key replaces the old one.
    const fresh = await app.vaults.newRecoveryKey("default", journal.agent.id, PASSPHRASE);
    await expect(app.vaults.changePasscode("default", journal.agent.id, { recoveryKey: journal.recoveryKey }, "a third passcode"))
      .rejects.toThrow("That recovery key is wrong.");
    await app.vaults.changePasscode("default", journal.agent.id, { recoveryKey: fresh }, "a third passcode");
    // Deleting a private Skish deletes its lock.
    app.vaults.forget("default", diary.agent.id);
    expect(app.store.getVaultLock("default", diary.agent.id)).toBeNull();
  });

  test("refuses a private Skish's instructions while its vault is closed", async () => {
    const { app } = await start();
    const { agent } = await app.vaults.createAgent("default", NEW_AGENT, PASSPHRASE);
    app.agents.update(agent.id, { instructions: "New words" });
    expect(app.agents.get(agent.id)?.instructions).toBe("New words");
    app.vaults.closeVault("default", agent.id);
    expect(() => app.agents.update(agent.id, { instructions: "While locked" })).toThrow(/locked/);
  });

  test("gives a private Skish no files, no attachments, no About you, and no tools that reach other Skishes", async () => {
    const harness = new GateHarness("fake", "Fake", false);
    const deviceKeys = new FileDeviceKeys(join(tempHome(), "device-key"));
    const { app, client } = await startSignedIn({ harnessOverride: "fake", harnesses: [harness], deviceKeys });
    const { agent } = await client.createLockedAgent(NEW_AGENT, PASSPHRASE);
    expect(agent.tools).toMatchObject({ agent_messaging: false, manage_agents: false, attach_file: false, image_generation: false, app_records: false, skills: false });

    const thread = await client.createThread({ agentId: agent.id });
    await client.sendMessage(thread.id, "hello");
    await app.chat.idle();
    expect(harness.requests[0]!.files).toBe(false);
    expect(harness.requests[0]!.instructions).toContain("This Skish is private: its notes stay encrypted");
    expect(harness.requests[0]!.instructions).not.toContain("apps/<slug>/index.html");
    const open = await client.createThread({ agentId: "default" });
    await client.sendMessage(open.id, "hello");
    await app.chat.idle();
    expect(harness.requests[1]!.files).toBeUndefined();

    await expect(client.uploadAttachment(thread.id, new Blob(["x"], { type: "text/plain" }), "note.txt"))
      .rejects.toMatchObject({ status: 400 });
    const run = { personId: "default", agentId: agent.id, threadId: thread.id };
    expect(() => app.memory.applyToolCall(run as never, { action: "add", block: "profile", text: "a secret" })).toThrow(/Skish notes/);
    app.memory.applyToolCall(run as never, { action: "add", block: "notes", text: "a private note" });
    expect(app.store.listMemories(agent.id).map((entry) => entry.text)).toEqual(["a private note"]);
  });
});

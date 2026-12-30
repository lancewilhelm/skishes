import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { testHosts } from "./fixtures/test-app.ts";
import { FakeHarness } from "../src/harness/fake.ts";
import { FileDeviceKeys } from "../src/vault.ts";

const { startSignedIn, tempHome } = testHosts();
const PASSPHRASE = "correct horse battery staple";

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

function canary(): string {
  return `canary${crypto.randomUUID().replace(/-/g, "")}`;
}

async function start(home?: string, deviceKeys = new FileDeviceKeys(join(tempHome(), "device-key"))) {
  return { deviceKeys, ...(await startSignedIn({ harnessOverride: "fake", harnesses: [new FakeHarness()], deviceKeys }, home)) };
}

/** A plain Skish with a chat, a note, a task, an attachment, and an About you entry, all holding `words`. */
async function plainSkishWithHistory(host: Awaited<ReturnType<typeof start>>, words: string) {
  const { app, client } = host;
  const diary = await client.createAgent({ name: "Diary", harness: "fake", model: null, effort: null, fast: false, instructions: `Rules ${words}` });
  const thread = await client.createThread({ agentId: diary.id });
  await client.sendMessage(thread.id, `Remember ${words}`);
  await app.chat.idle();
  await client.createMemory(diary.id, { block: "notes", text: `Note ${words}` });
  await client.createScheduledTask(diary.id, { name: "Nightly", prompt: `Prompt ${words}`, schedule: { type: "interval", everyMinutes: 60 }, enabled: false });
  await client.uploadAttachment(thread.id, new Blob([`File ${words}`], { type: "text/plain" }), "note.txt");
  app.store.createMemory({ personId: "default", agentId: diary.id, block: "profile", text: "Likes tea", status: "active", source: { kind: "thread", threadId: thread.id } });
  return { diary, thread };
}

describe("moving a Skish into the private space and out of it", () => {
  test("moves its history into the vault, and leaves none of its words in skishes.db, the backups, or the files", async () => {
    const words = canary();
    const host = await start();
    const { app, client, home } = host;
    const { diary, thread } = await plainSkishWithHistory(host, words);
    const backup = join(home, "backups", "before-0.0.1");
    mkdirSync(backup, { recursive: true });
    app.store.backupTo(join(backup, "skishes.db"));
    expect(filesContaining(home, words).length).toBeGreaterThan(0);

    const check = await client.getLockCheck(diary.id);
    expect(check).toMatchObject({ blockers: [], attachments: 1, backups: 1, sharedThreads: [] });
    expect(check.sharedMemories.map((entry) => entry.text)).toEqual(["Likes tea"]);

    // Without an open private space, nothing moves.
    await expect(client.moveIntoPrivateSpace(diary.id)).rejects.toMatchObject({ status: 423 });
    expect((await client.getThread(thread.id)).messages[0]?.text).toBe(`Remember ${words}`);

    await client.createPrivateSpace(PASSPHRASE);
    const result = await client.moveIntoPrivateSpace(diary.id);
    expect(result).toMatchObject({ agent: { locked: true, unlocked: true }, backupsCleaned: 1, backupsFailed: [] });
    // This session has it open, with its history, notes, tasks, and instructions.
    expect((await client.getThread(thread.id)).messages[0]?.text).toBe(`Remember ${words}`);
    expect((await client.getAgentMemory(diary.id)).active.map((entry) => entry.text)).toContain(`Note ${words}`);
    expect((await client.listScheduledTasks(diary.id)).map((task) => task.prompt)).toEqual([`Prompt ${words}`]);
    expect((await client.listAgents()).find((agent) => agent.id === diary.id)?.instructions).toBe(`Rules ${words}`);
    expect(existsSync(join(app.agents.personAgentsRoot("default"), diary.id, "AGENTS.md"))).toBe(false);
    // About you stays the person's.
    expect((await client.getProfileMemory()).active.map((entry) => entry.text)).toContain("Likes tea");

    await client.lockPrivateSpace();
    await app.stop();
    expect(filesContaining(home, words)).toEqual([]);
  });

  test("lists its groups and chats with other Skishes, and leaves its groups when it moves", async () => {
    const host = await start();
    const { app, client } = host;
    const { diary } = await plainSkishWithHistory(host, canary());
    const fern = await client.createAgent({ name: "Fern", harness: "fake", model: null, effort: null, fast: false, instructions: "" });
    const group = await client.createGroup({ memberIds: ["default", diary.id, fern.id], title: "Trip" });
    const pair = await client.createGroup({ memberIds: [diary.id, fern.id] });

    const { sharedThreads } = await client.getLockCheck(diary.id);
    expect(sharedThreads.map((thread) => [thread.id, thread.kind]).sort()).toEqual([[group.id, "group"], [pair.id, "agent"]].sort());

    await client.createPrivateSpace(PASSPHRASE);
    await client.moveIntoPrivateSpace(diary.id);
    expect(app.store.getThread(group.id)?.memberIds).toEqual(["default", fern.id]);
    // The chat with Fern stays where Fern reads it.
    expect(app.store.getThread(pair.id)).not.toBeNull();
  });

  test("starts with no connections, whether it is new or had some before", async () => {
    const { app, client } = await start();
    const model = { harness: "fake", model: null, effort: null, fast: false, instructions: "" };
    const google = { gmail_read: true, calendar_read: true };
    await client.createPrivateSpace(PASSPHRASE);
    const created = await client.createPrivateAgent({ ...model, name: "Journal", tools: google });
    expect(created.tools).toMatchObject({ gmail_read: false, calendar_read: false });

    const diary = await client.createAgent({ ...model, name: "Diary", tools: { ...google, threads: false } });
    app.store.db.run("INSERT INTO mcp_connections (id, person_id, name, endpoint, authenticated, tools) VALUES ('notes', 'default', 'Notes', 'https://notes.example', 0, '[]')");
    app.store.db.run("INSERT INTO mcp_grants (person_id, agent_id, connection_id, tool_name, fingerprint) VALUES ('default', ?, 'notes', 'save', 'f'), ('default', 'default', 'notes', 'save', 'f')", [diary.id]);
    expect((await client.getLockCheck(diary.id)).connections).toEqual(["Gmail", "Google Calendar", "Notes"]);
    const { agent } = await client.moveIntoPrivateSpace(diary.id);
    expect(agent.tools).toMatchObject({ gmail_read: false, calendar_read: false, threads: false });
    expect(app.store.db.query("SELECT agent_id FROM mcp_grants").all()).toEqual([{ agent_id: "default" }]);
    // The person can turn one on again.
    expect((await client.updateAgent(diary.id, { tools: { gmail_read: true } })).tools.gmail_read).toBe(true);
  });

  test("refuses while its workspace has a link or it has a script task", async () => {
    const host = await start();
    const { app, client } = host;
    const { diary } = await plainSkishWithHistory(host, canary());
    symlinkSync("/etc/hosts", join(app.agents.get(diary.id)!.workspace, "hosts"));
    await client.createScheduledTask(diary.id, { name: "Check", script: "scripts/check.sh", schedule: { type: "interval", everyMinutes: 60 } });

    const { blockers } = await client.getLockCheck(diary.id);
    expect(blockers).toHaveLength(2);
    expect(blockers[0]).toMatch(/"hosts" is a link/);
    expect(blockers[1]).toMatch(/1 script task/);
    await client.createPrivateSpace(PASSPHRASE);
    await expect(client.moveIntoPrivateSpace(diary.id)).rejects.toMatchObject({ status: 400 });
    expect(app.agents.get(diary.id)?.locked).toBe(false);
  });

  test("moving out brings its history back as plain text, and it stays after a restart", async () => {
    const words = canary();
    const host = await start();
    const { app, client, home, deviceKeys } = host;
    const { diary, thread } = await plainSkishWithHistory(host, words);
    await client.createPrivateSpace(PASSPHRASE);
    await client.moveIntoPrivateSpace(diary.id);
    await client.sendMessage(thread.id, "Written while locked");
    await app.chat.idle();

    // Making it private turned its notifications off, and making it plain again turns them on.
    expect((await client.listAgents()).find((agent) => agent.id === diary.id)!.notifications).toBe(false);
    const plain = await client.moveOutOfPrivateSpace(diary.id);
    expect(plain.notifications).toBe(true);
    expect(plain.locked).toBeUndefined();
    expect(existsSync(app.vaults.vaultPath("default", diary.id))).toBe(false);
    expect(readFileSync(join(app.agents.personAgentsRoot("default"), diary.id, "AGENTS.md"), "utf8")).toBe(`Rules ${words}`);
    await app.stop();

    const again = await start(home, deviceKeys);
    const texts = (await again.client.getThread(thread.id)).messages.map((message) => message.text);
    expect(texts).toContain(`Remember ${words}`);
    expect(texts).toContain("Written while locked");
    expect((await again.client.getAgentMemory(diary.id)).active.map((entry) => entry.text)).toContain(`Note ${words}`);
    expect(again.app.agents.get(diary.id)).toMatchObject({ locked: false, instructions: `Rules ${words}` });
  });

  test("moves its workspace files into the vault, and back out with their folders and times", async () => {
    const words = canary();
    const host = await start();
    const { app, client, home } = host;
    const { diary } = await plainSkishWithHistory(host, canary());
    const workspace = app.agents.get(diary.id)!.workspace;
    mkdirSync(join(workspace, "journal"));
    writeFileSync(join(workspace, "journal", "monday.md"), `Dear ${words}`);
    utimesSync(join(workspace, "journal", "monday.md"), 1_700_000_000, 1_700_000_000);
    writeFileSync(join(workspace, "photo.bin"), Buffer.from([0, 255, 1, 254]));
    expect((await client.getLockCheck(diary.id)).homeFolder).toBeNull();
    const agentHome = join(dirname(workspace), "home");
    mkdirSync(agentHome, { recursive: true });
    writeFileSync(join(agentHome, ".cache"), "x");
    expect((await client.getLockCheck(diary.id)).homeFolder).toBe(agentHome);

    await client.createPrivateSpace(PASSPHRASE);
    await client.moveIntoPrivateSpace(diary.id);
    expect(filesContaining(home, words)).toEqual([]);
    expect(await client.readWorkspaceText(diary.id, "journal/monday.md")).toBe(`Dear ${words}`);

    // Something on the host put a file where the workspace was, so moving out must not mix the two.
    writeFileSync(join(workspace, "stray.txt"), "stray");
    await expect(client.moveOutOfPrivateSpace(diary.id)).rejects.toMatchObject({ status: 400 });
    expect(app.agents.get(diary.id)?.locked).toBe(true);
    rmSync(join(workspace, "stray.txt"));

    await client.moveOutOfPrivateSpace(diary.id);
    expect(readFileSync(join(workspace, "journal", "monday.md"), "utf8")).toBe(`Dear ${words}`);
    expect(statSync(join(workspace, "journal", "monday.md")).mtimeMs).toBe(1_700_000_000_000);
    expect([...readFileSync(join(workspace, "photo.bin"))]).toEqual([0, 255, 1, 254]);
    expect(existsSync(`${workspace}.moving`)).toBe(false);
  });

  test("the next start finishes a move of files that stopped halfway, in either direction", async () => {
    const words = canary();
    const host = await start();
    const { app, client, home, deviceKeys } = host;
    const { diary } = await plainSkishWithHistory(host, canary());
    const fern = await client.createAgent({ name: "Fern", harness: "fake", model: null, effort: null, fast: false, instructions: "" });
    const plain = app.agents.get(fern.id)!.workspace;
    await client.createPrivateSpace(PASSPHRASE);
    await client.moveIntoPrivateSpace(diary.id);
    const locked = app.agents.get(diary.id)!.workspace;
    await app.stop();
    for (const workspace of [plain, locked]) {
      mkdirSync(`${workspace}.moving`);
      writeFileSync(join(`${workspace}.moving`, "note.md"), words);
    }

    await start(home, deviceKeys);
    // A plain Skish's only copy comes back, and a private Skish's plain copy goes.
    expect(filesContaining(home, words)).toEqual([join(plain, "note.md")]);
  });

  test("the next start deletes plain rows that a move left behind when it stopped halfway", async () => {
    const host = await start();
    const { app, client, home, deviceKeys, paths } = host;
    const { diary } = await plainSkishWithHistory(host, canary());
    await client.createPrivateSpace(PASSPHRASE);
    await client.moveIntoPrivateSpace(diary.id);
    await app.stop();
    // A stop between saving the vault and deleting the plain rows leaves rows like these.
    const left = canary();
    const db = new Database(paths.db);
    db.run(
      "INSERT INTO threads (id, title, agent_id, harness, status, created_at, updated_at, person_id) VALUES ('t-left', 'Left', ?, 'fake', 'idle', 1, 1, 'default')",
      [diary.id],
    );
    db.run("INSERT INTO messages (id, thread_id, role, text, activities, status, created_at) VALUES ('m-left', 't-left', 'user', ?, '[]', 'complete', 1)", [left]);
    db.close();
    expect(filesContaining(home, left).length).toBeGreaterThan(0);

    const again = await start(home, deviceKeys);
    expect(again.app.agents.get(diary.id)?.locked).toBe(true);
    await again.app.stop();
    expect(filesContaining(home, left)).toEqual([]);
  });

  test("removing the space needs its passcode, moves every Skish out, and leaves room for a new space", async () => {
    const words = canary();
    const host = await start();
    const { app, client } = host;
    const { diary, thread } = await plainSkishWithHistory(host, words);
    await client.createPrivateSpace(PASSPHRASE);
    await client.moveIntoPrivateSpace(diary.id);
    const ledger = await client.createPrivateAgent({ name: "Ledger", harness: "fake", model: null, effort: null, fast: false, instructions: "Count" });
    await client.lockPrivateSpace();

    await expect(client.removePrivateSpace("wrong passphrase here")).rejects.toMatchObject({ status: 400 });
    expect(app.agents.get(diary.id)?.locked).toBe(true);
    await client.removePrivateSpace(PASSPHRASE);
    expect(await client.getPrivateSpace()).toBeNull();
    expect(app.agents.get(diary.id)).toMatchObject({ locked: false, instructions: `Rules ${words}` });
    expect(app.agents.get(ledger.id)).toMatchObject({ locked: false, instructions: "Count" });
    expect((await client.getThread(thread.id)).messages[0]?.text).toBe(`Remember ${words}`);
    await client.createPrivateSpace("another long passphrase");
    expect(await client.getPrivateSpace()).toMatchObject({ open: true });
  });
});

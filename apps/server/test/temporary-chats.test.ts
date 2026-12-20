import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBackup, restoreBackup } from "../src/backup.ts";
import { TEMPORARY_CHAT_IDLE_MS, TEMPORARY_CHAT_TITLE } from "../src/chat.ts";
import { FakeHarness } from "../src/harness/fake.ts";
import { CODEX, GateHarness, testHosts } from "./fixtures/test-app.ts";
import { callTool, toolNames } from "./fixtures/skishes-tools.ts";

const { apps, start, tempHome, defer } = testHosts();

function startFake(home?: string) {
  const fake = new FakeHarness();
  return { fake, ...start({ harnessOverride: "fake", harnesses: [fake] }, home) };
}

/** How many rows of `table` belong to the thread. */
function rows(db: Database, table: string, threadId: string): number {
  return (db.query(`SELECT COUNT(*) AS n FROM ${table} WHERE thread_id = $threadId`).get({ threadId }) as { n: number }).n;
}

async function stop(app: (typeof apps)[number]): Promise<void> {
  apps.splice(apps.indexOf(app), 1);
  await app.stop();
}

describe("temporary chats", () => {
  test("a temporary chat is a plain chat with its own title, and only a plain chat can be one", async () => {
    const { client } = startFake();
    const thread = await client.createThread({ temporary: true });
    expect(thread).toMatchObject({ temporary: true, title: TEMPORARY_CHAT_TITLE, source: "chat" });
    expect((await client.createThread()).temporary).toBeUndefined();
    await expect(client.createThread({ temporary: true, source: "schedule" })).rejects.toMatchObject({ status: 400 });
    await expect(client.createThread({ temporary: true, app: "chores" })).rejects.toMatchObject({ status: 400 });
    await expect(client.updateThread(thread.id, { pinned: true })).rejects.toMatchObject({ status: 400 });
    // The feed is made by the host, never as a temporary chat.
    expect((await client.getFeed("default")).thread.temporary).toBeUndefined();
  });

  test("it stays out of thread lists, search, and the feed's open threads, and gets no title from a model", async () => {
    const ctx = startFake();
    const { app, client, fake } = ctx;
    fake.completion = () => "A model title";
    await client.updateTitleSettings({ harness: "fake", model: "fake-small" });

    const normal = await client.createThread();
    await client.sendMessage(normal.id, "Tell me about narwhals");
    await app.chat.waitForThread(normal.id);
    const temporary = await client.createThread({ temporary: true });
    await client.sendMessage(temporary.id, "Tell me about narwhals and zebrafish");
    await app.chat.waitForThread(temporary.id);
    await Bun.sleep(20);

    // Only the normal chat asked the title model.
    expect(fake.completions).toHaveLength(1);
    expect((await client.getThread(temporary.id)).thread.title).toBe(TEMPORARY_CHAT_TITLE);
    expect((await client.listThreads()).map((thread) => thread.id)).not.toContain(temporary.id);
    expect((await client.listThreads()).map((thread) => thread.id)).toContain(normal.id);

    expect((await client.searchMessages("zebrafish")).hits).toEqual([]);
    const narwhals = (await client.searchMessages("narwhals")).hits.map((hit) => hit.threadId);
    expect(narwhals).toContain(normal.id);
    expect(narwhals).not.toContain(temporary.id);
    expect(app.store.searchMessagesForPerson("default", "zebrafish")).toEqual([]);
    expect(app.store.listFleetThreads("default").map((thread) => thread.id)).not.toContain(temporary.id);
    expect(app.store.listOpenThreads("default", "default", 10).map((thread) => thread.id)).not.toContain(temporary.id);
    // Nothing in the feed tells of it.
    const feed = await client.getFeed("default");
    expect(JSON.stringify(feed.messages)).not.toContain(temporary.id);
  });

  test("it reads memory but hides the tools that would keep something, and refuses a call to one", async () => {
    const harness = new GateHarness("codex", "ChatGPT");
    const { app, client } = start({ harnesses: [harness] });
    const agent = await client.createAgent({ name: "Nudge", ...CODEX, instructions: "", memory: { nudgeInterval: 1 } });
    await client.createMemory(agent.id, { block: "notes", text: "The plumber comes on Tuesdays." });

    const thread = await client.createThread({ agentId: agent.id, temporary: true });
    const turn = await harness.send(client, thread.id, "Remember that I like tea");
    expect(turn.instructions).toContain("The plumber comes on Tuesdays.");
    expect(turn.instructions).toContain("This is a temporary chat.");
    expect(turn.instructions).not.toContain("memory tool");
    // The reminder to save memories, which this agent gets with every message, is left out.
    expect(turn.input).not.toContain("memory reminder");
    const names = toolNames(turn);
    for (const hidden of ["memory", "save_scheduled_task", "message_agent", "start_thread", "start_group", "suggest_group"]) {
      expect(names).not.toContain(hidden);
    }
    expect(names).toContain("list_scheduled_tasks");
    const refused = await callTool(turn, "memory", { action: "add", block: "profile", text: "Likes tea." });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("temporary chat");
    expect((await callTool(turn, "save_scheduled_task", { name: "Tea", prompt: "Tea?", schedule: { type: "interval", everyMinutes: 60 } })).isError).toBe(true);
    harness.release();
    await app.chat.waitForThread(thread.id);

    const memory = await client.getAgentMemory(agent.id);
    expect(memory.active.map((entry) => entry.text)).toEqual(["The plumber comes on Tuesdays."]);
    expect(memory.proposed).toEqual([]);
    expect(await client.listScheduledTasks(agent.id)).toEqual([]);

    // Another conversation cannot read it either.
    const normal = await client.createThread({ agentId: agent.id });
    const other = await harness.send(client, normal.id, "What did I say?");
    expect((await callTool(other, "read_thread", { threadId: thread.id })).isError).toBe(true);
    expect(toolNames(other)).toContain("memory");
    expect(other.input).toContain("memory reminder");
    harness.release();
    await app.chat.waitForThread(normal.id);
  });

  test("deleting it removes its rows, its attachment files, and their copies in the workspace, but not the Skish's own files", async () => {
    const { app, client, paths } = startFake();
    const thread = await client.createThread({ temporary: true });
    const upload = await client.uploadAttachment(thread.id, new Blob(["private note"], { type: "text/plain" }), "note.txt");
    await client.sendMessage(thread.id, "Read this", [upload.id]);
    await app.chat.waitForThread(thread.id);
    const db = app.store.db;
    expect(rows(db, "messages", thread.id)).toBeGreaterThan(0);
    expect(rows(db, "attachments", thread.id)).toBe(1);
    expect(existsSync(join(paths.attachments, thread.id))).toBe(true);
    const workspace = app.agents.get("default")!.workspace;
    const copies = () => readdirSync(workspace).filter((name) => name.startsWith("attachments-"));
    expect(copies()).toHaveLength(1);
    expect(copies()[0]!.startsWith(`attachments-${thread.id}-`)).toBe(true);
    writeFileSync(join(workspace, "notes.md"), "written by the Skish");
    // A normal chat's copy stays, as before.
    const normal = await client.createThread();
    const normalUpload = await client.uploadAttachment(normal.id, new Blob(["keep"]), "keep.txt");
    await client.sendMessage(normal.id, "Keep this", [normalUpload.id]);
    await app.chat.waitForThread(normal.id);
    expect(copies()).toHaveLength(2);

    await client.deleteThread(thread.id);
    expect(copies()).toHaveLength(1);
    expect(copies()[0]!.includes(thread.id)).toBe(false);
    expect(readFileSync(join(workspace, "notes.md"), "utf8")).toBe("written by the Skish");
    for (const table of ["messages", "attachments", "harness_sessions", "outside_reads"]) expect(rows(db, table, thread.id)).toBe(0);
    expect(db.query("SELECT 1 FROM threads WHERE id = $id").get({ id: thread.id })).toBeNull();
    expect(existsSync(join(paths.attachments, thread.id))).toBe(false);
  });

  test("the sweep deletes temporary chats left idle for a day, never one that is answering, and every one at startup", async () => {
    const harness = new GateHarness("codex", "ChatGPT");
    const home = tempHome();
    const { app, client } = start({ harnesses: [harness] }, home);
    const old = await client.createThread({ temporary: true });
    const answering = await client.createThread({ temporary: true });
    const fresh = await client.createThread({ temporary: true });
    const normal = await client.createThread();
    await harness.send(client, answering.id, "Take your time");
    const dayAgo = Date.now() - TEMPORARY_CHAT_IDLE_MS - 1_000;
    app.store.db.query("UPDATE threads SET updated_at = $at WHERE id IN ($old, $answering, $normal)")
      .run({ at: dayAgo, old: old.id, answering: answering.id, normal: normal.id });

    expect(await app.chat.deleteTemporaryThreads(Date.now() - TEMPORARY_CHAT_IDLE_MS)).toBe(1);
    expect(app.store.getThread(old.id)).toBeNull();
    expect(app.store.getThread(answering.id)).not.toBeNull();
    expect(app.store.getThread(fresh.id)).not.toBeNull();
    expect(app.store.getThread(normal.id)).not.toBeNull();
    harness.release();
    await app.chat.waitForThread(answering.id);
    await stop(app);

    // No browser can still be in one after a restart, so the next start deletes them all.
    const restarted = start({ harnesses: [new GateHarness("codex", "ChatGPT")] }, home);
    for (let tries = 0; tries < 50 && restarted.app.store.listTemporaryThreads().length; tries++) await Bun.sleep(10);
    expect(restarted.app.store.listTemporaryThreads()).toEqual([]);
    expect(restarted.app.store.getThread(normal.id)).not.toBeNull();
  });

  test("a database copy before an update and an offline backup leave out temporary chats and their files", async () => {
    const home = tempHome();
    const { app, client, paths } = startFake(home);
    const normal = await client.createThread();
    const normalUpload = await client.uploadAttachment(normal.id, new Blob(["keep me"]), "keep.txt");
    await client.sendMessage(normal.id, "Save narwhals", [normalUpload.id]);
    await app.chat.waitForThread(normal.id);
    const temporary = await client.createThread({ temporary: true });
    const upload = await client.uploadAttachment(temporary.id, new Blob(["drop me"]), "drop.txt");
    await client.sendMessage(temporary.id, "Forget zebrafish", [upload.id]);
    await app.chat.waitForThread(temporary.id);

    // The updater's copy, which `Store.backupTo` writes before each update.
    const scratch = mkdtempSync(join(tmpdir(), "skishes-copy-"));
    defer(() => rmSync(scratch, { recursive: true, force: true }));
    const copyPath = join(scratch, "skishes.db.partial");
    app.store.backupTo(copyPath);
    const copy = new Database(copyPath, { readonly: true });
    try {
      expect(copy.query("SELECT 1 FROM threads WHERE id = $id").get({ id: temporary.id })).toBeNull();
      expect(rows(copy, "messages", temporary.id)).toBe(0);
      expect(rows(copy, "attachments", temporary.id)).toBe(0);
      expect(rows(copy, "messages", normal.id)).toBeGreaterThan(0);
      expect(copy.query("SELECT COUNT(*) AS n FROM messages_fts WHERE messages_fts MATCH 'zebrafish'").get()).toEqual({ n: 0 });
      expect(copy.query("SELECT COUNT(*) AS n FROM messages_fts WHERE messages_fts MATCH 'narwhals'").get()).toEqual({ n: 2 });
    } finally {
      copy.close();
    }
    // Freed pages are zeroed, so the file holds no text from the temporary chat.
    expect(readFileSync(copyPath).includes("zebrafish")).toBe(false);
    // The live database still has it until the person leaves.
    expect(app.store.getThread(temporary.id)).not.toBeNull();

    // An offline backup reads the stopped host's folder, before a restart could sweep it.
    await stop(app);
    const out = join(tempHome(), "household.tar");
    const created = createBackup({ home, out });
    const entries = created.manifest.entries.map((entry) => entry.path);
    expect(entries).toContain(`attachments/${normal.id}`);
    expect(entries.some((path) => path.startsWith(`attachments/${temporary.id}`))).toBe(false);
    expect(existsSync(join(paths.attachments, temporary.id))).toBe(true);

    const target = join(tempHome(), "restored");
    restoreBackup(out, target);
    const restored = new Database(join(target, "skishes.db"), { readonly: true });
    try {
      expect(restored.query("SELECT COUNT(*) AS n FROM threads WHERE temporary = 1").get()).toEqual({ n: 0 });
      expect(rows(restored, "messages", normal.id)).toBeGreaterThan(0);
    } finally {
      restored.close();
    }
    expect(readFileSync(join(target, "skishes.db")).includes("zebrafish")).toBe(false);
    expect(existsSync(join(target, "attachments", temporary.id))).toBe(false);
  });
});

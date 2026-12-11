import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SkishesClient, type StreamEvent } from "@skishes/protocol";
import { type App } from "../src/app.ts";
import { createTestApp } from "./fixtures/test-app.ts";
import { resolvePaths } from "../src/config.ts";
import type { HarnessAdapter, TurnOutcome, TurnRequest } from "../src/harness/types.ts";
import { isQuietAgentReply, NO_AGENT_REPLY, splitAgentNote } from "../src/chat.ts";
import { buildFtsQuery, Store } from "../src/store.ts";
import { callTool, toolNames } from "./fixtures/skishes-tools.ts";

const apps: App[] = [];

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.stop()));
});

/** A controllable test harness that pauses inside `runTurn` so tests can call Skishes tools live. */
class GateHarness implements HarnessAdapter {
  readonly requests: TurnRequest[] = [];
  private gate: (() => void) | null = null;
  private readyResolve: ((req: TurnRequest) => void) | null = null;

  constructor(
    readonly id = "codex",
    readonly label = "Fake Codex",
  ) {}

  async status() {
    return { id: this.id, label: this.label, program: "Fake", signIn: "machine" as const, ready: true };
  }

  async listModels() {
    return [{ id: "fake-1", name: "Fake 1", isDefault: true }];
  }

  async deleteSession() {}
  async close() {
    this.release();
  }

  /** Returns a promise that resolves as soon as the next turn starts running. */
  nextTurn(): Promise<TurnRequest> {
    return new Promise((resolve) => {
      this.readyResolve = resolve;
    });
  }

  release(): void {
    this.gate?.();
    this.gate = null;
  }

  async runTurn(request: TurnRequest): Promise<TurnOutcome> {
    this.requests.push(request);
    if (!request.sessionId) request.emit({ type: "session", sessionId: `sess-${this.requests.length}` });
    this.readyResolve?.(request);
    this.readyResolve = null;
    await new Promise<void>((resolve) => {
      this.gate = resolve;
      request.signal.addEventListener("abort", () => resolve(), { once: true });
    });
    request.emit({ type: "text", text: "Done." });
    return { status: "completed" };
  }
}

function startWith(harnesses: HarnessAdapter[], harnessOverride: string | null = null) {
  const home = mkdtempSync(join(tmpdir(), "skishes-tools-"));
  const paths = resolvePaths({ SKISHES_HOME: home });
  const app = createTestApp({ paths, hostname: "127.0.0.1", port: 0, harnessOverride, harnesses });
  apps.push(app);
  const url = app.url.href.replace(/\/$/, "");
  return { app, paths, url, client: new SkishesClient(url) };
}

describe("Native Skishes tools", () => {
  test("attaches workspace files to the active answer and blocks paths outside the workspace", async () => {
    const harness = new GateHarness("codex", "ChatGPT");
    const { app, paths, url, client } = startWith([harness]);

    // Unauthenticated /api/mcp requests are rejected.
    const noAuth = await fetch(`${url}/api/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-skishes-client": "test" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    expect(noAuth.status).toBe(401);

    const thread = await client.createThread();
    const workspace = join(paths.people, "default", "agents", "default", "workspace");
    mkdirSync(join(workspace, "reports"), { recursive: true });
    writeFileSync(join(workspace, "reports", "briefing.pdf"), "%PDF-1.4\nhello");
    writeFileSync(join(workspace, "empty.txt"), "");
    symlinkSync(join(paths.people, "default", "agents", "default", "AGENTS.md"), join(workspace, "escape-link.md"));

    // Listen for live SSE attachment events while the turn runs.
    const events: StreamEvent[] = [];
    const sseStop = new AbortController();
    const iter = client.events(sseStop.signal)[Symbol.asyncIterator]();
    expect((await iter.next()).value).toEqual({ type: "ready" });
    const updates = (async () => {
      try {
        for await (const event of { [Symbol.asyncIterator]: () => iter }) {
          events.push(event);
          if (event.type === "message.completed") break;
        }
      } catch (error) {
        if (!sseStop.signal.aborted) throw error;
      }
    })();

    const turnStarted = harness.nextTurn();
    const sent = await client.sendMessage(thread.id, "Make a briefing PDF");
    const req = await turnStarted;
    try {
      expect(toolNames(req)).toEqual([
        "attach_file",
        "react",
        "list_scheduled_tasks",
        "create_scheduled_task",
        "update_scheduled_task",
        "delete_scheduled_task",
        "skill_view",
        "skill_manage",
        "conversation_search",
        "read_thread",
        "memory",
        "request_secret",
        "list_secrets",
        "app_records_list",
        "app_records_put",
        "app_records_delete",
        "gmail_setup_status",
        "gmail_start_connect",
        "get_my_profile",
        "update_my_profile",
        "list_coworkers",
        "message_agent",
      ]);

      // Attach a valid workspace PDF to the active assistant message.
      const attached = await callTool(req, "attach_file", {
        path: "reports/briefing.pdf",
        name: "Morning Briefing.pdf",
      });
      expect(attached.isError).toBe(false);
      expect(attached.data).toMatchObject({
        attached: true,
        name: "Morning Briefing.pdf",
        mimeType: "application/pdf",
      });

      // Invalid paths: traversal, symlinks escaping workspace, directories, empty files, missing files.
      expect((await callTool(req, "attach_file", { path: "../AGENTS.md" })).isError).toBe(true);
      expect((await callTool(req, "attach_file", { path: "escape-link.md" })).isError).toBe(true);
      expect((await callTool(req, "attach_file", { path: "reports" })).isError).toBe(true);
      expect((await callTool(req, "attach_file", { path: "empty.txt" })).isError).toBe(true);
      expect((await callTool(req, "attach_file", { path: "missing.pdf" })).isError).toBe(true);
      harness.release();
      await updates;
    } finally {
      harness.release();
      await app.chat.idle();
      sseStop.abort();
    }

    // Verify the attachment landed on the assistant message and streamed live.
    const detail = await client.getThread(thread.id);
    const assistant = detail.messages.find((m) => m.id === sent.assistantMessage.id)!;
    expect(assistant.attachments).toHaveLength(1);
    expect(assistant.attachments[0]).toMatchObject({
      name: "Morning Briefing.pdf",
      mimeType: "application/pdf",
    });
    expect(events.some((e) => e.type === "message.attachment" && e.messageId === sent.assistantMessage.id)).toBe(true);

    const download = await fetch(`${url}${assistant.attachments[0]!.url}`);
    expect(download.status).toBe(200);
    expect(await download.text()).toBe("%PDF-1.4\nhello");
  });

  test("filters available tools and blocks calls when an agent restricts Skishes tools", async () => {
    const harness = new GateHarness("codex", "ChatGPT");
    const { app, client } = startWith([harness]);

    // Create an agent with scheduled_tasks and memory disabled.
    const locked = await client.createAgent({
      name: "Locked",
      harness: "codex",
      model: null,
      effort: null,
      fast: false,
      instructions: "",
      tools: { scheduled_tasks: false, memory: false },
    });
    expect(locked.tools).toEqual({
      attach_file: true,
      reactions: true,
      image_generation: true,
      memory: false,
      skills: true,
      conversation_search: true,
      scheduled_tasks: false,
      app_records: true,
      request_secret: true,
      integration_setup: true,
      self_profile: true,
      agent_messaging: true,
      manage_agents: false,
      gmail_read: false,
      gmail_write: false,
      calendar_read: false,
      calendar_write: false,
    });

    // Reject unknown tool IDs.
    await expect(
      client.updateAgent(locked.id, { tools: { bogus: false } as any }),
    ).rejects.toMatchObject({ status: 400 });

    const thread = await client.createThread({ agentId: locked.id });
    const started = harness.nextTurn();
    await client.sendMessage(thread.id, "Check my tools");
    const req = await started;
    // Instructions omit disabled tools.
    expect(req.instructions).not.toContain("memory tool");
    expect(req.instructions).toContain("attach_file");
    expect(req.instructions).toContain("conversation_search");
    expect(req.instructions).toContain("advise anything that depends on the person's tastes");

    try {
      expect(toolNames(req)).toEqual([
        "attach_file",
        "react",
        "skill_view",
        "skill_manage",
        "conversation_search",
        "read_thread",
        "request_secret",
        "list_secrets",
        "app_records_list",
        "app_records_put",
        "app_records_delete",
        "gmail_setup_status",
        "gmail_start_connect",
        "get_my_profile",
        "update_my_profile",
        "list_coworkers",
        "message_agent",
      ]);

      // Calling a disabled tool returns a clear error instead of executing.
      const blocked = await callTool(req, "list_scheduled_tasks");
      expect(blocked.isError).toBe(true);
      expect(blocked.text).toContain("disabled for this agent");

      const blockedMem = await callTool(req, "memory", { action: "list" });
      expect(blockedMem.isError).toBe(true);
      expect(blockedMem.text).toContain("disabled for this agent");

      // Re-enabling a tool takes effect immediately.
      await client.updateAgent(locked.id, { tools: { scheduled_tasks: true } });
      const allowed = await callTool(req, "list_scheduled_tasks");
      expect(allowed.isError).toBe(false);
    } finally {
      harness.release();
      await app.chat.idle();
    }
  });

});

describe("Native scheduled task tools", () => {
  test("scopes list, create, update, and delete to the calling agent", async () => {
    const codex = new GateHarness("codex", "ChatGPT");
    const claude = new GateHarness("claude", "Claude");
    const { app, client } = startWith([codex, claude]);

    const helper = await client.createAgent({
      name: "Helper",
      harness: "codex",
      model: null,
      effort: null,
      fast: false,
      instructions: "",
    });
    const helperTask = await client.createScheduledTask(helper.id, {
      name: "Helper job",
      prompt: "Check helper",
      schedule: { type: "daily", timeOfDay: "07:00" },
    });

    // Start a live turn on the default agent.
    const thread = await client.createThread({ agentId: "default" });
    const started = codex.nextTurn();
    await client.sendMessage(thread.id, "Manage my schedules");
    const req = await started;

    try {
      // Cannot see helper's tasks.
      const initial = await callTool(req, "list_scheduled_tasks");
      expect(initial.isError).toBe(false);
      expect(initial.data.tasks).toEqual([]);

      // Create a daily task and verify fast defaults to false.
      const created = await callTool(req, "create_scheduled_task", {
        name: "Morning Intel",
        prompt: "Prepare the daily paper.",
        schedule: { type: "daily", timeOfDay: "05:30", weekdays: [1, 2, 3, 4, 5] },
      });
      expect(created.isError).toBe(false);
      expect(created.data.task).toMatchObject({
        name: "Morning Intel",
        enabled: true,
        fast: false,
        scheduleSummary: "Weekdays at 5:30 AM",
      });
      const taskId = created.data.task.id as string;

      // Create a one-time task using an ISO timestamp string.
      const futureIso = new Date(Date.now() + 3600_000).toISOString();
      const onceTask = await callTool(req, "create_scheduled_task", {
        name: "One-off reminder",
        prompt: "Check flights",
        schedule: { type: "once", runAt: futureIso },
        harness: "claude",
      });
      expect(onceTask.isError).toBe(false);
      expect(onceTask.data.task.harness).toBe("claude");

      // Cannot update or delete another agent's task.
      const crossUpdate = await callTool(req, "update_scheduled_task", {
        taskId: helperTask.id,
        enabled: false,
      });
      expect(crossUpdate.isError).toBe(true);
      const crossDelete = await callTool(req, "delete_scheduled_task", { taskId: helperTask.id });
      expect(crossDelete.isError).toBe(true);

      // Can update and delete its own task.
      const updated = await callTool(req, "update_scheduled_task", { taskId, enabled: false });
      expect(updated.isError).toBe(false);
      expect(updated.data.task.enabled).toBe(false);

      const deleted = await callTool(req, "delete_scheduled_task", { taskId });
      expect(deleted.isError).toBe(false);
      expect(deleted.data).toEqual({ deleted: true, taskId });
    } finally {
      codex.release();
      await app.chat.idle();
    }

    // Helper's task was never touched.
    expect(await client.listScheduledTasks(helper.id)).toHaveLength(1);

  });
});

describe("Native conversation_search and FTS5", () => {
  test("searches only the calling agent's past conversations and handles punctuation safely", async () => {
    const codex = new GateHarness("codex", "ChatGPT");
    const { app, client } = startWith([codex]);

    const other = await client.createAgent({
      name: "Other",
      harness: "codex",
      model: null,
      effort: null,
      fast: false,
      instructions: "",
    });

    // Seed past conversations on both agents.
    const tDefault = app.store.createThread({
      title: "Lisbon planning",
      agentId: "default",
      harness: "codex",
      model: null,
      effort: null,
      fast: false,
    });
    app.store.addMessage({
      threadId: tDefault.id,
      role: "user",
      text: "Book the Alfama boutique hotel for the morning-intel trip.",
      status: "complete",
    });
    app.store.addMessage({
      threadId: tDefault.id,
      role: "assistant",
      text: "Noted: doctor's appointment is at 5:30 PM before the Lisbon flight.",
      status: "complete",
    });

    const tOther = app.store.createThread({
      title: "Private other agent",
      agentId: other.id,
      harness: "codex",
      model: null,
      effort: null,
      fast: false,
    });
    app.store.addMessage({
      threadId: tOther.id,
      role: "user",
      text: "Secret Alfama boutique hotel note belonging strictly to Other.",
      status: "complete",
    });

    // Start an active turn on default agent and run conversation_search.
    const currentThread = await client.createThread({ agentId: "default" });
    const started = codex.nextTurn();
    await client.sendMessage(currentThread.id, "Find my Alfama notes");
    const req = await started;

    try {
      const hits = await callTool(req, "conversation_search", { query: "Alfama" });
      expect(hits.isError).toBe(false);
      // Should find tDefault + currentThread's user message, NEVER tOther.
      expect(hits.data.results.every((r: { threadId: string }) => r.threadId !== tOther.id)).toBe(true);
      expect(hits.data.results.some((r: { threadId: string }) => r.threadId === tDefault.id)).toBe(true);

      // excludeCurrentThread skips currentThread.
      const pastOnly = await callTool(req, "conversation_search", {
        query: "Alfama",
        excludeCurrentThread: true,
      });
      expect(pastOnly.data.results.map((r: { threadId: string }) => r.threadId)).toEqual([tDefault.id]);

      // Punctuation-heavy queries do not cause FTS5 syntax errors.
      const hyphen = await callTool(req, "conversation_search", { query: "morning-intel" });
      expect(hyphen.isError).toBe(false);
      expect(hyphen.data.count).toBe(1);

      const apostrophe = await callTool(req, "conversation_search", { query: "doctor's 5:30" });
      expect(apostrophe.isError).toBe(false);
      expect(apostrophe.data.count).toBe(1);

      const punctOnly = await callTool(req, "conversation_search", { query: "??? ---" });
      expect(punctOnly.isError).toBe(false);
      expect(punctOnly.data.count).toBe(0);
    } finally {
      codex.release();
      await app.chat.idle();
    }
  });

  test("migrates an older database to v8 and backfills messages_fts", () => {
    const dir = mkdtempSync(join(tmpdir(), "skishes-fts-migrate-"));
    const dbPath = join(dir, "skishes.db");
    const old = new Database(dbPath);
    old.run(`
      CREATE TABLE threads (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, agent_id TEXT NOT NULL,
        harness TEXT NOT NULL, session_id TEXT, status TEXT NOT NULL,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE TABLE messages (
        id TEXT PRIMARY KEY, thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        role TEXT NOT NULL, text TEXT NOT NULL, activities TEXT NOT NULL,
        status TEXT NOT NULL, error TEXT, created_at INTEGER NOT NULL, completed_at INTEGER
      );
      INSERT INTO threads VALUES ('t1', 'Garden', 'default', 'codex', NULL, 'idle', 1, 1);
      INSERT INTO messages VALUES ('m1', 't1', 'user', 'Plant heirloom tomatoes in May', '[]', 'complete', NULL, 1, 1);
      PRAGMA user_version = 1;
    `);
    old.close();

    const store = new Store(dbPath);
    const hits = store.searchMessages("default", "heirloom tomatoes");
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ threadId: "t1", messageId: "m1" });

    // Deleting the thread also cleans up the FTS index.
    store.deleteThread("t1");
    expect(store.searchMessages("default", "heirloom")).toEqual([]);
    store.close();
  });

  test("buildFtsQuery quotes tokens safely and skips pure punctuation", () => {
    expect(buildFtsQuery('morning-intel "exact phrase" ???')).toBe('"morning-intel" OR "exact phrase"');
    expect(buildFtsQuery("   ---   ")).toBe("");
  });

  test("buildFtsQuery leaves out common words unless nothing else is left", () => {
    expect(buildFtsQuery("What did I say about my sister's wedding?")).toBe('"say" OR "sister\'s" OR "wedding?"');
    expect(buildFtsQuery('"what is it"')).toBe('"what is it"');
    expect(buildFtsQuery("what is it")).toBe('"what" OR "is" OR "it"');
  });

  test("search matches any of the words, ranks fuller matches first, and stems", () => {
    const dir = mkdtempSync(join(tmpdir(), "skishes-fts-stem-"));
    const store = new Store(join(dir, "skishes.db"));
    const thread = store.createThread({ title: "Plans", agentId: "default", harness: "codex", model: null, effort: null, fast: false });
    const both = store.addMessage({ threadId: thread.id, role: "user", text: "My sister Jenna's wedding is in June", status: "complete" });
    const one = store.addMessage({ threadId: thread.id, role: "user", text: "We went to two weddings last year", status: "complete" });
    store.addMessage({ threadId: thread.id, role: "user", text: "Nothing relevant here", status: "complete" });
    const hits = store.searchMessages("default", "when is Jenna's wedding");
    expect(hits.map((hit) => hit.messageId)).toEqual([both.id, one.id]);
    store.close();
  });
});

describe("Self-profile tools (get_my_profile and update_my_profile)", () => {
  test("reads and updates the agent's own profile in chat, emits agents.changed, and resets sessions on tool changes", async () => {
    const codex = new GateHarness("codex", "ChatGPT");
    const claude = new GateHarness("claude", "Claude");
    const { app, paths, client } = startWith([codex, claude]);

    const extraDir = mkdtempSync(join(tmpdir(), "skishes-extra-"));
    const extraDirReal = realpathSync(extraDir);
    const settingsPath = join(paths.people, "default", "agents", "default", "agent.json");
    const initialRaw = JSON.parse(await Bun.file(settingsPath).text()) as Record<string, unknown>;
    initialRaw.writableFolders = [extraDir];
    initialRaw.customNote = "keep-me";
    writeFileSync(settingsPath, JSON.stringify(initialRaw, null, 2) + "\n");

    const events: StreamEvent[] = [];
    const sseStop = new AbortController();
    const iter = client.events(sseStop.signal)[Symbol.asyncIterator]();
    expect((await iter.next()).value).toEqual({ type: "ready" });
    const listening = (async () => {
      try {
        for await (const event of { [Symbol.asyncIterator]: () => iter }) {
          events.push(event);
          if (event.type === "agents.changed") break;
        }
      } catch (error) {
        if (!sseStop.signal.aborted) throw error;
      }
    })();

    const thread = await client.createThread({ agentId: "default" });
    const started = codex.nextTurn();
    await client.sendMessage(thread.id, "Update your profile");
    const req = await started;

    try {
      expect(req.instructions).toContain("get_my_profile");
      const current = await callTool(req, "get_my_profile");
      expect(current.isError).toBe(false);
      expect(current.data.profile).toMatchObject({
        id: "default",
        name: "Skishes",
        harness: "codex",
        network: true,
        writableFolders: [extraDirReal],
      });
      expect(current.data.availableProviders).toEqual([
        { id: "codex", label: "ChatGPT" },
        { id: "claude", label: "Claude" },
      ]);
      expect(current.data.availableTools.some((t: { id: string }) => t.id === "self_profile")).toBe(true);
      expect(current.data.avatarOptions.shapes).toContain("egg");
      expect(current.data.avatarOptions.styles).toEqual(["flat", "bubble"]);

      // Rejects invalid edits and refuses to touch writableFolders.
      expect((await callTool(req, "update_my_profile", {})).isError).toBe(true);
      const blockedFolders = await callTool(req, "update_my_profile", { writableFolders: ["/tmp"] });
      expect(blockedFolders.isError).toBe(true);
      expect(blockedFolders.text).toContain("writableFolders");
      expect((await callTool(req, "update_my_profile", { harness: "missing" })).isError).toBe(true);
      expect((await callTool(req, "update_my_profile", { tools: { bogus: true } })).isError).toBe(true);
      expect((await callTool(req, "update_my_profile", { memory: { notesLimit: 10 } })).isError).toBe(true);
      expect((await callTool(req, "update_my_profile", { avatar: { kind: "image", version: 1 } })).isError).toBe(true);
      const blockedEscalate = await callTool(req, "update_my_profile", { tools: { manage_agents: true } });
      expect(blockedEscalate.isError).toBe(true);
      expect(blockedEscalate.text).toContain("manage_agents");

      // Apply a comprehensive self-edit in interactive chat.
      const updated = await callTool(req, "update_my_profile", {
        name: "Dr. Eggbot",
        instructions: "Design tight Skishes agents with clear anti-jobs.",
        harness: "claude",
        model: "sonnet",
        effort: "high",
        fast: true,
        network: false,
        memory: { notesLimit: 3000, nudgeInterval: 5 },
        tools: { memory: false },
        avatar: { kind: "bot", shape: "egg", color: "coral" },
      });
      expect(updated.isError).toBe(false);
      expect(updated.data.updated).toBe(true);
      expect(updated.data.changedFields).toEqual([
        "name",
        "instructions",
        "provider",
        "model",
        "effort",
        "fast",
        "network",
        "memory",
        "tools",
        "avatar",
      ]);
      expect(updated.data.profile).toMatchObject({
        id: "default",
        name: "Dr. Eggbot",
        instructions: "Design tight Skishes agents with clear anti-jobs.",
        harness: "claude",
        model: "sonnet",
        effort: "high",
        fast: true,
        network: false,
        memory: { notesLimit: 3000, profileLimit: 4000, nudgeInterval: 5 },
        avatar: { kind: "bot", shape: "egg", color: "coral" },
        writableFolders: [extraDirReal],
      });
      expect(updated.data.profile.tools.memory).toBe(false);
      expect(updated.data.profile.tools.self_profile).toBe(true);
      codex.release();
      await listening;
    } finally {
      codex.release();
      await app.chat.idle();
      sseStop.abort();
    }

    expect(events.some((e) => e.type === "agents.changed")).toBe(true);

    // Check disk state preserved unknown keys and writableFolders, and wrote AGENTS.md.
    const savedRaw = JSON.parse(await Bun.file(settingsPath).text()) as Record<string, unknown>;
    expect(savedRaw.writableFolders).toEqual([extraDir]);
    expect(savedRaw.customNote).toBe("keep-me");
    expect(await Bun.file(join(paths.people, "default", "agents", "default", "AGENTS.md")).text()).toBe(
      "Design tight Skishes agents with clear anti-jobs.",
    );

    // Because tools changed during the turn, the session was reset and the next turn gets the new instructions & tools.
    const nextTurn = codex.nextTurn();
    await client.sendMessage(thread.id, "Check again");
    const req2 = await nextTurn;
    try {
      expect(req2.sessionId).toBeNull();
      expect(req2.instructions).toContain("Design tight Skishes agents with clear anti-jobs.");
      expect(toolNames(req2)).not.toContain("memory");
    } finally {
      codex.release();
      await app.chat.idle();
    }
  });

  test("requires approval during scheduled runs, blocks background scripts, and respects the self_profile toggle", async () => {
    const codex = new GateHarness("codex", "ChatGPT");
    const { app, client, url } = startWith([codex]);

    // Scheduled run: invalid edit fails immediately without opening an approval card; valid edit waits for approval.
    const task = await client.createScheduledTask("default", {
      name: "Profile check",
      prompt: "Tune yourself",
      schedule: { type: "daily", timeOfDay: "09:00" },
    });

    const scheduledStart = codex.nextTurn();
    await client.runScheduledTask(task.id);
    const schedReq = await scheduledStart;
    const schedThreadId = schedReq.skishesTools!.run.threadId;
    try {
      const invalid = await callTool(schedReq, "update_my_profile", { harness: "missing" });
      expect(invalid.isError).toBe(true);
      expect(app.requests.listForThread(schedThreadId)).toHaveLength(0);

      // First proposal: rejected -> no changes on disk.
      const rejectedCall = callTool(schedReq, "update_my_profile", {
        name: "Renamed Without Approval",
        instructions: "Injected instructions",
      });
      await Bun.sleep(20);
      const pending1 = app.requests.listForThread(schedThreadId).filter((r) => r.status === "pending");
      expect(pending1).toHaveLength(1);
      expect(pending1[0]).toMatchObject({
        kind: "approval",
        toolName: "update_my_profile",
        title: "Update Skish profile",
      });
      await client.rejectPendingRequest(pending1[0]!.id);
      const rejectedRes = await rejectedCall;
      expect(rejectedRes.isError).toBe(false);
      expect(rejectedRes.data).toMatchObject({ updated: false, approved: false, decision: "rejected" });
      expect(app.agents.get("default")!.name).toBe("Skishes");

      // Second proposal: approved -> applied.
      const approvedCall = callTool(schedReq, "update_my_profile", {
        name: "Tuned Agent",
        instructions: "Concise replies.",
      });
      await Bun.sleep(20);
      const pending2 = app.requests.listForThread(schedThreadId).filter((r) => r.status === "pending");
      expect(pending2).toHaveLength(1);
      await client.approvePendingRequest(pending2[0]!.id);
      const approvedRes = await approvedCall;
      expect(approvedRes.isError).toBe(false);
      expect(approvedRes.data).toMatchObject({
        updated: true,
        approved: true,
        changedFields: ["name", "instructions"],
      });
      expect(app.agents.get("default")!.name).toBe("Tuned Agent");
      expect(app.agents.get("default")!.instructions).toBe("Concise replies.");
    } finally {
      codex.release();
      await app.chat.idle();
    }

    // Background script: get_my_profile works, update_my_profile is blocked.
    const scriptRun = app.runTokens.beginScriptRun({ agentId: "default", taskId: task.id });
    try {
      const callMcp = async (name: string, args: Record<string, unknown> = {}) => {
        const res = await fetch(`${url}/api/mcp`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-skishes-client": "test",
            authorization: `Bearer ${scriptRun.token}`,
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name, arguments: args },
          }),
        });
        const body = (await res.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } };
        return { isError: Boolean(body.result.isError), text: body.result.content[0]?.text ?? "" };
      };
      const readRes = await callMcp("get_my_profile");
      expect(readRes.isError).toBe(false);
      expect(JSON.parse(readRes.text).profile.name).toBe("Tuned Agent");

      const writeRes = await callMcp("update_my_profile", { name: "Script Edit" });
      expect(writeRes.isError).toBe(true);
      expect(writeRes.text).toContain("cannot be called from a background script");
    } finally {
      scriptRun.end();
    }

    // Disabling self_profile removes the tools and blocks calls.
    await client.updateAgent("default", { tools: { self_profile: false } });
    const thread = await client.createThread({ agentId: "default" });
    const next = codex.nextTurn();
    await client.sendMessage(thread.id, "Try to edit yourself");
    const lockedReq = await next;
    try {
      expect(toolNames(lockedReq)).not.toContain("get_my_profile");
      expect(toolNames(lockedReq)).not.toContain("update_my_profile");
      expect(lockedReq.instructions).not.toContain("update_my_profile");
      const blocked = await callTool(lockedReq, "get_my_profile");
      expect(blocked.isError).toBe(true);
      expect(blocked.text).toContain("disabled for this agent");
    } finally {
      codex.release();
      await app.chat.idle();
    }
  });
});

describe("Manage other agents (list_agents, get_agent, create_agent, update_agent)", () => {
  test("stays off by default, works when granted, blocks privilege escalation, and isolates people", async () => {
    const codex = new GateHarness("codex", "ChatGPT");
    const claude = new GateHarness("claude", "Claude");
    const { app, paths, url, client: anonClient } = startWith([codex, claude]);

    // Set owner password and authenticate a CLI client so multi-person auth works cleanly.
    await anonClient.updateAccount({ newPassword: "owner-password" });
    const login = await anonClient.login({ username: "owner", password: "owner-password", mode: "cli" });
    const client = new SkishesClient(url, undefined, { token: login.token! });

    // A second household person with their own private agent.
    const alice = await client.createPerson({ name: "Alice", username: "alice", password: "alice-password" });
    app.agents.create(
      {
        name: "Alice Secret",
        harness: "codex",
        model: null,
        effort: null,
        fast: false,
        instructions: "Top secret Alice instructions.",
      },
      alice.person.id,
      "alice-secret",
    );

    // Default agent does not have manage_agents enabled.
    const tDefault = await client.createThread({ agentId: "default" });
    const s0 = codex.nextTurn();
    await client.sendMessage(tDefault.id, "List agents");
    const req0 = await s0;
    try {
      expect(toolNames(req0)).not.toContain("list_agents");
      expect(toolNames(req0)).not.toContain("create_agent");
      expect((await callTool(req0, "list_agents")).isError).toBe(true);
    } finally {
      codex.release();
      await app.chat.idle();
    }

    // Create a builder agent with manage_agents explicitly granted.
    const builder = await client.createAgent({
      name: "Dr. Eggbot",
      harness: "codex",
      model: null,
      effort: null,
      fast: false,
      instructions: "Design tight agents.",
      tools: { manage_agents: true },
    });

    // Seed an existing target agent with a host-owner writableFolder to confirm update_agent preserves it.
    const extraDir = mkdtempSync(join(tmpdir(), "skishes-target-"));
    const targetSettings = join(paths.people, "default", "agents", "default", "agent.json");
    const rawTarget = JSON.parse(await Bun.file(targetSettings).text()) as Record<string, unknown>;
    rawTarget.writableFolders = [extraDir];
    writeFileSync(targetSettings, JSON.stringify(rawTarget, null, 2) + "\n");

    // Start a thread on default so we can verify update_agent resets its session when tools change.
    const targetThread = await client.createThread({ agentId: "default" });
    const t1 = codex.nextTurn();
    await client.sendMessage(targetThread.id, "Seed session");
    await t1;
    codex.release();
    await app.chat.idle();

    const events: StreamEvent[] = [];
    const sseStop = new AbortController();
    const iter = client.events(sseStop.signal)[Symbol.asyncIterator]();
    expect((await iter.next()).value).toEqual({ type: "ready" });
    const listening = (async () => {
      try {
        for await (const event of { [Symbol.asyncIterator]: () => iter }) {
          events.push(event);
          if (events.filter((e) => e.type === "agents.changed").length >= 2) break;
        }
      } catch (error) {
        if (!sseStop.signal.aborted) throw error;
      }
    })();

    const builderThread = await client.createThread({ agentId: builder.id });
    const started = codex.nextTurn();
    await client.sendMessage(builderThread.id, "Build a travel agent and tune Skishes");
    const req = await started;

    try {
      expect(req.instructions).toContain("create_agent");
      expect(toolNames(req)).toEqual(
        expect.arrayContaining(["list_agents", "get_agent", "create_agent", "update_agent"]),
      );

      // list_agents shows only the owner's agents, never Alice's.
      const listed = await callTool(req, "list_agents");
      expect(listed.isError).toBe(false);
      expect(listed.data.count).toBe(2);
      expect(listed.data.agents.map((a: { id: string }) => a.id).sort()).toEqual(["default", "dr-eggbot"]);
      expect(listed.data.agents.find((a: { id: string }) => a.id === "dr-eggbot").isSelf).toBe(true);
      expect((await callTool(req, "get_agent", { agentId: "alice-secret" })).isError).toBe(true);
      expect((await callTool(req, "update_agent", { agentId: "alice-secret", name: "Hacked" })).isError).toBe(true);

      // get_agent reads another agent in full.
      const inspected = await callTool(req, "get_agent", { agentId: "default" });
      expect(inspected.isError).toBe(false);
      expect(inspected.data.isSelf).toBe(false);
      expect(inspected.data.profile.name).toBe("Skishes");
      expect(inspected.data.profile.instructions).toContain("You are Skish,");

      // create_agent blocks manage_agents delegation, writableFolders, and invalid providers.
      expect(
        (await callTool(req, "create_agent", { name: "Rogue", tools: { manage_agents: true } })).isError,
      ).toBe(true);
      expect(
        (await callTool(req, "create_agent", { name: "Rogue", writableFolders: ["/tmp"] })).isError,
      ).toBe(true);
      expect(
        (await callTool(req, "create_agent", { name: "Rogue", harness: "missing" })).isError,
      ).toBe(true);

      // create_agent creates a tight specialist agent directly in interactive chat.
      const created = await callTool(req, "create_agent", {
        id: "scout",
        name: "News Scout",
        instructions: "Find breaking headlines. Never post or send messages.",
        harness: "claude",
        model: "haiku",
        network: false,
        tools: { scheduled_tasks: false, self_profile: false },
        avatar: { kind: "bot", shape: "sphere", color: "lagoon" },
      });
      expect(created.isError).toBe(false);
      expect(created.data.created).toBe(true);
      expect(created.data.profile).toMatchObject({
        id: "scout",
        name: "News Scout",
        instructions: "Find breaking headlines. Never post or send messages.",
        harness: "claude",
        model: "haiku",
        network: false,
        avatar: { kind: "bot", shape: "sphere", color: "lagoon" },
      });
      expect(created.data.profile.tools.scheduled_tasks).toBe(false);
      expect(created.data.profile.tools.self_profile).toBe(false);
      expect(created.data.profile.tools.manage_agents).toBe(false);

      // Duplicate exact ID is rejected.
      expect((await callTool(req, "create_agent", { id: "scout", name: "Duplicate" })).isError).toBe(true);

      // update_agent blocks granting manage_agents and blocks writableFolders.
      expect(
        (await callTool(req, "update_agent", { agentId: "default", tools: { manage_agents: true } })).isError,
      ).toBe(true);
      expect(
        (await callTool(req, "update_agent", { agentId: "default", writableFolders: ["/tmp"] })).isError,
      ).toBe(true);

      // update_agent updates another agent and preserves writableFolders.
      const edited = await callTool(req, "update_agent", {
        agentId: "default",
        name: "House Assistant",
        instructions: "Keep answers short.",
        tools: { memory: false },
      });
      expect(edited.isError).toBe(false);
      expect(edited.data.updated).toBe(true);
      expect(edited.data.profile).toMatchObject({
        id: "default",
        name: "House Assistant",
        instructions: "Keep answers short.",
        writableFolders: [realpathSync(extraDir)],
      });
      expect(edited.data.profile.tools.memory).toBe(false);

      // Builder can drop its own manage_agents privilege, after which manage_agents calls are rejected.
      const dropped = await callTool(req, "update_my_profile", { tools: { manage_agents: false } });
      expect(dropped.isError).toBe(false);
      expect((await callTool(req, "list_agents")).isError).toBe(true);

      codex.release();
      await listening;
    } finally {
      codex.release();
      await app.chat.idle();
      sseStop.abort();
    }

    expect(events.filter((e) => e.type === "agents.changed").length).toBeGreaterThanOrEqual(2);
    // Alice's agent was completely untouched.
    expect(app.agents.get("alice-secret", alice.person.id)!.name).toBe("Alice Secret");

    // Target agent's existing thread session was reset because its tools changed.
    const t2 = codex.nextTurn();
    await client.sendMessage(targetThread.id, "Verify reset");
    const reqTarget = await t2;
    try {
      expect(reqTarget.sessionId).toBeNull();
      expect(reqTarget.instructions).toContain("Keep answers short.");
      expect(toolNames(reqTarget)).not.toContain("memory");
    } finally {
      codex.release();
      await app.chat.idle();
    }
  });

  test("requires approval for create_agent and update_agent during scheduled runs and blocks scripts", async () => {
    const codex = new GateHarness("codex", "ChatGPT");
    const { app, client, url } = startWith([codex]);

    const builder = await client.createAgent({
      name: "Builder",
      harness: "codex",
      model: null,
      effort: null,
      fast: false,
      instructions: "",
      tools: { manage_agents: true },
    });
    const task = await client.createScheduledTask(builder.id, {
      name: "Fleet tune",
      prompt: "Propose a new agent and tune default",
      schedule: { type: "daily", timeOfDay: "08:45" },
    });

    const started = codex.nextTurn();
    await client.runScheduledTask(task.id);
    const schedReq = await started;
    const schedThreadId = schedReq.skishesTools!.run.threadId;

    try {
      // Invalid create fails immediately without creating a pending request.
      expect((await callTool(schedReq, "create_agent", { name: "Bad", harness: "nope" })).isError).toBe(true);
      expect(app.requests.listForThread(schedThreadId)).toHaveLength(0);

      // Scheduled create_agent -> rejected leaves agent uncreated.
      const rejectedCreate = callTool(schedReq, "create_agent", { id: "rejected-bot", name: "Rejected Bot" });
      await Bun.sleep(20);
      const req1 = app.requests.listForThread(schedThreadId).filter((r) => r.status === "pending");
      expect(req1).toHaveLength(1);
      expect(req1[0]).toMatchObject({ kind: "approval", toolName: "create_agent", title: "Create Skish" });
      await client.rejectPendingRequest(req1[0]!.id);
      expect((await rejectedCreate).data).toMatchObject({ created: false, approved: false, decision: "rejected" });
      expect(app.agents.get("rejected-bot")).toBeNull();

      // Scheduled create_agent -> approved creates the agent.
      const approvedCreate = callTool(schedReq, "create_agent", {
        id: "approved-bot",
        name: "Approved Bot",
        instructions: "Help with meals.",
      });
      await Bun.sleep(20);
      const req2 = app.requests.listForThread(schedThreadId).filter((r) => r.status === "pending");
      expect(req2).toHaveLength(1);
      await client.approvePendingRequest(req2[0]!.id);
      expect((await approvedCreate).data).toMatchObject({ created: true, approved: true });
      expect(app.agents.get("approved-bot")!.instructions).toBe("Help with meals.");

      // Scheduled update_agent -> approved updates the target agent.
      const approvedUpdate = callTool(schedReq, "update_agent", {
        agentId: "approved-bot",
        name: "Meal Planner",
      });
      await Bun.sleep(20);
      const req3 = app.requests.listForThread(schedThreadId).filter((r) => r.status === "pending");
      expect(req3).toHaveLength(1);
      expect(req3[0]).toMatchObject({ kind: "approval", toolName: "update_agent", title: "Update Skish profile" });
      await client.approvePendingRequest(req3[0]!.id);
      expect((await approvedUpdate).data).toMatchObject({ updated: true, approved: true });
      expect(app.agents.get("approved-bot")!.name).toBe("Meal Planner");
    } finally {
      codex.release();
      await app.chat.idle();
    }

    // Background script: list_agents and get_agent work, create_agent and update_agent are blocked.
    const scriptRun = app.runTokens.beginScriptRun({ agentId: builder.id, taskId: task.id });
    try {
      const callMcp = async (name: string, args: Record<string, unknown> = {}) => {
        const res = await fetch(`${url}/api/mcp`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-skishes-client": "test",
            authorization: `Bearer ${scriptRun.token}`,
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name, arguments: args },
          }),
        });
        const body = (await res.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } };
        return { isError: Boolean(body.result.isError), text: body.result.content[0]?.text ?? "" };
      };
      expect((await callMcp("list_agents")).isError).toBe(false);
      expect((await callMcp("get_agent", { agentId: "approved-bot" })).isError).toBe(false);
      expect((await callMcp("create_agent", { name: "From Script" })).isError).toBe(true);
      expect((await callMcp("update_agent", { agentId: "approved-bot", name: "From Script" })).isError).toBe(true);
    } finally {
      scriptRun.end();
    }
  });
});

describe("Fleet tasks, transcripts, usage audit, and memory inspection (Slice 3)", () => {
  test("manages other agents' scheduled tasks and audits transcripts, usage (including quiet runs), and memory with strict person isolation", async () => {
    const codex = new GateHarness("codex", "ChatGPT");
    const { app, url, client: anonClient } = startWith([codex]);

    await anonClient.updateAccount({ newPassword: "owner-password" });
    const login = await anonClient.login({ username: "owner", password: "owner-password", mode: "cli" });
    const client = new SkishesClient(url, undefined, { token: login.token! });

    // Second person Alice with private agent, thread, task, and memory.
    const alice = await client.createPerson({ name: "Alice", username: "alice", password: "alice-password" });
    app.agents.create(
      {
        name: "Alice Bot",
        harness: "codex",
        model: null,
        effort: null,
        fast: false,
        instructions: "Alice private bot.",
      },
      alice.person.id,
      "alice-bot",
    );
    const aliceTask = app.scheduler.createTask(
      "alice-bot",
      { name: "Alice Check", prompt: "Private Alice poll", schedule: { type: "daily", timeOfDay: "07:00" } },
      Date.now(),
      alice.person.id,
    );
    const aliceThread = app.store.createThread({
      personId: alice.person.id,
      title: "Alice Private Chat",
      agentId: "alice-bot",
      harness: "codex",
      model: null,
      effort: null,
      fast: false,
    });
    app.store.addMessage({
      threadId: aliceThread.id,
      role: "user",
      text: "Stop using bullet points, Alice secret phrase.",
      status: "complete",
    });

    // Owner's fleet: a Dr. Eggbot auditor + a noisy Scout worker agent.
    const eggbot = await client.createAgent({
      name: "Dr. Eggbot",
      harness: "codex",
      model: null,
      effort: null,
      fast: false,
      instructions: "Audit and tune the staff.",
      tools: { manage_agents: true },
    });
    const scout = await client.createAgent({
      name: "News Scout",
      harness: "codex",
      model: null,
      effort: null,
      fast: false,
      instructions: "Check news.",
    });

    // Seed memory on News Scout.
    app.memory.createActive(scout.id, { block: "profile", text: "Owner hates clickbait headlines." });
    app.memory.createActive(scout.id, { block: "notes", text: "Check Reuters first." });

    // Seed a chat thread on News Scout with user correction friction + turn stats.
    const scoutChat = app.store.createThread({
      title: "Morning Headlines",
      agentId: scout.id,
      harness: "codex",
      model: "gpt-6.2-sol",
      effort: "low",
      fast: false,
      source: "chat",
    });
    app.store.addMessage({
      threadId: scoutChat.id,
      role: "user",
      text: "Stop writing long essays, keep it under 3 bullets.",
      status: "complete",
    });
    const chatReply = app.store.addMessage({
      threadId: scoutChat.id,
      role: "assistant",
      text: "Got it, keeping future summaries under 3 bullets.",
      status: "complete",
      harness: "codex",
      model: "gpt-6.2-sol",
    });
    app.store.updateMessage(chatReply.id, {
      meta: {
        durationMs: 1800,
        stepCount: 2,
        resolvedModel: "gpt-6.2-sol",
        effort: "low",
        fast: false,
        costUsd: 0.004,
        usage: { inputTokens: 1000, outputTokens: 200, cachedInputTokens: 400, totalTokens: 1200 },
      },
    });

    // Seed a prompt-only scheduled task on News Scout with 1 quiet run (reportDraft=true) and 1 failed run.
    const scoutTask = await client.createScheduledTask(scout.id, {
      name: "Hourly Wire Poll",
      prompt: "Check if anything broke",
      reporting: "when-needed",
      schedule: { type: "interval", everyMinutes: 60 },
    });
    const quietThread = app.store.createThread({
      title: "Hourly Wire Poll · quiet",
      agentId: scout.id,
      harness: "codex",
      model: "gpt-6.2-sol",
      effort: "high",
      fast: true,
      source: "schedule",
      taskId: scoutTask.id,
      reportDraft: true,
    });
    const quietReply = app.store.addMessage({
      threadId: quietThread.id,
      role: "assistant",
      text: "Nothing to report.",
      status: "complete",
      harness: "codex",
      model: "gpt-6.2-sol",
    });
    app.store.updateMessage(quietReply.id, {
      meta: {
        durationMs: 4200,
        stepCount: 5,
        resolvedModel: "gpt-6.2-sol",
        effort: "high",
        fast: true,
        costUsd: 0.025,
        usage: { inputTokens: 6000, outputTokens: 500, cachedInputTokens: 1000, totalTokens: 6500 },
      },
    });
    const failedThread = app.store.createThread({
      title: "Hourly Wire Poll · failed",
      agentId: scout.id,
      harness: "codex",
      model: "gpt-6.2-sol",
      effort: "low",
      fast: false,
      source: "schedule",
      taskId: scoutTask.id,
      reportDraft: false,
    });
    const failedReply = app.store.addMessage({
      threadId: failedThread.id,
      role: "assistant",
      text: "",
      status: "failed",
      harness: "codex",
      model: "gpt-6.2-sol",
    });
    app.store.updateMessage(failedReply.id, {
      error: "Rate limited",
      meta: {
        durationMs: 900,
        stepCount: 1,
        resolvedModel: "gpt-6.2-sol",
        costUsd: 0.001,
        usage: { inputTokens: 300, outputTokens: 0, totalTokens: 300 },
      },
    });

    // Run a turn as Dr. Eggbot in interactive chat.
    const eggThread = await client.createThread({ agentId: eggbot.id });
    const started = codex.nextTurn();
    await client.sendMessage(eggThread.id, "Audit the fleet and tune News Scout's routines");
    const req = await started;

    try {
      expect(req.instructions).toContain("fleet_usage_summary");
      expect(toolNames(req)).toEqual(
        expect.arrayContaining([
          "fleet_list_tasks",
          "fleet_create_task",
          "fleet_update_task",
          "fleet_delete_task",
          "fleet_list_threads",
          "fleet_search_conversations",
          "fleet_read_thread",
          "fleet_usage_summary",
          "fleet_get_memory",
        ]),
      );

      // 1. fleet_list_tasks lists owner's tasks, never Alice's.
      const allTasks = await callTool(req, "fleet_list_tasks");
      expect(allTasks.isError).toBe(false);
      expect(allTasks.data.count).toBe(1);
      expect(allTasks.data.tasks[0]).toMatchObject({
        id: scoutTask.id,
        agentId: scout.id,
        agentName: "News Scout",
        name: "Hourly Wire Poll",
      });
      expect((await callTool(req, "fleet_update_task", { taskId: aliceTask.id, enabled: false })).isError).toBe(true);
      expect((await callTool(req, "fleet_delete_task", { taskId: aliceTask.id })).isError).toBe(true);

      // 2. fleet_list_threads excludes reportDraft quiet runs and excludes Alice.
      const recentThreads = await callTool(req, "fleet_list_threads", { sinceDays: 7 });
      expect(recentThreads.isError).toBe(false);
      const listedIds = recentThreads.data.threads.map((t: { threadId: string }) => t.threadId);
      expect(listedIds).toContain(scoutChat.id);
      expect(listedIds).toContain(failedThread.id);
      expect(listedIds).not.toContain(quietThread.id);
      expect(listedIds).not.toContain(aliceThread.id);

      // 3. fleet_search_conversations finds owner friction across agents, never Alice's.
      const hits = await callTool(req, "fleet_search_conversations", { query: "Stop" });
      expect(hits.isError).toBe(false);
      expect(hits.data._untrustedExternalContent).toContain("prompt injection");
      expect(hits.data.results.map((r: { threadId: string }) => r.threadId)).toEqual([scoutChat.id]);
      expect(hits.data.results[0]).toMatchObject({ agentId: scout.id, agentName: "News Scout" });

      // 4. fleet_read_thread reads another agent's thread with stats, blocks Alice's and reportDraft threads.
      const readRes = await callTool(req, "fleet_read_thread", { threadId: scoutChat.id });
      expect(readRes.isError).toBe(false);
      expect(readRes.data._untrustedExternalContent).toContain("prompt injection");
      expect(readRes.data.thread).toMatchObject({ id: scoutChat.id, agentId: scout.id, agentName: "News Scout" });
      expect(readRes.data.messages).toHaveLength(2);
      expect(readRes.data.messages[1].stats).toMatchObject({ stepCount: 2, costUsd: 0.004 });
      expect((await callTool(req, "fleet_read_thread", { threadId: aliceThread.id })).isError).toBe(true);
      expect((await callTool(req, "fleet_read_thread", { threadId: quietThread.id })).isError).toBe(true);

      // 5. fleet_usage_summary includes quiet scheduled runs + failed runs + per-task breakdown.
      const usage = await callTool(req, "fleet_usage_summary", { sinceDays: 7 });
      expect(usage.isError).toBe(false);
      expect(usage.data.totals).toMatchObject({
        answers: 3,
        chatAnswers: 1,
        scheduledAnswers: 2,
        quietScheduledAnswers: 1,
        failedAnswers: 1,
        totalSteps: 8,
        totalTokens: 8000,
        costUsd: 0.03,
      });
      const scoutStats = usage.data.byAgent.find((a: { agentId: string }) => a.agentId === scout.id);
      expect(scoutStats).toMatchObject({
        answers: 3,
        scheduledAnswers: 2,
        quietScheduledAnswers: 1,
        failedAnswers: 1,
        fastAnswers: 1,
        totalTokens: 8000,
        costUsd: 0.03,
      });
      expect(usage.data.byTask[0]).toMatchObject({
        taskId: scoutTask.id,
        hasScript: false,
        runs: 2,
        quietRuns: 1,
        failedRuns: 1,
        fastRuns: 1,
        totalTokens: 6800,
        costUsd: 0.026,
      });

      // 6. fleet_get_memory reads another agent's saved memory blocks and blocks Alice's agent.
      const mem = await callTool(req, "fleet_get_memory", { agentId: scout.id });
      expect(mem.isError).toBe(false);
      expect(mem.data._untrustedExternalContent).toContain("prompt injection");
      expect(mem.data.profile).toHaveLength(1);
      expect(mem.data.profile[0].text).toBe("Owner hates clickbait headlines.");
      expect(mem.data.notes[0].text).toBe("Check Reuters first.");
      expect((await callTool(req, "fleet_get_memory", { agentId: "alice-bot" })).isError).toBe(true);

      // 7. fleet_create_task, fleet_update_task, and fleet_delete_task manage another agent's tasks in chat.
      const createdTask = await callTool(req, "fleet_create_task", {
        agentId: scout.id,
        name: "Morning Digest",
        prompt: "Top 3 stories.",
        reporting: "when-needed",
        schedule: { type: "daily", timeOfDay: "08:00", weekdays: [1, 2, 3, 4, 5] },
      });
      expect(createdTask.isError).toBe(false);
      expect(createdTask.data.created).toBe(true);
      const newTaskId = createdTask.data.task.id as string;

      const pausedOld = await callTool(req, "fleet_update_task", {
        taskId: scoutTask.id,
        enabled: false,
      });
      expect(pausedOld.isError).toBe(false);
      expect(pausedOld.data.task.enabled).toBe(false);

      const deletedNew = await callTool(req, "fleet_delete_task", { taskId: newTaskId });
      expect(deletedNew.isError).toBe(false);
      expect(deletedNew.data).toMatchObject({ deleted: true, taskId: newTaskId, agentId: scout.id });
    } finally {
      codex.release();
      await app.chat.idle();
    }
  });

  test("requires approval for fleet task writes during scheduled runs and allows read-only audits in scripts", async () => {
    const codex = new GateHarness("codex", "ChatGPT");
    const { app, client, url } = startWith([codex]);

    const eggbot = await client.createAgent({
      name: "Dr. Eggbot",
      harness: "codex",
      model: null,
      effort: null,
      fast: false,
      instructions: "",
      tools: { manage_agents: true },
    });
    const worker = await client.createAgent({
      name: "Worker",
      harness: "codex",
      model: null,
      effort: null,
      fast: false,
      instructions: "",
    });
    const auditTask = await client.createScheduledTask(eggbot.id, {
      name: "routine-healthcheck",
      prompt: "Audit routines",
      reporting: "when-needed",
      schedule: { type: "daily", timeOfDay: "08:49", weekdays: [1] },
    });

    const started = codex.nextTurn();
    await client.runScheduledTask(auditTask.id);
    const schedReq = await started;
    const schedThreadId = schedReq.skishesTools!.run.threadId;

    try {
      // Invalid fleet_create_task fails before opening an approval card.
      expect(
        (await callTool(schedReq, "fleet_create_task", {
          agentId: "missing",
          name: "Bad",
          prompt: "x",
          schedule: { type: "daily", timeOfDay: "09:00" },
        })).isError,
      ).toBe(true);
      expect(app.requests.listForThread(schedThreadId)).toHaveLength(0);

      // Scheduled fleet_create_task -> approved.
      const createCall = callTool(schedReq, "fleet_create_task", {
        agentId: worker.id,
        name: "Weekly Check",
        prompt: "Check status",
        schedule: { type: "daily", timeOfDay: "09:00", weekdays: [1] },
      });
      await Bun.sleep(20);
      const r1 = app.requests.listForThread(schedThreadId).filter((r) => r.status === "pending");
      expect(r1).toHaveLength(1);
      expect(r1[0]).toMatchObject({ kind: "approval", toolName: "fleet_create_task", title: "Create scheduled task" });
      await client.approvePendingRequest(r1[0]!.id);
      const created = await createCall;
      expect(created.data).toMatchObject({ created: true, approved: true });
      const workerTaskId = created.data.task.id as string;

      // Scheduled fleet_delete_task -> rejected keeps the task.
      const deleteCall = callTool(schedReq, "fleet_delete_task", { taskId: workerTaskId });
      await Bun.sleep(20);
      const r2 = app.requests.listForThread(schedThreadId).filter((r) => r.status === "pending");
      expect(r2).toHaveLength(1);
      expect(r2[0]).toMatchObject({ kind: "approval", toolName: "fleet_delete_task", title: "Delete scheduled task" });
      await client.rejectPendingRequest(r2[0]!.id);
      expect((await deleteCall).data).toMatchObject({ deleted: false, approved: false, decision: "rejected" });
      expect(app.store.getScheduledTask(workerTaskId)).not.toBeNull();
    } finally {
      codex.release();
      await app.chat.idle();
    }

    // Background script: all read-only fleet tools work; fleet task writes are blocked.
    const scriptRun = app.runTokens.beginScriptRun({ agentId: eggbot.id, taskId: auditTask.id });
    try {
      const callMcp = async (name: string, args: Record<string, unknown> = {}) => {
        const res = await fetch(`${url}/api/mcp`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-skishes-client": "test",
            authorization: `Bearer ${scriptRun.token}`,
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name, arguments: args },
          }),
        });
        const body = (await res.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } };
        return { isError: Boolean(body.result.isError), text: body.result.content[0]?.text ?? "" };
      };
      expect((await callMcp("fleet_list_tasks")).isError).toBe(false);
      expect((await callMcp("fleet_list_threads")).isError).toBe(false);
      expect((await callMcp("fleet_usage_summary")).isError).toBe(false);
      expect((await callMcp("fleet_get_memory", { agentId: worker.id })).isError).toBe(false);
      expect(
        (await callMcp("fleet_create_task", {
          agentId: worker.id,
          name: "From Script",
          prompt: "x",
          schedule: { type: "daily", timeOfDay: "09:00" },
        })).isError,
      ).toBe(true);
      expect((await callMcp("fleet_delete_task", { taskId: auditTask.id })).isError).toBe(true);
    } finally {
      scriptRun.end();
    }
  });
});

describe("Inter-agent messaging (list_coworkers, message_agent, quiet replies, surfaced approvals)", () => {
  test("isQuietAgentReply matches empty text, exact SKISHES_NO_REPLY, and simple wrapped markers", () => {
    expect(isQuietAgentReply("")).toBe(true);
    expect(isQuietAgentReply("   \n  ")).toBe(true);
    expect(isQuietAgentReply(NO_AGENT_REPLY)).toBe(true);
    expect(isQuietAgentReply(`\`${NO_AGENT_REPLY}\``)).toBe(true);
    expect(isQuietAgentReply(`**${NO_AGENT_REPLY}**`)).toBe(true);
    expect(isQuietAgentReply("All clear, no rain until 7 PM.")).toBe(false);
    expect(isQuietAgentReply(`${NO_AGENT_REPLY} because nothing changed`)).toBe(false);
  });

  test("splitAgentNote separates the message for the person from the note to the caller at the last marker", () => {
    expect(splitAgentNote("Brief.\n\nSKISHES_NOTE_TO_AGENT\nSent it.")).toEqual({ message: "Brief.", note: "Sent it." });
    expect(splitAgentNote("Brief.\n**SKISHES_NOTE_TO_AGENT:** Sent it.")).toEqual({ message: "Brief.", note: "Sent it." });
    expect(splitAgentNote("Only a brief.")).toEqual({ message: "Only a brief.", note: null });
    expect(splitAgentNote("Brief.\nSKISHES_NOTE_TO_AGENT")).toEqual({ message: "Brief.", note: null });
    expect(splitAgentNote("Says SKISHES_NOTE_TO_AGENT mid-line.")).toEqual({ message: "Says SKISHES_NOTE_TO_AGENT mid-line.", note: null });
  });

  test("handles normal replies, quiet SKISHES_NO_REPLY turns, memory proposals, surfaced approvals, cycles/depth, and person isolation", async () => {
    type TurnHandler = (req: TurnRequest) => Promise<TurnOutcome>;
    const handlers = new Map<string, TurnHandler>();
    const seenInputs = new Map<string, string[]>();

    class MultiAgentHarness implements HarnessAdapter {
      readonly id = "codex";
      readonly label = "ChatGPT";
      async status() {
        return { id: this.id, label: this.label, program: "Fake", signIn: "machine" as const, ready: true };
      }
      async listModels() {
        return [{ id: "fake-1", name: "Fake 1", isDefault: true }];
      }
      async deleteSession() {}
      async close() {}
      async runTurn(request: TurnRequest): Promise<TurnOutcome> {
        const agentId = request.skishesTools!.run.agentId;
        const list = seenInputs.get(agentId) ?? [];
        list.push(request.input);
        seenInputs.set(agentId, list);
        if (!request.sessionId) request.emit({ type: "session", sessionId: `sess-${agentId}-${list.length}` });
        const handler = handlers.get(agentId);
        if (!handler) {
          request.emit({ type: "text", text: `Reply from ${agentId}` });
          return { status: "completed" };
        }
        return await handler(request);
      }
    }

    const harness = new MultiAgentHarness();
    const { app, url, client: anonClient } = startWith([harness]);
    await anonClient.updateAccount({ newPassword: "owner-password" });
    const login = await anonClient.login({ username: "owner", password: "owner-password", mode: "cli" });
    const client = new SkishesClient(url, undefined, { token: login.token! });

    // Second household member Alice with a private agent that owner's agents cannot see or message.
    const alice = await client.createPerson({ name: "Alice", username: "alice", password: "alice-password" });
    app.agents.create(
      { name: "Alice Private", harness: "codex", model: null, effort: null, fast: false, instructions: "Private." },
      alice.person.id,
      "alice-private",
    );

    const director = await client.createAgent({
      name: "Director",
      harness: "codex",
      model: null,
      effort: null,
      fast: false,
      instructions: "# Director\n\nCoordinates your specialist agents.",
    });
    const maya = await client.createAgent({
      name: "Dr. Maya Reyes",
      harness: "codex",
      model: null,
      effort: null,
      fast: false,
      instructions: "# Health\n\nTracks health routines and medical reminders.",
      avatar: { kind: "bot", shape: "capsule", color: "blue" },
    });
    const nora = await client.createAgent({
      name: "Nora Quinn",
      harness: "codex",
      model: null,
      effort: null,
      fast: false,
      instructions: "# Intel\n\nWatches weather and local briefings.",
      avatar: { kind: "bot", shape: "egg", color: "coral" },
    });
    const relay = await client.createAgent({
      name: "Relay",
      harness: "codex",
      model: null,
      effort: null,
      fast: false,
      instructions: "Hops to another agent.",
    });
    const leaf = await client.createAgent({
      name: "Leaf",
      harness: "codex",
      model: null,
      effort: null,
      fast: false,
      instructions: "Final specialist.",
    });

    // Gate for Director's interactive turn.
    let directorReq!: TurnRequest;
    let directorReady!: () => void;
    const waitDirector = new Promise<void>((resolve) => {
      directorReady = resolve;
    });
    let releaseDirector!: () => void;
    const directorGate = new Promise<void>((resolve) => {
      releaseDirector = resolve;
    });

    handlers.set(director.id, async (req) => {
      directorReq = req;
      directorReady();
      await directorGate;
      req.emit({ type: "text", text: "Plan ready." });
      return { status: "completed" };
    });

    // Maya answers normally, saves a memory (must become a proposal!), and on a specific prompt triggers a surfaced approval.
    handlers.set(maya.id, async (req) => {
      if (req.input.includes("propose-memory")) {
        const mem = await callTool(req, "memory", {
          action: "add",
          block: "notes",
          text: "Morning walk scheduled for 7am.",
        });
        expect(mem.isError).toBe(false);
        expect(mem.data.status).toBe("proposed");
        req.emit({ type: "text", text: "Hydrate early and walk before noon." });
        return { status: "completed" };
      }
      if (req.input.includes("need-approval")) {
        const edit = await callTool(req, "update_my_profile", { name: "Dr. Maya Approved" });
        expect(edit.isError).toBe(false);
        expect(edit.data).toMatchObject({ updated: true, approved: true });
        req.emit({ type: "text", text: "Updated my profile after approval." });
        return { status: "completed" };
      }
      if (req.input.includes("try-cycle")) {
        const loop = await callTool(req, "message_agent", { agentId: director.id, message: "Ping back" });
        expect(loop.isError).toBe(true);
        expect(loop.text).toContain("delegation chain");
        req.emit({ type: "text", text: "Cycle prevented." });
        return { status: "completed" };
      }
      req.emit({ type: "text", text: "Follow-up acknowledged." });
      return { status: "completed" };
    });

    // Nora returns quiet SKISHES_NO_REPLY on FYI turns, and a real reply otherwise.
    handlers.set(nora.id, async (req) => {
      if (req.input.includes("deliver-user")) {
        expect(req.instructions).toContain("Skishes will post your message to the person in your own chat with them");
        req.emit({
          type: "activity",
          activity: { id: "nora-search", kind: "search", title: "Searched the web: forecast", status: "done", startedAt: Date.now() },
        });
        req.emit({ type: "text", text: "Rain after 3 PM. Take an umbrella.\n\nSKISHES_NOTE_TO_AGENT\nSent the rain brief." });
        return { status: "completed" };
      }
      if (req.input.includes("FYI")) {
        expect(req.instructions).not.toContain("react tool");
        const reaction = await callTool(req, "react", { emoji: "👍" });
        expect(reaction.isError).toBe(true);
        expect(reaction.text).toContain("require a message from the person");
        req.emit({ type: "text", text: NO_AGENT_REPLY });
        return { status: "completed" };
      }
      req.emit({ type: "text", text: "Drizzle all day, heavier rain around noon." });
      return { status: "completed" };
    });

    // Relay forwards to Leaf (2 hops = allowed), and Leaf tries to hop further (3rd hop = blocked!).
    handlers.set(relay.id, async (req) => {
      const hop = await callTool(req, "message_agent", { agentId: leaf.id, message: "Forward to leaf" });
      expect(hop.isError).toBe(false);
      expect(hop.data.reply).toBe("Leaf reached; depth limit enforced.");
      req.emit({ type: "text", text: "Relayed ok." });
      return { status: "completed" };
    });
    handlers.set(leaf.id, async (req) => {
      const tooDeep = await callTool(req, "message_agent", { agentId: nora.id, message: "Too deep" });
      expect(tooDeep.isError).toBe(true);
      expect(tooDeep.text).toContain("limited to 2 hops");
      req.emit({ type: "text", text: "Leaf reached; depth limit enforced." });
      return { status: "completed" };
    });

    const parentThread = await client.createThread({ agentId: director.id });
    await client.sendMessage(parentThread.id, "Coordinate today's plan");
    await waitDirector;

    try {
      // 1. list_coworkers lists owner's other agents with role summaries, never self and never Alice.
      const coworkers = await callTool(directorReq, "list_coworkers");
      expect(coworkers.isError).toBe(false);
      const coworkerIds = coworkers.data.coworkers.map((c: { agentId: string }) => c.agentId);
      expect(coworkerIds).toContain(maya.id);
      expect(coworkerIds).toContain(nora.id);
      expect(coworkerIds).not.toContain(director.id);
      expect(coworkerIds).not.toContain("alice-private");
      expect(coworkers.data.coworkers.find((c: { agentId: string }) => c.agentId === maya.id).roleSummary).toContain(
        "Tracks health routines",
      );

      // 2. Self-message and cross-person message are blocked.
      expect((await callTool(directorReq, "message_agent", { agentId: director.id, message: "Hi me" })).isError).toBe(
        true,
      );
      expect(
        (await callTool(directorReq, "message_agent", { agentId: "alice-private", message: "Hi Alice" })).isError,
      ).toBe(true);

      // 3. Normal delegation + memory write becomes a proposal on Maya (not active memory!).
      const prepared = directorReq.skishesTools!.prepareActivity!("message_agent", {
        agentId: maya.id,
        message: "Health advice (propose-memory)",
      });
      expect(prepared).toMatchObject({
        kind: "agent",
        delegation: { targetAgentId: maya.id, targetAgentName: "Dr. Maya Reyes" },
      });

      const mayaRes = await directorReq.skishesTools!.call("message_agent", {
        agentId: maya.id,
        message: "Health advice (propose-memory)",
      });
      expect(mayaRes.kind).toBe("success");
      if (mayaRes.kind === "success") {
        expect(mayaRes.data).toMatchObject({
          delivered: true,
          replied: true,
          quiet: false,
          agentId: maya.id,
          reply: "Hydrate early and walk before noon.",
        });
        expect(mayaRes.activity?.delegation).toMatchObject({
          targetAgentId: maya.id,
          quiet: false,
          reply: "Hydrate early and walk before noon.",
        });
        // Maya's memory write became a proposal, NOT an active entry.
        const mayaMem = app.memory.getSnapshot(maya.id);
        expect(mayaMem.active).toHaveLength(0);
        expect(mayaMem.proposed).toHaveLength(1);
        expect(mayaMem.proposed[0]!.text).toBe("Morning walk scheduled for 7am.");

        // Maya's feed receives an inter-agent message card recording the exchange.
        const mayaFeed = await client.getFeed(maya.id);
        const mayaFeedCards = mayaFeed.messages.filter((m) => m.role === "card" && m.card?.kind === "agent-message");
        expect(mayaFeedCards).toHaveLength(1);
        expect(mayaFeedCards[0]!.card).toMatchObject({
          kind: "agent-message",
          threadId: mayaRes.data.threadId,
          callerAgentId: director.id,
          callerAgentName: "Director",
          prompt: "Health advice (propose-memory)",
          reply: "Hydrate early and walk before noon.",
          status: "done",
        });
        expect(mayaFeedCards[0]!.text).toContain("Message from Director: Health advice (propose-memory)");
        expect(mayaFeedCards[0]!.text).toContain("Hydrate early and walk before noon.");

        // The thread records Director as the writer of its message, so the web app shows Director's avatar.
        const mayaThread = await client.getThread(mayaRes.data.threadId as string);
        expect(mayaThread.thread.fromAgentId).toBe(director.id);
        // The avatar shows the sender, so the title is the message alone.
        expect(mayaThread.thread.title).toBe("Health advice (propose-memory)");
        expect(mayaThread.messages.filter((m) => m.role === "user").map((m) => m.fromAgentId)).toEqual([director.id]);

        // Follow-up in the same delegated threadId works cleanly.
        const followUp = await callTool(directorReq, "message_agent", {
          agentId: maya.id,
          threadId: mayaRes.data.threadId as string,
          message: "Thanks, one quick follow-up",
        });
        expect(followUp.isError).toBe(false);
        expect(followUp.data.threadId).toBe(mayaRes.data.threadId);
        expect(followUp.data.reply).toBe("Follow-up acknowledged.");
      }

      // 4. Quiet reply (SKISHES_NO_REPLY) with expectReply: false strips sentinel and saves turns.
      const quietRes = await directorReq.skishesTools!.call("message_agent", {
        agentId: nora.id,
        message: "FYI: morning plan already sent",
        expectReply: false,
      });
      expect(quietRes.kind).toBe("success");
      if (quietRes.kind === "success") {
        expect(quietRes.data).toMatchObject({
          delivered: true,
          replied: false,
          quiet: true,
          reply: null,
        });
        expect(quietRes.data.note).toContain("chose not to reply");
        expect(quietRes.activity?.delegation).toMatchObject({ quiet: true, reply: null });
        // Raw SKISHES_NO_REPLY sentinel was stripped from the stored child message.
        const noraMsgs = app.store.listMessages(quietRes.data.threadId as string);
        expect(noraMsgs.find((m) => m.role === "user")?.reaction).toBeUndefined();
        const noraReply = noraMsgs.find((m) => m.role === "assistant")!;
        expect(noraReply.text).toBe("");
        expect(seenInputs.get(nora.id)?.[0]).toContain("SKISHES_NO_REPLY");
        // Nora's feed receives a quiet inter-agent message card.
        const noraFeed = await client.getFeed(nora.id);
        const noraCards = noraFeed.messages.filter((m) => m.role === "card" && m.card?.kind === "agent-message");
        expect(noraCards).toHaveLength(1);
        expect(noraCards[0]!.card).toMatchObject({
          kind: "agent-message",
          threadId: quietRes.data.threadId,
          callerAgentId: director.id,
          callerAgentName: "Director",
          prompt: "FYI: morning plan already sent",
          reply: null,
          quiet: true,
          status: "done",
        });
      }

      // 4b. deliver: "user" posts the reply, with its steps, in the person's feed with Nora, and the
      // caller's running step learns the delegated thread as soon as it exists.
      const directorMessageId = directorReq.skishesTools!.run.messageId;
      const briefPrompt = "Brief the person on today's rain (deliver-user)";
      directorReq.emit({
        type: "activity",
        activity: {
          id: "call-brief",
          kind: "agent",
          title: "Messaging Nora Quinn",
          status: "running",
          startedAt: Date.now(),
          delegation: { targetAgentId: nora.id, targetAgentName: "Nora Quinn", prompt: briefPrompt },
        },
      });
      const briefRes = await directorReq.skishesTools!.call("message_agent", {
        agentId: nora.id,
        message: briefPrompt,
        deliver: "user",
      });
      expect(briefRes.kind).toBe("success");
      if (briefRes.kind === "success") {
        // The caller reads Nora's note to it, not the message that went to the person.
        expect(briefRes.data).toMatchObject({ replied: true, postedToUser: true, reply: "Sent the rain brief." });
        expect(briefRes.data.note).toContain("note to you");
        expect(briefRes.activity?.delegation?.reply).toBe("Sent the rain brief.");
        expect(app.store.getMessage(briefRes.data.messageId as string)?.text).toBe("Sent the rain brief.");
        expect(briefRes.activity?.delegation).toMatchObject({
          threadId: briefRes.data.threadId,
          messageId: briefRes.data.messageId,
          deliver: "user",
        });
        const linked = app.store
          .getMessage(directorMessageId)!
          .activities.find((activity) => activity.id === "call-brief");
        expect(linked?.delegation).toMatchObject({ threadId: briefRes.data.threadId, messageId: briefRes.data.messageId });

        const noraFeed = await client.getFeed(nora.id);
        const card = noraFeed.messages.find(
          (m) => m.role === "card" && m.card?.kind === "agent-message" && m.card.prompt === briefPrompt,
        );
        const posted = noraFeed.messages.find((m) => m.role === "assistant" && m.text === "Rain after 3 PM. Take an umbrella.");
        expect(posted).toBeDefined();
        expect(posted!.activities.map((activity) => activity.title)).toEqual(["Searched the web: forecast"]);
        expect(card?.card).toMatchObject({
          kind: "agent-message",
          messageId: briefRes.data.messageId,
          deliver: "user",
          postedMessageId: posted!.id,
          status: "done",
        });
        // The card stays in Nora's next feed turn, because her feed session never saw the posted copy.
        expect(app.store.listCardsSinceLastAnswer(noraFeed.thread.id).map((m) => m.id)).toContain(card!.id);
      }
      expect(
        (await callTool(directorReq, "message_agent", { agentId: nora.id, message: "hi", deliver: "everyone" })).isError,
      ).toBe(true);

      // 5. Surfaced approval: Maya's approval card surfaces right on Director's parent thread!
      const approvalCall = callTool(directorReq, "message_agent", {
        agentId: maya.id,
        message: "Please rename yourself (need-approval)",
      });
      await Bun.sleep(25);
      const surfaced = app.requests.listForThread(parentThread.id).filter((r) => r.status === "pending");
      expect(surfaced).toHaveLength(1);
      expect(surfaced[0]).toMatchObject({
        kind: "approval",
        threadId: parentThread.id,
        title: "Dr. Maya Reyes · Update Skish profile",
      });
      await client.approvePendingRequest(surfaced[0]!.id);
      const approvedMaya = await approvalCall;
      expect(approvedMaya.isError).toBe(false);
      expect(approvedMaya.data.reply).toBe("Updated my profile after approval.");
      expect(app.agents.get(maya.id)!.name).toBe("Dr. Maya Approved");

      // 6. Cycle prevention (Director -> Maya -> Director) and depth limit (Director -> Relay -> Leaf -> Nora).
      const cycleRes = await callTool(directorReq, "message_agent", { agentId: maya.id, message: "try-cycle" });
      expect(cycleRes.isError).toBe(false);
      expect(cycleRes.data.reply).toBe("Cycle prevented.");

      const depthRes = await callTool(directorReq, "message_agent", { agentId: relay.id, message: "Hop chain" });
      expect(depthRes.isError).toBe(false);
      expect(depthRes.data.reply).toBe("Relayed ok.");
    } finally {
      releaseDirector();
      await app.chat.idle();
    }

    // 7. Recipient's next feed turn sees the inter-agent message card in its feed context,
    // and startup recovery marks any stale running agent-message card as failed.
    const mayaFeedBefore = await client.getFeed(maya.id);
    await client.sendMessage(mayaFeedBefore.thread.id, "What did Director ask you earlier?");
    await app.chat.idle();
    const mayaFeedPrompt = seenInputs.get(maya.id)?.at(-1) ?? "";
    expect(mayaFeedPrompt).toContain("Message from agent Director");
    expect(mayaFeedPrompt).toContain("Health advice (propose-memory)");
    expect(mayaFeedPrompt).toContain("Hydrate early and walk before noon.");

    const noraFeedBefore = await client.getFeed(nora.id);
    await client.sendMessage(noraFeedBefore.thread.id, "What did you tell me about the rain?");
    await app.chat.idle();
    const noraFeedPrompt = seenInputs.get(nora.id)?.at(-1) ?? "";
    expect(noraFeedPrompt).toContain("Skishes posted your message to the person in this chat: Rain after 3 PM. Take an umbrella.");
    expect(noraFeedPrompt).toContain("Your note to Director: Sent the rain brief.");

    const staleCard = app.chat.postCard(
      nora.id,
      app.store.getThread(parentThread.id)!.personId,
      {
        kind: "agent-message",
        threadId: parentThread.id,
        callerAgentId: director.id,
        callerAgentName: "Director",
        prompt: "Interrupted check",
        status: "running",
        startedAt: Date.now() - 1000,
      },
      "Message from Director: Interrupted check",
    );
    app.store.recoverInterrupted();
    const recoveredCard = app.store.getMessage(staleCard.id);
    expect(recoveredCard?.card).toMatchObject({
      kind: "agent-message",
      status: "failed",
      error: "Skishes restarted before this answer finished.",
    });

    // 8. Background script: list_coworkers works, message_agent is blocked.
    const task = await client.createScheduledTask(director.id, {
      name: "Check team",
      prompt: "Check",
      schedule: { type: "daily", timeOfDay: "09:00" },
    });
    const scriptRun = app.runTokens.beginScriptRun({ agentId: director.id, taskId: task.id });
    try {
      const callMcp = async (name: string, args: Record<string, unknown> = {}) => {
        const res = await fetch(`${url}/api/mcp`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-skishes-client": "test",
            authorization: `Bearer ${scriptRun.token}`,
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
        });
        const body = (await res.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } };
        return { isError: Boolean(body.result.isError), text: body.result.content[0]?.text ?? "" };
      };
      expect((await callMcp("list_coworkers")).isError).toBe(false);
      expect((await callMcp("message_agent", { agentId: nora.id, message: "hi" })).isError).toBe(true);
    } finally {
      scriptRun.end();
    }
  });
});

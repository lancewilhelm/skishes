import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StafClient, type StreamEvent } from "@staf/protocol";
import { type App } from "../src/app.ts";
import { createTestApp } from "./fixtures/test-app.ts";
import { resolvePaths } from "../src/config.ts";
import type { HarnessAdapter, TurnOutcome, TurnRequest } from "../src/harness/types.ts";
import { buildFtsQuery, Store } from "../src/store.ts";
import { callTool, toolNames } from "./fixtures/staf-tools.ts";

const apps: App[] = [];

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.stop()));
});

/** A controllable test harness that pauses inside `runTurn` so tests can call Staf tools live. */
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
  const home = mkdtempSync(join(tmpdir(), "staf-tools-"));
  const paths = resolvePaths({ STAF_HOME: home });
  const app = createTestApp({ paths, hostname: "127.0.0.1", port: 0, harnessOverride, harnesses });
  apps.push(app);
  const url = app.url.href.replace(/\/$/, "");
  return { app, paths, url, client: new StafClient(url) };
}

describe("Native Staf tools", () => {
  test("attaches workspace files to the active answer and blocks paths outside the workspace", async () => {
    const harness = new GateHarness("codex", "ChatGPT");
    const { app, paths, url, client } = startWith([harness]);

    // Unauthenticated /api/mcp requests are rejected.
    const noAuth = await fetch(`${url}/api/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-staf-client": "test" },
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
        "list_scheduled_tasks",
        "create_scheduled_task",
        "update_scheduled_task",
        "delete_scheduled_task",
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

  test("filters available tools and blocks calls when an agent restricts Staf tools", async () => {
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
      memory: false,
      conversation_search: true,
      scheduled_tasks: false,
      app_records: true,
      request_secret: true,
      integration_setup: true,
      self_profile: true,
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

    try {
      expect(toolNames(req)).toEqual([
        "attach_file",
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
    const dir = mkdtempSync(join(tmpdir(), "staf-fts-migrate-"));
    const dbPath = join(dir, "staf.db");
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
    expect(buildFtsQuery('morning-intel "exact phrase" ???')).toBe('"morning-intel" "exact phrase"');
    expect(buildFtsQuery("   ---   ")).toBe("");
  });
});

describe("Self-profile tools (get_my_profile and update_my_profile)", () => {
  test("reads and updates the agent's own profile in chat, emits agents.changed, and resets sessions on tool changes", async () => {
    const codex = new GateHarness("codex", "ChatGPT");
    const claude = new GateHarness("claude", "Claude");
    const { app, paths, client } = startWith([codex, claude]);

    const extraDir = mkdtempSync(join(tmpdir(), "staf-extra-"));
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
        name: "Staf",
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
        instructions: "Design tight Staf agents with clear anti-jobs.",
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
        instructions: "Design tight Staf agents with clear anti-jobs.",
        harness: "claude",
        model: "sonnet",
        effort: "high",
        fast: true,
        network: false,
        memory: { notesLimit: 3000, profileLimit: 1375, nudgeInterval: 5 },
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
      "Design tight Staf agents with clear anti-jobs.",
    );

    // Because tools changed during the turn, the session was reset and the next turn gets the new instructions & tools.
    const nextTurn = codex.nextTurn();
    await client.sendMessage(thread.id, "Check again");
    const req2 = await nextTurn;
    try {
      expect(req2.sessionId).toBeNull();
      expect(req2.instructions).toContain("Design tight Staf agents with clear anti-jobs.");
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
    const schedThreadId = schedReq.stafTools!.run.threadId;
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
        title: "Update agent profile",
      });
      await client.rejectPendingRequest(pending1[0]!.id);
      const rejectedRes = await rejectedCall;
      expect(rejectedRes.isError).toBe(false);
      expect(rejectedRes.data).toMatchObject({ updated: false, approved: false, decision: "rejected" });
      expect(app.agents.get("default")!.name).toBe("Staf");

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
            "x-staf-client": "test",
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
    const client = new StafClient(url, undefined, { token: login.token! });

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
    const extraDir = mkdtempSync(join(tmpdir(), "staf-target-"));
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
    await client.sendMessage(builderThread.id, "Build a travel agent and tune Staf");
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
      expect(inspected.data.profile.name).toBe("Staf");
      expect(inspected.data.profile.instructions).toContain("Staf");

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
    const schedThreadId = schedReq.stafTools!.run.threadId;

    try {
      // Invalid create fails immediately without creating a pending request.
      expect((await callTool(schedReq, "create_agent", { name: "Bad", harness: "nope" })).isError).toBe(true);
      expect(app.requests.listForThread(schedThreadId)).toHaveLength(0);

      // Scheduled create_agent -> rejected leaves agent uncreated.
      const rejectedCreate = callTool(schedReq, "create_agent", { id: "rejected-bot", name: "Rejected Bot" });
      await Bun.sleep(20);
      const req1 = app.requests.listForThread(schedThreadId).filter((r) => r.status === "pending");
      expect(req1).toHaveLength(1);
      expect(req1[0]).toMatchObject({ kind: "approval", toolName: "create_agent", title: "Create agent" });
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
      expect(req3[0]).toMatchObject({ kind: "approval", toolName: "update_agent", title: "Update agent profile" });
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
            "x-staf-client": "test",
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

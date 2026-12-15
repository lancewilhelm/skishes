import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SkishesApiError, SkishesClient, type ThreadSource } from "@skishes/protocol";
import { Agents } from "../src/agents.ts";
import { Store } from "../src/store.ts";
import { storageCategory, UsageService } from "../src/usage.ts";
import type { App } from "../src/app.ts";
import { CODEX, GateHarness, testHosts } from "./fixtures/test-app.ts";

const { start, tempHome } = testHosts();
const DAY = 86_400_000;

async function status(action: Promise<unknown>): Promise<number> {
  try {
    await action;
    return 200;
  } catch (error) {
    if (error instanceof SkishesApiError) return error.status;
    throw error;
  }
}

/** A host with a signed-in owner and a household member, Alice, who has her own agent. */
async function household() {
  const host = start({ harnesses: [new GateHarness("codex", "Fake Codex", false)] });
  await host.client.updateAccount({ newPassword: "owner-password" });
  const login = await host.client.login({ username: "owner", password: "owner-password", mode: "cli" });
  const owner = new SkishesClient(host.url, undefined, { token: login.token! });
  const { person: alice } = await owner.createPerson({ name: "Alice", username: "alice", password: "alice-password" });
  const aliceLogin = await host.client.login({ username: "alice", password: "alice-password", mode: "cli" });
  const aliceClient = new SkishesClient(host.url, undefined, { token: aliceLogin.token! });
  host.app.agents.create({ name: "Alice Helper", ...CODEX, instructions: "" }, alice.id, "helper");
  return { ...host, owner, alice, aliceClient };
}

/** Saves a finished answer with usage metadata, `ageMs` ago. */
function answer(app: App, input: {
  threadId: string;
  harness: string;
  model: string;
  input: number;
  cached?: number;
  output: number;
  requests?: number;
  costUsd?: number;
  failed?: boolean;
  ageMs?: number;
}) {
  const message = app.store.addMessage({
    threadId: input.threadId,
    role: "assistant",
    text: "private answer text",
    status: input.failed ? "failed" : "complete",
    harness: input.harness,
    model: input.model,
  });
  app.store.updateMessage(message.id, {
    meta: {
      durationMs: 10,
      stepCount: 1,
      resolvedModel: input.model,
      turns: input.requests ?? 1,
      ...(input.costUsd !== undefined ? { costUsd: input.costUsd } : {}),
      usage: { inputTokens: input.input, cachedInputTokens: input.cached ?? 0, outputTokens: input.output },
    },
  });
  if (input.ageMs) {
    app.store.db.query("UPDATE messages SET created_at = ? WHERE id = ?").run(Date.now() - input.ageMs, message.id);
  }
  return message;
}

function thread(app: App, personId: string, agentId: string, title: string, source: ThreadSource = "chat", taskId?: string) {
  return app.store.createThread({ personId, agentId, title, ...CODEX, source, ...(taskId ? { taskId } : {}) }).id;
}

function task(app: App, personId: string, agentId: string, name: string) {
  return app.store.createScheduledTask({
    personId,
    agentId,
    name,
    prompt: "Check something",
    script: null,
    schedule: { type: "daily", timeOfDay: "05:30" },
    enabled: true,
    harness: null,
    model: null,
    effort: null,
    fast: false,
    nextRunAt: null,
  });
}

describe("Settings → Usage", () => {
  test("only the host owner can read usage and storage", async () => {
    const { owner, aliceClient } = await household();
    expect(await status(owner.getUsage("7d"))).toBe(200);
    expect(await status(owner.getStorageUsage())).toBe(200);
    expect(await status(aliceClient.getUsage("7d"))).toBe(403);
    expect(await status(aliceClient.getStorageUsage())).toBe(403);
    expect(await status(owner.getUsage("1y" as "7d"))).toBe(400);
  });

  test("a host without a password lets its local owner read usage, like Logs", async () => {
    const { client } = start();
    expect(await status(client.getUsage("24h"))).toBe(200);
    expect(await status(client.getHostLog())).toBe(200);
  });

  test("groups model use by provider and model, person, agent, and task over the period", async () => {
    const { app, owner, alice } = await household();
    const mine = thread(app, "default", "default", "Owner trip planning");
    const theirs = thread(app, alice.id, "helper", "Alice private medical question");
    const report = task(app, "default", "default", "Morning brief");
    const run = thread(app, "default", "default", "Morning brief run", "schedule", report.id);

    answer(app, { threadId: mine, harness: "chatgpt", model: "gpt-a", input: 1000, cached: 800, output: 100, requests: 3 });
    answer(app, { threadId: mine, harness: "chatgpt", model: "gpt-a", input: 500, output: 50, failed: true });
    answer(app, { threadId: theirs, harness: "anthropic", model: "claude-x", input: 4000, output: 400, costUsd: 0.25 });
    answer(app, { threadId: run, harness: "local", model: "llama", input: 200, output: 20 });
    // Outside the last day, inside the last week.
    answer(app, { threadId: theirs, harness: "anthropic", model: "claude-x", input: 9000, output: 900, ageMs: 3 * DAY });

    const day = await owner.getUsage("24h");
    expect(day.totals).toEqual({
      turns: 4,
      failedTurns: 1,
      modelRequests: 6,
      inputTokens: 5700,
      cachedInputTokens: 800,
      outputTokens: 570,
      reportedCostUsd: 0.25,
    });
    expect(day.byModel.map((row) => [row.harness, row.model, row.billing, row.inputTokens, row.turns])).toEqual([
      ["anthropic", "claude-x", "tokens", 4000, 1],
      ["chatgpt", "gpt-a", "plan", 1500, 2],
      ["local", "llama", "local", 200, 1],
    ]);
    expect(day.byModel.find((row) => row.harness === "chatgpt")?.reportedCostUsd).toBeNull();
    expect(day.byPerson.map((row) => [row.personName, row.turns])).toEqual([["Alice", 1], ["Owner", 3]]);
    expect(day.byAgent.map((row) => [row.personId, row.agentName, row.outputTokens])).toEqual([
      [alice.id, "Alice Helper", 400],
      ["default", "Skishes", 170],
    ]);
    expect(day.byTask).toMatchObject([{ taskId: report.id, name: "Morning brief", own: true, inputTokens: 200 }]);

    const week = await owner.getUsage("7d");
    expect(week.totals.turns).toBe(5);
    expect(week.byPerson[0]).toMatchObject({ personName: "Alice", inputTokens: 13_000 });
  });

  test("shows the owner's own conversation titles but never other people's", async () => {
    const { app, owner, alice } = await household();
    const mine = thread(app, "default", "default", "Owner trip planning");
    const theirs = thread(app, alice.id, "helper", "Alice private medical question");
    const feed = thread(app, alice.id, "helper", "Alice feed", "feed");
    const aliceTask = task(app, alice.id, "helper", "Alice secret task");
    const run = thread(app, alice.id, "helper", "Alice secret task run", "schedule", aliceTask.id);
    answer(app, { threadId: mine, harness: "chatgpt", model: "gpt-a", input: 10, output: 1 });
    answer(app, { threadId: theirs, harness: "chatgpt", model: "gpt-a", input: 5000, output: 500 });
    answer(app, { threadId: feed, harness: "chatgpt", model: "gpt-a", input: 300, output: 30 });
    answer(app, { threadId: run, harness: "chatgpt", model: "gpt-a", input: 100, output: 10 });
    const runId = app.store.startScheduledRun(aliceTask.id, Date.now(), "schedule");
    app.store.finishScheduledRun(aliceTask.id, runId, "failed", null, "stderr: Alice's private path");

    const report = await owner.getUsage("7d");
    expect(report.topConversations.map((row) => [row.kind, row.personName, row.agentName, row.title, row.own])).toEqual([
      ["thread", "Alice", "Alice Helper", null, false],
      ["feed", "Alice", "Alice Helper", null, false],
      ["scheduled", "Alice", "Alice Helper", null, false],
      ["thread", "Owner", "Skishes", "Owner trip planning", true],
    ]);
    expect(report.byTask[0]).toMatchObject({ taskId: aliceTask.id, name: null, own: false });
    expect(report.schedules[0]).toMatchObject({ taskId: aliceTask.id, name: null, failed: 1, failing: true, lastFailureError: null });
    const text = JSON.stringify(report);
    for (const secret of ["Alice private medical", "Alice feed", "Alice secret task", "private path", "private answer text"]) {
      expect(text).not.toContain(secret);
    }
  });

  test("counts scheduled runs by outcome in the period, with the latest failure", async () => {
    const { app, owner } = await household();
    const brief = task(app, "default", "default", "Morning brief");
    const old = task(app, "default", "default", "Old check");
    const finish = (taskId: string, outcome: "quiet" | "reported" | "failed", error: string | null = null, ageMs = 0) => {
      const id = app.store.startScheduledRun(taskId, Date.now() - ageMs, "schedule");
      app.store.finishScheduledRun(taskId, id, outcome, null, error);
    };
    finish(brief.id, "quiet");
    finish(brief.id, "quiet");
    finish(brief.id, "reported");
    finish(brief.id, "failed", "First failure", 2 * 3600_000);
    finish(brief.id, "failed", "Provider said 429");
    finish(brief.id, "reported");
    // Only last week: it failed then, and it has not recovered.
    finish(old.id, "failed", "Old failure", 3 * DAY);

    const day = await owner.getUsage("24h");
    const row = day.schedules.find((item) => item.taskId === brief.id)!;
    expect(row).toMatchObject({ name: "Morning brief", own: true, runs: 6, quiet: 2, reported: 2, failed: 2, failing: false });
    expect(row.lastFailureError).toBe("Provider said 429");
    // A failing task shows up even without runs in the period.
    expect(day.schedules[0]).toMatchObject({ taskId: old.id, failing: true, runs: 0, lastFailureError: null });

    const week = await owner.getUsage("7d");
    expect(week.schedules.find((item) => item.taskId === old.id)).toMatchObject({ runs: 1, failed: 1, lastFailureError: "Old failure" });
  });
});

describe("storage breakdown", () => {
  test("sorts files in the data folder into categories", () => {
    expect(storageCategory(["skishes.db"])).toBe("database");
    expect(storageCategory(["skishes.db-wal"])).toBe("databaseWal");
    expect(storageCategory(["logs", "skishes.log"])).toBe("serviceLog");
    expect(storageCategory(["logs", "host.1.jsonl"])).toBe("hostLog");
    expect(storageCategory(["people", "p1", "agents", "a1", "workspace", "notes.md"])).toBe("workspaces");
    expect(storageCategory(["people", "p1", "agents", "a1", "home", ".cache", "x"])).toBe("homes");
    expect(storageCategory(["people", "p1", "agents", "a1", "agent.json"])).toBe("agentFiles");
    expect(storageCategory(["people", "p1", "agents", "workspace"])).toBe("agentFiles");
    expect(storageCategory(["people", "p1", "skills", "brief", "SKILL.md"])).toBe("skills");
    expect(storageCategory(["auth", "providers.json"])).toBe("other");
  });

  test("measures a data folder by category and database table, and caches the answer", async () => {
    const home = tempHome();
    const write = (path: string, bytes: number) => {
      mkdirSync(join(home, path, ".."), { recursive: true });
      writeFileSync(join(home, path), Buffer.alloc(bytes));
    };
    const store = new Store(join(home, "skishes.db"));
    try {
      write("attachments/t1/report.pdf", 5000);
      write("attachments/t2/photo.png", 3000);
      write("people/default/agents/a1/workspace/notes.md", 700);
      write("people/default/agents/a1/home/.npm/pkg.tgz", 9000);
      write("people/default/agents/a1/agent.json", 100);
      write("people/default/skills/brief/SKILL.md", 40);
      write("backups/before-0.1.0/skishes.db", 20_000);
      write("trash/agents/old/AGENTS.md", 60);
      write("logs/host.jsonl", 200);
      write("logs/skishes.log", 1200);
      const thread = store.createThread({ title: "t", agentId: "a1", ...CODEX });
      store.db.query("INSERT INTO outside_reads (thread_id, kind, tool, text, created_at) VALUES (?, 'web', 'web_fetch', ?, 0)")
        .run(thread.id, "word ".repeat(20_000));

      const usage = new UsageService({ store, agents: new Agents(join(home, "people"), home, () => "codex"), home, providerLabel: (id) => id });
      const report = await usage.storageReport();
      const bytes = Object.fromEntries(report.categories.map((category) => [category.id, category.bytes]));
      expect(bytes).toMatchObject({
        attachments: 8000,
        workspaces: 700,
        homes: 9000,
        agentFiles: 100,
        skills: 40,
        backups: 20_000,
        trash: 60,
        hostLog: 200,
        serviceLog: 1200,
      });
      expect(bytes.database).toBeGreaterThan(0);
      expect(report.categories.find((category) => category.id === "attachments")?.files).toBe(2);
      expect(report.totalBytes).toBe(report.categories.reduce((sum, category) => sum + category.bytes, 0));
      expect(report.partial).toBeNull();
      expect(report.threads).toEqual({ total: 1, scheduled: 0 });
      // SQLite's dbstat sees the outside reads and their full-text index.
      const outside = report.tables?.find((group) => group.id === "outsideReads");
      expect(outside?.bytes).toBeGreaterThan(100_000);

      write("attachments/t3/big.bin", 50_000);
      expect((await usage.storageReport()).measuredAt).toBe(report.measuredAt);
      const fresh = await usage.storageReport({ fresh: true });
      expect(fresh.categories.find((category) => category.id === "attachments")?.bytes).toBe(58_000);
    } finally {
      store.close();
    }
  });
});

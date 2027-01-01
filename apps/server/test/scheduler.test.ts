import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatScheduleSummary, SkishesClient, type StreamEvent } from "@skishes/protocol";
import { collect, testHosts } from "./fixtures/test-app.ts";
import { FakeHarness } from "../src/harness/fake.ts";
import type { TurnOutcome, TurnRequest } from "../src/harness/types.ts";
import { computeNextRunAt, validateSchedule } from "../src/schedule.ts";
import type { ScriptRunner } from "../src/script-runner.ts";
import { TEST_SCRIPT_RUNNER as SCRIPT_RUNNER } from "./fixtures/script-runner.ts";
import { SCHEMA_VERSION, Store } from "../src/store.ts";

const { apps, start, tempHome } = testHosts();
const CONFINED = SCRIPT_RUNNER.kind === "mac-sandbox" || SCRIPT_RUNNER.kind === "bubblewrap";

function startSchedulerApp(
  { codex = new FakeHarness({ id: "codex" }), ...options }:
    { codex?: FakeHarness; scriptTimeoutMs?: number; scriptRunner?: ScriptRunner } = {},
) {
  const claude = new FakeHarness({ id: "claude" });
  const host = start({ harnesses: [codex, claude], scriptRunner: SCRIPT_RUNNER, ...options });
  const workspace = join(host.paths.people, "default", "agents", "default", "workspace");
  return { ...host, workspace, codex, claude };
}


describe("scheduled run history", () => {
  const schedule = { type: "interval", everyMinutes: 30 } as const;

  test("quiet checks stay private, and only changes in health create notices", async () => {
    const { client, app, codex } = startSchedulerApp();
    const task = await client.createScheduledTask("default", {
      name: "Vault", script: "true", prompt: "Keep this private", schedule,
    });
    await client.runScheduledTask(task.id);
    await client.runScheduledTask(task.id);
    const success = (await client.listScheduledTasks("default"))[0]!.lastSuccessAt;
    expect(success).toBeNumber();
    expect((await client.getFeed("default")).messages).toHaveLength(0);
    await client.updateScheduledTask(task.id, { script: "echo private >&2; exit 3" });
    await client.runScheduledTask(task.id);
    await client.runScheduledTask(task.id);
    expect((await client.listScheduledTasks("default"))[0]!.lastSuccessAt).toBe(success);
    await client.updateScheduledTask(task.id, { script: "true" });
    await client.runScheduledTask(task.id);
    await client.runScheduledTask(task.id);
    const rows = await client.scheduledRuns(task.id);
    expect(rows.map((run) => run.status)).toEqual(["quiet", "quiet", "failed", "failed", "quiet", "quiet"]);
    expect(rows.every((run) => run.threadId === null && run.trigger === "manual")).toBe(true);
    expect(JSON.stringify(rows)).not.toContain("private");
    const feed = (await client.getFeed("default")).messages;
    expect(feed.map((m) => m.text)).toEqual(["Vault failed. Check Scheduled tasks for details.", "Vault is working again."]);
    expect(codex.requests).toHaveLength(0);
    await client.updateScheduledTask(task.id, { notifyFailures: false, script: "exit 1" });
    await client.runScheduledTask(task.id);
    expect((await client.getFeed("default")).messages).toHaveLength(2);
    expect((await client.scheduledRuns(task.id))[0]!.status).toBe("failed");
    await client.deleteScheduledTask(task.id);
    expect(app.store.scheduledRuns(task.id)).toEqual([]);
    await expect(client.scheduledRuns(task.id)).rejects.toMatchObject({ status: 404 });
  });

  test("startup groups missed slots, announces a missed reminder once and respects the grace period", async () => {
    const { app, client } = startSchedulerApp();
    const recurring = await client.createScheduledTask("default", { name: "Poll", script: "true", schedule });
    const now = recurring.nextRunAt! + 61 * 60_000;
    // The API refuses a reminder in the past, so make each one overdue afterwards.
    const reminder = async (name: string, minutes: number) => {
      const task = await client.createScheduledTask("default", { name, script: "true", schedule: { type: "once", runAt: now } });
      app.store.updateScheduledTask(task.id, { nextRunAt: now - minutes * 60_000 });
      return task;
    };
    const missed = await reminder("Appointment", 24 * 60 + 1);
    const due = await reminder("Soon", 2 * 60);
    const late = await client.createScheduledTask("default", { name: "Late poll", script: "true", schedule });
    app.store.updateScheduledTask(late.id, { nextRunAt: now - 10 * 60_000 });
    app.scheduler.reconcileOnStart(now);
    app.scheduler.reconcileOnStart(now);
    expect(await client.scheduledRuns(late.id)).toMatchObject([{ status: "missed", missedCount: 1 }]);
    expect((await client.listScheduledTasks("default")).find((t) => t.id === due.id)).toMatchObject({ enabled: true });
    expect(await client.scheduledRuns(recurring.id)).toMatchObject([
      { status: "missed", occurrenceAt: recurring.nextRunAt, missedCount: 3, attempts: 0 },
    ]);
    expect(await client.scheduledRuns(missed.id)).toMatchObject([{ status: "missed", missedCount: 1 }]);
    expect(await client.scheduledRuns(due.id)).toHaveLength(0);
    expect((await client.getFeed("default")).messages.map((m) => m.text)).toEqual([
      "Appointment missed its scheduled time and did not run.",
    ]);
    await app.scheduler.tick(now);
    expect(await client.scheduledRuns(due.id)).toMatchObject([{ status: "complete", trigger: "schedule" }]);
    expect((await client.listScheduledTasks("default")).find((t) => t.id === missed.id)).toMatchObject({
      enabled: false, recentStatus: "missed",
    });
  });

  test("after a crash only runs with saved work wait for a retry", async () => {
    const { app, client } = startSchedulerApp();
    const task = await client.createScheduledTask("default", { name: "Check", script: "true", schedule });
    const store = app.store;
    store.startScheduledRun(task.id, 1, "schedule");
    const runId = store.startScheduledRun(task.id, 2, "manual");
    const batch = store.createScheduledBatch({ taskId: task.id, occurrenceAt: 2, message: "private", now: Date.now() + 60_000 });
    store.trackSummary(runId, batch);
    store.recoverInterrupted();
    expect(await client.scheduledRuns(task.id)).toMatchObject([
      { status: "retrying", attempts: 0 }, { status: "interrupted", attempts: 1 },
    ]);
  });

  test("history keeps the latest 500 occurrences", async () => {
    const { app, client } = startSchedulerApp();
    const task = await client.createScheduledTask("default", { name: "Poll", script: "true", schedule });
    app.store.db.transaction(() => {
      for (let at = 1; at <= 505; at++) app.store.startScheduledRun(task.id, at, "schedule", 1);
    })();
    expect(app.store.db.query("SELECT COUNT(*) AS n FROM scheduled_runs").get()).toEqual({ n: 500 });
    expect((await client.scheduledRuns(task.id)).at(-1)?.occurrenceAt).toBe(6);
  });
});

test("scheduled scripts receive a workspace home and an explicit environment", async () => {
  const { client } = startSchedulerApp();
  const task = await client.createScheduledTask("default", {
    name: "Check job environment",
    schedule: { type: "interval", everyMinutes: 15 },
    script: 'test -z "${SKISHES_TEST_HOST_MARKER+x}" && test "$HOME" -ef . && command -v skishes >/dev/null',
  });

  const previous = process.env.SKISHES_TEST_HOST_MARKER;
  process.env.SKISHES_TEST_HOST_MARKER = "host-only";
  try {
    const run = await client.runScheduledTask(task.id);
    expect(run.task.lastRunStatus).toBe("complete");
    expect(run.thread).toBeNull();
  } finally {
    if (previous === undefined) delete process.env.SKISHES_TEST_HOST_MARKER;
    else process.env.SKISHES_TEST_HOST_MARKER = previous;
  }
});

test.if(CONFINED)("confined Python jobs keep workspace state and reach only their workspace and tool socket", async () => {
  const { client, app, paths, codex } = startSchedulerApp();
  const workspace = join(paths.people, "default", "agents", "default", "workspace");
  const privateFile = join(paths.home, "fixture.txt");
  writeFileSync(privateFile, "host fixture");
  const settings = join(paths.people, "default", "agents", "default", "agent.json");
  const hostFiles = () => [privateFile, settings, paths.secrets].map((path) => existsSync(path) && readFileSync(path, "utf8"));
  const before = hostFiles();
  const script = [
    "import errno, json, os, socket, subprocess, tempfile",
    "from pathlib import Path",
    "def denied(action):",
    "    try: action()",
    "    except OSError: return",
    "    raise AssertionError('unexpected access')",
    `for path in (${JSON.stringify(privateFile)}, ${JSON.stringify(settings)}, ${JSON.stringify(paths.secrets)}):`,
    "    denied(lambda: open(path).read())",
    "    # A write may land in the sandbox's own scratch space. The test checks the host's copy.",
    "    try: open(path, 'a').write('x')",
    "    except OSError: pass",
    "denied(lambda: open('/usr/skishes-escape', 'w'))",
    "# The host's own web listener and the internet are both out of reach.",
    `for address in (('127.0.0.1', ${app.url.port}), ('1.1.1.1', 53)):`,
    "    with socket.socket() as connection:",
    "        connection.settimeout(3)",
    "        result = connection.connect_ex(address)",
    "        assert result in (errno.EPERM, errno.EACCES, errno.ECONNREFUSED, errno.ENETUNREACH), (address, result)",
    "with tempfile.TemporaryFile() as temp: temp.write(b'job scratch')",
    "tools = json.loads(subprocess.check_output(['skishes', 'tool', 'list']))",
    "assert any(tool['name'] == 'list_scheduled_tasks' for tool in tools)",
    "state = Path('state.txt')",
    "state.write_text((state.read_text() if state.exists() else '') + 'x')",
  ];
  writeFileSync(join(workspace, "monitor.py"), script.join("\n"));
  const task = await client.createScheduledTask("default", {
    name: "Python monitor", script: "python3 monitor.py", prompt: "Summarize changes",
    schedule: { type: "interval", everyMinutes: 15 },
  });
  const manual = await client.runScheduledTask(task.id);
  expect(manual.task.lastRunError).toBeNull();
  expect(manual.thread).toBeNull();
  const [scheduled] = await app.scheduler.tick(task.nextRunAt! + 1000);
  expect(scheduled?.lastRunStatus).toBe("complete");
  expect(readFileSync(join(workspace, "state.txt"), "utf8")).toBe("xx");
  expect(hostFiles()).toEqual(before);
  expect(codex.requests).toHaveLength(0);
});

test.if(CONFINED)("confined scripts read the agent's read-only folders and change none of its granted folders", async () => {
  const { client, paths, workspace, codex } = startSchedulerApp();
  // Granted folders sit outside Skishes' data folder.
  const outside = realpathSync(tempHome());
  const vault = join(outside, "vault");
  const inbox = join(vault, "Inbox");
  const photos = join(outside, "photos");
  for (const folder of [inbox, photos]) mkdirSync(folder, { recursive: true });
  writeFileSync(join(vault, "health.json"), '{"progress":42}');
  writeFileSync(join(photos, "private.txt"), "photos");
  const settings = join(paths.people, "default", "agents", "default", "agent.json");
  const agent = JSON.parse(readFileSync(settings, "utf8"));
  writeFileSync(settings, JSON.stringify({ ...agent, readOnlyFolders: [vault], writableFolders: [inbox, photos] }));
  const files = () => [vault, inbox, photos].map((folder) => readdirSync(folder).sort().join(","));
  const before = files();

  const denied = (command: string) => `if ${command} 2>/dev/null; then echo "unexpected: ${command}"; exit 1; fi`;
  const task = await client.createScheduledTask("default", {
    name: "Sync health",
    schedule: { type: "interval", everyMinutes: 15 },
    script: [
      `cat '${vault}/health.json' > seen.json`,
      `ls '${vault}' >/dev/null`,
      denied(`echo x >> '${vault}/health.json'`),
      denied(`echo x > '${vault}/new.txt'`),
      // A writable grant inside a read-only folder stays read-only for scripts.
      denied(`echo x > '${inbox}/note.md'`),
      denied(`cat '${photos}/private.txt'`),
      denied(`echo x > '${photos}/new.txt'`),
    ].join("\n"),
  });
  const run = await client.runScheduledTask(task.id);
  expect(run.task.lastRunError).toBeNull();
  expect(run.task.lastRunStatus).toBe("complete");
  expect(readFileSync(join(vault, "health.json"), "utf8")).toBe('{"progress":42}');
  expect(files()).toEqual(before);
  expect(readFileSync(join(workspace, "seen.json"), "utf8")).toBe('{"progress":42}');
  expect(codex.requests).toHaveLength(0);
});

/** The person's threads, without the agent's feed. */
async function runThreads(client: SkishesClient) {
  return (await client.listThreads()).filter((thread) => thread.source !== "feed");
}

async function waitFor(check: () => boolean, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for the condition.");
    await Bun.sleep(20);
  }
}

describe("scheduled occurrences", () => {
  // The first task blocks its tick until the test writes `release` into the workspace.
  const BLOCKING_SCRIPT = "touch started; while [ ! -f release ]; do sleep 0.05; done";

  test("overlapping ticks run each due occurrence once", async () => {
    const { app, client, paths } = startSchedulerApp();
    const workspace = join(paths.people, "default", "agents", "default", "workspace");
    const schedule = { type: "interval", everyMinutes: 15 } as const;
    await client.createScheduledTask("default", { name: "Slow check", script: BLOCKING_SCRIPT, schedule });
    const counted = await client.createScheduledTask("default", {
      name: "Counted check", script: "echo run >> count.log", schedule,
    });
    const now = counted.nextRunAt! + 1000;

    const first = app.scheduler.tick(now);
    await waitFor(() => existsSync(join(workspace, "started")));
    await app.scheduler.tick(now);
    writeFileSync(join(workspace, "release"), "");
    await first;
    await app.scheduler.idle();

    expect(readFileSync(join(workspace, "count.log"), "utf8")).toBe("run\n");
  });

  test("a tick respects an edit, a pause, or a deletion made while it waits", async () => {
    const { app, client, paths, codex } = startSchedulerApp();
    const workspace = join(paths.people, "default", "agents", "default", "workspace");
    const schedule = { type: "interval", everyMinutes: 15 } as const;
    await client.createScheduledTask("default", { name: "Slow check", script: BLOCKING_SCRIPT, schedule });
    const edited = await client.createScheduledTask("default", { name: "Edited", prompt: "old prompt", schedule });
    const paused = await client.createScheduledTask("default", {
      name: "Paused", script: "echo run >> paused.log", schedule,
    });
    const deleted = await client.createScheduledTask("default", {
      name: "Deleted", script: "echo run >> deleted.log", schedule,
    });
    const now = deleted.nextRunAt! + 1000;

    const tick = app.scheduler.tick(now);
    await waitFor(() => existsSync(join(workspace, "started")));
    await client.updateScheduledTask(edited.id, { prompt: "new prompt" });
    await client.updateScheduledTask(paused.id, { enabled: false });
    await client.deleteScheduledTask(deleted.id);
    writeFileSync(join(workspace, "release"), "");
    await tick;
    await app.scheduler.idle();

    expect(codex.requests.map((request) => request.input)).toEqual(["new prompt"]);
    expect(existsSync(join(workspace, "paused.log"))).toBe(false);
    expect(existsSync(join(workspace, "deleted.log"))).toBe(false);
  });
});

describe("script limits", () => {
  const schedule = { type: "interval", everyMinutes: 15 } as const;
  // The background child inherits the script's output pipe, so it can hold the run open. It
  // counts in `beat` until something stops it. A process ID would not work, because a
  // confined script can live in its own process namespace.
  const BACKGROUND_CHILD = "(i=0; while :; do i=$((i+1)); echo $i > beat; sleep 0.05; done) & wait";
  const expectStopped = async (workspace: string) => {
    const beat = join(workspace, "beat");
    const before = readFileSync(beat, "utf8");
    await Bun.sleep(300);
    expect(readFileSync(beat, "utf8")).toBe(before);
  };

  test("the deadline ends the script's whole process tree", async () => {
    const { client, workspace } = startSchedulerApp({ scriptTimeoutMs: 500 });
    const task = await client.createScheduledTask("default", { name: "Hung check", script: BACKGROUND_CHILD, schedule });

    const startedAt = Date.now();
    const run = await client.runScheduledTask(task.id);

    expect(Date.now() - startedAt).toBeLessThan(2_500);
    expect(run.task.lastRunStatus).toBe("failed");
    expect(run.task.lastRunError).toContain("timed out");
    await expectStopped(workspace);
  }, 15_000);

  // A daemon-like child forks, leaves the script's group and session with setsid(), and counts
  // in `beat`. The process group kill alone does not reach it.
  const DETACHED_CHILD =
    `perl -MPOSIX -e 'if (fork) { select undef, undef, undef, 0.02 until -e "beat"; exit } ` +
    `POSIX::setsid(); for (my $i = 0;; $i++) { open my $h, ">", "beat.tmp"; print $h $i; close $h; rename "beat.tmp", "beat"; select undef, undef, undef, 0.03 }'`;

  test.if(CONFINED)("a process that a script detaches from its session stops when the script ends", async () => {
    const { client, workspace } = startSchedulerApp();
    const task = await client.createScheduledTask("default", { name: "Detached check", script: DETACHED_CHILD, schedule });

    const run = await client.runScheduledTask(task.id);

    expect(run.task.lastRunStatus).toBe("complete");
    await expectStopped(workspace);
  }, 15_000);

  test.if(CONFINED)("a timeout stops a process that the script detached from its session", async () => {
    const { client, workspace } = startSchedulerApp({ scriptTimeoutMs: 800 });
    const task = await client.createScheduledTask("default", { name: "Detached hang", script: `${DETACHED_CHILD}; sleep 30`, schedule });

    const run = await client.runScheduledTask(task.id);

    expect(run.task.lastRunError).toContain("timed out");
    await expectStopped(workspace);
  }, 15_000);

  test("retained output stays small while a script prints a lot", async () => {
    const { app, client, codex } = startSchedulerApp();
    const warmUp = await client.createScheduledTask("default", { name: "Warm up", script: "true", schedule });
    await client.runScheduledTask(warmUp.id);
    const task = await client.createScheduledTask("default", {
      name: "Loud check",
      script: "head -c 100000000 /dev/zero | tr '\\\\0' a",
      prompt: "Summarize",
      schedule,
    });

    Bun.gc(true);
    const before = process.memoryUsage().rss;
    await client.runScheduledTask(task.id);
    const growth = process.memoryUsage().rss - before;
    await app.scheduler.idle();

    expect(growth).toBeLessThan(64 * 1024 * 1024);
    const input = codex.requests[0]!.input;
    expect(input).toContain("… [truncated]");
    expect(input.length).toBeGreaterThan(128_000);
    expect(input.length).toBeLessThan(129_000);
  }, 30_000);

  test("a script may run for five minutes by default and pass on 128,000 bytes whole", async () => {
    const { app, client, codex } = startSchedulerApp();
    expect(app.scheduler["scriptTimeoutMs"]).toBe(300_000);
    const task = await client.createScheduledTask("default", {
      name: "Long report",
      script: "head -c 127999 /dev/zero | tr '\\0' a; echo",
      prompt: "Summarize",
      schedule,
    });
    await client.runScheduledTask(task.id);
    await app.scheduler.idle();

    const input = codex.requests[0]!.input;
    expect(input).toContain("a".repeat(127_999));
    expect(input).not.toContain("… [truncated]");
  });

  test("a run that fails to start its summary can run again", async () => {
    const { client, workspace, paths } = startSchedulerApp();
    const settings = join(paths.people, "default", "agents", "default", "agent.json");
    const original = readFileSync(settings, "utf8");
    const task = await client.createScheduledTask("default", {
      name: "Gated check",
      script: "touch started; while [ ! -f release ]; do sleep 0.05; done; echo match",
      prompt: "Summarize",
      schedule,
    });

    const first = client.runScheduledTask(task.id);
    await waitFor(() => existsSync(join(workspace, "started")));
    writeFileSync(settings, "{ not json");
    writeFileSync(join(workspace, "release"), "");
    await expect(first).rejects.toMatchObject({ status: 409 });
    writeFileSync(settings, original);
    expect((await client.listScheduledTasks("default"))[0]!.lastRunStatus).toBe("failed");

    const second = await client.runScheduledTask(task.id);
    expect(second.thread).not.toBeNull();
  });

  test("stopping the host ends a running script before the database closes", async () => {
    const { app, client, workspace, paths } = startSchedulerApp();
    const task = await client.createScheduledTask("default", { name: "Hung check", script: BACKGROUND_CHILD, schedule });
    const tick = app.scheduler.tick(task.nextRunAt! + 1000);
    await waitFor(() => existsSync(join(workspace, "beat")));

    apps.splice(apps.indexOf(app), 1);
    await app.stop();

    await expectStopped(workspace);
    expect((await tick).map((run) => run.lastRunStatus)).toEqual(["interrupted"]);
    const store = new Store(paths.db);
    expect(store.getScheduledTask(task.id)?.lastRunStatus).toBe("interrupted");
    expect(store.scheduledRuns(task.id)).toMatchObject([{ status: "interrupted", trigger: "schedule" }]);
    store.close();
  }, 15_000);
});

class ReportingHarness extends FakeHarness {
  constructor(private readonly reply: (request: TurnRequest) => string | Promise<string>) {
    super({ id: "codex" });
  }

  async runTurn(request: TurnRequest): Promise<TurnOutcome> {
    this.requests.push(request);
    request.emit({ type: "text", text: "Checking the report." });
    request.emit({
      type: "activity",
      activity: { id: "lookup", kind: "note", title: "Draft note", status: "done", startedAt: Date.now() },
    });
    request.emit({ type: "text.set", text: await this.reply(request) });
    return { status: "completed" };
  }
}

describe("optional scheduled reports", () => {
  const schedule = { type: "interval", everyMinutes: 15 } as const;
  const boundary = "SSE test boundary";
  const end = (event: StreamEvent) => event.type === "thread.upserted" && event.thread.title === boundary;

  test("a quiet decision keeps the run out of conversations, search, and events", async () => {
    const codex = new ReportingHarness(() => "  SKISHES_NO_REPORT  ");
    const { app, client } = startSchedulerApp({ codex });
    const task = await client.createScheduledTask("default", {
      name: "Mail check", prompt: "Only report a message that needs action.",
      script: "echo 'Routine mail sample'", schedule,
    });
    expect(task.reporting).toBe("always");
    expect((await client.updateScheduledTask(task.id, { reporting: "when-needed" })).reporting).toBe("when-needed");

    const events = await collect(client, end, async () => {
      expect(await client.runScheduledTask(task.id)).toMatchObject({ thread: null });
      await app.scheduler.idle();
      expect(await client.listThreads()).toEqual([]);
      const [result] = await client.listScheduledTasks("default");
      expect(result).toMatchObject({ reporting: "when-needed", lastRunStatus: "complete", lastRunThreadId: null });
      const [batch] = app.store.listScheduledBatches(task.id);
      expect(batch).toMatchObject({ status: "delivered", nextAttemptAt: null });
      await expect(client.getThread(batch!.threadId!)).rejects.toMatchObject({ status: 404 });
      expect(app.store.searchMessages("default", "Routine mail sample")).toEqual([]);
      expect(await client.scheduledRuns(task.id)).toMatchObject([{ status: "quiet", threadId: null }]);
      app.chat.createThread("default", { title: boundary });
    });

    expect(events.filter((event) => event.type === "tasks.changed" && event.runStarted)).toHaveLength(1);
    expect(events.slice(0, -1).every((event) => event.type === "tasks.changed")).toBe(true);
    expect(codex.requests[0]?.instructions).toContain("return exactly SKISHES_NO_REPORT");
  });

  test("an actionable report publishes once and a script marker cannot suppress it", async () => {
    const text = "The script mentioned SKISHES_NO_REPORT, but the contract is due tomorrow.";
    const codex = new ReportingHarness(() => text);
    const { app, client } = startSchedulerApp({ codex });
    const task = await client.createScheduledTask("default", {
      name: "Mail check", prompt: "Summarize the new email.", reporting: "when-needed",
      script: "if [ ! -f seen ]; then touch seen; echo SKISHES_NO_REPORT; fi", schedule,
    });

    const events = await collect(client, end, async () => {
      expect(await client.runScheduledTask(task.id)).toMatchObject({ thread: null });
      await app.scheduler.idle();
      const [report] = await runThreads(client);
      expect((await client.getThread(report!.id)).messages.at(-1)).toMatchObject({ text, status: "complete" });
      expect((await client.listScheduledTasks("default"))[0]!.lastRunThreadId).toBe(report!.id);
      await client.runScheduledTask(task.id);
      expect((await client.listScheduledTasks("default"))[0]!.lastRunThreadId).toBeNull();
      app.chat.createThread("default", { title: boundary });
    });

    expect(codex.requests).toHaveLength(1);
    const reporting = events.slice(0, -1).filter((event) => event.type !== "tasks.changed");
    const inFeed = (event: StreamEvent) =>
      (event.type === "thread.upserted" && event.thread.source === "feed") ||
      (event.type === "message.created" && event.message.role === "card");
    expect(reporting.filter((event) => !inFeed(event)).map((event) => event.type)).toEqual(["thread.upserted", "message.completed"]);
    expect(reporting.filter((event) => event.type === "message.created")).toHaveLength(1);
  });

  test("an approval reveals the thread and a later quiet decision sends no completion notification", async () => {
    const codex = new ReportingHarness(async (request) => {
      const run = request.skishesTools?.run;
      if (!run) throw new Error("The request has no Skishes tools.");
      await app.requests.requestApproval(run, {
        title: "Approve a change",
        summary: "The scheduled task needs your decision.",
        toolName: "test_action",
      });
      return "SKISHES_NO_REPORT";
    });
    const { app, client } = startSchedulerApp({ codex });
    const task = await client.createScheduledTask("default", {
      name: "Mail check", prompt: "Check for changes.", reporting: "when-needed", schedule,
    });

    const events = await collect(client, end, async () => {
      expect(await client.runScheduledTask(task.id)).toMatchObject({ thread: null });
      const [thread] = await client.listThreads();
      const { pendingRequests = [], messages } = await client.getThread(thread!.id);
      expect(pendingRequests[0]).toMatchObject({ status: "pending" });
      expect(messages.at(-1)).toMatchObject({ text: "", activities: [] });
      await client.approvePendingRequest(pendingRequests[0]!.id);
      await app.scheduler.idle();
      // The card already showed the run, so the quiet answer becomes a list of what was done.
      expect((await client.getThread(thread!.id)).messages.at(-1)).toMatchObject({
        text: "Done in this run:\n- Approve a change: you approved it.", status: "complete",
      });
      expect((await client.listScheduledTasks("default"))[0]!.lastRunThreadId).toBe(thread!.id);
      app.chat.createThread("default", { title: boundary });
    });

    expect(events.find((event) => event.type === "message.completed")).toMatchObject({ notify: false });
    expect(JSON.stringify(events)).not.toContain("SKISHES_NO_REPORT");
  });
});

describe("hosts without a script sandbox", () => {
  test("refuse scripts unless the owner opted in, and still run prompt-only tasks", async () => {
    // What a Linux host without SKISHES_ALLOW_UNSANDBOXED_SCRIPTS=1 resolves to.
    const { app, client, workspace, codex } = startSchedulerApp({
      scriptRunner: { kind: "refused", reason: "Skishes cannot confine scripts here. Set SKISHES_ALLOW_UNSANDBOXED_SCRIPTS=1." },
    });
    const schedule = { type: "interval", everyMinutes: 15 } as const;
    const scripted = await client.createScheduledTask("default", {
      name: "Mail check", script: "touch ran; echo match", prompt: "Summarize", schedule,
    });
    const promptOnly = await client.createScheduledTask("default", { name: "Brief", prompt: "Brief me", schedule });

    const refused = await client.runScheduledTask(scripted.id);
    expect(refused.thread).toBeNull();
    expect(refused.task.lastRunStatus).toBe("failed");
    expect(refused.task.lastRunError).toContain("SKISHES_ALLOW_UNSANDBOXED_SCRIPTS=1");
    expect(existsSync(join(workspace, "ran"))).toBe(false);

    const prompted = await client.runScheduledTask(promptOnly.id);
    await app.scheduler.idle();
    expect(prompted.thread).not.toBeNull();
    expect(codex.requests.map((request) => request.input)).toEqual(["Brief me"]);
  });
});

describe("saved batches", () => {
  // Like the mail monitor, it remembers what it has seen, so a second run finds nothing new.
  const TRACKER = "echo run >> runs.log; if [ ! -f seen ]; then touch seen; echo 'New mail: Your flight tomorrow'; fi";
  const PROMPT = "Summarize the new mail.";
  const countLines = (path: string) => (existsSync(path) ? readFileSync(path, "utf8").trim().split("\n").length : 0);

  function startHost(home: string, harness: FakeHarness) {
    const host = start({ harnesses: [harness], scriptRunner: SCRIPT_RUNNER }, home);
    return { ...host, runs: join(host.paths.people, "default", "agents", "default", "workspace", "runs.log") };
  }

  async function restart(host: ReturnType<typeof startHost>, home: string, harness: FakeHarness) {
    apps.splice(apps.indexOf(host.app), 1);
    await host.app.stop();
    return startHost(home, harness);
  }

  test("a match reaches the Inbox once after a failed summary and a restart", async () => {
    const home = tempHome();
    const failing = new FakeHarness({ id: "codex", fail: "The model is unavailable." });
    let host = startHost(home, failing);
    const task = await host.client.createScheduledTask("default", {
      name: "Mail tracker",
      script: TRACKER,
      prompt: PROMPT,
      schedule: { type: "interval", everyMinutes: 15 },
    });
    const occurrence = task.nextRunAt! + 1000;
    await host.app.scheduler.tick(occurrence);
    await host.app.scheduler.idle();
    expect(failing.requests).toHaveLength(1);
    expect(await host.client.scheduledRuns(task.id)).toMatchObject([{ status: "retrying", attempts: 1 }]);

    const working = new FakeHarness({ id: "codex" });
    host = await restart(host, home, working);
    await host.app.scheduler.tick(occurrence + 2 * 60_000);
    await host.app.scheduler.idle();

    expect(working.requests.map((request) => request.input)).toEqual([expect.stringContaining("Your flight tomorrow")]);
    expect(countLines(host.runs)).toBe(1);
    const threads = await runThreads(host.client);
    expect(threads).toHaveLength(1);
    const { messages } = await host.client.getThread(threads[0]!.id);
    expect(messages.at(-1)).toMatchObject({ role: "assistant", status: "complete" });
    expect((await host.client.listScheduledTasks("default"))[0]!.lastRunStatus).toBe("complete");

    expect(await host.client.scheduledRuns(task.id)).toMatchObject([
      { status: "reported", attempts: 2, threadId: threads[0]!.id, occurrenceAt: task.nextRunAt },
    ]);

    // The next poll finds nothing new, so it stays quiet.
    const next = (await host.client.listScheduledTasks("default"))[0]!.nextRunAt!;
    await host.app.scheduler.tick(next + 1000);
    await host.app.scheduler.idle();
    expect(countLines(host.runs)).toBe(2);
    expect(await runThreads(host.client)).toHaveLength(1);
    expect(working.requests).toHaveLength(1);
  });

  for (const reporting of ["always", "when-needed"] as const) {
    test(`a summary saved just before a crash is not asked for again (${reporting})`, async () => {
      const home = tempHome();
      let host = startHost(home, new FakeHarness({ id: "codex" }));
      const task = await host.client.createScheduledTask("default", {
        name: "Mail tracker", script: TRACKER, prompt: PROMPT, reporting, schedule: { type: "interval", everyMinutes: 15 },
      });
      // The host stops after the answer is saved but before the batch is marked delivered.
      Object.assign(host.app.scheduler, { finishRun: () => {} });
      const occurrence = task.nextRunAt! + 1000;
      await host.app.scheduler.tick(occurrence);
      await host.app.scheduler.idle();
      const [saved] = host.app.store.listScheduledBatches(task.id);
      expect(saved).toMatchObject({ status: "pending", attempts: 1 });

      const harness = new FakeHarness({ id: "codex" });
      host = await restart(host, home, harness);
      await host.app.scheduler.tick(occurrence + 2 * 60_000);
      await host.app.scheduler.idle();
      expect(harness.requests).toHaveLength(0);
      expect(host.app.store.listScheduledBatches(task.id)[0]).toMatchObject({ status: "delivered" });
      const answers = host.app.store.listMessages(saved!.threadId!).filter((message) => message.role === "assistant");
      expect(answers).toHaveLength(1);
      expect(countLines(host.runs)).toBe(1);
    });
  }

  test("a person's reply after a failed summary does not count as the summary", async () => {
    const home = tempHome();
    const failing = new FakeHarness({ id: "codex", fail: "The model is unavailable." });
    let host = startHost(home, failing);
    const task = await host.client.createScheduledTask("default", {
      name: "Mail tracker", script: TRACKER, prompt: PROMPT, reporting: "always", schedule: { type: "interval", everyMinutes: 15 },
    });
    const occurrence = task.nextRunAt! + 1000;
    await host.app.scheduler.tick(occurrence);
    await host.app.scheduler.idle();
    const [saved] = host.app.store.listScheduledBatches(task.id);

    // The person asks something in the visible thread, and that answer succeeds.
    const working = new FakeHarness({ id: "codex" });
    host = await restart(host, home, working);
    await host.client.sendMessage(saved!.threadId!, "Anything else?");
    await host.app.chat.waitForThread(saved!.threadId!);
    expect(working.requests).toHaveLength(1);

    await host.app.scheduler.tick(occurrence + 2 * 60_000);
    await host.app.scheduler.idle();
    expect(working.requests).toHaveLength(2);
    expect(host.app.store.listScheduledBatches(task.id)[0]).toMatchObject({ status: "delivered", attempts: 2 });
  });

  test("a saved retry is claimed once, even by a claimer that read it first", async () => {
    const home = tempHome();
    const failing = new FakeHarness({ id: "codex", fail: "The model is unavailable." });
    const host = startHost(home, failing);
    const task = await host.client.createScheduledTask("default", {
      name: "Mail tracker", script: TRACKER, prompt: PROMPT, schedule: { type: "interval", everyMinutes: 15 },
    });
    const occurrence = task.nextRunAt! + 1000;
    await host.app.scheduler.tick(occurrence);
    await host.app.scheduler.idle();
    const retryAt = occurrence + 2 * 60_000;

    // Another connection to the same database reads the due retry, as a second process would.
    const other = new Store(host.paths.db);
    try {
      const [seen] = other.listDueScheduledBatches(retryAt);
      expect(seen).toMatchObject({ status: "pending", attempts: 1 });
      await host.app.scheduler.tick(retryAt);
      await host.app.scheduler.idle();
      expect(failing.requests).toHaveLength(2);
      expect(other.claimScheduledBatch(seen!, retryAt + 60_000, retryAt)).toBeNull();

      // The other process claims the next retry just after this host read it, so this host
      // must leave it alone.
      const later = other.listScheduledBatches(task.id)[0]!.nextAttemptAt!;
      const store = host.app.store;
      const read = store.getScheduledBatch.bind(store);
      let won: ReturnType<Store["claimScheduledBatch"]> = null;
      store.getScheduledBatch = (id) => {
        const seen = read(id);
        if (seen && !won) won = other.claimScheduledBatch(seen, later + 15 * 60_000, later);
        return seen;
      };
      await host.app.scheduler.tick(later);
      await host.app.scheduler.idle();
      store.getScheduledBatch = read;
      expect(won).toMatchObject({ attempts: 2 });
      expect(failing.requests).toHaveLength(2);
    } finally {
      other.close();
    }
    expect(countLines(host.runs)).toBe(1);
  });

  test("a summary that keeps failing gets four attempts in one thread, and the script runs once", async () => {
    const home = tempHome();
    const failing = new FakeHarness({ id: "codex", fail: "The model is unavailable." });
    const host = startHost(home, failing);
    const runAt = Date.now() + 60_000;
    await host.client.createScheduledTask("default", {
      name: "Mail tracker",
      script: TRACKER,
      prompt: PROMPT,
      schedule: { type: "once", runAt },
    });

    for (let hour = 0; hour < 6; hour += 1) {
      await host.app.scheduler.tick(runAt + 1000 + hour * 60 * 60_000);
      await host.app.scheduler.idle();
    }

    expect(failing.requests).toHaveLength(4);
    expect(countLines(host.runs)).toBe(1);
    expect(await runThreads(host.client)).toHaveLength(1);
    const [task] = await host.client.listScheduledTasks("default");
    expect(task!.lastRunStatus).toBe("failed");
    expect(task!.lastRunError).toContain("The model is unavailable.");
  });

  test("a private summary retries the saved output after restart and can finish quietly", async () => {
    const home = tempHome();
    const failure = new FakeHarness({ id: "codex", fail: "The model is unavailable." });
    let host = startHost(home, failure);
    const task = await host.client.createScheduledTask("default", {
      name: "Mail tracker", script: TRACKER, prompt: PROMPT, reporting: "when-needed",
      schedule: { type: "interval", everyMinutes: 15 },
    });
    const occurrence = task.nextRunAt! + 1000;
    await host.app.scheduler.tick(occurrence);
    await host.app.scheduler.idle();

    expect(await host.client.listThreads()).toEqual([]);
    expect(failure.requests).toHaveLength(1);
    const working = new ReportingHarness(() => "SKISHES_NO_REPORT");
    host = await restart(host, home, working);
    await host.app.scheduler.tick(occurrence + 2 * 60_000);
    await host.app.scheduler.idle();

    expect(working.requests.map((request) => request.input)).toEqual([expect.stringContaining("Your flight tomorrow")]);
    expect(countLines(host.runs)).toBe(1);
    expect(await host.client.listThreads()).toEqual([]);
    expect((await host.client.listScheduledTasks("default"))[0]).toMatchObject({
      lastRunStatus: "complete", lastRunThreadId: null, lastRunError: null,
    });
  });

  test("the migration to saved batches keeps an existing host's tasks", () => {
    const path = join(mkdtempSync(join(tmpdir(), "skishes-migrate-")), "skishes.db");
    const v15 = new Database(path);
    v15.run(readFileSync(join(import.meta.dir, "fixtures", "schema-v15.sql"), "utf8"));
    const insert = v15.query(
      `INSERT INTO scheduled_tasks (id, person_id, agent_id, name, prompt, script, schedule, enabled, harness, model,
         effort, fast, next_run_at, last_run_at, last_run_thread_id, last_run_status, last_run_error, created_at, updated_at)
       VALUES ($id, 'default', 'default', $name, $prompt, $script, $schedule, 1, NULL, NULL, NULL, 0, $next, $last,
         NULL, 'complete', NULL, 1000, 2000)`,
    );
    insert.run({
      id: "mail", name: "Mail tracker", prompt: PROMPT, script: "python3 scripts/check-mail.py",
      schedule: JSON.stringify({ type: "interval", everyMinutes: 15 }), next: 5000, last: 4000,
    });
    insert.run({
      id: "brief", name: "Morning brief", prompt: "Brief me.", script: null,
      schedule: JSON.stringify({ type: "daily", timeOfDay: "07:00" }), next: 6000, last: null,
    });
    const before = v15.query<Record<string, unknown>, []>("SELECT * FROM scheduled_tasks ORDER BY id").all();
    v15.close();

    const store = new Store(path);
    expect(store.db.query("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
    expect(store.db.query("SELECT * FROM scheduled_tasks ORDER BY id").all()).toEqual(
      before.map((task) => ({ ...task, reporting: "always", notify_failures: 1, failing: 0, last_success_at: task.last_run_at })),
    );
    expect(store.listAllScheduledTasks().map((task) => [task.id, task.enabled, task.nextRunAt])).toEqual([
      ["mail", true, 5000],
      ["brief", true, 6000],
    ]);
    const batch = store.createScheduledBatch({ taskId: "mail", occurrenceAt: 5000, message: "m", now: 5001 });
    expect(store.listDueScheduledBatches(5001)).toEqual([batch]);
    store.deleteScheduledTask("mail");
    expect(store.listScheduledBatches("mail")).toEqual([]);
    store.close();
  });
});

describe("schedule math and formatting", () => {
  test("computes next run times for daily, weekday, interval, and one-time schedules", () => {
    // Wed Nov 25, 2026 08:00 local time
    const wedMorning = new Date(2026, 10, 25, 8, 0, 0, 0).getTime();

    const laterToday = computeNextRunAt({ type: "daily", timeOfDay: "09:30" }, wedMorning);
    expect(laterToday).toBe(new Date(2026, 10, 25, 9, 30, 0, 0).getTime());

    const tomorrowEarly = computeNextRunAt({ type: "daily", timeOfDay: "05:30" }, wedMorning);
    expect(tomorrowEarly).toBe(new Date(2026, 10, 26, 5, 30, 0, 0).getTime());

    // Only Fridays (5) -> Nov 27, 2026
    const friday = computeNextRunAt({ type: "daily", timeOfDay: "07:00", weekdays: [5] }, wedMorning);
    expect(friday).toBe(new Date(2026, 10, 27, 7, 0, 0, 0).getTime());

    const interval = computeNextRunAt({ type: "interval", everyMinutes: 30 }, wedMorning);
    expect(interval).toBe(wedMorning + 30 * 60_000);

    expect(computeNextRunAt({ type: "once", runAt: wedMorning + 60_000 }, wedMorning)).toBe(wedMorning + 60_000);
    expect(computeNextRunAt({ type: "once", runAt: wedMorning - 1000 }, wedMorning)).toBeNull();
  });

  test("validates schedules and formats summaries in plain English", () => {
    expect(validateSchedule({ type: "daily", timeOfDay: "05:30", weekdays: [5, 1, 1] })).toEqual({
      type: "daily",
      timeOfDay: "05:30",
      weekdays: [1, 5],
    });
    expect(() => validateSchedule({ type: "daily", timeOfDay: "25:00" })).toThrow(/HH:MM/);
    for (const everyMinutes of [1, 43_200]) {
      expect(validateSchedule({ type: "interval", everyMinutes })).toEqual({ type: "interval", everyMinutes });
    }
    for (const everyMinutes of [0, 43_201]) {
      expect(() => validateSchedule({ type: "interval", everyMinutes })).toThrow(/1 to 43200/);
    }
    expect(() => validateSchedule({ type: "cron" })).toThrow(/daily/);

    expect(formatScheduleSummary({ type: "daily", timeOfDay: "05:30" })).toBe("Every day at 5:30 AM");
    expect(formatScheduleSummary({ type: "daily", timeOfDay: "08:00", weekdays: [1, 2, 3, 4, 5] })).toBe(
      "Weekdays at 8:00 AM",
    );
    expect(formatScheduleSummary({ type: "daily", timeOfDay: "09:00", weekdays: [0, 6] })).toBe("Weekends at 9:00 AM");
    expect(formatScheduleSummary({ type: "interval", everyMinutes: 1 })).toBe("Every minute");
    expect(formatScheduleSummary({ type: "interval", everyMinutes: 60 })).toBe("Every hour");
    expect(formatScheduleSummary({ type: "interval", everyMinutes: 43_200 })).toBe("Every 30 days");
    expect(formatScheduleSummary({ type: "interval", everyMinutes: 120 })).toBe("Every 2 hours");
    expect(formatScheduleSummary({ type: "interval", everyMinutes: 15 })).toBe("Every 15 minutes");
  });
});

describe("scheduled tasks over HTTP", () => {
  test("creates, pauses, runs now, fires on tick, and cleans up on thread/agent deletion", async () => {
    const { app, client, claude } = startSchedulerApp();
    const agent = await client.createAgent({
      name: "Paper",
      harness: "claude",
      model: null,
      effort: null,
      fast: false,
      instructions: "Write the daily paper.",
    });

    const createEvents = await collect(
      client,
      (event) => event.type === "tasks.changed" && event.agentId === agent.id,
      () =>
        client.createScheduledTask(agent.id, {
          name: "Morning Paper",
          prompt: "Compile today's news for Lisbon.",
          schedule: { type: "daily", timeOfDay: "05:30" },
        }),
    );
    expect(createEvents).toContainEqual({ type: "tasks.changed", agentId: agent.id });

    const tasks = await client.listScheduledTasks(agent.id);
    expect(tasks).toHaveLength(1);
    const task = tasks[0]!;
    expect(task).toMatchObject({
      agentId: agent.id,
      name: "Morning Paper",
      enabled: true,
      fast: false,
      lastRunStatus: null,
    });
    expect(task.nextRunAt).toBeNumber();

    // Pause and resume.
    const paused = await client.updateScheduledTask(task.id, { enabled: false });
    expect(paused.enabled).toBe(false);
    expect(paused.nextRunAt).toBeNull();

    // Run now works even while paused and creates a schedule-sourced thread with a clean title.
    const run = await client.runScheduledTask(task.id);
    expect(run.thread).toMatchObject({
      agentId: agent.id,
      harness: "claude",
      source: "schedule",
      taskId: task.id,
      settledAt: null,
    });
    expect(run.thread).not.toBeNull();
    expect(run.thread!.title).toStartWith("Morning Paper · ");
    await app.scheduler.idle();

    const afterRun = (await client.listScheduledTasks(agent.id))[0]!;
    expect(afterRun.lastRunStatus).toBe("complete");
    expect(afterRun.lastRunThreadId).toBe(run.thread!.id);
    expect(afterRun.enabled).toBe(false);
    expect(claude.requests[0]!.input).toBe("Compile today's news for Lisbon.");

    // Deleting the run thread clears lastRunThreadId.
    await client.deleteThread(run.thread!.id);
    expect((await client.listScheduledTasks(agent.id))[0]!.lastRunThreadId).toBeNull();

    // Resume and fire a due tick.
    const resumed = await client.updateScheduledTask(task.id, { enabled: true });
    const dueTime = resumed.nextRunAt! + 1000;
    const started = await app.scheduler.tick(dueTime);
    expect(started).toHaveLength(1);
    await app.scheduler.idle();

    const afterTick = (await client.listScheduledTasks(agent.id))[0]!;
    expect(afterTick.lastRunStatus).toBe("complete");
    expect(afterTick.nextRunAt!).toBeGreaterThan(dueTime);

    // One-time task disables itself after firing.
    const onceAt = Date.now() + 120_000;
    const once = await client.createScheduledTask(agent.id, {
      name: "One-off check",
      prompt: "Check ferry times",
      schedule: { type: "once", runAt: onceAt },
    });
    await app.scheduler.tick(onceAt + 1000);
    await app.scheduler.idle();
    const afterOnce = (await client.listScheduledTasks(agent.id)).find((t) => t.id === once.id)!;
    expect(afterOnce.enabled).toBe(false);
    expect(afterOnce.nextRunAt).toBeNull();
    expect(afterOnce.lastRunStatus).toBe("complete");

    // Deleting the agent deletes its scheduled tasks.
    await client.deleteAgent(agent.id);
    expect(app.store.listScheduledTasks(agent.id)).toEqual([]);
  });

});

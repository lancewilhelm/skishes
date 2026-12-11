import {
  type CreateScheduledTaskRequest,
  type Message,
  type RunScheduledTaskResponse,
  type ScheduledTask,
  type ScheduledTaskRunStatus,
  type ThreadSummary,
  type UpdateScheduledTaskRequest,
} from "@skishes/protocol";
import { type Agent, AgentConfigError, type Agents } from "./agents.ts";
import type { EventBus } from "./bus.ts";
import { ChatError, isMarker, NO_SCHEDULED_REPORT, type ChatService } from "./chat.ts";
import { ensureSkishesBinShim, type RunTokenStore } from "./mcp/tokens.ts";
import { withLegacyScriptEnv } from "./legacy.ts";
import type { McpServer } from "./mcp/server.ts";
import { computeNextRunAt, formatRunThreadTitle, validateSchedule } from "./schedule.ts";
import { resolveScriptRunner, startConfinedScript, type ScriptRunner } from "./script-runner.ts";
import {
  DEFAULT_PERSON_ID,
  publicScheduledTask,
  publicThread,
  type ScheduledBatch,
  type Store,
  type StoredScheduledTask,
} from "./store.ts";

const TICK_MS = 15_000;
/** Missed recurring runs older than this grace window advance to the next future slot on startup. */
const MISSED_GRACE_MS = 5 * 60_000;
const MAX_TASK_NAME = 80;
const MAX_TASK_SCRIPT = 2_000;
const SCRIPT_TIMEOUT_MS = 60_000;
/** Bytes of a script's stdout that Skishes keeps and passes to the agent. */
const MAX_SCRIPT_OUTPUT = 32_000;
/** An error shows short output whole, or its first and last bytes. */
const ERROR_DETAIL = { whole: 1_600, head: 900, tail: 600 };
const SHUTTING_DOWN = "Skishes stopped before this run finished.";
/** Waits before the second, third, and fourth summary attempts for a saved batch. */
const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000];
const MAX_SUMMARY_ATTEMPTS = RETRY_DELAYS_MS.length + 1;

const gaveUp = (error: string | null) =>
  `${error ?? "The summary failed."} Skishes stopped trying after ${MAX_SUMMARY_ATTEMPTS} attempts. The script output is in the thread.`;

export interface SchedulerScriptOptions {
  handleScriptTool?: McpServer["handleMessage"];
  runTokens?: RunTokenStore | null;
  getServerUrl?: (() => string | null) | null;
  skishesHome?: string | null;
  scriptTimeoutMs?: number;
  /** Defaults to what this platform, bubblewrap, and SKISHES_ALLOW_UNSANDBOXED_SCRIPTS allow. */
  scriptRunner?: ScriptRunner;
}

/** A run starts at a scheduled time or from Run now, or it retries a batch that a run saved. */
type RunStart = { kind: "fresh"; occurrenceAt: number } | { kind: "retry"; batch: ScheduledBatch };

type ScriptOutcome =
  | { status: "complete"; stdout: string }
  | { status: "failed" | "interrupted"; error: string };

export class Scheduler {
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly activeRuns = new Set<string>();
  private readonly watchers = new Set<Promise<void>>();
  /** Ticks and Run now calls in progress. Shutdown waits for them before SQLite closes. */
  private readonly work = new Set<Promise<void>>();
  private readonly stopping = new AbortController();
  private readonly runTokens: RunTokenStore | null;
  private readonly getServerUrl: (() => string | null) | null;
  private readonly skishesHome: string | null;
  private readonly scriptTimeoutMs: number;
  private readonly scriptRunner: ScriptRunner;

  constructor(
    private readonly store: Store,
    private readonly agents: Agents,
    private readonly chat: ChatService,
    private readonly bus: EventBus,
    private readonly harnessOverride: string | null = null,
    private readonly scriptOptions: SchedulerScriptOptions = {},
  ) {
    this.runTokens = scriptOptions.runTokens ?? null;
    this.getServerUrl = scriptOptions.getServerUrl ?? null;
    this.skishesHome = scriptOptions.skishesHome ?? null;
    this.scriptTimeoutMs = scriptOptions.scriptTimeoutMs ?? SCRIPT_TIMEOUT_MS;
    this.scriptRunner = scriptOptions.scriptRunner ?? resolveScriptRunner();
  }

  start(pollMs = TICK_MS): void {
    this.reconcileOnStart();
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, pollMs);
  }

  /**
   * Starts no new runs, ends running scripts, and waits for ticks and Run now calls to record
   * their results. Summaries that already started keep running until the chat service stops
   * them, so call `idle()` after that to let their watchers record the final status.
   */
  async stop(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.stopping.abort();
    await Promise.all(this.work);
  }

  private async track<T>(work: Promise<T>): Promise<T> {
    const settled = work.then(
      () => {},
      () => {},
    );
    this.work.add(settled);
    try {
      return await work;
    } finally {
      this.work.delete(settled);
    }
  }

  /** Advances stale recurring schedules after downtime so waking a computer does not flood runs. */
  reconcileOnStart(now = Date.now()): void {
    for (const task of this.store.listAllScheduledTasks()) {
      if (!task.enabled) continue;
      if (task.schedule.type === "once") {
        if (task.nextRunAt !== null && task.nextRunAt < now - MISSED_GRACE_MS) {
          this.store.updateScheduledTask(task.id, { enabled: false, nextRunAt: null });
        }
        continue;
      }
      if (task.nextRunAt === null || task.nextRunAt < now - MISSED_GRACE_MS) {
        this.store.updateScheduledTask(task.id, {
          nextRunAt: computeNextRunAt(task.schedule, now),
        });
      }
    }
  }

  listTasks(agentId: string, personId = DEFAULT_PERSON_ID): ScheduledTask[] {
    this.requireAgent(agentId, personId);
    return this.store.listScheduledTasks(agentId, personId).map(publicScheduledTask);
  }

  /** Lists all scheduled tasks belonging to one person, optionally filtered to one agent. */
  listTasksForPerson(personId = DEFAULT_PERSON_ID, agentId?: string): ScheduledTask[] {
    if (agentId !== undefined) this.requireAgent(agentId, personId);
    return this.store.listScheduledTasks(agentId, personId).map(publicScheduledTask);
  }

  /** Validates createTask input without writing anything to disk. */
  validateCreateTask(
    agentId: string,
    input: CreateScheduledTaskRequest,
    now = Date.now(),
    personId = DEFAULT_PERSON_ID,
  ): void {
    this.prepareCreateTask(agentId, input, now, personId);
  }

  private prepareCreateTask(
    agentId: string,
    input: CreateScheduledTaskRequest,
    now: number,
    personId: string,
  ) {
    const agent = this.requireAgent(agentId, personId);
    const name = readTaskName(input.name);
    const prompt = readOptionalPrompt(input.prompt);
    const script = readOptionalScript(input.script);
    if (!prompt && !script) {
      throw new ChatError(400, "Provide a prompt, a workspace script, or both for this scheduled task.");
    }
    const schedule = validateSchedule(input.schedule);
    const enabled = input.enabled ?? true;
    const harness = input.harness ?? null;
    const model = input.model ?? null;
    const effort = input.effort ?? null;
    const fast = input.fast ?? false;

    if (harness !== null) this.chat.checkHarness(harness, null);

    const nextRunAt = enabled ? computeNextRunAt(schedule, now) : null;
    if (enabled && schedule.type === "once" && nextRunAt === null) {
      throw new ChatError(400, "Choose a date and time in the future for a one-time task.");
    }
    return { agent, name, prompt, script, schedule, enabled, harness, model, effort, fast, nextRunAt };
  }

  createTask(
    agentId: string,
    input: CreateScheduledTaskRequest,
    now = Date.now(),
    personId = DEFAULT_PERSON_ID,
  ): ScheduledTask {
    const prepared = this.prepareCreateTask(agentId, input, now, personId);
    const task = this.store.createScheduledTask({
      personId,
      agentId: prepared.agent.id,
      name: prepared.name,
      prompt: prepared.prompt,
      script: prepared.script,
      schedule: prepared.schedule,
      enabled: prepared.enabled,
      harness: prepared.harness,
      model: prepared.model,
      effort: prepared.effort,
      fast: prepared.fast,
      reporting: input.reporting,
      nextRunAt: prepared.nextRunAt,
    });
    this.bus.publish({ type: "tasks.changed", agentId: prepared.agent.id }, personId);
    return publicScheduledTask(task);
  }

  /** Validates updateTask input without writing anything to disk. */
  validateUpdateTask(
    id: string,
    input: UpdateScheduledTaskRequest,
    now = Date.now(),
    personId = DEFAULT_PERSON_ID,
  ): void {
    this.prepareUpdateTask(id, input, now, personId);
  }

  private prepareUpdateTask(
    id: string,
    input: UpdateScheduledTaskRequest,
    now: number,
    personId: string,
  ) {
    const current = this.store.getScheduledTask(id);
    if (!current || current.personId !== personId) throw new ChatError(404, "That scheduled task does not exist.");
    this.requireAgent(current.agentId, current.personId);

    const name = input.name !== undefined ? readTaskName(input.name) : current.name;
    const prompt = input.prompt !== undefined ? readOptionalPrompt(input.prompt) : current.prompt;
    const script = input.script !== undefined ? readOptionalScript(input.script) : current.script;
    if (!prompt && !script) {
      throw new ChatError(400, "Provide a prompt, a workspace script, or both for this scheduled task.");
    }
    const schedule = input.schedule !== undefined ? validateSchedule(input.schedule) : current.schedule;
    const enabled = input.enabled ?? current.enabled;
    const harness = input.harness === undefined ? current.harness : input.harness;
    const switchingHarness = harness !== current.harness;
    const model = input.model !== undefined ? input.model : switchingHarness ? null : current.model;
    const effort = input.effort !== undefined ? input.effort : switchingHarness ? null : current.effort;
    const fast = input.fast ?? (switchingHarness ? false : current.fast);

    if (harness !== null) this.chat.checkHarness(harness, null);

    let nextRunAt = current.nextRunAt;
    if (!enabled) {
      nextRunAt = null;
    } else if (!current.enabled || input.schedule !== undefined || current.nextRunAt === null) {
      nextRunAt = computeNextRunAt(schedule, now);
      if (schedule.type === "once" && nextRunAt === null) {
        throw new ChatError(400, "Choose a date and time in the future before enabling this one-time task.");
      }
    }
    return { current, name, prompt, script, schedule, enabled, harness, model, effort, fast, nextRunAt };
  }

  updateTask(
    id: string,
    input: UpdateScheduledTaskRequest,
    now = Date.now(),
    personId = DEFAULT_PERSON_ID,
  ): ScheduledTask {
    const prepared = this.prepareUpdateTask(id, input, now, personId);
    const updated = this.store.updateScheduledTask(id, {
      name: prepared.name,
      prompt: prepared.prompt,
      script: prepared.script,
      schedule: prepared.schedule,
      enabled: prepared.enabled,
      harness: prepared.harness,
      model: prepared.model,
      effort: prepared.effort,
      fast: prepared.fast,
      reporting: input.reporting,
      nextRunAt: prepared.nextRunAt,
    })!;
    this.bus.publish({ type: "tasks.changed", agentId: updated.agentId }, prepared.current.personId);
    return publicScheduledTask(updated);
  }

  deleteTask(id: string, personId = DEFAULT_PERSON_ID): void {
    const current = this.store.getScheduledTask(id);
    if (!current || current.personId !== personId) throw new ChatError(404, "That scheduled task does not exist.");
    this.store.deleteScheduledTask(id);
    this.bus.publish({ type: "tasks.changed", agentId: current.agentId }, current.personId);
  }

  deleteTasksForAgent(agentId: string, personId = DEFAULT_PERSON_ID): void {
    if (this.store.deleteScheduledTasksForAgent(agentId, personId) > 0) {
      this.bus.publish({ type: "tasks.changed", agentId }, personId);
    }
  }

  /** Runs a task immediately, even if paused, without disturbing its recurring schedule. */
  runNow(id: string, now = Date.now(), personId = DEFAULT_PERSON_ID): Promise<RunScheduledTaskResponse> {
    const task = this.store.getScheduledTask(id);
    if (!task || task.personId !== personId) throw new ChatError(404, "That scheduled task does not exist.");
    return this.track(this.executeTask(task, now, { kind: "fresh", occurrenceAt: now }));
  }

  /** Retries saved batches that are due, then starts due tasks. Exposed for tests. */
  tick(now = Date.now()): Promise<ScheduledTask[]> {
    return this.track(this.runDueTasks(now));
  }

  private async runDueTasks(now: number): Promise<ScheduledTask[]> {
    const runs: Array<() => { task: StoredScheduledTask; start: RunStart } | null> = [
      ...this.store.listDueScheduledBatches(now).map(({ id }) => () => this.claimRetry(id, now)),
      ...this.store.listDueScheduledTasks(now).map(({ id }) => () => this.claimOccurrence(id, now)),
    ];
    const started: ScheduledTask[] = [];
    for (const claim of runs) {
      if (this.stopping.signal.aborted) break;
      const claimed = claim();
      if (!claimed) continue;
      try {
        started.push((await this.executeTask(claimed.task, now, claimed.start)).task);
      } catch {
        // executeTask recorded the failure on the task.
      }
    }
    return started;
  }

  /**
   * Claims a task's due occurrence just before its work starts. An earlier task in the same
   * tick can take a minute, so read the current definition here instead of the listed one.
   */
  private claimOccurrence(id: string, now: number): { task: StoredScheduledTask; start: RunStart } | null {
    if (this.activeRuns.has(id)) return null;
    const current = this.store.getScheduledTask(id);
    if (!current?.enabled || current.nextRunAt === null || current.nextRunAt > now) return null;
    const once = current.schedule.type === "once";
    const task = this.store.claimScheduledOccurrence(id, current.nextRunAt, {
      enabled: !once,
      nextRunAt: once ? null : computeNextRunAt(current.schedule, now),
    });
    return task && { task, start: { kind: "fresh", occurrenceAt: current.nextRunAt } };
  }

  /** Picks up a saved batch whose next attempt is due, unless its task is busy or another tick took it. */
  private claimRetry(id: string, now: number): { task: StoredScheduledTask; start: RunStart } | null {
    const batch = this.store.getScheduledBatch(id);
    if (batch?.status !== "pending" || batch.nextAttemptAt === null || batch.nextAttemptAt > now) return null;
    if (this.activeRuns.has(batch.taskId)) return null;
    const task = this.store.getScheduledTask(batch.taskId);
    return task && { task, start: { kind: "retry", batch } };
  }

  /** Waits for all in-flight task completion watchers to record their final status. */
  async idle(): Promise<void> {
    await this.chat.idle();
    await Promise.allSettled([...this.watchers]);
  }

  private async executeTask(
    task: StoredScheduledTask,
    now: number,
    start: RunStart,
  ): Promise<RunScheduledTaskResponse> {
    if (this.stopping.signal.aborted) throw new ChatError(503, "Skishes is shutting down.");
    if (this.activeRuns.has(task.id)) {
      throw new ChatError(409, "This scheduled task is already running.");
    }
    const personId = task.personId;
    const record = (patch: Parameters<Store["updateScheduledTask"]>[1]) => {
      const updated = this.store.updateScheduledTask(task.id, patch);
      this.bus.publish({ type: "tasks.changed", agentId: task.agentId }, personId);
      return updated;
    };

    this.activeRuns.add(task.id);
    // From here on, every exit clears the active run, unless a watcher takes it over.
    let watched = false;
    try {
      // Each attempt counts before anything that can fail, so a batch cannot retry forever.
      const beginAttempt = (saved: ScheduledBatch) => {
        const delay = RETRY_DELAYS_MS[Math.min(saved.attempts, RETRY_DELAYS_MS.length - 1)]!;
        return this.store.updateScheduledBatch(
          saved.id,
          { attempts: saved.attempts + 1, nextAttemptAt: now + delay },
          now,
        )!;
      };
      let batch: ScheduledBatch | null = null;
      if (start.kind === "retry") {
        const threadId = start.batch.threadId;
        const draft = threadId ? this.store.getThread(threadId)?.reportDraft : false;
        const last = draft && threadId ? this.store.listMessages(threadId).at(-1) : undefined;
        if (threadId && last?.role === "assistant" && last.status === "complete") {
          this.finishRun(task, threadId, last, start.batch);
          return { task: publicScheduledTask(this.store.getScheduledTask(task.id)!), thread: null };
        }
        if (start.batch.attempts >= MAX_SUMMARY_ATTEMPTS) {
          // Skishes stopped during the last attempt, so this batch has no attempts left.
          if (threadId) {
            this.finishRun(task, threadId, null, start.batch);
            return { task: publicScheduledTask(this.store.getScheduledTask(task.id)!), thread: null };
          }
          this.store.updateScheduledBatch(start.batch.id, { status: "failed", nextAttemptAt: null }, now);
          const failed = record({ lastRunStatus: "failed", lastRunError: gaveUp(start.batch.lastError) })!;
          return { task: publicScheduledTask(failed), thread: null };
        }
        batch = beginAttempt(start.batch);
      }

      const agent = this.requireAgent(task.agentId, personId);
      const effectiveHarness = this.harnessOverride ?? task.harness ?? agent.harness;

      if (start.kind === "fresh" && task.script) {
        record({ lastRunAt: now, lastRunThreadId: null, lastRunStatus: "running", lastRunError: null });
        const outcome = await this.runWorkspaceScript(personId, agent.id, agent.workspace, task.id, task.script);
        if (outcome.status !== "complete") {
          const ended = record({ lastRunStatus: outcome.status, lastRunError: outcome.error })!;
          return { task: publicScheduledTask(ended), thread: null };
        }
        const scriptOutput = outcome.stdout.trim();

        // Script-only task OR script-gated task whose check script exited quietly with no output:
        // finish cleanly with zero AI calls and zero Inbox clutter.
        if (!task.prompt || !scriptOutput) {
          const completed = record({ lastRunStatus: "complete", lastRunError: null })!;
          return { task: publicScheduledTask(completed), thread: null };
        }
        // Save what the script found before asking for a summary. The script may already have
        // marked it as seen, so a failed summary must not lose it.
        const saved = this.store.createScheduledBatch({
          taskId: task.id,
          occurrenceAt: start.occurrenceAt,
          message: `[Scheduled check script output]\n${scriptOutput}\n\nTask instructions:\n${task.prompt}`,
          now,
        });
        if (this.stopping.signal.aborted) {
          const interrupted = record({ lastRunStatus: "interrupted", lastRunError: SHUTTING_DOWN })!;
          return { task: publicScheduledTask(interrupted), thread: null };
        }
        batch = beginAttempt(saved);
      }

      const savedThread = batch?.threadId ? this.store.getThread(batch.threadId) : null;
      const thread = savedThread ? publicThread(savedThread) : this.startThread(task, agent, effectiveHarness, now);
      if (batch) batch = this.store.updateScheduledBatch(batch.id, { threadId: thread.id }, now)!;

      const draft = savedThread?.reportDraft ?? task.reporting === "when-needed";
      const runningTask = record({
        lastRunAt: now,
        lastRunThreadId: draft ? null : thread.id,
        lastRunStatus: "running",
        lastRunError: null,
      })!;

      const message = batch?.message ?? task.prompt;
      const { assistantMessage } = this.chat.send(thread.id, message, [], { trigger: "schedule", personId });
      this.watchRun(task, assistantMessage.id, thread.id, batch);
      watched = true;
      return { task: publicScheduledTask(runningTask), thread: draft ? null : thread };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      record({ lastRunAt: now, lastRunStatus: "failed", lastRunError: message });
      throw error;
    } finally {
      if (!watched) this.activeRuns.delete(task.id);
    }
  }

  /** Opens the Inbox thread for a run, on the task's harness and model. */
  private startThread(task: StoredScheduledTask, agent: Agent, harness: string, now: number): ThreadSummary {
    const sameHarness = task.harness === null || task.harness === agent.harness;
    return this.chat.createThread(
      agent.id,
      {
        title: formatRunThreadTitle(task.name, now),
        harness,
        model: task.model !== null ? task.model : sameHarness ? agent.model : null,
        effort: task.effort !== null ? task.effort : sameHarness ? agent.effort : null,
        fast: task.fast,
        source: "schedule",
        taskId: task.id,
        reportDraft: task.reporting === "when-needed",
      },
      task.personId,
    );
  }

  /**
   * Records the summary's final status when its turn ends, then frees the task for its next run.
   * For a saved batch, a summary that reached the Inbox completes the batch, and a failed one
   * leaves it for the next attempt until no attempts are left.
   */
  private watchRun(
    task: StoredScheduledTask,
    assistantMessageId: string,
    threadId: string,
    batch: ScheduledBatch | null,
  ): void {
    const watch = this.chat
      .waitForThread(threadId)
      .then(() => this.finishRun(task, threadId, this.store.getMessage(assistantMessageId), batch))
      .finally(() => {
        this.activeRuns.delete(task.id);
        this.watchers.delete(watch);
      });
    this.watchers.add(watch);
  }

  private finishRun(
    task: StoredScheduledTask,
    threadId: string,
    final: Message | null,
    batch: ScheduledBatch | null,
  ): void {
    const thread = this.store.getThread(threadId);
    const status: ScheduledTaskRunStatus =
      final?.status === "complete" ? "complete" : final?.status === "interrupted" ? "interrupted" : "failed";
    const interruptedByPerson = status === "interrupted" && !thread?.reportDraft && !this.stopping.signal.aborted;
    const quiet = thread?.reportDraft && status === "complete" && final !== undefined && final !== null && isMarker(final.text.trim(), NO_SCHEDULED_REPORT);
    const delivered = status === "complete" || interruptedByPerson;
    const hasRetry = batch !== null && !delivered && batch.attempts < MAX_SUMMARY_ATTEMPTS;
    const publish = thread?.reportDraft && !quiet && !hasRetry;
    let error = status === "complete" ? null : (final?.error ?? batch?.lastError ?? null);
    if (batch && !delivered) {
      error = hasRetry
        ? `${error ?? "The summary failed."} Skishes saved the script output and will try the summary again.`
        : gaveUp(error);
    }

    // Keep the report decision, retry state, and task link in sync across a restart.
    const { published, updatedTask } = this.store.db.transaction(() => {
      if (batch) {
        this.store.updateScheduledBatch(batch.id, {
          status: delivered ? "delivered" : hasRetry ? "pending" : "failed",
          ...(hasRetry ? {} : { nextAttemptAt: null }),
          lastError: delivered ? null : (final?.error ?? batch.lastError),
        });
      }
      const published = publish ? this.store.publishReport(threadId) : null;
      const updatedTask = this.store.updateScheduledTask(task.id, {
        lastRunStatus: status,
        lastRunError: error,
        lastRunThreadId: published || (thread && !thread.reportDraft) ? threadId : null,
      });
      return { published, updatedTask };
    })();
    if (published) {
      this.bus.publish({ type: "thread.upserted", thread: publicThread(published) }, task.personId);
      if (final) this.bus.publish({ type: "message.completed", message: final }, task.personId);
    }
    if (updatedTask) this.bus.publish({ type: "tasks.changed", agentId: task.agentId }, task.personId);

    // A run that the person can see, and that reported or failed for good, posts a card to the feed.
    const visible = published !== null || (thread !== null && !thread.reportDraft);
    const reported = status === "complete" && !quiet;
    const failed = status !== "complete" && !interruptedByPerson && !hasRetry;
    if (!visible || (!reported && !failed)) return;
    try {
      this.chat.postCard(
        task.agentId,
        task.personId,
        { kind: "report", threadId, taskId: task.id, outcome: reported ? "reported" : "failed" },
        reported ? final!.text : (error ?? "The run stopped before it finished."),
      );
    } catch (cardError) {
      console.error(`Skishes could not post the report card for task ${task.id}:`, cardError);
    }
  }

  private async runWorkspaceScript(
    personId: string,
    agentId: string,
    workspace: string,
    taskId: string,
    script: string,
  ): Promise<ScriptOutcome> {
    const runner = this.scriptRunner;
    if (runner.kind === "refused") return { status: "failed", error: runner.reason };
    let tokenHandle: { token: string; end: () => void } | null = null;
    let confined: Awaited<ReturnType<typeof startConfinedScript>> | undefined;
    try {
      const serverUrl = this.getServerUrl?.() ?? null;
      tokenHandle = this.runTokens && serverUrl ? this.runTokens.beginScriptRun({ personId, agentId, taskId }) : null;
      if (runner.kind !== "unsandboxed") {
        const handleMessage = this.scriptOptions.handleScriptTool;
        if (!this.skishesHome || !tokenHandle || !handleMessage) {
          throw new Error("The script sandbox is unavailable.");
        }
        confined = await startConfinedScript(runner, {
          workspace, skishesHome: this.skishesHome, personId, agentId, script,
          token: tokenHandle.token, handleMessage,
        });
      }
      const binDir = !confined && this.skishesHome ? ensureSkishesBinShim(this.skishesHome) : null;
      const executablePath = process.env.PATH || "/usr/bin:/bin";
      const proc = Bun.spawn(confined?.command ?? ["/bin/sh", "-c", script], {
        cwd: workspace,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        // The script leads a new process group, so one signal reaches every process it starts.
        detached: true,
        env: confined?.env ?? withLegacyScriptEnv({
          HOME: workspace,
          PATH: binDir ? `${binDir}:${executablePath}` : executablePath,
          ...(serverUrl ? { SKISHES_URL: serverUrl } : {}),
          ...(tokenHandle ? { SKISHES_RUN_TOKEN: tokenHandle.token } : {}),
        }),
      });
      const stdout = capture(proc.stdout, MAX_SCRIPT_OUTPUT);
      const stderr = capture(proc.stderr, ERROR_DETAIL.whole);

      let ended: "timeout" | "shutdown" | null = null;
      const end = (reason: "timeout" | "shutdown") => {
        ended ??= reason;
        tokenHandle?.end();
        killProcessGroup(proc.pid);
        // A process outside the group can still hold a pipe open, so stop reading too.
        stdout.cancel();
        stderr.cancel();
      };
      const timer = setTimeout(() => end("timeout"), this.scriptTimeoutMs);
      const onStop = () => end("shutdown");
      this.stopping.signal.addEventListener("abort", onStop);
      if (this.stopping.signal.aborted) onStop();
      let exitCode: number;
      let out: Captured;
      let err: Captured;
      try {
        exitCode = await proc.exited;
        // The run ends with its command. Stop anything it left running in the background.
        killProcessGroup(proc.pid);
        [out, err] = await Promise.all([stdout.done, stderr.done]);
      } finally {
        clearTimeout(timer);
        this.stopping.signal.removeEventListener("abort", onStop);
      }

      if (ended === "shutdown") return { status: "interrupted", error: SHUTTING_DOWN };
      if (ended === "timeout") {
        return {
          status: "failed",
          error: `Script timed out after ${Math.round(this.scriptTimeoutMs / 1000)} seconds.`,
        };
      }
      if (exitCode !== 0) {
        const detail = errorDetail(err) || errorDetail(out);
        return {
          status: "failed",
          error: detail ? `Script exited with code ${exitCode}: ${detail}` : `Script exited with code ${exitCode}.`,
        };
      }
      return { status: "complete", stdout: out.bytes > MAX_SCRIPT_OUTPUT ? `${out.head}\n… [truncated]` : out.head };
    } catch (error) {
      return {
        status: "failed",
        error: `Could not run script: ${error instanceof Error ? error.message : String(error)}`,
      };
    } finally {
      tokenHandle?.end();
      await confined?.close();
    }
  }

  private requireAgent(agentId: string, personId = DEFAULT_PERSON_ID) {
    try {
      const agent = this.agents.get(agentId, personId);
      if (!agent) throw new ChatError(404, `There is no agent named "${agentId}".`);
      return agent;
    } catch (error) {
      if (error instanceof AgentConfigError) throw new ChatError(409, error.message);
      throw error;
    }
  }
}

interface Captured {
  /** The first bytes of the stream, up to the limit given to `capture`. */
  head: string;
  /** The last bytes of the stream. */
  tail: string;
  bytes: number;
}

/**
 * Reads a script's output to its end, keeping only its first `limit` bytes and its last few
 * bytes, so that a loud script cannot fill the host's memory.
 */
function capture(stream: ReadableStream<Uint8Array>, limit: number) {
  const reader = stream.getReader();
  const done = (async (): Promise<Captured> => {
    const head = new Uint8Array(limit);
    let headBytes = 0;
    let tail = new Uint8Array(0);
    let bytes = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.length;
      const take = Math.min(value.length, limit - headBytes);
      head.set(value.subarray(0, take), headBytes);
      headBytes += take;
      const last = value.subarray(Math.max(0, value.length - ERROR_DETAIL.tail));
      const joined = new Uint8Array(tail.length + last.length);
      joined.set(tail);
      joined.set(last, tail.length);
      tail = joined.slice(-ERROR_DETAIL.tail);
    }
    const decoder = new TextDecoder();
    return { head: decoder.decode(head.subarray(0, headBytes)), tail: decoder.decode(tail), bytes };
  })();
  return { done, cancel: () => void reader.cancel().catch(() => {}) };
}

function errorDetail(output: Captured): string {
  const text =
    output.bytes <= ERROR_DETAIL.whole ? output.head : `${output.head.slice(0, ERROR_DETAIL.head)}\n…\n${output.tail}`;
  return text.trim();
}

/** Kills a script's process group. The group may already be gone. */
function killProcessGroup(pid: number): void {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {}
}

function readTaskName(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw new ChatError(400, "Give the scheduled task a name.");
  if (trimmed.length > MAX_TASK_NAME) {
    throw new ChatError(400, `Keep the task name under ${MAX_TASK_NAME} characters.`);
  }
  return trimmed;
}

function readOptionalPrompt(value: string | undefined): string {
  return (value ?? "").trim();
}

function readOptionalScript(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > MAX_TASK_SCRIPT) {
    throw new ChatError(400, `Keep the script command under ${MAX_TASK_SCRIPT} characters.`);
  }
  return trimmed;
}

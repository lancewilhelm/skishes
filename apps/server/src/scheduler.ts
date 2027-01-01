import {
  type CreateScheduledTaskRequest,
  type Message,
  type RunScheduledTaskResponse,
  type ScheduledTask,
  type ScheduledRun,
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
import { RunScopes } from "./run-scope.ts";
import {
  DEFAULT_PERSON_ID,
  publicScheduledTask,
  publicThread,
  type ScheduledBatch,
  type Store,
  type StoredPendingRequest,
  type StoredScheduledTask,
  type StoredThread,
} from "./store.ts";

const TICK_MS = 15_000;
/** Missed recurring runs older than this grace window advance to the next future slot on startup. */
const MISSED_GRACE_MS = 5 * 60_000;
/** A one-time task has no later slot, so a run missed by up to this long still runs after startup. */
const ONCE_MISSED_GRACE_MS = 24 * 60 * 60_000;
const MAX_TASK_NAME = 80;
const MAX_TASK_SCRIPT = 2_000;
const SCRIPT_TIMEOUT_MS = 300_000;
const LOCKED_SCRIPT = "A private Skish cannot run a workspace script, because its encrypted vault has no runnable workspace. Give the task a prompt instead.";

/** Bytes of a script's stdout that Skishes keeps and passes to the agent. */
const MAX_SCRIPT_OUTPUT = 128_000;
/** An error shows short output whole, or its first and last bytes. */
const ERROR_DETAIL = { whole: 1_600, head: 900, tail: 600 };
const SHUTTING_DOWN = "Skishes stopped before this run finished.";
/** Waits before the second, third, and fourth summary attempts for a saved batch. */
const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000];
const MAX_SUMMARY_ATTEMPTS = RETRY_DELAYS_MS.length + 1;
/** The wait before the attempt after `attempts` earlier ones. */
const retryDelay = (attempts: number) => RETRY_DELAYS_MS[Math.min(attempts, RETRY_DELAYS_MS.length - 1)]!;

/**
 * The complete answer to the latest attempt of a saved batch, if one exists. Each attempt sends
 * the batch's message again, so the answer is the first assistant message after its last copy.
 * In a visible thread the person may have replied after a failed attempt, so the last message
 * in the thread is not necessarily the summary.
 */
function savedAnswer(messages: readonly Message[], prompt: string): Message | undefined {
  const sent = messages.findLastIndex((message) => message.role === "user" && message.text === prompt.trim());
  const answer = sent < 0 ? undefined : messages.slice(sent + 1).find((message) => message.role === "assistant");
  return answer?.status === "complete" ? answer : undefined;
}

const gaveUp = (error: string | null) =>
  `${error ?? "The summary failed."} Skishes stopped trying after ${MAX_SUMMARY_ATTEMPTS} attempts. The script output is in the thread.`;

interface SchedulerScriptOptions {
  handleScriptTool?: McpServer["handleMessage"];
  runTokens?: RunTokenStore | null;
  getServerUrl?: (() => string | null) | null;
  skishesHome?: string | null;
  scriptTimeoutMs?: number;
  /** Defaults to what this platform, bubblewrap, and SKISHES_ALLOW_UNSANDBOXED_SCRIPTS allow. */
  scriptRunner?: ScriptRunner;
  /** True while this host is a restored copy that the owner has not activated. Run now refuses then. */
  held?: () => boolean;
  /** Marks and sweeps each script's processes. A temporary folder for the process by default. */
  runScopes?: RunScopes;
}

/** A run starts at a scheduled time or from Run now, or it retries a batch that a run saved. */
type RunStart = { kind: "fresh"; occurrenceAt: number; runId?: number } | { kind: "retry"; batch: ScheduledBatch };

function countMissed(schedule: ScheduledTask["schedule"], first: number, now: number): number {
  if (schedule.type === "once") return 1;
  if (schedule.type === "interval") return 1 + Math.floor((now - first) / (schedule.everyMinutes * 60_000));
  let count = 0;
  for (let at: number | null = first; at !== null && at <= now; at = computeNextRunAt(schedule, at)) count++;
  return count;
}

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

  /**
   * Advances stale recurring schedules after downtime so waking a computer does not flood runs.
   * A one-time task stays due for 24 hours, so the next tick runs it, and is turned off after that.
   */
  reconcileOnStart(now = Date.now()): void {
    for (const task of this.store.listAllScheduledTasks()) {
      if (!task.enabled) continue;
      const at = task.nextRunAt;
      if (at === null) {
        this.store.updateScheduledTask(task.id, { nextRunAt: computeNextRunAt(task.schedule, now) });
        continue;
      }
      const once = task.schedule.type === "once";
      if (at >= now - (once ? ONCE_MISSED_GRACE_MS : MISSED_GRACE_MS)) continue;
      const notice = this.store.db.transaction(() => {
        const claimed = this.store.claimScheduledOccurrence(task.id, at, {
          enabled: !once, nextRunAt: computeNextRunAt(task.schedule, now),
        });
        if (!claimed) return null;
        this.store.startScheduledRun(task.id, at, "schedule", countMissed(task.schedule, at, now));
        // Each missed reminder is distinct, even if an earlier manual attempt failed.
        return once && claimed.notifyFailures;
      })();
      if (notice) this.postNotice(task, "missed");
    }
  }

  history(id: string, personId: string): ScheduledRun[] {
    const task = this.store.getScheduledTask(id);
    if (!task || task.personId !== personId) throw new ChatError(404, "That scheduled task does not exist.");
    return this.store.scheduledRuns(id);
  }

  private postNotice(task: StoredScheduledTask, outcome: "failed" | "missed" | "recovered"): void {
    const text = outcome === "missed" ? "missed its scheduled time and did not run."
      : outcome === "recovered" ? "is working again." : "failed. Check Scheduled tasks for details.";
    try {
      this.chat.postCard(task.agentId, task.personId, { kind: "task-notice", taskId: task.id, outcome }, `${task.name} ${text}`);
    } catch (error) {
      this.store.asAgent(task.personId, task.agentId, () => console.error(`Could not post a task notice for ${task.id}:`, error));
    }
  }

  listTasks(agentId: string, personId = DEFAULT_PERSON_ID): ScheduledTask[] {
    return this.listTasksForPerson(personId, agentId);
  }

  /** Lists all scheduled tasks belonging to one person, optionally filtered to one agent. */
  listTasksForPerson(personId = DEFAULT_PERSON_ID, agentId?: string): ScheduledTask[] {
    if (agentId !== undefined) this.requireAgent(agentId, personId);
    return this.store.listScheduledTasks(agentId, personId).map(publicScheduledTask);
  }

  /** Validates createTask input without writing anything to disk, and returns the task's fields. */
  validateCreateTask(
    agentId: string,
    input: CreateScheduledTaskRequest,
    now = Date.now(),
    personId = DEFAULT_PERSON_ID,
  ) {
    const agent = this.requireAgent(agentId, personId);
    const name = readTaskName(input.name);
    const prompt = readOptionalPrompt(input.prompt);
    const script = readOptionalScript(input.script);
    if (script && agent.locked) throw new ChatError(400, LOCKED_SCRIPT);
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
    const { agent, ...fields } = this.validateCreateTask(agentId, input, now, personId);
    const task = this.store.createScheduledTask({ personId, agentId: agent.id, ...fields, reporting: input.reporting, notifyFailures: input.notifyFailures });
    this.bus.publish({ type: "tasks.changed", agentId: agent.id }, personId);
    return publicScheduledTask(task);
  }

  /** Validates updateTask input without writing anything to disk, and returns the task's new fields. */
  validateUpdateTask(
    id: string,
    input: UpdateScheduledTaskRequest,
    now = Date.now(),
    personId = DEFAULT_PERSON_ID,
  ) {
    const current = this.store.getScheduledTask(id);
    if (!current || current.personId !== personId) throw new ChatError(404, "That scheduled task does not exist.");
    const owner = this.requireAgent(current.agentId, current.personId);

    const name = input.name !== undefined ? readTaskName(input.name) : current.name;
    const prompt = input.prompt !== undefined ? readOptionalPrompt(input.prompt) : current.prompt;
    const script = input.script !== undefined ? readOptionalScript(input.script) : current.script;
    if (script && owner.locked) throw new ChatError(400, LOCKED_SCRIPT);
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
    const { current, ...fields } = this.validateUpdateTask(id, input, now, personId);
    const updated = this.store.updateScheduledTask(id, { ...fields, reporting: input.reporting, notifyFailures: input.notifyFailures })!;
    this.bus.publish({ type: "tasks.changed", agentId: updated.agentId }, current.personId);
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
    if (this.scriptOptions.held?.()) {
      throw new ChatError(409, "This host is a restored copy that is not active yet, so it runs no scheduled tasks. The host owner can activate it.");
    }
    return this.track(this.executeTask(task, now, { kind: "fresh", occurrenceAt: now }));
  }

  /** Retries saved batches that are due, then starts due tasks. Exposed for tests. */
  tick(now = Date.now()): Promise<ScheduledTask[]> {
    return this.track(this.runDueTasks(now));
  }

  private async runDueTasks(now: number): Promise<ScheduledTask[]> {
    this.chat.startDueCheckIns(now);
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
    const occurrenceAt = current.nextRunAt;
    return this.store.db.transaction(() => {
      const task = this.store.claimScheduledOccurrence(id, occurrenceAt, {
        enabled: !once, nextRunAt: once ? null : computeNextRunAt(current.schedule, now),
      });
      if (!task) return null;
      const runId = this.store.startScheduledRun(id, occurrenceAt, "schedule");
      return { task, start: { kind: "fresh" as const, occurrenceAt, runId } };
    })();
  }

  /**
   * Picks up a saved batch whose next attempt is due, unless its task is busy or another tick
   * took it. The claim moves the next attempt forward in one compare-and-set, the same way that
   * `beginAttempt` will, so a claimer that read the batch before this one cannot start it too.
   */
  private claimRetry(id: string, now: number): { task: StoredScheduledTask; start: RunStart } | null {
    const seen = this.store.getScheduledBatch(id);
    if (seen?.status !== "pending" || seen.nextAttemptAt === null || seen.nextAttemptAt > now) return null;
    if (this.activeRuns.has(seen.taskId)) return null;
    const task = this.store.getScheduledTask(seen.taskId);
    if (!task) return null;
    const batch = this.store.claimScheduledBatch(seen, now + retryDelay(seen.attempts), now);
    return batch && { task, start: { kind: "retry", batch } };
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
    const runId = start.kind === "retry" ? this.store.resumeScheduledRun(start.batch)
      : start.runId ?? this.store.startScheduledRun(task.id, now, "manual");
    // A script and its summary both record a running status, but start only one run.
    let started = false;
    const record = (patch: Parameters<Store["updateScheduledTask"]>[1]) => {
      const updated = this.store.updateScheduledTask(task.id, patch);
      const runStarted = !started && patch.lastRunStatus === "running";
      if (runStarted) started = true;
      this.bus.publish({ type: "tasks.changed", agentId: task.agentId, ...(runStarted ? { runStarted } : {}) }, personId);
      return updated;
    };
    const noThread = (stored: StoredScheduledTask) => ({ task: publicScheduledTask(stored), thread: null });

    const finishWithoutThread = (
      status: ScheduledTaskRunStatus,
      error: string | null,
      outcome: ScheduledRun["status"],
    ) => {
      const { notice, updated } = this.store.db.transaction(() => {
        const notice = this.store.finishScheduledRun(task.id, runId, outcome, null, error);
        const updated = record({ lastRunAt: now, lastRunThreadId: null, lastRunStatus: status, lastRunError: error });
        return { notice, updated };
      })();
      if (notice) this.postNotice(task, notice);
      return noThread(updated ?? task);
    };
    let batch: ScheduledBatch | null = null;
    this.activeRuns.add(task.id);
    // From here on, every exit clears the active run, unless a watcher takes it over.
    let watched = false;
    try {
      // Each attempt counts before anything that can fail, so a batch cannot retry forever.
      const beginAttempt = (saved: ScheduledBatch) => this.store.db.transaction(() => {
        const attempted = this.store.updateScheduledBatch(
          saved.id,
          { attempts: saved.attempts + 1, nextAttemptAt: now + retryDelay(saved.attempts) },
          now,
        )!;
        this.store.trackSummary(runId, attempted);
        return attempted;
      })();
      if (start.kind === "retry") {
        const threadId = start.batch.threadId;
        // Skishes may have stopped after the summary was saved but before the batch was marked
        // delivered. Record that answer instead of asking for a second one.
        const answered = threadId ? savedAnswer(this.store.listMessages(threadId), start.batch.message) : undefined;
        if (threadId && answered) {
          this.finishRun(task, runId, threadId, answered, start.batch);
          return noThread(this.store.getScheduledTask(task.id)!);
        }
        if (start.batch.attempts >= MAX_SUMMARY_ATTEMPTS) {
          // Skishes stopped during the last attempt, so this batch has no attempts left.
          if (threadId) {
            this.finishRun(task, runId, threadId, null, start.batch);
            return noThread(this.store.getScheduledTask(task.id)!);
          }
          this.store.updateScheduledBatch(start.batch.id, { status: "failed", nextAttemptAt: null }, now);
          return finishWithoutThread("failed", gaveUp(start.batch.lastError), "failed");
        }
        batch = beginAttempt(start.batch);
      }

      const agent = this.requireAgent(task.agentId, personId);

      if (start.kind === "fresh" && task.script) {
        record({ lastRunAt: now, lastRunThreadId: null, lastRunStatus: "running", lastRunError: null });
        const outcome = await this.runWorkspaceScript(personId, agent, task.id, task.script);
        if (outcome.status !== "complete") {
          return finishWithoutThread(outcome.status, outcome.error, outcome.status);
        }
        const scriptOutput = outcome.stdout.trim();

        // Script-only task OR script-gated task whose check script exited quietly with no output:
        // finish cleanly with zero AI calls and zero Inbox clutter.
        if (!task.prompt || !scriptOutput) {
          return finishWithoutThread("complete", null, task.prompt ? "quiet" : "complete");
        }
        // Save what the script found before asking for a summary. The script may already have
        // marked it as seen, so a failed summary must not lose it.
        const saved = this.store.db.transaction(() => {
          const pending = this.store.createScheduledBatch({
            taskId: task.id,
            occurrenceAt: start.occurrenceAt,
            message: `[Scheduled check script output]\n${scriptOutput}\n\nTask instructions:\n${task.prompt}`,
            now,
          });
          this.store.trackSummary(runId, pending);
          return pending;
        })();
        if (this.stopping.signal.aborted) {
          return finishWithoutThread("interrupted", SHUTTING_DOWN, "retrying");
        }
        batch = beginAttempt(saved);
      }

      const savedThread = batch?.threadId ? this.store.getThread(batch.threadId) : null;
      const thread = savedThread ? publicThread(savedThread) : this.startThread(task, agent, now);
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
      this.watchRun(task, runId, assistantMessage.id, thread.id, batch);
      watched = true;
      return { task: publicScheduledTask(runningTask), thread: draft ? null : thread };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const retry = batch && batch.attempts < MAX_SUMMARY_ATTEMPTS;
      if (batch) this.store.updateScheduledBatch(batch.id, {
        lastError: message, ...(retry ? {} : { status: "failed", nextAttemptAt: null }),
      });
      finishWithoutThread("failed", message, retry ? "retrying" : "failed");
      throw error;
    } finally {
      if (!watched) this.activeRuns.delete(task.id);
    }
  }

  /** Opens the Inbox thread for a run, on the task's harness and model. */
  private startThread(task: StoredScheduledTask, agent: Agent, now: number): ThreadSummary {
    const sameHarness = task.harness === null || task.harness === agent.harness;
    return this.chat.createThread(
      agent.id,
      {
        title: formatRunThreadTitle(task.name, now),
        harness: this.harnessOverride ?? task.harness ?? agent.harness,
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
    runId: number,
    assistantMessageId: string,
    threadId: string,
    batch: ScheduledBatch | null,
  ): void {
    const watch = this.chat
      .waitForThread(threadId)
      .then(() => this.finishRun(task, runId, threadId, this.store.getMessage(assistantMessageId), batch))
      .finally(() => {
        this.activeRuns.delete(task.id);
        this.watchers.delete(watch);
      });
    this.watchers.add(watch);
  }

  private finishRun(
    task: StoredScheduledTask,
    runId: number,
    threadId: string,
    answer: Message | null,
    batch: ScheduledBatch | null,
  ): void {
    const thread = this.store.getThread(threadId);
    const status: ScheduledTaskRunStatus =
      answer?.status === "complete" ? "complete" : answer?.status === "interrupted" ? "interrupted" : "failed";
    // A run in which an approval was refused, cancelled, or expired is never quiet, and its report
    // says what did not happen, so that an incomplete run never reads as an all-clear.
    const approvals = answer && status === "complete" ? this.approvalsFor(threadId, answer.id) : [];
    const notDone = approvals.filter((request) => request.status === "rejected" || request.status === "cancelled" || request.status === "expired");
    const done = approvals.filter((request) => request.status === "approved");
    const final = answer ? this.reportApprovals(thread, answer, notDone, done) : answer;
    const interruptedByPerson = status === "interrupted" && !thread?.reportDraft && !this.stopping.signal.aborted;
    const quiet = thread?.reportDraft && status === "complete" && notDone.length === 0 && final !== undefined && final !== null && isMarker(final.text.trim(), NO_SCHEDULED_REPORT);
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
    const { published, updatedTask, notice } = this.store.db.transaction(() => {
      if (batch) {
        this.store.updateScheduledBatch(batch.id, {
          status: delivered ? "delivered" : hasRetry ? "pending" : "failed",
          ...(hasRetry ? {} : { nextAttemptAt: null }),
          lastError: delivered ? null : (final?.error ?? batch.lastError),
        });
      }
      const published = publish ? this.store.publishReport(threadId) : null;
      const visibleThread = published || (thread && !thread.reportDraft) ? threadId : null;
      const notice = this.store.finishScheduledRun(task.id, runId,
        hasRetry ? "retrying" : status === "complete" ? (quiet ? "quiet" : "reported") : status, visibleThread, error);
      const updatedTask = this.store.updateScheduledTask(task.id, {
        lastRunStatus: status,
        lastRunError: error,
        lastRunThreadId: visibleThread,
      });
      return { published, updatedTask, notice };
    })();
    if (published) {
      this.bus.publish({ type: "thread.upserted", thread: publicThread(published) }, task.personId);
      if (final) this.bus.publish({ type: "message.completed", message: final, ...(status !== "complete" ? { notify: false } : {}) }, task.personId);
    }
    if (updatedTask) this.bus.publish({ type: "tasks.changed", agentId: task.agentId }, task.personId);

    // A run that the person can see, and that reported or failed for good, posts a card to the feed.
    const visible = published !== null || (thread !== null && !thread.reportDraft);
    const reported = status === "complete" && !quiet;
    if (notice === "recovered" && !reported) this.postNotice(task, notice);
    const failed = notice === "failed";
    if (!visible || (!reported && !failed)) return;
    const reportText = reported ? final!.text : (error ?? "The run stopped before it finished.");
    try {
      this.chat.postCard(
        task.agentId,
        task.personId,
        { kind: "report", threadId, taskId: task.id, outcome: reported ? "reported" : "failed" },
        notice === "recovered" ? `${task.name} is working again.\n\n${reportText}` : reportText,
      );
    } catch (cardError) {
      this.store.asAgent(task.personId, task.agentId, () => console.error(`Skishes could not post the report card for task ${task.id}:`, cardError));
    }
  }

  /** The approvals that a run's answer raised. */
  private approvalsFor(threadId: string, messageId: string): StoredPendingRequest[] {
    return this.store.listPendingRequestsForThread(threadId).filter((request) => request.kind === "approval" && request.messageId === messageId);
  }

  /**
   * Adds what did not happen to a run's answer, in place of a quiet result or after the report.
   * An approval card already showed the run to the person, so a quiet answer after an approved
   * change says what was done instead of leaving an empty report.
   */
  private reportApprovals(thread: StoredThread | null, answer: Message, notDone: StoredPendingRequest[], done: StoredPendingRequest[]): Message {
    const text = answer.text.trim();
    const quiet = !text || isMarker(text, NO_SCHEDULED_REPORT);
    if (notDone.length === 0 && (done.length === 0 || !quiet)) return answer;
    const outcome = (request: StoredPendingRequest) => request.status === "expired" ? "nobody answered in time"
      : request.status === "rejected" ? "you rejected it" : "it was cancelled";
    const doneNote = done.length ? ["Done in this run:", ...done.map((request) => `- ${request.title}: you approved it.`)].join("\n") : null;
    const notDoneNote = notDone.length ? ["Not done in this run:", ...notDone.map((request) => `- ${request.title}: ${outcome(request)}.`)].join("\n") : null;
    const note = (quiet ? [doneNote, notDoneNote] : [notDoneNote]).filter((part) => part !== null).join("\n\n");
    const updated = this.store.updateMessage(answer.id, { text: quiet ? note : `${answer.text.trimEnd()}\n\n${note}` }) ?? answer;
    // A visible thread already showed the answer, so show the new text too, without a second notification.
    if (thread && !thread.reportDraft) this.bus.publish({ type: "message.completed", message: updated, notify: false }, thread.personId);
    return updated;
  }

  private async runWorkspaceScript(
    personId: string,
    agent: Pick<Agent, "id" | "workspace" | "access">,
    taskId: string,
    script: string,
  ): Promise<ScriptOutcome> {
    const { id: agentId, workspace } = agent;
    const runner = this.scriptRunner;
    if (runner.kind === "refused") return { status: "failed", error: runner.reason };
    let tokenHandle: { token: string; end: () => void } | null = null;
    let confined: Awaited<ReturnType<typeof startConfinedScript>> | undefined;
    const { runTokens, getServerUrl, skishesHome, handleScriptTool: handleMessage } = this.scriptOptions;
    const scope = (this.scriptOptions.runScopes ?? RunScopes.forProcess()).start();
    try {
      const serverUrl = getServerUrl?.() ?? null;
      tokenHandle = runTokens && serverUrl ? runTokens.beginScriptRun({ personId, agentId, taskId }) : null;
      if (runner.kind !== "unsandboxed") {
        if (!skishesHome || !tokenHandle || !handleMessage) {
          throw new Error("The script sandbox is unavailable.");
        }
        confined = await startConfinedScript(runner, {
          workspace, skishesHome, personId, agentId, script,
          readOnlyFolders: agent.access.readOnlyFolders ?? [],
          token: tokenHandle.token, handleMessage,
          ...(runner.kind === "mac-sandbox" ? { marks: scope.seatbelt() } : {}),
        });
      }
      const binDir = !confined && skishesHome ? ensureSkishesBinShim(skishesHome) : null;
      const executablePath = process.env.PATH || "/usr/bin:/bin";
      const proc = Bun.spawn(confined?.command ?? ["/bin/sh", "-c", script], {
        cwd: workspace,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        // The script leads a new process group, so one signal reaches every process it starts.
        detached: true,
        env: {
          ...scope.env,
          ...(confined?.env ?? withLegacyScriptEnv({
            HOME: workspace,
            PATH: binDir ? `${binDir}:${executablePath}` : executablePath,
            ...(serverUrl ? { SKISHES_URL: serverUrl } : {}),
            ...(tokenHandle ? { SKISHES_RUN_TOKEN: tokenHandle.token } : {}),
          })),
        },
      });
      const stdout = capture(proc.stdout, MAX_SCRIPT_OUTPUT);
      const stderr = capture(proc.stderr, ERROR_DETAIL.whole);

      let ended: "timeout" | "shutdown" | null = null;
      const end = (reason: "timeout" | "shutdown") => {
        ended ??= reason;
        tokenHandle?.end();
        killProcessGroup(proc.pid);
        scope.end();
        // A process that no sweep can find can still hold a pipe open, so stop reading too.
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
        // The run ends with its command. Stop anything it left running in the background: its
        // group, and then any process that left the group but carries the run's marks.
        killProcessGroup(proc.pid);
        scope.end();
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
      scope.end();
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

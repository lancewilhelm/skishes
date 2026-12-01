import {
  SCHEDULE_BLOCKED_HARNESSES,
  type CreateScheduledTaskRequest,
  type RunScheduledTaskResponse,
  type ScheduledTask,
  type ScheduledTaskRunStatus,
  type UpdateScheduledTaskRequest,
} from "@staf/protocol";
import { AgentConfigError, type Agents } from "./agents.ts";
import type { EventBus } from "./bus.ts";
import { ChatError, type ChatService } from "./chat.ts";
import { ensureStafBinShim, type RunTokenStore } from "./mcp/tokens.ts";
import { startMacScriptRunner } from "./mac-script-runner.ts";
import type { McpServer } from "./mcp/server.ts";
import { computeNextRunAt, formatRunThreadTitle, validateSchedule } from "./schedule.ts";
import { DEFAULT_PERSON_ID, publicScheduledTask, type Store, type StoredScheduledTask } from "./store.ts";

const TICK_MS = 15_000;
/** Missed recurring runs older than this grace window advance to the next future slot on startup. */
const MISSED_GRACE_MS = 5 * 60_000;
const MAX_TASK_NAME = 80;
const MAX_TASK_SCRIPT = 2_000;
const SCRIPT_TIMEOUT_MS = 60_000;
/** Bytes of a script's stdout that Staf keeps and passes to the agent. */
const MAX_SCRIPT_OUTPUT = 32_000;
/** An error shows short output whole, or its first and last bytes. */
const ERROR_DETAIL = { whole: 1_600, head: 900, tail: 600 };
const ANTIGRAVITY_ERROR =
  "Scheduled tasks cannot run on Gemini (Antigravity) for now. Choose ChatGPT or Claude for this task or its agent.";
const SHUTTING_DOWN = "Staf stopped before this run finished.";

export interface SchedulerScriptOptions {
  handleScriptTool?: McpServer["handleMessage"];
  runTokens?: RunTokenStore | null;
  getServerUrl?: (() => string | null) | null;
  stafHome?: string | null;
  scriptTimeoutMs?: number;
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
  private readonly runTokens: RunTokenStore | null;
  private readonly getServerUrl: (() => string | null) | null;
  private readonly stafHome: string | null;
  private readonly scriptTimeoutMs: number;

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
    this.stafHome = scriptOptions.stafHome ?? null;
    this.scriptTimeoutMs = scriptOptions.scriptTimeoutMs ?? SCRIPT_TIMEOUT_MS;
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

  createTask(
    agentId: string,
    input: CreateScheduledTaskRequest,
    now = Date.now(),
    personId = DEFAULT_PERSON_ID,
  ): ScheduledTask {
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
    if (prompt) this.checkScheduleHarness(harness ?? agent.harness);

    const nextRunAt = enabled ? computeNextRunAt(schedule, now) : null;
    if (enabled && schedule.type === "once" && nextRunAt === null) {
      throw new ChatError(400, "Choose a date and time in the future for a one-time task.");
    }

    const task = this.store.createScheduledTask({
      personId,
      agentId: agent.id,
      name,
      prompt,
      script,
      schedule,
      enabled,
      harness,
      model,
      effort,
      fast,
      nextRunAt,
    });
    this.bus.publish({ type: "tasks.changed", agentId: agent.id }, personId);
    return publicScheduledTask(task);
  }

  updateTask(
    id: string,
    input: UpdateScheduledTaskRequest,
    now = Date.now(),
    personId = DEFAULT_PERSON_ID,
  ): ScheduledTask {
    const current = this.store.getScheduledTask(id);
    if (!current || current.personId !== personId) throw new ChatError(404, "That scheduled task does not exist.");
    const agent = this.requireAgent(current.agentId, current.personId);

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
    if (prompt && (enabled || input.harness !== undefined)) {
      this.checkScheduleHarness(harness ?? agent.harness);
    }

    let nextRunAt = current.nextRunAt;
    if (!enabled) {
      nextRunAt = null;
    } else if (!current.enabled || input.schedule !== undefined || current.nextRunAt === null) {
      nextRunAt = computeNextRunAt(schedule, now);
      if (schedule.type === "once" && nextRunAt === null) {
        throw new ChatError(400, "Choose a date and time in the future before enabling this one-time task.");
      }
    }

    const updated = this.store.updateScheduledTask(id, {
      name,
      prompt,
      script,
      schedule,
      enabled,
      harness,
      model,
      effort,
      fast,
      nextRunAt,
    })!;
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
    return this.track(this.executeTask(task, now));
  }

  /** Checks for due scheduled tasks and starts each one. Exposed for tests. */
  tick(now = Date.now()): Promise<ScheduledTask[]> {
    return this.track(this.runDueTasks(now));
  }

  private async runDueTasks(now: number): Promise<ScheduledTask[]> {
    const started: ScheduledTask[] = [];
    for (const { id } of this.store.listDueScheduledTasks(now)) {
      if (this.stopping.signal.aborted) break;
      if (this.activeRuns.has(id)) continue;
      const task = this.claimOccurrence(id, now);
      if (!task) continue;
      try {
        started.push((await this.executeTask(task, now)).task);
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
  private claimOccurrence(id: string, now: number): StoredScheduledTask | null {
    const current = this.store.getScheduledTask(id);
    if (!current?.enabled || current.nextRunAt === null || current.nextRunAt > now) return null;
    const once = current.schedule.type === "once";
    return this.store.claimScheduledOccurrence(id, current.nextRunAt, {
      enabled: !once,
      nextRunAt: once ? null : computeNextRunAt(current.schedule, now),
    });
  }

  /** Waits for all in-flight task completion watchers to record their final status. */
  async idle(): Promise<void> {
    await this.chat.idle();
    await Promise.allSettled([...this.watchers]);
  }

  private async executeTask(task: StoredScheduledTask, now: number): Promise<RunScheduledTaskResponse> {
    if (this.stopping.signal.aborted) throw new ChatError(503, "Staf is shutting down.");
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
      const agent = this.requireAgent(task.agentId, personId);
      const effectiveHarness = this.harnessOverride ?? task.harness ?? agent.harness;
      if (task.prompt) this.checkScheduleHarness(effectiveHarness);
      let scriptOutput = "";

      if (task.script) {
        record({ lastRunAt: now, lastRunStatus: "running", lastRunError: null });
        const outcome = await this.runWorkspaceScript(personId, agent.id, agent.workspace, task.id, task.script);
        if (outcome.status !== "complete") {
          const ended = record({ lastRunStatus: outcome.status, lastRunError: outcome.error })!;
          return { task: publicScheduledTask(ended), thread: null };
        }
        scriptOutput = outcome.stdout.trim();

        // Script-only task OR script-gated task whose check script exited quietly with no output:
        // finish cleanly with zero AI calls and zero Inbox clutter.
        if (!task.prompt || !scriptOutput) {
          const completed = record({ lastRunStatus: "complete", lastRunError: null })!;
          return { task: publicScheduledTask(completed), thread: null };
        }
        if (this.stopping.signal.aborted) {
          const interrupted = record({ lastRunStatus: "interrupted", lastRunError: SHUTTING_DOWN })!;
          return { task: publicScheduledTask(interrupted), thread: null };
        }
      }

      const sameHarness = task.harness === null || task.harness === agent.harness;
      const model = task.model !== null ? task.model : sameHarness ? agent.model : null;
      const effort = task.effort !== null ? task.effort : sameHarness ? agent.effort : null;

      const thread = this.chat.createThread(
        agent.id,
        {
          title: formatRunThreadTitle(task.name, now),
          harness: effectiveHarness,
          model,
          effort,
          fast: task.fast,
          source: "schedule",
          taskId: task.id,
        },
        personId,
      );

      const runningTask = record({
        lastRunAt: now,
        lastRunThreadId: thread.id,
        lastRunStatus: "running",
        lastRunError: null,
      })!;

      const fullPrompt = scriptOutput
        ? `[Scheduled check script output]\n${scriptOutput}\n\nTask instructions:\n${task.prompt}`
        : task.prompt;
      const { assistantMessage } = this.chat.send(thread.id, fullPrompt, [], { trigger: "schedule", personId });
      this.watchRun(task, assistantMessage.id, thread.id);
      watched = true;
      return { task: publicScheduledTask(runningTask), thread };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      record({ lastRunAt: now, lastRunStatus: "failed", lastRunError: message });
      throw error;
    } finally {
      if (!watched) this.activeRuns.delete(task.id);
    }
  }

  /** Records the summary's final status when its turn ends, then frees the task for its next run. */
  private watchRun(task: StoredScheduledTask, assistantMessageId: string, threadId: string): void {
    const personId = task.personId;
    const watch = this.chat
      .waitForThread(threadId)
      .then(() => {
        const finalMessage = this.store.getMessage(assistantMessageId);
        const status: ScheduledTaskRunStatus =
          finalMessage?.status === "complete"
            ? "complete"
            : finalMessage?.status === "interrupted"
              ? "interrupted"
              : "failed";
        const error = status === "complete" ? null : (finalMessage?.error ?? null);
        // Only update if the task still exists.
        if (this.store.getScheduledTask(task.id)) {
          this.store.updateScheduledTask(task.id, {
            lastRunStatus: status,
            lastRunError: error,
          });
          this.bus.publish({ type: "tasks.changed", agentId: task.agentId }, personId);
        }
      })
      .finally(() => {
        this.activeRuns.delete(task.id);
        this.watchers.delete(watch);
      });
    this.watchers.add(watch);
  }

  private async runWorkspaceScript(
    personId: string,
    agentId: string,
    workspace: string,
    taskId: string,
    script: string,
  ): Promise<ScriptOutcome> {
    let tokenHandle: { token: string; end: () => void } | null = null;
    let mac: Awaited<ReturnType<typeof startMacScriptRunner>> | undefined;
    try {
      const serverUrl = this.getServerUrl?.() ?? null;
      tokenHandle = this.runTokens && serverUrl ? this.runTokens.beginScriptRun({ personId, agentId, taskId }) : null;
      if (process.platform === "darwin") {
        const handleMessage = this.scriptOptions.handleScriptTool;
        if (!this.stafHome || !tokenHandle || !handleMessage) {
          throw new Error("The isolated Mac runner is unavailable.");
        }
        mac = await startMacScriptRunner({
          workspace, stafHome: this.stafHome, personId, agentId, script,
          token: tokenHandle.token, handleMessage,
        });
      }
      const binDir = !mac && this.stafHome ? ensureStafBinShim(this.stafHome) : null;
      const executablePath = process.env.PATH || "/usr/bin:/bin";
      const proc = Bun.spawn(mac?.command ?? ["/bin/sh", "-c", script], {
        cwd: workspace,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        // The script leads a new process group, so one signal reaches every process it starts.
        detached: true,
        env: mac?.env ?? {
          HOME: workspace,
          PATH: binDir ? `${binDir}:${executablePath}` : executablePath,
          ...(serverUrl ? { STAF_URL: serverUrl } : {}),
          ...(tokenHandle ? { STAF_RUN_TOKEN: tokenHandle.token } : {}),
        },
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
      await mac?.close();
    }
  }

  private checkScheduleHarness(harness: string): void {
    if (this.harnessOverride) return;
    if (SCHEDULE_BLOCKED_HARNESSES.has(harness)) {
      throw new ChatError(400, ANTIGRAVITY_ERROR);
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

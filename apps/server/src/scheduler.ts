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
const MAX_SCRIPT_OUTPUT = 32_000;
const ANTIGRAVITY_ERROR =
  "Scheduled tasks cannot run on Gemini (Antigravity) for now. Choose ChatGPT or Claude for this task or its agent.";

export interface SchedulerScriptOptions {
  handleScriptTool?: McpServer["handleMessage"];
  runTokens?: RunTokenStore | null;
  getServerUrl?: (() => string | null) | null;
  stafHome?: string | null;
  scriptTimeoutMs?: number;
}

export class Scheduler {
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly activeRuns = new Set<string>();
  private readonly watchers = new Set<Promise<void>>();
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

  async stop(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    await Promise.allSettled([...this.watchers]);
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
    return this.executeTask(task, now);
  }

  /** Checks for due scheduled tasks and starts each one. Exposed for tests. */
  async tick(now = Date.now()): Promise<ScheduledTask[]> {
    const started: ScheduledTask[] = [];
    for (const { id } of this.store.listDueScheduledTasks(now)) {
      if (this.activeRuns.has(id)) continue;
      const task = this.claimOccurrence(id, now);
      if (!task) continue;
      try {
        const result = await this.executeTask(task, now);
        started.push(result.task);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.store.updateScheduledTask(task.id, {
          lastRunAt: now,
          lastRunStatus: "failed",
          lastRunError: message,
        });
        this.bus.publish({ type: "tasks.changed", agentId: task.agentId }, task.personId);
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
    if (this.activeRuns.has(task.id)) {
      throw new ChatError(409, "This scheduled task is already running.");
    }
    const personId = task.personId;
    const agent = this.requireAgent(task.agentId, personId);
    const effectiveHarness = this.harnessOverride ?? task.harness ?? agent.harness;
    if (task.prompt) this.checkScheduleHarness(effectiveHarness);

    this.activeRuns.add(task.id);
    let scriptOutput = "";

    if (task.script) {
      this.store.updateScheduledTask(task.id, {
        lastRunAt: now,
        lastRunStatus: "running",
        lastRunError: null,
      });
      this.bus.publish({ type: "tasks.changed", agentId: task.agentId }, personId);

      const outcome = await this.runWorkspaceScript(personId, agent.id, agent.workspace, task.id, task.script);
      if (!outcome.ok) {
        this.activeRuns.delete(task.id);
        const failed = this.store.updateScheduledTask(task.id, {
          lastRunStatus: "failed",
          lastRunError: outcome.error,
        })!;
        this.bus.publish({ type: "tasks.changed", agentId: task.agentId }, personId);
        return { task: publicScheduledTask(failed), thread: null };
      }
      scriptOutput = outcome.stdout.trim();

      // Script-only task OR script-gated task whose check script exited quietly with no output:
      // finish cleanly with zero AI calls and zero Inbox clutter.
      if (!task.prompt || !scriptOutput) {
        this.activeRuns.delete(task.id);
        const completed = this.store.updateScheduledTask(task.id, {
          lastRunStatus: "complete",
          lastRunError: null,
        })!;
        this.bus.publish({ type: "tasks.changed", agentId: task.agentId }, personId);
        return { task: publicScheduledTask(completed), thread: null };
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

    const runningTask = this.store.updateScheduledTask(task.id, {
      lastRunAt: now,
      lastRunThreadId: thread.id,
      lastRunStatus: "running",
      lastRunError: null,
    })!;
    this.bus.publish({ type: "tasks.changed", agentId: task.agentId }, personId);

    const fullPrompt = scriptOutput
      ? `[Scheduled check script output]\n${scriptOutput}\n\nTask instructions:\n${task.prompt}`
      : task.prompt;

    let assistantMessageId: string;
    try {
      const sent = this.chat.send(thread.id, fullPrompt, [], { trigger: "schedule", personId });
      assistantMessageId = sent.assistantMessage.id;
    } catch (error) {
      this.activeRuns.delete(task.id);
      const reason = error instanceof Error ? error.message : String(error);
      this.store.updateScheduledTask(task.id, {
        lastRunStatus: "failed",
        lastRunError: reason,
      });
      this.bus.publish({ type: "tasks.changed", agentId: task.agentId }, personId);
      throw error;
    }

    const watch = this.chat
      .waitForThread(thread.id)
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

    return { task: publicScheduledTask(runningTask), thread };
  }

  private async runWorkspaceScript(
    personId: string,
    agentId: string,
    workspace: string,
    taskId: string,
    script: string,
  ): Promise<{ ok: true; stdout: string } | { ok: false; error: string }> {
    const serverUrl = this.getServerUrl?.() ?? null;
    const tokenHandle =
      this.runTokens && serverUrl ? this.runTokens.beginScriptRun({ personId, agentId, taskId }) : null;

    let mac: Awaited<ReturnType<typeof startMacScriptRunner>> | undefined;
    try {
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
        env: mac?.env ?? {
          HOME: workspace,
          PATH: binDir ? `${binDir}:${executablePath}` : executablePath,
          ...(serverUrl ? { STAF_URL: serverUrl } : {}),
          ...(tokenHandle ? { STAF_RUN_TOKEN: tokenHandle.token } : {}),
        },
      });

      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        tokenHandle?.end();
        proc.kill("SIGKILL");
      }, this.scriptTimeoutMs);

      const [stdoutRaw, stderrRaw, exitCode] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited.finally(() => tokenHandle?.end()),
      ]);
      clearTimeout(timer);

      if (timedOut) {
        return {
          ok: false,
          error: `Script timed out after ${Math.round(this.scriptTimeoutMs / 1000)} seconds.`,
        };
      }
      if (exitCode !== 0) {
        const raw = stderrRaw.trim() || stdoutRaw.trim();
        const detail =
          raw.length <= 1600 ? raw : `${raw.slice(0, 900)}\n…\n${raw.slice(-600)}`;
        return {
          ok: false,
          error: detail ? `Script exited with code ${exitCode}: ${detail}` : `Script exited with code ${exitCode}.`,
        };
      }
      const stdout =
        stdoutRaw.length > MAX_SCRIPT_OUTPUT
          ? `${stdoutRaw.slice(0, MAX_SCRIPT_OUTPUT)}\n… [truncated]`
          : stdoutRaw;
      return { ok: true, stdout };
    } catch (error) {
      return {
        ok: false,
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

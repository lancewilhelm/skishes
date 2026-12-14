// Decides which changes to its own scheduled tasks an agent may make outside a chat without an
// approval card. Each kind is a separate opt-in in the agent's Scheduled tasks settings, and
// anything that this file cannot prove to be one of them waits for approval.

import type { ScheduledTaskReporting, TaskPreauthorizationId, TaskSchedule } from "@skishes/protocol";
import { computeNextRunAt } from "./schedule.ts";

const DAY_MS = 24 * 60 * 60_000;
/** How far ahead a preauthorized one-time task may run. */
export const ONE_TIME_LIMIT_MS = 7 * DAY_MS;

/** A task's saved fields, as the scheduler resolves them. */
export interface TaskFields {
  name: string;
  prompt: string;
  script: string | null;
  schedule: TaskSchedule;
  enabled: boolean;
  harness: string | null;
  model: string | null;
  effort: string | null;
  fast: boolean;
  reporting?: ScheduledTaskReporting;
  notifyFailures?: boolean;
}

/** The task fields that a change sets to a new value. */
export function changedTaskFields(current: TaskFields, next: TaskFields): (keyof TaskFields)[] {
  const keys: (keyof TaskFields)[] = ["name", "prompt", "script", "schedule", "enabled", "harness", "model", "effort", "fast", "reporting", "notifyFailures"];
  return keys.filter((key) => {
    if (next[key] === undefined) return false;
    return key === "schedule" ? !sameSchedule(current.schedule, next.schedule) : next[key] !== current[key];
  });
}

/**
 * The opt-in that covers a change to an existing task, or null when the change needs approval.
 * A change that sets nothing new needs no opt-in.
 */
export function preauthorizationForUpdate(
  current: TaskFields & { lastRunAt: number | null },
  next: TaskFields,
  now: number,
): TaskPreauthorizationId | "none" | null {
  const changed = changedTaskFields(current, next);
  if (changed.length === 0) return "none";
  if (changed.length !== 1) return null;
  // A one-time task that already ran would run again, possibly with a script or another model.
  if (current.schedule.type === "once" && current.lastRunAt !== null) return null;
  if (changed[0] === "enabled") return "pauseResume";
  if (changed[0] === "schedule" && !runsMoreOften(current, next.schedule, now)) return "changeTime";
  return null;
}

/**
 * Whether a new task is a one-time task that the `oneTime` opt-in covers: at most 7 days ahead,
 * with no script, and on the agent's own provider, model, reasoning level, and fast mode.
 */
export function isPreauthorizedOneTime(
  task: TaskFields,
  agent: { harness: string; model: string | null; effort: string | null; fast: boolean },
  now: number,
): boolean {
  if (task.schedule.type !== "once") return false;
  if (task.schedule.runAt <= now || task.schedule.runAt - now > ONE_TIME_LIMIT_MS) return false;
  if (task.script) return false;
  const ownHarness = task.harness === null || task.harness === agent.harness;
  const ownModel = task.model === null || task.model === agent.model;
  const ownEffort = task.effort === null || task.effort === agent.effort;
  // Fast mode costs more, so the task may leave it off even when the agent uses it.
  const ownFast = !task.fast || agent.fast;
  return ownHarness && ownModel && ownEffort && ownFast;
}

/**
 * Whether a new schedule could run a task more often than its current one. The answer is
 * conservative: anything that this function cannot show to run as often or less often is "yes".
 *
 * - The schedule type must stay the same.
 * - Daily: the new days must be the same days or fewer of them, and the next run must not fall
 *   on the same calendar day as the last run, so that moving the time never adds a second run
 *   on one day. Moving a task later on the day that it already ran is not covered.
 * - Every N minutes: N must stay the same or grow. The next run then comes at least N minutes
 *   after the last one, because the scheduler counts the new interval from now.
 * - One time: it still runs at most once.
 */
export function runsMoreOften(current: { schedule: TaskSchedule; lastRunAt: number | null }, next: TaskSchedule, now: number): boolean {
  const before = current.schedule;
  if (before.type !== next.type) return true;
  switch (next.type) {
    case "once":
      return false;
    case "interval":
      return before.type !== "interval" || next.everyMinutes < before.everyMinutes;
    case "daily": {
      if (before.type !== "daily") return true;
      const oldDays = daysOf(before.weekdays);
      if (![...daysOf(next.weekdays)].every((day) => oldDays.has(day))) return true;
      if (current.lastRunAt === null) return false;
      const nextRun = computeNextRunAt(next, now);
      return nextRun === null || sameDay(nextRun, current.lastRunAt);
    }
  }
}

function sameDay(a: number, b: number): boolean {
  const first = new Date(a);
  const second = new Date(b);
  return first.getFullYear() === second.getFullYear() && first.getMonth() === second.getMonth() && first.getDate() === second.getDate();
}

function daysOf(weekdays: number[] | undefined): Set<number> {
  return new Set(weekdays && weekdays.length > 0 ? weekdays : [0, 1, 2, 3, 4, 5, 6]);
}

function sameSchedule(a: TaskSchedule, b: TaskSchedule): boolean {
  if (a.type !== b.type) return false;
  switch (a.type) {
    case "once":
      return b.type === "once" && a.runAt === b.runAt;
    case "interval":
      return b.type === "interval" && a.everyMinutes === b.everyMinutes;
    case "daily": {
      if (b.type !== "daily" || a.timeOfDay !== b.timeOfDay) return false;
      const days = daysOf(a.weekdays);
      const other = daysOf(b.weekdays);
      return days.size === other.size && [...days].every((day) => other.has(day));
    }
  }
}

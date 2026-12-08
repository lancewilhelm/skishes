import type { Activity, Message, PendingRequest, StreamEvent, ThreadSummary } from "@staf/protocol";
import type { AvatarState } from "./engine.ts";

/** What a thread's latest reply is doing, from the live events. */
export type ReplyPhase = "thinking" | "working" | "speaking" | "done" | "error";

export interface ThreadSignal {
  phase: ReplyPhase;
  /** When this phase began, in milliseconds. */
  at: number;
}

/** How long a long-running step lasts before the bot looks like it is waiting. */
export const WAITING_AFTER_MS = 30_000;
/** How long a finished or failed reply keeps its look when an avatar first appears. */
export const DONE_FOR_MS = 4_000;
export const COMPOSER_ERROR_FOR_MS = 4_000;
const ERROR_FOR_MS = 10_000;
/** An agent with no activity for this long looks asleep. */
export const ASLEEP_AFTER_MS = 24 * 60 * 60 * 1000;

export interface ComposerStatus {
  state: "thinking" | "working" | "waiting" | "speaking" | "blocked" | "done" | "error";
  label: string;
  startedAt: number | null;
  until: number | null;
}

/** Appends a single ellipsis unless the text already ends with one. */
export function withEllipsis(text: string): string {
  return text.endsWith("…") ? text : `${text}…`;
}

/** Derives the avatar state and present-tense label for the composer status row. */
export function describeComposerStatus(input: {
  latestAnswer: Message | undefined;
  pendingRequests: readonly PendingRequest[];
  pendingCount: number;
  now: number;
  composing?: boolean;
}): ComposerStatus | null {
  const { latestAnswer, pendingRequests, pendingCount, now, composing } = input;
  if (!latestAnswer) return null;

  if (latestAnswer.status === "streaming") {
    const pending = pendingRequests.findLast((request) => request.status === "pending");
    if (pendingCount > 0 || pending) {
      const title = pending?.title?.trim();
      return {
        state: "blocked",
        label: title ? `Waiting for you · ${title}` : "Waiting for you",
        startedAt: latestAnswer.createdAt,
        until: null,
      };
    }
    const step = latestAnswer.activities.findLast((activity) => activity.status === "running");
    if (step && step.kind === "reasoning") {
      return {
        state: "thinking",
        label: withEllipsis(step.title || "Thinking"),
        startedAt: latestAnswer.createdAt,
        until: null,
      };
    }
    if (step) {
      const waiting = now - step.startedAt > WAITING_AFTER_MS;
      return {
        state: waiting ? "waiting" : "working",
        label: withEllipsis(step.title || "Working"),
        startedAt: latestAnswer.createdAt,
        until: null,
      };
    }
    if (latestAnswer.text.trim().length > 0) {
      return {
        state: "speaking",
        label: "Typing…",
        startedAt: latestAnswer.createdAt,
        until: null,
      };
    }
    return {
      state: "thinking",
      label: "Thinking…",
      startedAt: latestAnswer.createdAt,
      until: null,
    };
  }

  if (latestAnswer.status === "complete" || latestAnswer.status === "failed") {
    if (composing) return null;
    const completedAt = latestAnswer.completedAt;
    if (!completedAt) return null;
    const holdMs = latestAnswer.status === "complete" ? DONE_FOR_MS : COMPOSER_ERROR_FOR_MS;
    if (now - completedAt < holdMs) {
      return {
        state: latestAnswer.status === "complete" ? "done" : "error",
        label: latestAnswer.status === "complete" ? "Done" : "Couldn't finish",
        startedAt: null,
        until: completedAt + holdMs,
      };
    }
    return null;
  }

  return null;
}

/**
 * The phase that an event moves its thread to, or undefined when the event does not change
 * it. Events for every thread arrive, not only for the open one, so the sidebar can follow
 * each agent.
 */
export function phaseFromEvent(event: StreamEvent): { threadId: string; phase: ReplyPhase | null } | undefined {
  switch (event.type) {
    case "message.created":
      return event.message.role === "assistant" && event.message.status === "streaming"
        ? { threadId: event.message.threadId, phase: "thinking" }
        : undefined;
    case "message.activity":
      return { threadId: event.threadId, phase: activityPhase(event.activity) };
    case "message.delta":
      return { threadId: event.threadId, phase: "speaking" };
    case "message.completed":
      return event.message.role === "assistant"
        ? { threadId: event.message.threadId, phase: completedPhase(event.message) }
        : undefined;
    default:
      return undefined;
  }
}

function activityPhase(activity: Activity): ReplyPhase {
  if (activity.status === "running") return activity.kind === "reasoning" ? "thinking" : "working";
  // A step that ended hands back to thinking until text or the next step arrives.
  return "thinking";
}

function completedPhase(message: Message): ReplyPhase | null {
  if (message.role !== "assistant") return null;
  if (message.status === "complete") return "done";
  if (message.status === "failed") return "error";
  return null;
}

/** Records a phase change. It returns the same object when nothing changed, so the store skips a render. */
export function recordPhase(
  signals: Record<string, ThreadSignal>,
  threadId: string,
  phase: ReplyPhase | null,
  now: number,
): Record<string, ThreadSignal> {
  const current = signals[threadId];
  if (phase === null) {
    if (!current) return signals;
    const { [threadId]: _removed, ...rest } = signals;
    return rest;
  }
  if (current?.phase === phase) return signals;
  return { ...signals, [threadId]: { phase, at: now } };
}

/**
 * The state that an agent's avatar shows. A request that waits for the person comes first,
 * then a reply in progress, then typing, then a reply that just ended.
 */
export function agentMood(
  agentId: string,
  threads: readonly ThreadSummary[],
  signals: Readonly<Record<string, ThreadSignal>>,
  now: number,
  options: { composing?: boolean } = {},
): AvatarState {
  const mine = threads.filter((thread) => thread.agentId === agentId);
  if (mine.some((thread) => (thread.pendingRequests ?? 0) > 0)) return "blocked";

  let busy: ThreadSignal | null = null;
  for (const thread of mine) {
    if (thread.status !== "running") continue;
    const signal = signals[thread.id];
    const live: ThreadSignal =
      signal && signal.phase !== "done" && signal.phase !== "error"
        ? signal
        : { phase: "thinking", at: thread.runningSince ?? now };
    if (!busy || live.at > busy.at) busy = live;
  }
  if (busy) {
    if (busy.phase === "working" && now - busy.at > WAITING_AFTER_MS) return "waiting";
    return busy.phase as AvatarState;
  }
  if (options.composing) return "listening";

  let ended: ThreadSignal | null = null;
  for (const thread of mine) {
    const signal = signals[thread.id];
    if (signal && (signal.phase === "done" || signal.phase === "error") && (!ended || signal.at > ended.at)) ended = signal;
  }
  if (ended?.phase === "error" && now - ended.at < ERROR_FOR_MS) return "error";
  if (ended?.phase === "done" && now - ended.at < DONE_FOR_MS) return "done";

  const lastActive = Math.max(0, ...mine.map((thread) => thread.updatedAt));
  if (mine.length > 0 && now - lastActive > ASLEEP_AFTER_MS) return "asleep";
  return "idle";
}

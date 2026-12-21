import type { Activity, AgentAvatar, Message, PendingRequest, StreamEvent, ThreadSummary } from "@skishes/protocol";
import type { AvatarGesture, AvatarState } from "./engine.ts";
import { workingAgentId } from "../sidebar.ts";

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
const DONE_FOR_MS = 4_000;
const ERROR_FOR_MS = 10_000;
/** An agent with no activity for this long looks asleep. */
export const ASLEEP_AFTER_MS = 24 * 60 * 60 * 1000;

export interface ComposerStatus {
  state: "thinking" | "working" | "waiting" | "speaking" | "blocked" | "question";
  label: string;
  startedAt: number;
  /** The other agent, while the running step is a message to it. */
  peer?: ComposerPeer;
}

/** The agent that a running message_agent step talks to, as the step recorded it. */
export interface ComposerPeer {
  id: string;
  name: string;
  /** The step's copy of the agent's avatar, for an agent that no longer exists. */
  avatar?: AgentAvatar;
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
  /**
   * In a conversation that agents share: the agent that answers, and "you" or the agent that
   * asked. `work` means that the group works something out, where the lead's turns answer no one.
   */
  shared?: { answerer: string; asker?: string; work?: boolean };
}): ComposerStatus | null {
  const { latestAnswer, pendingRequests, pendingCount, now, shared } = input;
  if (latestAnswer?.status !== "streaming") return null;

  const startedAt = latestAnswer.createdAt;
  const pending = pendingRequests.findLast((request) => request.status === "pending");
  if (pending?.kind === "question") {
    return {
      state: "question",
      label: pending.questions.length === 1 ? "Waiting for your answer" : "Waiting for your answers",
      startedAt,
    };
  }
  if (pendingCount > 0 || pending) {
    const title = pending?.title?.trim();
    return {
      state: "blocked",
      label: title ? `Waiting for you · ${title}` : "Waiting for you",
      startedAt,
    };
  }
  const step = latestAnswer.activities.findLast((activity) => activity.status === "running");
  if (shared && (!step || step.kind === "reasoning")) {
    const speaking = !step && latestAnswer.text.trim().length > 0;
    return { state: speaking ? "speaking" : "thinking", label: sharedLabel(shared), startedAt };
  }
  if (step?.kind === "reasoning") {
    return { state: "thinking", label: withEllipsis(step.title || "Thinking"), startedAt };
  }
  if (step) {
    const waiting = now - step.startedAt > WAITING_AFTER_MS;
    const delegation = step.kind === "agent" ? step.delegation : undefined;
    return {
      state: waiting ? "waiting" : "working",
      label: shared ? `${shared.answerer} · ${withEllipsis(step.title || "Working")}` : withEllipsis(step.title || "Working"),
      startedAt,
      ...(delegation
        ? {
            peer: {
              id: delegation.targetAgentId,
              name: delegation.targetAgentName,
              ...(delegation.targetAvatar ? { avatar: delegation.targetAvatar } : {}),
            },
          }
        : {}),
    };
  }
  if (latestAnswer.text.trim().length > 0) {
    return { state: "speaking", label: "Typing…", startedAt };
  }
  return { state: "thinking", label: "Thinking…", startedAt };
}

function sharedLabel({ answerer, asker, work }: { answerer: string; asker?: string; work?: boolean }): string {
  const turn = asker ? `${answerer} is answering ${asker}` : answerer;
  return work ? `Working it out · ${turn}` : turn;
}

/** Only live events play gestures. Loading a conversation must not replay its history. */
export function gesturesFromEvent(event: StreamEvent, threads: readonly ThreadSummary[]): [string, AvatarGesture][] {
  if (event.type === "tasks.changed" && event.runStarted) return [[event.agentId, "scheduled"]];
  if (event.type === "memories.changed" && event.activeChanged) return [[event.agentId, "filed"]];
  if (event.type !== "message.created" || event.message.role !== "user") return [];
  const { threadId, fromAgentId } = event.message;
  if (!fromAgentId) return [];
  const thread = threads.find((item) => item.id === threadId);
  // In a conversation between two agents, the one that did not send receives.
  const target = thread?.memberIds?.find((id) => id !== fromAgentId) ?? thread?.agentId;
  return target ? [[fromAgentId, "sending"], [target, "receiving"]] : [];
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

const threadsByAgent = new WeakMap<readonly ThreadSummary[], Map<string, ThreadSummary[]>>();

/** Groups the threads once for each new list, because every avatar on the page asks after every change to the store. */
function threadsByWorkingAgent(threads: readonly ThreadSummary[]): Map<string, ThreadSummary[]> {
  let groups = threadsByAgent.get(threads);
  if (!groups) {
    groups = new Map();
    for (const thread of threads) {
      const agentId = workingAgentId(thread);
      const mine = groups.get(agentId);
      if (mine) mine.push(thread);
      else groups.set(agentId, [thread]);
    }
    threadsByAgent.set(threads, groups);
  }
  return groups;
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
  options: { composing?: boolean; gesture?: AvatarGesture | undefined; sleep?: boolean } = {},
): AvatarState {
  const mine = threadsByWorkingAgent(threads).get(agentId) ?? [];
  if (mine.some((thread) => thread.pendingQuestion)) return "question";
  if (mine.some((thread) => (thread.pendingRequests ?? 0) > 0)) return "blocked";

  if (options.gesture) return options.gesture;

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
  if (options.sleep !== false && mine.length > 0 && now - lastActive > ASLEEP_AFTER_MS) return "asleep";
  return "idle";
}

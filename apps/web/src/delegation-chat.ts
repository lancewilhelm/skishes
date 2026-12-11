import type { Activity, AgentDelegation, AgentReplyDelivery, Message } from "@skishes/protocol";

/** Consecutive messages from one agent within this window share one name line. */
const GROUP_WINDOW_MS = 5 * 60_000;

/** Where an answer lives in the contacted agent's thread, so that the chat can show its steps. */
export interface DelegatedAnswer {
  threadId?: string;
  /** The answer's message. Older records have none, so the chat finds it by time. */
  messageId?: string;
  /** When the caller sent the message. The answer is the first one at or after this time. */
  sentAt: number;
  /** "user" when Skishes also posted the answer in the person's chat with the contacted agent. */
  deliver?: AgentReplyDelivery;
}

export type DelegationChatEvent =
  | { kind: "sent"; key: string; at: number; senderId: string; targetId: string; text: string }
  | ({ kind: "reply"; key: string; at: number; senderId: string; text: string; durationMs?: number } & DelegatedAnswer)
  | ({ kind: "quiet"; key: string; at: number; senderId: string } & DelegatedAnswer)
  | ({ kind: "failed"; key: string; at: number; senderId: string; error: string } & DelegatedAnswer)
  | ({ kind: "waiting"; key: string; at: number; senderId: string } & DelegatedAnswer);

export type DelegationChatEntry = DelegationChatEvent & {
  /** True when this message shows the sender's avatar and name, instead of joining the one above. */
  startsGroup: boolean;
};

/** Keeps only the activities that record a message to another agent. */
export function delegationActivities(activities: Activity[]): Array<Activity & { delegation: AgentDelegation }> {
  return activities.filter((activity): activity is Activity & { delegation: AgentDelegation } =>
    activity.kind === "agent" && Boolean(activity.delegation),
  );
}

/**
 * Turns one reply's messages to other agents into a group chat between the calling agent and
 * each contacted agent. Messages appear in the order in which they happened: each message that
 * the caller sent, then each answer when it arrived. Answers that are still pending come last.
 */
export function delegationChat(activities: Activity[], callerId: string): DelegationChatEntry[] {
  const events: Array<DelegationChatEvent & { order: number }> = [];
  let order = 0;
  for (const activity of delegationActivities(activities)) {
    const { delegation } = activity;
    const targetId = delegation.targetAgentId;
    const answer: DelegatedAnswer = {
      ...(delegation.threadId ? { threadId: delegation.threadId } : {}),
      ...(delegation.messageId ? { messageId: delegation.messageId } : {}),
      ...(delegation.deliver ? { deliver: delegation.deliver } : {}),
      sentAt: activity.startedAt,
    };
    events.push({
      kind: "sent",
      key: `${activity.id}:sent`,
      at: activity.startedAt,
      senderId: callerId,
      targetId,
      text: delegation.prompt,
      order: order++,
    });
    const doneAt = activity.completedAt ?? activity.startedAt;
    const key = `${activity.id}:answer`;
    if (activity.status === "running") {
      events.push({ kind: "waiting", key, at: Number.POSITIVE_INFINITY, senderId: targetId, ...answer, order: order++ });
    } else if (activity.status === "failed") {
      const error = delegation.error ?? "The Skish could not answer.";
      events.push({ kind: "failed", key, at: doneAt, senderId: targetId, error, ...answer, order: order++ });
    } else if (delegation.quiet) {
      events.push({ kind: "quiet", key, at: doneAt, senderId: targetId, ...answer, order: order++ });
    } else {
      const durationMs =
        activity.completedAt !== undefined ? Math.max(0, activity.completedAt - activity.startedAt) : undefined;
      events.push({
        kind: "reply",
        key,
        at: doneAt,
        senderId: targetId,
        text: delegation.reply ?? "",
        durationMs,
        ...answer,
        order: order++,
      });
    }
  }

  events.sort((a, b) => (a.at === b.at ? a.order - b.order : a.at - b.at));

  const entries: DelegationChatEntry[] = [];
  let previous: DelegationChatEvent | undefined;
  for (const { order: _order, ...event } of events) {
    const joinsPrevious =
      previous !== undefined &&
      joinable(previous) &&
      joinable(event) &&
      previous.senderId === event.senderId &&
      event.at - previous.at <= GROUP_WINDOW_MS;
    entries.push({ ...event, startsGroup: !joinsPrevious });
    previous = event;
  }
  return entries;
}

/**
 * Only the caller's messages share a name line. Each answer keeps its own, because that line
 * holds the link to the answer's thread.
 */
function joinable(event: DelegationChatEvent): boolean {
  return event.kind === "sent";
}

/**
 * The contacted agent's answer in its loaded thread: the message that the delegation names, or
 * for older records, the first answer that started at or after the caller sent the message.
 */
export function findDelegatedAnswer(messages: readonly Message[] | undefined, answer: DelegatedAnswer): Message | undefined {
  if (!messages) return undefined;
  if (answer.messageId) return messages.find((message) => message.id === answer.messageId);
  return messages.find((message) => message.role === "assistant" && message.createdAt >= answer.sentAt);
}

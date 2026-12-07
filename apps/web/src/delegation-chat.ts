import type { Activity, AgentDelegation } from "@staf/protocol";

/** Consecutive messages from one agent within this window share one name line. */
const GROUP_WINDOW_MS = 5 * 60_000;

export type DelegationChatEvent =
  | { kind: "sent"; key: string; at: number; senderId: string; targetId: string; text: string }
  | { kind: "reply"; key: string; at: number; senderId: string; text: string; durationMs?: number; threadId?: string }
  | { kind: "quiet"; key: string; at: number; senderId: string; threadId?: string }
  | { kind: "failed"; key: string; at: number; senderId: string; error: string; threadId?: string }
  | { kind: "waiting"; key: string; at: number; senderId: string; threadId?: string };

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
    const threadId = delegation.threadId;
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
      events.push({ kind: "waiting", key, at: Number.POSITIVE_INFINITY, senderId: targetId, threadId, order: order++ });
    } else if (activity.status === "failed") {
      const error = delegation.error ?? "The agent could not answer.";
      events.push({ kind: "failed", key, at: doneAt, senderId: targetId, error, threadId, order: order++ });
    } else if (delegation.quiet) {
      events.push({ kind: "quiet", key, at: doneAt, senderId: targetId, threadId, order: order++ });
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
        threadId,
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

import type { AgentSummary, Message, ThreadSource, ThreadSummary } from "@skishes/protocol";

/** How many open threads the sidebar lists under the current agent. */
export const SIDEBAR_THREAD_LIMIT = 8;

/**
 * The one status dot on an agent or thread row: "waiting" (amber) when a thread waits for
 * the person, otherwise "proposals" (blue) when it has memory proposals to review.
 */
export type StatusDot = "waiting" | "proposals" | null;

export interface AgentRow {
  agent: AgentSummary;
  /**
   * The latest message in the agent's feed, with "You: " before the person's own words. An
   * agent whose feed is still empty shows its newest thread's title instead.
   */
  preview: string;
  /** The thread that the preview names, for its time label. Null when the agent has none. */
  latest: ThreadSummary | null;
  dot: StatusDot;
}

export interface SidebarModel {
  agents: AgentRow[];
  /** The current agent's open threads, newest first, at most SIDEBAR_THREAD_LIMIT. */
  openThreads: ThreadSummary[];
  /** How many threads the current agent has, without its feed. */
  threadCount: number;
}

/** Whether a thread appears in thread lists. The agent's feed never does. */
export function isListedThread(thread: ThreadSummary): boolean {
  return thread.source !== "feed";
}

export function threadDot(thread: ThreadSummary): StatusDot {
  if ((thread.pendingRequests ?? 0) > 0) return "waiting";
  if ((thread.pendingProposals ?? 0) > 0) return "proposals";
  return null;
}

/** The strongest dot among threads: amber beats blue. */
function strongestDot(threads: ThreadSummary[]): StatusDot {
  let dot: StatusDot = null;
  for (const thread of threads) {
    const next = threadDot(thread);
    if (next === "waiting") return next;
    dot ??= next;
  }
  return dot;
}

/**
 * The feed cards whose scheduled run or message from another agent left memory proposals in
 * its own thread, so the feed can show the proposals under the card.
 */
export function cardsWithProposals(
  messages: Message[],
  threads: ThreadSummary[],
): { messageId: string; threadId: string }[] {
  const pending = new Set(threads.filter((thread) => (thread.pendingProposals ?? 0) > 0).map((thread) => thread.id));
  return messages.flatMap((message) => {
    const card = message.card;
    if (card?.kind !== "report" && card?.kind !== "agent-message") return [];
    return pending.has(card.threadId) ? [{ messageId: message.id, threadId: card.threadId }] : [];
  });
}

/** A message as one plain line: no Markdown marks, links reduced to their text, spaces collapsed. */
export function previewText(text: string): string {
  return text
    .replace(/```[^\n]*\n?/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/gm, "")
    .replace(/(\*\*|__|~~|`)/g, "")
    .replace(/(^|\W)[*_](\S(?:.*?\S)?)[*_](?=\W|$)/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
}

function newestFirst(threads: ThreadSummary[]): ThreadSummary[] {
  return [...threads].sort((a, b) => b.updatedAt - a.updatedAt);
}

/**
 * Whether a thread is one of the person's conversations. A scheduled run or a message from
 * another agent counts only after the person wrote in it, or while it waits for them.
 */
function isConversation(thread: ThreadSummary): boolean {
  if (thread.source !== "schedule" && thread.source !== "agent") return true;
  return thread.repliedAt !== undefined || (thread.pendingRequests ?? 0) > 0;
}

/** A thread that belongs in the sidebar under its agent: an open conversation, and not the feed. */
function isSidebarThread(thread: ThreadSummary): boolean {
  return isListedThread(thread) && thread.settledAt === null && isConversation(thread);
}

/** Everything the sidebar shows, derived from the thread list, in the agents' own order. */
export function sidebarModel(
  threads: ThreadSummary[],
  agents: AgentSummary[],
  currentAgentId: string,
): SidebarModel {
  const byAgent = new Map<string, ThreadSummary[]>();
  for (const thread of newestFirst(threads)) {
    const list = byAgent.get(thread.agentId);
    if (list) list.push(thread);
    else byAgent.set(thread.agentId, [thread]);
  }
  const current = byAgent.get(currentAgentId) ?? [];
  return {
    agents: agents.map((agent) => {
      const own = byAgent.get(agent.id) ?? [];
      const feed = own.find((thread) => !isListedThread(thread));
      const message = feed?.lastMessage ? previewText(feed.lastMessage.text) : "";
      if (feed && message) {
        const preview = feed.lastMessage?.role === "user" ? `You: ${message}` : message;
        return { agent, preview, latest: feed, dot: strongestDot(own) };
      }
      const latest = own.find(isListedThread) ?? null;
      return { agent, preview: latest?.title ?? "No messages yet", latest, dot: strongestDot(own) };
    }),
    openThreads: current.filter(isSidebarThread).slice(0, SIDEBAR_THREAD_LIMIT),
    threadCount: current.filter(isListedThread).length,
  };
}

export interface ThreadGroups {
  /** The person's open conversations. */
  open: ThreadSummary[];
  /** Scheduled runs that are not conversations, one group per task. */
  scheduled: CollapsedGroup[];
  /** Threads that other agents started and that are not conversations, one group per agent. */
  fromAgents: CollapsedGroup[];
  settled: ThreadSummary[];
}

/** Threads that the Threads tab collapses into one row, newest first. */
export interface CollapsedGroup {
  /** The task's ID, the sending agent's ID, or the name from the thread titles. */
  key: string;
  name: string;
  /** The agent that sent a group of threads from another agent, when Skishes recorded it. */
  agentId?: string;
  threads: ThreadSummary[];
}

/**
 * The Threads tab: every thread for the agent except its feed, newest first. Open threads are
 * split into the person's conversations, scheduled runs grouped by task, and threads from
 * other agents grouped by the agent that sent them. A query keeps the threads whose title, or
 * whose sending agent's name, contains it, ignoring case. `taskNames` maps task IDs to their
 * current names. A run of a task that is not there takes its name from its title,
 * "<Task> · <Date>". `agentNames` maps agent IDs to their current names. An older thread that
 * does not record its sender, or one from an agent that is gone, takes the agent's name from
 * its title, "From <Agent>: <message>".
 */
export function threadGroups(
  threads: ThreadSummary[],
  agentId: string,
  query = "",
  taskNames: ReadonlyMap<string, string> = new Map(),
  agentNames: ReadonlyMap<string, string> = new Map(),
): ThreadGroups {
  const needle = query.trim().toLocaleLowerCase();
  const groups: ThreadGroups = { open: [], scheduled: [], fromAgents: [], settled: [] };
  const byKey = new Map<string, CollapsedGroup>();
  const addTo = (list: CollapsedGroup[], key: string, name: string, thread: ThreadSummary, agentId?: string) => {
    let group = byKey.get(key);
    if (!group) {
      group = { key, name, ...(agentId ? { agentId } : {}), threads: [] };
      byKey.set(key, group);
      list.push(group);
    }
    group.threads.push(thread);
  };
  for (const thread of newestFirst(threads)) {
    if (thread.agentId !== agentId || !isListedThread(thread)) continue;
    if (needle && !matches(thread, needle, agentNames)) continue;
    if (thread.settledAt !== null) groups.settled.push(thread);
    else if (isConversation(thread)) groups.open.push(thread);
    else if (thread.source === "agent") {
      const titleName = /^From (.+?): /u.exec(thread.title)?.[1] ?? "Another agent";
      const sender = thread.fromAgentId;
      const liveName = sender ? agentNames.get(sender) : undefined;
      if (sender && liveName) addTo(groups.fromAgents, `agent:${sender}`, liveName, thread, sender);
      else addTo(groups.fromAgents, `agent:${titleName}`, titleName, thread);
    } else {
      const titleName = runTaskName(thread.title);
      const name = (thread.taskId && taskNames.get(thread.taskId)) || titleName;
      addTo(groups.scheduled, `task:${thread.taskId ?? titleName}`, name, thread);
    }
  }
  return groups;
}

/** Whether a thread's title, or the name of the agent that sent it, contains the query. */
function matches(thread: ThreadSummary, needle: string, agentNames: ReadonlyMap<string, string>): boolean {
  if (thread.title.toLocaleLowerCase().includes(needle)) return true;
  const sender = thread.source === "agent" && thread.fromAgentId ? agentNames.get(thread.fromAgentId) : undefined;
  return sender !== undefined && sender.toLocaleLowerCase().includes(needle);
}

/** How many threads the groups hold. */
export function threadGroupsCount(groups: ThreadGroups): number {
  const collapsed = [...groups.scheduled, ...groups.fromAgents].reduce((sum, group) => sum + group.threads.length, 0);
  return groups.open.length + collapsed + groups.settled.length;
}

/** The task name in a run's title, "<Task> · <Date>". */
function runTaskName(title: string): string {
  const at = title.lastIndexOf(" · ");
  return (at > 0 ? title.slice(0, at) : title).trim() || "Scheduled task";
}

const ORIGIN_LABELS: Record<ThreadSource, string> = {
  feed: "Feed",
  chat: "Started in Skishes",
  discord: "Started on Discord",
  slack: "Started on Slack",
  schedule: "Scheduled run",
  agent: "From another agent",
};

/** Where a thread started, as the Threads tab says it. */
export function threadOriginLabel(source: ThreadSource): string {
  return ORIGIN_LABELS[source];
}

/**
 * The short time label on a sidebar row: how long a running thread has been working, or how
 * long ago an idle thread last changed.
 */
export function threadTimeLabel(thread: ThreadSummary, now: number): string {
  if (thread.status === "running") {
    return formatWorkingDuration(now - (thread.runningSince ?? thread.updatedAt));
  }
  return formatThreadAge(thread.updatedAt, now);
}

/** Compact elapsed time for a thread that is actively working, such as "24s", "3m", or "1h". */
export function formatWorkingDuration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

/** Compact waiting age for an idle thread, such as "now", "4m", "2h", or "3d". */
export function formatThreadAge(timestamp: number, now = Date.now()): string {
  const seconds = Math.max(0, Math.floor((now - timestamp) / 1000));
  if (seconds < 60) return "now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  if (days < 30) return `${Math.floor(days / 7)}w`;
  return `${Math.floor(days / 30)}mo`;
}

/** Readable duration for in-thread progress and completed step summaries, such as "18s" or "2m 14s". */
export function formatElapsedVerbose(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return remMinutes > 0 ? `${hours}h ${remMinutes}m` : `${hours}h`;
}

/** First character of an agent's name, used in the compact sidebar badge. */
export function agentInitial(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "?";
  const first = Array.from(trimmed)[0];
  return first ? first.toUpperCase() : "?";
}

import type { AgentSummary, Message, ThreadSource, ThreadSummary } from "@skishes/protocol";

/** How many open threads the sidebar lists under the current agent. */
const SIDEBAR_THREAD_LIMIT = 8;

/**
 * The one status dot on an agent or thread row: "waiting" (amber) when a thread cannot go on without
 * the person, otherwise "new" (blue) when it has messages or memory proposals that they have not seen.
 */
export type StatusDot = "waiting" | "new" | null;

export interface AgentRow {
  agent: AgentSummary;
  /**
   * The latest message in the agent's feed, with "You: " before the person's own words. An
   * agent whose feed is still empty shows its newest thread's title instead.
   */
  preview: string;
  /**
   * The agent's thread with the latest activity (the person's message or the end of a turn),
   * which sets the row's time label and its place among the unpinned agents. Null while none
   * of its threads has activity.
   */
  latest: ThreadSummary | null;
  dot: StatusDot;
  /** Whether the person pinned the agent to the top of the sidebar. */
  pinned: boolean;
  /** The agent's threads that the person pinned under its row, in the order that they were pinned. */
  pinnedThreads: ThreadSummary[];
}

/**
 * A conversation that several agents share, which has a row below the agents': a group, or a
 * conversation between two agents that the person joined.
 */
export interface GroupRow {
  thread: ThreadSummary;
  members: AgentSummary[];
  /** The group's name, or both agents' names, such as "Atlas and Penny". */
  name: string;
  /** The latest message, with "You: " or the name of the agent that wrote it. */
  preview: string;
  latest: ThreadSummary;
  dot: StatusDot;
}

export type ChatRow = AgentRow | GroupRow;

export function isAgentRow<T extends ChatRow>(row: T): row is Extract<T, AgentRow> {
  return "agent" in row;
}

/** A row's ID: the agent's, or the thread's for a conversation that agents share. */
export function rowId(row: ChatRow): string {
  return isAgentRow(row) ? row.agent.id : row.thread.id;
}

export function rowName(row: ChatRow): string {
  return isAgentRow(row) ? row.agent.name : row.name;
}

interface SidebarModel {
  agents: AgentRow[];
  /** The conversations that agents share and that have their own rows, which always follow the agents. */
  groups: GroupRow[];
  /** The current agent's open threads that are not pinned, newest first, at most SIDEBAR_THREAD_LIMIT. */
  openThreads: ThreadSummary[];
  /** How many threads the current agent has, without its feed. */
  threadCount: number;
}

/** Whether a thread appears in thread lists. The agent's feed never does. */
export function isListedThread(thread: ThreadSummary): boolean {
  return thread.source !== "feed";
}

/** Whether a thread is in an agent's Threads tab: its own threads, and those that it shares with other agents. */
function isAgentThread(thread: ThreadSummary, agentId: string): boolean {
  return isListedThread(thread) && (thread.agentId === agentId || thread.memberIds?.includes(agentId) === true);
}

export function threadDot(thread: ThreadSummary): StatusDot {
  if ((thread.pendingRequests ?? 0) > 0) return "waiting";
  if ((thread.unread ?? 0) > 0 || (thread.unseenProposals ?? 0) > 0) return "new";
  return null;
}

/** The strongest dot among threads: amber beats blue. */
export function strongestDot(threads: ThreadSummary[]): StatusDot {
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

export function newestFirst(threads: ThreadSummary[]): ThreadSummary[] {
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

/**
 * Whether a thread has its own row in the sidebar: an open group, or an open conversation between
 * two agents that the person wrote in. Its agents' rows then leave it out.
 */
export function hasOwnRow(thread: ThreadSummary): boolean {
  if (thread.settledAt !== null) return false;
  return thread.source === "group" || (thread.memberIds !== undefined && thread.repliedAt !== undefined);
}

/** A thread that belongs in the sidebar under its agent: an open conversation that is not pinned, and not the feed. */
function isSidebarThread(thread: ThreadSummary): boolean {
  return isListedThread(thread) && thread.settledAt === null && thread.pinnedAt === undefined && isConversation(thread);
}

/**
 * Whether a thread can be pinned under its agent. The feed is the agent's own row, a
 * conversation that agents share gets a row of its own once the person writes in it, and a
 * temporary chat is never listed.
 */
export function canPinThread(thread: ThreadSummary): boolean {
  return isListedThread(thread) && !thread.memberIds && !thread.temporary;
}

function pinnedThreads(threads: ThreadSummary[]): ThreadSummary[] {
  return threads.filter((thread) => thread.pinnedAt !== undefined).sort((a, b) => a.pinnedAt! - b.pinnedAt!);
}

/**
 * The agents' rows with the pinned ones first, in the order that they were pinned, and then the
 * others in their own order. Pinned IDs of agents that no longer exist are skipped.
 */
function pinnedFirst(rows: AgentRow[], pinnedIds: readonly string[]): AgentRow[] {
  const byId = new Map(rows.map((row) => [row.agent.id, row]));
  return [...pinnedIds.flatMap((id) => byId.get(id) ?? []), ...rows.filter((row) => !row.pinned)];
}

/** The pinned IDs with `agentId` moved to `toIndex`, which is clamped to the list. */
export function movePinned(pinnedIds: readonly string[], agentId: string, toIndex: number): string[] {
  const rest = pinnedIds.filter((id) => id !== agentId);
  if (rest.length === pinnedIds.length) return [...pinnedIds];
  const at = Math.max(0, Math.min(rest.length, toIndex));
  return [...rest.slice(0, at), agentId, ...rest.slice(at)];
}

/**
 * Where a dragged pinned row lands: the number of other pinned rows whose middle is above the
 * pointer. `middles` are the vertical middles of the other rows, top to bottom.
 */
export function pinDropIndex(middles: readonly number[], pointerY: number): number {
  return middles.filter((middle) => middle < pointerY).length;
}

/** The thread with the latest `activeAt`, or null when none has any activity. */
function mostRecentlyActive(threads: ThreadSummary[]): ThreadSummary | null {
  let latest: ThreadSummary | null = null;
  for (const thread of threads) {
    if (thread.activeAt !== undefined && (!latest || thread.activeAt > latest.activeAt!)) latest = thread;
  }
  return latest;
}

/** The agents of a shared conversation that still exist, in their order there. */
export function membersOf(thread: Pick<ThreadSummary, "memberIds">, agents: readonly AgentSummary[]): AgentSummary[] {
  return (thread.memberIds ?? []).flatMap((id) => agents.find((agent) => agent.id === id) ?? []);
}

/**
 * The title of a thread. A group has its own name, and a conversation between two agents takes
 * their current names, with the one that started it first.
 */
export function threadTitle(thread: Pick<ThreadSummary, "title" | "source" | "memberIds">, agents: readonly AgentSummary[]): string {
  if (!thread.memberIds || thread.source === "group") return thread.title;
  return thread.memberIds.map((id) => agents.find((agent) => agent.id === id)?.name ?? "Another Skish").join(" and ");
}

function groupRow(thread: ThreadSummary, agents: AgentSummary[]): GroupRow[] {
  const members = membersOf(thread, agents);
  if (members.length === 0 || (thread.source !== "group" && members.length < 2)) return [];
  const last = thread.lastMessage;
  const text = last ? previewText(last.text) : "";
  const writer = last?.fromAgentId ? agents.find((agent) => agent.id === last.fromAgentId)?.name : "You";
  return [{
    thread,
    members,
    name: threadTitle(thread, agents),
    preview: text ? `${writer ?? "Another Skish"}: ${text}` : "No messages yet",
    latest: thread,
    dot: threadDot(thread),
  }];
}

/**
 * The agents that the sidebar, the phone roster, and Search show: those in the private space while the
 * person is in it, and otherwise all the others. A locked space shows none, so that it gives away no names.
 */
export function shownAgents(agents: AgentSummary[], inPrivateSpace: boolean): AgentSummary[] {
  return agents.filter((agent) => (inPrivateSpace ? agent.locked && agent.unlocked : !agent.locked));
}

/** Leaves out what belongs to an agent that does not show. What belongs to no known agent stays. */
export function withoutHidden<T extends { agentId: string }>(items: T[], agents: AgentSummary[], shown: AgentSummary[]): T[] {
  if (shown.length === agents.length) return items;
  const hidden = new Set(agents.filter((agent) => !shown.includes(agent)).map((agent) => agent.id));
  return items.filter((item) => !hidden.has(item.agentId));
}

/**
 * Everything the sidebar shows, derived from the thread list: the pinned agents first, then the
 * rest with the latest activity first. Agents with no activity keep their own order at the end.
 * The conversations that agents share follow all agents, with the latest activity first.
 */
export function sidebarModel(
  threads: ThreadSummary[],
  agents: AgentSummary[],
  currentAgentId: string,
  pinnedIds: readonly string[] = [],
): SidebarModel {
  const pinned = new Set(pinnedIds);
  const byAgent = new Map<string, ThreadSummary[]>();
  const groups: GroupRow[] = [];
  for (const thread of newestFirst(threads)) {
    // A temporary chat never shows in the sidebar, and it does not move its agent up.
    if (thread.temporary) continue;
    if (hasOwnRow(thread)) groups.push(...groupRow(thread, agents));
    const list = byAgent.get(thread.agentId);
    if (list) list.push(thread);
    else byAgent.set(thread.agentId, [thread]);
  }
  const current = byAgent.get(currentAgentId) ?? [];
  const agentRows = agents.map((agent): AgentRow => {
    const own = (byAgent.get(agent.id) ?? []).filter((thread) => !hasOwnRow(thread));
    const latest = mostRecentlyActive(own);
    const dot = strongestDot(own);
    const feed = own.find((thread) => !isListedThread(thread));
    const message = feed?.lastMessage ? previewText(feed.lastMessage.text) : "";
    const preview = message
      ? feed?.lastMessage?.role === "user" ? `You: ${message}` : message
      : (own.find(isListedThread)?.title ?? "No messages yet");
    return { agent, preview, latest, dot, pinned: pinned.has(agent.id), pinnedThreads: pinnedThreads(own) };
  });
  const lastActive = (row: ChatRow) => row.latest?.activeAt ?? 0;
  const byActivity = (a: ChatRow, b: ChatRow) => lastActive(b) - lastActive(a);
  return {
    agents: pinnedFirst(agentRows.sort(byActivity), pinnedIds),
    groups: groups.sort(byActivity),
    openThreads: current.filter((thread) => isSidebarThread(thread) && !hasOwnRow(thread)).slice(0, SIDEBAR_THREAD_LIMIT),
    threadCount: threads.filter((thread) => !thread.temporary && isAgentThread(thread, currentAgentId)).length,
  };
}

interface ThreadGroups {
  /** The threads that the person pinned, in the order that they were pinned, as in the sidebar. */
  pinned: ThreadSummary[];
  /** The person's open conversations that are not pinned. */
  open: ThreadSummary[];
  /** Scheduled runs that are neither conversations nor pinned, one group per task. */
  scheduled: CollapsedGroup[];
  /** The conversations that the agent shares with other agents, newest first. */
  withAgents: ThreadSummary[];
  settled: ThreadSummary[];
}

/** Threads that the Threads tab collapses into one row, newest first. */
export interface CollapsedGroup {
  /** The task's ID, or the task name from the thread titles. */
  key: string;
  name: string;
  threads: ThreadSummary[];
}

/**
 * The Threads tab: every thread for the agent except its feed, newest first. Open threads are
 * split into the pinned ones, the person's other conversations, scheduled runs grouped by task,
 * and the agent's conversations with other agents. A query keeps the threads whose title, or
 * whose other agent's name, contains it, ignoring case. `taskNames` maps task IDs to their current names.
 * A run of a task that is not there takes its name from its title, "<Task> · <Date>".
 * `agentNames` maps agent IDs to their current names.
 */
export function threadGroups(
  threads: ThreadSummary[],
  agentId: string,
  query = "",
  taskNames: ReadonlyMap<string, string> = new Map(),
  agentNames: ReadonlyMap<string, string> = new Map(),
): ThreadGroups {
  const needle = query.trim().toLocaleLowerCase();
  const groups: ThreadGroups = { pinned: [], open: [], scheduled: [], withAgents: [], settled: [] };
  const byKey = new Map<string, CollapsedGroup>();
  const addTo = (list: CollapsedGroup[], key: string, name: string, thread: ThreadSummary) => {
    let group = byKey.get(key);
    if (!group) {
      group = { key, name, threads: [] };
      byKey.set(key, group);
      list.push(group);
    }
    group.threads.push(thread);
  };
  for (const thread of newestFirst(threads)) {
    // A conversation that several agents share belongs to each of them. A temporary chat is in no list.
    if (thread.temporary || !isAgentThread(thread, agentId)) continue;
    if (needle && !matches(thread, needle, agentNames, agentId)) continue;
    if (thread.settledAt !== null) groups.settled.push(thread);
    else if (thread.pinnedAt !== undefined) groups.pinned.push(thread);
    // An old thread from another agent, which Skishes deletes at its next start, waits here.
    else if (thread.source === "agent" || thread.source === "group") groups.withAgents.push(thread);
    else if (isConversation(thread)) groups.open.push(thread);
    else {
      const titleName = runTaskName(thread.title);
      const name = (thread.taskId && taskNames.get(thread.taskId)) || titleName;
      addTo(groups.scheduled, `task:${thread.taskId ?? titleName}`, name, thread);
    }
  }
  groups.pinned = pinnedThreads(groups.pinned);
  return groups;
}

/**
 * The dot on an agent's Threads tab, so that a dot on the agent's row leads to the thread behind it.
 * A conversation with a row of its own shows its dot there instead.
 */
export function threadsTabDot(threads: ThreadSummary[], agentId: string): StatusDot {
  return strongestDot(threads.filter((thread) => !thread.temporary && !hasOwnRow(thread) && isAgentThread(thread, agentId)));
}

/** Whether a thread's title, or the name of another agent in it, contains the query. */
function matches(thread: ThreadSummary, needle: string, agentNames: ReadonlyMap<string, string>, agentId: string): boolean {
  if (thread.title.toLocaleLowerCase().includes(needle)) return true;
  return otherAgentIds(thread, agentId).some((id) => agentNames.get(id)?.toLocaleLowerCase().includes(needle));
}

/**
 * The agent that a thread's state belongs to: the answering agent in a conversation that several
 * agents share, and otherwise the thread's own agent.
 */
export function workingAgentId(thread: Pick<ThreadSummary, "agentId" | "answeringAgentId">): string {
  return thread.answeringAgentId ?? thread.agentId;
}

/**
 * The other agents in a shared conversation, as seen from `agentId`'s page, or the agent that sent
 * an older thread from another agent.
 */
export function otherAgentIds(thread: Pick<ThreadSummary, "source" | "fromAgentId" | "memberIds">, agentId: string): string[] {
  if (thread.memberIds) return thread.memberIds.filter((id) => id !== agentId);
  return thread.source === "agent" && thread.fromAgentId ? [thread.fromAgentId] : [];
}

/** How many threads the groups hold. */
export function threadGroupsCount(groups: ThreadGroups): number {
  const collapsed = groups.scheduled.reduce((sum, group) => sum + group.threads.length, 0);
  return groups.pinned.length + groups.open.length + groups.withAgents.length + collapsed + groups.settled.length;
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
  agent: "From another Skish",
  group: "Group chat",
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

/**
 * The time label on an agent row: how long a running thread has been working, or how long ago
 * the thread's latest activity was.
 */
export function activeTimeLabel(thread: ThreadSummary, now: number): string {
  if (thread.status === "running") return threadTimeLabel(thread, now);
  return formatThreadAge(thread.activeAt ?? thread.updatedAt, now);
}

const DAY_UNITS = [["d", 86_400], ["h", 3_600], ["m", 60]] as const;
const AGE_UNITS = [["mo", 30 * 86_400], ["w", 7 * 86_400], ...DAY_UNITS] as const;

/** A count of the largest unit that fits in `seconds`, such as "3m", or null under the smallest unit. */
function largestUnit(seconds: number, units: readonly (readonly [string, number])[]): string | null {
  const unit = units.find(([, size]) => seconds >= size);
  return unit ? `${Math.floor(seconds / unit[1])}${unit[0]}` : null;
}

/** Compact elapsed time for a thread that is actively working, such as "24s", "3m", or "1h". */
export function formatWorkingDuration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return largestUnit(seconds, DAY_UNITS) ?? `${seconds}s`;
}

/** Compact waiting age for an idle thread, such as "now", "4m", "2h", or "3d". */
export function formatThreadAge(timestamp: number, now = Date.now()): string {
  return largestUnit(Math.max(0, Math.floor((now - timestamp) / 1000)), AGE_UNITS) ?? "now";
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

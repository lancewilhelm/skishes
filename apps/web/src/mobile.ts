import { type AgentSummary, type AppSummary, SETTINGS_SECTIONS, type SettingsSection, type ThreadSummary } from "@skishes/protocol";
import { type ChatRow, hasOwnRow, isAgentRow, isListedThread, rowId, workingAgentId } from "./sidebar.ts";
import { viewFromPath } from "./view.ts";

/**
 * What a phone shows. The roster, All pages, and Search share the root path. Every agent
 * page (its feed, Threads, a thread, Pages, or a saved page) has a path of its own.
 */
export type MobileSurface =
  | { kind: "roster" }
  | { kind: "apps" }
  | { kind: "search"; query: string }
  | { kind: "agent" }
  | { kind: "you" };

/** A surface at the root path. */
export type HomeSurface = Exclude<MobileSurface, { kind: "agent" } | { kind: "you" }>;

/** The surface that opening `path` shows: the agent page that it names, or the roster. */
export function initialMobileSurface(path: string): MobileSurface {
  const view = viewFromPath(path, "");
  if (view.page.kind === "you") return { kind: "you" };
  return view.agentId || view.page.kind === "thread" ? { kind: "agent" } : { kind: "roster" };
}

/**
 * The conversation that is actually visible for push presence. On a phone at the root path
 * (Roster, All pages, or Search), no conversation is visible, so the host must keep sending
 * notifications. Desktop at `/` still shows the current agent's feed.
 */
export function visibleConversationId(
  conversationId: string | null,
  path: string,
  isPhone: boolean,
): string | null {
  if (isPhone && initialMobileSurface(path).kind !== "agent") return null;
  return conversationId;
}

type AppOrigin = "apps" | "search";

/**
 * Where a phone is inside Settings. Settings has no address, so each step there adds a history
 * entry at the address of the page below it, and the browser's back gesture undoes one step.
 */
export interface SettingsEntry {
  /** The open section, or null for the list of sections. */
  section: SettingsSection | null;
  /** What going back shows: the section that linked here, or null for the list. */
  from: SettingsSection | null;
  /** How many entries Settings has added on top of the page below, including this one. */
  depth: number;
}

/** Navigation metadata that a phone stores on a browser history entry. */
interface MobileHistoryState {
  skishesFromRoot?: boolean;
  skishesAppOrigin?: AppOrigin;
  skishesSettings?: SettingsEntry;
}

/** The section that a saved entry names, null for the list, or undefined when it names neither. */
function savedSection(value: unknown): SettingsSection | null | undefined {
  if (value === null) return null;
  return typeof value === "string" && Object.hasOwn(SETTINGS_SECTIONS, value) ? (value as SettingsSection) : undefined;
}

function readSettingsEntry(value: unknown): SettingsEntry | null {
  if (!value || typeof value !== "object") return null;
  const { section, from, depth } = value as Record<string, unknown>;
  const savedOpen = savedSection(section);
  if (savedOpen === undefined || !Number.isInteger(depth) || (depth as number) < 1) return null;
  return { section: savedOpen, from: savedSection(from) ?? null, depth: depth as number };
}

/** The entry for opening `section` (null for the list) from what Settings shows now, if it is open. */
export function nextSettingsEntry(current: SettingsEntry | null, section: SettingsSection | null): SettingsEntry {
  return { section, from: current?.section ?? null, depth: (current?.depth ?? 0) + 1 };
}

/** Reads Skishes' mobile navigation metadata from `history.state`, ignoring unrelated fields. */
export function readMobileHistoryState(value: unknown): MobileHistoryState {
  if (!value || typeof value !== "object") return {};
  const record = value as Record<string, unknown>;
  const result: MobileHistoryState = {};
  if (record.skishesFromRoot === true) result.skishesFromRoot = true;
  if (record.skishesAppOrigin === "apps" || record.skishesAppOrigin === "search") {
    result.skishesAppOrigin = record.skishesAppOrigin;
  }
  const settings = readSettingsEntry(record.skishesSettings);
  if (settings) result.skishesSettings = settings;
  return result;
}

/** A row on the roster: an agent, or below all agents a conversation between two of them, with the thread that is running in it, or null while it is idle. */
export type RosterRow<Row extends ChatRow = ChatRow> = Row & { running: ThreadSummary | null };

/**
 * The agent's newest running thread, including its feed, or null when nothing runs. A
 * conversation that has its own row shows its work there.
 */
export function agentRunningThread(threads: ThreadSummary[], agentId: string): ThreadSummary | null {
  let newest: ThreadSummary | null = null;
  for (const thread of threads) {
    if (workingAgentId(thread) !== agentId || thread.status !== "running" || hasOwnRow(thread) || thread.temporary) continue;
    if (!newest || thread.updatedAt > newest.updatedAt) newest = thread;
  }
  return newest;
}

export function rosterRows(rows: ChatRow[], threads: ThreadSummary[]): RosterRow[] {
  return rows.map((row) => ({
    ...row,
    running: isAgentRow(row)
      ? agentRunningThread(threads, row.agent.id)
      : row.thread.status === "running" ? row.thread : null,
  }));
}

/**
 * What a roster row says while its agent works: the thread's title, or for the feed "Working…",
 * or "Waiting for you" while the feed waits for the person's answer. A conversation between two
 * agents names the one that is answering.
 */
export function runningLabel(thread: ThreadSummary, members: readonly AgentSummary[] = []): string {
  const answering = members.find((agent) => agent.id === workingAgentId(thread));
  if (answering) return (thread.pendingRequests ?? 0) > 0 ? "Waiting for you" : `${answering.name} is answering…`;
  if (isListedThread(thread)) return thread.title;
  return (thread.pendingRequests ?? 0) > 0 ? "Waiting for you" : "Working…";
}

/**
 * How many rows other than the agent `excludeAgentId` have a status dot or a running thread.
 * The back button on an agent's page shows it.
 */
export function rosterAttentionCount(rows: RosterRow[], excludeAgentId?: string): number {
  return rows.filter((row) => rowId(row) !== excludeAgentId && (row.dot !== null || row.running !== null)).length;
}

export interface AppEntry {
  app: AppSummary;
  agent: AgentSummary;
}

/**
 * Every loaded app across agents, newest first. An app whose agent is gone is left out,
 * because it can no longer open.
 */
export function allAppsList(appsByAgent: Record<string, AppSummary[]>, agents: AgentSummary[]): AppEntry[] {
  const byId = new Map(agents.map((agent) => [agent.id, agent]));
  const entries: AppEntry[] = [];
  for (const app of Object.values(appsByAgent).flat()) {
    const agent = byId.get(app.agentId);
    if (agent) entries.push({ app, agent });
  }
  return entries.sort((a, b) => b.app.updatedAt - a.app.updatedAt);
}

/** A hue from 0 to 359 for an app's tile, the same for the same slug. */
export function appTileHue(slug: string): number {
  let hash = 0;
  for (const char of slug) hash = (hash * 31 + char.codePointAt(0)!) % 360;
  return hash;
}

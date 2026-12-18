import type { AgentSummary, AppSummary, ThreadSummary } from "@skishes/protocol";
import { type AgentRow, isListedThread, workingAgentId } from "./sidebar.ts";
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

/** Navigation metadata stored on a browser history entry opened from a phone root surface. */
interface MobileHistoryState {
  skishesFromRoot?: boolean;
  skishesAppOrigin?: AppOrigin;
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
  return result;
}

/** An agent on the roster, with the thread that it is working on. */
export interface RosterRow extends AgentRow {
  /** The agent's newest running thread, or null while it is idle. */
  running: ThreadSummary | null;
}

/** The agent's newest running thread, including its feed, or null when nothing runs. */
export function agentRunningThread(threads: ThreadSummary[], agentId: string): ThreadSummary | null {
  let newest: ThreadSummary | null = null;
  for (const thread of threads) {
    if (workingAgentId(thread) !== agentId || thread.status !== "running") continue;
    if (!newest || thread.updatedAt > newest.updatedAt) newest = thread;
  }
  return newest;
}

export function rosterRows(rows: AgentRow[], threads: ThreadSummary[]): RosterRow[] {
  return rows.map((row) => ({ ...row, running: agentRunningThread(threads, row.agent.id) }));
}

/**
 * What a roster row says while its agent works: the thread's title, or for the feed "Working…",
 * or "Waiting for you" while the feed waits for the person's answer.
 */
export function runningLabel(thread: ThreadSummary): string {
  if (isListedThread(thread)) return thread.title;
  return (thread.pendingRequests ?? 0) > 0 ? "Waiting for you" : "Working…";
}

/**
 * How many agents other than `excludeAgentId` have a status dot or a running thread. The
 * back button on an agent's page shows it.
 */
export function rosterAttentionCount(rows: RosterRow[], excludeAgentId?: string): number {
  return rows.filter((row) => row.agent.id !== excludeAgentId && (row.dot !== null || row.running !== null)).length;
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

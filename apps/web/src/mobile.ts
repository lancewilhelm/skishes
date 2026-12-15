import type { AgentSummary, AppSummary, Message, ThreadSummary } from "@skishes/protocol";
import { type AgentRow, isListedThread, previewText, workingAgentId } from "./sidebar.ts";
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

interface AppEntry {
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

/** How many results each Search section shows. */
export const MOBILE_SEARCH_LIMIT = 6;

interface MessageMatch {
  message: Message;
  thread: ThreadSummary | null;
  agent: AgentSummary | null;
  /** The message as one plain line, cut to the words around the first match. */
  snippet: string;
}

interface MobileSearchResults {
  agents: AgentRow[];
  threads: ThreadSummary[];
  messages: MessageMatch[];
  apps: AppEntry[];
}

const SNIPPET_BEFORE = 32;
const SNIPPET_AFTER = 72;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matcher(query: string, flags = "iu"): RegExp | null {
  const needle = query.trim();
  return needle ? new RegExp(escapeRegExp(needle), flags) : null;
}

/** The words around the first match, with "…" where the text was cut. */
function snippetAround(text: string, index: number, length: number): string {
  let start = Math.max(0, index - SNIPPET_BEFORE);
  let end = Math.min(text.length, index + length + SNIPPET_AFTER);
  if (start > 0) {
    const space = text.indexOf(" ", start);
    if (space !== -1 && space < index) start = space + 1;
  }
  if (end < text.length) {
    const space = text.lastIndexOf(" ", end);
    if (space > index + length) end = space;
  }
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}

/**
 * Search on a phone, ignoring case: agents by name and preview, threads by title, messages
 * that this tab has loaded by their text, and loaded apps by name and slug. Each section is
 * newest first, apart from agents, which keep the roster's order, and shows at most `limit`.
 */
export function mobileSearchResults(
  input: {
    query: string;
    rows: AgentRow[];
    threads: ThreadSummary[];
    messages: Record<string, Message[]>;
    apps: Record<string, AppSummary[]>;
  },
  limit = MOBILE_SEARCH_LIMIT,
): MobileSearchResults {
  const re = matcher(input.query);
  if (!re) return { agents: [], threads: [], messages: [], apps: [] };
  const matches = (text: string) => re.test(text);

  const agents = input.rows.filter((row) => matches(row.agent.name) || matches(row.preview)).slice(0, limit);

  const newest = [...input.threads].sort((a, b) => b.updatedAt - a.updatedAt);
  const threads = newest.filter((thread) => isListedThread(thread) && matches(thread.title)).slice(0, limit);

  const threadsById = new Map(input.threads.map((thread) => [thread.id, thread]));
  const agentsById = new Map(input.rows.map((row) => [row.agent.id, row.agent]));
  const found: MessageMatch[] = [];
  for (const list of Object.values(input.messages)) {
    for (const message of list) {
      if (message.role === "card") continue;
      const text = previewText(message.text);
      const hit = re.exec(text);
      if (!hit) continue;
      const thread = threadsById.get(message.threadId) ?? null;
      found.push({
        message,
        thread,
        agent: thread ? (agentsById.get(thread.agentId) ?? null) : null,
        snippet: snippetAround(text, hit.index, hit[0].length),
      });
    }
  }
  const messages = found.sort((a, b) => b.message.createdAt - a.message.createdAt).slice(0, limit);

  const apps = allAppsList(input.apps, input.rows.map((row) => row.agent))
    .filter(({ app }) => matches(app.name) || matches(app.slug))
    .slice(0, limit);

  return { agents, threads, messages, apps };
}

interface TextPart {
  text: string;
  match: boolean;
}

/** Splits `text` into the parts that match `query`, ignoring case, and the parts between them. */
export function matchParts(text: string, query: string): TextPart[] {
  const needle = query.trim();
  if (!needle) return [{ text, match: false }];
  const parts = text.split(new RegExp(`(${escapeRegExp(needle)})`, "giu"));
  return parts.flatMap((part, index) => (part ? [{ text: part, match: index % 2 === 1 }] : []));
}

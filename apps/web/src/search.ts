import type { AgentSummary, AppSummary, Message, MessageRole, MessageSearchHit, ThreadSummary } from "@skishes/protocol";
import { type AppEntry, allAppsList } from "./mobile.ts";
import { type AgentRow, isListedThread, previewText } from "./sidebar.ts";

/** How many results each Search section shows, apart from messages from the host. */
export const SEARCH_LIMIT = 6;

/** How many messages the host returns for one search. */
export const MESSAGE_SEARCH_LIMIT = 20;

export interface TextPart {
  text: string;
  match: boolean;
}

interface MessageMatch {
  message: Message;
  thread: ThreadSummary | null;
  agent: AgentSummary | null;
  /** The message as one plain line, cut to the words around the first match. */
  snippet: string;
}

interface LocalSearchResults {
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
 * Search over what this tab has loaded, ignoring case: agents by name and preview, threads by
 * title, loaded messages by their text, and loaded apps by name and slug. Each section is
 * newest first, apart from agents, which keep the sidebar's order, and shows at most `limit`.
 */
export function localSearchResults(
  input: {
    query: string;
    rows: AgentRow[];
    threads: ThreadSummary[];
    messages: Record<string, Message[]>;
    apps: Record<string, AppSummary[]>;
  },
  limit = SEARCH_LIMIT,
): LocalSearchResults {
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

/** Splits `text` into the parts that match `query`, ignoring case, and the parts between them. */
export function matchParts(text: string, query: string): TextPart[] {
  const needle = query.trim();
  if (!needle) return [{ text, match: false }];
  const parts = text.split(new RegExp(`(${escapeRegExp(needle)})`, "giu"));
  return parts.flatMap((part, index) => (part ? [{ text: part, match: index % 2 === 1 }] : []));
}

/** One message in the search results, whether the host found it or this tab had it loaded. */
export interface MessageResult {
  messageId: string;
  threadId: string;
  /** The agent that owns the thread, or null when the thread is not loaded. */
  agentId: string | null;
  /** Whether the message is in the agent's feed rather than a thread of its own. */
  inFeed: boolean;
  /** The thread's title, or "Feed". */
  where: string;
  role: MessageRole;
  createdAt: number;
  snippet: TextPart[];
}

/** Removes the Markdown marks that a host snippet keeps, which may be cut in half at its ends. */
function plainSnippetText(text: string): string {
  return text.replace(/\*\*|__|~~|`/g, "");
}

/** The host's message hits as results, with the Markdown marks taken out of their snippets. */
export function hostMessageResults(hits: MessageSearchHit[]): MessageResult[] {
  return hits.map((hit) => {
    const inFeed = hit.threadSource === "feed";
    return {
      messageId: hit.messageId,
      threadId: hit.threadId,
      agentId: hit.agentId,
      inFeed,
      where: inFeed ? "Feed" : hit.threadTitle,
      role: hit.role,
      createdAt: hit.createdAt,
      snippet: hit.snippet.flatMap((part) => {
        const text = plainSnippetText(part.text);
        return text ? [{ text, match: part.match }] : [];
      }),
    };
  });
}

/** Loaded messages that matched `query` as results, for while the host has not answered. */
export function loadedMessageResults(matches: MessageMatch[], query: string): MessageResult[] {
  return matches.map(({ message, thread, agent, snippet }) => {
    const inFeed = !thread || !isListedThread(thread);
    return {
      messageId: message.id,
      threadId: message.threadId,
      agentId: agent?.id ?? thread?.agentId ?? null,
      inFeed,
      where: inFeed ? "Feed" : thread.title,
      role: message.role,
      createdAt: message.createdAt,
      snippet: matchParts(snippet, query),
    };
  });
}

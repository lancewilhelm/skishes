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

/** A pattern for each word of the query, so that a name can hold the words in any order. */
function wordPatterns(query: string): RegExp[] {
  return query.split(/\s+/u).filter(Boolean).map((word) => new RegExp(escapeRegExp(word), "iu"));
}

/** The earliest place in `text` that any of the words matches, or null when one of them is missing. */
function firstMatch(text: string, words: RegExp[]): { index: number; length: number } | null {
  let first: { index: number; length: number } | null = null;
  for (const word of words) {
    const hit = word.exec(text);
    if (!hit) return null;
    if (!first || hit.index < first.index) first = { index: hit.index, length: hit[0].length };
  }
  return first;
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
 * Search over what this tab has loaded, ignoring case. Every word of the query must match, in any
 * order: agents by name and preview, threads by title, loaded messages by their text, and loaded
 * apps by name and slug. An app's agent can match some of the words, but not all of them, so that
 * an agent's name alone does not list all its apps. Each section is newest first, apart from
 * agents, which keep the sidebar's order, and shows at most `limit`.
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
  const words = wordPatterns(input.query);
  if (words.length === 0) return { agents: [], threads: [], messages: [], apps: [] };
  const matches = (text: string) => words.every((word) => word.test(text));

  const agents = input.rows.filter((row) => matches(`${row.agent.name}\n${row.preview}`)).slice(0, limit);

  const newest = [...input.threads].sort((a, b) => b.updatedAt - a.updatedAt);
  const threads = newest.filter((thread) => isListedThread(thread) && !thread.temporary && matches(thread.title)).slice(0, limit);

  const threadsById = new Map(input.threads.map((thread) => [thread.id, thread]));
  const agentsById = new Map(input.rows.map((row) => [row.agent.id, row.agent]));
  const found: MessageMatch[] = [];
  for (const list of Object.values(input.messages)) {
    for (const message of list) {
      if (message.role === "card") continue;
      const text = previewText(message.text);
      const hit = firstMatch(text, words);
      if (!hit) continue;
      const thread = threadsById.get(message.threadId) ?? null;
      // Search leaves out a temporary chat, as the host's search does.
      if (thread?.temporary) continue;
      found.push({
        message,
        thread,
        agent: thread ? (agentsById.get(thread.agentId) ?? null) : null,
        snippet: snippetAround(text, hit.index, hit.length),
      });
    }
  }
  const messages = found.sort((a, b) => b.message.createdAt - a.message.createdAt).slice(0, limit);

  const apps = allAppsList(input.apps, input.rows.map((row) => row.agent))
    .filter(({ app, agent }) => {
      const own = `${app.name}\n${app.slug}`;
      return matches(`${own}\n${agent.name}`) && words.some((word) => word.test(own));
    })
    .slice(0, limit);

  return { agents, threads, messages, apps };
}

/** Splits `text` into the parts that match a word of `query`, ignoring case, and the parts between them. */
export function matchParts(text: string, query: string): TextPart[] {
  // The longest word goes first, so that "plan planner" marks all of "planner".
  const words = query.split(/\s+/u).filter(Boolean).sort((a, b) => b.length - a.length);
  if (words.length === 0) return [{ text, match: false }];
  const parts = text.split(new RegExp(`(${words.map(escapeRegExp).join("|")})`, "giu"));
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
  /** The agent that wrote the message, in a conversation that several agents share. */
  fromAgentId?: string;
  createdAt: number;
  snippet: TextPart[];
}

/** The agent whose avatar stands for a result, and who wrote the message. */
export function resultAuthor<T extends { id: string; name: string }>(result: MessageResult, agents: ReadonlyMap<string, T>): { agent: T | undefined; author: string } {
  const id = result.fromAgentId ?? result.agentId;
  const agent = id ? agents.get(id) : undefined;
  return { agent, author: result.role === "user" && !result.fromAgentId ? "You" : (agent?.name ?? "Skish") };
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
      ...(hit.fromAgentId ? { fromAgentId: hit.fromAgentId } : {}),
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
      ...(message.fromAgentId ? { fromAgentId: message.fromAgentId } : {}),
      createdAt: message.createdAt,
      snippet: matchParts(snippet, query),
    };
  });
}

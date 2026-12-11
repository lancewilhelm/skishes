/** What the main pane shows for the current agent. */
export type Page =
  | { kind: "feed" }
  | { kind: "threads" }
  | { kind: "thread"; threadId: string }
  | { kind: "new-thread" }
  | { kind: "apps" }
  | { kind: "app"; slug: string };

/** Where the person is: the current agent, and which of its pages is open. */
export interface View {
  agentId: string;
  page: Page;
}

export function feedView(agentId: string): View {
  return { agentId, page: { kind: "feed" } };
}

/**
 * The conversation that the composer sends to: the open thread, or the agent's feed once
 * its ID is known. Null on pages where sending starts a new thread.
 */
export function conversationId(view: View, feeds: Record<string, string>): string | null {
  if (view.page.kind === "thread") return view.page.threadId;
  if (view.page.kind === "feed") return feeds[view.agentId] ?? null;
  return null;
}

/** The path for a view. A view with no agent yet, before the first one is made, is the root. */
export function pathForView(view: View): string {
  if (!view.agentId && view.page.kind !== "thread") return "/";
  const agent = `/a/${encodeURIComponent(view.agentId)}`;
  switch (view.page.kind) {
    case "feed":
      return agent;
    case "threads":
      return `${agent}/threads`;
    case "new-thread":
      return `${agent}/new`;
    case "apps":
      return `${agent}/pages`;
    case "app":
      return `${agent}/pages/${encodeURIComponent(view.page.slug)}`;
    case "thread":
      return `/t/${encodeURIComponent(view.page.threadId)}`;
  }
}

/**
 * Reads a view from a path. A thread path does not name its agent, so the view keeps
 * `fallbackAgentId` until the thread loads. Any other path opens that agent's feed.
 */
export function viewFromPath(path: string, fallbackAgentId: string): View {
  const thread = /^\/t\/([^/]+)$/.exec(path);
  if (thread) return { agentId: fallbackAgentId, page: { kind: "thread", threadId: decodeURIComponent(thread[1]!) } };
  const agent = /^\/a\/([^/]+)(?:\/(threads|new|pages|apps)|\/(?:pages|apps)\/([^/]+))?$/.exec(path);
  if (!agent) return feedView(fallbackAgentId);
  const agentId = decodeURIComponent(agent[1]!);
  if (agent[3]) return { agentId, page: { kind: "app", slug: decodeURIComponent(agent[3]) } };
  if (agent[2] === "threads") return { agentId, page: { kind: "threads" } };
  if (agent[2] === "new") return { agentId, page: { kind: "new-thread" } };
  if (agent[2] === "pages" || agent[2] === "apps") return { agentId, page: { kind: "apps" } };
  return feedView(agentId);
}

/** Matches only links to saved pages on this Skishes host, including links saved before the rename. */
export function pageFromLink(href: string): { agentId: string; slug: string } | null {
  const match = /^\/a\/([a-z0-9][a-z0-9-]{0,62})\/(?:pages|apps)\/([a-z0-9][a-z0-9-]{0,39})$/.exec(href);
  if (!match) return null;
  return { agentId: match[1]!, slug: match[2]! };
}

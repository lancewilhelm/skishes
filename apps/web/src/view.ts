/** What the main pane shows for the current agent. */
export type Page =
  | { kind: "feed" }
  | { kind: "threads" }
  | { kind: "thread"; threadId: string }
  | { kind: "new-thread" }
  | { kind: "apps" }
  | { kind: "app"; slug: string }
  | { kind: "settings"; section: AgentSettingsSection | null }
  | { kind: "you" };

/** The parts of an agent's settings page that open as a page of their own. */
export type AgentSettingsSection = "memory" | "tasks" | "artifacts";

/** The title of each part of an agent's settings that opens as its own page. */
export const AGENT_SETTINGS_TITLES: Record<AgentSettingsSection, string> = {
  memory: "Memory",
  tasks: "Scheduled tasks",
  artifacts: "Artifacts",
};

const AGENT_SETTINGS_SECTIONS = Object.keys(AGENT_SETTINGS_TITLES) as AgentSettingsSection[];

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
  if (view.page.kind === "you") return "/you";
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
    case "settings":
      return view.page.section ? `${agent}/settings/${view.page.section}` : `${agent}/settings`;
    case "thread":
      return `/t/${encodeURIComponent(view.page.threadId)}`;
  }
}

/**
 * Reads a view from a path. A thread path does not name its agent, so the view keeps
 * `fallbackAgentId` until the thread loads, and the You page keeps it so that its way back
 * returns to that agent. Any other path opens that agent's feed.
 */
export function viewFromPath(path: string, fallbackAgentId: string): View {
  const thread = /^\/t\/([^/]+)$/.exec(path);
  if (thread) return { agentId: fallbackAgentId, page: { kind: "thread", threadId: decodeURIComponent(thread[1]!) } };
  if (path === "/you") return { agentId: fallbackAgentId, page: { kind: "you" } };
  const settings = /^\/a\/([^/]+)\/settings(?:\/([a-z]+))?$/.exec(path);
  if (settings) {
    const section = AGENT_SETTINGS_SECTIONS.find((item) => item === settings[2]) ?? null;
    return { agentId: decodeURIComponent(settings[1]!), page: { kind: "settings", section } };
  }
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

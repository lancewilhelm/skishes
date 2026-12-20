/** What the main pane shows for the current agent. */
export type Page =
  | { kind: "feed" }
  | { kind: "threads" }
  | { kind: "thread"; threadId: string }
  | { kind: "new-thread" }
  | { kind: "apps" }
  | { kind: "app"; slug: string }
  /** `task` is the scheduled task that the form under Scheduled tasks edits, or "new" for a new one. */
  | { kind: "settings"; section: AgentSettingsSection | null; task?: string }
  | { kind: "you" };

/** The parts of an agent's settings page that open as a page of their own. */
export type AgentSettingsSection = "memory" | "tasks" | "artifacts";

/** The title of each part of an agent's settings that opens as its own page. */
export const AGENT_SETTINGS_TITLES: Record<AgentSettingsSection, string> = {
  memory: "Memory",
  tasks: "Scheduled tasks",
  artifacts: "Artifacts",
};

/** The title of an agent's settings page, of one of its parts, or of the form for a scheduled task. */
export function agentSettingsTitle(page: Extract<Page, { kind: "settings" }>, settingsTitle: string): string {
  if (page.task) return page.task === "new" ? "New scheduled task" : "Edit scheduled task";
  return page.section ? AGENT_SETTINGS_TITLES[page.section] : settingsTitle;
}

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
      if (view.page.section === "tasks" && view.page.task) {
        return `${agent}/settings/tasks/${encodeURIComponent(view.page.task)}`;
      }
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
  const settings = /^\/a\/([^/]+)\/settings(?:\/([a-z]+)(?:\/([^/]+))?)?$/.exec(path);
  if (settings) {
    const agentId = decodeURIComponent(settings[1]!);
    if (settings[2] === "tasks" && settings[3]) {
      return { agentId, page: { kind: "settings", section: "tasks", task: decodeURIComponent(settings[3]) } };
    }
    const section = AGENT_SETTINGS_SECTIONS.find((item) => item === settings[2]) ?? null;
    return { agentId, page: { kind: "settings", section } };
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

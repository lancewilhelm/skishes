/**
 * Offers rarely used Skishes tools on request. Their definitions stay out of each request, and
 * the model loads a group with load_tools, which returns the definitions as a tool result, and
 * runs a loaded tool with use_tool. A result goes into the conversation like any other, so the
 * provider's cache of the request's start still applies; adding definitions to the request's
 * tool list partway through would make the provider read the whole conversation again.
 */

import frontendDesign from "../../guides/frontend-design/SKILL.md" with { type: "text" };

interface SkishesTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean };
  /**
   * A group that Skishes made for this tool at run time, such as one for each MCP connection.
   * Its summary must come from Skishes or the person, never from a server.
   */
  group?: { id: string; summary: string };
}

interface ToolGroup {
  id: string;
  /** What the group is for, as load_tools lists it. */
  summary: string;
  tools: readonly string[];
  /** Instructions that come with the group. A group with a guide and no tools is a guide. */
  guide?: string;
  /** For a guide, the tool that must be on for the guide to apply. */
  needs?: string;
}

export const HTML_WIDGET_GUIDE =
  "A widget is one self-contained .html file with inline CSS, inline JavaScript, and all of its data. Attach it with attach_file, and Skishes shows it inside the reply. " +
  "These rules are only for widgets in a reply. A saved page for the Pages tab (apps/<slug>/index.html) opens on its own and follows the page instructions instead. " +
  "The page cannot load anything from the network: no CDN scripts, no fetch, and no remote images or fonts. " +
  "Ordinary links to websites work and open in a new tab. " +
  "Skishes shows the page with no frame around it, so leave the html and body backgrounds transparent, add no outer card, border, or title banner, and use Skishes' colors: var(--skishes-text), --skishes-muted, --skishes-line, --skishes-surface, --skishes-accent, and --skishes-link. " +
  "Support light and dark themes with prefers-color-scheme, and describe what the page shows in your reply, because the CLI and messaging apps show only the text.";

/**
 * How to design a saved page: Skishes' limits for pages, then Anthropic's frontend-design skill
 * (Apache License 2.0, in guides/frontend-design with its license), unchanged.
 */
export const PAGE_DESIGN_GUIDE =
  "Skishes notes for saved pages. The guide after these notes is Anthropic's frontend-design skill. Follow it with these limits:\n" +
  "- The person's request is the brief. Choose the subject, audience, and direction yourself instead of stopping to confirm them, unless the request leaves you unable to start.\n" +
  "- The page is offline, so it cannot load web fonts. Choose type from system font stacks, such as ui-serif, Georgia, ui-rounded, ui-sans-serif, ui-monospace, and the widths and weights that they offer.\n" +
  "- Keep Skishes' neutral colors so that the page fits the light and dark themes: var(--skishes-bg) for the background, --skishes-surface, --skishes-text, --skishes-muted, and --skishes-line. " +
  "Choose the page's accent colors yourself, for both themes with prefers-color-scheme, and make text on them readable in both. Do not use --skishes-accent as a fill, because it matches the text color.\n" +
  "- Ordinary links to websites work and open in a new tab, so link each item to its source with <a href=\"https://...\">.\n" +
  "- Draw icons as inline SVG, because the page cannot load an icon library.\n" +
  "- You cannot take a screenshot of the page, so review your plan and code against the guide instead.\n\n" +
  frontendDesign;

const TOOL_GROUPS: readonly ToolGroup[] = [
  { id: "profile", summary: "read or change your own name, avatar, instructions, model, memory limits, and tools", tools: ["get_my_profile", "update_my_profile"] },
  { id: "coworkers", summary: "message the person's other agents, or start or suggest a group chat with several of them", tools: ["list_coworkers", "message_agent", "start_group", "suggest_group"] },
  { id: "threads", summary: "start a new thread with the person when they ask for one, such as to move a topic there, and link to it", tools: ["start_thread"] },
  { id: "images", summary: "generate or edit images", tools: ["image_generate"] },
  { id: "secrets", summary: "ask the person for API keys or passwords in a private card, and list saved secrets", tools: ["request_secret", "list_secrets"] },
  { id: "connections", summary: "set up Gmail, Google Calendar, or an MCP server, including one that you write", tools: ["gmail_setup_status", "gmail_start_connect", "mcp_connect", "mcp_add_server", "mcp_grant_tools"] },
  { id: "skill_editing", summary: "list, create, or change skills in the person's library, and turn them on or off for an agent", tools: ["skill_manage"] },
  {
    id: "manage_agents",
    summary: "create, change, and audit the person's other agents and their scheduled tasks",
    tools: [
      "list_agents",
      "get_agent",
      "create_agent",
      "update_agent",
      "fleet_list_tasks",
      "fleet_save_task",
      "fleet_delete_task",
      "fleet_list_threads",
      "fleet_search_conversations",
      "fleet_read_thread",
      "fleet_usage_summary",
      "fleet_get_memory",
    ],
  },
  { id: "page_design", summary: "how to design a saved page for the Pages tab; load it before you build or redesign one", tools: [], guide: PAGE_DESIGN_GUIDE },
  { id: "html_widget", summary: "how to build an interactive .html widget to attach to a reply with attach_file; load it before you build one", tools: [], guide: HTML_WIDGET_GUIDE, needs: "attach_file" },
];

/**
 * Shorter descriptions for tools whose situational instructions moved into a guide. The full
 * descriptions stay in Skishes' tool list for scripts and other clients, which have no load_tools.
 */
const DESCRIPTIONS_WITH_GUIDES: Readonly<Record<string, string>> = {
  attach_file:
    "Attach a workspace file to your reply so the person can preview or download it, such as a PDF, image, CSV, or report. " +
    "For something interactive, such as a chart, a filterable table, or a calculator, attach one self-contained .html widget, which Skishes shows inside the reply. " +
    "Load the html_widget guide with load_tools before you build one.",
};

export const LOAD_TOOLS = "load_tools";
export const USE_TOOL = "use_tool";

export interface ToolRoute {
  /** The Skishes tools to send as definitions, with load_tools and use_tool when they apply. */
  offered: SkishesTool[];
  /** The names of the enabled tools that the model loads on request. */
  routed: ReadonlySet<string>;
  /** What load_tools returns for these group IDs, or an error message. */
  load(args: Record<string, unknown>): { output: string; failed: boolean };
}

/** Splits an agent's enabled Skishes tools into the ones sent each time and the groups that it loads on request. */
export function routeTools(tools: readonly SkishesTool[]): ToolRoute {
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  const fixed = TOOL_GROUPS.flatMap((group) => {
    const members = group.tools.flatMap((name) => byName.get(name) ?? []);
    if (group.guide !== undefined ? group.needs !== undefined && !byName.has(group.needs) : members.length === 0) return [];
    return [{ group, members }];
  });
  // Groups that come with the tools, one for each MCP connection, after Skishes' own.
  const dynamic = new Map<string, { group: ToolGroup; members: SkishesTool[] }>();
  for (const tool of tools) {
    if (!tool.group || TOOL_GROUPS.some((group) => group.id === tool.group!.id)) continue;
    const entry = dynamic.get(tool.group.id) ?? { group: { id: tool.group.id, summary: tool.group.summary, tools: [] }, members: [] };
    entry.members.push(tool);
    dynamic.set(tool.group.id, entry);
  }
  const groups = [...fixed, ...dynamic.values()];
  const routed = new Set(groups.flatMap(({ members }) => members.map((tool) => tool.name)));
  if (groups.length === 0) return { offered: [...tools], routed, load: () => ({ output: "Error: No tools load on request here.", failed: true }) };
  const ids = groups.map(({ group }) => group.id);
  const offered: SkishesTool[] = [
    ...tools.filter((tool) => !routed.has(tool.name)).map((tool) => {
      const guided = groups.some(({ group }) => group.needs === tool.name) ? DESCRIPTIONS_WITH_GUIDES[tool.name] : undefined;
      return guided ? { ...tool, description: guided } : tool;
    }),
    {
      name: LOAD_TOOLS,
      description:
        "Load tools or guides that are not offered by default. It returns their definitions" +
        (routed.size ? ", and you run a loaded tool with use_tool" : "") +
        ". Available: " +
        groups.map(({ group }) => `${group.id} (${group.summary})`).join("; ") +
        ".",
      inputSchema: {
        type: "object",
        required: ["groups"],
        properties: { groups: { type: "array", items: { type: "string", enum: ids }, description: "The groups to load." } },
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true },
    },
    ...(routed.size
      ? [{
          name: USE_TOOL,
          description: "Run a tool that load_tools returned.",
          inputSchema: {
            type: "object",
            required: ["name", "arguments"],
            properties: {
              name: { type: "string", description: "The tool's name." },
              arguments: { type: "object", description: "The tool's arguments." },
            },
            additionalProperties: false,
          },
        }]
      : []),
  ];
  return {
    offered,
    routed,
    load(args) {
      const asked = Array.isArray(args.groups) ? args.groups.filter((id): id is string => typeof id === "string") : [];
      const unknown = asked.filter((id) => !ids.includes(id));
      if (asked.length === 0 || unknown.length > 0) {
        return { output: `Error: Name one or more groups: ${ids.join(", ")}.`, failed: true };
      }
      const loaded = groups.filter(({ group }) => asked.includes(group.id)).map(({ group, members }) => ({
        group: group.id,
        ...(group.guide ? { guide: group.guide } : {}),
        ...(members.length
          ? { tools: members.map((tool) => ({ name: tool.name, description: tool.description, parameters: tool.inputSchema })) }
          : {}),
      }));
      return { output: JSON.stringify({ loaded, ...(loaded.some((group) => group.tools) ? { run: "Call these with use_tool." } : {}) }), failed: false };
    },
  };
}

/**
 * The call that a use_tool call stands for: the named tool with its arguments. Other calls,
 * and a use_tool call that names no tool, stay as they are.
 */
export function unwrapUseTool<T extends { name: string; arguments: string }>(call: T): T {
  if (call.name !== USE_TOOL) return call;
  let args: unknown;
  try {
    args = JSON.parse(call.arguments);
  } catch {
    return call;
  }
  if (typeof args !== "object" || args === null) return call;
  const { name, arguments: inner } = args as { name?: unknown; arguments?: unknown };
  if (typeof name !== "string" || !name || name === USE_TOOL || name === LOAD_TOOLS) return call;
  const innerArgs = typeof inner === "string" ? inner : JSON.stringify(inner ?? {});
  return { ...call, name, arguments: innerArgs };
}

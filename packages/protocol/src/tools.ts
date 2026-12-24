/** Built-in Skishes tool capability IDs that can be enabled or restricted per agent. */
export type SkishesToolId =
  | "attach_file"
  | "reactions"
  | "image_generation"
  | "memory"
  | "skills"
  | "conversation_search"
  | "threads"
  | "scheduled_tasks"
  | "app_records"
  | "request_secret"
  | "ask_questions"
  | "integration_setup"
  | "self_profile"
  | "agent_messaging"
  | "manage_agents"
  | "gmail_read"
  | "gmail_write"
  | "calendar_read"
  | "calendar_write";

/**
 * The changes to its own scheduled tasks that an agent may make outside a chat with the person
 * without an approval card, each a separate opt-in that starts off. Everything else waits for
 * approval outside a chat. See docs/automations.md.
 */
export interface TaskPreauthorization {
  /** Pause or resume one of its own tasks, and change nothing else. */
  pauseResume: boolean;
  /** Change when a task runs, and nothing else, without running it more often. */
  changeTime: boolean;
  /** Create a one-time task at most 7 days ahead, with no script, on the agent's own provider, model, and fast mode. */
  oneTime: boolean;
}

export type TaskPreauthorizationId = keyof TaskPreauthorization;

/** The opt-ins in the order that the agent's Scheduled tasks settings list them, with their labels. */
export const TASK_PREAUTHORIZATIONS: readonly { id: TaskPreauthorizationId; label: string; description: string }[] = [
  { id: "pauseResume", label: "Pause or resume its tasks", description: "Changes nothing else about the task." },
  {
    id: "changeTime",
    label: "Move a task to another time",
    description: "Only when the task does not run more often, and changes nothing else.",
  },
  {
    id: "oneTime",
    label: "Add a one-time task up to 7 days ahead",
    description: "With no script, on this Skish's own provider, model, and fast mode.",
  },
];

export const NO_TASK_PREAUTHORIZATION: TaskPreauthorization = { pauseResume: false, changeTime: false, oneTime: false };

/** A Google service that a person can grant on their one Google connection. */
export type GoogleServiceId = "gmail" | "calendar";

/** The Google services that Skishes can use, in the order that settings list them. */
export const GOOGLE_SERVICES: readonly { id: GoogleServiceId; name: string }[] = [
  { id: "gmail", name: "Gmail" },
  { id: "calendar", name: "Google Calendar" },
];

export interface SkishesToolDefinition {
  id: SkishesToolId;
  name: string;
  description: string;
  /** The MCP tool names exposed on the Skishes MCP server when this capability is enabled. */
  mcpTools: readonly string[];
  /** Whether new agents have this capability enabled by default. */
  defaultEnabled: boolean;
  /** The Google service that this capability needs, such as "gmail". */
  integration?: GoogleServiceId;
}

/** Catalog of Skishes tools for agent turns and scheduled scripts. */
export const SKISHES_TOOL_CATALOG: readonly SkishesToolDefinition[] = [
  {
    id: "attach_file",
    name: "Attach files",
    description: "Attach generated PDFs, images, or other files from the Skish's workspace directly to replies.",
    mcpTools: ["attach_file"],
    defaultEnabled: true,
  },
  {
    id: "reactions",
    name: "Reactions",
    description:
      "React to your message with an emoji, such as 👍 for an acknowledgement or one that you added, sometimes in place of a short reply. Reactions show only in the Skishes app.",
    mcpTools: ["react"],
    defaultEnabled: true,
  },
  {
    id: "image_generation",
    name: "Image generation",
    description:
      "Generate and edit images with ChatGPT's GPT Image 2 model using the host's signed-in ChatGPT subscription.",
    mcpTools: ["image_generate"],
    defaultEnabled: true,
  },
  {
    id: "memory",
    name: "Memory",
    description: "Read and update the person's About you block, which all of their Skishes share, and this Skish's own Skish notes.",
    mcpTools: ["memory"],
    defaultEnabled: true,
  },
  {
    id: "skills",
    name: "Skills",
    description:
      "Load the skills that you turned on for this Skish when a task matches them, and create, edit, and turn on skills in your library. Skills that the Skish makes are turned on for it.",
    mcpTools: ["skill_view", "skill_manage"],
    defaultEnabled: true,
  },
  {
    id: "conversation_search",
    name: "Conversation search",
    description: "Search this Skish's past conversations with full-text search, and read a thread's messages, to recall earlier details.",
    mcpTools: ["conversation_search", "read_thread"],
    defaultEnabled: true,
  },
  {
    id: "threads",
    name: "Start threads",
    description:
      "Start a new thread with you when you ask for one, send the first message there, and link you to it.",
    mcpTools: ["start_thread"],
    defaultEnabled: true,
  },
  {
    id: "scheduled_tasks",
    name: "Scheduled tasks",
    description:
      "View, create, update, pause, or delete scheduled tasks that belong to this Skish. Changes apply at once in a chat with you, but new or changed instructions for a task wait for your approval after the chat has read outside content, such as an email. Elsewhere, such as in a scheduled run or a message from another Skish, they wait for your approval unless you allow them below.",
    mcpTools: [
      "list_scheduled_tasks",
      "save_scheduled_task",
      "delete_scheduled_task",
    ],
    defaultEnabled: true,
  },
  {
    id: "app_records",
    name: "Page data",
    description: "Read and change the records that this Skish's pages keep, such as the cards on a task board.",
    mcpTools: ["app_records_list", "app_records_put", "app_records_delete"],
    defaultEnabled: true,
  },
  {
    id: "request_secret",
    name: "Request secrets",
    description:
      "Show a private card to collect API keys or OAuth credentials straight into Skishes' local secret store without putting them in chat.",
    mcpTools: ["request_secret", "list_secrets"],
    defaultEnabled: true,
  },
  {
    id: "ask_questions",
    name: "Ask questions",
    description:
      "Ask you one to four short questions with choices above the message box, and wait for your answers before going on. Interactive chats only.",
    mcpTools: ["ask_questions"],
    defaultEnabled: true,
  },
  {
    id: "integration_setup",
    name: "Integration setup",
    description:
      "Help the person connect services such as Google Calendar and MCP servers, including MCP servers that the Skish writes. The person reviews each server and chooses which tools each Skish can use.",
    mcpTools: ["gmail_setup_status", "gmail_start_connect", "mcp_connect", "mcp_add_server", "mcp_grant_tools"],
    defaultEnabled: true,
  },
  {
    id: "self_profile",
    name: "Edit own profile",
    description:
      "Read and update this Skish's own name, avatar, instructions, default provider and model, memory limits, command networking, and tool permissions. Most changes apply immediately in chat. Turning on a tool or Internet for commands waits for your approval, and so do new instructions after the chat has read outside content, such as an email. In scheduled runs, every change waits.",
    mcpTools: ["get_my_profile", "update_my_profile"],
    defaultEnabled: true,
  },
  {
    id: "agent_messaging",
    name: "Message other Skishes",
    description:
      "List your other Skishes, message them to gather information or delegate bounded work, and start a group chat with several of them when you ask for one, or suggest one for you to start. Contacted Skishes keep their own permissions, can stay quiet when no reply is needed, propose memory changes for review, and surface approvals in this conversation.",
    mcpTools: ["list_coworkers", "message_agent", "start_group", "suggest_group"],
    defaultEnabled: true,
  },
  {
    id: "manage_agents",
    name: "Manage other Skishes",
    description:
      "List, inspect, create, and update your other Skishes and their scheduled tasks, and audit transcripts, routine token usage, and memory across your Skishes. Starts off for every Skish; enable it only for Skishes that should build or maintain your staff. Deleting Skishes is not allowed, and changes during scheduled runs wait for your approval.",
    mcpTools: [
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
    defaultEnabled: false,
  },
  {
    id: "gmail_read",
    name: "Gmail (read)",
    description: "Search and read messages, threads, and labels from your connected Gmail account (read-only).",
    mcpTools: ["gmail_search", "gmail_get_message", "gmail_get_thread", "gmail_list_labels"],
    defaultEnabled: false,
    integration: "gmail",
  },
  {
    id: "gmail_write",
    name: "Gmail (draft, label, send)",
    description:
      "Create Gmail drafts, modify labels, and send emails from your connected Gmail account. Sending mail and changing labels require your approval.",
    mcpTools: ["gmail_create_draft", "gmail_send_message", "gmail_modify_labels"],
    defaultEnabled: false,
    integration: "gmail",
  },
  {
    id: "calendar_read",
    name: "Google Calendar (read)",
    description: "List your calendars and read events from your connected Google Calendar (read-only).",
    mcpTools: ["calendar_list_calendars", "calendar_list_events", "calendar_get_event"],
    defaultEnabled: false,
    integration: "calendar",
  },
  {
    id: "calendar_write",
    name: "Google Calendar (propose changes)",
    description:
      "Propose new events, changes, and deletions on your connected Google Calendar. Every change waits for your approval.",
    mcpTools: ["calendar_create_event", "calendar_update_event", "calendar_delete_event"],
    defaultEnabled: false,
    integration: "calendar",
  },
];

const TOOL_IDS = new Set<string>(SKISHES_TOOL_CATALOG.map((tool) => tool.id));
const MCP_NAME_TO_ID = new Map<string, SkishesToolId>(
  SKISHES_TOOL_CATALOG.flatMap((tool) => tool.mcpTools.map((mcpName) => [mcpName, tool.id] as const)),
);

export function isSkishesToolId(value: unknown): value is SkishesToolId {
  return typeof value === "string" && TOOL_IDS.has(value);
}

/** Resolves an agent's per-tool overrides against Skishes' default tool catalog. */
export function resolveEnabledTools(
  overrides?: Partial<Record<SkishesToolId, boolean>>,
): Record<SkishesToolId, boolean> {
  const result = {} as Record<SkishesToolId, boolean>;
  for (const tool of SKISHES_TOOL_CATALOG) {
    result[tool.id] = overrides?.[tool.id] ?? tool.defaultEnabled;
  }
  return result;
}

/** Returns whether a specific MCP tool name is enabled given an agent's resolved tool map. */
export function isMcpToolEnabled(
  mcpToolName: string,
  tools: Partial<Record<SkishesToolId, boolean>>,
): boolean {
  const id = MCP_NAME_TO_ID.get(mcpToolName);
  if (!id) return false;
  const def = SKISHES_TOOL_CATALOG.find((t) => t.id === id)!;
  return tools[id] ?? def.defaultEnabled;
}

/** The tools of Skishes' own loop that a person can turn off for an agent. */
export type BuiltInToolId = "web" | "shell" | "files";

/** Which built-in tools an agent has. Each starts on. */
export type BuiltInTools = Record<BuiltInToolId, boolean>;

export const ALL_BUILT_IN_TOOLS: BuiltInTools = { web: true, shell: true, files: true };

/** The tool names that the model sees for each built-in tool. */
export const BUILT_IN_TOOL_NAMES: Record<BuiltInToolId, readonly string[]> = {
  web: ["web_search", "web_fetch"],
  shell: ["terminal"],
  files: ["read_file", "write_file", "patch", "search_files"],
};

const BUILT_IN_TOOL_BY_NAME = new Map<string, BuiltInToolId>(
  (Object.entries(BUILT_IN_TOOL_NAMES) as [BuiltInToolId, readonly string[]][]).flatMap(([id, names]) =>
    names.map((name) => [name, id] as const),
  ),
);

/** The built-in tool that a tool name belongs to, such as "shell" for "terminal", or null. */
export function builtInToolOf(name: string): BuiltInToolId | null {
  return BUILT_IN_TOOL_BY_NAME.get(name) ?? null;
}

export function isBuiltInToolId(value: unknown): value is BuiltInToolId {
  return value === "web" || value === "shell" || value === "files";
}

export interface BuiltInToolCapability {
  id: BuiltInToolId;
  name: string;
  description: string;
  /** The tool names that the model sees. */
  names?: readonly string[];
  status: "enabled" | "limited" | "off";
  statusLabel: string;
}

/** The loop's tools and their availability under the agent's access settings. */
export function builtInToolsForAgent(agent: {
  network: boolean;
  writableFolders: string[];
  readOnlyFolders?: string[];
  hostCommands?: boolean;
  builtInTools?: BuiltInTools;
}): BuiltInToolCapability[] {
  const on = agent.builtInTools ?? ALL_BUILT_IN_TOOLS;
  const extraFolders = agent.writableFolders.length;
  const readOnly = agent.readOnlyFolders?.length ?? 0;
  const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;
  const extras = [
    ...(extraFolders > 0 ? [plural(extraFolders, "extra writable folder")] : []),
    ...(readOnly > 0 ? [plural(readOnly, "read-only folder")] : []),
  ];
  const folderNote =
    extras.length > 0
      ? `Workspace, home folder, and ${extras.join(" and ")}.`
      : "Confined to this agent's workspace and home folder.";
  const shell = agent.hostCommands
    ? {
        description: agent.network
          ? "Runs commands directly on the host, with the host user's files and network. The host owner allowed this."
          : "Runs commands directly on the host, with the host user's files and no network. The host owner allowed this.",
        statusLabel: agent.network ? "On the host" : "On the host, offline",
      }
    : {
        description: agent.network
          ? "Runs commands in Skishes' sandbox with internet access. Packages that it installs stay in the agent's home folder."
          : "Runs commands in Skishes' sandbox with no internet access. Packages that it installs stay in the agent's home folder.",
        statusLabel: agent.network ? "Internet on" : "Offline only",
      };
  const capabilities: BuiltInToolCapability[] = [
    {
      id: "web",
      name: "Web search and page reading",
      description: "Sends search queries and page URLs to Exa. Works when the command sandbox is offline.",
      names: BUILT_IN_TOOL_NAMES.web,
      status: "enabled",
      statusLabel: "On",
    },
    {
      id: "shell",
      name: "Shell commands",
      description: shell.description,
      names: BUILT_IN_TOOL_NAMES.shell,
      status: agent.network ? "enabled" : "limited",
      statusLabel: shell.statusLabel,
    },
    {
      id: "files",
      name: "Workspace files",
      description: `Reads, writes, edits, and searches files. ${folderNote}`,
      names: BUILT_IN_TOOL_NAMES.files,
      status: "enabled",
      statusLabel: "On",
    },
  ];
  return capabilities.map((cap) => (on[cap.id] ? cap : { ...cap, status: "off", statusLabel: "Off" }));
}

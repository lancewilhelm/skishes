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
  | "check_ins"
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
export const TASK_PREAUTHORIZATIONS: readonly { id: TaskPreauthorizationId; label: string }[] = [
  { id: "pauseResume", label: "Pause or resume its tasks" },
  { id: "changeTime", label: "Move a task to another time, but not run it more often" },
  { id: "oneTime", label: "Add a one-time task up to 7 days ahead, without a script" },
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
    description: "Adds files from its workspace to replies.",
    mcpTools: ["attach_file"],
    defaultEnabled: true,
  },
  {
    id: "reactions",
    name: "Reactions",
    description: "Reacts to your messages with emoji.",
    mcpTools: ["react"],
    defaultEnabled: true,
  },
  {
    id: "image_generation",
    name: "Image generation",
    description: "Makes and edits images with your host's ChatGPT plan.",
    mcpTools: ["image_generate"],
    defaultEnabled: true,
  },
  {
    id: "memory",
    name: "Memory",
    description: "Reads and updates its notes and About you.",
    mcpTools: ["memory"],
    defaultEnabled: true,
  },
  {
    id: "skills",
    name: "Skills",
    description: "Uses, creates, and edits skills.",
    mcpTools: ["skill_view", "skill_manage"],
    defaultEnabled: true,
  },
  {
    id: "conversation_search",
    name: "Conversation search",
    description: "Searches its past conversations.",
    mcpTools: ["conversation_search", "read_thread"],
    defaultEnabled: true,
  },
  {
    id: "threads",
    name: "Start threads",
    description: "Starts a thread when you ask for one.",
    mcpTools: ["start_thread"],
    defaultEnabled: true,
  },
  {
    id: "scheduled_tasks",
    name: "Scheduled tasks",
    description: "Creates, changes, and deletes its own scheduled tasks.",
    mcpTools: [
      "list_scheduled_tasks",
      "save_scheduled_task",
      "delete_scheduled_task",
    ],
    defaultEnabled: true,
  },
  {
    id: "check_ins",
    name: "Check-ins",
    description: "Comes back to a chat on its own when you leave something open.",
    mcpTools: ["check_in"],
    defaultEnabled: true,
  },
  {
    id: "app_records",
    name: "Page data",
    description: "Reads and changes the records in its pages.",
    mcpTools: ["app_records_list", "app_records_put", "app_records_delete"],
    defaultEnabled: true,
  },
  {
    id: "request_secret",
    name: "Request secrets",
    description: "Asks for keys and passwords in a private card, outside the chat.",
    mcpTools: ["request_secret", "list_secrets"],
    defaultEnabled: true,
  },
  {
    id: "ask_questions",
    name: "Ask questions",
    description: "Asks you multiple-choice questions during a chat.",
    mcpTools: ["ask_questions"],
    defaultEnabled: true,
  },
  {
    id: "integration_setup",
    name: "Integration setup",
    description: "Helps you connect Google and MCP servers.",
    mcpTools: ["gmail_setup_status", "gmail_start_connect", "mcp_connect", "mcp_add_server", "mcp_grant_tools"],
    defaultEnabled: true,
  },
  {
    id: "self_profile",
    name: "Edit own profile",
    description: "Changes its own name, avatar, instructions, model, and permissions. New permissions wait for your approval.",
    mcpTools: ["get_my_profile", "update_my_profile"],
    defaultEnabled: true,
  },
  {
    id: "agent_messaging",
    name: "Message other Skishes",
    description: "Messages your other Skishes and starts groups with them.",
    mcpTools: ["list_coworkers", "message_agent", "start_group", "suggest_group"],
    defaultEnabled: true,
  },
  {
    id: "manage_agents",
    name: "Manage other Skishes",
    description: "Creates and changes your other Skishes, and reads their conversations and memory.",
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
    description: "Searches and reads your mail, and saves its attachments.",
    mcpTools: ["gmail_search", "gmail_get_message", "gmail_get_thread", "gmail_download_attachment", "gmail_list_labels"],
    defaultEnabled: false,
    integration: "gmail",
  },
  {
    id: "gmail_write",
    name: "Gmail (draft, label, send)",
    description: "Writes drafts. Sending always asks first; labeling asks unless you turn on automatic labeling.",
    mcpTools: ["gmail_create_draft", "gmail_send_message", "gmail_modify_labels"],
    defaultEnabled: false,
    integration: "gmail",
  },
  {
    id: "calendar_read",
    name: "Google Calendar (read)",
    description: "Reads your calendars and events.",
    mcpTools: ["calendar_list_calendars", "calendar_list_events", "calendar_get_event"],
    defaultEnabled: false,
    integration: "calendar",
  },
  {
    id: "calendar_write",
    name: "Google Calendar (propose changes)",
    description: "Changes ask first unless you allow automatic changes for events without guests.",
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
  shell: ["terminal", "background_process"],
  files: ["read_file", "write_file", "patch", "search_files"],
};

/** File tools that only a private Skish has, because it has no shell to delete and move files with. */
export const PRIVATE_FILE_TOOL_NAMES: readonly string[] = ["delete_file", "move_file"];

const BUILT_IN_TOOL_BY_NAME = new Map<string, BuiltInToolId>(
  (Object.entries(BUILT_IN_TOOL_NAMES) as [BuiltInToolId, readonly string[]][]).flatMap(([id, names]) =>
    [...names, ...(id === "files" ? PRIVATE_FILE_TOOL_NAMES : [])].map((name) => [name, id] as const),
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
  locked?: boolean;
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
      : "Workspace and home folder.";
  const shell = agent.hostCommands
    ? {
        description: agent.network
          ? "Runs commands directly on the host, with the host user's files and network."
          : "Runs commands directly on the host, with the host user's files.",
        statusLabel: agent.network ? "On the host" : "On the host, offline",
      }
    : {
        description: "Runs commands in Skishes' sandbox.",
        statusLabel: agent.network ? "Internet on" : "Offline only",
      };
  const capabilities: BuiltInToolCapability[] = [
    {
      id: "web",
      name: "Web search and page reading",
      description: "Sends search queries and page addresses to the host's web search provider, which is Exa or Firecrawl.",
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
      description: agent.locked ? "Text files that stay encrypted in the private space." : folderNote,
      names: agent.locked ? [...BUILT_IN_TOOL_NAMES.files, ...PRIVATE_FILE_TOOL_NAMES] : BUILT_IN_TOOL_NAMES.files,
      status: "enabled",
      statusLabel: "On",
    },
  ];
  // A command needs plain files on disk, so a private Skish never has the shell.
  return capabilities.filter((cap) => !(agent.locked && cap.id === "shell")).map((cap) => (on[cap.id] ? cap : { ...cap, status: "off", statusLabel: "Off" }));
}

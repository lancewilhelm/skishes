import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, resolve, sep } from "node:path";
import {
  formatScheduleSummary,
  isMcpToolEnabled,
  isMemoryBlock,
  type CreateScheduledTaskRequest,
  type MemoryBlock,
  type ScheduledTask,
  type SecretRequestField,
  type TaskSchedule,
  type UpdateScheduledTaskRequest,
} from "@staf/protocol";
import type { Agents } from "../agents.ts";
import { MAX_ATTACHMENT_BYTES } from "../attachments.ts";
import { ChatError, type ChatService } from "../chat.ts";
import { VERSION } from "../config.ts";
import type { MemoryBackend } from "../memory.ts";
import { UNTRUSTED_EMAIL_NOTICE, type GmailService } from "../plugins/gmail.ts";
import type { PendingRequestService } from "../requests.ts";
import type { Scheduler } from "../scheduler.ts";
import type { SecretStore } from "../secrets.ts";
import type { Store } from "../store.ts";
import type { RunContext, RunTokenStore } from "./tokens.ts";

const SUPPORTED_PROTOCOL_VERSIONS = new Set(["2025-06-18", "2025-03-26", "2024-11-05"]);
const DEFAULT_PROTOCOL_VERSION = "2024-11-05";

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string };
}

interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
  };
}

const SCHEDULE_SCHEMA = {
  oneOf: [
    {
      type: "object",
      required: ["type", "timeOfDay"],
      properties: {
        type: { const: "daily" },
        timeOfDay: {
          type: "string",
          description: '24-hour local time in HH:MM format, such as "05:30" or "18:00".',
        },
        weekdays: {
          type: "array",
          items: { type: "integer", minimum: 0, maximum: 6 },
          description: "Optional list of weekdays (0 = Sunday through 6 = Saturday). Omit for every day.",
        },
      },
      additionalProperties: false,
    },
    {
      type: "object",
      required: ["type", "everyMinutes"],
      properties: {
        type: { const: "interval" },
        everyMinutes: {
          type: "integer",
          minimum: 5,
          maximum: 10080,
          description: "Minutes between runs (5 to 10080).",
        },
      },
      additionalProperties: false,
    },
    {
      type: "object",
      required: ["type", "runAt"],
      properties: {
        type: { const: "once" },
        runAt: {
          description: 'When to run once, either an ISO-8601 date-time string (such as "2026-11-27T08:00:00-05:00") or a Unix timestamp in milliseconds.',
        },
      },
      additionalProperties: false,
    },
    {
      type: "object",
      required: ["type"],
      properties: {
        type: { const: "gmail_new_mail" },
        query: {
          type: "string",
          description: 'Optional Gmail search query filter, such as "from:school.org" or "-category:promotions".',
        },
        labelIds: {
          type: "array",
          items: { type: "string" },
          description: 'Optional Gmail label IDs to watch. Defaults to ["INBOX"].',
        },
      },
      additionalProperties: false,
    },
  ],
};

export const STAF_TOOLS: McpToolDefinition[] = [
  {
    name: "attach_file",
    description:
      "Attach a file from your workspace directly to your current reply so the person can preview or download it in Staf (for example, a generated PDF, image, CSV, or report).",
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      required: ["path"],
      properties: {
        path: {
          type: "string",
          description: "Path to the file inside your workspace (relative to your workspace root, or an absolute path inside it).",
        },
        name: {
          type: "string",
          description: "Optional display filename shown to the person. Defaults to the file's basename.",
        },
        mimeType: {
          type: "string",
          description: "Optional MIME type, such as application/pdf or image/png. Inferred from the filename if omitted.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "list_scheduled_tasks",
    description: "List all scheduled tasks that belong to this agent, including their schedules, status, and last run outcome.",
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "create_scheduled_task",
    description:
      "Create a new scheduled task for this agent. Scheduled tasks run on Codex or Claude (never Antigravity) and keep fast mode off by default.",
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      required: ["name", "prompt", "schedule"],
      properties: {
        name: { type: "string", description: "Short name for the task (up to 80 characters)." },
        prompt: { type: "string", description: "The prompt that runs each time the task fires." },
        schedule: SCHEDULE_SCHEMA,
        enabled: { type: "boolean", description: "Whether the task starts enabled. Defaults to true." },
        harness: {
          type: ["string", "null"],
          enum: ["codex", "claude", null],
          description: 'Optional provider override ("codex" or "claude"). Omit or pass null to use this agent\'s default harness.',
        },
        model: { type: ["string", "null"], description: "Optional model ID override, or null for the default." },
        effort: { type: ["string", "null"], description: "Optional reasoning level override, such as low or high." },
        fast: { type: "boolean", description: "Whether to use fast mode (costs more). Defaults to false." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "update_scheduled_task",
    description: "Update one of this agent's scheduled tasks, such as changing its schedule, prompt, or pausing and resuming it.",
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      required: ["taskId"],
      properties: {
        taskId: { type: "string", description: "The ID of the scheduled task to update." },
        name: { type: "string", description: "New short name for the task." },
        prompt: { type: "string", description: "New prompt for the task." },
        schedule: SCHEDULE_SCHEMA,
        enabled: { type: "boolean", description: "Set false to pause the task or true to resume it." },
        harness: {
          type: ["string", "null"],
          enum: ["codex", "claude", null],
          description: 'Optional provider override ("codex" or "claude"), or null to use the agent\'s default.',
        },
        model: { type: ["string", "null"], description: "Optional model ID override, or null for the default." },
        effort: { type: ["string", "null"], description: "Optional reasoning level override, or null for the default." },
        fast: { type: "boolean", description: "Whether to use fast mode." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "delete_scheduled_task",
    description: "Delete one of this agent's scheduled tasks by ID.",
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      required: ["taskId"],
      properties: {
        taskId: { type: "string", description: "The ID of the scheduled task to delete." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "conversation_search",
    description:
      "Search this agent's past conversations using full-text search to recall earlier discussions, facts, or decisions.",
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      required: ["query"],
      properties: {
        query: { type: "string", description: "Keywords or quoted phrases to search for." },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 25,
          description: "Maximum number of matching messages to return. Defaults to 10.",
        },
        excludeCurrentThread: {
          type: "boolean",
          description: "Set true to skip matches from the current thread. Defaults to false.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "memory",
    description:
      'Manage this agent\'s saved memory across conversations in two small blocks: "profile" (about the person: preferences, routines, people, places) and "notes" (agent operational notes: how tasks are done, where things live, lessons learned). In scheduled runs, changes are saved as proposals for the person to review.',
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      required: ["action"],
      properties: {
        action: {
          type: "string",
          enum: ["list", "add", "replace", "remove"],
          description: "What to do with saved memory.",
        },
        block: {
          type: "string",
          enum: ["notes", "profile"],
          description: 'Which memory block to target (required for add, replace, and remove; optional filter for list).',
        },
        text: {
          type: "string",
          description: "The concise entry text to save (required for add and replace).",
        },
        match: {
          type: "string",
          description: "Entry ID or a unique substring of the existing entry to update or remove (required for replace and remove).",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "feed_list",
    description:
      "Read recent items from the person's personal briefing feed (for example, email highlights, travel updates, packages, or reminders published by other agents for morning-intel).",
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        sinceHours: {
          type: "number",
          minimum: 1,
          maximum: 720,
          description: "Only return items created within the last N hours. Defaults to 48.",
        },
        category: {
          type: "string",
          description: 'Optional category filter such as "email", "travel", "package", "calendar", or "alert".',
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 100,
          description: "Maximum number of items to return. Defaults to 30.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "feed_publish",
    description:
      "Publish a concise item to the person's personal briefing feed so morning-intel and other agents can include it in briefings. Pass sourceRef (such as a Gmail message ID) to update rather than duplicate.",
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      required: ["title", "summary"],
      properties: {
        title: { type: "string", description: "Short headline (up to 140 characters)." },
        summary: { type: "string", description: "Concise 1–3 sentence summary of what matters." },
        category: {
          type: "string",
          description: 'Category label such as "email", "travel", "package", "bill", "calendar", or "alert". Defaults to "general".',
        },
        priority: {
          type: "string",
          enum: ["low", "normal", "high"],
          description: 'Item importance. Defaults to "normal".',
        },
        sourceUrl: { type: "string", description: "Optional https:// link to the original email or source." },
        sourceRef: {
          type: "string",
          description: 'Optional deduplication key such as "gmail:1a222e2e84e5e5c0". Re-publishing the same key updates the existing item.',
        },
        expiresInHours: {
          type: "number",
          minimum: 1,
          maximum: 720,
          description: "Optional number of hours after which this item automatically drops out of the feed (defaults to 72).",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "feed_dismiss",
    description: "Remove an item from the person's personal briefing feed by ID once it is no longer relevant.",
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: {
        id: { type: "string", description: "The feed item ID to remove." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "request_secret",
    description:
      "Ask the person for one or more secrets (such as an API key, OAuth client ID and secret, or password) in a private inline card. Values go straight into Staf's local host secret store and never appear in chat messages or model transcripts. Interactive chats only.",
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      required: ["title", "reason", "fields"],
      properties: {
        title: {
          type: "string",
          description: 'Short heading for the private card, such as "Gmail OAuth credentials".',
        },
        reason: {
          type: "string",
          description: "One or two plain sentences explaining why these values are needed.",
        },
        url: {
          type: "string",
          description: "Optional https:// URL to a setup or sign-in page, shown as a button on the card.",
        },
        fields: {
          type: "array",
          minItems: 1,
          maxItems: 8,
          description: "One entry per single-line input field. Never ask the person to combine two secrets into one field.",
          items: {
            type: "object",
            required: ["name", "label"],
            properties: {
              name: {
                type: "string",
                description: 'Machine identifier for this field in the result, such as "client_id".',
              },
              label: {
                type: "string",
                description: 'Human-readable field label shown to the person, such as "Google OAuth Client ID".',
              },
              placeholder: {
                type: "string",
                description: "Optional placeholder text.",
              },
              secret: {
                type: "boolean",
                description: "Defaults to true (masked password input). Set false for non-secret identifiers such as an email address or client ID.",
              },
              saveAs: {
                type: "string",
                description:
                  'Optional person-scoped key in Staf\'s secret store (such as "gmail.client_id" or "gmail.client_secret"). When set, Staf saves the value persistently across all of this person\'s agents; when omitted, Staf issues a short-lived one-use secretRef.',
              },
            },
            additionalProperties: false,
          },
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "list_secrets",
    description:
      "List the keys and labels of secrets currently saved in this person's Staf secret store. Never returns plaintext secret values.",
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "gmail_setup_status",
    description:
      "Check whether this person's Gmail integration has OAuth credentials saved and is connected, plus the exact OAuth callback URL to use during setup. Grants no access to email contents.",
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "gmail_start_connect",
    description:
      "Generate a fresh Google OAuth2 sign-in link so the person can connect their Gmail account to Staf after gmail.client_id and gmail.client_secret are saved.",
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "gmail_search",
    description:
      "Search messages in the person's connected Gmail account using Gmail search syntax (such as 'from:boss newer_than:7d' or 'is:unread label:inbox'). Returns headers and snippets.",
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Gmail search query, such as 'newer_than:2d' or 'from:newsletters@example.com'. Omit for recent messages.",
        },
        maxResults: {
          type: "integer",
          minimum: 1,
          maximum: 25,
          description: "Maximum number of messages to return (1 to 25). Defaults to 10.",
        },
        labelIds: {
          type: "array",
          items: { type: "string" },
          description: 'Optional Gmail label IDs to filter by, such as ["INBOX", "UNREAD"].',
        },
        includeSpamTrash: {
          type: "boolean",
          description: "Include Spam and Trash in results. Defaults to false.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "gmail_get_message",
    description: "Read the full headers, body text, and attachment metadata of one Gmail message by ID.",
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    inputSchema: {
      type: "object",
      required: ["messageId"],
      properties: {
        messageId: { type: "string", description: "The Gmail message ID." },
        maxBodyChars: {
          type: "integer",
          minimum: 200,
          maximum: 40000,
          description: "Maximum body characters to return. Defaults to 12000.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "gmail_get_thread",
    description: "Read all messages in a Gmail thread by thread ID.",
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    inputSchema: {
      type: "object",
      required: ["threadId"],
      properties: {
        threadId: { type: "string", description: "The Gmail thread ID." },
        maxBodyCharsPerMessage: {
          type: "integer",
          minimum: 200,
          maximum: 40000,
          description: "Maximum body characters per message. Defaults to 6000.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "gmail_list_labels",
    description: "List all Gmail labels in the connected account.",
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "gmail_create_draft",
    description:
      "Create a draft email in the person's Gmail account without sending it. Safe for preparing replies for review.",
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    inputSchema: {
      type: "object",
      required: ["to", "subject", "body"],
      properties: {
        to: { type: "string", description: "Recipient email address(es), comma-separated." },
        cc: { type: "string", description: "Optional CC address(es)." },
        bcc: { type: "string", description: "Optional BCC address(es)." },
        subject: { type: "string", description: "Email subject line." },
        body: { type: "string", description: "Plain-text email body." },
        replyToMessageId: {
          type: "string",
          description: "Optional Gmail message ID being replied to, so Gmail threads the draft properly.",
        },
        threadId: { type: "string", description: "Optional Gmail thread ID." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "gmail_send_message",
    description:
      "Send an email from the person's connected Gmail account. Always pauses for the person's explicit approval in an inline card before sending.",
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    inputSchema: {
      type: "object",
      required: ["to", "subject", "body"],
      properties: {
        to: { type: "string", description: "Recipient email address(es), comma-separated." },
        cc: { type: "string", description: "Optional CC address(es)." },
        bcc: { type: "string", description: "Optional BCC address(es)." },
        subject: { type: "string", description: "Email subject line." },
        body: { type: "string", description: "Plain-text email body." },
        replyToMessageId: {
          type: "string",
          description: "Optional Gmail message ID being replied to.",
        },
        threadId: { type: "string", description: "Optional Gmail thread ID." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "gmail_modify_labels",
    description:
      'Add or remove Gmail labels on one or more messages (for example, remove "INBOX" to archive or remove "UNREAD" to mark read). Always pauses for the person\'s approval before modifying mail.',
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    inputSchema: {
      type: "object",
      required: ["messageIds"],
      properties: {
        messageIds: {
          type: "array",
          minItems: 1,
          maxItems: 50,
          items: { type: "string" },
          description: "Gmail message IDs to update.",
        },
        addLabelIds: {
          type: "array",
          items: { type: "string" },
          description: "Label IDs to add.",
        },
        removeLabelIds: {
          type: "array",
          items: { type: "string" },
          description: 'Label IDs to remove, such as ["INBOX"] or ["UNREAD"].',
        },
      },
      additionalProperties: false,
    },
  },
];

export interface McpServerDeps {
  tokens: RunTokenStore;
  store: Store;
  agents: Agents;
  chat: ChatService;
  scheduler: Scheduler;
  memory: MemoryBackend;
  secrets: SecretStore;
  requests: PendingRequestService;
  gmail: GmailService;
}

export class McpAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "McpAuthError";
  }
}

class ToolInputError extends Error {}

export class McpServer {
  constructor(private readonly deps: McpServerDeps) {}

  /**
   * Handles one MCP JSON-RPC 2.0 message authenticated by a run token.
   * Returns `null` for notifications (which expect no JSON-RPC response),
   * or throws `McpAuthError` when the token is missing, revoked, or has no active run.
   */
  async handleMessage(token: string, raw: unknown): Promise<JsonRpcResponse | null> {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      return rpcError(null, -32600, "Invalid JSON-RPC request.");
    }
    const req = raw as JsonRpcRequest;
    const isNotification = req.id === undefined;
    const id = req.id ?? null;

    if (typeof req.method !== "string" || !req.method) {
      return isNotification ? null : rpcError(id, -32600, "Missing JSON-RPC method.");
    }

    const binding = this.deps.tokens.verifyHandshake(token);
    if (!binding) {
      throw new McpAuthError("Invalid or revoked Staf run token.");
    }

    if (req.method.startsWith("notifications/")) {
      return null;
    }

    switch (req.method) {
      case "initialize": {
        const requested = typeof req.params?.protocolVersion === "string" ? req.params.protocolVersion : "";
        const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.has(requested) ? requested : DEFAULT_PROTOCOL_VERSION;
        return rpcResult(id, {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "staf", version: VERSION },
        });
      }
      case "ping":
        return rpcResult(id, {});
      case "tools/list": {
        const agent = this.deps.agents.get(binding.agentId);
        const tools = agent
          ? STAF_TOOLS.filter((tool) => isMcpToolEnabled(tool.name, agent.tools))
          : [];
        return rpcResult(id, { tools });
      }
      case "tools/call": {
        const run = this.deps.tokens.verifyActiveRun(token);
        if (!run) {
          throw new McpAuthError("This Staf run is no longer active.");
        }
        return await this.handleToolCall(id, run, req.params);
      }
      default:
        return isNotification ? null : rpcError(id, -32601, `Method not found: ${req.method}`);
    }
  }

  private async handleToolCall(
    id: string | number | null,
    run: RunContext,
    params: Record<string, unknown> | undefined,
  ): Promise<JsonRpcResponse> {
    const name = typeof params?.name === "string" ? params.name : "";
    const args =
      typeof params?.arguments === "object" && params.arguments !== null && !Array.isArray(params.arguments)
        ? (params.arguments as Record<string, unknown>)
        : {};

    try {
      const known = STAF_TOOLS.some((tool) => tool.name === name);
      if (!known) return rpcError(id, -32602, `Unknown tool: ${name}`);
      const agent = this.deps.agents.get(run.agentId);
      if (!agent || !isMcpToolEnabled(name, agent.tools)) {
        return rpcResult(id, toolFailure(`The tool "${name}" is disabled for this agent.`));
      }
      switch (name) {
        case "attach_file":
          return rpcResult(id, toolSuccess(this.attachFile(run, args)));
        case "list_scheduled_tasks":
          return rpcResult(id, toolSuccess(this.listScheduledTasks(run)));
        case "create_scheduled_task":
          return rpcResult(id, toolSuccess(this.createScheduledTask(run, args)));
        case "update_scheduled_task":
          return rpcResult(id, toolSuccess(this.updateScheduledTask(run, args)));
        case "delete_scheduled_task":
          return rpcResult(id, toolSuccess(this.deleteScheduledTask(run, args)));
        case "conversation_search":
          return rpcResult(id, toolSuccess(this.conversationSearch(run, args)));
        case "memory":
          return rpcResult(id, toolSuccess(this.handleMemory(run, args)));
        case "feed_list":
          return rpcResult(id, toolSuccess(this.handleFeedList(args)));
        case "feed_publish":
          return rpcResult(id, toolSuccess(this.handleFeedPublish(run, args)));
        case "feed_dismiss":
          return rpcResult(id, toolSuccess(this.handleFeedDismiss(args)));
        case "request_secret":
          return rpcResult(id, toolSuccess(await this.handleRequestSecret(run, args)));
        case "list_secrets":
          return rpcResult(id, toolSuccess(this.handleListSecrets()));
        case "gmail_setup_status":
          return rpcResult(id, toolSuccess(this.handleGmailSetupStatus(run)));
        case "gmail_start_connect":
          return rpcResult(id, toolSuccess(this.handleGmailStartConnect()));
        case "gmail_search":
          return rpcResult(id, toolSuccess(await this.handleGmailSearch(args)));
        case "gmail_get_message":
          return rpcResult(id, toolSuccess(await this.handleGmailGetMessage(args)));
        case "gmail_get_thread":
          return rpcResult(id, toolSuccess(await this.handleGmailGetThread(args)));
        case "gmail_list_labels":
          return rpcResult(id, toolSuccess(await this.handleGmailListLabels()));
        case "gmail_create_draft":
          return rpcResult(id, toolSuccess(await this.handleGmailCreateDraft(args)));
        case "gmail_send_message":
          return rpcResult(id, toolSuccess(await this.handleGmailSendMessage(run, args)));
        case "gmail_modify_labels":
          return rpcResult(id, toolSuccess(await this.handleGmailModifyLabels(run, args)));
        default:
          return rpcError(id, -32602, `Unknown tool: ${name}`);
      }
    } catch (error) {
      if (error instanceof ToolInputError || error instanceof ChatError) {
        return rpcResult(id, toolFailure(error.message));
      }
      const message = error instanceof Error ? error.message : String(error);
      return rpcResult(id, toolFailure(message));
    }
  }

  private attachFile(run: RunContext, args: Record<string, unknown>): Record<string, unknown> {
    const rawPath = requireString(args.path, "Provide a file path inside your workspace.");
    const customName = optionalString(args.name, "name");
    const customMime = optionalString(args.mimeType, "mimeType");

    const agent = this.deps.agents.get(run.agentId);
    if (!agent) throw new ToolInputError(`The agent "${run.agentId}" no longer exists.`);

    const workspaceReal = realpathSync(agent.workspace);
    const candidate = resolve(workspaceReal, rawPath);
    if (!existsSync(candidate)) {
      throw new ToolInputError(`The file "${rawPath}" does not exist in your workspace.`);
    }
    const targetReal = realpathSync(candidate);
    if (targetReal !== workspaceReal && !targetReal.startsWith(workspaceReal + sep)) {
      throw new ToolInputError("You can only attach files that live inside your workspace.");
    }
    const stat = statSync(targetReal);
    if (!stat.isFile()) {
      throw new ToolInputError(`"${rawPath}" is not a regular file.`);
    }
    if (stat.size === 0) {
      throw new ToolInputError("The file is empty.");
    }
    if (stat.size > MAX_ATTACHMENT_BYTES) {
      throw new ToolInputError("Attachments must be 25 MB or smaller.");
    }

    const bytes = new Uint8Array(readFileSync(targetReal));
    const attachment = this.deps.chat.attachToMessage(run.threadId, run.messageId, {
      name: customName ?? basename(targetReal),
      mimeType: customMime ?? null,
      bytes,
    });
    return {
      attached: true,
      id: attachment.id,
      name: attachment.name,
      mimeType: attachment.mimeType,
      sizeBytes: attachment.sizeBytes,
    };
  }

  private listScheduledTasks(run: RunContext): Record<string, unknown> {
    const tasks = this.deps.scheduler.listTasks(run.agentId);
    return {
      tasks: tasks.map(formatTaskForTool),
    };
  }

  private createScheduledTask(run: RunContext, args: Record<string, unknown>): Record<string, unknown> {
    const name = requireString(args.name, "Give the scheduled task a name.");
    const prompt = requireString(args.prompt, "Write a prompt for the scheduled task.");
    if (args.schedule === undefined) {
      throw new ToolInputError("Include a schedule for the task.");
    }
    const schedule = parseToolSchedule(args.schedule);
    const enabled = optionalBoolean(args.enabled, "enabled");
    const harness = optionalNullableString(args.harness, "harness");
    const model = optionalNullableString(args.model, "model");
    const effort = optionalEffort(args.effort);
    const fast = optionalBoolean(args.fast, "fast");

    const input: CreateScheduledTaskRequest = {
      name,
      prompt,
      schedule,
      ...(enabled !== undefined ? { enabled } : {}),
      ...(harness !== undefined ? { harness } : {}),
      ...(model !== undefined ? { model } : {}),
      ...(effort !== undefined ? { effort } : {}),
      ...(fast !== undefined ? { fast } : {}),
    };
    const task = this.deps.scheduler.createTask(run.agentId, input);
    return { task: formatTaskForTool(task) };
  }

  private updateScheduledTask(run: RunContext, args: Record<string, unknown>): Record<string, unknown> {
    const taskId = requireString(args.taskId, "Provide the taskId of the scheduled task to update.");
    const existing = this.deps.store.getScheduledTask(taskId);
    if (!existing || existing.agentId !== run.agentId) {
      throw new ToolInputError("That scheduled task does not exist for this agent.");
    }

    const patch: UpdateScheduledTaskRequest = {};
    if (args.name !== undefined) patch.name = requireString(args.name, "The task name must be non-empty text.");
    if (args.prompt !== undefined) patch.prompt = requireString(args.prompt, "The task prompt must be non-empty text.");
    if (args.schedule !== undefined) patch.schedule = parseToolSchedule(args.schedule);
    const enabled = optionalBoolean(args.enabled, "enabled");
    if (enabled !== undefined) patch.enabled = enabled;
    const harness = optionalNullableString(args.harness, "harness");
    if (harness !== undefined) patch.harness = harness;
    const model = optionalNullableString(args.model, "model");
    if (model !== undefined) patch.model = model;
    const effort = optionalEffort(args.effort);
    if (effort !== undefined) patch.effort = effort;
    const fast = optionalBoolean(args.fast, "fast");
    if (fast !== undefined) patch.fast = fast;

    const updated = this.deps.scheduler.updateTask(taskId, patch);
    return { task: formatTaskForTool(updated) };
  }

  private deleteScheduledTask(run: RunContext, args: Record<string, unknown>): Record<string, unknown> {
    const taskId = requireString(args.taskId, "Provide the taskId of the scheduled task to delete.");
    const existing = this.deps.store.getScheduledTask(taskId);
    if (!existing || existing.agentId !== run.agentId) {
      throw new ToolInputError("That scheduled task does not exist for this agent.");
    }
    this.deps.scheduler.deleteTask(taskId);
    return { deleted: true, taskId };
  }

  private conversationSearch(run: RunContext, args: Record<string, unknown>): Record<string, unknown> {
    const query = requireString(args.query, "Provide a search query.");
    let limit = 10;
    if (args.limit !== undefined) {
      if (typeof args.limit !== "number" || !Number.isInteger(args.limit) || args.limit < 1 || args.limit > 25) {
        throw new ToolInputError("limit must be an integer between 1 and 25.");
      }
      limit = args.limit;
    }
    const excludeCurrentThread = optionalBoolean(args.excludeCurrentThread, "excludeCurrentThread") ?? false;
    const results = this.deps.store.searchMessages(run.agentId, query, {
      limit,
      ...(excludeCurrentThread ? { excludeThreadId: run.threadId } : {}),
    });
    return {
      query,
      count: results.length,
      results: results.map((hit) => ({
        threadId: hit.threadId,
        threadTitle: hit.threadTitle,
        threadSource: hit.threadSource,
        messageId: hit.messageId,
        role: hit.role,
        createdAt: hit.createdAt,
        createdAtIso: new Date(hit.createdAt).toISOString(),
        snippet: hit.snippet,
      })),
    };
  }

  private handleMemory(run: RunContext, args: Record<string, unknown>): Record<string, unknown> {
    const action = args.action;
    if (action !== "list" && action !== "add" && action !== "replace" && action !== "remove") {
      throw new ToolInputError('action must be "list", "add", "replace", or "remove".');
    }
    let block: MemoryBlock | undefined;
    if (args.block !== undefined) {
      if (!isMemoryBlock(args.block)) {
        throw new ToolInputError('block must be "notes" or "profile".');
      }
      block = args.block;
    }
    const text = optionalString(args.text, "text");
    const match = optionalString(args.match, "match");
    return this.deps.memory.applyToolCall(run, {
      action,
      ...(block ? { block } : {}),
      ...(text !== undefined ? { text } : {}),
      ...(match !== undefined ? { match } : {}),
    });
  }

  private async handleRequestSecret(
    run: RunContext,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const title = requireString(args.title, "Give the secret request a title.");
    const reason = requireString(args.reason, "Explain why this secret is needed.");
    const url = optionalString(args.url, "url");
    if (!Array.isArray(args.fields) || args.fields.length === 0) {
      throw new ToolInputError("Include at least one field in fields.");
    }
    const fields: SecretRequestField[] = args.fields.map((item, idx) => {
      if (typeof item !== "object" || item === null || Array.isArray(item)) {
        throw new ToolInputError(`fields[${idx}] must be an object.`);
      }
      const obj = item as Record<string, unknown>;
      const name = requireString(obj.name, `fields[${idx}].name must be a non-empty string.`);
      const label = requireString(obj.label, `fields[${idx}].label must be a non-empty string.`);
      const placeholder = optionalString(obj.placeholder, `fields[${idx}].placeholder`);
      const secret = optionalBoolean(obj.secret, `fields[${idx}].secret`) ?? true;
      const saveAs = optionalString(obj.saveAs, `fields[${idx}].saveAs`);
      return {
        name,
        label,
        ...(placeholder ? { placeholder } : {}),
        secret,
        ...(saveAs ? { saveAs } : {}),
      };
    });

    const outcome = await this.deps.requests.requestSecret(run, {
      title,
      reason,
      ...(url ? { url } : {}),
      fields,
    });
    return outcome as unknown as Record<string, unknown>;
  }

  private handleListSecrets(): Record<string, unknown> {
    return {
      secrets: this.deps.secrets.listSummaries(),
    };
  }

  private handleGmailSetupStatus(run: RunContext): Record<string, unknown> {
    const status = this.deps.gmail.getStatus();
    const agent = this.deps.agents.get(run.agentId);
    const agentAccess = {
      read: agent?.tools.gmail_read ?? false,
      write: agent?.tools.gmail_write ?? false,
    };
    let setupNote =
      "Create a Desktop app (recommended for localhost) or Web application OAuth 2.0 Client ID in Google Cloud Console with the Gmail API enabled, collect gmail.client_id and gmail.client_secret via request_secret, then call gmail_start_connect.";
    if (status.connected && !agentAccess.read && !agentAccess.write) {
      setupNote =
        "Gmail is connected for this account, but Gmail tools are currently turned off for this agent. Ask the person to enable Gmail (read) or Gmail (draft, label, send) in Settings → Integrations or in this agent's Tools tab.";
    } else if (status.connected) {
      setupNote = "Gmail is connected and enabled for this agent.";
    }
    return {
      ...status,
      agentAccess,
      secretKeys: {
        clientId: "gmail.client_id",
        clientSecret: "gmail.client_secret",
      },
      setupNote,
    };
  }

  private handleFeedList(args: Record<string, unknown>): Record<string, unknown> {
    let sinceHours = 48;
    if (args.sinceHours !== undefined) {
      if (typeof args.sinceHours !== "number" || !Number.isFinite(args.sinceHours) || args.sinceHours < 1 || args.sinceHours > 720) {
        throw new ToolInputError("sinceHours must be a number between 1 and 720.");
      }
      sinceHours = args.sinceHours;
    }
    let limit = 30;
    if (args.limit !== undefined) {
      if (typeof args.limit !== "number" || !Number.isInteger(args.limit) || args.limit < 1 || args.limit > 100) {
        throw new ToolInputError("limit must be an integer between 1 and 100.");
      }
      limit = args.limit;
    }
    const category = optionalString(args.category, "category");
    const sinceMs = Date.now() - sinceHours * 3_600_000;
    const items = this.deps.store.listFeedItems({
      sinceMs,
      ...(category ? { category } : {}),
      limit,
    });
    return {
      count: items.length,
      sinceHours,
      items: items.map((item) => ({
        ...item,
        createdAtIso: new Date(item.createdAt).toISOString(),
        ...(item.expiresAt ? { expiresAtIso: new Date(item.expiresAt).toISOString() } : {}),
      })),
    };
  }

  private handleFeedPublish(run: RunContext, args: Record<string, unknown>): Record<string, unknown> {
    const title = requireString(args.title, "Give the feed item a title.");
    if (title.length > 140) throw new ToolInputError("Keep feed item titles under 140 characters.");
    const summary = requireString(args.summary, "Include a short summary for the feed item.");
    if (summary.length > 1200) throw new ToolInputError("Keep feed item summaries under 1200 characters.");
    const category = optionalString(args.category, "category") ?? "general";
    if (category.length > 32) throw new ToolInputError("Keep category names under 32 characters.");

    let priority: "low" | "normal" | "high" = "normal";
    if (args.priority !== undefined) {
      if (args.priority !== "low" && args.priority !== "normal" && args.priority !== "high") {
        throw new ToolInputError('priority must be "low", "normal", or "high".');
      }
      priority = args.priority;
    }

    const sourceUrl = optionalString(args.sourceUrl, "sourceUrl");
    if (sourceUrl) {
      let parsed: URL;
      try {
        parsed = new URL(sourceUrl);
      } catch {
        throw new ToolInputError("sourceUrl must be a valid https:// URL.");
      }
      if (parsed.protocol !== "https:") {
        throw new ToolInputError("sourceUrl must use https://.");
      }
    }
    const sourceRef = optionalString(args.sourceRef, "sourceRef");

    let expiresInHours = 72;
    if (args.expiresInHours !== undefined) {
      if (
        typeof args.expiresInHours !== "number" ||
        !Number.isFinite(args.expiresInHours) ||
        args.expiresInHours < 1 ||
        args.expiresInHours > 720
      ) {
        throw new ToolInputError("expiresInHours must be a number between 1 and 720.");
      }
      expiresInHours = args.expiresInHours;
    }

    const now = Date.now();
    const item = this.deps.store.createFeedItem(
      {
        agentId: run.agentId,
        category,
        title,
        summary,
        priority,
        sourceUrl: sourceUrl ?? null,
        sourceRef: sourceRef ?? null,
        threadId: run.threadId,
        expiresAt: now + Math.round(expiresInHours * 3_600_000),
      },
      undefined,
      now,
    );
    return { published: true, item };
  }

  private handleFeedDismiss(args: Record<string, unknown>): Record<string, unknown> {
    const id = requireString(args.id, "Provide the feed item ID to dismiss.");
    const removed = this.deps.store.deleteFeedItem(id);
    if (!removed) throw new ToolInputError("That feed item does not exist.");
    return { dismissed: true, id };
  }

  private handleGmailStartConnect(): Record<string, unknown> {
    const started = this.deps.gmail.startConnect();
    return {
      url: started.url,
      redirectUri: started.redirectUri,
      note: "Share this link with the person so they can authorize Gmail in their browser. Once they finish, Gmail is connected across all agents that have Gmail tools enabled.",
    };
  }

  private async handleGmailSearch(args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const query = optionalString(args.query, "query");
    let maxResults = 10;
    if (args.maxResults !== undefined) {
      if (typeof args.maxResults !== "number" || !Number.isInteger(args.maxResults) || args.maxResults < 1 || args.maxResults > 25) {
        throw new ToolInputError("maxResults must be an integer between 1 and 25.");
      }
      maxResults = args.maxResults;
    }
    const labelIds = optionalStringArray(args.labelIds, "labelIds");
    const includeSpamTrash = optionalBoolean(args.includeSpamTrash, "includeSpamTrash") ?? false;
    const result = await this.deps.gmail.searchMessages({
      ...(query ? { query } : {}),
      maxResults,
      ...(labelIds ? { labelIds } : {}),
      includeSpamTrash,
    });
    return {
      _untrustedExternalContent: UNTRUSTED_EMAIL_NOTICE,
      query: query ?? "",
      count: result.messages.length,
      resultSizeEstimate: result.resultSizeEstimate,
      messages: result.messages,
    };
  }

  private async handleGmailGetMessage(args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const messageId = requireString(args.messageId, "Provide a Gmail messageId.");
    let maxBodyChars = 12_000;
    if (args.maxBodyChars !== undefined) {
      if (typeof args.maxBodyChars !== "number" || !Number.isInteger(args.maxBodyChars) || args.maxBodyChars < 200 || args.maxBodyChars > 40_000) {
        throw new ToolInputError("maxBodyChars must be an integer between 200 and 40000.");
      }
      maxBodyChars = args.maxBodyChars;
    }
    const message = await this.deps.gmail.getMessage(messageId, maxBodyChars);
    return {
      _untrustedExternalContent: UNTRUSTED_EMAIL_NOTICE,
      message,
    };
  }

  private async handleGmailGetThread(args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const threadId = requireString(args.threadId, "Provide a Gmail threadId.");
    let maxBodyCharsPerMessage = 6000;
    if (args.maxBodyCharsPerMessage !== undefined) {
      if (
        typeof args.maxBodyCharsPerMessage !== "number" ||
        !Number.isInteger(args.maxBodyCharsPerMessage) ||
        args.maxBodyCharsPerMessage < 200 ||
        args.maxBodyCharsPerMessage > 40_000
      ) {
        throw new ToolInputError("maxBodyCharsPerMessage must be an integer between 200 and 40000.");
      }
      maxBodyCharsPerMessage = args.maxBodyCharsPerMessage;
    }
    const thread = await this.deps.gmail.getThread(threadId, maxBodyCharsPerMessage);
    return {
      _untrustedExternalContent: UNTRUSTED_EMAIL_NOTICE,
      ...thread,
    };
  }

  private async handleGmailListLabels(): Promise<Record<string, unknown>> {
    const labels = await this.deps.gmail.listLabels();
    return { count: labels.length, labels };
  }

  private async handleGmailCreateDraft(args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const to = requireString(args.to, "Provide a recipient in to.");
    const subject = requireString(args.subject, "Provide an email subject.");
    const body = typeof args.body === "string" ? args.body : "";
    if (!body.trim()) throw new ToolInputError("Provide a non-empty email body.");
    const cc = optionalString(args.cc, "cc");
    const bcc = optionalString(args.bcc, "bcc");
    const replyToMessageId = optionalString(args.replyToMessageId, "replyToMessageId");
    const threadId = optionalString(args.threadId, "threadId");

    const draft = await this.deps.gmail.createDraft({
      to,
      subject,
      body,
      ...(cc ? { cc } : {}),
      ...(bcc ? { bcc } : {}),
      ...(replyToMessageId ? { replyToMessageId } : {}),
      ...(threadId ? { threadId } : {}),
    });
    return { created: true, ...draft };
  }

  private async handleGmailSendMessage(
    run: RunContext,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const to = requireString(args.to, "Provide a recipient in to.");
    const subject = requireString(args.subject, "Provide an email subject.");
    const body = typeof args.body === "string" ? args.body : "";
    if (!body.trim()) throw new ToolInputError("Provide a non-empty email body.");
    const cc = optionalString(args.cc, "cc");
    const bcc = optionalString(args.bcc, "bcc");
    const replyToMessageId = optionalString(args.replyToMessageId, "replyToMessageId");
    const threadId = optionalString(args.threadId, "threadId");

    const status = this.deps.gmail.getStatus();
    if (!status.connected) {
      throw new ToolInputError(
        "Gmail is not connected yet. Connect Gmail in Settings → Integrations before sending mail.",
      );
    }

    const previewBody = body.length > 2000 ? `${body.slice(0, 2000)}\n… [truncated in preview]` : body;
    const details = [
      ...(status.email ? [{ label: "From", value: status.email }] : []),
      { label: "To", value: to },
      ...(cc ? [{ label: "Cc", value: cc }] : []),
      ...(bcc ? [{ label: "Bcc", value: bcc }] : []),
      { label: "Subject", value: subject },
      { label: "Message", value: previewBody },
    ];

    const decision = await this.deps.requests.requestApproval(run, {
      toolName: "gmail_send_message",
      title: "Send email",
      summary: `Send an email to ${to} via Gmail.`,
      details,
    });
    if (decision.decision !== "approved") {
      return {
        sent: false,
        approved: false,
        decision: decision.decision,
        reason: decision.note ?? "The person did not approve sending this email.",
      };
    }

    const sent = await this.deps.gmail.sendMessage({
      to,
      subject,
      body,
      ...(cc ? { cc } : {}),
      ...(bcc ? { bcc } : {}),
      ...(replyToMessageId ? { replyToMessageId } : {}),
      ...(threadId ? { threadId } : {}),
    });
    return { sent: true, approved: true, ...sent };
  }

  private async handleGmailModifyLabels(
    run: RunContext,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const messageIds = optionalStringArray(args.messageIds, "messageIds");
    if (!messageIds || messageIds.length === 0) {
      throw new ToolInputError("Provide at least one Gmail messageId in messageIds.");
    }
    if (messageIds.length > 50) {
      throw new ToolInputError("You can modify at most 50 messages at once.");
    }
    const addLabelIds = optionalStringArray(args.addLabelIds, "addLabelIds") ?? [];
    const removeLabelIds = optionalStringArray(args.removeLabelIds, "removeLabelIds") ?? [];
    if (addLabelIds.length === 0 && removeLabelIds.length === 0) {
      throw new ToolInputError("Specify at least one label in addLabelIds or removeLabelIds.");
    }

    const status = this.deps.gmail.getStatus();
    if (!status.connected) {
      throw new ToolInputError("Gmail is not connected yet. Connect Gmail in Settings → Integrations first.");
    }

    const details = [
      { label: "Messages", value: `${messageIds.length} message${messageIds.length === 1 ? "" : "s"}` },
      ...(addLabelIds.length > 0 ? [{ label: "Add labels", value: addLabelIds.join(", ") }] : []),
      ...(removeLabelIds.length > 0 ? [{ label: "Remove labels", value: removeLabelIds.join(", ") }] : []),
    ];

    const decision = await this.deps.requests.requestApproval(run, {
      toolName: "gmail_modify_labels",
      title: "Update Gmail labels",
      summary: `Modify labels on ${messageIds.length} Gmail message${messageIds.length === 1 ? "" : "s"}.`,
      details,
    });
    if (decision.decision !== "approved") {
      return {
        modified: false,
        approved: false,
        decision: decision.decision,
        reason: decision.note ?? "The person did not approve modifying these Gmail labels.",
      };
    }

    const result = await this.deps.gmail.modifyLabels({
      messageIds,
      addLabelIds,
      removeLabelIds,
    });
    return { modified: true, approved: true, ...result };
  }
}

function formatTaskForTool(task: ScheduledTask): Record<string, unknown> {
  return {
    id: task.id,
    name: task.name,
    prompt: task.prompt,
    schedule: task.schedule,
    scheduleSummary: formatScheduleSummary(task.schedule),
    enabled: task.enabled,
    harness: task.harness,
    model: task.model,
    effort: task.effort,
    fast: task.fast,
    nextRunAt: task.nextRunAt,
    nextRunAtIso: task.nextRunAt ? new Date(task.nextRunAt).toISOString() : null,
    lastRunAt: task.lastRunAt,
    lastRunAtIso: task.lastRunAt ? new Date(task.lastRunAt).toISOString() : null,
    lastRunStatus: task.lastRunStatus,
    lastRunError: task.lastRunError,
  };
}

/** Accepts ISO-8601 strings as well as Unix timestamps for `once.runAt`. */
function parseToolSchedule(raw: unknown): TaskSchedule {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new ToolInputError("The schedule must be an object.");
  }
  const data = raw as Record<string, unknown>;
  if (data.type === "once" && typeof data.runAt === "string") {
    const parsed = Date.parse(data.runAt);
    if (!Number.isFinite(parsed)) {
      throw new ToolInputError(`"${data.runAt}" is not a valid date and time.`);
    }
    return { type: "once", runAt: parsed };
  }
  return data as unknown as TaskSchedule;
}

function requireString(value: unknown, message: string): string {
  if (typeof value !== "string" || !value.trim()) throw new ToolInputError(message);
  return value.trim();
}

function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !value.trim()) {
    throw new ToolInputError(`${field} must be a non-empty string.`);
  }
  return value.trim();
}

function optionalNullableString(value: unknown, field: string): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value === "string" && value.trim()) return value.trim();
  throw new ToolInputError(`${field} must be a non-empty string or null.`);
}

function optionalEffort(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value === "string" && /^[a-z]{1,16}$/.test(value)) return value;
  throw new ToolInputError('effort must be a word such as "low" or "high", or null.');
}

function optionalBoolean(value: unknown, field: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "boolean") return value;
  throw new ToolInputError(`${field} must be true or false.`);
}

function optionalStringArray(value: unknown, field: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || !item.trim())) {
    throw new ToolInputError(`${field} must be an array of non-empty strings.`);
  }
  return (value as string[]).map((item) => item.trim());
}

function rpcResult(id: string | number | null, result: unknown): JsonRpcResponse {
  return { jsonrpc: "2.0", id, result };
}

function rpcError(id: string | number | null, code: number, message: string): JsonRpcResponse {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

function toolSuccess(data: Record<string, unknown>): Record<string, unknown> {
  return {
    content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
    isError: false,
  };
}

function toolFailure(message: string): Record<string, unknown> {
  return {
    content: [{ type: "text", text: message }],
    isError: true,
  };
}

// Types shared by the Skishes host, the web app, and the CLI.
// Keep this file free of Bun, Node, and DOM-specific imports.

import type { AppPermissions } from "./app-records.ts";
import type { AgentAvatar } from "./avatar.ts";
import type { PasscodeStrength } from "./passcode.ts";
import type { Palette } from "./palette.ts";
import type { LocalSpeechVoice, SpeechEngine, VoiceInterruption } from "./preferences.ts";
import type { MessageReaction } from "./reactions.ts";
import type { SkillScan } from "./skills.ts";
import type { BuiltInTools, GoogleServiceId, SkishesToolId, TaskPreauthorization } from "./tools.ts";

export type ThreadStatus = "idle" | "running";

/** A messaging app that an agent can have its own bot in. */
export type MessagingPlatform = "discord" | "slack";

/**
 * How a thread started: the agent's feed, a person's chat in Skishes, a scheduled task run, or a
 * direct message to the agent's Discord or Slack bot. Each agent has one feed per person: its
 * ongoing conversation, which also collects report cards and notices about new bot threads.
 */
export type ThreadSource = "feed" | "chat" | "schedule" | "agent" | "group" | MessagingPlatform;

export interface ThreadSummary {
  id: string;
  title: string;
  agentId: string;
  /** The provider that answers in this thread, such as "chatgpt". It can change during the conversation. */
  harness: string;
  /** Model that the thread asks for, or null for the harness's default. */
  model: string | null;
  /** Reasoning level, such as "high", or null for the model's default. */
  effort: string | null;
  /** Whether answers use the harness's faster, more expensive mode. */
  fast: boolean;
  /** Whether this thread started in Skishes, from a scheduled task, or from a bot's direct message. */
  source: ThreadSource;
  /** The scheduled task that started this thread, if any. */
  taskId: string | null;
  /** The slug of the personal app that this thread is about, if any. It shows beside the app. */
  app: string | null;
  /**
   * True for a temporary chat. Skishes deletes it when the person leaves it, keeps it out of
   * thread lists and search, and saves nothing from it to memory. The feed is never temporary.
   */
  temporary?: boolean;
  /** Unix time in milliseconds when this thread was settled, or null while active. */
  settledAt: number | null;
  /**
   * Unix time in milliseconds when the person pinned this thread under its agent in the sidebar.
   * Unset while it is not pinned. A settled thread is never pinned.
   */
  pinnedAt?: number;
  /**
   * Unix time in milliseconds when the person first wrote in a thread that Skishes started, such as
   * a scheduled run or a message from another agent. The Threads tab then lists it with the
   * person's conversations instead of in its group.
   */
  repliedAt?: number;
  /**
   * Unix time in milliseconds of the thread's latest activity: when the person last sent a
   * message, or when an agent last finished a turn. Unset while neither has happened. The
   * sidebar orders the agents by it.
   */
  activeAt?: number;
  /**
   * Unix time in milliseconds up to which the person has read this thread, on any of their
   * devices. Unset while they have never read it or written in it.
   */
  readAt?: number;
  /**
   * How many answers, scheduled reports, and task notices arrived after `readAt`. Unset when none
   * did. A scheduled run or a thread between agents counts only after the person wrote in it,
   * because the feed's card stands for it until then. A Discord or Slack thread never counts,
   * because its answers arrive there.
   */
  unread?: number;
  /** Number of pending memory proposals attached to this thread. */
  pendingProposals?: number;
  /** How many of the pending memory proposals were made after `readAt`. Unset when none were. */
  unseenProposals?: number;
  /** Number of pending approvals, secret requests, or questions waiting on the person. */
  pendingRequests?: number;
  /** True if a question is waiting for an answer, even in an unopened thread. */
  pendingQuestion?: boolean;
  /** The agent that started a thread whose source is "agent". Older threads may have none. */
  fromAgentId?: string;
  /**
   * The agents of a conversation that several agents share, where the person can write too.
   * When the source is "agent", these are the two agents that share one such thread for each
   * person, with the one that started it first. When the source is "group", the first one is the
   * lead, which answers a message that mentions nobody. `agentId` is always one of them, and in
   * a group it is the lead.
   */
  memberIds?: string[];
  /** In a running conversation that several agents share, the agent that is answering now. */
  answeringAgentId?: string;
  /**
   * The agents whose turns wait because the agents of a shared conversation answered
   * GROUP_TURN_LIMIT times in a row without the person, or because a restart of the host
   * interrupted what a group works out. A message from the person, or Keep going, ends the pause.
   */
  pausedAgentIds?: string[];
  /** True while a group works out a goal without the person, until its lead has the result. */
  workingOut?: boolean;
  status: ThreadStatus;
  /** Unix time in milliseconds when the current active turn started, or null while idle. */
  runningSince: number | null;
  /**
   * The start of the thread's newest message that has text, or null when there is none yet.
   * The sidebar shows the feed's one as the agent's preview. `fromAgentId` names the agent that
   * wrote it in a conversation that several agents share.
   */
  lastMessage?: { role: MessageRole; text: string; fromAgentId?: string } | null;
  /** Unix time in milliseconds. */
  createdAt: number;
  updatedAt: number;
}

/** "card" is an update that Skishes posts into an agent's feed. It always has `card` set. */
export type MessageRole = "user" | "assistant" | "card";

/**
 * What a feed card is about. A report or a notice links to the thread that it describes. A
 * summary marks where Skishes compacted the feed: its text is the summary that the next session
 * started from, or empty when Skishes could not write one and the session started from the recent
 * messages alone.
 */
export type MessageCard =
  | { kind: "task-notice"; taskId: string; outcome: "failed" | "missed" | "recovered" }
  | {
      kind: "report";
      /** The scheduled run's thread, which holds the run's steps. */
      threadId: string;
      taskId: string | null;
      /** "failed" when the run ended without a report because of an error. */
      outcome: "reported" | "failed";
    }
  | {
      kind: "thread-started";
      /** The new thread that a bot conversation started. */
      threadId: string;
      platform: MessagingPlatform;
    }
  | {
      kind: "agent-message";
      /** The conversation between the two agents where this agent handled the message. */
      threadId: string;
      /** This agent's answer in that conversation, which holds its steps. */
      messageId?: string;
      callerAgentId: string;
      callerAgentName: string;
      /** Snapshot of the calling agent's avatar in case that agent is later deleted. */
      callerAvatar?: AgentAvatar;
      /** The message that the calling agent sent. */
      prompt: string;
      /** This agent's reply once finished, or null when it stayed quiet (SKISHES_NO_REPLY). */
      reply?: string | null;
      /** True when this agent decided that no reply was needed. */
      quiet?: boolean;
      /** "user" when Skishes posts the reply to the person in this feed, not only to the caller. */
      deliver?: AgentReplyDelivery;
      /** The message that this agent wrote to the person in this feed about the request, if any. */
      postedMessageId?: string;
      /** Error text when the delegated turn failed or was stopped. */
      error?: string;
      /** Current state of the delegated turn. */
      status: ActivityStatus;
      /** Unix time in milliseconds when the message arrived and finished. */
      startedAt: number;
      completedAt?: number;
    }
  | { kind: "summary" };

export type MessageStatus = "streaming" | "complete" | "failed" | "interrupted";

export type ActivityKind =
  | "search"
  | "page"
  | "command"
  | "tool"
  | "file"
  | "agent"
  | "note"
  | "reasoning"
  | "other";

export type ActivityStatus = "running" | "done" | "failed";

/**
 * Where a contacted agent's reply goes. "caller" returns it only to the agent that sent the
 * message. "user" also posts it to the person in their feed with the contacted agent.
 */
export type AgentReplyDelivery = "caller" | "user";

/** Metadata for one inter-agent message step, shown as a clickable avatar notice. */
export interface AgentDelegation {
  targetAgentId: string;
  targetAgentName: string;
  /** Snapshot of the target's avatar in case the agent is later deleted. */
  targetAvatar?: AgentAvatar;
  /** The message sent to the target agent. */
  prompt: string;
  /** The conversation between the two agents, once Skishes has found or created it. */
  threadId?: string;
  /** The target agent's answer in that conversation, which holds its steps. */
  messageId?: string;
  /** "user" when Skishes also posted the reply in the person's feed with the target agent. */
  deliver?: AgentReplyDelivery;
  /** The target agent's reply text, or null when it stayed quiet (SKISHES_NO_REPLY). */
  reply?: string | null;
  /** True when the target agent decided no reply was warranted. */
  quiet?: boolean;
  /** Error text when the delegated turn failed. */
  error?: string;
}

/** The group chat that an agent started for the person, shown as a notice that opens it. */
export interface StartedGroup {
  threadId: string;
  title: string;
  /** The group's other agents, as they were when it started. */
  members: Array<{ id: string; name: string; avatar?: AgentAvatar }>;
}

/** One step that the agent took while it answered, such as a web search. */
export interface Activity {
  id: string;
  kind: ActivityKind;
  /** One line that a person can read, such as "Searched: weather in Lisbon". */
  title: string;
  /** Optional longer text, shown only when someone opens the step. */
  detail?: string;
  /** Populated when kind is "agent" (a message_agent call). */
  delegation?: AgentDelegation;
  /** The group chat that this step started (a start_group call). */
  group?: StartedGroup;
  status: ActivityStatus;
  startedAt: number;
  completedAt?: number;
}

/** A file attached to a message, such as a generated PDF or an uploaded document. */
export interface Attachment {
  id: string;
  threadId: string;
  /** The message this attachment belongs to, or null while pending send. */
  messageId: string | null;
  name: string;
  mimeType: string;
  sizeBytes: number;
  /** Relative URL on the host to view or download the file. */
  url: string;
  createdAt: number;
}

/** A file that an agent attached to one of its replies, enriched with the source thread title. */
export interface AgentArtifact extends Attachment {
  threadTitle: string;
}

/** A file stored inside an agent's workspace folder. */
export interface WorkspaceFile {
  kind: "file";
  /** POSIX path relative to the workspace root, such as "issues/2026-11-26.pdf". */
  path: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  modifiedAt: number;
  /** Relative URL on the host to view or download the file. */
  url: string;
}

/** A folder inside an agent's workspace folder. */
export interface WorkspaceFolder {
  kind: "folder";
  /** POSIX path relative to the workspace root, such as "issues". */
  path: string;
  name: string;
  modifiedAt: number;
}

export type WorkspaceEntry = WorkspaceFile | WorkspaceFolder;

/** The most entries that one workspace folder listing returns. */
export const WORKSPACE_LIST_LIMIT = 1000;
/** The most matches that one workspace search returns. */
export const WORKSPACE_SEARCH_LIMIT = 200;
/** How many folders below the workspace root a search looks. */
export const WORKSPACE_SEARCH_DEPTH = 8;
/** How many files and folders one workspace search reads before it stops. */
export const WORKSPACE_SEARCH_SCAN_LIMIT = 10_000;
/** The largest file that the web app shows as text. Larger files are offered as a download. */
export const WORKSPACE_TEXT_PREVIEW_BYTES = 512 * 1024;

/** One folder of an agent's workspace: its folders first, then its files, by name. */
export interface WorkspaceListing {
  /** The folder's path relative to the workspace root, or "" for the root. */
  path: string;
  entries: WorkspaceEntry[];
  /** How many entries the folder has, counting those past the limit. */
  total: number;
  /** True when the folder has more than `WORKSPACE_LIST_LIMIT` entries. */
  truncated?: boolean;
}

/** A piece of a message search snippet, marked when it is one of the matched words. */
export interface MessageSearchPart {
  text: string;
  match: boolean;
}

/** One message that matched a search across the signed-in person's threads. */
export interface MessageSearchHit {
  messageId: string;
  threadId: string;
  /** The agent that owns the thread. */
  agentId: string;
  threadTitle: string;
  threadSource: ThreadSource;
  role: MessageRole;
  /** The agent that wrote the message, in a conversation that several agents share. */
  fromAgentId?: string;
  /** The words around the match, with "…" where the text was cut. */
  snippet: MessageSearchPart[];
  createdAt: number;
}

/** The answer to a message search, newest first. */
export interface MessageSearchResult {
  query: string;
  hits: MessageSearchHit[];
}

/** Files and folders anywhere in an agent's workspace whose names contain the search words. */
export interface WorkspaceSearchResult {
  query: string;
  /** The newest first. */
  entries: WorkspaceEntry[];
  /** True when the search stopped at one of its limits, so it may have missed matches. */
  truncated?: boolean;
}

export interface AgentArtifactsResponse {
  agentId: string;
  delivered: AgentArtifact[];
}

export const MAX_APP_NAME_LENGTH = 60;

/** A personal app shown in its agent's Apps list. */
export interface AppSummary {
  agentId: string;
  slug: string;
  /** The person's chosen name, with the page's title or slug as the default. */
  name: string;
  /** The number of the latest saved version. */
  version: number;
  /** When the latest version was saved. */
  updatedAt: number;
  /** What the person lets the page reach. Missing when that is nothing. */
  permissions?: AppPermissions;
}

export interface RenameAppRequest {
  name: string;
}

/** An app's current page and the latest version, which matches it. */
export interface AppSource {
  html: string;
  version: number;
}

/** A source edit. Skishes refuses it when the latest version is no longer `baseVersion`. */
export interface SaveAppSourceRequest {
  html: string;
  baseVersion: number;
}

/** One saved version of an app's page. */
export interface AppVersion {
  version: number;
  /** "agent" when Skishes saved the agent's change after a turn, "person" for the person's edit, restore, or kept widget. */
  author: "agent" | "person";
  /** The request that led to the version, or what the person did. */
  note: string;
  createdAt: number;
}

/** Normalized token counts reported by a harness for one turn. */
export interface TokenUsage {
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  cacheCreationTokens?: number;
  reasoningTokens?: number;
  totalTokens?: number;
  contextWindow?: number;
  /**
   * How many tokens the model's context held at the end of the turn: the last request's input
   * and output. Skishes' own loop reports it, and Skishes compacts the feed when it passes the budget.
   */
  contextTokens?: number;
}

export interface LastModelRequestStats {
  /** Provider counts for this request alone, when reported. */
  usage?: Omit<TokenUsage, "contextTokens" | "contextWindow">;
  contextWindow?: number;
  /** UTF-8 JSON sizes of the request parts before provider formatting and inline images. */
  bodyBytes: {
    instructions: number;
    turnInput: number;
    conversation: number;
    tools: number;
  };
  /** What filled the request, part by part. Absent on replies from before Skishes measured it. */
  composition?: ContextComposition;
}

/**
 * One part of a model request. The parts group into the instructions (`instructions`, `memory`,
 * `skills`), tool definitions (`tools`, and `loadedTools` for groups that the model loaded on
 * request), the conversation so far (`summary`, `messages`, `toolResults`), and the new
 * `message`.
 */
export type ContextPartKind =
  | "instructions"
  | "memory"
  | "skills"
  | "tools"
  | "loadedTools"
  | "summary"
  | "messages"
  | "toolResults"
  | "message";

export interface ContextPart {
  kind: ContextPartKind;
  /** UTF-8 bytes of the text or JSON, without image data. */
  bytes: number;
  /** Estimated tokens. When `scaled` is true, the parts add up to the provider's input tokens. */
  tokens: number;
}

/** What filled one model request. Parts keep the order of `ContextPartKind`, and empty ones are left out. */
export interface ContextComposition {
  parts: ContextPart[];
  /** True when the estimates were scaled to the input tokens that the provider reported. */
  scaled: boolean;
}

/** How a turn obtained its harness session. */
export type SessionAction = "new" | "resumed" | "handoff" | "recovered";

/** Normalized timing and usage stats recorded for an assistant turn. */
export interface MessageStats {
  durationMs: number;
  firstTokenMs?: number;
  firstActivityMs?: number;
  apiDurationMs?: number;
  stepCount: number;
  sessionAction?: SessionAction;
  effort?: string | null;
  fast?: boolean;
  resolvedModel?: string | null;
  stopReason?: string | null;
  turns?: number;
  costUsd?: number;
  usage?: TokenUsage;
  lastModelRequest?: LastModelRequestStats;
}

export interface Message {
  id: string;
  threadId: string;
  role: MessageRole;
  /** Markdown text. For an assistant message that is still streaming, the text so far. */
  text: string;
  activities: Activity[];
  /** Files attached to this message. */
  attachments: Attachment[];
  status: MessageStatus;
  error?: string;
  /** For assistant messages: the harness and model that wrote the answer. */
  harness?: string;
  model?: string | null;
  /** Optional normalized timing and usage metadata for completed assistant turns. */
  stats?: MessageStats;
  /** Set only when the role is "card". */
  card?: MessageCard;
  /** Groups the spoken turns and replies of a local voice call. */
  voiceCallId?: string;
  /**
   * The agent that wrote a user message, when another agent sent it instead of the person, and
   * the agent that wrote each answer in a conversation between two agents. The web app shows
   * that agent's avatar and name on it.
   */
  fromAgentId?: string;
  /** Set on the message that gives a group a goal to work out, and on the result. */
  work?: GroupWorkMark;
  /** A group chat that the agent suggested with this answer. It starts only if the person starts it. */
  groupSuggestion?: GroupSuggestion;
  /** A moment when the agent plans to write again on its own, planned with this answer. */
  checkIn?: CheckIn;
  /**
   * The other side's reactions, oldest first: the person's on an assistant message or a report
   * card, and the agents' on a user message. Left out when there are none.
   */
  reactions?: MessageReaction[];
  createdAt: number;
  completedAt?: number;
}

/** Where a message stands in what a group works out without the person. */
export interface GroupWorkMark {
  kind: "goal" | "result";
  /** The group, on the copy of the result in the chat where the person asked for it. */
  threadId?: string;
}

/** A group chat that an agent suggests, so that several agents work something out together. */
export interface GroupSuggestion {
  name: string;
  /** Why the group would help, in a sentence for the person. */
  reason: string;
  /** What the group would work out. */
  goal: string;
  /** The other agents, as they were when the agent suggested the group. */
  members: StartedGroup["members"];
  status: "open" | "started" | "dismissed";
  /** The group, once the person started it. */
  threadId?: string;
  /** When the person decided, in Unix milliseconds. */
  resolvedAt?: number;
}

/**
 * A moment when an agent comes back to a conversation on its own. It reads the conversation again
 * then, and writes only if there is still something to ask. A conversation waits for one at a time.
 */
export interface CheckIn {
  /** When the agent comes back, in Unix milliseconds. */
  at: number;
  /** What the agent plans to ask, in a sentence that the person can read. */
  note: string;
  /** A check-in is `done` once it ran, the agent dropped it, or a newer one took its place. */
  status: "waiting" | "cancelled" | "done";
  /** How many times it ran and failed. */
  failures?: number;
  /** When the person cancelled it, in Unix milliseconds. */
  resolvedAt?: number;
}

/** One page of a conversation's messages, oldest first. */
export interface MessagePage {
  messages: Message[];
  /** Whether the conversation has messages before this page. */
  hasEarlier: boolean;
  /**
   * The approvals and secret requests that this page's messages raised. The newest page also
   * carries every pending request and every request that no message raised.
   */
  pendingRequests?: PendingRequest[];
}

export interface ThreadDetail {
  thread: ThreadSummary;
  /** The newest page of messages, oldest first. `listMessages` fetches the pages before it. */
  messages: Message[];
  /** Whether the conversation has messages before `messages`. */
  hasEarlier: boolean;
  /** Pending memory proposals created in this thread, waiting for a person's review. */
  proposals?: MemoryEntry[];
  /** The requests that belong with `messages`, as in `MessagePage`. Older pages bring their own. */
  pendingRequests?: PendingRequest[];
  /** Messages that the person sent during the running answer and that the agent has not received yet. */
  followUps?: PendingFollowUp[];
}

export type SecretSource = "settings" | "request_secret" | "oauth";

/** Safe metadata for one secret saved on the Skishes host. Plaintext values are never returned. */
export interface SecretSummary {
  key: string;
  label: string;
  /** Redacted preview such as "••••7a9f" or "••••". */
  hint: string;
  source: SecretSource;
  createdAt: number;
  updatedAt: number;
}

export interface SetSecretRequest {
  key: string;
  label?: string;
  value: string;
}

export interface ApprovalDetailRow {
  label: string;
  value: string;
}

/** A file that an approval would install, change, or remove, such as part of a skill or an MCP server. */
export interface ApprovalFile {
  /** The path inside the folder that would be installed. */
  path: string;
  size: number;
  /** The file's text, so that the person can read it first. Missing for a file that is not text. */
  text?: string;
  /** What approving does to a file that exists already. Missing for a new file. */
  change?: "replace" | "remove";
  /** The text that the file has now, when it exists and is text. */
  before?: string;
}

export interface SecretRequestField {
  name: string;
  label: string;
  placeholder?: string;
  optional?: boolean;
  /** True (default) masks the typed value like a password field. */
  secret: boolean;
  /** When set, the submitted value is persisted under this person-scoped key in Skishes' secret store. */
  saveAs?: string | null;
}

/** "expired" means that nobody answered an approval in a scheduled run before its time ran out. */
export type PendingRequestStatus = "pending" | "approved" | "rejected" | "submitted" | "cancelled" | "expired";

interface PendingRequestBase {
  id: string;
  threadId: string;
  messageId: string | null;
  agentId: string;
  toolName: string;
  title: string;
  status: PendingRequestStatus;
  resolutionNote?: string | null;
  createdAt: number;
  resolvedAt: number | null;
}

export interface ApprovalPendingRequest extends PendingRequestBase {
  kind: "approval";
  summary: string;
  details: ApprovalDetailRow[];
  /** An HTTPS page that the request asks the person to open, such as an MCP server's sign-in step. */
  link?: { url: string; label: string } | null;
  /** When an approval in a scheduled run expires if nobody answers it, in Unix milliseconds. */
  expiresAt?: number | null;
  /** The files that approving would install, for the person to read first. */
  files?: ApprovalFile[];
  /** Skishes' scan of `files` for risky patterns. */
  scan?: SkillScan;
  /** Ways that the person can approve this call and stop being asked, each with what it would allow. */
  always?: ApprovalAlwaysOption[];
}

/** One way to approve a request and allow the same kind of call from then on without a card. */
export interface ApprovalAlwaysOption {
  id: string;
  label: string;
  /** What choosing it would allow, in plain words. The web app shows it in a popup beside the button. */
  description: string;
}

export interface SecretPendingRequest extends PendingRequestBase {
  kind: "secret";
  reason: string;
  /** Optional HTTPS setup or sign-in link rendered as a button on the card. */
  url?: string | null;
  fields: SecretRequestField[];
  /** Keys saved into Skishes' secret store once submitted (never plaintext values). */
  savedKeys?: string[];
}

/** One choice in a question that an agent asks the person. */
export interface QuestionOption {
  label: string;
  description?: string;
}

/** One question in a question request. The person answers the questions in order. */
export interface QuestionItem {
  /** A stable ID within the request, such as "q1". */
  id: string;
  /** A short topic, such as "Time", that the dock shows above the question. */
  header: string;
  question: string;
  /** True when the person may choose more than one option. */
  multiSelect: boolean;
  options: QuestionOption[];
}

/**
 * The person's answer to one question: the indexes of the options that they chose, or their
 * own words. A question with no choices and no text was skipped.
 */
export interface QuestionAnswer {
  selected: number[];
  text: string | null;
}

export interface QuestionPendingRequest extends PendingRequestBase {
  kind: "question";
  questions: QuestionItem[];
  /** The answers by question ID, once the person sends them. */
  answers?: Record<string, QuestionAnswer>;
}

export type PendingRequest = ApprovalPendingRequest | SecretPendingRequest | QuestionPendingRequest;

export interface PendingRequestDecisionInput {
  note?: string;
  /** With an approval, the ID of one of the request's `always` options. */
  always?: string;
}

export interface SubmitSecretRequestInput {
  values: Record<string, string>;
}

export interface AnswerQuestionsInput {
  /** One answer for each question ID. A missing answer counts as skipped. */
  answers: Record<string, QuestionAnswer>;
}

/** Public status of a person's one Google connection. Never exposes tokens or secrets. */
export interface GoogleIntegrationStatus {
  configured: boolean;
  connected: boolean;
  email: string | null;
  clientIdHint: string | null;
  clientSecretHint: string | null;
  /** True when a household member is using the host owner's shared Google OAuth client. */
  usingSharedClient?: boolean;
  /** True when this person has saved their own Google OAuth client credentials. */
  hasOwnCredentials?: boolean;
  redirectUri: string;
  scopes: string[];
  /** The Google services that the person granted, derived from the token's scopes. */
  services: GoogleServiceId[];
  connectedAt: number | null;
}

export type PersonRole = "owner" | "member";

export interface PersonSummary {
  /** The person's access to MCP, managed by the host owner. */
  mcpEnabled?: boolean;
  id: string;
  username: string;
  name: string;
  role: PersonRole;
  hasPassword: boolean;
  createdAt: number;
  updatedAt: number;
  agentCount?: number;
  activeInviteExpiresAt?: number | null;
}

export interface AuthStatus {
  /** Public relay identifier. This value cannot authenticate a request. */
  streamScope: string | null;
  /** True once a password is set or a second household member exists. */
  authRequired: boolean;
  authenticated: boolean;
  ownerHasPassword: boolean;
  person: PersonSummary | null;
}

export interface LoginRequest {
  username: string;
  password: string;
  /** "browser" sets an HttpOnly session cookie; "cli" returns a bearer token. */
  mode?: "browser" | "cli";
  label?: string;
}

export interface LoginResponse {
  person: PersonSummary;
  /** Returned only for CLI sign-ins. */
  token?: string;
}

export interface UpdateAccountRequest {
  name?: string;
  username?: string;
  currentPassword?: string;
  newPassword?: string;
}

export interface CreatePersonRequest {
  name: string;
  username: string;
  /** Optional initial password; when omitted, Skishes generates a one-time invite link. */
  password?: string;
}

export interface CreatePersonResponse {
  person: PersonSummary;
  inviteToken?: string;
  inviteUrl?: string;
  inviteExpiresAt?: number;
}

export interface CreateInviteResponse {
  inviteToken: string;
  inviteUrl: string;
  expiresAt: number;
  kind: "invite" | "reset";
}

export interface PersonInviteInfo {
  valid: boolean;
  kind: "invite" | "reset";
  name: string;
  username: string;
  expiresAt: number;
}

export interface AcceptInviteRequest {
  password: string;
  name?: string;
}

export interface SaveGoogleCredentialsRequest {
  clientId: string;
  clientSecret: string;
}

export interface StartGoogleConnectRequest {
  /** The services to ask Google for. Google keeps the services that the person granted before. */
  services: GoogleServiceId[];
}

export interface StartGoogleConnectResponse {
  url: string;
  redirectUri: string;
}

export interface IntegrationsSummary {
  google: GoogleIntegrationStatus;
}

export type MemoryBlock = "notes" | "profile";
export type MemoryStatus = "active" | "proposed";
export type MemoryProposalAction = "add" | "replace" | "remove";

export type MemorySource =
  | { kind: "person" }
  | { kind: "thread"; threadId: string; messageId?: string }
  | { kind: "schedule"; threadId: string; messageId?: string; taskId?: string | null };

/**
 * One agent's memory settings, saved in its agent.json. The About you block belongs to the person,
 * so its limit is in `PersonMemorySettings`.
 */
export interface AgentMemorySettings {
  /** Maximum total characters in the agent's Skish notes block (default 2200). */
  notesLimit: number;
  /** Remind the agent to consider saving memory every N person messages (0 disables). */
  nudgeInterval: number;
  /**
   * Save memory changes at once instead of as proposals: in scheduled runs, in turns that another
   * agent started, and in chat changes that repeat outside content. Only the person can turn it on.
   */
  autoSave: boolean;
}

/** A person's memory settings, which all of their agents share. */
export interface PersonMemorySettings {
  /** Maximum total characters in the person's About you block (default 4000). */
  profileLimit: number;
}

export interface MemoryEntry {
  id: string;
  /**
   * The agent that owns a Skish notes entry. On an About you entry, which all of the person's
   * agents share, it is the agent that saved or proposed it, or "" when the person added it
   * outside any agent, such as in Settings.
   */
  agentId: string;
  block: MemoryBlock;
  text: string;
  status: MemoryStatus;
  proposedAction?: MemoryProposalAction;
  targetId?: string | null;
  /** Current text of the targeted active memory for replace/remove proposals. */
  targetText?: string | null;
  source: MemorySource;
  /** Present when prompt-injection scanning withheld this entry from model instructions. */
  flaggedReason?: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface MemoryBlockUsage {
  used: number;
  limit: number;
  count: number;
}

/**
 * What one agent sees of memory: the person's About you block, which all of their agents share,
 * and the agent's own Skish notes.
 */
export interface AgentMemorySnapshot {
  agentId: string;
  settings: AgentMemorySettings & PersonMemorySettings;
  usage: {
    notes: MemoryBlockUsage;
    profile: MemoryBlockUsage;
  };
  active: MemoryEntry[];
  proposed: MemoryEntry[];
}

/** The person's About you block on its own, as Settings shows it. */
export interface PersonProfileSnapshot {
  settings: PersonMemorySettings;
  usage: MemoryBlockUsage;
  active: MemoryEntry[];
  /** Proposals from any of the person's agents that would change the block. */
  proposed: MemoryEntry[];
}

export interface CreateMemoryRequest {
  block: MemoryBlock;
  text: string;
}

export interface UpdateMemoryRequest {
  block?: MemoryBlock;
  text?: string;
}

export type ApproveMemoryRequest = UpdateMemoryRequest;

/** Who gave an agent host access: the host owner in Settings, the move from person-wide full access, or a hand edit of agent.json. */
export type HostAccessSource = "owner" | "fullAccess" | "file";

/** The host owner's permission for one agent to run commands directly on the host. */
export interface HostAccessGrant {
  source: HostAccessSource;
  /** ISO time of the grant, or null for a hand edit without one. */
  grantedAt: string | null;
  /**
   * "ask": private places, such as credentials and other apps' settings, are blocked until the
   * host owner approves each one. "full": everything that the host user can reach.
   */
  level: HostAccessLevel;
  /** Whether Skishes' own data stays blocked. It always is at the "ask" level. */
  protectSkishes: boolean;
  /**
   * Private places that the host owner always allows this agent: full paths, or a name such as
   * "keychain". A path after "read-only:" can be read but not changed. See `readOnlyPlace`.
   */
  allowed: string[];
}

const READ_ONLY_PLACE = "read-only:";

/** How a list of allowed places saves a path that commands can read but not change. */
export function toReadOnlyPlace(path: string): string {
  return READ_ONLY_PLACE + path;
}

/** The path of an allowed place that is read-only, or null for one that commands can also change. */
export function readOnlyPlace(place: string): string | null {
  return place.startsWith(READ_ONLY_PLACE) ? place.slice(READ_ONLY_PLACE.length) : null;
}

/** An allowed place in words, such as "/home/sam/.config/gh (read-only)". */
export function describePlace(place: string): string {
  const path = readOnlyPlace(place);
  return path === null ? place : `${path} (read-only)`;
}

export type HostAccessLevel = "ask" | "full";

/** The host owner's change to one agent's host access. */
export interface HostAccessChange {
  level: "none" | HostAccessLevel;
  /** For "full". Defaults to true. */
  protectSkishes?: boolean;
  /** The allowed places to keep. It can only take places away, because an approval in chat adds them. */
  allowed?: string[];
}

/** What an agent's commands can reach, as Skishes runs them on this host. */
export interface EffectiveAccess {
  /** Where commands run: Skishes' sandbox, directly on the host, or nowhere because no sandbox works here. */
  commands: "sandbox" | "host" | "unavailable";
  /** Why commands cannot run, when `commands` is "unavailable". */
  unavailableReason?: string;
  /** Off; public HTTP and HTTPS through Skishes' proxy; or the host's own network. */
  network: "off" | "proxy" | "direct";
  /** Private addresses that the person's grant lets proxied commands reach. */
  lan: string[];
  /** Folders that commands may write besides the workspace and home folder. With host access, commands can write anything that the host user can. */
  writableFolders: string[];
  /** Folders that commands and file tools may read but not change, which the host owner grants. With host access, commands can read anything that the host user can. */
  readOnlyFolders: string[];
  hostAccess: HostAccessGrant | null;
}

/** One agent in the host owner's list of host access. */
export interface HostAccessEntry {
  personId: string;
  personName: string;
  agentId: string;
  agentName: string;
  avatar: AgentAvatar;
  access: EffectiveAccess;
  /** Granted folders that are not on the host now. Missing when there are none. */
  missingFolders?: MissingFolder[];
}

/** A person's private space: the lock that all of their private Skishes share, without any secret. */
export interface PrivateSpaceStatus {
  /** Whether this browser session has the space open. */
  open: boolean;
  /** How strong the passcode is, by the same rule as the page's meter. */
  strength: PasscodeStrength;
  passcodeChangedAt: number;
  recoveryKeyMadeAt: number;
  /** After too many wrong tries, when the host takes the next one. */
  retryAt: number | null;
  /** Passkeys, such as Face ID or Touch ID, that also open the space. */
  passkeys: PasskeySummary[];
}

/** A passkey that opens a private space through the PRF extension. */
export interface PasskeySummary {
  /** The credential's ID, base64url. */
  credentialId: string;
  label: string;
  /** The PRF input to send with this credential, base64url. */
  salt: string;
  createdAt: number;
}

/** What stops a Skish from moving into the private space, and what of it is already shared. */
export interface LockCheck {
  /** Why the Skish cannot move yet. Empty when it can. */
  blockers: string[];
  /** Attachments that the move deletes, because a private Skish cannot keep them yet. */
  attachments: number;
  /** Conversations with other Skishes and groups, which stay where those Skishes read them. */
  sharedThreads: Array<{ id: string; title: string; kind: "agent" | "group" }>;
  /** About you entries that the Skish saved, which every Skish of the person reads. */
  sharedMemories: Array<{ id: string; text: string }>;
  /** Connected accounts and MCP servers that the Skish can use, by name. The move turns them off. */
  connections: string[];
  /** Its home folder on the host, when commands left files there. The move does not encrypt or delete them. */
  homeFolder: string | null;
  /** Update backups under the data folder that hold a plain copy, which the move cleans. */
  backups: number;
}

/** The result of moving a Skish into the private space. */
export interface MoveInResult {
  agent: AgentSummary;
  /** Update backups that no longer hold the Skish's rows. */
  backupsCleaned: number;
  /** Update backups that Skishes could not clean, by folder name. */
  backupsFailed: string[];
}

/** A folder that the host owner granted in agent.json, but that is not on the host now, such as one on a drive that is not connected. */
export interface MissingFolder {
  /** The folder as agent.json names it. */
  path: string;
  access: "writable" | "read-only";
}

export interface AgentSummary {
  id: string;
  name: string;
  /**
   * Set for a private Skish, whose chats and memory open only with the person's private space.
   * `unlocked` says whether this browser session has opened it.
   */
  locked?: true;
  unlocked?: boolean;
  /** For a private Skish: whether its vault stays open until the host restarts, so that its scheduled tasks run while it is locked. */
  runWhileLocked?: boolean;
  /** How the agent looks: an animated bot, letters, or a picture. */
  avatar: AgentAvatar;
  /** The default provider ID for new conversations, such as "chatgpt". */
  harness: string;
  /** Provider name to show, such as "ChatGPT". */
  harnessLabel: string;
  /** The default model, or null for the provider's default. */
  model: string | null;
  /** The default reasoning level, or null for the model's default. */
  effort: string | null;
  /** Whether new conversations use fast mode. */
  fast: boolean;
  /**
   * Whether the agent uses the person's default model (`UserPreferences.newAgentModel`). The
   * four fields above then hold that default.
   */
  followsDefaultModel: boolean;
  /** The context window in tokens that the person set for this agent's model on an endpoint, or null for what the endpoint says. */
  contextWindow: number | null;
  /** The contents of AGENTS.md. */
  instructions: string;
  /** Memory block limits and reminder interval for this agent. */
  memory: AgentMemorySettings;
  /** Whether the person gave this agent access to a computer. Defaults to false. */
  computerEnabled?: boolean;
  /** Resolved map of which built-in Skishes MCP tools are enabled for this agent. */
  tools: Record<SkishesToolId, boolean>;
  /** The changes to its own scheduled tasks that the agent may make outside a chat without approval. */
  taskPreauthorization: TaskPreauthorization;
  /** How much the agent may do with skills without asking, or null to follow the person's preference. */
  skillPermission: SkillPermission | null;
  /** Whether the agent asks before it opens a web address of its own making, or null to follow the person's preference. */
  webPermission: WebPermission | null;
  /**
   * Whether the agent saves tasks, prompts, and instructions for the person's other agents without a card in a chat
   * that read outside content. Scripts and new access still ask. Defaults to false.
   */
  newWorkAllowed?: boolean;
  /** Whether the agent changes Gmail labels without a card, also in scheduled runs and scripts. Defaults to false. */
  autoGmailLabels?: boolean;
  /**
   * Whether the agent adds, changes, and deletes calendar events that have no guests without a card, also in
   * scheduled runs and scripts. An event with guests still asks. Defaults to false.
   */
  autoCalendarWrites?: boolean;
  /** Whether commands that the agent runs can use the network. */
  network: boolean;
  /** Which of Skishes' own web, shell, and file tools the agent has. */
  builtInTools: BuiltInTools;
  /** Extra writable folders, which the host owner edits in agent.json. */
  writableFolders: string[];
  /** Read-only folders, which the host owner edits in agent.json. */
  readOnlyFolders: string[];
  /** Granted folders that are not on the host now. The two lists above leave them out. Missing when there are none. */
  missingFolders?: MissingFolder[];
  /** Where the agent's commands run and what they can reach. */
  access: EffectiveAccess;
  /** The voice that reads this agent's replies in a local voice call. */
  voice: LocalSpeechVoice;
  /** Whether the agent may send notifications to the person's devices. */
  notifications: boolean;
  /** The names of the person's skills that are turned on for this agent. */
  skills: string[];
}

/** An agent's own model, or the person's default model. A request names one of the two. */
export type AgentModelInput =
  | { harness: string; model: string | null; effort: string | null; fast: boolean; followsDefaultModel?: false }
  | { followsDefaultModel: true };

/** Fields that the API can change on an agent. */
export type AgentInput = AgentModelInput & AgentFields;

export interface AgentFields {
  name: string;
  instructions: string;
  /** The agent's own tools cannot change it. Null uses what the endpoint says. Other providers ignore it. */
  contextWindow?: number | null;
  /** Requires a signed-in session. */
  network?: boolean;
  /** A bot or letters. A picture is set by uploading it. A new agent without one gets a random bot. */
  avatar?: AgentAvatar;
  memory?: Partial<AgentMemorySettings>;
  tools?: Partial<Record<SkishesToolId, boolean>>;
  /** Requires a signed-in session. The agent's own tools cannot change it, and a new agent has none. */
  taskPreauthorization?: Partial<TaskPreauthorization>;
  /** Requires a signed-in session. The agent's own tools cannot change it, and a new agent has all of them. */
  builtInTools?: Partial<BuiltInTools>;
  /** For a private Skish: keep it open until the host restarts, so that its scheduled tasks run while it is locked. Needs it unlocked. */
  runWhileLocked?: boolean;
  /** The agent's own tools cannot change it. Null follows the person's preference. */
  skillPermission?: SkillPermission | null;
  /** The agent's own tools cannot change it. Null follows the person's preference. */
  webPermission?: WebPermission | null;
  /** The agent's own tools cannot change it. */
  newWorkAllowed?: boolean;
  /** The agent's own tools cannot change it. */
  autoGmailLabels?: boolean;
  /** The agent's own tools cannot change it. */
  autoCalendarWrites?: boolean;
  /** The voice for local voice calls. A new agent without one uses Alba. */
  voice?: LocalSpeechVoice;
  /** Whether it may send notifications. Until the person chooses, a private Skish sends none and any other Skish does. */
  notifications?: boolean;
  /** The names of the person's skills to turn on for this agent. */
  skills?: string[];
}

export interface HarnessInfo {
  id: string;
  /** Short name, such as "ChatGPT". */
  label: string;
  /** The program behind it, such as "Codex". */
  program: string;
  ready: boolean;
  /** Why the harness is not ready, or other short status text. */
  detail?: string;
  /** One line about how this harness differs from the others. */
  note?: string;
  /** "skishes" when Skishes keeps its own sign-in, "machine" when the harness uses this computer's. */
  signIn: "skishes" | "machine" | "api";
  /** Whether the harness is signed in, when Skishes can tell. */
  signedIn?: boolean;
  /** The signed-in account, such as an email address, when Skishes can tell. Only the host owner sees it. */
  account?: string;
  /** Host-owned settings for API providers. The API never returns the key. */
  configuration?: ModelProviderConfiguration;
  /** Whether the provider can write thread titles, in Settings → Defaults. */
  writesTitles?: boolean;
  /** True for an OpenAI-compatible endpoint that the host owner added, which can be renamed and removed. */
  endpoint?: boolean;
}

/** The API providers that Skishes knows by name. Endpoints that the host owner adds have their own IDs. */
export const MODEL_PROVIDER_IDS = ["openai", "anthropic", "openrouter"] as const;
export type ModelProviderId = (typeof MODEL_PROVIDER_IDS)[number];

/**
 * Whether an ID names an OpenAI-compatible endpoint. The endpoint from before named endpoints
 * keeps the ID "local", and each new one gets "endpoint-" and a random suffix.
 */
export function isEndpointId(id: string): boolean {
  return id === "local" || /^endpoint-[a-z0-9]{6,32}$/.test(id);
}

/** Provider IDs that replace an older Skishes runtime. Saved assignments use these on upgrade. */
export function retiredProviderReplacement(id: string): string | undefined {
  switch (id) {
    case "codex":
    case "antigravity":
      return "chatgpt";
    case "claude":
      return "claude-subscription";
  }
}

export interface ModelProviderConfiguration {
  hasKey: boolean;
  /** An endpoint's name, which the pickers show. */
  name?: string;
  baseUrl?: string;
  model?: string;
  tools?: boolean;
  /** Whether an endpoint's models accept images. */
  images?: boolean;
  /** The context window in tokens that the host owner gave for an endpoint's models. */
  contextWindow?: number;
  /** Fields that Skishes adds to each request to an endpoint, such as `temperature`. */
  parameters?: Record<string, unknown>;
}

/**
 * Request fields that Skishes sets itself, so an endpoint's extra parameters cannot name them.
 * The agent loop depends on each one.
 */
export const RESERVED_ENDPOINT_PARAMETERS = ["model", "messages", "stream", "stream_options", "tools", "tool_choice"] as const;

/** The context windows, in tokens, that a person can give for an endpoint or an agent. */
export const CONTEXT_WINDOW_RANGE = { min: 1_000, max: 10_000_000 } as const;

export function isContextWindow(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= CONTEXT_WINDOW_RANGE.min && value <= CONTEXT_WINDOW_RANGE.max;
}

export interface ConfigureModelProvider {
  apiKey?: string;
  /** Only for endpoints. A new endpoint needs one. */
  name?: string;
  baseUrl?: string;
  model?: string;
  tools?: boolean;
  /** Only for endpoints. Whether the models accept images, which is off unless it is set. */
  images?: boolean;
  /** Only for endpoints. Null goes back to the window that the server reports. */
  contextWindow?: number | null;
  /** Only for endpoints. Null or an empty object removes the saved parameters. */
  parameters?: Record<string, unknown> | null;
}

/** What removing an endpoint changed. Agents, tasks, and conversations that used it move to `movedTo`. */
export interface RemovedModelEndpoint {
  movedTo: string | null;
  agents: number;
  tasks: number;
  threads: number;
}

export interface ModelInfo {
  id: string;
  name: string;
  /** The model that the harness uses when none is chosen. */
  isDefault?: boolean;
  /** Reasoning levels that a conversation can pick, lowest first. Absent when there is no choice. */
  efforts?: string[];
  /** The level that the model uses when none is picked. */
  defaultEffort?: string;
  /** Whether the model has a fast mode. */
  fast?: boolean;
  /** What fast mode does and costs, such as "2x speed, increased usage". */
  fastNote?: string;
}

/** One allowance window of a provider plan, such as Claude's five-hour session. */
export interface UsageWindow {
  /** Stable within a provider, such as "five_hour" or "weekly". */
  id: string;
  /** Short name, such as "5-hour" or "Weekly". */
  label: string;
  /** How much of the window's allowance is used, from 0 to 100. */
  usedPercent: number;
  /** When the window starts again, in milliseconds since the epoch. */
  resetsAt?: number;
  /** How long the window lasts, in minutes. With resetsAt it places the even-pace mark. */
  windowMinutes?: number;
}

/** How much of a subscription plan's allowance is used, as the provider reports it. */
export interface ProviderUsage {
  harness: string;
  /** The plan, such as "pro". Shown only to the host owner. */
  plan?: string;
  windows: UsageWindow[];
  /** When Skishes read the usage, in milliseconds since the epoch. */
  checkedAt: number;
}

/** What `/api/health` returns to anyone who can reach the host. Harness status needs sign-in. */
export interface HealthInfo {
  version: string;
}

/** The most agents in one group chat, so that each can answer a message to everyone before a pause. */
export const MAX_GROUP_MEMBERS = 6;
/** How many times in a row agents answer in a shared conversation before it pauses for the person. */
export const GROUP_TURN_LIMIT = 6;
/**
 * How many times agents answer while a group works something out. The last time is always the
 * lead's, so that there is a result.
 */
export const WORK_TURN_LIMIT = 12;

/**
 * How long an agent waits before it suggests another group when the person did not start the
 * last one, so that suggestions stay rare.
 */
export const GROUP_SUGGESTION_PAUSE_MS = 7 * 24 * 60 * 60 * 1000;

/** Starts a conversation with several agents. */
export interface CreateGroupRequest {
  /**
   * The agents, with the lead first. Two agents open the one conversation that they already
   * share, or start it, and it has no lead.
   */
  memberIds: string[];
  /** The group's name. Without one, it takes its agents' names. Two agents always do. */
  title?: string;
}

export interface CreateThreadRequest {
  agentId?: string;
  /** Overrides the agent's default harness. */
  harness?: string;
  /** Overrides the agent's default model. Null asks for the harness's default. */
  model?: string | null;
  /** Overrides the agent's default reasoning level. Null asks for the model's default. */
  effort?: string | null;
  /** Overrides the agent's fast mode setting. */
  fast?: boolean;
  /** Defaults to "chat". */
  source?: ThreadSource;
  /** The slug of one of the agent's personal apps that the thread is about. */
  app?: string;
  /** Starts a temporary chat, which Skishes deletes when the person leaves it. Only a plain chat can be one. */
  temporary?: boolean;
}

export const MAX_THREAD_TITLE_LENGTH = 120;

/** Changes a thread's title, model choices, or settled or pinned state. */
export interface UpdateThreadRequest {
  title?: string;
  harness?: string;
  model?: string | null;
  effort?: string | null;
  fast?: boolean;
  /** True settles the thread, which also unpins it; false moves it back to unsettled. */
  settled?: boolean;
  /** True pins the thread under its agent in the sidebar, which also moves a settled thread back to open. */
  pinned?: boolean;
}

export interface LoginStart {
  /** The page to open in a browser to sign in. */
  url: string;
  /** A code to enter on that page, for a device-code sign-in. */
  code?: string;
  /** True when the page gives the person a code to paste into Skishes, which ends the sign-in. */
  pasteCode?: boolean;
}

export interface SendMessageResponse {
  userMessage: Message;
  assistantMessage: Message;
}

/**
 * Whether the person can retry an answer, given that it is the newest message apart from cards.
 * Groups, scheduled runs, and conversations between agents decide for themselves who goes next,
 * and a voice call has ended. A group's result in another chat is a copy, which has no turn of its own.
 */
export function canRetryAnswer(
  thread: Pick<ThreadSummary, "source" | "memberIds">,
  message: Pick<Message, "role" | "status" | "voiceCallId" | "work">,
): boolean {
  return message.role === "assistant" && message.status === "failed" && !message.voiceCallId && !message.work
    && !thread.memberIds && thread.source !== "schedule" && thread.source !== "agent";
}

/**
 * What happens to a message that the person sends while the agent is still answering. "steer"
 * gives it to the running answer at the next step, and "queue" sends it after the answer ends.
 */
export type FollowUpMode = "steer" | "queue";

/** A message that the person sent during an answer, which the agent has not received yet. */
export interface PendingFollowUp {
  id: string;
  text: string;
  mode: FollowUpMode;
  /** The names of the files that go with it. */
  attachmentNames: string[];
  /** Unix time in milliseconds. */
  createdAt: number;
}

/**
 * The answer to a message that may arrive during a run: the new turn when the thread was idle,
 * or the pending follow-up when an answer was still running.
 */
export type SendFollowUpResponse = SendMessageResponse | { followUp: PendingFollowUp };

export type ThemePreference = "system" | "light" | "dark";
export type FontPreference =
  | "sans"
  | "allo"
  | "katagami-text"
  | "paper-mono"
  | "serif";
/**
 * How much an agent may do with the person's skills without an approval card, from least to most:
 * - "use": it uses its skills and changes nothing.
 * - "ask": it asks before each change.
 * - "own": it asks only before a change that reaches another agent.
 * - "library": it does not ask.
 * A change that the skill scan finds dangerous always asks.
 */
export const SKILL_PERMISSIONS = ["use", "ask", "own", "library"] as const;
export type SkillPermission = (typeof SKILL_PERMISSIONS)[number];

/**
 * Whether an agent may open a web address of its own making after its conversation read outside
 * content: "ask" shows a card first, and "allow" opens it at once, also in a scheduled run.
 */
export const WEB_PERMISSIONS = ["ask", "allow"] as const;
export type WebPermission = (typeof WEB_PERMISSIONS)[number];

/** Appearance and interface preferences synced per person on the host. */
export interface UserPreferences {
  theme: ThemePreference;
  /** The color palette of the app icon and the accent. Bubblegum by default. */
  palette: Palette;
  /**
   * Whether the accent follows the color of the open agent's avatar. The palette still colors
   * the app icon, and it sets the accent when no agent is open or the avatar is a picture.
   * On by default.
   */
  avatarAccent: boolean;
  /** Whether the cursor in the message box takes the accent, not the color of the text. On by default. */
  accentCursor: boolean;
  /**
   * Where a bot or a Little Skish looks while it rests and no pointer is close. Straight
   * ahead by default.
   */
  avatarGaze: AvatarGaze;
  /** Whether an avatar looks asleep after a day with no activity. Only a look. On by default. */
  avatarSleep: boolean;
  /** The text font of the whole app. Code keeps a monospace font. */
  font: FontPreference;
  /** Whether the sidebar lists each agent's open threads under it. Off by default. */
  sidebarThreads: boolean;
  /**
   * Whether a link to a website shows the site's icon. The host asks each linked site for
   * its icon. On by default.
   */
  siteIcons: boolean;
  /** Whether to display chat context stats. Off by default. */
  contextStats: boolean;
  /** Whether this person can start a local voice call. Off by default. */
  localVoice: boolean;
  /** Whether talking over the agent stops it ("speech"), or only the Stop button does ("tap"). */
  voiceInterruption: VoiceInterruption;
  /** Whether a call plays a soft tone and short spoken updates while the agent works. On by default. */
  voiceProgress: boolean;
  /** Whether a thank-you message throws confetti. Off by default. */
  confetti: boolean;
  /** How much confetti a thank-you throws, from 1 (a pinch) to 20 (everything). */
  confettiIntensity: number;
  /** What a message sent during an answer does: steer it (the default) or wait in a queue. */
  followUp: FollowUpMode;
  /**
   * The person's default model: the provider, model, reasoning level, and fast mode of every
   * agent that follows it, which new agents do. Null until the person picks one or the first
   * agent follows it. Skishes then saves the first ready provider, preferring ChatGPT, with its
   * default model. (It once applied to new agents only, which the name still says.)
   */
  newAgentModel: NewAgentModel | null;
  /**
   * How much the person's agents may do with skills without asking. An agent's own
   * `skillPermission` replaces it. "ask" by default.
   */
  skillPermission: SkillPermission;
  /**
   * Whether the person's agents ask before they open a web address of their own making. An agent's
   * own `webPermission` replaces it. "ask" by default.
   */
  webPermission: WebPermission;
  /**
   * The IDs of the agents that the person pinned to the top of the sidebar, in the order that
   * they appear there. IDs of agents that no longer exist are ignored.
   */
  pinnedAgents: string[];
}

/**
 * A direction to look, as a point on a disk of radius 1: `x` runs from left (-1) to right (1)
 * and `y` from up (-1) to down (1). The center is straight ahead.
 */
export interface AvatarGaze {
  x: number;
  y: number;
}

/** A saved default model, as in `AgentModelInput`. */
export interface NewAgentModel {
  harness: string;
  /** Null asks for the provider's default model. */
  model: string | null;
  /** Null asks for the model's default reasoning level. */
  effort: string | null;
  fast: boolean;
}

export type UpdatePreferencesRequest = Partial<UserPreferences>;

export type SpeechDevice = "cpu" | "metal" | "cuda";

export type SpeechEngineSetup = {
  /** The device that plays this engine's voices, or null when the engine is not ready to use. */
  device: SpeechDevice | null;
  /** The devices that this host can install the engine for. */
  devices: SpeechDevice[];
  /** Whether the host has any of the engine's files, such as from an unfinished or older setup. */
  onDisk: boolean;
  /** A setup that is running or that failed. */
  setup:
    | { state: "installing"; device: SpeechDevice; step: "download" | "verify" }
    | { state: "failed"; device: SpeechDevice; reason: string }
    | null;
};

export interface SpeechSetup {
  /** Why Skishes cannot run or install local speech, or null when it can. */
  unavailable: string | null;
  /** Whether the host owner runs the speech process outside Skishes. */
  external: boolean;
  engines: Record<SpeechEngine, SpeechEngineSetup>;
}

export type TaskSchedule =
  | {
      type: "daily";
      /** 24-hour local time in HH:MM format, such as "05:30". */
      timeOfDay: string;
      /** Days of the week (0 = Sunday .. 6 = Saturday). Empty or omitted means every day. */
      weekdays?: number[];
    }
  | {
      type: "interval";
      /** Minutes between runs (1 to 43200, which is 30 days). */
      everyMinutes: number;
    }
  | {
      type: "once";
      /** Unix time in milliseconds for a single run. */
      runAt: number;
    };

export type ScheduledTaskRunStatus = "running" | "complete" | "failed" | "interrupted";

export type ScheduledTaskReporting = "always" | "when-needed";

export interface ScheduledRun {
  id: number;
  occurrenceAt: number;
  trigger: "schedule" | "manual" | "legacy";
  status: "running" | "retrying" | "quiet" | "reported" | "complete" | "failed" | "interrupted" | "missed";
  attempts: number;
  missedCount: number;
  threadId: string | null;
}

export interface ScheduledTask {
  notifyFailures?: boolean;
  lastSuccessAt?: number | null;
  recentStatus?: ScheduledRun["status"] | null;
  id: string;
  agentId: string;
  name: string;
  /** Prompt sent to the agent when the task runs. May be empty for script-only tasks. */
  prompt: string;
  /** Optional command run inside the agent's workspace before (or instead of) waking the agent. */
  script: string | null;
  schedule: TaskSchedule;
  enabled: boolean;
  /** Optional provider override; null uses the agent's default harness. */
  harness: string | null;
  /** Optional model override; null uses the provider's or agent's default. */
  model: string | null;
  /** Optional reasoning level override. */
  effort: string | null;
  /** Fast mode is off by default so scheduled tasks do not silently spend extra credits. */
  fast: boolean;
  reporting: ScheduledTaskReporting;
  nextRunAt: number | null;
  lastRunAt: number | null;
  lastRunThreadId: string | null;
  lastRunStatus: ScheduledTaskRunStatus | null;
  lastRunError: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface CreateScheduledTaskRequest {
  notifyFailures?: boolean;
  name: string;
  prompt?: string;
  script?: string | null;
  schedule: TaskSchedule;
  enabled?: boolean;
  harness?: string | null;
  model?: string | null;
  effort?: string | null;
  fast?: boolean;
  reporting?: ScheduledTaskReporting;
}

export type UpdateScheduledTaskRequest = Partial<CreateScheduledTaskRequest>;

export interface RunScheduledTaskResponse {
  task: ScheduledTask;
  /** The thread opened for an immediate report, or null if the run is quiet or still evaluating a draft. */
  thread: ThreadSummary | null;
}

export interface PushPreferences {
  /** Notify when a scheduled task finishes and opens or updates a thread. */
  scheduled: boolean;
  /** Notify when an agent pauses for an interactive approval or private secret request. */
  approvals: boolean;
  /** Notify when a normal chat reply completes. */
  replies: boolean;
}

export interface PushSubscriptionSummary {
  id: string;
  endpoint: string;
  label: string | null;
  createdAt: number;
  lastUsedAt: number | null;
}

export interface PushStatus {
  /** Base64url-encoded uncompressed P-256 VAPID public key generated by this Skishes host. */
  vapidPublicKey: string;
  preferences: PushPreferences;
  subscriptions: PushSubscriptionSummary[];
}

export interface SubscribePushRequest {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
  label?: string;
}

export interface UnsubscribePushRequest {
  id?: string;
  endpoint?: string;
}

export interface TestPushResponse {
  sent: number;
  failed: number;
  removed: number;
}

/** Events that the host streams to clients over server-sent events. */
export type StreamEvent =
  | { type: "ready" }
  | { type: "thread.upserted"; thread: ThreadSummary }
  | { type: "thread.deleted"; threadId: string }
  | { type: "feed.cleared"; thread: ThreadSummary }
  | { type: "message.created"; message: Message }
  | { type: "message.delta"; threadId: string; messageId: string; text: string }
  /** Replaces the whole text of a streaming message. */
  | { type: "message.text"; threadId: string; messageId: string; text: string }
  | { type: "message.activity"; threadId: string; messageId: string; activity: Activity }
  | { type: "message.attachment"; threadId: string; messageId: string; attachment: Attachment }
  | { type: "message.completed"; message: Message; notify?: false }
  /** A thread's pending follow-ups changed. `followUps` holds them as they are now. */
  | { type: "thread.followups"; threadId: string; followUps: PendingFollowUp[] }
  /** A message's reactions changed. The event has all that are left. */
  | { type: "message.reactions"; threadId: string; messageId: string; reactions: MessageReaction[] }
  /** The person started or turned down the group that a message suggests. */
  | { type: "message.suggestion"; threadId: string; messageId: string; suggestion: GroupSuggestion }
  /** An answer's check-in was planned, cancelled, or finished. */
  | { type: "message.check-in"; threadId: string; messageId: string; checkIn: CheckIn }
  /** Agents were added, changed, or removed. */
  | { type: "agents.changed" }
  /** A harness signed in or out. */
  | { type: "harnesses.changed" }
  /** A person's preferences changed. */
  | { type: "preferences.changed"; preferences: UserPreferences }
  /** Scheduled tasks for an agent were added, changed, removed, or ran. */
  | { type: "tasks.changed"; agentId: string; runStarted?: boolean }
  /** An agent's apps were added, changed, or restored. */
  | { type: "apps.changed"; agentId: string }
  /** A record in one of an agent's apps was written or deleted, by its page or by the agent. */
  | { type: "app.records.changed"; agentId: string; slug: string; collection: string }
  /** A skill in the person's library was added, changed, or removed. */
  | { type: "skills.changed" }
  /** Someone on the host added, changed, or deleted a custom emoji. */
  | { type: "emoji.changed" }
  /** Active memories or memory proposals changed. Only edits to saved entries set activeChanged. */
  /**
   * The memory that an agent shows changed. A change to the person's About you block, which all of
   * their agents share, sends one event per agent, and only the agent that made it has `activeChanged`.
   */
  | { type: "memories.changed"; agentId: string; activeChanged?: boolean; threadId?: string | null }
  /** Interactive approvals or secret requests were created or resolved. `requests` holds them as they are now. */
  | { type: "requests.changed"; threadId: string; agentId: string; requests: PendingRequest[] }
  /** Person-scoped secrets saved on the host changed. */
  | { type: "secrets.changed" }
  /** A person's integration (such as Gmail) connected, disconnected, or changed configuration. */
  | { type: "integrations.changed" }
  | { type: "mcp.changed" }
  /** Household people or invites changed. */
  | { type: "people.changed" }
  /** A person's Web Push subscriptions or notification preferences changed. */
  | { type: "push.changed" }
  /** An agent's Discord or Slack connection was added, changed, removed, or went on or offline. */
  | { type: "connections.changed"; agentId: string }
  /** Sent only to the host owner when an update check finishes or the update settings change. */
  | { type: "updates.changed" }
  /** The host's own state changed, such as a restored copy that the owner activated. Sent to everyone. */
  | { type: "host.changed" };

/** Whether a connection's bot is online. */
export type ConnectionState = "off" | "connecting" | "connected" | "error";

/** How many shared channels one bot may answer in. */
export const MAX_SHARED_CHANNELS = 20;

/** One agent's link to its own Discord or Slack bot. It never carries the bot's tokens. */
export interface ConnectionSummary {
  id: string;
  agentId: string;
  platform: MessagingPlatform;
  /** A disabled connection keeps its settings and tokens but stays offline. */
  enabled: boolean;
  /** The Discord or Slack user ID of the one person who may talk to the bot, or null until linked. */
  linkedUserId: string | null;
  /** Whether this agent's scheduled task results also go to the bot's direct message. */
  deliverScheduled: boolean;
  /**
   * The server channels where anyone may talk to the bot. Empty, which is the default, means that the
   * bot answers only the linked person's direct messages.
   */
  allowedChannelIds: string[];
  /** Whether the bot answers in those channels only when a message mentions it. On by default. */
  channelMentionOnly: boolean;
  state: ConnectionState;
  /** Why the bot is offline, in plain words. */
  error: string | null;
  /** The bot's name, once Skishes has connected. */
  botName: string | null;
  /** The one-time code that the person sends to the bot in a direct message to link their account. */
  linkCode: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface CreateConnectionRequest {
  platform: MessagingPlatform;
  /** Discord's bot token, or Slack's bot token (`xoxb-`). */
  botToken: string;
  /** Slack's app-level token for Socket Mode (`xapp-`). Discord has none. */
  appToken?: string;
}

export interface UpdateConnectionRequest {
  enabled?: boolean;
  deliverScheduled?: boolean;
  /** Replaces the list of shared channels, up to `MAX_SHARED_CHANNELS`. */
  allowedChannelIds?: string[];
  channelMentionOnly?: boolean;
  botToken?: string;
  appToken?: string;
}

export interface ApiErrorBody {
  error: string;
}

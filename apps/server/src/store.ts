import { Database, type SQLQueryBindings } from "bun:sqlite";
import { AsyncLocalStorage } from "node:async_hooks";
import { claudeModelId } from "./harness/chatgpt/claude-subscription.ts";
import type { OutsideContent } from "./mcp/tokens.ts";
import { DEFAULT_KEEP_BACKUPS } from "./update-backups.ts";
import { VAULT_ROUTES, type VaultOwner } from "./store-vaults.ts";
import type { ScryptParams } from "./vault-crypto.ts";
import {
  type CheckIn,
  type GroupSuggestion,
  type GroupWorkMark,
  DEFAULT_COMPACTION_SETTINGS,
  DEFAULT_TITLE_SETTINGS,
  DEFAULT_PREFERENCES,
  DEFAULT_PROFILE_LIMIT,
  isVoiceInterruption,
  isConfettiIntensity,
  readAvatarGaze,
  isFollowUpMode,
  readSkillPermission,
  isWebPermission,
  readNewAgentModel,
  readPinnedAgents,
  isPalette,
  isThemePreference,
  readFontPreference,
  type Activity,
  type AgentArtifact,
  type AppRecord,
  type AppRecordCollection,
  type AppVersion,
  type CompactionSettings,
  type TitleSettings,
  type ApprovalDetailRow,
  type ApprovalAlwaysOption,
  type ApprovalFile,
  type SkillScan,
  type Attachment,
  type MemoryBlock,
  type MemoryEntry,
  type MemoryProposalAction,
  type MemorySource,
  type MemoryStatus,
  type Message,
  type MessageCard,
  type MessageRole,
  type MessageSearchHit,
  type MessageSearchPart,
  type MessageStats,
  type MessageStatus,
  type MessagingPlatform,
  type PendingRequest,
  type PendingRequestStatus,
  type PersonRole,
  type PushPreferences,
  type QuestionAnswer,
  type QuestionItem,
  type MessageReaction,
  type PushSubscriptionSummary,
  type ScheduledTask,
  type ScheduledRun,
  type ScheduledTaskReporting,
  type ScheduledTaskRunStatus,
  type SecretRequestField,
  type TaskSchedule,
  type ThreadSource,
  type ThreadStatus,
  type ThreadSummary,
  type ReleaseChannel,
  type UpdatePreferencesRequest,
  type UpdateSettings,
  type UserPreferences,
  type PasscodeStrength,
} from "@skishes/protocol";
import { SCHEMA_VERSION } from "./schema-version.ts";

export { SCHEMA_VERSION };

/** A route from VAULT_ROUTES with its method's types erased, as the store applies it. */
type AnyVaultRoute =
  | { by: "agent"; owner: (...args: unknown[]) => VaultOwner | "host" | "all"; withHost?: (vault: unknown, host: unknown) => unknown; merge?: (results: unknown[], ...args: unknown[]) => unknown }
  | { by: "row"; table: string; column?: string; id: (...args: unknown[]) => string | null | undefined }
  | { by: "all"; merge?: (results: unknown[], ...args: unknown[]) => unknown };

/** How much of one outside read, such as a long web page, the thread keeps for comparing memory saves. */
const MAX_OUTSIDE_READ_CHARS = 200_000;
/** The host setting that keeps MCP calls whose outcome is unknown. */
export const MCP_UNKNOWN_OUTCOMES = "mcp-unknown-outcomes";
const UPDATE_BACKUPS_KEEP = "update-backups-keep";

/** The model to save, with an old Claude Code alias replaced by the numbered model. */
function savedModel(harness: string | null, model: string | null): string | null {
  return harness === "claude-subscription" && model ? claudeModelId(model) : model;
}
export const DEFAULT_PERSON_ID = "default";

const DEFAULT_PUSH_PREFERENCES: PushPreferences = {
  scheduled: true,
  approvals: true,
  replies: false,
};

/** How many versions of one page are kept, and how many bytes the versions of all of an agent's pages may take. */
export const MAX_APP_VERSIONS = 200;
const MAX_APP_VERSION_BYTES = 250 * 1024 * 1024;

export interface StoredPushSubscription extends PushSubscriptionSummary {
  personId: string;
  p256dh: string;
  auth: string;
}

export interface StoredPerson {
  id: string;
  username: string;
  name: string;
  role: PersonRole;
  passwordHash: string | null;
  createdAt: number;
  updatedAt: number;
}

interface StoredAuthSession {
  id: string;
  personId: string;
  tokenHash: string;
  kind: "browser" | "cli";
  label: string | null;
  createdAt: number;
  lastUsedAt: number;
  expiresAt: number;
}

interface StoredPersonInvite {
  id: string;
  personId: string;
  tokenHash: string;
  kind: "invite" | "reset";
  createdAt: number;
  expiresAt: number;
  usedAt: number | null;
}

interface PersonRow {
  id: string;
  username: string;
  name: string;
  role: PersonRole;
  password_hash: string | null;
  created_at: number;
  updated_at: number;
}

interface AuthSessionRow {
  id: string;
  person_id: string;
  token_hash: string;
  kind: "browser" | "cli";
  label: string | null;
  created_at: number;
  last_used_at: number;
  expires_at: number;
}

interface PersonInviteRow {
  id: string;
  person_id: string;
  token_hash: string;
  kind: "invite" | "reset";
  created_at: number;
  expires_at: number;
  used_at: number | null;
}

/** Full per-message metadata stored in SQLite, including raw provider fields not exposed to clients. */
export interface StoredMessageMeta extends MessageStats {
  providerMeta?: Record<string, unknown>;
  sessionId?: string;
}

/** A condition for a message query that leaves out the summary cards that mark a compaction. */
const NOT_SUMMARY = "(card IS NULL OR json_extract(card, '$.kind') != 'summary')";
/** The most characters of a thread's latest message that a summary carries, for the sidebar preview. */
const LAST_MESSAGE_LENGTH = 200;
const LATEST_MESSAGE = `FROM messages m WHERE m.thread_id = t.id AND m.text != '' AND ${NOT_SUMMARY} ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1`;
/** When a message arrived. The index messages_by_arrival uses the same expression. */
const ARRIVED_AT = "COALESCE(m.completed_at, m.created_at)";
/**
 * The messages of the thread `t` that the person has not read: finished or failed answers that show
 * something, scheduled reports, and task notices. `isNews` in the web app's unread.ts picks the same ones.
 */
const UNREAD_MESSAGES = `FROM messages m WHERE m.thread_id = t.id AND ${ARRIVED_AT} > COALESCE(t.read_at, 0) AND m.hidden = 0
  AND CASE m.role
    WHEN 'card' THEN json_extract(m.card, '$.kind') IN ('report', 'task-notice')
    WHEN 'assistant' THEN m.status = 'failed' OR (m.status = 'complete'
      AND (m.text != '' OR EXISTS (SELECT 1 FROM attachments a WHERE a.message_id = m.id)))
    ELSE 0 END`;
/**
 * Whether a thread named `t` never has unread messages. The feed's card stands for a run or an
 * agents' thread that the person never wrote in, a bot's answers arrive on Discord or Slack, and
 * a group that works something out is news only once it ends.
 */
const NEVER_UNREAD = `(t.temporary = 1 OR t.work IS NOT NULL OR t.source IN ('discord', 'slack')
  OR (t.source IN ('schedule', 'agent') AND t.replied_at IS NULL))`;
/** The memory proposals of the thread `t` that the person has not seen. */
const UNSEEN_PROPOSALS = "FROM memories m WHERE m.thread_id = t.id AND m.status = 'proposed' AND m.created_at > COALESCE(t.read_at, 0)";
/** Selects thread summaries from `threads`, named `t`: every column, and the columns that every summary adds. */
const THREAD_SELECT = `SELECT t.*,
  (SELECT COUNT(*) FROM memories m WHERE m.thread_id = t.id AND m.status = 'proposed') AS pending_proposals,
  (SELECT COUNT(*) ${UNSEEN_PROPOSALS}) AS unseen_proposals,
  CASE WHEN ${NEVER_UNREAD} THEN 0 ELSE (SELECT COUNT(*) ${UNREAD_MESSAGES}) END AS unread,
  (SELECT COUNT(*) FROM pending_requests r WHERE r.thread_id = t.id AND r.status = 'pending') AS pending_requests,
  EXISTS (SELECT 1 FROM pending_requests r WHERE r.thread_id = t.id AND r.status = 'pending' AND r.kind = 'question') AS pending_question,
  (SELECT m.role ${LATEST_MESSAGE}) AS last_role,
  (SELECT substr(m.text, 1, ${LAST_MESSAGE_LENGTH}) ${LATEST_MESSAGE}) AS last_text,
  (SELECT m.from_agent_id ${LATEST_MESSAGE}) AS last_from_agent_id,
  CASE WHEN t.source = 'agent' THEN (SELECT m.from_agent_id FROM messages m
    WHERE m.thread_id = t.id AND m.from_agent_id IS NOT NULL ORDER BY m.created_at, m.rowid LIMIT 1) END AS from_agent_id,
  (SELECT json_group_array(agent_id) FROM (SELECT agent_id FROM thread_members
    WHERE thread_id = t.id ORDER BY position)) AS member_ids,
  CASE WHEN (t.peer_agent_id IS NOT NULL OR t.source = 'group') AND t.status = 'running' THEN (SELECT m.from_agent_id FROM messages m
    WHERE m.thread_id = t.id AND m.role = 'assistant' ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1) END AS answering_agent_id
  FROM threads t`;
/** A condition for a thread named `t` that `$agentId` owns or shares with other agents. */
const AGENT_IN_THREAD = `(t.agent_id = $agentId OR t.peer_agent_id = $agentId
  OR EXISTS (SELECT 1 FROM thread_members g WHERE g.thread_id = t.id AND g.agent_id = $agentId))`;

interface ThreadRow {
  id: string;
  person_id: string;
  title: string;
  title_edited: number;
  agent_id: string;
  harness: string;
  model: string | null;
  effort: string | null;
  fast: number;
  source: ThreadSource;
  task_id: string | null;
  app: string | null;
  settled_at: number | null;
  pinned_at?: number | null;
  replied_at?: number | null;
  active_at?: number | null;
  read_at?: number | null;
  unread?: number;
  unseen_proposals?: number;
  session_id: string | null;
  memory_snapshot: string | null;
  status: ThreadStatus;
  running_since: number | null;
  created_at: number;
  updated_at: number;
  report_draft: number;
  temporary?: number;
  shared_channel?: number;
  pending_proposals?: number;
  pending_requests?: number;
  pending_question?: number;
  last_role?: MessageRole | null;
  last_text?: string | null;
  last_from_agent_id?: string | null;
  from_agent_id?: string | null;
  peer_agent_id?: string | null;
  member_ids?: string | null;
  paused_turns?: string | null;
  work?: string | null;
  answering_agent_id?: string | null;
}

interface PendingRequestRow {
  id: string;
  person_id: string;
  kind: PendingRequest["kind"];
  thread_id: string;
  message_id: string | null;
  agent_id: string;
  tool_name: string;
  title: string;
  payload: string;
  status: PendingRequestStatus;
  resolution_note: string | null;
  created_at: number;
  resolved_at: number | null;
}

interface MemoryRow {
  id: string;
  person_id: string;
  agent_id: string;
  block: MemoryBlock;
  text: string;
  status: MemoryStatus;
  proposed_action: MemoryProposalAction | null;
  target_id: string | null;
  source: string;
  thread_id: string | null;
  message_id: string | null;
  created_at: number;
  updated_at: number;
}

interface ScheduledTaskRow {
  recent_status?: ScheduledRun["status"];
  notify_failures: number;
  last_success_at: number | null;
  id: string;
  person_id: string;
  agent_id: string;
  name: string;
  prompt: string;
  script: string | null;
  schedule: string;
  enabled: number;
  harness: string | null;
  model: string | null;
  effort: string | null;
  fast: number;
  reporting: ScheduledTaskReporting;
  next_run_at: number | null;
  last_run_at: number | null;
  last_run_thread_id: string | null;
  last_run_status: ScheduledTaskRunStatus | null;
  last_run_error: string | null;
  created_at: number;
  updated_at: number;
}

interface ScheduledBatchRow {
  id: string;
  task_id: string;
  occurrence_at: number;
  message: string;
  status: ScheduledBatchStatus;
  attempts: number;
  next_attempt_at: number | null;
  thread_id: string | null;
  last_error: string | null;
  created_at: number;
  updated_at: number;
}

interface AttachmentRow {
  id: string;
  thread_id: string;
  message_id: string | null;
  name: string;
  mime_type: string;
  size_bytes: number;
  storage_path: string;
  created_at: number;
}

export interface StoredAttachment extends Attachment {
  /** Path relative to the host's attachments folder. */
  storagePath: string;
}

interface MessageRow {
  id: string;
  thread_id: string;
  role: MessageRole;
  text: string;
  activities: string;
  status: MessageStatus;
  error: string | null;
  harness: string | null;
  model: string | null;
  meta: string | null;
  /** The JSON `MessageCard` of a card message. */
  card: string | null;
  voice_call_id: string | null;
  /** The agent that wrote a user message in an inter-agent thread. */
  from_agent_id: string | null;
  /** The JSON `GroupWorkMark` of a goal or a result. */
  work?: string | null;
  group_suggestion?: string | null;
  /** The JSON `CheckIn` that the agent planned with this answer. */
  check_in?: string | null;
  /** The JSON list of `StoredReaction`s, or null when there are none. */
  reactions: string | null;
  created_at: number;
  completed_at: number | null;
}

/** A reaction, and when it was made, so that the agent's next turn can mention the person's new ones. */
interface StoredReaction extends MessageReaction {
  at: number;
}

/** A custom emoji without its picture. */
export interface StoredEmoji {
  name: string;
  description: string;
  /** The person who added it. They may have left the host since. */
  addedBy: string;
  createdAt: number;
}

const EMOJI_COLUMNS = "name, description, added_by AS addedBy, created_at AS createdAt";

/** A harness session that a thread has used. A thread gets a new one when its harness changes. */
interface HarnessSession {
  harness: string;
  sessionId: string;
  threadId: string;
}

/** A turn that an agent owes in a conversation that several agents share. */
export interface OwedTurn {
  agentId: string;
  /** The message that asks for the turn, by the person or by another agent. */
  messageId: string;
  /** The lead's last turn in what a group works out, which has to end with the result. */
  closing?: boolean;
}

/** What a group works out without the person. */
export interface GroupWork {
  /** The message that gave the goal. */
  goalId: string;
  /** The chat where the person asked for it, which gets the result. Without one, the group has it. */
  reportThreadId?: string;
}

export interface StoredThread extends ThreadSummary {
  /** Owning person ID (default "default" for the host owner). */
  personId: string;
  /** Even a thread named "New chat" keeps its title after the person edits it. */
  titleEdited: boolean;
  /** The harness's own session ID, used to resume the conversation. */
  sessionId: string | null;
  /** Frozen memory block copied into instructions when the thread started. */
  memorySnapshot: string | null;
  /** An unpublished scheduled result, including a result that finished quietly. */
  reportDraft: boolean;
  /** Whether a bot holds the thread in a shared Discord or Slack channel. It never changes. */
  sharedChannel?: boolean;
  /**
   * The other agent in a conversation between two agents, which started it. It never changes,
   * because the two agents together identify the conversation.
   */
  peerAgentId?: string;
  /** The turns that wait while a shared conversation is paused. */
  pausedTurns?: OwedTurn[];
  work?: GroupWork;
}

export interface StoredScheduledTask extends ScheduledTask {
  personId: string;
}

/**
 * A pending batch waits for its summary. A delivered one reached the Inbox. A failed one ran
 * out of attempts, and its output stays in the thread of its last attempt.
 */
export type ScheduledBatchStatus = "pending" | "delivered" | "failed";

/** What one run's check script found, saved before Skishes asks the agent for a summary. */
export interface ScheduledBatch {
  id: string;
  taskId: string;
  /** The scheduled time of the run that found it, or the time of a Run now. */
  occurrenceAt: number;
  /** The message that Skishes sends to the agent: the script output and the task's prompt. */
  message: string;
  status: ScheduledBatchStatus;
  /** Summary attempts so far. */
  attempts: number;
  /** When a pending batch may be tried again. */
  nextAttemptAt: number | null;
  /** The Inbox thread of the latest attempt. Retries reuse it. */
  threadId: string | null;
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface StoredMemoryEntry extends MemoryEntry {
  personId: string;
}

/** The person, agent, and slug that identify an app. */
export interface AppKey {
  personId: string;
  agentId: string;
  slug: string;
}

export type AppDisposition = { kind: "renamed"; name: string } | { kind: "deleted" };

function appDisposition(name: string | null): AppDisposition {
  return name === null ? { kind: "deleted" } : { kind: "renamed", name };
}

interface AppRecordRow {
  id: string;
  data: string;
  created_at: number;
  updated_at: number;
}

function appRecord(row: AppRecordRow): AppRecord {
  return { id: row.id, data: JSON.parse(row.data) as AppRecord["data"], createdAt: row.created_at, updatedAt: row.updated_at };
}

export interface LatestAppVersion {
  version: number;
  sha256: string;
  createdAt: number;
}

export type StoredPendingRequest = PendingRequest & { personId: string };

/** An agent's Discord or Slack bot. Its tokens live in `secrets.json`, never here. */
export interface StoredConnection {
  id: string;
  personId: string;
  agentId: string;
  platform: MessagingPlatform;
  enabled: boolean;
  linkedUserId: string | null;
  deliverScheduled: boolean;
  createdAt: number;
  updatedAt: number;
}

/** One full-text search hit across an agent's past messages. */
interface ConversationSearchHit {
  threadId: string;
  threadTitle: string;
  threadSource: ThreadSource;
  messageId: string;
  role: MessageRole;
  snippet: string;
  createdAt: number;
}

interface FleetConversationSearchHit extends ConversationSearchHit {
  agentId: string;
}

interface FleetThreadSummary {
  id: string;
  agentId: string;
  title: string;
  source: ThreadSource;
  taskId: string | null;
  settled: boolean;
  status: ThreadStatus;
  messageCount: number;
  createdAt: number;
  updatedAt: number;
}

interface FleetAssistantTurnRow {
  agentId: string;
  threadId: string;
  source: ThreadSource;
  taskId: string | null;
  reportDraft: boolean;
  status: MessageStatus;
  harness: string | null;
  model: string | null;
  stats: MessageStats | null;
  createdAt: number;
}

/** One answer's numbers, for Settings → Usage. */
export interface UsageRow {
  personId: string;
  agentId: string;
  threadId: string;
  source: ThreadSource;
  taskId: string | null;
  failed: boolean;
  harness: string | null;
  model: string | null;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  modelRequests: number;
  costUsd: number | null;
}

/** A whole, non-negative count from JSON metadata, or 0. */
function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

interface MessagePatch {
  text?: string;
  activities?: Activity[];
  status?: MessageStatus;
  error?: string | null;
  meta?: StoredMessageMeta | null;
  card?: MessageCard;
  completedAt?: number | null;
}

/** Raised when a call needs a private Skish's vault, and its vault is closed. */
export class VaultLockedError extends Error {
  constructor(readonly personId: string, readonly agentId: string) {
    super("This Skish is in your private space, which is locked. Unlock it first.");
  }
}

/**
 * Who is reading through the store: a browser session with the vaults that it unlocked, or a
 * Skish's turn with its own vault. A call made with no viewer, such as by the scheduler, sees
 * every open vault.
 */
export interface Viewer {
  /** The session, as `streamScope` names it, or null for a turn. */
  session: string | null;
  /** Set for a Skish's turn, which does not see other private Skishes at all, not even their names. */
  turn?: true;
  /** The keys (`vaultKey`) of the vaults that the viewer may read. */
  vaults: ReadonlySet<string>;
}

/**
 * The key of a conversation's calls of one MCP tool, for the calls whose outcome is unknown. A
 * scheduled run also names its task, because each run has a new thread.
 */
export function mcpOutcomeKey(personId: string, threadId: string, tool: string, taskId?: string | null): string {
  return `${personId}:${threadId}:${tool}${taskId ? `:${taskId}` : ""}`;
}

/** Whether two `mcpOutcomeKey`s cover the same calls: one conversation's, or those of all runs of one task. */
function sameMcpCalls(a: string, b: string): boolean {
  if (a === b) return true;
  const [personA, , toolA, taskA] = a.split(":");
  const [personB, , toolB, taskB] = b.split(":");
  return taskA !== undefined && taskA === taskB && personA === personB && toolA === toolB;
}

/** The conversation that a `mcpOutcomeKey` names. */
export function mcpOutcomeThread(key: string): string {
  return key.split(":")[1] ?? "";
}

/** The key of one person's Skish in the store's set of private Skishes. */
export function vaultKey(personId: string, agentId: string): string {
  return `${personId}/${agentId}`;
}

export class Store {
  private readonly hostDb: Database;
  /** The database that the current call uses, while a routed call runs. See store-vaults.ts. */
  private scope: Database | null = null;
  private readonly lockedAgents = new Set<string>();
  private readonly openVaults = new Map<string, Database>();
  /** An empty database that refuses writes. It answers for a private Skish whose vault is closed. */
  private sealedDb: Database | null = null;
  private readonly viewers = new AsyncLocalStorage<Viewer>();
  /**
   * Called after each call that used an open vault, with the vault's key and the session that made
   * the call, so that its owner can save it and count the session as active.
   */
  onVaultUse: ((key: string, session: string | null) => void) | null = null;

  constructor(path: string) {
    this.hostDb = new Database(path, { create: true, strict: true });
    this.hostDb.run("PRAGMA journal_mode = WAL");
    this.hostDb.run("PRAGMA foreign_keys = ON");
    this.migrate();
    this.installVaultRoutes();
  }

  /** The database for the current call: `skishes.db`, or a vault while a call routes to one. */
  get db(): Database {
    return this.scope ?? this.hostDb;
  }

  close(): void {
    this.hostDb.close();
    this.sealedDb?.close();
  }

  // Private Skishes

  /** Records whether one person's Skish is locked. A private Skish's rows live only in its vault. */
  setLocked(personId: string, agentId: string, locked: boolean): void {
    if (locked) this.lockedAgents.add(vaultKey(personId, agentId));
    else this.lockedAgents.delete(vaultKey(personId, agentId));
  }

  isLocked(personId: string, agentId: string): boolean {
    return this.lockedAgents.has(vaultKey(personId, agentId));
  }

  isVaultOpen(personId: string, agentId: string): boolean {
    return this.openVaults.has(vaultKey(personId, agentId));
  }

  /**
   * Starts answering a private Skish's calls from `db`, its decrypted vault. Brings the vault's
   * tables up to this build's schema, and marks work that stopped while it was open as interrupted.
   */
  attachVault(personId: string, agentId: string, db: Database): void {
    const key = vaultKey(personId, agentId);
    if (!this.lockedAgents.has(key)) throw new Error(`${key} is not a private Skish.`);
    db.run("PRAGMA foreign_keys = ON");
    db.run("PRAGMA temp_store = MEMORY");
    this.within(db, () => {
      this.migrate();
      this.recoverInterrupted();
    });
    this.openVaults.set(key, db);
  }

  /** Brings a new, empty vault up to this build's tables, before a Skish's rows are copied into it. */
  prepareVault(db: Database): void {
    db.run("PRAGMA foreign_keys = ON");
    this.within(db, () => this.migrate());
  }

  /** Stops answering from a vault. The caller saves and closes it. */
  detachVault(personId: string, agentId: string): Database | null {
    const key = vaultKey(personId, agentId);
    const db = this.openVaults.get(key) ?? null;
    this.openVaults.delete(key);
    return db;
  }

  /** The person's Skishes whose vaults are open. */
  openVaultKeys(): string[] {
    return [...this.openVaults.keys()];
  }

  /**
   * Runs `run`, and everything that it starts, as `viewer`: a vault that the viewer may not read
   * answers as if it were closed. The HTTP layer runs each request as its session, and the chat
   * runs each turn as its Skish.
   */
  asViewer<T>(viewer: Viewer, run: () => T): T {
    return this.viewers.run(viewer, run);
  }

  /** Runs `run` as one Skish, which reads its own vault and does not see any other private Skish. */
  asAgent<T>(personId: string, agentId: string, run: () => T): T {
    return this.viewers.run({ session: null, turn: true, vaults: new Set([vaultKey(personId, agentId)]) }, run);
  }

  /** Whether the current call acts for a private Skish, whose errors can quote its conversations. */
  actsForPrivateSkish(): boolean {
    const viewer = this.viewers.getStore();
    return viewer?.turn === true && [...viewer.vaults].some((key) => this.lockedAgents.has(key));
  }

  /** Runs `run` with no viewer, so that it sees every open vault. Only the host's own checks use it. */
  asHost<T>(run: () => T): T {
    return this.viewers.exit(run);
  }

  /** Whether the current viewer may read a private Skish's vault. It does not say whether the vault is open. */
  canView(personId: string, agentId: string): boolean {
    const viewer = this.viewers.getStore();
    return !viewer || viewer.vaults.has(vaultKey(personId, agentId));
  }

  /** Whether the current reader is another Skish's turn, from which a private Skish is hidden. */
  hidesAgent(personId: string, agentId: string): boolean {
    const viewer = this.viewers.getStore();
    return viewer?.turn === true && !viewer.vaults.has(vaultKey(personId, agentId));
  }

  /** The key of the open vault that holds a thread, or null when the thread is in `skishes.db` or nowhere. */
  vaultOfThread(threadId: string): string | null {
    for (const [key, db] of this.openVaults) {
      if (db.query("SELECT 1 FROM threads WHERE id = ? LIMIT 1").get(threadId)) return key;
    }
    return null;
  }

  /** The open vaults that the current viewer may read. */
  private visibleVaults(): Array<[string, Database]> {
    const viewer = this.viewers.getStore();
    const open = [...this.openVaults];
    return viewer ? open.filter(([key]) => viewer.vaults.has(key)) : open;
  }

  /** Runs `run` with `db` as the store's database. Calls inside it keep that database. */
  private within<T>(db: Database, run: () => T): T {
    const previous = this.scope;
    this.scope = db;
    try {
      return run();
    } catch (error) {
      if (db === this.sealedDb && /readonly/i.test(String((error as { code?: unknown }).code ?? (error as Error).message))) {
        throw new VaultLockedError("", "");
      }
      throw error;
    } finally {
      this.scope = previous;
    }
  }

  private sealed(): Database {
    if (this.sealedDb) return this.sealedDb;
    const db = new Database(":memory:", { strict: true });
    this.within(db, () => this.migrate());
    db.run("PRAGMA query_only = ON");
    this.sealedDb = db;
    return db;
  }

  // A private Skish's files. See vault-files.ts, which checks paths and sizes.

  listVaultFiles(_agentId: string, _personId: string): Array<{ path: string; sizeBytes: number; modifiedAt: number }> {
    return this.db.query("SELECT path, length(data) AS sizeBytes, modified_at AS modifiedAt FROM vault_files ORDER BY path").all() as Array<{ path: string; sizeBytes: number; modifiedAt: number }>;
  }

  readVaultFile(_agentId: string, path: string, _personId: string): Buffer | null {
    const row = this.db.query("SELECT data FROM vault_files WHERE path = $path").get({ path }) as { data: Uint8Array } | null;
    return row && Buffer.from(row.data);
  }

  writeVaultFile(_agentId: string, path: string, data: Uint8Array, _personId: string): void {
    if (this.db === this.hostDb) throw new Error("Only a private Skish keeps files in its vault.");
    this.db
      .query("INSERT INTO vault_files (path, data, modified_at) VALUES ($path, $data, $now) ON CONFLICT (path) DO UPDATE SET data = $data, modified_at = $now")
      .run({ path, data, now: Date.now() });
  }

  renameVaultFile(_agentId: string, from: string, to: string, _personId: string): void {
    this.db.query("UPDATE vault_files SET path = $to WHERE path = $from").run({ from, to });
  }

  /** Returns whether the file existed. */
  deleteVaultFile(_agentId: string, path: string, _personId: string): boolean {
    return this.db.query("DELETE FROM vault_files WHERE path = $path").run({ path }).changes > 0;
  }

  /** Wraps each method in VAULT_ROUTES so that it runs in the right database. */
  private installVaultRoutes(): void {
    const self = this as unknown as Record<string, (...args: unknown[]) => unknown>;
    for (const [name, route] of Object.entries(VAULT_ROUTES) as Array<[string, AnyVaultRoute]>) {
      const original = (Store.prototype as unknown as Record<string, (...args: unknown[]) => unknown>)[name]!;
      const generator = original.constructor.name === "GeneratorFunction";
      self[name] = (...args: unknown[]) => {
        // Without a private Skish, and inside a routed call, the method runs as written.
        if (this.scope || this.lockedAgents.size === 0) return original.apply(this, args);
        return this.route(route, original, generator, args);
      };
    }
  }

  private route(route: AnyVaultRoute, original: (...args: unknown[]) => unknown, generator: boolean, args: unknown[]): unknown {
    const session = this.viewers.getStore()?.session ?? null;
    const call = (db: Database, key: string | null) => {
      const result = this.within(db, () => original.apply(this, args));
      if (key) this.onVaultUse?.(key, session);
      return generator ? this.scopedIterator(db, key, result as Iterator<unknown>) : result;
    };
    const everywhere = (merge?: (results: unknown[], ...args: unknown[]) => unknown) => {
      const results = [call(this.hostDb, null), ...this.visibleVaults().map(([key, db]) => call(db, key))];
      return merge ? merge(results, ...args) : (results as unknown[][]).flat();
    };
    switch (route.by) {
      case "all":
        return everywhere(route.merge);
      case "agent": {
        const owner = route.owner(...args);
        if (owner === "all") return everywhere(route.merge);
        if (owner === "host") return call(this.hostDb, null);
        const key = vaultKey(owner.personId, owner.agentId);
        if (!this.lockedAgents.has(key)) return call(this.hostDb, null);
        const vault = this.canView(owner.personId, owner.agentId) ? this.openVaults.get(key) : undefined;
        let result: unknown;
        try {
          result = vault ? call(vault, key) : call(this.sealed(), null);
        } catch (error) {
          if (error instanceof VaultLockedError) throw new VaultLockedError(owner.personId, owner.agentId);
          throw error;
        }
        return route.withHost ? route.withHost(result, call(this.hostDb, null)) : result;
      }
      case "row": {
        const id = route.id(...args);
        if (id) {
          const column = route.column ?? "id";
          for (const [key, db] of this.visibleVaults()) {
            if (db.query(`SELECT 1 FROM ${route.table} WHERE ${column} = ? LIMIT 1`).get(id)) return call(db, key);
          }
        }
        return call(this.hostDb, null);
      }
    }
  }

  /** Reads a generator's rows in its database, one `next()` at a time. */
  private scopedIterator<T>(db: Database, key: string | null, inner: Iterator<T>): IterableIterator<T> {
    const session = this.viewers.getStore()?.session ?? null;
    const step = <R>(run: () => R): R => {
      const result = this.within(db, run);
      if (key) this.onVaultUse?.(key, session);
      return result;
    };
    return {
      [Symbol.iterator]() {
        return this;
      },
      next: (...value: [] | [unknown]) => step(() => inner.next(...value)),
      return: (value?: unknown) => step(() => inner.return?.(value) ?? { done: true, value: value as T }),
      throw: (error?: unknown) => step(() => {
        if (inner.throw) return inner.throw(error);
        throw error;
      }),
    } as IterableIterator<T>;
  }

  /** Runs a query and maps each row that it returns. */
  private all<Row, T>(sql: string, params: SQLQueryBindings, map: (row: Row) => T): T[] {
    return (this.db.query(sql).all(params) as Row[]).map(map);
  }

  /** Runs a query and maps its first row, or returns null when it returns none. */
  private one<Row, T>(sql: string, params: SQLQueryBindings, map: (row: Row) => T): T | null {
    const row = this.db.query(sql).get(params) as Row | null;
    return row ? map(row) : null;
  }

  private migrate(): void {
    const { user_version: version } = this.db.query("PRAGMA user_version").get() as {
      user_version: number;
    };
    if (version >= SCHEMA_VERSION) return;
    if (version < 1) this.createV1();
    if (version < 2) this.migrateToV2();
    if (version < 3) this.migrateToV3();
    if (version < 4) this.migrateToV4();
    if (version < 5) this.migrateToV5();
    if (version < 6) this.migrateToV6();
    if (version < 7) this.migrateToV7();
    if (version < 8) this.migrateToV8();
    if (version < 9) this.migrateToV9();
    if (version < 10) this.migrateToV10();
    if (version < 11) this.migrateToV11();
    if (version < 12) this.migrateToV12();
    if (version < 13) this.migrateToV13();
    if (version < 14) this.migrateToV14();
    if (version < 15) this.migrateToV15();
    if (version < 16) this.migrateToV16();
    if (version < 17) this.migrateToV17();
    if (version < 18) this.migrateToV18();
    if (version < 19) this.migrateToV19();
    if (version < 20) this.migrateToV20();
    if (version < 21) this.migrateToV21();
    if (version < 22) this.migrateToV22();
    if (version < 23) this.migrateToV23();
    if (version < 24) this.migrateToV24();
    if (version < 25) this.migrateToV25();
    if (version < 26) this.migrateToV26();
    if (version < 27) this.migrateToV27();
    if (version < 28) this.migrateToV28();
    if (version < 29) this.migrateToV29();
    if (version < 30) this.migrateToV30();
    if (version < 31) this.migrateToV31();
    if (version < 32) this.migrateToV32();
    if (version < 33) this.migrateToV33();
    if (version < 34) this.migrateToV34();
    if (version < 35) this.migrateToV35();
    if (version < 36) this.migrateToV36();
    if (version < 37) this.migrateToV37();
    if (version < 38) this.migrateToV38();
    if (version < 39) this.migrateToV39();
    if (version < 40) this.migrateToV40();
    if (version < 41) this.migrateToV41();
    if (version < 42) this.migrateToV42();
    if (version < 43) this.migrateToV43();
    if (version < 44) this.migrateToV44();
    if (version < 45) this.migrateToV45();
    if (version < 46) this.migrateToV46();
    if (version < 47) this.migrateToV47();
    if (version < 48) this.migrateToV48();
    if (version < 49) this.migrateToV49();
    if (version < 50) this.migrateToV50();
    if (version < 51) this.migrateToV51();
    if (version < 52) this.migrateToV52();
    if (version < 53) this.migrateToV53();
    if (version < 54) this.migrateToV54();
    if (version < 55) this.migrateToV55();
    if (version < 56) this.migrateToV56();
    if (version < 57) this.migrateToV57();
    if (version < 58) this.migrateToV58();
    if (version < 59) this.migrateToV59();
    if (version < 60) this.migrateToV60();
  }

  /** Marks the threads that a bot holds in a shared channel, where other people read and write. */
  private migrateToV60(): void {
    this.db.transaction(() => {
      const column = this.db.query("SELECT 1 FROM pragma_table_info('threads') WHERE name = 'shared_channel'").get();
      if (!column) this.db.run("ALTER TABLE threads ADD COLUMN shared_channel INTEGER NOT NULL DEFAULT 0");
      this.db.run(`UPDATE threads SET shared_channel = 1
        WHERE id IN (
          SELECT thread_id FROM connection_conversations WHERE conversation_key LIKE 'channel:%' OR conversation_key LIKE 'others:%'
          UNION
          SELECT thread_id FROM outside_reads WHERE tool = 'shared_channel'
        )`);
      this.db.run("PRAGMA user_version = 60");
    })();
  }

  /** Adds the check-in that an agent plans with an answer, and the answers that the person never sees. */
  private migrateToV59(): void {
    this.db.transaction(() => {
      const columns = new Set(this.all("SELECT name FROM pragma_table_info('messages')", {}, (row: { name: string }) => row.name));
      if (!columns.has("check_in")) this.db.run("ALTER TABLE messages ADD COLUMN check_in TEXT");
      if (!columns.has("hidden")) this.db.run("ALTER TABLE messages ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0");
      this.db.run("CREATE INDEX IF NOT EXISTS messages_waiting_check_in ON messages (thread_id) WHERE json_extract(check_in, '$.status') = 'waiting'");
      this.db.run("PRAGMA user_version = 59");
    })();
  }

  /** Records how far the person has read each thread. What is there already counts as read. */
  private migrateToV58(): void {
    this.db.transaction(() => {
      const column = this.db.query("SELECT 1 FROM pragma_table_info('threads') WHERE name = 'read_at'").get();
      if (!column) this.db.run("ALTER TABLE threads ADD COLUMN read_at INTEGER");
      this.db.query("UPDATE threads SET read_at = $now WHERE read_at IS NULL").run({ now: Date.now() });
      this.db.run("CREATE INDEX IF NOT EXISTS messages_by_arrival ON messages(thread_id, COALESCE(completed_at, created_at))");
      this.db.run("PRAGMA user_version = 58");
    })();
  }

  /** Gives a private Skish files, which only its vault holds. The table in `skishes.db` stays empty. */
  private migrateToV57(): void {
    this.db.transaction(() => {
      this.db.run("CREATE TABLE IF NOT EXISTS vault_files (path TEXT PRIMARY KEY, data BLOB NOT NULL, modified_at INTEGER NOT NULL)");
      this.db.run("PRAGMA user_version = 57");
    })();
  }

  /**
   * Gives each person one private space with one lock, in place of a lock for each private Skish.
   * Skishes from before are not carried over: `Vaults.outdated` finds them, and the host deletes them.
   */
  private migrateToV56(): void {
    this.db.transaction(() => {
      this.db.run(`
        CREATE TABLE IF NOT EXISTS private_spaces (
          person_id TEXT PRIMARY KEY,
          strength TEXT NOT NULL,
          kdf TEXT NOT NULL,
          device INTEGER NOT NULL,
          passcode_wrap TEXT NOT NULL,
          recovery_wrap TEXT NOT NULL,
          failed_tries INTEGER NOT NULL,
          retry_at INTEGER,
          passcode_changed_at INTEGER NOT NULL,
          recovery_made_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS private_space_passkeys (
          person_id TEXT NOT NULL,
          credential_id TEXT NOT NULL,
          label TEXT NOT NULL,
          salt TEXT NOT NULL,
          wrap TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (person_id, credential_id)
        );
      `);
      for (const table of ["vault_locks", "vault_passkeys", "private_keys", "passkey_wraps"]) this.db.run(`DROP TABLE IF EXISTS ${table}`);
      this.db.run("PRAGMA user_version = 56");
    })();
  }

  /** Ties each device's notifications to the sign-in that turned them on. */
  private migrateToV55(): void {
    this.db.transaction(() => {
      const column = this.db.query("SELECT 1 FROM pragma_table_info('push_subscriptions') WHERE name = 'session_id'").get();
      if (!column) this.db.run("ALTER TABLE push_subscriptions ADD COLUMN session_id TEXT");
      this.db.run("PRAGMA user_version = 55");
    })();
  }

  /**
   * Gives each private Skish its own passcode, recovery key, passkeys, and count of wrong tries,
   * in place of one passcode for each person. A person's private key from schema 52 opened the
   * vaults of that time, so its tables are dropped only when nobody set one.
   */
  private migrateToV54(): void {
    this.db.transaction(() => {
      this.db.run(`
        CREATE TABLE IF NOT EXISTS vault_locks (
          person_id TEXT NOT NULL,
          agent_id TEXT NOT NULL,
          strength TEXT NOT NULL,
          kdf TEXT NOT NULL,
          device INTEGER NOT NULL,
          passcode_wrap TEXT NOT NULL,
          recovery_wrap TEXT NOT NULL,
          failed_tries INTEGER NOT NULL DEFAULT 0,
          retry_at INTEGER,
          passcode_changed_at INTEGER NOT NULL,
          recovery_made_at INTEGER NOT NULL,
          PRIMARY KEY (person_id, agent_id)
        )`);
      this.db.run(`
        CREATE TABLE IF NOT EXISTS vault_passkeys (
          person_id TEXT NOT NULL,
          agent_id TEXT NOT NULL,
          credential_id TEXT NOT NULL,
          label TEXT NOT NULL,
          salt TEXT NOT NULL,
          wrap TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (person_id, agent_id, credential_id)
        )`);
      const used = this.db.query("SELECT 1 FROM private_keys LIMIT 1").get();
      if (!used) {
        this.db.run("DROP TABLE IF EXISTS passkey_wraps");
        this.db.run("DROP TABLE IF EXISTS private_keys");
      }
      this.db.run("PRAGMA user_version = 54");
    })();
  }

  /** Lets a passkey with the PRF extension, such as Face ID or Touch ID, unwrap a person's private key. */
  private migrateToV53(): void {
    this.db.transaction(() => {
      this.db.run(`
        CREATE TABLE IF NOT EXISTS passkey_wraps (
          person_id TEXT NOT NULL,
          credential_id TEXT NOT NULL,
          label TEXT NOT NULL,
          salt TEXT NOT NULL,
          wrap TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (person_id, credential_id)
        )`);
      this.db.run("PRAGMA user_version = 53");
    })();
  }

  /**
   * Adds each person's private key for private Skishes, and the table in which a vault keeps its
   * Skish's instructions. The host database never holds rows in the second one.
   */
  private migrateToV52(): void {
    this.db.transaction(() => {
      this.db.run(`
        CREATE TABLE IF NOT EXISTS private_keys (
          person_id TEXT PRIMARY KEY,
          kind TEXT NOT NULL,
          kdf TEXT NOT NULL,
          device INTEGER NOT NULL,
          passcode_wrap TEXT NOT NULL,
          recovery_wrap TEXT NOT NULL,
          failed_tries INTEGER NOT NULL DEFAULT 0,
          retry_at INTEGER,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        )`);
      this.db.run("CREATE TABLE IF NOT EXISTS vault_profile (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
      this.db.run("PRAGMA user_version = 52");
    })();
  }

  /** Lets a person start a temporary chat, which Skishes deletes when they leave it. */
  private migrateToV51(): void {
    this.db.transaction(() => {
      const column = this.db.query("SELECT 1 FROM pragma_table_info('threads') WHERE name = 'temporary'").get();
      if (!column) this.db.run("ALTER TABLE threads ADD COLUMN temporary INTEGER NOT NULL DEFAULT 0");
      this.db.run("PRAGMA user_version = 51");
    })();
  }

  /**
   * Gives everyone the accent of the open agent's avatar once, when that became the default. Each
   * saved row holds every preference, so an "off" says nothing about whether the person chose it.
   */
  private migrateToV50(): void {
    this.db.transaction(() => {
      this.db.run(`UPDATE preferences SET data = json_remove(data, '$.avatarAccent')
                   WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.avatarAccent') END = 0`);
      this.db.run("PRAGMA user_version = 50");
    })();
  }

  /** Lets a person pin a thread under its agent in the sidebar. */
  private migrateToV49(): void {
    this.db.transaction(() => {
      const column = this.db.query("SELECT 1 FROM pragma_table_info('threads') WHERE name = 'pinned_at'").get();
      if (!column) this.db.run("ALTER TABLE threads ADD COLUMN pinned_at INTEGER");
      this.db.run("PRAGMA user_version = 49");
    })();
  }

  /**
   * Lets a message have several reactions, each with its agent, and adds custom emoji. An agent's
   * older reaction goes to the thread's own agent, which leads a group.
   */
  private migrateToV48(): void {
    this.db.transaction(() => {
      const columns = new Set(this.all("SELECT name FROM pragma_table_info('messages')", {}, (row: { name: string }) => row.name));
      if (!columns.has("reactions")) this.db.run("ALTER TABLE messages ADD COLUMN reactions TEXT");
      if (columns.has("reaction")) {
        this.db.run(`UPDATE messages SET reactions = json_array(
                       CASE role WHEN 'user'
                         THEN json_object('emoji', reaction, 'agentId', (SELECT agent_id FROM threads WHERE id = thread_id), 'at', COALESCE(reacted_at, created_at))
                         ELSE json_object('emoji', reaction, 'at', COALESCE(reacted_at, created_at)) END)
                     WHERE reaction IS NOT NULL`);
        this.db.run("ALTER TABLE messages DROP COLUMN reaction");
        this.db.run("ALTER TABLE messages DROP COLUMN reacted_at");
      }
      this.db.run(`CREATE TABLE IF NOT EXISTS custom_emoji (
        name TEXT PRIMARY KEY,
        description TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        image BLOB NOT NULL,
        added_by TEXT NOT NULL,
        created_at INTEGER NOT NULL
      )`);
      this.db.run("PRAGMA user_version = 48");
    })();
  }

  /** Adds the group that an agent suggests with an answer. */
  private migrateToV47(): void {
    this.db.transaction(() => {
      const column = this.db.query("SELECT 1 FROM pragma_table_info('messages') WHERE name = 'group_suggestion'").get();
      if (!column) this.db.run("ALTER TABLE messages ADD COLUMN group_suggestion TEXT");
      this.db.run("CREATE INDEX IF NOT EXISTS messages_group_suggestion ON messages (created_at) WHERE group_suggestion IS NOT NULL");
      this.db.run("PRAGMA user_version = 47");
    })();
  }

  /** Adds what a group works out without the person, and marks its goal and its result. */
  private migrateToV46(): void {
    this.db.transaction(() => {
      for (const table of ["threads", "messages"]) {
        const column = this.db.query(`SELECT 1 FROM pragma_table_info('${table}') WHERE name = 'work'`).get();
        if (!column) this.db.run(`ALTER TABLE ${table} ADD COLUMN work TEXT`);
      }
      this.db.run("PRAGMA user_version = 46");
    })();
  }

  /**
   * Adds group chats: the agents of each one in order, the lead first, and the turns that wait
   * while a shared conversation is paused. A conversation between two agents keeps its two
   * agents on the thread itself, where a unique index allows one for each pair.
   */
  private migrateToV45(): void {
    this.db.transaction(() => {
      this.db.run(`
        CREATE TABLE IF NOT EXISTS thread_members (
          thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          agent_id TEXT NOT NULL,
          position INTEGER NOT NULL,
          PRIMARY KEY (thread_id, agent_id)
        )`);
      const column = this.db.query("SELECT 1 FROM pragma_table_info('threads') WHERE name = 'paused_turns'").get();
      if (!column) this.db.run("ALTER TABLE threads ADD COLUMN paused_turns TEXT");
      this.db.run("PRAGMA user_version = 45");
    })();
  }

  /**
   * Records each thread's latest activity: the person's newest message or the end of the newest
   * turn. The sidebar orders the agents by it, so that starting a scheduled run or adding a card
   * does not move an agent. Existing threads take it from their messages.
   */
  /** Lets the person allow an MCP tool for an agent without a card for each call. */
  private migrateToV44(): void {
    this.db.transaction(() => {
      const column = this.db.query("SELECT 1 FROM pragma_table_info('mcp_grants') WHERE name = 'always_allow'").get();
      if (!column) this.db.run("ALTER TABLE mcp_grants ADD COLUMN always_allow INTEGER NOT NULL DEFAULT 0");
      this.db.run("PRAGMA user_version = 44");
    })();
  }

  private migrateToV43(): void {
    this.db.transaction(() => {
      const column = this.db.query("SELECT 1 FROM pragma_table_info('threads') WHERE name = 'active_at'").get();
      if (!column) this.db.run("ALTER TABLE threads ADD COLUMN active_at INTEGER");
      this.db.run(`UPDATE threads SET active_at = (
                     SELECT MAX(CASE m.role WHEN 'user' THEN m.created_at WHEN 'assistant' THEN m.completed_at END)
                     FROM messages m WHERE m.thread_id = threads.id)`);
      this.db.run("PRAGMA user_version = 43");
    })();
  }

  /**
   * Removes the feed notices whose thread is gone: a message from another agent, or a new
   * Discord or Slack conversation. Before, deleting a thread left its notice linking nowhere.
   */
  private migrateToV41(): void {
    this.db.transaction(() => {
      this.db.run(`DELETE FROM messages
                   WHERE role = 'card' AND json_extract(card, '$.kind') IN ('agent-message', 'thread-started')
                     AND json_extract(card, '$.threadId') NOT IN (SELECT id FROM threads)`);
      this.db.run("PRAGMA user_version = 41");
    })();
  }

  /**
   * A person's memory settings, which all of their agents share. The About you limit moved here
   * from each agent's settings when the About you block became the person's (see docs/memory.md).
   */
  private migrateToV42(): void {
    this.db.transaction(() => {
      this.db.run(`
        CREATE TABLE IF NOT EXISTS memory_settings (
          person_id TEXT PRIMARY KEY,
          profile_limit INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        )`);
      this.db.run("CREATE INDEX IF NOT EXISTS memories_by_person_block ON memories(person_id, block, status)");
      this.db.run("PRAGMA user_version = 42");
    })();
  }

  private migrateToV36(): void {
    this.db.transaction(() => {
      if (this.db.query("SELECT 1 FROM pragma_table_info('scheduled_tasks') WHERE name = 'notify_failures'").get()) {
        this.db.run("PRAGMA user_version = 36");
        return;
      }
      this.db.run("ALTER TABLE scheduled_tasks ADD COLUMN notify_failures INTEGER NOT NULL DEFAULT 1");
      this.db.run("ALTER TABLE scheduled_tasks ADD COLUMN failing INTEGER NOT NULL DEFAULT 0");
      this.db.run("ALTER TABLE scheduled_tasks ADD COLUMN last_success_at INTEGER");
      this.db.run("UPDATE scheduled_tasks SET last_success_at = last_run_at WHERE last_run_status = 'complete'");
      this.db.run(`CREATE TABLE scheduled_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id TEXT NOT NULL REFERENCES scheduled_tasks(id) ON DELETE CASCADE,
        occurrence_at INTEGER NOT NULL,
        trigger TEXT NOT NULL,
        status TEXT NOT NULL,
        attempts INTEGER NOT NULL,
        missed_count INTEGER NOT NULL DEFAULT 0,
        batch_id TEXT UNIQUE,
        thread_id TEXT REFERENCES threads(id) ON DELETE SET NULL
      )`);
      this.db.run("CREATE INDEX runs_by_task ON scheduled_runs(task_id, id DESC)");
      this.db.run("PRAGMA user_version = 36");
    })();
  }

  /**
   * Keeps the text of each outside read in a thread, such as an email or a web page, with a
   * stemmed full-text index. The memory tool looks up a save's distinctive words here to tell
   * whether the save repeats something that the thread read. See docs/memory.md.
   */
  private migrateToV39(): void {
    this.db.transaction(() => {
      this.db.run(`
        CREATE TABLE IF NOT EXISTS outside_reads (
          id INTEGER PRIMARY KEY,
          thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          kind TEXT NOT NULL,
          tool TEXT NOT NULL,
          text TEXT NOT NULL,
          created_at INTEGER NOT NULL
        )`);
      this.db.run("CREATE INDEX IF NOT EXISTS outside_reads_by_thread ON outside_reads(thread_id, kind)");
      this.db.run(`
        CREATE VIRTUAL TABLE IF NOT EXISTS outside_reads_fts USING fts5(
          text,
          content='outside_reads',
          content_rowid='id',
          tokenize='porter unicode61 remove_diacritics 2'
        )`);
      this.db.run(`
        CREATE TRIGGER IF NOT EXISTS outside_reads_fts_insert AFTER INSERT ON outside_reads BEGIN
          INSERT INTO outside_reads_fts(rowid, text) VALUES (new.id, new.text);
        END`);
      this.db.run(`
        CREATE TRIGGER IF NOT EXISTS outside_reads_fts_delete AFTER DELETE ON outside_reads BEGIN
          INSERT INTO outside_reads_fts(outside_reads_fts, rowid, text) VALUES ('delete', old.id, old.text);
        END`);
      this.db.run("PRAGMA user_version = 39");
    })();
  }

  /**
   * Keeps the error of each failed scheduled run, so that Settings → Usage can show the latest
   * failure of each task, and indexes assistant answers by time, so that the usage report reads
   * only the answers in its period instead of the whole messages table.
   */
  private migrateToV40(): void {
    this.db.transaction(() => {
      if (!this.db.query("SELECT 1 FROM pragma_table_info('scheduled_runs') WHERE name = 'error'").get()) {
        this.db.run("ALTER TABLE scheduled_runs ADD COLUMN error TEXT");
      }
      this.db.run("CREATE INDEX IF NOT EXISTS messages_answers_by_time ON messages(created_at) WHERE role = 'assistant'");
      this.db.run("PRAGMA user_version = 40");
    })();
  }

  /**
   * Describes how Skishes reaches each MCP server and signs in to it. `transport` is `http`
   * (Streamable HTTP), `sse` (the 2024 transport), or `stdio`. `auth` is `none`, `bearer`, or
   * `oauth`. `config` holds settings that are not secret, such as header and variable names.
   */
  private migrateToV37(): void {
    this.db.transaction(() => {
      const columns = new Set(this.db.query<{ name: string }, []>("SELECT name FROM pragma_table_info('mcp_connections')").all()
        .map(({ name }) => name));
      for (const [name, definition] of [
        ["transport", "TEXT NOT NULL DEFAULT 'http'"],
        ["auth", "TEXT NOT NULL DEFAULT 'none'"],
        ["config", "TEXT NOT NULL DEFAULT '{}'"],
        ["sign_in_required", "INTEGER NOT NULL DEFAULT 0"],
      ] as const) {
        if (!columns.has(name)) this.db.run(`ALTER TABLE mcp_connections ADD COLUMN ${name} ${definition}`);
      }
      this.db.run("UPDATE mcp_connections SET auth = 'bearer' WHERE authenticated = 1 AND auth = 'none'");
      this.db.run("PRAGMA user_version = 37");
    })();
  }

  /**
   * Gives two agents one shared conversation for each person. `peer_agent_id` names the other
   * agent in a thread between two agents, and the index keeps one such thread for each person
   * and pair, whichever agent wrote first. Older threads from another agent keep no peer.
   */
  private migrateToV38(): void {
    this.db.transaction(() => {
      const column = this.db.query("SELECT 1 FROM pragma_table_info('threads') WHERE name = 'peer_agent_id'").get();
      if (!column) this.db.run("ALTER TABLE threads ADD COLUMN peer_agent_id TEXT");
      this.db.run(`CREATE UNIQUE INDEX IF NOT EXISTS threads_agent_pair
                   ON threads(person_id, min(agent_id, peer_agent_id), max(agent_id, peer_agent_id))
                   WHERE peer_agent_id IS NOT NULL`);
      this.db.run("PRAGMA user_version = 38");
    })();
  }

  /**
   * Records which agent wrote each message that another agent sent, so that the web app can
   * show that agent's avatar on it. Older messages take the caller from the feed card that
   * Skishes posted for the message: the card names the answer, and the message comes just before it.
   */
  private migrateToV35(): void {
    this.db.transaction(() => {
      const column = this.db.query("SELECT 1 FROM pragma_table_info('messages') WHERE name = 'from_agent_id'").get();
      if (!column) this.db.run("ALTER TABLE messages ADD COLUMN from_agent_id TEXT");
      this.db.run(`UPDATE messages SET from_agent_id = (
                     SELECT json_extract(c.card, '$.callerAgentId')
                     FROM messages c
                     JOIN messages answer ON answer.id = json_extract(c.card, '$.messageId')
                     WHERE c.role = 'card' AND json_extract(c.card, '$.kind') = 'agent-message'
                       AND answer.thread_id = messages.thread_id
                       AND messages.id = (
                         SELECT u.id FROM messages u
                         WHERE u.thread_id = answer.thread_id AND u.role = 'user'
                           AND (u.created_at < answer.created_at OR (u.created_at = answer.created_at AND u.rowid < answer.rowid))
                         ORDER BY u.created_at DESC, u.rowid DESC LIMIT 1)
                     LIMIT 1)
                   WHERE role = 'user' AND from_agent_id IS NULL
                     AND thread_id IN (SELECT id FROM threads WHERE source = 'agent')`);
      this.db.run("PRAGMA user_version = 35");
    })();
  }

  /**
   * Records when the person first wrote in a thread that Skishes started for them, such as a
   * scheduled run, so that the Threads tab can list it with their conversations.
   */
  private migrateToV34(): void {
    this.db.transaction(() => {
      const column = this.db.query("SELECT 1 FROM pragma_table_info('threads') WHERE name = 'replied_at'").get();
      if (!column) this.db.run("ALTER TABLE threads ADD COLUMN replied_at INTEGER");
      this.db.run("PRAGMA user_version = 34");
    })();
  }

  /**
   * Marks an answer that Skishes copied into a feed from a delegated thread, so that it does not
   * count as a turn of the feed's own session.
   */
  private migrateToV33(): void {
    this.db.transaction(() => {
      const column = this.db.query("SELECT 1 FROM pragma_table_info('messages') WHERE name = 'posted_from'").get();
      if (!column) this.db.run("ALTER TABLE messages ADD COLUMN posted_from TEXT");
      this.db.run("PRAGMA user_version = 33");
    })();
  }

  /**
   * Moves Claude Subscription choices from Claude Code's aliases to the models that they pointed to,
   * now that Skishes lists each model by its number.
   */
  private migrateToV32(): void {
    this.db.transaction(() => {
      for (const table of ["threads", "scheduled_tasks"]) {
        this.db.run(`UPDATE ${table} SET model = CASE model
                       WHEN 'opus' THEN 'claude-opus-5-5'
                       WHEN 'sonnet' THEN 'claude-sonnet-5-5'
                       WHEN 'haiku' THEN 'claude-haiku-5-5'
                     END
                     WHERE harness = 'claude-subscription' AND model IN ('opus', 'sonnet', 'haiku')`);
      }
      this.db.run("PRAGMA user_version = 32");
    })();
  }

  private migrateToV31(): void {
    this.db.transaction(() => {
      const column = this.db.query("SELECT 1 FROM pragma_table_info('messages') WHERE name = 'voice_call_id'").get();
      if (!column) this.db.run("ALTER TABLE messages ADD COLUMN voice_call_id TEXT");
      this.db.run(`CREATE INDEX IF NOT EXISTS messages_voice_call ON messages (thread_id, voice_call_id, created_at)
                   WHERE voice_call_id IS NOT NULL`);
      this.db.run("PRAGMA user_version = 31");
    })();
  }

  /** Rebuilds the message search index with Porter stemming, so that "weddings" finds "wedding". */
  private migrateToV30(): void {
    this.db.transaction(() => {
      this.db.run("DROP TRIGGER IF EXISTS messages_fts_insert");
      this.db.run("DROP TRIGGER IF EXISTS messages_fts_delete");
      this.db.run("DROP TRIGGER IF EXISTS messages_fts_update");
      this.db.run("DROP TABLE IF EXISTS messages_fts");
      this.createMessageSearch("porter unicode61 remove_diacritics 2");
      this.db.run("PRAGMA user_version = 30");
    })();
  }

  private migrateToV29(): void {
    this.db.transaction(() => {
      this.db.run("ALTER TABLE people ADD COLUMN mcp_enabled INTEGER NOT NULL DEFAULT 0");
      this.db.run(`CREATE TABLE mcp_connections (
        id TEXT PRIMARY KEY,
        person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        endpoint TEXT NOT NULL,
        authenticated INTEGER NOT NULL,
        tools TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 0,
        UNIQUE (person_id, id)
      )`);
      this.db.run(`CREATE TABLE mcp_grants (
        person_id TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        connection_id TEXT NOT NULL,
        tool_name TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        PRIMARY KEY (person_id, agent_id, connection_id, tool_name),
        FOREIGN KEY (person_id, connection_id) REFERENCES mcp_connections(person_id, id) ON DELETE CASCADE
      )`);
      this.db.run("CREATE INDEX mcp_grants_connection ON mcp_grants(person_id, connection_id)");
      this.db.run("PRAGMA user_version = 29");
    })();
  }

  private migrateToV28(): void {
    this.db.transaction(() => {
      this.db.run("ALTER TABLE messages ADD COLUMN reaction TEXT");
      this.db.run("ALTER TABLE messages ADD COLUMN reacted_at INTEGER");
      this.db.run("PRAGMA user_version = 28");
    })();
  }

  private migrateToV27(): void {
    this.db.transaction(() => {
      this.db.run(`
        CREATE TABLE app_settings (
          person_id TEXT NOT NULL,
          agent_id TEXT NOT NULL,
          slug TEXT NOT NULL,
          name TEXT,
          PRIMARY KEY (person_id, agent_id, slug)
        )`);
      this.db.run("PRAGMA user_version = 27");
    })();
  }

  private migrateToV26(): void {
    this.db.transaction(() => {
      // The records that a personal app's page and its agent read and write, as JSON objects.
      this.db.run(`
        CREATE TABLE app_records (
          person_id TEXT NOT NULL,
          agent_id TEXT NOT NULL,
          slug TEXT NOT NULL,
          collection TEXT NOT NULL,
          id TEXT NOT NULL,
          data TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (person_id, agent_id, slug, collection, id)
        )`);
      this.db.run("PRAGMA user_version = 26");
    })();
  }

  private migrateToV25(): void {
    this.db.transaction(() => {
      // The slug of the personal app that a thread is about.
      this.db.run("ALTER TABLE threads ADD COLUMN app TEXT");
      this.db.run("PRAGMA user_version = 25");
    })();
  }

  private migrateToV24(): void {
    this.db.transaction(() => {
      // Each saved version of an agent's personal app, `apps/<slug>/index.html` in its workspace.
      this.db.run(`
        CREATE TABLE app_versions (
          person_id TEXT NOT NULL,
          agent_id TEXT NOT NULL,
          slug TEXT NOT NULL,
          version INTEGER NOT NULL,
          sha256 TEXT NOT NULL,
          html TEXT NOT NULL,
          author TEXT NOT NULL CHECK (author IN ('agent', 'person')),
          note TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (person_id, agent_id, slug, version)
        )`);
      this.db.run("PRAGMA user_version = 24");
    })();
  }

  private migrateToV23(): void {
    this.db.transaction(() => {
      // Host settings that only the owner changes, one JSON value per key, such as "compaction".
      this.db.run("CREATE TABLE host_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)");
      this.db.run("PRAGMA user_version = 23");
    })();
  }

  private migrateToV22(): void {
    this.db.transaction(() => {
      // Each person has one feed with each agent.
      this.db.run("CREATE UNIQUE INDEX threads_one_feed ON threads(person_id, agent_id) WHERE source = 'feed'");
      this.db.run("ALTER TABLE messages ADD COLUMN card TEXT");
      this.db.run("PRAGMA user_version = 22");
    })();
  }

  private migrateToV21(): void {
    this.db.transaction(() => {
      this.db.run("ALTER TABLE threads ADD COLUMN title_edited INTEGER NOT NULL DEFAULT 0");
      this.db.run("PRAGMA user_version = 21");
    })();
  }

  private migrateToV20(): void {
    this.db.transaction(() => {
      // The model-facing history of each session in Skishes' own agent loop, one row per item.
      this.db.run(`
        CREATE TABLE loop_items (
          session_id TEXT NOT NULL,
          seq INTEGER NOT NULL,
          item TEXT NOT NULL,
          PRIMARY KEY (session_id, seq)
        )`);
      this.db.run("PRAGMA user_version = 20");
    })();
  }

  private migrateToV19(): void {
    this.db.transaction(() => {
      // One row of host settings for updates, which only the host owner changes.
      this.db.run(`
        CREATE TABLE update_settings (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          channel TEXT NOT NULL CHECK (channel IN ('stable', 'dev')),
          auto_check INTEGER NOT NULL DEFAULT 0 CHECK (auto_check IN (0, 1)),
          applied_from TEXT,
          applied_to TEXT,
          applied_at INTEGER,
          updated_at INTEGER NOT NULL
        )`);
      this.db.run("PRAGMA user_version = 19");
    })();
  }

  private migrateToV18(): void {
    this.db.transaction(() => {
      this.db.run("ALTER TABLE threads ADD COLUMN report_draft INTEGER NOT NULL DEFAULT 0 CHECK (report_draft IN (0, 1))");
      this.db.run(`ALTER TABLE scheduled_tasks ADD COLUMN reporting TEXT NOT NULL DEFAULT 'always'
        CHECK (reporting IN ('always', 'when-needed'))`);
      this.db.run("PRAGMA user_version = 18");
    })();
  }

  private migrateToV17(): void {
    this.db.transaction(() => {
      this.db.run(`
        CREATE TABLE connections (
          id TEXT PRIMARY KEY,
          person_id TEXT NOT NULL,
          agent_id TEXT NOT NULL,
          platform TEXT NOT NULL CHECK (platform IN ('discord', 'slack')),
          enabled INTEGER NOT NULL DEFAULT 1,
          linked_user_id TEXT,
          deliver_scheduled INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          UNIQUE (person_id, agent_id, platform)
        )`);
      // A Discord message, a Discord DM channel, or a Slack thread, and the Skishes thread it continues.
      this.db.run(`
        CREATE TABLE connection_conversations (
          connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
          conversation_key TEXT NOT NULL,
          thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (connection_id, conversation_key)
        )`);
      this.db.run("CREATE INDEX connection_conversations_by_thread ON connection_conversations(thread_id)");
      // Inbound events already handled, so that a redelivery never runs a turn twice.
      this.db.run(`
        CREATE TABLE connection_events (
          connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
          event_id TEXT NOT NULL,
          received_at INTEGER NOT NULL,
          PRIMARY KEY (connection_id, event_id)
        )`);
      this.db.run("PRAGMA user_version = 17");
    })();
  }

  private migrateToV16(): void {
    this.db.transaction(() => {
      this.db.run(`
        CREATE TABLE scheduled_batches (
          id TEXT PRIMARY KEY,
          task_id TEXT NOT NULL REFERENCES scheduled_tasks(id) ON DELETE CASCADE,
          occurrence_at INTEGER NOT NULL,
          message TEXT NOT NULL,
          status TEXT NOT NULL,
          attempts INTEGER NOT NULL DEFAULT 0,
          next_attempt_at INTEGER,
          thread_id TEXT REFERENCES threads(id) ON DELETE SET NULL,
          last_error TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          UNIQUE (task_id, occurrence_at)
        )`);
      this.db.run("CREATE INDEX scheduled_batches_due ON scheduled_batches(status, next_attempt_at)");
      this.db.run("PRAGMA user_version = 16");
    })();
  }

  private migrateToV15(): void {
    this.db.transaction(() => {
      this.db.run(`
        CREATE TABLE push_subscriptions (
          id TEXT PRIMARY KEY,
          person_id TEXT NOT NULL,
          endpoint TEXT NOT NULL UNIQUE,
          p256dh TEXT NOT NULL,
          auth TEXT NOT NULL,
          label TEXT,
          created_at INTEGER NOT NULL,
          last_used_at INTEGER
        )`);
      this.db.run("CREATE INDEX push_subscriptions_by_person ON push_subscriptions(person_id, created_at DESC)");
      this.db.run(`
        CREATE TABLE push_preferences (
          person_id TEXT PRIMARY KEY,
          scheduled INTEGER NOT NULL DEFAULT 1,
          approvals INTEGER NOT NULL DEFAULT 1,
          replies INTEGER NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL
        )`);
      this.db.run("PRAGMA user_version = 15");
    })();
  }

  private migrateToV14(): void {
    const now = Date.now();
    this.db.transaction(() => {
      this.db.run(`
        CREATE TABLE people (
          id TEXT PRIMARY KEY,
          username TEXT NOT NULL UNIQUE COLLATE NOCASE,
          name TEXT NOT NULL,
          role TEXT NOT NULL,
          password_hash TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        )`);
      this.db
        .query(
          `INSERT INTO people (id, username, name, role, password_hash, created_at, updated_at)
           VALUES ($id, 'owner', 'Owner', 'owner', NULL, $now, $now)`,
        )
        .run({ id: DEFAULT_PERSON_ID, now });

      this.db.run(`
        CREATE TABLE auth_sessions (
          id TEXT PRIMARY KEY,
          person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
          token_hash TEXT NOT NULL UNIQUE,
          kind TEXT NOT NULL,
          label TEXT,
          created_at INTEGER NOT NULL,
          last_used_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL
        )`);
      this.db.run("CREATE INDEX auth_sessions_by_person ON auth_sessions(person_id)");
      this.db.run("CREATE INDEX auth_sessions_by_expiry ON auth_sessions(expires_at)");

      this.db.run(`
        CREATE TABLE person_invites (
          id TEXT PRIMARY KEY,
          person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
          token_hash TEXT NOT NULL UNIQUE,
          kind TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL,
          used_at INTEGER
        )`);
      this.db.run("CREATE INDEX person_invites_by_person ON person_invites(person_id, expires_at)");

      this.db.run("ALTER TABLE threads ADD COLUMN person_id TEXT NOT NULL DEFAULT 'default'");
      this.db.run("CREATE INDEX threads_by_person_updated ON threads(person_id, updated_at DESC)");
      this.db.run("CREATE INDEX threads_by_person_agent ON threads(person_id, agent_id)");

      this.db.run("ALTER TABLE scheduled_tasks ADD COLUMN person_id TEXT NOT NULL DEFAULT 'default'");
      this.db.run("CREATE INDEX scheduled_tasks_by_person_agent ON scheduled_tasks(person_id, agent_id)");

      this.db.run("ALTER TABLE memories ADD COLUMN person_id TEXT NOT NULL DEFAULT 'default'");
      this.db.run("CREATE INDEX memories_by_person_agent_status ON memories(person_id, agent_id, status)");

      this.db.run("ALTER TABLE pending_requests ADD COLUMN person_id TEXT NOT NULL DEFAULT 'default'");
      this.db.run("CREATE INDEX pending_requests_by_person_status ON pending_requests(person_id, status)");

      this.db.run("PRAGMA user_version = 14");
    })();
  }

  private migrateToV13(): void {
    this.db.transaction(() => {
      this.db.run("ALTER TABLE scheduled_tasks ADD COLUMN script TEXT");
      this.db.run("PRAGMA user_version = 13");
    })();
  }

  private migrateToV12(): void {
    this.db.transaction(() => {
      this.db.run("DROP TABLE IF EXISTS feed_items");
      this.db.run("PRAGMA user_version = 12");
    })();
  }

  private migrateToV11(): void {
    this.db.transaction(() => {
      this.db.run(`
        CREATE TABLE plugin_state (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        )`);
      this.db.run("PRAGMA user_version = 11");
    })();
  }

  private migrateToV10(): void {
    this.db.transaction(() => {
      this.db.run(`
        CREATE TABLE pending_requests (
          id TEXT PRIMARY KEY,
          kind TEXT NOT NULL,
          thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          message_id TEXT,
          agent_id TEXT NOT NULL,
          tool_name TEXT NOT NULL,
          title TEXT NOT NULL,
          payload TEXT NOT NULL,
          status TEXT NOT NULL,
          resolution_note TEXT,
          created_at INTEGER NOT NULL,
          resolved_at INTEGER
        )`);
      this.db.run("CREATE INDEX pending_requests_by_thread ON pending_requests(thread_id, created_at)");
      this.db.run("CREATE INDEX pending_requests_by_status ON pending_requests(status, created_at)");
      this.db.run("PRAGMA user_version = 10");
    })();
  }

  private migrateToV9(): void {
    this.db.transaction(() => {
      this.db.run("ALTER TABLE threads ADD COLUMN memory_snapshot TEXT");
      this.db.run(`
        CREATE TABLE memories (
          id TEXT PRIMARY KEY,
          agent_id TEXT NOT NULL,
          block TEXT NOT NULL,
          text TEXT NOT NULL,
          status TEXT NOT NULL,
          proposed_action TEXT,
          target_id TEXT,
          source TEXT NOT NULL,
          thread_id TEXT,
          message_id TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        )`);
      this.db.run("CREATE INDEX memories_by_agent ON memories(agent_id, status, block, created_at)");
      this.db.run("CREATE INDEX memories_by_thread ON memories(thread_id, status, created_at)");
      this.db.run("PRAGMA user_version = 9");
    })();
  }

  private migrateToV8(): void {
    this.db.transaction(() => {
      this.createMessageSearch("unicode61 remove_diacritics 2");
      this.db.run("PRAGMA user_version = 8");
    })();
  }

  /** Creates the full-text index of messages and the triggers that keep it current. */
  private createMessageSearch(tokenize: string): void {
    this.db.run(`
      CREATE VIRTUAL TABLE messages_fts USING fts5(
        text,
        content='messages',
        content_rowid='rowid',
        tokenize='${tokenize}'
      )`);
    this.db.run(`
      CREATE TRIGGER messages_fts_insert AFTER INSERT ON messages BEGIN
        INSERT INTO messages_fts(rowid, text) VALUES (new.rowid, new.text);
      END`);
    this.db.run(`
      CREATE TRIGGER messages_fts_delete AFTER DELETE ON messages BEGIN
        INSERT INTO messages_fts(messages_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
      END`);
    this.db.run(`
      CREATE TRIGGER messages_fts_update AFTER UPDATE OF text ON messages BEGIN
        INSERT INTO messages_fts(messages_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
        INSERT INTO messages_fts(rowid, text) VALUES (new.rowid, new.text);
      END`);
    this.db.run("INSERT INTO messages_fts(messages_fts) VALUES ('rebuild')");
  }

  private migrateToV7(): void {
    this.db.transaction(() => {
      this.db.run("ALTER TABLE threads ADD COLUMN running_since INTEGER");
      this.db.run("ALTER TABLE messages ADD COLUMN meta TEXT");
      this.db.run("PRAGMA user_version = 7");
    })();
  }

  private migrateToV6(): void {
    this.db.transaction(() => {
      this.db.run("ALTER TABLE threads ADD COLUMN task_id TEXT");
      this.db.run(`
        CREATE TABLE scheduled_tasks (
          id TEXT PRIMARY KEY,
          agent_id TEXT NOT NULL,
          name TEXT NOT NULL,
          prompt TEXT NOT NULL,
          schedule TEXT NOT NULL,
          enabled INTEGER NOT NULL DEFAULT 1,
          harness TEXT,
          model TEXT,
          effort TEXT,
          fast INTEGER NOT NULL DEFAULT 0,
          next_run_at INTEGER,
          last_run_at INTEGER,
          last_run_thread_id TEXT,
          last_run_status TEXT,
          last_run_error TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        )`);
      this.db.run("CREATE INDEX scheduled_tasks_by_agent ON scheduled_tasks(agent_id, created_at)");
      this.db.run("CREATE INDEX scheduled_tasks_next_run ON scheduled_tasks(enabled, next_run_at)");
      this.db.run("PRAGMA user_version = 6");
    })();
  }

  private migrateToV5(): void {
    this.db.transaction(() => {
      this.db.run("ALTER TABLE threads ADD COLUMN source TEXT NOT NULL DEFAULT 'chat'");
      this.db.run("ALTER TABLE threads ADD COLUMN settled_at INTEGER");
      this.db.run(`
        CREATE TABLE attachments (
          id TEXT PRIMARY KEY,
          thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          message_id TEXT REFERENCES messages(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          mime_type TEXT NOT NULL,
          size_bytes INTEGER NOT NULL,
          storage_path TEXT NOT NULL,
          created_at INTEGER NOT NULL
        )`);
      this.db.run("CREATE INDEX attachments_by_message ON attachments(message_id, created_at)");
      this.db.run("CREATE INDEX attachments_by_thread ON attachments(thread_id)");
      this.db.run("PRAGMA user_version = 5");
    })();
  }

  private migrateToV4(): void {
    this.db.transaction(() => {
      this.db.run(`
        CREATE TABLE preferences (
          person_id TEXT PRIMARY KEY,
          data TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        )`);
      this.db.run("PRAGMA user_version = 4");
    })();
  }

  private migrateToV3(): void {
    this.db.transaction(() => {
      this.db.run("ALTER TABLE threads ADD COLUMN effort TEXT");
      this.db.run("ALTER TABLE threads ADD COLUMN fast INTEGER NOT NULL DEFAULT 0");
      this.db.run("PRAGMA user_version = 3");
    })();
  }

  private migrateToV2(): void {
    this.db.transaction(() => {
      this.db.run("ALTER TABLE threads ADD COLUMN model TEXT");
      this.db.run("ALTER TABLE messages ADD COLUMN harness TEXT");
      this.db.run("ALTER TABLE messages ADD COLUMN model TEXT");
      this.db.run(`
        CREATE TABLE harness_sessions (
          harness TEXT NOT NULL,
          session_id TEXT NOT NULL,
          thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (harness, session_id)
        )`);
      this.db.run("CREATE INDEX harness_sessions_by_thread ON harness_sessions(thread_id)");
      this.db.run(`
        INSERT INTO harness_sessions (harness, session_id, thread_id, created_at)
        SELECT harness, session_id, id, created_at FROM threads WHERE session_id IS NOT NULL`);
      // Answers written before version 2 came from the thread's only harness.
      this.db.run(`
        UPDATE messages SET harness = (SELECT harness FROM threads WHERE threads.id = messages.thread_id)
        WHERE role = 'assistant'`);
      this.db.run("PRAGMA user_version = 2");
    })();
  }

  private createV1(): void {
    this.db.transaction(() => {
      this.db.run(`
        CREATE TABLE threads (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          agent_id TEXT NOT NULL,
          harness TEXT NOT NULL,
          session_id TEXT,
          status TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        )`);
      this.db.run(`
        CREATE TABLE messages (
          id TEXT PRIMARY KEY,
          thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          role TEXT NOT NULL,
          text TEXT NOT NULL,
          activities TEXT NOT NULL,
          status TEXT NOT NULL,
          error TEXT,
          created_at INTEGER NOT NULL,
          completed_at INTEGER
        )`);
      this.db.run("CREATE INDEX messages_by_thread ON messages(thread_id, created_at)");
      this.db.run("PRAGMA user_version = 1");
    })();
  }

  /**
   * Marks work that a previous process left unfinished. Call this once at startup,
   * before any new turn runs.
   */
  recoverInterrupted(now = Date.now()): number {
    const changed = this.db
      .query(
        `UPDATE messages SET status = 'interrupted', completed_at = $now,
           error = COALESCE(error, 'Skishes restarted before this answer finished.')
         WHERE status = 'streaming'`,
      )
      .run({ now });
    this.db.query("UPDATE threads SET status = 'idle', running_since = NULL WHERE status = 'running'").run();
    this.pauseInterruptedWork();
    this.db
      .query(
        `UPDATE scheduled_tasks SET last_run_status = 'interrupted',
           last_run_error = COALESCE(last_run_error, 'Skishes restarted before this run finished.')
         WHERE last_run_status = 'running'`,
      )
      .run();
    this.db
      .query(
        `UPDATE pending_requests SET status = 'cancelled', resolved_at = $now,
           resolution_note = COALESCE(resolution_note, 'Skishes restarted before this request was answered.')
         WHERE status = 'pending'`,
      )
      .run({ now });
    this.db.run(`UPDATE scheduled_runs SET status = CASE WHEN batch_id IN
      (SELECT id FROM scheduled_batches WHERE status = 'pending') THEN 'retrying' ELSE 'interrupted' END
      WHERE status = 'running'`);
    const runningAgentCards = this.db
      .query(
        `SELECT id, card FROM messages
         WHERE role = 'card' AND json_extract(card, '$.kind') = 'agent-message'
           AND json_extract(card, '$.status') = 'running'`,
      )
      .all() as Array<{ id: string; card: string | null }>;
    for (const row of runningAgentCards) {
      const card = parseMessageCard(row.card);
      if (card?.kind !== "agent-message") continue;
      const error = "Skishes restarted before this answer finished.";
      const updatedCard: MessageCard = { ...card, status: "failed", error, completedAt: now };
      this.updateMessage(row.id, {
        card: updatedCard,
        text: `Message from ${card.callerAgentName}: ${card.prompt}\n\nCouldn't answer: ${error}`,
        completedAt: now,
      });
    }
    return changed.changes;
  }

  createThread(input: {
    personId?: string;
    title: string;
    agentId: string;
    harness: string;
    model: string | null;
    effort: string | null;
    fast: boolean;
    source?: ThreadSource;
    taskId?: string | null;
    app?: string | null;
    reportDraft?: boolean;
    /** The other agent, for a conversation between two agents. */
    peerAgentId?: string;
    /** A temporary chat, which Skishes deletes when the person leaves it. */
    temporary?: boolean;
    /** A bot's thread in a shared channel. It stays one for good, wherever it continues. */
    sharedChannel?: boolean;
  }): StoredThread {
    const now = Date.now();
    const personId = input.personId ?? DEFAULT_PERSON_ID;
    const thread: StoredThread = {
      id: crypto.randomUUID(),
      personId,
      title: input.title,
      titleEdited: false,
      agentId: input.agentId,
      harness: input.harness,
      model: savedModel(input.harness, input.model),
      effort: input.effort,
      fast: input.fast,
      source: input.source ?? "chat",
      taskId: input.taskId ?? null,
      app: input.app ?? null,
      reportDraft: input.reportDraft ?? false,
      ...(input.temporary ? { temporary: true } : {}),
      ...(input.sharedChannel ? { sharedChannel: true } : {}),
      ...(input.peerAgentId ? { peerAgentId: input.peerAgentId, memberIds: [input.peerAgentId, input.agentId] } : {}),
      settledAt: null,
      pendingProposals: 0,
      sessionId: null,
      memorySnapshot: null,
      status: "idle",
      runningSince: null,
      lastMessage: null,
      createdAt: now,
      updatedAt: now,
    };
    this.db
      .query(
        `INSERT INTO threads (id, person_id, title, agent_id, peer_agent_id, harness, model, effort, fast, source, task_id, app, report_draft, temporary, shared_channel, settled_at, session_id, memory_snapshot, status, running_since, created_at, updated_at)
         VALUES ($id, $personId, $title, $agentId, $peerAgentId, $harness, $model, $effort, $fast, $source, $taskId, $app, $reportDraft, $temporary, $sharedChannel, NULL, NULL, NULL, $status, NULL, $createdAt, $updatedAt)`,
      )
      .run({
        id: thread.id,
        personId: thread.personId,
        title: thread.title,
        agentId: thread.agentId,
        peerAgentId: thread.peerAgentId ?? null,
        harness: thread.harness,
        model: thread.model,
        effort: thread.effort,
        fast: thread.fast ? 1 : 0,
        source: thread.source,
        taskId: thread.taskId,
        app: thread.app,
        reportDraft: thread.reportDraft ? 1 : 0,
        temporary: thread.temporary ? 1 : 0,
        sharedChannel: thread.sharedChannel ? 1 : 0,
        status: thread.status,
        createdAt: thread.createdAt,
        updatedAt: thread.updatedAt,
      });
    return thread;
  }

  /** The person's feed with an agent, if it exists. */
  findFeed(personId: string, agentId: string): StoredThread | null {
    return this.one(
      "SELECT id FROM threads WHERE person_id = $personId AND agent_id = $agentId AND source = 'feed'",
      { personId, agentId },
      (row: { id: string }) => this.getThread(row.id),
    );
  }

  /** The person's conversation between two agents, if it exists, whichever agent started it. */
  findAgentPair(personId: string, agentId: string, otherAgentId: string): StoredThread | null {
    return this.one(
      `SELECT id FROM threads WHERE person_id = $personId AND peer_agent_id IS NOT NULL
         AND min(agent_id, peer_agent_id) = min($agentId, $otherAgentId)
         AND max(agent_id, peer_agent_id) = max($agentId, $otherAgentId)`,
      { personId, agentId, otherAgentId },
      (row: { id: string }) => this.getThread(row.id),
    );
  }

  /**
   * Creates the person's conversation between `agentId` and `peerAgentId`, or returns the one
   * that already exists. The unique index keeps one for each pair, even when both agents start
   * it at once.
   */
  createAgentPair(
    input: Omit<Parameters<Store["createThread"]>[0], "source" | "taskId" | "app" | "reportDraft"> & { peerAgentId: string },
  ): { thread: StoredThread; created: boolean } {
    const personId = input.personId ?? DEFAULT_PERSON_ID;
    try {
      return { thread: this.createThread({ ...input, source: "agent" }), created: true };
    } catch (error) {
      if ((error as { code?: unknown }).code !== "SQLITE_CONSTRAINT_UNIQUE") throw error;
      return { thread: this.findAgentPair(personId, input.agentId, input.peerAgentId)!, created: false };
    }
  }

  /** Lets the person continue what a group was working out when the host stopped, from the lead's turn. */
  private pauseInterruptedWork(): void {
    const groups = this.db
      .query(
        `SELECT t.id, t.agent_id AS agentId, (SELECT m.id FROM messages m WHERE m.thread_id = t.id AND m.from_agent_id IS NOT NULL
           ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1) AS messageId
         FROM threads t WHERE t.work IS NOT NULL AND t.paused_turns IS NULL`,
      )
      .all() as Array<{ id: string; agentId: string; messageId: string | null }>;
    for (const { id, agentId, messageId } of groups) {
      this.updateThread(id, messageId ? { pausedTurns: [{ agentId, messageId }] } : { work: null });
    }
  }

  /** Creates a conversation with several agents. The first of `memberIds` is the lead. */
  createGroup(
    input: Omit<Parameters<Store["createThread"]>[0], "agentId" | "source" | "taskId" | "app" | "reportDraft" | "peerAgentId"> & {
      memberIds: readonly [string, ...string[]];
      titleEdited: boolean;
    },
  ): StoredThread {
    const { memberIds, titleEdited, ...settings } = input;
    return this.db.transaction(() => {
      const { id } = this.createThread({ ...settings, agentId: memberIds[0], source: "group" });
      const add = this.db.query("INSERT INTO thread_members (thread_id, agent_id, position) VALUES ($id, $agentId, $position)");
      memberIds.forEach((agentId, position) => add.run({ id, agentId, position }));
      return this.updateThread(id, { titleEdited })!;
    })();
  }

  /**
   * Takes an agent out of a group, along with the turns that it owes there. The next agent in
   * order becomes the lead when the lead leaves. The caller keeps at least one agent in it.
   */
  removeGroupMember(threadId: string, agentId: string): StoredThread {
    return this.db.transaction(() => {
      this.db.query("DELETE FROM thread_members WHERE thread_id = $threadId AND agent_id = $agentId").run({ threadId, agentId });
      this.db
        .query(
          `UPDATE threads SET agent_id = (SELECT agent_id FROM thread_members WHERE thread_id = $threadId ORDER BY position LIMIT 1)
           WHERE id = $threadId`,
        )
        .run({ threadId });
      const turns = this.getThread(threadId)!.pausedTurns?.filter((turn) => turn.agentId !== agentId) ?? [];
      return this.updateThread(threadId, { pausedTurns: turns.length ? turns : null })!;
    })();
  }

  /**
   * Creates the person's feed with an agent, or returns the feed that already exists. The
   * unique index keeps one feed per person and agent, even when two callers create it at once.
   */
  createFeed(input: Omit<Parameters<Store["createThread"]>[0], "source" | "taskId" | "app" | "reportDraft">): {
    thread: StoredThread;
    created: boolean;
  } {
    const personId = input.personId ?? DEFAULT_PERSON_ID;
    try {
      return { thread: this.createThread({ ...input, source: "feed" }), created: true };
    } catch (error) {
      if ((error as { code?: unknown }).code !== "SQLITE_CONSTRAINT_UNIQUE") throw error;
      return { thread: this.findFeed(personId, input.agentId)!, created: false };
    }
  }

  /**
   * The person's open threads with an agent, newest first: not settled, not the feed, and not an
   * unpublished report. A conversation with another agent counts only after the person wrote in
   * it. A scheduled run's thread counts after that too, or while it waits for them.
   */
  listOpenThreads(personId: string, agentId: string, limit: number): StoredThread[] {
    return this.all(
      `SELECT * FROM (
         ${THREAD_SELECT}
         WHERE t.person_id = $personId AND ${AGENT_IN_THREAD} AND t.report_draft = 0 AND t.temporary = 0
           AND t.settled_at IS NULL AND t.source != 'feed' AND (t.peer_agent_id IS NULL OR t.replied_at IS NOT NULL)
       )
       WHERE source != 'schedule' OR pending_requests > 0 OR replied_at IS NOT NULL
       ORDER BY updated_at DESC
       LIMIT $limit`,
      { personId, agentId, limit },
      toThread,
    );
  }

  listThreads(personId = DEFAULT_PERSON_ID): StoredThread[] {
    return this.all(
      `${THREAD_SELECT}
       WHERE t.person_id = $personId AND t.report_draft = 0 AND t.temporary = 0
       ORDER BY t.updated_at DESC`,
      { personId },
      toThread,
    );
  }

  getThread(id: string): StoredThread | null {
    return this.one(`${THREAD_SELECT} WHERE t.id = $id`, { id }, toThread);
  }

  /** Whether other people can read and write in the thread, because a bot holds it in a shared Discord or Slack channel. */
  isSharedChannelThread(id: string): boolean {
    return this.db.query("SELECT 1 FROM threads WHERE id = $id AND shared_channel = 1").get({ id }) !== null;
  }

  /** Makes a draft available to the person once, including any pending decision. */
  publishReport(id: string): StoredThread | null {
    const { changes } = this.db
      .query("UPDATE threads SET report_draft = 0 WHERE id = $id AND report_draft = 1")
      .run({ id });
    return changes === 1 ? this.getThread(id) : null;
  }

  updateThread(
    id: string,
    patch: {
      title?: string;
      titleEdited?: boolean;
      harness?: string;
      model?: string | null;
      effort?: string | null;
      fast?: boolean;
      settledAt?: number | null;
      /** Null unpins the thread. */
      pinnedAt?: number | null;
      /** Null forgets the person's reply, so that the thread counts as Skishes' own again. */
      repliedAt?: number | null;
      activeAt?: number;
      sessionId?: string | null;
      memorySnapshot?: string | null;
      status?: ThreadStatus;
      runningSince?: number | null;
      touch?: boolean;
      /** Null ends the pause of a shared conversation. */
      pausedTurns?: OwedTurn[] | null;
      /** Null ends what a group works out. */
      work?: GroupWork | null;
    },
  ): StoredThread | null {
    const stored = this.getThread(id);
    if (!stored) return null;
    const { repliedAt: firstReply, pinnedAt: currentPin, pausedTurns: paused, pausedAgentIds: _paused, work: currentWork, workingOut: _working, ...current } = stored;
    const pausedTurns = patch.pausedTurns === undefined ? paused : (patch.pausedTurns ?? undefined);
    const repliedAt = patch.repliedAt === null ? undefined : (firstReply ?? patch.repliedAt);
    const pinnedAt = patch.pinnedAt === undefined ? currentPin : (patch.pinnedAt ?? undefined);
    const next: StoredThread = {
      ...current,
      title: patch.title ?? current.title,
      titleEdited: patch.titleEdited ?? current.titleEdited,
      harness: patch.harness ?? current.harness,
      model: savedModel(patch.harness ?? current.harness, patch.model === undefined ? current.model : patch.model),
      effort: patch.effort === undefined ? current.effort : patch.effort,
      fast: patch.fast ?? current.fast,
      settledAt: patch.settledAt === undefined ? current.settledAt : patch.settledAt,
      ...(pinnedAt !== undefined ? { pinnedAt } : {}),
      // The first reply counts, so a later one never moves the time.
      ...(repliedAt !== undefined ? { repliedAt } : {}),
      ...(patch.activeAt !== undefined ? { activeAt: patch.activeAt } : {}),
      ...pauseFields(pausedTurns),
      ...workFields(patch.work === undefined ? currentWork : (patch.work ?? undefined)),
      sessionId: patch.sessionId === undefined ? current.sessionId : patch.sessionId,
      memorySnapshot: patch.memorySnapshot === undefined ? current.memorySnapshot : patch.memorySnapshot,
      status: patch.status ?? current.status,
      runningSince: patch.runningSince === undefined ? current.runningSince : patch.runningSince,
      updatedAt: patch.touch ? Date.now() : current.updatedAt,
    };
    this.db
      .query(
        `UPDATE threads SET title = $title, title_edited = $titleEdited, harness = $harness, model = $model, effort = $effort, fast = $fast,
           settled_at = $settledAt, pinned_at = $pinnedAt, replied_at = $repliedAt, active_at = $activeAt, session_id = $sessionId, memory_snapshot = $memorySnapshot,
           status = $status, running_since = $runningSince, updated_at = $updatedAt, paused_turns = $pausedTurns, work = $work WHERE id = $id`,
      )
      .run({
        id,
        title: next.title,
        titleEdited: next.titleEdited ? 1 : 0,
        harness: next.harness,
        model: next.model,
        effort: next.effort,
        fast: next.fast ? 1 : 0,
        settledAt: next.settledAt,
        pinnedAt: next.pinnedAt ?? null,
        repliedAt: next.repliedAt ?? null,
        activeAt: next.activeAt ?? null,
        sessionId: next.sessionId,
        memorySnapshot: next.memorySnapshot,
        status: next.status,
        runningSince: next.runningSince,
        updatedAt: next.updatedAt,
        pausedTurns: next.pausedTurns ? JSON.stringify(next.pausedTurns) : null,
        work: next.work ? JSON.stringify(next.work) : null,
      });
    return next;
  }

  /** Records a harness session that a thread started. */
  addSession(input: HarnessSession & { createdAt?: number }): void {
    this.db
      .query(
        `INSERT OR IGNORE INTO harness_sessions (harness, session_id, thread_id, created_at)
         VALUES ($harness, $sessionId, $threadId, $createdAt)`,
      )
      .run({
        harness: input.harness,
        sessionId: input.sessionId,
        threadId: input.threadId,
        createdAt: input.createdAt ?? Date.now(),
      });
  }

  /** When a harness session started, or null when the session is not recorded. */
  sessionStartedAt(harness: string, sessionId: string): number | null {
    const row = this.db
      .query("SELECT created_at FROM harness_sessions WHERE harness = $harness AND session_id = $sessionId")
      .get({ harness, sessionId }) as { created_at: number } | null;
    return row?.created_at ?? null;
  }

  /** The saved items of a session in Skishes' own loop, oldest first. Empty when the session is unknown. */
  loopItems(sessionId: string): unknown[] {
    return (
      this.db.query("SELECT item FROM loop_items WHERE session_id = $sessionId ORDER BY seq").all({ sessionId }) as Array<{ item: string }>
    ).map((row) => JSON.parse(row.item));
  }

  appendLoopItems(sessionId: string, items: unknown[], options: { replace?: boolean } = {}): void {
    const insert = this.db.query(
      `INSERT INTO loop_items (session_id, seq, item)
       VALUES ($sessionId, (SELECT COALESCE(MAX(seq), -1) + 1 FROM loop_items WHERE session_id = $sessionId), $item)`,
    );
    this.db.transaction(() => {
      if (options.replace) this.deleteLoopItems(sessionId);
      for (const item of items) insert.run({ sessionId, item: JSON.stringify(item) });
    })();
  }

  deleteLoopItems(sessionId: string): void {
    this.db.query("DELETE FROM loop_items WHERE session_id = $sessionId").run({ sessionId });
  }

  listSessions(threadId: string): HarnessSession[] {
    return (
      this.db
        .query("SELECT harness, session_id, thread_id FROM harness_sessions WHERE thread_id = $threadId ORDER BY created_at, rowid")
        .all({ threadId }) as Array<{ harness: string; session_id: string; thread_id: string }>
    ).map((row) => ({ harness: row.harness, sessionId: row.session_id, threadId: row.thread_id }));
  }

  /** Whether a summary compaction card was posted after `sessionId`'s last recorded answer. */
  hasSummaryAfterSession(threadId: string, sessionId: string): boolean {
    const row = this.db
      .query(
        `SELECT 1 AS hit FROM messages
         WHERE thread_id = $threadId AND role = 'card' AND json_extract(card, '$.kind') = 'summary'
           AND rowid > COALESCE(
             (SELECT MAX(rowid) FROM messages
              WHERE thread_id = $threadId AND role = 'assistant' AND json_extract(meta, '$.sessionId') = $sessionId),
             0
           )
         LIMIT 1`,
      )
      .get({ threadId, sessionId }) as { hit: number } | null;
    return row !== null;
  }

  /** An agent's threads, including every conversation that it shares with other agents. */
  listThreadsForAgent(agentId: string, personId = DEFAULT_PERSON_ID): StoredThread[] {
    return this.all(
      `${THREAD_SELECT} WHERE t.person_id = $personId AND ${AGENT_IN_THREAD}`,
      { personId, agentId },
      toThread,
    );
  }

  /**
   * Threads that another agent started before each pair of agents shared one conversation, for
   * every person.
   */
  listOldAgentThreads(): StoredThread[] {
    return this.all("SELECT * FROM threads WHERE source = 'agent' AND peer_agent_id IS NULL", {}, toThread);
  }

  /**
   * Temporary chats of every person whose latest activity is older than `idleBefore`, or every
   * temporary chat without it.
   */
  listTemporaryThreads(idleBefore?: number): StoredThread[] {
    return this.all(
      "SELECT * FROM threads WHERE temporary = 1 AND ($idleBefore IS NULL OR updated_at < $idleBefore)",
      { idleBefore: idleBefore ?? null },
      toThread,
    );
  }

  listThreadsForPerson(personId: string): StoredThread[] {
    return this.all("SELECT * FROM threads WHERE person_id = $personId", { personId }, toThread);
  }

  deleteThread(id: string): boolean {
    return deleteThreadRows(this.db, id);
  }

  /**
   * Records that the person has read a thread up to `at`, and returns the threads that changed. A
   * feed shows the memory proposals of the runs and agents' threads behind its cards, so those
   * proposals count as seen with it.
   */
  markThreadRead(id: string, at = Date.now()): StoredThread[] {
    const ids = this.db.transaction(() =>
      this.db
        .query(
          `UPDATE threads AS t SET read_at = $at
           WHERE COALESCE(t.read_at, 0) < $at AND (t.id = $id OR (
             t.source IN ('schedule', 'agent') AND t.replied_at IS NULL AND EXISTS (SELECT 1 ${UNSEEN_PROPOSALS})
             AND EXISTS (SELECT 1 FROM threads f WHERE f.id = $id AND f.source = 'feed' AND f.person_id = t.person_id
               AND f.agent_id IN (t.agent_id, t.peer_agent_id))))
           RETURNING id`,
        )
        .all({ id, at }) as { id: string }[],
    )();
    return ids.flatMap((row) => this.getThread(row.id) ?? []);
  }

  /** Removes the feed's conversation in one transaction, keeping its identity and model choices. */
  clearFeed(id: string): StoredThread | null {
    return this.db.transaction(() => {
      this.db.query("DELETE FROM attachments WHERE thread_id = $id").run({ id });
      this.db.query("DELETE FROM pending_requests WHERE thread_id = $id").run({ id });
      this.db.query("DELETE FROM memories WHERE thread_id = $id AND status = 'proposed'").run({ id });
      this.db.query("DELETE FROM messages WHERE thread_id = $id").run({ id });
      this.db.query("DELETE FROM outside_reads WHERE thread_id = $id").run({ id });
      this.db.query("DELETE FROM harness_sessions WHERE thread_id = $id").run({ id });
      return this.updateThread(id, { sessionId: null, memorySnapshot: null, status: "idle", runningSince: null });
    })();
  }

  addMessage(input: {
    threadId: string;
    role: MessageRole;
    text: string;
    status: MessageStatus;
    harness?: string;
    model?: string | null;
    card?: MessageCard;
    voiceCallId?: string;
    /** The delegated answer that this message copies into a feed. */
    postedFrom?: string;
    /** The agent that wrote this user message, in a thread that another agent started. */
    fromAgentId?: string;
    work?: GroupWorkMark;
    /** Keeps the answer out of the conversation until `revealMessage`, which may never come. */
    hidden?: boolean;
  }): Message {
    const message: Message = {
      id: crypto.randomUUID(),
      threadId: input.threadId,
      role: input.role,
      text: input.text,
      activities: [],
      attachments: [],
      status: input.status,
      ...(input.harness ? { harness: input.harness, model: input.model ?? null } : {}),
      ...(input.card ? { card: input.card } : {}),
      ...(input.voiceCallId ? { voiceCallId: input.voiceCallId } : {}),
      ...(input.fromAgentId ? { fromAgentId: input.fromAgentId } : {}),
      ...(input.work ? { work: input.work } : {}),
      createdAt: Date.now(),
    };
    if (message.status !== "streaming") message.completedAt = message.createdAt;
    this.db
      .query(
        `INSERT INTO messages (id, thread_id, role, text, activities, status, error, harness, model, card, voice_call_id, posted_from, from_agent_id, work, hidden, created_at, completed_at)
         VALUES ($id, $threadId, $role, $text, '[]', $status, NULL, $harness, $model, $card, $voiceCallId, $postedFrom, $fromAgentId, $work, $hidden, $createdAt, $completedAt)`,
      )
      .run({
        id: message.id,
        threadId: message.threadId,
        role: message.role,
        text: message.text,
        status: message.status,
        harness: message.harness ?? null,
        model: message.model ?? null,
        card: message.card ? JSON.stringify(message.card) : null,
        voiceCallId: message.voiceCallId ?? null,
        postedFrom: input.postedFrom ?? null,
        fromAgentId: input.fromAgentId ?? null,
        work: input.work ? JSON.stringify(input.work) : null,
        hidden: input.hidden ? 1 : 0,
        createdAt: message.createdAt,
        completedAt: message.completedAt ?? null,
      });
    return message;
  }

  updateMessage(id: string, patch: MessagePatch): Message | null {
    const current = this.getMessage(id);
    if (!current) return null;
    const next: Message = {
      ...current,
      text: patch.text ?? current.text,
      activities: patch.activities ?? current.activities,
      status: patch.status ?? current.status,
    };
    const error = patch.error === undefined ? current.error : (patch.error ?? undefined);
    const completedAt =
      patch.completedAt === undefined ? current.completedAt : (patch.completedAt ?? undefined);
    if (error === undefined) delete next.error;
    else next.error = error;
    if (completedAt === undefined) delete next.completedAt;
    else next.completedAt = completedAt;
    const currentMeta = patch.meta === undefined ? this.getMessageMeta(id) : patch.meta;
    if (currentMeta) next.stats = publicMessageStats(currentMeta);
    else delete next.stats;
    const nextCard = patch.card === undefined ? current.card : patch.card;
    if (nextCard) next.card = nextCard;
    else delete next.card;
    const textChanged = next.text !== current.text;
    this.db
      .query(
        // Setting the text rebuilds its search index entry, even when it is the same text.
        `UPDATE messages SET ${textChanged ? "text = $text, " : ""}activities = $activities, status = $status,
           error = $error, meta = $meta, card = $card, completed_at = $completedAt WHERE id = $id`,
      )
      .run({
        id,
        ...(textChanged ? { text: next.text } : {}),
        activities: JSON.stringify(next.activities),
        status: next.status,
        error: next.error ?? null,
        meta: currentMeta ? JSON.stringify(currentMeta) : null,
        card: nextCard ? JSON.stringify(nextCard) : null,
        completedAt: next.completedAt ?? null,
      });
    return next;
  }

  /** Marks an answer as the result of what its group worked out. */
  markWorkResult(id: string): Message {
    this.db.query("UPDATE messages SET work = $work WHERE id = $id").run({ id, work: JSON.stringify({ kind: "result" }) });
    return this.getMessage(id)!;
  }

  /**
   * The results that Skishes posted in a chat for the groups that it asked, since the chat's
   * last completed answer, oldest first. The chat's session never saw them.
   */
  groupResultsSinceLastAnswer(threadId: string): Message[] {
    return this.all(
      `SELECT * FROM messages
       WHERE thread_id = $threadId AND work IS NOT NULL AND posted_from IS NOT NULL
         AND rowid > (SELECT COALESCE(MAX(rowid), 0) FROM messages
                      WHERE thread_id = $threadId AND role = 'assistant' AND status = 'complete'
                        AND posted_from IS NULL)
       ORDER BY rowid`,
      { threadId },
      (row: MessageRow) => toMessage(row, []),
    );
  }

  /** Saves the group that an answer suggests, or what the person decided about it. */
  setGroupSuggestion(id: string, suggestion: GroupSuggestion): Message | null {
    this.db.query("UPDATE messages SET group_suggestion = $suggestion WHERE id = $id").run({ id, suggestion: JSON.stringify(suggestion) });
    return this.getMessage(id);
  }

  /** Saves the check-in that an answer planned, or what became of it. */
  setCheckIn(id: string, checkIn: CheckIn): Message | null {
    this.db.query("UPDATE messages SET check_in = $checkIn WHERE id = $id").run({ id, checkIn: JSON.stringify(checkIn) });
    return this.getMessage(id);
  }

  /** The answer whose check-in a thread waits for. A thread has at most one. */
  waitingCheckIn(threadId: string): Message | null {
    return this.one(
      "SELECT * FROM messages WHERE thread_id = $threadId AND json_extract(check_in, '$.status') = 'waiting' ORDER BY rowid DESC LIMIT 1",
      { threadId },
      (row: MessageRow) => toMessage(row, []),
    );
  }

  /** The check-in that the person cancelled after their newest message in a thread, if any. */
  checkInCancelledSinceLastMessage(threadId: string): CheckIn | null {
    return this.one(
      `SELECT check_in FROM messages
       WHERE thread_id = $threadId AND json_extract(check_in, '$.status') = 'cancelled' AND json_extract(check_in, '$.resolvedAt') >
           (SELECT COALESCE(MAX(created_at), 0) FROM messages WHERE thread_id = $threadId AND role = 'user')
       ORDER BY rowid DESC LIMIT 1`,
      { threadId },
      (row: { check_in: string }) => JSON.parse(row.check_in) as CheckIn,
    );
  }

  /** The answers whose check-ins are due, earliest first. */
  listDueCheckIns(now: number): Message[] {
    return this.all(
      `SELECT * FROM messages WHERE json_extract(check_in, '$.status') = 'waiting' AND json_extract(check_in, '$.at') <= $now
       ORDER BY json_extract(check_in, '$.at')`,
      { now },
      (row: MessageRow) => toMessage(row, []),
    );
  }

  /** Shows an answer that Skishes kept hidden while the agent decided whether to write. */
  revealMessage(id: string): Message | null {
    this.db.query("UPDATE messages SET hidden = 0 WHERE id = $id").run({ id });
    return this.getMessage(id);
  }

  /** Whether an agent suggested a group since a time that the person did not start. */
  hasUnusedGroupSuggestion(agentId: string, personId: string, since: number): boolean {
    return (
      this.db
        .query(
          `SELECT 1 FROM messages m JOIN threads t ON t.id = m.thread_id
           WHERE m.group_suggestion IS NOT NULL AND m.created_at > $since AND t.agent_id = $agentId AND t.person_id = $personId
             AND json_extract(m.group_suggestion, '$.status') <> 'started' LIMIT 1`,
        )
        .get({ agentId, personId, since }) !== null
    );
  }

  /** What the person decided about a thread's suggested groups after their newest message, oldest first. */
  groupSuggestionsSinceLastMessage(threadId: string): GroupSuggestion[] {
    return this.all(
      `SELECT group_suggestion FROM messages
       WHERE thread_id = $threadId AND group_suggestion IS NOT NULL
         AND json_extract(group_suggestion, '$.resolvedAt') >
           (SELECT COALESCE(MAX(created_at), 0) FROM messages WHERE thread_id = $threadId AND role = 'user')
       ORDER BY rowid`,
      { threadId },
      (row: { group_suggestion: string }) => JSON.parse(row.group_suggestion) as GroupSuggestion,
    );
  }

  /**
   * Adds or removes one reaction of the person's, or of an agent's when `agentId` is set. Doing
   * either twice changes nothing. Returns null when the message does not exist.
   */
  setReaction(id: string, { emoji, agentId }: MessageReaction, on: boolean): Message | null {
    return this.db.transaction(() => {
      const row = this.db.query("SELECT reactions FROM messages WHERE id = $id").get({ id }) as Pick<MessageRow, "reactions"> | null;
      if (!row) return null;
      const before = parseReactions(row.reactions);
      const has = before.some((reaction) => reaction.emoji === emoji && reaction.agentId === agentId);
      if (has !== on) {
        const after = on
          ? [...before, { emoji, ...(agentId ? { agentId } : {}), at: Date.now() }]
          : before.filter((reaction) => reaction.emoji !== emoji || reaction.agentId !== agentId);
        this.db
          .query("UPDATE messages SET reactions = $reactions WHERE id = $id")
          .run({ id, reactions: after.length ? JSON.stringify(after) : null });
      }
      return this.getMessage(id);
    })();
  }

  /**
   * The answers in a thread that the person reacted to after their newest message, oldest first,
   * with the new reactions and each answer's text.
   */
  reactionsSinceLastMessage(threadId: string): Array<{ emoji: string[]; text: string; card: MessageCard | null }> {
    return this.all(
      `SELECT reactions, text, card,
              (SELECT COALESCE(MAX(created_at), 0) FROM messages WHERE thread_id = $threadId AND role = 'user') AS since
       FROM messages
       WHERE thread_id = $threadId AND role IN ('assistant', 'card') AND reactions IS NOT NULL
       ORDER BY created_at, rowid`,
      { threadId },
      (row: { reactions: string; text: string; card: string | null; since: number }) => ({
        emoji: parseReactions(row.reactions).filter((reaction) => reaction.at > row.since).map((reaction) => reaction.emoji),
        text: row.text,
        card: parseMessageCard(row.card),
      }),
    ).filter(({ emoji }) => emoji.length > 0);
  }

  listEmoji(): StoredEmoji[] {
    return this.all(`SELECT ${EMOJI_COLUMNS} FROM custom_emoji ORDER BY name`, {}, (row: StoredEmoji) => row);
  }

  getEmoji(name: string): StoredEmoji | null {
    return this.one(`SELECT ${EMOJI_COLUMNS} FROM custom_emoji WHERE name = $name`, { name }, (row: StoredEmoji) => row);
  }

  /** How many custom emoji the host has, and how many of them one person added. */
  countEmoji(personId: string): { host: number; person: number } {
    return this.db
      .query<{ host: number; person: number }, [string]>("SELECT COUNT(*) AS host, COUNT(*) FILTER (WHERE added_by = ?) AS person FROM custom_emoji")
      .get(personId)!;
  }

  /** Adds a custom emoji, or returns null when the name is taken. */
  addEmoji(input: Omit<StoredEmoji, "createdAt"> & { mimeType: string; image: Uint8Array }): StoredEmoji | null {
    const added = this.db
      .query(`INSERT INTO custom_emoji (name, description, mime_type, image, added_by, created_at)
              VALUES ($name, $description, $mimeType, $image, $addedBy, $createdAt) ON CONFLICT (name) DO NOTHING`)
      .run({ ...input, createdAt: Date.now() });
    return added.changes ? this.getEmoji(input.name) : null;
  }

  describeEmoji(name: string, description: string): StoredEmoji | null {
    this.db.query("UPDATE custom_emoji SET description = $description WHERE name = $name").run({ name, description });
    return this.getEmoji(name);
  }

  deleteEmoji(name: string): void {
    this.db.query("DELETE FROM custom_emoji WHERE name = $name").run({ name });
  }

  emojiImage(name: string): { mimeType: string; image: Uint8Array<ArrayBuffer> } | null {
    return this.one(
      "SELECT mime_type AS mimeType, image FROM custom_emoji WHERE name = $name",
      { name },
      (row: { mimeType: string; image: Uint8Array<ArrayBuffer> }) => row,
    );
  }

  /** The person's newest message before a message in the same thread. */
  userMessageBefore(threadId: string, messageId: string): Message | null {
    return this.one(
      `SELECT * FROM messages WHERE thread_id = $threadId AND role = 'user'
         AND rowid < (SELECT rowid FROM messages WHERE id = $messageId AND thread_id = $threadId)
       ORDER BY rowid DESC LIMIT 1`,
      { threadId, messageId },
      (row: MessageRow) => toMessage(row, []),
    );
  }

  /** Reads the full stored metadata (including raw provider usage) for one message. */
  getMessageMeta(id: string): StoredMessageMeta | null {
    const row = this.db.query("SELECT meta FROM messages WHERE id = $id").get({ id }) as
      | { meta: string | null }
      | null;
    return parseMessageMeta(row?.meta ?? null);
  }

  getMessage(id: string): Message | null {
    const row = this.db.query("SELECT * FROM messages WHERE id = $id").get({ id }) as
      | MessageRow
      | null;
    if (!row) return null;
    return toMessage(row, this.listAttachmentsForMessage(id).map(publicAttachment));
  }

  /** The newest message that is not a card, or the person's newest one with `role`. */
  latestMessage(threadId: string, role?: "user"): Message | null {
    const row = this.db
      .query(
        `SELECT id FROM messages WHERE thread_id = $threadId AND hidden = 0 AND ${role ? "role = 'user'" : "role != 'card'"}
         ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      )
      .get({ threadId }) as { id: string } | null;
    return row && this.getMessage(row.id);
  }

  listMessages(threadId: string): Message[] {
    const rows = this.db
      .query("SELECT * FROM messages WHERE thread_id = $threadId AND hidden = 0 ORDER BY created_at, rowid")
      .all({ threadId }) as MessageRow[];
    const byMessage = attachmentsByMessage(this.listAttachmentsForThread(threadId));
    return rows.map((row) => toMessage(row, byMessage.get(row.id) ?? []));
  }

  listVoiceCallMessages(threadId: string, voiceCallId: string): Message[] {
    return this.all(
      `SELECT * FROM messages WHERE thread_id = $threadId AND voice_call_id = $voiceCallId ORDER BY created_at, rowid`,
      { threadId, voiceCallId },
      (row: MessageRow) => toMessage(row, this.listAttachmentsForMessage(row.id).map(publicAttachment)),
    );
  }

  /** Counts a thread's messages, and how many of them the person wrote. */
  countMessages(threadId: string): { total: number; user: number } {
    return this.db
      .query(
        "SELECT COUNT(*) AS total, COALESCE(SUM(role = 'user'), 0) AS user FROM messages WHERE thread_id = $threadId",
      )
      .get({ threadId }) as { total: number; user: number };
  }

  /**
   * A thread's messages that have text, newest first, with only their ID, role, text, sending
   * agent, and time. Rows
   * are read as the caller asks for them, so a caller that stops early reads only the recent ones.
   */
  *recentMessageTexts(
    threadId: string,
  ): Generator<{ id: string; role: MessageRole; text: string; fromAgentId: string | null; createdAt: number }> {
    yield* this.db
      .query(
        `SELECT id, role, text, from_agent_id AS fromAgentId, created_at AS createdAt FROM messages
         WHERE thread_id = $threadId AND text != '' AND ${NOT_SUMMARY}
         ORDER BY created_at DESC, rowid DESC`,
      )
      .iterate({ threadId }) as IterableIterator<{ id: string; role: MessageRole; text: string; fromAgentId: string | null; createdAt: number }>;
  }

  /** The agent that wrote the newest message by an agent in a conversation that agents share. */
  lastWriter(threadId: string): string | null {
    const row = this.db
      .query(
        `SELECT from_agent_id AS agentId FROM messages
         WHERE thread_id = $threadId AND from_agent_id IS NOT NULL
         ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      )
      .get({ threadId }) as { agentId: string } | null;
    return row?.agentId ?? null;
  }

  /** The context window that the thread's newest answer reported, if any did. */
  lastContextWindow(threadId: string): number | undefined {
    const row = this.db
      .query(
        `SELECT json_extract(meta, '$.usage.contextWindow') AS window FROM messages
         WHERE thread_id = $threadId AND role = 'assistant' AND json_extract(meta, '$.usage.contextWindow') > 0
         ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      )
      .get({ threadId }) as { window: number } | null;
    return row?.window ?? undefined;
  }

  /** The context token count that the newest finished answer in `sessionId` reported, if any did. */
  lastContextTokens(threadId: string, sessionId: string): number | undefined {
    const row = this.db
      .query(
        `SELECT json_extract(meta, '$.usage.contextTokens') AS tokens FROM messages
         WHERE thread_id = $threadId AND role = 'assistant' AND status = 'complete'
           AND json_extract(meta, '$.sessionId') = $sessionId
           AND json_extract(meta, '$.usage.contextTokens') > 0
         ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      )
      .get({ threadId, sessionId }) as { tokens: number } | null;
    return typeof row?.tokens === "number" && Number.isFinite(row.tokens) && row.tokens > 0 ? row.tokens : undefined;
  }

  /**
   * Records outside content that a run in this thread read, such as an email or a web page, so
   * that later memory saves in the thread can be compared with it. Nothing is recorded for a run
   * without a stored thread, such as a background script.
   */
  recordOutsideRead(input: { threadId: string; kind: OutsideContent; tool: string; text: string; createdAt?: number }): void {
    const text = input.text.slice(0, MAX_OUTSIDE_READ_CHARS);
    if (!text.trim()) return;
    this.db
      .query(
        `INSERT INTO outside_reads (thread_id, kind, tool, text, created_at)
         SELECT $threadId, $kind, $tool, $text, $createdAt WHERE EXISTS (SELECT 1 FROM threads WHERE id = $threadId)`,
      )
      .run({ threadId: input.threadId, kind: input.kind, tool: input.tool, text, createdAt: input.createdAt ?? Date.now() });
  }

  /**
   * The kinds of outside content that a thread has read, which is empty for most threads. With
   * "session", only reads since its latest summary card count, because a summary starts a new
   * session. The memory check needs "ever", because the summary can repeat what an email said.
   */
  outsideReadKinds(threadId: string, scope: "ever" | "session" = "ever"): OutsideContent[] {
    return this.all(
      `SELECT DISTINCT kind FROM outside_reads
       WHERE thread_id = $threadId
         AND ($scope = 'ever' OR created_at >= (
           SELECT COALESCE(MAX(created_at), 0) FROM messages
           WHERE thread_id = $threadId AND role = 'card' AND json_extract(card, '$.kind') = 'summary'))`,
      { threadId, scope },
      (row: { kind: OutsideContent }) => row.kind,
    );
  }

  /**
   * The kind of the first outside read in a thread whose text has these words in a row, with
   * stemming, or null when none has. `words` are plain letters and digits.
   */
  outsideReadWith(threadId: string, words: readonly string[]): OutsideContent | null {
    return this.one(
      `SELECT r.kind FROM outside_reads_fts f JOIN outside_reads r ON r.id = f.rowid
       WHERE outside_reads_fts MATCH $phrase AND r.thread_id = $threadId LIMIT 1`,
      { phrase: ftsPhrase(words), threadId },
      (row: { kind: OutsideContent }) => row.kind,
    );
  }

  /** The outside reads in a thread whose text holds `part` exactly. */
  outsideReadsWithText(threadId: string, part: string): string[] {
    return this.all(
      "SELECT text FROM outside_reads WHERE thread_id = $threadId AND instr(text, $part) > 0",
      { threadId, part },
      (row: { text: string }) => row.text,
    );
  }

  /** The texts of the person's own messages in a thread. Messages that another agent sent do not count. */
  personTexts(threadId: string): string[] {
    return this.all(
      "SELECT text FROM messages WHERE thread_id = $threadId AND role = 'user' AND from_agent_id IS NULL AND text != ''",
      { threadId },
      (row: { text: string }) => row.text,
    );
  }

  /** The newest summary card in a thread, which marks its latest compaction. */
  latestSummary(threadId: string): Message | null {
    return this.one(
      `SELECT * FROM messages WHERE thread_id = $threadId AND role = 'card' AND json_extract(card, '$.kind') = 'summary'
       ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      { threadId },
      (row: MessageRow) => toMessage(row, []),
    );
  }

  /**
   * The finished messages with text or tool steps that came after a thread's latest summary
   * card, oldest first: what the next summary has to cover. Leaves out other summary cards.
   */
  messagesSinceSummary(threadId: string): Array<Pick<Message, "role" | "text" | "createdAt" | "activities" | "fromAgentId">> {
    return this.all(
      `SELECT role, text, activities, from_agent_id, created_at FROM messages
       WHERE thread_id = $threadId AND (text != '' OR (activities IS NOT NULL AND activities != '[]'))
         AND status != 'streaming' AND ${NOT_SUMMARY}
         AND rowid > (SELECT COALESCE(MAX(rowid), 0) FROM messages
                      WHERE thread_id = $threadId AND role = 'card' AND json_extract(card, '$.kind') = 'summary')
       ORDER BY created_at, rowid`,
      { threadId },
      (row: { role: MessageRole; text: string; activities: string | null; from_agent_id: string | null; created_at: number }) => ({
        role: row.role,
        text: row.text,
        createdAt: row.created_at,
        activities: row.activities ? (JSON.parse(row.activities) as Activity[]) : [],
        ...(row.from_agent_id ? { fromAgentId: row.from_agent_id } : {}),
      }),
    );
  }

  /**
   * A thread's cards that came after its last completed answer, oldest first. An answer that
   * Skishes copied in from a delegated thread does not count, because the feed's session never saw
   * it, and the card that it belongs to tells the agent about it.
   */
  listCardsSinceLastAnswer(threadId: string): Message[] {
    return this.all(
      `SELECT * FROM messages
       WHERE thread_id = $threadId AND role = 'card' AND ${NOT_SUMMARY}
         AND rowid > (SELECT COALESCE(MAX(rowid), 0) FROM messages
                      WHERE thread_id = $threadId AND role = 'assistant' AND status = 'complete'
                        AND posted_from IS NULL)
       ORDER BY created_at, rowid`,
      { threadId },
      (row: MessageRow) => toMessage(row, []),
    );
  }

  /**
   * One page of a thread's messages with their attachments, oldest first: the newest `limit`
   * messages, or the ones before the message `beforeId`. With `throughId`, the page grows until
   * it reaches that message and a few before it, so that a search result can open at the
   * message in one request. Leaves out streaming messages unless `includeStreaming` is set.
   * Returns null when `beforeId` or `throughId` is not in the thread.
   */
  pageMessages(
    threadId: string,
    options: { beforeId?: string; throughId?: string; limit: number; includeStreaming?: boolean },
  ): { messages: Message[]; hasEarlier: boolean } | null {
    const position = (id: string) =>
      this.db
        .query("SELECT created_at, rowid FROM messages WHERE id = $id AND thread_id = $threadId")
        .get({ id, threadId }) as { created_at: number; rowid: number } | null;
    let before: { created_at: number; rowid: number } | null = null;
    if (options.beforeId !== undefined) {
      before = position(options.beforeId);
      if (!before) return null;
    }
    let limit = options.limit;
    if (options.throughId !== undefined) {
      const through = position(options.throughId);
      if (!through) return null;
      const { count } = this.db
        .query(
          `SELECT COUNT(*) AS count FROM messages
           WHERE thread_id = $threadId AND hidden = 0 AND ($includeStreaming OR status != 'streaming')
             AND ($beforeAt IS NULL OR created_at < $beforeAt OR (created_at = $beforeAt AND rowid < $beforeRowid))
             AND (created_at > $throughAt OR (created_at = $throughAt AND rowid >= $throughRowid))`,
        )
        .get({
          threadId,
          includeStreaming: options.includeStreaming ? 1 : 0,
          beforeAt: before?.created_at ?? null,
          beforeRowid: before?.rowid ?? null,
          throughAt: through.created_at,
          throughRowid: through.rowid,
        }) as { count: number };
      if (count > 0) limit = Math.max(limit, count + MESSAGES_BEFORE_TARGET);
    }
    const rows = this.db
      .query(
        `SELECT * FROM messages
         WHERE thread_id = $threadId AND hidden = 0 AND ($includeStreaming OR status != 'streaming')
           AND ($beforeAt IS NULL OR created_at < $beforeAt OR (created_at = $beforeAt AND rowid < $beforeRowid))
         ORDER BY created_at DESC, rowid DESC
         LIMIT $take`,
      )
      .all({
        threadId,
        includeStreaming: options.includeStreaming ? 1 : 0,
        beforeAt: before?.created_at ?? null,
        beforeRowid: before?.rowid ?? null,
        take: limit + 1,
      }) as MessageRow[];
    const hasEarlier = rows.length > limit;
    const page = rows.slice(0, limit).reverse();
    const attachments = this.db
      .query(
        `SELECT * FROM attachments WHERE message_id IN (SELECT value FROM json_each($ids))
         ORDER BY created_at, rowid`,
      )
      .all({ ids: JSON.stringify(page.map((row) => row.id)) }) as AttachmentRow[];
    const byMessage = attachmentsByMessage(attachments.map(toAttachment));
    return { messages: page.map((row) => toMessage(row, byMessage.get(row.id) ?? [])), hasEarlier };
  }

  /** Searches one agent's past messages with SQLite FTS5. Never returns another agent's or person's messages. */
  searchMessages(
    agentId: string,
    rawQuery: string,
    options: { limit?: number; excludeThreadId?: string; personId?: string } = {},
  ): ConversationSearchHit[] {
    const hits = this.searchMessagesForPerson(options.personId ?? DEFAULT_PERSON_ID, rawQuery, { ...options, agentId });
    return hits.map(({ agentId: _agentId, ...hit }) => hit);
  }

  /** Searches past messages across one person's agents (or one named agent) with SQLite FTS5. */
  searchMessagesForPerson(
    personId: string,
    rawQuery: string,
    options: { agentId?: string; limit?: number; excludeThreadId?: string } = {},
  ): FleetConversationSearchHit[] {
    const ftsQuery = buildFtsQuery(rawQuery);
    if (!ftsQuery) return [];
    const limit = Math.max(1, Math.min(25, options.limit ?? 10));
    const agentId = options.agentId ?? null;
    const excludeThreadId = options.excludeThreadId ?? null;
    return this.all(
      `SELECT
         t.agent_id,
         m.id AS message_id,
         m.thread_id,
         t.title AS thread_title,
         t.source AS thread_source,
         m.role,
         snippet(messages_fts, 0, '[', ']', '…', 24) AS snippet,
         m.created_at
       FROM messages_fts
       JOIN messages m ON m.rowid = messages_fts.rowid
       JOIN threads t ON t.id = m.thread_id
       WHERE messages_fts MATCH $ftsQuery
         AND t.person_id = $personId
         AND ($agentId IS NULL OR ${AGENT_IN_THREAD})
         AND t.report_draft = 0
         AND t.temporary = 0
         AND m.status != 'streaming'
         AND ($excludeThreadId IS NULL OR m.thread_id != $excludeThreadId)
       ORDER BY bm25(messages_fts), m.created_at DESC
       LIMIT $limit`,
      { ftsQuery, personId, agentId, excludeThreadId, limit },
      (row: {
        agent_id: string;
        message_id: string;
        thread_id: string;
        thread_title: string;
        thread_source: ThreadSource;
        role: MessageRole;
        snippet: string;
        created_at: number;
      }) => ({
        agentId: row.agent_id,
        threadId: row.thread_id,
        threadTitle: row.thread_title,
        threadSource: toThreadSource(row.thread_source),
        messageId: row.message_id,
        role: row.role,
        snippet: row.snippet,
        createdAt: row.created_at,
      }),
    );
  }

  /**
   * Finds messages in one person's threads for the search window, newest first. Every word
   * must match, and the last word may be partly typed (see `buildTypedFtsQuery`). Cards,
   * unfinished answers, and draft reports are left out.
   */
  findMessagesForPerson(personId: string, rawQuery: string, options: { limit?: number } = {}): MessageSearchHit[] {
    const ftsQuery = buildTypedFtsQuery(rawQuery);
    if (!ftsQuery) return [];
    const limit = Math.max(1, Math.min(50, options.limit ?? 20));
    // A common word matches most messages. The index alone answers which ones, so only the person's
    // matches are read from the table, and only the results shown get a snippet. CROSS JOIN keeps
    // SQLite from starting at the matches, which reads the full row of each one.
    const rows = this.all(
      `SELECT
         t.agent_id,
         m.rowid,
         m.id AS message_id,
         m.thread_id,
         t.title AS thread_title,
         t.source AS thread_source,
         m.role,
         m.from_agent_id,
         m.created_at
       FROM threads t
       CROSS JOIN messages m ON m.thread_id = t.id
       WHERE t.person_id = $personId
         AND t.report_draft = 0
         AND t.temporary = 0
         AND m.rowid IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH $ftsQuery)
         AND m.role != 'card'
         AND m.status != 'streaming'
       ORDER BY m.created_at DESC, m.rowid DESC
       LIMIT $limit`,
      { ftsQuery, personId, limit },
      (row: {
        rowid: number;
        agent_id: string;
        message_id: string;
        thread_id: string;
        thread_title: string;
        thread_source: ThreadSource;
        role: MessageRole;
        from_agent_id: string | null;
        created_at: number;
      }) => row,
    );
    if (rows.length === 0) return [];
    const snippets = new Map(
      this.all(
        // The + keeps SQLite from opening the full-text query again for each row.
        `SELECT rowid, snippet(messages_fts, 0, '${SNIPPET_OPEN}', '${SNIPPET_CLOSE}', '…', 20) AS snippet
         FROM messages_fts
         WHERE messages_fts MATCH $ftsQuery AND +rowid IN (SELECT value FROM json_each($rowids))`,
        { ftsQuery, rowids: JSON.stringify(rows.map((row) => row.rowid)) },
        (row: { rowid: number; snippet: string }) => [row.rowid, row.snippet] as const,
      ),
    );
    return rows.map((row) => ({
      messageId: row.message_id,
      threadId: row.thread_id,
      agentId: row.agent_id,
      threadTitle: row.thread_title,
      threadSource: toThreadSource(row.thread_source),
      role: row.role,
      ...(row.from_agent_id ? { fromAgentId: row.from_agent_id } : {}),
      snippet: snippetParts(snippets.get(row.rowid) ?? ""),
      createdAt: row.created_at,
    }));
  }

  /** Lists recent visible threads across one person's agents for fleet auditing. */
  listFleetThreads(
    personId: string,
    options: { agentId?: string; source?: ThreadSource; sinceMs?: number; limit?: number } = {},
  ): FleetThreadSummary[] {
    const limit = Math.max(1, Math.min(50, options.limit ?? 25));
    const agentId = options.agentId ?? null;
    const source = options.source ?? null;
    const sinceMs = options.sinceMs ?? null;
    return this.all(
      `SELECT
         t.id,
         t.agent_id,
         t.title,
         t.source,
         t.task_id,
         t.settled_at,
         t.status,
         t.created_at,
         t.updated_at,
         (SELECT COUNT(*) FROM messages m WHERE m.thread_id = t.id AND ${NOT_SUMMARY}) AS message_count
       FROM threads t
       WHERE t.person_id = $personId
         AND t.report_draft = 0
         AND t.temporary = 0
         AND ($agentId IS NULL OR t.agent_id = $agentId)
         AND ($source IS NULL OR t.source = $source)
         AND ($sinceMs IS NULL OR t.updated_at >= $sinceMs)
       ORDER BY t.updated_at DESC
       LIMIT $limit`,
      { personId, agentId, source, sinceMs, limit },
      (row: {
        id: string;
        agent_id: string;
        title: string;
        source: ThreadSource;
        task_id: string | null;
        settled_at: number | null;
        status: ThreadStatus;
        created_at: number;
        updated_at: number;
        message_count: number;
      }) => ({
        id: row.id,
        agentId: row.agent_id,
        title: row.title,
        source: toThreadSource(row.source),
        taskId: row.task_id,
        settled: row.settled_at !== null,
        status: row.status,
        messageCount: row.message_count,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }),
    );
  }

  /**
   * Lists the token counts of every finished answer since a time, across the household, for
   * Settings → Usage. It reads only the numbers from each message's metadata, never the text.
   */
  listUsageSince(sinceMs: number): UsageRow[] {
    return this.all(
      `SELECT t.person_id, t.agent_id, m.thread_id, t.source, t.task_id, m.status, m.harness,
         COALESCE(json_extract(m.meta, '$.resolvedModel'), m.model) AS model,
         json_extract(m.meta, '$.usage.inputTokens') AS input_tokens,
         json_extract(m.meta, '$.usage.cachedInputTokens') AS cached_input_tokens,
         json_extract(m.meta, '$.usage.outputTokens') AS output_tokens,
         json_extract(m.meta, '$.turns') AS model_requests,
         json_extract(m.meta, '$.costUsd') AS cost_usd
       FROM messages m
       JOIN threads t ON t.id = m.thread_id
       WHERE m.role = 'assistant' AND m.created_at >= $sinceMs
         AND m.posted_from IS NULL AND m.status != 'streaming'`,
      { sinceMs },
      (row: {
        person_id: string;
        agent_id: string;
        thread_id: string;
        source: ThreadSource;
        task_id: string | null;
        status: MessageStatus;
        harness: string | null;
        model: string | null;
        input_tokens: number | null;
        cached_input_tokens: number | null;
        output_tokens: number | null;
        model_requests: number | null;
        cost_usd: number | null;
      }) => ({
        personId: row.person_id,
        agentId: row.agent_id,
        threadId: row.thread_id,
        source: toThreadSource(row.source),
        taskId: row.task_id,
        failed: row.status === "failed",
        harness: row.harness,
        model: typeof row.model === "string" ? row.model : null,
        inputTokens: count(row.input_tokens),
        cachedInputTokens: count(row.cached_input_tokens),
        outputTokens: count(row.output_tokens),
        modelRequests: count(row.model_requests),
        costUsd: typeof row.cost_usd === "number" && Number.isFinite(row.cost_usd) ? row.cost_usd : null,
      }),
    );
  }

  /** The owner, agent, title, and kind of each thread, for the usage report's top conversations. */
  usageThreads(ids: readonly string[]): Map<string, { personId: string; agentId: string; title: string; source: ThreadSource }> {
    const threads = new Map<string, { personId: string; agentId: string; title: string; source: ThreadSource }>();
    if (ids.length === 0) return threads;
    const rows = this.db.query(`SELECT id, person_id, agent_id, title, source FROM threads
      WHERE id IN (SELECT value FROM json_each(?))`).all(JSON.stringify(ids)) as Array<{
      id: string; person_id: string; agent_id: string; title: string; source: ThreadSource;
    }>;
    for (const row of rows) {
      threads.set(row.id, { personId: row.person_id, agentId: row.agent_id, title: row.title, source: toThreadSource(row.source) });
    }
    return threads;
  }

  /**
   * Counts each task's scheduled runs since a time by status, with the time and error of its
   * newest failure in that period.
   */
  scheduledRunCountsSince(sinceMs: number): Array<{
    taskId: string;
    status: ScheduledRun["status"];
    count: number;
    lastAt: number;
    lastError: string | null;
  }> {
    return this.db.query(`SELECT task_id AS taskId, status, COUNT(*) AS count, MAX(occurrence_at) AS lastAt,
        (SELECT r2.error FROM scheduled_runs r2 WHERE r2.task_id = r.task_id AND r2.status = r.status
          AND r2.occurrence_at >= $sinceMs ORDER BY r2.occurrence_at DESC, r2.id DESC LIMIT 1) AS lastError
      FROM scheduled_runs r WHERE occurrence_at >= $sinceMs GROUP BY task_id, status`).all({ sinceMs }) as Array<{
      taskId: string; status: ScheduledRun["status"]; count: number; lastAt: number; lastError: string | null;
    }>;
  }

  /** The tasks whose newest finished run failed. */
  failingTaskIds(): Set<string> {
    const rows = this.db.query("SELECT id FROM scheduled_tasks WHERE failing = 1").all() as Array<{ id: string }>;
    return new Set(rows.map((row) => row.id));
  }

  /** How many threads are scheduled runs, of all threads, for the storage breakdown. */
  threadCounts(): { threads: number; scheduled: number } {
    return this.db.query(`SELECT COUNT(*) AS threads, COALESCE(SUM(source = 'schedule'), 0) AS scheduled FROM threads`)
      .get() as { threads: number; scheduled: number };
  }

  /** Lists non-streaming assistant turns since a timestamp across one person's agents, including quiet scheduled runs. */
  listAssistantUsageSince(
    personId: string,
    sinceMs: number,
    agentId?: string,
  ): FleetAssistantTurnRow[] {
    return this.all(
      `SELECT
         t.agent_id,
         m.thread_id,
         t.source,
         t.task_id,
         t.report_draft,
         m.status,
         m.harness,
         m.model,
         m.meta,
         m.created_at
       FROM messages m
       JOIN threads t ON t.id = m.thread_id
       WHERE t.person_id = $personId
         AND m.role = 'assistant'
         AND m.posted_from IS NULL
         AND m.status != 'streaming'
         AND m.created_at >= $sinceMs
         AND ($agentId IS NULL OR t.agent_id = $agentId)
       ORDER BY m.created_at DESC`,
      { personId, sinceMs, agentId: agentId ?? null },
      (row: {
        agent_id: string;
        thread_id: string;
        source: ThreadSource;
        task_id: string | null;
        report_draft: number;
        status: MessageStatus;
        harness: string | null;
        model: string | null;
        meta: string | null;
        created_at: number;
      }) => {
        const meta = parseMessageMeta(row.meta);
        return {
          agentId: row.agent_id,
          threadId: row.thread_id,
          source: toThreadSource(row.source),
          taskId: row.task_id,
          reportDraft: row.report_draft === 1,
          status: row.status,
          harness: row.harness,
          model: row.model,
          stats: meta ? publicMessageStats(meta) : null,
          createdAt: row.created_at,
        };
      },
    );
  }

  createAttachment(input: {
    id: string;
    threadId: string;
    messageId: string | null;
    name: string;
    mimeType: string;
    sizeBytes: number;
    storagePath: string;
  }): StoredAttachment {
    const attachment: StoredAttachment = {
      id: input.id,
      threadId: input.threadId,
      messageId: input.messageId,
      name: input.name,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
      url: attachmentUrl(input.id),
      storagePath: input.storagePath,
      createdAt: Date.now(),
    };
    this.db
      .query(
        `INSERT INTO attachments (id, thread_id, message_id, name, mime_type, size_bytes, storage_path, created_at)
         VALUES ($id, $threadId, $messageId, $name, $mimeType, $sizeBytes, $storagePath, $createdAt)`,
      )
      .run({ ...attachment });
    return attachment;
  }

  getAttachment(id: string): StoredAttachment | null {
    return this.one("SELECT * FROM attachments WHERE id = $id", { id }, toAttachment);
  }

  addUserMessage(
    threadId: string,
    text: string,
    attachments: StoredAttachment[],
    options: { voiceCallId?: string; fromAgentId?: string; work?: GroupWorkMark } = {},
  ): Message {
    const create = () => this.addMessage({ threadId, role: "user", text, status: "complete", ...options });
    if (!attachments.length) return create();
    return this.db.transaction(() => {
      const message = create();
      const bind = this.db.query(
        "UPDATE attachments SET message_id = $messageId WHERE id = $id AND thread_id = $threadId AND message_id IS NULL",
      );
      for (const item of attachments) {
        if (!bind.run({ messageId: message.id, threadId, id: item.id }).changes) {
          throw new Error("Attachment is no longer available.");
        }
        message.attachments.push(publicAttachment({ ...item, messageId: message.id }));
      }
      return message;
    })();
  }

  listAttachmentsForMessage(messageId: string): StoredAttachment[] {
    return this.all(
      "SELECT * FROM attachments WHERE message_id = $messageId ORDER BY created_at, rowid",
      { messageId },
      toAttachment,
    );
  }

  listAttachmentsForThread(threadId: string): StoredAttachment[] {
    return this.all(
      "SELECT * FROM attachments WHERE thread_id = $threadId AND message_id IS NOT NULL ORDER BY created_at, rowid",
      { threadId },
      toAttachment,
    );
  }

  /** Lists all files attached by one agent to its assistant replies, newest first. */
  listArtifactsForAgent(agentId: string, personId = DEFAULT_PERSON_ID): AgentArtifact[] {
    return this.all(
      `SELECT a.*, t.title AS thread_title
       FROM attachments a
       JOIN messages m ON m.id = a.message_id
       JOIN threads t ON t.id = a.thread_id
       WHERE t.person_id = $personId AND COALESCE(m.from_agent_id, t.agent_id) = $agentId AND t.report_draft = 0 AND m.role = 'assistant'
       ORDER BY a.created_at DESC, a.rowid DESC`,
      { personId, agentId },
      (row: AttachmentRow & { thread_title: string }) => ({
        ...publicAttachment(toAttachment(row)),
        threadTitle: row.thread_title,
      }),
    );
  }

  createScheduledTask(input: {
    personId?: string;
    agentId: string;
    name: string;
    prompt: string;
    script: string | null;
    schedule: TaskSchedule;
    enabled: boolean;
    harness: string | null;
    model: string | null;
    effort: string | null;
    fast: boolean;
    notifyFailures?: boolean;
    reporting?: ScheduledTaskReporting;
    nextRunAt: number | null;
  }): StoredScheduledTask {
    const now = Date.now();
    const personId = input.personId ?? DEFAULT_PERSON_ID;
    const task: StoredScheduledTask = {
      id: crypto.randomUUID(),
      personId,
      agentId: input.agentId,
      name: input.name,
      prompt: input.prompt,
      script: input.script,
      schedule: input.schedule,
      enabled: input.enabled,
      harness: input.harness,
      model: savedModel(input.harness, input.model),
      effort: input.effort,
      fast: input.fast,
      reporting: input.reporting ?? "always",
      notifyFailures: input.notifyFailures ?? true,
      lastSuccessAt: null,
      recentStatus: null,
      nextRunAt: input.nextRunAt,
      lastRunAt: null,
      lastRunThreadId: null,
      lastRunStatus: null,
      lastRunError: null,
      createdAt: now,
      updatedAt: now,
    };
    this.db
      .query(
        `INSERT INTO scheduled_tasks (
           id, person_id, agent_id, name, prompt, script, schedule, enabled, harness, model, effort, fast, reporting, notify_failures,
           next_run_at, last_run_at, last_run_thread_id, last_run_status, last_run_error, created_at, updated_at
         ) VALUES (
           $id, $personId, $agentId, $name, $prompt, $script, $schedule, $enabled, $harness, $model, $effort, $fast, $reporting, $notifyFailures,
           $nextRunAt, NULL, NULL, NULL, NULL, $createdAt, $updatedAt
         )`,
      )
      .run({ ...task, notifyFailures: task.notifyFailures ? 1 : 0, schedule: JSON.stringify(task.schedule), enabled: task.enabled ? 1 : 0, fast: task.fast ? 1 : 0 });
    return task;
  }

  scheduledRuns(taskId: string): ScheduledRun[] {
    return this.db.query<ScheduledRun, [string]>(`SELECT id, occurrence_at AS occurrenceAt, trigger,
      status, attempts, missed_count AS missedCount, thread_id AS threadId FROM scheduled_runs
      WHERE task_id = ? ORDER BY id DESC LIMIT 500`).all(taskId);
  }

  startScheduledRun(taskId: string, at: number, trigger: ScheduledRun["trigger"], missed = 0): number {
    const result = this.db.query(`INSERT INTO scheduled_runs
      (task_id, occurrence_at, trigger, status, attempts, missed_count) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(taskId, at, trigger, missed ? "missed" : "running", missed ? 0 : 1, missed);
    // A saved summary may still be pending while newer checks finish.
    this.db.query(`DELETE FROM scheduled_runs WHERE task_id = ? AND status NOT IN ('running','retrying')
      AND id < (SELECT id FROM scheduled_runs WHERE task_id = ? ORDER BY id DESC LIMIT 1 OFFSET 499)`)
      .run(taskId, taskId);
    return Number(result.lastInsertRowid);
  }

  resumeScheduledRun(batch: ScheduledBatch): number {
    const row = this.db.query<{ id: number }, [string]>("SELECT id FROM scheduled_runs WHERE batch_id = ?").get(batch.id);
    // Batches saved before the history migration have no run yet.
    if (row) return row.id;
    const id = this.startScheduledRun(batch.taskId, batch.occurrenceAt, "legacy");
    this.trackSummary(id, batch);
    return id;
  }

  trackSummary(id: number, batch: ScheduledBatch): void {
    this.db.query("UPDATE scheduled_runs SET batch_id = ?, attempts = ?, status = 'running' WHERE id = ?")
      .run(batch.id, batch.attempts, id);
  }

  /** A task's health survives retries, pruning and host restarts. */
  finishScheduledRun(
    taskId: string,
    id: number,
    status: ScheduledRun["status"],
    threadId: string | null = null,
    error: string | null = null,
  ): "failed" | "recovered" | null {
    const updated = this.db.query("UPDATE scheduled_runs SET status = ?, thread_id = ?, error = ? WHERE id = ? AND task_id = ?")
      .run(status, threadId, status === "failed" ? error : null, id, taskId);
    if (!updated.changes || status === "interrupted" || status === "retrying" || status === "missed" || status === "running") return null;
    const failed = status === "failed";
    if (!failed) {
      this.db.query("UPDATE scheduled_tasks SET last_success_at = ? WHERE id = ?").run(Date.now(), taskId);
    }
    const changed = this.db.query(`UPDATE scheduled_tasks SET failing = ? WHERE id = ? AND failing != ?
      RETURNING notify_failures`).get(Number(failed), taskId, Number(failed)) as { notify_failures: number } | null;
    return changed?.notify_failures ? (failed ? "failed" : "recovered") : null;
  }

  getScheduledTask(id: string): StoredScheduledTask | null {
    return this.one(`SELECT *, (SELECT status FROM scheduled_runs WHERE task_id = scheduled_tasks.id ORDER BY id DESC LIMIT 1)
      AS recent_status FROM scheduled_tasks WHERE id = $id`, { id }, toScheduledTask);
  }

  listScheduledTasks(agentId?: string, personId = DEFAULT_PERSON_ID): StoredScheduledTask[] {
    return this.all(
      `SELECT *, (SELECT status FROM scheduled_runs WHERE task_id = scheduled_tasks.id ORDER BY id DESC LIMIT 1)
         AS recent_status FROM scheduled_tasks WHERE person_id = $personId AND ($agentId IS NULL OR agent_id = $agentId)
       ORDER BY created_at, rowid`,
      { personId, agentId: agentId || null },
      toScheduledTask,
    );
  }

  listAllScheduledTasks(): StoredScheduledTask[] {
    return this.all("SELECT * FROM scheduled_tasks ORDER BY created_at, rowid", {}, toScheduledTask);
  }

  listDueScheduledTasks(now: number): StoredScheduledTask[] {
    return this.all(
      `SELECT * FROM scheduled_tasks
       WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= $now
       ORDER BY next_run_at`,
      { now },
      toScheduledTask,
    );
  }

  /**
   * Advances a task's schedule past one occurrence, but only while the task is still enabled
   * and still due at that time. Returns the task as it is now, or null when an edit, a pause,
   * a deletion, or another tick changed it first.
   */
  claimScheduledOccurrence(
    id: string,
    occurrenceAt: number,
    next: { enabled: boolean; nextRunAt: number | null },
  ): StoredScheduledTask | null {
    const claimed = this.db
      .query(
        `UPDATE scheduled_tasks SET enabled = $enabled, next_run_at = $nextRunAt, updated_at = $now
         WHERE id = $id AND enabled = 1 AND next_run_at = $occurrenceAt`,
      )
      .run({ id, occurrenceAt, enabled: next.enabled ? 1 : 0, nextRunAt: next.nextRunAt, now: Date.now() });
    return claimed.changes === 1 ? this.getScheduledTask(id) : null;
  }

  updateScheduledTask(
    id: string,
    patch: {
      name?: string;
      prompt?: string;
      script?: string | null;
      schedule?: TaskSchedule;
      enabled?: boolean;
      harness?: string | null;
      model?: string | null;
      effort?: string | null;
      fast?: boolean;
      notifyFailures?: boolean;
      reporting?: ScheduledTaskReporting;
      nextRunAt?: number | null;
      lastRunAt?: number | null;
      lastRunThreadId?: string | null;
      lastRunStatus?: ScheduledTaskRunStatus | null;
      lastRunError?: string | null;
    },
  ): StoredScheduledTask | null {
    const current = this.getScheduledTask(id);
    if (!current) return null;
    const next: StoredScheduledTask = {
      ...current,
      name: patch.name ?? current.name,
      prompt: patch.prompt ?? current.prompt,
      script: patch.script === undefined ? current.script : patch.script,
      schedule: patch.schedule ?? current.schedule,
      enabled: patch.enabled ?? current.enabled,
      harness: patch.harness === undefined ? current.harness : patch.harness,
      model: savedModel(patch.harness === undefined ? current.harness : patch.harness, patch.model === undefined ? current.model : patch.model),
      effort: patch.effort === undefined ? current.effort : patch.effort,
      fast: patch.fast ?? current.fast,
      reporting: patch.reporting ?? current.reporting,
      notifyFailures: patch.notifyFailures ?? current.notifyFailures,
      nextRunAt: patch.nextRunAt === undefined ? current.nextRunAt : patch.nextRunAt,
      lastRunAt: patch.lastRunAt === undefined ? current.lastRunAt : patch.lastRunAt,
      lastRunThreadId: patch.lastRunThreadId === undefined ? current.lastRunThreadId : patch.lastRunThreadId,
      lastRunStatus: patch.lastRunStatus === undefined ? current.lastRunStatus : patch.lastRunStatus,
      lastRunError: patch.lastRunError === undefined ? current.lastRunError : patch.lastRunError,
      updatedAt: Date.now(),
    };
    this.db
      .query(
        `UPDATE scheduled_tasks SET
           name = $name, prompt = $prompt, script = $script, schedule = $schedule, enabled = $enabled,
           harness = $harness, model = $model, effort = $effort, fast = $fast, reporting = $reporting, notify_failures = $notifyFailures,
           next_run_at = $nextRunAt, last_run_at = $lastRunAt, last_run_thread_id = $lastRunThreadId,
           last_run_status = $lastRunStatus, last_run_error = $lastRunError, updated_at = $updatedAt
         WHERE id = $id`,
      )
      .run({ ...next, id, notifyFailures: next.notifyFailures ? 1 : 0, schedule: JSON.stringify(next.schedule), enabled: next.enabled ? 1 : 0, fast: next.fast ? 1 : 0 });
    return next;
  }

  deleteScheduledTask(id: string): boolean {
    return this.db.query("DELETE FROM scheduled_tasks WHERE id = $id").run({ id }).changes > 0;
  }

  createScheduledBatch(input: { taskId: string; occurrenceAt: number; message: string; now: number }): ScheduledBatch {
    const batch: ScheduledBatch = {
      id: crypto.randomUUID(),
      taskId: input.taskId,
      occurrenceAt: input.occurrenceAt,
      message: input.message,
      status: "pending",
      attempts: 0,
      nextAttemptAt: input.now,
      threadId: null,
      lastError: null,
      createdAt: input.now,
      updatedAt: input.now,
    };
    this.db
      .query(
        `INSERT INTO scheduled_batches (
           id, task_id, occurrence_at, message, status, attempts, next_attempt_at, thread_id, last_error,
           created_at, updated_at
         ) VALUES (
           $id, $taskId, $occurrenceAt, $message, $status, 0, $nextAttemptAt, NULL, NULL, $createdAt, $updatedAt
         )`,
      )
      .run({ ...batch });
    return batch;
  }

  getScheduledBatch(id: string): ScheduledBatch | null {
    return this.one("SELECT * FROM scheduled_batches WHERE id = $id", { id }, toScheduledBatch);
  }

  listScheduledBatches(taskId: string): ScheduledBatch[] {
    return this.all(
      "SELECT * FROM scheduled_batches WHERE task_id = $taskId ORDER BY occurrence_at",
      { taskId },
      toScheduledBatch,
    );
  }

  /** Pending batches whose next attempt is due, oldest first. */
  listDueScheduledBatches(now: number): ScheduledBatch[] {
    return this.all(
      `SELECT * FROM scheduled_batches
       WHERE status = 'pending' AND next_attempt_at <= $now
       ORDER BY next_attempt_at, occurrence_at`,
      { now },
      toScheduledBatch,
    );
  }

  /**
   * Claims a due batch for one attempt by moving its next attempt to `nextAttemptAt`. The
   * update matches only the state that the claimer read, so of two claimers that read the same
   * batch, only one gets it back. The other gets null.
   */
  claimScheduledBatch(seen: ScheduledBatch, nextAttemptAt: number, now = Date.now()): ScheduledBatch | null {
    return this.one(
      `UPDATE scheduled_batches SET next_attempt_at = $nextAttemptAt, updated_at = $now
       WHERE id = $id AND status = 'pending' AND attempts = $attempts AND next_attempt_at = $seenAt
       RETURNING *`,
      { id: seen.id, attempts: seen.attempts, seenAt: seen.nextAttemptAt, nextAttemptAt, now },
      toScheduledBatch,
    );
  }

  updateScheduledBatch(
    id: string,
    patch: Partial<Pick<ScheduledBatch, "status" | "attempts" | "nextAttemptAt" | "threadId" | "lastError">>,
    now = Date.now(),
  ): ScheduledBatch | null {
    const current = this.getScheduledBatch(id);
    if (!current) return null;
    const next: ScheduledBatch = { ...current, ...patch, updatedAt: now };
    this.db
      .query(
        `UPDATE scheduled_batches SET
           status = $status, attempts = $attempts, next_attempt_at = $nextAttemptAt, thread_id = $threadId,
           last_error = $lastError, updated_at = $updatedAt
         WHERE id = $id`,
      )
      .run({ ...next, id });
    return next;
  }

  deleteScheduledTasksForAgent(agentId: string, personId = DEFAULT_PERSON_ID): number {
    return this.db
      .query("DELETE FROM scheduled_tasks WHERE person_id = $personId AND agent_id = $agentId")
      .run({ personId, agentId }).changes;
  }

  createMemory(input: {
    personId?: string;
    agentId: string;
    block: MemoryBlock;
    text: string;
    status: MemoryStatus;
    proposedAction?: MemoryProposalAction | null;
    targetId?: string | null;
    source: MemorySource;
  }): StoredMemoryEntry {
    const now = Date.now();
    const id = crypto.randomUUID();
    const personId = input.personId ?? DEFAULT_PERSON_ID;
    const threadId = input.source.kind === "thread" || input.source.kind === "schedule" ? input.source.threadId : null;
    const messageId =
      input.source.kind === "thread" || input.source.kind === "schedule"
        ? (input.source.messageId ?? null)
        : null;
    this.db
      .query(
        `INSERT INTO memories (
           id, person_id, agent_id, block, text, status, proposed_action, target_id, source, thread_id, message_id, created_at, updated_at
         ) VALUES (
           $id, $personId, $agentId, $block, $text, $status, $proposedAction, $targetId, $source, $threadId, $messageId, $createdAt, $updatedAt
         )`,
      )
      .run({
        ...input,
        id,
        personId,
        proposedAction: input.proposedAction ?? null,
        targetId: input.targetId ?? null,
        source: JSON.stringify(input.source),
        threadId,
        messageId,
        createdAt: now,
        updatedAt: now,
      });
    return {
      id,
      personId,
      agentId: input.agentId,
      block: input.block,
      text: input.text,
      status: input.status,
      ...(input.proposedAction ? { proposedAction: input.proposedAction } : {}),
      ...(input.targetId ? { targetId: input.targetId } : {}),
      source: input.source,
      createdAt: now,
      updatedAt: now,
    };
  }

  getMemory(id: string): StoredMemoryEntry | null {
    return this.one("SELECT * FROM memories WHERE id = $id", { id }, toMemory);
  }

  /**
   * The memory that one agent sees: the person's About you entries, which all of their agents
   * share, and the agent's own Skish notes.
   */
  listMemories(agentId: string, status?: MemoryStatus, personId = DEFAULT_PERSON_ID): StoredMemoryEntry[] {
    return this.all(
      `SELECT * FROM memories WHERE person_id = $personId AND (agent_id = $agentId OR block = 'profile')
         AND ($status IS NULL OR status = $status)
       ORDER BY created_at, rowid`,
      { personId, agentId, status: status || null },
      toMemory,
    );
  }

  /** The person's About you entries, which all of their agents share, active and proposed. */
  listProfileMemories(personId = DEFAULT_PERSON_ID): StoredMemoryEntry[] {
    return this.all(
      "SELECT * FROM memories WHERE person_id = $personId AND block = 'profile' ORDER BY created_at, rowid",
      { personId },
      toMemory,
    );
  }

  listThreadProposals(threadId: string): StoredMemoryEntry[] {
    return this.all(
      "SELECT * FROM memories WHERE thread_id = $threadId AND status = 'proposed' ORDER BY created_at, rowid",
      { threadId },
      toMemory,
    );
  }

  updateMemory(
    id: string,
    patch: {
      block?: MemoryBlock;
      text?: string;
      status?: MemoryStatus;
      proposedAction?: MemoryProposalAction | null;
      targetId?: string | null;
    },
  ): StoredMemoryEntry | null {
    const current = this.getMemory(id);
    if (!current) return null;
    const nextBlock = patch.block ?? current.block;
    const nextText = patch.text ?? current.text;
    const nextStatus = patch.status ?? current.status;
    const nextAction =
      patch.proposedAction === undefined ? (current.proposedAction ?? null) : patch.proposedAction;
    const nextTargetId = patch.targetId === undefined ? (current.targetId ?? null) : patch.targetId;
    const updatedAt = Date.now();
    this.db
      .query(
        `UPDATE memories SET block = $block, text = $text, status = $status,
           proposed_action = $proposedAction, target_id = $targetId, updated_at = $updatedAt
         WHERE id = $id`,
      )
      .run({
        id,
        block: nextBlock,
        text: nextText,
        status: nextStatus,
        proposedAction: nextAction,
        targetId: nextTargetId,
        updatedAt,
      });
    return {
      ...current,
      block: nextBlock,
      text: nextText,
      status: nextStatus,
      ...(nextAction ? { proposedAction: nextAction } : { proposedAction: undefined }),
      ...(nextTargetId ? { targetId: nextTargetId } : { targetId: undefined }),
      updatedAt,
    };
  }

  deleteMemory(id: string): boolean {
    return this.db.query("DELETE FROM memories WHERE id = $id").run({ id }).changes > 0;
  }

  /**
   * Deletes an agent's Skish notes and the proposals that it made. The About you entries that it
   * saved stay, because they belong to the person.
   */
  deleteMemoriesForAgent(agentId: string, personId = DEFAULT_PERSON_ID): number {
    return this.db
      .query(
        `DELETE FROM memories WHERE person_id = $personId AND agent_id = $agentId
           AND NOT (block = 'profile' AND status = 'active')`,
      )
      .run({ personId, agentId }).changes;
  }

  /** The limit of the person's About you block, which all of their agents share. */
  profileLimit(personId = DEFAULT_PERSON_ID): number {
    const row = this.db
      .query<{ profile_limit: number }, [string]>("SELECT profile_limit FROM memory_settings WHERE person_id = ?")
      .get(personId);
    return row?.profile_limit ?? DEFAULT_PROFILE_LIMIT;
  }

  setProfileLimit(personId: string, limit: number): void {
    this.db
      .query(
        `INSERT INTO memory_settings (person_id, profile_limit, updated_at) VALUES ($personId, $limit, $now)
         ON CONFLICT(person_id) DO UPDATE SET profile_limit = excluded.profile_limit, updated_at = excluded.updated_at`,
      )
      .run({ personId, limit, now: Date.now() });
  }

  /**
   * Joins each person's About you entries, which each agent kept apart before, into one block
   * that all of their agents share. An entry that another agent also saved, with the same words,
   * keeps only its newest copy, and proposals that pointed at an older copy point at the newest.
   * The block's limit becomes the largest of the default, the largest limit that one of the
   * person's agents had (`agentLimits`), and what the joined entries use, so that every saved
   * fact still fits. Returns the number of copies removed, by person.
   */
  shareProfiles(agentLimits: ReadonlyMap<string, number>): Map<string, number> {
    const removed = new Map<string, number>();
    this.db.transaction(() => {
      const people = this.db
        .query<{ person_id: string }, []>("SELECT DISTINCT person_id FROM memories WHERE block = 'profile' AND status = 'active'")
        .all()
        .map((row) => row.person_id);
      for (const personId of new Set([...people, ...agentLimits.keys()])) {
        const entries = this.db
          .query<{ id: string; text: string }, [string]>(
            `SELECT id, text FROM memories WHERE person_id = ? AND block = 'profile' AND status = 'active'
             ORDER BY updated_at DESC, rowid DESC`,
          )
          .all(personId);
        const kept = new Map<string, string>();
        const texts: string[] = [];
        let count = 0;
        for (const entry of entries) {
          const key = sameWordsKey(entry.text);
          const keeper = kept.get(key);
          if (keeper) {
            this.db.query("UPDATE memories SET target_id = ? WHERE target_id = ?").run(keeper, entry.id);
            this.db.query("DELETE FROM memories WHERE id = ?").run(entry.id);
            count++;
          } else {
            kept.set(key, entry.id);
            texts.push(entry.text);
          }
        }
        if (count > 0) removed.set(personId, count);
        const used = texts.join("\n").length;
        const limit = Math.max(DEFAULT_PROFILE_LIMIT, agentLimits.get(personId) ?? 0, used);
        const current = this.db.query("SELECT 1 FROM memory_settings WHERE person_id = ?").get(personId);
        if (!current && limit !== DEFAULT_PROFILE_LIMIT) this.setProfileLimit(personId, limit);
      }
    })();
    return removed;
  }

  /** The names and reserved slugs that the person has set, by slug. */
  appSettings(personId: string, agentId: string): Map<string, AppDisposition> {
    const rows = this.db
      .query<{ slug: string; name: string | null }, [string, string]>(
        "SELECT slug, name FROM app_settings WHERE person_id = ? AND agent_id = ?",
      )
      .all(personId, agentId);
    return new Map(rows.map((row) => [row.slug, appDisposition(row.name)]));
  }

  appSetting(app: AppKey): AppDisposition | undefined {
    const row = this.db
      .query<{ name: string | null }, [string, string, string]>(
        "SELECT name FROM app_settings WHERE person_id = ? AND agent_id = ? AND slug = ?",
      )
      .get(app.personId, app.agentId, app.slug);
    return row ? appDisposition(row.name) : undefined;
  }

  setAppName(app: AppKey, name: string): void {
    this.writeAppSetting(app, name);
  }

  /** Returns no app for this slug again, even when its old workspace folder reappears. */
  deleteApp(app: AppKey): void {
    this.db.transaction(() => {
      this.writeAppSetting(app, null);
      this.db.query("DELETE FROM app_versions WHERE person_id = ? AND agent_id = ? AND slug = ?")
        .run(app.personId, app.agentId, app.slug);
      this.db.query("DELETE FROM app_records WHERE person_id = ? AND agent_id = ? AND slug = ?")
        .run(app.personId, app.agentId, app.slug);
    })();
  }

  deleteAppSettingsForAgent(agentId: string, personId: string): void {
    this.db.query("DELETE FROM app_settings WHERE person_id = $personId AND agent_id = $agentId").run({ personId, agentId });
  }

  private writeAppSetting(app: AppKey, name: string | null): void {
    this.db
      .query(`INSERT INTO app_settings (person_id, agent_id, slug, name) VALUES ($personId, $agentId, $slug, $name)
        ON CONFLICT (person_id, agent_id, slug) DO UPDATE SET name = excluded.name`)
      .run({ ...app, name });
  }

  /** The latest saved version of each of an agent's apps, by slug. */
  latestAppVersions(personId: string, agentId: string): Map<string, LatestAppVersion> {
    const rows = this.db
      .query(
        `SELECT slug, MAX(version) AS version, sha256, created_at FROM app_versions
         WHERE person_id = $personId AND agent_id = $agentId GROUP BY slug`,
      )
      .all({ personId, agentId }) as Array<{ slug: string; version: number; sha256: string; created_at: number }>;
    return new Map(rows.map((row) => [row.slug, { version: row.version, sha256: row.sha256, createdAt: row.created_at }]));
  }

  /** Saves the next version of an app and returns it. */
  addAppVersion(input: {
    personId: string;
    agentId: string;
    slug: string;
    sha256: string;
    html: string;
    author: AppVersion["author"];
    note: string;
  }): LatestAppVersion {
    const createdAt = Date.now();
    const row = this.db
      .query(
        `INSERT INTO app_versions (person_id, agent_id, slug, version, sha256, html, author, note, created_at)
         SELECT $personId, $agentId, $slug, COALESCE(MAX(version), 0) + 1, $sha256, $html, $author, $note, $createdAt
         FROM app_versions WHERE person_id = $personId AND agent_id = $agentId AND slug = $slug
         RETURNING version`,
      )
      .get({ ...input, createdAt }) as { version: number };
    this.pruneAppVersions(input.personId, input.agentId);
    return { version: row.version, sha256: input.sha256, createdAt };
  }

  /**
   * Deletes the oldest versions beyond the limits, because an agent can change its pages without
   * end. The latest version of each page counts first, so it is the last to go. `octet_length` reads
   * a size without reading the page. Ranking the rows in SQL would copy every page to sort them,
   * which took most of a second at the size limit.
   */
  private pruneAppVersions(personId: string, agentId: string): void {
    const rows = this.db
      .query<{ id: number; slug: string; size: number }, { personId: string; agentId: string }>(
        `SELECT rowid AS id, slug, octet_length(html) AS size FROM app_versions
         WHERE person_id = $personId AND agent_id = $agentId ORDER BY created_at DESC, version DESC`,
      )
      .all({ personId, agentId });
    const kept = new Map<string, number>();
    const latest: typeof rows = [];
    const older: typeof rows = [];
    const drop: number[] = [];
    for (const row of rows) {
      const count = (kept.get(row.slug) ?? 0) + 1;
      kept.set(row.slug, count);
      if (count > MAX_APP_VERSIONS) drop.push(row.id);
      else (count === 1 ? latest : older).push(row);
    }
    let bytes = 0;
    for (const row of [...latest, ...older]) {
      bytes += row.size;
      if (bytes > MAX_APP_VERSION_BYTES) drop.push(row.id);
    }
    for (const id of drop) this.db.query("DELETE FROM app_versions WHERE rowid = $id").run({ id });
  }

  /** An app's versions, newest first. */
  listAppVersions(personId: string, agentId: string, slug: string): AppVersion[] {
    return this.all(
      `SELECT version, author, note, created_at FROM app_versions
       WHERE person_id = $personId AND agent_id = $agentId AND slug = $slug ORDER BY version DESC`,
      { personId, agentId, slug },
      (row: { version: number; author: AppVersion["author"]; note: string; created_at: number }) => ({
        version: row.version,
        author: row.author,
        note: row.note,
        createdAt: row.created_at,
      }),
    );
  }

  getAppVersionHtml(personId: string, agentId: string, slug: string, version: number): string | null {
    const row = this.db
      .query(
        `SELECT html FROM app_versions
         WHERE person_id = $personId AND agent_id = $agentId AND slug = $slug AND version = $version`,
      )
      .get({ personId, agentId, slug, version }) as { html: string } | null;
    return row?.html ?? null;
  }

  deleteAppVersionsForAgent(agentId: string, personId = DEFAULT_PERSON_ID): number {
    return this.db
      .query("DELETE FROM app_versions WHERE person_id = $personId AND agent_id = $agentId")
      .run({ personId, agentId }).changes;
  }

  /** The collections of an app's records, by name, with how many records each one holds. */
  listAppRecordCollections(app: AppKey): AppRecordCollection[] {
    return this.db
      .query(
        `SELECT collection, COUNT(*) AS count FROM app_records
         WHERE person_id = $personId AND agent_id = $agentId AND slug = $slug
         GROUP BY collection ORDER BY collection`,
      )
      .all({ ...app }) as AppRecordCollection[];
  }

  /** The records of one collection, oldest first: all of them, or one page. */
  listAppRecords(app: AppKey, collection: string, { offset = 0, limit = -1 } = {}): AppRecord[] {
    return this.all(
      `SELECT id, data, created_at, updated_at FROM app_records
       WHERE person_id = $personId AND agent_id = $agentId AND slug = $slug AND collection = $collection
       ORDER BY created_at, rowid LIMIT $limit OFFSET $offset`,
      { ...app, collection, limit, offset },
      appRecord,
    );
  }

  countAppRecords(app: AppKey, collection: string): number {
    const row = this.db
      .query(
        `SELECT COUNT(*) AS count FROM app_records
         WHERE person_id = $personId AND agent_id = $agentId AND slug = $slug AND collection = $collection`,
      )
      .get({ ...app, collection }) as { count: number };
    return row.count;
  }

  /** How many records an app holds, and the bytes of their JSON. */
  appRecordUsage(app: AppKey): { count: number; bytes: number } {
    return this.db
      .query(
        `SELECT COUNT(*) AS count, COALESCE(SUM(octet_length(data)), 0) AS bytes FROM app_records
         WHERE person_id = $personId AND agent_id = $agentId AND slug = $slug`,
      )
      .get({ ...app }) as { count: number; bytes: number };
  }

  /** The bytes of one record's JSON, or null when there is no such record. */
  appRecordSize(app: AppKey, collection: string, id: string): number | null {
    const row = this.db
      .query(
        `SELECT octet_length(data) AS bytes FROM app_records
         WHERE person_id = $personId AND agent_id = $agentId AND slug = $slug AND collection = $collection AND id = $id`,
      )
      .get({ ...app, collection, id }) as { bytes: number } | null;
    return row?.bytes ?? null;
  }

  /** The slugs of an agent's apps that hold records, including apps whose folder is gone. */
  appRecordSlugs(personId: string, agentId: string): Set<string> {
    const rows = this.db
      .query("SELECT DISTINCT slug FROM app_records WHERE person_id = $personId AND agent_id = $agentId")
      .all({ personId, agentId }) as Array<{ slug: string }>;
    return new Set(rows.map((row) => row.slug));
  }

  /** Writes a whole record, keeping the time that it was made when it already exists. */
  putAppRecord(app: AppKey, collection: string, id: string, data: string): AppRecord {
    const now = Date.now();
    const row = this.db
      .query(
        `INSERT INTO app_records (person_id, agent_id, slug, collection, id, data, created_at, updated_at)
         VALUES ($personId, $agentId, $slug, $collection, $id, $data, $now, $now)
         ON CONFLICT (person_id, agent_id, slug, collection, id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at
         RETURNING id, data, created_at, updated_at`,
      )
      .get({ ...app, collection, id, data, now }) as AppRecordRow;
    return appRecord(row);
  }

  /** Deletes one record. Returns false when there was no such record. */
  deleteAppRecord(app: AppKey, collection: string, id: string): boolean {
    return (
      this.db
        .query(
          `DELETE FROM app_records
           WHERE person_id = $personId AND agent_id = $agentId AND slug = $slug AND collection = $collection AND id = $id`,
        )
        .run({ ...app, collection, id }).changes > 0
    );
  }

  deleteAppRecordsForAgent(agentId: string, personId = DEFAULT_PERSON_ID): number {
    return this.db
      .query("DELETE FROM app_records WHERE person_id = $personId AND agent_id = $agentId")
      .run({ personId, agentId }).changes;
  }

  getPreferences(personId = DEFAULT_PERSON_ID): UserPreferences {
    const row = this.db
      .query("SELECT data FROM preferences WHERE person_id = $personId")
      .get({ personId }) as { data: string } | null;
    if (!row) return { ...DEFAULT_PREFERENCES };
    try {
      return normalizePreferences(JSON.parse(row.data));
    } catch {
      return { ...DEFAULT_PREFERENCES };
    }
  }

  updatePreferences(
    patch: UpdatePreferencesRequest,
    personId = DEFAULT_PERSON_ID,
  ): UserPreferences {
    const current = this.getPreferences(personId);
    const next: UserPreferences = {
      theme: patch.theme ?? current.theme,
      palette: patch.palette ?? current.palette,
      avatarAccent: patch.avatarAccent ?? current.avatarAccent,
      accentCursor: patch.accentCursor ?? current.accentCursor,
      avatarGaze: patch.avatarGaze ?? current.avatarGaze,
      avatarSleep: patch.avatarSleep ?? current.avatarSleep,
      font: patch.font ?? current.font,
      sidebarThreads: patch.sidebarThreads ?? current.sidebarThreads,
      siteIcons: patch.siteIcons ?? current.siteIcons,
      contextStats: patch.contextStats ?? current.contextStats,
      localVoice: patch.localVoice ?? current.localVoice,
      voiceInterruption: patch.voiceInterruption ?? current.voiceInterruption,
      voiceProgress: patch.voiceProgress ?? current.voiceProgress,
      confetti: patch.confetti ?? current.confetti,
      confettiIntensity: patch.confettiIntensity ?? current.confettiIntensity,
      followUp: patch.followUp ?? current.followUp,
      newAgentModel: patch.newAgentModel !== undefined ? patch.newAgentModel : current.newAgentModel,
      skillPermission: patch.skillPermission ?? current.skillPermission,
      webPermission: patch.webPermission ?? current.webPermission,
      pinnedAgents: patch.pinnedAgents ?? current.pinnedAgents,
    };
    this.db
      .query(
        `INSERT INTO preferences (person_id, data, updated_at)
         VALUES ($personId, $data, $updatedAt)
         ON CONFLICT(person_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
      )
      .run({
        personId,
        data: JSON.stringify(next),
        updatedAt: Date.now(),
      });
    return next;
  }

  /**
   * The arguments of an MCP call whose outcome is unknown, so that the next approval of the same
   * tool in the same conversation, or in any run of the same task, warns that it may have run.
   * Saved, so a restart keeps the warning.
   * The key comes from `mcpOutcomeKey`. A private Skish's calls are saved in its vault.
   */
  mcpUnknownOutcome(key: string): { args: string } | null {
    const entry = this.mcpUnknownOutcomes().find(([saved]) => sameMcpCalls(saved, key));
    return entry ? { args: entry[1] } : null;
  }

  /** Remembers an MCP call whose outcome is unknown. Only the newest `max` are kept. */
  rememberMcpUnknownOutcome(key: string, args: string, max: number): void {
    const kept = this.mcpUnknownOutcomes().filter(([saved]) => !sameMcpCalls(saved, key));
    kept.push([key, args]);
    this.saveHostSetting(MCP_UNKNOWN_OUTCOMES, kept.slice(-max));
  }

  forgetMcpUnknownOutcome(key: string): void {
    const saved = this.mcpUnknownOutcomes();
    const kept = saved.filter(([entry]) => !sameMcpCalls(entry, key));
    if (kept.length !== saved.length) this.saveHostSetting(MCP_UNKNOWN_OUTCOMES, kept);
  }

  private mcpUnknownOutcomes(): Array<[string, string]> {
    const value = this.hostSetting(MCP_UNKNOWN_OUTCOMES);
    if (value === null) return [];
    try {
      const parsed: unknown = JSON.parse(value);
      return Array.isArray(parsed)
        ? parsed.filter((entry): entry is [string, string] =>
          Array.isArray(entry) && typeof entry[0] === "string" && typeof entry[1] === "string")
        : [];
    } catch {
      return [];
    }
  }

  /** Whether a one-time host step, such as a settings migration, already ran. */
  hostStepDone(key: string): boolean {
    return this.hostSetting(`step:${key}`) !== null;
  }

  markHostStepDone(key: string): void {
    this.saveHostSetting(`step:${key}`, true);
  }

  /** A host setting as the JSON that was saved, or null when it was never saved. */
  hostSetting(key: string): string | null {
    const row = this.db.query("SELECT value FROM host_settings WHERE key = $key").get({ key }) as { value: string } | null;
    return row?.value ?? null;
  }

  saveHostSetting(key: string, value: unknown): void {
    this.db.query(
      `INSERT INTO host_settings (key, value, updated_at) VALUES ($key, $value, $now)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).run({ key, value: JSON.stringify(value), now: Date.now() });
  }

  /** The saved settings over their defaults, or the defaults when none were saved or they do not parse. */
  private hostSettings<T>(key: string, defaults: T): T {
    const value = this.hostSetting(key);
    if (value === null) return { ...defaults };
    try {
      return { ...defaults, ...(JSON.parse(value) as Partial<T>) };
    } catch {
      return { ...defaults };
    }
  }

  computersEnabled(): boolean {
    return this.hostSetting("agent_computers") === "true";
  }

  saveComputersEnabled(enabled: boolean): void {
    this.saveHostSetting("agent_computers", enabled);
  }

  /** The owner's compaction settings, or the defaults when the owner never saved any. */
  getCompactionSettings(): CompactionSettings {
    return this.hostSettings("compaction", DEFAULT_COMPACTION_SETTINGS);
  }

  saveCompactionSettings(settings: CompactionSettings): void {
    this.saveHostSetting("compaction", settings);
  }

  /** The owner's title settings, or the defaults (no title model) when the owner never saved any. */
  getTitleSettings(): TitleSettings {
    return this.hostSettings("titles", DEFAULT_TITLE_SETTINGS);
  }

  saveTitleSettings(settings: TitleSettings): void {
    this.saveHostSetting("titles", settings);
  }

  /** The host owner's text for system prompt sections by ID. Sections without an entry use their default. */
  getSystemPromptOverrides(): Record<string, string> {
    return this.hostSettings<Record<string, string>>("system_prompt", {});
  }

  saveSystemPromptOverrides(overrides: Record<string, string>): void {
    this.saveHostSetting("system_prompt", overrides);
  }

  /** The update settings, or the defaults (the given channel, checks off, 5 backups) when the owner never saved any. */
  getUpdateSettings(defaultChannel: ReleaseChannel): UpdateSettings {
    const row = this.db.query("SELECT channel, auto_check FROM update_settings WHERE id = 1").get() as {
      channel: ReleaseChannel;
      auto_check: number;
    } | null;
    const keepBackups = this.updateBackupsToKeep();
    return row
      ? { channel: row.channel, autoCheck: row.auto_check === 1, keepBackups }
      : { channel: defaultChannel, autoCheck: false, keepBackups };
  }

  /** How many backups from before updates to keep. It lives in host_settings, so that it needs no new column. */
  private updateBackupsToKeep(): number {
    const value = this.hostSetting(UPDATE_BACKUPS_KEEP);
    const parsed = value === null ? null : Number(JSON.parse(value));
    return parsed !== null && Number.isInteger(parsed) && parsed >= 0 ? parsed : DEFAULT_KEEP_BACKUPS;
  }

  saveUpdateSettings(settings: UpdateSettings): void {
    if (settings.keepBackups !== this.updateBackupsToKeep()) this.saveHostSetting(UPDATE_BACKUPS_KEEP, settings.keepBackups);
    this.db
      .query(
        `INSERT INTO update_settings (id, channel, auto_check, updated_at) VALUES (1, $channel, $autoCheck, $now)
         ON CONFLICT(id) DO UPDATE SET channel = excluded.channel, auto_check = excluded.auto_check,
           updated_at = excluded.updated_at`,
      )
      .run({ channel: settings.channel, autoCheck: settings.autoCheck ? 1 : 0, now: Date.now() });
  }

  getLastAppliedUpdate(): { from: string; to: string; at: number } | null {
    return this.one(
      "SELECT applied_from, applied_to, applied_at FROM update_settings WHERE id = 1 AND applied_to IS NOT NULL",
      {},
      (row: { applied_from: string; applied_to: string; applied_at: number }) => ({ from: row.applied_from, to: row.applied_to, at: row.applied_at }),
    );
  }

  recordAppliedUpdate(settings: UpdateSettings, from: string, to: string, at = Date.now()): void {
    this.saveUpdateSettings(settings);
    this.db
      .query("UPDATE update_settings SET applied_from = $from, applied_to = $to, applied_at = $at WHERE id = 1")
      .run({ from, to, at });
  }

  /** The schema version of the database file, which a newer Skishes may have raised past SCHEMA_VERSION. */
  schemaVersionOnDisk(): number {
    return (this.db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
  }

  /** Writes a consistent copy of the database to `path`, without its temporary chats, while the host keeps running. */
  backupTo(path: string): void {
    this.db.query("VACUUM INTO $path").run({ path });
    const copy = new Database(path);
    try {
      dropTemporaryThreads(copy);
    } finally {
      copy.close();
    }
  }

  createPendingRequest(input: {
    id: string;
    personId?: string;
    kind: PendingRequest["kind"];
    threadId: string;
    messageId: string | null;
    agentId: string;
    toolName: string;
    title: string;
    payload: Record<string, unknown>;
    createdAt?: number;
  }): StoredPendingRequest {
    const createdAt = input.createdAt ?? Date.now();
    const personId = input.personId ?? DEFAULT_PERSON_ID;
    this.db
      .query(
        `INSERT INTO pending_requests (id, person_id, kind, thread_id, message_id, agent_id, tool_name, title, payload, status, resolution_note, created_at, resolved_at)
         VALUES ($id, $personId, $kind, $threadId, $messageId, $agentId, $toolName, $title, $payload, 'pending', NULL, $createdAt, NULL)`,
      )
      .run({ ...input, personId, payload: JSON.stringify(input.payload), createdAt });
    return this.getPendingRequest(input.id)!;
  }

  getPendingRequest(id: string): StoredPendingRequest | null {
    return this.one("SELECT * FROM pending_requests WHERE id = $id", { id }, toPendingRequest);
  }

  /**
   * The requests that belong with one page of a thread's messages: those that the page's
   * messages raised. The newest page also carries every pending request and every request
   * that no message in the thread raised, such as one from a scheduled script.
   */
  listPendingRequestsForPage(threadId: string, messageIds: readonly string[], newest: boolean): StoredPendingRequest[] {
    return this.all(
      `SELECT * FROM pending_requests
       WHERE thread_id = $threadId
         AND (message_id IN (SELECT value FROM json_each($ids))
           OR ($newest AND (status = 'pending' OR message_id IS NULL
             OR message_id NOT IN (SELECT id FROM messages WHERE thread_id = $threadId))))
       ORDER BY created_at ASC`,
      { threadId, ids: JSON.stringify(messageIds), newest: newest ? 1 : 0 },
      toPendingRequest,
    );
  }

  /** Every request of a thread, also the settled ones, or only those that still wait for an answer. */
  listPendingRequestsForThread(threadId: string, only?: "unanswered"): StoredPendingRequest[] {
    return this.all(
      `SELECT * FROM pending_requests WHERE thread_id = $threadId ${only ? "AND status = 'pending'" : ""} ORDER BY created_at ASC`,
      { threadId },
      toPendingRequest,
    );
  }

  resolvePendingRequest(
    id: string,
    patch: {
      status: Exclude<PendingRequestStatus, "pending">;
      resolutionNote?: string | null;
      payload?: Record<string, unknown>;
      resolvedAt?: number;
    },
  ): StoredPendingRequest | null {
    const existing = this.db
      .query("SELECT * FROM pending_requests WHERE id = $id")
      .get({ id }) as PendingRequestRow | null;
    if (!existing) return null;
    const resolvedAt = patch.resolvedAt ?? Date.now();
    const payload = patch.payload ? JSON.stringify(patch.payload) : existing.payload;
    this.db
      .query(
        `UPDATE pending_requests
         SET status = $status, resolution_note = $resolutionNote, payload = $payload, resolved_at = $resolvedAt
         WHERE id = $id`,
      )
      .run({
        id,
        status: patch.status,
        resolutionNote: patch.resolutionNote ?? null,
        payload,
        resolvedAt,
      });
    return this.getPendingRequest(id);
  }

  // The lock of each person's private space: its passcode and recovery key, which each wrap the space's key

  getPrivateSpace(personId: string): StoredPrivateSpace | null {
    return this.one("SELECT * FROM private_spaces WHERE person_id = $personId", { personId }, toPrivateSpace);
  }

  /** Saves a private space's lock, wrapped as it is now, and forgets its wrong tries. */
  savePrivateSpace(space: Omit<StoredPrivateSpace, "failedTries" | "retryAt">): void {
    this.db
      .query(
        `INSERT INTO private_spaces (person_id, strength, kdf, device, passcode_wrap, recovery_wrap, failed_tries, retry_at,
           passcode_changed_at, recovery_made_at)
         VALUES ($personId, $strength, $kdf, $device, $passcodeWrap, $recoveryWrap, 0, NULL, $passcodeChangedAt, $recoveryMadeAt)
         ON CONFLICT (person_id) DO UPDATE SET strength = $strength, kdf = $kdf, device = $device,
           passcode_wrap = $passcodeWrap, recovery_wrap = $recoveryWrap, failed_tries = 0, retry_at = NULL,
           passcode_changed_at = $passcodeChangedAt, recovery_made_at = $recoveryMadeAt`,
      )
      .run({
        personId: space.personId,
        strength: space.strength,
        kdf: JSON.stringify(space.kdf),
        device: space.device ? 1 : 0,
        passcodeWrap: space.passcodeWrap,
        recoveryWrap: space.recoveryWrap,
        passcodeChangedAt: space.passcodeChangedAt,
        recoveryMadeAt: space.recoveryMadeAt,
      });
  }

  /** Records a try at a private space's lock. A wrong one counts, and a right one clears the count. */
  recordPrivateSpaceTry(personId: string, right: boolean, retryAt: number | null): void {
    this.db
      .query(
        right
          ? "UPDATE private_spaces SET failed_tries = 0, retry_at = NULL WHERE person_id = $personId"
          : "UPDATE private_spaces SET failed_tries = failed_tries + 1, retry_at = $retryAt WHERE person_id = $personId",
      )
      .run(right ? { personId } : { personId, retryAt });
  }

  /** Deletes a private space's lock and its passkeys. */
  deletePrivateSpace(personId: string): void {
    this.db.transaction(() => {
      this.db.query("DELETE FROM private_spaces WHERE person_id = $personId").run({ personId });
      this.db.query("DELETE FROM private_space_passkeys WHERE person_id = $personId").run({ personId });
    })();
  }

  /** The passkeys that open a private space, oldest first. */
  listSpacePasskeys(personId: string): StoredSpacePasskey[] {
    return this.all(
      "SELECT * FROM private_space_passkeys WHERE person_id = $personId ORDER BY created_at, credential_id",
      { personId },
      (row: { person_id: string; credential_id: string; label: string; salt: string; wrap: string; created_at: number }) => ({
        personId: row.person_id,
        credentialId: row.credential_id,
        label: row.label,
        salt: row.salt,
        wrap: row.wrap,
        createdAt: row.created_at,
      }),
    );
  }

  saveSpacePasskey(passkey: StoredSpacePasskey): void {
    this.db
      .query(
        `INSERT INTO private_space_passkeys (person_id, credential_id, label, salt, wrap, created_at)
         VALUES ($personId, $credentialId, $label, $salt, $wrap, $createdAt)
         ON CONFLICT (person_id, credential_id) DO UPDATE SET label = $label, salt = $salt, wrap = $wrap`,
      )
      .run({ ...passkey });
  }

  deleteSpacePasskey(personId: string, credentialId: string): boolean {
    return this.db
      .query("DELETE FROM private_space_passkeys WHERE person_id = $personId AND credential_id = $credentialId")
      .run({ personId, credentialId }).changes > 0;
  }

  // People, sessions, and invites

  listPeople(): StoredPerson[] {
    return this.all(
      "SELECT * FROM people ORDER BY CASE WHEN role = 'owner' THEN 0 ELSE 1 END, created_at ASC",
      {},
      toPerson,
    );
  }

  countPeople(): number {
    const row = this.db.query("SELECT COUNT(*) AS count FROM people").get() as { count: number };
    return row.count;
  }

  getPerson(id: string): StoredPerson | null {
    return this.one("SELECT * FROM people WHERE id = $id", { id }, toPerson);
  }

  getPersonByUsername(username: string): StoredPerson | null {
    return this.one(
      "SELECT * FROM people WHERE username = $username COLLATE NOCASE",
      { username: username.trim() },
      toPerson,
    );
  }

  createPerson(input: {
    id: string;
    username: string;
    name: string;
    role: PersonRole;
    passwordHash?: string | null;
  }): StoredPerson {
    const now = Date.now();
    this.db
      .query(
        `INSERT INTO people (id, username, name, role, password_hash, created_at, updated_at)
         VALUES ($id, $username, $name, $role, $passwordHash, $createdAt, $updatedAt)`,
      )
      .run({ ...input, passwordHash: input.passwordHash ?? null, createdAt: now, updatedAt: now });
    return this.getPerson(input.id)!;
  }

  updatePerson(
    id: string,
    patch: {
      username?: string;
      name?: string;
      passwordHash?: string | null;
    },
  ): StoredPerson | null {
    const current = this.getPerson(id);
    if (!current) return null;
    const nextUsername = patch.username ?? current.username;
    const nextName = patch.name ?? current.name;
    const nextHash = patch.passwordHash === undefined ? current.passwordHash : patch.passwordHash;
    const updatedAt = Date.now();
    this.db
      .query(
        `UPDATE people SET username = $username, name = $name, password_hash = $passwordHash, updated_at = $updatedAt
         WHERE id = $id`,
      )
      .run({ id, username: nextUsername, name: nextName, passwordHash: nextHash, updatedAt });
    return this.getPerson(id);
  }

  deletePersonData(id: string): boolean {
    let deleted = false;
    this.db.transaction(() => {
      this.db.query("DELETE FROM scheduled_tasks WHERE person_id = $id").run({ id });
      this.db.query("DELETE FROM connections WHERE person_id = $id").run({ id });
      this.db.query("DELETE FROM memories WHERE person_id = $id").run({ id });
      this.db.query("DELETE FROM app_versions WHERE person_id = $id").run({ id });
      this.db.query("DELETE FROM app_records WHERE person_id = $id").run({ id });
      this.db.query("DELETE FROM app_settings WHERE person_id = $id").run({ id });
      this.db.query("DELETE FROM pending_requests WHERE person_id = $id").run({ id });
      this.db.query("DELETE FROM threads WHERE person_id = $id").run({ id });
      this.db.query("DELETE FROM preferences WHERE person_id = $id").run({ id });
      this.db.query("DELETE FROM memory_settings WHERE person_id = $id").run({ id });
      this.db.query("DELETE FROM push_subscriptions WHERE person_id = $id").run({ id });
      this.db.query("DELETE FROM push_preferences WHERE person_id = $id").run({ id });
      this.db.query("DELETE FROM auth_sessions WHERE person_id = $id").run({ id });
      this.db.query("DELETE FROM person_invites WHERE person_id = $id").run({ id });
      this.db.query("DELETE FROM private_spaces WHERE person_id = $id").run({ id });
      this.db.query("DELETE FROM private_space_passkeys WHERE person_id = $id").run({ id });
      deleted = this.db.query("DELETE FROM people WHERE id = $id").run({ id }).changes > 0;
    })();
    return deleted;
  }

  createConnection(input: { personId: string; agentId: string; platform: MessagingPlatform }): StoredConnection {
    const now = Date.now();
    const connection: StoredConnection = {
      id: crypto.randomUUID(),
      personId: input.personId,
      agentId: input.agentId,
      platform: input.platform,
      enabled: true,
      linkedUserId: null,
      deliverScheduled: false,
      createdAt: now,
      updatedAt: now,
    };
    this.db
      .query(
        `INSERT INTO connections (id, person_id, agent_id, platform, enabled, linked_user_id, deliver_scheduled, created_at, updated_at)
         VALUES ($id, $personId, $agentId, $platform, 1, NULL, 0, $now, $now)`,
      )
      .run({ ...connection, now });
    return connection;
  }

  getConnection(id: string): StoredConnection | null {
    return this.one("SELECT * FROM connections WHERE id = $id", { id }, toConnection);
  }

  /** Every connection, or one person's, or one agent's. */
  listConnections(filter: { personId?: string; agentId?: string } = {}): StoredConnection[] {
    return this.all(
      `SELECT * FROM connections
       WHERE ($personId IS NULL OR person_id = $personId) AND ($agentId IS NULL OR agent_id = $agentId)
       ORDER BY created_at`,
      { personId: filter.personId ?? null, agentId: filter.agentId ?? null },
      toConnection,
    );
  }

  updateConnection(
    id: string,
    patch: { enabled?: boolean; linkedUserId?: string | null; deliverScheduled?: boolean },
  ): StoredConnection | null {
    const current = this.getConnection(id);
    if (!current) return null;
    const next: StoredConnection = {
      ...current,
      enabled: patch.enabled ?? current.enabled,
      linkedUserId: patch.linkedUserId === undefined ? current.linkedUserId : patch.linkedUserId,
      deliverScheduled: patch.deliverScheduled ?? current.deliverScheduled,
      updatedAt: Date.now(),
    };
    this.db
      .query(
        `UPDATE connections SET enabled = $enabled, linked_user_id = $linkedUserId,
           deliver_scheduled = $deliverScheduled, updated_at = $updatedAt WHERE id = $id`,
      )
      .run({ ...next, id, enabled: next.enabled ? 1 : 0, deliverScheduled: next.deliverScheduled ? 1 : 0 });
    return next;
  }

  deleteConnection(id: string): boolean {
    return this.db.query("DELETE FROM connections WHERE id = $id").run({ id }).changes > 0;
  }

  /** The Skishes thread that a conversation key continues, if the thread still exists. */
  findConversation(connectionId: string, key: string): string | null {
    const row = this.db
      .query(
        `SELECT thread_id FROM connection_conversations
         WHERE connection_id = $connectionId AND conversation_key = $key`,
      )
      .get({ connectionId, key }) as { thread_id: string } | null;
    return row?.thread_id ?? null;
  }

  /** Points a conversation key at a thread, replacing what it pointed at before. */
  bindConversation(connectionId: string, key: string, threadId: string): void {
    this.db
      .query(
        `INSERT INTO connection_conversations (connection_id, conversation_key, thread_id, updated_at)
         VALUES ($connectionId, $key, $threadId, $now)
         ON CONFLICT (connection_id, conversation_key) DO UPDATE SET thread_id = $threadId, updated_at = $now`,
      )
      .run({ connectionId, key, threadId, now: Date.now() });
  }

  unbindConversation(connectionId: string, key: string): void {
    this.db
      .query("DELETE FROM connection_conversations WHERE connection_id = $connectionId AND conversation_key = $key")
      .run({ connectionId, key });
  }

  /**
   * Records an inbound event. Returns false when the connection already handled it, so that a
   * reconnect or a retry never handles it twice. Events older than a week are forgotten.
   */
  recordConnectionEvent(connectionId: string, eventId: string, now = Date.now()): boolean {
    this.db.query("DELETE FROM connection_events WHERE received_at < $cutoff").run({ cutoff: now - 7 * 86_400_000 });
    return (
      this.db
        .query(
          `INSERT OR IGNORE INTO connection_events (connection_id, event_id, received_at)
           VALUES ($connectionId, $eventId, $now)`,
        )
        .run({ connectionId, eventId, now }).changes > 0
    );
  }

  /**
   * The person's devices that get notifications. A device whose sign-in ended gets none until the
   * same person signs in on it again. A null session means that the host had no sign-in when the
   * device was added, or that an older Skishes added it.
   */
  listPushSubscriptions(personId = DEFAULT_PERSON_ID, now = Date.now()): StoredPushSubscription[] {
    return this.all(
      `SELECT id, person_id, endpoint, p256dh, auth, label, created_at, last_used_at
       FROM push_subscriptions
       WHERE person_id = $personId
         AND (session_id IS NULL OR session_id IN (SELECT id FROM auth_sessions WHERE person_id = $personId AND expires_at > $now))
       ORDER BY created_at DESC`,
      { personId, now },
      toPushSubscription,
    );
  }

  /** Ties a device that the person already added to their current sign-in. Returns whether that changed anything. */
  resumePushSubscription(personId: string, endpoint: string, sessionId: string | null): boolean {
    return this.db
      .query(`UPDATE push_subscriptions SET session_id = $sessionId
              WHERE person_id = $personId AND endpoint = $endpoint AND session_id IS NOT $sessionId`)
      .run({ personId, endpoint, sessionId }).changes > 0;
  }

  /** Stops notifications to the person's devices that no sign-in is known for, when all sign-ins end. */
  private pauseUntiedPushSubscriptions(personId: string): void {
    this.db.query("UPDATE push_subscriptions SET session_id = '' WHERE person_id = $personId AND session_id IS NULL").run({ personId });
  }

  upsertPushSubscription(input: {
    id: string;
    personId: string;
    endpoint: string;
    p256dh: string;
    auth: string;
    label: string | null;
    sessionId?: string | null;
    now?: number;
  }): StoredPushSubscription {
    const now = input.now ?? Date.now();
    this.db
      .query(
        `INSERT INTO push_subscriptions (id, person_id, endpoint, p256dh, auth, label, session_id, created_at, last_used_at)
         VALUES ($id, $personId, $endpoint, $p256dh, $auth, $label, $sessionId, $now, NULL)
         ON CONFLICT(endpoint) DO UPDATE SET
           person_id = excluded.person_id,
           session_id = excluded.session_id,
           p256dh = excluded.p256dh,
           auth = excluded.auth,
           label = COALESCE(excluded.label, push_subscriptions.label)`,
      )
      .run({ ...input, sessionId: input.sessionId ?? null, now });
    const row = this.db
      .query(
        `SELECT id, person_id, endpoint, p256dh, auth, label, created_at, last_used_at
         FROM push_subscriptions
         WHERE endpoint = $endpoint`,
      )
      .get({ endpoint: input.endpoint }) as PushSubscriptionRow;
    return toPushSubscription(row);
  }

  deletePushSubscription(personId: string, target: { id?: string; endpoint?: string }): boolean {
    if (target.id) {
      return (
        this.db
          .query("DELETE FROM push_subscriptions WHERE id = $id AND person_id = $personId")
          .run({ id: target.id, personId }).changes > 0
      );
    }
    if (target.endpoint) {
      return (
        this.db
          .query("DELETE FROM push_subscriptions WHERE endpoint = $endpoint AND person_id = $personId")
          .run({ endpoint: target.endpoint, personId }).changes > 0
      );
    }
    return false;
  }

  deletePushSubscriptionById(id: string): void {
    this.db.query("DELETE FROM push_subscriptions WHERE id = $id").run({ id });
  }

  touchPushSubscription(id: string, usedAt = Date.now()): void {
    this.db.query("UPDATE push_subscriptions SET last_used_at = $usedAt WHERE id = $id").run({ id, usedAt });
  }

  getPushPreferences(personId = DEFAULT_PERSON_ID): PushPreferences {
    const row = this.db
      .query("SELECT scheduled, approvals, replies FROM push_preferences WHERE person_id = $personId")
      .get({ personId }) as { scheduled: number; approvals: number; replies: number } | null;
    if (!row) return { ...DEFAULT_PUSH_PREFERENCES };
    return {
      scheduled: row.scheduled === 1,
      approvals: row.approvals === 1,
      replies: row.replies === 1,
    };
  }

  updatePushPreferences(patch: Partial<PushPreferences>, personId = DEFAULT_PERSON_ID): PushPreferences {
    const current = this.getPushPreferences(personId);
    const next: PushPreferences = {
      scheduled: patch.scheduled ?? current.scheduled,
      approvals: patch.approvals ?? current.approvals,
      replies: patch.replies ?? current.replies,
    };
    this.db
      .query(
        `INSERT INTO push_preferences (person_id, scheduled, approvals, replies, updated_at)
         VALUES ($personId, $scheduled, $approvals, $replies, $now)
         ON CONFLICT(person_id) DO UPDATE SET
           scheduled = excluded.scheduled,
           approvals = excluded.approvals,
           replies = excluded.replies,
           updated_at = excluded.updated_at`,
      )
      .run({
        personId,
        scheduled: next.scheduled ? 1 : 0,
        approvals: next.approvals ? 1 : 0,
        replies: next.replies ? 1 : 0,
        now: Date.now(),
      });
    return next;
  }

  createAuthSession(input: {
    id: string;
    personId: string;
    tokenHash: string;
    kind: "browser" | "cli";
    label?: string | null;
    expiresAt: number;
    now?: number;
  }): StoredAuthSession {
    const now = input.now ?? Date.now();
    const session: StoredAuthSession = {
      id: input.id,
      personId: input.personId,
      tokenHash: input.tokenHash,
      kind: input.kind,
      label: input.label ?? null,
      createdAt: now,
      lastUsedAt: now,
      expiresAt: input.expiresAt,
    };
    this.db
      .query(
        `INSERT INTO auth_sessions (id, person_id, token_hash, kind, label, created_at, last_used_at, expires_at)
         VALUES ($id, $personId, $tokenHash, $kind, $label, $createdAt, $lastUsedAt, $expiresAt)`,
      )
      .run({ ...session });
    return session;
  }

  getAuthSessionByTokenHash(tokenHash: string): StoredAuthSession | null {
    return this.one("SELECT * FROM auth_sessions WHERE token_hash = $tokenHash", { tokenHash }, toAuthSession);
  }

  authSessionExpiry(id: string): number | null {
    const row = this.db.query<{ expires_at: number }, [string]>(
      "SELECT expires_at FROM auth_sessions WHERE id = ?",
    ).get(id);
    return row?.expires_at ?? null;
  }

  touchAuthSession(id: string, now = Date.now(), expiresAt?: number): void {
    this.db
      .query("UPDATE auth_sessions SET last_used_at = $now, expires_at = COALESCE($expiresAt, expires_at) WHERE id = $id")
      .run({ id, now, expiresAt: expiresAt ?? null });
  }

  deleteAuthSession(id: string): boolean {
    return this.db.query("DELETE FROM auth_sessions WHERE id = $id").run({ id }).changes > 0;
  }

  deleteAuthSessionsForPerson(personId: string): number {
    this.pauseUntiedPushSubscriptions(personId);
    return this.db.query("DELETE FROM auth_sessions WHERE person_id = $personId").run({ personId }).changes;
  }

  pruneExpiredAuthSessions(now = Date.now()): number {
    return this.db.query("DELETE FROM auth_sessions WHERE expires_at <= $now").run({ now }).changes;
  }

  createPersonInvite(input: {
    id: string;
    personId: string;
    tokenHash: string;
    kind: "invite" | "reset";
    expiresAt: number;
    now?: number;
  }): StoredPersonInvite {
    const invite: StoredPersonInvite = {
      id: input.id,
      personId: input.personId,
      tokenHash: input.tokenHash,
      kind: input.kind,
      createdAt: input.now ?? Date.now(),
      expiresAt: input.expiresAt,
      usedAt: null,
    };
    this.db.transaction(() => {
      // Only one active invite/reset link per person at a time.
      this.db
        .query("DELETE FROM person_invites WHERE person_id = $personId AND used_at IS NULL")
        .run({ personId: input.personId });
      this.db
        .query(
          `INSERT INTO person_invites (id, person_id, token_hash, kind, created_at, expires_at, used_at)
           VALUES ($id, $personId, $tokenHash, $kind, $createdAt, $expiresAt, NULL)`,
        )
        .run({ ...invite });
    })();
    return invite;
  }

  getPersonInviteByTokenHash(tokenHash: string): StoredPersonInvite | null {
    return this.one("SELECT * FROM person_invites WHERE token_hash = $tokenHash", { tokenHash }, toPersonInvite);
  }

  getActiveInviteForPerson(personId: string, now = Date.now()): StoredPersonInvite | null {
    return this.one(
      `SELECT * FROM person_invites
       WHERE person_id = $personId AND used_at IS NULL AND expires_at > $now
       ORDER BY created_at DESC LIMIT 1`,
      { personId, now },
      toPersonInvite,
    );
  }

  /**
   * Uses an invite or reset link and sets the person's password in one transaction. Returns null,
   * and changes nothing, when the link was already used, replaced, or has expired.
   */
  acceptPersonInvite(input: {
    invite: StoredPersonInvite;
    passwordHash: string;
    name?: string;
    now: number;
  }): StoredPerson | null {
    const { invite, now } = input;
    return this.db.transaction(() => {
      const used = this.db
        .query("UPDATE person_invites SET used_at = $now WHERE id = $id AND used_at IS NULL AND expires_at > $now")
        .run({ id: invite.id, now }).changes;
      if (used === 0) return null;
      const person = this.updatePerson(invite.personId, {
        ...(input.name ? { name: input.name } : {}),
        passwordHash: input.passwordHash,
      });
      if (invite.kind === "reset") this.deleteAuthSessionsForPerson(invite.personId);
      return person;
    })();
  }

  /**
   * Replaces a person's password. It also signs the person out everywhere, apart from the session
   * `keepSessionId` that made the change, and cancels any unused invite or reset link, so an older
   * link cannot undo the change.
   */
  replacePersonPassword(personId: string, passwordHash: string, keepSessionId: string | null = null): StoredPerson | null {
    return this.db.transaction(() => {
      const person = this.updatePerson(personId, { passwordHash });
      if (!person) return null;
      this.db.query("DELETE FROM auth_sessions WHERE person_id = $personId AND id IS NOT $keepSessionId").run({ personId, keepSessionId });
      this.pauseUntiedPushSubscriptions(personId);
      this.db.query("DELETE FROM person_invites WHERE person_id = $personId AND used_at IS NULL").run({ personId });
      return person;
    })();
  }
}

function normalizePreferences(value: unknown): UserPreferences {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { ...DEFAULT_PREFERENCES };
  }
  const data = value as Record<string, unknown>;
  return {
    theme: isThemePreference(data.theme) ? data.theme : DEFAULT_PREFERENCES.theme,
    palette: isPalette(data.palette) ? data.palette : DEFAULT_PREFERENCES.palette,
    avatarAccent: typeof data.avatarAccent === "boolean" ? data.avatarAccent : DEFAULT_PREFERENCES.avatarAccent,
    accentCursor: typeof data.accentCursor === "boolean" ? data.accentCursor : DEFAULT_PREFERENCES.accentCursor,
    avatarGaze: readAvatarGaze(data.avatarGaze),
    avatarSleep: typeof data.avatarSleep === "boolean" ? data.avatarSleep : DEFAULT_PREFERENCES.avatarSleep,
    font: readFontPreference(data.font, data.heroFont),
    sidebarThreads: typeof data.sidebarThreads === "boolean" ? data.sidebarThreads : DEFAULT_PREFERENCES.sidebarThreads,
    siteIcons: typeof data.siteIcons === "boolean" ? data.siteIcons : DEFAULT_PREFERENCES.siteIcons,
    contextStats: typeof data.contextStats === "boolean" ? data.contextStats : DEFAULT_PREFERENCES.contextStats,
    localVoice: typeof data.localVoice === "boolean" ? data.localVoice : DEFAULT_PREFERENCES.localVoice,
    voiceInterruption: isVoiceInterruption(data.voiceInterruption) ? data.voiceInterruption : DEFAULT_PREFERENCES.voiceInterruption,
    voiceProgress: typeof data.voiceProgress === "boolean" ? data.voiceProgress : DEFAULT_PREFERENCES.voiceProgress,
    confetti: typeof data.confetti === "boolean" ? data.confetti : DEFAULT_PREFERENCES.confetti,
    confettiIntensity: isConfettiIntensity(data.confettiIntensity) ? data.confettiIntensity : DEFAULT_PREFERENCES.confettiIntensity,
    followUp: isFollowUpMode(data.followUp) ? data.followUp : DEFAULT_PREFERENCES.followUp,
    newAgentModel: readNewAgentModel(data.newAgentModel),
    skillPermission: readSkillPermission(data.skillPermission) ?? DEFAULT_PREFERENCES.skillPermission,
    webPermission: isWebPermission(data.webPermission) ? data.webPermission : DEFAULT_PREFERENCES.webPermission,
    pinnedAgents: readPinnedAgents(data.pinnedAgents),
  };
}

function toPerson(row: PersonRow): StoredPerson {
  return {
    id: row.id,
    username: row.username,
    name: row.name,
    role: row.role === "owner" ? "owner" : "member",
    passwordHash: row.password_hash,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toAuthSession(row: AuthSessionRow): StoredAuthSession {
  return {
    id: row.id,
    personId: row.person_id,
    tokenHash: row.token_hash,
    kind: row.kind === "cli" ? "cli" : "browser",
    label: row.label,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    expiresAt: row.expires_at,
  };
}

function toPersonInvite(row: PersonInviteRow): StoredPersonInvite {
  return {
    id: row.id,
    personId: row.person_id,
    tokenHash: row.token_hash,
    kind: row.kind === "reset" ? "reset" : "invite",
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    usedAt: row.used_at,
  };
}

function toThreadSource(source: string): ThreadSource {
  return source === "feed" || source === "schedule" || source === "agent" || source === "group" || source === "discord" || source === "slack"
    ? source
    : "chat";
}

interface PushSubscriptionRow {
  id: string;
  person_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  label: string | null;
  created_at: number;
  last_used_at: number | null;
}

function toPushSubscription(row: PushSubscriptionRow): StoredPushSubscription {
  return {
    id: row.id,
    personId: row.person_id,
    endpoint: row.endpoint,
    p256dh: row.p256dh,
    auth: row.auth,
    label: row.label,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
  };
}

interface ConnectionRow {
  id: string;
  person_id: string;
  agent_id: string;
  platform: MessagingPlatform;
  enabled: number;
  linked_user_id: string | null;
  deliver_scheduled: number;
  created_at: number;
  updated_at: number;
}

function toConnection(row: ConnectionRow): StoredConnection {
  return {
    id: row.id,
    personId: row.person_id,
    agentId: row.agent_id,
    platform: row.platform,
    enabled: row.enabled === 1,
    linkedUserId: row.linked_user_id,
    deliverScheduled: row.deliver_scheduled === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** The turns that a paused conversation owes, and the agents that the person sees waiting. */
function pauseFields(turns: OwedTurn[] | undefined): Pick<StoredThread, "pausedTurns" | "pausedAgentIds"> {
  return turns?.length ? { pausedTurns: turns, pausedAgentIds: turns.map((turn) => turn.agentId) } : {};
}

/** What a group works out, and the flag that the person sees. */
function workFields(work: GroupWork | undefined): Pick<StoredThread, "work" | "workingOut"> {
  return work ? { work, workingOut: true } : {};
}

function toThread(row: ThreadRow): StoredThread {
  const pendingProposals = row.pending_proposals ?? 0;
  const pendingRequests = row.pending_requests ?? 0;
  const unread = row.unread ?? 0;
  const unseenProposals = row.unseen_proposals ?? 0;
  const memberIds: string[] = row.peer_agent_id ? [row.peer_agent_id, row.agent_id] : JSON.parse(row.member_ids ?? "[]");
  return {
    lastMessage: row.last_role && row.last_text
      ? { role: row.last_role, text: row.last_text, ...(row.last_from_agent_id ? { fromAgentId: row.last_from_agent_id } : {}) }
      : null,
    id: row.id,
    personId: row.person_id ?? DEFAULT_PERSON_ID,
    title: row.title,
    titleEdited: row.title_edited === 1,
    agentId: row.agent_id,
    harness: row.harness,
    model: row.model,
    effort: row.effort,
    fast: row.fast === 1,
    source: toThreadSource(row.source),
    taskId: row.task_id,
    app: row.app ?? null,
    reportDraft: row.report_draft === 1,
    ...(row.temporary === 1 ? { temporary: true } : {}),
    ...(row.shared_channel === 1 ? { sharedChannel: true } : {}),
    settledAt: row.settled_at,
    ...(row.pinned_at != null ? { pinnedAt: row.pinned_at } : {}),
    ...(row.replied_at != null ? { repliedAt: row.replied_at } : {}),
    ...(row.active_at != null ? { activeAt: row.active_at } : {}),
    ...(row.read_at != null ? { readAt: row.read_at } : {}),
    ...(unread > 0 ? { unread } : {}),
    ...(pendingProposals > 0 ? { pendingProposals } : {}),
    ...(unseenProposals > 0 ? { unseenProposals } : {}),
    ...(pendingRequests > 0 ? { pendingRequests } : {}),
    ...(row.pending_question ? { pendingQuestion: true } : {}),
    ...(row.from_agent_id ? { fromAgentId: row.from_agent_id } : {}),
    ...(row.peer_agent_id ? { peerAgentId: row.peer_agent_id } : {}),
    ...(memberIds.length ? { memberIds } : {}),
    ...pauseFields(row.paused_turns ? (JSON.parse(row.paused_turns) as OwedTurn[]) : undefined),
    ...workFields(row.work ? (JSON.parse(row.work) as GroupWork) : undefined),
    ...(row.answering_agent_id ? { answeringAgentId: row.answering_agent_id } : {}),
    sessionId: row.session_id,
    memorySnapshot: row.memory_snapshot ?? null,
    status: row.status,
    runningSince: row.running_since,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toPendingRequest(row: PendingRequestRow): StoredPendingRequest {
  let payload: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(row.payload);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      payload = parsed as Record<string, unknown>;
    }
  } catch {
    // Fallback to empty payload if malformed.
  }
  const base = {
    id: row.id,
    personId: row.person_id ?? DEFAULT_PERSON_ID,
    threadId: row.thread_id,
    messageId: row.message_id,
    agentId: row.agent_id,
    toolName: row.tool_name,
    title: row.title,
    status: row.status,
    ...(row.resolution_note !== null ? { resolutionNote: row.resolution_note } : {}),
    createdAt: row.created_at,
    resolvedAt: row.resolved_at,
  };
  if (row.kind === "question") {
    return {
      ...base,
      kind: "question",
      questions: Array.isArray(payload.questions) ? (payload.questions as QuestionItem[]) : [],
      ...(typeof payload.answers === "object" && payload.answers !== null && !Array.isArray(payload.answers) ? { answers: payload.answers as Record<string, QuestionAnswer> } : {}),
    };
  }
  if (row.kind === "secret") {
    return {
      ...base,
      kind: "secret",
      reason: typeof payload.reason === "string" ? payload.reason : "",
      ...(typeof payload.url === "string" && payload.url ? { url: payload.url } : {}),
      fields: Array.isArray(payload.fields) ? (payload.fields as SecretRequestField[]) : [],
      ...(Array.isArray(payload.savedKeys) ? { savedKeys: payload.savedKeys as string[] } : {}),
    };
  }
  return {
    ...base,
    kind: "approval",
    summary: typeof payload.summary === "string" ? payload.summary : "",
    details: Array.isArray(payload.details) ? (payload.details as ApprovalDetailRow[]) : [],
    ...(isLink(payload.link) ? { link: payload.link } : {}),
    ...(typeof payload.expiresAt === "number" ? { expiresAt: payload.expiresAt } : {}),
    ...(Array.isArray(payload.files) ? { files: payload.files as ApprovalFile[] } : {}),
    ...(typeof payload.scan === "object" && payload.scan !== null ? { scan: payload.scan as SkillScan } : {}),
    ...(Array.isArray(payload.always) ? { always: payload.always as ApprovalAlwaysOption[] } : {}),
  };
}

function isLink(value: unknown): value is { url: string; label: string } {
  return typeof value === "object" && value !== null && typeof (value as { url?: unknown }).url === "string"
    && typeof (value as { label?: unknown }).label === "string";
}

function toMemory(row: MemoryRow): StoredMemoryEntry {
  let source: MemorySource = { kind: "person" };
  try {
    const parsed = JSON.parse(row.source) as MemorySource;
    if (parsed && typeof parsed === "object" && "kind" in parsed) source = parsed;
  } catch {
    // Fallback to person source if malformed.
  }
  return {
    id: row.id,
    personId: row.person_id ?? DEFAULT_PERSON_ID,
    agentId: row.agent_id,
    block: row.block === "profile" ? "profile" : "notes",
    text: row.text,
    status: row.status === "proposed" ? "proposed" : "active",
    ...(row.proposed_action ? { proposedAction: row.proposed_action } : {}),
    ...(row.target_id ? { targetId: row.target_id } : {}),
    source,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toMessage(row: MessageRow, attachments: Attachment[]): Message {
  const message: Message = {
    id: row.id,
    threadId: row.thread_id,
    role: row.role,
    text: row.text,
    activities: JSON.parse(row.activities) as Activity[],
    attachments,
    status: row.status,
    createdAt: row.created_at,
  };
  if (row.harness !== null) {
    message.harness = row.harness;
    message.model = row.model;
  }
  const meta = parseMessageMeta(row.meta);
  if (meta) message.stats = publicMessageStats(meta);
  if (row.error !== null) message.error = row.error;
  if (row.completed_at !== null) message.completedAt = row.completed_at;
  const card = parseMessageCard(row.card);
  if (card) message.card = card;
  if (row.voice_call_id) message.voiceCallId = row.voice_call_id;
  if (row.from_agent_id) message.fromAgentId = row.from_agent_id;
  if (row.work) message.work = JSON.parse(row.work) as GroupWorkMark;
  if (row.group_suggestion) message.groupSuggestion = JSON.parse(row.group_suggestion) as GroupSuggestion;
  if (row.check_in) message.checkIn = JSON.parse(row.check_in) as CheckIn;
  const reactions = parseReactions(row.reactions);
  if (reactions.length) message.reactions = reactions.map(({ at: _at, ...reaction }) => reaction);
  return message;
}

function parseReactions(raw: string | null): StoredReaction[] {
  return raw ? (JSON.parse(raw) as StoredReaction[]) : [];
}

function parseMessageCard(raw: string | null): MessageCard | null {
  if (!raw) return null;
  try {
    const card = JSON.parse(raw) as Partial<MessageCard> | null;
    if (card?.kind === "task-notice" && typeof card.taskId === "string" &&
        (card.outcome === "missed" || card.outcome === "failed" || card.outcome === "recovered")) {
      return { kind: card.kind, taskId: card.taskId, outcome: card.outcome };
    }
    if (card?.kind === "report" && typeof card.threadId === "string") {
      return {
        kind: "report",
        threadId: card.threadId,
        taskId: typeof card.taskId === "string" ? card.taskId : null,
        outcome: card.outcome === "failed" ? "failed" : "reported",
      };
    }
    if (card?.kind === "thread-started" && typeof card.threadId === "string") {
      return { kind: "thread-started", threadId: card.threadId, platform: card.platform === "slack" ? "slack" : "discord" };
    }
    if (
      card?.kind === "agent-message" &&
      typeof card.threadId === "string" &&
      typeof card.callerAgentId === "string" &&
      typeof card.callerAgentName === "string" &&
      typeof card.prompt === "string"
    ) {
      const status = card.status === "running" || card.status === "failed" ? card.status : "done";
      const parsed: Extract<MessageCard, { kind: "agent-message" }> = {
        kind: "agent-message",
        threadId: card.threadId,
        callerAgentId: card.callerAgentId,
        callerAgentName: card.callerAgentName,
        prompt: card.prompt,
        status,
        startedAt: typeof card.startedAt === "number" ? card.startedAt : 0,
      };
      if (card.callerAvatar) parsed.callerAvatar = card.callerAvatar;
      if (card.reply !== undefined) parsed.reply = typeof card.reply === "string" ? card.reply : null;
      if (card.quiet === true) parsed.quiet = true;
      if (typeof card.messageId === "string") parsed.messageId = card.messageId;
      if (card.deliver === "user") parsed.deliver = "user";
      if (typeof card.postedMessageId === "string") parsed.postedMessageId = card.postedMessageId;
      if (typeof card.error === "string") parsed.error = card.error;
      if (typeof card.completedAt === "number") parsed.completedAt = card.completedAt;
      return parsed;
    }
    if (card?.kind === "summary") return { kind: "summary" };
  } catch {
    // A malformed card reads as a plain message.
  }
  return null;
}

function parseMessageMeta(raw: string | null): StoredMessageMeta | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as StoredMessageMeta;
    }
  } catch {
    // Ignore malformed metadata rows.
  }
  return null;
}

function publicMessageStats(meta: StoredMessageMeta): MessageStats {
  const { providerMeta: _providerMeta, sessionId: _sessionId, ...stats } = meta;
  return stats;
}

function attachmentUrl(id: string): string {
  // Hosts before v=2 let browsers keep the bare URL for a year, so the app asks for a new one.
  return `/api/attachments/${encodeURIComponent(id)}?v=2`;
}

function toAttachment(row: AttachmentRow): StoredAttachment {
  return {
    id: row.id,
    threadId: row.thread_id,
    messageId: row.message_id,
    name: row.name,
    mimeType: row.mime_type,
    sizeBytes: row.size_bytes,
    url: attachmentUrl(row.id),
    storagePath: row.storage_path,
    createdAt: row.created_at,
  };
}

/** The public views of attachments, grouped by the message that each one belongs to. */
function attachmentsByMessage(attachments: StoredAttachment[]): Map<string, Attachment[]> {
  const byMessage = new Map<string, Attachment[]>();
  for (const attachment of attachments) {
    if (!attachment.messageId) continue;
    const list = byMessage.get(attachment.messageId) ?? [];
    list.push(publicAttachment(attachment));
    byMessage.set(attachment.messageId, list);
  }
  return byMessage;
}

function toScheduledTask(row: ScheduledTaskRow): StoredScheduledTask {
  return {
    id: row.id,
    personId: row.person_id ?? DEFAULT_PERSON_ID,
    agentId: row.agent_id,
    name: row.name,
    prompt: row.prompt,
    script: row.script ?? null,
    schedule: JSON.parse(row.schedule) as TaskSchedule,
    enabled: row.enabled === 1,
    harness: row.harness,
    model: row.model,
    effort: row.effort,
    fast: row.fast === 1,
    reporting: row.reporting,
    notifyFailures: row.notify_failures === 1,
    recentStatus: row.recent_status ?? null,
    lastSuccessAt: row.last_success_at,
    nextRunAt: row.next_run_at,
    lastRunAt: row.last_run_at,
    lastRunThreadId: row.last_run_thread_id,
    lastRunStatus: row.last_run_status,
    lastRunError: row.last_run_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toScheduledBatch(row: ScheduledBatchRow): ScheduledBatch {
  return {
    id: row.id,
    taskId: row.task_id,
    occurrenceAt: row.occurrence_at,
    message: row.message,
    status: row.status,
    attempts: row.attempts,
    nextAttemptAt: row.next_attempt_at,
    threadId: row.thread_id,
    lastError: row.last_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Deletes a thread's row, which cascades to its messages, attachments, sessions, and other rows.
 * A feed notice that only links to the thread, and a memory proposal from it, go with it.
 */
export function deleteThreadRows(db: Database, id: string): boolean {
  db.query("UPDATE scheduled_tasks SET last_run_thread_id = NULL WHERE last_run_thread_id = $id").run({ id });
  db.query("DELETE FROM memories WHERE thread_id = $id AND status = 'proposed'").run({ id });
  db.query(
    `DELETE FROM messages
     WHERE thread_id IN (SELECT id FROM threads WHERE source = 'feed')
       AND role = 'card' AND json_extract(card, '$.kind') IN ('agent-message', 'thread-started')
       AND json_extract(card, '$.threadId') = $id`,
  ).run({ id });
  return db.query("DELETE FROM threads WHERE id = $id").run({ id }).changes > 0;
}

/**
 * Removes every temporary chat from a copy of the database, such as a backup, and returns their
 * IDs, so that the caller can leave out their attachment files too. Freed pages are zeroed, and
 * the search index is rebuilt, so that no text of theirs stays in the file. A copy from before
 * temporary chats existed has none.
 */
export function dropTemporaryThreads(db: Database): string[] {
  if (!db.query("SELECT 1 FROM pragma_table_info('threads') WHERE name = 'temporary'").get()) return [];
  const ids = (db.query("SELECT id FROM threads WHERE temporary = 1").all() as Array<{ id: string }>).map((row) => row.id);
  if (!ids.length) return [];
  db.run("PRAGMA foreign_keys = ON");
  db.run("PRAGMA secure_delete = ON");
  db.transaction(() => {
    for (const id of ids) {
      // Skishes' own loop keeps each session's history by session, without a link to the thread.
      db.query("DELETE FROM loop_items WHERE session_id IN (SELECT session_id FROM harness_sessions WHERE thread_id = $id)").run({ id });
      deleteThreadRows(db, id);
    }
  })();
  db.run("INSERT INTO messages_fts(messages_fts) VALUES ('rebuild')");
  return ids;
}

/**
 * Whether a turn runs in a shared channel's thread, or answers another agent's message from one.
 * Its answer can reach everyone in the channel, so it must not read the person's other conversations.
 */
export function inSharedChannel(store: Store, scope: { threadId?: string; surfaceThreadId?: string }): boolean {
  return [scope.threadId, scope.surfaceThreadId].some((id) => id !== undefined && store.isSharedChannelThread(id));
}

/** The public view of a thread, without harness-internal fields. */
export function publicThread(thread: StoredThread): ThreadSummary {
  const { personId: _personId, sessionId: _sessionId, memorySnapshot: _memorySnapshot, reportDraft: _draft, titleEdited: _titleEdited, peerAgentId: _peer, sharedChannel: _shared, pausedTurns: _turns, work: _work, ...summary } = thread;
  return summary;
}

export function publicScheduledTask(task: StoredScheduledTask): ScheduledTask {
  const { personId: _personId, ...summary } = task;
  return summary;
}

/** Turns plain words into an FTS5 phrase query that matches them in a row. */
/** A memory entry's words, without case, extra spaces, or end punctuation, to find copies of one entry. */
function sameWordsKey(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim().replace(/[.!;,\s]+$/, "");
}

export function ftsPhrase(words: readonly string[]): string {
  return `"${words.join(" ").replaceAll('"', '""')}"`;
}

/** Common words that would match almost every message, so a query leaves them out. */
const SEARCH_STOPWORDS = new Set(
  ("a about after all also am an and any are as at be been before but by can could did do does " +
    "ever for from had has have how i i'm if in into is it it's its just me my of on or our so " +
    "than that the their them then there these they this to us was we were what when where which " +
    "who whom why will with would you your").split(" "),
);

/**
 * Turns a plain search string into a safe FTS5 MATCH expression. Each word or quoted phrase is
 * quoted, so that punctuation such as hyphens, colons, or apostrophes never causes an FTS5
 * syntax error. Terms are joined with OR, so a message matches when it has any of them, and
 * BM25 ranks messages with more of the terms first. Common words are left out unless the
 * query has nothing else.
 */
export function buildFtsQuery(raw: string): string {
  const parts: string[] = [];
  const common: string[] = [];
  const pattern = /"([^"]+)"|(\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(raw)) !== null) {
    const token = (match[1] ?? match[2] ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim();
    if (!token) continue;
    // Skip pure punctuation tokens that unicode61 tokenizes to nothing.
    if (!/[\p{L}\p{N}]/u.test(token)) continue;
    const quoted = `"${token.replaceAll('"', '""')}"`;
    const isPhrase = match[1] !== undefined;
    if (!isPhrase && SEARCH_STOPWORDS.has(token.toLowerCase().replace(/[^\p{L}\p{N}']/gu, ""))) common.push(quoted);
    else parts.push(quoted);
  }
  return (parts.length ? parts : common).join(" OR ");
}

/** How many older messages a page that reaches a search result adds above it, for context. */
const MESSAGES_BEFORE_TARGET = 10;

/** Private-use characters that mark matched words in a search snippet, which message text never needs. */
const SNIPPET_OPEN = "\uE000";
const SNIPPET_CLOSE = "\uE001";

/** Splits an FTS5 snippet with the marks above into plain and matched parts, on one line. */
export function snippetParts(snippet: string): MessageSearchPart[] {
  const parts: MessageSearchPart[] = [];
  for (const [index, text] of snippet.replace(/\s+/g, " ").trim().split(/[\uE000\uE001]/u).entries()) {
    if (text) parts.push({ text, match: index % 2 === 1 });
  }
  return parts;
}

/** How many letters the partly typed last word may lose, so that it still finds stemmed words. */
const TYPED_PREFIX_TRIM = 3;
/** The shortest that trimming leaves the partly typed last word. */
const TYPED_PREFIX_MIN = 3;

/**
 * Turns what a person types in the search window into a safe FTS5 MATCH expression. Every word
 * or quoted phrase must match. Common words are left out unless the query has nothing else.
 * When the query does not end in a space, its last word is still being typed, so it matches
 * as a prefix. The index stems words ("wedding" is stored as "wed"), and a partial word such
 * as "weddi" is longer than that stem, so the last word also matches with up to three letters
 * trimmed off its end.
 */
export function buildTypedFtsQuery(raw: string): string {
  const parts: string[] = [];
  const common: string[] = [];
  let typing: string | null = null;
  const pattern = /"([^"]+)"?|(\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(raw)) !== null) {
    const token = (match[1] ?? match[2] ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim();
    if (!token || !/[\p{L}\p{N}]/u.test(token)) continue;
    const isPhrase = match[1] !== undefined;
    const isLast = match.index + match[0].length === raw.length;
    if (isLast && !isPhrase) {
      typing = token;
      continue;
    }
    const quoted = ftsPhrase([token]);
    if (!isPhrase && SEARCH_STOPWORDS.has(token.toLowerCase().replace(/[^\p{L}\p{N}']/gu, ""))) common.push(quoted);
    else parts.push(quoted);
  }
  const terms = parts.length || typing ? parts : common;
  if (typing) {
    const letters = Array.from(typing);
    const shortest = Math.max(Math.min(letters.length, TYPED_PREFIX_MIN), letters.length - TYPED_PREFIX_TRIM);
    const prefixes: string[] = [];
    for (let length = letters.length; length >= shortest; length--) {
      const prefix = letters.slice(0, length).join("");
      if (/[\p{L}\p{N}]$/u.test(prefix) || length === letters.length) prefixes.push(`${ftsPhrase([prefix])}*`);
    }
    terms.push(prefixes.length === 1 ? prefixes[0]! : `(${prefixes.join(" OR ")})`);
  }
  return terms.join(" AND ");
}

/** The public view of an attachment, without its path on disk. */
export function publicAttachment(attachment: StoredAttachment): Attachment {
  const { storagePath: _storagePath, ...pub } = attachment;
  return pub;
}

/** A private space's key, wrapped twice: with a key from its passcode and with one from its recovery key. */
export interface StoredPrivateSpace {
  personId: string;
  strength: PasscodeStrength;
  kdf: ScryptParams;
  /** Whether the host's device key is mixed into the passcode's key, as for a weak or fair passcode. */
  device: boolean;
  /** The space's key, sealed with the key from the passcode, base64. */
  passcodeWrap: string;
  /** The space's key, sealed with the key from the recovery key, base64. */
  recoveryWrap: string;
  failedTries: number;
  retryAt: number | null;
  passcodeChangedAt: number;
  recoveryMadeAt: number;
}

/** A private space's key, sealed with a key from one passkey's PRF output. */
export interface StoredSpacePasskey {
  personId: string;
  /** The credential's ID, base64url, as the browser gives it. */
  credentialId: string;
  label: string;
  /** The PRF input that the browser sends with this credential, base64url. */
  salt: string;
  /** The space's key, sealed with the key from the PRF output, base64. */
  wrap: string;
  createdAt: number;
}

const STRENGTHS: readonly PasscodeStrength[] = ["weak", "fair", "strong", "very strong"];

function toPrivateSpace(row: {
  person_id: string;
  strength: string;
  kdf: string;
  device: number;
  passcode_wrap: string;
  recovery_wrap: string;
  failed_tries: number;
  retry_at: number | null;
  passcode_changed_at: number;
  recovery_made_at: number;
}): StoredPrivateSpace {
  return {
    personId: row.person_id,
    strength: STRENGTHS.find((strength) => strength === row.strength) ?? "weak",
    kdf: JSON.parse(row.kdf) as ScryptParams,
    device: row.device === 1,
    passcodeWrap: row.passcode_wrap,
    recoveryWrap: row.recovery_wrap,
    failedTries: row.failed_tries,
    retryAt: row.retry_at,
    passcodeChangedAt: row.passcode_changed_at,
    recoveryMadeAt: row.recovery_made_at,
  };
}

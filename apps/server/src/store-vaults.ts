import { DEFAULT_PERSON_ID, mcpOutcomeThread, type Store } from "./store.ts";

/**
 * Which database each Store method uses when a person has a private Skish.
 *
 * A private Skish keeps its rows in its own vault, an in-memory SQLite database with the same tables
 * as `skishes.db` (see vault.ts). Store methods run synchronously, so the store can point `db` at
 * one vault for the length of one call. Every public method is listed either here or in
 * `HOST_ONLY_METHODS`, and a test checks that no method is missing.
 *
 * - `agent`: the method belongs to one person's Skish. A private Skish's open vault answers it. A
 *   private Skish whose vault is closed answers from an empty database that refuses writes.
 * - `row`: the method names a row by its ID. The open vault that holds the row answers it, and
 *   otherwise `skishes.db` does.
 * - `all`: the method spans Skishes. `skishes.db` and every open vault answer it, and `merge` joins
 *   their results. A closed vault adds nothing.
 *
 * A call that another routed call makes keeps the database of the outer call.
 */

export interface VaultOwner {
  personId: string;
  agentId: string;
}

/** The tables whose rows can live in a vault, with the column that names a row. */
export type VaultTable =
  | "threads"
  | "messages"
  | "attachments"
  | "memories"
  | "pending_requests"
  | "harness_sessions"
  | "scheduled_tasks"
  | "scheduled_batches";

type Method = {
  [K in keyof Store]: Store[K] extends (...args: never[]) => unknown ? K : never;
}[keyof Store];
type Args<K extends Method> = Store[K] extends (...args: infer A) => unknown ? A : never;
type Result<K extends Method> = Store[K] extends (...args: never[]) => infer R ? R : never;

export type VaultRoute<K extends Method> =
  | {
      by: "agent";
      /** The Skish that the call is about, `"host"` for `skishes.db`, or `"all"` to ask every database. */
      owner: (...args: Args<K>) => VaultOwner | "host" | "all";
      /** Joins a vault's answer with `skishes.db`'s, for rows that the person's Skishes share. */
      withHost?: (vault: Result<K>, host: Result<K>) => Result<K>;
      merge?: (results: Result<K>[], ...args: Args<K>) => Result<K>;
    }
  | { by: "row"; table: VaultTable; column?: string; id: (...args: Args<K>) => string | null | undefined }
  | { by: "all"; merge?: (results: Result<K>[], ...args: Args<K>) => Result<K> };

export type VaultRoutes = { [K in Method]?: VaultRoute<K> };

const owner = (agentId: string, personId: string | undefined): VaultOwner => ({ agentId, personId: personId ?? DEFAULT_PERSON_ID });
const newestFirst = <T extends { updatedAt: number }>(results: T[][]) => results.flat().sort((a, b) => b.updatedAt - a.updatedAt);
const oldestFirst = <T extends { createdAt: number }>(results: T[][]) => results.flat().sort((a, b) => a.createdAt - b.createdAt);

export const VAULT_ROUTES: VaultRoutes = {
  // Threads
  createThread: { by: "agent", owner: (input) => owner(input.agentId, input.personId) },
  createFeed: { by: "agent", owner: (input) => owner(input.agentId, input.personId) },
  findFeed: { by: "agent", owner: (personId, agentId) => owner(agentId, personId) },
  listOpenThreads: { by: "agent", owner: (personId, agentId) => owner(agentId, personId) },
  listThreadsForAgent: { by: "agent", owner: (agentId, personId) => owner(agentId, personId) },
  hasUnusedGroupSuggestion: { by: "agent", owner: (agentId, personId) => owner(agentId, personId) },
  listArtifactsForAgent: { by: "agent", owner: (agentId, personId) => owner(agentId, personId) },
  searchMessages: { by: "agent", owner: (agentId, _query, options) => owner(agentId, options?.personId) },
  listThreads: { by: "all", merge: (results) => newestFirst(results) },
  listThreadsForPerson: { by: "all" },
  listTemporaryThreads: { by: "all" },
  getThread: { by: "row", table: "threads", id: (id) => id },
  isSharedChannelThread: { by: "row", table: "threads", id: (id) => id },
  publishReport: { by: "row", table: "threads", id: (id) => id },
  updateThread: { by: "row", table: "threads", id: (id) => id },
  markThreadRead: { by: "row", table: "threads", id: (id) => id },
  deleteThread: { by: "row", table: "threads", id: (id) => id },
  clearFeed: { by: "row", table: "threads", id: (id) => id },
  removeGroupMember: { by: "row", table: "threads", id: (id) => id },
  listThreadProposals: { by: "row", table: "threads", id: (id) => id },

  // Sessions and the loop's saved items
  addSession: { by: "row", table: "threads", id: (input) => input.threadId },
  listSessions: { by: "row", table: "threads", id: (id) => id },
  hasSummaryAfterSession: { by: "row", table: "threads", id: (id) => id },
  sessionStartedAt: { by: "row", table: "harness_sessions", column: "session_id", id: (_harness, sessionId) => sessionId },
  loopItems: { by: "row", table: "harness_sessions", column: "session_id", id: (sessionId) => sessionId },
  appendLoopItems: { by: "row", table: "harness_sessions", column: "session_id", id: (sessionId) => sessionId },
  deleteLoopItems: { by: "row", table: "harness_sessions", column: "session_id", id: (sessionId) => sessionId },

  // Messages
  addMessage: { by: "row", table: "threads", id: (input) => input.threadId },
  addUserMessage: { by: "row", table: "threads", id: (threadId) => threadId },
  groupResultsSinceLastAnswer: { by: "row", table: "threads", id: (id) => id },
  groupSuggestionsSinceLastMessage: { by: "row", table: "threads", id: (id) => id },
  waitingCheckIn: { by: "row", table: "threads", id: (id) => id },
  checkInCancelledSinceLastMessage: { by: "row", table: "threads", id: (id) => id },
  reactionsSinceLastMessage: { by: "row", table: "threads", id: (id) => id },
  userMessageBefore: { by: "row", table: "threads", id: (id) => id },
  listMessages: { by: "row", table: "threads", id: (id) => id },
  listVoiceCallMessages: { by: "row", table: "threads", id: (id) => id },
  countMessages: { by: "row", table: "threads", id: (id) => id },
  latestMessage: { by: "row", table: "threads", id: (id) => id },
  recentMessageTexts: { by: "row", table: "threads", id: (id) => id },
  lastWriter: { by: "row", table: "threads", id: (id) => id },
  lastContextWindow: { by: "row", table: "threads", id: (id) => id },
  lastContextTokens: { by: "row", table: "threads", id: (id) => id },
  latestSummary: { by: "row", table: "threads", id: (id) => id },
  messagesSinceSummary: { by: "row", table: "threads", id: (id) => id },
  listCardsSinceLastAnswer: { by: "row", table: "threads", id: (id) => id },
  pageMessages: { by: "row", table: "threads", id: (id) => id },
  personTexts: { by: "row", table: "threads", id: (id) => id },
  updateMessage: { by: "row", table: "messages", id: (id) => id },
  markWorkResult: { by: "row", table: "messages", id: (id) => id },
  setGroupSuggestion: { by: "row", table: "messages", id: (id) => id },
  setCheckIn: { by: "row", table: "messages", id: (id) => id },
  revealMessage: { by: "row", table: "messages", id: (id) => id },
  listDueCheckIns: { by: "all" },
  setReaction: { by: "row", table: "messages", id: (id) => id },
  getMessageMeta: { by: "row", table: "messages", id: (id) => id },
  getMessage: { by: "row", table: "messages", id: (id) => id },
  findMessagesForPerson: {
    by: "all",
    merge: (results, _personId, _query, options) =>
      results
        .flat()
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, Math.max(1, Math.min(50, options?.limit ?? 20))),
  },

  // Outside reads
  recordOutsideRead: { by: "row", table: "threads", id: (input) => input.threadId },
  outsideReadKinds: { by: "row", table: "threads", id: (id) => id },
  outsideReadsWithText: { by: "row", table: "threads", id: (id) => id },
  outsideReadWith: { by: "row", table: "threads", id: (id) => id },

  // MCP calls that got no answer, with their arguments
  mcpUnknownOutcome: { by: "row", table: "threads", id: (key) => mcpOutcomeThread(key) },
  rememberMcpUnknownOutcome: { by: "row", table: "threads", id: (key) => mcpOutcomeThread(key) },
  forgetMcpUnknownOutcome: { by: "row", table: "threads", id: (key) => mcpOutcomeThread(key) },

  // Attachments
  createAttachment: { by: "row", table: "threads", id: (input) => input.threadId },
  listAttachmentsForThread: { by: "row", table: "threads", id: (id) => id },
  listAttachmentsForMessage: { by: "row", table: "messages", id: (id) => id },
  getAttachment: { by: "row", table: "attachments", id: (id) => id },

  // Files, which only a private Skish keeps here
  listVaultFiles: { by: "agent", owner: (agentId, personId) => owner(agentId, personId) },
  readVaultFile: { by: "agent", owner: (agentId, _path, personId) => owner(agentId, personId) },
  writeVaultFile: { by: "agent", owner: (agentId, _path, _data, personId) => owner(agentId, personId) },
  renameVaultFile: { by: "agent", owner: (agentId, _from, _to, personId) => owner(agentId, personId) },
  deleteVaultFile: { by: "agent", owner: (agentId, _path, personId) => owner(agentId, personId) },

  // Approvals and questions
  createPendingRequest: { by: "row", table: "threads", id: (input) => input.threadId },
  listPendingRequestsForPage: { by: "row", table: "threads", id: (id) => id },
  listPendingRequestsForThread: { by: "row", table: "threads", id: (id) => id },
  getPendingRequest: { by: "row", table: "pending_requests", id: (id) => id },
  resolvePendingRequest: { by: "row", table: "pending_requests", id: (id) => id },

  // Memory. About you belongs to the person, so it stays in skishes.db, and a private Skish reads it
  // there beside its own notes.
  createMemory: {
    by: "agent",
    owner: (input) => (input.block === "profile" ? "host" : owner(input.agentId, input.personId)),
  },
  listMemories: {
    by: "agent",
    owner: (agentId, _status, personId) => owner(agentId, personId),
    withHost: (vault, host) => [...vault, ...host.filter((entry) => entry.block === "profile")].sort((a, b) => a.createdAt - b.createdAt),
  },
  deleteMemoriesForAgent: { by: "agent", owner: (agentId, personId) => owner(agentId, personId) },
  getMemory: { by: "row", table: "memories", id: (id) => id },
  updateMemory: { by: "row", table: "memories", id: (id) => id },
  deleteMemory: { by: "row", table: "memories", id: (id) => id },

  // Scheduled tasks
  createScheduledTask: { by: "agent", owner: (input) => owner(input.agentId, input.personId) },
  listScheduledTasks: {
    by: "agent",
    owner: (agentId, personId) => (agentId ? owner(agentId, personId) : "all"),
    merge: (results) => oldestFirst(results),
  },
  deleteScheduledTasksForAgent: { by: "agent", owner: (agentId, personId) => owner(agentId, personId) },
  listAllScheduledTasks: { by: "all" },
  listDueScheduledTasks: { by: "all" },
  getScheduledTask: { by: "row", table: "scheduled_tasks", id: (id) => id },
  claimScheduledOccurrence: { by: "row", table: "scheduled_tasks", id: (id) => id },
  updateScheduledTask: { by: "row", table: "scheduled_tasks", id: (id) => id },
  deleteScheduledTask: { by: "row", table: "scheduled_tasks", id: (id) => id },
  scheduledRuns: { by: "row", table: "scheduled_tasks", id: (taskId) => taskId },
  startScheduledRun: { by: "row", table: "scheduled_tasks", id: (taskId) => taskId },
  finishScheduledRun: { by: "row", table: "scheduled_tasks", id: (taskId) => taskId },
  resumeScheduledRun: { by: "row", table: "scheduled_tasks", id: (batch) => batch.taskId },
  trackSummary: { by: "row", table: "scheduled_tasks", id: (_id, batch) => batch.taskId },
  createScheduledBatch: { by: "row", table: "scheduled_tasks", id: (input) => input.taskId },
  listScheduledBatches: { by: "row", table: "scheduled_tasks", id: (taskId) => taskId },
  getScheduledBatch: { by: "row", table: "scheduled_batches", id: (id) => id },
  claimScheduledBatch: { by: "row", table: "scheduled_batches", id: (seen) => seen.id },
  updateScheduledBatch: { by: "row", table: "scheduled_batches", id: (id) => id },
  listDueScheduledBatches: { by: "all" },
};

/**
 * Methods that only `skishes.db` answers. Usage, fleet tools, groups, and conversations between
 * Skishes leave a private Skish out because its rows are not there, which is the point: other
 * Skishes cannot reach it, and Usage does not show it.
 */
export const HOST_ONLY_METHODS: readonly Method[] = [
  "close",
  "recoverInterrupted",
  "findAgentPair",
  "createAgentPair",
  "createGroup",
  "listOldAgentThreads",
  "searchMessagesForPerson",
  "listFleetThreads",
  "listUsageSince",
  "usageThreads",
  "scheduledRunCountsSince",
  "failingTaskIds",
  "threadCounts",
  "listAssistantUsageSince",
  "listProfileMemories",
  "profileLimit",
  "setProfileLimit",
  "shareProfiles",
  "listEmoji",
  "getEmoji",
  "countEmoji",
  "addEmoji",
  "describeEmoji",
  "deleteEmoji",
  "emojiImage",
  "appSettings",
  "appSetting",
  "setAppName",
  "deleteApp",
  "deleteAppSettingsForAgent",
  "latestAppVersions",
  "addAppVersion",
  "listAppVersions",
  "getAppVersionHtml",
  "deleteAppVersionsForAgent",
  "listAppRecordCollections",
  "listAppRecords",
  "countAppRecords",
  "appRecordUsage",
  "appRecordSize",
  "appRecordSlugs",
  "putAppRecord",
  "deleteAppRecord",
  "deleteAppRecordsForAgent",
  "getPreferences",
  "updatePreferences",
  "hostStepDone",
  "markHostStepDone",
  "hostSetting",
  "saveHostSetting",
  "computersEnabled",
  "saveComputersEnabled",
  "getCompactionSettings",
  "saveCompactionSettings",
  "getTitleSettings",
  "saveTitleSettings",
  "getSystemPromptOverrides",
  "saveSystemPromptOverrides",
  "getUpdateSettings",
  "saveUpdateSettings",
  "getLastAppliedUpdate",
  "recordAppliedUpdate",
  "schemaVersionOnDisk",
  "backupTo",
  "listPeople",
  "countPeople",
  "getPerson",
  "getPersonByUsername",
  "createPerson",
  "updatePerson",
  "deletePersonData",
  "createConnection",
  "getConnection",
  "listConnections",
  "updateConnection",
  "deleteConnection",
  "findConversation",
  "bindConversation",
  "unbindConversation",
  "recordConnectionEvent",
  "listPushSubscriptions",
  "upsertPushSubscription",
  "resumePushSubscription",
  "deletePushSubscription",
  "deletePushSubscriptionById",
  "touchPushSubscription",
  "getPushPreferences",
  "updatePushPreferences",
  "createAuthSession",
  "getAuthSessionByTokenHash",
  "authSessionExpiry",
  "touchAuthSession",
  "deleteAuthSession",
  "deleteAuthSessionsForPerson",
  "pruneExpiredAuthSessions",
  "createPersonInvite",
  "getPersonInviteByTokenHash",
  "getActiveInviteForPerson",
  "acceptPersonInvite",
  "replacePersonPassword",
  "getPrivateSpace",
  "savePrivateSpace",
  "recordPrivateSpaceTry",
  "deletePrivateSpace",
  "listSpacePasskeys",
  "saveSpacePasskey",
  "deleteSpacePasskey",
];

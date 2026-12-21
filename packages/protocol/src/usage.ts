// Settings → Usage, which only the host owner sees. The host computes every number from its own
// database and data folder, and nothing here leaves the host.

export const USAGE_PERIODS = {
  "24h": { label: "Last 24 hours", ms: 86_400_000 },
  "7d": { label: "Last 7 days", ms: 7 * 86_400_000 },
  "30d": { label: "Last 30 days", ms: 30 * 86_400_000 },
} as const;

export type UsagePeriod = keyof typeof USAGE_PERIODS;

export function isUsagePeriod(value: unknown): value is UsagePeriod {
  return typeof value === "string" && Object.hasOwn(USAGE_PERIODS, value);
}

/**
 * How a provider charges: `plan` uses a subscription's allowance (ChatGPT, Claude Subscription),
 * `tokens` bills an API key by the token, `local` runs on an OpenAI-compatible endpoint that the
 * owner added, whose price Skishes does not know, and `other` covers test and unknown providers.
 */
export type UsageBilling = "plan" | "tokens" | "local" | "other";

/** Measured numbers for a group of answers. */
export interface UsageTotals {
  /** Answers, one for each turn that finished, failed, or stopped. */
  turns: number;
  failedTurns: number;
  /** Model requests that the provider reported. One turn can make several. */
  modelRequests: number;
  /** Input tokens, including cached input. */
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  /**
   * The sum of costs that providers reported themselves, or null when none did. Skishes has no
   * price list, so it never estimates a cost.
   */
  reportedCostUsd: number | null;
}

export interface UsageModelRow extends UsageTotals {
  harness: string;
  providerLabel: string;
  billing: UsageBilling;
  model: string | null;
}

export interface UsagePersonRow extends UsageTotals {
  personId: string;
  personName: string;
}

export interface UsageAgentRow extends UsagePersonRow {
  agentId: string;
  agentName: string;
}

/** Shared by the rows that may belong to another person, whose titles stay hidden. */
interface Owned {
  personId: string;
  personName: string;
  agentId: string;
  agentName: string;
  /** True when the row belongs to the host owner, who may open it. */
  own: boolean;
}

export interface UsageTaskRow extends UsageTotals, Owned {
  taskId: string;
  /** The task's name, for the owner's own tasks only. */
  name: string | null;
}

export type UsageConversationKind = "feed" | "thread" | "scheduled" | "agents" | "messaging";

export interface UsageConversationRow extends UsageTotals, Owned {
  threadId: string;
  kind: UsageConversationKind;
  /** The title, for the owner's own conversations only. */
  title: string | null;
}

/** One scheduled task's runs in the period, from its run history. */
export interface UsageScheduleRow extends Owned {
  taskId: string;
  /** The task's name, for the owner's own tasks only. */
  name: string | null;
  enabled: boolean;
  /** Whether the task's newest finished run failed. */
  failing: boolean;
  runs: number;
  quiet: number;
  reported: number;
  /** Script-only runs that finished without waking the agent. The page counts them as quiet. */
  complete: number;
  failed: number;
  interrupted: number;
  missed: number;
  lastFailureAt: number | null;
  /** The newest failure's short error, for the owner's own tasks only. */
  lastFailureError: string | null;
  tokens: number;
}

export interface UsageReport {
  period: UsagePeriod;
  since: number;
  generatedAt: number;
  totals: UsageTotals;
  byModel: UsageModelRow[];
  byPerson: UsagePersonRow[];
  byAgent: UsageAgentRow[];
  byTask: UsageTaskRow[];
  /** The conversations that used the most tokens, most first. */
  topConversations: UsageConversationRow[];
  schedules: UsageScheduleRow[];
}

export type StorageCategoryId =
  | "database"
  | "databaseWal"
  | "attachments"
  | "workspaces"
  | "homes"
  | "skills"
  | "agentFiles"
  | "backups"
  | "trash"
  | "hostLog"
  | "serviceLog"
  | "speech"
  | "updates"
  | "other";

export interface StorageCategory {
  id: StorageCategoryId;
  label: string;
  bytes: number;
  files: number;
}

/** A group of tables inside the database. */
export interface StorageTableGroup {
  id: string;
  label: string;
  bytes: number;
}

export interface StorageReport {
  totalBytes: number;
  categories: StorageCategory[];
  /** What the database file holds, or null when this SQLite cannot measure its tables. */
  tables: StorageTableGroup[] | null;
  threads: { total: number; scheduled: number };
  measuredAt: number;
  durationMs: number;
  /** Set when the walk stopped early at its file or time limit, so the sizes are a lower bound. */
  partial: string | null;
}

export const USAGE_TOP_CONVERSATIONS = 10;

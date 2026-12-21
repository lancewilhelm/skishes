// Settings → Usage: what costs what, what keeps failing, and what fills the disk. Only the host
// owner reads it. Every number comes from this host's database and data folder, and nothing is
// sent anywhere. The owner sees their own conversations and tasks by name. Other people's rows
// show the person, the agent, the kind, and the numbers, but no titles, task names, or errors.
import type { Dirent } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  isEndpointId,
  retiredProviderReplacement,
  USAGE_PERIODS,
  USAGE_TOP_CONVERSATIONS,
  type StorageCategory,
  type StorageCategoryId,
  type StorageReport,
  type StorageTableGroup,
  type ThreadSource,
  type UsageBilling,
  type UsageConversationKind,
  type UsagePeriod,
  type UsageReport,
  type UsageScheduleRow,
  type UsageTotals,
} from "@skishes/protocol";
import type { Agents } from "./agents.ts";
import type { Store, UsageRow } from "./store.ts";

/** How long a storage measurement stays fresh before the next request measures again. */
export const STORAGE_TTL_MS = 5 * 60_000;
/** The walk stops after this many files or this long, and says that its sizes are a lower bound. */
const STORAGE_FILE_LIMIT = 250_000;
const STORAGE_TIME_LIMIT_MS = 15_000;
/** Files measured at once in one folder. */
const STAT_BATCH = 64;

const PLAN_PROVIDERS = new Set(["chatgpt", "claude-subscription"]);
const TOKEN_PROVIDERS = new Set(["openai", "anthropic", "openrouter"]);

export function billingOf(harness: string): UsageBilling {
  const id = retiredProviderReplacement(harness) ?? harness;
  if (PLAN_PROVIDERS.has(id)) return "plan";
  if (TOKEN_PROVIDERS.has(id)) return "tokens";
  if (isEndpointId(id)) return "local";
  return "other";
}

const CATEGORY_LABELS: Record<StorageCategoryId, string> = {
  database: "Database",
  databaseWal: "Database write-ahead log",
  attachments: "Attachments",
  workspaces: "Skish workspaces",
  homes: "Skish home folders",
  skills: "Skill libraries",
  agentFiles: "Skish settings and other files",
  backups: "Backups",
  trash: "Trash",
  hostLog: "Host log",
  serviceLog: "Service output log",
  speech: "Local speech",
  updates: "Downloaded updates",
  other: "Everything else",
};

/** Which category a file belongs to, from its path inside the data folder. */
export function storageCategory(parts: readonly string[]): StorageCategoryId {
  const [top, ...rest] = parts;
  switch (top) {
    case "skishes.db":
      return "database";
    case "skishes.db-wal":
    case "skishes.db-shm":
      return "databaseWal";
    case "attachments":
      return "attachments";
    case "backups":
      return "backups";
    case "trash":
      return "trash";
    case "speech":
      return "speech";
    case "updates":
      return "updates";
    case "logs":
      return rest[0]?.startsWith("skishes.log") ? "serviceLog" : "hostLog";
    case "agents":
      return "agentFiles";
    case "people":
      // people/<person>/skills/... and people/<person>/agents/<agent>/{workspace,home}/...
      if (rest[1] === "skills" && rest.length > 2) return "skills";
      if (rest[1] === "agents" && rest.length > 4) {
        if (rest[3] === "workspace") return "workspaces";
        if (rest[3] === "home") return "homes";
      }
      return "agentFiles";
    default:
      return "other";
  }
}

/** Groups of database tables, so that the owner sees what fills the database file. */
const TABLE_GROUPS: Array<{ id: string; label: string; tables: readonly string[] }> = [
  { id: "messages", label: "Messages", tables: ["messages", "attachments", "threads"] },
  { id: "context", label: "Saved model context", tables: ["loop_items", "harness_sessions"] },
  { id: "outsideReads", label: "Outside reads (memory sources)", tables: ["outside_reads"] },
  { id: "memory", label: "Memories", tables: ["memories"] },
  { id: "schedules", label: "Scheduled tasks and run history", tables: ["scheduled_tasks", "scheduled_runs", "scheduled_batches"] },
  { id: "apps", label: "Pages and widgets", tables: ["app_records", "app_versions", "app_settings"] },
];

function tableGroupOf(table: string): string {
  // The full-text index of outside reads keeps its own shadow tables.
  if (table.startsWith("outside_reads")) return "outsideReads";
  return TABLE_GROUPS.find((group) => group.tables.includes(table))?.id ?? "other";
}

const yieldToServer = () => new Promise<void>((resolve) => setImmediate(resolve));

function emptyTotals(): UsageTotals {
  return { turns: 0, failedTurns: 0, modelRequests: 0, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reportedCostUsd: null };
}

function add(totals: UsageTotals, row: UsageRow): void {
  totals.turns += 1;
  if (row.failed) totals.failedTurns += 1;
  totals.modelRequests += row.modelRequests;
  totals.inputTokens += row.inputTokens;
  totals.cachedInputTokens += row.cachedInputTokens;
  totals.outputTokens += row.outputTokens;
  if (row.costUsd !== null) totals.reportedCostUsd = (totals.reportedCostUsd ?? 0) + row.costUsd;
}

const tokensOf = (totals: UsageTotals) => totals.inputTokens + totals.outputTokens;

function conversationKind(source: ThreadSource): UsageConversationKind {
  switch (source) {
    case "feed":
      return "feed";
    case "chat":
      return "thread";
    case "schedule":
      return "scheduled";
    case "agent":
    case "group":
      return "agents";
    default:
      return "messaging";
  }
}

/** Counts each key's rows into its own totals, keeping the first row's details. */
function group<K, T extends UsageTotals>(rows: readonly UsageRow[], key: (row: UsageRow) => K | null, make: (row: UsageRow) => T): T[] {
  const groups = new Map<K, T>();
  for (const row of rows) {
    const id = key(row);
    if (id === null) continue;
    let bucket = groups.get(id);
    if (!bucket) groups.set(id, (bucket = make(row)));
    add(bucket, row);
  }
  return [...groups.values()].sort((a, b) => tokensOf(b) - tokensOf(a) || b.turns - a.turns);
}

export class UsageService {
  private storage: { report: StorageReport; at: number } | null = null;
  private measuring: Promise<StorageReport> | null = null;

  constructor(private readonly deps: {
    store: Store;
    agents: Agents;
    home: string;
    providerLabel: (harness: string) => string;
  }) {}

  /** Model use and scheduled runs over a period, as `viewerId` (the host owner) may see them. */
  report(viewerId: string, period: UsagePeriod, now = Date.now()): UsageReport {
    const { store } = this.deps;
    const since = now - USAGE_PERIODS[period].ms;
    const rows = store.listUsageSince(since);

    const people = new Map(store.listPeople().map((person) => [person.id, person.name] as const));
    const personName = (id: string) => people.get(id) ?? "Removed person";
    const agentNames = new Map<string, string>();
    for (const personId of people.keys()) {
      for (const agent of this.deps.agents.list(personId)) agentNames.set(`${personId}/${agent.id}`, agent.name);
    }
    const agentName = (personId: string, agentId: string) => agentNames.get(`${personId}/${agentId}`) ?? "Deleted Skish";
    const owned = (personId: string, agentId: string) => ({
      personId,
      personName: personName(personId),
      agentId,
      agentName: agentName(personId, agentId),
      own: personId === viewerId,
    });

    const tasks = new Map(store.listAllScheduledTasks().map((task) => [task.id, task] as const));
    const taskName = (taskId: string, own: boolean) => (own ? (tasks.get(taskId)?.name ?? "Deleted task") : null);

    const totals = emptyTotals();
    for (const row of rows) add(totals, row);

    const byModel = group(rows, (row) => `${row.harness ?? ""}\n${row.model ?? ""}`, (row) => {
      const harness = row.harness ?? "unknown";
      return { ...emptyTotals(), harness, providerLabel: this.deps.providerLabel(harness), billing: billingOf(harness), model: row.model };
    });
    const byPerson = group(rows, (row) => row.personId, (row) => ({
      ...emptyTotals(),
      personId: row.personId,
      personName: personName(row.personId),
    }));
    const byAgent = group(rows, (row) => `${row.personId}/${row.agentId}`, (row) => ({
      ...emptyTotals(),
      personId: row.personId,
      personName: personName(row.personId),
      agentId: row.agentId,
      agentName: agentName(row.personId, row.agentId),
    }));
    const byTask = group(rows, (row) => row.taskId, (row) => {
      const base = owned(row.personId, row.agentId);
      return { ...emptyTotals(), ...base, taskId: row.taskId!, name: taskName(row.taskId!, base.own) };
    });

    const conversations = group(rows, (row) => row.threadId, (row) => ({ ...emptyTotals(), threadId: row.threadId }))
      .slice(0, USAGE_TOP_CONVERSATIONS);
    const threads = store.usageThreads(conversations.map((row) => row.threadId));
    const topConversations = conversations.flatMap((row) => {
      const thread = threads.get(row.threadId);
      if (!thread) return [];
      const base = owned(thread.personId, thread.agentId);
      // Household privacy: the owner sees other people's numbers, never what they talked about.
      return [{ ...row, ...base, kind: conversationKind(thread.source), title: base.own ? thread.title : null }];
    });

    const tokensByTask = new Map(byTask.map((row) => [row.taskId, tokensOf(row)] as const));
    const failing = store.failingTaskIds();
    const schedules = new Map<string, UsageScheduleRow>();
    const scheduleRow = (taskId: string): UsageScheduleRow | null => {
      const existing = schedules.get(taskId);
      if (existing) return existing;
      const task = tasks.get(taskId);
      if (!task) return null;
      const base = owned(task.personId, task.agentId);
      const row: UsageScheduleRow = {
        ...base,
        taskId,
        name: base.own ? task.name : null,
        enabled: task.enabled,
        failing: failing.has(taskId),
        runs: 0, quiet: 0, reported: 0, complete: 0, failed: 0, interrupted: 0, missed: 0,
        lastFailureAt: null,
        lastFailureError: null,
        tokens: tokensByTask.get(taskId) ?? 0,
      };
      schedules.set(taskId, row);
      return row;
    };
    for (const counts of store.scheduledRunCountsSince(since)) {
      const row = scheduleRow(counts.taskId);
      if (!row) continue;
      if (counts.status === "missed") {
        row.missed += counts.count;
        continue;
      }
      row.runs += counts.count;
      if (counts.status === "quiet") row.quiet += counts.count;
      else if (counts.status === "reported") row.reported += counts.count;
      else if (counts.status === "complete") row.complete += counts.count;
      else if (counts.status === "failed") {
        row.failed += counts.count;
        row.lastFailureAt = counts.lastAt;
        if (row.own) row.lastFailureError = counts.lastError;
      } else if (counts.status === "interrupted") row.interrupted += counts.count;
    }
    // A task that is failing now shows up even when it did not run in the period.
    for (const taskId of failing) {
      const row = scheduleRow(taskId);
      const task = tasks.get(taskId);
      // Runs recorded before Skishes kept each run's error still have the task's latest error.
      if (row?.own && row.lastFailureError === null && task?.lastRunStatus === "failed") row.lastFailureError = task.lastRunError;
    }
    for (const row of byTask) scheduleRow(row.taskId);

    return {
      period,
      since,
      generatedAt: now,
      totals,
      byModel,
      byPerson,
      byAgent,
      byTask,
      topConversations,
      schedules: [...schedules.values()].sort((a, b) =>
        Number(b.failing) - Number(a.failing) || b.failed - a.failed || b.runs - a.runs || b.tokens - a.tokens),
    };
  }

  /**
   * The data folder's size by category. A measurement stays fresh for a few minutes, and callers
   * that ask while one runs share it. The walk awaits each folder, so it never holds up the server.
   */
  async storageReport(options: { fresh?: boolean } = {}, now = Date.now()): Promise<StorageReport> {
    if (!options.fresh && this.storage && now - this.storage.at < STORAGE_TTL_MS) return this.storage.report;
    this.measuring ??= this.measure().then(
      (report) => {
        this.storage = { report, at: Date.now() };
        return report;
      },
    ).finally(() => {
      this.measuring = null;
    });
    return this.measuring;
  }

  private async measure(): Promise<StorageReport> {
    const started = Date.now();
    const sizes = new Map<StorageCategoryId, { bytes: number; files: number }>();
    let files = 0;
    let partial: string | null = null;

    const pending: string[][] = [[]];
    while (pending.length > 0 && partial === null) {
      const parts = pending.pop()!;
      let entries: Dirent[];
      try {
        entries = await readdir(join(this.deps.home, ...parts), { withFileTypes: true });
      } catch {
        continue;
      }
      for (let index = 0; index < entries.length; index += STAT_BATCH) {
        if (files >= STORAGE_FILE_LIMIT) {
          partial = `Stopped after ${STORAGE_FILE_LIMIT.toLocaleString("en-US")} files.`;
          break;
        }
        if (Date.now() - started > STORAGE_TIME_LIMIT_MS) {
          partial = `Stopped after ${STORAGE_TIME_LIMIT_MS / 1000} seconds.`;
          break;
        }
        await Promise.all(entries.slice(index, index + STAT_BATCH).map(async (entry) => {
          const path = [...parts, entry.name];
          // Folders are walked, not followed through links, and a link counts as its own size.
          if (entry.isDirectory()) {
            pending.push(path);
            return;
          }
          try {
            const info = await lstat(join(this.deps.home, ...path));
            const id = storageCategory(path);
            const size = sizes.get(id) ?? { bytes: 0, files: 0 };
            size.bytes += info.size;
            size.files += 1;
            sizes.set(id, size);
            files += 1;
          } catch {
            // The file went away during the walk.
          }
        }));
      }
    }

    const categories: StorageCategory[] = [...sizes]
      .map(([id, size]) => ({ id, label: CATEGORY_LABELS[id], ...size }))
      .sort((a, b) => b.bytes - a.bytes);
    return {
      totalBytes: categories.reduce((sum, category) => sum + category.bytes, 0),
      categories,
      tables: await this.measureTables(),
      threads: (({ threads, scheduled }) => ({ total: threads, scheduled }))(this.deps.store.threadCounts()),
      measuredAt: Date.now(),
      durationMs: Date.now() - started,
      partial,
    };
  }

  /**
   * What fills the database file, from SQLite's `dbstat` table. It measures one table or index at
   * a time and lets the server answer requests in between. It returns null where SQLite was built
   * without `dbstat`.
   */
  private async measureTables(): Promise<StorageTableGroup[] | null> {
    const { db } = this.deps.store;
    try {
      const btrees = db.query("SELECT name, tbl_name AS tableName FROM sqlite_schema WHERE rootpage > 0")
        .all() as Array<{ name: string; tableName: string }>;
      const measure = db.query("SELECT COALESCE(SUM(pgsize), 0) AS bytes FROM dbstat WHERE name = ? AND aggregate = TRUE");
      const bytes = new Map<string, number>();
      for (const btree of [{ name: "sqlite_schema", tableName: "sqlite_schema" }, ...btrees]) {
        await yieldToServer();
        const row = measure.get(btree.name) as { bytes: number } | null;
        const id = tableGroupOf(btree.tableName);
        bytes.set(id, (bytes.get(id) ?? 0) + (row?.bytes ?? 0));
      }
      const { page_size: pageSize } = db.query("PRAGMA page_size").get() as { page_size: number };
      const { freelist_count: freePages } = db.query("PRAGMA freelist_count").get() as { freelist_count: number };
      const groups: StorageTableGroup[] = [
        ...TABLE_GROUPS.map(({ id, label }) => ({ id, label, bytes: bytes.get(id) ?? 0 })),
        { id: "other", label: "Everything else", bytes: bytes.get("other") ?? 0 },
        { id: "free", label: "Free pages, reused before the file grows", bytes: freePages * pageSize },
      ];
      return groups.filter((item) => item.bytes > 0).sort((a, b) => b.bytes - a.bytes);
    } catch {
      return null;
    }
  }
}

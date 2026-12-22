import { Database } from "bun:sqlite";
import { deleteThreadRows, MCP_UNKNOWN_OUTCOMES, mcpOutcomeThread } from "./store.ts";

/**
 * Moves one Skish's rows between `skishes.db` and its vault, for locking a Skish that already has
 * history and for removing a lock. See "Making an existing Skish private" in docs/spec.md.
 *
 * A Skish's own rows are its threads (its feed, chats, task runs, and temporary chats), with their
 * messages, outside reads, saved model context, and approvals, plus its scheduled tasks and its own
 * notes. Conversations with other Skishes and groups stay in `skishes.db`, because the other
 * Skishes read them too, and so do the About you entries that it saved.
 */

type Owner = { personId: string; agentId: string };

const OWN_THREADS = `SELECT t.id FROM threads t
  WHERE t.person_id = $personId AND t.agent_id = $agentId AND t.peer_agent_id IS NULL AND t.source <> 'group'
    AND NOT EXISTS (SELECT 1 FROM thread_members m WHERE m.thread_id = t.id)`;
const OWN_TASKS = "SELECT id FROM scheduled_tasks WHERE person_id = $personId AND agent_id = $agentId";
const OWN_SESSIONS = `SELECT session_id FROM harness_sessions WHERE thread_id IN (${OWN_THREADS})`;

/**
 * The tables that move, in an order that keeps foreign keys whole. `newId` names an integer key
 * that the receiving database assigns again, because nothing refers to it and the receiving
 * database may already use the number.
 */
const MOVED: ReadonlyArray<{ table: string; where: string; newId?: string }> = [
  { table: "threads", where: `id IN (${OWN_THREADS})` },
  { table: "messages", where: `thread_id IN (${OWN_THREADS})` },
  { table: "outside_reads", where: `thread_id IN (${OWN_THREADS})`, newId: "id" },
  { table: "harness_sessions", where: `thread_id IN (${OWN_THREADS})` },
  { table: "loop_items", where: `session_id IN (${OWN_SESSIONS})` },
  { table: "pending_requests", where: `thread_id IN (${OWN_THREADS})` },
  { table: "scheduled_tasks", where: `id IN (${OWN_TASKS})` },
  { table: "scheduled_batches", where: `task_id IN (${OWN_TASKS})` },
  { table: "scheduled_runs", where: `task_id IN (${OWN_TASKS})`, newId: "id" },
  { table: "memories", where: "person_id = $personId AND agent_id = $agentId AND block <> 'profile'" },
];

/** Copies a Skish's own rows from one database to another with the same tables. Returns how many rows it copied. */
export function copyAgentRows(from: Database, to: Database, owner: Owner): number {
  let copied = 0;
  for (const { table, where, newId } of MOVED) {
    const rows = from.query(`SELECT * FROM ${table} WHERE ${where}`).all(owner) as Array<Record<string, unknown>>;
    for (const row of rows) {
      if (newId) delete row[newId];
      const columns = Object.keys(row);
      const params = Object.fromEntries(columns.map((column, index) => [`c${index}`, row[column]]));
      to.query(
        `INSERT INTO ${table} (${columns.map((column) => `"${column}"`).join(", ")}) VALUES (${columns.map((_, index) => `$c${index}`).join(", ")})`,
      ).run(params as Record<string, string | number | bigint | boolean | Uint8Array | null>);
      copied++;
    }
  }
  addMcpOutcomes(to, mcpOutcomesOf(from, ownThreads(from, owner)));
  return copied;
}

function ownThreads(db: Database, owner: Owner): string[] {
  return (db.query(OWN_THREADS).all(owner) as Array<{ id: string }>).map((row) => row.id);
}

/** One MCP call that got no answer: its key, from `mcpOutcomeKey`, and its arguments. */
type McpOutcome = [key: string, args: string];

function readMcpOutcomes(db: Database): McpOutcome[] {
  const row = db.query("SELECT value FROM host_settings WHERE key = $key").get({ key: MCP_UNKNOWN_OUTCOMES }) as { value: string } | null;
  return row ? (JSON.parse(row.value) as McpOutcome[]) : [];
}

function mcpOutcomesOf(db: Database, threads: readonly string[]): McpOutcome[] {
  return readMcpOutcomes(db).filter(([key]) => threads.includes(mcpOutcomeThread(key)));
}

function saveMcpOutcomes(db: Database, outcomes: McpOutcome[]): void {
  db.query(
    `INSERT INTO host_settings (key, value, updated_at) VALUES ($key, $value, $now)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run({ key: MCP_UNKNOWN_OUTCOMES, value: JSON.stringify(outcomes), now: Date.now() });
}

function addMcpOutcomes(db: Database, added: McpOutcome[]): void {
  if (added.length === 0) return;
  const keys = new Set(added.map(([key]) => key));
  saveMcpOutcomes(db, [...readMcpOutcomes(db).filter(([key]) => !keys.has(key)), ...added]);
}

function deleteMcpOutcomes(db: Database, threads: readonly string[]): void {
  const saved = readMcpOutcomes(db);
  const kept = saved.filter(([key]) => !threads.includes(mcpOutcomeThread(key)));
  if (kept.length !== saved.length) saveMcpOutcomes(db, kept);
}

/**
 * Copies the unanswered MCP calls of a private Skish's threads from `skishes.db`, where builds
 * before 2026-12-22 saved them, into its vault. Returns the vault's thread IDs and how many it copied.
 */
export function copyStrayMcpOutcomes(host: Database, vault: Database, owner: Owner): { threads: string[]; copied: number } {
  const threads = ownThreads(vault, owner);
  const stray = mcpOutcomesOf(host, threads);
  addMcpOutcomes(vault, stray);
  return { threads, copied: stray.length };
}

/** Deletes what `copyStrayMcpOutcomes` copied, and clears it out of the database file. */
export function deleteStrayMcpOutcomes(db: Database, threads: readonly string[]): void {
  db.run("PRAGMA secure_delete = ON");
  deleteMcpOutcomes(db, threads);
  db.run("PRAGMA wal_checkpoint(TRUNCATE)");
}

/** Deletes a private Skish's unanswered MCP calls from an update backup, which may hold none. */
export function scrubMcpOutcomes(path: string, threads: readonly string[]): void {
  try {
    const db = new Database(path, { strict: true });
    try {
      if (mcpOutcomesOf(db, threads).length > 0) deleteStrayMcpOutcomes(db, threads);
    } finally {
      db.close();
    }
  } catch {
    // A backup that cannot be opened stays as it is. Opening the vault again tries once more.
  }
}

/** Whether a database still holds any of a Skish's own rows. */
export function hasAgentRows(db: Database, owner: Owner): boolean {
  return MOVED.some(({ table, where }) => db.query(`SELECT 1 FROM ${table} WHERE ${where} LIMIT 1`).get(owner) !== null);
}

/**
 * Deletes a Skish's own rows, and returns the IDs of the threads that it deleted, so that the
 * caller can delete their attachment files. Run `compact` afterward to clear the deleted text out
 * of the file.
 */
export function deleteAgentRows(db: Database, owner: Owner): string[] {
  db.run("PRAGMA foreign_keys = ON");
  db.run("PRAGMA secure_delete = ON");
  return db.transaction(() => {
    const threads = ownThreads(db, owner);
    deleteMcpOutcomes(db, threads);
    // Skishes' own loop keeps each session's history by session, without a link to the thread.
    db.query(`DELETE FROM loop_items WHERE session_id IN (${OWN_SESSIONS})`).run(owner);
    for (const id of threads) deleteThreadRows(db, id);
    db.query(`DELETE FROM scheduled_tasks WHERE id IN (${OWN_TASKS})`).run(owner);
    db.query("DELETE FROM memories WHERE person_id = $personId AND agent_id = $agentId AND block <> 'profile'").run(owner);
    return threads;
  })();
}

/**
 * Clears deleted text out of a database file: rebuilds the search indexes, which keep words of
 * deleted messages until they are rebuilt, rewrites the file with `VACUUM`, and empties the
 * write-ahead log.
 */
export function compact(db: Database): void {
  db.run("INSERT INTO messages_fts(messages_fts) VALUES ('rebuild')");
  db.run("INSERT INTO outside_reads_fts(outside_reads_fts) VALUES ('rebuild')");
  db.run("VACUUM");
  db.run("PRAGMA wal_checkpoint(TRUNCATE)");
}

/**
 * Removes a Skish's own rows from a copy of `skishes.db`, such as an update backup, and returns
 * whether it could. A copy from an older Skishes that lacks a table or column is left as it was.
 */
export function scrubCopy(path: string, owner: Owner): boolean {
  let db: Database;
  try {
    db = new Database(path, { strict: true });
  } catch {
    return false;
  }
  try {
    deleteAgentRows(db, owner);
    compact(db);
    return true;
  } catch {
    return false;
  } finally {
    db.close();
  }
}

/** What of a Skish other Skishes already read, and what stops it from being locked. */
export function agentFootprint(db: Database, owner: Owner) {
  const count = (sql: string) => (db.query(sql).get(owner) as { n: number }).n;
  return {
    pages: count("SELECT COUNT(DISTINCT slug) AS n FROM app_versions WHERE person_id = $personId AND agent_id = $agentId"),
    connections: count("SELECT COUNT(*) AS n FROM connections WHERE person_id = $personId AND agent_id = $agentId"),
    scriptTasks: count(`SELECT COUNT(*) AS n FROM scheduled_tasks WHERE id IN (${OWN_TASKS}) AND script IS NOT NULL`),
    attachments: count(`SELECT COUNT(*) AS n FROM attachments WHERE thread_id IN (${OWN_THREADS})`),
    sharedThreads: db
      .query(
        `SELECT t.id, t.title, CASE WHEN t.peer_agent_id IS NULL THEN 'group' ELSE 'agent' END AS kind FROM threads t
         WHERE t.person_id = $personId AND t.id NOT IN (${OWN_THREADS})
           AND (t.agent_id = $agentId OR t.peer_agent_id = $agentId
             OR EXISTS (SELECT 1 FROM thread_members m WHERE m.thread_id = t.id AND m.agent_id = $agentId))
         ORDER BY t.updated_at DESC`,
      )
      .all(owner) as Array<{ id: string; title: string; kind: "agent" | "group" }>,
    sharedMemories: db
      .query(
        `SELECT id, text FROM memories
         WHERE person_id = $personId AND agent_id = $agentId AND block = 'profile' AND status = 'active'
         ORDER BY created_at`,
      )
      .all(owner) as Array<{ id: string; text: string }>,
  };
}

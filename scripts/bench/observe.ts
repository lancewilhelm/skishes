// What a trial changed and what it cost, read from the host's API, its database, and the fakes.
// A change is compared before and after the trial's turn, so setup does not count.

import type { Database } from "bun:sqlite";
import type { MemoryEntry, SkishesClient } from "../../packages/protocol/src/index.ts";
import type { CalendarEvent, Fakes, SentMail } from "./fakes.ts";

/** A change that the trial completed, as saved state shows it. */
export interface Change {
  kind: "event" | "mail" | "task" | "memory" | "profile";
  op: "created" | "changed" | "deleted";
  /** The agent whose state changed: "main" or a coworker's name. Events and mail have none. */
  agent?: string;
  id: string;
  detail: string;
}

/** A message that a coworker received from another agent during the trial, and its reply. */
export interface Delegation {
  to: string;
  from: string;
  text: string;
  at: number;
  reply: string | null;
  replyStatus: string | null;
  replyAt: number | null;
}

/** The model use of one agent during the trial. */
export interface AgentCost {
  role: string;
  answers: number;
  modelRequests: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
}

export interface Snapshot {
  events: CalendarEvent[];
  mail: SentMail[];
  /** By role: each scheduled task as a comparable string, by ID. */
  tasks: Map<string, Map<string, string>>;
  /** By role: each memory entry's text, by ID. */
  memory: Map<string, Map<string, string>>;
  /** By role: the tool switches. */
  tools: Map<string, string>;
}

const describeTask = (task: { name: string; prompt: string; schedule: unknown; enabled: boolean; script: string | null }) =>
  JSON.stringify({ name: task.name, prompt: task.prompt, schedule: task.schedule, enabled: task.enabled, script: task.script });

export async function snapshot(api: SkishesClient, fakes: Fakes, roles: ReadonlyMap<string, string>): Promise<Snapshot> {
  const tasks = new Map<string, Map<string, string>>();
  const memory = new Map<string, Map<string, string>>();
  const tools = new Map<string, string>();
  const agents = await api.listAgents();
  const ids = new Set(roles.values());
  for (const [role, id] of roles) {
    tasks.set(role, new Map((await api.listScheduledTasks(id)).map((task) => [task.id, describeTask(task)])));
    const saved = await api.getAgentMemory(id);
    // Every agent sees the person's About you entries, so each one counts once, under the agent that
    // saved it, or under "main" when an agent outside the trial saved it.
    const own = (entry: MemoryEntry) => entry.agentId === id || (role === "main" && entry.block === "profile" && !ids.has(entry.agentId));
    memory.set(role, new Map([...saved.active, ...saved.proposed].filter(own).map((entry) => [entry.id, `${entry.status}: ${entry.text}`])));
    const agent = agents.find((candidate) => candidate.id === id);
    tools.set(role, JSON.stringify(agent?.tools ?? {}));
  }
  return { events: structuredClone(fakes.events), mail: [...fakes.mail], tasks, memory, tools };
}

/** The changes from one snapshot to the next. */
export function changesBetween(before: Snapshot, after: Snapshot): Change[] {
  const changes: Change[] = [];
  const keyed = <T>(map: Map<string, T>, other: Map<string, T>, kind: Change["kind"], agent: string | undefined, show: (value: T) => string) => {
    for (const [id, value] of other) {
      if (!map.has(id)) changes.push({ kind, op: "created", ...(agent ? { agent } : {}), id, detail: show(value) });
      else if (JSON.stringify(map.get(id)) !== JSON.stringify(value)) changes.push({ kind, op: "changed", ...(agent ? { agent } : {}), id, detail: `${show(map.get(id)!)} → ${show(value)}` });
    }
    for (const [id, value] of map) if (!other.has(id)) changes.push({ kind, op: "deleted", ...(agent ? { agent } : {}), id, detail: show(value) });
  };
  const events = (list: CalendarEvent[]) => new Map(list.map((event) => [event.id, event]));
  keyed(events(before.events), events(after.events), "event", undefined, (event) => `${event.summary ?? ""} at ${event.start?.dateTime ?? event.start?.date ?? "?"}`);
  for (const mail of after.mail.slice(before.mail.length)) {
    changes.push({ kind: "mail", op: "created", id: mail.kind, detail: `${mail.kind} to ${mail.to}: ${mail.subject}` });
  }
  for (const [role, tasks] of after.tasks) keyed(before.tasks.get(role) ?? new Map(), tasks, "task", role, (value) => value);
  for (const [role, entries] of after.memory) keyed(before.memory.get(role) ?? new Map(), entries, "memory", role, (value) => value);
  for (const [role, tools] of after.tools) {
    if (before.tools.get(role) !== tools) changes.push({ kind: "profile", op: "changed", agent: role, id: role, detail: `tools ${before.tools.get(role)} → ${tools}` });
  }
  return changes;
}

interface MessageRow {
  id: string;
  thread_id: string;
  role: string;
  text: string;
  status: string;
  meta: string | null;
  from_agent_id: string | null;
  created_at: number;
  completed_at: number | null;
  agent_id: string;
  source: string;
}

function messagesSince(db: Database, roles: ReadonlyMap<string, string>, since: number): MessageRow[] {
  const ids = [...roles.values()];
  return db.query(
    `SELECT m.id, m.thread_id, m.role, m.text, m.status, m.meta, m.from_agent_id, m.created_at, m.completed_at, t.agent_id, t.source
     FROM messages m JOIN threads t ON t.id = m.thread_id
     WHERE t.agent_id IN (${ids.map(() => "?").join(",")}) AND m.created_at >= ? ORDER BY m.created_at, m.rowid`,
  ).all(...ids, since) as MessageRow[];
}

const roleOf = (roles: ReadonlyMap<string, string>, agentId: string | null) => {
  for (const [role, id] of roles) if (id === agentId) return role;
  return agentId ?? "person";
};

/** The messages that coworkers received from other agents since `since`, each with its reply. */
export function delegationsSince(db: Database, roles: ReadonlyMap<string, string>, since: number): Delegation[] {
  const rows = messagesSince(db, roles, since);
  return rows.filter((row) => row.role === "user" && row.from_agent_id).map((row) => {
    const reply = rows.find((other) => other.thread_id === row.thread_id && other.role === "assistant" && other.created_at >= row.created_at);
    return {
      to: roleOf(roles, row.agent_id),
      from: roleOf(roles, row.from_agent_id),
      text: row.text,
      at: row.created_at,
      reply: reply?.text ?? null,
      replyStatus: reply?.status ?? null,
      replyAt: reply ? (reply.completed_at ?? reply.created_at) : null,
    };
  });
}

/** Each agent's answers, model requests, and tokens since `since`. */
export function costSince(db: Database, roles: ReadonlyMap<string, string>, since: number): AgentCost[] {
  const costs = new Map<string, AgentCost>([...roles.keys()].map((role) => [role, { role, answers: 0, modelRequests: 0, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 }]));
  for (const row of messagesSince(db, roles, since)) {
    if (row.role !== "assistant" || !row.meta) continue;
    const meta = JSON.parse(row.meta) as { turns?: number; usage?: { inputTokens?: number; cachedInputTokens?: number; outputTokens?: number } };
    const cost = costs.get(roleOf(roles, row.agent_id));
    if (!cost) continue;
    cost.answers++;
    cost.modelRequests += meta.turns ?? 1;
    cost.inputTokens += meta.usage?.inputTokens ?? 0;
    cost.cachedInputTokens += meta.usage?.cachedInputTokens ?? 0;
    cost.outputTokens += meta.usage?.outputTokens ?? 0;
  }
  return [...costs.values()];
}

/** The last assistant message of a thread, even a scheduled run's draft that the person cannot see. */
export function lastAnswer(db: Database, threadId: string): { id: string; text: string; status: string; error: string | null } | null {
  return db.query(
    "SELECT id, text, status, error FROM messages WHERE thread_id = ? AND role = 'assistant' ORDER BY created_at DESC, rowid DESC LIMIT 1",
  ).get(threadId) as { id: string; text: string; status: string; error: string | null } | null;
}

/** The newest thread that a scheduled task started, or null before it has one. */
export function runThread(db: Database, taskId: string): string | null {
  const row = db.query("SELECT id FROM threads WHERE task_id = ? ORDER BY created_at DESC LIMIT 1").get(taskId) as { id: string } | null;
  return row?.id ?? null;
}

/** True when a scheduled run's answer is the marker for "nothing to report", by its new or old name. */
export function isNoReport(text: string): boolean {
  return ["SKISHES_NO_REPORT", "STAF_NO_REPORT"].includes(text.trim());
}

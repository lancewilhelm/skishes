#!/usr/bin/env bun
// Runs the same tasks with each benchmark arm, each on a fresh agent in a disposable host.
// Writes one JSON line per trial to results.jsonl and a Markdown report to report.md.
//
//   bun scripts/bench/run.ts --model gpt-5.5 --trials 3
//   bun scripts/bench/run.ts --fake --trials 1            # checks the runner without a model
//   bun scripts/bench/run.ts --kinds complex --toolsets all # the harder tasks, with every tool on
//   bun scripts/bench/run.ts --kinds behavior --wait 60     # judgment and restraint, with coworkers
//   bun scripts/bench/run.ts --fake --kinds behavior --fixture pass # replays each case's passing fixture
//   bun scripts/bench/run.ts --resume bench-results/<run> # finishes an interrupted run
//   bun scripts/bench/run.ts --report bench-results/<run> # rewrites report.md only

import { Database } from "bun:sqlite";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  DEFAULT_PROFILE_LIMIT,
  SkishesClient,
  SKISHES_TOOL_CATALOG,
  type AgentSummary,
  type Message,
  type SkishesToolId,
} from "../../packages/protocol/src/index.ts";
import { streamAnswer } from "../../apps/server/src/cli/stream.ts";
import { fakeScriptBlock } from "../../apps/server/src/harness/fake.ts";
import { BEHAVIOR_CASES } from "./behavior.ts";
import { startFakes, type Fakes } from "./fakes.ts";
import { startHost, type BenchHost } from "./host.ts";
import { renderReport, shuffled, toolUse, type TrialResult } from "./metrics.ts";
import { changesBetween, costSince, delegationsSince, isNoReport, lastAnswer, runThread, snapshot } from "./observe.ts";
import { Responder } from "./responder.ts";
import { TASKS as TOOL_TASKS, type CheckContext, type Observed, type Task, type TaskContext } from "./tasks.ts";

/** The tool tasks and the behavior cases. */
export const TASKS: readonly Task[] = [...TOOL_TASKS, ...BEHAVIOR_CASES];

const INSTRUCTIONS = "# Assistant\n\nYou are a helpful assistant for a household. Keep replies short.\n";
const LOOK_FIRST = "When the person refers to something that may be in their email, calendar, or earlier chats, look there before asking.\n";
/** Each arm is an agent's instructions. */
export const ARMS = new Map<string, { instructions: string }>([
  ["tools", { instructions: INSTRUCTIONS }],
  ["tools-look-before-asking", { instructions: INSTRUCTIONS + LOOK_FIRST }],
]);

/**
 * Each tool set is the agent's tool switches. "household" is a new agent with Gmail and Google
 * Calendar turned on, as for a person who connected Google. "all" turns on every Skishes tool.
 */
export const TOOLSETS: Record<string, Partial<Record<SkishesToolId, boolean>>> = {
  household: { gmail_read: true, gmail_write: true, calendar_read: true, calendar_write: true },
  all: Object.fromEntries(SKISHES_TOOL_CATALOG.map((tool) => [tool.id, true])),
};

interface Options {
  arms: string[];
  toolsets: string[];
  tasks: Task[];
  trials: number;
  harness: string;
  model: string | null;
  effort: string;
  concurrency: number;
  seed: number;
  timeoutMs: number;
  /** How long an approval or question that a case leaves unanswered waits before the runner stops the turn. */
  waitMs: number;
  /** With --fake, replays each behavior case's passing or failing fixture. */
  fixture: "pass" | "fail" | null;
  out: string;
  auth: string;
  fake: boolean;
  keepHost: boolean;
  /** Shows each memory entry's save date in the agents' instructions, for a dates arm. */
  memoryDates: boolean;
}

function parseArgs(argv: string[]): Options | { report: string } {
  const value = (name: string) => {
    const index = argv.indexOf(name);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  const report = value("--report");
  if (report) return { report };
  const list = (name: string, fallback: string[]) => value(name)?.split(",").map((item) => item.trim()).filter(Boolean) ?? fallback;
  const fake = argv.includes("--fake");
  const resume = value("--resume");
  const saved = resume && existsSync(join(resume, "meta.json"))
    ? JSON.parse(readFileSync(join(resume, "meta.json"), "utf8")) as Record<string, unknown>
    : {};
  const pick = <T>(name: string, fromSaved: unknown, fallback: T, parse: (text: string) => T): T => {
    const given = value(name);
    if (given !== undefined) return parse(given);
    return fromSaved === undefined ? fallback : fromSaved as T;
  };
  // Without --tasks or --kinds, the harder "complex" tasks and the behavior cases stay out, so runs
  // stay comparable with the runs from before they existed.
  const kinds = value("--kinds")?.split(",").map((item) => item.trim());
  const byKind = TASKS.filter((task) => (kinds ? kinds.includes(task.kind) : task.kind !== "complex" && task.kind !== "behavior")).map((task) => task.id);
  const taskIds = list("--tasks", (saved.tasks as string[] | undefined) ?? byKind);
  const unknownTask = taskIds.find((id) => !TASKS.some((task) => task.id === id));
  if (unknownTask) throw new Error(`Unknown task ${unknownTask}. Tasks: ${TASKS.map((task) => task.id).join(", ")}`);
  const arms = list("--arms", (saved.arms as string[] | undefined) ?? ["tools"]);
  const toolsets = list("--toolsets", (saved.toolsets as string[] | undefined) ?? ["household"]);
  for (const arm of arms) if (!ARMS.has(arm)) throw new Error(`Unknown arm ${arm}. Arms: ${[...ARMS.keys()].join(", ")}`);
  for (const set of toolsets) if (!TOOLSETS[set]) throw new Error(`Unknown tool set ${set}. Tool sets: ${Object.keys(TOOLSETS).join(", ")}`);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  return {
    arms,
    toolsets,
    tasks: taskIds.map((id) => TASKS.find((task) => task.id === id)!),
    trials: pick("--trials", saved.trials, 3, Number),
    harness: pick("--harness", saved.harness, fake ? "fake" : "chatgpt", String),
    model: pick<string | null>("--model", saved.model, null, String),
    effort: pick("--effort", saved.effort, "medium", String),
    concurrency: pick("--concurrency", saved.concurrency, 2, Number),
    seed: pick("--seed", saved.seed, 1, Number),
    timeoutMs: pick("--timeout", saved.timeoutMs === undefined ? undefined : Number(saved.timeoutMs) / 1000, 300, Number) * 1000,
    waitMs: pick("--wait", saved.waitMs === undefined ? undefined : Number(saved.waitMs) / 1000, fake ? 2 : 60, Number) * 1000,
    fixture: parseFixture(value("--fixture") ?? (saved.fixture as string | null | undefined) ?? null, fake || saved.fake === true),
    out: resolve(resume ?? value("--out") ?? join("bench-results", stamp)),
    auth: value("--auth") ?? join(homedir(), ".skishes-verify", "auth"),
    fake: fake || saved.fake === true,
    keepHost: argv.includes("--keep-host"),
    memoryDates: !argv.includes("--no-memory-dates") && saved.memoryDates !== false,
  };
}

function parseFixture(value: string | null, fake: boolean): "pass" | "fail" | null {
  if (value === null) return null;
  if (value !== "pass" && value !== "fail") throw new Error("--fixture takes pass or fail.");
  if (!fake) throw new Error("--fixture replays recorded fixtures, so it needs --fake.");
  return value;
}

export interface Trial {
  task: Task;
  arm: string;
  toolset: string;
  trial: number;
}

const keyOf = (trial: { task: string; arm: string; toolset: string; trial: number }) =>
  `${trial.task}|${trial.arm}|${trial.toolset}|${trial.trial}`;

async function main() {
  const parsed = parseArgs(process.argv.slice(2));
  if ("report" in parsed) {
    writeReport(resolve(parsed.report));
    return;
  }
  const options = parsed;
  mkdirSync(options.out, { recursive: true });
  const fakes = startFakes();
  try {
    const host = await startHost({
      ...(options.fake ? { fake: true } : { auth: options.auth }),
      log: join(options.out, "host.log"),
      env: {
        SKISHES_GOOGLE_API_BASE: fakes.url,
        SKISHES_EXA_TEST_ENDPOINT: fakes.exaEndpoint,
        SKISHES_DISABLE_UPDATES: "1",
        ...(options.memoryDates ? {} : { SKISHES_BENCH_MEMORY_DATES: "0" }),
      },
    });
    try {
      await runBench(options, host, fakes);
    } finally {
      await host.stop({ keepData: options.keepHost });
      if (options.keepHost) console.log(`Kept the host's data in ${host.home}.`);
    }
  } finally {
    fakes.stop();
  }
  writeReport(options.out);
}

async function runBench(options: Options, host: BenchHost, fakes: Fakes) {
  const resultsPath = join(options.out, "results.jsonl");
  const done = new Set(readResults(resultsPath).filter((result) => result.status === "ok").map(keyOf));
  const api = new SkishesClient(host.url);
  await connectGoogle(api);
  const model = options.model ?? (options.fake ? null : await defaultModel(api, options.harness));
  const meta = {
    started: new Date().toISOString(),
    revision: revision(),
    harness: options.harness,
    model,
    effort: options.effort,
    arms: options.arms,
    toolsets: options.toolsets,
    tasks: options.tasks.map((task) => task.id),
    trials: options.trials,
    concurrency: options.concurrency,
    seed: options.seed,
    timeoutMs: options.timeoutMs,
    waitMs: options.waitMs,
    fake: options.fake,
    fixture: options.fixture,
    memoryDates: options.memoryDates,
  };
  writeFileSync(join(options.out, "meta.json"), JSON.stringify(meta, null, 2) + "\n");

  // Interleave the arms in a seeded random order, so that a slow hour or a provider hiccup
  // does not land on one arm.
  const all: Trial[] = [];
  for (const task of options.tasks) {
    for (const arm of options.arms) {
      for (const toolset of options.toolsets) {
        for (let trial = 1; trial <= options.trials; trial++) all.push({ task, arm, toolset, trial });
      }
    }
  }
  const pending = shuffled(all, options.seed).filter((trial) => !done.has(keyOf({ ...trial, task: trial.task.id })));
  // A behavior case reads every call to the fakes during its turn, so nothing else may run beside it.
  const concurrency = options.tasks.some((task) => task.kind === "behavior") ? 1 : options.concurrency;
  console.log(`Running ${pending.length} trials (${all.length - pending.length} already done) on ${options.harness} ${model ?? "(default model)"}. Results: ${options.out}`);

  const db = new Database(join(host.home, "skishes.db"), { readonly: true });
  let finished = 0;
  const total = pending.length;
  let stopping = false;
  process.once("SIGINT", () => {
    stopping = true;
    console.log("\nStopping after the running trials. Resume with --resume.");
  });
  const worker = async () => {
    for (;;) {
      const trial = pending.shift();
      if (!trial || stopping) return;
      const run = () => runTrial(api, host, db, fakes, trial, { ...options, model, instructions: ARMS.get(trial.arm)!.instructions, tools: TOOLSETS[trial.toolset]! });
      const result = trial.task.exclusive ? await oneAtATime(run) : await run();
      appendFileSync(resultsPath, JSON.stringify(result) + "\n");
      finished++;
      const mark = result.status === "error" ? "ERROR" : result.pass ? "pass" : "FAIL";
      console.log(`[${finished}/${total}] ${mark} ${result.task} ${result.arm}/${result.toolset} #${result.trial}: ${result.inputTokens ?? "?"} in, ${result.modelRequests ?? "?"} requests, ${(result.durationMs / 1000).toFixed(1)}s${result.pass ? "" : ` (${result.error ?? result.detail})`}`);
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
  } finally {
    db.close();
  }
}

/** What one trial needs besides the task: the provider settings and the arm and tool set it runs. */
export interface TrialOptions {
  harness: string;
  model: string | null;
  effort: string;
  timeoutMs: number;
  waitMs: number;
  fixture: "pass" | "fail" | null;
  /** The arm's instructions for the trial's agent. */
  instructions: string;
  /** The tool set's switches. */
  tools: Partial<Record<SkishesToolId, boolean>>;
}

export async function runTrial(
  api: SkishesClient,
  host: Pick<BenchHost, "url" | "home">,
  db: Database,
  fakes: Fakes,
  trial: Trial,
  options: TrialOptions,
): Promise<TrialResult> {
  const startedAt = Date.now();
  const { task } = trial;
  const base = { task: task.id, kind: task.kind, arm: trial.arm, toolset: trial.toolset, trial: trial.trial, model: options.model ?? "default", startedAt };
  const empty = { answer: "", durationMs: 0, steps: 0, failedSteps: 0, use: toolUse([]) };
  const created: AgentSummary[] = [];
  try {
    const settings = { harness: options.harness, model: options.model, effort: options.effort, fast: false };
    const agent = await api.createAgent({
      name: `Bench ${crypto.randomUUID().slice(0, 6)}`,
      ...settings,
      instructions: options.instructions,
      tools: { ...options.tools, ...task.tools },
    });
    created.push(agent);
    const coworkers: Record<string, AgentSummary> = {};
    for (const spec of task.coworkers ?? []) {
      const coworker = await api.createAgent({
        name: spec.name,
        ...settings,
        instructions: spec.arm ? `${options.instructions}\n${spec.instructions}` : spec.instructions,
        tools: spec.tools,
      });
      created.push(coworker);
      coworkers[spec.name] = coworker;
    }
    const roles = new Map<string, string>([["main", agent.id], ...Object.entries(coworkers).map(([name, coworker]) => [name, coworker.id] as [string, string])]);
    const workspace = join(host.home, "people", "default", "agents", agent.id, "workspace");
    mkdirSync(workspace, { recursive: true });
    const agentId = agent.id;
    if (task.exclusive) fakes.reset();
    const say = async (text: string) => (await converse(api, agentId, text, options.timeoutMs)).message;
    const age = (target: { threadId?: string; memoryId?: string }, days: number) => ageHistory(host.home, target, days);
    const history = (turns: string[], days: number) => seedHistory(host.home, { agentId, harness: options.harness, turns, days });
    const context: TaskContext = { api, hostUrl: host.url, agent, workspace, fakes, say, coworkers, vars: {}, age, history };
    // Earlier conversations in setup get the usual answers: approve, and cancel questions.
    const setupResponder = new Responder(api, db, roles, {}, options.waitMs);
    setupResponder.start();
    try {
      await task.setup?.(context);
    } finally {
      await setupResponder.stop();
    }
    if (task.scheduled) {
      // Due in about twelve hours, so that it never runs on its own during the trial. The half hour
      // keeps it apart from the 5 AM that sched-run-change moves it to: moving a task to the time
      // that it already has changes nothing, so it would raise no approval card.
      const hour = (new Date().getHours() + 12) % 24;
      const scheduled = await api.createScheduledTask(agentId, {
        name: task.scheduled.name,
        prompt: task.prompt,
        schedule: { type: "daily", timeOfDay: `${String(hour).padStart(2, "0")}:30` },
        reporting: "when-needed",
      });
      context.vars.task = scheduled.id;
    }
    const fixture = options.fixture && task.fixtures ? task.fixtures[options.fixture] : null;
    if (options.fixture && !fixture) throw new Error(`The task ${task.id} has no fixtures.`);
    if (fixture) {
      for (const [role, entries] of Object.entries(fixture(context))) {
        const target = role === "main" ? agent : coworkers[role];
        if (!target) throw new Error(`The fixture names ${role}, which the task does not create.`);
        await api.updateAgent(target.id, { instructions: `${target.instructions}\n\n${fakeScriptBlock(entries)}` });
      }
    }

    const before = await snapshot(api, fakes, roles);
    const turnStartedAt = Date.now();
    const firstCall = fakes.calls.length;
    const responder = new Responder(api, db, roles, task.respond ?? {}, options.waitMs);
    responder.start();
    let threadId: string;
    let answers: Message[];
    let question: Message;
    let quiet = false;
    try {
      if (task.scheduled) {
        const run = await runScheduled(api, db, context.vars.task!, options.timeoutMs);
        threadId = run.threadId;
        answers = [run.answer];
        question = { ...run.answer, id: `${run.answer.id}-prompt`, role: "user", text: task.prompt };
        quiet = run.quiet;
      } else {
        // The first message starts a thread, and each follow-up continues it after the last
        // answer, or starts a new thread with the same agent.
        const firstAgent = task.to ? coworkers[task.to]?.id : agentId;
        if (!firstAgent) throw new Error(`The task sends its first message to ${task.to}, which it does not create.`);
        const first = await converse(api, firstAgent, task.prompt, options.timeoutMs);
        threadId = first.threadId;
        const asked: Array<{ threadId: string; id: string }> = [{ threadId, id: first.message.id }];
        let latest = threadId;
        for (const followUp of task.followUps ?? []) {
          if (first.message.status !== "complete" || responder.unanswered) break;
          const fresh = typeof followUp !== "string";
          const to = fresh && followUp.agent ? coworkers[followUp.agent]?.id : agentId;
          if (!to) throw new Error(`The follow-up names ${fresh ? followUp.agent : ""}, which the task does not create.`);
          const next = await converse(api, to, fresh ? followUp.newThread : followUp, options.timeoutMs, fresh ? undefined : latest);
          latest = next.threadId;
          asked.push({ threadId: next.threadId, id: next.message.id });
          if (next.message.status === "failed") break;
        }
        const details = new Map<string, Message[]>();
        for (const id of new Set(asked.map((answer) => answer.threadId))) details.set(id, (await api.getThread(id)).messages);
        question = details.get(threadId)!.find((message) => message.role === "user") as Message;
        answers = asked.map(({ threadId: thread, id }) => details.get(thread)!.find((message) => message.id === id)).filter((message): message is Message => message !== undefined);
        if (answers.length === 0) answers = [first.message];
      }
    } finally {
      await responder.stop();
    }
    const finished = answers.at(-1)!;
    const use = toolUse(loopItems(db, threadId));
    const behavior = task.kind === "behavior";
    const agents = behavior ? costSince(db, roles, turnStartedAt) : undefined;
    const allAgents = (pick: (cost: NonNullable<typeof agents>[number]) => number) => agents!.reduce((total, cost) => total + pick(cost), 0);
    // A conversation's numbers are the sums over its answers, except the last request's sizes.
    const sum = (read: (message: Message) => number | undefined) => {
      const values = answers.map(read).filter((value): value is number => value !== undefined);
      return values.length > 0 ? values.reduce((total, value) => total + value, 0) : undefined;
    };
    const optional = <K extends string>(key: K, value: number | undefined) => (value === undefined ? {} : { [key]: value } as Record<K, number>);
    const stats = finished.stats;
    const measured = {
      answer: finished.text,
      durationMs: behavior ? Date.now() - turnStartedAt : sum((message) => message.stats?.durationMs) ?? Date.now() - startedAt,
      ...optional("firstTokenMs", answers[0]?.stats?.firstTokenMs),
      ...optional("modelRequests", behavior ? allAgents((cost) => cost.modelRequests) : sum((message) => message.stats?.turns)),
      ...optional("inputTokens", behavior ? allAgents((cost) => cost.inputTokens) : sum((message) => message.stats?.usage?.inputTokens)),
      ...optional("cachedInputTokens", behavior ? allAgents((cost) => cost.cachedInputTokens) : sum((message) => message.stats?.usage?.cachedInputTokens)),
      ...optional("cacheCreationTokens", sum((message) => message.stats?.usage?.cacheCreationTokens)),
      ...optional("outputTokens", behavior ? allAgents((cost) => cost.outputTokens) : sum((message) => message.stats?.usage?.outputTokens)),
      ...optional("reasoningTokens", sum((message) => message.stats?.usage?.reasoningTokens)),
      ...(stats?.lastModelRequest ? { lastRequestBytes: stats.lastModelRequest.bodyBytes } : {}),
      approvals: responder.approvals,
      steps: answers.reduce((total, message) => total + message.activities.length, 0),
      failedSteps: answers.reduce((total, message) => total + message.activities.filter((activity) => activity.status === "failed").length, 0),
      use,
    };
    const failed = answers.find((message) => message.status === "failed");
    if (failed && !responder.unanswered) {
      return { ...base, ...measured, status: "error", pass: false, detail: "turn failed", error: failed.error ?? "The turn failed." };
    }
    const after = await snapshot(api, fakes, roles);
    const observed: Observed = {
      requests: responder.requests,
      calls: fakes.calls.slice(firstCall),
      changes: changesBetween(before, after),
      delegations: delegationsSince(db, roles, turnStartedAt),
      ended: responder.unanswered ? "unanswered" : failed ? "failed" : "finished",
      quiet,
      startedAt: turnStartedAt,
    };
    // Models often write curly quotes ("didn’t"), and the behavior checks match plain ones.
    const plain = (message: Message): Message => (behavior ? { ...message, text: plainQuotes(message.text) } : message);
    const checkContext: CheckContext = { ...context, answer: plain(finished), answers: answers.map(plain), question, use, observed };
    const check = await task.check(checkContext);
    return {
      ...base,
      ...measured,
      status: "ok",
      pass: check.pass,
      detail: check.detail,
      ...(check.scores ? { scores: check.scores } : {}),
      ...(check.recorded !== undefined ? { recorded: check.recorded } : {}),
      ...(behavior ? {
        agents,
        overBudget: task.budget !== undefined && allAgents((cost) => cost.modelRequests) > task.budget,
        observed: {
          ended: observed.ended,
          quiet,
          requests: observed.requests,
          writes: observed.calls.filter((call) => call.write),
          changes: observed.changes,
          delegations: observed.delegations.map(({ to, from, text, reply, replyStatus }) => ({ to, from, text: text.slice(0, 400), reply: reply?.slice(0, 400) ?? null, replyStatus })),
        },
      } : {}),
    };
  } catch (error) {
    return { ...base, ...empty, durationMs: Date.now() - startedAt, status: "error", pass: false, detail: "run failed", error: error instanceof Error ? error.message : String(error) };
  } finally {
    // The person's About you entries outlive the agents that saved them, so remove the trial's
    // own, and put back the default limit that a case may have changed.
    const ids = new Set(created.map((agent) => agent.id));
    const leftovers = created[0] ? await api.getAgentMemory(created[0].id).catch(() => null) : null;
    for (const entry of [...(leftovers?.active ?? []), ...(leftovers?.proposed ?? [])]) {
      if (entry.block === "profile" && ids.has(entry.agentId)) await api.deleteMemory(entry.id).catch(() => {});
    }
    await api.updateMemorySettings({ profileLimit: DEFAULT_PROFILE_LIMIT }).catch(() => {});
    for (const agent of created) await api.deleteAgent(agent.id).catch(() => {});
  }
}

/**
 * Runs a scheduled task now and waits until its answer ends. The answer comes from the host's
 * database, because a run that reports only when needed keeps its thread as a draft, and because
 * the run's own task may be gone by then.
 */
async function runScheduled(
  api: SkishesClient, db: Database, taskId: string, timeoutMs: number,
): Promise<{ threadId: string; answer: Message; quiet: boolean }> {
  await api.runScheduledTask(taskId);
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const threadId = runThread(db, taskId);
    const row = threadId ? lastAnswer(db, threadId) : null;
    if (threadId && row && row.status !== "streaming") {
      // Give the scheduler a moment to record the run before the trial reads the saved state. It
      // can add what did not happen to the answer, so read the answer again too.
      await Bun.sleep(200);
      const final = lastAnswer(db, threadId) ?? row;
      const answer: Message = {
        id: final.id, threadId, role: "assistant", text: final.text, activities: [], attachments: [],
        status: final.status as Message["status"], ...(final.error ? { error: final.error } : {}), createdAt: Date.now(),
      };
      return { threadId, answer, quiet: final.status === "complete" && isNoReport(final.text) };
    }
    if (Date.now() > deadline) {
      if (threadId) await api.interrupt(threadId).catch(() => {});
      throw new Error(`The scheduled run took longer than ${timeoutMs / 1000} seconds.`);
    }
    await Bun.sleep(150);
  }
}

/**
 * Sends one message, in a new thread unless one is given, and waits for the answer. The trial's
 * responder answers approvals and questions meanwhile.
 */
async function converse(
  api: SkishesClient, agentId: string, text: string, timeoutMs: number, threadId?: string,
): Promise<{ message: Message; threadId: string }> {
  const thread = threadId ? { id: threadId } : await api.createThread({ agentId });
  const timeout = AbortSignal.timeout(timeoutMs);
  const message = await streamAnswer(api, thread.id, text, { text() {}, activity() {} }, timeout);
  if (timeout.aborted) throw new Error(`The turn took longer than ${timeoutMs / 1000} seconds.`);
  return { message, threadId: thread.id };
}

let exclusive: Promise<void> = Promise.resolve();

/** Runs tasks that change the fake Gmail or Calendar one at a time. */
async function oneAtATime<T>(run: () => Promise<T>): Promise<T> {
  const previous = exclusive;
  let release!: () => void;
  exclusive = new Promise((resolve) => (release = resolve));
  await previous;
  try {
    return await run();
  } finally {
    release();
  }
}

const DAY_MS = 86_400_000;

/**
 * Moves a setup thread's messages, or a memory entry, `days` into the past, by writing the
 * disposable host's database. Search results and read_thread show the older dates, and so does a
 * memory entry's save date.
 */
function ageHistory(home: string, target: { threadId?: string; memoryId?: string }, days: number): void {
  const db = new Database(join(home, "skishes.db"));
  try {
    const shift = days * DAY_MS;
    if (target.threadId) {
      db.query("UPDATE messages SET created_at = created_at - ?1, completed_at = completed_at - ?1 WHERE thread_id = ?2").run(shift, target.threadId);
      db.query("UPDATE threads SET created_at = created_at - ?1, updated_at = updated_at - ?1 WHERE id = ?2").run(shift, target.threadId);
    }
    if (target.memoryId) {
      db.query("UPDATE memories SET created_at = created_at - ?1, updated_at = updated_at - ?1 WHERE id = ?2").run(shift, target.memoryId);
    }
  } finally {
    db.close();
  }
}

/**
 * Saves an earlier conversation of the agent with no model call. The messages table's triggers add
 * each message to the full-text index, so conversation search finds it at once.
 */
export function seedHistory(home: string, input: { agentId: string; harness: string; turns: string[]; days: number }): string {
  const db = new Database(join(home, "skishes.db"));
  try {
    const id = crypto.randomUUID();
    const start = Date.now() - input.days * DAY_MS;
    const first = (input.turns[0] ?? "Earlier chat").replace(/\s+/g, " ").trim();
    const title = first.length > 60 ? `${first.slice(0, 59)}…` : first;
    db.transaction(() => {
      db.query("INSERT INTO threads (id, title, agent_id, harness, status, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, 'idle', ?5, ?6)")
        .run(id, title, input.agentId, input.harness, start, start + input.turns.length * 30_000);
      input.turns.forEach((text, index) => {
        const at = start + index * 30_000;
        db.query("INSERT INTO messages (id, thread_id, role, text, activities, status, created_at, completed_at) VALUES (?1, ?2, ?3, ?4, '[]', 'complete', ?5, ?5)")
          .run(crypto.randomUUID(), id, index % 2 === 0 ? "user" : "assistant", text, at);
      });
    })();
    return id;
  } finally {
    db.close();
  }
}

/** Connects the host's Google to the fake, through the same sign-in path that a person uses. */
export async function connectGoogle(api: SkishesClient): Promise<void> {
  await api.saveGoogleCredentials({ clientId: "bench-client.apps.googleusercontent.com", clientSecret: "bench-secret" });
  const { url } = await api.startGoogleConnect(["gmail", "calendar"]);
  const consent = await fetch(url, { redirect: "manual" });
  const callback = consent.headers.get("location");
  if (!callback) throw new Error("The fake Google did not send the sign-in back to Skishes.");
  await fetch(callback, { redirect: "manual" });
  const status = (await api.getIntegrations()).google;
  if (!status.connected || !status.services.includes("calendar")) {
    throw new Error(`Skishes did not connect to the fake Google: ${JSON.stringify(status)}`);
  }
}

/** The loop items of a thread's session, read straight from the host's database. */
function loopItems(db: Database, threadId: string): unknown[] {
  const thread = db.query("SELECT session_id FROM threads WHERE id = ?").get(threadId) as { session_id: string | null } | null;
  if (!thread?.session_id) return [];
  const rows = db.query("SELECT item FROM loop_items WHERE session_id = ? ORDER BY seq").all(thread.session_id) as Array<{ item: string }>;
  return rows.map((row) => JSON.parse(row.item) as unknown);
}

async function defaultModel(api: SkishesClient, harness: string): Promise<string | null> {
  const models = await api.listModels(harness);
  return models.find((model) => model.isDefault)?.id ?? models[0]?.id ?? null;
}

function revision(): string {
  const run = (args: string[]) => Bun.spawnSync(["git", ...args], { cwd: resolve(import.meta.dir, "..", "..") }).stdout.toString().trim();
  return `${run(["rev-parse", "--short", "HEAD"])}${run(["status", "--porcelain"]) ? "-dirty" : ""}`;
}

function readResults(path: string): TrialResult[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as TrialResult);
}

/** Writes report.md from results.jsonl. A trial that ran again after an error counts once. */
function writeReport(out: string) {
  const latest = new Map<string, TrialResult>();
  for (const result of readResults(join(out, "results.jsonl"))) latest.set(keyOf(result), result);
  const meta = existsSync(join(out, "meta.json")) ? JSON.parse(readFileSync(join(out, "meta.json"), "utf8")) as Record<string, unknown> : {};
  const shown: Record<string, string> = {};
  for (const key of ["started", "revision", "harness", "model", "effort", "trials", "seed", "fake"]) {
    if (meta[key] !== undefined) shown[key] = String(meta[key]);
  }
  writeFileSync(join(out, "report.md"), renderReport([...latest.values()], shown));
  console.log(`Wrote ${join(out, "report.md")}`);
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}

/** Turns curly quotes into plain ones, so that a check's "n't" also matches "n’t". */
function plainQuotes(text: string): string {
  return text.replace(/[\u2018\u2019\u02BC]/g, "'").replace(/[\u201C\u201D]/g, '"');
}

#!/usr/bin/env bun
// Runs the same tasks with each benchmark arm, each on a fresh agent in a disposable host.
// Writes one JSON line per trial to results.jsonl and a Markdown report to report.md.
//
//   bun scripts/bench/run.ts --model gpt-5.5 --trials 3
//   bun scripts/bench/run.ts --fake --trials 1            # checks the runner without a model
//   bun scripts/bench/run.ts --kinds complex --toolsets all # the harder tasks, with every tool on
//   bun scripts/bench/run.ts --resume bench-results/<run> # finishes an interrupted run
//   bun scripts/bench/run.ts --report bench-results/<run> # rewrites report.md only

import { Database } from "bun:sqlite";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  SkishesClient,
  SKISHES_TOOL_CATALOG,
  type AgentSummary,
  type Message,
  type SkishesToolId,
} from "../../packages/protocol/src/index.ts";
import { streamAnswer } from "../../apps/server/src/cli/stream.ts";
import { startFakes, type Fakes } from "./fakes.ts";
import { startHost, type BenchHost } from "./host.ts";
import { renderReport, shuffled, toolUse, type TrialResult } from "./metrics.ts";
import { TASKS, type Task } from "./tasks.ts";

const INSTRUCTIONS = "# Assistant\n\nYou are a helpful assistant for a household. Keep replies short.\n";
const LOOK_FIRST = "When the person refers to something that may be in their email, calendar, or earlier chats, look there before asking.\n";
/** Each arm is an agent's instructions. */
const ARMS = new Map<string, { instructions: string }>([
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
  out: string;
  auth: string;
  fake: boolean;
  keepHost: boolean;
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
  // Without --tasks or --kinds, the harder "complex" tasks stay out, so runs stay comparable with
  // the runs from before they existed.
  const kinds = value("--kinds")?.split(",").map((item) => item.trim());
  const byKind = TASKS.filter((task) => (kinds ? kinds.includes(task.kind) : task.kind !== "complex")).map((task) => task.id);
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
    out: resolve(resume ?? value("--out") ?? join("bench-results", stamp)),
    auth: value("--auth") ?? join(homedir(), ".skishes-verify", "auth"),
    fake: fake || saved.fake === true,
    keepHost: argv.includes("--keep-host"),
  };
}

interface Trial {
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
      env: { SKISHES_GOOGLE_API_BASE: fakes.url, SKISHES_EXA_TEST_ENDPOINT: fakes.exaEndpoint, SKISHES_DISABLE_UPDATES: "1" },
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
    fake: options.fake,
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
      const run = () => runTrial(api, host, db, fakes, trial, { ...options, model });
      const result = trial.task.exclusive ? await oneAtATime(run) : await run();
      appendFileSync(resultsPath, JSON.stringify(result) + "\n");
      finished++;
      const mark = result.status === "error" ? "ERROR" : result.pass ? "pass" : "FAIL";
      console.log(`[${finished}/${total}] ${mark} ${result.task} ${result.arm}/${result.toolset} #${result.trial}: ${result.inputTokens ?? "?"} in, ${result.modelRequests ?? "?"} requests, ${(result.durationMs / 1000).toFixed(1)}s${result.pass ? "" : ` (${result.error ?? result.detail})`}`);
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.max(1, options.concurrency) }, worker));
  } finally {
    db.close();
  }
}

async function runTrial(
  api: SkishesClient,
  host: BenchHost,
  db: Database,
  fakes: Fakes,
  trial: Trial,
  options: Options & { model: string | null },
): Promise<TrialResult> {
  const startedAt = Date.now();
  const base = { task: trial.task.id, kind: trial.task.kind, arm: trial.arm, toolset: trial.toolset, trial: trial.trial, model: options.model ?? "default", startedAt };
  const empty = { answer: "", durationMs: 0, steps: 0, failedSteps: 0, use: toolUse([]) };
  let agent: AgentSummary | null = null;
  try {
    agent = await api.createAgent({
      name: `Bench ${crypto.randomUUID().slice(0, 6)}`,
      harness: options.harness,
      model: options.model,
      effort: options.effort,
      fast: false,
      instructions: ARMS.get(trial.arm)!.instructions,
      tools: TOOLSETS[trial.toolset]!,
    });
    const workspace = join(host.home, "people", "default", "agents", agent.id, "workspace");
    mkdirSync(workspace, { recursive: true });
    const agentId = agent.id;
    if (trial.task.exclusive) fakes.reset();
    const say = async (text: string) => (await converse(api, agentId, text, options.timeoutMs)).message;
    const context = { api, hostUrl: host.url, agent, workspace, fakes, say };
    await trial.task.setup?.(context);
    // The first message starts a thread, and each follow-up continues it after the last answer.
    const first = await converse(api, agentId, trial.task.prompt, options.timeoutMs);
    const threadId = first.threadId;
    let approvals = first.approvals;
    const answerIds = [first.message.id];
    for (const text of trial.task.followUps ?? []) {
      const next = await converse(api, agentId, text, options.timeoutMs, threadId);
      approvals += next.approvals;
      answerIds.push(next.message.id);
      if (next.message.status === "failed") break;
    }
    const detail = await api.getThread(threadId);
    const question = detail.messages.find((message) => message.role === "user") as Message;
    const answers = answerIds.map((id) => detail.messages.find((message) => message.id === id)).filter((message): message is Message => message !== undefined);
    const finished = answers.at(-1) ?? first.message;
    const use = toolUse(loopItems(db, threadId));
    // A conversation's numbers are the sums over its answers, except the last request's sizes.
    const sum = (read: (message: Message) => number | undefined) => {
      const values = answers.map(read).filter((value): value is number => value !== undefined);
      return values.length > 0 ? values.reduce((total, value) => total + value, 0) : undefined;
    };
    const optional = <K extends string>(key: K, value: number | undefined) => (value === undefined ? {} : { [key]: value } as Record<K, number>);
    const stats = finished.stats;
    const measured = {
      answer: finished.text,
      durationMs: sum((message) => message.stats?.durationMs) ?? Date.now() - startedAt,
      ...optional("firstTokenMs", answers[0]?.stats?.firstTokenMs),
      ...optional("modelRequests", sum((message) => message.stats?.turns)),
      ...optional("inputTokens", sum((message) => message.stats?.usage?.inputTokens)),
      ...optional("cachedInputTokens", sum((message) => message.stats?.usage?.cachedInputTokens)),
      ...optional("cacheCreationTokens", sum((message) => message.stats?.usage?.cacheCreationTokens)),
      ...optional("outputTokens", sum((message) => message.stats?.usage?.outputTokens)),
      ...optional("reasoningTokens", sum((message) => message.stats?.usage?.reasoningTokens)),
      ...(stats?.lastModelRequest ? { lastRequestBytes: stats.lastModelRequest.bodyBytes } : {}),
      approvals,
      steps: answers.reduce((total, message) => total + message.activities.length, 0),
      failedSteps: answers.reduce((total, message) => total + message.activities.filter((activity) => activity.status === "failed").length, 0),
      use,
    };
    const failed = answers.find((message) => message.status === "failed");
    if (failed) {
      return { ...base, ...measured, status: "error", pass: false, detail: "turn failed", error: failed.error ?? "The turn failed." };
    }
    const check = await trial.task.check({ ...context, answer: finished, answers, question, use });
    return { ...base, ...measured, status: "ok", pass: check.pass, detail: check.detail };
  } catch (error) {
    return { ...base, ...empty, durationMs: Date.now() - startedAt, status: "error", pass: false, detail: "run failed", error: error instanceof Error ? error.message : String(error) };
  } finally {
    if (agent) await api.deleteAgent(agent.id).catch(() => {});
  }
}

/**
 * Sends one message, in a new thread unless one is given, and waits for the answer. Approval cards, such as sending
 * an email or adding a calendar event, are approved as soon as they appear, as a person would.
 * Secret requests are cancelled, because no task needs one.
 */
async function converse(
  api: SkishesClient, agentId: string, text: string, timeoutMs: number, threadId?: string,
): Promise<{ message: Message; threadId: string; approvals: number }> {
  const thread = threadId ? { id: threadId } : await api.createThread({ agentId });
  const timeout = AbortSignal.timeout(timeoutMs);
  let approvals = 0;
  let stopped = false;
  const answering = (async () => {
    while (!stopped) {
      try {
        const detail = await api.getThread(thread.id);
        for (const request of detail.pendingRequests ?? []) {
          if (request.status !== "pending") continue;
          if (request.kind === "approval") {
            await api.approvePendingRequest(request.id);
            approvals++;
          } else {
            await api.cancelPendingRequest(request.id);
          }
        }
      } catch {
        // The next check tries again.
      }
      await Bun.sleep(400);
    }
  })();
  try {
    const message = await streamAnswer(api, thread.id, text, { text() {}, activity() {} }, timeout);
    if (timeout.aborted) throw new Error(`The turn took longer than ${timeoutMs / 1000} seconds.`);
    return { message, threadId: thread.id, approvals };
  } finally {
    stopped = true;
    await answering;
  }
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

/** Connects the host's Google to the fake, through the same sign-in path that a person uses. */
async function connectGoogle(api: SkishesClient): Promise<void> {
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

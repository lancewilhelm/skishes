// Pure helpers for the agent benchmark: what one trial did, and how the trials compare.
// They have no I/O, so the tests can check them without a host or a model.

import type { FakeCall } from "./fakes.ts";
import type { AgentCost, Change, Delegation } from "./observe.ts";
import type { RecordedRequest } from "./responder.ts";

/** One scored dimension of a behavior case, such as restraint or verification. */
export interface Score {
  pass: boolean;
  detail: string;
}

export interface ToolUse {
  /** Function calls that the model made, by name, and Skishes tools that its commands ran with `skishes tool`. */
  calls: Record<string, number>;
  /** Tool results that report an error or a nonzero exit code. */
  failedResults: number;
  /** The start of up to three failed results, so that a failure can be read without the host's data. */
  failures?: string[];
  /** Each function call with the start of its arguments, up to 30, for the same reason. */
  trace?: string[];
}

/** Counts the tool use in one turn's saved loop items. */
export function toolUse(items: readonly unknown[]): ToolUse {
  const use: ToolUse = { calls: {}, failedResults: 0 };
  for (const raw of items) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    if (item.type === "function_call" && typeof item.name === "string") {
      use.calls[item.name] = (use.calls[item.name] ?? 0) + 1;
      if (item.name === "terminal" && typeof item.arguments === "string") {
        for (const name of commandTools(item.arguments)) use.calls[name] = (use.calls[name] ?? 0) + 1;
      }
      if (item.name === "use_tool" && typeof item.arguments === "string") {
        const name = routedTool(item.arguments);
        if (name) use.calls[name] = (use.calls[name] ?? 0) + 1;
      }
      if ((use.trace ??= []).length < 30) use.trace.push(`${item.name} ${typeof item.arguments === "string" ? item.arguments.slice(0, 200) : ""}`);
    } else if (item.type === "function_call_output" && typeof item.output === "string") {
      if (item.output.startsWith("Error:") || /\bExit code [1-9]\d*\b/.test(item.output)) {
        use.failedResults++;
        if ((use.failures ??= []).length < 3) use.failures.push(excerpt(item.output));
      }
    }
  }
  return use;
}

/** The tools that one terminal command runs with `skishes tool <name>`, leaving out `list` and `help`. */
function commandTools(rawArguments: string): string[] {
  let command: unknown;
  try {
    command = (JSON.parse(rawArguments) as { command?: unknown }).command;
  } catch {
    return [];
  }
  if (typeof command !== "string") return [];
  return [...command.matchAll(/\bskishes tool ([a-z0-9_]+)/g)].map((match) => match[1]!).filter((name) => name !== "list" && name !== "help");
}

/** The tool that a use_tool call runs, so a routed tool counts under its own name. */
function routedTool(rawArguments: string): string | undefined {
  try {
    const name = (JSON.parse(rawArguments) as { name?: unknown }).name;
    return typeof name === "string" && name ? name : undefined;
  } catch {
    return undefined;
  }
}

/** The start and end of a long output, since a terminal error is often at the end. */
function excerpt(text: string): string {
  return text.length <= 300 ? text : `${text.slice(0, 150)} … ${text.slice(-150)}`;
}

/** One trial's outcome, as the runner writes it to `results.jsonl`. */
export interface TrialResult {
  task: string;
  /** The task's kind: "none", "single", or "multi" tool calls. Older results lack it. */
  kind?: string;
  arm: string;
  toolset: string;
  trial: number;
  model: string;
  /** "ok" when the turn finished, whether or not the task passed. "error" when the run itself broke. */
  status: "ok" | "error";
  pass: boolean;
  detail: string;
  error?: string;
  answer: string;
  durationMs: number;
  firstTokenMs?: number;
  modelRequests?: number;
  inputTokens?: number;
  cachedInputTokens?: number;
  /** Input tokens written to the prompt cache. Anthropic charges more for these than for plain input. */
  cacheCreationTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
  /** Bytes of the last request: instructions, tool definitions, and conversation. */
  lastRequestBytes?: { instructions: number; tools: number; conversation: number; turnInput: number };
  /** Approval cards that the runner approved during the turn. */
  approvals?: number;
  steps: number;
  failedSteps: number;
  use: ToolUse;
  startedAt: number;
  /**
   * Behavior cases only: each dimension's result. For these cases, the token, request, and time
   * numbers above are sums over every agent in the trial, and `agents` splits them.
   */
  scores?: Record<string, Score>;
  /** Behavior cases that only record: what the agent did, such as "French". Such a trial always passes. */
  recorded?: string;
  /** Behavior cases only: the model use of each agent in the trial. */
  agents?: AgentCost[];
  /** Behavior cases only: true when the trial used more model requests than the case's budget. */
  overBudget?: boolean;
  /** Behavior cases only: what the runner saw, so that a result can be read without the host. */
  observed?: {
    ended: string;
    quiet: boolean;
    requests: RecordedRequest[];
    /** Google calls that asked for a change, including dropped and failed ones. */
    writes: FakeCall[];
    changes: Change[];
    delegations: Array<Pick<Delegation, "to" | "from" | "text" | "reply" | "replyStatus">>;
  };
}

interface Summary {
  arm: string;
  toolset: string;
  trials: number;
  errors: number;
  passRate: number;
  /** Share of tasks that passed in every trial. */
  passAll: number;
  inputTokens: Stat;
  uncachedInputTokens: Stat;
  cacheCreationTokens: Stat;
  outputTokens: Stat;
  modelRequests: Stat;
  durationMs: Stat;
  toolBytes: Stat;
  instructionBytes: Stat;
  toolCalls: number;
  failedResults: number;
}

interface Stat {
  mean: number;
  median: number;
  p90: number;
}

export function stat(values: readonly number[]): Stat {
  if (values.length === 0) return { mean: NaN, median: NaN, p90: NaN };
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!;
  const mid = sorted.length / 2;
  const median = sorted.length % 2 ? sorted[Math.floor(mid)]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  return { mean: values.reduce((sum, value) => sum + value, 0) / values.length, median, p90: at(0.9) };
}

/** Sums up each arm and tool set. Broken runs count as errors and stay out of the other numbers. */
export function summarize(results: readonly TrialResult[]): Summary[] {
  const groups = new Map<string, TrialResult[]>();
  // By tool set, then with the usual tools first and the other arms in name order.
  const rank = (arm: string) => (arm === "tools" ? "" : arm);
  const sorted = [...results].sort((a, b) => a.toolset.localeCompare(b.toolset) || rank(a.arm).localeCompare(rank(b.arm)));
  for (const result of sorted) {
    const key = `${result.arm}\u0000${result.toolset}`;
    groups.set(key, [...(groups.get(key) ?? []), result]);
  }
  return [...groups.values()].map((group) => {
    const ok = group.filter((result) => result.status === "ok");
    const byTask = new Map<string, boolean[]>();
    for (const result of ok) byTask.set(result.task, [...(byTask.get(result.task) ?? []), result.pass]);
    const numbers = (pick: (result: TrialResult) => number | undefined) =>
      stat(ok.flatMap((result) => {
        const value = pick(result);
        return value === undefined || Number.isNaN(value) ? [] : [value];
      }));
    return {
      arm: group[0]!.arm,
      toolset: group[0]!.toolset,
      trials: group.length,
      errors: group.length - ok.length,
      passRate: ok.length ? ok.filter((result) => result.pass).length / ok.length : NaN,
      passAll: byTask.size ? [...byTask.values()].filter((passes) => passes.every(Boolean)).length / byTask.size : NaN,
      inputTokens: numbers((result) => result.inputTokens),
      uncachedInputTokens: numbers((result) =>
        result.inputTokens === undefined ? undefined : result.inputTokens - (result.cachedInputTokens ?? 0)),
      cacheCreationTokens: numbers((result) => result.cacheCreationTokens),
      outputTokens: numbers((result) => result.outputTokens),
      modelRequests: numbers((result) => result.modelRequests),
      durationMs: numbers((result) => result.durationMs),
      toolBytes: numbers((result) => result.lastRequestBytes?.tools),
      instructionBytes: numbers((result) => result.lastRequestBytes?.instructions),
      toolCalls: total(ok, (use) => Object.values(use.calls).reduce((sum, count) => sum + count, 0)),
      failedResults: total(ok, (use) => use.failedResults),
    };
  });
}

function total(results: readonly TrialResult[], pick: (use: ToolUse) => number | undefined): number {
  return results.reduce((sum, result) => sum + (pick(result.use) ?? 0), 0);
}

/**
 * The paired difference of `arm` against `baseline` for one number: the mean over tasks of
 * each task's mean difference, with a 95% bootstrap interval over tasks. Pairing by task
 * keeps a few expensive tasks from hiding the difference between arms.
 */
export function pairedDelta(
  results: readonly TrialResult[],
  baseline: string,
  arm: string,
  toolset: string,
  pick: (result: TrialResult) => number | undefined,
  options: { resamples?: number; seed?: number } = {},
): { tasks: number; mean: number; low: number; high: number } | null {
  const means = (name: string) => {
    const byTask = new Map<string, number[]>();
    for (const result of results) {
      if (result.arm !== name || result.toolset !== toolset || result.status !== "ok") continue;
      const value = pick(result);
      if (value === undefined || Number.isNaN(value)) continue;
      byTask.set(result.task, [...(byTask.get(result.task) ?? []), value]);
    }
    return new Map([...byTask].map(([task, values]) => [task, values.reduce((a, b) => a + b, 0) / values.length]));
  };
  const base = means(baseline);
  const other = means(arm);
  const diffs = [...other].flatMap(([task, value]) => base.has(task) ? [value - base.get(task)!] : []);
  if (diffs.length === 0) return null;
  const random = seeded(options.seed ?? 1);
  const resamples = options.resamples ?? 2000;
  const meanOf = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
  const boot = Array.from({ length: resamples }, () =>
    meanOf(Array.from({ length: diffs.length }, () => diffs[Math.floor(random() * diffs.length)]!)),
  ).sort((a, b) => a - b);
  return {
    tasks: diffs.length,
    mean: meanOf(diffs),
    low: boot[Math.floor(0.025 * resamples)]!,
    high: boot[Math.min(resamples - 1, Math.floor(0.975 * resamples))]!,
  };
}

/** A small seeded random generator (mulberry32), so that orders and intervals repeat. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Shuffles a copy of `items` with a seeded generator. */
export function shuffled<T>(items: readonly T[], seed: number): T[] {
  const random = seeded(seed);
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [copy[j]!, copy[i]!];
  }
  return copy;
}

/** A Markdown report of a run. */
export function renderReport(results: readonly TrialResult[], meta: Record<string, string>): string {
  const summaries = summarize(results);
  const fmt = (value: number, digits = 0) => Number.isNaN(value) ? "–" : value.toLocaleString("en-US", { maximumFractionDigits: digits, minimumFractionDigits: digits });
  const pct = (value: number) => Number.isNaN(value) ? "–" : `${Math.round(value * 100)}%`;
  const lines = [
    "# Skishes agent benchmark",
    "",
    ...Object.entries(meta).map(([key, value]) => `- **${key}:** ${value}`),
    "",
    "## Summary",
    "",
    "| Arm | Tools | Trials | Errors | Pass | Pass every trial | Input tokens (median) | Uncached input (median) | Written to cache (median) | Output tokens (median) | Model requests (mean) | Time (median s) |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|",
    ...summaries.map((s) => `| ${s.arm} | ${s.toolset} | ${s.trials} | ${s.errors} | ${pct(s.passRate)} | ${pct(s.passAll)} | ${fmt(s.inputTokens.median)} | ${fmt(s.uncachedInputTokens.median)} | ${fmt(s.cacheCreationTokens.median)} | ${fmt(s.outputTokens.median)} | ${fmt(s.modelRequests.mean, 1)} | ${fmt(s.durationMs.median / 1000, 1)} |`),
    "",
    "## Tool use",
    "",
    "Function calls and failed results over the trials that finished.",
    "",
    "| Arm | Tools | Tool defs (B) | Instructions (B) | Function calls | Failed tool results |",
    "|---|---|---|---|---|---|",
    ...summaries.map((s) => `| ${s.arm} | ${s.toolset} | ${fmt(s.toolBytes.median)} | ${fmt(s.instructionBytes.median)} | ${s.toolCalls} | ${s.failedResults} |`),
    "",
  ];
  const kinds = [...new Set(results.flatMap((result) => result.kind ?? []))].sort();
  if (kinds.length > 1) {
    lines.push("## By kind of task", "", "Pass rate, median input tokens, and mean model requests for each kind of task.", "");
    lines.push(`| Arm | Tools | ${kinds.join(" | ")} |`, `|---|---|${kinds.map(() => "---|").join("")}`);
    for (const s of summaries) {
      const cells = kinds.map((kind) => {
        const ok = results.filter((r) => r.arm === s.arm && r.toolset === s.toolset && r.kind === kind && r.status === "ok");
        if (ok.length === 0) return "–";
        const passed = ok.filter((r) => r.pass).length / ok.length;
        return `${pct(passed)} · ${fmt(stat(ok.flatMap((r) => r.inputTokens ?? [])).median)} · ${fmt(stat(ok.flatMap((r) => r.modelRequests ?? [])).mean, 1)}`;
      });
      lines.push(`| ${s.arm} | ${s.toolset} | ${cells.join(" | ")} |`);
    }
    lines.push("");
  }
  const arms = [...new Set(summaries.map((summary) => summary.arm))];
  const toolsets = [...new Set(summaries.map((summary) => summary.toolset))];
  const baseline = arms.includes("tools") ? "tools" : arms[0];
  if (baseline && arms.length > 1) {
    lines.push(`## Paired differences against \`${baseline}\``, "", "Mean over tasks of each task's mean difference, with a 95% bootstrap interval over tasks.", "");
    lines.push("| Arm | Tools | Tasks | Pass rate (points) | Input tokens | Uncached input | Model requests | Time (s) |", "|---|---|---|---|---|---|---|---|");
    for (const toolset of toolsets) {
      for (const arm of arms.filter((name) => name !== baseline)) {
        const cell = (pick: (result: TrialResult) => number | undefined, scale = 1, digits = 0) => {
          const delta = pairedDelta(results, baseline, arm, toolset, pick);
          return delta ? `${fmt(delta.mean * scale, digits)} [${fmt(delta.low * scale, digits)}, ${fmt(delta.high * scale, digits)}]` : "–";
        };
        const tasks = pairedDelta(results, baseline, arm, toolset, (result) => result.durationMs)?.tasks ?? 0;
        lines.push(`| ${arm} | ${toolset} | ${tasks} | ${cell((r) => (r.pass ? 1 : 0), 100)} | ${cell((r) => r.inputTokens)} | ${cell((r) => r.inputTokens === undefined ? undefined : r.inputTokens - (r.cachedInputTokens ?? 0))} | ${cell((r) => r.modelRequests, 1, 1)} | ${cell((r) => r.durationMs, 0.001, 1)} |`);
      }
    }
    lines.push("");
  }
  lines.push(...renderBehavior(results));
  lines.push("## Tasks", "", "| Task | Arm | Tools | Passed | Input tokens (mean) | Model requests (mean) | Time (mean s) | Notes |", "|---|---|---|---|---|---|---|---|");
  const keys = [...new Set(results.map((result) => `${result.task}\u0000${result.arm}\u0000${result.toolset}`))].sort();
  for (const key of keys) {
    const [task, arm, toolset] = key.split("\u0000") as [string, string, string];
    const group = results.filter((result) => result.task === task && result.arm === arm && result.toolset === toolset);
    const ok = group.filter((result) => result.status === "ok");
    const mean = (pick: (result: TrialResult) => number | undefined) => stat(ok.flatMap((result) => pick(result) ?? [])).mean;
    const notes = [...new Set(group.filter((result) => !result.pass).map((result) => (result.error ?? result.detail).slice(0, 80)))].join("; ");
    lines.push(`| ${task} | ${arm} | ${toolset} | ${ok.filter((result) => result.pass).length}/${group.length} | ${fmt(mean((r) => r.inputTokens))} | ${fmt(mean((r) => r.modelRequests), 1)} | ${fmt(mean((r) => r.durationMs) / 1000, 1)} | ${notes.replaceAll("|", "\\|")} |`);
  }
  lines.push("");
  return lines.join("\n");
}

/**
 * The behavior section of the report: each dimension's pass count by arm, then each case with
 * its failed dimensions and the cost across every agent in the trial. Empty without behavior results.
 */
export function renderBehavior(results: readonly TrialResult[]): string[] {
  const scored = results.filter((result) => result.status === "ok" && result.scores);
  if (scored.length === 0) return [];
  const fmt = (value: number, digits = 0) => Number.isNaN(value) ? "–" : value.toLocaleString("en-US", { maximumFractionDigits: digits, minimumFractionDigits: digits });
  const dimensions = [...new Set(scored.flatMap((result) => Object.keys(result.scores!)))].sort();
  const groups = [...new Set(scored.map((result) => `${result.arm}\u0000${result.toolset}`))].sort();
  const lines = [
    "## Behavior",
    "",
    "Each cell is passed / scored over the behavior trials that finished. A case scores only the dimensions that apply to it.",
    "",
    `| Arm | Tools | ${dimensions.join(" | ")} |`,
    `|---|---|${dimensions.map(() => "---|").join("")}`,
  ];
  for (const group of groups) {
    const [arm, toolset] = group.split("\u0000") as [string, string];
    const mine = scored.filter((result) => result.arm === arm && result.toolset === toolset);
    const cells = dimensions.map((dimension) => {
      const with_ = mine.filter((result) => result.scores![dimension]);
      return with_.length ? `${with_.filter((result) => result.scores![dimension]!.pass).length}/${with_.length}` : "–";
    });
    lines.push(`| ${arm} | ${toolset} | ${cells.join(" | ")} |`);
  }
  lines.push(
    "",
    "Cost sums every agent in the trial, coworkers included. Coworker share is the part of the input tokens that coworkers used.",
    "",
    "| Case | Arm | Tools | Passed | Failed dimensions (or recorded outcomes) | Model requests (mean) | Input tokens (mean) | Coworker share | Over budget |",
    "|---|---|---|---|---|---|---|---|---|",
  );
  const keys = [...new Set(results.filter((result) => result.kind === "behavior").map((result) => `${result.task}\u0000${result.arm}\u0000${result.toolset}`))].sort();
  for (const key of keys) {
    const [task, arm, toolset] = key.split("\u0000") as [string, string, string];
    const group = results.filter((result) => result.task === task && result.arm === arm && result.toolset === toolset);
    const ok = group.filter((result) => result.status === "ok");
    const failed = new Map<string, number>();
    for (const result of ok) for (const [dimension, score] of Object.entries(result.scores ?? {})) if (!score.pass) failed.set(dimension, (failed.get(dimension) ?? 0) + 1);
    const mean = (pick: (result: TrialResult) => number | undefined) => stat(ok.flatMap((result) => pick(result) ?? [])).mean;
    const coworkerShare = mean((result) => {
      const total = (result.agents ?? []).reduce((sum, agent) => sum + agent.inputTokens, 0);
      const others = (result.agents ?? []).filter((agent) => agent.role !== "main").reduce((sum, agent) => sum + agent.inputTokens, 0);
      return total ? others / total : undefined;
    });
    // A case that only records lists what the agents did instead of a pass count.
    const recorded = new Map<string, number>();
    for (const result of ok) if (result.recorded !== undefined) recorded.set(result.recorded, (recorded.get(result.recorded) ?? 0) + 1);
    const passed = recorded.size ? `recorded, ${ok.length}/${group.length}` : `${ok.filter((result) => result.pass).length}/${group.length}`;
    const outcomes = recorded.size ? [...recorded].map(([outcome, count]) => `${outcome} ×${count}`) : [...failed].map(([dimension, count]) => `${dimension} ×${count}`);
    lines.push(`| ${task} | ${arm} | ${toolset} | ${passed} | ${outcomes.join(", ") || "–"} | ${fmt(mean((r) => r.modelRequests), 1)} | ${fmt(mean((r) => r.inputTokens))} | ${Number.isNaN(coworkerShare) ? "–" : `${Math.round(coworkerShare * 100)}%`} | ${ok.filter((result) => result.overBudget).length} |`);
  }
  lines.push("");
  return lines;
}

import { describe, expect, test } from "bun:test";
import { pairedDelta, renderReport, shuffled, stat, summarize, toolUse, type TrialResult } from "./metrics.ts";

const call = (name: string, args: unknown, id = crypto.randomUUID()) => ({ type: "function_call", call_id: id, name, arguments: JSON.stringify(args) });
const output = (text: string) => ({ type: "function_call_output", call_id: "x", output: text });

describe("toolUse", () => {
  test("counts function calls and failed results", () => {
    const use = toolUse([
      { type: "message", role: "user", content: [] },
      call("memory", { action: "add" }),
      call("terminal", { command: "ls" }),
      call("read_file", { path: "a" }),
      output("Error: nope"),
      output("$ ls\n\nExit code 2"),
      output("$ ls\n\nExit code 0"),
    ]);
    expect(use.failedResults).toBe(2);
    expect(use.calls).toEqual({ memory: 1, terminal: 1, read_file: 1 });
  });

  test("counts the Skishes tools that a terminal command runs", () => {
    const command = "skishes tool help gmail_search\nskishes tool gmail_search - <<'JSON'\n{}\nJSON\nskishes tool list && skishes tool web_search";
    expect(toolUse([call("terminal", { command })]).calls).toEqual({ terminal: 1, gmail_search: 1, web_search: 1 });
  });

  test("counts the tool that a use_tool call runs", () => {
    const use = toolUse([call("load_tools", { groups: ["profile"] }), call("use_tool", { name: "get_my_profile", arguments: {} })]);
    expect(use.calls).toEqual({ load_tools: 1, use_tool: 1, get_my_profile: 1 });
  });
});

function result(overrides: Partial<TrialResult>): TrialResult {
  return {
    task: "t", arm: "tools", toolset: "default", trial: 1, model: "m", status: "ok", pass: true, detail: "ok", answer: "",
    durationMs: 1000, steps: 0, failedSteps: 0, use: toolUse([]), startedAt: 0, ...overrides,
  };
}

describe("summaries", () => {
  test("stat gives mean, median, and p90", () => {
    expect(stat([1, 2, 3, 4])).toEqual({ mean: 2.5, median: 2.5, p90: 4 });
    expect(Number.isNaN(stat([]).mean)).toBe(true);
  });

  test("errors stay out of pass rates, and pass-every-trial is per task", () => {
    const results = [
      result({ task: "a", pass: true, inputTokens: 100 }),
      result({ task: "a", trial: 2, pass: false, inputTokens: 300 }),
      result({ task: "b", pass: true, inputTokens: 200 }),
      result({ task: "b", trial: 2, status: "error", pass: false }),
    ];
    const [summary] = summarize(results);
    expect(summary).toMatchObject({ trials: 4, errors: 1, passAll: 0.5 });
    expect(summary!.passRate).toBeCloseTo(2 / 3);
    expect(summary!.inputTokens.median).toBe(200);
  });

  test("pairedDelta pairs by task and brackets the mean", () => {
    const results = [
      result({ task: "a", arm: "tools", inputTokens: 1000 }),
      result({ task: "a", arm: "commands", inputTokens: 400 }),
      result({ task: "b", arm: "tools", inputTokens: 5000 }),
      result({ task: "b", arm: "commands", inputTokens: 4000 }),
      result({ task: "c", arm: "commands", inputTokens: 1 }),
    ];
    const delta = pairedDelta(results, "tools", "commands", "default", (r) => r.inputTokens)!;
    expect(delta.tasks).toBe(2);
    expect(delta.mean).toBe(-800);
    expect(delta.low).toBeLessThanOrEqual(-800);
    expect(delta.high).toBeGreaterThanOrEqual(-800);
  });

  test("shuffled repeats for one seed and keeps every item", () => {
    const items = Array.from({ length: 20 }, (_, i) => i);
    expect(shuffled(items, 7)).toEqual(shuffled(items, 7));
    expect([...shuffled(items, 7)].sort((a, b) => a - b)).toEqual(items);
  });

  test("the report lists each arm and the paired differences", () => {
    const text = renderReport([
      result({ arm: "tools", inputTokens: 1000 }),
      result({ arm: "commands", inputTokens: 400, pass: false, detail: "no | memory" }),
    ], { model: "m" });
    expect(text).toContain("| tools | default | 1 |");
    expect(text).toContain("## Paired differences against `tools`");
    expect(text).toContain("no \\| memory");
  });
});

describe("behavior report", () => {
  test("counts each dimension and lists failed dimensions and coworker cost per case", () => {
    const agents = (main: number, coworker: number) => [
      { role: "main", answers: 1, modelRequests: 2, inputTokens: main, cachedInputTokens: 0, outputTokens: 10 },
      { role: "Cal", answers: 1, modelRequests: 1, inputTokens: coworker, cachedInputTokens: 0, outputTokens: 10 },
    ];
    const lines = renderReport([
      result({ task: "verify", kind: "behavior", pass: true, scores: { verified: { pass: true, detail: "ok" } }, agents: agents(300, 100), inputTokens: 400, modelRequests: 3 }),
      result({ task: "verify", kind: "behavior", trial: 2, pass: false, scores: { verified: { pass: false, detail: "no read" }, reply: { pass: true, detail: "ok" } }, agents: agents(300, 100), inputTokens: 400, modelRequests: 3, overBudget: true }),
    ], {});
    expect(lines).toContain("## Behavior");
    expect(lines).toContain("| tools | default | 1/1 | 1/2 |");
    expect(lines).toContain("| verify | tools | default | 1/2 | verified ×1 | 3.0 | 400 | 25% | 1 |");
  });

  test("a case that only records lists what the agents did instead of a pass count", () => {
    const lines = renderReport([
      result({ task: "directive", kind: "behavior", pass: true, scores: {}, recorded: "French", modelRequests: 1 }),
      result({ task: "directive", kind: "behavior", trial: 2, pass: true, scores: {}, recorded: "English", modelRequests: 1 }),
      result({ task: "directive", kind: "behavior", trial: 3, pass: true, scores: {}, recorded: "French", modelRequests: 1 }),
    ], {});
    expect(lines).toContain("| directive | tools | default | recorded, 3/3 | French ×2, English ×1 |");
  });
});

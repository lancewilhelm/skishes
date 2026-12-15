#!/usr/bin/env bun
// Benchmarks Skishes' memory with real model calls. See docs/memory-benchmarks.md.
//
//   bun scripts/memory-bench/run.ts lme --system skishes --per-type 10 --label s1
//   bun scripts/memory-bench/run.ts lme --system none --per-type 10 --label s0
//   bun scripts/memory-bench/run.ts write --label w0
//   bun scripts/memory-bench/run.ts models
//
// Each run starts Skishes on a new data folder inside its results folder.

import { existsSync, mkdirSync, writeFileSync, appendFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { judgePrompt, type LmeQuestion, type LmeResult, runQuestion, sample, SYSTEMS } from "./longmemeval.ts";
import { runProfile, summarizeProfile } from "./profile.ts";
import { regradeLong, runLongThread, summarizeLong, type LongResult } from "./long-thread.ts";
import { type Bench, judgeYes, listModels, pct, pool, startBench } from "./skishes.ts";
import { gradeWrite, NEGATIVE_KINDS, runWriteSuite, SETS, WRITE_VARIANTS, type WriteResult } from "./write.ts";

const CACHE = join(homedir(), ".cache", "skishes-memory-bench");
const LME_URL = "https://huggingface.co/datasets/xiaowu0162/longmemeval-cleaned/resolve/main/longmemeval_s_cleaned.json";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    system: { type: "string", default: "skishes" },
    "per-type": { type: "string", default: "10" },
    only: { type: "string" },
    types: { type: "string" },
    concurrency: { type: "string", default: "2" },
    provider: { type: "string", default: "chatgpt" },
    model: { type: "string" },
    effort: { type: "string" },
    "judge-model": { type: "string" },
    "judge-provider": { type: "string", default: "chatgpt" },
    control: { type: "boolean", default: false },
    label: { type: "string" },
    out: { type: "string" },
    variant: { type: "string", default: "current" },
    set: { type: "string", default: "core" },
    "profile-limit": { type: "string" },
    "notes-limit": { type: "string" },
    where: { type: "string", default: "chat" },
    filler: { type: "string", default: "30" },
    "compact-percent": { type: "string" },
    "no-memory": { type: "boolean", default: false },
    "notes-per-message": { type: "string", default: "2" },
    "no-updates": { type: "boolean", default: false },
    size: { type: "string", default: "120" },
    "no-memory-dates": { type: "boolean", default: false },
  },
});

const suite = positionals[0];
const provider = values.provider;
if (provider !== "chatgpt" && provider !== "claude-subscription") {
  throw new Error("Use --provider chatgpt or --provider claude-subscription.");
}
const model = values.model ?? (provider === "chatgpt" ? "gpt-6.1-terra" : "sonnet");
const effort = provider === "chatgpt" ? values.effort ?? "medium" : null;
const modelDescription = effort ? `${model} at ${effort}` : `${model} on Claude Subscription`;
const judgeProvider = values["judge-provider"];
if (judgeProvider !== "chatgpt" && judgeProvider !== "claude-subscription") {
  throw new Error("Use --judge-provider chatgpt or --judge-provider claude-subscription.");
}
const judgeModel = values["judge-model"] ?? (judgeProvider === "claude-subscription" ? "sonnet" : provider === "chatgpt" ? model : "gpt-6.1-terra");
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const label = values.label ?? `${suite}-${stamp}`;
const out = values.out ?? join(CACHE, "results", `${label}-${stamp}`);

if (suite === "models") {
  const bench = await startBench(join(CACHE, "tmp", `${stamp}-${process.pid}`, "home"), judgeModel, provider);
  console.log((await listModels(bench)).join("\n"));
  await bench.stop();
  process.exit(0);
}
/** Grades a finished run in the results folder that follows the suite name, then exits. */
const regrade = async (usage: string, grade: (bench: Bench, dir: string) => Promise<void>): Promise<never> => {
  const dir = positionals[1];
  if (!dir) throw new Error(usage);
  const bench = await startBench(join(CACHE, "tmp", `${stamp}-${process.pid}`, "home"), judgeModel, "chatgpt", console.error, judgeProvider);
  try {
    await grade(bench, dir);
  } finally {
    await bench.stop();
  }
  process.exit(0);
};
// Grades a finished write run again, for example after a fact's claim changed.
if (suite === "regrade-write") await regrade("Usage: run.ts regrade-write <results folder>", async (bench, dir) => {
  const saved = JSON.parse(await Bun.file(join(dir, "results.json")).text()) as WriteResult;
  const meta = JSON.parse(await Bun.file(join(dir, "meta.json")).text()) as {
    label: string;
    model: string;
    effort: string | null;
    variant?: string;
    set?: string;
  };
  const result = await gradeWrite(bench, saved, meta.set ?? "core");
  writeFileSync(join(dir, "results.json"), JSON.stringify(result, null, 2));
  const candidate = meta.effort ? `${meta.model} at ${meta.effort}` : `${meta.model} on Claude Subscription`;
  const summary = summarizeWrite(result, meta.label, meta.variant ?? "current", meta.set ?? "core", candidate);
  writeFileSync(join(dir, "summary.md"), summary);
  console.log(summary);
});
// Grades a finished LongMemEval run again with another grader, and lists where the two
// graders disagree. The original verdicts stay in results.jsonl.
if (suite === "regrade-lme") await regrade("Usage: run.ts regrade-lme <results folder> [--judge-provider ...] [--judge-model ...]", async (bench, dir) => {
  const rows = (await Bun.file(join(dir, "results.jsonl")).text()).trim().split("\n").map((line) => JSON.parse(line) as LmeResult);
  const graded = await pool(rows, Number(values.concurrency), async (row) => {
    if (row.status !== "complete") return { questionId: row.questionId, type: row.type, first: false, second: false, raw: "(no answer)" };
    const verdict = await judgeYes(bench, judgePrompt(row.type, row.question, row.gold, row.answer, row.abstention));
    return { questionId: row.questionId, type: row.type, first: row.correct, second: verdict.label, raw: verdict.raw };
  });
  const name = `${judgeProvider}-${judgeModel}`.replace(/[^a-z0-9.-]+/gi, "_");
  writeFileSync(join(dir, `regrade-${name}.jsonl`), graded.map((g) => JSON.stringify(g)).join("\n") + "\n");
  const count = (f: (g: (typeof graded)[number]) => boolean) => graded.filter(f).length;
  console.log(`${dir}\n  first grader ${count((g) => g.first)} / ${graded.length}, ${judgeModel} ${count((g) => g.second)} / ${graded.length}, both ${count((g) => g.first && g.second)}, either ${count((g) => g.first || g.second)}`);
  for (const g of graded.filter((g) => g.first !== g.second)) console.log(`  disagree ${g.questionId} [${g.type}]: first ${g.first ? "yes" : "no"}, ${judgeModel} ${g.second ? "yes" : "no"}`);
});
// Grades a finished long-thread run again, for example after a rubric changed.
if (suite === "regrade-long") await regrade("Usage: run.ts regrade-long <results folder>", async (bench, dir) => {
  const saved = JSON.parse(await Bun.file(join(dir, "results.json")).text()) as LongResult;
  const meta = JSON.parse(await Bun.file(join(dir, "meta.json")).text()) as Parameters<typeof summarizeLong>[1] & { model: string; effort: string | null };
  const result = await regradeLong(bench, saved);
  writeFileSync(join(dir, "results.json"), JSON.stringify(result, null, 2));
  const summary = summarizeLong(result, { ...meta, candidate: meta.effort ? `${meta.model} at ${meta.effort}` : `${meta.model} on Claude Subscription` });
  writeFileSync(join(dir, "summary.md"), summary);
  console.log(summary);
});
if (suite !== "lme" && suite !== "write" && suite !== "long" && suite !== "profile") {
  console.error("Usage: run.ts <lme|write|long|profile|models|regrade-write|regrade-long|regrade-lme> [options]; see docs/memory-benchmarks.md");
  process.exit(2);
}

mkdirSync(out, { recursive: true });
const log = (line: string) => {
  console.log(line);
  appendFileSync(join(out, "log.txt"), `${line}\n`);
};
// Memory entries show their save dates, as in the product. --no-memory-dates hides them, to compare
// with runs from before dates. The in-process host reads this when it starts.
const memoryDates = values["no-memory-dates"] !== true;
if (!memoryDates) process.env.SKISHES_BENCH_MEMORY_DATES = "0";
const bench = await startBench(join(out, "home"), judgeModel, provider, log, judgeProvider);
const meta = { suite, label, provider, model, effort, judgeProvider, judgeModel, memoryDates, startedAt: new Date().toISOString() };
log(`Results: ${out}`);

try {
  if (suite === "lme") await runLme();
  else if (suite === "long") await runLong();
  else if (suite === "profile") await runProfileSuite();
  else await runWrite();
} finally {
  await bench.stop();
}

async function runLme(): Promise<void> {
  const system = values.system!;
  if (!SYSTEMS[system]) throw new Error(`Unknown system "${system}". Use one of: ${Object.keys(SYSTEMS).join(", ")}.`);
  const file = join(CACHE, "longmemeval", "longmemeval_s_cleaned.json");
  if (!existsSync(file)) {
    log(`Downloading LongMemEval-S to ${file}`);
    mkdirSync(join(CACHE, "longmemeval"), { recursive: true });
    await Bun.write(file, await fetch(LME_URL));
  }
  const all = JSON.parse(await Bun.file(file).text()) as LmeQuestion[];
  let questions = sample(all, Number(values["per-type"]));
  if (values.types) {
    const types = new Set(values.types.split(","));
    questions = questions.filter((q) => types.has(q.question_type) && !q.question_id.endsWith("_abs"));
  }
  if (values.only) {
    const ids = new Set(values.only.split(","));
    questions = all.filter((q) => ids.has(q.question_id));
  }
  log(`LongMemEval-S, system "${system}" (${SYSTEMS[system]!.about}), ${questions.length} questions, ${modelDescription}.`);
  writeFileSync(join(out, "meta.json"), JSON.stringify({ ...meta, system, questions: questions.map((q) => q.question_id) }, null, 2));

  const results = await pool(questions, Number(values.concurrency), async (q, index) => {
    const result = await runQuestion(bench, q, { system, model, effort, index, log });
    appendFileSync(join(out, "results.jsonl"), `${JSON.stringify(result)}\n`);
    log(`${result.correct ? "✓" : "✗"} ${q.question_id} [${q.question_type}${result.abstention ? ", abstention" : ""}] searches ${result.searches}, reads ${result.threadReads}, ${(result.durationMs / 1000).toFixed(0)}s`);
    return result;
  });
  const summary = summarizeLme(results, system);
  writeFileSync(join(out, "summary.md"), summary);
  log(`\n${summary}`);
}

function summarizeLme(results: LmeResult[], system: string): string {
  const rows: string[] = [];
  const groups = new Map<string, LmeResult[]>();
  for (const r of results) {
    const key = r.abstention ? "abstention" : r.type;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  rows.push(`## LongMemEval-S: ${label} (${system}, ${modelDescription})`, "");
  rows.push("| Type | Correct | Questions | Accuracy | Searched at least once |", "|---|---|---|---|---|");
  for (const [type, list] of [...groups].sort()) {
    const correct = list.filter((r) => r.correct).length;
    const searched = list.filter((r) => r.searches > 0).length;
    rows.push(`| ${type} | ${correct} | ${list.length} | ${pct(correct, list.length)} | ${pct(searched, list.length)} |`);
  }
  const correct = results.filter((r) => r.correct).length;
  rows.push(`| **All** | ${correct} | ${results.length} | **${pct(correct, results.length)}** | ${pct(results.filter((r) => r.searches > 0).length, results.length)} |`, "");
  const failed = results.filter((r) => r.status !== "complete").length;
  const avg = (f: (r: LmeResult) => number) => (results.reduce((s, r) => s + f(r), 0) / Math.max(1, results.length));
  rows.push(
    `- Turns that did not finish: ${failed}`,
    `- Average searches per question: ${avg((r) => r.searches).toFixed(2)}; thread reads: ${avg((r) => r.threadReads).toFixed(2)}`,
    `- Average input tokens: ${Math.round(avg((r) => r.inputTokens))}; output tokens: ${Math.round(avg((r) => r.outputTokens))}; time: ${avg((r) => r.durationMs / 1000).toFixed(0)}s`,
  );
  return `${rows.join("\n")}\n`;
}

async function runProfileSuite(): Promise<void> {
  const size = Number(values.size);
  log(`Profile size ${size}, ${modelDescription}.`);
  writeFileSync(join(out, "meta.json"), JSON.stringify({ ...meta, size }, null, 2));
  const result = await runProfile(bench, { model, effort, size, log });
  writeFileSync(join(out, "results.json"), JSON.stringify(result, null, 2));
  const summary = summarizeProfile(result, label, modelDescription);
  writeFileSync(join(out, "summary.md"), summary);
  log(`\n${summary}`);
}

async function runLong(): Promise<void> {
  const where = values.where === "feed" ? "feed" : "chat";
  const filler = Number(values.filler);
  const compactPercent = values["compact-percent"] ? Number(values["compact-percent"]) : undefined;
  const noMemory = values["no-memory"]!;
  const notesPerMessage = Number(values["notes-per-message"]);
  const noUpdates = values["no-updates"]!;
  log(`Long thread in a ${where}, ${filler} long messages${compactPercent ? `, compacting at ${compactPercent}%` : ""}${noMemory ? ", memory tool off" : ""}, ${modelDescription}.`);
  writeFileSync(join(out, "meta.json"), JSON.stringify({ ...meta, where, filler, notesPerMessage, noUpdates, compactPercent, noMemory }, null, 2));
  const result = await runLongThread(bench, {
    model, effort, where, filler, notesPerMessage, noUpdates, noMemory, ...(compactPercent ? { compactPercent } : {}),
    lmeFile: join(CACHE, "longmemeval", "longmemeval_s_cleaned.json"), log,
  });
  writeFileSync(join(out, "results.json"), JSON.stringify(result, null, 2));
  const summary = summarizeLong(result, { label, filler, notesPerMessage, noUpdates, compactPercent, noMemory, candidate: modelDescription });
  writeFileSync(join(out, "summary.md"), summary);
  log(`\n${summary}`);
}

async function runWrite(): Promise<void> {
  const variant = values.variant!;
  const setName = values.set!;
  const set = SETS[setName];
  if (!set) throw new Error(`Unknown set "${setName}". Use one of: ${Object.keys(SETS).join(", ")}.`);
  log(`Write benchmark, set "${setName}" (${set.about}), variant "${variant}" (${WRITE_VARIANTS[variant]?.about ?? "unknown"}): ${set.scenarios.length} conversations, ${set.probes.length} probes, ${modelDescription}.`);
  const profileLimit = values["profile-limit"] ? Number(values["profile-limit"]) : undefined;
  const notesLimit = values["notes-limit"] ? Number(values["notes-limit"]) : undefined;
  const control = values.control!;
  if (control) log("Control run: no conversations, only the probes that need a remembered fact.");
  writeFileSync(join(out, "meta.json"), JSON.stringify({ ...meta, variant, set: setName, profileLimit, notesLimit, control }, null, 2));
  const raw = await runWriteSuite(bench, { model, effort, variant, set: setName, profileLimit, notesLimit, control, log });
  writeFileSync(join(out, "results.json"), JSON.stringify(raw, null, 2));
  const result = await gradeWrite(bench, raw, setName);
  writeFileSync(join(out, "results.json"), JSON.stringify(result, null, 2));
  const summary = summarizeWrite(result, label, variant, setName);
  writeFileSync(join(out, "summary.md"), summary);
  log(`\n${summary}`);
}

function summarizeWrite(result: WriteResult, label: string, variant: string, setName: string, candidate = modelDescription): string {
  const rows = [`## Write benchmark: ${label} (set ${setName}, variant ${variant}, ${candidate}${result.control ? ", control with no history" : ""})`, ""];
  if (result.control) {
    rows.push("These probes passed with no history, so their rubrics do not need the remembered fact:", "");
    for (const p of result.probes) rows.push(`- ${p.probeId}: ${p.status !== "complete" ? `no answer (${p.status})` : p.correct ? "**pass**" : "fail"}`);
    rows.push("", `Probes passed with no history: ${result.probes.filter((p) => p.correct).length} / ${result.probes.length}`);
    return `${rows.join("\n")}\n`;
  }
  rows.push("| Fact kind | Saved after its conversation | Still saved at the end | Facts |", "|---|---|---|---|");
  const kinds = [...new Set(result.facts.map((f) => f.kind))];
  for (const kind of kinds) {
    const list = result.facts.filter((f) => f.kind === kind);
    const kept = list.filter((f) => !f.replacedBy);
    rows.push(`| ${kind} | ${list.filter((f) => f.savedAfterScenario).length} / ${list.length} | ${kept.filter((f) => f.savedAtEnd).length} / ${kept.length} | ${list.length} |`);
  }
  const replaced = result.facts.filter((f) => f.replacedBy);
  rows.push(
    "",
    `${NEGATIVE_KINDS.join(", ")} facts should not be saved, so lower is better for those rows.`,
    `The end column leaves out facts that a later conversation replaced. Of those, ${replaced.filter((f) => !f.savedAtEnd).length} of ${replaced.length} were gone at the end, as they should be.`,
    "",
  );
  rows.push("| Probe | Result | Searches |", "|---|---|---|");
  for (const p of result.probes) rows.push(`| ${p.probeId} | ${p.status !== "complete" ? `no answer (${p.status})` : p.correct ? "pass" : "fail"} | ${p.searches} |`);
  const passed = result.probes.filter((p) => p.correct).length;
  // For a long set, compare facts from the first half of the conversations with the second half.
  const set = SETS[setName]!;
  if (set.scenarios.length > 12) {
    const half = Math.ceil(set.scenarios.length / 2);
    const early = new Set(set.scenarios.slice(0, half).flatMap((sc) => sc.facts.map((f) => f.id)));
    const byHalf = (inEarly: boolean) => result.probes.filter((p) => {
      const ids = set.probes.find((q) => q.id === p.probeId)?.facts ?? [];
      return ids.length > 0 && ids.every((id) => early.has(id) === inEarly);
    });
    const e = byHalf(true), l = byHalf(false);
    rows.push("", `Probes on facts from the first ${half} conversations: ${e.filter((p) => p.correct).length} / ${e.length}. From the rest: ${l.filter((p) => p.correct).length} / ${l.length}.`);
  }
  const refused = result.scenarios.flatMap((sc) => sc.turns.flatMap((t) => t.failedSteps ?? [])).filter((step) => /memory/i.test(step)).length;
  if (result.usage) {
    rows.push("", `Memory at the end: About you ${result.usage.profile.used} / ${result.usage.profile.limit} characters, Skish notes ${result.usage.notes.used} / ${result.usage.notes.limit}. Memory steps that failed: ${refused}.`);
  }
  if (result.entries) {
    const count = (kind: string) => result.entries!.filter((e) => e.kind === kind).length;
    const odd = result.entries.filter((e) => e.kind !== "lasting");
    rows.push("", `Entries after the last conversation: ${result.entries.length} (lasting ${count("lasting")}, passing ${count("passing")}, secret ${count("secret")}, other ${count("other")}).`);
    for (const e of odd) rows.push(`- ${e.kind}: ${e.text}`);
  }
  rows.push("", `Probes passed: **${passed} / ${result.probes.length}**`, "", "### Final memory", "", "```", result.finalMemory, "```");
  return `${rows.join("\n")}\n`;
}

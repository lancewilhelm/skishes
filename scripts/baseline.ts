#!/usr/bin/env bun
// Records the numbers that an efficiency change has to move: check times, binary and web bundle
// sizes, host startup and memory, and a few hot paths on the fake provider. It builds the binary
// into a temporary folder and runs it on a new, empty data folder, so the person's own host and
// data are never touched.
//
//   bun run baseline                           every measurement
//   bun run baseline --skip-checks             skip the tests and the typecheck
//   bun run baseline --turns 50                turns per hot path (default 30)
//
// It prints a table and writes the same numbers as JSON to dist/baseline/<revision>.json. Copy a
// result that a change is measured against to docs/research/baseline-<revision>.json.

import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { SkishesClient } from "../packages/protocol/src/index.ts";
import { streamAnswer } from "../apps/server/src/cli/stream.ts";
import { startHost } from "./bench/host.ts";

const REPO = resolve(import.meta.dir, "..");
const { values } = parseArgs({
  options: {
    "skip-checks": { type: "boolean", default: false },
    turns: { type: "string", default: "30" },
  },
});
const TURNS = Number(values.turns);

type Row = { name: string; value: number; unit: string; note?: string };
const rows: Row[] = [];
const record = (name: string, value: number, unit: string, note?: string) => {
  rows.push({ name, value: Math.round(value * 10) / 10, unit, ...(note ? { note } : {}) });
  console.log(`${name.padEnd(36)} ${String(Math.round(value * 10) / 10).padStart(10)} ${unit}${note ? `  (${note})` : ""}`);
};

const work = mkdtempSync(join(tmpdir(), "skishes-baseline-"));
try {
  if (!values["skip-checks"]) {
    timed("bun test", ["bun", "run", "test"]);
    timed("typecheck", ["bun", "run", "typecheck"]);
  }

  const binary = join(work, "skishes");
  const built = timed("build", ["bun", "../../scripts/build.ts", "--outfile", binary], join(REPO, "apps", "server"));
  if (!built) throw new Error("The build failed, so nothing else can be measured.");
  record("binary size", statSync(binary).size / 1024 / 1024, "MiB");
  // macOS checks a new binary on its first run, which adds about a second that people pay once.
  Bun.spawnSync([binary, "--version"], { stdout: "ignore", stderr: "ignore" });

  const host = await startHost({ fake: true, log: join(work, "host.log"), command: [binary, "serve"] });
  try {
    record("startup to /api/health", host.startupMs, "ms", "compiled binary after one run, empty data folder");
    await Bun.sleep(3000);
    record("idle memory (RSS)", rssMiB(host.pid), "MiB", "3 s after startup");

    await measureWebBundle(host.url);

    const api = new SkishesClient(host.url);
    const agent = await api.createAgent({ name: "Baseline", harness: "fake", model: null, effort: null, fast: false, instructions: "" });

    const feed = (await api.getFeed(agent.id)).thread;
    await turn(api, feed.id, "warm up");
    await turns("feed turn", api, feed.id, "in the feed");

    const thread = await api.createThread({ agentId: agent.id });
    await turns("thread turn", api, thread.id, "in one thread");
    summarize("open a thread", await repeat(TURNS, () => api.getThread(thread.id)), `${TURNS * 2} messages in it`);
    summarize("open the feed", await repeat(TURNS, () => api.getFeed(agent.id)), `${TURNS * 2 + 2} messages in it`);

    for (let i = 0; i < 50; i++) await api.createThread({ agentId: agent.id });
    summarize("list threads", await repeat(TURNS, () => api.listThreads()), "52 threads");
    summarize("list agents", await repeat(TURNS, () => api.listAgents()), "1 agent");

    record("memory after turns (RSS)", rssMiB(host.pid), "MiB", `${TURNS * 2 + 1} turns`);
  } finally {
    await host.stop();
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

const revision = git("rev-parse", "--short", "HEAD") + (git("status", "--porcelain") ? "-dirty" : "");
const out = join(REPO, "dist", "baseline", `${revision}.json`);
mkdirSync(join(REPO, "dist", "baseline"), { recursive: true });
writeFileSync(out, JSON.stringify({ revision, bun: Bun.version, platform: `${process.platform}-${process.arch}`, at: new Date().toISOString(), turns: TURNS, rows }, null, 2) + "\n");
console.log(`\nWrote ${out}`);

/** Runs a command and records its wall time. Returns whether it passed. */
function timed(name: string, command: string[], cwd = REPO): boolean {
  const started = performance.now();
  const proc = Bun.spawnSync(command, { cwd, stdout: "ignore", stderr: "pipe" });
  const passed = proc.exitCode === 0;
  record(name, (performance.now() - started) / 1000, "s", passed ? undefined : `failed: ${proc.stderr.toString().trim().split("\n").slice(-3).join(" / ")}`);
  return passed;
}

/**
 * Sends one message and waits for the finished answer. Returns its wall time, the host's time
 * before the fake starts (until its first step arrives), and the host's time after the fake's last
 * word (until the finished message arrives). Both host times leave out the fake's own pacing.
 */
async function turn(api: SkishesClient, threadId: string, text: string): Promise<{ totalMs: number; beforeMs: number; afterMs: number }> {
  const started = performance.now();
  const sentAt = Date.now();
  let stepStartedAt = 0;
  let lastWord = 0;
  await streamAnswer(api, threadId, text, {
    text() { lastWord = performance.now(); },
    // The host and this script share a clock, so the fake's own start time marks the end of host work.
    activity(activity) { stepStartedAt ||= activity.startedAt ?? 0; },
  }, AbortSignal.timeout(30_000));
  const finished = performance.now();
  return { totalMs: finished - started, beforeMs: stepStartedAt - sentAt, afterMs: finished - lastWord };
}

/**
 * Records each turn's wall time and the host's work before and after the model. The fake echoes the
 * whole model input word by word, 40 ms per word, so a longer input (such as Skishes' memory
 * reminder) makes the wall time longer without any host work.
 */
async function turns(name: string, api: SkishesClient, threadId: string, note: string): Promise<void> {
  const results = [];
  for (let i = 0; i < TURNS; i++) results.push(await turn(api, threadId, "hello"));
  summarize(`${name}, wall`, results.map((r) => r.totalMs), `${note}; mostly the fake's 40 ms per word`);
  summarize(`${name}, host before model`, results.map((r) => r.beforeMs), "send until the fake starts, 1 ms resolution");
  summarize(`${name}, host after model`, results.map((r) => r.afterMs), "the fake's last word until message.completed");
}

async function repeat(times: number, action: () => Promise<unknown>): Promise<number[]> {
  const durations: number[] = [];
  for (let i = 0; i < times; i++) {
    const started = performance.now();
    await action();
    durations.push(performance.now() - started);
  }
  return durations;
}

function summarize(name: string, durations: number[], note: string): void {
  const sorted = [...durations].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!;
  record(`${name} p50`, at(0.5), "ms", note);
  record(`${name} p95`, at(0.95), "ms");
}

/**
 * Fetches the web app's page, every script and stylesheet that it names, and every script that
 * those scripts import statically, raw and gzipped. Chunks that a view loads with `import()` the
 * first time it opens are not part of the first load, and are reported apart.
 */
async function measureWebBundle(url: string): Promise<void> {
  const html = await (await fetch(url)).text();
  const pending = [...html.matchAll(/(?:src|href)="(\/[^"]+\.(?:js|css))"/g)].map((match) => match[1]!);
  const seen = new Set<string>();
  const lazy = new Set<string>();
  let raw = Buffer.byteLength(html);
  let gzip = Bun.gzipSync(html).length;
  while (pending.length > 0) {
    const path = pending.pop()!;
    if (seen.has(path)) continue;
    seen.add(path);
    const bytes = new Uint8Array(await (await fetch(url + path)).arrayBuffer());
    raw += bytes.length;
    gzip += Bun.gzipSync(bytes).length;
    if (!path.endsWith(".js")) continue;
    const text = new TextDecoder().decode(bytes);
    for (const match of text.matchAll(/(?:^|[;}\s])import\s*(?:[^"'();]*?from\s*)?["']([^"']+\.js)["']/g)) pending.push(new URL(match[1]!, url + path).pathname);
    for (const match of text.matchAll(/import\(\s*["']([^"']+\.js)["']\s*\)/g)) lazy.add(new URL(match[1]!, url + path).pathname);
  }
  record("web first load, raw", raw / 1024, "KiB", `page and ${seen.size} assets`);
  record("web first load, gzip", gzip / 1024, "KiB");
  let lazyGzip = 0;
  for (const path of lazy) {
    if (seen.has(path)) continue;
    lazyGzip += Bun.gzipSync(new Uint8Array(await (await fetch(url + path)).arrayBuffer())).length;
  }
  record("web loaded later, gzip", lazyGzip / 1024, "KiB", `${[...lazy].filter((path) => !seen.has(path)).length} chunks that views load when they open`);
}

function rssMiB(pid: number): number {
  const out = Bun.spawnSync(["ps", "-o", "rss=", "-p", String(pid)]).stdout.toString().trim();
  return Number(out) / 1024;
}

function git(...args: string[]): string {
  return Bun.spawnSync(["git", ...args], { cwd: REPO }).stdout.toString().trim();
}

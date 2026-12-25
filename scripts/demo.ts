#!/usr/bin/env bun
// Runs the web app on a throwaway host with synthetic agents and threads, for design work.
//
//   bun run demo            start on http://127.0.0.1:4290, filling a fresh data folder once
//   bun run demo --reset    delete the demo's data folder first
//
// The host uses the fake harness, so it needs no sign-in and makes no model calls. Edits to
// the web app reload in the browser. The data folder is $TMPDIR/skishes-demo, never ~/.skishes.
// Sign in as `demo` with the password that the script prints.

import { Database } from "bun:sqlite";
import { existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const repo = resolve(import.meta.dir, "..");
const home = join(tmpdir(), "skishes-demo");
const port = Number(process.env.SKISHES_DEMO_PORT ?? 4290);
const base = `http://127.0.0.1:${port}`;
const DEMO_PASSWORD = "skishes-demo-password";
const DEMO_PASSCODE = "demo private passcode words";
let cookie = "";
const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

if (process.argv.includes("--reset")) rmSync(home, { recursive: true, force: true });
const fresh = !existsSync(join(home, "skishes.db"));

const host = Bun.spawn(["bun", "--watch", "apps/server/src/main.ts", "serve"], {
  cwd: repo,
  env: { ...process.env, SKISHES_HOME: home, SKISHES_PORT: String(port), SKISHES_HOST: "127.0.0.1", SKISHES_HARNESS: "fake", SKISHES_DISABLE_UPDATES: "1" },
  stdout: "inherit",
  stderr: "inherit",
});
const stop = () => host.kill();
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

try {
  await waitForHost();
  if (fresh) await seed();
} catch (error) {
  stop();
  throw error;
}
console.log(`\nSkishes demo: ${base}  (data in ${home})\nSign in as demo with the password ${DEMO_PASSWORD}.\nThe private space opens with the passcode: ${DEMO_PASSCODE}\n`);
await host.exited;

async function waitForHost(): Promise<void> {
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${base}/api/health`)).ok) return;
    } catch {}
    await Bun.sleep(100);
  }
  stop();
  throw new Error("The demo host did not start.");
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(base + path, {
    method,
    headers: { "content-type": "application/json", "x-skishes-client": "web", cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  cookie = res.headers.get("set-cookie")?.split(";")[0] ?? cookie;
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return (res.status === 204 ? null : await res.json()) as T;
}

interface DemoThread {
  agent: string;
  messages: string[];
  /** How long ago the thread last changed. */
  ago: number;
  source?: "schedule" | "discord" | "slack";
  settled?: boolean;
}

async function seed(): Promise<void> {
  const agents = [
    { name: "Skish", instructions: "Help the household with everyday questions." },
    { name: "Paper", instructions: "Write the morning paper from the household's interests." },
    { name: "Chef", instructions: "Plan meals and keep the grocery list." },
    { name: "Atlas", instructions: "Plan trips and track bookings." },
  ];
  const ids = new Map<string, string>();
  for (const agent of agents) {
    const created = await call<{ id: string }>("POST", "/api/agents", { ...agent, harness: "fake" });
    ids.set(agent.name, created.id);
  }

  const threads: DemoThread[] = [
    { agent: "Skish", messages: ["What time does the pharmacy on Main Street close today?"], ago: 4 * minute },
    { agent: "Skish", messages: ["Summarize the HOA email about the pool renovation", "Do we need to reply by a deadline?"], ago: 40 * minute },
    { agent: "Skish", messages: ["Compare the two quotes for the new water heater"], ago: 3 * hour, settled: true },
    { agent: "Skish", messages: ["Remind me what we decided about the car insurance renewal"], ago: 26 * hour },
    { agent: "Skish", messages: ["Draft a thank-you note to the neighbors for watching the dog"], ago: 2 * day + 3 * hour, settled: true },
    { agent: "Skish", messages: ["Is it going to snow this weekend?"], ago: 5 * day, source: "discord", settled: true },
    { agent: "Paper", messages: ["Morning paper · Dec 5"], ago: 2 * hour, source: "schedule" },
    { agent: "Paper", messages: ["Morning paper · Dec 4"], ago: day + 2 * hour, source: "schedule", settled: true },
    { agent: "Paper", messages: ["Add more local news and less tech to tomorrow's paper"], ago: day + 5 * hour },
    { agent: "Chef", messages: ["What can I make with leftover rice, eggs, and scallions?"], ago: 90 * minute },
    { agent: "Chef", messages: ["Weekly meal plan · Dec 1"], ago: 4 * day, source: "schedule", settled: true },
    { agent: "Chef", messages: ["Add oat milk and coffee filters to the grocery list"], ago: 12 * day, source: "slack", settled: true },
    { agent: "Atlas", messages: ["Find flights to Denver for the week after New Year's", "Only nonstop, please"], ago: 6 * hour },
    { agent: "Atlas", messages: ["Check-in reminders for the Portland trip"], ago: 9 * day, source: "schedule", settled: true },
  ];

  const db = new Database(join(home, "skishes.db"));
  const now = Date.now();
  for (const thread of threads) {
    const agentId = ids.get(thread.agent)!;
    const created = await call<{ id: string }>("POST", "/api/threads", {
      agentId,
      ...(thread.source === "schedule" ? { source: "schedule" } : {}),
    });
    for (const text of thread.messages) {
      await call("POST", `/api/threads/${created.id}/messages`, { text });
      await waitForIdle(created.id);
    }
    if (thread.settled) await call("PATCH", `/api/threads/${created.id}`, { settled: true });
    // The API has no way to set a thread's age or a Discord or Slack origin, so the demo writes them.
    const at = now - thread.ago;
    db.query("UPDATE threads SET created_at = ?1, updated_at = ?1 WHERE id = ?2").run(at, created.id);
    db.query("UPDATE messages SET created_at = ?1, completed_at = ?1 WHERE thread_id = ?2").run(at, created.id);
    if (thread.settled) db.query("UPDATE threads SET settled_at = ?1 WHERE id = ?2").run(at, created.id);
    if (thread.source === "discord" || thread.source === "slack") {
      db.query("UPDATE threads SET source = ?1 WHERE id = ?2").run(thread.source, created.id);
    }
  }
  db.close();

  // Sign-in turns on with a password, which is how a household runs Skishes. It also shows Sign out.
  await call("PATCH", "/api/auth/me", { name: "Sam", username: "demo", newPassword: DEMO_PASSWORD });

  // The private space needs sign-in, so it comes last.
  await call("POST", "/api/private-space", { passcode: DEMO_PASSCODE });
  for (const [name, text] of [["Journal", "Today was long, but the garden looks great"], ["Ledger", "What did we spend on the surprise party?"]] as const) {
    const agent = await call<{ id: string }>("POST", "/api/agents", { name, instructions: "Keep this between us.", harness: "fake", private: true });
    const thread = await call<{ id: string }>("POST", "/api/threads", { agentId: agent.id });
    await call("POST", `/api/threads/${thread.id}/messages`, { text });
    await waitForIdle(thread.id);
  }
  await call("POST", "/api/private-space/lock");
}

async function waitForIdle(threadId: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    const thread = await call<{ thread?: { status: string }; status?: string }>("GET", `/api/threads/${threadId}`);
    if ((thread.thread?.status ?? thread.status) !== "running") return;
    await Bun.sleep(50);
  }
}

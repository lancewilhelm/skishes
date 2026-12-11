import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App } from "../src/app.ts";
import { resolvePaths } from "../src/config.ts";
import { FakeHarness } from "../src/harness/fake.ts";
import { captureConsole, HostLog } from "../src/host-log.ts";
import { browserClient } from "./fixtures/browser-client.ts";
import { createTestApp } from "./fixtures/test-app.ts";

const apps: App[] = [];
const homes: string[] = [];

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.stop()));
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function home(): string {
  const dir = mkdtempSync(join(tmpdir(), "skishes-host-log-"));
  homes.push(dir);
  return dir;
}

test("the host log lists the newest entries first, filters problems, and keeps one older file", () => {
  const dir = home();
  const log = new HostLog(dir, 200);
  for (let index = 1; index <= 8; index++) {
    log.record(index % 2 ? "info" : "error", "test", `Entry ${index}`, { index: String(index), empty: "", none: undefined });
  }
  expect(existsSync(join(dir, "logs", "host.1.jsonl"))).toBe(true);

  const all = log.list();
  expect(all[0]).toMatchObject({ level: "error", source: "test", message: "Entry 8", context: { index: "8" } });
  expect(all.map((entry) => entry.message)).toEqual(all.map((_, index) => `Entry ${8 - index}`));
  // Rotation keeps one older file, so the oldest entries drop off.
  expect(all.length).toBeLessThan(8);
  expect(log.list({ filter: "problems" }).every((entry) => entry.level === "error")).toBe(true);
  expect(log.list({ limit: 2 }).map((entry) => entry.message)).toEqual(["Entry 8", "Entry 7"]);

  log.record("warn", "test", "x".repeat(10_000));
  expect(log.list({ limit: 1 })[0]!.message).toHaveLength(4_000);
});

test("console capture copies host output into the log and restores the console", () => {
  const log = new HostLog(home());
  const quiet = { log: console.log, warn: console.warn, error: console.error };
  console.log = console.warn = console.error = () => {};
  const restore = captureConsole(log);
  try {
    console.error("Skishes could not post a card:", new Error("Card missing"));
    console.warn("Slow provider: %d ms", 900);
  } finally {
    restore();
    Object.assign(console, quiet);
  }
  const [warning, error] = log.list();
  expect(warning).toMatchObject({ level: "warn", source: "host", message: "Slow provider: 900 ms" });
  expect(error).toMatchObject({ level: "error", source: "host" });
  expect(error!.message).toContain("Skishes could not post a card: Error: Card missing");
});

test("a failed answer is logged with its context, and only the owner can read the log", async () => {
  const paths = resolvePaths({ SKISHES_HOME: home() });
  const app = createTestApp({
    paths, hostname: "127.0.0.1", port: 0, harnessOverride: "fake",
    harnesses: [new FakeHarness({ fail: "Claude Code rejected the request: API Error: 400" })],
  });
  apps.push(app);
  const url = app.url.href.replace(/\/$/, "");
  const owner = browserClient(url).client;
  const thread = await owner.createThread();
  await owner.sendMessage(thread.id, "A private question");
  await app.chat.idle();

  const [entry] = await owner.getHostLog({ filter: "problems" });
  expect(entry).toMatchObject({
    level: "error",
    source: "turn",
    message: "Claude Code rejected the request: API Error: 400",
    context: { thread: thread.id, harness: "fake", trigger: "chat", session: "new" },
  });
  // The log records where the answer failed, not what anyone wrote.
  expect(readFileSync(join(paths.home, "logs", "host.jsonl"), "utf8")).not.toContain("A private question");

  await owner.updateAccount({ newPassword: "owner-password" });
  await owner.createPerson({ name: "Member", username: "member", password: "member-password" });
  const member = browserClient(url).client;
  await member.login({ username: "member", password: "member-password" });
  await expect(member.getHostLog()).rejects.toMatchObject({ status: 403 });
});

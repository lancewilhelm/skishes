import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createApp } from "../src/app.ts";
import { resolvePaths } from "../src/config.ts";
import { HostLock, HostLockedError } from "../src/host-lock.ts";
import { testHosts } from "./fixtures/test-app.ts";

const { apps, defer, start, tempHome } = testHosts();
const HOLDER = join(import.meta.dir, "fixtures", "hold-host-lock.ts");
const MAIN = join(import.meta.dir, "..", "src", "main.ts");

/** Starts the lock holder in its own process and waits for its first line. */
async function spawnHolder(mode: "hold" | "try", home: string) {
  const proc = Bun.spawn([process.execPath, HOLDER, mode, home], { stdout: "pipe", stderr: "inherit" });
  defer(() => proc.kill("SIGKILL"));
  const reader = proc.stdout.getReader();
  const { value } = await reader.read();
  reader.releaseLock();
  return { proc, line: new TextDecoder().decode(value).trim() };
}

function takeError(home: string): HostLockedError {
  try {
    HostLock.take(home).release();
  } catch (error) {
    if (error instanceof HostLockedError) return error;
    throw error;
  }
  throw new Error("The lock was free.");
}

describe("one host per data folder", () => {
  test("a second host on the same folder stops before it touches the first host's state", async () => {
    const first = start();
    const task = await first.client.createScheduledTask("default", {
      name: "Check", script: "true", schedule: { type: "interval", everyMinutes: 30 },
    });
    // A run in progress on the first host. Startup recovery would mark it interrupted.
    first.app.store.db.run("UPDATE scheduled_tasks SET last_run_status = 'running' WHERE id = ?", [task.id]);

    const paths = resolvePaths({ SKISHES_HOME: first.home });
    let refused: unknown;
    try {
      apps.push(createApp({ paths, hostname: "127.0.0.1", port: 0 }));
    } catch (error) {
      refused = error;
    }
    expect(refused).toBeInstanceOf(HostLockedError);
    expect((refused as HostLockedError).owner).toMatchObject({ pid: process.pid, url: first.app.url.href });
    expect((refused as Error).message).toContain(first.app.url.href);
    expect(first.app.store.getScheduledTask(task.id)?.lastRunStatus).toBe("running");
    expect((await first.client.listScheduledTasks("default"))[0]!.lastRunStatus).toBe("running");

    // Another folder is another household, so its host starts beside the first one.
    const other = start();
    expect(await other.client.listScheduledTasks("default")).toEqual([]);

    // After a clean stop, the next host owns the folder and recovers the unfinished run.
    apps.splice(apps.indexOf(first.app), 1);
    await first.app.stop();
    expect(existsSync(join(first.home, "host.json"))).toBe(false);
    const next = start({}, first.home);
    expect((await next.client.listScheduledTasks("default"))[0]!.lastRunStatus).toBe("interrupted");
  });

  test("a live host keeps the lock while paused, and a crash releases it", async () => {
    const home = tempHome();
    const { proc, line } = await spawnHolder("hold", home);
    expect(line).toBe("held");
    expect(takeError(home).owner?.pid).toBe(proc.pid);

    // A paused host may resume at any moment, so nobody can take over from it.
    proc.kill("SIGSTOP");
    expect(takeError(home).owner?.pid).toBe(proc.pid);
    proc.kill("SIGCONT");

    proc.kill("SIGKILL");
    await proc.exited;
    // The crashed host left its owner file behind. The lock is free anyway.
    expect(JSON.parse(readFileSync(join(home, "host.json"), "utf8")).pid).toBe(proc.pid);
    const lock = HostLock.take(home);
    expect(existsSync(join(home, "host.lock-journal"))).toBe(false);
    expect(JSON.parse(readFileSync(join(home, "host.json"), "utf8")).pid).toBe(process.pid);
    lock.release();
    expect(existsSync(join(home, "host.json"))).toBe(false);
  });

  test("a refused attempt inside the holding process keeps the lock held", async () => {
    const home = tempHome();
    const lock = HostLock.take(home);
    defer(() => lock.release());
    // Closing a refused connection must not drop the holder's POSIX lock on the same file.
    expect(takeError(home).owner?.pid).toBe(process.pid);
    expect((await spawnHolder("try", home)).line).toBe("busy");
    lock.release();
    expect((await spawnHolder("try", home)).line).toBe("held");
  });

  test("a host that fails to start releases the lock", async () => {
    const home = tempHome();
    // The database path is a folder, so the host fails after it has taken the lock.
    const paths = resolvePaths({ SKISHES_HOME: home });
    expect(() => createApp({ paths: { ...paths, db: home }, hostname: "127.0.0.1", port: 0 })).toThrow();
    HostLock.take(home).release();
    expect((await spawnHolder("try", home)).line).toBe("held");
  });

  test("a clean shutdown releases the lock for the next host", async () => {
    const home = tempHome();
    const { proc } = await spawnHolder("hold", home);
    proc.kill("SIGTERM");
    expect(await proc.exited).toBe(0);
    expect(existsSync(join(home, "host.json"))).toBe(false);
    expect((await spawnHolder("try", home)).line).toBe("held");
  });

  test("acquire waits for a host that is stopping", async () => {
    const home = tempHome();
    const { proc } = await spawnHolder("hold", home);
    let waited: HostLockedError | null = null;
    setTimeout(() => proc.kill("SIGTERM"), 300);
    const lock = await HostLock.acquire(home, { waitMs: 5_000, onWait: (error) => (waited = error) });
    expect(waited).not.toBeNull();
    expect(lock.held).toBe(true);
    lock.release();
    await expect(HostLock.acquire(home, { waitMs: 0 })).resolves.toBeInstanceOf(HostLock);
  });

  test("two serve processes started together on different ports leave one host running", async () => {
    const home = tempHome();
    const base = 20_000 + Math.floor(Math.random() * 20_000);
    const spawnServe = (port: number) => {
      const proc = Bun.spawn([process.execPath, MAIN, "serve"], {
        env: {
          ...process.env,
          SKISHES_HOME: home,
          SKISHES_PORT: String(port),
          SKISHES_HARNESS: "fake",
          SKISHES_DISABLE_UPDATES: "1",
        },
        stdout: "pipe",
        stderr: "pipe",
      });
      defer(() => proc.kill("SIGKILL"));
      return proc;
    };
    const procs = [spawnServe(base), spawnServe(base + 1)];
    const outputs = procs.map((proc) => new Response(proc.stdout).text());
    const firstExit = await Promise.race(procs.map((proc, index) => proc.exited.then((code) => ({ index, code }))));
    const refused = procs[firstExit.index]!;
    const running = procs[1 - firstExit.index]!;
    expect(firstExit.code).toBe(1);
    expect(await new Response(refused.stderr).text()).toContain(`Another Skishes host is already using ${home}`);
    expect(await outputs[firstExit.index]).toContain("Waiting up to 5 seconds");

    const runningPort = base + (1 - firstExit.index);
    expect((await fetch(`http://127.0.0.1:${runningPort}/api/health`)).ok).toBe(true);
    const log = readFileSync(join(home, "logs", "host.jsonl"), "utf8");
    expect(log).toContain(`A second Skishes process (${refused.pid}) tried to start on this data folder and stopped.`);

    running.kill("SIGTERM");
    expect(await running.exited).toBe(0);
    expect(await outputs[1 - firstExit.index]).toContain("Stopping Skishes");
    expect(existsSync(join(home, "host.json"))).toBe(false);
  }, 30_000);
});

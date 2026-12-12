// Starts a disposable Skishes host for the benchmark from this checkout's source. Its data folder
// is new and empty, so the person's own host and data are never touched.

import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export interface BenchHost {
  url: string;
  home: string;
  pid: number;
  /** Milliseconds from launch until `/api/health` first answered. */
  startupMs: number;
  stop(options?: { keepData?: boolean }): Promise<void>;
}

const REPO = resolve(import.meta.dir, "..", "..");
const PASSED_ENV = ["HOME", "USER", "LOGNAME", "PATH", "SHELL", "TMPDIR", "LANG", "LC_ALL", "TERM", "CLAUDE_CONFIG_DIR"];

/**
 * Starts the host. With `auth`, the host uses the provider sign-ins in that folder (such as
 * `~/.skishes-verify/auth`, which `skishes-verify.sh login chatgpt` fills). With `fake`, every turn
 * goes to Skishes' fake provider, which tests the runner without a model.
 */
export async function startHost(options: { auth?: string; fake?: boolean; log: string; env?: Record<string, string>; command?: string[] }): Promise<BenchHost> {
  const home = mkdtempSync(join(tmpdir(), "skishes-bench-"));
  if (options.auth) {
    if (!existsSync(options.auth)) throw new Error(`No sign-ins at ${options.auth}. Run skishes-verify.sh login chatgpt first.`);
    symlinkSync(resolve(options.auth), join(home, "auth"));
  }
  mkdirSync(join(home, "logs"), { recursive: true });
  const port = freePort();
  const env: Record<string, string> = {};
  for (const name of PASSED_ENV) if (process.env[name]) env[name] = process.env[name]!;
  Object.assign(env, { SKISHES_HOME: home, SKISHES_PORT: String(port), SKISHES_HOST: "127.0.0.1" });
  if (options.fake) env.SKISHES_HARNESS = "fake";
  Object.assign(env, options.env ?? {});
  const launchedAt = performance.now();
  const proc = Bun.spawn(options.command ?? ["bun", "apps/server/src/main.ts", "serve"], {
    cwd: REPO,
    env,
    stdin: "ignore",
    stdout: Bun.file(options.log),
    stderr: Bun.file(options.log),
  });
  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 60_000;
  for (;;) {
    if (proc.exitCode !== null) throw new Error(`The host exited with code ${proc.exitCode}. See ${options.log}.`);
    try {
      const res = await fetch(`${url}/api/health`);
      if (res.ok) break;
    } catch {}
    if (Date.now() > deadline) {
      proc.kill();
      throw new Error(`The host did not start within 60 seconds. See ${options.log}.`);
    }
    await Bun.sleep(25);
  }
  const startupMs = performance.now() - launchedAt;
  return {
    url,
    home,
    pid: proc.pid,
    startupMs,
    async stop({ keepData = false } = {}) {
      proc.kill("SIGTERM");
      await Promise.race([proc.exited, Bun.sleep(10_000)]);
      if (proc.exitCode === null) proc.kill("SIGKILL");
      // Removes the link to the sign-ins, never the sign-ins themselves.
      if (!keepData) rmSync(home, { recursive: true, force: true });
    },
  };
}

function freePort(): number {
  const server = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const port = server.port;
  server.stop(true);
  return port;
}

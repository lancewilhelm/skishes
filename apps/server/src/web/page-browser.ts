import { mkdirSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { startCommandProxy } from "../command-proxy.ts";
import { macChromium } from "../computers/install.ts";
import { killGroup, prepareMacBrowser } from "../computers/mac-launch.ts";
import { makeHostTemp } from "../host-temp.ts";
import { bubblewrapComputerCommand } from "../linux-script-runner.ts";
import { bundle } from "../script-runner.ts";
import type { BrowserPage } from "./page-browser-worker.ts";

const TIMEOUT_MS = 35_000;
const SYSTEM_PATH = "/usr/sbin:/usr/bin:/sbin:/bin";
let workerBundle: Promise<string> | undefined;

/** macOS has its own sandbox, so only Linux has `bwrap`. */
function programs(): { bwrap: string | null; chromium: string } | null {
  if (process.platform === "darwin") {
    const chromium = macChromium();
    return chromium ? { bwrap: null, chromium } : null;
  }
  if (process.platform !== "linux") return null;
  const bwrap = Bun.which("bwrap", { PATH: SYSTEM_PATH });
  const chromium = Bun.which("chromium", { PATH: "/usr/lib/chromium:/usr/lib64/chromium" }) ?? Bun.which("chromium", { PATH: SYSTEM_PATH });
  return bwrap && chromium ? { bwrap, chromium } : null;
}

export function hasPageBrowser(): boolean {
  return programs() !== null;
}

/**
 * Opens pages in a sandboxed Chromium that has no screen, no sign-ins, and a new profile each time. Like an agent's
 * computer, it reaches the network only through a proxy that refuses private addresses, except those in `lan`.
 */
export class PageBrowser {
  private last: Promise<unknown> = Promise.resolve();

  /** One Chromium runs at a time, because each needs hundreds of megabytes. */
  open(urls: string[], signal: AbortSignal, lan: readonly string[] = []): Promise<BrowserPage[]> {
    const next = this.last.then(() => run(urls, signal, lan));
    this.last = next.catch(() => {});
    return next;
  }
}

async function run(urls: string[], signal: AbortSignal, lan: readonly string[]): Promise<BrowserPage[]> {
  signal.throwIfAborted();
  const found = programs();
  if (!found) throw new Error(process.platform === "darwin" ? "Chrome or Chromium is not installed." : "Chromium or bubblewrap is not installed.");
  const directory = makeHostTemp("page");
  const profile = join(directory, "profile");
  const control = join(directory, "control");
  let proxy: Awaited<ReturnType<typeof startCommandProxy>> | undefined;
  try {
    for (const folder of [profile, control]) mkdirSync(folder, { mode: 0o700 });
    const compiled = Bun.main.startsWith("/$bunfs/");
    if (!compiled) {
      workerBundle ??= bundle(join(import.meta.dir, "page-browser-worker.ts"), "Skishes could not build its page browser.")
        .catch((error: unknown) => { workerBundle = undefined; throw error; });
      await Bun.write(join(control, "worker.js"), await workerBundle);
    }
    if (!found.bwrap) {
      const prepared = await prepareMacBrowser({
        chromium: found.chromium, profile, control, lan, runtime: realpathSync(process.execPath),
        entry: compiled ? "__page-browser" : join(control, "worker.js"), args: urls,
      });
      proxy = prepared.proxy;
      return await readOnMac(prepared, profile, signal);
    }
    proxy = await startCommandProxy(join(control, "proxy.sock"), lan);
    const child = Bun.spawn(bubblewrapComputerCommand(found.bwrap, profile, control, realpathSync(process.execPath), [
      "/run/skishes", compiled ? "__page-browser" : "/run/skishes-computer/worker.js", found.chromium, ...urls,
    ]), {
      env: { HOME: "/home/skishes", PATH: "/usr/bin:/bin", LANG: "C.UTF-8", XDG_RUNTIME_DIR: "/tmp" },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
      killSignal: "SIGKILL",
    });
    const out = await new Response(child.stdout).text();
    await child.exited;
    signal.throwIfAborted();
    return readPages(out);
  } finally {
    proxy?.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

/** Like the Linux run, but the whole process group has to be stopped, because Seatbelt does not end Chromium's other processes. */
async function readOnMac({ command, env }: { command: string[]; env: Record<string, string> }, cwd: string, signal: AbortSignal): Promise<BrowserPage[]> {
  const limit = AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]);
  limit.throwIfAborted();
  const child = Bun.spawn(command, { env, cwd, detached: true, stdin: "pipe", stdout: "pipe", stderr: "ignore" });
  const kill = () => killGroup(child.pid);
  limit.addEventListener("abort", kill, { once: true });
  try {
    const out = await new Response(child.stdout).text();
    await child.exited;
    signal.throwIfAborted();
    return readPages(out);
  } finally {
    limit.removeEventListener("abort", kill);
    kill();
  }
}

function readPages(out: string): BrowserPage[] {
  return out.split("\n").filter((line) => line.endsWith("}")).map((line) => JSON.parse(line) as BrowserPage);
}

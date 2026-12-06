import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { startCommandProxy, type CommandAccess } from "./command-proxy.ts";
import { bubblewrapShellCommand, LINUX_SCRIPT_PATH } from "./linux-script-runner.ts";
import { MAC_SCRIPT_PATH, macShellCommand } from "./mac-script-runner.ts";
import type { ScriptRunner } from "./script-runner.ts";

/** The folders that an agent's own commands may use. Each one is a real path. */
export interface ShellPaths {
  /** Where commands start. */
  workspace: string;
  /** The agent's home folder. Packages that the agent installs stay here between turns. */
  home: string;
  /** A temporary folder that lasts for one turn. */
  temp: string;
  /** Other folders that the agent was granted. */
  writable: string[];
  network: boolean;
}

export interface CommandResult {
  output: string;
  /** Null when the command did not finish. */
  exitCode: number | null;
  timedOut: boolean;
}

/** Output kept from one command: its start and its end. */
const OUTPUT_HEAD = 20_000;
const OUTPUT_TAIL = 10_000;

/**
 * Runs an agent's commands for one turn of Staf's agent loop, each in the sandbox that
 * scheduled scripts use, widened to the agent's home folder, granted folders, and network.
 * Each command runs on its own: a `cd` or an exported variable does not carry over. The
 * turn's temporary folder is deleted by `close`.
 */
export class AgentShell {
  private prepared: ShellPaths | null = null;

  constructor(
    private readonly runner: ScriptRunner,
    private readonly folders: { workspace: string; home: string; writable: string[]; network: boolean },
    private readonly access?: CommandAccess,
  ) {}

  async run(command: string, options: { cwd?: string; timeoutMs: number; signal: AbortSignal }): Promise<CommandResult> {
    const runner = this.runner;
    const fullAccess = this.access?.fullAccess === true && this.folders.network;
    if (!fullAccess && runner.kind !== "mac-sandbox" && runner.kind !== "bubblewrap") {
      const reason = runner.kind === "refused" ? runner.reason : "Staf can run an agent's commands only in its sandbox.";
      return { output: reason, exitCode: null, timedOut: false };
    }
    const paths = this.paths();
    const cwd = options.cwd ?? paths.workspace;
    // Join stderr to stdout, so that the output reads in order.
    const script = `exec 2>&1\n${command}`;
    const mac = runner.kind === "mac-sandbox";
    const network = paths.network && !fullAccess ? await prepareProxy(mac, this.access?.lan ?? []) : null;
    try {
      const argv = fullAccess ? ["/bin/sh", "-c", script] : runner.kind === "bubblewrap"
        ? bubblewrapShellCommand(runner.bwrap, paths, cwd, script, network?.relay)
        : macShellCommand(paths, script, network?.macPort);
      return await this.runProcess(argv, paths, cwd, mac, network?.url, options);
    } finally {
      network?.close();
    }
  }

  private async runProcess(
    argv: string[], paths: ShellPaths, cwd: string, mac: boolean, proxy: string | undefined,
    options: { timeoutMs: number; signal: AbortSignal },
  ): Promise<CommandResult> {
    options.signal.throwIfAborted();
    const proc = Bun.spawn(argv, {
      cwd,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      // The command leads a new process group, so one signal reaches every process it starts.
      detached: true,
      env: {
        HOME: paths.home,
        TMPDIR: mac ? paths.temp : "/tmp",
        PATH: [`${paths.home}/.local/bin`, ...(mac ? ["/opt/homebrew/bin", "/usr/local/bin", ...MAC_SCRIPT_PATH] : LINUX_SCRIPT_PATH), "/usr/sbin", "/sbin"].join(":"),
        LANG: "en_US.UTF-8",
        TERM: "dumb",
        PAGER: "cat",
        GIT_PAGER: "cat",
        ...(proxy ? { http_proxy: proxy, https_proxy: proxy, HTTP_PROXY: proxy, HTTPS_PROXY: proxy } : {}),
      },
    });
    const output = readCapped(proc.stdout);
    let timedOut = false;
    const stop = () => {
      killProcessGroup(proc.pid);
      // A process outside the group can still hold the pipe open, so stop reading too.
      output.cancel();
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, options.timeoutMs);
    options.signal.addEventListener("abort", stop);
    try {
      const exitCode = await proc.exited;
      // Nothing that the command started outlives it.
      killProcessGroup(proc.pid);
      const text = await output.done;
      return { output: text, exitCode: timedOut || options.signal.aborted ? null : exitCode, timedOut };
    } finally {
      clearTimeout(timer);
      options.signal.removeEventListener("abort", stop);
    }
  }

  /** Deletes the turn's temporary folder. */
  close(): void {
    if (this.prepared) rmSync(this.prepared.temp, { recursive: true, force: true });
    this.prepared = null;
  }

  /** The real paths of the folders that commands use. The first call makes the home and temporary folders. */
  paths(): ShellPaths {
    if (this.prepared) return this.prepared;
    mkdirSync(this.folders.home, { recursive: true, mode: 0o700 });
    // Keep the path short and outside every folder that the agent can write.
    const temp = mkdtempSync(process.platform === "darwin" ? "/private/tmp/staf-turn-" : "/tmp/staf-turn-");
    const existing = this.folders.writable.flatMap((folder) => {
      try {
        return [realpathSync(folder)];
      } catch {
        return [];
      }
    });
    this.prepared = {
      workspace: realpathSync(this.folders.workspace),
      home: realpathSync(this.folders.home),
      temp,
      writable: existing,
      network: this.folders.network,
    };
    return this.prepared;
  }
}

const RELAY_PORT = 3128;
let relaySource: Promise<string> | undefined;

async function buildRelay(): Promise<string> {
  const build = await Bun.build({ entrypoints: [join(import.meta.dir, "command-relay.ts")], target: "bun" });
  if (!build.success || !build.outputs[0]) throw new Error("Could not build the sandbox network relay.");
  return build.outputs[0].text();
}

async function prepareProxy(mac: boolean, lan: readonly string[]) {
  if (mac) {
    const proxy = await startCommandProxy(null, lan);
    if (!proxy.port) {
      proxy.close();
      throw new Error("The command proxy could not open a port.");
    }
    return { macPort: proxy.port, url: `http://127.0.0.1:${proxy.port}`, close: proxy.close };
  }
  const dir = mkdtempSync("/tmp/staf-proxy-");
  try {
    const socket = join(dir, "proxy.sock");
    const runtime = realpathSync(process.execPath);
    const compiled = Bun.main.startsWith("/$bunfs/");
    const entry = join(dir, "relay.js");
    if (!compiled) await Bun.write(entry, await (relaySource ??= buildRelay()));
    const proxy = await startCommandProxy(socket, lan);
    return {
      url: `http://127.0.0.1:${RELAY_PORT}`,
      relay: { dir, runtime, relay: [runtime, compiled ? "__command-relay" : entry, socket, String(RELAY_PORT)] },
      close() {
        proxy.close();
        rmSync(dir, { recursive: true, force: true });
      },
    };
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

/** Reads a stream to its end, keeping its first and last few thousand characters. */
function readCapped(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader();
  const done = (async () => {
    const decoder = new TextDecoder();
    let head = "";
    let tail = "";
    let dropped = false;
    for (;;) {
      const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true as const }));
      if (done) break;
      const text = decoder.decode(value, { stream: true });
      if (head.length < OUTPUT_HEAD) {
        const room = OUTPUT_HEAD - head.length;
        head += text.slice(0, room);
        tail = text.slice(room);
      } else {
        tail += text;
      }
      if (tail.length > OUTPUT_TAIL) {
        tail = tail.slice(-OUTPUT_TAIL);
        dropped = true;
      }
    }
    return dropped ? `${head}\n… (output cut) …\n${tail}` : head + tail;
  })();
  return { done, cancel: () => void reader.cancel().catch(() => {}) };
}

function killProcessGroup(pid: number): void {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {}
}

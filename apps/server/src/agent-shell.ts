import { closeSync, constants, mkdirSync, openSync, realpathSync, rmSync, writeSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { startCommandProxy, type CommandAccess } from "./command-proxy.ts";
import { isFolder, type HostLimits } from "./host-places.ts";
import { makeHostTemp } from "./host-temp.ts";
import { bubblewrapHostCommand, bubblewrapShellCommand, LINUX_SCRIPT_PATH } from "./linux-script-runner.ts";
import { MAC_SCRIPT_PATH, macHostCommand, macShellCommand } from "./mac-script-runner.ts";
import { existingFolders, ownFolder } from "./real-folders.ts";
import { RunScopes } from "./run-scope.ts";
import { bundle, type ScriptRunner } from "./script-runner.ts";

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
  /** Folders that the agent may read but not change, such as the person's skills. */
  readable: string[];
  network: boolean;
  /** Whether commands run directly on the host, which only the host owner grants. */
  hostCommands: boolean;
  /** Whether host commands run with limits (see host-places.ts). */
  hostLimited: boolean;
}

interface CommandResult {
  output: string;
  /** Null when the command did not finish. */
  exitCode: number | null;
  timedOut: boolean;
  spilledOutputPath?: string;
}

const DEFAULT_OUTPUT_HEAD = 20_000;
const DEFAULT_OUTPUT_TAIL = 10_000;
export const DEFAULT_MAX_SPILL_BYTES = 10 * 1024 * 1024;

/**
 * Runs an agent's commands for one turn of Skishes' agent loop, each in the sandbox that
 * scheduled scripts use, widened to the agent's home folder, granted folders, and network.
 * An agent that the host owner gave host access runs its commands on the host instead, and
 * its network setting still decides whether they reach the network. Each command runs on its
 * own: a `cd` or an exported variable does not carry over. When a command ends, times out, or
 * is stopped, every process that belongs to it is stopped too (see run-scope.ts). The turn's
 * temporary folder is deleted by `close`.
 */
export class AgentShell {
  private prepared: ShellPaths | null = null;
  private commandCount = 0;

  constructor(
    private readonly runner: ScriptRunner,
    private readonly folders: { workspace: string; home: string; writable: string[]; readable?: string[]; network: boolean; hostCommands?: boolean; hostLimited?: boolean },
    private readonly access?: CommandAccess,
    private readonly limits?: { headChars?: number; tailChars?: number; maxSpillBytes?: number },
    private readonly scopes: RunScopes = RunScopes.forProcess(),
    /** Works out a host command's limits just before it runs. */
    private readonly limitsFor?: (folders: { writable: string[]; readable: string[] }) => HostLimits | null,
  ) {}

  /** Whether commands run on the host with limits (see host-places.ts). */
  get limited(): boolean {
    return this.folders.hostCommands === true && this.folders.hostLimited === true;
  }

  async run(command: string, options: { cwd?: string; timeoutMs: number; signal: AbortSignal }): Promise<CommandResult> {
    const runner = this.runner;
    const host = this.folders.hostCommands === true;
    const sandboxed = runner.kind === "mac-sandbox" || runner.kind === "bubblewrap";
    const { limited } = this;
    // A host command with network and no limits needs no sandbox.
    if (!sandboxed && !(host && this.folders.network && !limited)) {
      const reason = limited
        ? "This agent's commands run on the host with limits, which need bubblewrap on this computer. Install bubblewrap and restart Skishes, or ask the host owner to change the agent's access."
        : host
        ? "This agent's commands run on the host with networking off, which needs bubblewrap on this computer. Turn the agent's networking on, or install bubblewrap."
        : runner.kind === "refused" ? runner.reason : "Skishes can run an agent's commands only in its sandbox.";
      return { output: reason, exitCode: null, timedOut: false };
    }
    const paths = this.paths();
    const limits = limited
      ? this.limitsFor?.({ writable: [paths.workspace, paths.home, paths.temp, ...paths.writable], readable: paths.readable }) ?? null
      : null;
    // The limits are part of the grant, so without them the command does not run.
    if (limited && !limits) return { output: "Skishes could not work out this command's limits, so it did not run it.", exitCode: null, timedOut: false };
    const cwd = options.cwd ?? paths.workspace;
    const fileName = `command-${++this.commandCount}-${crypto.randomUUID().slice(0, 8)}.txt`;
    const spillHostPath = join(paths.temp, fileName);
    const spillDisplayPath = runner.kind === "bubblewrap" && !host ? `/tmp/${fileName}` : spillHostPath;
    // Join stderr to stdout, so that the output reads in order.
    const script = `exec 2>&1\n${command}`;
    const mac = runner.kind === "mac-sandbox";
    const scope = this.scopes.start();
    let network: Awaited<ReturnType<typeof prepareProxy>> | null = null;
    try {
      network = paths.network && !host ? await prepareProxy(mac, this.access?.lan ?? []) : null;
      const marks = mac ? scope.seatbelt() : undefined;
      const argv = host
        ? paths.network && !limits ? ["/bin/sh", "-c", script]
          : runner.kind === "bubblewrap"
            ? bubblewrapHostCommand(runner.bwrap, cwd, script, { network: paths.network, limits, cover: this.scopes.cover() })
            : macHostCommand(script, { network: paths.network, limits }, marks)
        : runner.kind === "bubblewrap"
          ? bubblewrapShellCommand(runner.bwrap, paths, cwd, script, network?.relay)
          : macShellCommand(paths, script, network?.macPort, marks);
      const tmp = mac || host ? paths.temp : "/tmp";
      return await this.runProcess(argv, paths, cwd, { mac, tmp, env: scope.env }, network?.url, { spillHostPath, spillDisplayPath }, options, () => scope.end());
    } finally {
      // A command that failed to start still made the scope's markers.
      scope.end();
      network?.close();
    }
  }

  private async runProcess(
    argv: string[], paths: ShellPaths, cwd: string, setting: { mac: boolean; tmp: string; env: Record<string, string> },
    proxy: string | undefined,
    spill: { spillHostPath: string; spillDisplayPath: string },
    options: { timeoutMs: number; signal: AbortSignal },
    endScope: () => void,
  ): Promise<CommandResult> {
    options.signal.throwIfAborted();
    const { mac } = setting;
    const proc = Bun.spawn(argv, {
      cwd,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      // The command leads a new process group, so one signal reaches every process it starts.
      detached: true,
      env: {
        ...setting.env,
        HOME: paths.home,
        TMPDIR: setting.tmp,
        PATH: this.searchPath(paths, mac),
        LANG: "en_US.UTF-8",
        TERM: "dumb",
        PAGER: "cat",
        GIT_PAGER: "cat",
        ...(proxy ? { http_proxy: proxy, https_proxy: proxy, HTTP_PROXY: proxy, HTTPS_PROXY: proxy } : {}),
      },
    });
    const output = readCapped(proc.stdout, {
      headChars: Math.max(0, Math.floor(this.limits?.headChars ?? DEFAULT_OUTPUT_HEAD)),
      tailChars: Math.max(0, Math.floor(this.limits?.tailChars ?? DEFAULT_OUTPUT_TAIL)),
      maxSpillBytes: Math.max(0, Math.floor(this.limits?.maxSpillBytes ?? DEFAULT_MAX_SPILL_BYTES)),
      ...spill,
    });
    let timedOut = false;
    const stop = () => {
      killProcessGroup(proc.pid);
      endScope();
      // A process that no sweep can find can still hold the pipe open, so stop reading too.
      output.cancel();
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, options.timeoutMs);
    options.signal.addEventListener("abort", stop);
    try {
      const exitCode = await proc.exited;
      // Nothing that the command started outlives it: first its group, then any process that
      // left the group but still carries the run's marks.
      killProcessGroup(proc.pid);
      endScope();
      const { text, spilledOutputPath } = await output.done;
      return {
        output: text,
        exitCode: timedOut || options.signal.aborted ? null : exitCode,
        timedOut,
        ...(spilledOutputPath ? { spilledOutputPath } : {}),
      };
    } finally {
      clearTimeout(timer);
      options.signal.removeEventListener("abort", stop);
    }
  }

  /**
   * The folders where a command looks for programs. Host commands also get the folders in the
   * person's command-access.json. Being on `PATH` opens nothing: a limited command passes over a
   * folder that its limits block.
   */
  private searchPath(paths: ShellPaths, mac: boolean): string {
    const own = `${paths.home}/.local/bin`;
    const system = [...(mac ? ["/opt/homebrew/bin", "/usr/local/bin", ...MAC_SCRIPT_PATH] : LINUX_SCRIPT_PATH), "/usr/sbin", "/sbin"];
    if (!paths.hostCommands) return [own, ...system].join(":");
    const extra = (this.access?.extraPaths ?? []).filter(isFolder);
    const inherited = this.access?.inheritHostPath
      ? (process.env.PATH ?? "").split(":").filter((path) => isAbsolute(path) && isFolder(path))
      : [];
    return [...new Set([own, ...extra, ...system, ...inherited])].join(":");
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
    const workspace = ownFolder(this.folders.workspace);
    const home = ownFolder(this.folders.home);
    const writable = existingFolders(this.folders.writable);
    this.prepared = {
      workspace,
      home,
      temp: makeHostTemp("turn"),
      writable,
      // A folder that the agent may write needs no read-only copy.
      readable: existingFolders(this.folders.readable ?? []).filter((folder) => !writable.includes(folder)),
      network: this.folders.network,
      hostCommands: this.folders.hostCommands === true,
      hostLimited: this.folders.hostCommands === true && this.folders.hostLimited === true,
    };
    return this.prepared;
  }
}

const RELAY_PORT = 3128;
let relaySource: Promise<string> | undefined;

/** Starts the network proxy that a sandboxed command reaches the internet through. `close` stops it. */
export async function prepareProxy(mac: boolean, lan: readonly string[]) {
  if (mac) {
    const proxy = await startCommandProxy(null, lan);
    if (!proxy.port) {
      proxy.close();
      throw new Error("The command proxy could not open a port.");
    }
    return { macPort: proxy.port, url: `http://127.0.0.1:${proxy.port}`, close: proxy.close };
  }
  const dir = makeHostTemp("proxy");
  try {
    const socket = join(dir, "proxy.sock");
    const runtime = realpathSync(process.execPath);
    const compiled = Bun.main.startsWith("/$bunfs/");
    const entry = join(dir, "relay.js");
    if (!compiled) await Bun.write(entry, await (relaySource ??= bundle(join(import.meta.dir, "command-relay.ts"), "Could not build the sandbox network relay.")));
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

function readCapped(
  stream: ReadableStream<Uint8Array>,
  options: {
    headChars: number;
    tailChars: number;
    maxSpillBytes: number;
    spillHostPath: string;
    spillDisplayPath: string;
  },
) {
  const { headChars, tailChars, maxSpillBytes, spillHostPath, spillDisplayPath } = options;
  const reader = stream.getReader();
  const done = (async (): Promise<{ text: string; spilledOutputPath: string | undefined }> => {
    const decoder = new TextDecoder();
    let head = "";
    let tail = "";
    let totalChars = 0;
    let dropped = false;
    let rawChunks: Uint8Array[] = [];
    let pendingUtf8 = new Uint8Array(0);
    let fd: number | null = null;
    let writtenBytes = 0;
    let spillCapped = false;
    let spillFailed = false;

    const closeSpill = () => {
      if (fd === null) return;
      try {
        closeSync(fd);
      } catch {}
      fd = null;
    };

    const writeAll = (targetFd: number, bytes: Uint8Array) => {
      let offset = 0;
      while (offset < bytes.byteLength) {
        const written = writeSync(targetFd, bytes, offset, bytes.byteLength - offset);
        if (written <= 0) throw new Error("Short write while spilling command output.");
        offset += written;
      }
    };

    const writeSpillBytes = (chunk: Uint8Array) => {
      if (spillCapped || spillFailed || fd === null) return;
      const combined = pendingUtf8.byteLength > 0 ? Buffer.concat([pendingUtf8, chunk]) : chunk;
      pendingUtf8 = new Uint8Array(0);
      if (combined.byteLength === 0) return;
      const complete = trimUtf8Boundary(combined);
      if (complete.byteLength < combined.byteLength) {
        pendingUtf8 = combined.slice(complete.byteLength);
      }
      if (complete.byteLength === 0) return;
      // Never negative, because a write never goes past the cap.
      const remaining = maxSpillBytes - writtenBytes;
      try {
        const fits = complete.byteLength <= remaining;
        const slice = fits ? complete : trimUtf8Boundary(complete.subarray(0, remaining));
        writeAll(fd, slice);
        writtenBytes += slice.byteLength;
        if (!fits) {
          spillCapped = true;
          pendingUtf8 = new Uint8Array(0);
        }
      } catch {
        spillFailed = true;
        pendingUtf8 = new Uint8Array(0);
        closeSpill();
      }
    };

    const openAndFlushSpill = () => {
      try {
        const flags =
          constants.O_WRONLY |
          constants.O_CREAT |
          constants.O_EXCL |
          (typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0);
        fd = openSync(spillHostPath, flags, 0o600);
        for (const buffered of rawChunks) writeSpillBytes(buffered);
      } catch {
        spillFailed = true;
        closeSpill();
      } finally {
        rawChunks = [];
      }
    };

    const appendDecoded = (text: string) => {
      if (!text) return;
      totalChars += text.length;
      if (!dropped && head.length + tail.length + text.length > headChars + tailChars) {
        dropped = true;
        openAndFlushSpill();
      }
      if (head.length < headChars) {
        const room = headChars - head.length;
        head += text.slice(0, room);
        tail += text.slice(room);
      } else {
        tail += text;
      }
      if (tail.length > tailChars) {
        tail = tailChars > 0 ? tail.slice(-tailChars) : "";
      }
    };

    try {
      for (;;) {
        const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true as const }));
        if (done) break;
        if (dropped) {
          writeSpillBytes(value);
        } else {
          rawChunks.push(value);
        }
        appendDecoded(decoder.decode(value, { stream: true }));
      }
      appendDecoded(decoder.decode());
    } finally {
      rawChunks = [];
      pendingUtf8 = new Uint8Array(0);
      closeSpill();
    }

    if (!dropped) return { text: head + tail, spilledOutputPath: undefined };
    const omittedChars = Math.max(0, totalChars - head.length - tail.length);
    const omittedLabel = omittedChars.toLocaleString("en-US");
    if (spillFailed) {
      return { text: `${head}\n… (${omittedLabel} chars omitted) …\n${tail}`, spilledOutputPath: undefined };
    }
    const marker = spillCapped
      ? `\n… (${omittedLabel} chars omitted; first ${formatBytesLimit(maxSpillBytes)} saved to ${spillDisplayPath}) …\n`
      : `\n… (${omittedLabel} chars omitted; full output saved to ${spillDisplayPath}) …\n`;
    return { text: `${head}${marker}${tail}`, spilledOutputPath: spillDisplayPath };
  })();
  return { done, cancel: () => void reader.cancel().catch(() => {}) };
}

function formatBytesLimit(bytes: number): string {
  const mb = 1024 * 1024;
  if (bytes >= mb) return bytes % mb === 0 ? `${bytes / mb} MB` : `${(bytes / mb).toFixed(1)} MB`;
  if (bytes >= 1024) return bytes % 1024 === 0 ? `${bytes / 1024} KB` : `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} bytes`;
}

function trimUtf8Boundary(bytes: Uint8Array): Uint8Array {
  const len = bytes.length;
  if (len === 0) return bytes;
  let start = len - 1;
  while (start > 0 && len - start <= 3 && (bytes[start]! & 0xc0) === 0x80) start--;
  const lead = bytes[start]!;
  let expected = 1;
  if ((lead & 0x80) === 0) expected = 1;
  else if ((lead & 0xe0) === 0xc0) expected = 2;
  else if ((lead & 0xf0) === 0xe0) expected = 3;
  else if ((lead & 0xf8) === 0xf0) expected = 4;
  else return bytes.subarray(0, start);
  return len - start < expected ? bytes.subarray(0, start) : bytes;
}

function killProcessGroup(pid: number): void {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {}
}

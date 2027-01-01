import { describePlace, toReadOnlyPlace } from "@skishes/protocol";
import { closeSync, constants, existsSync, mkdirSync, openSync, realpathSync, rmSync, writeSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { startCommandProxy, type CommandAccess } from "./command-proxy.ts";
import { isFolder, within, type HostLimits } from "./host-places.ts";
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

/** How many background processes one agent can have running at a time. */
export const MAX_BACKGROUND_PROCESSES = 4;
/** How long a background process may run before Skishes stops it. */
export const MAX_BACKGROUND_LIFETIME_MS = 30 * 60_000;
/** How much of a background process's newest output Skishes keeps. */
export const MAX_BACKGROUND_OUTPUT_BYTES = 64 * 1024;
/** How many ended background processes of one agent Skishes remembers. */
const MAX_ENDED_PROCESSES = 8;
/** How long `startBackground` waits for the first output. */
const INITIAL_OUTPUT_MS = 1_000;
/** How often Skishes checks that a background process's workspace is still there. */
const WORKSPACE_CHECK_MS = 2_000;

export interface BackgroundProcessInfo {
  id: string;
  command: string;
  status: "running" | "exited";
  /** Null while the process runs, and when Skishes stopped it. */
  exitCode: number | null;
  /** Why Skishes stopped the process, when it did. */
  stopped: string | null;
  startedAt: number;
  endedAt: number | null;
}

/** A background process that the agent cannot start or find. */
export class BackgroundProcessError extends Error {}

/**
 * Runs an agent's commands for one turn of Skishes' agent loop, each in the sandbox that
 * scheduled scripts use, widened to the agent's home folder, granted folders, and network.
 * An agent that the host owner gave host access runs its commands on the host instead, and
 * its network setting still decides whether they reach the network. Each command runs on its
 * own: a `cd` or an exported variable does not carry over. When a command ends, times out, or
 * is stopped, every process that belongs to it is stopped too (see run-scope.ts). The turn's
 * temporary folder is deleted by `close`.
 *
 * `startBackground` is the exception: its process runs on after the command returns and after
 * the turn ends, in the same sandbox, until it exits, the agent stops it, or its time is up.
 */
export class AgentShell {
  private prepared: ShellPaths | null = null;
  private commandCount = 0;
  /** Which revocations this shell's access already takes into account (see `stopBackgroundProcessesIn`). */
  private readonly madeAfter: number;

  constructor(
    private readonly runner: ScriptRunner,
    private readonly folders: { workspace: string; home: string; writable: string[]; readable?: string[]; network: boolean; hostCommands?: boolean; hostLimited?: boolean },
    private readonly access?: CommandAccess,
    private readonly limits?: { headChars?: number; tailChars?: number; maxSpillBytes?: number },
    private readonly scopes: RunScopes = RunScopes.forProcess(),
    /** Works out a host command's limits just before it runs. */
    private readonly limitsFor?: (folders: { writable: string[]; readable: string[] }) => HostLimits | null,
  ) {
    this.madeAfter = revocations.get(this.scopes)?.count ?? 0;
    // A process from an earlier turn must not keep access that the person has taken away since.
    backgroundOf(this.scopes, folders.home)?.stopBeyond(this.grants());
  }

  /** Whether commands run on the host with limits (see host-places.ts). */
  get limited(): boolean {
    return this.folders.hostCommands === true && this.folders.hostLimited === true;
  }

  async run(command: string, options: { cwd?: string; timeoutMs: number; signal: AbortSignal }): Promise<CommandResult> {
    const refused = this.refusal();
    if (refused) return { output: refused, exitCode: null, timedOut: false };
    const paths = this.paths();
    const cwd = options.cwd ?? paths.workspace;
    const fileName = `command-${++this.commandCount}-${crypto.randomUUID().slice(0, 8)}.txt`;
    const spillHostPath = join(paths.temp, fileName);
    const spillDisplayPath = this.runner.kind === "bubblewrap" && !paths.hostCommands ? `/tmp/${fileName}` : spillHostPath;
    const launch = await this.prepare(command, cwd, paths);
    if (typeof launch === "string") return { output: launch, exitCode: null, timedOut: false };
    try {
      return await this.runProcess(launch, { spillHostPath, spillDisplayPath }, options);
    } finally {
      // A command that failed to start still made the scope's markers.
      launch.close();
    }
  }

  /**
   * Starts a command that keeps running after this returns and after the turn ends. It gets the
   * same sandbox and limits as `run`, and a temporary folder of its own. Waits a moment for the
   * first output, or until the command exits. When the turn stops in that moment, the command
   * stops too, because the agent never learned its ID.
   */
  async startBackground(
    command: string,
    options: { cwd?: string; signal: AbortSignal; initialMs?: number; lifetimeMs?: number },
  ): Promise<BackgroundProcessInfo & { initialOutput: string }> {
    const refused = this.refusal();
    if (refused) throw new BackgroundProcessError(refused);
    options.signal.throwIfAborted();
    // This turn still has the access that it started with, and the process would outlive the turn.
    if (revokedSince(this.scopes, this.folders.home, this.madeAfter)) {
      throw new BackgroundProcessError("This agent's access changed during this answer, so it cannot start a background process until its next answer.");
    }
    const shared = this.paths();
    const entry = backgroundOf(this.scopes, this.folders.home, true).add(command, this.grants());
    const abort = () => void entry.stop("The turn stopped.");
    options.signal.addEventListener("abort", abort);
    try {
      const paths = { ...shared, temp: makeHostTemp("turn") };
      const removeTemp = () => rmSync(paths.temp, { recursive: true, force: true });
      let launch: Launch | string;
      try {
        launch = await this.prepare(command, options.cwd ?? paths.workspace, paths);
      } catch (error) {
        removeTemp();
        throw error;
      }
      if (typeof launch === "string") {
        removeTemp();
        throw new BackgroundProcessError(launch);
      }
      const { close } = launch;
      entry.run({ ...launch, close: () => { close(); removeTemp(); } }, () => this.spawn(launch), {
        workspace: paths.workspace,
        lifetimeMs: Math.min(MAX_BACKGROUND_LIFETIME_MS, options.lifetimeMs ?? MAX_BACKGROUND_LIFETIME_MS),
      });
      await Promise.race([entry.ended, Bun.sleep(options.initialMs ?? INITIAL_OUTPUT_MS)]);
    } catch (error) {
      entry.discard();
      throw error;
    } finally {
      options.signal.removeEventListener("abort", abort);
    }
    if (options.signal.aborted) {
      await entry.ended;
      options.signal.throwIfAborted();
    }
    return { ...entry.info(), initialOutput: entry.output() };
  }

  /** This agent's background processes, oldest first: the running ones and the last few that ended. */
  listBackground(): BackgroundProcessInfo[] {
    return backgroundOf(this.scopes, this.folders.home)?.list() ?? [];
  }

  /** The newest output of one of this agent's background processes, and how it is doing. */
  backgroundOutput(id: string): BackgroundProcessInfo & { output: string } {
    const entry = this.background(id);
    return { ...entry.info(), output: entry.output() };
  }

  /** Stops a background process with every process that it started. One that already ended stays as it is. */
  async stopBackground(id: string): Promise<BackgroundProcessInfo & { output: string }> {
    const entry = this.background(id);
    await entry.stop("You stopped it.");
    return { ...entry.info(), output: entry.output() };
  }

  /** Stops all of this agent's background processes. */
  async stopAll(): Promise<void> {
    await backgroundOf(this.scopes, this.folders.home)?.stopAll("Skishes stopped it.");
  }

  private background(id: string): BackgroundProcess {
    const entry = backgroundOf(this.scopes, this.folders.home)?.get(id);
    if (!entry) throw new BackgroundProcessError(`There is no background process ${id}. Skishes forgets old ones and, when it restarts, all of them.`);
    return entry;
  }

  private grants(): Grants {
    const { network, hostCommands, hostLimited, writable, readable } = this.folders;
    return {
      network,
      host: hostCommands === true,
      limited: hostCommands === true && hostLimited === true,
      writable,
      readable: [...writable, ...(readable ?? [])],
      lan: this.access?.lan ?? [],
      hostPlaces: this.hostPlaces(),
    };
  }

  /** The private places that the agent's limits open now, or null when its commands have no such limits. */
  private hostPlaces(): HostPlaces | null {
    if (!this.limited) return null;
    const { workspace, home, writable, readable } = this.folders;
    const limits = this.limitsFor?.({ writable: [workspace, home, ...writable], readable: readable ?? [] });
    // Without limits, a limited command does not run, so nothing is open.
    if (!limits) return { allowed: [], readOnlyAllowed: [] };
    // Only an agent that asks has approved places, or a protected home folder when none is approved.
    if (limits.home === null && !limits.approved.length) return null;
    const readOnly = (place: string) => place.endsWith(READ_ONLY_SUFFIX);
    return {
      allowed: limits.approved.filter((place) => !readOnly(place)),
      readOnlyAllowed: limits.approved.filter(readOnly).map((place) => place.slice(0, -READ_ONLY_SUFFIX.length)),
    };
  }

  /** Why this agent's commands cannot run on this computer, or null when they can. */
  private refusal(): string | null {
    const { runner, limited } = this;
    const host = this.folders.hostCommands === true;
    const sandboxed = runner.kind === "mac-sandbox" || runner.kind === "bubblewrap";
    // A host command with network and no limits needs no sandbox.
    if (sandboxed || (host && this.folders.network && !limited)) return null;
    return limited
      ? "This agent's commands run on the host with limits, which need bubblewrap on this computer. Install bubblewrap and restart Skishes, or ask the host owner to change the agent's access."
      : host
      ? "This agent's commands run on the host with networking off, which needs bubblewrap on this computer. Turn the agent's networking on, or install bubblewrap."
      : runner.kind === "refused" ? runner.reason : "Skishes can run an agent's commands only in its sandbox.";
  }

  /** Works out how to start a command inside the agent's limits, or why it cannot start. The caller closes the result. */
  private async prepare(command: string, cwd: string, paths: ShellPaths): Promise<Launch | string> {
    const { runner, limited } = this;
    const host = paths.hostCommands;
    const limits = limited
      ? this.limitsFor?.({ writable: [paths.workspace, paths.home, paths.temp, ...paths.writable], readable: paths.readable }) ?? null
      : null;
    // The limits are part of the grant, so without them the command does not run.
    if (limited && !limits) return "Skishes could not work out this command's limits, so it did not run it.";
    // Join stderr to stdout, so that the output reads in order.
    const script = `exec 2>&1\n${command}`;
    const mac = runner.kind === "mac-sandbox";
    const scope = this.scopes.start();
    let network: Awaited<ReturnType<typeof prepareProxy>> | null = null;
    const close = () => {
      scope.end();
      network?.close();
      network = null;
    };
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
      const proxy = network?.url;
      const env = {
        ...scope.env,
        HOME: paths.home,
        TMPDIR: mac || host ? paths.temp : "/tmp",
        PATH: this.searchPath(paths, mac),
        LANG: "en_US.UTF-8",
        TERM: "dumb",
        PAGER: "cat",
        GIT_PAGER: "cat",
        ...(proxy ? { http_proxy: proxy, https_proxy: proxy, HTTP_PROXY: proxy, HTTPS_PROXY: proxy } : {}),
      };
      return { argv, cwd, env, endScope: () => scope.end(), close };
    } catch (error) {
      close();
      throw error;
    }
  }

  private spawn({ argv, cwd, env }: Launch) {
    return Bun.spawn(argv, {
      cwd,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      // The command leads a new process group, so one signal reaches every process it starts.
      detached: true,
      env,
    });
  }

  private async runProcess(
    launch: Launch,
    spill: { spillHostPath: string; spillDisplayPath: string },
    options: { timeoutMs: number; signal: AbortSignal },
  ): Promise<CommandResult> {
    options.signal.throwIfAborted();
    const { endScope } = launch;
    const proc = this.spawn(launch);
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

/** A command that is ready to start, with its run scope and its network proxy. */
interface Launch {
  argv: string[];
  cwd: string;
  env: Record<string, string>;
  /** Stops every process that still belongs to the run. */
  endScope(): void;
  /** Ends the run scope and closes the proxy. */
  close(): void;
}

/** What a background process could reach when it started. */
interface Grants {
  network: boolean;
  host: boolean;
  limited: boolean;
  writable: readonly string[];
  readable: readonly string[];
  lan: readonly string[];
  /** The approved private places of a host command that asks for them. Null when none are kept from it. */
  hostPlaces: HostPlaces | null;
}

interface HostPlaces {
  allowed: readonly string[];
  readOnlyAllowed: readonly string[];
}

/** How `HostLimits.approved` marks a read-only place (see `describePlace`). */
const READ_ONLY_SUFFIX = describePlace(toReadOnlyPlace(""));

/** Whether every private place that `old` opens is still open in the same way or a wider one. */
function placesStillOpen(old: HostPlaces | null, now: HostPlaces | null): boolean {
  if (!now) return true;
  if (!old) return false;
  const covered = (place: string, places: readonly string[]) => places.some((other) => within(place, other));
  return old.allowed.every((place) => covered(place, now.allowed)) &&
    old.readOnlyAllowed.every((place) => covered(place, [...now.allowed, ...now.readOnlyAllowed]));
}

/** Whether everything that `old` allows is still allowed. */
function stillGranted(old: Grants, now: Grants): boolean {
  const all = (a: readonly string[], b: readonly string[]) => a.every((item) => b.includes(item));
  return (!old.network || now.network) && (!old.host || now.host) && (old.limited || !now.limited) &&
    all(old.writable, now.writable) && all(old.readable, now.readable) && all(old.lan, now.lan) &&
    // Sandboxed processes never had the host's private places.
    (!old.host || placesStillOpen(old.hostPlaces, now.hostPlaces));
}

/**
 * The background processes of each host's agents, by the agent's home folder. They are here and not
 * in `AgentShell`, because each turn makes a new shell. A host is known by its run scopes.
 */
const background = new WeakMap<RunScopes, Map<string, BackgroundProcesses>>();

function backgroundOf(scopes: RunScopes, home: string): BackgroundProcesses | undefined;
function backgroundOf(scopes: RunScopes, home: string, make: true): BackgroundProcesses;
function backgroundOf(scopes: RunScopes, home: string, make = false): BackgroundProcesses | undefined {
  let agents = background.get(scopes);
  if (!agents && make) background.set(scopes, (agents = new Map()));
  let processes = agents?.get(home);
  if (!processes && make) agents!.set(home, (processes = new BackgroundProcesses()));
  return processes;
}

/** Stops every agent's background processes. The host calls it when it shuts down. */
export async function stopBackgroundProcesses(scopes: RunScopes): Promise<void> {
  await Promise.all([...(background.get(scopes)?.values() ?? [])].map((processes) => processes.stopAll("Skishes shut down.")));
}

/** Each host's revocations: how many there were, and the number of the latest one for each folder. */
const revocations = new WeakMap<RunScopes, { count: number; latest: Map<string, number> }>();

function revokedSince(scopes: RunScopes, home: string, count: number): boolean {
  return [...(revocations.get(scopes)?.latest ?? [])].some(([folder, at]) => at > count && within(home, folder));
}

/**
 * Stops the background processes of every agent whose home folder is `folder` or inside it, because
 * the person took access away. A turn that is already running cannot start new ones, because it still
 * has its old access. Sends the signals at once, and resolves when the processes are gone.
 */
export async function stopBackgroundProcessesIn(scopes: RunScopes, folder: string, reason = "This agent's access changed."): Promise<void> {
  const revoked = revocations.get(scopes) ?? { count: 0, latest: new Map<string, number>() };
  revocations.set(scopes, revoked);
  revoked.latest.set(folder, ++revoked.count);
  await Promise.all([...(background.get(scopes) ?? [])]
    .filter(([home]) => within(home, folder))
    .map(([, processes]) => processes.stopAll(reason)));
}

/** One agent's background processes. */
class BackgroundProcesses {
  private entries: BackgroundProcess[] = [];

  /** Takes one of the agent's places for a new process, or refuses when all of them are in use. */
  add(command: string, grants: Grants): BackgroundProcess {
    if (this.entries.filter((entry) => entry.running).length >= MAX_BACKGROUND_PROCESSES) {
      throw new BackgroundProcessError(`${MAX_BACKGROUND_PROCESSES} background processes are already running, which is the most at a time. Stop one first.`);
    }
    const entry: BackgroundProcess = new BackgroundProcess(command, grants, () => {
      this.entries = this.entries.filter((item) => item !== entry);
    });
    this.entries.push(entry);
    const ended = this.entries.filter((item) => !item.running);
    const forgotten = new Set(ended.slice(0, Math.max(0, ended.length - MAX_ENDED_PROCESSES)));
    this.entries = this.entries.filter((item) => !forgotten.has(item));
    return entry;
  }

  get(id: string): BackgroundProcess | undefined {
    return this.entries.find((entry) => entry.id === id);
  }

  list(): BackgroundProcessInfo[] {
    return this.entries.map((entry) => entry.info());
  }

  async stopAll(reason: string): Promise<void> {
    await Promise.all(this.entries.map((entry) => entry.stop(reason)));
  }

  stopBeyond(now: Grants): void {
    for (const entry of this.entries) {
      if (!stillGranted(entry.grants, now)) void entry.stop("This agent's access changed.");
    }
  }
}

class BackgroundProcess {
  readonly id = `bg-${crypto.randomUUID().slice(0, 8)}`;
  /** Settles once the process and everything that it started are gone. */
  readonly ended: Promise<void>;
  private readonly startedAt = Date.now();
  private endedAt: number | null = null;
  private exitCode: number | null = null;
  private stopped: string | null = null;
  private kill: (() => void) | null = null;
  private tail: Buffer = Buffer.alloc(0);
  private dropped = 0;
  private settle!: () => void;

  constructor(readonly command: string, readonly grants: Grants, private readonly forget: () => void) {
    this.ended = new Promise((resolve) => {
      this.settle = resolve;
    });
  }

  get running(): boolean {
    return this.endedAt === null;
  }

  info(): BackgroundProcessInfo {
    const { id, command, exitCode, stopped, startedAt, endedAt } = this;
    return { id, command, status: this.running ? "running" : "exited", exitCode, stopped, startedAt, endedAt };
  }

  output(): string {
    let start = 0;
    // The cut can fall inside a character, so skip the rest of that one.
    if (this.dropped) while (start < 3 && (this.tail[start]! & 0xc0) === 0x80) start++;
    // A character can also be half written so far.
    const text = trimUtf8Boundary(this.tail.subarray(start));
    return `${this.dropped ? `… (${(this.dropped + start).toLocaleString("en-US")} earlier bytes dropped) …\n` : ""}${new TextDecoder().decode(text)}`;
  }

  /** Starts the process and follows it until it ends. `launch` is closed then, or at once when it does not start. */
  run(launch: Launch, spawn: () => Bun.Subprocess<"ignore", "pipe", "ignore">, options: { workspace: string; lifetimeMs: number }): void {
    // It was stopped while Skishes prepared it.
    if (this.stopped) {
      launch.close();
      return this.finish();
    }
    let proc: ReturnType<typeof spawn>;
    try {
      proc = spawn();
    } catch (error) {
      launch.close();
      throw error;
    }
    const reader = proc.stdout.getReader();
    const read = (async () => {
      for (;;) {
        const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true as const }));
        if (done) return;
        this.append(value);
      }
    })();
    const cancel = () => void reader.cancel().catch(() => {});
    this.kill = () => {
      killProcessGroup(proc.pid);
      launch.endScope();
      // A process that no sweep can find can still hold the pipe open, so stop reading too.
      cancel();
    };
    const lifetime = setTimeout(() => void this.stop("Its time was up."), options.lifetimeMs);
    // Deleting a Skish or making it private moves its workspace away.
    const check = setInterval(() => {
      if (!existsSync(options.workspace)) void this.stop("Its workspace is gone.");
    }, WORKSPACE_CHECK_MS);
    lifetime.unref();
    check.unref();
    void (async () => {
      const exitCode = await proc.exited;
      this.kill = null;
      clearTimeout(lifetime);
      clearInterval(check);
      killProcessGroup(proc.pid);
      try {
        launch.close();
      } catch (error) {
        console.error("Skishes could not clean up after a background process:", error);
      }
      await Promise.race([read, Bun.sleep(1_000)]);
      cancel();
      this.exitCode = this.stopped ? null : exitCode;
      this.finish();
    })();
  }

  /** Stops the process, and waits until it is gone. */
  async stop(reason: string): Promise<void> {
    if (!this.running) return;
    this.stopped ??= reason;
    this.kill?.();
    await this.ended;
  }

  /** Forgets a process that did not start. */
  discard(): void {
    this.forget();
    this.finish();
  }

  private finish(): void {
    this.endedAt ??= Date.now();
    this.settle();
  }

  private append(bytes: Uint8Array): void {
    const joined = Buffer.concat([this.tail, bytes]);
    const extra = Math.max(0, joined.length - MAX_BACKGROUND_OUTPUT_BYTES);
    this.dropped += extra;
    // A copy, so that the longer buffer behind it can go.
    this.tail = extra ? Buffer.from(joined.subarray(extra)) : joined;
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

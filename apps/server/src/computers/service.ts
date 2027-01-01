import { closeSync, constants, existsSync, fstatSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { AgentComputer, ComputerInputResult, ComputerLab } from "@skishes/protocol";
import type { Agent, Agents } from "../agents.ts";
import { startCommandProxy } from "../command-proxy.ts";
import { makeHostTemp } from "../host-temp.ts";
import { bubblewrapComputerCommand } from "../linux-script-runner.ts";
import type { RunContext } from "../mcp/tokens.ts";
import { namesIn, openFileAt, openReal, readFileAt } from "../pinned-fs.ts";
import { bundle } from "../script-runner.ts";
import type { Store } from "../store.ts";
import { PARTIAL_DOWNLOAD, readComputerAction, readComputerInput, readDownloadName, type ComputerTarget } from "./actions.ts";
import { ComputerInstaller, computerPrograms, type ComputerPrograms } from "./install.ts";
import { killGroup, prepareMacBrowser } from "./mac-launch.ts";

const IDLE_MS = 10 * 60_000;
/** How long a person keeps control while their page shows no picture, such as while they look up a code in another app. */
const CONTROL_MS = 5 * 60_000;
const CONTROLLED = "The person has control of the browser. End your answer now, and ask them to write to you when they are done.";
/** The largest download that an agent can copy into its workspace. */
const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024;
const MAX_LISTED_DOWNLOADS = 50;
/** The most names that Skishes looks at, because a site can fill the folder. */
const MAX_CHECKED_DOWNLOADS = 2_000;
const CONTROL_PATH = "/run/skishes-computer";
let workerBundle: Promise<string> | undefined;

type RunningComputer = {
  agent: Agent;
  /** The private addresses that the browser's proxy allows, as they were when it started. */
  lan: readonly string[];
  controller: AbortController;
  startup: Promise<DesktopProcess>;
  idle: ReturnType<typeof setTimeout> | null;
  running: boolean;
  turn: string | null;
  working: boolean;
  /** Set while the person has control. It ends their control when their page goes away. */
  control: ReturnType<typeof setTimeout> | null;
};

export type DesktopProcess = {
  closed: Promise<number>;
  request: (path: string, init: RequestInit, signal: AbortSignal) => Promise<Response>;
  stop: () => Promise<void>;
};

export class ComputerError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

/** What the service needs from the machine. Tests replace it, because they have no virtual display. */
export interface ComputerHost {
  programs: () => ComputerPrograms | null;
  start: (agent: Agent, programs: ComputerPrograms, signal: AbortSignal, lan: readonly string[]) => Promise<DesktopProcess>;
}

/** Owns computer setup and the one active desktop budget for this Skishes host. */
export class ComputerService {
  private active: RunningComputer | null = null;

  constructor(
    private readonly store: Store,
    private readonly agents: Agents,
    private readonly host: ComputerHost = { programs: computerPrograms, start: startDesktop },
    /** The private addresses that a person's browsers may reach, besides the public internet. */
    private readonly lanGrants: (personId: string) => readonly string[] = () => [],
  ) {}

  private readonly installer = new ComputerInstaller();

  lab(): ComputerLab {
    return { enabled: this.store.computersEnabled(), setup: this.installer.status() };
  }

  setLab(enabled: boolean): ComputerLab {
    this.store.saveComputersEnabled(enabled);
    if (!enabled) void this.stop();
    return this.lab();
  }

  install(password?: string): ComputerLab {
    const lab = this.lab();
    if (!lab.enabled) throw new ComputerError(409, "Enable Agent computers in Labs before installing.");
    if (lab.setup.state === "unsupported") throw new ComputerError(409, lab.setup.reason);
    this.installer.start(password);
    return this.lab();
  }

  status(agent: Agent): AgentComputer {
    const lab = this.lab();
    return {
      enabled: agent.computer,
      available: lab.enabled && this.host.programs() !== null && lab.setup.state !== "installing",
      running: this.matches(agent) && this.active?.running === true,
      controlled: this.matches(agent) && this.active?.control != null,
      saved: existsSync(join(agent.dir, "computer")),
    };
  }

  setAgent(agent: Agent, enabled: boolean): AgentComputer {
    if (enabled && !this.status(agent).available) {
      throw new ComputerError(409, "Enable Agent computers and install the packages in Labs first.");
    }
    const next = this.agents.update(agent.id, { computer: enabled }, agent.personId);
    if (!enabled) this.stopAgent(agent);
    return this.status(next);
  }

  stopAgent(agent: Pick<Agent, "id" | "personId">): void {
    if (this.matches(agent)) void this.stop();
  }

  stopPerson(personId: string): void {
    if (this.active?.agent.personId === personId) void this.stop();
  }

  canUse(agent: Agent): boolean {
    return agent.computer && agent.access.network && this.store.computersEnabled() && this.host.programs() !== null;
  }

  /**
   * Does one action for an agent. A press or typing needs `approved`. Without it, nothing happens, and the
   * answer has `needsApproval` with the target to show to the person.
   */
  async action(run: RunContext, args: unknown, approved: ComputerTarget | null = null): Promise<Record<string, unknown>> {
    const agent = this.usable(run);
    const action = readComputerAction(args);
    if (action.action === "downloads") return this.downloads(run);
    if (action.action === "save_download") throw new ComputerError(400, "Skishes saves a download through its own tool.");
    const signal = run.signal;
    signal?.throwIfAborted();
    const slot = await this.claim(agent, signal);
    if (this.matches(agent) && slot.control) throw new ComputerError(409, CONTROLLED);
    if (!this.matches(agent) || slot.controller.signal.aborted || slot.working || (slot.turn && slot.turn !== run.messageId)) {
      throw new ComputerError(409, "Another run is using the computer. Try again when it is free.");
    }
    slot.turn = run.messageId;
    slot.working = true;
    if (slot.idle) clearTimeout(slot.idle);
    const onAbort = () => { if (this.active === slot && !slot.control) void this.stop(); };
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const desktop = await slot.startup;
      const response = await desktop.request("/action", { method: "POST", body: JSON.stringify({ action, approved }) }, slot.controller.signal);
      const result = await response.json();
      if (!result || typeof result !== "object" || Array.isArray(result)) throw new ComputerError(502, "The computer returned an invalid response.");
      if (!response.ok) throw new ComputerError(502, String("error" in result ? result.error : "Chromium could not perform the action."));
      // The person can take control while a page loads. What it shows from then on is theirs.
      if (slot.control) throw new ComputerError(409, CONTROLLED);
      return { ...result };
    } finally {
      slot.working = false;
      signal?.removeEventListener("abort", onAbort);
    }
  }

  /** The run's agent, when it may use its computer now. */
  private usable(run: RunContext): Agent {
    const agent = this.agents.get(run.agentId, run.personId);
    if (!agent || !this.canUse(agent)) {
      throw new ComputerError(409, "The computer needs Labs, an agent grant, and network access.");
    }
    return agent;
  }

  /**
   * Reads the browser's downloads folder while Skishes holds it open, or returns null before its first download.
   * The browser can write its folders, so a link in place of one could lead Skishes to the host's files. The
   * person's control covers the folder too.
   */
  private inDownloads<T>(run: RunContext, read: (folder: number, path: string) => T): T | null {
    const agent = this.usable(run);
    run.signal?.throwIfAborted();
    if (this.matches(agent) && this.active?.control) throw new ComputerError(409, CONTROLLED);
    const path = join(realpathSync(agent.dir), "computer", "downloads");
    let folder: number;
    try {
      folder = openReal(path, constants.O_RDONLY | constants.O_DIRECTORY);
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code === "ENOENT") return null;
      if (code === "ELOOP" || code === "ENOTDIR") throw new ComputerError(409, "The downloads folder is not a real folder.");
      throw error;
    }
    try {
      return read(folder, path);
    } finally {
      closeSync(folder);
    }
  }

  /** Lists the newest complete downloads. It works without the browser. */
  private downloads(run: RunContext): Record<string, unknown> {
    const found = this.inDownloads(run, (folder, path) => {
      /** Null for a link, a folder, a file that is gone, or a name that `readDownload` refuses. */
      const describe = (filename: string) => {
        let fd: number | undefined;
        try {
          if (!filename.endsWith(PARTIAL_DOWNLOAD)) readDownloadName(filename);
          fd = openFileAt(folder, filename);
          const { size, mtimeMs } = fstatSync(fd);
          return { filename, bytes: size, mtimeMs };
        } catch {
          return null;
        } finally {
          if (fd !== undefined) closeSync(fd);
        }
      };
      const names = namesIn(folder, path);
      const list = (partial: boolean) => names.filter((name) => name.endsWith(PARTIAL_DOWNLOAD) === partial)
        .slice(0, MAX_CHECKED_DOWNLOADS).flatMap((name) => describe(name) ?? []);
      return { files: list(false).sort((a, b) => b.mtimeMs - a.mtimeMs), unfinished: list(true).length };
    });
    const { files, unfinished } = found ?? { files: [], unfinished: 0 };
    return {
      downloads: files.slice(0, MAX_LISTED_DOWNLOADS).map(({ filename, bytes }) => ({ filename, bytes })),
      ...(files.length > MAX_LISTED_DOWNLOADS ? { totalDownloads: files.length } : {}),
      ...(unfinished ? { unfinished } : {}),
    };
  }

  /** Reads one complete download for the agent's workspace. */
  readDownload(run: RunContext, filename: string): Buffer {
    const name = readDownloadName(filename);
    try {
      const bytes = this.inDownloads(run, (folder) => readFileAt(folder, name, MAX_DOWNLOAD_BYTES));
      if (bytes) return bytes;
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code === "ELOOP") throw new ComputerError(409, "This download is a link, not a file.");
      if (code !== "ENOENT") throw error;
    }
    throw new ComputerError(404, "There is no such download. Use a filename from downloads.");
  }

  finishTurn(run: RunContext): void {
    const slot = this.active;
    if (slot?.turn !== run.messageId) return;
    slot.turn = null;
    if (slot.control) return;
    if (run.signal?.aborted) void this.stop();
    else this.resetIdle(slot);
  }

  /** Gives the person control of the agent's browser, and starts it if needed. The agent cannot use or read it until they give it back. */
  async takeControl(agent: Agent): Promise<AgentComputer> {
    if (!this.canUse(agent)) throw new ComputerError(409, "The computer needs Skish computers, this Skish’s Computer switch, and Internet for commands.");
    const slot = await this.claim(agent);
    if (!this.matches(agent)) throw new ComputerError(409, "Another Skish is using its computer. Try again when it is done.");
    this.holdControl(slot);
    try {
      await slot.startup;
    } catch (error) {
      if (slot.control) clearTimeout(slot.control);
      throw error;
    }
    return this.status(agent);
  }

  async releaseControl(agent: Agent): Promise<AgentComputer> {
    const slot = this.active;
    if (slot?.control && this.matches(agent)) {
      // The agent works with the usual window again.
      await this.sendInput(slot, [{ type: "shape", narrow: false }]).catch(() => {});
      this.endControl(slot);
    }
    return this.status(agent);
  }

  async input(agent: Agent, raw: unknown): Promise<ComputerInputResult> {
    const slot = this.active;
    if (!slot?.control || !this.matches(agent)) throw new ComputerError(409, "Take control of the browser first.");
    let events;
    try {
      events = readComputerInput(raw);
    } catch (error) {
      throw new ComputerError(400, error instanceof Error ? error.message : "Send a list of events.");
    }
    this.holdControl(slot);
    return this.sendInput(slot, events);
  }

  /** Deletes the browser's profile: its sign-ins, history, and saved site data. */
  async clear(agent: Agent): Promise<AgentComputer> {
    if (this.matches(agent)) await this.stop();
    if (this.matches(agent)) throw new ComputerError(409, "The browser started again. Try once more.");
    rmSync(join(agent.dir, "computer"), { recursive: true, force: true });
    return this.status(agent);
  }

  private async sendInput(slot: RunningComputer, events: unknown): Promise<ComputerInputResult> {
    const desktop = await slot.startup;
    const response = await desktop.request("/input", { method: "POST", body: JSON.stringify(events) }, slot.controller.signal);
    const result = await response.json() as ComputerInputResult & { error?: string };
    if (!response.ok) throw new ComputerError(502, result.error ?? "The browser did not answer.");
    return result;
  }

  /**
   * The active computer. When nobody uses it, another agent's is stopped first, and so is one that started with
   * other local network grants than the person has now. The caller checks whose it is.
   */
  private async claim(agent: Agent, signal?: AbortSignal): Promise<RunningComputer> {
    const active = this.active;
    if (active && !active.turn && !active.control && (!this.matches(agent) || active.lan.join() !== this.lanGrants(agent.personId).join())) {
      await this.stop();
      signal?.throwIfAborted();
      const current = this.agents.get(agent.id, agent.personId);
      if (!current || !this.canUse(current)) throw new ComputerError(409, "The agent’s computer is unavailable.");
    }
    return this.active ?? this.start(agent);
  }

  private holdControl(slot: RunningComputer): void {
    if (slot.idle) clearTimeout(slot.idle);
    if (slot.control) clearTimeout(slot.control);
    slot.control = setTimeout(() => this.endControl(slot), CONTROL_MS);
    slot.control.unref();
  }

  private endControl(slot: RunningComputer): void {
    if (slot.control) clearTimeout(slot.control);
    slot.control = null;
    if (!slot.turn) this.resetIdle(slot);
  }

  async frame(agent: Agent, signal: AbortSignal): Promise<Response> {
    const slot = this.active;
    if (!slot || !slot.running || !this.matches(agent) || slot.controller.signal.aborted || !this.canUse(agent)) {
      throw new ComputerError(409, "The agent’s computer is stopped or unavailable.");
    }
    try {
      if (slot.control) this.holdControl(slot);
      const desktop = await slot.startup;
      const response = await desktop.request("/frame", {}, AbortSignal.any([slot.controller.signal, signal]));
      if (!response.ok) throw new ComputerError(502, "The browser did not send a picture.");
      return new Response(response.body, {
        headers: { "content-type": "image/jpeg", "cache-control": "private, no-store", "x-content-type-options": "nosniff" },
      });
    } catch (error) {
      if (error instanceof ComputerError) throw error;
      throw new ComputerError(409, "The agent’s computer disconnected.");
    }
  }

  async stop(): Promise<void> {
    const slot = this.active;
    if (!slot) return;
    slot.running = false;
    slot.controller.abort();
    if (slot.idle) clearTimeout(slot.idle);
    if (slot.control) clearTimeout(slot.control);
    slot.control = null;
    const desktop = await slot.startup.catch(() => null);
    if (desktop) await desktop.stop();
    if (this.active === slot) this.active = null;
  }

  private matches(agent: Pick<Agent, "id" | "personId">): boolean {
    return this.active?.agent.id === agent.id && this.active.agent.personId === agent.personId;
  }

  private start(agent: Agent): RunningComputer {
    const programs = this.host.programs();
    if (!programs) throw new ComputerError(409, "Install the computer packages in Labs first.");
    const controller = new AbortController();
    const lan = this.lanGrants(agent.personId);
    const startup = this.host.start(agent, programs, controller.signal, lan);
    const slot: RunningComputer = { agent, lan, controller, startup, idle: null, running: false, working: false, turn: null, control: null };
    this.active = slot;
    void startup.then(
      (desktop) => {
        slot.running = !controller.signal.aborted;
        void desktop.closed.finally(() => {
          if (slot.idle) clearTimeout(slot.idle);
          if (slot.control) clearTimeout(slot.control);
          if (this.active === slot) this.active = null;
        });
      },
      () => { if (this.active === slot) this.active = null; },
    );
    return slot;
  }

  private resetIdle(slot: RunningComputer): void {
    if (this.active !== slot || slot.controller.signal.aborted) return;
    if (slot.idle) clearTimeout(slot.idle);
    slot.idle = setTimeout(() => { if (this.active === slot) void this.stop(); }, IDLE_MS);
    slot.idle.unref();
  }
}

async function startDesktop(agent: Agent, programs: ComputerPrograms, signal: AbortSignal, lan: readonly string[]): Promise<DesktopProcess> {
  const directory = makeHostTemp("computer");
  const profile = join(realpathSync(agent.dir), "computer");
  let proxy: Awaited<ReturnType<typeof startCommandProxy>> | undefined;
  let proc: Bun.Subprocess | undefined;
  let stopped: Promise<void> | undefined;
  let stderr = "";
  const mac = process.platform === "darwin";

  const cleanup = () => {
    // Linux ends the browser's processes together with its sandbox.
    if (mac && proc) killGroup(proc.pid);
    proxy?.close();
    rmSync(directory, { recursive: true, force: true });
  };
  const request = (path: string, init: RequestInit, abort: AbortSignal) => fetch(`http://localhost${path}`, {
    ...init, unix: join(directory, "worker.sock"), signal: AbortSignal.any([abort, AbortSignal.timeout(10_000)]),
  });
  const stop = () => stopped ??= (async () => {
    if (!proc || proc.exitCode !== null) return;
    await request("/stop", { method: "POST" }, AbortSignal.timeout(1_000)).catch(() => {});
    await Promise.race([proc.exited, Bun.sleep(2_000)]);
    if (proc.exitCode === null) {
      if (mac) killGroup(proc.pid);
      else proc.kill("SIGKILL");
    }
    await proc.exited;
  })();

  try {
    mkdirSync(profile, { recursive: true, mode: 0o700 });
    if (realpathSync(profile) !== profile) throw new Error("The agent’s computer folder must be a real directory.");
    const runtime = realpathSync(process.execPath);
    const compiled = Bun.main.startsWith("/$bunfs/");
    if (!compiled) {
      workerBundle ??= bundle(join(import.meta.dir, "worker.ts"), "Skishes could not build its computer worker.").catch((error: unknown) => { workerBundle = undefined; throw error; });
      await Bun.write(join(directory, "worker.js"), await workerBundle);
    }
    signal.throwIfAborted();
    if (mac) {
      const prepared = await prepareMacBrowser({
        chromium: programs.chromium, profile, control: directory, runtime, lan,
        entry: compiled ? "__computer-worker" : join(directory, "worker.js"),
      });
      proxy = prepared.proxy;
      signal.throwIfAborted();
      // The worker stops when its stdin closes, so the browser does not outlive Skishes.
      proc = Bun.spawn(prepared.command, { env: prepared.env, cwd: profile, detached: true, stdin: "pipe", stdout: "ignore", stderr: "pipe" });
    } else {
      if (!programs.bwrap || !programs.xvfb) throw new Error("The computer needs bubblewrap and Xvfb.");
      proxy = await startCommandProxy(join(directory, "proxy.sock"), lan);
      signal.throwIfAborted();
      proc = Bun.spawn(bubblewrapComputerCommand(programs.bwrap, profile, directory, runtime, [
        "/run/skishes", compiled ? "__computer-worker" : `${CONTROL_PATH}/worker.js`, programs.xvfb, programs.chromium,
      ]), {
        env: { HOME: "/home/skishes", PATH: "/usr/bin:/bin", LANG: "C.UTF-8", XDG_RUNTIME_DIR: "/tmp" },
        stdin: "ignore", stdout: "ignore", stderr: "pipe",
      });
    }
    const logs = proc.stderr as ReadableStream<Uint8Array>;
    void (async () => {
      const decoder = new TextDecoder();
      for await (const chunk of logs) stderr = (stderr + decoder.decode(chunk, { stream: true })).slice(-4_000);
    })().catch(() => {});
    const closed = proc.exited.finally(cleanup);
    const until = Date.now() + 16_000;
    while (proc.exitCode === null && Date.now() < until) {
      signal.throwIfAborted();
      if (existsSync(join(directory, "worker.sock"))) {
        const check = await request("/ready", {}, signal).catch(() => null);
        if (check?.ok) return { closed, request, stop };
      }
      await Bun.sleep(80);
    }
    if (stderr) console.error("Agent computer startup:", stderr.trim());
    throw new ComputerError(503, "The virtual display or sandboxed Chromium could not start. Check the Skishes host log.");
  } catch (error) {
    await stop();
    cleanup();
    throw error;
  }
}

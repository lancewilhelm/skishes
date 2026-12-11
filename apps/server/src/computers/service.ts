import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { AgentComputer, ComputerLab } from "@skishes/protocol";
import type { Agent, Agents } from "../agents.ts";
import { startCommandProxy } from "../command-proxy.ts";
import { bubblewrapComputerCommand } from "../linux-script-runner.ts";
import type { RunContext } from "../mcp/tokens.ts";
import type { Store } from "../store.ts";
import { readComputerAction } from "./actions.ts";
import { ComputerInstaller, computerPrograms, type ComputerPrograms } from "./install.ts";

const IDLE_MS = 10 * 60_000;
const CONTROL_PATH = "/run/skishes-computer";
let workerBundle: Promise<string> | undefined;

async function bundleWorker(): Promise<string> {
  const { success, outputs } = await Bun.build({
    entrypoints: [join(import.meta.dir, "worker.ts")],
    target: "bun",
  });
  if (!success || !outputs[0]) throw new Error("Skishes could not build its computer worker.");
  return outputs[0].text();
}

type RunningComputer = {
  agent: Agent;
  controller: AbortController;
  startup: Promise<DesktopProcess>;
  idle: ReturnType<typeof setTimeout> | null;
  running: boolean;
  turn: string | null;
  working: boolean;
};

type DesktopProcess = {
  closed: Promise<number>;
  request: (path: string, init: RequestInit, signal: AbortSignal) => Promise<Response>;
  stop: () => Promise<void>;
};

export class ComputerError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

/** Owns computer setup and the one active desktop budget for this Skishes host. */
export class ComputerService {
  private readonly installer = new ComputerInstaller();
  private active: RunningComputer | null = null;

  constructor(private readonly store: Store, private readonly agents: Agents) {}

  lab(): ComputerLab {
    return { enabled: this.store.computersEnabled(), setup: this.installer.status() };
  }

  setLab(enabled: boolean): ComputerLab {
    this.store.saveComputersEnabled(enabled);
    if (!enabled) void this.stop();
    return this.lab();
  }

  install(): ComputerLab {
    const lab = this.lab();
    if (!lab.enabled) throw new ComputerError(409, "Enable Agent computers in Labs before installing.");
    if (lab.setup.state === "unsupported") throw new ComputerError(409, lab.setup.reason);
    this.installer.start();
    return this.lab();
  }

  status(agent: Agent): AgentComputer {
    const lab = this.lab();
    return {
      enabled: agent.computer,
      available: lab.enabled && lab.setup.state === "ready",
      running: this.matches(agent) && this.active?.running === true,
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
    return agent.computer && agent.access.network && this.store.computersEnabled() && computerPrograms() !== null;
  }

  async action(run: RunContext, args: unknown): Promise<Record<string, unknown>> {
    const agent = this.agents.get(run.agentId, run.personId);
    if (!agent || !this.canUse(agent)) {
      throw new ComputerError(409, "The computer needs Labs, an agent grant, and network access.");
    }
    const action = readComputerAction(args);
    const signal = run.signal;
    signal?.throwIfAborted();
    if (this.active && !this.matches(agent) && !this.active.turn) {
      await this.stop();
      signal?.throwIfAborted();
      const current = this.agents.get(agent.id, agent.personId);
      if (!current || !this.canUse(current)) throw new ComputerError(409, "The agent’s computer is unavailable.");
    }
    const slot = this.active ?? this.start(agent);
    if (!this.matches(agent) || slot.controller.signal.aborted || slot.working || (slot.turn && slot.turn !== run.messageId)) {
      throw new ComputerError(409, "Another run is using the computer. Try again when it is free.");
    }
    slot.turn = run.messageId;
    slot.working = true;
    if (slot.idle) clearTimeout(slot.idle);
    const onAbort = () => { if (this.active === slot) void this.stop(); };
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const desktop = await slot.startup;
      const response = await desktop.request("/action", { method: "POST", body: JSON.stringify(action) }, slot.controller.signal);
      const result = await response.json();
      if (!result || typeof result !== "object" || Array.isArray(result)) throw new ComputerError(502, "The computer returned an invalid response.");
      if (!response.ok) throw new ComputerError(502, String("error" in result ? result.error : "Chromium could not perform the action."));
      return { ...result };
    } finally {
      slot.working = false;
      signal?.removeEventListener("abort", onAbort);
    }
  }

  finishTurn(run: RunContext): void {
    const slot = this.active;
    if (slot?.turn !== run.messageId) return;
    slot.turn = null;
    if (run.signal?.aborted) void this.stop();
    else this.resetIdle(slot);
  }

  async frame(agent: Agent, signal: AbortSignal): Promise<Response> {
    const slot = this.active;
    if (!slot || !slot.running || !this.matches(agent) || slot.controller.signal.aborted || !this.canUse(agent)) {
      throw new ComputerError(409, "The agent’s computer is stopped or unavailable.");
    }
    try {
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
    const desktop = await slot.startup.catch(() => null);
    if (desktop) await desktop.stop();
    if (this.active === slot) this.active = null;
  }

  private matches(agent: Pick<Agent, "id" | "personId">): boolean {
    return this.active?.agent.id === agent.id && this.active.agent.personId === agent.personId;
  }

  private start(agent: Agent): RunningComputer {
    const programs = computerPrograms();
    if (!programs) throw new ComputerError(409, "Install the computer packages in Labs first.");
    const controller = new AbortController();
    const startup = startDesktop(agent, programs, controller.signal);
    const slot: RunningComputer = { agent, controller, startup, idle: null, running: false, working: false, turn: null };
    this.active = slot;
    void startup.then(
      (desktop) => {
        slot.running = !controller.signal.aborted;
        void desktop.closed.finally(() => {
          if (slot.idle) clearTimeout(slot.idle);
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

async function startDesktop(agent: Agent, programs: ComputerPrograms, signal: AbortSignal): Promise<DesktopProcess> {
  const directory = mkdtempSync("/tmp/skishes-computer-");
  const profile = join(realpathSync(agent.dir), "computer");
  let proxy: Awaited<ReturnType<typeof startCommandProxy>> | undefined;
  let proc: Bun.Subprocess | undefined;
  let stopped: Promise<void> | undefined;
  let stderr = "";

  const cleanup = () => {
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
    if (proc.exitCode === null) proc.kill("SIGKILL");
    await proc.exited;
  })();

  try {
    mkdirSync(profile, { recursive: true, mode: 0o700 });
    if (realpathSync(profile) !== profile) throw new Error("The agent’s computer folder must be a real directory.");
    const runtime = realpathSync(process.execPath);
    const compiled = Bun.main.startsWith("/$bunfs/");
    if (!compiled) {
      workerBundle ??= bundleWorker().catch((error: unknown) => { workerBundle = undefined; throw error; });
      await Bun.write(join(directory, "worker.js"), await workerBundle);
    }
    signal.throwIfAborted();
    proxy = await startCommandProxy(join(directory, "proxy.sock"), []);
    signal.throwIfAborted();
    proc = Bun.spawn(bubblewrapComputerCommand(programs.bwrap, profile, directory, runtime, [
      "/run/skishes", compiled ? "__computer-worker" : `${CONTROL_PATH}/worker.js`, programs.xvfb, programs.chromium,
    ]), {
      env: { HOME: "/home/skishes", PATH: "/usr/bin:/bin", LANG: "C.UTF-8", XDG_RUNTIME_DIR: "/tmp" },
      stdin: "ignore", stdout: "ignore", stderr: "pipe",
    });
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

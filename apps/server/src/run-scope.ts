import { createHash } from "node:crypto";
import { chmodSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { macNative } from "./mac-native.ts";

/** The environment variable that marks every process of a run. Its value is `<host key>:<run ID>`. */
export const RUN_ENV = "SKISHES_RUN";

/**
 * Finds and stops the processes that an agent's command or a scheduled script left running.
 *
 * Skishes kills a run's process group first. A process can leave its group with `setsid()`,
 * so Skishes then looks for processes that carry evidence of the run, and kills only those:
 *
 * - **On macOS, the sandbox profile.** Each run's profile allows reading one empty marker file
 *   and denies reading another. A process inherits its sandbox and can never leave it, and
 *   macOS answers for any process whether its sandbox allows a read (`sandbox_check`). Only
 *   this run's processes allow the first file and deny the second. A process outside every
 *   sandbox allows both, and another run's processes allow neither or deny neither.
 * - **On Linux, the environment variable `SKISHES_RUN`,** read from `/proc/<pid>/environ`. It
 *   matters for commands without a process namespace: those of an agent with host access and
 *   scripts that the owner allowed to run unsandboxed. A process can clear its environment, so
 *   this evidence protects against accidents, not against a determined command. The process
 *   namespace of a sandboxed command already ends all of its processes.
 *
 * macOS shows no other process's environment, so a networked command of an agent with host
 * access, which runs without a sandbox, has only its process group as evidence there. A
 * process of such a command that calls `setsid()` can outlive it. Host access with networking
 * off runs inside a sandbox, so its processes carry the markers.
 *
 * Age, parent, and name are never evidence. A process that the owner started, a service that
 * launchd or systemd runs, and another run's processes carry none of these marks and are left
 * alone. A future owner-managed service gets its own kind of scope, which these sweeps skip.
 */
export class RunScopes {
  /** Tells this host's runs apart from those of another host on the same machine. */
  readonly hostKey: string;
  private readonly folder: string;
  private readonly hostAllow: string;
  private readonly hostDeny: string;

  /** @param folder A folder that only Skishes writes, such as `~/.skishes/runs`. */
  constructor(folder: string) {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    this.folder = realpathSync(folder);
    this.hostKey = createHash("sha256").update(this.folder).digest("hex").slice(0, 16);
    this.hostAllow = marker(join(this.folder, "host.allow"));
    this.hostDeny = marker(join(this.folder, "host.deny"));
  }

  /** Scopes for code that runs commands outside a Skishes host, such as tests and the CLI. */
  static forProcess(): RunScopes {
    return (processScopes ??= new RunScopes(mkdtempSync(join(tmpdir(), "skishes-runs-"))));
  }

  /**
   * Starts a scope for one command or script. Give its `env` to the process and, on macOS,
   * add its `seatbelt` rules to the end of the sandbox profile.
   */
  start(): RunScope {
    const id = crypto.randomUUID().replaceAll("-", "").slice(0, 20);
    const allow = marker(join(this.folder, `${id}.allow`));
    const deny = marker(join(this.folder, `${id}.deny`));
    return new RunScope(this.hostKey, id, { allow, deny, hostAllow: this.hostAllow, hostDeny: this.hostDeny });
  }

  /**
   * An empty file that nobody may read, which covers a blocked file on Linux (see host-places.ts).
   * It is in this folder because no command can reach it here, so none can swap it for a link.
   */
  cover(): string {
    const path = join(this.folder, "blocked");
    if (!existsSync(path)) {
      marker(path);
      chmodSync(path, 0o000);
    }
    return path;
  }

  /**
   * Stops every process that any run of this host left behind, and removes the runs' markers.
   * The host calls it when it starts, which covers a host that was killed, and when it stops.
   * Only one host uses a data folder at a time, so no run of this host is still running then.
   */
  sweepHost(): number {
    const prefix = `${RUN_ENV}=${this.hostKey}:`;
    const stopped = stopMatching((pid) =>
      seatbeltMatch(pid, this.hostAllow, this.hostDeny) || environmentMatch(pid, (entry) => entry.startsWith(prefix)),
    );
    for (const name of readdirSync(this.folder)) {
      if (name !== "host.allow" && name !== "host.deny") rmSync(join(this.folder, name), { force: true });
    }
    return stopped;
  }
}

let processScopes: RunScopes | undefined;

export class RunScope {
  /** Give this to the run's first process. Its children inherit it. */
  readonly env: Record<string, string>;
  private ended = false;

  constructor(
    hostKey: string,
    readonly id: string,
    private readonly markers: { allow: string; deny: string; hostAllow: string; hostDeny: string },
  ) {
    this.env = { [RUN_ENV]: `${hostKey}:${id}` };
  }

  /**
   * Seatbelt rules that mark every process of the run, with the parameters that they read.
   * They must come last in the profile, so that no later rule overrides them.
   */
  seatbelt(): { rules: string; params: string[] } {
    const { allow, deny, hostAllow, hostDeny } = this.markers;
    return {
      rules:
        '(allow file-read-data (literal (param "RUN_ALLOW") (param "HOST_ALLOW")))\n' +
        '(deny file-read-data (literal (param "RUN_DENY") (param "HOST_DENY")))\n',
      params: ["-D", `RUN_ALLOW=${allow}`, "-D", `RUN_DENY=${deny}`, "-D", `HOST_ALLOW=${hostAllow}`, "-D", `HOST_DENY=${hostDeny}`],
    };
  }

  /** Stops every process that still belongs to the run. Returns how many it stopped. */
  sweep(): number {
    const entry = `${RUN_ENV}=${this.env[RUN_ENV]}`;
    const { allow, deny } = this.markers;
    return stopMatching((pid) => seatbeltMatch(pid, allow, deny) || environmentMatch(pid, (value) => value === entry));
  }

  /** Sweeps one last time and removes the run's markers. Call it once the run's first process exited. */
  end(): number {
    if (this.ended) return 0;
    this.ended = true;
    try {
      return this.sweep();
    } finally {
      rmSync(this.markers.allow, { force: true });
      rmSync(this.markers.deny, { force: true });
    }
  }
}

/** An empty file that only the host user may read. */
function marker(path: string): string {
  closeSync(openSync(path, "a", 0o600));
  return path;
}

/**
 * Kills every live process that `match` accepts, and looks again until a pass finds none. That
 * finds a process that forked just before it died. It also waits for the killed ones to end,
 * because on a busy computer a process can run for a moment after SIGKILL was sent.
 */
function stopMatching(match: (pid: number) => boolean): number {
  const signaled = new Set<number>();
  try {
    sweepPasses(match, signaled);
  } catch (error) {
    // Cleanup must never keep the host from starting or turn a finished command into an error.
    // The macOS calls are not a documented API, so a failure there lands in the host log instead.
    console.error("Skishes could not look for processes that a run left behind:", error);
  }
  return signaled.size;
}

/** With 5 ms between passes, a process that does not end holds the host up for about 0.2 seconds. */
const MAX_PASSES = 40;

function sweepPasses(match: (pid: number) => boolean, signaled: Set<number>): void {
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    let found = false;
    for (const pid of livePids()) {
      if (pid <= 1 || pid === process.pid || pid === process.ppid || !match(pid)) continue;
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        continue;
      }
      signaled.add(pid);
      found = true;
    }
    if (!found) break;
    Bun.sleepSync(5);
  }
}

function livePids(): Iterable<number> {
  if (process.platform === "darwin") return macNative().listPids();
  if (process.platform === "linux") {
    return readdirSync("/proc").flatMap((name) => (/^\d+$/.test(name) ? [Number(name)] : []));
  }
  return [];
}

function seatbeltMatch(pid: number, allow: string, deny: string): boolean {
  if (process.platform !== "darwin") return false;
  const native = macNative();
  // Most processes are in no sandbox and allow both reads, so one check rules them out.
  return !native.sandboxAllowsRead(pid, deny) && native.sandboxAllowsRead(pid, allow);
}

function environmentMatch(pid: number, accept: (entry: string) => boolean): boolean {
  if (process.platform !== "linux") return false;
  try {
    return readFileSync(`/proc/${pid}/environ`, "latin1").split("\0").some(accept);
  } catch {
    return false;
  }
}

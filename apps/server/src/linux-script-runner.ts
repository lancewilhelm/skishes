import { accessSync, constants, lstatSync, readdirSync, readlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ShellPaths } from "./agent-shell.ts";
import { isFolder, within, type HostLimits } from "./host-places.ts";
import type { ConfinedPaths } from "./script-runner.ts";

/** Where a script on Linux finds commands, after the run folder's `skishes`. */
export const LINUX_SCRIPT_PATH = ["/usr/local/bin", "/usr/bin", "/bin"];

/** Read-only system folders. On merged-/usr systems, most of the others are links into /usr. */
const SYSTEM_FOLDERS = ["/usr", "/bin", "/sbin", "/lib", "/lib32", "/lib64", "/libx32"];

/**
 * New namespaces for everything (users, processes, network, IPC, host name), so the command
 * has no network and sees only its own processes, with a fresh /proc and a minimal /dev.
 * The sandbox dies with Skishes, and a new session keeps it off any terminal. Each command
 * adds its own /tmp.
 */
const ISOLATION = [
  "--unshare-all",
  "--unshare-user",
  "--disable-userns",
  "--die-with-parent",
  "--new-session",
  "--proc", "/proc",
  "--dev", "/dev",
];

function systemMounts(): string[] {
  return SYSTEM_FOLDERS.flatMap((path) => {
    try {
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) return ["--symlink", readlinkSync(path), path];
      return stat.isDirectory() ? ["--ro-bind", path, path] : [];
    } catch {
      return [];
    }
  });
}

/**
 * The command that runs a script under bubblewrap. The script starts in an empty root with
 * the system folders read-only. Nothing from the home folder is there except its own
 * workspace, which it can write, the agent's read-only folders, its run folder, which holds
 * the tool socket, and the runtime that `skishes tool` needs. Each appears at its host path.
 * The read-only folders come before the run's own folders, so that a grant such as /tmp
 * cannot cover them, and a writable folder inside one stays read-only because scripts get no
 * writable grants.
 */
export function bubblewrapCommand(bwrap: string, paths: ConfinedPaths, script: string): string[] {
  return [
    bwrap,
    ...ISOLATION,
    "--tmpfs", "/tmp",
    ...systemMounts(),
    "--ro-bind-try", "/etc/ld.so.cache", "/etc/ld.so.cache",
    ...paths.readable.flatMap((path) => ["--ro-bind", path, path]),
    "--ro-bind", paths.runtime, paths.runtime,
    "--ro-bind", paths.run, paths.run,
    "--bind", paths.temp, paths.temp,
    "--bind", paths.workspace, paths.workspace,
    "--chdir", paths.workspace,
    // The folders that bubblewrap made to reach these paths are on the root, so keep it read-only.
    "--remount-ro", "/",
    "--", "/bin/sh", "-c", script,
  ];
}

/**
 * The command that runs one of an agent's own commands under bubblewrap, for Skishes' agent
 * loop. It sees the system folders and /etc read-only, and its workspace, home folder,
 * granted folders, and the turn's temporary folder (as /tmp) read-write. A networked
 * command sees only loopback and a relay to the host's proxy.
 */
export function bubblewrapShellCommand(
  bwrap: string, paths: ShellPaths, cwd: string, command: string,
  proxy?: { dir: string; runtime: string; relay: string[] },
): string[] {
  const writable = [paths.workspace, paths.home, ...paths.writable].flatMap((path) => ["--bind", path, path]);
  const readable = paths.readable.flatMap((path) => ["--ro-bind", path, path]);
  return [
    bwrap,
    ...ISOLATION,
    ...systemMounts(),
    "--ro-bind", "/etc", "/etc",
    "--ro-bind-try", "/opt", "/opt",
    "--bind", paths.temp, "/tmp",
    ...(proxy ? ["--ro-bind", proxy.runtime, proxy.runtime, "--ro-bind", proxy.dir, proxy.dir] : []),
    ...readable,
    ...writable,
    "--chdir", cwd,
    "--remount-ro", "/",
    "--", ...(proxy ? [...proxy.relay, command] : ["/bin/sh", "-c", command]),
  ];
}

/**
 * The command that runs a host command in bubblewrap on Linux: the host's own root, files, and
 * processes, without network, with limits, or both. Without network, it gets a new network
 * namespace that has only loopback. The command dies with Skishes.
 *
 * Each blocked folder is covered by an empty one that cannot be listed or changed, and each blocked
 * file by `cover`, an empty file. The new user namespace also stops the command from reading another
 * process's files or environment through /proc, and from removing the covers.
 */
export function bubblewrapHostCommand(
  bwrap: string, cwd: string, command: string, options: { network: boolean; limits?: HostLimits | null; cover?: string },
): string[] {
  const { limits } = options;
  return [
    bwrap, "--dev-bind", "/", "/",
    ...(limits ? ["--unshare-user"] : []),
    ...(options.network ? [] : ["--unshare-net"]),
    "--die-with-parent",
    ...(limits ? limitMounts(limits, options.cover) : []),
    "--chdir", cwd, "--", "/bin/sh", "-c", command,
  ];
}

function limitMounts(limits: HostLimits, cover: string | undefined): string[] {
  const { home } = limits;
  const steps: string[] = [];
  const writable = (path: string) => steps.push("--dev-bind", path, path);
  // A mounted folder cannot be renamed. Without this, a command could move a folder above a blocked one.
  // Each mount covers those below it, so the outer folders come first.
  const above = [...new Set(limits.blocked.flatMap(movableAbove))]
    .filter((path) => path !== home && ![...limits.blocked, ...limits.readOnly].some((other) => within(path, other)))
    .sort((a, b) => a.length - b.length);
  const inHome = (path: string) => home !== null && within(path, home);
  above.filter((path) => !inHome(path)).forEach(writable);
  if (home) {
    // A read-only home folder, with each visible file and folder in it writable again.
    steps.push("--ro-bind", home, home);
    readdirSync(home).filter((name) => !name.startsWith(".")).map((name) => join(home, name)).filter(isPlain).forEach(writable);
  }
  above.filter(inHome).forEach(writable);
  steps.push(...limits.readOnly.flatMap((path) => ["--ro-bind", path, path]));
  const covered: string[] = [];
  const mounts = [
    // A blocked place that is open read-only needs no cover, and its real folder must not get the cover's mode.
    ...limits.blocked.filter((path) => !limits.open.some((item) => item.path === path)).map((path) => ({ path, open: null })),
    ...limits.open.map((item) => ({ path: item.path, open: item })),
  ].sort((a, b) => a.path.length - b.path.length);
  for (const { path, open } of mounts) {
    if (open) {
      steps.push(open.write ? "--bind" : "--ro-bind", path, path);
    } else if (isFolder(path)) {
      steps.push("--tmpfs", path);
      covered.push(path);
    } else {
      if (!cover) throw new Error("A blocked file needs a cover.");
      steps.push("--ro-bind", cover, path);
    }
  }
  // Only once every folder inside a cover is in place.
  for (const path of covered) steps.push("--chmod", "0111", path, "--remount-ro", path);
  return steps;
}

/** Whether `path` is a file or folder that can be mounted, and not a link. */
function isPlain(path: string): boolean {
  try {
    const stat = lstatSync(path);
    return stat.isDirectory() || stat.isFile();
  } catch {
    return false;
  }
}

/** The folders above `path` that the host user could rename. */
function movableAbove(path: string): string[] {
  const folders: string[] = [];
  for (let folder = dirname(path); folder !== dirname(folder); folder = dirname(folder)) {
    try {
      accessSync(dirname(folder), constants.W_OK);
      folders.push(folder);
    } catch {
      // Its parent is not writable, so it stays where it is.
    }
  }
  return folders;
}

/** A computer has its own filesystem, process, and network namespaces. Chromium sets up
 * a nested user namespace for its renderer sandbox. No Skishes data is mounted except the
 * agent's computer profile and the sockets used to drive and watch the browser.
 */
export function bubblewrapComputerCommand(
  bwrap: string, profile: string, control: string, runtime: string, command: string[],
): string[] {
  return [
    bwrap,
    ...ISOLATION.filter((argument) => argument !== "--disable-userns"),
    "--uid", "1000", "--gid", "1000",
    ...systemMounts(),
    ...["/etc/ld.so.cache", "/etc/fonts", "/etc/ssl/certs", "/etc/pki", "/etc/ca-certificates", "/etc/localtime"]
      .flatMap((path) => ["--ro-bind-try", path, path]),
    "--tmpfs", "/tmp",
    "--tmpfs", "/dev/shm",
    "--bind", profile, "/home/skishes",
    "--bind", control, "/run/skishes-computer",
    "--ro-bind", runtime, "/run/skishes",
    "--chdir", "/home/skishes",
    "--remount-ro", "/",
    "--", ...command,
  ];
}

export type BubblewrapProbe = { ok: true; bwrap: string } | { ok: false; reason: string };

/**
 * Starts one trivial sandbox with the same isolation that scripts get. Some systems ship
 * bwrap but block the namespaces that it needs, such as some containers and distributions
 * that restrict unprivileged user namespaces.
 */
export function probeBubblewrap(env: Record<string, string | undefined> = process.env): BubblewrapProbe {
  const bwrap = Bun.which("bwrap", { PATH: env.PATH || "/usr/bin:/bin" });
  if (!bwrap) return { ok: false, reason: "the bwrap command is not installed" };
  try {
    const proc = Bun.spawnSync([bwrap, ...ISOLATION, "--tmpfs", "/tmp", ...systemMounts(), "--remount-ro", "/", "--", "/bin/sh", "-c", "exit 0"], {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "pipe",
      timeout: 5_000,
    });
    if (proc.exitCode === 0) return { ok: true, bwrap };
    const detail = proc.stderr.toString().trim().split("\n")[0] || `exit code ${proc.exitCode}`;
    return { ok: false, reason: `bwrap could not start a sandbox (${detail})` };
  } catch (error) {
    return { ok: false, reason: `bwrap could not start (${error instanceof Error ? error.message : String(error)})` };
  }
}

import { lstatSync, readlinkSync } from "node:fs";
import type { ConfinedPaths } from "./script-runner.ts";

/** Where a script on Linux finds commands, after the run folder's `staf`. */
export const LINUX_SCRIPT_PATH = ["/usr/local/bin", "/usr/bin", "/bin"];

/** Read-only system folders. On merged-/usr systems, most of the others are links into /usr. */
const SYSTEM_FOLDERS = ["/usr", "/bin", "/sbin", "/lib", "/lib32", "/lib64", "/libx32"];

/**
 * New namespaces for everything (users, processes, network, IPC, host name), so the script
 * has no network and sees only its own processes. A fresh /proc, a minimal /dev, and an
 * empty /tmp. The sandbox dies with Staf, and a new session keeps it off any terminal.
 */
const ISOLATION = [
  "--unshare-all",
  "--unshare-user",
  "--disable-userns",
  "--die-with-parent",
  "--new-session",
  "--proc", "/proc",
  "--dev", "/dev",
  "--tmpfs", "/tmp",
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
 * workspace, which it can write, its run folder, which holds the tool socket, and the
 * runtime that `staf tool` needs. Each appears at its host path.
 */
export function bubblewrapCommand(bwrap: string, paths: ConfinedPaths, script: string): string[] {
  return [
    bwrap,
    ...ISOLATION,
    ...systemMounts(),
    "--ro-bind-try", "/etc/ld.so.cache", "/etc/ld.so.cache",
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
    const proc = Bun.spawnSync([bwrap, ...ISOLATION, ...systemMounts(), "--remount-ro", "/", "--", "/bin/sh", "-c", "exit 0"], {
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

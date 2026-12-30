import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";

let root: string | undefined;
let parent = "/tmp";

/** Puts this process's folder in another one, which the caller deletes. Only the tests use it. */
export function setHostTempParent(folder: string): void {
  parent = folder;
}

/**
 * The folder that holds this host's temporary folders: turns, script runs, proxies, computers, and pages.
 * They share one parent, so that one rule keeps a limited host command out of all of them, also
 * those that start after it. The path is short, because macOS limits the length of a socket's path.
 */
export function hostTempRoot(): string {
  // A system cleanup can remove an old folder from /tmp while the host runs.
  if (root && existsSync(root)) return root;
  if (!root) process.on("exit", () => rmSync(root!, { recursive: true, force: true }));
  return (root = mkdtempSync(join(realpathSync(parent), "skishes-")));
}

/** Makes a temporary folder outside every folder that an agent can write. The caller deletes it. */
export function makeHostTemp(kind: "turn" | "job" | "proxy" | "computer" | "page"): string {
  return mkdtempSync(join(hostTempRoot(), `${kind}-`));
}

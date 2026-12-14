import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RestoredCopy } from "@skishes/protocol";

/**
 * `skishes backup restore` writes this file into the data folder that it restores. While it
 * exists, the host starts inactive: it runs no scheduled tasks, summary retries, bots, push
 * notifications, or automatic update checks. Activating the copy deletes the file. A file
 * that cannot be read still holds the host, so a damaged marker never starts jobs.
 */
export const RESTORED_FILE = "restored.json";

export function writeRestoredMarker(home: string, copy: RestoredCopy): void {
  writeFileSync(join(home, RESTORED_FILE), `${JSON.stringify(copy, null, 2)}\n`, { mode: 0o600 });
}

/** The restored copy that `home` holds, or null when it is an active data folder. */
export function readRestoredMarker(home: string): RestoredCopy | null {
  const file = join(home, RESTORED_FILE);
  if (!existsSync(file)) return null;
  const unknown: RestoredCopy = { restoredAt: null, backupCreatedAt: null, backupVersion: null, includesCredentials: null };
  try {
    const saved = JSON.parse(readFileSync(file, "utf8")) as Partial<RestoredCopy>;
    return {
      restoredAt: typeof saved.restoredAt === "number" ? saved.restoredAt : statSync(file).mtimeMs,
      backupCreatedAt: typeof saved.backupCreatedAt === "number" ? saved.backupCreatedAt : null,
      backupVersion: typeof saved.backupVersion === "string" ? saved.backupVersion : null,
      includesCredentials: typeof saved.includesCredentials === "boolean" ? saved.includesCredentials : null,
    };
  } catch {
    return unknown;
  }
}

/** Deletes the marker, so that the next start, or the running host, is active. */
export function clearRestoredMarker(home: string): void {
  rmSync(join(home, RESTORED_FILE), { force: true });
}

import { lstat, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import type { UpdateBackups } from "@skishes/protocol";
import { compareVersions } from "./release.ts";

/**
 * The database copies that the updater writes to `backups/before-<version>/skishes.db` before
 * each update, and the pruning that keeps only the newest of them.
 */

/** How many of these backups Skishes keeps after an update, until the owner picks another number. */
export const DEFAULT_KEEP_BACKUPS = 5;
/** The largest number that the owner can save. 0 means keep every backup. */
export const MAX_KEEP_BACKUPS = 1000;

const PREFIX = "before-";
const DATABASE = "skishes.db";
/** The only files that the updater writes into a backup folder. A folder with anything else is left alone. */
const OWN_FILES = new Set([DATABASE, `${DATABASE}.partial`]);
/** A folder is renamed to this prefix before it is deleted, so that a crash halfway leaves nothing that looks like a backup. */
const DELETING = ".deleting-";
/** How many folders are deleted at once. */
const CONCURRENCY = 8;

export interface UpdateBackup {
  /** The folder's name, such as `before-0.2.0-dev.100+29743bc`. */
  name: string;
  /** The version that the update installed. */
  version: string;
  path: string;
  /** The size of the files in the folder. */
  bytes: number;
  /** When the updater wrote the database copy: the copy's modification time. */
  at: number;
}

export interface PruneResult {
  /** The backups that were deleted, or that a dry run would delete, newest first. */
  removed: { name: string; bytes: number }[];
  /** Backups that Skishes could not delete, with the reason. */
  failed: { name: string; error: string }[];
  freedBytes: number;
  /** The backups that are left. */
  kept: UpdateBackup[];
}

/** The name of the backup folder that the updater writes before it installs this version. */
export function backupFolderName(version: string): string {
  return `${PREFIX}${version}`;
}

/**
 * Lists the update backups, newest first. Only `before-*` folders that hold a `skishes.db` file
 * count. "Newest" means the order of the updates, which is when the database was copied. Version
 * strings do not give that order, because a host can switch from Dev to an older Stable build.
 * The version breaks a tie, compared by its parts so that `dev.100` follows `dev.99`.
 */
export async function listUpdateBackups(home: string): Promise<UpdateBackup[]> {
  const folder = join(home, "backups");
  let names: string[];
  try {
    names = await readdir(folder);
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
  const found = await Promise.all(
    names.filter((name) => name.startsWith(PREFIX) && name.length > PREFIX.length).map((name) => readBackup(folder, name)),
  );
  return found.filter((backup): backup is UpdateBackup => backup !== null).sort(newestFirst);
}

export function newestFirst(a: UpdateBackup, b: UpdateBackup): number {
  return b.at - a.at || compareVersions(b.version, a.version) || (a.name < b.name ? 1 : a.name > b.name ? -1 : 0);
}

async function readBackup(folder: string, name: string): Promise<UpdateBackup | null> {
  const path = join(folder, name);
  try {
    const info = await lstat(path);
    if (!info.isDirectory()) return null;
    const database = await lstat(join(path, DATABASE));
    if (!database.isFile()) return null;
    let bytes = 0;
    for (const entry of await readdir(path)) {
      const file = await lstat(join(path, entry)).catch(() => null);
      if (file?.isFile()) bytes += file.size;
    }
    return { name, version: name.slice(PREFIX.length), path, bytes, at: database.mtimeMs };
  } catch {
    // A folder without a database copy, or one that changed while it was read, is not a backup.
    return null;
  }
}

export async function summarizeUpdateBackups(home: string): Promise<UpdateBackups> {
  return summarize(await listUpdateBackups(home));
}

function summarize(backups: UpdateBackup[]): UpdateBackups {
  return {
    count: backups.length,
    bytes: backups.reduce((sum, backup) => sum + backup.bytes, 0),
    newestAt: backups[0]?.at ?? null,
    oldestAt: backups.at(-1)?.at ?? null,
  };
}

/**
 * Deletes all but the newest `keep` update backups. Backups named in `protect` always stay, on
 * top of the newest ones. A folder that holds files the updater did not write, or that cannot
 * be deleted, is reported in `failed` and left in place. Running it again after a crash
 * finishes the work: folders that were half deleted are removed first.
 */
export async function pruneUpdateBackups(
  home: string,
  options: { keep: number; protect?: string[]; dryRun?: boolean },
): Promise<PruneResult> {
  const { keep, dryRun = false } = options;
  if (!Number.isInteger(keep) || keep < 1) throw new RangeError("Keep at least 1 backup.");
  const folder = join(home, "backups");
  if (!dryRun) await removeLeftovers(folder);

  const backups = await listUpdateBackups(home);
  const protect = new Set(options.protect ?? []);
  const doomed = backups.slice(keep).filter((backup) => !protect.has(backup.name));
  const result: PruneResult = { removed: [], failed: [], freedBytes: 0, kept: [] };
  const gone = new Set<string>();

  if (dryRun) {
    for (const backup of doomed) {
      const reason = await whyNotDeletable(backup.path);
      if (reason) result.failed.push({ name: backup.name, error: reason });
      else gone.add(backup.name);
    }
  } else {
    await eachLimited(doomed, CONCURRENCY, async (backup) => {
      const reason = await whyNotDeletable(backup.path);
      if (reason) {
        result.failed.push({ name: backup.name, error: reason });
        return;
      }
      const moved = join(folder, `${DELETING}${backup.name}`);
      try {
        await rename(backup.path, moved);
      } catch (error) {
        // Another prune, such as the CLI's, already took it.
        if (!isMissing(error)) result.failed.push({ name: backup.name, error: errorText(error) });
        return;
      }
      gone.add(backup.name);
      // The backup is gone once it is renamed. A file that cannot be deleted is removed by the next prune.
      await rm(moved, { recursive: true, force: true }).catch(() => {});
    });
  }

  for (const backup of backups) {
    if (gone.has(backup.name)) {
      result.removed.push({ name: backup.name, bytes: backup.bytes });
      result.freedBytes += backup.bytes;
    } else {
      result.kept.push(backup);
    }
  }
  // Deletions run in parallel, so put the failures back in order, newest first.
  const order = new Map(backups.map((backup, index) => [backup.name, index]));
  result.failed.sort((a, b) => order.get(a.name)! - order.get(b.name)!);
  return result;
}

export function summarizePrune(result: PruneResult): UpdateBackups {
  return summarize(result.kept);
}

/** Why a backup folder must stay, or null when it holds only files that the updater writes. */
async function whyNotDeletable(path: string): Promise<string | null> {
  try {
    for (const entry of await readdir(path)) {
      if (!OWN_FILES.has(entry)) return `It holds ${entry}, which Skishes did not write, so Skishes left the folder in place.`;
      const info = await lstat(join(path, entry));
      if (!info.isFile()) return `Its ${entry} is not a plain file, so Skishes left the folder in place.`;
    }
    return null;
  } catch (error) {
    return errorText(error);
  }
}

/** Finishes deletions that a crash or an error interrupted. Only Skishes makes these folders. */
async function removeLeftovers(folder: string): Promise<void> {
  let names: string[];
  try {
    names = await readdir(folder);
  } catch {
    return;
  }
  await eachLimited(
    names.filter((name) => name.startsWith(`${DELETING}${PREFIX}`)),
    CONCURRENCY,
    (name) => rm(join(folder, name), { recursive: true, force: true }).catch(() => {}),
  );
}

async function eachLimited<T>(items: T[], limit: number, run: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await run(items[next++]!);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === "ENOENT";
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

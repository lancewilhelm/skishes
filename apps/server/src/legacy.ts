// Skishes was called Staf until 2026-12-10. Hosts, services, browsers, scripts, and pages from
// before the rename still use the old names, so Skishes keeps reading them here. See the
// decision "Rename Staf to Skishes" in docs/decisions.md.

import { existsSync, lstatSync, renameSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

const OLD = "STAF_";
const LEGACY_DB_LINK_TARGET = "skishes.db";
const NEW = "SKISHES_";

/** The data folder, database, and service label that Staf used. */
export const LEGACY = {
  home: ".staf",
  db: "staf.db",
  sessionCookie: "staf_session",
  headerPrefix: "x-staf-",
  serviceLabel: (platform: string) => (platform === "darwin" ? "dev.staf.host" : "staf"),
  command: "staf",
} as const;

/**
 * Copies each old `STAF_*` setting to its `SKISHES_*` name, unless the new name is set. A
 * service that Staf installed sets `STAF_SERVICE`, so the label of that service is set too,
 * which lets `skishes update` and `skishes service` find it until it is installed again.
 */
export function adoptLegacyEnv(env: Record<string, string | undefined> = process.env, platform: string = process.platform): void {
  const legacyService = env[`${OLD}SERVICE`] !== undefined && env[`${NEW}SERVICE`] === undefined;
  for (const [name, value] of Object.entries(env)) {
    if (!name.startsWith(OLD) || value === undefined) continue;
    const renamed = NEW + name.slice(OLD.length);
    if (env[renamed] === undefined) env[renamed] = value;
  }
  if (legacyService && env[`${NEW}SERVICE_LABEL`] === undefined) {
    env[`${NEW}SERVICE_LABEL`] = LEGACY.serviceLabel(platform);
  }
}

/**
 * The default data folder: ~/.skishes, or ~/.staf while only the old folder exists, which is
 * the case until `skishes serve` moves it.
 */
export function defaultHome(home = homedir()): string {
  const renamed = join(home, ".skishes");
  const legacy = join(home, LEGACY.home);
  return !existsSync(renamed) && isRealFolder(legacy) ? legacy : renamed;
}

/**
 * Moves Staf's data to the new names, once, when the host starts. With no data folder set,
 * ~/.staf moves to ~/.skishes and leaves a link behind, so that paths saved before the move
 * still work. In the data folder, staf.db and its journal files become skishes.db. Returns a
 * line for the log about each thing that moved.
 */
export function migrateLegacyData(env: Record<string, string | undefined>, home = homedir()): string[] {
  const moved: string[] = [];
  let folder = env[`${NEW}HOME`];
  if (!folder) {
    const legacy = join(home, LEGACY.home);
    folder = join(home, ".skishes");
    if (!existsSync(folder) && isRealFolder(legacy)) {
      renameSync(legacy, folder);
      symlinkSync(folder, legacy);
      moved.push(`Moved ${legacy} to ${folder}, and left a link at ${legacy}.`);
    }
  }
  const oldDb = join(folder, LEGACY.db);
  const newDb = join(folder, "skishes.db");
  if (isRealFile(oldDb) && !existsSync(newDb)) {
    // The journal files go first, so that the database never sits beside the wrong journal.
    for (const suffix of ["-wal", "-shm"]) {
      if (existsSync(oldDb + suffix)) renameSync(oldDb + suffix, newDb + suffix);
    }
    renameSync(oldDb, newDb);
    // A build from before the rename, such as one that `skishes update rollback` restores,
    // opens staf.db. The link gives it the same database, and SQLite follows the link, so its
    // journal files sit beside skishes.db.
    symlinkSync(LEGACY_DB_LINK_TARGET, oldDb);
    moved.push(`Renamed ${oldDb} to ${newDb}, and left a link at ${oldDb}.`);
  }
  return moved;
}

/**
 * Adds the old `STAF_*` name beside each `SKISHES_*` setting that a script receives, because
 * scripts that agents wrote before the rename read the old names.
 */
export function withLegacyScriptEnv(env: Record<string, string>): Record<string, string> {
  const out = { ...env };
  for (const [name, value] of Object.entries(env)) {
    if (name.startsWith(NEW)) out[OLD + name.slice(NEW.length)] ??= value;
  }
  return out;
}

/**
 * Renames a binary that is still called `staf` to `skishes` in the same folder, and leaves a
 * link at the old name so that the `staf` command keeps working. `skishes service install`
 * does this, so that the service and later updates use the new name. Returns the path to use.
 */
export function renameLegacyBinary(path: string): { path: string; note: string | null } {
  const renamed = join(dirname(path), "skishes");
  if (basename(path) !== LEGACY.command || existsSync(renamed)) return { path, note: null };
  try {
    renameSync(path, renamed);
    symlinkSync("skishes", path);
  } catch {
    return { path: existsSync(renamed) ? renamed : path, note: null };
  }
  // `skishes update rollback` looks for the build that the last update replaced beside the
  // binary, under the binary's own name.
  const previous = `${path}.previous`;
  if (isRealFile(previous) && !existsSync(`${renamed}.previous`)) {
    try {
      renameSync(previous, `${renamed}.previous`);
    } catch {
      // Rollback then reports that there is no build to go back to, which is safe.
    }
  }
  return { path: renamed, note: `Renamed ${path} to ${renamed}, and left a link at ${path}.` };
}

/** A request header by its `x-skishes-` name, or by the `x-staf-` name that older clients send. */
export function requestHeader(headers: Headers, name: `x-skishes-${string}`): string | null {
  return headers.get(name) ?? headers.get(LEGACY.headerPrefix + name.slice("x-skishes-".length));
}

function isRealFile(path: string): boolean {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
}

function isRealFolder(path: string): boolean {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}

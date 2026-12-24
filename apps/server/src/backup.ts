import { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { BUILD } from "./build.ts";
import { HostLock, HostLockedError } from "./host-lock.ts";
import { RESTORED_FILE, writeRestoredMarker } from "./restored.ts";
import { dropTemporaryThreads, SCHEMA_VERSION } from "./store.ts";
import { closeQuietly, readTar, TarError, TarWriter } from "./tar.ts";

/**
 * Offline backups of a data folder, and restores into a new folder that starts inactive.
 *
 * A backup needs a stopped host. `createBackup` takes the folder's host lock for the whole
 * backup, so no host can start and change the database or the files while it reads them. A
 * SQLite snapshot alone would be consistent, but the workspaces beside it would not be.
 *
 * The archive is a plain tar file. Its last entry, `skishes-backup.json`, lists every folder
 * and file with its size and SHA-256. A restore checks the whole archive against that list
 * before it writes anything, and checks each file again as it writes it. The list detects
 * damage and edits. It does not prove who made the archive, because it is not signed.
 */

export const MANIFEST_NAME = "skishes-backup.json";
const MANIFEST_LIMIT = 64 << 20;
const FORMAT = "skishes-backup";
const FORMAT_VERSION = 1;

export interface BackupDirEntry {
  path: string;
  type: "dir";
  mode: number;
}

export interface BackupFileEntry {
  path: string;
  type: "file";
  mode: number;
  size: number;
  sha256: string;
}

export type BackupEntry = BackupDirEntry | BackupFileEntry;

export interface BackupManifest {
  format: typeof FORMAT;
  formatVersion: number;
  createdAt: number;
  build: { version: string; channel: string; commit: string | null };
  /** The schema of the database in the archive. */
  schemaVersion: number;
  includes: { credentials: boolean; agentHomes: boolean };
  /** Every folder and file in the archive, in archive order, except this manifest. */
  entries: BackupEntry[];
  /** Things that the backup left out because they are not plain files or folders. */
  skipped: Array<{ path: string; reason: string }>;
}

export class BackupError extends Error {}

export interface CreateBackupOptions {
  /** The data folder to back up. Its host must be stopped. */
  home: string;
  /** The archive to write. It must not exist yet. */
  out: string;
  /** Adds secrets.json, auth/, and the agents' browser profiles. */
  includeCredentials?: boolean;
  /** Adds the agents' home folders, where packages that they installed live. */
  includeAgentHomes?: boolean;
  now?: number;
}

export interface CreatedBackup {
  file: string;
  bytes: number;
  sha256: string;
  manifest: BackupManifest;
}

/** Paths under people/<person>/agents/<agent>/ that a default backup leaves out, by option. */
function excludedAgentFolder(path: string, options: { credentials: boolean; agentHomes: boolean }): boolean {
  const parts = path.split("/");
  if (parts.length < 5 || parts[0] !== "people" || parts[2] !== "agents") return false;
  if (parts[4] === "home") return !options.agentHomes;
  if (parts[4] === "computer") return !options.credentials;
  return false;
}

/** Whether a path in an archive needs the credentials option. */
function isCredentialPath(path: string): boolean {
  const parts = path.split("/");
  if (path === "secrets.json" || parts[0] === "auth") return true;
  return parts.length >= 5 && parts[0] === "people" && parts[2] === "agents" && parts[4] === "computer";
}

/**
 * Whether a path may appear in an archive. Everything else, such as host.lock, host.json,
 * cli-session.json, restored.json, the database's -wal and -shm files, logs, and updates, is
 * either live state of the host that made the backup or not household data.
 */
function isAllowedPath(path: string): boolean {
  if (!path || path.length > 4096 || path.includes("\0") || path.startsWith("/")) return false;
  const parts = path.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) return false;
  if (path === "skishes.db" || path === "secrets.json") return true;
  return parts[0] === "people" || parts[0] === "attachments" || parts[0] === "auth";
}

function hex(hasher: Bun.CryptoHasher): string {
  return hasher.digest("hex");
}

/** A default archive name in the current folder, such as skishes-backup-2026-12-13-210455.tar. */
export function defaultBackupName(now = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `skishes-backup-${date}-${time}.tar`;
}

/** Writes an archive of a stopped host's data folder. */
export function createBackup(options: CreateBackupOptions): CreatedBackup {
  const home = resolve(options.home);
  const out = resolve(options.out);
  const includes = { credentials: options.includeCredentials === true, agentHomes: options.includeAgentHomes === true };
  if (!existsSync(join(home, "skishes.db"))) throw new BackupError(`${home} has no skishes.db, so there is nothing to back up.`);
  if (existsSync(out)) throw new BackupError(`${out} already exists. Choose another file name.`);
  if (out === home || out.startsWith(`${home}/`)) {
    throw new BackupError("Write the backup outside the data folder, so that it is not part of the next backup.");
  }
  if (!existsSync(dirname(out))) throw new BackupError(`The folder ${dirname(out)} does not exist.`);

  let lock: HostLock;
  try {
    lock = HostLock.take(home);
  } catch (error) {
    if (error instanceof HostLockedError) {
      throw new BackupError(
        `${error.holder} Stop it first, with \`skishes service stop\` or by stopping \`skishes serve\`. ` +
          "A backup needs a stopped host, so that the database and the files in the folder match.",
      );
    }
    throw error;
  }

  const partial = join(dirname(out), `.${basename(out)}.partial-${randomBytes(4).toString("hex")}`);
  // SQLite makes the copy with the process's usual permissions, so it goes in a folder that only this user can open.
  let snapshotFolder: string | null = null;
  let fd: number | null = null;
  try {
    snapshotFolder = mkdtempSync(join(dirname(out), `.${basename(out)}.db-`));
    const snapshot = join(snapshotFolder, "skishes.db");
    const { schemaVersion, temporaryThreadIds } = snapshotDatabase(join(home, "skishes.db"), snapshot);
    // A temporary chat's files go with it, like its rows in the copy.
    const leftOut = new Set(temporaryThreadIds.map((id) => `attachments/${id}`));
    fd = openSync(partial, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
    const archive = new Bun.CryptoHasher("sha256");
    let bytes = 0;
    const tar = new TarWriter(fd, (chunk) => {
      archive.update(chunk);
      bytes += chunk.length;
    });
    const entries: BackupEntry[] = [];
    const skipped: BackupManifest["skipped"] = [];
    entries.push(writeFile(tar, snapshot, "skishes.db", 0o600));

    const walk = (relativePath: string): void => {
      const absolute = join(home, relativePath);
      let stat;
      try {
        stat = lstatSync(absolute);
      } catch {
        return;
      }
      if (stat.isSymbolicLink()) {
        skipped.push({ path: relativePath, reason: "symbolic link" });
      } else if (stat.isDirectory()) {
        if (excludedAgentFolder(relativePath, includes) || leftOut.has(relativePath)) return;
        tar.dir(relativePath, stat.mode & 0o777, stat.mtimeMs);
        entries.push({ path: relativePath, type: "dir", mode: stat.mode & 0o777 });
        for (const name of readdirSync(absolute).sort()) walk(`${relativePath}/${name}`);
      } else if (stat.isFile()) {
        entries.push(writeFile(tar, absolute, relativePath, stat.mode & 0o777));
      } else {
        skipped.push({ path: relativePath, reason: "not a regular file" });
      }
    };
    for (const top of ["people", "attachments"]) walk(top);
    if (includes.credentials) {
      walk("secrets.json");
      walk("auth");
    }

    const manifest: BackupManifest = {
      format: FORMAT,
      formatVersion: FORMAT_VERSION,
      createdAt: options.now ?? Date.now(),
      build: { version: BUILD.version, channel: BUILD.channel, commit: BUILD.commit },
      schemaVersion,
      includes,
      entries,
      skipped,
    };
    tar.bytes(MANIFEST_NAME, new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`), 0o600, manifest.createdAt);
    tar.end();
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    renameSync(partial, out);
    return { file: out, bytes, sha256: hex(archive), manifest };
  } catch (error) {
    if (error instanceof TarError) throw new BackupError(`${error.message} Make sure that nothing else changes the data folder, and try again.`);
    throw error;
  } finally {
    closeQuietly(fd);
    rmSync(partial, { force: true });
    if (snapshotFolder) rmSync(snapshotFolder, { recursive: true, force: true });
    lock.release();
  }
}

/**
 * Writes one consistent, self-contained copy of the database without its temporary chats, and
 * returns its schema version and the IDs of the temporary chats that it left out.
 */
function snapshotDatabase(source: string, target: string): { schemaVersion: number; temporaryThreadIds: string[] } {
  // The lock means no host has this database open. Opening it for writing lets SQLite replay a
  // write-ahead log that a crash left behind, and VACUUM INTO folds it into one file.
  const db = new Database(source);
  try {
    db.query("VACUUM INTO $target").run({ target });
  } finally {
    db.close();
  }
  chmodSync(target, 0o600);
  const copy = new Database(target);
  try {
    copy.run("PRAGMA journal_mode = DELETE");
    const temporaryThreadIds = dropTemporaryThreads(copy);
    checkIntegrity(copy, "The database");
    return { schemaVersion: (copy.query("PRAGMA user_version").get() as { user_version: number }).user_version, temporaryThreadIds };
  } finally {
    copy.close();
  }
}

function checkIntegrity(db: Database, label: string): void {
  const rows = db.query("PRAGMA integrity_check").all() as Array<{ integrity_check: string }>;
  if (rows.length !== 1 || rows[0]!.integrity_check !== "ok") {
    throw new BackupError(`${label} failed SQLite's integrity check: ${rows.slice(0, 3).map((row) => row.integrity_check).join("; ")}`);
  }
}

function writeFile(tar: TarWriter, absolute: string, path: string, mode: number): BackupFileEntry {
  const fd = openSync(absolute, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    const hasher = new Bun.CryptoHasher("sha256");
    tar.file({ path, mode, size: stat.size, mtimeMs: stat.mtimeMs }, (buffer, position) => {
      const got = readSync(fd, buffer, 0, buffer.length, position);
      if (position < stat.size) hasher.update(buffer.subarray(0, got));
      return got;
    });
    return { path, type: "file", mode, size: stat.size, sha256: hex(hasher) };
  } finally {
    closeSync(fd);
  }
}

/** One entry as an archive holds it, with the hash of its bytes. */
interface ScannedEntry {
  path: string;
  type: "dir" | "file";
  size: number;
  sha256: string | null;
}

/**
 * Reads the whole archive and checks it against its manifest, without writing anything. It
 * returns the manifest and the hash of the manifest's bytes.
 */
function scanArchive(file: string): { manifest: BackupManifest; manifestSha256: string } {
  let fd: number | null = null;
  try {
    fd = openSync(file, constants.O_RDONLY);
  } catch (error) {
    throw new BackupError(`Skishes could not open ${file}: ${(error as Error).message}`);
  }
  const scanned: ScannedEntry[] = [];
  const found: { manifest: Uint8Array | null } = { manifest: null };
  try {
    readTar(fd, (header) => {
      if (found.manifest !== null) throw new BackupError("The archive has entries after its manifest. It was changed after Skishes wrote it.");
      if (header.path === MANIFEST_NAME && header.type === "file") {
        if (header.size > MANIFEST_LIMIT) throw new BackupError("The archive's manifest is too large.");
        const bytes = new Uint8Array(header.size);
        let offset = 0;
        return (chunk) => {
          bytes.set(chunk, offset);
          offset += chunk.length;
          if (offset === header.size) found.manifest = bytes;
        };
      }
      const entry: ScannedEntry = { path: header.path, type: header.type, size: header.size, sha256: null };
      scanned.push(entry);
      if (header.type === "dir") return null;
      const hasher = new Bun.CryptoHasher("sha256");
      if (header.size === 0) entry.sha256 = hex(hasher);
      let seen = 0;
      return (chunk) => {
        hasher.update(chunk);
        seen += chunk.length;
        if (seen === header.size) entry.sha256 = hex(hasher);
      };
    });
  } catch (error) {
    if (error instanceof TarError) throw new BackupError(`${error.message}`);
    throw error;
  } finally {
    closeQuietly(fd);
  }
  const manifestBytes = found.manifest;
  if (manifestBytes === null) {
    throw new BackupError("The archive has no Skishes manifest at its end. It may be cut short, or it is not a Skishes backup.");
  }
  const manifest = parseManifest(manifestBytes);
  if (scanned.length !== manifest.entries.length) {
    throw new BackupError(`The archive holds ${scanned.length} entries, but its manifest lists ${manifest.entries.length}. It was changed after Skishes wrote it.`);
  }
  scanned.forEach((entry, index) => checkEntry(manifest.entries[index]!, entry));
  if (!manifest.entries.some((entry) => entry.path === "skishes.db" && entry.type === "file")) {
    throw new BackupError("The archive has no database.");
  }
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(manifestBytes);
  return { manifest, manifestSha256: hex(hasher) };
}

function checkEntry(expected: BackupEntry, actual: ScannedEntry): void {
  if (expected.path !== actual.path || expected.type !== actual.type) {
    throw new BackupError(`The archive holds ${actual.path} where its manifest lists ${expected.path}. It was changed after Skishes wrote it.`);
  }
  if (expected.type === "file" && (expected.size !== actual.size || expected.sha256 !== actual.sha256)) {
    throw new BackupError(`${actual.path} does not match the archive's manifest (size or SHA-256). The archive is damaged or was changed.`);
  }
}

function parseManifest(bytes: Uint8Array): BackupManifest {
  let manifest: BackupManifest;
  try {
    manifest = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as BackupManifest;
  } catch {
    throw new BackupError("The archive's manifest is not valid JSON.");
  }
  if (manifest?.format !== FORMAT) throw new BackupError("The file is not a Skishes backup.");
  if (manifest.formatVersion !== FORMAT_VERSION) {
    throw new BackupError(`This backup uses format ${manifest.formatVersion}, which this Skishes does not read. Use a newer Skishes.`);
  }
  const ok =
    typeof manifest.createdAt === "number" &&
    Number.isInteger(manifest.schemaVersion) &&
    typeof manifest.includes?.credentials === "boolean" &&
    typeof manifest.includes?.agentHomes === "boolean" &&
    Array.isArray(manifest.entries) &&
    Array.isArray(manifest.skipped ?? []);
  if (!ok) throw new BackupError("The archive's manifest is incomplete.");
  const seen = new Set<string>();
  for (const entry of manifest.entries) {
    const valid =
      typeof entry?.path === "string" &&
      (entry.type === "dir" || entry.type === "file") &&
      Number.isInteger(entry.mode) &&
      (entry.type === "dir" || (Number.isSafeInteger(entry.size) && entry.size >= 0 && /^[0-9a-f]{64}$/.test(entry.sha256)));
    if (!valid) throw new BackupError("The archive's manifest has a damaged entry.");
    if (!isAllowedPath(entry.path)) {
      throw new BackupError(`The archive holds ${JSON.stringify(entry.path)}, which a Skishes backup never contains. Skishes will not restore it.`);
    }
    if (isCredentialPath(entry.path) && !manifest.includes.credentials) {
      throw new BackupError(`The archive holds ${entry.path}, but its manifest says that it has no credentials. It was changed after Skishes wrote it.`);
    }
    if (seen.has(entry.path)) throw new BackupError(`The archive lists ${entry.path} twice.`);
    const parent = dirname(entry.path);
    if (parent !== "." && !seen.has(parent)) throw new BackupError(`The archive lists ${entry.path} before its folder.`);
    seen.add(entry.path);
  }
  return manifest;
}

function readableSchema(manifest: BackupManifest): void {
  if (manifest.schemaVersion > SCHEMA_VERSION) {
    throw new BackupError(
      `This backup's database uses schema ${manifest.schemaVersion}, but this Skishes reads schema ${SCHEMA_VERSION} at most. ` +
        `Restore it with Skishes ${manifest.build.version} or newer.`,
    );
  }
}

/**
 * Checks an archive: every entry against the manifest, and the database with SQLite's
 * integrity check in a private temporary folder that it deletes afterwards.
 */
export function verifyBackup(file: string): BackupManifest {
  const { manifest } = scanArchive(file);
  const scratch = mkdtempSync(join(tmpdir(), "skishes-verify-"));
  try {
    chmodSync(scratch, 0o700);
    extract(file, manifest, scratch, (path) => path === "skishes.db");
    checkDatabase(join(scratch, "skishes.db"), manifest.schemaVersion);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  return manifest;
}

function checkDatabase(path: string, schemaVersion: number): void {
  const db = new Database(path, { readonly: true });
  try {
    checkIntegrity(db, "The database in the archive");
    const actual = (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
    if (actual !== schemaVersion) {
      throw new BackupError(`The database in the archive is at schema ${actual}, but the manifest says ${schemaVersion}.`);
    }
  } finally {
    db.close();
  }
}

/**
 * Writes the archive's entries into `folder`, checking each one against the manifest again as it
 * goes, in case the file changed since the first check. `only` limits which files it writes.
 */
function extract(file: string, manifest: BackupManifest, folder: string, only?: (path: string) => boolean): void {
  const fd = openSync(file, constants.O_RDONLY);
  const mtimes: Array<{ path: string; mtimeMs: number }> = [];
  let index = 0;
  try {
    readTar(fd, (header) => {
      if (header.path === MANIFEST_NAME && index === manifest.entries.length) {
        index++;
        return null;
      }
      const expected = manifest.entries[index++];
      if (!expected || expected.path !== header.path || expected.type !== header.type) {
        throw new BackupError("The archive changed while Skishes was reading it.");
      }
      const target = join(folder, header.path);
      if (expected.type === "dir") {
        if (!only) {
          mkdirSync(target, { recursive: true, mode: 0o700 });
          chmodSync(target, (expected.mode & 0o777) | 0o700);
        }
        return null;
      }
      if (only && !only(header.path)) return null;
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      const out = openSync(target, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      const hasher = new Bun.CryptoHasher("sha256");
      let written = 0;
      const finish = () => {
        fsyncSync(out);
        closeSync(out);
        if (hex(hasher) !== expected.sha256) throw new BackupError("The archive changed while Skishes was reading it.");
        chmodSync(target, expected.mode & 0o777 & ~0o022);
        mtimes.push({ path: target, mtimeMs: header.mtimeMs });
      };
      if (expected.size === 0) {
        finish();
        return null;
      }
      return (chunk) => {
        hasher.update(chunk);
        let done = 0;
        while (done < chunk.length) done += writeSync(out, chunk, done, chunk.length - done);
        written += chunk.length;
        if (written === expected.size) finish();
      };
    });
  } catch (error) {
    if (error instanceof TarError) throw new BackupError(error.message);
    throw error;
  } finally {
    closeQuietly(fd);
  }
  if (index !== manifest.entries.length + 1) throw new BackupError("The archive changed while Skishes was reading it.");
  for (const { path, mtimeMs } of mtimes) {
    try {
      utimesSync(path, mtimeMs / 1000, mtimeMs / 1000);
    } catch {
      // Times are a convenience.
    }
  }
}

export interface RestoredBackup {
  home: string;
  manifest: BackupManifest;
}

/**
 * Restores an archive into `home`, which must be empty or missing. It checks the whole archive
 * first and changes nothing when the archive is damaged, edited, or too new for this build. It
 * then writes into a hidden folder inside `home`, checks the database, marks the copy as
 * restored, and moves everything into place. The restored host starts inactive.
 */
export function restoreBackup(file: string, target: string, now = Date.now()): RestoredBackup {
  const home = resolve(target);
  const { manifest } = scanArchive(file);
  readableSchema(manifest);

  const existed = existsSync(home);
  // A link to an empty folder, such as one on a data disk, is fine.
  if (existed && !statSync(home).isDirectory()) throw new BackupError(`${home} is not a folder.`);
  // Refuse a folder in use before writing the lock file into it. The check repeats under the lock.
  if (existed && restorableEntries(home).other.length > 0) throw notEmpty(home);
  if (!existed) mkdirSync(home, { recursive: true, mode: 0o700 });

  // Holding the folder's lock keeps a host from starting on it while the files move in.
  let lock: HostLock;
  try {
    lock = HostLock.take(home);
  } catch (error) {
    if (!existed) rmSync(home, { recursive: true, force: true });
    if (error instanceof HostLockedError) throw new BackupError(`${error.holder} Stop it, or restore into another folder.`);
    throw error;
  }
  const staging = join(home, `.restoring-${randomBytes(4).toString("hex")}`);
  try {
    // A restore that was killed partway leaves its lock file and a hidden staging folder. Nothing
    // else can be writing to that folder while this lock is held, so it is safe to remove.
    const { leftovers, other } = restorableEntries(home);
    if (other.length > 0) throw notEmpty(home);
    for (const name of leftovers) rmSync(join(home, name), { recursive: true, force: true });
    mkdirSync(staging, { mode: 0o700 });
    extract(file, manifest, staging);
    checkDatabase(join(staging, "skishes.db"), manifest.schemaVersion);
    endSignIns(join(staging, "skishes.db"));
    writeRestoredMarker(staging, {
      restoredAt: now,
      backupCreatedAt: manifest.createdAt,
      backupVersion: manifest.build.version,
      includesCredentials: manifest.includes.credentials,
    });
    // The marker goes first, so that a folder that is only partly moved still starts inactive.
    const names = readdirSync(staging).sort((a, b) => rank(a) - rank(b));
    for (const name of names) renameSync(join(staging, name), join(home, name));
    rmSync(staging, { recursive: true, force: true });
    chmodSync(home, 0o700);
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    lock.release();
    if (!existed) rmSync(home, { recursive: true, force: true });
    throw error;
  }
  lock.release();
  return { home, manifest };
}

/**
 * Ends every sign-in, unused invite, and reset link in a restored database, and removes the devices
 * that got notifications for a person with a password. The backup may hold some that were ended after
 * it was made, such as those of a stolen phone.
 */
function endSignIns(path: string): void {
  const db = new Database(path);
  try {
    db.transaction(() => {
      const has = (table: string) => db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !== null;
      if (has("auth_sessions")) db.run("DELETE FROM auth_sessions");
      if (has("person_invites")) db.run("DELETE FROM person_invites WHERE used_at IS NULL");
      if (has("push_subscriptions") && has("people")) {
        db.run("DELETE FROM push_subscriptions WHERE person_id IN (SELECT id FROM people WHERE password_hash IS NOT NULL)");
      }
    })();
  } finally {
    db.close();
  }
}

/** What a restore may find in its target folder: nothing, or what a killed restore left behind. */
function restorableEntries(home: string): { leftovers: string[]; other: string[] } {
  const present = readdirSync(home).filter((name) => name !== "host.lock" && name !== "host.json");
  const leftovers = present.filter((name) => name.startsWith(".restoring-"));
  return { leftovers, other: present.filter((name) => !name.startsWith(".restoring-")) };
}

function notEmpty(home: string): BackupError {
  return new BackupError(`${home} is not empty. Restore into an empty or new folder, so that nothing there is replaced.`);
}

function rank(name: string): number {
  if (name === RESTORED_FILE) return 0;
  if (name === "skishes.db") return 2;
  return 1;
}

/** A short description of an archive for people. */
export function describeManifest(manifest: BackupManifest): string[] {
  const files = manifest.entries.filter((entry) => entry.type === "file");
  const bytes = files.reduce((sum, entry) => sum + (entry as BackupFileEntry).size, 0);
  return [
    `Made ${new Date(manifest.createdAt).toLocaleString()} by Skishes ${manifest.build.version}, database schema ${manifest.schemaVersion}.`,
    `${files.length} files, ${formatBytes(bytes)} before packing.`,
    `Credentials: ${manifest.includes.credentials ? "included" : "left out"}. Agent home folders: ${manifest.includes.agentHomes ? "included" : "left out"}.`,
    ...(manifest.skipped.length > 0
      ? [`Left out ${manifest.skipped.length} item${manifest.skipped.length === 1 ? "" : "s"} that are not plain files, such as ${manifest.skipped[0]!.path} (${manifest.skipped[0]!.reason}).`]
      : []),
  ];
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KiB", "MiB", "GiB", "TiB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(1)} ${units[unit]}`;
}

import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { SkishesApiError } from "@skishes/protocol";
import { BackupError, createBackup, defaultBackupName, describeManifest, formatBytes, restoreBackup, verifyBackup } from "../backup.ts";
import { BUILD } from "../build.ts";
import { resolvePaths } from "../config.ts";
import { HostLock, HostLockedError } from "../host-lock.ts";
import { clearRestoredMarker, readRestoredMarker } from "../restored.ts";
import { backupFolderName, MAX_KEEP_BACKUPS, pruneUpdateBackups } from "../update-backups.ts";
import { CliError, connect } from "./commands.ts";

const USAGE = `Usage:
  skishes backup create [--out <file>] [--include-credentials] [--include-agent-homes]
  skishes backup verify <file>
  skishes backup restore <file> [--home <empty folder>]
  skishes backup activate
  skishes backup prune --keep <number> [--dry-run]`;

/**
 * `skishes backup`: offline backups, checks, restores into an inactive copy, activation, and
 * pruning of the database copies that updates leave in backups/.
 */
export async function backup(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      out: { type: "string" },
      home: { type: "string" },
      "include-credentials": { type: "boolean", default: false },
      "include-agent-homes": { type: "boolean", default: false },
      keep: { type: "string" },
      "dry-run": { type: "boolean", default: false },
    },
  });
  const [action, ...rest] = positionals;
  try {
    switch (action) {
      case "create":
        if (rest.length > 0 || values.home !== undefined) throw new CliError(USAGE);
        return create(values.out, values["include-credentials"], values["include-agent-homes"]);
      case "verify":
        if (rest.length !== 1) throw new CliError(USAGE);
        return verify(rest[0]!);
      case "restore":
        if (rest.length !== 1) throw new CliError(USAGE);
        return restore(rest[0]!, values.home);
      case "activate":
        if (rest.length > 0) throw new CliError(USAGE);
        return await activate();
      case "prune":
        if (rest.length > 0 || values.keep === undefined) throw new CliError(USAGE);
        return await prune(values.keep, values["dry-run"]);
      default:
        throw new CliError(USAGE);
    }
  } catch (error) {
    if (error instanceof BackupError) throw new CliError(error.message);
    throw error;
  }
}

function create(out: string | undefined, includeCredentials: boolean, includeAgentHomes: boolean): number {
  const home = resolvePaths().home;
  const file = resolve(out ?? defaultBackupName());
  process.stdout.write(`Backing up ${home}…\n`);
  const created = createBackup({ home, out: file, includeCredentials, includeAgentHomes });
  process.stdout.write(
    [
      `Wrote ${created.file} (${formatBytes(created.bytes)}, mode 0600).`,
      ...describeManifest(created.manifest),
      `SHA-256 of the archive: ${created.sha256}`,
      "Keep this file private. The database, workspaces, and attachments hold the household's messages and files.",
      ...(includeCredentials
        ? ["This archive holds sign-ins, tokens, and saved secrets. Anyone who has it can use them. It is not encrypted."]
        : ["Sign-ins and saved secrets are left out. After a restore, sign in to providers and integrations again."]),
      "",
    ].join("\n"),
  );
  return 0;
}

function verify(file: string): number {
  const manifest = verifyBackup(resolve(file));
  process.stdout.write([`${resolve(file)} is a complete Skishes backup.`, ...describeManifest(manifest), ""].join("\n"));
  return 0;
}

function restore(file: string, home: string | undefined): number {
  const target = resolve(home ?? resolvePaths().home);
  process.stdout.write(`Checking ${resolve(file)}…\n`);
  const restored = restoreBackup(resolve(file), target);
  const env = home !== undefined ? `SKISHES_HOME=${restored.home} ` : "";
  process.stdout.write(
    [
      `Restored the backup into ${restored.home}.`,
      ...describeManifest(restored.manifest),
      "The restored copy starts inactive. It runs no scheduled tasks, summary retries, bots, push notifications, or",
      "automatic update checks until you activate it, even after a restart.",
      `Start it with \`${env}skishes serve\` (or \`skishes service install\` with SKISHES_HOME set), check it, and stop`,
      "the host that the backup came from. Then activate it from the banner in Skishes, or with",
      `\`${env}skishes backup activate\`.`,
      "",
    ].join("\n"),
  );
  return 0;
}

/**
 * Activates the restored copy in SKISHES_HOME. A stopped copy is activated here, so that it
 * starts active. A running copy is activated through its own API, so that its background work
 * starts at once.
 */
async function activate(): Promise<number> {
  const home = resolvePaths().home;
  if (!readRestoredMarker(home)) {
    process.stdout.write(`${home} is not an inactive restored copy. Nothing to do.\n`);
    return 0;
  }
  let lock: HostLock | null = null;
  try {
    lock = HostLock.take(home);
  } catch (error) {
    if (!(error instanceof HostLockedError)) throw error;
    const api = await connect(error.owner?.url ?? undefined);
    try {
      await api.activateHost();
    } catch (apiError) {
      if (apiError instanceof SkishesApiError && apiError.status === 401) {
        throw new CliError("Sign in as the host owner with `skishes auth login` first.");
      }
      if (apiError instanceof SkishesApiError) throw new CliError(apiError.message);
      throw apiError;
    }
    process.stdout.write(`Activated the running host at ${api.baseUrl}. Its scheduled tasks, bots, and notifications start now.\n`);
    return 0;
  }
  try {
    clearRestoredMarker(home);
  } finally {
    lock.release();
  }
  process.stdout.write(`Activated ${home}. Its scheduled tasks, bots, and notifications start when Skishes starts.\n`);
  return 0;
}

/**
 * Deletes all but the newest update backups in backups/. It works on the folder directly, so it
 * runs whether or not the host does. The backup made before this build was installed always stays.
 */
async function prune(keepText: string, dryRun: boolean): Promise<number> {
  const keep = Number(keepText);
  if (!/^\d+$/.test(keepText) || keep < 1 || keep > MAX_KEEP_BACKUPS) {
    throw new CliError(`--keep must be a whole number from 1 to ${MAX_KEEP_BACKUPS}.`);
  }
  const home = resolvePaths().home;
  const result = await pruneUpdateBackups(home, { keep, protect: [backupFolderName(BUILD.version)], dryRun });
  const lines: string[] = [];
  const verb = dryRun ? "Would delete" : "Deleted";
  for (const { name, bytes } of result.removed) lines.push(`${verb} backups/${name} (${formatBytes(bytes)})`);
  for (const { name, error } of result.failed) lines.push(`Could not delete backups/${name}: ${error}`);
  const count = result.removed.length;
  const kept = result.kept.length;
  if (count === 0) {
    lines.push(`Nothing to delete. ${home}/backups has ${kept} update ${kept === 1 ? "backup" : "backups"}.`);
  } else {
    lines.push(
      `${verb} ${count} update ${count === 1 ? "backup" : "backups"} and ${dryRun ? "free" : "freed"} ` +
        `${formatBytes(result.freedBytes)}. ${kept} ${kept === 1 ? "backup stays" : "backups stay"}.`,
    );
  }
  if (dryRun && count > 0) lines.push("This was a dry run. Run it again without --dry-run to delete them.");
  process.stdout.write(`${lines.join("\n")}\n`);
  return result.failed.length > 0 ? 1 : 0;
}

import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import type { Database } from "bun:sqlite";
import { basename, dirname, join } from "node:path";
import { WORKSPACE_LIST_LIMIT, WORKSPACE_SEARCH_LIMIT, type WorkspaceEntry, type WorkspaceListing, type WorkspaceSearchResult } from "@skishes/protocol";
import type { Store } from "./store.ts";
import { cleanWorkspacePath, compareNames, describeFile, readSearch, WorkspacePathError } from "./workspace-files.ts";

/**
 * A private Skish's files. They are rows of its vault, so they are encrypted with its chats and are
 * never on disk as plain text. Paths look like those of a workspace, such as `journal/2026-12-29.md`,
 * and a folder exists while a file is in it. See "Files of a private Skish" in docs/spec.md.
 */

/** The host encrypts the whole vault each time that it saves it, so a vault has room for writing and not for media. */
export const MAX_VAULT_FILES_BYTES = 20 * 1024 * 1024;
const MAX_VAULT_FILES = 5000;
const MAX_NAME_BYTES = 255;
const MAX_PATH_BYTES = 1000;

export interface VaultFile {
  path: string;
  sizeBytes: number;
  modifiedAt: number;
}

const invalid = (message: string) => new WorkspacePathError(message, 400);
const missing = () => new WorkspacePathError("That file or folder does not exist in the workspace.", 404);

export class VaultFiles {
  constructor(private readonly store: Store, private readonly owner: { personId: string; agentId: string }) {}

  list(): VaultFile[] {
    return this.store.listVaultFiles(this.owner.agentId, this.owner.personId);
  }

  read(path: string): Buffer | null {
    return this.store.readVaultFile(this.owner.agentId, cleanVaultPath(path), this.owner.personId);
  }

  /** Creates or replaces a file. Refuses a path that could not become a file on disk when the Skish moves out. */
  write(rawPath: string, data: string | Uint8Array): void {
    const path = cleanVaultPath(rawPath);
    const bytes = Buffer.from(data as Uint8Array);
    const others = this.list().filter((file) => file.path !== path);
    const problem = vaultFilesProblem([...others, { path, sizeBytes: bytes.byteLength, modifiedAt: 0 }]);
    if (problem) throw invalid(problem);
    this.store.writeVaultFile(this.owner.agentId, path, bytes, this.owner.personId);
  }

  delete(path: string): void {
    if (!this.store.deleteVaultFile(this.owner.agentId, cleanVaultPath(path), this.owner.personId)) throw missing();
  }

  /** Deletes a file, or with `folder` a folder and everything in it. Returns how many files it deleted. */
  remove(rawPath: string, options: { folder?: boolean } = {}): number {
    const path = cleanVaultPath(rawPath);
    if (!path) throw invalid("The whole workspace cannot be deleted at once.");
    const found = this.at(path);
    if (found.length === 0) throw missing();
    if (found[0]!.path !== path && !options.folder) {
      throw invalid(`${path} is a folder with ${found.length} ${found.length === 1 ? "file" : "files"}. Set recursive to delete all of it.`);
    }
    for (const file of found) this.delete(file.path);
    return found.length;
  }

  /** Moves or renames a file or a folder. It never replaces anything. */
  move(rawFrom: string, rawTo: string): void {
    const from = cleanVaultPath(rawFrom);
    const to = cleanVaultPath(rawTo);
    if (!from || !to) throw invalid("Give the path of a file or folder, and its new path.");
    const moving = this.at(from);
    if (moving.length === 0) throw missing();
    if (to === from || this.at(to).length > 0) throw invalid(`${to} already exists.`);
    if (to.startsWith(`${from}/`)) throw invalid("A folder cannot move into itself.");
    const moved = moving.map((file) => ({ ...file, path: to + file.path.slice(from.length) }));
    const sources = new Set(moving.map((file) => file.path));
    const problem = vaultFilesProblem([...this.list().filter((file) => !sources.has(file.path)), ...moved]);
    if (problem) throw invalid(problem);
    moving.forEach((file, index) => this.store.renameVaultFile(this.owner.agentId, file.path, moved[index]!.path, this.owner.personId));
  }

  /** The file at a path, or the files in the folder at it. */
  private at(path: string): VaultFile[] {
    return this.list().filter((file) => file.path === path || file.path.startsWith(`${path}/`));
  }

  /** Lists one folder, as `listWorkspaceFolder` does for a workspace on disk. */
  listFolder(rawPath: string, options: { hidden?: boolean; limit?: number } = {}): WorkspaceListing {
    const folder = cleanVaultPath(rawPath);
    const limit = options.limit ?? WORKSPACE_LIST_LIMIT;
    const files = this.list();
    if (files.some((file) => file.path === folder)) throw invalid("That path is not a folder.");
    const all = this.entries(files).filter((entry) => parentOf(entry.path) === folder);
    if (folder && all.length === 0) throw missing();
    const entries = all
      .filter((entry) => options.hidden || !entry.name.startsWith("."))
      .sort((a, b) => (a.kind === b.kind ? compareNames(a.name, b.name) : a.kind === "folder" ? -1 : 1));
    return { path: folder, entries: entries.slice(0, limit), total: entries.length, ...(entries.length > limit ? { truncated: true } : {}) };
  }

  /** Finds files and folders whose names contain the query, newest first. */
  search(rawQuery: string, options: { hidden?: boolean; limit?: number } = {}): WorkspaceSearchResult {
    const query = readSearch(rawQuery);
    const limit = options.limit ?? WORKSPACE_SEARCH_LIMIT;
    const entries = this.entries(this.list())
      .filter((entry) => entry.name.toLowerCase().includes(query.toLowerCase()))
      .filter((entry) => options.hidden || !entry.path.split("/").some((part) => part.startsWith(".")))
      .sort((a, b) => b.modifiedAt - a.modifiedAt || compareNames(a.path, b.path));
    return { query, entries: entries.slice(0, limit), ...(entries.length > limit ? { truncated: true } : {}) };
  }

  open(rawPath: string): { name: string; mimeType: string; bytes: Buffer } {
    const path = cleanVaultPath(rawPath);
    const bytes = this.read(path);
    if (!bytes) throw missing();
    const { name, mimeType } = describeFile(this.owner.agentId, path, { sizeBytes: bytes.length, modifiedAt: 0 });
    return { name, mimeType, bytes };
  }

  /** Every file, and each folder that holds one, which counts as changed when its newest file did. */
  private entries(files: VaultFile[]): WorkspaceEntry[] {
    const folders = new Map<string, number>();
    for (const file of files) {
      for (let folder = parentOf(file.path); folder; folder = parentOf(folder)) {
        folders.set(folder, Math.max(folders.get(folder) ?? 0, file.modifiedAt));
      }
    }
    return [
      ...[...folders].map(([path, modifiedAt]) => ({ kind: "folder" as const, path, name: basename(path), modifiedAt })),
      ...files.map((file) => describeFile(this.owner.agentId, file.path, file)),
    ];
  }
}

/** A path in its normal form. Accents are composed, so that a name typed on a Mac and one from a model are the same file. */
export function cleanVaultPath(raw: string): string {
  return cleanWorkspacePath(raw).normalize("NFC");
}

function parentOf(path: string): string {
  const parent = dirname(path);
  return parent === "." ? "" : parent;
}

/** Why a vault cannot hold these files together, or null. */
function vaultFilesProblem(files: readonly VaultFile[]): string | null {
  if (files.length > MAX_VAULT_FILES) return `A private Skish can keep up to ${MAX_VAULT_FILES.toLocaleString("en-US")} files.`;
  if (files.reduce((sum, file) => sum + file.sizeBytes, 0) > MAX_VAULT_FILES_BYTES) {
    return `A private Skish can keep up to ${MAX_VAULT_FILES_BYTES / 1024 / 1024} MB of files.`;
  }
  // Some disks ignore case, so two such names would be one file there when the Skish moves out.
  const names = new Map<string, string>();
  for (const { path } of files) {
    if (!path) return "A file needs a name.";
    if (Buffer.byteLength(path) > MAX_PATH_BYTES || path.split("/").some((part) => Buffer.byteLength(part) > MAX_NAME_BYTES)) return "That file name is too long.";
    const same = names.get(path.toLowerCase());
    if (same) return `"${path}" and "${same}" differ only in capital letters.`;
    names.set(path.toLowerCase(), path);
  }
  for (const { path } of files) {
    for (let folder = parentOf(path); folder; folder = parentOf(folder)) {
      const file = names.get(folder.toLowerCase());
      if (file) return `"${file}" is a file, so it cannot also be a folder.`;
    }
  }
  return null;
}

// Moving files between the workspace on disk and the vault

/** The files of a workspace on disk, with what stops them from moving into a vault, or null. */
export function scanWorkspace(workspace: string): { files: Array<VaultFile & { source: string }>; problem: string | null } {
  const files: Array<VaultFile & { source: string }> = [];
  let problem: string | null = null;
  const walk = (folder: string, prefix: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (files.length > MAX_VAULT_FILES) return;
      const source = join(folder, entry.name);
      const path = `${prefix}${entry.name}`.normalize("NFC");
      if (entry.isDirectory()) walk(source, `${path}/`);
      else if (entry.isFile()) {
        const stat = statSync(source);
        files.push({ path, source, sizeBytes: stat.size, modifiedAt: Math.round(stat.mtimeMs) });
      } else problem ??= `"${path}" is a link or a special file, which cannot be encrypted.`;
    }
  };
  if (existsSync(workspace)) walk(workspace, "");
  return { files, problem: problem ?? vaultFilesProblem(files) };
}

/** Copies a workspace's files into a vault's database. */
export function copyFilesIn(files: ReadonlyArray<VaultFile & { source: string }>, vault: Database): void {
  const insert = vault.query("INSERT INTO vault_files (path, data, modified_at) VALUES ($path, $data, $modifiedAt)");
  for (const { path, source, modifiedAt } of files) insert.run({ path, data: readFileSync(source), modifiedAt });
}

/**
 * Where a workspace waits while its Skish moves. Moving in renames the workspace to it and deletes it
 * once the Skish counts as private. Moving out writes the files to it and renames it once the Skish is
 * plain again. So whichever side of that a stop falls on, `settleWorkspace` knows what the folder is.
 */
const waitingPath = (workspace: string) => `${workspace}.moving`;

/** Sets a workspace aside before its Skish becomes private. */
export function setWorkspaceAside(workspace: string): void {
  if (existsSync(workspace)) renameSync(workspace, waitingPath(workspace));
}

/** Writes a vault's files as plain files beside the workspace, before its Skish leaves the private space. */
export function copyFilesOut(vault: Database, workspace: string): void {
  const waiting = waitingPath(workspace);
  rmSync(waiting, { recursive: true, force: true });
  mkdirSync(waiting, { recursive: true, mode: 0o700 });
  try {
    for (const { path } of vault.query("SELECT path FROM vault_files").all() as Array<{ path: string }>) {
      const row = vault.query("SELECT data, modified_at FROM vault_files WHERE path = $path").get({ path }) as { data: Uint8Array; modified_at: number };
      const target = join(waiting, path);
      mkdirSync(dirname(target), { recursive: true });
      const fd = openSync(target, "wx");
      try {
        writeFileSync(fd, row.data);
      } finally {
        closeSync(fd);
      }
      utimesSync(target, row.modified_at / 1000, row.modified_at / 1000);
    }
  } catch (error) {
    rmSync(waiting, { recursive: true, force: true });
    throw error;
  }
}

/**
 * Finishes a move, or cleans up after one that stopped halfway. A private Skish's files are in its
 * vault, so the plain copy is deleted. Any other Skish's are only there, so they become its workspace.
 */
export function settleWorkspace(workspace: string, locked: boolean): void {
  const waiting = waitingPath(workspace);
  if (!existsSync(waiting)) return;
  if (locked) return rmSync(waiting, { recursive: true, force: true });
  // Reading a Skish makes an empty workspace. One with files in it stays, and this fails.
  if (existsSync(workspace)) rmdirSync(workspace);
  renameSync(waiting, workspace);
}

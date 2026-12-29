import { existsSync, lstatSync, readdirSync, realpathSync, statSync, type Dirent } from "node:fs";
import { basename, join, sep } from "node:path";
import {
  WORKSPACE_LIST_LIMIT,
  WORKSPACE_SEARCH_DEPTH,
  WORKSPACE_SEARCH_LIMIT,
  WORKSPACE_SEARCH_SCAN_LIMIT,
  type WorkspaceEntry,
  type WorkspaceFile,
  type WorkspaceListing,
  type WorkspaceSearchResult,
} from "@skishes/protocol";
import { normalizeMimeType, sanitizeFilename } from "./attachments.ts";
import { deleteRealFile } from "./pinned-fs.ts";

// The web app's workspace browser reads an agent's workspace through these functions.
// Every path comes from a request, so each one is checked twice: as text (no "..", not
// absolute) and on disk (its real path, with symbolic links resolved, is inside the workspace).

/** Folders that a search skips, because tools fill them with files that a person did not make. */
const SEARCH_SKIPPED_FOLDERS = new Set([".git", "node_modules", "__pycache__", ".venv", "venv"]);
const MAX_QUERY_LENGTH = 200;
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
export const compareNames = collator.compare;

/** A workspace path that a request may not use (400), or that does not exist (404). */
export class WorkspacePathError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404,
  ) {
    super(message);
  }
}

const invalid = (message: string) => new WorkspacePathError(message, 400);
const missing = () => new WorkspacePathError("That file or folder does not exist in the workspace.", 404);

/**
 * Checks a workspace-relative path from a request, and returns it in a normal form, with ""
 * for the workspace root. It rejects absolute paths and any ".." segment, even one that
 * would stay inside the workspace, so that no request can name a place above it.
 */
export function cleanWorkspacePath(raw: string): string {
  if (raw.includes("\0")) throw invalid("That path is not valid.");
  if (raw.startsWith("/")) throw invalid("Provide a relative path inside the workspace.");
  const parts = raw.split("/").filter((part) => part !== "" && part !== ".");
  if (parts.includes("..")) throw invalid('A workspace path cannot contain "..".');
  return parts.join("/");
}

function isInside(root: string, target: string): boolean {
  return target === root || target.startsWith(root + sep);
}

/** The real path of `rel`, after it checks that the path exists and that its target is inside the workspace. */
function resolveInside(root: string, rel: string): string {
  let real: string;
  try {
    real = realpathSync(join(root, rel));
  } catch {
    throw missing();
  }
  if (!isInside(root, real)) throw invalid("That path is outside the agent's workspace.");
  return real;
}

/**
 * Whether a folder entry is a file or a folder. A symbolic link counts as its target when the
 * target is inside the workspace. Links that point outside it, broken links, and special
 * files return null, so they are never listed.
 */
function entryKind(root: string, abs: string, dirent: Dirent): "file" | "folder" | null {
  if (dirent.isDirectory()) return "folder";
  if (dirent.isFile()) return "file";
  if (!dirent.isSymbolicLink()) return null;
  try {
    const real = realpathSync(abs);
    if (!isInside(root, real)) return null;
    const stat = statSync(real);
    return stat.isDirectory() ? "folder" : stat.isFile() ? "file" : null;
  } catch {
    return null;
  }
}

function workspaceFileUrl(agentId: string, rel: string): string {
  return `/api/agents/${encodeURIComponent(agentId)}/workspace?path=${encodeURIComponent(rel)}`;
}

/** Describes one entry, or returns null if it disappeared since the folder was read. */
function describe(agentId: string, rel: string, abs: string, kind: "file" | "folder"): WorkspaceEntry | null {
  let stat;
  try {
    stat = statSync(abs);
  } catch {
    return null;
  }
  const modifiedAt = Math.round(stat.mtimeMs);
  if (kind === "folder") return { kind, path: rel, name: basename(rel), modifiedAt };
  return describeFile(agentId, rel, { sizeBytes: stat.size, modifiedAt });
}

export function describeFile(agentId: string, rel: string, { sizeBytes, modifiedAt }: { sizeBytes: number; modifiedAt: number }): WorkspaceFile {
  const name = basename(rel);
  return { kind: "file", path: rel, name, mimeType: normalizeMimeType(null, name), sizeBytes, modifiedAt, url: workspaceFileUrl(agentId, rel) };
}

/** The text of a search by name, or an error when it is empty or too long. */
export function readSearch(raw: string): string {
  const query = raw.trim();
  if (!query) throw invalid("Type something to search for.");
  if (query.length > MAX_QUERY_LENGTH) throw invalid(`Search for at most ${MAX_QUERY_LENGTH} characters.`);
  return query;
}

/**
 * Lists one folder of a workspace, with folders first and then files, each by name. Dotfiles
 * are left out unless `hidden` is true. Only the first `limit` entries are returned.
 */
export function listWorkspaceFolder(
  agentId: string,
  workspaceDir: string,
  rawPath: string,
  options: { hidden?: boolean; limit?: number } = {},
): WorkspaceListing {
  const rel = cleanWorkspacePath(rawPath);
  const limit = options.limit ?? WORKSPACE_LIST_LIMIT;
  if (!existsSync(workspaceDir)) {
    if (rel === "") return { path: "", entries: [], total: 0 };
    throw missing();
  }
  const root = realpathSync(workspaceDir);
  const real = resolveInside(root, rel);
  if (!statSync(real).isDirectory()) throw invalid("That path is not a folder.");

  const found: Array<{ name: string; kind: "file" | "folder" }> = [];
  for (const dirent of readdirSync(real, { withFileTypes: true })) {
    if (!options.hidden && dirent.name.startsWith(".")) continue;
    const kind = entryKind(root, join(real, dirent.name), dirent);
    if (kind) found.push({ name: dirent.name, kind });
  }
  found.sort((a, b) => (a.kind === b.kind ? collator.compare(a.name, b.name) : a.kind === "folder" ? -1 : 1));

  const entries: WorkspaceEntry[] = [];
  for (const { name, kind } of found.slice(0, limit)) {
    const entry = describe(agentId, rel ? `${rel}/${name}` : name, join(real, name), kind);
    if (entry) entries.push(entry);
  }
  return { path: rel, entries, total: found.length, ...(found.length > limit ? { truncated: true } : {}) };
}

/**
 * Finds files and folders anywhere in a workspace whose names contain `query`, ignoring case,
 * newest first. The search reads folders level by level, so shallow matches come first. It
 * stops after `limit` matches or `scanLimit` entries, does not read folders more than `depth`
 * levels below the root, skips tool folders such as `node_modules`, and does not enter
 * folders through symbolic links, so it cannot loop or leave the workspace.
 */
export function searchWorkspace(
  agentId: string,
  workspaceDir: string,
  rawQuery: string,
  options: { hidden?: boolean; limit?: number; depth?: number; scanLimit?: number } = {},
): WorkspaceSearchResult {
  const query = readSearch(rawQuery);
  if (!existsSync(workspaceDir)) return { query, entries: [] };
  const limit = options.limit ?? WORKSPACE_SEARCH_LIMIT;
  const depth = options.depth ?? WORKSPACE_SEARCH_DEPTH;
  const scanLimit = options.scanLimit ?? WORKSPACE_SEARCH_SCAN_LIMIT;
  const needle = query.toLowerCase();

  const root = realpathSync(workspaceDir);
  const entries: WorkspaceEntry[] = [];
  const queue: Array<{ abs: string; rel: string; level: number }> = [{ abs: root, rel: "", level: 0 }];
  let scanned = 0;
  let truncated = false;

  search: for (let next = 0; next < queue.length; next++) {
    const folder = queue[next]!;
    let dirents: Dirent[];
    try {
      dirents = readdirSync(folder.abs, { withFileTypes: true });
    } catch {
      continue;
    }
    dirents.sort((a, b) => collator.compare(a.name, b.name));
    for (const dirent of dirents) {
      if (scanned >= scanLimit || entries.length >= limit) {
        truncated = true;
        break search;
      }
      scanned++;
      if (!options.hidden && dirent.name.startsWith(".")) continue;
      const abs = join(folder.abs, dirent.name);
      const rel = folder.rel ? `${folder.rel}/${dirent.name}` : dirent.name;
      const kind = entryKind(root, abs, dirent);
      if (!kind) continue;
      if (dirent.name.toLowerCase().includes(needle)) {
        const entry = describe(agentId, rel, abs, kind);
        if (entry) entries.push(entry);
      }
      if (dirent.isDirectory() && !SEARCH_SKIPPED_FOLDERS.has(dirent.name)) {
        if (folder.level < depth) queue.push({ abs, rel, level: folder.level + 1 });
        else truncated = true;
      }
    }
  }
  entries.sort((a, b) => b.modifiedAt - a.modifiedAt || collator.compare(a.path, b.path));
  return { query, entries, ...(truncated ? { truncated: true } : {}) };
}

/**
 * Resolves a workspace-relative path and checks that its target is a regular file inside
 * `workspaceDir`, with symbolic links resolved.
 */
export function resolveWorkspaceFile(
  workspaceDir: string,
  rawPath: string,
): { fullPath: string; name: string; mimeType: string; sizeBytes: number } {
  const rel = cleanWorkspacePath(rawPath);
  if (!rel) throw invalid("Provide a relative path inside the workspace.");
  if (!existsSync(workspaceDir)) throw missing();
  const real = resolveInside(realpathSync(workspaceDir), rel);
  const stat = statSync(real);
  if (!stat.isFile()) throw invalid("Only regular files can be opened here.");
  const name = sanitizeFilename(basename(real));
  return { fullPath: real, name, mimeType: normalizeMimeType(null, name), sizeBytes: stat.size };
}

/** Deletes a regular file inside `workspaceDir`. It does not delete a symbolic link or follow one at the end of the path. */
export function removeWorkspaceFile(workspaceDir: string, rawPath: string): void {
  const rel = cleanWorkspacePath(rawPath);
  if (!rel) throw invalid("Provide a relative path inside the workspace.");
  if (!existsSync(workspaceDir)) throw missing();
  const root = realpathSync(workspaceDir);
  const candidate = join(root, rel);
  let lstat;
  try {
    lstat = lstatSync(candidate);
  } catch {
    throw missing();
  }
  if (lstat.isSymbolicLink() || !lstat.isFile()) throw invalid("Only regular files inside the workspace can be deleted.");
  deleteRealFile(resolveInside(root, rel));
}

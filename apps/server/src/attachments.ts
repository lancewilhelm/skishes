import {
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, extname, join, posix, resolve, sep } from "node:path";
import type { WorkspaceFile } from "@skishes/protocol";

/** Maximum size for one message attachment (25 MB). */
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

const EXT_TO_MIME: Record<string, string> = {
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".csv": "text/csv",
  ".json": "application/json",
  ".html": "text/html",
  ".htm": "text/html",
  ".svg": "image/svg+xml",
  ".xml": "application/xml",
  ".zip": "application/zip",
};

/** Safe MIME types that browsers can preview inline without executing active content. */
const INLINE_MIMES = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "text/plain",
  "text/markdown",
  "text/csv",
  "application/json",
]);

/** Cleans an uploaded filename for display, removing path separators and control characters. */
export function sanitizeFilename(raw: string): string {
  const leaf = basename(raw.replaceAll("\\", "/"));
  const cleaned = leaf.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (!cleaned || cleaned === "." || cleaned === "..") return "attachment";
  return cleaned.length > 180 ? cleaned.slice(0, 180) : cleaned;
}

/** Normalizes a MIME type or infers one from the filename extension when missing or generic. */
export function normalizeMimeType(raw: string | null | undefined, filename: string): string {
  const base = (raw ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (base && base !== "application/octet-stream") return base;
  const ext = extname(filename).toLowerCase();
  return EXT_TO_MIME[ext] ?? "application/octet-stream";
}

export function isInlineMime(mimeType: string): boolean {
  return INLINE_MIMES.has(mimeType.toLowerCase());
}

export function isModelImage(mimeType: string): boolean {
  return mimeType === "image/png" || mimeType === "image/jpeg" || mimeType === "image/webp" || mimeType === "image/gif";
}

/** Builds a safe Content-Disposition header value with both ASCII fallback and UTF-8 filename. */
export function contentDisposition(name: string, inline: boolean): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  const encoded = encodeURIComponent(name);
  return `${inline ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** Writes attachment bytes to `<attachmentsDir>/<threadId>/<id><ext>` and returns the relative storage path. */
export function writeAttachmentFile(
  attachmentsDir: string,
  threadId: string,
  attachmentId: string,
  name: string,
  bytes: Uint8Array,
): string {
  const rawExt = extname(name).toLowerCase();
  const safeExt = /^\.[a-z0-9]{1,10}$/.test(rawExt) ? rawExt : "";
  const relativePath = `${threadId}/${attachmentId}${safeExt}`;
  const fullPath = resolveAttachmentPath(attachmentsDir, relativePath);
  mkdirSync(join(attachmentsDir, threadId), { recursive: true, mode: 0o700 });
  writeFileSync(fullPath, bytes, { mode: 0o600 });
  return relativePath;
}

/** Resolves a stored relative attachment path and ensures it stays inside `attachmentsDir`. */
export function resolveAttachmentPath(attachmentsDir: string, storagePath: string): string {
  const root = resolve(attachmentsDir);
  const full = resolve(root, storagePath);
  if (full !== root && !full.startsWith(root + sep)) {
    throw new Error("Attachment path escapes the attachments directory.");
  }
  return full;
}

export function deleteThreadAttachmentFiles(attachmentsDir: string, threadId: string): void {
  const dir = resolveAttachmentPath(attachmentsDir, threadId);
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
}

/** Prepare the whole upload in the host-owned agent directory. Publish it with one
 * rename directly into the workspace, without opening any agent-controlled child path. */
export function deliverAttachments(
  attachmentsDir: string,
  items: ReadonlyArray<{ storagePath: string; name: string }>,
  workspace: string,
): string[] {
  if (!items.length) return [];
  const batch = `attachments-${crypto.randomUUID()}`;
  const stage = mkdtempSync(join(dirname(workspace), ".upload-"));
  try {
    const filenames = items.map((item, index) => {
      const name = item.name.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "file";
      const filename = `${index + 1}-${name}`;
      copyFileSync(resolveAttachmentPath(attachmentsDir, item.storagePath), join(stage, filename), constants.COPYFILE_EXCL);
      return filename;
    });
    try {
      renameSync(stage, join(workspace, batch));
      return filenames.map(name => join(batch, name));
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EXDEV")) throw error;
      return copyAcrossMount(stage, filenames, workspace);
    }
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

/** A separately mounted workspace cannot receive a directory by rename. Create each
 * file directly under its trusted root and write only through the new descriptor. */
function copyAcrossMount(stage: string, filenames: string[], workspace: string): string[] {
  const created: string[] = [];
  try {
    for (const filename of filenames) {
      const bytes = readFileSync(join(stage, filename));
      const name = `upload-${crypto.randomUUID()}-${filename}`;
      const fd = openSync(
        join(workspace, name),
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        0o600,
      );
      created.push(name);
      try {
        writeFileSync(fd, bytes);
      } finally {
        closeSync(fd);
      }
    }
    return created;
  } catch (error) {
    for (const name of created) rmSync(join(workspace, name), { force: true });
    throw error;
  }
}

/** Formats a byte count for display in prompts or logs. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const IGNORED_WORKSPACE_DIRS = new Set([".git", "node_modules", "__pycache__", ".venv", "venv"]);
const MAX_WORKSPACE_FILES = 500;

export function workspaceFileUrl(agentId: string, relPath: string): string {
  return `/api/agents/${encodeURIComponent(agentId)}/workspace?path=${encodeURIComponent(relPath)}`;
}

/**
 * Recursively lists regular files inside an agent's workspace, newest first.
 * Skips symlinks and noisy tool directories (such as `.git` or `node_modules`).
 */
export function listWorkspaceFiles(
  agentId: string,
  workspaceDir: string,
  maxFiles = MAX_WORKSPACE_FILES,
): { files: WorkspaceFile[]; truncated: boolean } {
  if (!existsSync(workspaceDir)) return { files: [], truncated: false };
  const files: WorkspaceFile[] = [];
  let truncated = false;

  const walk = (absDir: string, relPrefix: string): void => {
    let entries;
    try {
      entries = readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (files.length >= maxFiles) {
        truncated = true;
        return;
      }
      if (entry.isSymbolicLink()) continue;
      const rel = relPrefix ? posix.join(relPrefix, entry.name) : entry.name;
      const abs = join(absDir, entry.name);
      if (entry.isDirectory()) {
        if (IGNORED_WORKSPACE_DIRS.has(entry.name)) continue;
        walk(abs, rel);
      } else if (entry.isFile()) {
        try {
          const stat = statSync(abs);
          files.push({
            path: rel,
            name: entry.name,
            mimeType: normalizeMimeType(null, entry.name),
            sizeBytes: stat.size,
            modifiedAt: Math.round(stat.mtimeMs),
            url: workspaceFileUrl(agentId, rel),
          });
        } catch {
          // Skip files that disappeared mid-walk.
        }
      }
    }
  };

  walk(workspaceDir, "");
  files.sort((a, b) => b.modifiedAt - a.modifiedAt || a.path.localeCompare(b.path));
  return { files, truncated };
}

/**
 * Resolves a workspace-relative path and verifies that the target is a regular file
 * strictly inside `workspaceDir` (following symbolic links).
 */
export function resolveWorkspaceFile(
  workspaceDir: string,
  rawPath: string,
): { fullPath: string; name: string; mimeType: string; sizeBytes: number } {
  const cleaned = rawPath.trim();
  if (!cleaned || cleaned.startsWith("/") || cleaned.includes("\0")) {
    throw new Error("Provide a relative path inside the workspace.");
  }
  const rootReal = realpathSync(workspaceDir);
  const candidate = resolve(rootReal, cleaned);
  if (!existsSync(candidate)) {
    throw new Error("That file does not exist in the workspace.");
  }
  const targetReal = realpathSync(candidate);
  if (targetReal !== rootReal && !targetReal.startsWith(rootReal + sep)) {
    throw new Error("That path is outside the agent's workspace.");
  }
  const stat = statSync(targetReal);
  if (!stat.isFile()) {
    throw new Error("Only regular files can be opened here.");
  }
  const name = sanitizeFilename(basename(targetReal));
  return {
    fullPath: targetReal,
    name,
    mimeType: normalizeMimeType(null, name),
    sizeBytes: stat.size,
  };
}

/** Deletes a regular file strictly inside `workspaceDir` without following symlinks. */
export function removeWorkspaceFile(workspaceDir: string, rawPath: string): void {
  const cleaned = rawPath.trim();
  if (!cleaned || cleaned.startsWith("/") || cleaned.includes("\0")) {
    throw new Error("Provide a relative path inside the workspace.");
  }
  const rootReal = realpathSync(workspaceDir);
  const candidate = resolve(rootReal, cleaned);
  if (candidate !== rootReal && !candidate.startsWith(rootReal + sep)) {
    throw new Error("That path is outside the agent's workspace.");
  }
  if (!existsSync(candidate)) {
    throw new Error("That file does not exist in the workspace.");
  }
  const lstat = lstatSync(candidate);
  if (lstat.isSymbolicLink() || !lstat.isFile()) {
    throw new Error("Only regular files inside the workspace can be deleted.");
  }
  const targetReal = realpathSync(candidate);
  if (targetReal !== rootReal && !targetReal.startsWith(rootReal + sep)) {
    throw new Error("That path is outside the agent's workspace.");
  }
  rmSync(targetReal, { force: true });
}

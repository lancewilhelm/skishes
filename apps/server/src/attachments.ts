import {
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, extname, join, resolve, sep } from "node:path";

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
 * rename directly into the workspace, without opening any agent-controlled child path.
 * With `tag`, such as a temporary chat's ID, the copies' names start with it, so that
 * `deleteDeliveredAttachments` can find them later. */
export function deliverAttachments(
  attachmentsDir: string,
  items: ReadonlyArray<{ storagePath: string; name: string }>,
  workspace: string,
  tag?: string,
): string[] {
  if (!items.length) return [];
  const prefix = tag ? `${tag}-` : "";
  const batch = `attachments-${prefix}${crypto.randomUUID()}`;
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
      return copyAcrossMount(stage, filenames, workspace, prefix);
    }
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

/** A separately mounted workspace cannot receive a directory by rename. Create each
 * file directly under its trusted root and write only through the new descriptor. */
function copyAcrossMount(stage: string, filenames: string[], workspace: string, prefix: string): string[] {
  const created: string[] = [];
  try {
    for (const filename of filenames) {
      const bytes = readFileSync(join(stage, filename));
      const name = `upload-${prefix}${crypto.randomUUID()}-${filename}`;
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

/**
 * Removes the copies that `deliverAttachments` put in a workspace with `tag`, if they are still
 * there. A link in their place is removed, not followed.
 */
export function deleteDeliveredAttachments(workspace: string, tag: string): void {
  let names: string[];
  try {
    names = readdirSync(workspace);
  } catch {
    return;
  }
  for (const name of names) {
    if (name.startsWith(`attachments-${tag}-`) || name.startsWith(`upload-${tag}-`)) {
      rmSync(join(workspace, name), { recursive: true, force: true });
    }
  }
}

/** Formats a byte count for display in prompts or logs. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}


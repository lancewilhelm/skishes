import { chmodSync, lstatSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import type { ApprovalFile } from "@skishes/protocol";
import { readRealFile } from "../pinned-fs.ts";
import { McpClientError } from "./client.ts";

// An agent can write an MCP server in its workspace and ask the person to install it. Skishes
// copies the folder once, when it asks, and shows the person that copy. Approving installs the same
// bytes in the connection's own folder, which the agent cannot write, so the code that holds the
// person's keys stays the code that they read.

/** One file of a server that an agent wrote. */
export interface ServerFile {
  path: string;
  bytes: Uint8Array;
  executable: boolean;
}

export const MAX_SERVER_FILES = 64;
/** Small enough for the person to read on the card. Larger servers can install packages when they start. */
export const MAX_SERVER_BYTES = 256 * 1024;
/** Folders that hold installed packages or caches, which the server can make again in its own folder. */
const SKIPPED = new Set([".git", "node_modules", ".venv", "venv", "__pycache__", ".mypy_cache", ".pytest_cache", ".DS_Store"]);

/** Copies a server folder inside an agent's workspace into memory. */
export function readServerFolder(workspace: string, raw: unknown): { folder: string; files: ServerFile[] } {
  if (typeof raw !== "string" || !raw.trim() || raw.includes("\0")) throw new McpClientError("Give the folder in your workspace that holds the server.", 400);
  const root = realpathSync(workspace);
  let folder: string;
  try {
    folder = realpathSync(resolve(root, raw.trim()));
  } catch {
    throw new McpClientError(`The folder "${raw}" does not exist in your workspace.`, 400);
  }
  if (folder === root || !folder.startsWith(root + sep)) {
    throw new McpClientError("Put the server in its own folder inside your workspace.", 400);
  }
  if (!lstatSync(folder).isDirectory()) throw new McpClientError(`"${raw}" is not a folder.`, 400);
  const files: ServerFile[] = [];
  let total = 0;
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (SKIPPED.has(entry.name)) continue;
      const full = join(dir, entry.name);
      const path = relative(folder, full).split(sep).join("/");
      if (entry.isSymbolicLink()) throw new McpClientError(`Replace the link ${path} with the file itself.`, 400);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      if (files.length >= MAX_SERVER_FILES) throw new McpClientError(`A server can have up to ${MAX_SERVER_FILES} files.`, 400);
      const stat = lstatSync(full);
      total += stat.size;
      if (total > MAX_SERVER_BYTES) {
        throw new McpClientError(`A server can hold up to ${MAX_SERVER_BYTES / 1024} KB, so that the person can read it. ` +
          "Leave out installed packages and have the start command install them in the server's own folder.", 400);
      }
      const bytes = new Uint8Array(readRealFile(full, MAX_SERVER_BYTES));
      files.push({ path, bytes, executable: (stat.mode & 0o111) !== 0 });
    }
  };
  walk(folder);
  if (!files.length) throw new McpClientError(`The folder "${raw}" has no files.`, 400);
  return { folder: relative(root, folder).split(sep).join("/"), files };
}

/** Writes a server's files into its connection folder. */
export function writeServerFiles(folder: string, files: readonly ServerFile[]): void {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  for (const file of files) {
    const target = join(folder, ...file.path.split("/"));
    if (!target.startsWith(folder + sep)) throw new McpClientError("A server file's path leaves its folder.", 400);
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    writeFileSync(target, file.bytes, { mode: file.executable ? 0o700 : 0o600 });
    chmodSync(target, file.executable ? 0o700 : 0o600);
  }
}

/** The files as an approval card shows them. */
export function approvalFiles(files: readonly Pick<ServerFile, "path" | "bytes">[]): ApprovalFile[] {
  return files.map(({ path, bytes }) => {
    const text = decodeText(bytes);
    return { path, size: bytes.byteLength, ...(text === null ? {} : { text }) };
  });
}

function decodeText(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/**
 * Values shorter than this are left alone, because hiding every "1" or "on" in a result would
 * garble it, and such values are not keys.
 */
const MIN_HIDDEN_LENGTH = 6;
const HIDDEN = "[hidden]";

/** Hides a command server's secret variable values in text that it printed or returned. */
export function hideSecrets(text: string, values: readonly string[]): string {
  let result = text;
  for (const value of [...values].filter((item) => item.length >= MIN_HIDDEN_LENGTH).sort((a, b) => b.length - a.length)) {
    result = result.split(value).join(HIDDEN);
  }
  return result;
}

/** Hides secret values in every string of a tool result. */
export function hideSecretsIn<T>(data: T, values: readonly string[]): T {
  if (!values.some((value) => value.length >= MIN_HIDDEN_LENGTH)) return data;
  const visit = (value: unknown): unknown => {
    if (typeof value === "string") return hideSecrets(value, values);
    if (Array.isArray(value)) return value.map(visit);
    if (value && typeof value === "object" && !(value instanceof Uint8Array)) {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, visit(item)]));
    }
    return value;
  };
  return visit(data) as T;
}

import { lstatSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import type { Activity, BuiltInTools } from "@skishes/protocol";
import {
  BackgroundProcessError,
  DEFAULT_MAX_SPILL_BYTES,
  MAX_BACKGROUND_LIFETIME_MS,
  MAX_BACKGROUND_OUTPUT_BYTES,
  MAX_BACKGROUND_PROCESSES,
  type AgentShell,
  type BackgroundProcessInfo,
} from "../../agent-shell.ts";
import { readRealFile, writeRealFile } from "../../pinned-fs.ts";
import { PatternSearch, SearchTimeout, type SearchMatch } from "../../search-worker.ts";
import { cleanVaultPath, type VaultFiles } from "../../vault-files.ts";
import { WorkspacePathError } from "../../workspace-files.ts";
import { describeSkishesTool, firstLine, hostOf, namedTitle, titlesFor, truncate, type NamedTitles } from "../activities.ts";

// The tools of Skishes' agent loop. The names and arguments follow Hermes Agent's core tools,
// so that models see what they already know. Commands run in the agent's sandbox. File
// tools run in Skishes' process, inside the same folders.

const DEFAULT_TIMEOUT_S = 180;
const MAX_TIMEOUT_S = 1_800;
const READ_LINES = 500;
const MAX_READ_LINES = 2000;
const MAX_READ_CHARS = 100_000;
/** The host reads a file into memory at once, so a huge one, such as a disk image, must not reach it. */
const MAX_READ_FILE_BYTES = 20_000_000;
const MAX_SEARCH_FILE_BYTES = 2_000_000;
/** How many of the files that a search skipped for their size it names. */
const MAX_SKIPPED_NAMES = 5;
/** How long a search runs before other work on the host gets a turn. */
const SEARCH_SLICE_MS = 10;
/** How long a search may spend on matching a pattern that has repeats, in all files together. */
const SEARCH_BUDGET_MS = 20_000;
const SKIPPED_FOLDERS = new Set([".git", "node_modules", ".venv", "venv", "__pycache__"]);

export interface ToolContext {
  shell: AgentShell;
  /** Which of the loop's web, shell, and file tools the agent may call. */
  builtInTools: BuiltInTools;
  /** The real paths that file tools may use: the workspace first, then the home folder and granted folders. */
  roots: string[];
  /** Replaces SEARCH_BUDGET_MS in tests. */
  searchBudgetMs?: number;
  /** Real paths that file tools may read but not change, such as the person's skills. */
  readOnlyRoots?: string[];
  home: string;
  tempDir?: string;
  tempMount?: string;
  signal: AbortSignal;
  /** Where file tools work in place of the folders above. Set for a private Skish, whose files are in its vault. */
  files?: VaultFileAccess;
}

/** What the file tools need from the place that holds the files. Paths other than `input` come from `resolve` or `walk`. */
export interface FileAccess {
  /** Turns a path from the model into one that the other calls take, or refuses it. */
  resolve(input: string, mode?: "read" | "write"): string;
  stat(path: string, input: unknown): { folder: boolean; size: number };
  /** One line for each entry of a folder. */
  entries(path: string): string[];
  read(path: string, maxBytes: number): Buffer;
  write(path: string, data: string): void;
  /** The files under a folder. */
  walk(folder: string): Iterable<string>;
  /** A path as the model should see it. */
  show(path: string): string;
  /** What to do with a file that read_file cannot show, or nothing when there is no other way. */
  otherwise(advice: string): string;
}

/** A private Skish's files, which it can also delete and move without a shell. */
export interface VaultFileAccess extends FileAccess {
  remove(path: string, folder: boolean): number;
  move(from: string, to: string): void;
}

export interface ToolResult {
  /** What the model reads. */
  output: string;
  /** What a person sees when they open the step. */
  detail?: string;
  failed: boolean;
}

/** Function tools in the Responses API's format. */
export const TOOLS = [
  {
    type: "function",
    name: "terminal",
    description:
      "Run a shell command in your sandbox. Each command starts in a fresh shell in your workspace: `cd` and exported variables do not carry over, so chain commands with && or pass workdir. Processes stop when the command ends. Prefer read_file, search_files, patch, and write_file for text files.",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string" },
        timeout: { type: "integer", description: `Seconds before Skishes stops the command (default ${DEFAULT_TIMEOUT_S}, most ${MAX_TIMEOUT_S}).`, minimum: 1 },
        workdir: { type: "string", description: "Working directory for this command, inside the folders that you can use." },
      },
      required: ["command"],
    },
  },
  {
    type: "function",
    name: "background_process",
    description:
      `Run a command that keeps going after this call and after your turn ends, such as a watcher, a long build, or a server. It has the same access as terminal. At most ${MAX_BACKGROUND_PROCESSES} run at a time, and Skishes stops each one after ${MAX_BACKGROUND_LIFETIME_MS / 60_000} minutes or when Skishes restarts. Stop the ones that you no longer need. In the sandbox, a port that it opens may be out of reach of your other commands, so run a server and its checks in one command.`,
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["start", "output", "list", "stop"],
          description: `start runs command and returns an id. output returns the last ${MAX_BACKGROUND_OUTPUT_BYTES / 1024} KB that it printed and whether it still runs. list shows your processes. stop ends one.`,
        },
        command: { type: "string", description: "For start: the shell command." },
        workdir: { type: "string", description: "For start: the working directory, inside the folders that you can use." },
        id: { type: "string", description: "For output and stop: the id that start returned." },
      },
      required: ["action"],
    },
  },
  {
    type: "function",
    name: "read_file",
    description: "Read a text file with line numbers (LINE|CONTENT), or list a directory. Long reads stop early and give the next offset.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File or directory: absolute, relative to the workspace, or ~/ for your home folder." },
        offset: { type: "integer", description: "First line to read (1-based). A negative number reads the last N lines." },
        limit: { type: "integer", description: `Most lines to read (default ${READ_LINES}, most ${MAX_READ_LINES}).` },
      },
      required: ["path"],
    },
  },
  {
    type: "function",
    name: "write_file",
    description: "Write a whole file, replacing what was there. Creates missing folders. Use patch to change part of a file.",
    parameters: {
      type: "object",
      properties: { path: { type: "string" }, content: { type: "string" } },
      required: ["path", "content"],
    },
  },
  {
    type: "function",
    name: "patch",
    description: "Replace exact text in a file. old_string must appear exactly once unless replace_all is true; include nearby lines to make it unique.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string" },
        old_string: { type: "string" },
        new_string: { type: "string", description: "The new text. An empty string deletes old_string." },
        replace_all: { type: "boolean" },
      },
      required: ["path", "old_string", "new_string"],
    },
  },
  {
    type: "function",
    name: "search_files",
    description: "Search inside files with a regular expression, or find files by name with a glob such as *.py. Skips .git, node_modules, and virtual environments.",
    parameters: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "A regular expression for content, or a glob for file names." },
        target: { type: "string", enum: ["content", "files"], description: "content (the default) or files." },
        path: { type: "string", description: "Folder to search (default: the workspace)." },
        file_glob: { type: "string", description: "For content: only search files that match this glob, such as *.md." },
        limit: { type: "integer", description: "Most results (default 50, most 200)." },
      },
      required: ["pattern"],
    },
  },
] as const;

/** The tools that a private Skish has as well, in place of the shell's `rm` and `mv`. */
export const VAULT_TOOLS = [
  {
    type: "function",
    name: "delete_file",
    description: "Delete a file for good, or a folder with everything in it. There is no trash.",
    parameters: {
      type: "object",
      properties: { path: { type: "string" }, recursive: { type: "boolean", description: "Needed to delete a folder." } },
      required: ["path"],
    },
  },
  {
    type: "function",
    name: "move_file",
    description: "Move or rename a file or folder. Creates missing folders, and does not replace a file or folder that exists.",
    parameters: {
      type: "object",
      properties: { path: { type: "string" }, new_path: { type: "string", description: "The full new path, with the name." } },
      required: ["path", "new_path"],
    },
  },
] as const;

class ToolError extends Error {}

/** Step titles for the loop's own tools that name one argument. */
const CALL_TITLES: Record<string, NamedTitles> = {
  web_search: ["search", "query", "Searching the web for %", "Searching the web", "Searched the web: %", "Searched the web"],
  terminal: ["command", "command", "Running %", "Running a command", "Ran %", "Ran a command"],
  background_process: ["command", "command", "Starting % in the background", "Using a background process", "Started % in the background", "Used a background process"],
  read_file: ["file", "path", "Reading %", "Reading a file", "Read %", "Read a file"],
  write_file: ["file", "path", "Writing %", "Writing a file", "Wrote %", "Wrote a file"],
  patch: ["file", "path", "Editing %", "Editing a file", "Edited %", "Edited a file"],
  delete_file: ["file", "path", "Deleting %", "Deleting a file", "Deleted %", "Deleted a file"],
  move_file: ["file", "path", "Moving %", "Moving a file", "Moved %", "Moved a file"],
  search_files: ["search", "pattern", "Searching files for %", "Searching files", "Searched files: %", "Searched files"],
};

/** The kind and title of a step while it runs or after it finishes. */
export function describeCall(
  name: string,
  args: Record<string, unknown>,
  phase: "running" | "done" = "done",
): Pick<Activity, "kind" | "title"> {
  const running = phase === "running";
  const text = (key: string) => (typeof args[key] === "string" ? (args[key] as string).trim() : "");
  const titles = titlesFor(CALL_TITLES, name);
  if (titles) {
    const value = text(titles[1]);
    return namedTitle(titles, titles[1] === "path" ? basename(value) : firstLine(value), running);
  }
  if (name === "web_fetch") {
    const firstUrl = Array.isArray(args.urls)
      ? args.urls.find((url): url is string => typeof url === "string" && URL.parse(url.trim()) !== null)?.trim()
      : undefined;
    const host = firstUrl ? hostOf(firstUrl) : "";
    return namedTitle(["search", "urls", "Reading %", "Reading a web page", "Read %", "Read a web page"], host, running);
  }
  return describeSkishesTool(name, args, phase) ?? { kind: "tool", title: running ? `Using ${name}` : `Used ${name}` };
}

/** Parses a call's arguments. Returns an error message instead when they are not a JSON object. */
export function parseArguments(raw: unknown): Record<string, unknown> | string {
  try {
    const args = JSON.parse(String(raw ?? "{}"));
    return args && typeof args === "object" && !Array.isArray(args) ? args : "The arguments must be a JSON object.";
  } catch {
    return "The arguments were not valid JSON.";
  }
}

export async function runTool(name: string, args: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
  try {
    switch (name) {
      case "terminal":
        return await terminal(args, context);
      case "background_process":
        return await backgroundProcess(args, context);
      case "read_file":
        return { output: readFile(args, context), failed: false };
      case "write_file":
        return { output: writeFile(args, context), failed: false };
      case "patch":
        return { output: patch(args, context), failed: false };
      case "search_files":
        return { output: await searchFiles(args, context), failed: false };
      case "delete_file":
        return context.files ? { output: deleteFile(args, context.files), failed: false } : noTool(name);
      case "move_file":
        return context.files ? { output: moveFile(args, context.files), failed: false } : noTool(name);
      default:
        return noTool(name);
    }
  } catch (error) {
    const message = error instanceof ToolError || error instanceof WorkspacePathError || error instanceof BackgroundProcessError ? error.message : `${name} failed: ${error instanceof Error ? error.message : String(error)}`;
    return { output: `Error: ${message}`, detail: message, failed: true };
  }
}

function noTool(name: string): ToolResult {
  return { output: `Error: there is no tool named ${name}.`, failed: true };
}

async function terminal(args: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
  const command = requireString(args, "command");
  const seconds = Math.min(MAX_TIMEOUT_S, Math.max(1, optionalNumber(args, "timeout") ?? DEFAULT_TIMEOUT_S));
  const workdir = typeof args.workdir === "string" && args.workdir ? resolvePath(context, args.workdir, "read") : undefined;
  const result = await context.shell.run(command, { ...(workdir ? { cwd: workdir } : {}), timeoutMs: seconds * 1000, signal: context.signal });
  const status = result.timedOut
    ? `Skishes stopped the command after ${seconds} seconds.`
    : result.exitCode === null
      ? "The command did not run to the end."
      : `Exit code ${result.exitCode}`;
  const output = result.output.trimEnd();
  return {
    output: `${output || "(no output)"}\n\n${status}${blockedNote(output, context)}`,
    detail: [`$ ${command}`, truncate(output), result.exitCode === 0 ? "" : status].filter(Boolean).join("\n\n"),
    failed: result.exitCode !== 0,
  };
}

/** A blocked place looks like any other refused file, so this says what it may be. */
function blockedNote(output: string, context: ToolContext): string {
  return context.shell.limited && /operation not permitted|permission denied|read-only file system/i.test(output)
    ? "\n\nSkishes may have blocked this. If it is a private place that the request needs, ask with request_host_access when you have that tool. Do not look for another way in."
    : "";
}

async function backgroundProcess(args: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
  const { shell } = context;
  switch (args.action) {
    case "start": {
      const command = requireString(args, "command");
      if (!command.trim()) throw new ToolError("command is empty.");
      const workdir = typeof args.workdir === "string" && args.workdir ? resolvePath(context, args.workdir, "read") : undefined;
      const { initialOutput, ...info } = await shell.startBackground(command, { ...(workdir ? { cwd: workdir } : {}), signal: context.signal });
      const output = initialOutput.trimEnd();
      return {
        output: `${output || "(no output yet)"}\n\n${describeProcess(info)}${blockedNote(output, context)}`,
        detail: [`$ ${command}`, truncate(output), describeProcess(info)].filter(Boolean).join("\n\n"),
        failed: info.status === "exited" && info.exitCode !== 0,
      };
    }
    case "output":
    case "stop": {
      const id = requireString(args, "id");
      const info = args.action === "stop" ? await shell.stopBackground(id) : shell.backgroundOutput(id);
      const output = info.output.trimEnd();
      return {
        output: `${output || "(no output)"}\n\n${describeProcess(info)}${blockedNote(output, context)}`,
        detail: [`$ ${info.command}`, truncate(output), describeProcess(info)].filter(Boolean).join("\n\n"),
        failed: false,
      };
    }
    case "list": {
      const lines = shell.listBackground().map((info) => `${describeProcess(info)} Command: ${truncate(firstLine(info.command))}`);
      return { output: lines.join("\n") || "You have no background processes.", failed: false };
    }
    default:
      throw new ToolError("action must be start, output, list, or stop.");
  }
}

function describeProcess(info: BackgroundProcessInfo): string {
  const seconds = Math.round(((info.endedAt ?? Date.now()) - info.startedAt) / 1000);
  if (info.status === "running") return `${info.id}: running for ${seconds} s.`;
  return `${info.id}: exited after ${seconds} s${info.stopped ? `. ${info.stopped}` : ` with exit code ${info.exitCode}.`}`;
}

function readFile(args: Record<string, unknown>, context: ToolContext): string {
  const files = filesOf(context);
  const path = files.resolve(requireString(args, "path"), "read");
  const stat = files.stat(path, args.path);
  if (stat.folder) return files.entries(path).join("\n") || "(empty directory)";
  checkReadable(files, stat.size, args.path);
  const bytes = files.read(path, MAX_READ_FILE_BYTES);
  if (bytes.includes(0)) return `${args.path} is a binary file of ${bytes.length} bytes.${files.otherwise("Use the terminal to inspect it.")}`;
  const lines = bytes.toString("utf8").split("\n");
  if (lines.at(-1) === "") lines.pop();
  const requested = optionalNumber(args, "offset") ?? 1;
  const start = requested < 0 ? Math.max(0, lines.length + requested) : Math.max(0, requested - 1);
  const limit = Math.min(MAX_READ_LINES, Math.max(1, optionalNumber(args, "limit") ?? READ_LINES));
  const out: string[] = [];
  let chars = 0;
  let end = start;
  for (; end < lines.length && end < start + limit; end++) {
    const line = `${end + 1}|${lines[end]}`;
    if (chars + line.length > MAX_READ_CHARS && out.length > 0) break;
    out.push(line);
    chars += line.length + 1;
  }
  if (lines.length === 0) return "(empty file)";
  if (end < lines.length) out.push(`(${lines.length} lines in all. Continue with offset ${end + 1}.)`);
  return out.join("\n");
}

function writeFile(args: Record<string, unknown>, context: ToolContext): string {
  const files = filesOf(context);
  const path = files.resolve(requireString(args, "path"));
  const content = requireString(args, "content");
  files.write(path, content);
  return `Wrote ${Buffer.byteLength(content)} bytes to ${files.show(path)}.`;
}

function patch(args: Record<string, unknown>, context: ToolContext): string {
  const files = filesOf(context);
  const path = files.resolve(requireString(args, "path"));
  const oldText = requireString(args, "old_string");
  const newText = requireString(args, "new_string");
  if (!oldText) throw new ToolError("old_string is empty. Use write_file to create a file.");
  if (oldText === newText) throw new ToolError("old_string and new_string are the same.");
  const stat = files.stat(path, args.path);
  if (stat.folder) throw new ToolError(`${String(args.path)} is a folder.`);
  checkReadable(files, stat.size, args.path);
  const text = files.read(path, MAX_READ_FILE_BYTES).toString("utf8");
  const count = text.split(oldText).length - 1;
  if (count === 0) throw new ToolError(`old_string is not in ${files.show(path)}. Read the file and copy the text exactly.`);
  if (count > 1 && args.replace_all !== true) {
    throw new ToolError(`old_string appears ${count} times in ${files.show(path)}. Add nearby lines to make it unique, or set replace_all.`);
  }
  files.write(path, text.replaceAll(oldText, () => newText));
  return `Replaced ${count === 1 ? "1 occurrence" : `${count} occurrences`} in ${files.show(path)}.`;
}

function deleteFile(args: Record<string, unknown>, files: VaultFileAccess): string {
  const path = files.resolve(requireString(args, "path"));
  const count = files.remove(path, args.recursive === true);
  return count === 1 ? `Deleted ${files.show(path)}.` : `Deleted ${files.show(path)} with ${count} files.`;
}

function moveFile(args: Record<string, unknown>, files: VaultFileAccess): string {
  const from = files.resolve(requireString(args, "path"));
  const to = files.resolve(requireString(args, "new_path"));
  files.move(from, to);
  return `Moved ${files.show(from)} to ${files.show(to)}.`;
}

async function searchFiles(args: Record<string, unknown>, context: ToolContext): Promise<string> {
  const pattern = requireString(args, "pattern");
  const files = filesOf(context);
  const base = files.resolve(typeof args.path === "string" && args.path ? args.path : ".", "read");
  const oneFile = !files.stat(base, args.path ?? ".").folder;
  const limit = Math.min(200, Math.max(1, optionalNumber(args, "limit") ?? 50));
  const pause = pauses(context.signal);

  if (args.target === "files") {
    const results: string[] = [];
    const glob = anywhere(pattern);
    for (const file of files.walk(base)) {
      await pause();
      if (glob.match(relative(base, file))) results.push(files.show(file));
      if (results.length >= limit) break;
    }
    return results.length ? results.join("\n") : "No files matched.";
  }

  let search: PatternSearch;
  try {
    search = new PatternSearch(pattern, context.searchBudgetMs ?? SEARCH_BUDGET_MS, context.signal);
  } catch (error) {
    throw new ToolError(`The pattern is not a valid regular expression: ${error instanceof Error ? error.message : String(error)}`);
  }
  try {
    return await searchContent(args, context, files, search, base, oneFile, limit, pause);
  } finally {
    search.close();
  }
}

async function searchContent(
  args: Record<string, unknown>,
  context: ToolContext,
  files: FileAccess,
  search: PatternSearch,
  base: string,
  oneFile: boolean,
  limit: number,
  pause: () => Promise<void> | void,
): Promise<string> {
  const results: string[] = [];
  const skipped: string[] = [];
  let skippedCount = 0;
  const only = typeof args.file_glob === "string" && args.file_glob ? anywhere(args.file_glob) : null;
  const maxFileBytes = oneFile ? DEFAULT_MAX_SPILL_BYTES : MAX_SEARCH_FILE_BYTES;
  for (const file of oneFile ? [base] : files.walk(base)) {
    await pause();
    if (only && !only.match(oneFile ? basename(file) : relative(base, file))) continue;
    const { size } = files.stat(file, file);
    if (size > maxFileBytes) {
      if (oneFile) {
        throw new ToolError(`${files.show(file)} is too large to search (${size.toLocaleString("en-US")} bytes). Use read_file with offset and limit instead.`);
      }
      skippedCount++;
      if (skipped.length < MAX_SKIPPED_NAMES) skipped.push(files.show(file));
      continue;
    }
    const bytes = files.read(file, maxFileBytes);
    if (bytes.includes(0)) continue;
    let matches: SearchMatch[];
    try {
      matches = await search.lines(bytes.toString("utf8"), limit - results.length);
    } catch (error) {
      if (context.signal.aborted) throw new ToolError("The search stopped.");
      if (!(error instanceof SearchTimeout)) throw error;
      const found = results.length ? ` It found these before that:\n${results.join("\n")}` : "";
      throw new ToolError(`The search took too long and stopped at ${files.show(file)}. Use a pattern with fewer repeats, or search fewer files.${found}`);
    }
    for (const [index, line] of matches) results.push(`${files.show(file)}:${index + 1}:${line}`);
    if (results.length >= limit) break;
  }
  const note = skippedCount ? skippedNote(skipped, skippedCount) : "";
  if (!results.length) return note ? `No matches. ${note}` : "No matches.";
  return [...results, ...(note ? [note] : [])].join("\n");
}

function skippedNote(names: string[], count: number): string {
  const more = count > names.length ? `, and ${count - names.length} more` : "";
  return `Skipped ${count === 1 ? "1 file" : `${count} files`} larger than ${MAX_SEARCH_FILE_BYTES / 1_000_000} MB: ${names.join(", ")}${more}`;
}

/** Matches a glob without a slash in any folder. */
function anywhere(glob: string): Bun.Glob {
  return new Bun.Glob(glob.includes("/") ? glob : `**/${glob}`);
}

/** Lets the host answer other requests every few milliseconds of a long search, and ends the search when the turn stops. */
function pauses(signal: AbortSignal): () => Promise<void> | void {
  let resumed = performance.now();
  return () => {
    if (performance.now() - resumed < SEARCH_SLICE_MS) return;
    return new Promise((resolve) => setImmediate(resolve)).then(() => {
      if (signal.aborted) throw new ToolError("The search stopped.");
      resumed = performance.now();
    });
  };
}

function filesOf(context: ToolContext): FileAccess {
  return context.files ?? {
    resolve: (input, mode) => resolvePath(context, input, mode),
    stat(path, input) {
      const stat = statOrThrow(path, input);
      return { folder: stat.isDirectory(), size: stat.size };
    },
    entries: (path) =>
      readdirSync(path, { withFileTypes: true })
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((entry) => {
          if (entry.isDirectory()) return `${entry.name}/`;
          return entry.isFile() ? `${entry.name} (${statSync(join(path, entry.name)).size} bytes)` : entry.name;
        }),
    read: readRealFile,
    write: writeRealFile,
    walk,
    show: (path) => show(context, path),
    otherwise: (advice) => ` ${advice}`,
  };
}

/**
 * A private Skish's files for the file tools. Paths are relative to its workspace, which is only a name
 * here. `workspace` is the folder that it had on disk, whose paths it may remember from before it was private.
 */
export function vaultFileAccess(files: VaultFiles, workspace: string): VaultFileAccess {
  const under = (folder: string) => files.list().filter((file) => !folder || file.path.startsWith(`${folder}/`));
  return {
    resolve(input) {
      let path = input === workspace || input.startsWith(workspace + sep) ? input.slice(workspace.length + 1) : input;
      if (path === "/" || path === "~") path = "";
      if (path.startsWith("~/")) path = path.slice(2);
      if (path.startsWith("/")) throw new ToolError(`${input} is outside your files. Use a path relative to your workspace, such as journal/today.md.`);
      return cleanVaultPath(path);
    },
    stat(path, input) {
      const file = files.list().find((item) => item.path === path);
      if (file) return { folder: false, size: file.sizeBytes };
      if (path && under(path).length === 0) throw new ToolError(`${String(input)} does not exist.`);
      return { folder: true, size: 0 };
    },
    entries: (path) =>
      files.listFolder(path, { hidden: true, limit: Infinity }).entries
        .map((entry) => (entry.kind === "folder" ? `${entry.name}/` : `${entry.name} (${entry.sizeBytes} bytes)`)),
    read(path) {
      const bytes = files.read(path);
      if (!bytes) throw new ToolError(`${path} does not exist.`);
      return bytes;
    },
    write: (path, data) => files.write(path, data),
    remove: (path, folder) => files.remove(path, { folder }),
    move: (from, to) => files.move(from, to),
    walk: (folder) => under(folder).map((file) => file.path),
    show: (path) => path || ".",
    otherwise: () => "",
  };
}

/** Files under a folder, without following links out of the folders that the agent can use. */
function* walk(folder: string): Generator<string> {
  let entries;
  try {
    entries = readdirSync(folder, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_FOLDERS.has(entry.name)) yield* walk(path);
    } else if (entry.isFile()) {
      yield path;
    }
  }
}

/**
 * Turns a path from the model into a real path inside the folders that the agent can use.
 * Symbolic links are resolved first, so a link cannot lead outside them.
 */
export function resolvePath(context: ToolContext, input: string, mode: "read" | "write" = "write"): string {
  let expanded = input === "~" ? context.home : input.startsWith("~/") ? join(context.home, input.slice(2)) : input;
  const alreadyTempDir =
    context.tempDir !== undefined && (input === context.tempDir || input.startsWith(context.tempDir + sep));
  if (
    !alreadyTempDir &&
    !inGrantedFolder(context, expanded) &&
    context.tempMount &&
    context.tempDir &&
    (input === context.tempMount || input.startsWith(context.tempMount + "/"))
  ) {
    expanded = context.tempDir + input.slice(context.tempMount.length);
  }
  let existing = resolve(context.roots[0]!, expanded);
  const missing: string[] = [];
  for (;;) {
    try {
      lstatSync(existing);
      break;
    } catch {
      const parent = dirname(existing);
      if (parent === existing) break;
      missing.unshift(basename(existing));
      existing = parent;
    }
  }
  let real: string;
  try {
    real = join(realpathSync(existing), ...missing);
  } catch {
    throw new ToolError(`${input} is a link to a file that does not exist.`);
  }
  const inside = (roots: readonly string[]) => roots.some((root) => real === root || real.startsWith(root + sep));
  if (!inside(context.roots)) {
    if (mode === "read" && inside(context.readOnlyRoots ?? [])) return real;
    if (inside(context.readOnlyRoots ?? [])) {
      throw new ToolError(`${input} is in a folder that you may read but not change. Change skills with skill_manage.`);
    }
    throw new ToolError(`${input} is outside the folders that you can use: ${context.roots.join(", ")}.`);
  }
  return real;
}

/**
 * Whether an absolute path is inside the workspace, the home folder, or a granted folder.
 * Bubblewrap mounts these at their host paths after it mounts the turn's temporary folder as
 * /tmp, so a granted folder such as /tmp/vault covers that part of /tmp. File tools then use
 * the host path, as the agent's commands do, rather than a path in the temporary folder.
 */
function inGrantedFolder(context: ToolContext, path: string): boolean {
  if (!path.startsWith("/")) return false;
  const normalized = resolve(path);
  return [...context.roots, ...(context.readOnlyRoots ?? [])].some(
    (root) => root !== context.tempDir && (normalized === root || normalized.startsWith(root + sep)),
  );
}

/** A path as the model should see it: relative to the workspace when it is inside. */
function show(context: ToolContext, path: string): string {
  const workspace = context.roots[0]!;
  if (path.startsWith(workspace + sep)) return relative(workspace, path);
  if (context.tempMount && context.tempDir && (path === context.tempDir || path.startsWith(context.tempDir + sep))) {
    return context.tempMount + path.slice(context.tempDir.length);
  }
  return path;
}

function statOrThrow(path: string, input: unknown) {
  try {
    return statSync(path);
  } catch {
    throw new ToolError(`${String(input)} does not exist.`);
  }
}

function checkReadable(files: FileAccess, size: number, input: unknown): void {
  if (size > MAX_READ_FILE_BYTES) {
    throw new ToolError(`${String(input)} is too large (${size.toLocaleString("en-US")} bytes).${files.otherwise("Use the terminal instead, such as with head, tail, or sed.")}`);
  }
}

function requireString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== "string") throw new ToolError(`${key} must be a string.`);
  return value;
}

function optionalNumber(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key];
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : undefined;
}

import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { format } from "node:util";
import { HOST_LOG_LIMIT, type HostLogEntry, type HostLogLevel, type HostLogQuery } from "@skishes/protocol";

/** The file size at which Skishes starts a new log file and keeps one older file. */
const ROTATE_BYTES = 1_000_000;
const MAX_MESSAGE = 4_000;
const MAX_CONTEXT_VALUE = 500;

/** What the log says in place of a private Skish's error, which can quote its conversation. */
const PRIVATE_MESSAGE = "A private Skish had a problem. The log leaves out the details, and an error in an answer shows in its chat.";
/** The context that says nothing about which private Skish it was, or what it talked about. */
const PRIVATE_CONTEXT = new Set(["trigger", "harness", "duration"]);

/**
 * Keeps the host log in `logs/host.jsonl` under SKISHES_HOME, one JSON entry per line. The log
 * stays on the host: only the owner reads it, through Settings → Logs.
 */
export class HostLog {
  private readonly file: string;
  private readonly previous: string;
  /** Whether the current call acts for a private Skish. The host sets it once its store is open. */
  hidesDetails: () => boolean = () => false;

  constructor(home: string, private readonly rotateBytes = ROTATE_BYTES) {
    const dir = join(home, "logs");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.file = join(dir, "host.jsonl");
    this.previous = join(dir, "host.1.jsonl");
  }

  record(level: HostLogLevel, source: string, message: string, context?: Record<string, string | null | undefined>): void {
    const hidden = this.hidesDetails();
    const kept = context
      ? Object.fromEntries(
          Object.entries(context)
            .filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1] !== "" && (!hidden || PRIVATE_CONTEXT.has(entry[0])))
            .map(([key, value]) => [key, value.slice(0, MAX_CONTEXT_VALUE)]),
        )
      : {};
    const entry: HostLogEntry = {
      time: Date.now(),
      level,
      source,
      message: hidden ? PRIVATE_MESSAGE : message.slice(0, MAX_MESSAGE),
      ...(Object.keys(kept).length ? { context: kept } : {}),
    };
    try {
      if (existsSync(this.file) && statSync(this.file).size >= this.rotateBytes) renameSync(this.file, this.previous);
      appendFileSync(this.file, JSON.stringify(entry) + "\n", { mode: 0o600 });
    } catch {
      // A log that cannot be written must not stop the host.
    }
  }

  /** Deletes the entries about one person's agent, and those that name one of `threads`. */
  forgetAgent(personId: string, agentId: string, threads: readonly string[] = []): void {
    const about = (line: string) => {
      const context = parse(line)?.context;
      return (context?.person === personId && context.agent?.endsWith(`(${agentId})`)) || threads.some((id) => line.includes(id));
    };
    for (const file of [this.file, this.previous]) {
      const lines = readLines(file);
      const kept = lines.filter((line) => !about(line));
      if (kept.length === lines.length) continue;
      try {
        writeFileSync(`${file}.next`, kept.map((line) => `${line}\n`).join(""), { mode: 0o600 });
        renameSync(`${file}.next`, file);
      } catch {
        // The next start tries again.
      }
    }
  }

  /** The newest entries first. */
  list(query: HostLogQuery = {}): HostLogEntry[] {
    const limit = Math.max(1, Math.min(query.limit ?? HOST_LOG_LIMIT, HOST_LOG_LIMIT));
    const entries: HostLogEntry[] = [];
    for (const file of [this.file, this.previous]) {
      const lines = readLines(file);
      for (let index = lines.length - 1; index >= 0 && entries.length < limit; index--) {
        const entry = parse(lines[index]!);
        if (entry && (query.filter !== "problems" || entry.level !== "info")) entries.push(entry);
      }
      if (entries.length >= limit) break;
    }
    return entries;
  }
}

/**
 * Copies the host's console output into the log, so that problems that code reports with
 * console.error or console.warn show up under Settings → Logs too. Returns a function that
 * restores the console.
 */
export function captureConsole(log: HostLog): () => void {
  const original = { log: console.log, warn: console.warn, error: console.error };
  const wrap = (method: "log" | "warn" | "error", level: HostLogLevel) => (...args: unknown[]) => {
    // A service keeps the console output in a file too.
    original[method](...(log.hidesDetails() ? [PRIVATE_MESSAGE] : args));
    log.record(level, "host", format(...args));
  };
  console.log = wrap("log", "info");
  console.warn = wrap("warn", "warn");
  console.error = wrap("error", "error");
  return () => Object.assign(console, original);
}

function readLines(file: string): string[] {
  try {
    return readFileSync(file, "utf8").split("\n").filter(Boolean);
  } catch {
    return [];
  }
}

function parse(line: string): HostLogEntry | null {
  try {
    const value: unknown = JSON.parse(line);
    if (!value || typeof value !== "object") return null;
    const entry = value as Partial<HostLogEntry>;
    if (typeof entry.time !== "number" || typeof entry.message !== "string" || typeof entry.source !== "string") return null;
    if (entry.level !== "info" && entry.level !== "warn" && entry.level !== "error") return null;
    return entry as HostLogEntry;
  } catch {
    return null;
  }
}

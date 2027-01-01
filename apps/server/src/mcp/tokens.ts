import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { LEGACY } from "../legacy.ts";
import { join } from "node:path";
import { DEFAULT_PERSON_ID } from "../store.ts";

/** How the currently active turn was started. In a "check-in", the agent comes back to a chat on its own. */
export type RunTrigger = "chat" | "schedule" | "agent" | "check-in";

/** Prefix for thread IDs used by background script runs (no conversation thread open). */
const SCRIPT_THREAD_PREFIX = "script:";

export function isScriptRun(context: Pick<RunContext, "threadId">): boolean {
  return context.threadId.startsWith(SCRIPT_THREAD_PREFIX);
}

/** Metadata that the host supplies for one active agent turn. */
export interface RunContext {
  personId: string;
  agentId: string;
  threadId: string;
  messageId: string;
  trigger: RunTrigger;
  taskId: string | null;
  signal?: AbortSignal;
  /** Display name of the running agent (used on surfaced approval cards). */
  agentName?: string;
  /** When delegated by another agent, the top-level conversation where approval cards surface. */
  surfaceThreadId?: string;
  surfaceMessageId?: string;
  surfaceAgentId?: string;
  /** Ordered agent IDs in the active delegation chain (prevents cycles and bounds depth). */
  delegationChain?: readonly string[];
  /**
   * The scheduled task whose run started this turn through messages between agents. A turn with
   * the "schedule" trigger uses `taskId` instead. Approvals in a scheduled run expire.
   */
  scheduledTaskId?: string | null;
  /** Whether this turn already started a group chat, which it may do once. */
  startedGroup?: boolean;
  /**
   * The kinds of outside content that this turn itself has read, such as "email" or "web". The
   * thread keeps a lasting record of each read in the store (`Store.recordOutsideRead`), which
   * decides whether an add or a replace becomes a proposal. This set decides it for a remove, which
   * has no new text to compare. Skishes adds to it as tools return.
   */
  outsideContent?: Set<OutsideContent>;
}

/**
 * Content that someone other than the person can send or write: an email, a calendar invitation,
 * a web page, or an MCP server's answer. Files that the person attaches and other agents' replies
 * do not count, because the person or their own agents chose them.
 */
export type OutsideContent = "email" | "calendar" | "web" | "mcp";

/** Records that the turn read outside content. */
export function markOutsideContent(run: RunContext, kind: OutsideContent): void {
  (run.outsideContent ??= new Set()).add(kind);
}

/**
 * Keeps the in-memory run tokens of scheduled scripts. A script receives `SKISHES_RUN_TOKEN` and
 * calls the agent's enabled Skishes tools with `skishes tool`. The token works only while the script
 * runs, and it never carries credentials or OAuth tokens.
 */
export class RunTokenStore {
  private readonly tokens = new Map<string, RunContext>();

  /** Starts a script run, and returns its token and a function that revokes it when the run ends. */
  beginScriptRun(input: { personId?: string; agentId: string; taskId: string }): { token: string; end: () => void } {
    const scriptId = `${SCRIPT_THREAD_PREFIX}${crypto.randomUUID()}`;
    const token = generateToken();
    this.tokens.set(token, {
      personId: input.personId ?? DEFAULT_PERSON_ID,
      agentId: input.agentId,
      threadId: scriptId,
      messageId: scriptId,
      trigger: "schedule",
      taskId: input.taskId,
    });
    return { token, end: () => this.tokens.delete(token) };
  }

  /** The run that a token belongs to, or null when the token is unknown or its run has ended. */
  verifyActiveRun(token: string): RunContext | null {
    return this.tokens.get(token) ?? null;
  }

  /** Invalidates every token (called during host shutdown). */
  revokeAll(): void {
    this.tokens.clear();
  }
}

function generateToken(): string {
  return `skishes_run_${Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex")}`;
}

/**
 * Ensures `<skishesHome>/bin/skishes` exists as an executable shim so workspace scripts can run
 * `skishes tool <name> '<json>'` identically in both development (`bun run`) and compiled
 * production binaries (`dist/skishes`). Returns the directory path to prepend to `PATH`.
 */
export function ensureSkishesBinShim(skishesHome: string): string {
  const binDir = join(skishesHome, "bin");
  mkdirSync(binDir, { recursive: true, mode: 0o700 });
  const isCompiled = typeof Bun !== "undefined" && Bun.main.startsWith("/$bunfs/");
  const execLine = isCompiled
    ? `exec ${shellQuote(process.execPath)} "$@"`
    : `exec ${shellQuote(process.execPath)} run ${shellQuote(join(import.meta.dir, "..", "main.ts"))} "$@"`;
  // Scripts written before the rename call the command by its old name, staf.
  for (const name of ["skishes", LEGACY.command]) {
    const shimPath = join(binDir, name);
    writeFileSync(shimPath, `#!/bin/sh\n${execLine}\n`, { mode: 0o700 });
    try {
      chmodSync(shimPath, 0o700);
    } catch {
      // Best-effort on filesystems that ignore chmod.
    }
  }
  return binDir;
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

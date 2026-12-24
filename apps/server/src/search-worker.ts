import { join } from "node:path";

// A model writes the pattern of a file search, and some patterns take minutes on one long line.
// JavaScript cannot stop a regular expression once it runs, and ending a worker thread does not
// stop it either. So such a pattern runs in a process of its own, which Skishes can end.

/** One file's text to search, and the most matches to return. */
interface SearchRequest {
  pattern: string;
  text: string;
  limit: number;
}

/** A matching line: its number from 0, and the start of its text. */
export type SearchMatch = [index: number, line: string];

/** The first lines of a text that match, each cut to 300 characters. */
function matchingLines(regex: RegExp, text: string, limit: number): SearchMatch[] {
  const matches: SearchMatch[] = [];
  const lines = text.split("\n");
  for (let index = 0; index < lines.length && matches.length < limit; index++) {
    if (regex.test(lines[index]!)) matches.push([index, lines[index]!.slice(0, 300)]);
  }
  return matches;
}

/**
 * Whether a pattern takes time in proportion to the text, whatever the text is. Without repeats,
 * groups, and references back, each position takes a fixed number of steps.
 */
function isLinear(pattern: string): boolean {
  return !/[*+?{(]|\\[\dk]/.test(pattern);
}

export class SearchTimeout extends Error {}

/** Searches the text of one file after another for a pattern. Call `close` at the end. */
export class PatternSearch {
  private readonly regex: RegExp;
  private readonly linear: boolean;
  private child: Bun.Subprocess | null = null;
  private answer: { resolve: (matches: SearchMatch[]) => void; reject: (error: Error) => void } | null = null;
  private remainingMs: number;

  /** Throws a SyntaxError for a pattern that is not valid. `budgetMs` covers all files together. */
  constructor(
    private readonly pattern: string,
    budgetMs: number,
    private readonly signal: AbortSignal,
  ) {
    this.regex = new RegExp(pattern);
    this.linear = isLinear(pattern);
    this.remainingMs = budgetMs;
  }

  /** Rejects with a SearchTimeout once the search has used its time. */
  async lines(text: string, limit: number): Promise<SearchMatch[]> {
    if (this.linear) return matchingLines(this.regex, text, limit);
    this.signal.throwIfAborted();
    const child = (this.child ??= this.start());
    const started = performance.now();
    const stop = () => this.fail(new Error("The search stopped."));
    const timer = setTimeout(() => this.fail(new SearchTimeout()), this.remainingMs);
    this.signal.addEventListener("abort", stop, { once: true });
    try {
      return await new Promise<SearchMatch[]>((resolve, reject) => {
        this.answer = { resolve, reject };
        child.send({ pattern: this.pattern, text, limit } satisfies SearchRequest);
      });
    } finally {
      this.answer = null;
      clearTimeout(timer);
      this.signal.removeEventListener("abort", stop);
      this.remainingMs = Math.max(0, this.remainingMs - (performance.now() - started));
    }
  }

  close(): void {
    this.child?.kill("SIGKILL");
    this.child = null;
  }

  private fail(error: Error): void {
    this.answer?.reject(error);
    this.close();
  }

  private start(): Bun.Subprocess {
    const compiled = Bun.main.startsWith("/$bunfs/");
    return Bun.spawn([process.execPath, ...(compiled ? ["__search-worker"] : [join(import.meta.dir, "search-worker.ts")])], {
      // The process needs none of the host's settings, which can hold keys.
      env: {},
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
      serialization: "advanced",
      ipc: (matches: SearchMatch[]) => this.answer?.resolve(matches),
      onExit: () => this.answer?.reject(new Error("The search process ended early.")),
    });
  }
}

/** Answers search requests until the host closes the channel. */
export function runSearchWorker(): Promise<number> {
  process.on("message", (request: SearchRequest) => {
    process.send!(matchingLines(new RegExp(request.pattern), request.text, request.limit));
  });
  return new Promise((resolve) => process.on("disconnect", () => resolve(0)));
}

if (import.meta.main) process.exit(await runSearchWorker());

import { createInterface, type Interface } from "node:readline/promises";

/** The person pressed Ctrl-C at a hidden prompt. */
export class CancelledError extends Error {
  constructor() {
    super("Cancelled.");
  }
}

/** How the CLI reads from the person. Tests pass their own. */
export interface Prompts {
  question(prompt: string, signal?: AbortSignal): Promise<string>;
  /** Reads a line without showing it, for a passcode or a secret. Throws `CancelledError` on Ctrl-C. */
  hidden(prompt: string, signal?: AbortSignal): Promise<string>;
  /** Tells the terminal that no question follows for now. */
  release(): void;
}

/** How long a newly opened prompt throws away input, which the person typed before they could see it. */
const DRAIN_MS = 100;

/**
 * Reads lines from the terminal. It opens on the first question. With `keepOpen`, it stays open
 * between questions, so lines that the person types while nothing is asked are dropped.
 */
export class Terminal implements Prompts {
  private rl: Interface | null = null;
  private closed = false;
  private history: string[] = [];

  constructor(private readonly options: { keepOpen: boolean; onInterrupt: () => void }) {}

  /** Asks for a message, which the up arrow can bring back later. */
  async message(prompt: string): Promise<string> {
    const answer = await this.ask(prompt);
    if (answer.trim()) this.history = [answer, ...this.history.filter((line) => line !== answer)].slice(0, 100);
    return answer;
  }

  async question(prompt: string, signal?: AbortSignal): Promise<string> {
    return this.ask(prompt, signal);
  }

  async hidden(prompt: string, signal?: AbortSignal): Promise<string> {
    // An open interface would show what the person types and keep it in its history.
    this.closeInterface();
    return readHidden(prompt, signal);
  }

  release(): void {
    if (!this.options.keepOpen) this.closeInterface();
  }

  close(): void {
    this.closed = true;
    this.closeInterface();
  }

  private async ask(prompt: string, signal?: AbortSignal): Promise<string> {
    if (this.closed) throw new Error("The terminal is closed.");
    if (!this.rl) {
      this.open();
      if (process.stdin.isTTY) await Bun.sleep(DRAIN_MS);
    }
    const rl = this.rl;
    if (!rl) throw new Error("The terminal is closed.");
    // Drop a line that the person started before the question.
    if (process.stdin.isTTY) rl.write(null, { ctrl: true, name: "u" });
    // The interface adds every line to its history, so put back the one that holds only messages.
    const history = (rl as unknown as { history?: string[] }).history;
    history?.splice(0, history.length, ...this.history);
    return rl.question(prompt, signal ? { signal } : {});
  }

  private open(): void {
    // Prompts go to stderr when stdout is a file or a pipe, so that they do not end up in the answer.
    const rl = createInterface({ input: process.stdin, output: process.stdout.isTTY ? process.stdout : process.stderr, prompt: "" });
    rl.on("SIGINT", this.options.onInterrupt);
    rl.on("close", () => {
      // The person closed it, for example with Ctrl-D.
      if (this.rl === rl) this.close();
    });
    this.rl = rl;
  }

  private closeInterface(): void {
    const rl = this.rl;
    this.rl = null;
    rl?.close();
  }
}

function readHidden(prompt: string, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  process.stderr.write(prompt);
  const stdin = process.stdin;
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding("utf8");
  return new Promise((resolve, reject) => {
    let value = "";
    const finish = () => {
      stdin.off("data", onData);
      signal?.removeEventListener("abort", onAbort);
      stdin.setRawMode(false);
      stdin.pause();
      process.stderr.write("\n");
    };
    const onAbort = () => {
      finish();
      reject(signal!.reason);
    };
    const onData = (chunk: string) => {
      // An arrow or function key, not text.
      if (chunk.startsWith("\u001b")) return;
      for (const char of chunk) {
        if (char === "\r" || char === "\n") {
          finish();
          resolve(value);
          return;
        }
        if (char === "\u0003") {
          finish();
          reject(new CancelledError());
          return;
        }
        value = char === "\u007f" || char === "\b" ? value.slice(0, -1) : value + char;
      }
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    stdin.on("data", onData);
  });
}

/**
 * Removes control characters and marks that change the reading direction. Text from a model, a
 * website, or a tool could use them to hide or rewrite what an approval shows.
 */
export function plainText(text: string): string {
  return text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g, "");
}

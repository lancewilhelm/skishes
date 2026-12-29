import type { LocalFirecrawl } from "@skishes/protocol";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { SecretError } from "../secrets.ts";
import { currentPod, fillPod, type FirecrawlPod } from "./firecrawl-pod.ts";
import { WebProviderError } from "./provider.ts";
import type { WebSearchConfig } from "./settings.ts";

const START_TIMEOUT_MS = 3 * 60_000;
/** After a reboot, Skishes can start before the network does. */
const RESUME_ATTEMPTS = 5;
const RESUME_WAIT_MS = 30_000;

/** Runs Podman and returns its output. Rejects with Podman's last words when it fails. */
export type Podman = (args: string[], options?: { input?: string; signal?: AbortSignal }) => Promise<string>;

interface LocalFirecrawlOptions {
  /** Where Skishes keeps which version is installed. */
  folder: string;
  config: WebSearchConfig;
  onFailure?: (message: string) => void;
  /** Tests replace these. */
  podman?: Podman;
  unavailable?: () => string | null;
  isUp?: (url: string) => Promise<boolean>;
  resumeWaitMs?: number;
}

/**
 * Firecrawl on this computer: six containers in one Podman pod, which need no administrator access. The pod lives
 * as long as Skishes does. It keeps no data, so every start is a fresh one with a new port and password.
 */
export class LocalFirecrawlServer {
  private activity: { state: "downloading"; done: number; total: number } | { state: "starting" } | null = null;
  private failure: string | null = null;
  private address: string | null = null;
  private work: { abort: AbortController; done: Promise<void> } | null = null;
  private closed = false;
  private readonly file: string;
  private readonly podman: Podman;

  constructor(private readonly options: LocalFirecrawlOptions) {
    this.file = join(options.folder, "installed.json");
    this.podman = options.podman ?? runPodman;
  }

  status(): LocalFirecrawl {
    const installed = this.installed();
    return {
      unavailable: (this.options.unavailable ?? whyUnavailable)(),
      installed: installed !== null,
      updateAvailable: installed !== null && installed.revision !== this.current().revision,
      ...(this.activity
        ?? (this.address ? { state: "running" as const }
          : this.failure ? { state: "failed" as const, reason: this.failure } : { state: "stopped" as const })),
    };
  }

  /** The running server's address. */
  url(): string {
    if (this.address) return this.address;
    throw this.activity
      ? new WebProviderError("The Firecrawl server on this computer is starting. Try again in a minute.")
      : new WebProviderError("The Firecrawl server on this computer is not running. The host owner can start it in Settings → Web search.", true);
  }

  /** Downloads what is missing, starts this Skishes' version, and has Skishes use it. */
  start(): void {
    const unavailable = (this.options.unavailable ?? whyUnavailable)();
    if (unavailable) throw new SecretError(409, unavailable);
    this.begin(async (signal) => {
      const before = this.installed();
      const pod = this.current();
      for (const [done, image] of pod.images.entries()) {
        this.activity = { state: "downloading", done, total: pod.images.length };
        await this.podman(["image", "exists", image], { signal })
          .catch(() => {
            signal.throwIfAborted();
            return this.podman(["pull", "--quiet", image], { signal });
          });
      }
      signal.throwIfAborted();
      await this.launch(pod, signal);
      this.save(pod);
      this.options.config.useLocalFirecrawl(true);
      await this.removeImages((before?.images ?? []).filter((image) => !pod.images.includes(image)));
    });
  }

  /** Starts the installed version when Skishes starts. It never downloads anything. */
  resume(): void {
    try {
      if (!this.options.config.get("firecrawl").local) return;
    } catch {
      return; // Web search reports an unreadable settings file when someone uses it.
    }
    this.begin(async (signal) => {
      const pod = this.installed();
      if (!pod) throw new Error("Its files are missing. Install it again.");
      for (let attempt = 1; ; attempt++) {
        try {
          return await this.launch(pod, signal);
        } catch (error) {
          if (signal.aborted || attempt === RESUME_ATTEMPTS) throw error;
          await sleep(this.options.resumeWaitMs ?? RESUME_WAIT_MS, undefined, { signal });
        }
      }
    });
  }

  /** Ends a download, and leaves a server that already runs as it is. A server that is starting stops. */
  async cancel(): Promise<void> {
    if (this.activity?.state !== "downloading") return this.stop();
    this.work?.abort.abort();
    await this.work?.done;
  }

  /** Stops the server, and has Skishes use the owner's other Firecrawl settings, if any. */
  async stop(): Promise<void> {
    this.options.config.useLocalFirecrawl(false);
    await this.halt();
    this.failure = null;
  }

  /** Stops the server and deletes its images. */
  async remove(): Promise<void> {
    await this.stop();
    const images = [...new Set([...this.installed()?.images ?? [], ...this.current().images])];
    await this.removeImages(images);
    rmSync(this.options.folder, { recursive: true, force: true });
  }

  /** Stops the server when Skishes stops, and keeps the owner's choice. */
  async close(): Promise<void> {
    this.closed = true;
    await this.halt();
  }

  private begin(run: (signal: AbortSignal) => Promise<void>): void {
    if (this.closed) throw new SecretError(503, "Skishes is shutting down.");
    if (this.work) throw new SecretError(409, "Wait until the Firecrawl server has started, or cancel first.");
    const abort = new AbortController();
    this.failure = null;
    this.activity = { state: "starting" };
    const done = run(abort.signal).catch((error: unknown) => {
      if (abort.signal.aborted) return;
      this.failure = error instanceof Error ? error.message : String(error);
      this.options.onFailure?.(`The Firecrawl server on this computer could not start. ${this.failure}`);
    }).finally(() => {
      this.activity = null;
      this.work = null;
    });
    this.work = { abort, done };
  }

  private async launch(pod: FirecrawlPod, signal: AbortSignal): Promise<void> {
    this.activity = { state: "starting" };
    this.address = null;
    const port = freePort();
    const manifest = fillPod(pod, port, randomBytes(24).toString("hex"));
    try {
      await this.podman(["kube", "play", "--replace", "--network", "pasta:--ipv4-only", "-"], { input: manifest, signal });
      const url = `http://127.0.0.1:${port}`;
      const deadline = Date.now() + START_TIMEOUT_MS;
      while (!await (this.options.isUp ?? isUp)(url)) {
        signal.throwIfAborted();
        if (Date.now() > deadline) throw new Error("It did not answer within 3 minutes.");
        await sleep(1_000, undefined, { signal });
      }
      signal.throwIfAborted();
      this.address = url;
    } catch (error) {
      await this.down(pod);
      throw error;
    }
  }

  private async halt(): Promise<void> {
    const running = this.address !== null;
    this.address = null;
    this.work?.abort.abort();
    await this.work?.done;
    const pod = this.installed();
    if (running && pod) await this.down(pod);
  }

  /** Removes the pod with its volumes. A pod that is already gone is fine. */
  private async down(pod: FirecrawlPod): Promise<void> {
    await this.podman(["kube", "down", "--force", "-"], { input: fillPod(pod, 1, "-") }).catch((error: unknown) => {
      this.options.onFailure?.(`Podman could not remove the Firecrawl server. ${error instanceof Error ? error.message : ""}`);
    });
  }

  /** Podman keeps an image that another container uses, which is what the owner wants. */
  private async removeImages(images: string[]): Promise<void> {
    for (const image of images) await this.podman(["image", "rm", image]).catch(() => {});
  }

  /** The name has the folder in it, so that two hosts on one computer do not replace each other's server. */
  private current(): FirecrawlPod {
    return currentPod(`skishes-firecrawl-${createHash("sha256").update(this.options.folder).digest("hex").slice(0, 8)}`);
  }

  private installed(): FirecrawlPod | null {
    try {
      return JSON.parse(readFileSync(this.file, "utf8")) as FirecrawlPod;
    } catch {
      return null;
    }
  }

  private save(pod: FirecrawlPod): void {
    mkdirSync(this.options.folder, { recursive: true, mode: 0o700 });
    writeFileSync(`${this.file}.new`, JSON.stringify(pod), { mode: 0o600 });
    renameSync(`${this.file}.new`, this.file);
  }
}

function whyUnavailable(): string | null {
  if (process.platform !== "linux") return "Skishes can run Firecrawl only on a Linux host.";
  if (process.getuid?.() === 0) return "Skishes runs as root here. It runs Firecrawl only from an ordinary account.";
  if (!Bun.which("podman") || !Bun.which("pasta")) return "Install Podman 5 or newer on the Skishes host, with its passt package, and reopen this page.";
  return null;
}

async function runPodman(args: string[], { input, signal }: { input?: string; signal?: AbortSignal } = {}): Promise<string> {
  const proc = Bun.spawn(["podman", ...args], {
    cwd: "/",
    stdin: input === undefined ? "ignore" : new Blob([input]),
    stdout: "pipe",
    stderr: "pipe",
    ...(signal ? { signal } : {}),
  });
  const [code, out, errors] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  signal?.throwIfAborted();
  if (code !== 0) throw new Error(errors.trim().split("\n").at(-1)?.slice(0, 400) || `Podman exited with code ${code}.`);
  return out;
}

async function isUp(url: string): Promise<boolean> {
  try {
    return (await fetch(url, { signal: AbortSignal.timeout(2_000) })).ok;
  } catch {
    return false;
  }
}

function freePort(): number {
  const listener = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const { port } = listener;
  listener.stop(true);
  return port;
}

/** Talks to Chromium's DevTools. Used only inside the sandbox where that Chromium runs. */

type Params = Record<string, unknown>;

export interface PageTarget {
  id: string;
  title: string;
  url: string;
}

/** A way to give commands to one Chromium. */
export interface Devtools {
  /** The open tabs and windows, the latest first. */
  pages(signal: AbortSignal): Promise<PageTarget[]>;
  /** Opens an empty tab and returns its ID. */
  openPage(signal: AbortSignal): Promise<string>;
  /** Sends one command to a page. */
  send(page: string, method: string, params: Params, signal: AbortSignal): Promise<Params>;
  /** Puts downloads in `folder`. Chromium forgets the folder when the connection that chose it closes, so that one stays open until `close`. */
  saveDownloads(folder: string, signal: AbortSignal): Promise<void>;
  close(): void;
}

/** The control port of a Chromium on Linux, whose sandbox has a network of its own, so nothing outside it can reach the port. */
export class PortDevtools implements Devtools {
  private browser: WebSocket | undefined;

  constructor(private readonly port: number) {}

  async pages(signal: AbortSignal): Promise<PageTarget[]> {
    const entries = await (await fetch(`http://127.0.0.1:${this.port}/json/list`, { signal })).json() as Array<PageTarget & { type: string }>;
    return Array.isArray(entries) ? entries.filter((entry) => entry?.type === "page" && /^[a-f0-9]+$/i.test(entry.id)) : [];
  }

  async openPage(signal: AbortSignal): Promise<string> {
    const response = await fetch(`http://127.0.0.1:${this.port}/json/new?about:blank`, { method: "PUT", signal });
    return (await response.json() as PageTarget).id;
  }

  async send(page: string, method: string, params: Params, signal: AbortSignal): Promise<Params> {
    signal.throwIfAborted();
    const ws = new WebSocket(`ws://127.0.0.1:${this.port}/devtools/page/${page}`);
    return ask(ws, method, params, signal).finally(() => ws.close());
  }

  async saveDownloads(folder: string, signal: AbortSignal): Promise<void> {
    const version = await (await fetch(`http://127.0.0.1:${this.port}/json/version`, { signal })).json() as { webSocketDebuggerUrl: string };
    this.browser = new WebSocket(version.webSocketDebuggerUrl);
    await ask(this.browser, "Browser.setDownloadBehavior", { behavior: "allow", downloadPath: folder }, signal);
  }

  close(): void {
    this.browser?.close();
  }
}

/** Sends the only command of a new connection. */
async function ask(ws: WebSocket, method: string, params: Params, signal: AbortSignal): Promise<Params> {
  const lifetime = new AbortController();
  return await new Promise<Params>((resolve, reject) => {
    const fail = () => reject(new Error(NO_ANSWER));
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true, signal: lifetime.signal });
    ws.addEventListener("open", () => ws.send(JSON.stringify({ id: 1, method, params })), { once: true });
    ws.addEventListener("error", fail, { once: true });
    ws.addEventListener("close", fail, { once: true });
    ws.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as Message;
      if (message.id !== 1) return;
      if (message.error) reject(commandError(message.error));
      else resolve(message.result ?? {});
    });
  }).finally(() => lifetime.abort());
}

const NO_ANSWER = "Chromium did not answer the computer action.";
const ATTACH_MS = 5_000;

interface Message {
  id?: number;
  method?: string;
  params?: Params;
  result?: Params;
  error?: { message?: string };
}

const commandError = (error: { message?: string }) => new Error(String(error.message ?? "Chromium could not perform the action."));

/**
 * The two pipes of a Chromium that runs with `--remote-debugging-pipe`. Only the process that started it holds them,
 * so no other program on the computer can control the browser. Each message is JSON that ends with a zero byte.
 */
export class PipeDevtools implements Devtools {
  private nextId = 1;
  private closed = false;
  private readonly waiting = new Map<number, { session: string | undefined; resolve: (result: Params) => void; reject: (error: unknown) => void }>();
  /** The session of each page that got a command. */
  private readonly sessions = new Map<string, Promise<string>>();
  /** The IDs of the open targets, the latest first. Chromium's own list has no order. */
  private latest: string[] = [];

  private constructor(private readonly write: (bytes: Uint8Array) => unknown) {}

  /** Connects to a Chromium, and returns when it answers. */
  static async connect(output: AsyncIterable<Uint8Array>, write: (bytes: Uint8Array) => unknown, signal: AbortSignal): Promise<PipeDevtools> {
    const devtools = new PipeDevtools(write);
    void devtools.read(output).catch(() => {}).finally(() => devtools.close());
    await devtools.command("Target.setDiscoverTargets", { discover: true }, signal);
    return devtools;
  }

  async pages(signal: AbortSignal): Promise<PageTarget[]> {
    const { targetInfos } = await this.command("Target.getTargets", {}, signal) as { targetInfos: Array<PageTarget & { targetId: string; type: string }> };
    return targetInfos.filter(({ type }) => type === "page").map(({ targetId, title, url }) => ({ id: targetId, title, url }))
      .sort((a, b) => this.latest.indexOf(a.id) - this.latest.indexOf(b.id));
  }

  async openPage(signal: AbortSignal): Promise<string> {
    return String((await this.command("Target.createTarget", { url: "about:blank" }, signal)).targetId);
  }

  async send(page: string, method: string, params: Params, signal: AbortSignal): Promise<Params> {
    signal.throwIfAborted();
    const result = await this.command(method, params, signal, await this.session(page));
    if (method === "Page.bringToFront") this.latest = [page, ...this.latest.filter((id) => id !== page)];
    return result;
  }

  async saveDownloads(folder: string, signal: AbortSignal): Promise<void> {
    await this.command("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: folder }, signal);
  }

  close(): void {
    this.closed = true;
    this.fail(() => true);
  }

  /** Commands that run at the same time share the session, so it does not depend on the signal of one of them. */
  private session(page: string): Promise<string> {
    let session = this.sessions.get(page);
    if (!session) {
      session = this.command("Target.attachToTarget", { targetId: page, flatten: true }, AbortSignal.timeout(ATTACH_MS)).then(({ sessionId }) => String(sessionId));
      this.sessions.set(page, session);
      session.catch(() => this.sessions.delete(page));
    }
    return session;
  }

  private command(method: string, params: Params, signal: AbortSignal, session?: string): Promise<Params> {
    signal.throwIfAborted();
    if (this.closed) return Promise.reject(new Error(NO_ANSWER));
    const id = this.nextId++;
    const abort = () => this.waiting.get(id)?.reject(signal.reason);
    return new Promise<Params>((resolve, reject) => {
      this.waiting.set(id, { session, resolve, reject });
      signal.addEventListener("abort", abort, { once: true });
      this.write(Buffer.from(`${JSON.stringify({ id, method, params, ...(session ? { sessionId: session } : {}) })}\0`));
    }).finally(() => {
      this.waiting.delete(id);
      signal.removeEventListener("abort", abort);
    });
  }

  /** A message can come in several parts, and one part can hold several messages. */
  private async read(output: AsyncIterable<Uint8Array>): Promise<void> {
    let parts: Uint8Array[] = [];
    for await (const chunk of output) {
      let start = 0;
      for (let end = chunk.indexOf(0); end >= 0; end = chunk.indexOf(0, start)) {
        parts.push(chunk.subarray(start, end));
        this.receive(JSON.parse(Buffer.concat(parts).toString("utf8")) as Message);
        parts = [];
        start = end + 1;
      }
      if (start < chunk.length) parts.push(chunk.subarray(start));
    }
  }

  private receive({ id, method, params, result, error }: Message): void {
    if (id !== undefined) {
      const command = this.waiting.get(id);
      if (error) command?.reject(commandError(error));
      else command?.resolve(result ?? {});
    } else if (method === "Target.targetCreated") {
      this.latest.unshift((params as { targetInfo: { targetId: string } }).targetInfo.targetId);
    } else if (method === "Target.targetDestroyed") {
      const { targetId } = params as { targetId: string };
      this.latest = this.latest.filter((page) => page !== targetId);
      this.sessions.delete(targetId);
    } else if (method === "Target.detachedFromTarget") {
      const { sessionId, targetId } = params as { sessionId: string; targetId?: string };
      if (targetId) this.sessions.delete(targetId);
      this.fail(({ session }) => session === sessionId);
    }
  }

  private fail(which: (command: { session: string | undefined }) => boolean): void {
    for (const command of this.waiting.values()) if (which(command)) command.reject(new Error(NO_ANSWER));
  }
}

/** Asks again until there is an answer, the process ended, or 12 seconds passed. */
export async function waitFor(read: () => Promise<string>, exited: () => boolean): Promise<string> {
  const until = Date.now() + START_MS;
  while (!exited() && Date.now() < until) {
    const result = await read().catch(() => "");
    if (result) return result;
    await Bun.sleep(80);
  }
  throw new Error(NOT_STARTED);
}

const START_MS = 12_000;
const NOT_STARTED = "The virtual display or Chromium could not start.";

/** Starts a Chromium and connects to it, through a pipe on macOS and through a port in Linux's sandbox. */
export async function startChromium(options: {
  chromium: string;
  profile: string;
  pipe: boolean;
  flags: string[];
  env?: Record<string, string | undefined>;
  stderr: "inherit" | "ignore";
}): Promise<{ browser: Bun.Subprocess; devtools: Devtools }> {
  const { chromium, profile, pipe, flags, env = process.env, stderr } = options;
  const command = [chromium, `--user-data-dir=${profile}`, pipe ? "--remote-debugging-pipe" : "--remote-debugging-port=0", ...flags];
  if (pipe) {
    // Chromium reads commands from descriptor 3, and writes its answers and events to descriptor 4.
    const browser = Bun.spawn(command, { env, stdio: ["ignore", "ignore", stderr, "pipe", "pipe"] });
    try {
      const input = Bun.file(browser.stdio[3] as number).writer();
      const write = (bytes: Uint8Array) => {
        input.write(bytes);
        // A browser that is gone also ends its output, which fails the command.
        void Promise.resolve(input.flush()).catch(() => {});
      };
      const devtools = await PipeDevtools.connect(Bun.file(browser.stdio[4] as number).stream(), write, AbortSignal.timeout(START_MS));
      return { browser, devtools };
    } catch (error) {
      browser.kill("SIGKILL");
      throw new Error(NOT_STARTED, { cause: error });
    }
  }
  const portFile = Bun.file(`${profile}/DevToolsActivePort`);
  // The profile can hold the file of an earlier browser.
  await portFile.delete().catch(() => {});
  const browser = Bun.spawn(command, { env, stdin: "ignore", stdout: "ignore", stderr });
  try {
    const port = Number((await waitFor(() => portFile.text(), () => browser.exitCode !== null)).split("\n")[0]);
    if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("Chromium did not provide its control port.");
    return { browser, devtools: new PortDevtools(port) };
  } catch (error) {
    browser.kill("SIGKILL");
    throw error;
  }
}

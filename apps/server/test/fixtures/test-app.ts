import { afterEach, expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SkishesClient, type StreamEvent } from "@skishes/protocol";
import { createApp, type App, type AppOptions } from "../../src/app.ts";
import { resolvePaths } from "../../src/config.ts";
import type { HarnessAdapter, TurnOutcome, TurnRequest } from "../../src/harness/types.ts";

/**
 * Gives a person the agent "Skishes" with the ID "default", as older hosts made on their own.
 * Skishes no longer creates a first agent, so tests that need one make it here. Its memory
 * reminder is off, so the fake harness sees each message as the person wrote it.
 */
export function seedDefaultAgent(app: App, personId = "default"): void {
  if (app.agents.get("default", personId)) return;
  app.agents.create(
    {
      name: "Skishes",
      harness: app.agents.defaultHarness(),
      model: null,
      effort: null,
      fast: false,
      instructions: "# Skish\n\nYou are Skish, a personal assistant for a household.\n",
      memory: { nudgeInterval: 0 },
    },
    personId,
    "default",
  );
}

/** The model choice of most test agents and threads: the "codex" harness with its defaults. */
export const CODEX = { harness: "codex", model: null, effort: null, fast: false } as const;

/** Starts a host for a test, with the host owner's "default" agent already there. */
export function createTestApp(options: AppOptions): App {
  const app = createApp(options);
  seedDefaultAgent(app);
  return app;
}

/**
 * Registers an `afterEach` in the calling test file. After each test it stops every host that
 * `start` started, then runs every cleanup that `defer` took, newest first. `tempHome` makes a
 * folder that a cleanup deletes, and `start` runs a host on a free port, in `home` or in a new
 * temporary folder.
 */
export function testHosts() {
  const apps: App[] = [];
  const cleanups: Array<() => unknown> = [];
  afterEach(async () => {
    await Promise.all(apps.splice(0).map((app) => app.stop()));
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  });
  function defer(cleanup: () => unknown) {
    cleanups.push(cleanup);
  }
  function tempHome() {
    const home = mkdtempSync(join(tmpdir(), "skishes-test-"));
    defer(() => rmSync(home, { recursive: true, force: true }));
    return home;
  }
  function start(options: Partial<AppOptions> = {}, home = tempHome()) {
    const paths = resolvePaths({ SKISHES_HOME: home });
    const app = createTestApp({ paths, hostname: "127.0.0.1", port: 0, ...options });
    apps.push(app);
    const url = app.url.href.replace(/\/$/, "");
    return { app, home, paths, url, client: new SkishesClient(url) };
  }
  /**
   * Starts a host as `start` does, with a password for the owner and a client that is signed in.
   * Private Skishes need sign-in. A host that already has the password keeps it.
   */
  async function startSignedIn(options: Partial<AppOptions> = {}, home = tempHome()) {
    const host = start(options, home);
    const password = "owner-strong-password";
    if (!host.app.store.getPerson("default")?.passwordHash) {
      // A cheap hash, because the full one in every test would slow the whole suite down.
      const passwordHash = await Bun.password.hash(password, { algorithm: "argon2id", memoryCost: 8, timeCost: 1 });
      host.app.store.updatePerson("default", { passwordHash });
    }
    const client = new SkishesClient(host.url);
    client.setToken((await client.login({ username: "owner", password, mode: "cli" })).token!);
    return { ...host, client };
  }
  return { apps, defer, start, startSignedIn, tempHome };
}

/**
 * A harness that pauses inside each turn until `release()`, so that a test can call Skishes tools
 * live. With `paused` false, each turn answers at once.
 */
export class GateHarness implements HarnessAdapter {
  readonly requests: TurnRequest[] = [];
  /** The text that each turn answers with. */
  reply = "Done.";
  private gate: (() => void) | null = null;
  private ready: ((req: TurnRequest) => void) | null = null;

  constructor(
    readonly id = "codex",
    readonly label = "Fake Codex",
    private readonly paused = true,
  ) {}

  async status() {
    return { id: this.id, label: this.label, program: "Fake", signIn: "machine" as const, ready: true };
  }

  async listModels() {
    return [{ id: "fake-1", name: "Fake 1", isDefault: true }];
  }

  async deleteSession() {}
  async close() {
    this.release();
  }

  /** Returns a promise that resolves as soon as the next turn starts running. */
  nextTurn(): Promise<TurnRequest> {
    return new Promise((resolve) => {
      this.ready = resolve;
    });
  }

  /** Sends a message and returns the turn that it starts. */
  async send(client: SkishesClient, ...message: Parameters<SkishesClient["sendMessage"]>): Promise<TurnRequest> {
    const turn = this.nextTurn();
    await client.sendMessage(...message);
    return turn;
  }

  release(): void {
    this.gate?.();
    this.gate = null;
  }

  async runTurn(request: TurnRequest): Promise<TurnOutcome> {
    this.requests.push(request);
    if (!request.sessionId) request.emit({ type: "session", sessionId: `sess-${this.requests.length}` });
    this.ready?.(request);
    this.ready = null;
    if (this.paused) {
      await new Promise<void>((resolve) => {
        this.gate = resolve;
        request.signal.addEventListener("abort", () => resolve(), { once: true });
      });
    }
    if (request.signal.aborted) return { status: "interrupted" };
    request.emit({ type: "text", text: this.reply });
    return { status: "completed" };
  }
}

/** Runs `action` and collects the events that follow, until `until` returns true. */
export async function collect(client: SkishesClient, until: (event: StreamEvent) => boolean, action: () => Promise<unknown>) {
  const events: StreamEvent[] = [];
  const controller = new AbortController();
  const iterator = client.events(controller.signal)[Symbol.asyncIterator]();
  expect((await iterator.next()).value).toEqual({ type: "ready" });
  await action();
  for (;;) {
    const { value, done } = await iterator.next();
    if (done) break;
    events.push(value);
    if (until(value)) break;
  }
  controller.abort();
  return events;
}

/**
 * Collects events in the background until `until` returns true or the test aborts `stop`.
 * `done` settles when collecting ends.
 */
export async function listen(client: SkishesClient, until: (event: StreamEvent, events: StreamEvent[]) => boolean) {
  const events: StreamEvent[] = [];
  const stop = new AbortController();
  const iterator = client.events(stop.signal)[Symbol.asyncIterator]();
  expect((await iterator.next()).value).toEqual({ type: "ready" });
  const done = (async () => {
    try {
      for await (const event of { [Symbol.asyncIterator]: () => iterator }) {
        events.push(event);
        if (until(event, events)) break;
      }
    } catch (error) {
      if (!stop.signal.aborted) throw error;
    }
  })();
  return { events, stop, done };
}

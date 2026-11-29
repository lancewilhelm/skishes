import { mkdirSync } from "node:fs";
import type { HTMLBundle } from "bun";
import { Agents, migrateLegacyAgentsLayout } from "./agents.ts";
import { AuthService } from "./auth.ts";
import { EventBus } from "./bus.ts";
import { ChatService } from "./chat.ts";
import type { Paths } from "./config.ts";
import { antigravityAdapter } from "./harness/acp/antigravity.ts";
import { ClaudeAdapter } from "./harness/claude/adapter.ts";
import { CodexAdapter } from "./harness/codex/adapter.ts";
import { FakeHarness } from "./harness/fake.ts";
import type { HarnessAdapter } from "./harness/types.ts";
import { startHttp } from "./http.ts";
import { McpServer } from "./mcp/server.ts";
import { RunTokenStore } from "./mcp/tokens.ts";
import { MemoryService } from "./memory.ts";
import { GmailService } from "./plugins/gmail.ts";
import { PendingRequestService } from "./requests.ts";
import { Scheduler } from "./scheduler.ts";
import { SecretStore } from "./secrets.ts";
import { Store } from "./store.ts";

export interface AppOptions {
  paths: Paths;
  hostname: string;
  port: number;
  /** Additional Host headers allowed besides loopback (such as a Tailscale Serve hostname). */
  allowedHosts?: string[];
  /** Run every thread on this harness instead of the agent's choice, such as "fake". */
  harnessOverride?: string | null;
  /** Replaces the default harnesses. Tests pass fakes here. */
  harnesses?: HarnessAdapter[];
  /** Optional fetch implementation for the Gmail plugin (used in tests). */
  gmailFetch?: (input: string, init?: RequestInit) => Promise<Response>;
  web?: HTMLBundle;
  development?: boolean;
}

export interface App {
  url: URL;
  auth: AuthService;
  chat: ChatService;
  scheduler: Scheduler;
  memory: MemoryService;
  secrets: SecretStore;
  requests: PendingRequestService;
  gmail: GmailService;
  store: Store;
  runTokens: RunTokenStore;
  stop(): Promise<void>;
}

export function createApp(options: AppOptions): App {
  const { paths } = options;
  mkdirSync(paths.home, { recursive: true, mode: 0o700 });
  mkdirSync(paths.people, { recursive: true, mode: 0o700 });
  mkdirSync(paths.attachments, { recursive: true, mode: 0o700 });
  mkdirSync(paths.codexHome, { recursive: true, mode: 0o700 });
  migrateLegacyAgentsLayout(paths);

  const store = new Store(paths.db);
  store.recoverInterrupted();
  const agents = new Agents(paths.people, paths.home);
  agents.ensureDefault();
  const bus = new EventBus();

  const list =
    options.harnesses ??
    [
      new CodexAdapter({
        codexHome: paths.codexHome,
        onStatusChange: () => bus.publish({ type: "harnesses.changed" }),
      }),
      antigravityAdapter({ home: paths.antigravityHome }),
      new ClaudeAdapter(),
      ...(options.harnessOverride === "fake" ? [new FakeHarness({ delayMs: 40 })] : []),
    ];
  const harnesses = new Map(list.map((harness) => [harness.id, harness]));
  const runTokens = new RunTokenStore();
  const memory = new MemoryService(store, agents, bus);
  const secrets = new SecretStore(paths.secrets);
  const requests = new PendingRequestService(store, secrets, bus);
  let serverUrl: string | null = null;
  const gmail = new GmailService({
    secrets,
    bus,
    getServerOrigin: () => serverUrl,
    ...(options.gmailFetch ? { fetchImpl: options.gmailFetch } : {}),
  });
  const chat = new ChatService(
    store,
    agents,
    harnesses,
    bus,
    paths.attachments,
    options.harnessOverride ?? null,
    runTokens,
    () => serverUrl,
    memory,
    requests,
  );
  const scheduler = new Scheduler(store, agents, chat, bus, options.harnessOverride ?? null, {
    runTokens,
    getServerUrl: () => serverUrl,
    stafHome: paths.home,
  });
  const auth = new AuthService({
    store,
    agents,
    secrets,
    bus,
    getServerOrigin: () => serverUrl,
    onBeforeDeletePerson: async (personId) => {
      await chat.deleteThreadsOfPerson(personId);
    },
  });
  const mcp = new McpServer({
    tokens: runTokens,
    store,
    agents,
    chat,
    scheduler,
    memory,
    secrets,
    requests,
    gmail,
  });
  scheduler.start();

  const envAllowedHosts = (process.env.STAF_ALLOWED_HOSTS ?? "")
    .split(",")
    .map((host) => host.trim())
    .filter(Boolean);
  const allowedHosts = [...envAllowedHosts, ...(options.allowedHosts ?? [])];

  const server = startHttp({
    hostname: options.hostname,
    port: options.port,
    store,
    auth,
    chat,
    scheduler,
    memory,
    secrets,
    requests,
    gmail,
    agents,
    bus,
    harnesses,
    mcp,
    allowedHosts,
    web: options.web,
    development: options.development,
  });
  serverUrl = server.url.origin;

  return {
    url: server.url,
    auth,
    chat,
    scheduler,
    memory,
    secrets,
    requests,
    gmail,
    store,
    runTokens,
    async stop() {
      requests.cancelAll("Staf is shutting down.");
      await chat.stopAll();
      await scheduler.stop();
      await server.stop(true);
      await Promise.all(list.map((harness) => harness.close()));
      store.close();
    },
  };
}

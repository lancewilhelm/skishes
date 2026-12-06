import { mkdirSync, watch, type FSWatcher } from "node:fs";
import { basename, dirname } from "node:path";
import type { HTMLBundle } from "bun";
import { MODEL_PROVIDER_IDS } from "@staf/protocol";
import { Agents, migrateLegacyAgentsLayout } from "./agents.ts";
import { AuthService } from "./auth.ts";
import { readCommandAccess } from "./command-access.ts";
import { EventBus } from "./bus.ts";
import { ChatService } from "./chat.ts";
import {
  isLoopbackHost,
  normalizeHostEntry,
  type Paths,
  resolveAllowedHosts,
  resolvePublicUrl,
} from "./config.ts";
import { antigravityAdapter } from "./harness/acp/antigravity.ts";
import { ClaudeAdapter } from "./harness/claude/adapter.ts";
import { ApiModelProvider } from "./harness/chatgpt/api-provider.ts";
import { ClaudeSubscription } from "./harness/chatgpt/claude-subscription.ts";
import { ChatGptLoopAdapter } from "./harness/chatgpt/adapter.ts";
import { ChatGptAuth } from "./harness/chatgpt/auth.ts";
import { ExaWeb } from "./harness/chatgpt/exa.ts";
import { migrateCodexAssignments } from "./harness/chatgpt/migration.ts";
import { CodexAdapter } from "./harness/codex/adapter.ts";
import { FakeHarness } from "./harness/fake.ts";
import type { HarnessAdapter } from "./harness/types.ts";
import { startHttp } from "./http.ts";
import { McpServer } from "./mcp/server.ts";
import { RunTokenStore } from "./mcp/tokens.ts";
import { MemoryService } from "./memory.ts";
import { ConnectionService } from "./messaging/connections.ts";
import { ModelProviderSettings } from "./model-provider-settings.ts";
import { Calendar } from "./plugins/calendar.ts";
import { Gmail } from "./plugins/gmail.ts";
import { GoogleAccount, googleEndpoints } from "./plugins/google.ts";
import { PushService } from "./push.ts";
import { PendingRequestService } from "./requests.ts";
import { Scheduler } from "./scheduler.ts";
import type { ScriptRunner } from "./script-runner.ts";
import { SecretStore } from "./secrets.ts";
import { BUILD, RELEASE_KEY } from "./build.ts";
import { SERVICE_ENV } from "./service.ts";
import { StafTools } from "./staf-tools.ts";
import { DEFAULT_PERSON_ID, Store } from "./store.ts";
import { Updater, type UpdaterOptions } from "./updater.ts";

export interface AppOptions {
  paths: Paths;
  hostname: string;
  port: number;
  /** Optional canonical external origin (such as https://mac-mini.tail12345.ts.net). */
  publicUrl?: string | null;
  /** Additional Host headers allowed besides loopback (such as a Tailscale Serve hostname). */
  allowedHosts?: string[];
  /** Run every thread on this harness instead of the agent's choice, such as "fake". */
  harnessOverride?: string | null;
  /** Replaces the default harnesses. Tests pass fakes here. */
  harnesses?: HarnessAdapter[];
  /** Optional fetch implementation for Google calls (used in tests). */
  googleFetch?: (input: string, init?: RequestInit) => Promise<Response>;
  /** Sends every Google call to this origin instead of Google, for a fake Google in checks. */
  googleApiBase?: string | null;
  /** Sends every Discord call to this REST base instead of Discord, for a fake Discord in checks. */
  discordApiBase?: string | null;
  /** Sends every Slack call to this Web API base instead of Slack, for a fake Slack in checks. */
  slackApiBase?: string | null;
  /** How often a bot may edit a streaming answer. Tests shorten it. */
  messagingEditIntervalMs?: number;
  /** Optional fetch implementation for Web Push delivery (used in tests). */
  pushFetch?: (input: string, init?: RequestInit) => Promise<Response>;
  /** How long one push delivery may take. Tests shorten it. */
  pushTimeoutMs?: number;
  /** How long a scheduled script may run. Tests shorten it. */
  scriptTimeoutMs?: number;
  /** How scheduled scripts run. It defaults to what this platform, bubblewrap, and STAF_ALLOW_UNSANDBOXED_SCRIPTS allow. */
  scriptRunner?: ScriptRunner;
  /** Replaces parts of the updater, such as its build, release server, and restart. Tests and checks set them. */
  updates?: Partial<Omit<UpdaterOptions, "store" | "home">>;
  web?: HTMLBundle;
  development?: boolean;
}

export interface App {
  url: URL;
  publicUrl: string | null;
  allowedHosts: string[];
  auth: AuthService;
  chat: ChatService;
  scheduler: Scheduler;
  memory: MemoryService;
  secrets: SecretStore;
  requests: PendingRequestService;
  google: GoogleAccount;
  gmail: Gmail;
  calendar: Calendar;
  push: PushService;
  connections: ConnectionService;
  store: Store;
  agents: Agents;
  runTokens: RunTokenStore;
  updater: Updater;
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
  let nativeActive = false;
  const agents = new Agents(paths.people, paths.home, () => nativeActive ? "chatgpt" : "codex");
  const bus = new EventBus();
  const secrets = new SecretStore(paths.secrets);
  const chatGptAuth = new ChatGptAuth({ file: paths.chatgptAuth });
  const providerSettings = new ModelProviderSettings(`${dirname(paths.chatgptAuth)}/providers.json`);
  const loopOptions = {
    history: store,
    commandAccess: (personId: string) => readCommandAccess(paths.people, personId),
    web: new ExaWeb({ apiKey: () => secrets.getValue("exa.api_key", DEFAULT_PERSON_ID) }),
    ...(options.scriptRunner ? { sandbox: options.scriptRunner } : {}),
  };

  const publicUrl =
    options.publicUrl !== undefined
      ? options.publicUrl
        ? resolvePublicUrl({ STAF_PUBLIC_URL: options.publicUrl })
        : null
      : resolvePublicUrl(process.env);
  const allowedHostSet = new Set<string>(resolveAllowedHosts(process.env));
  for (const host of options.allowedHosts ?? []) {
    const normalized = normalizeHostEntry(host);
    if (normalized) allowedHostSet.add(normalized);
  }
  if (publicUrl) {
    const publicHost = normalizeHostEntry(publicUrl);
    if (publicHost) allowedHostSet.add(publicHost);
  }
  const normalizedBindHost = normalizeHostEntry(options.hostname);
  if (
    normalizedBindHost &&
    !isLoopbackHost(normalizedBindHost) &&
    normalizedBindHost !== "0.0.0.0" &&
    normalizedBindHost !== "[::]"
  ) {
    allowedHostSet.add(normalizedBindHost);
  }
  const allowedHosts = [...allowedHostSet];

  const list =
    options.harnesses ??
    [
      new CodexAdapter({
        codexHome: paths.codexHome,
        onStatusChange: () => bus.publish({ type: "harnesses.changed" }),
        ...(options.scriptRunner ? { sandbox: options.scriptRunner } : {}),
      }),
      new ChatGptLoopAdapter({
        ...loopOptions,
        auth: chatGptAuth,
        onStatusChange: () => {
          activateNativeChatGpt();
          bus.publish({ type: "harnesses.changed" });
        },
      }),
      new ChatGptLoopAdapter({ ...loopOptions, subscription: new ClaudeSubscription() }),
      ...MODEL_PROVIDER_IDS.map((id) => new ChatGptLoopAdapter({
        ...loopOptions,
        provider: new ApiModelProvider(id, providerSettings),
      })),
      antigravityAdapter({ home: paths.antigravityHome }),
      new ClaudeAdapter({ stafHome: paths.home }),
      // STAF_FAKE_FAIL makes every fake turn fail with that error, so a check can force a failed summary.
      ...(options.harnessOverride === "fake"
        ? [new FakeHarness({ delayMs: 40, ...(process.env.STAF_FAKE_FAIL ? { fail: process.env.STAF_FAKE_FAIL } : {}) })]
        : []),
    ];
  const harnesses = new Map(list.map((harness) => [harness.id, harness]));
  const canMigrateCodex = !options.harnessOverride && harnesses.has("chatgpt");
  let authWatch: FSWatcher | undefined;
  let closing = false;

  function activateNativeChatGpt() {
    if (!canMigrateCodex || nativeActive || closing) return false;
    try {
      if (!chatGptAuth.signedIn()) return false;
      migrateCodexAssignments({ store, agents, chat, bus });
      nativeActive = true;
      authWatch?.close();
      authWatch = undefined;
      return true;
    } catch (error) {
      console.error("Staf could not switch Codex assignments to ChatGPT:", error);
      return false;
    }
  }
  const runTokens = new RunTokenStore();
  const memory = new MemoryService(store, agents, bus);
  const push = new PushService({
    store,
    secrets,
    agents,
    bus,
    getPublicUrl: () => publicUrl,
    ...(options.pushFetch ? { fetchImpl: options.pushFetch } : {}),
    ...(options.pushTimeoutMs ? { timeoutMs: options.pushTimeoutMs } : {}),
  });
  const requests = new PendingRequestService(store, secrets, bus, (request, personId) => {
    void push.notifyPendingRequest(personId, request);
  });
  let serverUrl: string | null = null;
  const getExternalOrigin = () => publicUrl ?? serverUrl;
  const google = new GoogleAccount({
    secrets,
    bus,
    getServerOrigin: getExternalOrigin,
    endpoints: googleEndpoints(options.googleApiBase),
    ...(options.googleFetch ? { fetchImpl: options.googleFetch } : {}),
  });
  const gmail = new Gmail(google);
  const calendar = new Calendar(google);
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
    () => stafTools,
  );
  const scheduler = new Scheduler(store, agents, chat, bus, options.harnessOverride ?? null, {
    handleScriptTool: (token, message): ReturnType<McpServer["handleMessage"]> => mcp.handleMessage(token, message),
    runTokens,
    getServerUrl: () => serverUrl,
    stafHome: paths.home,
    ...(options.scriptRunner ? { scriptRunner: options.scriptRunner } : {}),
    ...(options.scriptTimeoutMs !== undefined ? { scriptTimeoutMs: options.scriptTimeoutMs } : {}),
  });
  const connections = new ConnectionService({
    store,
    secrets,
    agents,
    chat,
    requests,
    bus,
    discordApiBase: options.discordApiBase ?? null,
    slackApiBase: options.slackApiBase ?? null,
    ...(options.messagingEditIntervalMs !== undefined ? { editIntervalMs: options.messagingEditIntervalMs } : {}),
  });
  const auth = new AuthService({
    store,
    agents,
    secrets,
    bus,
    getServerOrigin: getExternalOrigin,
    onBeforeDeletePerson: async (personId) => {
      connections.removeForPerson(personId);
      await chat.deleteThreadsOfPerson(personId);
    },
  });

  if (!isLoopbackHost(options.hostname) && !auth.isAuthRequired()) {
    store.close();
    throw new Error(
      `Refusing to listen on ${options.hostname} without a password. Start Staf locally on 127.0.0.1 first, set a password in Settings -> Account, and then restart with STAF_HOST=${options.hostname}.`,
    );
  }

  const stafTools = new StafTools({
    store,
    agents,
    chat,
    scheduler,
    memory,
    secrets,
    requests,
    google,
    gmail,
    calendar,
  });
  const mcp = new McpServer(runTokens, stafTools);
  const updater = new Updater({
    store,
    home: paths.home,
    build: BUILD,
    publicKey: RELEASE_KEY,
    baseUrl: process.env.STAF_UPDATE_BASE,
    service: process.env[SERVICE_ENV] || null,
    disabled: process.env.STAF_DISABLE_UPDATES === "1",
    // SIGTERM runs the same shutdown as a person stopping Staf. The short wait lets the
    // web app read the "restarting" step first.
    restart: () => setTimeout(() => process.kill(process.pid, "SIGTERM"), 500),
    // Only the host owner (the default person) sees updates.
    onChange: () => bus.publish({ type: "updates.changed" }, DEFAULT_PERSON_ID),
    ...options.updates,
  });
  activateNativeChatGpt();
  if (canMigrateCodex && !nativeActive) {
    // The CLI signs in from a separate process and publishes the tokens with a rename.
    const authDirectory = dirname(paths.chatgptAuth);
    const authFilename = basename(paths.chatgptAuth);
    try {
      mkdirSync(authDirectory, { recursive: true, mode: 0o700 });
      authWatch = watch(authDirectory, { persistent: false }, (_event, filename) => {
        if ((!filename || filename === authFilename) && activateNativeChatGpt()) {
          bus.publish({ type: "harnesses.changed" });
        }
      });
      authWatch.on("error", (error) => console.error("Staf could not watch for ChatGPT sign-in:", error));
      activateNativeChatGpt();
    } catch (error) {
      console.error("Staf could not watch for ChatGPT sign-in:", error);
    }
  }
  scheduler.start();
  push.start();
  connections.start();
  updater.start();

  const server = startHttp({
    providerSettings,
    hostname: options.hostname,
    port: options.port,
    publicUrl,
    store,
    auth,
    chat,
    scheduler,
    memory,
    secrets,
    requests,
    google,
    push,
    connections,
    agents,
    bus,
    harnesses,
    mcp,
    updater,
    allowedHosts,
    web: options.web,
    development: options.development,
  });
  serverUrl =
    normalizedBindHost === "0.0.0.0" || normalizedBindHost === "[::]"
      ? `http://127.0.0.1:${server.port}`
      : server.url.origin;
  return {
    url: server.url,
    publicUrl,
    allowedHosts,
    auth,
    chat,
    scheduler,
    memory,
    secrets,
    requests,
    google,
    gmail,
    calendar,
    push,
    connections,
    store,
    agents,
    runTokens,
    updater,
    async stop() {
      closing = true;
      authWatch?.close();
      updater.stop();
      push.stop();
      connections.stop();
      requests.cancelAll("Staf is shutting down.");
      // Stop the scheduler first, so that no tick starts a summary after the turns stop.
      await scheduler.stop();
      await chat.stopAll();
      await scheduler.idle();
      await server.stop(true);
      await Promise.all(list.map((harness) => harness.close()));
      store.close();
    },
  };
}

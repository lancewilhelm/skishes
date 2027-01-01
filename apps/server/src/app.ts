import { ComputerService, type ComputerHost } from "./computers/service.ts";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { HTMLBundle } from "bun";
import { isEndpointId, MODEL_PROVIDER_IDS } from "@skishes/protocol";
import { Agents, migrateLegacyAgentsLayout, legacyProfileLimits, migrateMemoryDefaults } from "./agents.ts";
import { SiteIcons, type SiteIconFetch } from "./site-icons.ts";
import { EmojiLibrary } from "./emoji.ts";
import { Apps } from "./apps.ts";
import { SkillInstaller } from "./skill-install.ts";
import { type SkillFetch, SkillSources } from "./skill-sources.ts";
import { SkillLibrary } from "./skills.ts";
import { AuthService } from "./auth.ts";
import { SharedHostPlaces } from "./host-places.ts";
import { effectiveAccess, migrateFullAccess, readCommandAccess } from "./command-access.ts";
import { stopBackgroundProcesses, stopBackgroundProcessesIn } from "./agent-shell.ts";
import { RunScopes } from "./run-scope.ts";
import type { AccessSubject } from "./skishes-tools.ts";
import { EventBus } from "./bus.ts";
import { ChatService, TEMPORARY_CHAT_IDLE_MS } from "./chat.ts";
import {
  isLoopbackHost,
  normalizeHostEntry,
  PASSWORD_FIRST,
  type Paths,
  resolveAllowedHosts,
  resolvePublicUrl,
} from "./config.ts";
import { ApiModelProvider } from "./harness/chatgpt/api-provider.ts";
import { ClaudeSubscription } from "./harness/chatgpt/claude-subscription.ts";
import { ChatGptLoopAdapter } from "./harness/chatgpt/adapter.ts";
import { ChatGptAuth } from "./harness/chatgpt/auth.ts";
import { ExaProvider } from "./web/exa.ts";
import { FirecrawlProvider } from "./web/firecrawl.ts";
import { LocalSearchServer } from "./web/local-search.ts";
import { LocalProvider } from "./web/local.ts";
import { hasPageBrowser, PageBrowser } from "./web/page-browser.ts";
import { pageText } from "./web/page-text.ts";
import { WebSearchConfig } from "./web/settings.ts";
import { WebSearch } from "./web/web.ts";
import { ChatGptImageGen } from "./harness/chatgpt/image-gen.ts";
import { FakeHarness } from "./harness/fake.ts";
import { moveRetiredAssignments } from "./harness/retired.ts";
import type { HarnessAdapter } from "./harness/types.ts";
import { startHttp } from "./http.ts";
import { UsageService } from "./usage.ts";
import type { FetchLike } from "@modelcontextprotocol/client";
import { createMcpTransport, createOAuthFetch, type McpTransport } from "./mcp/client.ts";
import { McpConnections } from "./mcp/connections.ts";
import { McpServer } from "./mcp/server.ts";
import { RunTokenStore } from "./mcp/tokens.ts";
import { MemoryService } from "./memory.ts";
import { ConnectionService } from "./messaging/connections.ts";
import { ModelEndpoints } from "./model-endpoints.ts";
import { ModelProviderSettings } from "./model-provider-settings.ts";
import { Calendar } from "./plugins/calendar.ts";
import { Gmail } from "./plugins/gmail.ts";
import { GoogleAccount, googleEndpoints } from "./plugins/google.ts";
import { PushService } from "./push.ts";
import { PendingRequestService, type Clock } from "./requests.ts";
import { Scheduler } from "./scheduler.ts";
import { resolveScriptRunner, type ScriptRunner } from "./script-runner.ts";
import { SecretStore } from "./secrets.ts";
import { SpeechWorker } from "./speech-setup.ts";
import { BUILD, RELEASE_KEY } from "./build.ts";
import { SERVICE_ENV } from "./service.ts";
import { SkishesTools } from "./skishes-tools.ts";
import { DEFAULT_PERSON_ID, Store } from "./store.ts";
import { hostDeviceKeys, Vaults, type DeviceKeys } from "./vault.ts";
import { Updater, type UpdaterOptions } from "./updater.ts";
import { HostLog } from "./host-log.ts";
import { HostLock } from "./host-lock.ts";
import { clearRestoredMarker, readRestoredMarker } from "./restored.ts";
import type { HostState } from "@skishes/protocol";

/** How often the sweep looks for temporary chats that were left open. */
const TEMPORARY_SWEEP_MS = 60 * 60 * 1000;

export interface AppOptions {
  paths: Paths;
  /** Where the host keeps its device key for six-digit codes. Tests pass one in a temporary folder. */
  deviceKeys?: DeviceKeys;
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
  /** Optional fetch implementation for ChatGPT image generation calls (used in tests). */
  chatgptImageFetch?: typeof fetch;
  /** Replaces the fetch that installs skills from GitHub, skills.sh, ClawHub, and other addresses (used in tests). */
  skillFetch?: SkillFetch;
  /** Replaces the requests for the icons of linked sites, for tests. */
  siteIconFetch?: SiteIconFetch;
  /** Sends ChatGPT image generation calls to this base URL instead of ChatGPT (used in tests). */
  chatgptApiBase?: string | null;
  /** Sends every Google call to this origin instead of Google, for a fake Google in checks. */
  googleApiBase?: string | null;
  /** Replaces the virtual display and Chromium of Skish computers, for tests. */
  computerHost?: ComputerHost;
  /** Sends web search and page reads to a fake Exa in checks. */
  exaTestEndpoint?: string;
  /** Sends every Discord call to this REST base instead of Discord, for a fake Discord in checks. */
  discordApiBase?: string | null;
  /** Sends every Slack call to this Web API base instead of Slack, for a fake Slack in checks. */
  slackApiBase?: string | null;
  /** The disposable verification host supplies a local MCP transport. */
  mcpTransport?: McpTransport;
  /** The fetch for MCP OAuth sign-in requests. Tests and the verification host route it to a fixture. */
  mcpOAuthFetch?: FetchLike;
  /** How often a bot may edit a streaming answer. Tests shorten it. */
  messagingEditIntervalMs?: number;
  /** Optional fetch implementation for Web Push delivery (used in tests). */
  pushFetch?: (input: string, init?: RequestInit) => Promise<Response>;
  /** How long one push delivery may take. Tests shorten it. */
  pushTimeoutMs?: number;
  /** How often the scheduler looks for due tasks. Tests shorten it. */
  schedulerTickMs?: number;
  /** How often the sweep looks for temporary chats that were left open. Tests make it short. */
  temporarySweepMs?: number;
  /** The time source for approvals that expire in scheduled runs. Tests pass a fake one. */
  approvalClock?: Clock;
  /** How long a scheduled script may run. Tests shorten it. */
  scriptTimeoutMs?: number;
  /** How scheduled scripts run. It defaults to what this platform, bubblewrap, and SKISHES_ALLOW_UNSANDBOXED_SCRIPTS allow. */
  scriptRunner?: ScriptRunner;
  /**
   * The lock on this data folder, when the caller took it already. Otherwise createApp takes
   * it, and throws `HostLockedError` when another host holds it. The app releases it on stop.
   */
  hostLock?: HostLock;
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
  push: PushService;
  skillInstaller: SkillInstaller;
  store: Store;
  agents: Agents;
  /** Private Skishes' vaults, and the passcode, recovery key, and passkeys of each. */
  vaults: Vaults;
  runTokens: RunTokenStore;
  /** Which commands belong to this host. They also name its background processes. */
  runScopes: RunScopes;
  /** The host log, which the owner reads under Settings → Logs. */
  log: HostLog;
  /** Whether this host is a restored copy that is still inactive, and the owner's switch to activate it. */
  host: HostControl;
  stop(): Promise<void>;
}

export interface HostControl {
  state(): HostState;
  /** Starts the scheduler, bots, push, and update checks of a restored copy, and forgets that it was held. */
  activate(): HostState;
}

export function createApp(options: AppOptions): App {
  mkdirSync(options.paths.home, { recursive: true, mode: 0o700 });
  // Nothing may touch the data folder's state before this host owns it, not even the recovery
  // of interrupted work, because that work may belong to a host that is still running.
  const hostLock = options.hostLock ?? HostLock.take(options.paths.home);
  try {
    return startApp(options, hostLock);
  } catch (error) {
    // A host that failed to start must not keep the folder from the next attempt in this process.
    hostLock.release();
    throw error;
  }
}

function startApp(options: AppOptions, hostLock: HostLock): App {
  const { paths } = options;
  mkdirSync(paths.people, { recursive: true, mode: 0o700 });
  mkdirSync(paths.attachments, { recursive: true, mode: 0o700 });
  migrateLegacyAgentsLayout(paths);

  const log = new HostLog(paths.home);
  // Processes that a run of this folder's last host left behind, such as after a crash, stop
  // before anything new starts. This host holds the folder's lock, so none of them is live work.
  const runScopes = new RunScopes(join(paths.home, "runs"));
  const leftovers = runScopes.sweepHost();
  if (leftovers) log.record("warn", "host", `Stopped ${leftovers} process${leftovers === 1 ? "" : "es"} that commands or scripts left running before the last stop.`);
  const scriptRunner = options.scriptRunner ?? resolveScriptRunner();
  // A restored copy starts inactive and stays so across restarts until the owner activates it,
  // because the host that it was copied from may still run the same tasks, bots, and push.
  let restoredCopy = readRestoredMarker(paths.home);
  const held = () => restoredCopy !== null;
  const store = new Store(paths.db);
  store.recoverInterrupted();
  log.hidesDetails = () => store.actsForPrivateSkish();
  if (!store.hostStepDone("memory-defaults-2026-12-10")) {
    const moved = migrateMemoryDefaults(paths.people);
    store.markHostStepDone("memory-defaults-2026-12-10");
    if (moved) log.record("info", "host", `Moved ${moved} agent${moved === 1 ? "" : "s"} to the new memory defaults.`);
  }
  if (!store.hostStepDone("shared-profile-2026-12-15")) {
    const removed = [...store.shareProfiles(legacyProfileLimits(paths.people)).values()].reduce((sum, count) => sum + count, 0);
    store.markHostStepDone("shared-profile-2026-12-15");
    if (removed) log.record("info", "host", `Joined each person's About you entries into one shared block and removed ${removed} repeated entr${removed === 1 ? "y" : "ies"}.`);
  }
  const bus = new EventBus();
  const secrets = new SecretStore(paths.secrets);
  const hostPlaces = new SharedHostPlaces(join(paths.home, "host-places.json"));
  let mcpRunner: ScriptRunner | undefined;
  const mcpTransport = options.mcpTransport ?? createMcpTransport();
  const mcpConnections = new McpConnections(store, secrets, mcpTransport, bus, {
    oauthFetch: options.mcpOAuthFetch ?? createOAuthFetch({ allowLocal: () => mcpConnections.localAllowed() }),
    getServerOrigin: () => getExternalOrigin() ?? "http://127.0.0.1:4280",
    stdio: {
      runner: () => (mcpRunner ??= options.scriptRunner ?? resolveScriptRunner()),
      access: (personId) => readCommandAccess(paths.people, personId),
      folder: (personId, connectionId) => join(paths.people, personId, "mcp", connectionId),
      skishesHome: paths.home,
      scopes: runScopes,
    },
    held: () => held(),
  });
  const chatGptAuth = new ChatGptAuth({ file: paths.chatgptAuth });
  const chatGptImageGen = new ChatGptImageGen({
    auth: chatGptAuth,
    ...(options.chatgptApiBase ? { baseUrl: options.chatgptApiBase } : {}),
    ...(options.chatgptImageFetch ? { fetch: options.chatgptImageFetch } : {}),
  });
  const providerSettings = new ModelProviderSettings(`${dirname(paths.chatgptAuth)}/providers.json`);
  const webConfig = new WebSearchConfig(`${dirname(paths.chatgptAuth)}/web-search.json`);
  try {
    webConfig.adoptExaKey(secrets);
  } catch (error) {
    // An unreadable file must not stop the host. Web search reports it when an agent uses it.
    console.error(error);
  }
  const localSearch = new LocalSearchServer({
    folder: join(paths.home, "searxng"),
    config: webConfig,
    onFailure: (message) => log.record("warn", "web search", message),
  });
  const pageBrowser = new PageBrowser();
  const web = new WebSearch({
    config: webConfig,
    local: () => localSearch.status(),
    providers: {
      local: new LocalProvider({
        searxng: () => localSearch.url(),
        text: pageText,
        browser: () => hasPageBrowser() ? (urls, signal, lan) => pageBrowser.open(urls, signal, lan) : null,
      }),
      exa: new ExaProvider({
        apiKey: () => webConfig.get("exa").apiKey ?? null,
        ...(options.exaTestEndpoint ? { testEndpoint: options.exaTestEndpoint } : {}),
      }),
      firecrawl: new FirecrawlProvider({ settings: () => webConfig.get("firecrawl") }),
    },
    lanForPerson: (personId) => {
      try {
        return readCommandAccess(paths.people, personId)?.lan ?? [];
      } catch {
        // A broken file grants nothing. Commands report the problem when they read it.
        return [];
      }
    },
    onProblem: (message) => log.record("warn", "web search", message),
  });
  const commandAccess = (personId: string) => readCommandAccess(paths.people, personId);
  const loopOptions = {
    history: store,
    commandAccess,
    runScopes,
    web,
    sandbox: scriptRunner,
  };
  /** The harness for a named API provider or an OpenAI-compatible endpoint. */
  const apiAdapter = (id: string) => new ChatGptLoopAdapter({
    ...loopOptions,
    provider: new ApiModelProvider(id, providerSettings),
  });

  const publicUrl =
    options.publicUrl !== undefined
      ? options.publicUrl
        ? resolvePublicUrl({ SKISHES_PUBLIC_URL: options.publicUrl })
        : null
      : resolvePublicUrl(process.env);
  const allowedHostSet = new Set<string>(resolveAllowedHosts(process.env));
  for (const host of [...(options.allowedHosts ?? []), ...(publicUrl ? [publicUrl] : [])]) {
    const normalized = normalizeHostEntry(host);
    if (normalized) allowedHostSet.add(normalized);
  }
  const normalizedBindHost = normalizeHostEntry(options.hostname);
  const wildcardBind = normalizedBindHost === "0.0.0.0" || normalizedBindHost === "[::]";
  if (normalizedBindHost && !isLoopbackHost(normalizedBindHost) && !wildcardBind) {
    allowedHostSet.add(normalizedBindHost);
  }
  const allowedHosts = [...allowedHostSet];

  const list =
    options.harnesses ??
    [
      new ChatGptLoopAdapter({
        ...loopOptions,
        auth: chatGptAuth,
        onStatusChange: () => bus.publish({ type: "harnesses.changed" }),
      }),
      new ChatGptLoopAdapter({
        ...loopOptions,
        subscription: new ClaudeSubscription(),
        onStatusChange: () => bus.publish({ type: "harnesses.changed" }),
      }),
      ...MODEL_PROVIDER_IDS.map(apiAdapter),
      // SKISHES_FAKE_FAIL makes every fake turn fail with that error, so a check can force a failed summary.
      ...(options.harnessOverride === "fake"
        ? [new FakeHarness({ delayMs: 40, ...(process.env.SKISHES_FAKE_FAIL ? { fail: process.env.SKISHES_FAKE_FAIL } : {}) })]
        : []),
    ];
  const harnesses = new Map(list.map((harness) => [harness.id, harness]));
  // New agents use ChatGPT, or the first provider when Skishes runs on test fakes.
  const defaultHarness = () => harnesses.has("chatgpt") ? "chatgpt" : list[0]?.id ?? "chatgpt";
  const agents = new Agents(paths.people, paths.home, defaultHarness);
  agents.useDefaultModels((personId) => {
    const saved = store.getPreferences(personId).newAgentModel;
    return saved && harnesses.has(saved.harness) ? saved : null;
  });
  const vaults = new Vaults({
    store,
    agents,
    deviceKeys: options.deviceKeys ?? hostDeviceKeys(paths.home),
    home: paths.home,
    log,
    mcp: mcpConnections,
    attachmentsDir: paths.attachments,
  });
  vaults.start(store.listPeople().map((person) => person.id));
  // Endpoints are added after the fixed providers, so the list keeps their order.
  const endpoints = new ModelEndpoints({
    settings: providerSettings,
    harnesses,
    create: apiAdapter,
    store,
    agents,
    bus,
    fallback: defaultHarness,
    resetSessions: (harness) => chat.resetSessionsForHarness(harness),
  });
  // An unreadable providers.json must not stop the host, and it leaves endpoint assignments alone.
  let endpointsLoaded = false;
  if (!options.harnesses) {
    try {
      endpoints.load();
      endpointsLoaded = true;
    } catch (error) {
      log.record("warn", "host", `Skishes could not read its model provider settings, so it loaded no endpoints. ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  // This runs before assignments move, while an agent and the default still name the same provider.
  for (const { id } of store.listPeople()) agents.settleDefaultModel(id, store.getPreferences(id).newAgentModel);
  // An endpoint that is gone, such as a "Local model" that was never set up, hands its
  // assignments to the default provider.
  moveRetiredAssignments({
    store,
    agents,
    available: new Set(harnesses.keys()),
    fallback: (harness) => endpointsLoaded && isEndpointId(harness) ? defaultHarness() : null,
  });
  agents.assignMissingAvatars();
  for (const { personId, agentIds } of migrateFullAccess(paths.people, agents)) {
    log.record(
      "warn",
      "host",
      `Moved full command access for ${personId} to each agent that had it: ${agentIds.length ? agentIds.join(", ") : "none, because networking was off for all of them"}. Review it in Settings → Access.`,
    );
  }
  /** A person's local network grants. A broken file grants nothing. */
  const lanGrants = (personId: string): readonly string[] => {
    try {
      return commandAccess(personId)?.lan ?? [];
    } catch {
      return [];
    }
  };
  /** Where an agent's commands run and what they reach, for settings and approval cards. */
  const accessFor = (agent: AccessSubject) => effectiveAccess(agent, lanGrants(agent.personId), scriptRunner);
  /** Stops what an agent left running in the background, when it loses access or goes away. */
  const stopAgentBackgroundProcesses = (personId: string, agentId: string) =>
    stopBackgroundProcessesIn(runScopes, join(paths.people, personId, "agents", agentId));
  const stopBackgroundProcessesForPerson = (personId: string) =>
    stopBackgroundProcessesIn(runScopes, join(paths.people, personId));
  const computers = new ComputerService(store, agents, options.computerHost, lanGrants);
  const speech = new SpeechWorker(options.paths.home);
  const runTokens = new RunTokenStore();
  const memory = new MemoryService(store, agents, bus, { dates: process.env.SKISHES_BENCH_MEMORY_DATES !== "0" });
  const push = new PushService({
    store,
    secrets,
    agents,
    bus,
    getPublicUrl: () => publicUrl,
    held,
    ...(options.pushFetch ? { fetchImpl: options.pushFetch } : {}),
    ...(options.pushTimeoutMs ? { timeoutMs: options.pushTimeoutMs } : {}),
  });
  const requests = new PendingRequestService(store, secrets, bus, (request, personId) => {
    void push.notifyPendingRequest(personId, request);
  }, options.approvalClock);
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
  const apps = new Apps(store, bus);
  const skills = new SkillLibrary(paths.people, join(paths.home, "trash"));
  const siteIcons = new SiteIcons(join(paths.home, "site-icons"), options.siteIconFetch);
  const skillInstaller = new SkillInstaller(skills, new SkillSources(options.skillFetch ? { fetch: options.skillFetch } : {}));
  const chat = new ChatService(
    store,
    agents,
    harnesses,
    bus,
    paths.attachments,
    options.harnessOverride ?? null,
    memory,
    requests,
    () => skishesTools,
    apps,
    log,
    skills,
  );
  vaults.isBusy = (personId, agentId) => chat.isAgentBusy(personId, agentId);
  vaults.leaveGroups = (personId, agentId) => chat.leaveGroupsOf(agentId, personId);
  vaults.onUnlocksChanged = (personId) => bus.publish({ type: "agents.changed" }, personId);
  const scheduler = new Scheduler(store, agents, chat, bus, options.harnessOverride ?? null, {
    handleScriptTool: (token, message): ReturnType<McpServer["handleMessage"]> => mcp.handleMessage(token, message),
    runTokens,
    getServerUrl: () => serverUrl,
    skishesHome: paths.home,
    held,
    scriptRunner,
    runScopes,
    ...(options.scriptTimeoutMs !== undefined ? { scriptTimeoutMs: options.scriptTimeoutMs } : {}),
  });
  const connections = new ConnectionService({
    store,
    secrets,
    agents,
    chat,
    requests,
    memory,
    bus,
    discordApiBase: options.discordApiBase ?? null,
    slackApiBase: options.slackApiBase ?? null,
    held,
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
      await stopBackgroundProcessesForPerson(personId);
    },
  });

  // Without a password, Skishes signs in every request that looks local. A proxy can make a remote
  // visitor look local, so the password comes before any setting for remote access.
  if (!auth.isAuthRequired()) {
    const refused = !isLoopbackHost(options.hostname)
      ? `Refusing to listen on ${options.hostname} without a password.`
      : allowedHosts.some((host) => !isLoopbackHost(host))
        ? `Refusing to accept requests for ${allowedHosts.filter((host) => !isLoopbackHost(host)).join(", ")} without a password.`
        : null;
    if (refused) {
      store.close();
      throw new Error(`${refused} ${PASSWORD_FIRST}`);
    }
  }

  const skishesTools = new SkishesTools({
    store,
    agents,
    apps,
    bus,
    harnesses,
    chat,
    scheduler,
    memory,
    secrets,
    requests,
    google,
    gmail,
    calendar,
    imageGen: chatGptImageGen,
    computers,
    mcpConnections,
    skills,
    accessFor,
    hostPlaces,
    skishesHome: paths.home,
    log,
  });
  const mcp = new McpServer(runTokens, skishesTools);
  const updater = new Updater({
    store,
    home: paths.home,
    build: BUILD,
    publicKey: RELEASE_KEY,
    baseUrl: process.env.SKISHES_UPDATE_BASE,
    service: process.env[SERVICE_ENV] || null,
    disabled: process.env.SKISHES_DISABLE_UPDATES === "1",
    // SIGTERM runs the same shutdown as a person stopping Skishes. The short wait lets the
    // web app read the "restarting" step first.
    restart: () => setTimeout(() => process.kill(process.pid, "SIGTERM"), 500),
    // Only the host owner (the default person) sees updates.
    onChange: () => bus.publish({ type: "updates.changed" }, DEFAULT_PERSON_ID),
    log: (level, message) => log.record(level, "updates", message),
    ...options.updates,
  });
  // No browser can still be in a temporary chat from before this start, so every one goes. Later,
  // the sweep deletes the ones that a browser left without telling Skishes. A restored copy sweeps
  // too, because a backup never holds temporary chats, so any that it has are its own.
  const sweepTemporaryChats = (idleBefore?: number) => {
    void chat.deleteTemporaryThreads(idleBefore).then((deleted) => {
      if (deleted > 0) log.record("info", "host", `Skishes deleted ${deleted} temporary ${deleted === 1 ? "chat" : "chats"} that ${deleted === 1 ? "was" : "were"} left open.`);
    });
  };
  sweepTemporaryChats();
  const temporarySweep = setInterval(
    () => sweepTemporaryChats(Date.now() - TEMPORARY_CHAT_IDLE_MS),
    options.temporarySweepMs ?? TEMPORARY_SWEEP_MS,
  );
  temporarySweep.unref?.();
  /** Deletes a Skish and everything of it. Its folder goes to Skishes' trash. */
  const deleteAgent = async (personId: string, id: string): Promise<void> => {
    connections.removeForAgent(id, personId);
    await chat.deleteThreadsOf(id, personId);
    await stopAgentBackgroundProcesses(personId, id);
    if (store.isLocked(personId, id)) vaults.forget(personId, id);
    scheduler.deleteTasksForAgent(id, personId);
    memory.deleteForAgent(id, personId);
    apps.deleteForAgent(id, personId);
    computers.stopAgent({ id, personId });
    mcpConnections.removeAgent(personId, id);
    agents.remove(id, personId);
    bus.publish({ type: "agents.changed" }, personId);
  };
  // Private Skishes from before the private space had a passcode each, which nothing opens now.
  const deleteOutdatedPrivateSkishes = async (): Promise<void> => {
    for (const { id: personId } of store.listPeople()) {
      for (const id of vaults.outdated(personId)) await deleteAgent(personId, id);
    }
  };
  // Push and bots start before the scheduler, so that they deliver the notices of missed runs.
  const startBackgroundWork = () => {
    // Threads from before each pair of agents shared one conversation are deleted once. A
    // restored copy waits, because their sessions may still belong to the original host.
    void chat.deleteOldAgentThreads().then((deleted) => {
      if (deleted > 0) log.record("info", "host", `Skishes deleted ${deleted} old ${deleted === 1 ? "thread" : "threads"} from other agents.`);
    });
    void deleteOutdatedPrivateSkishes().catch((error: unknown) => {
      log.record("error", "host", `Skishes could not delete an old private Skish: ${error instanceof Error ? error.message : String(error)}`);
    });
    push.start();
    connections.start();
    scheduler.start(options.schedulerTickMs);
    updater.start();
  };
  if (restoredCopy) {
    log.record(
      "warn",
      "host",
      "This data folder is a restored copy that is not active yet. Scheduled tasks, summary retries, bots, push " +
        "notifications, and automatic update checks stay off until the host owner activates it.",
    );
  } else {
    startBackgroundWork();
  }
  const host: HostControl = {
    state: () => ({ restoredCopy }),
    activate() {
      if (!restoredCopy) return { restoredCopy };
      // Deleting the marker first means that a crash right after activating still starts active.
      clearRestoredMarker(paths.home);
      restoredCopy = null;
      log.record("info", "host", "The host owner activated this restored copy. Scheduled tasks, bots, and notifications start now.");
      // Missed times during the inactive period are recorded once per task, as after downtime.
      startBackgroundWork();
      bus.publish({ type: "host.changed" });
      return { restoredCopy };
    },
  };

  const server = startHttp({
    providerSettings,
    endpoints,
    webSearch: web,
    localSearch,
    webConfig,
    hostname: options.hostname,
    port: options.port,
    publicUrl,
    store,
    vaults,
    deleteAgent,
    stopBackgroundProcesses: stopAgentBackgroundProcesses,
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
    apps,
    bus,
    harnesses,
    mcp,
    mcpConnections,
    computers,
    speech,
    updater,
    log,
    hostPlaces,
    usage: new UsageService({
      store,
      agents,
      home: paths.home,
      providerLabel: (harness) => harnesses.get(harness)?.label ?? (isEndpointId(harness) ? "Removed endpoint" : harness),
    }),
    host,
    skills,
    skillInstaller,
    siteIcons,
    emoji: new EmojiLibrary(store, bus),
    accessFor,
    allowedHosts,
    web: options.web,
    development: options.development,
  });
  serverUrl = wildcardBind ? `http://127.0.0.1:${server.port}` : server.url.origin;
  hostLock.setUrl(server.url.href);
  void speech.refresh();
  localSearch.resume();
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
    push,
    skillInstaller,
    store,
    agents,
    vaults,
    runTokens,
    runScopes,
    log,
    host,
    async stop() {
      clearInterval(temporarySweep);
      const searchStopped = localSearch.close();
      await mcpTransport.closeAll?.();
      updater.stop();
      push.stop();
      connections.stop();
      requests.cancelAll("Skishes is shutting down.");
      // Stop the scheduler first, so that no tick starts a summary after the turns stop.
      await scheduler.stop();
      await chat.stopAll();
      await computers.stop();
      await scheduler.idle();
      runTokens.revokeAll();
      await server.stop(true);
      await speech.stop();
      await searchStopped;
      await Promise.all(list.map((harness) => harness.close()));
      await stopBackgroundProcesses(runScopes);
      // Every command and script swept its own processes when it stopped. This catches any
      // that slipped through, while this host still holds the folder.
      runScopes.sweepHost();
      vaults.closeAll();
      store.close();
      hostLock.release();
    },
  };
}

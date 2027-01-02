import { ComputerError, type ComputerService } from "./computers/service.ts";
import {
  COMPACTION_FALLBACK_RANGE,
  COMPACTION_PERCENT_RANGE,
  CONTEXT_WINDOW_RANGE,
  isContextWindow,
  type CompactionSettingsPatch,
  type TitleSettingsPatch,
  SYSTEM_PROMPT_SECTION_LENGTH,
  type SystemPromptSettings,
  GOOGLE_SERVICES,
  MAX_THREAD_TITLE_LENGTH,
  type GoogleServiceId,
  isEndpointId,
  isFontPreference,
  isLocalSpeechVoice,
  type WebProviderId,
  isSpeechEngine,
  isVoiceInterruption,
  CONFETTI_INTENSITY,
  isAvatarGaze,
  isConfettiIntensity,
  isFollowUpMode,
  isSkillPermission,
  isWebPermission,
  type PrivateSpaceStatus,
  isPinnedAgents,
  MAX_PINNED_AGENTS,
  isUsagePeriod,
  isMemoryBlock,
  isSkishesToolId,
  NO_TASK_PREAUTHORIZATION,
  isBuiltInToolId,
  isReaction,
  isReleaseChannel,
  isPalette,
  PALETTES,
  isThemePreference,
  parseAvatar,
  type AgentMemorySettings,
  type PersonMemorySettings,
  type AgentSummary,
  type AppMcpCallResult,
  type EffectiveAccess,
  type HostAccessEntry,
  type HostAccessGrant,
  type CreateGroupRequest,
  type CreateMemoryRequest,
  type CreateScheduledTaskRequest,
  type HarnessInfo,
  type HealthInfo,
  type SkishesToolId,
  type TaskPreauthorization,
  type BuiltInTools,
  type StreamEvent,
  type UpdateMemoryRequest,
  type UpdatePreferencesRequest,
  type UpdateScheduledTaskRequest,
  type UpdateSettingsPatch,
  type UpdateThreadRequest,
  defaultModelChoice,
  describePlace,
} from "@skishes/protocol";
import { requestHeader } from "./legacy.ts";
import { closeSync, createReadStream, fstatSync, readSync } from "node:fs";
import { Readable } from "node:stream";
import type { HTMLBundle, Server } from "bun";
import {
  type Agent,
  AgentConfigError,
  type AgentEdit,
  AgentInputError,
  AgentNotFoundError,
  type Agents,
  editsModel,
  PROMPT_SECTIONS,
  promptSectionWhen,
} from "./agents.ts";
import { AppError, type Apps } from "./apps.ts";
import { GLOBE_ICON, type SiteIcons } from "./site-icons.ts";
import { EmojiError, type EmojiLibrary } from "./emoji.ts";
import { contentDisposition, isInlineMime } from "./attachments.ts";
import { AuthError, isLocalRequest, streamScope, type AuthContext, type AuthService } from "./auth.ts";
import type { EventBus } from "./bus.ts";
import { ChatError, type ChatService, MAX_MESSAGE_PAGE_SIZE } from "./chat.ts";
import { isLoopbackHost, normalizeHostEntry, VERSION } from "./config.ts";
import { fontRoutes } from "./fonts.ts";
import type { HarnessAdapter } from "./harness/types.ts";
import { McpClientError } from "./mcp/client.ts";
import { readMcpToolNames, type McpConnections } from "./mcp/connections.ts";
import { McpAuthError, type McpServer } from "./mcp/server.ts";
import type { RunContext } from "./mcp/tokens.ts";
import type { MemoryBackend } from "./memory.ts";
import type { ConnectionService } from "./messaging/connections.ts";
import type { ModelEndpoints } from "./model-endpoints.ts";
import type { LocalSearchServer } from "./web/local-search.ts";
import { isWebProviderId, type WebSearchConfig } from "./web/settings.ts";
import type { WebSearch } from "./web/web.ts";
import { isModelProviderId, ModelProviderInputError, type ModelProviderSettings } from "./model-provider-settings.ts";
import { openRealFile } from "./pinned-fs.ts";
import type { GoogleAccount } from "./plugins/google.ts";
import type { PushService } from "./push.ts";
import { pwaRoutes } from "./pwa.ts";
import type { PendingRequestService } from "./requests.ts";
import type { Scheduler } from "./scheduler.ts";
import { SecretError, type SecretStore } from "./secrets.ts";
import type { SpeechWorker } from "./speech-setup.ts";
import { MCP_UNKNOWN_OUTCOMES, mcpOutcomeKey, type Store, vaultKey, VaultLockedError } from "./store.ts";
import { PasscodeError, type Vaults } from "./vault.ts";
import { MAX_KEEP_BACKUPS } from "./update-backups.ts";
import { UpdateError, type Updater } from "./updater.ts";
import type { SharedHostPlaces } from "./host-places.ts";
import type { HostLog } from "./host-log.ts";
import type { UsageService } from "./usage.ts";
import type { AccessSubject } from "./skishes-tools.ts";
import type { HostControl } from "./app.ts";
import type { SkillInstaller } from "./skill-install.ts";
import { SkillError, type SkillLibrary, type SkillUpload } from "./skills.ts";
import { localVoice, voiceCapture } from "./voice.ts";
import { webRoutes } from "./web-assets.ts";
import { VaultFiles } from "./vault-files.ts";
import { listWorkspaceFolder, removeWorkspaceFile, resolveWorkspaceFile, searchWorkspace, WorkspacePathError } from "./workspace-files.ts";

interface HttpOptions {
  vaults: Vaults;
  /** Deletes a Skish and everything of it. */
  deleteAgent: (personId: string, agentId: string) => Promise<void>;
  /** Stops an agent's background processes now, because it lost access that they may still use. */
  stopBackgroundProcesses: (personId: string, agentId: string) => Promise<void>;
  providerSettings: ModelProviderSettings;
  endpoints: ModelEndpoints;
  webSearch: WebSearch;
  webConfig: WebSearchConfig;
  localSearch: LocalSearchServer;
  hostname: string;
  port: number;
  /** Optional canonical external origin (such as https://mac-mini.tail12345.ts.net). */
  publicUrl?: string | null;
  store: Store;
  auth: AuthService;
  chat: ChatService;
  scheduler: Scheduler;
  memory: MemoryBackend;
  secrets: SecretStore;
  requests: PendingRequestService;
  google: GoogleAccount;
  push: PushService;
  connections: ConnectionService;
  agents: Agents;
  apps: Apps;
  bus: EventBus;
  harnesses: Map<string, HarnessAdapter>;
  mcp?: McpServer;
  mcpConnections: McpConnections;
  updater: Updater;
  log: HostLog;
  /** The private places that the host owner allowed for all of their agents that ask. */
  hostPlaces: SharedHostPlaces;
  /** Settings → Usage, for the host owner. */
  usage: UsageService;
  /** Whether this host is a restored copy that is still inactive, and the switch to activate it. */
  host: HostControl;
  skills: SkillLibrary;
  skillInstaller: SkillInstaller;
  siteIcons: SiteIcons;
  emoji: EmojiLibrary;
  /** Where an agent's commands run and what they reach. */
  accessFor: (agent: AccessSubject) => EffectiveAccess;
  computers: ComputerService;
  speech: SpeechWorker;
  /** Additional Host headers allowed besides loopback (for private reverse proxies such as Tailscale Serve). */
  allowedHosts?: string[];
  /** The web app. Tests can leave it out. */
  web?: HTMLBundle;
  development?: boolean;
}

const PING_MS = 15_000;
/** A shared browser must not keep one person's files for the next person who uses it. */
const PRIVATE_FILE_CACHE = "private, no-store";
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const VOICE_CALL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/**
 * HTML runs as a widget in an opaque origin: inline code and data only, no network, no forms. It
 * can open another website in a new tab, which is an ordinary tab outside the sandbox.
 */
const WIDGET_CSP =
  "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
  "img-src data: blob:; font-src data:; media-src data: blob:; form-action 'none'; base-uri 'none'";
/**
 * The widget policy, widened to the origins that the person allowed for one app. Nothing else
 * changes: the page keeps its opaque origin, so its requests never carry Skishes' cookies, and
 * there is no 'self', which would let it reach Skishes.
 */
function appCsp(origins: readonly string[]): string {
  if (!origins.length) return WIDGET_CSP;
  const list = origins.join(" ");
  return `${WIDGET_CSP.replace("img-src data: blob:", `img-src data: blob: ${list}`)}; connect-src ${list}`;
}
/** The policy of a page that may not leave its frame or open a tab. `default-src` covers `frame-src`, and `base-uri` allows `SEALED_BASE`. */
const sealedCsp = (csp: string) => csp.replace(" allow-popups allow-popups-to-escape-sandbox", "").replace("base-uri 'none'", "base-uri about:");
/** Keeps `#part` links inside a sealed page. Otherwise they would point at the page around it. */
const SEALED_BASE = '<base href="about:srcdoc">';
/**
 * Skishes' colors as `--skishes-*` variables, plus defaults that let a page sit on the reply
 * without a frame of its own. `:where` gives the rules no specificity, so the page's own
 * styles always win. `color-scheme` keeps the frame transparent in both themes, and inside
 * the frame `prefers-color-scheme` follows Skishes' theme. Keep the values in step with
 * `apps/web/src/styles.css`.
 */
const WIDGET_THEME_STYLE =
  "<style>:where(:root){color-scheme:light dark;" +
  "--skishes-bg:#f7f7f5;--skishes-surface:#fff;--skishes-text:#1b1b1a;--skishes-muted:#6d6d69;--skishes-line:#e2e2de;--skishes-accent:#1b1b1a;--skishes-link:#2457c5;" +
  "--skishes-font:ui-sans-serif,-apple-system,BlinkMacSystemFont,\"Segoe UI\",Inter,system-ui,sans-serif;" +
  "color:var(--skishes-text);font-family:var(--skishes-font);" +
  // Pages written before Staf became Skishes use the old names.
  "--staf-bg:var(--skishes-bg);--staf-surface:var(--skishes-surface);--staf-text:var(--skishes-text);--staf-muted:var(--skishes-muted);" +
  "--staf-line:var(--skishes-line);--staf-accent:var(--skishes-accent);--staf-link:var(--skishes-link);--staf-font:var(--skishes-font)}" +
  "@media (prefers-color-scheme:dark){:where(:root){" +
  "--skishes-bg:#101010;--skishes-surface:#1a1a1a;--skishes-text:#ececea;--skishes-muted:#a3a39f;--skishes-line:#2c2c2b;--skishes-accent:#ececea;--skishes-link:#8ab4ff}}</style>";
/**
 * Reports the page height to the frame that embeds it, so the frame fits its content, and
 * reports when the pointer enters or leaves the page. Browsers that run the frame in its
 * own process do not mark the frame as hovered in the embedding page, so the web app
 * uses these reports to show the widget's buttons.
 */
const WIDGET_SCRIPT =
  "<script>(()=>{const root=document.documentElement;" +
  "const post=()=>parent.postMessage({type:\"skishes:widget-height\",height:Math.ceil(root.getBoundingClientRect().height)},\"*\");" +
  "addEventListener(\"load\",post);new ResizeObserver(post).observe(root);" +
  "let inside=false;const point=(next)=>{if(next===inside)return;inside=next;parent.postMessage({type:\"skishes:widget-pointer\",inside},\"*\");};" +
  "document.addEventListener(\"mouseover\",()=>point(true));" +
  "document.addEventListener(\"mouseout\",(e)=>{if(!e.relatedTarget)point(false);});})();</script>";
/**
 * Opens a page's links to other websites in a new tab, because many sites refuse to load in a
 * frame. It sets the link's target before the page's own click handlers run, so a page can still
 * handle the click itself. A sealed page does not get it, because it cannot open a tab.
 */
const OUTSIDE_LINKS_SCRIPT =
  "<script>addEventListener(\"click\",(event)=>{" +
  "const link=event.composedPath().find((node)=>node instanceof Element&&node.matches(\"a[href],area[href]\"));" +
  "if(!link||!/^https?:$/.test(link.protocol)||link.origin===location.origin)return;" +
  "link.target=\"_blank\";link.rel=\"noopener noreferrer\";},true);</script>";

/**
 * The doctype at the start of a page, after any whitespace and comments, or the empty start
 * of a page without one. A comment cannot contain "-->", so each one matches in one way only.
 */
const LEADING_DOCTYPE = /^(?:\uFEFF?(?:\s|<!--(?:(?!-->)[\s\S])*-->)*<!doctype[^>]*>)?/i;
/** A bridge token, which the web app makes at random for each load of an app's frame. */
const BRIDGE_TOKEN = /^[A-Za-z0-9_-]{16,64}$/;
/** How many loads of app pages can call MCP tools. The oldest load goes first. */
const MAX_APP_LOADS = 1_000;
/** How many MCP calls of one tool can wait for the one before them. */
const MAX_WAITING_APP_CALLS = 16;

/** The app that one load of a page belongs to, and the session that loaded it. */
interface AppLoad {
  session: string;
  personId: string;
  agentId: string;
  slug: string;
}

/** The well-formed bridge token in a page's address, or null. */
function bridgeTokenOf(req: Request): string | null {
  const param = new URL(req.url).searchParams.get("bridge");
  return param !== null && BRIDGE_TOKEN.test(param) ? param : null;
}

/**
 * `window.skishes.records` and `window.skishes.callMcp` for an app's page that the web app loaded with `?bridge=<token>`.
 * The bridge sends the token to the web app with one end of a new message channel, and every
 * call, answer, and change notice then uses that channel. The web app makes a new token for
 * each load and accepts it once, so a page that the frame goes to next cannot reach the
 * records, even when it is given the token. Without a well-formed token, or outside a frame,
 * every call fails.
 */
function appBridgeScript(req: Request): string {
  const token = bridgeTokenOf(req);
  return (
    `<script>(()=>{const token=${JSON.stringify(token)};let next=0,port=null;const pending=new Map(),listeners=new Set();` +
    "if(token&&parent!==window){const channel=new MessageChannel();port=channel.port1;" +
    "port.onmessage=(event)=>{const m=event.data;if(!m||typeof m!==\"object\")return;" +
    "if(m.type===\"skishes:records-result\"||m.type===\"skishes:mcp-result\"){const p=pending.get(m.requestId);if(!p)return;pending.delete(m.requestId);" +
    "if(m.ok)p.resolve(m.result);else p.reject(new Error(String(m.error)));}" +
    "else if(m.type===\"skishes:records-changed\"&&typeof m.collection===\"string\"){for(const listener of listeners){try{listener(m.collection)}catch(error){console.error(error)}}}};" +
    "parent.postMessage({type:\"skishes:bridge\",token},\"*\",[channel.port2]);}" +
    "const send=(message)=>new Promise((resolve,reject)=>{" +
    "if(!port)return reject(new Error(\"Open this page in Skishes to use its data.\"));" +
    "const requestId=++next;port.postMessage({...message,requestId});pending.set(requestId,{resolve,reject});});" +
    "const call=(op,collection,id,data)=>send({type:\"skishes:records\",op,collection,id,data});" +
    "window.skishes={records:{list:(collection)=>call(\"list\",collection)," +
    "put:(collection,data,id)=>call(\"put\",collection,id,data)," +
    "delete:(collection,id)=>call(\"delete\",collection,id).then(()=>{})," +
    "onChange:(listener)=>{listeners.add(listener);return()=>listeners.delete(listener)}}," +
    "callMcp:(alias,args={})=>send({type:\"skishes:mcp\",alias,args})};window.staf=window.skishes;})();</script>"
  );
}

export function startHttp(options: HttpOptions): Server<undefined> {
  const { chat, bus } = options;
  const allowedHosts = new Set<string>(LOCAL_HOSTS);
  for (const host of options.allowedHosts ?? []) {
    const clean = normalizeHostEntry(host);
    if (clean) allowedHosts.add(clean);
  }

  const handleErrors = async (run: () => Response | Promise<Response>): Promise<Response> => {
    try {
      return await run();
    } catch (error) {
      if (
        error instanceof AuthError || error instanceof ChatError || error instanceof SecretError || error instanceof AppError ||
        error instanceof ComputerError || error instanceof SkillError || error instanceof UpdateError || error instanceof EmojiError
      ) {
        return json({ error: error.message }, error.status);
      }
      if (error instanceof AgentNotFoundError) return json({ error: error.message }, 404);
      if (error instanceof VaultLockedError) return json({ error: error.message, locked: true }, 423);
      if (error instanceof PasscodeError) {
        return error.retryAt ? json({ error: error.message, retryAt: error.retryAt }, 429) : json({ error: error.message }, 400);
      }
      if (error instanceof McpClientError) return json({ error: error.message }, error.status === 401 ? 422 : error.status);
      if (error instanceof AgentInputError || error instanceof AgentConfigError || error instanceof ModelProviderInputError) {
        return json({ error: error.message }, 400);
      }
      if (error instanceof SyntaxError) return json({ error: "The request body is not valid JSON." }, 400);
      console.error(error);
      return json({ error: "Something went wrong in Skishes." }, 500);
    }
  };

  // A request without a session reads no private Skish's vault. One with a session reads those that it unlocked.
  const noVaults = { session: null, vaults: new Set<string>() };
  const publicApi = (handler: (req: Bun.BunRequest, server: Server<undefined>) => Response | Promise<Response>) =>
    async (req: Bun.BunRequest, server: Server<undefined>): Promise<Response> => {
      const rejected = checkRequest(req, allowedHosts, options.auth);
      if (rejected) return rejected;
      return options.store.asViewer(noVaults, () => handleErrors(() => handler(req, server)));
    };

  const api = (
    handler: (req: Bun.BunRequest, server: Server<undefined>, ctx: AuthContext) => Response | Promise<Response>,
  ) =>
    publicApi((req, server) => {
      const ctx = options.auth.authenticate(req);
      if (!ctx) return json({ error: "Sign in to continue." }, 401);
      const expected = requestHeader(req.headers, "x-skishes-session");
      if (expected !== null && expected !== streamScope(ctx)) return json({ error: "Session changed." }, 401);
      const session = streamScope(ctx);
      return options.store.asViewer({ session, vaults: options.vaults.unlockedBy(session) }, () => handler(req, server, ctx));
    });

  /** The loads of current app pages, by bridge token. A restart forgets them, and the page loads again. */
  const appLoads = new Map<string, AppLoad>();
  const rememberAppLoad = (req: Request, load: AppLoad) => {
    const token = bridgeTokenOf(req);
    if (!token) return;
    appLoads.delete(token);
    appLoads.set(token, load);
    if (appLoads.size > MAX_APP_LOADS) appLoads.delete(appLoads.keys().next().value!);
  };

  /** The address of Skishes itself, under any of the names that it answers to. */
  const isOwnAddress = (req: Request, server: Server<undefined>) => (url: URL): boolean => {
    const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
    // A proxy can end TLS without saying so, so the request's own host counts under either scheme.
    if (url.host === req.headers.get("host")?.trim().toLowerCase()) return true;
    return url.origin === URL.parse(requestOrigin(req))?.origin ||
      (!!options.publicUrl && url.origin === URL.parse(options.publicUrl)?.origin) ||
      (port === server.port && (isLoopbackHost(url.hostname) || allowedHosts.has(url.hostname)));
  };

  /**
   * An app page's MCP call runs as the agent in the person's feed, so that the person's MCP
   * switches and the agent's grants apply as they do there.
   */
  const appMcpRun = (agent: Agent, personId: string): RunContext => ({
    personId,
    agentId: agent.id,
    agentName: agent.name,
    threadId: chat.getFeed(agent.id, personId).thread.id,
    messageId: "",
    trigger: "chat",
    taskId: null,
  });

  /** Whether a call of this tool in any of the agent's conversations got no answer, so that it may have run. */
  const hasUnknownOutcome = (run: RunContext, alias: string): boolean => {
    if (options.store.mcpUnknownOutcome(mcpOutcomeKey(run.personId, run.threadId, alias))) return true;
    const saved = JSON.parse(options.store.hostSetting(MCP_UNKNOWN_OUTCOMES) ?? "[]") as Array<[key: string, args: string]>;
    return saved.some(([key]) => {
      const [personId, threadId, tool] = key.split(":");
      if (personId !== run.personId || tool !== alias) return false;
      // The person can no longer settle a call from a conversation that is gone.
      const thread = options.store.getThread(threadId!);
      return thread !== null && (thread.agentId === run.agentId || thread.memberIds?.includes(run.agentId) === true);
    });
  };

  /**
   * Runs an MCP tool for an app's page. The page cannot ask the person, so it gets only tools that
   * the person allowed for this page and that the agent may run without asking, and never a tool
   * whose earlier call may have run without an answer.
   */
  const callAppMcp = async (agent: Agent, slug: string, ctx: AuthContext, body: Record<string, unknown>): Promise<AppMcpCallResult> => {
    const { token, alias, args } = body;
    const load = typeof token === "string" ? appLoads.get(token) : undefined;
    if (!load || load.session !== streamScope(ctx) || load.personId !== ctx.person.id || load.agentId !== agent.id || load.slug !== slug) {
      throw new ChatError(403, "This page's load is out of date. Reload the page.");
    }
    if (typeof alias !== "string") throw new ChatError(400, "Name the MCP tool by its alias.");
    if (!isRecord(args)) throw new ChatError(400, "The arguments of an MCP call must be a JSON object.");
    const run = appMcpRun(agent, ctx.person.id);
    const checkAccess = () => {
      if (!options.apps.permissions(agent, slug).allowedMcpTools.includes(alias)) {
        throw new ChatError(403, "You have not allowed this page to use that MCP tool.");
      }
      const prepared = options.mcpConnections.prepareCall(run, alias);
      if (!prepared.alwaysAllowed) {
        throw new ChatError(403, `${prepared.tool.name} asks for approval before each call, so a page cannot use it.`);
      }
      if (hasUnknownOutcome(run, alias)) {
        throw new ChatError(403, `An earlier call of ${prepared.tool.name} may have run without an answer, so a page cannot use it. Ask ${agent.name} to run it in that conversation, or in the feed if a page made the call, where you can approve it.`);
      }
      return prepared;
    };
    // The call goes on when the page closes, because stopping it would leave its outcome unknown.
    // The person can take access away while the call waits or connects, so it is checked again before each send.
    const result = await options.mcpConnections.invoke(run, checkAccess(), args, { checkAccess, maxWaiting: MAX_WAITING_APP_CALLS });
    return { isError: result.isError, data: result.data, ...(result.attachments?.length ? { omittedFiles: result.attachments.length } : {}) };
  };

  // Callers that ask while a harness is already being checked share that check.
  const probes = new Map<string, Promise<HarnessInfo>>();
  const probeHarness = (harness: HarnessAdapter): Promise<HarnessInfo> => {
    let probe = probes.get(harness.id);
    if (!probe) {
      probe = harness
        .status()
        .then((info) => (harness.complete ? { ...info, writesTitles: true } : info))
        .finally(() => probes.delete(harness.id));
      probes.set(harness.id, probe);
    }
    return probe;
  };

  /** Host-wide settings require the owner. */
  const ownerApi = (
    handler: (req: Bun.BunRequest, server: Server<undefined>, ctx: AuthContext) => Response | Promise<Response>,
  ) =>
    api((req, server, ctx) => {
      if (ctx.person.role !== "owner") throw new AuthError(403, "Only the host owner can change these settings.");
      return handler(req, server, ctx);
    });

  const voiceApi = (operation: Parameters<typeof localVoice>[1]) => api((req, server, ctx) => {
    server.timeout(req, 90);
    return localVoice(req, operation, options.store.getPreferences(ctx.person.id), options.speech);
  });

  /** Approves, rejects, or cancels a pending request, with the person's optional note. */
  const answerRequest = (action: "approve" | "reject" | "cancel") => api(async (req, _server, ctx) => {
    const body = await readJson(req);
    const note = typeof body.note === "string" ? body.note : undefined;
    if (action === "approve") {
      if (body.always !== undefined && typeof body.always !== "string") throw new ChatError(400, "always must be the ID of one of the request's options.");
      return json(options.requests.approve(req.params.id!, note, ctx.person.id, body.always));
    }
    return json(options.requests[action](req.params.id!, note, ctx.person.id));
  });

  /** A route that answers 204 No Content once `run` finishes. */
  const noContentApi = (run: (req: Bun.BunRequest, ctx: AuthContext) => unknown) =>
    api(async (req, _server, ctx) => {
      await run(req, ctx);
      return new Response(null, { status: 204 });
    });

  const routes: Record<string, unknown> = {
    "/api/health": {
      GET: publicApi(() => json({ version: VERSION } satisfies HealthInfo)),
    },
    "/api/voice": { GET: voiceApi("health") },
    "/api/voice/transcribe": { POST: voiceApi("transcribe") },
    "/api/voice/speak": { POST: voiceApi("speak") },
    "/api/settings/labs/speech": {
      GET: api(async () => json(await options.speech.status())),
    },
    "/api/settings/labs/speech/install": {
      POST: ownerApi(async (req) => {
        const { engine, device } = await readJson(req);
        if (!isSpeechEngine(engine)) throw new ChatError(400, "Unknown voice model.");
        return json(await options.speech.install(engine, device));
      }),
    },
    "/api/settings/labs/speech/uninstall": {
      POST: ownerApi(async (req, server) => {
        server.timeout(req, 90);
        const { engine } = await readJson(req);
        if (!isSpeechEngine(engine)) throw new ChatError(400, "Unknown voice model.");
        return json(await options.speech.uninstall(engine));
      }),
    },
    "/voice-capture.js": { GET: publicApi(voiceCapture) },
    "/api/harnesses": {
      GET: api(async (_req, _server, ctx) => {
        const list = await Promise.all([...options.harnesses.values()].map(probeHarness));
        // The provider account belongs to the host owner, so other people see readiness only.
        return json(ctx.person.role === "owner" ? list : list.map(({ account: _account, configuration: _configuration, ...rest }) => rest));
      }),
    },
    "/api/host": {
      GET: api(() => json(options.host.state())),
    },
    "/api/host/activate": {
      POST: ownerApi(() => json(options.host.activate())),
    },
    "/api/updates": {
      GET: ownerApi(() => json(options.updater.status())),
      PATCH: ownerApi(async (req) => json(options.updater.saveSettings(readUpdateSettings(await readJson(req))))),
    },
    "/api/settings/labs/computers": {
      GET: ownerApi(() => json(options.computers.lab())),
      PATCH: ownerApi(async (req) => json(options.computers.setLab(readEnabled(await readJson(req))))),
    },
    "/api/settings/labs/computers/install": {
      POST: ownerApi(async (req) => {
        const { password } = await readJson(req);
        if (password !== undefined && (typeof password !== "string" || !password || password.length > 1_000 || /[\r\n\0]/.test(password))) {
          throw new ComputerError(400, "Enter the password on one line.");
        }
        return json(options.computers.install(password));
      }),
    },
    "/api/agents/:id/computer": {
      GET: api((req, _server, ctx) => json(options.computers.status(ownAgent(req.params.id!, ctx)))),
      PATCH: api(async (req, _server, ctx) => {
        const enabled = readEnabled(await readJson(req));
        const next = options.computers.setAgent(ownAgent(req.params.id!, ctx), enabled);
        bus.publish({ type: "agents.changed" }, ctx.person.id);
        return json(next);
      }),
      DELETE: api(async (req, _server, ctx) => json(await options.computers.clear(ownAgent(req.params.id!, ctx)))),
    },
    "/api/agents/:id/computer/control": {
      POST: api(async (req, _server, ctx) => {
        const { control } = await readJson(req);
        if (typeof control !== "boolean") throw new ComputerError(400, "Say whether to take control.");
        const agent = ownAgent(req.params.id!, ctx);
        return json(await (control ? options.computers.takeControl(agent) : options.computers.releaseControl(agent)));
      }),
    },
    "/api/agents/:id/computer/input": {
      POST: api(async (req, _server, ctx) => json(await options.computers.input(ownAgent(req.params.id!, ctx), (await readJson(req)).events))),
    },
    "/api/agents/:id/computer/frame": {
      GET: api((req, _server, ctx) => {
        if (requestHeader(req.headers, "x-skishes-client") === null) throw new ComputerError(403, "Open the viewer in Skishes.");
        return options.computers.frame(ownAgent(req.params.id!, ctx), req.signal);
      }),
    },
    "/api/settings/compaction": {
      GET: ownerApi(() => json(options.store.getCompactionSettings())),
      PATCH: ownerApi(async (req) => {
        const next = { ...options.store.getCompactionSettings(), ...readCompactionSettings(await readJson(req)) };
        options.store.saveCompactionSettings(next);
        return json(next);
      }),
    },
    "/api/settings/system-prompt": {
      GET: ownerApi(() => json(systemPromptSettings())),
      PATCH: ownerApi(async (req) => {
        const patch = readSystemPromptPatch(await readJson(req));
        const next: Record<string, string> = { ...options.store.getSystemPromptOverrides() };
        for (const [id, { text, defaultText }] of Object.entries(patch)) {
          // Saving the default text is the same as a reset, so a later Skishes update can change it.
          if (text === null || text.trim() === defaultText) delete next[id];
          else next[id] = text.trim();
        }
        options.store.saveSystemPromptOverrides(next);
        return json(systemPromptSettings());
      }),
    },
    "/api/settings/system-prompt/preview/:agentId": {
      GET: ownerApi((req, _server, ctx) => json({ text: options.chat.baseInstructions(ownAgent(req.params.agentId!, ctx)) })),
    },
    "/api/settings/titles": {
      GET: ownerApi(() => json(options.store.getTitleSettings())),
      PATCH: ownerApi(async (req) => {
        const next = { ...options.store.getTitleSettings(), ...readTitleSettings(await readJson(req)) };
        if (next.harness === null) next.model = null;
        else if (!options.harnesses.get(next.harness)?.complete) {
          throw new ChatError(400, `There is no provider "${next.harness}" that can write titles.`);
        }
        options.store.saveTitleSettings(next);
        return json(next);
      }),
    },
    "/api/logs": {
      GET: ownerApi((req) => {
        const params = new URL(req.url).searchParams;
        const limit = Number(params.get("limit"));
        return json(options.log.list({
          filter: params.get("filter") === "problems" ? "problems" : "all",
          ...(Number.isInteger(limit) && limit > 0 ? { limit } : {}),
        }));
      }),
    },
    "/api/usage": {
      GET: ownerApi((req, _server, ctx) => {
        const period = new URL(req.url).searchParams.get("period") ?? "7d";
        if (!isUsagePeriod(period)) throw new ChatError(400, "period must be 24h, 7d, or 30d.");
        return json(options.usage.report(ctx.person.id, period));
      }),
    },
    "/api/usage/storage": {
      GET: ownerApi(async (req) => {
        const fresh = new URL(req.url).searchParams.get("fresh") === "1";
        return json(await options.usage.storageReport({ fresh }));
      }),
    },
    "/api/updates/check": {
      POST: ownerApi(async () => json(await options.updater.check())),
    },
    "/api/updates/backups": {
      GET: ownerApi(async () => json(await options.updater.backups())),
    },
    "/api/updates/backups/prune": {
      POST: ownerApi(async (req) => {
        const body = await readJson(req);
        return json(await options.updater.pruneBackups(body.keep === undefined ? undefined : readBackupCount(body.keep, 1, "keep")));
      }),
    },
    "/api/updates/apply": {
      // The install continues after this answer. The web app and the CLI read its progress.
      POST: ownerApi(async (req) => {
        const body = await readJson(req);
        void options.updater.apply({ allowOlder: body.allowOlder === true });
        return json(options.updater.status(), 202);
      }),
    },
    "/api/auth/status": {
      GET: publicApi((req) => json(options.auth.getStatus(req))),
    },
    "/api/auth/login": {
      POST: publicApi(async (req) => {
        const body = await readJson(req);
        const username = typeof body.username === "string" ? body.username : "";
        const password = typeof body.password === "string" ? body.password : "";
        const mode = body.mode === "cli" ? "cli" : "browser";
        const label = typeof body.label === "string" ? body.label : undefined;
        const result = await options.auth.login({ username, password, mode, label });
        if (result.mode === "cli") {
          return json({ person: result.person, token: result.token });
        }
        return json(
          { person: result.person },
          200,
          { "set-cookie": options.auth.replaceBrowserSession(result.token, req) },
        );
      }),
    },
    "/api/auth/logout": {
      POST: publicApi((req) => {
        const ctx = options.auth.authenticate(req);
        const expected = requestHeader(req.headers, "x-skishes-session");
        if (ctx && expected !== null && expected !== streamScope(ctx)) return json({ error: "Session changed." }, 401);
        if (ctx?.sessionId) options.auth.logout(ctx.sessionId);
        if (ctx) options.vaults.endSession(streamScope(ctx));
        return new Response(null, {
          status: 204,
          headers: { "set-cookie": options.auth.buildClearSessionCookie(req) },
        });
      }),
    },
    "/api/auth/me": {
      PATCH: api(async (req, _server, ctx) => {
        const body = await readJson(req);
        const result = await options.auth.updateAccount(
          ctx.person.id,
          pickFields(body, { name: "string", username: "string", currentPassword: "string", newPassword: "string" }),
          ctx.sessionId,
        );
        return json(
          result.person,
          200,
          result.newSessionToken
            ? { "set-cookie": options.auth.replaceBrowserSession(result.newSessionToken, req) }
            : undefined,
        );
      }),
    },
    "/api/auth/invite/:token": {
      GET: publicApi((req) => json(options.auth.getInviteInfo(req.params.token!))),
      POST: publicApi(async (req) => {
        const body = await readJson(req);
        const password = typeof body.password === "string" ? body.password : "";
        const name = typeof body.name === "string" ? body.name : undefined;
        const result = await options.auth.acceptInvite(req.params.token!, { password, name });
        return json(
          { person: result.person },
          200,
          { "set-cookie": options.auth.replaceBrowserSession(result.token, req) },
        );
      }),
    },
    "/api/host-access": {
      GET: ownerApi((_req, _server, ctx) => json(options.auth.listPeople(ctx.person).flatMap((person) => hostAccessEntries(person)))),
    },
    "/api/host-access/:personId/:agentId": {
      PUT: ownerApi(async (req, _server, ctx) => {
        // Like command networking, this needs a signed-in owner, not just a local request.
        if (ctx.sessionId === null) throw new AuthError(403, "Sign in as the host owner to change host access.");
        const body = await readJson(req);
        const { level, protectSkishes = true, allowed } = body as { level?: unknown; protectSkishes?: unknown; allowed?: unknown };
        if (level !== "none" && level !== "ask" && level !== "full") throw new ChatError(400, 'level must be "none", "ask", or "full".');
        if (typeof protectSkishes !== "boolean") throw new ChatError(400, "protectSkishes must be true or false.");
        if (allowed !== undefined && !isPlaceList(allowed)) throw new ChatError(400, "allowed must be a list of places.");
        const person = options.auth.listPeople(ctx.person).find((item) => item.id === req.params.personId);
        const agent = person ? options.agents.get(req.params.agentId!, person.id) : null;
        if (!person || !agent) throw new ChatError(404, "There is no such agent.");
        let updated = agent;
        const before = agent.hostAccess;
        // Only an approval in chat adds a place, so this keeps the ones that both lists have.
        const kept = before?.level === "ask" ? before.allowed.filter((place) => allowed === undefined || allowed.includes(place)) : [];
        const next: HostAccessGrant | null = level === "none" ? null : {
          source: "owner" as const,
          grantedAt: before?.level === level ? before.grantedAt : new Date().toISOString(),
          level,
          protectSkishes: level === "ask" || protectSkishes,
          allowed: level === "ask" ? kept : [],
        };
        if (before?.level !== next?.level || before?.protectSkishes !== next?.protectSkishes || before?.allowed.length !== next?.allowed.length) {
          updated = options.agents.setHostAccess(agent.id, next, person.id);
          options.log.record(
            next ? "warn" : "info",
            "host",
            !next
              ? `The host owner moved ${agent.name}'s commands (${person.name}) back into the sandbox. It applies from the agent's next answer.`
              : `The host owner changed ${agent.name}'s host access (${person.name}). ` +
                (next.level === "ask"
                  ? `Its commands run on the host and ask before they open private places${next.allowed.length ? `, except ${next.allowed.map(describePlace).join(", ")}` : ""}.`
                  : `Its commands run on the host with everything that the host user can reach${next.protectSkishes ? ", except Skishes' own data" : ", including Skishes' own data"}.`) +
                " It applies from the agent's next answer.",
          );
          bus.publish({ type: "agents.changed" }, person.id);
          if (person.id !== ctx.person.id) bus.publish({ type: "agents.changed" }, ctx.person.id);
          await options.stopBackgroundProcesses(person.id, agent.id);
        }
        return json(hostAccessEntry(person, updated));
      }),
    },
    "/api/host-access/:personId/:agentId/missing-folders": {
      DELETE: noContentApi(async (req, ctx) => {
        if (ctx.person.role !== "owner" || ctx.sessionId === null) throw new AuthError(403, "Sign in as the host owner to change host access.");
        const { path, access } = await readJson(req);
        if (typeof path !== "string" || (access !== "writable" && access !== "read-only")) {
          throw new ChatError(400, 'path must be a folder, and access must be "writable" or "read-only".');
        }
        const person = options.auth.listPeople(ctx.person).find((item) => item.id === req.params.personId);
        if (!person) throw new ChatError(404, "There is no such agent.");
        const agent = options.agents.removeMissingFolder(req.params.agentId!, { path, access }, person.id);
        options.log.record("info", "host", `The host owner removed the missing folder ${path} from ${agent.name}'s folders (${person.name}).`);
        bus.publish({ type: "agents.changed" }, person.id);
        if (person.id !== ctx.person.id) bus.publish({ type: "agents.changed" }, ctx.person.id);
        await options.stopBackgroundProcesses(person.id, agent.id);
      }),
    },
    "/api/host-places": {
      GET: ownerApi(() => json({ allowed: options.hostPlaces.list() })),
      PUT: ownerApi(async (req, _server, ctx) => {
        if (ctx.sessionId === null) throw new AuthError(403, "Sign in as the host owner to change host access.");
        const { allowed } = await readJson(req);
        if (!isPlaceList(allowed)) throw new ChatError(400, "allowed must be a list of places.");
        const before = options.hostPlaces.list();
        options.hostPlaces.save(before.filter((place) => allowed.includes(place)));
        const removed = before.filter((place) => !allowed.includes(place));
        if (removed.length) {
          options.log.record("info", "host", `The host owner stopped allowing ${removed.map(describePlace).join(", ")} for all Skishes.`);
          // The shared places open only for the owner's agents that ask.
          await Promise.all(options.agents.list(ctx.person.id)
            .filter((agent) => agent.hostAccess?.level === "ask")
            .map((agent) => options.stopBackgroundProcesses(ctx.person.id, agent.id)));
        }
        return json({ allowed: options.hostPlaces.list() });
      }),
    },
    "/api/people": {
      GET: api((_req, _server, ctx) => json(options.auth.listPeople(ctx.person)
        .map((person) => ({ ...person, mcpEnabled: options.mcpConnections.personEnabled(person.id) })))),
      POST: api(async (req, _server, ctx) => {
        const body = await readJson(req);
        const name = typeof body.name === "string" ? body.name : "";
        const username = typeof body.username === "string" ? body.username : "";
        const password = typeof body.password === "string" && body.password !== "" ? body.password : undefined;
        return json(
          await options.auth.createPerson(
            ctx.person,
            { name, username, ...(password ? { password } : {}) },
            options.publicUrl ?? requestOrigin(req),
          ),
          201,
        );
      }),
    },
    "/api/people/:id/invite": {
      POST: api((req, _server, ctx) =>
        json(
          options.auth.createPersonInvite(ctx.person, req.params.id!, options.publicUrl ?? requestOrigin(req)),
          201,
        ),
      ),
    },
    "/api/people/:id/password": {
      PUT: api(async (req, _server, ctx) => {
        const body = await readJson(req);
        return json(await options.auth.setPersonPassword(ctx.person, req.params.id!, body.password));
      }),
    },
    "/api/people/:id/mcp": {
      PATCH: ownerApi(async (req) => {
        const enabled = readEnabled(await readJson(req));
        options.mcpConnections.setPersonEnabled(req.params.id!, enabled);
        return json({ enabled });
      }),
    },
    "/api/people/:id": {
      DELETE: noContentApi(async (req, ctx) => {
        await options.auth.deletePerson(ctx.person, req.params.id!);
        options.computers.stopPerson(req.params.id!);
      }),
    },
    "/api/preferences": {
      GET: api((_req, _server, ctx) => json(options.store.getPreferences(ctx.person.id))),
      PATCH: api(async (req, _server, ctx) => {
        const patch = readPreferencesPatch(await readJson(req));
        if (patch.newAgentModel) chat.checkHarness(patch.newAgentModel.harness, null);
        const preferences = options.store.updatePreferences(patch, ctx.person.id);
        bus.publish({ type: "preferences.changed", preferences }, ctx.person.id);
        if (patch.newAgentModel !== undefined) {
          chat.matchFeedsToDefault(ctx.person.id);
          bus.publish({ type: "agents.changed" }, ctx.person.id);
        }
        return json(preferences);
      }),
    },
    "/api/push/status": {
      GET: api((_req, _server, ctx) => json(options.push.getStatus(ctx.person.id))),
    },
    "/api/push/subscriptions": {
      POST: api(async (req, _server, ctx) => {
        const body = await readJson(req);
        const keys = body.keys;
        if (!isRecord(keys)) throw new ChatError(400, "Push subscription keys must be an object.");
        return json(
          options.push.subscribe(ctx.person.id, {
            endpoint: typeof body.endpoint === "string" ? body.endpoint : "",
            keys: {
              p256dh: typeof keys.p256dh === "string" ? keys.p256dh : "",
              auth: typeof keys.auth === "string" ? keys.auth : "",
            },
            ...(typeof body.label === "string" ? { label: body.label } : {}),
          }, ctx.sessionId),
          201,
        );
      }),
      DELETE: noContentApi(async (req, ctx) => {
        const body = await readJson(req);
        options.push.unsubscribe(ctx.person.id, pickFields(body, { id: "string", endpoint: "string" }));
      }),
    },
    "/api/push/resume": {
      POST: noContentApi(async (req, ctx) => {
        const body = await readJson(req);
        options.push.resume(ctx.person.id, typeof body.endpoint === "string" ? body.endpoint : "", ctx.sessionId);
      }),
    },
    "/api/push/preferences": {
      PATCH: api(async (req, _server, ctx) => {
        const body = await readJson(req);
        const patch: Partial<{ scheduled: boolean; approvals: boolean; replies: boolean }> = {};
        for (const key of ["scheduled", "approvals", "replies"] as const) {
          readField(body, patch, key, isFlag, `Notification setting "${key}" must be true or false.`);
        }
        return json(options.push.updatePreferences(ctx.person.id, patch));
      }),
    },
    "/api/push/test": {
      POST: api(async (_req, _server, ctx) => json(await options.push.sendTest(ctx.person.id))),
    },
    "/api/push/presence": {
      POST: noContentApi(async (req, ctx) => {
        const body = await readJson(req);
        const clientId = typeof body.clientId === "string" ? body.clientId.trim().slice(0, 80) : "";
        if (!clientId) throw new ChatError(400, "clientId is required.");
        const threadId =
          typeof body.threadId === "string" && body.threadId.trim() ? body.threadId.trim() : null;
        options.push.setActiveThread(ctx.person.id, clientId, threadId);
      }),
    },
    // The person's private space: its passcode strength, recovery key date, and passkeys. The lock
    // screen reads the passkeys before the space is open, so this answers while it is locked.
    "/api/private-space": {
      GET: api((_req, _server, ctx) => json(spaceStatus(ctx))),
      // Makes the space, which this session has open afterward.
      POST: api(async (req, server, ctx) => {
        requirePrivateSignIn(ctx);
        const passcode = await readNewPasscode(await readJson(req), ctx);
        // Scrypt takes a moment.
        server.timeout(req, 30);
        const recoveryKey = await options.vaults.createSpace(ctx.person.id, passcode, streamScope(ctx));
        return json({ recoveryKey, space: spaceStatus(ctx) }, 201);
      }),
      // Moves every Skish out and removes the space, after checking its passcode.
      DELETE: api(async (req, server, ctx) => {
        requirePrivateSignIn(ctx);
        const passcode = readPasscode(await readJson(req));
        server.timeout(req, 300);
        await options.vaults.removeSpace(ctx.person.id, passcode);
        return new Response(null, { status: 204 });
      }),
    },
    "/api/private-space/unlock": {
      POST: api(async (req, server, ctx) => {
        requirePrivateSignIn(ctx);
        const body = await readJson(req);
        const passkey = body.passkey as { credentialId?: unknown; secret?: unknown } | undefined;
        const proof = passkey && typeof passkey.credentialId === "string" && typeof passkey.secret === "string"
          ? { credentialId: passkey.credentialId, secret: passkey.secret }
          : readPasscode(body);
        // Scrypt takes a moment, and a wrong try may wait.
        server.timeout(req, 30);
        await options.vaults.unlock(streamScope(ctx), ctx.person.id, proof);
        return json(spaceStatus(ctx));
      }),
    },
    // Locks the space in every session.
    "/api/private-space/lock": {
      POST: noContentApi((_req, ctx) => options.vaults.lock(ctx.person.id)),
    },
    // Changes the passcode, with the current one or the recovery key.
    "/api/private-space/passcode": {
      PUT: api(async (req, server, ctx) => {
        const body = await readJson(req);
        const proof = typeof body.recoveryKey === "string"
          ? { recoveryKey: body.recoveryKey }
          : typeof body.currentPasscode === "string"
            ? { passcode: body.currentPasscode }
            : null;
        if (!proof) throw new ChatError(400, "Give the current passcode or the recovery key.");
        const passcode = await readNewPasscode(body, ctx);
        server.timeout(req, 30);
        await options.vaults.changePasscode(ctx.person.id, proof, passcode, streamScope(ctx));
        return json(spaceStatus(ctx));
      }),
    },
    // Makes a new recovery key, which the page shows once. The old one stops working.
    "/api/private-space/recovery-key": {
      POST: api(async (req, server, ctx) => {
        const passcode = readPasscode(await readJson(req));
        server.timeout(req, 30);
        const recoveryKey = await options.vaults.newRecoveryKey(ctx.person.id, passcode);
        return json({ recoveryKey, space: spaceStatus(ctx) }, 201);
      }),
    },
    // Adds a passkey, such as Face ID or Touch ID, that opens the space.
    "/api/private-space/passkeys": {
      POST: api(async (req, server, ctx) => {
        const body = await readJson(req);
        const passcode = readPasscode(body);
        const fields = ["credentialId", "salt", "secret"] as const;
        if (fields.some((field) => typeof body[field] !== "string")) throw new ChatError(400, "credentialId, salt, and secret are required.");
        server.timeout(req, 30);
        await options.vaults.addPasskey(ctx.person.id, passcode, {
          credentialId: body.credentialId as string,
          salt: body.salt as string,
          secret: body.secret as string,
          label: typeof body.label === "string" ? body.label : "",
        });
        return json(spaceStatus(ctx), 201);
      }),
    },
    "/api/private-space/passkeys/:credential": {
      DELETE: api((req, _server, ctx) => {
        requireOpenSpace(ctx);
        if (!options.vaults.removePasskey(ctx.person.id, req.params.credential!)) throw new ChatError(404, "That passkey does not exist.");
        return json(spaceStatus(ctx));
      }),
    },
    // The page says whether it is visible and whether the person is using the space, so that unlocks end when idle.
    "/api/private-space/presence": {
      POST: noContentApi(async (req, ctx) => {
        const body = await readJson(req);
        const pageId = typeof body.pageId === "string" ? body.pageId.trim().slice(0, 80) : "";
        if (!pageId) throw new ChatError(400, "pageId is required.");
        if (typeof body.visible !== "boolean") throw new ChatError(400, "visible must be true or false.");
        const session = streamScope(ctx);
        options.vaults.setPageVisible(session, pageId, body.visible);
        if (body.visible && body.inPrivateSpace === true) options.vaults.touch(session, ctx.person.id);
      }),
    },
    "/api/agents/:id/lock-check": {
      GET: api(async (req, _server, ctx) => json(await options.vaults.lockCheck(ctx.person.id, ownAgent(req.params.id!, ctx).id))),
    },
    // Moves a Skish into the private space, which this session has to have open.
    "/api/agents/:id/move-in": {
      POST: api(async (req, server, ctx) => {
        const agent = ownAgent(req.params.id!, ctx);
        requireOpenSpace(ctx);
        // The move, and rewriting skishes.db and the update backups, take a while.
        server.timeout(req, 300);
        const result = await options.vaults.moveIn(ctx.person.id, agent.id);
        return asSessionNow(ctx, () => json({ ...result, agent: summary(result.agent) }));
      }),
    },
    // Moves a Skish out of the private space, which this session has to have open.
    "/api/agents/:id/move-out": {
      POST: api((req, _server, ctx) => json(summary(options.vaults.moveOut(ctx.person.id, ownAgent(req.params.id!, ctx).id)))),
    },
    "/api/agents": {
      GET: api((_req, _server, ctx) => json(options.agents.list(ctx.person.id).map(summary))),
      POST: api(async (req, _server, ctx) => {
        const body = await readJson(req);
        const edit = readAgentEdit(body, ctx);
        if (body.private !== undefined && typeof body.private !== "boolean") throw new ChatError(400, "private must be true or false.");
        if (body.private) requireOpenSpace(ctx);
        if (edit.name === undefined) throw new ChatError(400, "Give the agent a name.");
        if (edit.followsDefaultModel && editsModel(edit)) {
          throw new ChatError(400, "Choose the default model or a model of its own, not both.");
        }
        // Without a model of its own, the agent follows the person's default model.
        const followsDefaultModel = edit.followsDefaultModel ?? !editsModel(edit);
        if (edit.harness === undefined) await saveDefaultModel(ctx.person.id);
        const base = edit.harness === undefined
          ? options.agents.defaultModel(ctx.person.id)
          : { harness: edit.harness, model: null, effort: null, fast: false };
        const input = {
          name: edit.name,
          harness: base.harness,
          model: edit.model !== undefined ? edit.model : base.model,
          effort: edit.effort !== undefined ? edit.effort : base.effort,
          fast: edit.fast ?? base.fast,
          followsDefaultModel,
          instructions: edit.instructions ?? "",
          ...(edit.network !== undefined ? { network: edit.network } : {}),
          ...(edit.avatar ? { avatar: edit.avatar } : {}),
          ...(edit.memory ? { memory: edit.memory } : {}),
          ...(edit.tools ? { tools: edit.tools } : {}),
          ...(edit.voice ? { voice: edit.voice } : {}),
        };
        if (body.private) requireOpenSpace(ctx);
        const agent = body.private ? options.vaults.createAgent(ctx.person.id, input) : options.agents.create(input, ctx.person.id);
        bus.publish({ type: "agents.changed" }, ctx.person.id);
        return asSessionNow(ctx, () => json(summary(agent), 201));
      }),
    },
    "/api/agents/:id": {
      GET: api((req, _server, ctx) => json(summary(agentMeta(req.params.id!, ctx)))),
      PATCH: api(async (req, _server, ctx) => {
        const edit = readAgentEdit(await readJson(req), ctx);
        const id = req.params.id!;
        // What a private Skish can reach, which model reads it, and whether it stays open need its
        // passcode in this session, as reading it does. Its name and avatar show while it is locked.
        if (Object.keys(edit).some((key) => key !== "name" && key !== "avatar")) ownAgent(id, ctx);
        if (edit.followsDefaultModel) await saveDefaultModel(ctx.person.id);
        const agent = options.agents.update(id, edit, ctx.person.id);
        if (edit.tools !== undefined || edit.builtInTools !== undefined) chat.resetSessionsForAgent(agent.id, ctx.person.id);
        if (edit.name !== undefined) chat.updateGroupNames(agent.id, ctx.person.id);
        if (editsModel(edit) || edit.followsDefaultModel !== undefined) {
          chat.matchFeedToAgent(agent.id, ctx.person.id);
        }
        if (edit.network === false) options.computers.stopAgent(agent);
        if (edit.network === false || edit.builtInTools?.shell === false) await options.stopBackgroundProcesses(ctx.person.id, agent.id);
        bus.publish({ type: "agents.changed" }, ctx.person.id);
        return json(summary(agent));
      }),
      DELETE: noContentApi(async (req, ctx) => {
        const id = req.params.id!;
        // Deleting a private Skish needs the space open, as reading it does.
        await options.deleteAgent(ctx.person.id, ownAgent(id, ctx).id);
      }),
    },
    "/api/agents/:id/avatar": {
      GET: api(async (req, _server, ctx) => {
        const image = options.agents.avatarImage(agentMeta(req.params.id!, ctx).id, ctx.person.id);
        if (!image) throw new ChatError(404, "This agent has no picture.");
        return new Response(Bun.file(image.path), {
          headers: {
            "content-type": image.mimeType,
            // The URL carries the picture's version, so a new upload gets a new URL.
            "cache-control": "private, max-age=31536000, immutable",
            // Another session, or a signed-out browser, must not get this copy from the browser's cache.
            vary: "Cookie",
            "x-content-type-options": "nosniff",
          },
        });
      }),
      POST: api(async (req, _server, ctx) => {
        const uploaded = await readUploadedFile(req);
        const agent = options.agents.setAvatarImage(ownAgent(req.params.id!, ctx).id, uploaded.bytes, ctx.person.id);
        bus.publish({ type: "agents.changed" }, ctx.person.id);
        return json(summary(agent));
      }),
    },
    "/api/agents/:id/apps": {
      GET: api((req, _server, ctx) => json(options.apps.list(ownAgent(req.params.id!, ctx)))),
    },
    "/api/agents/:id/apps/:slug": {
      GET: api((req, server, ctx) => {
        const slug = req.params.slug!;
        const agent = ownAgent(req.params.id!, ctx);
        const page = found(options.apps.page(agent, slug));
        rememberAppLoad(req, { session: streamScope(ctx), personId: ctx.person.id, agentId: agent.id, slug });
        // Skishes may have moved to an address that the person allowed when it was another site's.
        const origins = options.apps.reachableOrigins(agent, slug, isOwnAddress(req, server));
        return pageResponse(page, `${slug}.html`, agent, appBridgeScript(req), origins);
      }),
      PATCH: api(async (req, _server, ctx) => {
        const body = await readJson(req);
        return json(options.apps.rename(ownAgent(req.params.id!, ctx), req.params.slug!, body.name));
      }),
      DELETE: noContentApi((req, ctx) => options.apps.delete(ownAgent(req.params.id!, ctx), req.params.slug!)),
    },
    "/api/agents/:id/apps/:slug/source": {
      GET: api((req, _server, ctx) => json(found(options.apps.source(ownAgent(req.params.id!, ctx), req.params.slug!)))),
      PUT: api(async (req, _server, ctx) => {
        const body = await readJson(req);
        if (typeof body.html !== "string") throw new ChatError(400, "Send the page as text.");
        if (!Number.isSafeInteger(body.baseVersion)) throw new ChatError(400, "Name the version that the edit started from.");
        const agent = ownAgent(req.params.id!, ctx);
        return json(options.apps.saveSource(agent, req.params.slug!, body.html, body.baseVersion as number));
      }),
    },
    "/api/agents/:id/apps/:slug/permissions": {
      GET: api((req, _server, ctx) => json(options.apps.permissions(ownAgent(req.params.id!, ctx), req.params.slug!))),
      PUT: api(async (req, server, ctx) => {
        const body = await readJson(req);
        const agent = ownAgent(req.params.id!, ctx);
        return json(options.apps.setPermissions(agent, req.params.slug!, body, {
          checkTool: (alias) => void options.mcpConnections.prepareCall(appMcpRun(agent, ctx.person.id), alias),
          ownAddress: isOwnAddress(req, server),
        }));
      }),
    },
    "/api/agents/:id/apps/:slug/mcp": {
      POST: api(async (req, server, ctx) => {
        const body = await readJson(req);
        // An MCP tool can take minutes, and its own time limit ends the call.
        server.timeout(req, 0);
        return json(await callAppMcp(ownAgent(req.params.id!, ctx), req.params.slug!, ctx, body));
      }),
    },
    "/api/agents/:id/apps/:slug/records": {
      GET: api((req, _server, ctx) => json(options.apps.recordCollections(ownAgent(req.params.id!, ctx), req.params.slug!))),
    },
    "/api/agents/:id/apps/:slug/records/:collection": {
      GET: api((req, _server, ctx) => {
        const { id, slug, collection } = req.params;
        return json(options.apps.records(ownAgent(id!, ctx), slug!, collection));
      }),
      POST: api(async (req, _server, ctx) => {
        const { id, slug, collection } = req.params;
        const body = await readJson(req);
        return json(options.apps.putRecord(ownAgent(id!, ctx), slug!, collection, undefined, body.data), 201);
      }),
    },
    "/api/agents/:id/apps/:slug/records/:collection/:recordId": {
      PUT: api(async (req, _server, ctx) => {
        const { id, slug, collection, recordId } = req.params;
        const body = await readJson(req);
        return json(options.apps.putRecord(ownAgent(id!, ctx), slug!, collection, recordId, body.data));
      }),
      DELETE: noContentApi((req, ctx) => {
        const { id, slug, collection, recordId } = req.params;
        options.apps.deleteRecord(ownAgent(id!, ctx), slug!, collection, recordId);
      }),
    },
    "/api/agents/:id/apps/:slug/versions": {
      GET: api((req, _server, ctx) => json(found(options.apps.versions(ownAgent(req.params.id!, ctx), req.params.slug!)))),
    },
    "/api/agents/:id/apps/:slug/versions/:version": {
      GET: api((req, _server, ctx) => {
        const { slug, version } = appVersionParams(req.params);
        const agent = ownAgent(req.params.id!, ctx);
        const html = options.apps.versionPage(agent, slug, version);
        return new URL(req.url).searchParams.has("preview")
          ? pagePreviewResponse(found(html))
          : pageResponse(found(html), `${slug}-${version}.html`, agent, appBridgeScript(req));
      }),
    },
    "/api/agents/:id/apps/:slug/versions/:version/restore": {
      POST: api((req, _server, ctx) => {
        const { slug, version } = appVersionParams(req.params);
        return json(found(options.apps.restore(ownAgent(req.params.id!, ctx), slug, version)));
      }),
    },
    "/api/agents/:id/feed": {
      GET: api((req, _server, ctx) => json(chat.getFeed(ownAgent(req.params.id!, ctx).id, ctx.person.id))),
    },
    "/api/agents/:id/feed/clear": {
      POST: noContentApi((req, ctx) => chat.clearFeed(ownAgent(req.params.id!, ctx).id, ctx.person.id)),
    },
    "/api/agents/:id/connections": {
      GET: api((req, _server, ctx) => json(options.connections.list(ownAgent(req.params.id!, ctx).id, ctx.person.id))),
      POST: api(async (req, _server, ctx) => {
        const body = await readJson(req);
        const platform = body.platform === "discord" || body.platform === "slack" ? body.platform : null;
        if (!platform) throw new ChatError(400, 'Choose "discord" or "slack".');
        const agent = ownAgent(req.params.id!, ctx);
        if (agent.locked) throw new ChatError(400, "A private Skish cannot have a Discord or Slack connection, because those apps have no lock.");
        const created = options.connections.create(
          agent.id,
          {
            platform,
            botToken: typeof body.botToken === "string" ? body.botToken : "",
            ...(typeof body.appToken === "string" ? { appToken: body.appToken } : {}),
          },
          ctx.person.id,
        );
        return json(created, 201);
      }),
    },
    "/api/connections/:id": {
      PATCH: api(async (req, _server, ctx) => {
        const body = await readJson(req);
        return json(
          options.connections.update(
            req.params.id!,
            {
              ...pickFields(body, { enabled: "boolean", deliverScheduled: "boolean", channelMentionOnly: "boolean", botToken: "string", appToken: "string" }),
              // The service checks the list, so that a wrong one is an error and not ignored.
              ...(body.allowedChannelIds !== undefined ? { allowedChannelIds: body.allowedChannelIds as string[] } : {}),
            },
            ctx.person.id,
          ),
        );
      }),
      DELETE: noContentApi((req, ctx) => options.connections.delete(req.params.id!, ctx.person.id)),
    },
    "/api/connections/:id/relink": {
      POST: api((req, _server, ctx) => json(options.connections.relink(req.params.id!, ctx.person.id))),
    },
    "/api/memory/settings": {
      GET: api((_req, _server, ctx) => json(options.memory.getSettings(ctx.person.id))),
      PATCH: api(async (req, _server, ctx) =>
        json(options.memory.updateSettings(readPersonMemorySettings(await readJson(req)), ctx.person.id)),
      ),
    },
    "/api/memory/profile": {
      GET: api((_req, _server, ctx) => json(options.memory.getProfile(ctx.person.id))),
      POST: api(async (req, _server, ctx) => {
        const body = await readJson(req);
        if (!isRecord(body) || typeof body.text !== "string") throw new ChatError(400, "Memory text must be a string.");
        return json(options.memory.createProfileEntry(body.text, ctx.person.id), 201);
      }),
    },
    "/api/agents/:id/memories": {
      GET: api((req, _server, ctx) => json(options.memory.getSnapshot(ownAgent(req.params.id!, ctx).id, ctx.person.id))),
      POST: api(async (req, _server, ctx) => {
        const input = readCreateMemory(await readJson(req));
        return json(options.memory.createActive(ownAgent(req.params.id!, ctx).id, input, { kind: "person" }, ctx.person.id), 201);
      }),
    },
    "/api/agents/:id/artifacts": {
      GET: api((req, _server, ctx) => {
        const agent = ownAgent(req.params.id!, ctx);
        return json({ agentId: agent.id, delivered: options.store.listArtifactsForAgent(agent.id, ctx.person.id) });
      }),
    },
    // The workspace routes use the same access rule as the rest of the agent: only its person.
    "/api/agents/:id/workspace/entries": {
      GET: api((req, _server, ctx) => {
        const agent = ownAgent(req.params.id!, ctx);
        const url = new URL(req.url);
        const hidden = url.searchParams.get("hidden") === "1";
        const path = url.searchParams.get("path") ?? "";
        return json(inWorkspace(() => vaultFilesOf(agent)?.listFolder(path, { hidden }) ?? listWorkspaceFolder(agent.id, agent.workspace, path, { hidden })));
      }),
    },
    "/api/agents/:id/workspace/search": {
      GET: api((req, _server, ctx) => {
        const agent = ownAgent(req.params.id!, ctx);
        const url = new URL(req.url);
        const hidden = url.searchParams.get("hidden") === "1";
        const query = url.searchParams.get("q") ?? "";
        return json(inWorkspace(() => vaultFilesOf(agent)?.search(query, { hidden }) ?? searchWorkspace(agent.id, agent.workspace, query, { hidden })));
      }),
    },
    "/api/agents/:id/workspace": {
      GET: api((req, _server, ctx) => {
        const agent = ownAgent(req.params.id!, ctx);
        const url = new URL(req.url);
        return inWorkspace(() => {
          const path = url.searchParams.get("path") ?? "";
          const sealed = vaultFilesOf(agent)?.open(path);
          if (sealed) return fileResponse(url, sealed, agent, new Response(new Uint8Array(sealed.bytes)));
          const file = resolveWorkspaceFile(agent.workspace, path);
          return fileResponse(url, file, agent, openedFile(req, openRealFile(file.fullPath)));
        });
      }),
      DELETE: noContentApi((req, ctx) => {
        const agent = ownAgent(req.params.id!, ctx);
        const path = new URL(req.url).searchParams.get("path") ?? "";
        const sealed = vaultFilesOf(agent);
        inWorkspace(() => (sealed ? sealed.delete(path) : removeWorkspaceFile(agent.workspace, path)));
      }),
    },
    "/api/skills": {
      GET: api((_req, _server, ctx) => json(options.skills.list(ctx.person.id))),
      POST: api(async (req, _server, ctx) => {
        const body = await readJson(req);
        const skill = options.skills.create(ctx.person.id, readSkillText(body));
        bus.publish({ type: "skills.changed" }, ctx.person.id);
        return json(skill, 201);
      }),
    },
    // An uploaded folder or SKILL.md is checked and scanned, then waits for /api/skills/install.
    "/api/skills/import": {
      POST: api(async (req, _server, ctx) => json(options.skillInstaller.previewUpload(ctx.person.id, await readSkillUpload(req)))),
    },
    "/api/skills/install/preview": {
      POST: api(async (req, _server, ctx) => {
        const body = await readJson(req);
        if (typeof body.source !== "string" || !body.source.trim()) throw new ChatError(400, "Send the skill's address as source.");
        return json(await options.skillInstaller.previewSource(ctx.person.id, body.source));
      }),
    },
    "/api/skills/install": {
      POST: api(async (req, _server, ctx) => {
        const body = await readJson(req);
        if (typeof body.id !== "string") throw new ChatError(400, "Send the preview's id.");
        const skill = options.skillInstaller.install(ctx.person.id, {
          id: body.id,
          replace: body.replace === true,
          acceptRisk: body.acceptRisk === true,
        });
        bus.publish({ type: "skills.changed" }, ctx.person.id);
        return json(skill, 201);
      }),
    },
    "/api/skills/registry": {
      GET: api(async (req) => json(await options.skillInstaller.search(new URL(req.url).searchParams.get("q") ?? ""))),
    },
    "/api/skills/:name": {
      GET: api((req, _server, ctx) => {
        const skill = options.skills.get(ctx.person.id, req.params.name!);
        if (!skill) throw new SkillError(`There is no skill named "${req.params.name}".`, 404);
        return json(skill);
      }),
      PUT: api(async (req, _server, ctx) => {
        const body = await readJson(req);
        const skill = options.skills.save(ctx.person.id, req.params.name!, readSkillText(body));
        bus.publish({ type: "skills.changed" }, ctx.person.id);
        return json(skill);
      }),
      DELETE: noContentApi((req, ctx) => {
        options.skills.remove(ctx.person.id, req.params.name!);
        options.agents.removeSkillFromAll(ctx.person.id, req.params.name!);
        bus.publish({ type: "skills.changed" }, ctx.person.id);
        bus.publish({ type: "agents.changed" }, ctx.person.id);
      }),
    },
    "/api/memories/:id": {
      PATCH: api(async (req, _server, ctx) => {
        const input = readUpdateMemory(await readJson(req));
        return json(options.memory.updateEntry(req.params.id!, input, ctx.person.id));
      }),
      DELETE: noContentApi((req, ctx) => options.memory.deleteEntry(req.params.id!, ctx.person.id)),
    },
    "/api/memories/:id/approve": {
      POST: api(async (req, _server, ctx) => {
        const input = readUpdateMemory(await readJson(req));
        return json(options.memory.approveProposal(req.params.id!, input, ctx.person.id));
      }),
    },
    "/api/memories/:id/reject": {
      POST: noContentApi((req, ctx) => options.memory.rejectProposal(req.params.id!, ctx.person.id)),
    },
    "/api/secrets": {
      GET: api((_req, _server, ctx) => json(options.secrets.listSummaries(ctx.person.id))),
      PUT: api(async (req, _server, ctx) => {
        const body = await readJson(req);
        if (typeof body.key !== "string") throw new ChatError(400, "Provide a secret key.");
        if (typeof body.value !== "string") throw new ChatError(400, "Provide a secret value.");
        const label = typeof body.label === "string" ? body.label : undefined;
        const summary = options.secrets.set(
          {
            key: body.key,
            value: body.value,
            ...(label !== undefined ? { label } : {}),
            source: "settings",
          },
          ctx.person.id,
        );
        bus.publish({ type: "secrets.changed" }, ctx.person.id);
        return json(summary);
      }),
    },
    "/api/secrets/:key": {
      DELETE: noContentApi((req, ctx) => {
        const removed = options.secrets.delete(req.params.key!, ctx.person.id);
        if (!removed) throw new ChatError(404, "That secret does not exist.");
        bus.publish({ type: "secrets.changed" }, ctx.person.id);
      }),
    },
    "/api/requests/:id/approve": { POST: answerRequest("approve") },
    "/api/requests/:id/reject": { POST: answerRequest("reject") },
    "/api/requests/:id/submit": {
      POST: api(async (req, _server, ctx) => {
        const body = await readJson(req);
        if (!isRecord(body.values)) throw new ChatError(400, "Include a values object mapping field names to strings.");
        const values: Record<string, string> = {};
        for (const [key, val] of Object.entries(body.values)) {
          if (typeof val !== "string") throw new ChatError(400, `Field "${key}" must be a string.`);
          values[key] = val;
        }
        return json(options.requests.submitSecrets(req.params.id!, values, ctx.person.id));
      }),
    },
    "/api/requests/:id/answer": {
      POST: api(async (req, _server, ctx) => {
        const body = await readJson(req);
        return json(options.requests.answerQuestions(req.params.id!, body.answers, ctx.person.id));
      }),
    },
    "/api/requests/:id/cancel": { POST: answerRequest("cancel") },
    "/api/integrations": {
      GET: api((req, _server, ctx) => json({ google: options.google.getStatus(requestOrigin(req), ctx.person.id) })),
    },
    "/api/integrations/mcp": {
      GET: api((_req, _server, ctx) => json(options.mcpConnections.settings(ctx.person.id))),
      PATCH: ownerApi(async (req, _server, ctx) => {
        const body = await readJson(req);
        if (body.enabled === undefined && body.localAllowed === undefined && body.commandsAllowed === undefined) {
          throw new McpClientError("Provide a setting to change.", 400);
        }
        for (const field of ["enabled", "localAllowed", "commandsAllowed"] as const) {
          if (body[field] !== undefined && typeof body[field] !== "boolean") throw new McpClientError(`Provide ${field} as true or false.`, 400);
        }
        if (typeof body.enabled === "boolean") options.mcpConnections.setHostEnabled(body.enabled);
        if (typeof body.localAllowed === "boolean") options.mcpConnections.setLocalAllowed(body.localAllowed);
        if (typeof body.commandsAllowed === "boolean") options.mcpConnections.setCommandsAllowed(body.commandsAllowed);
        return json(options.mcpConnections.settings(ctx.person.id));
      }),
      POST: api(async (req, _server, ctx) => {
        const body = await readJson(req);
        for (const field of ["token", "oauthClientId", "oauthClientSecret"] as const) {
          if (body[field] !== undefined && typeof body[field] !== "string") throw new McpClientError("Provide credentials as text.", 400);
        }
        if (body.headers !== undefined && (!Array.isArray(body.headers) || !body.headers.every((entry: unknown) => !!entry && typeof entry === "object"))) {
          throw new McpClientError("Provide headers as a list of names and values.", 400);
        }
        const clientId = typeof body.oauthClientId === "string" ? body.oauthClientId.trim() : "";
        const clientSecret = typeof body.oauthClientSecret === "string" ? body.oauthClientSecret.trim() : "";
        if (clientId.length > 512 || clientSecret.length > 2048) throw new McpClientError("The OAuth client ID or secret is too long.", 400);
        if (clientSecret && !clientId) throw new McpClientError("Enter the OAuth client ID that goes with the secret.", 400);
        const command = body.command && typeof body.command === "object"
          ? body.command as { command: unknown; args?: unknown; env?: unknown; readableFolders?: unknown }
          : null;
        // A folder grant opens the host user's files, which belong to the owner, as with an agent's folders in agent.json.
        const folders = command?.readableFolders;
        if (folders !== undefined && !(Array.isArray(folders) && folders.length === 0) && ctx.person.role !== "owner") {
          throw new AuthError(403, "Only the host owner can give a command server readable folders.");
        }
        const result = await options.mcpConnections.connect(ctx.person.id, {
          name: body.name,
          endpoint: body.endpoint,
          token: body.token as string | undefined,
          ...(body.headers ? { headers: body.headers as Array<{ name: unknown; value: unknown }> } : {}),
          // Only an approved mcp_add_server installs files, so Settings never passes any.
          ...(command ? { command: { command: command.command, args: command.args, env: command.env, readableFolders: folders } } : {}),
          ...(clientId ? { oauthClient: { clientId, ...(clientSecret ? { clientSecret } : {}) } } : {}),
        }, { signal: req.signal, origin: requestOrigin(req) });
        return json(result, result.status === "connected" ? 201 : 200);
      }),
    },
    "/api/integrations/mcp/oauth/callback": {
      GET: async (req: Bun.BunRequest) => {
        const rejected = checkRequest(req, allowedHosts, options.auth);
        if (rejected) return rejected;
        const url = new URL(req.url);
        try {
          // The browser that returns must be signed in as the person who started the sign-in.
          const signedIn = options.auth.authenticate(req)?.person.id ?? null;
          const connection = await options.mcpConnections.finishSignIn(signedIn, {
            state: url.searchParams.get("state"),
            code: url.searchParams.get("code"),
            iss: url.searchParams.get("iss"),
            error: url.searchParams.get("error"),
            errorDescription: url.searchParams.get("error_description"),
          });
          return oauthHtmlPage("MCP server connected",
            `${connection.name} is connected to Skishes with ${connection.tools.length} ${connection.tools.length === 1 ? "tool" : "tools"}. You can close this tab and return to Skishes.`, true);
        } catch (error) {
          const message = error instanceof Error ? error.message : "Could not connect the MCP server.";
          return oauthHtmlPage("MCP sign-in failed", message, false);
        }
      },
    },
    "/api/integrations/mcp/:id/sign-in": {
      POST: api(async (req, _server, ctx) =>
        json({ signInUrl: await options.mcpConnections.signInAgain(ctx.person.id, req.params.id!, requestOrigin(req)) })),
    },
    "/api/integrations/mcp/:id/refresh": {
      POST: api(async (req, _server, ctx) => json(await options.mcpConnections.refresh(ctx.person.id, req.params.id!, req.signal))),
    },
    "/api/integrations/mcp/:id": {
      DELETE: noContentApi((req, ctx) => options.mcpConnections.disconnect(ctx.person.id, req.params.id!)),
    },
    "/api/agents/:id/mcp": {
      GET: api((req, _server, ctx) => json(options.mcpConnections.grants(ctx.person.id, ownAgent(req.params.id!, ctx).id))),
    },
    "/api/agents/:id/mcp/:connectionId": {
      PUT: api(async (req, _server, ctx) => {
        const body = await readJson(req);
        const names = readMcpToolNames(body.tools);
        const always = body.alwaysAllowed === undefined ? undefined : readMcpToolNames(body.alwaysAllowed);
        const agent = ownAgent(req.params.id!, ctx);
        return json(options.mcpConnections.setGrants(ctx.person.id, agent.id, req.params.connectionId!, names, always));
      }),
    },
    "/api/plugins/gmail/credentials": {
      PUT: api(async (req, _server, ctx) => {
        const body = await readJson(req);
        if (typeof body.clientId !== "string") throw new ChatError(400, "Provide your Google OAuth Client ID.");
        if (typeof body.clientSecret !== "string") throw new ChatError(400, "Provide your Google OAuth Client Secret.");
        return json(
          options.google.saveCredentials(
            { clientId: body.clientId, clientSecret: body.clientSecret },
            requestOrigin(req),
            ctx.person.id,
          ),
        );
      }),
    },
    "/api/plugins/gmail/connect": {
      POST: api(async (req, _server, ctx) => {
        const services = parseGoogleServices((await readJson(req)).services);
        return json(options.google.startConnect(services, requestOrigin(req), ctx.person.id));
      }),
    },
    "/api/plugins/gmail/disconnect": {
      POST: api((req, _server, ctx) => {
        const url = new URL(req.url);
        const clearCredentials = url.searchParams.get("clearCredentials") === "1";
        return json(options.google.disconnect(clearCredentials, requestOrigin(req), ctx.person.id));
      }),
    },
    "/api/plugins/gmail/callback": {
      GET: async (req: Bun.BunRequest) => {
        const rejected = checkRequest(req, allowedHosts, options.auth);
        if (rejected) return rejected;
        const url = new URL(req.url);
        try {
          const result = await options.google.handleCallback({
            // The browser that returns must be signed in as the person who started the sign-in.
            signedIn: options.auth.authenticate(req)?.person.id ?? null,
            code: url.searchParams.get("code"),
            state: url.searchParams.get("state"),
            error: url.searchParams.get("error"),
            errorDescription: url.searchParams.get("error_description"),
          });
          const who = result.email ? ` (${result.email})` : "";
          const names = GOOGLE_SERVICES.filter((service) => result.services.includes(service.id)).map((s) => s.name);
          const granted = names.length > 0 ? names.join(" and ") : "Google";
          return oauthHtmlPage(
            "Google connected",
            `${granted}${who} ${names.length > 1 ? "are" : "is"} now connected to Skishes. You can close this tab and return to Skishes.`,
            true,
          );
        } catch (error) {
          const message = error instanceof Error ? error.message : "Could not connect Google.";
          return oauthHtmlPage("Google connection failed", message, false);
        }
      },
    },
    "/api/agents/:id/tasks": {
      GET: api((req, _server, ctx) => json(options.scheduler.listTasks(ownAgent(req.params.id!, ctx).id, ctx.person.id))),
      POST: api(async (req, _server, ctx) => {
        const input = readCreateTask(await readJson(req));
        return json(options.scheduler.createTask(ownAgent(req.params.id!, ctx).id, input, Date.now(), ctx.person.id), 201);
      }),
    },
    "/api/tasks/:id": {
      PATCH: api(async (req, _server, ctx) => {
        const input = readUpdateTask(await readJson(req));
        return json(options.scheduler.updateTask(req.params.id!, input, Date.now(), ctx.person.id));
      }),
      DELETE: noContentApi((req, ctx) => options.scheduler.deleteTask(req.params.id!, ctx.person.id)),
    },
    "/api/tasks/:id/runs": {
      GET: api((req, _server, ctx) => json(options.scheduler.history(req.params.id!, ctx.person.id))),
    },
    "/api/tasks/:id/run": {
      POST: api(async (req, server, ctx) => {
        server.timeout(req, 0);
        return json(await options.scheduler.runNow(req.params.id!, Date.now(), ctx.person.id), 201);
      }),
    },
    "/api/harnesses/:id/models": {
      GET: api(async (req) => {
        const harness = options.harnesses.get(req.params.id!);
        if (!harness) throw new ChatError(404, `Skishes has no harness named "${req.params.id}".`);
        try {
          return json(await harness.listModels());
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          throw new ChatError(502, `${harness.label} could not list its models. ${reason}`);
        }
      }),
    },
    "/api/harnesses/:id/usage": {
      GET: api(async (req, _server, ctx) => {
        const harness = options.harnesses.get(req.params.id!);
        if (!harness) throw new ChatError(404, `Skishes has no harness named "${req.params.id}".`);
        const fresh = new URL(req.url).searchParams.get("fresh") === "1";
        try {
          const usage = (await harness.usage?.({ fresh })) ?? null;
          // The plan belongs to the host owner's account, like the account name.
          if (!usage || ctx.person.role === "owner") return json(usage);
          const { plan: _plan, ...shared } = usage;
          return json(shared);
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          throw new ChatError(502, `${harness.label} could not report the plan's usage. ${reason}`);
        }
      }),
    },
    "/api/harnesses/:id/login": {
      POST: api(async (req, _server, ctx) => {
        if (ctx.person.role !== "owner") {
          throw new AuthError(403, "Only the host owner can manage shared AI provider logins.");
        }
        const harness = options.harnesses.get(req.params.id!);
        if (!harness?.startLogin) throw new ChatError(400, "Skishes cannot start a sign-in for this provider.");
        try {
          return json(await harness.startLogin());
        } catch (error) {
          throw new ChatError(502, error instanceof Error ? error.message : String(error));
        }
      }),
    },
    "/api/harnesses/:id/login/code": {
      POST: api(async (req, server, ctx) => {
        if (ctx.person.role !== "owner") {
          throw new AuthError(403, "Only the host owner can manage shared AI provider logins.");
        }
        const harness = options.harnesses.get(req.params.id!);
        if (!harness?.finishLogin) throw new ChatError(400, "This provider's sign-in does not take a code.");
        const { code } = await readJson(req);
        const pasted = typeof code === "string" ? code.trim() : "";
        // The code goes to a program as one line of input.
        if (!/^[\x21-\x7e]{1,4096}$/.test(pasted)) throw new ChatError(400, "Paste the whole code from the sign-in page.");
        server.timeout(req, 60);
        try {
          await harness.finishLogin(pasted);
        } catch (error) {
          throw new ChatError(502, error instanceof Error ? error.message : String(error));
        }
        return new Response(null, { status: 204 });
      }),
    },
    "/api/harnesses/:id/configuration": {
      PUT: api(async (req, _server, ctx) => {
        const body = await readJson(req);
        const id = modelProviderForEdit(ctx, req.params.id!);
        const before = options.providerSettings.describe(id);
        const configured = options.providerSettings.configure(id, body);
        if (before.baseUrl !== configured.baseUrl) chat.resetSessionsForHarness(id);
        bus.publish({ type: "harnesses.changed" });
        return json(configured);
      }),
      DELETE: noContentApi((req, ctx) => {
        const id = modelProviderForEdit(ctx, req.params.id!);
        if (isEndpointId(id)) throw new ChatError(400, "Remove an endpoint with DELETE /api/model-endpoints/:id.");
        options.providerSettings.clear(id);
        bus.publish({ type: "harnesses.changed" });
      }),
    },
    "/api/model-endpoints": {
      POST: api(async (req, _server, ctx) => {
        const body = await readJson(req);
        ownerForProviders(ctx, "model providers");
        return json(options.endpoints.add(body), 201);
      }),
    },
    "/api/model-endpoints/:id": {
      DELETE: api((req, _server, ctx) => {
        const id = modelProviderForEdit(ctx, req.params.id!);
        if (!isEndpointId(id)) throw new ChatError(400, "Only an endpoint can be removed.");
        return json(options.endpoints.remove(id));
      }),
    },
    "/api/web-search": {
      GET: api((_req, _server, ctx) => {
        if (ctx.person.role !== "owner") throw new AuthError(403, "Only the host owner can see the web search settings.");
        return json(options.webSearch.settings());
      }),
      PUT: api(async (req, _server, ctx) => {
        const body = await readJson(req);
        ownerForProviders(ctx, "web search");
        if ([body.order, body.combineNews, body.blockedSites, body.allowedSites].every((value) => value === undefined)) {
          throw new ChatError(400, "Send order, combineNews, blockedSites, or allowedSites.");
        }
        if (body.order !== undefined) options.webConfig.setOrder(body.order);
        if (body.combineNews !== undefined) options.webConfig.setCombinesNews(body.combineNews);
        if (body.blockedSites !== undefined) options.webConfig.setBlockedSites(body.blockedSites);
        if (body.allowedSites !== undefined) options.webConfig.setAllowedSites(body.allowedSites);
        return json(options.webSearch.settings());
      }),
    },
    "/api/web-search/:id": {
      PUT: api(async (req, _server, ctx) => {
        const body = await readJson(req);
        const id = webProviderForEdit(ctx, req.params.id!);
        options.webConfig.configure(id, body);
        options.webSearch.forgetProblem(id);
        return json(options.webSearch.settings());
      }),
      DELETE: api((req, _server, ctx) => {
        const id = webProviderForEdit(ctx, req.params.id!);
        options.webConfig.clear(id);
        options.webSearch.forgetProblem(id);
        return json(options.webSearch.settings());
      }),
    },
    "/api/web-search/local/server": {
      POST: api(async (req, _server, ctx) => {
        const { action } = await readJson(req);
        ownerForProviders(ctx, "web search");
        if (action === "start") options.localSearch.start();
        else if (action === "cancel") await options.localSearch.cancel();
        else if (action === "stop") await options.localSearch.stop();
        else if (action === "remove") await options.localSearch.remove();
        else throw new ChatError(400, "Choose start, cancel, stop, or remove.");
        options.webSearch.forgetProblem("local");
        return json(options.webSearch.settings());
      }),
    },
    "/api/search/messages": {
      GET: api((req, _server, ctx) => {
        const params = new URL(req.url).searchParams;
        const query = params.get("q") ?? "";
        const limit = readPageLimit(params.get("limit"));
        return json({ query, hits: options.store.findMessagesForPerson(ctx.person.id, query, limit !== undefined ? { limit } : {}) });
      }),
    },
    "/api/threads": {
      GET: api((_req, _server, ctx) => json(chat.listThreads(ctx.person.id))),
      POST: api(async (req, _server, ctx) => {
        const body = await readJson(req);
        const agentId = typeof body.agentId === "string" ? body.agentId : undefined;
        const source = readSource(body.source);
        const app = body.app;
        if (app !== undefined && typeof app !== "string") throw new ChatError(400, "The app must be its slug.");
        if (body.temporary !== undefined && typeof body.temporary !== "boolean") throw new ChatError(400, "temporary must be true or false.");
        const temporary = body.temporary === true;
        return json(
          chat.createThread(
            agentId,
            { ...readChoice(body), ...(source ? { source } : {}), ...(app !== undefined ? { app } : {}), ...(temporary ? { temporary } : {}) },
            ctx.person.id,
          ),
          201,
        );
      }),
    },
    "/api/groups": {
      POST: api(async (req, _server, ctx) => json(chat.createGroup(readGroup(await readJson(req)), ctx.person.id), 201)),
    },
    "/api/threads/:id/read": {
      POST: noContentApi((req, ctx) => chat.markThreadRead(req.params.id!, ctx.person.id)),
    },
    "/api/threads/:id/continue": {
      POST: api((req, _server, ctx) => json(chat.continueGroup(req.params.id!, ctx.person.id))),
    },
    "/api/threads/:id": {
      GET: api((req, _server, ctx) => json(chat.getThread(req.params.id!, ctx.person.id))),
      PATCH: api(async (req, _server, ctx) => json(chat.updateThread(req.params.id!, readThreadPatch(await readJson(req)), ctx.person.id))),
      DELETE: noContentApi((req, ctx) => chat.deleteThread(req.params.id!, ctx.person.id)),
    },
    "/api/threads/:id/messages": {
      GET: api((req, _server, ctx) => {
        const query = new URL(req.url).searchParams;
        const before = query.get("before");
        const through = query.get("through");
        const limit = readPageLimit(query.get("limit"));
        return json(
          chat.listMessages(
            req.params.id!,
            {
              ...(before !== null ? { before } : {}),
              ...(through !== null ? { through } : {}),
              ...(limit !== undefined ? { limit } : {}),
            },
            ctx.person.id,
          ),
        );
      }),
      POST: api(async (req, _server, ctx) => {
        const body = await readJson(req);
        if (typeof body.text !== "string") throw new ChatError(400, "Send a text message.");
        const attachmentIds = readAttachmentIds(body.attachmentIds);
        const voiceCallId = body.voiceCallId;
        if (voiceCallId !== undefined) {
          if (typeof voiceCallId !== "string" || !VOICE_CALL_ID.test(voiceCallId)) throw new ChatError(400, "Invalid voice call ID.");
          if (!options.store.getPreferences(ctx.person.id).localVoice) throw new ChatError(403, "Enable Local voice calls in Settings → Labs.");
        }
        if (body.followUp !== undefined) {
          if (!isFollowUpMode(body.followUp)) throw new ChatError(400, 'followUp must be "steer" or "queue".');
          if (voiceCallId !== undefined) throw new ChatError(400, "A voice call message cannot be a follow-up.");
          if (body.workItOut !== undefined && !isFlag(body.workItOut)) throw new ChatError(400, "workItOut must be true or false.");
          return json(chat.sendFollowUp(req.params.id!, body.text, attachmentIds, body.followUp, ctx.person.id, body.workItOut), 201);
        }
        return json(chat.send(req.params.id!, body.text, attachmentIds, { personId: ctx.person.id, voiceCallId }), 201);
      }),
    },
    "/api/threads/:id/follow-ups/:followUpId": {
      PATCH: api(async (req, _server, ctx) => {
        const body = await readJson(req);
        if (!isFollowUpMode(body.mode)) throw new ChatError(400, 'mode must be "steer" or "queue".');
        return json(chat.updateFollowUp(req.params.id!, req.params.followUpId!, body.mode, ctx.person.id));
      }),
      DELETE: noContentApi((req, ctx) => chat.removeFollowUp(req.params.id!, req.params.followUpId!, ctx.person.id)),
    },
    "/api/threads/:id/voice-calls/:callId": {
      GET: api((req, _server, ctx) => json(chat.getVoiceTranscript(req.params.id!, req.params.callId!, ctx.person.id))),
    },
    "/api/threads/:id/attachments": {
      POST: api(async (req, _server, ctx) => {
        const uploaded = await readUploadedFile(req);
        return json(chat.uploadAttachment(req.params.id!, uploaded, ctx.person.id), 201);
      }),
    },
    "/api/threads/:id/messages/:messageId/attachments": {
      POST: api(async (req, _server, ctx) => {
        const uploaded = await readUploadedFile(req);
        return json(chat.attachToMessage(req.params.id!, req.params.messageId!, uploaded, ctx.person.id), 201);
      }),
    },
    "/api/threads/:id/messages/:messageId/reactions": {
      PUT: api(async (req, _server, ctx) => {
        const { emoji, on } = await readJson(req);
        if (!isReaction(emoji)) throw new ChatError(400, "A reaction is one emoji, or the name of a custom one between colons.");
        if (typeof on !== "boolean") throw new ChatError(400, "Set on to true or false.");
        return json(chat.setReaction(req.params.id!, req.params.messageId!, emoji, on, ctx.person.id));
      }),
    },
    "/api/emoji": {
      GET: api((_req, _server, ctx) => json(options.emoji.list(ctx.person))),
      POST: api(async (req, _server, ctx) => {
        const form = await readForm(req, "Upload an emoji as multipart/form-data.");
        const { bytes } = await readFormFile(form);
        return json(options.emoji.add({ name: form.get("name"), description: form.get("description"), bytes }, ctx.person), 201);
      }),
    },
    "/api/emoji/:name": {
      PATCH: api(async (req, _server, ctx) => {
        const { description } = await readJson(req);
        return json(options.emoji.describe(req.params.name!, description, ctx.person));
      }),
      DELETE: noContentApi((req, ctx) => options.emoji.remove(req.params.name!, ctx.person)),
    },
    "/api/emoji/:name/image": {
      GET: api((req) => {
        const { image, mimeType } = options.emoji.image(req.params.name!);
        return new Response(image, {
          headers: {
            "content-type": mimeType,
            // The URL carries the emoji's version, so a new picture under an old name gets a new URL.
            "cache-control": "private, max-age=31536000, immutable",
            "content-security-policy": "default-src 'none'",
            "x-content-type-options": "nosniff",
          },
        });
      }),
    },
    "/api/threads/:id/messages/:messageId/group-suggestion": {
      POST: api(async (req, _server, ctx) => {
        const { start } = await readJson(req);
        if (typeof start !== "boolean") throw new ChatError(400, "Set start to true or false.");
        return json(chat.answerGroupSuggestion(req.params.id!, req.params.messageId!, start, ctx.person.id));
      }),
    },
    "/api/threads/:id/messages/:messageId/check-in": {
      POST: api(async (req, _server, ctx) => {
        const { active } = await readJson(req);
        if (typeof active !== "boolean") throw new ChatError(400, "Set active to true or false.");
        return json(chat.setCheckIn(req.params.id!, req.params.messageId!, active, ctx.person.id));
      }),
    },
    "/api/site-icons/:domain": {
      GET: api(async (req, _server, ctx) => {
        // The setting decides whether Skishes contacts a site, so the host checks it too.
        if (!options.store.getPreferences(ctx.person.id).siteIcons) throw new ChatError(404, "Site icons are off.");
        const icon = await options.siteIcons.get(req.params.domain!);
        return new Response(icon?.bytes ?? GLOBE_ICON, {
          headers: {
            "content-type": icon?.type ?? "image/svg+xml",
            "x-content-type-options": "nosniff",
            "content-security-policy": "default-src 'none'",
            "cache-control": `private, max-age=${icon ? 86_400 : 3_600}`,
          },
        });
      }),
    },
    "/api/attachments/:id": {
      GET: api((req, _server, ctx) => {
        const { attachment, fullPath, agentId } = chat.getAttachmentFile(req.params.id!, ctx.person.id);
        return fileResponse(new URL(req.url), attachment, options.agents.get(agentId, ctx.person.id), new Response(Bun.file(fullPath)));
      }),
    },
    "/api/attachments/:id/keep-as-app": {
      POST: api(async (req, _server, ctx) => {
        const { attachment, fullPath, agentId } = chat.getAttachmentFile(req.params.id!, ctx.person.id);
        const agent = ownAgent(agentId, ctx);
        const bytes = new Uint8Array(await Bun.file(fullPath).arrayBuffer());
        return json(options.apps.keep(agent, { name: attachment.name, mimeType: attachment.mimeType, bytes }), 201);
      }),
    },
    "/api/threads/:id/compact": {
      POST: api(async (req, _server, ctx) => json(await chat.compact(req.params.id!, ctx.person.id))),
    },
    "/api/threads/:id/messages/:messageId/retry": {
      POST: api((req, _server, ctx) => json(chat.retryAnswer(req.params.id!, req.params.messageId!, ctx.person.id), 201)),
    },
    "/api/threads/:id/interrupt": {
      POST: noContentApi((req, ctx) => chat.interrupt(req.params.id!, ctx.person.id)),
    },
    "/api/mcp": {
      POST: publicApi(async (req, server) => {
        if (!options.mcp) throw new ChatError(404, "The Skishes MCP server is not enabled.");
        server.timeout(req, 0);
        const auth = req.headers.get("authorization") ?? "";
        const match = /^Bearer\s+(.+)$/i.exec(auth);
        if (!match) return json({ error: "Missing Skishes run token." }, 401);
        const body = await readJson(req);
        try {
          const reply = await options.mcp.handleMessage(match[1]!.trim(), body);
          if (reply === null) return new Response(null, { status: 202 });
          return json(reply);
        } catch (error) {
          if (error instanceof McpAuthError) return json({ error: error.message }, 401);
          throw error;
        }
      }),
    },
    "/api/events": {
      GET: api((req, server, ctx) => eventStream(req, server, bus, options.auth, ctx, lockedEvents(ctx))),
    },
    "/api/*": publicApi(() => json({ error: "There is no such API route." }, 404)),
    ...pwaRoutes(),
    ...fontRoutes(),
  };
  if (options.web) Object.assign(routes, webRoutes(options.web));

  /**
   * One of the person's agents, for a route that reads or changes its content. A private Skish
   * that this session has not unlocked answers 423.
   */
  function ownAgent(id: string, ctx: AuthContext): Agent {
    const agent = agentMeta(id, ctx);
    if (agent.locked && !isUnlocked(agent)) throw new VaultLockedError(agent.personId, agent.id);
    return agent;
  }

  /** The files of a private Skish, which are in its vault, or null for a Skish with a workspace on disk. */
  function vaultFilesOf(agent: Agent): VaultFiles | null {
    return agent.locked ? new VaultFiles(options.store, { personId: agent.personId, agentId: agent.id }) : null;
  }

  /**
   * For a session's live events: whether an event is about a private Skish that the session has not
   * unlocked, so that its stream leaves the event out. It checks each event as it is sent.
   */
  function lockedEvents(ctx: AuthContext): (event: StreamEvent) => boolean {
    const session = streamScope(ctx);
    const personId = ctx.person.id;
    return (event) => {
      if (options.store.openVaultKeys().length === 0) return false;
      const vault = eventVault(event, personId);
      return vault !== null && !options.vaults.unlockedBy(session).has(vault);
    };
  }

  /** The open vault that an event's content comes from, or null. */
  function eventVault(event: StreamEvent, personId: string): string | null {
    const agentId = "agentId" in event ? event.agentId : "thread" in event ? event.thread.agentId : null;
    if (agentId) return options.store.isVaultOpen(personId, agentId) ? vaultKey(personId, agentId) : null;
    const threadId = "threadId" in event ? event.threadId : "message" in event ? event.message.threadId : null;
    return threadId ? options.store.asHost(() => options.store.vaultOfThread(threadId)) : null;
  }

  /**
   * Refuses to make or open a private Skish while sign-in is off. Every program on this computer
   * then shares one session, so a command of another Skish could read what the person opened.
   */
  function requirePrivateSignIn(ctx: AuthContext): void {
    if (ctx.sessionId === null) throw new AuthError(403, "Private Skishes need sign-in. Set a password on your You page first.");
  }

  /** Reads a new passcode for the private space, which must not be the person's account password. */
  async function readNewPasscode(body: Record<string, unknown>, ctx: AuthContext): Promise<string> {
    if (typeof body.passcode !== "string") throw new ChatError(400, "Enter a passcode.");
    if (await options.auth.isAccountPassword(ctx.person.id, body.passcode)) {
      throw new ChatError(400, "Choose a passcode that is not your account password.");
    }
    return body.passcode;
  }

  function readPasscode(body: Record<string, unknown>): string {
    if (typeof body.passcode !== "string") throw new ChatError(400, "Enter your private space's passcode.");
    return body.passcode;
  }

  function spaceStatus(ctx: AuthContext): PrivateSpaceStatus | null {
    const status = options.vaults.status(ctx.person.id);
    return status && { ...status, open: options.vaults.isUnlocked(streamScope(ctx), ctx.person.id) };
  }

  /** For a route that adds to the private space or changes it: this session has to have it open. */
  function requireOpenSpace(ctx: AuthContext): void {
    requirePrivateSignIn(ctx);
    if (!options.vaults.isUnlocked(streamScope(ctx), ctx.person.id)) throw new VaultLockedError("", "");
  }

  /** Runs `run` with the vaults that the session may read now, which a request can add to after it starts. */
  function asSessionNow<T>(ctx: AuthContext, run: () => T): T {
    const session = streamScope(ctx);
    return options.store.asViewer({ session, vaults: options.vaults.unlockedBy(session) }, run);
  }

  /** One of the person's agents, for a route that needs only its name, avatar, and settings. */
  function agentMeta(id: string, ctx: AuthContext): Agent {
    const agent = options.agents.get(id, ctx.person.id);
    if (!agent) throw new AgentNotFoundError(id);
    return agent;
  }

  /** Whether the current request's session may read a private Skish now. */
  function isUnlocked(agent: Agent): boolean {
    return options.store.isVaultOpen(agent.personId, agent.id) && options.store.canView(agent.personId, agent.id);
  }

  function systemPromptSettings(): SystemPromptSettings {
    const overrides = options.store.getSystemPromptOverrides();
    return {
      sections: PROMPT_SECTIONS.map((section) => ({
        id: section.id,
        label: section.label,
        when: promptSectionWhen(section),
        defaultText: section.text,
        text: overrides[section.id] ?? section.text,
        edited: overrides[section.id] !== undefined,
        ...(section.placeholders ? { placeholders: section.placeholders } : {}),
      })),
    };
  }

  function hostAccessEntries(person: { id: string; name: string }): HostAccessEntry[] {
    return options.agents.list(person.id).map((agent) => hostAccessEntry(person, agent));
  }

  function hostAccessEntry(person: { id: string; name: string }, agent: Agent): HostAccessEntry {
    return {
      personId: person.id,
      personName: person.name,
      agentId: agent.id,
      agentName: agent.name,
      avatar: agent.avatar,
      access: options.accessFor(agent),
      ...(agent.missingFolders ? { missingFolders: agent.missingFolders } : {}),
    };
  }

  function summary(agent: Agent): AgentSummary {
    return {
      id: agent.id,
      name: agent.name,
      avatar: agent.avatar,
      harness: agent.harness,
      harnessLabel: options.harnesses.get(agent.harness)?.label ?? agent.harness,
      model: agent.model,
      effort: agent.effort,
      fast: agent.fast,
      followsDefaultModel: agent.followsDefaultModel,
      contextWindow: agent.contextWindow,
      instructions: agent.instructions,
      memory: agent.memory,
      tools: agent.tools,
      taskPreauthorization: agent.taskPreauthorization,
      skillPermission: agent.skillPermission,
      webPermission: agent.webPermission,
      ...(agent.newWorkAllowed ? { newWorkAllowed: true } : {}),
      ...(agent.autoGmailLabels ? { autoGmailLabels: true } : {}),
      ...(agent.autoCalendarWrites ? { autoCalendarWrites: true } : {}),
      ...(agent.computer ? { computerEnabled: true } : {}),
      network: agent.access.network,
      builtInTools: agent.access.builtInTools,
      writableFolders: agent.access.writableFolders,
      readOnlyFolders: agent.access.readOnlyFolders ?? [],
      ...(agent.missingFolders ? { missingFolders: agent.missingFolders } : {}),
      access: options.accessFor(agent),
      voice: agent.voice,
      notifications: agent.notifications,
      skills: agent.skills,
      ...(agent.locked ? { locked: true as const, unlocked: isUnlocked(agent), runWhileLocked: agent.runWhileLocked } : {}),
    };
  }

  /** Saves a first default model for a person without one, so that an agent can follow it. */
  async function saveDefaultModel(personId: string): Promise<void> {
    if (options.store.getPreferences(personId).newAgentModel) return;
    const choice = defaultModelChoice(await Promise.all([...options.harnesses.values()].map(probeHarness)), null);
    // The person may have picked one while the providers answered.
    if (!options.harnesses.has(choice.harness) || options.store.getPreferences(personId).newAgentModel) return;
    const preferences = options.store.updatePreferences({ newAgentModel: choice }, personId);
    bus.publish({ type: "preferences.changed", preferences }, personId);
  }

  function ownerForProviders(ctx: AuthContext, what: string): void {
    if (ctx.person.role !== "owner" || ctx.sessionId === null) {
      throw new AuthError(403, `Sign in as the host owner to configure ${what}.`);
    }
  }

  function webProviderForEdit(ctx: AuthContext, id: string): WebProviderId {
    ownerForProviders(ctx, "web search");
    if (!isWebProviderId(id) || id === "local") throw new ChatError(404, "That web search provider is unavailable.");
    return id;
  }

  function modelProviderForEdit(ctx: AuthContext, id: string): string {
    ownerForProviders(ctx, "model providers");
    if (!(isModelProviderId(id) || isEndpointId(id)) || !options.harnesses.has(id)) throw new ChatError(404, "That model provider is unavailable.");
    return id;
  }

  function readAgentEdit(body: Record<string, unknown>, ctx: AuthContext): AgentEdit {
    const edit: AgentEdit = {};
    readField(body, edit, "name", isText, "The name must be text.");
    if (body.harness !== undefined) {
      if (typeof body.harness !== "string") throw new ChatError(400, "The harness must be text.");
      chat.checkHarness(body.harness, null);
      edit.harness = body.harness;
    }
    Object.assign(edit, readModelSettings(body));
    readField(body, edit, "followsDefaultModel", isFlag, "followsDefaultModel must be true or false.");
    readField(body, edit, "contextWindow", (value) => value === null || isContextWindow(value),
      `The context window must be a whole number of tokens from ${CONTEXT_WINDOW_RANGE.min.toLocaleString("en-US")} to ${CONTEXT_WINDOW_RANGE.max.toLocaleString("en-US")}.`);
    if (body.network !== undefined) {
      if (ctx.sessionId === null) throw new AuthError(403, "Sign in to change command networking.");
      if (typeof body.network !== "boolean") throw new ChatError(400, "Network access must be true or false.");
      edit.network = body.network;
    }
    readField(body, edit, "instructions", isText, "The instructions must be text.");
    if (body.memory !== undefined) {
      edit.memory = readMemorySettingsPatch(body.memory);
    }
    if (body.tools !== undefined) {
      edit.tools = readToolsPatch(body.tools);
    }
    if (body.builtInTools !== undefined) {
      if (ctx.sessionId === null) throw new AuthError(403, "Sign in to turn a Skish's web, shell, or file tools on or off.");
      edit.builtInTools = readBuiltInToolsPatch(body.builtInTools);
    }
    if (body.runWhileLocked !== undefined) {
      if (typeof body.runWhileLocked !== "boolean") throw new ChatError(400, "runWhileLocked must be true or false.");
      edit.runWhileLocked = body.runWhileLocked;
    }
    if (body.taskPreauthorization !== undefined) {
      if (ctx.sessionId === null) throw new AuthError(403, "Sign in to choose which schedule changes a Skish may make on its own.");
      edit.taskPreauthorization = readTaskPreauthorizationPatch(body.taskPreauthorization);
    }
    if (body.avatar !== undefined) {
      const avatar = parseAvatar(body.avatar);
      if (!avatar) throw new ChatError(400, "That avatar is not valid.");
      edit.avatar = avatar;
    }
    readField(body, edit, "voice", isLocalSpeechVoice, "Unknown local speech voice.");
    readField(body, edit, "notifications", isFlag, "notifications must be true or false.");
    readField(body, edit, "skillPermission", (value) => value === null || isSkillPermission(value), 'skillPermission must be "use", "ask", "own", "library", or null.');
    readField(body, edit, "newWorkAllowed", isFlag, "newWorkAllowed must be true or false.");
    readField(body, edit, "autoGmailLabels", isFlag, "autoGmailLabels must be true or false.");
    readField(body, edit, "autoCalendarWrites", isFlag, "autoCalendarWrites must be true or false.");
    readField(body, edit, "webPermission", (value) => value === null || isWebPermission(value), 'webPermission must be "ask", "allow", or null.');
    readField(body, edit, "skills", (value) => Array.isArray(value) && value.every(isText), "Skills must be a list of skill names.");
    return edit;
  }

  return Bun.serve({
    hostname: options.hostname,
    port: options.port,
    development: options.development ? { hmr: true, console: false } : false,
    routes: routes as never,
    fetch: () => new Response("Not found", { status: 404 }),
  });
}

/** Serves a private file: HTML as a sandboxed widget, safe types inline, everything else (and `?download=1`) as a download. */
async function fileResponse(
  url: URL,
  file: { name: string; mimeType: string },
  agent: Agent | null,
  content: Response,
): Promise<Response> {
  const forceDownload = url.searchParams.get("download") === "1";
  if (!forceDownload && file.mimeType === "text/html") {
    return pageResponse(await content.text(), file.name, agent);
  }
  const inline = !forceDownload && isInlineMime(file.mimeType);
  const headers: Record<string, string> = {
    "content-type": file.mimeType,
    "content-disposition": contentDisposition(file.name, inline),
    "x-content-type-options": "nosniff",
    "cache-control": PRIVATE_FILE_CACHE,
  };
  if (inline && file.mimeType !== "application/pdf") {
    headers["content-security-policy"] = "default-src 'none'";
  }
  for (const [name, value] of Object.entries(headers)) content.headers.set(name, value);
  return content;
}

/** The largest part of a file that Skishes reads into memory to send it. It streams a larger one, without a Content-Length. */
const BUFFERED_FILE_BYTES = 16 * 1024 * 1024;

/**
 * Answers with an open file, or with the one byte range that the request asks for, and closes it.
 * `Bun.file` does the same for a path, but it opens the path again and never closes a descriptor.
 */
function openedFile(req: Request, fd: number): Response {
  let streaming = false;
  try {
    const { size } = fstatSync(fd);
    const range = readRange(req.headers.get("range"), size);
    if (range === "unsatisfiable") return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
    const { start, end } = range ?? { start: 0, end: size };
    const init = range ? { status: 206, headers: { "content-range": `bytes ${start}-${end - 1}/${size}` } } : {};
    if (end - start > BUFFERED_FILE_BYTES) {
      streaming = true;
      return new Response(Readable.toWeb(createReadStream("", { fd, start, end: end - 1, autoClose: true })) as ReadableStream, init);
    }
    const bytes = Buffer.allocUnsafe(end - start);
    let length = 0;
    for (let read = -1; read !== 0 && length < bytes.length; length += read) read = readSync(fd, bytes, length, bytes.length - length, start + length);
    return new Response(bytes.subarray(0, length), init);
  } finally {
    if (!streaming) closeSync(fd);
  }
}

/** The single byte range in a Range header, with `end` exclusive. Null, for the whole file, when there is none or Skishes does not support it. */
function readRange(header: string | null, size: number): { start: number; end: number } | "unsatisfiable" | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header ?? "");
  if (!match || (!match[1] && !match[2])) return null;
  const last = match[2] ? Number(match[2]) : size - 1;
  if (!match[1]) return last === 0 || size === 0 ? "unsatisfiable" : { start: Math.max(0, size - last), end: size };
  const start = Number(match[1]);
  if (match[2] && last < start) return null;
  return start >= size ? "unsatisfiable" : { start, end: Math.min(last + 1, size) };
}

/**
 * Serves an agent's HTML as a sandboxed page, in an opaque origin with no network except the
 * `origins` that the person allowed for an app. An app's page
 * also gets its `bridge` script right after its doctype, before its own scripts, so that they
 * can use `window.skishes` at once. No referrer leaves the page, so the address of the page,
 * with its bridge token, never reaches the next page that the frame shows.
 *
 * A page can still open a tab on, or move its own frame to, another address, with data in that address. When the
 * agent's commands have no internet access, or the agent is private, the page goes inside a frame
 * that cannot be moved and cannot open tabs.
 */
function pageResponse(html: string, name: string, agent: Agent | null, bridge = "", origins: readonly string[] = []): Response {
  const sealed = !agent?.access.network || agent.locked;
  const start = (sealed ? SEALED_BASE : "") + bridge;
  const page = (start ? html.replace(LEADING_DOCTYPE, (doctype) => doctype + start) : html) + WIDGET_THEME_STYLE + WIDGET_SCRIPT + (sealed ? "" : OUTSIDE_LINKS_SCRIPT);
  return new Response(sealed ? sealedPage(page, name) : page, {
    headers: {
      "referrer-policy": "no-referrer",
      "content-type": "text/html; charset=utf-8",
      "content-disposition": contentDisposition(name, true),
      "x-content-type-options": "nosniff",
      "cache-control": PRIVATE_FILE_CACHE,
      "content-security-policy": sealed ? sealedCsp(appCsp(origins)) : appCsp(origins),
    },
  });
}

/**
 * Puts a page in a frame inside another page. The outer page's policy has no `frame-src`, so
 * `default-src 'none'` stops the frame from going anywhere, and the page inside takes the same
 * policy. The outer script passes the page's reports and its bridge up to the web app.
 */
function sealedPage(page: string, name: string): string {
  return (
    `<!doctype html><title>${Bun.escapeHTML(name)}</title>${WIDGET_THEME_STYLE}` +
    "<style>html,body{height:100%;margin:0;overflow:hidden}iframe{display:block;width:100%;height:100%;border:0}</style>" +
    "<script>addEventListener(\"message\",(event)=>{if(event.source===frames[0]&&parent!==window)parent.postMessage(event.data,\"*\",[...event.ports]);});</script>" +
    `<iframe sandbox="allow-scripts allow-forms" title="${Bun.escapeHTML(name)}" srcdoc="${Bun.escapeHTML(page)}"></iframe>`
  );
}

/** Only the saved HTML and inline styles are needed to draw a passive thumbnail. */
function pagePreviewResponse(html: string): Response {
  return new HTMLRewriter()
    .on("script, link, meta[http-equiv]", {
      element(element) {
        element.remove();
      },
    })
    .transform(new Response(html + WIDGET_THEME_STYLE + "<style>html{scrollbar-width:none!important}</style>", {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": PRIVATE_FILE_CACHE,
        "content-security-policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; form-action 'none'; base-uri 'none'",
        "x-content-type-options": "nosniff",
        "x-dns-prefetch-control": "off",
      },
    }));
}

/** Runs a workspace file operation, and turns a bad or missing path into a 400 or a 404. */
function inWorkspace<T>(run: () => T): T {
  try {
    return run();
  } catch (error) {
    if (error instanceof WorkspacePathError) throw new ChatError(error.status, error.message);
    const code = (error as { code?: unknown } | null)?.code;
    if (code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP") throw new ChatError(404, "That file or folder does not exist in the workspace.");
    throw error;
  }
}

/** A value that an app route found, or a 404. */
function found<T>(value: T | null): T {
  if (value === null) throw new ChatError(404, "There is no such page or version.");
  return value;
}

function appVersionParams(params: Record<string, string>): { slug: string; version: number } {
  const raw = params.version!;
  if (!/^[1-9]\d{0,8}$/.test(raw)) throw new ChatError(404, "There is no such page or version.");
  return { slug: params.slug!, version: Number(raw) };
}

/**
 * Rejects requests that could come from a web page on another site or an untrusted proxy:
 * a Host / X-Forwarded-Host header outside the allowed list (DNS rebinding), remote access
 * before the host owner sets a password, and state-changing requests without Skishes' client
 * header or from a cross-site Origin (CSRF).
 */
function checkRequest(req: Request, allowedHosts: Set<string>, auth: AuthService): Response | null {
  const host = req.headers.get("host") ?? "";
  const hostname = normalizeHostEntry(host);
  if (!hostname || !allowedHosts.has(hostname)) {
    const message =
      allowedHosts.size === LOCAL_HOSTS.size
        ? "Skishes only accepts local connections."
        : "This host address is not in Skishes' allowed hosts list.";
    return json({ error: message }, 403);
  }
  const rawForwardedHost = req.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  if (rawForwardedHost) {
    const forwardedHostname = normalizeHostEntry(rawForwardedHost);
    if (!forwardedHostname || !allowedHosts.has(forwardedHostname)) {
      return json({ error: "This host address is not in Skishes' allowed hosts list." }, 403);
    }
  }
  if (!isLocalRequest(req) && !auth.isAuthRequired()) {
    return json(
      { error: "Set a password in the You page from this computer before using Skishes remotely." },
      403,
    );
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    if (requestHeader(req.headers, "x-skishes-client") === null) {
      return json({ error: "Missing the x-skishes-client header." }, 403);
    }
    const origin = req.headers.get("origin")?.trim();
    if (origin) {
      const originHost = normalizeHostEntry(origin);
      if (!originHost || !allowedHosts.has(originHost)) {
        return json({ error: "Cross-site requests are not allowed." }, 403);
      }
    }
  }
  return null;
}

function eventStream(
  req: Request,
  server: Server<undefined>,
  bus: EventBus,
  auth: AuthService,
  ctx: AuthContext,
  hidden: (event: StreamEvent) => boolean,
): Response {
  server.timeout(req, 0);
  const encoder = new TextEncoder();
  let cleanup = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let deadline = ctx.expiresAt;
      let timer: ReturnType<typeof setTimeout>;
      const close = () => {
        cleanup();
        controller.close();
      };
      const write = (text: string) => {
        if (Date.now() >= deadline && ctx.sessionId) {
          deadline = auth.streamExpiresAt(ctx.sessionId);
          if (Date.now() >= deadline) {
            close();
            return false;
          }
        }
        try {
          controller.enqueue(encoder.encode(text));
          return true;
        } catch {
          cleanup();
          return false;
        }
      };
      const send = (event: StreamEvent) => hidden(event) || write(`data: ${JSON.stringify(event)}\n\n`);
      const unsubscribe = bus.subscribe(send, ctx.person.id);
      const unwatch = auth.watchStream(ctx, close);
      const schedulePing = () => {
        timer = setTimeout(() => {
          if (write(": ping\n\n")) schedulePing();
        }, Math.min(PING_MS, Math.max(0, deadline - Date.now())));
      };
      cleanup = () => {
        unsubscribe();
        unwatch();
        clearTimeout(timer);
        req.signal.removeEventListener("abort", close);
      };
      req.signal.addEventListener("abort", close, { once: true });
      schedulePing();
      send({ type: "ready" });
    },
    cancel() {
      cleanup();
    },
  });
  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    },
  });
}

function readCreateMemory(body: Record<string, unknown>): CreateMemoryRequest {
  if (!isMemoryBlock(body.block)) throw new ChatError(400, 'Choose either "notes" or "profile".');
  if (typeof body.text !== "string") throw new ChatError(400, "Memory text must be a string.");
  return { block: body.block, text: body.text };
}

function readUpdateMemory(body: Record<string, unknown>): UpdateMemoryRequest {
  const patch: UpdateMemoryRequest = {};
  readField(body, patch, "block", isMemoryBlock, 'Block must be "notes" or "profile".');
  readField(body, patch, "text", isText, "Memory text must be a string.");
  return patch;
}

function readMemorySettingsPatch(raw: unknown): Partial<AgentMemorySettings> {
  if (!isRecord(raw)) throw new ChatError(400, "Memory settings must be an object.");
  if (raw.profileLimit !== undefined) {
    throw new ChatError(400, "The About you limit belongs to the person and all of their agents share it. Change it in the memory settings (PATCH /api/memory/settings).");
  }
  const patch: Partial<AgentMemorySettings> = {};
  for (const key of ["notesLimit", "nudgeInterval"] as const) {
    readField(raw, patch, key, (limit) => typeof limit === "number", `${key} must be a number.`);
  }
  readField(raw, patch, "autoSave", (value) => typeof value === "boolean", "autoSave must be true or false.");
  return patch;
}

function readPersonMemorySettings(raw: unknown): Partial<PersonMemorySettings> {
  if (!isRecord(raw)) throw new ChatError(400, "Memory settings must be an object.");
  const patch: Partial<PersonMemorySettings> = {};
  readField(raw, patch, "profileLimit", (limit) => typeof limit === "number", "profileLimit must be a number.");
  return patch;
}

function readToolsPatch(raw: unknown): Partial<Record<SkishesToolId, boolean>> {
  if (!isRecord(raw)) throw new ChatError(400, "Tools must be an object mapping tool IDs to true or false.");
  const patch: Partial<Record<SkishesToolId, boolean>> = {};
  for (const [key, val] of Object.entries(raw)) {
    if (!isSkishesToolId(key)) throw new ChatError(400, `Unknown Skishes tool "${key}".`);
    if (typeof val !== "boolean") throw new ChatError(400, `Tool "${key}" must be true or false.`);
    patch[key] = val;
  }
  return patch;
}

function readBuiltInToolsPatch(raw: unknown): Partial<BuiltInTools> {
  if (!isRecord(raw)) throw new ChatError(400, "builtInTools must be an object such as { \"shell\": false }.");
  const patch: Partial<BuiltInTools> = {};
  for (const [key, val] of Object.entries(raw)) {
    if (!isBuiltInToolId(key)) throw new ChatError(400, `Unknown built-in tool "${key}". Use web, shell, or files.`);
    if (typeof val !== "boolean") throw new ChatError(400, `"${key}" must be true or false.`);
    patch[key] = val;
  }
  return patch;
}

function readTaskPreauthorizationPatch(raw: unknown): Partial<TaskPreauthorization> {
  if (!isRecord(raw)) throw new ChatError(400, "taskPreauthorization must be an object such as { \"pauseResume\": true }.");
  const patch: Partial<TaskPreauthorization> = {};
  for (const [key, val] of Object.entries(raw)) {
    if (!(key in NO_TASK_PREAUTHORIZATION)) throw new ChatError(400, `Unknown schedule change "${key}". Use pauseResume, changeTime, or oneTime.`);
    if (typeof val !== "boolean") throw new ChatError(400, `"${key}" must be true or false.`);
    patch[key as keyof TaskPreauthorization] = val;
  }
  return patch;
}

function readCreateTask(body: Record<string, unknown>): CreateScheduledTaskRequest {
  if (typeof body.name !== "string") throw new ChatError(400, "Give the scheduled task a name.");
  const patch = readUpdateTask(body);
  if (patch.schedule === undefined) throw new ChatError(400, "Include a schedule for the task.");
  const prompt = patch.prompt ?? "";
  if (!prompt.trim() && !patch.script) {
    throw new ChatError(400, "Provide a prompt, a workspace script, or both for this scheduled task.");
  }
  // The patch holds only the fields that the request sent, so the spread adds no others.
  return { name: body.name, prompt, ...patch, schedule: patch.schedule };
}

function readUpdateTask(body: Record<string, unknown>): UpdateScheduledTaskRequest {
  const patch: UpdateScheduledTaskRequest = {};
  readField(body, patch, "name", isText, "The task name must be text.");
  readField(body, patch, "prompt", isText, "The task prompt must be text.");
  readField(body, patch, "script", isTextOrNull, "The task script must be text or null.");
  if (body.schedule !== undefined) {
    patch.schedule = body.schedule as UpdateScheduledTaskRequest["schedule"];
  }
  readField(body, patch, "enabled", isFlag, "Enabled must be true or false.");
  readField(body, patch, "harness", isTextOrNull, "The harness must be text or null.");
  Object.assign(patch, readModelSettings(body));
  readField(body, patch, "notifyFailures", isFlag, "Failure notices must be on or off.");
  readField(body, patch, "reporting", (value) => value === "always" || value === "when-needed", 'Reporting must be "always" or "when-needed".');
  return patch;
}

function readSource(value: unknown): "chat" | "schedule" | undefined {
  if (value === undefined) return undefined;
  if (value === "chat" || value === "schedule") return value;
  throw new ChatError(400, 'Thread source must be "chat" or "schedule".');
}

function readThreadTitle(value: unknown): string {
  if (typeof value !== "string") throw new ChatError(400, "Enter a thread title.");
  const title = value.replace(/\s+/g, " ").trim();
  if (!title || /\p{Cc}/u.test(title)) throw new ChatError(400, "Enter a thread title.");
  if (title.length > MAX_THREAD_TITLE_LENGTH) {
    throw new ChatError(400, `Use ${MAX_THREAD_TITLE_LENGTH} characters or fewer for the thread title.`);
  }
  return title;
}

function readGroup(body: Record<string, unknown>): CreateGroupRequest {
  const { memberIds, title } = body;
  if (!Array.isArray(memberIds) || !memberIds.every((id) => typeof id === "string")) {
    throw new ChatError(400, "Send the IDs of the group's agents as memberIds.");
  }
  return { memberIds, ...(title !== undefined ? { title: readThreadTitle(title) } : {}) };
}

function readThreadPatch(body: Record<string, unknown>): UpdateThreadRequest {
  const patch: UpdateThreadRequest = readChoice(body);
  if (body.title !== undefined) patch.title = readThreadTitle(body.title);
  readField(body, patch, "settled", isFlag, "Settled must be true or false.");
  readField(body, patch, "pinned", isFlag, "Pinned must be true or false.");
  if (patch.settled && patch.pinned) throw new ChatError(400, "A settled thread cannot be pinned.");
  return patch;
}

/** A page size from a query string: a positive whole number, lowered to the largest page that the host serves. */
function readPageLimit(value: string | null): number | undefined {
  if (value === null) return undefined;
  const limit = Number(value);
  if (!Number.isInteger(limit) || limit < 1) throw new ChatError(400, "The limit must be a whole number of at least 1.");
  return Math.min(limit, MAX_MESSAGE_PAGE_SIZE);
}

function readAttachmentIds(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || !item.trim())) {
    throw new ChatError(400, "Attachment IDs must be an array of strings.");
  }
  return value as string[];
}

function readSkillText(body: Record<string, unknown>): string {
  if (typeof body.content !== "string") throw new ChatError(400, "Send the skill's SKILL.md text as content.");
  return body.content;
}

/** Reads a multipart form, or rejects the request with `wrongType` when it sends another type of body. */
async function readForm(req: Request, wrongType: string): Promise<Awaited<ReturnType<Request["formData"]>>> {
  const type = req.headers.get("content-type") ?? "";
  if (!type.toLowerCase().includes("multipart/form-data")) throw new ChatError(400, wrongType);
  try {
    return await req.formData();
  } catch {
    throw new ChatError(400, "Could not read the uploaded form data.");
  }
}

/** Reads an uploaded skill folder: "file" fields, each with a "path" field in the same order. */
async function readSkillUpload(req: Request): Promise<SkillUpload[]> {
  const form = await readForm(req, "Upload skill files as multipart/form-data.");
  const files = form.getAll("file");
  const paths = form.getAll("path");
  if (files.length === 0 || files.length !== paths.length) throw new ChatError(400, 'Send each "file" with a "path" field.');
  return Promise.all(files.map(async (file, index) => {
    const path = paths[index];
    if (!(file instanceof File) || typeof path !== "string") throw new ChatError(400, 'Send each "file" with a "path" field.');
    return { path, bytes: new Uint8Array(await file.arrayBuffer()) };
  }));
}

async function readUploadedFile(req: Request): Promise<{ name: string; mimeType: string | null; bytes: Uint8Array }> {
  return readFormFile(await readForm(req, "Upload files as multipart/form-data."));
}

async function readFormFile(form: Awaited<ReturnType<typeof readForm>>): Promise<{ name: string; mimeType: string | null; bytes: Uint8Array }> {
  const file = form.get("file");
  if (!(file instanceof File)) {
    throw new ChatError(400, 'Include a file in the "file" form field.');
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  return { name: file.name || "attachment", mimeType: file.type || null, bytes };
}

/** Reads the harness, model, reasoning level, and fast mode that a conversation asks for. */
function readChoice(body: Record<string, unknown>): ModelSettings & { harness?: string } {
  const choice: { harness?: string } = {};
  readField(body, choice, "harness", isText, "The harness must be text.");
  return Object.assign(choice, readModelSettings(body));
}

type ModelSettings = { model?: string | null; effort?: string | null; fast?: boolean };

/** Reads the optional model, reasoning level, and fast mode of a request. */
function readModelSettings(body: Record<string, unknown>): ModelSettings {
  const model = readModel(body.model);
  const effort = readEffort(body.effort);
  const fast = readFast(body.fast);
  return {
    ...(model !== undefined ? { model } : {}),
    ...(effort !== undefined ? { effort } : {}),
    ...(fast !== undefined ? { fast } : {}),
  };
}

/** The fields of a request body that have the type that `types` names, such as the text fields of an optional edit. */
function pickFields<S extends Record<string, "string" | "boolean">>(
  body: Record<string, unknown>,
  types: S,
): { [K in keyof S]?: S[K] extends "string" ? string : boolean } {
  return Object.fromEntries(Object.entries(types).filter(([key, type]) => typeof body[key] === type).map(([key]) => [key, body[key]])) as never;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string";
const isTextOrNull = (value: unknown) => value === null || typeof value === "string";
const isFlag = (value: unknown): value is boolean => typeof value === "boolean";

/** Copies an optional field of a request into `patch`, and rejects the request when `valid` does not accept it. */
function readField<T, K extends keyof T & string>(
  body: Record<string, unknown>,
  patch: T,
  key: K,
  valid: (value: unknown) => boolean,
  message: string,
): void {
  if (body[key] === undefined) return;
  if (!valid(body[key])) throw new ChatError(400, message);
  patch[key] = body[key] as T[K];
}

/** Reads an optional reasoning level, such as "high", or null for the model's default. */
function readEffort(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value === "string" && /^[a-z]{1,16}$/.test(value)) return value;
  throw new ChatError(400, 'The reasoning level must be a word such as "high", or null.');
}

function readFast(value: unknown): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "boolean") return value;
  throw new ChatError(400, "Fast mode must be true or false.");
}

function readEnabled(body: Record<string, unknown>): boolean {
  if (typeof body.enabled !== "boolean") throw new ChatError(400, "Choose on or off.");
  return body.enabled;
}

function readPreferencesPatch(body: Record<string, unknown>): UpdatePreferencesRequest {
  const patch: UpdatePreferencesRequest = {};
  readField(body, patch, "theme", isThemePreference, 'Theme must be "system", "light", or "dark".');
  readField(body, patch, "palette", isPalette, `Palette must be one of: ${PALETTES.join(", ")}.`);
  readField(body, patch, "avatarAccent", isFlag, "avatarAccent must be true or false.");
  readField(body, patch, "accentCursor", isFlag, "accentCursor must be true or false.");
  readField(body, patch, "avatarGaze", isAvatarGaze, "avatarGaze must be { x, y }, a point on the disk of radius 1.");
  readField(body, patch, "avatarSleep", isFlag, "avatarSleep must be true or false.");
  readField(body, patch, "font", isFontPreference, "Unknown font.");
  readField(body, patch, "sidebarThreads", isFlag, "sidebarThreads must be true or false.");
  readField(body, patch, "siteIcons", isFlag, "siteIcons must be true or false.");
  readField(body, patch, "contextStats", isFlag, "contextStats must be true or false.");
  readField(body, patch, "localVoice", isFlag, "localVoice must be true or false.");
  readField(body, patch, "voiceInterruption", isVoiceInterruption, "voiceInterruption must be \"speech\" or \"tap\".");
  readField(body, patch, "voiceProgress", isFlag, "voiceProgress must be true or false.");
  readField(body, patch, "confetti", isFlag, "confetti must be true or false.");
  readField(
    body,
    patch,
    "confettiIntensity",
    isConfettiIntensity,
    `confettiIntensity must be a whole number from ${CONFETTI_INTENSITY.min} to ${CONFETTI_INTENSITY.max}.`,
  );
  readField(body, patch, "skillPermission", isSkillPermission, 'skillPermission must be "use", "ask", "own", or "library".');
  readField(body, patch, "webPermission", isWebPermission, 'webPermission must be "ask" or "allow".');
  readField(body, patch, "followUp", isFollowUpMode, 'followUp must be "steer" or "queue".');
  readField(
    body,
    patch,
    "pinnedAgents",
    isPinnedAgents,
    `pinnedAgents must be a list of at most ${MAX_PINNED_AGENTS} different agent IDs.`,
  );
  if (body.newAgentModel !== undefined) {
    const value = body.newAgentModel;
    if (value === null) {
      patch.newAgentModel = null;
    } else {
      if (typeof value !== "object" || Array.isArray(value)) {
        throw new ChatError(400, "newAgentModel must be a model choice or null.");
      }
      const choice = value as Record<string, unknown>;
      if (typeof choice.harness !== "string" || !choice.harness.trim()) {
        throw new ChatError(400, "newAgentModel needs a provider.");
      }
      patch.newAgentModel = {
        harness: choice.harness.trim(),
        model: readModel(choice.model) ?? null,
        effort: readEffort(choice.effort) ?? null,
        fast: readFast(choice.fast) ?? false,
      };
    }
  }
  return patch;
}

/** Reads an optional model field: a model ID, null for the harness's default, or undefined. */
function readModel(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value === "string" && value.trim()) return value.trim();
  throw new ChatError(400, "The model must be a model ID or null.");
}

/** Reads the Google services to connect. A request without a list asks for Gmail, as before Calendar. */
function parseGoogleServices(raw: unknown): GoogleServiceId[] {
  if (raw === undefined) return ["gmail"];
  const known = new Set<string>(GOOGLE_SERVICES.map((service) => service.id));
  if (!Array.isArray(raw) || raw.length === 0 || !raw.every((item) => typeof item === "string" && known.has(item))) {
    throw new ChatError(400, `services must list one or more of: ${[...known].join(", ")}.`);
  }
  return raw as GoogleServiceId[];
}

function readCompactionSettings(body: Record<string, unknown>): CompactionSettingsPatch {
  const patch: CompactionSettingsPatch = {};
  readField(body, patch, "enabled", isFlag, "enabled must be true or false.");
  const whole = (value: unknown, range: { min: number; max: number }, what: string) => {
    if (typeof value !== "number" || !Number.isInteger(value) || value < range.min || value > range.max) {
      throw new ChatError(400, `${what} must be a whole number from ${range.min.toLocaleString("en-US")} to ${range.max.toLocaleString("en-US")}.`);
    }
    return value;
  };
  if (body.percent !== undefined) patch.percent = whole(body.percent, COMPACTION_PERCENT_RANGE, "The percentage");
  if (body.fallbackTokens !== undefined) patch.fallbackTokens = whole(body.fallbackTokens, COMPACTION_FALLBACK_RANGE, "The token budget");
  return patch;
}

/** The new text for each section by ID, with the section's default text for comparison. */
function readSystemPromptPatch(body: Record<string, unknown>): Record<string, { text: string | null; defaultText: string }> {
  const sections = body.sections;
  if (!sections || typeof sections !== "object" || Array.isArray(sections)) {
    throw new ChatError(400, "sections must map section IDs to text or null.");
  }
  const patch: Record<string, { text: string | null; defaultText: string }> = {};
  for (const [id, text] of Object.entries(sections)) {
    const section = PROMPT_SECTIONS.find((item) => item.id === id);
    if (!section) throw new ChatError(400, `There is no system prompt section named ${id}.`);
    if (text !== null && typeof text !== "string") throw new ChatError(400, "Each section must be text or null.");
    if (typeof text === "string" && text.length > SYSTEM_PROMPT_SECTION_LENGTH) {
      throw new ChatError(400, `Keep each section under ${SYSTEM_PROMPT_SECTION_LENGTH.toLocaleString("en-US")} characters.`);
    }
    patch[id] = { text, defaultText: section.text };
  }
  return patch;
}

function readTitleSettings(body: Record<string, unknown>): TitleSettingsPatch {
  const patch: TitleSettingsPatch = {};
  for (const key of ["harness", "model"] as const) {
    const value = body[key];
    if (value === undefined) continue;
    if (value !== null && (typeof value !== "string" || !value.trim())) throw new ChatError(400, `${key} must be a name or null.`);
    patch[key] = value === null ? null : value.trim();
  }
  return patch;
}

function readUpdateSettings(body: Record<string, unknown>): UpdateSettingsPatch {
  const patch: UpdateSettingsPatch = {};
  if (body.channel !== undefined) {
    if (!isReleaseChannel(body.channel)) throw new UpdateError('The channel must be "stable" or "dev".', 400);
    patch.channel = body.channel;
  }
  if (body.autoCheck !== undefined) {
    if (typeof body.autoCheck !== "boolean") throw new UpdateError("autoCheck must be true or false.", 400);
    patch.autoCheck = body.autoCheck;
  }
  if (body.keepBackups !== undefined) patch.keepBackups = readBackupCount(body.keepBackups, 0, "keepBackups");
  return patch;
}

/** A whole number of backups to keep, from `min` to MAX_KEEP_BACKUPS. */
function readBackupCount(value: unknown, min: number, key: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > MAX_KEEP_BACKUPS) {
    throw new UpdateError(`${key} must be a whole number from ${min} to ${MAX_KEEP_BACKUPS}.`, 400);
  }
  return value;
}

async function readJson(req: Request): Promise<Record<string, unknown>> {
  const text = await req.text();
  if (!text) return {};
  const value: unknown = JSON.parse(text);
  if (!isRecord(value)) throw new ChatError(400, "The request body must be a JSON object.");
  return value;
}

function json(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return Response.json(body, { status, ...(headers ? { headers } : {}) });
}

function requestOrigin(req: Request): string {
  const url = new URL(req.url);
  const forwardedHost = req.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const host = forwardedHost || req.headers.get("host")?.trim();
  const forwardedProto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  const proto = forwardedProto === "https" || forwardedProto === "http" ? forwardedProto : url.protocol.replace(/:$/, "");
  if (host) return `${proto}://${host}`;
  return url.origin;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function oauthHtmlPage(title: string, message: string, ok: boolean): Response {
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)} · Skishes</title>
  <style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #141413; color: #f2f1ec; display: grid; place-items: center; min-height: 100vh; padding: 24px; }
    main { max-width: 460px; width: 100%; padding: 24px; border-radius: 16px; border: 1px solid rgba(255,255,255,0.12); background: #1c1c1a; }
    h1 { margin: 0 0 10px; font-size: 18px; color: ${ok ? "#7ee0a1" : "#ff9b9b"}; }
    p { margin: 0 0 18px; font-size: 14.5px; line-height: 1.5; color: #c7c5bc; }
    a { display: inline-block; padding: 8px 14px; border-radius: 10px; background: #f2f1ec; color: #141413; text-decoration: none; font-size: 14px; font-weight: 500; }
  </style>
</head>
<body>
  <main>
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(message)}</p>
    <a href="/">Return to Skishes</a>
  </main>
</body>
</html>`;
  return new Response(html, {
    status: ok ? 200 : 400,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function isPlaceList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

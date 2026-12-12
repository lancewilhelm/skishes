import { ComputerError, type ComputerService } from "./computers/service.ts";
import {
  COMPACTION_FALLBACK_RANGE,
  COMPACTION_PERCENT_RANGE,
  type CompactionSettingsPatch,
  type TitleSettingsPatch,
  GOOGLE_SERVICES,
  MAX_THREAD_TITLE_LENGTH,
  type GoogleServiceId,
  isFontPreference,
  isLocalSpeechVoice,
  isVoiceInterruption,
  CONFETTI_INTENSITY,
  isConfettiIntensity,
  isMemoryBlock,
  isSkishesToolId,
  isReaction,
  isReleaseChannel,
  isPalette,
  PALETTES,
  isThemePreference,
  parseAvatar,
  type AgentMemorySettings,
  type AgentSummary,
  type ApproveMemoryRequest,
  type CreateMemoryRequest,
  type CreateScheduledTaskRequest,
  type HarnessInfo,
  type HealthInfo,
  type SkishesToolId,
  type StreamEvent,
  type UpdateMemoryRequest,
  type UpdatePreferencesRequest,
  type UpdateScheduledTaskRequest,
  type UpdateSettingsPatch,
  type UpdateThreadRequest,
} from "@skishes/protocol";
import { requestHeader } from "./legacy.ts";
import type { HTMLBundle, Server } from "bun";
import {
  type Agent,
  AgentConfigError,
  type AgentEdit,
  AgentInputError,
  AgentNotFoundError,
  type Agents,
} from "./agents.ts";
import { AppError, type Apps } from "./apps.ts";
import {
  contentDisposition,
  isInlineMime,
  listWorkspaceFiles,
  removeWorkspaceFile,
  resolveWorkspaceFile,
} from "./attachments.ts";
import { AuthError, isLocalRequest, streamScope, type AuthContext, type AuthService } from "./auth.ts";
import type { EventBus } from "./bus.ts";
import { ChatError, type ChatService, MAX_MESSAGE_PAGE_SIZE } from "./chat.ts";
import { normalizeHostEntry, VERSION } from "./config.ts";
import { fontRoutes } from "./fonts.ts";
import type { HarnessAdapter } from "./harness/types.ts";
import { McpClientError } from "./mcp/client.ts";
import { readMcpToolNames, type McpConnections } from "./mcp/connections.ts";
import { McpAuthError, type McpServer } from "./mcp/server.ts";
import type { MemoryBackend } from "./memory.ts";
import type { ConnectionService } from "./messaging/connections.ts";
import { isModelProviderId, ModelProviderInputError, type ModelProviderSettings } from "./model-provider-settings.ts";
import type { GoogleAccount } from "./plugins/google.ts";
import type { PushService } from "./push.ts";
import { pwaRoutes } from "./pwa.ts";
import type { PendingRequestService } from "./requests.ts";
import type { Scheduler } from "./scheduler.ts";
import { SecretError, type SecretStore } from "./secrets.ts";
import type { SpeechWorker } from "./speech-setup.ts";
import type { Store } from "./store.ts";
import { UpdateError, type Updater } from "./updater.ts";
import type { HostLog } from "./host-log.ts";
import type { SkillInstaller } from "./skill-install.ts";
import { SkillError, type SkillLibrary, type SkillUpload } from "./skills.ts";
import { localVoice, voiceCapture } from "./voice.ts";
import { webRoutes } from "./web-assets.ts";

interface HttpOptions {
  providerSettings: ModelProviderSettings;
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
  skills: SkillLibrary;
  skillInstaller: SkillInstaller;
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
/** HTML runs as a widget in an opaque origin: inline code and data only, no network, no forms. */
const WIDGET_CSP =
  "sandbox allow-scripts allow-forms; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
  "img-src data: blob:; font-src data:; media-src data: blob:; form-action 'none'; base-uri 'none'";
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
 * The doctype at the start of a page, after any whitespace and comments, or the empty start
 * of a page without one. A comment cannot contain "-->", so each one matches in one way only.
 */
const LEADING_DOCTYPE = /^(?:\uFEFF?(?:\s|<!--(?:(?!-->)[\s\S])*-->)*<!doctype[^>]*>)?/i;
/** A bridge token, which the web app makes at random for each load of an app's frame. */
const BRIDGE_TOKEN = /^[A-Za-z0-9_-]{16,64}$/;

/**
 * `window.skishes.records` for an app's page that the web app loaded with `?bridge=<token>`.
 * The bridge sends the token to the web app with one end of a new message channel, and every
 * call, answer, and change notice then uses that channel. The web app makes a new token for
 * each load and accepts it once, so a page that the frame goes to next cannot reach the
 * records, even when it is given the token. Without a well-formed token, or outside a frame,
 * every call fails.
 */
function appBridgeScript(req: Request): string {
  const param = new URL(req.url).searchParams.get("bridge");
  const token = param !== null && BRIDGE_TOKEN.test(param) ? param : null;
  return (
    `<script>(()=>{const token=${JSON.stringify(token)};let next=0,port=null;const pending=new Map(),listeners=new Set();` +
    "if(token&&parent!==window){const channel=new MessageChannel();port=channel.port1;" +
    "port.onmessage=(event)=>{const m=event.data;if(!m||typeof m!==\"object\")return;" +
    "if(m.type===\"skishes:records-result\"){const p=pending.get(m.requestId);if(!p)return;pending.delete(m.requestId);" +
    "if(m.ok)p.resolve(m.result);else p.reject(new Error(String(m.error)));}" +
    "else if(m.type===\"skishes:records-changed\"&&typeof m.collection===\"string\"){for(const listener of listeners){try{listener(m.collection)}catch(error){console.error(error)}}}};" +
    "parent.postMessage({type:\"skishes:bridge\",token},\"*\",[channel.port2]);}" +
    "const call=(op,collection,id,data)=>new Promise((resolve,reject)=>{" +
    "if(!port)return reject(new Error(\"Open this page in Skishes to use its data.\"));" +
    "const requestId=++next;port.postMessage({type:\"skishes:records\",requestId,op,collection,id,data});pending.set(requestId,{resolve,reject});});" +
    "window.skishes={records:{list:(collection)=>call(\"list\",collection)," +
    "put:(collection,data,id)=>call(\"put\",collection,id,data)," +
    "delete:(collection,id)=>call(\"delete\",collection,id).then(()=>{})," +
    "onChange:(listener)=>{listeners.add(listener);return()=>listeners.delete(listener)}}};window.staf=window.skishes;})();</script>"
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
      if (error instanceof AuthError || error instanceof ChatError || error instanceof SecretError || error instanceof AppError || error instanceof ComputerError) {
        return json({ error: error.message }, error.status);
      }
      if (error instanceof AgentNotFoundError) return json({ error: error.message }, 404);
      if (error instanceof SkillError) return json({ error: error.message }, error.status);
      if (error instanceof UpdateError) return json({ error: error.message }, error.status);
      if (error instanceof McpClientError) return json({ error: error.message }, error.status === 401 ? 422 : error.status);
      if (error instanceof AgentInputError || error instanceof AgentConfigError || error instanceof ModelProviderInputError) {
        return json({ error: error.message }, 400);
      }
      if (error instanceof SyntaxError) return json({ error: "The request body is not valid JSON." }, 400);
      console.error(error);
      return json({ error: "Something went wrong in Skishes." }, 500);
    }
  };

  const publicApi = (handler: (req: Bun.BunRequest, server: Server<undefined>) => Response | Promise<Response>) =>
    async (req: Bun.BunRequest, server: Server<undefined>): Promise<Response> => {
      const rejected = checkRequest(req, allowedHosts, options.auth);
      if (rejected) return rejected;
      return handleErrors(() => handler(req, server));
    };

  const api = (
    handler: (req: Bun.BunRequest, server: Server<undefined>, ctx: AuthContext) => Response | Promise<Response>,
  ) =>
    async (req: Bun.BunRequest, server: Server<undefined>): Promise<Response> => {
      const rejected = checkRequest(req, allowedHosts, options.auth);
      if (rejected) return rejected;
      return handleErrors(() => {
        const ctx = options.auth.authenticate(req);
        if (!ctx) return json({ error: "Sign in to continue." }, 401);
        const expected = requestHeader(req.headers, "x-skishes-session");
        if (expected !== null && expected !== streamScope(ctx)) return json({ error: "Session changed." }, 401);
        return handler(req, server, ctx);
      });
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
        const { device } = await readJson(req);
        if (device !== "cpu" && device !== "cuda") throw new ChatError(400, "Choose CPU or CUDA for local speech.");
        return json(await options.speech.install(device));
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
    "/api/updates": {
      GET: ownerApi(() => json(options.updater.status())),
      PATCH: ownerApi(async (req) => json(options.updater.saveSettings(readUpdateSettings(await readJson(req))))),
    },
    "/api/settings/labs/computers": {
      GET: ownerApi(() => json(options.computers.lab())),
      PATCH: ownerApi(async (req) => json(options.computers.setLab(readEnabled(await readJson(req))))),
    },
    "/api/settings/labs/computers/install": {
      POST: ownerApi(() => json(options.computers.install())),
    },
    "/api/agents/:id/computer": {
      GET: api((req, _server, ctx) => json(options.computers.status(ownAgent(req.params.id!, ctx)))),
      PATCH: api(async (req, _server, ctx) => {
        const enabled = readEnabled(await readJson(req));
        const next = options.computers.setAgent(ownAgent(req.params.id!, ctx), enabled);
        bus.publish({ type: "agents.changed" }, ctx.person.id);
        return json(next);
      }),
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
    "/api/updates/check": {
      POST: ownerApi(async () => json(await options.updater.check())),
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
          {
            ...(typeof body.name === "string" ? { name: body.name } : {}),
            ...(typeof body.username === "string" ? { username: body.username } : {}),
            ...(typeof body.currentPassword === "string" ? { currentPassword: body.currentPassword } : {}),
            ...(typeof body.newPassword === "string" ? { newPassword: body.newPassword } : {}),
          },
          ctx.sessionId !== null,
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
    "/api/people/:id/mcp": {
      PATCH: ownerApi(async (req) => {
        const enabled = readEnabled(await readJson(req));
        options.mcpConnections.setPersonEnabled(req.params.id!, enabled);
        return json({ enabled });
      }),
    },
    "/api/people/:id": {
      DELETE: api(async (req, _server, ctx) => {
        await options.auth.deletePerson(ctx.person, req.params.id!);
        options.computers.stopPerson(req.params.id!);
        return new Response(null, { status: 204 });
      }),
    },
    "/api/preferences": {
      GET: api((_req, _server, ctx) => json(options.store.getPreferences(ctx.person.id))),
      PATCH: api(async (req, _server, ctx) => {
        const patch = readPreferencesPatch(await readJson(req));
        if (patch.newAgentModel) chat.checkHarness(patch.newAgentModel.harness, null);
        const preferences = options.store.updatePreferences(patch, ctx.person.id);
        bus.publish({ type: "preferences.changed", preferences }, ctx.person.id);
        return json(preferences);
      }),
    },
    "/api/push/status": {
      GET: api((_req, _server, ctx) => json(options.push.getStatus(ctx.person.id))),
    },
    "/api/push/subscriptions": {
      POST: api(async (req, _server, ctx) => {
        const body = await readJson(req);
        const keysRaw = body.keys;
        if (typeof keysRaw !== "object" || keysRaw === null || Array.isArray(keysRaw)) {
          throw new ChatError(400, "Push subscription keys must be an object.");
        }
        const keys = keysRaw as Record<string, unknown>;
        return json(
          options.push.subscribe(ctx.person.id, {
            endpoint: typeof body.endpoint === "string" ? body.endpoint : "",
            keys: {
              p256dh: typeof keys.p256dh === "string" ? keys.p256dh : "",
              auth: typeof keys.auth === "string" ? keys.auth : "",
            },
            ...(typeof body.label === "string" ? { label: body.label } : {}),
          }),
          201,
        );
      }),
      DELETE: api(async (req, _server, ctx) => {
        const body = await readJson(req);
        options.push.unsubscribe(ctx.person.id, {
          ...(typeof body.id === "string" ? { id: body.id } : {}),
          ...(typeof body.endpoint === "string" ? { endpoint: body.endpoint } : {}),
        });
        return new Response(null, { status: 204 });
      }),
    },
    "/api/push/preferences": {
      PATCH: api(async (req, _server, ctx) => {
        const body = await readJson(req);
        const patch: Partial<{ scheduled: boolean; approvals: boolean; replies: boolean }> = {};
        for (const key of ["scheduled", "approvals", "replies"] as const) {
          if (body[key] !== undefined) {
            if (typeof body[key] !== "boolean") {
              throw new ChatError(400, `Notification setting "${key}" must be true or false.`);
            }
            patch[key] = body[key];
          }
        }
        return json(options.push.updatePreferences(ctx.person.id, patch));
      }),
    },
    "/api/push/test": {
      POST: api(async (_req, _server, ctx) => json(await options.push.sendTest(ctx.person.id))),
    },
    "/api/push/presence": {
      POST: api(async (req, _server, ctx) => {
        const body = await readJson(req);
        const clientId = typeof body.clientId === "string" ? body.clientId.trim().slice(0, 80) : "";
        if (!clientId) throw new ChatError(400, "clientId is required.");
        const threadId =
          typeof body.threadId === "string" && body.threadId.trim() ? body.threadId.trim() : null;
        options.push.setActiveThread(ctx.person.id, clientId, threadId);
        return new Response(null, { status: 204 });
      }),
    },
    "/api/agents": {
      GET: api((_req, _server, ctx) => json(options.agents.list(ctx.person.id).map(summary))),
      POST: api(async (req, _server, ctx) => {
        const edit = readAgentEdit(await readJson(req), ctx);
        // Without a harness, the agent takes the person's default model for new agents.
        const preferred = edit.harness === undefined ? options.store.getPreferences(ctx.person.id).newAgentModel : null;
        const harness = edit.harness ?? (preferred && options.harnesses.has(preferred.harness) ? preferred.harness : undefined);
        const fallback = harness === preferred?.harness ? preferred : null;
        if (edit.name === undefined || harness === undefined) {
          throw new ChatError(400, "Give the agent a name and a harness.");
        }
        const agent = options.agents.create(
          {
            name: edit.name,
            harness,
            model: edit.model !== undefined ? edit.model : (fallback?.model ?? null),
            effort: edit.effort !== undefined ? edit.effort : (fallback?.effort ?? null),
            fast: edit.fast ?? fallback?.fast ?? false,
            instructions: edit.instructions ?? "",
            ...(edit.network !== undefined ? { network: edit.network } : {}),
            ...(edit.avatar ? { avatar: edit.avatar } : {}),
            ...(edit.memory ? { memory: edit.memory } : {}),
            ...(edit.tools ? { tools: edit.tools } : {}),
            ...(edit.voice ? { voice: edit.voice } : {}),
          },
          ctx.person.id,
        );
        bus.publish({ type: "agents.changed" }, ctx.person.id);
        return json(summary(agent), 201);
      }),
    },
    "/api/agents/:id": {
      GET: api((req, _server, ctx) => {
        const agent = options.agents.get(req.params.id!, ctx.person.id);
        if (!agent) throw new AgentNotFoundError(req.params.id!);
        return json(summary(agent));
      }),
      PATCH: api(async (req, _server, ctx) => {
        const edit = readAgentEdit(await readJson(req), ctx);
        const id = req.params.id!;
        const agent = options.agents.update(id, edit, ctx.person.id);
        if (edit.tools !== undefined) chat.resetSessionsForAgent(agent.id, ctx.person.id);
        if ([edit.harness, edit.model, edit.effort, edit.fast].some((value) => value !== undefined)) {
          chat.matchFeedToAgent(agent.id, ctx.person.id);
        }
        if (edit.network === false) options.computers.stopAgent(agent);
        bus.publish({ type: "agents.changed" }, ctx.person.id);
        return json(summary(agent));
      }),
      DELETE: api(async (req, _server, ctx) => {
        const id = req.params.id!;
        if (!options.agents.get(id, ctx.person.id)) throw new AgentNotFoundError(id);
        options.connections.removeForAgent(id, ctx.person.id);
        await chat.deleteThreadsOf(id, ctx.person.id);
        options.scheduler.deleteTasksForAgent(id, ctx.person.id);
        options.memory.deleteForAgent(id, ctx.person.id);
        options.apps.deleteForAgent(id, ctx.person.id);
        options.computers.stopAgent({ id, personId: ctx.person.id });
        options.mcpConnections.removeAgent(ctx.person.id, id);
        options.agents.remove(id, ctx.person.id);
        bus.publish({ type: "agents.changed" }, ctx.person.id);
        return new Response(null, { status: 204 });
      }),
    },
    "/api/agents/:id/avatar": {
      GET: api(async (req, _server, ctx) => {
        const image = options.agents.avatarImage(ownAgent(req.params.id!, ctx).id, ctx.person.id);
        if (!image) throw new ChatError(404, "This agent has no picture.");
        return new Response(Bun.file(image.path), {
          headers: {
            "content-type": image.mimeType,
            // The URL carries the picture's version, so a new upload gets a new URL.
            "cache-control": "private, max-age=31536000, immutable",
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
      GET: api((req, _server, ctx) => {
        const slug = req.params.slug!;
        return widgetResponse(found(options.apps.page(ownAgent(req.params.id!, ctx), slug)), `${slug}.html`, appBridgeScript(req));
      }),
      PATCH: api(async (req, _server, ctx) => {
        const body = await readJson(req);
        return json(options.apps.rename(ownAgent(req.params.id!, ctx), req.params.slug!, body.name));
      }),
      DELETE: api((req, _server, ctx) => {
        options.apps.delete(ownAgent(req.params.id!, ctx), req.params.slug!);
        return new Response(null, { status: 204 });
      }),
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
      DELETE: api((req, _server, ctx) => {
        const { id, slug, collection, recordId } = req.params;
        options.apps.deleteRecord(ownAgent(id!, ctx), slug!, collection, recordId);
        return new Response(null, { status: 204 });
      }),
    },
    "/api/agents/:id/apps/:slug/versions": {
      GET: api((req, _server, ctx) => json(found(options.apps.versions(ownAgent(req.params.id!, ctx), req.params.slug!)))),
    },
    "/api/agents/:id/apps/:slug/versions/:version": {
      GET: api((req, _server, ctx) => {
        const { slug, version } = appVersionParams(req.params);
        const html = options.apps.versionPage(ownAgent(req.params.id!, ctx), slug, version);
        return new URL(req.url).searchParams.has("preview")
          ? pagePreviewResponse(found(html))
          : widgetResponse(found(html), `${slug}-${version}.html`, appBridgeScript(req));
      }),
    },
    "/api/agents/:id/apps/:slug/versions/:version/restore": {
      POST: api((req, _server, ctx) => {
        const { slug, version } = appVersionParams(req.params);
        return json(found(options.apps.restore(ownAgent(req.params.id!, ctx), slug, version)));
      }),
    },
    "/api/agents/:id/feed": {
      GET: api((req, _server, ctx) => json(chat.getFeed(req.params.id!, ctx.person.id))),
    },
    "/api/agents/:id/feed/clear": {
      POST: api(async (req, _server, ctx) => {
        await chat.clearFeed(req.params.id!, ctx.person.id);
        return new Response(null, { status: 204 });
      }),
    },
    "/api/agents/:id/connections": {
      GET: api((req, _server, ctx) => json(options.connections.list(req.params.id!, ctx.person.id))),
      POST: api(async (req, _server, ctx) => {
        const body = await readJson(req);
        const platform = body.platform === "discord" || body.platform === "slack" ? body.platform : null;
        if (!platform) throw new ChatError(400, 'Choose "discord" or "slack".');
        const created = options.connections.create(
          req.params.id!,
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
              ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
              ...(typeof body.deliverScheduled === "boolean" ? { deliverScheduled: body.deliverScheduled } : {}),
              ...(typeof body.botToken === "string" ? { botToken: body.botToken } : {}),
              ...(typeof body.appToken === "string" ? { appToken: body.appToken } : {}),
            },
            ctx.person.id,
          ),
        );
      }),
      DELETE: api((req, _server, ctx) => {
        options.connections.delete(req.params.id!, ctx.person.id);
        return new Response(null, { status: 204 });
      }),
    },
    "/api/connections/:id/relink": {
      POST: api((req, _server, ctx) => json(options.connections.relink(req.params.id!, ctx.person.id))),
    },
    "/api/agents/:id/memories": {
      GET: api((req, _server, ctx) => json(options.memory.getSnapshot(req.params.id!, ctx.person.id))),
      POST: api(async (req, _server, ctx) => {
        const input = readCreateMemory(await readJson(req));
        return json(options.memory.createActive(req.params.id!, input, { kind: "person" }, ctx.person.id), 201);
      }),
    },
    "/api/agents/:id/artifacts": {
      GET: api((req, _server, ctx) => {
        const agent = options.agents.get(req.params.id!, ctx.person.id);
        if (!agent) throw new AgentNotFoundError(req.params.id!);
        const delivered = options.store.listArtifactsForAgent(agent.id, ctx.person.id);
        const { files: workspace, truncated } = listWorkspaceFiles(agent.id, agent.workspace);
        return json({
          agentId: agent.id,
          delivered,
          workspace,
          ...(truncated ? { workspaceTruncated: true } : {}),
        });
      }),
    },
    "/api/agents/:id/workspace": {
      GET: api((req, _server, ctx) => {
        const agent = options.agents.get(req.params.id!, ctx.person.id);
        if (!agent) throw new AgentNotFoundError(req.params.id!);
        const url = new URL(req.url);
        const rawPath = url.searchParams.get("path") ?? "";
        let resolved;
        try {
          resolved = resolveWorkspaceFile(agent.workspace, rawPath);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          throw new ChatError(message.includes("does not exist") ? 404 : 400, message);
        }
        return fileResponse(url, resolved);
      }),
      DELETE: api((req, _server, ctx) => {
        const agent = options.agents.get(req.params.id!, ctx.person.id);
        if (!agent) throw new AgentNotFoundError(req.params.id!);
        const url = new URL(req.url);
        const rawPath = url.searchParams.get("path") ?? "";
        try {
          removeWorkspaceFile(agent.workspace, rawPath);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          throw new ChatError(message.includes("does not exist") ? 404 : 400, message);
        }
        return new Response(null, { status: 204 });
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
      DELETE: api((req, _server, ctx) => {
        options.skills.remove(ctx.person.id, req.params.name!);
        options.agents.removeSkillFromAll(ctx.person.id, req.params.name!);
        bus.publish({ type: "skills.changed" }, ctx.person.id);
        bus.publish({ type: "agents.changed" }, ctx.person.id);
        return new Response(null, { status: 204 });
      }),
    },
    "/api/memories/:id": {
      PATCH: api(async (req, _server, ctx) => {
        const input = readUpdateMemory(await readJson(req));
        return json(options.memory.updateEntry(req.params.id!, input, ctx.person.id));
      }),
      DELETE: api((req, _server, ctx) => {
        options.memory.deleteEntry(req.params.id!, ctx.person.id);
        return new Response(null, { status: 204 });
      }),
    },
    "/api/memories/:id/approve": {
      POST: api(async (req, _server, ctx) => {
        const input = readApproveMemory(await readJson(req));
        return json(options.memory.approveProposal(req.params.id!, input, ctx.person.id));
      }),
    },
    "/api/memories/:id/reject": {
      POST: api((req, _server, ctx) => {
        options.memory.rejectProposal(req.params.id!, ctx.person.id);
        return new Response(null, { status: 204 });
      }),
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
      DELETE: api((req, _server, ctx) => {
        const removed = options.secrets.delete(req.params.key!, ctx.person.id);
        if (!removed) throw new ChatError(404, "That secret does not exist.");
        bus.publish({ type: "secrets.changed" }, ctx.person.id);
        return new Response(null, { status: 204 });
      }),
    },
    "/api/requests/:id/approve": {
      POST: api(async (req, _server, ctx) => {
        const body = await readJson(req);
        const note = typeof body.note === "string" ? body.note : undefined;
        return json(options.requests.approve(req.params.id!, note, ctx.person.id));
      }),
    },
    "/api/requests/:id/reject": {
      POST: api(async (req, _server, ctx) => {
        const body = await readJson(req);
        const note = typeof body.note === "string" ? body.note : undefined;
        return json(options.requests.reject(req.params.id!, note, ctx.person.id));
      }),
    },
    "/api/requests/:id/submit": {
      POST: api(async (req, _server, ctx) => {
        const body = await readJson(req);
        const rawValues = body.values;
        if (typeof rawValues !== "object" || rawValues === null || Array.isArray(rawValues)) {
          throw new ChatError(400, "Include a values object mapping field names to strings.");
        }
        const values: Record<string, string> = {};
        for (const [key, val] of Object.entries(rawValues as Record<string, unknown>)) {
          if (typeof val !== "string") throw new ChatError(400, `Field "${key}" must be a string.`);
          values[key] = val;
        }
        return json(options.requests.submitSecrets(req.params.id!, values, ctx.person.id));
      }),
    },
    "/api/requests/:id/cancel": {
      POST: api(async (req, _server, ctx) => {
        const body = await readJson(req);
        const note = typeof body.note === "string" ? body.note : undefined;
        return json(options.requests.cancel(req.params.id!, note, ctx.person.id));
      }),
    },
    "/api/integrations": {
      GET: api((req, _server, ctx) => json({ google: options.google.getStatus(requestOrigin(req), ctx.person.id) })),
    },
    "/api/integrations/mcp": {
      GET: api((_req, _server, ctx) => json(options.mcpConnections.settings(ctx.person.id))),
      PATCH: ownerApi(async (req, _server, ctx) => {
        options.mcpConnections.setHostEnabled(readEnabled(await readJson(req)));
        return json(options.mcpConnections.settings(ctx.person.id));
      }),
      POST: api(async (req, _server, ctx) => {
        const body = await readJson(req);
        if (body.token !== undefined && typeof body.token !== "string") throw new McpClientError("Provide a token as text.", 400);
        return json(await options.mcpConnections.connect(ctx.person.id, { name: body.name, endpoint: body.endpoint, token: body.token },
          { signal: req.signal }), 201);
      }),
    },
    "/api/integrations/mcp/:id/refresh": {
      POST: api(async (req, _server, ctx) => json(await options.mcpConnections.refresh(ctx.person.id, req.params.id!, req.signal))),
    },
    "/api/integrations/mcp/:id": {
      DELETE: api((req, _server, ctx) => {
        options.mcpConnections.disconnect(ctx.person.id, req.params.id!);
        return new Response(null, { status: 204 });
      }),
    },
    "/api/agents/:id/mcp": {
      GET: api((req, _server, ctx) => json(options.mcpConnections.grants(ctx.person.id, ownAgent(req.params.id!, ctx).id))),
    },
    "/api/agents/:id/mcp/:connectionId": {
      PUT: api(async (req, _server, ctx) => {
        const names = readMcpToolNames((await readJson(req)).tools);
        const agent = ownAgent(req.params.id!, ctx);
        return json(options.mcpConnections.setGrants(ctx.person.id, agent.id, req.params.connectionId!, names));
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
      GET: api((req, _server, ctx) => json(options.scheduler.listTasks(req.params.id!, ctx.person.id))),
      POST: api(async (req, _server, ctx) => {
        const input = readCreateTask(await readJson(req));
        return json(options.scheduler.createTask(req.params.id!, input, Date.now(), ctx.person.id), 201);
      }),
    },
    "/api/tasks/:id": {
      PATCH: api(async (req, _server, ctx) => {
        const input = readUpdateTask(await readJson(req));
        return json(options.scheduler.updateTask(req.params.id!, input, Date.now(), ctx.person.id));
      }),
      DELETE: api((req, _server, ctx) => {
        options.scheduler.deleteTask(req.params.id!, ctx.person.id);
        return new Response(null, { status: 204 });
      }),
    },
    "/api/tasks/:id/run": {
      POST: api(async (req, _server, ctx) => json(await options.scheduler.runNow(req.params.id!, Date.now(), ctx.person.id), 201)),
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
        if (!harness?.startLogin) {
          throw new ChatError(400, "This provider uses this computer's sign-in, not one that Skishes keeps.");
        }
        return json(await harness.startLogin());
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
      DELETE: api((req, _server, ctx) => {
        const id = modelProviderForEdit(ctx, req.params.id!);
        options.providerSettings.clear(id);
        if (id === "local") chat.resetSessionsForHarness(id);
        bus.publish({ type: "harnesses.changed" });
        return new Response(null, { status: 204 });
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
        return json(
          chat.createThread(agentId, { ...readChoice(body), ...(source ? { source } : {}), ...(app !== undefined ? { app } : {}) }, ctx.person.id),
          201,
        );
      }),
    },
    "/api/threads/:id": {
      GET: api((req, _server, ctx) => json(chat.getThread(req.params.id!, ctx.person.id))),
      PATCH: api(async (req, _server, ctx) => {
        return json(chat.updateThread(req.params.id!, readThreadPatch(await readJson(req)), ctx.person.id));
      }),
      DELETE: api(async (req, _server, ctx) => {
        await chat.deleteThread(req.params.id!, ctx.person.id);
        return new Response(null, { status: 204 });
      }),
    },
    "/api/threads/:id/messages": {
      GET: api((req, _server, ctx) => {
        const query = new URL(req.url).searchParams;
        const before = query.get("before");
        const limit = readPageLimit(query.get("limit"));
        return json(
          chat.listMessages(
            req.params.id!,
            { ...(before !== null ? { before } : {}), ...(limit !== undefined ? { limit } : {}) },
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
        return json(chat.send(req.params.id!, body.text, attachmentIds, { personId: ctx.person.id, voiceCallId }), 201);
      }),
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
    "/api/threads/:id/messages/:messageId/reaction": {
      PUT: api(async (req, _server, ctx) => {
        const { emoji } = await readJson(req);
        if (emoji !== null && !isReaction(emoji)) throw new ChatError(400, "A reaction is one emoji, or null to remove it.");
        return json(chat.setReaction(req.params.id!, req.params.messageId!, emoji, ctx.person.id));
      }),
    },
    "/api/attachments/:id": {
      GET: api((req, _server, ctx) => {
        const { attachment, fullPath } = chat.getAttachmentFile(req.params.id!, ctx.person.id);
        return fileResponse(new URL(req.url), { fullPath, name: attachment.name, mimeType: attachment.mimeType });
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
    "/api/threads/:id/interrupt": {
      POST: api((req, _server, ctx) => {
        chat.interrupt(req.params.id!, ctx.person.id);
        return new Response(null, { status: 204 });
      }),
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
      GET: api((req, server, ctx) => eventStream(req, server, bus, options.auth, ctx)),
    },
    "/api/*": publicApi(() => json({ error: "There is no such API route." }, 404)),
    ...pwaRoutes(),
    ...fontRoutes(),
  };
  if (options.web) Object.assign(routes, webRoutes(options.web));

  function ownAgent(id: string, ctx: AuthContext): Agent {
    const agent = options.agents.get(id, ctx.person.id);
    if (!agent) throw new AgentNotFoundError(id);
    return agent;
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
      instructions: agent.instructions,
      memory: agent.memory,
      tools: agent.tools,
      ...(agent.computer ? { computerEnabled: true } : {}),
      network: agent.access.network,
      writableFolders: agent.access.writableFolders,
      voice: agent.voice,
      skills: agent.skills,
    };
  }

  function modelProviderForEdit(ctx: AuthContext, id: string) {
    if (ctx.person.role !== "owner" || ctx.sessionId === null) {
      throw new AuthError(403, "Sign in as the host owner to configure model providers.");
    }
    if (!isModelProviderId(id) || !options.harnesses.has(id)) throw new ChatError(404, "That model provider is unavailable.");
    return id;
  }

  function readAgentEdit(body: Record<string, unknown>, ctx: AuthContext): AgentEdit {
    const edit: AgentEdit = {};
    if (body.name !== undefined) {
      if (typeof body.name !== "string") throw new ChatError(400, "The name must be text.");
      edit.name = body.name;
    }
    if (body.harness !== undefined) {
      if (typeof body.harness !== "string") throw new ChatError(400, "The harness must be text.");
      chat.checkHarness(body.harness, null);
      edit.harness = body.harness;
    }
    const model = readModel(body.model);
    if (model !== undefined) edit.model = model;
    const effort = readEffort(body.effort);
    if (effort !== undefined) edit.effort = effort;
    const fast = readFast(body.fast);
    if (fast !== undefined) edit.fast = fast;
    if (body.network !== undefined) {
      if (ctx.sessionId === null) throw new AuthError(403, "Sign in to change command networking.");
      if (typeof body.network !== "boolean") throw new ChatError(400, "Network access must be true or false.");
      edit.network = body.network;
    }
    if (body.instructions !== undefined) {
      if (typeof body.instructions !== "string") throw new ChatError(400, "The instructions must be text.");
      edit.instructions = body.instructions;
    }
    if (body.memory !== undefined) {
      edit.memory = readMemorySettingsPatch(body.memory);
    }
    if (body.tools !== undefined) {
      edit.tools = readToolsPatch(body.tools);
    }
    if (body.avatar !== undefined) {
      const avatar = parseAvatar(body.avatar);
      if (!avatar) throw new ChatError(400, "That avatar is not valid.");
      edit.avatar = avatar;
    }
    if (body.voice !== undefined) {
      if (!isLocalSpeechVoice(body.voice)) throw new ChatError(400, "Unknown local speech voice.");
      edit.voice = body.voice;
    }
    if (body.skills !== undefined) {
      if (!Array.isArray(body.skills) || !body.skills.every((name) => typeof name === "string")) {
        throw new ChatError(400, "Skills must be a list of skill names.");
      }
      edit.skills = body.skills;
    }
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
  file: { fullPath: string; name: string; mimeType: string },
): Promise<Response> {
  const forceDownload = url.searchParams.get("download") === "1";
  if (!forceDownload && file.mimeType === "text/html") {
    return widgetResponse(await Bun.file(file.fullPath).text(), file.name);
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
  return new Response(Bun.file(file.fullPath), { headers });
}

/**
 * Serves HTML as a sandboxed widget page, in an opaque origin with no network. An app's page
 * also gets its `bridge` script right after its doctype, before its own scripts, so that they
 * can use `window.skishes` at once. No referrer leaves the page, so the address of the page,
 * with its bridge token, never reaches the next page that the frame shows.
 */
function widgetResponse(html: string, name: string, bridge = ""): Response {
  const page = bridge ? html.replace(LEADING_DOCTYPE, (doctype) => doctype + bridge) : html;
  return new Response(page + WIDGET_THEME_STYLE + WIDGET_SCRIPT, {
    headers: {
      "referrer-policy": "no-referrer",
      "content-type": "text/html; charset=utf-8",
      "content-disposition": contentDisposition(name, true),
      "x-content-type-options": "nosniff",
      "cache-control": PRIVATE_FILE_CACHE,
      "content-security-policy": WIDGET_CSP,
    },
  });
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
      { error: "Set a password in Settings -> Account from this computer before using Skishes remotely." },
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

function eventStream(req: Request, server: Server<undefined>, bus: EventBus, auth: AuthService, ctx: AuthContext): Response {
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
      const send = (event: StreamEvent) => write(`data: ${JSON.stringify(event)}\n\n`);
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
  if (body.block !== undefined) {
    if (!isMemoryBlock(body.block)) throw new ChatError(400, 'Block must be "notes" or "profile".');
    patch.block = body.block;
  }
  if (body.text !== undefined) {
    if (typeof body.text !== "string") throw new ChatError(400, "Memory text must be a string.");
    patch.text = body.text;
  }
  return patch;
}

function readApproveMemory(body: Record<string, unknown>): ApproveMemoryRequest {
  return readUpdateMemory(body);
}

function readMemorySettingsPatch(raw: unknown): Partial<AgentMemorySettings> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new ChatError(400, "Memory settings must be an object.");
  }
  const value = raw as Record<string, unknown>;
  const patch: Partial<AgentMemorySettings> = {};
  if (value.notesLimit !== undefined) {
    if (typeof value.notesLimit !== "number") throw new ChatError(400, "notesLimit must be a number.");
    patch.notesLimit = value.notesLimit;
  }
  if (value.profileLimit !== undefined) {
    if (typeof value.profileLimit !== "number") throw new ChatError(400, "profileLimit must be a number.");
    patch.profileLimit = value.profileLimit;
  }
  if (value.nudgeInterval !== undefined) {
    if (typeof value.nudgeInterval !== "number") throw new ChatError(400, "nudgeInterval must be a number.");
    patch.nudgeInterval = value.nudgeInterval;
  }
  return patch;
}

function readToolsPatch(raw: unknown): Partial<Record<SkishesToolId, boolean>> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new ChatError(400, "Tools must be an object mapping tool IDs to true or false.");
  }
  const patch: Partial<Record<SkishesToolId, boolean>> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!isSkishesToolId(key)) throw new ChatError(400, `Unknown Skishes tool "${key}".`);
    if (typeof val !== "boolean") throw new ChatError(400, `Tool "${key}" must be true or false.`);
    patch[key] = val;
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
  return {
    name: body.name,
    prompt,
    ...(patch.script !== undefined ? { script: patch.script } : {}),
    schedule: patch.schedule,
    ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
    ...(patch.harness !== undefined ? { harness: patch.harness } : {}),
    ...(patch.model !== undefined ? { model: patch.model } : {}),
    ...(patch.effort !== undefined ? { effort: patch.effort } : {}),
    ...(patch.fast !== undefined ? { fast: patch.fast } : {}),
    ...(patch.reporting !== undefined ? { reporting: patch.reporting } : {}),
  };
}

function readUpdateTask(body: Record<string, unknown>): UpdateScheduledTaskRequest {
  const patch: UpdateScheduledTaskRequest = {};
  if (body.name !== undefined) {
    if (typeof body.name !== "string") throw new ChatError(400, "The task name must be text.");
    patch.name = body.name;
  }
  if (body.prompt !== undefined) {
    if (typeof body.prompt !== "string") throw new ChatError(400, "The task prompt must be text.");
    patch.prompt = body.prompt;
  }
  if (body.script !== undefined) {
    if (body.script !== null && typeof body.script !== "string") {
      throw new ChatError(400, "The task script must be text or null.");
    }
    patch.script = body.script;
  }
  if (body.schedule !== undefined) {
    patch.schedule = body.schedule as UpdateScheduledTaskRequest["schedule"];
  }
  if (body.enabled !== undefined) {
    if (typeof body.enabled !== "boolean") throw new ChatError(400, "Enabled must be true or false.");
    patch.enabled = body.enabled;
  }
  if (body.harness !== undefined) {
    if (body.harness !== null && typeof body.harness !== "string") {
      throw new ChatError(400, "The harness must be text or null.");
    }
    patch.harness = body.harness;
  }
  const model = readModel(body.model);
  if (model !== undefined) patch.model = model;
  const effort = readEffort(body.effort);
  if (effort !== undefined) patch.effort = effort;
  const fast = readFast(body.fast);
  if (fast !== undefined) patch.fast = fast;
  if (body.reporting !== undefined) {
    if (body.reporting !== "always" && body.reporting !== "when-needed") {
      throw new ChatError(400, 'Reporting must be "always" or "when-needed".');
    }
    patch.reporting = body.reporting;
  }
  return patch;
}

function readSource(value: unknown): "chat" | "schedule" | undefined {
  if (value === undefined) return undefined;
  if (value === "chat" || value === "schedule") return value;
  throw new ChatError(400, 'Thread source must be "chat" or "schedule".');
}

function readThreadPatch(body: Record<string, unknown>): UpdateThreadRequest {
  const patch: UpdateThreadRequest = readChoice(body);
  if (body.title !== undefined) {
    if (typeof body.title !== "string") throw new ChatError(400, "Enter a thread title.");
    const title = body.title.replace(/\s+/g, " ").trim();
    if (!title || /\p{Cc}/u.test(title)) throw new ChatError(400, "Enter a thread title.");
    if (title.length > MAX_THREAD_TITLE_LENGTH) {
      throw new ChatError(400, `Use ${MAX_THREAD_TITLE_LENGTH} characters or fewer for the thread title.`);
    }
    patch.title = title;
  }
  if (body.settled !== undefined) {
    if (typeof body.settled !== "boolean") throw new ChatError(400, "Settled must be true or false.");
    patch.settled = body.settled;
  }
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

/** Reads an uploaded skill folder: "file" fields, each with a "path" field in the same order. */
async function readSkillUpload(req: Request): Promise<SkillUpload[]> {
  const type = req.headers.get("content-type") ?? "";
  if (!type.toLowerCase().includes("multipart/form-data")) throw new ChatError(400, "Upload skill files as multipart/form-data.");
  let form: Awaited<ReturnType<Request["formData"]>>;
  try {
    form = await req.formData();
  } catch {
    throw new ChatError(400, "Could not read the uploaded form data.");
  }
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
  const type = req.headers.get("content-type") ?? "";
  if (!type.toLowerCase().includes("multipart/form-data")) {
    throw new ChatError(400, "Upload files as multipart/form-data.");
  }
  let file: unknown;
  try {
    const form = await req.formData();
    file = form.get("file");
  } catch {
    throw new ChatError(400, "Could not read the uploaded form data.");
  }
  if (!(file instanceof File)) {
    throw new ChatError(400, 'Include a file in the "file" form field.');
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  return { name: file.name || "attachment", mimeType: file.type || null, bytes };
}

/** Reads the harness, model, reasoning level, and fast mode that a conversation asks for. */
function readChoice(body: Record<string, unknown>): {
  harness?: string;
  model?: string | null;
  effort?: string | null;
  fast?: boolean;
} {
  if (body.harness !== undefined && typeof body.harness !== "string") {
    throw new ChatError(400, "The harness must be text.");
  }
  const choice: { harness?: string; model?: string | null; effort?: string | null; fast?: boolean } = {};
  if (typeof body.harness === "string") choice.harness = body.harness;
  const model = readModel(body.model);
  if (model !== undefined) choice.model = model;
  const effort = readEffort(body.effort);
  if (effort !== undefined) choice.effort = effort;
  const fast = readFast(body.fast);
  if (fast !== undefined) choice.fast = fast;
  return choice;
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
  if (body.theme !== undefined) {
    if (!isThemePreference(body.theme)) {
      throw new ChatError(400, 'Theme must be "system", "light", or "dark".');
    }
    patch.theme = body.theme;
  }
  if (body.palette !== undefined) {
    if (!isPalette(body.palette)) {
      throw new ChatError(400, `Palette must be one of: ${PALETTES.join(", ")}.`);
    }
    patch.palette = body.palette;
  }
  if (body.avatarAccent !== undefined) {
    if (typeof body.avatarAccent !== "boolean") throw new ChatError(400, "avatarAccent must be true or false.");
    patch.avatarAccent = body.avatarAccent;
  }
  if (body.font !== undefined) {
    if (!isFontPreference(body.font)) {
      throw new ChatError(400, "Unknown font.");
    }
    patch.font = body.font;
  }
  if (body.sidebarThreads !== undefined) {
    if (typeof body.sidebarThreads !== "boolean") {
      throw new ChatError(400, "sidebarThreads must be true or false.");
    }
    patch.sidebarThreads = body.sidebarThreads;
  }
  if (body.contextStats !== undefined) {
    if (typeof body.contextStats !== "boolean") {
      throw new ChatError(400, "contextStats must be true or false.");
    }
    patch.contextStats = body.contextStats;
  }
  if (body.localVoice !== undefined) {
    if (typeof body.localVoice !== "boolean") throw new ChatError(400, "localVoice must be true or false.");
    patch.localVoice = body.localVoice;
  }
  if (body.voiceInterruption !== undefined) {
    if (!isVoiceInterruption(body.voiceInterruption)) throw new ChatError(400, "voiceInterruption must be \"speech\" or \"tap\".");
    patch.voiceInterruption = body.voiceInterruption;
  }
  if (body.voiceProgress !== undefined) {
    if (typeof body.voiceProgress !== "boolean") throw new ChatError(400, "voiceProgress must be true or false.");
    patch.voiceProgress = body.voiceProgress;
  }
  if (body.confetti !== undefined) {
    if (typeof body.confetti !== "boolean") throw new ChatError(400, "confetti must be true or false.");
    patch.confetti = body.confetti;
  }
  if (body.confettiIntensity !== undefined) {
    if (!isConfettiIntensity(body.confettiIntensity)) {
      throw new ChatError(400, `confettiIntensity must be a whole number from ${CONFETTI_INTENSITY.min} to ${CONFETTI_INTENSITY.max}.`);
    }
    patch.confettiIntensity = body.confettiIntensity;
  }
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
  if (body.enabled !== undefined) {
    if (typeof body.enabled !== "boolean") throw new ChatError(400, "enabled must be true or false.");
    patch.enabled = body.enabled;
  }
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
  return patch;
}

async function readJson(req: Request): Promise<Record<string, unknown>> {
  const text = await req.text();
  if (!text) return {};
  const value: unknown = JSON.parse(text);
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ChatError(400, "The request body must be a JSON object.");
  }
  return value as Record<string, unknown>;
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

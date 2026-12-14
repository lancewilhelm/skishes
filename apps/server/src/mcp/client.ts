import { AsyncLocalStorage } from "node:async_hooks";
import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP } from "node:net";
import { Readable } from "node:stream";
import { checkServerIdentity } from "node:tls";
import {
  Client,
  InsufficientScopeError,
  SdkHttpError,
  SSEClientTransport,
  StreamableHTTPClientTransport,
  UnauthorizedError,
  extractWWWAuthenticateParams,
  specTypeSchemas,
  type FetchLike,
  type CallToolResult,
  type RequestOptions,
  type Transport,
} from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { resolvePublicAddress } from "../command-proxy.ts";
import { VERSION } from "../config.ts";
import { readElicitation, type McpElicitation, type McpElicitationResult } from "./elicitation.ts";

export interface McpConnectionTarget {
  endpoint: string;
  token?: string | null;
  /** Custom headers, such as an API key header. Their values are secrets. */
  headers?: Record<string, string>;
  /** The host owner allows servers on loopback, a private network, or Tailscale. */
  allowLocal?: boolean;
  /** Keeps one client session for this key between requests. */
  sessionKey?: string;
  /** The HTTP transport that worked before. Without it, Skishes tries Streamable HTTP, then SSE. */
  transport?: "http" | "sse";
  /** Learns which HTTP transport worked, when `transport` was not given. */
  detected?: (transport: "http" | "sse") => void;
  /** Starts the server as a command instead of reaching `endpoint`. */
  stdio?: McpStdioServer;
  signal?: AbortSignal;
  beforeSend?: () => void;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpToolOutput {
  isError: boolean;
  /** Text and structured content for the model. */
  data: Record<string, unknown>;
  /** Images, audio, and binary resources from the result, for Skishes to attach to the reply. */
  attachments?: McpAttachment[];
}

export interface McpAttachment {
  name: string;
  mimeType: string;
  bytes: Uint8Array;
}

export interface McpCallOptions {
  onProgress?: (progress: { progress: number; total?: number; message?: string }) => void;
  /** Asks the person when the server needs input during the call. Without it, Skishes cancels the request. */
  onElicit?: (request: McpElicitation, signal: AbortSignal) => Promise<McpElicitationResult>;
}

export interface McpTransport {
  list(target: McpConnectionTarget): Promise<McpToolDefinition[]>;
  call(
    target: McpConnectionTarget,
    name: string,
    args: Record<string, unknown>,
    inputSchema?: Record<string, unknown>,
    options?: McpCallOptions,
  ): Promise<McpToolOutput>;
  /** Closes the session kept for a key, such as a removed connection's. */
  close?(sessionKey: string): Promise<void>;
  closeAll?(): Promise<void>;
  /** Called when a server with a kept session says that its tools changed. */
  onToolsChanged?: (sessionKey: string) => void;
}

export class McpClientError extends Error {
  constructor(message: string, readonly status = 502) {
    super(message);
    this.name = "McpClientError";
  }
}

/** The MCP server rejected the request without valid credentials. */
export class McpAuthRequiredError extends McpClientError {
  constructor(readonly resourceMetadataUrl?: string, readonly scope?: string) {
    super("The MCP server requires a valid bearer token.", 401);
    this.name = "McpAuthRequiredError";
  }
}

const REQUEST_TIMEOUT_MS = 15_000;
/** A call may take a minute without progress, and up to 10 minutes while the server reports progress. */
const CALL_TIMEOUT_MS = 60_000;
const MAX_CALL_MS = 10 * 60_000;
const SESSION_IDLE_MS = 5 * 60_000;
const SESSION_CLOSE_TIMEOUT_MS = 500;
const MAX_REQUEST_BYTES = 128 * 1024;
/** Enough for a result with a few images. Text for the model has its own, smaller limit. */
const MAX_RESPONSE_BYTES = 24 * 1024 * 1024;
/** A stream carries many messages over a session's life. */
const MAX_STREAM_BYTES = 64 * 1024 * 1024;
const MAX_ATTACHMENTS = 8;
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const MAX_ATTACHMENTS_BYTES = 20 * 1024 * 1024;
const MAX_TOOL_RESULT_BYTES = 64 * 1024;
const MAX_TOOL_DESCRIPTION_CHARS = 2_000;
const MAX_CATALOG_TOOLS = 128;
const MAX_TOOL_PAGES = 8;
const MAX_OAUTH_RESPONSE_BYTES = 256 * 1024;

/**
 * Checks a server URL. Plain HTTP is accepted here only when local servers are allowed, and
 * the address check then requires that such a URL reach a local address.
 */
export function validateMcpEndpoint(raw: string, allowLocal = false): string {
  const url = raw.length <= 2_048 ? URL.parse(raw) : null;
  const protocols = allowLocal ? ["https:", "http:"] : ["https:"];
  if (
    !url || !protocols.includes(url.protocol) || url.username || url.password || url.port === "0" ||
    /[?#]/.test(raw)
  ) {
    throw new McpClientError(allowLocal
      ? "Enter an HTTP or HTTPS MCP URL without credentials, a query, or a fragment."
      : "Enter an HTTPS MCP URL without credentials, a query, or a fragment.", 400);
  }
  return url.href;
}

/** Loopback, private networks, and Tailscale's CGNAT range: what "local" means for MCP servers. */
const localAddresses = new BlockList();
for (const [address, prefix] of [["127.0.0.0", 8], ["10.0.0.0", 8], ["172.16.0.0", 12], ["192.168.0.0", 16], ["100.64.0.0", 10]] as const) {
  localAddresses.addSubnet(address, prefix);
}
localAddresses.addAddress("::1", "ipv6");
localAddresses.addSubnet("fc00::", 7, "ipv6");

/**
 * Picks the address to dial. A public address is always allowed over HTTPS. With local servers
 * allowed, an address on loopback, a private network, or Tailscale is allowed over HTTP or HTTPS.
 */
export async function resolveMcpAddress(url: URL, allowLocal: boolean): Promise<string> {
  if (url.protocol === "https:") {
    try {
      return await resolvePublicAddress(url);
    } catch (error) {
      if (!allowLocal) throw error;
    }
  }
  if (!allowLocal) throw new McpClientError("The MCP endpoint must resolve to a reachable public address.", 400);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(host) ? [{ address: host, family: isIP(host) }] : await lookup(host, { all: true }).catch(() => []);
  const local = addresses.find((entry) => localAddresses.check(entry.address, entry.family === 6 ? "ipv6" : "ipv4"));
  if (!local) {
    throw new McpClientError(url.protocol === "http:"
      ? "A plain HTTP MCP URL must reach this computer, a private network, or Tailscale."
      : "The MCP endpoint must resolve to a public or local address.", 400);
  }
  return local.address;
}

const RESERVED_HEADERS = new Set([
  "host", "content-length", "content-type", "accept", "accept-encoding", "connection", "transfer-encoding",
  "te", "trailer", "upgrade", "keep-alive", "last-event-id", "cookie",
]);

/** Checks custom header names and values. Skishes manages the protocol's own headers. */
export function validateMcpHeaders(headers: Array<{ name: unknown; value: unknown }>, hasToken: boolean): Record<string, string> {
  if (headers.length > 8) throw new McpClientError("Add at most eight custom headers.", 400);
  const result: Record<string, string> = {};
  for (const header of headers) {
    const name = typeof header.name === "string" ? header.name.trim() : "";
    const value = typeof header.value === "string" ? header.value.trim() : "";
    const lower = name.toLowerCase();
    if (!/^[A-Za-z0-9-]{1,64}$/.test(name)) throw new McpClientError("Header names use letters, digits, and dashes, up to 64 characters.", 400);
    if (RESERVED_HEADERS.has(lower) || lower.startsWith("mcp-") || lower.startsWith("proxy-") || lower.startsWith("sec-")) {
      throw new McpClientError(`Skishes sets the ${name} header itself.`, 400);
    }
    if (lower === "authorization" && hasToken) throw new McpClientError("Use either an access token or an Authorization header, not both.", 400);
    if (!value || Buffer.byteLength(value) > 4096 || /[\r\n\0]/.test(value)) {
      throw new McpClientError(`Enter a value for ${name} of up to 4 KB on one line.`, 400);
    }
    if (Object.keys(result).some((existing) => existing.toLowerCase() === lower)) throw new McpClientError(`Add the ${name} header once.`, 400);
    result[name] = value;
  }
  return result;
}

type Fetch = (...args: Parameters<typeof globalThis.fetch>) => ReturnType<typeof globalThis.fetch>;

/** Each request's own access check and error, carried into the fetch that sends it. */
interface RequestContext {
  authorize: () => void;
  error?: unknown;
}

/** A tool call in progress on a session, which a server's request for input belongs to. */
interface ActiveCall {
  state: RequestContext | undefined;
  elicit?: McpCallOptions["onElicit"];
  /** How many times the call went out, and how many server requests it had answered by the last time. */
  sent: number;
  answers: number;
  answeredBefore: number;
  pause(): void;
  resume(): void;
}

interface Session {
  calls: Set<ActiveCall>;
  client: Client;
  transport: Transport;
  fingerprint: string;
  busy: number;
  idle?: ReturnType<typeof setTimeout>;
  closed: boolean;
  release?: () => void;
}

/** A stdio server: the command that starts it, already wrapped in its sandbox. */
export interface McpStdioCommand {
  argv: string[];
  env: Record<string, string>;
  cwd: string;
  /** Receives the server's error output, for the person to read in Settings. */
  onStderr?: (text: string) => void;
  /** Releases what the command needed, such as its network proxy, after the process ends. */
  close?: () => void;
}

/** Starts a stdio server only when Skishes opens a session, since that starts its process. */
export interface McpStdioServer {
  /** Changes when the command, its variables, or its access change, which needs a new process. */
  fingerprint: string;
  prepare: () => Promise<McpStdioCommand>;
}

/**
 * Creates the client that talks to MCP servers. A target with a `sessionKey` keeps its client
 * session between requests and closes it after five idle minutes, which keeps a stdio server's
 * process and an older server's session alive. A target without one gets a session for one request.
 */
export function createMcpTransport(options?: { fetch?: Fetch; idleMs?: number; quietMs?: number }): McpTransport {
  const sessions = new Map<string, Session>();
  const opening = new Map<string, Promise<Session>>();
  const context = new AsyncLocalStorage<RequestContext>();
  const idleMs = options?.idleMs ?? SESSION_IDLE_MS;
  const quietMs = options?.quietMs ?? CALL_TIMEOUT_MS;
  const api: McpTransport = { list, call, close, closeAll };

  function fingerprintOf(target: McpConnectionTarget): string {
    return JSON.stringify([target.endpoint, target.token ?? null, target.headers ?? {}, target.allowLocal === true,
      target.transport ?? null, target.stdio?.fingerprint ?? null]);
  }

  function guardedFetch(target: McpConnectionTarget, url: URL, sameOriginOnly: boolean): FetchLike {
    let pinnedAddress: Promise<string> | undefined;
    return async (destination, init) => {
      // Streams read the body later, so keep this request's context for errors found then.
      const state = context.getStore();
      const fail = (message: string, status?: number): never => {
        const error = new McpClientError(message, status);
        if (state) state.error = error;
        throw error;
      };
      const authorize = () => state?.authorize();
      const address = new URL(destination instanceof Request ? destination.url : String(destination));
      if (sameOriginOnly ? address.origin !== url.origin : address.href !== url.href) {
        fail("The server tried to change to a different MCP endpoint.");
      }
      if (typeof init?.body === "string" && Buffer.byteLength(init.body) > MAX_REQUEST_BYTES) {
        fail("The MCP request is too large to send.", 400);
      }
      const signals = init?.signal ? [init.signal] : [];
      if (init?.method === "DELETE") signals.push(AbortSignal.timeout(SESSION_CLOSE_TIMEOUT_MS));
      const request: RequestInit = { ...init, redirect: "manual", ...(signals.length ? { signal: AbortSignal.any(signals) } : {}) };
      authorize();
      let response: Response;
      if (options?.fetch) {
        response = await options.fetch(address, request);
      } else {
        pinnedAddress ??= resolveMcpAddress(url, target.allowLocal === true);
        const pinned = await pinnedAddress.catch((error) =>
          fail(error instanceof McpClientError ? error.message : "The MCP endpoint must resolve to a reachable public address.", 400));
        authorize();
        response = await fetchPinned(address, pinned, request);
      }
      if (response.status >= 300 && response.status < 400) {
        void response.body?.cancel().catch(() => {});
        fail("The MCP endpoint redirects. Use its final URL.", 400);
      }
      if (response.status === 401) {
        void response.body?.cancel().catch(() => {});
        const challenge = extractWWWAuthenticateParams(response);
        const error = new McpAuthRequiredError(challenge.resourceMetadataUrl?.href, challenge.scope);
        if (state) state.error = error;
        throw error;
      }
      const stream = response.headers.get("content-type")?.includes("text/event-stream");
      return boundedResponse(response, { remaining: stream ? MAX_STREAM_BYTES : MAX_RESPONSE_BYTES }, fail);
    };
  }

  function createClient(key: string | undefined, calls: Set<ActiveCall>): Client {
    const client = new Client({ name: "Skishes", version: VERSION }, {
      capabilities: { elicitation: { form: {}, url: {} } },
      logger: {},
      inputRequired: { autoFulfill: true, maxRounds: 5 },
      versionNegotiation: { mode: "auto" },
      listMaxPages: MAX_TOOL_PAGES,
      ...(key ? { listChanged: { tools: { autoRefresh: false, debounceMs: 0, onChanged: () => api.onToolsChanged?.(key) } } } : {}),
    });
    client.setRequestHandler("elicitation/create", async (request, ctx) => {
      // A request that arrives on a call's own stream carries that call's context. A shared
      // stream, such as a command's output, can only be matched when one call is active.
      const active = [...calls];
      const store = context.getStore();
      const call = active.find((entry) => entry.state === store) ?? (active.length === 1 ? active[0] : undefined);
      if (!call) return { action: "cancel" };
      call.answers += 1;
      if (!call.elicit) return { action: "cancel" };
      const elicitation = readElicitation(request.params);
      if ("error" in elicitation) return { action: "decline" };
      call.pause();
      try {
        return await call.elicit(elicitation, ctx.mcpReq.signal);
      } finally {
        call.resume();
      }
    });
    return client;
  }

  /**
   * A modern server continues a call by asking Skishes to send it again with the person's
   * answers. Any other repeat of an approved call stops before it leaves the host.
   */
  function guardRepeats(transport: Transport, calls: Set<ActiveCall>): void {
    const send = transport.send.bind(transport);
    transport.send = async (message, options) => {
      const call = "method" in message && message.method === "tools/call"
        ? [...calls].find((entry) => entry.state !== undefined && entry.state === context.getStore())
        : undefined;
      if (call) {
        const params = (message as { params?: { inputResponses?: unknown } }).params;
        const answered = typeof params?.inputResponses === "object" && params.inputResponses !== null && Object.keys(params.inputResponses).length > 0;
        if (call.sent > 0 && (!answered || call.answers === call.answeredBefore)) {
          throw new McpClientError("The MCP server asked Skishes to repeat an approved call without asking for input.");
        }
        call.sent += 1;
        call.answeredBefore = call.answers;
      }
      return send(message, options);
    };
  }

  function httpTransport(target: McpConnectionTarget, url: URL, kind: "http" | "sse"): Transport {
    const headers = { ...target.headers, ...(target.token ? { Authorization: `Bearer ${target.token}` } : {}) };
    if (kind === "sse") {
      return new SSEClientTransport(url, {
        requestInit: { headers, redirect: "manual" },
        eventSourceInit: { fetch: guardedFetch(target, url, true) } as EventSourceInit,
        fetch: guardedFetch(target, url, true),
        redirectPolicy: "same-origin",
      });
    }
    return new StreamableHTTPClientTransport(url, {
      requestInit: { headers, redirect: "manual" },
      onInsufficientScope: "throw",
      reconnectionOptions: { maxRetries: 0, initialReconnectionDelay: 0, maxReconnectionDelay: 0, reconnectionDelayGrowFactor: 1 },
      fetch: guardedFetch(target, url, false),
    });
  }

  async function connect(target: McpConnectionTarget, key: string | undefined, request: RequestOptions): Promise<Session> {
    const fingerprint = fingerprintOf(target);
    if (target.stdio) {
      const { argv, env, cwd, onStderr, close: release } = await target.stdio.prepare();
      const transport = new StdioClientTransport({ command: argv[0]!, args: argv.slice(1), env, cwd, stderr: "pipe", maxBufferSize: MAX_STREAM_BYTES });
      transport.stderr?.on("data", (chunk: Buffer) => onStderr?.(chunk.toString("utf8")));
      const calls = new Set<ActiveCall>();
      const client = createClient(key, calls);
      guardRepeats(transport, calls);
      try {
        await client.connect(transport, request);
      } catch (error) {
        await client.close().catch(() => {});
        release?.();
        throw error;
      }
      return { calls, client, transport, fingerprint, busy: 0, closed: false, ...(release ? { release } : {}) };
    }
    const url = new URL(validateMcpEndpoint(target.endpoint, target.allowLocal));
    if (target.token && (target.token.length > 8_192 || !/^[A-Za-z0-9._~+/-]+=*$/.test(target.token))) {
      throw new McpClientError("Enter a bearer token without spaces or other HTTP header characters.", 400);
    }
    const kinds: Array<"http" | "sse"> = target.transport ? [target.transport] : ["http", "sse"];
    let lastError: unknown;
    for (const kind of kinds) {
      const transport = httpTransport(target, url, kind);
      const calls = new Set<ActiveCall>();
      const client = createClient(key, calls);
      guardRepeats(transport, calls);
      try {
        await client.connect(transport, request);
        if (!target.transport) target.detected?.(kind);
        return { calls, client, transport, fingerprint, busy: 0, closed: false };
      } catch (error) {
        await client.close().catch(() => {});
        lastError = context.getStore()?.error ?? error;
        // Only a server that rejects Streamable HTTP outright gets the older SSE transport.
        if (kind !== "http" || !rejectsStreamableHttp(lastError)) throw lastError;
        const current = context.getStore();
        if (current) current.error = undefined;
      }
    }
    throw lastError;
  }

  async function end(session: Session): Promise<void> {
    if (session.closed) return;
    session.closed = true;
    clearTimeout(session.idle);
    const transport = session.transport;
    if (transport instanceof StreamableHTTPClientTransport && transport.sessionId) {
      await transport.terminateSession().catch(() => {});
    }
    await session.client.close().catch(() => {});
    session.release?.();
  }

  async function close(key: string): Promise<void> {
    const session = sessions.get(key);
    sessions.delete(key);
    if (session) await end(session);
  }

  async function closeAll(): Promise<void> {
    const all = [...sessions.values()];
    sessions.clear();
    await Promise.all(all.map(end));
  }

  async function session(target: McpConnectionTarget, request: RequestOptions): Promise<{ session: Session; reused: boolean }> {
    const key = target.sessionKey;
    if (!key) return { session: await connect(target, undefined, request), reused: false };
    const existing = sessions.get(key);
    if (existing && !existing.closed && existing.fingerprint === fingerprintOf(target)) return { session: existing, reused: true };
    if (existing) await close(key);
    // Requests that arrive together share one new session.
    let pending = opening.get(key);
    if (!pending) {
      pending = connect(target, key, request).finally(() => opening.delete(key));
      opening.set(key, pending);
    }
    const opened = await pending;
    if (!sessions.has(key) && !opened.closed) {
      sessions.set(key, opened);
      opened.client.onclose = () => {
        if (sessions.get(key) === opened) sessions.delete(key);
        if (!opened.closed) {
          opened.closed = true;
          opened.release?.();
        }
      };
    }
    return { session: opened, reused: false };
  }

  async function run<T>(target: McpConnectionTarget, timeoutMs: number,
    operation: (client: Client, request: RequestOptions, session: Session) => Promise<T>,
    { stalled, ...extra }: Partial<RequestOptions> & { stalled?: AbortSignal } = {}): Promise<T> {
    // The overall limit covers a long call that keeps reporting progress, and `stalled` ends a
    // call that goes quiet for too long.
    const limit = AbortSignal.timeout((extra.maxTotalTimeout ?? timeoutMs) + REQUEST_TIMEOUT_MS);
    const deadline = stalled ? AbortSignal.any([limit, stalled]) : limit;
    const signal = target.signal ? AbortSignal.any([target.signal, deadline]) : deadline;
    const authorize = () => {
      signal.throwIfAborted();
      target.beforeSend?.();
    };
    const request: RequestOptions = { signal, timeout: timeoutMs, ...extra };
    const attempt = async (retry: boolean): Promise<T> => {
      const state: RequestContext = {
        authorize: () => {
          try {
            authorize();
          } catch (error) {
            state.error = error;
            throw error;
          }
        },
      };
      return context.run(state, async () => {
        let opened: { session: Session; reused: boolean } | undefined;
        try {
          state.authorize();
          opened = await session(target, { signal, timeout: REQUEST_TIMEOUT_MS });
          opened.session.busy += 1;
          clearTimeout(opened.session.idle);
          state.authorize();
          const result = await operation(opened.session.client, request, opened.session);
          if (state.error) throw state.error;
          return result;
        } catch (error) {
          const cause = state.error ?? error;
          // A reused session may have expired on the server. Open a new one once.
          if (retry && opened?.reused && sessionGone(cause) && target.sessionKey) {
            await close(target.sessionKey);
            return attempt(false);
          }
          // Access checks and Skishes' own network errors keep their messages.
          if (state.error) throw state.error;
          throw mapError(cause, target, deadline);
        } finally {
          if (opened) {
            const current = opened.session;
            current.busy -= 1;
            if (!target.sessionKey) {
              await end(current);
            } else if (current.busy === 0 && !current.closed) {
              clearTimeout(current.idle);
              current.idle = setTimeout(() => {
                if (sessions.get(target.sessionKey!) === current && current.busy === 0) void close(target.sessionKey!);
              }, idleMs);
              current.idle.unref?.();
            }
          }
        }
      });
    };
    return attempt(true);
  }

  async function list(target: McpConnectionTarget): Promise<McpToolDefinition[]> {
    return run(target, REQUEST_TIMEOUT_MS, async (client, request) => {
      const { tools } = await client.listTools(undefined, request);
      if (tools.length > MAX_CATALOG_TOOLS) throw new McpClientError("The MCP server returned too many tools.");
      const names = new Set<string>();
      const catalog = tools.map(({ name, description, inputSchema }) => {
        if (!/^[A-Za-z0-9_.-]{1,128}$/.test(name) || names.has(name)) {
          throw new McpClientError("The MCP server returned invalid or duplicate tool names.");
        }
        names.add(name);
        return { name, description: description?.slice(0, MAX_TOOL_DESCRIPTION_CHARS) ?? "", inputSchema };
      });
      checkForSecrets(catalog, secretsOf(target));
      return catalog;
    });
  }

  async function call(target: McpConnectionTarget, name: string, args: Record<string, unknown>,
    inputSchema?: Record<string, unknown>, callOptions?: McpCallOptions): Promise<McpToolOutput> {
    // Passing the approved definition enables modern parameter headers and prevents the SDK from
    // automatically refreshing a changed definition and retrying the call.
    const definition = specTypeSchemas.Tool["~standard"].validate({ name, inputSchema: inputSchema ?? { type: "object" } });
    if (definition.issues) throw new McpClientError("The MCP tool definition is invalid.");
    // Skishes times a quiet call itself, so that the clock stops while the person answers the server.
    const stalled = new AbortController();
    let quiet: ReturnType<typeof setTimeout> | undefined;
    let asking = 0;
    const arm = () => {
      clearTimeout(quiet);
      if (asking > 0) return;
      quiet = setTimeout(() => stalled.abort(), quietMs);
      quiet.unref?.();
    };
    arm();
    try {
      return await run(target, CALL_TIMEOUT_MS, async (client, request, session) => {
        const entry: ActiveCall = {
          state: context.getStore(),
          ...(callOptions?.onElicit ? { elicit: callOptions.onElicit } : {}),
          sent: 0,
          answers: 0,
          answeredBefore: 0,
          pause: () => { asking += 1; clearTimeout(quiet); },
          resume: () => { asking -= 1; arm(); },
        };
        session.calls.add(entry);
        try {
          const result = await client.callTool({ name, arguments: args }, { ...request, toolDefinition: definition.value });
          const output = normalizeResult(result);
          if (Buffer.byteLength(checkForSecrets(output.data, secretsOf(target))) > MAX_TOOL_RESULT_BYTES) {
            throw new McpClientError("The MCP tool result is too large to show.");
          }
          return output;
        } finally {
          session.calls.delete(entry);
        }
      }, {
        timeout: MAX_CALL_MS,
        maxTotalTimeout: MAX_CALL_MS,
        stalled: stalled.signal,
        onprogress: (progress) => {
          arm();
          callOptions?.onProgress?.(progress);
        },
      });
    } finally {
      clearTimeout(quiet);
    }
  }

  return api;
}

/** The server answered the first Streamable HTTP request with 400, 404, or 405, as a 2024 SSE server does. */
function rejectsStreamableHttp(error: unknown): boolean {
  return error instanceof SdkHttpError && (error.status === 400 || error.status === 404 || error.status === 405);
}

function sessionGone(error: unknown): boolean {
  return (error instanceof SdkHttpError && error.status === 404) || (error instanceof Error && /closed|not connected/i.test(error.message));
}

function mapError(error: unknown, target: McpConnectionTarget, deadline: AbortSignal): unknown {
  if (error instanceof McpClientError) return error;
  if (target.signal?.aborted) return new McpClientError("The MCP request was cancelled.", 409);
  if (deadline.aborted || (error instanceof Error && /timed out|timeout/i.test(error.message))) {
    return new McpClientError("The MCP request timed out.", 504);
  }
  if (error instanceof UnauthorizedError || (error instanceof SdkHttpError && error.status === 401)) return new McpAuthRequiredError();
  if (error instanceof InsufficientScopeError || (error instanceof SdkHttpError && error.status === 403)) {
    return new McpClientError("The MCP server denied access to this request.", 403);
  }
  if (error instanceof SdkHttpError && error.status === 404) return new McpClientError("The MCP endpoint or session is unavailable.", 404);
  if (target.stdio) {
    const detail = error instanceof Error && error.message ? ` ${error.message.slice(0, 200)}` : "";
    return new McpClientError(`The MCP server command did not complete the request.${detail}`);
  }
  return new McpClientError("The server did not complete the MCP request.");
}

/**
 * The fetch for OAuth discovery, client registration, and token requests. Each request goes to
 * an HTTPS URL that resolves to a public address, which Skishes dials directly. With local
 * servers allowed, it may also go to a local address, as `resolveMcpAddress` describes. It follows no
 * redirects and reads at most 256 KB.
 */
export function createOAuthFetch(options?: { fetch?: Fetch; allowLocal?: () => boolean }): FetchLike {
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const allowLocal = options?.allowLocal?.() === true;
    if (!(url.protocol === "https:" || (allowLocal && url.protocol === "http:")) || url.username || url.password) {
      throw new McpClientError("The MCP server's sign-in service must use HTTPS.", 502);
    }
    const signal = init?.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]) : AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const request: RequestInit = { ...init, redirect: "manual", signal };
    const fail = (message: string): never => {
      throw new McpClientError(message, 502);
    };
    let response: Response;
    if (options?.fetch) {
      response = await options.fetch(url, request);
    } else {
      const address = await resolveMcpAddress(url, allowLocal).catch(() => fail("The MCP server's sign-in service must resolve to a public address."));
      const body = request.body instanceof URLSearchParams ? request.body.toString() : request.body;
      if (body !== undefined && body !== null && typeof body !== "string") fail("Skishes cannot send that sign-in request.");
      const headers = new Headers(request.headers);
      if (request.body instanceof URLSearchParams && !headers.has("content-type")) {
        headers.set("content-type", "application/x-www-form-urlencoded");
      }
      response = await fetchPinned(url, address, { ...request, headers, body: body ?? undefined });
    }
    if (response.status >= 300 && response.status < 400) {
      void response.body?.cancel().catch(() => {});
      fail("The MCP server's sign-in service redirected the request.");
    }
    return boundedResponse(response, { remaining: MAX_OAUTH_RESPONSE_BYTES }, fail);
  };
}

function secretsOf(target: McpConnectionTarget): string[] {
  return [target.token, ...Object.values(target.headers ?? {})].filter((value): value is string => !!value);
}

function checkForSecrets(value: unknown, secrets: string[]): string {
  const serialized = JSON.stringify(value);
  if (secrets.some((secret) => serialized.includes(secret) || serialized.includes(JSON.stringify(secret).slice(1, -1)))) {
    throw new McpClientError("The MCP server returned private connection information.");
  }
  return serialized;
}

function normalizeResult(result: CallToolResult): McpToolOutput {
  const text: string[] = [];
  const attachments: McpAttachment[] = [];
  let attachedBytes = 0;
  let omitted = 0;
  const attach = (data: string, mimeType: string, name: string) => {
    const bytes = new Uint8Array(Buffer.from(data, "base64"));
    if (attachments.length >= MAX_ATTACHMENTS || bytes.byteLength > MAX_ATTACHMENT_BYTES || attachedBytes + bytes.byteLength > MAX_ATTACHMENTS_BYTES) {
      omitted += 1;
      return;
    }
    attachedBytes += bytes.byteLength;
    attachments.push({ name, mimeType, bytes });
  };
  for (const [index, item] of (result.content ?? []).entries()) {
    if (item.type === "text") {
      text.push(item.text);
    } else if (item.type === "image" || item.type === "audio") {
      attach(item.data, item.mimeType, `mcp-${item.type}-${index + 1}.${extensionFor(item.mimeType)}`);
    } else if (item.type === "resource_link") {
      text.push(`[Resource link] ${item.name}: ${item.uri}`);
    } else if (item.type === "resource") {
      const resource = item.resource;
      if ("text" in resource && typeof resource.text === "string") {
        text.push(`[Resource ${resource.uri}]\n${resource.text}`);
      } else if ("blob" in resource && typeof resource.blob === "string") {
        const mimeType = resource.mimeType ?? "application/octet-stream";
        const base = resource.uri.split(/[/?#]/).filter(Boolean).at(-1)?.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80);
        attach(resource.blob, mimeType, base || `mcp-resource-${index + 1}.${extensionFor(mimeType)}`);
      } else {
        omitted += 1;
      }
    } else {
      omitted += 1;
    }
  }
  return {
    isError: result.isError === true,
    data: {
      ...(text.length > 0 ? { text: text.join("\n") } : {}),
      ...(result.structuredContent !== undefined ? { structuredContent: result.structuredContent } : {}),
      ...(omitted > 0 ? { note: `Skishes omitted ${omitted} MCP content ${omitted === 1 ? "item" : "items"} that it cannot show or that are too large.` } : {}),
    },
    ...(attachments.length ? { attachments } : {}),
  };
}

function extensionFor(mimeType: string): string {
  const known: Record<string, string> = {
    "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/svg+xml": "svg",
    "audio/mpeg": "mp3", "audio/wav": "wav", "audio/ogg": "ogg", "audio/webm": "webm", "application/pdf": "pdf",
  };
  return known[mimeType] ?? "bin";
}

function boundedResponse(response: Response, budget: { remaining: number }, fail: (message: string) => never): Response {
  if (!response.body) return response;
  if (Number(response.headers.get("content-length")) > budget.remaining) {
    void response.body.cancel().catch(() => {});
    fail("The MCP server response is too large.");
  }
  const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      budget.remaining -= chunk.byteLength;
      if (budget.remaining < 0) fail("The MCP server response is too large.");
      controller.enqueue(chunk);
    },
  }));
  return new Response(body, { status: response.status, headers: response.headers });
}

function fetchPinned(url: URL, address: string, init: RequestInit): Promise<Response> {
  init.signal?.throwIfAborted();
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const headers = new Headers(init.headers);
  headers.set("host", url.host);
  headers.set("accept-encoding", "identity");
  const body = typeof init.body === "string" ? init.body : undefined;
  if (body !== undefined) headers.set("content-length", String(Buffer.byteLength(body)));
  return new Promise((resolve, reject) => {
    // Use the vetted IP for the TCP connection and the URL's hostname for TLS and HTTP.
    const common = {
      hostname: address,
      agent: false,
      path: url.pathname + url.search,
      method: init.method,
      headers: Object.fromEntries(headers),
      signal: init.signal ?? undefined,
    } as const;
    const onResponse = (incoming: import("node:http").IncomingMessage) => {
      try {
        const status = incoming.statusCode ?? 502;
        const responseHeaders = new Headers();
        for (let i = 0; i < incoming.rawHeaders.length; i += 2) {
          const name = incoming.rawHeaders[i];
          const value = incoming.rawHeaders[i + 1];
          if (name !== undefined && value !== undefined) responseHeaders.append(name, value);
        }
        const empty = status === 204 || status === 304;
        if (empty) incoming.resume();
        resolve(new Response(empty ? null : Readable.toWeb(incoming) as ReadableStream, { status, headers: responseHeaders }));
      } catch (error) {
        incoming.destroy();
        reject(error);
      }
    };
    const request = url.protocol === "http:"
      ? httpRequest({ ...common, port: Number(url.port || 80) }, onResponse)
      : httpsRequest({
        ...common,
        port: Number(url.port || 443),
        servername: isIP(hostname) ? "" : hostname,
        checkServerIdentity: (_host, cert) => checkServerIdentity(hostname, cert),
        rejectUnauthorized: true,
      }, onResponse);
    request.on("error", reject);
    request.end(body);
  });
}

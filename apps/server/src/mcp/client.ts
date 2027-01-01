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
  ProtocolError,
  SdkError,
  SdkErrorCode,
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

/** Something that a server offers for reading, such as a file or a record. */
export interface McpResourceDefinition {
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
}

/** A prompt template that a server offers. */
export interface McpPromptDefinition {
  name: string;
  description?: string;
  arguments?: Array<{ name: string; description?: string; required?: boolean }>;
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
  /** The server's resources, or none when it does not offer any. */
  listResources(target: McpConnectionTarget): Promise<McpResourceDefinition[]>;
  readResource(target: McpConnectionTarget, uri: string): Promise<McpToolOutput>;
  /** The server's prompt templates, or none when it does not offer any. */
  listPrompts(target: McpConnectionTarget): Promise<McpPromptDefinition[]>;
  getPrompt(target: McpConnectionTarget, name: string, args?: Record<string, string>): Promise<McpToolOutput>;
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

/**
 * A tool call reached the server, and Skishes got no answer: the connection closed, the call
 * timed out, or it was cancelled. The server may have run it. Skishes never sends such a call
 * again on its own, so only a new approval from the person can repeat it.
 */
export class McpOutcomeUnknownError extends McpClientError {
  constructor(reason: string) {
    super(`${reason} The MCP server may have run the call anyway. Skishes did not send it again.`, 504);
    this.name = "McpOutcomeUnknownError";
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
const MAX_TOOL_RESULT_BYTES = 256 * 1024;
const MAX_TOOL_DESCRIPTION_CHARS = 2_000;
export const MAX_CATALOG_TOOLS = 512;
/** Lets a server that lists 16 tools on a page reach the limit on tools. */
const MAX_TOOL_PAGES = 32;
/** Skishes hashes, saves, and reads tool definitions again and again, in the process that everyone shares. */
const MAX_TOOL_SCHEMA_BYTES = 64 * 1024;
const MAX_CATALOG_BYTES = 2 * 1024 * 1024;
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
  /** Skishes stopped the request before it left, or the server refused it before running it. */
  refused?: boolean;
}

/**
 * One tool call, across the sessions that it may try. A server's request for input belongs to
 * it, and it counts how many times the call may have reached the server.
 */
interface ActiveCall {
  state: RequestContext | undefined;
  elicit?: McpCallOptions["onElicit"];
  /** How many times the call may have reached the server. A request refused before it ran does not count. */
  sent: number;
  /** How many server requests it answered in all, and by the time that it was last sent. */
  answers: number;
  answeredBefore: number;
  /** The server sent the call's result. */
  answered?: boolean;
  pause(): void;
  resume(): void;
}

interface Session {
  key: string | undefined;
  calls: Set<ActiveCall>;
  client: Client;
  transport: Transport;
  fingerprint: string;
  busy: number;
  idle?: ReturnType<typeof setTimeout>;
  closed: boolean;
  /** New requests go to a newer session, and this one closes when its last request ends. */
  stale?: boolean;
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
  /** The current session for each key, which new requests use. */
  const sessions = new Map<string, Session>();
  /** Every open session, including stale ones that still finish a request. */
  const live = new Set<Session>();
  const opening = new Map<string, Promise<Session>>();
  const context = new AsyncLocalStorage<RequestContext>();
  const idleMs = options?.idleMs ?? SESSION_IDLE_MS;
  const quietMs = options?.quietMs ?? CALL_TIMEOUT_MS;
  const api: McpTransport = { list, call, listResources, readResource, listPrompts, getPrompt, close, closeAll };

  function fingerprintOf(target: McpConnectionTarget): string {
    return JSON.stringify([target.endpoint, target.token ?? null, target.headers ?? {}, target.allowLocal === true,
      target.transport ?? null, target.stdio?.fingerprint ?? null]);
  }

  function guardedFetch(target: McpConnectionTarget, url: URL, sameOriginOnly: boolean): FetchLike {
    let pinnedAddress: Promise<string> | undefined;
    return async (destination, init) => {
      // Streams read the body later, so keep this request's context for errors found then.
      const state = context.getStore();
      const fail = (message: string, status?: number, refused = false): never => {
        const error = new McpClientError(message, status);
        if (state) {
          state.error = error;
          if (refused) state.refused = true;
        }
        throw error;
      };
      const authorize = () => state?.authorize();
      const address = new URL(destination instanceof Request ? destination.url : String(destination));
      if (sameOriginOnly ? address.origin !== url.origin : address.href !== url.href) {
        fail("The server tried to change to a different MCP endpoint.", undefined, true);
      }
      if (typeof init?.body === "string" && Buffer.byteLength(init.body) > MAX_REQUEST_BYTES) {
        fail("The MCP request is too large to send.", 400, true);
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
          fail(error instanceof McpClientError ? error.message : "The MCP endpoint must resolve to a reachable public address.", 400, true));
        authorize();
        response = await fetchPinned(address, pinned, request);
      }
      if (response.status >= 300 && response.status < 400) {
        void response.body?.cancel().catch(() => {});
        fail("The MCP endpoint redirects. Use its final URL.", 400, true);
      }
      if (response.status === 401) {
        void response.body?.cancel().catch(() => {});
        const challenge = extractWWWAuthenticateParams(response);
        const error = new McpAuthRequiredError(challenge.resourceMetadataUrl?.href, challenge.scope);
        if (state) {
          state.error = error;
          state.refused = true;
        }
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
   * Counts each time an approved call may reach the server. A modern server continues a call by
   * asking Skishes to send it again with the person's answers. Any other repeat stops before it
   * leaves the host. The count lives on the call, so a new session does not reset it.
   */
  function guardRepeats(transport: Transport, calls: Set<ActiveCall>): void {
    const send = transport.send.bind(transport);
    transport.send = async (message, options) => {
      const state = context.getStore();
      const call = "method" in message && message.method === "tools/call"
        ? [...calls].find((entry) => entry.state !== undefined && entry.state === state)
        : undefined;
      if (!call) return send(message, options);
      const params = (message as { params?: { inputResponses?: unknown } }).params;
      const answered = typeof params?.inputResponses === "object" && params.inputResponses !== null && Object.keys(params.inputResponses).length > 0;
      if (call.sent > 0 && (!answered || call.answers === call.answeredBefore)) {
        // The server answered the first request by asking for the call again, so it did not run it.
        call.answered = true;
        throw new McpClientError("The MCP server asked Skishes to repeat an approved call without asking for input.");
      }
      call.sent += 1;
      call.answeredBefore = call.answers;
      try {
        return await send(message, options);
      } catch (error) {
        // A request that never left, or that the server refused with an HTTP error, did not run.
        if (refusedBeforeRun(error, state)) call.sent -= 1;
        throw error;
      }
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
      return { key, calls, client, transport, fingerprint, busy: 0, closed: false, ...(release ? { release } : {}) };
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
        return { key, calls, client, transport, fingerprint, busy: 0, closed: false };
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
    live.delete(session);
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

  /** Closes a key's sessions now, even with a request running, such as when a connection is removed. */
  async function close(key: string): Promise<void> {
    sessions.delete(key);
    await Promise.all([...live].filter((session) => session.key === key).map(end));
  }

  /** Closes every session now, such as when the host owner turns MCP off. */
  async function closeAll(): Promise<void> {
    sessions.clear();
    await Promise.all([...live].map(end));
  }

  /**
   * Stops sending new requests to a session, such as after its credentials changed. A session
   * that is running a request finishes it first, because closing it could leave a call's outcome
   * unknown.
   */
  function retire(key: string, session: Session): void {
    if (sessions.get(key) === session) sessions.delete(key);
    session.stale = true;
    if (session.busy === 0) void end(session);
  }

  async function session(target: McpConnectionTarget, request: RequestOptions): Promise<{ session: Session; reused: boolean }> {
    const key = target.sessionKey;
    const fingerprint = fingerprintOf(target);
    if (!key) {
      const opened = await connect(target, undefined, request);
      live.add(opened);
      return { session: opened, reused: false };
    }
    const existing = sessions.get(key);
    if (existing && !existing.closed && existing.fingerprint === fingerprint) return { session: existing, reused: true };
    if (existing) retire(key, existing);
    // Requests with the same settings that arrive together share one new session.
    const pendingKey = `${key}\n${fingerprint}`;
    let pending = opening.get(pendingKey);
    if (!pending) {
      pending = connect(target, key, request).finally(() => opening.delete(pendingKey));
      opening.set(pendingKey, pending);
    }
    const opened = await pending;
    if (!opened.closed && !live.has(opened)) {
      live.add(opened);
      const current = sessions.get(key);
      if (current && current !== opened) retire(key, current);
      sessions.set(key, opened);
      opened.client.onclose = () => {
        if (sessions.get(key) === opened) sessions.delete(key);
        live.delete(opened);
        if (!opened.closed) {
          opened.closed = true;
          opened.release?.();
        }
      };
    }
    return { session: opened, reused: false };
  }

  /**
   * Runs one request on the target's session. When a reused session turns out to be gone, it
   * opens a new one and tries once more, but only if `mayRetry` agrees. For a tool call, that
   * means that the call never reached the server. `mapFailure` turns other errors into the
   * message that the caller sees.
   */
  async function run<T>(target: McpConnectionTarget, timeoutMs: number,
    operation: (client: Client, request: RequestOptions, session: Session) => Promise<T>,
    { stalled, mayRetry = sessionGone, mapFailure, ...extra }: Partial<RequestOptions> & {
      stalled?: AbortSignal;
      mayRetry?: (cause: unknown) => boolean;
      mapFailure?: (mapped: unknown, cause: unknown, deadline: AbortSignal) => unknown;
    } = {}): Promise<T> {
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
          if (retry && opened?.reused && target.sessionKey && !target.signal?.aborted && !deadline.aborted && mayRetry(cause)) {
            const key = target.sessionKey;
            if (sessions.get(key) === opened.session) sessions.delete(key);
            opened.session.stale = true;
            return attempt(false);
          }
          // Access checks and Skishes' own network errors keep their messages.
          const mapped = state.error ?? mapError(cause, target, deadline);
          throw mapFailure ? mapFailure(mapped, cause, deadline) : mapped;
        } finally {
          if (opened) {
            const current = opened.session;
            current.busy -= 1;
            if (!target.sessionKey || (current.stale && current.busy === 0)) {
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
      let bytes = 0;
      const catalog = tools.map(({ name, description, inputSchema }) => {
        if (!/^[A-Za-z0-9_.-]{1,128}$/.test(name) || names.has(name)) {
          throw new McpClientError("The MCP server returned invalid or duplicate tool names.");
        }
        names.add(name);
        const size = Buffer.byteLength(JSON.stringify(inputSchema));
        bytes += size;
        if (size > MAX_TOOL_SCHEMA_BYTES) throw new McpClientError(`The MCP server's tool ${name} describes its input with more than ${MAX_TOOL_SCHEMA_BYTES / 1024} KB.`);
        if (bytes > MAX_CATALOG_BYTES) throw new McpClientError(`The MCP server describes its tools with more than ${MAX_CATALOG_BYTES / 1024} KB.`);
        return { name, description: description?.slice(0, MAX_TOOL_DESCRIPTION_CHARS) ?? "", inputSchema };
      });
      checkForSecrets(catalog, secretsOf(target));
      return catalog;
    });
  }

  async function call(target: McpConnectionTarget, name: string, args: Record<string, unknown>,
    inputSchema?: Record<string, unknown>, callOptions?: McpCallOptions): Promise<McpToolOutput> {
    checkRequestSize(args);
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
    // One record for the whole call, so that a second session cannot send it again.
    const entry: ActiveCall = {
      state: undefined,
      ...(callOptions?.onElicit ? { elicit: callOptions.onElicit } : {}),
      sent: 0,
      answers: 0,
      answeredBefore: 0,
      pause: () => { asking += 1; clearTimeout(quiet); },
      resume: () => { asking -= 1; arm(); },
    };
    arm();
    try {
      return await run(target, CALL_TIMEOUT_MS, async (client, request, session) => {
        entry.state = context.getStore();
        session.calls.add(entry);
        try {
          const result = await client.callTool({ name, arguments: args }, { ...request, toolDefinition: definition.value });
          entry.answered = true;
          const output = normalizeResult(result, secretsOf(target));
          if (Buffer.byteLength(checkForSecrets(shownOutput(output), secretsOf(target))) > MAX_TOOL_RESULT_BYTES) {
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
        // Only a call that never reached the server may go out on a new session.
        mayRetry: (cause) => entry.sent === 0 && sessionGone(cause),
        mapFailure: (mapped, cause, deadline) => {
          if (entry.sent === 0) return mapped;
          // The server answered with an error, so the outcome is known.
          if (cause instanceof ProtocolError) return serverError(cause, target);
          // The server answered, and Skishes refused to show the result or could not read it.
          if (entry.answered || (cause instanceof SdkError && cause.code === SdkErrorCode.InvalidResult)) return mapped;
          if (target.signal?.aborted) return new McpOutcomeUnknownError("The MCP call was cancelled after Skishes sent it.");
          if (deadline.aborted || (mapped instanceof McpClientError && mapped.status === 504)) {
            return new McpOutcomeUnknownError("The MCP call timed out before the server answered.");
          }
          return new McpOutcomeUnknownError(target.stdio
            ? "The MCP server command stopped before it answered the call."
            : "The connection to the MCP server ended before it answered the call.");
        },
        onprogress: (progress) => {
          arm();
          callOptions?.onProgress?.(progress);
        },
      });
    } finally {
      clearTimeout(quiet);
    }
  }

  /** Runs a request that only reads, so a lost session may send it again. The result has the limit of a tool's result. */
  async function read<T>(target: McpConnectionTarget, timeoutMs: number, what: string, operation: (client: Client, request: RequestOptions) => Promise<T>,
    shown: (result: T) => unknown = (result) => result): Promise<T> {
    return run(target, timeoutMs, async (client, request) => {
      const result = await operation(client, request);
      if (Buffer.byteLength(checkForSecrets(shown(result), secretsOf(target))) > MAX_TOOL_RESULT_BYTES) {
        throw new McpClientError(`The MCP server's ${what} is too large to show.`);
      }
      return result;
    }, { mapFailure: (mapped, cause) => cause instanceof ProtocolError ? serverError(cause, target) : mapped });
  }

  /** What the model and the person see of a result: its data, and its files' names and types. */
  const shownOutput = ({ data, attachments }: McpToolOutput) => [data, attachments?.map(({ name, mimeType }) => [name, mimeType])];

  function listResources(target: McpConnectionTarget): Promise<McpResourceDefinition[]> {
    return read(target, REQUEST_TIMEOUT_MS, "list of resources", async (client, request) => {
      if (!client.getServerCapabilities()?.resources) return [];
      const { resources } = await client.listResources(undefined, { ...request, cacheMode: "bypass" });
      if (resources.length > MAX_CATALOG_TOOLS) throw new McpClientError("The MCP server returned too many resources.");
      return resources.map(({ uri, name, description, mimeType }) => ({
        uri, name, ...(description ? { description: description.slice(0, MAX_TOOL_DESCRIPTION_CHARS) } : {}), ...(mimeType ? { mimeType } : {}),
      }));
    });
  }

  async function readResource(target: McpConnectionTarget, uri: string): Promise<McpToolOutput> {
    checkRequestSize(uri);
    return read(target, CALL_TIMEOUT_MS, "resource", async (client, request) => {
      if (!client.getServerCapabilities()?.resources) throw new McpClientError("This MCP server does not offer resources.", 400);
      const { contents } = await client.readResource({ uri }, { ...request, cacheMode: "bypass" });
      return normalizeResult({ content: contents.map((resource) => ({ type: "resource" as const, resource })) }, secretsOf(target));
    }, shownOutput);
  }

  function listPrompts(target: McpConnectionTarget): Promise<McpPromptDefinition[]> {
    return read(target, REQUEST_TIMEOUT_MS, "list of prompts", async (client, request) => {
      if (!client.getServerCapabilities()?.prompts) return [];
      const { prompts } = await client.listPrompts(undefined, { ...request, cacheMode: "bypass" });
      if (prompts.length > MAX_CATALOG_TOOLS) throw new McpClientError("The MCP server returned too many prompts.");
      return prompts.map((prompt) => ({
        name: prompt.name,
        ...(prompt.description ? { description: prompt.description.slice(0, MAX_TOOL_DESCRIPTION_CHARS) } : {}),
        ...(prompt.arguments?.length ? { arguments: prompt.arguments.map(({ name, description, required }) => ({
          name, ...(description ? { description: description.slice(0, MAX_TOOL_DESCRIPTION_CHARS) } : {}), ...(required ? { required } : {}),
        })) } : {}),
      }));
    });
  }

  async function getPrompt(target: McpConnectionTarget, name: string, args: Record<string, string> = {}): Promise<McpToolOutput> {
    checkRequestSize({ name, args });
    return read(target, CALL_TIMEOUT_MS, "prompt", async (client, request) => {
      if (!client.getServerCapabilities()?.prompts) throw new McpClientError("This MCP server does not offer prompts.", 400);
      const { description, messages } = await client.getPrompt({ name, arguments: args }, request);
      const output = normalizeResult({ content: messages.map(({ role, content }) =>
        content.type === "text" ? { ...content, text: `[${role}] ${content.text}` } : content) }, secretsOf(target));
      return description ? { ...output, data: { description, ...output.data } } : output;
    }, shownOutput);
  }

  return api;
}

/** The HTTP transport also checks its whole request, but a command server's input has no other limit. */
function checkRequestSize(value: unknown): void {
  if (Buffer.byteLength(JSON.stringify(value)) > MAX_REQUEST_BYTES) throw new McpClientError("The MCP request is too large to send.", 400);
}

/** The server's own error, unless it holds private connection information. */
function serverError(cause: ProtocolError, target: McpConnectionTarget): unknown {
  const detail = cause.message.replace(/^MCP error -?\d+:\s*/u, "").slice(0, 300);
  try {
    checkForSecrets(cause.message, secretsOf(target));
  } catch (error) {
    return error;
  }
  return new McpClientError(`The MCP server answered with an error: ${detail}`);
}

/** The server answered the first Streamable HTTP request with 400, 404, or 405, as a 2024 SSE server does. */
function rejectsStreamableHttp(error: unknown): boolean {
  return error instanceof SdkHttpError && (error.status === 400 || error.status === 404 || error.status === 405);
}

/**
 * Whether a reused session seems gone: the server answered 404 for its session, or the
 * connection was closed or not connected. Use it alone only for requests without side effects,
 * such as listing tools. A tool call also needs proof that it never reached the server.
 */
function sessionGone(error: unknown): boolean {
  if (error instanceof SdkHttpError) return error.status === 404;
  if (error instanceof SdkError) return error.code === SdkErrorCode.NotConnected || error.code === SdkErrorCode.ConnectionClosed;
  return false;
}

/** Whether a request never ran: Skishes stopped it before it left, or the server refused it with an HTTP error. */
function refusedBeforeRun(error: unknown, state: RequestContext | undefined): boolean {
  if (state?.refused) return true;
  if (error instanceof SdkHttpError) return typeof error.status === "number" && error.status >= 400 && error.status < 500;
  return error instanceof SdkError && error.code === SdkErrorCode.NotConnected;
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

const SECRET_RETURNED = "The MCP server returned private connection information.";

function checkForSecrets(value: unknown, secrets: string[]): string {
  const serialized = JSON.stringify(value);
  if (secrets.some((secret) => serialized.includes(secret) || serialized.includes(JSON.stringify(secret).slice(1, -1)))) {
    throw new McpClientError(SECRET_RETURNED);
  }
  return serialized;
}

/** Checks a decoded file for the same secrets, which its base64 form hides from a check of the text. */
export function checkBytesForSecrets(bytes: Uint8Array, secrets: string[]): void {
  const file = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // A search of the bytes finds a secret in any kind of file, also next to bytes that are not text.
  const found = secrets.flatMap((secret) => [secret, JSON.stringify(secret).slice(1, -1)])
    .some((secret) => file.includes(secret, 0, "utf8") || file.includes(secret, 0, "latin1"));
  if (found) throw new McpClientError(SECRET_RETURNED);
}

/** Splits a result into text for the model and files. It throws when a file holds one of `secrets`. */
function normalizeResult(result: Pick<CallToolResult, "content" | "structuredContent" | "isError">, secrets: string[]): McpToolOutput {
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
    checkBytesForSecrets(bytes, secrets);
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

export function fetchPinned(url: URL, address: string, init: RequestInit): Promise<Response> {
  init.signal?.throwIfAborted();
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const headers = new Headers(init.headers);
  headers.set("host", url.host);
  headers.set("accept-encoding", "identity");
  // Some servers, such as Strava's, answer 403 to a request that names no client.
  if (!headers.has("user-agent")) headers.set("user-agent", "skishes");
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

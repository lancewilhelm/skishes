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
  StreamableHTTPClientTransport,
  UnauthorizedError,
  extractWWWAuthenticateParams,
  specTypeSchemas,
  type FetchLike,
  type CallToolResult,
  type RequestOptions,
} from "@modelcontextprotocol/client";
import { resolvePublicAddress } from "../command-proxy.ts";
import { VERSION } from "../config.ts";

export interface McpConnectionTarget {
  endpoint: string;
  token?: string | null;
  /** Custom headers, such as an API key header. Their values are secrets. */
  headers?: Record<string, string>;
  /** The host owner allows servers on loopback, a private network, or Tailscale. */
  allowLocal?: boolean;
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
  data: Record<string, unknown>;
}

export interface McpTransport {
  list(target: McpConnectionTarget): Promise<McpToolDefinition[]>;
  call(
    target: McpConnectionTarget,
    name: string,
    args: Record<string, unknown>,
    inputSchema?: Record<string, unknown>,
  ): Promise<McpToolOutput>;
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
const SESSION_CLOSE_TIMEOUT_MS = 500;
const MAX_REQUEST_BYTES = 128 * 1024;
const MAX_RESPONSE_BYTES = 1024 * 1024;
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

export function createMcpTransport(options?: { fetch?: Fetch }): McpTransport {
  async function exchange<T>(
    target: McpConnectionTarget,
    operation: (client: Client, request: RequestOptions) => Promise<T>,
  ): Promise<T> {
    const url = new URL(validateMcpEndpoint(target.endpoint, target.allowLocal));
    const token = target.token;
    if (token && (token.length > 8_192 || !/^[A-Za-z0-9._~+/-]+=*$/.test(token))) {
      throw new McpClientError("Enter a bearer token without spaces or other HTTP header characters.", 400);
    }
    const close = new AbortController();
    const deadline = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const signal = AbortSignal.any(target.signal ? [target.signal, deadline, close.signal] : [deadline, close.signal]);
    const budget = { remaining: MAX_RESPONSE_BYTES };
    let pinnedAddress: Promise<string> | undefined;
    let accessError: unknown;
    let networkError: McpClientError | undefined;
    function failRequest(message: string, status?: number): never {
      networkError = new McpClientError(message, status);
      throw networkError;
    }
    function authorize() {
      signal.throwIfAborted();
      try {
        target.beforeSend?.();
      } catch (error) {
        accessError = error;
        throw error;
      }
    }

    const transport = new StreamableHTTPClientTransport(url, {
      requestInit: { headers: { ...target.headers, ...(token ? { Authorization: `Bearer ${token}` } : {}) }, redirect: "manual" },
      onInsufficientScope: "throw",
      reconnectionOptions: { maxRetries: 0, initialReconnectionDelay: 0, maxReconnectionDelay: 0, reconnectionDelayGrowFactor: 1 },
      async fetch(destination, init) {
        if (new URL(destination).href !== url.href) {
          failRequest("The server tried to change to a different MCP endpoint.");
        }
        if (typeof init?.body === "string" && Buffer.byteLength(init.body) > MAX_REQUEST_BYTES) {
          failRequest("The MCP request is too large to send.", 400);
        }
        const signals = init?.signal ? [signal, init.signal] : [signal];
        if (init?.method === "DELETE") signals.push(AbortSignal.timeout(SESSION_CLOSE_TIMEOUT_MS));
        const request: RequestInit = { ...init, redirect: "manual", signal: AbortSignal.any(signals) };
        authorize();
        let response: Response;
        if (options?.fetch) {
          response = await options.fetch(url, request);
        } else {
          pinnedAddress ??= resolveMcpAddress(url, target.allowLocal === true).catch((error) =>
            failRequest(error instanceof McpClientError ? error.message : "The MCP endpoint must resolve to a reachable public address.", 400));
          const address = await pinnedAddress;
          authorize();
          response = await fetchPinned(url, address, request);
        }
        if (response.status >= 300 && response.status < 400) {
          void response.body?.cancel().catch(() => {});
          failRequest("The MCP endpoint redirects. Use its final URL.", 400);
        }
        if (response.status === 401) {
          void response.body?.cancel().catch(() => {});
          const challenge = extractWWWAuthenticateParams(response);
          networkError = new McpAuthRequiredError(challenge.resourceMetadataUrl?.href, challenge.scope);
          throw networkError;
        }
        return boundedResponse(response, budget, failRequest);
      },
    });
    const client = new Client({ name: "Skishes", version: VERSION }, {
      logger: {},
      inputRequired: { autoFulfill: false },
      versionNegotiation: { mode: "auto" },
      listMaxPages: MAX_TOOL_PAGES,
    });
    const request = { signal, timeout: REQUEST_TIMEOUT_MS };
    try {
      authorize();
      await client.connect(transport, request);
      const result = await operation(client, request);
      if (accessError !== undefined) throw accessError;
      if (networkError) throw networkError;
      return result;
    } catch (error) {
      if (accessError !== undefined) throw accessError;
      if (networkError) throw networkError;
      if (error instanceof McpClientError) throw error;
      if (target.signal?.aborted) throw new McpClientError("The MCP request was cancelled.", 409);
      if (deadline.aborted) throw new McpClientError("The MCP request timed out.", 504);
      if (error instanceof UnauthorizedError || (error instanceof SdkHttpError && error.status === 401)) {
        throw new McpAuthRequiredError();
      }
      if (error instanceof InsufficientScopeError || (error instanceof SdkHttpError && error.status === 403)) {
        throw new McpClientError("The MCP server denied access to this request.", 403);
      }
      if (error instanceof SdkHttpError && error.status === 404) {
        throw new McpClientError("The MCP endpoint or session is unavailable.", 404);
      }
      throw new McpClientError("The server did not complete the MCP request.");
    } finally {
      if (transport.sessionId && !signal.aborted) await transport.terminateSession().catch(() => {});
      close.abort();
      await client.close();
    }
  }

  return {
    list: (target) => exchange(target, async (client, request) => {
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
    }),
    call: (target, name, args, inputSchema) => exchange(target, async (client, request) => {
      // Passing the approved definition enables modern parameter headers and prevents the SDK from
      // automatically refreshing a changed definition and retrying the call.
      const definition = specTypeSchemas.Tool["~standard"].validate({ name, inputSchema: inputSchema ?? { type: "object" } });
      if (definition.issues) throw new McpClientError("The MCP tool definition is invalid.");
      const result = await client.callTool({ name, arguments: args }, { ...request, toolDefinition: definition.value });
      const output = normalizeResult(result);
      if (Buffer.byteLength(checkForSecrets(output, secretsOf(target))) > MAX_TOOL_RESULT_BYTES) {
        throw new McpClientError("The MCP tool result is too large to show.");
      }
      return output;
    }),
  };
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
  const text = result.content?.flatMap((item) => item.type === "text" ? [item.text] : []) ?? [];
  const omitted = (result.content?.length ?? 0) - text.length;
  return {
    isError: result.isError === true,
    data: {
      ...(text.length > 0 ? { text: text.join("\n") } : {}),
      ...(result.structuredContent !== undefined ? { structuredContent: result.structuredContent } : {}),
      ...(omitted > 0 ? { note: "Skishes omitted non-text MCP content." } : {}),
    },
  };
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

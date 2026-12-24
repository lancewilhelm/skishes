import { createHash } from "node:crypto";
import { createMcpTransport, createOAuthFetch } from "../../src/mcp/client.ts";

export const MCP_OAUTH_ENDPOINT = "https://mcp-oauth.example/mcp";
const RESOURCE_METADATA = "https://mcp-oauth.example/.well-known/oauth-protected-resource/mcp";
const ISSUER = "https://auth-oauth.example";

/**
 * An MCP server that requires OAuth, with its own authorization server. It registers clients
 * dynamically, checks PKCE, and issues access and refresh tokens. `authorize` plays the browser.
 */
export function serveMcpOAuthFixture(options: { authorizationServer?: string; issuer?: string; /** The issuer from the second metadata request on. */ laterIssuer?: string } = {}) {
  const authorizationServer = options.authorizationServer ?? ISSUER;
  const metadataPath = `/.well-known/oauth-authorization-server${new URL(authorizationServer).pathname.replace(/\/$/u, "")}`;
  const clients = new Map<string, { redirectUris: string[] }>();
  const codes = new Map<string, { clientId: string; challenge: string; redirectUri: string }>();
  const accessTokens = new Set<string>();
  const refreshTokens = new Set<string>();
  const log: string[] = [];
  let metadataRequests = 0;
  let serial = 0;
  const next = (prefix: string) => `${prefix}-${++serial}`;
  const serverInfo = { name: "oauth-fixture", version: "1.0.0" };

  function issue() {
    const access = next("access");
    const refresh = next("refresh");
    accessTokens.add(access);
    refreshTokens.add(refresh);
    return Response.json({ access_token: access, refresh_token: refresh, token_type: "Bearer", expires_in: 3600 });
  }

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      log.push(`${request.method} ${url.pathname}`);
      if (url.pathname === "/.well-known/oauth-protected-resource/mcp") {
        return Response.json({ resource: MCP_OAUTH_ENDPOINT, authorization_servers: [authorizationServer] });
      }
      if (url.pathname === metadataPath) {
        metadataRequests += 1;
        return Response.json({
          issuer: (metadataRequests > 1 ? options.laterIssuer : undefined) ?? options.issuer ?? authorizationServer,
          authorization_endpoint: `${ISSUER}/authorize`,
          token_endpoint: `${ISSUER}/token`,
          registration_endpoint: `${ISSUER}/register`,
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: ["none"],
        });
      }
      if (url.pathname === "/register" && request.method === "POST") {
        const metadata = await request.json() as { redirect_uris: string[] };
        const clientId = next("client");
        clients.set(clientId, { redirectUris: metadata.redirect_uris });
        return Response.json({ ...metadata, client_id: clientId }, { status: 201 });
      }
      if (url.pathname === "/token" && request.method === "POST") {
        const form = new URLSearchParams(await request.text());
        if (form.get("grant_type") === "authorization_code") {
          const code = codes.get(form.get("code") ?? "");
          codes.delete(form.get("code") ?? "");
          const verifier = form.get("code_verifier") ?? "";
          const challenge = createHash("sha256").update(verifier).digest("base64url");
          if (!code || code.clientId !== form.get("client_id") || code.challenge !== challenge || code.redirectUri !== form.get("redirect_uri")) {
            return Response.json({ error: "invalid_grant" }, { status: 400 });
          }
          return issue();
        }
        if (form.get("grant_type") === "refresh_token") {
          const refresh = form.get("refresh_token") ?? "";
          if (!refreshTokens.delete(refresh)) return Response.json({ error: "invalid_grant" }, { status: 400 });
          return issue();
        }
        return Response.json({ error: "unsupported_grant_type" }, { status: 400 });
      }
      if (url.pathname !== "/mcp" || request.method !== "POST") return new Response(null, { status: 404 });
      const bearer = request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
      if (!accessTokens.has(bearer)) {
        return new Response(null, { status: 401, headers: { "www-authenticate": `Bearer resource_metadata="${RESOURCE_METADATA}"` } });
      }
      const message = await request.json() as { id?: unknown; method: string; params?: { name?: string } };
      const reply = (result: Record<string, unknown>) => Response.json({ jsonrpc: "2.0", id: message.id ?? null, result: {
        ...result, resultType: "complete", _meta: { "io.modelcontextprotocol/serverInfo": serverInfo } } });
      if (message.method === "server/discover") {
        return reply({ supportedVersions: ["2026-07-28"], capabilities: { tools: {} }, ttlMs: 0, cacheScope: "private" });
      }
      if (message.method === "tools/list") {
        return reply({ tools: [{ name: "whoami", description: "Return the signed-in account.", inputSchema: { type: "object" } }], ttlMs: 0, cacheScope: "private" });
      }
      if (message.method === "tools/call" && message.params?.name === "whoami") {
        return reply({ content: [{ type: "text", text: "Signed in as the fixture account." }] });
      }
      return Response.json({ jsonrpc: "2.0", id: message.id ?? null, error: { code: -32601, message: "Method not found." } });
    },
  });

  const local = (input: URL | string | Request) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname !== "mcp-oauth.example" && url.hostname !== "auth-oauth.example") {
      throw new Error(`The OAuth fixture does not serve ${url.hostname}.`);
    }
    return new URL(url.pathname + url.search, server.url);
  };

  return {
    log,
    transport: createMcpTransport({ fetch: (input, init) => fetch(local(input), init) }),
    oauthFetch: createOAuthFetch({ fetch: (input, init) => fetch(local(input), init) }),
    /** Approves the sign-in page as the person would, and returns the callback URL. */
    authorize(signInUrl: string): string {
      const url = new URL(signInUrl);
      const clientId = url.searchParams.get("client_id") ?? "";
      const redirectUri = url.searchParams.get("redirect_uri") ?? "";
      if (!clients.get(clientId)?.redirectUris.includes(redirectUri)) throw new Error("Unknown client or callback.");
      if (url.searchParams.get("code_challenge_method") !== "S256") throw new Error("PKCE is required.");
      const code = next("code");
      codes.set(code, { clientId, challenge: url.searchParams.get("code_challenge") ?? "", redirectUri });
      const callback = new URL(redirectUri);
      callback.searchParams.set("code", code);
      callback.searchParams.set("state", url.searchParams.get("state") ?? "");
      return callback.href;
    },
    /** Makes every access token fail, as when it expires early. */
    expireAccessTokens: () => accessTokens.clear(),
    /** Revokes every token, so that only a new sign-in works. */
    revokeAll: () => {
      accessTokens.clear();
      refreshTokens.clear();
    },
    close: () => server.stop(true),
  };
}

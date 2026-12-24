import {
  auth,
  IssuerMismatchError,
  type FetchLike,
  type OAuthClientMetadata,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
  type StoredOAuthClientInformation,
  type StoredOAuthTokens,
} from "@modelcontextprotocol/client";
import type { McpOAuthCredentials } from "../secrets.ts";
import { McpClientError } from "./client.ts";

/** How long a person has to finish signing in after Skishes opens the sign-in page. */
const SIGN_IN_TTL_MS = 10 * 60 * 1000;
/** Refresh an access token this long before the server says that it expires. */
const EXPIRY_MARGIN_MS = 60 * 1000;
const MAX_PENDING = 64;

/** The saved sign-in no longer works, and only the person can sign in again. */
export class McpSignInRequiredError extends McpClientError {
  constructor(message = "Sign in to this MCP server again in Settings → MCP servers.") {
    super(message, 401);
    this.name = "McpSignInRequiredError";
  }
}

export interface ManualOAuthClient {
  clientId: string;
  clientSecret?: string;
}

interface PendingSignIn<T> {
  personId: string;
  endpoint: string;
  provider: SkishesOAuthProvider;
  expiresAt: number;
  payload: T;
}

/**
 * Signs in to MCP servers with the official SDK's OAuth flow. Skishes keeps a sign-in that is
 * waiting for the person's browser in memory only, so a restart cancels it.
 */
export class McpOAuth<T> {
  private readonly pending = new Map<string, PendingSignIn<T>>();
  private readonly refreshing = new Map<string, Promise<McpOAuthCredentials>>();

  constructor(private readonly fetchFn: FetchLike) {}

  /**
   * Discovers the server's authorization server, registers a client when needed, and returns
   * the page where the person signs in. `payload` comes back from `finish`.
   */
  async start(input: {
    personId: string;
    endpoint: string;
    redirectUrl: string;
    previous?: McpOAuthCredentials;
    client?: ManualOAuthClient;
    resourceMetadataUrl?: string;
    scope?: string;
    payload: T;
  }): Promise<string> {
    this.prune();
    if (this.pending.size >= MAX_PENDING) throw new McpClientError("Too many MCP sign-ins are waiting. Try again in a few minutes.", 429);
    const state = Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("base64url");
    const credentials = signInCredentials(input.redirectUrl, input.previous, input.client);
    const provider = new SkishesOAuthProvider(credentials, state, true);
    let result: Awaited<ReturnType<typeof auth>>;
    try {
      result = await authorize(provider, {
        serverUrl: input.endpoint,
        fetchFn: this.fetchFn,
        ...(input.resourceMetadataUrl ? { resourceMetadataUrl: new URL(input.resourceMetadataUrl) } : {}),
        ...(input.scope ? { scope: input.scope } : {}),
      });
    } catch (error) {
      throw oauthError(error, "Skishes could not start signing in to this MCP server.");
    }
    if (result !== "REDIRECT" || !provider.authorizationUrl) {
      throw new McpClientError("The MCP server did not ask for a sign-in.", 502);
    }
    this.pending.set(state, {
      personId: input.personId,
      endpoint: input.endpoint,
      provider,
      expiresAt: Date.now() + SIGN_IN_TTL_MS,
      payload: input.payload,
    });
    return provider.authorizationUrl.href;
  }

  /**
   * Exchanges the authorization code from the callback for tokens. The state works once, and
   * only for `signedIn`, the person who started the sign-in. Any other caller uses it up without
   * exchanging the code, so the code never reaches the token endpoint.
   */
  async finish(input: { state: string | null; code: string | null; iss?: string | null; error?: string | null; errorDescription?: string | null },
    signedIn: string | null): Promise<{ personId: string; endpoint: string; credentials: McpOAuthCredentials; payload: T }> {
    this.prune();
    const pending = input.state ? this.pending.get(input.state) : undefined;
    if (!pending || !input.state) throw new McpClientError("This sign-in link expired or was already used. Start again in Skishes.", 400);
    this.pending.delete(input.state);
    if (signedIn !== pending.personId) {
      throw new McpClientError(signedIn
        ? "This sign-in was started by someone else in Skishes, so it was not saved. Start signing in again from your own Skishes account."
        : "Sign in to Skishes in this browser, then start signing in to the MCP server again.", 403);
    }
    if (input.error) {
      const detail = input.errorDescription?.slice(0, 300) || input.error.slice(0, 100);
      throw new McpClientError(`The MCP server did not complete sign-in: ${detail}`, 400);
    }
    if (!input.code) throw new McpClientError("The sign-in response did not include a code.", 400);
    try {
      const result = await authorize(pending.provider, {
        serverUrl: pending.endpoint,
        authorizationCode: input.code,
        ...(input.iss ? { iss: input.iss } : {}),
        fetchFn: this.fetchFn,
      });
      if (result !== "AUTHORIZED" || !accessTokenOf(pending.provider.credentials)) throw new Error("No tokens.");
    } catch (error) {
      throw oauthError(error, "Skishes could not finish signing in to this MCP server.");
    }
    return { personId: pending.personId, endpoint: pending.endpoint, credentials: pending.provider.credentials, payload: pending.payload };
  }

  /** Forgets every waiting sign-in that `match` selects, such as those of a removed person. */
  cancel(match: (personId: string, payload: T) => boolean): void {
    for (const [state, pending] of this.pending) {
      if (match(pending.personId, pending.payload)) this.pending.delete(state);
    }
  }

  /**
   * Returns credentials whose access token is current, refreshing it when it has expired or
   * when `force` is set after the server rejected it. Refreshes of one connection share one request.
   */
  async current(key: string, endpoint: string, credentials: McpOAuthCredentials, options: { force?: boolean } = {}): Promise<McpOAuthCredentials> {
    if (!accessTokenOf(credentials)) throw new McpSignInRequiredError();
    if (!options.force && !expired(credentials)) return credentials;
    const running = this.refreshing.get(key);
    if (running) return running;
    const refresh = this.refresh(endpoint, credentials).finally(() => this.refreshing.delete(key));
    this.refreshing.set(key, refresh);
    return refresh;
  }

  private async refresh(endpoint: string, credentials: McpOAuthCredentials): Promise<McpOAuthCredentials> {
    if (typeof credentials.tokens?.refresh_token !== "string") throw new McpSignInRequiredError();
    const provider = new SkishesOAuthProvider(structuredClone(credentials), undefined, false);
    try {
      const result = await authorize(provider, { serverUrl: endpoint, fetchFn: this.fetchFn });
      if (result !== "AUTHORIZED" || !accessTokenOf(provider.credentials)) throw new McpSignInRequiredError();
    } catch (error) {
      if (error instanceof McpSignInRequiredError) throw error;
      // A rejected refresh token needs a new sign-in. A network failure may pass, so say so.
      if (error instanceof McpClientError && error.status >= 500) throw error;
      throw new McpSignInRequiredError();
    }
    return provider.credentials;
  }

  private prune(): void {
    const now = Date.now();
    for (const [state, pending] of this.pending) {
      if (pending.expiresAt <= now) this.pending.delete(state);
    }
  }
}

export function accessTokenOf(credentials: McpOAuthCredentials | undefined): string | undefined {
  const token = credentials?.tokens?.access_token;
  return typeof token === "string" && token ? token : undefined;
}

function expired(credentials: McpOAuthCredentials): boolean {
  const lifetime = credentials.tokens?.expires_in;
  if (typeof lifetime !== "number" || !credentials.obtainedAt) return false;
  return credentials.obtainedAt + lifetime * 1000 - EXPIRY_MARGIN_MS <= Date.now();
}

/**
 * Starts a sign-in from what the connection already has. A registered client works only with
 * the callback URL that it was registered with, so a new callback URL registers a new client.
 */
function signInCredentials(redirectUrl: string, previous: McpOAuthCredentials | undefined, client: ManualOAuthClient | undefined): McpOAuthCredentials {
  if (client) {
    return {
      redirectUrl,
      manualClient: true,
      client: { client_id: client.clientId, ...(client.clientSecret ? { client_secret: client.clientSecret } : {}) },
    };
  }
  if (previous?.manualClient) return { redirectUrl, manualClient: true, ...(previous.client ? { client: previous.client } : {}) };
  const keepClient = previous?.client && previous.redirectUrl === redirectUrl;
  return { redirectUrl, ...(keepClient ? { client: previous.client } : {}) };
}

/**
 * Runs the SDK's OAuth flow. The SDK refuses a sign-in server whose metadata names another issuer
 * (RFC 8414 §3.3), which happens before it registers a client or sends a code. Skishes accepts one
 * such mistake, which Strava makes: an issuer with a path, whose metadata names only its own origin.
 */
async function authorize(provider: SkishesOAuthProvider, options: Parameters<typeof auth>[1]): ReturnType<typeof auth> {
  try {
    return await auth(provider, options);
  } catch (error) {
    if (!namesOwnOrigin(error)) throw error;
    // The second run fetches the metadata again, with the SDK's check off, so it must say the same.
    provider.acceptedIssuer = (error as IssuerMismatchError).received;
    return auth(provider, { ...options, skipIssuerMetadataValidation: true });
  }
}

/** Whether metadata that came from an HTTPS issuer with a path names that issuer's bare origin. */
function namesOwnOrigin(error: unknown): boolean {
  if (!(error instanceof IssuerMismatchError) || error.kind !== "metadata" || !error.expected || !error.received) return false;
  const expected = URL.parse(error.expected);
  return expected?.protocol === "https:" && error.received.replace(/\/$/u, "") === expected.origin;
}

function oauthError(error: unknown, fallback: string): McpClientError {
  if (error instanceof McpClientError) return error;
  const detail = error instanceof Error && error.message ? ` ${error.message.slice(0, 300)}` : "";
  return new McpClientError(`${fallback}${detail}`, 502);
}

/** Keeps one connection's OAuth state in a plain object that the secret store saves. */
class SkishesOAuthProvider implements OAuthClientProvider {
  /** Keep the SDK's notes out of the host's output. Skishes reports failures itself. */
  readonly sdkLogger = {};
  authorizationUrl?: URL;
  /** The one issuer that the sign-in server's metadata may name, when the SDK does not check it. */
  acceptedIssuer?: string;
  private verifier?: string;

  constructor(
    readonly credentials: McpOAuthCredentials,
    private readonly stateValue: string | undefined,
    private readonly interactive: boolean,
  ) {}

  get redirectUrl(): string {
    return this.credentials.redirectUrl;
  }

  get clientMetadata(): OAuthClientMetadata {
    const secret = typeof this.credentials.client?.client_secret === "string";
    return {
      client_name: "Skishes",
      redirect_uris: [this.credentials.redirectUrl],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: secret ? "client_secret_post" : "none",
    };
  }

  state(): string {
    if (!this.stateValue) throw new McpSignInRequiredError();
    return this.stateValue;
  }

  clientInformation(): StoredOAuthClientInformation | undefined {
    return this.credentials.client as StoredOAuthClientInformation | undefined;
  }

  saveClientInformation(client: StoredOAuthClientInformation): void {
    this.credentials.client = { ...client };
  }

  tokens(): StoredOAuthTokens | undefined {
    return this.credentials.tokens as StoredOAuthTokens | undefined;
  }

  saveTokens(tokens: StoredOAuthTokens): void {
    this.credentials.tokens = { ...tokens };
    this.credentials.obtainedAt = Date.now();
  }

  redirectToAuthorization(url: URL): void {
    // A refresh runs while nobody is at the browser, so it cannot open a sign-in page.
    if (!this.interactive) throw new McpSignInRequiredError();
    if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopback(url.hostname))) {
      throw new McpClientError("The MCP server's sign-in page must use HTTPS.", 502);
    }
    this.authorizationUrl = url;
  }

  saveCodeVerifier(verifier: string): void {
    this.verifier = verifier;
  }

  codeVerifier(): string {
    if (!this.verifier) throw new McpClientError("This sign-in is missing its PKCE verifier. Start again.", 400);
    return this.verifier;
  }

  /** The SDK calls this before it registers a client, opens the sign-in page, or sends a code. */
  saveDiscoveryState(state: OAuthDiscoveryState): void {
    if (this.acceptedIssuer !== undefined && state.authorizationServerMetadata?.issuer !== this.acceptedIssuer) {
      throw new McpClientError("Issuer mismatch: the MCP server's sign-in server changed its name during the sign-in.", 502);
    }
    this.credentials.discovery = { ...state };
  }

  discoveryState(): OAuthDiscoveryState | undefined {
    return this.credentials.discovery as OAuthDiscoveryState | undefined;
  }

  invalidateCredentials(scope: "all" | "client" | "tokens" | "verifier" | "discovery"): void {
    if ((scope === "all" || scope === "client") && !this.credentials.manualClient) delete this.credentials.client;
    if (scope === "all" || scope === "tokens") {
      delete this.credentials.tokens;
      delete this.credentials.obtainedAt;
    }
    if (scope === "all" || scope === "verifier") delete this.verifier;
    if (scope === "all" || scope === "discovery") delete this.credentials.discovery;
  }
}

function isLoopback(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "");
  return host === "localhost" || host === "::1" || /^127\./.test(host);
}

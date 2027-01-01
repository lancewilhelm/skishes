import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import type { FetchLike } from "@modelcontextprotocol/client";
import type {
  ConnectMcpInput,
  McpAuthKind,
  McpConnectionSummary,
  McpConnectResult,
  McpGrant,
  McpSettings,
  McpToolSummary,
} from "@skishes/protocol";
import type { EventBus } from "../bus.ts";
import type { McpOAuthCredentials, SecretStore } from "../secrets.ts";
import { DEFAULT_PERSON_ID, mcpOutcomeKey, type Store } from "../store.ts";
import {
  checkBytesForSecrets,
  MAX_CATALOG_TOOLS,
  McpAuthRequiredError,
  McpClientError,
  McpOutcomeUnknownError,
  validateMcpEndpoint,
  validateMcpHeaders,
  type McpCallOptions,
  type McpConnectionTarget,
  type McpToolDefinition,
  type McpTransport,
} from "./client.ts";
import type { CommandAccess } from "../command-proxy.ts";
import type { RunScopes } from "../run-scope.ts";
import type { ScriptRunner } from "../script-runner.ts";
import { accessTokenOf, McpOAuth, McpSignInRequiredError, type ManualOAuthClient } from "./oauth.ts";
import { hideSecrets, hideSecretsIn, writeServerFiles, type ServerFile } from "./server-files.ts";
import { describeStdioServer, prepareStdioServer, validateReadableFolders, validateStdioServer, type StdioServerConfig } from "./stdio.ts";
import type { RunContext } from "./tokens.ts";

/** As in `skishes-tools.ts`: how many unanswered calls Skishes remembers, and the longest arguments that it keeps as they are. */
const MAX_UNKNOWN_OUTCOMES = 200;
const MAX_SAVED_ARGS = 4000;

interface InvokeOptions extends McpCallOptions {
  /** Throws when the caller may no longer make this call. It runs again right before each send. */
  checkAccess?: () => unknown;
  /** How many calls of the tool may wait before this one. Without it, there is no limit. */
  maxWaiting?: number;
  /** The earlier unknown-outcome args that were disclosed on the approval card (or null if none). */
  knownUnknownOutcome?: string | null;
}

type ChatScope = Pick<RunContext, "personId" | "agentId"> & Partial<Pick<RunContext, "threadId" | "trigger">>;
type Tool = McpToolDefinition & McpToolSummary & { fingerprint: string };

interface ConnectionRow {
  id: string;
  name: string;
  endpoint: string;
  authenticated: number;
  auth: McpAuthKind;
  sign_in_required: number;
  transport: "http" | "sse" | "stdio";
  config: string;
  tools: string;
  revision: number;
}

/** Connection settings that are not secret. */
interface ConnectionConfig {
  headerNames?: string[];
  /** A command server's command and arguments. Its variables' values are secret. */
  command?: string;
  args?: string[];
  /** Real paths of the folders that a command server may read. */
  readableFolders?: string[];
  envNames?: string[];
}

/** The last part of each command server's error output, kept in memory for Settings. */
const MAX_ERROR_OUTPUT = 4000;
/** The least time between two refreshes that a server starts itself. */
const NOTICE_INTERVAL_MS = 5 * 60_000;

type SignIn =
  | { kind: "new"; id: string; name: string; headers: Record<string, string>; transport: "http" | "sse" }
  | { kind: "again"; id: string; revision: number };

/** Why a sandboxed command often fails to start, for the person who added it. */
const SANDBOX_HINT = "The sandbox lets a command server read only system folders, such as /usr and /opt/homebrew, and its own folder. "
  + "Install the command there, run a package with npx or uvx, or have the host owner add the server in Settings → MCP servers with the readable folders that it needs. To run a server that needs more of this computer, serve it over HTTP and add it as a local server.";

export const MCP_OAUTH_CALLBACK_PATH = "/api/integrations/mcp/oauth/callback";

interface GrantRow {
  connection_id: string;
  tool_name: string;
  fingerprint: string;
  always_allow: number;
}

export const MCP_TOOL_PREFIX = "mcp_remote_";

export class McpConnections {
  private readonly oauth: McpOAuth<SignIn>;
  /** The last call of each person's MCP tool, and how many calls wait or run. */
  private readonly calls = new Map<string, { last: Promise<unknown>; count: number }>();

  constructor(
    private readonly store: Store,
    private readonly secrets: SecretStore,
    private readonly transport: McpTransport,
    private readonly bus: EventBus,
    private readonly options: {
      oauthFetch: FetchLike;
      getServerOrigin: () => string;
      /** What command servers run in: the sandbox, each person's network grants, their folders, and run scopes. */
      stdio: {
        runner: () => ScriptRunner;
        access: (personId: string) => CommandAccess | undefined;
        folder: (personId: string, connectionId: string) => string;
        /** Skishes' data folder, which no readable folder may overlap. */
        skishesHome: string;
        scopes: RunScopes;
      };
      /**
       * Whether this host is a restored copy that the owner has not activated. The host that it
       * was copied from may still use the same connections, so the copy sends nothing to MCP
       * servers: no calls, refreshes, or token refreshes, which could use up a refresh token
       * that the other host still needs.
       */
      held?: () => boolean;
    },
  ) {
    this.oauth = new McpOAuth(options.oauthFetch);
    transport.onToolsChanged = (key) => this.toolsChanged(key);
  }

  private readonly changing = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly errorOutput = new Map<string, string>();

  /** When a server's own notice may start the next refresh of a connection. */
  private readonly nextNotice = new Map<string, number>();

  /**
   * A server said that its tools changed. Refresh once things settle, which revokes changed grants. A
   * server can send such notices without end, so later ones wait until five minutes have passed.
   */
  private toolsChanged(key: string): void {
    clearTimeout(this.changing.get(key));
    const wait = Math.max(1_000, (this.nextNotice.get(key) ?? 0) - Date.now());
    const timer = setTimeout(() => {
      this.changing.delete(key);
      const [personId, id] = key.split(":") as [string, string];
      if (!this.findConnection(personId, id)) return void this.nextNotice.delete(key);
      this.nextNotice.set(key, Date.now() + NOTICE_INTERVAL_MS);
      void this.refresh(personId, id).catch(() => {});
    }, wait);
    timer.unref?.();
    this.changing.set(key, timer);
  }

  hostEnabled(): boolean {
    return this.hostSetting("mcp_client");
  }

  personEnabled(personId: string): boolean {
    return this.store.db.query<{ mcp_enabled: number }, [string]>("SELECT mcp_enabled FROM people WHERE id = ?")
      .get(personId)?.mcp_enabled === 1;
  }

  setHostEnabled(enabled: boolean): void {
    this.setHostSetting("mcp_client", enabled);
    if (!enabled) void this.transport.closeAll?.();
  }

  /** Whether servers on this computer, a private network, or Tailscale may be connected and used. */
  localAllowed(): boolean {
    return this.hostSetting("mcp_local");
  }

  setLocalAllowed(allowed: boolean): void {
    this.setHostSetting("mcp_local", allowed);
    if (!allowed) void this.transport.closeAll?.();
  }

  /** Whether people may add servers that run as a command on the host. */
  commandsAllowed(): boolean {
    return this.hostSetting("mcp_commands");
  }

  setCommandsAllowed(allowed: boolean): void {
    this.setHostSetting("mcp_commands", allowed);
    if (!allowed) void this.transport.closeAll?.();
  }

  private hostSetting(key: string): boolean {
    return this.store.hostSetting(key) === "true";
  }

  private setHostSetting(key: string, value: boolean): void {
    this.store.saveHostSetting(key, value);
    this.bus.publish({ type: "mcp.changed" });
  }

  setPersonEnabled(personId: string, enabled: boolean): void {
    const { changes } = this.store.db.run("UPDATE people SET mcp_enabled = ? WHERE id = ?", [enabled ? 1 : 0, personId]);
    if (!changes) throw new McpClientError("That person does not exist.", 404);
    this.bus.publish({ type: "mcp.changed" }, personId);
    this.bus.publish({ type: "people.changed" }, DEFAULT_PERSON_ID);
  }

  settings(personId: string): McpSettings {
    return {
      ...(this.held() ? { held: true } : {}),
      hostEnabled: this.hostEnabled(),
      localAllowed: this.localAllowed(),
      commandsAllowed: this.commandsAllowed(),
      personEnabled: this.personEnabled(personId),
      connections: this.connections(personId).map((row) => {
        const output = this.errorOutput.get(sessionKey(personId, row.id));
        return { ...summary(row), ...(output ? { errorOutput: output } : {}) };
      }),
    };
  }

  /** Whether this host is a restored copy that waits for the owner to activate it. */
  held(): boolean {
    return this.options.held?.() === true;
  }

  /**
   * Whether the agent may call its granted tools in this turn: one that the person started in the app
   * or through their own Discord or Slack bot, or a scheduled run. A scheduled script has no thread,
   * so it gets no MCP tools. A shared channel's thread gets none either, also when the person
   * continues it in the app, because its answers and its session are open to the channel.
   */
  available(scope: ChatScope): boolean {
    if ((scope.trigger !== "chat" && scope.trigger !== "schedule") || !scope.threadId || this.held() || !this.hostEnabled() || !this.personEnabled(scope.personId)) return false;
    const thread = this.store.getThread(scope.threadId);
    if (!thread || thread.personId !== scope.personId || this.store.isSharedChannelThread(thread.id)) return false;
    // In a conversation that several agents share, any of them can answer the person.
    if (thread.memberIds) return thread.memberIds.includes(scope.agentId);
    if (thread.agentId !== scope.agentId) return false;
    // Each scheduled run has a thread of its own.
    if (thread.source === "schedule") return scope.trigger === "schedule";
    return thread.source === "feed" || thread.source === "chat" || thread.source === "discord" || thread.source === "slack";
  }

  /** Whether the agent may propose servers and grants here. Only a chat in the app can, because the person has to be there. */
  setupAvailable(scope: ChatScope): boolean {
    if (scope.trigger !== "chat" || !this.available(scope)) return false;
    const source = this.store.getThread(scope.threadId!)?.source;
    return source !== "discord" && source !== "slack";
  }

  requireAvailable(scope: ChatScope): void {
    if (!this.available(scope)) throw new McpClientError("MCP is unavailable in this conversation.", 403);
  }

  requireSetup(scope: ChatScope): void {
    if (!this.setupAvailable(scope)) throw new McpClientError("MCP servers and their tools can be set up only in a chat in the app.", 403);
  }

  /**
   * Tests a server and saves the connection. A server that asks for OAuth instead returns a
   * sign-in link, and Skishes saves the connection when the person finishes signing in.
   */
  async connect(personId: string, input: {
    name: unknown;
    endpoint: unknown;
    token?: string;
    headers?: Array<{ name: unknown; value: unknown }>;
    oauthClient?: ManualOAuthClient;
    /**
     * A server that runs as a command, instead of `endpoint`. `files`, from a server that an agent
     * wrote and the person approved, go into the server's folder before it starts. Only the host
     * owner may give `readableFolders`, in Settings, so callers must not pass an agent's.
     */
    command?: { command: unknown; args?: unknown; env?: unknown; readableFolders?: unknown; files?: readonly ServerFile[] };
  }, options: { signal?: AbortSignal; checkSetupAccess?: () => void; origin?: string | null } = {}): Promise<McpConnectResult> {
    const beforeSend = () => {
      options.signal?.throwIfAborted();
      this.requireEnabled(personId);
      options.checkSetupAccess?.();
    };
    beforeSend();
    if (input.command) return this.connectCommand(personId, input.name, input.command, { ...options, beforeSend });
    const allowLocal = this.localAllowed();
    const { name, endpoint } = readMcpConnection(input, allowLocal);
    const token = input.token?.trim() || null;
    if (token && (token.length > 8192 || !/^[a-zA-Z0-9._~+/-]+=*$/u.test(token))) {
      throw new McpClientError("Enter a valid bearer token.", 400);
    }
    const headers = validateMcpHeaders(input.headers ?? [], !!token);
    const hasHeaders = Object.keys(headers).length > 0;
    const id = crypto.randomUUID();
    let disclosed: McpToolDefinition[];
    let kind: "http" | "sse" = "http";
    try {
      disclosed = await this.transport.list({ endpoint, token, headers, allowLocal, signal: options.signal, beforeSend,
        detected: (detected) => { kind = detected; } });
    } catch (error) {
      if (token || !(error instanceof McpAuthRequiredError)) throw error;
      beforeSend();
      const signInUrl = await this.startSignIn(personId, endpoint, options.origin, { kind: "new", id, name, headers, transport: kind }, {
        ...(input.oauthClient ? { client: input.oauthClient } : {}),
        ...(error.resourceMetadataUrl ? { resourceMetadataUrl: error.resourceMetadataUrl } : {}),
        ...(error.scope ? { scope: error.scope } : {}),
      }, error);
      return { status: "sign-in", connectionId: id, signInUrl };
    }
    beforeSend();
    this.save(personId, { id, name, endpoint, auth: token ? "bearer" : "none", headers, transport: kind, tools: catalog(id, disclosed) },
      token || hasHeaders ? { ...(token ? { token } : {}), ...(hasHeaders ? { headers } : {}) } : null);
    return { status: "connected", connection: summary(this.connection(personId, id)) };
  }

  private async connectCommand(personId: string, rawName: unknown, raw: { command: unknown; args?: unknown; env?: unknown; readableFolders?: unknown; files?: readonly ServerFile[] },
    options: { signal?: AbortSignal; beforeSend: () => void }): Promise<McpConnectResult> {
    if (!this.commandsAllowed()) throw new McpClientError("Command MCP servers are off for this host. The host owner can allow them in Settings → Access.", 403);
    const { name } = readMcpConnection({ name: rawName, endpoint: "https://command.invalid/" });
    const readableFolders = validateReadableFolders(raw.readableFolders, this.options.stdio.skishesHome);
    const config: StdioServerConfig = { ...validateStdioServer(raw), ...(readableFolders.length ? { readableFolders } : {}) };
    const id = crypto.randomUUID();
    const beforeSend = () => {
      options.beforeSend();
      if (!this.commandsAllowed()) throw new McpClientError("Command MCP servers are off for this host.", 403);
    };
    const values = Object.values(config.env);
    let disclosed: McpToolDefinition[];
    try {
      if (raw.files?.length) writeServerFiles(this.options.stdio.folder(personId, id), raw.files);
      disclosed = hideSecretsIn(await this.transport.list({ endpoint: describeStdioServer(config), stdio: this.stdioServer(personId, id, config), signal: options.signal, beforeSend }), values);
    } catch (error) {
      rmSync(this.options.stdio.folder(personId, id), { recursive: true, force: true });
      const output = this.errorOutput.get(sessionKey(personId, id));
      this.errorOutput.delete(sessionKey(personId, id));
      if (error instanceof Error) error.message = hideSecrets(error.message, values);
      if (output && error instanceof McpClientError) {
        const sentence = /[.!?]$/u.test(error.message) ? error.message : `${error.message}.`;
        throw new McpClientError(`${sentence} Its error output ends with: ${output.slice(-600).trimEnd()} ${SANDBOX_HINT}`, error.status);
      }
      throw error;
    }
    beforeSend();
    const env = Object.keys(config.env).length ? { env: config.env } : null;
    this.save(personId, { id, name, endpoint: describeStdioServer(config), auth: "none", headers: {}, transport: "stdio", tools: catalog(id, disclosed),
      config: { command: config.command, args: config.args, ...(readableFolders.length ? { readableFolders } : {}), ...(env ? { envNames: Object.keys(config.env) } : {}) } }, env);
    return { status: "connected", connection: summary(this.connection(personId, id)) };
  }

  /** Describes how to start a command server, which the client does only when it opens a session. */
  private stdioServer(personId: string, id: string, config: StdioServerConfig) {
    const access = this.options.stdio.access(personId);
    const key = sessionKey(personId, id);
    return {
      fingerprint: digest(JSON.stringify([config, access ?? null])),
      prepare: () => prepareStdioServer({
        runner: this.options.stdio.runner(),
        access,
        scopes: this.options.stdio.scopes,
        folder: this.options.stdio.folder(personId, id),
        skishesHome: this.options.stdio.skishesHome,
        config,
        // The output can reach the agent in an error, so the server's secret values are hidden.
        onStderr: (text: string) => this.errorOutput.set(key, hideSecrets((this.errorOutput.get(key) ?? "") + text, Object.values(config.env)).slice(-MAX_ERROR_OUTPUT)),
      }),
    };
  }

  /** Opens a new sign-in for a connection whose OAuth sign-in stopped working. Grants stay. */
  async signInAgain(personId: string, id: string, origin?: string | null): Promise<string> {
    this.requireEnabled(personId);
    const connection = this.connection(personId, id);
    if (connection.auth !== "oauth") throw new McpClientError("This MCP connection does not use sign-in.", 400);
    return this.startSignIn(personId, connection.endpoint, origin, { kind: "again", id, revision: connection.revision }, {
      previous: this.secrets.getMcpCredentials(personId, id)?.oauth,
    });
  }

  /**
   * Handles the browser's return from the server's sign-in page. `signedIn` is the person whom
   * the browser is signed in to Skishes as. Only the person who started the sign-in can finish it,
   * so a sign-in link that someone else opens saves nothing, and the link stops working.
   */
  async finishSignIn(signedIn: string | null, params: { state: string | null; code: string | null; iss?: string | null; error?: string | null; errorDescription?: string | null }):
    Promise<McpConnectionSummary> {
    const { personId, endpoint, credentials, payload } = await this.oauth.finish(params, signedIn);
    this.requireEnabled(personId);
    const token = accessTokenOf(credentials)!;
    if (payload.kind === "new") {
      const { headers, transport } = payload;
      const disclosed = await this.transport.list({ endpoint, token, headers, transport, allowLocal: this.localAllowed(),
        beforeSend: () => this.requireEnabled(personId) });
      this.requireEnabled(personId);
      this.save(personId, { id: payload.id, name: payload.name, endpoint, auth: "oauth", headers, transport, tools: catalog(payload.id, disclosed) },
        { oauth: credentials, ...(Object.keys(headers).length ? { headers } : {}) });
      return summary(this.connection(personId, payload.id));
    }
    const connection = this.connection(personId, payload.id);
    if (connection.revision !== payload.revision) throw new McpClientError("The MCP connection changed. Start signing in again.", 409);
    this.secrets.updateMcpCredentials(personId, payload.id, (current) => ({ ...current, oauth: credentials }));
    this.store.db.run("UPDATE mcp_connections SET sign_in_required = 0 WHERE person_id = ? AND id = ?", [personId, payload.id]);
    this.changed(personId);
    return this.refresh(personId, payload.id);
  }

  async refresh(personId: string, id: string, signal?: AbortSignal): Promise<McpConnectionSummary> {
    this.requireEnabled(personId);
    const connection = this.connection(personId, id);
    const beforeSend = () => this.requireCurrent(personId, connection);
    const disclosed = await this.withServer(personId, connection, { signal, beforeSend }, (target) => this.transport.list(target));
    signal?.throwIfAborted();
    const tools = catalog(id, disclosed);
    this.store.db.transaction(() => {
      this.requireCurrent(personId, connection);
      this.store.db.run("UPDATE mcp_connections SET tools = ?, revision = revision + 1 WHERE person_id = ? AND id = ?", [JSON.stringify(tools), personId, id]);
      const current = new Map(tools.map((tool) => [tool.name, tool.fingerprint]));
      const grants = this.store.db.query<Pick<GrantRow, "tool_name" | "fingerprint">, [string, string]>(
        "SELECT DISTINCT tool_name, fingerprint FROM mcp_grants WHERE person_id = ? AND connection_id = ?",
      ).all(personId, id);
      for (const grant of grants) {
        if (current.get(grant.tool_name) === grant.fingerprint) continue;
        this.store.db.run("DELETE FROM mcp_grants WHERE person_id = ? AND connection_id = ? AND tool_name = ? AND fingerprint = ?",
          [personId, id, grant.tool_name, grant.fingerprint]);
      }
    })();
    this.changed(personId);
    return summary(this.connection(personId, id));
  }

  disconnect(personId: string, id: string): void {
    this.connection(personId, id);
    this.oauth.cancel((owner, payload) => owner === personId && payload.id === id);
    void this.transport.close?.(sessionKey(personId, id));
    this.errorOutput.delete(sessionKey(personId, id));
    rmSync(this.options.stdio.folder(personId, id), { recursive: true, force: true });
    this.secrets.setMcpCredentials(personId, id, null);
    this.store.db.run("DELETE FROM mcp_connections WHERE person_id = ? AND id = ?", [personId, id]);
    this.changed(personId);
  }

  /** The names of the MCP servers that an agent has tools from. */
  grantedServers(personId: string, agentId: string): string[] {
    const ids = new Set(this.grantRows(personId, agentId).map((row) => row.connection_id));
    return this.connections(personId).filter(({ id }) => ids.has(id)).map(({ name }) => name);
  }

  removeAgent(personId: string, agentId: string): void {
    this.store.db.run("DELETE FROM mcp_grants WHERE person_id = ? AND agent_id = ?", [personId, agentId]);
  }

  grants(personId: string, agentId: string): McpGrant[] {
    const grants = Map.groupBy(this.grantRows(personId, agentId), (row) => row.connection_id);
    return [...grants].map(([connectionId, rows]) => ({
      connectionId,
      tools: rows.map((row) => row.tool_name),
      alwaysAllowed: rows.filter((row) => row.always_allow).map((row) => row.tool_name),
    }));
  }

  /**
   * Replaces an agent's grants on one connection. Without `alwaysAllowed`, a tool that stays
   * granted with the same definition keeps whether it asks first.
   */
  setGrants(personId: string, agentId: string, id: string, names: string[], alwaysAllowed?: string[]): McpGrant[] {
    this.requireEnabled(personId);
    const connection = this.connection(personId, id);
    const tools = selectTools(connection, names);
    if (alwaysAllowed?.some((name) => !names.includes(name))) {
      throw new McpClientError("Grant a tool before you allow it without asking.", 400);
    }
    this.store.db.transaction(() => {
      const kept = new Set(this.grantRows(personId, agentId)
        .filter((row) => row.connection_id === id && row.always_allow && tools.some((tool) => tool.name === row.tool_name && tool.fingerprint === row.fingerprint))
        .map((row) => row.tool_name));
      this.store.db.run("DELETE FROM mcp_grants WHERE person_id = ? AND agent_id = ? AND connection_id = ?", [personId, agentId, id]);
      this.saveGrants(personId, agentId, id, tools, new Set(alwaysAllowed ?? kept));
    })();
    this.changed(personId);
    return this.grants(personId, agentId);
  }

  proposeGrants(run: RunContext, id: string, names: string[]) {
    this.requireSetup(run);
    const connection = this.connection(run.personId, id);
    const tools = selectTools(connection, names);
    return { connection, tools };
  }

  /** Saves the grants that the person approved. With `alwaysAllow`, these tools no longer ask first. */
  approveGrants(run: RunContext, proposal: ReturnType<McpConnections["proposeGrants"]>, alwaysAllow = false): McpGrant[] {
    this.requireSetup(run);
    this.requireCurrent(run.personId, proposal.connection);
    const always = alwaysAllow ? new Set(proposal.tools.map((tool) => tool.name)) : undefined;
    this.store.db.transaction(() => this.saveGrants(run.personId, run.agentId, proposal.connection.id, proposal.tools, always))();
    this.changed(run.personId);
    return this.grants(run.personId, run.agentId);
  }

  /**
   * Lets the agent call these granted tools without asking first. Each must still have the
   * definition that the person saw on the card, so a tool that changed since keeps asking.
   */
  alwaysAllow(run: RunContext, connectionId: string, tools: ReadonlyArray<Pick<Tool, "name" | "fingerprint">>): void {
    this.requireAvailable(run);
    const update = this.store.db.query(`UPDATE mcp_grants SET always_allow = 1
      WHERE person_id = ? AND agent_id = ? AND connection_id = ? AND tool_name = ? AND fingerprint = ?`);
    this.store.db.transaction(() => {
      for (const tool of tools) update.run(run.personId, run.agentId, connectionId, tool.name, tool.fingerprint);
    })();
    this.changed(run.personId);
  }

  /** The tools that this agent may call here, each with the connection that it comes from. */
  list(scope: ChatScope): Array<Tool & { connection: { id: string; name: string } }> {
    if (!this.available(scope)) return [];
    return this.allowedTools(scope.personId, scope.agentId)
      .map(({ connection, tool }) => ({ ...tool, connection: { id: connection.id, name: connection.name } }));
  }

  /** This agent's granted tools on one connection, and whether each still asks first. */
  grantedTools(run: RunContext, connectionId: string): Array<{ tool: Tool; alwaysAllowed: boolean }> {
    return this.allowedTools(run.personId, run.agentId)
      .filter(({ connection }) => connection.id === connectionId)
      .map(({ tool, alwaysAllowed }) => ({ tool, alwaysAllowed }));
  }

  prepareCall(run: RunContext, alias: string) {
    this.requireAvailable(run);
    const allowed = this.allowedTools(run.personId, run.agentId).find(({ tool }) => tool.alias === alias);
    if (!allowed) throw new McpClientError("That MCP tool is unavailable to this agent.", 403);
    return allowed;
  }

  /**
   * Calls a tool for an agent's turn or an app's page. Calls of one tool run one after another, so
   * that each one knows whether the one before it got an answer.
   */
  async invoke(run: RunContext, prepared: ReturnType<McpConnections["prepareCall"]>, args: Record<string, unknown>, options: InvokeOptions = {}) {
    const { checkAccess, maxWaiting, knownUnknownOutcome, ...callOptions } = options;
    const beforeSend = () => {
      const current = this.prepareCall(run, prepared.tool.alias);
      if (current.tool.fingerprint !== prepared.tool.fingerprint || current.connection.revision !== prepared.connection.revision) {
        throw new McpClientError("The MCP connection changed. Ask for a new approval.", 409);
      }
      checkAccess?.();
    };
    beforeSend();
    const { connection, tool } = prepared;
    const outcomeKey = mcpOutcomeKey(run.personId, run.threadId, tool.alias, run.trigger === "schedule" ? run.taskId : null);
    const known = knownUnknownOutcome !== undefined ? (knownUnknownOutcome ?? undefined) : this.store.mcpUnknownOutcome(outcomeKey)?.args;
    return this.inTurn(`${run.personId}:${connection.id}:${tool.name}`, { signal: run.signal, maxWaiting }, async () => {
      beforeSend();
      // The person did not know about this when they allowed the call.
      const unknown = this.store.mcpUnknownOutcome(outcomeKey);
      if (unknown && unknown.args !== known) {
        throw new McpClientError(`An earlier call of ${tool.name} may have run without an answer while this one waited, so Skishes did not send this one.`, 409);
      }
      try {
        return await this.withServer(run.personId, connection, { signal: run.signal, beforeSend },
          (target) => this.transport.call(target, tool.name, args, tool.inputSchema, callOptions));
      } catch (error) {
        // Saved before the next call's turn, so that it sees this.
        if (error instanceof McpOutcomeUnknownError) {
          const sent = JSON.stringify(args);
          this.store.rememberMcpUnknownOutcome(
            outcomeKey,
            sent.length > MAX_SAVED_ARGS ? `sha256:${new Bun.CryptoHasher("sha256").update(sent).digest("hex")}` : sent,
            MAX_UNKNOWN_OUTCOMES,
          );
        }
        throw error;
      }
    });
  }

  /** Runs `call` after the earlier calls with the same key. A call that is cancelled while it waits never runs. */
  private async inTurn<T>(key: string, { signal, maxWaiting = Infinity }: { signal?: AbortSignal; maxWaiting?: number }, call: () => Promise<T>): Promise<T> {
    signal?.throwIfAborted();
    const queue = this.calls.get(key) ?? { last: Promise.resolve(), count: 0 };
    if (queue.count > maxWaiting) throw new McpClientError("Too many calls of this tool are waiting. Try again later.", 429);
    queue.count++;
    this.calls.set(key, queue);
    const waiting = Promise.withResolvers<never>();
    const cancel = () => waiting.reject(signal!.reason);
    signal?.addEventListener("abort", cancel, { once: true });
    const result = queue.last.then(() => {
      signal?.removeEventListener("abort", cancel);
      signal?.throwIfAborted();
      return call();
    });
    queue.last = result.then(() => {}, () => {}).then(() => {
      if (--queue.count === 0) this.calls.delete(key);
    });
    return Promise.race([result, waiting.promise]);
  }

  /** The connections whose resources and prompts this agent may read here: those with a tool that the person granted it. */
  readable(scope: ChatScope): Array<{ id: string; name: string }> {
    return [...new Map(this.list(scope).map(({ connection }) => [connection.id, connection])).values()];
  }

  listResources(run: RunContext, connectionId: string) {
    return this.read(run, connectionId, (target) => this.transport.listResources(target));
  }

  readResource(run: RunContext, connectionId: string, uri: string, checkAccess?: () => void) {
    return this.read(run, connectionId, (target) => this.transport.readResource(target, uri), checkAccess);
  }

  listPrompts(run: RunContext, connectionId: string) {
    return this.read(run, connectionId, (target) => this.transport.listPrompts(target));
  }

  getPrompt(run: RunContext, connectionId: string, name: string, args: Record<string, string>, checkAccess?: () => void) {
    return this.read(run, connectionId, (target) => this.transport.getPrompt(target, name, args), checkAccess);
  }

  /** Runs a request that only reads from a connection, and checks the agent's access again before each send. */
  private async read<T>(
    run: RunContext,
    connectionId: string,
    send: (target: McpConnectionTarget) => Promise<T>,
    checkAccess?: () => void,
  ): Promise<{ connection: { id: string; name: string }; result: T }> {
    const allowed = () => {
      this.requireAvailable(run);
      const found = this.allowedTools(run.personId, run.agentId).find(({ connection }) => connection.id === connectionId);
      // The same answer for a connection that does not exist, so that an agent cannot probe for others.
      if (!found) throw new McpClientError("That MCP connection is unavailable to this agent.", 403);
      checkAccess?.();
      return found.connection;
    };
    const connection = allowed();
    const result = await this.withServer(run.personId, connection, { signal: run.signal, beforeSend: () => void allowed() }, send);
    return { connection: { id: connection.id, name: connection.name }, result };
  }

  private requireEnabled(personId: string): void {
    if (this.held()) throw new McpClientError("MCP servers stay off on this restored copy until the host owner activates it.", 403);
    if (!this.hostEnabled() || !this.personEnabled(personId)) throw new McpClientError("MCP access is off for this person or host.", 403);
  }

  private requireCurrent(personId: string, previous: ConnectionRow): void {
    this.requireEnabled(personId);
    if (this.connection(personId, previous.id).revision !== previous.revision) {
      throw new McpClientError("The MCP connection changed. Try again.", 409);
    }
  }

  private connections(personId: string): ConnectionRow[] {
    return this.store.db.query<ConnectionRow, [string]>("SELECT * FROM mcp_connections WHERE person_id = ? ORDER BY name, id").all(personId);
  }

  private connection(personId: string, id: string): ConnectionRow {
    const row = this.findConnection(personId, id);
    if (!row) throw new McpClientError("That MCP connection does not exist.", 404);
    return row;
  }

  /**
   * Runs one request with the connection's credentials. An OAuth connection refreshes an expired
   * access token first, and refreshes and retries once when the server rejects the token.
   */
  private async withServer<T>(personId: string, connection: ConnectionRow, options: Pick<McpConnectionTarget, "signal" | "beforeSend">,
    send: (target: McpConnectionTarget) => Promise<T>): Promise<T> {
    const credentials = this.secrets.getMcpCredentials(personId, connection.id);
    const config = configOf(connection);
    if (connection.transport === "stdio") {
      if (!this.commandsAllowed()) throw new McpClientError("Command MCP servers are off for this host.", 403);
      const env = credentials?.env ?? {};
      if ((config.envNames ?? []).some((name) => !env[name]) || !config.command) {
        throw new McpClientError("A setting for this command server is missing. Add the server again.", 409);
      }
      const stdio = this.stdioServer(personId, connection.id, { command: config.command, args: config.args ?? [], env,
        ...(config.readableFolders ? { readableFolders: config.readableFolders } : {}) });
      // A server can print or return its own variables. Hide their values from the agent.
      const values = Object.values(env);
      try {
        const result = await send({ endpoint: connection.endpoint, sessionKey: sessionKey(personId, connection.id), stdio, ...options });
        if (result && typeof result === "object" && "attachments" in result && Array.isArray(result.attachments)) {
          for (const attachment of result.attachments) {
            if (attachment && typeof attachment === "object" && "bytes" in attachment && attachment.bytes instanceof Uint8Array) {
              checkBytesForSecrets(attachment.bytes, values);
            }
          }
        }
        return hideSecretsIn(result, values);
      } catch (error) {
        if (error instanceof Error) error.message = hideSecrets(error.message, values);
        throw error;
      }
    }
    const headerNames = config.headerNames ?? [];
    const headers = credentials?.headers ?? {};
    if (headerNames.some((name) => !headers[name])) {
      throw new McpClientError("A header value for this MCP connection is missing. Connect the server again.", 409);
    }
    const allowLocal = this.localAllowed();
    const target: McpConnectionTarget = {
      endpoint: connection.endpoint,
      headers,
      allowLocal,
      sessionKey: sessionKey(personId, connection.id),
      transport: connection.transport,
      ...options,
    };
    if (!allowLocal) validateMcpEndpoint(connection.endpoint);
    if (connection.auth !== "oauth") return send({ ...target, token: this.token(personId, connection) });
    const first = await this.oauthCredentials(personId, connection, false);
    try {
      return await send({ ...target, token: accessTokenOf(first) });
    } catch (error) {
      if (!(error instanceof McpAuthRequiredError)) throw error;
      const second = await this.oauthCredentials(personId, connection, true);
      return send({ ...target, token: accessTokenOf(second) });
    }
  }

  private async oauthCredentials(personId: string, connection: ConnectionRow, force: boolean): Promise<McpOAuthCredentials> {
    const read = () => this.secrets.getMcpCredentials(personId, connection.id)?.oauth;
    const saved = read();
    // The person may sign in again while a refresh of the old tokens runs. The new sign-in wins.
    const replaced = () => {
      const now = read();
      return accessTokenOf(now) !== accessTokenOf(saved) ? now : undefined;
    };
    try {
      if (!saved) throw new McpSignInRequiredError();
      const current = await this.oauth.current(`${personId}:${connection.id}`, connection.endpoint, saved, { force });
      if (current === saved) return current;
      const newer = replaced();
      if (newer) return newer;
      // The connection may have been removed while the refresh ran.
      if (this.findConnection(personId, connection.id)) {
        this.secrets.updateMcpCredentials(personId, connection.id, (credentials) => ({ ...credentials, oauth: current }));
      }
      return current;
    } catch (error) {
      const newer = error instanceof McpSignInRequiredError ? replaced() : undefined;
      if (newer) return newer;
      if (error instanceof McpSignInRequiredError && this.findConnection(personId, connection.id)) {
        this.store.db.run("UPDATE mcp_connections SET sign_in_required = 1 WHERE person_id = ? AND id = ?", [personId, connection.id]);
        this.changed(personId);
        throw new McpSignInRequiredError(`Sign in to ${connection.name} again in Settings → MCP servers.`);
      }
      throw error;
    }
  }

  private token(personId: string, connection: ConnectionRow): string | null {
    if (connection.auth !== "bearer") return null;
    const token = this.secrets.getMcpCredentials(personId, connection.id)?.token;
    if (!token) throw new McpClientError("The token for this MCP connection is missing. Connect the server again.", 409);
    return token;
  }

  private async startSignIn(personId: string, endpoint: string, origin: string | null | undefined, payload: SignIn, options: {
    previous?: McpOAuthCredentials;
    client?: ManualOAuthClient;
    resourceMetadataUrl?: string;
    scope?: string;
  }, challenge?: McpClientError): Promise<string> {
    const base = (origin || this.options.getServerOrigin()).replace(/\/$/u, "");
    try {
      return await this.oauth.start({ personId, endpoint, redirectUrl: `${base}${MCP_OAUTH_CALLBACK_PATH}`, payload, ...options });
    } catch (error) {
      // A server without OAuth metadata wants a token that the person enters.
      if (challenge && error instanceof McpClientError && error.status === 502) {
        throw new McpClientError(`The MCP server requires a bearer token, and it does not offer an OAuth sign-in that Skishes can use. ${error.message}`, 401);
      }
      throw error;
    }
  }

  /** Saves a new connection with its credentials, removing the credentials if the row fails. */
  private save(personId: string, row: {
    id: string; name: string; endpoint: string; auth: McpAuthKind; headers: Record<string, string>; transport: "http" | "sse" | "stdio"; tools: Tool[];
    config?: ConnectionConfig;
  },
    credentials: { token?: string; headers?: Record<string, string>; env?: Record<string, string>; oauth?: McpOAuthCredentials } | null): void {
    if (credentials) this.secrets.setMcpCredentials(personId, row.id, credentials);
    const config: ConnectionConfig = { ...row.config, ...(Object.keys(row.headers).length ? { headerNames: Object.keys(row.headers) } : {}) };
    try {
      this.store.db.run(`INSERT INTO mcp_connections (id, person_id, name, endpoint, authenticated, auth, transport, config, tools)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [row.id, personId, row.name, row.endpoint, row.auth === "none" ? 0 : 1, row.auth,
        row.transport, JSON.stringify(config), JSON.stringify(row.tools)]);
    } catch (error) {
      if (credentials) this.secrets.setMcpCredentials(personId, row.id, null);
      throw error;
    }
    this.changed(personId);
  }

  private findConnection(personId: string, id: string): ConnectionRow | null {
    return this.store.db.query<ConnectionRow, [string, string]>("SELECT * FROM mcp_connections WHERE person_id = ? AND id = ?").get(personId, id);
  }

  private grantRows(personId: string, agentId: string): GrantRow[] {
    return this.store.db.query<GrantRow, [string, string]>(
      "SELECT connection_id, tool_name, fingerprint, always_allow FROM mcp_grants WHERE person_id = ? AND agent_id = ? ORDER BY connection_id, tool_name",
    ).all(personId, agentId);
  }

  private allowedTools(personId: string, agentId: string): Array<{ connection: ConnectionRow; tool: Tool; alwaysAllowed: boolean }> {
    const grants = this.grantRows(personId, agentId);
    if (!grants.length) return [];
    const byId = new Map(this.connections(personId).map((connection) => [connection.id, { connection, tools: toolsOf(connection) }]));
    return grants.flatMap((grant) => {
      const entry = byId.get(grant.connection_id);
      const tool = entry?.tools.find(({ name, fingerprint }) => name === grant.tool_name && fingerprint === grant.fingerprint);
      return entry && tool ? [{ connection: entry.connection, tool, alwaysAllowed: grant.always_allow === 1 }] : [];
    });
  }

  /**
   * Saves grants. A tool in `always` runs without asking first. Without `always`, a grant that
   * already exists with the same definition keeps its choice, and any other grant asks first.
   */
  private saveGrants(personId: string, agentId: string, id: string, tools: Tool[], always?: ReadonlySet<string>): void {
    const insert = this.store.db.query(`INSERT INTO mcp_grants (person_id, agent_id, connection_id, tool_name, fingerprint, always_allow)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT (person_id, agent_id, connection_id, tool_name)
      DO UPDATE SET always_allow = CASE WHEN ?7 THEN excluded.always_allow
                                        WHEN fingerprint = excluded.fingerprint THEN always_allow ELSE 0 END,
                    fingerprint = excluded.fingerprint`);
    for (const tool of tools) {
      insert.run(personId, agentId, id, tool.name, tool.fingerprint, always?.has(tool.name) ? 1 : 0, always ? 1 : 0);
    }
  }

  private changed(personId: string): void {
    this.bus.publish({ type: "mcp.changed" }, personId);
  }
}

export function readMcpConnection(input: { name: unknown; endpoint: unknown }, allowLocal = false): Pick<ConnectMcpInput, "name" | "endpoint"> {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name || name.length > 100 || /[\u0000-\u001f\u007f]/u.test(name)) {
    throw new McpClientError("Give the MCP connection a name of up to 100 characters.", 400);
  }
  if (typeof input.endpoint !== "string") throw new McpClientError("Enter the MCP server URL.", 400);
  return { name, endpoint: validateMcpEndpoint(input.endpoint, allowLocal) };
}

export function readMcpToolNames(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length > MAX_CATALOG_TOOLS || !raw.every((name): name is string => typeof name === "string")) {
    throw new McpClientError(`Provide a list of up to ${MAX_CATALOG_TOOLS} MCP tool names.`, 400);
  }
  return raw;
}

function sessionKey(personId: string, connectionId: string): string {
  return `${personId}:${connectionId}`;
}

function configOf(connection: ConnectionRow): ConnectionConfig {
  return JSON.parse(connection.config) as ConnectionConfig;
}

function toolsOf(connection: ConnectionRow): Tool[] {
  return JSON.parse(connection.tools) as Tool[];
}

function selectTools(connection: ConnectionRow, names: string[]): Tool[] {
  const available = new Map(toolsOf(connection).map((tool) => [tool.name, tool]));
  return [...new Set(names)].map((name) => {
    const tool = available.get(name);
    if (!tool) throw new McpClientError("Select tools that this MCP server currently offers.", 400);
    return tool;
  });
}

function catalog(id: string, tools: McpToolDefinition[]): Tool[] {
  return tools.map((tool) => {
    const slug = tool.name.replace(/[^a-zA-Z0-9_-]/gu, "_").slice(0, 28);
    const alias = `${MCP_TOOL_PREFIX}${slug}_${digest(`${id}:${tool.name}`).slice(0, 20)}`;
    return { ...tool, alias, fingerprint: digest(JSON.stringify([tool.name, tool.description, tool.inputSchema])) };
  });
}

function digest(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function summary(row: ConnectionRow): McpConnectionSummary {
  return {
    id: row.id,
    name: row.name,
    endpoint: row.endpoint,
    authenticated: row.authenticated === 1,
    auth: row.auth,
    signInRequired: row.sign_in_required === 1,
    headerNames: configOf(row).headerNames ?? [],
    envNames: configOf(row).envNames ?? [],
    readableFolders: configOf(row).readableFolders ?? [],
    transport: row.transport,
    tools: toolsOf(row).map(({ name, description, alias }) => ({ name, description, alias })),
  };
}

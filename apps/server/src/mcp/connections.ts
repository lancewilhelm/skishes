import { createHash } from "node:crypto";
import type { ConnectMcpInput, McpConnectionSummary, McpGrant, McpSettings, McpToolSummary } from "@skishes/protocol";
import type { EventBus } from "../bus.ts";
import type { SecretStore } from "../secrets.ts";
import { DEFAULT_PERSON_ID, type Store } from "../store.ts";
import { McpClientError, validateMcpEndpoint, type McpToolDefinition, type McpTransport } from "./client.ts";
import type { RunContext } from "./tokens.ts";

type ChatScope = Pick<RunContext, "personId" | "agentId"> & Partial<Pick<RunContext, "threadId" | "trigger">>;
type Tool = McpToolDefinition & McpToolSummary & { fingerprint: string };

interface ConnectionRow {
  id: string;
  name: string;
  endpoint: string;
  authenticated: number;
  tools: string;
  revision: number;
}

interface GrantRow {
  connection_id: string;
  tool_name: string;
  fingerprint: string;
}

export const MCP_TOOL_PREFIX = "mcp_remote_";

export class McpConnections {
  constructor(
    private readonly store: Store,
    private readonly secrets: SecretStore,
    private readonly transport: McpTransport,
    private readonly bus: EventBus,
  ) {}

  hostEnabled(): boolean {
    return this.store.db.query<{ value: string }, []>("SELECT value FROM host_settings WHERE key = 'mcp_client'")
      .get()?.value === "true";
  }

  personEnabled(personId: string): boolean {
    return this.store.db.query<{ mcp_enabled: number }, [string]>("SELECT mcp_enabled FROM people WHERE id = ?")
      .get(personId)?.mcp_enabled === 1;
  }

  setHostEnabled(enabled: boolean): void {
    this.store.db.run(`INSERT INTO host_settings (key, value, updated_at) VALUES ('mcp_client', ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`, [String(enabled), Date.now()]);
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
      hostEnabled: this.hostEnabled(),
      personEnabled: this.personEnabled(personId),
      connections: this.connections(personId).map(summary),
    };
  }

  available(scope: ChatScope): boolean {
    if (scope.trigger !== "chat" || !scope.threadId || !this.hostEnabled() || !this.personEnabled(scope.personId)) return false;
    const thread = this.store.getThread(scope.threadId);
    return !!thread && thread.personId === scope.personId && thread.agentId === scope.agentId &&
      (thread.source === "feed" || thread.source === "chat");
  }

  requireChat(scope: ChatScope): void {
    if (!this.available(scope)) throw new McpClientError("MCP is unavailable in this conversation.", 403);
  }

  async connect(personId: string, input: { name: unknown; endpoint: unknown; token?: string },
    options: { signal?: AbortSignal; checkSetupAccess?: () => void } = {}): Promise<McpConnectionSummary> {
    const beforeSend = () => {
      options.signal?.throwIfAborted();
      this.requireEnabled(personId);
      options.checkSetupAccess?.();
    };
    beforeSend();
    const { name, endpoint } = readMcpConnection(input);
    const token = input.token?.trim() || null;
    if (token && (token.length > 8192 || !/^[a-zA-Z0-9._~+/-]+=*$/u.test(token))) {
      throw new McpClientError("Enter a valid bearer token.", 400);
    }
    const disclosed = await this.transport.list({ endpoint, token, signal: options.signal, beforeSend });
    beforeSend();
    const id = crypto.randomUUID();
    const tools = catalog(id, disclosed);
    if (token) this.secrets.setMcpToken(personId, id, token);
    try {
      this.store.db.run(`INSERT INTO mcp_connections (id, person_id, name, endpoint, authenticated, tools)
        VALUES (?, ?, ?, ?, ?, ?)`, [id, personId, name, endpoint, token ? 1 : 0, JSON.stringify(tools)]);
    } catch (error) {
      if (token) this.secrets.deleteMcpToken(personId, id);
      throw error;
    }
    this.changed(personId);
    return summary(this.connection(personId, id));
  }

  async refresh(personId: string, id: string, signal?: AbortSignal): Promise<McpConnectionSummary> {
    this.requireEnabled(personId);
    const connection = this.connection(personId, id);
    const beforeSend = () => this.requireCurrent(personId, connection);
    const disclosed = await this.transport.list({ endpoint: connection.endpoint, token: this.token(personId, connection), signal, beforeSend });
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
    const connection = this.connection(personId, id);
    if (connection.authenticated) this.secrets.deleteMcpToken(personId, id);
    this.store.db.run("DELETE FROM mcp_connections WHERE person_id = ? AND id = ?", [personId, id]);
    this.changed(personId);
  }

  removeAgent(personId: string, agentId: string): void {
    this.store.db.run("DELETE FROM mcp_grants WHERE person_id = ? AND agent_id = ?", [personId, agentId]);
  }

  grants(personId: string, agentId: string): McpGrant[] {
    const grants = new Map<string, string[]>();
    for (const row of this.grantRows(personId, agentId)) {
      const tools = grants.get(row.connection_id) ?? [];
      tools.push(row.tool_name);
      grants.set(row.connection_id, tools);
    }
    return [...grants].map(([connectionId, tools]) => ({ connectionId, tools }));
  }

  setGrants(personId: string, agentId: string, id: string, names: string[]): McpGrant[] {
    this.requireEnabled(personId);
    const connection = this.connection(personId, id);
    const tools = selectTools(connection, names);
    this.store.db.transaction(() => {
      this.store.db.run("DELETE FROM mcp_grants WHERE person_id = ? AND agent_id = ? AND connection_id = ?", [personId, agentId, id]);
      this.saveGrants(personId, agentId, id, tools);
    })();
    this.changed(personId);
    return this.grants(personId, agentId);
  }

  proposeGrants(run: RunContext, id: string, names: string[]) {
    this.requireChat(run);
    const connection = this.connection(run.personId, id);
    const tools = selectTools(connection, names);
    return { connection, tools };
  }

  approveGrants(run: RunContext, proposal: ReturnType<McpConnections["proposeGrants"]>): McpGrant[] {
    this.requireChat(run);
    this.requireCurrent(run.personId, proposal.connection);
    this.store.db.transaction(() => this.saveGrants(run.personId, run.agentId, proposal.connection.id, proposal.tools))();
    this.changed(run.personId);
    return this.grants(run.personId, run.agentId);
  }

  list(scope: ChatScope): Tool[] {
    if (!this.available(scope)) return [];
    return this.allowedTools(scope.personId, scope.agentId).map(({ tool }) => tool);
  }

  prepareCall(run: RunContext, alias: string) {
    this.requireChat(run);
    const allowed = this.allowedTools(run.personId, run.agentId).find(({ tool }) => tool.alias === alias);
    if (!allowed) throw new McpClientError("That MCP tool is unavailable to this agent.", 403);
    return allowed;
  }

  invoke(run: RunContext, prepared: ReturnType<McpConnections["prepareCall"]>, args: Record<string, unknown>) {
    const beforeSend = () => {
      const current = this.prepareCall(run, prepared.tool.alias);
      if (current.tool.fingerprint !== prepared.tool.fingerprint || current.connection.revision !== prepared.connection.revision) {
        throw new McpClientError("The MCP connection changed. Ask for a new approval.", 409);
      }
    };
    beforeSend();
    const { connection, tool } = prepared;
    return this.transport.call({ endpoint: connection.endpoint, token: this.token(run.personId, connection), signal: run.signal, beforeSend },
      tool.name, args, tool.inputSchema);
  }

  private requireEnabled(personId: string): void {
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
    const row = this.store.db.query<ConnectionRow, [string, string]>("SELECT * FROM mcp_connections WHERE person_id = ? AND id = ?").get(personId, id);
    if (!row) throw new McpClientError("That MCP connection does not exist.", 404);
    return row;
  }

  private token(personId: string, connection: ConnectionRow): string | null {
    if (!connection.authenticated) return null;
    const token = this.secrets.getMcpToken(personId, connection.id);
    if (!token) throw new McpClientError("The token for this MCP connection is missing. Connect the server again.", 409);
    return token;
  }

  private grantRows(personId: string, agentId: string): GrantRow[] {
    return this.store.db.query<GrantRow, [string, string]>(
      "SELECT connection_id, tool_name, fingerprint FROM mcp_grants WHERE person_id = ? AND agent_id = ? ORDER BY connection_id, tool_name",
    ).all(personId, agentId);
  }

  private allowedTools(personId: string, agentId: string): Array<{ connection: ConnectionRow; tool: Tool }> {
    const grants = this.grantRows(personId, agentId);
    if (!grants.length) return [];
    const byId = new Map(this.connections(personId).map((connection) => [connection.id, { connection, tools: toolsOf(connection) }]));
    return grants.flatMap((grant) => {
      const entry = byId.get(grant.connection_id);
      const tool = entry?.tools.find(({ name, fingerprint }) => name === grant.tool_name && fingerprint === grant.fingerprint);
      return entry && tool ? [{ connection: entry.connection, tool }] : [];
    });
  }

  private saveGrants(personId: string, agentId: string, id: string, tools: Tool[]): void {
    const insert = this.store.db.query(`INSERT INTO mcp_grants (person_id, agent_id, connection_id, tool_name, fingerprint)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT (person_id, agent_id, connection_id, tool_name)
      DO UPDATE SET fingerprint = excluded.fingerprint`);
    for (const tool of tools) insert.run(personId, agentId, id, tool.name, tool.fingerprint);
  }

  private changed(personId: string): void {
    this.bus.publish({ type: "mcp.changed" }, personId);
  }
}

export function readMcpConnection(input: { name: unknown; endpoint: unknown }): Pick<ConnectMcpInput, "name" | "endpoint"> {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name || name.length > 100 || /[\u0000-\u001f\u007f]/u.test(name)) {
    throw new McpClientError("Give the MCP connection a name of up to 100 characters.", 400);
  }
  if (typeof input.endpoint !== "string") throw new McpClientError("Enter the MCP server URL.", 400);
  return { name, endpoint: validateMcpEndpoint(input.endpoint) };
}

export function readMcpToolNames(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length > 128 || !raw.every((name): name is string => typeof name === "string")) {
    throw new McpClientError("Provide a list of up to 128 MCP tool names.", 400);
  }
  return raw;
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
    tools: toolsOf(row).map(({ name, description, alias }) => ({ name, description, alias })),
  };
}

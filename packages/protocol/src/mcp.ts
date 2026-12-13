export interface McpToolSummary {
  name: string;
  description: string;
  alias: string;
}

/** How Skishes signs in to an MCP server: not at all, with a bearer token, or with OAuth. */
export type McpAuthKind = "none" | "bearer" | "oauth";

export interface McpConnectionSummary {
  id: string;
  name: string;
  endpoint: string;
  authenticated: boolean;
  auth: McpAuthKind;
  /** True when the OAuth sign-in stopped working and the person must sign in again. */
  signInRequired: boolean;
  tools: McpToolSummary[];
}

export interface McpSettings {
  hostEnabled: boolean;
  personEnabled: boolean;
  connections: McpConnectionSummary[];
}

export interface McpGrant {
  connectionId: string;
  tools: string[];
}

export interface ConnectMcpInput {
  name: string;
  endpoint: string;
  token?: string;
  /** An OAuth client that the person registered with the server, for servers without dynamic registration. */
  oauthClientId?: string;
  oauthClientSecret?: string;
}

/** Connecting either finishes at once or waits for the person to sign in on the server's page. */
export type McpConnectResult =
  | { status: "connected"; connection: McpConnectionSummary }
  | { status: "sign-in"; connectionId: string; signInUrl: string };

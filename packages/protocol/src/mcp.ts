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
  /** The names of the custom headers that Skishes sends. Their values stay secret. */
  headerNames: string[];
  /** How Skishes reaches the server: Streamable HTTP, the older HTTP+SSE transport, or a command. */
  transport: "http" | "sse" | "stdio";
  /** A command server's environment variable names. Their values stay secret. */
  envNames: string[];
  /** The real paths of the folders outside its own that a command server may read, and not change. */
  readableFolders: string[];
  /** The end of a command server's error output since Skishes started it, for troubleshooting. */
  errorOutput?: string;
  tools: McpToolSummary[];
}

export interface McpSettings {
  /** This host is a restored copy that the owner has not activated, so it contacts no MCP server. */
  held?: boolean;
  hostEnabled: boolean;
  /** The host owner allows servers on this computer, a private network, or Tailscale. */
  localAllowed: boolean;
  /** The host owner allows servers that run as a command on the host. */
  commandsAllowed: boolean;
  personEnabled: boolean;
  connections: McpConnectionSummary[];
}

export interface McpGrant {
  connectionId: string;
  tools: string[];
  /** The granted tools that the agent may call in chats and scheduled runs without asking first. */
  alwaysAllowed: string[];
}

export interface ConnectMcpInput {
  name: string;
  endpoint: string;
  token?: string;
  /** Up to eight custom headers, such as `X-API-Key`. */
  headers?: Array<{ name: string; value: string }>;
  /** A server that runs as a command on the host. Its `endpoint` is ignored. */
  command?: {
    command: string;
    args: string[];
    env: Array<{ name: string; value: string }>;
    /** Up to 20 absolute paths of folders that the server may read. Only the host owner can set them. */
    readableFolders?: string[];
  };
  /** An OAuth client that the person registered with the server, for servers without dynamic registration. */
  oauthClientId?: string;
  oauthClientSecret?: string;
}

/** Connecting either finishes at once or waits for the person to sign in on the server's page. */
export type McpConnectResult =
  | { status: "connected"; connection: McpConnectionSummary }
  | { status: "sign-in"; connectionId: string; signInUrl: string };

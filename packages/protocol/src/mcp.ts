export interface McpToolSummary {
  name: string;
  description: string;
  alias: string;
}

export interface McpConnectionSummary {
  id: string;
  name: string;
  endpoint: string;
  authenticated: boolean;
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
}

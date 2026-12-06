import { VERSION } from "../config.ts";
import type { StafTools } from "../staf-tools.ts";
import type { RunTokenStore } from "./tokens.ts";

const SUPPORTED_PROTOCOL_VERSIONS = new Set(["2025-06-18", "2025-03-26", "2024-11-05"]);
const DEFAULT_PROTOCOL_VERSION = "2024-11-05";

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string };
}

export class McpAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "McpAuthError";
  }
}

export class McpServer {
  constructor(private readonly tokens: RunTokenStore, private readonly tools: StafTools) {}

  /**
   * Handles one MCP JSON-RPC 2.0 message authenticated by a run token.
   * Returns `null` for notifications (which expect no JSON-RPC response),
   * or throws `McpAuthError` when the token is missing, revoked, or has no active run.
   */
  async handleMessage(token: string, raw: unknown): Promise<JsonRpcResponse | null> {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      return rpcError(null, -32600, "Invalid JSON-RPC request.");
    }
    const req = raw as JsonRpcRequest;
    const isNotification = req.id === undefined;
    const id = req.id ?? null;

    if (typeof req.method !== "string" || !req.method) {
      return isNotification ? null : rpcError(id, -32600, "Missing JSON-RPC method.");
    }

    const binding = this.tokens.verifyHandshake(token);
    if (!binding) {
      throw new McpAuthError("Invalid or revoked Staf run token.");
    }

    if (req.method.startsWith("notifications/")) {
      return null;
    }

    switch (req.method) {
      case "initialize": {
        const requested = typeof req.params?.protocolVersion === "string" ? req.params.protocolVersion : "";
        const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.has(requested) ? requested : DEFAULT_PROTOCOL_VERSION;
        return rpcResult(id, {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "staf", version: VERSION },
        });
      }
      case "ping":
        return rpcResult(id, {});
      case "tools/list":
        return rpcResult(id, { tools: this.tools.list(binding) });
      case "tools/call": {
        const run = this.tokens.verifyActiveRun(token);
        if (!run) {
          throw new McpAuthError("This Staf run is no longer active.");
        }
        const name = typeof req.params?.name === "string" ? req.params.name : "";
        const rawArgs = req.params?.arguments;
        const args = typeof rawArgs === "object" && rawArgs !== null && !Array.isArray(rawArgs)
          ? Object.fromEntries(Object.entries(rawArgs))
          : {};
        const result = await this.tools.call(run, name, args);
        switch (result.kind) {
          case "success":
            return rpcResult(id, toolContent(JSON.stringify(result.data, null, 2), false));
          case "error":
            return rpcResult(id, toolContent(result.message, true));
          case "unknown-tool":
            return rpcError(id, -32602, result.message);
        }
      }
      default:
        return isNotification ? null : rpcError(id, -32601, `Method not found: ${req.method}`);
    }
  }
}

function rpcResult(id: string | number | null, result: unknown): JsonRpcResponse {
  return { jsonrpc: "2.0", id, result };
}

function rpcError(id: string | number | null, code: number, message: string): JsonRpcResponse {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

function toolContent(text: string, isError: boolean) {
  return { content: [{ type: "text", text }], isError };
}

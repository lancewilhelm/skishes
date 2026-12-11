// CLI subcommand (`skishes tool <name> [json]`) that lets workspace scripts call the
// agent's enabled Skishes MCP tools through the running host using SKISHES_RUN_TOKEN,
// without ever placing OAuth tokens or secrets inside an agent workspace.

import { resolveServerUrl } from "../config.ts";

export interface ToolCliArgs {
  command: "list" | "call";
  toolName: string;
  rawArgs: string | null;
  token: string;
  url: string;
}

const TOOL_HELP = `Usage:
  skishes tool list                     List the Skishes MCP tools enabled for this run
  skishes tool <name> ['{"k":"v"}']     Call one Skishes MCP tool with optional JSON arguments
  echo '{"k":"v"}' | skishes tool <name> -

Environment:
  SKISHES_RUN_TOKEN   Scoped run token provided automatically to scheduled scripts
  SKISHES_URL         Skishes host URL (default http://127.0.0.1:4280)
`;

export function parseToolCliArgs(
  args: string[],
  env: Record<string, string | undefined> = process.env,
): ToolCliArgs {
  let token = env.SKISHES_RUN_TOKEN ?? "";
  let url = "";
  const positional: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const item = args[i]!;
    if (item === "--token" && i + 1 < args.length) {
      token = args[++i]!;
    } else if (item === "--url" && i + 1 < args.length) {
      url = args[++i]!;
    } else {
      positional.push(item);
    }
  }

  const serverUrl = (url || resolveServerUrl(env)).replace(/\/$/, "");
  const first = positional[0] ?? "";
  if (!first || first === "help" || first === "--help" || first === "-h") {
    throw new ToolCliUsageError(TOOL_HELP);
  }
  if (!token.trim()) {
    throw new Error("skishes tool requires a scoped run token via SKISHES_RUN_TOKEN or --token.");
  }

  if (first === "list") {
    return { command: "list", toolName: "", rawArgs: null, token: token.trim(), url: serverUrl };
  }

  return {
    command: "call",
    toolName: first,
    rawArgs: positional[1] ?? null,
    token: token.trim(),
    url: serverUrl,
  };
}

class ToolCliUsageError extends Error {}

export async function runToolCli(args: string[]): Promise<number> {
  let parsed: ToolCliArgs;
  try {
    parsed = parseToolCliArgs(args);
  } catch (error) {
    if (error instanceof ToolCliUsageError) {
      process.stdout.write(error.message);
      return 0;
    }
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }

  const endpoint = `${parsed.url}/api/mcp`;
  let rpcBody: Record<string, unknown>;

  if (parsed.command === "list") {
    rpcBody = { jsonrpc: "2.0", id: 1, method: "tools/list" };
  } else {
    let rawJson = parsed.rawArgs;
    if (rawJson === "-") {
      rawJson = await new Response(Bun.stdin.stream()).text();
    }
    let toolArgs: Record<string, unknown> = {};
    if (rawJson !== null && rawJson.trim() !== "") {
      try {
        const value: unknown = JSON.parse(rawJson);
        if (typeof value !== "object" || value === null || Array.isArray(value)) {
          process.stderr.write("Tool arguments must be a JSON object.\n");
          return 1;
        }
        toolArgs = value as Record<string, unknown>;
      } catch {
        process.stderr.write("Tool arguments must be valid JSON.\n");
        return 1;
      }
    }
    rpcBody = {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: parsed.toolName, arguments: toolArgs },
    };
  }

  let response: Response;
  try {
    response = await fetch(endpoint, {
      ...(process.env.SKISHES_TOOL_SOCKET ? { unix: process.env.SKISHES_TOOL_SOCKET } : {}),
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${parsed.token}`,
        "x-skishes-client": "skishes-tool",
      },
      body: JSON.stringify(rpcBody),
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Could not reach Skishes host at ${parsed.url}: ${reason}\n`);
    return 1;
  }

  const bodyText = await response.text();
  if (!response.ok) {
    let msg = `Skishes tool request failed (${response.status}).`;
    try {
      const err = JSON.parse(bodyText) as { error?: unknown };
      if (typeof err.error === "string" && err.error) msg = err.error;
    } catch {
      if (bodyText.trim()) msg = bodyText.trim();
    }
    process.stderr.write(`${msg}\n`);
    return 1;
  }

  let rpc: {
    result?: {
      tools?: Array<{ name: string; description?: string }>;
      content?: Array<{ type?: string; text?: string }>;
      isError?: boolean;
    };
    error?: { message?: string };
  };
  try {
    rpc = JSON.parse(bodyText) as typeof rpc;
  } catch {
    process.stderr.write("Unexpected non-JSON response from Skishes.\n");
    return 1;
  }

  if (rpc.error) {
    process.stderr.write(`${rpc.error.message ?? "Skishes MCP error."}\n`);
    return 1;
  }

  if (parsed.command === "list") {
    const tools = rpc.result?.tools ?? [];
    process.stdout.write(JSON.stringify(tools.map((t) => ({ name: t.name, description: t.description ?? "" })), null, 2) + "\n");
    return 0;
  }

  const text = (rpc.result?.content ?? [])
    .map((part) => (typeof part.text === "string" ? part.text : ""))
    .filter(Boolean)
    .join("\n");

  if (rpc.result?.isError) {
    process.stderr.write(`${text || "Tool call failed."}\n`);
    return 1;
  }
  if (text) process.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
  return 0;
}

// Source checkouts launch only the tool client inside the scheduled job sandbox.
if (import.meta.main) {
  const [command, ...args] = process.argv.slice(2);
  process.exit(command === "tool" ? await runToolCli(args) : 2);
}

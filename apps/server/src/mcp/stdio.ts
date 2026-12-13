import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { prepareProxy } from "../agent-shell.ts";
import type { CommandAccess } from "../command-proxy.ts";
import { bubblewrapShellCommand, LINUX_SCRIPT_PATH } from "../linux-script-runner.ts";
import { MAC_SCRIPT_PATH, macShellCommand } from "../mac-script-runner.ts";
import type { ScriptRunner } from "../script-runner.ts";
import { McpClientError, type McpStdioCommand } from "./client.ts";

/** A command server's settings. The values of `env` are secrets. */
export interface StdioServerConfig {
  command: string;
  args: string[];
  env: Record<string, string>;
}

const RESERVED_ENV = new Set([
  "PATH", "HOME", "TMPDIR", "LANG", "TERM", "USER", "SHELL", "PWD",
  "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "ALL_PROXY", "NODE_USE_ENV_PROXY",
]);

/** Checks a command, its arguments, and environment variables that a person entered. */
export function validateStdioServer(input: { command: unknown; args?: unknown; env?: unknown }): StdioServerConfig {
  const command = typeof input.command === "string" ? input.command.trim() : "";
  if (!command || command.length > 256 || /[\0\r\n]/.test(command)) {
    throw new McpClientError("Enter the command that starts the MCP server, such as npx, uvx, or a path.", 400);
  }
  const args = input.args ?? [];
  if (!Array.isArray(args) || args.length > 32 || !args.every((arg): arg is string => typeof arg === "string" && arg.length <= 1024 && !/[\0\r\n]/.test(arg))) {
    throw new McpClientError("Give up to 32 arguments of up to 1,024 characters each, one per line.", 400);
  }
  const entries = input.env ?? [];
  if (!Array.isArray(entries) || entries.length > 16) throw new McpClientError("Add up to 16 environment variables.", 400);
  const env: Record<string, string> = {};
  for (const entry of entries as Array<{ name?: unknown; value?: unknown }>) {
    const name = typeof entry?.name === "string" ? entry.name.trim() : "";
    const value = typeof entry?.value === "string" ? entry.value : "";
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(name)) throw new McpClientError("Variable names use letters, digits, and underscores, and do not start with a digit.", 400);
    if (RESERVED_ENV.has(name.toUpperCase()) || name.toUpperCase().startsWith("SKISHES_")) throw new McpClientError(`Skishes sets ${name} itself.`, 400);
    if (!value || Buffer.byteLength(value) > 8192 || value.includes("\0")) throw new McpClientError(`Enter a value for ${name} of up to 8 KB.`, 400);
    if (name in env) throw new McpClientError(`Add ${name} once.`, 400);
    env[name] = value;
  }
  return { command, args: args.map((arg) => arg), env };
}

/** How Settings shows a command server, without its secret variables. */
export function describeStdioServer(config: Pick<StdioServerConfig, "command" | "args">): string {
  return [config.command, ...config.args].map((part) => /^[A-Za-z0-9_@%+=:,./-]+$/.test(part) ? part : `'${part.replaceAll("'", "'\\''")}'`).join(" ");
}

/**
 * Wraps a command server in the sandbox that agents' commands use. It can read the system
 * folders, write only its own folder, and reach the network only through the host's proxy,
 * with the person's local-network grants. A person with full command access runs it as the
 * host's user instead. `close` stops the proxy.
 */
export async function prepareStdioServer(input: {
  runner: ScriptRunner;
  access: CommandAccess | undefined;
  folder: string;
  config: StdioServerConfig;
  onStderr?: (text: string) => void;
}): Promise<McpStdioCommand> {
  const { runner, access, config } = input;
  const fullAccess = access?.fullAccess === true;
  if (!fullAccess && runner.kind !== "mac-sandbox" && runner.kind !== "bubblewrap") {
    throw new McpClientError(runner.kind === "refused" ? runner.reason : "Skishes can run MCP server commands only in its sandbox.", 409);
  }
  mkdirSync(join(input.folder, "tmp"), { recursive: true, mode: 0o700 });
  const folder = realpathSync(input.folder);
  const temp = join(folder, "tmp");
  const script = `exec ${describeStdioServer(config)}`;
  const mac = runner.kind === "mac-sandbox";
  const basePath = [`${folder}/.local/bin`, ...(mac ? ["/opt/homebrew/bin", "/usr/local/bin", ...MAC_SCRIPT_PATH] : LINUX_SCRIPT_PATH), "/usr/sbin", "/sbin"];
  if (fullAccess) {
    return {
      argv: ["/bin/sh", "-c", script],
      cwd: folder,
      env: {
        ...pick(process.env, ["PATH", "HOME", "USER", "LANG", "SHELL"]),
        TMPDIR: temp,
        ...config.env,
      },
      ...(input.onStderr ? { onStderr: input.onStderr } : {}),
      close: () => {},
    };
  }
  const proxy = await prepareProxy(mac, access?.lan ?? []);
  try {
    const paths = { workspace: folder, home: folder, temp, writable: [], readable: [], network: true };
    const argv = runner.kind === "bubblewrap"
      ? bubblewrapShellCommand(runner.bwrap, paths, folder, script, proxy.relay)
      : macShellCommand(paths, script, proxy.macPort);
    return {
      argv,
      cwd: folder,
      env: {
        HOME: folder,
        TMPDIR: mac ? temp : "/tmp",
        PATH: basePath.join(":"),
        LANG: "en_US.UTF-8",
        TERM: "dumb",
        http_proxy: proxy.url, https_proxy: proxy.url, HTTP_PROXY: proxy.url, HTTPS_PROXY: proxy.url,
        NODE_USE_ENV_PROXY: "1",
        ...config.env,
      },
      ...(input.onStderr ? { onStderr: input.onStderr } : {}),
      close: proxy.close,
    };
  } catch (error) {
    proxy.close();
    throw error;
  }
}

function pick(env: Record<string, string | undefined>, names: string[]): Record<string, string> {
  return Object.fromEntries(names.flatMap((name) => env[name] ? [[name, env[name]!]] : []));
}

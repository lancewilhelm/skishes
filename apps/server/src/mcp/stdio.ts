import { mkdirSync, realpathSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { prepareProxy } from "../agent-shell.ts";
import type { CommandAccess } from "../command-proxy.ts";
import { within } from "../host-places.ts";
import { hostTempRoot } from "../host-temp.ts";
import { bubblewrapShellCommand, LINUX_SCRIPT_PATH } from "../linux-script-runner.ts";
import { MAC_SCRIPT_PATH, macShellCommand } from "../mac-script-runner.ts";
import { existingFolders, ownFolder } from "../real-folders.ts";
import type { RunScopes } from "../run-scope.ts";
import type { ScriptRunner } from "../script-runner.ts";
import { McpClientError, type McpStdioCommand } from "./client.ts";

/** A command server's settings. The values of `env` are secrets. */
export interface StdioServerConfig {
  command: string;
  args: string[];
  env: Record<string, string>;
  /** Real paths of folders that the host owner lets the server read, from `validateReadableFolders`. */
  readableFolders?: string[];
}

export const MAX_READABLE_FOLDERS = 20;

/** Folders that the sandbox makes for itself. The host's own would replace them. */
const SANDBOX_FOLDERS = ["/proc", "/sys", "/dev"];

const RESERVED_ENV = new Set([
  "PATH", "HOME", "TMPDIR", "LANG", "TERM", "USER", "SHELL", "PWD",
  "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "ALL_PROXY", "NODE_USE_ENV_PROXY",
]);

/** Variables that load code into the sandbox program itself, before the sandbox starts. */
const LOADER_ENV = /^(?:LD_|DYLD_|GLIBC_TUNABLES$|GCONV_PATH$|LOCPATH$|NLSPATH$)/i;

/** Refuses a variable that would run outside the sandbox. */
function checkLoaderEnv(name: string): void {
  if (LOADER_ENV.test(name)) {
    throw new McpClientError(`${name} would apply outside the sandbox. Set it in the command instead: env ${name}=… and then the server's command.`, 400);
  }
}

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
    checkLoaderEnv(name);
    if (!value || Buffer.byteLength(value) > 8192 || value.includes("\0")) throw new McpClientError(`Enter a value for ${name} of up to 8 KB.`, 400);
    if (name in env) throw new McpClientError(`Add ${name} once.`, 400);
    env[name] = value;
  }
  return { command, args: args.map((arg) => arg), env };
}

/**
 * Checks the folders that the host owner lets a command server read, and returns their real paths.
 * A folder that overlaps Skishes' data is refused, like an agent's folder grants (see agents.ts).
 * So is one that overlaps the host's temporary folder, and the system's temporary folder itself.
 */
export function validateReadableFolders(raw: unknown, skishesHome: string): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > MAX_READABLE_FOLDERS
    || !raw.every((folder): folder is string => typeof folder === "string" && folder.length <= 4096 && !/[\u0000-\u001f\u007f]/u.test(folder))) {
    throw new McpClientError(`Give up to ${MAX_READABLE_FOLDERS} readable folders, one path per line.`, 400);
  }
  return [...new Set(raw.map((entry) => readableFolder(entry.trim(), skishesHome)))];
}

function readableFolder(folder: string, skishesHome: string): string {
  const expanded = folder === "~" ? homedir() : folder.replace(/^~(?=\/)/, () => homedir());
  if (!isAbsolute(expanded)) throw new McpClientError(`Readable folders must be absolute paths, not "${folder}".`, 400);
  const path = resolve(expanded);
  checkOverlap(folder, path, skishesHome);
  let target: string;
  try {
    target = realpathSync(path);
    if (!statSync(target).isDirectory()) throw new Error("not a folder");
  } catch {
    throw new McpClientError(`"${folder}" is not an existing folder.`, 400);
  }
  checkOverlap(folder, target, skishesHome);
  return target;
}

function checkOverlap(folder: string, path: string, skishesHome: string): void {
  for (const home of [resolve(skishesHome), realpathSync(skishesHome)]) {
    if (within(path, home) || within(home, path)) throw new McpClientError(`"${folder}" overlaps Skishes' data folder, ${home}.`, 400);
  }
  if (path === "/tmp" || SANDBOX_FOLDERS.some((own) => within(path, own))) {
    throw new McpClientError(`"${folder}" cannot be a readable folder, because the sandbox has its own ${path}.`, 400);
  }
  if (systemTempFolders().includes(path)) {
    throw new McpClientError(`"${folder}" cannot be a readable folder, because it is the system's temporary folder. Choose a folder inside it.`, 400);
  }
  // This holds the files and tool tokens of running answers. It is always a real path, and the call makes it when it is missing.
  const temp = hostTempRoot();
  if (within(path, temp) || within(temp, path)) throw new McpClientError(`"${folder}" overlaps Skishes' temporary folder.`, 400);
}

/** The system's temporary folders, as written and as real paths. On macOS, /tmp leads to /private/tmp. */
function systemTempFolders(): string[] {
  return ["/tmp", resolve(tmpdir())].flatMap((path) => {
    try {
      return [path, realpathSync(path)];
    } catch {
      return [path];
    }
  });
}

/** Checks the saved folders again, because one can be deleted, unmounted, or replaced by a link after it was added. */
function currentFolders(folders: readonly string[], skishesHome: string): string[] {
  const present = existingFolders(folders);
  const missing = folders.filter((folder) => !present.includes(folder));
  if (missing.length) {
    throw new McpClientError(`This command server cannot start, because these readable folders are missing or now lead elsewhere: ${missing.join(", ")}. `
      + "Put them back, or disconnect the server and add it again.", 409);
  }
  // Stored folders are already canonical paths, so check them verbatim without trimming whitespace.
  return [...new Set(present.map((entry) => readableFolder(entry, skishesHome)))];
}

/** How Settings shows a command server, without its secret variables. */
export function describeStdioServer(config: Pick<StdioServerConfig, "command" | "args">): string {
  return [config.command, ...config.args].map((part) => /^[A-Za-z0-9_@%+=:,./-]+$/.test(part) ? part : `'${part.replaceAll("'", "'\\''")}'`).join(" ");
}

/**
 * Wraps a command server in the sandbox that agents' commands use. It can read the system
 * folders and the folders in `readableFolders`, write only its own folder, and reach the network
 * only through the host's proxy, with the person's local-network grants.
 *
 * A command server always runs in the sandbox. Host access is a grant that the host owner gives
 * to one agent (see command-access.ts), and a connection belongs to a person and serves every
 * agent that the person grants its tools to, so no agent's grant can apply to it.
 *
 * The server's processes belong to a run scope, like an agent's command. `close` stops the
 * proxy and every process that still carries the scope's marks, including one that left the
 * process group, and a starting host stops what an earlier host left behind.
 */
export async function prepareStdioServer(input: {
  runner: ScriptRunner;
  access: CommandAccess | undefined;
  scopes: RunScopes;
  folder: string;
  /** Skishes' data folder, which no readable folder may overlap. */
  skishesHome: string;
  config: StdioServerConfig;
  onStderr?: (text: string) => void;
}): Promise<McpStdioCommand> {
  const { runner, access, config } = input;
  if (runner.kind !== "mac-sandbox" && runner.kind !== "bubblewrap") {
    throw new McpClientError(runner.kind === "refused" ? runner.reason : "Skishes can run MCP server commands only in its sandbox.", 409);
  }
  // Settings that were saved before this check existed.
  Object.keys(config.env).forEach(checkLoaderEnv);
  mkdirSync(input.folder, { recursive: true, mode: 0o700 });
  const folder = ownFolder(input.folder);
  mkdirSync(join(folder, "tmp"), { recursive: true, mode: 0o700 });
  const temp = join(folder, "tmp");
  const script = `exec ${describeStdioServer(config)}`;
  const mac = runner.kind === "mac-sandbox";
  const basePath = [`${folder}/.local/bin`, ...(mac ? ["/opt/homebrew/bin", "/usr/local/bin", ...MAC_SCRIPT_PATH] : LINUX_SCRIPT_PATH), "/usr/sbin", "/sbin"];
  const scope = input.scopes.start();
  let proxy: Awaited<ReturnType<typeof prepareProxy>> | undefined;
  const close = () => {
    scope.end();
    proxy?.close();
  };
  try {
    proxy = await prepareProxy(mac, access?.lan ?? []);
    // Check saved folders right before building the sandbox command so proxy startup leaves no gap.
    const readable = config.readableFolders?.length ? currentFolders(config.readableFolders, input.skishesHome) : [];
    const paths = { workspace: folder, home: folder, temp, writable: [], readable, network: true, hostCommands: false, hostLimited: false };
    const argv = runner.kind === "bubblewrap"
      ? bubblewrapShellCommand(runner.bwrap, paths, folder, script, proxy.relay)
      : macShellCommand(paths, script, proxy.macPort, scope.seatbelt());
    return {
      argv,
      cwd: folder,
      env: {
        ...scope.env,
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
      close,
    };
  } catch (error) {
    close();
    throw error;
  }
}

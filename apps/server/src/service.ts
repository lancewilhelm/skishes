import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { CliError } from "./cli/commands.ts";
import { resolvePaths } from "./config.ts";

export const DEFAULT_SERVICE_LABEL = "dev.staf.host";

/** Settings that `staf serve` reads, copied into the launchd agent when they are set. */
const PASSED_ENV = ["STAF_HOME", "STAF_HOST", "STAF_PORT", "STAF_PUBLIC_URL", "STAF_ALLOWED_HOSTS"] as const;

/** Folders that launchd's own PATH leaves out but where harness tools are often installed. */
const FALLBACK_PATH = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"];

const HARNESS_TOOLS = ["codex", "claude", "agy"];

export interface LaunchctlResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface ServiceOptions {
  platform: string;
  uid: number;
  label: string;
  launchAgentsDir: string;
  /** The command that runs Staf, without the `serve` argument. */
  program: string[];
  /** The environment that the install command runs in. */
  env: Record<string, string | undefined>;
  launchctl: (args: string[]) => LaunchctlResult;
}

/** Reads the service settings from the environment. Tests and live checks override them there. */
export function serviceOptions(env: Record<string, string | undefined> = process.env): ServiceOptions {
  const launchctlCommand = env.STAF_LAUNCHCTL || "/bin/launchctl";
  return {
    platform: process.platform,
    uid: process.getuid?.() ?? 0,
    label: env.STAF_SERVICE_LABEL || DEFAULT_SERVICE_LABEL,
    launchAgentsDir: env.STAF_LAUNCH_AGENTS_DIR || join(homedir(), "Library", "LaunchAgents"),
    program: stafProgram(),
    env,
    launchctl: (args) => {
      const proc = Bun.spawnSync([launchctlCommand, ...args], { stdout: "pipe", stderr: "pipe" });
      return { code: proc.exitCode ?? 1, stdout: proc.stdout.toString(), stderr: proc.stderr.toString() };
    },
  };
}

/** The compiled binary when Staf runs as `dist/staf`, or Bun and this checkout's entry point. */
export function stafProgram(): string[] {
  const compiled = Bun.main.startsWith("/$bunfs/");
  return compiled ? [process.execPath] : [process.execPath, join(import.meta.dir, "main.ts")];
}

export function plistPath(options: ServiceOptions): string {
  return join(options.launchAgentsDir, `${options.label}.plist`);
}

export function logPath(options: ServiceOptions): string {
  return join(resolve(resolvePaths(options.env).home), "logs", "staf.log");
}

/** The environment that the agent's `staf serve` runs with. */
export function serviceEnvironment(options: ServiceOptions): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of PASSED_ENV) {
    const value = options.env[name];
    if (value) env[name] = name === "STAF_HOME" ? resolve(value) : value;
  }
  const folders = [
    ...(options.env.PATH ?? "").split(delimiter).filter((folder) => folder.startsWith("/")),
    dirname(options.program[0]!),
    ...FALLBACK_PATH,
  ];
  env.PATH = [...new Set(folders)].join(delimiter);
  return env;
}

export function launchAgentPlist(options: ServiceOptions): string {
  const log = logPath(options);
  const args = [...options.program, "serve"].map((arg) => `\t\t<string>${xml(arg)}</string>`);
  const env = Object.entries(serviceEnvironment(options)).map(
    ([name, value]) => `\t\t<key>${xml(name)}</key>\n\t\t<string>${xml(value)}</string>`,
  );
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>Label</key>
\t<string>${xml(options.label)}</string>
\t<key>ProgramArguments</key>
\t<array>
${args.join("\n")}
\t</array>
\t<key>EnvironmentVariables</key>
\t<dict>
${env.join("\n")}
\t</dict>
\t<key>WorkingDirectory</key>
\t<string>${xml(dirname(dirname(log)))}</string>
\t<key>RunAtLoad</key>
\t<true/>
\t<key>KeepAlive</key>
\t<true/>
\t<key>StandardOutPath</key>
\t<string>${xml(log)}</string>
\t<key>StandardErrorPath</key>
\t<string>${xml(log)}</string>
</dict>
</plist>
`;
}

function xml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

export interface ServiceState {
  installed: boolean;
  loaded: boolean;
  pid: number | null;
}

export function serviceState(options: ServiceOptions): ServiceState {
  const printed = options.launchctl(["print", target(options)]);
  const pid = printed.code === 0 ? /^\s*pid = (\d+)$/m.exec(printed.stdout)?.[1] : undefined;
  return {
    installed: existsSync(plistPath(options)),
    loaded: printed.code === 0,
    pid: pid ? Number(pid) : null,
  };
}

/** Writes the launchd agent and loads it, replacing any earlier copy. */
export function installService(options: ServiceOptions): string {
  requireMac(options);
  const plist = plistPath(options);
  const log = logPath(options);
  mkdirSync(dirname(log), { recursive: true, mode: 0o700 });
  mkdirSync(options.launchAgentsDir, { recursive: true });
  const temporary = `${plist}.tmp`;
  writeFileSync(temporary, launchAgentPlist(options));
  renameSync(temporary, plist);

  unload(options);
  const loaded = options.launchctl(["bootstrap", `gui/${options.uid}`, plist]);
  if (loaded.code !== 0) {
    throw new CliError(`launchctl could not load ${plist}: ${(loaded.stderr || loaded.stdout).trim()}`);
  }

  const path = serviceEnvironment(options).PATH!;
  const missing = HARNESS_TOOLS.filter((tool) => !Bun.which(tool, { PATH: path }));
  const lines = [
    `Installed the Staf service "${options.label}". It starts at login and restarts if it stops.`,
    `Service file: ${plist}`,
    `Log: ${log}`,
  ];
  if (missing.length > 0) {
    lines.push(`Not found on the service's PATH: ${missing.join(", ")}. Install them, then run this command again.`);
  }
  return lines.join("\n");
}

/** Stops the launchd agent and deletes its file. */
export function uninstallService(options: ServiceOptions): string {
  requireMac(options);
  const plist = plistPath(options);
  const before = serviceState(options);
  if (!before.installed && !before.loaded) return `The Staf service "${options.label}" is not installed.`;
  unload(options);
  rmSync(plist, { force: true });
  return `Removed the Staf service "${options.label}".`;
}

export function serviceStatus(options: ServiceOptions): string {
  requireMac(options);
  const state = serviceState(options);
  if (!state.installed && !state.loaded) {
    return `The Staf service "${options.label}" is not installed. Run \`staf service install\`.`;
  }
  const lines = [`Service: ${options.label}`, `Service file: ${state.installed ? plistPath(options) : "missing"}`];
  if (!state.loaded) lines.push("Running: no (not loaded into launchd)");
  else if (state.pid === null) lines.push("Running: no (loaded, waiting for launchd to restart it)");
  else lines.push(`Running: yes, PID ${state.pid}`);
  lines.push(`Log: ${logPath(options)}`);
  return lines.join("\n");
}

function requireMac(options: ServiceOptions): void {
  if (options.platform !== "darwin") {
    throw new CliError(
      "`staf service` works only on macOS, where it uses launchd. On other systems, run `staf serve` " +
        "with your own service manager, such as a systemd user service.",
    );
  }
}

function target(options: ServiceOptions): string {
  return `gui/${options.uid}/${options.label}`;
}

/** Boots the agent out of launchd, if it is loaded, and waits until launchd lets it go. */
function unload(options: ServiceOptions): void {
  if (options.launchctl(["print", target(options)]).code !== 0) return;
  options.launchctl(["bootout", target(options)]);
  for (let attempt = 0; attempt < 50; attempt++) {
    if (options.launchctl(["print", target(options)]).code !== 0) return;
    Bun.sleepSync(100);
  }
  throw new CliError(`launchd did not stop the Staf service "${options.label}". Try again in a moment.`);
}

export async function service(args: string[], options = serviceOptions()): Promise<number> {
  const [action = "status"] = args;
  let output: string;
  switch (action) {
    case "install":
      output = installService(options);
      break;
    case "uninstall":
      output = uninstallService(options);
      break;
    case "status":
      output = serviceStatus(options);
      break;
    default:
      throw new CliError(`Unknown service command "${action}". Use install, uninstall, or status.`);
  }
  process.stdout.write(`${output}\n`);
  return 0;
}

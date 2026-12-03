import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { CliError } from "./cli/commands.ts";
import { resolvePaths } from "./config.ts";

/** Settings that `staf serve` reads, copied into the service when they are set. */
const PASSED_ENV = [
  "STAF_HOME",
  "STAF_HOST",
  "STAF_PORT",
  "STAF_PUBLIC_URL",
  "STAF_ALLOWED_HOSTS",
  "STAF_ALLOW_UNSANDBOXED_SCRIPTS",
  "STAF_DISABLE_UPDATES",
  "STAF_UPDATE_BASE",
] as const;

/**
 * Set in the service's environment to the service manager's name. The updater installs an
 * update only under a service, because it exits and relies on the manager to start it again.
 */
export const SERVICE_ENV = "STAF_SERVICE";

const HARNESS_TOOLS = ["codex", "claude", "agy"];

export interface CommandResult {
  code: number;
  stdout: string;
  stderr: string;
}

type Command = (args: string[]) => CommandResult;

export interface ServiceOptions {
  platform: string;
  uid: number;
  /** The login name, which `loginctl` needs to report lingering. */
  user: string;
  /** The launchd label, or the systemd unit name without `.service`. */
  label: string;
  /** The folder that holds the service file: ~/Library/LaunchAgents or ~/.config/systemd/user. */
  serviceDir: string;
  /** The command that runs Staf, without the `serve` argument. */
  program: string[];
  /** The environment that the install command runs in. */
  env: Record<string, string | undefined>;
  launchctl: Command;
  /** Runs `systemctl`. Callers pass `--user` themselves. */
  systemctl: Command;
  loginctl: Command;
}

/** Reads the service settings from the environment. Tests and live checks override them there. */
export function serviceOptions(
  env: Record<string, string | undefined> = process.env,
  platform: string = process.platform,
): ServiceOptions {
  const mac = platform === "darwin";
  const configHome = env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return {
    platform,
    uid: process.getuid?.() ?? 0,
    user: env.USER || userInfo().username,
    label: env.STAF_SERVICE_LABEL || (mac ? "dev.staf.host" : "staf"),
    serviceDir: mac
      ? env.STAF_LAUNCH_AGENTS_DIR || join(homedir(), "Library", "LaunchAgents")
      : env.STAF_SYSTEMD_USER_DIR || join(configHome, "systemd", "user"),
    program: stafProgram(),
    env,
    launchctl: runner(env.STAF_LAUNCHCTL || "/bin/launchctl"),
    systemctl: runner(env.STAF_SYSTEMCTL || "systemctl"),
    loginctl: runner(env.STAF_LOGINCTL || "loginctl"),
  };
}

function runner(command: string): Command {
  return (args) => {
    try {
      const proc = Bun.spawnSync([command, ...args], { stdout: "pipe", stderr: "pipe" });
      return { code: proc.exitCode ?? 1, stdout: proc.stdout.toString(), stderr: proc.stderr.toString() };
    } catch (error) {
      return { code: 127, stdout: "", stderr: `Could not run ${command}: ${error instanceof Error ? error.message : error}` };
    }
  };
}

/** The compiled binary when Staf runs as `dist/staf`, or Bun and this checkout's entry point. */
export function stafProgram(): string[] {
  const compiled = Bun.main.startsWith("/$bunfs/");
  return compiled ? [process.execPath] : [process.execPath, join(import.meta.dir, "main.ts")];
}

export function logPath(options: ServiceOptions): string {
  return join(resolve(resolvePaths(options.env).home), "logs", "staf.log");
}

/** The environment that the service's `staf serve` runs with. */
export function serviceEnvironment(options: ServiceOptions): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of PASSED_ENV) {
    const value = options.env[name];
    if (value) env[name] = name === "STAF_HOME" ? resolve(value) : value;
  }
  env[SERVICE_ENV] = options.platform === "darwin" ? "launchd" : "systemd";
  // Service managers start with a short PATH that misses tools in places such as ~/.local/bin.
  const fallback =
    options.platform === "darwin"
      ? ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"]
      : ["/usr/local/bin", "/usr/bin", "/bin", "/usr/local/sbin", "/usr/sbin", "/sbin"];
  const folders = [
    ...(options.env.PATH ?? "").split(delimiter).filter((folder) => folder.startsWith("/")),
    dirname(options.program[0]!),
    ...fallback,
  ];
  env.PATH = [...new Set(folders)].join(delimiter);
  return env;
}

export interface ServiceState {
  /** The service file exists. */
  installed: boolean;
  /** The service manager knows the service and keeps it running. */
  loaded: boolean;
  pid: number | null;
}

/** One service manager: launchd on macOS, systemd on Linux. */
interface ServiceManager {
  name: string;
  file: string;
  render(): string;
  /** Starts the service from its file, replacing a running copy. */
  load(): void;
  /** Stops the service, if it runs, and makes the manager forget it. */
  unload(): void;
  /** Stops the running service and starts it again from its file. */
  restart(): void;
  state(): ServiceState;
  /** Status lines beyond the common ones, such as whether lingering is on. */
  notes(): string[];
  /** The environment written into an installed service file, or null when there is none. */
  installedEnvironment(): Record<string, string> | null;
}

function serviceManager(options: ServiceOptions): ServiceManager {
  if (options.platform === "darwin") return launchd(options);
  if (options.platform === "linux") return systemd(options);
  throw new CliError(
    "`staf service` works on macOS (launchd) and Linux (systemd user services). On other systems, run " +
      "`staf serve` with your own service manager.",
  );
}

/** The path of the service file that `install` writes on this platform. */
export function serviceFile(options: ServiceOptions): string {
  return serviceManager(options).file;
}

export function serviceFileContents(options: ServiceOptions): string {
  return serviceManager(options).render();
}

export function serviceState(options: ServiceOptions): ServiceState {
  return serviceManager(options).state();
}

/** The settings that the installed service runs with, or null when no service is installed. */
export function installedServiceEnvironment(options: ServiceOptions): Record<string, string> | null {
  return serviceManager(options).installedEnvironment();
}

/** Writes the service file and starts the service, replacing any earlier copy. */
export function installService(options: ServiceOptions): string {
  const manager = serviceManager(options);
  const log = logPath(options);
  mkdirSync(dirname(log), { recursive: true, mode: 0o700 });
  mkdirSync(options.serviceDir, { recursive: true });
  const temporary = `${manager.file}.tmp`;
  writeFileSync(temporary, manager.render());
  renameSync(temporary, manager.file);
  manager.load();

  const path = serviceEnvironment(options).PATH!;
  const missing = HARNESS_TOOLS.filter((tool) => !Bun.which(tool, { PATH: path }));
  const lines = [
    `Installed the Staf service "${options.label}". It starts at login and restarts if it stops.`,
    `Service file: ${manager.file}`,
    `Log: ${log}`,
    ...manager.notes(),
  ];
  if (missing.length > 0) {
    lines.push(`Not found on the service's PATH: ${missing.join(", ")}. Install them, then run this command again.`);
  }
  return lines.join("\n");
}

/** Restarts the installed service, so that it runs the binary that is on disk now. */
export function restartService(options: ServiceOptions): string {
  const manager = serviceManager(options);
  const state = manager.state();
  if (!state.installed || !state.loaded) {
    throw new CliError(`The Staf service "${options.label}" is not running. Start it with \`staf service install\`.`);
  }
  manager.restart();
  return `Restarted the Staf service "${options.label}".`;
}

/** Stops the service and deletes its file. */
export function uninstallService(options: ServiceOptions): string {
  const manager = serviceManager(options);
  const before = manager.state();
  if (!before.installed && !before.loaded) return `The Staf service "${options.label}" is not installed.`;
  manager.unload();
  rmSync(manager.file, { force: true });
  return `Removed the Staf service "${options.label}".`;
}

export function serviceStatus(options: ServiceOptions): string {
  const manager = serviceManager(options);
  const state = manager.state();
  if (!state.installed && !state.loaded) {
    return [`The Staf service "${options.label}" is not installed. Run \`staf service install\`.`, ...manager.notes()].join(
      "\n",
    );
  }
  const lines = [`Service: ${options.label}`, `Service file: ${state.installed ? manager.file : "missing"}`];
  lines.push(`Running: ${runningText(manager.name, state)}`);
  const installed = manager.installedEnvironment();
  const logOptions = installed ? { ...options, env: installed } : options;
  lines.push(`Log: ${logPath(logOptions)}`, ...manager.notes());
  return lines.join("\n");
}

export function runningText(manager: string, state: ServiceState): string {
  if (!state.loaded) return `no (not loaded into ${manager})`;
  if (state.pid === null) return `no (loaded, waiting for ${manager} to restart it)`;
  return `yes, PID ${state.pid}`;
}

// launchd (macOS)

function launchd(options: ServiceOptions): ServiceManager {
  const file = join(options.serviceDir, `${options.label}.plist`);
  const target = `gui/${options.uid}/${options.label}`;
  const loaded = () => options.launchctl(["print", target]);

  /** Boots the agent out of launchd, if it is loaded, and waits until launchd lets it go. */
  const unload = () => {
    if (loaded().code !== 0) return;
    options.launchctl(["bootout", target]);
    for (let attempt = 0; attempt < 50; attempt++) {
      if (loaded().code !== 0) return;
      Bun.sleepSync(100);
    }
    throw new CliError(`launchd did not stop the Staf service "${options.label}". Try again in a moment.`);
  };

  return {
    name: "launchd",
    file,
    render: () => launchAgentPlist(options),
    load() {
      unload();
      const result = options.launchctl(["bootstrap", `gui/${options.uid}`, file]);
      if (result.code !== 0) {
        throw new CliError(`launchctl could not load ${file}: ${(result.stderr || result.stdout).trim()}`);
      }
    },
    unload,
    restart() {
      const result = options.launchctl(["kickstart", "-k", target]);
      if (result.code !== 0) {
        throw new CliError(`launchctl could not restart ${target}: ${(result.stderr || result.stdout).trim()}`);
      }
    },
    state() {
      const printed = loaded();
      const pid = printed.code === 0 ? /^\s*pid = (\d+)$/m.exec(printed.stdout)?.[1] : undefined;
      return { installed: existsSync(file), loaded: printed.code === 0, pid: pid ? Number(pid) : null };
    },
    notes: () => [],
    installedEnvironment() {
      if (!existsSync(file)) return null;
      const dict = /<key>EnvironmentVariables<\/key>\s*<dict>([\s\S]*?)<\/dict>/.exec(readFileSync(file, "utf8"))?.[1] ?? "";
      const env: Record<string, string> = {};
      for (const [, key, value] of dict.matchAll(/<key>([^<]*)<\/key>\s*<string>([^<]*)<\/string>/g)) {
        env[unxml(key!)] = unxml(value!);
      }
      return env;
    },
  };
}

function launchAgentPlist(options: ServiceOptions): string {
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

function unxml(value: string): string {
  return value.replaceAll("&quot;", '"').replaceAll("&gt;", ">").replaceAll("&lt;", "<").replaceAll("&amp;", "&");
}

// systemd (Linux)

function systemd(options: ServiceOptions): ServiceManager {
  const unit = `${options.label}.service`;
  const file = join(options.serviceDir, unit);
  const systemctl = (...args: string[]) => {
    const result = options.systemctl(["--user", ...args]);
    if (result.code !== 0) {
      const detail = (result.stderr || result.stdout).trim();
      const hint = /bus|XDG_RUNTIME_DIR/i.test(detail)
        ? " Run it in a login shell or an SSH session of the user who owns the service."
        : "";
      throw new CliError(`systemctl --user ${args.join(" ")} failed: ${detail}${hint}`);
    }
    return result;
  };

  return {
    name: "systemd",
    file,
    render: () => systemdUnit(options),
    load() {
      systemctl("daemon-reload");
      systemctl("enable", unit);
      // A restart starts a stopped service, and makes a running one pick up the new file.
      systemctl("restart", unit);
    },
    unload() {
      if (existsSync(file)) systemctl("disable", "--now", unit);
      else systemctl("stop", unit);
      rmSync(file, { force: true });
      systemctl("daemon-reload");
    },
    restart() {
      systemctl("restart", unit);
    },
    state() {
      const shown = options.systemctl(["--user", "show", unit, "--property=ActiveState,MainPID"]);
      const property = (name: string) => new RegExp(`^${name}=(.*)$`, "m").exec(shown.stdout)?.[1]?.trim();
      const active = shown.code === 0 && ["active", "activating", "reloading"].includes(property("ActiveState") ?? "");
      const pid = Number(property("MainPID") ?? 0);
      return { installed: existsSync(file), loaded: active, pid: active && pid > 0 ? pid : null };
    },
    notes() {
      const linger = lingering(options);
      if (linger === true) return ["Lingering: on, so the service keeps running after you log out."];
      if (linger === false) {
        return [
          `Lingering: off, so the service stops when you log out. Fix: run \`sudo loginctl enable-linger ${options.user}\`.`,
        ];
      }
      return ["Lingering: unknown, because loginctl did not answer."];
    },
    installedEnvironment() {
      if (!existsSync(file)) return null;
      const env: Record<string, string> = {};
      for (const [, quoted] of readFileSync(file, "utf8").matchAll(/^Environment=("(?:[^"\\]|\\.)*")$/gm)) {
        const pair = unquoteSystemd(quoted!);
        const equals = pair.indexOf("=");
        if (equals > 0) env[pair.slice(0, equals)] = pair.slice(equals + 1);
      }
      return env;
    },
  };
}

/** Whether systemd keeps this user's services running after logout, or null when unknown. */
export function lingering(options: ServiceOptions): boolean | null {
  const result = options.loginctl(["show-user", options.user, "--property=Linger", "--value"]);
  if (result.code !== 0) return null;
  const value = result.stdout.trim();
  return value === "yes" ? true : value === "no" ? false : null;
}

function systemdUnit(options: ServiceOptions): string {
  const log = logPath(options);
  const exec = [...options.program, "serve"].map((arg) => quoteSystemd(arg).replaceAll("$", "$$$$")).join(" ");
  const env = Object.entries(serviceEnvironment(options)).map(
    ([name, value]) => `Environment=${quoteSystemd(`${name}=${value}`)}`,
  );
  return `[Unit]
Description=Staf personal agent host

[Service]
ExecStart=${exec}
${env.join("\n")}
WorkingDirectory=${percent(dirname(dirname(log)))}
Restart=always
RestartSec=5
KillMode=mixed
StandardOutput=append:${percent(log)}
StandardError=append:${percent(log)}

[Install]
WantedBy=default.target
`;
}

/** Quotes one value for a unit file, where `%` starts a specifier. */
function quoteSystemd(value: string): string {
  if (/[\n\r]/.test(value)) throw new CliError(`A service setting cannot contain a line break: ${JSON.stringify(value)}`);
  return `"${percent(value.replaceAll("\\", "\\\\").replaceAll('"', '\\"'))}"`;
}

function unquoteSystemd(quoted: string): string {
  return quoted.slice(1, -1).replaceAll("%%", "%").replace(/\\(.)/g, "$1");
}

function percent(value: string): string {
  return value.replaceAll("%", "%%");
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

import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { CliError } from "./cli/commands.ts";
import { isLoopbackHost, PASSWORD_FIRST, resolveAllowedHosts, resolveHost, resolvePaths } from "./config.ts";
import { adoptLegacyEnv, LEGACY, renameLegacyBinary, withLegacyScriptEnv } from "./legacy.ts";

/** Settings that `skishes serve` reads, copied into the service when they are set. */
const PASSED_ENV = [
  "SKISHES_HOME",
  "SKISHES_HOST",
  "SKISHES_PORT",
  "SKISHES_PUBLIC_URL",
  "SKISHES_ALLOWED_HOSTS",
  "SKISHES_ALLOW_UNSANDBOXED_SCRIPTS",
  "SKISHES_DISABLE_UPDATES",
  "SKISHES_UPDATE_BASE",
  "SKISHES_VOICE_PORT",
] as const;

/**
 * Set in the service's environment to the service manager's name. The updater installs an
 * update only under a service, because it exits and relies on the manager to start it again.
 */
export const SERVICE_ENV = "SKISHES_SERVICE";

interface CommandResult {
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
  /**
   * The label of a service that Staf installed before the rename. The commands use it while
   * only that service is installed, and `install` replaces it. Null when a label is set.
   */
  legacyLabel?: string | null;
  /**
   * Also writes each setting under its old `STAF_*` name, so that a Staf build that
   * `skishes update rollback` puts back reads the same settings. Set while a host moves from
   * a Staf service.
   */
  legacyNames?: boolean;
  /** The folder that holds the service file: ~/Library/LaunchAgents or ~/.config/systemd/user. */
  serviceDir: string;
  /** The command that runs Skishes, without the `serve` argument. */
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
    label: env.SKISHES_SERVICE_LABEL || (mac ? "dev.skishes.host" : "skishes"),
    legacyLabel: env.SKISHES_SERVICE_LABEL ? null : LEGACY.serviceLabel(platform),
    serviceDir: mac
      ? env.SKISHES_LAUNCH_AGENTS_DIR || join(homedir(), "Library", "LaunchAgents")
      : env.SKISHES_SYSTEMD_USER_DIR || join(configHome, "systemd", "user"),
    program: skishesProgram(),
    env,
    launchctl: runner(env.SKISHES_LAUNCHCTL || "/bin/launchctl"),
    systemctl: runner(env.SKISHES_SYSTEMCTL || "systemctl"),
    loginctl: runner(env.SKISHES_LOGINCTL || "loginctl"),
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

/** The compiled binary when Skishes runs as `dist/skishes`, or Bun and this checkout's entry point. */
function skishesProgram(): string[] {
  const compiled = Bun.main.startsWith("/$bunfs/");
  return compiled ? [process.execPath] : [process.execPath, join(import.meta.dir, "main.ts")];
}

function logPath(options: ServiceOptions): string {
  return join(resolve(resolvePaths(options.env).home), "logs", "skishes.log");
}

/** The environment that the service's `skishes serve` runs with. */
function serviceEnvironment(options: ServiceOptions): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of PASSED_ENV) {
    const value = options.env[name];
    if (value) env[name] = name === "SKISHES_HOME" ? resolve(value) : value;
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
  return options.legacyNames ? withLegacyScriptEnv(env) : env;
}

interface ServiceState {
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
  /** Stops the service and keeps its file. */
  stop(): void;
  /** Starts a stopped service from its file. */
  start(): void;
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
    "`skishes service` works on macOS (launchd) and Linux (systemd user services). On other systems, run " +
      "`skishes serve` with your own service manager.",
  );
}

export function serviceState(options: ServiceOptions): ServiceState {
  return serviceManager(installedOptions(options)).state();
}

/** The settings that the installed service runs with, or null when no service is installed. */
export function installedServiceEnvironment(options: ServiceOptions): Record<string, string> | null {
  return serviceManager(installedOptions(options)).installedEnvironment();
}

/** The options of the service under its old label, when only that one is installed. */
function legacyOptions(options: ServiceOptions): ServiceOptions | null {
  if (!options.legacyLabel || options.legacyLabel === options.label) return null;
  const legacy = { ...options, label: options.legacyLabel, legacyLabel: null };
  return serviceManager(legacy).state().installed ? legacy : null;
}

/** The options of the installed service: the old one while it is the only one installed. */
function installedOptions(options: ServiceOptions): ServiceOptions {
  const legacy = legacyOptions(options);
  return legacy && !serviceManager(options).state().installed ? legacy : options;
}

/** Writes the service file and starts the service, replacing any earlier copy. */
export function installService(given: ServiceOptions): string {
  // Staf's service runs the same host on the same port, so it stops before this one starts.
  // Its settings carry over unless this command sets them again.
  const legacy = legacyOptions(given);
  let options = given;
  if (legacy) {
    const old = serviceManager(legacy);
    const carried: Record<string, string> = {};
    for (const [name, value] of Object.entries(old.installedEnvironment() ?? {})) {
      const renamed = name.replace(/^STAF_/, "SKISHES_");
      if ((PASSED_ENV as readonly string[]).includes(renamed) && given.env[renamed] === undefined) carried[renamed] = value;
    }
    options = { ...given, env: { ...given.env, ...carried }, legacyNames: true };
    old.unload();
    rmSync(old.file, { force: true });
  }
  // Installing again keeps the old names in a service file that already has them.
  if (serviceManager(options).installedEnvironment()?.STAF_SERVICE !== undefined) options = { ...options, legacyNames: true };
  const manager = serviceManager(options);
  const log = logPath(options);
  mkdirSync(dirname(log), { recursive: true, mode: 0o700 });
  mkdirSync(options.serviceDir, { recursive: true });
  const temporary = `${manager.file}.tmp`;
  writeFileSync(temporary, manager.render());
  renameSync(temporary, manager.file);
  manager.load();

  return [
    `Installed the Skishes service "${options.label}". It starts at login and restarts if it stops.`,
    ...(legacy ? [`Removed the Staf service "${legacy.label}", which it replaces.`] : []),
    `Service file: ${manager.file}`,
    `Log: ${log}`,
    ...manager.notes(),
  ].join("\n");
}

/** Restarts the installed service, so that it runs the binary that is on disk now. */
export function restartService(given: ServiceOptions): string {
  const options = installedOptions(given);
  const manager = serviceManager(options);
  const state = manager.state();
  if (!state.installed || !state.loaded) {
    throw new CliError(`The Skishes service "${options.label}" is not running. Start it with \`skishes service install\`.`);
  }
  manager.restart();
  return `Restarted the Skishes service "${options.label}".`;
}

/** Stops the installed service and keeps its file, so that `start` or the next login or boot starts it again. */
export function stopService(given: ServiceOptions): string {
  const options = installedOptions(given);
  const manager = serviceManager(options);
  const state = manager.state();
  if (!state.installed) throw new CliError(`The Skishes service "${options.label}" is not installed.`);
  if (!state.loaded) return `The Skishes service "${options.label}" is already stopped.`;
  manager.stop();
  return `Stopped the Skishes service "${options.label}". Start it again with \`skishes service start\`. ` +
    `It also starts at the next ${options.platform === "darwin" ? "login" : "boot or login"}.`;
}

/** Starts the installed service from its file. */
export function startService(given: ServiceOptions): string {
  const options = installedOptions(given);
  const manager = serviceManager(options);
  const state = manager.state();
  if (!state.installed) throw new CliError(`The Skishes service "${options.label}" is not installed. Run \`skishes service install\`.`);
  if (state.loaded) return `The Skishes service "${options.label}" is already running.`;
  manager.start();
  return `Started the Skishes service "${options.label}".`;
}

/** Stops the service and deletes its file. */
export function uninstallService(given: ServiceOptions): string {
  const options = installedOptions(given);
  const manager = serviceManager(options);
  const before = manager.state();
  if (!before.installed && !before.loaded) return `The Skishes service "${options.label}" is not installed.`;
  manager.unload();
  rmSync(manager.file, { force: true });
  return `Removed the Skishes service "${options.label}".`;
}

export function serviceStatus(given: ServiceOptions): string {
  const options = installedOptions(given);
  const manager = serviceManager(options);
  const state = manager.state();
  if (!state.installed && !state.loaded) {
    return [`The Skishes service "${options.label}" is not installed. Run \`skishes service install\`.`, ...manager.notes()].join(
      "\n",
    );
  }
  const lines = [`Service: ${options.label}`, `Service file: ${state.installed ? manager.file : "missing"}`];
  if (options !== given) lines.push("This service was installed before Staf became Skishes. Run `staf service install` or `skishes service install` to replace it.");
  lines.push(`Running: ${runningText(manager.name, state)}`);
  const installed = manager.installedEnvironment();
  if (installed) adoptLegacyEnv(installed, options.platform);
  const log = logPath(installed ? { ...options, env: installed } : options);
  // Staf's service wrote logs/staf.log.
  lines.push(`Log: ${options === given ? log : join(dirname(log), `${LEGACY.command}.log`)}`, ...manager.notes());
  return lines.join("\n");
}

function runningText(manager: string, state: ServiceState): string {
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
    throw new CliError(`launchd did not stop the Skishes service "${options.label}". Try again in a moment.`);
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
    stop: unload,
    start() {
      const result = options.launchctl(["bootstrap", `gui/${options.uid}`, file]);
      if (result.code !== 0) {
        throw new CliError(`launchctl could not load ${file}: ${(result.stderr || result.stdout).trim()}`);
      }
    },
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
    stop() {
      systemctl("stop", unit);
    },
    start() {
      systemctl("start", unit);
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
Description=Skishes personal agent host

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

/**
 * Whether the host would refuse to start, because these settings allow remote access and nobody
 * has set a password. The service manager would otherwise restart it again and again. When the
 * database cannot be read, the host itself decides.
 */
function lacksPassword(env: Record<string, string | undefined>): boolean {
  if (isLoopbackHost(resolveHost(env)) && resolveAllowedHosts(env).every(isLoopbackHost)) return false;
  const { home, db } = resolvePaths(env);
  const path = [db, join(home, LEGACY.db)].find((file) => existsSync(file));
  if (!path) return true;
  try {
    const database = new Database(path, { readwrite: true, create: false });
    try {
      return !database.query("SELECT 1 FROM people WHERE password_hash IS NOT NULL").get();
    } finally {
      database.close();
    }
  } catch {
    return false;
  }
}

export async function service(args: string[], options = serviceOptions()): Promise<number> {
  const [action = "status"] = args;
  let output: string;
  switch (action) {
    case "install": {
      if (lacksPassword(options.env)) throw new CliError(`Skishes does not start with remote access and no password. ${PASSWORD_FIRST}`);
      // A compiled binary that is still named staf becomes skishes first.
      const binary = options.program.length === 1 ? renameLegacyBinary(options.program[0]!) : null;
      if (binary) options = { ...options, program: [binary.path] };
      output = installService(options);
      if (binary?.note) output = `${binary.note}\n${output}`;
      break;
    }
    case "uninstall":
      output = uninstallService(options);
      break;
    case "stop":
      output = stopService(options);
      break;
    case "start":
      output = startService(options);
      break;
    case "status":
      output = serviceStatus(options);
      break;
    default:
      throw new CliError(`Unknown service command "${action}". Use install, uninstall, start, stop, or status.`);
  }
  process.stdout.write(`${output}\n`);
  return 0;
}

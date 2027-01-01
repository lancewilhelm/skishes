import { realpathSync } from "node:fs";
import type { ShellPaths } from "./agent-shell.ts";
import { isFolder, type HostLimits } from "./host-places.ts";
import type { ConfinedPaths } from "./script-runner.ts";

/** Seatbelt rules that mark a run's processes (see run-scope.ts), added at the end of a profile. */
export interface SeatbeltMarks {
  rules: string;
  params: string[];
}

// Paths supplied by the host are bound as parameters, never interpolated as policy text.
// dyld-support is the OS profile for loading system executables and shared libraries.
const PROFILE = `
(version 1)
(deny default)
(import "dyld-support.sb")
(allow process-fork process-exec)
(allow signal (target self))
(allow sysctl-read (sysctl-name-prefix "hw.") (sysctl-name-prefix "machdep.")
  (sysctl-name "kern.osrelease" "kern.osversion" "kern.ostype" "kern.argmax" "kern.osproductversion"))
(allow file-read* file-map-executable
  (subpath "/bin" "/usr/bin" "/usr/lib" "/usr/share" "/System/Library"
    "/Applications/Xcode.app/Contents/Developer" "/Library/Developer/CommandLineTools")
  (literal (param "RUNTIME")
    "/dev/null" "/dev/zero" "/dev/urandom" "/dev/random" "/private/var/select/sh"))
(allow file-read-metadata (path-ancestors (param "WORKSPACE") (param "RUN")
  (param "RUNTIME") "/private/var/select/sh"
  "/Applications/Xcode.app/Contents/Developer" "/Library/Developer/CommandLineTools"))
(allow file-read* (subpath (param "RUN")))
(allow file-read* file-write* file-map-executable (subpath (param "WORKSPACE") (param "TEMP")))
(allow file-write-data (literal "/dev/null" "/dev/zero"))
(allow network-outbound (remote unix-socket (path-literal (param "SOCKET"))))
`;

/**
 * Stops a command from moving or deleting a folder that Skishes gave it, or a folder above one.
 * Otherwise it could put a link there, and the next command's rules would follow the link.
 */
function keepInPlace(params: readonly string[]): string {
  return `(deny file-write-unlink ${params.map((param) => `(path-ancestors ${param}) (literal ${param})`).join(" ")})\n`;
}

/** Where a script on macOS finds commands, after the run folder's `skishes`. */
export const MAC_SCRIPT_PATH = [
  "/Applications/Xcode.app/Contents/Developer/usr/bin",
  "/Library/Developer/CommandLineTools/usr/bin",
  "/usr/bin",
  "/bin",
];

/**
 * The command that runs a script under Apple's sandbox. The agent's read-only folders are added
 * as reads, with metadata for their parents so that the script can resolve their paths. Nothing
 * adds a write rule for them, so a writable folder inside one stays read-only for scripts.
 */
export function macSandboxCommand(paths: ConfinedPaths, script: string, marks?: SeatbeltMarks): string[] {
  const params: Record<string, string> = {
    WORKSPACE: paths.workspace,
    RUNTIME: paths.runtime,
    RUN: paths.run,
    TEMP: paths.temp,
    SOCKET: paths.socket,
  };
  const readable = paths.readable.map((folder, index) => {
    params[`R${index}`] = folder;
    return `(param "R${index}")`;
  });
  const reads = readable.length
    ? `(allow file-read-metadata (path-ancestors ${readable.join(" ")}))\n` +
      `(allow file-read* file-map-executable (subpath ${readable.join(" ")}))\n`
    : "";
  const bindings = Object.entries(params).flatMap(([key, value]) => ["-D", `${key}=${value}`]);
  return ["/usr/bin/sandbox-exec", ...bindings, ...(marks?.params ?? []), "-p", PROFILE + reads + keepInPlace(['(param "WORKSPACE")', '(param "TEMP")', ...readable]) + (marks?.rules ?? ""), "/bin/sh", "-c", script];
}

/**
 * The profile for an agent's own commands in Skishes' agent loop. Commands may read system
 * folders, Homebrew, and /etc, and may read and write their workspace, home folder, granted
 * folders, and the turn's temporary folder. The host user's files and Skishes' data are
 * absent. Network is a separate block, added only when the agent's network is on.
 */
const SHELL_PROFILE = `
(version 1)
(deny default)
(import "dyld-support.sb")
(allow process-fork process-exec)
(allow signal process-info* (target same-sandbox))
(allow sysctl-read)
(allow ipc-posix-sem ipc-posix-shm pseudo-tty)
(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo" "com.apple.system.notification_center"))
(allow file-read-metadata)
(allow file-read* file-map-executable
  (subpath "/bin" "/sbin" "/usr" "/opt" "/System" "/Library" "/private/etc" "/private/var/db/timezone"
    "/private/var/select" "/Applications/Xcode.app/Contents/Developer")
  (literal "/" "/dev/null" "/dev/zero" "/dev/urandom" "/dev/random" "/dev/tty" "/dev/dtracehelper"))
(allow file-write-data (literal "/dev/null" "/dev/zero" "/dev/tty" "/dev/dtracehelper"))
`;

/** The command that runs one of an agent's own commands under Apple's sandbox. */
export function macShellCommand(paths: ShellPaths, command: string, proxyPort?: number, marks?: SeatbeltMarks): string[] {
  const folders = [paths.workspace, paths.home, paths.temp, ...paths.writable];
  const names = folders.map((_, index) => `F${index}`);
  const policy =
    SHELL_PROFILE +
    `(allow file-read* file-write* file-map-executable (subpath ${names.map((name) => `(param "${name}")`).join(" ")}))\n` +
    (proxyPort === undefined ? "" :
      `(allow network-outbound (remote tcp "localhost:${proxyPort}"))\n` +
      `(allow mach-lookup (global-name "com.apple.trustd" "com.apple.trustd.agent" "com.apple.SecurityServer" "com.apple.TrustEvaluationAgent"))\n`);
  const readable = paths.readable.map((_, index) => `R${index}`);
  const policyWithReads = readable.length
    ? policy + `(allow file-read* file-map-executable (subpath ${readable.map((name) => `(param "${name}")`).join(" ")}))\n`
    : policy;
  const kept = keepInPlace([...names, ...readable].map((name) => `(param "${name}")`));
  const bindings = [
    ...folders.flatMap((folder, index) => ["-D", `${names[index]}=${folder}`]),
    ...paths.readable.flatMap((folder, index) => ["-D", `${readable[index]}=${folder}`]),
  ];
  return ["/usr/bin/sandbox-exec", ...bindings, ...(marks?.params ?? []), "-p", policyWithReads + kept + (marks?.rules ?? ""), "/bin/sh", "-c", command];
}

/**
 * The profile for a browser that reads pages or serves as an agent's computer. It may read the system, fonts, and
 * the browser's own app, and may read and write only its profile and its control folder, which holds its temporary
 * files. The host user's files and Skishes' data stay out of reach. Chromium's own sandbox cannot start inside
 * this one, so this profile also limits the processes that show the pages.
 */
const BROWSER_PROFILE = `
(version 1)
(deny default)
(import "dyld-support.sb")
(allow process-fork process-exec)
(allow signal process-info* (target same-sandbox))
(allow sysctl-read)
(allow ipc-posix-sem ipc-posix-shm)
(allow iokit-get-properties)
(allow iokit-open (iokit-registry-entry-class "IOSurfaceRootUserClient") (iokit-registry-entry-class "RootDomainUserClient"))
(allow mach-register (global-name-prefix "com.google.Chrome.") (global-name-prefix "com.google.chrome.") (global-name-prefix "org.chromium.Chromium."))
(allow mach-lookup
  (global-name-prefix "com.google.Chrome.") (global-name-prefix "com.google.chrome.") (global-name-prefix "org.chromium.Chromium.")
  (global-name "com.apple.system.opendirectoryd.libinfo" "com.apple.system.notification_center" "com.apple.system.logger" "com.apple.logd"
    "com.apple.CoreServices.coreservicesd" "com.apple.coreservices.launchservicesd" "com.apple.lsd.mapdb"
    "com.apple.fonts" "com.apple.FontObjectsServer" "com.apple.windowserver.active" "com.apple.CARenderServer"
    "com.apple.SystemConfiguration.configd" "com.apple.PowerManagement.control"
    "com.apple.trustd" "com.apple.trustd.agent"))
(allow file-read-metadata)
(allow file-read* file-map-executable
  (subpath "/bin" "/usr/bin" "/usr/lib" "/usr/share" "/System" "/Library/Fonts" "/Library/ColorSync"
    "/private/etc/ssl" "/private/var/db/timezone" "/private/var/select"
    "/Applications/Google Chrome.app" "/Applications/Chromium.app")
  (literal "/" "/dev/null" "/dev/zero" "/dev/urandom" "/dev/random" "/private/etc/hosts" "/private/etc/localtime"))
(allow file-write-data (literal "/dev/null" "/dev/zero"))
(deny file-read* file-write* file-map-executable (subpath (param "USER_HOME") (param "SKISHES_HOME")))
(allow file-read-metadata (path-ancestors (param "PROFILE") (param "CONTROL") (param "RUNTIME") (param "CHROMIUM") (param "CHROMIUM_REAL")))
(allow file-read* file-map-executable (literal (param "RUNTIME") (param "CHROMIUM") (param "CHROMIUM_REAL")))
(allow file-read* file-write* file-map-executable (subpath (param "PROFILE") (param "CONTROL")))
(allow network-bind network-inbound (local unix-socket (subpath (param "CONTROL"))))
(allow network-outbound (remote unix-socket (subpath (param "CONTROL"))))
`;

export interface MacBrowserPaths {
  /** The browser's program, such as the one in /Applications/Google Chrome.app. */
  chromium: string;
  /** The folder that keeps the browser's profile and downloads. */
  profile: string;
  /** The worker's temporary folder, with the host's socket in it. */
  control: string;
  /** Bun or the Skishes binary, which runs the worker. */
  runtime: string;
  userHome: string;
  skishesHome: string;
  /** The loopback port of the proxy, the browser's only way to the network. */
  proxyPort: number;
  /** The loopback port where the browser takes commands from its worker. */
  devtoolsPort: number;
}

/** The command that runs a browser and its worker under Apple's sandbox. */
export function macBrowserCommand(paths: MacBrowserPaths, command: string[]): string[] {
  const chromiumReal = realPath(paths.chromium);
  const params: Record<string, string> = {
    PROFILE: paths.profile,
    CONTROL: paths.control,
    RUNTIME: paths.runtime,
    CHROMIUM: paths.chromium,
    CHROMIUM_REAL: chromiumReal,
    USER_HOME: realPath(paths.userHome),
    SKISHES_HOME: realPath(paths.skishesHome),
  };
  // An app outside /Applications also needs its frameworks and helpers.
  const app = /^.*?\.app(?=\/)/.exec(chromiumReal)?.[0];
  if (app) params.APP = app;
  const policy =
    BROWSER_PROFILE +
    (app ? `(allow file-read* file-map-executable (subpath (param "APP")))\n` : "") +
    `(allow network-outbound (remote tcp "localhost:${paths.proxyPort}") (remote tcp "localhost:${paths.devtoolsPort}"))\n` +
    `(allow network-bind network-inbound (local tcp "localhost:${paths.devtoolsPort}"))\n` +
    NO_APPS_RULES +
    keepInPlace(['(param "PROFILE")', '(param "CONTROL")']);
  return ["/usr/bin/sandbox-exec", ...Object.entries(params).flatMap(([key, value]) => ["-D", `${key}=${value}`]), "-p", policy, ...command];
}

/** Seatbelt checks real paths, and a path that does not exist yet has no other name. */
function realPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/**
 * A profile for an agent with host access: everything that the host user may do, minus the
 * limits that follow it. Tools that start their own sandbox, such as Homebrew's build sandbox, fail
 * inside it, because macOS does not nest them, and so does sudo, because macOS starts no
 * privileged program in a sandbox. `ps` is one too, so it runs outside. It only lists processes.
 */
const HOST_PROFILE = `
(version 1)
(allow default)
(allow process-exec (with no-sandbox) (literal "/bin/ps"))
`;

const OFFLINE_RULES = `
(deny network-outbound (remote ip))
(deny network-inbound (local ip))
(deny network-bind (local ip))
`;

/** launchd, Apple events, and other apps start programs outside this sandbox. */
const NO_APPS_RULES = `
(deny appleevent-send)
(deny lsopen)
(deny job-creation)
`;

// The sockets belong to the SSH agent, which signs with the keys that the Keychain opened for it.
const NO_KEYCHAIN_RULES = `
(deny mach-lookup (global-name "com.apple.SecurityServer" "com.apple.securityd.xpc" "com.apple.secd"))
(deny network-outbound (remote unix-socket (path-regex #"^/private/(tmp|var/run)/com\\.apple\\.launchd\\.")))
`;

/** The command that runs a host command in a sandbox on macOS, without network, with limits, or both. */
export function macHostCommand(command: string, options: { network: boolean; limits?: HostLimits | null }, marks?: SeatbeltMarks): string[] {
  const params: string[] = [];
  const bind = (path: string) => {
    params.push("-D", `P${params.length / 2}=${path}`);
    return `(param "P${params.length / 2 - 1}")`;
  };
  let policy = HOST_PROFILE + (options.network ? "" : OFFLINE_RULES);
  const { limits } = options;
  if (limits) {
    if (limits.apps) policy += NO_APPS_RULES;
    if (limits.keychain) policy += NO_KEYCHAIN_RULES;
    for (const path of limits.readOnly) policy += `(deny file-write* (subpath ${bind(path)}))\n`;
    if (limits.home) {
      // Seatbelt's expressions do not know the \x codes that RegExp.escape writes.
      const home = limits.home.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
      policy += `(deny file-write* (regex ${JSON.stringify(`^${home}/\\.`)}))\n`;
    }
    // The last matching rule wins, so each open folder comes after the blocked one around it.
    // A read-only one gets no write rule, so the blocked one's rule still stops every change.
    const rules = [
      ...limits.blocked.map((path) => ({ path, open: null })),
      ...limits.open.map((item) => ({ path: item.path, open: item })),
    ].sort((a, b) => a.path.length - b.path.length);
    for (const { path, open } of rules) {
      const param = bind(path);
      if (open) {
        policy +=
          `(allow file-read-metadata (path-ancestors ${param}))\n` +
          `(allow file-read* file-map-executable (subpath ${param}))\n` +
          (open.write ? `(allow file-write* (subpath ${param}))\n(allow network-outbound (remote unix-socket (subpath ${param})))\n` : "") +
          // Programs save a file by replacing it, so only a folder stays in place.
          (open.write && isFolder(path) ? keepInPlace([param]) : "");
      } else {
        // Renaming a folder above a blocked one would move it out from under its rule.
        policy +=
          `(deny file-read* file-write* file-map-executable (subpath ${param}))\n` +
          `(deny network-outbound (remote unix-socket (subpath ${param})))\n` +
          `(deny file-write-unlink (path-ancestors ${param}))\n`;
      }
    }
  }
  return ["/usr/bin/sandbox-exec", ...params, ...(marks?.params ?? []), "-p", policy + (marks?.rules ?? ""), "/bin/sh", "-c", command];
}

import type { ShellPaths } from "./agent-shell.ts";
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
  return ["/usr/bin/sandbox-exec", ...bindings, ...(marks?.params ?? []), "-p", PROFILE + reads + (marks?.rules ?? ""), "/bin/sh", "-c", script];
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
  const bindings = [
    ...folders.flatMap((folder, index) => ["-D", `${names[index]}=${folder}`]),
    ...paths.readable.flatMap((folder, index) => ["-D", `${readable[index]}=${folder}`]),
  ];
  return ["/usr/bin/sandbox-exec", ...bindings, ...(marks?.params ?? []), "-p", policyWithReads + (marks?.rules ?? ""), "/bin/sh", "-c", command];
}

/**
 * A profile for an agent with host access whose network is off: everything that the host user
 * may do, except network connections other than local sockets. Tools that start their own
 * sandbox, such as Homebrew's build sandbox, fail inside it, because macOS does not nest them.
 */
const HOST_OFFLINE_PROFILE = `
(version 1)
(allow default)
(deny network-outbound (remote ip))
(deny network-inbound (local ip))
(deny network-bind (local ip))
`;

/** The command that runs a host command without network on macOS. */
export function macHostOfflineCommand(command: string, marks?: SeatbeltMarks): string[] {
  return ["/usr/bin/sandbox-exec", ...(marks?.params ?? []), "-p", HOST_OFFLINE_PROFILE + (marks?.rules ?? ""), "/bin/sh", "-c", command];
}

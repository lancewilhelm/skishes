import type { ConfinedPaths } from "./script-runner.ts";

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

/** Where a script on macOS finds commands, after the run folder's `staf`. */
export const MAC_SCRIPT_PATH = [
  "/Applications/Xcode.app/Contents/Developer/usr/bin",
  "/Library/Developer/CommandLineTools/usr/bin",
  "/usr/bin",
  "/bin",
];

/** The command that runs a script under Apple's sandbox. */
export function macSandboxCommand(paths: ConfinedPaths, script: string): string[] {
  const params = {
    WORKSPACE: paths.workspace,
    RUNTIME: paths.runtime,
    RUN: paths.run,
    TEMP: paths.temp,
    SOCKET: paths.socket,
  };
  const bindings = Object.entries(params).flatMap(([key, value]) => ["-D", `${key}=${value}`]);
  return ["/usr/bin/sandbox-exec", ...bindings, "-p", PROFILE, "/bin/sh", "-c", script];
}

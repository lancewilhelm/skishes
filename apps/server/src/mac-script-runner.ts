import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { McpServer } from "./mcp/server.ts";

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

type HandleMessage = McpServer["handleMessage"];

// The production binary contains its own CLI. In development, give the sandbox
// a standalone tool client so it never needs permission to read the checkout.
let developmentClient: string | undefined;
async function writeDevelopmentClient(runDir: string) {
  if (!developmentClient) {
    const build = await Bun.build({
      entrypoints: [join(import.meta.dir, "mcp", "tool-cli.ts")],
      target: "bun",
    });
    if (!build.success || !build.outputs[0]) throw new Error("Could not build the scheduled tool client.");
    developmentClient = await build.outputs[0].text();
  }
  const path = join(runDir, "tool.js");
  writeFileSync(path, developmentClient, { mode: 0o600 });
  return path;
}

export async function startMacScriptRunner(input: {
  workspace: string;
  stafHome: string;
  personId: string;
  agentId: string;
  script: string;
  token: string;
  handleMessage: HandleMessage;
}) {
  const workspace = join(
    realpathSync(input.stafHome), "people", input.personId, "agents", input.agentId, "workspace",
  );
  if (realpathSync(input.workspace) !== workspace) {
    throw new Error("The scheduled workspace must be a directory inside this agent's folder.");
  }

  // macOS has a short Unix socket path limit. Keep the broker and its shim outside
  // the writable workspace, with a fresh socket and token for each running job.
  const runDir = mkdtempSync("/private/tmp/staf-job-");
  let server: ReturnType<typeof Bun.serve> | undefined;
  const close = async () => {
    try {
      await server?.stop(true);
    } finally {
      rmSync(runDir, { recursive: true, force: true });
    }
  };
  try {
    const temp = join(runDir, "tmp");
    mkdirSync(temp, { mode: 0o700 });
    const socket = join(runDir, "tools.sock");
    const runtime = realpathSync(process.execPath);
    const compiled = Bun.main.startsWith("/$bunfs/");
    const cli = compiled ? "" : await writeDevelopmentClient(runDir);
    const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
    const command = compiled ? quote(runtime) : `${quote(runtime)} ${quote(cli)}`;
    writeFileSync(join(runDir, "staf"), `#!/bin/sh\nexec ${command} "$@"\n`, { mode: 0o700 });

    server = Bun.serve({
      unix: socket,
      development: false,
      maxRequestBodySize: 256 * 1024,
      async fetch(req) {
        if (req.method !== "POST" || new URL(req.url).pathname !== "/api/mcp") {
          return new Response(null, { status: 404 });
        }
        if (req.headers.get("authorization") !== `Bearer ${input.token}`) {
          return new Response(null, { status: 401 });
        }
        try {
          const reply = await input.handleMessage(input.token, await req.json());
          return reply === null ? new Response(null, { status: 202 }) : Response.json(reply);
        } catch {
          return Response.json({ error: "The script tool request failed." }, { status: 400 });
        }
      },
    });
    const params = { WORKSPACE: workspace, RUNTIME: runtime, RUN: runDir, TEMP: temp, SOCKET: socket };
    const bindings = Object.entries(params).flatMap(([key, value]) => ["-D", `${key}=${value}`]);
    return {
      command: ["/usr/bin/sandbox-exec", ...bindings, "-p", PROFILE, "/bin/sh", "-c", input.script],
      env: {
        HOME: workspace,
        TMPDIR: temp,
        PATH: [
          runDir, "/Applications/Xcode.app/Contents/Developer/usr/bin",
          "/Library/Developer/CommandLineTools/usr/bin", "/usr/bin", "/bin",
        ].join(":"),
        STAF_TOOL_SOCKET: socket,
        STAF_RUN_TOKEN: input.token,
      },
      close,
    };
  } catch (error) {
    // No process has started and the broker is the last resource acquired.
    await close();
    throw error;
  }
}

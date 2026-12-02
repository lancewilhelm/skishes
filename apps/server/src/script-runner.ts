import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bubblewrapCommand, LINUX_SCRIPT_PATH, probeBubblewrap, type BubblewrapProbe } from "./linux-script-runner.ts";
import { MAC_SCRIPT_PATH, macSandboxCommand } from "./mac-script-runner.ts";
import type { McpServer } from "./mcp/server.ts";

/**
 * How the host runs a scheduled task's script. macOS confines it with Apple's sandbox, and
 * Linux with bubblewrap. Where neither works, a script would run with the host user's full
 * access, so it runs only when the host owner sets STAF_ALLOW_UNSANDBOXED_SCRIPTS=1.
 */
export type ScriptRunner =
  | { kind: "mac-sandbox" }
  | { kind: "bubblewrap"; bwrap: string }
  | { kind: "unsandboxed" }
  | { kind: "refused"; reason: string };

export type ConfinedRunner = Extract<ScriptRunner, { kind: "mac-sandbox" | "bubblewrap" }>;

const OPT_IN =
  "To run scripts with your user account's full access instead, start Staf with " +
  "STAF_ALLOW_UNSANDBOXED_SCRIPTS=1. Tasks without a script still run.";

export function resolveScriptRunner(
  platform: string = process.platform,
  env: Record<string, string | undefined> = process.env,
  probe: (env: Record<string, string | undefined>) => BubblewrapProbe = probeBubblewrap,
): ScriptRunner {
  if (platform === "darwin") return { kind: "mac-sandbox" };
  const optedIn = env.STAF_ALLOW_UNSANDBOXED_SCRIPTS === "1";
  if (platform === "linux") {
    const bubblewrap = probe(env);
    if (bubblewrap.ok) return { kind: "bubblewrap", bwrap: bubblewrap.bwrap };
    if (optedIn) return { kind: "unsandboxed" };
    return {
      kind: "refused",
      reason:
        `Staf confines scheduled scripts on Linux with bubblewrap, but ${bubblewrap.reason}, so it did not ` +
        "run this script. Install bubblewrap (for example `sudo pacman -S bubblewrap` or " +
        `\`sudo apt install bubblewrap\`) and restart Staf. ${OPT_IN}`,
    };
  }
  if (optedIn) return { kind: "unsandboxed" };
  return {
    kind: "refused",
    reason: `Staf can confine scheduled scripts only on macOS and Linux, so it did not run this script. ${OPT_IN}`,
  };
}

/** The host paths that a confined script may use. Each sandbox exposes them at the same paths. */
export interface ConfinedPaths {
  /** The agent's workspace: the script's working directory, home, and only writable folder. */
  workspace: string;
  /** The Bun runtime or the compiled Staf binary, which runs `staf tool`. */
  runtime: string;
  /** A private folder for this run that holds the tool socket and the `staf` shim. */
  run: string;
  /** A private, writable temporary folder for this run. */
  temp: string;
  /** The Unix socket that answers `staf tool` calls for this run. */
  socket: string;
}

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

/**
 * Prepares one confined script run: a private run folder, a tool socket that accepts only
 * this run's token, and the command and environment that start the script in the sandbox.
 * `close` stops the socket and deletes the run folder.
 */
export async function startConfinedScript(
  runner: ConfinedRunner,
  input: {
    workspace: string;
    stafHome: string;
    personId: string;
    agentId: string;
    script: string;
    token: string;
    handleMessage: HandleMessage;
  },
) {
  const workspace = join(
    realpathSync(input.stafHome), "people", input.personId, "agents", input.agentId, "workspace",
  );
  if (realpathSync(input.workspace) !== workspace) {
    throw new Error("The scheduled workspace must be a directory inside this agent's folder.");
  }

  // macOS has a short Unix socket path limit. Keep the broker and its shim outside
  // the writable workspace, with a fresh socket and token for each running job.
  const runDir = mkdtempSync(runner.kind === "mac-sandbox" ? "/private/tmp/staf-job-" : "/tmp/staf-job-");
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
    const paths: ConfinedPaths = { workspace, runtime, run: runDir, temp, socket };
    const mac = runner.kind === "mac-sandbox";
    return {
      command: mac ? macSandboxCommand(paths, input.script) : bubblewrapCommand(runner.bwrap, paths, input.script),
      env: {
        HOME: workspace,
        TMPDIR: temp,
        PATH: [runDir, ...(mac ? MAC_SCRIPT_PATH : LINUX_SCRIPT_PATH)].join(":"),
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

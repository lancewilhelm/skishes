import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { LEGACY, withLegacyScriptEnv } from "./legacy.ts";
import { join } from "node:path";
import { bubblewrapCommand, LINUX_SCRIPT_PATH, probeBubblewrap, type BubblewrapProbe } from "./linux-script-runner.ts";
import { MAC_SCRIPT_PATH, macSandboxCommand, type SeatbeltMarks } from "./mac-script-runner.ts";
import type { McpServer } from "./mcp/server.ts";

/**
 * How the host runs a scheduled task's script. macOS confines it with Apple's sandbox, and
 * Linux with bubblewrap. Where neither works, a script would run with the host user's full
 * access, so it runs only when the host owner sets SKISHES_ALLOW_UNSANDBOXED_SCRIPTS=1.
 */
export type ScriptRunner =
  | { kind: "mac-sandbox" }
  | { kind: "bubblewrap"; bwrap: string }
  | { kind: "unsandboxed" }
  | { kind: "refused"; reason: string };

type ConfinedRunner = Extract<ScriptRunner, { kind: "mac-sandbox" | "bubblewrap" }>;

const OPT_IN =
  "To run scripts with your user account's full access instead, start Skishes with " +
  "SKISHES_ALLOW_UNSANDBOXED_SCRIPTS=1. Tasks without a script still run.";

export function resolveScriptRunner(
  platform: string = process.platform,
  env: Record<string, string | undefined> = process.env,
  probe: (env: Record<string, string | undefined>) => BubblewrapProbe = probeBubblewrap,
): ScriptRunner {
  if (platform === "darwin") return { kind: "mac-sandbox" };
  const optedIn = env.SKISHES_ALLOW_UNSANDBOXED_SCRIPTS === "1";
  if (platform === "linux") {
    const bubblewrap = probe(env);
    if (bubblewrap.ok) return { kind: "bubblewrap", bwrap: bubblewrap.bwrap };
    if (optedIn) return { kind: "unsandboxed" };
    return {
      kind: "refused",
      reason:
        `Skishes confines scheduled scripts on Linux with bubblewrap, but ${bubblewrap.reason}, so it did not ` +
        "run this script. Install bubblewrap (for example `sudo pacman -S bubblewrap` or " +
        `\`sudo apt install bubblewrap\`) and restart Skishes. ${OPT_IN}`,
    };
  }
  if (optedIn) return { kind: "unsandboxed" };
  return {
    kind: "refused",
    reason: `Skishes can confine scheduled scripts only on macOS and Linux, so it did not run this script. ${OPT_IN}`,
  };
}

/** The host paths that a confined script may use. Each sandbox exposes them at the same paths. */
export interface ConfinedPaths {
  /** The agent's workspace: the script's working directory, home, and only writable folder. */
  workspace: string;
  /** The Bun runtime or the compiled Skishes binary, which runs `skishes tool`. */
  runtime: string;
  /** A private folder for this run that holds the tool socket and the `skishes` shim. */
  run: string;
  /** A private, writable temporary folder for this run. */
  temp: string;
  /** The Unix socket that answers `skishes tool` calls for this run. */
  socket: string;
  /** The agent's read-only folders, which the script may read but not change. */
  readable: string[];
}

type HandleMessage = McpServer["handleMessage"];

/** Bundles one entry point into a single script, for a sandbox that cannot read the checkout. */
export async function bundle(entry: string, failure: string): Promise<string> {
  const build = await Bun.build({ entrypoints: [entry], target: "bun" });
  if (!build.success || !build.outputs[0]) throw new Error(failure);
  return build.outputs[0].text();
}

// The production binary contains its own CLI. In development, give the sandbox
// a standalone tool client so it never needs permission to read the checkout.
let developmentClient: string | undefined;
async function writeDevelopmentClient(runDir: string) {
  developmentClient ??= await bundle(join(import.meta.dir, "mcp", "tool-cli.ts"), "Could not build the scheduled tool client.");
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
    skishesHome: string;
    personId: string;
    agentId: string;
    script: string;
    /** The agent's read-only grants. Scripts get no writable grants. */
    readOnlyFolders: readonly string[];
    token: string;
    handleMessage: HandleMessage;
    /** Rules that mark the script's processes on macOS, so that Skishes can stop each one. */
    marks?: SeatbeltMarks;
  },
) {
  const workspace = join(
    realpathSync(input.skishesHome), "people", input.personId, "agents", input.agentId, "workspace",
  );
  if (realpathSync(input.workspace) !== workspace) {
    throw new Error("The scheduled workspace must be a directory inside this agent's folder.");
  }

  // macOS has a short Unix socket path limit. Keep the broker and its shim outside
  // the writable workspace, with a fresh socket and token for each running job.
  const runDir = mkdtempSync(runner.kind === "mac-sandbox" ? "/private/tmp/skishes-job-" : "/tmp/skishes-job-");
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
    // Scripts written before the rename call the command by its old name, staf.
    for (const name of ["skishes", LEGACY.command]) {
      writeFileSync(join(runDir, name), `#!/bin/sh\nexec ${command} "$@"\n`, { mode: 0o700 });
    }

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
    const paths: ConfinedPaths = { workspace, runtime, run: runDir, temp, socket, readable: existingFolders(input.readOnlyFolders) };
    const mac = runner.kind === "mac-sandbox";
    return {
      command: mac ? macSandboxCommand(paths, input.script, input.marks) : bubblewrapCommand(runner.bwrap, paths, input.script),
      env: withLegacyScriptEnv({
        HOME: workspace,
        TMPDIR: temp,
        PATH: [runDir, ...(mac ? MAC_SCRIPT_PATH : LINUX_SCRIPT_PATH)].join(":"),
        SKISHES_TOOL_SOCKET: socket,
        SKISHES_RUN_TOKEN: input.token,
      }),
      close,
    };
  } catch (error) {
    // No process has started and the broker is the last resource acquired.
    await close();
    throw error;
  }
}

/**
 * The read-only folders that still exist, as real paths. The agent does not load while a granted
 * folder is missing, but a disk can go away after that. The script then runs without that
 * folder, so it fails to read it as it would any missing path.
 */
function existingFolders(folders: readonly string[]): string[] {
  return folders.flatMap((folder) => {
    try {
      return statSync(folder).isDirectory() ? [realpathSync(folder)] : [];
    } catch {
      return [];
    }
  });
}

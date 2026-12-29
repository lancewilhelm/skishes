#!/usr/bin/env bun
import { mkdirSync } from "node:fs";
import web from "../../web/index.html";
import { createApp } from "./app.ts";
import { captureConsole, HostLog } from "./host-log.ts";
import { HostLock, HostLockedError } from "./host-lock.ts";
import { ask, auth, chat, CliError, login, memory, status, threads } from "./cli/commands.ts";
import { BUILD, versionText } from "./build.ts";
import { resolveHost, resolvePaths, resolvePort } from "./config.ts";
import { doctor } from "./doctor.ts";
import { runToolCli } from "./mcp/tool-cli.ts";
import { update } from "./cli/update.ts";
import { backup } from "./cli/backup.ts";
import { service } from "./service.ts";
import { adoptLegacyEnv, migrateLegacyData } from "./legacy.ts";

// Settings with the old STAF_ names still apply. This runs before anything reads them.
adoptLegacyEnv();

const HELP = `${versionText()}: a personal agent host

Usage:
  skishes serve                 Run the host and the web app
  skishes service [install|uninstall|start|stop|status]
                             Keep the host running with launchd (macOS) or systemd (Linux)
  skishes backup create [--out <file>] [--include-credentials] [--include-agent-homes]
                             Back up the data folder of a stopped host into a tar file
  skishes backup verify <file>  Check a backup against its manifest without changing anything
  skishes backup restore <file> [--home <empty folder>]
                             Restore a backup into a new folder that starts inactive
  skishes backup activate       Let a restored copy run its scheduled tasks, bots, and push
  skishes backup prune --keep <number> [--dry-run]
                             Delete all but the newest database backups that updates made
  skishes update [status|check|apply|rollback] [--channel dev|stable]
                             Check for a new build, install it and restart, or go back to
                             the previous build (the host owner turns updates on in Settings)
  skishes doctor                Check the service, remote access, providers, and script sandbox
  skishes computer install      Install the optional agent computer packages on a Linux host
  skishes ask "question"        Ask one question and print the answer
                             --agent <id>     pick an agent
                             --harness <id>   choose a provider shown by skishes status
                             --model <id>     use another model
                             --effort <level> reasoning level, such as low or high
                             --fast, --no-fast  turn fast mode on or off (it costs more)
                             --thread <id>    continue a conversation
  skishes chat [thread-id]      Chat in the terminal (takes the same options, except --thread)
  skishes threads               List conversations
  skishes memory [list|add|...] View and edit an agent's saved memory and proposals
  skishes status                Show whether the host and providers are ready
  skishes auth [whoami|login|logout]  Sign the CLI in or out when household sign-in is enabled
  skishes login chatgpt         Sign Skishes' agent loop in to ChatGPT
  skishes tool <name> [json]    Call an enabled Skishes tool (used by scheduled workspace scripts)

Environment:
  SKISHES_HOME           Data folder (default ~/.skishes)
  SKISHES_HOST           Listen address (default 127.0.0.1; non-loopback requires a password)
  SKISHES_PORT           Port for the host (default 4280)
  SKISHES_PUBLIC_URL     External HTTPS address (for example https://mac.tail123.ts.net; requires a password)
  SKISHES_ALLOWED_HOSTS  Extra comma-separated Host hostnames accepted behind a proxy (requires a password)
  SKISHES_URL            Address that CLI commands use to reach the host
  SKISHES_HARNESS        Run every thread on one provider, for example "fake" for offline work
  SKISHES_ALLOW_UNSANDBOXED_SCRIPTS
                      Set to 1 to run scheduled scripts with your user account's access
                      when the platform has no working script sandbox
  SKISHES_GOOGLE_API_BASE
                      Send Google sign-in and API calls to this address instead of Google,
                      for testing against a fake Google server
  SKISHES_DISABLE_UPDATES
                      Set to 1 to turn the updater off, even when checks are on in Settings
  SKISHES_VOICE_PORT     Optional port of the local speech process on 127.0.0.1
  SKISHES_UPDATE_BASE    Read releases from this address instead of GitHub, for testing
                      against a fake release server
  SKISHES_DISCORD_API_BASE, SKISHES_SLACK_API_BASE
                      Send Discord or Slack bot traffic to this address instead, for testing
                      against a fake Discord or Slack server
`;

/** How long `skishes serve` waits for another host on the same data folder to stop. */
const HOST_LOCK_WAIT_MS = 5_000;

async function serve(): Promise<number> {
  const moved = migrateLegacyData(process.env);
  const paths = resolvePaths();
  mkdirSync(paths.home, { recursive: true, mode: 0o700 });
  const hostLock = await HostLock.acquire(paths.home, {
    waitMs: HOST_LOCK_WAIT_MS,
    onWait: (error) => process.stdout.write(
      `${error.holder} Waiting up to ${HOST_LOCK_WAIT_MS / 1000} seconds for it to stop…\n`,
    ),
  }).catch((error: unknown) => {
    // The running host's owner reads this under Settings → Logs. Appending one line is the only
    // write that a refused host makes to the data folder.
    if (error instanceof HostLockedError) {
      new HostLog(paths.home).record("warn", "host", `A second Skishes process (${process.pid}) tried to start on this data folder and stopped.`);
    }
    throw error;
  });
  const app = createApp({
    hostLock,
    paths,
    hostname: resolveHost(),
    port: resolvePort(),
    harnessOverride: process.env.SKISHES_HARNESS ?? null,
    googleApiBase: process.env.SKISHES_GOOGLE_API_BASE ?? null,
    exaTestEndpoint: process.env.SKISHES_EXA_TEST_ENDPOINT || undefined,
    discordApiBase: process.env.SKISHES_DISCORD_API_BASE ?? null,
    slackApiBase: process.env.SKISHES_SLACK_API_BASE ?? null,
    web,
    development: process.env.NODE_ENV !== "production",
  });
  // A stop request after this point runs a clean shutdown. The handlers are in place before
  // the "running" line, so whoever waits for that line can stop the host cleanly.
  let stopping = false;
  const shutdown = async () => {
    if (stopping) process.exit(1);
    stopping = true;
    process.stdout.write("Stopping Skishes…\n");
    app.log.record("info", "host", "Skishes is stopping.");
    await app.stop();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  captureConsole(app.log);
  for (const line of moved) app.log.record("info", "host", line);
  app.log.record("info", "host", `${versionText()} started at ${app.url}`);
  process.stdout.write(`Skishes is running at ${app.url}\n`);
  if (app.publicUrl) {
    process.stdout.write(`Public URL: ${app.publicUrl}\n`);
  }

  return new Promise<number>(() => {});
}

/** The commands that take the rest of the arguments. */
const COMMANDS: Record<string, (args: string[]) => Promise<number>> = {
  serve: () => serve(),
  service: (args) => service(args),
  update,
  backup,
  doctor: () => doctor(),
  ask,
  chat,
  threads: () => threads(),
  memory,
  status: () => status(),
  auth,
  login,
  tool: runToolCli,
};

async function main(argv: string[]): Promise<number> {
  const [command, ...args] = argv;
  if (command !== undefined && Object.hasOwn(COMMANDS, command)) return COMMANDS[command]!(args);
  switch (command) {
    case "__computer-worker":
      return (await import("./computers/worker.ts")).runComputerWorker(args);
    case "computer":
      if (args.length !== 1 || args[0] !== "install") throw new Error("Run skishes computer install on the Linux host.");
      await (await import("./computers/install.ts")).installComputerPackages({ interactive: true });
      process.stdout.write("Agent computer packages are installed.\n");
      return 0;
    case "__search-worker":
      return (await import("./search-worker.ts")).runSearchWorker();
    case "__page-text":
      return (await import("./web/page-text.ts")).runPageText(args);
    case "__page-browser":
      return (await import("./web/page-browser-worker.ts")).runPageBrowser(args);
    case "__command-relay":
      return (await import("./command-relay.ts")).runCommandRelay(args);
    case "version":
    case "--version":
      // `--json` is what the updater reads from a downloaded build before it installs it.
      process.stdout.write(args.includes("--json") ? `${JSON.stringify(BUILD)}\n` : `${versionText()}\n`);
      return 0;
    case undefined:
    case "help":
    case "--help":
    case "-h":
      process.stdout.write(HELP);
      return 0;
    default:
      process.stderr.write(`Unknown command "${command}".\n\n${HELP}`);
      return 2;
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (error: unknown) => {
    const message = error instanceof CliError || error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n`);
    process.exit(1);
  },
);

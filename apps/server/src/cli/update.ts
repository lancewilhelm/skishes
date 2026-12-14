import { parseArgs } from "node:util";
import { isReleaseChannel, SkishesApiError, SkishesClient, type UpdateStatus } from "@skishes/protocol";
import { BUILD, versionText } from "../build.ts";
import { resolvePaths } from "../config.ts";
import { restartService, serviceOptions } from "../service.ts";
import { rollback, UpdateError } from "../updater.ts";
import { CliError, connect } from "./commands.ts";

const USAGE = "Usage: skishes update [status|check|apply|rollback] [--channel dev|stable] [--allow-older]";

const PHASES: Record<string, string> = {
  checking: "Reading the release",
  downloading: "Downloading",
  "backing-up": "Backing up the database",
  verifying: "Checking the new build",
  installing: "Installing",
  restarting: "Restarting Skishes",
};

/** `skishes update`: status, check, and apply go through the running host. Rollback works on this binary. */
export async function update(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { channel: { type: "string" }, "allow-older": { type: "boolean", default: false } },
  });
  const [action = "status", ...extra] = positionals;
  if (extra.length > 0) throw new CliError(USAGE);
  if (values.channel !== undefined && !isReleaseChannel(values.channel)) {
    throw new CliError("--channel must be dev or stable.");
  }

  if (action === "rollback") return rollbackHere();
  if (!["status", "check", "apply"].includes(action)) throw new CliError(USAGE);

  const api = await connect();
  try {
    if (values.channel) await api.updateUpdateSettings({ channel: values.channel });
    if (action === "status") {
      print(await api.getUpdates());
      return 0;
    }
    const checked = await api.checkForUpdates();
    print(checked);
    if (action === "check") return checked.lastCheck?.error ? 1 : 0;
    return await apply(api, checked, values["allow-older"]);
  } catch (error) {
    if (error instanceof SkishesApiError && error.status === 401) {
      throw new CliError("Sign in as the host owner with `skishes auth login` first.");
    }
    if (error instanceof SkishesApiError) throw new CliError(error.message);
    throw error;
  }
}

function print(status: UpdateStatus): void {
  const { build, settings } = status;
  const lines = [
    versionText(build),
    `Channel: ${settings.channel}. Automatic checks: ${settings.autoCheck ? "on" : "off"}.`,
  ];
  if (status.disabled) lines.push(status.disabled);
  if (status.lastApplied?.to === build.version) lines.push(`Updated to ${build.version} from ${status.lastApplied.from}.`);
  if (status.lastCheck?.error) lines.push(`The last check failed: ${status.lastCheck.error}`);
  else if (status.lastCheck && !status.available) lines.push(`Up to date with the ${settings.channel} channel.`);
  if (status.available) {
    const older = status.available.older ? ", which is older than this build" : "";
    lines.push(`Available: ${status.available.version}${older}. ${status.available.releaseUrl}`);
  }
  if (status.cannotInstall && !status.disabled && status.available) lines.push(status.cannotInstall);
  process.stdout.write(`${lines.join("\n")}\n`);
}

/** Installs the offered build through the host, follows its steps, and waits for the restarted host. */
export async function apply(api: SkishesClient, status: UpdateStatus, allowOlder: boolean): Promise<number> {
  const target = status.available;
  if (!target) return status.lastCheck?.error ? 1 : 0;
  if (target.older && !allowOlder) {
    throw new CliError(`${target.version} is older than this build. Run the command again with --allow-older to install it.`);
  }
  let phase = "";
  let current = await api.applyUpdate({ allowOlder });
  for (;;) {
    const progress = current.progress;
    if (progress && progress.phase !== phase) {
      phase = progress.phase;
      if (phase === "failed") throw new CliError(`The update failed: ${progress.error}`);
      process.stdout.write(`${PHASES[phase] ?? phase}…\n`);
    }
    if (phase === "restarting") break;
    await Bun.sleep(1000);
    try {
      current = await api.getUpdates();
    } catch (error) {
      // The host restarts half a second after it reports the last step, so a poll can miss
      // that step and find the host gone. That is the restart, not a failure.
      if (error instanceof SkishesApiError || !["installing", "verifying"].includes(phase)) throw error;
      process.stdout.write(`${PHASES.restarting}…\n`);
      break;
    }
  }
  // The host exits and the service manager starts the new build.
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    await Bun.sleep(1000);
    const health = await api.health().catch(() => null);
    if (health?.version === target.version) {
      process.stdout.write(`Updated to ${target.version}.\n`);
      return 0;
    }
  }
  throw new CliError(`Skishes did not come back on ${target.version} within 2 minutes. Run \`skishes service status\` and read the log.`);
}

function rollbackHere(): number {
  if (BUILD.channel === "source") {
    throw new CliError("Rollback works on an installed Skishes binary. Run it as that binary, such as ~/.local/bin/skishes.");
  }
  try {
    const output = rollback({
      execPath: process.execPath,
      home: resolvePaths().home,
      build: BUILD,
      restart: () => {
        try {
          return restartService(serviceOptions());
        } catch (error) {
          return `Start Skishes again to use it. (${error instanceof Error ? error.message : error})`;
        }
      },
    });
    process.stdout.write(`${output}\n`);
    return 0;
  } catch (error) {
    if (error instanceof UpdateError) throw new CliError(error.message);
    throw error;
  }
}

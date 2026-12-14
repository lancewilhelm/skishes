import { existsSync } from "node:fs";
import { SkishesClient } from "@skishes/protocol";
import { CLAUDE_QUIET_ENV } from "./harness/chatgpt/claude-subscription.ts";
import { resolvePaths, resolvePort, resolvePublicUrl } from "./config.ts";
import { resolveScriptRunner } from "./script-runner.ts";
import { adoptLegacyEnv } from "./legacy.ts";
import { readRestoredMarker } from "./restored.ts";
import { installedServiceEnvironment, lingering, serviceOptions, serviceState } from "./service.ts";

/** What each working script runner reports. */
const SCRIPT_RUNNERS = {
  bubblewrap: "bubblewrap sandbox passed its startup check.",
  "mac-sandbox": "macOS sandbox enabled.",
  unsandboxed: "running with the host user's full access.",
};

export async function doctor(): Promise<number> {
  const options = serviceOptions();
  const { platform } = options;
  const supportedService = platform === "linux" || platform === "darwin";
  const installed = supportedService ? installedServiceEnvironment(options) : null;
  const env = installed ? { ...options.env, ...installed } : options.env;
  // A service that Staf installed sets the old names.
  if (installed) adoptLegacyEnv(env, platform);
  const paths = resolvePaths(env);
  const port = resolvePort(env);
  const publicUrl = resolvePublicUrl(env);
  const client = new SkishesClient(
    `http://127.0.0.1:${port}`,
    (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(3_000) }),
  );

  const lines = [`Skishes data: ${paths.home}`];
  const restored = readRestoredMarker(paths.home);
  if (restored) {
    lines.push(
      "Restored copy: inactive. Scheduled tasks, bots, and push stay off until you activate it in Skishes or with " +
        "`skishes backup activate`. Stop the host that the backup came from first.",
    );
  }
  if (supportedService) {
    const state = serviceState(options);
    lines.push(
      state.pid !== null
        ? `Service: running (PID ${state.pid})`
        : state.installed
          ? "Service: installed but stopped. Check its log with `skishes service status`."
          : "Service: not installed. Run `skishes service install` to start it at login.",
    );
  }
  if (platform === "linux") {
    const linger = lingering(options);
    lines.push(linger === true
      ? "Lingering: on"
      : linger === false
        ? `Lingering: off. Run \`sudo loginctl enable-linger ${options.user}\` to start the service at boot.`
        : "Lingering: loginctl could not determine the setting.");
  }

  let serverReady = false;
  try {
    const health = await client.health();
    serverReady = true;
    lines.push(`Host: Skishes ${health.version} is responding on port ${port}.`);
  } catch {
    lines.push(`Host: no response on port ${port}. Start Skishes and check its log.`);
  }
  if (serverReady) {
    try {
      const { ownerHasPassword } = await client.authStatus();
      lines.push(ownerHasPassword
        ? "Owner password: set"
        : "Owner password: unset. Set it in Settings → Account before enabling remote access.");
    } catch {
      lines.push("Owner password: could not check the running host.");
    }
  }
  lines.push(publicUrl
    ? `Public URL: ${publicUrl}`
    : "Public URL: unset. Set SKISHES_PUBLIC_URL when serving Skishes behind an HTTPS proxy.");

  lines.push(existsSync(paths.chatgptAuth)
    ? "ChatGPT: signed in"
    : "ChatGPT: not signed in. Sign in under Settings → Providers or with `skishes login chatgpt`.");
  // Claude Subscription is optional. It needs Claude Code on the PATH, signed in on this machine.
  const path = env.PATH || "/usr/bin:/bin";
  const claude = Bun.which("claude", { PATH: path });
  if (claude) {
    const signedIn = claudeSignedIn(claude, env);
    lines.push(signedIn === true
      ? "Claude Subscription: Claude Code is signed in on this machine"
      : signedIn === false
        ? "Claude Subscription: run `claude auth login` on this machine to use it."
        : "Claude Subscription: Claude Code is installed. The sign-in status could not be confirmed.");
  }

  const runner = resolveScriptRunner(platform, env);
  lines.push(`Scheduled scripts: ${runner.kind === "refused" ? `blocked. ${runner.reason}` : SCRIPT_RUNNERS[runner.kind]}`);

  process.stdout.write(`${lines.join("\n")}\n`);
  return serverReady ? 0 : 1;
}

function claudeSignedIn(command: string, env: Record<string, string | undefined>): boolean | undefined {
  let result;
  try {
    result = Bun.spawnSync([command, "auth", "status"], {
      env: { ...env, ...CLAUDE_QUIET_ENV },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      timeout: 5_000,
    });
  } catch {
    return undefined;
  }
  try {
    const status: unknown = JSON.parse(result.stdout.toString());
    if (status && typeof status === "object" && "loggedIn" in status && typeof status.loggedIn === "boolean") {
      return status.loggedIn;
    }
  } catch {
    // Older Claude Code versions can return plain text here.
  }
  return undefined;
}

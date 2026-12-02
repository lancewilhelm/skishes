import { existsSync } from "node:fs";
import { join } from "node:path";
import { StafClient } from "@staf/protocol";
import { CLAUDE_QUIET_ENV } from "./harness/claude/adapter.ts";
import { resolvePaths, resolvePort, resolvePublicUrl } from "./config.ts";
import { resolveScriptRunner } from "./script-runner.ts";
import { installedServiceEnvironment, lingering, serviceOptions, serviceState } from "./service.ts";

export async function doctor(): Promise<number> {
  const options = serviceOptions();
  const { platform } = options;
  const supportedService = platform === "linux" || platform === "darwin";
  const installed = supportedService ? installedServiceEnvironment(options) : null;
  const env = installed ? { ...options.env, ...installed } : options.env;
  const paths = resolvePaths(env);
  const port = resolvePort(env);
  const publicUrl = resolvePublicUrl(env);
  const client = new StafClient(
    `http://127.0.0.1:${port}`,
    (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(3_000) }),
  );

  const lines = [`Staf data: ${paths.home}`];
  if (supportedService) {
    const state = serviceState(options);
    lines.push(
      state.pid !== null
        ? `Service: running (PID ${state.pid})`
        : state.installed
          ? "Service: installed but stopped. Check its log with `staf service status`."
          : "Service: not installed. Run `staf service install` to start it at login.",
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
    lines.push(`Host: Staf ${health.version} is responding on port ${port}.`);
  } catch {
    lines.push(`Host: no response on port ${port}. Start Staf and check its log.`);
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
    : "Public URL: unset. Set STAF_PUBLIC_URL when serving Staf behind an HTTPS proxy.");

  const path = env.PATH || "/usr/bin:/bin";
  const codex = Bun.which("codex", { PATH: path });
  if (!codex) {
    lines.push("Codex: command missing from PATH.");
  } else {
    const signedIn = existsSync(join(paths.codexHome, "auth.json")) &&
      providerStatus([codex, "login", "status"], { ...env, CODEX_HOME: paths.codexHome })?.exitCode === 0;
    lines.push(signedIn
      ? "Codex: signed in to Staf"
      : "Codex: sign-in could not be confirmed. Run `staf login codex --device-auth` to sign in.");
  }

  const claude = Bun.which("claude", { PATH: path });
  if (!claude) {
    lines.push("Claude Code: command missing from PATH.");
  } else {
    const signedIn = claudeSignedIn(claude, env);
    lines.push(signedIn === true
      ? "Claude Code: signed in on this machine"
      : signedIn === false
        ? "Claude Code: sign-in required. Run `claude auth login` on this machine."
        : "Claude Code: installed. The sign-in status could not be confirmed.");
  }
  lines.push(Bun.which("agy", { PATH: path })
    ? "Antigravity: command found. Check sign-in under Settings → Providers."
    : "Antigravity: command missing from PATH.");

  const runner = resolveScriptRunner(platform, env);
  switch (runner.kind) {
    case "bubblewrap":
      lines.push("Scheduled scripts: bubblewrap sandbox passed its startup check.");
      break;
    case "mac-sandbox":
      lines.push("Scheduled scripts: macOS sandbox enabled.");
      break;
    case "unsandboxed":
      lines.push("Scheduled scripts: running with the host user's full access.");
      break;
    case "refused":
      lines.push(`Scheduled scripts: blocked. ${runner.reason}`);
      break;
  }

  process.stdout.write(`${lines.join("\n")}\n`);
  return serverReady ? 0 : 1;
}

function providerStatus(command: string[], env: Record<string, string | undefined>) {
  try {
    return Bun.spawnSync(command, { env, stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 5_000 });
  } catch {
    return null;
  }
}

function claudeSignedIn(command: string, env: Record<string, string | undefined>): boolean | undefined {
  const result = providerStatus([command, "auth", "status"], { ...env, ...CLAUDE_QUIET_ENV });
  if (!result) return undefined;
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

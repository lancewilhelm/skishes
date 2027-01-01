import { mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { startCommandProxy } from "../command-proxy.ts";
import { resolvePaths } from "../config.ts";
import { macBrowserCommand } from "../mac-script-runner.ts";
import { writeMacArgs } from "./mac-worker.ts";

/** A free loopback port. Chromium's control port has to be known before the sandbox starts, because the profile names it. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  await new Promise((resolve) => server.close(resolve));
  if (!address || typeof address === "string") throw new Error("This Mac has no free port for the browser.");
  return address.port;
}

/**
 * Prepares a browser worker on macOS: the proxy that is its only way to the network, and its command and
 * environment under Seatbelt. Every path must be real, because Seatbelt checks real paths.
 */
export async function prepareMacBrowser(input: {
  chromium: string;
  /** The folder that keeps the profile and downloads. */
  profile: string;
  /** The worker's own temporary folder, with the host's socket in it. */
  control: string;
  runtime: string;
  /** The arguments that make the runtime start the worker. */
  entry: string;
  lan: readonly string[];
  args?: string[];
}) {
  const { chromium, profile, control, runtime } = input;
  const temp = join(control, "tmp");
  mkdirSync(temp, { recursive: true, mode: 0o700 });
  const devtoolsPort = await freePort();
  const proxy = await startCommandProxy(null, input.lan);
  const proxyPort = proxy.port!;
  return {
    proxy,
    command: macBrowserCommand({ chromium, profile, control, runtime, userHome: homedir(), skishesHome: resolvePaths().home, proxyPort, devtoolsPort }, [
      runtime, input.entry, ...writeMacArgs({ chromium, home: profile, control, proxyPort, devtoolsPort }), ...(input.args ?? []),
    ]),
    // Chromium reads MAC_CHROMIUM_TMPDIR before it asks macOS for the host user's temporary folder.
    env: { HOME: profile, CFFIXED_USER_HOME: profile, TMPDIR: temp, MAC_CHROMIUM_TMPDIR: temp, PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8" },
  };
}

/** Stops a worker and every process that it started. The worker has to lead its own process group. */
export function killGroup(pid: number): void {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // The group is already gone.
  }
}

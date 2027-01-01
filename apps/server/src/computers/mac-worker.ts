import { waitFor } from "./cdp.ts";

/** The parts that the computer and page workers need on macOS. The workers are bundled alone, so this stays small. */

const MAC = "--mac";

/** Where a worker on macOS finds its browser, its folders, and the two loopback ports that its sandbox allows. */
export interface MacWorkerArgs {
  chromium: string;
  /** The folder that keeps the browser's profile and downloads. */
  home: string;
  /** The folder with the socket that the host talks to. */
  control: string;
  proxyPort: number;
  devtoolsPort: number;
}

export function writeMacArgs(args: MacWorkerArgs): string[] {
  return [MAC, args.chromium, args.home, args.control, String(args.proxyPort), String(args.devtoolsPort)];
}

/** Returns null for a worker on Linux, whose sandbox has fixed paths. */
export function readMacArgs(args: string[]): (MacWorkerArgs & { rest: string[] }) | null {
  if (args[0] !== MAC) return null;
  const [, chromium, home, control, proxy, devtools, ...rest] = args;
  const ports = [Number(proxy), Number(devtools)];
  if (!chromium || !home || !control || ports.some((port) => !Number.isInteger(port) || port < 1 || port > 65_535)) {
    throw new Error("The browser worker got wrong arguments.");
  }
  return { chromium, home, control, proxyPort: ports[0]!, devtoolsPort: ports[1]!, rest };
}

/**
 * macOS does not start a sandbox inside another one, so Chromium's own sandbox cannot run under the Seatbelt
 * profile. That profile limits every Chromium process instead. A mock keychain keeps Chromium from asking for
 * the host user's.
 */
export const MAC_CHROMIUM_FLAGS = ["--no-sandbox", "--use-mock-keychain", "--disable-breakpad"];

/** Chromium writes its port to a file only when it chose the port itself, so this asks the port instead. */
export async function waitForDevtools(port: number, exited: () => boolean): Promise<number> {
  await waitFor(async () => (await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1_000) })).ok ? "ready" : "", exited);
  return port;
}

/** Ends when the host closes the worker's stdin, which also happens when the host dies. Only Linux's sandbox ends by itself. */
export async function hostGone(): Promise<void> {
  for await (const _ of Bun.stdin.stream()) { /* The host never writes. */ }
}

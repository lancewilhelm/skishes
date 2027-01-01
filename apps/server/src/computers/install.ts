import { accessSync, constants, readFileSync, statSync } from "node:fs";
import { userInfo } from "node:os";
import { isAbsolute } from "node:path";
import type { ComputerSetup } from "@skishes/protocol";

const SYSTEM_PATH = "/usr/sbin:/usr/bin:/sbin:/bin";
const packagePlans = {
  debian: {
    packages: ["bubblewrap", "chromium", "xvfb", "fonts-dejavu-core", "ca-certificates"],
    commands: (packages: string[]) => [
      ["/usr/bin/apt-get", "update"],
      ["/usr/bin/apt-get", "install", "--yes", "--no-install-recommends", ...packages],
    ],
  },
  arch: {
    packages: ["bubblewrap", "chromium", "xorg-server-xvfb", "ttf-dejavu", "ca-certificates"],
    commands: (packages: string[]) => [["/usr/bin/pacman", "-S", "--needed", "--noconfirm", ...packages]],
  },
};

/** macOS has its own sandbox, and Chromium runs without a screen there, so only Linux needs `bwrap` and `xvfb`. */
export interface ComputerPrograms {
  bwrap: string | null;
  chromium: string;
  xvfb: string | null;
}

const MAC_CHROMIUM = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/opt/homebrew/bin/chromium",
  "/usr/local/bin/chromium",
];
const MAC_INSTALL_HINT = "Install Google Chrome in the Applications folder, or run brew install --cask chromium.";

function isProgram(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** The Chromium or Chrome that a Mac has. SKISHES_CHROMIUM_BIN names another one, and then no other one counts. */
export function macChromium(env: Record<string, string | undefined> = process.env, installed: (path: string) => boolean = isProgram): string | null {
  const chosen = env.SKISHES_CHROMIUM_BIN;
  if (chosen) return isAbsolute(chosen) && installed(chosen) ? chosen : null;
  return MAC_CHROMIUM.find(installed) ?? null;
}

/** Whether a Mac has a browser, or what its owner has to do first. */
export function macSetup(env: Record<string, string | undefined> = process.env, installed?: (path: string) => boolean): ComputerSetup {
  if (macChromium(env, installed)) return { state: "ready" };
  return {
    state: "unsupported",
    reason: env.SKISHES_CHROMIUM_BIN
      ? "SKISHES_CHROMIUM_BIN does not name a program on this Mac. Set it to the full path of Chrome or Chromium, or remove it."
      : `This Mac has no Chrome or Chromium. ${MAC_INSTALL_HINT}`,
  };
}

export function computerPrograms(): ComputerPrograms | null {
  if (process.platform === "darwin") {
    const chromium = macChromium();
    return chromium ? { bwrap: null, chromium, xvfb: null } : null;
  }
  if (process.platform !== "linux") return null;
  const path = { PATH: SYSTEM_PATH };
  const bwrap = Bun.which("bwrap", path);
  const chromium = Bun.which("chromium", { PATH: "/usr/lib/chromium:/usr/lib64/chromium" }) ?? Bun.which("chromium", path);
  const xvfb = Bun.which("Xvfb", path);
  return bwrap && chromium && xvfb ? { bwrap, chromium, xvfb } : null;
}

function packagePlan() {
  if (process.platform !== "linux") return null;
  try {
    const release = readFileSync("/etc/os-release", "utf8");
    const id = /^ID="?([a-z0-9-]+)"?$/m.exec(release)?.[1];
    if (id === "debian") return packagePlans.debian;
    if (id === "arch" || id === "omarchy") return packagePlans.arch;
  } catch {
    // A host with a manually prepared runtime does not need a distribution package plan.
  }
  return null;
}

export class ComputerInstaller {
  private installing: Promise<void> | null = null;
  private failure: string | null = null;
  private password: { reason?: string } | null = null;

  status(): ComputerSetup {
    if (process.platform === "darwin") return macSetup();
    const plan = packagePlan();
    if (this.installing && plan) return { state: "installing", packages: plan.packages };
    if (computerPrograms()) return { state: "ready" };
    if (!plan) {
      return {
        state: "unsupported",
        reason: process.platform === "linux"
          ? "Package installation from Labs is available on Debian and Arch Linux. Install Chromium, Xvfb, and bubblewrap on this host to use an existing runtime."
          : "Agent computers run on a Linux or macOS Skishes host.",
      };
    }
    if (this.password) return { state: "password", packages: plan.packages, account: userInfo().username, ...this.password };
    return this.failure
      ? { state: "failed", packages: plan.packages, reason: this.failure }
      : { state: "missing", packages: plan.packages };
  }

  start(password?: string): void {
    if (this.installing || this.status().state === "ready") return;
    this.failure = null;
    this.password = null;
    this.installing = installComputerPackages({ password })
      .catch((error: unknown) => {
        if (error instanceof PasswordNeeded) this.password = error.reason ? { reason: error.reason } : {};
        else this.failure = error instanceof Error ? error.message : String(error);
      })
      .finally(() => { this.installing = null; });
  }
}

/** The account's password is missing, or `reason` says why it did not work. */
export class PasswordNeeded extends Error {
  constructor(readonly reason?: string) { super(reason ?? "The package manager needs a password."); }
}

/** `interactive` runs in a terminal, where sudo asks by itself. Otherwise sudo gets `password`, if there is one. */
type InstallAccess = { interactive: true } | { interactive?: false; password?: string };

/** The fixed distro package plan runs only from the owner install action or the interactive CLI. */
export async function installComputerPackages(access: InstallAccess): Promise<void> {
  if (computerPrograms()) return;
  if (process.platform === "darwin") throw new Error(`Skishes does not install programs on a Mac. ${MAC_INSTALL_HINT}`);
  const plan = packagePlan();
  if (!plan) throw new Error("Install Chromium, Xvfb, and bubblewrap on a supported Linux host.");
  for (const command of plan.commands(plan.packages)) await runAsRoot(command, access);
  if (!computerPrograms()) throw new Error("Package installation finished. Skishes still cannot find Chromium, Xvfb, or bubblewrap.");
}

/** Runs one command as root. Tests pass a stand-in for sudo. */
export async function runAsRoot(command: string[], access: InstallAccess, sudo = "/usr/bin/sudo", root = process.getuid?.() === 0): Promise<void> {
  const interactive = access.interactive === true;
  const password = access.interactive ? undefined : access.password;
  const privilegeError = "Package installation needs administrator access on the Skishes host. Run skishes computer install there to authorize it.";
  // With a command, -k makes sudo forget the password at once. Otherwise an agent's own commands could use sudo for a while.
  const prefix = root ? [] : [sudo, ...(interactive ? [] : password === undefined ? ["-n"] : ["-k", "-S", "-p", ""]), "--"];
  let proc;
  try {
    proc = Bun.spawn([...prefix, ...command], {
      env: { PATH: SYSTEM_PATH, LANG: "C.UTF-8", DEBIAN_FRONTEND: "noninteractive" },
      // One line and then the end, so that a wrong password counts as one attempt.
      stdin: interactive ? "inherit" : !root && password !== undefined ? Buffer.from(`${password}\n`) : "ignore",
      stdout: interactive ? "inherit" : "ignore",
      stderr: interactive ? "inherit" : "pipe",
      cwd: "/",
    });
  } catch (error) {
    if (!root) throw new Error(privilegeError);
    throw error;
  }
  const errorText = proc.stderr ? new Response(proc.stderr).text() : Promise.resolve("");
  const [code, stderr] = await Promise.all([proc.exited, errorText]);
  if (code === 0) return;
  if (!interactive && !root) {
    if (/a password is required|incorrect password attempt|Sorry, try again/i.test(stderr)) {
      throw new PasswordNeeded(password === undefined ? undefined : "That password did not work. After a few wrong ones, the computer can refuse the right one for some minutes too.");
    }
    if (/not in the sudoers file|may not run sudo|not allowed to execute/i.test(stderr)) {
      throw new Error("The account that runs Skishes may not install packages. Ask someone who can to install them on the host.");
    }
    if (/sudo:/i.test(stderr)) throw new Error(privilegeError);
  }
  if (command[0] === "/usr/bin/pacman" && /database file|error.*404|target not found/i.test(stderr)) {
    throw new Error("Update Arch through its normal system update, then try installing the computer packages again.");
  }
  const detail = stderr.trim().split("\n").slice(-4).join(" ").slice(0, 700);
  throw new Error(`The host package manager exited with code ${code}.${detail ? ` ${detail}` : ""}`);
}

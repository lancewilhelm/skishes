import { readFileSync } from "node:fs";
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

export interface ComputerPrograms {
  bwrap: string;
  chromium: string;
  xvfb: string;
}

export function computerPrograms(): ComputerPrograms | null {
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

  status(): ComputerSetup {
    const plan = packagePlan();
    if (this.installing && plan) return { state: "installing", packages: plan.packages };
    if (computerPrograms()) return { state: "ready" };
    if (!plan) {
      return {
        state: "unsupported",
        reason: process.platform === "linux"
          ? "Package installation from Labs is available on Debian and Arch Linux. Install Chromium, Xvfb, and bubblewrap on this host to use an existing runtime."
          : "Agent computers run on a Linux Skishes host.",
      };
    }
    return this.failure
      ? { state: "failed", packages: plan.packages, reason: this.failure }
      : { state: "missing", packages: plan.packages };
  }

  start(): void {
    if (this.installing || this.status().state === "ready") return;
    this.failure = null;
    this.installing = installComputerPackages(false)
      .catch((error: unknown) => {
        this.failure = error instanceof Error ? error.message : String(error);
      })
      .finally(() => { this.installing = null; });
  }
}

/** The fixed distro package plan runs only from the owner install action or the interactive CLI. */
export async function installComputerPackages(interactive: boolean): Promise<void> {
  if (computerPrograms()) return;
  const plan = packagePlan();
  if (!plan) throw new Error("Install Chromium, Xvfb, and bubblewrap on a supported Linux host.");
  const root = process.getuid?.() === 0;
  const sudo = root ? [] : ["/usr/bin/sudo", ...(interactive ? [] : ["-n"]), "--"];
  const privilegeError = "Package installation needs administrator access on the Skishes host. Run skishes computer install there to authorize it.";

  for (const command of plan.commands(plan.packages)) {
    let proc;
    try {
      proc = Bun.spawn([...sudo, ...command], {
        env: { PATH: SYSTEM_PATH, LANG: "C.UTF-8", DEBIAN_FRONTEND: "noninteractive" },
        stdin: interactive ? "inherit" : "ignore",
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
    if (code === 0) continue;
    if (!interactive && !root && /sudo:/i.test(stderr)) throw new Error(privilegeError);
    if (command[0] === "/usr/bin/pacman" && /database file|error.*404|target not found/i.test(stderr)) {
      throw new Error("Update Arch through its normal system update, then try installing the computer packages again.");
    }
    const detail = stderr.trim().split("\n").slice(-4).join(" ").slice(0, 700);
    throw new Error(`The host package manager exited with code ${code}.${detail ? ` ${detail}` : ""}`);
  }
  if (!computerPrograms()) throw new Error("Package installation finished. Skishes still cannot find Chromium, Xvfb, or bubblewrap.");
}

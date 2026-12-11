import type { BuildInfo, ReleaseChannel, UpdatePhase, UpdateStatus } from "@skishes/protocol";
import type { ConfirmRequest } from "./confirm.ts";

export type UpdateInstallStep = Exclude<UpdatePhase, "failed"> | "reconnecting";

export interface UpdateInstallState {
  version: string;
  step: UpdateInstallStep;
}

export type SidebarUpdateControl =
  | { kind: "hidden" }
  | { kind: "check"; icon: "refresh"; label: string; tooltip: string }
  | { kind: "checking"; icon: "spinner"; label: string; tooltip: string }
  | { kind: "installing"; icon: "spinner"; label: string; tooltip: string }
  | { kind: "ready"; icon: "update-ready"; label: string; tooltip: string; canInstall: boolean };

const INSTALL_STEP_LABELS: Record<Exclude<UpdatePhase, "failed">, string> = {
  checking: "Reading the release",
  downloading: "Downloading",
  "backing-up": "Backing up the database",
  verifying: "Checking the new build",
  installing: "Installing",
  restarting: "Restarting Skishes",
};

const defaultFormatDate = (ts: number): string => new Date(ts).toLocaleString();
const defaultFormatTime = (ts: number): string =>
  new Date(ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

export function channelLabel(channel: ReleaseChannel): string {
  return channel === "dev" ? "Dev" : "Stable";
}

export function updateInstallMessage(install: UpdateInstallState): string {
  if (install.step === "reconnecting") {
    return `Waiting for Skishes to come back on ${install.version}…`;
  }
  return `${INSTALL_STEP_LABELS[install.step]} ${install.version}…`;
}

export function formatBuildVersion(build: BuildInfo): string {
  if (build.channel === "source") return `${build.version} (source)`;
  if (build.version.includes("+")) return build.version;
  if (build.commit) return `${build.version} (${build.channel}, ${build.commit.slice(0, 7)})`;
  return `${build.version} (${build.channel})`;
}

export function formatLastUpdated(
  status: UpdateStatus,
  formatDate: (ts: number) => string = defaultFormatDate,
): string | null {
  if (status.lastApplied) {
    const when = formatDate(status.lastApplied.at);
    if (status.lastApplied.to === status.build.version) {
      return `Updated to ${status.lastApplied.to} from ${status.lastApplied.from} on ${when}.`;
    }
    return `Last updated to ${status.lastApplied.to} on ${when}.`;
  }
  if (!status.disabled) return "Not updated yet.";
  return null;
}

export function formatLastCheck(
  status: UpdateStatus,
  formatTime: (ts: number) => string = defaultFormatTime,
): string {
  const check = status.lastCheck;
  if (!check) return "Not checked yet.";
  if (check.error) return check.error;
  const when = formatTime(check.at);
  return status.available ? `Checked at ${when}.` : `Up to date. Checked at ${when}.`;
}

export function updateConfirmRequest(status: UpdateStatus): ConfirmRequest | null {
  const available = status.available;
  if (!available) return null;
  if (available.older) {
    const verb =
      status.settings.channel !== status.build.channel
        ? `Switch to ${channelLabel(status.settings.channel)}`
        : "This";
    return {
      title: "Install an older build?",
      body: `${verb} installs ${available.version}, which is older than this build (${status.build.version}).`,
      confirmLabel: "Install",
    };
  }
  return {
    title: "Update Skishes?",
    body: `Install Skishes ${available.version} and restart the host?`,
    confirmLabel: "Update and restart",
  };
}

export function sidebarUpdateControl(
  status: UpdateStatus | null,
  checkingLocally: boolean,
  install: UpdateInstallState | null,
  error?: string | null,
  formatTime: (ts: number) => string = defaultFormatTime,
): SidebarUpdateControl {
  if (!status || status.disabled) return { kind: "hidden" };
  if (install) {
    return {
      kind: "installing",
      icon: "spinner",
      label: "Installing update",
      tooltip: updateInstallMessage(install),
    };
  }
  if (status.progress && status.progress.phase !== "failed") {
    const version = status.progress.version ?? status.available?.version ?? "update";
    return {
      kind: "installing",
      icon: "spinner",
      label: "Installing update",
      tooltip: updateInstallMessage({ version, step: status.progress.phase }),
    };
  }
  if (checkingLocally || status.checking) {
    return {
      kind: "checking",
      icon: "spinner",
      label: "Checking for updates",
      tooltip: "Checking for updates…",
    };
  }
  if (status.available) {
    const canInstall = !status.cannotInstall;
    const tooltip = canInstall
      ? status.available.older
        ? `Update ready: ${status.available.version} (older build). Click to install and restart.`
        : `Update ready: ${status.available.version}. Click to install and restart.`
      : `Update ready: ${status.available.version}. Open Updates settings for details.`;
    return {
      kind: "ready",
      icon: "update-ready",
      label: `Update ready: ${status.available.version}`,
      tooltip,
      canInstall,
    };
  }
  const tooltip = error
    ? `Update check failed: ${error} Click to try again.`
    : status.lastCheck?.error
      ? `Last update check failed: ${status.lastCheck.error} Click to try again.`
      : status.lastCheck
        ? `Up to date (checked at ${formatTime(status.lastCheck.at)}). Click to check for updates.`
        : "Check for updates";
  return {
    kind: "check",
    icon: "refresh",
    label: "Check for updates",
    tooltip,
  };
}

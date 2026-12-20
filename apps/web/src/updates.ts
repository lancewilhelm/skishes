import type { BuildInfo, PruneBackupsResult, ReleaseChannel, UpdateBackups, UpdatePhase, UpdateStatus } from "@skishes/protocol";
import type { ConfirmRequest } from "./confirm.ts";

export type UpdateInstallStep = Exclude<UpdatePhase, "failed"> | "reconnecting";

export interface UpdateInstallState {
  version: string;
  step: UpdateInstallStep;
}

type SidebarUpdateControl =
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
  const progress = status.progress;
  const installing = install
    ?? (progress && progress.phase !== "failed"
      ? { version: progress.version ?? status.available?.version ?? "update", step: progress.phase }
      : null);
  if (installing) {
    return {
      kind: "installing",
      icon: "spinner",
      label: "Installing update",
      tooltip: updateInstallMessage(installing),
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

/** The choices for how many update backups to keep. 0 keeps every backup. */
const KEEP_CHOICES = [1, 2, 3, 5, 10, 20, 50];

export function backupKeepOptions(current: number): { value: number; label: string }[] {
  const values = KEEP_CHOICES.includes(current) || current === 0 ? KEEP_CHOICES : [...KEEP_CHOICES, current].sort((a, b) => a - b);
  return [
    { value: 0, label: "Keep every backup" },
    ...values.map((value) => ({
      value,
      label: `Keep the newest ${value}${value === 5 ? " (default)" : ""}`,
    })),
  ];
}

export function formatBytes(value: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${unit === 0 ? size : size.toFixed(size < 10 ? 1 : 0)} ${units[unit]}`;
}

export function backupsSummary(backups: UpdateBackups): string {
  if (backups.count === 0) return "No backups yet.";
  return `${backups.count} ${backups.count === 1 ? "backup" : "backups"}, ${formatBytes(backups.bytes)} in all.`;
}

/** What "Delete old backups" would do, or null when it has nothing to delete. */
export function pruneConfirmRequest(backups: UpdateBackups, keep: number): ConfirmRequest | null {
  const extra = backups.count - keep;
  if (keep < 1 || extra < 1) return null;
  return {
    title: `Delete ${extra} old ${extra === 1 ? "backup" : "backups"}?`,
    body:
      `Skishes keeps the newest ${keep} and deletes the rest from the backups folder. ` +
      "You cannot get the deleted copies of the database back.",
    confirmLabel: "Delete backups",
    danger: true,
  };
}

export function pruneResultMessage(result: PruneBackupsResult): string {
  const count = result.removed.length;
  const parts = [
    count === 0
      ? "Nothing was deleted."
      : `Deleted ${count} ${count === 1 ? "backup" : "backups"} and freed ${formatBytes(result.freedBytes)}.`,
  ];
  if (result.failed.length > 0) {
    const failed = result.failed.length;
    parts.push(`${failed} ${failed === 1 ? "folder" : "folders"} could not be deleted: ${result.failed[0]!.error}`);
  }
  return parts.join(" ");
}

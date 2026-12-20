import { describe, expect, test } from "bun:test";
import type { AvailableUpdate, BuildInfo, UpdateStatus } from "@skishes/protocol";
import {
  backupKeepOptions,
  backupsSummary,
  channelLabel,
  formatBuildVersion,
  formatLastCheck,
  formatLastUpdated,
  pruneConfirmRequest,
  pruneResultMessage,
  sidebarUpdateControl,
  updateConfirmRequest,
  updateInstallMessage,
} from "../src/updates.ts";

function makeBuild(overrides: Partial<BuildInfo> = {}): BuildInfo {
  return {
    version: "0.2.0-dev.1+be627f3",
    channel: "dev",
    commit: "be627f3a91c0deadbeef",
    schemaVersion: 12,
    ...overrides,
  };
}

function makeAvailable(overrides: Partial<AvailableUpdate> = {}): AvailableUpdate {
  return {
    version: "0.2.0-dev.2+9f01a2b",
    channel: "dev",
    commit: "9f01a2b3c4d5",
    publishedAt: "2026-04-01T12:00:00Z",
    releaseUrl: "https://github.com/example/skishes/releases/tag/dev",
    older: false,
    ...overrides,
  };
}

function makeStatus(overrides: Partial<UpdateStatus> = {}): UpdateStatus {
  return {
    build: makeBuild(),
    buildUrl: null,
    settings: { channel: "dev", autoCheck: false },
    disabled: null,
    cannotInstall: null,
    checking: false,
    lastCheck: null,
    available: null,
    progress: null,
    lastApplied: null,
    ...overrides,
  };
}

const fmtDate = (ts: number) => `DATE(${ts})`;
const fmtTime = (ts: number) => `TIME(${ts})`;

describe("formatBuildVersion", () => {
  test("formats dev builds that already include channel and commit", () => {
    expect(formatBuildVersion(makeBuild())).toBe("0.2.0-dev.1+be627f3");
  });

  test("formats stable builds with a short commit", () => {
    expect(
      formatBuildVersion(
        makeBuild({ version: "0.2.0", channel: "stable", commit: "abcdef1234567890" }),
      ),
    ).toBe("0.2.0 (stable, abcdef1)");
  });

  test("formats stable builds without a commit", () => {
    expect(
      formatBuildVersion(makeBuild({ version: "0.2.0", channel: "stable", commit: null })),
    ).toBe("0.2.0 (stable)");
  });

  test("formats source builds", () => {
    expect(
      formatBuildVersion(makeBuild({ version: "0.2.0-source", channel: "source", commit: null })),
    ).toBe("0.2.0-source (source)");
  });
});

describe("formatLastUpdated", () => {
  test("reports when the running build was just applied", () => {
    const status = makeStatus({
      build: makeBuild({ version: "0.2.0-dev.2+9f01a2b" }),
      lastApplied: { from: "0.2.0-dev.1+be627f3", to: "0.2.0-dev.2+9f01a2b", at: 1000 },
    });
    expect(formatLastUpdated(status, fmtDate)).toBe(
      "Updated to 0.2.0-dev.2+9f01a2b from 0.2.0-dev.1+be627f3 on DATE(1000).",
    );
  });

  test("reports a previous update when a different version is running", () => {
    const status = makeStatus({
      build: makeBuild({ version: "0.2.0-dev.3+1111111" }),
      lastApplied: { from: "0.2.0-dev.1+be627f3", to: "0.2.0-dev.2+9f01a2b", at: 2000 },
    });
    expect(formatLastUpdated(status, fmtDate)).toBe("Last updated to 0.2.0-dev.2+9f01a2b on DATE(2000).");
  });

  test("reports never updated for an enabled host without lastApplied", () => {
    expect(formatLastUpdated(makeStatus(), fmtDate)).toBe("Not updated yet.");
  });

  test("returns null for a disabled host without lastApplied", () => {
    expect(formatLastUpdated(makeStatus({ disabled: "Running from source." }), fmtDate)).toBeNull();
  });
});

describe("formatLastCheck", () => {
  test("formats never checked, error, up to date, and available states", () => {
    expect(formatLastCheck(makeStatus(), fmtTime)).toBe("Not checked yet.");
    expect(
      formatLastCheck(makeStatus({ lastCheck: { at: 10, error: "Network unreachable." } }), fmtTime),
    ).toBe("Network unreachable.");
    expect(formatLastCheck(makeStatus({ lastCheck: { at: 20, error: null } }), fmtTime)).toBe(
      "Up to date. Checked at TIME(20).",
    );
    expect(
      formatLastCheck(
        makeStatus({ lastCheck: { at: 30, error: null }, available: makeAvailable() }),
        fmtTime,
      ),
    ).toBe("Checked at TIME(30).");
  });
});

describe("updateConfirmRequest", () => {
  test("returns null when no update is available", () => {
    expect(updateConfirmRequest(makeStatus())).toBeNull();
  });

  test("asks for confirmation before installing a newer build", () => {
    const req = updateConfirmRequest(makeStatus({ available: makeAvailable() }));
    expect(req).toEqual({
      title: "Update Skishes?",
      body: "Install Skishes 0.2.0-dev.2+9f01a2b and restart the host?",
      confirmLabel: "Update and restart",
    });
  });

  test("warns when installing an older build on the same channel", () => {
    const req = updateConfirmRequest(
      makeStatus({
        build: makeBuild({ version: "0.2.0-dev.5+aaaaaaa", channel: "dev" }),
        settings: { channel: "dev", autoCheck: false },
        available: makeAvailable({ version: "0.2.0-dev.2+9f01a2b", channel: "dev", older: true }),
      }),
    );
    expect(req).toEqual({
      title: "Install an older build?",
      body: "This installs 0.2.0-dev.2+9f01a2b, which is older than this build (0.2.0-dev.5+aaaaaaa).",
      confirmLabel: "Install",
    });
  });

  test("warns with channel switch phrasing when switching channels to an older build", () => {
    const req = updateConfirmRequest(
      makeStatus({
        build: makeBuild({ version: "0.2.0-dev.5+aaaaaaa", channel: "dev" }),
        settings: { channel: "stable", autoCheck: false },
        available: makeAvailable({ version: "0.1.9", channel: "stable", older: true }),
      }),
    );
    expect(req).toEqual({
      title: "Install an older build?",
      body: "Switch to Stable installs 0.1.9, which is older than this build (0.2.0-dev.5+aaaaaaa).",
      confirmLabel: "Install",
    });
  });
});

describe("sidebarUpdateControl", () => {
  test("hides when status is missing or updates are disabled", () => {
    expect(sidebarUpdateControl(null, false, null)).toEqual({ kind: "hidden" });
    expect(sidebarUpdateControl(makeStatus({ disabled: "Updates are off." }), false, null)).toEqual({
      kind: "hidden",
    });
  });

  test("shows check icon and descriptive tooltip in idle states", () => {
    expect(sidebarUpdateControl(makeStatus(), false, null, null, fmtTime)).toEqual({
      kind: "check",
      icon: "refresh",
      label: "Check for updates",
      tooltip: "Check for updates",
    });

    expect(
      sidebarUpdateControl(makeStatus({ lastCheck: { at: 50, error: null } }), false, null, null, fmtTime),
    ).toEqual({
      kind: "check",
      icon: "refresh",
      label: "Check for updates",
      tooltip: "Up to date (checked at TIME(50)). Click to check for updates.",
    });

    expect(
      sidebarUpdateControl(
        makeStatus({ lastCheck: { at: 50, error: "GitHub timed out." } }),
        false,
        null,
        null,
        fmtTime,
      ),
    ).toEqual({
      kind: "check",
      icon: "refresh",
      label: "Check for updates",
      tooltip: "Last update check failed: GitHub timed out. Click to try again.",
    });

    expect(sidebarUpdateControl(makeStatus(), false, null, "Host offline.", fmtTime)).toEqual({
      kind: "check",
      icon: "refresh",
      label: "Check for updates",
      tooltip: "Update check failed: Host offline. Click to try again.",
    });
  });

  test("shows spinner when checking locally or on the server", () => {
    expect(sidebarUpdateControl(makeStatus(), true, null)).toEqual({
      kind: "checking",
      icon: "spinner",
      label: "Checking for updates",
      tooltip: "Checking for updates…",
    });

    expect(sidebarUpdateControl(makeStatus({ checking: true }), false, null)).toEqual({
      kind: "checking",
      icon: "spinner",
      label: "Checking for updates",
      tooltip: "Checking for updates…",
    });
  });

  test("shows spinner with step message during local or server-reported install", () => {
    expect(
      sidebarUpdateControl(makeStatus(), false, { version: "0.2.0-dev.2+9f01a2b", step: "downloading" }),
    ).toEqual({
      kind: "installing",
      icon: "spinner",
      label: "Installing update",
      tooltip: "Downloading 0.2.0-dev.2+9f01a2b…",
    });

    expect(
      sidebarUpdateControl(makeStatus(), false, { version: "0.2.0-dev.2+9f01a2b", step: "reconnecting" }),
    ).toEqual({
      kind: "installing",
      icon: "spinner",
      label: "Installing update",
      tooltip: "Waiting for Skishes to come back on 0.2.0-dev.2+9f01a2b…",
    });

    expect(
      sidebarUpdateControl(
        makeStatus({ progress: { phase: "verifying", version: "0.2.0-dev.2+9f01a2b", error: null } }),
        false,
        null,
      ),
    ).toEqual({
      kind: "installing",
      icon: "spinner",
      label: "Installing update",
      tooltip: "Checking the new build 0.2.0-dev.2+9f01a2b…",
    });

    expect(
      sidebarUpdateControl(
        makeStatus({
          available: makeAvailable(),
          progress: { phase: "failed", version: "0.2.0-dev.2+9f01a2b", error: "Signature mismatch" },
        }),
        false,
        null,
      ).kind,
    ).toBe("ready");
  });

  test("shows update-ready icon for newer, older, and non-installable updates", () => {
    expect(sidebarUpdateControl(makeStatus({ available: makeAvailable() }), false, null)).toEqual({
      kind: "ready",
      icon: "update-ready",
      label: "Update ready: 0.2.0-dev.2+9f01a2b",
      tooltip: "Update ready: 0.2.0-dev.2+9f01a2b. Click to install and restart.",
      canInstall: true,
    });

    expect(
      sidebarUpdateControl(
        makeStatus({ available: makeAvailable({ version: "0.1.9", older: true }) }),
        false,
        null,
      ),
    ).toEqual({
      kind: "ready",
      icon: "update-ready",
      label: "Update ready: 0.1.9",
      tooltip: "Update ready: 0.1.9 (older build). Click to install and restart.",
      canInstall: true,
    });

    expect(
      sidebarUpdateControl(
        makeStatus({
          available: makeAvailable(),
          cannotInstall: "Run Skishes under skishes service to install updates.",
        }),
        false,
        null,
      ),
    ).toEqual({
      kind: "ready",
      icon: "update-ready",
      label: "Update ready: 0.2.0-dev.2+9f01a2b",
      tooltip: "Update ready: 0.2.0-dev.2+9f01a2b. Open Updates settings for details.",
      canInstall: false,
    });
  });
});

describe("update helpers", () => {
  test("channelLabel and updateInstallMessage format labels", () => {
    expect(channelLabel("dev")).toBe("Dev");
    expect(channelLabel("stable")).toBe("Stable");
    expect(updateInstallMessage({ version: "0.2.0", step: "backing-up" })).toBe(
      "Backing up the database 0.2.0…",
    );
  });
});

describe("update backups", () => {
  const backups = { count: 134, bytes: 532 * 1024 * 1024, newestAt: 2, oldestAt: 1 };

  test("summarizes the count and size", () => {
    expect(backupsSummary(backups)).toBe("134 backups, 532 MB in all.");
    expect(backupsSummary({ count: 0, bytes: 0, newestAt: null, oldestAt: null })).toBe("No backups yet.");
  });

  test("offers keeping every backup, marks the default, and keeps a custom number in the list", () => {
    const options = backupKeepOptions(5);
    expect(options[0]).toEqual({ value: 0, label: "Keep every backup" });
    expect(options.find((option) => option.value === 5)?.label).toBe("Keep the newest 5 (default)");
    expect(backupKeepOptions(7).map((option) => option.value)).toEqual([0, 1, 2, 3, 5, 7, 10, 20, 50]);
  });

  test("asks before deleting, and has nothing to ask when nothing would go", () => {
    expect(pruneConfirmRequest(backups, 5)).toMatchObject({ title: "Delete 129 old backups?", confirmLabel: "Delete backups", danger: true });
    expect(pruneConfirmRequest({ ...backups, count: 5 }, 5)).toBeNull();
    expect(pruneConfirmRequest(backups, 0)).toBeNull();
  });

  test("says what was deleted and what could not be", () => {
    expect(
      pruneResultMessage({
        removed: [{ name: "before-0.2.0-dev.1", bytes: 4 * 1024 * 1024 }],
        failed: [{ name: "before-0.2.0-dev.2", error: "It holds notes.txt." }],
        freedBytes: 4 * 1024 * 1024,
        backups,
      }),
    ).toBe("Deleted 1 backup and freed 4.0 MB. 1 folder could not be deleted: It holds notes.txt.");
  });
});

/** A stream of signed builds: "stable" releases that the owner cuts, or a "dev" build of each push to main. */
export type ReleaseChannel = "stable" | "dev";

export const RELEASE_CHANNELS: readonly ReleaseChannel[] = ["stable", "dev"];

export function isReleaseChannel(value: unknown): value is ReleaseChannel {
  return value === "stable" || value === "dev";
}

/** Which copy of Skishes is running. A host started from a checkout reports the "source" channel. */
export interface BuildInfo {
  version: string;
  channel: ReleaseChannel | "source";
  /** The full Git commit, or null when running from source. */
  commit: string | null;
  /** The database schema version that this build migrates to. */
  schemaVersion: number;
}

/** The host owner's update settings. Checking is off until the owner turns it on. */
export interface UpdateSettings {
  channel: ReleaseChannel;
  autoCheck: boolean;
}

/** The build that a channel offers now, when it is not the running build. */
export interface AvailableUpdate {
  version: string;
  channel: ReleaseChannel;
  commit: string;
  publishedAt: string;
  /** The GitHub release page for this build. */
  releaseUrl: string;
  /** True when this build's version is older than the running one, such as when switching from dev to stable. */
  older: boolean;
}

/** One step of installing an update, in order. */
export type UpdatePhase = "checking" | "downloading" | "backing-up" | "verifying" | "installing" | "restarting" | "failed";

export interface UpdateProgress {
  phase: UpdatePhase;
  /** The version being installed, once Skishes has read the channel's manifest. */
  version: string | null;
  /** What went wrong and what to do, when the phase is "failed". */
  error: string | null;
}

export interface UpdateStatus {
  build: BuildInfo;
  /**
   * Where the running build is published on GitHub: its release page for a stable build, or
   * its commit for a dev build, because each new dev build replaces the dev release. Null
   * when running from source.
   */
  buildUrl: string | null;
  settings: UpdateSettings;
  /** Why this host never checks for updates (running from source, turned off, no release key), or null. */
  disabled: string | null;
  /** Why "Update and restart" would refuse on this host, or null when it can install. */
  cannotInstall: string | null;
  checking: boolean;
  lastCheck: { at: number; error: string | null } | null;
  available: AvailableUpdate | null;
  progress: UpdateProgress | null;
  /** The last update that this host installed. */
  lastApplied: { from: string; to: string; at: number } | null;
}

export interface UpdateSettingsPatch {
  channel?: ReleaseChannel;
  autoCheck?: boolean;
}

export interface ApplyUpdateRequest {
  /** Install the channel's build even though it is older than the running one. */
  allowOlder?: boolean;
}

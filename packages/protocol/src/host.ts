/**
 * A data folder that `skishes backup restore` wrote. It stays inactive until the host owner
 * activates it: no scheduled tasks, summary retries, bots, push notifications, or automatic
 * update checks run, so that it never repeats the work of the host that it was copied from.
 * Fields are null when the marker file could not be read; the copy is still inactive.
 */
export interface RestoredCopy {
  restoredAt: number | null;
  /** When the backup was made, on the host that it came from. */
  backupCreatedAt: number | null;
  /** The Skishes version that made the backup. */
  backupVersion: string | null;
  /** Whether the backup carried sign-ins and saved secrets. */
  includesCredentials: boolean | null;
}

/** Host-wide state that every signed-in person can read. */
export interface HostState {
  /** Set while this host is a restored copy that the owner has not activated yet. */
  restoredCopy: RestoredCopy | null;
}

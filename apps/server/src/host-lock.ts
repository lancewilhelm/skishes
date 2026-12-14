import { Database } from "bun:sqlite";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BUILD } from "./build.ts";

/** Who holds a data folder, as the holder wrote it to `host.json`. Only messages use it. */
export interface HostOwner {
  pid: number;
  startedAt: number;
  version: string;
  url: string | null;
}

export class HostLockedError extends Error {
  /** One sentence that names the folder and the host that holds it. */
  readonly holder: string;

  constructor(readonly home: string, readonly owner: HostOwner | null) {
    const holder = `Another Skishes host is already using ${home}${owner ? ` (${describeOwner(owner)})` : ""}.`;
    super(`${holder} Only one host can use a data folder at a time. Stop that host first, or set SKISHES_HOME to a different folder.`);
    this.holder = holder;
  }
}

// Bun closes a database that nothing references when it collects garbage, and closing the
// connection releases the lock. This set keeps every held lock reachable until release().
const held = new Set<Database>();

/**
 * Keeps one Skishes host per data folder. The lock is an exclusive SQLite lock on
 * `host.lock`, so the operating system holds it for as long as the process lives: a crash
 * or `kill -9` releases it at once, and a paused process keeps it until it ends. That means
 * a second host can never take over from one that is still alive and might resume.
 *
 * The lock is a POSIX record lock, so it only protects a local disk. Closing any other file
 * handle on `host.lock` inside the holding process would release it too, so nothing in the
 * host may open that file except this class.
 */
export class HostLock {
  private db: Database | null;
  private readonly owner: HostOwner;

  private constructor(readonly home: string, db: Database) {
    this.db = db;
    held.add(db);
    this.owner = { pid: process.pid, startedAt: Date.now(), version: BUILD.version, url: null };
    this.writeOwner();
  }

  /** Takes the lock on `home`, or throws `HostLockedError` when another host holds it. */
  static take(home: string): HostLock {
    const db = new Database(join(home, "host.lock"), { create: true });
    try {
      db.run("PRAGMA locking_mode = EXCLUSIVE");
      // The lock file holds no data, so it needs no journal file beside it.
      db.run("PRAGMA journal_mode = MEMORY");
      // The transaction stays open for the life of the host, so the lock is never released early.
      db.run("BEGIN EXCLUSIVE");
    } catch (error) {
      db.close();
      if ((error as { code?: string }).code === "SQLITE_BUSY") throw new HostLockedError(home, readOwner(home));
      throw new Error(
        `Skishes could not lock ${join(home, "host.lock")}: ${(error as Error).message}. ` +
          "If no Skishes host is running, delete that file and start again.",
      );
    }
    return new HostLock(home, db);
  }

  /**
   * Takes the lock, and waits up to `waitMs` for another host to stop first. A service
   * manager can start the new process a moment before the old one has exited.
   */
  static async acquire(
    home: string,
    { waitMs = 0, onWait }: { waitMs?: number; onWait?: (error: HostLockedError) => void } = {},
  ): Promise<HostLock> {
    const deadline = Date.now() + waitMs;
    let waited = false;
    for (;;) {
      try {
        return HostLock.take(home);
      } catch (error) {
        if (!(error instanceof HostLockedError) || Date.now() >= deadline) throw error;
        if (!waited) onWait?.(error);
        waited = true;
        await Bun.sleep(Math.min(250, Math.max(0, deadline - Date.now())));
      }
    }
  }

  get held(): boolean {
    return this.db !== null;
  }

  /** Records the address that the host serves, so that a refused second host can name it. */
  setUrl(url: string): void {
    this.owner.url = url;
    if (this.db) this.writeOwner();
  }

  /** Releases the lock. Call it after the database closes. */
  release(): void {
    if (!this.db) return;
    held.delete(this.db);
    this.db.close();
    this.db = null;
    if (readOwner(this.home)?.pid === this.owner.pid) rmSync(join(this.home, "host.json"), { force: true });
  }

  private writeOwner(): void {
    try {
      writeFileSync(join(this.home, "host.json"), `${JSON.stringify(this.owner)}\n`, { mode: 0o600 });
    } catch {
      // The owner file only improves the message that a second host prints.
    }
  }
}

function readOwner(home: string): HostOwner | null {
  try {
    const owner = JSON.parse(readFileSync(join(home, "host.json"), "utf8")) as Partial<HostOwner>;
    if (typeof owner.pid !== "number" || typeof owner.startedAt !== "number") return null;
    return {
      pid: owner.pid,
      startedAt: owner.startedAt,
      version: typeof owner.version === "string" ? owner.version : "unknown",
      url: typeof owner.url === "string" ? owner.url : null,
    };
  } catch {
    return null;
  }
}

function describeOwner(owner: HostOwner): string {
  const parts = [`process ${owner.pid}`, `started ${new Date(owner.startedAt).toLocaleString()}`];
  if (owner.url) parts.push(owner.url);
  return parts.join(", ");
}

import { Database } from "bun:sqlite";
import { createHash, randomBytes } from "node:crypto";
import { accessSync, chmodSync, constants, copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { open } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type {
  AvailableUpdate,
  BuildInfo,
  PruneBackupsResult,
  ReleaseChannel,
  UpdateBackups,
  UpdateProgress,
  UpdateSettings,
  UpdateSettingsPatch,
  UpdateStatus,
} from "@skishes/protocol";
import { compareVersions, parseManifest, type ReleaseManifest, verifySignature } from "./release.ts";
import type { Store } from "./store.ts";
import { backupFolderName, pruneUpdateBackups, summarizePrune, summarizeUpdateBackups } from "./update-backups.ts";

/** Where releases live. Hosts read the manifests through GitHub's download links, which need no token. */
const DEFAULT_RELEASE_BASE = "https://github.com/lancewilhelm/skishes/releases";

const MINUTE = 60_000;
const DEFAULT_INTERVALS = { stable: 60 * MINUTE, dev: 15 * MINUTE, retry: 5 * MINUTE };
const REQUEST_TIMEOUT_MS = 30_000;
const DOWNLOAD_TIMEOUT_MS = 10 * MINUTE;
/** How long a new build must run before Skishes counts its update as good and deletes old backups. */
const PRUNE_DELAY_MS = MINUTE;
/** The host setting that names the update whose old backups were already pruned. */
const PRUNED_AFTER = "update-backups-pruned-after";

/** A refusal that the owner can act on. The message says what to do. */
export class UpdateError extends Error {
  constructor(
    message: string,
    readonly status = 409,
  ) {
    super(message);
    this.name = "UpdateError";
  }
}

export interface UpdaterOptions {
  store: Store;
  /** SKISHES_HOME. Downloads go to updates/ and database backups to backups/. */
  home: string;
  build: BuildInfo;
  /** The PEM public key that manifests must be signed with, or null when this build has none. */
  publicKey: string | null;
  /** Stands for https://github.com/<owner>/<repo>/releases. */
  baseUrl?: string;
  /** "<os>-<arch>", such as "linux-x64". */
  target?: string;
  /** The binary that an update replaces. */
  execPath?: string;
  /** The service manager that restarts Skishes (SKISHES_SERVICE), or null when Skishes does not run as a service. */
  service: string | null;
  /** SKISHES_DISABLE_UPDATES turns the updater off completely. */
  disabled: boolean;
  fetch?: (input: string, init?: RequestInit) => Promise<Response>;
  /** Stops the host so that the service manager starts the new binary. */
  restart: () => void;
  /** How long after start, or after the owner turns checks on, the first automatic check waits. */
  firstCheckDelayMs?: number;
  intervals?: { stable: number; dev: number; retry: number };
  /** Called after each check finishes and after the settings change, so the owner's tabs can refresh. */
  onChange?: () => void;
  /** How long after start a build that an update installed waits before it deletes old backups. */
  pruneDelayMs?: number;
  /** Writes to the host log. */
  log?: (level: "info" | "warn", message: string) => void;
}

interface CachedManifest {
  etag: string;
  manifest: ReleaseManifest;
}

/** Checks a release channel for a new build, downloads it, and installs it. One per host. */
export class Updater {
  private readonly baseUrl: string;
  private readonly target: string;
  private readonly execPath: string;
  private readonly fetchImpl: (input: string, init?: RequestInit) => Promise<Response>;
  private readonly intervals: { stable: number; dev: number; retry: number };
  private readonly cache = new Map<ReleaseChannel, CachedManifest>();
  private checking: Promise<void> | null = null;
  private applying: Promise<UpdateStatus> | null = null;
  private lastCheck: { at: number; error: string | null } | null = null;
  private available: AvailableUpdate | null = null;
  private progress: UpdateProgress | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pruneTimer: ReturnType<typeof setTimeout> | null = null;
  private pruning: Promise<PruneBackupsResult> | null = null;
  private failures = 0;
  private started = false;

  constructor(private readonly options: UpdaterOptions) {
    this.baseUrl = (options.baseUrl || DEFAULT_RELEASE_BASE).replace(/\/+$/, "");
    this.target = options.target ?? `${process.platform}-${process.arch}`;
    this.execPath = options.execPath ?? process.execPath;
    this.fetchImpl = options.fetch ?? ((input, init) => fetch(input, init));
    this.intervals = options.intervals ?? DEFAULT_INTERVALS;
  }

  /** Why this host never checks for updates, or null when it can. */
  private disabledReason(): string | null {
    if (this.options.build.channel === "source") {
      return "This host runs from source, so it never updates itself. Pull the new code and restart it instead.";
    }
    if (this.options.disabled) return "Updates are turned off on this host, because SKISHES_DISABLE_UPDATES is set.";
    if (!this.options.publicKey) return "This build has no release key, so it cannot check for updates.";
    return null;
  }

  /** Why an install would refuse, or null when it can go ahead. */
  private cannotInstall(): string | null {
    const disabled = this.disabledReason();
    if (disabled) return disabled;
    if (!this.options.service) {
      return "Skishes can install updates only when it runs as a service. Run `skishes service install` once, then try again.";
    }
    const folder = dirname(this.execPath);
    try {
      accessSync(folder, constants.W_OK);
      accessSync(this.execPath, constants.W_OK);
    } catch {
      return `Skishes cannot replace ${this.execPath}. Make that file and the folder ${folder} writable by the account that runs Skishes.`;
    }
    return null;
  }

  private settings(): UpdateSettings {
    const channel = this.options.build.channel;
    return this.options.store.getUpdateSettings(channel === "dev" ? "dev" : "stable");
  }

  status(): UpdateStatus {
    return {
      build: this.options.build,
      buildUrl: this.buildUrl(),
      settings: this.settings(),
      disabled: this.disabledReason(),
      cannotInstall: this.cannotInstall(),
      checking: this.checking !== null,
      lastCheck: this.lastCheck,
      available: this.available,
      progress: this.progress,
      lastApplied: this.options.store.getLastAppliedUpdate(),
    };
  }

  /** The running build's release page, or its commit for a dev build. */
  private buildUrl(): string | null {
    const { channel, version, commit } = this.options.build;
    if (channel === "stable") return `${this.baseUrl}/tag/v${version}`;
    if (channel === "dev" && commit) return `${this.baseUrl.replace(/\/releases$/, "")}/commit/${commit}`;
    return null;
  }

  saveSettings(patch: UpdateSettingsPatch): UpdateStatus {
    const before = this.settings();
    const next = { ...before, ...patch };
    this.options.store.saveUpdateSettings(next);
    if (next.channel !== before.channel) {
      this.available = null;
      this.lastCheck = null;
    }
    if (next.autoCheck !== before.autoCheck || next.channel !== before.channel) {
      this.failures = 0;
      this.plan(this.options.firstCheckDelayMs ?? 10_000);
    }
    this.options.onChange?.();
    return this.status();
  }

  /**
   * Starts automatic checks, if the owner turned them on. Nothing is fetched otherwise. When this
   * build was just installed by an update, it also deletes old backups once it has run for a minute.
   */
  start(): void {
    this.started = true;
    this.plan(this.options.firstCheckDelayMs ?? 10_000);
    if (this.pruneTimer) clearTimeout(this.pruneTimer);
    this.pruneTimer = setTimeout(() => {
      this.pruneTimer = null;
      void this.pruneAfterUpdate();
    }, this.options.pruneDelayMs ?? PRUNE_DELAY_MS);
    this.pruneTimer.unref?.();
  }

  stop(): void {
    this.started = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.pruneTimer) clearTimeout(this.pruneTimer);
    this.pruneTimer = null;
  }

  /** The backups that the updater made before each update. */
  backups(): Promise<UpdateBackups> {
    return summarizeUpdateBackups(this.options.home);
  }

  /**
   * Deletes all but the newest `keep` backups (the saved setting when left out). The backup made
   * before this build was installed always stays, because a rollback names it. Refuses while an
   * update installs, because that writes a new backup. Two requests at once share one prune.
   */
  pruneBackups(keep?: number): Promise<PruneBackupsResult> {
    if (this.applying) throw new UpdateError("An update is installing. Delete old backups after it finishes.");
    const count = keep ?? this.settings().keepBackups;
    if (!Number.isInteger(count) || count < 1) {
      throw new UpdateError("Choose how many backups to keep, at least 1. The setting keeps every backup now.", 400);
    }
    this.pruning ??= pruneUpdateBackups(this.options.home, {
      keep: count,
      protect: [backupFolderName(this.options.build.version)],
    })
      .then((result) => ({
        removed: result.removed,
        failed: result.failed,
        freedBytes: result.freedBytes,
        backups: summarizePrune(result),
      }))
      .finally(() => {
        this.pruning = null;
      });
    return this.pruning;
  }

  /**
   * Deletes old backups once after an update, when the build that the update installed has started
   * and run for a while. A build that fails to start never gets here, so its backups stay.
   */
  async pruneAfterUpdate(): Promise<PruneBackupsResult | null> {
    const applied = this.options.store.getLastAppliedUpdate();
    if (!applied || applied.to !== this.options.build.version) return null;
    const marker = `${applied.to}@${applied.at}`;
    if (this.options.store.hostSetting(PRUNED_AFTER) === JSON.stringify(marker)) return null;
    const keep = this.settings().keepBackups;
    let result: PruneBackupsResult | null = null;
    if (keep > 0) {
      try {
        result = await this.pruneBackups(keep);
      } catch (error) {
        // An install started first. The next update prunes instead.
        this.options.log?.("warn", `Skishes did not delete old update backups: ${errorText(error)}`);
        return null;
      }
      if (result.removed.length > 0) {
        this.options.log?.(
          "info",
          `Skishes deleted ${result.removed.length} old update ${result.removed.length === 1 ? "backup" : "backups"} ` +
            `and kept the newest ${keep}.`,
        );
      }
      for (const { name, error } of result.failed) {
        this.options.log?.("warn", `Skishes could not delete the update backup ${name}: ${error}`);
      }
    }
    this.options.store.saveHostSetting(PRUNED_AFTER, marker);
    return result;
  }

  private plan(delayMs: number): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.started || this.disabledReason() || !this.settings().autoCheck) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.check().then(
        (status) => {
          const interval = this.intervals[status.settings.channel];
          if (status.lastCheck?.error) {
            this.failures++;
            this.plan(Math.min(this.intervals.retry * 2 ** (this.failures - 1), interval));
          } else {
            this.failures = 0;
            this.plan(interval);
          }
        },
        () => this.plan(this.intervals.retry),
      );
    }, delayMs);
    this.timer.unref?.();
  }

  /** Reads the channel's manifest and records whether it offers another build. */
  check(): Promise<UpdateStatus> {
    const disabled = this.disabledReason();
    if (disabled) throw new UpdateError(disabled);
    this.checking ??= this.runCheck().finally(() => {
      this.checking = null;
      this.options.onChange?.();
    });
    // Callers that ask during a check share it, and each reads the status after it ends.
    return this.checking.then(() => this.status());
  }

  private async runCheck(): Promise<void> {
    const channel = this.settings().channel;
    try {
      const manifest = await this.fetchManifest(channel);
      if (this.settings().channel === channel) {
        this.available = this.offer(manifest);
        this.lastCheck = { at: Date.now(), error: null };
      }
    } catch (error) {
      if (this.settings().channel === channel) {
        this.lastCheck = { at: Date.now(), error: errorText(error) };
      }
    }
  }

  /** The channel's build, unless it is the build that runs now. */
  private offer(manifest: ReleaseManifest): AvailableUpdate | null {
    const build = this.options.build;
    if (manifest.commit === build.commit && manifest.version === build.version) return null;
    const tag = manifest.channel === "dev" ? "dev" : `v${manifest.version}`;
    return {
      version: manifest.version,
      channel: manifest.channel,
      commit: manifest.commit,
      publishedAt: manifest.publishedAt,
      releaseUrl: `${this.baseUrl}/tag/${tag}`,
      older: compareVersions(manifest.version, build.version) < 0,
    };
  }

  private manifestUrl(channel: ReleaseChannel): string {
    return channel === "dev" ? `${this.baseUrl}/download/dev/manifest.json` : `${this.baseUrl}/latest/download/manifest.json`;
  }

  /** A plain GET that says only which version and channel ask. */
  private get(url: string, headers: Record<string, string> = {}, timeoutMs = REQUEST_TIMEOUT_MS): Promise<Response> {
    const { version, channel } = this.options.build;
    return this.fetchImpl(url, {
      headers: { "user-agent": `skishes/${version} (${channel})`, ...headers },
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
    });
  }

  private async fetchManifest(channel: ReleaseChannel): Promise<ReleaseManifest> {
    const url = this.manifestUrl(channel);
    const cached = this.cache.get(channel);
    let res: Response;
    try {
      res = await this.get(url, cached ? { "if-none-match": cached.etag } : {});
    } catch {
      throw new UpdateError(`Skishes could not reach ${new URL(url).host}. Check this host's internet connection, then try again.`);
    }
    if (res.status === 304 && cached) return cached.manifest;
    if (!res.ok) {
      throw new UpdateError(
        res.status === 404
          ? `The ${channel} channel has no release yet.`
          : `The ${channel} channel answered with HTTP ${res.status}. Try again later.`,
      );
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    const sig = await this.get(`${url}.sig`).catch(() => null);
    if (!sig?.ok) throw new UpdateError(`The ${channel} channel's release has no signature. Try again later.`);
    if (!verifySignature(bytes, await sig.text(), this.options.publicKey!)) {
      throw new UpdateError(
        "The release's signature does not match Skishes' release key, so Skishes did not use it. Try again later, and report it if it keeps happening.",
      );
    }
    const manifest = parseManifest(bytes);
    if (!manifest) throw new UpdateError("The release uses a manifest format that this build does not know. Update Skishes by hand.");
    if (manifest.channel !== channel) {
      throw new UpdateError(`The ${channel} channel offered a ${manifest.channel} build, so Skishes did not use it.`);
    }
    const etag = res.headers.get("etag");
    if (etag) this.cache.set(channel, { etag, manifest });
    return manifest;
  }

  /**
   * Installs the channel's build and restarts. Clicks while an install runs share it. Refusals
   * that the owner must fix first throw an UpdateError; later failures end in the "failed" phase.
   */
  apply(options: { allowOlder?: boolean } = {}): Promise<UpdateStatus> {
    if (this.applying) return this.applying;
    if (this.progress?.phase === "restarting") return Promise.resolve(this.status());
    const refusal = this.cannotInstall();
    if (refusal) throw new UpdateError(refusal);
    this.progress = { phase: "checking", version: null, error: null };
    this.applying = this.install(options.allowOlder === true).finally(() => {
      this.applying = null;
    });
    return this.applying;
  }

  private async install(allowOlder: boolean): Promise<UpdateStatus> {
    const folder = dirname(this.execPath);
    const name = basename(this.execPath);
    // Only one install runs at a time, so temporary files from an earlier, interrupted one are stale.
    for (const entry of readdirSync(folder)) {
      if (entry.startsWith(`.${name}.new-`) || entry.startsWith(`.${name}.previous-`)) rmSync(join(folder, entry), { force: true });
    }
    const staged = join(folder, `.${name}.new-${randomBytes(4).toString("hex")}`);
    let version: string | null = null;
    try {
      const settings = this.settings();
      const manifest = await this.fetchManifest(settings.channel);
      version = manifest.version;
      const offered = this.offer(manifest);
      if (!offered) throw new UpdateError(`This host already runs ${manifest.version}.`);
      if (offered.older && !allowOlder) {
        throw new UpdateError(`${manifest.version} is older than this build. Confirm that you want to install it.`);
      }
      const onDisk = this.options.store.schemaVersionOnDisk();
      if (manifest.schemaVersion < onDisk) {
        throw new UpdateError(
          `${manifest.version} reads database schema ${manifest.schemaVersion}, but this database is already at schema ${onDisk}. ` +
            "Skishes does not install a build that cannot read the database.",
        );
      }
      const asset = manifest.assets[this.target];
      if (!asset) throw new UpdateError(`${manifest.version} has no build for ${this.target}.`);

      this.progress = { phase: "downloading", version, error: null };
      const updates = join(this.options.home, "updates");
      mkdirSync(updates, { recursive: true, mode: 0o700 });
      const download = join(updates, `${asset.name}-${manifest.version}`);
      if (!(await matches(download, asset))) {
        const tag = manifest.channel === "dev" ? "dev" : `v${manifest.version}`;
        await this.download(`${this.baseUrl}/download/${tag}/${asset.name}`, download, asset);
      }

      this.progress = { phase: "backing-up", version, error: null };
      const backups = join(this.options.home, "backups", backupFolderName(manifest.version));
      mkdirSync(backups, { recursive: true, mode: 0o700 });
      const partial = join(backups, "skishes.db.partial");
      rmSync(partial, { force: true });
      this.options.store.backupTo(partial);
      renameSync(partial, join(backups, "skishes.db"));

      this.progress = { phase: "verifying", version, error: null };
      copyFileSync(download, staged);
      chmodSync(staged, 0o755);
      const reported = readBuild(staged);
      const expected = { version: manifest.version, channel: manifest.channel, commit: manifest.commit };
      if (
        !reported ||
        reported.version !== expected.version ||
        reported.channel !== expected.channel ||
        reported.commit !== expected.commit ||
        reported.schemaVersion !== manifest.schemaVersion
      ) {
        throw new UpdateError(
          `The downloaded build reports ${reported ? reported.version : "nothing"}, not ${manifest.version}, so Skishes did not install it.`,
        );
      }

      this.progress = { phase: "installing", version, error: null };
      const previous = join(folder, `.${name}.previous-${randomBytes(4).toString("hex")}`);
      copyFileSync(this.execPath, previous);
      renameSync(previous, join(folder, `${name}.previous`));
      renameSync(staged, this.execPath);
      this.options.store.recordAppliedUpdate(settings, this.options.build.version, manifest.version);
      rmSync(download, { force: true });

      this.progress = { phase: "restarting", version, error: null };
      this.options.restart();
    } catch (error) {
      rmSync(staged, { force: true });
      this.progress = { phase: "failed", version, error: errorText(error) };
    }
    return this.status();
  }

  private async download(url: string, path: string, asset: { size: number; sha256: string }): Promise<void> {
    const partial = `${path}.partial`;
    const res = await this.get(url, {}, DOWNLOAD_TIMEOUT_MS).catch(() => null);
    if (!res?.ok || !res.body) {
      throw new UpdateError(`Skishes could not download the update${res ? ` (HTTP ${res.status})` : ""}. Try again later.`);
    }
    const hash = createHash("sha256");
    let size = 0;
    const file = await open(partial, "w", 0o700);
    try {
      for await (const chunk of res.body) {
        size += chunk.byteLength;
        if (size > asset.size) break;
        hash.update(chunk);
        await file.write(chunk);
      }
    } finally {
      await file.close();
    }
    if (size !== asset.size || hash.digest("hex") !== asset.sha256) {
      rmSync(partial, { force: true });
      throw new UpdateError("The download's size or checksum does not match the signed release, so Skishes did not use it. Try again.");
    }
    renameSync(partial, path);
  }
}

/** Whether a finished download is already on disk, so that a retry does not fetch it again. */
async function matches(path: string, asset: { size: number; sha256: string }): Promise<boolean> {
  if (!existsSync(path)) return false;
  const file = Bun.file(path);
  if (file.size !== asset.size) return false;
  return createHash("sha256").update(new Uint8Array(await file.arrayBuffer())).digest("hex") === asset.sha256;
}

/** What a binary reports with `skishes version --json`, or null when it does not answer. */
function readBuild(binary: string): BuildInfo | null {
  try {
    const proc = Bun.spawnSync([binary, "version", "--json"], { stdout: "pipe", stderr: "pipe", timeout: 30_000 });
    if (proc.exitCode !== 0) return null;
    return JSON.parse(proc.stdout.toString()) as BuildInfo;
  } catch {
    return null;
  }
}

function errorText(error: unknown): string {
  if (error instanceof UpdateError) return error.message;
  return `Skishes could not finish: ${error instanceof Error ? error.message : String(error)}`;
}

/**
 * Puts `<binary>.previous` back in place of the binary, keeps the replaced one as the new
 * `.previous`, and restarts the service. Refuses when the database was migrated past what the
 * previous build knows, because that build cannot read it.
 */
export function rollback(input: {
  execPath: string;
  home: string;
  restart: () => string;
  /** The running build, which names the backup made before it was installed. */
  build?: BuildInfo;
}): string {
  const folder = dirname(input.execPath);
  const name = basename(input.execPath);
  const previous = join(folder, `${name}.previous`);
  if (!existsSync(previous)) throw new UpdateError(`There is no ${previous} to roll back to.`);
  const target = readBuild(previous);
  if (!target) throw new UpdateError(`${previous} does not run, so Skishes cannot roll back to it.`);

  const dbPath = join(input.home, "skishes.db");
  if (existsSync(dbPath)) {
    const db = new Database(dbPath, { readonly: true });
    const onDisk = (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
    db.close();
    if (onDisk > target.schemaVersion) {
      const backup = input.build ? join(input.home, "backups", backupFolderName(input.build.version)) : join(input.home, "backups");
      throw new UpdateError(
        `${target.version} reads database schema ${target.schemaVersion}, but the database is at schema ${onDisk}. ` +
          `To go back, stop Skishes, replace ${dbPath} with the copy in ${backup}, delete skishes.db-wal and skishes.db-shm, ` +
          "and then run this command again. Changes made since the update are lost.",
      );
    }
  }

  const replaced = join(folder, `.${name}.rollback-${randomBytes(4).toString("hex")}`);
  copyFileSync(input.execPath, replaced);
  renameSync(previous, input.execPath);
  renameSync(replaced, previous);
  return `Rolled back to Skishes ${target.version}. The build that it replaced is now ${previous}.\n${input.restart()}`;
}

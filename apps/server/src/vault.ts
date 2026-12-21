import { Database } from "bun:sqlite";
import { createHash, randomBytes } from "node:crypto";
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Agent, AgentCreate, Agents, VaultProfile } from "./agents.ts";
import { type Store, vaultKey } from "./store.ts";
import {
  encodeVault,
  newKey,
  newRecoveryKey,
  newScryptParams,
  open,
  parseRecoveryKey,
  passcodeKey,
  passcodeProblem,
  type PasscodeKind,
  readVaultHeader,
  recoveryKeyKey,
  seal,
  type VaultHeader,
  vaultKeyAad,
  VaultCryptoError,
} from "./vault-crypto.ts";

/**
 * Locked Skishes. Each one keeps its rows in a vault: a whole SQLite database, encrypted in
 * `people/<person>/agents/<agent>/vault.bin`. While it is open, the store answers the Skish's calls
 * from the decrypted copy in memory (see store-vaults.ts), and this service saves it back at most
 * once a second. See "Locked Skishes" in docs/spec.md.
 */

/** The wrong tries before the host makes a person wait. */
const FREE_TRIES = 5;
const FIRST_WAIT_MS = 30_000;
const LONGEST_WAIT_MS = 15 * 60_000;
/** How long after a change the host saves a vault. */
const SAVE_DELAY_MS = 1_000;
/** An unlock ends after this long without activity in the Skish. */
export const UNLOCK_IDLE_MS = 5 * 60_000;
/** An unlock ends after the session's pages have been hidden for this long. */
export const UNLOCK_HIDDEN_MS = 60_000;
/** How often the host ends unlocks that expired, and closes vaults that nobody has unlocked. */
const SWEEP_MS = 10_000;
const PRIVATE_KEY_AAD = (personId: string) => `skishes private key ${personId}`;

/** A wrong passcode, a wait after too many, or a passcode that the person has not set yet. */
export class PasscodeError extends Error {
  constructor(message: string, readonly retryAt: number | null = null) {
    super(message);
  }
}

/** The host's device key, kept outside the data folder, which a six-digit code needs. */
export interface DeviceKeys {
  read(): Buffer | null;
  create(): Buffer;
}

/** Keeps the device key in a file with mode 0600, outside the data folder. */
export class FileDeviceKeys implements DeviceKeys {
  constructor(readonly path: string) {}

  read(): Buffer | null {
    if (!existsSync(this.path)) return null;
    const key = Buffer.from(readFileSync(this.path, "utf8").trim(), "hex");
    return key.length === 32 ? key : null;
  }

  create(): Buffer {
    const existing = this.read();
    if (existing) return existing;
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const key = randomBytes(32);
    const staged = `${this.path}.${process.pid}.tmp`;
    const fd = openSync(staged, "w", 0o600);
    try {
      writeSync(fd, key.toString("hex"));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(staged, this.path);
    return key;
  }
}

/** Keeps the device key in the macOS login Keychain, with the `security` command. */
export class KeychainDeviceKeys implements DeviceKeys {
  private static readonly SERVICE = "dev.skishes.device-key";

  constructor(private readonly account: string) {}

  read(): Buffer | null {
    const found = Bun.spawnSync(["security", "find-generic-password", "-s", KeychainDeviceKeys.SERVICE, "-a", this.account, "-w"], {
      stdout: "pipe",
      stderr: "ignore",
    });
    if (found.exitCode !== 0) return null;
    const key = Buffer.from(found.stdout.toString().trim(), "hex");
    return key.length === 32 ? key : null;
  }

  create(): Buffer {
    const existing = this.read();
    if (existing) return existing;
    const key = randomBytes(32);
    const added = Bun.spawnSync(
      ["security", "add-generic-password", "-U", "-s", KeychainDeviceKeys.SERVICE, "-a", this.account, "-l", "Skishes device key", "-w", key.toString("hex")],
      { stdout: "ignore", stderr: "pipe" },
    );
    if (added.exitCode !== 0) throw new Error(`Skishes could not save its device key in the Keychain: ${added.stderr.toString().trim()}`);
    return key;
  }
}

/**
 * The device key store for a data folder. `SKISHES_DEVICE_KEY_FILE` names a file, for tests and
 * for hosts without a Keychain. Otherwise macOS uses the Keychain, and Linux a file under
 * `~/.config/skishes/`. Each data folder has its own key.
 */
export function hostDeviceKeys(home: string, env: Record<string, string | undefined> = process.env): DeviceKeys {
  if (env.SKISHES_DEVICE_KEY_FILE) return new FileDeviceKeys(env.SKISHES_DEVICE_KEY_FILE);
  const account = createHash("sha256").update(home).digest("hex").slice(0, 24);
  if (process.platform === "darwin") return new KeychainDeviceKeys(account);
  const config = env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return new FileDeviceKeys(join(config, "skishes", `device-key-${account}`));
}

interface OpenVault {
  db: Database;
  key: Buffer;
  header: VaultHeader;
  /** SQLite's count of changes when the vault was last saved. */
  savedChanges: number;
  timer: ReturnType<typeof setTimeout> | null;
}

export interface VaultsOptions {
  store: Store;
  agents: Agents;
  deviceKeys: DeviceKeys;
  now?: () => number;
  saveDelayMs?: number;
  idleMs?: number;
  hiddenMs?: number;
  /** How often to end expired unlocks, or 0 to only do it when `sweep` is called. */
  sweepMs?: number;
}

/** One browser session's unlock of one locked Skish. */
interface Unlock {
  lastActive: number;
}

export class Vaults implements VaultProfile {
  private readonly open = new Map<string, OpenVault>();
  /** For each open vault, the sessions that unlocked it. They live only in memory. */
  private readonly unlocks = new Map<string, Map<string, Unlock>>();
  /** For each session, its pages and whether each is visible, with the time that the last one was hidden. */
  private readonly pages = new Map<string, { visible: Set<string>; hiddenSince: number | null }>();
  private readonly now: () => number;
  private readonly saveDelayMs: number;
  private readonly idleMs: number;
  private readonly hiddenMs: number;
  private sweeper: ReturnType<typeof setInterval> | null = null;
  /** Whether a locked Skish has a turn running, so that its vault stays open until the turn saves. */
  isBusy: (personId: string, agentId: string) => boolean = () => false;
  /** Called when the person's unlocks changed, so that their pages can ask again. */
  onUnlocksChanged: (personId: string) => void = () => {};

  constructor(private readonly options: VaultsOptions) {
    this.now = options.now ?? Date.now;
    this.saveDelayMs = options.saveDelayMs ?? SAVE_DELAY_MS;
    this.idleMs = options.idleMs ?? UNLOCK_IDLE_MS;
    this.hiddenMs = options.hiddenMs ?? UNLOCK_HIDDEN_MS;
    options.store.onVaultUse = (key, session) => {
      this.scheduleSave(key);
      if (session) this.touchKey(key, session);
    };
    options.agents.useVaultProfile(this);
    const sweepMs = options.sweepMs ?? SWEEP_MS;
    if (sweepMs > 0) {
      this.sweeper = setInterval(() => this.sweep(), sweepMs);
      this.sweeper.unref?.();
    }
  }

  /** Tells the store which of the people's Skishes are locked. Call once at start. */
  start(people: readonly string[]): void {
    for (const personId of people) {
      for (const agent of this.options.agents.list(personId)) {
        if (agent.locked) this.options.store.setLocked(personId, agent.id, true);
      }
    }
  }

  // The passcode

  hasPasscode(personId: string): boolean {
    return this.options.store.getPrivateKey(personId) !== null;
  }

  passcodeKind(personId: string): PasscodeKind | null {
    return this.options.store.getPrivateKey(personId)?.kind ?? null;
  }

  status(personId: string): { set: boolean; kind: PasscodeKind | null; retryAt: number | null } {
    const stored = this.options.store.getPrivateKey(personId);
    const retryAt = stored?.retryAt ?? null;
    return { set: stored !== null, kind: stored?.kind ?? null, retryAt: retryAt !== null && retryAt > this.now() ? retryAt : null };
  }

  /**
   * Sets a person's first passcode, makes their private key, and returns the recovery key, which
   * Skishes shows once. Refuses when the person already has a passcode.
   */
  async setPasscode(personId: string, passcode: string, kind: PasscodeKind): Promise<{ recoveryKey: string }> {
    if (this.hasPasscode(personId)) throw new PasscodeError("You already have a private passcode. Change it instead.");
    const privateKey = newKey();
    try {
      const recoveryKey = newRecoveryKey();
      await this.savePrivateKey(personId, privateKey, passcode, kind, parseRecoveryKey(recoveryKey)!);
      return { recoveryKey };
    } finally {
      privateKey.fill(0);
    }
  }

  /**
   * Changes a person's passcode, from the current passcode or from their recovery key. Their
   * vaults keep their own keys, so nothing else is rewritten. The recovery key stays the same.
   */
  async changePasscode(
    personId: string,
    proof: { passcode: string } | { recoveryKey: string },
    next: { passcode: string; kind: PasscodeKind },
  ): Promise<void> {
    const privateKey = "passcode" in proof ? await this.unlockPrivateKey(personId, proof.passcode) : this.recoverPrivateKey(personId, proof.recoveryKey);
    try {
      const stored = this.options.store.getPrivateKey(personId)!;
      // The recovery key wraps the same private key, so its wrap stays as it is.
      await this.savePrivateKey(personId, privateKey, next.passcode, next.kind, null, stored.recoveryWrap);
    } finally {
      privateKey.fill(0);
    }
  }

  private async savePrivateKey(
    personId: string,
    privateKey: Buffer,
    passcode: string,
    kind: PasscodeKind,
    recovery: Buffer | null,
    keptRecoveryWrap?: string,
  ): Promise<void> {
    const problem = passcodeProblem(passcode, kind);
    if (problem) throw new PasscodeError(problem);
    const kdf = newScryptParams();
    const device = kind === "code" ? this.options.deviceKeys.create() : null;
    const wrapKey = await passcodeKey(passcode, kdf, device);
    try {
      const recoveryWrap = keptRecoveryWrap
        ?? seal(recoveryKeyKey(recovery!), privateKey, PRIVATE_KEY_AAD(personId)).toString("base64");
      this.options.store.savePrivateKey({
        personId,
        kind,
        kdf,
        device: device !== null,
        passcodeWrap: seal(wrapKey, privateKey, PRIVATE_KEY_AAD(personId)).toString("base64"),
        recoveryWrap,
      }, this.now());
    } finally {
      wrapKey.fill(0);
    }
  }

  /** Unwraps a person's private key with their passcode, counting wrong tries. */
  private async unlockPrivateKey(personId: string, passcode: string): Promise<Buffer> {
    const stored = this.options.store.getPrivateKey(personId);
    if (!stored) throw new PasscodeError("Set a private passcode on the You page first.");
    const now = this.now();
    if (stored.retryAt !== null && stored.retryAt > now) {
      throw new PasscodeError(`Too many wrong tries. Try again in ${waitText(stored.retryAt - now)}.`, stored.retryAt);
    }
    let device: Buffer | null = null;
    if (stored.device) {
      device = this.options.deviceKeys.read();
      if (!device) throw new PasscodeError("This host does not have the device key for your six-digit code. Use your recovery key to set a new passcode.");
    }
    const wrapKey = await passcodeKey(passcode, stored.kdf, device);
    try {
      const privateKey = open(wrapKey, Buffer.from(stored.passcodeWrap, "base64"), PRIVATE_KEY_AAD(personId));
      this.options.store.recordPasscodeTry(personId, true, null);
      return privateKey;
    } catch (error) {
      if (!(error instanceof VaultCryptoError)) throw error;
      const failed = stored.failedTries + 1;
      const retryAt = failed >= FREE_TRIES ? now + Math.min(LONGEST_WAIT_MS, FIRST_WAIT_MS * 2 ** (failed - FREE_TRIES)) : null;
      this.options.store.recordPasscodeTry(personId, false, retryAt);
      throw new PasscodeError(
        retryAt ? `That passcode is wrong. Try again in ${waitText(retryAt - now)}.` : "That passcode is wrong.",
        retryAt,
      );
    } finally {
      wrapKey.fill(0);
    }
  }

  private recoverPrivateKey(personId: string, typed: string): Buffer {
    const stored = this.options.store.getPrivateKey(personId);
    if (!stored) throw new PasscodeError("Set a private passcode on the You page first.");
    const recovery = parseRecoveryKey(typed);
    if (!recovery) throw new PasscodeError("A recovery key has 24 letters and digits.");
    const key = recoveryKeyKey(recovery);
    try {
      return open(key, Buffer.from(stored.recoveryWrap, "base64"), PRIVATE_KEY_AAD(personId));
    } catch (error) {
      if (error instanceof VaultCryptoError) throw new PasscodeError("That recovery key is wrong.");
      throw error;
    } finally {
      key.fill(0);
    }
  }

  // Vaults

  vaultPath(personId: string, agentId: string): string {
    return join(this.options.agents.personAgentsRoot(personId), agentId, "vault.bin");
  }

  isOpen(personId: string, agentId: string): boolean {
    return this.open.has(vaultKey(personId, agentId));
  }

  /**
   * Creates a locked Skish with its vault, and leaves the vault open. The passcode is checked
   * before anything is written.
   */
  async createAgent(personId: string, input: AgentCreate, passcode: string, session?: string): Promise<Agent> {
    const privateKey = await this.unlockPrivateKey(personId, passcode);
    try {
      this.options.agents.validateCreate(input, personId);
      const created = this.options.agents.create({ ...input, instructions: "" }, personId, undefined, { locked: true });
      const key = newKey();
      const header: VaultHeader = {
        version: 1,
        personId,
        agentId: created.id,
        key: seal(privateKey, key, vaultKeyAad(personId, created.id)).toString("base64"),
      };
      this.options.store.setLocked(personId, created.id, true);
      this.attach(personId, created.id, new Database(":memory:", { strict: true }), key, header);
      const vault = vaultKey(personId, created.id);
      if (session) {
        this.unlocks.set(vault, new Map([[session, { lastActive: this.now() }]]));
        this.onUnlocksChanged(personId);
      }
      // The request that creates the Skish started before it existed, so it reads the vault as the Skish.
      return this.options.store.asViewer({ session: null, vaults: new Set([vault]) }, () => {
        this.setInstructions(personId, created.id, input.instructions);
        this.save(personId, created.id);
        return this.options.agents.get(created.id, personId)!;
      });
    } finally {
      privateKey.fill(0);
    }
  }

  /** Opens a locked Skish's vault with the person's passcode. Opening an open vault only checks the passcode. */
  async openVault(personId: string, agentId: string, passcode: string): Promise<void> {
    const privateKey = await this.unlockPrivateKey(personId, passcode);
    try {
      if (this.isOpen(personId, agentId)) return;
      const file = readFileSync(this.vaultPath(personId, agentId));
      const { header, prefix, body } = readVaultHeader(file);
      if (header.personId !== personId || header.agentId !== agentId) throw new VaultCryptoError("This vault belongs to another Skish.");
      const key = open(privateKey, Buffer.from(header.key, "base64"), vaultKeyAad(personId, agentId));
      const plain = open(key, body, prefix);
      const db = Database.deserialize(plain, { strict: true });
      plain.fill(0);
      this.attach(personId, agentId, db, key, header);
    } finally {
      privateKey.fill(0);
    }
  }

  private attach(personId: string, agentId: string, db: Database, key: Buffer, header: VaultHeader): void {
    this.options.store.attachVault(personId, agentId, db);
    this.open.set(vaultKey(personId, agentId), { db, key, header, savedChanges: -1, timer: null });
  }

  /** Saves a vault and closes it, so that its rows are only in the encrypted file. */
  closeVault(personId: string, agentId: string): void {
    const key = vaultKey(personId, agentId);
    const vault = this.open.get(key);
    if (!vault) return;
    this.save(personId, agentId);
    this.options.store.detachVault(personId, agentId);
    this.open.delete(key);
    vault.db.close();
    vault.key.fill(0);
  }

  /** Saves and closes every open vault, such as when the host stops. */
  closeAll(): void {
    if (this.sweeper) clearInterval(this.sweeper);
    this.sweeper = null;
    this.unlocks.clear();
    for (const key of [...this.open.keys()]) {
      const [personId, agentId] = splitKey(key);
      this.closeVault(personId, agentId);
    }
  }

  private scheduleSave(key: string): void {
    const vault = this.open.get(key);
    if (!vault || vault.timer) return;
    vault.timer = setTimeout(() => {
      vault.timer = null;
      const [personId, agentId] = splitKey(key);
      try {
        this.save(personId, agentId);
      } catch (error) {
        // The host log keeps what console.error prints. The next change tries again.
        console.error(`Skishes could not save the vault of ${key}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }, this.saveDelayMs);
    vault.timer.unref?.();
  }

  /**
   * Writes a vault to its file when it changed since the last save: encrypted to a temporary file,
   * flushed to disk, then renamed into place, so that a crash leaves the old file or the new one.
   */
  save(personId: string, agentId: string): void {
    const vault = this.open.get(vaultKey(personId, agentId));
    if (!vault) return;
    if (vault.timer) {
      clearTimeout(vault.timer);
      vault.timer = null;
    }
    const { changes } = vault.db.query("SELECT total_changes() AS changes").get() as { changes: number };
    if (changes === vault.savedChanges) return;
    const plain = vault.db.serialize();
    const sealed = encodeVault(vault.header, vault.key, plain);
    plain.fill(0);
    const path = this.vaultPath(personId, agentId);
    const staged = `${path}.${process.pid}.tmp`;
    const fd = openSync(staged, "w", 0o600);
    try {
      writeSync(fd, sealed);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    try {
      renameSync(staged, path);
    } catch (error) {
      rmSync(staged, { force: true });
      throw error;
    }
    vault.savedChanges = changes;
  }

  /**
   * Forgets a locked Skish that is being deleted: closes its vault without saving and ends its
   * unlocks. Deleting its folder then deletes the vault file.
   */
  forget(personId: string, agentId: string): void {
    const key = vaultKey(personId, agentId);
    const vault = this.open.get(key);
    if (vault) {
      if (vault.timer) clearTimeout(vault.timer);
      this.options.store.detachVault(personId, agentId);
      this.open.delete(key);
      vault.db.close();
      vault.key.fill(0);
    }
    this.unlocks.delete(key);
    this.options.store.setLocked(personId, agentId, false);
  }

  // Unlocks, which let one browser session read one locked Skish

  /**
   * Opens a locked Skish for one session after checking the passcode. Each session needs its own
   * unlock, even while the vault is open for another.
   */
  async unlock(session: string, personId: string, agentId: string, passcode: string): Promise<void> {
    await this.openVault(personId, agentId, passcode);
    const key = vaultKey(personId, agentId);
    let sessions = this.unlocks.get(key);
    if (!sessions) this.unlocks.set(key, (sessions = new Map()));
    sessions.set(session, { lastActive: this.now() });
    this.onUnlocksChanged(personId);
  }

  /** Locks a Skish in every session, and closes its vault once no turn is running. */
  lock(personId: string, agentId: string): void {
    this.unlocks.delete(vaultKey(personId, agentId));
    this.closeIfIdle(personId, agentId);
    this.onUnlocksChanged(personId);
  }

  /** Ends a session's unlocks, such as at sign-out. */
  endSession(session: string): void {
    this.pages.delete(session);
    const people = new Set<string>();
    for (const [key, sessions] of this.unlocks) {
      if (!sessions.delete(session)) continue;
      const [personId, agentId] = splitKey(key);
      people.add(personId);
      if (sessions.size === 0) this.closeIfIdle(personId, agentId);
    }
    for (const personId of people) this.onUnlocksChanged(personId);
  }

  /** Whether a session's unlock of a Skish is still good. */
  isUnlocked(session: string, personId: string, agentId: string): boolean {
    const unlock = this.unlocks.get(vaultKey(personId, agentId))?.get(session);
    return unlock !== undefined && this.isCurrent(session, unlock);
  }

  /** The vaults that a session may read now, as the store's viewer needs them. */
  unlockedBy(session: string): Set<string> {
    const keys = new Set<string>();
    for (const [key, sessions] of this.unlocks) {
      const unlock = sessions.get(session);
      if (unlock && this.isCurrent(session, unlock)) keys.add(key);
    }
    return keys;
  }

  /** Counts activity in an unlocked Skish, such as typing or scrolling in its chat. */
  touch(session: string, personId: string, agentId: string): void {
    this.touchKey(vaultKey(personId, agentId), session);
  }

  /** Records whether one of a session's pages is visible. An unlock ends after all of them have been hidden for a minute. */
  setPageVisible(session: string, page: string, visible: boolean): void {
    let pages = this.pages.get(session);
    if (!pages) this.pages.set(session, (pages = { visible: new Set(), hiddenSince: null }));
    if (visible) {
      pages.visible.add(page);
      pages.hiddenSince = null;
    } else {
      pages.visible.delete(page);
      if (pages.visible.size === 0 && pages.hiddenSince === null) pages.hiddenSince = this.now();
    }
  }

  /** Ends the unlocks that expired, and closes each vault that nobody has unlocked once its turns finish. */
  sweep(): void {
    const people = new Set<string>();
    for (const [key, sessions] of this.unlocks) {
      for (const [session, unlock] of sessions) {
        if (this.isCurrent(session, unlock)) continue;
        sessions.delete(session);
        people.add(splitKey(key)[0]);
      }
      if (sessions.size === 0) this.unlocks.delete(key);
    }
    for (const key of [...this.open.keys()]) {
      if (this.unlocks.has(key)) continue;
      const [personId, agentId] = splitKey(key);
      this.closeIfIdle(personId, agentId);
    }
    for (const personId of people) this.onUnlocksChanged(personId);
  }

  private isCurrent(session: string, unlock: Unlock): boolean {
    const now = this.now();
    if (now - unlock.lastActive >= this.idleMs) return false;
    const hiddenSince = this.pages.get(session)?.hiddenSince ?? null;
    return hiddenSince === null || now - hiddenSince < this.hiddenMs;
  }

  private touchKey(key: string, session: string): void {
    const unlock = this.unlocks.get(key)?.get(session);
    if (unlock && this.isCurrent(session, unlock)) unlock.lastActive = this.now();
  }

  private closeIfIdle(personId: string, agentId: string): void {
    if (this.unlocks.get(vaultKey(personId, agentId))?.size) return;
    // Run scheduled tasks while locked keeps the vault open until the host restarts.
    if (this.options.store.asHost(() => this.options.agents.get(agentId, personId)?.runWhileLocked)) return;
    if (this.options.store.asHost(() => this.isBusy(personId, agentId))) return;
    try {
      this.closeVault(personId, agentId);
    } catch (error) {
      console.error(`Skishes could not close the vault of ${vaultKey(personId, agentId)}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  hidden(personId: string, agentId: string): boolean {
    return this.options.store.hidesAgent(personId, agentId);
  }

  // Instructions, which a locked Skish keeps in its vault

  /** A locked Skish's instructions, or null when its vault is closed or the current viewer has not unlocked it. */
  instructions(personId: string, agentId: string): string | null {
    const vault = this.open.get(vaultKey(personId, agentId));
    if (!vault || !this.options.store.canView(personId, agentId)) return null;
    const row = vault.db.query("SELECT value FROM vault_profile WHERE key = 'instructions'").get() as { value: string } | null;
    return row?.value ?? "";
  }

  setInstructions(personId: string, agentId: string, text: string): void {
    const vault = this.open.get(vaultKey(personId, agentId));
    if (!vault || !this.options.store.canView(personId, agentId)) throw new PasscodeError("This Skish is locked. Unlock it with your private passcode first.");
    vault.db
      .query("INSERT INTO vault_profile (key, value) VALUES ('instructions', $text) ON CONFLICT (key) DO UPDATE SET value = $text")
      .run({ text });
    this.scheduleSave(vaultKey(personId, agentId));
  }
}

function splitKey(key: string): [string, string] {
  const slash = key.indexOf("/");
  return [key.slice(0, slash), key.slice(slash + 1)];
}

function waitText(ms: number): string {
  const seconds = Math.ceil(ms / 1000);
  if (seconds < 90) return `${seconds} second${seconds === 1 ? "" : "s"}`;
  const minutes = Math.ceil(seconds / 60);
  return `${minutes} minute${minutes === 1 ? "" : "s"}`;
}

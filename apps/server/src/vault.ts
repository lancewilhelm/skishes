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
}

export class Vaults implements VaultProfile {
  private readonly open = new Map<string, OpenVault>();
  private readonly now: () => number;
  private readonly saveDelayMs: number;

  constructor(private readonly options: VaultsOptions) {
    this.now = options.now ?? Date.now;
    this.saveDelayMs = options.saveDelayMs ?? SAVE_DELAY_MS;
    options.store.onVaultUse = (key) => this.scheduleSave(key);
    options.agents.useVaultProfile(this);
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
  async createAgent(personId: string, input: AgentCreate, passcode: string): Promise<Agent> {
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
      this.setInstructions(personId, created.id, input.instructions);
      this.save(personId, created.id);
      return this.options.agents.get(created.id, personId)!;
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

  // Instructions, which a locked Skish keeps in its vault

  instructions(personId: string, agentId: string): string | null {
    const vault = this.open.get(vaultKey(personId, agentId));
    if (!vault) return null;
    const row = vault.db.query("SELECT value FROM vault_profile WHERE key = 'instructions'").get() as { value: string } | null;
    return row?.value ?? "";
  }

  setInstructions(personId: string, agentId: string, text: string): void {
    const vault = this.open.get(vaultKey(personId, agentId));
    if (!vault) throw new PasscodeError("This Skish is locked. Unlock it with your private passcode first.");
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

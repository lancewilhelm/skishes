import { Database } from "bun:sqlite";
import { createHash, randomBytes } from "node:crypto";
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { GOOGLE_SERVICES, type LockCheck, type LockStatus, needsDeviceKey, type PasskeySummary, passcodeStrength, type PasscodeStrength, SKISHES_TOOL_CATALOG } from "@skishes/protocol";
import { type Agent, type AgentCreate, AgentInputError, type Agents, type VaultProfile } from "./agents.ts";
import { deleteThreadAttachmentFiles } from "./attachments.ts";
import type { HostLog } from "./host-log.ts";
import type { McpConnections } from "./mcp/connections.ts";
import { listUpdateBackups } from "./update-backups.ts";
import { agentFootprint, compact, copyAgentRows, deleteAgentRows, copyStrayMcpOutcomes, deleteStrayMcpOutcomes, hasAgentRows, scrubCopy, scrubMcpOutcomes } from "./vault-move.ts";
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
  passkeyKey,
  readVaultHeader,
  type ScryptParams,
  recoveryKeyKey,
  seal,
  type VaultHeader,
  vaultKeyAad,
  VaultCryptoError,
} from "./vault-crypto.ts";

/**
 * Private Skishes. Each one keeps its rows in a vault: a whole SQLite database, encrypted in
 * `people/<person>/agents/<agent>/vault.bin`. While it is open, the store answers the Skish's calls
 * from the decrypted copy in memory (see store-vaults.ts), and this service saves it back at most
 * once a second. See "Private Skishes" in docs/spec.md.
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
/** The most passkeys that one private Skish can have. */
const MAX_PASSKEYS = 10;

/**
 * What a passkey with the PRF extension gives the browser, such as after Face ID or Touch ID: the
 * credential's ID and its PRF output, both base64url. The output is the proof, as a passcode is, so
 * the host does not check the passkey's signature.
 */
export interface PasskeyProof {
  credentialId: string;
  secret: string;
}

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
  /** The data folder, whose update backups locking an existing Skish cleans. */
  home?: string;
  /** The host log, which loses the entries about a Skish when it becomes private. */
  log?: HostLog;
  /** The person's MCP servers, whose tools a Skish loses when it becomes private. */
  mcp?: Pick<McpConnections, "grantedServers" | "removeAgent">;
  /** Where attachment files live, which locking an existing Skish deletes. */
  attachmentsDir?: string;
  now?: () => number;
  saveDelayMs?: number;
  idleMs?: number;
  hiddenMs?: number;
  /** How often to end expired unlocks, or 0 to only do it when `sweep` is called. */
  sweepMs?: number;
}

/** One browser session's unlock of one private Skish. */
interface Unlock {
  lastActive: number;
}

export class Vaults implements VaultProfile {
  private readonly open = new Map<string, OpenVault>();
  /** For each open vault, the sessions that unlocked it. They live only in memory. */
  private readonly unlocks = new Map<string, Map<string, Unlock>>();
  /** For each session, its pages and whether each is visible, with the time that the last one was hidden. */
  private readonly pages = new Map<string, { visible: Set<string>; hiddenSince: number | null }>();
  /** For each private Skish, the end of the latest try to open it. */
  private readonly tries = new Map<string, Promise<void>>();
  private readonly now: () => number;
  private readonly saveDelayMs: number;
  private readonly idleMs: number;
  private readonly hiddenMs: number;
  private sweeper: ReturnType<typeof setInterval> | null = null;
  /** Whether a private Skish has a turn running, so that its vault stays open until the turn saves. */
  isBusy: (personId: string, agentId: string) => boolean = () => false;
  /** Takes a Skish out of its groups before it is locked, because a group's messages stay in `skishes.db`. */
  leaveGroups: (personId: string, agentId: string) => Promise<void> = async () => {};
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

  /**
   * Tells the store which of the people's Skishes are locked. Call once at start. A lock or a
   * removal of a lock that stopped halfway left plain rows of a private Skish in `skishes.db`, which
   * its vault also holds, so they are deleted here.
   */
  start(people: readonly string[]): void {
    for (const personId of people) {
      for (const agent of this.options.agents.list(personId)) {
        if (!agent.locked) continue;
        this.options.store.setLocked(personId, agent.id, true);
        // Builds before 2026-12-22 wrote a private Skish's errors to the log, and an error can quote a chat.
        this.options.log?.forgetAgent(personId, agent.id);
        const owner = { personId, agentId: agent.id };
        const host = this.options.store.db;
        if (existsSync(this.vaultPath(personId, agent.id)) && hasAgentRows(host, owner)) {
          this.deleteHostRows(owner);
        }
      }
    }
  }

  // Each private Skish's lock: its passcode, recovery key, and passkeys, which each wrap the vault's key

  /** A private Skish's passcode strength, dates, wait after wrong tries, and passkeys. Null when it has no lock. */
  status(personId: string, agentId: string): LockStatus | null {
    const lock = this.options.store.getVaultLock(personId, agentId);
    if (!lock) return null;
    return {
      strength: lock.strength,
      passcodeChangedAt: lock.passcodeChangedAt,
      recoveryKeyMadeAt: lock.recoveryMadeAt,
      retryAt: lock.retryAt !== null && lock.retryAt > this.now() ? lock.retryAt : null,
      passkeys: this.passkeys(personId, agentId),
    };
  }

  passkeys(personId: string, agentId: string): PasskeySummary[] {
    return this.options.store
      .listVaultPasskeys(personId, agentId)
      .map(({ credentialId, label, salt, createdAt }) => ({ credentialId, label, salt, createdAt }));
  }

  /**
   * Adds a passkey that opens one private Skish, after checking its passcode. The browser made the
   * credential and read its PRF output for `salt`.
   */
  async addPasskey(
    personId: string,
    agentId: string,
    passcode: string,
    input: { credentialId: string; salt: string; secret: string; label: string },
  ): Promise<void> {
    const credentialId = input.credentialId.trim();
    if (!/^[A-Za-z0-9_-]{16,1400}$/.test(credentialId)) throw new PasscodeError("That passkey has an ID that Skishes cannot read.");
    if (fromBase64Url(input.salt)?.length !== 32 || fromBase64Url(input.secret)?.length !== 32) {
      throw new PasscodeError("That passkey did not give Skishes a secret. It needs to support the PRF extension.");
    }
    const existing = this.options.store.listVaultPasskeys(personId, agentId);
    if (existing.length >= MAX_PASSKEYS && !existing.some((passkey) => passkey.credentialId === credentialId)) {
      throw new PasscodeError(`A Skish can have up to ${MAX_PASSKEYS} passkeys. Remove one first.`);
    }
    const vaultSecret = await this.unwrapVaultKey(personId, agentId, passcode);
    const secret = fromBase64Url(input.secret)!;
    const key = passkeyKey(secret, personId, agentId, credentialId);
    try {
      this.options.store.saveVaultPasskey({
        personId,
        agentId,
        credentialId,
        label: input.label.trim().slice(0, 60) || "Passkey",
        salt: input.salt,
        wrap: seal(key, vaultSecret, vaultKeyAad(personId, agentId, `passkey ${credentialId}`)).toString("base64"),
        createdAt: this.now(),
      });
    } finally {
      key.fill(0);
      secret.fill(0);
      vaultSecret.fill(0);
    }
  }

  removePasskey(personId: string, agentId: string, credentialId: string): boolean {
    return this.options.store.deleteVaultPasskey(personId, agentId, credentialId);
  }

  /**
   * Changes a private Skish's passcode, from the current one or from its recovery key. The vault keeps
   * its key, so nothing else is rewritten, and the recovery key and passkeys still work.
   */
  async changePasscode(
    personId: string,
    agentId: string,
    proof: { passcode: string } | { recoveryKey: string },
    next: string,
    /** The session that changes it. Every other session has to unlock the Skish again. */
    session?: string,
  ): Promise<void> {
    const problem = passcodeProblem(next);
    if (problem) throw new PasscodeError(problem);
    const vaultSecret = "passcode" in proof
      ? await this.unwrapVaultKey(personId, agentId, proof.passcode)
      : this.recoverVaultKey(personId, agentId, proof.recoveryKey);
    try {
      const lock = this.options.store.getVaultLock(personId, agentId)!;
      const wrap = await this.wrapWithPasscode(personId, agentId, vaultSecret, next);
      this.options.store.saveVaultLock({ ...lock, ...wrap, passcodeChangedAt: this.now() });
      const unlocks = this.unlocks.get(vaultKey(personId, agentId));
      for (const other of [...(unlocks?.keys() ?? [])]) if (other !== session) unlocks!.delete(other);
      if (unlocks?.size === 0) this.lock(personId, agentId);
      else this.onUnlocksChanged(personId);
    } finally {
      vaultSecret.fill(0);
    }
  }

  /** Makes a new recovery key for a private Skish, after checking its passcode. The old one stops working. */
  async newRecoveryKey(personId: string, agentId: string, passcode: string): Promise<string> {
    const vaultSecret = await this.unwrapVaultKey(personId, agentId, passcode);
    try {
      const lock = this.options.store.getVaultLock(personId, agentId)!;
      const recoveryKey = newRecoveryKey();
      this.options.store.saveVaultLock({
        ...lock,
        recoveryWrap: this.wrapWithRecoveryKey(personId, agentId, vaultSecret, recoveryKey),
        recoveryMadeAt: this.now(),
      });
      return recoveryKey;
    } finally {
      vaultSecret.fill(0);
    }
  }

  /**
   * Saves a new lock for a vault's key, with its passcode and a new recovery key, and returns the
   * recovery key, which Skishes shows once.
   */
  private async saveNewLock(personId: string, agentId: string, vaultSecret: Buffer, passcode: string): Promise<string> {
    const recoveryKey = newRecoveryKey();
    const now = this.now();
    const wrap = await this.wrapWithPasscode(personId, agentId, vaultSecret, passcode);
    this.options.store.saveVaultLock({
      personId,
      agentId,
      ...wrap,
      recoveryWrap: this.wrapWithRecoveryKey(personId, agentId, vaultSecret, recoveryKey),
      passcodeChangedAt: now,
      recoveryMadeAt: now,
    });
    return recoveryKey;
  }

  /** Wraps a vault's key with a passcode. A weak or fair passcode also takes the host's device key. */
  private async wrapWithPasscode(
    personId: string,
    agentId: string,
    vaultSecret: Buffer,
    passcode: string,
  ): Promise<{ strength: PasscodeStrength; kdf: ScryptParams; device: boolean; passcodeWrap: string }> {
    const problem = passcodeProblem(passcode);
    const strength = passcodeStrength(passcode);
    if (problem || !strength) throw new PasscodeError(problem ?? "The passcode is too short.");
    const kdf = newScryptParams();
    const device = needsDeviceKey(strength) ? this.options.deviceKeys.create() : null;
    const key = await passcodeKey(passcode, kdf, device);
    try {
      return {
        strength,
        kdf,
        device: device !== null,
        passcodeWrap: seal(key, vaultSecret, vaultKeyAad(personId, agentId, "passcode")).toString("base64"),
      };
    } finally {
      key.fill(0);
    }
  }

  private wrapWithRecoveryKey(personId: string, agentId: string, vaultSecret: Buffer, recoveryKey: string): string {
    const key = recoveryKeyKey(parseRecoveryKey(recoveryKey)!);
    try {
      return seal(key, vaultSecret, vaultKeyAad(personId, agentId, "recovery")).toString("base64");
    } finally {
      key.fill(0);
    }
  }

  /**
   * Unwraps a private Skish's vault key with its passcode or one of its passkeys, counting wrong tries.
   * Tries for one Skish run one after another, so that many at once cannot all pass before the first
   * wrong one counts.
   */
  private async unwrapVaultKey(personId: string, agentId: string, proof: string | PasskeyProof): Promise<Buffer> {
    const vault = vaultKey(personId, agentId);
    const earlier = this.tries.get(vault) ?? Promise.resolve();
    const attempt = earlier.then(() => this.tryUnwrap(personId, agentId, proof));
    const settled = attempt.then(() => {}, () => {});
    this.tries.set(vault, settled);
    try {
      return await attempt;
    } finally {
      if (this.tries.get(vault) === settled) this.tries.delete(vault);
    }
  }

  private async tryUnwrap(personId: string, agentId: string, proof: string | PasskeyProof): Promise<Buffer> {
    const lock = this.options.store.getVaultLock(personId, agentId);
    if (!lock) throw new PasscodeError("This Skish has no passcode. Remove its lock from a backup, or delete it.");
    const now = this.now();
    if (lock.retryAt !== null && lock.retryAt > now) {
      throw new PasscodeError(`Too many wrong tries. Try again in ${waitText(lock.retryAt - now)}.`, lock.retryAt);
    }
    let key: Buffer;
    let sealed: Buffer;
    let aad: string;
    if (typeof proof === "string") {
      let device: Buffer | null = null;
      if (lock.device) {
        device = this.options.deviceKeys.read();
        if (!device) throw new PasscodeError("This host does not have the device key for this passcode. Use the recovery key to set a new passcode.");
      }
      key = await passcodeKey(proof, lock.kdf, device);
      sealed = Buffer.from(lock.passcodeWrap, "base64");
      aad = vaultKeyAad(personId, agentId, "passcode");
    } else {
      const passkey = this.options.store.listVaultPasskeys(personId, agentId).find((entry) => entry.credentialId === proof.credentialId);
      if (!passkey) throw new PasscodeError("That passkey does not open this Skish. Use its passcode, or add the passkey in its settings.");
      const secret = fromBase64Url(proof.secret) ?? Buffer.alloc(0);
      key = passkeyKey(secret, personId, agentId, passkey.credentialId);
      secret.fill(0);
      sealed = Buffer.from(passkey.wrap, "base64");
      aad = vaultKeyAad(personId, agentId, `passkey ${passkey.credentialId}`);
    }
    try {
      const vaultSecret = open(key, sealed, aad);
      this.options.store.recordVaultTry(personId, agentId, true, null);
      return vaultSecret;
    } catch (error) {
      if (!(error instanceof VaultCryptoError)) throw error;
      const failed = lock.failedTries + 1;
      const retryAt = failed >= FREE_TRIES ? now + Math.min(LONGEST_WAIT_MS, FIRST_WAIT_MS * 2 ** (failed - FREE_TRIES)) : null;
      this.options.store.recordVaultTry(personId, agentId, false, retryAt);
      const what = typeof proof === "string" ? "That passcode is wrong." : "That passkey did not open this Skish.";
      throw new PasscodeError(retryAt ? `${what} Try again in ${waitText(retryAt - now)}.` : what, retryAt);
    } finally {
      key.fill(0);
    }
  }

  /** Unwraps a private Skish's vault key with its recovery key, which is random, so its tries are not counted. */
  private recoverVaultKey(personId: string, agentId: string, typed: string): Buffer {
    const lock = this.options.store.getVaultLock(personId, agentId);
    if (!lock) throw new PasscodeError("This Skish has no passcode.");
    const recovery = parseRecoveryKey(typed);
    if (!recovery) throw new PasscodeError("A recovery key has 24 letters and digits.");
    const key = recoveryKeyKey(recovery);
    try {
      return open(key, Buffer.from(lock.recoveryWrap, "base64"), vaultKeyAad(personId, agentId, "recovery"));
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
   * Creates a private Skish with its vault and its own passcode, and leaves the vault open. Returns
   * the Skish and its recovery key, which Skishes shows once. The passcode is checked first.
   */
  async createAgent(
    personId: string,
    input: AgentCreate,
    passcode: string,
    session?: string,
  ): Promise<{ agent: Agent; recoveryKey: string }> {
    const problem = passcodeProblem(passcode);
    if (problem) throw new PasscodeError(problem);
    this.options.agents.validateCreate(input, personId);
    const created = this.options.agents.create({ ...input, instructions: "" }, personId, undefined, { locked: true });
    const key = newKey();
    const recoveryKey = await this.saveNewLock(personId, created.id, key, passcode);
    const header: VaultHeader = { version: 2, personId, agentId: created.id };
    this.options.store.setLocked(personId, created.id, true);
    this.attach(personId, created.id, new Database(":memory:", { strict: true }), key, header);
    const vault = vaultKey(personId, created.id);
    if (session) {
      this.unlocks.set(vault, new Map([[session, { lastActive: this.now() }]]));
      this.shown(session);
      this.onUnlocksChanged(personId);
    }
    // The request that creates the Skish started before it existed, so it reads the vault as the Skish.
    const agent = this.options.store.asViewer({ session: null, vaults: new Set([vault]) }, () => {
      this.setInstructions(personId, created.id, input.instructions);
      this.save(personId, created.id);
      return this.options.agents.get(created.id, personId)!;
    });
    return { agent, recoveryKey };
  }

  // Locking a Skish that already has history, and removing a lock

  /** What stops a Skish from being locked, and what of it other Skishes and old copies already hold. */
  async lockCheck(personId: string, agentId: string): Promise<LockCheck> {
    const agent = this.options.agents.get(agentId, personId);
    if (!agent) throw new AgentInputError("That Skish does not exist.");
    if (agent.locked) throw new AgentInputError("This Skish is already private.");
    const found = agentFootprint(this.options.store.db, { personId, agentId });
    const blockers: string[] = [];
    if (existsSync(agent.workspace) && readdirSync(agent.workspace).length > 0) {
      blockers.push("Its workspace has files. A private Skish cannot keep files yet, so delete them first.");
    }
    if (found.pages > 0) blockers.push(`It has ${plural(found.pages, "page")}. Delete them first, because a private Skish cannot keep pages.`);
    if (found.connections > 0) blockers.push("It has a Discord or Slack bot. Remove it first, because those apps have no lock.");
    if (found.scriptTasks > 0) {
      blockers.push(`It has ${plural(found.scriptTasks, "script task")}. Delete them first, because a script runs outside the vault.`);
    }
    if (this.options.store.asHost(() => this.isBusy(personId, agentId))) blockers.push("It is answering. Wait until it finishes.");
    const backups = this.options.home ? (await listUpdateBackups(this.options.home)).length : 0;
    return {
      blockers,
      attachments: found.attachments,
      sharedThreads: found.sharedThreads,
      sharedMemories: found.sharedMemories,
      connections: [
        ...GOOGLE_SERVICES.filter(({ id }) => SKISHES_TOOL_CATALOG.some((tool) => tool.integration === id && agent.tools[tool.id])).map(({ name }) => name),
        ...(this.options.mcp?.grantedServers(personId, agentId) ?? []),
      ],
      backups,
    };
  }

  /**
   * Locks a Skish that already has history. Its rows go into a new vault, which is saved before
   * anything is deleted. Then its rows leave `skishes.db`, whose file is rewritten so that no
   * deleted text stays in it, and the update backups lose their copies too. Its attachments are
   * deleted, because a private Skish keeps no files, and its connections are turned off. Conversations with other Skishes stay where
   * they are. Returns how many update backups were cleaned, the names of those that were not, and
   * the Skish's recovery key, which Skishes shows once.
   */
  async lockExisting(
    personId: string,
    agentId: string,
    passcode: string,
    session?: string,
  ): Promise<{ agent: Agent; backupsCleaned: number; backupsFailed: string[]; recoveryKey: string }> {
    const problem = passcodeProblem(passcode);
    if (problem) throw new PasscodeError(problem);
    const check = await this.lockCheck(personId, agentId);
    if (check.blockers.length) throw new AgentInputError(check.blockers[0]!);
    const backups = this.options.home ? await listUpdateBackups(this.options.home) : [];
    const owner = { personId, agentId };
    const key = newKey();
    try {
      await this.leaveGroups(personId, agentId);
      // The passcode check and the groups waited, so the Skish may have started an answer or been locked since.
      const agent = this.options.agents.get(agentId, personId);
      if (!agent || agent.locked) throw new AgentInputError("This Skish is already private.");
      if (this.options.store.asHost(() => this.isBusy(personId, agentId))) throw new AgentInputError("It is answering. Wait until it finishes.");
      const db = new Database(":memory:", { strict: true });
      this.options.store.prepareVault(db);
      db.transaction(() => {
        copyAgentRows(this.options.store.db, db, owner);
        // Attachments are not copied, because a private Skish keeps no files.
        db.run("DELETE FROM attachments");
        db.query("INSERT INTO vault_profile (key, value) VALUES ('instructions', $text)").run({ text: agent.instructions });
      })();
      // The lock is saved before the vault, so that a saved vault always has a passcode that opens it.
      const recoveryKey = await this.saveNewLock(personId, agentId, key, passcode);
      const header: VaultHeader = { version: 2, personId, agentId };
      this.options.store.setLocked(personId, agentId, true);
      this.attach(personId, agentId, db, Buffer.from(key), header);
      // The vault is on disk before the Skish counts as locked, and both happen before any plain row
      // is deleted. A stop in between leaves rows that `start` deletes.
      this.save(personId, agentId);
      this.options.agents.setLocked(agentId, personId, true);
      this.options.mcp?.removeAgent(personId, agentId);
      this.deleteHostRows(owner);
      const backupsFailed: string[] = [];
      for (const backup of backups) {
        if (!scrubCopy(join(backup.path, "skishes.db"), owner)) backupsFailed.push(backup.name);
      }
      if (session) {
        this.unlocks.set(vaultKey(personId, agentId), new Map([[session, { lastActive: this.now() }]]));
        this.shown(session);
      }
      this.onUnlocksChanged(personId);
      const locked = this.options.store.asViewer({ session: null, vaults: new Set([vaultKey(personId, agentId)]) }, () =>
        this.options.agents.get(agentId, personId)!,
      );
      return { agent: locked, backupsCleaned: backups.length - backupsFailed.length, backupsFailed, recoveryKey };
    } finally {
      key.fill(0);
    }
  }

  /**
   * Removes a Skish's lock after checking the passcode: its rows and instructions go back into
   * `skishes.db` and AGENTS.md as plain text, and its vault file is deleted.
   */
  async removeLock(personId: string, agentId: string, passcode: string): Promise<Agent> {
    await this.openVault(personId, agentId, passcode);
    const key = vaultKey(personId, agentId);
    const vault = this.open.get(key);
    const agent = this.options.agents.get(agentId, personId);
    if (!vault || !agent?.locked) throw new AgentInputError("This Skish is not private.");
    if (this.options.store.asHost(() => this.isBusy(personId, agentId))) throw new AgentInputError("It is answering. Wait until it finishes.");
    const row = vault.db.query("SELECT value FROM vault_profile WHERE key = 'instructions'").get() as { value: string } | null;
    const host = this.options.store.db;
    host.transaction(() => copyAgentRows(vault.db, host, { personId, agentId }))();
    // The rows are in skishes.db before the Skish stops counting as locked. A stop in between
    // leaves a private Skish whose plain rows `start` deletes again, with its vault whole.
    this.options.agents.setLocked(agentId, personId, false, row?.value ?? "");
    this.forget(personId, agentId);
    rmSync(this.vaultPath(personId, agentId), { force: true });
    this.onUnlocksChanged(personId);
    return this.options.agents.get(agentId, personId)!;
  }

  /** Deletes a private Skish's plain rows and attachment files, and rewrites `skishes.db` without them. */
  private deleteHostRows(owner: { personId: string; agentId: string }): void {
    const host = this.options.store.db;
    const threads = deleteAgentRows(host, owner);
    this.options.log?.forgetAgent(owner.personId, owner.agentId, threads);
    if (this.options.attachmentsDir) {
      for (const id of threads) deleteThreadAttachmentFiles(this.options.attachmentsDir, id);
    }
    compact(host);
  }

  /** Opens a private Skish's vault with its passcode or one of its passkeys. Opening an open vault only checks it. */
  async openVault(personId: string, agentId: string, proof: string | PasskeyProof): Promise<void> {
    const key = await this.unwrapVaultKey(personId, agentId, proof);
    if (this.isOpen(personId, agentId)) {
      key.fill(0);
      return;
    }
    try {
      const file = readFileSync(this.vaultPath(personId, agentId));
      const { header, prefix, body } = readVaultHeader(file);
      if (header.personId !== personId || header.agentId !== agentId) throw new VaultCryptoError("This vault belongs to another Skish.");
      const plain = open(key, body, prefix);
      const db = Database.deserialize(plain, { strict: true });
      plain.fill(0);
      const { threads, copied } = copyStrayMcpOutcomes(this.options.store.db, db, { personId, agentId });
      // The open vault keeps its own copy of the key, so a failure below cannot erase the key that saves it.
      this.attach(personId, agentId, db, Buffer.from(key), header);
      this.options.log?.forgetAgent(personId, agentId, threads);
      if (copied > 0) {
        this.save(personId, agentId);
        deleteStrayMcpOutcomes(this.options.store.db, threads);
      }
      if (this.options.home) {
        try {
          for (const backup of await listUpdateBackups(this.options.home)) scrubMcpOutcomes(join(backup.path, "skishes.db"), threads);
        } catch (error) {
          // The vault is open. The next time it opens, this runs again.
          console.error(`Skishes could not clean an update backup: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    } finally {
      key.fill(0);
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
   * Forgets a private Skish that is being deleted: closes its vault without saving and ends its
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
    this.options.store.deleteVaultLock(personId, agentId);
  }

  // Unlocks, which let one browser session read one private Skish

  /**
   * Opens a private Skish for one session after checking the passcode. Each session needs its own
   * unlock, even while the vault is open for another.
   */
  async unlock(session: string, personId: string, agentId: string, proof: string | PasskeyProof): Promise<void> {
    await this.openVault(personId, agentId, proof);
    const key = vaultKey(personId, agentId);
    let sessions = this.unlocks.get(key);
    if (!sessions) this.unlocks.set(key, (sessions = new Map()));
    sessions.set(session, { lastActive: this.now() });
    this.shown(session);
    this.onUnlocksChanged(personId);
  }

  /**
   * Counts the session's pages as shown, because a request to unlock comes from a page that the
   * person sees, even before that page reports it. After a reload, the old page reported itself
   * hidden, and the new one has not reported yet.
   */
  private shown(session: string): void {
    const pages = this.pages.get(session);
    if (pages) pages.hiddenSince = null;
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

  // Instructions, which a private Skish keeps in its vault

  /** A private Skish's instructions, or null when its vault is closed or the current viewer has not unlocked it. */
  instructions(personId: string, agentId: string): string | null {
    const vault = this.open.get(vaultKey(personId, agentId));
    if (!vault || !this.options.store.canView(personId, agentId)) return null;
    const row = vault.db.query("SELECT value FROM vault_profile WHERE key = 'instructions'").get() as { value: string } | null;
    return row?.value ?? "";
  }

  setInstructions(personId: string, agentId: string, text: string): void {
    const vault = this.open.get(vaultKey(personId, agentId));
    if (!vault || !this.options.store.canView(personId, agentId)) throw new PasscodeError("This Skish is locked. Unlock it with its passcode first.");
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

function fromBase64Url(text: string): Buffer | null {
  if (typeof text !== "string" || !/^[A-Za-z0-9_-]*$/.test(text)) return null;
  return Buffer.from(text, "base64url");
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function waitText(ms: number): string {
  const seconds = Math.ceil(ms / 1000);
  if (seconds < 90) return `${seconds} second${seconds === 1 ? "" : "s"}`;
  const minutes = Math.ceil(seconds / 60);
  return `${minutes} minute${minutes === 1 ? "" : "s"}`;
}

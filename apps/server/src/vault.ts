import { Database } from "bun:sqlite";
import { createHash, randomBytes } from "node:crypto";
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { GOOGLE_SERVICES, type LockCheck, needsDeviceKey, type PasskeySummary, passcodeStrength, type PasscodeStrength, type PrivateSpaceStatus, SKISHES_TOOL_CATALOG } from "@skishes/protocol";
import { type Agent, type AgentCreate, AgentInputError, type Agents, type VaultProfile } from "./agents.ts";
import { deleteThreadAttachmentFiles } from "./attachments.ts";
import type { HostLog } from "./host-log.ts";
import type { McpConnections } from "./mcp/connections.ts";
import { copyFilesIn, copyFilesOut, scanWorkspace, setWorkspaceAside, settleWorkspace } from "./vault-files.ts";
import { listUpdateBackups } from "./update-backups.ts";
import { agentFootprint, compact, copyAgentRows, deleteAgentRows, hasAgentRows, scrubCopy } from "./vault-move.ts";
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
  spaceKeyAad,
  type VaultHeader,
  VaultCryptoError,
  vaultKeyOf,
} from "./vault-crypto.ts";

/**
 * Private spaces. A person has at most one, with one lock, and every private Skish of theirs is in it.
 * Each of those Skishes keeps its rows in a vault: a whole SQLite database, encrypted in
 * `people/<person>/agents/<agent>/vault.bin` with a key that comes from the space's key. While the
 * space is open, the store answers the Skish's calls from the decrypted copy in memory (see
 * store-vaults.ts), and this service saves it back at most once a second. See "Private Skishes" in docs/spec.md.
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
/** The most passkeys that one private space can have. */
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
  /** The data folder, whose update backups moving a Skish into the space cleans. */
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

/** One browser session's unlock of a person's private space. */
interface Unlock {
  lastActive: number;
}

export class Vaults implements VaultProfile {
  private readonly open = new Map<string, OpenVault>();
  /** For each person whose private space somebody has open, the space's key. */
  private readonly spaceKeys = new Map<string, Buffer>();
  /** For each person, the sessions that unlocked their private space. They live only in memory. */
  private readonly unlocks = new Map<string, Map<string, Unlock>>();
  /** For each session, its pages and whether each is visible, with the time that the last one was hidden. */
  private readonly pages = new Map<string, { visible: Set<string>; hiddenSince: number | null }>();
  /** For each person, the end of the latest try to open their private space. */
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
      if (session) this.touch(session, splitKey(key)[0]);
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
   * its vault also holds, so they are deleted here. A workspace that was moving is settled too.
   */
  start(people: readonly string[]): void {
    for (const personId of people) {
      for (const agent of this.options.agents.list(personId)) {
        try {
          settleWorkspace(agent.workspace, agent.locked);
        } catch (error) {
          console.error(`Skishes could not finish moving the files of ${vaultKey(personId, agent.id)}: ${error instanceof Error ? error.message : String(error)}`);
        }
        if (!agent.locked) continue;
        this.options.store.setLocked(personId, agent.id, true);
        const owner = { personId, agentId: agent.id };
        const host = this.options.store.db;
        if (existsSync(this.vaultPath(personId, agent.id)) && hasAgentRows(host, owner)) {
          this.deleteHostRows(owner);
        }
      }
    }
  }

  /**
   * The person's private Skishes from before the private space, each with a lock of its own that nothing
   * opens now. The host deletes them when it starts.
   */
  outdated(personId: string): string[] {
    return this.options.agents.list(personId).filter((agent) => agent.locked && this.hasOldVault(personId, agent.id)).map((agent) => agent.id);
  }

  private hasOldVault(personId: string, agentId: string): boolean {
    try {
      return readVaultHeader(readFileSync(this.vaultPath(personId, agentId))).header.version < 3;
    } catch {
      // A vault that is missing or damaged is not proof that it is old, so its Skish stays.
      return false;
    }
  }

  // The space's lock: its passcode, recovery key, and passkeys, which each wrap the space's key

  /** The person's private space: its passcode strength, dates, wait after wrong tries, and passkeys. Null when they have none. */
  status(personId: string): Omit<PrivateSpaceStatus, "open"> | null {
    const space = this.options.store.getPrivateSpace(personId);
    if (!space) return null;
    return {
      strength: space.strength,
      passcodeChangedAt: space.passcodeChangedAt,
      recoveryKeyMadeAt: space.recoveryMadeAt,
      retryAt: space.retryAt !== null && space.retryAt > this.now() ? space.retryAt : null,
      passkeys: this.passkeys(personId),
    };
  }

  passkeys(personId: string): PasskeySummary[] {
    return this.options.store
      .listSpacePasskeys(personId)
      .map(({ credentialId, label, salt, createdAt }) => ({ credentialId, label, salt, createdAt }));
  }

  /**
   * Makes the person's private space with its passcode, and leaves it open for `session`. Returns its
   * recovery key, which Skishes shows once.
   */
  async createSpace(personId: string, passcode: string, session?: string): Promise<string> {
    const problem = passcodeProblem(passcode);
    if (problem) throw new PasscodeError(problem);
    const spaceKey = newKey();
    try {
      const recoveryKey = await this.saveNewLock(personId, spaceKey, passcode);
      this.opened(personId, spaceKey, session);
      return recoveryKey;
    } finally {
      spaceKey.fill(0);
    }
  }

  /**
   * Adds a passkey that opens the private space, after checking the passcode. The browser made the
   * credential and read its PRF output for `salt`.
   */
  async addPasskey(
    personId: string,
    passcode: string,
    input: { credentialId: string; salt: string; secret: string; label: string },
  ): Promise<void> {
    const credentialId = input.credentialId.trim();
    if (!/^[A-Za-z0-9_-]{16,1400}$/.test(credentialId)) throw new PasscodeError("That passkey has an ID that Skishes cannot read.");
    if (fromBase64Url(input.salt)?.length !== 32 || fromBase64Url(input.secret)?.length !== 32) {
      throw new PasscodeError("That passkey did not give Skishes a secret. It needs to support the PRF extension.");
    }
    const existing = this.options.store.listSpacePasskeys(personId);
    if (existing.length >= MAX_PASSKEYS && !existing.some((passkey) => passkey.credentialId === credentialId)) {
      throw new PasscodeError(`A private space can have up to ${MAX_PASSKEYS} passkeys. Remove one first.`);
    }
    const spaceKey = await this.unwrapSpaceKey(personId, passcode);
    const secret = fromBase64Url(input.secret)!;
    const key = passkeyKey(secret, personId, credentialId);
    try {
      this.options.store.saveSpacePasskey({
        personId,
        credentialId,
        label: input.label.trim().slice(0, 60) || "Passkey",
        salt: input.salt,
        wrap: seal(key, spaceKey, spaceKeyAad(personId, `passkey ${credentialId}`)).toString("base64"),
        createdAt: this.now(),
      });
    } finally {
      key.fill(0);
      secret.fill(0);
      spaceKey.fill(0);
    }
  }

  removePasskey(personId: string, credentialId: string): boolean {
    return this.options.store.deleteSpacePasskey(personId, credentialId);
  }

  /**
   * Changes the space's passcode, from the current one or from its recovery key. The space keeps
   * its key, so nothing else is rewritten, and the recovery key and passkeys still work.
   */
  async changePasscode(
    personId: string,
    proof: { passcode: string } | { recoveryKey: string },
    next: string,
    /** The session that changes it. Every other session has to unlock the space again. */
    session?: string,
  ): Promise<void> {
    const problem = passcodeProblem(next);
    if (problem) throw new PasscodeError(problem);
    const spaceKey = "passcode" in proof
      ? await this.unwrapSpaceKey(personId, proof.passcode)
      : this.recoverSpaceKey(personId, proof.recoveryKey);
    try {
      const space = this.options.store.getPrivateSpace(personId)!;
      const wrap = await this.wrapWithPasscode(personId, spaceKey, next);
      this.options.store.savePrivateSpace({ ...space, ...wrap, passcodeChangedAt: this.now() });
      const unlocks = this.unlocks.get(personId);
      for (const other of [...(unlocks?.keys() ?? [])]) if (other !== session) unlocks!.delete(other);
      if (unlocks?.size === 0) this.lock(personId);
      else this.onUnlocksChanged(personId);
    } finally {
      spaceKey.fill(0);
    }
  }

  /** Makes a new recovery key for the space, after checking the passcode. The old one stops working. */
  async newRecoveryKey(personId: string, passcode: string): Promise<string> {
    const spaceKey = await this.unwrapSpaceKey(personId, passcode);
    try {
      const space = this.options.store.getPrivateSpace(personId)!;
      const recoveryKey = newRecoveryKey();
      this.options.store.savePrivateSpace({
        ...space,
        recoveryWrap: this.wrapWithRecoveryKey(personId, spaceKey, recoveryKey),
        recoveryMadeAt: this.now(),
      });
      return recoveryKey;
    } finally {
      spaceKey.fill(0);
    }
  }

  /**
   * Saves a new lock for a space's key, with its passcode and a new recovery key, and returns the
   * recovery key, which Skishes shows once.
   */
  private async saveNewLock(personId: string, spaceKey: Buffer, passcode: string): Promise<string> {
    const recoveryKey = newRecoveryKey();
    const now = this.now();
    const wrap = await this.wrapWithPasscode(personId, spaceKey, passcode);
    // Scrypt took a moment, so another request may have made the space since.
    if (this.options.store.getPrivateSpace(personId)) throw new PasscodeError("You already have a private space.");
    this.options.store.savePrivateSpace({
      personId,
      ...wrap,
      recoveryWrap: this.wrapWithRecoveryKey(personId, spaceKey, recoveryKey),
      passcodeChangedAt: now,
      recoveryMadeAt: now,
    });
    return recoveryKey;
  }

  /** Wraps a space's key with a passcode. A weak or fair passcode also takes the host's device key. */
  private async wrapWithPasscode(
    personId: string,
    spaceKey: Buffer,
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
        passcodeWrap: seal(key, spaceKey, spaceKeyAad(personId, "passcode")).toString("base64"),
      };
    } finally {
      key.fill(0);
    }
  }

  private wrapWithRecoveryKey(personId: string, spaceKey: Buffer, recoveryKey: string): string {
    const key = recoveryKeyKey(parseRecoveryKey(recoveryKey)!);
    try {
      return seal(key, spaceKey, spaceKeyAad(personId, "recovery")).toString("base64");
    } finally {
      key.fill(0);
    }
  }

  /**
   * Unwraps a private space's key with its passcode or one of its passkeys, counting wrong tries.
   * Tries for one space run one after another, so that many at once cannot all pass before the first
   * wrong one counts.
   */
  private async unwrapSpaceKey(personId: string, proof: string | PasskeyProof): Promise<Buffer> {
    const earlier = this.tries.get(personId) ?? Promise.resolve();
    const attempt = earlier.then(() => this.tryUnwrap(personId, proof));
    const settled = attempt.then(() => {}, () => {});
    this.tries.set(personId, settled);
    try {
      return await attempt;
    } finally {
      if (this.tries.get(personId) === settled) this.tries.delete(personId);
    }
  }

  private async tryUnwrap(personId: string, proof: string | PasskeyProof): Promise<Buffer> {
    const space = this.options.store.getPrivateSpace(personId);
    if (!space) throw new PasscodeError("You have no private space yet.");
    const now = this.now();
    if (space.retryAt !== null && space.retryAt > now) {
      throw new PasscodeError(`Too many wrong tries. Try again in ${waitText(space.retryAt - now)}.`, space.retryAt);
    }
    let key: Buffer;
    let sealed: Buffer;
    let aad: string;
    if (typeof proof === "string") {
      let device: Buffer | null = null;
      if (space.device) {
        device = this.options.deviceKeys.read();
        if (!device) throw new PasscodeError("This host does not have the device key for this passcode. Use the recovery key to set a new passcode.");
      }
      key = await passcodeKey(proof, space.kdf, device);
      sealed = Buffer.from(space.passcodeWrap, "base64");
      aad = spaceKeyAad(personId, "passcode");
    } else {
      const passkey = this.options.store.listSpacePasskeys(personId).find((entry) => entry.credentialId === proof.credentialId);
      if (!passkey) throw new PasscodeError("That passkey does not open your private space. Use its passcode, or add the passkey in its lock settings.");
      const secret = fromBase64Url(proof.secret) ?? Buffer.alloc(0);
      key = passkeyKey(secret, personId, passkey.credentialId);
      secret.fill(0);
      sealed = Buffer.from(passkey.wrap, "base64");
      aad = spaceKeyAad(personId, `passkey ${passkey.credentialId}`);
    }
    try {
      const spaceKey = open(key, sealed, aad);
      this.options.store.recordPrivateSpaceTry(personId, true, null);
      return spaceKey;
    } catch (error) {
      if (!(error instanceof VaultCryptoError)) throw error;
      const failed = space.failedTries + 1;
      const retryAt = failed >= FREE_TRIES ? now + Math.min(LONGEST_WAIT_MS, FIRST_WAIT_MS * 2 ** (failed - FREE_TRIES)) : null;
      this.options.store.recordPrivateSpaceTry(personId, false, retryAt);
      const what = typeof proof === "string" ? "That passcode is wrong." : "That passkey did not open your private space.";
      throw new PasscodeError(retryAt ? `${what} Try again in ${waitText(retryAt - now)}.` : what, retryAt);
    } finally {
      key.fill(0);
    }
  }

  /** Unwraps a private space's key with its recovery key, which is random, so its tries are not counted. */
  private recoverSpaceKey(personId: string, typed: string): Buffer {
    const space = this.options.store.getPrivateSpace(personId);
    if (!space) throw new PasscodeError("You have no private space yet.");
    const recovery = parseRecoveryKey(typed);
    if (!recovery) throw new PasscodeError("A recovery key has 24 letters and digits.");
    const key = recoveryKeyKey(recovery);
    try {
      return open(key, Buffer.from(space.recoveryWrap, "base64"), spaceKeyAad(personId, "recovery"));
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

  /** Creates a Skish in the person's private space, which has to be open. */
  createAgent(personId: string, input: AgentCreate): Agent {
    const spaceKey = this.openSpaceKey(personId);
    this.options.agents.validateCreate(input, personId);
    const created = this.options.agents.create({ ...input, instructions: "" }, personId, undefined, { locked: true });
    this.options.store.setLocked(personId, created.id, true);
    this.attach(personId, created.id, new Database(":memory:", { strict: true }), vaultKeyOf(spaceKey, personId, created.id));
    // The request that creates the Skish started before it existed, so it reads the vault as the Skish.
    return this.options.store.asViewer({ session: null, vaults: new Set([vaultKey(personId, created.id)]) }, () => {
      this.setInstructions(personId, created.id, input.instructions);
      this.save(personId, created.id);
      return this.options.agents.get(created.id, personId)!;
    });
  }

  private openSpaceKey(personId: string): Buffer {
    const key = this.spaceKeys.get(personId);
    if (!key) throw new PasscodeError("Your private space is locked. Unlock it first.");
    return key;
  }

  // Moving a Skish into the private space and out of it

  /** What stops a Skish from moving into the private space, and what of it other Skishes and old copies already hold. */
  async lockCheck(personId: string, agentId: string): Promise<LockCheck> {
    const agent = this.options.agents.get(agentId, personId);
    if (!agent) throw new AgentInputError("That Skish does not exist.");
    if (agent.locked) throw new AgentInputError("This Skish is already private.");
    const found = agentFootprint(this.options.store.db, { personId, agentId });
    const blockers: string[] = [];
    const { problem } = scanWorkspace(agent.workspace);
    if (problem) blockers.push(`Its workspace cannot move: ${problem}`);
    if (found.pages > 0) blockers.push(`It has ${plural(found.pages, "page")}. Delete them first, because a private Skish cannot keep pages.`);
    if (found.connections > 0) blockers.push("It has a Discord or Slack bot. Remove it first, because those apps have no lock.");
    if (found.scriptTasks > 0) {
      blockers.push(`It has ${plural(found.scriptTasks, "script task")}. Delete them first, because a script runs outside the vault.`);
    }
    if (this.options.store.asHost(() => this.isBusy(personId, agentId))) blockers.push("It is answering. Wait until it finishes.");
    const backups = this.options.home ? (await listUpdateBackups(this.options.home)).length : 0;
    const homeFolder = join(dirname(agent.workspace), "home");
    return {
      blockers,
      attachments: found.attachments,
      sharedThreads: found.sharedThreads,
      sharedMemories: found.sharedMemories,
      connections: [
        ...GOOGLE_SERVICES.filter(({ id }) => SKISHES_TOOL_CATALOG.some((tool) => tool.integration === id && agent.tools[tool.id])).map(({ name }) => name),
        ...(this.options.mcp?.grantedServers(personId, agentId) ?? []),
      ],
      homeFolder: existsSync(homeFolder) && readdirSync(homeFolder).length > 0 ? homeFolder : null,
      backups,
    };
  }

  /**
   * Moves a Skish into the person's private space, which has to be open. Its rows go into a new vault, which is saved before
   * anything is deleted. Then its rows leave `skishes.db`, whose file is rewritten so that no
   * deleted text stays in it, and the update backups lose their copies too. Its attachments are
   * deleted, because a private Skish cannot keep attachments yet, its workspace files move into the vault, and its connections are turned off. Conversations with other Skishes stay where
   * they are. Returns how many update backups were cleaned, and the names of those that were not.
   */
  async moveIn(personId: string, agentId: string): Promise<{ agent: Agent; backupsCleaned: number; backupsFailed: string[] }> {
    this.openSpaceKey(personId);
    const check = await this.lockCheck(personId, agentId);
    if (check.blockers.length) throw new AgentInputError(check.blockers[0]!);
    const backups = this.options.home ? await listUpdateBackups(this.options.home) : [];
    const owner = { personId, agentId };
    await this.leaveGroups(personId, agentId);
    // The checks and the groups waited, so the Skish may have started an answer or moved since, and the space may have locked.
    const agent = this.options.agents.get(agentId, personId);
    if (!agent || agent.locked) throw new AgentInputError("This Skish is already private.");
    if (this.options.store.asHost(() => this.isBusy(personId, agentId))) throw new AgentInputError("It is answering. Wait until it finishes.");
    const { files, problem } = scanWorkspace(agent.workspace);
    if (problem) throw new AgentInputError(`Its workspace cannot move: ${problem}`);
    const spaceVaultKey = vaultKeyOf(this.openSpaceKey(personId), personId, agentId);
    const db = new Database(":memory:", { strict: true });
    this.options.store.prepareVault(db);
    db.transaction(() => {
      copyAgentRows(this.options.store.db, db, owner);
      // Attachments are not copied, because a private Skish cannot keep them yet.
      db.run("DELETE FROM attachments");
      copyFilesIn(files, db);
      db.query("INSERT INTO vault_profile (key, value) VALUES ('instructions', $text)").run({ text: agent.instructions });
    })();
    setWorkspaceAside(agent.workspace);
    this.options.store.setLocked(personId, agentId, true);
    this.attach(personId, agentId, db, spaceVaultKey);
    // The vault is on disk before the Skish counts as locked, and both happen before any plain row
    // or file is deleted. A stop in between leaves rows and files that `start` deletes.
    this.save(personId, agentId);
    this.options.agents.setLocked(agentId, personId, true);
    settleWorkspace(agent.workspace, true);
    this.options.mcp?.removeAgent(personId, agentId);
    this.deleteHostRows(owner);
    const backupsFailed: string[] = [];
    for (const backup of backups) {
      if (!scrubCopy(join(backup.path, "skishes.db"), owner)) backupsFailed.push(backup.name);
    }
    this.onUnlocksChanged(personId);
    const locked = this.options.store.asViewer({ session: null, vaults: new Set([vaultKey(personId, agentId)]) }, () =>
      this.options.agents.get(agentId, personId)!,
    );
    return { agent: locked, backupsCleaned: backups.length - backupsFailed.length, backupsFailed };
  }

  /**
   * Moves a Skish out of the private space: its rows, instructions, and files go back into `skishes.db`,
   * AGENTS.md, and its workspace as plain text, and its vault file is deleted.
   */
  moveOut(personId: string, agentId: string): Agent {
    const vault = this.open.get(vaultKey(personId, agentId));
    const agent = this.options.agents.get(agentId, personId);
    if (!vault || !agent?.locked) throw new AgentInputError("This Skish is not in your private space.");
    if (this.options.store.asHost(() => this.isBusy(personId, agentId))) throw new AgentInputError(`${agent.name} is answering. Wait until it finishes.`);
    if (existsSync(agent.workspace) && readdirSync(agent.workspace).length > 0) {
      throw new AgentInputError(`Something put files in ${agent.name}'s folder on the host, outside the vault. Move them out of ${agent.workspace} first.`);
    }
    const row = vault.db.query("SELECT value FROM vault_profile WHERE key = 'instructions'").get() as { value: string } | null;
    copyFilesOut(vault.db, agent.workspace);
    const host = this.options.store.db;
    host.transaction(() => copyAgentRows(vault.db, host, { personId, agentId }))();
    // The rows are in skishes.db before the Skish stops counting as locked. A stop in between
    // leaves a private Skish whose plain rows and files `start` deletes again, with its vault whole.
    this.options.agents.setLocked(agentId, personId, false, row?.value ?? "");
    settleWorkspace(agent.workspace, false);
    this.forget(personId, agentId);
    rmSync(this.vaultPath(personId, agentId), { force: true });
    this.onUnlocksChanged(personId);
    return this.options.agents.get(agentId, personId)!;
  }

  /**
   * Removes the person's private space after checking its passcode: every Skish moves out, and then the
   * lock is deleted. When one Skish cannot move, the space stays with those that are left in it.
   */
  async removeSpace(personId: string, passcode: string): Promise<void> {
    await this.unlock(null, personId, passcode);
    for (const agent of this.privateAgents(personId)) {
      if (!this.isOpen(personId, agent.id)) throw new AgentInputError(`Skishes cannot read ${agent.name}'s vault, so the space stays. Delete that Skish first.`);
      this.options.store.asHost(() => this.moveOut(personId, agent.id));
    }
    this.options.store.deletePrivateSpace(personId);
    this.unlocks.delete(personId);
    this.closeSpaceIfUnused(personId);
    this.onUnlocksChanged(personId);
  }

  private privateAgents(personId: string): Agent[] {
    return this.options.store.asHost(() => this.options.agents.list(personId).filter((agent) => agent.locked));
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

  /** Decrypts a private Skish's vault into memory. Does nothing when it is open already. */
  private openVault(personId: string, agentId: string, spaceKey: Buffer): void {
    if (this.isOpen(personId, agentId)) return;
    const { header, prefix, body } = readVaultHeader(readFileSync(this.vaultPath(personId, agentId)));
    if (header.version !== 3) throw new VaultCryptoError(`This build does not read vault version ${String(header.version)}.`);
    if (header.personId !== personId || header.agentId !== agentId) throw new VaultCryptoError("This vault belongs to another Skish.");
    const key = vaultKeyOf(spaceKey, personId, agentId);
    const plain = open(key, body, prefix);
    const db = Database.deserialize(plain, { strict: true });
    plain.fill(0);
    this.attach(personId, agentId, db, key);
  }

  private attach(personId: string, agentId: string, db: Database, key: Buffer): void {
    const header: VaultHeader = { version: 3, personId, agentId };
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
    for (const key of this.spaceKeys.values()) key.fill(0);
    this.spaceKeys.clear();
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
   * Forgets a private Skish that is being deleted or moves out: closes its vault without saving. Deleting its folder then deletes the vault file.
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
    this.options.store.setLocked(personId, agentId, false);
  }

  // Unlocks, which let one browser session read the person's private Skishes

  /**
   * Opens the private space for one session after checking the passcode or a passkey, with every vault in
   * it. Each session needs its own unlock, even while the space is open for another. A null session
   * opens it only for the host's own work.
   */
  async unlock(session: string | null, personId: string, proof: string | PasskeyProof): Promise<void> {
    const spaceKey = await this.unwrapSpaceKey(personId, proof);
    try {
      this.opened(personId, spaceKey, session ?? undefined);
    } finally {
      spaceKey.fill(0);
    }
  }

  private opened(personId: string, spaceKey: Buffer, session: string | undefined): void {
    if (!this.spaceKeys.has(personId)) this.spaceKeys.set(personId, Buffer.from(spaceKey));
    for (const agent of this.privateAgents(personId)) {
      try {
        this.openVault(personId, agent.id, spaceKey);
      } catch (error) {
        // One damaged vault must not keep the person out of the others.
        console.error(`Skishes could not open the vault of ${vaultKey(personId, agent.id)}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (session !== undefined) {
      let sessions = this.unlocks.get(personId);
      if (!sessions) this.unlocks.set(personId, (sessions = new Map()));
      sessions.set(session, { lastActive: this.now() });
      this.shown(session);
    }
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

  /** Locks the private space in every session, and closes each vault once no turn is running in it. */
  lock(personId: string): void {
    this.unlocks.delete(personId);
    this.closeSpaceIfUnused(personId);
    this.onUnlocksChanged(personId);
  }

  /** Ends a session's unlocks, such as at sign-out. */
  endSession(session: string): void {
    this.pages.delete(session);
    for (const [personId, sessions] of [...this.unlocks]) {
      if (!sessions.delete(session)) continue;
      if (sessions.size === 0) this.lock(personId);
      else this.onUnlocksChanged(personId);
    }
  }

  /** Whether a session has the person's private space open now. */
  isUnlocked(session: string, personId: string): boolean {
    const unlock = this.unlocks.get(personId)?.get(session);
    return unlock !== undefined && this.isCurrent(session, unlock);
  }

  /** The vaults that a session may read now, as the store's viewer needs them. */
  unlockedBy(session: string): Set<string> {
    return new Set([...this.open.keys()].filter((key) => this.isUnlocked(session, splitKey(key)[0])));
  }

  /** Counts activity in the private space, such as typing or scrolling in a chat there. */
  touch(session: string, personId: string): void {
    const unlock = this.unlocks.get(personId)?.get(session);
    if (unlock && this.isCurrent(session, unlock)) unlock.lastActive = this.now();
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
    for (const [personId, sessions] of [...this.unlocks]) {
      const before = sessions.size;
      for (const [session, unlock] of sessions) if (!this.isCurrent(session, unlock)) sessions.delete(session);
      if (sessions.size === 0) this.lock(personId);
      else if (sessions.size < before) this.onUnlocksChanged(personId);
    }
    const people = new Set([...this.spaceKeys.keys(), ...[...this.open.keys()].map((key) => splitKey(key)[0])]);
    for (const personId of people) this.closeSpaceIfUnused(personId);
  }

  /** Forgets the space's key and closes its vaults, when no session has the space open. */
  private closeSpaceIfUnused(personId: string): void {
    if (this.unlocks.get(personId)?.size) return;
    this.spaceKeys.get(personId)?.fill(0);
    this.spaceKeys.delete(personId);
    for (const key of [...this.open.keys()]) {
      const [owner, agentId] = splitKey(key);
      if (owner === personId) this.closeIfIdle(personId, agentId);
    }
  }

  private isCurrent(session: string, unlock: Unlock): boolean {
    const now = this.now();
    if (now - unlock.lastActive >= this.idleMs) return false;
    const hiddenSince = this.pages.get(session)?.hiddenSince ?? null;
    return hiddenSince === null || now - hiddenSince < this.hiddenMs;
  }

  private closeIfIdle(personId: string, agentId: string): void {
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
    if (!vault || !this.options.store.canView(personId, agentId)) throw new PasscodeError("Your private space is locked. Unlock it first.");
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

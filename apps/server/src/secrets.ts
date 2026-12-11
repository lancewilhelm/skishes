import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { SecretSource, SecretSummary } from "@skishes/protocol";

const DEFAULT_PERSON_ID = "default";
const SECRET_KEY_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const MAX_LABEL_LENGTH = 100;
const MAX_SECRET_BYTES = 16_384;
const EPHEMERAL_TTL_MS = 15 * 60 * 1000;

interface StoredSecretRecord {
  key: string;
  label: string;
  value: string;
  source: SecretSource;
  createdAt: number;
  updatedAt: number;
}

interface SecretsFile {
  version: 1;
  people: Record<string, Record<string, StoredSecretRecord>>;
  mcpTokens?: Record<string, Record<string, string>>;
}

interface EphemeralSecret {
  ref: string;
  personId: string;
  threadId: string;
  label: string;
  value: string;
  expiresAt: number;
}

export class SecretError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "SecretError";
  }
}

export function isValidSecretKey(key: unknown): key is string {
  return typeof key === "string" && SECRET_KEY_RE.test(key);
}

/** Redacts a secret into a short safe hint without exposing sensitive characters. */
export function redactSecretHint(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 12) {
    return `••••${trimmed.slice(-4)}`;
  }
  return "••••";
}

/**
 * Person-scoped host secret store.
 *
 * Persists credentials in `~/.skishes/secrets.json` (mode 0600), strictly outside agent
 * workspaces and SQLite message transcripts. Also manages short-lived, single-use
 * in-memory `secretRef` tokens for secrets collected without a permanent storage key.
 */
export class SecretStore {
  private readonly ephemeral = new Map<string, EphemeralSecret>();

  constructor(private readonly filePath: string) {}

  /** Returns safe metadata for every saved secret belonging to a person. Never returns plaintext values. */
  listSummaries(personId = DEFAULT_PERSON_ID): SecretSummary[] {
    const data = this.readFile();
    const bucket = data.people[personId] ?? {};
    return Object.values(bucket)
      .map(toSummary)
      .sort((a, b) => a.key.localeCompare(b.key));
  }

  /** Checks whether a named secret exists for a person without returning its value. */
  has(key: string, personId = DEFAULT_PERSON_ID): boolean {
    if (!isValidSecretKey(key)) return false;
    const data = this.readFile();
    return Boolean(data.people[personId]?.[key]);
  }

  /**
   * Reads a secret's plaintext value for host-side use ONLY (such as Gmail OAuth and API calls).
   * Never expose this return value to HTTP GET responses, SSE events, or MCP tool results.
   */
  getValue(key: string, personId = DEFAULT_PERSON_ID): string | null {
    if (!isValidSecretKey(key)) return null;
    const data = this.readFile();
    return data.people[personId]?.[key]?.value ?? null;
  }

  /** Saves or updates a named secret for a person and returns its safe metadata summary. */
  set(
    input: {
      key: string;
      value: string;
      label?: string;
      source?: SecretSource;
    },
    personId = DEFAULT_PERSON_ID,
  ): SecretSummary {
    const key = normalizeSecretKey(input.key);
    const value = normalizeSecretValue(input.value);
    const label = normalizeLabel(input.label, key);
    const source: SecretSource = input.source ?? "settings";
    const now = Date.now();

    const data = this.readFile();
    const bucket = (data.people[personId] ??= {});
    const existing = bucket[key];
    const record: StoredSecretRecord = {
      key,
      label,
      value,
      source,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    bucket[key] = record;
    this.writeFile(data);
    return toSummary(record);
  }

  /** Removes a saved secret by key. Returns true if it existed. */
  delete(key: string, personId = DEFAULT_PERSON_ID): boolean {
    if (!isValidSecretKey(key)) {
      throw new SecretError(400, "Invalid secret key.");
    }
    const data = this.readFile();
    const bucket = data.people[personId];
    if (!bucket || !(key in bucket)) return false;
    delete bucket[key];
    this.writeFile(data);
    return true;
  }

  /** Removes every saved and ephemeral secret belonging to one person. */
  deletePerson(personId: string): void {
    const data = this.readFile();
    if (personId in data.people || data.mcpTokens?.[personId]) {
      delete data.people[personId];
      if (data.mcpTokens) delete data.mcpTokens[personId];
      this.writeFile(data);
    }
    for (const [ref, entry] of this.ephemeral) {
      if (entry.personId === personId) this.ephemeral.delete(ref);
    }
  }

  getMcpToken(personId: string, connectionId: string): string | null {
    return this.readFile().mcpTokens?.[personId]?.[connectionId] ?? null;
  }

  setMcpToken(personId: string, connectionId: string, value: string): void {
    const data = this.readFile();
    const people = (data.mcpTokens ??= {});
    const tokens = (people[personId] ??= {});
    tokens[connectionId] = normalizeSecretValue(value);
    this.writeFile(data);
  }

  deleteMcpToken(personId: string, connectionId: string): void {
    const data = this.readFile();
    const tokens = data.mcpTokens?.[personId];
    if (!tokens?.[connectionId]) return;
    delete tokens[connectionId];
    this.writeFile(data);
  }

  /**
   * Stores a one-time secret in memory only and returns an opaque `skishes_sec_...` reference.
   * The reference can be redeemed once by a host-side Skishes tool in the same thread before expiry.
   */
  issueEphemeralRef(
    input: { threadId: string; label: string; value: string },
    personId = DEFAULT_PERSON_ID,
  ): string {
    this.pruneExpired();
    const value = normalizeSecretValue(input.value);
    const bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    let hex = "";
    for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
    const ref = `skishes_sec_${hex}`;
    this.ephemeral.set(ref, {
      ref,
      personId,
      threadId: input.threadId,
      label: input.label.trim() || "Secret",
      value,
      expiresAt: Date.now() + EPHEMERAL_TTL_MS,
    });
    return ref;
  }

  /**
   * Consumes a one-time ephemeral `secretRef` scoped to the given thread and person.
   * Returns null if missing, expired, or belonging to another thread/person.
   */
  redeemEphemeralRef(ref: string, threadId: string, personId = DEFAULT_PERSON_ID): string | null {
    this.pruneExpired();
    const entry = this.ephemeral.get(ref);
    if (!entry) return null;
    if (entry.threadId !== threadId || entry.personId !== personId) return null;
    this.ephemeral.delete(ref);
    return entry.value;
  }

  /** Clears any unredeemed ephemeral references associated with a thread. */
  clearThreadRefs(threadId: string): void {
    for (const [ref, entry] of this.ephemeral) {
      if (entry.threadId === threadId) this.ephemeral.delete(ref);
    }
  }

  private pruneExpired(): void {
    const now = Date.now();
    for (const [ref, entry] of this.ephemeral) {
      if (entry.expiresAt <= now) this.ephemeral.delete(ref);
    }
  }

  private readFile(): SecretsFile {
    if (!existsSync(this.filePath)) {
      return { version: 1, people: {} };
    }
    try {
      const raw = JSON.parse(readFileSync(this.filePath, "utf8")) as Partial<SecretsFile>;
      if (raw && raw.version === 1 && typeof raw.people === "object" && raw.people !== null) {
        return raw as SecretsFile;
      }
    } catch {
      // Fall through to throw a clear host error rather than silently wiping secrets.
    }
    throw new SecretError(500, "Skishes could not read its local secrets file.");
  }

  private writeFile(data: SecretsFile): void {
    const dir = dirname(this.filePath);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
    try {
      chmodSync(tmp, 0o600);
    } catch {
      // Best-effort on filesystems that ignore chmod.
    }
    renameSync(tmp, this.filePath);
  }
}

function toSummary(record: StoredSecretRecord): SecretSummary {
  return {
    key: record.key,
    label: record.label,
    hint: redactSecretHint(record.value),
    source: record.source,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function normalizeSecretKey(key: string): string {
  const trimmed = key.trim().toLowerCase();
  if (!SECRET_KEY_RE.test(trimmed)) {
    throw new SecretError(
      400,
      'Secret keys must start with a letter or digit and use only lowercase letters, numbers, ".", "_", or "-" (up to 80 characters).',
    );
  }
  return trimmed;
}

function normalizeSecretValue(value: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new SecretError(400, "Secret value cannot be empty.");
  }
  const bytes = Buffer.byteLength(value, "utf8");
  if (bytes > MAX_SECRET_BYTES) {
    throw new SecretError(400, `Secret value must be under ${MAX_SECRET_BYTES} bytes.`);
  }
  return value;
}

function normalizeLabel(label: string | undefined, fallbackKey: string): string {
  const trimmed = (label ?? "").replace(/\s+/g, " ").trim();
  if (!trimmed) return fallbackKey;
  if (trimmed.length > MAX_LABEL_LENGTH) {
    throw new SecretError(400, `Secret label must be under ${MAX_LABEL_LENGTH} characters.`);
  }
  return trimmed;
}

import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, scrypt, timingSafeEqual } from "node:crypto";

/**
 * The encryption behind locked Skishes, with no state of its own. A person's private passcode, or
 * their recovery key, unwraps their private key. That key unwraps each vault's own key, which
 * encrypts the vault file. See "Locked Skishes" in docs/spec.md.
 */

/** What kind of passcode a person chose. A six-digit code is also wrapped with the host's device key. */
export type PasscodeKind = "code" | "passphrase";

export interface ScryptParams {
  /** The salt, base64. */
  salt: string;
  N: number;
  r: number;
  p: number;
}

/** About 70 ms and 64 MB on a laptop, once for each unlock. */
export const SCRYPT_DEFAULTS = { N: 2 ** 16, r: 8, p: 1 } as const;

const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

export class VaultCryptoError extends Error {}

/** Checks a passcode's shape. Returns a sentence for the person, or null when it is fine. */
export function passcodeProblem(passcode: string, kind: PasscodeKind): string | null {
  if (kind === "code") return /^\d{6}$/.test(passcode) ? null : "The code needs exactly six digits.";
  const words = passcode.trim().split(/\s+/).filter(Boolean);
  if (passcode.length >= 12 || words.length >= 4) return null;
  return "The passphrase needs at least 12 characters or four words.";
}

export function newScryptParams(): ScryptParams {
  return { salt: randomBytes(16).toString("base64"), ...SCRYPT_DEFAULTS };
}

/**
 * The key that wraps a person's private key. For a six-digit code, the host's device key is mixed
 * in, so that a copy of the data folder alone gives nothing to guess against.
 */
export async function passcodeKey(passcode: string, params: ScryptParams, deviceKey: Buffer | null): Promise<Buffer> {
  const stretched = await new Promise<Buffer>((resolve, reject) =>
    scrypt(passcode.normalize("NFKC"), Buffer.from(params.salt, "base64"), KEY_BYTES, {
      N: params.N,
      r: params.r,
      p: params.p,
      maxmem: 256 * 1024 * 1024,
    }, (error, key) => (error ? reject(error) : resolve(key))),
  );
  if (!deviceKey) return stretched;
  const mixed = Buffer.from(hkdfSync("sha256", Buffer.concat([stretched, deviceKey]), Buffer.alloc(0), "skishes private key with device", KEY_BYTES));
  stretched.fill(0);
  return mixed;
}

// A recovery key is 24 letters and digits from Crockford's base32, in six groups of four, which is 120 bits.
const RECOVERY_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const RECOVERY_BYTES = 15;

export function newRecoveryKey(): string {
  return formatRecoveryKey(randomBytes(RECOVERY_BYTES));
}

function formatRecoveryKey(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += RECOVERY_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return out.match(/.{4}/g)!.join("-");
}

/** Reads a recovery key as a person may type it: any case, with or without dashes and spaces. */
export function parseRecoveryKey(typed: string): Buffer | null {
  const clean = typed.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  if (clean.length !== 24) return null;
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of clean) {
    const index = RECOVERY_ALPHABET.indexOf(char);
    if (index < 0) return null;
    value = ((value << 5) | index) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** The key that wraps a person's private key from their recovery key. The recovery key is random, so it needs no stretching. */
export function recoveryKeyKey(recovery: Buffer): Buffer {
  return Buffer.from(hkdfSync("sha256", recovery, Buffer.alloc(0), "skishes private key recovery", KEY_BYTES));
}

/**
 * The key that wraps a person's private key from a passkey's PRF output, for one credential. The
 * output is random, so it needs no stretching.
 */
export function passkeyKey(secret: Buffer, personId: string, credentialId: string): Buffer {
  return Buffer.from(hkdfSync("sha256", secret, Buffer.alloc(0), `skishes private key passkey ${personId} ${credentialId}`, KEY_BYTES));
}

export function newKey(): Buffer {
  return randomBytes(KEY_BYTES);
}

/** Encrypts with AES-256-GCM. The result is the nonce, the cipher text, and the tag. */
export function seal(key: Buffer, plain: Uint8Array, aad: string | Uint8Array): Buffer {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(typeof aad === "string" ? Buffer.from(aad) : aad);
  return Buffer.concat([nonce, cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
}

/** Decrypts what `seal` wrote. Throws VaultCryptoError on a wrong key or a changed byte. */
export function open(key: Buffer, sealed: Uint8Array, aad: string | Uint8Array): Buffer {
  if (sealed.length < NONCE_BYTES + TAG_BYTES) throw new VaultCryptoError("The sealed data is too short.");
  const bytes = Buffer.from(sealed.buffer, sealed.byteOffset, sealed.byteLength);
  const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, NONCE_BYTES));
  decipher.setAAD(typeof aad === "string" ? Buffer.from(aad) : aad);
  decipher.setAuthTag(bytes.subarray(bytes.length - TAG_BYTES));
  try {
    return Buffer.concat([decipher.update(bytes.subarray(NONCE_BYTES, bytes.length - TAG_BYTES)), decipher.final()]);
  } catch {
    throw new VaultCryptoError("The key does not open this data.");
  }
}

export function sameBytes(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

// The vault file: a magic number, the header's length and JSON, then the sealed database.
const MAGIC = Buffer.from("SKVAULT1");

export interface VaultHeader {
  version: 1;
  personId: string;
  agentId: string;
  /** The vault's own key, sealed with the person's private key, base64. */
  key: string;
}

/** Writes a vault file. The header is bound to the sealed database, so neither can be swapped. */
export function encodeVault(header: VaultHeader, vaultKey: Buffer, database: Uint8Array): Buffer {
  const json = Buffer.from(JSON.stringify(header));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(json.length);
  const prefix = Buffer.concat([MAGIC, length, json]);
  return Buffer.concat([prefix, seal(vaultKey, database, prefix)]);
}

export function readVaultHeader(file: Uint8Array): { header: VaultHeader; prefix: Buffer; body: Buffer } {
  const bytes = Buffer.from(file.buffer, file.byteOffset, file.byteLength);
  if (bytes.length < MAGIC.length + 4 || !bytes.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new VaultCryptoError("This is not a Skishes vault.");
  }
  const length = bytes.readUInt32BE(MAGIC.length);
  const end = MAGIC.length + 4 + length;
  if (end > bytes.length) throw new VaultCryptoError("The vault's header is cut short.");
  const header = JSON.parse(bytes.subarray(MAGIC.length + 4, end).toString("utf8")) as VaultHeader;
  if (header.version !== 1) throw new VaultCryptoError(`Vault version ${String(header.version)} is newer than this build reads.`);
  return { header, prefix: bytes.subarray(0, end), body: bytes.subarray(end) };
}

/** What the vault's own key is sealed with, so that one vault's key cannot open another's. */
export function vaultKeyAad(personId: string, agentId: string): string {
  return `skishes vault key ${personId}/${agentId}`;
}

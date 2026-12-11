import { createHash, sign, verify } from "node:crypto";
import type { ReleaseChannel } from "@skishes/protocol";

/** The shape of manifest.json that this code writes and reads. A host refuses other formats. */
export const MANIFEST_FORMAT = 1;

export interface ManifestAsset {
  name: string;
  size: number;
  sha256: string;
}

/** What each release publishes as manifest.json, signed in manifest.json.sig. */
export interface ReleaseManifest {
  format: typeof MANIFEST_FORMAT;
  version: string;
  channel: ReleaseChannel;
  commit: string;
  publishedAt: string;
  /** The database schema version that this build migrates to. */
  schemaVersion: number;
  /** Keyed by "<os>-<arch>", such as "linux-x64". */
  assets: Record<string, ManifestAsset>;
}

export function describeAsset(name: string, bytes: Uint8Array): ManifestAsset {
  return { name, size: bytes.byteLength, sha256: createHash("sha256").update(bytes).digest("hex") };
}

/** The exact bytes that a release publishes and signs. */
export function manifestBytes(manifest: ReleaseManifest): Buffer {
  return Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
}

/** A base64 Ed25519 signature of the bytes, which is what manifest.json.sig holds. */
export function signBytes(bytes: Uint8Array, privateKeyPem: string): string {
  return `${sign(null, bytes, privateKeyPem).toString("base64")}\n`;
}

export function verifySignature(bytes: Uint8Array, signature: string, publicKeyPem: string): boolean {
  try {
    return verify(null, bytes, publicKeyPem, Buffer.from(signature.trim(), "base64"));
  } catch {
    return false;
  }
}

const VERSION_PATTERN = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;

function isAsset(value: unknown): value is ManifestAsset {
  if (typeof value !== "object" || value === null) return false;
  const asset = value as Record<string, unknown>;
  return (
    typeof asset.name === "string" &&
    /^[A-Za-z0-9._-]+$/.test(asset.name) &&
    Number.isInteger(asset.size) &&
    typeof asset.sha256 === "string" &&
    /^[0-9a-f]{64}$/.test(asset.sha256)
  );
}

/** Reads manifest.json after its signature checked out. Returns null when its shape is not one this build knows. */
export function parseManifest(bytes: Uint8Array): ReleaseManifest | null {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const m = value as Record<string, unknown>;
  const valid =
    m.format === MANIFEST_FORMAT &&
    typeof m.version === "string" &&
    VERSION_PATTERN.test(m.version) &&
    (m.channel === "stable" || m.channel === "dev") &&
    typeof m.commit === "string" &&
    /^[0-9a-f]{40}$/.test(m.commit) &&
    typeof m.publishedAt === "string" &&
    Number.isInteger(m.schemaVersion) &&
    typeof m.assets === "object" &&
    m.assets !== null &&
    Object.values(m.assets).every(isAsset);
  return valid ? (m as unknown as ReleaseManifest) : null;
}

/**
 * Orders two versions by semantic-version precedence, ignoring build metadata after "+".
 * Returns a negative number when a is older than b.
 */
export function compareVersions(a: string, b: string): number {
  const parse = (version: string) => {
    const plain = version.split("+")[0]!;
    const dash = plain.indexOf("-");
    const core = dash < 0 ? plain : plain.slice(0, dash);
    return { core: core.split(".").map(Number), pre: dash < 0 ? [] : plain.slice(dash + 1).split(".") };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) {
    const diff = (x.core[i] ?? 0) - (y.core[i] ?? 0);
    if (diff !== 0) return diff;
  }
  // A release sorts after its prereleases.
  if (x.pre.length === 0 || y.pre.length === 0) return y.pre.length - x.pre.length;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) return Number(p) - Number(q);
    if (pn !== qn) return pn ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

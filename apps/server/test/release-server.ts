// A stand-in for GitHub Releases that serves signed manifests and real compiled builds.
import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { ReleaseChannel } from "@skishes/protocol";
import { describeAsset, MANIFEST_FORMAT, manifestBytes, type ReleaseManifest, signBytes } from "../src/release.ts";
import { SCHEMA_VERSION } from "../src/store.ts";

const pair = generateKeyPairSync("ed25519");
/** The key pair that this test run signs its releases with. */
export const signingKey = {
  publicKey: pair.publicKey.export({ type: "spki", format: "pem" }).toString(),
  privateKey: pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
};

const repo = resolve(import.meta.dir, "../../..");

/** Compiles Skishes with a baked version, the same way that a release does, and returns its path. */
export function buildSkishes(
  dir: string,
  build: { channel: ReleaseChannel; commit: string; number?: string; version?: string },
): string {
  mkdirSync(dir, { recursive: true });
  const outfile = join(dir, "skishes");
  const proc = Bun.spawnSync(["bun", "scripts/build.ts", "--outfile", outfile], {
    cwd: repo,
    env: {
      ...process.env,
      SKISHES_CHANNEL: build.channel,
      SKISHES_COMMIT: build.commit,
      SKISHES_BUILD_NUMBER: build.number ?? "0",
      ...(build.version ? { SKISHES_VERSION: build.version } : {}),
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) throw new Error(`build failed: ${proc.stderr.toString()}`);
  return outfile;
}

export interface RecordedRequest {
  method: string;
  path: string;
  search: string;
  userAgent: string | null;
  cookie: string | null;
  ifNoneMatch: string | null;
  etag: string | null;
  status: number;
}

/**
 * Serves GitHub's layout: /download/<tag>/<file> for a release and /latest/download/<file>
 * for the newest stable release. `url` stands for https://github.com/<owner>/<repo>/releases.
 */
export class FakeReleaseServer {
  readonly requests: RecordedRequest[] = [];
  private readonly files = new Map<string, Uint8Array>();
  private latest: string | null = null;
  private failures = 0;
  private readonly server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => this.handle(req) });
  readonly url = `http://127.0.0.1:${this.server.port}`;

  /** Publishes a release with one build. Stable releases become the latest release. */
  publish(input: {
    channel: ReleaseChannel;
    version: string;
    commit: string;
    target: string;
    binary: string;
    schemaVersion?: number;
  }): ReleaseManifest {
    const tag = input.channel === "dev" ? "dev" : `v${input.version}`;
    const name = `skishes-${input.target}`;
    const bytes = readFileSync(input.binary);
    const manifest: ReleaseManifest = {
      format: MANIFEST_FORMAT,
      version: input.version,
      channel: input.channel,
      commit: input.commit,
      publishedAt: new Date().toISOString(),
      schemaVersion: input.schemaVersion ?? SCHEMA_VERSION,
      assets: { [input.target]: describeAsset(name, bytes) },
    };
    const signed = manifestBytes(manifest);
    this.files.set(`${tag}/${name}`, bytes);
    this.files.set(`${tag}/manifest.json`, signed);
    this.files.set(`${tag}/manifest.json.sig`, Buffer.from(signBytes(signed, signingKey.privateKey)));
    if (input.channel === "stable") this.latest = tag;
    return manifest;
  }

  /** Changes a published manifest without signing it again, as an attacker would. */
  tamperManifest(channel: ReleaseChannel, change: (manifest: ReleaseManifest) => ReleaseManifest): void {
    const key = `${channel === "dev" ? "dev" : this.latest}/manifest.json`;
    const manifest = JSON.parse(new TextDecoder().decode(this.files.get(key)!)) as ReleaseManifest;
    this.files.set(key, manifestBytes(change(manifest)));
  }

  tamperAsset(name: string, change: (bytes: Buffer) => Buffer): void {
    for (const [key, bytes] of this.files) {
      if (key.endsWith(`/${name}`)) this.files.set(key, change(Buffer.from(bytes)));
    }
  }

  /** Answers the next manifest requests with a server error. */
  failNext(count: number): void {
    this.failures = count;
  }

  stop(): void {
    this.server.stop(true);
  }

  private handle(req: Request): Response {
    const url = new URL(req.url);
    const record: RecordedRequest = {
      method: req.method,
      path: url.pathname,
      search: url.search,
      userAgent: req.headers.get("user-agent"),
      cookie: req.headers.get("cookie"),
      ifNoneMatch: req.headers.get("if-none-match"),
      etag: null,
      status: 404,
    };
    this.requests.push(record);
    const respond = (status: number, body: Uint8Array | null = null, etag: string | null = null) => {
      record.status = status;
      record.etag = etag;
      return new Response(body, { status, headers: etag ? { etag } : {} });
    };

    const latest = /^\/latest\/download\/([^/]+)$/.exec(url.pathname);
    if (latest) {
      // GitHub redirects to the release's own download address.
      if (!this.latest) return respond(404);
      record.status = 302;
      return Response.redirect(`${this.url}/download/${this.latest}/${latest[1]}`, 302);
    }
    const match = /^\/download\/([^/]+)\/([^/]+)$/.exec(url.pathname);
    const bytes = match ? this.files.get(`${match[1]}/${match[2]}`) : undefined;
    if (!bytes) return respond(404);
    if (match![2] === "manifest.json" && this.failures > 0) {
      this.failures--;
      return respond(500);
    }
    const etag = `"${createHash("sha256").update(bytes).digest("hex").slice(0, 16)}"`;
    if (record.ifNoneMatch === etag) return respond(304, null, etag);
    return respond(200, bytes, etag);
  }
}

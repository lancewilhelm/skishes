#!/usr/bin/env bun
// Writes manifest.json and its Ed25519 signature, manifest.json.sig, for the builds in a folder.
//
//   STAF_RELEASE_SIGNING_KEY="$(cat key.pem)" bun scripts/release-manifest.ts dist
//
// The folder holds staf-<os>-<arch> files from `bun scripts/build.ts --all`. The version,
// channel, commit, and schema version come from running the build for this machine, so
// the manifest describes what the binaries report. The script checks the signature against
// the public key in apps/server/src/release-key.ts (or STAF_RELEASE_PUBLIC_KEY, for test
// builds), so that a secret that does not match the committed key fails here and not on
// every host.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { RELEASE_PUBLIC_KEY } from "../apps/server/src/release-key.ts";
import {
  describeAsset,
  MANIFEST_FORMAT,
  manifestBytes,
  type ReleaseManifest,
  signBytes,
  verifySignature,
} from "../apps/server/src/release.ts";

function main(folder: string): void {
  const privateKey = process.env.STAF_RELEASE_SIGNING_KEY;
  if (!privateKey) fail("Set STAF_RELEASE_SIGNING_KEY to the release signing key (run scripts/release-key.sh once).");
  const publicKey = process.env.STAF_RELEASE_PUBLIC_KEY || RELEASE_PUBLIC_KEY;
  if (!publicKey) fail("apps/server/src/release-key.ts has no public key. Run scripts/release-key.sh and commit the key.");

  const names = readdirSync(folder).filter((name) => /^staf-(darwin|linux)-(arm64|x64)$/.test(name));
  if (names.length === 0) fail(`${folder} has no staf-<os>-<arch> builds.`);
  const native = join(folder, `staf-${process.platform}-${process.arch}`);
  const proc = Bun.spawnSync([native, "version", "--json"], { stdout: "pipe", stderr: "pipe" });
  if (proc.exitCode !== 0) fail(`${native} version --json failed: ${proc.stderr.toString()}`);
  const build = JSON.parse(proc.stdout.toString()) as Pick<ReleaseManifest, "version" | "channel" | "commit" | "schemaVersion">;
  if (build.channel !== "dev" && build.channel !== "stable") fail(`${native} is a ${build.channel} build.`);

  const manifest: ReleaseManifest = {
    format: MANIFEST_FORMAT,
    version: build.version,
    channel: build.channel,
    commit: build.commit,
    publishedAt: new Date().toISOString(),
    schemaVersion: build.schemaVersion,
    assets: Object.fromEntries(
      names.sort().map((name) => [name.slice("staf-".length), describeAsset(name, readFileSync(join(folder, name)))]),
    ),
  };
  const bytes = manifestBytes(manifest);
  const signature = signBytes(bytes, privateKey);
  if (!verifySignature(bytes, signature, publicKey)) {
    fail("STAF_RELEASE_SIGNING_KEY does not match the committed public key. Run scripts/release-key.sh again.");
  }
  writeFileSync(join(folder, "manifest.json"), bytes);
  writeFileSync(join(folder, "manifest.json.sig"), signature);
  process.stdout.write(`Signed manifest.json for Staf ${manifest.version} (${manifest.channel}) with ${names.length} builds.\n`);
}

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

if (import.meta.main) main(resolve(process.argv[2] ?? "dist"));

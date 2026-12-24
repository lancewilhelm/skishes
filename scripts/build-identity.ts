#!/usr/bin/env bun
// The version, channel, commit, and schema version of a build, from the environment and the
// source. `build.ts` bakes them into a binary, and `release-manifest.ts` signs them. Both read
// them here, so the job that holds the signing key never has to run a binary to learn them.
//
//   bun scripts/build-identity.ts      print them as `skishes version --json` does
//
//   SKISHES_CHANNEL       dev (default) or stable
//   SKISHES_VERSION       the stable version, such as 0.2.0 (default: the package version)
//   SKISHES_BUILD_NUMBER  the dev build number (default 0, so any CI dev build is newer)
//   SKISHES_COMMIT        the full commit (default: git rev-parse HEAD)
//
// This file imports no packages, because the job that signs a release installs none.
import { resolve } from "node:path";
import pkg from "../apps/server/package.json";
import { SCHEMA_VERSION } from "../apps/server/src/schema-version.ts";

export interface BuildIdentity {
  version: string;
  channel: "dev" | "stable";
  commit: string;
  schemaVersion: number;
}

/** Throws an Error that says which value is wrong. */
export function buildIdentity(env: Record<string, string | undefined> = process.env): BuildIdentity {
  const channel = env.SKISHES_CHANNEL || "dev";
  if (channel !== "dev" && channel !== "stable") throw new Error(`SKISHES_CHANNEL must be dev or stable, not "${channel}".`);
  const commit = env.SKISHES_COMMIT || headCommit();
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`SKISHES_COMMIT must be a full 40-character commit, not "${commit}".`);
  const base = env.SKISHES_VERSION || pkg.version;
  if (!/^\d+\.\d+\.\d+$/.test(base)) throw new Error(`The version must look like 1.2.3, not "${base}".`);
  const number = env.SKISHES_BUILD_NUMBER || "0";
  if (!/^\d+$/.test(number)) throw new Error(`SKISHES_BUILD_NUMBER must be a whole number, not "${number}".`);
  const version = channel === "stable" ? base : `${base}-dev.${number}+${commit.slice(0, 7)}`;
  return { version, channel, commit, schemaVersion: SCHEMA_VERSION };
}

function headCommit(): string {
  const proc = Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: resolve(import.meta.dir, ".."), stdout: "pipe", stderr: "pipe" });
  return proc.stdout.toString().trim();
}

if (import.meta.main) {
  try {
    process.stdout.write(`${JSON.stringify(buildIdentity())}\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}

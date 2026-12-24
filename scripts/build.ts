#!/usr/bin/env bun
// Compiles Skishes into one binary and bakes its version, channel, and commit into it.
//
//   bun scripts/build.ts                          dist/skishes for this machine
//   bun scripts/build.ts --all                    dist/skishes-<os>-<arch> for every release target
//   bun scripts/build.ts --target bun-linux-x64 --outfile /tmp/skishes
//
// The environment picks the version, channel, and commit (see build-identity.ts).
// SKISHES_RELEASE_PUBLIC_KEY is a PEM public key that replaces the committed release key, for
// test builds that a fake release server signs.
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { buildIdentity } from "./build-identity.ts";

const TARGETS = ["bun-darwin-arm64", "bun-darwin-x64", "bun-linux-arm64", "bun-linux-x64"] as const;

const repo = resolve(import.meta.dir, "..");
const { values } = parseArgs({
  options: {
    all: { type: "boolean", default: false },
    target: { type: "string" },
    outfile: { type: "string" },
    outdir: { type: "string", default: resolve(repo, "dist") },
  },
});

const env = process.env;
const { version, channel, commit } = identity();

const build: Record<string, string> = { version, channel, commit };
if (env.SKISHES_RELEASE_PUBLIC_KEY) build.publicKey = env.SKISHES_RELEASE_PUBLIC_KEY;

const jobs: { target: string | null; outfile: string }[] = values.all
  ? TARGETS.map((target) => ({ target, outfile: resolve(values.outdir, `skishes-${target.slice(4)}`) }))
  : [{ target: values.target ?? null, outfile: resolve(values.outfile ?? resolve(values.outdir, "skishes")) }];

for (const job of jobs) {
  const proc = Bun.spawnSync(
    [
      process.execPath,
      "build",
      "src/main.ts",
      "--compile",
      "--minify",
      // The web app loads views that the first screen does not need, such as Settings, later.
      "--splitting",
      "--define",
      `process.env.NODE_ENV="production"`,
      "--define",
      `SKISHES_BUILD=${JSON.stringify(build)}`,
      ...(job.target ? [`--target=${job.target}`] : []),
      "--outfile",
      job.outfile,
    ],
    { cwd: resolve(repo, "apps/server"), env: { ...env, NODE_ENV: "production" }, stdout: "inherit", stderr: "inherit" },
  );
  if (proc.exitCode !== 0) fail(`Building ${job.outfile} failed.`);
}
process.stdout.write(`Built Skishes ${version} (${channel}) into ${jobs.map((job) => job.outfile).join(", ")}\n`);

function identity() {
  try {
    return buildIdentity(env);
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
}

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

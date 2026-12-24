import { afterAll, describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { SCHEMA_VERSION } from "../src/store.ts";

const repo = resolve(import.meta.dir, "../../..");
const root = mkdtempSync(join(tmpdir(), "skishes-build-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function run(command: string[], env: Record<string, string> = {}) {
  const proc = Bun.spawnSync(command, { cwd: repo, env: { ...process.env, ...env }, stdout: "pipe", stderr: "pipe" });
  return { code: proc.exitCode, stdout: proc.stdout.toString(), stderr: proc.stderr.toString() };
}

const commit = "0123456789abcdef0123456789abcdef01234567";

describe("build identity", () => {
  test("a dev build reports its version, channel, and commit", () => {
    const binary = join(root, "skishes-dev");
    const built = run(["bun", "scripts/build.ts", "--outfile", binary], {
      SKISHES_CHANNEL: "dev",
      SKISHES_BUILD_NUMBER: "42",
      SKISHES_COMMIT: commit,
    });
    expect(built.stderr).not.toContain("failed");
    expect(built.code).toBe(0);

    expect(run([binary, "--version"]).stdout).toBe("Skishes 0.2.0-dev.42+0123456 (dev, commit 0123456789ab)\n");
    expect(JSON.parse(run([binary, "version", "--json"]).stdout)).toEqual({
      version: "0.2.0-dev.42+0123456",
      channel: "dev",
      commit,
      schemaVersion: SCHEMA_VERSION,
    });
  });

  test("signing a release reads the build's identity from the source, and never runs the build", () => {
    const folder = join(root, "release");
    mkdirSync(folder);
    const ran = join(root, "ran");
    // A build that leaves a file when something runs it.
    writeFileSync(join(folder, `skishes-${process.platform}-${process.arch}`), `#!/bin/sh\ntouch "${ran}"\necho '{"version":"9.9.9","channel":"dev"}'\n`, { mode: 0o755 });
    const pair = generateKeyPairSync("ed25519");
    const env = { SKISHES_CHANNEL: "dev", SKISHES_BUILD_NUMBER: "42", SKISHES_COMMIT: commit, SKISHES_VERSION: "" };
    const signed = run(["bun", "scripts/release-manifest.ts", folder], {
      ...env,
      SKISHES_RELEASE_SIGNING_KEY: pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      SKISHES_RELEASE_PUBLIC_KEY: pair.publicKey.export({ type: "spki", format: "pem" }).toString(),
    });
    expect(signed).toMatchObject({ code: 0, stderr: "" });
    expect(existsSync(ran)).toBe(false);
    const identity = { version: "0.2.0-dev.42+0123456", channel: "dev", commit, schemaVersion: SCHEMA_VERSION };
    expect(JSON.parse(readFileSync(join(folder, "manifest.json"), "utf8"))).toMatchObject(identity);
    // The release workflow compares this with what the build reports.
    expect(JSON.parse(run(["bun", "scripts/build-identity.ts"], env).stdout)).toEqual(identity);
  });

  test("a stable build carries the release version", () => {
    const binary = join(root, "skishes-stable");
    expect(
      run(["bun", "scripts/build.ts", "--outfile", binary], { SKISHES_CHANNEL: "stable", SKISHES_VERSION: "1.4.0", SKISHES_COMMIT: commit })
        .code,
    ).toBe(0);
    expect(JSON.parse(run([binary, "version", "--json"]).stdout)).toMatchObject({ version: "1.4.0", channel: "stable" });
  });

  test("a host that runs from source says so", () => {
    expect(run(["bun", "apps/server/src/main.ts", "--version"]).stdout).toBe("Skishes 0.2.0 (source)\n");
  });
});

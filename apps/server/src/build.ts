import type { BuildInfo, ReleaseChannel } from "@skishes/protocol";
import pkg from "../package.json";
import { RELEASE_PUBLIC_KEY } from "./release-key.ts";
import { SCHEMA_VERSION } from "./store.ts";

/** What `scripts/build.ts` bakes into a compiled binary with `--define`. */
interface BakedBuild {
  version: string;
  channel: ReleaseChannel;
  commit: string;
  /** Replaces the committed release key, for test builds that a fake release server signs. */
  publicKey?: string;
}

declare const SKISHES_BUILD: BakedBuild | undefined;

const baked = typeof SKISHES_BUILD === "object" ? SKISHES_BUILD : null;

/** This copy of Skishes. A host that runs from source (`bun run dev`) reports the "source" channel. */
export const BUILD: BuildInfo = baked
  ? { version: baked.version, channel: baked.channel, commit: baked.commit, schemaVersion: SCHEMA_VERSION }
  : { version: pkg.version, channel: "source", commit: null, schemaVersion: SCHEMA_VERSION };

/** The Ed25519 public key (PEM) that release manifests must be signed with, or null when none is set. */
export const RELEASE_KEY: string | null = baked?.publicKey ?? RELEASE_PUBLIC_KEY;

/** The text that `skishes --version` prints. */
export function versionText(build: BuildInfo = BUILD): string {
  const commit = build.commit ? `, commit ${build.commit.slice(0, 12)}` : "";
  return `Skishes ${build.version} (${build.channel}${commit})`;
}

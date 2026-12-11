#!/bin/sh
# Creates the Ed25519 key pair that signs Skishes' release manifests, once.
#
# It writes the public key into apps/server/src/release-key.ts, which you then commit, and
# stores the private key in the GitHub Actions secret SKISHES_RELEASE_SIGNING_KEY with
# `gh secret set`. The private key exists on this machine only in a temporary folder that
# the script deletes.
#
# Hosts trust only the public key that their build carries. Replacing the key therefore
# means that every host must be updated by hand once. Pass --replace to do that anyway.
set -eu

repo=$(cd "$(dirname "$0")/.." && pwd)
cd "$repo"
secret=SKISHES_RELEASE_SIGNING_KEY
keyfile=apps/server/src/release-key.ts

for tool in gh bun; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    printf 'This script needs %s on PATH.\n' "$tool" >&2
    exit 1
  fi
done

if gh secret list | grep -q "^$secret[[:space:]]" && [ "${1:-}" != --replace ]; then
  printf 'The secret %s is already set. Hosts trust only the committed public key,\n' "$secret" >&2
  printf 'so a new key means updating every host by hand once. Run with --replace to do it anyway.\n' >&2
  exit 1
fi

umask 077
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT

SKISHES_KEY_DIR="$dir" bun -e '
const { generateKeyPairSync } = require("node:crypto");
const { writeFileSync } = require("node:fs");
const pair = generateKeyPairSync("ed25519");
const dir = process.env.SKISHES_KEY_DIR;
writeFileSync(`${dir}/private.pem`, pair.privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
writeFileSync(`${dir}/public.pem`, pair.publicKey.export({ type: "spki", format: "pem" }));
'

gh secret set "$secret" < "$dir/private.pem"

{
  printf '%s\n' "// The Ed25519 public key that signs Skishes' release manifests. \`scripts/release-key.sh\` writes it."
  printf '%s\n' "// Until a key is set, a host cannot check for updates."
  printf '%s' 'export const RELEASE_PUBLIC_KEY: string | null = `'
  cat "$dir/public.pem"
  printf '%s\n' '`;'
} > "$keyfile"

printf '\nSet the Actions secret %s. The public key for the source is:\n\n' "$secret"
cat "$dir/public.pem"
printf '\nIt is now in %s. Commit that file and push it to main, which publishes the first\n' "$keyfile"
printf 'signed dev build.\n'

#!/usr/bin/env bash
# Builds the files that the Linux VM drill copies into the guest:
#
#   scripts/vm-drill/prepare.sh <bundle folder> [arm64|x64]
#
#   <bundle>/bin/skishes-dev1          dev build 1 for Linux, the build that the drill installs
#   <bundle>/release/download/dev/     dev build 2, signed with a throwaway key, in GitHub's layout
#   <bundle>/guest.sh                  the steps that run inside the guest
#
# Both builds trust only the throwaway key, so they never accept a real release. The key stays
# in <bundle>/key, outside the folder that the guest serves. Nothing here touches the network.
set -euo pipefail

BUNDLE="${1:?usage: prepare.sh <bundle folder> [arm64|x64]}"
ARCH="${2:-$(uname -m | sed -e 's/aarch64/arm64/' -e 's/x86_64/x64/')}"
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
COMMIT="$(git -C "$REPO" rev-parse HEAD)"
NATIVE="$(bun -e 'console.log(`${process.platform}-${process.arch}`)')"

rm -rf "$BUNDLE"
mkdir -p "$BUNDLE/bin" "$BUNDLE/key" "$BUNDLE/release/download/dev"
chmod 700 "$BUNDLE/key"
KEY_DIR="$BUNDLE/key" bun -e '
  const { generateKeyPairSync } = require("node:crypto");
  const { writeFileSync } = require("node:fs");
  const pair = generateKeyPairSync("ed25519");
  writeFileSync(`${process.env.KEY_DIR}/private.pem`, pair.privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  writeFileSync(`${process.env.KEY_DIR}/public.pem`, pair.publicKey.export({ type: "spki", format: "pem" }));'
PUBLIC="$(cat "$BUNDLE/key/public.pem")"

build() {
  local number="$1" target="$2" out="$3"
  (cd "$REPO" && SKISHES_CHANNEL=dev SKISHES_BUILD_NUMBER="$number" SKISHES_COMMIT="$COMMIT" \
    SKISHES_RELEASE_PUBLIC_KEY="$PUBLIC" bun scripts/build.ts --target "bun-$target" --outfile "$out" >/dev/null)
}

echo "Building dev 1 and dev 2 for linux-${ARCH}..."
build 1 "linux-$ARCH" "$BUNDLE/bin/skishes-dev1"
RELEASE="$BUNDLE/release/download/dev"
build 2 "linux-$ARCH" "$RELEASE/skishes-linux-$ARCH"
# release-manifest.ts reads the version from the build for this machine, so it needs one too.
[ "$NATIVE" = "linux-$ARCH" ] || build 2 "$NATIVE" "$RELEASE/skishes-$NATIVE"
(cd "$REPO" && SKISHES_RELEASE_SIGNING_KEY="$(cat "$BUNDLE/key/private.pem")" SKISHES_RELEASE_PUBLIC_KEY="$PUBLIC" \
  bun scripts/release-manifest.ts "$RELEASE" >/dev/null)
[ "$NATIVE" = "linux-$ARCH" ] || rm -f "$RELEASE/skishes-$NATIVE"
cp "$REPO/scripts/vm-drill/guest.sh" "$BUNDLE/guest.sh"
chmod +x "$BUNDLE/guest.sh" "$BUNDLE/bin/skishes-dev1"
echo "Bundle ready in $BUNDLE (commit ${COMMIT:0:7}, linux-$ARCH)."

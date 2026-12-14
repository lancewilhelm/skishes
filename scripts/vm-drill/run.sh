#!/usr/bin/env bash
# Runs the Linux VM drill against a clean guest over SSH, and copies the evidence back:
#
#   scripts/vm-drill/run.sh <ssh target> <evidence folder> [ssh options...]
#   scripts/vm-drill/run.sh drill@127.0.0.1 /tmp/drill-evidence -p 2222 -i ~/.ssh/drill
#
# The guest needs a user with passwordless sudo and no Skishes or Bun. Use a fresh guest (or a
# snapshot) for each run. The drill reboots the guest once.
set -euo pipefail

TARGET="${1:?usage: run.sh <ssh target> <evidence folder> [ssh options...]}"
OUT="${2:?usage: run.sh <ssh target> <evidence folder> [ssh options...]}"
shift 2
SSH_OPTS=(-o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o ConnectTimeout=5 "$@")
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
BUNDLE="$(mktemp -d "${TMPDIR:-/tmp}/skishes-drill-bundle.XXXXXX")"
trap 'rm -rf "$BUNDLE"' EXIT

ssh_guest() { ssh "${SSH_OPTS[@]}" "$TARGET" "$@"; }

ARCH="$(ssh_guest uname -m | sed -e 's/aarch64/arm64/' -e 's/x86_64/x64/')"
"$REPO/scripts/vm-drill/prepare.sh" "$BUNDLE" "$ARCH"
# scp spells the port option -P. This loop also works in the Bash 3 that macOS ships.
SCP_OPTS=()
for arg in "${SSH_OPTS[@]}"; do [ "$arg" = -p ] && arg=-P; SCP_OPTS+=("$arg"); done
ssh_guest 'rm -rf ~/drill && mkdir -p ~/drill'
scp -q -r "${SCP_OPTS[@]}" "$BUNDLE/bin" "$BUNDLE/release" "$BUNDLE/guest.sh" "$TARGET:drill/"

status=0
ssh_guest '~/drill/guest.sh before-reboot' || status=$?
if [ "$status" = 0 ]; then
  ssh_guest 'sudo systemctl reboot' || true
  sleep 10
  for _ in $(seq 1 60); do ssh_guest true 2>/dev/null && break; sleep 5; done
  ssh_guest '~/drill/guest.sh after-reboot' || status=$?
fi
mkdir -p "$OUT"
scp -q -r "${SCP_OPTS[@]}" "$TARGET:drill/evidence/." "$OUT/" || true
echo "Evidence in $OUT. Exit $status."
exit "$status"

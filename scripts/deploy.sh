#!/bin/sh
# Build and install the Staf Linux binary over SSH.
set -eu

if [ "$#" -ne 1 ]; then
  printf 'Usage: %s [user@]host\n' "$0" >&2
  exit 2
fi
case "$1" in
  -*|'') printf 'Specify an SSH host as [user@]host.\n' >&2; exit 2 ;;
esac
host=$1
repo=$(cd "$(dirname "$0")/.." && pwd)
cd "$repo"

case $(ssh -- "$host" uname -sm) in
  'Linux x86_64') target=bun-linux-x64 ;;
  'Linux aarch64') target=bun-linux-arm64 ;;
  *) printf 'The host must run x86_64 or ARM64 Linux.\n' >&2; exit 1 ;;
esac

binary=$(mktemp)
trap 'rm -f "$binary"' EXIT
printf 'Building Staf for %s\n' "$target"
(cd apps/server && NODE_ENV=production bun build src/main.ts --compile --minify \
  --define process.env.NODE_ENV='"production"' --target="$target" --outfile "$binary")

# Stage on the same filesystem as the destination. An interrupted upload leaves
# the old executable in place, and a running service can finish using it.
ssh -- "$host" '
  set -eu
  mkdir -p "$HOME/.local/bin"
  staged=$(mktemp "$HOME/.local/bin/.staf.XXXXXXXX")
  trap '\''rm -f "$staged"'\'' EXIT
  cat > "$staged"
  chmod 0755 "$staged"
  "$staged" --version
  mv -f "$staged" "$HOME/.local/bin/staf"
' < "$binary"
printf 'Installed ~/.local/bin/staf on %s. Run staf service install there to start it.\n' "$host"

#!/usr/bin/env bash
# The one writer of the built-in yggdrasil skin and the contract copy (ygg-skin addendum 7, ruling 4):
#   scripts/skin-pin.sh <ygg-skin commit> <skin-yggdrasil commit>
# Fetches the two commits from github.com/dweeb-xyz (SKIN_PIN_BASE replaces that prefix: a directory
# or file:// URL of repos in a rig), copies contract/ and pack/ + PACK.sha256, writes
# skins/skins.lock.json and every generated file. See scripts/skin-pin.mjs for the list.
# Nothing else is copied into this (public) repo: Mochi, Vanta and the rest install by registry line.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
tree="$(cd "$here/.." && pwd)"
if [ $# -ne 2 ]; then echo "usage: scripts/skin-pin.sh <ygg-skin commit> <skin-yggdrasil commit>" >&2; exit 2; fi
for c in "$1" "$2"; do
  case "$c" in *[!0-9a-f]* | "") echo "skin-pin: $c is not a commit (a hex sha, not a branch)" >&2; exit 2 ;; esac
  [ ${#c} -ge 7 ] || { echo "skin-pin: $c is too short" >&2; exit 2; }
done
base="${SKIN_PIN_BASE:-https://github.com/dweeb-xyz}"
scratch="$(mktemp -d "${XDG_CACHE_HOME:-$HOME/.cache}/skin-pin.XXXXXX")"
trap 'rm -rf "$scratch"' EXIT
fetch() { # <repo name> <commit> → <scratch>/<name>
  local name="$1" commit="$2"
  git clone -q --no-checkout "$base/$name.git" "$scratch/$name" 2>/dev/null || git clone -q --no-checkout "$base/$name" "$scratch/$name"
  git -C "$scratch/$name" checkout -q --detach "$commit"
  local got; got="$(git -C "$scratch/$name" rev-parse HEAD)"
  case "$got" in "$commit"*) ;; *) echo "skin-pin: $name resolved $commit to $got" >&2; exit 1 ;; esac
}
fetch ygg-skin "$1"
fetch skin-yggdrasil "$2"
owner="${SKIN_PIN_OWNER:-dweeb-xyz}"
node "$here/skin-pin.mjs" pin --root "$tree" --ygg-skin-repo "$owner/ygg-skin" --skin-repo "$owner/skin-yggdrasil" --ygg-skin "$scratch/ygg-skin" --skin "$scratch/skin-yggdrasil"
node "$here/skin-pin.mjs" check --root "$tree"

#!/usr/bin/env bash
# setup.sh — fetch Humanoit at the pinned commit, install it, download its private character data
# and the four library packages, outside this repo. Then: ./serve.sh, then render/*.mjs.
#   HUMANOIT_ACCEPT_TERMS=1 is required: the character data is MetaHuman data under the
#   Unreal Engine EULA (https://www.unrealengine.com/eula/unrealengine). Read it first.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
SRC=${HUMANOIT_DIR:-$HOME/.local/share/humanoit/src}
HOME_DIR=${HUMANOIT_HOME:-$HOME/.local/share/humanoit-private}
PIN=$(awk '/^commit:/{print $2}' "$here/UPSTREAM")
[ "${HUMANOIT_ACCEPT_TERMS:-}" = 1 ] || { echo "Set HUMANOIT_ACCEPT_TERMS=1 after reading the Unreal Engine EULA." >&2; exit 2; }
if [ ! -d "$SRC/.git" ]; then git clone https://github.com/azakhary/humanoit.git "$SRC"; fi
git -C "$SRC" fetch -q origin && git -C "$SRC" checkout -q "$PIN"
(cd "$SRC" && npm ci --no-audit --no-fund)
mkdir -p "$HOME_DIR"
(cd "$SRC" && node scripts/local-setup.mjs --home "$HOME_DIR" --accept-terms)
mkdir -p "$HOME_DIR/PrivateAssets/Library"
node "$here/render/libfetch.mjs" "$SRC" "$HOME_DIR/PrivateAssets/Library"
echo "ready: HUMANOIT_DIR=$SRC HUMANOIT_HOME=$HOME_DIR"

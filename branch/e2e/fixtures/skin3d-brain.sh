#!/usr/bin/env bash
# The real brain for e2e/skin3d.spec.ts, in the foreground (Playwright's webServer owns the process):
# its own data dir under $BASE (never /tmp, never the live data), no peers, an upstream that is never
# called. BIN = a release build of this tree's root/ (the skin setting is new: an older brain 404s).
set -euo pipefail
BASE=${BASE:-$HOME/.cache/skin3d-e2e/brain}
PORT=${PORT:-4271}
BIN=${BIN:?set BIN to the yggdrasil release build of this tree}
rm -rf "$BASE"
mkdir -p "$BASE/data" "$BASE/work" "$BASE/bin"
cp -f "$BIN" "$BASE/bin/yggdrasil"
echo '{"agent":{}}' >"$BASE/agents.json"
exec env -i HOME="$HOME" PATH="$PATH" LANG=C.UTF-8 TMPDIR="$BASE" \
  YGG_UPSTREAM_BASE_URL="http://127.0.0.1:9" YGG_UPSTREAM_STYLE=anthropic YGG_UPSTREAM_API_KEY=none YGG_UPSTREAM_MODEL=none \
  YGG_LISTEN="127.0.0.1:$PORT" YGG_DATA_DIR="$BASE/data" YGG_PROJECT_DIR="$BASE/work" YGG_PROFILES="$BASE/agents.json" \
  YGG_ROOT_NAME=home CLAUDE_CONFIG_DIR="$BASE/claude" YGG_FILE_MAX_MB=64 \
  "$BASE/bin/yggdrasil"

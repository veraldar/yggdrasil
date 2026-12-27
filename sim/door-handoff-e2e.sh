#!/usr/bin/env bash
# door-handoff-e2e.sh — Playwright e2e for desktop door QR → phone one-scan session hand-off.
set -euo pipefail
[ -n "${YGG_HEAVY:-}" ] || exec "$(dirname "$(readlink -f "$0")")/../scripts/heavy.sh" -n "${0##*/}" bash "$0" "$@" # alone, in a memory limit
ROOT=$(cd "$(dirname "$0")/.." && pwd)
if [ -z "${DOOR_HANDOFF_NS:-}" ]; then
  exec env -u YGG_UPSTREAM_API_KEY -u YGG_UPSTREAM_BASE_URL \
    unshare --user --map-root-user --net --mount --pid --fork --mount-proc \
    env DOOR_HANDOFF_NS=1 "$0" "$@"
fi

BIN=${BIFROST_NET_BIN:-$ROOT/trunk/target/release/trunk}
YGG_BIN=${YGG_BIN:-$ROOT/root/target/release/yggdrasil}
B=${APP_DIR:-$ROOT/branch}
[ -x "$BIN" ] || { echo "build trunk first: (cd trunk && cargo build --release)"; exit 2; }
[ -x "$YGG_BIN" ] || { echo "build brain first: (cd root && cargo build --release)"; exit 2; }
[ -f "$B/.next/BUILD_ID" ] || { echo "build app first: (cd branch && npm run build)"; exit 2; }

ip link set lo up
TRUNK_PORT=18880
MOCK_PORT=18882
TRUNK_URL="http://127.0.0.1:$TRUNK_PORT"

BASE_TMP=${TMPDIR:-$HOME/.cache/door-handoff-e2e}
mkdir -p "$BASE_TMP"
STATE=$(mktemp -d "$BASE_TMP/run.XXXXXX")
mkdir -p "$STATE/trunk/cred" && chmod 700 "$STATE"

pids=()
cleanup() {
  for p in "${pids[@]}"; do kill "$p" 2>/dev/null || true; done
  for pf in "$STATE"/*.pid; do [ -f "$pf" ] && kill "$(cat "$pf")" 2>/dev/null || true; done
  wait 2>/dev/null || true
}
trap cleanup EXIT

python3 "$ROOT/root/mock/mock_upstream.py" "$MOCK_PORT" >"$STATE/mock.log" 2>&1 &
pids+=($!)

"$BIN" trunk-kek "$STATE/trunk/cred/trunk-kek" >/dev/null
cat >"$STATE/trunk/trunk.toml" <<TOML
public_url = "$TRUNK_URL"
listen_http = "127.0.0.1:$TRUNK_PORT"
trusted_proxies = ["127.0.0.1/32"]
db = "$STATE/trunk/trunk.db"
state_dir = "$STATE/trunk"
cred_dir = "$STATE/trunk/cred"
ctl_socket = "$STATE/trunk/ctl.sock"
rp_id = "127.0.0.1"
origins = ["$TRUNK_URL"]
TOML
chmod 600 "$STATE/trunk/trunk.toml"
"$BIN" trunk -c "$STATE/trunk/trunk.toml" >"$STATE/trunk.log" 2>&1 &
pids+=($!)

for _ in $(seq 60); do
  curl -sf "$TRUNK_URL/t/state" >/dev/null && break
  sleep 0.25
done
curl -sf "$TRUNK_URL/t/state" >/dev/null || { echo "trunk did not start"; tail -20 "$STATE/trunk.log"; exit 1; }

cd "$B"
PW_BASE_URL="$TRUNK_URL" PW_DOOR_HANDOFF_STATE="$STATE" PW_TRUNK_BIN="$BIN" \
  PW_YGG_BIN="$YGG_BIN" PW_MOCK_PORT="$MOCK_PORT" PW_APP_DIR="$B" \
  npx playwright test e2e/door-handoff.spec.ts --workers=1 --reporter=list

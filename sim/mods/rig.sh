#!/usr/bin/env bash
# rig.sh up|down — the apps twin: real brains on the mock model, the worktree's `next start`, loopback only, its own units
# (prefix modsapp<slot>-). Home brain (with the app routes) · `lab`, a joined root that has them too · `old`, a joined root
# on a brain from before apps (its apps routes answer 409 needs_update) · the app · optionally a second app from before
# apps over the same brain, to compare pages with no app on.
#   SLOT=<n>      default 9; every port is base + 100·n (brain 4305, mock 4301, lab 4311, old 4312, their trunk doors
#                 4313 and 4314, app 8300, base app 8390)
#   BIN=<brain>   a brain with the app routes; default <worktree>/root/target/debug/yggdrasil
#   OLD_BIN=<brain>  default: the running release's brain
#   BASE_APP=<dir>   a built standalone app from before apps (its server.mjs), served on 8390 + 100·n
#   HOME_NAME / LAB_NAME / OLD_NAME   root names (default home0 / lab / old)
# YGG_DOOR_TOKEN_FILE is ALWAYS set (a scratch brain without it reads the live door token).
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
WT=$(cd "$HERE/../.." && pwd)
SLOT=${SLOT:-9}
case "$SLOT" in '' | *[!0-9]*) echo "SLOT must be a number" >&2; exit 2 ;; esac
SLOT=$((10#$SLOT))
PFX=modsapp$SLOT-
T=${RIG:-$HOME/.cache/apps-app/rig-s$SLOT}
BIN=${BIN:-$WT/root/target/debug/yggdrasil}
OLD_BIN=${OLD_BIN:-$HOME/.local/share/yggdrasil/hub/current/bin/yggdrasil}
P() { echo $(($1 + 100 * SLOT)); }
P_MOCK=$(P 4301); P_BRAIN=$(P 4305); P_LAB=$(P 4311); P_OLD=$(P 4312); P_APP=$(P 8300); P_BASE=$(P 8390); P_LDOOR=$(P 4313); P_ODOOR=$(P 4314)
HOME_NAME=${HOME_NAME:-home0}; LAB_NAME=${LAB_NAME:-lab}; OLD_NAME=${OLD_NAME:-old}
UNITS="${PFX}base ${PFX}app ${PFX}brain ${PFX}ldoor ${PFX}odoor ${PFX}lab ${PFX}old ${PFX}mock"
down() {
  for u in $UNITS; do systemctl --user stop "$u" 2>/dev/null || true; systemctl --user reset-failed "$u" 2>/dev/null || true; done
}
if [ "${1:-up}" = down ]; then down; echo down; exit 0; fi
[ -x "$BIN" ] || { echo "no brain at BIN=$BIN" >&2; exit 2; }
down
for p in $P_MOCK $P_BRAIN $P_LAB $P_OLD $P_LDOOR $P_ODOOR $P_APP $P_BASE; do
  if ss -ltn | grep -q "127.0.0.1:$p "; then echo "port $p taken" >&2; exit 1; fi
done
unset YGGDRASIL_SESSION_ID
rm -rf "$T"; mkdir -p "$T/bin" "$T/artifacts" "$T/data" "$T/work" "$T/lab/data" "$T/lab/work" "$T/old/data" "$T/old/work"
cp "$BIN" "$T/bin/yggdrasil"
cp "$OLD_BIN" "$T/bin/yggdrasil-old"
NODE=$(command -v node)
. "$HERE/../rig-limits.sh"
run() { local u=$1 log=$2; shift 2; systemd-run --user "${RIG_LIMITS[@]}" --unit "$u" --collect -q -p StandardOutput=append:"$log" -p StandardError=append:"$log" "$@"; }
for d in "$T" "$T/lab" "$T/old"; do
  echo "rig-door-$(od -An -N12 -tx1 /dev/urandom | tr -d ' \n')" > "$d/door-token"; chmod 600 "$d/door-token"
  echo '{"agent":{},"lead":{}}' > "$d/agents.json"
done
run ${PFX}mock "$T/mock.log" python3 "$WT/root/mock/mock_upstream.py" "$P_MOCK"
brain() { # unit dir port name binary [extra -E …]
  local u=$1 d=$2 port=$3 name=$4 bin=$5; shift 5
  run "$u" "$d/brain.log" --working-directory="$d/work" \
    -E PATH="$WT/sim/skins/fake-harness:$PATH" -E HOME="$d/work" \
    -E YGG_UPSTREAM_BASE_URL=http://127.0.0.1:$P_MOCK -E YGG_UPSTREAM_STYLE=anthropic -E YGG_UPSTREAM_API_KEY=mock -E YGG_UPSTREAM_MODEL=mock \
    -E E2E_BRAIN_API=http://127.0.0.1:$port -E YGG_LISTEN=127.0.0.1:$port -E YGG_DATA_DIR="$d/data" -E YGG_PROFILES="$d/agents.json" \
    -E YGG_PROJECT_DIR="$d/work" -E YGG_ROOT_NAME="$name" -E YGG_DOOR_TOKEN_FILE="$d/door-token" -E YGG_WAKE_DEBOUNCE_MS=400 \
    -E YGG_SKIN_ALLOW_DIR=1 -E YGG_ARTIFACTS_DIR="$d/artifacts" -E YGG_PEER_TOKEN=rig-peer-token "$@" \
    "$bin"
}
wait_for() { for _ in $(seq 1 120); do curl -sf -m 2 "$1" >/dev/null && return 0; sleep 0.5; done; echo "no answer from $1" >&2; return 1; }
brain ${PFX}brain "$T" "$P_BRAIN" "$HOME_NAME" "$T/bin/yggdrasil" -E YGG_PEERS="$LAB_NAME=http://127.0.0.1:$P_LDOOR,$OLD_NAME=http://127.0.0.1:$P_ODOOR"
run ${PFX}ldoor "$T/lab/door.log" "$NODE" "$HERE/door.mjs" "$P_LDOOR" "$P_LAB"
run ${PFX}odoor "$T/old/door.log" "$NODE" "$HERE/door.mjs" "$P_ODOOR" "$P_OLD"
# joined roots as the installer joins them: each runs its own MAIN and knows its home
brain ${PFX}lab "$T/lab" "$P_LAB" "$LAB_NAME" "$T/bin/yggdrasil" -E YGG_ROOT_MAIN=1 -E YGG_HOME_ROOT="$HOME_NAME" -E YGG_PEERS="$HOME_NAME=http://127.0.0.1:$P_BRAIN"
brain ${PFX}old "$T/old" "$P_OLD" "$OLD_NAME" "$T/bin/yggdrasil-old" -E YGG_ROOT_MAIN=1 -E YGG_PEERS="$HOME_NAME=http://127.0.0.1:$P_BRAIN"
wait_for "http://127.0.0.1:$P_BRAIN/session"; wait_for "http://127.0.0.1:$P_LAB/session"; wait_for "http://127.0.0.1:$P_OLD/session"
APP_ENV=(-E NODE_ENV=production -E HOST=127.0.0.1 -E BIFROST_AUTH=tailnet -E OPENCODE_URL=http://127.0.0.1:$P_BRAIN
  -E YGG_DOOR_TOKEN_FILE="$T/door-token" -E ARTIFACTS_DIR="$T/artifacts" -E BIFROST_MAIN_TITLE='[MAIN]')
run ${PFX}app "$T/app.log" --working-directory="$WT/branch" "${APP_ENV[@]}" -E PORT="$P_APP" \
  "$NODE" node_modules/next/dist/bin/next start -p "$P_APP" -H 127.0.0.1
wait_for "http://127.0.0.1:$P_APP/"
if [ -n "${BASE_APP:-}" ]; then
  run ${PFX}base "$T/base.log" --working-directory="$BASE_APP" "${APP_ENV[@]}" -E PORT="$P_BASE" "$NODE" server.mjs
  wait_for "http://127.0.0.1:$P_BASE/"
fi
MAIN=$(curl -sf -m 30 -X POST "http://127.0.0.1:$P_APP/api/onboard" -H 'content-type: application/json' -d '{"step":"main"}')
python3 -c 'import json,sys; print(json.loads(sys.argv[1])["id"])' "$MAIN" > "$T/main-id"
printf '{"slot":%s,"app":"http://127.0.0.1:%s","base":"%s","brain":"http://127.0.0.1:%s","lab":"http://127.0.0.1:%s","old":"http://127.0.0.1:%s","names":{"home":"%s","lab":"%s","old":"%s"}}\n' \
  "$SLOT" "$P_APP" "${BASE_APP:+http://127.0.0.1:$P_BASE}" "$P_BRAIN" "$P_LAB" "$P_OLD" "$HOME_NAME" "$LAB_NAME" "$OLD_NAME" > "$T/rig.json"
echo "rig up: $T/rig.json"

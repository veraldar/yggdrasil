#!/usr/bin/env bash
# rig.sh up|down — the skins phase-0 twin. Same parts as sim/acceptance/twin-up.sh (the candidate app build
# over a scratch brain, BIFROST_AUTH=tailnet, loopback only), wired the sim/tree-e2e.py way:
#   brain :4290 — the live release's binary, own data dir, the mock model (root/mock/mock_upstream.py :4291),
#                 fake `claude`/`agy` CLIs first on PATH (sim/skin-phase0/fake-harness = sim/fake-harness + a
#                 "reply verbatim:" line) so sub-sessions run (the owner's policy bars the root's model for
#                 every role but MAIN, and no real Claude Code runs in a sim)
#   door  :4292 — the fake framed speech door sim/voice-marks/door.mjs (never the live Mac :8001)
#   app   :8290 — the worktree's `next start`
#   LiveKit settings are dummies (nothing on :4293): the listen chip only asks that voice is configured;
#   the reply is spoken through the speech door, no room is needed for that.
# The default twin ports (4250/8250) are held by another session's twin, hence these ports.
set -euo pipefail
WT=$HOME/Work/skin-phase0
T=$HOME/.cache/root-sim/skin0b
BIN=${BIN:-$HOME/.local/share/yggdrasil/hub/current/bin/yggdrasil}
UNITS="skin0-app skin0-door skin0-brain skin0-mock"
if [ "${1:-up}" = down ]; then
  for u in $UNITS; do systemctl --user stop $u 2>/dev/null || true; systemctl --user reset-failed $u 2>/dev/null || true; done
  echo down; exit 0
fi
for p in 4290 4291 4292 8290; do ss -ltn | grep -q "127.0.0.1:$p " && { echo "port $p taken"; exit 1; }; done
rm -rf "$T"; mkdir -p "$T/data" "$T/work" "$T/artifacts" "$T/bin"
cp -f "$BIN" "$T/bin/yggdrasil"
echo "rig-door-token-$(date +%s)" > "$T/door-token"; chmod 600 "$T/door-token"
NODE=$(command -v node)
. "$(cd "$(dirname "$0")/.." && pwd)/rig-limits.sh"
run() { local u=$1 log=$2; shift 2; systemd-run --user "${RIG_LIMITS[@]}" --unit "$u" --collect -q -p StandardOutput=append:$log -p StandardError=append:$log "$@"; }
run skin0-mock "$T/mock.log" python3 "$WT/root/mock/mock_upstream.py" 4291
run skin0-door "$T/door.log" "$NODE" "$WT/sim/voice-marks/door.mjs" 4292 framed
echo '{"agent":{}}' > "$T/agents.json"
run skin0-brain "$T/brain.log" --working-directory="$T/work" \
  -E PATH="$WT/sim/skin-phase0/fake-harness:$PATH" -E HOME="$T/work" \
  -E YGG_UPSTREAM_BASE_URL=http://127.0.0.1:4291 -E YGG_UPSTREAM_STYLE=anthropic -E YGG_UPSTREAM_API_KEY=mock -E YGG_UPSTREAM_MODEL=mock \
  -E E2E_BRAIN_API=http://127.0.0.1:4290 -E YGG_LISTEN=127.0.0.1:4290 -E YGG_DATA_DIR="$T/data" -E YGG_PROFILES="$T/agents.json" \
  -E YGG_PROJECT_DIR="$T/work" -E YGG_ROOT_NAME=skin0 -E YGG_DOOR_TOKEN_FILE="$T/door-token" -E YGG_WAKE_DEBOUNCE_MS=400 \
  "$T/bin/yggdrasil"
for _ in $(seq 1 60); do curl -sf -m 1 http://127.0.0.1:4290/session >/dev/null && break; sleep 0.5; done
run skin0-app "$T/app.log" --working-directory="$WT/branch" \
  -E NODE_ENV=production -E PORT=8290 -E HOST=127.0.0.1 -E BIFROST_AUTH=tailnet \
  -E OPENCODE_URL=http://127.0.0.1:4290 -E YGG_DOOR_TOKEN_FILE="$T/door-token" -E ARTIFACTS_DIR="$T/artifacts" -E BIFROST_MAIN_TITLE='[MAIN]' \
  -E SPEACHES_URL=http://127.0.0.1:4292 \
  -E LIVEKIT_URL=ws://127.0.0.1:4293 -E LIVEKIT_API_KEY=rigkey -E LIVEKIT_API_SECRET=rig-secret-that-is-long-enough-0123456789 \
  "$NODE" node_modules/next/dist/bin/next start -p 8290 -H 127.0.0.1
for _ in $(seq 1 60); do curl -sf -m 2 http://127.0.0.1:8290/ >/dev/null && break; sleep 0.5; done
MAIN=$(curl -sf -m 20 -X POST http://127.0.0.1:8290/api/onboard -H 'content-type: application/json' -d '{"step":"main"}')
SID=$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["id"])' "$MAIN")
echo "$SID" > "$T/main-id"
echo "rig up: app :8290 brain :4290 mock :4291 door :4292 · MAIN $SID · artifacts $T/artifacts"

#!/usr/bin/env bash
# room.sh APP_URL DOOR_URL — a reply said over the voice ROOM (the pinned road through the trunk) comes in the voice of the
# root that speaks: the real lib/voice-tts.ts and livekit-client in Chromium, the real agent (branch/voice/agent.py) on a
# PRIVATE LiveKit, the rig's app and fake door (sim/skins/rig.sh, its root `lab` set to bf_emma beforehand).
#   new agent: lab's voice, named in the answer · old agent (OLD_AGENT=<dir with agent.py>): it drops the root, home's
#   voice, and the phone does not ask again over https (that road can be read at the VPS)
#   red arm: OLD_BRANCH=<branch/ of the previous release> (its phone never says the root)
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); ROOT=$(cd "$HERE/../.." && pwd); APP=$1 DOOR=$2
SPEACHES_URL=$DOOR node -e "require('$HERE/guard.cjs')" || exit 3
LK_BIN=${LIVEKIT_BIN:-$HOME/.cache/trunk-rtc/livekit-server} PY=${AGENT_PY:-$HOME/.cache/trunk-rtc/agent-venv/bin/python}
KEY=vmkey SECRET=vm-rig-secret-0123456789abcdef0123456789 LK=ws://127.0.0.1:17980 OUT=$HOME/.cache/voice-per-root-room; mkdir -p "$OUT"
pids=(); trap 'kill "${pids[@]}" 2>/dev/null; wait 2>/dev/null' EXIT
for p in 17980 17981 27780 27781; do ss -ltn "sport = :$p" | grep -q LISTEN && { echo ":$p is taken"; echo "== ROOM: RED"; exit 1; }; done
"$LK_BIN" --config "$ROOT/sim/voice-marks/livekit.yaml" >"$OUT/livekit.log" 2>&1 & pids+=($!)
node "$ROOT/sim/voice-marks/server.mjs" 27780 >"$OUT/page.log" 2>&1 & pids+=($!)
[ -n "${OLD_BRANCH:-}" ] && { BRANCH_DIR=$OLD_BRANCH node "$ROOT/sim/voice-marks/server.mjs" 27781 >"$OUT/page-old.log" 2>&1 & pids+=($!); }
sleep 1
agent() { # <dir> <name> <http port>
  (cd "$1" && exec env -i PATH="$PATH" HOME="$HOME" PYTHONDONTWRITEBYTECODE=1 HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 AGENT_NAME="$2" \
    LIVEKIT_URL="$LK" LIVEKIT_API_KEY="$KEY" LIVEKIT_API_SECRET="$SECRET" OPENCODE_URL=http://127.0.0.1:9 SPEACHES_URL=http://127.0.0.1:9/v1 \
    AGENT_HTTP_PORT=$3 AGENT_TTS=off APP_URL="$APP" AGENT_LOAD_THRESHOLD=inf AGENT_LOAD=off "$PY" agent.py start) >"$OUT/$2.log" 2>&1 & pids+=($!)
}
agent "$ROOT/branch/voice" vpr-new 18031
[ -n "${OLD_AGENT:-}" ] && agent "$OLD_AGENT" vpr-old 18032
for a in vpr-new ${OLD_AGENT:+vpr-old}; do for _ in $(seq 120); do grep -qi "registered worker" "$OUT/$a.log" && break; sleep 0.5; done; done
rc=0
one() { node "$HERE/room.mjs" "$1" "$DOOR" "$LK" "$KEY" "$SECRET" "$2" "$3" || rc=1; }
one 27780 vpr-new bf_emma
[ -n "${OLD_AGENT:-}" ] && one 27780 vpr-old ''
[ -n "${OLD_BRANCH:-}" ] && one 27781 vpr-new ''
[ $rc = 0 ] && echo "== ROOM: GREEN" || echo "== ROOM: RED"; exit $rc

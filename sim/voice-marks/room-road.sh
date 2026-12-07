#!/usr/bin/env bash
# room-road.sh [APP_URL] — the piece marks over the voice ROOM (voice cursor, 12-07): a PRIVATE LiveKit
# (livekit.yaml: :17980/:17981, udp 18000-18020, test key), the REAL voice agent (branch/voice/agent.py) as a
# worker on it, the REAL lib/voice-tts.ts + livekit-client in headless Chromium (server.mjs /room). The agent
# fetches APP_URL/api/tts/stream (a twin app whose speech door is door.mjs) and relays the bytes; the same
# body over https must give the same bytes (room-road.mjs). Then the same with the agent of tree-next (an
# OLD agent: no frames forwarded → the phone reads raw PCM, equal to the unframed https answer).
# Nothing live: never :7880, never :4101, never :8001.   Verdict: the last line, "== ROOM ROAD: GREEN|RED".
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
APP=${1:-http://127.0.0.1:8250}
RIG=${RIG_PORT:-27740}
LK_BIN=${LIVEKIT_BIN:-$HOME/.cache/trunk-rtc/livekit-server}
PY=${AGENT_PY:-$HOME/.cache/trunk-rtc/agent-venv/bin/python}
OLD_AGENT_SRC=${OLD_AGENT_SRC:-$HOME/Work/tree-next/branch/voice/agent.py}
KEY=vmkey SECRET=vm-rig-secret-0123456789abcdef0123456789 LK=ws://127.0.0.1:17980
OUT=$HOME/.cache/voice-marks-room
mkdir -p "$OUT"
pids=()
cleanup() { for p in "${pids[@]}"; do kill "$p" 2>/dev/null; done; wait 2>/dev/null; }
trap cleanup EXIT
for p in 17980 17981; do ss -ltn "sport = :$p" | grep -q LISTEN && { echo ":$p is taken"; echo "== ROOM ROAD: RED"; exit 1; }; done
curl -sf -m 2 "http://127.0.0.1:$RIG/" >/dev/null || { echo "start server.mjs on :$RIG first"; echo "== ROOM ROAD: RED"; exit 1; }
curl -sf -m 2 "$APP/" >/dev/null || { echo "no app at $APP (twin-up.sh with TWIN_SPEACHES_URL=<door.mjs>)"; echo "== ROOM ROAD: RED"; exit 1; }

"$LK_BIN" --config "$HERE/livekit.yaml" >"$OUT/livekit.log" 2>&1 &
pids+=($!)
for _ in $(seq 40); do curl -sf -m 1 http://127.0.0.1:17980/ >/dev/null && break; sleep 0.25; done

agent() { # <dir holding agent.py> <log>
  (cd "$1" && exec env -i PATH="$PATH" HOME="$HOME" PYTHONDONTWRITEBYTECODE=1 HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 \
    LIVEKIT_URL="$LK" LIVEKIT_API_KEY="$KEY" LIVEKIT_API_SECRET="$SECRET" OPENCODE_URL=http://127.0.0.1:9 \
    SPEACHES_URL=http://127.0.0.1:9/v1 AGENT_HTTP_PORT=18021 AGENT_TTS=off APP_URL="$APP" \
    AGENT_LOAD_THRESHOLD=inf AGENT_LOAD=off "$PY" agent.py start) >"$2" 2>&1 &
  apid=$!
  for _ in $(seq 120); do grep -qi "registered worker" "$2" && return 0; sleep 0.5; done
  echo "the agent did not register — $2"; tail -n 20 "$2"; return 1
}

rc=0
echo "== new agent ($ROOT/branch/voice) $(date +%T)"
if agent "$ROOT/branch/voice" "$OUT/agent-new.log"; then
  node "$HERE/room-road.mjs" "$RIG" "$APP" "$LK" "$KEY" "$SECRET" framed || rc=1
else rc=1; fi
kill "$apid" 2>/dev/null; wait "$apid" 2>/dev/null

echo "== old agent (tree-next: $OLD_AGENT_SRC) $(date +%T)"
OLD=$OUT/old-agent
mkdir -p "$OLD" && cp "$OLD_AGENT_SRC" "$OLD/agent.py"
if agent "$OLD" "$OUT/agent-old.log"; then
  node "$HERE/room-road.mjs" "$RIG" "$APP" "$LK" "$KEY" "$SECRET" raw || rc=1
else rc=1; fi
kill "$apid" 2>/dev/null; wait "$apid" 2>/dev/null

[ $rc = 0 ] && echo "== ROOM ROAD: GREEN $(date +%T)" || echo "== ROOM ROAD: RED $(date +%T)"
exit $rc

#!/usr/bin/env bash
# duplex-e2e.sh [APP_DIR] [VOICE_DIR] — hands-free duplex acceptance (12-17, spec voice-duplex-spec.md rev 2):
# nothing shuts the owner's mic; a reply is synthesized while his turn is open and plays after "over".
#   branch/e2e/duplex.spec.ts   the page in hands-free on a PRIVATE LiveKit (docker, visibility-livekit.yaml:
#                               17880/17881, never :7880), a stand-in voice agent, the room's view of his mic
#   branch/e2e/hf-mute.spec.ts  the mic off and on (the mute key on "new"): DX_SPEC='hf-mute\.spec\.ts$', agent half voice/test_mute.py
#   branch/voice/test_duplex.py the agent's own code against a fake room (turn_state, next turn, lost commit, D1)
# A/B: APP_DIR=the live release's app (~/.local/share/yggdrasil/hub/current/app) and VOICE_DIR=its voice dir
# must go RED; this branch GREEN. The verdict is the last line: "== DUPLEX: GREEN|RED".
#   DX_SKIP_AGENT=1 skips the agent tests · SV_VOICE_PY = python with livekit-agents (default the hub's voice venv)
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
APP=$(cd "${1:-$ROOT/branch}" && pwd)
VOICE=$(cd "${2:-$ROOT/branch/voice}" && pwd)
PY=${SV_VOICE_PY:-$HOME/.local/share/yggdrasil/hub/state/voice-venv/bin/python}
for d in "$HOME/.local/bin" "$HOME/.local/share/mise/installs/node/latest/bin"; do [ -d "$d" ] && PATH="$d:$PATH"; done
export PATH TMPDIR=${TMPDIR:-$HOME/.cache/tmp}
mkdir -p "$TMPDIR"
# DX_PORT: another port (rtc tcp +1, udp +20…+40) = a LiveKit of its own beside another run of this script
PORT=${DX_PORT:-17880}
LK=sv-duplex-livekit${DX_PORT:+-$DX_PORT}
OUT=$HOME/.cache/root-sim/duplex-e2e
mkdir -p "$OUT"
[ -f "$APP/.next/BUILD_ID" ] || { echo "no app build in $APP"; echo "== DUPLEX: RED"; exit 1; }
echo "== app $APP (BUILD_ID $(cat "$APP/.next/BUILD_ID")) · voice $VOICE · $(date +%T)"
rc=0
for _ in $(seq 1 40); do docker ps -a --format '{{.Names}}' | grep -qx "$LK" || break; docker rm -f "$LK" >/dev/null 2>&1; sleep 0.5; done
if ss -ltn | grep -q ":$PORT "; then echo ":$PORT is taken by something else"; echo "== DUPLEX: RED"; exit 1; fi
sed -e "s/17880/$PORT/; s/17881/$((PORT + 1))/; s/17900/$((PORT + 20))/; s/17920/$((PORT + 40))/" "$HERE/visibility-livekit.yaml" >"$OUT/livekit-$PORT.yaml"
docker run -d --rm --name "$LK" --network host -v "$OUT/livekit-$PORT.yaml:/etc/livekit.yaml:ro" \
  livekit/livekit-server:latest --config /etc/livekit.yaml >/dev/null || { echo "== DUPLEX: RED (no LiveKit)"; exit 1; }
for _ in $(seq 1 40); do curl -sf -m 1 http://127.0.0.1:$PORT/ >/dev/null && break; sleep 0.25; done
export SV_APP="$APP" SV_LK_URL=ws://127.0.0.1:$PORT SV_LK_KEY=svkey SV_LK_SECRET=sv-rig-secret-0123456789abcdef0123456789
cd "$ROOT/branch" || exit 1
echo "== page scenarios DX-1…4 $(date +%T)"
timeout 1800 npx playwright test -c playwright.duplex.config.ts --output="$OUT/pw-$PORT" ${DX_GREP:+-g "$DX_GREP"} || rc=1
if [ "${DX_SKIP_AGENT:-0}" != 1 ]; then
  echo "== voice agent (turn_state, next turn, lost commit, D1) $(date +%T)"
  (cd "$ROOT/branch/voice" && AGENT_DIR="$VOICE" PYTHONDONTWRITEBYTECODE=1 timeout 120 "$PY" test_duplex.py) || rc=1
  # the audible cues (E1 tick on a sent turn, E2 line notes): the agent's half and the echo window
  if [ -f "$ROOT/branch/voice/test_cues.py" ] && [ -f "$VOICE/cue_window.py" ]; then
    (cd "$ROOT/branch/voice" && AGENT_DIR="$VOICE" PYTHONDONTWRITEBYTECODE=1 timeout 120 "$PY" test_cues.py) || rc=1
  fi
  # the A/B switch (brief5b): classic = today's, new = early start + duck (CONV=new, the default)
  if [ -f "$ROOT/branch/voice/test_conv.py" ] && [ -f "$VOICE/conv_ab.py" ]; then
    (cd "$ROOT/branch/voice" && AGENT_DIR="$VOICE" PYTHONDONTWRITEBYTECODE=1 timeout 120 "$PY" test_conv.py) || rc=1
  fi
  # the mic turned off in hands-free: the agent's half
  if [ -f "$ROOT/branch/voice/test_mute.py" ]; then
    (cd "$ROOT/branch/voice" && AGENT_DIR="$VOICE" PYTHONDONTWRITEBYTECODE=1 timeout 120 "$PY" test_mute.py) || rc=1
  fi
  # turn_state gets through, or is sent again
  if [ -f "$ROOT/branch/voice/test_turn_push.py" ]; then
    (cd "$ROOT/branch/voice" && AGENT_DIR="$VOICE" PYTHONDONTWRITEBYTECODE=1 timeout 120 "$PY" test_turn_push.py) || rc=1
  fi
  # brief5b fixes (F1 fragments, F4, O3 thanks, J1 one word over a reply): in every conversation
  if [ -f "$ROOT/branch/voice/test_fixes.py" ] && [ -f "$VOICE/turn_fixes.py" ]; then
    (cd "$ROOT/branch/voice" && AGENT_DIR="$VOICE" PYTHONDONTWRITEBYTECODE=1 timeout 120 "$PY" test_fixes.py) || rc=1
  fi
fi
docker stop "$LK" >/dev/null 2>&1
[ $rc = 0 ] && echo "== DUPLEX: GREEN $(date +%T)" || echo "== DUPLEX: RED $(date +%T)"
exit $rc

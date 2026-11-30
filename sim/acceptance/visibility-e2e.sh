#!/usr/bin/env bash
# visibility-e2e.sh [APP_DIR] [VOICE_DIR] — the hands-free visibility acceptance (owner 11-30, MAIN
# hands-free: "I don't see what you write, I don't see if you are working"). Every scenario was red
# on release 20261130-1232-ab554c44 and is green with branch fix-session-visibility:
#   1 "working" for runs the page did not send   session-visibility.spec (stand-in brain) + tree-e2e v1 (real brain)
#   2 hands-free "working" arm on a long session hf-visibility.spec HF-2
#   3 run-events closed for good after a 503     session-visibility.spec (refused reconnect)
#   4 "→ …" answers hidden as narration          session-visibility.spec + tree-e2e v4 (real brain)
#   5 empty bubbles (per-frame meter re-render)  hf-visibility.spec HF-5 (re-renders/s + body at phone CPU)
#   6 newest-only auto-play / duplicate send     hf-visibility.spec HF-6 · branch/voice/test_keyword_buffer.py
#     (and the backlog cap: 5 most recent + "N older replies skipped", "catch up", "stop": HF-7, HF-8)
# Nothing live: the built app on loopback ports, stand-in or scratch brains, a PRIVATE LiveKit
# (docker, visibility-livekit.yaml: 17880/17881, udp 17900-17920), the voice agent's real code
# against a fake room.
#   APP_DIR   built app (release layout with server.mjs, or branch/ after `next build`); default branch/
#   VOICE_DIR a dir holding agent.py (A/B: an older copy); default branch/voice
#   SV_BRAIN_BIN brain for tree-e2e (default root/target/release/yggdrasil) · SV_VOICE_PY python with
#   livekit-agents (default the hub's voice venv) · SV_SKIP_TREE=1 skips the tree-e2e part ·
#   SV_TREE_PORT_BASE (default 18400: brains N…N+4, app N+5)
# The verdict is the last line: "== VISIBILITY: GREEN|RED".
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
APP=$(cd "${1:-$ROOT/branch}" && pwd)
VOICE=$(cd "${2:-$ROOT/branch/voice}" && pwd)
PY=${SV_VOICE_PY:-$HOME/.local/share/yggdrasil/hub/state/voice-venv/bin/python}
BIN=${SV_BRAIN_BIN:-$ROOT/root/target/release/yggdrasil}
for d in "$HOME/.local/bin" "$HOME/.local/share/mise/installs/node/latest/bin"; do [ -d "$d" ] && PATH="$d:$PATH"; done
export PATH TMPDIR=${TMPDIR:-$HOME/.cache/tmp}
mkdir -p "$TMPDIR"
LK=sv-visibility-livekit
OUT=$HOME/.cache/root-sim/visibility-e2e
mkdir -p "$OUT"
[ -f "$APP/.next/BUILD_ID" ] || { echo "no app build in $APP"; echo "== VISIBILITY: RED"; exit 1; }
echo "== app $APP (BUILD_ID $(cat "$APP/.next/BUILD_ID")) · voice $VOICE · $(date +%T)"
rc=0

# the private LiveKit (started here, stopped here; an already-running one is reused)
started=0
if ! docker ps --format '{{.Names}}' | grep -qx "$LK"; then
  if ss -ltn | grep -q ':17880 '; then echo ":17880 is taken by something else"; echo "== VISIBILITY: RED"; exit 1; fi
  docker run -d --rm --name "$LK" --network host -v "$HERE/visibility-livekit.yaml:/etc/livekit.yaml:ro" \
    livekit/livekit-server:latest --config /etc/livekit.yaml >/dev/null || { echo "== VISIBILITY: RED (no LiveKit)"; exit 1; }
  started=1
  for _ in $(seq 1 40); do curl -sf -m 1 http://127.0.0.1:17880/ >/dev/null && break; sleep 0.25; done
fi
export SV_APP="$APP" SV_LK_URL=ws://127.0.0.1:17880 SV_LK_KEY=svkey SV_LK_SECRET=sv-rig-secret-0123456789abcdef0123456789

cd "$ROOT/branch" || exit 1
echo "== page scenarios (1, 3, 4) $(date +%T)"
timeout 600 npx playwright test -c playwright.session-visibility.config.ts --output="$OUT/pw-page" || rc=1
echo "== hands-free scenarios (2, 5, 6) $(date +%T)"
timeout 900 npx playwright test -c playwright.hf-visibility.config.ts --output="$OUT/pw-hf" || rc=1
echo "== voice agent keyword buffer (6) $(date +%T)"
(cd "$ROOT/branch/voice" && AGENT_DIR="$VOICE" PYTHONDONTWRITEBYTECODE=1 timeout 120 "$PY" test_keyword_buffer.py) || rc=1
if [ "${SV_SKIP_TREE:-0}" != 1 ]; then
  echo "== tree-e2e visibility over a real brain (1, 4) $(date +%T)"
  if [ -x "$BIN" ]; then
    timeout 600 python3 "$ROOT/sim/tree-e2e.py" --bin "$BIN" --port-base "${SV_TREE_PORT_BASE:-18400}" --only visibility --app "$APP" || rc=1
  else
    echo "no brain binary $BIN (cargo build --release, or SV_BRAIN_BIN=…)"; rc=1
  fi
fi

[ $started = 1 ] && docker stop "$LK" >/dev/null 2>&1
[ $rc = 0 ] && echo "== VISIBILITY: GREEN $(date +%T)" || echo "== VISIBILITY: RED $(date +%T)"
exit $rc

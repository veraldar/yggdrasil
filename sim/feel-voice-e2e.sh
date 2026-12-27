#!/usr/bin/env bash
# feel-voice-e2e.sh [BIN] — the gate for "all I see is green" (owner 12-08): a spoken reply keeps its
# feeling plan through the brain. A REAL voice turn (modality voice, YGG_VOICE=1 — brain-up.sh sets it) on
# the sim's MAIN (the coordinator: the root engine, Run::flush_text's speech shaping) is answered by the
# mock upstream with words + a <feel> plan; e2e/feel-voice.spec.ts at 360 px then checks the stored reply
# keeps the plan verbatim, the bubble and the voice never show or say it, and the card wears ≥ 3 feeling
# colours at the planned words. Everything is its own: brain, mock upstream, fake framed speech door
# (sim/voice-marks/door.mjs), app (the worktree's build) — never the live brain, never the Mac's :8001.
#   BIN            the brain (default root/target/release/yggdrasil); OLD_BIN-style A/B: pass an older one
#   FV_PORT_BASE   brain N, mock N+1, door N+2, app N+3 (default 27760)
#   FV_THEME       the world the shots wear (default utopia, the owner's; "" = the app default)
#   FV_OUT         where logs, shots and the stored reply go (default ~/.cache/feel-voice-e2e/<stamp>)
#   FV_MODE=degraded  the reply holds a plan as the old speech shaping left it (" feel calm \"…\": focused,
#                  informative … /feel"): the phone must hide it, never speak it, and still colour the card
#   FV_MODE=tags   spec rev 6: MAIN's reply of 12-08 18:25, one [mood:x] tag per line — the bubble and the voice
#                  never show or say a tag, the card wears happy, proud, happy (playful), curious at their lines
#   FV_MODE=replay FV_REPLY_FILE=<reply> FV_EXPECT='[{"emo","stance","word"}…]': a stored reply as written (use
#                  FV_TURN=typed) — never its plan in the bubble or the voice, the card shows those feelings in
#                  order ([] = none); sim/feel-voice-roots.sh replays the five roots' replies of 12-09
#   FV_MODE=model  a REAL model answers a real voice prompt (FV_PROMPT) on the sim MAIN — no mock: what that
#                  engine's plan looks like, and what the card makes of it (model-result.json; no cue is asserted,
#                  only that the plan is never shown or spoken). The upstream: FV_UPSTREAM_URL (unset = the sim's
#                  default, the Mac oMLX), FV_UPSTREAM_STYLE (anthropic|openai), FV_UPSTREAM_MODEL, FV_UPSTREAM_KEY_FILE —
#                  e.g. the Mac's oMLX qwen4: http://192.168.50.1:8000/v1 openai qwen4-35b-uncensored
#                  ~/.config/yggdrasil/omlx.key (home MAIN's engine since 12-09)
#   FV_TURN=typed  the turn is a written one (no modality: no voice note, no speech shaping — stored as
#                  written; the owner's 18:25 turn); default voice
#   FV_VOICE_MAX_WORDS  the brain's spoken-reply word cap (YGG_VOICE_MAX_WORDS; live: 60; default the brain's 300)
#   FV_BRAIN_OLD=1 (tags, voice turn) BIN is a brain before fix/mood-tag-forms: it stores "mood:happy …" (the
#                  brackets taken off) — the phone must hide and read those too
#   FV_MODE=face   contract 1.1 (e2e/skin-face.spec.ts): a plan of sad / angry / smug / tired reaches a live stage as
#                  mood.face beside the seven, levels carry the mouth shape; the settings' head row sends the look id
#   FV_MODE=before capture the look of a brain WITHOUT the fix (bubble + the card's colours over the reply),
#                  no assertions: the "before" picture (pass the release's brain as BIN); FV_REPLY_FILE=<f>
#                  answers with that text instead (a live reply as stored, to show it as the owner saw it)
# The verdict is the last line: "== FEEL VOICE: GREEN|RED".
set -uo pipefail
[ -n "${YGG_HEAVY:-}" ] || exec "$(dirname "$(readlink -f "$0")")/../scripts/heavy.sh" -n "${0##*/}" bash "$0" "$@" # alone, in a memory limit
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/.." && pwd)
BIN=$(readlink -f "${1:-$ROOT/root/target/release/yggdrasil}")
P=${FV_PORT_BASE:-27760}
BRAINP=$P MOCKP=$((P + 1)) DOORP=$((P + 2)) APPP=$((P + 3))
NAME=feelvoice-$P
OUT=${FV_OUT:-$HOME/.cache/feel-voice-e2e/$(date +%Y%m%d-%H%M%S)}
mkdir -p "$OUT/artifacts"
for d in "$HOME/.local/share/mise/installs/node/latest/bin"; do [ -d "$d" ] && PATH="$d:$PATH"; done
NODE=$(command -v node)
red() { echo "$1"; echo "== FEEL VOICE: RED $(date +%T)"; exit 1; }
[ -x "$BIN" ] || red "no brain binary: $BIN"
[ -f "$ROOT/branch/.next/BUILD_ID" ] || red "no app build in $ROOT/branch (npm run build)"
for p in $BRAINP $MOCKP $DOORP $APPP; do ss -ltn "sport = :$p" | grep -q LISTEN && red ":$p is taken (FV_PORT_BASE=…)"; done
echo "== brain $BIN ($(grep -a -c 'put back VERBATIM\|feel_sanitize' "$BIN" >/dev/null && echo has-fix-strings || echo -)) · out $OUT · $(date +%T)"

units=()
stop() {
  for u in "${units[@]}"; do systemctl --user stop "$u" 2>/dev/null; done
  bash "$ROOT/sim/brain-up.sh" "$NAME" down 2>/dev/null
}
trap stop EXIT
run_unit() { # <unit> <log> <cmd…>
  local u=$1 log=$2
  shift 2
  systemctl --user reset-failed "$u" 2>/dev/null
  systemd-run --user --unit "$u" --collect -q -p StandardOutput="append:$log" -p StandardError="append:$log" "$@" && units+=("$u")
}
UP=(SIM_UPSTREAM_BASE_URL="http://127.0.0.1:$MOCKP")
if [ "${FV_MODE:-gate}" = model ]; then
  UP=(SIM_UPSTREAM_BASE_URL="${FV_UPSTREAM_URL:-}" SIM_UPSTREAM_STYLE="${FV_UPSTREAM_STYLE:-}" SIM_UPSTREAM_KEY_FILE="${FV_UPSTREAM_KEY_FILE:-}"
    SIM_MODEL="${FV_UPSTREAM_MODEL:-qwen4-35b-uncensored}" SIM_MODELS="${FV_UPSTREAM_MODEL:-qwen4-35b-uncensored}")
  echo "== model ${FV_UPSTREAM_MODEL:-qwen4-35b-uncensored} at ${FV_UPSTREAM_URL:-the default sim upstream (the Mac oMLX)}"
else
  run_unit "$NAME-mock" "$OUT/mock.log" "$(command -v python3)" "$ROOT/root/mock/mock_upstream.py" "$MOCKP" || red "mock did not start"
fi
run_unit "$NAME-door" "$OUT/door.log" "$NODE" "$ROOT/sim/voice-marks/door.mjs" "$DOORP" framed || red "door did not start"
for _ in $(seq 40); do curl -s -m 1 -o /dev/null "http://127.0.0.1:$DOORP/truth" && break; sleep 0.25; done

# the brain: brain-up.sh's sandboxed scratch brain, YGG_VOICE=1, upstream = the mock, no harnesses —
# from a clean data dir every run (an earlier run's MAIN would still hold its reply)
case "$NAME" in feelvoice-[0-9]*) rm -rf "$HOME/.cache/root-sim/$NAME" ;; esac
env SIM_HARNESS=0 "${UP[@]}" SIM_VOICE_MAX_WORDS="${FV_VOICE_MAX_WORDS:-}" \
  bash "$ROOT/sim/brain-up.sh" "$NAME" "$BRAINP" "$BIN" || red "brain did not come up"

# the app: the worktree's build, tailnet mode, its speech door = the fake framed door. The brain takes a voice turn
# only through the door's secret (brain-up.sh), and the app plays nothing where voice is not set up: LiveKit is
# named, on a dead port (playing a reply only asks whether it is there)
systemctl --user reset-failed "$NAME-app" 2>/dev/null
systemd-run --user --unit "$NAME-app" --collect -q --working-directory="$ROOT/branch" \
  -E NODE_ENV=production -E PORT="$APPP" -E HOST=127.0.0.1 -E BIFROST_AUTH=tailnet \
  -E OPENCODE_URL="http://127.0.0.1:$BRAINP" -E ARTIFACTS_DIR="$OUT/artifacts" -E BIFROST_MAIN_TITLE='[MAIN]' \
  -E SPEACHES_URL="http://127.0.0.1:$DOORP" \
  -E YGG_DOOR_TOKEN_FILE="$HOME/.cache/root-sim/$NAME/door-token" \
  -E LIVEKIT_URL=ws://127.0.0.1:1 -E LIVEKIT_API_KEY=sim -E LIVEKIT_API_SECRET=sim-no-livekit-here \
  -p StandardOutput="append:$OUT/app.log" -p StandardError="append:$OUT/app.log" \
  "$NODE" node_modules/next/dist/bin/next start -p "$APPP" -H 127.0.0.1 && units+=("$NAME-app")
for _ in $(seq 60); do curl -sf -m 2 -o /dev/null "http://127.0.0.1:$APPP/" && break; sleep 0.5; done
MAIN=$(curl -sf -m 20 -X POST "http://127.0.0.1:$APPP/api/onboard" -H 'content-type: application/json' -d '{"step":"main"}') || red "no MAIN"
SID=$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["id"])' "$MAIN")
SLUG=$(python3 -c 'import json,sys; print(json.loads(sys.argv[1]).get("slug") or "main")' "$MAIN")
echo "== MAIN $SID ($SLUG) · brain :$BRAINP · app :$APPP · door :$DOORP · mock :$MOCKP · mode ${FV_MODE:-gate} · ${FV_TURN:-voice} turn · cap ${FV_VOICE_MAX_WORDS:-300}"

cd "$ROOT/branch" || red "no branch dir"
PW_BASE_URL="http://127.0.0.1:$APPP" FV_BRAIN="http://127.0.0.1:$BRAINP" FV_DOOR="http://127.0.0.1:$DOORP" \
  FV_SESSION="$SID" FV_SLUG="$SLUG" FV_THEME="${FV_THEME-utopia}" FV_SHOTS="$OUT/shots" FV_MODE="${FV_MODE:-gate}" \
  FV_REPLY_FILE="${FV_REPLY_FILE:-}" FV_TURN="${FV_TURN:-voice}" FV_BRAIN_OLD="${FV_BRAIN_OLD:-}" FV_EXPECT="${FV_EXPECT:-}" \
  FV_PROMPT="${FV_PROMPT:-}" FV_MODEL="${FV_UPSTREAM_MODEL:-qwen4-35b-uncensored}" \
  timeout 600 npx playwright test -c playwright.feel-voice.config.ts --output="$OUT/pw"
rc=$?
echo "== shots + stored reply: $OUT/shots"
if [ "${FV_MODE:-gate}" = before ]; then
  [ $rc = 0 ] && echo "== FEEL VOICE: BEFORE CAPTURED $(date +%T)" || echo "== FEEL VOICE: capture failed $(date +%T)"
  exit $rc
fi
[ $rc = 0 ] && echo "== FEEL VOICE: GREEN $(date +%T)" || echo "== FEEL VOICE: RED $(date +%T)"
exit $rc

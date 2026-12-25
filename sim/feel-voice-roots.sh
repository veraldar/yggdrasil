#!/usr/bin/env bash
# feel-voice-roots.sh [BIN] — replay the five roots' stored replies of 12-09 (and home MAIN's on qwen4, 15:48) (sim/feel-voice-roots/<root>.txt:
# one voice turn per root's MAIN, the integrator's check) through sim/feel-voice-e2e.sh FV_MODE=replay, as
# typed turns (stored as written): the card must show expect.json's feelings, in order, at their words; the
# bubble and the voice never the plan. One root at a time (playback timing). Verdict on the last line:
# "== FEEL ROOTS: GREEN|RED (n/7)". user-quotes = an invented reply
# whose plan quotes only the user (12-25): its feeling opens the reply, the card is never blank.   FV_ROOTS="thor loki" to pick; FV_OUT_BASE for the outputs.
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
BIN=${1:-}
BASE=${FV_OUT_BASE:-$HOME/.cache/feel-voice-e2e/roots-$(date +%Y%m%d-%H%M%S)}
mkdir -p "$BASE"
ok=0 n=0
for r in ${FV_ROOTS:-hub thor loki omarchy-lab debian-box home-qwen4 user-quotes}; do
  n=$((n + 1))
  exp=$(python3 -c 'import json,sys; print(json.dumps(json.load(open(sys.argv[1]))[sys.argv[2]]))' "$HERE/feel-voice-roots/expect.json" "$r")
  FV_MODE=replay FV_TURN=typed FV_REPLY_FILE="$HERE/feel-voice-roots/$r.txt" FV_EXPECT="$exp" FV_OUT="$BASE/$r" \
    bash "$HERE/feel-voice-e2e.sh" ${BIN:+"$BIN"} > "$BASE/$r.log" 2>&1
  v=$(tail -1 "$BASE/$r.log")
  echo "$r: $v"
  case "$v" in *GREEN*) ok=$((ok + 1)) ;; esac
done
[ $ok = $n ] && echo "== FEEL ROOTS: GREEN ($ok/$n) · $BASE" || { echo "== FEEL ROOTS: RED ($ok/$n) · $BASE"; exit 1; }

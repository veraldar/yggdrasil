#!/usr/bin/env bash
# old-brain.sh <new brain binary> <old brain binary> — a root's voice through an update and a roll-back (skin-spec §13, V5):
#   1 a voice saved on lab; lab goes back to the older brain, changes its colour, comes up on the new one: the voice is still there
#   2 while lab runs the older brain: home answers, says no voice for lab, and a save is refused with nothing kept
# Three brains on loopback ports of their own, scratch data. Verdict: the last line.
set -uo pipefail
NEW=$1 OLD=$2; T=$(mktemp -d "$HOME/.cache/vpr-oldbrain.XXXX"); H=18561 L=18562; fails=0
declare -A pid
trap 'kill ${pid[@]} 2>/dev/null; wait 2>/dev/null; rm -rf "$T"' EXIT
for p in $H $L; do ss -ltn | grep -q "127.0.0.1:$p " && { echo ":$p is taken"; echo "== OLD BRAIN: RED"; exit 1; }; done
up() { # name port peer-name peer-port binary
  local joined=(); [ "$1" = lab ] && joined=(YGG_ROOT_MAIN=1) # as a v1 root joins: nobody told it which root is home
  mkdir -p "$T/$1/data" "$T/$1/work"; echo '{"agent":{}}' > "$T/$1/agents.json"; echo "tok-$1" > "$T/$1/door"
  (cd "$T/$1/work" && exec env -i PATH="$PATH" HOME="$T/$1/work" YGG_UPSTREAM_BASE_URL=http://127.0.0.1:9 YGG_UPSTREAM_STYLE=anthropic YGG_UPSTREAM_API_KEY=x YGG_UPSTREAM_MODEL=mock \
    YGG_LISTEN=127.0.0.1:$2 YGG_DATA_DIR="$T/$1/data" YGG_PROFILES="$T/$1/agents.json" YGG_PROJECT_DIR="$T/$1/work" YGG_ROOT_NAME=$1 YGG_DOOR_TOKEN_FILE="$T/$1/door" \
    YGG_PEERS=$3=http://127.0.0.1:$4 YGG_PEER_TOKEN=rig "${joined[@]}" "$5") >>"$T/$1.log" 2>&1 & pid[$1]=$!
  for _ in $(seq 60); do curl -sf -m 1 http://127.0.0.1:$2/root >/dev/null && return; sleep 0.25; done; echo "$1 did not come up"; tail -5 "$T/$1.log"; }
down() { kill "${pid[$1]}"; wait "${pid[$1]}" 2>/dev/null; }
ck() { if [ "$2" = "$3" ]; then echo "PASS $1 — $2"; else echo "FAIL $1 — $(head -c 200 "$T/out" 2>/dev/null) got '$2', want '$3'"; fails=$((fails+1)); fi; }
q() { curl -s -m 10 "$@"; }
labv() { q http://127.0.0.1:$H/root | jq -c '.roots[]|select(.name=="lab")|.voice'; }
put() { q -o "$T/out" -w '%{http_code}' -X PUT -H 'content-type: application/json' -d "$2" "http://127.0.0.1:$1"; }
settle() { for _ in $(seq 80); do [ "$(labv)" = "$1" ] && return; sleep 0.5; done; }
up lab $L home $H "$NEW"; up home $H lab $L "$NEW"; settle '{}'
ck "saved on lab through home" "$(put $H/root/lab/voice '{"voice":{"en":"bf_emma"}}')" 200
ck "home knows it" "$(labv)" '{"en":"bf_emma"}'
down lab; settle '{"en":"bf_emma"}'
ck "lab off: home keeps the last known voice" "$(labv)" '{"en":"bf_emma"}'
ck "lab off: a save is refused" "$(put $H/root/lab/voice '{"voice":{"en":"af_bella"}}')" 502
up lab $L home $H "$OLD"; settle null
ck "lab on the older brain: no voice, home's speaks" "$(labv)" null
ck "older lab: a save is refused" "$(put $H/root/lab/voice '{"voice":{"en":"af_bella"}}')" 502
ck "older lab: a colour change works" "$(put $L/root/theme '{"theme":"utopia"}')" 200
ck "the voice file is as it was" "$(jq -c .voice "$T/lab/data/voice.json")" '{"en":"bf_emma"}'
down lab; up lab $L home $H "$NEW"; settle '{"en":"bf_emma"}'
ck "lab updated again: its voice is back, and the new colour stays" "$(labv) $(q http://127.0.0.1:$L/root | jq -r .theme)" '{"en":"bf_emma"} utopia'
[ $fails = 0 ] && echo "== OLD BRAIN: GREEN" || echo "== OLD BRAIN: RED ($fails)"; exit $fails

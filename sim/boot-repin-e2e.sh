#!/usr/bin/env bash
# A pin to a model the root no longer serves takes its default at boot (12-08 loki: Ollama qwen3.8 → oMLX qwen4).
# Brain on model A, a session made, the brain restarted on model B → the session names B, and brain.log says so.
# Usage: sim/boot-repin-e2e.sh <yggdrasil binary>   (PORT=18977 by default; state in a temp dir under ~/.cache)
set -u
BIN=${1:?bin}; S=$(mkdir -p ~/.cache/boot-repin-e2e && mktemp -d ~/.cache/boot-repin-e2e/run.XXXX); P=${PORT:-18977}
run() { # model models
  env -i PATH=/usr/bin:/bin HOME=$S YGG_UPSTREAM_BASE_URL=http://127.0.0.1:9 YGG_UPSTREAM_STYLE=openai YGG_UPSTREAM_API_KEY=x \
    YGG_UPSTREAM_MODEL=$1 YGG_MODELS=$2 YGG_PROVIDERS=$S/none.json YGG_PROFILES=$S/agents.json YGG_DATA_DIR=$S/data \
    YGG_PROJECT_DIR=$S YGG_LISTEN=127.0.0.1:$P YGG_ROOT_NAME=t "$BIN" >>$S/brain.log 2>&1 &
  PID=$!; for _ in $(seq 50); do curl -sf -o /dev/null 127.0.0.1:$P/root && return 0; sleep 0.2; done; echo "brain did not start"; tail $S/brain.log; return 1
}
run qwen3.8-27b-uncensored qwen3.8-27b-uncensored || exit 1
SID=$(curl -s -X POST -H 'content-type: application/json' -d '{"title":"[MAIN]"}' 127.0.0.1:$P/session | python3 -c "import json,sys; print(json.load(sys.stdin)['id'])")
echo "A: $(curl -s 127.0.0.1:$P/session/$SID | python3 -c "import json,sys; d=json.load(sys.stdin); print(d['model'])")"
kill $PID; wait $PID 2>/dev/null
run qwen4-35b-uncensored qwen4-35b-uncensored || exit 1
echo "B: $(curl -s 127.0.0.1:$P/session/$SID | python3 -c "import json,sys; d=json.load(sys.stdin); print(d['model'])")"
LOG=$(grep -aE "^[0-9TZ:-]+ model: " $S/brain.log)
echo "$LOG"
kill $PID; wait $PID 2>/dev/null; rm -rf "$S"
[ -n "$LOG" ] && echo GREEN || { echo "RED: the session kept its old pin"; exit 1; }

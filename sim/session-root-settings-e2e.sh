#!/usr/bin/env bash
# A session on another root shows THAT root's "runs on" (12-08 loki) — on a rig, never a live brain:
#   mock upstream → two brains: "home" (glm-5.3-flash + glm-5.3, every harness program "installed":
#   stand-ins on its PATH) and "loki" (a Pi's shape: only qwen3.8-27b-uncensored, NO harness program
#   on its PATH; runs its own MAIN: YGG_ROOT_MAIN=1, YGG_HOME_ROOT=home) → an app in devices mode
#   against home (one seeded device; roots.json names loki as a joined root) →
#   Playwright at 360 px: branch/e2e/session-root-settings.spec.ts on /session/main-loki/settings.
# A/B: APP_DIR=<a built app> YGG_BIN=<a brain> run the same spec on another build (default: this
# tree's branch/.next and root/target/release/yggdrasil; `npm run build` + `cargo build --release`).
# Ports 18780-18790 (PORT_BASE moves them). State under ~/.cache/session-root-settings (STATE=…).
# Stops only what it started, by PID. SHOTS=<dir> keeps the screenshots.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
B="$ROOT/branch"
APP_DIR=${APP_DIR:-$B}
YGG_BIN=${YGG_BIN:-$ROOT/root/target/release/yggdrasil}
P=${PORT_BASE:-18780}
MOCK=$P HOMEP=$((P + 1)) LOKIP=$((P + 2)) APP=$((P + 10))
STATE=${STATE:-$HOME/.cache/session-root-settings}
SHOTS=${SHOTS:-$STATE/shots}
rm -rf "$STATE" && mkdir -p "$STATE"/{home,loki}/work "$STATE"/{stub,app} "$SHOTS"

pids=()
stop() { for p in "${pids[@]}"; do kill "$p" 2>/dev/null || true; done; wait 2>/dev/null || true; }
trap stop EXIT

# home "has" the four harness programs: stand-ins that answer nothing (the brain reads their model
# lists at start), so no harness process outlives the rig. loki's PATH has none of them.
for h in opencode codex claude agy; do printf '#!/bin/sh\nexit 1\n' >"$STATE/stub/$h"; chmod +x "$STATE/stub/$h"; done
for h in opencode codex claude agy; do
  if PATH=/usr/bin:/bin command -v "$h" >/dev/null; then echo "/usr/bin has $h: loki would not be bare" >&2; exit 1; fi
done

PEER=$(head -c 24 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 32)
python3 "$ROOT/root/mock/mock_upstream.py" "$MOCK" >"$STATE/mock.log" 2>&1 &
pids+=($!)

brain() { # name port peers path model models [extra env…]
  local n=$1 port=$2 peers=$3 path=$4 model=$5 models=$6
  shift 6
  env -i PATH="$path" HOME="$STATE/$n" YGG_UPSTREAM_BASE_URL="http://127.0.0.1:$MOCK" \
    YGG_UPSTREAM_STYLE=anthropic YGG_UPSTREAM_API_KEY=mock YGG_UPSTREAM_MODEL="$model" YGG_MODELS="$models" \
    YGG_PROVIDERS="$STATE/$n/none.json" YGG_PROFILES="$STATE/$n/agents.json" \
    YGG_ARTIFACTS_DIR="$STATE/$n/artifacts" YGG_DATA_DIR="$STATE/$n/data" YGG_PROJECT_DIR="$STATE/$n/work" \
    YGG_LISTEN="127.0.0.1:$port" YGG_ROOT_NAME="$n" YGG_PEER_TOKEN="$PEER" YGG_PEERS="$peers" "$@" \
    "$YGG_BIN" >"$STATE/$n.log" 2>&1 &
  pids+=($!)
}
brain home "$HOMEP" "loki=http://127.0.0.1:$LOKIP" "$STATE/stub:/usr/bin:/bin" glm-5.3-flash glm-5.3-flash,glm-5.3
brain loki "$LOKIP" "home=http://127.0.0.1:$HOMEP" /usr/bin:/bin qwen3.8-27b-uncensored qwen3.8-27b-uncensored \
  YGG_ROOT_MAIN=1 YGG_HOME_ROOT=home

TOKEN=$(head -c 48 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 40)
python3 - "$STATE" "$TOKEN" <<'PY'
import hashlib, json, os, sys, time
state, tok = sys.argv[1], sys.argv[2]
now = int(time.time() * 1000)
far = now + 7 * 86400_000
iso = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
h = lambda s: hashlib.sha256(s.encode()).hexdigest()
dev = {"id": "dev_e2e0loki", "name": "pixel", "created": iso, "revoked": False, "region": "loopback",
       "lastRegion": "loopback", "regionChanges": 0, "lastSeen": iso, "refreshHash": h("refresh-" + tok),
       "refreshExp": far, "prevRefresh": [], "access": [{"hash": h(tok), "exp": far, "region": "loopback"}],
       "roots": ["loki"]}
for name, body in (("devices.json", {"version": 2, "killEpoch": 0, "devices": [dev], "codes": []}),
                   ("roots.json", {"version": 1, "roots": [{"id": "loki", "name": "loki", "os": "linux",
                    "host": "loki.local", "joined_at": iso, "dev": dev["id"], "secretHash": h("root-" + tok),
                    "delivered_at": iso}]})):
    p = os.path.join(state, name)
    with open(p, "w") as f:
        json.dump(body, f, indent=2)
    os.chmod(p, 0o600)
PY

(
  cd "$APP_DIR"
  exec env -i PATH="$PATH" HOME="$STATE/app" NODE_ENV=production \
    BIFROST_AUTH=devices BIFROST_DEVICES_FILE="$STATE/devices.json" \
    BIFROST_MAIN_TITLE='[MAIN]' OPENCODE_URL="http://127.0.0.1:$HOMEP" \
    ARTIFACTS_DIR="$STATE/artifacts-app" ARTIFACTS_MAIN_DIR= YGG_PEER_TOKEN="$PEER" \
    PORT="$APP" HOST=127.0.0.1 node server.mjs
) >>"$STATE/app.log" 2>&1 &
pids+=($!)

# up: both brains, the app, and home's proxy of loki's MAIN (`[MAIN] loki`, learned by the peer poll)
up=0
for _ in $(seq 90); do
  if curl -sf -o /dev/null "http://127.0.0.1:$APP/" &&
    curl -sf "http://127.0.0.1:$HOMEP/session" | grep -q '"title":"\[MAIN\] loki"'; then
    up=1
    break
  fi
  sleep 1
done
[ "$up" = 1 ] || { echo "rig not up — logs in $STATE" >&2; tail -3 "$STATE"/*.log >&2; exit 1; }

cd "$B"
PW_BASE_URL="http://127.0.0.1:$APP" PW_HOME_BRAIN="http://127.0.0.1:$HOMEP" PW_LOKI_BRAIN="http://127.0.0.1:$LOKIP" \
  PW_DEVICE_TOKEN="$TOKEN" PW_SHOTS="$SHOTS" \
  npx playwright test -c playwright.session-root-settings.config.ts "$@"

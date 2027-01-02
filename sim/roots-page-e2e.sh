#!/usr/bin/env bash
# The roots page (/roots/, /<home>, bare /, back) on the roots-sheet rig's services — never a live brain:
#   mock upstream → two brains, "home" and "lab" (static peers of each other, one peer token;
#   lab runs its own MAIN: YGG_ROOT_MAIN=1, YGG_HOME_ROOT=home) → this tree's app (next start,
#   BIFROST_AUTH=devices, one seeded device; roots.json names lab as a joined root) →
#   Playwright on a Pixel 7: branch/e2e/roots-page.spec.ts.
# Needs: root/target/release/yggdrasil and branch/.next (npm run build) of this tree.
# The app reaches home through sim/why-stub.mjs: byte for byte, until branch/e2e/roots-why.spec.ts says why a root
# is slow or stale (the file $STATE/why.json).
# WHY_REAL=1 (needs a brain with root/src/load.rs, and a user systemd): the same spec's last test too, where the brain
# says it itself, the way sim/load-e2e.py has it. Home runs in a unit of its own with the fake claude; the spec starts a
# session there whose harness runs a busy loop. Home reads a fixture pressure folder and sees this run's processes only
# (never the machine's others), so once over its limit it makes that job wait, and then says so. Lab is stopped and
# continued by PID.
# First, without a phone: a pending join survives two app restarts (joins-pending.json).
# Ports 18510-18520 (P3_PORT_BASE moves them). State under ~/.cache/p3-app-tmp (STATE=…).
# Stops only what it started, by PID. SHOTS=<dir> keeps the screenshots.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
B="$ROOT/branch"
YGG_BIN=${YGG_BIN:-$ROOT/root/target/release/yggdrasil}
P=${P3_PORT_BASE:-18610}
MOCK=$P HOMEP=$((P + 1)) LABP=$((P + 2)) STUBP=$((P + 3)) APP=$((P + 10))
STATE=${STATE:-$HOME/.cache/p3-app-tmp/roots-page}
SHOTS=${SHOTS:-$STATE/shots}
rm -rf "$STATE" && mkdir -p "$STATE"/{home,lab}/work "$STATE"/{stub,app} "$SHOTS"

pids=()
# WHY_REAL: home's unit, the slice it stands in and the slice its job gives way in (no dash: `a-b.slice` is inside `a.slice`)
WHY_UNIT=why-rig-home-$$ WHY_WORK=yggwhyrigwork$$.slice WHY_BG=yggwhyrig$$.slice
stop() {
  for p in "${pids[@]}"; do kill -CONT "$p" 2>/dev/null || true; kill "$p" 2>/dev/null || true; done
  if [ -n "${WHY_REAL:-}" ]; then
    # the job's scope is PartOf home's unit: it ends with it
    for u in "$WHY_UNIT.service" "$WHY_BG" "$WHY_WORK"; do
      systemctl --user stop "$u" 2>/dev/null || true
      systemctl --user reset-failed "$u" 2>/dev/null || true
    done
    systemctl --user revert "$WHY_BG" "$WHY_WORK" 2>/dev/null || true
  fi
  wait 2>/dev/null || true
}
trap stop EXIT

# the brains read each harness's model list at start (`opencode models`, `codex debug models`):
# stand-ins that answer nothing, so no harness process outlives the rig
for h in opencode codex claude; do printf '#!/bin/sh\nexit 1\n' >"$STATE/stub/$h"; chmod +x "$STATE/stub/$h"; done
RPATH="$STATE/stub:$PATH"

PEER=$(head -c 24 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 32)
python3 "$ROOT/root/mock/mock_upstream.py" "$MOCK" >"$STATE/mock.log" 2>&1 &
pids+=($!)

brain() { # name port peers [extra env…]
  local n=$1 port=$2 peers=$3
  shift 3
  local run=(env -i PATH="$RPATH" HOME="$STATE/$n" YGG_UPSTREAM_BASE_URL="http://127.0.0.1:$MOCK"
    YGG_UPSTREAM_STYLE=anthropic YGG_UPSTREAM_API_KEY=mock YGG_UPSTREAM_MODEL=mock
    YGG_PROVIDERS="$STATE/$n/none.json" YGG_PROFILES="$STATE/$n/agents.json"
    YGG_ARTIFACTS_DIR="$STATE/$n/artifacts" YGG_DATA_DIR="$STATE/$n/data" YGG_PROJECT_DIR="$STATE/$n/work"
    YGG_LISTEN="127.0.0.1:$port" YGG_ROOT_NAME="$n" YGG_PEER_TOKEN="$PEER" YGG_PEERS="$peers" "$@" "$YGG_BIN")
  if [ -n "${WHY_REAL:-}" ] && [ "$n" = home ]; then
    # a brain moves only what sits in its own unit, and names that unit as what the moved job is part of
    systemd-run --user --quiet --collect --unit="$WHY_UNIT" --slice="$WHY_WORK" -p MemoryMax=2G -p MemorySwapMax=512M \
      -p StandardOutput=append:"$STATE/$n.log" -p StandardError=append:"$STATE/$n.log" --working-directory="$STATE/$n" "${run[@]}"
  else
    "${run[@]}" >"$STATE/$n.log" 2>&1 &
    pids+=($!)
  fi
}
HOME_ENV=() LAB_ENV=() APP_ENV=() PW_ENV=()
if [ -n "${WHY_REAL:-}" ]; then
  export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}" # systemd-run and systemctl --user
  YGG_BIN=$(realpath "$YGG_BIN")                             # home starts from its own folder
  mkdir -p "$STATE"/pressure/{hub,session,app}.slice "$STATE/proc" "$STATE/fake"
  # home's harness: the fake claude, whose "BASH-BUSY" is a Bash tool call that keeps a core busy
  ln -s "$ROOT/sim/fake-harness/fake-cli.py" "$STATE/fake/claude"
  echo '{"agent":{"build":{"harness":"claude","model":"opus"}}}' >"$STATE/home/agents.json"
  # the processes home sees: those that carry this run's mark (home's, and what its harness starts)
  MARK=why-rig-$$
  python3 -B -c 'import importlib.util as u, sys, threading
s = u.spec_from_file_location("load_e2e", sys.argv[1]); m = u.module_from_spec(s); s.loader.exec_module(m)
m.view(sys.argv[2], sys.argv[3], threading.Event())' "$ROOT/sim/load-e2e.py" "$MARK" "$STATE/proc" >"$STATE/view.log" 2>&1 &
  pids+=($!)
  echo 'some avg10=0.00 avg60=0.00 avg300=0.00 total=0' >"$STATE/pressure/app.slice/cpu.pressure"
  DOOR=why-rig-door
  QUICK=(YGG_DOOR_TOKEN=$DOOR YGG_JOBS_MS=500 YGG_PEERS_POLL_MS=1000 YGG_STALE_MS=6000 YGG_LOAD_PROC="$STATE/proc" YGG_LOAD_SLICE="$WHY_BG")
  # one small loop is a "big job" here, and one with the view to itself still keeps someone waiting (sim/load-e2e.py).
  # The fake harness comes first in PATH; XDG_RUNTIME_DIR and the bus are what moving a process needs
  HOME_ENV=("${QUICK[@]}" YGG_LOAD_PRESSURE_DIR="$STATE/pressure" YGG_LOAD_BIG=0.15 YGG_LOAD_TREE=0.15 YGG_LOAD_REST=0
    LOADRIG="$MARK" PATH="$STATE/fake:$RPATH" XDG_RUNTIME_DIR="$XDG_RUNTIME_DIR"
    DBUS_SESSION_BUS_ADDRESS="${DBUS_SESSION_BUS_ADDRESS:-unix:path=$XDG_RUNTIME_DIR/bus}")
  LAB_ENV=("${QUICK[@]}" YGG_LOAD_LIMIT=1000)
  APP_ENV=(YGG_DOOR_TOKEN=$DOOR)
  CORE=$(python3 -c 'import os; print(max(os.sched_getaffinity(0)))')
  PW_ENV=(PW_WHY_PRESSURE="$STATE/pressure/app.slice/cpu.pressure" PW_DOOR_TOKEN=$DOOR PW_WHY_CORE="$CORE" PW_WHY_JOB="$STATE/why-job")
fi
brain home "$HOMEP" "lab=http://127.0.0.1:$LABP" "${HOME_ENV[@]}"
brain lab "$LABP" "home=http://127.0.0.1:$HOMEP" YGG_ROOT_MAIN=1 YGG_HOME_ROOT=home "${LAB_ENV[@]}"
LAB_PID=${pids[-1]}
node "$ROOT/sim/why-stub.mjs" "$STUBP" "$HOMEP" "$STATE/why.json" >"$STATE/why-stub.log" 2>&1 &
pids+=($!)

# one paired phone (devices.json: an access token for its region — server.mjs stamps the peer: loopback),
# and lab as a root this hub joined (roots.json — the remove marks it revoked)
TOKEN=$(head -c 48 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 40)
python3 - "$STATE" "$TOKEN" <<'PY'
import hashlib, json, os, sys, time
state, tok = sys.argv[1], sys.argv[2]
now = int(time.time() * 1000)
far = now + 7 * 86400_000
iso = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
h = lambda s: hashlib.sha256(s.encode()).hexdigest()
dev = {"id": "dev_e2e0root", "name": "pixel", "created": iso, "revoked": False, "region": "loopback",
       "lastRegion": "loopback", "regionChanges": 0, "lastSeen": iso, "refreshHash": h("refresh-" + tok),
       "refreshExp": far, "prevRefresh": [], "access": [{"hash": h(tok), "exp": far, "region": "loopback"}],
       "roots": ["lab"]}
for name, body in (("devices.json", {"version": 2, "killEpoch": 0, "devices": [dev], "codes": []}),
                   ("roots.json", {"version": 1, "roots": [{"id": "lab", "name": "lab", "os": "linux",
                    "host": "lab.local", "joined_at": iso, "dev": dev["id"], "secretHash": h("root-" + tok),
                    "delivered_at": iso}]})):
    p = os.path.join(state, name)
    with open(p, "w") as f:
        json.dump(body, f, indent=2)
    os.chmod(p, 0o600)
PY

app_up() { # (re)start the app; its PID in $APP_PID
  (
    cd "$B"
    exec env -i PATH="$PATH" HOME="$STATE/app" NODE_ENV=production \
      BIFROST_AUTH=devices BIFROST_DEVICES_FILE="$STATE/devices.json" \
      BIFROST_MAIN_TITLE='[MAIN]' OPENCODE_URL="http://127.0.0.1:$STUBP" \
      ARTIFACTS_DIR="$STATE/home/artifacts" ARTIFACTS_MAIN_DIR= YGG_PEER_TOKEN="$PEER" "${APP_ENV[@]}" \
      PORT="$APP" HOST=127.0.0.1 node server.mjs
  ) >>"$STATE/app.log" 2>&1 &
  APP_PID=$!
  pids+=("$APP_PID")
  for _ in $(seq 60); do
    curl -sf -o /dev/null "http://127.0.0.1:$APP/" && return 0
    sleep 0.5
  done
  echo "the app did not come up — $STATE/app.log" >&2
  return 1
}
app_up

up=0
for _ in $(seq 60); do
  if curl -sf -o /dev/null "http://127.0.0.1:$HOMEP/root" && curl -sf -o /dev/null "http://127.0.0.1:$LABP/root"; then
    up=1
    break
  fi
  sleep 1
done
[ "$up" = 1 ] || { echo "rig not up — logs in $STATE" >&2; tail -3 "$STATE"/*.log >&2; exit 1; }

A="http://127.0.0.1:$APP"
# ---- the phone ----
cd "$B"
env "${PW_ENV[@]}" PW_LAB_PID="$LAB_PID" \
  PW_BASE_URL="$A" PW_HOME_BRAIN="http://127.0.0.1:$HOMEP" PW_LAB_BRAIN="http://127.0.0.1:$LABP" \
  PW_DEVICE_TOKEN="$TOKEN" PW_RIG_STATE="$STATE" PW_WHY_FILE="$STATE/why.json" PW_SHOTS="$SHOTS" E2E_OC_URL="http://127.0.0.1:$HOMEP" \
  npx playwright test -c ${PW_CONFIG:-playwright.roots-page.config.ts} "$@"

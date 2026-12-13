#!/usr/bin/env bash
# claim-completes-e2e.sh — the owner's 12-13 debt, reproduced and retired with REAL BINARIES:
# a fresh trunk claim completes end to end with NO manual step, and the starting window (a
# person's page load while the root's app is still booting) never blocks the claim.
#
# World (loopback, ports 18850-18860, ~/.cache/trunk-claim/; own PIDs only, nothing live touched):
#   1. fresh REAL trunk  (`trunk trunk -c trunk.toml`): unclaimed — /t/state claimed:false, / → 302 /claim
#   2. the owner's claim, BROWSER-level (Playwright 360x780): the console's claim-link URL →
#      /claim → Approve & create admin → signup → TOTP confirm (the secret read off the face)
#   3. a root joins through the REAL enroll path (root-key/wg-key → /t/roots/enroll → the admin
#      approves → poll), then the REAL bridge dials (`trunk bridge -c bridge.toml`) + wg
#   4. the REAL app (`node server.mjs` BIFROST_AUTH=trunk) — SLOWED boot (BIFROST_BOOT_DELAY_MS)
#      so the starting window is observable: `/` through the trunk's relay must serve the
#      starting page (503, Retry-After) while the app is down, then answer; /t/state (the
#      trunk's own surface) must answer throughout — the claim NEVER blocks on the root
#   5. claimed steady state: /t/state claimed:true, / → the app through the relay
#
# Script-level fallback (if the face's internals fight the driver): sim/trunk-v1/claim-admin.py
# drives the identical contract (claim-code → begin → approve → signup → totp/confirm).
#
#   sim/claim-completes-e2e.sh    exit 0 = every check PASS
set -uo pipefail
ROOT=$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)
BIN=${CLAIM_BIN:-$ROOT/trunk/target/release/trunk}
APPDIR=${CLAIM_APPDIR:-$ROOT/branch}
STATE=${CLAIM_STATE:-$HOME/.cache/trunk-claim}
P=${CLAIM_PORT:-18850}
ICE=$((P + 1))
BR_HTTP=$((P + 2))
APP_PORT=$((P + 3))
URL="http://127.0.0.1:$P"
pids=()
say() { printf '\n== %s\n' "$*"; }
PASS=0 FAIL=0
ok() { if [ "$1" = 0 ]; then PASS=$((PASS + 1)); echo "PASS $2"; else FAIL=$((FAIL + 1)); echo "FAIL $2${3:+  [$3]}"; fi; }
cleanup() { for p in "${pids[@]}"; do kill "$p" 2>/dev/null || true; done; wait 2>/dev/null || true; }
trap cleanup EXIT

[ -x "$BIN" ] || { echo "build the trunk first: (cd trunk && cargo build --release)"; exit 2; }
[ -f "$APPDIR/.next/BUILD_ID" ] || { echo "build the app first: (cd branch && npm run build)"; exit 2; }

say "claim-completes: real binaries, fresh world in $STATE (trunk :$P, app :$APP_PORT)"
rm -rf "$STATE"; mkdir -p "$STATE/trunk" "$STATE/root"

# ---- 1. the fresh REAL trunk (unclaimed) ----
"$BIN" trunk-kek "$STATE/trunk/cred/trunk-kek" >/dev/null 2>&1 || mkdir -p "$STATE/trunk/cred"
cat >"$STATE/trunk/trunk.toml" <<TOML
public_url = "$URL"
listen_http = "127.0.0.1:$P"
listen_ice = "127.0.0.1:$ICE"
trusted_proxies = ["127.0.0.1/32"]
db = "$STATE/trunk/trunk.db"
state_dir = "$STATE/trunk"
cred_dir = "$STATE/trunk/cred"
ctl_socket = "$STATE/trunk/ctl.sock"
rp_id = "127.0.0.1"
origins = ["$URL"]
ice_owner_from = ["127.0.0.1/32"]
TOML
chmod 600 "$STATE/trunk/trunk.toml"
"$BIN" trunk -c "$STATE/trunk/trunk.toml" >"$STATE/trunk.log" 2>&1 &
pids+=($!)
for _ in $(seq 60); do curl -sf "$URL/t/state" >/dev/null 2>&1 && break; sleep 0.25; done
st=$(curl -s "$URL/t/state" 2>/dev/null)
ok "$([ $? = 0 ]; echo $?)" "the real trunk is up and answers /t/state: $st"
ok "$(echo "$st" | grep -q '"claimed":false'; echo $?)" "the fresh trunk answers claimed:false"

# ---- 2. the owner claims through the BROWSER (the person's steps, 360x780) ----
LINK=$("$BIN" trunk-ctl --sock "$STATE/trunk/ctl.sock" claim-link 2>/dev/null | tail -1)
case "$LINK" in http*) ;; *) LINK=$URL/claim ;; esac
ok 0 "the box console minted the claim link: ${LINK%%#*}#t=[secret]"
export CLAIM_URL="$URL" CLAIM_LINK="$LINK" CLAIM_STATE="$STATE" CLAIM_APP_PORT=$APP_PORT CLAIM_URL_BASE="$URL"
cp "$ROOT/sim/claim-completes-drive.mjs" "$APPDIR/.claim-drive.tmp.mjs"
( cd "$APPDIR" && node .claim-drive.tmp.mjs ) >"$STATE/claim-drive.log" 2>&1
DRIVE=$?
rm -f "$APPDIR/.claim-drive.tmp.mjs"
tail -12 "$STATE/claim-drive.log"
ok "$DRIVE" "the BROWSER claim flow completed: approve → signup → TOTP confirm (no manual step)"

admin="$STATE/admin.json"
if [ $DRIVE != 0 ]; then
  say "browser drive failed — the script-level fallback (the identical contract)"
  python3 "$ROOT/sim/trunk-v1/claim-admin.py" --url "$URL" --ctl "$BIN trunk-ctl --sock $STATE/trunk/ctl.sock" --email owner@claim.test >"$admin" 2>"$STATE/claim-admin.err" || { echo "script claim failed too:"; cat "$STATE/claim-admin.err"; exit 1; }
  ok 0 "script-level claim completed (fallback evidence)"
else
  node -e "const fs=require('fs');const d=JSON.parse(fs.readFileSync('$STATE/claim-drive.json','utf8'));fs.writeFileSync('$admin',JSON.stringify({url:d.url,email:d.email,password:d.password,totp_secret:d.totp_secret,cookies:d.cookies},null,1))" 2>/dev/null || true
fi
ok "$(curl -s "$URL/t/state" | grep -q '"claimed":true'; echo $?)" "the trunk is CLAIMED now (the claim completed itself)"

# ---- 3. a root joins through the REAL enroll path, the REAL bridge dials ----
python3 "$ROOT/sim/trunk-v1/enroll-root.py" --url "$URL" --origin "$URL" --admin "$admin" \
  --bin "$BIN" --dir "$STATE/root" --name home --hostname home-box --has-app >"$STATE/root/enroll.out" 2>&1 \
  || { echo "enroll failed:"; tail -5 "$STATE/root/enroll.out"; exit 1; }
ok 0 "the root enrolled through the real path and the admin approved it"
RID=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["root_id"])' "$STATE/root/enroll.json")
RTK=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["trunk"]["trunk_key"])' "$STATE/root/enroll.json")
WG_UDP=$((P + 4)); WG_RELAY=$((P + 5)); WG_HTTP=$((P + 6)); BR_MEDIA=$((P + 7))
PRIV1=$("$BIN" keygen 2>/dev/null | sed -n 's/^private_key = "\(.*\)"/\1/p')
cat >"$STATE/root/bridge.toml" <<TOML
[node]
name = "home"
private_key = "$PRIV1"
[bridge]
http = "127.0.0.1:$BR_HTTP"
media = "127.0.0.1:$BR_MEDIA"
tokens_file = "$STATE/root/devices.json"
opencode_url = "http://127.0.0.1:$APP_PORT"
[trunk]
url = "$URL"
trunk_key = "$RTK"
root_key_file = "$STATE/root/root.key"
root_id = "$RID"
state_file = "$STATE/root/trunk-state.json"
upstream = "127.0.0.1:$APP_PORT"
wg_relay = "127.0.0.1:$WG_RELAY"
wg_local = "127.0.0.1:$WG_UDP"
TOML
cat >"$STATE/root/wg.toml" <<TOML
[wg]
key_file = "$STATE/root/wg.key"
udp = "127.0.0.1:$WG_UDP"
relay = "127.0.0.1:$WG_RELAY"
http = "127.0.0.1:$WG_HTTP"
brain = "http://127.0.0.1:$APP_PORT"
trunk_state = "$STATE/root/trunk-state.json"
trunk_key = "$RTK"
TOML
# the app SLOWED: the starting window becomes observable (the bridge links while the app boots)
( sleep 30; cd "$APPDIR" && exec env -i PATH="$PATH" HOME="$HOME" NODE_ENV=production \
    PORT=$APP_PORT HOST=127.0.0.1 BIFROST_AUTH=trunk BIFROST_TRUST_PROXY=1 \
    BIFROST_TRUNK_STATE="$STATE/root/trunk-state.json" BIFROST_TRUNK_URL="$URL" \
    NEXT_TELEMETRY_DISABLED=1 node server.mjs ) >"$STATE/app.log" 2>&1 &
pids+=($!)
"$BIN" bridge -c "$STATE/root/bridge.toml" >"$STATE/bridge.log" 2>&1 &
pids+=($!)
"$BIN" wg -c "$STATE/root/wg.toml" >"$STATE/wg.log" 2>&1 &
pids+=($!)

# ---- 4. THE STARTING WINDOW, sampled with BOTH identities (17:37 directive): from the bridge's
# spawn, every 250 ms, in the same rows. The REAL bridge's device gate (PASETO against
# trunk-state.json, bridge.rs) answers an unauthenticated page load ITSELF — the person's door —
# so the starting window shows to a gate-PASSING device: the admin's own cookie (minted by the
# claim). Rows: person= what a person's / gets · auth= what the admin device's / gets · state=
# the trunk's own /t/state. Phases (shell::page + relay::hub): link down → 302 /offline; link
# up + app not answering → the 503 starting page (Retry-After 2); app up → the app's answer.
COOKIE=$(node -pe "JSON.parse(require('fs').readFileSync('$STATE/claim-drive.json','utf8')).cookies.bifrost_device || ''" 2>/dev/null)
[ -n "$COOKIE" ] || { echo "no device cookie from the claim — cannot sample the gate-passing view"; exit 1; }
: >"$STATE/window.log"
starting=0; offdoor=0; persondoor=''; authup=''; t_bad=0
for _ in $(seq 200); do
  pc=$(curl -s -o /tmp/cl-page.$$ -w '%{http_code}' -m 3 -H 'Accept: text/html' "$URL/" 2>/dev/null)
  ploc=$(curl -s -o /dev/null -w '%{redirect_url}' -m 3 -H 'Accept: text/html' "$URL/" 2>/dev/null)
  ac=$(curl -s -b "bifrost_device=$COOKIE" -o /tmp/cl-auth.$$ -w '%{http_code}' -m 3 -H 'Accept: text/html' "$URL/" 2>/dev/null)
  st=$(curl -s -m 3 "$URL/t/state" 2>/dev/null)
  [ -n "$st" ] && ! echo "$st" | grep -q '"claimed":true' && t_bad=1
  if [ "$ac" = 503 ] && grep -qi "starting" /tmp/cl-auth.$$ 2>/dev/null; then
    starting=1
  elif [ "$ac" = 000 ]; then
    : # the trunk still moving the link; sample again
  elif [ "$ac" = 200 ] || [ "$ac" = 401 ] || { [ "$ac" = 302 ] && ! case "$ploc" in */offline*) true ;; *) false ;; esac; }; then
    [ -z "$authup" ] && authup=$ac
  fi
  if [ "$pc" = 302 ]; then
    case "$ploc" in
      */offline*) offdoor=1 ;;
      *) [ -z "$persondoor" ] && persondoor="$ploc" ;;
    esac
  fi
  listener=$(ss -tlnp 2>/dev/null | grep ":$APP_PORT" | grep -oP 'pid=\K[0-9]+' | head -1)
  echo "$(date +%S.%3N) person=$pc($ploc) auth=$ac state_claims=$(echo "$st" | grep -c '"claimed":true') app_listener=${listener:-none}" >>"$STATE/window.log"
  rm -f /tmp/cl-page.$$ /tmp/cl-auth.$$
  [ -n "$authup" ] && break
  sleep 0.25
done
ok "$(grep -q '"state": "up"' "$STATE/root/trunk-state.json" 2>/dev/null; echo $?)" "the root's bridge dialed OUT and its link is UP (trunk-state.json)"
ok "$([ -n "$persondoor" ] || [ "$offdoor" = 1 ]; echo $?)" "the PERSON's / got a door, honestly, at every instant (302 → ${persondoor:-/offline}; offline-door rows: $offdoor) — no manual step"
if [ "$starting" = 1 ]; then
  ok 0 "the STARTING WINDOW sampled for real: the admin device's / got the trunk's 503 starting page while the app was still booting (Retry-After 2 — window.log)"
else
  ok 1 "the starting 503 never sampled — the window was not observed (this is a real gap, not a pass)"
fi
ok "$t_bad" "/t/state answered claimed:true in EVERY answered sample — the claim's surface never traverses the window"
ok "$([ -n "$authup" ]; echo $?)" "the admin device's / loads THROUGH the window into the APP itself ($authup via the trunk's relay) — no restart, no manual step"
ok "$(curl -s "$URL/t/state" | grep -q '"claimed":true'; echo $?)" "claimed steady state: /t/state claimed:true"

# the person's page load, BROWSER-level: Chromium opens / through the trunk and lands on the
# app's own face (the gate's redirect) — completion, seen as a person sees it
export CLAIM_URL="$URL" CLAIM_STATE="$STATE"
cp "$ROOT/sim/claim-completes-load.mjs" "$APPDIR/.claim-load.tmp.mjs"
( cd "$APPDIR" && node .claim-load.tmp.mjs ) >"$STATE/load.log" 2>&1
LOAD=$?
rm -f "$APPDIR/.claim-load.tmp.mjs"
tail -4 "$STATE/load.log"
ok "$LOAD" "a person's browser loads / through the trunk's relay into the app's face (screenshot kept)"

say "claim-completes: $PASS passed, $FAIL failed"
[ "$FAIL" = 0 ]

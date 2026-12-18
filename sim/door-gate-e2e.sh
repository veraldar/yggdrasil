#!/usr/bin/env bash
# sim/door-gate-e2e.sh — eval 12-18 (friction dropped_turn:7089): `hub-units.sh release` refuses a release whose
# packed app does not speak the door to the packed brain, and passes one that does; the health check fails on a
# brain that counted an owner send without the door header (so a deploy goes back by itself).
#
#   sim/door-gate-e2e.sh [BRAIN_BIN]        BRAIN_BIN default: root/target/release/yggdrasil (build it first)
#
# Everything lives under a temp dir: a throwaway git tree with the real hub-units.sh, sim/door-gate.py and the mock
# upstream, a cargo stub that "builds" the REAL brain binary, and a tiny stand-in app (server.mjs + .next/server)
# in two flavours — GOOD sends x-ygg-door to the brain like branch/lib/oc.ts does, STALE is the 12-15 app (no
# header). No hub unit, no live port: the gate runs on free ports.
#   1 STALE app  → release exits non-zero, says "door gate failed", the release folder is gone
#   2 GOOD app   → release passes, the id is printed, the release folder holds the packed app and brain
#   3 health     → the brain's counter: 0 → the check passes; a stale app's send (key, no header) → the check
#                  fails; a brain that does not report the field (the release before) → passes
#   4 a real release's app (the newest one carrying x-ygg-door in ~/.local/share/yggdrasil/hub/releases, if
#     any) → door-gate.py green with the real packed app (SKIP when there is none)
# exit 0 = all as expected.
set -uo pipefail
HERE=$(cd "$(dirname "$(readlink -f "$0")")" && pwd)
ROOT=$(cd "$HERE/.." && pwd)
BIN=${1:-$ROOT/root/target/release/yggdrasil}
[ -x "$BIN" ] || { echo "no brain at $BIN (cd root && cargo build --release)"; exit 2; }
SB=$(mktemp -d /tmp/door-gate-e2e.XXXXXX)
BRAIN_PID=""
cleanup() { [ -n "$BRAIN_PID" ] && kill "$BRAIN_PID" 2>/dev/null; chmod -R u+w "$SB" 2>/dev/null; rm -rf "$SB"; }
trap cleanup EXIT
H=$SB/home
export HUB_HOME=$H/hub HUB_CONF=$H/conf HUB_UNITS=$H/units HUB_SIM=$H/sim HUB_BACKUP=$SB/no-backup.sh
mkdir -p "$HUB_HOME/releases" "$HUB_CONF" "$HUB_UNITS" "$HUB_SIM" "$SB/bin"
fails=0
ok() { echo "ok   $*"; }
bad() { echo "FAIL $*"; fails=$((fails + 1)); }

TR=$SB/tree
mkdir -p "$TR/scripts" "$TR/sim" "$TR/root/mock" "$TR/root/extensions/librarian" "$TR/root/cc-live" "$TR/trunk" "$TR/branch/voice" "$TR/branch/public" "$TR/branch/artifacts-builtin"
install -m755 "$ROOT/scripts/hub-units.sh" "$TR/scripts/hub-units.sh"
install -m755 "$ROOT/sim/door-gate.py" "$TR/sim/door-gate.py"
install -m644 "$ROOT/root/mock/mock_upstream.py" "$TR/root/mock/mock_upstream.py"
echo x >"$TR/root/extensions/librarian/a"; echo x >"$TR/root/cc-live/a"; echo x >"$TR/scripts/trunk-report.py"
echo x >"$TR/branch/voice/a.py"; echo x >"$TR/branch/public/a"; echo x >"$TR/branch/artifacts-builtin/a"
# cargo stub: root "builds" the real brain, trunk a stub
cat >"$SB/bin/cargo" <<S
#!/bin/sh
mkdir -p target/release
case \$(basename "\$PWD") in
  root) cp "$BIN" target/release/yggdrasil ;;
  *) printf '#!/bin/sh\n' >target/release/trunk; chmod +x target/release/trunk ;;
esac
S
chmod +x "$SB/bin/cargo"
export PATH="$SB/bin:$PATH"
NODE=${NODE:-$(command -v node)}; export NODE

# the stand-in app: server.mjs + the server code the gate greps. $1 = good | stale
mkapp() {
  local flavour=$1 d=$TR/branch
  rm -rf "$d/.next"
  mkdir -p "$d/.next/standalone/.next/server" "$d/.next/static"
  echo "// server chunk" >"$d/.next/standalone/server.js"
  echo x >"$d/.next/static/a.js"; echo "bid-$flavour" >"$d/.next/BUILD_ID"
  if [ "$flavour" = good ]; then
    # what branch/lib/oc.ts does: the door's secret on every call to the brain
    echo "const HEADER = 'x-ygg-door';" >"$d/.next/standalone/.next/server/chunk.js"
    local hdr="...(process.env.YGG_DOOR_TOKEN ? { 'x-ygg-door': process.env.YGG_DOOR_TOKEN } : {}),"
  else
    echo "// 12-15's app: no door header" >"$d/.next/standalone/.next/server/chunk.js"
    local hdr=""
  fi
  cat >"$d/server.mjs" <<M
import { createServer } from 'node:http';
const brain = process.env.OPENCODE_URL;
createServer(async (req, res) => {
  if (req.url === '/api/build') { res.end('{"ok":true}'); return; }
  const m = req.url.match(/^\/api\/session\/([^/]+)\/messages/);
  if (req.method === 'POST' && m) {
    let b = ''; for await (const c of req) b += c;
    const body = JSON.parse(b);
    const r = await fetch(brain + '/session/' + m[1] + '/message', { method: 'POST',
      headers: { 'content-type': 'application/json', $hdr },
      body: JSON.stringify({ parts: [{ type: 'text', text: body.text }], meta: { key: body.key } }) });
    const j = await r.json();
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ text: (j.parts || []).map((p) => p.text || '').join('') }));
    return;
  }
  res.statusCode = 404; res.end('{}');
}).listen(Number(process.env.PORT), process.env.HOST);
M
  # the app's build stamp, as hub-units.sh's app_input() computes it for a clean tree
  (cd "$TR" && git add -A . >/dev/null 2>&1; git -c user.name=t -c user.email=t@t commit -qam "app $flavour" --allow-empty)
  printf '%s node=%s standalone' "$(git -C "$TR" rev-parse HEAD:branch)" "$("$NODE" -v)" >"$d/.next/APP_INPUT"
}
git init -q "$TR" && git -C "$TR" config user.email t@t && git -C "$TR" config user.name t
printf '.next/\nroot/target/\ntrunk/target/\n' >"$TR/.gitignore"
mkdir -p "$HUB_HOME/state/voice-venv/bin"; echo x >"$HUB_HOME/state/voice-venv/bin/python"

# 1 — the 12-15 incident: a stale app
mkapp stale
t0=$(date +%s)
out=$(bash "$TR/scripts/hub-units.sh" release 2>&1); rc=$?
t1=$(date +%s)
if [ $rc != 0 ] && grep -q "door gate failed" <<<"$out" && grep -q "x-ygg-door" <<<"$out" && [ -z "$(ls "$HUB_HOME/releases")" ]; then
  ok "1 a release with a stale app (no door header) is refused and its folder removed ($((t1 - t0)) s)"
else bad "1 stale app: rc=$rc releases=[$(ls "$HUB_HOME/releases")] $(tail -12 <<<"$out")"; fi
grep -E "^(FAIL|ok  )" <<<"$out" | sed 's/^/       gate: /' | head -14

# 2 — a good app
mkapp good
t0=$(date +%s)
out=$(bash "$TR/scripts/hub-units.sh" release 2>"$SB/rel2.err"); rc=$?
t1=$(date +%s)
id=$(tail -n 1 <<<"$out")
if [ $rc = 0 ] && [[ $id =~ ^[0-9]{8}-[0-9]{4}-[0-9a-f]{8}$ ]] && [ -x "$HUB_HOME/releases/$id/bin/yggdrasil" ] && [ -f "$HUB_HOME/releases/$id/app/server.mjs" ] && grep -q "door gate green" "$SB/rel2.err"; then
  ok "2 a release whose app speaks the door passes, packed brain + app in place ($(grep -o 'door gate green ([0-9]* s)' "$SB/rel2.err"); whole release $((t1 - t0)) s with stub builds)"
else bad "2 good app: rc=$rc out=[$out] $(tail -12 "$SB/rel2.err")"; fi
[ -z "$(find "$HUB_HOME/releases/$id" -name '.next' -path '*cache*' 2>/dev/null)" ] && ok "2b the gate wrote nothing into the release folder" || bad "2b the gate left a cache in the release"

# 3 — the health check's counter, against the real brain from the same binary
secret=gate-$$-door
PORT=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')
mkdir -p "$SB/data" "$SB/work"
env -i HOME="$SB/home" PATH="$PATH" YGG_DOOR_TOKEN=$secret YGG_LISTEN=127.0.0.1:$PORT YGG_DATA_DIR="$SB/data" YGG_PROJECT_DIR="$SB/work" YGG_ROOT_NAME=gate \
  YGG_UPSTREAM_BASE_URL=http://127.0.0.1:1 YGG_UPSTREAM_STYLE=anthropic YGG_UPSTREAM_API_KEY=x YGG_UPSTREAM_MODEL=x "$BIN" >"$SB/brain.log" 2>&1 &
BRAIN_PID=$!
for _ in $(seq 1 40); do curl -sf -m 1 -o /dev/null "http://127.0.0.1:$PORT/root" && break; sleep 0.25; done
eval "$(sed -n '/^door_claims_ok() {/,/^}/p' "$ROOT/scripts/hub-units.sh")"
body=$(curl -sf "http://127.0.0.1:$PORT/root")
door_claims_ok "$body" && ok "3a a fresh brain reports no owner send without the door header: the health check passes" || bad "3a fresh brain: $body"
sid=$(curl -sf -X POST "http://127.0.0.1:$PORT/session" -H "x-ygg-door: $secret" -H 'content-type: application/json' -d '{"title":"probe target"}' | python3 -c 'import json,sys; print(json.load(sys.stdin)["id"])')
# the app's send WITH the door word: still 0
curl -s -o /dev/null -X POST "http://127.0.0.1:$PORT/session/$sid/message?async=1&origin=none" -H "x-ygg-door: $secret" -H 'content-type: application/json' -d '{"parts":[{"type":"text","text":"hello"}],"meta":{"key":"0123456789abcdef0123456789abcdef"}}'
door_claims_ok "$(curl -sf "http://127.0.0.1:$PORT/root")" && ok "3b an owner send WITH the door header leaves the counter at 0" || bad "3b good send was counted"
# the 12-15 app's send: the key, no header
curl -s -o /dev/null -X POST "http://127.0.0.1:$PORT/session/$sid/message?async=1&origin=none" -H 'content-type: application/json' -d '{"parts":[{"type":"text","text":"status?"}],"meta":{"key":"fedcba9876543210fedcba9876543210"}}'
body=$(curl -sf "http://127.0.0.1:$PORT/root")
if ! door_claims_ok "$body" && grep -q 'owner_claims_without_header":1' <<<"$(printf '%s' "$body" | tr -d ' ')"; then ok "3c a send with the key and no door header: the counter is 1 and the health check FAILS (the deploy goes back)"; else bad "3c stale send not counted: $(printf '%s' "$body" | head -c 300)"; fi
grep -q "DOOR-HEADER MISSING (#1)" "$SB/brain.log" && ok "3d …and the brain logged one loud line" || bad "3d no loud line: $(tail -3 "$SB/brain.log")"
door_claims_ok '{"name":"omarchy"}' && ok "3e a brain that does not report the field (the release before this one, on a rollback) is not a failure" || bad "3e older brain"
kill "$BRAIN_PID" 2>/dev/null; BRAIN_PID=""

# 4 — a real packed app, when this host has one
real=""
for r in $(ls -d "$HOME"/.local/share/yggdrasil/hub/releases/*/ 2>/dev/null | sort -r); do
  grep -rqF x-ygg-door "$r/app/.next/server" 2>/dev/null && [ -f "$r/app/server.mjs" ] && { real=${r%/}; break; }
done
if [ -n "$real" ]; then
  if python3 "$ROOT/sim/door-gate.py" --bin "$BIN" --app "$real/app" >"$SB/real.out" 2>&1; then ok "4 the real packed app of $(basename "$real") passes the gate over this brain"; else bad "4 real app: $(tail -8 "$SB/real.out")"; fi
else echo "SKIP 4 no real release with x-ygg-door on this host"; fi

echo; [ $fails = 0 ] && echo "GREEN" || echo "RED: $fails failure(s)"
exit $((fails > 0))

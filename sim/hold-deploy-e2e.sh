#!/usr/bin/env bash
# hold-deploy-e2e.sh — scripts/hub-units.sh refuses `release` and `deploy` for a session the coordinator
# HELD (12-17, root/src/holds.rs), against a FAKE brain (a python http server answering GET /holds).
# Nothing live is touched: HUB_HOME/HUB_CONF/HUB_UNITS/HUB_PREFIX are throwaway, the brain is on a free port.
#   sim/hold-deploy-e2e.sh        exit 0 = all cases pass
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
SCRIPT=$HERE/../scripts/hub-units.sh
T=$(mktemp -d /tmp/hold-deploy-e2e.XXXXXX)
fail=0
PID=""
cleanup() { [ -n "$PID" ] && kill "$PID" 2>/dev/null; rm -rf "$T"; }
trap cleanup EXIT
ok() { echo "ok   $*"; }
bad() { echo "FAIL $*"; fail=1; }

PORT=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')
cat >"$T/brain.py" <<'PY'
import json, sys
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import urlparse, parse_qs
mode = sys.argv[2]
class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        u = urlparse(self.path)
        if u.path != "/holds" or mode == "old":
            self.send_response(404); self.end_headers(); self.wfile.write(b"not found"); return
        sid = (parse_qs(u.query).get("session") or [""])[0]
        d = {"holds": []}
        if sid == "ses_held":
            d.update(held=True, message="HELD by MAIN at 07:33: the owner asked where it is at, not for a release")
        elif sid:
            d["held"] = False
        body = json.dumps(d).encode()
        self.send_response(200); self.send_header("Content-Type", "application/json"); self.end_headers(); self.wfile.write(body)
HTTPServer(("127.0.0.1", int(sys.argv[1])), H).serve_forever()
PY
python3 "$T/brain.py" "$PORT" new &
PID=$!
for _ in $(seq 1 50); do curl -s -m 1 -o /dev/null "http://127.0.0.1:$PORT/holds" && break; sleep 0.1; done

# a clean env: only what the script needs, the rig's own dirs, the fake brain
hub() {
  env -i HOME="$T/home" PATH="$PATH" LANG=C.UTF-8 HUB_HOME="$T/hub" HUB_CONF="$T/conf" HUB_UNITS="$T/units" HUB_PREFIX=holdtest \
    HUB_BRAIN_PORT="${BRAIN_PORT:-$PORT}" "$@"
}
mkdir -p "$T/home" "$T/hub/releases" "$T/conf" "$T/units"

out=$(hub "$SCRIPT" hold-check 2>&1); rc=$?
[ $rc = 0 ] && ok "no session id (the owner's own shell): not held" || bad "owner shell refused: rc=$rc $out"

out=$(hub YGGDRASIL_SESSION_ID=ses_free "$SCRIPT" hold-check 2>&1); rc=$?
[ $rc = 0 ] && ok "a session no hold covers passes" || bad "free session refused: rc=$rc $out"

out=$(hub YGGDRASIL_SESSION_ID=ses_held "$SCRIPT" hold-check 2>&1); rc=$?
if [ $rc != 0 ] && grep -q "HELD by MAIN at 07:33: the owner asked where it is at, not for a release" <<<"$out"; then ok "hold-check refuses a held session with the brain's line"; else bad "held session not refused: rc=$rc $out"; fi

out=$(hub YGGDRASIL_SESSION_ID=ses_held "$SCRIPT" release 2>&1); rc=$?
if [ $rc != 0 ] && grep -q "HELD by MAIN at 07:33" <<<"$out" && ! grep -qi "building\|cargo" <<<"$out"; then ok "release refused before any build"; else bad "release not refused: rc=$rc $out"; fi

out=$(hub YGGDRASIL_SESSION_ID=ses_held "$SCRIPT" deploy 20261217-0000-deadbeef 2>&1); rc=$?
if [ $rc != 0 ] && grep -q "HELD by MAIN at 07:33" <<<"$out" && ! grep -q "no release" <<<"$out"; then ok "deploy refused before anything else"; else bad "deploy not refused: rc=$rc $out"; fi

out=$(hub YGGDRASIL_SESSION_ID=ses_free "$SCRIPT" deploy 20261217-0000-deadbeef 2>&1); rc=$?
if [ $rc != 0 ] && grep -q "no release 20261217-0000-deadbeef" <<<"$out" && ! grep -q HELD <<<"$out"; then ok "an unheld session's deploy gets past the check (stops at the missing release)"; else bad "unheld deploy: rc=$rc $out"; fi

# an older brain (no /holds route) and a brain that is down hold nothing back: a recovery must still run
kill "$PID" 2>/dev/null; wait "$PID" 2>/dev/null
python3 "$T/brain.py" "$PORT" old &
PID=$!
for _ in $(seq 1 50); do curl -s -m 1 -o /dev/null "http://127.0.0.1:$PORT/x" && break; sleep 0.1; done
out=$(hub YGGDRASIL_SESSION_ID=ses_held "$SCRIPT" hold-check 2>&1); rc=$?
[ $rc = 0 ] && ok "a brain without the route holds nothing back" || bad "old brain refused: rc=$rc $out"
kill "$PID" 2>/dev/null; wait "$PID" 2>/dev/null; PID=""
out=$(hub YGGDRASIL_SESSION_ID=ses_held "$SCRIPT" hold-check 2>&1); rc=$?
if [ $rc = 0 ] && grep -q "did not answer the hold check" <<<"$out"; then ok "a brain that is down: warns and goes on"; else bad "down brain: rc=$rc $out"; fi

[ $fail = 0 ] && echo "hold-deploy-e2e: all pass" || echo "hold-deploy-e2e: FAILED"
exit $fail

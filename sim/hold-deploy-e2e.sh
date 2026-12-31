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

# ── 12-18: a release remembers who cut it; whoever deploys it is refused ─────────────────────────────────
mkrel() { mkdir -p "$T/hub/releases/$1/bin"; printf 'id=%s\ncommit=abc\n%s' "$1" "${2:+session=$2$'\n'}" >"$T/hub/releases/$1/BUILD"; }
mkrel rel-held ses_held
out=$(hub YGGDRASIL_SESSION_ID=ses_free "$SCRIPT" deploy rel-held 2>&1); rc=$?
if [ $rc != 0 ] && grep -q "HELD by MAIN at 07:33" <<<"$out" && grep -q "release rel-held was cut by a held session" <<<"$out"; then ok "a sibling deploying the held session's release is refused"; else bad "sibling deploy not refused: rc=$rc $out"; fi
out=$(hub "$SCRIPT" deploy rel-held 2>&1); rc=$?
if [ $rc != 0 ] && grep -q "release rel-held was cut by a held session" <<<"$out"; then ok "…and so is a deploy from a shell with no session at all (the owner's own go lifts the hold, not the shell)"; else bad "sessionless deploy of a held release: rc=$rc $out"; fi
mkrel rel-free ses_free
out=$(hub YGGDRASIL_SESSION_ID=ses_free "$SCRIPT" deploy rel-free 2>&1); rc=$?
if [ $rc != 0 ] && grep -q "has no brain" <<<"$out" && ! grep -q HELD <<<"$out"; then ok "an unheld release deploys past the check (stops at the missing brain binary)"; else bad "unheld release: rc=$rc $out"; fi
mkrel rel-old
out=$(hub "$SCRIPT" deploy rel-old 2>&1); rc=$?
if grep -q "has no brain" <<<"$out" && ! grep -q HELD <<<"$out"; then ok "a release from before the stamp (no session=) is not refused"; else bad "old release: rc=$rc $out"; fi

# what `release` writes into BUILD
mkdir -p "$T/rel-new"; printf 'id=x\n' >"$T/rel-new/BUILD"
hub YGGDRASIL_SESSION_ID=ses_cutter "$SCRIPT" stamp-session "$T/rel-new" >/dev/null 2>&1
grep -qx "session=ses_cutter" "$T/rel-new/BUILD" && ok "release stamps the cutter's session into BUILD" || bad "no session= in BUILD: $(cat "$T/rel-new/BUILD")"
printf 'id=y\n' >"$T/rel-new/BUILD2"; mkdir -p "$T/rel-none"; printf 'id=y\n' >"$T/rel-none/BUILD"
hub "$SCRIPT" stamp-session "$T/rel-none" >/dev/null 2>&1
grep -q "session=" "$T/rel-none/BUILD" && bad "a sessionless cut wrote a session line" || ok "a sessionless cut (owner's shell) stamps nothing"

# a shell that lost its env: the nearest ancestor that carries the id still speaks (sudo, env -i, a subshell)
out=$(YGGDRASIL_SESSION_ID=ses_held bash -c "$(printf 'env -i HOME=%q PATH=%q HUB_HOME=%q HUB_CONF=%q HUB_UNITS=%q HUB_PREFIX=holdtest HUB_BRAIN_PORT=%q %q hold-check; exit $?' "$T/home" "$PATH" "$T/hub" "$T/conf" "$T/units" "$PORT" "$SCRIPT")" 2>&1); rc=$?
if [ $rc != 0 ] && grep -q "HELD by MAIN at 07:33" <<<"$out"; then ok "env stripped by an intermediate: the ancestor's YGGDRASIL_SESSION_ID is found"; else bad "ancestor env not found: rc=$rc $out"; fi

# the brain is down: holds.json + the session files on disk still refuse (a family: the hold is on the parent)
mkdir -p "$T/pv/data/session"
python3 - "$T/pv/data" <<'PY'
import json, sys, time
d = sys.argv[1]
json.dump({"holds": [{"id": "ses_parent", "by": "MAIN", "at": int(time.time() * 1000), "reason": "disk record"}]}, open(d + "/holds.json", "w"))
json.dump({"info": {"id": "ses_kid", "parentID": "ses_parent"}}, open(d + "/session/ses_kid.json", "w"))
json.dump({"info": {"id": "ses_parent"}}, open(d + "/session/ses_parent.json", "w"))
json.dump({"info": {"id": "ses_other"}}, open(d + "/session/ses_other.json", "w"))
PY
DOWN=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')
out=$(BRAIN_PORT=$DOWN hub HUB_PV="$T/pv" YGGDRASIL_SESSION_ID=ses_kid "$SCRIPT" hold-check 2>&1); rc=$?
if [ $rc != 0 ] && grep -q "HELD by MAIN at .*: disk record" <<<"$out"; then ok "brain down: a hold readable on disk still refuses (a child of the held session)"; else bad "disk hold ignored: rc=$rc $out"; fi
out=$(BRAIN_PORT=$DOWN hub HUB_PV="$T/pv" YGGDRASIL_SESSION_ID=ses_other "$SCRIPT" hold-check 2>&1); rc=$?
[ $rc = 0 ] && ok "brain down: an unheld session recovers" || bad "recovery blocked: rc=$rc $out"

# the old script (before any check): not refused by design — it is the aborted TURN that stops it
git -C "$HERE/.." show f9f9294d:scripts/hub-units.sh >"$T/hub-units-old.sh" 2>/dev/null
if [ -s "$T/hub-units-old.sh" ]; then
  out=$(hub YGGDRASIL_SESSION_ID=ses_held bash "$T/hub-units-old.sh" deploy rel-held 2>&1); rc=$?
  if ! grep -q HELD <<<"$out"; then ok "an OLD copy of the script has no check (not refusable): session_hold must end the held turn first (cargo test hold_stops_turn)"; else bad "old copy printed HELD?: $out"; fi
fi

# detach-job.sh keeps the session through systemd-run
if systemctl --user is-system-running >/dev/null 2>&1 || systemctl --user show-environment >/dev/null 2>&1; then
  U=hold-e2e-detach-$$
  YGGDRASIL_SESSION_ID=ses_detached "$HERE/../scripts/detach-job.sh" -o "$T/detached.log" "$U" -- bash -c "echo sid=\$YGGDRASIL_SESSION_ID" >/dev/null 2>&1
  for _ in $(seq 1 50); do grep -q "sid=" "$T/detached.log" 2>/dev/null && break; sleep 0.1; done
  grep -qx "sid=ses_detached" "$T/detached.log" 2>/dev/null && ok "detach-job.sh passes YGGDRASIL_SESSION_ID through systemd-run" || bad "detached job lost the id: $(cat "$T/detached.log" 2>/dev/null)"
  systemctl --user stop "$U.service" >/dev/null 2>&1 || true
else
  echo "skip detach-job (no systemd user manager here)"
fi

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

# ── 12-30: the release plan in front of a deploy (scripts/release-plan.py may-ship): red, unfinished, missing or held = no ──
G() { env -i PATH="$PATH" HOME="$T/home" git -C "$T/repo" -c user.name=t -c user.email=t@t "$@"; }
mkdir -p "$T/repo" "$T/hub/logs"; G init -qb tree-next; G commit -q --allow-empty -m a; G checkout -qb fix/x; G commit -q --allow-empty -m b; G checkout -q tree-next; G merge -q --no-ff -m "Merge fix/x" fix/x
SHA=$(G rev-parse HEAD); D=$T/home/.cache/root-sim/preview/data/release-plan
mkdir -p "$T/hub/releases/rel-plan/bin"; printf 'id=rel-plan\ncommit=%s\n' "$SHA" >"$T/hub/releases/rel-plan/BUILD"
printf '#!/bin/sh\n' >"$T/hub/releases/rel-plan/bin/yggdrasil"; chmod +x "$T/hub/releases/rel-plan/bin/yggdrasil"
: >"$T/hub/logs/deploys.jsonl"; mkdir -p "$D"; echo '{}' >"$D/view.json"
try() { out=$(hub HUB_PLAN_TREE="$T/repo" "$SCRIPT" deploy rel-plan holdtest-voice-agent 2>&1); rc=$?; }
plan() { hub HUB_PLAN_TREE="$T/repo" RELEASE_PLAN_DATA="${D%/release-plan}" RELEASE_PLAN_TREE="$T/repo" python3 -B "$HERE/../scripts/release-plan.py" "$@"; }
try; if [ $rc != 0 ] && grep -q "checks have not started" <<<"$out" && grep -q "nothing was deployed" <<<"$out" && [ ! -e "$T/hub/current" ]; then ok "a release with no checks on record is not deployed"; else bad "no checks: rc=$rc $out"; fi
printf 'ok  cargo 1\nRED tree-e2e 1 rc=1 x\nGATES DONE\n' >"$T/summary"; plan train "$SHA" "$T/summary"
try; if [ $rc != 0 ] && grep -q "tree-e2e 1" <<<"$out" && [ ! -e "$T/hub/current" ]; then ok "a red check stops the deploy, by name"; else bad "red: rc=$rc $out"; fi
printf 'ok  cargo 1\nok  tree-e2e 1\nGATES DONE\n' >"$T/summary"; echo '{"fix/x":{"choice":"hold"}}' >"$D/choices.json"
try; if [ $rc != 0 ] && grep -q "fix/x is on hold by the owner's choice" <<<"$out" && [ ! -e "$T/hub/current" ]; then ok "work on hold stops the release that has it, all green or not"; else bad "hold: rc=$rc $out"; fi
rm "$D/choices.json"; out=$(hub HUB_PLAN_TREE="$T/repo" RELEASE_PLAN_DATA="${D%/release-plan}" RELEASE_PLAN_TREE="$T/repo" python3 -B "$HERE/../scripts/release-plan.py" may-ship "$SHA" 2>&1); rc=$?
[ $rc = 0 ] && ok "all green and nothing held: the same release may go" || bad "green refused: rc=$rc $out"

[ $fail = 0 ] && echo "hold-deploy-e2e: all pass" || echo "hold-deploy-e2e: FAILED"
exit $fail

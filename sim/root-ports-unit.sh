#!/usr/bin/env bash
# Fast, docker-free check that root.sh gives every piece of a root its OWN loopback port, and that the
# trunk's door (bridge.toml upstream = APP_PORT) reaches the APP — never cc-live (the 12-02 ljoolq
# {"error": "not allowed"}: v1.1.0 put cc-live on BRAIN_PORT+2 = 4182 = the default APP_PORT).
#
#   sim/root-ports-unit.sh                     root.sh of this checkout
#   ROOT_SH=… OLD_ROOT_SH=… sim/root-ports-unit.sh
#
# Each case runs in its own network namespace (unshare -rn: its own loopback, so 4180-4194 are free and
# nothing on this machine is touched) with a fake release: stub brain / node app / bifrost-net / enroll
# helper, but the REAL cc_live.py and librarian.py. The nohup supervisor runs them; the case stops them.
#   f  fresh install, default ports: app answers its /api/build on APP_PORT, nine ports all different
#   h  a v1.1.0 install (OLD_ROOT_SH, default `git show v1.1.0:root/install/root.sh`: cc-live on the
#      app's port, the door answers "not allowed"), then a plain re-run of root.sh: healed
#   r  the same 1.1.0 install, healed by `root.sh --rejoin -y` (the owner's morning path)
#   b  fresh install while 4180 and 4182 are busy (another program): ports still all different
#   l  --app-port on a port another program answers: exit 1, says so, no "This computer is a root"
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
if [ -z "${RPU_IN_NS:-}" ]; then
  command -v unshare >/dev/null || { echo "needs unshare (util-linux)"; exit 2; }
  TMPDIR=${TMPDIR:-$HOME/.cache/trunk-v1/tmp/install}; mkdir -p "$TMPDIR"
  W=$(mktemp -d "$TMPDIR/rootports.XXXXXX"); trap 'rm -rf "$W"' EXIT
  cp "${ROOT_SH:-$ROOT/root/install/root.sh}" "$W/root-new.sh"
  if [ -n "${OLD_ROOT_SH:-}" ]; then cp "$OLD_ROOT_SH" "$W/root-old.sh"
  else git -C "$ROOT" show v1.1.0:root/install/root.sh >"$W/root-old.sh" 2>/dev/null || rm -f "$W/root-old.sh"; fi
  fail=0
  for c in ${RPU_CASES:-f h r b l}; do
    RPU_IN_NS=1 RPU_W=$W RPU_ROOT=$ROOT unshare -rn bash "$0" "$c"; rc=$?
    [ $rc = 0 ] || fail=$((fail + rc))
  done
  echo "root-ports-unit: $fail failed"; exit $((fail > 0))
fi

# ------------------------------------------------------------------- inside one namespace: one case
CASE=$1 W=$RPU_W ROOT=$RPU_ROOT
ip link set lo up 2>/dev/null || { echo "FAIL $CASE: no loopback in the namespace"; exit 1; }
C=$W/$CASE; mkdir -p "$C/home"
fail=0; ok() { echo "ok   $CASE: $1"; }; bad() { echo "FAIL $CASE: $1"; fail=$((fail + 1)); }
FOREIGN=()
stop_all() { # every process this case started (by PID: the supervisor first, then anything left under $C)
  local p
  for p in ${FOREIGN[@]+"${FOREIGN[@]}"}; do kill "$p" 2>/dev/null; done
  for d in "$C"/d*; do p=$(cat "$d/run/supervise.pid" 2>/dev/null) && kill "$p" 2>/dev/null; done
  sleep 1
  for p in $(grep -l -a -F "$C/" /proc/[0-9]*/cmdline 2>/dev/null | cut -d/ -f3); do [ "$p" != $$ ] && kill "$p" 2>/dev/null; done
  return 0
}
trap stop_all EXIT

# the fake release (what an unpacked yggdrasil-X-linux-x86_64.tar.gz looks like to root.sh)
rel() { # DEST ROOT_SH — a release tree whose root/install/root.sh is ROOT_SH
  local R=$1
  mkdir -p "$R/bin" "$R/root/install" "$R/root/cc-live" "$R/root/extensions/librarian" "$R/branch/.next"
  echo "yggdrasil 1.1.1-unit" >"$R/RELEASE"
  cp "$2" "$R/root/install/root.sh"
  cp "$ROOT/root/install/model-step.sh" "$R/root/install/"
  cp "$ROOT/root/cc-live/"*.py "$R/root/cc-live/"
  cp "$ROOT/root/extensions/librarian/librarian.py" "$R/root/extensions/librarian/"
  echo "unit-build-$CASE" >"$R/branch/.next/BUILD_ID"; echo '// stub' >"$R/branch/server.mjs"
  cat >"$R/root/install/rootjoin-v1.py" <<'PY'
#!/usr/bin/env python3
# stub enroll helper: "approved" at once
import json, os, sys
d = sys.argv[sys.argv.index("--state") + 1]
json.dump({"root_id": "rt_unitports", "peer_token": "ygp-unit", "trunk_key": "unit-trunk-key"}, open(os.path.join(d, "root.json"), "w"))
os.chmod(os.path.join(d, "root.json"), 0o600)
PY
  cat >"$R/bin/bifrost-net" <<'SH'
#!/bin/sh
case ${1:-} in
  root-key) [ -f "$2" ] || echo rk >"$2"; echo 'public_key = "unit-root-pub"' ;;
  wg-key) [ -f "$2" ] || echo wgpriv >"$2"; echo 'public_key = "unit-wg-pub"' ;;
  dtls-id) [ -f "$2" ] || echo '{}' >"$2"; echo 'fingerprint = "sha-256 AA:BB"' ;;
  bridge|wg) exec sleep 100000 ;;
  *) echo "usage: bifrost-net <cmd>"; exit 2 ;;
esac
SH
  cat >"$R/bin/yggdrasil" <<'PY'
#!/usr/bin/env python3
# stub brain: GET /root → 200 on YGG_LISTEN
import json, os
from http.server import BaseHTTPRequestHandler, HTTPServer
h, p = os.environ["YGG_LISTEN"].rsplit(":", 1)
class H(BaseHTTPRequestHandler):
    def do_GET(self):
        b = json.dumps({"name": os.environ.get("YGG_ROOT_NAME", ""), "brain": True}).encode()
        self.send_response(200); self.send_header("Content-Type", "application/json"); self.end_headers(); self.wfile.write(b)
    def log_message(self, *a): pass
HTTPServer((h, int(p)), H).serve_forever()
PY
  cat >"$R/bin/node" <<'PY'
#!/usr/bin/env python3
# stub app ("node server.mjs"): GET /api/build → {"id": .next/BUILD_ID, "auth": "trunk"}; a taken port → exit 1.
# It binds ~2 s after its start, as node + Next do (python's cc-live is faster: that is how it won 4182).
import json, os, time
time.sleep(2)
from http.server import BaseHTTPRequestHandler, HTTPServer
bid = open(".next/BUILD_ID").read().strip()
class H(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path.startswith("/api/build"):
            b, t = json.dumps({"id": bid, "auth": "trunk"}).encode(), "application/json"
        else:
            b, t = b"<!doctype html><title>app</title>", "text/html"
        self.send_response(200); self.send_header("Content-Type", t); self.end_headers(); self.wfile.write(b)
    def log_message(self, *a): pass
HTTPServer((os.environ.get("HOST", "127.0.0.1"), int(os.environ["PORT"])), H).serve_forever()
PY
  chmod 755 "$R/bin/"* "$R/root/install/rootjoin-v1.py"
}
printf 'YGG_UPSTREAM_BASE_URL=http://127.0.0.1:9\nYGG_UPSTREAM_STYLE=anthropic\nYGG_UPSTREAM_API_KEY=unit\nYGG_UPSTREAM_MODEL=unit\n' >"$C/model.env"
run() { # WHICH(new|old) DIR ARGS… — root.sh of a fake release, bounded, no terminal
  local which=$1 d=$2; shift 2
  [ -d "$C/rel-$which" ] || rel "$C/rel-$which" "$W/root-$which.sh"
  ( cd "$C" && HOME="$C/home" XDG_CONFIG_HOME="$C/home/.config" XDG_DATA_HOME="$C/home/.local/share" YGG_ROOT_APP_WAIT=20 \
      timeout 200 bash "$C/rel-$which/root/install/root.sh" --dir "$d" --trunk http://127.0.0.1:9 --upstream-env "$C/model.env" -y "$@" ) </dev/null
}
cget() { sed -n "s/^$2=//p" "$1/root.conf" | tail -1; }
door() { # PORT — what the trunk's door would get from this port: "app <id>" | "HTTP <code> <body>"
  python3 - "$1" <<'PY'
import json, sys, urllib.request, urllib.error
try:
    r = urllib.request.urlopen("http://127.0.0.1:%s/api/build" % sys.argv[1], timeout=3); b = r.read().decode(); c = r.status
except urllib.error.HTTPError as e: b, c = e.read().decode(), e.code
except Exception as e: print("none %s" % type(e).__name__); sys.exit()
try: d = json.loads(b)
except Exception: d = {}
print("app %s" % d["id"] if c == 200 and isinstance(d, dict) and "id" in d and d.get("auth") == "trunk" else "HTTP %s %s" % (c, b[:60]))
PY
}
door_wait() { local s; for _ in $(seq 25); do s=$(door "$1"); case $s in app*) break ;; esac; sleep 1; done; echo "$s"; }
ports_apart() { # DIR — the nine ports from root.conf + the run scripts, each used once
  local d=$1 b a l c
  b=$(cget "$d" BRAIN_PORT) a=$(sed -n 's/^PORT=//p' "$d/app.env") br=$(cget "$d" BRIDGE_PORT)
  l=$(sed -n 's/.*--port \([0-9]*\).*/\1/p' "$d/bin/run-librarian") c=$(sed -n 's/.*--port \([0-9]*\).*/\1/p' "$d/bin/run-cclive")
  [ -n "$b" ] && [ -n "$a" ] && [ -n "$br" ] && [ -n "$l" ] && [ -n "$c" ] || { echo "missing a port: brain=$b app=$a bridge=$br lib=$l cclive=$c"; return 1; }
  local all="$b $a $l $c $br $((br+1)) $((br+2)) $((br+3)) $((br+4))"
  [ "$(printf '%s\n' $all | sort -u | wc -l)" = 9 ] || { echo "shared: brain=$b app=$a librarian=$l cc-live=$c bridge=$br-$((br+4))"; return 1; }
  # the brain's own lines point at the same librarian / cc-live the run scripts start
  grep -qx "YGG_EXTENSIONS=librarian=http://127.0.0.1:$l" "$d/brain.env" && grep -qx "YGG_HARNESS_HELPER=http://127.0.0.1:$c" "$d/brain.env" &&
    grep -qx "CC_LIVE_URL=http://127.0.0.1:$c" "$d/app.env" && grep -qx "upstream = \"127.0.0.1:$a\"" "$d/bridge.toml" ||
    { echo "brain.env / app.env / bridge.toml disagree with the run scripts (librarian $l, cc-live $c, app $a)"; return 1; }
  echo "brain=$b app=$a librarian=$l cc-live=$c bridge=$br-$((br+4))"
}
fresh_ok() { # LOG RC DIR LABEL
  local s p; p=$(sed -n 's/^PORT=//p' "$3/app.env")
  s=$(door_wait "$p")
  if [ "$2" = 0 ] && [ "$s" = "app unit-build-$CASE" ] && pa=$(ports_apart "$3"); then ok "$4 (rc 0, door :$p → $s; $pa)"
  else bad "$4 (rc $2, door :$p → $s; $(ports_apart "$3")) — log: $(tail -3 "$1" | tr '\n' ' ')"; fi
}
old_broken() { # DIR — precondition: the 1.1.0 layout really is broken (cc-live answers the app's port)
  local p s; p=$(cget "$1" APP_PORT); s=$(door "$p")
  for _ in $(seq 10); do case $s in *'not allowed'*) break ;; esac; sleep 1; s=$(door "$p"); done
  case $s in *'not allowed'*) ok "precondition: the v1.1.0 install's door :$p answers cc-live's $s" ;; *) bad "precondition: the v1.1.0 install's door :$p answers '$s', not cc-live's 'not allowed'" ;; esac
}
foreign() { # PORT — another program on PORT that answers 401 {"error": "not allowed"}
  python3 -c '
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer
class H(BaseHTTPRequestHandler):
    def do_GET(self):
        b = b"{\"error\": \"not allowed\"}"; self.send_response(401); self.end_headers(); self.wfile.write(b)
    def log_message(self, *a): pass
HTTPServer(("127.0.0.1", int(sys.argv[1])), H).serve_forever()' "$1" "$C/foreign" >/dev/null 2>&1 &
  FOREIGN+=($!)
  for _ in $(seq 30); do curl -s -o /dev/null "http://127.0.0.1:$1/" && return 0; sleep 0.1; done
}

case $CASE in
  f)
    run new "$C/d1" >"$C/f.log" 2>&1; rc=$?
    fresh_ok "$C/f.log" "$rc" "$C/d1" "fresh install, default ports: the door reaches the app"
    [ -n "$(cget "$C/d1" LIB_PORT)" ] && [ -n "$(cget "$C/d1" CCLIVE_PORT)" ] && ok "root.conf keeps LIB_PORT and CCLIVE_PORT" || bad "root.conf has no LIB_PORT / CCLIVE_PORT"
    grep -q "app     http://127.0.0.1:.*/api/build → 200" "$C/f.log" && ok "health names the app's own /api/build" || bad "health line missing: $(grep -a 'app ' "$C/f.log" | tail -1)"
    run new "$C/d1" >"$C/f2.log" 2>&1; rc=$?
    a1=$(md5sum <"$C/d1/root.conf")
    [ $rc = 0 ] && grep -q 'already joined' "$C/f2.log" && ! grep -q 'ports: one per piece' "$C/f2.log" && [ "$(door "$(cget "$C/d1" APP_PORT)")" = "app unit-build-$CASE" ] &&
      ok "a re-run keeps every port (no move, door still the app)" || bad "re-run (rc $rc): $(grep -a 'ports:' "$C/f2.log")"
    ;;
  h|r)
    [ -f "$W/root-old.sh" ] || { echo "skip $CASE: no v1.1.0 root.sh (set OLD_ROOT_SH)"; exit 0; }
    run old "$C/d1" >"$C/old.log" 2>&1
    [ "$(cget "$C/d1" APP_PORT)" = 4182 ] || bad "the v1.1.0 install took APP_PORT $(cget "$C/d1" APP_PORT), not 4182"
    old_broken "$C/d1"
    if [ "$CASE" = h ]; then run new "$C/d1" >"$C/heal.log" 2>&1; rc=$?; what="a plain re-run"
    else run new "$C/d1" --rejoin >"$C/heal.log" 2>&1; rc=$?; what="--rejoin -y"; fi
    fresh_ok "$C/heal.log" "$rc" "$C/d1" "v1.1.0 root healed by $what: the door reaches the app"
    [ "$(cget "$C/d1" APP_PORT)" = 4182 ] && ok "the app keeps its port 4182" || bad "the app moved to $(cget "$C/d1" APP_PORT)"
    grep -q 'ports: one per piece.*moved: .*cc-live' "$C/heal.log" && ok "says what moved: $(grep -a 'ports: one per piece' "$C/heal.log" | grep -o 'moved: [^)]*')" || bad "no 'ports: … moved' line"
    cl=$(cget "$C/d1" CCLIVE_PORT); s=$(curl -s -m 3 "http://127.0.0.1:$cl/" 2>/dev/null)
    case $s in *'not allowed'*) ok "cc-live runs on its own port :$cl" ;; *) bad "cc-live does not answer on :$cl ($s)" ;; esac
    ;;
  b)
    foreign 4180; foreign 4182
    run new "$C/d1" >"$C/b.log" 2>&1; rc=$?
    fresh_ok "$C/b.log" "$rc" "$C/d1" "fresh install with 4180 + 4182 busy: the door reaches the app"
    ;;
  l)
    foreign 4182
    run new "$C/d1" --app-port 4182 >"$C/l.log" 2>&1; rc=$?
    if [ $rc = 1 ] && grep -q "something else answers on the app's port 127.0.0.1:4182 (HTTP 401" "$C/l.log" && ! grep -q 'This computer is a root of your tree' "$C/l.log"; then
      ok "another program on --app-port: exit 1, '$(grep -a -o "something else answers[^(]*" "$C/l.log")…', no success banner"
    else bad "another program on --app-port: rc $rc — $(grep -a -e 'app ' -e 'This computer' "$C/l.log" | tr '\n' ' ')"; fi
    ;;
esac
exit $fail

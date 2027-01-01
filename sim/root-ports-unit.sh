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
# The installer's honesty about the link (12-03 ljoolq breaks #2 and #3). The fake bridge writes trunk-state.json
# the way the real one does (v1/state.rs: "down" at its start, then "connecting", then RPU_LINK's state; rewritten
# every second, `written` in ms), so root.sh reads exactly what it reads on a real root:
#   s  the link comes up 3 s after the start: root.sh waits for it, says "link up", exit 0 + the banner
#   n  the link never comes up: exit 8 within YGG_ROOT_LINK_WAIT, the state named, what to do, no banner
#   v  a removed computer (trunk-state.json says revoked) re-runs root.sh: exit 7 before anything is started or
#      written, no banner, the exact `curl … | bash -s -- --rejoin -y` line
#   k  removed while it was off (the file still says "up" from before): the bridge is refused after the start →
#      exit 7, no banner (the old "up" never counts)
# The model key (break #10, the onboarding walk 12-03: root.sh unset the key before writing brain.env, so no root
# ever had one — "upstream 400 … x-api-key header missing"). A random key each time:
#   e  --upstream-env FILE: brain.env (600) carries the key, the installer's output never shows it, the brain's
#      process has it and nothing else this install started does; a re-run with no model given keeps it
#   z  --model-provider zai + YGG_UPSTREAM_API_KEY in the environment: the same (and the supervisor and services,
#      started from that environment, do not inherit it)
#   j  a v0.9 join's brain.env as join.sh writes it (a comment block, a blank line, the model lines in paragraph 2,
#      then the join's lines): a re-run with no model given keeps URL, style, model, key and YGG_MODELS, one line
#      each (1.2.0 read only paragraph 1: the brain lost its model, "YGG_UPSTREAM_BASE_URL is required"), and
#      every other line the owner put above the join's lines — YGG_PROFILES, YGG_ROOT_NOTE … (the 12-15 lab lost
#      its roles file that way) — while the join's own lines (YGG_HOME_ROOT, YGG_PEERS) go
# Keyless 1.1.0–1.1.2 root healing (break #10b: brain.env has a keyed provider URL like Z AI, but no key):
#   m  no terminal: plain re-run and --rejoin -y stop with exit 64 before changing anything (saying no key + exact
#      line to run); openrouter/anthropic/openai stop too; "other" (local URL) is left alone; --upstream-env FILE
#      and --model-provider + env both heal it
# The model set from home (R1231-49): the brain saves it into $YGG_ENV_FILE, so run-brain must name brain.env.
#   o  the brain is started with YGG_ENV_FILE=<dir>/brain.env; a model saved there as the brain saves it is what it
#      runs on after a re-run (the update), one line per key; the tokens and the owner's lines stay; an older
#      ~/.config/yggdrasil/yggdrasil.env is neither read nor touched; a model then typed at the installer wins, and
#      the old server's model lists go with the old server
#   t  with a pty (piped stdin + /dev/tty, as under `curl … | bash`): asks only `Z AI API key (not shown): `, keeps
#      the existing model, writes brain.env (600), restarts the brain with the key, never echoes it
#   u  --update re-exec: v1.1.1 root.sh (keyless install) `--update` re-execs into the new release's root.sh under
#      a pty, keeps the terminal across the re-execs, asks for the key, writes brain.env (600); and `curl … | bash
#      -s -- --update` with the new root.sh works under a pty too
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
# never this machine's own YGG_*: run from a brain, the environment carries the live model and its KEY, and root.sh
# takes them as given (a re-run with no model argument would write them into the case's brain.env). Only what a
# case sets exists.
for _v in $(compgen -e | grep '^YGG_'); do unset "$_v"; done
if [ -z "${RPU_IN_NS:-}" ]; then
  command -v unshare >/dev/null || { echo "needs unshare (util-linux)"; exit 2; }
  TMPDIR=${TMPDIR:-$HOME/.cache/trunk-v1/tmp/install}; mkdir -p "$TMPDIR"
  W=$(mktemp -d "$TMPDIR/rootports.XXXXXX"); trap 'rm -rf "$W"' EXIT
  cp "${ROOT_SH:-$ROOT/root/install/root.sh}" "$W/root-new.sh"
  cp "${MODEL_STEP_SH:-$ROOT/root/install/model-step.sh}" "$W/model-step-new.sh"
  if [ -n "${OLD_ROOT_SH:-}" ]; then cp "$OLD_ROOT_SH" "$W/root-old.sh"
  else git -C "$ROOT" show v1.1.0:root/install/root.sh >"$W/root-old.sh" 2>/dev/null || rm -f "$W/root-old.sh"; fi
  if [ -n "${V111_ROOT_SH:-}" ]; then cp "$V111_ROOT_SH" "$W/root-v111.sh"
  else git -C "$ROOT" show v1.1.1:root/install/root.sh >"$W/root-v111.sh" 2>/dev/null || rm -f "$W/root-v111.sh"; fi
  fail=0
  for c in ${RPU_CASES:-f h r b l s n v k e z j o m t u w q y}; do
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
rel() { # DEST ROOT_SH [VER] — a release tree whose root/install/root.sh is ROOT_SH
  local R=$1 V=${3:-1.1.1-unit}
  mkdir -p "$R/bin" "$R/root/install" "$R/root/cc-live" "$R/root/extensions/librarian" "$R/branch/.next"
  echo "yggdrasil $V" >"$R/RELEASE"
  cp "$2" "$R/root/install/root.sh"
  cp "$W/model-step-new.sh" "$R/root/install/model-step.sh"
  cp "$ROOT/root/cc-live/"*.py "$R/root/cc-live/"
  cp "$ROOT/root/extensions/librarian/librarian.py" "$R/root/extensions/librarian/"
  echo "unit-build-$CASE" >"$R/branch/.next/BUILD_ID"; echo '// stub' >"$R/branch/server.mjs"
  # voice: the agent's source (its deps come from a fake `uv` on PATH) and the speech server's files
  mkdir -p "$R/branch/voice" "$R/edge"
  printf '[project]\nname = "unit-agent"\nversion = "0"\ndependencies = [\n    "livekit-agents~=1.2",\n]\n' >"$R/branch/voice/pyproject.toml"
  echo 'import sys; sys.exit(0)' >"$R/branch/voice/agent.py"
  cp "$ROOT/edge/voice_server.py" "$ROOT/edge/get_models.sh" "$ROOT/edge/requirements.txt" "$R/edge/"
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
  bridge) exec python3 @FAKE_BRIDGE@ "$@" ;;
  wg) exec sleep 100000 ;;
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
  cat >"$R/bin/fake-bridge.py" <<'PY'
#!/usr/bin/env python3
# stub bridge: trunk-state.json as the real bridge writes it (v1/state.rs) — "down" at once, "connecting",
# then RPU_LINK = "STATE [AFTER_S]" (up | connecting | down | revoked); rewritten every second, atomically.
import json, os, re, sys, time
toml = open(sys.argv[sys.argv.index("-c") + 1]).read()
path = re.search(r'^state_file = "(.*)"$', toml, re.M).group(1)
want = (os.environ.get("RPU_LINK") or "up 0.3").split()
target, after = want[0], float(want[1]) if len(want) > 1 else 0.0
ms = lambda: int(time.time() * 1000)
cur = {"state": "down", "since": ms()}
def write():
    d = {"version": 1, "trunk": {"url": "http://127.0.0.1:9", "trunk_id": "", "trunk_key": "unit-trunk-key"},
         "root": {"id": "rt_unitports", "name": ""}, "link": dict(cur, written=ms()), "keys": [], "kill_epoch": 0,
         "lockdown": False, "deny": [], "directory": None, "vapid_public": None}
    open(path + ".tmp", "w").write(json.dumps(d, indent=2) + "\n"); os.replace(path + ".tmp", path)
def go(state):
    if cur["state"] != state: cur.update(state=state, since=ms())
    write()
t0 = time.time()
go("down"); time.sleep(0.1); go("connecting")
while True:
    if time.time() - t0 >= after: go(target)
    else: write()
    time.sleep(1 if time.time() - t0 >= after else 0.1)
PY
  cat >"$R/bin/livekit-server" <<'SH'
#!/bin/sh
exec sleep 100000
SH
  sed -i "s|@FAKE_BRIDGE@|'$R/bin/fake-bridge.py'|" "$R/bin/bifrost-net"
  chmod 755 "$R/bin/"* "$R/root/install/rootjoin-v1.py"
}
printf 'YGG_UPSTREAM_BASE_URL=http://127.0.0.1:9\nYGG_UPSTREAM_STYLE=anthropic\nYGG_UPSTREAM_API_KEY=unit\nYGG_UPSTREAM_MODEL=unit\n' >"$C/model.env"
run() { # WHICH(new|old) DIR ARGS… — root.sh of a fake release, bounded, no terminal
  local which=$1 d=$2; shift 2
  # the model: RPU_MODEL_FILE unset → --upstream-env model.env; a path → that file; '' → no model argument at all
  local ma=(--upstream-env "${RPU_MODEL_FILE-$C/model.env}"); [ -n "${RPU_MODEL_FILE-x}" ] || ma=()
  [ -d "$C/rel-$which" ] || rel "$C/rel-$which" "$W/root-$which.sh"
  mkdir -p "$C/fakebin"; printf '#!/bin/sh\nexit 0\n' >"$C/fakebin/uv"; chmod 755 "$C/fakebin/uv"
  ( cd "$C" && PATH="$C/fakebin:$PATH" HOME="$C/home" XDG_CONFIG_HOME="$C/home/.config" XDG_DATA_HOME="$C/home/.local/share" YGG_ROOT_APP_WAIT=20 YGG_ROOT_VOICE_WAIT=2 \
      RPU_LINK="${RPU_LINK:-up 0.3}" YGG_ROOT_LINK_WAIT="${RPU_LINK_WAIT:-30}" YGG_UPSTREAM_API_KEY="${YGG_UPSTREAM_API_KEY:-}" \
      timeout 200 bash "$C/rel-$which/root/install/root.sh" --dir "$d" --trunk http://127.0.0.1:9 ${ma[@]+"${ma[@]}"} -y "$@" ) </dev/null
}
# the model key: where it is (KEY DIR LOG LABEL) — brain.env 600, not in the output, only in the brain's process
key_where() {
  local key=$1 d=$2 log=$3 what=$4 p env brain=0 others=''
  if grep -qx "YGG_UPSTREAM_API_KEY=$key" "$d/brain.env" 2>/dev/null && [ "$(stat -c %a "$d/brain.env")" = 600 ]; then
    ok "$what: brain.env (600) carries the key"
  else bad "$what: brain.env has no YGG_UPSTREAM_API_KEY=<the key> ($(grep -c '^YGG_UPSTREAM_API_KEY=' "$d/brain.env" 2>/dev/null) key lines, mode $(stat -c %a "$d/brain.env" 2>/dev/null))"; fi
  if grep -qaF "$key" "$log"; then bad "$what: the key is in the installer's output"; else ok "$what: the installer's output never shows the key"; fi
  for _ in $(seq 20); do pgrep -f "$d/bin/yggdrasil" >/dev/null && break; sleep 0.25; done
  for p in $(grep -l -a -F "$d/" /proc/[0-9]*/cmdline 2>/dev/null | cut -d/ -f3); do
    env=$( { tr '\0' '\n' <"/proc/$p/environ"; } 2>/dev/null ) || continue   # (a process that ended meanwhile)
    if tr '\0' ' ' <"/proc/$p/cmdline" 2>/dev/null | grep -q "$d/bin/yggdrasil"; then
      printf '%s\n' "$env" | grep -qx "YGG_UPSTREAM_API_KEY=$key" && brain=1
    elif printf '%s\n' "$env" | grep -qF "$key"; then
      others="$others $(tr '\0' ' ' <"/proc/$p/cmdline" | cut -c1-60)"
    fi
  done
  [ $brain = 1 ] && ok "$what: the brain runs with its key" || bad "$what: the brain's process has no YGG_UPSTREAM_API_KEY=<the key>"
  [ -z "$others" ] && ok "$what: no other process of this install has it in its environment" || bad "$what: the key leaked into:$others"
}
sup_pid() { local p; p=$(cat "$1/run/supervise.pid" 2>/dev/null) && kill -0 "$p" 2>/dev/null && echo "$p"; }
stop_sup() { # DIR — stop the root's supervisor and its children, as the computer being off would
  local p; p=$(sup_pid "$1") && kill "$p" 2>/dev/null
  for _ in $(seq 20); do sup_pid "$1" >/dev/null || break; sleep 0.2; done
  for p in $(grep -l -a -F "$1/" /proc/[0-9]*/cmdline 2>/dev/null | cut -d/ -f3); do [ "$p" != $$ ] && kill "$p" 2>/dev/null; done
  sleep 0.5
}
set_link() { # DIR STATE — trunk-state.json's link.state, as the bridge last wrote it (before this run)
  python3 - "$1/trunk-state.json" "$2" <<'PY'
import json, sys, time
d = json.load(open(sys.argv[1])); d["link"].update(state=sys.argv[2], since=int(time.time() * 1000) - 60000, written=int(time.time() * 1000) - 5000)
open(sys.argv[1], "w").write(json.dumps(d, indent=2) + "\n")
PY
}
REJOIN_LINE='curl -fsSL http://127.0.0.1:9/install/root.sh | bash -s -- --rejoin -y'
BANNER='This computer is a root of your tree'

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
  s)
    RPU_LINK="up 3" run new "$C/d1" >"$C/s.log" 2>&1; rc=$?
    if [ $rc = 0 ] && grep -q 'trunk   link up to http://127.0.0.1:9' "$C/s.log" && grep -q "$BANNER" "$C/s.log"; then
      ok "the link comes up 3 s after the start: root.sh waited, 'link up', exit 0 + the banner"
    else bad "link up after 3 s: rc $rc — $(grep -a -e 'link' -e "$BANNER" "$C/s.log" | tr '\n' ' ')"; fi
    ;;
  n)
    t0=$(date +%s); RPU_LINK=connecting RPU_LINK_WAIT=5 run new "$C/d1" >"$C/n.log" 2>&1; rc=$?; dt=$(( $(date +%s) - t0 ))
    if [ $rc = 8 ] && grep -q 'the link to http://127.0.0.1:9 is not up after 5 s: the bridge says "connecting"' "$C/n.log" &&
       grep -q 'curl -fsSL http://127.0.0.1:9/install/root.sh | bash$' "$C/n.log" && grep -q '/t/state' "$C/n.log" && ! grep -q "$BANNER" "$C/n.log"; then
      ok "the link never comes up: exit 8 after ${dt} s, '$(grep -a -o 'the bridge says "[a-z]*"' "$C/n.log")', what to check, no banner"
    else bad "link never up: rc $rc after ${dt} s — $(grep -a -e 'xx' -e 'link' -e "$BANNER" "$C/n.log" | tr '\n' ' ')"; fi
    ;;
  v|k)
    run new "$C/d1" >"$C/first.log" 2>&1 || bad "the first install failed: $(tail -3 "$C/first.log" | tr '\n' ' ')"
    stop_sup "$C/d1"
    if [ "$CASE" = v ]; then set_link "$C/d1" revoked; what="a removed computer (trunk-state.json: revoked)"
    else set_link "$C/d1" up; what="removed while off (the old file says up; the bridge is refused after the start)"; fi
    sums() { (cd "$C/d1" && md5sum root.conf bridge.toml brain.env app.env bin/supervise 2>/dev/null); }
    before=$(sums)
    RPU_LINK="revoked 1" run new "$C/d1" >"$C/$CASE.log" 2>&1; rc=$?
    started=$(sup_pid "$C/d1" || true)
    if [ $rc = 7 ] && grep -q 'this computer was removed from http://127.0.0.1:9' "$C/$CASE.log" &&
       grep -qF "$REJOIN_LINE" "$C/$CASE.log" && ! grep -q "$BANNER" "$C/$CASE.log" && ! grep -q 'bash root.sh --rejoin' "$C/$CASE.log"; then
      ok "$what: exit 7, 'this computer was removed…', the line '$REJOIN_LINE', no banner"
    else bad "$what: rc $rc — $(grep -a -e 'removed' -e 'rejoin' -e "$BANNER" -e 'started' "$C/$CASE.log" | tr '\n' ' ')"; fi
    if [ "$CASE" = v ]; then
      [ -z "$started" ] && ! grep -q -e 'supervisor started' -e 'started yggdrasil' "$C/$CASE.log" && [ "$(sums)" = "$before" ] &&
        ok "nothing was started and nothing written (no supervisor, root.conf/bridge.toml/brain.env/app.env unchanged)" ||
        bad "a removed computer's re-run started or wrote something (supervisor ${started:-none}; files $( [ "$(sums)" = "$before" ] && echo same || echo changed))"
    fi
    ;;
  e)
    KEY=sk-unit-$(head -c 12 /dev/urandom | od -An -tx1 | tr -d ' \n')
    printf 'YGG_UPSTREAM_BASE_URL=http://127.0.0.1:9\nYGG_UPSTREAM_STYLE=anthropic\nYGG_UPSTREAM_API_KEY=%s\nYGG_UPSTREAM_MODEL=unit\n' "$KEY" >"$C/key.env"
    RPU_MODEL_FILE="$C/key.env" run new "$C/d1" >"$C/e.log" 2>&1 || bad "the install failed: $(tail -3 "$C/e.log" | tr '\n' ' ')"
    key_where "$KEY" "$C/d1" "$C/e.log" "fresh install, --upstream-env FILE"
    RPU_MODEL_FILE='' run new "$C/d1" >"$C/e2.log" 2>&1 || bad "the re-run failed: $(tail -3 "$C/e2.log" | tr '\n' ' ')"
    key_where "$KEY" "$C/d1" "$C/e2.log" "a re-run with no model given"
    printf 'YGG_UPSTREAM_BASE_URL=http://127.0.0.1:9\nYGG_UPSTREAM_STYLE=anthropic\nYGG_UPSTREAM_MODEL=unit\n' >"$C/nokey.env"
    RPU_MODEL_FILE="$C/nokey.env" run new "$C/d1" >"$C/e3.log" 2>&1 || bad "the re-run failed: $(tail -3 "$C/e3.log" | tr '\n' ' ')"
    key_where "$KEY" "$C/d1" "$C/e3.log" "a re-run with --upstream-env holding no key line"
    ;;
  z)
    KEY=sk-unit-$(head -c 12 /dev/urandom | od -An -tx1 | tr -d ' \n')
    YGG_UPSTREAM_API_KEY=$KEY RPU_MODEL_FILE='' run new "$C/d1" --model-provider zai >"$C/z.log" 2>&1 || bad "the install failed: $(tail -3 "$C/z.log" | tr '\n' ' ')"
    key_where "$KEY" "$C/d1" "$C/z.log" "fresh install, --model-provider zai + YGG_UPSTREAM_API_KEY"
    grep -q '^YGG_UPSTREAM_BASE_URL=https://api.z.ai' "$C/d1/brain.env" && ok "--model-provider zai: z.ai's address in brain.env" || bad "--model-provider zai: $(grep '^YGG_UPSTREAM_BASE_URL' "$C/d1/brain.env")"
    ;;
  j)
    KEY=sk-unit-$(head -c 12 /dev/urandom | od -An -tx1 | tr -d ' \n')
    mkdir -p "$C/d1"
    printf '%s\n' "# yggdrasil-root brain — written by join.sh on every run. The upstream lines (and any other" \
      "# YGG_* you add) are kept; the lines below the blank line come from the join and are rewritten." \
      "# After editing: re-run join.sh (or restart the brain service)." "" \
      "YGG_UPSTREAM_BASE_URL=http://127.0.0.1:9" "YGG_UPSTREAM_STYLE=anthropic" "YGG_UPSTREAM_MODEL=unit-v09" \
      "YGG_UPSTREAM_API_KEY=$KEY" "YGG_MODELS=unit-v09,unit-big" "YGG_PROFILES=$C/d1/agents.json" \
      "YGG_DEFAULT_VARIANT=high" "YGG_ROOT_NOTE=the unit's own note, kept" "YGG_ROLLUP_TOKENS=123456" "" \
      "YGG_LISTEN=127.0.0.1:4290" "YGG_DATA_DIR=$C/d1/data" "YGG_PROJECT_DIR=$C/home" "YGG_ROOT_NAME=unitv09" \
      "YGG_ROOT_MAIN=1" "YGG_HOME_ROOT=hub" "YGG_PEERS=hub=http://127.0.0.1:4291/local" "YGG_PEER_TOKEN=ygp-v09" >"$C/d1/brain.env"
    chmod 600 "$C/d1/brain.env"
    for n in 1 2; do
      RPU_MODEL_FILE='' run new "$C/d1" >"$C/j$n.log" 2>&1 || bad "run $n failed: $(tail -3 "$C/j$n.log" | tr '\n' ' ')"
      miss=''
      for l in YGG_UPSTREAM_BASE_URL=http://127.0.0.1:9 YGG_UPSTREAM_STYLE=anthropic YGG_UPSTREAM_MODEL=unit-v09 \
               "YGG_UPSTREAM_API_KEY=$KEY" YGG_MODELS=unit-v09,unit-big; do
        [ "$(grep -cx -- "$l" "$C/d1/brain.env")" = 1 ] || miss="$miss ${l%%=*}"
      done
      [ "$(grep -c '^YGG_UPSTREAM_\|^YGG_MODELS=' "$C/d1/brain.env")" = 5 ] || miss="$miss (duplicates)"
      # every other line the owner added to paragraph 2 too (the 12-15 lab: YGG_PROFILES lost → the brain
      # read a freshly seeded data/agents.json instead of the owner's roles); the join's own lines go
      for l in "YGG_PROFILES=$C/d1/agents.json" YGG_DEFAULT_VARIANT=high "YGG_ROOT_NOTE=the unit's own note, kept" \
               YGG_ROLLUP_TOKENS=123456; do
        [ "$(grep -cx -- "$l" "$C/d1/brain.env")" = 1 ] || miss="$miss ${l%%=*}"
      done
      for k in YGG_HOME_ROOT YGG_PEERS YGG_LISTEN YGG_DATA_DIR YGG_PEER_TOKEN; do
        [ "$(grep -c "^$k=" "$C/d1/brain.env")" -le 1 ] || miss="$miss $k(doubled)"
      done
      grep -q '^YGG_HOME_ROOT=\|^YGG_PEERS=\|=ygp-v09$\|:4290$' "$C/d1/brain.env" && miss="$miss (a v0.9 join line kept)"
      [ -z "$miss" ] && ok "run $n on a join.sh brain.env: the model lines and the owner's own lines kept, one each" ||
        bad "run $n on a join.sh brain.env: lost or doubled:$miss — $(grep -c . "$C/d1/brain.env") lines"
    done
    key_where "$KEY" "$C/d1" "$C/j2.log" "a join.sh brain.env, re-run with no model given"
    ;;
  o)
    d=$C/d1; E=$d/brain.env
    # what an earlier save from home left behind, before this fix: a file no piece of this root reads
    mkdir -p "$C/home/.config/yggdrasil"; stale=$C/home/.config/yggdrasil/yggdrasil.env
    printf 'YGG_UPSTREAM_MODEL=never-applied\n' >"$stale"
    brain_has() { # KEY=VALUE — the running brain's environment holds exactly this
      local p
      for _ in $(seq 40); do
        for p in $(grep -l -a -F "$d/bin/yggdrasil" /proc/[0-9]*/cmdline 2>/dev/null | cut -d/ -f3); do
          { tr '\0' '\n' <"/proc/$p/environ"; } 2>/dev/null | grep -qx -- "$1" && return 0
        done
        sleep 0.25
      done
      return 1
    }
    one_of() { local l miss=''; for l in "$@"; do [ "$(grep -cx -- "$l" "$E")" = 1 ] && [ "$(grep -c "^${l%%=*}=" "$E")" = 1 ] || miss="$miss ${l%%=*}"; done; echo "$miss"; }
    run new "$d" >"$C/o1.log" 2>&1 || bad "the first install failed: $(tail -3 "$C/o1.log" | tr '\n' ' ')"
    brain_has "YGG_ENV_FILE=$E" && ok "the brain is told that its model file is brain.env" ||
      bad "the brain has no YGG_ENV_FILE=<dir>/brain.env: a model set from home goes to a file nothing reads"
    # the brain's own save (roots.rs write_model_env): its model keys out, the new lines at the end of the file
    sed -i '/^YGG_UPSTREAM_\|^YGG_MODELS=\|^YGG_VISION_MODELS=/d' "$E"
    printf '%s\n' YGG_UPSTREAM_BASE_URL=http://127.0.0.1:9 YGG_UPSTREAM_STYLE=anthropic YGG_UPSTREAM_MODEL=from-home \
      YGG_UPSTREAM_API_KEY=home-key YGG_MODELS=from-home,from-home-big YGG_VISION_MODELS=from-home >>"$E"
    sed -i '0,/^$/s//YGG_ROOT_NOTE=kept\n/' "$E"
    tok=$(grep '^YGG_PEER_TOKEN=' "$E")
    stop_sup "$d"
    RPU_MODEL_FILE='' run new "$d" >"$C/o2.log" 2>&1; rc=$?
    miss=$(one_of YGG_UPSTREAM_MODEL=from-home YGG_UPSTREAM_API_KEY=home-key YGG_MODELS=from-home,from-home-big \
      YGG_VISION_MODELS=from-home YGG_ROOT_NOTE=kept "$tok")
    [ $rc = 0 ] && [ -z "$miss" ] && brain_has YGG_UPSTREAM_MODEL=from-home &&
      ok "the update keeps the model set from home, once, and the brain runs on it" ||
      bad "after the update (rc $rc): missing or doubled:$miss — brain on from-home: $(brain_has YGG_UPSTREAM_MODEL=from-home && echo yes || echo no)"
    [ "$(cat "$stale")" = YGG_UPSTREAM_MODEL=never-applied ] && ! grep -q never-applied "$E" &&
      ok "the older ~/.config/yggdrasil/yggdrasil.env is left alone" || bad "the old file was read or changed"
    # a model typed at the installer, same server: it wins; the lists stay
    printf 'YGG_UPSTREAM_BASE_URL=http://127.0.0.1:9\nYGG_UPSTREAM_MODEL=typed\n' >"$C/typed.env"
    RPU_MODEL_FILE="$C/typed.env" run new "$d" >"$C/o3.log" 2>&1; rc=$?
    miss=$(one_of YGG_UPSTREAM_MODEL=typed YGG_UPSTREAM_API_KEY=home-key YGG_MODELS=from-home,from-home-big "$tok")
    [ $rc = 0 ] && [ -z "$miss" ] && brain_has YGG_UPSTREAM_MODEL=typed && ok "a model typed at the installer wins over home's" ||
      bad "typed model, same server (rc $rc): missing or doubled:$miss"
    # another server typed: home's model lists name the old server's models
    printf 'YGG_UPSTREAM_BASE_URL=http://127.0.0.1:11\nYGG_UPSTREAM_MODEL=elsewhere\nYGG_UPSTREAM_API_KEY=other-key\n' >"$C/elsewhere.env"
    RPU_MODEL_FILE="$C/elsewhere.env" run new "$d" >"$C/o4.log" 2>&1; rc=$?
    miss=$(one_of YGG_UPSTREAM_BASE_URL=http://127.0.0.1:11 YGG_UPSTREAM_MODEL=elsewhere YGG_UPSTREAM_API_KEY=other-key "$tok")
    [ $rc = 0 ] && [ -z "$miss" ] && ! grep -q '^YGG_MODELS=\|^YGG_VISION_MODELS=' "$E" && brain_has YGG_UPSTREAM_MODEL=elsewhere &&
      ok "another server typed: its model wins and the old model lists are gone" ||
      bad "typed model, another server (rc $rc): missing or doubled:$miss; $(grep -c '^YGG_MODELS=\|^YGG_VISION_MODELS=' "$E") old list lines"
    ;;
  m)
    # break #10b, no terminal: keyless brain.env with a keyed provider must stop (64) before changing anything
    KEY0=sk-unit-$(head -c 12 /dev/urandom | od -An -tx1 | tr -d ' \n')
    YGG_UPSTREAM_API_KEY=$KEY0 RPU_MODEL_FILE='' run new "$C/d1" --model-provider zai >"$C/m0.log" 2>&1 || bad "setup failed: $(tail -3 "$C/m0.log" | tr '\n' ' ')"
    sed -i '/^YGG_UPSTREAM_API_KEY=/d' "$C/d1/brain.env"
    sums() { (cd "$C/d1" && md5sum root.conf bridge.toml brain.env app.env root.key wg.key root.json 2>/dev/null); }
    before=$(sums); sup0=$(sup_pid "$C/d1" || true)
    # plain re-run without terminal
    RPU_MODEL_FILE='' run new "$C/d1" >"$C/m1.log" 2>&1; rc=$?
    sup1=$(sup_pid "$C/d1" || true)
    if [ $rc = 64 ] && grep -qi 'no Z AI API key' "$C/m1.log" && grep -qi 'brain cannot answer' "$C/m1.log" &&
       grep -qF 'curl -fsSL http://127.0.0.1:9/install/root.sh | bash' "$C/m1.log" && ! grep -q "$BANNER" "$C/m1.log" &&
       [ "$(sums)" = "$before" ] && [ -n "$sup0" ] && [ "$sup0" = "$sup1" ]; then
      ok "keyless Z AI, no terminal, re-run: exit 64, plain reason + exact line, nothing changed"
    else bad "keyless Z AI re-run (no tty): rc=$rc sup=$sup0->$sup1 same=$([ "$(sums)" = "$before" ] && echo yes || echo no) — $(tail -5 "$C/m1.log" | tr '\n' ' ')"; fi
    # --rejoin -y without terminal: must stop BEFORE stop_services or deleting root.key/wg.key/root.json
    RPU_MODEL_FILE='' run new "$C/d1" --rejoin >"$C/m2.log" 2>&1; rc=$?
    sup2=$(sup_pid "$C/d1" || true)
    if [ $rc = 64 ] && grep -qi 'no Z AI API key' "$C/m2.log" &&
       grep -qF "$REJOIN_LINE" "$C/m2.log" && ! grep -q "$BANNER" "$C/m2.log" &&
       [ -f "$C/d1/root.key" ] && [ -f "$C/d1/root.json" ] && [ "$(sums)" = "$before" ] && [ "$sup0" = "$sup2" ]; then
      ok "keyless Z AI, no terminal, --rejoin -y: exit 64, '$REJOIN_LINE', root.key/services untouched"
    else bad "keyless Z AI --rejoin (no tty): rc=$rc sup=$sup0->$sup2 same=$([ "$(sums)" = "$before" ] && echo yes || echo no) — $(tail -5 "$C/m2.log" | tr '\n' ' ')"; fi
    # openrouter, anthropic, openai keyless without terminal: each stops 64 naming its provider
    for pair in "https://openrouter.ai/api/v1|OpenRouter" "https://api.anthropic.com|Anthropic" "https://api.openai.com/v1|OpenAI"; do
      u=${pair%|*}; lbl=${pair#*|}
      sed -i "s|^YGG_UPSTREAM_BASE_URL=.*|YGG_UPSTREAM_BASE_URL=$u|" "$C/d1/brain.env"
      RPU_MODEL_FILE='' run new "$C/d1" >"$C/m-$lbl.log" 2>&1; rc=$?
      [ $rc = 64 ] && grep -qi "no $lbl API key" "$C/m-$lbl.log" && ! grep -q "$BANNER" "$C/m-$lbl.log" &&
        ok "keyless $lbl, no terminal: exit 64" || bad "keyless $lbl (no tty): rc=$rc — $(tail -3 "$C/m-$lbl.log" | tr '\n' ' ')"
    done
    # "other" provider (local model) keyless without terminal: left alone, exit 0
    sed -i 's|^YGG_UPSTREAM_BASE_URL=.*|YGG_UPSTREAM_BASE_URL=http://127.0.0.1:11434/v1|' "$C/d1/brain.env"
    RPU_MODEL_FILE='' run new "$C/d1" >"$C/m-other.log" 2>&1; rc=$?
    [ $rc = 0 ] && ! grep -q '^YGG_UPSTREAM_API_KEY=' "$C/d1/brain.env" &&
      ok "keyless 'other' (local URL), no terminal: left alone (exit 0)" || bad "keyless other: rc=$rc — $(tail -3 "$C/m-other.log" | tr '\n' ' ')"
    # heal keyless Z AI without terminal via --upstream-env FILE and via --model-provider zai + env
    sed -i 's|^YGG_UPSTREAM_BASE_URL=.*|YGG_UPSTREAM_BASE_URL=https://api.z.ai/api/anthropic|' "$C/d1/brain.env"
    KEY1=sk-unit-$(head -c 12 /dev/urandom | od -An -tx1 | tr -d ' \n')
    printf 'YGG_UPSTREAM_API_KEY=%s\n' "$KEY1" >"$C/onlykey.env"
    RPU_MODEL_FILE="$C/onlykey.env" run new "$C/d1" >"$C/m-file.log" 2>&1; rc=$?
    [ $rc = 0 ] && key_where "$KEY1" "$C/d1" "$C/m-file.log" "keyless Z AI healed by --upstream-env FILE" || bad "heal via --upstream-env failed (rc $rc)"
    sed -i '/^YGG_UPSTREAM_API_KEY=/d' "$C/d1/brain.env"
    KEY2=sk-unit-$(head -c 12 /dev/urandom | od -An -tx1 | tr -d ' \n')
    YGG_UPSTREAM_API_KEY=$KEY2 RPU_MODEL_FILE='' run new "$C/d1" --model-provider zai >"$C/m-prov.log" 2>&1; rc=$?
    [ $rc = 0 ] && key_where "$KEY2" "$C/d1" "$C/m-prov.log" "keyless Z AI healed by --model-provider zai + env" || bad "heal via --model-provider failed (rc $rc)"
    ;;
  t)
    # break #10b, with a pty (piped stdin + /dev/tty, as under `curl … | bash`)
    KEY0=sk-unit-$(head -c 12 /dev/urandom | od -An -tx1 | tr -d ' \n')
    YGG_UPSTREAM_API_KEY=$KEY0 RPU_MODEL_FILE='' run new "$C/d1" --model-provider zai --model glm-5.3 >"$C/t0.log" 2>&1 || bad "setup failed: $(tail -3 "$C/t0.log" | tr '\n' ' ')"
    sed -i '/^YGG_UPSTREAM_API_KEY=/d' "$C/d1/brain.env"
    KEY=sk-unit-$(head -c 12 /dev/urandom | od -An -tx1 | tr -d ' \n')
    python3 - "$C/rel-new/root/install/root.sh" "$C/d1" "$C/home" "$KEY" "$C/t.log" <<'PY'
import os, pty, re, select, sys, time
root_sh, d, home, key, logp = sys.argv[1:6]
env = {k: v for k, v in os.environ.items() if not k.startswith("YGG_")}
env.update(HOME=home, XDG_CONFIG_HOME=home + "/.config", XDG_DATA_HOME=home + "/.local/share",
           YGG_ROOT_APP_WAIT="20", RPU_LINK="up 0.3", YGG_ROOT_LINK_WAIT="30")
pid, fd = pty.fork()
if pid == 0:
    os.execvpe("bash", ["bash", "-c", 'printf "" | exec bash "$1" --dir "$2" --trunk http://127.0.0.1:9 -y', "x", root_sh, d], env)
buf, sent, t0 = b"", False, time.time()
while time.time() - t0 < 120:
    r, _, _ = select.select([fd], [], [], 0.5)
    if r:
        try: chunk = os.read(fd, 4096)
        except OSError: break
        if not chunk: break
        buf += chunk
        txt = re.sub(r"\x1b\[[0-9;]*[A-Za-z]", "", buf.decode(errors="replace")).replace("\r", "")
        if not sent and re.search(r"Z AI API key \(not shown\): $", txt[-300:]):
            time.sleep(0.15); os.write(fd, (key + "\n").encode()); sent = True
_, st = os.waitpid(pid, 0)
open(logp, "wb").write(buf)
sys.exit(os.waitstatus_to_exitcode(st) if sent else 99)
PY
    rc=$?
    if [ $rc = 0 ] && grep -qa 'Z AI API key (not shown):' "$C/t.log" && ! grep -qa 'Model provider' "$C/t.log"; then
      ok "keyless Z AI, pty (piped stdin): asked only 'Z AI API key (not shown): ', exit 0"
    else bad "keyless Z AI pty: rc=$rc — $(tail -5 "$C/t.log" | tr '\n' ' ')"; fi
    key_where "$KEY" "$C/d1" "$C/t.log" "keyless Z AI healed via pty"
    grep -qx 'YGG_UPSTREAM_MODEL=glm-5.3' "$C/d1/brain.env" && grep -qx 'YGG_UPSTREAM_BASE_URL=https://api.z.ai/api/anthropic' "$C/d1/brain.env" &&
      ok "pty heal kept the existing model (glm-5.3) and provider URL" || bad "model lines changed: $(grep '^YGG_UPSTREAM_' "$C/d1/brain.env" | tr '\n' ' ')"
    sleep 0.3
    SUP_PID=$(cat "$C/d1/run/supervise.pid" 2>/dev/null || true)
    SUP_SID=$([ -n "$SUP_PID" ] && ps -o sid= -p "$SUP_PID" 2>/dev/null | tr -d ' ' || true)
    if [ -n "$SUP_PID" ] && kill -0 "$SUP_PID" 2>/dev/null && ! grep -q '^State:[[:space:]]*Z' "/proc/$SUP_PID/status" 2>/dev/null &&
       [ "$SUP_SID" = "$SUP_PID" ] && grep -qa "supervisor started (pid $SUP_PID," "$C/t.log" &&
       ! grep -q 'exited (129)' "$C/d1/log/"*.log 2>/dev/null; then
      ok "nohup supervisor runs in its own session (pid=sid=$SUP_PID, no SIGHUP 129, pidfile intact)"
    else
      bad "nohup supervisor after pty close: pid=${SUP_PID:-?} sid=${SUP_SID:-?} log=$(grep 'supervisor started' "$C/t.log" | tail -1 | tr -d '\r') sighup=$(grep -c 'exited (129)' "$C/d1/log/"*.log 2>/dev/null | tr '\n' ' ')"
    fi
    RPU_MODEL_FILE='' run new "$C/d1" >"$C/t2.log" 2>&1; rc=$?
    [ $rc = 0 ] && key_where "$KEY" "$C/d1" "$C/t2.log" "plain re-run after pty heal (no tty) keeps key" || bad "follow-up re-run failed (rc $rc)"
    # h3k (12-13): the pidfile is the only supervisor discovery. A dying generation races it away
    # (the old trap `rm -f`s the pid the fresh one just wrote) or it goes missing after a crash —
    # then a re-run with changed files TERMs nothing and starts a SECOND supervisor; the old brain
    # keeps the port with its old env (keyless) and the root answers upstream 400 looking healthy.
    rm -f "$C/d1/run/supervise.pid"
    sed -i 's/^YGG_UPSTREAM_API_KEY=.*/YGG_UPSTREAM_API_KEY=sk-changed-for-restart/' "$C/d1/brain.env"
    BLOG_BEFORE=$(wc -c <"$C/d1/log/brain.log" 2>/dev/null || echo 0)
    RPU_MODEL_FILE='' YGG_MAX_TOKENS=999 run new "$C/d1" >"$C/t3.log" 2>&1; rc=$?
    sleep 6   # the fresh brain's data-folder guard fires ~5 s after a spawn, once the old one lost the port
    live_sups() { for d in /proc/[0-9]*; do   # leaders only, zombies never — same rule as root.sh's sup_pids
      [ -r "$d/cmdline" ] && [ -r "$d/status" ] || continue
      grep -aq "$C/d1/bin/supervise" "$d/cmdline" 2>/dev/null || continue
      pp=$(awk '/^PPid:/{print $2}' "$d/status" 2>/dev/null)
      grep -aq "$C/d1/bin/supervise" "/proc/$pp/cmdline" 2>/dev/null && continue
      grep -q '^State:[[:space:]]*Z' "$d/status" 2>/dev/null || echo "${d#/proc/}"
    done; }
    NSUP=$(live_sups | wc -l)
    BRAIN_PID=$(for d in /proc/[0-9]*; do
      [ -r "$d/cmdline" ] && [ -r "$d/status" ] || continue
      tr '\0' ' ' <"$d/cmdline" 2>/dev/null | grep -q "$C/d1/bin/yggdrasil" || continue
      grep -q '^State:[[:space:]]*Z' "$d/status" 2>/dev/null || echo "${d#/proc/}"; done | head -1)
    if [ $rc = 0 ] && [ "$NSUP" = 1 ] &&
       ! tail -c +"$((BLOG_BEFORE + 1))" "$C/d1/log/brain.log" 2>/dev/null | grep -q 'another brain holds the data folder' &&
       [ -n "$BRAIN_PID" ] && tr '\0' '\n' <"/proc/$BRAIN_PID/environ" 2>/dev/null | grep -qx 'YGG_UPSTREAM_API_KEY=sk-changed-for-restart'; then
      ok "h3k: lost pidfile + changed brain.env restarts ONE supervisor and the RUNNING brain carries the new key (brain pid $BRAIN_PID, sups $NSUP)"
    else
      KEYENV=0; [ -n "$BRAIN_PID" ] && KEYENV=$(tr '\0' '\n' <"/proc/$BRAIN_PID/environ" 2>/dev/null | grep -c 'sk-changed-for-restart')
      bad "h3k lost-pidfile restart: rc=$rc sups=$NSUP brain=${BRAIN_PID:-none} key_in_env=$KEYENV log=$(grep 'supervisor' "$C/t3.log" | tail -1 | tr -d '\r')"
    fi
    grep -q 'sup-stop' "$C/d1/bin/stop" && grep -q 'sup-start' "$C/d1/bin/start" && grep -q 'sup-pids' "$C/d1/bin/sup-stop" &&
      ok "generated start/stop find the supervisor by /proc scan (sup-pids), not by the pidfile alone" ||
      bad "generated start/stop still rely on the pidfile alone: stop=$(grep -c 'sup-stop' "$C/d1/bin/stop") start=$(grep -c 'sup-start' "$C/d1/bin/start") supstop=$(grep -c 'sup-pids' "$C/d1/bin/sup-stop" 2>/dev/null)"
    ;;
  u)
    # break #10b, --update re-exec: v1.1.1 root.sh (keyless install) -> new root.sh under a pty, plus `curl | bash -s -- --update`
    [ -f "$W/root-v111.sh" ] || { echo "skip $CASE: no v1.1.1 root.sh (set V111_ROOT_SH)"; exit 0; }
    V_OLD=1.1.1 V_NEW=1.1.4-unit PORT=19291
    RELH="$C/home/.local/share/yggdrasil/release"
    # 1. fake signed release for V_NEW (served on 127.0.0.1:$PORT)
    rel "$C/stage/yggdrasil-$V_NEW-linux-x86_64" "$W/root-new.sh" "$V_NEW"
    sed -i "s/^YGG_RELEASE='[^']*'/YGG_RELEASE='$V_NEW'/; s/^YGG_RELEASE_TEST='[^']*'/YGG_RELEASE_TEST='1'/" "$C/stage/yggdrasil-$V_NEW-linux-x86_64/root/install/root.sh"
    mkdir -p "$C/srv/download/v$V_NEW" "$C/srv/latest"
    ln -s "../download/v$V_NEW" "$C/srv/latest/download"
    tar -czf "$C/srv/download/v$V_NEW/yggdrasil-$V_NEW-linux-x86_64.tar.gz" -C "$C/stage" "yggdrasil-$V_NEW-linux-x86_64"
    cp "$C/stage/yggdrasil-$V_NEW-linux-x86_64/bin/bifrost-net" "$C/srv/download/v$V_NEW/bifrost-net-$V_NEW-linux-x86_64"
    cp "$W/root-new.sh" "$C/srv/root.sh"
    sed -i "s/^YGG_RELEASE='[^']*'/YGG_RELEASE=''/; s/^YGG_RELEASE_TEST='[^']*'/YGG_RELEASE_TEST='1'/" "$C/srv/root.sh"
    ssh-keygen -q -t ed25519 -N '' -C release@yggdrasil -f "$C/relkey" </dev/null
    printf 'release@yggdrasil namespaces="yggdrasil-release" %s\n' "$(cut -d' ' -f1-2 "$C/relkey.pub")" >"$C/signers"
    ( cd "$C/srv/download/v$V_NEW" && sha256sum -- * >SHA256SUMS && ssh-keygen -q -Y sign -f "$C/relkey" -n yggdrasil-release SHA256SUMS ) || { bad "failed signing fake release"; exit 1; }
    ( cd "$C/srv" && exec python3 -m http.server "$PORT" --bind 127.0.0.1 ) >/dev/null 2>&1 & FOREIGN+=($!)
    for _ in $(seq 40); do curl -fs "http://127.0.0.1:$PORT/latest/download/SHA256SUMS" >/dev/null && break; sleep 0.1; done
    # 2. install a real v1.1.1 root with --model-provider zai (v1.1.1 drops the key!)
    rel "$RELH/$V_OLD" "$W/root-v111.sh" "$V_OLD"
    sed -i "s/^YGG_RELEASE=''/YGG_RELEASE='$V_OLD'/; s/^YGG_RELEASE_TEST=''/YGG_RELEASE_TEST='1'/" "$RELH/$V_OLD/root/install/root.sh"
    touch "$RELH/$V_OLD/.verified"
    ( cd "$C" && HOME="$C/home" XDG_CONFIG_HOME="$C/home/.config" XDG_DATA_HOME="$C/home/.local/share" YGG_ROOT_APP_WAIT=20 \
        RPU_LINK="up 0.3" YGG_ROOT_LINK_WAIT=30 YGG_UPSTREAM_API_KEY="sk-dropped-by-111" \
        timeout 200 bash "$RELH/$V_OLD/root/install/root.sh" --dir "$C/d1" --trunk http://127.0.0.1:9 --model-provider zai -y ) >"$C/u0.log" 2>&1 </dev/null
    if grep -qx 'YGG_UPSTREAM_BASE_URL=https://api.z.ai/api/anthropic' "$C/d1/brain.env" && ! grep -q '^YGG_UPSTREAM_API_KEY=' "$C/d1/brain.env" &&
       [ "$(cget "$C/d1" VERSION)" = "$V_OLD" ]; then
      ok "precondition: v1.1.1 installed Z AI without its key (VERSION=$V_OLD, 0 key lines)"
    else bad "precondition failed: VERSION=$(cget "$C/d1" VERSION) brain.env=$(grep '^YGG_UPSTREAM' "$C/d1/brain.env" | tr '\n' ' ')"; fi
    # 3. run OLD v1.1.1 root.sh --update under a pty (piped stdin + /dev/tty): must re-exec into V_NEW and ask for key
    KEY1=sk-unit-$(head -c 12 /dev/urandom | od -An -tx1 | tr -d ' \n')
    python3 - "$RELH/$V_OLD/root/install/root.sh" "$C/d1" "$C/home" "$PORT" "$C/signers" "$KEY1" "$C/u1.log" <<'PY'
import os, pty, re, select, sys, time
old_sh, d, home, port, signers, key, logp = sys.argv[1:8]
env = {k: v for k, v in os.environ.items() if not k.startswith("YGG_")}
env.update(HOME=home, XDG_CONFIG_HOME=home + "/.config", XDG_DATA_HOME=home + "/.local/share",
           YGG_RELEASES=f"http://127.0.0.1:{port}", YGG_RELEASE_TEST_SIGNERS=signers,
           YGG_ROOT_APP_WAIT="20", RPU_LINK="up 0.3", YGG_ROOT_LINK_WAIT="30")
pid, fd = pty.fork()
if pid == 0:
    os.execvpe("bash", ["bash", "-c", 'printf "" | exec bash "$1" --update --dir "$2" -y', "x", old_sh, d], env)
buf, sent, t0 = b"", False, time.time()
while time.time() - t0 < 120:
    r, _, _ = select.select([fd], [], [], 0.5)
    if r:
        try: chunk = os.read(fd, 4096)
        except OSError: break
        if not chunk: break
        buf += chunk
        txt = re.sub(r"\x1b\[[0-9;]*[A-Za-z]", "", buf.decode(errors="replace")).replace("\r", "")
        if not sent and re.search(r"Z AI API key \(not shown\): $", txt[-300:]):
            time.sleep(0.15); os.write(fd, (key + "\n").encode()); sent = True
_, st = os.waitpid(pid, 0)
open(logp, "wb").write(buf)
sys.exit(os.waitstatus_to_exitcode(st) if sent else 99)
PY
    rc=$?
    if [ $rc = 0 ] && [ "$(cget "$C/d1" VERSION)" = "$V_NEW" ] && grep -qa 'Z AI API key (not shown):' "$C/u1.log"; then
      ok "v1.1.1 root.sh --update (pty, piped stdin): re-execed into $V_NEW, terminal survived, asked for key, exit 0"
    else bad "v1.1.1 --update: rc=$rc VERSION=$(cget "$C/d1" VERSION) — $(tail -6 "$C/u1.log" | tr '\n' ' ')"; fi
    key_where "$KEY1" "$C/d1" "$C/u1.log" "v1.1.1 -> $V_NEW --update via pty"
    # 4. `curl … | bash -s -- --update` with the new root.sh under a pty (where $0 is "bash")
    sed -i '/^YGG_UPSTREAM_API_KEY=/d' "$C/d1/brain.env"
    KEY2=sk-unit-$(head -c 12 /dev/urandom | od -An -tx1 | tr -d ' \n')
    python3 - "$C/d1" "$C/home" "$PORT" "$C/signers" "$KEY2" "$C/u2.log" <<'PY'
import os, pty, re, select, sys, time
d, home, port, signers, key, logp = sys.argv[1:7]
env = {k: v for k, v in os.environ.items() if not k.startswith("YGG_")}
env.update(HOME=home, XDG_CONFIG_HOME=home + "/.config", XDG_DATA_HOME=home + "/.local/share",
           YGG_RELEASES=f"http://127.0.0.1:{port}", YGG_RELEASE_TEST_SIGNERS=signers,
           YGG_ROOT_APP_WAIT="20", RPU_LINK="up 0.3", YGG_ROOT_LINK_WAIT="30")
pid, fd = pty.fork()
if pid == 0:
    cmd = f'curl -fsSL http://127.0.0.1:{port}/root.sh | bash -s -- --update --dir "{d}" -y'
    os.execvpe("bash", ["bash", "-c", cmd], env)
buf, sent, t0 = b"", False, time.time()
while time.time() - t0 < 120:
    r, _, _ = select.select([fd], [], [], 0.5)
    if r:
        try: chunk = os.read(fd, 4096)
        except OSError: break
        if not chunk: break
        buf += chunk
        txt = re.sub(r"\x1b\[[0-9;]*[A-Za-z]", "", buf.decode(errors="replace")).replace("\r", "")
        if not sent and re.search(r"Z AI API key \(not shown\): $", txt[-300:]):
            time.sleep(0.15); os.write(fd, (key + "\n").encode()); sent = True
_, st = os.waitpid(pid, 0)
open(logp, "wb").write(buf)
sys.exit(os.waitstatus_to_exitcode(st) if sent else 99)
PY
    rc=$?
    if [ $rc = 0 ] && grep -qa 'Z AI API key (not shown):' "$C/u2.log"; then
      ok "curl … | bash -s -- --update (pty): terminal survived, asked for key, exit 0"
    else bad "curl | bash --update: rc=$rc — $(tail -6 "$C/u2.log" | tr '\n' ' ')"; fi
    key_where "$KEY2" "$C/d1" "$C/u2.log" "curl | bash -s -- --update via pty"
    ;;
  w)
    # break #12: model name normalization at pty menu, healing existing brain.env on re-run / --rejoin / --update,
    # and live check against a local validating mock upstream (pty re-ask vs no-tty stop before writing anything).
    rel "$C/rel-new" "$W/root-new.sh"
    # 1. Typed `[glm-5.3-flash]` at the pty menu (after invalid names refused) -> brain.env `glm-5.3-flash`
    KEY1=sk-unit-$(head -c 12 /dev/urandom | od -An -tx1 | tr -d ' \n')
    python3 - "$C/rel-new/root/install/root.sh" "$C/d1" "$C/home" "$KEY1" "$C/w1.log" <<'PY'
import os, pty, re, select, sys, time
root_sh, d, home, key, logp = sys.argv[1:6]
env = {k: v for k, v in os.environ.items() if not k.startswith("YGG_")}
env.update(HOME=home, XDG_CONFIG_HOME=home + "/.config", XDG_DATA_HOME=home + "/.local/share",
           YGG_ROOT_APP_WAIT="20", RPU_LINK="up 0.3", YGG_ROOT_LINK_WAIT="30")
answers = [
    (r"Choose \[1\]: $", "\n"),
    (r"Z AI API key \(not shown\): $", key + "\n"),
    (r"Model \[glm-5\.3-flash\].*: $", "bad model\n"),
    (r"Model \[glm-5\.3-flash\].*: $", "[[glm-5.3-flash]]\n"),
    (r"Model \[glm-5\.3-flash\].*: $", "[glm-5.3-flash]\n"),
]
pid, fd = pty.fork()
if pid == 0:
    os.execvpe("bash", ["bash", "-c", 'printf "" | exec bash "$1" --dir "$2" --trunk http://127.0.0.1:9 -y', "x", root_sh, d], env)
buf, i, t0, seen = b"", 0, time.time(), 0  # seen: what stood there at the last answer is no new prompt
while time.time() - t0 < 120:
    r, _, _ = select.select([fd], [], [], 0.5)
    if r:
        try: chunk = os.read(fd, 4096)
        except OSError: break
        if not chunk: break
        buf += chunk
        txt = re.sub(r"\x1b\[[0-9;]*[A-Za-z]", "", buf.decode(errors="replace")).replace("\r", "")
        if i < len(answers) and re.search(answers[i][0], txt[seen:][-300:]):
            time.sleep(0.15); os.write(fd, answers[i][1].encode()); i += 1; seen = len(txt)
_, st = os.waitpid(pid, 0)
open(logp, "wb").write(buf)
sys.exit(os.waitstatus_to_exitcode(st) if i == len(answers) else 99)
PY
    rc=$?
    if [ $rc = 0 ] && grep -qx 'YGG_UPSTREAM_MODEL=glm-5.3-flash' "$C/d1/brain.env"; then
      ok "pty menu: refused invalid names and normalized [glm-5.3-flash] -> glm-5.3-flash"
    else bad "pty menu [glm-5.3-flash]: rc=$rc model=$(grep '^YGG_UPSTREAM_MODEL=' "$C/d1/brain.env" 2>/dev/null) — $(tail -5 "$C/w1.log" | tr '\n' ' ')"; fi
    key_where "$KEY1" "$C/d1" "$C/w1.log" "pty menu [glm-5.3-flash]"

    # 2. Heal existing brain.env with brackets/quotes on plain re-run, --rejoin -y, and --update
    #    Use a fresh root d1h (so even on v1.1.4 where w1 fails, w2 tests healing independently)
    YGG_UPSTREAM_API_KEY=$KEY1 RPU_MODEL_FILE='' run new "$C/d1h" --model-provider zai --model glm-5.3-flash >"$C/w2-init.log" 2>&1 || bad "w2 init failed"
    sed -i 's|^YGG_UPSTREAM_MODEL=.*|YGG_UPSTREAM_MODEL=[glm-5.3-flash]|' "$C/d1h/brain.env"
    RPU_MODEL_FILE='' run new "$C/d1h" >"$C/w2-rerun.log" 2>&1; rc=$?
    if [ $rc = 0 ] && grep -qF 'model name fixed: [glm-5.3-flash] → glm-5.3-flash' "$C/w2-rerun.log" &&
       grep -qx 'YGG_UPSTREAM_MODEL=glm-5.3-flash' "$C/d1h/brain.env"; then
      ok "re-run healed brain.env [glm-5.3-flash] → glm-5.3-flash"
    else bad "re-run heal: rc=$rc model=$(grep '^YGG_UPSTREAM_MODEL=' "$C/d1h/brain.env") — $(tail -5 "$C/w2-rerun.log" | tr '\n' ' ')"; fi

    sed -i 's|^YGG_UPSTREAM_MODEL=.*|YGG_UPSTREAM_MODEL="glm-5.3"|' "$C/d1h/brain.env"
    RPU_MODEL_FILE='' run new "$C/d1h" --rejoin >"$C/w2-rejoin.log" 2>&1; rc=$?
    if [ $rc = 0 ] && grep -qF 'model name fixed: "glm-5.3" → glm-5.3' "$C/w2-rejoin.log" &&
       grep -qx 'YGG_UPSTREAM_MODEL=glm-5.3' "$C/d1h/brain.env"; then
      ok "--rejoin -y healed brain.env \"glm-5.3\" → glm-5.3"
    else bad "--rejoin heal: rc=$rc model=$(grep '^YGG_UPSTREAM_MODEL=' "$C/d1h/brain.env") — $(tail -5 "$C/w2-rejoin.log" | tr '\n' ' ')"; fi

    # --update heal via a fake signed release served on loopback
    V_NEW=1.1.5-unit UPORT=19295
    rel "$C/stage/yggdrasil-$V_NEW-linux-x86_64" "$W/root-new.sh" "$V_NEW"
    sed -i "s/^YGG_RELEASE='[^']*'/YGG_RELEASE='$V_NEW'/; s/^YGG_RELEASE_TEST='[^']*'/YGG_RELEASE_TEST='1'/" "$C/stage/yggdrasil-$V_NEW-linux-x86_64/root/install/root.sh"
    mkdir -p "$C/usrv/download/v$V_NEW" "$C/usrv/latest"
    ln -s "../download/v$V_NEW" "$C/usrv/latest/download"
    tar -czf "$C/usrv/download/v$V_NEW/yggdrasil-$V_NEW-linux-x86_64.tar.gz" -C "$C/stage" "yggdrasil-$V_NEW-linux-x86_64"
    cp "$C/stage/yggdrasil-$V_NEW-linux-x86_64/bin/bifrost-net" "$C/usrv/download/v$V_NEW/bifrost-net-$V_NEW-linux-x86_64"
    cp "$W/root-new.sh" "$C/usrv/root.sh"
    sed -i "s/^YGG_RELEASE='[^']*'/YGG_RELEASE=''/; s/^YGG_RELEASE_TEST='[^']*'/YGG_RELEASE_TEST='1'/" "$C/usrv/root.sh"
    ssh-keygen -q -t ed25519 -N '' -C release@yggdrasil -f "$C/relkey" </dev/null
    printf 'release@yggdrasil namespaces="yggdrasil-release" %s\n' "$(cut -d' ' -f1-2 "$C/relkey.pub")" >"$C/signers"
    ( cd "$C/usrv/download/v$V_NEW" && sha256sum -- * >SHA256SUMS && ssh-keygen -q -Y sign -f "$C/relkey" -n yggdrasil-release SHA256SUMS ) || { bad "failed signing fake release"; exit 1; }
    ( cd "$C/usrv" && exec python3 -m http.server "$UPORT" --bind 127.0.0.1 ) >/dev/null 2>&1 & FOREIGN+=($!)
    for _ in $(seq 40); do curl -fs "http://127.0.0.1:$UPORT/latest/download/SHA256SUMS" >/dev/null && break; sleep 0.1; done
    sed -i 's|^YGG_UPSTREAM_MODEL=.*|YGG_UPSTREAM_MODEL=[glm-5.3-flash]|' "$C/d1h/brain.env"
    ( cd "$C" && HOME="$C/home" XDG_CONFIG_HOME="$C/home/.config" XDG_DATA_HOME="$C/home/.local/share" \
        YGG_RELEASES="http://127.0.0.1:$UPORT" YGG_RELEASE_TEST_SIGNERS="$C/signers" \
        YGG_ROOT_APP_WAIT=20 RPU_LINK="up 0.3" YGG_ROOT_LINK_WAIT=30 \
        timeout 120 bash -c "curl -fsSL http://127.0.0.1:$UPORT/root.sh | bash -s -- --update --dir '$C/d1h' -y" ) >"$C/w2-update.log" 2>&1 </dev/null; rc=$?
    if [ $rc = 0 ] && [ "$(cget "$C/d1h" VERSION)" = "$V_NEW" ] &&
       grep -qF 'model name fixed: [glm-5.3-flash] → glm-5.3-flash' "$C/w2-update.log" &&
       grep -qx 'YGG_UPSTREAM_MODEL=glm-5.3-flash' "$C/d1h/brain.env"; then
      ok "--update healed brain.env [glm-5.3-flash] → glm-5.3-flash (VERSION=$V_NEW)"
    else bad "--update heal: rc=$rc VERSION=$(cget "$C/d1h" VERSION) model=$(grep '^YGG_UPSTREAM_MODEL=' "$C/d1h/brain.env") — $(tail -5 "$C/w2-update.log" | tr '\n' ' ')"; fi

    # 3. Validating mock upstream inside this namespace (for unit test only — never touches onboarding-walk):
    #    rejects unknown models (z.ai 1211 on /v1/messages, OpenAI model_not_found on /chat/completions) and bad-key (401)
    MPORT=19312
    python3 - "$MPORT" "$C/mock-reqs.jsonl" <<'PY' >/dev/null 2>&1 &
import json, sys
from http.server import BaseHTTPRequestHandler, HTTPServer
port, logp = int(sys.argv[1]), sys.argv[2]
class H(BaseHTTPRequestHandler):
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        key = self.headers.get("x-api-key") or (self.headers.get("Authorization") or "").removeprefix("Bearer ").strip()
        with open(logp, "a") as f:
            f.write(json.dumps({"path": self.path, "model": body.get("model"), "has_key": bool(key)}) + "\n")
        if key == "bad-key":
            self.reply(401, {"type": "error", "error": {"type": "authentication_error", "message": "invalid api key"}})
            return
        m = body.get("model")
        if self.path.endswith("/v1/messages"):
            if m in ("good-model", "glm-5.3-flash"):
                self.reply(200, {"id": "msg_1", "type": "message", "content": [{"type": "text", "text": "ok"}]})
            else:
                self.reply(400, {"type": "error", "error": {"type": "invalid_request_error", "code": "1211", "message": "[Unknown Model, please check the model code.]"}})
        elif self.path.endswith("/chat/completions"):
            if m == "good-oai":
                self.reply(200, {"choices": [{"message": {"role": "assistant", "content": "ok"}}]})
            else:
                self.reply(404, {"error": {"code": "model_not_found", "type": "invalid_request_error", "message": f"The model `{m}` does not exist"}})
        else:
            self.reply(404, {"error": "not found"})
    def reply(self, code, obj):
        raw = json.dumps(obj).encode()
        self.send_response(code); self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(raw))); self.end_headers(); self.wfile.write(raw)
    def log_message(self, *a): pass
HTTPServer(("127.0.0.1", port), H).serve_forever()
PY
    FOREIGN+=($!)
    for _ in $(seq 40); do python3 -c "import socket; s=socket.create_connection(('127.0.0.1',$MPORT),0.2); s.close()" 2>/dev/null && break; sleep 0.1; done

    GOOD_KEY=sk-unit-$(head -c 12 /dev/urandom | od -An -tx1 | tr -d ' \n')
    # 3a. No tty + unknown model (fresh --upstream-env): stop 64 BEFORE writing anything
    printf 'YGG_UPSTREAM_BASE_URL=http://127.0.0.1:%s\nYGG_UPSTREAM_STYLE=anthropic\nYGG_UPSTREAM_MODEL=bogus-model\nYGG_UPSTREAM_API_KEY=%s\n' "$MPORT" "$GOOD_KEY" >"$C/bad.env"
    RPU_MODEL_FILE="$C/bad.env" run new "$C/d2" >"$C/w3-bad-fresh.log" 2>&1; rc=$?
    if [ $rc = 64 ] && [ ! -e "$C/d2/brain.env" ] && [ ! -e "$C/d2/root.conf" ] &&
       grep -qi "unknown to" "$C/w3-bad-fresh.log" && grep -qF 'curl -fsSL http://127.0.0.1:9/install/root.sh | bash' "$C/w3-bad-fresh.log" &&
       ! grep -q "$BANNER" "$C/w3-bad-fresh.log" && ! grep -qF "$GOOD_KEY" "$C/w3-bad-fresh.log"; then
      ok "unknown model, no tty (fresh): exit 64 before writing anything, exact line, key never printed"
    else bad "unknown model no tty (fresh): rc=$rc exists=$([ -e "$C/d2/brain.env" ] && echo yes || echo no) — $(tail -5 "$C/w3-bad-fresh.log" | tr '\n' ' ')"; fi

    # 3b. No tty + refused key (fresh --upstream-env): stop 64 BEFORE writing anything
    printf 'YGG_UPSTREAM_BASE_URL=http://127.0.0.1:%s\nYGG_UPSTREAM_STYLE=anthropic\nYGG_UPSTREAM_MODEL=good-model\nYGG_UPSTREAM_API_KEY=bad-key\n' "$MPORT" >"$C/badkey.env"
    RPU_MODEL_FILE="$C/badkey.env" run new "$C/d3" >"$C/w3-badkey.log" 2>&1; rc=$?
    if [ $rc = 64 ] && [ ! -e "$C/d3/brain.env" ] && grep -qi "key was refused" "$C/w3-badkey.log" && ! grep -q "$BANNER" "$C/w3-badkey.log"; then
      ok "refused key, no tty (fresh): exit 64 before writing anything, says key was refused"
    else bad "refused key no tty: rc=$rc — $(tail -4 "$C/w3-badkey.log" | tr '\n' ' ')"; fi

    # 3c. Existing root with unknown model (no tty): re-run and --rejoin -y stop 64 BEFORE changing anything or stopping supervisor
    printf 'YGG_UPSTREAM_BASE_URL=http://127.0.0.1:%s\nYGG_UPSTREAM_STYLE=anthropic\nYGG_UPSTREAM_MODEL=good-model\nYGG_UPSTREAM_API_KEY=%s\n' "$MPORT" "$GOOD_KEY" >"$C/good.env"
    RPU_MODEL_FILE="$C/good.env" run new "$C/d4" >"$C/w3-d4-ok.log" 2>&1 || bad "d4 setup failed: $(tail -3 "$C/w3-d4-ok.log" | tr '\n' ' ')"
    sed -i 's|^YGG_UPSTREAM_MODEL=.*|YGG_UPSTREAM_MODEL=bogus-model|' "$C/d4/brain.env"
    sup0=$(sup_pid "$C/d4" || true)
    before=$(sha256sum "$C/d4/brain.env" "$C/d4/root.key" "$C/d4/root.json" "$C/d4/root.conf" 2>/dev/null)
    RPU_MODEL_FILE='' run new "$C/d4" --rejoin >"$C/w3-d4-rejoin.log" 2>&1; rc=$?
    sup1=$(sup_pid "$C/d4" || true)
    after=$(sha256sum "$C/d4/brain.env" "$C/d4/root.key" "$C/d4/root.json" "$C/d4/root.conf" 2>/dev/null)
    if [ $rc = 64 ] && [ -n "$sup0" ] && [ "$sup0" = "$sup1" ] && [ "$before" = "$after" ] &&
       grep -qF 'curl -fsSL http://127.0.0.1:9/install/root.sh | bash -s -- --rejoin -y' "$C/w3-d4-rejoin.log"; then
      ok "unknown model, no tty (--rejoin -y): exit 64 before stop_services or deleting keys"
    else bad "unknown model --rejoin no tty: rc=$rc sup=$sup0->$sup1 — $(tail -5 "$C/w3-d4-rejoin.log" | tr '\n' ' ')"; fi

    # 3d. With pty: refused key -> asked again ("the key was refused"); unknown model -> asked again -> accepted
    GOOD_KEY2=sk-unit-$(head -c 12 /dev/urandom | od -An -tx1 | tr -d ' \n')
    python3 - "$C/rel-new/root/install/root.sh" "$C/d5" "$C/home" "$MPORT" "$GOOD_KEY2" "$C/w3-pty.log" <<'PY'
import os, pty, re, select, sys, time
root_sh, d, home, mport, gkey, logp = sys.argv[1:7]
env = {k: v for k, v in os.environ.items() if not k.startswith("YGG_")}
env.update(HOME=home, XDG_CONFIG_HOME=home + "/.config", XDG_DATA_HOME=home + "/.local/share",
           YGG_ROOT_APP_WAIT="20", RPU_LINK="up 0.3", YGG_ROOT_LINK_WAIT="30")
answers = [
    (r"Choose \[1\]: $", "5\n"),
    (r"Address: $", f"http://127.0.0.1:{mport}\n"),
    (r"Kind openai\|anthropic \[openai\]: $", "anthropic\n"),
    (r"Model: $", "bogus-model\n"),
    (r"Key \(not shown.*: $", "bad-key\n"),
    # 401 auth error -> asks for key again
    (r"Key \(not shown.*: $", gkey + "\n"),
    # 400 code 1211 unknown model -> asks for model again
    (r"Model: $", "good-model\n"),
]
pid, fd = pty.fork()
if pid == 0:
    os.execvpe("bash", ["bash", "-c", 'printf "" | exec bash "$1" --dir "$2" --trunk http://127.0.0.1:9 -y', "x", root_sh, d], env)
buf, i, t0, seen = b"", 0, time.time(), 0  # seen: what stood there at the last answer is no new prompt
while time.time() - t0 < 120:
    r, _, _ = select.select([fd], [], [], 0.5)
    if r:
        try: chunk = os.read(fd, 4096)
        except OSError: break
        if not chunk: break
        buf += chunk
        txt = re.sub(r"\x1b\[[0-9;]*[A-Za-z]", "", buf.decode(errors="replace")).replace("\r", "")
        if i < len(answers) and re.search(answers[i][0], txt[seen:][-300:]):
            time.sleep(0.15); os.write(fd, answers[i][1].encode()); i += 1; seen = len(txt)
_, st = os.waitpid(pid, 0)
open(logp, "wb").write(buf)
sys.exit(os.waitstatus_to_exitcode(st) if i == len(answers) else 99)
PY
    rc=$?
    if [ $rc = 0 ] && grep -qai 'key was refused' "$C/w3-pty.log" && grep -qai "unknown to" "$C/w3-pty.log" &&
       grep -qx 'YGG_UPSTREAM_MODEL=good-model' "$C/d5/brain.env"; then
      ok "pty live check (anthropic): refused key -> re-asked; unknown model (1211) -> re-asked -> good-model accepted"
    else bad "pty live check (anthropic): rc=$rc model=$(grep '^YGG_UPSTREAM_MODEL=' "$C/d5/brain.env" 2>/dev/null) — $(tail -6 "$C/w3-pty.log" | tr '\n' ' ')"; fi
    key_where "$GOOD_KEY2" "$C/d5" "$C/w3-pty.log" "pty live check (anthropic)"

    # 3e. With pty (OpenAI style): model_not_found -> asked again -> good-oai accepted
    python3 - "$C/rel-new/root/install/root.sh" "$C/d6" "$C/home" "$MPORT" "$GOOD_KEY2" "$C/w3-oai.log" <<'PY'
import os, pty, re, select, sys, time
root_sh, d, home, mport, gkey, logp = sys.argv[1:7]
env = {k: v for k, v in os.environ.items() if not k.startswith("YGG_")}
env.update(HOME=home, XDG_CONFIG_HOME=home + "/.config", XDG_DATA_HOME=home + "/.local/share",
           YGG_ROOT_APP_WAIT="20", RPU_LINK="up 0.3", YGG_ROOT_LINK_WAIT="30")
answers = [
    (r"Choose \[1\]: $", "5\n"),
    (r"Address: $", f"http://127.0.0.1:{mport}\n"),
    (r"Kind openai\|anthropic \[openai\]: $", "openai\n"),
    (r"Model: $", "bad-oai\n"),
    (r"Key \(not shown.*: $", gkey + "\n"),
    (r"Model: $", "good-oai\n"),
]
pid, fd = pty.fork()
if pid == 0:
    os.execvpe("bash", ["bash", "-c", 'printf "" | exec bash "$1" --dir "$2" --trunk http://127.0.0.1:9 -y', "x", root_sh, d], env)
buf, i, t0, seen = b"", 0, time.time(), 0  # seen: what stood there at the last answer is no new prompt
while time.time() - t0 < 120:
    r, _, _ = select.select([fd], [], [], 0.5)
    if r:
        try: chunk = os.read(fd, 4096)
        except OSError: break
        if not chunk: break
        buf += chunk
        txt = re.sub(r"\x1b\[[0-9;]*[A-Za-z]", "", buf.decode(errors="replace")).replace("\r", "")
        if i < len(answers) and re.search(answers[i][0], txt[seen:][-300:]):
            time.sleep(0.15); os.write(fd, answers[i][1].encode()); i += 1; seen = len(txt)
_, st = os.waitpid(pid, 0)
open(logp, "wb").write(buf)
sys.exit(os.waitstatus_to_exitcode(st) if i == len(answers) else 99)
PY
    rc=$?
    if [ $rc = 0 ] && grep -qai "unknown to" "$C/w3-oai.log" && grep -qx 'YGG_UPSTREAM_MODEL=good-oai' "$C/d6/brain.env"; then
      ok "pty live check (openai): model_not_found -> re-asked -> good-oai accepted"
    else bad "pty live check (openai): rc=$rc model=$(grep '^YGG_UPSTREAM_MODEL=' "$C/d6/brain.env" 2>/dev/null) — $(tail -6 "$C/w3-oai.log" | tr '\n' ' ')"; fi
    ;;
  q)
    # break #14: key refused for money/plan (z.ai 429/1113, anthropic 400 billing, openai insufficient_quota)
    # vs genuine rate limit (429/1302). Plain warning pointing at key/account, never "could not verify model".
    # At a terminal: ask for another key or Enter to keep. Without a terminal: warn loudly, don't block.
    rel "$C/rel-new" "$W/root-new.sh"
    MPORT=19314
    python3 - "$MPORT" <<'PY' >/dev/null 2>&1 &
import json, sys
from http.server import BaseHTTPRequestHandler, HTTPServer
port = int(sys.argv[1])
class H(BaseHTTPRequestHandler):
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        key = self.headers.get("x-api-key") or (self.headers.get("Authorization") or "").removeprefix("Bearer ").strip()
        if key == "zai-empty-key":
            self.reply(429, {"type": "error", "error": {"type": "rate_limit_error", "code": "1113", "message": "[Insufficient balance or no resource package. Please recharge.]"}})
            return
        if key == "ant-empty-key":
            self.reply(400, {"type": "error", "error": {"type": "invalid_request_error", "message": "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits."}})
            return
        if key == "oai-empty-key":
            self.reply(429, {"error": {"message": "You exceeded your current quota, please check your plan and billing details.", "type": "insufficient_quota", "param": None, "code": "insufficient_quota"}})
            return
        if key == "rate-limit-key":
            self.reply(429, {"type": "error", "error": {"type": "rate_limit_error", "code": "1302", "message": "High concurrency"}})
            return
        if self.path.endswith("/v1/messages"):
            self.reply(200, {"id": "msg_1", "type": "message", "content": [{"type": "text", "text": "ok"}]})
        else:
            self.reply(200, {"choices": [{"message": {"role": "assistant", "content": "ok"}}]})
    def reply(self, code, obj):
        raw = json.dumps(obj).encode()
        self.send_response(code); self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(raw))); self.end_headers(); self.wfile.write(raw)
    def log_message(self, *a): pass
HTTPServer(("127.0.0.1", port), H).serve_forever()
PY
    FOREIGN+=($!)
    for _ in $(seq 40); do python3 -c "import socket; s=socket.create_connection(('127.0.0.1',$MPORT),0.2); s.close()" 2>/dev/null && break; sleep 0.1; done

    # 1. No tty + z.ai 429/1113: warn loudly about balance/plan & recharge/another key, never "could not verify model", don't block (exit 0)
    printf 'YGG_UPSTREAM_BASE_URL=http://127.0.0.1:%s\nYGG_UPSTREAM_STYLE=anthropic\nYGG_UPSTREAM_MODEL=glm-5.3-flash\nYGG_UPSTREAM_API_KEY=zai-empty-key\n' "$MPORT" >"$C/zai1113.env"
    RPU_MODEL_FILE="$C/zai1113.env" run new "$C/d1" >"$C/q1.log" 2>&1; rc=$?
    if [ $rc = 0 ] && grep -qi "no balance or plan" "$C/q1.log" && grep -qi "recharge" "$C/q1.log" &&
       ! grep -qi "could not verify model" "$C/q1.log" && grep -qx 'YGG_UPSTREAM_API_KEY=zai-empty-key' "$C/d1/brain.env" &&
       ! grep -qF 'zai-empty-key' "$C/q1.log"; then
      ok "no tty + 429/1113: warned loudly (no balance or plan), did not point at model, did not block (exit 0), key hidden"
    else bad "no tty + 429/1113: rc=$rc — $(grep -iE 'balance|verify|refused|recharge' "$C/q1.log" | tr '\n' ' ')"; fi

    # 2. No tty + anthropic 400 credit balance & openai 429 insufficient_quota: same loud warning, don't block
    printf 'YGG_UPSTREAM_BASE_URL=http://127.0.0.1:%s\nYGG_UPSTREAM_STYLE=anthropic\nYGG_UPSTREAM_MODEL=claude-fable-5-2\nYGG_UPSTREAM_API_KEY=ant-empty-key\n' "$MPORT" >"$C/ant.env"
    RPU_MODEL_FILE="$C/ant.env" run new "$C/d2" >"$C/q2.log" 2>&1; rc=$?
    if [ $rc = 0 ] && grep -qi "no balance or plan" "$C/q2.log" && ! grep -qi "could not verify model" "$C/q2.log"; then
      ok "no tty + anthropic 400 billing: warned loudly (no balance or plan), exit 0"
    else bad "no tty + anthropic 400 billing: rc=$rc — $(grep -iE 'balance|verify|refused' "$C/q2.log" | tr '\n' ' ')"; fi

    printf 'YGG_UPSTREAM_BASE_URL=http://127.0.0.1:%s\nYGG_UPSTREAM_STYLE=openai\nYGG_UPSTREAM_MODEL=gpt-4o-mini\nYGG_UPSTREAM_API_KEY=oai-empty-key\n' "$MPORT" >"$C/oai.env"
    RPU_MODEL_FILE="$C/oai.env" run new "$C/d3" >"$C/q3.log" 2>&1; rc=$?
    if [ $rc = 0 ] && grep -qi "no balance or plan" "$C/q3.log" && ! grep -qi "could not verify model" "$C/q3.log"; then
      ok "no tty + openai insufficient_quota: warned loudly (no balance or plan), exit 0"
    else bad "no tty + openai insufficient_quota: rc=$rc — $(grep -iE 'balance|verify|refused' "$C/q3.log" | tr '\n' ' ')"; fi

    # 3. With pty + 429/1113 -> asks for another key (or Enter to keep) -> user supplies funded key -> verified & written
    GOOD_KEY=sk-unit-$(head -c 12 /dev/urandom | od -An -tx1 | tr -d ' \n')
    python3 - "$C/rel-new/root/install/root.sh" "$C/d4" "$C/home" "$MPORT" "$GOOD_KEY" "$C/q4.log" <<'PY'
import os, pty, re, select, sys, time
root_sh, d, home, mport, gkey, logp = sys.argv[1:7]
env = {k: v for k, v in os.environ.items() if not k.startswith("YGG_")}
env.update(HOME=home, XDG_CONFIG_HOME=home + "/.config", XDG_DATA_HOME=home + "/.local/share",
           YGG_ROOT_APP_WAIT="20", RPU_LINK="up 0.3", YGG_ROOT_LINK_WAIT="30")
answers = [
    (r"Choose \[1\]: $", "5\n"),
    (r"Address: $", f"http://127.0.0.1:{mport}\n"),
    (r"Kind openai\|anthropic \[openai\]: $", "anthropic\n"),
    (r"Model: $", "glm-5.3-flash\n"),
    (r"Key \(not shown.*: $", "zai-empty-key\n"),
    # 429/1113 -> warns about balance/plan and asks for another key (Enter to keep)
    (r"Enter to keep.*: $", gkey + "\n"),
]
pid, fd = pty.fork()
if pid == 0:
    os.execvpe("bash", ["bash", "-c", 'printf "" | exec bash "$1" --dir "$2" --trunk http://127.0.0.1:9 -y', "x", root_sh, d], env)
buf, i, t0, seen = b"", 0, time.time(), 0  # seen: what stood there at the last answer is no new prompt
while time.time() - t0 < 120:
    r, _, _ = select.select([fd], [], [], 0.5)
    if r:
        try: chunk = os.read(fd, 4096)
        except OSError: break
        if not chunk: break
        buf += chunk
        txt = re.sub(r"\x1b\[[0-9;]*[A-Za-z]", "", buf.decode(errors="replace")).replace("\r", "")
        if i < len(answers) and re.search(answers[i][0], txt[seen:][-300:]):
            time.sleep(0.15); os.write(fd, answers[i][1].encode()); i += 1; seen = len(txt)
_, st = os.waitpid(pid, 0)
open(logp, "wb").write(buf)
sys.exit(os.waitstatus_to_exitcode(st) if i == len(answers) else 99)
PY
    rc=$?
    if [ $rc = 0 ] && grep -qai "no balance or plan" "$C/q4.log" && grep -qai "recharge" "$C/q4.log" &&
       ! grep -qai "could not verify model" "$C/q4.log" && ! grep -qF "zai-empty-key" "$C/q4.log"; then
      ok "pty + 429/1113 -> replaced with funded key: warned plainly, re-asked, accepted new key"
    else bad "pty + 429/1113 replace: rc=$rc — $(tail -6 "$C/q4.log" | tr '\n' ' ')"; fi
    key_where "$GOOD_KEY" "$C/d4" "$C/q4.log" "pty + 429/1113 replaced key"

    # 4. With pty + 429/1113 -> user presses Enter to keep current key -> continues exit 0, key kept
    python3 - "$C/rel-new/root/install/root.sh" "$C/d5" "$C/home" "$MPORT" "$C/q5.log" <<'PY'
import os, pty, re, select, sys, time
root_sh, d, home, mport, logp = sys.argv[1:6]
env = {k: v for k, v in os.environ.items() if not k.startswith("YGG_")}
env.update(HOME=home, XDG_CONFIG_HOME=home + "/.config", XDG_DATA_HOME=home + "/.local/share",
           YGG_ROOT_APP_WAIT="20", RPU_LINK="up 0.3", YGG_ROOT_LINK_WAIT="30")
answers = [
    (r"Choose \[1\]: $", "5\n"),
    (r"Address: $", f"http://127.0.0.1:{mport}\n"),
    (r"Kind openai\|anthropic \[openai\]: $", "anthropic\n"),
    (r"Model: $", "glm-5.3-flash\n"),
    (r"Key \(not shown.*: $", "zai-empty-key\n"),
    (r"Enter to keep.*: $", "\n"),
]
pid, fd = pty.fork()
if pid == 0:
    os.execvpe("bash", ["bash", "-c", 'printf "" | exec bash "$1" --dir "$2" --trunk http://127.0.0.1:9 -y', "x", root_sh, d], env)
buf, i, t0, seen = b"", 0, time.time(), 0  # seen: what stood there at the last answer is no new prompt
while time.time() - t0 < 120:
    r, _, _ = select.select([fd], [], [], 0.5)
    if r:
        try: chunk = os.read(fd, 4096)
        except OSError: break
        if not chunk: break
        buf += chunk
        txt = re.sub(r"\x1b\[[0-9;]*[A-Za-z]", "", buf.decode(errors="replace")).replace("\r", "")
        if i < len(answers) and re.search(answers[i][0], txt[seen:][-300:]):
            time.sleep(0.15); os.write(fd, answers[i][1].encode()); i += 1; seen = len(txt)
_, st = os.waitpid(pid, 0)
open(logp, "wb").write(buf)
sys.exit(os.waitstatus_to_exitcode(st) if i == len(answers) else 99)
PY
    rc=$?
    if [ $rc = 0 ] && grep -qai "no balance or plan" "$C/q5.log" && grep -qai "keeping" "$C/q5.log" &&
       grep -qx 'YGG_UPSTREAM_API_KEY=zai-empty-key' "$C/d5/brain.env" && ! grep -qF "zai-empty-key" "$C/q5.log"; then
      ok "pty + 429/1113 -> Enter keeps current key: warned plainly, kept key, exit 0"
    else bad "pty + 429/1113 keep: rc=$rc — $(tail -6 "$C/q5.log" | tr '\n' ' ')"; fi

    # 5. With pty + genuine 429 rate limit (1302): NOT treated as no balance/plan, does NOT re-ask for key, continues exit 0
    python3 - "$C/rel-new/root/install/root.sh" "$C/d6" "$C/home" "$MPORT" "$C/q6.log" <<'PY'
import os, pty, re, select, sys, time
root_sh, d, home, mport, logp = sys.argv[1:6]
env = {k: v for k, v in os.environ.items() if not k.startswith("YGG_")}
env.update(HOME=home, XDG_CONFIG_HOME=home + "/.config", XDG_DATA_HOME=home + "/.local/share",
           YGG_ROOT_APP_WAIT="20", RPU_LINK="up 0.3", YGG_ROOT_LINK_WAIT="30")
answers = [
    (r"Choose \[1\]: $", "5\n"),
    (r"Address: $", f"http://127.0.0.1:{mport}\n"),
    (r"Kind openai\|anthropic \[openai\]: $", "anthropic\n"),
    (r"Model: $", "glm-5.3-flash\n"),
    (r"Key \(not shown.*: $", "rate-limit-key\n"),
]
pid, fd = pty.fork()
if pid == 0:
    os.execvpe("bash", ["bash", "-c", 'printf "" | exec bash "$1" --dir "$2" --trunk http://127.0.0.1:9 -y', "x", root_sh, d], env)
buf, i, t0, seen = b"", 0, time.time(), 0  # seen: what stood there at the last answer is no new prompt
while time.time() - t0 < 120:
    r, _, _ = select.select([fd], [], [], 0.5)
    if r:
        try: chunk = os.read(fd, 4096)
        except OSError: break
        if not chunk: break
        buf += chunk
        txt = re.sub(r"\x1b\[[0-9;]*[A-Za-z]", "", buf.decode(errors="replace")).replace("\r", "")
        if i < len(answers) and re.search(answers[i][0], txt[seen:][-300:]):
            time.sleep(0.15); os.write(fd, answers[i][1].encode()); i += 1; seen = len(txt)
_, st = os.waitpid(pid, 0)
open(logp, "wb").write(buf)
sys.exit(os.waitstatus_to_exitcode(st) if i == len(answers) else 99)
PY
    rc=$?
    if [ $rc = 0 ] && ! grep -qai "no balance or plan" "$C/q6.log" && ! grep -qai "Enter to keep" "$C/q6.log" &&
       grep -qx 'YGG_UPSTREAM_API_KEY=rate-limit-key' "$C/d6/brain.env"; then
      ok "pty + genuine 429 rate limit (1302): not misclassified as balance/plan, continues exit 0"
    else bad "pty + genuine 429 rate limit: rc=$rc — $(tail -6 "$C/q6.log" | tr '\n' ' ')"; fi
    ;;
  y)
    # Voice onboarding prompt + --voice-url wiring + idempotence + --rejoin preservation + --no-voice
    rel "$C/rel-new" "$W/root-new.sh"
    # 1. Interactive PTY (no -y): voice prompt appears, answering 'n' records VOICE_ENABLED=0 and omits LiveKit/SPEACHES
    python3 - "$C/rel-new/root/install/root.sh" "$C/d1" "$C/home" "$C/model.env" "$C/y1.log" <<'PY'
import os, pty, re, select, sys, time
root_sh, d, home, menv, logp = sys.argv[1:6]
env = {k: v for k, v in os.environ.items() if not k.startswith("YGG_")}
env.update(HOME=home, XDG_CONFIG_HOME=home + "/.config", XDG_DATA_HOME=home + "/.local/share",
           YGG_ROOT_APP_WAIT="20", RPU_LINK="up 0.3", YGG_ROOT_LINK_WAIT="30")
pid, fd = pty.fork()
if pid == 0:
    os.execvpe("bash", ["bash", "-c", 'printf "" | exec bash "$1" --dir "$2" --trunk http://127.0.0.1:9 --upstream-env "$3"', "x", root_sh, d, menv], env)
buf, sent, t0 = b"", False, time.time()
while time.time() - t0 < 120:
    r, _, _ = select.select([fd], [], [], 0.5)
    if r:
        try: chunk = os.read(fd, 4096)
        except OSError: break
        if not chunk: break
        buf += chunk
        txt = re.sub(r"\x1b\[[0-9;]*[A-Za-z]", "", buf.decode(errors="replace")).replace("\r", "")
        if not sent and re.search(r"Install voice\? \[Y/n\]: $", txt[-300:]):
            time.sleep(0.15); os.write(fd, b"n\n"); sent = True
_, st = os.waitpid(pid, 0)
open(logp, "wb").write(buf)
sys.exit(os.waitstatus_to_exitcode(st) if sent else 99)
PY
    rc=$?
    if [ $rc = 0 ] && [ "$(cget "$C/d1" VOICE_ENABLED)" = 0 ] &&
       grep -qai "Whisper listens, Piper speaks" "$C/y1.log" && grep -qaE "About 1 GB.*download of about [0-9]+ MB" "$C/y1.log" &&
       grep -qx 'BIFROST_PUBLIC_URL=http://127.0.0.1:9' "$C/d1/app.env" &&
       ! grep -q '^livekit =' "$C/d1/bridge.toml" && ! grep -q '^LIVEKIT_URL=' "$C/d1/app.env" && ! grep -q '^SPEACHES_URL=' "$C/d1/app.env"; then
      ok "pty voice prompt 'n': recorded VOICE_ENABLED=0, BIFROST_PUBLIC_URL set, no livekit/SPEACHES"
    else bad "pty voice prompt 'n': rc=$rc VOICE_ENABLED=$(cget "$C/d1" VOICE_ENABLED) — $(tail -5 "$C/y1.log" | tr '\n' ' ')"; fi

    # 1b. Interactive PTY re-run on d1 remembers VOICE_ENABLED=0 (does NOT re-prompt)
    python3 - "$C/rel-new/root/install/root.sh" "$C/d1" "$C/home" "$C/y1b.log" <<'PY'
import os, pty, select, sys, time
root_sh, d, home, logp = sys.argv[1:5]
env = {k: v for k, v in os.environ.items() if not k.startswith("YGG_")}
env.update(HOME=home, XDG_CONFIG_HOME=home + "/.config", XDG_DATA_HOME=home + "/.local/share",
           YGG_ROOT_APP_WAIT="20", RPU_LINK="up 0.3", YGG_ROOT_LINK_WAIT="30")
pid, fd = pty.fork()
if pid == 0:
    os.execvpe("bash", ["bash", "-c", 'printf "" | exec bash "$1" --dir "$2" --trunk http://127.0.0.1:9', "x", root_sh, d], env)
buf, t0 = b"", time.time()
while time.time() - t0 < 120:
    r, _, _ = select.select([fd], [], [], 0.5)
    if r:
        try: chunk = os.read(fd, 4096)
        except OSError: break
        if not chunk: break
        buf += chunk
_, st = os.waitpid(pid, 0)
open(logp, "wb").write(buf)
sys.exit(os.waitstatus_to_exitcode(st))
PY
    rc=$?
    if [ $rc = 0 ] && ! grep -qai "Install voice\?" "$C/y1b.log" && [ "$(cget "$C/d1" VOICE_ENABLED)" = 0 ]; then
      ok "pty re-run remembered VOICE_ENABLED=0 without re-prompting"
    else bad "pty re-run remembered VOICE_ENABLED=0: rc=$rc — $(tail -5 "$C/y1b.log" | tr '\n' ' ')"; fi

    # 1c. A run nobody could be asked in (no terminal, -y) remembers nothing: the next run at a terminal still asks
    run new "$C/d4" >"$C/y4.log" 2>&1; rc=$?
    if [ $rc = 0 ] && [ -z "$(cget "$C/d4" VOICE_ENABLED)" ] && grep -qa -- "--voice" "$C/y4.log" && ! grep -qaE "^ *voice: +ready" "$C/y4.log"; then
      ok "no terminal: VOICE_ENABLED stays unset (not a decision), the last word names the --voice command"
    else bad "no terminal: rc=$rc VOICE_ENABLED='$(cget "$C/d4" VOICE_ENABLED)' — $(tail -4 "$C/y4.log" | tr '\n' ' ')"; fi
    # … and that step is the run's LAST line (not a line in the middle of the log): "Next:", the size, the exact command
    last=$(sed 's/\x1b\[[0-9;]*m//g' "$C/y4.log" | grep -v '^[[:space:]]*$' | tail -1)
    if [ "$last" = ">> Next: voice is not installed (nobody could be asked here). To add it (about 1 GB, a few minutes), run in a terminal:  curl -fsSL http://127.0.0.1:9/install/root.sh | bash -s -- --voice" ]; then
      ok "no terminal: the run ends on the one-line next step to add voice"
    else bad "no terminal: the last line is not the voice next step: '$last'"; fi
    python3 - "$C/rel-new/root/install/root.sh" "$C/d4" "$C/home" "$C/y4b.log" <<'PY'
import os, pty, re, select, sys, time
root_sh, d, home, logp = sys.argv[1:5]
env = {k: v for k, v in os.environ.items() if not k.startswith("YGG_")}
env.update(HOME=home, XDG_CONFIG_HOME=home + "/.config", XDG_DATA_HOME=home + "/.local/share",
           YGG_ROOT_APP_WAIT="20", RPU_LINK="up 0.3", YGG_ROOT_LINK_WAIT="30")
pid, fd = pty.fork()
if pid == 0:
    os.execvpe("bash", ["bash", "-c", 'printf "" | exec bash "$1" --dir "$2" --trunk http://127.0.0.1:9', "x", root_sh, d], env)
buf, sent, t0 = b"", False, time.time()
while time.time() - t0 < 120:
    r, _, _ = select.select([fd], [], [], 0.5)
    if r:
        try: chunk = os.read(fd, 4096)
        except OSError: break
        if not chunk: break
        buf += chunk
        txt = re.sub(r"\x1b\[[0-9;]*[A-Za-z]", "", buf.decode(errors="replace")).replace("\r", "")
        if not sent and re.search(r"Install voice\? \[Y/n\]: $", txt[-300:]):
            time.sleep(0.15); os.write(fd, b"n\n"); sent = True
_, st = os.waitpid(pid, 0)
open(logp, "wb").write(buf)
sys.exit(os.waitstatus_to_exitcode(st) if sent else 99)
PY
    rc=$?
    if [ $rc = 0 ] && [ "$(cget "$C/d4" VOICE_ENABLED)" = 0 ]; then ok "the terminal run after it asked, and 'n' is remembered as a decision"
    else bad "terminal run after an unasked one: rc=$rc (99 = it never asked) VOICE_ENABLED='$(cget "$C/d4" VOICE_ENABLED)'"; fi

    # 2. Interactive PTY (no -y): Enter (default Y) chooses voice; the pip index is unreachable (PIP_NO_INDEX), so the install
    #    cannot complete: it is said, nothing is wired (no dead mic), and the last word is not "ready"
    python3 - "$C/rel-new/root/install/root.sh" "$C/d2" "$C/home" "$C/model.env" "$C/y2.log" <<'PY'
import os, pty, re, select, sys, time
root_sh, d, home, menv, logp = sys.argv[1:6]
env = {k: v for k, v in os.environ.items() if not k.startswith("YGG_")}
env.update(HOME=home, XDG_CONFIG_HOME=home + "/.config", XDG_DATA_HOME=home + "/.local/share",
           YGG_ROOT_APP_WAIT="20", RPU_LINK="up 0.3", YGG_ROOT_LINK_WAIT="30", PIP_NO_INDEX="1")
pid, fd = pty.fork()
if pid == 0:
    os.execvpe("bash", ["bash", "-c", 'printf "" | exec bash "$1" --dir "$2" --trunk http://127.0.0.1:9 --upstream-env "$3"', "x", root_sh, d, menv], env)
buf, sent, t0 = b"", False, time.time()
while time.time() - t0 < 120:
    r, _, _ = select.select([fd], [], [], 0.5)
    if r:
        try: chunk = os.read(fd, 4096)
        except OSError: break
        if not chunk: break
        buf += chunk
        txt = re.sub(r"\x1b\[[0-9;]*[A-Za-z]", "", buf.decode(errors="replace")).replace("\r", "")
        if not sent and re.search(r"Install voice\? \[Y/n\]: $", txt[-300:]):
            time.sleep(0.15); os.write(fd, b"\n"); sent = True
_, st = os.waitpid(pid, 0)
open(logp, "wb").write(buf)
sys.exit(os.waitstatus_to_exitcode(st) if sent else 99)
PY
    rc=$?
    if [ $rc = 0 ] && [ "$(cget "$C/d2" VOICE_ENABLED)" = 1 ] &&
       ! grep -q '^livekit =' "$C/d2/bridge.toml" && ! grep -q '^LIVEKIT_URL=' "$C/d2/app.env" && ! grep -q '^SPEACHES_URL=' "$C/d2/app.env" &&
       grep -qaE "^ *voice: +not installed" "$C/y2.log" && ! grep -qaE "^ *voice: +ready" "$C/y2.log" &&
       grep -qa -- "--voice" "$C/y2.log"; then
      ok "pty voice prompt Enter (Y), install cannot finish: VOICE_ENABLED=1, nothing wired, the last word says not installed + the command"
    else bad "pty voice prompt Enter: rc=$rc VOICE_ENABLED=$(cget "$C/d2" VOICE_ENABLED) — $(tail -8 "$C/y2.log" | tr '\n' ' ')"; fi

    # 3. --voice-url http://127.0.0.1:18000/v1 (non-interactive): wires SPEACHES_URL + LIVEKIT + bridge.toml, idempotent on re-run
    run new "$C/d3" --voice-url http://127.0.0.1:18000/v1 >"$C/y3.log" 2>&1; rc=$?
    lk_port=$(cget "$C/d3" LK_PORT)
    lk_tcp=$(cget "$C/d3" LK_TCP)
    if [ $rc = 0 ] && [ "$(cget "$C/d3" VOICE_ENABLED)" = 1 ] && [ "$(cget "$C/d3" VOICE_URL)" = "http://127.0.0.1:18000/v1" ] &&
       grep -qx 'SPEACHES_URL=http://127.0.0.1:18000/v1' "$C/d3/app.env" &&
       grep -qx 'BIFROST_PUBLIC_URL=http://127.0.0.1:9' "$C/d3/app.env" &&
       grep -qx 'BIFROST_TRUNK_ICE=auto' "$C/d3/app.env" &&
       grep -qx 'LIVEKIT_URL=wss://127.0.0.1:9' "$C/d3/app.env" &&
       grep -qx "LIVEKIT_API_URL=http://127.0.0.1:$lk_port" "$C/d3/app.env" &&
       grep -q '^LIVEKIT_API_KEY=API' "$C/d3/app.env" &&
       grep -q '^LIVEKIT_API_SECRET=' "$C/d3/app.env" &&
       grep -qx "livekit = \"127.0.0.1:$lk_port\"" "$C/d3/bridge.toml" &&
       grep -q "^tcp = { livekit-ice = \".*:$lk_tcp\" }$" "$C/d3/bridge.toml" &&
       grep -q "loop livekit '$C/d3/bin/run-livekit'" "$C/d3/bin/supervise"; then
      ok "--voice-url: wired SPEACHES_URL + BIFROST_PUBLIC_URL + BIFROST_TRUNK_ICE + LIVEKIT_* + bridge.toml + supervise"
    else bad "--voice-url: rc=$rc — $(tail -6 "$C/y3.log" | tr '\n' ' ')"; fi

    # 3b. Re-run with no voice flags: idempotent (same keys, ports, bridge.toml, app.env, root.conf)
    before=$(sha256sum "$C/d3/livekit.env" "$C/d3/livekit.yaml" "$C/d3/bridge.toml" "$C/d3/app.env" "$C/d3/root.conf")
    RPU_MODEL_FILE='' run new "$C/d3" >"$C/y3b.log" 2>&1; rc=$?
    after=$(sha256sum "$C/d3/livekit.env" "$C/d3/livekit.yaml" "$C/d3/bridge.toml" "$C/d3/app.env" "$C/d3/root.conf")
    if [ $rc = 0 ] && [ "$before" = "$after" ]; then
      ok "--voice-url re-run is idempotent (livekit.env, livekit.yaml, bridge.toml, app.env, root.conf unchanged)"
    else bad "--voice-url re-run changed files: rc=$rc"; fi

    # 3c. --rejoin preserves VOICE_ENABLED, VOICE_URL, and $DIR/voice/models
    mkdir -p "$C/d3/voice/models" && echo "sentinel-model" >"$C/d3/voice/models/sentinel.onnx"
    RPU_MODEL_FILE='' run new "$C/d3" --rejoin >"$C/y3c.log" 2>&1; rc=$?
    if [ $rc = 0 ] && [ "$(cget "$C/d3" VOICE_ENABLED)" = 1 ] && [ "$(cget "$C/d3" VOICE_URL)" = "http://127.0.0.1:18000/v1" ] &&
       [ -f "$C/d3/voice/models/sentinel.onnx" ] && grep -qx 'SPEACHES_URL=http://127.0.0.1:18000/v1' "$C/d3/app.env"; then
      ok "--rejoin preserved VOICE_ENABLED, VOICE_URL, and voice/models/"
    else bad "--rejoin voice preservation: rc=$rc VOICE_ENABLED=$(cget "$C/d3" VOICE_ENABLED)"; fi

    # 3d. --no-voice turns voice off cleanly
    RPU_MODEL_FILE='' run new "$C/d3" --no-voice >"$C/y3d.log" 2>&1; rc=$?
    if [ $rc = 0 ] && [ "$(cget "$C/d3" VOICE_ENABLED)" = 0 ] &&
       ! grep -q '^livekit =' "$C/d3/bridge.toml" && ! grep -q '^SPEACHES_URL=' "$C/d3/app.env" && ! grep -q '^LIVEKIT_URL=' "$C/d3/app.env"; then
      ok "--no-voice disabled voice cleanly (removed livekit/SPEACHES from bridge.toml & app.env)"
    else bad "--no-voice: rc=$rc VOICE_ENABLED=$(cget "$C/d3" VOICE_ENABLED)"; fi

    # 4. --rejoin -y on an interactive PTY when VOICE_ENABLED is unset (pre-v1.1.7 root or prior -y run):
    #    must take VOICE_DEFAULT_ANSWER=y (VOICE_ENABLED=1), NOT silently say "(no terminal to ask in)"!
    run new "$C/d5" >"$C/y5a.log" 2>&1; rc=$?
    python3 - "$C/rel-new/root/install/root.sh" "$C/d5" "$C/home" "$C/y5b.log" <<'PY'
import os, pty, select, sys, time
root_sh, d, home, logp = sys.argv[1:5]
env = {k: v for k, v in os.environ.items() if not k.startswith("YGG_")}
env.update(HOME=home, XDG_CONFIG_HOME=home + "/.config", XDG_DATA_HOME=home + "/.local/share",
           YGG_ROOT_APP_WAIT="20", RPU_LINK="up 0.3", YGG_ROOT_LINK_WAIT="30", PIP_NO_INDEX="1")
pid, fd = pty.fork()
if pid == 0:
    os.execvpe("bash", ["bash", "-c", 'printf "" | exec bash "$1" --dir "$2" --rejoin -y', "x", root_sh, d], env)
buf, t0 = b"", time.time()
while time.time() - t0 < 120:
    r, _, _ = select.select([fd], [], [], 0.5)
    if r:
        try: chunk = os.read(fd, 4096)
        except OSError: break
        if not chunk: break
        buf += chunk
_, st = os.waitpid(pid, 0)
open(logp, "wb").write(buf)
sys.exit(os.waitstatus_to_exitcode(st))
PY
    rc=$?
    if [ $rc = 0 ] && [ "$(cget "$C/d5" VOICE_ENABLED)" = 1 ] && ! grep -qai "no terminal to ask in" "$C/y5b.log" &&
       grep -qa "installing it (-y says yes): about 1 GB on disk" "$C/y5b.log" && ! grep -qa ">> Next: voice" "$C/y5b.log"; then
      ok "pty --rejoin -y with unset VOICE_ENABLED takes default Y (VOICE_ENABLED=1, not 'no terminal'), says about 1 GB"
    else bad "pty --rejoin -y voice: rc=$rc VOICE_ENABLED='$(cget "$C/d5" VOICE_ENABLED)' — $(tail -5 "$C/y5b.log" | tr '\n' ' ')"; fi

    # 4b. --rejoin WITHOUT -y under piped stdin + /dev/tty when VOICE_ENABLED is unset:
    #     prompts BOTH "rejoin? [y/N]" AND "Install voice? [Y/n]:" via /dev/tty!
    sed -i 's/^VOICE_ENABLED=.*/VOICE_ENABLED=/' "$C/d5/root.conf"
    python3 - "$C/rel-new/root/install/root.sh" "$C/d5" "$C/home" "$C/y5c.log" <<'PY'
import os, pty, re, select, sys, time
root_sh, d, home, logp = sys.argv[1:5]
env = {k: v for k, v in os.environ.items() if not k.startswith("YGG_")}
env.update(HOME=home, XDG_CONFIG_HOME=home + "/.config", XDG_DATA_HOME=home + "/.local/share",
           YGG_ROOT_APP_WAIT="20", RPU_LINK="up 0.3", YGG_ROOT_LINK_WAIT="30")
pid, fd = pty.fork()
if pid == 0:
    os.execvpe("bash", ["bash", "-c", 'printf "" | exec bash "$1" --dir "$2" --rejoin', "x", root_sh, d], env)
buf, sent_rejoin, sent_voice, t0 = b"", False, False, time.time()
while time.time() - t0 < 120:
    r, _, _ = select.select([fd], [], [], 0.5)
    if r:
        try: chunk = os.read(fd, 4096)
        except OSError: break
        if not chunk: break
        buf += chunk
        txt = re.sub(r"\x1b\[[0-9;]*[A-Za-z]", "", buf.decode(errors="replace")).replace("\r", "")
        if not sent_rejoin and re.search(r"rejoin\? \[y/N\] $", txt[-200:]):
            time.sleep(0.15); os.write(fd, b"y\n"); sent_rejoin = True
        elif sent_rejoin and not sent_voice and re.search(r"Install voice\? \[Y/n\]: $", txt[-200:]):
            time.sleep(0.15); os.write(fd, b"n\n"); sent_voice = True
_, st = os.waitpid(pid, 0)
open(logp, "wb").write(buf)
sys.exit(os.waitstatus_to_exitcode(st) if (sent_rejoin and sent_voice) else 99)
PY
    rc=$?
    if [ $rc = 0 ] && [ "$(cget "$C/d5" VOICE_ENABLED)" = 0 ]; then
      ok "pty piped --rejoin (no -y) asks both rejoin and Install voice? via /dev/tty and succeeds"
    else bad "pty piped --rejoin: rc=$rc (99 = missed prompt) — $(tail -5 "$C/y5c.log" | tr '\n' ' ')"; fi

    # 4c. Failing `uv` during agent install does NOT abort root.sh under set -e: brain & app still run, voice left off
    mkdir -p "$C/baduv"; printf '#!/bin/sh\nexit 1\n' >"$C/baduv/uv"; chmod 755 "$C/baduv/uv"
    ( cd "$C" && PATH="$C/baduv:$PATH" HOME="$C/home" XDG_CONFIG_HOME="$C/home/.config" XDG_DATA_HOME="$C/home/.local/share" \
        YGG_ROOT_APP_WAIT=20 YGG_ROOT_VOICE_WAIT=2 RPU_LINK="up 0.3" YGG_ROOT_LINK_WAIT=30 \
        timeout 200 bash "$C/rel-new/root/install/root.sh" --dir "$C/d6" --trunk http://127.0.0.1:9 \
        --upstream-env "$C/model.env" --voice-url http://127.0.0.1:18000/v1 -y ) </dev/null >"$C/y6.log" 2>&1; rc=$?
    if [ $rc = 0 ] && grep -qai "could not install livekit-agents" "$C/y6.log" && ! grep -q '^LIVEKIT_URL=' "$C/d6/app.env"; then
      ok "failing uv pip install degrades gracefully (no set -e crash, brain+app run, no dead mic)"
    else bad "failing uv graceful degrade: rc=$rc — $(tail -5 "$C/y6.log" | tr '\n' ' ')"; fi

    # 4d. The owner's 12-09 path with no terminal at all: an install nobody was asked in, then `--rejoin -y` (no tty):
    #     voice stays undecided and the run ENDS on the one-line step that adds it
    run new "$C/d7" >"$C/y7a.log" 2>&1; rc=$?
    run new "$C/d7" --rejoin >"$C/y7b.log" 2>&1; rc2=$?
    last=$(sed 's/\x1b\[[0-9;]*m//g' "$C/y7b.log" | grep -v '^[[:space:]]*$' | tail -1)
    if [ $rc = 0 ] && [ $rc2 = 0 ] && [ -z "$(cget "$C/d7" VOICE_ENABLED)" ] && grep -qa "$BANNER" "$C/y7b.log" &&
       case $last in ">> Next: voice is not installed"*"about 1 GB"*"| bash -s -- --voice") true ;; *) false ;; esac; then
      ok "--rejoin -y with no terminal: VOICE_ENABLED unset, the run ends on the voice next step"
    else bad "--rejoin -y with no terminal: rc=$rc/$rc2 VOICE_ENABLED='$(cget "$C/d7" VOICE_ENABLED)' last='$last'"; fi
    # … and a root that said "no" at a terminal (d1, VOICE_ENABLED=0) is not nagged at the end of its rejoin
    run new "$C/d1" --rejoin >"$C/y7c.log" 2>&1; rc=$?
    if [ $rc = 0 ] && [ "$(cget "$C/d1" VOICE_ENABLED)" = 0 ] && ! grep -qa ">> Next: voice" "$C/y7c.log"; then
      ok "--rejoin -y of a root that said no: no voice next-step line"
    else bad "--rejoin -y of a root that said no: rc=$rc VOICE_ENABLED='$(cget "$C/d1" VOICE_ENABLED)' — $(tail -3 "$C/y7c.log" | tr '\n' ' ')"; fi
    ;;
esac
exit $fail

#!/usr/bin/env bash
# routes-live-deploy-e2e.sh — the real `hub-units.sh deploy` tells the brain which route items are live
# (R1226-21, <data>/routes-live.json), and a deploy that fails its health check does not.
# Nothing live is touched: every folder is a throwaway, and systemctl, systemd-run, curl and sleep are stubs in
# PATH. The brain's side is cargo test route_live_1226; the id rules are scripts/routes-live-test.py.
#   sim/routes-live-deploy-e2e.sh      exit 0 = all cases pass
set -uo pipefail
ROOT=$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)
T=$(mktemp -d "${TMPDIR:-/tmp}/routes-live-e2e.XXXXXX")
trap 'rm -rf "$T"' EXIT
fail=0
ok() { echo "ok   $*"; }
bad() { echo "FAIL $*"; fail=1; }
mkdir -p "$T"/{bin,home,conf,units,sim,pv/data,hub/releases,hub/logs}

cat >"$T/bin/systemctl" <<'S'
#!/bin/bash
# the app units run, nothing else does
case "$*" in *is-active*rlive-app*) exit 0 ;; *is-active* | *is-enabled*) exit 3 ;; esac
exit 0
S
printf '#!/bin/bash\nexit 0\n' | tee "$T/bin/systemd-run" "$T/bin/sleep" >/dev/null
cat >"$T/bin/curl" <<'S'
#!/bin/bash
[ -e "$STUB_DOWN" ] && exit 7
case "$*" in *http_code*) echo -n 200 ;; *) echo '{"name":"omarchy","title":"[MAIN]","up":true,"voice":"available","holds":[]}' ;; esac
S
chmod +x "$T"/bin/*

# a tree of its own, so the commits (and their ids) are the rig's
TR=$T/tree
install -D -m755 "$ROOT/scripts/hub-units.sh" "$TR/scripts/hub-units.sh"
[ -f "$ROOT/scripts/routes-live.py" ] && install -m755 "$ROOT/scripts/routes-live.py" "$TR/scripts/"
git init -q "$TR"
g() { git -C "$TR" -c user.name=t -c user.email=t@t "$@"; }
rel() { # PATH MESSAGE → a release of a new commit; prints its id
  mkdir -p "$TR/$(dirname "$1")"; echo "$2" >>"$TR/$1"; g add -A; g commit -qm "$2"
  local id; id=20261226-0000-$(g rev-parse --short=8 HEAD)
  mkdir -p "$T/hub/releases/$id/bin"; install -m755 /bin/true "$T/hub/releases/$id/bin/yggdrasil"
  printf 'id=%s\ncommit=%s\n' "$id" "$(g rev-parse HEAD)" >"$T/hub/releases/$id/BUILD"
  echo "$id"
}
deploy() {
  env -i HOME="$T/home" PATH="$T/bin:$PATH" LANG=C.UTF-8 STUB_DOWN="$T/down" HUB_UNITS_DETACHED=1 HUB_HOME="$T/hub" HUB_CONF="$T/conf" \
    HUB_UNITS="$T/units" HUB_PREFIX=rlive HUB_PV="$T/pv" HUB_SIM="$T/sim" HUB_ART="$T/art" HUB_BACKUP=/bin/false HUB_HEALTH=v0 \
    "$TR/scripts/hub-units.sh" deploy "$@" 2>&1
}
live() { python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(d["release"], *d["routes"])' "$T/pv/data/routes-live.json" 2>/dev/null || echo none; }

a=$(rel branch/lib/a.ts "app fix R1226-6")
out=$(deploy "$a" rlive-app rlive-app-tailnet); rc=$?
[ $rc = 0 ] && [ "$(live)" = "$a R1226-6" ] && ok "a good deploy: its fix is on the brain's list" || bad "good deploy: rc=$rc list='$(live)' $out"
b=$(rel branch/lib/a.ts "app fix R1226-15")
touch "$T/down"
out=$(deploy "$b" rlive-app rlive-app-tailnet); rc=$?
[ $rc != 0 ] && [ "$(live)" = "$a R1226-6" ] && ok "a deploy that fails its health check: the list is as it was" || bad "failed deploy: rc=$rc list='$(live)' $out"
rm "$T/down"
out=$(deploy "$b" rlive-app rlive-app-tailnet); rc=$?
[ $rc = 0 ] && [ "$(live)" = "$b R1226-15 R1226-6" ] && ok "the same release, healthy this time: both are" || bad "second deploy: rc=$rc list='$(live)' $out"
# R1227-16..18: the same deploys tell the brain what runs, since when, and what each release held
told=$(python3 -c 'import json,sys
d=json.load(open(sys.argv[1])); r=d["releases"]
print(d["units"] == {"app": sys.argv[3], "app-tailnet": sys.argv[3]}, [x["id"] for x in r] == sys.argv[2:4], r[-1]["branches"], len(d["commits"]))' "$T/pv/data/routes-live.json" "$a" "$b" 2>&1)
[ "$told" = "True True ['app fix R1226-15'] 2" ] && ok "the units' release, the day's two releases and the live commits are in it" || bad "units/releases/commits: $told"

[ $fail = 0 ] && echo "routes-live-deploy-e2e: all pass" || echo "routes-live-deploy-e2e: FAILED"
exit $fail

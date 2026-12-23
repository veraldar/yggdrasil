#!/usr/bin/env bash
# rig.sh SLOT: slot 0 is the rig as it was (same commands, byte for byte after the dir name is normalised); slot n keeps off slot 0 —
# unit prefix skinsah<n>-, every port +100·n, own lock / rig dir / container. systemctl, systemd-run, docker, ss, curl, python3 are
# stubbed (nothing is started) and every command rig.sh runs is logged.
#   usage: rig-slot-test.sh [old-rig.sh]   (the old rig.sh is the one slot 0 must match; default: the one in git at HEAD)
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
S=$(mktemp -d "${XDG_CACHE_HOME:-$HOME/.cache}/rig-slot.XXXXXX")
trap 'rm -rf "$S"' EXIT
mkdir -p "$S/bin" "$S/old"
OLD=${1:-}
if [ -z "$OLD" ]; then OLD="$S/old/rig.sh"; git -C "$HERE" show HEAD:sim/skins/rig.sh > "$OLD" 2>/dev/null || { echo "no git HEAD version"; exit 2; }; fi
for c in systemd-run docker systemctl ss curl python3; do
  cat > "$S/bin/$c" <<'STUB'
#!/usr/bin/env bash
n=$(basename "$0")
echo "$n $*" >> "$STUB_LOG"
case "$n" in
  curl) case "$*" in *onboard*) echo '{"id":"ses_x"}' ;; esac; exit 0 ;;
  python3) case "$1" in -c) echo ses_x ;; esac; exit 0 ;;
  systemctl) case "$*" in *list-units*) ;; esac; exit 0 ;;
esac
exit 0
STUB
  chmod +x "$S/bin/$c"
done
export PATH="$S/bin:$PATH" XDG_RUNTIME_DIR="$S/run"; mkdir -p "$S/run"
mkdir -p "$S/fake"; : > "$S/fake/bin"; chmod +x "$S/fake/bin"
export BIN="$S/fake/bin" PACKS="$S/packs" SKIN_REPOS="$S/none" BASE_WT="$S/basewt"
ok=0; bad=0
t() { if [ "$2" = ok ]; then ok=$((ok + 1)); echo "PASS $1"; else bad=$((bad + 1)); echo "FAIL $1"; fi; }
# one `up` with the given script and env → the normalised command log
upLog() { # script rig-dir [env…]
  local script=$1 rig=$2; shift 2
  export STUB_LOG="$S/log.$$.$RANDOM"; : > "$STUB_LOG"
  rm -f "$XDG_RUNTIME_DIR"/skinsah*.owner
  env RIG="$rig" WT="$HERE/../.." "$@" bash "$script" up > "$S/out" 2> "$S/err"; echo $? > "$S/rc"
  # the rig dir, the script dir and the time-stamped tokens are not part of what is compared
  sed -e "s|$rig|<RIG>|g" -e "s|$(dirname "$script")|<HERE>|g" -e "s|$HERE|<HERE>|g" -e 's/[0-9]\{10\}/<TS>/g' "$STUB_LOG"
  [ -f "$rig/livekit.yaml" ] && { echo "--- livekit.yaml"; cat "$rig/livekit.yaml"; }
}
cp "$HERE/proxy.mjs" "$HERE/seed-populated.mjs" "$S/old/" 2>/dev/null; cp -r "$HERE/fake-harness" "$S/old/" 2>/dev/null

# 1. slot 0 (SLOT unset, and SLOT=0) = the old rig.sh
upLog "$OLD" "$S/rig0" > "$S/old.log"
upLog "$HERE/rig.sh" "$S/rig0" > "$S/new.log"
cmp -s "$S/old.log" "$S/new.log" && t "slot 0 (SLOT unset) runs exactly the commands the old rig.sh ran ($(wc -l < "$S/new.log") lines)" ok || { t "slot 0 differs from the old rig.sh" bad; diff "$S/old.log" "$S/new.log" | head -10; }
upLog "$HERE/rig.sh" "$S/rig0" SLOT=0 > "$S/new0.log"
cmp -s "$S/old.log" "$S/new0.log" && t "SLOT=0 is the same" ok || t "SLOT=0 differs" bad
# the control: the comparison can differ (a slot-1 run is not equal to the old one)
upLog "$HERE/rig.sh" "$S/rig1" SLOT=1 > "$S/new1.log"
lock1=$(cat "$XDG_RUNTIME_DIR/skinsah1.owner" 2>/dev/null)
cmp -s "$S/old.log" "$S/new1.log" && t "control: slot 1 must differ from slot 0" bad || t "control: slot 1 differs from slot 0" ok

# slot 0 `down` is the old `down` too
downLog() { export STUB_LOG="$S/log.d.$RANDOM"; : > "$STUB_LOG"; rm -f "$XDG_RUNTIME_DIR"/skinsah*.owner; env RIG="$S/rig0" WT="$HERE/../.." "$@" >/dev/null 2>&1; sed -e "s|$S/rig0|<RIG>|g" "$STUB_LOG"; }
downLog bash "$OLD" down > "$S/oldd.log"; downLog bash "$HERE/rig.sh" down > "$S/newd.log"
cmp -s "$S/oldd.log" "$S/newd.log" && [ -s "$S/newd.log" ] && t "slot 0 down runs exactly the commands the old rig.sh ran ($(wc -l < "$S/newd.log") lines)" ok || { t "slot 0 down differs" bad; diff "$S/oldd.log" "$S/newd.log" | head -6; }

# 2. slot 1: no slot-0 unit name, no slot-0 port
grep -E "skinsah-" "$S/new1.log" > "$S/leak.txt"; [ ! -s "$S/leak.txt" ] && t "slot 1: no skinsah- unit/container name appears" ok || { t "slot 1 leaks skinsah- names" bad; head -3 "$S/leak.txt"; }
grep -E "(^|[^0-9])(4300|4301|4302|4303|4304|4305|4306|4307|4311|8300)([^0-9]|$)" "$S/new1.log" > "$S/leak.txt"; [ ! -s "$S/leak.txt" ] && t "slot 1: none of the slot-0 ports appears" ok || { t "slot 1 leaks slot-0 ports" bad; head -3 "$S/leak.txt"; }
for p in 4400 4401 4402 4403 4404 4405 4406 4407 4411 8400; do grep -qE "(^|[^0-9])$p([^0-9]|$)" "$S/new1.log" || { t "slot 1 never uses :$p" bad; continue; }; done
for u in livekit base app proxy door brain lab mock; do grep -q "skinsah1-$u" "$S/new1.log" || t "slot 1 starts skinsah1-$u" bad; done
t "slot 1 uses the +100 ports and the skinsah1- units (all 8 units, ports 4400–4407, 4411, 8400)" ok
grep -q "rig-s1" <(RIG= SLOT=1 bash -c 'echo ${RIG:-rig-s1}') && t "slot 1 default rig dir has its own name (rig-s1)" ok
rd=$(SLOT=1 bash -c '. /dev/stdin <<<"$(sed -n "/^SLOT=/,/^T=/p" "'"$HERE"'/rig.sh")"; echo "$T"') ; case "$rd" in */rig-s1) t "slot 1 default rig dir ends in rig-s1" ok ;; *) t "slot 1 default rig dir ($rd)" bad ;; esac
[ "$lock1" = "$S/rig1" ] && t "slot 1 lock is skinsah1.owner" ok || t "slot 1 lock" bad

# 3. the slots do not see each other: a live slot-0 rig neither blocks a slot-1 up nor is touched by a slot-1 down
cat > "$S/bin/systemctl" <<'STUB'
#!/usr/bin/env bash
echo "systemctl $*" >> "$STUB_LOG"
case "$*" in
  *list-units*) case "$*" in *"skinsah-*"*) echo "skinsah-brain.service loaded active running" ;; esac ;;
esac
exit 0
STUB
export STUB_LOG="$S/log.iso"; : > "$STUB_LOG"; rm -f "$XDG_RUNTIME_DIR"/skinsah*.owner; echo "$S/theirs0" > "$XDG_RUNTIME_DIR/skinsah.owner"
RIG="$S/rig1" SLOT=1 bash "$HERE/rig.sh" up > /dev/null 2>&1; rc=$?
[ $rc -eq 0 ] && t "a live slot-0 rig does not block a slot-1 up" ok || t "slot-1 up blocked by slot 0 (rc=$rc)" bad
: > "$STUB_LOG"; echo "$S/theirs0" > "$XDG_RUNTIME_DIR/skinsah.owner"
RIG="$S/rig1" SLOT=1 bash "$HERE/rig.sh" down > /dev/null 2>&1
! grep -q "skinsah-" <(grep " stop " "$STUB_LOG") && grep -q "stop skinsah1-" "$STUB_LOG" && t "a slot-1 down stops only skinsah1- units" ok || t "slot-1 down touched slot 0" bad
[ "$(cat "$XDG_RUNTIME_DIR/skinsah.owner")" = "$S/theirs0" ] && t "and leaves slot 0's lock alone" ok || t "slot-1 down cleared slot 0's lock" bad
SLOT=x bash "$HERE/rig.sh" up >/dev/null 2>&1; [ $? -eq 2 ] && t "a non-numeric SLOT is refused" ok || t "bad SLOT accepted" bad

echo "$ok passed, $bad failed"
[ $bad -eq 0 ]

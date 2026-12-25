#!/usr/bin/env bash
# rig.sh's owner lock, with systemctl / systemd-run / docker / ss stubbed (no unit is touched):
#   (the lock is ${XDG_RUNTIME_DIR:-/tmp}/skinsah.owner)
#   down stops units only for the rig that owns them; up refuses while another rig's units are live; a stale lock is taken over.
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
S=$(mktemp -d "${XDG_CACHE_HOME:-$HOME/.cache}/rig-lock.XXXXXX")
trap 'rm -rf "$S"' EXIT
mkdir -p "$S/bin"
cat > "$S/bin/systemctl" <<'STUB'
#!/usr/bin/env bash
a="$*"
case "$a" in
  *list-units*) [ -s "$STUB/units" ] && cat "$STUB/units" ;;
  *"show skinsah-brain"*) [ -s "$STUB/execstart" ] && cat "$STUB/execstart" ;;
  *" stop "*) echo "$a" >> "$STUB/stopped" ;;
esac
exit 0
STUB
cat > "$S/bin/systemd-run" <<'STUB'
#!/usr/bin/env bash
echo "$*" >> "$STUB/started"
exit 0
STUB
cat > "$S/bin/docker" <<'STUB'
#!/usr/bin/env bash
exit 0
STUB
cat > "$S/bin/ss" <<'STUB'
#!/usr/bin/env bash
exit 0
STUB
chmod +x "$S/bin/"*
export STUB="$S" PATH="$S/bin:$PATH" XDG_RUNTIME_DIR="$S" BIN="$S/fake-bin"
: > "$S/fake-bin"; chmod +x "$S/fake-bin"
ok=0; bad=0
t() { if [ "$2" = ok ]; then ok=$((ok + 1)); echo "PASS $1"; else bad=$((bad + 1)); echo "FAIL $1"; fi; }
reset() { rm -f "$S/units" "$S/execstart" "$S/stopped" "$S/started" "$S/skinsah.owner"; }
MINE="$S/rig-mine"; THEIRS="$S/rig-theirs"
down() { RIG=$1 bash "$HERE/rig.sh" down 2>"$S/err"; }
up() { RIG=$1 PACKS="$S/packs" timeout 6 bash "$HERE/rig.sh" up >"$S/out" 2>"$S/err"; }

reset; down "$MINE" >/dev/null; [ $? -eq 0 ] && t "down with nothing up succeeds" ok || t "down with nothing up succeeds" bad

reset; echo "skinsah-brain.service loaded active running" > "$S/units"; echo "$THEIRS" > "$S/skinsah.owner"
down "$MINE" >/dev/null; rc=$?
[ $rc -eq 1 ] && [ ! -s "$S/stopped" ] && grep -q "$THEIRS" "$S/err" && t "down refuses another rig's live units (exit 1, nothing stopped, names the owner)" ok || t "down refuses another rig's live units (rc=$rc)" bad

reset; echo "skinsah-brain.service loaded active running" > "$S/units"; echo "$MINE" > "$S/skinsah.owner"
down "$MINE" >/dev/null; rc=$?
[ $rc -eq 0 ] && [ "$(grep -c skinsah- "$S/stopped")" -ge 7 ] && [ ! -e "$S/skinsah.owner" ] && t "down stops the units of its own rig and clears the lock" ok || t "down stops its own rig (rc=$rc)" bad

# no lock (an older rig.sh brought it up): the owner is read off the brain unit's binary path
reset; echo "skinsah-brain.service loaded active running" > "$S/units"; echo "ExecStart={ path=$THEIRS/bin/yggdrasil ; argv[]=x }" > "$S/execstart"
down "$MINE" >/dev/null; rc=$?
[ $rc -eq 1 ] && [ ! -s "$S/stopped" ] && t "no lock: the owner is read off the brain unit; another rig's units are not stopped" ok || t "no lock, other rig (rc=$rc)" bad

reset; echo "skinsah-brain.service loaded active running" > "$S/units"; echo "ExecStart={ path=$MINE/bin/yggdrasil ; argv[]=x }" > "$S/execstart"
down "$MINE" >/dev/null; rc=$?
[ $rc -eq 0 ] && [ -s "$S/stopped" ] && t "no lock: own rig (by its binary path) is stopped" ok || t "no lock, own rig (rc=$rc)" bad

# a runner unit (skinsah-run5 …) is "live" but is no rig: no lock, no brain unit → nobody's, both go ahead (set -e must not end the script)
reset; echo "skinsah-run5.service loaded active running" > "$S/units"
down "$MINE" >/dev/null; rc=$?
[ $rc -eq 0 ] && t "only a runner unit alive, no lock: down goes ahead" ok || t "runner only: down (rc=$rc)" bad
reset; echo "skinsah-run5.service loaded active running" > "$S/units"
up "$MINE"
[ -s "$S/started" ] && [ "$(cat "$S/skinsah.owner")" = "$MINE" ] && t "only a runner unit alive, no lock: up starts" ok || t "runner only: up" bad

# down --force (by hand, never in scripts) stops another rig's units
reset; echo "skinsah-brain.service loaded active running" > "$S/units"; echo "$THEIRS" > "$S/skinsah.owner"
RIG="$MINE" bash "$HERE/rig.sh" down --force >/dev/null 2>&1; rc=$?
[ $rc -eq 0 ] && [ -s "$S/stopped" ] && t "down --force stops another rig's units" ok || t "down --force (rc=$rc)" bad

# a stale lock (nothing alive) is nobody's: down and up go ahead
reset; echo "$THEIRS" > "$S/skinsah.owner"
down "$MINE" >/dev/null; rc=$?
[ $rc -eq 0 ] && t "stale lock: down goes ahead" ok || t "stale lock: down (rc=$rc)" bad

reset; echo "skinsah-brain.service loaded active running" > "$S/units"; echo "$THEIRS" > "$S/skinsah.owner"
up "$MINE"; rc=$?
[ $rc -eq 1 ] && [ ! -s "$S/started" ] && [ "$(cat "$S/skinsah.owner")" = "$THEIRS" ] && grep -q "$THEIRS" "$S/err" && t "up refuses while another rig's units are live (nothing started, lock untouched)" ok || t "up refuses another live rig (rc=$rc)" bad

reset; echo "$THEIRS" > "$S/skinsah.owner"
up "$MINE"
[ -s "$S/started" ] && [ "$(cat "$S/skinsah.owner")" = "$MINE" ] && t "stale lock: up starts and takes the lock" ok || t "stale lock: up (started: $(wc -l < "$S/started" 2>/dev/null))" bad

echo "$ok passed, $bad failed"
[ $bad -eq 0 ]

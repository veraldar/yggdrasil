#!/bin/bash
# guest.sh — what sim/oom/squeeze-vm.sh runs, as root, in its throwaway machine (systemd, systemd-oomd and the desktop's
# own oomd rules are this host's). /vmout: the scripts in, the results out.
exec >/vmout/cmd.log 2>&1
set -u
U=$(stat -c %u /vmout/hub-units.new) NAME=$(id -un "$(stat -c %u /vmout/hub-units.new)")
R=/run/user/$U
bad=0
t() { if [ "$2" = 0 ]; then echo "PASS $1"; else bad=$((bad + 1)); echo "FAIL $1${3:+  [$3]}"; fi; }
as() { runuser -u "$NAME" -- env HOME=/rig/home XDG_RUNTIME_DIR="$R" "$@"; }
uc() { as systemctl --user "$@"; }
pid() { uc show "$1" -p MainPID --value; }
mkdir -p /rig/home /rig/pv /rig/conf /rig/hub/current/{bin,librarian} /rig/hub/logs /rig/sim
cp /vmout/stub.py /rig/hub/current/bin/yggdrasil; cp /vmout/stub.py /rig/hub/current/librarian/librarian.py; chmod +x /rig/hub/current/bin/yggdrasil
echo HOLD_MB=100 >/rig/conf/brain.env
chown -R "$U" /rig
rm -f /run/nologin # (the boot is far enough)
systemctl start "user@$U.service" || { echo "no user manager"; systemctl status "user@$U.service"; exit 1; }
echo "guest: $(uname -r), $(free -m | awk '/Mem/{m=$2} /Swap/{s=$2} END{print m" MB, swap "s" MB"}'), oomd $(systemctl is-active systemd-oomd)"
oomctl | sed -n '/Swap Monitored/,/^Memory Pressure Mon/p' | grep -m3 Path

units() { # old|new [ENV…] — the hub's unit files, written by that version of hub-units.sh, and two of its services started
  local v=$1; shift
  uc stop hub-brain hub-librarian 2>/dev/null; uc reset-failed 2>/dev/null
  rm -rf "$R/systemd/user"; install -d -o "$U" "$R/systemd" "$R/systemd/user"
  as env HUB_HOME=/rig/hub HUB_CONF=/rig/conf HUB_UNITS="$R/systemd/user" HUB_PV=/rig/pv HUB_SIM=/rig/sim NODE=/usr/bin/true "$@" bash "/vmout/hub-units.$v" render >/dev/null || echo "render $v failed"
  uc start hub-librarian hub-brain
  for _ in $(seq 50); do grep -q "holds" /rig/pv/brain.log 2>/dev/null && break; sleep 0.1; done
}
squeeze() { # the speech container's part: a system service that takes memory until 93 % of memory and swap is used, 12 s
  systemd-run -q --unit speech --collect -p StandardOutput=file:/vmout/squeeze.log python3 /vmout/squeeze.py
  while systemctl is-active -q speech; do
    sleep 0.5
  done
  SWAPPED=$(($(uc show hub-brain -p MemorySwapCurrent --value | sed 's/[^0-9]//g; s/^$/0/') / 1048576))
  echo "  the brain has $SWAPPED MB in swap (a candidate from $(($(awk '/SwapTotal/{print $2}' /proc/meminfo) / 20480)) MB on)"
  tail -n 1 /vmout/squeeze.log
}
after() { # empty the swap again
  uc stop hub-brain hub-librarian app-heavy.slice 2>/dev/null; swapoff /dev/vda; swapon /dev/vda; : >/rig/pv/brain.log
}
since() { date "+%Y-%m-%d %H:%M:%S"; }
oomd() { journalctl --since "$1" --no-pager -o cat -u systemd-oomd | grep -E "^Killed|^Marked" | grep -oE "(Killed|Marked) [^ ]+" | sed 's|/user.slice.*/||' | sort -u | tr '\n' ';'; }

ARMS=$(cat /vmout/arms 2>/dev/null)
case "${ARMS:-1234}" in *1*)
echo "== 1. the hub as it was: out of memory, the brain is the one that goes"
units old; b=$(pid hub-brain); t0=$(since); squeeze; sleep 1
echo "  oomd: $(oomd "$t0")"
[ "$(pid hub-brain)" != "$b" ] && oomd "$t0" | grep -q hub-brain; t "old units: systemd-oomd killed the brain (the defect)" $? "pid $b → $(pid hub-brain)"
after
;; esac

case "${ARMS:-1234}" in *2*)
echo "== 2. the hub in its slice: the same squeeze"
units new; b=$(pid hub-brain) l=$(pid hub-librarian); t0=$(since); squeeze; sleep 1
echo "  oomd: $(oomd "$t0")"
grep -q "held" /vmout/squeeze.log; t "the squeeze was as hard (over 90 % of memory and of swap, for 10 s and more)" $?
[ "$SWAPPED" -ge 13 ]; t "…with the brain as deep in swap: over the 5 % that made it a candidate" $? "$SWAPPED MB"
[ -n "$b" ] && [ "$b" != 0 ] && [ "$(pid hub-brain)" = "$b" ]; t "new units: the brain lives through it, same process" $? "pid $b → $(pid hub-brain)"
[ "$l" != 0 ] && [ "$(pid hub-librarian)" = "$l" ]; t "…and a second hub service too" $?
after
;; esac

case "${ARMS:-1234}" in *3*)
echo "== 3. …with a heavy job running: the job goes, the hub stays"
units new; b=$(pid hub-brain) l=$(pid hub-librarian); t0=$(since)
as bash /vmout/heavy.sh -m 512M -s 400M -n gate -- python3 /vmout/stub.py hold 100 >/vmout/job.log 2>&1 & j=$!
for _ in $(seq 50); do grep -q holds /vmout/job.log && break; sleep 0.1; done
squeeze; sleep 1
echo "  oomd: $(oomd "$t0")"
! kill -0 $j 2>/dev/null && oomd "$t0" | grep -q ygg-heavy.scope; t "systemd-oomd killed the heavy job" $? "$(tail -n 1 /vmout/job.log)"
[ "$(pid hub-brain)" = "$b" ] && [ "$(pid hub-librarian)" = "$l" ]; t "the brain and the librarian: same processes" $?
kill $j 2>/dev/null; wait $j; after
;; esac

case "${ARMS:-1234}" in *4*)
echo "== 4. a session's command fills the brain's own limit (300 MB here)"
child() { # what the child's oom score is raised by
  : >/rig/pv/brain.log; b=$(pid hub-brain); as sh -c "echo $1 >/rig/pv/score"; as kill -USR1 "$b"
  for _ in $(seq 100); do grep -q "child ended" /rig/pv/brain.log && break; [ "$(pid hub-brain)" != "$b" ] && break; sleep 0.1; done; sleep 2.5
}
units old; as systemctl --user set-property --runtime hub-brain MemoryMax=300M MemorySwapMax=0; child 500
[ "$(pid hub-brain)" != "$b" ]; t "old unit: the child is killed and systemd stops the brain with it (OOMPolicy)" $? "pid $b → $(pid hub-brain)"
after; units new HUB_BRAIN_MEM=300M HUB_BRAIN_SWAP=0; child 500
grep -q "child ended -9" /rig/pv/brain.log && [ "$(pid hub-brain)" = "$b" ]; t "new unit: only the child is killed" $? "$(tail -n 1 /rig/pv/brain.log), pid $b → $(pid hub-brain)"
c=/sys/fs/cgroup$(uc show hub-brain -p ControlGroup --value)
[ "$(cat "$c/memory.max")" = 314572800 ] && [ "$(cat "$c/memory.peak")" -le 314572800 ]; t "…and the unit held its limit" $? "max $(cat "$c/memory.max"), peak $(cat "$c/memory.peak")"
[ "$(cat "/proc/$(pid hub-brain)/oom_score_adj")" = 100 ]; t "the brain's own oom score is 100" $? "$(cat "/proc/$(pid hub-brain)/oom_score_adj")"
;; esac

[ $bad = 0 ] && echo "GUEST GREEN" || echo "GUEST RED ($bad)"
echo $bad >/vmout/exit

#!/usr/bin/env bash
# heavy-test.sh — scripts/heavy.sh on real units: two jobs never overlap, a job over its limit is killed alone and says
# so, a nested gate does not wait for itself, a killed wrapper gives the lock back, units a job starts are capped too.
# Uses its own names (a copy of heavy.sh with scope/slice/lock renamed), so it never waits for, or stops, a real job.
#   HEAVY=<file> tests another copy.  ~15 s, at most 300 MB. exit 0 = green
set -uo pipefail
HERE=$(cd "$(dirname "$(readlink -f "$0")")" && pwd)
T=$(mktemp -d "${XDG_CACHE_HOME:-$HOME/.cache}/heavy-test.XXXXXX")
export XDG_RUNTIME_DIR=${XDG_RUNTIME_DIR:-/run/user/$(id -u)}
N=hvt$$
H=$T/heavy.sh
sed -e "s/app-heavy\.slice/app-$N.slice/g; s/ygg-heavy\.scope/$N.scope/g; s/ygg-heavy\.lock/$N.lock/g; s/^    sleep 0\.2\$/    sleep 0.\$((RANDOM % 9))/" "${HEAVY:-$HERE/../scripts/heavy.sh}" >"$H"; chmod +x "$H"
unset YGG_HEAVY YGG_HEAVY_MEM YGG_HEAVY_SWAP
export YGG_JOB_SESSION=none # this test's own jobs, also when it runs in a unit (8. tests the marker)
trap 'systemctl --user stop "$N.scope" "app-$N.slice" 2>/dev/null; systemctl --user revert "app-$N.slice" 2>/dev/null; rm -rf "$T" "$XDG_RUNTIME_DIR/$N.lock" "$XDG_RUNTIME_DIR/$N.lock.by" "$XDG_RUNTIME_DIR/$N.lock.first" "$XDG_RUNTIME_DIR/$N.lock.next"' EXIT
bad=0
t() { if [ "$2" = 0 ]; then echo "PASS $1"; else bad=$((bad + 1)); echo "FAIL $1${3:+  [$3]}"; fi; }
hog='import sys,time
b=[]
for i in range(int(sys.argv[1])): b.append(b"x"*1048576)
print("held", len(b), flush=True)'

# 1. three at once: never two together
job='echo "start $1" >>"$0"; sleep 1; echo "end $1" >>"$0"'
for i in 1 2 3; do "$H" -m 100M -n "job$i" -- bash -c "$job" "$T/order" $i 2>>"$T/waits" & done; wait
t "three at once ran one after the other" "$(awk '$1=="start"{if(o)b=1;o=1} $1=="end"{o=0;n++} END{print (n==3&&!b)?0:1}' "$T/order")" "$(tr '\n' ' ' <"$T/order")"
grep -q "waits: one heavy job at a time. Running now: job" "$T/waits"; t "the ones waiting say for whom" $?

# 1b. first come, first served: a job that waits is not overtaken by later ones
"$H" -- sleep 2.5 & sleep 0.4
for i in 1 2 3 4; do "$H" -- bash -c 'echo $1 >>"$0"' "$T/line" $i 2>/dev/null & sleep 0.4; done; wait
[ "$(tr -d '\n' <"$T/line")" = 1234 ]; t "the ones waiting go in the order they came" $? "$(tr '\n' ' ' <"$T/line")"

#     (the copy pauses 0-0.8 s instead of 0.2 when it gives its turn back, as a busy machine does: a swap shows each time)
# 1d. a job that goes first starts after the one that runs, before the ones that wait, and they keep their order
"$H" -- sleep 3.5 & sleep 0.4
for i in 1 2 3 4 5 6; do "$H" -- bash -c 'echo $1 >>"$0"' "$T/first" $i 2>/dev/null & sleep 0.3; done
"$H" -f -- bash -c 'echo F >>"$0"; sleep 1.5' "$T/first" 2>/dev/null & wait
[ "$(tr -d '\n' <"$T/first")" = F123456 ]; t "a job that goes first is next, the others keep their order" $? "$(tr '\n' ' ' <"$T/first")"
# …and one that is killed while it waits holds nobody back
"$H" -- sleep 1.5 & sleep 0.3; "$H" -f -- true 2>/dev/null & f=$!; sleep 0.3; kill -9 $f; wait $f 2>/dev/null
timeout 15 "$H" -- true 2>/dev/null; t "one that goes first and dies holds nobody back" $?; wait

# 1c. a job that had to wait leaves nothing holding its caller's pipe (a tool reading its output would hang)
"$H" -- sleep 1 & sleep 0.3; t0=$SECONDS; "$H" -- true 2>&1 | cat >/dev/null; wait
[ $((SECONDS - t0)) -lt 15 ]; t "after a wait, the caller's pipe closes with the job" $? "$((SECONDS - t0)) s"

# 2. the limit is the kernel's, and the exit code is the job's
"$H" -m 100M -s 0 -- bash -c 'cat /sys/fs/cgroup$(cut -d: -f3 /proc/self/cgroup)/memory.max /sys/fs/cgroup$(cut -d: -f3 /proc/self/cgroup)/memory.swap.max; exit 7' >"$T/lim"; rc=$?
[ "$(tr '\n' ' ' <"$T/lim")" = "104857600 0 " ]; t "the job's cgroup holds memory.max 100M, swap 0" $? "$(tr '\n' ' ' <"$T/lim")"
[ $rc = 7 ]; t "its exit code comes through" $? "$rc"

# 3. over the limit: killed, said, non-zero; under it: fine (so the kill is the limit's doing)
"$H" -m 100M -s 0 -- python3 -c "$hog" 60 >"$T/ok" 2>"$T/ok.err"; rc=$?
[ $rc = 0 ] && grep -q "held 60" "$T/ok"; t "60 MB under a 100M limit runs" $? "rc $rc"
"$H" -m 100M -s 0 -n greedy -- python3 -c "$hog" 300 >"$T/big" 2>"$T/big.err"; rc=$?
[ $rc != 0 ] && ! grep -q held "$T/big"; t "300 MB under a 100M limit is killed" $? "rc $rc"
grep -q "greedy was KILLED for memory: over its limit (100M" "$T/big.err"; t "…and it says why" $? "$(tail -1 "$T/big.err")"

# 4. a unit the job starts in the slice counts in the same limit
"$H" -m 100M -s 0 -- systemd-run --user --wait --pipe -q --collect --slice="app-$N.slice" python3 -c "$hog" 300 >"$T/unit" 2>&1; rc=$?
[ $rc != 0 ] && ! grep -q held "$T/unit"; t "a unit started by the job is held by the job's limit" $? "rc $rc"

# 5. nested: at once, by the env and (env cleared) by the cgroup
timeout 10 "$H" -- "$H" -- true; t "a gate inside a gate does not wait for itself" $?
timeout 10 "$H" -- env -i PATH="$PATH" "$H" -- true; t "…with its environment cleared too" $?

# 6. a wrapper killed with -9: the next job starts, and the left-over is gone first
"$H" -- bash -c 'echo $$ >"$0"; sleep 300' "$T/left" & w=$!
for _ in $(seq 50); do [ -s "$T/left" ] && break; sleep 0.1; done
kill -9 $w; wait $w 2>/dev/null
timeout 20 "$H" -- true 2>"$T/after"; rc=$?
[ $rc = 0 ] && grep -q "left running" "$T/after" && ! kill -0 "$(cat "$T/left")" 2>/dev/null; t "a killed wrapper gives the lock back, its left-over is stopped" $? "rc $rc"

# 7. stopped from outside (a tool's timeout): the job goes too
"$H" -- bash -c 'echo $$ >"$0"; exec sleep 300' "$T/term" & w=$!
for _ in $(seq 50); do [ -s "$T/term" ] && break; sleep 0.1; done
kill -TERM $w; wait $w; rc=$?
[ $rc != 0 ] && ! kill -0 "$(cat "$T/term")" 2>/dev/null; t "SIGTERM to the wrapper ends the job" $? "rc $rc"

# 8. everything a job starts says whose it is (R1228-3), with the session id unset like a release's gates do it; a job in
#    a unit of its own that nobody claims is refused, and runs once it is claimed
#    (the child is read once it IS sleep: during its exec the environ is empty or refused, 29 reads of 300 on 12-28)
marks='sleep 20 & p=$!; for _ in $(seq 200); do e=; [ "$(cat /proc/$p/comm 2>/dev/null)" != sleep ] || e=$({ tr "\0" "\n" </proc/$p/environ; } 2>/dev/null); [ -z "$e" ] || break; sleep 0.05; done; grep -E "^(YGG_JOB_SESSION|YGGDRASIL_SESSION_ID)=" <<<"$e" | sort | tr "\n" " "; kill $p'
got=$(env -u YGG_JOB_SESSION YGGDRASIL_SESSION_ID=ses_hvt "$H" -- env -u YGGDRASIL_SESSION_ID bash -c "$marks" 2>&1)
[ "$got" = "YGG_JOB_SESSION=ses_hvt " ]; t "a job's children say whose they are, the session id unset" $? "$got"
got=$(env -u YGG_JOB_SESSION YGGDRASIL_SESSION_ID=ses_hvt bash -c 'unset YGGDRASIL_SESSION_ID; "$0" -- bash -c "$1"; true' "$H" "$marks" 2>&1)
[ "$got" = "YGG_JOB_SESSION=ses_hvt " ]; t "…also when the caller unset it before the job" $? "$got"
unit() { systemd-run --user --wait --pipe -q --collect "$@" 2>&1 </dev/null; }
got=$(unit "$H" -n lost -- echo ran); rc=$?
[ $rc = 64 ] && ! grep -qx ran <<<"$got" && grep -q "lost not started: .*YGG_JOB_SESSION" <<<"$got"; t "a job in a unit nobody claims is refused, and it says what to add" $? "rc $rc $got"
got=$(unit --setenv=YGG_JOB_SESSION=ses_hvt "$H" -- bash -c "$marks"); rc=$?
[ $rc = 0 ] && [ "$got" = "YGG_JOB_SESSION=ses_hvt " ]; t "claimed, it runs and its children say so" $? "rc $rc $got"
env -u YGG_JOB_SESSION YGGDRASIL_SESSION_ID=ses_hvt "$HERE/../scripts/detach-job.sh" -o "$T/dj" "$N-dj" -- "$H" -- bash -c "$marks; sleep 1" >/dev/null 2>&1
for _ in $(seq 100); do grep -q ses_hvt "$T/dj" 2>/dev/null && break; sleep 0.1; done
grep -q "YGG_JOB_SESSION=ses_hvt" "$T/dj"; t "detach-job.sh claims its unit for the session" $? "$(cat "$T/dj" 2>/dev/null)"

[ $bad = 0 ] && echo "heavy-test: GREEN" || { echo "heavy-test: RED ($bad)"; exit 1; }

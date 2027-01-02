#!/usr/bin/env bash
# heavy.sh [-m MEM] [-s SWAP] [-n NAME] [-f] [--] CMD [ARGS…] — a heavy job (a test gate, a rig, board routing) runs ALONE on
# this machine and inside a memory limit. Exit code = the job's.
#
# Why (R1227-9): 12-25 17:05 ten voice tests side by side, 12-26 18:05 three Java board routers beside test gates and
# rigs, filled memory and swap together, and systemd-oomd killed the home brain. Two rules, both the kernel's:
#   one at a time  a lock for the whole login (every worktree, every root's sessions); the next one waits and says for
#                  whom. The lock is this wrapper's: a job that dies, or is killed, gives it back.
#   a limit        the job runs in ygg-heavy.scope inside app-heavy.slice, both capped at MEM of memory + SWAP of swap
#                  (default 6G + 1G). Over it, the job is killed, nothing else. Units the job starts itself belong in
#                  the slice too (`systemd-run --slice=app-heavy.slice`, see sim/heavy.py), so they count.
# The slice is under app.slice on purpose: when the whole machine runs out, systemd-oomd takes the job, never the hub
# (its units are in hub.slice, scripts/hub-units.sh).
#
#   -m / YGG_HEAVY_MEM · -s / YGG_HEAVY_SWAP   the limits        -n   the name the ones waiting see
#   YGG_JOB_SESSION    whose job it is (R1228-3): the brain shows that session as waiting for its job, not as stalled, and
#                      does not close it. Set here from the session id of this shell or of one above it, on everything
#                      the job starts, so a gate may unset YGGDRASIL_SESSION_ID. A bare `systemd-run` starts with no
#                      id at all: there the job is refused until it says whose it is ("none" = nobody's).
#   -f / YGG_HEAVY_FIRST=1   to the front of the line: after the job that runs now, before the ones that wait. For the
#                      release gates the owner asked for in the schedule, nothing else: "run everything now", and "now"
#                      under one piece. Two -f jobs have no order between them.
#   nested (a gate that runs another gate)     no second lock: it is inside the first one's limit already
#   no user systemd (CI, a VM, macOS)          no limit to give: the job runs as it is, said on stderr
# When the job ends, what it left running in the scope is stopped: a rig that must stay up does not go through here.
# In a script, first line after `set`:   [ -n "${YGG_HEAVY:-}" ] || exec "<repo>/scripts/heavy.sh" -n "${0##*/}" bash "$0" "$@"
set -uo pipefail
MEM=${YGG_HEAVY_MEM:-6G} SWAP=${YGG_HEAVY_SWAP:-1G} NAME="" FIRST=${YGG_HEAVY_FIRST:-}
while [ $# -gt 0 ]; do
  case $1 in
    -m) MEM=${2:?-m needs a size}; shift 2 ;;
    -s) SWAP=${2:?-s needs a size}; shift 2 ;;
    -n) NAME=${2:?-n needs a name}; shift 2 ;;
    -f) FIRST=1; shift ;;
    --) shift; break ;;
    -*) echo "heavy: unknown option $1" >&2; exit 64 ;;
    *) break ;;
  esac
done
[ $# -gt 0 ] || { echo "usage: heavy.sh [-m MEM] [-s SWAP] [-n NAME] [-f] [--] CMD [ARGS…]" >&2; exit 64; }
SLICE=app-heavy.slice SCOPE=ygg-heavy.scope
[ -n "$NAME" ] || NAME=$(basename "$1")
say() { echo "heavy: $*" >&2; }

# inside a heavy job already: by the cgroup too (a job may clear its environment)
if [ -n "${YGG_HEAVY:-}" ] || grep -q "/$SLICE/" /proc/self/cgroup 2>/dev/null; then YGG_HEAVY=1 exec "$@"; fi

export XDG_RUNTIME_DIR=${XDG_RUNTIME_DIR:-/run/user/$(id -u)}
if ! command -v systemd-run >/dev/null || ! command -v flock >/dev/null || ! systemctl --user show-environment >/dev/null 2>&1; then
  say "no user systemd here — $NAME runs with no memory limit and no lock"
  YGG_HEAVY=1 exec "$@"
fi

# whose job (12-27: a release's gates ran for hours in units with no id, and the coordinator pushed their "stalled" session five times)
p=$$
while [ -z "${YGG_JOB_SESSION:-}" ] && [ "${p:-0}" -gt 1 ]; do
  YGG_JOB_SESSION=$(tr '\0' '\n' <"/proc/$p/environ" 2>/dev/null | sed -n 's/^\(YGG_JOB_SESSION\|YGGDRASIL_SESSION_ID\)=\(..*\)/\2/p' | head -n 1)
  p=$(sed 's/^.*) //' "/proc/$p/stat" 2>/dev/null | cut -d' ' -f2)
done
if [ -n "${YGG_JOB_SESSION:-}" ]; then
  export YGG_JOB_SESSION
elif [ ! -t 0 ] && grep -qE '/user@[0-9]+\.service/.*\.service$' /proc/self/cgroup; then
  say "$NAME not started: it runs in a unit of its own and nothing says which session it belongs to, so the brain would call that session stalled while this runs. Start the unit with --setenv=YGG_JOB_SESSION=<session id> (scripts/detach-job.sh does), or put YGG_JOB_SESSION=<session id> in front of heavy.sh; YGG_JOB_SESSION=none when it is nobody's"
  exit 64
fi

LOCK=$XDG_RUNTIME_DIR/ygg-heavy.lock
# who has it: the holder writes its line just after it takes the lock, so a line from a process that is gone is the last one's
holder() {
  local by pid
  for _ in $(seq 30); do
    by=$(cat "$LOCK.by" 2>/dev/null) pid=$(sed -n 's/.*pid \([0-9]*\),.*/\1/p' <<<"$by")
    if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then echo "$by"; return; fi
    sleep 0.1
  done
  echo "a job that left no name"
}
exec 9>>"$LOCK" 8>>"$LOCK.first" 7>>"$LOCK.next"
# a job that goes first holds .first (shared) from here until it has its turn. The others stand in a line of their own
# (.next): only its head asks for the lock, gives it back while one goes first, and asks again. It keeps its place in the
# line meanwhile, so nobody can swap with it (12-31: they all gave it back and slept, and two swapped on a busy machine)
[ -z "$FIRST" ] || flock -s 8
turn() { # [-n]: the lock, unless one goes first
  [ -n "$FIRST" ] || flock "$@" 7 || return 1
  while flock "$@" 9; do
    if [ -n "$FIRST" ] || flock -n 8; then flock -u 8; flock -u 7; return 0; fi
    flock -u 9
    [ $# = 0 ] || { flock -u 7; return 1; }
    sleep 0.2
  done
  flock -u 7
  return 1
}
if ! turn -n; then
  t0=$SECONDS
  say "$NAME waits: one heavy job at a time. Running now: $(holder)"
  # (the ticker's sleep outlives it: it must not hold the caller's pipe open)
  # one blocking wait keeps this job's place in the line (a wait with a timeout goes to the back at each round)
  (while sleep 60 </dev/null >/dev/null 2>&1 && kill -0 $$ 2>/dev/null; do say "$NAME still waits ($(((SECONDS - t0) / 60)) min) for: $(holder)"; done) 9>&- 8>&- 7>&- &
  tick=$!
  turn || { say "the lock $LOCK cannot be taken"; exit 1; }
  kill $tick 2>/dev/null; wait $tick 2>/dev/null
  say "$NAME starts after $((SECONDS - t0)) s"
fi
echo "$NAME, wrapper pid $$, since $(date +%H:%M:%S), from $PWD" >"$LOCK.by"

# the lock is ours, so whatever still sits in the scope was left by a job whose wrapper was killed
if systemctl --user is-active -q $SCOPE; then say "stopping what an earlier heavy job left running"; systemctl --user stop $SCOPE; fi
systemctl --user reset-failed $SCOPE 2>/dev/null
systemctl --user set-property --runtime $SLICE MemoryMax="$MEM" MemorySwapMax="$SWAP" || { say "no limit on $SLICE — not started"; exit 1; }

# 9>&- : the lock stays with this wrapper, a child that outlives the job cannot hold it. OOMPolicy=stop: over the limit
# the whole job ends, not one process of it with the rest hanging.
systemd-run --user --scope -q --unit=$SCOPE --slice=$SLICE -p MemoryMax="$MEM" -p MemorySwapMax="$SWAP" -p OOMPolicy=stop \
  env YGG_HEAVY=1 "$@" <&0 9>&- 8>&- 7>&- &
job=$!
trap 'kill -TERM $job 2>/dev/null' TERM INT HUP
wait $job; rc=$?
while kill -0 $job 2>/dev/null; do wait $job; rc=$?; done
if [ "$(systemctl --user show $SCOPE -p Result --value 2>/dev/null)" = oom-kill ]; then
  say "$NAME was KILLED for memory: over its limit ($MEM + $SWAP swap; -m or YGG_HEAVY_MEM raises it), or the whole machine ran out (journalctl -u systemd-oomd)"
  [ $rc -ne 0 ] || rc=137
fi
systemctl --user stop $SCOPE 2>/dev/null
systemctl --user reset-failed $SCOPE 2>/dev/null
exit $rc

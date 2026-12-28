#!/usr/bin/env bash
# detach-job.sh [-o LOGFILE] UNIT -- CMD [ARGS…]
# Start a job that must outlive your turn AND a brain deploy, in a systemd user unit of its own.
#
# Why: hub-brain.service runs with KillMode=control-group, so every restart kills every process in
# its cgroup — and everything a session's bash starts lives there. `nohup`, `setsid`, `disown` and
# `&` change the process group, session or parent, never the cgroup: they die at the next deploy.
# `systemd-run --user` puts the job in its own cgroup (app.slice/UNIT.service), outside the brain's.
#
# After launching, this checks what "restart-proof" really means: the unit is active and the job's
# /proc/<pid>/cgroup ends in /UNIT.service. Exit 0 only if both hold; prints one status line.
# Stop the job with:  systemctl --user stop UNIT        See it:  systemctl --user status UNIT
# A transient unit does not survive a reboot of the host (only a brain restart).
set -euo pipefail
LOG=""
if [ "${1:-}" = -o ]; then LOG=${2:?-o needs a file}; shift 2; fi
UNIT=${1:?unit name}; shift
[ "${1:-}" = -- ] && shift
[ $# -gt 0 ] || { echo "detach-job: no command" >&2; exit 2; }
UNIT=${UNIT%.service}
props=()
# 12-18: the session's id rides along (hub-units.sh's hold check reads it; systemd-run starts a clean env)
[ -z "${YGGDRASIL_SESSION_ID:-}" ] || props+=(--setenv="YGGDRASIL_SESSION_ID=$YGGDRASIL_SESSION_ID")
# R1228-3: and whose job it is, also when the caller unset the id for its tests (the brain shows the session as waiting)
JOB=${YGG_JOB_SESSION:-${YGGDRASIL_SESSION_ID:-}}
[ -z "$JOB" ] || props+=(--setenv="YGG_JOB_SESSION=$JOB")
[ -n "$LOG" ] && props+=(-p "StandardOutput=append:$LOG" -p "StandardError=append:$LOG")
systemd-run --user --unit "$UNIT" --collect -q -p WorkingDirectory="$PWD" "${props[@]}" -- "$@"
for _ in $(seq 1 20); do
  systemctl --user is-active -q "$UNIT" && break
  sleep 0.1
done
systemctl --user is-active -q "$UNIT" || { echo "detach-job: $UNIT is not active (systemctl --user status $UNIT)" >&2; exit 1; }
pid=$(systemctl --user show -p MainPID --value "$UNIT")
cg=$(cat "/proc/$pid/cgroup" 2>/dev/null || true)
case "$cg" in
  */"$UNIT".service) echo "detach-job: $UNIT active, main pid $pid, cgroup $cg" ;;
  *) echo "detach-job: $UNIT pid $pid is NOT in its own cgroup: $cg" >&2; exit 1 ;;
esac

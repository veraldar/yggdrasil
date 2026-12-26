#!/usr/bin/env bash
# sim/release-check-timer-e2e.sh — R1226-27: a waiting release check keeps its time through later deploys.
# Every deploy runs `systemctl --user daemon-reload` (hub-units.sh render), and systemd starts an
# --on-active wait again at each reload: on 12-25 nine checks slid to 01:00:24. This runs hub-units.sh's own
# release_check_later in a throwaway container (Arch, systemd as PID 1, its own --user manager; this machine's
# manager is never reloaded), reloads three times while the check waits, and looks at when it ran.
#
#   sim/release-check-timer-e2e.sh [hub-units.sh]    exit 0 = on time · 1 = late, twice or never · 2 = no rig
# A hub-units.sh without release_check_later (before the fix) is run with the systemd-run line of its deploy().
set -uo pipefail
HERE=$(cd "$(dirname "$(readlink -f "$0")")" && pwd)
SCRIPT=$(readlink -f "${1:-$HERE/../scripts/hub-units.sh}")
WAIT=12
C=release-check-timer-$$
T=$(mktemp -d)
trap 'docker rm -f "$C" >/dev/null 2>&1; rm -rf "$T"' EXIT

{
  echo "P=rct HUB=/hub; export HUB_RELEASE_CHECK_S=$WAIT"
  if grep -q '^release_check_later()' "$SCRIPT"; then
    sed -n '/^release_check_later()/,/^}/p' "$SCRIPT"
  else
    echo 'release_check_later() { local id=$1 t_deploy=$2'
    sed -n '/systemd-run --user .*--on-active=62min/,/--post/p' "$SCRIPT" | sed "s/62min/${WAIT}s --timer-property=AccuracySec=1s/"
    echo '}'
  fi
} >"$T/fn.sh"
grep -q 'systemd-run --user' "$T/fn.sh" || { echo "no release-check timer in $SCRIPT"; exit 2; }

docker run -d --name "$C" --privileged --cgroupns=private --tmpfs /run --tmpfs /tmp archlinux:latest /usr/lib/systemd/systemd >/dev/null || exit 2
in_c() { docker exec -e XDG_RUNTIME_DIR=/run/user/0 "$C" "$@"; }
for _ in $(seq 60); do in_c systemctl start user@0.service >/dev/null 2>&1 && in_c systemctl --user list-units >/dev/null 2>&1 && break; sleep 0.5; done
in_c systemctl --user list-units >/dev/null 2>&1 || { echo "no user manager in the container"; exit 2; }
# the check's program: writes down when it ran, and with what
docker exec "$C" sh -c 'mkdir -p /hub/current/scripts && printf "#!/bin/sh\necho \$(date +%%s) \"\$@\" >>/hub/ran\n" >/usr/bin/python3 && chmod +x /usr/bin/python3'
docker cp -q "$T/fn.sh" "$C:/fn.sh"

t0=$(in_c date +%s)
in_c bash -c '. /fn.sh; release_check_later rel-1 1798227481076' || { echo "systemd-run failed"; exit 2; }
for _ in 1 2 3; do sleep 3; in_c systemctl --user daemon-reload; done
# late = the wait began again at the last reload: ~t0 + 9 + WAIT. Look past that, so late, twice and never differ
while [ $(($(in_c date +%s) - t0)) -lt $((WAIT + 14)) ]; do sleep 1; done
ran=$(in_c cat /hub/ran 2>/dev/null)
left=$(in_c systemctl --user list-timers --all --no-legend 'rct-*' | grep -c rct-)
at=$(($(head -1 <<<"${ran:-0}" | cut -d' ' -f1) - t0))
echo "due $WAIT s after the deploy, three reloads at ~3, 6, 9 s; ran: ${ran:-never} (after $at s); timers left: $left"
if [ "$(grep -c . <<<"$ran")" = 1 ] && [ "$at" -ge $((WAIT - 1)) ] && [ "$at" -le $((WAIT + 3)) ] && [ "$left" = 0 ] &&
  [[ $ran == *"release-check rel-1 1798227481076 --post" ]]; then
  echo "PASS a release check keeps its time through later deploys"
else
  echo "FAIL a release check keeps its time through later deploys"
  exit 1
fi

#!/usr/bin/env bash
# root-switch-app-e2e.sh [APP_DIR] — switch roots by voice, the phone's part (build B3, plan
# ~/Work/root-switch/PLAN-root-switch.md "The phone's flow"; spec root-switch-spec.md rev 4 S1–S6):
# branch/e2e/root-switch.spec.ts RS-1…RS-9 on the BUILT app against a stand-in home brain (home +
# thor/hub/loki MAIN proxies, C3 scripted) and stand-in voice agents on a PRIVATE LiveKit (docker,
# root-switch-livekit.yaml: 17980/17981, udp 18000-18020). Nothing live is touched.
#   APP_DIR  built app (release layout with server.mjs, or branch/ after `next build`); default branch/
#   RS_REPEAT=N  run the spec N times (timing-sensitive: the 1.5 s race) · RS_GREP=… only those tests
# The verdict is the last line: "== ROOT-SWITCH APP: GREEN|RED".
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
APP=$(cd "${1:-$ROOT/branch}" && pwd)
for d in "$HOME/.local/bin" "$HOME/.local/share/mise/installs/node/latest/bin"; do [ -d "$d" ] && PATH="$d:$PATH"; done
export PATH TMPDIR=${TMPDIR:-$HOME/.cache/tmp}
mkdir -p "$TMPDIR"
LK=rs-app-livekit
OUT=$HOME/.cache/root-sim/root-switch-app-e2e
mkdir -p "$OUT"
[ -f "$APP/.next/BUILD_ID" ] || { echo "no app build in $APP"; echo "== ROOT-SWITCH APP: RED"; exit 1; }
echo "== app $APP (BUILD_ID $(cat "$APP/.next/BUILD_ID")) · $(date +%T)"

started=0
if ! docker ps --format '{{.Names}}' | grep -qx "$LK"; then
  if ss -ltn | grep -q ':17980 '; then echo ":17980 is taken by something else"; echo "== ROOT-SWITCH APP: RED"; exit 1; fi
  # a --rm container of the previous run may still be going away
  for _ in $(seq 1 20); do docker ps -a --format '{{.Names}}' | grep -qx "$LK" || break; sleep 0.5; done
  docker run -d --rm --name "$LK" --network host -v "$HERE/root-switch-livekit.yaml:/etc/livekit.yaml:ro" \
    livekit/livekit-server:latest --config /etc/livekit.yaml >/dev/null || { echo "== ROOT-SWITCH APP: RED (no LiveKit)"; exit 1; }
  started=1
  for _ in $(seq 1 40); do curl -sf -m 1 http://127.0.0.1:17980/ >/dev/null && break; sleep 0.25; done
fi
export SV_APP="$APP" SV_LK_URL=ws://127.0.0.1:17980 SV_LK_KEY=rskey SV_LK_SECRET=rs-rig-secret-0123456789abcdef0123456789

cd "$ROOT/branch" || exit 1
rc=0
for i in $(seq 1 "${RS_REPEAT:-1}"); do
  echo "== run $i $(date +%T)"
  timeout 900 npx playwright test -c playwright.root-switch.config.ts --output="$OUT/pw-$i" ${RS_GREP:+--grep "$RS_GREP"} || rc=1
done

[ $started = 1 ] && docker stop "$LK" >/dev/null 2>&1
[ $rc = 0 ] && echo "== ROOT-SWITCH APP: GREEN $(date +%T)" || echo "== ROOT-SWITCH APP: RED $(date +%T)"
exit $rc

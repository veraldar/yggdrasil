#!/usr/bin/env bash
# tts-twice-e2e.sh [APP_DIR] [playwright args…] — one speech, asked once and made once, heard however slow its
# first sound (12-25 16:36). branch/e2e/tts-asked-twice.spec.ts on the BUILT app (default branch/; A/B: a COPY
# of a release's app dir), with a private LiveKit for its hands-free arms: loopback, ports 17840/17841, udp
# 17960-17979 — beside visibility-e2e.sh's and duplex-e2e.sh's 17880, never the live one.
# The verdict is the last line: "== TTS-TWICE: GREEN|RED".
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
APP=$(cd "${1:-$ROOT/branch}" && pwd); shift || true
for d in "$HOME/.local/share/mise/installs/node/latest/bin"; do [ -d "$d" ] && PATH="$d:$PATH"; done
export PATH TMPDIR=${TMPDIR:-$HOME/.cache/tmp}
mkdir -p "$TMPDIR"
[ -f "$APP/.next/BUILD_ID" ] || { echo "no app build in $APP"; echo "== TTS-TWICE: RED"; exit 1; }
if ss -ltn | grep -q ':17840 '; then echo ":17840 is taken"; echo "== TTS-TWICE: RED"; exit 1; fi
LK=sv-tts-livekit-$$
CFG=$(mktemp -d)
sed -e 's/17880/17840/' -e 's/17881/17841/' -e 's/17900/17960/' -e 's/17920/17979/' "$HERE/visibility-livekit.yaml" >"$CFG/lk.yaml"
trap 'docker stop "$LK" >/dev/null 2>&1; rm -r "$CFG"' EXIT
docker run -d --rm --name "$LK" --network host -v "$CFG/lk.yaml:/etc/livekit.yaml:ro" \
  livekit/livekit-server:latest --config /etc/livekit.yaml >/dev/null || { echo "== TTS-TWICE: RED (no LiveKit)"; exit 1; }
for _ in $(seq 1 40); do curl -sf -m 1 http://127.0.0.1:17840/ >/dev/null && break; sleep 0.25; done
export SV_APP="$APP" SV_LK_URL=ws://127.0.0.1:17840 SV_LK_KEY=svkey SV_LK_SECRET=sv-rig-secret-0123456789abcdef0123456789
cd "$ROOT/branch" || exit 1
rc=0
npx playwright test --config=playwright.tts-twice.config.ts "$@" || rc=1
[ $rc = 0 ] && echo "== TTS-TWICE: GREEN $(date +%T)" || echo "== TTS-TWICE: RED $(date +%T)"
exit $rc

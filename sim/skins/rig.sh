#!/usr/bin/env bash
# rig.sh up|down — the skins app-host twin. Same parts as sim/skin-phase0/rig.sh (a scratch brain on the mock model,
# the framed speech door, the worktree's `next start`; BIFROST_AUTH=tailnet, loopback only), on this session's ports:
#   app :8300 (the candidate build) · brain :4300 · mock :4301 · door :4302 · dummy LiveKit :4303 · baseline app :4304
#   BRAIN_MODE=shim (default)  the brain answers on :4305 and sim/skins/brain-shim.mjs on :4300 answers the skin routes
#                              (ygg-skin/1 §7.1) in front of it — for a brain that has none yet;
#   BRAIN_MODE=real            BIN is a brain with skins (branch skins-brain): it answers on :4300 itself, with
#                              YGG_SKIN_ALLOW_DIR=1 so the e2e can install packs from a folder.
# YGG_DOOR_TOKEN_FILE is ALWAYS set (a scratch brain without it reads the LIVE door token).
# Packs: node sim/skins/make-packs.mjs ~/.cache/skins-apphost/packs first (never in the repo).
#   BASE_WT=<worktree of the branch point>  also serves it on :4304 over the same brain (the flag-off comparison)
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
WT=${WT:-$(cd "$HERE/../.." && pwd)}
T=${RIG:-$HOME/.cache/skins-apphost/rig}
PACKS=${PACKS:-$HOME/.cache/skins-apphost/packs}
BIN=${BIN:-$HOME/.local/share/yggdrasil/hub/current/bin/yggdrasil}
MODE=${BRAIN_MODE:-shim}
UNITS="skinsah-base skinsah-app skinsah-shim skinsah-door skinsah-brain skinsah-mock"
if [ "${1:-up}" = down ]; then
  for u in $UNITS; do systemctl --user stop $u 2>/dev/null || true; systemctl --user reset-failed $u 2>/dev/null || true; done
  echo down; exit 0
fi
for p in 4300 4301 4302 4304 4305 8300; do ss -ltn | grep -q "127.0.0.1:$p " && { echo "port $p taken"; exit 1; }; done
rm -rf "$T"; mkdir -p "$T/data" "$T/work" "$T/artifacts" "$T/bin"
cp -f "$BIN" "$T/bin/yggdrasil"
echo "rig-door-token-$(date +%s)" > "$T/door-token"; chmod 600 "$T/door-token"
NODE=$(command -v node)
run() { local u=$1 log=$2; shift 2; systemd-run --user --unit "$u" --collect -q -p StandardOutput=append:$log -p StandardError=append:$log "$@"; }
BRAIN_PORT=4300; [ "$MODE" = shim ] && BRAIN_PORT=4305
run skinsah-mock "$T/mock.log" python3 "$WT/root/mock/mock_upstream.py" 4301
run skinsah-door "$T/door.log" "$NODE" "$WT/sim/voice-marks/door.mjs" 4302 framed
echo '{"agent":{}}' > "$T/agents.json"
run skinsah-brain "$T/brain.log" --working-directory="$T/work" \
  -E PATH="$HERE/fake-harness:$PATH" -E HOME="$T/work" \
  -E YGG_UPSTREAM_BASE_URL=http://127.0.0.1:4301 -E YGG_UPSTREAM_STYLE=anthropic -E YGG_UPSTREAM_API_KEY=mock -E YGG_UPSTREAM_MODEL=mock \
  -E E2E_BRAIN_API=http://127.0.0.1:$BRAIN_PORT -E YGG_LISTEN=127.0.0.1:$BRAIN_PORT -E YGG_DATA_DIR="$T/data" -E YGG_PROFILES="$T/agents.json" \
  -E YGG_PROJECT_DIR="$T/work" -E YGG_ROOT_NAME=skin0 -E YGG_DOOR_TOKEN_FILE="$T/door-token" -E YGG_WAKE_DEBOUNCE_MS=400 \
  -E YGG_SKIN_ALLOW_DIR=1 -E YGG_ARTIFACTS_DIR="$T/artifacts" \
  "$T/bin/yggdrasil"
for _ in $(seq 1 60); do curl -sf -m 1 http://127.0.0.1:$BRAIN_PORT/session >/dev/null && break; sleep 0.5; done
if [ "$MODE" = shim ]; then
  run skinsah-shim "$T/shim.log" -E SHIM_INSTALLED=${SHIM_INSTALLED:-template,duo,tinylive,vanta,neverready,nokind,badhash,echolive} -E SHIM_PEER=${SHIM_PEER:-1} -E YGG_ROOT_NAME=skin0 \
    "$NODE" "$HERE/brain-shim.mjs" 4300 4305 "$PACKS" "$T/shim-state.json"
  for _ in $(seq 1 40); do curl -sf -m 1 http://127.0.0.1:4300/skins >/dev/null && break; sleep 0.25; done
fi
if [ "$MODE" = real ]; then
  # the brain holds the packs the shim lists as installed: installed by folder through the door (home-only, YGG_SKIN_ALLOW_DIR=1),
  # except `extra` (left for the registry-line install) and `badhash`/`nokind` (a brain refuses them, so its bytes are put in the library
  # folder as a disk that was altered (nokind: the brain's static checks refuse it too) — the app's own hash check is what the e2e looks at)
  TOK=$(cat "$T/door-token")
  python3 - "$PACKS" "$T" "$TOK" <<'PY'
import json, os, shutil, sys, urllib.request
packs, rig, tok = sys.argv[1:4]
for p in json.load(open(os.path.join(packs, 'index.json'))):
    d = os.path.join(packs, p['sha'])
    if p['name'] == 'extra':
        continue
    if p['name'] in ('badhash', 'nokind'):
        shutil.copytree(d, os.path.join(rig, 'data', 'skins', p['sha']), dirs_exist_ok=True)
        continue
    req = urllib.request.Request('http://127.0.0.1:4300/skins/install', json.dumps({'dir': d}).encode(), {'content-type': 'application/json', 'x-ygg-door': tok})
    try:
        print('install', p['name'], urllib.request.urlopen(req, timeout=60).status)
    except Exception as e:
        print('install', p['name'], 'FAILED', e, getattr(e, 'read', lambda: b'')()[:200])
PY
fi
app() { # unit port dir
  run "$1" "$T/$1.log" --working-directory="$3/branch" \
    -E NODE_ENV=production -E PORT="$2" -E HOST=127.0.0.1 -E BIFROST_AUTH=tailnet \
    -E OPENCODE_URL=http://127.0.0.1:4300 -E YGG_DOOR_TOKEN_FILE="$T/door-token" -E ARTIFACTS_DIR="$T/artifacts" -E BIFROST_MAIN_TITLE='[MAIN]' \
    -E SPEACHES_URL=http://127.0.0.1:4302 \
    -E LIVEKIT_URL=ws://127.0.0.1:4303 -E LIVEKIT_API_KEY=rigkey -E LIVEKIT_API_SECRET=rig-secret-that-is-long-enough-0123456789 \
    "$NODE" node_modules/next/dist/bin/next start -p "$2" -H 127.0.0.1
  for _ in $(seq 1 80); do curl -sf -m 2 http://127.0.0.1:$2/ >/dev/null && break; sleep 0.5; done
}
app skinsah-app 8300 "$WT"
[ -n "${BASE_WT:-}" ] && app skinsah-base 4304 "$BASE_WT"
MAIN=$(curl -sf -m 20 -X POST http://127.0.0.1:8300/api/onboard -H 'content-type: application/json' -d '{"step":"main"}')
SID=$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["id"])' "$MAIN")
echo "$SID" > "$T/main-id"
echo "rig up ($MODE): app :8300 ${BASE_WT:+base :4304 }brain :4300 mock :4301 door :4302 · MAIN $SID · rig $T · packs $PACKS"

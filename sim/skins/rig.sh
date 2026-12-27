#!/usr/bin/env bash
# rig.sh up|down — the skins app-host twin. Same parts as sim/skin-phase0/rig.sh (a scratch brain on the mock model,
# the framed speech door, the worktree's `next start`; BIFROST_AUTH=tailnet, loopback only), on this session's ports:
#   app :8300 (the candidate build) · brain :4300 · mock :4301 · door :4302 · LiveKit (docker) :4303 · baseline app :4304
#   The brain (a build with skins: branch skins-brain) answers on :4305; sim/skins/proxy.mjs on :4300 passes everything
#   through (the brain serves GET /skin/<id>/PACK.sha256 itself); OLD_BRAIN=1 also takes `caps` and
#   `counts` out of GET /root, as a brain from before the run lines answers (the app then polls).
# SLOT=<n> (default 0 = the names and ports above): a second, third … rig side by side — unit prefix skinsah<n>-, every port +100·n,
#   its own lock, rig dir (rig-s<n>) and LiveKit container; the e2e reads the same SLOT. (slot 2 would put the door on :4502, the live app's.)
# YGG_DOOR_TOKEN_FILE is ALWAYS set (a scratch brain without it reads the LIVE door token).
# Packs: node sim/skins/make-packs.mjs ~/.cache/skins-apphost/packs first (never in the repo).
#   BASE_WT=<worktree of the branch point>  also serves it on :4304 over the same brain (the flag-off comparison)
#   REF_WT=<worktree of the skins head the slice builds on>  also serves it on :8390 (slot n: +100·n) over the same brain (group z's identity arm)
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
WT=${WT:-$(cd "$HERE/../.." && pwd)}
SLOT=${SLOT:-0}
case "$SLOT" in '' | *[!0-9]*) echo "SLOT must be a number (0 = the default rig)" >&2; exit 2 ;; esac
SLOT=$((10#$SLOT))
if [ "$SLOT" = 0 ]; then PFX=skinsah-; SUF=; else PFX=skinsah$SLOT-; SUF=-s$SLOT; fi
P() { echo $(($1 + 100 * SLOT)); } # a slot's port
T=${RIG:-$HOME/.cache/skins-apphost/rig$SUF}
PACKS=${PACKS:-$HOME/.cache/skins-apphost/packs}
BIN=${BIN:-$HOME/.local/share/yggdrasil/hub/current/bin/yggdrasil}
UNITS="${PFX}livekit ${PFX}ref ${PFX}base ${PFX}app ${PFX}proxy ${PFX}door ${PFX}brain ${PFX}lab ${PFX}moss ${PFX}mock"
LK=${PFX}livekit # the LiveKit container carries the unit name
P_PROXY=$(P 4300); P_MOCK=$(P 4301); P_DOOR=$(P 4302); P_LK=$(P 4303); P_BASE=$(P 4304); P_BRAIN=$(P 4305); P_LKTCP=$(P 4306); P_LKUDP=$(P 4307); P_LAB=$(P 4311); P_MOSS=$(P 4312); P_APP=$(P 8300); P_REF=$(P 8390)
# one rig at a time on these unit names and ports: the lock names the RIG dir that owns them, so one session's `down` can never
# stop another session's rig (12-22: a foreign `down` cut a gate run). `down --force` only by hand, never in scripts.
LOCK=${XDG_RUNTIME_DIR:-/tmp}/skinsah${SLOT#0}.owner # slot 0: skinsah.owner, slot n: skinsahn.owner
units_up() { systemctl --user list-units "${PFX}*" --no-legend 2>/dev/null | grep -q .; }
# no lock while units are up = a rig an older rig.sh started: its owner is read off the brain unit's own binary path (<RIG>/bin/yggdrasil)
owner() {
  if [ -s "$LOCK" ]; then head -1 "$LOCK"; return 0; fi
  units_up || return 0
  { systemctl --user show ${PFX}brain -p ExecStart --value 2>/dev/null | grep -o 'path=[^ ;]*' | head -1 | sed 's|^path=||; s|/bin/yggdrasil$||'; } || true
}
if [ "${1:-up}" = down ]; then
  if [ "${2:-}" != --force ] && [ -n "$(owner)" ] && [ "$(owner)" != "$T" ] && units_up; then
    echo "rig.sh down: the rig is owned by $(owner), not $T — not stopping it" >&2; exit 1
  fi
  for u in $UNITS; do systemctl --user stop $u 2>/dev/null || true; systemctl --user reset-failed $u 2>/dev/null || true; done
  docker stop $LK >/dev/null 2>&1 || true
  # `docker run --rm` removes the container after it stops: wait for the name to be free, or the next `up` loses its LiveKit ("container name already in use")
  for _ in $(seq 1 30); do docker ps -a --format '{{.Names}}' | grep -qx $LK || break; sleep 1; done
  docker rm -f $LK >/dev/null 2>&1 || true
  rm -f "$LOCK"
  echo down; exit 0
fi
if [ -n "$(owner)" ] && [ "$(owner)" != "$T" ] && units_up; then
  echo "rig.sh up: the rig is in use by $(owner) — wait for its down" >&2; exit 1
fi
for p in $P_PROXY $P_MOCK $P_DOOR $P_LK $P_BASE $P_BRAIN $P_LAB $P_MOSS $P_APP $P_REF; do ss -ltn | grep -q "127.0.0.1:$p " && { echo "port $p taken"; exit 1; }; done
echo "$T" > "$LOCK"
rm -rf "$T"; mkdir -p "$T/data" "$T/work" "$T/artifacts" "$T/bin"
# RIG_SEED=<script>: a fixture written into the brain's data dir before it starts (e2e/tree-seed.mjs for the Playwright tree spec)
# default: sim/skins/seed-populated.mjs (working / failed / asks rows and a populated transcript, for group y's populated pages); RIG_SEED= (empty) = none
RIG_SEED=${RIG_SEED-$HERE/seed-populated.mjs}
[ -n "${RIG_SEED:-}" ] && node "$RIG_SEED" "$T/data"
cp -f "$BIN" "$T/bin/yggdrasil"
echo "rig-door-token-$(date +%s)" > "$T/door-token"; chmod 600 "$T/door-token"
NODE=$(command -v node)
. "$HERE/../rig-limits.sh"
run() { local u=$1 log=$2; shift 2; systemd-run --user "${RIG_LIMITS[@]}" --unit "$u" --collect -q -p StandardOutput=append:$log -p StandardError=append:$log "$@"; }
BRAIN_PORT=$P_BRAIN
# MOCK_SCRIPT: the conversation emotions.cjs plays (no such file = the mock answers as ever)
run ${PFX}mock "$T/mock.log" -E MOCK_SCRIPT="$T/mock-script.json" python3 "$WT/root/mock/mock_upstream.py" $P_MOCK
# a real LiveKit server (the docker image, host network, loopback) so hands-free can connect and the dock exists; no voice
# agent joins: a tap on the dock that would send finds none and the app logs `tap-to-send: no voice agent` (how e2e sees it)
cat > "$T/livekit.yaml" <<LK
port: $P_LK
bind_addresses: ["127.0.0.1"]
rtc:
  tcp_port: $P_LKTCP
  udp_port: $P_LKUDP
  use_external_ip: false
  node_ip: 127.0.0.1
keys:
  rigkey: rig-secret-that-is-long-enough-0123456789
LK
run $LK "$T/livekit.log" docker run --rm --name $LK --network host -v "$T/livekit.yaml:/lk.yaml:ro" livekit/livekit-server:latest --config /lk.yaml
run ${PFX}door "$T/door.log" "$NODE" "$WT/sim/voice-marks/door.mjs" $P_DOOR framed
# a registry line installs from git: the real skin repos, cloned bare from the local checkouts into a base the brain is pointed at
# (YGG_SKIN_GIT_BASE: `<base>/<owner>/<name>.git`) — no network. Only the repos that exist here.
mkdir -p "$T/git/dweeb-xyz"
for r in skin-blob skin-vanta; do
  [ -d "${SKIN_REPOS:-$HOME/Work/skins}/$r/.git" ] && git clone -q --bare "${SKIN_REPOS:-$HOME/Work/skins}/$r" "$T/git/dweeb-xyz/$r.git" || true
done
# the registry the home brain reads (GET /skins/registry): ygg-skin's own lines for the repos cloned above, each with the pack's display
# name, plus one line that pins a branch — the brain must leave that one out
python3 - "${SKIN_REPOS:-$HOME/Work/skins}/ygg-skin/registry.json" "$T/git/dweeb-xyz" <<'PY'
import json, os, subprocess, sys
src, base = sys.argv[1:3]
lines = json.load(open(src)) if os.path.isfile(src) else []
for l in lines:
    bare = os.path.join(base, l['repo'].split('/')[1] + '.git')
    if os.path.isdir(bare):
        l.setdefault('name', json.loads(subprocess.check_output(['git', '-C', bare, 'show', l['commit'] + ':pack/skin.json']))['name'])
lines.append({'id': 'broken', 'name': 'Broken', 'repo': 'dweeb-xyz/skin-broken', 'commit': 'main', 'sha256': 'ab' * 32, 'version': '1.0.0', 'kind': 'drawn', 'interface': '>=1.0 <2'})
work = os.path.join(base, 'ygg-skin.work')
g = lambda *a: subprocess.run(['git', '-c', 'user.name=rig', '-c', 'user.email=rig@local', '-c', 'commit.gpgsign=false', *a], check=True)
g('init', '-q', '-b', 'main', work)
json.dump(lines, open(os.path.join(work, 'registry.json'), 'w'), indent=1)
g('-C', work, 'add', '-A')
g('-C', work, 'commit', '-q', '-m', 'registry')
g('clone', '-q', '--bare', work, os.path.join(base, 'ygg-skin.git'))
PY
echo '{"agent":{}}' > "$T/agents.json"
run ${PFX}brain "$T/brain.log" --working-directory="$T/work" \
  -E PATH="$HERE/fake-harness:$PATH" -E HOME="$T/work" \
  -E YGG_UPSTREAM_BASE_URL=http://127.0.0.1:$P_MOCK -E YGG_UPSTREAM_STYLE=anthropic -E YGG_UPSTREAM_API_KEY=mock -E YGG_UPSTREAM_MODEL=mock \
  -E E2E_BRAIN_API=http://127.0.0.1:$BRAIN_PORT -E YGG_LISTEN=127.0.0.1:$BRAIN_PORT -E YGG_DATA_DIR="$T/data" -E YGG_PROFILES="$T/agents.json" \
  -E YGG_PROJECT_DIR="$T/work" -E YGG_ROOT_NAME=skin0 -E YGG_DOOR_TOKEN_FILE="$T/door-token" -E YGG_WAKE_DEBOUNCE_MS=400 \
  -E YGG_SKIN_ALLOW_DIR=1 -E YGG_ARTIFACTS_DIR="$T/artifacts" \
  -E YGG_PEERS=lab=http://127.0.0.1:$P_LAB,moss=http://127.0.0.1:$P_MOSS -E YGG_PEER_TOKEN=rig-peer-token -E YGG_SKIN_GIT_BASE="$T/git" \
  "$T/bin/yggdrasil"
# lab and moss are joined roots. By default as the installer joins them today (v1): they run their own MAIN and name no home, exactly
# like sigyn, thor and the others (owner 12-26: such a root refused every skin, and the rig hid it by installing the pack on lab too).
# RIG_JOINED=1: as v0.9 joined them, they also know that skin0 is home. RIG_JOINED=0: brains that say nothing about themselves.
case "${RIG_JOINED:-v1}" in 0) JOINED=() ;; 1) JOINED=(-E YGG_ROOT_MAIN=1 -E YGG_HOME_ROOT=skin0) ;; *) JOINED=(-E YGG_ROOT_MAIN=1) ;; esac
# main_of PORT FILE — that brain's MAIN: a joined root (YGG_ROOT_MAIN=1) makes its own at its start, and a second one would leave
# the proxy at home pointing at either; a brain that says nothing about itself gets one here
main_of() {
  local id=""
  for _ in $(seq 1 $([ ${#JOINED[@]} -gt 0 ] && echo 40 || echo 1)); do
    id=$(curl -sf -m 5 "http://127.0.0.1:$1/session" | python3 -c 'import json,sys; print(next((s["id"] for s in json.load(sys.stdin) if s.get("title") == "[MAIN]"), ""))' 2>/dev/null); [ -n "$id" ] && break; sleep 0.25
  done
  if [ -n "$id" ]; then curl -sf -m 5 "http://127.0.0.1:$1/session/$id" > "$2"
  else curl -sf -m 20 -X POST "http://127.0.0.1:$1/session" -H 'content-type: application/json' -d '{"title":"[MAIN]"}' > "$2"; fi
}
# a second computer, `lab` (:4311), a peer of the home brain: another ROOT in the tree, with its own MAIN and its own skin choice
mkdir -p "$T/lab/data" "$T/lab/work"; echo '{"agent":{}}' > "$T/lab/agents.json"
echo "rig-lab-door-token-$(date +%s)" > "$T/lab/door-token"; chmod 600 "$T/lab/door-token"
run ${PFX}lab "$T/lab.log" "${JOINED[@]}" --working-directory="$T/lab/work" \
  -E PATH="$HERE/fake-harness:$PATH" -E HOME="$T/lab/work" \
  -E YGG_UPSTREAM_BASE_URL=http://127.0.0.1:$P_MOCK -E YGG_UPSTREAM_STYLE=anthropic -E YGG_UPSTREAM_API_KEY=mock -E YGG_UPSTREAM_MODEL=mock \
  -E E2E_BRAIN_API=http://127.0.0.1:$P_LAB -E YGG_LISTEN=127.0.0.1:$P_LAB -E YGG_DATA_DIR="$T/lab/data" -E YGG_PROFILES="$T/lab/agents.json" \
  -E YGG_PROJECT_DIR="$T/lab/work" -E YGG_ROOT_NAME=lab -E YGG_SKIN_GIT_BASE="$T/git" -E YGG_DOOR_TOKEN_FILE="$T/lab/door-token" -E YGG_WAKE_DEBOUNCE_MS=400 \
  -E YGG_SKIN_ALLOW_DIR=1 -E YGG_PEERS=skin0=http://127.0.0.1:$BRAIN_PORT -E YGG_PEER_TOKEN=rig-peer-token \
  "$T/bin/yggdrasil"
for _ in $(seq 1 60); do curl -sf -m 1 http://127.0.0.1:$P_LAB/session >/dev/null && break; sleep 0.5; done
main_of $P_LAB "$T/lab/main.json"
# a third computer, `moss` (:4312): the root list has three roots (group y's populated root list); it carries no skin
mkdir -p "$T/moss/data" "$T/moss/work"; echo '{"agent":{}}' > "$T/moss/agents.json"
echo "rig-moss-door-token-$(date +%s)" > "$T/moss/door-token"; chmod 600 "$T/moss/door-token"
run ${PFX}moss "$T/moss.log" "${JOINED[@]}" --working-directory="$T/moss/work" \
  -E PATH="$HERE/fake-harness:$PATH" -E HOME="$T/moss/work" \
  -E YGG_UPSTREAM_BASE_URL=http://127.0.0.1:$P_MOCK -E YGG_UPSTREAM_STYLE=anthropic -E YGG_UPSTREAM_API_KEY=mock -E YGG_UPSTREAM_MODEL=mock \
  -E E2E_BRAIN_API=http://127.0.0.1:$P_MOSS -E YGG_LISTEN=127.0.0.1:$P_MOSS -E YGG_DATA_DIR="$T/moss/data" -E YGG_PROFILES="$T/moss/agents.json" \
  -E YGG_PROJECT_DIR="$T/moss/work" -E YGG_ROOT_NAME=moss -E YGG_SKIN_GIT_BASE="$T/git" -E YGG_DOOR_TOKEN_FILE="$T/moss/door-token" -E YGG_WAKE_DEBOUNCE_MS=400 \
  -E YGG_SKIN_ALLOW_DIR=1 -E YGG_PEERS=skin0=http://127.0.0.1:$BRAIN_PORT -E YGG_PEER_TOKEN=rig-peer-token \
  "$T/bin/yggdrasil"
for _ in $(seq 1 60); do curl -sf -m 1 http://127.0.0.1:$P_MOSS/session >/dev/null && break; sleep 0.5; done
main_of $P_MOSS "$T/moss/main.json"
for _ in $(seq 1 60); do curl -sf -m 1 http://127.0.0.1:$BRAIN_PORT/session >/dev/null && break; sleep 0.5; done
run ${PFX}proxy "$T/proxy.log" "$NODE" "$HERE/proxy.mjs" $P_PROXY $P_BRAIN "$T/data" ${OLD_BRAIN:+--old}
for _ in $(seq 1 40); do curl -sf -m 1 http://127.0.0.1:$P_PROXY/session >/dev/null && break; sleep 0.25; done
# the packs are installed through the door by folder (home-only, YGG_SKIN_ALLOW_DIR=1) — except `extra`, left for the look
# page's install. `nokind` is refused by the brain's static checks, so its bytes go straight into the library folder (a store
# from before the checks: the app must refuse it too); `badhash` installs, then one stored file is altered (a disk that rotted).
RIG_PORT=$P_PROXY python3 - "$PACKS" "$T" "$(cat "$T/door-token")" <<'PY'
import json, os, shutil, sys, urllib.request
packs, rig, tok = sys.argv[1:4]
port = os.environ['RIG_PORT']
lib = os.path.join(rig, 'data', 'skins')
for p in json.load(open(os.path.join(packs, 'index.json'))):
    d = os.path.join(packs, p['name'])
    if p['name'] in ('extra', 'runaway'):  # runaway: group s installs it for itself
        continue
    if p['name'] == 'nokind':
        shutil.copytree(os.path.join(d, 'pack'), os.path.join(lib, p['sha']), dirs_exist_ok=True)
        shutil.copy(os.path.join(d, 'PACK.sha256'), os.path.join(lib, p['sha'], '.pack.sha256'))
        continue
    req = urllib.request.Request(f'http://127.0.0.1:{port}/skins/install', json.dumps({'dir': d}).encode(), {'content-type': 'application/json', 'x-ygg-door': tok})
    try:
        r = urllib.request.urlopen(req, timeout=60).status
    except Exception as e:
        r = f'FAILED {e} {getattr(e, "read", lambda: b"")()[:300]}'
    print('install', p['name'], r)
    if p['name'] == 'badhash':
        for stage in ('presence.html', 'home.html'):  # the header's figure is the `home` stage, the dock's the `presence` one
            with open(os.path.join(lib, p['sha'], 'stage', stage), 'a') as f:
                f.write('<!-- altered after install -->')
PY
app() { # unit port dir
  run "$1" "$T/$1.log" --working-directory="$3/branch" \
    -E NODE_ENV=production -E PORT="$2" -E HOST=127.0.0.1 -E BIFROST_AUTH=tailnet \
    -E OPENCODE_URL=http://127.0.0.1:$P_PROXY -E YGG_DOOR_TOKEN_FILE="$T/door-token" -E ARTIFACTS_DIR="$T/artifacts" -E BIFROST_MAIN_TITLE='[MAIN]' \
    -E SPEACHES_URL=http://127.0.0.1:$P_DOOR \
    -E LIVEKIT_URL=ws://127.0.0.1:$P_LK -E LIVEKIT_API_KEY=rigkey -E LIVEKIT_API_SECRET=rig-secret-that-is-long-enough-0123456789 \
    "$NODE" node_modules/next/dist/bin/next start -p "$2" -H 127.0.0.1
  for _ in $(seq 1 80); do curl -sf -m 2 http://127.0.0.1:$2/ >/dev/null && break; sleep 0.5; done
}
app ${PFX}app $P_APP "$WT"
[ -n "${BASE_WT:-}" ] && app ${PFX}base $P_BASE "$BASE_WT"
# REF_WT=<worktree of the skins head the slice builds on>: served on :8390 over the same brain — slice H's "no DOM before the long press" arm compares header HTML and key boxes with it
[ -n "${REF_WT:-}" ] && app ${PFX}ref $P_REF "$REF_WT"
MAIN=$(curl -sf -m 20 -X POST http://127.0.0.1:$P_APP/api/onboard -H 'content-type: application/json' -d '{"step":"main"}')
SID=$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["id"])' "$MAIN")
echo "$SID" > "$T/main-id"
echo "rig up: app :$P_APP ${BASE_WT:+base :$P_BASE }brain :$P_PROXY mock :$P_MOCK door :$P_DOOR · MAIN $SID · rig $T · packs $PACKS${SUF:+ · slot $SLOT}"

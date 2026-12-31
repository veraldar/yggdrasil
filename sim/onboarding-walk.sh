#!/usr/bin/env bash
# onboarding-walk.sh — the owner's whole onboarding, walked with no hands, on the files we ship.
#
#   sim/onboarding-walk.sh --release v1.1.2           a published release (gh release download; real signatures)
#   sim/onboarding-walk.sh --dist DIR [--signers F]   a test-signed candidate (scripts/release.sh with a throwaway key;
#                                                      --signers: its allowed_signers line, or --dist-key KEY)
#   sim/onboarding-walk.sh --dist DIR --from v1.1.1   upgrade mode: computer starts on vOLD against the dist's trunk;
#                                                      walks A (phone-only repair on vOLD) + B (box --update to dist).
#                                                      Add --upgrade-path all|phone|update to run one path (default: all)
#   sim/onboarding-walk.sh --step N [--state DIR]     re-check one step on the kept world (default: the last --keep run)
#   sim/onboarding-walk.sh --replay                   the old releases and the old router, each check seen red where it
#                                                      should be (#1 on 1.1.0, #6 on 1.1.1, #4 on sni-443 v1)
#   options: --keep (the world stays up) · --until N (stop after step N) · --no-live (skip the read-only live match)
#            --trunk-args "…" (the trunk installer's arguments; default: the owner's ljoolq layout, see TRUNK_ARGS)
#   replay knobs: --hand-ice (the 3 Dec hand edit on ljoolq: listen_ice + ice_owner_from in trunk.toml after trunk.sh)
#                 --router FILE (another sni-443.py on the server's :443, e.g. sni-443 v1 from fb189bee)
#
# Spec: artifacts/onboarding-simulator.md (rev 2). Three rules: the world is built ONLY by the signed release and the
# real installers, run the way a person runs them (`curl … | bash`); QR codes are read off the screen and opened by
# the phone; every tap and password happens on the phone, each computer gets one pasted command.
#
# The world (docker, nothing public; prefix ow-, networks 203.0.113.0/24 (TEST-NET-3) and 172.31.247.0/24):
#   ow-net  "the internet" + the owner's home
#     ow-files  .5   fake GitHub (the dist's files) + the scripted model (model.walk.test:18397)
#     ow-pebble .6   Let's Encrypt's test CA (Pebble)
#     ow-vps    .10  the server: sni-443 on :443 (trunk/deploy/vps-443 kit, the dist's sni-443.py, the ice_owner
#                    line as on ljoolq), Caddy on :8443/:80 with a Pebble certificate → the trunk's box
#     ow-home   .20  a clean Debian 12 computer with a screen (DISPLAY set; xdg-open records what it opens)
#     ow-phone  .30  the phone: Chromium (Pixel 7) and Firefox (phone size); reaches ONLY the server's :443
#   ow-lan  the server's private bridge (ljoolqbr0 on ljoolq): ow-vps .10, the trunk's box ow-box .20
#
# Writes $STATE/result.json (dist sha256s, sni-443 sha, per step: id, status green|red|known-gap, seconds, evidence,
# breaks) and exits 0 only when every gating check is green. A red listed in sim/onboarding-walk/known-gaps.txt is
# "known-gap" (only the owner adds a line). Self-timeout: 15 minutes (the voice step installs ~450 MB).
set -uo pipefail
# --inner = the frozen copy this script starts below, inside the outer run's lock and limit, on an environment without YGG_*
[ "${1:-}" = --inner ] || [ -n "${YGG_HEAVY:-}" ] || exec "$(dirname "$(readlink -f "$0")")/../scripts/heavy.sh" -n "${0##*/}" bash "$0" "$@" # alone, in a memory limit
ROOT=$(cd "$(dirname "$0")/.." && pwd)
SRC=$ROOT/sim/onboarding-walk
BASE=${WALK_HOME:-$HOME/.cache/onboarding-walk}
WALK_TIMEOUT=${WALK_TIMEOUT:-900}

# ------------------------------------------------------------------------------------------------ arguments
REL='' DIST='' SIGNERS='' DIST_KEY='' KEEP=0 STEP='' UNTIL=9 LIVE=1 STATE='' HAND_ICE=0 ROUTER='' REPLAY=0 INNER=0 CLEANUP_ONLY=0
TRUNK_ARGS_SET='' FROM_REL='' UPGRADE_PATH=all
ORIG_ARGS=("$@")
while [ $# -gt 0 ]; do
  case $1 in
    --release) REL=$2; shift ;;
    --dist) DIST=$2; shift ;;
    --signers) SIGNERS=$2; shift ;;
    --dist-key) DIST_KEY=$2; shift ;;
    --from) FROM_REL=$2; shift ;;
    --upgrade-path) UPGRADE_PATH=$2; shift ;;
    --keep) KEEP=1 ;;
    --step) STEP=$2; shift ;;
    --until) UNTIL=$2; shift ;;
    --no-live) LIVE=0 ;;
    --state) STATE=$2; shift ;;
    --hand-ice) HAND_ICE=1 ;;
    --router) ROUTER=$2; shift ;;
    --trunk-args) TRUNK_ARGS_SET=$2; shift ;;
    --replay) REPLAY=1 ;;
    --inner) INNER=1 ;;
    --legacy) LEGACY=1 ;;   # the pre-rev-6 walk (the phone claims and approves); the default is sim/onboarding-walk/journey.sh
    --cleanup-only) CLEANUP_ONLY=1 ;;
    -h|--help) sed -n '2,35p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown option: $1 (see --help)" >&2; exit 64 ;;
  esac
  shift
done
# rev 6 (v1.1.7): the journey of artifacts/onboarding-target-spec.md is the default walk (sim/onboarding-walk/journey.sh);
# the old phone-claim walk stays for --legacy, --from, the replays (--hand-ice, --until) and --step on a legacy world
JOURNEY=1; { [ "${LEGACY:-0}" = 1 ] || [ -n "$FROM_REL" ] || [ "$HAND_ICE" = 1 ] || [ "$UNTIL" != 9 ]; } && JOURNEY=0
case $UPGRADE_PATH in all|phone|update|rejoin) ;; *) echo "--upgrade-path: all | phone | update | rejoin (got $UPGRADE_PATH)" >&2; exit 64 ;; esac

# ------------------------------------------------------------------------------------------------ --replay
if [ $REPLAY = 1 ]; then
  mkdir -p "$BASE/replays"
  R=$BASE/replays/$(date +%Y%m%d-%H%M%S); mkdir -p "$R"
  OLD_ROUTER=$R/sni-443-v1-fb189bee.py
  git -C "$ROOT" show fb189bee:trunk/deploy/sni-443.py >"$OLD_ROUTER" || { echo "no fb189bee in this repo"; exit 2; }
  run_replay() { # NAME EXPECT_CHECK[,CHECK…] -- walk args…
    local name=$1 expect=$2; shift 3
    echo "=== replay $name: $* (expect $expect red)"
    WALK_HOME=$BASE "$0" --state "$R/$name" --no-live "$@" >"$R/$name.log" 2>&1
    python3 -I "$SRC/result.py" replay "$R/$name/result.json" "$name" "$expect" >>"$R/replay.jsonl"
    tail -1 "$R/replay.jsonl"
  }
  run_replay v1.1.0-hand-ice 8.app -- --release v1.1.0 --hand-ice --until 8                                    # #1
  run_replay v1.1.1-hand-ice 7.firefox,8.turn.chromium -- --release v1.1.1 --hand-ice --until 8                  # #6, #10
  run_replay v1.1.2-hand-ice-old-router 7.chromium,7.firefox -- --release v1.1.2 --hand-ice --router "$OLD_ROUTER" --until 7   # #4
  run_replay v1.1.2-hand-ice 8.turn.chromium,8.turn.firefox -- --release v1.1.2 --hand-ice --until 8           # #10
  python3 -I "$SRC/result.py" replay-summary "$R/replay.jsonl" >"$R/replay.json"
  cat "$R/replay.json"
  python3 -I -c 'import json,sys; sys.exit(0 if all(r["seen_red"] for r in json.load(open(sys.argv[1]))["replays"]) else 1)' "$R/replay.json"
  exit $?
fi

# ------------------------------------------------------------------------------------------------ the state
if [ -n "$STEP" ] && [ -z "$STATE" ]; then STATE=$(readlink -f "$BASE/world" 2>/dev/null || true); fi
if [ -n "$STEP" ]; then
  [ -n "$STATE" ] && [ -f "$STATE/world.env" ] || { echo "--step needs a kept world (run with --keep first)"; exit 2; }
fi

# The outer run: freeze this script and its helpers into the state dir (bash reads a script lazily: an edit while it
# runs would change the run), start the copy in its own process group, enforce the 9-minute self-timeout.
if [ $INNER = 0 ]; then
  mkdir -p "$BASE"
  [ -n "$STATE" ] || STATE=$BASE/run-$(date +%Y%m%d-%H%M%S)
  mkdir -p "$STATE/code" "$STATE/log" && STATE=$(cd "$STATE" && pwd)
  # refreshed IN PLACE: a kept world's phone container has this very directory bind-mounted
  mkdir -p "$STATE/code/sim/onboarding-walk" && find "$STATE/code/sim/onboarding-walk" -mindepth 1 -delete &&
    cp "$0" "$STATE/code/sim/onboarding-walk.sh" && cp -r "$SRC/." "$STATE/code/sim/onboarding-walk/"
  echo "$ROOT" >"$STATE/code/REPO"
  git -C "$ROOT" rev-parse HEAD >"$STATE/code/COMMIT" 2>/dev/null || true
  # A clean environment: our shells carry the live brain's model key and every other YGG_* — none of it may reach a
  # test box or a log. The walk runs on an allowlist only.
  CLEAN=(HOME="$HOME" PATH="$PATH" USER="${USER:-}" LOGNAME="${LOGNAME:-}" LANG="${LANG:-C.UTF-8}" TERM="${TERM:-dumb}")
  for v in SSH_AUTH_SOCK XDG_RUNTIME_DIR DOCKER_HOST WALK_HOME WALK_TIMEOUT WALK_NODE_MODULES PLAYWRIGHT_BROWSERS_PATH; do
    [ -n "${!v:-}" ] && CLEAN+=("$v=${!v}")
  done
  setsid env -i "${CLEAN[@]}" bash "$STATE/code/sim/onboarding-walk.sh" --inner --state "$STATE" "${ORIG_ARGS[@]}" &
  PID=$!
  ( trap 'kill $s 2>/dev/null; exit 0' TERM; sleep "$WALK_TIMEOUT" & s=$!; wait $s
    kill -0 "$PID" 2>/dev/null && { echo "TIMEOUT" >"$STATE/TIMEOUT"; kill -TERM -- "-$PID"; } ) >/dev/null 2>&1 &
  WD=$!
  wait "$PID"; rc=$?
  kill "$WD" 2>/dev/null; wait "$WD" 2>/dev/null
  # the proof: the live model key (when this shell has one) appears nowhere in what the walk wrote
  if [ -n "${YGG_UPSTREAM_API_KEY:-}" ] && [ ${#YGG_UPSTREAM_API_KEY} -ge 8 ]; then
    if grep -rqF -- "$YGG_UPSTREAM_API_KEY" "$STATE" 2>/dev/null; then
      echo "!! the live model key appears in $STATE — the walk leaked it (files: $(grep -rlF -- "$YGG_UPSTREAM_API_KEY" "$STATE" | head -3 | tr '\n' ' '))"; rc=1
    else echo "    hygiene: the live model key appears nowhere in $STATE"; fi
  fi
  if [ -f "$STATE/TIMEOUT" ]; then
    echo "!! the walk passed its ${WALK_TIMEOUT}s budget — stopped (self-timeout)"
    US=$(sed -n "s/^UPGRADE_STEPS='*\([^']*\)'*\$/\1/p" "$STATE/world.env" 2>/dev/null | tail -1)
    if [ -n "$US" ]; then python3 -I "$SRC/result.py" finish "$STATE" timeout "$US" list || true
    else python3 -I "$SRC/result.py" finish "$STATE" timeout "$UNTIL" upto || true; fi
    bash "$STATE/code/sim/onboarding-walk.sh" --inner --state "$STATE" --cleanup-only 2>/dev/null || true
    rc=1
  fi
  exit $rc
fi
ROOT=$(cat "$STATE/code/REPO")   # the repo (for the vps-443 kit); helpers come from the frozen copy
LEAK=$(env | cut -d= -f1 | grep -E '^YGG_|_API_KEY$|^ANTHROPIC|^OPENAI|^ZAI' | tr '\n' ' ')
[ -z "$LEAK" ] || { echo "xx the walk inherited $LEAK— it runs only on its clean environment"; exit 2; }
HERE=$STATE/code/sim/onboarding-walk
cd "$STATE" || exit 2

# ------------------------------------------------------------------------------------------------ the world's names
# "the internet" is TEST-NET-3 (203.0.113.0/24: documentation only, never routed): the server needs a PUBLIC-looking
# address — Chromium (153) drops a remote ICE-TCP candidate on a private address below port 1024, 443 included
# ("Invalid candidate" in its WebRTC log), and a real VPS is public. The server's private bridge stays private.
NET=ow-net LAN=ow-lan S=203.0.113 L=172.31.247
IP_FILES=$S.5 IP_PEBBLE=$S.6 IP_VPS=$S.10 IP_HOME=$S.20 IP_PHONE=$S.30
LIP_FILES=$L.5 LIP_VPS=$L.10 LIP_BOX=$L.20
DOMAIN=walk.test TRUNK_NAME=trunk.walk.test AP_NAME=ap.walk.test
ORIGIN=https://$TRUNK_NAME FILES=http://files.walk.test:8000
HOST_NAME=debian-box HU=ana HH=/home/ana
ALL=(ow-files ow-pebble ow-vps ow-box ow-home ow-phone)
# The owner's ljoolq install (trunk/deploy/ljoolq-provision.sh INSTALLER_ARGS): the trunk in its own box behind the
# server's :443 (sni-443 → Caddy → the box's :8080), the box's address bound, the server trusted for X-Forwarded-For.
TRUNK_ARGS_DEFAULT="--name $TRUNK_NAME --rp-id $DOMAIN --behind-proxy --bind $LIP_BOX --trusted-proxy $LIP_VPS/32 --self-signed --no-firewall --no-auto-updates -y"
TRUNK_ARGS=${TRUNK_ARGS_SET:-$TRUNK_ARGS_DEFAULT}
# Budgets (spec §4), seconds
declare -A BUDGET=([sig]=10 [1]=40 [2]=10 [3]=80 [4]=5 [5]=5 [6]=20 [7]=20 [8]=75 [8v]=420 [9]=90 [live]=5
  [morning]=60 [A]=45 [B.update]=70 [B.line]=20 [B.use]=20 [R.rejoin]=150 [R.signin]=20)
declare -A TITLE=([sig]="signatures" [1]="trunk" [2]="claim" [3]="computer" [4]="honest status" [5]="hand-off"
  [6]="account" [7]="phone's line" [8]="real use" [8v]="voice" [9]="leave and come back" [live]="live match"
  [morning]="morning state" [A]="phone-only repair" [B.update]="box update" [B.line]="after update: line" [B.use]="after update: use"
  [R.rejoin]="unclaim, claim afresh, piped --rejoin -y" [R.signin]="phones sign in again")

say()  { printf '\033[1m==>\033[0m %s\n' "$*"; }
note() { printf '    %s\n' "$*"; }
now()  { date +%s.%N; }
jstr() { python3 -I -c 'import json,sys; print(json.dumps(sys.argv[1]))' "$1"; }
dx()   { docker exec "$@"; }
box()  { docker exec ow-box bash -c "$*"; }
vps()  { docker exec ow-vps bash -c "$*"; }
home() { docker exec -u "$HU" ow-home bash -c "$*"; }

# check STEP ID STATUS(green|red) BREAKS("2,3"|"") WHAT DETAIL [EVIDENCE…]
check() {
  local step=$1 id=$2 st=$3 br=$4 what=$5 detail=$6; shift 6
  python3 -I "$HERE/result.py" check "$STATE" "$step" "$id" "$st" "$br" "$what" "$detail" "$@"
}
step_begin() { STEP_ID=$1; STEP_T0=$(now); say "step $1 · ${TITLE[$1]} (budget ${BUDGET[$1]} s)"; }
step_end() { python3 -I "$HERE/result.py" step "$STATE" "$STEP_ID" "${TITLE[$STEP_ID]}" "$STEP_T0" "$(now)" "${BUDGET[$STEP_ID]}"; }

# PHONE TAG WHO CMD ARGS… — one command on the phone (sim/onboarding-walk/phone.cjs); PR = its RESULT json
phone() {
  local tag=$1; shift
  docker exec -e WALK_TAG="$tag" ow-phone timeout 120 node /walk/code/phone.cjs "$@" >"$STATE/log/$tag.log" 2>&1
  local rc=$?
  PR=$(sed -n 's/^RESULT //p' "$STATE/log/$tag.log" | tail -1); [ -n "$PR" ] || PR='{}'
  sed 's/^/    /' "$STATE/log/$tag.log" | grep -v '^    RESULT ' | cut -c1-220
  return $rc
}
pj() { printf '%s' "$PR" | python3 -I -c 'import json,sys
d=json.load(sys.stdin)
for k in sys.argv[1].split("."):
    d = d.get(k) if isinstance(d, dict) else None
print("" if d is None else (json.dumps(d) if isinstance(d,(dict,list,bool)) else d))' "$1"; }
# the QR codes in a terminal log (ANSI stripped), decoded by zbarimg: one line per code
qr_of() { sed 's/\x1b\[[0-9;]*m//g' "$1" >"$1.plain"; python3 -I "$HERE/qr-decode.py" "$1.plain" 2>/dev/null; }

cleanup() {
  [ "$KEEP" = 1 ] && { say "kept: ${ALL[*]} · state $STATE (re-check one step: sim/onboarding-walk.sh --step N)"; return; }
  [ -n "$STEP" ] && return
  docker rm -f "${ALL[@]}" >/dev/null 2>&1 || true
  docker network rm "$NET" "$LAN" >/dev/null 2>&1 || true
  rm -rf "$STATE/files/releases"   # the dist's copy for the fake GitHub (the dist itself stays where it is)
}
[ "$CLEANUP_ONLY" = 1 ] && { KEEP=0; STEP=''; cleanup; exit 0; }

# ================================================================================================ the release
if [ -z "$STEP" ]; then
  if [ -n "$REL" ]; then
    case $REL in v*) ;; *) REL=v$REL ;; esac
    DIST=$BASE/releases/$REL
    if [ ! -f "$DIST/SHA256SUMS.sig" ]; then
      say "gh release download $REL"
      rm -rf "$DIST.tmp" && mkdir -p "$DIST.tmp" && gh release download "$REL" -R veraldar/yggdrasil -D "$DIST.tmp" >/dev/null &&
        mv "$DIST.tmp" "$DIST" || { echo "cannot download $REL"; exit 2; }
    fi
  fi
  [ -n "$DIST" ] && [ -d "$DIST" ] || { echo "--release vX.Y.Z or --dist DIR"; exit 64; }
  DIST=$(cd "$DIST" && pwd)
  VER=$(sed -n "s/^YGG_RELEASE='\(.*\)'\$/\1/p" "$DIST/root.sh" | head -1)
  [ -n "$VER" ] || { echo "$DIST/root.sh carries no YGG_RELEASE stamp"; exit 2; }
  REALSTAMP=1; grep -q "^YGG_RELEASE_TEST='1'" "$DIST/root.sh" && REALSTAMP=0
  ROUTER=${ROUTER:-$DIST/sni-443.py}
  ROUTER=$(cd "$(dirname "$ROUTER")" && pwd)/$(basename "$ROUTER")
  FROM_DIST='' FROM_VER='' UPGRADE_STEPS=''
  if [ -n "$FROM_REL" ]; then
    case $FROM_REL in v*) ;; *) FROM_REL=v$FROM_REL ;; esac
    FROM_DIST=$BASE/releases/$FROM_REL
    if [ ! -f "$FROM_DIST/SHA256SUMS.sig" ]; then
      say "gh release download $FROM_REL (--from)"
      rm -rf "$FROM_DIST.tmp" && mkdir -p "$FROM_DIST.tmp" && gh release download "$FROM_REL" -R veraldar/yggdrasil -D "$FROM_DIST.tmp" >/dev/null &&
        mv "$FROM_DIST.tmp" "$FROM_DIST" || { echo "cannot download $FROM_REL"; exit 2; }
    fi
    FROM_VER=$(sed -n "s/^YGG_RELEASE='\(.*\)'\$/\1/p" "$FROM_DIST/root.sh" | head -1)
    [ -n "$FROM_VER" ] || { echo "$FROM_DIST/root.sh carries no YGG_RELEASE stamp"; exit 2; }
    [ "$FROM_VER" != "$VER" ] || { echo "--from $FROM_REL must be a different release than the dist under test ($VER)"; exit 64; }
    UPGRADE_STEPS="sig,1,2,3,6,morning"
    case $UPGRADE_PATH in
      all) UPGRADE_STEPS="$UPGRADE_STEPS,A,B.update,B.line,B.use" ;;
      phone) UPGRADE_STEPS="$UPGRADE_STEPS,A" ;;
      update) UPGRADE_STEPS="$UPGRADE_STEPS,B.update,B.line,B.use" ;;
      # the owner's 4 Dec path: the trunk is unclaimed (the computer is revoked), the phone claims afresh, the computer
      # runs the trunk's own piped root.sh with --rejoin -y in a terminal, types its key, the phone approves
      rejoin) UPGRADE_STEPS="$UPGRADE_STEPS,R.rejoin,R.signin,B.line,B.use" ;;
    esac
  fi
  cat >"$STATE/world.env" <<EOF
VER=$VER
DIST=$DIST
REALSTAMP=$REALSTAMP
ROUTER=$ROUTER
HAND_ICE=$HAND_ICE
TRUNK_ARGS="$TRUNK_ARGS"
FROM_REL=$FROM_REL
FROM_DIST=$FROM_DIST
FROM_VER=$FROM_VER
UPGRADE_PATH=$UPGRADE_PATH
UPGRADE_STEPS=$UPGRADE_STEPS
EOF
  python3 -I "$HERE/result.py" init "$STATE" "$DIST" "$VER" "$ROUTER" "$HAND_ICE" "$TRUNK_ARGS" "$(cat "$STATE/code/COMMIT" 2>/dev/null)" \
    "$([ "$TRUNK_ARGS" = "$TRUNK_ARGS_DEFAULT" ] && echo 1 || echo 0)" "$FROM_VER" "$UPGRADE_PATH"
  [ "$KEEP" = 1 ] && ln -sfn "$STATE" "$BASE/world"
else
  # shellcheck disable=SC1091
  . "$STATE/world.env"
  python3 -I "$HERE/result.py" restep "$STATE" "$STEP"
fi
TSENV=''; [ "$REALSTAMP" = 0 ] && TSENV="YGG_RELEASE_TEST_SIGNERS=/opt/test-signers"
WALK_T0=$(now)

# ================================================================================================ signatures
if [ -z "$STEP" ]; then
  step_begin sig
  # the key the installers trust: the one embedded in root.sh / trunk.sh (YGG_SIGNER); a published release must
  # also verify against the repo's allowed_signers (the real key), a test candidate against its throwaway key
  sed -n "s/^YGG_SIGNER='\(.*\)'\$/\1/p" "$DIST/root.sh" | head -1 >"$STATE/signers"
  if [ "$REALSTAMP" = 0 ]; then
    if [ -n "$SIGNERS" ]; then cp "$SIGNERS" "$STATE/signers"
    elif [ -n "$DIST_KEY" ]; then printf 'release@yggdrasil namespaces="yggdrasil-release" %s\n' "$(ssh-keygen -y -f "$DIST_KEY" | cut -d' ' -f1-2)" >"$STATE/signers"
    elif [ -f "$DIST/../../test-signers" ]; then cp "$DIST/../../test-signers" "$STATE/signers"
    else echo "a test-signed dist: give --signers FILE or --dist-key KEY"; exit 64; fi
  fi
  chmod 644 "$STATE/signers"
  SIGOK=0 SUMOK=0 KEYOK=1
  ssh-keygen -Y verify -f "$STATE/signers" -I release@yggdrasil -n yggdrasil-release -s "$DIST/SHA256SUMS.sig" \
    <"$DIST/SHA256SUMS" >"$STATE/log/sig.log" 2>&1 && SIGOK=1
  (cd "$DIST" && sha256sum -c --quiet SHA256SUMS) >>"$STATE/log/sig.log" 2>&1 && SUMOK=1
  if [ "$REALSTAMP" = 1 ]; then
    ssh-keygen -Y verify -f "$ROOT/allowed_signers" -I release@yggdrasil -n yggdrasil-release -s "$DIST/SHA256SUMS.sig" \
      <"$DIST/SHA256SUMS" >>"$STATE/log/sig.log" 2>&1 || KEYOK=0
  elif ssh-keygen -Y verify -f "$ROOT/allowed_signers" -I release@yggdrasil -n yggdrasil-release -s "$DIST/SHA256SUMS.sig" \
      <"$DIST/SHA256SUMS" >/dev/null 2>&1; then KEYOK=0; echo "a TEST candidate signed by the REAL key" >>"$STATE/log/sig.log"; fi
  st=red; [ $SIGOK = 1 ] && [ $SUMOK = 1 ] && [ $KEYOK = 1 ] && st=green
  check sig sig "$st" "" "SHA256SUMS signed by the key the installers embed ($([ "$REALSTAMP" = 1 ] && echo 'the real release key' || echo 'a throwaway test key')); every file matches" \
    "signature $SIGOK · sums $SUMOK · key $KEYOK (v$VER, $(wc -l <"$DIST/SHA256SUMS") files)" log/sig.log
  st_from=green
  if [ -n "$FROM_DIST" ]; then
    FSIG=0 FSUM=0
    ssh-keygen -Y verify -f "$ROOT/allowed_signers" -I release@yggdrasil -n yggdrasil-release -s "$FROM_DIST/SHA256SUMS.sig" \
      <"$FROM_DIST/SHA256SUMS" >"$STATE/log/sig-from.log" 2>&1 && FSIG=1
    (cd "$FROM_DIST" && sha256sum -c --quiet SHA256SUMS) >>"$STATE/log/sig-from.log" 2>&1 && FSUM=1
    st_from=red; [ $FSIG = 1 ] && [ $FSUM = 1 ] && st_from=green
    check sig sig.from "$st_from" "" "--from v$FROM_VER: SHA256SUMS verifies with the repo's real allowed_signers; every file matches" \
      "signature $FSIG · sums $FSUM (v$FROM_VER, $(wc -l <"$FROM_DIST/SHA256SUMS") files)" log/sig-from.log
  fi
  step_end
  if [ "$st" != green ] || [ "$st_from" != green ]; then
    if [ -n "$UPGRADE_STEPS" ]; then python3 -I "$HERE/result.py" finish "$STATE" done "$UPGRADE_STEPS" list; else python3 -I "$HERE/result.py" finish "$STATE" done 0 upto; fi
    exit 1
  fi
fi

# ================================================================================================ the world
world_up() {
  local t0; t0=$(now)
  say "the world: ${ALL[*]} (state $STATE)"
  for i in ow-server:12 ow-home:omarchy ow-phone:1; do
    docker image inspect "$i" >/dev/null 2>&1 || { echo "image $i missing: bash sim/onboarding-walk/images/build.sh"; exit 2; }
  done
  for i in node:24-bookworm ghcr.io/letsencrypt/pebble:latest; do docker image inspect "$i" >/dev/null 2>&1 || docker pull -q "$i" >/dev/null; done
  local nm=${WALK_NODE_MODULES:-$HOME/Work/tree-next/branch/node_modules} pw=${PLAYWRIGHT_BROWSERS_PATH:-$HOME/.cache/ms-playwright}
  [ -d "$nm/playwright" ] && [ -d "$pw" ] || { echo "Playwright: $nm/playwright and $pw are needed"; exit 2; }
  docker rm -f "${ALL[@]}" >/dev/null 2>&1 || true
  docker network rm "$NET" "$LAN" >/dev/null 2>&1 || true
  docker network create --subnet "$S.0/24" "$NET" >/dev/null && docker network create --subnet "$L.0/24" "$LAN" >/dev/null || exit 2

  # fake GitHub: the dist as release v$VER (and as "latest"), plus --from v$FROM_VER if set; scripted model on :18397
  mkdir -p "$STATE/files/releases/download/v$VER" "$STATE/files/releases/latest/download" "$STATE/phone" "$STATE/screen"
  for d in download/v$VER latest/download; do   # hard links when they can be (a release is ~250 MB), else copies
    for f in SHA256SUMS SHA256SUMS.sig $(awk '{print $2}' "$DIST/SHA256SUMS"); do
      cp -l "$DIST/$f" "$STATE/files/releases/$d/" 2>/dev/null || cp "$DIST/$f" "$STATE/files/releases/$d/" || exit 2
    done
  done
  if [ -n "${FROM_DIST:-}" ]; then
    mkdir -p "$STATE/files/releases/download/v$FROM_VER"
    for f in SHA256SUMS SHA256SUMS.sig $(awk '{print $2}' "$FROM_DIST/SHA256SUMS"); do
      cp -l "$FROM_DIST/$f" "$STATE/files/releases/download/v$FROM_VER/" 2>/dev/null || cp "$FROM_DIST/$f" "$STATE/files/releases/download/v$FROM_VER/" || exit 2
    done
  fi
  cp "$ROOT/root/mock/mock_upstream.py" "$STATE/files/mock_upstream.py"
  # the voice step's speech models, served by "GitHub" (YGG_VOICE_MODELS_URL): fetched once into $BASE/voice-models
  VM=$BASE/voice-models; mkdir -p "$VM/asr-models" "$VM/tts-models"
  for f in asr-models/sherpa-onnx-whisper-tiny.en.tar.bz2 asr-models/silero_vad.onnx tts-models/vits-piper-fr_FR-siwis-low.tar.bz2 tts-models/vits-piper-en_US-lessac-low.tar.bz2; do
    [ -s "$VM/$f" ] || curl -fsSL --retry 3 -o "$VM/$f" "https://github.com/k2-fsa/sherpa-onnx/releases/download/$f" || rm -f "$VM/$f"
  done
  mkdir -p "$STATE/files/voice-models"; cp -rl "$VM/." "$STATE/files/voice-models/" 2>/dev/null || cp -r "$VM/." "$STATE/files/voice-models/"
  # …and its python packages ("PyPI" + get-pip.py): the computer has no way out, a person's has
  WALK_REPO=$ROOT "$HERE/voice-wheels.sh" "$BASE/voice-wheels-py314" >/dev/null || echo "!! no voice wheelhouse: the voice step will be red"
  mkdir -p "$STATE/files/voice-wheels"; cp -rl "$BASE/voice-wheels-py314/." "$STATE/files/voice-wheels/" 2>/dev/null || cp -r "$BASE/voice-wheels-py314/." "$STATE/files/voice-wheels/"
  chmod -R a+rX "$STATE/files"
  docker run -d --name ow-files --hostname files --network "$NET" --ip "$IP_FILES" --network-alias files.walk.test \
    --network-alias model.walk.test --network-alias api.z.ai -v "$STATE/files:/files:ro" -v "$HERE:/walk:ro" node:24-bookworm \
    sh -c 'python3 /walk/model.py /files/mock_upstream.py 18397 >/tmp/model.log 2>&1 & exec python3 -m http.server 8000 -d /files' >/dev/null
  docker network connect --ip "$LIP_FILES" --alias files.walk.test "$LAN" ow-files
  cat >"$STATE/pebble.json" <<'JSON'
{"pebble": {"listenAddress": "0.0.0.0:14000", "managementListenAddress": "0.0.0.0:15000",
  "certificate": "test/certs/localhost/cert.pem", "privateKey": "test/certs/localhost/key.pem",
  "httpPort": 80, "tlsPort": 443, "ocspResponderURL": "", "externalAccountBindingRequired": false,
  "keyAlgorithm": "ecdsa", "profiles": {"default": {"description": "90 days", "validityPeriod": 7776000}}}}
JSON
  chmod 644 "$STATE/pebble.json"
  docker run -d --name ow-pebble --network "$NET" --ip "$IP_PEBBLE" --network-alias pebble \
    -e PEBBLE_VA_NOSLEEP=1 -e PEBBLE_WFE_NONCEREJECT=0 -e PEBBLE_AUTHZREUSE=0 \
    -v "$STATE/pebble.json:/pebble.json:ro" ghcr.io/letsencrypt/pebble:latest -config /pebble.json >/dev/null
  # the two servers (systemd as PID 1), the computer, the phone
  docker run -d --name ow-vps --hostname vps --network "$NET" --ip "$IP_VPS" --network-alias "$TRUNK_NAME" \
    --network-alias "$AP_NAME" --network-alias "$DOMAIN" --privileged --cgroupns=private --tmpfs /run --tmpfs /run/lock ow-server:12 >/dev/null
  docker network connect --ip "$LIP_VPS" "$LAN" ow-vps
  docker run -d --name ow-box --hostname trunk-box --network "$LAN" --ip "$LIP_BOX" \
    --privileged --cgroupns=private --tmpfs /run --tmpfs /run/lock ow-server:12 >/dev/null
  docker run -d --name ow-home --hostname "$HOST_NAME" --network "$NET" --ip "$IP_HOME" -v "$STATE/screen:/screen" ow-home:omarchy >/dev/null
  # Omarchy ships uv, and root.sh then installs the voice agent with it: uv reads no PIP_*, so its "PyPI" is set here
  docker exec -u root ow-home sh -c "mkdir -p /etc/uv; printf '[pip]\nno-index = true\nfind-links = [\"$FILES/voice-wheels\"]\n' >/etc/uv/uv.toml"
  docker run -d --name ow-phone --hostname phone --network "$NET" --ip "$IP_PHONE" --cap-add NET_ADMIN \
    --user "$(id -u):$(id -g)" -e HOME=/walk/state/home -e WALK_STATE=/walk/state -e WALK_ORIGIN="$ORIGIN" \
    -e WALK_ROOT_NAME="$HOST_NAME" -e NODE_PATH=/nm -e PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    -v "$nm:/nm:ro" -v "$pw:/ms-playwright:ro" -v "$HERE:/walk/code:ro" -v "$STATE/phone:/walk/state" ow-phone:1 >/dev/null
  # the phone reaches the server's :443 and nothing else (no files, no CA, not the computer, not the trunk's box)
  dx -u 0 ow-phone sh -c "iptables -A OUTPUT -o lo -j ACCEPT && iptables -A OUTPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT &&
    iptables -A OUTPUT -d $IP_VPS -p tcp --dport 443 -j ACCEPT && iptables -A OUTPUT -d 127.0.0.11 -j ACCEPT && iptables -A OUTPUT -j REJECT" ||
    { echo "phone firewall failed"; exit 2; }

  # the test CA (Pebble's root): trusted by the computer's system store and the phone's browsers, as Let's Encrypt is
  local ok=0
  for _ in $(seq 40); do
    dx ow-files curl -sk -o /files.ca -m 2 https://pebble:15000/roots/0 2>/dev/null; docker cp ow-files:/files.ca "$STATE/ca.pem" >/dev/null 2>&1
    grep -q 'BEGIN CERTIFICATE' "$STATE/ca.pem" 2>/dev/null && { ok=1; break; }; sleep 0.5
  done
  [ $ok = 1 ] || { echo "no Pebble root"; exit 2; }
  docker cp ow-pebble:/test/certs/pebble.minica.pem "$STATE/pebble-acme.pem" >/dev/null
  chmod 644 "$STATE/ca.pem" "$STATE/pebble-acme.pem"
  docker cp "$STATE/ca.pem" ow-home:/usr/local/share/ca-certificates/walk-test-ca.crt >/dev/null && dx ow-home update-ca-certificates >/dev/null 2>&1
  cp "$STATE/ca.pem" "$STATE/phone/ca.pem"
  dx ow-phone sh -c 'mkdir -p $HOME/.pki/nssdb && certutil -d sql:$HOME/.pki/nssdb -N --empty-password &&
    certutil -d sql:$HOME/.pki/nssdb -A -t "C,," -n walk-test-ca -i /walk/state/ca.pem &&
    for p in phone-f phone-hf; do d=/walk/state/browsers/$p; mkdir -p $d && certutil -d sql:$d -N --empty-password &&
      certutil -d sql:$d -A -t "C,," -n walk-test-ca -i /walk/state/ca.pem; done' || { echo "phone CA failed"; exit 2; }
  # the computer: the owner's user, the model's address (the scripted model, outside), the test signers + pty helper
  docker cp "$STATE/signers" ow-home:/opt/test-signers >/dev/null && dx ow-home chmod 644 /opt/test-signers
  docker cp "$HERE/pty-run.py" ow-home:/opt/pty-run.py >/dev/null && dx ow-home chmod 644 /opt/pty-run.py
  if [ -n "${FROM_VER:-}" ] || [ "$JOURNEY" = 1 ]; then
    # Upgrade mode simulates a real v1.1.1 Z AI box (https://api.z.ai/api/anthropic): serve model.py over TLS :443
    # on ow-files (--network-alias api.z.ai) with a local test CA trusted by ow-home.
    mkdir -p "$STATE/zai-tls"
    openssl req -x509 -newkey rsa:2048 -nodes -keyout "$STATE/zai-tls/ca.key" -out "$STATE/zai-tls/ca.crt" \
      -days 1 -subj "/CN=Walk ZAI Mock CA" -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign" >/dev/null 2>&1
    openssl req -newkey rsa:2048 -nodes -keyout "$STATE/zai-tls/srv.key" -out "$STATE/zai-tls/srv.csr" -subj "/CN=api.z.ai" >/dev/null 2>&1
    printf 'basicConstraints=CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:api.z.ai\n' >"$STATE/zai-tls/srv.ext"
    openssl x509 -req -in "$STATE/zai-tls/srv.csr" -CA "$STATE/zai-tls/ca.crt" -CAkey "$STATE/zai-tls/ca.key" -CAcreateserial \
      -out "$STATE/zai-tls/srv.crt" -days 1 -extfile "$STATE/zai-tls/srv.ext" >/dev/null 2>&1
    docker cp "$STATE/zai-tls/ca.crt" ow-home:/usr/local/share/ca-certificates/zai-mock-ca.crt >/dev/null && dx ow-home update-ca-certificates >/dev/null 2>&1
    docker cp "$STATE/zai-tls/srv.crt" ow-files:/tmp/zai.crt >/dev/null && docker cp "$STATE/zai-tls/srv.key" ow-files:/tmp/zai.key >/dev/null
    dx ow-files sh -c 'cat >/tmp/zai-tls.py <<"PY"
import socket, ssl, threading
ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
ctx.load_cert_chain("/tmp/zai.crt", "/tmp/zai.key")
srv = socket.create_server(("0.0.0.0", 443))
def pipe(a, b):
    try:
        while True:
            d = a.recv(8192)
            if not d: break
            b.sendall(d)
    except Exception: pass
    finally:
        for s in (a, b):
            try: s.shutdown(socket.SHUT_WR)
            except Exception: pass
def handle(c):
    try:
        tls = ctx.wrap_socket(c, server_side=True)
        up = socket.create_connection(("127.0.0.1", 18397))
        threading.Thread(target=pipe, args=(tls, up), daemon=True).start()
        pipe(up, tls)
    except Exception: pass
    finally:
        try: c.close()
        except Exception: pass
while True:
    c, _ = srv.accept()
    threading.Thread(target=handle, args=(c,), daemon=True).start()
PY
nohup python3 /tmp/zai-tls.py >/tmp/zai-tls.log 2>&1 </dev/null &
for _ in $(seq 30); do python3 -c "import socket; s=socket.create_connection((\"127.0.0.1\",443),1); s.close()" 2>/dev/null && break; sleep 0.1; done'
    home "printf 'YGG_UPSTREAM_BASE_URL=https://api.z.ai/api/anthropic\nYGG_UPSTREAM_STYLE=anthropic\nYGG_UPSTREAM_API_KEY=mock\nYGG_UPSTREAM_MODEL=mock\n' >~/model.env"
  else
    home "printf 'YGG_UPSTREAM_BASE_URL=http://model.walk.test:18397\nYGG_UPSTREAM_STYLE=anthropic\nYGG_UPSTREAM_API_KEY=mock\nYGG_UPSTREAM_MODEL=mock\n' >~/model.env"
  fi

  for c in ow-vps ow-box; do
    for _ in $(seq 60); do s=$(dx "$c" systemctl is-system-running 2>/dev/null || true); case $s in running|degraded) break ;; esac; sleep 0.5; done
  done
  docker cp "$STATE/signers" ow-box:/opt/test-signers >/dev/null && dx ow-box chmod 644 /opt/test-signers
  front_up || exit 2
  python3 -I "$HERE/result.py" world "$STATE" "$t0" "$(now)"
}

# The server's front, set up the way trunk/deploy/vps-443/README.md and caddy/ljoolq-phase1.caddy say (on ljoolq: by
# hand, 2–3 Dec): sni-443 on :443 (STUN → coturn, the home ap's name → its ap, ICE-TCP → ask the trunk's box who owns
# the ufrag, else the home ap; the rest → Caddy), Caddy terminates the trunk's TLS (Pebble) → the box's :8080.
front_up() {
  local conf=$STATE/sni-443.conf
  bash "$ROOT/trunk/deploy/vps-443/make-conf.sh" "$AP_NAME" "$IP_VPS" >"$conf" || return 1
  if grep -q ice_owner "$ROUTER"; then
    printf '%s\n' "#   5. as on ljoolq (3 Dec, sni-443 v2): ICE over TCP first asks the trunk's box who registered the ufrag" \
      "ice_owner http://$LIP_BOX:8080/t/ice/owner $LIP_BOX:4479 200ms" >>"$conf"
  fi
  sed -e "s/ljoolq\.veraldar\.org/$TRUNK_NAME/g" -e "s/@CONTAINER@/$LIP_BOX/g" "$ROOT/trunk/deploy/caddy/ljoolq-phase1.caddy" >"$STATE/Caddyfile.site"
  printf '{\n\tacme_ca https://pebble:14000/dir\n\tacme_ca_root /etc/caddy/pebble-acme.pem\n\temail walk@%s\n}\n\n' "$DOMAIN" >"$STATE/Caddyfile"
  cat "$STATE/Caddyfile.site" >>"$STATE/Caddyfile"
  docker cp "$ROUTER" ow-vps:/root/sni-443.py >/dev/null && docker cp "$conf" ow-vps:/root/sni-443.conf >/dev/null &&
    docker cp "$ROOT/trunk/deploy/vps-443/yggdrasil-sni-443.service" ow-vps:/root/ >/dev/null &&
    docker cp "$STATE/Caddyfile" ow-vps:/root/Caddyfile >/dev/null && docker cp "$STATE/pebble-acme.pem" ow-vps:/root/pebble-acme.pem >/dev/null || return 1
  vps 'apt-get install -y -qq --no-install-recommends caddy python3 iptables >/dev/null 2>&1 && install -m 755 /opt/caddy/caddy /usr/bin/caddy &&
    install -d /usr/local/lib/yggdrasil-trunk /etc/trunk-ap && install -m 644 /root/sni-443.py /usr/local/lib/yggdrasil-trunk/sni-443.py &&
    install -m 644 /root/sni-443.conf /etc/trunk-ap/sni-443.conf && install -m 644 /root/yggdrasil-sni-443.service /etc/systemd/system/ &&
    install -m 644 /root/pebble-acme.pem /etc/caddy/pebble-acme.pem && install -m 644 /root/Caddyfile /etc/caddy/Caddyfile &&
    python3 -I /usr/local/lib/yggdrasil-trunk/sni-443.py -c /etc/trunk-ap/sni-443.conf --check >/dev/null 2>&1; true' >"$STATE/log/front.log" 2>&1
  vps 'systemctl daemon-reload && systemctl enable --now yggdrasil-sni-443 >/dev/null 2>&1 && systemctl restart caddy' >>"$STATE/log/front.log" 2>&1
  local i ok=0
  for i in $(seq 60); do
    vps "systemctl is-active -q yggdrasil-sni-443" && \
      vps "echo | openssl s_client -connect 127.0.0.1:8443 -servername $TRUNK_NAME 2>/dev/null | openssl x509 -noout -issuer 2>/dev/null | grep -qi pebble" 2>/dev/null && { ok=1; break; }
    sleep 0.5
  done
  vps 'journalctl -u yggdrasil-sni-443 -u caddy -o cat --no-pager | tail -20' >>"$STATE/log/front.log" 2>&1
  [ $ok = 1 ] || { echo "the server's front did not come up (log/front.log)"; tail -20 "$STATE/log/front.log"; return 1; }
  # the leaf's SPKI pin (see `fakes` in result.json: a Pebble certificate is not in the bridge's web PKI roots)
  PIN=$(vps "echo | openssl s_client -connect 127.0.0.1:8443 -servername $TRUNK_NAME 2>/dev/null | openssl x509 -pubkey -noout |
    openssl pkey -pubin -outform der | openssl dgst -sha256 -c | sed 's/.*= //'" | tr a-f A-F)
  echo "PIN='sha-256 $PIN'" >>"$STATE/world.env"
  note "front: sni-443 ($(sha256sum <"$ROUTER" | cut -c1-12)) on :443 → Caddy (Pebble cert) → $LIP_BOX:8080 · pin sha-256 ${PIN:0:23}…"
}

if [ -z "$STEP" ]; then world_up; printf 'JOURNEY=%s\n' "$JOURNEY" >>"$STATE/world.env"; fi
# shellcheck disable=SC1091
. "$STATE/world.env"
# shellcheck disable=SC1091
if [ "${JOURNEY:-0}" = 1 ]; then . "$HERE/journey.sh"; fi   # the rev 6 journey runs to its end and exits
want() { # STEP — run it? (a full walk up to --until, upgrade-mode setup steps, or exactly --step N)
  if [ -n "$STEP" ]; then [ "$STEP" = "$1" ]
  elif [ "$1" = 8v ]; then [ -z "${FROM_VER:-}" ] && [ "$UNTIL" -ge 8 ]   # voice: after real use, before the computer leaves
  elif [ -n "${FROM_VER:-}" ]; then
    case $1 in 1|2|3|6) return 0 ;; *) return 1 ;; esac
  else [ "$1" -le "$UNTIL" ]; fi
}
want_u() { # UPGRADE STEP — run it?
  [ -n "${FROM_VER:-}" ] || return 1
  if [ -n "$STEP" ]; then [ "$STEP" = "$1" ]; return; fi
  case $1 in
    morning) return 0 ;;
    A) [ "$UPGRADE_PATH" = all ] || [ "$UPGRADE_PATH" = phone ] ;;
    B.update) [ "$UPGRADE_PATH" = all ] || [ "$UPGRADE_PATH" = update ] ;;
    B.line|B.use) [ "$UPGRADE_PATH" = all ] || [ "$UPGRADE_PATH" = update ] || [ "$UPGRADE_PATH" = rejoin ] ;;
    R.*) [ "$UPGRADE_PATH" = rejoin ] ;;
    *) return 1 ;;
  esac
}
save() { printf '%s=%q\n' "$1" "$2" >>"$STATE/world.env"; printf -v "$1" '%s' "$2"; }

# ================================================================================================ 1 trunk
if want 1; then
  step_begin 1
  TRUNK_CMD="curl -fsSL $FILES/releases/download/v$VER/trunk.sh | bash -s -- $TRUNK_ARGS"
  note "pasted on the trunk's box (as root): $TRUNK_CMD"
  dx ow-box bash -c "cd /root && export TRUNK_RELEASES=$FILES/releases $TSENV && $TRUNK_CMD" >"$STATE/log/1-trunk.log" 2>&1; rc=$?
  tail -4 "$STATE/log/1-trunk.log" | sed 's/^/    | /' | cut -c1-200
  check 1 1.install "$([ $rc = 0 ] && echo green || echo red)" "" "the trunk installer, pasted on a fresh Debian 12 box, ends with exit 0" \
    "exit $rc" log/1-trunk.log
  LINK=$(sed 's/\x1b\[[0-9;]*m//g' "$STATE/log/1-trunk.log" | grep -o "$ORIGIN/claim#t=[A-Za-z0-9_-]*" | tail -1)
  QR=$(qr_of "$STATE/log/1-trunk.log" | grep "^$ORIGIN/claim#" | tail -1)
  st=red; [ -n "$QR" ] && st=green
  check 1 1.qr "$st" "" "it ends with a claim QR that scans (zbarimg) to a claim link on the trunk's address" \
    "QR → ${QR:-(none)} · printed link ${LINK:+matches: $([ "$QR" = "$LINK" ] && echo yes || echo NO)}" log/1-trunk.log
  save CLAIM_LINK "$QR"
  if [ "$HAND_ICE" = 1 ]; then
    # replay only: what was done by hand on ljoolq on 3 Dec (memory ljoolq-ice-route) — never in a gating run
    box "sed -i -e 's|^listen_ice *=.*|listen_ice     = \"$LIP_BOX:4479\"|' -e 's|^ice_owner_from *=.*|ice_owner_from = [\"$LIP_VPS/32\"]|' /etc/yggdrasil-trunk/trunk.toml &&
      systemctl restart yggdrasil-trunk" >>"$STATE/log/1-trunk.log" 2>&1
    note "REPLAY: the 3 Dec hand edit — listen_ice = \"$LIP_BOX:4479\", ice_owner_from = [\"$LIP_VPS/32\"], trunk restarted"
    for _ in $(seq 40); do box "curl -s -o /dev/null -w '%{http_code}' http://$LIP_BOX:8080/t/state" | grep -q 200 && break; sleep 0.25; done
  fi
  box "grep -E '^(listen_ice|ice_owner_from|listen_http|trusted_proxies)' /etc/yggdrasil-trunk/trunk.toml" >"$STATE/log/1-trunk.toml.txt" 2>&1
  step_end
fi

# ================================================================================================ 2 claim
if want 2; then
  step_begin 2
  if [ -z "${CLAIM_LINK:-}" ]; then
    check 2 2.claim red "" "the phone opens the QR's link and claims (Approve → email + password → authenticator)" "no claim QR from step 1"
  else
    phone 2-claim claim phone "$CLAIM_LINK"; rc=$?
    check 2 2.claim "$([ $rc = 0 ] && echo green || echo red)" "" \
      "the phone opens the QR's link and claims (Approve → email + password → authenticator code → recovery codes)" \
      "$(pj error)$( [ $rc = 0 ] && echo "claimed, landed on $(pj landed)")" log/2-claim.log $(pj shots | tr -d '[],"')
  fi
  step_end
fi

# ================================================================================================ 3 computer (+ 4's held-back link)
if want 3; then
  step_begin 3
  if [ -n "${FROM_VER:-}" ]; then
    ROOT_CMD="curl -fsSL $FILES/releases/download/v$FROM_VER/root.sh | bash -s -- --trunk $ORIGIN --upstream-env ~/model.env"
    note "upgrade mode (--from v$FROM_VER): installing the computer with published v$FROM_VER against the v$VER trunk"
    note "pasted on the computer (as $HU, with a screen): $ROOT_CMD"
    : >"$STATE/screen/opened.log"; chmod 666 "$STATE/screen/opened.log"
    ( docker exec -u "$HU" -e DISPLAY=:0 -e "YGG_RELEASES=$FILES/releases" -e "YGG_TRUNK_PIN=$PIN" ow-home \
        bash -c "cd ~ && $ROOT_CMD" >"$STATE/log/3-root.log" 2>&1; echo $? >"$STATE/log/3-root.rc" ) &
    INST=$!
    HOLD=''
  else
    ROOT_CMD="curl -fsSL $ORIGIN/install/root.sh | bash -s -- --upstream-env ~/model.env"
    note "pasted on the computer (as $HU, with a screen): $ROOT_CMD"
    : >"$STATE/screen/opened.log"; chmod 666 "$STATE/screen/opened.log"
    ( docker exec -u "$HU" -e DISPLAY=:0 -e "YGG_RELEASES=$FILES/releases" -e "YGG_TRUNK_PIN=$PIN" ${TSENV:+-e "$TSENV"} ow-home \
        bash -c "cd ~ && $ROOT_CMD" >"$STATE/log/3-root.log" 2>&1; echo $? >"$STATE/log/3-root.rc" ) &
    INST=$!
    # The held-back link (break #3): from the moment the approval lands on the computer (root.json) until 3 s after its
    # bridge starts, the server drops the computer's new connections to :443 — the root link comes up ~3 s late.
    ( DH=$HH/.local/share/yggdrasil-root
      for _ in $(seq 600); do dx ow-home test -f "$DH/root.json" && break; kill -0 $INST 2>/dev/null || exit 0; sleep 0.2; done
      vps "iptables -I INPUT -s $IP_HOME -p tcp --dport 443 --tcp-flags SYN,ACK SYN -j DROP" && echo "$(date +%T.%N | cut -c1-12) hold: the computer's new connections to :443 dropped"
      for _ in $(seq 300); do dx ow-home pgrep -f 'bifrost-net.*bridge' >/dev/null && break; sleep 0.1; done
      echo "$(date +%T.%N | cut -c1-12) hold: the bridge runs; 3 s more"; sleep 3
      vps "iptables -D INPUT -s $IP_HOME -p tcp --dport 443 --tcp-flags SYN,ACK SYN -j DROP"; echo "$(date +%T.%N | cut -c1-12) hold: released"
    ) >"$STATE/log/3-hold.log" 2>&1 &
    HOLD=$!
  fi
  # the computer's screen: a QR for the phone (gap #7), or what it opened in its own browser, or a code to type
  APPROVE='' SEEN='' t=0
  for _ in $(seq 240); do
    QRA=$(qr_of "$STATE/log/3-root.log" | grep "^$ORIGIN/" | tail -1)
    OPENED=$(sed 's/\x1b\[[0-9;]*m//g' "$STATE/log/3-root.log" | sed -n "s|.*opening \($ORIGIN/[^ ]*\) in your browser.*|\1|p" | tail -1)
    if [ -n "$QRA" ] || [ -n "$OPENED" ]; then break; fi
    [ -f "$STATE/log/3-root.rc" ] && break
    sleep 0.25
  done
  sleep 0.5; QRA=$(qr_of "$STATE/log/3-root.log" | grep "^$ORIGIN/" | tail -1)
  SCREEN=$(cut -d' ' -f2- "$STATE/screen/opened.log" | tail -1)
  if [ -n "$QRA" ]; then
    check 3 3.qr green 7 "the computer shows a QR that takes the phone to its approval (never only its own browser)" "QR → $QRA" log/3-root.log
    APPROVE=$QRA
  else
    check 3 3.qr red 7 "the computer shows a QR that takes the phone to its approval (never only its own browser)" \
      "no QR on the computer's screen; it opened its own browser at ${SCREEN:-(nothing)} (rootjoin-v1.py:388) — carrying on with the link it printed: ${OPENED:-(none)}" \
      log/3-root.log screen/opened.log
    APPROVE=$OPENED
  fi
  if [ -n "$APPROVE" ]; then
    phone 3-approve approve phone "$APPROVE"; prc=$?
  else prc=1; PR='{"error":"no approval link on the computer'"'"'s screen"}'; fi
  APR=$PR
  for _ in $(seq 480); do [ -f "$STATE/log/3-root.rc" ] && break; sleep 0.25; done
  ROOT_RC=$(cat "$STATE/log/3-root.rc" 2>/dev/null || echo timeout)
  [ -n "$HOLD" ] && wait $HOLD 2>/dev/null
  kill $INST 2>/dev/null
  [ -f "$STATE/log/3-hold.log" ] && sed 's/^/    hold /' "$STATE/log/3-hold.log"
  sed 's/\x1b\[[0-9;]*m//g' "$STATE/log/3-root.log" | tail -14 | sed 's/^/    | /' | cut -c1-200
  ROOT_ID=$(home "sed -n 's/^ROOT_ID=//p' ~/.local/share/yggdrasil-root/root.conf 2>/dev/null")
  ROOT_VER=$(home "sed -n 's/^VERSION=//p' ~/.local/share/yggdrasil-root/root.conf 2>/dev/null")
  save ROOT_ID "$ROOT_ID"; save ROOT_RC "$ROOT_RC"
  if [ -n "${FROM_VER:-}" ]; then
    # the exact Update: line vOLD printed at the end of its own install (what a person runs in Path B)
    UPDATE_CMD=$(sed 's/\x1b\[[0-9;]*m//g' "$STATE/log/3-root.log" | sed -n 's/^ *Update: *//p' | sed 's/ *(a major:.*//' | tail -1)
    save UPDATE_CMD "$UPDATE_CMD"
    save HANDOFF "$ORIGIN/"
    # wait for the vOLD bridge link to come up (v1.1.1 exits before the link is up — break #3)
    for _ in $(seq 40); do home "grep -q '\"state\": *\"up\"' ~/.local/share/yggdrasil-root/trunk-state.json" 2>/dev/null && break; sleep 0.5; done
  fi
  PR=$APR
  check 3 3.approve "$([ $prc = 0 ] && echo green || echo red)" "" "the phone approves the computer on the page the computer named (Connect root → confirm it's you)" \
    "$(pj error)$( [ $prc = 0 ] && echo "connected $(pj name)$( [ "$(pj step_up)" = true ] && echo ' (after an authenticator code)')")" log/3-approve.log $(pj shots | tr -d '[],"')
  # #3: add-your-phone QR on /auth/root #r-done -> zbarimg decode -> fresh phone scans -> member
  APR_QR_PNG=$(pj pair_qr_png); APR_QR_VIS=$(pj pair_qr_visible); APR_QR_URL=''
  [ -n "$APR_QR_PNG" ] && [ -f "$STATE/phone/$APR_QR_PNG" ] && APR_QR_URL=$(zbarimg --raw -q "$STATE/phone/$APR_QR_PNG" 2>/dev/null | tr -d '\r\n')
  APR_QR_SAFE=$(printf '%s' "$APR_QR_URL" | sed 's/t=bfnp-[^&]*/t=bfnp-<redacted>/')
  if [ -n "$APR_QR_URL" ] && printf '%s' "$APR_QR_URL" | grep -qE "^$ORIGIN/pair#.*t=bfnp-"; then
    phone 3-pair-scan pair-scan phone-p "$APR_QR_URL"; psc=$?
    check 3 3.pair-qr "$([ $psc = 0 ] && echo green || echo red)" "" \
      "after approving the computer on /auth/root (#r-done), an 'add your phone' QR is shown, decodes to /pair#…t=bfnp-…, and a fresh phone scans it → member" \
      "decoded=${APR_QR_SAFE} · scan=$psc role=$(pj role) id=$(pj device_id) hit_login=$(pj hit_login)" log/3-approve.log log/3-pair-scan.log ${APR_QR_PNG:+phone/$APR_QR_PNG} $(pj shots | tr -d '[],"')
  else
    check 3 3.pair-qr red "" \
      "after approving the computer on /auth/root (#r-done), an 'add your phone' QR is shown, decodes to /pair#…t=bfnp-…, and a fresh phone scans it → member" \
      "pair_qr_visible=${APR_QR_VIS:-false} · decoded=${APR_QR_SAFE:-(none)}" log/3-approve.log ${APR_QR_PNG:+phone/$APR_QR_PNG}
  fi
  st=red
  if [ -n "${FROM_VER:-}" ]; then
    [ "$ROOT_RC" = 0 ] && [ -n "$ROOT_ID" ] && [ "$ROOT_VER" = "$FROM_VER" ] && st=green
    check 3 3.joined "$st" "" "the computer is installed with v$FROM_VER and joined as a root" \
      "exit $ROOT_RC · root ${ROOT_ID:-(none)} · version ${ROOT_VER:-(none)} · update line: ${UPDATE_CMD:-(none)}" log/3-root.log
  else
    [ "$ROOT_RC" = 0 ] && [ -n "$ROOT_ID" ] && st=green
    check 3 3.joined "$st" "" "the computer's installer ends: exit 0, joined as a root" "exit $ROOT_RC · root ${ROOT_ID:-(none)}" log/3-root.log
  fi
  step_end
fi

# ================================================================================================ 4 honest status
if want 4; then
  step_begin 4
  P=$(sed 's/\x1b\[[0-9;]*m//g' "$STATE/log/3-root.log")
  BANNER=0; printf '%s' "$P" | grep -q 'This computer is a root of your tree' && BANNER=1
  LASTLINK=$(printf '%s\n' "$P" | grep -iE '(^|[^a-z])link([^a-z]|$)' | grep -viE 'https?://[^ ]*link' | tail -1 | sed 's/^ *//')
  WORD=$(printf '%s' "$LASTLINK" | grep -oiE '\b(online|up|connecting|offline|down|revoked|refused|not up|not online|waiting)\b' | head -1 | tr A-Z a-z)
  SAYS_ON=0; case $WORD in online|up) SAYS_ON=1 ;; esac
  phone 4-devices devices phone; ON=$(printf '%s' "$PR" | python3 -I -c 'import json,sys
d=json.load(sys.stdin); print(1 if any(r.get("id")==sys.argv[1] and r.get("online") for r in d.get("roots") or []) else 0)' "${ROOT_ID:-none}")
  if [ "${ROOT_RC:-x}" = 0 ]; then
    st=red; [ $BANNER = 1 ] && [ $SAYS_ON = 1 ] && st=green
  else
    st=red; [ $BANNER = 0 ] && [ $SAYS_ON = 0 ] && st=green
  fi
  check 4 4.honest "$st" 3 "with the root link held back ~3 s, the installer's last word on the link is true: the success banner only with the link online, else non-zero" \
    "exit ${ROOT_RC:-?} · banner $BANNER · last link line: \"${LASTLINK:-(none)}\"" log/3-root.log log/3-hold.log
  st=red; [ "${ROOT_RC:-x}" = 0 ] && [ $SAYS_ON = 1 ] && [ "$ON" = 1 ] && st=green
  check 4 4.agree "$st" 3 "the installer and the trunk agree: online (the phone's trunk page lists the computer online)" \
    "installer: ${WORD:-?} · trunk (/trunk): $([ "$ON" = 1 ] && echo online || echo 'not online')" log/4-devices.log $(pj shots | tr -d '[],"')
  step_end
fi

# ================================================================================================ 5 hand-off
if want 5; then
  step_begin 5
  P=$(sed 's/\x1b\[[0-9;]*m//g' "$STATE/log/3-root.log")
  # after the approval: a QR for the phone on the computer's screen (gap #7), or the computer's own browser opened again
  printf '%s\n' "$P" | sed -n '/approved: this computer is root/,$p' >"$STATE/log/5-after-approval.log"
  QRH=$(qr_of "$STATE/log/5-after-approval.log" | grep "^$ORIGIN" | tail -1)
  REACH=$(printf '%s\n' "$P" | sed -n "s|.*Reach it from your phone at \($ORIGIN[^ ]*\).*|\1|p" | tail -1)
  REACH=${REACH%.}; REACH=${REACH%%—*}
  if [ -n "$QRH" ]; then
    check 5 5.qr green 7 "the computer shows a QR that takes the phone into the tree" "QR → $QRH" log/5-after-approval.log
    HANDOFF=$QRH
  else
    check 5 5.qr red 7 "the computer shows a QR that takes the phone into the tree" \
      "no QR on the computer's screen after the approval — carrying on with the link it printed: ${REACH:-(none)}" log/5-after-approval.log screen/opened.log
    HANDOFF=${REACH:-$ORIGIN/}
  fi
  save HANDOFF "$HANDOFF"
  step_end
fi

# ================================================================================================ 6 account
if want 6; then
  step_begin 6
  for w in phone-c phone-f; do
    phone "6-$w" login "$w" "$HANDOFF"; rc=$?
    eng=$([ $w = phone-f ] && echo "Firefox (phone size)" || echo "Chromium (Pixel 7)")
    check 6 "6.$([ $w = phone-f ] && echo firefox || echo chromium)" "$([ $rc = 0 ] && echo green || echo red)" "" \
      "on the phone ($eng), the hand-off link → sign in: email + password + authenticator code" \
      "$(pj error)$( [ $rc = 0 ] && echo "landed first on $(pj first_landed), signed in → $(pj landed)")" "log/6-$w.log" $(pj shots | tr -d '[],"')
    [ "$(pj first_landed | cut -c1-6)" = /login ] && FRESH_LOGIN="${FRESH_LOGIN:-}$w "
  done
  check 6 6.obs9 observed 9 "observe only (#9): a sign-in made in one browser does not carry into another" \
    "fresh browsers that landed on /login first: ${FRESH_LOGIN:-none}(the phone that claimed kept its own sign-in)" log/6-phone-c.log
  step_end
fi

# ================================================================================================ 7 phone's line
if want 7; then
  step_begin 7
  for w in phone-c phone-f; do
    phone "7-$w" line "$w"; rc=$?
    if [ $w = phone-f ]; then id=7.firefox br="4,6" eng="Firefox (phone size, shipped prefs)"; else id=7.chromium br=4 eng="Chromium (Pixel 7)"; fi
    [ "$(pj door_app)" = true ] || br="1,$br"   # the door is not even the app's page (1.1.0: cc-live's JSON)
    check 7 "$id" "$([ $rc = 0 ] && echo green || echo red)" "$br" \
      "$eng: the phone's direct line (pinned WebRTC channel) opens through the server's :443, and the door's loadBox() answers over it" \
      "$(pj error)door $(pj door.status) · pin-state $(pj pin_state) in $(pj pin_ms) ms · /api/onboard $(pj onboard.s) in $(pj onboard.ms) ms" "log/7-$w.log" $(pj shots | tr -d '[],"')
  done
  vps "journalctl -u yggdrasil-sni-443 -o cat --no-pager | tail -40" >"$STATE/log/7-sni-443.log" 2>&1
  box "journalctl -u yggdrasil-trunk -o cat --no-pager | grep -iE 'ice|offer' | tail -40" >"$STATE/log/7-trunk-ice.log" 2>&1
  step_end
fi

# ================================================================================================ 8 real use
if want 8; then
  step_begin 8
  for w in phone-c phone-f; do
    WORD=WALK$(date +%s%N | cut -c9-14)$([ $w = phone-f ] && echo F || echo C)
    phone "8-$w" use "$w" "$WORD"; rc=$?
    eng=$([ $w = phone-f ] && echo Firefox || echo Chromium); sfx=$([ $w = phone-f ] && echo firefox || echo chromium)
    # break #1 is the door reaching something else than the app (1.1.0: cc-live's 401 "not allowed"); an app page
    # whose channel never opens is step 7's red (#4), carried here, not #1
    br=1 why=''
    if [ "$(pj app_answers)" != true ] && [ "$(pj door_app)" = true ] && [ "$(pj pinned)" != true ]; then
      br=4 why="blocked: the app's page loaded but its pinned channel never opened (step 7) · "
    fi
    check 8 "8.app$([ $w = phone-f ] && echo .firefox)" "$([ "$(pj app_answers)" = true ] && echo green || echo red)" "$br" \
      "$eng: the app itself answers — its /api/build JSON over the pinned channel (not cc-live's \"not allowed\")" \
      "$why$(pj error)door $(pj door.status) $(pj door.ct) · /api/build → $(pj build.s) $(pj build.ct) via $(pj build.via) · $(pj build.first)" "log/8-$w.log"
    # #10 (found by this walk, 3 Dec): root.sh:433 unsets YGG_UPSTREAM_API_KEY before :618 writes brain.env — the
    # computer's brain never has its model key, so no message is ever answered (every v1 release)
    KEYED=$(home "grep -c '^YGG_UPSTREAM_API_KEY=.' ~/.local/share/yggdrasil-root/brain.env" 2>/dev/null | head -1)
    MOCKKEY=$(home "grep -cx 'YGG_UPSTREAM_API_KEY=mock' ~/.local/share/yggdrasil-root/brain.env" 2>/dev/null | head -1)
    br=''   # what blocked the turn first (#1 the door is not the app, #4 no channel), and #10 whenever the key is missing
    if [ "$(pj door_app)" != true ]; then br=1; elif [ "$(pj pinned)" != true ]; then br=4; fi
    if [ "${KEYED:-0}" = 0 ] || pj turn_error | grep -qiE 'x-api-key|api key|unauthori[sz]ed'; then br=${br:+$br,}10; fi
    check 8 "8.turn.$sfx" "$([ "$(pj turn)" = true ] && echo green || echo red)" "$br" \
      "$eng: a message typed on the phone is answered by the computer (the scripted model)" \
      "$(pj error)$( [ "$(pj turn)" = true ] && echo "\"$WORD\" answered in $(pj reply_ms) ms" || echo "$(pj turn_error)") · the computer's brain.env holds a model key: $([ "${KEYED:-0}" -ge 1 ] 2>/dev/null && { [ "${MOCKKEY:-0}" -ge 1 ] && echo 'yes (the walk'"'"'s mock key)' || echo 'yes, NOT the mock key'; } || echo NO)" \
      "log/8-$w.log" $(pj shots | tr -d '[],"')
    # the owner's 4 Dec: a computer with no voice must say so on the first card AND say how to add it (the one command)
    ok=red; case "$(pj voice_fix)" in *"--voice"*) ok=green ;; esac
    check 8 "8.voice-guidance.$sfx" "$ok" "" \
      "$eng: with no voice on the computer, the first card says so and shows the one command that adds it (never a dead mic and \"type instead\" alone)" \
      "the card said: \"$(pj voice_note)\" · command shown: \"$(pj voice_fix)\"" "log/8-$w.log" $(pj shots | tr -d '[],"')
  done
  # break #13 (4 Dec owner live test): desktop walks the tree door → "continue here" QR → phone scans it
  # and MUST land in a live session with no /login prompt (single-use, member role, no escalation; existing
  # admin phone keeps admin role).
  phone 8-desktop-login login desktop "$ORIGIN/"; rc_dl=$?
  phone 8-door-qr1 door-qr desktop; rc_q1=$?
  QR1_PNG=$(pj qr_png); QR1_URL=''
  [ -n "$QR1_PNG" ] && [ -f "$STATE/phone/$QR1_PNG" ] && QR1_URL=$(zbarimg --raw -q "$STATE/phone/$QR1_PNG" 2>/dev/null | tr -d '\r\n')
  st=red
  if [ "$rc_dl" = 0 ] && [ "$rc_q1" = 0 ] && printf '%s' "$QR1_URL" | grep -qE "^$ORIGIN/pair#.*t=bfnp-.*door=v1\.en\.short"; then st=green; fi
  QR1_SAFE=$(printf '%s' "$QR1_URL" | sed 's/t=bfnp-[^&]*/t=bfnp-<redacted>/')
  check 8 8.handoff.qr "$st" 13 \
    "desktop door's 'continue here' QR carries a single-use hand-off token + door answers (/pair#v=2&t=bfnp-…&door=v1.en.short)" \
    "desktop login=$rc_dl · qr=$rc_q1 · decoded=${QR1_SAFE:-(none)}" log/8-door-qr1.log ${QR1_PNG:+phone/$QR1_PNG}
  if [ -n "$QR1_URL" ]; then
    phone 8-scan-c scan-handoff phone-h "$QR1_URL" fresh; rc_sc=$?
    check 8 8.handoff.chromium "$([ $rc_sc = 0 ] && echo green || echo red)" 13 \
      "Chromium (Pixel 7) scans the desktop door QR → lands signed in (member, no /login, no escalation, pinned → MAIN)" \
      "$(pj error)landed=$(pj landed) · hit_login=$(pj hit_login) · role=$(pj me.device.role) · esc=$(pj escalation) · pinned=$(pj pinned) · main=$(pj reached_main)" \
      log/8-scan-c.log $(pj shots | tr -d '[],"')
    # Single-use: a second scan of the same QR must be rejected (410 used, no cookie)
    phone 8-scan-reuse scan-handoff phone-h2 "$QR1_URL" reuse; rc_re=$?
    check 8 8.handoff.reuse "$([ $rc_re = 0 ] && echo green || echo red)" 13 \
      "a second scan of the same door hand-off QR is refused (410 used, no session cookie)" \
      "$(pj error)redeem=$(pj redeem.status)/$(pj redeem.body.why) · burned=$(pj burned) · cookie=$(pj has_device_cookie)" \
      log/8-scan-reuse.log $(pj shots | tr -d '[],"')
  else
    check 8 8.handoff.chromium red 13 "Chromium (Pixel 7) scans the desktop door QR → lands signed in (no /login)" "no QR decoded from desktop door" log/8-door-qr1.log
    check 8 8.handoff.reuse red 13 "a second scan of the same door hand-off QR is refused (410 used)" "no QR decoded from desktop door" log/8-door-qr1.log
  fi
  # Fresh Firefox phone scan on a newly minted desktop door QR
  phone 8-door-qr2 door-qr desktop; rc_q2=$?
  QR2_PNG=$(pj qr_png); QR2_URL=''
  [ -n "$QR2_PNG" ] && [ -f "$STATE/phone/$QR2_PNG" ] && QR2_URL=$(zbarimg --raw -q "$STATE/phone/$QR2_PNG" 2>/dev/null | tr -d '\r\n')
  if [ -n "$QR2_URL" ]; then
    phone 8-scan-f scan-handoff phone-hf "$QR2_URL" fresh; rc_sf=$?
    check 8 8.handoff.firefox "$([ $rc_sf = 0 ] && echo green || echo red)" 13 \
      "Firefox (phone size) scans the desktop door QR → lands signed in (member, no /login, no escalation, pinned → MAIN)" \
      "$(pj error)landed=$(pj landed) · hit_login=$(pj hit_login) · role=$(pj me.device.role) · esc=$(pj escalation) · pinned=$(pj pinned) · main=$(pj reached_main)" \
      log/8-scan-f.log $(pj shots | tr -d '[],"')
  else
    check 8 8.handoff.firefox red 13 "Firefox (phone size) scans the desktop door QR → lands signed in (no /login)" "no QR decoded from desktop door" log/8-door-qr2.log
  fi
  # Already-signed-in owner phone (admin from step 2) scans a desktop door QR → no /login, keeps admin role, token consumed
  phone 8-door-qr3 door-qr desktop; rc_q3=$?
  QR3_PNG=$(pj qr_png); QR3_URL=''
  [ -n "$QR3_PNG" ] && [ -f "$STATE/phone/$QR3_PNG" ] && QR3_URL=$(zbarimg --raw -q "$STATE/phone/$QR3_PNG" 2>/dev/null | tr -d '\r\n')
  if [ -n "$QR3_URL" ]; then
    phone 8-scan-existing scan-handoff phone "$QR3_URL" existing; rc_ex=$?
    check 8 8.handoff.existing "$([ $rc_ex = 0 ] && echo green || echo red)" 13 \
      "an already-signed-in owner phone scans the door QR → no /login, keeps its existing admin session (not downgraded)" \
      "$(pj error)landed=$(pj landed) · hit_login=$(pj hit_login) · role=$(pj me.device.role) · same_device=$(pj same_device) · already=$(pj already_signed_in)" \
      log/8-scan-existing.log $(pj shots | tr -d '[],"')
  else
    check 8 8.handoff.existing red 13 "an already-signed-in owner phone scans the door QR → keeps its existing admin session" "no QR decoded from desktop door" log/8-door-qr3.log
  fi
  step_end
  if [ "$LIVE" = 1 ] && [ -z "$STEP" ]; then
    step_begin live
    WANT=$(sha256sum <"$ROUTER" | cut -c1-64)
    GOT=$(timeout 8 ssh -o BatchMode=yes -o ConnectTimeout=5 veraldar sha256sum /usr/local/lib/yggdrasil-trunk/sni-443.py 2>"$STATE/log/live.err" | cut -c1-64)
    echo "dist $WANT · live ${GOT:-?}" >"$STATE/log/live.log"
    check live live "$([ -n "$GOT" ] && [ "$GOT" = "$WANT" ] && echo green || echo red)" "" \
      "read only: the live server's :443 router is the dist's sni-443.py (ssh veraldar sha256sum)" "dist ${WANT:0:12} · live ${GOT:0:12}" log/live.log
    step_end
  fi
fi

# ================================================================================================ 8v voice
# The owner's 4 Dec report: "voice is dead on arrival in both directions". The computer was installed the way
# step 3 does it (no terminal to ask in); here a person at a terminal runs the installer again and the
# installer proposes voice (size, time, yes by default). Then the phone holds the mic and talks; the computer
# hears (a fake mic plays voice-hello.wav), answers, and the reply's audio comes from the speech server.
if want 8v; then
  step_begin 8v
  VENV="YGG_VOICE_MODELS_URL=$FILES/voice-models YGG_GET_PIP_URL=$FILES/voice-wheels/get-pip.py PIP_FIND_LINKS=$FILES/voice-wheels PIP_NO_INDEX=1 PIP_TRUSTED_HOST=files.walk.test"
  ROOT_PREP="curl -fsSL $ORIGIN/install/root.sh | bash"
  note "a person runs it again at a terminal: $ROOT_PREP — and presses Enter at the voice question"
  PTY_ENTER=$'\n\nEND'; T_V0=$(now)
  dx -u "$HU" -e DISPLAY=:0 -e "YGG_RELEASES=$FILES/releases" -e "YGG_TRUNK_PIN=$PIN" -e "PTY_INPUTS=${PTY_ENTER}" -e PTY_TIMEOUT=600 ${TSENV:+-e "$TSENV"} ow-home \
    python3 /opt/pty-run.py /tmp/V-install.log /tmp/V-install.meta.json -- bash -c "cd ~ && $VENV bash -c 'curl -fsSL $ORIGIN/install/root.sh | bash'" >/dev/null 2>&1
  T_V1=$(now); VSECS=$(python3 -c "print(round($T_V1-$T_V0))")
  docker cp ow-home:/tmp/V-install.log "$STATE/log/8v-install.log" >/dev/null 2>&1; docker cp ow-home:/tmp/V-install.meta.json "$STATE/log/8v-install.meta.json" >/dev/null 2>&1
  VT=$(sed 's/\x1b\[[0-9;]*[A-Za-z]//g; s/\r//g' "$STATE/log/8v-install.log" 2>/dev/null)
  VRC=$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1])).get("rc","?"))' "$STATE/log/8v-install.meta.json" 2>/dev/null || echo ?)
  sed 's/\x1b\[[0-9;]*[A-Za-z]//g; s/\r//g' "$STATE/log/8v-install.log" 2>/dev/null | tail -12 | sed 's/^/    | /' | cut -c1-200
  st=red; printf '%s' "$VT" | grep -q 'Install voice' && printf '%s' "$VT" | grep -qE '[0-9]+ ?(MB|GB)' && printf '%s' "$VT" | grep -q '\[Y/n\]' && st=green
  check 8v 8v.prompt "$st" "" "at a terminal the installer proposes voice: what it is, its size and time, and Y as the default" \
    "$(printf '%s' "$VT" | grep -m1 -E 'Install it now|Install voice' | cut -c1-120 || true)$(printf '%s' "$VT" | grep -q 'Install voice' || echo '(no voice question in the installer)')" log/8v-install.log
  st=red; [ "$VRC" = 0 ] && printf '%s' "$VT" | grep -qE '^ *voice: +ready' && st=green
  check 8v 8v.installed "$st" "" "voice installs from that one answer and the installer's last word says ready (rc 0), in ${VSECS} s" \
    "rc $VRC · $(printf '%s' "$VT" | grep -m1 -E '^ *voice: ' | cut -c1-140 || true)" log/8v-install.log
  VPORT=$(home "sed -n 's/^VOICE_PORT=//p' ~/.local/share/yggdrasil-root/root.conf 2>/dev/null")
  LPORT=$(home "sed -n 's/^LK_PORT=//p' ~/.local/share/yggdrasil-root/root.conf 2>/dev/null")
  APORT=$(home "sed -n 's/^AGENT_PORT=//p' ~/.local/share/yggdrasil-root/root.conf 2>/dev/null")
  VUP=$([ -n "$VPORT" ] && home "curl -fsS -m 3 http://127.0.0.1:$VPORT/healthz" 2>/dev/null | head -c 80)
  LUP=$([ -n "$LPORT" ] && home "curl -fsS -m 3 http://127.0.0.1:$LPORT/" 2>/dev/null | head -c 20)
  AUP=$([ -n "$APORT" ] && home "curl -fsS -m 3 http://127.0.0.1:$APORT/" 2>/dev/null | head -c 20)
  st=red; [ -n "$VUP" ] && [ -n "$LUP" ] && [ -n "$AUP" ] && st=green
  check 8v 8v.services "$st" "" "the speech server, LiveKit and the voice agent run on the computer" \
    "speech server :${VPORT:-?} ${VUP:-down} · livekit :${LPORT:-?} ${LUP:-down} · agent :${APORT:-?} ${AUP:-down}" log/8v-install.log
  for w in phone-c phone-f; do
    phone "8v-$w" voice "$w"; rc=$?
    eng=$([ $w = phone-f ] && echo Firefox || echo Chromium); sfx=$([ $w = phone-f ] && echo firefox || echo chromium)
    if [ $w = phone-f ]; then
      # Firefox's fake microphone is a sine tone, never a file: it cannot say words, so no transcript to wait for
      check 8v "8v.mic.$sfx" "$([ "$(pj mic_opened)" = true ] && [ "$(pj voice_off)" != true ] && echo green || echo red)" "" \
        "$eng: voice is on for the phone and the browser gives it a microphone (a tone only: Firefox cannot play a WAV, so no transcript here)" \
        "$(pj error)voice_off=$(pj voice_off) · mic device=$(pj mic_opened) · /api/token $(pj token.s)" "log/8v-$w.log" $(pj shots | tr -d '[],"')
    else
      check 8v "8v.mic.$sfx" "$([ "$(pj mic_live)" = true ] && [ "$(pj heard)" = true ] && [ "$(pj answered)" = true ] && echo green || echo red)" "" \
        "$eng: hold the mic, say \"good morning everyone\" (fake mic + WAV): the mic glows heard, the phone shows what it heard, and the computer answers" \
        "$(pj error)live=$(pj mic_live) · heard \"$(pj transcript)\" · answer \"$(pj reply)\" in $(pj reply_ms) ms · /api/token $(pj token.s)" "log/8v-$w.log" $(pj shots | tr -d '[],"')
    fi
    if [ $w = phone-f ]; then
      check 8v "8v.tts.$sfx" "$([ "$(pj tts_ok)" = true ] && [ "$(pj tts_failed_note)" != true ] && echo green || echo red)" "" \
        "$eng: a reply's audio comes from the computer's speech server (POST /api/tts/stream: audio bytes over the pinned channel)" \
        "status $(pj tts.s) · $(pj tts.ct) · $(pj tts.bytes) bytes · rate $(pj tts.rate) · $(pj tts.ms) ms" "log/8v-$w.log"
    else
      check 8v "8v.tts.$sfx" "$([ "$(pj auto_tts_ok)" = true ] && [ "$(pj tts_ok)" = true ] && [ "$(pj tts_failed_note)" != true ] && echo green || echo red)" "" \
        "$eng: the spoken answer is auto-spoken by the app (over the voice room or /api/tts/stream) with real PCM audio bytes" \
        "auto=$(pj auto_tts.via):$(pj auto_tts.bytes)B · direct=$(pj tts.s) $(pj tts.ct) $(pj tts.bytes)B · rate $(pj tts.rate) · $(pj tts.ms) ms" "log/8v-$w.log"
    fi
  done
  for _lf in voice agent livekit app bridge; do
    home "cat ~/.local/share/yggdrasil-root/log/$_lf.log 2>/dev/null" >"$STATE/log/8v-home-$_lf.log" || true
  done
  step_end
fi

# ================================================================================================ 9 leave and come back
if want 9; then
  step_begin 9
  phone 9-signin login laptop "$ORIGIN/trunk"; rc=$?
  check 9 9.signin "$([ $rc = 0 ] && echo green || echo red)" "" "a second browser signs in: email + password + authenticator code" \
    "$(pj error)$( [ $rc = 0 ] && echo "→ $(pj landed)")" log/9-signin.log $(pj shots | tr -d '[],"')
  # #4: /devices redirects 302 -> /trunk; /roots links directly to /trunk
  phone 9-trunk-nav trunk-nav laptop; rc_nav=$?
  check 9 9.trunk-nav "$([ $rc_nav = 0 ] && echo green || echo red)" "" \
    "/devices redirects 302 → /trunk, and /roots has a direct clickable link to /trunk" \
    "$(pj error)/devices=$(pj devices_redirect) landed=$(pj devices_landed) · /roots link=$(pj roots_link_visible) href=$(pj roots_link_href) → trunk=$(pj landed_trunk) list=$(pj has_list)" \
    log/9-trunk-nav.log $(pj shots | tr -d '[],"')
  # #3: "Pair a phone" (/pair) directly from /trunk mints a scannable QR; a fresh phone joins as member
  phone 9-pair-mint pair-mint laptop; rc_pm=$?
  PQR_PNG=$(pj qr_png); PQR_URL=''
  [ -n "$PQR_PNG" ] && [ -f "$STATE/phone/$PQR_PNG" ] && PQR_URL=$(zbarimg --raw -q "$STATE/phone/$PQR_PNG" 2>/dev/null | tr -d '\r\n')
  PQR_SAFE=$(printf '%s' "$PQR_URL" | sed 's/t=bfnp-[^&]*/t=bfnp-<redacted>/')
  DEV_P2_ID=''
  if [ "$rc_pm" = 0 ] && printf '%s' "$PQR_URL" | grep -qE "^$ORIGIN/pair#.*t=bfnp-"; then
    phone 9-pair-scan pair-scan phone-p2 "$PQR_URL"; rc_ps=$?
    DEV_P2_ID=$(pj device_id)
    check 9 9.pair "$([ $rc_ps = 0 ] && echo green || echo red)" "" \
      "/trunk → 'Pair a phone' (/pair) mints a scannable QR and pairs a phone as member" \
      "decoded=${PQR_SAFE} · scan=$rc_ps role=$(pj role) id=${DEV_P2_ID:-(none)}" log/9-pair-mint.log log/9-pair-scan.log ${PQR_PNG:+phone/$PQR_PNG} $(pj shots | tr -d '[],"')
  else
    check 9 9.pair red "" "/trunk → 'Pair a phone' (/pair) mints a scannable QR and pairs a phone as member" \
      "mint=$rc_pm · decoded=${PQR_SAFE:-(none)}" log/9-pair-mint.log ${PQR_PNG:+phone/$PQR_PNG}
  fi
  # #1: Remove device on /trunk detaches immediately, shows confirmation, stays gone after reload, and revokes the phone (401 revoked)
  if [ -n "$DEV_P2_ID" ]; then
    phone 9-remove-device remove-device laptop "$DEV_P2_ID"; rc_rd=$?
    RD_DET=$(pj detached); RD_MSG=$(pj msg); RD_CNT="$(pj before_count)→$(pj count_after)"; RD_REL=$(pj reload_still_there); RD_SHOTS=$(pj shots | tr -d '[],"')
    phone 9-removed-dead check-me phone-p2
    DEAD_ST=$(pj status); DEAD_WHY=$(pj why)
    st=red; [ "$rc_rd" = 0 ] && [ "$DEAD_ST" = 401 ] && [ "$DEAD_WHY" = revoked ] && st=green
    check 9 9.remove-device "$st" "" \
      "Remove device on /trunk detaches immediately, shows visible confirmation, stays gone after reload, and kills the phone (401 revoked)" \
      "detached=$RD_DET · msg=\"$RD_MSG\" · count=$RD_CNT · after_reload_still_there=$RD_REL · phone /t/me=${DEAD_ST} (${DEAD_WHY})" \
      log/9-remove-device.log log/9-removed-dead.log $RD_SHOTS
  else
    check 9 9.remove-device red "" "Remove device on /trunk detaches immediately, stays gone after reload, and kills the phone (401 revoked)" \
      "no paired phone id from 9.pair" log/9-pair-mint.log
  fi
  # #2: Kill every branch on /trunk -> redirected to /login with killed banner, paired phone is 401, sign back in -> /trunk shows ONLY self (count=1)
  phone 9-pair-mint2 pair-mint laptop; rc_pm2=$?
  PQR2_PNG=$(pj qr_png); PQR2_URL=''
  [ -n "$PQR2_PNG" ] && [ -f "$STATE/phone/$PQR2_PNG" ] && PQR2_URL=$(zbarimg --raw -q "$STATE/phone/$PQR2_PNG" 2>/dev/null | tr -d '\r\n')
  if [ "$rc_pm2" = 0 ] && printf '%s' "$PQR2_URL" | grep -qE "^$ORIGIN/pair#.*t=bfnp-"; then
    phone 9-pair-scan2 pair-scan phone-p3 "$PQR2_URL" >/dev/null 2>&1 || true
  fi
  phone 9-kill kill laptop; rc_k=$?
  K_BEFORE=$(pj before_count); K_LAND=$(pj landed); K_BANNER=$(pj banner); K_SHOTS=$(pj shots | tr -d '[],"')
  phone 9-killed-dead check-me phone-p3
  KD_ST=$(pj status); KD_WHY=$(pj why)
  phone 9-resignin login laptop "$ORIGIN/trunk"; rc_rs=$?
  phone 9-only-self verify-only-self laptop; rc_os=$?
  OS_CNT=$(pj count_text); OS_DEVS=$(pj devices); OS_SHOTS=$(pj shots | tr -d '[],"')
  st=red; [ "$rc_k" = 0 ] && [ "$KD_ST" = 401 ] && [ "$rc_rs" = 0 ] && [ "$rc_os" = 0 ] && st=green
  check 9 9.kill "$st" "" \
    "Kill every branch signs everyone out (/login killed banner, phone 401) and after signing back in /trunk lists only the 1 new admin device" \
    "before=$K_BEFORE · landed=$K_LAND · banner=\"$K_BANNER\" · phone /t/me=${KD_ST} (${KD_WHY}) · resignin=$rc_rs · after_kill_count=$OS_CNT devices=$OS_DEVS" \
    log/9-kill.log log/9-killed-dead.log log/9-resignin.log log/9-only-self.log $K_SHOTS $OS_SHOTS
  phone 9-devices devices laptop
  LISTED=$(printf '%s' "$PR" | python3 -I -c 'import json,sys
print(1 if any(r.get("id")==sys.argv[1] for r in json.load(sys.stdin).get("roots") or []) else 0)' "${ROOT_ID:-none}")
  phone 9-remove remove laptop "${ROOT_ID:-none}"; rc=$?
  check 9 9.remove "$([ "$LISTED" = 1 ] && [ $rc = 0 ] && echo green || echo red)" "" \
    "it sees the computer on the trunk page and removes it (Remove → the sheet → confirm)" \
    "listed $LISTED · $(pj error)$( [ $rc = 0 ] && echo 'the row is gone')$( [ "$(pj step_up)" = true ] && echo ' (after a fresh code)')" log/9-remove.log $(pj shots | tr -d '[],"')
  DH=$HH/.local/share/yggdrasil-root
  for _ in $(seq 60); do home "grep -q '\"state\": *\"revoked\"' $DH/trunk-state.json" 2>/dev/null && break; sleep 0.25; done
  home "grep -o '\"state\": *\"[a-z]*\"' $DH/trunk-state.json | head -1" >"$STATE/log/9-link-state.txt" 2>&1
  ROOT_CMD="curl -fsSL $ORIGIN/install/root.sh | bash -s -- --upstream-env ~/model.env"
  docker exec -u "$HU" -e DISPLAY=:0 -e "YGG_RELEASES=$FILES/releases" -e "YGG_TRUNK_PIN=$PIN" ${TSENV:+-e "$TSENV"} ow-home \
    bash -c "cd ~ && timeout 90 bash -c '$ROOT_CMD'" >"$STATE/log/9-rerun.log" 2>&1 </dev/null; rc=$?
  P=$(sed 's/\x1b\[[0-9;]*m//g' "$STATE/log/9-rerun.log")
  BANNER=0; printf '%s' "$P" | grep -q 'This computer is a root of your tree' && BANNER=1
  HINT=0; printf '%s' "$P" | grep -q -- '--rejoin' && HINT=1
  st=red; [ $rc != 0 ] && [ $BANNER = 0 ] && [ $HINT = 1 ] && st=green
  check 9 9.rerun "$st" 2 "the removed computer's re-run (the same pasted command) stops honestly: non-zero, no success banner, says to --rejoin" \
    "exit $rc · success banner $BANNER · --rejoin named $HINT · link state at re-run: $(cat "$STATE/log/9-link-state.txt")" log/9-rerun.log
  phone 9-unclaim unclaim laptop; rc=$?
  check 9 9.unclaim "$([ $rc = 0 ] && echo green || echo red)" "" \
    "the second browser unclaims the trunk (host name typed + a fresh code) and the trunk is back to /claim" \
    "$(pj error)$(pj err)$( [ $rc = 0 ] && echo "→ $(pj landed) · /t/state $(pj state)")" log/9-unclaim.log $(pj shots | tr -d '[],"')
  # break #5: on the trunk that is new again, the server's console mints two links (QR on its screen); the first,
  # replaced, and the second, expired (its row aged in the trunk's own database — the 600 s are not waited out)
  dx ow-box trunk-ctl claim-link --qr >"$STATE/log/9-link-a.log" 2>&1
  LA=$(qr_of "$STATE/log/9-link-a.log" | grep "^$ORIGIN/claim#" | tail -1)
  dx ow-box trunk-ctl claim-link --qr >"$STATE/log/9-link-b.log" 2>&1
  LB=$(qr_of "$STATE/log/9-link-b.log" | grep "^$ORIGIN/claim#" | tail -1)
  phone 9-replaced open phone "${LA:-$ORIGIN/claim#t=none}"
  T=$(pj text); E=$(pj err_text); A=$(pj approve_visible)
  st=red
  if [ -n "$LA" ] && [ "$A" != true ] && printf '%s %s' "$E" "$T" | grep -qiE 'replac|newer link|new link was made|superseded' &&
    printf '%s %s' "$E" "$T" | grep -q 'trunk-ctl claim-link'; then st=green; fi
  check 9 9.link-replaced "$st" 5 "a REPLACED claim link says so on the phone, and how to get a fresh one (the trunk-ctl command)" \
    "the phone shows: \"$(printf '%s' "${E:-$T}" | cut -c1-220)\"" log/9-replaced.log log/9-link-a.log $(pj shots | tr -d '[],"')
  dx ow-box runuser -u trunk -- sqlite3 /var/lib/yggdrasil-trunk/trunk.db \
    "UPDATE claim SET ticket_expires = ticket_expires - 601000 WHERE id = 1;" >"$STATE/log/9-age.log" 2>&1
  phone 9-expired open phone "${LB:-$ORIGIN/claim#t=none}"
  T=$(pj text); E=$(pj err_text); A=$(pj approve_visible)
  st=red
  if [ -n "$LB" ] && [ "$A" != true ] && printf '%s %s' "$E" "$T" | grep -qi 'expired' &&
    ! printf '%s %s' "$E" "$T" | grep -qiE 'expired or used|or replaced' && printf '%s %s' "$E" "$T" | grep -q 'trunk-ctl claim-link'; then st=green; fi
  check 9 9.link-expired "$st" 5 "an EXPIRED claim link (aged 601 s in the trunk's database) says so on the phone, and how to get a fresh one" \
    "the phone shows: \"$(printf '%s' "${E:-$T}" | cut -c1-220)\"" log/9-expired.log log/9-age.log log/9-link-b.log $(pj shots | tr -d '[],"')
  step_end
fi

# ================================================================================================ upgrade mode (--from vOLD)
model_key_count() { # KEY — how many requests mock_upstream.py saw with that key
  dx ow-files curl -s http://127.0.0.1:18397/keys 2>/dev/null | python3 -I -c 'import json,sys
try: print(int(json.load(sys.stdin).get(sys.argv[1], 0)))
except Exception: print(0)' "$1"
}

if want_u morning; then
  step_begin morning
  phone morning-line-c line phone-c; rc_c=$?
  check morning morning.chromium "$([ $rc_c = 0 ] && echo green || echo red)" 4 \
    "on v$FROM_VER before any fix: Chromium (Pixel 7) pins over the v$VER trunk" \
    "$(pj error)door $(pj door.status) · pin-state $(pj pin_state) in $(pj pin_ms) ms · /api/onboard $(pj onboard.s)" \
    log/morning-line-c.log $(pj shots | tr -d '[],"')
  phone morning-line-f line phone-f; rc_f=$?
  check morning morning.firefox observed 6 \
    "observe on v$FROM_VER before update (#6): Firefox cannot pin until the box updates" \
    "pin-state $(pj pin_state) in $(pj pin_ms) ms · /api/onboard $(pj onboard.s)" \
    log/morning-line-f.log $(pj shots | tr -d '[],"')
  WORD0=WALK0$(date +%s%N | cut -c9-14)
  phone morning-use-c use phone-c "$WORD0" 10000
  HAS_URL=$(home "grep -c '^YGG_UPSTREAM_BASE_URL=.' ~/.local/share/yggdrasil-root/brain.env" 2>/dev/null | head -1)
  HAS_KEY=$(home "grep -c '^YGG_UPSTREAM_API_KEY=.' ~/.local/share/yggdrasil-root/brain.env" 2>/dev/null | head -1)
  check morning morning.broken observed 10 \
    "observe on v$FROM_VER before repair (#10): brain.env has a base URL but no key, so a message gets upstream 400" \
    "brain.env base_url=${HAS_URL:-0} key=${HAS_KEY:-0} · turn=$(pj turn) · $(pj turn_error)" \
    log/morning-use-c.log $(pj shots | tr -d '[],"')
  # snapshot vOLD brain data before Path A so Path B starts from the exact untouched morning state
  home "rm -rf ~/.local/share/yggdrasil-root/data.pre-A && cp -a ~/.local/share/yggdrasil-root/data ~/.local/share/yggdrasil-root/data.pre-A"
  step_end
fi

if want_u A; then
  step_begin A
  note "Path A (phone-only repair on v$FROM_VER): the computer is untouched; every step is a tap on Chromium (Pixel 7)"
  phone A-add add-provider phone-c zai zai https://api.z.ai/api/anthropic mock-phone mock; rc_add=$?
  PFILE_OK=0 PFILE_MODE=''
  PFILE_MODE=$(home "stat -c '%a' ~/.config/yggdrasil/providers.json 2>/dev/null" || true)
  home "grep -q '\"zai\"' ~/.config/yggdrasil/providers.json 2>/dev/null" && PFILE_OK=1
  BACK_GRP=$(pj back_shows_group); KEY_ECHO=$(pj provider_get.key_echoed); ADD_TAPS=$(pj taps)
  st=red; [ $rc_add = 0 ] && [ $PFILE_OK = 1 ] && [ "$PFILE_MODE" = 600 ] && [ "$KEY_ECHO" = false ] && st=green
  check A A.provider "$st" "" \
    "from MAIN → settings → roles → add provider (PUT /api/provider): writes providers.json (600) and never echoes the key" \
    "$(pj error)saved=$(pj saved_msg) · providers.json=$PFILE_OK (mode ${PFILE_MODE:-none}) · key_echoed=$KEY_ECHO · back_shows_group=$BACK_GRP · taps=$ADD_TAPS" \
    log/A-add.log $(pj shots | tr -d '[],"')
  # Does the 1.1.1 brain use the new provider automatically via fallback, without switching MAIN's model?
  WORD_FB=WALKFB$(date +%s%N | cut -c9-14)
  phone A-fallback use phone-c "$WORD_FB" 10000
  check A A.fallback observed "" \
    "observe: after adding the provider alone (without picking its model), does MAIN fall back to it?" \
    "turn=$(pj turn) · $([ "$(pj turn)" = true ] && echo "answered in $(pj reply_ms) ms" || echo "$(pj turn_error)")" \
    log/A-fallback.log $(pj shots | tr -d '[],"')
  # Pick the new provider's model on MAIN via real taps (/session/main/settings → runs on → zai → mock)
  phone A-pick pick-model phone-c zai mock; rc_pick=$?
  check A A.pick "$([ $rc_pick = 0 ] && echo green || echo red)" "" \
    "on /session/main/settings, under \"runs on\" → zai → tap \"mock\" (switches MAIN onto zai/mock)" \
    "$(pj error)reachable=$(pj reachable) · label=\"$(pj model_label)\" · session_model=$(pj session_model) · taps=$(pj taps)" \
    log/A-pick.log $(pj shots | tr -d '[],"')
  # Send a message on MAIN and verify the vOLD computer answers using the phone-added key (mock-phone)
  K_BEFORE=$(model_key_count mock-phone)
  WORD_A=WALKA$(date +%s%N | cut -c9-14)
  phone A-turn use phone-c "$WORD_A" 20000; rc_turn=$?
  K_AFTER=$(model_key_count mock-phone)
  STILL_VER=$(home "sed -n 's/^VERSION=//p' ~/.local/share/yggdrasil-root/root.conf 2>/dev/null")
  st=red
  [ $rc_turn = 0 ] && [ "$(pj turn)" = true ] && [ "$K_AFTER" -gt "$K_BEFORE" ] && [ "$STILL_VER" = "$FROM_VER" ] && st=green
  check A A.turn "$st" "" \
    "phone-only repair works on v$FROM_VER: a typed message on MAIN is answered using the phone-added provider key" \
    "$(pj error)$([ "$(pj turn)" = true ] && echo "\"$WORD_A\" answered in $(pj reply_ms) ms" || echo "$(pj turn_error)") · mock-phone calls $K_BEFORE→$K_AFTER · computer still v${STILL_VER:-?}" \
    log/A-turn.log $(pj shots | tr -d '[],"')
  step_end
  # Restore untouched vOLD morning state before Path B so B proves the real update path without Path A's providers.json
  if [ "$UPGRADE_PATH" = all ] && [ -z "$STEP" ]; then
    note "restoring pre-A v$FROM_VER state before Path B (removing providers.json + resetting MAIN session data)"
    PRE_SUP=$(home "cat ~/.local/share/yggdrasil-root/run/supervise.pid 2>/dev/null" || true)
    home "~/.local/share/yggdrasil-root/bin/stop >/dev/null 2>&1 || true"
    if [ -n "$PRE_SUP" ]; then
      for _ in $(seq 30); do dx ow-home awk '/^State:/{exit ($2=="Z")}' "/proc/$PRE_SUP/status" 2>/dev/null || break; sleep 0.2; done
    fi
    home "rm -f ~/.config/yggdrasil/providers.json ~/.local/share/yggdrasil-root/run/supervise.pid
      rm -rf ~/.local/share/yggdrasil-root/data && cp -a ~/.local/share/yggdrasil-root/data.pre-A ~/.local/share/yggdrasil-root/data
      ~/.local/share/yggdrasil-root/bin/start >/dev/null 2>&1"
    for _ in $(seq 40); do
      home "curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:4180/root" 2>/dev/null | grep -q 200 && \
        home "curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:4182/api/build" 2>/dev/null | grep -q 200 && \
        home "grep -q '\"state\": *\"up\"' ~/.local/share/yggdrasil-root/trunk-state.json" 2>/dev/null && break
      sleep 0.5
    done
  fi
fi

if want_u B.update; then
  step_begin B.update
  if [ "$REALSTAMP" = 0 ]; then
    # Published vOLD root.sh trusts only the real release key and refuses YGG_RELEASE_TEST_SIGNERS; for a
    # test-signed candidate use its own piped root.sh --update from ow-files (:8000, unaffected by the :443 hold).
    # Real-signed releases (REALSTAMP=1) run vOLD's exact documented update line below.
    UCMD="curl -fsSL $FILES/releases/download/v$VER/root.sh | bash -s -- --update"
  elif [ -n "${UPDATE_CMD:-}" ]; then
    UCMD=$UPDATE_CMD
  else
    UCMD="bash \"$HH/.local/share/yggdrasil/release/$FROM_VER/root/install/root.sh\" --update"
  fi
  note "Path B (box update v$FROM_VER → v$VER): running on a pty: $UCMD"
  OLD_SUP=$(home "cat ~/.local/share/yggdrasil-root/run/supervise.pid 2>/dev/null" || true)
  OLD_BR=$(dx ow-home pgrep -f 'bifrost-net.*bridge' 2>/dev/null | head -1 || true)
  rm -f "$STATE/log/B-update.done"
  # Hold back the computer's new connections to :443 for ~3 s once the new bridge spawns (#3).
  # Inserting the SYN-only DROP rule BEFORE starting --update avoids racing the fast bridge reconnect (only
  # NEW connections to :443 are dropped; downloads come from ow-files:8000, and the old link stays open until
  # root.sh stops it). Note: ow-home's PID 1 is `sleep infinity`, so exited processes stay zombies (<defunct>).
  vps "iptables -I INPUT -s $IP_HOME -p tcp --dport 443 --tcp-flags SYN,ACK SYN -j DROP" >/dev/null 2>&1
  echo "$(date +%T.%N | cut -c1-12) hold: new :443 connections dropped before update" >"$STATE/log/B-hold.log"
  ( docker exec -u "$HU" -e DISPLAY=:0 -e "YGG_RELEASES=$FILES/releases" -e "YGG_TRUNK_PIN=$PIN" \
      -e "PTY_INPUTS=mock"$'\n'"END" ${TSENV:+-e "$TSENV"} ow-home \
      python3 /opt/pty-run.py /tmp/B-update.log /tmp/B-update.meta.json -- bash -c "cd ~ && $UCMD"
    touch "$STATE/log/B-update.done" ) &
  UINST=$!
  ( for _ in $(seq 600); do
      NB=$(dx ow-home pgrep -f 'bifrost-net.*bridge' 2>/dev/null | grep -vx "${OLD_BR:-0}" | head -1 || true)
      [ -n "$NB" ] && break
      [ -f "$STATE/log/B-update.done" ] && break
      sleep 0.1
    done
    if [ -n "${NB:-}" ]; then
      echo "$(date +%T.%N | cut -c1-12) hold: new bridge runs (pid $NB); 3 s more"; sleep 3
    fi
    vps "iptables -D INPUT -s $IP_HOME -p tcp --dport 443 --tcp-flags SYN,ACK SYN -j DROP" 2>/dev/null || true
    echo "$(date +%T.%N | cut -c1-12) hold: released"
  ) >>"$STATE/log/B-hold.log" 2>&1 &
  UHOLD=$!
  wait $UINST 2>/dev/null; wait $UHOLD 2>/dev/null
  # Belt-and-suspenders: never leave a DROP rule behind
  vps "while iptables -D INPUT -s $IP_HOME -p tcp --dport 443 --tcp-flags SYN,ACK SYN -j DROP 2>/dev/null; do :; done" >/dev/null 2>&1 || true
  docker cp ow-home:/tmp/B-update.log "$STATE/log/B-update.log" >/dev/null 2>&1 || : >"$STATE/log/B-update.log"
  docker cp ow-home:/tmp/B-update.meta.json "$STATE/log/B-update.meta.json" >/dev/null 2>&1 || echo '{"rc":-1}' >"$STATE/log/B-update.meta.json"
  home "tail -40 ~/.local/share/yggdrasil-root/log/app.log" >"$STATE/log/B-app.log" 2>&1 || true
  [ -f "$STATE/log/B-hold.log" ] && sed 's/^/    hold /' "$STATE/log/B-hold.log"
  sed 's/\x1b\[[0-9;]*m//g; s/\r//g' "$STATE/log/B-update.log" | tail -16 | sed 's/^/    | /' | cut -c1-200
  UPD_RC=$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1])).get("rc",-1))' "$STATE/log/B-update.meta.json")
  UPD_SENT=$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1])).get("sent",0))' "$STATE/log/B-update.meta.json")
  UPD_ECHO=$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1])).get("echoed",False))' "$STATE/log/B-update.meta.json")
  UPD_PROMPTS=$(python3 -I -c 'import json,sys; print(json.dumps(json.load(open(sys.argv[1])).get("prompts",[])))' "$STATE/log/B-update.meta.json")
  NEW_VER=$(home "sed -n 's/^VERSION=//p' ~/.local/share/yggdrasil-root/root.conf 2>/dev/null")
  st=red; [ "$UPD_RC" = 0 ] && [ "$NEW_VER" = "$VER" ] && [ "$UPD_ECHO" = False ] && st=green
  check B.update B.update.rc "$st" "" \
    "the documented update line upgrades v$FROM_VER → v$VER on a pty (exit 0; typed key never echoed)" \
    "exit $UPD_RC · version ${NEW_VER:-(none)} (want $VER) · prompts=$UPD_PROMPTS · sent=$UPD_SENT · echoed=$UPD_ECHO" \
    log/B-update.log log/B-update.meta.json
  # Honest status (step 4 equivalent, #3)
  P=$(sed 's/\x1b\[[0-9;]*m//g; s/\r//g' "$STATE/log/B-update.log")
  BANNER=0; printf '%s' "$P" | grep -q 'This computer is a root of your tree' && BANNER=1
  LASTLINK=$(printf '%s\n' "$P" | grep -iE '(^|[^a-z])link([^a-z]|$)' | grep -viE 'https?://[^ ]*link' | tail -1 | sed 's/^ *//')
  WORD=$(printf '%s' "$LASTLINK" | grep -oiE '\b(online|up|connecting|offline|down|revoked|refused|not up|not online|waiting)\b' | head -1 | tr A-Z a-z)
  SAYS_ON=0; case $WORD in online|up) SAYS_ON=1 ;; esac
  phone B-devices devices phone; ON=$(printf '%s' "$PR" | python3 -I -c 'import json,sys
d=json.load(sys.stdin); print(1 if any(r.get("id")==sys.argv[1] and r.get("online") for r in d.get("roots") or []) else 0)' "${ROOT_ID:-none}")
  if [ "$UPD_RC" = 0 ]; then st=red; [ $BANNER = 1 ] && [ $SAYS_ON = 1 ] && st=green
  else st=red; [ $BANNER = 0 ] && [ $SAYS_ON = 0 ] && st=green; fi
  check B.update B.honest "$st" 3 \
    "after update with the link held back ~3 s, the installer's last word on the link is true" \
    "exit $UPD_RC · banner $BANNER · last link line: \"${LASTLINK:-(none)}\"" log/B-update.log log/B-hold.log
  st=red; [ "$UPD_RC" = 0 ] && [ $SAYS_ON = 1 ] && [ "$ON" = 1 ] && st=green
  check B.update B.agree "$st" 3 \
    "the updated installer and the trunk agree: online (devices page lists the computer online)" \
    "installer: ${WORD:-?} · trunk (devices page): $([ "$ON" = 1 ] && echo online || echo 'not online')" log/B-devices.log $(pj shots | tr -d '[],"')
  step_end
fi

if want_u R.rejoin; then
  step_begin R.rejoin
  AFTER="after the rejoin"; save AFTER "$AFTER"
  OLD_ROOT=$ROOT_ID; save OLD_ROOT "$OLD_ROOT"
  WANT_BUILD=$(tar -xzOf "$DIST/yggdrasil-$VER-linux-x86_64.tar.gz" "yggdrasil-$VER/branch/.next/BUILD_ID" 2>/dev/null | tr -d '\n')
  save WANT_BUILD "$WANT_BUILD"
  # 2. the server's console unclaims (ljoolq 4 Dec 10:54): the computer is revoked, every device signed out
  box "trunk-ctl unclaim --yes" >"$STATE/log/R-unclaim.log" 2>&1; urc=$?
  DH=$HH/.local/share/yggdrasil-root
  for _ in $(seq 60); do home "grep -q '\"state\": *\"revoked\"' $DH/trunk-state.json" 2>/dev/null && break; sleep 0.25; done
  LST=$(home "grep -o '\"state\": *\"[a-z]*\"' $DH/trunk-state.json | head -1" 2>/dev/null)
  check R.rejoin R.unclaim "$([ $urc = 0 ] && echo green || echo red)" "" \
    "the server's console unclaims the trunk (trunk-ctl unclaim --yes): the v$FROM_VER computer is revoked" \
    "exit $urc · the computer's link: ${LST:-?}" log/R-unclaim.log
  # 3. a fresh claim link (QR on the console's screen); the phone claims afresh: a NEW account
  dx ow-box trunk-ctl claim-link --qr >"$STATE/log/R-link.log" 2>&1
  RLINK=$(qr_of "$STATE/log/R-link.log" | grep "^$ORIGIN/claim#" | tail -1)
  phone R-claim claim phone "${RLINK:-$ORIGIN/claim}"; rc=$?
  check R.rejoin R.claim "$([ $rc = 0 ] && echo green || echo red)" "" \
    "the phone claims afresh from the console's QR: a new account, email + password + authenticator code" \
    "$(pj error)$( [ $rc = 0 ] && echo "claimed, landed on $(pj landed)")" log/R-claim.log log/R-link.log $(pj shots | tr -d '[],"')
  # 4. the owner's exact line, in a terminal (pty), the key typed when asked; 5. the phone approves
  RCMD="curl -fsSL $ORIGIN/install/root.sh | bash -s -- --rejoin -y"
  note "pasted on the computer (as $HU, in a terminal, with a screen): $RCMD"
  : >"$STATE/screen/opened.log"; chmod 666 "$STATE/screen/opened.log"
  rm -f "$STATE/log/R-rejoin.done"
  ( docker exec -u "$HU" -e DISPLAY=:0 -e "YGG_RELEASES=$FILES/releases" -e "YGG_TRUNK_PIN=$PIN" -e PTY_TIMEOUT=300 \
      -e "PTY_INPUTS=mock"$'\n'"END" ${TSENV:+-e "$TSENV"} ow-home \
      python3 /opt/pty-run.py /tmp/R-rejoin.log /tmp/R-rejoin.meta.json -- bash -c "cd ~ && $RCMD"
    touch "$STATE/log/R-rejoin.done" ) &
  RINST=$!
  # the held-back link (#3): from the NEW root.json until 3 s after the new bridge starts
  ( for _ in $(seq 1500); do
      NR=$(home "sed -n 's/.*\"root_id\": *\"\([^\"]*\)\".*/\1/p' $DH/root.json 2>/dev/null")
      [ -n "$NR" ] && [ "$NR" != "$OLD_ROOT" ] && break
      [ -f "$STATE/log/R-rejoin.done" ] && exit 0; sleep 0.2
    done
    OLD_BR=$(dx ow-home pgrep -f 'bifrost-net.*bridge' 2>/dev/null | tr '\n' ' ')
    vps "iptables -I INPUT -s $IP_HOME -p tcp --dport 443 --tcp-flags SYN,ACK SYN -j DROP" && echo "$(date +%T.%N | cut -c1-12) hold: new :443 connections dropped (new root $NR)"
    for _ in $(seq 600); do
      NB=$(dx ow-home pgrep -f 'bifrost-net.*bridge' 2>/dev/null | while read -r p; do case " $OLD_BR " in *" $p "*) ;; *) echo "$p" ;; esac; done | head -1)
      [ -n "$NB" ] && break; [ -f "$STATE/log/R-rejoin.done" ] && break; sleep 0.1
    done
    echo "$(date +%T.%N | cut -c1-12) hold: new bridge ${NB:-?}; 3 s more"; sleep 3
    vps "iptables -D INPUT -s $IP_HOME -p tcp --dport 443 --tcp-flags SYN,ACK SYN -j DROP"; echo "$(date +%T.%N | cut -c1-12) hold: released"
  ) >"$STATE/log/R-hold.log" 2>&1 &
  RHOLD=$!
  APPROVE=''
  for _ in $(seq 900); do
    docker cp ow-home:/tmp/R-rejoin.log "$STATE/log/R-rejoin.log" >/dev/null 2>&1
    QRA=$(qr_of "$STATE/log/R-rejoin.log" | grep "^$ORIGIN/" | tail -1)
    OPENED=$(sed 's/\x1b\[[0-9;]*m//g; s/\r//g' "$STATE/log/R-rejoin.log" 2>/dev/null | sed -n "s|.*opening \($ORIGIN/[^ ]*\) in your browser.*|\1|p" | tail -1)
    [ -n "$QRA" ] && { APPROVE=$QRA; break; }; [ -n "$OPENED" ] && { APPROVE=$OPENED; break; }
    [ -f "$STATE/log/R-rejoin.done" ] && break; sleep 0.3
  done
  SCREEN=$(cut -d' ' -f2- "$STATE/screen/opened.log" | tail -1)
  if [ -n "${QRA:-}" ]; then check R.rejoin R.qr green 7 "the computer shows a QR that takes the phone to its approval" "QR → $QRA" log/R-rejoin.log
  else check R.rejoin R.qr red 7 "the computer shows a QR that takes the phone to its approval" \
    "no QR; it opened its own browser at ${SCREEN:-(nothing)} — carrying on with the link it printed: ${OPENED:-(none)}" log/R-rejoin.log screen/opened.log; fi
  if [ -n "$APPROVE" ]; then phone R-approve approve phone "$APPROVE"; prc=$?; else prc=1; PR='{"error":"no approval link on the computer'"'"'s screen"}'; fi
  check R.rejoin R.approve "$([ $prc = 0 ] && echo green || echo red)" "" \
    "the phone approves the rejoining computer on the page it named (Connect root → confirm it's you)" \
    "$(pj error)$( [ $prc = 0 ] && echo "connected $(pj name)$( [ "$(pj step_up)" = true ] && echo ' (after an authenticator code)')")" log/R-approve.log $(pj shots | tr -d '[],"')
  # #3: verify #r-done add-your-phone QR works on rejoin too
  R_QR_PNG=$(pj pair_qr_png); R_QR_VIS=$(pj pair_qr_visible); R_QR_URL=''
  [ -n "$R_QR_PNG" ] && [ -f "$STATE/phone/$R_QR_PNG" ] && R_QR_URL=$(zbarimg --raw -q "$STATE/phone/$R_QR_PNG" 2>/dev/null | tr -d '\r\n')
  R_QR_SAFE=$(printf '%s' "$R_QR_URL" | sed 's/t=bfnp-[^&]*/t=bfnp-<redacted>/')
  if [ -n "$R_QR_URL" ] && printf '%s' "$R_QR_URL" | grep -qE "^$ORIGIN/pair#.*t=bfnp-"; then
    phone R-pair-scan pair-scan phone-rp "$R_QR_URL"; rpsc=$?
    check R.rejoin R.pair-qr "$([ $rpsc = 0 ] && echo green || echo red)" "" \
      "on rejoin, /auth/root #r-done shows an 'add your phone' QR that decodes to /pair#…t=bfnp-… and pairs a fresh phone as member" \
      "decoded=${R_QR_SAFE} · scan=$rpsc role=$(pj role) id=$(pj device_id) hit_login=$(pj hit_login)" log/R-approve.log log/R-pair-scan.log ${R_QR_PNG:+phone/$R_QR_PNG} $(pj shots | tr -d '[],"')
  else
    check R.rejoin R.pair-qr red "" \
      "on rejoin, /auth/root #r-done shows an 'add your phone' QR that decodes to /pair#…t=bfnp-… and pairs a fresh phone as member" \
      "pair_qr_visible=${R_QR_VIS:-false} · decoded=${R_QR_SAFE:-(none)}" log/R-approve.log ${R_QR_PNG:+phone/$R_QR_PNG}
  fi
  for _ in $(seq 900); do [ -f "$STATE/log/R-rejoin.done" ] && break; sleep 0.3; done
  wait $RHOLD 2>/dev/null; kill $RINST 2>/dev/null
  vps "while iptables -D INPUT -s $IP_HOME -p tcp --dport 443 --tcp-flags SYN,ACK SYN -j DROP 2>/dev/null; do :; done" >/dev/null 2>&1 || true
  docker cp ow-home:/tmp/R-rejoin.log "$STATE/log/R-rejoin.log" >/dev/null 2>&1
  docker cp ow-home:/tmp/R-rejoin.meta.json "$STATE/log/R-rejoin.meta.json" >/dev/null 2>&1 || echo '{"rc":-1}' >"$STATE/log/R-rejoin.meta.json"
  sed 's/^/    hold /' "$STATE/log/R-hold.log"
  sed 's/\x1b\[[0-9;]*m//g; s/\r//g' "$STATE/log/R-rejoin.log" | grep -v '^\s*$' | sed 's/^/    | /' | cut -c1-200 | grep -vE '^    \| [ ▀▄█]+$' | tail -40
  mj() { python3 -I -c 'import json,sys; v=json.load(open(sys.argv[1])).get(sys.argv[2]); print(json.dumps(v) if isinstance(v,(list,dict)) else v)' "$STATE/log/R-rejoin.meta.json" "$1"; }
  RRC=$(mj rc); RSENT=$(mj sent); RECHO=$(mj echoed); RPROMPTS=$(mj prompts)
  NEW_ROOT=$(home "sed -n 's/^ROOT_ID=//p' $DH/root.conf 2>/dev/null"); NEW_VER=$(home "sed -n 's/^VERSION=//p' $DH/root.conf 2>/dev/null")
  ROOT_ID=$NEW_ROOT; save ROOT_ID "$ROOT_ID"
  st=red; printf '%s' "$RPROMPTS" | grep -q 'API key (not shown)' && [ "$RSENT" = 1 ] && [ "$RECHO" = False ] && st=green
  check R.rejoin R.key "$st" 10b "the rejoin asks for the missing model key at the terminal (#10b), the typed key is never echoed" \
    "prompts=$RPROMPTS · sent=$RSENT · echoed=$RECHO" log/R-rejoin.log log/R-rejoin.meta.json
  st=red; [ "$RRC" = 0 ] && [ -n "$NEW_ROOT" ] && [ "$NEW_ROOT" != "$OLD_ROOT" ] && [ "$NEW_VER" = "$VER" ] && st=green
  check R.rejoin R.rc "$st" "" "the piped --rejoin -y upgrades v$FROM_VER → v$VER and rejoins as a NEW root (exit 0)" \
    "exit $RRC · root $OLD_ROOT → ${NEW_ROOT:-(none)} · version ${NEW_VER:-?} (want $VER)" log/R-rejoin.log
  P=$(sed 's/\x1b\[[0-9;]*m//g; s/\r//g' "$STATE/log/R-rejoin.log")
  BANNER=0; printf '%s' "$P" | grep -q 'This computer is a root of your tree' && BANNER=1
  LASTLINK=$(printf '%s\n' "$P" | grep -iE '(^|[^a-z])link([^a-z]|$)' | grep -viE 'https?://[^ ]*link' | tail -1 | sed 's/^ *//')
  WORD=$(printf '%s' "$LASTLINK" | grep -oiE '\b(online|up|connecting|offline|down|revoked|refused|not up|not online|waiting)\b' | head -1 | tr A-Z a-z)
  SAYS_ON=0; case $WORD in online|up) SAYS_ON=1 ;; esac
  phone R-devices devices phone; ON=$(printf '%s' "$PR" | python3 -I -c 'import json,sys
d=json.load(sys.stdin); print(1 if any(r.get("id")==sys.argv[1] and r.get("online") for r in d.get("roots") or []) else 0)' "${ROOT_ID:-none}")
  if [ "$RRC" = 0 ]; then st=red; [ $BANNER = 1 ] && [ $SAYS_ON = 1 ] && st=green; else st=red; [ $BANNER = 0 ] && [ $SAYS_ON = 0 ] && st=green; fi
  check R.rejoin R.honest "$st" 3 "with the link held back ~3 s, the rejoin's last word on the link is true" \
    "exit $RRC · banner $BANNER · last link line: \"${LASTLINK:-(none)}\"" log/R-rejoin.log log/R-hold.log
  st=red; [ "$RRC" = 0 ] && [ $SAYS_ON = 1 ] && [ "$ON" = 1 ] && st=green
  check R.rejoin R.agree "$st" 3 "the installer and the trunk agree: online (the phone's devices page)" \
    "installer: ${WORD:-?} · trunk (devices page): $([ "$ON" = 1 ] && echo online || echo 'not online')" log/R-devices.log $(pj shots | tr -d '[],"')
  step_end
fi

if want_u R.signin; then
  step_begin R.signin
  for w in phone-c phone-f; do
    phone "R-signin-$w" login "$w" "$ORIGIN/"; rc=$?
    check R.signin "R.signin.$([ $w = phone-f ] && echo firefox || echo chromium)" "$([ $rc = 0 ] && echo green || echo red)" "" \
      "the phone's browser ($w) signs in again with the new account (the unclaim signed every device out)" \
      "$(pj error)$( [ $rc = 0 ] && echo "landed first on $(pj first_landed), signed in → $(pj landed)")" "log/R-signin-$w.log" $(pj shots | tr -d '[],"')
  done
  step_end
fi

if want_u B.line; then
  step_begin B.line
  for w in phone-c phone-f; do
    phone "B-line-$w" line "$w"; rc=$?
    if [ $w = phone-f ]; then id=B.line.firefox br="4,6" eng="Firefox (phone size, shipped prefs)"; else id=B.line.chromium br=4 eng="Chromium (Pixel 7)"; fi
    [ "$(pj door_app)" = true ] || br="1,$br"
    check B.line "$id" "$([ $rc = 0 ] && echo green || echo red)" "$br" \
      "${AFTER:-after update} to v$VER, $eng: the phone's direct line opens through :443 and /api/onboard answers (Firefox must now pin: #6 fixed)" \
      "$(pj error)door $(pj door.status) · pin-state $(pj pin_state) in $(pj pin_ms) ms · /api/onboard $(pj onboard.s) in $(pj onboard.ms) ms" \
      "log/B-line-$w.log" $(pj shots | tr -d '[],"')
  done
  vps "journalctl -u yggdrasil-sni-443 -o cat --no-pager | tail -40" >"$STATE/log/B-sni-443.log" 2>&1
  box "journalctl -u yggdrasil-trunk -o cat --no-pager | grep -iE 'ice|offer' | tail -40" >"$STATE/log/B-trunk-ice.log" 2>&1
  step_end
fi

if want_u B.use; then
  step_begin B.use
  KEY_MODE=$(home "stat -c '%a' ~/.local/share/yggdrasil-root/brain.env 2>/dev/null" || true)
  KEYED=$(home "grep -c '^YGG_UPSTREAM_API_KEY=.' ~/.local/share/yggdrasil-root/brain.env" 2>/dev/null | head -1)
  MOCKKEY=$(home "grep -cx 'YGG_UPSTREAM_API_KEY=mock' ~/.local/share/yggdrasil-root/brain.env" 2>/dev/null | head -1)
  for w in phone-c phone-f; do
    KB=$(model_key_count mock)
    WORD=WALKB$(date +%s%N | cut -c9-14)$([ $w = phone-f ] && echo F || echo C)
    phone "B-use-$w" use "$w" "$WORD"; rc=$?
    KA=$(model_key_count mock)
    eng=$([ $w = phone-f ] && echo Firefox || echo Chromium); sfx=$([ $w = phone-f ] && echo firefox || echo chromium)
    br=1 why=''
    if [ "$(pj app_answers)" != true ] && [ "$(pj door_app)" = true ] && [ "$(pj pinned)" != true ]; then
      br=4 why="blocked: the app's page loaded but its pinned channel never opened (B.line) · "
    fi
    st=red; [ "$(pj app_answers)" = true ] && { [ -z "${WANT_BUILD:-}" ] || [ "$(pj build.id)" = "$WANT_BUILD" ]; } && st=green
    check B.use "B.app.$sfx" "$st" "$br" \
      "${AFTER:-after update}, $eng: /api/build answers over the pinned channel (app build $(pj build.id), want ${WANT_BUILD:-?})" \
      "$why$(pj error)door $(pj door.status) $(pj door.ct) · /api/build → $(pj build.s) $(pj build.ct) via $(pj build.via) · $(pj build.first)" "log/B-use-$w.log"
    br=''
    if [ "$(pj door_app)" != true ]; then br=1; elif [ "$(pj pinned)" != true ]; then br=4; fi
    if [ "${KEYED:-0}" = 0 ] || pj turn_error | grep -qiE 'x-api-key|api key|unauthori[sz]ed'; then br=${br:+$br,}10b; fi
    st=red
    [ "$(pj turn)" = true ] && [ "${MOCKKEY:-0}" -ge 1 ] && [ "$KEY_MODE" = 600 ] && [ "$KA" -gt "$KB" ] && st=green
    check B.use "B.turn.$sfx" "$st" "$br" \
      "${AFTER:-after update} to v$VER, $eng: a typed message is answered and brain.env (600) holds the mock key" \
      "$(pj error)$([ "$(pj turn)" = true ] && echo "\"$WORD\" answered in $(pj reply_ms) ms" || echo "$(pj turn_error)") · brain.env mode ${KEY_MODE:-?} key: $([ "${KEYED:-0}" -ge 1 ] 2>/dev/null && { [ "${MOCKKEY:-0}" -ge 1 ] && echo 'yes (mock)' || echo 'yes, NOT mock'; } || echo NO) · mock calls $KB→$KA" \
      "log/B-use-$w.log" $(pj shots | tr -d '[],"')
  done
  step_end
fi

vps "journalctl -u yggdrasil-sni-443 -o short-iso --no-pager" >"$STATE/log/sni-443.journal" 2>&1
box "journalctl -u yggdrasil-trunk -o short-iso --no-pager" >"$STATE/log/trunk.journal" 2>&1
if [ -n "${FROM_VER:-}" ]; then
  python3 -I "$HERE/result.py" finish "$STATE" done "${STEP:-$UPGRADE_STEPS}" "$([ -n "$STEP" ] && echo one || echo list)" "$WALK_T0" "$(now)"
  rc=$?
else
  python3 -I "$HERE/result.py" finish "$STATE" done "${STEP:-$UNTIL}" "$([ -n "$STEP" ] && echo one || echo upto)" "$WALK_T0" "$(now)"
  rc=$?
fi
# scripts/publish.sh reads DIST/walk-result.json: written only by a complete normal run (all nine steps, no --from,
# no replay knob, the dist's own router, the default installer line) — green or red, it is the dist's last word
if [ -z "$STEP" ] && [ -z "${FROM_VER:-}" ] && [ "$UNTIL" = 9 ] && [ "$HAND_ICE" = 0 ] && [ "$ROUTER" = "$DIST/sni-443.py" ] && [ "$TRUNK_ARGS" = "$TRUNK_ARGS_DEFAULT" ]; then
  if cp "$STATE/result.json" "$DIST/walk-result.json.new" 2>/dev/null && mv -f "$DIST/walk-result.json.new" "$DIST/walk-result.json"; then
    note "walk-result.json → $DIST (scripts/publish.sh $VER reads it)"
  else note "!! could not write $DIST/walk-result.json"; fi
fi
cleanup
exit $rc

#!/usr/bin/env bash
# own-trunk-e2e.sh — G4.1: YOUR OWN TRUNK (v1) end to end in docker: fresh machines, the SIGNED release
# (scripts/release.sh), Pebble ACME, scripted claim + root approval. Nothing public.
#
#   "internet" 172.31.250.0/24 (docker network ot-net, OT_SUBNET)
#     ot-files   .5   fake GitHub: dist/VERSION (signed SHA256SUMS), tampered copies, newer 1.0.x & 2.0.0
#                     releases for --update and --major gate — and an outside client (curl + v1-agent.py)
#     ot-pebble  .6   Let's Encrypt's test ACME server (HTTP-01 on port 80)
#     ot-vps-a   .10  trunk.tree.test     Debian 12 + systemd: trunk.sh --self-signed — tampered releases
#                                         refused, static trunk user, ufw, unattended-upgrades, claim via
#                                         trunk-ctl claim-code --json, /install/root.sh + /install/root.exe,
#                                         --add-name, weekly update + rollback + --major gate, --uninstall
#     ot-vps-b   .11  trunk-le.tree.test  Debian 12 + systemd + ufw: trunk.sh with Pebble standalone :80,
#                                         --renew --force (same SPKI pin), claim
#     ot-vps-c   .12  trunk-px.tree.test  Debian 12 + systemd + nginx website (www.tree.test) on :80/:443:
#                     www.tree.test       trunk.sh --behind-proxy --acme --webroot through nginx :80, then
#                                         nginx HTTPS reverse proxy -> http://127.0.0.1:8080 (XFF)
#     ot-home    .20  home computer: plain debian:12 (no node, cargo, git): curl /install/root.sh | bash,
#                     tampered releases refused, POST /t/roots/enroll approved by rig, bridge/wg/brain/
#                     app/librarian/cc-live running, trunk-state.json up, --update --major gate, --uninstall
#     ot-buster  .41  Debian 10 (glibc 2.28): refused plainly by root.sh before downloading anything
#     ot-vps-s   .13  trunk-sni.tree.test  the owner's layout (ljoolq): sni-443 v2 on :443 (the vps-443 kit's unit,
#                                          ice_owner line) → nginx TLS → trunk.sh --behind-proxy; claim
#     ot-home-s  .21  a root of trunk-sni: `curl … | bash`; then a phone's direct channel (/offer + ICE over TCP to
#                     :443, answered by the root) after the install, a trunk.sh re-run and a trunk update
#
#     ot-vps-m   .14  trunk-m.tree.test   a fresh trunk that becomes a v0.9 hub's v1 trunk: claim, trunk-ctl import-v0
#     ot-home-m  .22  a root joined the v0.9 way (join.sh's state, its dialer running): root.sh --major moves it
#                     by rebind — same id + WireGuard address, NO approval (spec §11 step 7)
#
#   sim/own-trunk-e2e.sh                 every stage (a,b,c,s,m,j,u); exit 0 = all PASS
#   OT_STAGES=a,b,c,s,m,j,u (subset) · OT_KEEP=1 leaves containers up · OT_STATE=DIR keeps state + logs
#   OT_VERSION (1.0.0-alpha.1) · OT_REUSE_BUILD=1 re-stages last release build (--no-build)
set -uo pipefail
[ -n "${YGG_HEAVY:-}" ] || exec "$(dirname "$(readlink -f "$0")")/../scripts/heavy.sh" -n "${0##*/}" bash "$0" "$@" # alone, in a memory limit
ROOT=$(cd "$(dirname "$0")/.." && pwd)
HERE=$ROOT/sim/own-trunk
TMP_BASE=${TMPDIR:-$HOME/.cache/trunk-v1/tmp/install}
mkdir -p "$TMP_BASE"
STATE=${OT_STATE:-$(mktemp -d "$TMP_BASE/own-trunk.XXXXXX")}
STAGES=,${OT_STAGES:-a,b,c,s,m,j,u},
mkdir -p "$STATE"/{files,sim,log} && chmod 755 "$STATE" "$STATE/sim"
RESULTS=$STATE/results.tsv; : >"$RESULTS"
NET=ot-net SUBNET=${OT_SUBNET:-172.31.250.0/24}; P=${SUBNET%.*}
IP_FILES=$P.5 IP_PEBBLE=$P.6 IP_A=$P.10 IP_B=$P.11 IP_C=$P.12 IP_S=$P.13 IP_M=$P.14 IP_HOME=$P.20 IP_HOME_S=$P.21 IP_HOME_M=$P.22
A=trunk.tree.test B=trunk-le.tree.test C=trunk-px.tree.test S=trunk-sni.tree.test M=trunk-m.tree.test WWW=www.tree.test
ALL=(ot-files ot-pebble ot-vps-a ot-vps-b ot-vps-c ot-vps-s ot-vps-m ot-home ot-home-s ot-home-m ot-buster)
VER=${OT_VERSION:-1.0.0-alpha.1}
DIST=$STATE/dist/$VER
KEY=$STATE/test-key/release_ed25519
GIVEN=${OT_DIST:-} REALSTAMP=0
if [ -n "$GIVEN" ]; then
  GIVEN=$(cd "$GIVEN" && pwd) || exit 2; VER=${OT_VERSION:-$(basename "$GIVEN")}; DIST=$GIVEN; KEY=${OT_DIST_KEY:-}
  grep -q "^YGG_RELEASE_TEST=''" "$DIST/root.sh" && REALSTAMP=1
fi
TS=/opt/test-signers
HU=ana HH=/home/ana
FILES_URL=http://files.tree.test:8000
TSENV="YGG_RELEASE_TEST_SIGNERS=$TS"; [ $REALSTAMP = 1 ] && TSENV=''
REL="TRUNK_RELEASES=$FILES_URL/releases $TSENV"
HREL="YGG_RELEASES=$FILES_URL/releases $TSENV"

say()  { printf '\033[1m==>\033[0m %s\n' "$*"; }
note() { printf '    %s\n' "$*"; }
pass() { printf 'PASS\t%s\t%s\n' "$1" "$2" >>"$RESULTS"; printf '\033[32mPASS\033[0m %-5s %s\n' "$1" "$2"; }
fail() { printf 'FAIL\t%s\t%s\t%s\n' "$1" "$2" "${3:-}" >>"$RESULTS"; printf '\033[31mFAIL\033[0m %-5s %s  %s\n' "$1" "$2" "${3:-}"; }
skip() { printf 'SKIP\t%s\t%s\t%s\n' "$1" "$2" "${3:-}" >>"$RESULTS"; printf '\033[33mSKIP\033[0m %-5s %s  %s\n' "$1" "$2" "${3:-}"; }
check() { # ID WHAT CMD…
  local id=$1 what=$2; shift 2
  if "$@" >>"$STATE/log/checks.log" 2>&1; then pass "$id" "$what"; else fail "$id" "$what" "(see log/checks.log)"; fi
}
stage() { case $STAGES in *,"$1",*) return 0 ;; esac; return 1; }
up() { [ -n "$(docker ps -q -f "name=^$1\$")" ]; }
dx() { docker exec "$@"; }
vps() { local c=$1; shift; docker exec "$c" bash -c "$*"; }
homesh() { docker exec -u "$HU" ot-home bash -c "$*"; }
outside() { docker exec ot-files bash -c "$*"; }
export -f dx vps homesh outside
export HU

cleanup() {
  [ "${OT_KEEP:-0}" = 1 ] && { say "kept: containers ${ALL[*]} · network $NET"; return; }
  docker rm -f "${ALL[@]}" >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
}
trap cleanup EXIT

# ------------------------------------------------------------------------------------ prerequisites
command -v docker >/dev/null || { echo "docker is needed"; exit 2; }
command -v ssh-keygen >/dev/null || { echo "ssh-keygen is needed (openssh)"; exit 2; }
cp "$HERE/v1-agent.py" "$STATE/sim/v1-agent.py" && chmod 755 "$STATE/sim/v1-agent.py"

if [ -z "$GIVEN" ]; then
  mkdir -p "$STATE/test-key" && rm -f "$KEY" "$KEY.pub"
  ssh-keygen -q -t ed25519 -N '' -C release@yggdrasil -f "$KEY" </dev/null
  printf 'release@yggdrasil namespaces="yggdrasil-release" %s\n' "$(cut -d' ' -f1-2 "$KEY.pub")" >"$STATE/test-signers"
  chmod 644 "$STATE/test-signers"
  say "a TEST release of the working tree, signed by this run's throwaway key: scripts/release.sh $VER"
  BUILD_FLAG=--dirty; [ "${OT_REUSE_BUILD:-0}" = 1 ] && BUILD_FLAG=--no-build
  TMPDIR="$TMP_BASE" YGG_RELEASE_KEY=$KEY DIST=$STATE/dist "$ROOT/scripts/release.sh" "$VER" "$BUILD_FLAG" >"$STATE/log/release.log" 2>&1 ||
    { tail -30 "$STATE/log/release.log"; exit 2; }
  ssh-keygen -Y verify -f "$STATE/test-signers" -I release@yggdrasil -n yggdrasil-release -s "$DIST/SHA256SUMS.sig" \
    <"$DIST/SHA256SUMS" >/dev/null 2>&1 || { echo "$DIST/SHA256SUMS is not signed by this run's key"; exit 2; }
  ! ssh-keygen -Y verify -f "$ROOT/allowed_signers" -I release@yggdrasil -n yggdrasil-release -s "$DIST/SHA256SUMS.sig" \
    <"$DIST/SHA256SUMS" >/dev/null 2>&1 || { echo "the test release verifies against the REAL key — refusing"; exit 2; }
  grep -q "^YGG_RELEASE_TEST='1'" "$DIST/root.sh" || { echo "the test release's root.sh is not marked YGG_RELEASE_TEST=1"; exit 2; }
else
  say "the release in $DIST (v$VER), used as it is"
  if [ $REALSTAMP = 1 ]; then sed -n "s/^YGG_SIGNER='\(.*\)'\$/\1/p" "$DIST/root.sh" | head -1 >"$STATE/test-signers"
  else printf 'release@yggdrasil namespaces="yggdrasil-release" %s\n' "$(ssh-keygen -y -f "$KEY" | cut -d' ' -f1-2)" >"$STATE/test-signers"; fi
  chmod 644 "$STATE/test-signers"
  ssh-keygen -Y verify -f "$STATE/test-signers" -I release@yggdrasil -n yggdrasil-release -s "$DIST/SHA256SUMS.sig" \
    <"$DIST/SHA256SUMS" >/dev/null 2>&1 || { echo "$DIST/SHA256SUMS is not signed by the key its installers trust"; exit 2; }
  (cd "$DIST" && sha256sum -c --quiet SHA256SUMS) || { echo "$DIST does not match its SHA256SUMS"; exit 2; }
fi
to_box() { docker cp "$STATE/test-signers" "$1:$TS" >/dev/null && docker exec "$1" chmod 644 "$TS"; }

TGZ=yggdrasil-$VER-linux-x86_64.tar.gz
docker rm -f "${ALL[@]}" >/dev/null 2>&1 || true
docker network rm "$NET" >/dev/null 2>&1 || true
say "images"
docker build -q -t ot-vps:12 -f "$HERE/vps.Dockerfile" "$HERE" >/dev/null || exit 2
for i in node:24 debian:12 debian:10 ghcr.io/letsencrypt/pebble:latest; do
  docker image inspect "$i" >/dev/null 2>&1 || docker pull -q "$i" >/dev/null
done
mkdir -p "$STATE/bin"
tar -xzf "$DIST/$TGZ" -C "$STATE/bin" --strip-components=2 "yggdrasil-$VER/bin/bifrost-net" "yggdrasil-$VER/bin/yggdrasil"

# ---- fake GitHub: good, tampered, minor update, forged update, broken update, and v2.0.0 major
R=$STATE/files/releases
mkrel() { # VERSION MODE (good | sums | asset | nosig | otherkey | broken)
  local v=$1 mode=$2 d=$R/download/v$1 f
  mkdir -p "$d"
  for f in "$DIST"/*; do
    case $(basename "$f") in SHA256SUMS|SHA256SUMS.sig) continue ;; esac
    cp "$f" "$d/$(basename "$f" | sed "s/$VER/$v/g")"
  done
  sed -i "s/^YGG_RELEASE='[^']*'/YGG_RELEASE='$v'/" "$d/trunk.sh" "$d/root.sh"
  if [ "$mode" = broken ]; then
    printf '#!/bin/sh\n# a signed release whose trunk dies at once\n[ "$1" = trunk-kek ] && exit 0\necho "broken release: $*" >&2\nexit 1\n' \
      >"$d/bifrost-net-$v-linux-x86_64"
    chmod 755 "$d/bifrost-net-$v-linux-x86_64"
  fi
  (cd "$d" && sha256sum -- * | LC_ALL=C sort -k2 >SHA256SUMS)
  if [ "$mode" = otherkey ]; then
    ssh-keygen -q -t ed25519 -N '' -C release@yggdrasil -f "$STATE/otherkey" <<<y >/dev/null 2>&1 || true
    ssh-keygen -q -Y sign -f "$STATE/otherkey" -n yggdrasil-release "$d/SHA256SUMS" </dev/null
  elif [ "$mode" != nosig ]; then
    ssh-keygen -q -Y sign -f "$KEY" -n yggdrasil-release "$d/SHA256SUMS" </dev/null
  fi
  case $mode in
    sums) sed -i -E '1s/^0/X/; 1s/^[1-9a-f]/0/; 1s/^X/1/' "$d/SHA256SUMS" ;;
    asset) printf 'x' >>"$d/bifrost-net-$v-linux-x86_64"; printf 'x' >>"$d/yggdrasil-$v-linux-x86_64.tar.gz" ;;
  esac
}
latest() { rm -rf "$R/latest"; mkdir -p "$R/latest"; cp -r "$R/download/v$1" "$R/latest/download"; chmod -R a+rX "$STATE/files"; }
mkdir -p "$R/download/v$VER" && cp "$DIST"/* "$R/download/v$VER/"
if [ -n "$KEY" ]; then
  mkrel 9.9.1 sums; mkrel 9.9.2 asset; mkrel 9.9.3 nosig; mkrel 9.9.4 otherkey
  mkrel 1.0.1-test good; mkrel 1.0.2-test sums; mkrel 1.0.3-test broken
  mkrel 2.0.0-test good
fi
latest "$VER"

# ---- Pebble: HTTP-01 on port 80
cat >"$STATE/pebble.json" <<'JSON'
{"pebble": {"listenAddress": "0.0.0.0:14000", "managementListenAddress": "0.0.0.0:15000",
  "certificate": "test/certs/localhost/cert.pem", "privateKey": "test/certs/localhost/key.pem",
  "httpPort": 80, "tlsPort": 443, "ocspResponderURL": "", "externalAccountBindingRequired": false,
  "keyAlgorithm": "ecdsa", "profiles": {"default": {"description": "90 days", "validityPeriod": 7776000}}}}
JSON
chmod 644 "$STATE/pebble.json"

say "network $NET ($SUBNET) — state + logs: $STATE"
docker network create --subnet "$SUBNET" "$NET" >/dev/null || exit 2
docker run -d --name ot-files --hostname files --network "$NET" --ip "$IP_FILES" --network-alias files.tree.test \
  -v "$STATE/files:/files:ro" -v "$STATE/sim:/sim" node:24 python3 -m http.server 8000 -d /files >/dev/null
docker run -d --name ot-pebble --network "$NET" --ip "$IP_PEBBLE" --network-alias pebble \
  -e PEBBLE_VA_NOSLEEP=1 -e PEBBLE_WFE_NONCEREJECT=0 -e PEBBLE_AUTHZREUSE=0 \
  -v "$STATE/pebble.json:/pebble.json:ro" ghcr.io/letsencrypt/pebble:latest -config /pebble.json >/dev/null
docker cp ot-pebble:/test/certs/pebble.minica.pem "$STATE/sim/pebble-acme-ca.pem" >/dev/null
for _ in $(seq 30); do outside "curl -sk -o /sim/pebble-root.pem https://pebble:15000/roots/0" && [ -s "$STATE/sim/pebble-root.pem" ] && break; sleep 1; done

new_vps() { # NAME IP ALIAS…
  local n=$1 ip=$2; shift 2
  local al=(); for a in "$@"; do al+=(--network-alias "$a"); done
  docker run -d --name "$n" --hostname "${n#ot-}" --network "$NET" --ip "$ip" "${al[@]}" --privileged --cgroupns=private \
    --tmpfs /run --tmpfs /run/lock ot-vps:12 >/dev/null
  for _ in $(seq 30); do s=$(dx "$n" systemctl is-system-running 2>/dev/null || true); case $s in running|degraded) break ;; esac; sleep 1; done
}
pin_of() { sed -n 's/.*pin: *sha-256 \([0-9A-F:]*\).*/\1/p' "$1" | tail -1; }

# ---- n0: newer() and major_of() in trunk.sh and root.sh
newer_ok() {
  local f
  for f in trunk/install/trunk.sh root/install/root.sh; do
    bash -c 'set -euo pipefail; eval "$(sed -n "/^newer() {/,/^}/p" "$1")"; eval "$(sed -n "/^major_of() {/p" "$1")"
      t() { if newer "$1" "$2"; then r=true; else r=false; fi; [ "$r" = "$3" ] || { echo "$0: newer $1 $2 → $r, not $3"; exit 1; }; }
      t 1.0.0-alpha.1 1.0.0 false; t 1.0.0 1.0.0-alpha.1 true; t 1.0.1-test 1.0.0 true; t 1.0.0 1.0.0 false
      t 1.10.0 1.9.9 true; t 2.0.0-test 1.0.1-test true
      [ "$(major_of 1.0.0-alpha.1)" = 1 ] && [ "$(major_of 2.0.0-test)" = 2 ]' "$f" "$ROOT/$f" || return 1
  done
}
check n0 "newer() & major_of(): pre-release < release, 1.x vs 2.x — in trunk.sh and root.sh" newer_ok

# =========================================================================================== stage a
if stage a; then
  say "stage a: fresh VPS, trunk.sh v1 --self-signed (signed, static user, claim, /install/root.sh, update + --major)"
  new_vps ot-vps-a "$IP_A" "$A" "extra.trunk.tree.test"; to_box ot-vps-a
  docker cp "$DIST/trunk.sh" ot-vps-a:/root/trunk.sh >/dev/null
  vps ot-vps-a "sed \"s/^YGG_RELEASE_TEST='1'/YGG_RELEASE_TEST=''/\" /root/trunk.sh >/root/trunk-real.sh &&
    cp /root/trunk.sh /root/trunk-changed.sh && echo '# one line more' >>/root/trunk-changed.sh"
  vps ot-vps-a "cd /root && $REL YGG_RELEASE_TEST_SIGNERS=$TS bash trunk-real.sh --name $A --self-signed -y" >"$STATE/log/a0p-real.log" 2>&1; rc=$?
  check a0p "a real release's trunk.sh with YGG_RELEASE_TEST_SIGNERS refuses (64) before anything" \
    bash -c "[ $rc = 64 ] && grep -q 'it trusts only the yggdrasil release key' '$STATE/log/a0p-real.log'"
  vps ot-vps-a "cd /root && $REL bash trunk-changed.sh --name $A --self-signed -y" >"$STATE/log/a0s-changed.log" 2>&1; rc=$?
  check a0s "a tampered trunk.sh stops before installing anything" \
    bash -c "[ $rc = 1 ] && grep -q 'is not the one release v$VER signed' '$STATE/log/a0s-changed.log' && \
      ! docker exec ot-vps-a test -e /usr/local/lib/yggdrasil-trunk/bifrost-net"

  if [ -n "$KEY" ]; then
    for v in 9.9.1 9.9.3 9.9.4; do
      vps ot-vps-a "cd /root && $REL bash trunk.sh --name $A --self-signed --version v$v -y" >"$STATE/log/a0-$v.log" 2>&1; echo "rc=$?" >>"$STATE/log/a0-$v.log"
    done
    check a0 "forged releases refused (SHA256SUMS changed / unsigned / other key), nothing installed" \
      bash -c "grep -q 'NOT signed by the yggdrasil release key' '$STATE/log/a0-9.9.1.log' && grep -q 'rc=1' '$STATE/log/a0-9.9.1.log' && \
        grep -q 'has no signature (SHA256SUMS.sig)' '$STATE/log/a0-9.9.3.log' && grep -q 'rc=1' '$STATE/log/a0-9.9.3.log' && \
        grep -q 'NOT signed by the yggdrasil release key' '$STATE/log/a0-9.9.4.log' && grep -q 'rc=1' '$STATE/log/a0-9.9.4.log' && \
        ! docker exec ot-vps-a test -e /usr/local/lib/yggdrasil-trunk/bifrost-net && ! docker exec ot-vps-a test -e /etc/yggdrasil-trunk"
    vps ot-vps-a "cd /root && $REL bash trunk.sh --name $A --self-signed --version v9.9.2 -y" >"$STATE/log/a0-9.9.2.log" 2>&1; rc=$?
    check a0b "changed binary after signing: signature OK, sha256 refused, nothing installed" \
      bash -c "[ $rc != 0 ] && grep -q 'signature OK' '$STATE/log/a0-9.9.2.log' && grep -q 'does not match SHA256SUMS' '$STATE/log/a0-9.9.2.log' && \
        ! docker exec ot-vps-a test -e /usr/local/lib/yggdrasil-trunk/bifrost-net"
  else
    skip a0 "forged releases refused" "needs OT_DIST_KEY"
    skip a0b "changed binary refused" "needs OT_DIST_KEY"
  fi

  vps ot-vps-a "cd /root && $REL bash trunk.sh --name $A --rp-id ${A#*.} --self-signed -y" >"$STATE/log/a1-trunk.log" 2>&1; rc=$?
  PIN_A=$(pin_of "$STATE/log/a1-trunk.log")
  check a1 "trunk.sh v1 --name $A --self-signed → exit 0, unclaimed /t/state, prints claim instructions, serves /install/root.sh + 404 root.exe" \
    bash -c "[ $rc = 0 ] && grep -q 'sudo trunk-ctl claim-link --qr' '$STATE/log/a1-trunk.log' && \
      outside \"curl -sk https://$A/t/state\" | grep -q '\"claimed\":false' && \
      outside \"curl -sk https://$A/install/root.sh\" | grep -q \"TRUNK_URL_BAKED='https://$A'\" && \
      [ \"\$(outside \"curl -sk -o /dev/null -w '%{http_code}' https://$A/install/root.exe\")\" = 404 ]"

  # ---- M6.1 / M6.3: the closing block hands over a claim LINK and a QR (no code to type)
  M6_LINK=$(grep -o "https://$A/claim#t=[A-Za-z0-9_-]*" "$STATE/log/a1-trunk.log" | head -1)
  M6_QR=$(python3 "$HERE/qr-decode.py" "$STATE/log/a1-trunk.log" 2>"$STATE/log/a1m-qr.err" || true)
  M6_TICKET=${M6_LINK##*#t=}
  M6_INFO=$(outside "curl -sk -X POST -H 'content-type: application/json' -H 'origin: https://$A' -d '{\"ticket\":\"$M6_TICKET\"}' https://$A/t/claim/ticket" 2>&1 || true)
  M6_PAGE=$(outside "curl -sk -o /dev/null -w '%{http_code}' https://$A/claim" 2>&1 || true)
  echo "link=$M6_LINK qr=$M6_QR info=$M6_INFO page=$M6_PAGE" >>"$STATE/log/checks.log"
  check a1m "M6.1 a fresh install ends with a claim link and a QR that decodes (zbarimg) to the SAME link; the ticket is live at the Approve step (console link: no code); /claim answers; M6.3 no 'Enter the code'" \
    bash -c "[ -n '$M6_LINK' ] && [ '$M6_QR' = '$M6_LINK' ] && \
      grep -q 'valid 10 minutes' '$STATE/log/a1-trunk.log' && grep -q 'sudo trunk-ctl claim-link --qr' '$STATE/log/a1-trunk.log' && \
      grep -q 'trunk-ctl claim-code --json' '$STATE/log/a1-trunk.log' && grep -q '/t/claim/begin' '$STATE/log/a1-trunk.log' && \
      ! grep -qiE 'enter the code|type the code' '$STATE/log/a1-trunk.log' && \
      printf '%s' '$M6_INFO' | grep -q '\"state\":\"begun\"' && printf '%s' '$M6_INFO' | grep -q '\"via\":\"console\"' && [ '$M6_PAGE' = 200 ]"
  M6_COUNT=$(grep -c 'valid 10 minutes' "$STATE/log/a1-trunk.log" || true)
  M6_ENTER=$(grep -ci 'enter the code' "$DIST/trunk.sh" || true)
  # the claim page the trunk embeds (include_str! in trunk/src/v1/shell/mod.rs; frontend/trunk/ since 4b8f664c) —
  # a missing file is a failure, never a silent pass or a silent empty count
  M6_CLAIM_HTML=$ROOT/frontend/trunk/claim.html
  M6_ENTER2=$( [ -f "$M6_CLAIM_HTML" ] && grep -ci 'enter the code' "$M6_CLAIM_HTML" || true)
  [ -f "$M6_CLAIM_HTML" ] || M6_ENTER2="missing:$M6_CLAIM_HTML"
  M6_ONE=$(vps ot-vps-a 'trunk-ctl claim-link' 2>/dev/null | wc -l)
  echo "a1n: enter-the-code trunk.sh=$M6_ENTER claim.html=$M6_ENTER2 · 'valid 10 minutes' x$M6_COUNT · claim-link lines $M6_ONE" >>"$STATE/log/checks.log"
  check a1n "M6.3 'enter the code' occurs 0 times in trunk.sh and claim.html; M6.4 'valid 10 minutes' exactly once in the closing block; M6.5 'trunk-ctl claim-link' prints exactly one line" \
    bash -c "[ '$M6_ENTER' = 0 ] && [ '$M6_ENTER2' = 0 ] && [ '$M6_COUNT' = 1 ] && [ '$M6_ONE' = 1 ]"

  check a2 "static trunk user (not root), ProtectSystem=strict, key+kek 600 root, /run/trunk/claim 600 trunk" \
    vps ot-vps-a "systemctl is-active -q yggdrasil-trunk && [ \"\$(ps -o user= -C bifrost-net | tr -d ' ')\" = trunk ] && \
      grep -q '^User=trunk$' /etc/systemd/system/yggdrasil-trunk.service && \
      grep -q '^ProtectSystem=strict$' /etc/systemd/system/yggdrasil-trunk.service && \
      grep -q '^ReadWritePaths=/var/lib/yggdrasil-trunk$' /etc/systemd/system/yggdrasil-trunk.service && \
      [ \"\$(stat -c '%a %U' /etc/yggdrasil-trunk/key.pem)\" = '600 root' ] && \
      [ \"\$(stat -c '%a %U' /etc/yggdrasil-trunk/trunk-kek)\" = '600 root' ] && \
      [ \"\$(stat -c '%a %U' /run/trunk/claim)\" = '600 trunk' ]"

  check a3 "ufw on (22 + 443 open, 80 not), unattended-upgrades + weekly signed update timer enabled" \
    vps ot-vps-a "ufw status | grep -q '^Status: active' && ufw status | grep -q '^22/tcp.*ALLOW' && \
      ufw status | grep -q '^443/tcp.*ALLOW' && ! ufw status | grep -q '^80/tcp' && \
      dpkg-query -W -f '\${Status}' unattended-upgrades | grep -q 'ok installed' && \
      systemctl is-enabled -q yggdrasil-trunk-update.timer && systemctl is-active -q yggdrasil-trunk-update.timer"

  KEYSUM=$(vps ot-vps-a 'sha256sum </etc/yggdrasil-trunk/key.pem')
  KEKSUM=$(vps ot-vps-a 'sha256sum </etc/yggdrasil-trunk/trunk-kek')
  vps ot-vps-a "cd /root && $REL bash trunk.sh --add-name extra.trunk.tree.test -y" >"$STATE/log/a4-addname.log" 2>&1; rc=$?
  check a4 "SPKI pin matches, --add-name writes extra_names, re-run keeps key + kek + pin" \
    bash -c "[ $rc = 0 ] && [ \"\$(docker exec ot-vps-a /usr/local/lib/yggdrasil-trunk/bifrost-net ap-pin /etc/yggdrasil-trunk/cert.pem)\" = 'pin = \"sha-256 $PIN_A\"' ] && \
      docker exec ot-vps-a grep -q 'extra_names *=.*\"extra.trunk.tree.test\"' /etc/yggdrasil-trunk/trunk.toml && \
      [ \"\$(docker exec ot-vps-a bash -c 'sha256sum </etc/yggdrasil-trunk/key.pem')\" = '$KEYSUM' ] && \
      [ \"\$(docker exec ot-vps-a bash -c 'sha256sum </etc/yggdrasil-trunk/trunk-kek')\" = '$KEKSUM' ]"

  # rp_id (spec §11 step 6): installed with --rp-id <parent>; a sibling under it is accepted, one outside
  # it is refused before anything changes, and the passkey domain can never be changed afterwards.
  vps ot-vps-a "cd /root && $REL bash trunk.sh --add-name sibling.${A#*.} -y" >"$STATE/log/a4b-sibling.log" 2>&1; rc1=$?
  vps ot-vps-a "cd /root && $REL bash trunk.sh --add-name other.example.org -y" >"$STATE/log/a4c-outside.log" 2>&1; rc2=$?
  vps ot-vps-a "cd /root && $REL bash trunk.sh --rp-id example.org -y" >"$STATE/log/a4d-rpchange.log" 2>&1; rc3=$?
  check a4r "--rp-id ${A#*.}: rp_id in trunk.toml; sibling.${A#*.} starts; other.example.org and a changed --rp-id are refused (64)" \
    bash -c "[ $rc1 = 0 ] && [ $rc2 = 64 ] && [ $rc3 = 64 ] && \
      docker exec ot-vps-a grep -qx 'rp_id          = \"${A#*.}\"' /etc/yggdrasil-trunk/trunk.toml && \
      docker exec ot-vps-a grep -q 'sibling.${A#*.}' /etc/yggdrasil-trunk/trunk.toml && \
      ! docker exec ot-vps-a grep -q 'example.org' /etc/yggdrasil-trunk/trunk.toml && \
      grep -q 'Nothing was changed' '$STATE/log/a4c-outside.log' '$STATE/log/a4d-rpchange.log' && \
      docker exec ot-vps-a systemctl is-active -q yggdrasil-trunk"

  docker cp ot-vps-a:/etc/yggdrasil-trunk/cert.pem "$STATE/sim/trunk-a.pem" >/dev/null && chmod 644 "$STATE/sim/trunk-a.pem"
  if [ $REALSTAMP = 0 ]; then
    vps ot-vps-a "mkdir -p /etc/systemd/system/yggdrasil-trunk-update.service.d && printf '[Service]\nEnvironment=YGG_RELEASE_TEST_SIGNERS=$TS\n' \
      >/etc/systemd/system/yggdrasil-trunk-update.service.d/test-signers.conf && systemctl daemon-reload"
  fi

  # ---- claim ot-vps-a via trunk-ctl claim-code --json + scripted agent
  CLAIM_JSON=$(vps ot-vps-a 'trunk-ctl claim-code --json')
  CLAIM_CODE=$(printf '%s' "$CLAIM_JSON" | python3 -c 'import json,sys; print(json.load(sys.stdin)["code"])' 2>/dev/null || true)
  outside "python3 /sim/v1-agent.py claim --url https://$A --code '$CLAIM_CODE' --cookies /sim/cookies-a.json --cacert /sim/trunk-a.pem" >"$STATE/log/a5-claim.log" 2>&1; rc=$?
  check a5 "claim via trunk-ctl claim-code --json + scripted agent: /t/state claimed, /run/trunk/claim gone, claim-code refuses" \
    bash -c "[ $rc = 0 ] && outside \"curl -s --cacert /sim/trunk-a.pem https://$A/t/state\" | grep -q '\"claimed\":true' && \
      ! docker exec ot-vps-a test -e /run/trunk/claim && \
      ! docker exec ot-vps-a trunk-ctl claim-code --json >/dev/null 2>&1"
  vps ot-vps-a "cd /root && $REL bash trunk.sh --name $A --rp-id ${A#*.} --self-signed -y" >"$STATE/log/a5r-rerun.log" 2>&1; rc=$?
  check a5r "M6.2 re-running trunk.sh on the CLAIMED trunk: exit 0, 'Your trunk is up', no claim block (no link, no QR, no CLAIM IT)" \
    bash -c "[ $rc = 0 ] && grep -q 'Your trunk is up' '$STATE/log/a5r-rerun.log' && ! grep -q 'CLAIM IT' '$STATE/log/a5r-rerun.log' && \
      ! grep -q '/claim#t=' '$STATE/log/a5r-rerun.log' && ! python3 '$HERE/qr-decode.py' '$STATE/log/a5r-rerun.log' >/dev/null 2>&1 && \
      grep -q 'Then add your computers' '$STATE/log/a5r-rerun.log'"

  # ------------------------------------------------------------------------------- home computer (root.sh)
  say "stage a: plain Debian 12 computer — /install/root.sh (tamper checks, enroll + approve, running)"
  docker run -d --name ot-home --hostname home-pc --network "$NET" --ip "$IP_HOME" \
    -v "$ROOT/root/mock:/mock:ro" -v "$STATE/sim:/sim" debian:12 sleep infinity >/dev/null
  dx ot-home bash -c 'apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
      curl ca-certificates openssh-client libopus0 python3 iproute2 procps >/dev/null && useradd -m -s /bin/bash '"$HU" >"$STATE/log/home-apt.log" 2>&1
  # trust the self-signed trunk cert in the container's system CA store
  docker cp "$STATE/sim/trunk-a.pem" ot-home:/usr/local/share/ca-certificates/trunk-a.crt >/dev/null
  dx ot-home update-ca-certificates >/dev/null 2>&1
  to_box ot-home
  docker cp "$DIST/root.sh" ot-home:"$HH/root-dist.sh" >/dev/null && dx ot-home chown "$HU:$HU" "$HH/root-dist.sh"
  homesh 'mkdir -p ~/mock && cd ~/mock && (setsid nohup python3 /mock/mock_upstream.py 18397 >mock.log 2>&1 &) &&
    printf "YGG_UPSTREAM_BASE_URL=http://127.0.0.1:18397\nYGG_UPSTREAM_STYLE=anthropic\nYGG_UPSTREAM_API_KEY=mock\nYGG_UPSTREAM_MODEL=mock\n" >~/model.env'

  check h0 "home computer has no node, npm, cargo, rustc or git" \
    homesh '! command -v node && ! command -v npm && ! command -v cargo && ! command -v rustc && ! command -v git'

  if [ -n "$KEY" ]; then
    for v in 9.9.1 9.9.2; do
      homesh "cd ~ && $HREL bash root-dist.sh --trunk https://$A --version $v --upstream-env ~/model.env" >"$STATE/log/h0-$v.log" 2>&1 </dev/null
      echo "rc=$?" >>"$STATE/log/h0-$v.log"
    done
    check h0t "root.sh refuses forged releases (SHA256SUMS changed / archive changed); nothing unpacked" \
      bash -c "grep -q 'NOT signed by the yggdrasil release key' '$STATE/log/h0-9.9.1.log' && grep -q 'rc=1' '$STATE/log/h0-9.9.1.log' && \
        grep -q 'does not match SHA256SUMS' '$STATE/log/h0-9.9.2.log' && grep -q 'rc=1' '$STATE/log/h0-9.9.2.log' && \
        ! docker exec ot-home test -e $HH/.local/share/yggdrasil/release/9.9.2"
  else
    skip h0t "root.sh refuses forged releases" "needs OT_DIST_KEY"
  fi
  homesh "sed \"s/^YGG_RELEASE_TEST='1'/YGG_RELEASE_TEST=''/\" ~/root-dist.sh >~/root-real.sh && cp ~/root-dist.sh ~/root-changed.sh && echo '# one line more' >>~/root-changed.sh"
  homesh "cd ~ && $HREL YGG_RELEASE_TEST_SIGNERS=$TS bash root-real.sh --trunk https://$A --upstream-env ~/model.env" >"$STATE/log/h0p-real.log" 2>&1 </dev/null; rc=$?
  homesh "cd ~ && $HREL bash root-changed.sh --trunk https://$A --upstream-env ~/model.env" >"$STATE/log/h0s-changed.log" 2>&1 </dev/null; rc2=$?
  check h0p "real release's root.sh with YGG_RELEASE_TEST_SIGNERS refuses (64) before downloading" \
    bash -c "[ $rc = 64 ] && grep -q 'it trusts only the yggdrasil release key' '$STATE/log/h0p-real.log'"
  check h0s "tampered root.sh stops before downloading the archive" \
    bash -c "[ $rc2 = 1 ] && grep -q 'is not the one release v$VER signed' '$STATE/log/h0s-changed.log' && \
      ! docker exec ot-home test -e $HH/.local/share/yggdrasil/release/$VER"

  # Download root.sh directly from the trunk (baked URL + trunk key), run it while the rig approves!
  homesh "curl -fsSL https://$A/install/root.sh -o ~/root.sh" >"$STATE/log/h1-fetch.log" 2>&1
  homesh "cd ~ && $HREL YGG_TRUNK_PIN='sha-256 $PIN_A' bash root.sh --upstream-env ~/model.env" >"$STATE/log/h1-root.log" 2>&1 </dev/null &
  ROOT_PID=$!
  outside "python3 /sim/v1-agent.py approve --url https://$A --cookies /sim/cookies-a.json --name home-pc --timeout 120 --cacert /sim/trunk-a.pem" >"$STATE/log/h1-approve.log" 2>&1; appr_rc=$?
  wait "$ROOT_PID"; root_rc=$?
  # wait briefly for bridge to write trunk-state.json with link.state == "up"
  for _ in $(seq 20); do
    homesh 'grep -q "\"state\": *\"up\"" ~/.local/share/yggdrasil-root/trunk-state.json 2>/dev/null' && break
    sleep 1
  done
  ROOT_ID=$(homesh 'sed -n "s/^ROOT_ID=//p" ~/.local/share/yggdrasil-root/root.conf 2>/dev/null')
  check h1 "GET /install/root.sh + enroll + rig approval: exit 0, bridge [trunk] A4, brain A5, E7 librarian+cclive, trunk-state up, online in /t/roots" \
    bash -c "[ $appr_rc = 0 ] && [ $root_rc = 0 ] && [ -n '$ROOT_ID' ] && \
      homesh 'test -f ~/.local/share/yggdrasil-root/root.json && [ \"\$(stat -c %a ~/.local/share/yggdrasil-root/root.json)\" = 600 ] && \
        grep -q \"^\[trunk\]\" ~/.local/share/yggdrasil-root/bridge.toml && \
        grep -q \"^url = \\\"https://$A\\\"\" ~/.local/share/yggdrasil-root/bridge.toml && \
        grep -q \"^root_id = \\\"$ROOT_ID\\\"\" ~/.local/share/yggdrasil-root/bridge.toml && \
        grep -q \"^trunk_state = \" ~/.local/share/yggdrasil-root/wg.toml && \
        grep -qx \"YGG_ROOT_NAME=$ROOT_ID\" ~/.local/share/yggdrasil-root/brain.env && \
        grep -q \"^YGG_PEER_TOKEN=ygp-\" ~/.local/share/yggdrasil-root/brain.env && \
        grep -qx \"BIFROST_AUTH=trunk\" ~/.local/share/yggdrasil-root/app.env && \
        test -x ~/.local/share/yggdrasil-root/librarian/librarian.py && \
        test -x ~/.local/share/yggdrasil-root/cclive/cc_live.py && \
        grep -q \"\\\"state\\\": *\\\"up\\\"\" ~/.local/share/yggdrasil-root/trunk-state.json' && \
      outside \"python3 /sim/v1-agent.py roots --url https://$A --cookies /sim/cookies-a.json --cacert /sim/trunk-a.pem\" | grep -q '\"online\": true'"

  # ---- the door (12-02 ljoolq): a signed-in device's request goes trunk → bridge → the APP's port. v1.1.0 put
  # cc-live on BRAIN_PORT+2 = the default APP_PORT 4182, so the door answered cc-live's {"error": "not allowed"}.
  door_get() { outside "python3 /sim/v1-agent.py door --url https://$A --cookies /sim/cookies-a.json --cacert /sim/trunk-a.pem --path ${1:-/api/build} --tries ${2:-30}" 2>&1; }
  ports_apart() { homesh 'D=~/.local/share/yggdrasil-root; c() { sed -n "s/^$1=//p" $D/root.conf | tail -1; }
    b=$(c BRAIN_PORT) a=$(c APP_PORT) br=$(c BRIDGE_PORT) l=$(sed -n "s/.*--port \([0-9]*\).*/\1/p" $D/bin/run-librarian) cl=$(sed -n "s/.*--port \([0-9]*\).*/\1/p" $D/bin/run-cclive)
    [ -n "$b" ] && [ -n "$a" ] && [ -n "$br" ] && [ -n "$l" ] && [ -n "$cl" ] && [ "$(c LIB_PORT)" = "$l" ] && [ "$(c CCLIVE_PORT)" = "$cl" ] &&
    [ "$(printf "%s\n" $b $a $l $cl $br $((br+1)) $((br+2)) $((br+3)) $((br+4)) | sort -u | wc -l)" = 9 ] && grep -qx "PORT=$a" $D/app.env &&
    grep -qx "YGG_HARNESS_HELPER=http://127.0.0.1:$cl" $D/brain.env && grep -qx "CC_LIVE_URL=http://127.0.0.1:$cl" $D/app.env && echo "brain $b app $a librarian $l cc-live $cl bridge $br"'; }
  # make this root look like a v1.1.0 install: no LIB/CCLIVE_PORT in root.conf, cc-live started on the app's port
  as_v110() { homesh 'D=~/.local/share/yggdrasil-root; $D/bin/stop; sleep 2; a=$(sed -n "s/^APP_PORT=//p" $D/root.conf); b=$(sed -n "s/^BRAIN_PORT=//p" $D/root.conf)
    sed -i "/^LIB_PORT=/d; /^CCLIVE_PORT=/d" $D/root.conf && sed -i "s/--port [0-9]*/--port $a/" $D/bin/run-cclive && sed -i "s/--port [0-9]*/--port $((b+1))/" $D/bin/run-librarian &&
    sed -i "s|^YGG_HARNESS_HELPER=.*|YGG_HARNESS_HELPER=http://127.0.0.1:$a|; s|^YGG_EXTENSIONS=librarian=.*|YGG_EXTENSIONS=librarian=http://127.0.0.1:$((b+1))|" $D/brain.env &&
    sed -i "s|^CC_LIVE_URL=.*|CC_LIVE_URL=http://127.0.0.1:$a|" $D/app.env && $D/bin/start'; }
  D1=$(door_get /api/build); PA=$(ports_apart); echo "h1w: door $D1 · ports $PA" >>"$STATE/log/checks.log"
  check h1w "the door: GET https://$A/api/build as the signed-in device → 200 from the root's app (auth trunk), not cc-live; nine loopback ports apart, kept in root.conf" \
    bash -c "case '${D1//\'/}' in '200 application/json '*'\"auth\":\"trunk\"'*) ;; *) exit 1 ;; esac && [ -n '$PA' ]"
  D2=$(door_get / 30); echo "h1w: door / $D2" >>"$STATE/log/checks.log"
  check h1x "the door: GET https://$A/ as the signed-in device → 200 text/html (the app's page)" \
    bash -c "case '${D2//\'/}' in '200 text/html '*) ;; *) exit 1 ;; esac"
  # ---- the brain answers a typed turn (12-03 break #10: root.sh never wrote the model key into brain.env, so every
  # message got "upstream 400 … x-api-key header missing"; the mock model checks the key as the real API does)
  brain_turn() { # → "TEXT:<the reply's text>" or what came back instead
    homesh 'p=$(sed -n "s/^BRAIN_PORT=//p" ~/.local/share/yggdrasil-root/root.conf | tail -1); python3 - "$p" <<"PY" 2>&1
import json, sys, urllib.request, urllib.error
base = "http://127.0.0.1:%s" % sys.argv[1]
def req(m, path, body=None):
    r = urllib.request.Request(base + path, data=json.dumps(body).encode() if body is not None else None, method=m, headers={"content-type": "application/json"})
    try:
        return json.load(urllib.request.urlopen(r, timeout=90))
    except urllib.error.HTTPError as e:
        return {"http": e.code, "body": e.read().decode(errors="replace")[:300]}
sid = req("POST", "/session", {"title": "own-trunk model turn"})["id"]
r = req("POST", "/session/%s/message" % sid, {"parts": [{"type": "text", "text": "reply with exactly: MODEL-KEY-OK"}]})
t = "".join(p.get("text", "") for p in (r.get("parts") or []) if p.get("type") == "text").strip()
print("TEXT:" + t if t else json.dumps(r)[:400])
PY'; }
  T1=$(brain_turn); echo "h1m: $T1" >>"$STATE/log/checks.log"
  check h1m "the root's brain answers a typed turn with the model it was installed with (brain.env carries the key: the mock model refuses a request without x-api-key)" \
    bash -c "[ '${T1//\'/}' = 'TEXT:MODEL-KEY-OK' ] && docker exec -u $HU ot-home grep -qx 'YGG_UPSTREAM_API_KEY=mock' $HH/.local/share/yggdrasil-root/brain.env && \
      [ \"\$(docker exec -u $HU ot-home stat -c %a $HH/.local/share/yggdrasil-root/brain.env)\" = 600 ] && ! grep -q 'YGG_UPSTREAM_API_KEY=mock' '$STATE/log/h1-root.log'"
  # ---- the phone's direct channel (12-03 break #4), stand-alone: the trunk owns :443 and the root's /offer answer
  # names $A:443 for ICE over TCP. v1.1.2's trunk handed every :443 connection to TLS: the channel never opened.
  ICE_A=$(outside "python3 /sim/v1-agent.py ice --url https://$A --cookies /sim/cookies-a.json --cacert /sim/trunk-a.pem" 2>&1); echo "h1i: $ICE_A" >>"$STATE/log/checks.log"
  check h1i "the phone's direct channel, stand-alone trunk: /offer through https://$A, then ICE over TCP to the root's candidate $IP_A:443 → the ROOT answers Binding Success" \
    bash -c "case '${ICE_A//\'/}' in *'\"ok\": true'*'\"$IP_A:443\"'*) ;; *) exit 1 ;; esac"
  # (h1i is a scripted phone, not Chrome: Chromium refuses ICE-TCP to a PRIVATE address below port 1024 — measured by
  # sim/ice-port-rule/run.sh — and $A is the private $IP_A in this rig, so trunk.sh must say a Chrome phone can't)
  check a1i "stand-alone trunk.toml: listen_ice empty (phones' ICE arrives on :443 itself); $A is the private $IP_A here, so trunk.sh warns that phones in Chrome cannot open the direct channel, and what works" \
    bash -c "docker exec ot-vps-a grep -q '^listen_ice *= \"\"' /etc/yggdrasil-trunk/trunk.toml && \
      grep -q \"phones in Chrome will NOT open the direct channel: $A is a private address here ($IP_A)\" '$STATE/log/a1-trunk.log' && \
      grep -q 'What works: $A on a public address' '$STATE/log/a1-trunk.log'"

  homesh "cd ~ && $HREL bash root.sh --upstream-env ~/model.env" >"$STATE/log/h2-rerun.log" 2>&1 </dev/null; rc=$?
  check h2 "root.sh re-run: idempotent (already joined, same root_id, exit 0)" \
    bash -c "[ $rc = 0 ] && grep -q 'already joined: root $ROOT_ID' '$STATE/log/h2-rerun.log'"
  check h2r "R2.5 a plain root.sh on a joined root in any other state prints a line starting 'already joined:' that contains --rejoin" \
    bash -c "grep '^.\{0,12\}already joined:' '$STATE/log/h2-rerun.log' | grep -q -e '--rejoin'"
  # ---- a v1.1.0 root (cc-live on the app's port) healed by a plain re-run: the app keeps its port, cc-live moves
  as_v110 >"$STATE/log/h2b-v110.log" 2>&1; APP0=$(homesh 'sed -n "s/^APP_PORT=//p" ~/.local/share/yggdrasil-root/root.conf')
  D3=$(door_get /api/build 8); echo "h2b: door as v1.1.0: $D3" >>"$STATE/log/checks.log"
  check h2b "precondition: laid out like v1.1.0 (cc-live on the app's port :$APP0), the door does NOT reach the app" \
    bash -c "case '${D3//\'/}' in *'\"auth\":\"trunk\"'*) exit 1 ;; esac"
  homesh "cd ~ && $HREL bash root.sh --upstream-env ~/model.env" >"$STATE/log/h2p-heal.log" 2>&1 </dev/null; rc=$?
  D4=$(door_get /api/build); PA=$(ports_apart); APP1=$(homesh 'sed -n "s/^APP_PORT=//p" ~/.local/share/yggdrasil-root/root.conf')
  echo "h2p: rc $rc · door $D4 · ports $PA · app $APP0 → $APP1" >>"$STATE/log/checks.log"
  check h2p "a v1.1.0 root healed by a plain re-run: exit 0, 'ports: one per piece … moved: … cc-live', the app keeps :$APP0, the door reaches the app, nine ports apart" \
    bash -c "[ $rc = 0 ] && grep -q 'ports: one per piece.*moved:.*cc-live' '$STATE/log/h2p-heal.log' && [ '$APP1' = '$APP0' ] && [ -n '$PA' ] && \
      grep -q 'app     http://127.0.0.1:$APP0/api/build → 200' '$STATE/log/h2p-heal.log' && case '${D4//\'/}' in '200 application/json '*'\"auth\":\"trunk\"'*) ;; *) exit 1 ;; esac"

  # ---- R2: a removed computer joins again with `root.sh --rejoin` (claim-flow spec §12)
  homesh "cd ~ && $HREL bash root.sh --rejoin -y --dir ~/never-joined --trunk https://$A" >"$STATE/log/h4n-never.log" 2>&1 </dev/null; rc=$?
  check h4n "R2.3 --rejoin on a computer that never joined: one clear line, exit 64, nothing created" \
    bash -c "[ $rc = 64 ] && grep -q 'nothing to rejoin' '$STATE/log/h4n-never.log' && ! docker exec ot-home test -e $HH/never-joined"
  DH=$HH/.local/share/yggdrasil-root
  hsum() { homesh "sha256sum <$DH/$1 | cut -c1-64"; }
  OLD_WG=$(hsum wg.key); OLD_RK=$(hsum root.key); OLD_DTLS=$(hsum bridge-dtls.json); OLD_ROOT=$ROOT_ID
  homesh "mkdir -p $DH/data && echo kept >$DH/data/rejoin-marker"
  DATA_BEFORE=$(homesh "cd $DH/data && find . -type f | LC_ALL=C sort | sha256sum | cut -c1-64")
  MODEL_BEFORE=$(homesh "grep -E '^YGG_(UPSTREAM|MAX_TOKENS)' $DH/brain.env | LC_ALL=C sort | sha256sum | cut -c1-64")
  vps ot-vps-a "trunk-ctl roots revoke $OLD_ROOT --why e2e-remove" >"$STATE/log/h4-remove.log" 2>&1
  for _ in $(seq 30); do homesh "grep -q '\"state\": *\"revoked\"' $DH/trunk-state.json" && break; sleep 1; done
  # the owner's 12-03 evening: the installer piped from the trunk again on the removed computer. It must stop before
  # starting anything (exit 7, no success banner) and print the one line that works for a piped install.
  SUP0=$(homesh "cat $DH/run/supervise.pid 2>/dev/null")
  homesh "cd ~ && curl -fsSL https://$A/install/root.sh | $HREL bash -s -- --upstream-env ~/model.env" >"$STATE/log/h4-removed-rerun.log" 2>&1 </dev/null; rc=$?
  SUP1=$(homesh "cat $DH/run/supervise.pid 2>/dev/null")
  REJOIN_LINE="curl -fsSL https://$A/install/root.sh | bash -s -- --rejoin -y"
  echo "h4: rc $rc · supervisor $SUP0 → $SUP1" >>"$STATE/log/checks.log"
  check h4 "R2 \`curl … | bash\` on a removed computer: exit 7 before anything starts, 'this computer was removed from https://$A', the line '$REJOIN_LINE', no success banner" \
    bash -c "[ $rc = 7 ] && grep -q 'this computer was removed from https://$A' '$STATE/log/h4-removed-rerun.log' && \
      grep -qF '$REJOIN_LINE' '$STATE/log/h4-removed-rerun.log' && ! grep -q 'bash root.sh --rejoin' '$STATE/log/h4-removed-rerun.log' && \
      ! grep -q 'This computer is a root of your tree' '$STATE/log/h4-removed-rerun.log' && \
      ! grep -q -e 'supervisor started' -e 'started yggdrasil' '$STATE/log/h4-removed-rerun.log' && [ '$SUP0' = '$SUP1' ]"
  homesh "cd ~ && $HREL bash root.sh --rejoin --upstream-env ~/model.env" >"$STATE/log/h4q-noy.log" 2>&1 </dev/null; rc=$?
  homesh "cd ~ && $HREL bash root.sh --rejoin --update -y" >"$STATE/log/h4u-upd.log" 2>&1 </dev/null; rc2=$?
  check h4q "R2.6 --rejoin without -y and without a terminal: exit 64, root.key still there; --rejoin --update: exit 64" \
    bash -c "[ $rc = 64 ] && [ $rc2 = 64 ] && docker exec -u $HU ot-home test -f $DH/root.key && docker exec -u $HU ot-home test -f $DH/root.json"
  as_v110 >"$STATE/log/h5b-v110.log" 2>&1   # the owner's 12-03 morning: a v1.1.0 root, removed, comes back with --rejoin
  # exactly the line h4 printed (piped from the trunk), only this rig's release mirror + test signers in front of bash
  homesh "cd ~ && ${REJOIN_LINE/| bash/| $HREL bash}" >"$STATE/log/h5-rejoin.log" 2>&1 </dev/null &
  ROOT_PID=$!
  outside "python3 /sim/v1-agent.py approve --url https://$A --cookies /sim/cookies-a.json --name home-pc --timeout 120 --cacert /sim/trunk-a.pem" >"$STATE/log/h5-approve.log" 2>&1; appr_rc=$?
  wait "$ROOT_PID"; root_rc=$?
  for _ in $(seq 30); do homesh "grep -q '\"state\": *\"up\"' $DH/trunk-state.json 2>/dev/null" && break; sleep 1; done
  NEW_ROOT=$(homesh "sed -n 's/^ROOT_ID=//p' $DH/root.conf 2>/dev/null")
  NEW_WG=$(hsum wg.key); NEW_RK=$(hsum root.key); NEW_DTLS=$(hsum bridge-dtls.json)
  MARKER=$(homesh "cat $DH/data/rejoin-marker" 2>/dev/null || true)
  ROOTS_NOW=$(outside "python3 /sim/v1-agent.py roots --url https://$A --cookies /sim/cookies-a.json --cacert /sim/trunk-a.pem" 2>/dev/null || true)
  ROOTS_OK=$(printf '%s' "$ROOTS_NOW" | python3 -c '
import json,sys
try: r={x["id"]:x for x in json.load(sys.stdin)}
except Exception: r={}
print(1 if "'"$NEW_ROOT"'" in r and r["'"$NEW_ROOT"'"].get("online") and "'"$OLD_ROOT"'" not in r else 0)' 2>/dev/null || echo 0)
  UPNOW=$(homesh "grep -c '\"state\": *\"up\"' $DH/trunk-state.json || true" 2>/dev/null | head -1)
  NAMEOK=$(homesh "grep -cx 'YGG_ROOT_NAME=$NEW_ROOT' $DH/brain.env || true" 2>/dev/null | head -1)
  check h5 "R2.1 the printed '$REJOIN_LINE': a new enrollment approved → exit 0, NEW root id (the old stays revoked), NEW root + WireGuard keys, link up, online" \
    bash -c "[ $appr_rc = 0 ] && [ $root_rc = 0 ] && [ -n '$NEW_ROOT' ] && [ '$NEW_ROOT' != '$OLD_ROOT' ] && \
      [ -n '$NEW_WG' ] && [ '$NEW_WG' != '$OLD_WG' ] && [ -n '$NEW_RK' ] && [ '$NEW_RK' != '$OLD_RK' ] && \
      [ '$UPNOW' -ge 1 ] && [ '$NAMEOK' = 1 ] && [ '$ROOTS_OK' = 1 ]"
  RELOK=$(homesh "test -d $HH/.local/share/yggdrasil/release/$VER && echo 1 || echo 0" 2>/dev/null | head -1)
  DATA_AFTER=$(homesh "cd $DH/data && find . -type f | LC_ALL=C sort | sha256sum | cut -c1-64")
  MODEL_AFTER=$(homesh "grep -E '^YGG_(UPSTREAM|MAX_TOKENS)' $DH/brain.env | LC_ALL=C sort | sha256sum | cut -c1-64")
  echo "h5d: dtls $OLD_DTLS → $NEW_DTLS · marker '$MARKER' · data $DATA_BEFORE → $DATA_AFTER · model $MODEL_BEFORE → $MODEL_AFTER · release $RELOK" >>"$STATE/log/checks.log"
  check h5d "R2.2 after the rejoin: bridge-dtls.json byte-identical, the data folder holds the same files, the model lines of brain.env are unchanged, the unpacked release is there" \
    bash -c "[ -n '$NEW_DTLS' ] && [ '$NEW_DTLS' = '$OLD_DTLS' ] && [ '$MARKER' = kept ] && [ -n '$DATA_BEFORE' ] && [ '$DATA_BEFORE' = '$DATA_AFTER' ] && \
      [ -n '$MODEL_BEFORE' ] && [ '$MODEL_BEFORE' = '$MODEL_AFTER' ] && [ '$RELOK' = 1 ] && \
      grep -q 'asking https://$A to let this computer join' '$STATE/log/h5-rejoin.log'"
  D5=$(door_get /api/build); PA=$(ports_apart); echo "h5w: door $D5 · ports $PA" >>"$STATE/log/checks.log"
  check h5w "a v1.1.0-laid-out root after --rejoin -y: the door reaches the app (auth trunk), nine ports apart" \
    bash -c "[ -n '$PA' ] && grep -q 'ports: one per piece.*moved:.*cc-live' '$STATE/log/h5-rejoin.log' && case '${D5//\'/}' in '200 application/json '*'\"auth\":\"trunk\"'*) ;; *) exit 1 ;; esac"
  T5=$(brain_turn); echo "h5m: $T5" >>"$STATE/log/checks.log"
  check h5m "after the --rejoin (no model given), the brain still answers a typed turn: brain.env kept the key" \
    bash -c "[ '${T5//\'/}' = 'TEXT:MODEL-KEY-OK' ]"
  ROOT_ID=$NEW_ROOT   # the later checks (--update keeps the DTLS pin, --uninstall) are about the live root

  # dtls_fp: the directory pin of the really-installed root is the bridge's actual certificate
  # fingerprint (what /identity and /offer carry), and a plain --update (nothing newer) keeps it.
  BR_PORT=$(homesh 'sed -n "s/^BRIDGE_PORT=//p" ~/.local/share/yggdrasil-root/root.conf')
  bridge_fp() { homesh "curl -s http://127.0.0.1:$BR_PORT/identity" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("fingerprint",""))'; }
  dir_fp() { outside "python3 /sim/v1-agent.py roots --url https://$A --cookies /sim/cookies-a.json --cacert /sim/trunk-a.pem" | python3 -c '
import json,sys
d=json.load(sys.stdin); d=d.get("roots",d) if isinstance(d,dict) else d
print(" ".join(r.get("dtls_fp","") for r in d if r.get("id")=="'$ROOT_ID'" or r.get("root_id")=="'$ROOT_ID'"))'; }
  FP0=$(bridge_fp); homesh "cd ~ && $HREL bash root.sh --update --upstream-env ~/model.env" >"$STATE/log/h3-update.log" 2>&1 </dev/null; rc=$?
  FP1=$(bridge_fp)
  check h1d "enrolled dtls_fp is non-empty, equals the bridge's real certificate fingerprint, and --update keeps it (rc $rc)" \
    bash -c "[ $rc = 0 ] && [ -n '$FP0' ] && [ '$FP0' = '$FP1' ] && [ \"\$(echo $(dir_fp))\" = '$FP0' ]"

  if [ -n "$KEY" ]; then
    latest 2.0.0-test
    homesh "cd ~ && $HREL bash root.sh --update --upstream-env ~/model.env" >"$STATE/log/h3-major.log" 2>&1 </dev/null; rc=$?
    check h3 "root.sh --update refuses a major bump (1.x → 2.0.0-test) without --major (exit 64)" \
      bash -c "[ $rc = 64 ] && grep -q 'crosses a MAJOR version' '$STATE/log/h3-major.log'"
    latest "$VER"
  else
    skip h3 "root.sh --update --major gate" "needs OT_DIST_KEY"
  fi

  # ---- break #10b: a v1.1.1 root (Z AI, keyless because of #10) runs v1.1.1's `root.sh --update` to $VER
  # under a pty, enters its key, and the brain answers a typed turn against https://api.z.ai/api/anthropic.
  if git -C "$ROOT" cat-file -e v1.1.1:root/install/root.sh 2>/dev/null; then
    V_OLD=1.1.1
    [ "$(printf '%s\n%s\n' "1.1.1" "${VER%%-*}" | sort -V | tail -1)" = "${VER%%-*}" ] && [ "${VER%%-*}" != "1.1.1" ] || V_OLD=1.0.0-alpha.0
    openssl req -x509 -newkey rsa:2048 -nodes -keyout "$STATE/sim/zai-ca.key" -out "$STATE/sim/zai-ca.crt" \
      -days 1 -subj "/CN=Own-Trunk Mock CA" \
      -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign" >/dev/null 2>&1
    openssl req -newkey rsa:2048 -nodes -keyout "$STATE/sim/zai.key" -out "$STATE/sim/zai.csr" \
      -subj "/CN=api.z.ai" >/dev/null 2>&1
    printf 'basicConstraints=CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:api.z.ai\n' >"$STATE/sim/zai.ext"
    openssl x509 -req -in "$STATE/sim/zai.csr" -CA "$STATE/sim/zai-ca.crt" -CAkey "$STATE/sim/zai-ca.key" -CAcreateserial \
      -out "$STATE/sim/zai.crt" -days 1 -extfile "$STATE/sim/zai.ext" >/dev/null 2>&1
    docker cp "$STATE/sim/zai-ca.crt" ot-home:/usr/local/share/ca-certificates/zai-mock-ca.crt >/dev/null
    dx ot-home bash -c 'update-ca-certificates >/dev/null 2>&1 && (grep -q "api.z.ai" /etc/hosts || echo "127.0.0.1 api.z.ai" >>/etc/hosts)'
    dx ot-home bash -c 'cat >/tmp/zai-tls.py <<"PY"
import socket, ssl, threading
ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
ctx.load_cert_chain("/sim/zai.crt", "/sim/zai.key")
srv = socket.create_server(("127.0.0.1", 443))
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
setsid nohup python3 /tmp/zai-tls.py >/tmp/zai-tls.log 2>&1 </dev/null &
for _ in $(seq 30); do python3 -c "import socket; s=socket.create_connection((\"127.0.0.1\",443),1); s.close()" 2>/dev/null && break; sleep 0.1; done'
    git -C "$ROOT" show v1.1.1:root/install/root.sh >"$STATE/sim/root-v111.sh"
    sed -i "s/^YGG_RELEASE=''/YGG_RELEASE='$V_OLD'/; s/^YGG_RELEASE_TEST=''/YGG_RELEASE_TEST='1'/" "$STATE/sim/root-v111.sh"
    homesh "rm -rf ~/.local/share/yggdrasil/release/$V_OLD && cp -a ~/.local/share/yggdrasil/release/$VER ~/.local/share/yggdrasil/release/$V_OLD && \
      rm -rf ~/.local/share/yggdrasil/release/$VER && \
      echo 'yggdrasil $V_OLD' >~/.local/share/yggdrasil/release/$V_OLD/RELEASE && \
      cp /sim/root-v111.sh ~/.local/share/yggdrasil/release/$V_OLD/root/install/root.sh && \
      rm -f $DH/brain.env && \
      cd ~ && $HREL YGG_UPSTREAM_API_KEY=mock-dropped-111 bash ~/.local/share/yggdrasil/release/$V_OLD/root/install/root.sh --model-provider zai -y" \
      >"$STATE/log/h3k-v111.log" 2>&1 </dev/null
    T_BEFORE=$(brain_turn); echo "h3b: before --update: $T_BEFORE" >>"$STATE/log/checks.log"
    check h3b "precondition: v1.1.1 root.sh installed Z AI without its key (VERSION=$V_OLD, 0 key lines), so a turn gets upstream 400 (x-api-key missing)" \
      bash -c "docker exec -u $HU ot-home grep -qx 'YGG_UPSTREAM_BASE_URL=https://api.z.ai/api/anthropic' $DH/brain.env && \
        ! docker exec -u $HU ot-home grep -q '^YGG_UPSTREAM_API_KEY=' $DH/brain.env && \
        [ \"\$(docker exec -u $HU ot-home sed -n 's/^VERSION=//p' $DH/root.conf | tail -1)\" = '$V_OLD' ] && \
        printf '%s' '${T_BEFORE//\'/}' | grep -qi 'x-api-key\|400'"
    cat >"$STATE/sim/pty-update.py" <<'PY'
import os, pty, re, select, sys, time
v_old, rels, ts, realstamp = sys.argv[1:5]
old_sh = os.path.expanduser(f"~/.local/share/yggdrasil/release/{v_old}/root/install/root.sh")
env = {k: v for k, v in os.environ.items() if not k.startswith("YGG_")}
env["YGG_RELEASES"] = rels
if realstamp != "1": env["YGG_RELEASE_TEST_SIGNERS"] = ts
pid, fd = pty.fork()
if pid == 0:
    os.execvpe("bash", ["bash", "-c", 'printf "" | exec bash "$1" --update -y', "x", old_sh], env)
buf, sent, t0 = b"", False, time.time()
while time.time() - t0 < 180:
    r, _, _ = select.select([fd], [], [], 0.5)
    if r:
        try: d = os.read(fd, 4096)
        except OSError: break
        if not d: break
        buf += d
        txt = re.sub(r"\x1b\[[0-9;]*[A-Za-z]", "", buf.decode(errors="replace")).replace("\r", "")
        if not sent and re.search(r"Z AI API key \(not shown\): $", txt[-300:]):
            time.sleep(0.15); os.write(fd, b"mock-10b-key\n"); sent = True
_, st = os.waitpid(pid, 0)
sys.stdout.buffer.write(buf)
sys.exit(os.waitstatus_to_exitcode(st) if sent else 99)
PY
    homesh "python3 /sim/pty-update.py '$V_OLD' '$FILES_URL/releases' '$TS' '$REALSTAMP'" >"$STATE/log/h3k-update.log" 2>&1; rc=$?
    T_AFTER=$(brain_turn); echo "h3k: rc=$rc after --update: $T_AFTER" >>"$STATE/log/checks.log"
    { echo "h3k: brain.env key line: $(docker exec -u $HU ot-home grep -c '^YGG_UPSTREAM_API_KEY=' $DH/brain.env 2>&1)"   # a count, never the key
      echo "h3k: processes after --update:"; docker exec ot-home ps -eo pid,ppid,stat,lstart,args | grep -E 'yggdrasil|bifrost-net|supervise' | grep -v grep; } >>"$STATE/log/checks.log" 2>&1
    check h3k "v1.1.1 keyless root --update to $VER (pty): asks only for Z AI key, writes brain.env (600, never printed), brain answers a turn" \
      bash -c "[ $rc = 0 ] && grep -qa 'Z AI API key (not shown):' '$STATE/log/h3k-update.log' && \
        ! grep -qa 'Model provider' '$STATE/log/h3k-update.log' && \
        ! grep -qa 'mock-10b-key' '$STATE/log/h3k-update.log' && \
        docker exec -u $HU ot-home grep -qx 'YGG_UPSTREAM_API_KEY=mock-10b-key' $DH/brain.env && \
        docker exec -u $HU ot-home grep -qx 'YGG_UPSTREAM_BASE_URL=https://api.z.ai/api/anthropic' $DH/brain.env && \
        [ \"\$(docker exec -u $HU ot-home stat -c %a $DH/brain.env)\" = 600 ] && \
        [ \"\$(docker exec -u $HU ot-home sed -n 's/^VERSION=//p' $DH/root.conf | tail -1)\" = '$VER' ] && \
        [ '${T_AFTER//\'/}' = 'TEXT:MODEL-KEY-OK' ]"
  else
    skip h3k "v1.1.1 keyless --update via pty" "no v1.1.1 tag in git"
  fi

  # ---------------------------------------------------------------------- weekly update + --major gate
  say "stage a: weekly update — nothing newer; newer 1.0.1-test; forged; broken rollback; 2.0.0 --major gate"
  vps ot-vps-a 'systemctl start yggdrasil-trunk-update.service; journalctl -u yggdrasil-trunk-update -o cat --no-pager' >"$STATE/log/a7-update-none.log" 2>&1
  check a7 "update timer with nothing newer: 'is the newest release — nothing to do'" \
    bash -c "grep -q 'signature OK' '$STATE/log/a7-update-none.log' && grep -q '$VER is the newest release' '$STATE/log/a7-update-none.log'"

  if [ -n "$KEY" ]; then
    latest 1.0.1-test
    vps ot-vps-a 'systemctl start yggdrasil-trunk-update.service; journalctl -u yggdrasil-trunk-update -o cat --no-pager' >"$STATE/log/a8-update.log" 2>&1
    sleep 2
    check a8 "newer signed 1.0.1-test: updated by itself, same pin, trunk still claimed & answering" \
      bash -c "grep -q 'update: $VER → 1.0.1-test' '$STATE/log/a8-update.log' && \
        docker exec ot-vps-a grep -qx 'BINARY=bifrost-net-1.0.1-test-linux-x86_64' /etc/yggdrasil-trunk/trunk.conf && \
        docker exec ot-vps-a systemctl is-active -q yggdrasil-trunk && \
        outside \"curl -s --cacert /sim/trunk-a.pem https://$A/t/state\" | grep -q '\"claimed\":true'"

    latest 1.0.2-test
    vps ot-vps-a 'systemctl start yggdrasil-trunk-update.service; journalctl -u yggdrasil-trunk-update -o cat --no-pager -n 30' >"$STATE/log/a9-update-forged.log" 2>&1
    check a9 "forged newer release (1.0.2-test): refused, 1.0.1-test stays" \
      bash -c "grep -q 'NOT signed by the yggdrasil release key' '$STATE/log/a9-update-forged.log' && \
        docker exec ot-vps-a grep -qx 'BINARY=bifrost-net-1.0.1-test-linux-x86_64' /etc/yggdrasil-trunk/trunk.conf"

    GOODBIN=$(vps ot-vps-a 'sha256sum </usr/local/lib/yggdrasil-trunk/bifrost-net')
    latest 1.0.3-test
    vps ot-vps-a 'systemctl start yggdrasil-trunk-update.service; journalctl -u yggdrasil-trunk-update -o cat --no-pager -n 60' >"$STATE/log/a10-update-broken.log" 2>&1
    sleep 3
    check a10 "signed but broken 1.0.3-test: rolled back automatically to 1.0.1-test, answering again" \
      bash -c "grep -q 'update: 1.0.1-test → 1.0.3-test' '$STATE/log/a10-update-broken.log' && \
        grep -q 'the previous trunk is back and answering' '$STATE/log/a10-update-broken.log' && \
        [ \"\$(docker exec ot-vps-a bash -c 'sha256sum </usr/local/lib/yggdrasil-trunk/bifrost-net')\" = '$GOODBIN' ] && \
        docker exec ot-vps-a grep -qx 'BINARY=bifrost-net-1.0.1-test-linux-x86_64' /etc/yggdrasil-trunk/trunk.conf && \
        outside \"curl -s --cacert /sim/trunk-a.pem https://$A/t/state\" | grep -q '\"claimed\":true'"

    latest 2.0.0-test
    vps ot-vps-a "$TSENV /usr/local/sbin/yggdrasil-trunk --update" >"$STATE/log/a11-major-refused.log" 2>&1; rc1=$?
    vps ot-vps-a "$TSENV /usr/local/sbin/yggdrasil-trunk --update --major" >"$STATE/log/a11-major-ok.log" 2>&1; rc2=$?
    check a11 "--update refuses 2.0.0-test without --major (exit 64); --update --major crosses cleanly" \
      bash -c "[ $rc1 = 64 ] && grep -q 'crosses a MAJOR version' '$STATE/log/a11-major-refused.log' && \
        [ $rc2 = 0 ] && docker exec ot-vps-a grep -qx 'BINARY=bifrost-net-2.0.0-test-linux-x86_64' /etc/yggdrasil-trunk/trunk.conf && \
        outside \"curl -s --cacert /sim/trunk-a.pem https://$A/t/state\" | grep -q '\"claimed\":true'"
    latest "$VER"
  else
    skip a8 "newer signed update" "needs OT_DIST_KEY"
    skip a9 "forged update refused" "needs OT_DIST_KEY"
    skip a10 "broken update rollback" "needs OT_DIST_KEY"
    skip a11 "--update --major gate" "needs OT_DIST_KEY"
  fi
fi

# =========================================================================================== stage b
if stage b; then
  say "stage b: Pebble ACME standalone on :80, --renew --force (same SPKI pin), claim"
  new_vps ot-vps-b "$IP_B" "$B"
  vps ot-vps-b 'DEBIAN_FRONTEND=noninteractive apt-get update -qq && apt-get install -y -qq ufw >/dev/null && ufw allow 22/tcp >/dev/null && ufw --force enable >/dev/null' >"$STATE/log/b-ufw.log" 2>&1
  docker cp "$DIST/trunk.sh" ot-vps-b:/root/trunk.sh >/dev/null
  docker cp "$STATE/bin/bifrost-net" ot-vps-b:/root/bifrost-net >/dev/null
  docker cp "$STATE/sim/pebble-acme-ca.pem" ot-vps-b:/root/pebble-acme-ca.pem >/dev/null
  PEB="REQUESTS_CA_BUNDLE=/root/pebble-acme-ca.pem"
  vps ot-vps-b "cd /root && $PEB bash trunk.sh --name $B --acme-server https://pebble:14000/dir --binary /root/bifrost-net -y" >"$STATE/log/b1-trunk.log" 2>&1; rc=$?
  PIN_B=$(pin_of "$STATE/log/b1-trunk.log")
  check b1 "trunk.sh --acme-server <Pebble>: exit 0, Pebble cert, ufw 80 + 443 open, cert timer enabled" \
    bash -c "[ $rc = 0 ] && [ -n '$PIN_B' ] && docker exec ot-vps-b openssl x509 -in /etc/yggdrasil-trunk/cert.pem -noout -issuer | grep -qi pebble && \
      docker exec ot-vps-b ufw status | grep -q '^80/tcp.*ALLOW' && docker exec ot-vps-b ufw status | grep -q '^443/tcp.*ALLOW' && \
      docker exec ot-vps-b systemctl is-enabled -q yggdrasil-trunk-cert.timer"
  check b2 "outsider verifies full chain against Pebble root (no -k): https://$B/t/state → 200 unclaimed" \
    bash -c "outside \"curl -s --cacert /sim/pebble-root.pem https://$B/t/state\" | grep -q '\"claimed\":false'"
  SERIAL=$(vps ot-vps-b 'openssl x509 -in /etc/yggdrasil-trunk/cert.pem -noout -serial')
  vps ot-vps-b "/usr/local/sbin/yggdrasil-trunk --renew --force" >"$STATE/log/b3-renew.log" 2>&1; rc=$?
  check b3 "renewal (--renew --force): new cert serial, SAME SPKI pin, still answers 200" \
    bash -c "[ $rc = 0 ] && [ \"\$(docker exec ot-vps-b openssl x509 -in /etc/yggdrasil-trunk/cert.pem -noout -serial)\" != '$SERIAL' ] && \
      [ \"\$(docker exec ot-vps-b /usr/local/lib/yggdrasil-trunk/bifrost-net ap-pin /etc/yggdrasil-trunk/cert.pem)\" = 'pin = \"sha-256 $PIN_B\"' ] && \
      outside \"curl -s --cacert /sim/pebble-root.pem https://$B/t/state\" | grep -q '\"claimed\":false'"
  vps ot-vps-b 'systemctl start yggdrasil-trunk-cert.service' >"$STATE/log/b4-timer.log" 2>&1; rc=$?
  check b4 "cert timer unit runs clean: not due yet, nothing to do" \
    bash -c "[ $rc = 0 ] && docker exec ot-vps-b journalctl -u yggdrasil-trunk-cert -o cat --no-pager | grep -q 'nothing to do'"
  CLAIM_B=$(vps ot-vps-b 'trunk-ctl claim-code --json' | python3 -c 'import json,sys; print(json.load(sys.stdin)["code"])' 2>/dev/null || true)
  outside "python3 /sim/v1-agent.py claim --url https://$B --code '$CLAIM_B' --cookies /sim/cookies-b.json --cacert /sim/pebble-root.pem" >"$STATE/log/b5-claim.log" 2>&1; rc=$?
  check b5 "claim on Pebble trunk: /t/state claimed: true" \
    bash -c "[ $rc = 0 ] && outside \"curl -s --cacert /sim/pebble-root.pem https://$B/t/state\" | grep -q '\"claimed\":true'"
fi

# =========================================================================================== stage c
if stage c; then
  say "stage c: VPS with nginx website on :80/:443 — trunk.sh --behind-proxy --acme --webroot"
  new_vps ot-vps-c "$IP_C" "$C" "$WWW"
  # shellcheck disable=SC2016
  vps ot-vps-c 'DEBIAN_FRONTEND=noninteractive apt-get update -qq && apt-get install -y -qq nginx openssl curl >/dev/null &&
    openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -keyout /etc/nginx/www.key -out /etc/nginx/www.crt -days 30 \
      -subj /CN=www.tree.test -addext subjectAltName=DNS:www.tree.test 2>/dev/null &&
    cat >/etc/nginx/sites-enabled/default <<NGX
server { listen 80 default_server; server_name www.tree.test; location / { return 200 "WEBSITE OK (http)\n"; } }
server { listen 443 ssl default_server; server_name www.tree.test; ssl_certificate /etc/nginx/www.crt; ssl_certificate_key /etc/nginx/www.key;
         location / { return 200 "WEBSITE OK \$remote_addr\n"; } }
NGX
    nginx -t 2>/dev/null && systemctl restart nginx' >"$STATE/log/c-website.log" 2>&1
  docker cp ot-vps-c:/etc/nginx/www.crt "$STATE/sim/www.crt" >/dev/null; chmod 644 "$STATE/sim/www.crt"
  check c0 "website answers on :443 and :80 before anything" \
    outside "curl -s -m 5 --cacert /sim/www.crt https://$WWW/ | grep -q '^WEBSITE OK' && curl -s -m 5 http://$WWW/ | grep -q '^WEBSITE OK (http)'"

  docker cp "$DIST/trunk.sh" ot-vps-c:/root/trunk.sh >/dev/null
  docker cp "$STATE/bin/bifrost-net" ot-vps-c:/root/bifrost-net >/dev/null
  docker cp "$STATE/sim/pebble-acme-ca.pem" ot-vps-c:/root/pebble-acme-ca.pem >/dev/null
  ENVC="REQUESTS_CA_BUNDLE=/root/pebble-acme-ca.pem"

  vps ot-vps-c "cd /root && $ENVC bash trunk.sh --name $C --acme-server https://pebble:14000/dir --binary /root/bifrost-net -y" >"$STATE/log/c1-busy.log" 2>&1; rc=$?
  check c1 "without --behind-proxy: refused (443 taken by nginx), nothing installed, website up" \
    bash -c "[ $rc != 0 ] && grep -q 'taken by .nginx' '$STATE/log/c1-busy.log' && grep -q -- '--behind-proxy' '$STATE/log/c1-busy.log' && \
      ! docker exec ot-vps-c test -e /etc/systemd/system/yggdrasil-trunk.service && \
      [ \"\$(outside \"curl -s -m 5 --cacert /sim/www.crt https://$WWW/ | cut -c1-10\")\" = 'WEBSITE OK' ]"

  vps ot-vps-c "cd /root && $ENVC bash trunk.sh --name $C --behind-proxy --acme-server https://pebble:14000/dir --binary /root/bifrost-net -y" >"$STATE/log/c2-behind.log" 2>&1; rc=$?
  PIN_C=$(pin_of "$STATE/log/c2-behind.log")
  check c2 "--behind-proxy: plain http on 127.0.0.1:8080, trusted_proxies set, CERTIFICATE PENDING + nginx snippet, ufw 22/80/443" \
    bash -c "[ $rc = 0 ] && [ -n '$PIN_C' ] && grep -q 'CERTIFICATE PENDING' '$STATE/log/c2-behind.log' && grep -q 'nginx holds port 80' '$STATE/log/c2-behind.log' && \
      docker exec ot-vps-c grep -qx 'listen_http *= \"127.0.0.1:8080\"' /etc/yggdrasil-trunk/trunk.toml && \
      docker exec ot-vps-c grep -q 'trusted_proxies *= \[\"127.0.0.1/32\"' /etc/yggdrasil-trunk/trunk.toml && \
      docker exec ot-vps-c ufw status | grep -q '^Status: active' && \
      [ \"\$(outside \"curl -s -m 5 http://$WWW/ | cut -c1-10\")\" = 'WEBSITE OK' ]"

  # 12-03 break #4: behind a proxy the trunk takes phones' ICE over TCP from the router on :443 (listen_ice) and
  # answers its ask (/t/ice/owner, ice_owner_from); a website proxy cannot pass ICE, so trunk.sh says what can
  ICEOWN_C=$(vps ot-vps-c "curl -s -o /dev/null -w '%{http_code}' 'http://127.0.0.1:8080/t/ice/owner?u=nobody99'" 2>/dev/null)
  echo "c2i: /t/ice/owner from loopback → $ICEOWN_C" >>"$STATE/log/checks.log"
  check c2i "--behind-proxy: listen_ice 127.0.0.1:4479 (open), ice_owner_from = the trusted proxies (the router's ask → 404, not 403), a PHONES block: a website proxy cannot pass ICE, the sni-443 lines" \
    bash -c "docker exec ot-vps-c grep -q '^listen_ice *= \"127.0.0.1:4479\"' /etc/yggdrasil-trunk/trunk.toml && \
      docker exec ot-vps-c grep -q '^ice_owner_from *= \[\"127.0.0.1/32\", \"::1/128\"' /etc/yggdrasil-trunk/trunk.toml && \
      [ '$ICEOWN_C' = 404 ] && docker exec ot-vps-c timeout 3 bash -c 'exec 3<>/dev/tcp/127.0.0.1/4479' && \
      grep -q 'PHONES' '$STATE/log/c2-behind.log' && grep -q 'cannot pass it on' '$STATE/log/c2-behind.log' && \
      grep -q 'ice_owner http://127.0.0.1:8080/t/ice/owner 127.0.0.1:4479 200ms' '$STATE/log/c2-behind.log' && \
      grep -q \"phones' direct channel: your :443 must also pass ICE over TCP to 127.0.0.1:4479\" '$STATE/log/c2-behind.log'"
  # the ljoolq case: an install from before trunk.sh kept ICE (no ICE_PORT in trunk.conf), listen_ice + ice_owner_from
  # set by hand in trunk.toml — the next run (c3 below) must keep both, never reset them
  vps ot-vps-c "sed -i '/^ICE_PORT=/d' /etc/yggdrasil-trunk/trunk.conf &&
    sed -i 's|^listen_ice *=.*|listen_ice     = \"127.0.0.1:4490\"|; s|^ice_owner_from *=.*|ice_owner_from = [\"10.99.0.1/32\"]|' /etc/yggdrasil-trunk/trunk.toml &&
    systemctl restart yggdrasil-trunk" >"$STATE/log/c2h-handset.log" 2>&1
  awk '/nginx holds port 80/{f=1} f&&/^ *server \{/{p=1} p{print} p&&/^ *\}$/{exit}' "$STATE/log/c2-behind.log" | sed 's/^ *//' >"$STATE/sim/acme-snippet.conf"
  docker cp "$STATE/sim/acme-snippet.conf" ot-vps-c:/etc/nginx/conf.d/yggdrasil-trunk-acme.conf >/dev/null
  WR=$(sed -n 's/.*sudo bash trunk\.sh --webroot \([^ ]*\).*/\1/p' "$STATE/log/c2-behind.log" | head -1)
  vps ot-vps-c "nginx -t && systemctl reload nginx && cd /root && $ENVC bash trunk.sh --webroot $WR -y" >"$STATE/log/c3-webroot.log" 2>&1; rc=$?
  check c3i "a re-run on a trunk whose ICE was set by hand (ljoolq): listen_ice 127.0.0.1:4490 and ice_owner_from 10.99.0.1/32 kept (+ loopback), the trunk listens there" \
    bash -c "docker exec ot-vps-c grep -q '^listen_ice *= \"127.0.0.1:4490\"' /etc/yggdrasil-trunk/trunk.toml && \
      docker exec ot-vps-c grep -q '^ice_owner_from *= \[.*\"10.99.0.1/32\"' /etc/yggdrasil-trunk/trunk.toml && \
      docker exec ot-vps-c grep -qx 'ICE_PORT=4490' /etc/yggdrasil-trunk/trunk.conf && \
      docker exec ot-vps-c timeout 3 bash -c 'exec 3<>/dev/tcp/127.0.0.1/4490'"
  check c3 "printed nginx snippet + trunk.sh --webroot: Pebble cert through nginx :80, same SPKI pin, website up" \
    bash -c "[ $rc = 0 ] && ! grep -q 'CERTIFICATE PENDING' '$STATE/log/c3-webroot.log' && \
      docker exec ot-vps-c openssl x509 -in /etc/yggdrasil-trunk/cert.pem -noout -issuer | grep -qi pebble && \
      grep -q 'pin: *sha-256 $PIN_C' '$STATE/log/c3-webroot.log' && \
      [ \"\$(outside \"curl -s -m 5 http://$WWW/ | cut -c1-10\")\" = 'WEBSITE OK' ]"

  # nginx HTTPS reverse proxy for $C -> http://127.0.0.1:8080 with X-Forwarded-For
  # shellcheck disable=SC2016
  vps ot-vps-c 'cat >/etc/nginx/conf.d/yggdrasil-trunk-https.conf <<'"'NGX'"'
server {
    listen 443 ssl;
    server_name '"$C"';
    ssl_certificate /etc/yggdrasil-trunk/cert.pem;
    ssl_certificate_key /etc/yggdrasil-trunk/key.pem;
    location / { proxy_pass http://127.0.0.1:8080; proxy_set_header Host $host; proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for; }
}
NGX
    nginx -t && systemctl reload nginx' >"$STATE/log/c4-proxy.log" 2>&1; rc=$?
  sleep 1
  outside "curl -sv --cacert /sim/pebble-root.pem https://$C/t/state" >"$STATE/log/c4-curl.log" 2>&1 || true
  check c4 "nginx HTTPS reverse proxy -> 127.0.0.1:8080: outsider reaches https://$C/t/state (Pebble cert), website still up" \
    bash -c "[ $rc = 0 ] && grep -q '\"claimed\":false' '$STATE/log/c4-curl.log' && \
      [ \"\$(outside \"curl -s -m 5 --cacert /sim/www.crt https://$WWW/ | cut -c1-10\")\" = 'WEBSITE OK' ]"
fi

# =========================================================================================== stage s
# The owner's layout (ljoolq, 12-03 break #4): the sni-443 router on :443 — the trunk/deploy/vps-443 kit's unit, v2
# with the ice_owner line — then the site's TLS (nginx here, Caddy on ljoolq), then the trunk, installed by trunk.sh
# --behind-proxy and nothing else (no hand edit). A phone's direct channel must open after the install, after a
# trunk.sh re-run and after an update (v1.1.2: trunk.sh wrote listen_ice "" + ice_owner_from [] — the router's ask
# got 403 and ICE went to the wrong place: "your computer did not answer").
if stage s; then
  say "stage s: the owner's layout — sni-443 v2 (ice_owner) on :443 → nginx TLS → trunk.sh --behind-proxy; a root; the phone's ICE"
  new_vps ot-vps-s "$IP_S" "$S"; to_box ot-vps-s
  vps ot-vps-s 'apt-get update -qq && apt-get install -y -qq --no-install-recommends nginx python3 curl >/dev/null &&
    rm -f /etc/nginx/sites-enabled/default && systemctl restart nginx' >"$STATE/log/s0-apt.log" 2>&1
  docker cp "$DIST/trunk.sh" ot-vps-s:/root/trunk.sh >/dev/null
  vps ot-vps-s "cd /root && $REL bash trunk.sh --name $S --behind-proxy --self-signed -y" >"$STATE/log/s1-trunk.log" 2>&1; rc=$?
  PIN_S=$(pin_of "$STATE/log/s1-trunk.log")
  docker cp ot-vps-s:/etc/yggdrasil-trunk/cert.pem "$STATE/sim/trunk-s.pem" >/dev/null && chmod 644 "$STATE/sim/trunk-s.pem"
  # the site's TLS for $S (websockets: the roots' link rides it), on loopback behind the router
  vps ot-vps-s "cat >/etc/nginx/conf.d/trunk-s.conf <<'NGX'
server {
    listen 127.0.0.1:8443 ssl;
    server_name $S;
    ssl_certificate /etc/yggdrasil-trunk/cert.pem;
    ssl_certificate_key /etc/yggdrasil-trunk/key.pem;
    location / {
        proxy_pass http://127.0.0.1:8080; proxy_http_version 1.1; proxy_buffering off; proxy_read_timeout 3600s;
        proxy_set_header Upgrade \$http_upgrade; proxy_set_header Connection upgrade;
        proxy_set_header Host \$host; proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
    }
}
NGX
nginx -t && systemctl reload nginx" >"$STATE/log/s1-nginx.log" 2>&1
  # the router: the kit's unit and sni-443.py from the release; `ice` = the other trunk's ICE (none here: 4499)
  docker cp "$DIST/sni-443.py" ot-vps-s:/root/sni-443.py >/dev/null
  docker cp "$ROOT/trunk/deploy/vps-443/yggdrasil-sni-443.service" ot-vps-s:/etc/systemd/system/yggdrasil-sni-443.service >/dev/null
  vps ot-vps-s "install -d /usr/local/lib/yggdrasil-trunk /etc/trunk-ap && install -m 644 /root/sni-443.py /usr/local/lib/yggdrasil-trunk/sni-443.py &&
    printf 'listen  0.0.0.0:443\ndefault 127.0.0.1:8443\nice     127.0.0.1:4499\nice_owner http://127.0.0.1:8080/t/ice/owner 127.0.0.1:4479 200ms\n' >/etc/trunk-ap/sni-443.conf &&
    python3 /usr/local/lib/yggdrasil-trunk/sni-443.py -c /etc/trunk-ap/sni-443.conf --check && systemctl daemon-reload && systemctl enable --now yggdrasil-sni-443" >"$STATE/log/s1-router.log" 2>&1
  for _ in $(seq 20); do outside "curl -s -m 3 --cacert /sim/trunk-s.pem https://$S/t/state" 2>/dev/null | grep -q claimed && break; sleep 0.5; done
  check s1 "the owner's layout: trunk.sh --behind-proxy exit 0, https://$S/t/state through sni-443 + nginx → unclaimed, listen_ice 127.0.0.1:4479" \
    bash -c "[ $rc = 0 ] && [ -n '$PIN_S' ] && outside \"curl -s --cacert /sim/trunk-s.pem https://$S/t/state\" | grep -q '\"claimed\":false' && \
      docker exec ot-vps-s grep -q '^listen_ice *= \"127.0.0.1:4479\"' /etc/yggdrasil-trunk/trunk.toml"
  CLAIM_S=$(vps ot-vps-s 'trunk-ctl claim-code --json' | python3 -c 'import json,sys; print(json.load(sys.stdin)["code"])' 2>/dev/null || true)
  outside "python3 /sim/v1-agent.py claim --url https://$S --code '$CLAIM_S' --cookies /sim/cookies-s.json --cacert /sim/trunk-s.pem" >"$STATE/log/s2-claim.log" 2>&1; rc=$?
  # a root of it: a plain Debian 12 computer, the line the trunk's empty page shows
  docker run -d --name ot-home-s --hostname home-s --network "$NET" --ip "$IP_HOME_S" \
    -v "$ROOT/root/mock:/mock:ro" -v "$STATE/sim:/sim" debian:12 sleep infinity >/dev/null
  dx ot-home-s bash -c 'apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
      curl ca-certificates openssh-client libopus0 python3 iproute2 procps >/dev/null && useradd -m -s /bin/bash '"$HU" >"$STATE/log/home-s-apt.log" 2>&1
  docker cp "$STATE/sim/trunk-s.pem" ot-home-s:/usr/local/share/ca-certificates/trunk-s.crt >/dev/null
  dx ot-home-s update-ca-certificates >/dev/null 2>&1
  to_box ot-home-s
  dx ot-home-s su - "$HU" -c 'mkdir -p ~/mock && cd ~/mock && (setsid nohup python3 /mock/mock_upstream.py 18397 >mock.log 2>&1 &) &&
    printf "YGG_UPSTREAM_BASE_URL=http://127.0.0.1:18397\nYGG_UPSTREAM_STYLE=anthropic\nYGG_UPSTREAM_API_KEY=mock\nYGG_UPSTREAM_MODEL=mock\n" >~/model.env'
  docker exec -u "$HU" ot-home-s bash -c "cd ~ && curl -fsSL https://$S/install/root.sh | $HREL YGG_TRUNK_PIN='sha-256 $PIN_S' bash -s -- --upstream-env ~/model.env" >"$STATE/log/s3-root.log" 2>&1 </dev/null &
  ROOT_PID=$!
  outside "python3 /sim/v1-agent.py approve --url https://$S --cookies /sim/cookies-s.json --name home-s --timeout 120 --cacert /sim/trunk-s.pem" >"$STATE/log/s3-approve.log" 2>&1; appr_rc=$?
  wait "$ROOT_PID"; root_rc=$?
  check s2 "claimed through :443; a root joined with \`curl https://$S/install/root.sh | bash\` (approved; exit 0 = its link is up)" \
    bash -c "[ $rc = 0 ] && [ $appr_rc = 0 ] && [ $root_rc = 0 ] && grep -q 'trunk   link up to https://$S' '$STATE/log/s3-root.log'"
  ice_s() { outside "python3 /sim/v1-agent.py ice --url https://$S --cookies /sim/cookies-s.json --cacert /sim/trunk-s.pem --tries ${1:-5}" 2>&1; }
  ice_ok() { case $1 in *'"ok": true'*"\"$IP_S:443\""*) return 0 ;; esac; return 1; }
  link_up_s() { for _ in $(seq 40); do docker exec -u "$HU" ot-home-s grep -q '"state": *"up"' /home/$HU/.local/share/yggdrasil-root/trunk-state.json 2>/dev/null && break; sleep 0.5; done; }
  I1=$(ice_s); echo "s3: $I1" >>"$STATE/log/checks.log"
  check s3 "the phone's direct channel in the owner's layout: /offer through https://$S, ICE over TCP to $IP_S:443 → sni-443 asks the trunk (ice_owner) → listen_ice → the ROOT answers Binding Success" ice_ok "$I1"
  vps ot-vps-s "cd /root && $REL bash trunk.sh -y" >"$STATE/log/s4-rerun.log" 2>&1; rc=$?
  link_up_s; I2=$(ice_s 10); echo "s4: rc $rc · $I2" >>"$STATE/log/checks.log"
  check s4 "trunk.sh re-run (nothing given): exit 0, listen_ice kept, the phone's direct channel still opens" \
    bash -c "[ $rc = 0 ] && docker exec ot-vps-s grep -q '^listen_ice *= \"127.0.0.1:4479\"' /etc/yggdrasil-trunk/trunk.toml && [ $(ice_ok "$I2" && echo 1 || echo 0) = 1 ]"
  if [ -n "$KEY" ]; then
    latest 1.0.1-test
    vps ot-vps-s "$TSENV /usr/local/sbin/yggdrasil-trunk --update" >"$STATE/log/s5-update.log" 2>&1; rc=$?
    link_up_s; I3=$(ice_s 10); echo "s5: rc $rc · $I3" >>"$STATE/log/checks.log"
    check s5 "trunk update to a newer signed release (1.0.1-test): exit 0, listen_ice kept, the phone's direct channel still opens" \
      bash -c "[ $rc = 0 ] && docker exec ot-vps-s grep -qx 'BINARY=bifrost-net-1.0.1-test-linux-x86_64' /etc/yggdrasil-trunk/trunk.conf && \
        docker exec ot-vps-s grep -q '^listen_ice *= \"127.0.0.1:4479\"' /etc/yggdrasil-trunk/trunk.toml && [ $(ice_ok "$I3" && echo 1 || echo 0) = 1 ]"
    latest "$VER"
  else
    skip s5 "trunk update keeps the phone's channel" "needs OT_DIST_KEY"
  fi
fi

# =========================================================================================== stage m
# The switchover's root half (spec §11 step 7, 12-14): a root joined the v0.9 way to a hub whose address becomes a
# v1 trunk. trunk-ctl import-v0 brings it in with its id, WireGuard key + address and old secret's hash; on the
# root, root.sh --major rebinds (the new root key signs the old secret) — no enrollment, no approval — and
# retires the v0.9 dialer + token refill. Nothing runs an approver in this stage.
if stage m; then
  say "stage m: a v0.9-joined root moves to the v1 trunk by rebind (import-v0 + root.sh --major), no approval"
  new_vps ot-vps-m "$IP_M" "$M"; to_box ot-vps-m
  docker cp "$DIST/trunk.sh" ot-vps-m:/root/trunk.sh >/dev/null
  vps ot-vps-m "cd /root && $REL bash trunk.sh --name $M --rp-id ${M#*.} --self-signed -y" >"$STATE/log/m-trunk.log" 2>&1; rc=$?
  PIN_M=$(pin_of "$STATE/log/m-trunk.log")
  docker cp ot-vps-m:/etc/yggdrasil-trunk/cert.pem "$STATE/sim/trunk-m.pem" >/dev/null && chmod 644 "$STATE/sim/trunk-m.pem"
  CLAIM_M=$(vps ot-vps-m 'trunk-ctl claim-code --json' | python3 -c 'import json,sys; print(json.load(sys.stdin)["code"])' 2>/dev/null || true)
  outside "python3 /sim/v1-agent.py claim --url https://$M --code '$CLAIM_M' --cookies /sim/cookies-m.json --cacert /sim/trunk-m.pem" >"$STATE/log/m-claim.log" 2>&1; crc=$?
  check m0t "trunk-m: trunk.sh exit 0 and claimed by the rig (the console's import needs an owner)" \
    bash -c "[ $rc = 0 ] && [ $crc = 0 ] && [ -n '$PIN_M' ]"

  # the v0.9 tree's identities: the hub (its WireGuard key, new root key, DTLS pin, shared peer token) and one joined
  # root, `oldpi`, with the state join.sh leaves (root.json with hub + root_secret, root.conf HUB=, wg.key, brain.env)
  K=$STATE/m-keys; mkdir -p "$K"
  "$STATE/bin/bifrost-net" wg-key "$K/hub-wg.key" >/dev/null && "$STATE/bin/bifrost-net" root-key "$K/hub-root.key" >/dev/null &&
    "$STATE/bin/bifrost-net" wg-key "$K/root-wg.key" >/dev/null
  HUB_WG_PUB=$(cat "$K/hub-wg.key.pub") ROOT_WG_PUB=$(cat "$K/root-wg.key.pub")
  HUB_ROOT_PUB=$("$STATE/bin/bifrost-net" root-key "$K/hub-root.key" | sed -n 's/^public_key = "\(.*\)"$/\1/p')
  TOK_M=ygp-$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n') SECRET_M=$(head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \n')
  python3 - "$K" "$M" "$TOK_M" "$SECRET_M" "$HUB_WG_PUB" "$ROOT_WG_PUB" <<'PY'
import hashlib, json, os, sys
k, host, tok, secret, hub_wg, root_wg = sys.argv[1:]
json.dump({"version": 1, "wg": {"net": "10.77.0.0/24"}, "roots": [{"id": "oldpi", "name": "oldpi", "host": "old-pi", "os": "linux",
           "wg_pub": root_wg, "wg_ip": "10.77.0.9", "secretHash": hashlib.sha256(secret.encode()).hexdigest(),
           "share_model": False, "dev": "dev_v0phone", "joined_at": "2026-11-20T10:00:00Z"}]}, open(os.path.join(k, "roots.json"), "w"))
json.dump({"hub": "https://" + host, "hub_name": "hubm", "joined_at": "2026-11-20T10:00:00Z", "name": "oldpi", "peer_token": tok,
           "root_id": "oldpi", "root_secret": secret, "rootlink_url": "wss://%s/rootlink" % host,
           "wg": {"hub_ip": "10.77.0.1", "ip": "10.77.0.9", "net": "10.77.0.0/24", "public_key": hub_wg}, "wg_pub": root_wg},
          open(os.path.join(k, "root.json"), "w"), indent=1)
PY
  docker run -d --name ot-home-m --hostname old-pi --network "$NET" --ip "$IP_HOME_M" \
    -v "$ROOT/root/mock:/mock:ro" -v "$STATE/sim:/sim" debian:12 sleep infinity >/dev/null
  dx ot-home-m bash -c 'apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
      curl ca-certificates openssh-client libopus0 python3 iproute2 procps >/dev/null && useradd -m -s /bin/bash '"$HU" >"$STATE/log/home-m-apt.log" 2>&1
  docker cp "$STATE/sim/trunk-m.pem" ot-home-m:/usr/local/share/ca-certificates/trunk-m.crt >/dev/null
  dx ot-home-m update-ca-certificates >/dev/null 2>&1
  to_box ot-home-m
  homem() { docker exec -u "$HU" ot-home-m bash -c "$*"; }
  D=$HH/.local/share/yggdrasil-root
  homem "mkdir -p $D/bin $D/data && chmod 700 $D"   # as the user: ~/.local and ~/.local/share are hers, as join.sh leaves them
  for f in root.json; do docker cp "$K/$f" "ot-home-m:$D/$f" >/dev/null; done
  docker cp "$K/root-wg.key" "ot-home-m:$D/wg.key" >/dev/null && docker cp "$K/root-wg.key.pub" "ot-home-m:$D/wg.key.pub" >/dev/null
  dx ot-home-m chown -R "$HU:$HU" "$D"
  homem "cd $D && chmod 600 root.json wg.key &&
    printf '# yggdrasil-root — written by join.sh; re-runs read it\nHUB=https://$M\nNAME=oldpi\nBRAIN_PORT=4180\nPEER_PORT=4181\nPROJECT_DIR=$HH\nCACERT=\nSUPERVISOR=nohup\n' >root.conf &&
    printf 'YGG_UPSTREAM_BASE_URL=http://127.0.0.1:18397\nYGG_UPSTREAM_STYLE=anthropic\nYGG_UPSTREAM_MODEL=mock\nYGG_UPSTREAM_API_KEY=mock\nYGG_MODELS=mock,mock-big\nYGG_LISTEN=127.0.0.1:4180\nYGG_ROOT_NAME=oldpi\nYGG_HOME_ROOT=hubm\nYGG_PEERS=hubm=http://127.0.0.1:4181/_root/hubm\nYGG_PEER_TOKEN=$TOK_M\n' >brain.env && chmod 600 brain.env &&
    printf 'tok1\ntok2\n' >link-tokens && printf '# v0.9 dialer\n' >bin/root-dial.py && printf '#!/bin/sh\nexec sleep 1000\n' >bin/run-dialer &&
    printf '#!/bin/sh\n# the v0.9 supervisor (join.sh): loops brain, dial, refill\nwhile :; do sleep 1000; done\n' >bin/supervise && chmod 755 bin/supervise bin/run-dialer &&
    (setsid nohup sh $D/bin/supervise >/dev/null 2>&1 &) && mkdir -p ~/mock && cd ~/mock && (setsid nohup python3 /mock/mock_upstream.py 18397 >mock.log 2>&1 &)"
  v0sum() { homem "sha256sum $D/root.json | cut -d' ' -f1"; }
  V0SUP=$(homem "pgrep -o -f '$D/bin/supervise'")   # the v0.9 supervisor's pid (v1's own is the same path, later)
  # alive = there and not a zombie (this container's pid 1 is `sleep infinity`: nothing reaps a killed orphan)
  v0sup() { homem "s=\$(ps -o stat= -p $V0SUP 2>/dev/null); [ -n \"\$s\" ] && [ \"\${s#Z}\" = \"\$s\" ]"; }
  export -f homem v0sum v0sup; export D V0SUP
  SUM0=$(v0sum)
  homem "curl -fsSL https://$M/install/root.sh -o ~/root.sh"
  m_root() { homem "cd ~ && $HREL YGG_TRUNK_PIN='sha-256 $PIN_M' bash root.sh $*" </dev/null; }

  m_root >"$STATE/log/m1-plain.log" 2>&1; rc=$?
  check m1 "a v0.9-joined root and a plain root.sh: 64, 'joined the v0.9 way … --update --major', root.json untouched" \
    bash -c "[ $rc = 64 ] && grep -q 'joined the v0.9 way' '$STATE/log/m1-plain.log' && grep -q 'root.sh --update --major' '$STATE/log/m1-plain.log' && [ \"\$(v0sum)\" = '$SUM0' ]"

  m_root --major >"$STATE/log/m2-not-imported.log" 2>&1; rc=$?
  check m2 "--major before the trunk imported it: refused ('has no root oldpi … nothing changed'), the v0.9 join and its dialer untouched" \
    bash -c "[ $rc != 0 ] && grep -q 'has no root oldpi' '$STATE/log/m2-not-imported.log' && [ \"\$(v0sum)\" = '$SUM0' ] && \
      homem 'test ! -e $D/root.v0.json && test -f $D/link-tokens && test -f $D/bin/root-dial.py' && v0sup"

  # the trunk server (its own user, a private /tmp) reads the file trunk-ctl names
  dx ot-vps-m install -d -m 755 /opt/import && docker cp "$K/roots.json" ot-vps-m:/opt/import/roots.json >/dev/null &&
    dx ot-vps-m chmod 644 /opt/import/roots.json
  vps ot-vps-m "trunk-ctl import-v0 --roots /opt/import/roots.json --hub-name hubm --hub-wg-pub '$HUB_WG_PUB' --hub-root-pub '$HUB_ROOT_PUB' \
    --hub-dtls-fp 'sha-256 $(head -c 32 /dev/urandom | od -An -tx1 | tr a-f A-F | tr -s ' \n' ':' | sed 's/^://; s/:$//')' \
    --hub-peer-token-sha256 $(printf %s "$TOK_M" | sha256sum | cut -d' ' -f1)" >"$STATE/log/m3-import.log" 2>&1; rc=$?
  check m3 "trunk-ctl import-v0 on trunk-m: the hub and oldpi in, oldpi waiting for its rebind" \
    bash -c "[ $rc = 0 ] && grep -q 'imported: hubm (the hub, new key bound) + 1 v0.9 joined root' '$STATE/log/m3-import.log'"

  m_root --major >"$STATE/log/m4-rebind.log" 2>&1; rc=$?
  for _ in $(seq 30); do homem "grep -q '\"state\": *\"up\"' $D/trunk-state.json 2>/dev/null" && break; sleep 1; done
  check m4 "root.sh --major with NO approver: exit 0, 'rebound: root oldpi keeps …', bridge [trunk] as oldpi, trunk-state up" \
    bash -c "[ $rc = 0 ] && grep -q 'rebound: root oldpi keeps its id and WireGuard address 10.77.0.9' '$STATE/log/m4-rebind.log' && \
      ! grep -qi 'approve' '$STATE/log/m4-rebind.log' && \
      homem 'grep -q \"^root_id = \\\"oldpi\\\"\" $D/bridge.toml && grep -q \"^url = \\\"https://$M\\\"\" $D/bridge.toml && \
        grep -q \"\\\"state\\\": *\\\"up\\\"\" $D/trunk-state.json && grep -qx ROOT_ID=oldpi $D/root.conf && grep -qx TRUNK=https://$M $D/root.conf'"
  check m5 "the same root: root.json v1 (oldpi, 10.77.0.9, a trunk key), the v0.9 join kept as root.v0.json, same WireGuard key" \
    homem "python3 -c 'import json,sys; n=json.load(open(\"$D/root.json\")); o=json.load(open(\"$D/root.v0.json\"))
sys.exit(0 if n[\"root_id\"]==\"oldpi\" and n[\"wg_addr\"].startswith(\"10.77.0.9\") and n.get(\"trunk_key\") and o.get(\"root_secret\") and n[\"peer_token\"]==o[\"peer_token\"] else 1)' && \
      [ \"\$(stat -c %a $D/root.json)\" = 600 ] && [ \"\$(stat -c %a $D/root.v0.json)\" = 600 ] && [ \"\$(cat $D/wg.key.pub)\" = '$ROOT_WG_PUB' ]"
  check m6 "the brain keeps the v0.9 peer token and model list; v0.9-only lines gone (YGG_PEERS, YGG_HOME_ROOT)" \
    homem "grep -qx 'YGG_PEER_TOKEN=$TOK_M' $D/brain.env && grep -qx 'YGG_MODELS=mock,mock-big' $D/brain.env && grep -qx 'YGG_UPSTREAM_API_KEY=mock' $D/brain.env && \
      ! grep -q '^YGG_PEERS=' $D/brain.env && ! grep -q '^YGG_HOME_ROOT=' $D/brain.env && grep -qx YGG_ROOT_NAME=oldpi $D/brain.env"
  homem "ps -o pid,stat,args -u $HU; ls -la $D $D/bin $D/v0-retired" >>"$STATE/log/checks.log" 2>&1
  check m7 "the v0.9 dialer + token refill retired: its supervisor gone, link-tokens / root-dial.py / run-dialer kept in v0-retired" \
    bash -c "[ -n '$V0SUP' ] && ! v0sup && homem 'test -f $D/v0-retired/link-tokens && test -f $D/v0-retired/root-dial.py && test -f $D/v0-retired/run-dialer && \
      test ! -e $D/link-tokens && test ! -e $D/bin/root-dial.py'"
  outside "python3 /sim/v1-agent.py roots --url https://$M --cookies /sim/cookies-m.json --cacert /sim/trunk-m.pem" >"$STATE/log/m8-roots.json" 2>&1
  check m8 "the owner's /t/roots: oldpi online (no device approved it)" \
    python3 -c "import json,sys; r=json.load(open('$STATE/log/m8-roots.json')); r=r.get('roots', r) if isinstance(r, dict) else r
sys.exit(0 if any(x.get('id')=='oldpi' and x.get('online') for x in r) else 1)"
  m_root >"$STATE/log/m9-rerun.log" 2>&1; rc=$?
  check m9 "a plain root.sh afterwards: 'already joined: root oldpi', exit 0, same root.json" \
    bash -c "[ $rc = 0 ] && grep -q 'already joined: root oldpi' '$STATE/log/m9-rerun.log'"
fi

# =========================================================================================== stage j
if stage j; then
  say "stage j: Debian 10 (glibc 2.28) refused plainly by root.sh before downloading anything"
  docker run -d --name ot-buster --hostname buster debian:10 sleep infinity >/dev/null
  docker cp "$DIST/root.sh" ot-buster:/root/root.sh >/dev/null
  dx ot-buster bash -c "cd /root && $HREL bash root.sh --trunk https://$A" >"$STATE/log/j2-buster.log" 2>&1 </dev/null; rc=$?
  check j2 "Debian 10 (glibc 2.28): refused plainly before anything is downloaded" \
    bash -c "[ $rc = 1 ] && grep -q 'glibc 2.28: the release needs 2.31 or newer' '$STATE/log/j2-buster.log' && \
      grep -q 'Nothing was downloaded' '$STATE/log/j2-buster.log' && ! docker exec ot-buster test -e /root/.local/share/yggdrasil"
fi

# =========================================================================================== stage u
if stage u; then
  say "stage u: --uninstall — root.sh and trunk.sh leave nothing behind"
  if up ot-home; then
    homesh "bash ~/root.sh --uninstall" >"$STATE/log/u0-home-ask.log" 2>&1 </dev/null; rc0=$?
    homesh "bash ~/root.sh --uninstall -y" >"$STATE/log/u1-home.log" 2>&1; rc=$?
    sleep 1
    { echo "u1: processes left after --uninstall -y:"; docker exec ot-home ps -eo pid,ppid,stat,lstart,args | grep -v '^ *[0-9]* *[0-9]* *Z' | grep -E 'bifrost-net|yggdrasil|server\.mjs' | grep -v grep; } >>"$STATE/log/checks.log" 2>&1
    check u1 "root.sh --uninstall asks without -y (64); -y removes dir, units, release, processes" \
      bash -c "[ $rc0 = 64 ] && [ $rc = 0 ] && grep -q 'removed' '$STATE/log/u1-home.log' && \
        ! docker exec ot-home test -e $HH/.local/share/yggdrasil-root && \
        ! docker exec ot-home test -e $HH/.local/share/yggdrasil && \
        ! docker exec ot-home ps -eo stat=,args= | grep -v '^Z' | grep -E 'bifrost-net|yggdrasil|server\.mjs'"
  fi
  if up ot-vps-a; then
    vps ot-vps-a "/usr/local/sbin/yggdrasil-trunk --uninstall" >"$STATE/log/u2-trunk-ask.log" 2>&1 </dev/null; rc0=$?
    vps ot-vps-a "/usr/local/sbin/yggdrasil-trunk --uninstall -y" >"$STATE/log/u3-trunk.log" 2>&1; rc=$?
    check u3 "trunk.sh --uninstall asks without -y (64); -y removes units, config, binary, trunk-ctl, static user; ufw active, 22 open, 443 closed" \
      bash -c "[ $rc0 = 64 ] && [ $rc = 0 ] && ! docker exec ot-vps-a sh -c 'ls /etc/systemd/system/yggdrasil-* 2>/dev/null | grep -q .' && \
        ! docker exec ot-vps-a test -e /etc/yggdrasil-trunk && ! docker exec ot-vps-a test -e /usr/local/lib/yggdrasil-trunk && \
        ! docker exec ot-vps-a test -e /usr/local/sbin/yggdrasil-trunk && ! docker exec ot-vps-a test -e /usr/local/bin/trunk-ctl && \
        ! docker exec ot-vps-a test -e /var/lib/yggdrasil-trunk && ! docker exec ot-vps-a id trunk >/dev/null 2>&1 && \
        ! docker exec ot-vps-a pgrep -x bifrost-net && docker exec ot-vps-a ufw status | grep -q '^Status: active' && \
        docker exec ot-vps-a ufw status | grep -q '^22/tcp.*ALLOW' && ! docker exec ot-vps-a ufw status | grep -q '^443/tcp'"
  fi
fi

# ====================================================================================== the table
echo
printf '%-5s %-4s %s\n' STEP "" WHAT
fails=0 skips=0
while IFS=$'\t' read -r res id what detail; do
  printf '%-5s %-4s %s%s\n' "$id" "$res" "$what" "${detail:+  $detail}"
  case $res in PASS) ;; SKIP) skips=$((skips + 1)) ;; *) fails=$((fails + 1)) ;; esac
done <"$RESULTS"
echo "state + logs: $STATE"
if [ "$fails" != 0 ]; then echo "OWN-TRUNK: RED ($fails failed)"; exit 1; fi
echo "OWN-TRUNK: GREEN$( [ "$skips" = 0 ] || echo " ($skips skipped — see SKIP above)")"

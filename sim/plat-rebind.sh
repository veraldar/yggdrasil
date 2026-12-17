#!/usr/bin/env bash
# sim/plat-rebind.sh — the switch's root half (runbook W7) on the REAL platforms: a v0.9-joined root on a Raspberry
# Pi (linux-aarch64, systemd --user) and on an Apple-silicon Mac (launchd) moves to a v1 trunk with the exact line the
# window runs (`root.sh --update --major`), installing from the signed release's own platform archive. G4.1 stage m
# proves the rebind on x86_64 with a nohup supervisor only; this is the Pi/Mac half, with their supervisors.
#
#   sim/plat-rebind.sh [--dist DIR] [--pi SSH-HOST] [--mac SSH-HOST] [--keep]
#       defaults: --dist dist/<newest>  --pi raspi3  --mac mac-hub   (--pi '' / --mac '' skips one)
#
# Nothing live is touched:
#   · "the VPS" = a real v1 trunk (the dist's bifrost-net) on this computer's loopback :19471, reached from each
#     target through `ssh -R` on the target's own 127.0.0.1:19471, self-signed (the roots pin it), TRUNK_TEST_FAST, claimed by the rig's seed-admin; the dist
#     is served as a fake GitHub on :19480. The real ap.veraldar.org is never dialed: the fake v0 dialer only sleeps.
#   · the Pi: a throwaway user `ygrb` (useradd via sudo, linger on), its v0.9 join rebuilt the way join.sh leaves it
#     (net's own v0 binaries copied, systemd --user units brain/wg/dial/refill.timer, ports 429x), then removed with
#     the user at exit (userdel -r).
#   · the Mac, nohup (thor-2's layout: a second macOS user with no GUI session, kept up by a system LaunchDaemon
#     whose loop execs bin/supervise when run/supervise.pid is dead): a scratch v0 nohup root in hub's account under
#     the daemon's exact loop (restarted like KeepAlive), moved with YGG_SUPERVISOR=nohup; then the supervisor is
#     killed and the loop must bring v1 back on its own.
#   · the Mac: hub's account, a scratch folder ~/.cache/ygg-platrig and its OWN launchd labels
#     (YGG_ROOT_LABEL=org.veraldar.platrig): hub's live root (org.veraldar.yggdrasil-root.*) is never touched; at exit
#     its agents are booted out and the folder removed.
# Exit 0 = every check PASS · 1 = a check failed · 2 = setup failed.
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); ROOT=$(cd "$HERE/.." && pwd)
DIST='' PI=raspi3 MAC=mac-hub KEEP=0
while [ $# -gt 0 ]; do
  case $1 in
    --dist) DIST=$2; shift ;; --pi) PI=$2; shift ;; --mac) MAC=$2; shift ;; --keep) KEEP=1 ;;
    *) echo "usage: $0 [--dist DIR] [--pi HOST] [--mac HOST] [--keep]"; exit 2 ;;
  esac; shift
done
[ -n "$DIST" ] || DIST=$(ls -d "$ROOT"/dist/*/ 2>/dev/null | sort -V | tail -1)
DIST=$(cd "${DIST%/}" && pwd) || { echo "no dist"; exit 2; }
V=$(basename "$DIST")
# this computer's firewall drops LAN connections: the trunk and the files listen on loopback, and each target
# reaches them through an ssh reverse forward on ITS loopback (the way loki reaches ap) — one URL everywhere
LAN_IP=127.0.0.1 TLS_PORT=19471 FILES_PORT=19480
TRUNK_URL="https://$LAN_IP:$TLS_PORT"
STATE=${STATE:-$HOME/.cache/trunk-v1/tmp/plat/rebind-$(date +%Y%m%d-%H%M%S)}
mkdir -p "$STATE"/{vps/tls,vps/cred,files,keys} && chmod 700 "$STATE"
LOG=$STATE/run.log; : >"$LOG"
BIN=$DIST/bifrost-net-$V-linux-x86_64
[ -x "$BIN" ] || { echo "no $BIN"; exit 2; }
PASS=0 FAIL=0 PIDS=()
say() { printf '== %s\n' "$*" | tee -a "$LOG"; }
check() { # ID TEXT CMD… — PASS when CMD exits 0
  local id=$1 text=$2; shift 2
  if "$@" >>"$LOG" 2>&1; then PASS=$((PASS + 1)); printf 'PASS %-4s %s\n' "$id" "$text" | tee -a "$LOG"
  else FAIL=$((FAIL + 1)); printf 'FAIL %-4s %s\n' "$id" "$text" | tee -a "$LOG"; fi
}
cleanup() {
  [ $KEEP = 1 ] && { echo "kept: $STATE (trunk pids ${PIDS[*]})"; return; }
  if [ -n "$PI" ]; then
    ssh -o BatchMode=yes "$PI" 'sudo -n loginctl disable-linger ygrb 2>/dev/null; sudo -n pkill -KILL -u ygrb 2>/dev/null; sleep 1;
      sudo -n userdel -r ygrb 2>/dev/null; id ygrb >/dev/null 2>&1 && echo "pi: ygrb still there" || echo "pi: ygrb removed"' 2>&1 | tee -a "$LOG"
  fi
  if [ -n "$MAC" ]; then
    ssh -o BatchMode=yes "$MAC" 'L=org.veraldar.platrig; for s in brain bridge app wg librarian cclive voice livekit agent dial refill; do
        launchctl bootout gui/$(id -u)/$L.$s 2>/dev/null; rm -f ~/Library/LaunchAgents/$L.$s.plist; done
      pkill -f "$HOME/.cache/ygg-platrig/" 2>/dev/null; rm -rf ~/.cache/ygg-platrig /tmp/platrig-root.sh
      N=$HOME/.cache/ygg-platnh; [ -f $N/daemon.pid ] && kill $(cat $N/daemon.pid) 2>/dev/null; sleep 0.5
      pkill -f "$N/" 2>/dev/null; sleep 1; pkill -9 -f "$N/" 2>/dev/null; rm -rf $N /tmp/platnh-root.sh
      echo "mac: nohup-rig processes left: $(pgrep -f "$N/" | wc -l | tr -d " ")"
      launchctl list | grep -c org.veraldar.platrig | sed "s/^/mac: platrig agents left: /"
      launchctl list | grep -c "org.veraldar.yggdrasil-root\." | sed "s/^/mac: the live root agents still loaded: /"' 2>&1 | tee -a "$LOG"
  fi
  for p in "${PIDS[@]}"; do kill "$p" 2>/dev/null; done
  rm -rf "$STATE/vps/cred" "$STATE/keys"
  echo "cleanup done · logs $STATE"
}
trap cleanup EXIT

# --------------------------------------------------------------------------- the trunk + the fake GitHub
say "0. the v1 trunk $TRUNK_URL (the dist's bifrost-net $V) + the release files on :$FILES_PORT"
PIN=$("$BIN" ap-cert "$STATE/vps/tls" "$LAN_IP" | sed -n 's/^pin = "\([^"]*\)".*/\1/p')
[ -n "$PIN" ] || { echo "ap-cert made no pin"; exit 2; }
"$BIN" trunk-kek "$STATE/vps/cred/trunk-kek" >/dev/null || exit 2
cat >"$STATE/vps/trunk.toml" <<TOML
public_url = "$TRUNK_URL"
listen_http = "127.0.0.1:$((TLS_PORT + 1))"
listen_tls = "$LAN_IP:$TLS_PORT"
cert_path = "$STATE/vps/tls/cert.pem"
key_path = "$STATE/vps/tls/key.pem"
db = "$STATE/vps/trunk.db"
state_dir = "$STATE/vps"
cred_dir = "$STATE/vps/cred"
ctl_socket = "$STATE/vps/ctl.sock"
rp_id = "$LAN_IP"
origins = ["$TRUNK_URL"]
TOML
TRUNK_TEST_FAST=1 "$BIN" trunk -c "$STATE/vps/trunk.toml" >"$STATE/vps/trunk.log" 2>&1 & PIDS+=($!)
CTL() { "$BIN" trunk-ctl -c "$STATE/vps/trunk.toml" "$@"; }
for _ in $(seq 40); do CTL state >/dev/null 2>&1 && break; sleep 0.25; done
TRUNK_TEST_FAST=1 "$BIN" trunk-rig seed-admin -c "$STATE/vps/trunk.toml" --device dev_platrig >>"$LOG" 2>&1
mkdir -p "$STATE/files/releases/latest" "$STATE/files/releases/download"
ln -s "$DIST" "$STATE/files/releases/latest/download"; ln -s "$DIST" "$STATE/files/releases/download/v$V"
python3 -m http.server --bind "$LAN_IP" --directory "$STATE/files" "$FILES_PORT" >"$STATE/files.log" 2>&1 & PIDS+=($!)
sleep 1
for h in $PI $MAC; do
  ssh -N -o BatchMode=yes -o ExitOnForwardFailure=yes -R 127.0.0.1:$TLS_PORT:127.0.0.1:$TLS_PORT -R 127.0.0.1:$FILES_PORT:127.0.0.1:$FILES_PORT "$h" \
    >>"$STATE/tunnel-$h.log" 2>&1 & PIDS+=($!)
done
sleep 2
check t0 "the trunk answers, claimed by the rig; the release is served — here and through each target's tunnel" \
  bash -c "curl -fsS --cacert '$STATE/vps/tls/cert.pem' '$TRUNK_URL/t/state' | grep -q '\"claimed\":true' &&
    curl -fsS 'http://$LAN_IP:$FILES_PORT/releases/latest/download/SHA256SUMS' | grep -q 'linux-aarch64' &&
    for h in $PI $MAC; do ssh -o BatchMode=yes \$h 'curl -fsS -k -m 5 $TRUNK_URL/t/state && curl -fsS -m 5 -o /dev/null http://127.0.0.1:$FILES_PORT/releases/latest/download/SHA256SUMS' || exit 1; done"
[ $FAIL = 0 ] || exit 2

# --------------------------------------------------------------------------- the v0.9 tree being imported
K=$STATE/keys
"$BIN" wg-key "$K/hub-wg.key" >/dev/null && "$BIN" root-key "$K/hub-root.key" >"$K/hub-root.out" || exit 2
HUB_WG_PUB=$(cat "$K/hub-wg.key.pub") HUB_ROOT_PUB=$(sed -n 's/^public_key = "\(.*\)"$/\1/p' "$K/hub-root.out")
TOK=ygp-$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')
TARGETS=()   # id host os wg_ip
[ -n "$PI" ] && TARGETS+=("pia64 $PI linux 10.77.0.21")
[ -n "$MAC" ] && TARGETS+=("macrb $MAC macos 10.77.0.22" "macnh $MAC macos 10.77.0.23")
for t in "${TARGETS[@]}"; do
  set -- $t
  "$BIN" wg-key "$K/$1-wg.key" >/dev/null || exit 2
  head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \n' >"$K/$1.secret"
done
python3 - "$K" "$TRUNK_URL" "$TOK" "$HUB_WG_PUB" "${TARGETS[@]}" <<'PY'
import hashlib, json, os, sys
k, url, tok, hub_wg = sys.argv[1:5]
roots = []
for t in sys.argv[5:]:
    rid, host, osn, ip = t.split()
    secret = open(os.path.join(k, rid + ".secret")).read().strip()
    pub = open(os.path.join(k, rid + "-wg.key.pub")).read().strip()
    roots.append({"id": rid, "name": rid, "host": host, "os": osn, "wg_pub": pub, "wg_ip": ip,
                  "secretHash": hashlib.sha256(secret.encode()).hexdigest(), "share_model": False,
                  "dev": "dev_v0phone", "joined_at": "2026-11-20T10:00:00Z"})
    json.dump({"hub": url, "hub_name": "hubp", "joined_at": "2026-11-20T10:00:00Z", "name": rid, "peer_token": tok,
               "root_id": rid, "root_secret": secret, "rootlink_url": url.replace("https", "wss") + "/rootlink",
               "wg": {"hub_ip": "10.77.0.1", "ip": ip, "net": "10.77.0.0/24", "public_key": hub_wg}, "wg_pub": pub},
              open(os.path.join(k, rid + "-root.json"), "w"), indent=1)
json.dump({"version": 1, "wg": {"net": "10.77.0.0/24"}, "roots": roots}, open(os.path.join(k, "roots.json"), "w"))
PY
CTL import-v0 --roots "$K/roots.json" --hub-name hubp --hub-wg-pub "$HUB_WG_PUB" --hub-root-pub "$HUB_ROOT_PUB" \
  --hub-dtls-fp "sha-256 $(head -c 32 /dev/urandom | od -An -tx1 | tr a-f A-F | tr -s ' \n' ':' | sed 's/^://; s/:$//')" \
  --hub-peer-token-sha256 "$(printf %s "$TOK" | sha256sum | cut -d' ' -f1)" >"$STATE/import.out" 2>&1; rc=$?
cat "$STATE/import.out" >>"$LOG"
check t1 "import-v0: the hub + ${#TARGETS[@]} v0.9 joined root(s), waiting for their rebind" \
  bash -c "[ $rc = 0 ] && grep -q 'imported: hubp (the hub, new key bound) + ${#TARGETS[@]} v0.9 joined root' '$STATE/import.out'"

online() { CTL roots list 2>/dev/null | python3 -c 'import json,sys
sys.exit(0 if any((d:=json.loads(l)).get("id")==sys.argv[1] and d.get("online") and not d.get("needs_rebind") for l in sys.stdin if l.strip().startswith("{")) else 1)' "$1"; }
MOCK=$ROOT/root/mock/mock_upstream.py
pi_u() { ssh -o BatchMode=yes "$PI" "sudo -n -iu ygrb env XDG_RUNTIME_DIR=/run/user/\$(id -u ygrb) DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/\$(id -u ygrb)/bus bash -s" <<<"$1"; }
mac_c() { ssh -o BatchMode=yes "$MAC" "bash -s" <<<"$1"; }

# --------------------------------------------------------------------------- the Pi
if [ -n "$PI" ]; then
  say "1. the Pi ($PI): a v0.9 join as join.sh leaves it (user ygrb, systemd --user), then root.sh --update --major"
  RJ=$(base64 -w0 "$K/pia64-root.json") WK=$(cat "$K/pia64-wg.key") WKP=$(cat "$K/pia64-wg.key.pub")
  scp -q "$STATE/vps/tls/cert.pem" "$MOCK" "$PI:/tmp/" || exit 2
  ssh -o BatchMode=yes "$PI" "sudo -n bash -s" >>"$LOG" 2>&1 <<EOF
set -e
id ygrb >/dev/null 2>&1 && { loginctl disable-linger ygrb || true; pkill -KILL -u ygrb || true; sleep 1; userdel -r ygrb || true; }
useradd -m -s /bin/bash ygrb
install -d -o ygrb -g ygrb -m 700 /home/ygrb/.local /home/ygrb/.local/share /home/ygrb/.local/share/yggdrasil-root \
  /home/ygrb/.local/share/yggdrasil-root/bin /home/ygrb/.local/share/yggdrasil-root/data /home/ygrb/mock
install -o ygrb -g ygrb -m 755 /home/yggdrasil/.local/share/yggdrasil-root/bin/yggdrasil /home/yggdrasil/.local/share/yggdrasil-root/bin/trunk /home/ygrb/.local/share/yggdrasil-root/bin/
install -o ygrb -g ygrb -m 644 /tmp/mock_upstream.py /home/ygrb/mock/
cat /etc/ssl/certs/ca-certificates.crt /tmp/cert.pem >/home/ygrb/rig-ca.pem; chown ygrb:ygrb /home/ygrb/rig-ca.pem
rm -f /tmp/cert.pem /tmp/mock_upstream.py
loginctl enable-linger ygrb
for _ in \$(seq 40); do [ -S /run/user/\$(id -u ygrb)/bus ] && break; sleep 0.25; done
EOF
  PIU() { ssh -o BatchMode=yes "$PI" "sudo -n -iu ygrb env XDG_RUNTIME_DIR=/run/user/\$(id -u ygrb) DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/\$(id -u ygrb)/bus bash -s"; }
  PIU >>"$LOG" 2>&1 <<EOF
set -e
D=\$HOME/.local/share/yggdrasil-root; U=\$HOME/.config/systemd/user; mkdir -p \$U
cd \$D
echo '$RJ' | base64 -d >root.json; printf '%s\n' '$WK' >wg.key; printf '%s\n' '$WKP' >wg.key.pub; chmod 600 root.json wg.key
printf '# yggdrasil-root — written by join.sh; re-runs read it (pass an option to change a value)\nHUB=$TRUNK_URL\nNAME=pia64\nBRAIN_PORT=4290\nPEER_PORT=4291\nPROJECT_DIR=%s\nCACERT=\nSUPERVISOR=systemd\n' "\$HOME" >root.conf
printf '# yggdrasil-root brain — written by join.sh on every run. The upstream lines (and any other\n# YGG_* you add) are kept; the lines below the blank line come from the join and are rewritten.\n# After editing: re-run join.sh (or restart the brain service).\n\nYGG_UPSTREAM_BASE_URL=http://127.0.0.1:19473\nYGG_UPSTREAM_STYLE=anthropic\nYGG_UPSTREAM_MODEL=mock\nYGG_UPSTREAM_API_KEY=mock\nYGG_MODELS=mock,mock-big\n\nYGG_LISTEN=127.0.0.1:4290\nYGG_DATA_DIR=%s/data\nYGG_PROJECT_DIR=%s\nYGG_ROOT_NAME=pia64\nYGG_HOME_ROOT=hubp\nYGG_PEERS=hubp=http://127.0.0.1:4291/_root/hubp\nYGG_PEER_TOKEN=$TOK\n' "\$D" "\$HOME" >brain.env
chmod 600 root.conf brain.env
printf 'tok1\ntok2\n' >link-tokens; chmod 600 link-tokens
printf '[wg]\nkey_file = "%s/wg.key"\nudp = "127.0.0.1:4291"\nrelay = "127.0.0.1:4290"\nhttp = "127.0.0.1:4291"\nbrain = "http://127.0.0.1:4290"\naddress = "10.77.0.21/24"\n\n[[wg.peer]]\nid = "local"\npublic_key = "$HUB_WG_PUB"\nip = "10.77.0.1"\n' "\$D" >wg.toml
printf '#!/bin/sh\nwhile IFS= read -r l || [ -n "\$l" ]; do case \$l in ""|"#"*) ;; *=*) export "\$l" ;; esac; done < %s/brain.env\ncd\nexec %s/bin/yggdrasil\n' "\$D" "\$D" >bin/run-brain
printf '#!/bin/sh\nexec %s/bin/trunk wg -c %s/wg.toml\n' "\$D" "\$D" >bin/run-wg
printf '#!/bin/sh\n# the rig v0 dialer: never dials (the real one would dial ap.veraldar.org)\nexec sleep infinity\n' >bin/run-dialer
printf '# v0.9 dialer (rig copy)\n' >bin/root-dial.py; printf '# v0.9 rootjoin (rig copy)\n' >bin/rootjoin.py
chmod 755 bin/run-brain bin/run-wg bin/run-dialer
for s in brain wg dial; do r=\$s; [ \$s = dial ] && r=dialer
  printf '[Unit]\nDescription=yggdrasil root %s (pia64, rig v0.9)\n\n[Service]\nType=exec\nExecStart=%s/bin/run-%s\nRestart=always\nRestartSec=3\n\n[Install]\nWantedBy=default.target\n' \$s "\$D" \$r >\$U/yggdrasil-root-\$s.service
done
printf '[Unit]\nDescription=yggdrasil root link-token refill (rig)\n\n[Service]\nType=oneshot\nExecStart=/bin/true\n' >\$U/yggdrasil-root-refill.service
printf '[Unit]\nDescription=refill every 5 minutes (rig)\n\n[Timer]\nOnActiveSec=2min\nOnUnitActiveSec=5min\n\n[Install]\nWantedBy=timers.target\n' >\$U/yggdrasil-root-refill.timer
(setsid nohup python3 \$HOME/mock/mock_upstream.py 19473 </dev/null >\$HOME/mock/mock.log 2>&1 &)
systemctl --user daemon-reload
systemctl --user enable --now yggdrasil-root-brain.service yggdrasil-root-wg.service yggdrasil-root-dial.service yggdrasil-root-refill.timer
sleep 3; systemctl --user is-active yggdrasil-root-brain.service yggdrasil-root-dial.service
EOF
  check p0 "the Pi's v0.9 join is up: brain + dialer active (systemd --user), root.json = the v0.9 shape" \
    pi_u 'systemctl --user is-active yggdrasil-root-brain.service yggdrasil-root-dial.service && grep -q root_secret ~/.local/share/yggdrasil-root/root.json'
  # the window's line, verbatim apart from where the release and the trunk live (the rig's fake GitHub + pinned trunk)
  PIU >"$STATE/pi-rebind.log" 2>&1 <<EOF
export SSL_CERT_FILE=\$HOME/rig-ca.pem CURL_CA_BUNDLE=\$HOME/rig-ca.pem
curl -fsSL $TRUNK_URL/install/root.sh -o \$HOME/root.sh || { echo "cannot fetch root.sh from the trunk"; exit 9; }
YGG_RELEASES=http://$LAN_IP:$FILES_PORT/releases YGG_TRUNK_PIN='$PIN' bash \$HOME/root.sh --update --major </dev/null
echo "root.sh exit \$?"
EOF
  sed 's/\x1b\[[0-9;]*m//g' "$STATE/pi-rebind.log" | tail -25 | sed 's/^/    | /' | tee -a "$LOG"
  check p1 "root.sh --update --major on the Pi: exit 0, 'rebound: root pia64 keeps its id and WireGuard address 10.77.0.21', no approval asked" \
    bash -c "grep -q 'root.sh exit 0' '$STATE/pi-rebind.log' && grep -q 'rebound: root pia64 keeps its id and WireGuard address 10.77.0.21' '$STATE/pi-rebind.log' && ! grep -qi 'approve' '$STATE/pi-rebind.log'"
  p2() { grep -q "yggdrasil-$V-linux-aarch64.tar.gz" "$STATE/pi-rebind.log" && pi_u 'file -L ~/.local/share/yggdrasil-root/bin/bifrost-net | grep -q aarch64'; }
  check p2 "the Pi installed the linux-aarch64 archive of v$V (bin/bifrost-net is ELF aarch64)" p2
  for _ in $(seq 60); do online pia64 && break; sleep 1; done
  check p3 "the trunk's /t/roots: pia64 online (no device approved it)" online pia64
  check p4 "the Pi's v1 services run under systemd --user (brain bridge app wg); the v0.9 dialer + refill retired, the join kept as root.v0.json" \
    pi_u 'systemctl --user is-active yggdrasil-root-brain.service yggdrasil-root-bridge.service yggdrasil-root-app.service yggdrasil-root-wg.service &&
      ! systemctl --user is-active yggdrasil-root-dial.service && ! systemctl --user is-enabled yggdrasil-root-refill.timer 2>/dev/null &&
      D=~/.local/share/yggdrasil-root && test -f $D/root.v0.json && test -f $D/v0-retired/link-tokens && grep -q "\"state\": *\"up\"" $D/trunk-state.json'
  check pm "the Pi's brain.env kept its model lines (join.sh keeps them in paragraph 2)" \
    pi_u 'D=~/.local/share/yggdrasil-root; grep -qx YGG_UPSTREAM_BASE_URL=http://127.0.0.1:19473 $D/brain.env && grep -qx YGG_UPSTREAM_MODEL=mock $D/brain.env && grep -qx YGG_UPSTREAM_API_KEY=mock $D/brain.env && grep -qx YGG_MODELS=mock,mock-big $D/brain.env'
  check p5 "the Pi's door answers: its app (node, linux-arm64) serves / on its own port" \
    pi_u 'p=$(sed -n s/^APP_PORT=//p ~/.local/share/yggdrasil-root/root.conf); c=$(curl -s -o /dev/null -w %{http_code} http://127.0.0.1:$p/); echo app $p $c; case $c in 2*|3*) exit 0;; *) exit 1;; esac'
  # bin/stop then bin/start (the commands root.sh prints): every service down, then all back and linked again
  check p6 "the Pi's bin/stop takes every v1 service down and bin/start brings them back; pia64 relinks" \
    pi_u 'D=~/.local/share/yggdrasil-root; sh -n $D/bin/stop && sh -n $D/bin/start && $D/bin/stop && sleep 2 &&
      ! systemctl --user is-active -q yggdrasil-root-brain.service && ! systemctl --user is-active -q yggdrasil-root-bridge.service &&
      $D/bin/start && sleep 4 && systemctl --user is-active yggdrasil-root-brain.service yggdrasil-root-bridge.service yggdrasil-root-app.service'
  for _ in $(seq 60); do online pia64 && break; sleep 1; done
  check p7 "after bin/start: the trunk's /t/roots shows pia64 online again" online pia64
fi

# --------------------------------------------------------------------------- the Mac
if [ -n "$MAC" ]; then
  say "2. the Mac ($MAC): a v0.9 join under its own launchd labels (org.veraldar.platrig.*), then root.sh --update --major"
  RJ=$(base64 -w0 "$K/macrb-root.json") WK=$(cat "$K/macrb-wg.key") WKP=$(cat "$K/macrb-wg.key.pub")
  scp -q "$STATE/vps/tls/cert.pem" "$MAC:/tmp/platrig-cert.pem" && scp -q "$MOCK" "$MAC:/tmp/platrig-mock.py" || exit 2
  MACSH() { ssh -o BatchMode=yes "$MAC" "bash -s"; }
  MACSH >>"$LOG" 2>&1 <<EOF
set -e
S=\$HOME/.cache/ygg-platrig; L=org.veraldar.platrig; A=\$HOME/Library/LaunchAgents
for s in brain bridge app wg librarian cclive voice livekit agent dial refill; do launchctl bootout gui/\$(id -u)/\$L.\$s 2>/dev/null || true; rm -f \$A/\$L.\$s.plist; done
rm -rf \$S; mkdir -p \$S/root/bin \$S/root/data \$S/xdg \$S/mock; chmod 700 \$S \$S/root
D=\$S/root; cd \$D
cp \$HOME/.local/share/yggdrasil-root/bin/yggdrasil \$HOME/.local/share/yggdrasil-root/bin/trunk bin/
mv /tmp/platrig-mock.py \$S/mock/mock_upstream.py; cat /etc/ssl/cert.pem /tmp/platrig-cert.pem >\$S/rig-ca.pem; rm -f /tmp/platrig-cert.pem
echo '$RJ' | base64 -d >root.json; printf '%s\n' '$WK' >wg.key; printf '%s\n' '$WKP' >wg.key.pub; chmod 600 root.json wg.key
printf '# yggdrasil-root — written by join.sh; re-runs read it (pass an option to change a value)\nHUB=$TRUNK_URL\nNAME=macrb\nBRAIN_PORT=4390\nPEER_PORT=4391\nPROJECT_DIR=%s\nCACERT=\nSUPERVISOR=launchd\n' "\$S" >root.conf
printf '# yggdrasil-root brain — written by join.sh on every run. The upstream lines (and any other\n# YGG_* you add) are kept; the lines below the blank line come from the join and are rewritten.\n# After editing: re-run join.sh (or restart the brain service).\n\nYGG_UPSTREAM_BASE_URL=http://127.0.0.1:19474\nYGG_UPSTREAM_STYLE=anthropic\nYGG_UPSTREAM_MODEL=mock\nYGG_UPSTREAM_API_KEY=mock\nYGG_MODELS=mock,mock-big\n\nYGG_LISTEN=127.0.0.1:4390\nYGG_DATA_DIR=%s/data\nYGG_PROJECT_DIR=%s\nYGG_ROOT_NAME=macrb\nYGG_HOME_ROOT=hubp\nYGG_PEERS=hubp=http://127.0.0.1:4391/_root/hubp\nYGG_PEER_TOKEN=$TOK\n' "\$D" "\$S" >brain.env
chmod 600 root.conf brain.env; printf 'tok1\ntok2\n' >link-tokens; chmod 600 link-tokens
printf '[wg]\nkey_file = "%s/wg.key"\nudp = "127.0.0.1:4391"\nrelay = "127.0.0.1:4390"\nhttp = "127.0.0.1:4391"\nbrain = "http://127.0.0.1:4390"\naddress = "10.77.0.22/24"\n\n[[wg.peer]]\nid = "local"\npublic_key = "$HUB_WG_PUB"\nip = "10.77.0.1"\n' "\$D" >wg.toml
printf '#!/bin/sh\nwhile IFS= read -r l || [ -n "\$l" ]; do case \$l in ""|"#"*) ;; *=*) export "\$l" ;; esac; done < %s/brain.env\ncd %s\nexec %s/bin/yggdrasil\n' "\$D" "\$S" "\$D" >bin/run-brain
printf '#!/bin/sh\nexec %s/bin/trunk wg -c %s/wg.toml\n' "\$D" "\$D" >bin/run-wg
printf '#!/bin/sh\n# the rig v0 dialer: never dials\nexec sleep 100000\n' >bin/run-dialer
printf '#!/bin/sh\nexit 0\n' >bin/run-refill
printf '# v0.9 dialer (rig copy)\n' >bin/root-dial.py; printf '# v0.9 rootjoin (rig copy)\n' >bin/rootjoin.py
chmod 755 bin/run-*
for s in brain wg dial refill; do r=\$s; [ \$s = dial ] && r=dialer
  printf '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>Label</key><string>%s.%s</string><key>ProgramArguments</key><array><string>%s/bin/run-%s</string></array><key>RunAtLoad</key><true/><key>KeepAlive</key><%s/><key>StandardErrorPath</key><string>%s/%s.err</string></dict></plist>\n' \
    \$L \$s "\$D" \$r \$( [ \$s = refill ] && echo false || echo true ) "\$D" \$s >\$A/\$L.\$s.plist
  launchctl bootstrap gui/\$(id -u) \$A/\$L.\$s.plist
done
(cd \$S/mock && exec nohup python3 mock_upstream.py 19474 </dev/null >mock.log 2>&1 &)
sleep 3; launchctl print gui/\$(id -u)/\$L.brain | grep -q 'state = running'; launchctl print gui/\$(id -u)/\$L.dial | grep -q 'state = running'
EOF
  check m0 "the Mac's v0.9 join is up under org.veraldar.platrig.* (brain + dialer running); hub's live root untouched" \
    mac_c 'launchctl print gui/$(id -u)/org.veraldar.platrig.brain | grep -q "state = running" && launchctl print gui/$(id -u)/org.veraldar.yggdrasil-root.brain | grep -q "state = running"'
  MACSH >"$STATE/mac-rebind.log" 2>&1 <<EOF
S=\$HOME/.cache/ygg-platrig
export SSL_CERT_FILE=\$S/rig-ca.pem CURL_CA_BUNDLE=\$S/rig-ca.pem XDG_DATA_HOME=\$S/xdg YGG_ROOT_LABEL=org.veraldar.platrig
# macOS's own python3 (3.9, LibreSSL) ignores SSL_CERT_FILE: for this call only, a sitecustomize loads the rig's CA
# into its default context (the real trunk's certificate is public, so the window needs none of this)
mkdir -p \$S/pyrig && printf 'import os, ssl\n_c = ssl.create_default_context\ndef _rig(*a, **k):\n    c = _c(*a, **k)\n    c.load_verify_locations(os.environ["SSL_CERT_FILE"])\n    return c\nssl.create_default_context = _rig\nssl._create_default_https_context = _rig\n' >\$S/pyrig/sitecustomize.py
export PYTHONPATH=\$S/pyrig
curl -fsSL $TRUNK_URL/install/root.sh -o /tmp/platrig-root.sh || { echo "cannot fetch root.sh from the trunk"; exit 9; }
YGG_RELEASES=http://$LAN_IP:$FILES_PORT/releases YGG_TRUNK_PIN='$PIN' bash /tmp/platrig-root.sh --update --major --dir \$S/root </dev/null
echo "root.sh exit \$?"
EOF
  sed 's/\x1b\[[0-9;]*m//g' "$STATE/mac-rebind.log" | tail -25 | sed 's/^/    | /' | tee -a "$LOG"
  check m1 "root.sh --update --major on the Mac: exit 0, 'rebound: root macrb keeps its id and WireGuard address 10.77.0.22', no approval asked" \
    bash -c "grep -q 'root.sh exit 0' '$STATE/mac-rebind.log' && grep -q 'rebound: root macrb keeps its id and WireGuard address 10.77.0.22' '$STATE/mac-rebind.log' && ! grep -qi 'approve' '$STATE/mac-rebind.log'"
  m2() { grep -q "yggdrasil-$V-macos-aarch64.tar.gz" "$STATE/mac-rebind.log" && mac_c 'file -L ~/.cache/ygg-platrig/root/bin/bifrost-net | grep -q "Mach-O 64-bit.*arm64"'; }
  check m2 "the Mac installed the macos-aarch64 archive of v$V (bin/bifrost-net is Mach-O arm64)" m2
  for _ in $(seq 60); do online macrb && break; sleep 1; done
  check m3 "the trunk's /t/roots: macrb online (no device approved it)" online macrb
  check m4 "the Mac's v1 agents run (brain bridge app wg, org.veraldar.platrig.*); the v0.9 dialer + refill booted out, root.v0.json kept; hub's live root still running" \
    mac_c 'L=org.veraldar.platrig; d=gui/$(id -u); for s in brain bridge app wg; do launchctl print $d/$L.$s | grep -q "state = running" || { echo "$s not running"; exit 1; }; done
      ! launchctl print $d/$L.dial >/dev/null 2>&1 && D=~/.cache/ygg-platrig/root && test -f $D/root.v0.json && test -f $D/v0-retired/link-tokens &&
      grep -q "\"state\": *\"up\"" $D/trunk-state.json && launchctl print $d/org.veraldar.yggdrasil-root.brain | grep -q "state = running"'
  check mm "the Mac's brain.env kept its model lines (join.sh keeps them in paragraph 2)" \
    mac_c 'D=~/.cache/ygg-platrig/root; grep -qx YGG_UPSTREAM_BASE_URL=http://127.0.0.1:19474 $D/brain.env && grep -qx YGG_UPSTREAM_MODEL=mock $D/brain.env && grep -qx YGG_UPSTREAM_API_KEY=mock $D/brain.env && grep -qx YGG_MODELS=mock,mock-big $D/brain.env'
  check m5 "the Mac's door answers: its app (node, darwin-arm64) serves / on its own port" \
    mac_c 'p=$(sed -n s/^APP_PORT=//p ~/.cache/ygg-platrig/root/root.conf); c=$(curl -s -o /dev/null -w %{http_code} http://127.0.0.1:$p/); echo app $p $c; case $c in 2*|3*) exit 0;; *) exit 1;; esac'
  check m6 "the Mac's bin/stop boots out every org.veraldar.platrig agent and bin/start loads them back (hub's live root untouched)" \
    mac_c 'D=~/.cache/ygg-platrig/root; L=org.veraldar.platrig; d=gui/$(id -u); sh -n $D/bin/stop && sh -n $D/bin/start && $D/bin/stop && sleep 2 &&
      ! launchctl print $d/$L.brain >/dev/null 2>&1 && ! launchctl print $d/$L.bridge >/dev/null 2>&1 && $D/bin/start && sleep 5 &&
      for s in brain bridge app wg; do launchctl print $d/$L.$s | grep -q "state = running" || { echo "$s not running"; exit 1; }; done &&
      launchctl print $d/org.veraldar.yggdrasil-root.brain | grep -q "state = running"'
  for _ in $(seq 60); do online macrb && break; sleep 1; done
  check m7 "after bin/start: the trunk's /t/roots shows macrb online again" online macrb
fi

# --------------------------------------------------------------------------- the Mac, nohup + the daemon's loop
if [ -n "$MAC" ]; then
  say "3. the Mac ($MAC), nohup: a v0.9 join kept up by the LaunchDaemon's loop (thor-2's layout), then root.sh --update --major"
  RJ=$(base64 -w0 "$K/macnh-root.json") WK=$(cat "$K/macnh-wg.key") WKP=$(cat "$K/macnh-wg.key.pub")
  scp -q "$STATE/vps/tls/cert.pem" "$MAC:/tmp/platnh-cert.pem" && scp -q "$MOCK" "$MAC:/tmp/platnh-mock.py" || exit 2
  MACSH() { ssh -o BatchMode=yes "$MAC" "bash -s"; }
  MACSH >>"$LOG" 2>&1 <<EOF
set -e
N=\$HOME/.cache/ygg-platnh; [ -f \$N/daemon.pid ] && kill \$(cat \$N/daemon.pid) 2>/dev/null || true
pkill -f "\$N/" 2>/dev/null || true; rm -rf \$N; mkdir -p \$N/root/bin \$N/root/data \$N/root/run \$N/root/log \$N/xdg \$N/mock; chmod 700 \$N \$N/root
D=\$N/root; cd \$D
cp \$HOME/.local/share/yggdrasil-root/bin/yggdrasil \$HOME/.local/share/yggdrasil-root/bin/trunk bin/
mv /tmp/platnh-mock.py \$N/mock/mock_upstream.py; cat /etc/ssl/cert.pem /tmp/platnh-cert.pem >\$N/rig-ca.pem; rm -f /tmp/platnh-cert.pem
echo '$RJ' | base64 -d >root.json; printf '%s\n' '$WK' >wg.key; printf '%s\n' '$WKP' >wg.key.pub; chmod 600 root.json wg.key
printf '# yggdrasil-root — written by join.sh; re-runs read it (pass an option to change a value)\nHUB=$TRUNK_URL\nNAME=macnh\nBRAIN_PORT=4490\nPEER_PORT=4491\nPROJECT_DIR=%s\nCACERT=\nSUPERVISOR=nohup\n' "\$N" >root.conf
printf '# yggdrasil-root brain — written by join.sh on every run. The upstream lines (and any other\n# YGG_* you add) are kept; the lines below the blank line come from the join and are rewritten.\n# After editing: re-run join.sh (or restart the brain service).\n\nYGG_UPSTREAM_BASE_URL=http://127.0.0.1:19475\nYGG_UPSTREAM_STYLE=anthropic\nYGG_UPSTREAM_MODEL=mock\nYGG_UPSTREAM_API_KEY=mock\nYGG_MODELS=mock,mock-big\n\nYGG_LISTEN=127.0.0.1:4490\nYGG_DATA_DIR=%s/data\nYGG_PROJECT_DIR=%s\nYGG_ROOT_NAME=macnh\nYGG_HOME_ROOT=hubp\nYGG_PEERS=hubp=http://127.0.0.1:4491/_root/hubp\nYGG_PEER_TOKEN=$TOK\n' "\$D" "\$N" >brain.env
chmod 600 root.conf brain.env; printf 'tok1\ntok2\n' >link-tokens; chmod 600 link-tokens
printf '[wg]\nkey_file = "%s/wg.key"\nudp = "127.0.0.1:4491"\nrelay = "127.0.0.1:4490"\nhttp = "127.0.0.1:4491"\nbrain = "http://127.0.0.1:4490"\naddress = "10.77.0.23/24"\n\n[[wg.peer]]\nid = "local"\npublic_key = "$HUB_WG_PUB"\nip = "10.77.0.1"\n' "\$D" >wg.toml
printf '#!/bin/sh\nwhile IFS= read -r l || [ -n "\$l" ]; do case \$l in ""|"#"*) ;; *=*) export "\$l" ;; esac; done < %s/brain.env\ncd %s\nexec %s/bin/yggdrasil\n' "\$D" "\$N" "\$D" >bin/run-brain
printf '#!/bin/sh\nexec %s/bin/trunk wg -c %s/wg.toml\n' "\$D" "\$D" >bin/run-wg
printf '#!/bin/sh\n# the rig v0 dialer: never dials\nexec sleep 100000\n' >bin/run-dialer
printf '# v0.9 dialer (rig copy)\n' >bin/root-dial.py; printf '# v0.9 rootjoin (rig copy)\n' >bin/rootjoin.py
# join.sh's nohup supervisor, as v0.9 writes it: the pid in run/supervise.pid, one restart loop per piece
cat >bin/supervise <<SUP
#!/bin/sh
echo \\\$\\\$ > '\$D/run/supervise.pid'
pids=
loop() { name=\\\$1; shift
  ( child=; trap '[ -n "\\\$child" ] && kill "\\\$child" 2>/dev/null; exit 0' TERM INT HUP
    while :; do "\\\$@" >>'\$D/log/'\\\$name.log 2>&1 & child=\\\$!; wait "\\\$child"; sleep 5 & child=\\\$!; wait "\\\$child"; done ) &
  pids="\\\$pids \\\$!"; }
loop brain '\$D/bin/run-brain'
loop wg '\$D/bin/run-wg'
loop dial '\$D/bin/run-dialer'
trap 'kill \\\$pids 2>/dev/null; rm -f "\$D/run/supervise.pid"; exit 0' TERM INT HUP
wait
SUP
chmod 755 bin/run-* bin/supervise
(cd \$N/mock && exec nohup python3 mock_upstream.py 19475 </dev/null >mock.log 2>&1 &)
# the LaunchDaemon's ProgramArguments, verbatim but for D; the outer loop is KeepAlive + ThrottleInterval 10
DCMD='D='\$D'; while :; do p=\$(cat "\$D/run/supervise.pid" 2>/dev/null); if [ -n "\$p" ] && kill -0 "\$p" 2>/dev/null; then sleep 30; elif [ -x "\$D/bin/supervise" ]; then exec "\$D/bin/supervise"; else sleep 30; fi; done'
printf '%s\n' "\$DCMD" >\$N/daemon-cmd.sh
nohup /bin/sh -c "while :; do /bin/sh \$N/daemon-cmd.sh; sleep 10; done" </dev/null >\$N/daemon.log 2>&1 &
echo \$! >\$N/daemon.pid
sleep 4; p=\$(cat \$D/run/supervise.pid); kill -0 \$p
EOF
  nh_c() { mac_c "N=\$HOME/.cache/ygg-platnh; D=\$N/root; $1"; }
  nh_sup() { # the live supervisors of this root, by ps (the same scan root.sh does where there is no /proc)
    echo "ps -axo pid=,ppid=,stat=,command= | awk -v b=\"\$D/bin\" '{ cmd = \$0; sub(/^ *[0-9]+ +[0-9]+ +[^ ]+ /, \"\", cmd); pid[\$1] = \$2; st[\$1] = \$3; hit[\$1] = index(cmd, b \"/supervise\") > 0 } END { for (p in hit) if (hit[p] && st[p] !~ /^Z/ && !hit[pid[p]]) print p }'"; }
  check n0 "the Mac's v0.9 nohup join is up: the daemon's loop started join.sh's supervisor (pid in run/supervise.pid), brain answers" \
    nh_c 'p=$(cat $D/run/supervise.pid); kill -0 $p && ps -p $p -o command= | grep -q "$D/bin/supervise" && sleep 3 && curl -fsS -m 5 -o /dev/null http://127.0.0.1:4490/root'
  MACSH >"$STATE/macnh-rebind.log" 2>&1 <<EOF
N=\$HOME/.cache/ygg-platnh
export SSL_CERT_FILE=\$N/rig-ca.pem CURL_CA_BUNDLE=\$N/rig-ca.pem XDG_DATA_HOME=\$N/xdg YGG_SUPERVISOR=nohup YGG_ROOT_LABEL=org.veraldar.platnh
mkdir -p \$N/pyrig && printf 'import os, ssl\n_c = ssl.create_default_context\ndef _rig(*a, **k):\n    c = _c(*a, **k)\n    c.load_verify_locations(os.environ["SSL_CERT_FILE"])\n    return c\nssl.create_default_context = _rig\nssl._create_default_https_context = _rig\n' >\$N/pyrig/sitecustomize.py
export PYTHONPATH=\$N/pyrig
curl -fsSL $TRUNK_URL/install/root.sh -o /tmp/platnh-root.sh || { echo "cannot fetch root.sh from the trunk"; exit 9; }
YGG_RELEASES=http://$LAN_IP:$FILES_PORT/releases YGG_TRUNK_PIN='$PIN' bash /tmp/platnh-root.sh --update --major --dir \$N/root </dev/null
echo "root.sh exit \$?"
EOF
  sed 's/\x1b\[[0-9;]*m//g' "$STATE/macnh-rebind.log" | tail -20 | sed 's/^/    | /' | tee -a "$LOG"
  check n1 "root.sh --update --major (nohup) on the Mac: exit 0, 'rebound: root macnh keeps its id and WireGuard address 10.77.0.23', no bash errors" \
    bash -c "grep -q 'root.sh exit 0' '$STATE/macnh-rebind.log' && grep -q 'rebound: root macnh keeps its id and WireGuard address 10.77.0.23' '$STATE/macnh-rebind.log' && ! grep -qiE 'approve|syntax error' '$STATE/macnh-rebind.log'"
  for _ in $(seq 60); do online macnh && break; sleep 1; done
  check n2 "the trunk's /t/roots: macnh online" online macnh
  check n3 "exactly one supervisor of this root, v1's bin/supervise, named by run/supervise.pid; bridge + app run; the v0.9 dialer gone; no launchd agent written" \
    nh_c "s=\$($(nh_sup)); echo \"supervisors: \$s\"; [ \$(printf '%s\n' \$s | grep -c .) = 1 ] && [ \"\$s\" = \"\$(cat \$D/run/supervise.pid)\" ] &&
      grep -q 'loop bridge' \$D/bin/supervise && pgrep -f \"\$D/bin/bifrost-net bridge\" >/dev/null && pgrep -f \"\$D/app/server.mjs\" >/dev/null &&
      ! pgrep -f \"\$D/bin/run-dialer\" >/dev/null && test -f \$D/v0-retired/link-tokens && grep -q '^SUPERVISOR=nohup' \$D/root.conf &&
      ! ls \$HOME/Library/LaunchAgents/org.veraldar.platnh.* >/dev/null 2>&1"
  check nm "the nohup Mac's brain.env kept its model lines (join.sh keeps them in paragraph 2)" \
    nh_c "grep -qx YGG_UPSTREAM_BASE_URL=http://127.0.0.1:19475 \$D/brain.env && grep -qx YGG_UPSTREAM_MODEL=mock \$D/brain.env && grep -qx YGG_UPSTREAM_API_KEY=mock \$D/brain.env && grep -qx YGG_MODELS=mock,mock-big \$D/brain.env"
  check n4 "a 'reboot': the supervisor is killed; the daemon's loop alone starts v1's bin/supervise again (one supervisor, new pid)" \
    nh_c "old=\$(cat \$D/run/supervise.pid); kill -TERM \$old; for i in \$(seq 60); do sleep 1; n=\$(cat \$D/run/supervise.pid 2>/dev/null); [ -n \"\$n\" ] && [ \"\$n\" != \"\$old\" ] && kill -0 \$n 2>/dev/null && break; done
      sleep 3; s=\$($(nh_sup)); echo \"old \$old new \$n supervisors: \$s\"; [ \"\$s\" = \"\$n\" ] && [ \"\$n\" != \"\$old\" ]"
  for _ in $(seq 60); do online macnh && break; sleep 1; done
  check n5 "after the daemon's restart: macnh online again" online macnh
fi

echo "PLAT-REBIND: $PASS passed, $FAIL failed · $STATE" | tee -a "$LOG"
[ $FAIL = 0 ]

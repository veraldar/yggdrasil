#!/usr/bin/env bash
# sim/trunk-private-name-unit.sh — trunk.sh warns, loudly, when a stand-alone trunk's name is a private address:
# Chromium never dials a remote ICE-TCP candidate on a non-public address below port 1024 (sim/ice-port-rule/run.sh
# measured it on Chromium 153, 12-03), and computers send phones to <trunk name>:443 — so phones in Chrome could
# never open their direct channel. Docker-free: the shipped trunk.sh's own private_ip() and its closing-block warning
# are cut out and run (nothing is installed).
#   sim/trunk-private-name-unit.sh [TRUNK_SH]      default: trunk/install/trunk.sh of this checkout
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
T=${1:-$ROOT/trunk/install/trunk.sh}
fail=0
ok() { echo "ok   $1"; }
bad() { echo "FAIL $1"; fail=$((fail + 1)); }

FN=$(sed -n '/^private_ip() {/,/^}/p' "$T")
BLOCK=$(sed -n '/^# a stand-alone trunk on a private address/,/^if \[ \$CERT_RC != 0 \]; then/p' "$T" | sed '$d')
if [ -z "$FN" ] || [ -z "$BLOCK" ]; then
  bad "trunk.sh has no private_ip() / no stand-alone private-address warning ($T)"
  echo "trunk-private-name-unit: $fail failed"; exit 1
fi
eval "$FN"

# measured by sim/ice-port-rule/run.sh (Chromium 153.0.8010.12): refused on :443 …
for a in 10.20.0.5 192.168.77.5 100.64.0.5 169.254.10.5 fd00::5; do
  if private_ip "$a"; then ok "private: $a (Chromium refused it on :443)"; else bad "private_ip $a → public, but Chromium refused it on :443"; fi
done
# … and dialled on :443
for a in 203.0.113.5 45.67.89.10 2a01:4f8::5; do
  if private_ip "$a"; then bad "private_ip $a → private, but Chromium dialled it on :443"; else ok "public: $a (Chromium dialled it on :443)"; fi
done
# the ranges' edges and the other non-public kinds
for a in 172.16.0.1 172.31.250.10 192.168.0.1 100.127.255.255 127.0.0.1 ::1 fe80::1 FD12::1 fc00::1 ::ffff:10.0.0.1; do
  if private_ip "$a"; then ok "private: $a"; else bad "private_ip $a → public"; fi
done
for a in 172.15.255.255 172.32.0.1 192.169.0.1 100.63.255.255 100.128.0.1 8.8.8.8 ::ffff:8.8.8.8 not-an-ip ''; do
  if private_ip "$a"; then bad "private_ip '$a' → private"; else ok "not private: '$a'"; fi
done

# the closing block, as trunk.sh runs it (warn → stderr, line → a rule)
run_block() { # BEHIND IS_IP NAME → its output (stdout+stderr)
  ( BEHIND=$1 IS_IP=$2 NAME=$3
    warn() { printf '!!  %s\n' "$*" >&2; }; line() { echo ----; }
    eval "$BLOCK" ) 2>&1
}
o=$(run_block 0 1 10.20.0.5)
case $o in *"phones in Chrome will NOT open the direct channel: 10.20.0.5 is a private address here (10.20.0.5)"*"What works:"*"public address"*)
  ok "stand-alone on 10.20.0.5: the loud warning, the reason (Chrome refuses ICE over TCP to a private address below 1024) and what works" ;;
  *) bad "stand-alone on 10.20.0.5: no warning — got: $o" ;; esac
case $o in *"refuses ICE over TCP"*"below 1024"*) ok "it says why" ;; *) bad "the reason is missing: $o" ;; esac
o=$(run_block 0 0 localhost)
case $o in *"phones in Chrome will NOT open the direct channel: localhost is a private address here ("*127.0.0.1*) ok "a NAME that resolves (getent) to a private address: warned (localhost → $(printf '%s' "$o" | sed -n 's/.*here (\([^)]*\)).*/\1/p' | head -1))" ;;
  *) bad "localhost: no warning — got: $o" ;; esac
o=$(run_block 0 1 203.0.113.5)
[ -z "$o" ] && ok "stand-alone on a public address: nothing said" || bad "a public address got a warning: $o"
o=$(run_block 1 1 10.20.0.5)
[ -z "$o" ] && ok "behind a proxy: this warning stays out (the PHONES block there is about the router)" || bad "behind a proxy got it: $o"

echo "trunk-private-name-unit: $fail failed"
exit $((fail > 0))

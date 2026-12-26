#!/usr/bin/env bash
# vps-bbr.sh — the VPS sends with BBR instead of CUBIC.
# Why (12-26): every byte to home rides one TCP connection (phone requests and the roots' WireGuard
# frames). With 5 % loss on that path CUBIC carries ~300 KB/s, about what the roots alone send, so
# the phone's requests timed out; BBR does not read loss as congestion. Sets one sysctl (kept over
# reboots); nothing restarts. Connections opened from now on use it, older ones at their next redial.
#
#   VPS_HOST=veraldar trunk/deploy/vps-bbr.sh         set it
#   VPS_HOST=veraldar trunk/deploy/vps-bbr.sh back    back to cubic
set -euo pipefail
VPS=${VPS_HOST:-veraldar}
run() { ssh -o BatchMode=yes "$VPS" "$@"; }

if [ "${1:-}" = back ]; then
  run 'sudo rm -f /etc/sysctl.d/90-yggdrasil-bbr.conf /etc/modules-load.d/yggdrasil-bbr.conf
    echo cubic | sudo tee /proc/sys/net/ipv4/tcp_congestion_control'
  exit 0
fi
run 'set -e
  sudo /usr/sbin/modprobe tcp_bbr
  echo tcp_bbr | sudo tee /etc/modules-load.d/yggdrasil-bbr.conf >/dev/null
  echo "net.ipv4.tcp_congestion_control = bbr" | sudo tee /etc/sysctl.d/90-yggdrasil-bbr.conf >/dev/null
  echo bbr | sudo tee /proc/sys/net/ipv4/tcp_congestion_control >/dev/null
  echo "now: $(cat /proc/sys/net/ipv4/tcp_congestion_control)"'

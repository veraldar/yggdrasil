#!/usr/bin/env bash
# build.sh — the walk's images (once; the walk refuses to start without them): ow-server:12, ow-home:12, ow-phone:1
set -euo pipefail
cd "$(dirname "$0")"
CADDY=${CADDY_VERSION:-2.11.9}
C=${WALK_HOME:-$HOME/.cache/onboarding-walk}/caddy/$CADDY
if [ ! -x "$C/caddy" ]; then
  mkdir -p "$C" && gh release download "v$CADDY" -R caddyserver/caddy -D "$C" --clobber \
    -p "caddy_${CADDY}_linux_amd64.tar.gz" -p "caddy_${CADDY}_checksums.txt"
  (cd "$C" && grep "caddy_${CADDY}_linux_amd64.tar.gz" "caddy_${CADDY}_checksums.txt" | sha512sum -c --quiet -) || { echo "caddy checksum!"; exit 1; }
  tar -xzf "$C/caddy_${CADDY}_linux_amd64.tar.gz" -C "$C" caddy
fi
cp "$C/caddy" ./caddy
trap 'rm -f ./caddy' EXIT
docker build -q -t ow-server:12 -f server.Dockerfile . >/dev/null
docker build -q -t ow-home:12 -f home.Dockerfile . >/dev/null
docker build -q -t ow-phone:1 -f phone.Dockerfile . >/dev/null
echo "built: ow-server:12 (caddy $CADDY) ow-home:12 ow-phone:1"

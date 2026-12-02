#!/usr/bin/env bash
# root-box.sh — a throwaway Debian 12 "home computer" (docker, on omarchy) for the VPS proof.
#   root-box.sh up NAME                   debian:12 + curl/ssh-keygen/libopus/python3, user ana, a mock model on :18397
#   root-box.sh install NAME TAG [ARGS…]  as ana, detached in the container: curl -fsSL $TRUNK/install/root.sh |
#                                         bash -s -- --upstream-env ~/model.env ARGS…  → ~/TAG.log, exit code → ~/TAG.rc
#   root-box.sh sh NAME CMD               a command as ana
#   root-box.sh down NAME                 remove the container (by its exact name)
set -u
REPO=$(cd "$(dirname "$0")/.." && pwd)
TRUNK=${TRUNK:-https://ljoolq.veraldar.org}
cmd=$1 name=$2; shift 2
case $name in fixports-*) ;; *) echo "names start with fixports-"; exit 64 ;; esac
case $cmd in
  up)
    docker run -d --name "$name" --hostname "${name#fixports-}" debian:12 sleep infinity >/dev/null || exit 1
    docker exec "$name" bash -c 'apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
      curl ca-certificates openssh-client libopus0 python3 iproute2 procps >/dev/null && useradd -m -s /bin/bash ana' || exit 1
    docker cp "$REPO/root/mock/mock_upstream.py" "$name:/opt/mock_upstream.py" >/dev/null
    docker exec -u ana "$name" bash -c 'cd ~ && (setsid nohup python3 /opt/mock_upstream.py 18397 >mock.log 2>&1 &) &&
      printf "YGG_UPSTREAM_BASE_URL=http://127.0.0.1:18397\nYGG_UPSTREAM_STYLE=anthropic\nYGG_UPSTREAM_API_KEY=mock\nYGG_UPSTREAM_MODEL=mock\n" >~/model.env'
    echo "up: $name (debian $(docker exec "$name" cat /etc/debian_version), glibc $(docker exec "$name" ldd --version | head -1 | grep -o '[0-9.]*$'))"
    ;;
  install)
    tag=$1; shift
    docker exec -d -u ana "$name" bash -c "cd ~ && rm -f ~/$tag.rc && { curl -fsSL $TRUNK/install/root.sh | bash -s -- --upstream-env ~/model.env $*; } >~/$tag.log 2>&1 </dev/null; echo \$? >~/$tag.rc"
    echo "install started in $name: curl -fsSL $TRUNK/install/root.sh | bash -s -- --upstream-env ~/model.env $* (→ ~/$tag.log)"
    ;;
  sh) docker exec -u ana "$name" bash -c "$*" ;;
  down) docker rm -f "$name" >/dev/null && echo "removed $name" ;;
  *) echo "up|install|sh|down"; exit 64 ;;
esac

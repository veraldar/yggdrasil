#!/usr/bin/env bash
# speech-limit-e2e.sh — `hub-units.sh speech-up` on a compose project of its own (memlim-speaches-1, port 18991; never the
# live one): the container's systemd unit shows the limit, what goes over it is killed inside it, and the speech server
# itself, when it is the one killed, is started again by docker. (R1227-7)  needs docker + the image. ~40 s
set -uo pipefail
HERE=$(cd "$(dirname "$(readlink -f "$0")")" && pwd); ROOT=$(cd "$HERE/../.." && pwd)
C=memlim-speaches-1 PORT=18991
docker image inspect ghcr.io/speaches-ai/speaches:latest-cpu >/dev/null 2>&1 || { echo "SKIP: no speaches image"; exit 0; }
T=$(mktemp -d); mkdir -p "$T/tree/scripts" "$T/tree/trunk/deploy"
cp "$ROOT/scripts/hub-units.sh" "$T/tree/scripts/"
sed "s/127.0.0.1:8000:8000/127.0.0.1:$PORT:8000/" "${COMPOSE:-$ROOT/trunk/deploy/docker-compose.yml}" >"$T/tree/trunk/deploy/docker-compose.yml"; : >"$T/tree/trunk/deploy/.env"
trap 'docker compose -p memlim -f "$T/tree/trunk/deploy/docker-compose.yml" down -v >/dev/null 2>&1; rm -rf "$T"' EXIT
bad=0; t() { if [ "$2" = 0 ]; then echo "PASS $1"; else bad=$((bad + 1)); echo "FAIL $1${3:+  [$3]}"; fi; }
HUB_SPEECH=$C bash "$T/tree/scripts/hub-units.sh" speech-up >"$T/out" 2>&1; rc=$?
t "speech-up starts it and it answers" $rc "$(tail -n 2 "$T/out")"
tail -n 1 "$T/out"
scope=docker-$(docker inspect -f '{{.Id}}' $C).scope
v=$(systemctl show "$scope" -p MemoryMax,MemorySwapMax | sort | tr '\n' ' ')
[ "$v" = "MemoryMax=4294967296 MemorySwapMax=1073741824 " ]; t "its systemd unit shows 4G + 1G swap" $? "$v"
cg=/sys/fs/cgroup/system.slice/$scope
hog='b=[]
for i in range(8000): b.append(b"x"*(1<<20))'
# a small limit for the rest: the kernel's part is the same, the machine is spared 5 GB
docker update --memory 700m --memory-swap 800m $C >/dev/null
docker exec $C python3 -c "$hog"; rc=$?
[ $rc = 137 ]; t "what goes over the limit is killed" $? "exit $rc"
[ "$(cat "$cg/memory.peak")" -le 4294967296 ] && [ "$(cat "$cg/memory.current")" -le 734003200 ] && [ "$(cat "$cg/memory.swap.current")" -le 104857600 ]; t "memory and swap held at the limit" $? "$(cat "$cg/memory.current" "$cg/memory.swap.current" | tr '\n' ' ')"
curl -sf -m 5 "127.0.0.1:$PORT/health" >/dev/null; t "the server still answers" $?
# now the server is the one to go (it is the process that grows, live)
n=$(docker inspect -f '{{.RestartCount}}' $C)
docker exec $C sh -c 'echo 1000 >/proc/1/oom_score_adj'
docker exec $C python3 -c "$hog" >/dev/null 2>&1
for _ in $(seq 60); do sleep 0.5; [ "$(docker inspect -f '{{.RestartCount}}' $C)" -gt "$n" ] && curl -sf -m 2 "127.0.0.1:$PORT/health" >/dev/null && break; done
[ "$(docker inspect -f '{{.RestartCount}}' $C)" -gt "$n" ] && curl -sf -m 2 "127.0.0.1:$PORT/health" >/dev/null; t "the server over the limit: killed, started again, answers" $? "restarts $(docker inspect -f '{{.RestartCount}}' $C)"
[ $bad = 0 ] && echo "speech-limit: GREEN" || { echo "speech-limit: RED ($bad)"; exit 1; }

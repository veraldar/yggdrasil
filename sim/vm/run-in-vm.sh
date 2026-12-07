#!/usr/bin/env bash
# run-in-vm.sh — run a rig inside a throwaway KVM guest that boots THIS host's kernel and sees THIS
# host's whole filesystem read-only (9p) under a RAM overlay. Same binaries, same paths, same kernel —
# but a kernel lockup, a memory runaway or a runaway relay only ever takes down the guest.
#
# Why (2026-12-07): omarchy froze solid (17:31:15 → power cycle 18:19) at the moment the pinstall rig
# (sim/trunk-rtc-e2e.sh --scenario pinstall) entered its step V3; the integrator then banned the rig on
# this machine ("a VM/twin host only"). 60+ runs of the same rig in this guest, on the same kernel,
# never touched the guest kernel — but this is where such rigs belong until the freeze is understood.
#
#   sim/vm/run-in-vm.sh OUT -- COMMAND [ARGS…]
#       OUT      a directory on the host: the guest's /vmout (writable), with console.log (the guest
#                kernel's own console: lockup / RCU stall / OOM traces land here even if userspace
#                dies), dmesg.log, stats.log (1 s heartbeat: load, memory, biggest processes), cmd.log
#                (COMMAND's output) and exit (its status).
#       COMMAND  runs as you (same uid, HOME, a clean env with PATH) in the directory you call from.
#   VM_CPUS (8) VM_MEM (12G) VM_TMP (8g: the guest's /tmp, RAM) VM_KEEP=1 (do not stop the guest at the end)
#
# Needs: docker (the image below carries qemu-system-x86_64 + busybox), /dev/kvm. No sudo.
# The guest has no network to the outside: self-contained rigs (namespaces, loopback) only.
set -euo pipefail

OUT=${1:?usage: run-in-vm.sh OUT -- COMMAND [ARGS…]}
shift
[ "${1:-}" = "--" ] && shift
[ $# -gt 0 ] || { echo "usage: run-in-vm.sh OUT -- COMMAND [ARGS…]" >&2; exit 64; }
[ -w /dev/kvm ] || { echo "no writable /dev/kvm" >&2; exit 2; }
command -v docker >/dev/null || { echo "docker missing" >&2; exit 2; }

HERE=$(cd "$(dirname "$0")" && pwd)
KVER=$(uname -r)
KERNEL=/usr/lib/modules/$KVER/vmlinuz
[ -r "$KERNEL" ] || { echo "no kernel image at $KERNEL" >&2; exit 2; }
IMAGE=ygg-vm-runner:1
NAME=ygg-vm-$$
CPUS=${VM_CPUS:-8} MEM=${VM_MEM:-12G} TMPSZ=${VM_TMP:-8g}

mkdir -p "$OUT"
OUT=$(cd "$OUT" && pwd)
docker image inspect "$IMAGE" >/dev/null 2>&1 ||
  printf 'FROM alpine:latest\nRUN apk add --no-cache qemu-system-x86_64 busybox-static zstd cpio\n' |
  docker build -q -t "$IMAGE" - >/dev/null

# ---- the boot image: busybox + the five modules a 9p root and its overlay need --------------------
cat >"$OUT/init" <<'EOF'
#!/bin/busybox sh
/bin/busybox mkdir -p /proc /sys /dev /r /u /new
/bin/busybox --install -s /bin
mount -t proc proc /proc; mount -t sysfs sys /sys; mount -t devtmpfs dev /dev
for m in netfs 9pnet 9pnet_virtio 9p overlay; do insmod /m/$m.ko 2>/dev/null; done
mount -t 9p hostroot /r -o trans=virtio,version=9p2000.L,msize=262144,cache=loose,ro || { echo "vm: no host root"; poweroff -f; }
mount -t tmpfs -o size=6g tmpfs /u && mkdir -p /u/upper /u/work
mount -t overlay overlay -o lowerdir=/r,upperdir=/u/upper,workdir=/u/work /new || { echo "vm: no overlay"; poweroff -f; }
mkdir -p /new/vmout && mount -t 9p vmout /new/vmout -o trans=virtio,version=9p2000.L,msize=262144
umount /proc /sys /dev 2>/dev/null
exec switch_root /new /bin/bash /vmout/guest.sh
EOF
docker run --rm -v "/lib/modules/$KVER:/k:ro" -v "$OUT:/o" "$IMAGE" sh -c '
  set -e; d=/tmp/ir; mkdir -p $d/bin $d/m; cp /bin/busybox.static $d/bin/busybox
  for f in fs/netfs/netfs net/9p/9pnet net/9p/9pnet_virtio fs/9p/9p fs/overlayfs/overlay; do
    zstd -dq -o $d/m/$(basename $f).ko /k/kernel/$f.ko.zst; done
  cp /o/init $d/init; chmod +x $d/init; cd $d && find . | cpio -o -H newc 2>/dev/null | gzip > /o/initramfs.gz
  chown '"$(id -u):$(id -g)"' /o/initramfs.gz'

# ---- what the guest runs: mounts, a heartbeat, then COMMAND as you ---------------------------------
printf '%q ' "$@" >"$OUT/cmd"
cat >"$OUT/guest.sh" <<EOF
#!/bin/bash
export PATH=/usr/local/sbin:/usr/local/bin:/usr/bin:/bin:/usr/sbin
mount -t proc proc /proc; mount -t sysfs sys /sys; mount -t devtmpfs dev /dev
mkdir -p /dev/pts /dev/shm; mount -t devpts devpts /dev/pts; mount -t tmpfs tmpfs /dev/shm
mount -t tmpfs -o size=$TMPSZ,mode=1777 tmpfs /tmp; mount -t tmpfs tmpfs /run; mount -t cgroup2 cgroup2 /sys/fs/cgroup
hostname vmrig; ip link set lo up
echo "vm: up \$(uname -r), \$(nproc) cpus, \$(grep MemTotal /proc/meminfo | tr -s ' ')" > /vmout/guest.log
dmesg -w > /vmout/dmesg.log 2>&1 &
( while true; do
    echo "== \$(date +%T.%3N) load \$(cut -d' ' -f1-3 /proc/loadavg) \$(grep -E '^(MemAvailable|Shmem):' /proc/meminfo | tr -s ' ' | tr '\n' ' ')"
    echo "   top: \$(ps -eo rss=,pcpu=,comm= --sort=-rss | head -5 | awk '{printf "%s %dM %s%%; ", \$3, \$1/1024, \$2}')"
    sleep 1
  done ) > /vmout/stats.log 2>&1 &
cd $(printf %q "$PWD") 2>/dev/null || cd /
setpriv --reuid=$(id -u) --regid=$(id -g) --init-groups env -i HOME=$(printf %q "$HOME") USER=$(id -un) LOGNAME=$(id -un) \
  PATH=$(printf %q "$PATH") TERM=dumb bash -c "\$(cat /vmout/cmd)" > /vmout/cmd.log 2>&1
echo \$? > /vmout/exit
echo "vm: command done rc=\$(cat /vmout/exit)" >> /vmout/guest.log
sync
# PID 1 must outlive the power-off (its exit panics the guest: "Attempted to kill init"), and once
# it starts the shared root is gone (no /usr/bin/sleep): wait with a builtin on a fifo opened before
mkfifo /run/hold && exec 3<>/run/hold
[ "${VM_KEEP:-0}" = 1 ] || echo o > /proc/sysrq-trigger
while :; do read -r -t 60 -u 3 _ || :; done
EOF
chmod +x "$OUT/guest.sh"
rm -f "$OUT/exit"

echo "vm: booting $KVER ($CPUS cpus, $MEM) — logs in $OUT"
docker run -d --name "$NAME" --device /dev/kvm -v /:/host:ro -v "$OUT:/out" "$IMAGE" \
  qemu-system-x86_64 -enable-kvm -cpu host -smp "$CPUS" -m "$MEM" -display none -no-reboot \
  -kernel "/host$KERNEL" -initrd /out/initramfs.gz \
  -append "console=ttyS0 loglevel=6 panic=0 nmi_watchdog=1 rcupdate.rcu_cpu_stall_timeout=30" \
  -virtfs local,path=/host,mount_tag=hostroot,security_model=none,readonly=on \
  -virtfs local,path=/out,mount_tag=vmout,security_model=none \
  -serial file:/out/console.log -monitor none >/dev/null
trap 'docker rm -f "$NAME" >/dev/null 2>&1 || true' EXIT INT TERM
while docker ps -q --filter "name=^$NAME\$" | grep -q .; do
  [ -f "$OUT/exit" ] && [ "${VM_KEEP:-0}" != 1 ] && { sleep 3; break; }
  sleep 2
done
grep -E "soft lockup|hard LOCKUP|rcu: INFO|detected stalls|blocked for more than|Out of memory|Call Trace" "$OUT/console.log" |
  grep -v "Command line" >/dev/null &&
  echo "vm: the GUEST KERNEL complained — see $OUT/console.log" >&2
[ -f "$OUT/exit" ] || { echo "vm: the guest ended without the command finishing — see $OUT/console.log" >&2; exit 3; }
echo "vm: done, exit $(cat "$OUT/exit") — output in $OUT/cmd.log"
exit "$(cat "$OUT/exit")"

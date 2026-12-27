#!/usr/bin/env bash
# squeeze-vm.sh [OLD] — who dies when memory runs out? (R1227-7/8/9) A throwaway VM: this host's kernel, systemd,
# systemd-oomd and desktop oomd rules over a read-only view of its files; 1 GB of memory, 256 MB of swap. In it: the hub's unit files as
# scripts/hub-units.sh writes them, before (OLD: a commit, default the merge base with tree-next) and now, under one same
# squeeze, plus a heavy job and a session's command that eats the brain's limit. The old arms must lose the brain:
# if they do not, the squeeze proves nothing and the run is red.
#   needs docker, no sudo, ~1.5 GB; a minute or two with /dev/kvm, some minutes without. SQUEEZE_ARMS=13 runs only those arms.
#   State: SQUEEZE_OUT (default ~/.cache/oom-squeeze/<time>). exit 0 = green
set -euo pipefail
[ -n "${YGG_HEAVY:-}" ] || exec "$(dirname "$(readlink -f "$0")")/../../scripts/heavy.sh" -n "${0##*/}" bash "$0" "$@" # alone, in a memory limit
HERE=$(cd "$(dirname "$(readlink -f "$0")")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
OLD=${1:-$(git -C "$ROOT" merge-base HEAD tree-next)}
OUT=${SQUEEZE_OUT:-$HOME/.cache/oom-squeeze/$(date +%Y%m%d-%H%M%S)}
IMAGE=ygg-vm-runner:1 NAME=ygg-squeeze-$$ KVER=$(uname -r)
# without access to /dev/kvm the guest is emulated: the same run, only slower
if [ -w /dev/kvm ]; then ACCEL=(-enable-kvm -cpu host) DEV=(--device /dev/kvm); else ACCEL=(-accel tcg,thread=multi -cpu max) DEV=(); fi
mkdir -p "$OUT"
git -C "$ROOT" show "$OLD:scripts/hub-units.sh" >"$OUT/hub-units.old"
cp "$ROOT/scripts/hub-units.sh" "$OUT/hub-units.new"
! grep -q '^Slice=\$P.slice' "$OUT/hub-units.old" || { echo "OLD ($OLD) already has the slice: name a commit from before it" >&2; exit 2; }
cp "$ROOT/scripts/heavy.sh" "$HERE/guest.sh" "$HERE/stub.py" "$HERE/squeeze.py" "$OUT/"
echo "${SQUEEZE_ARMS:-1234}" >"$OUT/arms"
docker image inspect "$IMAGE" >/dev/null 2>&1 ||
  printf 'FROM alpine:latest\nRUN apk add --no-cache qemu-system-x86_64 busybox-static zstd cpio\n' | docker build -q -t "$IMAGE" - >/dev/null

# the boot image: this host's root over 9p under a RAM overlay, without its services, then its own systemd
cat >"$OUT/init" <<EOF
#!/bin/busybox sh
/bin/busybox mkdir -p /proc /sys /dev /r /u /new
/bin/busybox --install -s /bin
mount -t proc proc /proc; mount -t sysfs sys /sys; mount -t devtmpfs dev /dev
for m in netfs 9pnet 9pnet_virtio 9p overlay; do insmod /m/\$m.ko 2>/dev/null; done
mount -t 9p hostroot /r -o trans=virtio,version=9p2000.L,msize=262144,cache=loose,ro || { echo "vm: no host root"; poweroff -f; }
mount -t tmpfs -o size=300m tmpfs /u && mkdir -p /u/upper /u/work
mount -t overlay overlay -o lowerdir=/r,upperdir=/u/upper,workdir=/u/work /new || { echo "vm: no overlay"; poweroff -f; }
mount -t tmpfs tmpfs /new/home; mkdir -p "/new$HOME" /new/vmout; chown $(id -u):$(id -g) "/new$HOME"
mount -t 9p vmout /new/vmout -o trans=virtio,version=9p2000.L,msize=262144
: >/new/etc/fstab
E=/new/etc/systemd
rm -rf \$E/system/*.wants \$E/system/*.requires \$E/user/*.wants /new/usr/lib/systemd/user/*.wants
# the desktop reserves 768 MB of the login for its compositor (session.slice). The guest has none, and is so small that the
# reserve would keep the stand-in brain out of swap for good: no reserve here
for d in user.slice user-.slice user@.service; do
  mkdir -p \$E/system/\$d.d; printf '[%s]\\nMemoryLow=0\\n' "\$([ \$d = user@.service ] && echo Service || echo Slice)" >\$E/system/\$d.d/zz-guest.conf
done
for s in omarchy-high-memory omarchy-shutdown-splash systemd-userdbd; do ln -sf /dev/null \$E/system/\$s.service; done
printf '[Unit]\nRequires=basic.target\nAfter=basic.target\nWants=dbus.socket systemd-logind.service systemd-oomd.service rig.service\nAllowIsolate=yes\n' >\$E/system/rig.target
printf '[Unit]\nAfter=basic.target systemd-logind.service systemd-oomd.service\n[Service]\nType=oneshot\nExecStartPre=/usr/bin/mkswap -q /dev/vda\nExecStartPre=/usr/bin/swapon /dev/vda\nExecStart=/bin/bash /vmout/guest.sh\nExecStopPost=/bin/sh -c "journalctl -b --no-pager >/vmout/journal.log; sync; echo o >/proc/sysrq-trigger"\n' >\$E/system/rig.service
umount /proc /sys /dev 2>/dev/null
exec switch_root /new /usr/lib/systemd/systemd
EOF
docker run --rm -v "/lib/modules/$KVER:/k:ro" -v "$OUT:/o" "$IMAGE" sh -c '
  set -e; d=/tmp/ir; mkdir -p $d/bin $d/m; cp /bin/busybox.static $d/bin/busybox
  for f in fs/netfs/netfs net/9p/9pnet net/9p/9pnet_virtio fs/9p/9p fs/overlayfs/overlay; do zstd -dq -o $d/m/$(basename $f).ko /k/kernel/$f.ko.zst; done
  cp /o/init $d/init; chmod +x $d/init; cd $d && find . | cpio -o -H newc 2>/dev/null | gzip >/o/initramfs.gz
  chown '"$(id -u):$(id -g)"' /o/initramfs.gz'
trap 'docker rm -f "$NAME" >/dev/null 2>&1 || true; rm -f "$OUT/swap.img" "$OUT/initramfs.gz"' EXIT
truncate -s 256M "$OUT/swap.img"; chattr +C "$OUT/swap.img" 2>/dev/null || true
echo "squeeze: old = $(git -C "$ROOT" rev-parse --short=8 "$OLD"); state in $OUT"
docker run -d --name "$NAME" --memory 1700m --memory-swap 1700m "${DEV[@]}" -v /:/host:ro -v "$OUT:/out" "$IMAGE" \
  qemu-system-x86_64 "${ACCEL[@]}" -smp 4 -m 1G -display none -no-reboot \
  -kernel "/host/usr/lib/modules/$KVER/vmlinuz" -initrd /out/initramfs.gz \
  -append "console=ttyS0 loglevel=4 panic=1 zswap.enabled=0 transparent_hugepage=always systemd.zram=0 systemd.unit=rig.target systemd.gpt_auto=0 systemd.show_status=0 rd.systemd.gpt_auto=0" \
  -drive file=/out/swap.img,if=virtio,format=raw,cache=unsafe \
  -virtfs local,path=/host,mount_tag=hostroot,security_model=none,readonly=on \
  -virtfs local,path=/out,mount_tag=vmout,security_model=none \
  -serial file:/out/console.log -monitor none >/dev/null
for _ in $(seq 1 "${SQUEEZE_MAX_S:-900}"); do [ -n "$(docker ps -q --filter "name=^$NAME\$")" ] || break; sleep 1; done
cat "$OUT/cmd.log" 2>/dev/null || true
[ -f "$OUT/exit" ] || { echo "squeeze: RED — the guest did not finish (see $OUT/console.log, journal.log)"; exit 3; }
[ "$(cat "$OUT/exit")" = 0 ] || { echo "squeeze: RED — $OUT"; exit 1; }
echo "squeeze: GREEN"

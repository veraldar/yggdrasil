#!/usr/bin/env python3
"""Make the clean machine, once: boot disk -> clean Omarchy -> Omarchy with a stranger's root.

    build.py            make what is missing
    build.py --from omarchy|root|boot    make that stage (and the ones after it) again
    build.py --remove   delete the images, the disks and the key (pictures and logs stay)

Everything lives in $LAYER_CLEAN_CACHE (~/.cache/layer-clean)."""
import argparse
import os
import shutil
import sys
import threading
import time

import vm
from vm import CACHE, HERE, IMG, RUN, TOOLS, VM, run

BOOT, OMARCHY, ROOTED = IMG / "boot.qcow2", IMG / "omarchy.qcow2", IMG / "rooted.qcow2"
BOOT_IMAGE = "lc-boot"
STAGES = ("boot", "omarchy", "root")


def say(text):
    print(f"[{time.strftime('%H:%M:%S')}] {text}  (free disk {vm.free_gb():.1f} GB)", flush=True)


class DiskGuard:
    """Stops the machine when the host's free disk falls under the floor."""

    def __init__(self, machine):
        self.machine, self.done, self.tripped = machine, threading.Event(), False

    def __enter__(self):
        def watch():
            while not self.done.wait(15):
                if vm.free_gb() < vm.FLOOR_GB:
                    self.tripped = True
                    say(f"under {vm.FLOOR_GB} GB free: stopping the machine")
                    self.machine.stop()
                    return

        threading.Thread(target=watch, daemon=True).start()
        return self

    def __exit__(self, *exc):
        self.done.set()
        if self.tripped:
            raise RuntimeError("stopped: the disk is nearly full")


def docker_build(tag, dockerfile):
    run(["docker", "build", "-t", tag, "-f", str(HERE / dockerfile), "--label", "layer-clean=1", str(HERE / "guest")], timeout=3600)


def build_tools():
    if run(["docker", "image", "inspect", TOOLS], check=False).returncode:
        say("the qemu image")
        docker_build(TOOLS, "Dockerfile.qemu")


def build_boot():
    need = vm.FLOOR_GB + 4
    vm.need_disk(need)
    say("stage boot: a minimal Arch with Omarchy's kernel")
    docker_build(BOOT_IMAGE, "Dockerfile.boot")
    work = CACHE / "tmp"
    shutil.rmtree(work, ignore_errors=True)
    work.mkdir(parents=True)
    IMG.mkdir(parents=True, exist_ok=True)
    (work / "key.pub").write_text(vm.keypair() + "\n")
    name = "lc-boot-export"
    run(["docker", "rm", "-f", name], check=False)
    run(["docker", "create", "--name", name, BOOT_IMAGE, "true"])
    try:
        run(["docker", "export", "-o", str(work / "boot.tar"), name], timeout=1800)
    finally:
        run(["docker", "rm", "-f", name], check=False)
    run(["docker", "rmi", BOOT_IMAGE], check=False)
    script = f"""set -e
mkdir /r && tar --xattrs --xattrs-include='*' -C /r -xf /vm/tmp/boot.tar && rm /vm/tmp/boot.tar
rm -f /r/.dockerenv
install -d -m 700 /r/root/.ssh && install -m 600 /vm/tmp/key.pub /r/root/.ssh/authorized_keys
echo clean-omarchy >/r/etc/hostname
ln -sf /usr/share/zoneinfo/UTC /r/etc/localtime
echo LANG=C.UTF-8 >/r/etc/locale.conf
echo KEYMAP=us >/r/etc/vconsole.conf
printf '127.0.0.1 localhost clean-omarchy\\n::1 localhost\\n' >/r/etc/hosts
printf '/dev/vda / btrfs rw,noatime,compress-force=zstd:3 0 0\\n' >/r/etc/fstab
rm -f /r/etc/resolv.conf && touch /r/etc/resolv.conf
cp /r/boot/clean-vmlinuz /vm/img/vmlinuz && cp /r/boot/clean-initramfs.img /vm/img/initramfs.img
truncate -s 32G /vm/tmp/disk.raw && mkfs.btrfs -q -f --rootdir /r /vm/tmp/disk.raw
qemu-img convert -O qcow2 /vm/tmp/disk.raw /vm/img/boot.qcow2 && rm /vm/tmp/disk.raw
chown -R {os.getuid()}:{os.getgid()} /vm/img /vm/tmp
"""
    run(["docker", "run", "--rm", "--label", "layer-clean=1", "-v", f"{CACHE}:/vm", TOOLS, "bash", "-c", script], timeout=1800)
    shutil.rmtree(work, ignore_errors=True)


def build_omarchy():
    vm.need_disk(vm.FLOOR_GB + 4)
    say("stage omarchy: Omarchy's packages and its installer's setup steps, inside the machine")
    disk = BOOT  # changed in place: a copy would not fit beside it
    machine = VM("build", disk, net=True, mem=5120, cpus=6).start()
    try:
        with DiskGuard(machine):
            machine.wait_ssh(240)
            machine.put(HERE / "guest", "/root/", user="root")
            code, out = machine.ssh("bash /root/guest/omarchy.sh >/root/omarchy.log 2>&1", user="root", timeout=5400, check=False)
            machine.get("/root/omarchy.log", CACHE / "omarchy-build.log", user="root")
            if code:
                raise RuntimeError("the Omarchy install failed:\n" + (CACHE / "omarchy-build.log").read_text(errors="replace")[-4000:])
            say("\n".join((CACHE / "omarchy-build.log").read_text(errors="replace").splitlines()[-8:]))
            machine.get("/boot/clean-vmlinuz", IMG / "vmlinuz", user="root")
            machine.get("/boot/clean-initramfs.img", IMG / "initramfs.img", user="root")
            machine.ssh("rm -rf /root/guest /var/log/journal/*; fstrim -a", user="root", timeout=600, check=False)
            machine.poweroff()
    except BaseException:
        machine.stop()
        BOOT.unlink(missing_ok=True)  # half installed: never built upon
        raise
    machine.stop()
    disk.rename(OMARCHY)


def build_root():
    vm.need_disk(vm.FLOOR_GB + 1.5)
    say("stage root: first login, then a root as a stranger installs it (public v1.2.2)")
    disk = vm.overlay("build-root", OMARCHY)
    machine = VM("build", disk, net=True).start()
    try:
        with DiskGuard(machine):
            machine.wait_ssh(240)
            machine.wait_desktop(420)
            # the first login finishes Omarchy's own first-run steps
            machine.ssh("for i in $(seq 60); do omarchy-done check first-run-user 2>/dev/null && break; sleep 3; done", check=False)
            machine.screenshot(CACHE / "first-login.png")
            machine.put(HERE / "guest", "/home/test/")
            machine.put(HERE / "fake_model.py", "/home/test/guest/")
            code, out = machine.ssh("bash ~/guest/root.sh 2>&1", timeout=2400, check=False)
            (CACHE / "root-build.log").write_text(out)
            say(out[-3500:])
            if code:
                raise RuntimeError("the root install failed")
            machine.ssh("rm -rf ~/guest; sync", check=False)
            machine.poweroff()
    finally:
        machine.stop()
    disk.replace(ROOTED)


def remove():
    for line in run(["docker", "ps", "-a", "--filter", "label=layer-clean=1", "--format", "{{.Names}}"]).stdout.split():
        run(["docker", "rm", "-f", line], check=False)
    for tag in (TOOLS, BOOT_IMAGE):
        run(["docker", "rmi", tag], check=False)
    for folder in (IMG, RUN, CACHE / "tmp", vm.KEY.parent):
        shutil.rmtree(folder, ignore_errors=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--from", dest="start", choices=STAGES)
    parser.add_argument("--remove", action="store_true")
    args = parser.parse_args()
    if args.remove:
        remove()
        return say("removed")
    CACHE.mkdir(parents=True, exist_ok=True)
    redo = set(STAGES[STAGES.index(args.start):]) if args.start else set()
    if "boot" in redo:
        redo.add("omarchy")
    build_tools()
    if "root" in redo:
        ROOTED.unlink(missing_ok=True)
    if "omarchy" in redo:
        OMARCHY.unlink(missing_ok=True)
        ROOTED.unlink(missing_ok=True)
    if not OMARCHY.exists():
        if "boot" in redo or not BOOT.exists():
            build_boot()
        build_omarchy()
    if not ROOTED.exists():
        build_root()
    say("the clean machine is ready")


if __name__ == "__main__":
    sys.exit(main())

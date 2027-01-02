"""The disposable computer: a KVM virtual machine that runs inside a container. No root rights on
the host, nothing of the host in the guest; the only way in is ssh on a loopback port and the
QEMU monitor socket (screen pictures, mouse, keys)."""
import json
import os
import shutil
import socket
import subprocess
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
CACHE = Path(os.environ.get("LAYER_CLEAN_CACHE") or Path.home() / ".cache/layer-clean")
IMG, RUN, KEY = CACHE / "img", CACHE / "run", CACHE / "ssh/id"
TOOLS = "lc-qemu"  # the image with qemu
PREFIX = "lc-vm-"  # every container started here carries it; nothing else is ever stopped
FLOOR_GB = 15  # never run with less free disk than this
USER = "test"
WIDTH, HEIGHT = 1920, 1080


def run(argv, timeout=600, check=True, **kw):
    out = subprocess.run(argv, capture_output=True, text=True, errors="replace", timeout=timeout, **kw)
    if check and out.returncode:
        raise RuntimeError(f"{' '.join(map(str, argv))}: exit {out.returncode}\n{out.stdout[-3000:]}{out.stderr[-3000:]}")
    return out


def free_gb():
    return shutil.disk_usage(CACHE if CACHE.exists() else Path.home()).free / 1e9


def need_disk(gb):
    if free_gb() < gb:
        raise RuntimeError(f"only {free_gb():.0f} GB free, this step wants {gb} GB")


def keypair():
    if not KEY.exists():
        KEY.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", "layer-clean", "-f", str(KEY)])
    return KEY.with_suffix(".pub").read_text().strip()


def qemu_img(*args, timeout=1800):
    return run(["docker", "run", "--rm", "--user", f"{os.getuid()}:{os.getgid()}", "-v", f"{CACHE}:/vm", TOOLS, "qemu-img", *args], timeout=timeout)


def inside(path):
    return "/vm/" + str(Path(path).relative_to(CACHE))


def overlay(name, backing):
    """A fresh disk on top of `backing`: throwing it away is the reset."""
    RUN.mkdir(parents=True, exist_ok=True)
    disk = RUN / f"{name}.qcow2"
    disk.unlink(missing_ok=True)
    qemu_img("create", "-q", "-f", "qcow2", "-F", "qcow2", "-b", inside(backing), inside(disk))
    return disk


class VM:
    def __init__(self, name, disk, net=False, mem=4096, cpus=4):
        self.name, self.disk, self.net, self.mem, self.cpus = name, Path(disk), net, mem, cpus
        self.container, self.port = PREFIX + name, None

    # ------------------------------------------------------------ life

    def start(self):
        keypair()
        RUN.mkdir(parents=True, exist_ok=True)
        run(["docker", "rm", "-f", self.container], check=False)
        qmp = RUN / f"{self.name}.qmp"
        qmp.unlink(missing_ok=True)
        netdev = "user,id=n0,hostfwd=tcp::2222-:22" + ("" if self.net else ",restrict=on")
        run([
            "docker", "run", "-d", "--name", self.container, "--label", "layer-clean=1",
            "--device", "/dev/kvm", "--user", f"{os.getuid()}:{os.getgid()}",
            "--group-add", str(os.stat("/dev/kvm").st_gid),
            "--memory", f"{self.mem + 900}m", "--cpus", str(self.cpus),
            "-p", "127.0.0.1::2222", "-v", f"{CACHE}:/vm", TOOLS,
            "qemu-system-x86_64", "-enable-kvm", "-cpu", "host", "-machine", "q35", "-smp", str(self.cpus),
            "-m", str(self.mem), "-nodefaults",
            "-kernel", "/vm/img/vmlinuz", "-initrd", "/vm/img/initramfs.img",
            "-append", "root=/dev/vda rootfstype=btrfs rootflags=compress-force=zstd:3 rw systemd.firstboot=off console=tty0 console=ttyS0,115200",
            "-drive", f"file={inside(self.disk)},if=virtio,format=qcow2,discard=unmap,detect-zeroes=unmap",
            "-netdev", netdev, "-device", "virtio-net-pci,netdev=n0", "-device", "virtio-rng-pci",
            "-vga", "none", "-device", f"virtio-vga,xres={WIDTH},yres={HEIGHT}", "-display", "none",
            "-device", "qemu-xhci", "-device", "usb-tablet", "-device", "usb-kbd",
            "-qmp", f"unix:{inside(qmp)},server=on,wait=off",
            "-serial", f"file:{inside(RUN / (self.name + '.serial.log'))}",
        ])
        time.sleep(1)
        out = run(["docker", "port", self.container, "2222/tcp"], check=False)
        if out.returncode:
            logs = run(["docker", "logs", self.container], check=False)
            raise RuntimeError(f"the machine did not start: {logs.stdout}{logs.stderr}")
        self.port = int(out.stdout.split()[0].rsplit(":", 1)[1])
        return self

    def alive(self):
        out = run(["docker", "inspect", "-f", "{{.State.Running}}", self.container], check=False)
        return out.stdout.strip() == "true"

    def stop(self):
        run(["docker", "rm", "-f", self.container], check=False)

    def poweroff(self, timeout=120):
        self.ssh("sync; (sleep 1; systemctl poweroff) >/dev/null 2>&1 &", user="root", check=False)
        end = time.time() + timeout
        while self.alive() and time.time() < end:
            time.sleep(2)
        clean = not self.alive()
        self.stop()
        return clean

    def reboot(self, timeout=240):
        before = self.ssh("cat /proc/sys/kernel/random/boot_id", user="root")[1].strip()
        self.ssh("(sleep 1; systemctl reboot) >/dev/null 2>&1 &", user="root", check=False)
        end = time.time() + timeout
        while time.time() < end:
            time.sleep(3)
            rc, out = self.ssh("cat /proc/sys/kernel/random/boot_id", user="root", check=False, timeout=15)
            if rc == 0 and out.strip() != before:
                return
        raise RuntimeError("the machine did not come back from the restart")

    # ------------------------------------------------------------ ssh

    def _ssh_options(self):
        return ["-i", str(KEY), "-o", "StrictHostKeyChecking=no", "-o", "UserKnownHostsFile=/dev/null",
                "-o", "LogLevel=ERROR", "-o", "ConnectTimeout=5", "-o", "BatchMode=yes", "-o", "ServerAliveInterval=15"]

    # what a terminal in the desktop session has
    SESSION = (
        'export XDG_RUNTIME_DIR=/run/user/$(id -u); export DBUS_SESSION_BUS_ADDRESS=unix:path=$XDG_RUNTIME_DIR/bus\n'
        'eval "$(systemctl --user show-environment | grep -E \'^(WAYLAND_DISPLAY|HYPRLAND_INSTANCE_SIGNATURE|DISPLAY'
        '|XDG_CURRENT_DESKTOP|XDG_SESSION_TYPE|OMARCHY_PATH|PATH|LANG)=\' | sed \'s/^/export /\')"\n'
    )

    def ssh(self, script, user=USER, timeout=300, check=True, session=True):
        """Run a bash script in the guest -> (exit code, output). As the user it has the session's environment."""
        head = self.SESSION if session and user != "root" else ""
        try:
            out = subprocess.run(
                ["ssh", *self._ssh_options(), "-p", str(self.port), f"{user}@127.0.0.1", "bash -s"],
                input=head + script + "\n", capture_output=True, text=True, errors="replace", timeout=timeout)
        except subprocess.TimeoutExpired as e:
            if check:
                raise RuntimeError(f"guest command ran over {timeout} s: {script[:300]}") from e
            return 124, f"ran over {timeout} s"
        text = out.stdout + out.stderr
        if check and out.returncode:
            raise RuntimeError(f"guest command failed ({out.returncode}): {script[:400]}\n{text[-3000:]}")
        return out.returncode, text

    def wait_ssh(self, timeout=180, user="root"):
        end = time.time() + timeout
        while time.time() < end:
            if not self.alive():
                raise RuntimeError("the machine stopped: " + run(["docker", "logs", self.container], check=False).stderr)
            if self.ssh("true", user=user, check=False, timeout=10, session=False)[0] == 0:
                return
            time.sleep(2)
        raise RuntimeError(f"no ssh after {timeout} s; see {RUN / (self.name + '.serial.log')}")

    def put(self, source, target, user=USER, timeout=600):
        run(["scp", "-q", "-r", *self._ssh_options(), "-P", str(self.port), str(source), f"{user}@127.0.0.1:{target}"], timeout=timeout)

    def get(self, source, target, user=USER, timeout=600):
        run(["scp", "-q", "-r", *self._ssh_options(), "-P", str(self.port), f"{user}@127.0.0.1:{source}", str(target)], timeout=timeout)

    def wait_desktop(self, timeout=240):
        """The graphical session is up: Hyprland answers, the Omarchy shell runs, the bar is drawn."""
        end = time.time() + timeout
        while time.time() < end:
            rc, _ = self.ssh(
                "hyprctl -j monitors >/dev/null 2>&1 && omarchy-shell shell ping >/dev/null 2>&1",
                check=False, timeout=30)
            if rc == 0:
                return
            time.sleep(3)
        raise RuntimeError("no desktop session: " + self.ssh(
            "systemctl --user --failed --no-legend; journalctl -b -n 60 --no-pager", user="root", check=False)[1][-4000:])

    # ------------------------------------------------------------ screen, mouse, keys

    def qmp(self, *commands):
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
            s.settimeout(30)
            s.connect(str(RUN / f"{self.name}.qmp"))
            f = s.makefile("rw", encoding="utf-8")

            def call(name, arguments=None):
                f.write(json.dumps({"execute": name, "arguments": arguments or {}}) + "\n")
                f.flush()
                while True:
                    reply = json.loads(f.readline())
                    if "error" in reply:
                        raise RuntimeError(f"qemu: {name}: {reply['error']}")
                    if "return" in reply:
                        return reply["return"]

            f.readline()
            call("qmp_capabilities")
            for name, arguments in commands:
                call(name, arguments)
                time.sleep(0.15)

    def screenshot(self, path):
        shot = RUN / f"{self.name}.screen.png"
        shot.unlink(missing_ok=True)
        self.qmp(("screendump", {"filename": inside(shot), "format": "png"}))
        for _ in range(50):
            if shot.exists() and shot.stat().st_size:
                break
            time.sleep(0.1)
        time.sleep(0.2)
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(shot, path)

    def move(self, x, y):
        self.qmp(("input-send-event", {"events": [
            {"type": "abs", "data": {"axis": "x", "value": int(x * 32767 / WIDTH)}},
            {"type": "abs", "data": {"axis": "y", "value": int(y * 32767 / HEIGHT)}}]}))

    def click(self, x, y, button="left"):
        self.move(x, y)
        time.sleep(0.3)
        press = lambda down: ("input-send-event", {"events": [{"type": "btn", "data": {"button": button, "down": down}}]})
        self.qmp(press(True), press(False))

    def key(self, qcode):
        self.qmp(("send-key", {"keys": [{"type": "qcode", "data": qcode}]}))

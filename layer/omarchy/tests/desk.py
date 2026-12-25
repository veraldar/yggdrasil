"""A desktop of its own for the plugin: headless sway, a scratch home and one
quickshell that hosts the widget in a bar. Nothing reaches the real desktop:
its own XDG_RUNTIME_DIR, no session bus, no Hyprland, and a fake browser.

Needs sway, quickshell, grim, wtype and an installed Omarchy (its shell kit).
"""

import json
import os
import shutil
import subprocess
import tempfile
import time
from pathlib import Path

from pointer import Pointer

HERE = Path(__file__).resolve().parent
PLUGIN = HERE.parent / "plugin"
FIXTURES = HERE.parent.parent / "contract" / "fixtures"
OMARCHY = Path(os.environ.get("OMARCHY_PATH", "/usr/share/omarchy"))
NEEDS = ["sway", "swaymsg", "quickshell", "grim", "wtype"]

# Used when the machine has no current theme to copy.
THEME = 'accent = "#509475"\nbackground = "#111c18"\nforeground = "#C1C497"\nred = "#FF5345"\nyellow = "#459451"\nmuted = "#53685B"\n'


def missing():
    lacking = [tool for tool in NEEDS if not shutil.which(tool)]
    if not (OMARCHY / "shell" / "Ui").is_dir():
        lacking.append("Omarchy's shell")
    return lacking


def fixture(name, age=0):
    """A contract fixture with every time moved so that `at` is `age` seconds ago."""
    doc = json.loads((FIXTURES / f"{name}.json").read_text())
    shift = int((time.time() - age) * 1000) - doc["at"]

    def move(value, key=""):
        if isinstance(value, dict):
            return {k: move(v, k) for k, v in value.items()}
        if isinstance(value, list):
            return [move(v) for v in value]
        if isinstance(value, int) and (key == "at" or key.endswith("_at")):
            return value + shift
        return value

    return move(doc)


def write_snapshot(path, doc):
    """The way the service writes: a new file, mode 600, renamed over the old."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(f".{path.name}.tmp")
    temp.write_text(doc if isinstance(doc, str) else json.dumps(doc))
    temp.chmod(0o600)
    os.replace(temp, path)


class Desk:
    def __init__(self, settings=None, size=(900, 1100), bar="top", theme=None):
        self.settings = settings or {}
        self.size = size
        self.bar = bar
        self.theme = theme
        self.procs = []
        self.pointer = None

    def __enter__(self):
        # Short paths: unix sockets allow about 100 characters.
        self.dir = Path(tempfile.mkdtemp(prefix="ygg-desk-"))
        self.home = self.dir / "home"
        runtime = self.dir / "run"
        runtime.mkdir(mode=0o700)
        theme_dir = self.home / ".local/state/omarchy/current/theme"
        theme_dir.mkdir(parents=True)
        current = Path.home() / ".local/state/omarchy/current/theme/colors.toml"
        colors = self.theme or (current.read_text() if current.is_file() else THEME)
        (theme_dir / "colors.toml").write_text(colors)
        fonts = Path.home() / ".config/fontconfig/fonts.conf"
        if fonts.is_file():
            (self.home / ".config/fontconfig").mkdir(parents=True)
            shutil.copy(fonts, self.home / ".config/fontconfig/fonts.conf")

        self.snapshot = self.home / ".local/state/yggdrasil/layer/v1.json"
        self.opened_log = self.dir / "opened.log"
        fake = self.dir / "bin"
        fake.mkdir()
        browser = fake / "omarchy-launch-browser"
        browser.write_text(f'#!/bin/sh\nprintf "%s\\n" "$#|$*" >> "{self.opened_log}"\n')
        browser.chmod(0o755)

        self.env = {
            "HOME": str(self.home),
            "PATH": f"{fake}:/usr/local/bin:/usr/bin:/bin",
            "LANG": "en_US.UTF-8",
            "XDG_RUNTIME_DIR": str(runtime),
            "XDG_STATE_HOME": str(self.home / ".local/state"),
            "XDG_CONFIG_HOME": str(self.home / ".config"),
            "XDG_CACHE_HOME": str(self.home / ".cache"),
            "XDG_DATA_HOME": str(self.home / ".local/share"),
            "OMARCHY_PATH": str(OMARCHY),
        }
        try:
            self._sway(runtime)
            # A seat with no keyboard loses focus each time wtype's own comes
            # and goes; one that stays for the whole run keeps it.
            self._start(["wtype", "-s", "600000"], "keyboard.log", self.env)
            self.pointer = Pointer(runtime / self.env["WAYLAND_DISPLAY"], self.size)
            self._shell()
        except BaseException:
            self.__exit__()
            raise
        return self

    def __exit__(self, *_):
        # Only the processes started here, by their own handles.
        for proc in reversed(self.procs):
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()
        self.procs = []
        if self.pointer:
            self.pointer.close()
        shutil.rmtree(self.dir, ignore_errors=True)

    def _start(self, args, log, env):
        with open(self.dir / log, "w") as out:
            proc = subprocess.Popen(args, env=env, stdout=out, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL)
        self.procs.append(proc)
        return proc

    def _sway(self, runtime):
        config = self.dir / "sway.conf"
        width, height = self.size
        config.write_text(f"output HEADLESS-1 resolution {width}x{height} position 0 0\nfocus_follows_mouse no\nxwayland disable\n")
        env = dict(self.env, WLR_BACKENDS="headless", WLR_LIBINPUT_NO_DEVICES="1", WLR_RENDERER="pixman")
        self._start(["sway", "-c", str(config)], "sway.log", env)
        self._wait(lambda: list(runtime.glob("sway-ipc.*.sock")) and list(runtime.glob("wayland-?")), "sway", "sway.log")
        self.env["SWAYSOCK"] = str(next(runtime.glob("sway-ipc.*.sock")))
        self.env["WAYLAND_DISPLAY"] = next(runtime.glob("wayland-?")).name

    def _shell(self):
        config = self.dir / "shell"
        config.mkdir()
        for item in (OMARCHY / "shell").iterdir():
            if item.name != "shell.qml":
                (config / item.name).symlink_to(item)
        harness = (HERE / "harness.qml").read_text()
        for key, value in {
            "@PLUGIN@": json.dumps((PLUGIN / "Panel.qml").as_uri()),
            "@SETTINGS@": json.dumps(self.settings),
            "@BAR@": json.dumps(self.bar),
        }.items():
            harness = harness.replace(key, value)
        (config / "shell.qml").write_text(harness)
        self.config = config
        env = dict(self.env, QT_QPA_PLATFORM="wayland", QT_QUICK_BACKEND="software")
        self._start(["quickshell", "-p", str(config), "--no-color"], "qs.log", env)
        self._wait(lambda: "HARNESS_READY" in self.log(), "the widget", "qs.log")
        time.sleep(0.5)

    def _wait(self, check, what, log, seconds=20):
        end = time.time() + seconds
        while time.time() < end:
            if check():
                return
            if self.procs[-1].poll() is not None:
                break
            time.sleep(0.05)
        raise RuntimeError(f"{what} did not come up:\n{(self.dir / log).read_text()[-3000:]}")

    # --------------------------------------------------------------- driving

    def log(self):
        return (self.dir / "qs.log").read_text()

    def run(self, *args):
        return subprocess.run(args, env=self.env, check=True, capture_output=True, text=True, timeout=20).stdout

    def ipc(self, target, function):
        return self.run("quickshell", "ipc", "-p", str(self.config), "call", target, function).strip()

    def state(self):
        return json.loads(self.ipc("probe", "state"))

    def texts(self):
        """Every text the widget and its open panel show, with its format."""
        return json.loads(self.ipc("probe", "texts"))

    def until(self, check, seconds=5):
        end = time.time() + seconds
        while True:
            state = self.state()
            if check(state):
                return state
            if time.time() > end:
                raise AssertionError(f"not reached within {seconds} s: {state}\n{self.log()[-2000:]}")
            time.sleep(0.05)

    def write(self, doc):
        write_snapshot(self.snapshot, doc)

    def open(self):
        self.ipc("yggdrasil.roots", "open")
        self.until(lambda s: s["opened"] and s["focused"])

    def key(self, *keys):
        """wtype key names (Down, space, Return, Escape, Tab) or single letters."""
        for key in keys:
            self.run("wtype", "-k", key) if len(key) > 1 else self.run("wtype", key)
            time.sleep(0.15)

    def click(self, x, y, button="left"):
        self.pointer.click(x, y, button)
        time.sleep(0.25)

    def opened_urls(self):
        time.sleep(0.3)
        return self.opened_log.read_text().splitlines() if self.opened_log.exists() else []

    def shot(self, path, crop=None):
        time.sleep(0.4)
        args = ["grim"]
        if crop:
            args += ["-g", "%d,%d %dx%d" % crop]
        self.run(*args, str(path))

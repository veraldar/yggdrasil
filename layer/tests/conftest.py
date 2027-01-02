"""Scratch homes, a fake brain, a running layer. Nothing here touches the real desktop."""
import json
import os
import socket
import stat
import sys
import threading
import time
from pathlib import Path

import pytest

LAYER = Path(__file__).resolve().parents[1]
CONTRACT = LAYER / "contract"
sys.path.insert(0, str(LAYER / "service"))
sys.path.insert(0, str(Path(__file__).parent))

from fake_brain import Fake  # noqa: E402
from ygglayer import discover, service  # noqa: E402
from ygglayer.config import Paths, load_config, write_json  # noqa: E402

try:
    import jsonschema
except ImportError:
    jsonschema = None


def validate(snapshot):
    assert jsonschema, "run with: uv run --with pytest --with jsonschema pytest layer/tests"
    jsonschema.validate(snapshot, json.loads((CONTRACT / "v1.schema.json").read_text()), cls=jsonschema.Draft202012Validator)


def child_env(**extra):
    """The environment of every program a test starts: none of the runner's XDG folders and no user bus, so
    that a scratch HOME is never paired with a real config or data folder."""
    kept = {k: v for k, v in os.environ.items() if not k.startswith(("XDG_", "DBUS_"))}
    return dict(kept, **{k: str(v) for k, v in extra.items()})


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def until(check, seconds=8, step=0.03):
    """Wait for `check()` to return something true."""
    end = time.monotonic() + seconds
    last = None
    while time.monotonic() < end:
        try:
            value = check()
            if value:
                return value
        except (AssertionError, KeyError, OSError, ValueError, StopIteration, IndexError, TypeError) as e:
            last = e
        time.sleep(step)
    raise AssertionError(f"not reached in {seconds}s: {last}")


def script(path, body):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("#!/bin/sh\n" + body)
    path.chmod(path.stat().st_mode | stat.S_IEXEC)
    return path


@pytest.fixture(autouse=True)
def isolated(tmp_path, monkeypatch):
    """Every test: its own HOME, no XDG folders, no session bus, desktop commands replaced."""
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setenv("HOME", str(home))
    for var in [k for k in os.environ if k.startswith(("XDG_", "DBUS_"))]:
        monkeypatch.delenv(var, raising=False)
    bin_dir = tmp_path / "bin"
    for name in ("omarchy-notification-send", "notify-send", "systemctl", "omarchy-shell", "xdg-open"):
        script(bin_dir / name, f'echo "{name} $*" >> "{tmp_path}/desktop-calls"\n')
    script(bin_dir / "omarchy-version", "echo 9.9.9\n")
    script(bin_dir / "omarchy-plugin-validate", f'test ! -e "{tmp_path}/plugin-broken" || {{ echo "omarchy-plugin-validate: schema changed" >&2; exit 1; }}\ntest -f "$1/manifest.json"\n')
    monkeypatch.setenv("PATH", f"{bin_dir}:{os.environ['PATH']}")
    # a test that forgets to say where its root is finds nothing, never a root that runs on this computer
    monkeypatch.setattr(discover, "BRAIN_PORTS", (1,))
    monkeypatch.setattr(discover, "APP_PORTS", (1,))
    return home


@pytest.fixture
def desktop_calls(tmp_path):
    def read():
        f = tmp_path / "desktop-calls"
        return f.read_text() if f.exists() else ""

    return read


@pytest.fixture
def fake():
    f = Fake().start()
    yield f
    f.stop()


class Running:
    def __init__(self, paths, cfg):
        self.paths, self.cfg = paths, cfg
        self.layer = service.Layer(paths, cfg)
        self.thread = threading.Thread(target=self.layer.run, daemon=True)
        self.thread.start()

    def snapshot(self):
        return json.loads(self.paths.snapshot.read_text())

    def root(self, rid):
        return next(r for r in self.snapshot()["roots"] if r["id"] == rid)

    def stop(self):
        self.layer.stop()
        self.thread.join(timeout=10)
        self.layer.close()


@pytest.fixture
def quick(monkeypatch):
    """The service's clocks, a hundred times faster."""
    for name, value in (("HOME_S", 0.15), ("PEER_S", 0.3), ("SLOW_S", 0.3), ("EVENT_GAP_S", 0.1),
                        ("HOLD_S", 1.5), ("TIMEOUT_S", 1.0), ("WRITE_S", 0.4), ("FIRST_S", 2.0),
                        ("OFF_S", 1.5), ("DOWN_GAP_S", 3.0), ("LOOK_S", 0.3)):
        monkeypatch.setattr(service, name, value)


@pytest.fixture
def start(fake, quick, tmp_path, isolated):
    """start(**config) -> a running layer in the scratch home; `notes()` are the notifications sent."""
    running = []
    sent = tmp_path / "notes.jsonl"
    recorder = script(tmp_path / "bin/record-note", f'exec python3 -c \'import json,sys; print(json.dumps(sys.argv[1:]))\' "$@" >> "{sent}"\n')
    port = free_port()

    def go(**config):
        paths = Paths(env={"HOME": str(isolated)})
        base = {"brain": fake.url, "app": fake.url, "door": "https://home.example", "port": port,
                "desktop": True, "notify_command": [str(recorder)], "tokens_command": ["true"]}
        write_json(paths.config, {**base, **config})
        r = Running(paths, load_config(paths))
        running.append(r)
        return r

    go.notes = lambda: [json.loads(x) for x in sent.read_text().splitlines()] if sent.exists() else []
    go.port = port
    yield go
    for r in running:
        r.stop()

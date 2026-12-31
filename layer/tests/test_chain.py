"""The whole chain, for real: fake brain → the installed service and its token collector → snapshot
→ the real plugin on the test desktop (omarchy/tests/desk.py) → menu → uninstall. With the two
"both ends changed separately" checks of spec section 10. Takes about two minutes.

    uv run --with pytest --with jsonschema pytest -q layer/tests/test_chain.py
    YGG_SHOTS=<folder> keeps the pictures.
"""
import json
import os
import subprocess
import sys
import time
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

import pytest

from conftest import LAYER, free_port, script, until, validate
from fake_brain import root, session

sys.path.insert(0, str(LAYER / "omarchy/tests"))
desk = pytest.importorskip("desk")
pytestmark = pytest.mark.skipif(bool(desk.missing()), reason=f"missing: {desk.missing()}")

MARK = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="currentColor"><path d="M8 8h48v48H8z"/></svg>'
MENU = '{\n  // mine, kept byte for byte\n  "personal": {"label":"Personal"}\n}\n'
DOOR = "https://home.example"


class Chain(desk.Desk):
    """A desk on which the layer is installed, and runs, before the bar starts."""

    def __init__(self, fake):
        super().__init__()
        self.fake, self.port = fake, free_port()

    def _shell(self):
        home = self.home
        self.menu = home / ".config/omarchy/extensions/omarchy-menu.jsonc"
        self.config_file = home / ".config/yggdrasil/layer.json"
        self.notes_log = self.dir / "notes.log"
        script(self.dir / "bin/omarchy-notification-send", f'echo "$*" >> "{self.notes_log}"\n')
        for path, text in ((self.menu, MENU), (self.config_file, json.dumps({
            "brain": self.fake.url, "app": self.fake.url, "port": self.port,
            "computers": [{"id": "desk", "here": True, "folders": {str(home / "oak-data"): "oak"}}],
        }) + "\n")):
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text)
        self.config_before = self.config_file.read_bytes()
        # one made-up Claude reply of 1000 tokens, said in the home root's folder
        reply = {"type": "assistant", "cwd": str(home / "oak-data"), "sessionId": "s", "requestId": "r",
                 "timestamp": datetime.now(timezone.utc).isoformat(),
                 "message": {"id": "m", "model": "claude-opus-9", "usage": {"input_tokens": 400, "output_tokens": 600}}}
        log = home / ".claude/projects/-made-up/s.jsonl"
        log.parent.mkdir(parents=True)
        log.write_text(json.dumps(reply) + "\n")
        brand = self.dir / "brand"
        brand.mkdir()
        (brand / "fork-16-mono.svg").write_text(MARK)

        self.run(str(LAYER / "install.sh"), "--root", str(home), "--door", DOOR, "--brand", str(brand))
        self.installed = home / ".local/share/yggdrasil/layer/current/service/ygg-layer"
        bar = json.loads((home / ".config/omarchy/shell.json").read_text())["bar"]["layout"]["right"]
        ids = [e["id"] for e in bar]
        assert ids[ids.index("omarchy.agents") + 1] == "yggdrasil.roots"
        self.settings = {k: v for k, v in bar[ids.index("omarchy.agents") + 1].items() if k != "id"}
        desk.PLUGIN = home / ".config/omarchy/plugins/yggdrasil.roots"  # the installed copy, not the source
        self.service = self._start([sys.executable, str(self.installed), "serve"], "layer.log", self.env)
        until(lambda: self.doc()["at"], 30)
        super()._shell()

    def doc(self):
        return json.loads(self.snapshot.read_text())

    def notes(self):
        return self.notes_log.read_text().splitlines() if self.notes_log.exists() else []

    def page(self):
        with urllib.request.urlopen(f"http://127.0.0.1:{self.port}/layer", timeout=5) as r:
            return r.status, r.read().decode()

    def hook(self):
        """What Omarchy runs after an update."""
        return subprocess.run(["bash", str(self.home / ".config/omarchy/hooks/post-update.d/ygg-layer")],
                              env=self.env, capture_output=True, text=True, timeout=60).stdout


def shot(d, name):
    folder = os.environ.get("YGG_SHOTS")
    if folder:
        d.shot(Path(folder) / f"chain-{name}.png")


def shown(d):
    return [t["text"] for t in d.texts() if t["visible"]]


def test_the_whole_chain(fake, monkeypatch):
    monkeypatch.setattr(desk, "PLUGIN", desk.PLUGIN)  # put back after
    fake.roots = [root("ash", host="board1"), root("yew", host="board2", reachable=False)]
    fake.sessions = {"ash": [], "yew": []}
    with Chain(fake) as d:
        # --- calm: all five checks, the collector's numbers, the installed mark
        d.until(lambda s: s["bar"]["text"] == "2/3 · 2", seconds=20)  # off root counted out, 2 working
        health = until(lambda: d.doc()["health"]["ok"] == 5 and d.doc()["health"], 20)
        assert health["total"] == 5 and health["paused"] == []
        tokens = until(lambda: d.doc()["tokens"], 60)
        assert tokens["today"] == 1000 and tokens["computers"][0]["id"] == "desk"
        assert [(r["id"], r["today"]) for r in tokens["roots"]] == [("oak", 1000)]
        assert [c["id"] for c in d.doc()["computers"] if c["here"]] == ["desk"]  # one config, one id
        validate(d.doc())
        assert d.notes() == []

        # --- a question: amber, one notification, a menu row
        fake.tree = [session("s1", "Printer setup", status="blocked", needs="Which room? I suggest the office.",
                             needs_at=int(time.time() * 1000))]
        fake.event()
        d.until(lambda s: s["bar"]["dot"], seconds=20)
        until(lambda: len(d.notes()) == 1 and "yggdrasil.ask-oak" in d.menu.read_text(), 10)
        shot(d, "bar-asking")
        d.open()
        d.until(lambda s: s["ids"] == ["oak", "ash", "yew"])
        assert any("tokens today" in t and "1" in t for t in shown(d)), shown(d)
        shot(d, "panel")
        d.key("Return")
        assert d.opened_urls() == [f"1|{DOOR}/session/main"]
        d.ipc("yggdrasil.roots", "close")
        status, page = d.page()  # through the door it says how many wait, never what
        assert status == 200 and "1, oldest " in page and "Which room?" not in page and "Printer setup" not in page

        # --- an Omarchy update changes what a panel must be: only the panel pauses
        broken = script(d.dir / "bin/omarchy-plugin-validate", 'echo "schema changed" >&2\nexit 1\n')
        assert "panel    FAILED" in d.hook()
        d.until(lambda s: s["mode"] == "paused" and s["bar"]["text"] == "⚠ v1", seconds=20)
        d.hook()  # told once, however often it is checked
        assert [n for n in d.notes() if "panel is paused" in n] == d.notes()[1:] and len(d.notes()) == 2
        at = d.doc()["at"]
        until(lambda: d.doc()["at"] > at, 20)
        assert d.page()[0] == 200 and "yggdrasil.ask-oak" in d.menu.read_text() and d.service.poll() is None
        shot(d, "bar-paused")
        broken.unlink()
        assert "panel    ok" in d.hook()
        d.until(lambda s: s["mode"] == "ok", seconds=20)

        # --- a root restarts: the panel stays, turns stale, and is fresh again by itself
        fake.stop()
        d.until(lambda s: s["mode"] == "stale" and s["bar"]["text"] == "⚠ v1", seconds=70)
        d.open()
        assert d.state()["ids"] == ["oak", "ash", "yew"] and any(t.startswith("no new data for") for t in shown(d))
        shot(d, "panel-stale")
        fake.start()
        d.until(lambda s: s["mode"] == "ok" and s["bar"]["text"] == "2/3 · 2", seconds=60)
        d.ipc("yggdrasil.roots", "close")
        assert len(d.notes()) == 2  # nothing said again
        assert "HARNESS_ERROR" not in d.log()

        # --- uninstall puts the home back
        d.service.terminate()
        d.service.wait(timeout=20)
        d.run(str(LAYER / "install.sh"), "uninstall", "--root", str(d.home))
        assert d.menu.read_text() == MENU and d.config_file.read_bytes() == d.config_before
        for gone in (".config/omarchy/shell.json", ".config/omarchy/plugins/yggdrasil.roots",
                     ".config/omarchy/hooks/post-update.d/ygg-layer", ".config/systemd/user/ygg-layer.service",
                     ".local/share/yggdrasil/layer", ".local/state/yggdrasil/layer"):
            assert not (d.home / gone).exists(), gone
        assert "layer:" not in (d.dir / "layer.log").read_text()  # no error was logged

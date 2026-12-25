"""Health (spec section 8): a changed Omarchy pauses only the panel, and says so once."""
import time
import urllib.request

from conftest import script, until, validate
from ygglayer import health, service


def checks(run):
    return {c["id"]: c["ok"] for c in run.snapshot()["health"]["checks"]}


def test_a_broken_panel_pauses_only_the_panel(fake, start, tmp_path, monkeypatch):
    monkeypatch.setattr(health, "EVERY", 0.5)
    run = start()
    run.paths.plugin.mkdir(parents=True)
    (run.paths.plugin / "manifest.json").write_text("{}")
    until(lambda: checks(run)["panel"] is True)
    assert run.snapshot()["health"]["paused"] == [] and start.notes() == []

    (tmp_path / "plugin-broken").touch()  # "omarchy update" changed what a plugin must look like
    until(lambda: run.snapshot()["health"]["paused"] == ["panel"])
    snap = run.snapshot()
    validate(snap)
    assert checks(run) == {"roots": True, "panel": False, "menu": True, "agents": None, "page": True}
    assert snap["health"]["omarchy"] == "9.9.9" and "schema changed" in str(snap["health"]["checks"])
    fake.home["running"] = 6  # everything else goes on
    until(lambda: run.root("oak")["working"] == 6)
    time.sleep(1.2)  # several more checks
    notes = start.notes()
    assert len(notes) == 1 and notes[0][4] == "The desktop panel is paused" and "schema changed" in notes[0][5]

    (tmp_path / "plugin-broken").unlink()
    until(lambda: run.snapshot()["health"]["paused"] == [])


def test_a_check_note_names_no_home_path(fake, start, tmp_path, monkeypatch):
    monkeypatch.setattr(health, "EVERY", 0.5)
    script(tmp_path / "bin/omarchy-plugin-validate", 'echo "cannot read $HOME/.config/omarchy/shell.json" >&2\nexit 1\n')
    run = start()
    run.paths.plugin.mkdir(parents=True)
    until(lambda: checks(run)["panel"] is False)
    note = next(c["note"] for c in run.snapshot()["health"]["checks"] if c["id"] == "panel")
    assert note == "cannot read ~/.config/omarchy/shell.json"
    with urllib.request.urlopen(f"http://127.0.0.1:{run.cfg['port']}/layer/trunk", timeout=5) as r:
        page = r.read().decode()
    assert "cannot read ~/" in page and str(run.paths.home) not in page


def test_a_broken_menu_is_left_alone_and_reported(fake, start, monkeypatch):
    monkeypatch.setattr(health, "EVERY", 0.5)
    run = start()
    until(lambda: run.paths.menu.exists())
    run.paths.menu.write_text("{ nonsense")
    until(lambda: run.snapshot()["health"]["paused"] == ["menu"])
    time.sleep(0.6)
    assert run.paths.menu.read_text() == "{ nonsense" and start.notes() == []


def test_checks_still_run_while_the_home_root_is_away(fake, start, monkeypatch):
    monkeypatch.setattr(health, "EVERY", 0.5)
    monkeypatch.setattr(health, "FRESH_MS", 1000)
    run = start()
    until(lambda: checks(run)["roots"] is True)
    fake.stop()
    until(lambda: checks(run)["roots"] is False, 10)
    assert run.snapshot()["health"]["paused"] == []
    fake.start()
    until(lambda: checks(run)["roots"] is True, 10)


def test_no_omarchy_means_not_known(tmp_path, monkeypatch, isolated):
    from ygglayer.config import Paths

    paths = Paths()
    paths.plugin.mkdir(parents=True)
    monkeypatch.setenv("PATH", str(tmp_path))
    assert health.check_panel(paths)[0] is None and health.omarchy_version() is None
    assert service.Layer is not None

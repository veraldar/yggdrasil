"""Health (spec section 8): a changed Omarchy pauses only the panel, and says so once."""
import json
import time
import urllib.request

from conftest import Running, script, until, validate
from ygglayer import health, service
from ygglayer.config import Paths, load_config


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


def test_a_collector_that_has_not_succeeded_for_two_hours_fails_the_agents_check(fake, start, tmp_path, monkeypatch):
    monkeypatch.setattr(health, "EVERY", 0.3)
    monkeypatch.setattr(service, "TOKENS_S", 0.3)
    assert health.COLLECTOR_STALE_S == 2 * 3600
    broken = tmp_path / "broken"
    broken.touch()
    run = start(tokens_command=[str(script(tmp_path / "bin/collect", f'test ! -e "{broken}"\n'))])
    since = run.paths.state / "tokens-run.json"
    until(since.exists)
    time.sleep(0.8)
    assert checks(run)["agents"] is not False  # it has only just started to fail
    began = json.loads(since.read_text())["since"]
    since.write_text(json.dumps({"since": began - 3 * 3600_000}))
    until(lambda: checks(run)["agents"] is False)
    note = next(c["note"] for c in run.snapshot()["health"]["checks"] if c["id"] == "agents")
    assert note == "no token count has succeeded for 3 h" and run.snapshot()["health"]["paused"] == ["agents"]
    broken.unlink()
    until(lambda: checks(run)["agents"] is not False)
    until(lambda: not since.exists())


def settings(run):
    return next(c for c in run.snapshot()["health"]["checks"] if c["id"] == "roots")


def test_a_broken_config_keeps_the_last_good_one_and_says_so(fake, start, monkeypatch):
    monkeypatch.setattr(health, "EVERY", 0.3)
    run = start()
    until(lambda: checks(run)["roots"] is True)
    good = run.paths.config.read_text()
    run.paths.config.write_text(good.rstrip().rstrip("}") + ",}")  # a trailing comma, while it runs
    until(lambda: checks(run)["roots"] is False)
    assert "layer.json cannot be read" in settings(run)["note"] and "last good settings" in settings(run)["note"]
    assert run.snapshot()["health"]["paused"] == []
    run.stop()
    cfg = load_config(run.paths)  # and after a restart
    assert cfg["desktop"] is True and cfg["door"] == "https://home.example" and cfg["brain"] == fake.url
    again = Running(run.paths, cfg)
    try:
        fake.home["running"] = 8
        until(lambda: again.root("oak")["working"] == 8 and checks(again)["roots"] is False)
        run.paths.config.write_text(good)
        until(lambda: checks(again)["roots"] is True)
    finally:
        again.stop()


def test_a_broken_config_with_no_good_one_never_turns_the_desktop_off(isolated):
    paths = Paths()
    paths.config.parent.mkdir(parents=True)
    paths.config.write_text('{"desktop": true,}')
    assert load_config(paths)["desktop"] is False  # not installed: nothing to keep on
    paths.data.mkdir(parents=True)
    (paths.data / "installed.json").write_text("{}")
    cfg = load_config(paths)
    assert cfg["desktop"] is True and "line 1" in cfg["config_error"]
    paths.config.write_text('{"door": "https://home.example"}')
    assert load_config(paths)["config_error"] == ""

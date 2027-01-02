"""Install, update, roll back, uninstall in a scratch home, compared byte for byte."""
import errno
import json
import os
import shutil
import socket
import subprocess
import sys
import threading
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import SimpleNamespace

import pytest

from conftest import LAYER, child_env, free_port, script, until, validate
from fake_brain import Fake
from ygglayer import discover
from ygglayer import install as installer
from ygglayer.config import Paths

YGG = LAYER.parent / "branch/components/ygg.tsx"

SHELL = """{
    "version": 1,
    "bar": {"position": "top", "layout": {
        "left": [{"id": "omarchy.menu"}],
        "right": [ {"id":"omarchy.tray"}, {"id":"omarchy.agents"},   {"id":"omarchy.audio"} ]
    }},
    "plugins": [{"id": "someone.else"}]
}
"""
MENU = '{\n  // mine\n  "personal": {"label":"Personal"}\n}\n'


@pytest.fixture
def source(tmp_path):
    """A copy of layer/ with a stand-in panel plugin (the real one is its own part)."""
    tree = tmp_path / "source"
    shutil.copytree(LAYER, tree / "layer", ignore=shutil.ignore_patterns("tests", "__pycache__", "omarchy"))
    plugin = tree / "layer/omarchy/plugin"
    plugin.mkdir(parents=True)
    (plugin / "manifest.json").write_text('{"schemaVersion": 1, "id": "yggdrasil.roots", "version": "1"}')
    (plugin / "Panel.qml").write_text("// one\n")
    (tree / "branch/components").mkdir(parents=True)
    shutil.copy(YGG, tree / "branch/components/ygg.tsx")
    (tree / "brand").mkdir()
    (tree / "brand/fork-16-mono.svg").write_text('<svg xmlns="http://www.w3.org/2000/svg"/>')
    return tree


def files(home):
    """Everything in the home: bytes, mode, link target, folders. The dated backups stay by design."""
    out = {}
    for folder, dirs, names in os.walk(home):
        for name in dirs + names:
            path = Path(folder) / name
            rel = str(path.relative_to(home))
            if rel.startswith(".local/state/yggdrasil/layer-backups") or rel in (".local", ".local/state", ".local/state/yggdrasil"):
                continue
            if path.is_symlink():
                out[rel] = ("link", os.readlink(path))
            elif path.is_dir():
                out[rel] = ("dir",)
            else:
                out[rel] = (path.read_bytes(), path.stat().st_mode & 0o777)
    return out


def user_home(home, shell=SHELL, menu=MENU, config=None):
    config_home = home / ".config/omarchy"
    for rel, text in (("shell.json", shell), ("extensions/omarchy-menu.jsonc", menu),
                      ("hooks/post-update.d/theirs", "echo theirs\n"), ("plugins/someone.else/manifest.json", "{}")):
        if text is not None:
            (config_home / rel).parent.mkdir(parents=True, exist_ok=True)
            (config_home / rel).write_text(text)
    (home / ".local/share/yggdrasil/hub").mkdir(parents=True)
    (home / ".local/share/yggdrasil/hub/keep").write_text("a root's own data")
    if config is not None:
        (home / ".config/yggdrasil").mkdir(parents=True)
        (home / ".config/yggdrasil/layer.json").write_text(config)


ROOT_AT = []  # this test's made-up root: every install here is told it, none looks at this computer's


@pytest.fixture(autouse=True)
def a_root(fake):
    ROOT_AT[:] = [fake.url]
    yield fake


def install(source, home, *args, ok=True):
    if args[:1] in ((), ("install",)) and "--brain" not in args:
        args = (*args, "--brain", ROOT_AT[0], "--app", ROOT_AT[0])
    out = subprocess.run([str(source / "layer/install.sh"), *args, "--root", str(home)], capture_output=True, text=True, timeout=60,
                         env=child_env())
    assert (out.returncode == 0) is ok, out.stdout + out.stderr
    return out.stdout + out.stderr


def bar(home):
    data = json.loads((home / ".config/omarchy/shell.json").read_text())
    return data["bar"]["layout"]["right"], data


def test_install_update_rollback_uninstall(source, isolated, desktop_calls):
    user_home(isolated)
    before = files(isolated)
    install(source, isolated, "install", "--brand", str(source / "brand"), "--door", "https://home.example")
    data, state, config = isolated / ".local/share/yggdrasil/layer", isolated / ".local/state/yggdrasil/layer", isolated / ".config/yggdrasil/layer.json"
    first = os.readlink(data / "current")
    right, whole = bar(isolated)
    assert [e["id"] for e in right] == ["omarchy.tray", "omarchy.agents", "yggdrasil.roots", "omarchy.audio"]
    assert right[1] == {"id": "omarchy.agents", "syncMode": "On", "syncDir": str(state / "agents-sync")}
    assert right[2]["snapshotPath"] == str(state / "v1.json") and Path(right[2]["markPath"]).read_text().startswith("<svg")
    assert whole["plugins"] == [{"id": "someone.else"}]
    assert config.stat().st_mode & 0o777 == 0o600 and json.loads(config.read_text())["desktop"] is True
    assert (isolated / ".config/omarchy/plugins/yggdrasil.roots/Panel.qml").read_text() == "// one\n"
    assert "Browser layer page" in (isolated / ".config/omarchy/extensions/omarchy-menu.jsonc").read_text()
    assert "<path" in (data / "current/tree.svg").read_text()
    assert str(data / "current/service/ygg-layer") in (isolated / ".config/systemd/user/ygg-layer.service").read_text()
    saved = sorted(p.name for p in (isolated / ".local/state/yggdrasil/layer-backups").rglob("*") if p.is_file())
    assert saved == ["omarchy-menu.jsonc", "shell.json"]

    shell_installed = (isolated / ".config/omarchy/shell.json").read_bytes()
    (source / "layer/omarchy/plugin/Panel.qml").write_text("// two\n")
    install(source, isolated, "install")
    second = os.readlink(data / "current")
    assert second != first and os.readlink(data / "previous") == first
    assert (isolated / ".config/omarchy/plugins/yggdrasil.roots/Panel.qml").read_text() == "// two\n"
    assert (isolated / ".config/omarchy/shell.json").read_bytes() == shell_installed  # one widget, not two
    assert (data / "current/mark.svg").is_file()

    install(source, isolated, "rollback")
    assert os.readlink(data / "current") == first and os.readlink(data / "previous") == second
    assert (isolated / ".config/omarchy/plugins/yggdrasil.roots/Panel.qml").read_text() == "// one\n"

    install(source, isolated, "uninstall")
    assert files(isolated) == before
    assert desktop_calls() == ""  # a scratch home never reaches systemd or the shell


def test_uninstall_keeps_what_the_user_changed_since(source, isolated):
    user_home(isolated)
    install(source, isolated, "install")
    right, whole = bar(isolated)
    right.append({"id": "omarchy.weather"})
    (isolated / ".config/omarchy/shell.json").write_text(json.dumps(whole))
    menu = isolated / ".config/omarchy/extensions/omarchy-menu.jsonc"
    menu.write_text(menu.read_text().replace('"personal"', '// newer\n  "later": {"label":"Later"},\n  "personal"'))
    install(source, isolated, "uninstall")
    right, _ = bar(isolated)
    assert [e["id"] for e in right] == ["omarchy.tray", "omarchy.agents", "omarchy.audio", "omarchy.weather"]
    assert right[1] == {"id": "omarchy.agents"}
    assert menu.read_text() == MENU.replace('"personal"', '// newer\n  "later": {"label":"Later"},\n  "personal"')


def test_nothing_there_before(source, isolated, monkeypatch, tmp_path):
    defaults = tmp_path / "omarchy-path/config/omarchy"
    defaults.mkdir(parents=True)
    (defaults / "shell.json").write_text('{"version":1,"bar":{"layout":{"right":[{"id":"omarchy.agents"},{"id":"omarchy.audio"}]}}}')
    monkeypatch.setenv("OMARCHY_PATH", str(tmp_path / "omarchy-path"))
    before = files(isolated)
    install(source, isolated, "install")
    assert [e["id"] for e in bar(isolated)[0]] == ["omarchy.agents", "yggdrasil.roots", "omarchy.audio"]
    install(source, isolated, "uninstall")
    assert files(isolated) == before == {}


def test_an_own_config_and_own_sync_folder_stay(source, isolated):
    shell = SHELL.replace('{"id":"omarchy.agents"}', '{"id":"omarchy.agents","syncMode":"On","syncDir":"~/Sync/agents"}')
    user_home(isolated, shell=shell, config='{"door": "https://mine.example"}\n')
    before = files(isolated)
    install(source, isolated, "install")
    config = json.loads((isolated / ".config/yggdrasil/layer.json").read_text())
    assert config == {"door": "https://mine.example", "desktop": True, "brain": ROOT_AT[0], "app": ROOT_AT[0]}
    assert bar(isolated)[0][1]["syncDir"] == "~/Sync/agents"
    (isolated / "Sync/agents").mkdir(parents=True)
    (isolated / "Sync/agents/yggdrasil-studio.json").write_text('{"deviceId": "yggdrasil-studio", "providers":{}}')
    install(source, isolated, "uninstall")
    after = files(isolated)
    after.pop("Sync"), after.pop("Sync/agents")
    assert after == before


def test_sync_that_was_off_is_turned_on_and_put_back(source, isolated):
    shell = SHELL.replace('{"id":"omarchy.agents"}', '{"id":"omarchy.agents","syncMode":"Off","syncDir":"~/Sync/agents"}')
    user_home(isolated, shell=shell)
    install(source, isolated, "install", "--no-panel")  # the total does not need the panel
    assert bar(isolated)[0][1] == {"id": "omarchy.agents", "syncMode": "On", "syncDir": "~/Sync/agents"}
    (isolated / "Sync/agents").mkdir(parents=True)
    for name in ("yggdrasil-studio.json", "my-desk.json"):
        (isolated / "Sync/agents" / name).write_text('{"deviceId": "%s", "providers":{}}' % name[:-5])
    install(source, isolated, "uninstall")
    assert (isolated / ".config/omarchy/shell.json").read_text() == shell
    assert [p.name for p in (isolated / "Sync/agents").iterdir()] == ["my-desk.json"]


def test_the_release_ships_the_token_collector(source, isolated):
    user_home(isolated)
    install(source, isolated, "install")
    release = isolated / ".local/share/yggdrasil/layer/current"
    assert (release / "tokens/tokens.py").is_file() and (release / "tokens/scan.py").is_file()
    assert not (release / "tokens/tests").exists()


def test_a_broken_menu_and_a_failing_plugin(source, isolated, tmp_path):
    broken = '{ "a": // no\n'
    user_home(isolated, menu=broken)
    before = files(isolated)
    (tmp_path / "plugin-broken").touch()
    assert "plugin check" in install(source, isolated, "install", ok=False)
    assert files(isolated) == before  # refused before anything was touched
    (tmp_path / "plugin-broken").unlink()
    assert "left alone" in install(source, isolated, "install")
    menu = isolated / ".config/omarchy/extensions/omarchy-menu.jsonc"
    assert menu.read_text() == broken
    install(source, isolated, "uninstall")
    assert files(isolated) == before


def test_without_a_panel_source_it_says_so(source, isolated):
    shutil.rmtree(source / "layer/omarchy")
    assert "--no-panel" in install(source, isolated, "install", ok=False)
    user_home(isolated)
    install(source, isolated, "install", "--no-panel")
    assert [e["id"] for e in bar(isolated)[0]] == ["omarchy.tray", "omarchy.agents", "omarchy.audio"]  # no widget
    assert not (isolated / ".config/omarchy/plugins/yggdrasil.roots").exists()


def test_the_installed_release_runs_and_its_hook_checks(source, isolated, fake, tmp_path):
    user_home(isolated)
    port = free_port()
    (isolated / ".config/yggdrasil").mkdir(parents=True)
    (isolated / ".config/yggdrasil/layer.json").write_text(json.dumps({"brain": fake.url, "app": fake.url, "port": port}))
    install(source, isolated, "install")
    state = isolated / ".local/state/yggdrasil/layer"
    program = isolated / ".local/share/yggdrasil/layer/current/service/ygg-layer"
    env = child_env(HOME=isolated, PYTHONDONTWRITEBYTECODE="1")
    proc = subprocess.Popen([sys.executable, str(program), "serve"], env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    try:
        validate(until(lambda: json.loads((state / "v1.json").read_text()), 15))
        until(lambda: json.loads((state / "health.json").read_text())["ok"] == 5, 15)  # the install turned sync on, so Agents is checked too
        hook = subprocess.run(["bash", str(isolated / ".config/omarchy/hooks/post-update.d/ygg-layer")], env=env, capture_output=True, text=True, timeout=60)
        assert "page     ok" in hook.stdout and "panel    ok" in hook.stdout and hook.returncode == 0, hook.stdout + hook.stderr
        status = subprocess.run([sys.executable, str(program), "status"], env=env, capture_output=True, text=True, timeout=30)
        assert status.stdout.startswith("3/3 roots answer, 2 working")
    finally:
        proc.terminate()
        output = proc.communicate(timeout=20)[0]
    assert proc.returncode == 0 and "Traceback" not in output, output
    stopped = subprocess.run(["bash", str(isolated / ".config/omarchy/hooks/post-update.d/ygg-layer")], env=env, capture_output=True, text=True, timeout=60)
    assert "page     FAILED" in stopped.stdout and stopped.returncode == 0  # a hook never stops an update


# ---------------------------------------------------------------- uninstall never loses a later change

def shell_data(home):
    return json.loads((home / ".config/omarchy/shell.json").read_text())


def edit_shell(home, sync=None):
    """The user: our widget off the bar, another one on, the bar moved; maybe the Agents sync changed."""
    data = shell_data(home)
    data["bar"]["position"] = "bottom"
    right = [e for e in data["bar"]["layout"]["right"] if e.get("id") != "yggdrasil.roots"]
    if sync:
        next(e for e in right if e["id"] == "omarchy.agents").update(sync)
    data["bar"]["layout"]["right"] = right + [{"id": "omarchy.weather"}]
    (home / ".config/omarchy/shell.json").write_text(json.dumps(data))


@pytest.mark.parametrize("sync", [None, {"syncMode": "Off"}, {"syncDir": "~/elsewhere"}])
def test_update_then_uninstall_keeps_the_users_later_changes(source, isolated, sync):
    user_home(isolated)
    install(source, isolated, "install")
    edit_shell(isolated, sync)
    install(source, isolated, "install")  # the update puts our widget back on their bar
    install(source, isolated, "uninstall")
    data = shell_data(isolated)
    assert data["bar"]["position"] == "bottom"
    assert [e["id"] for e in data["bar"]["layout"]["right"]] == ["omarchy.tray", "omarchy.agents", "omarchy.audio", "omarchy.weather"]
    agents = data["bar"]["layout"]["right"][1]
    mine = {"syncMode": "Off"} if sync == {"syncMode": "Off"} else {"syncDir": "~/elsewhere", "syncMode": "On"} if sync else {}
    assert agents == {"id": "omarchy.agents", **mine}


def test_the_users_later_config_stays_and_ours_goes(source, isolated):
    user_home(isolated, config='{"door": "https://mine.example"}\n')
    config = isolated / ".config/yggdrasil/layer.json"
    install(source, isolated, "install", "--door", "https://home.example", "--brand", str(source / "brand"))
    config.write_text(json.dumps(dict(json.loads(config.read_text()), computers=[{"id": "desk", "here": True}])))
    install(source, isolated, "install")
    install(source, isolated, "uninstall")
    assert json.loads(config.read_text()) == {"door": "https://mine.example", "computers": [{"id": "desk", "here": True}]}


def test_a_config_that_was_not_there_and_was_edited_stays(source, isolated):
    user_home(isolated)
    config = isolated / ".config/yggdrasil/layer.json"
    install(source, isolated, "install")
    config.write_text('{"desktop": true, "hosts": ["box.example"]}')
    install(source, isolated, "uninstall")
    assert json.loads(config.read_text()) == {"hosts": ["box.example"]}


def own_plugin(home, kind):
    plugin = home / ".config/omarchy/plugins/yggdrasil.roots"
    target = home / "dev/roots-panel" if kind == "link" else plugin
    target.mkdir(parents=True)
    (target / "manifest.json").write_text('{"id": "yggdrasil.roots", "mine": true}')
    (target / "Mine.qml").write_text("// my own\n")
    if kind == "link":
        plugin.symlink_to("../../../dev/roots-panel")


@pytest.mark.parametrize("kind", ["folder", "link"])
def test_the_users_own_plugin_is_kept(source, isolated, kind):
    user_home(isolated)
    own_plugin(isolated, kind)
    before = files(isolated)
    install(source, isolated, "install")
    plugin = isolated / ".config/omarchy/plugins/yggdrasil.roots"
    assert not plugin.is_symlink() and (plugin / "Panel.qml").is_file()
    install(source, isolated, "uninstall")
    assert files(isolated) == before


@pytest.mark.parametrize("kind", ["folder", "link"])
def test_a_plugin_the_user_put_there_later_is_kept(source, isolated, kind):
    user_home(isolated)
    before = files(isolated)
    plugin = isolated / ".config/omarchy/plugins/yggdrasil.roots"
    install(source, isolated, "install")
    shutil.rmtree(plugin)
    own_plugin(isolated, kind)
    mine = files(isolated)
    install(source, isolated, "install")
    install(source, isolated, "uninstall")
    after = files(isolated)
    assert {k: v for k, v in after.items() if k.startswith(("dev", ".config/omarchy/plugins/yggdrasil"))} == \
        {k: v for k, v in mine.items() if k.startswith(("dev", ".config/omarchy/plugins/yggdrasil"))}
    assert {k: v for k, v in after.items() if not k.startswith(("dev", ".config/omarchy/plugins/yggdrasil"))} == before


@pytest.mark.parametrize("bad", ['{"door": "https://mine.example",}\n', "[1]\n", ""])
def test_a_bad_config_stops_the_install_before_anything(source, isolated, bad):
    user_home(isolated, config=bad)
    before = files(isolated)
    out = install(source, isolated, "install", ok=False)
    assert "layer.json" in out and "Nothing was changed" in out and "Traceback" not in out, out
    assert files(isolated) == before


def test_a_file_where_the_plugin_folder_goes_stops_the_install_before_anything(source, isolated):
    user_home(isolated)
    (isolated / ".config/omarchy/plugins/yggdrasil.roots").write_text("a file")
    before = files(isolated)
    out = install(source, isolated, "install", ok=False)
    assert "Nothing was changed" in out and "Traceback" not in out, out
    assert files(isolated) == before


class Interrupted(BaseException):
    """Ctrl-C, as far as the installer can tell: nothing catches it."""


STEPS = [(os, n) for n in ("mkdir", "replace", "rename", "symlink", "unlink", "rmdir", "chmod")] + [
    (shutil, "copy2"), (shutil, "copyfile"), (shutil, "copytree")]


def interrupted(monkeypatch, step, action, error=Interrupted):
    """Run `action`, broken off right after its `step`th change to the disk. False: it has fewer steps."""
    done = [0]

    def counting(real):
        def call(*a, **kw):
            out = real(*a, **kw)
            done[0] += 1
            if done[0] == step:
                raise error
            return out
        return call

    with monkeypatch.context() as m:
        for module, name in STEPS:
            m.setattr(module, name, counting(getattr(module, name)))
        try:
            action()
        except Interrupted:
            return True
    return False


SCENARIOS = {
    "a plain home": {},
    "own config and own sync folder": {"config": '{"door": "https://mine.example"}\n',
                                       "shell": SHELL.replace('{"id":"omarchy.agents"}', '{"id":"omarchy.agents","syncMode":"Off","syncDir":"~/Sync/agents"}')},
    "own plugin folder": {"plugin": "folder"},
    "own plugin link": {"plugin": "link"},
    "no omarchy files yet": {"shell": None, "menu": None},
    "an update": {"installed": True},
}


@pytest.mark.parametrize("edits", [False, True])
@pytest.mark.parametrize("scenario", list(SCENARIOS))
def test_an_install_broken_off_after_any_step_is_fully_undone(source, tmp_path, monkeypatch, capsys, scenario, edits):
    case = dict(SCENARIOS[scenario])
    plugin, installed = case.pop("plugin", None), case.pop("installed", False)
    monkeypatch.setattr(installer, "LAYER", source / "layer")
    options = {"door": "https://home.example", "page": None, "brand": str(source / "brand")}
    if edits and case.get("shell", SHELL) is None:
        pytest.skip("no bar to edit before we make one")
    step = 0
    while True:
        step += 1
        home = tmp_path / f"h{step}"
        home.mkdir()
        user_home(home, **case)
        if plugin:
            own_plugin(home, plugin)
        before = files(home)
        run = installer.Installer(Paths(str(home)), real=False)
        if installed:
            run.install(options, True)
        if not interrupted(monkeypatch, step, lambda: installer.Installer(Paths(str(home)), real=False).install(options, True)):
            break
        where = f"{scenario}, broken off after step {step}"
        if edits:
            edit_shell(home)
            menu = home / ".config/omarchy/extensions/omarchy-menu.jsonc"
            menu.write_text(menu.read_text().replace('"personal"', '"later": {"label":"Later"},\n  "personal"'))
            config = home / ".config/yggdrasil/layer.json"
            mine = json.loads(config.read_text()) if config.exists() else {}
            config.parent.mkdir(parents=True, exist_ok=True)
            config.write_text(json.dumps(dict(mine, hosts=["box.example"])))
        installer.Installer(Paths(str(home)), real=False).install(options, True)
        installer.Installer(Paths(str(home)), real=False).uninstall()
        after = files(home)
        if not edits:
            assert after == before, where
            continue
        data = shell_data(home)
        assert data["bar"]["position"] == "bottom", where
        right = data["bar"]["layout"]["right"]
        original = json.loads(case.get("shell", SHELL))["bar"]["layout"]["right"]
        assert right == original + [{"id": "omarchy.weather"}], where
        assert (home / ".config/omarchy/extensions/omarchy-menu.jsonc").read_text() == MENU.replace('"personal"', '"later": {"label":"Later"},\n  "personal"'), where
        kept = json.loads((home / ".config/yggdrasil/layer.json").read_text())
        assert kept == dict(json.loads(case.get("config", "{}")), hosts=["box.example"]), where
        assert {k: v for k, v in after.items() if "plugins/" in k or k.startswith("dev")} == \
            {k: v for k, v in before.items() if "plugins/" in k or k.startswith("dev")}, where
        assert not any("systemd" in k or "ygg-layer" in k or ".local/share/yggdrasil/layer" in k for k in after), where
    assert step > 20, step  # the interrupter did see the steps


def test_an_uninstall_broken_off_after_any_step_can_be_run_again(source, tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(installer, "LAYER", source / "layer")
    options = {"door": "https://home.example", "page": None, "brand": None}
    step = 0
    while True:
        step += 1
        home = tmp_path / f"h{step}"
        home.mkdir()
        user_home(home, config='{"door": "https://mine.example"}\n')
        own_plugin(home, "folder")
        before = files(home)
        installer.Installer(Paths(str(home)), real=False).install(options, True)
        if not interrupted(monkeypatch, step, lambda: installer.Installer(Paths(str(home)), real=False).uninstall()):
            break
        try:
            installer.Installer(Paths(str(home)), real=False).uninstall()
        except SystemExit as gone:  # the last step: only our own empty folders can be left
            assert "nothing installed" in str(gone)
        left = {k: v for k, v in files(home).items() if not (v == ("dir",) and k not in before)}
        assert left == before, f"broken off after step {step}"
    assert step > 10, step


def test_uninstall_without_the_backups_takes_out_only_what_is_ours(source, isolated, monkeypatch, capsys):
    monkeypatch.setattr(installer, "LAYER", source / "layer")
    user_home(isolated, config='{"door": "https://mine.example", "hosts": ["box.example"]}\n')
    own_plugin(isolated, "folder")
    hook = isolated / ".config/omarchy/hooks/post-update.d/ygg-layer"
    hook.write_text("echo mine\n")
    unit = isolated / ".config/systemd/user/ygg-layer.service"
    unit.parent.mkdir(parents=True)
    unit.write_text("[Unit]\n")
    options = {"door": "https://home.example", "page": None, "brand": None}
    installer.Installer(Paths(str(isolated)), real=False).install(options, True)
    shutil.rmtree(isolated / ".local/state/yggdrasil/layer-backups")
    installer.Installer(Paths(str(isolated)), real=False).uninstall()
    assert "the backup of" in capsys.readouterr().out
    right, whole = bar(isolated)
    assert [e["id"] for e in right] == ["omarchy.tray", "omarchy.agents", "omarchy.audio"]
    assert right[1] == {"id": "omarchy.agents"} and whole["plugins"] == [{"id": "someone.else"}]
    assert json.loads((isolated / ".config/yggdrasil/layer.json").read_text()) == {
        "door": "https://mine.example", "hosts": ["box.example"]}
    assert (isolated / ".config/omarchy/extensions/omarchy-menu.jsonc").read_text() == MENU
    assert not hook.exists() and not unit.exists()
    assert not (isolated / ".config/omarchy/plugins/yggdrasil.roots").exists()
    assert not (isolated / ".local/share/yggdrasil/layer").exists()
    assert not (isolated / ".local/state/yggdrasil/layer-install").exists()


def test_a_full_disk_during_uninstall_is_one_sentence_and_a_second_run_finishes(source, tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(installer, "LAYER", source / "layer")
    options = {"door": "https://home.example", "page": None, "brand": None}
    step, said = 0, 0
    while True:
        step += 1
        home = tmp_path / f"h{step}"
        home.mkdir()
        user_home(home, config='{"door": "https://mine.example"}\n')
        before = files(home)
        installer.Installer(Paths(str(home)), real=False).install(options, True)
        stopped = []

        def uninstall():
            try:
                installer.main(["uninstall", "--root", str(home)])
            except SystemExit as e:
                stopped.append(str(e))

        interrupted(monkeypatch, step, uninstall, OSError(errno.ENOSPC, "No space left on device", "/made/up"))
        if not stopped:
            if step > 10 and not (home / ".local/state/yggdrasil/layer-install").exists():
                break
            continue
        said += 1
        assert "stopped halfway: No space left on device (" in stopped[0] and "run the same command again" in stopped[0], stopped
        try:
            installer.main(["uninstall", "--root", str(home)])
        except SystemExit as gone:  # the last step: only our own empty folders can be left
            assert "nothing installed" in str(gone)
        left = {k: v for k, v in files(home).items() if not (v == ("dir",) and k not in before)}
        assert left == before, f"disk full after step {step}"
    assert said > 10, said


def test_an_older_release_over_a_newer_one_says_so(source, isolated, monkeypatch, capsys):
    monkeypatch.setattr(installer, "LAYER", source / "layer")
    user_home(isolated)
    options = {"door": "https://home.example", "page": None, "brand": None}

    def put(version):
        monkeypatch.setattr(installer, "VERSION", version)
        (source / "layer/service/ygglayer/__init__.py").write_text(f'VERSION = "{version}"\nCONTRACT = 1\n')
        installer.Installer(Paths(str(isolated)), real=False).install(options, True)
        return capsys.readouterr().out

    assert "older" not in put("1.9.0")
    assert "older" not in put("1.10.0") and "older" not in put("1.10.0")
    assert "release 1.10.0 is installed, and this puts the older 1.9.0 over it" in put("1.9.0")


def listener():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    s.listen()
    return s


def test_a_taken_port_ends_the_service_with_one_line_and_for_good(isolated):
    other = listener()
    port = other.getsockname()[1]
    (isolated / ".config/yggdrasil").mkdir(parents=True)
    (isolated / ".config/yggdrasil/layer.json").write_text(json.dumps({"brain": DEAD, "app": DEAD, "port": port}))
    try:
        out = subprocess.run([sys.executable, "-B", str(LAYER / "service/ygg-layer"), "serve", "--root", str(isolated)],
                             capture_output=True, text=True, timeout=30, env=child_env())
    finally:
        other.close()
    assert out.returncode == 78 and f"port {port} on this computer is taken" in out.stdout and "Traceback" not in out.stderr, out


@pytest.mark.parametrize("case", ["up", "port taken", "another layer has the port", "does not answer"])
def test_the_installer_says_when_the_layer_does_not_run(source, isolated, tmp_path, monkeypatch, capsys, case):
    monkeypatch.setattr(installer, "LAYER", source / "layer")
    monkeypatch.setattr(installer, "START_S", 1.5)
    monkeypatch.setattr(installer, "START_STEP_S", 0.05)
    state = {"up": "active", "does not answer": "active"}.get(case, "failed")
    script(tmp_path / "bin/systemctl", f'[ "$2" != is-active ] || echo {state}\n')
    assert shutil.which("systemctl") == str(tmp_path / "bin/systemctl")  # never the desktop's own

    class Page(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def do_GET(self):
            self.send_response(200)
            self.send_header("Ygg-Layer-Brain", "unknown")
            self.end_headers()

    server = None
    if case in ("up", "another layer has the port"):
        server = ThreadingHTTPServer(("127.0.0.1", 0), Page)
        threading.Thread(target=server.serve_forever, args=(0.05,), daemon=True).start()
        port = server.server_address[1]
    elif case == "port taken":
        other = listener()
        port = other.getsockname()[1]
    else:
        port = free_port()
    user_home(isolated, config=json.dumps({"port": port}))
    run = installer.Installer(Paths(str(isolated)), real=True)
    options = {"door": "https://home.example", "page": None, "brand": None}
    try:
        if case == "up":
            run.install(options, True)
            assert "installed " in capsys.readouterr().out
        else:
            with pytest.raises(SystemExit) as stopped:
                run.install(options, True)
            said = str(stopped.value)
            assert "the layer does not run" in said and "installed " not in capsys.readouterr().out, said
            assert (f"port {port} on this computer is taken" in said) is (case != "does not answer"), said
    finally:
        if server:
            server.shutdown()
            server.server_close()
        if case == "port taken":
            other.close()
    assert "RestartPreventExitStatus=78" in (isolated / ".config/systemd/user/ygg-layer.service").read_text()


def test_only_our_snapshots_are_removed(source, isolated):
    shell = SHELL.replace('{"id":"omarchy.agents"}', '{"id":"omarchy.agents","syncMode":"On","syncDir":"~/Sync/agents"}')
    user_home(isolated, shell=shell)
    install(source, isolated, "install")
    folder = isolated / "Sync/agents"
    folder.mkdir(parents=True)
    (folder / "yggdrasil-studio.json").write_text('{"deviceId": "yggdrasil-studio", "providers": {}}')
    (folder / "yggdrasil-mine.json").write_text('{"deviceId": "my-laptop", "providers": {}}')
    (folder / "yggdrasil-half.json").write_text('{"deviceId": ')
    install(source, isolated, "uninstall")
    assert sorted(p.name for p in folder.iterdir()) == ["yggdrasil-half.json", "yggdrasil-mine.json"]


def test_old_releases_are_removed(source, isolated):
    user_home(isolated)
    for _ in range(installer.KEEP_RELEASES + 3):
        install(source, isolated, "install")
    data = isolated / ".local/share/yggdrasil/layer"
    releases = sorted(p.name for p in (data / "releases").iterdir())
    assert len(releases) == installer.KEEP_RELEASES
    assert os.path.basename(os.readlink(data / "current")) in releases
    assert os.path.basename(os.readlink(data / "previous")) in releases


# ---------------------------------------------------------------- finding the root, and refusing without one

def run_main(source, home, monkeypatch, capsys, *args):
    """The installer in this process (so that no port of this computer is looked at)."""
    monkeypatch.setattr(installer, "LAYER", source / "layer")
    try:
        installer.main([*args, "--root", str(home)])
    except SystemExit as stopped:
        return False, str(stopped) + capsys.readouterr().out
    return True, capsys.readouterr().out


DEAD = "http://127.0.0.1:1"


@pytest.mark.parametrize("case, says", [
    ("nothing", "no Yggdrasil root answers on this computer. Install one first"),
    ("no app", "but its app does not"),
    ("joined", "is joined to another computer's tree"),
    ("wrong address", f"no Yggdrasil root answers at {DEAD}"),
])
def test_without_a_root_nothing_is_changed(source, isolated, fake, monkeypatch, capsys, case, says):
    user_home(isolated)
    before = files(isolated)
    args = {"no app": ["--brain", fake.url, "--app", DEAD], "wrong address": ["--brain", DEAD]}.get(case, [])
    if case == "joined":
        fake.brain_says = lambda: {"name": "elm", "home": "oak", "load": {}}
        monkeypatch.setattr(discover, "BRAIN_PORTS", (fake.port,))
    ok, out = run_main(source, isolated, monkeypatch, capsys, "install", *args)
    assert not ok and says in out and discover.QUICK_START in out and "Nothing was changed" in out, out
    assert files(isolated) == before


def test_the_root_is_found_by_its_files(source, isolated, fake, monkeypatch, capsys):
    user_home(isolated)
    (isolated / ".config/bifrost").mkdir(parents=True)
    (isolated / ".config/bifrost/app.env").write_text(f"PORT={fake.port}\nOPENCODE_URL={fake.url}\n")
    ok, out = run_main(source, isolated, monkeypatch, capsys, "install")
    assert ok and f"root: brain {fake.url}, app {fake.url}" in out, out
    written = json.loads((isolated / ".config/yggdrasil/layer.json").read_text())
    assert "brain" not in written and "app" not in written  # found, so found again when it moves


def test_an_update_goes_on_while_the_root_is_stopped(source, isolated, monkeypatch, capsys):
    user_home(isolated)
    install(source, isolated, "install")
    ok, out = run_main(source, isolated, monkeypatch, capsys, "install", "--brain", DEAD, "--app", DEAD)
    assert ok and "updating anyway" in out and "installed" in out, out


def test_a_door_given_by_hand_needs_no_app(source, isolated, fake, monkeypatch, capsys):
    user_home(isolated)
    ok, out = run_main(source, isolated, monkeypatch, capsys, "install", "--brain", fake.url, "--app", DEAD,
                       "--door", "https://oak.example")
    assert ok, out


@pytest.mark.parametrize("case, says", [
    ("root user", "do not run this as root"),
    ("no omarchy", "omarchy-shell was not found"),
    ("panel rejected", "does not pass this Omarchy's plugin check (omarchy-plugin-validate: schema changed)"),
    ("not an address", "--brain takes an address"),
])
def test_the_installer_refuses_in_one_sentence(source, isolated, fake, tmp_path, monkeypatch, capsys, case, says):
    user_home(isolated)
    before = files(isolated)
    args = ["--brain", fake.url, "--app", fake.url]
    if case == "root user":
        monkeypatch.setattr(os, "geteuid", lambda: 0)
    elif case == "no omarchy":
        real = shutil.which
        monkeypatch.setattr(shutil, "which", lambda name, *a, **kw: None if name == "omarchy-shell" else real(name, *a, **kw))
    elif case == "panel rejected":
        (tmp_path / "plugin-broken").touch()
    else:
        args = ["--brain", "nonsense"]
    ok, out = run_main(source, isolated, monkeypatch, capsys, "install", *args)
    assert not ok and says in out and "Nothing was changed" in out and len(out.strip().splitlines()) == 1, out
    assert files(isolated) == before
    if case == "panel rejected":  # what the sentence advises does work
        ok, out = run_main(source, isolated, monkeypatch, capsys, "install", "--no-panel", *args)
        assert ok, out
        assert not (isolated / ".config/omarchy/plugins/yggdrasil.roots").exists()


# ---------------------------------------------------------------- the root's own uninstall, and the command

def root_uninstall(home):
    """What `install.sh --uninstall` of a root deletes, of what the layer also uses."""
    for rel in (".config/yggdrasil", ".local/share/yggdrasil"):
        shutil.rmtree(home / rel, ignore_errors=True)


def kept_program(home, command):
    out = subprocess.run(["sh", str(home / ".local/state/yggdrasil/layer-install/program/install.sh"), command, "--root", str(home)],
                         capture_output=True, text=True, timeout=60, env=child_env())
    assert out.returncode == 0, out.stdout + out.stderr
    return out.stdout


def without_the_root(state):
    return {k: v for k, v in state.items() if not k.startswith((".local/share/yggdrasil", ".config/yggdrasil"))}


@pytest.mark.parametrize("again", [False, True])
def test_uninstall_works_after_the_roots_own_uninstall(source, isolated, again):
    user_home(isolated)
    before = files(isolated)
    install(source, isolated, "install")
    install(source, isolated, "install")  # with a release before it
    root_uninstall(isolated)
    assert not (isolated / ".local/share/yggdrasil").exists()
    if again:  # the root is put back and the layer installed over what stayed
        install(source, isolated, "install")
        assert (isolated / ".local/share/yggdrasil/layer/current/service/ygg-layer").is_file()
    assert "removed" in kept_program(isolated, "uninstall")
    assert without_the_root(files(isolated)) == without_the_root(before)


def test_a_record_kept_by_an_earlier_release_is_moved(source, isolated):
    user_home(isolated)
    before = files(isolated)
    install(source, isolated, "install")
    new = isolated / ".local/state/yggdrasil/layer-install/installed.json"
    old = isolated / ".local/share/yggdrasil/layer/installed.json"
    assert new.is_file() and not old.exists()
    old.write_bytes(new.read_bytes())
    shutil.rmtree(new.parent)  # as a release before this one leaves it
    assert "not installed" not in install(source, isolated, "install")
    assert new.is_file() and not old.exists()
    install(source, isolated, "uninstall")
    assert files(isolated) == before


def test_what_is_left_without_its_program_rests_and_says_nothing(source, isolated):
    user_home(isolated)
    install(source, isolated, "install")
    program = isolated / ".local/share/yggdrasil/layer/current/service/ygg-layer"
    unit = (isolated / ".config/systemd/user/ygg-layer.service").read_text()
    # not Condition*=: systemd does not look at those when it restarts a unit
    assert f'ExecCondition=/usr/bin/test -x "{program}"' in unit and "Restart=on-failure" in unit
    assert program.stat().st_mode & 0o111
    root_uninstall(isolated)
    hook = subprocess.run(["bash", str(isolated / ".config/omarchy/hooks/post-update.d/ygg-layer")], capture_output=True, text=True, timeout=30, env=child_env())
    assert (hook.returncode, hook.stdout, hook.stderr) == (0, "", "")


def test_the_command_is_on_the_path_while_installed(source, isolated, fake):
    user_home(isolated)
    link = isolated / ".local/bin/ygg-layer"
    install(source, isolated, "install")
    assert os.readlink(link) == str(isolated / ".local/share/yggdrasil/layer/current/service/ygg-layer")
    env = child_env(HOME=isolated, PYTHONDONTWRITEBYTECODE="1")
    out = subprocess.run([str(link), "version"], env=env, capture_output=True, text=True, timeout=30)
    assert out.returncode == 0 and out.stdout.strip() == "1.0.0", out.stdout + out.stderr
    install(source, isolated, "uninstall")
    assert not link.exists() and not link.is_symlink()


def test_a_ygg_layer_of_the_users_own_stays(source, isolated):
    user_home(isolated)
    link = isolated / ".local/bin/ygg-layer"
    link.parent.mkdir(parents=True)
    link.write_text("mine")
    before = files(isolated)
    assert "is yours and is left alone" in install(source, isolated, "install")
    assert link.read_text() == "mine"
    install(source, isolated, "uninstall")
    assert files(isolated) == before


def test_a_page_the_app_does_not_have_is_said_at_install(source, isolated, fake):
    user_home(isolated)
    fake.app_layer = (200, "This page could not be found.")
    args = ["install", "--door", fake.url, "--page", f"{fake.url}/layer"]
    assert "has no /layer page yet" in install(source, isolated, *args)
    fake.app_layer = (200, '<main data-layer="1">')
    assert "has no /layer page yet" not in install(source, isolated, *args)


# ---------------------------------------------------------------- two roots, and another HOME

def chosen(home):
    said = json.loads((home / ".local/state/yggdrasil/layer/root.json").read_text())
    return {"name": said["name"], "brain": said["brain"]}


def app_env(home, fake):
    path = home / ".config/bifrost/app.env"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(f"PORT={fake.port}\nOPENCODE_URL={fake.url}\n")


def test_the_root_of_the_install_is_kept_until_another_is_named(source, isolated, fake, monkeypatch, capsys):
    other = Fake()
    other.home = dict(other.home, name="birch", main="ses_birch")
    other.start()
    try:
        user_home(isolated)
        app_env(isolated, fake)
        assert run_main(source, isolated, monkeypatch, capsys, "install")[0]
        assert chosen(isolated) == {"name": "oak", "brain": fake.url}
        # the first root is down and the second runs: a plain second run does not change over
        monkeypatch.setattr(discover, "BRAIN_PORTS", (other.port,))
        monkeypatch.setattr(discover, "APP_PORTS", (other.port,))
        app_env(isolated, other)
        fake.stop()
        ok, out = run_main(source, isolated, monkeypatch, capsys, "install")
        assert ok and "updating anyway" in out, out
        assert f"another one, birch, answers at {other.url}" in out and f"--brain {other.url}" in out, out
        assert chosen(isolated) == {"name": "oak", "brain": fake.url}
        # named, it does
        ok, out = run_main(source, isolated, monkeypatch, capsys, "install", "--brain", other.url)
        assert ok, out
        assert chosen(isolated) == {"name": "birch", "brain": other.url}
        # with both given by hand, then another brain alone: the app of before goes with its root
        fake.start()
        assert run_main(source, isolated, monkeypatch, capsys, "install", "--brain", other.url, "--app", other.url)[0]
        monkeypatch.setattr(discover, "BRAIN_PORTS", (fake.port,))
        monkeypatch.setattr(discover, "APP_PORTS", (fake.port,))
        app_env(isolated, fake)
        ok, out = run_main(source, isolated, monkeypatch, capsys, "install", "--brain", fake.url)
        config = json.loads((isolated / ".config/yggdrasil/layer.json").read_text())
        assert ok and chosen(isolated) == {"name": "oak", "brain": fake.url}, out
        assert (config["brain"], config["app"]) == (fake.url, fake.url)
    finally:
        other.stop()


def test_a_renamed_root_is_taken_by_running_the_installer_again(source, isolated, fake, monkeypatch, capsys):
    user_home(isolated)
    app_env(isolated, fake)
    assert run_main(source, isolated, monkeypatch, capsys, "install")[0]
    fake.home = dict(fake.home, name="larch")
    ok, out = run_main(source, isolated, monkeypatch, capsys, "install")
    assert ok and chosen(isolated)["name"] == "larch" and "updating anyway" not in out, out


def test_a_root_renamed_and_moved_is_taken_by_its_main(source, isolated, fake, monkeypatch, capsys):
    user_home(isolated)
    app_env(isolated, fake)
    assert run_main(source, isolated, monkeypatch, capsys, "install")[0]
    fake.stop()
    fake.port = 0
    fake.home = dict(fake.home, name="larch")
    fake.start()
    app_env(isolated, fake)
    ok, out = run_main(source, isolated, monkeypatch, capsys, "install")
    assert ok and chosen(isolated) == {"name": "larch", "brain": fake.url} and "updating anyway" not in out, out


def test_an_older_python_is_one_sentence(source, isolated, tmp_path):
    copy = source / "layer/install.sh"
    text = copy.read_text()
    assert "python=/usr/bin/python3" in text
    copy.write_text(text.replace("/usr/bin/python3", str(tmp_path / "no-system-python")))
    script(tmp_path / "bin/python3", "exit 1\n")  # what an older one answers to the version question
    user_home(isolated)
    before = files(isolated)
    out = subprocess.run([str(copy), "install", "--root", str(isolated)], capture_output=True, text=True, timeout=30, env=child_env())
    assert out.returncode == 1 and out.stderr.count("\n") == 1 and "needs Python 3.11 or newer" in out.stderr, out
    assert "Nothing was changed" in out.stderr and files(isolated) == before


def test_a_full_disk_during_the_panel_copy_is_one_sentence(source, isolated, fake, monkeypatch, capsys):
    user_home(isolated)
    real = shutil.copytree

    def full(src, dst, *a, **kw):
        raise OSError(errno.ENOSPC, "No space left on device", str(dst))

    def tree(src, dst, *a, **kw):  # the copy of the panel into Omarchy's folder, file by file
        if "omarchy/plugins" in str(dst):
            kw["copy_function"] = full
        return real(src, dst, *a, **kw)

    monkeypatch.setattr(shutil, "copytree", tree)
    ok, out = run_main(source, isolated, monkeypatch, capsys, "install", "--brain", fake.url, "--app", fake.url)
    said = out.split("ygg-layer: ")[1].splitlines()[0]
    assert not ok and said.startswith("install stopped halfway: No space left on device (") and "[" not in said, out


@pytest.mark.parametrize("command", ["install", "uninstall", "rollback"])
def test_another_home_over_the_persons_own_folders_is_refused(source, isolated, fake, tmp_path, monkeypatch, capsys, command):
    # a made-up "own home" (in the account's place), so that even a broken guard touches nothing real
    own = tmp_path / "own"
    own.mkdir()
    user_home(own)
    monkeypatch.setattr(installer.pwd, "getpwuid", lambda uid: SimpleNamespace(pw_dir=str(own)))
    monkeypatch.setenv("XDG_CONFIG_HOME", str(own / ".config"))
    monkeypatch.setattr(installer, "LAYER", source / "layer")
    before = files(own), files(isolated)
    args = ["--brain", fake.url, "--app", fake.url] if command == "install" else []
    with pytest.raises(SystemExit) as stopped:
        installer.main([command, *args])
    said = str(stopped.value)
    assert "HOME is not your own home folder" in said and "Nothing was changed." in said and "\n" not in said
    assert (files(own), files(isolated)) == before

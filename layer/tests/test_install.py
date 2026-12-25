"""Install, update, roll back, uninstall in a scratch home, compared byte for byte."""
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from conftest import LAYER, free_port, until, validate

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


def install(source, home, *args, ok=True):
    out = subprocess.run([str(source / "layer/install.sh"), *args, "--root", str(home)], capture_output=True, text=True, timeout=60)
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
    assert config == {"door": "https://mine.example", "desktop": True}
    assert bar(isolated)[0][1]["syncDir"] == "~/Sync/agents"
    (isolated / "Sync/agents").mkdir(parents=True)
    (isolated / "Sync/agents/yggdrasil-studio.json").write_text('{"providers":{}}')
    install(source, isolated, "uninstall")
    after = files(isolated)
    after.pop("Sync"), after.pop("Sync/agents")
    before[".config/yggdrasil/layer.json"] = (before[".config/yggdrasil/layer.json"][0], after[".config/yggdrasil/layer.json"][1])
    assert after == before


def test_sync_that_was_off_is_turned_on_and_put_back(source, isolated):
    shell = SHELL.replace('{"id":"omarchy.agents"}', '{"id":"omarchy.agents","syncMode":"Off","syncDir":"~/Sync/agents"}')
    user_home(isolated, shell=shell)
    install(source, isolated, "install", "--no-panel")  # the total does not need the panel
    assert bar(isolated)[0][1] == {"id": "omarchy.agents", "syncMode": "On", "syncDir": "~/Sync/agents"}
    (isolated / "Sync/agents").mkdir(parents=True)
    for name in ("yggdrasil-studio.json", "my-desk.json"):
        (isolated / "Sync/agents" / name).write_text('{"providers":{}}')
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
    for folder in ("releases",):
        assert not any((isolated / ".local/share/yggdrasil/layer" / folder).iterdir())
    shutil.rmtree(isolated / ".local/share/yggdrasil/layer")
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
    env = dict(os.environ, HOME=str(isolated), PYTHONDONTWRITEBYTECODE="1")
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

"""Install, update, roll back, uninstall. Every user file touched is backed up first with a date,
and uninstall puts back exactly what was there.

With --root the whole thing happens in a scratch home: no systemd, no running shell."""
import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

from . import VERSION, agents, menu, page
from .config import Paths, load_config, page_url, read_json, write_atomic, write_json

PANEL_ID = "yggdrasil.roots"
KEEP_RELEASES = 5
LAYER = Path(__file__).resolve().parents[2]  # layer/ in the source tree, releases/<id>/ once installed


def fail(message):
    sys.exit(f"ygg-layer: {message}")


def sha(data):
    return hashlib.sha256(data).hexdigest()


def read_bytes(path):
    try:
        return path.read_bytes()
    except FileNotFoundError:
        return None


class Installer:
    def __init__(self, paths, real):
        self.paths, self.real = paths, real  # real: the live desktop, not a scratch home
        self.releases = paths.data / "releases"
        self.current, self.previous = paths.data / "current", paths.data / "previous"
        self.record_file = paths.data / "installed.json"
        self.stamp = time.strftime("%Y%m%d-%H%M%S")

    # ------------------------------------------------------------ helpers

    def backup(self, path):
        """A dated copy of a user file before it is touched; its path, or None."""
        if not path.exists():
            return None
        folder = self.paths.backups / self.stamp
        folder.mkdir(parents=True, exist_ok=True, mode=0o700)
        target = folder / path.name
        n = 1
        while target.exists():
            n += 1
            target = folder / f"{path.name}.{n}"
        if path.is_dir():
            shutil.copytree(path, target, symlinks=True)
        else:
            shutil.copy2(path, target)
        return str(target)

    def missing_dirs(self):
        """Folders that are not there yet: uninstall takes them away again."""
        p = self.paths
        wanted = [p.data, p.state, p.config.parent, p.menu.parent, p.plugin.parent, p.hook.parent, p.unit.parent, p.shell_json.parent]
        out = set()
        for folder in wanted:
            while folder != p.home and folder != folder.parent and not folder.exists():
                out.add(str(folder))
                folder = folder.parent
        return out

    def command(self, argv, check=False):
        try:
            out = subprocess.run(argv, capture_output=True, text=True, timeout=60)
        except (OSError, subprocess.SubprocessError) as e:
            if check:
                fail(f"{argv[0]}: {e}")
            return
        if out.returncode:
            text = (out.stderr or out.stdout).strip()
            if check:
                fail(f"{' '.join(argv)}: {text}")
            print(f"note: {' '.join(argv)}: {text}")

    def systemctl(self, *args):
        if self.real:
            self.command(["systemctl", "--user", *args])

    def rescan_shell(self):
        if self.real and shutil.which("omarchy-shell"):
            self.command(["omarchy-shell", "-q", "shell", "rescanPlugins"])

    def point(self, link, release):
        tmp = link.with_name(link.name + ".new")
        tmp.unlink(missing_ok=True)
        tmp.symlink_to(os.path.join("releases", release))
        os.replace(tmp, link)

    def release_of(self, link):
        return os.path.basename(os.readlink(link)) if link.is_symlink() else None

    # ------------------------------------------------------------ release

    def make_release(self, cfg, panel):
        source_plugin = LAYER / "omarchy/plugin"
        if panel and not (source_plugin / "manifest.json").is_file():
            fail("the panel plugin is not in this source tree (layer/omarchy/plugin); --no-panel installs without it")
        git = shutil.which("git")
        commit = ""
        if git:
            out = subprocess.run([git, "-C", str(LAYER), "rev-parse", "--short", "HEAD"], capture_output=True, text=True)
            commit = out.stdout.strip() if out.returncode == 0 else ""
        base = "-".join(x for x in (self.stamp, commit) if x)
        release, n = base, 1
        while (self.releases / release).exists():
            n += 1
            release = f"{base}.{n}"
        target = self.releases / release
        ignore = shutil.ignore_patterns("__pycache__", "*.pyc", "tests", "*.test.mjs")
        shutil.copytree(LAYER / "service", target / "service", ignore=ignore)
        if (LAYER / "tokens").is_dir():
            shutil.copytree(LAYER / "tokens", target / "tokens", ignore=ignore)
        shutil.copy2(LAYER / "install.sh", target / "install.sh")
        if panel:
            shutil.copytree(source_plugin, target / "omarchy/plugin", ignore=ignore)
            if shutil.which("omarchy-plugin-validate"):
                out = subprocess.run(["omarchy-plugin-validate", str(target / "omarchy/plugin")], capture_output=True, text=True)
                if out.returncode:
                    shutil.rmtree(target)
                    fail(f"the panel does not pass Omarchy's plugin check: {(out.stderr or out.stdout).strip()}")
        tree = page.tree_svg(LAYER.parent / "branch/components/ygg.tsx")
        if not tree and (LAYER / "tree.svg").is_file():
            tree = (LAYER / "tree.svg").read_text(encoding="utf-8")
        if tree:
            (target / "tree.svg").write_text(tree, encoding="utf-8")
        # the brand mark: from the brand folder, else the one of the release before
        brand = Path(cfg["brand"]).expanduser() if cfg["brand"] else None
        marks = [brand / f"{cfg['mark']}-16-mono.svg", brand / f"{cfg['mark']}-mono.svg"] if brand else []
        mark = next((m for m in [*marks, self.current / "mark.svg"] if m.is_file()), None)
        if mark:
            shutil.copyfile(mark, target / "mark.svg")
        return release

    def copy_panel(self, release):
        source = self.releases / release / "omarchy/plugin"
        if not source.is_dir():
            return False
        if self.paths.plugin.is_dir():
            shutil.rmtree(self.paths.plugin)
        shutil.copytree(source, self.paths.plugin)
        return True

    # ------------------------------------------------------------ shell.json

    def shell_source(self):
        """(bytes of the user's shell.json or None, the config to edit or None)."""
        raw = read_bytes(self.paths.shell_json)
        text = raw
        if raw is None or not raw.strip():
            # without a user file Omarchy runs on its defaults: ours must start from them
            text = read_bytes(Path(os.environ.get("OMARCHY_PATH") or "/usr/share/omarchy") / "config/omarchy/shell.json")
        try:
            data = json.loads(text) if text else None
        except ValueError:
            data = None
        return raw, data if isinstance(data, dict) else None

    def place_bar(self, record, cfg, widget):
        """Put the mark on the bar beside Agents (`widget`) and turn Omarchy's own Agents sync on."""
        raw, data = self.shell_source()
        if data is None:
            print("note: shell.json could not be read; put the widget on the bar yourself: omarchy bar put yggdrasil.roots")
            return
        before = json.dumps(data, sort_keys=True)
        bar = data.setdefault("bar", {})
        layout = bar.setdefault("layout", {})
        sections = [s for s in layout.values() if isinstance(s, list)]
        entry_id = lambda x: x.get("id") if isinstance(x, dict) else x
        if widget and not any(entry_id(x) == PANEL_ID for s in sections for x in s):
            mark = self.current / "mark.svg"
            entry = {"id": PANEL_ID, "snapshotPath": str(self.paths.snapshot), "markPath": str(mark) if mark.is_file() else ""}
            spot = next(((s, i + 1) for s in sections for i, x in enumerate(s) if entry_id(x) == "omarchy.agents"), None)
            if spot:
                spot[0].insert(spot[1], entry)
            else:
                layout.setdefault("right", []).append(entry)
        for s in sections:
            for i, x in enumerate(s):
                if x == "omarchy.agents":
                    s[i] = {"id": x}
        entry = agents.agents_entry(data)
        if entry is not None:
            # the collector's folder: the config's `sync_dir`, else the one already set, else ours
            ours = self.paths.state / "agents-sync"
            folder = str(cfg.get("sync_dir") or entry.get("syncDir") or "").strip() or str(ours)
            if (entry.get("syncMode"), entry.get("syncDir")) != ("On", folder):
                before_sync = {"mode": entry.get("syncMode"), "dir": entry.get("syncDir")}
                record.setdefault("sync", before_sync)["set"] = folder
                if folder == str(ours):
                    ours.mkdir(parents=True, exist_ok=True)
                entry.update(syncMode="On", syncDir=folder)
        if json.dumps(data, sort_keys=True) == before and raw is not None:
            return  # already in place: a file the user arranged stays as it is
        saved = self.backup(self.paths.shell_json)
        record.setdefault("shell", {"existed": raw is not None, "backup": saved})
        new = (json.dumps(data, indent=2, ensure_ascii=False) + "\n").encode("utf-8")
        write_atomic(self.paths.shell_json, new, self.paths.shell_json.stat().st_mode & 0o777 if raw is not None else 0o644)
        record["shell"]["written"] = sha(new)

    def unplace_panel(self, record):
        shell, path = record.get("shell"), self.paths.shell_json
        raw = read_bytes(path)
        if not shell or raw is None:
            return
        self.backup(path)
        if sha(raw) == shell.get("written"):  # nothing changed since: the very bytes from before
            if not shell["existed"]:
                path.unlink()
            else:
                write_atomic(path, Path(shell["backup"]).read_bytes(), path.stat().st_mode & 0o777)
            return
        try:  # changed since (the user, or Omarchy): take out only what is ours
            data = json.loads(raw)
            for section in data["bar"]["layout"].values():
                section[:] = [x for x in section if (x.get("id") if isinstance(x, dict) else x) != PANEL_ID]
        except (ValueError, KeyError, TypeError, AttributeError):
            print("note: shell.json could not be read; left as it is")
            return
        entry, sync = agents.agents_entry(data), record.get("sync")
        if sync and entry and (entry.get("syncMode"), entry.get("syncDir")) == ("On", sync.get("set")):
            for key, old in (("syncMode", sync.get("mode")), ("syncDir", sync.get("dir"))):
                if old is None:
                    entry.pop(key, None)
                else:
                    entry[key] = old
        write_atomic(path, (json.dumps(data, indent=2, ensure_ascii=False) + "\n").encode("utf-8"), path.stat().st_mode & 0o777)

    # ------------------------------------------------------------ the four commands

    def write_config(self, record, options):
        path = self.paths.config
        raw = read_bytes(path)
        user = read_json(path) if raw is not None else {}
        if not isinstance(user, dict):
            fail(f"{path} is not a JSON object; fix or move it first")
        new = dict(user, desktop=True, **{k: v for k, v in options.items() if v})
        if new != user:
            saved = self.backup(path)
            record.setdefault("config", {"existed": raw is not None, "backup": saved})
            write_json(path, new)
            record["config"]["written"] = sha(path.read_bytes())
        os.chmod(path, 0o600)

    def write_unit_and_hook(self, record):
        program = self.current / "service/ygg-layer"
        unit = (
            "[Unit]\nDescription=Yggdrasil layer (read-only: roots to the Omarchy desktop)\n\n"
            f'[Service]\nExecStart="{program}" serve\nRestart=on-failure\nRestartSec=5\nNice=5\nMemoryHigh=400M\n\n'
            "[Install]\nWantedBy=default.target\n"
        )
        hook = f'#!/bin/bash\n# Yggdrasil layer: check the desktop pieces after an Omarchy update\n"{program}" check || true\n'
        for key, path, text, mode in (("unit", self.paths.unit, unit, 0o644), ("hook", self.paths.hook, hook, 0o755)):
            old = read_bytes(path)
            if old != text.encode():
                saved = self.backup(path)
                record.setdefault(key, {"existed": old is not None, "backup": saved})
                path.parent.mkdir(parents=True, exist_ok=True)
                write_atomic(path, text, mode)

    def install(self, options, panel):
        record = read_json(self.record_file)
        first = record is None
        missing = self.missing_dirs()
        record = record or {"dirs": [], "menu_existed": self.paths.menu.exists(), "panel_before": None}
        cfg = load_config(self.paths)
        cfg.update({k: v for k, v in options.items() if v})
        self.releases.mkdir(parents=True, exist_ok=True)
        release = self.make_release(cfg, panel)  # everything that can fail on the source comes first
        record["dirs"] = sorted(set(record["dirs"]) | missing)
        old = self.release_of(self.current)
        if old:
            self.point(self.previous, old)
        self.point(self.current, release)
        self.paths.state.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.write_config(record, options)
        if panel:
            if first and self.paths.plugin.exists():
                record["panel_before"] = self.backup(self.paths.plugin)
        self.place_bar(record, cfg, widget=panel and self.copy_panel(release))
        if not self.paths.menu.exists() or menu.check(self.paths.menu)[0]:
            self.backup(self.paths.menu)
        ok, note = menu.write_rows(self.paths.menu, menu.rows_for(read_json(self.paths.snapshot), page_url(load_config(self.paths))))
        if not ok:
            print(f"note: {note}")
        self.write_unit_and_hook(record)
        write_json(self.record_file, record)
        keep = {release, old}
        for stale in sorted((p.name for p in self.releases.iterdir()), reverse=True)[KEEP_RELEASES:]:
            if stale not in keep:
                shutil.rmtree(self.releases / stale)
        self.rescan_shell()
        self.systemctl("daemon-reload")
        self.systemctl("enable", "ygg-layer.service")
        self.systemctl("restart", "ygg-layer.service")
        print(f"installed {VERSION} as release {release}")
        if not self.real:
            print("scratch home: nothing started, the running desktop was not touched")

    def rollback(self):
        now, before = self.release_of(self.current), self.release_of(self.previous)
        if not before or not (self.releases / before).is_dir():
            fail("there is no earlier release to go back to")
        self.point(self.current, before)
        self.point(self.previous, now)
        if self.paths.plugin.exists() or (self.releases / before / "omarchy/plugin").is_dir():
            self.copy_panel(before)
        self.rescan_shell()
        self.systemctl("restart", "ygg-layer.service")
        print(f"back on release {before} (was {now})")

    def uninstall(self):
        record = read_json(self.record_file)
        if record is None:
            fail("nothing installed here")
        self.systemctl("disable", "--now", "ygg-layer.service")
        # where the collector may have written, read before the config and shell.json go back
        set_up = [agents.sync_dir(self.paths, on_only=False), load_config(self.paths).get("sync_dir")]
        for key, path in (("unit", self.paths.unit), ("hook", self.paths.hook), ("config", self.paths.config)):
            entry = record.get(key)
            if not entry:
                continue
            if key == "config":
                self.backup(path)  # it may hold the user's own settings by now
            if entry["existed"]:
                shutil.copy2(entry["backup"], path)
            else:
                path.unlink(missing_ok=True)
        if self.paths.plugin.is_dir():
            shutil.rmtree(self.paths.plugin)
        if record.get("panel_before"):
            shutil.copytree(record["panel_before"], self.paths.plugin, symlinks=True)
        self.unplace_panel(record)
        for folder in filter(None, set_up):
            for f in Path(folder).expanduser().glob(agents.PREFIX + "*.json"):
                f.unlink()
        self.backup(self.paths.menu)
        if not menu.remove_rows(self.paths.menu, created=not record["menu_existed"]):
            print("note: the menu block is damaged; remove the yggdrasil lines from omarchy-menu.jsonc by hand")
        shutil.rmtree(self.paths.data, ignore_errors=True)
        shutil.rmtree(self.paths.state, ignore_errors=True)
        for made in sorted(record["dirs"], key=len, reverse=True):
            try:
                os.rmdir(made)
            except OSError:
                pass  # not empty: someone else uses it now
        self.rescan_shell()
        self.systemctl("daemon-reload")
        print(f"removed; backups are in {self.paths.backups}")


def main(argv=None):
    parser = argparse.ArgumentParser(prog="install.sh", description="Install or remove the Yggdrasil layer.")
    parser.add_argument("command", nargs="?", default="install", choices=["install", "rollback", "uninstall"])
    parser.add_argument("--root", help="a scratch home: nothing outside it is touched")
    parser.add_argument("--door", help="the app address links are built from")
    parser.add_argument("--page", help="the address of the /layer page")
    parser.add_argument("--brand", help="the folder with the brand mark")
    parser.add_argument("--no-panel", action="store_true", help="install without the bar widget")
    args = parser.parse_args(argv)
    installer = Installer(Paths(args.root), real=not args.root)
    if args.command == "install":
        installer.install({"door": args.door, "page": args.page, "brand": args.brand}, not args.no_panel)
    else:
        getattr(installer, args.command)()


if __name__ == "__main__":
    main()

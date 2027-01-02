"""Install, update, roll back, uninstall. Every user file touched is backed up first with a date,
and uninstall puts back exactly what was there.

The one rule: uninstall never loses a later change of the user's. So every change is recorded in
installed.json (state folder, layer-install/) before it is made (a broken-off install can then be undone), and a user file that
was changed since keeps its changes and loses only what is ours.

With --root the whole thing happens in a scratch home: no systemd, no running shell."""
import argparse
import errno
import hashlib
import http.client
import json
import os
import pwd
import re
import shutil
import socket
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path
from urllib.parse import urlsplit

from . import VERSION, agents, discover, menu, page
from .config import Paths, become, config_problem, load_config, page_url, read_json, write_atomic, write_json

PANEL_ID = "yggdrasil.roots"
KEEP_RELEASES = 5
START_S, START_STEP_S = 15, 1.0  # how long the service has to answer after a start
LAYER = Path(__file__).resolve().parents[2]  # layer/ in the source tree, releases/<id>/ once installed
OMARCHY_TOOLS = ("omarchy-shell", "omarchy-plugin-validate")  # what the desktop part stands on


def fail(message):
    sys.exit(f"ygg-layer: {message}")


def sha(data):
    return hashlib.sha256(data).hexdigest()


def read_bytes(path):
    try:
        return path.read_bytes()
    except FileNotFoundError:
        return None


def present(path):
    return path.exists() or path.is_symlink()


def clear(path):
    """Take away a file, a folder, or a link (never what it points to)."""
    if path.is_symlink() or path.is_file():
        path.unlink()
    elif path.is_dir():
        shutil.rmtree(path)


def files_of(folder):
    return {str(f.relative_to(folder)): f.read_bytes() for f in folder.rglob("*") if f.is_file() and "__pycache__" not in f.parts}


def layer_answers(port):
    """Is there a layer page on that port?"""
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=3)
    try:
        conn.request("GET", "/layer")
        return conn.getresponse().getheader("Ygg-Layer-Brain") is not None
    except (OSError, http.client.HTTPException):
        return False
    finally:
        conn.close()


def port_taken(port):
    with socket.socket() as s:
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            s.bind(("127.0.0.1", port))
        except OSError as error:
            return error.errno == errno.EADDRINUSE
    return False


def number(version):
    return tuple(int(x) for x in version.split(".") if x.isdigit())


def version_in(release):
    """The version of the release installed in that folder; "" when there is none to read."""
    try:
        text = (release / "service/ygglayer/__init__.py").read_text(encoding="utf-8")
    except OSError:
        return ""
    found = re.search(r'^VERSION = "([0-9.]+)"', text, re.M)
    return found.group(1) if found else ""


def panel_print(files):
    """One mark for a panel's files, kept in the record: ours is known when its release is gone."""
    return sha("".join(f"{name}\0{sha(data)}\n" for name, data in sorted(files.items())).encode())


class Installer:
    def __init__(self, paths, real):
        self.paths, self.real = paths, real  # real: the live desktop, not a scratch home
        self.releases = paths.data / "releases"
        self.current, self.previous = paths.data / "current", paths.data / "previous"
        self.stamp = time.strftime("%Y%m%d-%H%M%S")
        self.chosen = None  # the root this install is for, when `find_root` saw it

    # ------------------------------------------------------------ helpers

    def load(self):
        """The record of what this installer changed, wherever a release before this one kept it."""
        for path in (self.paths.record, self.paths.old_record):
            record = read_json(path)
            if record is not None:
                return record
        return None

    def save(self, record):
        write_json(self.paths.record, record)
        self.paths.old_record.unlink(missing_ok=True)

    def backup(self, path, link=False):
        """A dated copy of a user file before it is touched; its path, or None.
        `link`: a linked folder is kept as the link it is."""
        if not (present(path) if link else path.exists()):
            return None
        folder = self.paths.backups / self.stamp
        folder.mkdir(parents=True, exist_ok=True, mode=0o700)
        target = folder / path.name
        n = 1
        while present(target):
            n += 1
            target = folder / f"{path.name}.{n}"
        if link and path.is_symlink():
            target.symlink_to(os.readlink(path))
        elif path.is_dir():
            shutil.copytree(path, target, symlinks=True)
        else:
            shutil.copy2(path, target)
        return str(target)

    # ------------------------------------------------------------ user files

    def seen(self, record, key, raw):
        """Look at a file we changed before. `ours`: its states that are the original plus our changes
        only; found in another one, the user changed it. Gone: they removed it, and that stands."""
        entry = record.get(key)
        if entry and raw is None:
            del record[key]
        elif entry and sha(raw) not in entry["ours"]:
            entry["edited"] = True

    def change(self, record, key, path, raw, new, mode, **more):
        """Back up, record, then write: uninstall can undo it however far this got."""
        saved = self.backup(path)
        entry = record.setdefault(
            key, {"existed": raw is not None, "backup": saved, "ours": [] if raw is None else [sha(raw)], "edited": False}
        )
        entry.update(more)
        if sha(new) not in entry["ours"]:
            entry["ours"].append(sha(new))
        self.save(record)
        path.parent.mkdir(parents=True, exist_ok=True)
        write_atomic(path, new, mode)

    def restore(self, record, key, path, take_out):
        """Undo `change`: the very bytes from before, or, after the user changed it, `take_out` ours."""
        entry, raw = record.get(key), read_bytes(path)
        if not entry or raw is None:
            return
        untouched = not entry["edited"] and sha(raw) in entry["ours"]
        if entry["existed"] and sha(raw) == entry["ours"][0]:
            return  # it already is what it was
        lost = entry["existed"] and not Path(entry["backup"]).is_file()  # asked before a new one is written
        self.backup(path)
        if lost:
            print(f"note: the backup of {path} is gone: only what is ours is taken out of it")
        if lost or not untouched:
            take_out(entry, raw)
        elif entry["existed"]:
            write_atomic(path, Path(entry["backup"]).read_bytes(), path.stat().st_mode & 0o777)
        else:
            Path(os.path.realpath(path)).unlink()  # a link of the user's stays

    def missing_dirs(self):
        """Folders that are not there yet: uninstall takes them away again."""
        p = self.paths
        wanted = [p.data, p.state, p.install, p.link.parent, p.config.parent, p.menu.parent, p.plugin.parent, p.hook.parent,
                  p.unit.parent, p.shell_json.parent]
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

    def check_started(self):
        """systemd says "started" before the service has its port: wait until it answers, and say it when not."""
        if not self.real:
            return
        port, seen, state = load_config(self.paths)["port"], 0, ""
        end = time.monotonic() + START_S
        while time.monotonic() < end and state != "failed" and seen < 2:
            time.sleep(START_STEP_S)
            try:
                state = subprocess.run(["systemctl", "--user", "is-active", "ygg-layer.service"], capture_output=True,
                                       text=True, timeout=10).stdout.strip()
            except (OSError, subprocess.SubprocessError):
                state = ""
            seen = seen + 1 if state == "active" and layer_answers(port) else 0  # twice: it stays up
        if seen >= 2:
            return
        if state != "active" and port_taken(port):
            why = (f'port {port} on this computer is taken by another program. Set another "port" in {self.paths.config} '
                   "and run this again")
        else:
            why = "`systemctl --user status ygg-layer` says why"
        fail(f"the files are installed, but the layer does not run: {why}.")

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
        if (LAYER / "COMMIT").is_file():  # a package says what it was built from
            commit = (LAYER / "COMMIT").read_text(encoding="utf-8").strip()[:12]
        elif git:
            out = subprocess.run([git, "-C", str(LAYER), "rev-parse", "--short", "HEAD"], capture_output=True, text=True)
            commit = out.stdout.strip() if out.returncode == 0 else ""
        # to the millisecond: the names are sorted to find the old ones, so a removed name must not come back
        base = "-".join(x for x in (datetime.now().strftime("%Y%m%d-%H%M%S%f")[:-3], commit) if x)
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
        if commit:
            (target / "COMMIT").write_text(commit + "\n", encoding="utf-8")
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
        # the brand mark: from the user's brand folder, else the package's or the source tree's own,
        # else the one of the release before
        brand = Path(cfg["brand"]).expanduser() if cfg["brand"] else None
        marks = [brand / f"{cfg['mark']}-16-mono.svg", brand / f"{cfg['mark']}-mono.svg"] if brand else []
        marks += [LAYER / "mark.svg", LAYER.parent / "docs/brand" / f"{cfg['mark']}-16-mono.svg", self.current / "mark.svg"]
        mark = next((m for m in marks if m.is_file()), None)
        if mark:
            shutil.copyfile(mark, target / "mark.svg")
        return release

    # ------------------------------------------------------------ the panel

    def panel_is_ours(self, record):
        """A panel we put there, unchanged. Anything else in that place is the user's."""
        plugin = self.paths.plugin
        if plugin.is_symlink() or not plugin.is_dir():
            return False
        found = files_of(plugin)
        return (panel_print(found) in record.get("panels", [])
                or any(found == files_of(source) for source in self.releases.glob("*/omarchy/plugin")))

    def put_panel(self, source):
        """Swap the panel folder for a copy of `source` (None: take it away). Built beside it and
        renamed in, so that a break leaves no half panel; Omarchy ignores folders that start with a dot."""
        plugin = self.paths.plugin
        new, old = plugin.with_name(f".{PANEL_ID}.new"), plugin.with_name(f".{PANEL_ID}.old")
        clear(new), clear(old)
        if source is not None:
            plugin.parent.mkdir(parents=True, exist_ok=True)
            if source.is_symlink():
                new.symlink_to(os.readlink(source))
            else:
                shutil.copytree(source, new, symlinks=True)
        if present(plugin):
            os.rename(plugin, old)
        if source is not None:
            os.rename(new, plugin)
        clear(old)

    def copy_panel(self, record, release):
        source = self.releases / release / "omarchy/plugin"
        if not source.is_dir():
            return False
        if present(self.paths.plugin) and not self.panel_is_ours(record):
            record["panel_before"] = self.backup(self.paths.plugin, link=True)  # theirs: uninstall brings it back
        record["panels"] = sorted(set(record.get("panels", [])) | {panel_print(files_of(source))})
        self.save(record)
        self.put_panel(source)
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
        self.seen(record, "shell", read_bytes(self.paths.shell_json))
        if "shell" not in record and raw is None:
            record.pop("sync", None)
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
            self.turn_sync_on(record, cfg, entry)
        if json.dumps(data, sort_keys=True) == before and raw is not None:
            return  # already in place: a file the user arranged stays as it is
        new = (json.dumps(data, indent=2, ensure_ascii=False) + "\n").encode("utf-8")
        mode = self.paths.shell_json.stat().st_mode & 0o777 if raw is not None else 0o644
        self.change(record, "shell", self.paths.shell_json, read_bytes(self.paths.shell_json), new, mode)

    def turn_sync_on(self, record, cfg, entry):
        """The collector's folder: the config's `sync_dir`, else the one already set, else ours.
        `sync` in the record: the user's own values (they come back) and the folders we set."""
        ours = str(self.paths.state / "agents-sync")
        mode, now = entry.get("syncMode"), entry.get("syncDir")
        folder = str(cfg.get("sync_dir") or now or "").strip() or ours
        sync = record.get("sync")
        if sync:  # a value that is not one we set is the user's later choice
            if mode != "On":
                sync["mode"] = mode
            if now not in sync["sets"]:
                sync["dir"] = now
        if (mode, now) != ("On", folder):
            sync = record.setdefault("sync", {"mode": mode, "dir": now, "sets": []})
            sync["set"] = folder
            if folder not in sync["sets"]:
                sync["sets"].append(folder)
            if folder == ours:
                Path(folder).mkdir(parents=True, exist_ok=True)
            entry.update(syncMode="On", syncDir=folder)

    def shell_without_ours(self, record, raw):
        path = self.paths.shell_json
        try:  # changed since (the user, or Omarchy): take out only what is ours
            data = json.loads(raw)
            before = json.dumps(data, sort_keys=True)
            for section in data["bar"]["layout"].values():
                section[:] = [x for x in section if (x.get("id") if isinstance(x, dict) else x) != PANEL_ID]
        except (ValueError, KeyError, TypeError, AttributeError):
            print("note: shell.json could not be read; left as it is")
            return
        entry, sync = agents.agents_entry(data), record.get("sync")
        if sync and entry and entry.get("syncDir") == sync["set"]:  # still our folder
            keys = [("syncDir", sync["dir"])] + ([("syncMode", sync["mode"])] if entry.get("syncMode") == "On" else [])
            for key, old in keys:
                if old is None:
                    entry.pop(key, None)
                else:
                    entry[key] = old
        if json.dumps(data, sort_keys=True) != before:
            write_atomic(path, (json.dumps(data, indent=2, ensure_ascii=False) + "\n").encode("utf-8"), path.stat().st_mode & 0o777)

    # ------------------------------------------------------------ the four commands

    def find_root(self, options):
        """The root this install is for, before anything is changed. A first install without one stops
        here; an update goes on (the service looks again by itself)."""
        cfg = load_config(self.paths)
        brain = options.get("brain") or cfg["brain"]
        app = options.get("app") or cfg["app"]
        # another brain than before was named: the app of before was the other root's
        other = bool(options.get("brain") and cfg["app"] and not options.get("app") and options["brain"] != cfg["brain"])
        if other:
            app = ""
        before = read_json(self.paths.chosen) or {}
        found = discover.find(self.paths, brain, app, chosen=before)
        if other and found["app"]:
            options["app"] = found["app"]
        brain_ok = found["brain"] and discover.brain_at(found["brain"])
        if brain_ok:
            self.chosen = {"name": brain_ok["name"], "brain": found["brain"], "main": brain_ok.get("main")}
        elif options.get("brain") and options["brain"] != before.get("brain"):
            self.chosen = {"name": "", "brain": options["brain"]}
        app_ok = found["app"] and discover.is_app(found["app"])
        there = ""  # a root that answers, when it is not the one this layer is of
        # a door given by hand: links go there, and the app on this computer is not needed
        if brain_ok and (app_ok or options.get("door") or cfg["door"]):
            print(f"root: brain {found['brain']}, app {found['app'] or 'not asked'}")
            page_at = urlsplit(options.get("page") or "")
            doors = {urlsplit(u).netloc for u in (options.get("door") or cfg["door"], found["app"], found["public"]) if u}
            if app_ok and page_at.path.rstrip("/") == "/layer" and page_at.netloc in doors and discover.has_page(found["app"]) is False:
                print("note: your root's app has no /layer page yet; until it does, the browser page opens on this computer")
            return
        if brain_ok:
            why = f"your root's brain answers at {found['brain']}, but its app does not" + (f" at {found['app']}" if found["app"] else "")
            hint = "Start it (systemctl --user start bifrost-app), or give its address with --app"
        elif found["joined"] and not brain:
            why = f"the root at {found['joined']} is joined to another computer's tree"
            hint = "The layer runs beside the home root; to show this one alone, give --brain and --door"
        else:
            why = "no Yggdrasil root answers " + (f"at {brain}" if brain else "on this computer")
            hint = "Install one first, or give its addresses with --brain and --app"
            there = discover.find(self.paths)["brain"] if before and not brain else ""
            if there:  # a root does answer, only not the one this layer is of
                name = (discover.brain_at(there) or {}).get("name", "?")
                why = f"the root this layer belongs to ({before.get('name')}) does not answer; another one, {name}, answers at {there}"
                hint = f"To choose it, run this again with --brain {there}"
        if self.load() is not None:
            print(f"note: {why}; updating anyway" + (f". {hint}" if there else ""))
            return
        fail(f"{why}. {hint}. Quick start: {discover.QUICK_START} . Nothing was changed.")

    def preflight(self):
        """What would stop an install halfway is looked at before the first change."""
        path, plugin = self.paths.config, self.paths.plugin
        problem = config_problem(path)
        if problem:
            fail(f"{path.parent}: {problem}; fix or move it first. Nothing was changed.")
        if plugin.exists() and not plugin.is_dir():
            fail(f"{plugin} is not a folder; move it away first. Nothing was changed.")

    def write_config(self, record, options):
        path = self.paths.config
        raw = read_bytes(path)
        user = json.loads(raw) if raw is not None else {}
        self.seen(record, "config", raw)
        if raw is None:
            record.pop("config_mode", None)
        else:
            record.setdefault("config_mode", path.stat().st_mode & 0o777)
        self.save(record)
        new = dict(user, desktop=True, **options)
        if new != user:
            # key -> [was it there, the user's value, ours]
            changed = record.get("config", {}).get("changed", {})
            for key, value in new.items():
                if key in user and user[key] == value:
                    continue
                had, old = key in user, user.get(key)
                if had and key in changed and old == changed[key][2]:
                    had, old = changed[key][:2]  # it was still a value of ours
                changed[key] = [had, old, value]
            data = (json.dumps(new, indent=1, ensure_ascii=False) + "\n").encode("utf-8")
            self.change(record, "config", path, raw, data, 0o600, changed=changed)
        os.chmod(path, 0o600)

    def config_without_ours(self, entry, raw):
        path = self.paths.config
        try:
            data = json.loads(raw)
            for key, (had, old, ours) in entry["changed"].items():
                if key in data and data[key] == ours:
                    if had:
                        data[key] = old
                    else:
                        del data[key]
        except (ValueError, TypeError):
            print(f"note: {path} could not be read; left as it is")
            return
        if data or entry["existed"]:
            write_json(path, data)
        else:
            path.unlink()

    def write_unit_and_hook(self, record):
        program = self.current / "service/ygg-layer"
        unit = (
            "[Unit]\nDescription=Yggdrasil layer (read-only: roots to the Omarchy desktop)\n\n"
            # a program that is gone is not started again and again: the unit then rests (a Condition*=
            # line would not do, it is not looked at when a unit restarts)
            f'[Service]\nExecCondition=/usr/bin/test -x "{program}"\n'
            f'ExecStart="{sys.executable}" -I "{program}" serve\nRestart=on-failure\nRestartSec=5\nNice=5\nMemoryHigh=400M\n'
            "RestartPreventExitStatus=78\n\n"  # its port is taken: trying again every 5 s would not help
            "[Install]\nWantedBy=default.target\n"
        )
        hook = ('#!/bin/bash\n# Yggdrasil layer: check the desktop pieces after an Omarchy update\n'
                f'[ -x "{program}" ] || exit 0\n"{sys.executable}" -I "{program}" check || true\n')
        for key, path, text, mode in (("unit", self.paths.unit, unit, 0o644), ("hook", self.paths.hook, hook, 0o755)):
            old = read_bytes(path)
            if old != text.encode():
                self.change(record, key, path, old, text.encode(), mode)

    def place_link(self, record):
        """`ygg-layer` on the PATH; a file of that name that is not ours stays."""
        link, target = self.paths.link, str(self.current / "service/ygg-layer")
        if present(link):
            if not (link.is_symlink() and os.readlink(link) == target):
                print(f"note: {link} is yours and is left alone; the layer's command is {target}")
            return
        record["link"] = target
        self.save(record)
        link.parent.mkdir(parents=True, exist_ok=True)
        link.symlink_to(target)

    def keep_program(self, release):
        """A copy of what undoes the install, beside the record: it works when the releases are gone."""
        kept, new = self.paths.install / "program", self.paths.install / "program.new"
        clear(new)
        new.mkdir(parents=True)
        shutil.copytree(self.releases / release / "service", new / "service")
        shutil.copy2(self.releases / release / "install.sh", new / "install.sh")
        clear(kept)
        new.rename(kept)

    def forget(self, record):
        """Our own folders and the record, which goes last: until then uninstall can be run again."""
        shutil.rmtree(self.paths.state, ignore_errors=True)
        shutil.rmtree(self.releases, ignore_errors=True)
        self.current.unlink(missing_ok=True), self.previous.unlink(missing_ok=True)
        self.paths.old_record.unlink(missing_ok=True)
        shutil.rmtree(self.paths.data, ignore_errors=True)
        shutil.rmtree(self.paths.install / "program", ignore_errors=True)
        shutil.rmtree(self.paths.install / "program.new", ignore_errors=True)
        self.paths.record.unlink(missing_ok=True)
        if self.paths.install.is_dir() and not any(self.paths.install.iterdir()):
            self.paths.install.rmdir()
        for made in sorted(record["dirs"], key=len, reverse=True):
            try:
                os.rmdir(made)
            except OSError:
                pass  # not empty: someone else uses it now

    def install(self, options, panel):
        self.preflight()
        options = {k: v for k, v in options.items() if v}
        record = self.load()
        first = record is None
        missing = self.missing_dirs()
        had = version_in(self.current)
        if number(had) > number(VERSION):
            print(f"note: release {had} is installed, and this puts the older {VERSION} over it. To go back to it: "
                  f"{os.environ.get('YGG_LAYER_PROG', 'install.sh')} rollback")
        record = record or {"dirs": [], "menu_existed": self.paths.menu.exists()}
        record["dirs"] = sorted(set(record["dirs"]) | missing)
        cfg = load_config(self.paths)
        cfg.update(options)
        self.save(record)  # before the first change
        try:
            self.releases.mkdir(parents=True, exist_ok=True)
            release = self.make_release(cfg, panel)  # everything that can fail on the source comes first
        except SystemExit:
            if first:
                self.forget(record)
            raise
        self.keep_program(release)
        old = self.release_of(self.current)
        if old:
            self.point(self.previous, old)
        self.point(self.current, release)
        self.paths.state.mkdir(parents=True, exist_ok=True, mode=0o700)
        if self.chosen:
            before = read_json(self.paths.chosen) or {}
            if discover.same_root(before, self.chosen, self.chosen["brain"]):
                write_json(self.paths.chosen, self.chosen)
            else:
                self.systemctl("stop", "ygg-layer.service")  # the running one must not write the old root again
                become(self.paths, self.chosen)
        self.write_config(record, options)
        self.place_bar(record, cfg, widget=panel and self.copy_panel(record, release))
        if not self.paths.menu.exists() or menu.check(self.paths.menu)[0]:
            self.backup(self.paths.menu)
        ok, note = menu.write_rows(self.paths.menu, menu.rows_for(read_json(self.paths.snapshot), page_url(load_config(self.paths))))
        if not ok:
            print(f"note: {note}")
        self.write_unit_and_hook(record)
        self.place_link(record)
        self.save(record)
        keep = {release, old}
        for stale in sorted((p.name for p in self.releases.iterdir()), reverse=True)[KEEP_RELEASES:]:
            if stale not in keep:
                shutil.rmtree(self.releases / stale)
        self.rescan_shell()
        self.systemctl("daemon-reload")
        self.systemctl("enable", "ygg-layer.service")
        self.systemctl("restart", "ygg-layer.service")
        self.check_started()
        print(f"installed {VERSION} as release {release}")
        if not self.real:
            print("scratch home: nothing started, the running desktop was not touched")

    def rollback(self):
        record = self.load()
        now, before = self.release_of(self.current), self.release_of(self.previous)
        if record is None or not before or not (self.releases / before).is_dir():
            fail("there is no earlier release to go back to")
        self.point(self.current, before)
        self.point(self.previous, now)
        self.copy_panel(record, before)
        self.save(record)
        self.rescan_shell()
        self.systemctl("restart", "ygg-layer.service")
        self.check_started()
        print(f"back on release {before} (was {now})")

    def uninstall(self):
        record = self.load()
        if record is None:
            fail("nothing installed here")
        self.systemctl("disable", "--now", "ygg-layer.service")
        # where the collector may have written, read before the config and shell.json go back
        set_up = [agents.sync_dir(self.paths, on_only=False), load_config(self.paths).get("sync_dir"),
                  *record.get("sync", {}).get("sets", [])]
        for key, path in (("unit", self.paths.unit), ("hook", self.paths.hook)):
            entry, raw = record.get(key), read_bytes(path)
            if not entry or entry["existed"] and raw is not None and sha(raw) == entry["ours"][0]:
                continue  # nothing of ours there, or it already is what it was
            kept = entry["existed"] and Path(entry["backup"]).is_file()  # asked before a new one is written
            if raw is not None and sha(raw) not in entry["ours"]:
                self.backup(path)  # the user edited our file: kept with the backups
            if kept:
                shutil.copy2(entry["backup"], path)
            else:
                if entry["existed"]:
                    print(f"note: the backup of {path} is gone: ours is taken away")
                path.unlink(missing_ok=True)
        link = self.paths.link
        if link.is_symlink() and os.readlink(link) == record.get("link"):
            link.unlink()
        config = self.paths.config
        self.restore(record, "config", config, self.config_without_ours)
        if "config_mode" in record and config.exists():
            os.chmod(config, record["config_mode"])
        before = record.get("panel_before")
        if before and not present(Path(before)):
            print(f"note: the backups are gone: the panel that was at {self.paths.plugin} before cannot be put back")
            before = None
        if self.panel_is_ours(record) or not present(self.paths.plugin):
            self.put_panel(Path(before) if before else None)
        elif not (before and self.paths.plugin.is_dir() and files_of(self.paths.plugin) == files_of(Path(before))):
            print(f"note: {self.paths.plugin} is not as it was installed; left as it is")
        clear(self.paths.plugin.with_name(f".{PANEL_ID}.new")), clear(self.paths.plugin.with_name(f".{PANEL_ID}.old"))
        self.restore(record, "shell", self.paths.shell_json, lambda _, raw: self.shell_without_ours(record, raw))
        for folder in filter(None, set_up):
            for f in agents.expand(self.paths, str(folder)).glob(agents.PREFIX + "*.json"):
                if agents.is_ours(f):
                    f.unlink()
        self.backup(self.paths.menu)
        if not menu.remove_rows(self.paths.menu, created=not record["menu_existed"]):
            print("note: the menu block is damaged; remove the yggdrasil lines from omarchy-menu.jsonc by hand")
        self.forget(record)
        self.rescan_shell()
        self.systemctl("daemon-reload")
        print(f"removed; backups are in {self.paths.backups}")


def require_own_home(paths):
    """A HOME that is not the account's own, with a folder that still is (an XDG_* variable left over):
    that would change the person's real desktop by a run meant for another."""
    try:
        own = Path(pwd.getpwuid(os.getuid()).pw_dir).resolve()
    except KeyError:
        return
    if Path(os.environ.get("HOME") or own).resolve() == own:
        return
    for folder in (paths.config_home, paths.data_home, paths.state_home, paths.home):
        if folder.resolve().is_relative_to(own):
            fail(f"HOME is not your own home folder, but {folder}, which would be changed, lies in your own: "
                 "run it with your own HOME, or unset the XDG_* variables. Nothing was changed.")


def require_omarchy(panel):
    missing = [tool for tool in OMARCHY_TOOLS if not shutil.which(tool)]
    if missing:
        fail(f"this needs Omarchy with its shell (Omarchy 4 or newer); {missing[0]} was not found. Nothing was changed.")
    source = LAYER / "omarchy/plugin"
    if panel and (source / "manifest.json").is_file():
        out = subprocess.run(["omarchy-plugin-validate", str(source)], capture_output=True, text=True)
        if out.returncode:
            why = ((out.stderr or out.stdout).strip().splitlines() or ["no reason given"])[-1]
            fail(f"the panel does not pass this Omarchy's plugin check ({why}); update Omarchy, or add "
                 "--no-panel to install without the bar mark. Nothing was changed.")


def main(argv=None):
    # the name the person ran: the one command says its own
    parser = argparse.ArgumentParser(prog=os.environ.get("YGG_LAYER_PROG", "install.sh"), description="Install or remove the Yggdrasil layer.")
    parser.add_argument("command", nargs="?", default="install", choices=["install", "rollback", "uninstall"])
    parser.add_argument("--root", help="a scratch home: nothing outside it is touched")
    parser.add_argument("--brain", help="the root's brain on this computer (found by itself when left out)")
    parser.add_argument("--app", help="the root's app on this computer (found by itself when left out)")
    parser.add_argument("--door", help="the app address links are built from")
    parser.add_argument("--page", help="the address of the /layer page")
    parser.add_argument("--brand", help="the folder with the brand mark")
    parser.add_argument("--no-panel", action="store_true", help="install without the bar widget")
    args = parser.parse_args(argv)
    if os.geteuid() == 0:
        fail("do not run this as root: it installs into your own desktop, as your own user. Nothing was changed.")
    installer = Installer(Paths(args.root), real=not args.root)
    require_own_home(installer.paths)
    try:
        run(installer, args)
    except OSError as error:  # a full disk, a folder that cannot be written
        what, path = error.strerror or str(error), error.filename
        if isinstance(error, shutil.Error) and isinstance(error.args[0], list):  # a folder's copy: every file's error
            _, path, why = error.args[0][0]
            what = re.sub(r"^\[Errno \d+\] |: '.*'$", "", why)
        where = f" ({path})" if path else ""
        fail(f"{args.command} stopped halfway: {what}{where}. Put that right and run the same command again: "
             "it finishes the job.")


def run(installer, args):
    if args.command == "install":
        require_omarchy(panel=not args.no_panel)
        options = {"brain": discover.local(args.brain), "app": discover.local(args.app),
                   "door": args.door, "page": args.page, "brand": args.brand}
        for name in ("brain", "app"):
            if getattr(args, name) and not options[name]:
                fail(f"--{name} takes an address like http://127.0.0.1:4096. Nothing was changed.")
        installer.preflight()
        installer.find_root(options)
        installer.install(options, not args.no_panel)
    else:
        getattr(installer, args.command)()


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""A stranger installs the Omarchy layer on a clean machine: one walk, step by step.

    walk.py PACKAGE [--env K=V ...] [--update PACKAGE2] [--side no-root,root-removed] [--fake-app-door]

PACKAGE   a source tree's `layer/` folder (installed with its install.sh), a folder that holds
          `omarchy-layer.sh` with what it downloads, or the URL such a folder is served at.
--env     handed to the installer; {url} is where the folder is served inside the machine, {dir} its
          path there. For a package: --env YGG_LAYER_RELEASES={url} and the like.
--side    extra walks, each on a machine of its own: no root installed; the root uninstalled under the layer.
--fake-app-door   ONLY to see past a layer that cannot read a v1.2.2 app: see guest/shim.py.

Make the machine first with build.py. Pictures, logs and report.md land in
$LAYER_CLEAN_CACHE/results/<time>/. Exit 1 when a step failed."""
import argparse
import json
import re
import shlex
import shutil
import subprocess
import sys
import time
from pathlib import Path

import vm
from build import OMARCHY, ROOTED
from vm import CACHE, HERE, VM

HOME = "/home/test"
TOOLS = f"{HOME}/.local/share/clean-test"
STATE = f"{HOME}/.local/state/yggdrasil/layer"
SNAPSHOT = f"{STATE}/v1.json"
PROGRAM = f"{HOME}/.local/share/yggdrasil/layer/current/service/ygg-layer"
ROOT_UNITS = "yggdrasil.service bifrost-app.service bifrost-bridge.service"
GUEST_PORT = 8900  # where a package folder is served inside the machine


class Failed(Exception):
    pass


def expect(condition, text):
    if not condition:
        raise Failed(text)


class Package:
    def __init__(self, source, env):
        self.url = source if re.match(r"https?://", source) else None
        self.folder = None if self.url else Path(source).expanduser().resolve()
        self.env = env
        if self.url:
            self.kind = "url"
        elif (self.folder / "omarchy-layer.sh").is_file():
            self.kind = "package"
        elif (self.folder / "install.sh").is_file() and (self.folder / "service").is_dir():
            self.kind = "tree"
        else:
            sys.exit(f"{source}: neither omarchy-layer.sh nor a layer/ source tree")

    def deliver(self, machine, name):
        """Put it in the guest -> (command, its environment)."""
        target = f"{HOME}/Downloads/{name}"
        machine.ssh(f"rm -rf {target}; mkdir -p {target}")
        if self.kind == "tree":
            # what a clone of the public repository has: layer/ and the drawing the installer reads
            stage = vm.RUN / f"stage-{name}"
            shutil.rmtree(stage, ignore_errors=True)
            shutil.copytree(self.folder, stage / "layer", ignore=shutil.ignore_patterns("__pycache__", "*.pyc", "clean"))
            drawing = self.folder.parent / "branch/components/ygg.tsx"
            if drawing.is_file():
                (stage / "branch/components").mkdir(parents=True)
                shutil.copy2(drawing, stage / "branch/components/ygg.tsx")
            for item in stage.iterdir():
                machine.put(item, target + "/")
            shutil.rmtree(stage)
            command, url = f"sh {target}/layer/install.sh", ""
        elif self.kind == "package":
            machine.put(str(self.folder) + "/.", target)
            url = f"http://127.0.0.1:{GUEST_PORT}"
            machine.ssh(f"systemctl --user stop clean-serve 2>/dev/null; systemd-run --user --unit=clean-serve --collect "
                        f"python3 -m http.server {GUEST_PORT} --bind 127.0.0.1 --directory {target}; sleep 1")
            command = f"sh {target}/omarchy-layer.sh"
        else:
            url = self.url.rstrip("/")
            machine.ssh(f"curl -fsSL --retry 3 -o {target}/omarchy-layer.sh {shlex.quote(url + '/omarchy-layer.sh')}")
            command = f"sh {target}/omarchy-layer.sh"
        env = " ".join(shlex.quote(e.replace("{url}", url).replace("{dir}", target)) for e in self.env)
        return command, env


class Walk:
    def __init__(self, machine, out, package, prefix=""):
        self.m, self.out, self.package, self.prefix = machine, out, package, prefix
        self.results, self.shot_no, self.notes = [], 0, []
        self.command = self.env = None

    # ------------------------------------------------------------ plumbing

    def step(self, name, work):
        print(f"--- {self.prefix}{name}", flush=True)
        start, self.notes = time.time(), []
        try:
            work()
            status = "pass"
        except Failed as e:
            status = "FAIL"
            self.notes.insert(0, str(e))
        except Exception as e:  # the step itself broke: say so and walk on
            status = "ERROR"
            self.notes.insert(0, f"{type(e).__name__}: {e}"[:1500])
        self.results.append((self.prefix + name, status, self.notes, time.time() - start))
        print(f"    {status}  {self.notes[0][:300] if self.notes else ''}", flush=True)
        return status == "pass"

    def note(self, text):
        self.notes.append(text)

    def sh(self, script, **kw):
        kw.setdefault("check", False)
        return self.m.ssh(script, **kw)

    def shot(self, name):
        self.shot_no += 1
        path = self.out / f"{self.prefix}{self.shot_no:02d}-{name}.png"
        self.m.screenshot(path)
        return path

    def log(self, name, text):
        with open(self.out / f"{self.prefix}{name}.log", "a", encoding="utf-8") as f:
            f.write(text + "\n")

    def json_of(self, path):
        code, out = self.sh(f"cat {path} 2>/dev/null")
        try:
            return json.loads(out) if code == 0 else None
        except ValueError:
            return None

    def wait(self, test, seconds, every=3):
        end = time.time() + seconds
        while True:
            value = test()
            if value or time.time() > end:
                return value
            time.sleep(every)

    def manifest(self, name):
        code, out = self.sh(f"python3 {TOOLS}/manifest.py", check=True)
        (self.out / f"{self.prefix}manifest-{name}.json").write_text(out)
        return json.loads(out)

    def notifications(self, app="Yggdrasil"):
        """The Notify calls seen on the session bus by one application: their headlines."""
        _, text = self.sh(f"cat {TOOLS}/notify.log 2>/dev/null")
        found = []
        for block in re.split(r"(?m)^(?=method call )", text):
            strings = re.findall(r'(?m)^   string "(.*?)"\s*$', block, re.S)
            if "member=Notify" in block and strings and strings[0] == app:
                rest = [s for s in strings[1:] if s]
                found.append(" | ".join(rest[:2]))
        return found

    def install(self, verb="", timeout=600):
        """Run the installer as the user in a terminal of the session would."""
        start = time.time()
        code, out = self.sh(f"cd ~/Downloads && env {self.env} {self.command} {verb} 2>&1 </dev/null", timeout=timeout)
        self.log("installer", f"$ {self.env} {self.command} {verb}   -> exit {code} after {time.time() - start:.0f} s\n{out}")
        self.note(f"`{verb or 'install'}` exit {code} after {time.time() - start:.0f} s: {out.strip()[-700:]}")
        return code, out

    def checks(self):
        code, out = self.sh(f"python3 {PROGRAM} check 2>&1", timeout=90)
        return code, out.strip()

    def bar_mark(self, shot):
        """Where the layer's mark is on the bar, read off the picture: the word (ygg) or the count."""
        big = vm.RUN / "bar.png"
        subprocess.run(["magick", str(shot), "-crop", f"{vm.WIDTH}x64+0+0", "+repage", "-resize", "400%",
                        "-colorspace", "gray", "-negate", str(big)], check=True)
        tsv = subprocess.run(["tesseract", str(big), "-", "--psm", "11", "tsv"], capture_output=True, text=True).stdout
        for line in tsv.splitlines()[1:]:
            cell = line.split("\t")
            if len(cell) == 12 and re.search(r"ygg|^\d+/\d+$", cell[11].lower()):
                return (int(cell[6]) + int(cell[8]) // 2) // 4, (int(cell[7]) + int(cell[9]) // 2) // 4
        return None

    def close_windows(self):
        self.sh("for p in $(hyprctl -j clients | jq -r '.[].pid'); do kill $p 2>/dev/null; done; sleep 2")

    def open_in_browser(self, url, name):
        self.close_windows()
        self.sh(f"setsid -f xdg-open {shlex.quote(url)} >/dev/null 2>&1")
        seen = self.wait(lambda: self.sh("hyprctl -j clients | jq -r '.[].title'")[1].strip(), 40)
        time.sleep(6)
        self.shot(name)
        title = self.sh("hyprctl -j clients | jq -r '.[] | .class + \": \" + .title'")[1].strip()
        self.note(f"{url} -> window: {title or 'none opened'}")
        self.close_windows()
        return seen

    # ------------------------------------------------------------ the main walk

    def machine_up(self):
        self.m.wait_ssh(240)
        self.m.wait_desktop(300)
        time.sleep(8)
        self.shot("clean-desktop")
        self.note(self.sh("pacman -Q omarchy quickshell hyprland | tr '\\n' ' '; uname -r")[1].strip())
        self.command, self.env = self.package.deliver(self.m, "layer-package")

    def root_answers(self):
        active = self.wait(lambda: self.sh(f"systemctl --user is-active {ROOT_UNITS}")[0] == 0, 90)
        self.note(self.sh("for u in " + ROOT_UNITS.replace(".service", "") +
                          "; do echo -n \"$u=$(systemctl --user is-active $u) \"; done")[1].strip())
        expect(active, "the root's services are not all active")
        self.note("app /api/roots: " + self.sh(
            "curl -s -m 5 -w ' [%{http_code}]' http://127.0.0.1:8082/api/roots | head -c 200")[1])

    def baseline(self):
        self.volatile_a = self.manifest("before-early")
        time.sleep(45)
        self.before = self.manifest("before")
        self.volatile = {p for p in set(self.before) | set(self.volatile_a) if self.before.get(p) != self.volatile_a.get(p)}
        self.note(f"{len(self.before)} entries; {len(self.volatile)} change by themselves")

    def first_install(self):
        code, _ = self.install()
        expect(code == 0, "the installer failed")
        time.sleep(3)
        self.after = self.manifest("after-install")
        self.touched = sorted(p for p in set(self.before) | set(self.after)
                              if self.before.get(p) != self.after.get(p) and p not in self.volatile)
        (self.out / f"{self.prefix}touched.txt").write_text("\n".join(self.touched) + "\n")
        self.note(f"{len(self.touched)} entries touched (touched.txt)")

    def checks_pass(self):
        last = [1, ""]

        def ok():
            last[:] = self.checks()
            return last[0] == 0 and "no roots data" not in last[1]

        good = self.wait(ok, 90, 6)
        self.note(last[1])
        journal = self.sh("journalctl --user -u ygg-layer --no-pager -o cat | tail -n 8")[1].strip()
        self.note("journal: " + journal)
        self.note("`ygg-layer` on PATH (as its README calls it): " + ("yes" if self.sh("command -v ygg-layer")[0] == 0 else "NO"))
        expect(good, "the checks do not pass")

    def sees_root(self):
        def data():
            s = self.json_of(SNAPSHOT)
            return s if s and s.get("at") and s.get("roots") else None

        snapshot = self.wait(data, 30)
        expect(snapshot, "no snapshot: the layer has not read the root at all (" +
               self.sh(f"python3 {PROGRAM} status 2>&1")[1].strip() + ")")
        self.note(json.dumps({"counts": snapshot["counts"], "links": snapshot["links"],
                              "roots": [{k: r.get(k) for k in ("name", "state", "questions_total", "url", "main_url", "release")}
                                        for r in snapshot["roots"]]}))
        home = snapshot["roots"][0]
        expect(home["state"] != "off" and home["questions_total"] == 0, "the home root is not shown as answering with no question")

    def bar(self):
        shot = self.shot("bar-installed")
        placed = self.sh("grep -c 'yggdrasil.roots' ~/.config/omarchy/shell.json")[0] == 0
        self.note("widget in shell.json: " + ("yes" if placed else "NO"))
        self.mark = self.wait(lambda: self.bar_mark(self.shot("bar")), 20, 4)
        subprocess.run(["magick", str(shot), "-crop", f"{vm.WIDTH}x64+0+0", "+repage", str(self.out / f"{self.prefix}bar-strip.png")])
        expect(self.mark, "the mark is not on the bar (no 'ygg' or count readable in it)")
        self.note(f"mark at {self.mark}")

    def panel(self):
        self.m.click(*getattr(self, "mark", None) or (vm.WIDTH // 2, 10))
        time.sleep(3)
        opened = self.shot("panel-click")
        words = subprocess.run(["tesseract", str(opened), "-", "--psm", "11"], capture_output=True, text=True).stdout.lower()
        self.m.key("esc")
        time.sleep(1)
        if "browser" not in words and "fresh" not in words:
            self.sh("omarchy-shell shell toggle yggdrasil.roots; sleep 3")
            self.shot("panel-ipc")
            self.sh("omarchy-shell shell toggle yggdrasil.roots")
            raise Failed("a click on the mark did not open the panel (see panel-click / panel-ipc)")
        self.note("a real click on the mark opened the panel")

    def menu(self):
        code, rows = self.sh("grep -o '\"yggdrasil[^\"]*\": {.*}' ~/.config/omarchy/extensions/omarchy-menu.jsonc")
        self.note(rows.strip() or "no rows in omarchy-menu.jsonc")
        self.sh("omarchy-menu summon yggdrasil; sleep 3")
        self.shot("menu")
        self.sh("omarchy-menu close")
        self.sh("omarchy-menu summon; sleep 3")
        self.shot("menu-root")
        self.sh("omarchy-menu close")
        expect(code == 0, "the menu has no yggdrasil rows")

    def page(self):
        code, out = self.sh("curl -s -m 5 -o /tmp/layer.html -w '%{http_code}' http://127.0.0.1:4330/layer; echo; "
                            "sed 's/<style.*<\\/style>//; s/<[^>]*>/ /g' /tmp/layer.html | tr -s ' \\n' ' ' | head -c 500")
        self.note("service /layer: " + out.strip())
        self.note("app /layer (the spec's door; v1.2.2 has no such page): " + self.sh(
            "curl -s -m 5 -w ' %{http_code}' -o /tmp/door.html http://127.0.0.1:8082/layer; "
            "grep -o 'could not be found' /tmp/door.html | head -n 1")[1].strip())
        expect(out.startswith("200"), "/layer does not answer")
        snapshot = self.json_of(SNAPSHOT) or {}
        self.open_in_browser(snapshot.get("links", {}).get("page") or "http://127.0.0.1:4330/layer", "browser-page")
        home = (snapshot.get("roots") or [{}])[0]
        if home.get("main_url"):
            self.open_in_browser(home["main_url"], "browser-main-link")
        if snapshot.get("links", {}).get("trunk"):
            self.open_in_browser(snapshot["links"]["trunk"], "browser-trunk-link")

    def question(self):
        self.sh("omarchy-notification-send --app-name clean-probe probe; sleep 2")
        expect(len(self.notifications("clean-probe")) >= 1, "the notification counter does not work: no verdict possible")
        before = len(self.notifications())
        code, out = self.sh("bash ~/.local/share/clean-test/ask.sh 'paint the fence' 'Blue or green fence? I suggest blue'", timeout=90)
        self.note(out.strip())
        expect(code == 0, "the root did not take the question (test fault or the root's)")

        def seen():
            s = self.json_of(SNAPSHOT)
            return s and s.get("counts", {}).get("asking")

        asked = self.wait(seen, 45)
        time.sleep(1)
        self.shot("question-arrives")
        time.sleep(30)  # a second notification for the same question would come meanwhile
        self.shot("question-later")
        sent = self.notifications()[before:]
        snapshot = self.json_of(SNAPSHOT) or {}
        self.note(f"asking={snapshot.get('counts', {}).get('asking')} notifications={sent}")
        self.m.click(*getattr(self, "mark", None) or (vm.WIDTH // 2, 10))
        time.sleep(3)
        self.shot("panel-question")
        self.m.key("esc")
        expect(asked, "the question never reached the layer")
        expect(len(sent) == 1, f"{len(sent)} notifications for one question")
        self.asked_url = snapshot["roots"][0]["questions"][0]["url"]
        self.open_in_browser(self.asked_url, "browser-question-link")

    def root_stops(self):
        before = len(self.notifications())
        self.sh(f"systemctl --user stop {ROOT_UNITS}")
        try:
            time.sleep(60)
            snapshot = self.json_of(SNAPSHOT) or {}
            age = time.time() - (snapshot.get("at") or 0) / 1000
            state = [r.get("state") for r in snapshot.get("roots", [])]
            self.note(f"60 s after the stop: state={state} data {age:.0f} s old asking={snapshot.get('counts', {}).get('asking')}; "
                      + self.checks()[1][:120])
            self.shot("root-stopped")
            self.m.click(*getattr(self, "mark", None) or (vm.WIDTH // 2, 10))
            time.sleep(3)
            self.shot("root-stopped-panel")
            self.m.key("esc")
            expect(state[:1] == ["off"] or age > 45, "a stopped root still looks fresh and running")
        finally:
            self.sh(f"systemctl --user start {ROOT_UNITS}")

        def fresh():
            s = self.json_of(SNAPSHOT)
            return s and time.time() - s["at"] / 1000 < 20 and s["roots"][0]["state"] != "off"

        back = self.wait(fresh, 90)
        time.sleep(10)
        self.shot("root-back")
        again = self.notifications()[before:]
        self.note(f"after the start: fresh={bool(back)} new notifications={again}")
        expect(back, "the layer does not come back with the root")
        expect(not again, "an old question was notified again")

    def restart(self):
        told = len(self.notifications())
        self.m.reboot()
        self.m.wait_desktop(300)
        active = self.wait(lambda: self.sh("systemctl --user is-active ygg-layer")[0] == 0, 40)
        fresh = self.wait(lambda: self.checks()[0] == 0, 90, 6)
        time.sleep(20)
        self.shot("after-restart")
        self.note(f"ygg-layer active={bool(active)}; " + self.checks()[1])
        self.note("root after restart: " + self.sh(f"systemctl --user is-active {ROOT_UNITS} | tr '\\n' ' '")[1].strip())
        again = self.notifications()[told:]
        self.note(f"Yggdrasil notifications since the restart: {again}")
        expect(not again, "an old question was notified again after the restart")
        expect(active, "ygg-layer did not start with the session")
        expect(fresh, "the checks do not pass after the restart")

    def update(self, second):
        releases = lambda: self.sh("ls ~/.local/share/yggdrasil/layer/releases")[1].split()
        before = releases()
        if second:
            self.command, self.env = second.deliver(self.m, "layer-update")
        code, _ = self.install()
        after = releases()
        self.note(f"releases {before} -> {after}")
        expect(code == 0 and len(after) in (len(before), len(before) + 1), "the second run failed or lost a release")
        expect(self.wait(lambda: self.checks()[0] == 0, 60, 6), "the checks do not pass after the update: " + self.checks()[1])

    def rollback(self):
        link = lambda: self.sh("readlink ~/.local/share/yggdrasil/layer/current")[1].strip()
        before = link()
        code, _ = self.install("rollback")
        self.note(f"current {before} -> {link()}")
        expect(code == 0 and link() != before, "rollback did not go back")
        expect(self.wait(lambda: self.checks()[0] == 0, 60, 6), "the checks do not pass after the rollback: " + self.checks()[1])

    def uninstall(self):
        code, _ = self.install("uninstall")
        expect(code == 0, "uninstall failed")
        time.sleep(8)
        self.shot("uninstalled")
        self.note("unit: " + self.sh("systemctl --user is-active ygg-layer; systemctl --user is-enabled ygg-layer 2>&1")[1].replace("\n", " "))
        self.note("port 4330: " + ("still open" if self.sh("ss -Hltn 'sport = :4330' | grep -q .")[0] == 0 else "closed"))
        final = self.manifest("after-uninstall")
        volatile = self.volatile
        # the dated backups stay by design, and so does the folder that holds them
        wrong = [p for p in self.touched if self.before.get(p) != final.get(p)
                 and not p.startswith(".local/state/yggdrasil/layer-backups") and p != ".local/state/yggdrasil"]
        added = sorted(p for p in set(final) - set(self.before) if p not in volatile and p not in wrong
                       and re.match(r"\.config/(omarchy|systemd|yggdrasil)|\.local/(state|share)/yggdrasil|\.local/bin", p)
                       and not re.match(r"\.local/share/yggdrasil/(?!layer)", p))
        expected = [p for p in added if p.startswith(".local/state/yggdrasil/layer-backups") or p == ".local/state/yggdrasil"]
        (self.out / f"{self.prefix}uninstall-diff.txt").write_text(
            "".join(f"not as before: {p}  before={self.before.get(p)}  now={final.get(p)}\n" for p in wrong)
            + "".join(f"left behind: {p}\n" for p in added))
        self.note(f"touched and not back byte for byte: {wrong or 'none'}")
        self.note(f"left behind besides the backups: {[p for p in added if p not in expected] or 'none'}; backups: {len(expected)} entries")
        expect(not wrong and len(added) == len(expected), "the machine is not as it was")

    def uninstall_twice(self):
        code, out = self.install("uninstall")
        self.note("a second uninstall said: " + out.strip()[-200:])
        expect("nothing" in out.lower(), "a second uninstall does not say there is nothing to remove")

    def full(self, second):
        if not self.step("machine up, desktop session", self.machine_up):
            return
        self.step("root installed by a stranger answers", self.root_answers)
        self.step("the user's files before", self.baseline)
        if not self.step("install the layer", self.first_install):
            return
        self.step("the checks pass", self.checks_pass)
        self.step("the layer reads the root", self.sees_root)
        self.step("bar mark drawn", self.bar)
        self.step("panel opens and is drawn", self.panel)
        self.step("menu rows", self.menu)
        self.step("/layer page and the links", self.page)
        self.step("a question: dot, one notification, its link", self.question)
        self.step("root stopped is shown, root back is fine", self.root_stops)
        self.step("restart of the computer", self.restart)
        self.step("second run = update", lambda: self.update(second))
        self.step("rollback", self.rollback)
        self.step("uninstall puts every touched file back", self.uninstall)
        self.step("uninstall again", self.uninstall_twice)

    # ------------------------------------------------------------ side walks

    def no_root(self):
        def up():
            self.m.wait_ssh(240)
            self.m.wait_desktop(420)
            self.m.put(HERE / "guest", "/home/test/")
            self.sh(f"mkdir -p {TOOLS} ~/.config/systemd/user; cp ~/guest/manifest.py {TOOLS}/; "
                    "cp ~/guest/clean-notify-log.service ~/.config/systemd/user/; rm -rf ~/guest; "
                    "systemctl --user daemon-reload; systemctl --user enable --now clean-notify-log", check=True)
            self.sh("for i in $(seq 60); do omarchy-done check first-run-user 2>/dev/null && break; sleep 3; done")
            self.command, self.env = self.package.deliver(self.m, "layer-package")

        if not self.step("machine up, no root", up):
            return
        self.step("the user's files before", self.baseline)

        def install():
            code, out = self.install()
            time.sleep(40)
            self.after = self.manifest("after-install")
            self.touched = sorted(p for p in set(self.before) | set(self.after)
                                  if self.before.get(p) != self.after.get(p) and p not in self.volatile)
            self.note("check: " + self.checks()[1])
            self.note(f"Yggdrasil notifications: {self.notifications()}")
            shot = self.shot("bar")
            mark = self.bar_mark(shot)
            self.m.click(*mark or (vm.WIDTH // 2, 10))
            time.sleep(3)
            self.shot("panel")
            self.m.key("esc")
            if code == 0:
                expect(re.search(r"(?i)no (yggdrasil )?root|root (is )?not (found|answering|installed)|nothing answers", out),
                       "installed on a computer with no root and said nothing about it")

        self.step("install without a root", install)
        self.step("uninstall puts every touched file back", self.uninstall)

    def root_removed(self):
        if not self.step("machine up", self.machine_up):
            return
        if not self.step("install the layer", lambda: expect(self.install()[0] == 0, "the installer failed")):
            return

        def remove_root():
            time.sleep(20)
            code, out = self.sh("cd ~/Downloads && bash install.sh --uninstall -y 2>&1", timeout=300)
            self.note(out.strip()[-600:])
            expect(code == 0, "the root's uninstall failed")
            time.sleep(40)
            self.shot("root-removed")
            left = self.sh(
                "echo unit=$(systemctl --user is-active ygg-layer) enabled=$(systemctl --user is-enabled ygg-layer 2>&1); "
                "ls -d ~/.local/share/yggdrasil/layer ~/.config/yggdrasil/layer.json ~/.config/omarchy/plugins/yggdrasil.roots 2>&1; "
                "echo menu_rows=$(grep -c yggdrasil ~/.config/omarchy/extensions/omarchy-menu.jsonc)")[1]
            self.note(left.strip())
            program = self.sh(f"test -f {PROGRAM}")[0] == 0
            expect(program, "the root's --uninstall deleted the layer's files and left its unit, bar widget and menu rows")

        self.step("the root is uninstalled under the layer", remove_root)


def report(out, results, header):
    lines = [f"# Walk on a clean Omarchy — {time.strftime('%d %b %Y %H:%M')}", "", header, "",
             "| step | result | s |", "|---|---|---|"]
    lines += [f"| {name} | {status} | {seconds:.0f} |" for name, status, _, seconds in results]
    for name, status, notes, _ in results:
        lines += ["", f"## {name} — {status}", ""] + [f"```\n{n.strip()}\n```" for n in notes]
    (out / "report.md").write_text("\n".join(lines) + "\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("package")
    parser.add_argument("--env", action="append", default=[])
    parser.add_argument("--update", help="another package for the update step (default: the same one again)")
    parser.add_argument("--side", default="no-root,root-removed", help="comma list; '' for none")
    parser.add_argument("--no-main", action="store_true", help="only the side walks")
    parser.add_argument("--fake-app-door", action="store_true")
    parser.add_argument("--out")
    args = parser.parse_args()
    vm.need_disk(vm.FLOOR_GB + 0.5)
    for needed in (OMARCHY, ROOTED):
        if not needed.exists():
            sys.exit(f"{needed} is missing: run build.py first")
    out = Path(args.out) if args.out else CACHE / "results" / time.strftime("%Y%m%d-%H%M%S")
    out.mkdir(parents=True, exist_ok=True)
    package = Package(args.package, args.env)
    second = Package(args.update, args.env) if args.update else None
    network = package.kind == "url" or bool(second and second.kind == "url")
    header = (f"Package: `{args.package}` ({package.kind}). Network of the machine: "
              + ("on (the package is a URL)" if network else "cut off (ssh in only)")
              + (". **The app's /api/roots was FAKED** (--fake-app-door): not a stranger's machine from the app on."
                 if args.fake_app_door else "."))
    results = []

    def walk(name, disk, prefix, work):
        machine = VM(f"walk-{name}", vm.overlay(f"walk-{name}", disk), net=network)
        walker = Walk(machine, out, package, prefix)
        try:
            machine.start()
            work(walker)
        finally:
            results.extend(walker.results)
            if machine.alive():
                code, journal = machine.ssh("journalctl -b --no-pager -o short | grep -iE 'ygg|quickshell|omarchy-shell' | tail -n 300",
                                            user="root", check=False, timeout=60)
                (out / f"{prefix}journal.log").write_text(journal)
            machine.stop()
            report(out, results, header)

    def main_walk(walker):
        if args.fake_app_door:
            def fake_door():
                walker.m.wait_ssh(240)
                walker.m.wait_desktop(300)
                walker.sh(
                    f"systemd-run --user --unit=clean-shim --collect -p Restart=on-failure python3 {TOOLS}/shim.py; "
                    "mkdir -p ~/.config/yggdrasil; printf '%s\\n' '{\"brain\": \"http://127.0.0.1:4100\", "
                    "\"app\": \"http://127.0.0.1:8101\", \"door\": \"http://127.0.0.1:8082\"}' >~/.config/yggdrasil/layer.json; "
                    # the stand-in comes back after a restart, and stops with the root
                    "printf '%s\\n' '[Unit]' 'PartOf=bifrost-app.service' '[Service]' "
                    f"'ExecStart=/usr/bin/python3 {TOOLS}/shim.py' '[Install]' 'WantedBy=default.target bifrost-app.service' "
                    ">~/.config/systemd/user/clean-app-door.service; systemctl --user daemon-reload; "
                    "systemctl --user stop clean-shim; systemctl --user enable --now clean-app-door", check=True)

            walker.step("TEST AID: fake app door, layer.json pre-seeded", fake_door)
        walker.full(second)

    try:
        if not args.no_main:
            walk("main", ROOTED, "", main_walk)
        sides = [s for s in args.side.split(",") if s]
        if "no-root" in sides:
            walk("noroot", OMARCHY, "noroot-", lambda w: w.no_root())
        if "root-removed" in sides:
            walk("rootgone", ROOTED, "rootgone-", lambda w: w.root_removed())
    finally:
        report(out, results, header)
        for disk in vm.RUN.glob("walk-*.qcow2"):
            disk.unlink()
    bad = [r for r in results if r[1] != "pass"]
    print(f"\n{len(results) - len(bad)}/{len(results)} steps passed; report and pictures: {out}")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())

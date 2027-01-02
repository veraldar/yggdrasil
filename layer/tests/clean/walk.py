#!/usr/bin/env python3
"""A stranger installs the Omarchy layer on a clean machine: one walk, step by step.

    walk.py PACKAGE [--env K=V ...] [--update PACKAGE2] [--side no-root,root-removed] [--fake-app-door]

PACKAGE   a folder that holds `omarchy-layer.sh` with what it downloads (layer/package.sh makes one), the
          URL such a folder is served at, or a source tree's `layer/` folder (installed with its install.sh).
          A folder is served inside the machine; only `omarchy-layer.sh` is downloaded into ~/Downloads and
          run with bash, as a stranger does.
--env     handed to the installer; {url} is where the folder is served inside the machine, {dir} its
          path there. For a package: --env YGG_LAYER_RELEASES={url} and the like.
--update  another package for the update step (a newer version).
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
    def __init__(self, source, env, port=GUEST_PORT):
        self.port, self.serve = port, ""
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
        machine.ssh(f"rm -rf {target}; mkdir -p {target} {TOOLS}")
        self.serve = ""  # to run before each install: the little web server does not survive a restart
        self.served = ""  # the folder it serves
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
            command, url, served = f"sh {target}/layer/install.sh", "", target
        else:
            if self.kind == "package":
                served = self.served = f"{TOOLS}/served-{name}"
                machine.ssh(f"rm -rf {served}; mkdir -p {served}")
                machine.put(str(self.folder) + "/.", served)
                url = f"http://127.0.0.1:{self.port}"
                unit = f"clean-serve-{self.port}"
                self.serve = (f"systemctl --user is-active -q {unit} || {{ systemd-run --user --unit={unit} --collect -q "
                              f"python3 -m http.server {self.port} --bind 127.0.0.1 --directory {served}; sleep 2; }}")
                machine.ssh(self.serve)
            else:
                url, served = self.url.rstrip("/"), target
            machine.ssh(f"curl -fsSL --retry 3 -o {target}/omarchy-layer.sh {shlex.quote(url + '/omarchy-layer.sh')}")
            command = f"bash {target}/omarchy-layer.sh"
        env = " ".join(shlex.quote(e.replace("{url}", url).replace("{dir}", served)) for e in self.env)
        return command, env


class Walk:
    def __init__(self, machine, out, package, prefix=""):
        self.m, self.out, self.package, self.prefix = machine, out, package, prefix
        self.results, self.shot_no, self.notes = [], 0, []
        self.command = self.env = None
        self.serve = self.mark = ""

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
        if self.serve:
            self.sh(self.serve)
        code, out = self.sh(f"cd ~/Downloads && env {self.env} {self.command} {verb} 2>&1 </dev/null", timeout=timeout)
        self.log("installer", f"$ {self.env} {self.command} {verb}   -> exit {code} after {time.time() - start:.0f} s\n{out}")
        self.note(f"`{verb or 'install'}` exit {code} after {time.time() - start:.0f} s: {out.strip()[-700:]}")
        return code, out

    def checks(self):
        code, out = self.sh(f"python3 {PROGRAM} check 2>&1", timeout=90)
        return code, out.strip()

    def bar_mark(self, shot):
        """Where the layer's mark is on the bar, read off the picture: its count (1/1) or the word (ygg)."""
        big = vm.RUN / "bar.png"
        for scale, extra in ((4, ["-negate"]), (5, ["-negate"]), (4, []), (6, ["-negate", "-threshold", "55%"])):
            subprocess.run(["magick", str(shot), "-crop", f"{vm.WIDTH}x64+0+0", "+repage", "-resize", f"{scale}00%",
                            "-colorspace", "gray", *extra, str(big)], check=True)
            tsv = subprocess.run(["tesseract", str(big), "-", "--psm", "11", "tsv"], capture_output=True, text=True).stdout
            for line in tsv.splitlines()[1:]:
                cell = line.split("\t")
                if len(cell) == 12 and re.search(r"ygg|^[1il|]/[1il|]$", cell[11].lower()):
                    return (int(cell[6]) + int(cell[8]) // 2) // scale, (int(cell[7]) + int(cell[9]) // 2) // scale
        return None

    def use(self, package, name):
        self.command, self.env = package.deliver(self.m, name)
        self.serve = package.serve

    def version(self):
        return self.sh(f"python3 {PROGRAM} version 2>&1")[1].strip()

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
        self.use(self.package, "layer-package")

    def root_answers(self):
        active = self.wait(lambda: self.sh(f"systemctl --user is-active {ROOT_UNITS}")[0] == 0, 90)
        self.note(self.sh("for u in " + ROOT_UNITS.replace(".service", "") +
                          "; do echo -n \"$u=$(systemctl --user is-active $u) \"; done")[1].strip())
        if self.sh(f"test -f {TOOLS}/root-install-2.log")[0] == 0:
            self.note("NOT what a stranger does: the public install.sh failed on this fresh computer ("
                      + self.sh(f"grep -a xx {TOOLS}/root-install-1.log | tail -n 1")[1].strip()[-200:]
                      + ") and was run again with BRIDGE_BINARY=…/bin/bifrost-net")
        expect(active, "the root's services are not all active")

    def app_refuses(self):
        """The public v1.2.2 app answers 403 to its own computer: the layer must read the root without it."""
        code, out = self.sh("curl -s -m 5 -w ' [%{http_code}]' http://127.0.0.1:8082/api/roots | head -c 200")
        self.note("app GET /api/roots: " + out)
        expect("[403]" in out, "the app did not answer 403, so this walk does not show the layer coping with it")

        def read():
            s = self.json_of(SNAPSHOT)
            return s if s and s.get("roots") and s["roots"][0].get("state") != "off" else None

        snapshot = self.wait(read, 40)
        expect(snapshot, "with the app refusing, the layer does not read the root")
        home = snapshot["roots"][0]
        self.note(f"the layer still reads the root: {home.get('name')} state={home.get('state')} url={home.get('url')} main={home.get('main_url')}")
        journal = self.sh("journalctl --user -u ygg-layer --no-pager -o cat | grep -ciE 'traceback|403' ")[1].strip()
        self.note(f"lines naming a traceback or 403 in the layer's journal: {journal}")

    def baseline(self):
        self.sh(f"rm -rf {TOOLS}/before; mkdir -p {TOOLS}/before; cp ~/.config/omarchy/shell.json "
                f"~/.config/omarchy/extensions/omarchy-menu.jsonc {TOOLS}/before/ 2>/dev/null")
        self.volatile_a = self.manifest("before-early")
        time.sleep(45)
        self.before = self.manifest("before")
        self.volatile = {p for p in set(self.before) | set(self.volatile_a) if self.before.get(p) != self.volatile_a.get(p)}
        self.note(f"{len(self.before)} entries; {len(self.volatile)} change by themselves")

    def refusals(self):
        """The signature check is real: the wrong key and a changed package are both turned down."""
        def run(env):
            if self.serve:
                self.sh(self.serve)
            return self.sh(f"cd ~/Downloads && env {env} {self.command} 2>&1 </dev/null", timeout=120)

        release_key = " ".join(shlex.quote(e) for e in shlex.split(self.env) if not e.startswith("YGG_RELEASE_TEST_SIGNERS="))
        code, out = run(release_key)
        self.note(f"without the test signers (the real release key is asked): exit {code}: {out.strip()[-300:]}")
        expect(code != 0 and "NOT signed" in out, "a package the release key did not sign was not refused")
        if self.package.served:
            tar = self.sh(f"ls {self.package.served}/omarchy-layer-*.tar.gz")[1].strip()
            self.sh(f"cp {tar} {TOOLS}/good.tar.gz; printf x >>{tar}", check=True)
            try:
                code, out = run(self.env)
            finally:
                self.sh(f"cp {TOOLS}/good.tar.gz {tar}; rm {TOOLS}/good.tar.gz", check=True)
            self.note(f"with one byte added to the package: exit {code}: {out.strip()[-300:]}")
            expect(code != 0 and "does not match" in out, "a changed package was not refused")
        now = self.manifest("after-refusals")
        changed = sorted(p for p in set(self.before) | set(now) if self.before.get(p) != now.get(p) and p not in self.volatile)
        self.note(f"files changed by the refused runs: {changed or 'none'}")
        expect(not changed, "a refused install changed files")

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

    def terminal_status(self):
        """`ygg-layer status` in a terminal the desktop opens, as the README names the command."""
        said_in = f"{TOOLS}/status.txt"
        self.close_windows()
        self.sh(f"rm -f {said_in}\ncat >{TOOLS}/status.sh <<'EOS'\n"
                f"{{ command -v ygg-layer; ygg-layer status; echo exit=$?; }} 2>&1 | tee {said_in}\nsleep 20\nEOS\n"
                f"systemd-run --user --collect -q --unit=clean-term xdg-terminal-exec bash -i {TOOLS}/status.sh")
        said = self.wait(lambda: self.sh(f"grep -q ^exit= {said_in} 2>/dev/null && cat {said_in}")[1].strip(), 30)
        time.sleep(3)
        self.shot("terminal-status")
        self.note(f"in a new terminal: {said or 'nothing came back'}")
        self.note("in a login shell with an empty environment: " + self.sh(
            "env -i HOME=$HOME USER=$USER TERM=dumb bash -lic 'command -v ygg-layer; ygg-layer status' 2>&1")[1].strip()[-300:])
        self.close_windows()
        expect("exit=0" in said and "roots answer" in said, "`ygg-layer status` does not work in a new terminal")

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
        if not self.mark:
            self.sh("omarchy-shell shell toggle yggdrasil.roots; sleep 3")
            self.shot("panel-ipc")
            self.sh("omarchy-shell shell toggle yggdrasil.roots")
            raise Failed("the mark was not found on the picture, so the click is NOT tested: opened by IPC (panel-ipc)")
        self.m.click(*self.mark)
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

    def no_trunk(self):
        """This machine has no trunk: nothing may offer to open one."""
        snapshot = self.json_of(SNAPSHOT) or {}
        rows = self.sh("grep -i 'yggdrasil[^:]*trunk' ~/.config/omarchy/extensions/omarchy-menu.jsonc")[1].strip()
        page = self.sh("curl -s -m 5 http://127.0.0.1:4330/layer | grep -oE '<a [^>]*>[^<]*(trunk|Trunk)[^<]*(<[^/][^>]*>[^<]*)?' | head -n 5")[1].strip()
        self.note(f"snapshot links.trunk: {snapshot.get('links', {}).get('trunk')!r}")
        self.note("menu rows naming a trunk: " + (rows or "none"))
        self.note("links naming a trunk on the service's page: " + (page or "none"))
        expect(snapshot.get("links"), "no snapshot: nothing to judge")
        expect(not re.search(r"(?i)open trunk", rows), "the menu has an 'Open trunk' row on a computer with no trunk")
        expect(not snapshot["links"].get("trunk"), "a trunk link is offered on a computer with no trunk (the panel's footer shows it too)")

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
        self.m.click(*self.mark or (vm.WIDTH // 2, 10))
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
            self.m.click(*self.mark or (vm.WIDTH // 2, 10))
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

    def releases(self):
        return self.sh("ls ~/.local/share/yggdrasil/layer/releases 2>/dev/null")[1].split()

    def run_again(self):
        before = self.releases()
        code, _ = self.install()
        after = self.releases()
        self.note(f"releases {before} -> {after}; version {self.version()}")
        expect(code == 0 and len(after) == len(before) + 1, "the second run failed or lost a release")
        expect(self.wait(lambda: self.checks()[0] == 0, 60, 6), "the checks do not pass after the second run: " + self.checks()[1])

    def update(self, second):
        before, old = self.releases(), self.version()
        self.use(second, "layer-update")
        code, _ = self.install()
        after, new = self.releases(), self.version()
        self.note(f"releases {before} -> {after}; version {old} -> {new}")
        expect(code == 0 and len(after) == len(before) + 1, "the update failed or lost a release")
        expect(new != old, "the version did not change")
        expect(self.wait(lambda: self.checks()[0] == 0, 60, 6), "the checks do not pass after the update: " + self.checks()[1])

    def rollback(self):
        link = lambda: self.sh("readlink ~/.local/share/yggdrasil/layer/current")[1].strip()
        before, old = link(), self.version()
        code, _ = self.install("rollback")
        self.note(f"current {before} -> {link()}; version {old} -> {self.version()}")
        expect(code == 0 and link() != before, "rollback did not go back")
        expect(self.wait(lambda: self.checks()[0] == 0, 60, 6), "the checks do not pass after the rollback: " + self.checks()[1])

    def uninstall(self):
        code, out = self.install("uninstall")  # whatever it says, the files are compared below
        time.sleep(8)
        self.shot("uninstalled")
        active = self.sh("systemctl --user is-active ygg-layer")[1].strip()
        self.note("unit: " + active + " " + self.sh("systemctl --user is-enabled ygg-layer 2>&1")[1].strip())
        listening = self.sh("ss -Hltn 'sport = :4330' | grep -q .")[0] == 0
        self.note("port 4330: " + ("still open" if listening else "closed"))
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
        # by name, whatever the manifest says
        there = self.sh(
            "for p in ~/.config/systemd/user/ygg-layer.service ~/.config/systemd/user/default.target.wants/ygg-layer.service "
            "~/.config/omarchy/plugins/yggdrasil.roots ~/.local/bin/ygg-layer ~/.local/state/yggdrasil/layer-install "
            "~/.local/state/yggdrasil/layer ~/.local/share/yggdrasil/layer ~/.config/yggdrasil/layer.json; do "
            "if [ -e $p ] || [ -L $p ]; then echo $p; fi; done; "
            "grep -rlI --exclude='clean-*' -e ygg-layer -e 'yggdrasil[.]roots' -e 'Yggdrasil layer' "
            "~/.config/omarchy ~/.config/systemd 2>/dev/null; "
            "grep -l 'yggdrasil[.]' ~/.config/omarchy/extensions/omarchy-menu.jsonc 2>/dev/null")[1].split()
        self.note(f"still there by name (unit, bar mark, panel, menu rows, hook, link, state): {there or 'none'}")
        different = []
        for relative in (".config/omarchy/shell.json", ".config/omarchy/extensions/omarchy-menu.jsonc"):
            name = relative.rsplit("/", 1)[1]
            said = self.sh(
                f"a={TOOLS}/before/{name}; b=$HOME/{relative}; if [ ! -e $a ] && [ ! -e $b ]; then echo absent before and now; "
                "elif cmp -s $a $b; then echo the same bytes; else echo DIFFERENT; "
                "python3 -c 'import json,sys; a,b=(json.load(open(f)) for f in sys.argv[1:]); print(\"same as JSON\" if a==b else "
                "\"not the same as JSON either\")' $a $b 2>/dev/null; diff $a $b | head -n 30; fi")[1].strip()
            self.note(f"{name}: {said}")
            if said.startswith("DIFFERENT"):
                different.append(name)
        expect(code == 0, "the uninstall command failed: " + out.strip()[-300:])
        expect(active != "active" and not listening, "the layer still runs")
        expect(not there, f"the layer leaves {there} behind")
        expect(not different, f"{different} not as before the install")
        expect(not wrong and len(added) == len(expected), "the machine is not as it was")

    def uninstall_twice(self):
        code, out = self.install("uninstall")
        self.note("a second uninstall said: " + out.strip()[-200:])
        expect("nothing" in out.lower(), "a second uninstall does not say there is nothing to remove")

    def full(self, second):
        if not self.step("machine up, desktop session", self.machine_up):
            return
        worked_around = self.sh(f"test -f {TOOLS}/root-install-2.log")[0] == 0
        self.step("root answers" + (" (installed with the BRIDGE_BINARY workaround: NOT what a stranger does)"
                                    if worked_around else ""), self.root_answers)
        self.step("the user's files before", self.baseline)
        if self.package.kind != "tree":
            self.step("a package with a wrong signature or changed bytes is refused", self.refusals)
        # a failed step does not stop the walk: one run finds everything
        self.step("install the layer with its one command", self.first_install)
        if not hasattr(self, "touched"):
            self.after = self.manifest("after-install")
            self.touched = sorted(p for p in set(self.before) | set(self.after)
                                  if self.before.get(p) != self.after.get(p) and p not in self.volatile)
        self.step("the checks pass", self.checks_pass)
        self.step("`ygg-layer status` from a new terminal", self.terminal_status)
        self.step("the layer reads the root", self.sees_root)
        self.step("the v1.2.2 app's 403 and the layer anyway", self.app_refuses)
        self.step("bar mark drawn", self.bar)
        self.step("panel opens and is drawn", self.panel)
        self.step("menu rows", self.menu)
        self.step("no Open trunk without a trunk", self.no_trunk)
        self.step("/layer page and the links", self.page)
        self.step("a question: dot, one notification, its link", self.question)
        self.step("root stopped is shown, root back is fine", self.root_stops)
        self.step("restart of the computer", self.restart)
        self.step("second run of the same file", self.run_again)
        if second:
            self.step("update to a newer package", lambda: self.update(second))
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
            self.use(self.package, "layer-package")

        if not self.step("machine up, no root", up):
            return
        self.step("the user's files before", self.baseline)

        def install():
            code, out = self.install()
            time.sleep(40)
            self.after = self.manifest("after-install")
            self.touched = sorted(p for p in set(self.before) | set(self.after)
                                  if self.before.get(p) != self.after.get(p) and p not in self.volatile)
            self.note(f"{len(self.touched)} entries touched: {self.touched}")
            self.note(f"Yggdrasil notifications: {self.notifications()}")
            shot = self.shot("bar")
            if code == 0:
                self.note("check: " + self.checks()[1])
                mark = self.bar_mark(shot)
                self.m.click(*mark or (vm.WIDTH // 2, 10))
                time.sleep(3)
                self.shot("panel")
                self.m.key("esc")
                expect(re.search(r"(?i)no (yggdrasil )?root|root (is )?not (found|answering|installed)|nothing answers", out),
                       "installed on a computer with no root and said nothing about it")
            else:
                expect(re.search(r"(?i)no yggdrasil root|root", out), "it refused without saying why")
                expect(not [p for p in self.touched if not p.startswith(".local/share/clean-test")],
                       "it refused, but changed files anyway")

        self.step("install on a computer with no root", install)
        self.step("uninstall there", self.uninstall_none)

    def uninstall_none(self):
        if self.releases():
            return self.uninstall()
        code, out = self.install("uninstall")
        self.note(f"nothing was installed; uninstall exit {code}: {out.strip()[-200:]}")
        expect("nothing" in out.lower(), "uninstall does not say there is nothing to remove")

    def root_removed(self):
        if not self.step("machine up", self.machine_up):
            return
        self.step("the user's files before", self.baseline)

        def install():
            code, _ = self.install()
            time.sleep(3)
            self.after = self.manifest("after-install")
            self.touched = sorted(p for p in set(self.before) | set(self.after)
                                  if self.before.get(p) != self.after.get(p) and p not in self.volatile)
            expect(code == 0, "the installer failed")

        if not self.step("install the layer", install):
            return

        def remove_root():
            time.sleep(20)
            code, out = self.sh("cd ~/Downloads && bash install.sh --uninstall -y 2>&1", timeout=300)
            self.note(out.strip()[-600:])
            expect(code == 0, "the root's uninstall failed")
            time.sleep(20)
            self.shot("root-removed")
            self.note("the layer's program afterwards: " + ("there" if self.sh(f"test -e {PROGRAM}")[0] == 0 else
                                                            "gone with the root's folders (its README says so)"))
            self.at_rest("after the root's --uninstall")

        def killed():
            self.sh("systemctl --user kill --signal=SIGKILL ygg-layer")
            time.sleep(20)
            self.at_rest("after the service was killed")

        def restarted():
            self.m.reboot()
            self.m.wait_desktop(300)
            time.sleep(30)
            self.shot("root-removed-restart")
            self.at_rest("after a restart of the computer")
            self.note("journal: " + self.sh("journalctl --user -b -u ygg-layer --no-pager -o cat | tail -n 8")[1].strip())

        self.step("root's --uninstall: the unit comes to rest", remove_root)
        self.step("the service dies: not started again and again", killed)
        self.step("restart of the computer: the unit rests", restarted)
        self.step("then `omarchy-layer.sh uninstall`, offline, leaves nothing", self.uninstall_offline)

    def at_rest(self, when):
        """systemd is not starting the unit over and over: two looks, 45 s apart."""
        def look():
            out = self.sh("systemctl --user show ygg-layer -p ActiveState -p SubState -p NRestarts -p Result")[1]
            return dict(line.split("=", 1) for line in out.split() if "=" in line)

        first = look()
        time.sleep(45)
        second = look()
        self.note(f"{when}: {first}; 45 s later {second}")
        expect(first and second, "systemd said nothing about the unit")
        expect(second.get("NRestarts") == first.get("NRestarts") and second.get("ActiveState") != "activating"
               and second.get("SubState") != "auto-restart", f"{when}: the unit is started again and again")

    def uninstall_offline(self):
        """As a stranger: nothing set, and no place to download from."""
        if self.package.served:
            self.sh(f"systemctl --user stop clean-serve-{self.package.port} 2>/dev/null")
            expect(self.sh(f"curl -s -m 3 -o /dev/null http://127.0.0.1:{self.package.port}/SHA256SUMS")[0] != 0,
                   "the local server still answers: this would not show it works offline")
        self.note("network of the machine: " + ("on" if self.m.net else "cut off"))
        kept = self.serve, self.env
        self.serve, self.env = "", ""
        try:
            self.uninstall()
        finally:
            self.serve, self.env = kept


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
    parser.add_argument("--update", help="a newer package for the update step")
    parser.add_argument("--note", action="append", default=[], help="a line for the head of the report")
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
    second = Package(args.update, args.env, GUEST_PORT + 1) if args.update else None
    network = package.kind == "url" or bool(second and second.kind == "url")
    header = (f"Package: `{args.package}` ({package.kind}). Network of the machine: "
              + ("on (the package is a URL)" if network else "cut off (ssh in only)")
              + (". **The app's /api/roots was FAKED** (--fake-app-door): not a stranger's machine from the app on."
                 if args.fake_app_door else "."))
    header += "".join(f"\n\n{line}" for line in args.note)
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

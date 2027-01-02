"""Read, decide, write. The home root every 5 s and after an event; the others every 15 s."""
import os
import re
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import quote, urlsplit

from . import agents, discover, health, menu, model, reader
from .config import become, config_problem, page_url, read_json, write_json
from .notify import Notifier
from .server import Server

HOME_S, PEER_S, SLOW_S = 5, 15, 60  # home, joined roots, what hardly moves (build, limits)
EVENT_GAP_S = 4  # a busy brain sends many events: read at most this often
HOLD_S = 45  # a list read longer ago than this is "not known"
OFF_S = 30  # a root is off once the brain has called it unreachable this long without a break
DOWN_GAP_S = 15  # two answers further apart than this do not make "without a break"
TIMEOUT_S = 6
WRITE_S = 15
FIRST_S = TIMEOUT_S + 1  # the longest the first snapshot waits for slow roots
TOKENS_S, TOKENS_LIMIT_S = 900, 600  # the token collector: how often, and how long it may take
# a count that cost more CPU than this waits longer for the next, in proportion (near a third of a percent of one
# core), and never more than so many times the usual
TOKENS_CPU_S, TOKENS_SLOWEST = 3, 2
LOST = 3  # home reads in a row that fail before the root is looked for again
LOOK_S = 20  # and not more often than this
COLLECTOR = Path(__file__).resolve().parents[2] / "tokens/tokens.py"


def clock():
    """Seconds that run on while the computer sleeps: what was read before a sleep is old after it."""
    return time.clock_gettime(getattr(time, "CLOCK_BOOTTIME", time.CLOCK_MONOTONIC))


def children_cpu():
    """CPU seconds of the programs this one ran and saw end."""
    t = os.times()
    return t.children_user + t.children_system


class Layer:
    def __init__(self, paths, cfg):
        self.paths, self.cfg = paths, cfg
        self.door_known = bool(cfg["door"])
        # what layer.json says is kept; the rest is found, and found again when it stops answering
        self.told = {"brain": cfg["brain"], "app": cfg["app"]}
        self.public = discover.public_of(paths, cfg["app"]) if cfg["app"] else ""
        self.failed_reads, self.look_due, self.refused_until = 0, 0, 0
        self.joined = ""
        self.chosen = read_json(paths.chosen) or {}
        self.waiting = paths.waiting.exists()
        # a trunk link only where there is a trunk: the app says its address, or its config joins it to one
        self.trunk_said, self.has_trunk = False, False
        self.told_page = cfg["page"]
        cfg["door"] = cfg["door"] or cfg["app"] or f"http://127.0.0.1:{discover.APP_PORTS[0]}"
        self.overview, self.at, self.tree, self.tree_read = None, 0, None, 0
        self.answered = {}  # id -> the overview's last word about a root that answered
        self.silent = {}  # id -> (unreachable since, last heard so)
        self.last_seen = {}
        self.tree_last = {}  # the tree is large and often unchanged: parsed only when it moved
        self.home_self, self.usage, self.slow_due = None, None, 0
        self.peers = {}  # id -> {rows, read, due, busy, tried}
        self.pool = ThreadPoolExecutor(max_workers=16)
        self.wake, self.stopped = threading.Event(), threading.Event()
        self.event, self.dirty = False, False
        self.notifier = Notifier(paths, cfg)
        self.server = None
        self.health_due = 0
        self.collector, self.tokens_due, self.tokens_since, self.tokens_cpu = None, 0, 0, 0
        self.owed, self.owed_now = paths.state / "tokens-run.json", False

    # ------------------------------------------------------------ reading

    def locate(self):
        """Where is the root? Asked at the start and after reads that failed."""
        if self.told["brain"] and self.told["app"]:
            return
        if clock() < self.look_due or (self.cfg["brain"] and self.cfg["app"] and self.failed_reads < LOST):
            return
        self.look_due = clock() + LOOK_S
        found = discover.find(self.paths, **self.told, chosen=self.chosen)
        self.joined = found["joined"]
        before = self.cfg["brain"], self.cfg["app"]
        if found["brain"] and found["brain"] != self.cfg["brain"]:
            self.cfg["brain"], self.cfg["app"] = found["brain"], self.told["app"]  # the old app was the old address's
        self.cfg["app"] = found["app"] or self.cfg["app"]  # nothing answering changes nothing
        if (self.cfg["brain"], self.cfg["app"]) != before:
            print(f"root: brain {self.cfg['brain'] or 'not found'}, app {self.cfg['app'] or 'not found'}", flush=True)
            self.tree_last.clear()
            self.refused_until, self.slow_due = 0, 0
        if found["app"]:
            self.public = found["public"]
            if not self.door_known:
                self.cfg["door"], self.slow_due = self.public or found["app"], 0

    def overview_now(self, me):
        """(the roots overview or None, the brain's GET /root when that is where it came from).
        The app gives its own to a paired device only when pairing is on: then the brain's is read,
        and the app is asked again a minute later."""
        app = self.cfg["app"]
        if app and clock() >= self.refused_until:
            status, overview = reader.fetch(f"{app}/api/roots", TIMEOUT_S)
            home = overview.get("home") if isinstance(overview, dict) else None
            if status in (401, 403):
                self.refused_until = clock() + SLOW_S
            elif not (me and isinstance(home, dict)) or discover.one_root(home, me):
                return overview
        return model.overview_of(me)  # also for an app that turns out to be another root's

    def switch_to(self, chosen):
        """The layer is another root's now: everything of the one before goes, then the new one is named."""
        if self.collector and self.collector.poll() is None:
            self.collector.kill()
            self.collector.wait()
        self.collector, self.tokens_due = None, 0
        self.overview, self.at, self.tree, self.tree_read = None, 0, None, 0
        self.home_self, self.usage, self.slow_due, self.refused_until = None, None, 0, 0
        self.answered, self.silent, self.last_seen, self.peers = {}, {}, {}, {}
        self.tree_last.clear()
        self.trunk_said, self.has_trunk, self.health_due, self.dirty = False, False, 0, False
        self.notifier.seen_roots.clear()  # what already waits there is not told as new
        become(self.paths, chosen)
        self.chosen = chosen
        if self.cfg["desktop"]:
            menu.write_rows(self.paths.menu, menu.rows_for(None, page_url(self.cfg)))

    def read_home(self):
        brain = self.cfg["brain"]
        me = discover.brain_at(brain) if brain else None
        if me is None and (brain or self.chosen):
            return False  # nobody says whose it would be
        if me:
            # a root given by hand is the one wanted; a found one must be the root this layer is of
            same = discover.same_root(self.chosen, me, brain)
            if not same and not self.told["brain"]:
                return False
            now = {"name": me["name"], "brain": brain, "main": me.get("main") or (self.chosen.get("main") if same else None)}
            if not same:
                self.switch_to(now)
            elif now != self.chosen:
                write_json(self.paths.chosen, now)
                self.chosen = now
        overview = self.overview_now(me)
        home = overview.get("home") if isinstance(overview, dict) else None
        # no `home` = the app could not ask its brain: that is "not read", never "all roots off"
        if not isinstance(home, dict) or not model.ok_id(home.get("name")):
            return False
        roots = overview.get("roots")
        overview = dict(overview, roots=[self.steady(r) for r in roots] if isinstance(roots, list) else [])
        self.overview, self.at, self.dirty = overview, int(time.time() * 1000), True
        tree = reader.get_json(f"{brain}/tree", TIMEOUT_S, self.tree_last, model.slim_row) if brain else None
        if isinstance(tree, list):  # one failed read keeps the list, as for the other roots
            self.tree, self.tree_read = tree, clock()
        self.home_self = me
        if clock() >= self.slow_due:
            self.find_door()
            usage = reader.get_json(f"{brain}/usage", TIMEOUT_S) if brain else None
            self.usage = usage if isinstance(usage, dict) else None
            self.slow_due = clock() + SLOW_S
        return True

    def find_door(self):
        """No `door` in the config: links go to the root's public address, as the app says it (its trunk)
        or as its config names it. Without one they go to the app itself. An app that does not answer
        changes nothing."""
        app = self.cfg["app"]
        build = reader.get_json(f"{app}/api/build", TIMEOUT_S) if app else None
        if isinstance(build, dict):
            trunk = build.get("trunkUrl")
            good = isinstance(trunk, str) and re.fullmatch(r"https?://[^\s/?#@]+", trunk.rstrip("/"))
            self.trunk_said = bool(good)
            if not self.door_known:
                self.cfg["door"] = trunk.rstrip("/") if good else self.public or app
        self.has_trunk = self.trunk_said or bool(app and discover.trunk_of(self.paths, app))
        self.find_page()

    def find_page(self):
        """A `page` that is the app's /layer is used only while the app has it: else the page here."""
        told, app = urlsplit(self.told_page), self.cfg["app"]
        doors = {urlsplit(u).netloc for u in (self.cfg["door"], app, self.public) if u}
        if app and told.path.rstrip("/") == "/layer" and told.netloc in doors:
            has = discover.has_page(app)
            if has is not None:
                self.cfg["page"] = self.told_page if has else ""

    def steady(self, root):
        """Truth rule 5: a root on a bad line stays as it was until it has been silent for OFF_S.
        One that was never heard answering is off at once."""
        rid = root.get("id") if isinstance(root, dict) else None
        if not model.ok_id(rid):
            return root
        if root.get("reachable") is True:
            self.answered[rid], self.last_seen[rid] = root, root.get("seen")
            self.silent.pop(rid, None)
            return root
        now = clock()
        since, heard = self.silent.get(rid, (now, now))
        if now - heard > DOWN_GAP_S:
            since = now
        self.silent[rid] = (since, now)
        if rid in self.answered and now - since < OFF_S:
            return self.answered[rid]
        self.answered.pop(rid, None)
        return dict(root, seen=root.get("seen") or self.last_seen.get(rid))

    def _fetch(self, root, peer):
        before, tried = peer["rows"], peer["tried"]
        try:
            data = reader.get_json(f"{self.cfg['brain']}/root/{quote(root, safe='')}/sessions", TIMEOUT_S)
            if isinstance(data, dict) and data.get("reachable") is True and isinstance(data.get("sessions"), list):
                peer["rows"], peer["read"] = data["sessions"], clock()
        finally:
            peer["busy"], peer["tried"] = False, True
            if not tried or peer["rows"] != before:  # nothing new: the next home read writes anyway
                self.dirty = True
                self.wake.set()

    def read_peers(self):
        """Each joined root on its own thread: a slow one holds nobody back. A root the brain
        calls off is not asked again until the brain says it answers, nor is one that is incognito:
        it is closed to every program here, and what was read of it before is let go."""
        for r in (self.overview or {}).get("roots") or []:
            if not isinstance(r, dict) or not model.ok_id(r.get("id")):
                continue
            peer = self.peers.setdefault(r["id"], {"rows": None, "read": 0, "due": 0, "busy": False, "tried": False})
            if r.get("reachable") is not True or r.get("incognito") is True:
                peer.update(rows=None, due=0, tried=True)
            elif not peer["busy"] and clock() >= peer["due"]:
                peer["busy"], peer["due"] = True, clock() + PEER_S
                self.pool.submit(self._fetch, r["id"], peer)

    def note_waiting(self):
        """The layer's root has not answered for a while: health and `ygg-layer status` say it, until it does."""
        # said once reads have failed for a while, and until one succeeds: a restart does not unsay it
        waiting = bool(self.chosen) and (self.failed_reads >= LOST or self.waiting and self.failed_reads > 0)
        if waiting == self.waiting:
            return
        self.waiting, self.health_due = waiting, 0
        if waiting:
            write_json(self.paths.waiting, {"since": int(time.time() * 1000)})
        else:
            self.paths.waiting.unlink(missing_ok=True)

    # ------------------------------------------------------------ writing

    def snapshot(self):
        now = clock()
        rows = {i: p["rows"] if p["rows"] is not None and now - p["read"] <= HOLD_S else None for i, p in self.peers.items()}
        tree = self.tree if now - self.tree_read <= HOLD_S else None
        state = health.last(self.paths) or model.empty_health()
        describe = ((self.home_self or {}).get("build") or {}).get("describe")
        state = dict(state, home_release=model.text_or_none(describe, 80))
        return model.build(
            self.cfg, self.at, self.overview, self.home_self, tree, rows, self.usage,
            read_json(self.paths.tokens), state, has_trunk=self.has_trunk,
        )

    def publish(self):
        self.dirty = False  # before building: a read that lands now is for the next one
        snapshot, asks = self.snapshot()
        if self.chosen:
            snapshot["of"] = self.chosen  # the page is shown only as long as this is the layer's root
        write_json(self.paths.snapshot, snapshot)
        if self.cfg["desktop"]:
            self.notifier.questions(snapshot, asks)
            self.desktop(snapshot)
        return snapshot

    def desktop(self, snapshot):
        ok, note = menu.write_rows(self.paths.menu, menu.rows_for(snapshot, page_url(self.cfg)))
        if not ok:
            print(f"menu: {note}", flush=True)

    # ------------------------------------------------------------ tokens

    def _collector_config(self):
        """The config the collector reads: layer.json. Only when no computer there is `here` does it
        get a copy with this computer added, so that its tokens are counted at all."""
        computers = [c for c in self.cfg["computers"] if isinstance(c, dict)]
        if not any(c.get("here") for c in computers):
            cid, conf = model.computer_of(self.cfg, self.overview["home"]["name"], self.cfg["hostname"])
            computers = [dict(conf, id=cid, here=True)] + [c for c in computers if c.get("id") != cid]
        elif not config_problem(self.paths.config):
            return self.paths.config
        path = self.paths.state / "tokens-config.json"
        write_json(path, dict(self.cfg, computers=computers))
        return path

    def _start_collector(self):
        # since when a count is owed: a run that succeeds takes the note away (health: two hours)
        self.owed_now = not self.owed.exists()
        if self.owed_now:
            write_json(self.owed, {"since": int(time.time() * 1000)})
        command = self.cfg["tokens_command"] or ([sys.executable, "-I", str(COLLECTOR)] if COLLECTOR.is_file() else None)
        if not command:
            return
        p = self.paths
        env = dict(os.environ, HOME=str(p.home), XDG_CONFIG_HOME=str(p.config_home), XDG_DATA_HOME=str(p.data_home),
                   XDG_STATE_HOME=str(p.state_home), PYTHONDONTWRITEBYTECODE="1")
        if str(p.home) != os.environ.get("HOME"):  # a scratch home keeps its cache too
            env["XDG_CACHE_HOME"] = str(p.home / ".cache")
        quiet = subprocess.DEVNULL
        self.tokens_cpu = children_cpu()
        self.collector = subprocess.Popen(
            [*command, "--config", str(self._collector_config())], env=env, stdin=quiet, stdout=quiet, stderr=quiet
        )
        self.tokens_since = clock()

    def tokens(self):
        """Every 15 to 30 minutes, beside the loop: the collector runs, leaves tokens.json and ends."""
        if self.collector is None:
            if clock() >= self.tokens_due:
                self.tokens_due = clock() + TOKENS_S
                self._start_collector()
        elif self.collector.poll() is not None:
            spent = children_cpu() - self.tokens_cpu  # its own and that of what it ran
            self.tokens_due += TOKENS_S * (min(TOKENS_SLOWEST, max(1, spent / TOKENS_CPU_S)) - 1)
            if self.collector.returncode:
                print(f"tokens: the collector ended with {self.collector.returncode}", flush=True)
            else:
                self.owed.unlink(missing_ok=True)
            self.collector, self.dirty = None, True
        elif clock() - self.tokens_since > TOKENS_LIMIT_S:
            self.collector.kill()

    def check(self):
        result = health.run(self.paths, self.cfg)
        kept = read_json(self.paths.snapshot) if self.overview is None else None
        if isinstance(kept, dict):  # nothing is read, so nothing else would bring the note to the panel
            write_json(self.paths.snapshot, dict(kept, health=dict(result, home_release=(kept.get("health") or {}).get("home_release"))))
        if self.cfg["desktop"]:
            health.tell(self.notifier, result, page_url(self.cfg))
        self.health_due = clock() + health.EVERY
        self.dirty = True

    # ------------------------------------------------------------ loop

    def _event(self):
        self.event = True
        self.wake.set()

    def run(self):
        self.paths.state.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.server = Server(self.paths, self.cfg)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        threading.Thread(
            target=reader.follow_events,
            args=(lambda: self.cfg["brain"] and f"{self.cfg['brain']}/event", self._event, self.stopped), daemon=True
        ).start()
        started, home_read, home_due, written = clock(), 0.0, 0.0, 0.0
        first = True
        while not self.stopped.is_set():
            self.wake.clear()
            now = clock()
            try:
                if now >= home_due or (self.event and now - home_read >= EVENT_GAP_S):
                    self.event, home_read, home_due = False, now, now + HOME_S
                    self.locate()
                    self.failed_reads = 0 if self.read_home() else self.failed_reads + 1
                    self.note_waiting()
                if self.overview:
                    self.read_peers()
                    waiting = first and now - started < FIRST_S and not all(p["tried"] for p in self.peers.values())
                    if not waiting and (self.dirty or now - written >= WRITE_S):
                        written, first = now, False
                        self.publish()
                    if self.cfg["desktop"]:  # installed: only then may it use ssh
                        self.tokens()
                if now >= self.health_due and (not first or now - started >= FIRST_S):
                    self.check()
            except Exception as error:  # one bad read must not end the service; no data in the log
                print(f"layer: {type(error).__name__} at line {error.__traceback__.tb_lineno}", flush=True)
                self.dirty = False
                self.stopped.wait(1)
            self.wake.wait(0.5)

    def stop(self, *_):
        self.stopped.set()
        self.wake.set()

    def close(self):
        if self.server:
            self.server.shutdown()
            self.server.server_close()
        self.notifier.wait()
        if self.collector and self.collector.poll() is None:
            self.collector.kill()
            self.collector.wait()
            if self.owed_now:  # stopped by us, not failed
                self.owed.unlink(missing_ok=True)
        self.pool.shutdown(wait=False, cancel_futures=True)


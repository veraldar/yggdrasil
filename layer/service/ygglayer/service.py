"""Read, decide, write. The home root every 5 s and after an event; the others every 15 s."""
import os
import re
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import quote

from . import agents, health, menu, model, reader
from .config import config_problem, page_url, read_json, write_json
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
COLLECTOR = Path(__file__).resolve().parents[2] / "tokens/tokens.py"


def clock():
    """Seconds that run on while the computer sleeps: what was read before a sleep is old after it."""
    return time.clock_gettime(getattr(time, "CLOCK_BOOTTIME", time.CLOCK_MONOTONIC))


class Layer:
    def __init__(self, paths, cfg):
        self.paths, self.cfg = paths, cfg
        self.door_known = bool(cfg["door"])
        cfg["door"] = cfg["door"] or cfg["app"]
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
        self.collector, self.tokens_due, self.tokens_since = None, 0, 0
        self.owed, self.owed_now = paths.state / "tokens-run.json", False

    # ------------------------------------------------------------ reading

    def read_home(self):
        app, brain = self.cfg["app"], self.cfg["brain"]
        overview = reader.get_json(f"{app}/api/roots", TIMEOUT_S)
        home = overview.get("home") if isinstance(overview, dict) else None
        # no `home` = the app could not ask its brain: that is "not read", never "all roots off"
        if not isinstance(home, dict) or not model.ok_id(home.get("name")):
            return False
        roots = overview.get("roots")
        overview = dict(overview, roots=[self.steady(r) for r in roots] if isinstance(roots, list) else [])
        self.overview, self.at, self.dirty = overview, int(time.time() * 1000), True
        tree = reader.get_json(f"{brain}/tree", TIMEOUT_S, self.tree_last)
        if isinstance(tree, list):  # one failed read keeps the list, as for the other roots
            self.tree, self.tree_read = tree, clock()
        if clock() >= self.slow_due:
            self.find_door()
            me, usage = reader.get_json(f"{brain}/root", TIMEOUT_S), reader.get_json(f"{brain}/usage", TIMEOUT_S)
            self.home_self = me if isinstance(me, dict) else None
            self.usage = usage if isinstance(usage, dict) else None
            self.slow_due = clock() + SLOW_S
        return True

    def find_door(self):
        """No `door` in the config: links go through the user's trunk, whose address the app knows. Without a
        trunk they go to the app itself. An app that does not answer changes nothing."""
        build = None if self.door_known else reader.get_json(f"{self.cfg['app']}/api/build", TIMEOUT_S)
        if isinstance(build, dict):
            trunk = build.get("trunkUrl")
            good = isinstance(trunk, str) and re.fullmatch(r"https?://[^\s/?#@]+", trunk.rstrip("/"))
            self.cfg["door"] = trunk.rstrip("/") if good else self.cfg["app"]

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
            read_json(self.paths.tokens), state,
        )

    def publish(self):
        self.dirty = False  # before building: a read that lands now is for the next one
        snapshot, asks = self.snapshot()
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
        command = self.cfg["tokens_command"] or ([sys.executable, str(COLLECTOR)] if COLLECTOR.is_file() else None)
        if not command:
            return
        p = self.paths
        env = dict(os.environ, HOME=str(p.home), XDG_CONFIG_HOME=str(p.config_home), XDG_DATA_HOME=str(p.data_home),
                   XDG_STATE_HOME=str(p.state_home), PYTHONDONTWRITEBYTECODE="1")
        if str(p.home) != os.environ.get("HOME"):  # a scratch home keeps its cache too
            env["XDG_CACHE_HOME"] = str(p.home / ".cache")
        quiet = subprocess.DEVNULL
        self.collector = subprocess.Popen(
            [*command, "--config", str(self._collector_config())], env=env, stdin=quiet, stdout=quiet, stderr=quiet
        )
        self.tokens_since = clock()

    def tokens(self):
        """Every 15 minutes, beside the loop: the collector runs, leaves tokens.json and ends."""
        if self.collector is None:
            if clock() >= self.tokens_due:
                self.tokens_due = clock() + TOKENS_S
                self._start_collector()
        elif self.collector.poll() is not None:
            if self.collector.returncode:
                print(f"tokens: the collector ended with {self.collector.returncode}", flush=True)
            else:
                self.owed.unlink(missing_ok=True)
            self.collector, self.dirty = None, True
        elif clock() - self.tokens_since > TOKENS_LIMIT_S:
            self.collector.kill()

    def check(self):
        result = health.run(self.paths, self.cfg)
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
            target=reader.follow_events, args=(f"{self.cfg['brain']}/event", self._event, self.stopped), daemon=True
        ).start()
        started, home_read, home_due, written = clock(), 0.0, 0.0, 0.0
        first = True
        while not self.stopped.is_set():
            self.wake.clear()
            now = clock()
            try:
                if now >= home_due or (self.event and now - home_read >= EVENT_GAP_S):
                    self.event, home_read, home_due = False, now, now + HOME_S
                    self.read_home()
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


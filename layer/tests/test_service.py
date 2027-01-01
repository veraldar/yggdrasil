"""The running service against the fake brain."""
import json
import re
import stat
import sys
import time
import urllib.error
import urllib.request
from html import unescape
from html.parser import HTMLParser

import pytest
from conftest import CONTRACT, script, until, validate
from fake_brain import root, session
from ygglayer import menu, model, page, reader, service


def q(sid, needs="Which room? I suggest the office.", **kw):
    return session(sid, f"Task {sid}", status="blocked", needs=needs, needs_at=kw.pop("needs_at", 1798000000000), **kw)


def get(port, path="/v1.json", host=None, method="GET"):
    req = urllib.request.Request(f"http://127.0.0.1:{port}{path}", method=method, headers={"Host": host} if host else {})

    class Stay(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *a):
            return None

    try:
        with urllib.request.build_opener(Stay).open(req, timeout=5) as r:
            return r.status, r.read(), r.headers
    except urllib.error.HTTPError as e:
        return e.code, e.read(), e.headers


def test_snapshot_file_and_address(fake, start):
    fake.tree = [q("s1")]
    run = start()
    snap = until(lambda: run.snapshot()["roots"][1]["questions_total"] == 0 and run.snapshot())
    validate(snap)
    assert stat.S_IMODE(run.paths.snapshot.stat().st_mode) == 0o600
    assert [r["id"] for r in snap["roots"]] == ["oak", "ash", "elm"]
    assert snap["limits"][0]["name"] == "Claude, week" and snap["health"]["home_release"] == "v1.2.2-1"
    code, body, _ = get(start.port)
    assert code == 200 and json.loads(body)["contract"] == 1
    checks = until(lambda: {c["id"]: c["ok"] for c in run.snapshot()["health"]["checks"] if c["at"]})
    assert checks == {"roots": True, "panel": None, "menu": True, "agents": None, "page": True}
    assert not list(run.paths.state.glob(".v1.json*"))  # replaced by rename, no leftovers


def test_written_again_while_nothing_changes(fake, start):
    run = start()
    first = until(run.snapshot)["at"]
    until(lambda: run.snapshot()["at"] > first + 300)


def test_a_slow_root_holds_nobody_back(fake, start, monkeypatch):
    monkeypatch.setattr(service, "TIMEOUT_S", 3.0)
    monkeypatch.setattr(service, "FIRST_S", 0.8)
    fake.delay["/root/ash/sessions"] = 20
    fake.sessions["elm"] = [q("e1")]
    began = time.monotonic()
    run = start()
    until(lambda: run.root("elm")["questions_total"] == 1, 4)
    assert time.monotonic() - began < 2.5 and run.root("ash")["questions_total"] is None
    # elm and the home root keep moving while ash hangs
    fake.sessions["elm"] = [q("e1"), q("e2", needs="Another?", needs_at=1798000001000)]
    fake.home["running"] = 7
    until(lambda: run.root("elm")["questions_total"] == 2 and run.root("oak")["working"] == 7, 2)


def test_a_dripping_answer_ends_at_the_timeout():
    import socket
    import threading

    server = socket.create_server(("127.0.0.1", 0))

    def drip():
        conn, _ = server.accept()
        conn.recv(1000)
        conn.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: 1000\r\n\r\n")
        try:
            for _ in range(100):
                conn.sendall(b" ")
                time.sleep(0.2)
        except OSError:
            pass

    threading.Thread(target=drip, daemon=True).start()
    began = time.monotonic()
    assert reader.get_json(f"http://127.0.0.1:{server.getsockname()[1]}/", 1.0) is None
    assert time.monotonic() - began < 2.0


def test_a_root_goes_off_and_returns(fake, start):
    fake.sessions["elm"] = [q("e1")]
    run = start()
    until(lambda: run.root("elm")["questions_total"] == 1)
    fake.roots[1].update(reachable=False, running=0)
    elm = until(lambda: run.root("elm")["state"] == "off" and run.root("elm"))
    assert (elm["questions_total"], elm["working"], elm["off_reason"]) == (None, None, "no reason given")
    assert run.snapshot()["counts"]["answering"] == 2
    asked = sum(p == "/root/elm/sessions" for _, p in fake.hits)
    time.sleep(0.8)
    assert sum(p == "/root/elm/sessions" for _, p in fake.hits) == asked  # an off root is left alone
    fake.roots[1].update(reachable=True, running=1)
    until(lambda: run.root("elm")["questions_total"] == 1 and run.root("elm")["state"] == "working")
    assert start.notes() == []  # the same question, not told again


def test_an_incognito_root_is_not_asked(fake, start):
    fake.sessions["elm"] = [q("e1")]
    run = start()
    until(lambda: run.root("elm")["questions_total"] == 1)
    fake.roots[1].update(incognito=True)
    elm = until(lambda: run.root("elm")["questions_total"] is None and run.root("elm"))
    assert elm["reachable"] is True and elm["questions"] == []
    asked = sum(p == "/root/elm/sessions" for _, p in fake.hits)
    time.sleep(1)  # three of its turns
    assert sum(p == "/root/elm/sessions" for _, p in fake.hits) == asked
    fake.roots[1].update(incognito=False)
    until(lambda: run.root("elm")["questions_total"] == 1)


def test_a_read_that_keeps_failing_becomes_not_known(fake, start):
    fake.sessions["elm"] = [q("e1")]
    run = start()
    until(lambda: run.root("elm")["questions_total"] == 1)
    fake.fail.add("/root/elm/sessions")
    until(lambda: run.root("elm")["questions_total"] is None)
    assert run.root("elm")["questions"] == [] and run.root("elm")["reachable"]


def test_the_home_list_is_held_like_the_others_and_then_not_known(fake, start):
    fake.tree = [q("s1")]
    fake.sessions = {"ash": [], "elm": []}
    run = start()
    until(lambda: run.root("oak")["questions_total"] == 1 and run.snapshot()["counts"]["asking"] == 1)
    fake.fail.add("/tree")
    time.sleep(0.7)  # one failed read, and several more: the list is still young
    assert run.root("oak")["questions_total"] == 1 and "oak — 1 question waiting" in run.paths.menu.read_text()
    snap = until(lambda: run.root("oak")["questions_total"] is None and run.snapshot())
    assert (snap["counts"]["asking"], snap["counts"]["asking_unknown"]) == (None, 1)
    until(lambda: "oak — questions not known" in run.paths.menu.read_text())
    out = get(start.port, "/layer")[1].decode()
    assert "questions not known" in out and "questions of 1 root not known" in out
    fake.fail.clear()
    until(lambda: run.root("oak")["questions_total"] == 1)
    assert start.notes() == []


# ---------------------------------------------------------------- truth rule 5: a root on a bad line

def test_a_short_silence_does_not_turn_a_root_off(fake, start):
    fake.sessions["elm"] = [q("e1")]
    fake.roots[1].update(running=2)
    run = start()
    until(lambda: run.root("elm")["questions_total"] == 1)
    began = time.monotonic()
    fake.roots[1].update(reachable=False, running=0)
    seen = []
    while time.monotonic() - began < service.OFF_S * 0.6:
        seen.append((run.root("elm")["state"], run.root("elm")["working"], run.snapshot()["counts"]["answering"]))
        time.sleep(0.05)
    assert set(seen) == {("working", 2, 3)}
    # back, and silent again: the time starts over
    fake.roots[1].update(reachable=True, running=2)
    time.sleep(0.7)
    fake.roots[1].update(reachable=False, running=0)
    time.sleep(service.OFF_S * 0.6)
    assert run.root("elm")["state"] == "working"


def test_a_long_silence_turns_it_off_with_the_time_it_was_last_seen(fake, start):
    run = start()
    until(lambda: run.root("elm")["reachable"])
    last_seen = int(time.time() * 1000) - 5000
    began = time.monotonic()
    fake.roots[1].update(reachable=False, running=0, seen=last_seen)
    elm = until(lambda: run.root("elm")["state"] == "off" and run.root("elm"))
    assert time.monotonic() - began >= service.OFF_S * 0.9
    assert (elm["seen_at"], elm["working"], elm["questions_total"]) == (last_seen, None, None)


def test_a_root_never_seen_answering_is_off_at_once(fake, start):
    fake.roots[1].update(reachable=False, running=0)
    began = time.monotonic()
    run = start()
    until(lambda: run.root("elm")["state"] == "off")
    assert time.monotonic() - began < service.OFF_S


def test_a_gap_in_reading_is_not_thirty_seconds_of_silence(fake, start, monkeypatch):
    """While the app cannot be asked nothing is known: the silence is counted again from the next answer."""
    monkeypatch.setattr(service, "DOWN_GAP_S", 1.0)
    run = start()
    until(lambda: run.root("elm")["reachable"])
    fake.roots[1].update(reachable=False, running=0)
    until(lambda: "elm" in run.layer.silent)  # heard silent once
    fake.home_null = True
    time.sleep(service.OFF_S + 0.5)
    fake.home_null = False
    time.sleep(0.3)
    assert run.root("elm")["state"] == "quiet"
    until(lambda: run.root("elm")["state"] == "off")


def test_after_a_sleep_nothing_read_before_it_is_shown_as_current(fake, start, monkeypatch):
    real, slept = time.clock_gettime, [0]
    # asleep, the boot-time clock runs on and the monotonic one does not
    monkeypatch.setattr(service.time, "clock_gettime", lambda i: real(i) + (slept[0] if i == time.CLOCK_BOOTTIME else 0))
    fake.sessions["elm"] = [q("e1")]
    fake.tree = [q("s1")]
    run = start()
    until(lambda: run.root("elm")["questions_total"] == 1 and run.root("oak")["questions_total"] == 1)
    run.stop()
    slept[0] = 8 * 3600
    snapshot, _ = run.layer.snapshot()
    totals = {r["id"]: r["questions_total"] for r in snapshot["roots"]}
    assert totals == {"oak": None, "ash": None, "elm": None}


def test_brain_restart_goes_stale_and_comes_back(fake, start):
    fake.tree = [q("s1")]
    fake.home["running"] = 4
    run = start()
    until(lambda: run.root("oak")["working"] == 4 and run.root("elm")["questions_total"] == 0)
    fake.stop()
    time.sleep(0.5)
    frozen = run.snapshot()["at"]
    time.sleep(1.0)
    down = run.snapshot()
    validate(down)
    assert down["at"] == frozen and down["counts"]["roots"] == 3  # kept, with its age
    assert all(r["state"] != "off" for r in down["roots"])
    fake.home["running"] = 1
    fake.start()
    until(lambda: run.snapshot()["at"] > frozen and run.root("oak")["working"] == 1, 10)
    assert start.notes() == []


def test_app_up_brain_down_is_not_all_off(fake, start):
    run = start()
    until(lambda: run.root("elm")["reachable"])
    fake.home_null = True
    time.sleep(0.6)
    at = run.snapshot()["at"]
    time.sleep(0.6)
    assert run.snapshot()["at"] == at and run.root("elm")["reachable"] and run.root("ash")["state"] == "quiet"


def test_nothing_read_yet(fake, start):
    fake.home_null = True
    run = start()
    until(lambda: get(start.port, "/layer")[0] == 200)
    time.sleep(0.5)
    assert not run.paths.snapshot.exists() and get(start.port)[0] == 503
    assert b"Not known yet" in get(start.port, "/layer")[1]


def test_an_event_reads_at_once(fake, start, monkeypatch):
    monkeypatch.setattr(service, "HOME_S", 30)
    monkeypatch.setattr(service, "WRITE_S", 30)
    run = start()
    until(lambda: run.snapshot() and fake.streams)
    time.sleep(0.6)
    fake.home["running"] = 9
    fake.event("message.part.updated")  # not one that matters
    time.sleep(0.6)
    assert run.root("oak")["working"] == 2
    fake.event("tree.updated")
    until(lambda: run.root("oak")["working"] == 9, 2)


def test_many_events_read_at_most_every_gap(fake, start, monkeypatch):
    monkeypatch.setattr(service, "HOME_S", 30)
    monkeypatch.setattr(service, "EVENT_GAP_S", 0.5)
    run = start()
    until(lambda: run.snapshot() and fake.streams)
    seen = sum(p == "/api/roots" for _, p in fake.hits)
    end = time.monotonic() + 2
    while time.monotonic() < end:
        fake.event("session.updated")
        time.sleep(0.02)
    assert 2 <= sum(p == "/api/roots" for _, p in fake.hits) - seen <= 6


# ---------------------------------------------------------------- notifications

def test_one_notification_per_new_question_and_never_again(fake, start):
    fake.tree = [q("old")]
    fake.sessions["elm"] = [q("e-old")]
    run = start()
    until(lambda: run.root("elm")["questions_total"] == 1)
    time.sleep(0.5)
    assert start.notes() == []  # they already waited when the service came up
    hostile = q("e-new", needs='<a href="https://evil.example/x">ok</a>; $(touch /tmp/ygg-owned) & `id` -g --exec rm', needs_at=1798000005000, proxy="ses_here")
    fake.sessions["elm"] = [q("e-old"), hostile]
    note = until(start.notes)[0]
    assert note[:6] == ["--app-name", "Yggdrasil", "-u", "normal", "elm has a question for you", note[5]]
    assert note[6:] == ["--exec", "xdg-open", "https://home.example/session/task-e-new?id=ses_here"]
    assert "<" not in note[5] and "://" not in note[5] and "$(touch /tmp/ygg-owned)" in note[5]
    # re-worded by the brain: the same question (its time stays)
    hostile["card"]["needs"] = "Asked in other words?"
    time.sleep(1.0)
    assert len(start.notes()) == 1
    # a restart of the service: not told again, and the other one that waits neither
    run.stop()
    start()
    time.sleep(1.5)
    assert len(start.notes()) == 1


def test_three_at_once_and_then_one_summary(fake, start):
    run = start()
    until(lambda: run.root("elm")["questions_total"] == 0)
    fake.sessions["elm"] = [q(f"e{i}", needs=f"q{i}", needs_at=1798000000000 + i) for i in range(5)]
    until(lambda: len(start.notes()) >= 4)
    time.sleep(0.6)
    notes = start.notes()
    assert len(notes) == 4
    assert [n[4] for n in notes] == ["elm has a question for you"] * 3 + ["2 more questions wait"]


def test_no_desktop_without_the_install(fake, start, desktop_calls):
    run = start(desktop=False)
    until(lambda: run.root("elm")["questions_total"] == 0)
    fake.sessions["elm"] = [q("e1")]
    until(lambda: run.root("elm")["questions_total"] == 1)
    time.sleep(0.3)
    assert start.notes() == [] and not run.paths.menu.exists()


def test_menu_rows_follow_the_roots(fake, start):
    run = start()
    until(lambda: run.paths.menu.exists())
    fake.sessions["elm"] = [q("e1")]
    rows = until(lambda: "elm — 1 question waiting" in run.paths.menu.read_text() and menu.parse(run.paths.menu.read_text()))
    assert rows["yggdrasil.ask-elm"]["action"] == "xdg-open 'https://home.example/session/task-e1?id=e1'"
    assert rows["yggdrasil.main"]["action"] == "xdg-open https://home.example/session/main"


COLLECTOR = """
import json, os, sys, time
config = json.load(open(sys.argv[sys.argv.index("--config") + 1]))
path = os.environ["XDG_STATE_HOME"] + "/yggdrasil/layer/tokens.json"
runs = 1 + (json.load(open(path))["today"] if os.path.exists(path) else 0)
computers = [{"id": c["id"], "today": runs, "week": runs, "at": 1798000000000} for c in config["computers"] if c.get("here")]
tokens = {"at": int(time.time() * 1000), "today": runs, "week": runs, "computers": computers, "roots": [], "models": [], "not_counted": []}
json.dump(tokens, open(path, "w"))
"""


def test_the_token_collector_is_run_and_its_file_is_merged(fake, start, tmp_path, monkeypatch):
    monkeypatch.setattr(service, "TOKENS_S", 0.5)
    (tmp_path / "collect.py").write_text(COLLECTOR)
    run = start(tokens_command=[sys.executable, str(tmp_path / "collect.py")], hostname="Desk Host")
    tokens = until(lambda: run.snapshot()["tokens"])
    here = [c["id"] for c in run.snapshot()["computers"] if c["here"]]
    assert [c["id"] for c in tokens["computers"]] == here == ["Desk-Host"]  # this computer is named for it
    until(lambda: run.snapshot()["tokens"]["today"] >= 2)  # and it runs again


def test_a_collector_that_hangs_is_stopped_with_the_service(fake, start, tmp_path):
    run = start(tokens_command=[str(script(tmp_path / "bin/hang", "exec sleep 60\n"))])
    child = until(lambda: run.layer.collector)
    until(run.snapshot)  # the service goes on beside it
    run.stop()
    assert child.poll() is not None


# ---------------------------------------------------------------- the server

def test_host_check_and_read_only(fake, start):
    start(hosts=["layer.example", "box.example:8447"])
    until(lambda: get(start.port)[0] == 200)
    for host in (f"127.0.0.1:{start.port}", "localhost", f"[::1]:{start.port}", "layer.example", "box.example:8447", "home.example"):
        assert get(start.port, "/layer", host)[0] == 200, host
    for host in ("evil.example", "127.0.0.1.evil.example", "localhost.evil.example", "box.example", "layer.example.evil.example", ""):
        for path in ("/layer", "/v1.json"):
            assert get(start.port, path, host or " ")[0] == 403, (host, path)
    for method in ("POST", "PUT", "DELETE", "PATCH"):
        assert get(start.port, "/v1.json", method=method)[0] == 501
    assert get(start.port, "/layer/nope")[0] == 404 and get(start.port, "/layerx")[0] == 404
    assert get(start.port, "/layer/../../etc/passwd")[0] == 404
    code, _, headers = get(start.port, "/roots/oak")
    assert (code, headers["Location"]) == (302, "https://home.example/roots/oak")
    code, _, headers = get(start.port, "/session/main-ash?id=ses_ash")
    assert (code, headers["Location"]) == (302, "https://home.example/session/main-ash?id=ses_ash")
    code, body, headers = get(start.port, "/layer", method="HEAD")
    assert code == 200 and body == b"" and "script-src 'sha256-" in headers["Content-Security-Policy"]


def test_it_listens_on_loopback_only(fake, start):
    run = start()
    until(lambda: run.layer.server)
    assert run.layer.server.server_address[0] == "127.0.0.1"


# ---------------------------------------------------------------- the page and hostile data

class Tags(HTMLParser):
    def __init__(self):
        super().__init__()
        self.tags, self.attrs, self.text = [], [], ""
        self.inside = None

    def handle_starttag(self, tag, attrs):
        self.tags.append(tag)
        self.attrs += [(tag, k, v) for k, v in attrs]
        self.inside = tag

    def handle_data(self, data):
        if self.inside not in ("script", "style"):
            self.text += data


ALLOWED = {"html", "head", "meta", "title", "style", "body", "main", "nav", "a", "div", "svg", "g", "path", "span", "i", "h1", "h2", "h3",
           "small", "section", "details", "summary", "b", "dl", "dt", "dd", "ul", "li", "p", "script", "table", "thead", "tbody", "tr",
           "th", "td", "br", "code", "input", "label"}


def test_hostile_fixture_leaks_no_markup():
    snapshot = json.loads((CONTRACT / "fixtures/hostile.json").read_text())
    snapshot["roots"][1].update(release="<script>alert(1)</script>", network='"><img onerror=x>', off_reason="<b>")
    snapshot["computers"][1]["name"] = "</style><script>x()</script>"
    snapshot["limits"][0]["name"] = "<iframe>"
    snapshot["links"]["relay"] = None
    snapshot["roots"][1]["url"] = 'https://home.example/roots/a" onmouseover="x()'
    snapshot["roots"][1]["questions"][0]["url"] = "javascript:alert(1)"
    for view in page.VIEWS:
        parsed = Tags()
        parsed.feed(page.render(snapshot, view, "https://home.example", now=snapshot["at"]))
        assert set(parsed.tags) <= ALLOWED, (view, set(parsed.tags) - ALLOWED)
        assert parsed.tags.count("script") == 1 and parsed.tags.count("style") == 1
        assert not [a for a in parsed.attrs if a[1].startswith("on")]
        for tag, key, value in parsed.attrs:
            if key in ("href", "src"):
                assert value == "#" or value.startswith(("/", "http://", "https://")), value
    roots = page.render(snapshot, "", "https://home.example", now=snapshot["at"])
    assert "&lt;img src=&quot;https://example.invalid/x&quot;&gt;" in roots and "<img" not in roots


def test_every_fixture_renders_and_stays_on_the_door():
    for name in ("calm", "running", "asking", "off", "paused", "hostile"):
        snapshot = json.loads((CONTRACT / f"fixtures/{name}.json").read_text())
        validate(snapshot)
        for view in page.VIEWS:
            out = page.render(snapshot, view, "https://home.example", now=snapshot["at"])
            assert "Not fresh" not in out and "https://home.example" not in out.replace("https://example.invalid", "")
    old = page.render(snapshot, "", "https://home.example", now=snapshot["at"] + 46_000)
    assert "Not fresh: these numbers are 46 s old." in old and 'class="grey"' in old


def leaks(out, asked, roots):
    """Question texts and titles found in a page: as written, escaped, or as the slug of a session link.
    The one session link a page may carry is a root's own MAIN."""
    out = unescape(out)
    for r in roots:
        if r["main_url"]:
            out = out.replace(f'href="{r["main_url"].removeprefix("https://home.example")}"', "")
    words = {w for q in asked for v in (q["title"], q["text"]) for w in (v, v[:24], model.slugify(v)) if len(w) > 3}
    return sorted(w for w in words if w in out) + (["/session/"] if "/session/" in out else [])


def test_no_question_text_or_title_is_in_any_view_of_any_fixture():
    seen = 0
    for path in sorted((CONTRACT / "fixtures").glob("*.json")):
        snapshot = json.loads(path.read_text())
        asked = [q for r in snapshot["roots"] for q in r["questions"]]
        for i, x in enumerate(asked):  # and once more with words that can be nothing else
            x.update(title=f"Zebra crossing {i}", text=f"Walrus or penguin {i}?")
        original = [q for r in json.loads(path.read_text())["roots"] for q in r["questions"]]
        for view in page.VIEWS:
            for data in (json.loads(path.read_text()), snapshot):
                assert leaks(page.render(data, view, "https://home.example", now=data["at"]), original + asked, data["roots"]) == [], (path.name, view)
        seen += len(asked)
    assert seen  # the fixtures do ask something


def test_the_served_page_carries_no_texts_and_the_snapshot_does(fake, start):
    fake.tree = [q("s1", needs="Walrus or penguin? I suggest the walrus.")]
    fake.sessions["elm"] = [q("e1", needs="Zebra crossing or bridge?", proxy="ses_here")]
    start()
    until(lambda: b"Zebra crossing" in get(start.port)[1] and b"Walrus" in get(start.port)[1])  # /v1.json
    snapshot = json.loads(get(start.port)[1])
    asked = [x for r in snapshot["roots"] for x in r["questions"]]
    assert [x["title"] for x in asked] == ["Task s1", "Task e1"]
    for view in page.VIEWS:  # what a browser gets, and what the page's script fetches: its own address
        out = get(start.port, "/layer" + (f"/{view}" if view else ""))[1].decode()
        assert leaks(out, asked, snapshot["roots"]) == [], view
    roots = get(start.port, "/layer")[1].decode()
    assert roots.count("1, oldest ") == 2 and 'href="/session/main-elm?id=ses_proxy_elm"' in roots


def test_open_in_browser_leads_to_the_roots_own_main():
    """12-31: "open <root> in browser" opened that root's session list."""
    snapshot = json.loads((CONTRACT / "fixtures/running.json").read_text())
    out = page.render(snapshot, "", "https://home.example", now=snapshot["at"])
    links = re.findall(r'<a class="ob" href="([^"]*)">open (\w+) in browser', out)
    assert links == [("/session/ses_main", "oak"), ("/session/main-ash?id=ses_ash", "ash"), ("/roots/elm", "elm")]


def test_without_a_door_in_the_config_links_go_through_the_trunk(fake, start):
    """12-31: the desktop opened the roots on the computer's own address, not on the trunk's."""
    fake.build = {"id": "b1", "trunkUrl": "https://trunk.example/"}
    run = start(door="")
    snapshot = until(run.snapshot)
    assert [r["main_url"] for r in snapshot["roots"]] == [
        "https://trunk.example/session/main",
        "https://trunk.example/session/main-ash?id=ses_proxy_ash",
        "https://trunk.example/session/main-elm?id=ses_proxy_elm",
    ]
    assert snapshot["links"]["trunk"] == "https://trunk.example/trunk"
    fake.fail.add("/api/build")  # the app restarts: the address known stays
    at = snapshot["at"]
    assert until(lambda: run.snapshot()["at"] > at + 1000 and run.snapshot())["roots"][0]["url"] == "https://trunk.example/roots/oak"


@pytest.mark.parametrize("build", [None, {"id": "b1"}, {"trunkUrl": "javascript:alert(1)"}, {"trunkUrl": 7}])
def test_without_a_trunk_links_go_to_the_app(fake, start, build):
    fake.build = build
    run = start(door="")
    assert until(run.snapshot)["roots"][0]["main_url"] == f"{fake.url}/session/main"


def test_a_door_in_the_config_is_kept(fake, start):
    fake.build = {"trunkUrl": "https://trunk.example"}
    assert until(start().snapshot)["roots"][0]["main_url"] == "https://home.example/session/main"


def test_script_is_small():
    assert len(page.SCRIPT.encode()) <= 3 * 1024


def test_a_large_read_is_parsed_only_when_its_bytes_move(fake):
    url, last = f"{fake.url}/tree", {}
    fake.tree = [q("s1")]
    first = reader.get_json(url, last=last)
    assert reader.get_json(url, last=last) is first
    fake.tree = [q("s1"), q("s2")]
    assert [r["id"] for r in reader.get_json(url, last=last)] == ["s1", "s2"]


def test_the_page_says_how_old_the_token_count_is():
    snapshot = json.loads((CONTRACT / "fixtures/running.json").read_text())
    at = snapshot["tokens"]["at"]

    def views(now):
        fresh = dict(snapshot, at=now)
        return [unescape(page.render(fresh, v, "https://home.example", now=now)).replace("\xa0", " ") for v in page.VIEWS]

    roots, network, tokens, _ = views(at + 60_000)
    assert "counted" not in roots and "not counted yet today" not in roots + network + tokens
    roots, network, tokens, _ = views(at + 3 * 3600_000)
    assert "tokens today 1.5K · counted 3 h ago" in roots and "in 7 days · counted 3 h ago" in network
    roots, network, tokens, _ = views(at + 24 * 3600_000)
    for out in (roots, network, tokens):
        assert "not counted yet today" in out
    assert "tokens today 1.5K" not in roots and "in 7 days · counted 24 h ago" in network


# ---------------------------------------------------------------- the token collector and the loop

def test_a_hanging_collector_is_stopped_and_run_again(fake, start, tmp_path, monkeypatch):
    monkeypatch.setattr(service, "TOKENS_LIMIT_S", 0.8)
    monkeypatch.setattr(service, "TOKENS_S", 1.0)
    runs = tmp_path / "runs"
    run = start(tokens_command=[str(script(tmp_path / "bin/hang", f'echo x >> "{runs}"\nexec sleep 60\n'))])
    child = until(lambda: run.layer.collector)
    until(lambda: child.poll() is not None, 6)
    until(lambda: len(runs.read_text().split()) >= 2, 6)


def test_an_error_does_not_end_the_service(fake, start, monkeypatch):
    real, broken = model.build, [3]

    def build(*a, **kw):
        if broken[0]:
            broken[0] -= 1
            raise RuntimeError("bad read")
        return real(*a, **kw)

    monkeypatch.setattr(model, "build", build)
    run = start()
    until(run.snapshot, 12)
    assert broken == [0] and run.thread.is_alive()

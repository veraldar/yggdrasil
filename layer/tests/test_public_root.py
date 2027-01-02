"""A root as a public install leaves it (v1.2.2): an app with pairing on, often one root only, and no
host names or key prints; a root that moves; where links go."""
import json
import subprocess
import sys
import threading
import urllib.request

import pytest

from conftest import LAYER, child_env, free_port, until, validate
from fake_brain import Fake, root, session
from ygglayer import discover, health, reader, service
from ygglayer.config import Paths
from ygglayer.server import Server


def app_file(home, app, brain, public=""):
    path = home / ".config/bifrost/app.env"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(f"PORT={app.port}\nOPENCODE_URL={brain.url}\nBIFROST_PUBLIC_URL={public}\n")


def question(text="Which room? I suggest the office."):
    return session("s1", "Printer setup", status="blocked", needs=text, needs_at=1798000000000)


def page(port):
    with urllib.request.urlopen(f"http://127.0.0.1:{port}/layer", timeout=5) as r:
        return r.headers.get("Ygg-Layer-Brain"), r.read().decode()


def paths_asked(fake, path):
    return sum(1 for _, p in fake.hits if p == path)


def test_an_app_that_listens_on_one_address_only(fake, isolated):
    paths = Paths(env={"HOME": str(isolated)})
    app = Fake()
    app.host = "127.0.0.2"  # BIFROST_APP_HOST: not where loopback apps usually are
    app.start()
    folder = isolated / ".config/bifrost"
    folder.mkdir(parents=True)
    try:
        (folder / "app.env").write_text(f"PORT={app.port}\nHOST={app.host}\nOPENCODE_URL={fake.url}\n"
                                        "BIFROST_PUBLIC_URL=https://oak.example\nBIFROST_ROOTLINK_URL=wss://oak.example/rootlink\n")
        for given in ("", app.url):
            found = discover.find(paths, app=given)
            assert (found["app"], found["public"], found["brain"]) == (app.url, "https://oak.example", fake.url), given
        assert discover.trunk_of(paths, app.url)
        # another address on that port is not the app this file describes
        assert discover.public_of(paths, f"http://127.0.0.1:{app.port}") == ""
        # on every address: whichever of them is given, it is this app
        (folder / "app.env").write_text(f"PORT={app.port}\nHOST=0.0.0.0\nOPENCODE_URL={fake.url}\n"
                                        "BIFROST_PUBLIC_URL=https://oak.example\n")
        assert discover.public_of(paths, app.url) == "https://oak.example"
        assert discover.find(paths, fake.url)["app"] == ""  # nothing of it on 127.0.0.1
        # the root's own config file says the same, before an app.env is written
        (folder / "app.env").unlink()
        (folder / "bifrost.env").write_text(f"BIFROST_APP_PORT={app.port}\nBIFROST_APP_HOST={app.host}\n")
        assert discover.find(paths, fake.url)["app"] == app.url
    finally:
        app.stop()
    assert discover.dialled("::", 8082) == "http://127.0.0.1:8082" and discover.dialled("::1", 8082) == "http://[::1]:8082"


def test_only_the_keys_it_needs_are_taken_from_an_env_file(tmp_path):
    env = tmp_path / "app.env"
    env.write_text("BIFROST_AUTH=token\nOPENCODE_SERVER_PASSWORD=not-for-us\nAPI_KEY='sk-made-up'\n# PORT=1\nPORT=\"8082\"\n")
    assert discover.env_file(env) == {"PORT": "8082"}


@pytest.mark.parametrize("refusal", [401, 403])
def test_an_app_for_paired_devices_only(fake, start, monkeypatch, refusal):
    monkeypatch.setattr(service, "SLOW_S", 4.0)
    fake.paired_only, fake.refusal = True, refusal
    run = start()
    until(lambda: run.snapshot()["counts"]["asking"] == 0)
    fake.tree = [question()]
    fake.event()
    snap = until(lambda: run.snapshot()["counts"]["asking"] == 1 and run.snapshot())
    validate(snap)
    assert [r["id"] for r in snap["roots"]] == ["oak", "ash", "elm"]
    oak = run.root("oak")
    assert oak["questions"][0]["text"].startswith("Which room?") and oak["release"] == "v1.2.2-1"
    assert run.root("ash")["network"] == "connected, key print not reported"
    until(lambda: len(start.notes()) == 1)
    # the app is asked once in a while, not at every read
    brain, app = paths_asked(fake, "/root"), paths_asked(fake, "/api/roots")
    until(lambda: paths_asked(fake, "/root") >= brain + 6)
    assert paths_asked(fake, "/api/roots") - app <= 2
    # pairing switched off: the app's own overview is read again
    fake.paired_only = False
    until(lambda: run.root("ash")["network"] == "WireGuard a1b2-c3d4")


def test_one_root_and_nothing_joined(fake, start):
    fake.paired_only, fake.roots, fake.sessions, fake.tree = True, [], {}, [question()]
    run = start()
    snap = until(lambda: run.snapshot()["counts"]["asking"] == 1 and run.snapshot())
    validate(snap)
    assert [r["id"] for r in snap["roots"]] == ["oak"] and snap["counts"]["roots"] == 1
    assert not any("/sessions" in p for _, p in fake.hits)
    whose, html = page(start.port)
    assert whose == fake.url and "1, oldest " in html and "Which room?" not in html


def test_what_a_root_does_not_say_is_not_known(fake, start):
    fake.paired_only, fake.usage = True, None  # /usage: 404
    said = {"name": "oak", "load": {}}
    fake.brain_says = lambda: said
    fake.fail = {"/tree"}
    run = start()
    snap = until(lambda: run.snapshot()["roots"] and run.snapshot())
    validate(snap)
    oak = run.root("oak")
    assert oak["release"] is None and oak["questions_total"] is None and snap["counts"]["asking"] is None
    assert snap["limits"] == [] and page(start.port)[1]


@pytest.mark.parametrize("trunk, public, door", [
    ("", "", "app"),
    ("", "https://oak.example", "https://oak.example"),
    ("https://trunk.example", "https://oak.example", "https://trunk.example"),
    ("", "http://oak.lan:8082", "app"),
])
def test_where_links_go(fake, start, isolated, trunk, public, door):
    app_file(isolated, fake, fake, public)
    if trunk:
        fake.build = dict(fake.build, trunkUrl=trunk)
    run = start(door="")
    want = fake.url if door == "app" else door
    until(lambda: run.root("oak")["main_url"] == f"{want}/session/main")


def test_the_root_is_found_and_found_again_when_it_moves(fake, start, isolated, monkeypatch):
    app_file(isolated, fake, fake)
    run = start(brain="", app="")
    until(lambda: run.root("oak"))
    assert page(start.port)[0] == fake.url
    # another root answers on a port that is looked at: the layer is not moved to it
    other, moved = Fake(), Fake()
    other.home = dict(other.home, name="birch", main="ses_birch")
    moved.tree = [question("Is it moved? I suggest yes.")]
    other.start(), moved.start()
    try:
        monkeypatch.setattr(discover, "BRAIN_PORTS", (other.port,))
        fake.stop()
        app_file(isolated, other, other)
        looked = paths_asked(other, "/root")
        until(lambda: paths_asked(other, "/root") >= looked + 2, seconds=20)
        assert page(start.port)[0] == fake.url and [r["id"] for r in run.snapshot()["roots"]][0] == "oak"
        app_file(isolated, moved, moved)
        until(lambda: run.root("oak")["questions"][0]["text"].startswith("Is it moved?"), seconds=20)
        assert page(start.port)[0] == moved.url
        until(lambda: moved.streams, seconds=10)  # the events too are followed there
    finally:
        other.stop(), moved.stop()


def status_of(paths):
    return subprocess.run([sys.executable, str(LAYER / "service/ygg-layer"), "status", "--root", str(paths.home)],
                          capture_output=True, text=True, timeout=30, env=child_env()).stdout


def test_another_root_at_the_same_address_starts_from_nothing(fake, start):
    run = start()
    until(lambda: run.root("ash"))
    assert run.snapshot()["of"] == {"name": "oak", "brain": fake.url, "main": "ses_main"}
    fake.home = dict(fake.home, name="birch", main="ses_birch")
    fake.roots, fake.sessions = [root("yew")], {"yew": []}
    until(lambda: run.root("yew"))
    assert [r["id"] for r in run.snapshot()["roots"]] == ["birch", "yew"]
    assert set(run.layer.peers) == {"yew"} and 'data-k="ash"' not in page(start.port)[1]
    assert run.layer.chosen == run.snapshot()["of"] == {"name": "birch", "brain": fake.url, "main": "ses_birch"}


def test_the_page_server_alone_shows_no_other_roots_snapshot(fake, start):
    run = start()
    until(lambda: run.root("ash"))
    run.stop()
    server = Server(run.paths, run.cfg)  # no service: only the two files decide
    threading.Thread(target=server.serve_forever, args=(0.05,), daemon=True).start()
    try:
        assert 'data-k="ash"' in page(run.cfg["port"])[1]
        other = {"name": "oak", "brain": "http://127.0.0.1:1", "main": "ses_other"}  # the same name
        run.paths.chosen.write_text(json.dumps(other))
        whose, html = page(run.cfg["port"])
        assert whose == other["brain"] and 'data-k="ash"' not in html
    finally:
        server.shutdown()
        server.server_close()


def test_a_renamed_root_is_followed_by_its_main(fake, start):
    run = start(brain="", app="")
    run.stop()
    run.paths.chosen.write_text(json.dumps({"name": "oak", "brain": fake.url, "main": "ses_main"}))
    fake.home = dict(fake.home, name="larch")
    again = start(brain="", app="")  # not told: only its MAIN says it is the same root
    until(lambda: again.root("larch"))
    assert json.loads(again.paths.chosen.read_text())["name"] == "larch"


def test_a_root_that_stays_away_is_said_with_what_to_do(fake, start, isolated, monkeypatch):
    app_file(isolated, fake, fake)
    run = start(brain="", app="")
    until(lambda: run.root("oak") and 'data-k="ash"' in page(start.port)[1])
    assert health.WAITING not in status_of(run.paths)
    # renamed, and its MAIN is another: nothing says it is the same root
    fake.home = dict(fake.home, name="larch", main="ses_larch")
    until(lambda: health.WAITING in status_of(run.paths), seconds=20)
    run.stop()
    run = start(brain="", app="")
    asked = paths_asked(fake, "/root")
    until(lambda: paths_asked(fake, "/root") > asked)
    assert health.WAITING in status_of(run.paths)
    until(lambda: [c for c in run.snapshot()["health"]["checks"] if c["id"] == "roots"][0]["note"] == health.WAITING)
    validate(run.snapshot())
    assert run.root("oak")  # what was read stays, under its own name
    fake.home = dict(fake.home, name="oak", main="ses_main")
    until(lambda: health.WAITING not in status_of(run.paths), seconds=20)


def test_what_is_said_by_hand_is_not_looked_for(fake, start, monkeypatch):
    monkeypatch.setattr(discover, "find", lambda *a, **kw: pytest.fail("looked for a root that was given"))
    run = start()
    until(lambda: run.root("oak"))
    fake.fail = {"/api/roots"}
    at = run.snapshot()["at"]
    until(lambda: paths_asked(fake, "/api/roots") >= service.LOST + 4)
    assert run.snapshot()["at"] >= at


# ---------------------------------------------------------------- the large list: only what moved is parsed

def rows(n, **first):
    import json

    out = [{"id": f"s{i}", "title": f"t{i} }},{{\"id\": nested", "card": {"status": "done", "list": [{"id": 1}, {"id": 2}]}} for i in range(n)]
    out[0].update(first)
    return out, json.dumps(out, separators=(",", ":")).encode()


def flat(n, moved=()):
    import json

    out = [{"id": f"s{i}", "title": ("new " if i in moved else "") + f't{i} }},{{"id": quoted'} for i in range(n)]
    return out, json.dumps(out, separators=(",", ":")).encode()


def test_only_rows_that_moved_are_parsed():
    parsed = []

    def slim(row):
        parsed.append(row["id"])
        return row

    cache = {}
    want, body = flat(50)
    assert reader.parse_rows(body, cache, slim) == want and len(parsed) == 50
    parsed.clear()
    want, body = flat(50, moved={3, 49})
    assert reader.parse_rows(body, cache, slim) == want and parsed == ["s3", "s49"]
    assert len(cache) == 50  # what is gone is forgotten


@pytest.mark.parametrize("body", [
    rows(5)[1],  # lists of objects inside a row, with the same first key
    b'[{"id":1},{"title":"no id first"},{"id":2}]',
    b'[ { "id": 1 }, { "id": 2 } ]',
    b'[]', b'{"id":1}', b'[1,2]', b'[{"id":1}]', b'null',
])
def test_any_other_shape_is_parsed_whole(body):
    import json

    cache = {}
    for _ in range(2):
        assert reader.parse_rows(body, cache, lambda row: row) == json.loads(body)


def test_a_broken_list_is_not_read():
    with pytest.raises(ValueError):
        reader.parse_rows(b'[{"id":1},{"id":]', {}, lambda row: row)


# ---------------------------------------------------------------- the token count costs, and waits for it

@pytest.mark.parametrize("cpu, waits", [(0.4, 900), (3.0, 900), (4.0, 1200), (60.0, 1800)])
def test_a_costly_count_waits_longer(fake, isolated, monkeypatch, cpu, waits):
    from ygglayer.config import Paths, load_config

    paths = Paths(env={"HOME": str(isolated)})
    paths.state.mkdir(parents=True)
    layer = service.Layer(paths, load_config(paths))
    spent, now = [10.0], [1000.0]
    monkeypatch.setattr(service, "children_cpu", lambda: spent[0])
    monkeypatch.setattr(service, "clock", lambda: now[0])

    class Done:
        returncode = 0

        def poll(self):
            return 0

    def run_one():
        layer.tokens_cpu = spent[0]
        layer.collector = Done()

    layer._start_collector = run_one
    layer.tokens()  # starts
    spent[0] += cpu
    layer.tokens()  # ends
    now[0] += waits - 1
    layer.tokens()
    assert layer.collector is None
    now[0] += 2
    layer.tokens()
    assert layer.collector is not None


def grouped(snap):
    """{computer name: its roots}"""
    return {c["name"]: [r["id"] for r in snap["roots"] if r["computer"] == c["id"]] for c in snap["computers"]}


def test_a_root_whose_computer_is_not_said_is_not_put_on_this_one(fake, start):
    fake.paired_only = True  # the brain's own list names no host
    run = start()
    snap = until(lambda: run.snapshot()["roots"] and run.snapshot())
    validate(snap)
    assert grouped(snap) == {"This computer": ["oak"], "Other computer": ["ash", "elm"]}
    assert [(c["here"], c["link"]) for c in snap["computers"]] == [(True, None), (False, None)]


def test_the_config_says_where_such_a_root_runs(fake, start):
    fake.paired_only = True
    run = start(computers=[{"id": "studio", "name": "Studio", "roots": ["ash"]}])
    snap = until(lambda: run.snapshot()["roots"] and run.snapshot())
    assert grouped(snap) == {"This computer": ["oak"], "Studio": ["ash"], "Other computer": ["elm"]}


# ---------------------------------------------------------------- a trunk link only where there is a trunk

def links(run, start, port):
    """(the snapshot's trunk link, the menu's trunk row, the page's trunk link, the name of the last view)"""
    trunk = run.snapshot()["links"]["trunk"]
    html = page(port)[1]
    menu = run.paths.menu.read_text()
    return trunk, "Open trunk" in menu, "trunk ↗</a>" in html, "Trunk" if ">Trunk</a>" in html else "Health"


@pytest.mark.parametrize("trunk", ["none", "app says its address", "app config joins one", "by hand"])
def test_a_trunk_is_offered_only_where_there_is_one(fake, start, isolated, trunk):
    fake.paired_only = True
    path = isolated / ".config/bifrost/app.env"
    app_file(isolated, fake, fake, "https://oak.example")
    config = {}
    if trunk == "app says its address":
        fake.build = dict(fake.build, trunkUrl="https://trunk.example")
    elif trunk == "app config joins one":  # v1.2.2: its app says no address, its installer writes this
        path.write_text(path.read_text() + "BIFROST_ROOTLINK_URL=wss://trunk.example/rootlink\n")
    elif trunk == "by hand":
        config = {"trunk": "https://mine.example/trunk"}
    run = start(door="", **config)
    want = {"none": None, "app says its address": "https://trunk.example/trunk",
            "app config joins one": "https://oak.example/trunk", "by hand": "https://mine.example/trunk"}[trunk]
    until(lambda: run.root("oak") and run.snapshot()["links"]["trunk"] == want)
    has = want is not None
    until(lambda: links(run, start, start.port) == (want, has, has, "Trunk" if has else "Health"))
    validate(run.snapshot())


# ---------------------------------------------------------------- the app has the page only if the page is there

@pytest.mark.parametrize("answers, kept", [
    ((200, "<h1>404</h1> This page could not be found."), False),  # v1.2.2: 200, and no such page
    (None, False),  # 404
    ((200, '<main data-layer="1">'), True),
    ((503, "The layer is not running on this computer"), True),  # not to be told: the person's choice stays
])
def test_the_page_of_the_app_is_told_by_its_mark(fake, start, answers, kept):
    fake.app_layer = answers
    run = start(door=fake.url, page=f"{fake.url}/layer")
    until(lambda: paths_asked(fake, "/layer") >= 1)
    want = f"{fake.url}/layer" if kept else f"http://127.0.0.1:{start.port}/layer"
    until(lambda: run.snapshot()["links"]["page"] == want)
    if not kept:  # the app gets the page with a later release
        fake.app_layer = (200, '<main data-layer="1">')
        until(lambda: run.snapshot()["links"]["page"] == f"{fake.url}/layer")


def test_a_page_that_is_not_the_apps_is_not_asked_about(fake, start):
    run = start(page="https://elsewhere.example/layer")
    until(lambda: run.root("oak") and run.snapshot()["links"]["page"] == "https://elsewhere.example/layer")
    assert not paths_asked(fake, "/layer")


def test_a_brain_that_cannot_be_read_is_not_all_roots_off(fake, start):
    fake.paired_only = True
    run = start()
    until(lambda: run.root("ash")["state"] != "off")
    fake.fail = {"/root"}
    asked = paths_asked(fake, "/root")
    until(lambda: paths_asked(fake, "/root") >= asked + 4)
    at = run.snapshot()["at"]
    until(lambda: paths_asked(fake, "/root") >= asked + 7)
    snap = run.snapshot()
    assert snap["at"] == at and "off" not in [r["state"] for r in snap["roots"]]  # it ages, and says nothing new


def test_a_page_always_says_whose_it_is(fake, start):
    start(brain="http://127.0.0.1:1", app="http://127.0.0.1:1")
    until(lambda: page(start.port))
    assert page(start.port)[0] == "http://127.0.0.1:1"  # given, never read: still said
    assert "Not known yet" in page(start.port)[1]


def test_the_page_of_the_root_of_before_is_not_shown_as_the_new_ones(fake, start):
    run = start()
    until(lambda: run.root("ash"))
    run.stop()
    # the installer chose another root, which does not answer yet
    run.paths.chosen.write_text('{"name": "birch", "brain": "http://127.0.0.1:1"}')
    start(brain="http://127.0.0.1:1", app="http://127.0.0.1:1")
    whose, html = until(lambda: page(start.port))
    assert whose == "http://127.0.0.1:1" and 'data-k="ash"' not in html and "Not known yet" in html

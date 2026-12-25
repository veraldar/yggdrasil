"""The six truth rules of spec section 3, and the links, on the pure model."""
import time

import pytest

from conftest import validate
from fake_brain import root, session
from ygglayer import model
from ygglayer.config import DEFAULTS

NOW = int(time.time() * 1000)
CFG = dict(DEFAULTS, door="https://home.example", hostname="desk-host")
HOME = {"name": "oak", "os": "linux", "arch": "x86_64", "cpus": 16, "mem_gb": 30, "running": 0, "theme": "utopia", "models": ["a"]}


def build(roots=(), tree=(), peers=None, home=HOME, cfg=CFG, **more):
    more.setdefault("now", NOW)
    snapshot, asks = model.build(cfg, NOW, {"home": home, "roots": list(roots)}, tree=list(tree), peers=peers or {}, **more)
    validate(snapshot)
    return snapshot, asks


def the(snapshot, rid):
    return next(r for r in snapshot["roots"] if r["id"] == rid)


def q(sid="s1", **kw):
    kw.setdefault("status", "blocked")
    kw.setdefault("needs", "Which room? I suggest the office.")
    return session(sid, "Printer setup", **kw)


@pytest.mark.parametrize("row, asks", [
    (q(), True),
    (q(archived=True), False),
    (q(status="done"), False),  # an old `needs` on a finished session
    (q(status="stalled"), False),
    (q(status="failed"), False),
    (q(status="working"), False),
    (q(needs=""), False),
    (q(needs="  \n "), False),
    (q(needs=None), False),
    (q(deferred={"at": 1}), False),
    (q(answered_without_owner={"at": 1}), False),
    ({"id": "s1", "title": "x", "card": None}, False),
])
def test_rule1_asks_you(row, asks):
    snapshot, _ = build(tree=[row])
    assert (the(snapshot, "oak")["questions_total"], snapshot["counts"]["asking"]) == ((1, 1) if asks else (0, 0))
    peer, _ = build([root("ash")], peers={"ash": [row]})
    assert the(peer, "ash")["questions_total"] == (1 if asks else 0)


def test_rule1_a_proxy_is_its_own_roots_question_not_homes():
    proxy = q("p1", root="ash")
    main_proxy = q("p2", kind="root-main", root="ash")
    mine = q("s2", root="oak")
    snapshot, _ = build([root("ash")], tree=[proxy, main_proxy, mine], peers={"ash": []})
    assert [x["session"] for x in the(snapshot, "oak")["questions"]] == ["s2"]
    assert the(snapshot, "ash")["questions_total"] == 0


def test_rule2_working_is_the_overviews_count():
    busy_looking = [session("s1", "Working on everything", status="working")]
    snapshot, _ = build([root("ash", running=0), root("elm", running=3)], tree=busy_looking, peers={"ash": busy_looking, "elm": []})
    assert (the(snapshot, "ash")["working"], the(snapshot, "ash")["state"]) == (0, "quiet")
    assert (the(snapshot, "elm")["working"], the(snapshot, "elm")["state"]) == (3, "working")
    assert (the(snapshot, "oak")["working"], snapshot["counts"]["working"]) == (0, 3)


def test_rule3_a_question_keeps_its_age():
    month = NOW - 30 * 86400_000
    rows = [q(f"s{i}", needs=f"question {i}", needs_at=NOW - i * 1000) for i in range(6)]
    rows.append(q("old", needs="from last month", needs_at=month))
    snapshot, asks = build([root("ash")], peers={"ash": rows})
    r = the(snapshot, "ash")
    assert r["oldest_question_at"] == month and r["questions"][0]["session"] == "old" and r["questions"][0]["asked_at"] == month
    assert (len(r["questions"]), r["questions_total"], len(asks["ash"])) == (5, 7, 7)


def test_rule3_a_card_without_its_own_time_takes_the_reports():
    snapshot, _ = build(tree=[q(updated=NOW - 5000)])
    assert the(snapshot, "oak")["questions"][0]["asked_at"] == NOW - 5000


def test_rule4_an_error_text_changes_nothing():
    broken = session("s1", "x", status="failed", needs="", headline="Error: quota exhausted", summary="Traceback ...")
    snapshot, _ = build([root("ash", error="boom")], tree=[broken], peers={"ash": [broken]})
    text = str(snapshot)
    assert "quota" not in text and "Traceback" not in text and "boom" not in text
    assert the(snapshot, "ash")["state"] == "quiet" and the(snapshot, "oak")["state"] == "quiet"


def test_rule5_off_keeps_the_row_and_never_guesses_why():
    gone = root("elm", reachable=False, running=0, models=[], theme=None, seen=NOW - 3600_000)
    said = root("ash", reachable=False, off_reason="link closed: no answer to 3 pings", seen=None)
    snapshot, asks = build([gone, said], peers={"elm": [q()], "ash": None})
    elm, ash = the(snapshot, "elm"), the(snapshot, "ash")
    assert (elm["state"], elm["off_reason"], elm["seen_at"]) == ("off", "no reason given", NOW - 3600_000)
    assert (ash["off_reason"], ash["seen_at"]) == ("link closed: no answer to 3 pings", None)
    assert (elm["working"], elm["questions"], elm["questions_total"]) == (None, [], None) and "elm" not in asks
    assert snapshot["counts"] == {"roots": 3, "answering": 1, "working": 0, "asking": 0, "asking_unknown": 0}


def test_rule6_not_read_is_null_never_zero():
    snapshot, asks = model.build(CFG, NOW, {"home": HOME, "roots": [root("ash", behind=None, build=None)]})
    validate(snapshot)
    for rid in ("oak", "ash"):
        r = the(snapshot, rid)
        assert (r["questions_total"], r["oldest_question_at"], r["release"]) == (None, None, None) and rid not in asks
    assert snapshot["tokens"] is None and snapshot["limits"] == [] and the(snapshot, "oak")["behind"] is None
    assert [c["mem_gb"] for c in build([root("ash", host="studio", mem_gb=0)])[0]["computers"]] == [30, None]


@pytest.mark.parametrize("peers, asking, unknown", [
    ({"ash": [], "elm": []}, 0, 0),
    ({"ash": [], "elm": None}, None, 1),  # "nobody asks" cannot be said
    ({"ash": [q()], "elm": None}, 1, 1),  # one is known to ask, whatever the other does
    ({"ash": None, "elm": None}, None, 2),
])
def test_rule6_unknown_questions_are_not_nobody_asks(peers, asking, unknown):
    snapshot, _ = build([root("ash"), root("elm")], peers=peers)
    assert (snapshot["counts"]["asking"], snapshot["counts"]["asking_unknown"]) == (asking, unknown)


ODD = [None, 5, -1, 2.5, True, "", "x", [], [None], [5], {}, {"a": None}]


def odd_overviews():
    """One field at a time replaced by something it should never be."""
    for key in ("name", "host", "os", "arch", "cpus", "mem_gb", "running", "theme", "models", "build", "behind",
                "reachable", "seen", "off_reason", "why", "wg_fp", "main_proxy"):
        for value in ODD:
            yield {"home": HOME, "roots": [dict(root("ash"), **{key: value})]}, {}
            if key not in ("name", "reachable"):
                yield {"home": dict(HOME, **{key: value}), "roots": [root("ash")]}, {}
    for value in ODD:
        yield {"home": HOME, "roots": value}, {}
        yield {"home": HOME, "roots": [value]}, {}
        yield {"home": HOME, "roots": [root("ash")]}, {"home_self": value}
        yield {"home": HOME, "roots": [root("ash")]}, {"home_self": {"build": value}}
        yield {"home": HOME, "roots": [root("ash")]}, {"tree": value}
        yield {"home": HOME, "roots": [root("ash")]}, {"tree": [value]}
        yield {"home": HOME, "roots": [root("ash")]}, {"usage": {"claude": {"windows": value}}}
        yield {"home": HOME, "roots": [root("ash")]}, {"usage": value}
        yield {"home": HOME, "roots": [root("ash")]}, {"tokens": value}
        for key in ("id", "name", "hosts", "roots", "accounts", "here", "link"):
            cfg = dict(CFG, computers=[{"id": "studio", key: value}, {"id": "pis", "accounts": [value]}, value])
            yield {"home": HOME, "roots": [root("ash", host="pi")]}, {"cfg": cfg}


def test_no_odd_answer_or_config_stops_the_snapshot():
    for overview, more in odd_overviews():
        more = dict(more)
        cfg = more.pop("cfg", CFG)
        try:
            validate(model.build(cfg, NOW, overview, **more)[0])
        except Exception as error:
            raise AssertionError(f"{overview} {more} {cfg['computers']}: {type(error).__name__}: {error}") from None


def test_links_use_the_id_and_the_name_the_app_uses():
    roots = [root("fir-2", "fir", main_proxy="ses_p"), root("rt_X9", "ivy", main_proxy=None)]
    peers = {"fir-2": [q("r1", proxy="ses_here"), dict(q("r2"), proxy=None)]}
    titles = [{"id": "ses_here", "title": "Printer: setup, again!"}]
    snapshot, _ = build(roots, tree=titles + [q("s9")], peers=peers)
    fir, ivy, oak = the(snapshot, "fir-2"), the(snapshot, "rt_X9"), the(snapshot, "oak")
    assert fir["url"] == "https://home.example/roots/fir" and ivy["url"] == "https://home.example/roots/ivy"
    assert fir["main_url"] == "https://home.example/session/main-fir?id=ses_p" and ivy["main_url"] is None
    assert oak["main_url"] == "https://home.example/session/main" and oak["url"] == "https://home.example/roots/oak"
    assert oak["questions"][0]["url"] == "https://home.example/session/printer-setup?id=s9"
    urls = {x["session"]: x["url"] for x in fir["questions"]}
    assert urls["r1"] == "https://home.example/session/printer-setup-again?id=ses_here"
    assert urls["r2"] == "https://home.example/roots/fir"  # no proxy here, and the layer never makes one


def test_two_roots_of_one_name_keep_their_ids():
    snapshot, _ = build([root("fir", "fir"), root("fir-2", "fir")])
    assert [the(snapshot, i)["url"].rsplit("/", 1)[1] for i in ("fir", "fir-2")] == ["fir", "fir-2"]


def test_hostile_strings_and_ids():
    bad = root("ash", "<img src=x>\x07\u202e evil" + "y" * 100, theme="$(id)", wg_fp="x" * 200)
    snapshot, _ = build([bad, root("../etc"), root("a b")], peers={"ash": [q("s\nx"), q("ok", needs="a\x00b\u2066c" + "z" * 400)]})
    r = the(snapshot, "ash")
    assert [x["id"] for x in snapshot["roots"]] == ["oak", "ash"]
    assert len(r["name"]) == 64 and "\x07" not in r["name"] and "\u202e" not in r["name"]
    assert [x["session"] for x in r["questions"]] == ["ok"] and len(r["questions"][0]["text"]) == 300
    assert r["questions"][0]["text"].startswith("a b cz")


def test_computers_from_config_and_hosts():
    cfg = dict(CFG, computers=[{"id": "pis", "name": "Pis", "hosts": ["pi1", "pi2"]}, {"id": "lost", "roots": ["rt1"], "name": "Shelf"}])
    roots = [root("lab", host="desk-host"), root("a", host="pi1"), root("b", host="pi2"), root("rt1", host="")]
    snapshot, _ = build(roots, cfg=cfg)
    assert [(c["id"], c["name"], c["here"], c["link"]) for c in snapshot["computers"]] == [
        ("desk-host", "This computer", True, None), ("pis", "Pis", False, "WireGuard"), ("lost", "Shelf", False, "WireGuard")]
    assert the(snapshot, "lab")["computer"] == "desk-host" and the(snapshot, "b")["computer"] == "pis"


def test_one_config_gives_the_collector_and_the_page_the_same_computer_ids():
    """The collector's keys (`here`, `accounts`, `root`) name a root's computer too: brain root ids."""
    cfg = dict(CFG, computers=[{"id": "desk", "here": True},
                               {"id": "studio", "name": "Studio", "accounts": [{"ssh": "s1", "root": "ash"}, {"ssh": "s2", "root": "elm"}]},
                               {"id": "shelf", "ssh": "shelf", "root": "pine"}])
    roots = [root("ash", host="Studio-box"), root("elm", host="Studio-box"), root("pine", host="pi"), root("yew", host="desk-host")]
    snapshot, _ = build(roots, cfg=cfg)
    assert [(c["id"], c["here"]) for c in snapshot["computers"]] == [("desk", True), ("studio", False), ("shelf", False)]
    assert the(snapshot, "oak")["computer"] == "desk" and the(snapshot, "yew")["computer"] == "desk"


def test_limits_and_tokens():
    usage = {"claude": {"pct": 38, "windows": [{"label": "week", "pct": 38, "resets_at": 1}, {"label": "week", "pct": 38}]},
             "codex": {"pct": None}, "root": {"pct": 150, "window": "day"}}
    tokens = {"at": NOW, "today": 5, "week": None, "computers": [{"id": "desk", "today": 5, "week": 5, "at": NOW, "secret": "x"}],
              "roots": [{"id": "oak", "today": 5, "week": -1}], "not_counted": ["own-engine turns"], "extra": 1}
    snapshot, _ = build(usage=usage, tokens=tokens)
    assert [(x["name"], x["percent"]) for x in snapshot["limits"]] == [("Claude, week", 38), ("Own models, day", 100)]
    assert snapshot["tokens"]["roots"] == [{"id": "oak", "today": 5, "week": None}] and "secret" not in str(snapshot["tokens"])
    assert build(tokens={"today": 5})[0]["tokens"] is None and build(tokens=[1])[0]["tokens"] is None


HOUR = 3600_000


def counted(at):
    return {"at": at, "today": 5, "week": 9, "computers": [{"id": "desk", "today": 5, "week": 9, "at": at}],
            "roots": [{"id": "oak", "today": 5, "week": 9}], "not_counted": []}


def test_yesterdays_count_is_not_todays():
    day = time.localtime()
    midnight = int(time.mktime((day.tm_year, day.tm_mon, day.tm_mday, 0, 0, 0, 0, 0, -1)) * 1000)
    old = build(tokens=counted(midnight - 60_000), now=midnight + 60_000)[0]["tokens"]
    assert (old["today"], old["computers"][0]["today"], old["roots"][0]["today"]) == (None, None, None)
    assert (old["week"], old["computers"][0]["week"], old["roots"][0]["week"]) == (9, 9, 9)
    assert build(tokens=counted(midnight + 60_000), now=midnight + 2 * HOUR)[0]["tokens"]["today"] == 5
    week_old = build(tokens=counted(midnight - 7 * 24 * HOUR), now=midnight + HOUR)[0]["tokens"]
    assert (week_old["week"], week_old["computers"][0]["week"], week_old["roots"][0]["week"]) == (None, None, None)


def test_a_computers_own_old_count_is_not_todays_either():
    tokens = counted(NOW)
    tokens["computers"][0]["at"] = NOW - 8 * 24 * HOUR
    computer = build(tokens=tokens, now=NOW)[0]["tokens"]["computers"][0]
    assert (computer["today"], computer["week"]) == (None, None)

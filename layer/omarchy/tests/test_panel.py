"""The plugin run for real, on the test desktop of desk.py.

    python3 -m pytest layer/omarchy/tests/test_panel.py
"""

import time
from pathlib import Path

import pytest

import desk

pytestmark = pytest.mark.skipif(bool(desk.missing()), reason=f"missing: {desk.missing()}")

MARK = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="currentColor"><path d="M8 8h48v48H8z"/></svg>'


class Seeded(desk.Desk):
    """A desk whose snapshot file is already there when the shell starts."""

    def __init__(self, first="calm", **options):
        super().__init__(**options)
        self.first = first

    def _shell(self):
        doc = desk.fixture(self.first) if isinstance(self.first, str) else self.first
        self.write(doc)
        super()._shell()


def bar(state):
    return state["bar"]["text"]


def shown(d):
    return [t["text"] for t in d.texts() if t["visible"]]


def spot(d, text):
    found = [t for t in d.texts() if t["visible"] and t["text"] == text]
    assert found, f"{text!r} is not on the panel: {shown(d)}"
    return found[0]["x"], found[0]["y"]


def test_every_rename_is_seen_by_the_watch():
    # With fresh data no timer reads the file, so only the watch can bring these.
    with Seeded() as d:
        assert bar(d.state()) == "3/3"
        for turn in range(20):
            name, text = [("running", "3/3 · 10"), ("off", "2/3"), ("asking", "3/3 · 9"), ("calm", "3/3")][turn % 4]
            d.write(desk.fixture(name))
            d.until(lambda s: bar(s) == text, seconds=2)


def test_no_file_and_no_folder_at_start_then_data_and_loss():
    with desk.Desk() as d:
        assert d.state()["mode"] == "nodata"
        assert bar(d.state()) == "⚠ v1"
        d.write(desk.fixture("calm"))
        d.until(lambda s: bar(s) == "3/3", seconds=7)
        d.write(desk.fixture("running"))
        d.until(lambda s: bar(s) == "3/3 · 10", seconds=2)
        d.snapshot.unlink()
        d.until(lambda s: s["mode"] == "nodata", seconds=7)
        d.write(desk.fixture("calm"))
        d.until(lambda s: bar(s) == "3/3", seconds=7)


def test_turns_stale_by_itself_and_fresh_again():
    with Seeded(first=desk.fixture("running", age=42)) as d:
        assert d.state()["mode"] == "ok"
        # Nothing is written and the panel is closed.
        d.until(lambda s: s["mode"] == "stale" and bar(s) == "⚠ v1", seconds=6)
        d.open()
        assert any(t.startswith("no new data for") for t in shown(d))
        assert d.state()["ids"] == ["oak", "ash", "elm"], "the list stays, greyed"
        d.write(desk.fixture("running"))
        d.until(lambda s: s["mode"] == "ok" and bar(s) == "3/3 · 10", seconds=2)


def test_keys():
    with Seeded(first="running") as d:
        d.open()
        at = lambda cursor, expanded="": d.until(lambda s: (s["cursor"], s["expanded"]) == (cursor, expanded))
        at("oak")
        d.key("Down"); at("ash")
        d.key("j"); at("elm")
        d.key("j"); at("elm")
        d.key("k"); at("ash")
        d.key("Up"); at("oak")
        d.key("3"); at("elm")
        d.key("9"); at("elm")
        d.key("1"); at("oak")
        d.key("j", "space"); at("ash", "ash")
        assert "open ash in browser ↗" in shown(d)
        d.key("space"); at("ash")
        assert d.opened_urls() == [], "Space opens nothing"
        d.key("Return"); at("ash")
        assert d.opened_urls() == ["1|https://home.example/session/main-ash?id=ses_ash"]  # its MAIN, not its list
        d.key("j", "Return"); at("elm")
        assert d.opened_urls()[1:] == ["1|https://home.example/roots/elm"]  # no MAIN known: its page
        d.key("k"); at("ash")
        d.key("Tab")
        d.until(lambda s: s["switched"] == [1])
        d.key("Escape")
        d.until(lambda s: not s["opened"])
        d.open(); at("oak")


def test_refresh_key_and_ipc():
    with Seeded(first="calm") as d:
        # `show` is there too, like Omarchy's panels, but `quickshell ipc call`
        # reads that word as its own command.
        for call, opened in [("open", True), ("close", False), ("open", True), ("hide", False),
                             ("toggle", True), ("toggle", False)]:
            d.ipc("yggdrasil.roots", call)
            d.until(lambda s: s["opened"] == opened)
        d.ipc("yggdrasil.roots", "refresh")
        assert bar(d.state()) == "3/3"
        d.open()
        d.key("r")
        assert d.state()["opened"] and bar(d.state()) == "3/3"
        assert d.opened_urls() == []


def test_mouse():
    with Seeded(first="asking") as d:
        widget = d.state()["widget"]
        x, y = widget["x"] + widget["width"] / 2, widget["height"] / 2
        d.click(x, y, "right")
        assert d.opened_urls() == ["1|https://home.example/session/ses_main"]
        assert not d.state()["opened"]
        d.click(x, y, "middle")
        assert not d.state()["opened"]
        d.click(x, y)
        d.until(lambda s: s["opened"])
        d.click(*spot(d, "ash"))
        d.until(lambda s: s["expanded"] == "ash" and s["cursor"] == "ash")
        d.click(*spot(d, "open ash in browser ↗"))
        d.click(*spot(d, "browser page ↗"))
        d.click(*spot(d, "trunk ↗"))
        assert d.opened_urls()[1:] == [
            "1|https://home.example/session/main-ash?id=ses_ash",
            "1|https://home.example/layer",
            "1|https://home.example/trunk",
        ]


def test_hostile_text_is_shown_as_text():
    with Seeded(first="hostile", settings={}) as d:
        d.open()
        d.key("j", "space")
        texts = d.texts()
        assert all(t["plain"] for t in texts), [t for t in texts if not t["plain"]]
        names = [t["text"] for t in texts]
        assert any(t.startswith('<img src="https://example.invalid/x"><b>ash</b>') for t in names)
        assert "$(touch /tmp/x)`id`" in names
        assert not any("‮" in t for t in names)
        assert "<img" not in d.state()["tooltip"]
        assert d.opened_urls() == []
        assert "Error" not in d.log()


def test_a_link_that_is_not_http_is_never_opened():
    doc = desk.fixture("calm")
    doc["roots"][0]["url"] = "file:///etc/passwd"
    doc["roots"][0]["main_url"] = "javascript:alert(1)"
    doc["links"] = {"page": "-h", "trunk": None, "relay": None}
    with Seeded(first=doc) as d:
        widget = d.state()["widget"]
        d.click(widget["x"] + widget["width"] / 2, widget["height"] / 2, "right")
        d.open()
        d.key("space", "Return")
        assert d.opened_urls() == []
        assert "browser page ↗" not in shown(d) and "trunk ↗" not in shown(d)


@pytest.mark.parametrize("name, change, mode, words", [
    ("paused", {}, "paused", "This panel is paused after an update check: schema changed."),
    ("calm", {"contract": 2}, "mismatch", "This panel reads contract 1. The layer service writes contract 2."),
])
def test_no_list_when_paused_or_another_contract(name, change, mode, words):
    with Seeded(first={**desk.fixture(name), **change}) as d:
        assert d.state()["mode"] == mode
        assert bar(d.state()) == "⚠ v1"
        d.open()
        assert d.state()["ids"] == []
        assert any(t.startswith(words) for t in shown(d)), shown(d)
        d.key("j", "space", "Return", "1")
        assert d.opened_urls() == [] and d.state()["expanded"] == ""
        d.key("Escape")
        d.until(lambda s: not s["opened"])


def test_small_screen_scrolls_and_a_new_write_keeps_the_place():
    with Seeded(first="running", size=(900, 520)) as d:
        d.open()
        state = d.state()
        assert state["contentHeight"] > state["height"] and state["contentY"] == 0
        d.key("j", "j", "space")
        state = d.until(lambda s: s["expanded"] == "elm" and s["contentY"] > 0)
        for name in ["running", "asking"]:  # the same list, then a changed one
            d.write(desk.fixture(name))
            time.sleep(0.6)
            after = d.state()
            assert (after["cursor"], after["expanded"]) == ("elm", "elm")
            assert abs(after["contentY"] - state["contentY"]) <= 40, after
        d.key("k", "k")
        d.until(lambda s: s["contentY"] == 0)


def test_mark_from_settings_or_plain_text(tmp_path: Path):
    mark = tmp_path / "mark.svg"
    mark.write_text(MARK)
    for path, fallback in [("", True), (str(tmp_path / "gone.svg"), True), (str(mark), False)]:
        with Seeded(settings={"markPath": path}) as d:
            assert ("ygg" in shown(d)) == fallback, path


def test_snapshot_path_from_settings(tmp_path: Path):
    other = tmp_path / "other.json"
    desk.write_snapshot(other, desk.fixture("running"))
    with Seeded(first="calm", settings={"snapshotPath": str(other)}) as d:
        assert bar(d.state()) == "3/3 · 10"


def test_the_file_is_only_read():
    with Seeded(first="asking") as d:
        before = d.snapshot.stat()
        d.open()
        d.key("j", "space", "r", "Escape")
        after = d.snapshot.stat()
        assert (before.st_mtime_ns, before.st_ino) == (after.st_mtime_ns, after.st_ino)

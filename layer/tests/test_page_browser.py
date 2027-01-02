"""/layer clicked through in a real browser at 320 to 1280 px, with scripts on and off.

    uv run --with pytest --with jsonschema --with playwright pytest layer/tests/test_page_browser.py
    YGG_SHOTS=<folder> keeps the pictures.
"""
import json
import os
import pwd
import shutil
import socket
import subprocess
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

from conftest import child_env, free_port, until
from fake_brain import root, session

sync_api = pytest.importorskip("playwright.sync_api")

WIDTHS = (320, 360, 390, 420, 1280)
LONG = "A very long session title about moving the printer and the whole shelf into the other room " * 2
# nothing may stick out on the right, and nothing may be cut off inside its own box
CUT = """() => {
  const out = [], w = document.documentElement.clientWidth;
  if (document.documentElement.scrollWidth > w) out.push('page scrolls sideways ' + document.documentElement.scrollWidth);
  for (const el of document.querySelectorAll('main *')) {
    const r = el.getBoundingClientRect();
    if (!r.width || el.closest('svg')) continue;
    if (r.right > w + 0.5 || r.left < -0.5) out.push('outside: ' + el.tagName + '.' + el.className);
    const s = getComputedStyle(el);
    if (s.overflowX !== 'visible' && el.scrollWidth > el.clientWidth + 1) out.push('clipped: ' + el.tagName + '.' + el.className);
  }
  return out.slice(0, 8);
}"""


def chromium():
    cache = Path(pwd.getpwuid(os.getuid()).pw_dir) / ".cache/ms-playwright"
    found = sorted(cache.glob("chromium-*/chrome-linux*/chrome"))
    return str(found[-1]) if found else None


@pytest.fixture
def layer(fake, start):
    now = int(time.time() * 1000)

    def ask(sid, hours, title="Printer setup"):
        return session(sid, title, status="blocked", needs="Which room? I suggest the office.", needs_at=now - hours * 3600_000)

    fake.home.update(running=9)
    fake.roots = [
        root("desk-lab", host="desk-host", os="linux"),
        root("elm", host="Studio-of-the-house", os="macos", cpus=28, mem_gb=0, running=1),
        root("fir-2", "fir", host="Studio-of-the-house", os="macos", cpus=28, mem_gb=0),
        root("ash", "Ash", host="board1", reachable=False, seen=now - 3 * 3600_000, running=0),
        root("yew", host="board2"),
        root("rt_Qw3rTy-AbCd_9", "ivy", host="", wg_fp=None),
    ]
    fake.sessions = {r["id"]: [] for r in fake.roots}
    fake.sessions["elm"] = [ask(f"h{i}", 30 - i, LONG if i == 0 else "Folder access") for i in range(7)]
    fake.tree = [ask("s1", 1)]
    fake.build = dict(fake.build, trunkUrl="https://home.example")  # a root with a trunk: the page links it
    run = start(door="https://home.example", relay="https://relay.example", hostname="desk-host")
    run.paths.state.mkdir(parents=True, exist_ok=True)
    run.paths.tokens.write_text(json.dumps({
        "at": now, "today": 142_400_000, "week": 2_480_000_000,
        "computers": [{"id": "desk-host", "today": 95_200_000, "week": 2_020_000_000, "at": now}, {"id": "board1", "today": None, "week": None, "at": None}],
        "roots": [{"id": "oak", "today": 95_200_000, "week": 2_020_000_000}, {"id": "elm", "today": 47_200_000, "week": 400_000_000}, {"id": "other:desk-host", "today": 0, "week": 60_000_000}],
        "models": [{"name": "a-model-with-a-rather-long-name-4-35b-uncensored", "week": 224_000_000}],
        "not_counted": ["own-engine turns on yew"]}))
    until(lambda: run.root("elm")["questions_total"] == 7 and run.snapshot()["tokens"] and run.snapshot()["health"]["checks"][0]["at"])
    return run


@pytest.fixture(scope="module")
def browser():
    with sync_api.sync_playwright() as p:
        b = p.chromium.launch(executable_path=chromium())
        yield b
        b.close()


def shot(page, name):
    folder = os.environ.get("YGG_SHOTS")
    if folder:
        page.screenshot(path=str(Path(folder) / f"{name}.png"), full_page=True)


@pytest.mark.parametrize("scripts", [True, False], ids=["js", "nojs"])
@pytest.mark.parametrize("width", WIDTHS)
def test_click_through(layer, browser, start, width, scripts, fake):
    context = browser.new_context(viewport={"width": width, "height": 844}, java_script_enabled=scripts, has_touch=width < 700)
    page = context.new_page()
    errors = []
    page.on("console", lambda m: m.type == "error" and errors.append(m.text))
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(f"http://127.0.0.1:{start.port}/layer")
    name = f"{width}-{'js' if scripts else 'nojs'}"
    assert page.evaluate(CUT) == []
    shot(page, f"roots-{name}")

    rows = page.locator("details.lr")
    assert rows.count() == 7
    for i in range(rows.count()):
        row = rows.nth(i)
        assert not row.locator("dl").is_visible()
        row.locator("summary").click()
        assert row.locator("dl").is_visible() and row.locator("a.ob").is_visible()
        assert row.locator("a.ob").bounding_box()["height"] >= 40
    assert page.evaluate(CUT) == []
    shot(page, f"roots-open-{name}")

    elm = page.locator("details[data-k=elm]")
    assert elm.locator("a.ob").get_attribute("href") == "/session/main-elm?id=ses_proxy_elm"
    assert "7, oldest 30 h" in elm.inner_text() and elm.locator("a").count() == 1  # only the root's link
    assert LONG[:30] not in page.content() and "Folder access" not in page.content()
    assert page.locator("details[data-k='rt_Qw3rTy-AbCd_9'] a.ob").get_attribute("href") == "/session/main-ivy?id=ses_proxy_rt_Qw3rTy-AbCd_9"
    assert "off" in page.locator("details[data-k=ash] .ls").inner_text()

    for view in ("Network", "Tokens", "Trunk"):
        page.get_by_role("link", name=view, exact=True).click()
        assert page.url.endswith("/layer/" + view.lower())
        assert page.locator("nav a[aria-current]").inner_text() == view
        assert page.evaluate(CUT) == [], view
        shot(page, f"{view.lower()}-{name}")
        if view == "Tokens":
            assert page.locator(".per.today").is_visible() and not page.locator(".per.week").is_visible()
            page.get_by_text("Last 7 days").click()
            assert page.locator(".per.week").is_visible() and not page.locator(".per.today").is_visible()
            assert page.evaluate(CUT) == []
            shot(page, f"tokens-week-{name}")
    page.get_by_role("link", name="Roots", exact=True).click()
    assert page.url.endswith("/layer") and errors == []
    context.close()


def test_refresh_in_place_keeps_the_open_row(layer, browser, start, fake):
    page = browser.new_page(viewport={"width": 390, "height": 844})
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.clock.install()
    page.goto(f"http://127.0.0.1:{start.port}/layer")
    page.locator("details[data-k=elm] summary").click()
    page.evaluate("window.marker = 1")
    assert page.locator("details[data-k=elm] .ls").inner_text().startswith("1 working")
    fake.roots[1]["running"] = 5
    until(lambda: layer.root("elm")["working"] == 5)
    page.clock.run_for(11_000)
    sync_api.expect(page.locator("details[data-k=elm] .ls")).to_have_text("5 working")
    assert page.locator("details[data-k=elm]").get_attribute("open") is not None
    assert page.locator("details[data-k=yew]").get_attribute("open") is None
    assert page.evaluate("window.marker") == 1  # not reloaded
    assert page.evaluate("document.activeElement.closest('details').dataset.k") == "elm"

    layer.stop()  # the service goes away
    page.clock.run_for(11_000)
    sync_api.expect(page.locator("#live.lost")).to_have_count(1)
    assert page.locator("details[data-k=elm]").get_attribute("open") is not None and errors == []
    shot(page, "lost-390")
    page.close()


DOOR = Path(os.environ.get("YGG_DOOR_PASS") or Path(__file__).resolve().parents[2] / "branch/app/layer/pass.ts")


@pytest.fixture
def door(start, fake):
    """The app's own pass-through (branch/app/layer/pass.ts) in front of the running service."""
    if not DOOR.is_file() or not shutil.which("node"):
        pytest.skip("the app door is not in this tree (YGG_DOOR_PASS names its pass.ts)")
    port = free_port()
    env = child_env(YGG_LAYER_URL=f"http://127.0.0.1:{start.port}", OPENCODE_URL=fake.url)  # an app says its brain
    proc = subprocess.Popen(["node", str(Path(__file__).with_name("door.mjs")), DOOR.resolve().as_uri(), str(port)], env=env)

    def listening():
        socket.create_connection(("127.0.0.1", port), 1).close()
        return True

    until(listening)
    yield f"http://127.0.0.1:{port}"
    proc.terminate()
    proc.wait(timeout=10)


def test_through_the_app_door(layer, door, browser, fake):
    page = browser.new_page(viewport={"width": 390, "height": 844})
    errors = []  # a script or style the door's own CSP refuses lands here
    page.on("console", lambda m: m.type == "error" and errors.append(f"{m.text} {m.location}"))
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.clock.install()
    answer = page.goto(f"{door}/layer")
    assert answer.status == 200 and "frame-ancestors 'none'" in answer.headers["content-security-policy"]
    assert page.locator("details.lr").count() == 7 and page.locator("svg.ygg").count() == 1
    page.locator("details[data-k=elm] summary").click()
    fake.roots[1]["running"] = 5
    until(lambda: layer.root("elm")["working"] == 5)
    page.clock.run_for(11_000)  # the script's own refresh goes through the door too
    sync_api.expect(page.locator("details[data-k=elm] .ls")).to_have_text("5 working")
    assert page.locator("details[data-k=elm]").get_attribute("open") is not None
    for view in ("Network", "Tokens", "Trunk", "Roots"):
        page.get_by_role("link", name=view, exact=True).click()
        assert page.url.startswith(f"{door}/layer") and page.locator("nav a[aria-current]").inner_text() == view
    assert errors == []
    layer.stop()
    page.clock.run_for(11_000)
    sync_api.expect(page.locator("#live.lost")).to_have_count(1)
    assert "not running" in page.request.get(f"{door}/layer").text()
    page.close()


class Front:
    """Stands where the sign-in stands: passes everything to the service, but while `mode` is set it
    answers the page script's background requests (never a page load) the way a door would."""

    def __init__(self, port):
        self.mode, self.loads = None, 0
        self.hold = threading.Event()  # cleared: a page load hangs, as on a slow line
        self.hold.set()
        front = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def reply(self, status, body, **headers):
                self.send_response(status)
                for name, value in {"Content-Type": "text/html; charset=utf-8", "Content-Length": str(len(body)), **headers}.items():
                    self.send_header(name.replace("_", "-"), value)
                self.end_headers()
                self.wfile.write(body)

            def do_GET(self):
                load = self.headers.get("Sec-Fetch-Mode") == "navigate"
                if self.path == "/favicon.ico":
                    return self.reply(204, b"")
                front.loads += load
                if load:
                    front.hold.wait(20)
                if not load and front.mode == "redirect":  # trunk sign-in: 302 to the login page
                    return self.reply(302, b"", Location="/login?next=/layer")
                if not load and front.mode == "sign-in page":  # devices sign-in: the pair page, in place
                    return self.reply(200, b"<!doctype html><p>sign in</p>")
                if not load and front.mode == "not running":  # the door when the service is down
                    return self.reply(503, b"<!doctype html><p>The layer is not running on this computer</p>")
                if not load and front.mode == "no answer":
                    self.close_connection = True
                    return
                with urllib.request.urlopen(f"http://127.0.0.1:{port}{self.path}", timeout=5) as r:
                    self.reply(200, r.read(), Content_Security_Policy=r.headers["Content-Security-Policy"])

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}/layer"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()


@pytest.fixture
def front(layer, start):
    f = Front(start.port)
    yield f
    f.hold.set()
    f.server.shutdown()
    f.server.server_close()


def pass_time(page, seconds):
    for _ in range(seconds // 10):
        page.clock.run_for(10_000)
        time.sleep(0.15)  # the request and, maybe, the reload are real


@pytest.mark.parametrize("mode", ["redirect", "sign-in page"])
def test_an_ended_sign_in_reloads_the_page_at_most_once_a_minute(front, browser, mode):
    page = browser.new_page()
    page.clock.install()
    page.goto(front.url)
    front.mode = mode
    reloads = []  # the step (10 s each) in which each reload came
    for step in range(1, 21):  # over three minutes signed out
        pass_time(page, 10)
        if front.loads > 1 + len(reloads):
            reloads.append(step)
        if step == 5:  # a young page only says that its numbers are old
            assert front.loads == 1 and page.locator("#live.lost").count() == 1
    assert len(reloads) >= 2 and front.loads == 1 + len(reloads)
    assert all(b - a >= 5 for a, b in zip([0, *reloads], reloads)), reloads  # a minute apart, no loop
    front.mode = None
    pass_time(page, 20)
    assert page.locator("#live.lost").count() == 0
    page.close()


def test_a_slow_reload_is_not_started_again(front, browser):
    page = browser.new_page()
    page.clock.install()
    page.goto(front.url)
    front.mode = "sign-in page"
    front.hold.clear()
    pass_time(page, 100)  # the reload comes after a minute and hangs; five more ticks find it still loading
    until(lambda: front.loads >= 2)
    assert front.loads == 2
    front.mode = None
    front.hold.set()
    page.close()


@pytest.mark.parametrize("mode", ["not running", "no answer"])
def test_a_service_that_is_down_never_reloads_the_page(front, browser, mode):
    page = browser.new_page()
    page.clock.install()
    page.goto(front.url)
    page.evaluate("window.marker = 1")
    front.mode = mode
    pass_time(page, 200)
    assert front.loads == 1 and page.evaluate("window.marker") == 1
    assert page.locator("#live.lost").count() == 1 and page.locator("details.lr").count() == 7
    page.close()


@pytest.mark.parametrize("scheme", ["light", "dark"])
def test_stale_and_dark_pictures(layer, browser, start, fake, scheme):
    fake.stop()
    time.sleep(0.5)
    data = layer.snapshot()
    layer.stop()
    data["at"] -= 600_000
    layer.paths.snapshot.write_text(json.dumps(data))
    from ygglayer import page as view

    page = browser.new_page(viewport={"width": 390, "height": 844}, color_scheme=scheme)
    page.set_content(view.render(data, "", "https://home.example"))
    assert page.locator(".stale").inner_text() == "Not fresh: these numbers are 10 min old."
    assert page.evaluate(CUT) == []
    shot(page, f"stale-{scheme}-390")
    page.close()

"""Two roots on one computer, end to end: the layer's service and the real door of the app (pass.ts),
run by node once as each root's app."""
import shutil
import subprocess
from pathlib import Path

import pytest

from conftest import child_env, until
from fake_brain import Fake, root
from ygglayer import discover
from ygglayer import install as installer

PASS = Path(__file__).resolve().parents[2] / "branch/app/layer/pass.ts"
ASK = ("const { pass } = await import(process.argv[1]); const r = await pass('/layer');"
       "console.log(r.status); console.log(await r.text());")


def door(app_of, port):
    """(status, body) of /layer as the app of the root at `app_of` passes it on."""
    out = subprocess.run(["node", "--input-type=module", "-e", ASK, PASS.as_uri()], capture_output=True, text=True, timeout=60,
                         env=child_env(OPENCODE_URL=app_of.url, YGG_LAYER_URL=f"http://127.0.0.1:{port}"))
    assert out.returncode == 0, out.stderr
    status, _, body = out.stdout.partition("\n")
    return int(status), body


def app_file(home, fake):
    path = home / ".config/bifrost/app.env"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(f"PORT={fake.port}\nOPENCODE_URL={fake.url}\n")


@pytest.mark.skipif(not shutil.which("node"), reason="node runs the app's door")
def test_one_roots_page_never_leaves_by_the_other_roots_app(fake, start, isolated, monkeypatch):
    other = Fake()
    other.home = dict(other.home, name="birch", main="ses_birch")
    other.roots, other.sessions = [root("yew")], {"yew": []}
    other.start()
    try:
        app_file(isolated, fake)
        run = start(brain="", app="")
        until(lambda: run.root("ash"))
        status, page = door(fake, start.port)
        assert status == 200 and 'data-k="ash"' in page and "birch" not in page
        status, page = door(other, start.port)
        assert status == 503 and "oak" not in page and 'data-k="ash"' not in page

        # the computer comes up again with the first root down and the second one running
        run.stop()
        fake.stop()
        app_file(isolated, other)
        monkeypatch.setattr(discover, "BRAIN_PORTS", (other.port,))
        monkeypatch.setattr(discover, "APP_PORTS", (other.port,))
        before = run.snapshot()["at"]
        asked = len(other.hits)
        again = start(brain="", app="")
        until(lambda: len([p for _, p in other.hits[asked:] if p == "/root"]) >= 3)
        assert again.snapshot()["at"] == before  # the other root is not read
        status, page = door(other, start.port)
        assert status == 503 and 'data-k="ash"' not in page
        status, page = door(fake, start.port)  # what was the first root's is still only its own
        assert status == 200 and 'data-k="ash"' in page and 'data-k="yew"' not in page
        assert "oak" in again.paths.chosen.read_text()

        fake.start()
        app_file(isolated, fake)
        until(lambda: again.snapshot()["at"] > before, seconds=20)
    finally:
        other.stop()


def switch(home, brain):
    """The installer, told another root by hand."""
    installer.main(["install", "--root", str(home), "--brain", brain, "--app", brain, "--no-panel"])


def looks(app, port, want):
    """Ask that app for the page until it shows `want`: every page it answered with on the way."""
    seen = []

    def look():
        status, page = door(app, port)
        seen.append(page)
        return status == 200 and want in page

    until(look, seconds=30)
    return seen


@pytest.mark.skipif(not shutil.which("node"), reason="node runs the app's door")
def test_two_roots_of_one_name_are_never_mixed(fake, start, isolated, monkeypatch):
    other = Fake()
    other.home = dict(other.home, main="ses_other")  # "oak" too: a root takes its computer's name
    other.roots, other.sessions = [root("yew")], {"yew": []}
    other.start()
    try:
        app_file(isolated, fake)
        run = start(brain="", app="")
        looks(fake, start.port, 'data-k="ash"')
        # the first root is down when the layer comes up again
        run.stop()
        fake.stop()
        app_file(isolated, other)
        monkeypatch.setattr(discover, "BRAIN_PORTS", (other.port,))
        monkeypatch.setattr(discover, "APP_PORTS", (other.port,))
        asked = len(other.hits)
        again = start(brain="", app="")
        until(lambda: len([p for _, p in other.hits[asked:] if p == "/root"]) >= 3)
        status, page = door(other, start.port)
        assert status == 503 and 'data-k="ash"' not in page
        assert "ses_main" in again.paths.chosen.read_text()

        # the first root is back, and so is its page, by itself
        before = again.snapshot()["at"]
        fake.start()
        app_file(isolated, fake)
        until(lambda: again.snapshot()["at"] > before, seconds=30)
        assert not [p for p in looks(fake, start.port, 'data-k="ash"') if 'data-k="yew"' in p]
        status, page = door(other, start.port)
        assert status == 503 and 'data-k="ash"' not in page
        again.stop()
        fake.stop()

        # the second root by hand: from the first page on, nothing of the first, with its joined root slow
        other.delay = {"/root/yew/sessions": 3}
        switch(isolated, other.url)
        assert not run.paths.snapshot.exists()  # the panel reads this file itself
        second = start(brain=other.url, app=other.url)
        assert not [p for p in looks(other, start.port, 'data-k="yew"') if 'data-k="ash"' in p]
        second.stop()

        # and back
        fake.start()
        fake.delay = {"/root/ash/sessions": 3}
        switch(isolated, fake.url)
        start(brain=fake.url, app=fake.url)
        assert not [p for p in looks(fake, start.port, 'data-k="ash"') if 'data-k="yew"' in p]
        status, page = door(other, start.port)
        assert status == 503 and 'data-k="ash"' not in page
    finally:
        other.stop()

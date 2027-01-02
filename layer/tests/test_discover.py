"""Finding the root: the install's own files, then loopback. Every address here is a fake's, and the
ports probed without a file are the test's own, so no test ever looks at this computer's root."""
import pytest

from conftest import free_port
from fake_brain import Fake
from ygglayer import discover
from ygglayer.config import Paths


@pytest.fixture(autouse=True)
def no_real_ports(monkeypatch):
    nothing = (free_port(),)
    monkeypatch.setattr(discover, "BRAIN_PORTS", nothing)
    monkeypatch.setattr(discover, "APP_PORTS", nothing)


@pytest.fixture
def paths(isolated):
    return Paths(env={"HOME": str(isolated)})


def env(paths, name, **values):
    path = paths.config_home / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("# a root's settings\n" + "".join(f"{k}={v}\n" for k, v in values.items()))
    path.chmod(0o600)


@pytest.fixture
def more():
    """more(**attributes) -> another fake on its own port."""
    made = []

    def go(**attributes):
        fake = Fake()
        for name, value in attributes.items():
            setattr(fake, name, value)
        made.append(fake.start())
        return fake

    yield go
    for fake in made:
        fake.stop()


def test_a_public_install_is_found_by_its_app_file(paths, fake, more):
    brain = more()
    env(paths, "bifrost/app.env", PORT=fake.port, HOST="0.0.0.0", OPENCODE_URL=brain.url,
        BIFROST_AUTH="devices", BIFROST_PUBLIC_URL="https://oak.example", SECRET_KEY="made-up")
    assert discover.find(paths) == {"brain": brain.url, "app": fake.url, "public": "https://oak.example", "joined": ""}


def test_a_lan_address_is_no_door(paths, fake):
    env(paths, "bifrost/app.env", PORT=fake.port, OPENCODE_URL=fake.url, BIFROST_PUBLIC_URL="http://oak.lan:8082")
    assert discover.find(paths)["public"] == ""


def test_the_brain_file_and_the_app_port_file(paths, fake, more):
    brain = more()
    env(paths, "yggdrasil/yggdrasil.env", YGG_LISTEN=f"0.0.0.0:{brain.port}")
    env(paths, "bifrost/bifrost.env", BIFROST_APP_PORT=fake.port)
    found = discover.find(paths)
    assert (found["brain"], found["app"]) == (brain.url, fake.url)


def test_a_root_run_from_releases(paths, fake, more):
    brain = more()
    env(paths, "yggdrasil/hub/app-tailnet.env", PORT=fake.port, OPENCODE_URL=brain.url)
    found = discover.find(paths)
    assert (found["brain"], found["app"]) == (brain.url, fake.url)


def test_without_any_file_the_usual_ports(paths, fake, monkeypatch):
    monkeypatch.setattr(discover, "BRAIN_PORTS", (free_port(), fake.port))
    monkeypatch.setattr(discover, "APP_PORTS", (free_port(), fake.port))
    assert discover.find(paths) == {"brain": fake.url, "app": fake.url, "public": "", "joined": ""}


def test_nothing_answering(paths):
    env(paths, "yggdrasil/yggdrasil.env", YGG_LISTEN=f"127.0.0.1:{free_port()}")
    assert discover.find(paths) == {"brain": "", "app": "", "public": "", "joined": ""}


def test_a_file_that_is_out_of_date_is_passed_by(paths, fake, monkeypatch):
    env(paths, "bifrost/app.env", PORT=free_port(), OPENCODE_URL=f"http://127.0.0.1:{free_port()}")
    monkeypatch.setattr(discover, "BRAIN_PORTS", (fake.port,))
    monkeypatch.setattr(discover, "APP_PORTS", (fake.port,))
    found = discover.find(paths)
    assert (found["brain"], found["app"]) == (fake.url, fake.url)


def test_another_service_on_the_port_is_not_taken_for_a_root(paths, more):
    other = more(build={"id": "x"})  # no ttsVoice: not the app
    other.answer = lambda path: {"name": "oak"} if path == "/root" else other.build  # no load: not a brain
    assert discover.brain_at(other.url) is None
    assert not discover.is_app(other.url)


def test_the_home_root_wins_over_a_joined_one(paths, fake, more):
    joined = more()
    joined.answer = lambda path: {"name": "elm", "home": "oak", "load": {}} if path == "/root" else None
    env(paths, "yggdrasil/hub/app-tailnet.env", OPENCODE_URL=joined.url)
    env(paths, "yggdrasil/yggdrasil.env", YGG_LISTEN=f"127.0.0.1:{fake.port}")
    assert discover.find(paths)["brain"] == fake.url
    # only the joined one: none is the home root, and its address is said
    env(paths, "yggdrasil/yggdrasil.env", YGG_LISTEN=f"127.0.0.1:{free_port()}")
    found = discover.find(paths)
    assert (found["brain"], found["joined"]) == ("", joined.url)


def test_the_root_of_before_is_not_swapped_for_another(paths, fake, more):
    other = more()
    other.home = dict(other.home, name="birch")
    env(paths, "yggdrasil/yggdrasil.env", YGG_LISTEN=f"127.0.0.1:{other.port}")
    other.home = dict(other.home, main="ses_birch")
    gone = f"http://127.0.0.1:{free_port()}"
    assert discover.find(paths, chosen={"name": "oak", "brain": gone, "main": "ses_main"})["brain"] == ""
    assert discover.find(paths, chosen={"name": "birch", "brain": gone, "main": "ses_birch"})["brain"] == other.url  # moved: its MAIN
    assert discover.find(paths, chosen={"name": "birch", "brain": other.url, "main": "ses_old"})["brain"] == other.url  # a new MAIN
    # the same name elsewhere is another computer's default, not this root
    assert discover.find(paths, chosen={"name": "birch", "brain": gone, "main": "ses_old"})["brain"] == ""


def test_the_second_roots_brain_does_not_keep_the_first_ones_app(paths, fake, more):
    other = more()
    other.home = dict(other.home, name="birch", main="ses_birch")
    fake.paired_only = True  # it does not say whose it is
    env(paths, "bifrost/app.env", PORT=fake.port, OPENCODE_URL=fake.url)
    env(paths, "bifrost/bifrost.env", BIFROST_APP_PORT=fake.port)  # the same app, named again without its brain
    assert discover.find(paths, brain=other.url)["app"] == ""
    assert discover.find(paths, brain=fake.url)["app"] == fake.url


def test_the_app_of_another_root_is_not_taken(paths, fake, more):
    other = more()
    other.home = dict(other.home, name="birch")
    env(paths, "bifrost/app.env", PORT=other.port, OPENCODE_URL=other.url)
    # a second app with no brain in its file says its root itself
    env(paths, "bifrost/bifrost.env", BIFROST_APP_PORT=fake.port)
    assert discover.find(paths, brain=fake.url)["app"] == fake.url
    assert discover.find(paths, brain=other.url)["app"] == other.url


def test_what_is_given_by_hand_is_kept(paths, fake, more):
    env(paths, "bifrost/app.env", PORT=fake.port, OPENCODE_URL=fake.url, BIFROST_PUBLIC_URL="https://oak.example")
    given = f"http://127.0.0.1:{free_port()}"
    found = discover.find(paths, brain=given, app=given)
    assert (found["brain"], found["app"], found["public"]) == (given, given, "")
    # the app alone by hand: its file says the brain and the public address
    found = discover.find(paths, app=fake.url)
    assert (found["brain"], found["public"]) == (fake.url, "https://oak.example")


@pytest.mark.parametrize("said, dialled", [
    ("127.0.0.1:4096", "http://127.0.0.1:4096"), ("0.0.0.0:4100", "http://127.0.0.1:4100"),
    ("http://localhost:4101/", "http://127.0.0.1:4101"), ("[::]:4096", "http://127.0.0.1:4096"),
    ("http://oak.lan:4096", "http://oak.lan:4096"), ("", ""), ("4096", ""), ("127.0.0.1:port", ""),
    ("ftp://127.0.0.1:21", ""),
])
def test_addresses(said, dialled):
    assert discover.local(said) == dialled

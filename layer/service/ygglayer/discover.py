"""Where the root on this computer answers: what its install wrote, then what answers on loopback.

Only the keys named here are read from an env file (they hold secrets too, which never leave this
function), and only GET is sent."""
import re
from urllib.parse import urlsplit

from . import model, reader

QUICK_START = "https://github.com/veraldar/yggdrasil#quick-start"
BRAIN_PORTS = (4096, 4100, 4101)
APP_PORTS = (8082, 8101)
# the env files that describe an app and the brain it talks to; `hub/` is a root run from its releases
APP_FILES = ("bifrost/app.env", "yggdrasil/hub/app-tailnet.env")
TIMEOUT_S = 3
TRUNK_KEYS = ("BIFROST_TRUNK_URL", "BIFROST_ROOTLINK_URL")  # an app's config has one when it is joined to a trunk
KEYS = ("YGG_LISTEN", "PORT", "HOST", "OPENCODE_URL", "BIFROST_PUBLIC_URL", "BIFROST_APP_PORT", "BIFROST_APP_HOST", *TRUNK_KEYS)
EVERY = ("", "0.0.0.0", "::", "[::]")  # a listener on these answers on every address of the computer


def env_file(path):
    """{key: value} of the KEYS a KEY=value file sets; {} when there is none."""
    try:
        text = path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return {}
    out = {}
    for line in text.splitlines():
        key, eq, value = line.strip().partition("=")
        if eq and key in KEYS:
            out[key] = value.strip().strip("\"'")
    return out


def local(url):
    """`scheme://host:port` of an address on this computer, as it is dialled; "" when it is none."""
    url = str(url or "").strip().rstrip("/")
    if not url:
        return ""
    try:
        u = urlsplit(url if "://" in url else f"http://{url}")
        host, port = u.hostname, u.port
    except ValueError:
        return ""
    if u.scheme not in ("http", "https") or not host or not port:
        return ""
    if host in ("localhost", "0.0.0.0", "::"):  # "every address" is dialled on loopback
        host = "127.0.0.1"
    return f"{u.scheme}://{f'[{host}]' if ':' in host else host}:{port}"


def dialled(host, port):
    """The address a program that listens on `host` (a config's HOST line) is reached at."""
    host = (host or "").strip("[]")
    if host in EVERY:
        host = "127.0.0.1"
    return local(f"http://{f'[{host}]' if ':' in host else host}:{port}")


def serves(env, app):
    """Is `app` the address of the app this env file describes? Its port, on an address it listens on."""
    url = local(app)
    if not url or not env.get("PORT", "").isdigit():
        return False
    u = urlsplit(url)
    return u.scheme == "http" and u.port == int(env["PORT"]) and (
        env.get("HOST", "") in EVERY or urlsplit(dialled(env["HOST"], env["PORT"])).hostname == u.hostname)


def public_in(env):
    public = env.get("BIFROST_PUBLIC_URL", "").rstrip("/")
    return public if re.fullmatch(r"https://[^\s/?#@]+", public) else ""


def main_of(chosen, said):
    """Is it the MAIN session the layer knows? That id is a root's own; a name is often only the computer's."""
    return bool(chosen.get("main") and said.get("main") == chosen["main"])


def same_root(chosen, said, url):
    """Is `said`, answering at `url`, the root of root.json? By its MAIN id; where none is known or it
    changed, only at the same address under the same name."""
    return not chosen.get("name") or main_of(chosen, said) or (url == chosen.get("brain") and said.get("name") == chosen["name"])


def one_root(home, said):
    """Is an app's `home` the root whose brain says `said`?"""
    return home.get("name") == said.get("name") and not (home.get("main") and said.get("main") and home["main"] != said["main"])


def unique(items):
    return list(dict.fromkeys(x for x in items if x))


def files(paths):
    """What the install's own files say: [(app url, its brain or "", its public address or "")] and brains."""
    apps, brains = [], []
    for name in APP_FILES:
        env = env_file(paths.config_home / name)
        brain = local(env.get("OPENCODE_URL"))
        if env.get("PORT", "").isdigit():
            apps.append((dialled(env.get("HOST"), env["PORT"]), brain, public_in(env)))
        brains.append(brain)
    env = env_file(paths.config_home / "bifrost/bifrost.env")
    if env.get("BIFROST_APP_PORT", "").isdigit():
        url = dialled(env.get("BIFROST_APP_HOST"), env["BIFROST_APP_PORT"])
        if url not in [app[0] for app in apps]:  # its app.env says more: whose app it is
            apps.append((url, "", ""))
    brains.append(local(env_file(paths.config_home / "yggdrasil/yggdrasil.env").get("YGG_LISTEN")))
    return apps, unique(brains)


def public_of(paths, app):
    """The https address the config of the app at `app` names; "" when none does."""
    envs = (env_file(paths.config_home / name) for name in APP_FILES)
    return next((public_in(env) for env in envs if serves(env, app) and public_in(env)), "")


def trunk_of(paths, app):
    """Does the config of the app at `app` join it to a trunk?"""
    envs = (env_file(paths.config_home / name) for name in APP_FILES)
    return any(serves(env, app) and any(env.get(key) for key in TRUNK_KEYS) for env in envs)


def has_page(app):
    """Does the app at `app` pass the layer's page on? Told by the page's own mark, never by the status:
    a root from before the page answers 200 with "could not be found". None: not to be told now."""
    status, body = reader.get_page(f"{app}/layer", TIMEOUT_S)
    if status == 200 and b"data-layer" in body:
        return True
    return False if status in (200, 404) else None


def brain_at(url):
    """What GET /root says there, when a root's brain answers; else None."""
    said = reader.get_json(f"{url}/root", TIMEOUT_S)
    if isinstance(said, dict) and model.ok_id(said.get("name")) and ("load" in said or "hardware" in said):
        return said
    return None


def is_app(url):
    said = reader.get_json(f"{url}/api/build", TIMEOUT_S)
    return isinstance(said, dict) and isinstance(said.get("id"), str) and "ttsVoice" in said


def find_brain(candidates, chosen):
    """(the home root's brain or "", the address of a joined root's brain or "").
    `chosen`: the root it was before; another one that answers meanwhile is not taken for it."""
    joined, there = "", ""
    for url in candidates:
        said = brain_at(url)
        if not said or not same_root(chosen, said, url):
            continue
        # a root joined to another's tree names it: the layer runs beside the home root
        if said.get("home") and said["home"] != said["name"]:
            joined = joined or url
        elif not chosen.get("main") or main_of(chosen, said):
            return url, joined
        else:
            there = url  # the address and the name fit; its own MAIN may still answer elsewhere
    return there, joined


def find_app(candidates, brain):
    """(the app of the root at `brain`, its public address) or ("", "")."""
    said = None
    for url, theirs, public in candidates:
        if theirs and brain and theirs != brain:
            continue
        if not is_app(url):
            continue
        if not theirs and brain:  # it may say which root it serves (with pairing on, it does not)
            overview = reader.get_json(f"{url}/api/roots", TIMEOUT_S)
            home = overview.get("home") if isinstance(overview, dict) else None
            if isinstance(home, dict):
                said = said or brain_at(brain) or {}
                if not one_root(home, said):
                    continue
        return url, public
    return "", ""


def find(paths, brain="", app="", chosen=None):
    """{"brain", "app", "public", "joined"}: what is given by hand is kept as it is.
    `chosen`: root.json, the root it was: its brain's address is asked first, and no other root is taken.
    "" = not found; "public" = the https address the app's own config names."""
    chosen = chosen or {}
    told, brains = files(paths)
    joined = ""
    if not brain:
        # an app given by hand says its brain, when its files are here
        envs = [env_file(paths.config_home / n) for n in APP_FILES]
        mine = [local(env.get("OPENCODE_URL")) for env in envs if app and serves(env, app)]
        brain, joined = find_brain(unique(mine + [chosen.get("brain", "")] + brains + [f"http://127.0.0.1:{p}" for p in BRAIN_PORTS]), chosen)
    public = ""
    if app:
        public = public_of(paths, app)
    elif brain:  # with no brain an app found might be any root's
        known = [url for url, _, _ in told]
        probes = [(f"http://127.0.0.1:{p}", "", "") for p in APP_PORTS if f"http://127.0.0.1:{p}" not in known]
        app, public = find_app(told + probes, brain)
    return {"brain": brain, "app": app, "public": public, "joined": joined}

"""Where things are: XDG folders, the local config file, safe file writes."""
import json
import os
import socket
import tempfile
from pathlib import Path


class Paths:
    """All paths, under the real home or (installer and tests) under a scratch one."""

    def __init__(self, root=None, env=None):
        env = os.environ if env is None else env
        self.home = Path(root) if root else Path(env.get("HOME") or Path.home())

        def xdg(var, default):
            # a scratch home never inherits the real XDG folders
            return Path(env[var]) if not root and env.get(var) else self.home / default

        self.config_home = xdg("XDG_CONFIG_HOME", ".config")
        self.data_home = xdg("XDG_DATA_HOME", ".local/share")
        self.state_home = xdg("XDG_STATE_HOME", ".local/state")
        self.config = self.config_home / "yggdrasil/layer.json"
        self.data = self.data_home / "yggdrasil/layer"
        self.state = self.state_home / "yggdrasil/layer"
        self.backups = self.state_home / "yggdrasil/layer-backups"
        # what undoes an install: outside the folders the root's own --uninstall deletes
        self.install = self.state_home / "yggdrasil/layer-install"
        self.record = self.install / "installed.json"
        self.old_record = self.data / "installed.json"  # where it was kept before 1.0.0
        self.link = self.home / ".local/bin/ygg-layer"
        self.chosen = self.state / "root.json"  # {"name", "brain", "main"}: whose layer this is, kept over restarts
        self.waiting = self.state / "waiting.json"  # there while that root does not answer
        self.snapshot = self.state / "v1.json"
        self.tokens = self.state / "tokens.json"
        self.health = self.state / "health.json"
        self.config_good = self.state / "config.last.json"  # the last layer.json that could be read
        self.notified = self.state / "notified.json"
        self.omarchy = self.config_home / "omarchy"
        self.menu = self.omarchy / "extensions/omarchy-menu.jsonc"
        self.shell_json = self.omarchy / "shell.json"
        self.plugin = self.omarchy / "plugins/yggdrasil.roots"
        self.hook = self.omarchy / "hooks/post-update.d/ygg-layer"
        self.unit = self.config_home / "systemd/user/ygg-layer.service"
        self.agent_usage = self.state_home / "omarchy/agents/usage"


def read_json(path, default=None):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def write_atomic(path, data, mode=0o600, still=None):
    """Replace `path` by rename. A symlinked file is written where it points.
    `still`: asked just before the rename; false = leave the file and return False."""
    path = Path(os.path.realpath(path))
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix="." + path.name + ".")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data.encode("utf-8") if isinstance(data, str) else data)
        os.chmod(tmp, mode)
        if still and not still():
            return False
        os.replace(tmp, path)
        return True
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def write_json(path, value, mode=0o600):
    write_atomic(path, json.dumps(value, indent=1, ensure_ascii=False) + "\n", mode)


DEFAULTS = {
    "brain": "",  # the home brain, loopback; empty: found (discover.py)
    "app": "",  # the home app, loopback; empty: found
    "door": "",  # links are built from this; empty: the root's public address (service.find_door)
    "page": "",  # the address of /layer (empty: the service itself)
    "trunk": "",  # empty: <door>/trunk
    "relay": "",
    "port": 4330,
    "hosts": [],  # extra Host names the page may be asked for
    "computers": [],  # [{id, name, hosts: [], roots: [], link}]
    "brand": "",  # folder with <mark>-16-mono.svg
    "mark": "fork",
    "desktop": False,  # true once installed: menu rows, notifications, Agents folder
    "notify_command": [],  # empty: omarchy-notification-send
    "tokens_command": [],  # empty: the token collector of this release
}


def become(paths, chosen):
    """The layer becomes another root's: what was read of the root before goes first, then the new one is named."""
    for path in (paths.snapshot, paths.tokens, paths.health, paths.waiting):
        path.unlink(missing_ok=True)
    write_json(paths.chosen, chosen)


def config_problem(path):
    """Why layer.json cannot be used; "" when it can, or when there is none."""
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
    except FileNotFoundError:
        return ""
    except json.JSONDecodeError as error:
        return f"layer.json cannot be read as JSON (line {error.lineno})"
    except (OSError, ValueError):
        return "layer.json cannot be read"
    return "" if isinstance(data, dict) else "layer.json is not a JSON object"


def load_config(paths):
    """A layer.json that cannot be read never changes what runs: the last good one is used
    (`config_error` says why, and a health check shows it)."""
    cfg = dict(DEFAULTS)
    cfg["hostname"] = socket.gethostname()
    cfg["config_error"] = problem = config_problem(paths.config)
    user = read_json(paths.config_good if problem else paths.config, {})
    if isinstance(user, dict):
        cfg.update({k: v for k, v in user.items() if k != "config_error" and type(v) is type(cfg.get(k, v))})
    if problem and (paths.record.exists() or paths.old_record.exists()):
        cfg["desktop"] = True  # installed: the desktop part is never switched off by a typo
    for key in ("brain", "app", "door", "trunk", "relay", "page"):
        cfg[key] = cfg[key].rstrip("/")
    if not cfg["door"].startswith(("http://", "https://")):
        cfg["door"] = ""
    return cfg


def page_url(cfg):
    return cfg["page"] or f"http://127.0.0.1:{cfg['port']}/layer"

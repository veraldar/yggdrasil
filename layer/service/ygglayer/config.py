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
        self.snapshot = self.state / "v1.json"
        self.tokens = self.state / "tokens.json"
        self.health = self.state / "health.json"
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


def write_atomic(path, data, mode=0o600):
    """Replace `path` by rename. A symlinked file is written where it points."""
    path = Path(os.path.realpath(path))
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix="." + path.name + ".")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data.encode("utf-8") if isinstance(data, str) else data)
        os.chmod(tmp, mode)
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def write_json(path, value, mode=0o600):
    write_atomic(path, json.dumps(value, indent=1, ensure_ascii=False) + "\n", mode)


DEFAULTS = {
    "brain": "http://127.0.0.1:4101",  # the home brain, loopback
    "app": "http://127.0.0.1:8101",  # the home app, loopback
    "door": "http://127.0.0.1:8101",  # links are built from this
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


def load_config(paths):
    cfg = dict(DEFAULTS)
    cfg["hostname"] = socket.gethostname()
    user = read_json(paths.config, {})
    if isinstance(user, dict):
        cfg.update({k: v for k, v in user.items() if type(v) is type(cfg.get(k, v))})
    for key in ("brain", "app", "door", "trunk", "relay", "page"):
        cfg[key] = cfg[key].rstrip("/")
    if not cfg["door"].startswith(("http://", "https://")):
        cfg["door"] = DEFAULTS["door"]
    return cfg


def page_url(cfg):
    return cfg["page"] or f"http://127.0.0.1:{cfg['port']}/layer"

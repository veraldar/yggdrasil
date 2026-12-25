"""Omarchy's own Agents total: its syncDir, where the token collector (layer/tokens) writes one
snapshot per OTHER computer. This computer's snapshot is Omarchy's own."""
from pathlib import Path

from .config import read_json

PREFIX = "yggdrasil-"  # the collector's snapshot files


def agents_entry(shell):
    """The Agents widget's entry in a shell.json, or None."""
    try:
        for entries in shell["bar"]["layout"].values():
            for e in entries:
                if isinstance(e, dict) and e.get("id") == "omarchy.agents":
                    return e
    except (KeyError, TypeError, AttributeError):
        pass
    return None


def expand(paths, folder):
    """A folder as it is written in shell.json or layer.json."""
    for prefix in ("~/", "$HOME/"):
        if folder.startswith(prefix):
            return paths.home / folder[len(prefix):]
    return Path(folder) if folder.startswith("/") else paths.home / folder


def is_ours(snapshot):
    """One of the collector's snapshot files: the name alone could be the user's own."""
    data = read_json(snapshot)
    return isinstance(data, dict) and str(data.get("deviceId", "")).startswith(PREFIX)


def sync_dir(paths, on_only=True):
    """The folder Omarchy merges; `on_only`: None unless its sync is on."""
    entry = agents_entry(read_json(paths.shell_json, {})) or {}
    mode = str(entry.get("syncMode", entry.get("syncEnabled", ""))).lower()
    folder = str(entry.get("syncDir") or "").strip()
    if not folder or (on_only and mode not in ("on", "true", "enabled", "yes", "1")):
        return None
    return expand(paths, folder)


def check(paths):
    """Health: the Agents records and the sync folder can be read. None: nothing to check."""
    records = sorted(paths.agent_usage.glob("*.json"))
    folder = sync_dir(paths)
    if not records and folder is None:
        return None, "no Agents records and sync is off"
    for f in records:
        if not isinstance(read_json(f), dict):
            return False, f"Agents record {f.name[:60]} does not parse"
    if folder is not None:
        if folder.exists() and not folder.is_dir():
            return False, "the Agents sync folder is not a folder"
        for f in folder.glob("*.json"):
            data = read_json(f)
            if not isinstance(data, dict) or not isinstance(data.get("providers"), dict):
                return False, f"sync snapshot {f.name[:60]} does not parse"
    return True, "" if folder is not None else "sync is off"

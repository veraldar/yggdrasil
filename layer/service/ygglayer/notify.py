"""One notification per new question: never for what already waited at start, never twice."""
import fcntl
import hashlib
import shutil
import subprocess
import threading
from contextlib import contextmanager

from .config import read_json, write_json

AT_ONCE = 3
KEEP = 5000


@contextmanager
def _keys(path):
    """The keys already told, held under a lock: `ygg-layer check` writes this file too."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path.with_suffix(".lock"), "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        data = read_json(path, {})
        keys = data.get("keys") if isinstance(data, dict) else None
        keys = keys if isinstance(keys, list) else []
        known = len(keys)
        yield keys
        if len(keys) != known:
            write_json(path, {"keys": keys[-KEEP:]})


def _key(*parts):
    return hashlib.sha256("\x1f".join(parts).encode("utf-8")).hexdigest()[:32]


def plain_body(text):
    """Omarchy draws a notification body as markup and turns addresses into links: neither may
    come from a question's text (entities do not help, the shell decodes them first)."""
    return text.translate(str.maketrans("<>&", "‹›＆")).replace("://", ":\u200b//")


def argv(cfg, headline, body, url):
    """The text travels as arguments, never through a shell. None: nothing to send with."""
    command = cfg["notify_command"] or [p for p in [shutil.which("omarchy-notification-send")] if p]
    if not command or not url.startswith(("http://", "https://")):
        return None
    # a text that starts with a dash must not read as an option
    headline, body = (" " + t if t.startswith("-") else t for t in (plain_body(headline), plain_body(body)))
    return [*command, "--app-name", "Yggdrasil", "-u", "normal", headline, body, "--exec", "xdg-open", url]


def _run(commands):
    for command in commands:
        try:
            subprocess.run(command, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, timeout=10)
        except (OSError, subprocess.SubprocessError) as e:
            print(f"notification not sent: {type(e).__name__}", flush=True)


class Notifier:
    def __init__(self, paths, cfg):
        self.paths, self.cfg = paths, cfg
        self.seen_roots = set()  # roots read at least once by this process
        self.threads = []

    def _send(self, messages):
        commands = [c for c in (argv(self.cfg, *m) for m in messages) if c]
        if commands:
            thread = threading.Thread(target=_run, args=(commands,), daemon=True)
            thread.start()
            self.threads = [t for t in self.threads if t.is_alive()] + [thread]

    def questions(self, snapshot, asks):
        """`asks`: {root id: its waiting questions} for the roots that could be read."""
        names = {r["id"]: r["name"] for r in snapshot["roots"]}
        new = []
        with _keys(self.paths.notified) as keys:
            known = set(keys)
            for root, questions in asks.items():
                first = root not in self.seen_roots  # what already waited: remembered, not told
                for q in questions:
                    key = _key(root, q["session"], q["key"])
                    if key in known:
                        continue
                    known.add(key)
                    keys.append(key)
                    if not first:
                        new.append((root, q))
                self.seen_roots.add(root)
        messages = [
            (f"{names.get(root, root)} has a question for you", f"{q['title']}: {q['text']}" if q["title"] else q["text"], q["url"])
            for root, q in new[:AT_ONCE]
        ]
        if len(new) > AT_ONCE:
            rest = len(new) - AT_ONCE
            where = ", ".join(sorted({names.get(root, root) for root, _ in new[AT_ONCE:]}))
            more = "1 more question waits" if rest == 1 else f"{rest} more questions wait"
            messages.append((more, where, snapshot["links"]["page"]))
        self._send(messages)
        return len(messages)

    def once(self, name, headline, body, url):
        """One notification for `name`, ever."""
        key = _key("once", name)
        with _keys(self.paths.notified) as keys:
            if key in keys:
                return False
            keys.append(key)
        self._send([(headline, body, url)])
        return True

    def wait(self):
        for t in self.threads:
            t.join(timeout=45)

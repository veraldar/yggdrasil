"""Five checks: at install, after every Omarchy update, and every 10 minutes."""
import http.client
import shutil
import subprocess
import time

from . import agents, menu
from .config import config_problem, read_json, write_json
from .model import CHECKS, clean

EVERY = 600
FRESH_MS = 45_000
COLLECTOR_STALE_S = 2 * 3600


def _run(command):
    try:
        return subprocess.run(command, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=30)
    except (OSError, subprocess.SubprocessError):
        return None


def omarchy_version():
    command = shutil.which("omarchy-version")
    out = _run([command]) if command else None
    return (clean(out.stdout, 40) or None) if out and out.returncode == 0 else None


WAITING = "the root this layer belongs to does not answer; run the installer again to choose another"


def check_roots(paths):
    if paths.waiting.exists():
        return False, WAITING
    at = (read_json(paths.snapshot) or {}).get("at")
    if not isinstance(at, int):
        return False, "no roots data yet"
    age = time.time() * 1000 - at
    return (True, "") if age <= FRESH_MS else (False, f"roots data is {int(age / 1000)} s old")


def check_collector(paths):
    """The service notes when a token count began to fail; None: nothing to say."""
    note = read_json(paths.state / "tokens-run.json")
    since = note.get("since") if isinstance(note, dict) else None
    old = time.time() - since / 1000 if isinstance(since, int) else 0
    return (False, f"no token count has succeeded for {int(old // 3600)} h") if old > COLLECTOR_STALE_S else None


def check_settings(paths):
    """A layer.json that cannot be read; a good one is kept for the next start."""
    problem = config_problem(paths.config)
    if problem:
        kept = "the last good" if paths.config_good.exists() else "the built-in"
        return False, f"{problem}; running on {kept} settings"
    user = read_json(paths.config)
    if user is not None:
        write_json(paths.config_good, user)
    return None


def check_panel(paths):
    """Is the panel still valid for the installed Omarchy?"""
    if not paths.plugin.is_dir():
        return None, "the panel is not installed"
    command = shutil.which("omarchy-plugin-validate")
    if not command:
        return None, "omarchy-plugin-validate not found"
    out = _run([command, str(paths.plugin)])
    if out is None:
        return False, "the plugin check did not finish"
    if out.returncode:
        lines = (out.stderr or out.stdout).strip().splitlines()
        return False, lines[-1].replace(str(paths.plugin), "the panel") if lines else "the plugin check failed"
    return True, ""


def check_page(cfg):
    try:
        conn = http.client.HTTPConnection("127.0.0.1", cfg["port"], timeout=5)
        try:
            conn.request("GET", "/layer")
            res = conn.getresponse()
            body = res.read(1 << 20)
        finally:
            conn.close()
    except (OSError, http.client.HTTPException):
        return False, "/layer does not answer"
    if res.status != 200 or b"data-layer" not in body:
        return False, f"/layer answers {res.status}"
    return True, ""


def run(paths, cfg):
    """Run the five checks, keep the result in state/health.json, return it in contract shape."""
    results = {
        "roots": check_settings(paths) or check_roots(paths),
        "panel": check_panel(paths),
        "menu": menu.check(paths.menu) if cfg["desktop"] else (None, "not installed"),
        "agents": (check_collector(paths) or agents.check(paths)) if cfg["desktop"] else (None, "not installed"),
        "page": check_page(cfg),
    }
    now = int(time.time() * 1000)
    # a note is also shown on the page, through the public door: no home path, it names the account
    checks = [{"id": i, "ok": results[i][0], "at": now, "note": clean(results[i][1].replace(str(paths.home), "~"), 200)} for i in CHECKS]
    health = {
        "ok": sum(c["ok"] is True for c in checks),
        "total": len(checks),
        "checks": checks,
        "paused": [c["id"] for c in checks if c["ok"] is False and c["id"] != "roots"],
        "omarchy": omarchy_version(),
    }
    write_json(paths.health, health)
    return health


def last(paths):
    """The latest result (from the service or from `ygg-layer check`), or None."""
    data = read_json(paths.health)
    ok = isinstance(data, dict) and isinstance(data.get("checks"), list) and "paused" in data
    return data if ok else None


def tell(notifier, result, page):
    """A broken panel is said once, with which piece and why."""
    for c in result["checks"]:
        if c["id"] == "panel" and c["ok"] is False:
            notifier.once(
                f"panel|{result['omarchy']}|{c['note']}",
                "The desktop panel is paused",
                f"Panel check failed: {c['note']}. Everything else keeps working.",
                page,
            )

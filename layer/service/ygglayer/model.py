"""What the brain and app say -> contract v1. Pure functions: the six truth rules live here.

`build` takes what was read (anything not read is None) and returns (snapshot, asks):
`asks` holds every waiting question per readable root, for the notifications.
"""
import re
import time
from datetime import date
from urllib.parse import quote

from . import CONTRACT, VERSION
from .config import page_url

ID = re.compile(r"[A-Za-z0-9._-]{1,80}\Z")
# control characters, lone surrogates and the bidi overrides that reorder what is shown
UNSAFE = re.compile("[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ud800-\udfff]")
NO_REASON = "no reason given"
MAIN_TITLE = "[MAIN]"
ENGINES = {"claude": "Claude", "codex": "Codex", "antigravity": "Gemini", "copilot": "Copilot", "opencode": "OpenCode", "root": "Own models"}


def clean(value, limit):
    """Plain text of at most `limit` characters; '' for anything that is not a string."""
    if not isinstance(value, str):
        return ""
    text = " ".join(UNSAFE.sub(" ", value).split())
    return text if len(text) <= limit else text[: limit - 1] + "…"


def text_or_none(value, limit):
    return clean(value, limit) or None


def ok_id(value):
    return isinstance(value, str) and bool(ID.match(value))


def count(value):
    return value if type(value) is int and value >= 0 else None


def millis(value):
    if not isinstance(value, (int, float)) or isinstance(value, bool) or not 0 < value < 1e14:
        return None
    return int(value * 1000 if value < 1e11 else value)


def slugify(title):
    """The app's own slug (branch/lib/slug.ts): the page segment of a session."""
    s = re.sub(r"\s+", "-", str(title).lower().strip())
    return re.sub(r"[^a-z0-9_-]", "", s)[:60] or "session"


def _name_slug(name):
    s = re.sub(r"\s+", "-", str(name or "").strip().lower())
    return re.sub(r"^[^a-z0-9]+", "", re.sub(r"[^a-z0-9._-]", "", s))[:64]


def root_slug(root_id, names):
    """The segment a root wears in /roots/<segment> (branch/lib/root-names.ts). names: {id: name}."""
    s = _name_slug(names.get(root_id))
    if not s or s == root_id.lower():
        return root_id
    taken = any(i != root_id and (i.lower() == s or _name_slug(n) == s) for i, n in names.items())
    return root_id if taken else s


def session_url(door, sid, title):
    if clean(title, 200) == MAIN_TITLE:
        return f"{door}/session/main"
    return f"{door}/session/{slugify(title)}?id={quote(sid, safe='')}"


def asks_you(row):
    """Truth rule 1: blocked, with a question, not archived, not put off, not already answered."""
    card = row.get("card")
    if not isinstance(card, dict) or row.get("archived") is True:
        return False
    return (
        card.get("status") == "blocked"
        and bool(clean(card.get("needs"), 300))
        and not card.get("deferred")
        and not card.get("answered_without_owner")
    )


CARD = ("status", "needs", "deferred", "answered_without_owner", "kind", "root", "needs_at", "updated")


def slim_row(row):
    """What `build` reads of a tree row, and no more (the reader holds every row between two reads)."""
    if not isinstance(row, dict):
        return {}
    out = {k: row[k] for k in ("id", "title", "archived") if k in row}
    card = row.get("card")
    # the text of a card matters only while it asks
    if isinstance(card, dict) and card.get("status") == "blocked":
        out["card"] = {k: card[k] for k in CARD if k in card}
    return out


def _question(row, url):
    card = row["card"]
    return {
        "session": row["id"],
        "title": clean(row.get("title"), 120),
        "text": clean(card.get("needs"), 300),
        # the question's own time; an older card has none, then its last report's (as the brain does)
        "asked_at": millis(card.get("needs_at")) or millis(card.get("updated")),
        "url": url,
        # one question stays one question when it is re-worded: the brain keeps `needs_at`
        "key": str(millis(card.get("needs_at")) or clean(card.get("needs"), 300)),
    }


def _rows(value):
    return [r for r in value if isinstance(r, dict) and ok_id(r.get("id"))] if isinstance(value, list) else []


def home_questions(tree, home, door):
    """The home root's own questions, from the whole tree (its per-root list stops at 60 rows).
    Proxies of other roots' sessions are that root's questions, not home's."""
    out = []
    for row in tree if isinstance(tree, list) else []:
        # the cheap test first: the tree has hundreds of rows and a few questions
        if not isinstance(row, dict) or not asks_you(row) or not ok_id(row.get("id")):
            continue
        card = row["card"]
        if card.get("kind") == "root-main" or (card.get("root") or home) != home:
            continue
        out.append(_question(row, session_url(door, row["id"], row.get("title") or "")))
    return out


def peer_questions(rows, titles, door, root_url):
    """A joined root's questions. The link needs the session's proxy here; without one (the layer
    never creates it) the link is the root's page. titles: {home session id: title}."""
    out = []
    for row in _rows(rows):
        if not asks_you(row):
            continue
        proxy = row.get("proxy")
        url = session_url(door, proxy, titles.get(proxy) or row.get("title") or "") if ok_id(proxy) else root_url
        out.append(_question(row, url))
    return out


def listed(value):
    """A list, whatever a config or an answer put there."""
    return value if isinstance(value, list) else []


def mapping(value):
    return value if isinstance(value, dict) else {}


def computer_of(cfg, root_id, host):
    """The config's computer a root runs on: named by `roots` or `hosts`, else this computer's `here`
    entry, else the entry whose tokens are counted for that root (the collector's `root`, `accounts`)."""
    entries = [c for c in listed(cfg["computers"]) if isinstance(c, dict) and ok_id(c.get("id"))]
    for match in (
        lambda c: root_id in listed(c.get("roots")) or (host and host in listed(c.get("hosts"))),
        lambda c: c.get("here") and host == cfg["hostname"],
        lambda c: root_id in [a.get("root") for a in [c, *listed(c.get("accounts"))] if isinstance(a, dict)],
    ):
        found = next((c for c in entries if match(c)), None)
        if found:
            return found["id"], found
    if not host:
        return "other", {}
    slug = re.sub(r"[^A-Za-z0-9._-]+", "-", host).strip("-")[:80] or "other"
    return slug, {}


def overview_of(said):
    """The app's roots overview as the brain itself tells it (GET /root): for an app that gives its own
    only to a paired device. Without the app's list of computers: no host name and no key print."""
    said = mapping(said)
    if not ok_id(said.get("name")):
        return None
    hw = mapping(said.get("hardware"))

    def ids(models):
        return [m if isinstance(m, str) else m["id"] for m in listed(models) if isinstance(m, str) or (isinstance(m, dict) and isinstance(m.get("id"), str))]

    home = {"name": said["name"], "os": hw.get("os"), "arch": hw.get("arch"), "cpus": hw.get("cpus"), "mem_gb": hw.get("mem_gb"),
            "running": mapping(said.get("load")).get("running"), "models": ids(said.get("models")),
            "theme": said.get("theme"), "main": said.get("main")}
    roots = []
    for r in listed(said.get("roots")):
        if isinstance(r, dict) and ok_id(r.get("name")) and r["name"] != said["name"]:
            roots.append(dict(r, id=r["name"], name=r.get("label") or r["name"], host="", models=ids(r.get("models"))))
    return {"home": home, "roots": roots}


def limits_of(usage):
    out, seen = [], set()
    for engine, entry in mapping(usage).items():
        if not isinstance(entry, dict):
            continue
        label = ENGINES.get(engine.split(":")[0], engine)
        windows = listed(entry.get("windows")) or [{"label": entry.get("window"), "pct": entry.get("pct"), "resets_at": entry.get("resets_at")}]
        for w in windows:
            if not isinstance(w, dict) or not isinstance(w.get("pct"), (int, float)):
                continue
            name = clean(f"{label}, {w['label']}" if w.get("label") else label, 60)
            if name in seen:
                continue
            seen.add(name)
            out.append({"name": name, "percent": max(0, min(100, w["pct"])), "resets_at": millis(w.get("resets_at"))})
    return out[:12]


def day_of(ms):
    return date(*time.localtime(ms / 1000)[:3])


def dated(entry, at, now):
    """`today` only for a count of today's date, `week` only for one of the last seven days."""
    age = (day_of(now) - day_of(at)).days if at is not None else 0
    if age:
        entry["today"] = None
    if age > 6:
        entry["week"] = None
    return entry


def tokens_of(raw, now):
    """The token collector's file, kept to the contract's shape; None when absent or not that shape."""
    if not isinstance(raw, dict):
        return None

    def num(v):
        return int(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and v >= 0 else None

    try:
        at = num(raw["at"])
        if at is None:
            return None
        out = {
            "at": at,
            "today": num(raw["today"]),
            "week": num(raw["week"]),
            "computers": [
                dated({"id": c["id"], "today": num(c.get("today")), "week": num(c.get("week")), "at": num(c.get("at"))},
                      num(c.get("at")), now)
                for c in raw["computers"] if ok_id(c.get("id"))
            ],
            "roots": [
                dated({"id": clean(r["id"], 90), "today": num(r.get("today")), "week": num(r.get("week"))}, at, now)
                for r in raw["roots"] if clean(r.get("id"), 90)
            ],
            "not_counted": [clean(s, 160) for s in raw["not_counted"] if clean(s, 160)],
        }
        if isinstance(raw.get("models"), list):
            out["models"] = [{"name": clean(m.get("name"), 80), "week": num(m.get("week"))} for m in raw["models"]]
            if (day_of(now) - day_of(at)).days > 6:
                out["models"] = [dict(m, week=None) for m in out["models"]]
        return dated(out, at, now)
    except (KeyError, TypeError, AttributeError, ValueError, OverflowError, OSError):
        return None


def build(cfg, at, overview, home_self=None, tree=None, peers=None, usage=None, tokens=None, health=None, now=None, has_trunk=False):
    """overview: GET /api/roots (with `home`); home_self: GET /root; tree: GET /tree;
    peers: {root id: rows of /root/<id>/sessions, or None when not read}."""
    door = cfg["door"]
    peers = peers or {}
    home = overview["home"]
    home_id = home["name"]
    others = [r for r in listed(overview.get("roots")) if isinstance(r, dict) and ok_id(r.get("id")) and r["id"] != home_id]
    others = others[:63]
    raw = [dict(home, id=home_id, host=cfg["hostname"], reachable=True, seen=at)] + others
    names = {r["id"]: clean(r.get("name"), 200) or r["id"] for r in raw}
    titles = {r["id"]: r.get("title") for r in listed(tree) if isinstance(r, dict) and isinstance(r.get("id"), str)}
    build_of_home = mapping(mapping(home_self).get("build"))

    roots, asks, computers = [], {}, {}
    for r in raw:
        rid, is_home = r["id"], r["id"] == home_id
        reachable = r.get("reachable") is True
        url = f"{door}/roots/{root_slug(rid, names)}"
        found = None
        if reachable and is_home and tree is not None:
            found = home_questions(tree, home_id, door)
        elif reachable and not is_home and peers.get(rid) is not None:
            found = peer_questions(peers[rid], titles, door, url)
        if found is not None:
            found.sort(key=lambda q: (q["asked_at"] or 0, q["session"]))
            asks[rid] = found
        working = count(r.get("running")) if reachable else None
        host = clean(r.get("host"), 200)
        cid, conf = computer_of(cfg, rid, host)
        here = bool(is_home or conf.get("here") or (host == cfg["hostname"]))
        comp = computers.setdefault(cid, {"id": cid, "conf": conf, "here": False, "host": host, "roots": []})
        comp["here"] = comp["here"] or here
        comp["roots"].append(r)

        main = None
        if is_home:
            main = f"{door}/session/main"
        elif ok_id(r.get("main_proxy")):
            proxy = r["main_proxy"]
            main = f"{door}/session/{slugify(MAIN_TITLE + ' ' + names[rid])}?id={proxy}"
        stamp = build_of_home if is_home else mapping(r.get("build"))
        fp = clean(r.get("wg_fp"), 40)
        if is_home:
            network = "home"
        elif fp:
            network = "WireGuard " + "-".join(fp.split("-")[:2])
        else:
            network = "connected, key print not reported" if reachable else None
        models = r.get("models")
        roots.append({
            "id": rid,
            "name": clean(names[rid], 64) or rid,
            "home": is_home,
            "computer": cid,
            # rule 5: off is the brain's own word; rule 4: an error text never changes this
            "state": "off" if not reachable else "working" if working else "quiet",
            "reachable": reachable,
            "seen_at": millis(r.get("seen")),
            "off_reason": None if reachable else clean(r.get("off_reason") or r.get("why"), 200) or NO_REASON,
            "working": working,
            "questions": [{k: v for k, v in q.items() if k != "key"} for q in (found or [])[:5]],
            "questions_total": None if found is None else len(found),
            "oldest_question_at": min((q["asked_at"] for q in found or [] if q["asked_at"]), default=None),
            "release": text_or_none(stamp.get("describe"), 80),
            "behind": (False if stamp else None) if is_home else (r.get("behind") if isinstance(r.get("behind"), bool) else None),
            "network": network,
            "world": text_or_none(r.get("theme"), 40),
            "models": len(models) if isinstance(models, list) and (models or reachable) else None,
            "url": url,
            "main_url": main,
        })

    comps = []
    for c in sorted(computers.values(), key=lambda c: not c["here"]):
        rows, conf = c["roots"], c["conf"]

        def first(key):
            return next((r[key] for r in rows if r.get(key)), None)

        link = None if c["here"] else conf.get("link") or ("WireGuard" if first("wg_fp") else None)
        name = "This computer" if c["here"] else c["host"] or "Other computer"
        comps.append({
            "id": c["id"],
            "name": clean(conf.get("name") or name, 64),
            "here": c["here"],
            "os": text_or_none(first("os"), 20),
            "arch": text_or_none(first("arch"), 20),
            "cpus": count(first("cpus")),
            "mem_gb": count(first("mem_gb")),  # 0 = the brain could not tell: not known
            "link": text_or_none(link, 40),
        })

    worked = [r["working"] for r in roots if r["working"] is not None]
    asking = sum(bool(r["questions_total"]) for r in roots)
    unknown = sum(r["reachable"] and r["questions_total"] is None for r in roots)
    snapshot = {
        "contract": CONTRACT,
        "at": at,
        "layer": {"version": VERSION},
        "counts": {
            "roots": len(roots),
            "answering": sum(r["reachable"] for r in roots),
            "working": sum(worked) if worked else None,
            # truth rule 6: with no root known to ask and some not known, "nobody" cannot be said
            "asking": None if unknown and not asking else asking,
            "asking_unknown": unknown,
        },
        "computers": comps[:32],
        "roots": roots,
        "tokens": tokens_of(tokens, int(time.time() * 1000) if now is None else now),
        "limits": limits_of(usage),
        "links": {"page": page_url(cfg), "trunk": cfg["trunk"] or (f"{door}/trunk" if has_trunk else None),
                  "relay": cfg["relay"] or None},
        "health": health or empty_health(),
    }
    return snapshot, asks


CHECKS = ("roots", "panel", "menu", "agents", "page")


def empty_health():
    checks = [{"id": i, "ok": None, "at": None, "note": ""} for i in CHECKS]
    return {"ok": 0, "total": len(CHECKS), "checks": checks, "paused": [], "omarchy": None, "home_release": None}

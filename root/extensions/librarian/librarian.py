#!/usr/bin/env python3
"""librarian — a yggdrasil extension (outside the core): the root's memory.

A loop indexes everything said in every session of a root (and its artifacts folder) into SQLite
full-text search, with the keywords of each session; agents also keep facts per topic. Four tools,
served through the extension interface (yggdrasil src/ext.rs), all scope "self":

  search(query, limit, since_minutes)  find what was said, in any session, with where and when
                                       (roots="all": the brain also asks every other root)
  recent(minutes)                      what happened lately: every session that changed, its agent,
                                       status, headline and keywords
  remember(topic, fact, replaces)      keep a fact for later (a decision, a preference, a path); one on
                                       the subject of a current fact is refused unless it `replaces` it
  recall(topic)                        the facts kept for a topic, newest first, each with its #id;
                                       superseded and forgotten ones are not shown
  supersede(id, by)                    fact #id is out of date: fact #by replaces it
  forget(id)                           fact #id was wrong: it is not recalled any more
                                       (both keep the row, marked, for the record)

Run:   python3 librarian.py --root http://127.0.0.1:4101 --port 4310 --db librarian.db \
           [--artifacts DIR] [--poll 20] [--seed seed.json]
Root:  YGG_EXTENSIONS=librarian=http://127.0.0.1:4310   (YGG_EXT_TOKEN on both sides, optional)
Standard library only.
"""
import argparse
import html
import json
import os
import re
import sqlite3
import threading
import time
import urllib.request
from collections import Counter
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

TOKEN = os.environ.get("YGG_EXT_TOKEN", "")
STOP = set(
    """this that with from have will what when your there their about would could should which
    into than then them they been were also just like more some only over very here want need
    make made done does dont didnt cant wont yes okay sure please thanks thank reply answer
    session sessions user agent tool tools output file files text line lines dans pour avec
    cette sont mais plus fait faire nous vous elle read keep tell mode short write created""".split()
)

MANIFEST = {
    "name": "librarian",
    "description": "the root's memory: everything said in every session, what happened lately, and facts kept per topic",
    # joins every agent's shared prompt while the librarian is up (yggdrasil ext.rs)
    "prompt": "The user's past work lives here — what was said in every session (older and closed ones too), decisions and facts. Before saying you don't know or don't remember, look with librarian_search / librarian_recall; keep decisions and preferences the user states with librarian_remember.",
    "tools": [
        {"name": "search", "scope": "self",
         "description": "Full-text search over every session's messages, cards and the artifacts, ranked; each hit says which session, who said it and how long ago.",
         "parameters": {"type": "object", "properties": {
             "query": {"type": "string", "description": "words to look for"},
             "limit": {"type": "integer", "description": "max hits (default 8)"},
             "since_minutes": {"type": "integer", "description": "only what was said in the last N minutes"},
             # the brain handles it (ext.rs fan-out): the librarian never sees `roots`
             "roots": {"type": "string", "description": "\"all\" = also search the other roots in the tree"}},
             "required": ["query"]}},
        {"name": "recent", "scope": "self",
         "description": "What happened lately: every session that changed in the last N minutes with its agent, status, headline and keywords.",
         "parameters": {"type": "object", "properties": {
             "minutes": {"type": "integer", "description": "how far back (default 60)"}}}},
        {"name": "remember", "scope": "self",
         "description": "Keep a fact for later under a topic (a project name, a person, a preference): decisions, choices, paths, conventions. A fact on the subject of a current one (the same route item id, or nearly the same words) is refused and the older one shown: when yours corrects it, pass its #id in `replaces`.",
         "parameters": {"type": "object", "properties": {
             "topic": {"type": "string"}, "fact": {"type": "string"},
             "replaces": {"type": "array", "items": {"type": "integer"},
                          "description": "#ids of current facts this one corrects or restates: they are superseded by it"}},
             "required": ["topic", "fact"]}},
        {"name": "recall", "scope": "self",
         "description": "The facts kept for a topic (or containing the words), newest first, each with its #id. Facts superseded or forgotten are not shown.",
         "parameters": {"type": "object", "properties": {
             "topic": {"type": "string"}}, "required": ["topic"]}},
        {"name": "supersede", "scope": "self",
         "description": "A kept fact is out of date: fact `id` is replaced by the newer fact `by` (remember the new one first; both are #ids from recall). recall stops showing the old one.",
         "parameters": {"type": "object", "properties": {
             "id": {"type": "integer", "description": "the out-of-date fact's #id"},
             "by": {"type": "integer", "description": "the #id of the fact that replaces it"}}, "required": ["id", "by"]}},
        {"name": "forget", "scope": "self",
         "description": "A kept fact was wrong and nothing replaces it: recall stops showing fact `id` (kept, marked, for the record).",
         "parameters": {"type": "object", "properties": {
             "id": {"type": "integer", "description": "the wrong fact's #id"}}, "required": ["id"]}},
    ],
}


def now_ms():
    return int(time.time() * 1000)


def ago(ms):
    s = max(0, (now_ms() - int(ms or 0)) // 1000)
    for unit, n in (("d", 86400), ("h", 3600), ("m", 60)):
        if s >= n:
            return f"{s // n}{unit} ago"
    return f"{s}s ago"


def keywords(text, n=6):
    text = re.sub(r"\S*[/\\]\S*|\S+\.\w{1,4}\b", " ", text)  # paths and file names are not topics
    words = re.findall(r"[a-zà-ÿ][a-zà-ÿ0-9_-]{3,}", text.lower())
    return [w for w, _ in Counter(w for w in words if w not in STOP).most_common(n)]


def who_spoke(m):
    """Who wrote a stored message, as a search hit names it (RV, eval 12-08). The record's role said
    `user` for anything sent INTO a session, so MAIN's own "SLICE 1: GO. Build it." stored in the
    lead's record came back as `(user, …)` and MAIN quoted it to the owner as "your own message".
    A session's send carries `meta.from` (title, and root when it came from another one); a wake or
    an automation is `inbox`; the owner's own message carries the app's key, the voice modality or
    the owner mark; anything else is `no sender` — never `user`."""
    mi = m.get("info") or {}
    if mi.get("role") == "assistant":
        return "assistant"
    meta = mi.get("meta") or {}
    frm = meta.get("from")
    if isinstance(frm, dict) and (frm.get("title") or frm.get("session")):
        who = f'from "{frm.get("title") or frm.get("session")}"'
        return who + (f" on root {frm['root']}" if frm.get("root") else "")
    if meta.get("auto") or meta.get("internal") or meta.get("async"):
        return "inbox"
    if meta.get("key") or meta.get("person") == "owner" or mi.get("modality") == "voice":
        return "owner"
    return "no sender"


ROUTE_ID = re.compile(r"(?<![\w-])R\d{4}-\d+(?![\w-])", re.I)
FACT_FILLER = set(
    """the and are has had have was were been its his her our your you they them their this that these those with
    from into for but not all any can could would should will may might must does did done get got let who what
    which when where why how than then there here also only just more most some such each every other now off out
    over under about after before again still very too one two per via see say said since owner main session
    sessions route item items asked once never""".split()
)


def fact_words(text):
    return {w for w in re.findall(r"[a-z0-9à-ÿ]+", text.lower()) if len(w) >= 3 and w not in FACT_FILLER}


def same_subject(topic_a, fact_a, topic_b, fact_b):
    """Two facts on one subject: they name the same route item (R1224-32), or most of their words are the
    same (Jaccard ≥ 0.6 — #511 repeated #507 word for word, #321 restated #320 nine seconds later). A replay
    of the live 519 facts (12-25) finds six, all a repeat or a correction of the older one."""
    if {x.upper() for x in ROUTE_ID.findall(fact_a)} & {x.upper() for x in ROUTE_ID.findall(fact_b)}:
        return True
    a, b = fact_words(f"{topic_a} {fact_a}"), fact_words(f"{topic_b} {fact_b}")
    return bool(a and b) and len(a & b) / len(a | b) >= 0.6


class Library:
    def __init__(self, path):
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.lock = threading.Lock()
        self.failing = {}  # session id -> the error its messages answered last pass (said once)
        with self.lock:
            self.db.executescript("""
                CREATE VIRTUAL TABLE IF NOT EXISTS docs USING fts5(
                    body, title, key UNINDEXED, session UNINDEXED, kind UNINDEXED, ts UNINDEXED);
                CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, title TEXT, agent TEXT,
                    status TEXT, headline TEXT, updated INTEGER, keywords TEXT);
                CREATE TABLE IF NOT EXISTS seen(key TEXT PRIMARY KEY, mark INTEGER);
                CREATE TABLE IF NOT EXISTS facts(id INTEGER PRIMARY KEY, topic TEXT, fact TEXT,
                    ts INTEGER, session TEXT);
            """)
            # RM (eval 12-06): a fact can be replaced or withdrawn — `remember` only added rows, so
            # "NEVER run scripts" (facts 235, 239) still led recall after the owner's yes (241)
            cols = {r[1] for r in self.db.execute("PRAGMA table_info(facts)")}
            if "superseded_by" not in cols:
                self.db.execute("ALTER TABLE facts ADD COLUMN superseded_by INTEGER")
            if "forgotten" not in cols:
                self.db.execute("ALTER TABLE facts ADD COLUMN forgotten INTEGER")
            # RV (eval 12-08): rows indexed before who_spoke say `user` for every sender — index
            # every session again once (the next pass re-reads them)
            if self.db.execute("SELECT 1 FROM docs WHERE kind='user' LIMIT 1").fetchone():
                self.db.execute("DELETE FROM seen WHERE key LIKE 's:%'")
            self.db.commit()

    # ── indexing ──────────────────────────────────────────────────────────────────────────────
    def changed(self, key, mark):
        with self.lock:
            row = self.db.execute("SELECT mark FROM seen WHERE key=?", (key,)).fetchone()
        return not row or row[0] != mark

    def put_session(self, info, messages):
        sid, title = info["id"], info.get("title") or info["id"]
        card = info.get("card") or {}
        rows, words = [], []
        tools_seen = set()  # a tool call's subject is indexed once per session, not on every repeat
        for m in messages:
            mi = m.get("info") or {}
            parts = []
            for p in m.get("parts") or []:
                if p.get("type") == "text" and p.get("text"):
                    parts.append(p["text"])
                elif p.get("type") == "tool":
                    inp = (p.get("state") or {}).get("input") or {}
                    key = next((str(inp[k]) for k in ("title", "query", "command", "filePath", "path", "url", "brief") if inp.get(k)), "")
                    mark = (p.get("tool"), key[:300])
                    if mark in tools_seen:
                        continue  # 12-17: 1,500 repeats of one search made the session its own top hit
                    tools_seen.add(mark)
                    parts.append(f"[tool {p.get('tool')}] {key[:300]}")
            body = "\n".join(parts).strip()
            if body:
                rows.append((body, title, mi.get("id", ""), sid, who_spoke(m), int((mi.get("time") or {}).get("created") or 0)))
                words.append(body)
        cardtext = " · ".join(str(card[k]) for k in ("topic", "brief", "headline", "summary", "needs") if card.get(k))
        if cardtext:
            rows.append((cardtext, title, f"card:{sid}", sid, "card", int((info.get("time") or {}).get("updated") or 0)))
        updated = int((info.get("time") or {}).get("updated") or 0)
        with self.lock, self.db:
            self.db.execute("DELETE FROM docs WHERE session=?", (sid,))
            self.db.executemany("INSERT INTO docs(body,title,key,session,kind,ts) VALUES(?,?,?,?,?,?)", rows)
            self.db.execute("INSERT OR REPLACE INTO sessions VALUES(?,?,?,?,?,?,?)", (
                sid, title, info.get("agent") or "", card.get("status") or "", card.get("headline") or "",
                updated, ", ".join(keywords("\n".join(words)))))
            self.db.execute("INSERT OR REPLACE INTO seen VALUES(?,?)", (f"s:{sid}", updated))

    def settle_unlabelled(self):
        """After a full pass every session that could be read carries who_spoke labels; a `user` row
        left belongs to a session no longer listed or not readable — no message says who wrote it,
        so it says `no sender`. This ends the RV backfill: the next start finds no `user` row."""
        with self.lock, self.db:
            self.db.execute("UPDATE docs SET kind='no sender' WHERE kind='user'")

    def put_artifact(self, name, text, mtime):
        with self.lock, self.db:
            self.db.execute("DELETE FROM docs WHERE key=?", (f"artifact:{name}",))
            self.db.execute("INSERT INTO docs(body,title,key,session,kind,ts) VALUES(?,?,?,?,?,?)",
                            (text, name, f"artifact:{name}", "", "artifact", mtime))
            self.db.execute("INSERT OR REPLACE INTO seen VALUES(?,?)", (f"a:{name}", mtime))

    # ── the tools ────────────────────────────────────────────────────────────────────────────
    def search(self, query, limit=8, since_minutes=None, exclude_session=""):
        """`exclude_session`: the asking session — its own transcript is never a hit (12-17: it found
        its own earlier searches, ranked first, and read them as prior work on the topic)."""
        words = re.findall(r"\w+", query or "")
        if not words:
            return "say what to look for"
        since = now_ms() - int(since_minutes) * 60_000 if since_minutes else 0
        for joiner in (" AND ", " OR "):  # all the words first, then any of them
            q = joiner.join('"' + w.replace('"', "") + '"' for w in words)
            with self.lock:
                hits = self.db.execute(
                    "SELECT title, session, kind, ts, key, snippet(docs, 0, '[', ']', '…', 14) FROM docs "
                    "WHERE docs MATCH ? AND CAST(ts AS INTEGER) >= ? AND session != ? ORDER BY bm25(docs) LIMIT ?",
                    (q, since, exclude_session or "\0", max(1, min(int(limit or 8), 25)))).fetchall()
            if hits:
                break
        if not hits:
            return f"nothing found for {query!r}" + (f" in the last {since_minutes} minutes" if since_minutes else "")
        out = []
        for title, sid, kind, ts, key, snip in hits:
            snip = " ".join(snip.split())
            if kind == "artifact":
                out.append(f"- artifact {title} ({ago(ts)}): {snip} — [{title}](/api/artifact/{title})")
            else:
                out.append(f'- "{title}" ({kind}, {ago(ts)}, id={sid}): {snip}')
        return "\n".join(out)

    def recent(self, minutes=60):
        minutes = int(minutes or 60)
        with self.lock:
            rows = self.db.execute(
                "SELECT id, title, agent, status, headline, updated, keywords FROM sessions WHERE updated >= ? "
                "ORDER BY updated DESC LIMIT 40", (now_ms() - minutes * 60_000,)).fetchall()
            said = dict(self.db.execute(
                "SELECT session, count(*) FROM docs WHERE kind NOT IN ('card','artifact') AND CAST(ts AS INTEGER) >= ? "
                "GROUP BY session", (now_ms() - minutes * 60_000,)).fetchall())
        if not rows:
            return f"nothing changed in the last {minutes} minutes"
        out = [f"{len(rows)} session(s) changed in the last {minutes} minutes:"]
        for sid, title, agent, status, head, upd, kw in rows:
            out.append(f'- "{title}" [{agent or "?"}, {status or "idle"}, {ago(upd)}, {said.get(sid, 0)} message(s)] '
                       f'{head or ""}' + (f" — keywords: {kw}" if kw else "") + f" (id={sid})")
        return "\n".join(out)

    def remember(self, topic, fact, session="", replaces=None):
        """R1225-20 (12-24 07:51): #514 was kept 94 s after #512, same topic, and said the opposite (the deploy
        question "asked once" vs "never actually asked"); both stayed current. A fact on the subject of a current
        one — it names the same route item (R-id), or nearly repeats it (`same_subject`) — is refused, and the
        older fact is shown. `replaces` (#ids) says the new one corrects or restates them: it is kept and they
        are superseded in the same step."""
        topic, fact = (topic or "").strip(), (fact or "").strip()
        if not topic or not fact:
            return "need a topic and a fact"
        try:
            gone = sorted({int(x) for x in ([replaces] if isinstance(replaces, (int, str)) else (replaces or []))})
        except (TypeError, ValueError):
            return "replaces: the #ids of the facts this one corrects, e.g. [512]"
        with self.lock, self.db:
            for fid in gone:
                row = self._fact(fid)
                if not row:
                    return f"no fact #{fid} — recall shows the current #ids"
                if row[1] is not None or row[2] is not None:
                    return f"fact #{fid} is not current (superseded or forgotten) — nothing to replace"
            current = self.db.execute("SELECT id, topic, fact, ts FROM facts WHERE superseded_by IS NULL AND forgotten IS NULL").fetchall()
            clash = [r for r in current if r[0] not in gone and same_subject(topic, fact, r[1], r[2])]
            if clash:
                shown = "\n".join(f"- #{i} [{tp}] {f} ({ago(ts)})" for i, tp, f, ts in sorted(clash, key=lambda r: -r[3])[:3])
                ids = ", ".join(str(r[0]) for r in clash)
                return (f"not kept: a current fact already holds this subject —\n{shown}\n"
                        f"If yours corrects or restates it, remember it again with replaces: [{ids}] (the older one is "
                        "superseded); if they disagree and you do not know which is right, check before keeping either; "
                        "if it only repeats it, there is nothing to keep.")
            cur = self.db.execute("INSERT INTO facts(topic,fact,ts,session) VALUES(?,?,?,?)", (topic, fact, now_ms(), session))
            for fid in gone:
                self.db.execute("UPDATE facts SET superseded_by=? WHERE id=?", (cur.lastrowid, fid))
        return f"kept under {topic!r} as #{cur.lastrowid}" + (f"; supersedes #{', #'.join(map(str, gone))}" if gone else "")

    def recall(self, topic):
        t = f"%{(topic or '').strip()}%"
        with self.lock:
            rows = self.db.execute("SELECT id, topic, fact, ts FROM facts WHERE (topic LIKE ? OR fact LIKE ?) "
                                   "AND superseded_by IS NULL AND forgotten IS NULL ORDER BY ts DESC LIMIT 20", (t, t)).fetchall()
            hidden = self.db.execute("SELECT count(*) FROM facts WHERE (topic LIKE ? OR fact LIKE ?) "
                                     "AND (superseded_by IS NOT NULL OR forgotten IS NOT NULL)", (t, t)).fetchone()[0]
        note = f"\n({hidden} older fact(s) superseded or forgotten — not shown)" if hidden else ""
        if not rows:
            return f"no facts kept for {topic!r} — try search for what was said about it" + note
        return "\n".join(f"- #{i} [{tp}] {fact} ({ago(ts)})" for i, tp, fact, ts in rows) + note

    def _fact(self, fid):
        return self.db.execute("SELECT id, superseded_by, forgotten FROM facts WHERE id=?", (fid,)).fetchone()

    def active(self, ids):
        """Which of these #ids recall still shows, in order: `#514, #516` (the brain's own check, in no manifest)."""
        with self.lock:
            rows = [self._fact(int(i)) for i in ids or []]
        return ", ".join(f"#{r[0]}" for r in rows if r and r[1] is None and r[2] is None)

    def supersede(self, fid, by):
        try:
            fid, by = int(fid), int(by)
        except (TypeError, ValueError):
            return "need two fact #ids: id (out of date) and by (the newer one)"
        if fid == by:
            return "a fact cannot replace itself"
        with self.lock, self.db:
            old, new = self._fact(fid), self._fact(by)
            if not old:
                return f"no fact #{fid}"
            if not new:
                return f"no fact #{by} — remember the newer fact first, then supersede with its #id"
            if new[1] is not None or new[2] is not None:
                return f"fact #{by} is itself superseded or forgotten — pick the current one"
            self.db.execute("UPDATE facts SET superseded_by=? WHERE id=?", (by, fid))
        return f"#{fid} superseded by #{by}: recall shows #{by} only"

    def forget(self, fid):
        try:
            fid = int(fid)
        except (TypeError, ValueError):
            return "need the wrong fact's #id"
        with self.lock, self.db:
            if not self._fact(fid):
                return f"no fact #{fid}"
            self.db.execute("UPDATE facts SET forgotten=? WHERE id=?", (now_ms(), fid))
        return f"#{fid} forgotten: recall no longer shows it (kept, marked, for the record)"

    def seed(self, path):
        """Past memory for simulations: {"facts": [{topic, fact, days_ago}], "docs": [{title, body, days_ago}]}."""
        d = json.load(open(path))
        day = 86_400_000
        with self.lock, self.db:
            for f in d.get("facts", []):
                self.db.execute("INSERT INTO facts(topic,fact,ts,session) VALUES(?,?,?,?)",
                                (f["topic"], f["fact"], now_ms() - int(f.get("days_ago", 1) * day), "seed"))
            for i, x in enumerate(d.get("docs", [])):
                ts = now_ms() - int(x.get("days_ago", 1) * day)
                self.db.execute("INSERT INTO docs(body,title,key,session,kind,ts) VALUES(?,?,?,?,?,?)",
                                (x["body"], x["title"], f"seed:{i}", x.get("session", "seed"), x.get("kind", "assistant"), ts))


def fetch(url, timeout=15):
    with urllib.request.urlopen(url, timeout=timeout) as r:
        return json.load(r)


def index_once(lib, root, artifacts=None):
    """One pass: every session whose update mark moved, every artifact whose mtime moved. A session
    whose messages cannot be read (live 12-08: two joined-root proxies answer 502) is skipped, said
    once, and tried again next pass — it used to end the whole pass, every 20 s, for days."""
    n = 0
    for info in fetch(f"{root}/session"):
        sid = info["id"]
        mark = int((info.get("time") or {}).get("updated") or 0)
        if not lib.changed(f"s:{sid}", mark):
            continue
        try:
            lib.put_session(info, fetch(f"{root}/session/{sid}/message?internal=1", 30))
        except Exception as e:  # noqa: BLE001 — one session never stops the pass
            err = str(e)
            if lib.failing.get(sid) != err:
                print(f"skipped {sid} ({info.get('title') or '?'}): {err} — tried again each pass", flush=True)
            lib.failing[sid] = err
            continue
        if lib.failing.pop(sid, None) is not None:
            print(f"{sid} reads again: indexed", flush=True)
        n += 1
    lib.settle_unlabelled()
    if artifacts and os.path.isdir(artifacts):
        for name in os.listdir(artifacts):
            p = os.path.join(artifacts, name)
            if not name.lower().endswith((".md", ".txt", ".html", ".json", ".csv")) or not os.path.isfile(p):
                continue
            if os.path.getsize(p) > 1_000_000:
                continue
            mtime = int(os.path.getmtime(p) * 1000)
            if lib.changed(f"a:{name}", mtime):
                text = open(p, errors="ignore").read()
                if name.endswith(".html"):
                    text = html.unescape(re.sub(r"<[^>]+>", " ", re.sub(r"(?s)<(script|style).*?</\1>", " ", text)))
                lib.put_artifact(name, " ".join(text.split()), mtime)
                n += 1
    return n


def handler_for(lib):
    class H(BaseHTTPRequestHandler):
        def log_message(self, *a):  # quiet
            pass

        def send(self, code, body):
            b = json.dumps(body).encode()
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(b)))
            self.end_headers()
            self.wfile.write(b)

        def authorized(self):
            return not TOKEN or self.headers.get("x-ygg-ext") == TOKEN

        def do_GET(self):
            if not self.authorized():
                return self.send(401, {"error": "bad extension token"})
            if self.path == "/manifest":
                return self.send(200, MANIFEST)
            if self.path == "/health":
                with lib.lock:
                    n = lib.db.execute("SELECT count(*) FROM docs").fetchone()[0]
                return self.send(200, {"ok": True, "docs": n})
            self.send(404, {"error": "not found"})

        def do_POST(self):
            if not self.authorized():
                return self.send(401, {"error": "bad extension token"})
            m = re.fullmatch(r"/call/(\w+)", self.path)
            if not m:
                return self.send(404, {"error": "not found"})
            try:
                body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
                a = body.get("input") or {}
                tool = m.group(1)
                if tool == "search":
                    out = lib.search(a.get("query", ""), a.get("limit", 8), a.get("since_minutes"), body.get("session", ""))
                elif tool == "recent":
                    out = lib.recent(a.get("minutes", 60))
                elif tool == "remember":
                    out = lib.remember(a.get("topic", ""), a.get("fact", ""), body.get("session", ""), a.get("replaces"))
                elif tool == "recall":
                    out = lib.recall(a.get("topic", ""))
                elif tool == "supersede":
                    out = lib.supersede(a.get("id"), a.get("by"))
                elif tool == "forget":
                    out = lib.forget(a.get("id"))
                elif tool == "active":
                    out = lib.active(a.get("ids"))
                else:
                    return self.send(200, {"error": f"no tool {tool}"})
                self.send(200, {"output": out})
            except Exception as e:  # noqa: BLE001 — an extension answers, never crashes the call
                self.send(200, {"error": f"librarian: {e}"})
    return H


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--root", default=os.environ.get("LIB_ROOT", "http://127.0.0.1:4100"))
    ap.add_argument("--port", type=int, default=int(os.environ.get("LIB_PORT", "4310")))
    ap.add_argument("--db", default=os.environ.get("LIB_DB", "librarian.db"))
    ap.add_argument("--artifacts", default=os.environ.get("LIB_ARTIFACTS"))
    ap.add_argument("--poll", type=float, default=float(os.environ.get("LIB_POLL", "20")))
    ap.add_argument("--seed")
    a = ap.parse_args()
    lib = Library(a.db)
    if a.seed:
        lib.seed(a.seed)

    def loop():
        while True:
            try:
                n = index_once(lib, a.root.rstrip("/"), a.artifacts)
                if n:
                    print(f"indexed {n} change(s)", flush=True)
            except Exception as e:  # noqa: BLE001 — the root may be restarting
                print(f"index pass failed: {e}", flush=True)
            time.sleep(a.poll)

    threading.Thread(target=loop, daemon=True).start()
    print(f"librarian on :{a.port} for {a.root} (db {a.db})", flush=True)
    ThreadingHTTPServer(("127.0.0.1", a.port), handler_for(lib)).serve_forever()


if __name__ == "__main__":
    main()

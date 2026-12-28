"""The librarian against a fake root, through its real HTTP interface. `python3 test_librarian.py`."""
import json
import os
import tempfile
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import librarian

NOW = int(time.time() * 1000)
SESSIONS = [
    {"id": "ses_a", "title": "Inventory storage research", "agent": "research",
     "time": {"updated": NOW - 120_000}, "card": {"status": "done", "headline": "SQLite wins over a JSON file"}},
    {"id": "ses_b", "title": "Old lighthouse story", "agent": "build",
     "time": {"updated": NOW - 3 * 3_600_000}, "card": {"status": "done", "headline": "a story"}},
]
MESSAGES = {
    "ses_a": [
        {"info": {"id": "m1", "role": "user", "time": {"created": NOW - 300_000}}, "parts": [{"type": "text", "text": "sqlite or json for the inventory?"}]},
        {"info": {"id": "m2", "role": "assistant", "time": {"created": NOW - 120_000}}, "parts": [
            {"type": "tool", "tool": "webfetch", "state": {"input": {"url": "https://sqlite.org/whentouse.html"}}},
            {"type": "text", "text": "Use SQLite: transactions, concurrent readers, one file. The teal inventory needs it."}]},
    ],
    "ses_b": [{"info": {"id": "m3", "role": "assistant", "time": {"created": NOW - 3 * 3_600_000}}, "parts": [{"type": "text", "text": "The keeper lit the lamp."}]}],
}


class FakeRoot(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        path = self.path.split("?")[0]
        body = SESSIONS if path == "/session" else MESSAGES.get(path.split("/")[2], [])
        b = json.dumps(body).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)


def serve(handler):
    srv = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return f"http://127.0.0.1:{srv.server_address[1]}"


def call(base, tool, **inp):
    req = urllib.request.Request(f"{base}/call/{tool}", data=json.dumps({"input": inp, "session": "ses_x"}).encode(), method="POST")
    return json.load(urllib.request.urlopen(req))


def test_all():
    root = serve(FakeRoot)
    d = tempfile.mkdtemp()
    arts = os.path.join(d, "artifacts")
    os.mkdir(arts)
    open(os.path.join(arts, "report.md"), "w").write("# Review\nThe mutable default in add_item leaks tags.")
    seed = os.path.join(d, "seed.json")
    json.dump({"facts": [{"topic": "garden", "fact": "tomatoes go in the south bed", "days_ago": 6}]}, open(seed, "w"))
    lib = librarian.Library(os.path.join(d, "lib.db"))
    lib.seed(seed)
    assert librarian.index_once(lib, root, arts) == 3, "two sessions + one artifact"
    assert librarian.index_once(lib, root, arts) == 0, "nothing changed: nothing re-indexed"
    base = serve(librarian.handler_for(lib))

    man = json.load(urllib.request.urlopen(f"{base}/manifest"))
    assert [t["name"] for t in man["tools"]] == ["search", "recent", "remember", "recall", "supersede", "forget"]
    assert all(t["scope"] == "self" for t in man["tools"])
    assert "librarian_search" in man["prompt"], "tells agents when to reach for it"
    roots = man["tools"][0]["parameters"]["properties"]["roots"]
    assert roots["type"] == "string" and '"all"' in roots["description"], "the brain fans roots=all out"

    out = call(base, "search", query="teal inventory")["output"]
    assert '"Inventory storage research"' in out and "[teal]" in out, out
    assert "nothing found" in call(base, "search", query="lighthouse lamp", since_minutes=30)["output"]
    assert "keeper" in call(base, "search", query="lamp")["output"]
    art = call(base, "search", query="mutable default")["output"]
    assert "/api/artifact/report.md" in art, art

    rec = call(base, "recent", minutes=10)["output"]
    assert "1 session(s)" in rec and "SQLite wins" in rec and "keywords:" in rec and "lighthouse" not in rec.lower(), rec

    assert "kept under 'inventory' as #" in call(base, "remember", topic="inventory", fact="db is sqlite, decided 11-13")["output"]
    assert "db is sqlite" in call(base, "recall", topic="inventory")["output"]
    assert "south bed" in call(base, "recall", topic="garden")["output"], "seeded past memory"
    assert "no facts" in call(base, "recall", topic="nothing-here")["output"]
    assert "error" in call(base, "nope")


def fact_id(out):
    return int(out.rsplit("#", 1)[1])


def test_supersede_and_forget():
    """RM (eval 12-06): "NEVER run scripts" (facts 235, 239) still led recall("artifact-platform")
    after the owner's yes was kept as 241 under another topic — remember only added rows. A fact
    is superseded by a newer one, or forgotten; recall hides both, says so, and shows #ids."""
    d = tempfile.mkdtemp()
    lib = librarian.Library(os.path.join(d, "lib.db"))
    base = serve(librarian.handler_for(lib))
    never = fact_id(call(base, "remember", topic="artifact-platform", fact="Platform decision: artifacts NEVER run scripts")["output"])
    cannot = fact_id(call(base, "remember", topic="artifact-sandbox", fact="ARTIFACTS CANNOT RUN SCRIPTS")["output"])
    time.sleep(0.01)
    yes = fact_id(call(base, "remember", topic="artifact-platform", fact="superseded 12-05 16:25: .live.html sealed sandbox runs scripts (owner yes)")["output"])
    out = call(base, "recall", topic="artifact-platform")["output"]
    assert out.splitlines()[0].startswith(f"- #{yes} ") and f"#{never} " in out, out
    assert f"#{never} superseded by #{yes}" in call(base, "supersede", id=never, by=yes)["output"]
    out = call(base, "recall", topic="artifact-platform")["output"]
    assert "NEVER" not in out and "sealed sandbox runs scripts" in out and "1 older fact(s) superseded or forgotten" in out, out
    assert "forgotten" in call(base, "forget", id=cannot)["output"]
    out = call(base, "recall", topic="artifact-sandbox")["output"]
    assert "CANNOT" not in out and out.startswith("no facts kept") and "1 older fact(s)" in out, out
    # the rows stay, marked, for the record
    with lib.lock:
        rows = dict((i, (b, f)) for i, b, f in lib.db.execute("SELECT id, superseded_by, forgotten FROM facts"))
    assert rows[never][0] == yes and rows[cannot][1] and rows[yes] == (None, None), rows
    # refusals: unknown ids, itself, a replaced fact as the replacement, bad input
    assert "no fact #999" in call(base, "supersede", id=999, by=yes)["output"]
    assert "remember the newer fact first" in call(base, "supersede", id=yes, by=999)["output"]
    assert "cannot replace itself" in call(base, "supersede", id=yes, by=yes)["output"]
    assert "itself superseded" in call(base, "supersede", id=yes, by=never)["output"]
    assert "need two fact #ids" in call(base, "supersede", id="x")["output"]
    assert "no fact #999" in call(base, "forget", id=999)["output"]


def test_an_older_database_gains_the_columns():
    """A librarian.db from before RM (the live one): opened again, its facts recall as before."""
    import sqlite3
    d = tempfile.mkdtemp()
    path = os.path.join(d, "old.db")
    db = sqlite3.connect(path)
    db.execute("CREATE TABLE facts(id INTEGER PRIMARY KEY, topic TEXT, fact TEXT, ts INTEGER, session TEXT)")
    db.execute("INSERT INTO facts(topic,fact,ts,session) VALUES('garden','tomatoes go south',?,'')", (NOW,))
    db.commit()
    db.close()
    lib = librarian.Library(path)
    assert lib.recall("garden").startswith("- #1 [garden] tomatoes go south"), lib.recall("garden")
    lib2 = librarian.Library(path)  # twice: the migration runs once
    assert "superseded by #2" in lib2.supersede(1, int(lib2.remember("garden", "tomatoes go north now").rsplit("#", 1)[1]))


LEAD = {"id": "ses_lead", "title": "Voice cursor lead", "agent": "lead", "time": {"updated": NOW - 60_000}, "card": {"status": "working"}}
LEAD_MESSAGES = [
    # #4905: MAIN's own send, stored in the lead's record as a `user` message with its sender
    {"info": {"id": "l1", "role": "user", "time": {"created": NOW - 600_000},
              "meta": {"from": {"session": "ses_main", "title": "[MAIN]"}, "origin": "ses_main"}},
     "parts": [{"type": "text", "text": "SLICE 1: GO. Build it. The owner's direction: cursor emotions and states."}]},
    {"info": {"id": "l2", "role": "assistant", "time": {"created": NOW - 590_000}}, "parts": [{"type": "text", "text": "Slice 1, go? I suggest yes — the cursor build starts."}]},
    {"info": {"id": "l3", "role": "user", "time": {"created": NOW - 500_000}, "meta": {"key": "k_owner"}},
     "parts": [{"type": "text", "text": "the cursor storyboard qont work, emotion is a plan"}]},
    {"info": {"id": "l4", "role": "user", "time": {"created": NOW - 400_000}, "meta": {"auto": True, "internal": True}},
     "parts": [{"type": "text", "text": "[inbox] Your sub-sessions reported: cursor frames done"}]},
    {"info": {"id": "l5", "role": "user", "time": {"created": NOW - 300_000}},
     "parts": [{"type": "text", "text": "night guard nudge: cursor lane quiet for 40 min"}]},
    {"info": {"id": "l6", "role": "user", "time": {"created": NOW - 200_000}, "modality": "voice"},
     "parts": [{"type": "text", "text": "cursor looks good on the phone"}]},
    {"info": {"id": "l7", "role": "user", "time": {"created": NOW - 100_000},
              "meta": {"from": {"session": "ses_m2", "title": "[MAIN]", "root": "hub"}}},
     "parts": [{"type": "text", "text": "hub asks: cursor build id?"}]},
]


class LeadRoot(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        body = [LEAD] if self.path.split("?")[0] == "/session" else LEAD_MESSAGES
        b = json.dumps(body).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)


def test_who_spoke_is_never_user():
    """RV (eval 12-08): MAIN's "SLICE 1: GO" in the lead's record came back from search as
    `"Voice cursor lead" (user, …)`, and MAIN told the owner it was "your own message"."""
    d = tempfile.mkdtemp()
    lib = librarian.Library(os.path.join(d, "lib.db"))
    assert librarian.index_once(lib, serve(LeadRoot)) == 1
    base = serve(librarian.handler_for(lib))
    hit = call(base, "search", query="SLICE GO Build")["output"]
    assert '"Voice cursor lead" (from "[MAIN]", ' in hit and "(user," not in hit, hit
    for query, who in [("suggest yes", "assistant"), ("storyboard qont", "owner"), ("frames done", "inbox"),
                       ("night guard nudge", "no sender"), ("looks good on the phone", "owner"),
                       ("cursor build id", 'from "[MAIN]" on root hub')]:
        out = call(base, "search", query=query)["output"]
        assert f'"Voice cursor lead" ({who}, ' in out, (query, out)
    with lib.lock:
        kinds = {k for (k,) in lib.db.execute("SELECT kind FROM docs")}
    assert "user" not in kinds, kinds
    rec = call(base, "recent", minutes=60)["output"]
    assert "7 message(s)" in rec, rec


def test_rows_labelled_user_are_indexed_again():
    """The live db holds rows labelled `user`: opening it once makes every session re-index."""
    d = tempfile.mkdtemp()
    path = os.path.join(d, "lib.db")
    lib = librarian.Library(path)
    with lib.lock, lib.db:
        lib.db.execute("INSERT INTO docs(body,title,key,session,kind,ts) VALUES('SLICE 1: GO','Voice cursor lead','l1','ses_lead','user',1)")
        lib.db.execute("INSERT INTO seen VALUES('s:ses_lead', ?)", (LEAD["time"]["updated"],))
        lib.db.execute("INSERT INTO seen VALUES('a:report.md', 5)")
    assert not lib.changed("s:ses_lead", LEAD["time"]["updated"])
    lib = librarian.Library(path)
    assert lib.changed("s:ses_lead", LEAD["time"]["updated"]) and not lib.changed("a:report.md", 5)
    assert librarian.index_once(lib, serve(LeadRoot)) == 1
    out = lib.search("SLICE GO")
    assert "(from \"[MAIN]\", " in out and "(user," not in out, out
    librarian.Library(path)  # no `user` row left: nothing is re-indexed again
    assert not librarian.Library(path).changed("s:ses_lead", LEAD["time"]["updated"])


DEAD = {"id": "ses_dead", "title": "[MAIN] mac-studio", "agent": "coordinator", "time": {"updated": NOW - 30_000}, "card": {}}
GONE_ROWS = [("an old send into a session that was deleted", "Deleted lead", "g1", "ses_gone", "user", 1)]


class HalfDeadRoot(BaseHTTPRequestHandler):
    """Live 12-08: two joined-root proxies (a revoked Mac, a Pi) answer 502 for their messages."""
    def log_message(self, *a):
        pass

    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/session/ses_dead/message":
            self.send_response(502)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        body = [LEAD, DEAD, SESSIONS[0]] if path == "/session" else (LEAD_MESSAGES if "ses_lead" in path else MESSAGES.get(path.split("/")[2], []))
        b = json.dumps(body).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)


def test_one_dead_session_never_stops_the_pass():
    """Live 12-08 (integrator): index_once raised on the first session whose messages answer 502, so
    every pass since ended there — 13,635 'index pass failed' lines, 30 of 440 sessions re-indexed
    after the RV backfill, search still said `(user, …)`. A failing session is skipped (and said
    once), the rest are indexed, the dead one is tried again on the next pass."""
    d = tempfile.mkdtemp()
    lib = librarian.Library(os.path.join(d, "lib.db"))
    root = serve(HalfDeadRoot)
    assert librarian.index_once(lib, root) == 2, "the two live sessions after the dead one are indexed"
    assert '(from "[MAIN]", ' in lib.search("SLICE GO Build"), "the lead listed before the dead one"
    assert '"Inventory storage research"' in lib.search("teal inventory"), "the session listed after the dead one"
    assert lib.changed("s:ses_dead", DEAD["time"]["updated"]), "the dead one is not marked: tried again next pass"
    assert librarian.index_once(lib, root) == 0, "nothing new; the dead one fails again, quietly"
    assert lib.failing == {"ses_dead": "HTTP Error 502: Bad Gateway"}, lib.failing


def test_rows_of_sessions_no_longer_listed_lose_the_user_label():
    """The RV backfill ends: rows labelled `user` that no message can relabel (a deleted session, a
    dead proxy) become `no sender` after a full pass, so a restart does not re-index everything again."""
    d = tempfile.mkdtemp()
    path = os.path.join(d, "lib.db")
    lib = librarian.Library(path)
    with lib.lock, lib.db:
        lib.db.executemany("INSERT INTO docs(body,title,key,session,kind,ts) VALUES(?,?,?,?,?,?)", GONE_ROWS)
        lib.db.execute("INSERT INTO docs(body,title,key,session,kind,ts) VALUES('old words in the dead proxy','[MAIN] mac-studio','d1','ses_dead','user',2)")
    lib = librarian.Library(path)  # `user` rows: every session is indexed again
    librarian.index_once(lib, serve(HalfDeadRoot))
    with lib.lock:
        kinds = dict(lib.db.execute("SELECT key, kind FROM docs WHERE key IN ('g1','d1')").fetchall())
    assert kinds == {"g1": "no sender", "d1": "no sender"}, kinds
    assert "(no sender, " in lib.search("deleted send") and "(user," not in lib.search("deleted send")
    lib2 = librarian.Library(path)
    assert not lib2.changed("s:ses_lead", LEAD["time"]["updated"]), "no `user` row left: a restart re-indexes nothing"


if __name__ == "__main__":
    test_all()
    test_supersede_and_forget()
    test_an_older_database_gains_the_columns()
    test_who_spoke_is_never_user()
    test_rows_labelled_user_are_indexed_again()
    test_one_dead_session_never_stops_the_pass()
    test_rows_of_sessions_no_longer_listed_lose_the_user_label()
    print("ok: librarian")


def test_a_session_never_finds_its_own_transcript_and_a_repeated_call_is_indexed_once():
    """12-17: 1,500 `librarian_search "Vultr"` calls were each indexed as `[tool librarian_search] Vultr`;
    the session's doc became the top hit for its own query and every search returned the echo."""
    sessions = [
        {"id": "ses_r", "title": "VPS research", "agent": "research", "time": {"updated": NOW - 60_000}, "card": {}},
        {"id": "ses_o", "title": "Other work", "agent": "build", "time": {"updated": NOW - 90_000}, "card": {}},
    ]
    repeats = [{"type": "tool", "tool": "librarian_search", "state": {"input": {"query": "Vultr"}}} for _ in range(50)]
    messages = {
        "ses_r": [{"info": {"id": "r1", "role": "assistant", "time": {"created": NOW - 60_000}}, "parts": repeats}],
        "ses_o": [{"info": {"id": "o1", "role": "assistant", "time": {"created": NOW - 90_000}},
                   "parts": [{"type": "text", "text": "Vultr has a cloud-init API we used for the server."}]}],
    }

    class Root(FakeRoot):
        def do_GET(self):
            path = self.path.split("?")[0]
            b = json.dumps(sessions if path == "/session" else messages.get(path.split("/")[2], [])).encode()
            self.send_response(200)
            self.send_header("Content-Length", str(len(b)))
            self.end_headers()
            self.wfile.write(b)

    root = serve(Root)
    d = tempfile.mkdtemp()
    lib = librarian.Library(os.path.join(d, "lib.db"))
    librarian.index_once(lib, root, os.path.join(d, "none"))
    base = serve(librarian.handler_for(lib))

    def ask(session, query="Vultr"):
        req = urllib.request.Request(f"{base}/call/search", data=json.dumps({"input": {"query": query}, "session": session}).encode(), method="POST")
        return json.load(urllib.request.urlopen(req))["output"]

    own = ask("ses_r")
    assert "VPS research" not in own, own          # its own transcript is not a hit
    assert "Other work" in own and "cloud-init" in own, own
    other = ask("ses_o")
    assert "VPS research" in other, other           # another session still finds it
    with lib.lock:
        body = lib.db.execute("SELECT body FROM docs WHERE session='ses_r'").fetchone()[0]
    assert body.count("[tool librarian_search]") == 1, body  # indexed once, not 50 times
    assert "nothing found" in ask("ses_o", "zzzunknown")
    assert "VPS research" in ask("", "Vultr"), "no caller id: nothing is left out"


F512 = ("R1223-21 (deploy needs a second owner yes or ships on the build go) was marked \"asked\" on a loose word match "
        "and never actually asked; never answer it for the owner — ask him plainly. R1224-32: early-start speech waits for "
        "the owner's own words (asked 12-24 01:40 and 07:00, no answer yet); the 01:33 \"owner's build go\" was MAIN's own words, not his.")
F514 = ("R1224-21 (a deploy of new work the owner already said yes to — does it need a second yes, or ship on his build go?) "
        "was asked once, 12-23 07:46 on a loose word match; never answer it for the owner. R1224-32: early-start speech waits "
        "for the owner's own words (put 12-24 01:40 and 07:00, no answer yet); the 01:33 \"owner's build go\" was MAIN's words, not his.")


def test_a_fact_on_the_subject_of_a_kept_one_is_refused_and_shows_it():
    """R1225-20 (12-24 07:51): MAIN kept #514 94 s after #512 under the same topic. #514 says the deploy question
    was "asked once" (and names it R1224-21); #512 says it was never asked. Both stayed current, so recall gave
    both readings. A fact that names an item a current fact already names (its R-id), or nearly repeats one,
    is refused with the older fact shown. `replaces` says the new one corrects it: kept, the older superseded."""
    d = tempfile.mkdtemp()
    lib = librarian.Library(os.path.join(d, "lib.db"))
    base = serve(librarian.handler_for(lib))
    topic = "coordinator rules 2026-12-24"
    first = fact_id(call(base, "remember", topic=topic, fact=F512)["output"])
    out = call(base, "remember", topic=topic, fact=F514)["output"]
    assert not out.startswith("kept under"), out
    assert f"#{first}" in out and "R1224-32" in out and "never actually asked" in out, "the older fact, shown: " + out
    assert "replaces" in out, "says how to correct it: " + out
    with lib.lock:
        assert lib.db.execute("SELECT count(*) FROM facts").fetchone()[0] == 1, "nothing stored"
    # the same fact twice (#507 / #511, 12-23) is refused too
    dup = "R1223-28: the skins merge question was put to the owner 12-22 13:46; never ask again until he writes about it."
    one = fact_id(call(base, "remember", topic="asks", fact=dup)["output"])
    again = call(base, "remember", topic="asks 12-23", fact=dup)["output"]
    assert not again.startswith("kept under") and f"#{one}" in again, again
    # near the same words with no id (12-11 #320 / #321)
    a = "the role page model field opens a huge native dropdown, unusable on a phone; the searchable idiom exists only in session settings"
    fact_id(call(base, "remember", topic="settings-storyboard", fact=a)["output"])
    b = "settings storyboard: the role page model field opens a huge native dropdown — unusable on a phone; the searchable idiom exists only in session settings"
    assert not call(base, "remember", topic="settings-storyboard", fact=b)["output"].startswith("kept under")
    # a fact on another subject is kept as before
    assert call(base, "remember", topic=topic, fact="R1224-34: hub brain.env was NOT restored from .bak on 12-22.")["output"].startswith("kept under")
    assert call(base, "remember", topic="garden", fact="tomatoes go in the south bed")["output"].startswith("kept under")
    # `replaces`: the correction is kept and the older one superseded in the same step
    out = call(base, "remember", topic=topic, fact=F514, replaces=[first])["output"]
    assert out.startswith("kept under") and f"supersedes #{first}" in out, out
    newer = fact_id(out.split(";")[0])
    rec = call(base, "recall", topic=topic)["output"]
    assert "never actually asked" not in rec and "asked once" in rec, rec
    with lib.lock:
        assert lib.db.execute("SELECT superseded_by FROM facts WHERE id=?", (first,)).fetchone()[0] == newer
    # `replaces` must name every current fact it overlaps; a wrong or retired id is refused
    assert "no fact #999" in call(base, "remember", topic=topic, fact="R1230-1: x y z", replaces=[999])["output"]
    assert "not current" in call(base, "remember", topic=topic, fact="R1230-1: x y z", replaces=[first])["output"]
    man = json.load(urllib.request.urlopen(f"{base}/manifest"))
    rem = next(t for t in man["tools"] if t["name"] == "remember")
    assert rem["parameters"]["properties"]["replaces"]["type"] == "array"


def test_active_says_which_facts_recall_still_shows():
    """R1228-13: the brain asks before it lets a "retire fact #514" item go. An internal call: agents are not offered it."""
    d = tempfile.mkdtemp()
    lib = librarian.Library(os.path.join(d, "lib.db"))
    base = serve(librarian.handler_for(lib))
    ids = [fact_id(call(base, "remember", topic=t, fact=f)["output"]) for t, f in (("ports", "the brain listens on 4101"), ("cats", "Rex sleeps at noon"), ("trains", "the 7:12 is late"))]
    assert call(base, "active", ids=ids + [999])["output"] == ", ".join(f"#{i}" for i in ids)
    call(base, "forget", id=ids[0])
    call(base, "supersede", id=ids[1], by=ids[2])
    assert call(base, "active", ids=ids)["output"] == f"#{ids[2]}"
    assert call(base, "active", ids=ids[:2])["output"] == "" and call(base, "active")["output"] == ""
    assert all(t["name"] != "active" for t in librarian.MANIFEST["tools"])

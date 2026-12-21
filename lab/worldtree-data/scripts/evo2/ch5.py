"""Chapter 5 — fields: research-level test records (Epoch), Erdős problems (repo YAML + the repo's AI wiki), AI-designed drugs in trials (ClinicalTrials.gov)."""
import datetime as dt
import re
import urllib.parse

from . import common as C
from . import epoch as E

YAML_URL = "https://raw.githubusercontent.com/teorth/erdosproblems/main/data/problems.yaml"
WIKI_URL = "https://raw.githubusercontent.com/wiki/teorth/erdosproblems/AI-contributions-to-Erd%C5%91s-problems.md"
SOLVED = {"proved", "disproved", "solved"}
MON = {m: i for i, m in enumerate("Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(), 1)}


def parse_problems(text):
    """the YAML is regular enough for a line parser (no yaml module in the stdlib): number, status, informal status and dates."""
    out = []
    for b in re.split(r"\n(?=- number:)", text):
        n = re.match(r'\s*- number: "?(\d+)', b)
        if not n:
            continue

        def st(key):
            m = re.search(r'\n  %s:\n    state: "([^"]*)"(?:\n    last_update: "([^"]*)")?' % key, b)
            return (m.group(1), m.group(2)) if m else (None, None)
        s, i = st("status"), st("informal_status")
        out.append({"n": int(n.group(1)), "state": s[0], "date": s[1], "informal": i[0], "informal_date": i[1]})
    return out


def base_state(s):
    return (s or "").replace(" (Lean)", "").strip()


def fetch_erdos(ctx):
    probs = parse_problems(C.http(YAML_URL, timeout=90).decode("utf-8", "replace"))
    if len(probs) < 500:
        raise ValueError(f"erdosproblems: only {len(probs)} problems parsed")
    by_state, solved = {}, {}
    for p in probs:
        b = base_state(p["state"])
        by_state[b] = by_state.get(b, 0) + 1
        if b in SOLVED:
            d = (p["informal_date"] if base_state(p["informal"]) in SOLVED and p["informal_date"] else p["date"]) or ""
            solved[str(p["n"])] = d[:7]
    return {"total": len(probs), "by_state": by_state, "solved_month": solved}


def parse_wiki(text):
    """first line = the wiki's own freshness note; the rows of section 1 (primary contributions) whose outcome is a full solution."""
    first = text.strip().splitlines()[0].strip("* ") if text.strip() else ""
    sec = re.split(r"\n## 2\.", text.split("\n## 1.", 1)[-1])[0] if "\n## 1." in text else ""
    best = {}
    for m in re.finditer(r"^\| \[\[(\d+)\]\]\([^)]*\) \| ([^|]*) \| (\d{1,2}) (\w{3})\w*, (\d{4}) \| 🟢 Full solution", sec, flags=re.M):
        d = dt.date(int(m.group(5)), MON[m.group(4)], int(m.group(3))).isoformat()
        n = m.group(1)
        if n not in best or d < best[n]:
            best[n] = d
    return {"note": first, "full_first": best}


def fetch_erdos_wiki(ctx):
    d = parse_wiki(C.http(WIKI_URL, timeout=60).decode("utf-8", "replace"))
    if not d["full_first"]:
        raise ValueError("erdos AI wiki: no full-solution rows parsed")
    return d


def ct_url(term, fields, size=50, total=False):
    q = {"query.term": term, "pageSize": size, "fields": fields}
    if total:
        q["countTotal"] = "true"
    return "https://clinicaltrials.gov/api/v2/studies?" + urllib.parse.urlencode(q)


def fetch_ctgov(ctx):
    mols = C.handkept()["c5_ai_drugs"]["molecules"]
    out = {"trials": [], "search_total": None}
    d = C.http_json(ct_url('"artificial intelligence"', "NCTId", 1, True))
    out["search_total"] = d.get("totalCount")
    for m in mols:
        d = C.http_json(ct_url(" OR ".join(m["terms"]), "NCTId,BriefTitle,Phase,OverallStatus,StartDate,LeadSponsorName"))
        for s in d.get("studies", []):
            p = s["protocolSection"]
            out["trials"].append({"molecule": m["molecule"], "nct": p["identificationModule"]["nctId"], "title": p["identificationModule"].get("briefTitle", ""),
                                  "phase": "/".join(p.get("designModule", {}).get("phases", [])), "status": p.get("statusModule", {}).get("overallStatus", ""),
                                  "start": p.get("statusModule", {}).get("startDateStruct", {}).get("date", ""),
                                  "sponsor": p.get("sponsorCollaboratorsModule", {}).get("leadSponsor", {}).get("name", "")})
        C.sleep(1)
    return out


SOURCES = (("erdos_yaml", 7, fetch_erdos), ("erdos_wiki", 28, fetch_erdos_wiki), ("ctgov_ai", 7, fetch_ctgov))


def b_tests(ctx):
    d = ctx.data("epoch_bench")
    if not d:
        return None
    tests = {k: {"label": E.TESTS[k][3], "series": [{"p": x["p"], "v": round(x["v"], 2), "model": x["model"]} for x in E.records(d[k])]} for k in E.TESTS if k != "metr" and d.get(k)}
    m4 = tests["math_t4"]["series"]
    z = None
    if m4:
        hit = next((x for x in m4 if x["v"] >= 99.99), None)
        if hit:
            z = round((dt.date.fromisoformat(hit["p"]) - dt.date.fromisoformat(m4[0]["p"])).days / 30.44)
    last = max(t["series"][-1]["p"] for t in tests.values())
    return C.env(ctx, ["epoch_bench"], "measured", "best score on research-level tests", "percent of the test solved", "record",
                 C.src("Epoch AI · benchmark data", "https://epoch.ai/data/benchmark_data.zip", "CC BY 4.0"),
                 "What AI can do on a test, not what it does in the field.", last, record=True, tests=tests,
                 now={k: t["series"][-1]["v"] for k, t in tests.items()}, zero_to_100_months=z)


def b_erdos(ctx):
    d = ctx.data("erdos_yaml")
    if not d:
        return None
    base_m = "2025-08"  # the repo's first big import: everything solved before it is dated here
    sm = d["solved_month"]
    cumulative = [{"p": mo, "v": sum(1 for v in sm.values() if v and v <= mo)} for mo in sorted({v for v in sm.values() if v and v >= base_m})]
    if cumulative:
        cumulative[0]["baseline"] = True
    ai, w = None, ctx.data("erdos_wiki")
    if w:
        fm = {}
        for n, day in w["full_first"].items():
            fm.setdefault(day[:7], []).append(n)
        acc, rows = 0, []
        for mo in sorted(fm):
            acc += len(fm[mo])
            rows.append({"p": mo, "v": acc})
        ai = {"full_solutions": rows, "n": acc, "label": "solved by AI alone, as the repo's AI wiki lists them", "stopped": "2026-06-30", "note": w["note"], "wiki": "https://github.com/teorth/erdosproblems/wiki/AI-contributions-to-Erd%C5%91s-problems"}
    return C.env(ctx, ["erdos_yaml"], "measured", "Erdős problems solved, cumulative by the month the repo recorded it", "problems whose status is proved, disproved or solved", "month",
                 C.src("teorth/erdosproblems", "https://github.com/teorth/erdosproblems", "see the repo's licence"),
                 "Dated by when the repo last recorded the status, not when it was solved; earlier solves sit in the first point. AI credit comes from the repo's AI wiki, which stopped on 30 June 2026.", cumulative[-1]["p"] if cumulative else None,
                 cumulative=cumulative, series_label="marked solved, by month recorded", total_problems=d["total"], solved=sum(d["by_state"].get(k, 0) for k in SOLVED), by_state=d["by_state"], ai=ai)


def b_drugs(ctx):
    d = ctx.data("ctgov_ai")
    if not d:
        return None
    h = C.handkept()["c5_ai_drugs"]
    trials = [dict(t, url="https://clinicaltrials.gov/study/" + t["nct"], listed_by="hand-kept") for t in d["trials"]]
    return C.env(ctx, ["ctgov_ai"], "measured", "AI-designed drugs in trials", "registered trials of molecules on the hand-kept list", "event",
                 C.src("ClinicalTrials.gov API v2", "https://clinicaltrials.gov/data-api/api", "public domain"),
                 "A search for “artificial intelligence” returns mostly AI as a device. The list of molecules is kept by hand; the trial records come from the registry.",
                 max([t["start"] for t in trials if t["start"]] or [None], key=lambda x: x or ""),
                 molecules=[{k: m[k] for k in ("molecule", "company", "claim", "claim_url", "claim_date")} for m in h["molecules"]], trials=trials,
                 n_molecules=len(h["molecules"]), n_trials=len(trials), furthest_phase=max((t["phase"] for t in trials), default=None),
                 search_total=d["search_total"], search_note="the search “artificial intelligence” returns mostly AI as a device", list_note=h["note"])


def blocks(ctx):
    return {"c5_research_tests": b_tests(ctx), "c5_erdos": b_erdos(ctx), "c5_ai_drugs": b_drugs(ctx)}

#!/usr/bin/env python3
"""out/evolution.json — the data behind the AI EVOLUTION tab's "any scale" lines, models lines and the global chart
(owner 12-16: lines like the commits line, a changeable x-axis years → months → weeks → days, models as lines, one global view).

Years + months come from the series this pipeline already builds (series/*.csv). Weeks (last 26 complete ISO weeks) and days
(last 30 complete UTC days) are fetched here, keyless, with the same queries as the month counts:
  commits  GET api.github.com/search/commits?q=repo:A repo:B … committer-date:D1..D2  → total_count (the page's 12 repos, one OR query)
  papers   GET export.arxiv.org/api/query?search_query=cat:cs.AI AND submittedDate:[D10000 TO D22359]&max_results=1 → totalResults
Finished periods are cached in state/evolution-cache.json; a period that ended in the last 7 days (days) or 14 days (weeks) is
fetched again each night (late commits, arXiv announce lag). Per-night caps keep the keyless budgets; what's left waits a night.
Models: Epoch AI notable_ai_models.csv, the newest raw snapshot this pipeline stored (no extra request).
Fields (owner 12-17, chart D + the global view): papers a year per field from OpenAlex (6 keyless group_by calls a night:
  GET api.openalex.org/works?filter=primary_topic.field.id:F&group_by=publication_year; fields 17 26 31 13 16, subfield 1702 AI).
  The running year is held back, and so is any year where every field jumps > 25 % at once (a catalogue change, not science);
  a one-year spike in one field (> 1.6x both neighbours) is flagged, never smoothed. Close scales (months since 2019, weeks, days)
  come from arXiv (cat:cs.* · cat:math.* · the physics archives) and PubMed (all[sb], Entrez date, labelled biomedicine);
  AI is the papers series above; chemistry has no open daily count, so it stays yearly only (no line, never zeros).
Patents (owner 12-17: "all patents together and split by fields … the ones from medicine separated"): OECD patent statistics,
  keyless SDMX (2 calls a night): sdmx.oecd.org/public/rest/data/OECD.STI.PIE,DSD_PATENTS@DF_PATENTS_WIPO (35 WIPO technology
  fields, fractional counts that add up to the total) + @DF_PATENTS (the OECD AI domain, which overlaps the fields). Two scopes:
  world = PCT international applications by application year; US = USPTO grants by grant year. Medicine = WIPO fields 13 medical
  technology + 16 pharmaceuticals, pulled out of instruments and chemistry. Yearly only: no open source counts patents by field
  by month (USPTO's own API needs a key). The last good answer is cached; a failed night keeps it.
The v2 blocks (scripts/evolution_v2.py + scripts/evo2/, docs/evolution-v2-contract.md) are added as new top-level keys c1_… c7_… and `v2`.
Run after `wt run` (series built), before publish.sh. Never fails the nightly: errors print and leave the previous file."""
import csv
import datetime as dt
import json
import re
import sys
import time
import urllib.parse
import urllib.request
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from wt.github import REPOS  # noqa: E402  the page's 12 repos, one source of truth

UA = "worldtree-data/0.1 (+https://veraldar.org)"
CACHE = ROOT / "state" / "evolution-cache.json"
OUT = ROOT / "out" / "evolution.json"
GH_CAP, AX_CAP = 45, 70           # requests a night (keyless search: 10/min; arXiv asks for 3 s between calls)
GH_GAP, AX_GAP = 6.5, 3.5
N_WEEKS, N_DAYS = 26, 30
FX_CAP = int(__import__("os").environ.get("EVO_FIELD_CAP", "90"))  # arXiv field calls a night (backfill: EVO_FIELD_CAP=600 by hand)
PM_CAP, PM_GAP = 200, 0.45        # PubMed eutils keyless: 3 requests/s
FIELD_M0 = "2019-01"
OA_FIELDS = [("ai", "AI", "subfield", 1702), ("cs", "computer science", "field", 17), ("math", "mathematics", "field", 26),
             ("physics", "physics", "field", 31), ("biology", "biology", "field", 13), ("chemistry", "chemistry", "field", 16)]
AX_PHYS = "(cat:astro-ph* OR cat:cond-mat* OR cat:hep-* OR cat:quant-ph OR cat:physics.* OR cat:gr-qc OR cat:nucl-*)"
CLOSE = {"cs": ("arxiv", "cat:cs.*", "arXiv cs.* (all computer science)"),
         "math": ("arxiv", "cat:math.*", "arXiv math.*"),
         "physics": ("arxiv", AX_PHYS, "arXiv physics archives (astro-ph, cond-mat, hep, quant-ph, physics, gr-qc, nucl)"),
         "biology": ("pubmed", "all[sb]", "PubMed, all records by Entrez date (biomedicine)")}


def get(url, accept=None):
    h = {"User-Agent": UA}
    if accept:
        h["Accept"] = accept
    with urllib.request.urlopen(urllib.request.Request(url, headers=h), timeout=40) as r:
        return r.read().decode()


def gh_count(d1, d2):
    q = " ".join(f"repo:{r}" for r in REPOS) + f" committer-date:{d1}..{d2}"
    url = "https://api.github.com/search/commits?" + urllib.parse.urlencode({"q": q, "per_page": 1})
    return int(json.loads(get(url, "application/vnd.github+json"))["total_count"])


def ax_count(d1, d2):
    a, b = d1.replace("-", ""), d2.replace("-", "")
    url = f"https://export.arxiv.org/api/query?search_query=cat:cs.AI+AND+submittedDate:[{a}0000+TO+{b}2359]&max_results=1"
    return int(re.search(r"totalResults[^>]*>(\d+)<", get(url)).group(1))


def save_cache(cache):
    CACHE.parent.mkdir(exist_ok=True)
    tmp = CACHE.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(cache, indent=0, sort_keys=True) + "\n")
    tmp.replace(CACHE)  # a stop mid-write never leaves a torn cache


def axq_count(q, d1, d2):
    a, b = d1.replace("-", ""), d2.replace("-", "")
    sq = f"{q} AND submittedDate:[{a}0000 TO {b}2359]".replace(" ", "+").replace("(", "%28").replace(")", "%29")
    return int(re.search(r"totalResults[^>]*>(\d+)<", get(f"https://export.arxiv.org/api/query?search_query={sq}&max_results=1")).group(1))


def pm_count(term, d1, d2):
    url = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?" + urllib.parse.urlencode(
        {"db": "pubmed", "retmode": "json", "rettype": "count", "datetype": "edat", "term": term,
         "mindate": d1.replace("-", "/"), "maxdate": d2.replace("-", "/")})
    return int(json.loads(get(url))["esearchresult"]["count"])


def oa_years(kind, fid):
    url = f"https://api.openalex.org/works?filter=primary_topic.{kind}.id:{fid}&group_by=publication_year&per-page=200"
    return {g["key"]: int(g["count"]) for g in json.loads(get(url))["group_by"] if re.match(r"\d{4}$", str(g["key"]))}


OECD = "https://sdmx.oecd.org/public/rest/data/OECD.STI.PIE,DSD_PATENTS@"
PAT_SCOPES = {"world": ("9P50_1", "AP", "APPLICATION", "PCT international applications, worldwide, by application year"),
              "us": ("US50", "GR", "GRANT", "US patents granted (USPTO), by grant year")}
PAT_GROUPS = [("medicine", "medicine", (13, 16)), ("elec", "electrical + computing", range(1, 9)),
              ("instr", "instruments", (9, 10, 11, 12)), ("chem", "chemistry + biotech", (14, 15) + tuple(range(17, 25))),
              ("mech", "mechanical", range(25, 33)), ("other", "other", range(33, 36))]


def oecd_csv(df, key):
    url = f"{OECD}{df},/{key}?startPeriod=2010&dimensionAtObservation=AllDimensions&format=csv"
    return list(csv.DictReader(get(url).splitlines()))


def build_patents(cache, today):
    """Patents a year, all and by field (medicine on its own), for the world (PCT) and the US (grants). Cached raw rows."""
    pc = cache.setdefault("oecd_patents", {})
    auth = "+".join(v[0] for v in PAT_SCOPES.values())
    for name, df, key in (("wipo", "DF_PATENTS_WIPO", f"{auth}.A.AP+GR..APPLICATION+GRANT.W._Z.APPLICANT._Z.."),
                          ("dom", "DF_PATENTS", f"{auth}.A.AP+GR..APPLICATION+GRANT.W._Z.APPLICANT._Z._Z.AI+_T")):
        try:
            rows = oecd_csv(df, key)
            got = defaultdict(dict)
            for r in rows:
                got["|".join((r["PATENT_AUTHORITIES"], r["MEASURE"], r["DATE_TYPE"], r["WIPO"], r["OECD_TECHNOLOGY_PATENT"]))][r["TIME_PERIOD"]] = float(r["OBS_VALUE"])
            if got:
                pc[name] = got
                pc["_fetched"] = today.isoformat()
        except Exception as e:  # noqa: BLE001 — keep the last good answer
            print(f"evolution: oecd patents {name} failed: {e}", file=sys.stderr)
        time.sleep(2)
    scopes = {}
    for sc, (a, m, d, what) in PAT_SCOPES.items():
        W = pc.get("wipo", {})
        tot = W.get(f"{a}|{m}|{d}|_T|_Z", {})
        f = {w: W.get(f"{a}|{m}|{d}|WIPO_{w:02d}|_Z", {}) for w in range(1, 36)}
        years = sorted(y for y in tot if y >= "2015")
        if len(years) < 2:
            continue
        rows = {"total": {"label": "all patents", "v": {y: round(tot[y]) for y in years}}}
        for k, lab, ws in PAT_GROUPS:
            rows[k] = {"label": lab, "wipo": list(ws), "v": {y: round(sum(f[w].get(y, 0) for w in ws)) for y in years}}
        rows["medicine"]["parts"] = {"medical technology": {y: round(f[13].get(y, 0)) for y in years},
                                     "pharmaceuticals": {y: round(f[16].get(y, 0)) for y in years}}
        ai = pc.get("dom", {}).get(f"{a}|{m}|{d}|_Z|AI", {})
        if ai:
            rows["ai"] = {"label": "AI-related", "overlaps": True, "v": {y: round(ai[y]) for y in years if y in ai}}
        scopes[sc] = {"what": what, "authority": a, "measure": m, "date": d, "last": years[-1], "rows": rows}
    if not scopes:
        return None
    return {"base": "2015", "scopes": scopes, "fetched": pc.get("_fetched"),
            "source": "sdmx.oecd.org · OECD patent statistics · DSD_PATENTS@DF_PATENTS_WIPO (WIPO technology fields, fractional counts) + DF_PATENTS (AI domain) · reference area W",
            "medicine": "WIPO technology fields 13 (medical technology) + 16 (pharmaceuticals)",
            "why_yearly": "no open source counts patents by field by month or week; USPTO's own API needs a key"}


def series(name):
    p = ROOT / "series" / name
    return [(r["period"], int(float(r["value"]))) for r in csv.DictReader(open(p))] if p.exists() else []


def months_years(rows, today):
    """[{p,v}] months as stored (complete months only) + years summed from them; the running year marked partial."""
    months = [{"p": p, "v": v} for p, v in rows]
    ys = defaultdict(int)
    n = Counter()
    for p, v in rows:
        ys[p[:4]] += v
        n[p[:4]] += 1
    years = [{"p": y, "v": ys[y], **({"partial": True, "months": n[y]} if n[y] < 12 else {})} for y in sorted(ys)]
    return years, months


def lag(W, D, today):
    """arXiv announce lag: yesterday is still being announced, and so is a week that ended in the last 3 days."""
    for x in D:
        if (today - dt.date.fromisoformat(x["p"])).days <= 1:
            x.update(partial=True, why="arXiv still announcing")
    for x in W:
        if (today - dt.date.fromisoformat(x["p"]) - dt.timedelta(days=6)).days <= 3:
            x.update(partial=True, why="arXiv still announcing")


def build_fields(cache, today, weeks, days, save=None):
    """OpenAlex papers a year per field (held years and spikes marked) + arXiv / PubMed counts at the close scales (cached)."""
    oa = cache.setdefault("openalex", {})
    for key, _, kind, fid in OA_FIELDS:
        try:
            got = oa_years(kind, fid)
            oa[key] = {y: v for y, v in got.items() if "2010" <= y <= str(today.year)}
            oa["_fetched"] = today.isoformat()
        except Exception as e:  # noqa: BLE001 — keep yesterday's numbers
            print(f"evolution: openalex {key} failed: {e}", file=sys.stderr)
        time.sleep(0.3)
    ys = [str(y) for y in range(2015, today.year + 1)]
    held = {str(today.year): f"{today.year} is still running, and OpenAlex keeps adding papers to a year long after it ends"}
    have = [k for k, *_ in OA_FIELDS if k in oa]
    for i, y in enumerate(ys[1:-1], 1):
        if have and all(oa[k].get(y, 0) > 1.25 * oa[k].get(ys[i - 1], 1e18) for k in have):
            held[y] = "every field jumps more than 25 % at once: a change in OpenAlex's catalogue, not in science"
    if have and all(oa[k].get(str(today.year), 0) > 1.25 * oa[k].get(str(today.year - 1), 1e18) for k in have):
        held[str(today.year)] += ", and it is already more than 25 % above the year before in every field at once: a catalogue change, not science"
    out_list = []
    for key, label, kind, fid in OA_FIELDS:
        if key not in oa:
            continue
        Y = []
        for i, y in enumerate(ys):
            if y not in oa[key]:
                continue
            x = {"p": y, "v": oa[key][y]}
            if y in held:
                x["held"] = True
            else:
                nb = [oa[key].get(z) for z in (ys[i - 1] if i else None, ys[i + 1] if i + 1 < len(ys) else None) if z and z not in held]
                if nb and all(v and x["v"] > 1.6 * v for v in nb):
                    x["spike"] = True
            Y.append(x)
        out_list.append({"key": key, "label": label, "openalex": f"{kind} {fid}", "years": Y})

    # close scales: complete months since FIELD_M0, the same weeks and days as above
    months, m = [], dt.date.fromisoformat(FIELD_M0 + "-01")
    while True:
        nxt = (m + dt.timedelta(days=32)).replace(day=1)
        if nxt > today:
            break
        months.append((m, nxt - dt.timedelta(days=1)))
        m = nxt
    periods = ([("d:" + d.isoformat(), d, d) for d in days[::-1]] + [("w:" + w.isoformat(), w, w + dt.timedelta(days=6)) for w in weeks[::-1]]
               + [("m:" + a.strftime("%Y-%m"), a, b) for a, b in months[::-1]])
    stats = {}
    for src, fn, cap, gap in (("arxiv", axq_count, FX_CAP, AX_GAP), ("pubmed", pm_count, PM_CAP, PM_GAP)):
        jobs = []
        for key, (s_, q, _) in CLOSE.items():
            if s_ != src:
                continue
            c = cache.setdefault("f:" + key, {})
            for k, a, b in periods:
                if k not in c:
                    jobs.append((0, key, q, k, a, b))
                elif (today - b).days <= (7 if k[0] == "d" else 14):
                    jobs.append((1, key, q, k, a, b))
        jobs.sort(key=lambda j: j[0])  # never-fetched first (newest first), re-checks after
        done = fails = 0
        for _, key, q, k, a, b in jobs[:cap]:
            for attempt in range(3):
                try:
                    cache["f:" + key][k] = fn(q, a.isoformat(), b.isoformat())
                    done += 1
                    if save and done % 20 == 0:
                        save()  # a long backfill keeps what it got if it is stopped
                    break
                except Exception as e:  # noqa: BLE001
                    if attempt == 2:
                        fails += 1
                        print(f"evolution: field {key} {k} failed: {e}", file=sys.stderr)
                    time.sleep(gap * 4)
            time.sleep(gap)
        stats[src] = f"{done} fetched, {fails} failed, {max(0, len(jobs) - cap)} deferred"
    print("evolution: fields " + " · ".join(f"{k} {v}" for k, v in stats.items()))
    close = {}
    for key, (src, q, label) in CLOSE.items():
        c = cache.get("f:" + key, {})
        M = [{"p": a.strftime("%Y-%m"), "v": c["m:" + a.strftime("%Y-%m")]} for a, _ in months if "m:" + a.strftime("%Y-%m") in c]
        W = [{"p": w.isoformat(), "v": c["w:" + w.isoformat()]} for w in weeks if "w:" + w.isoformat() in c]
        D = [{"p": d.isoformat(), "v": c["d:" + d.isoformat()]} for d in days if "d:" + d.isoformat() in c]
        if src == "arxiv":
            lag(W, D, today)
        yrs = defaultdict(int)
        n = Counter()
        for x in M:
            yrs[x["p"][:4]] += x["v"]
            n[x["p"][:4]] += 1
        Yc = [{"p": y, "v": yrs[y], **({"partial": True, "months": n[y]} if n[y] < 12 else {})} for y in sorted(yrs)]
        close[key] = {"label": label, "query": q, "years": Yc, "months": M, "weeks": W, "days": D}
    return {"what": "papers a year per field", "base": "2015", "list": out_list, "held": held, "close": close,
            "close_ai": "papers", "no_close": {"chemistry": "no open count by day or week: yearly only"},
            "openalex_fetched": oa.get("_fetched"),
            "source": "api.openalex.org/works · filter primary_topic.field.id or .subfield.id · group_by publication_year · CC0",
            "close_source": "export.arxiv.org/api/query · submittedDate · eutils.ncbi.nlm.nih.gov esearch · edat"}


def v2_blocks(today, doc=None):
    """the v2 blocks as top-level keys + the `v2` index; any failure leaves the file without them (the page still works)."""
    try:
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        import evolution_v2
        blocks, v2 = evolution_v2.build(today, budget_s=int(__import__("os").environ.get("EVO_V2_BUDGET", "600")), doc=doc)
        return {"v2": v2, **blocks}
    except Exception as e:  # noqa: BLE001
        print(f"evolution: v2 blocks FAILED {e!r} — the file goes out without them", file=sys.stderr)
        return {}


def main():
    today = dt.datetime.now(dt.timezone.utc).date()
    last_day = today - dt.timedelta(days=1)
    days = [(last_day - dt.timedelta(days=i)) for i in range(N_DAYS)][::-1]
    this_monday = today - dt.timedelta(days=today.weekday())
    weeks = [this_monday - dt.timedelta(weeks=i) for i in range(1, N_WEEKS + 1)][::-1]  # complete weeks only
    cache = json.loads(CACHE.read_text()) if CACHE.exists() else {"commits": {}, "papers": {}}

    def todo(kind):
        out = []
        for w in weeks:
            end = w + dt.timedelta(days=6)
            k = "w:" + w.isoformat()
            if k not in cache[kind] or (today - end).days <= 14:
                out.append((k, w.isoformat(), end.isoformat()))
        for d in days:
            k = "d:" + d.isoformat()
            if k not in cache[kind] or (today - d).days <= 7:
                out.append((k, d.isoformat(), d.isoformat()))
        missing = [t for t in out if t[0] not in cache[kind]]  # never-fetched first, re-checks after
        return missing + [t for t in out if t[0] in cache[kind]]

    for kind, fn, cap, gap in (("commits", gh_count, GH_CAP, GH_GAP), ("papers", ax_count, AX_CAP, AX_GAP)):
        jobs, done, fails = todo(kind), 0, 0
        for k, a, b in jobs[:cap]:
            for attempt in range(3):
                try:
                    cache[kind][k] = fn(a, b)
                    done += 1
                    break
                except Exception as e:  # noqa: BLE001 — rate limit / network: back off, then leave it for tomorrow
                    if attempt == 2:
                        fails += 1
                        print(f"evolution: {kind} {k} failed: {e}", file=sys.stderr)
                    time.sleep(gap * 4)
            time.sleep(gap)
        print(f"evolution: {kind} fetched {done}, failed {fails}, deferred {max(0, len(jobs) - cap)}")
    CACHE.parent.mkdir(exist_ok=True)
    save_cache(cache)

    def wd(kind):
        W = [{"p": w.isoformat(), "v": cache[kind].get("w:" + w.isoformat())} for w in weeks]
        D = [{"p": d.isoformat(), "v": cache[kind].get("d:" + d.isoformat())} for d in days]
        return [x for x in W if x["v"] is not None], [x for x in D if x["v"] is not None]

    # models (Epoch): counts at every scale, names for the days window, notable + frontier a month since 2015
    raw = sorted((ROOT / "raw" / "epoch" / "notable_ai_models").glob("2*.csv"))
    M = [r for r in csv.DictReader(open(raw[-1], encoding="utf-8")) if re.match(r"\d{4}-\d\d-\d\d$", r["Publication date"][:10])]
    for r in M:
        r["d"] = r["Publication date"][:10]
    # Epoch records a model after its release: its windows end at its newest entry (covered_to), never at today with false zeros
    cov = dt.date.fromisoformat(max(r["d"] for r in M))
    mdays = [cov - dt.timedelta(days=i) for i in range(N_DAYS)][::-1]
    cov_mon = cov - dt.timedelta(days=cov.weekday())
    mweeks = [cov_mon - dt.timedelta(weeks=i) for i in range(N_WEEKS)][::-1]  # the last one runs to covered_to
    cm = Counter(r["d"][:7] for r in M)
    cf = Counter(r["d"][:7] for r in M if r["Frontier model"] == "True")
    last_m = min((today.replace(day=1) - dt.timedelta(days=1)).strftime("%Y-%m"),
                 (cov.replace(day=1) - dt.timedelta(days=1)).strftime("%Y-%m") if (cov + dt.timedelta(days=1)).day != 1 else cov.strftime("%Y-%m"))
    allm = [f"{y}-{m:02d}" for y in range(2015, today.year + 1) for m in range(1, 13) if f"{y}-{m:02d}" <= last_m]
    # the frontier flag waits for compute estimates: the last month whose 6 months to here still carry ≥ 2 flags
    flag_until = max((m for i, m in enumerate(allm) if sum(cf[x] for x in allm[max(0, i - 5):i + 1]) >= 2), default=None)
    mm_rows = [(m, cm[m]) for m in allm if m >= "2019-01"]
    if cov.strftime("%Y-%m") > last_m:  # the month Epoch is still filling: shown, marked partial
        mm_rows.append((cov.strftime("%Y-%m"), cm[cov.strftime("%Y-%m")]))
    my, mmo = months_years(mm_rows, today)
    if mmo and mmo[-1]["p"] == cov.strftime("%Y-%m") and (cov + dt.timedelta(days=1)).day != 1:
        mmo[-1]["partial"] = True
    wk = lambda d: (dt.date.fromisoformat(d) - dt.timedelta(days=dt.date.fromisoformat(d).weekday())).isoformat()
    cw, cd = Counter(wk(r["d"]) for r in M), Counter(r["d"] for r in M)
    big = ("OpenAI", "Anthropic", "Google", "DeepSeek", "Alibaba", "Moonshot", "Meta", "xAI", "Zhipu", "Mistral")
    names = defaultdict(list)
    for r in sorted(M, key=lambda r: not any(b in r["Organization"] for b in big)):
        if mdays[0].isoformat() <= r["d"] <= mdays[-1].isoformat():
            names[r["d"]].append({"model": r["Model"], "org": r["Organization"]})

    patents = build_patents(cache, today)
    fields = build_fields(cache, today, weeks, days, save=lambda: save_cache(cache))
    save_cache(cache)

    cy, cmo = months_years(series("github.commits_month.csv"), today)
    py, pmo = months_years(series("arxiv.cs_ai.csv"), today)
    cwk, cdy = wd("commits")
    pwk, pdy = wd("papers")
    lag(pwk, pdy, today)
    doc = {
        "schema": "worldtree.evolution/1",
        "updated": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "as_of": today.isoformat(),
        "windows": {"weeks": [weeks[0].isoformat(), (weeks[-1] + dt.timedelta(days=6)).isoformat()],
                    "days": [days[0].isoformat(), days[-1].isoformat()]},
        "commits": {"what": f"commits across the {len(REPOS)} model-stack repos", "repos": list(REPOS),
                    "years": cy, "months": cmo, "weeks": cwk, "days": cdy,
                    "source": "api.github.com /search/commits · committer-date · keyless"},
        "papers": {"what": "arXiv cs.AI submissions", "years": py, "months": pmo, "weeks": pwk, "days": pdy,
                   "source": "export.arxiv.org/api/query · cat:cs.AI · submittedDate · CC0 metadata"},
        "models": {"what": "notable AI models released", "years": my, "months": mmo,
                   "weeks": [{"p": w.isoformat(), "v": cw[w.isoformat()], **({"partial": True} if w == cov_mon and cov.weekday() < 6 else {})} for w in mweeks],
                   "days": [{"p": d.isoformat(), "v": cd[d.isoformat()]} for d in mdays],
                   "covered_to": cov.isoformat(),
                   "names": names,
                   "by_month": [{"p": m, "all": cm[m], "frontier": cf[m]} for m in allm],
                   "frontier_flag_until": flag_until, "n_models": len(M),
                   "source": f"epoch.ai/data/notable_ai_models.csv · snapshot {raw[-1].stem} · CC BY 4.0"},
        "fields": fields,
        "patents": patents,
        "tools": {"what": "new AI-tool repos (topics llm · ai-agents · mcp · ai-tools; the make.fun bounty flood excluded from 2026-11)", "months": [{"p": p, "v": v} for p, v in series("github.tool_repos_month.csv")]},
        "lean": {"what": "new Lean projects", "months": [{"p": p, "v": v} for p, v in series("github.lean_repos_month.csv")]},
        "notes": [
            "Weeks are ISO weeks (Monday → Sunday) and days are UTC; only finished periods are drawn. The running year is marked partial and never projected.",
            "Epoch adds models after their release, so the newest weeks and days fill in over the following nights.",
            "The frontier flag needs Epoch's compute estimate: after frontier_flag_until it is missing data, not a fall.",
            "arXiv announces a paper a day or more after it is submitted, so yesterday's count (and the week it ends) is marked partial.",
        ],
    }
    doc.update(v2_blocks(today, doc))  # 12-21: the seven-chapter story's blocks (docs/evolution-v2-contract.md), additive, never fails the cycle
    OUT.parent.mkdir(exist_ok=True)
    tmp = OUT.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(doc, separators=(",", ":"), ensure_ascii=False) + "\n")
    tmp.replace(OUT)
    print(f"evolution: wrote {OUT.relative_to(ROOT)} · commits w{len(cwk)}/d{len(cdy)} · papers w{len(pwk)}/d{len(pdy)} · {len(M)} models")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as e:  # noqa: BLE001 — the nightly goes on; the previous evolution.json stays published
        print(f"evolution: FAILED {e!r} — previous out/evolution.json kept", file=sys.stderr)
        sys.exit(0)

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
    CACHE.write_text(json.dumps(cache, indent=0, sort_keys=True) + "\n")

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

    cy, cmo = months_years(series("github.commits_month.csv"), today)
    py, pmo = months_years(series("arxiv.cs_ai.csv"), today)
    cwk, cdy = wd("commits")
    pwk, pdy = wd("papers")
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
        "tools": {"what": "new AI-tool repos (topics llm · ai-agents · mcp · ai-tools)", "months": [{"p": p, "v": v} for p, v in series("github.tool_repos_month.csv")]},
        "lean": {"what": "new Lean projects", "months": [{"p": p, "v": v} for p, v in series("github.lean_repos_month.csv")]},
        "notes": [
            "Weeks are ISO weeks (Monday → Sunday) and days are UTC; only finished periods are drawn. The running year is marked partial and never projected.",
            "Epoch adds models after their release, so the newest weeks and days fill in over the following nights.",
            "The frontier flag needs Epoch's compute estimate: after frontier_flag_until it is missing data, not a fall.",
        ],
    }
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

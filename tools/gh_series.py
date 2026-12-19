#!/usr/bin/env python3
"""Sampled monthly share of public GitHub commits carrying an AI co-author trailer.
For each month: the Wednesday nearest the 15th, two one-hour windows (03:00Z and 15:00Z); hour windows return
complete counts (incomplete_results false) where month/day windows time out and undercount.
usage: gh_series.py <out.json> <first YYYY-MM> <last YYYY-MM> <step months> <sig label=phrase>..."""
import json, sys, time, datetime, urllib.parse, urllib.request, os
UA = "worldtree-data/0.1 (+https://veraldar.org)"
out, first, last, step = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4])
sigs = dict(s.split("=", 1) for s in sys.argv[5:])
PACE = float(os.environ.get("GH_PACE", "21"))
try: res = json.load(open(out))
except Exception: res = {}
def months(a, b, st):
    y, m = map(int, a.split("-")); ye, me = map(int, b.split("-"))
    while (y, m) <= (ye, me):
        yield y, m
        m += st
        while m > 12: m -= 12; y += 1
def wed(y, m):
    d = datetime.date(y, m, 15)
    off = (2 - d.weekday()) % 7
    if off > 3: off -= 7
    return d + datetime.timedelta(days=off)
def get(q):
    url = "https://api.github.com/search/commits?per_page=1&q=" + urllib.parse.quote(q)
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/vnd.github+json"})
    for attempt in range(4):
        try:
            with urllib.request.urlopen(req, timeout=45) as r:
                d = json.load(r); return d.get("total_count"), d.get("incomplete_results")
        except urllib.error.HTTPError as e:
            if e.code in (403, 429): time.sleep(65)
            else: return None, "http %d" % e.code
        except Exception as e:
            time.sleep(10)
    return None, "gave up"
for y, m in months(first, last, step):
    day = wed(y, m).isoformat()
    for hh in ("03", "15"):
        win = f"committer-date:{day}T{hh}:00:00Z..{day}T{hh}:59:59Z"
        for label, phrase in [("total", None)] + list(sigs.items()):
            key = f"{y}-{m:02d}|{hh}|{label}"
            if key in res and res[key].get("n") is not None: continue
            q = win if phrase is None else f'"{phrase}" {win}'
            n, inc = get(q)
            res[key] = {"day": day, "n": n, "incomplete": inc}
            print(key, res[key], flush=True)
            json.dump(res, open(out, "w"), indent=0)
            time.sleep(PACE)

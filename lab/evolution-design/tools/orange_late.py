#!/usr/bin/env python3
"""FDA Orange Book: of the patent listings added each year (distinct drug x patent), how many attach to a drug
approved 5+ years earlier ('late patents'). Run with -I. usage: orange_late.py ob.zip out.json"""
import csv, sys, zipfile, io, collections, datetime, json, statistics
z = zipfile.ZipFile(sys.argv[1])
T = lambda n: list(csv.DictReader(io.StringIO(z.read(n).decode("latin-1")), delimiter="~"))
D = lambda s: datetime.datetime.strptime(s, "%b %d, %Y").date()
appr = {}
old = set()
for r in T("products.txt"):
    if r["Appl_Type"] != "N": continue
    a = r["Appl_No"]
    try:
        d = D(r["Approval_Date"])
        if a not in appr or d < appr[a]: appr[a] = d
    except Exception:
        old.add(a)                                   # 'Approved Prior to Jan 1, 1982'
for a in old: appr[a] = datetime.date(1981, 12, 31)
seen = {}
for r in T("patent.txt"):
    if r["Appl_Type"] != "N": continue
    a = r["Appl_No"]; p = r["Patent_No"].replace("*PED", "").strip()
    try: s = D(r["Submission_Date"])
    except Exception: continue
    k = (a, p)
    if k not in seen or s < seen[k]: seen[k] = s
tot = collections.Counter(); late = collections.Counter(); lag = collections.defaultdict(list); newdrug = collections.Counter()
for (a, p), s in seen.items():
    if a not in appr: continue
    y = s.year; g = (s - appr[a]).days / 365.25
    tot[y] += 1; lag[y].append(g)
    if g >= 5: late[y] += 1
    if g < 1: newdrug[y] += 1
out = {}
for y in range(2014, 2027):
    if tot[y]:
        out[y] = {"n": tot[y], "late5": late[y], "first_year": newdrug[y], "median_lag": round(statistics.median(lag[y]), 1)}
        print(y, tot[y], "late(5y+):", late[y], f"{100*late[y]/tot[y]:.0f}%", "· within 1y of approval:", newdrug[y], f"{100*newdrug[y]/tot[y]:.0f}%", "· median lag", out[y]["median_lag"])
json.dump(out, open(sys.argv[2], "w"))

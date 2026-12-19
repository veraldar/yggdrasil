#!/usr/bin/env python3
"""FDA Orange Book (keyless zip): patents per drug application, holder concentration, the expiry calendar."""
import csv, sys, zipfile, io, collections, datetime, statistics, json
z = zipfile.ZipFile(sys.argv[1])
def table(name):
    t = z.read(name).decode("latin-1")
    return list(csv.DictReader(io.StringIO(t), delimiter="~"))
pat, prod, excl = table("patent.txt"), table("products.txt"), table("exclusivity.txt")
print("columns patent:", list(pat[0].keys())); print("columns products:", list(prod[0].keys()))
app_owner = {}; app_date = {}; app_name = {}
for r in prod:
    if r["Appl_Type"] != "N": continue
    a = r["Appl_No"]; app_owner.setdefault(a, r["Applicant_Full_Name"].strip()); app_name.setdefault(a, r["Trade_Name"].strip())
    d = r["Approval_Date"]
    try: dt = datetime.datetime.strptime(d, "%b %d, %Y").date()
    except Exception: dt = None
    if dt and (a not in app_date or dt < app_date[a]): app_date[a] = dt
by_app = collections.defaultdict(set); exp = collections.defaultdict(list)
for r in pat:
    if r["Appl_Type"] != "N": continue
    a = r["Appl_No"]; p = r["Patent_No"].replace("*PED", "").strip()
    by_app[a].add(p)
    try: exp[a].append(datetime.datetime.strptime(r["Patent_Expire_Date_Text"], "%b %d, %Y").date())
    except Exception: pass
n = [len(v) for v in by_app.values()]
allp = set().union(*by_app.values())
print("NDAs with listed patents:", len(by_app), "· distinct patents:", len(allp), "· NDAs in products:", len(app_owner))
print("patents per NDA: median", statistics.median(n), "mean", round(statistics.mean(n), 2), "p90", sorted(n)[int(len(n)*.9)], "max", max(n))
top = sorted(by_app.items(), key=lambda kv: -len(kv[1]))[:8]
for a, v in top: print("  ", a, app_name.get(a), "|", app_owner.get(a), "|", len(v), "patents · approved", app_date.get(a), "· last expiry", max(exp[a]) if exp[a] else None)
own = collections.Counter()
for a, v in by_app.items(): own[app_owner.get(a, "?")] += len(v)
tot = sum(own.values())
print("holder concentration (patent listings by application holder): top5 %.1f%% top10 %.1f%% top20 %.1f%% of %d listings, %d holders" % (
    100*sum(c for _, c in own.most_common(5))/tot, 100*sum(c for _, c in own.most_common(10))/tot, 100*sum(c for _, c in own.most_common(20))/tot, tot, len(own)))
print("  top holders:", [(k[:28], c) for k, c in own.most_common(10)])
cal = collections.Counter(); span = []
for a, ds in exp.items():
    if not ds: continue
    cal[max(ds).year] += 1
    span.append((max(ds) - min(ds)).days / 365.25)
print("calendar · NDAs whose LAST listed patent expires in year:", {y: cal[y] for y in range(2026, 2046)})
print("span first→last expiry per NDA (years): median %.1f mean %.1f p90 %.1f" % (statistics.median(span), statistics.mean(span), sorted(span)[int(len(span)*.9)]))
coh = collections.defaultdict(list)
for a, v in by_app.items():
    if a in app_date: coh[app_date[a].year].append(len(v))
print("cohort · mean patents per NDA by approval year (current listings only):", {y: (round(statistics.mean(v), 1), len(v)) for y, v in sorted(coh.items()) if y >= 2005})
sub = collections.Counter()
for r in pat:
    s = r.get("Submission_Date", "")
    try: sub[datetime.datetime.strptime(s, "%b %d, %Y").year] += 1
    except Exception: pass
print("patent listings by submission year:", dict(sorted(sub.items())[-14:]))
json.dump({"calendar": {y: cal[y] for y in range(2026, 2046)}, "n_nda": len(by_app), "n_pat": len(allp), "median": statistics.median(n), "mean": statistics.mean(n),
           "top10": 100*sum(c for _, c in own.most_common(10))/tot, "sub": dict(sub)}, open(sys.argv[2], "w"))

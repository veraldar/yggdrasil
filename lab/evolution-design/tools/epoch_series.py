#!/usr/bin/env python3
"""Record-so-far series from Epoch AI's keyless benchmark files (CC BY 4.0) -> one small JSON for the builder.
usage: python3 -I tools/epoch_series.py data/epoch data/epoch-series.json"""
import csv, datetime, json, sys
src, out = sys.argv[1], sys.argv[2]
def rows(fn): return list(csv.DictReader(open(f"{src}/{fn}", encoding="utf-8")))
def record(fn, col, datecol="Release date", pred=None, scale=100.0):
    best, o = -1e18, []
    rs = [r for r in rows(fn) if r.get(datecol) and r.get(col) not in (None, "")]
    for r in sorted(rs, key=lambda r: r[datecol]):
        if pred and not pred(r): continue
        try: v = float(r[col]) * scale
        except ValueError: continue
        if v > best: best = v; o.append([r[datecol][:10], round(v, 2), r.get("Model version") or r.get("Display name")])
    return o
S = "Best score (across scorers)"
res = {"bench": {
    "math_t13": record("bench/frontiermath_tiers_1_3_v2.csv", S), "math_t4": record("bench/frontiermath_tier_4_v2.csv", S),
    "erdos": record("bench/frontiermath_erdos.csv", S), "physics": record("bench/critpt_v2_external.csv", "Accuracy"),
    "code": record("bench/swe_bench_verified.csv", S), "gpqa": record("bench/gpqa_diamond.csv", S),
    "metr_min": record("bench/metr_time_horizons_external.csv", "Time horizon", scale=1.0)}}
C = "Country (of organization)"
eci = lambda pred: record("eci.csv", "eci", "date", pred, 1.0)
res["eci"] = {"us": eci(lambda r: "United States" in r[C]), "cn": eci(lambda r: "China" in r[C]),
              "open": eci(lambda r: r["Accessibility group"].lower().startswith("open")),
              "closed": eci(lambda r: r["Accessibility group"].lower().startswith("closed"))}
def lag(leader, follower, day):
    cur = [v for d, v, _ in follower if d <= day][-1]
    first = next(d for d, v, _ in leader if v >= cur)
    return round((datetime.date.fromisoformat(day) - datetime.date.fromisoformat(first)).days / 30.44, 1), cur
today = max(r["date"][:10] for r in rows("eci.csv") if r["date"])
res["as_of"] = today
res["lag_cn_months"], res["cn_now"] = lag(res["eci"]["us"], res["eci"]["cn"], today)
res["lag_open_months"], res["open_now"] = lag(res["eci"]["closed"], res["eci"]["open"], today)
res["lag_open_2025_03"] = lag(res["eci"]["closed"], res["eci"]["open"], "2025-03-31")[0]
res["us_now"] = res["eci"]["us"][-1][1]
nm = rows("notable.csv"); by = {}
for r in nm:
    y = (r["Publication date"] or "")[:4]
    if not y: continue
    d = by.setdefault(y, {"us": 0, "cn": 0, "n": 0}); d["n"] += 1
    if "United States" in r[C]: d["us"] += 1
    if "China" in r[C]: d["cn"] += 1
res["notable"] = {y: by[y] for y in sorted(by) if y >= "2015"}
res["open_is_cn"] = all(any(n == m for _, _, m in res["eci"]["cn"]) for d, _, n in res["eci"]["open"] if d >= "2025-05-01")
json.dump(res, open(out, "w"), indent=0)
print({k: (v[-1] if isinstance(v, list) else v) for k, v in res["bench"].items()})
print("lag CN", res["lag_cn_months"], "open", res["lag_open_months"], "open lag 2025-03", res["lag_open_2025_03"], "open==CN since 2025-05:", res["open_is_cn"], "as of", today)
print(res["notable"]["2025"], res["notable"]["2026"])

"""Epoch AI keyless files (CC BY 4.0): the capabilities index, notable models, and the benchmark zip (research tests + METR)."""
import csv
import datetime as dt
import io
import math
import zipfile

from . import common as C

URL = "https://epoch.ai/data/"
TESTS = {  # key: (file in the zip, score column, scale, label)
    "math_t13": ("frontiermath_tiers_1_3_v2.csv", "Best score (across scorers)", 100.0, "FrontierMath tiers 1–3"),
    "math_t4": ("frontiermath_tier_4_v2.csv", "Best score (across scorers)", 100.0, "FrontierMath tier 4"),
    "erdos": ("frontiermath_erdos.csv", "Best score (across scorers)", 100.0, "FrontierMath: open problems"),
    "physics": ("critpt_v2_external.csv", "Accuracy", 100.0, "CritPt (research physics)"),
    "code": ("swe_bench_verified.csv", "Best score (across scorers)", 100.0, "SWE-bench Verified"),
    "gpqa": ("gpqa_diamond.csv", "Best score (across scorers)", 100.0, "GPQA Diamond"),
    "metr": ("metr_time_horizons_external.csv", "Time horizon", 1.0, "METR time horizon (minutes)"),
}


def fetch_eci(ctx):
    rows = C.csv_rows(URL + "eci_scores.csv")
    out = [[r["date"][:10], float(r["eci"]), r.get("Display name") or r["Model"], r.get("Country (of organization)") or "", r.get("Accessibility group") or "", r.get("Organization") or ""]
           for r in rows if r.get("eci") and r.get("date")]
    if len(out) < 50:
        raise ValueError(f"eci_scores.csv: only {len(out)} usable rows")
    return {"rows": sorted(out)}


def fetch_notable(ctx):
    by, mx = {}, ""
    for r in C.csv_rows(URL + "notable_ai_models.csv", timeout=120):
        d = (r.get("Publication date") or "")[:10]
        if len(d) < 4 or not d[:4].isdigit():
            continue
        x = by.setdefault(d[:4], {"us": 0, "cn": 0, "n": 0})
        c = r.get("Country (of organization)") or ""
        x["n"] += 1
        x["us"] += "United States" in c
        x["cn"] += "China" in c
        mx = max(mx, d)
    if len(by) < 5:
        raise ValueError("notable_ai_models.csv: too few years")
    return {"by_year": by, "max_date": mx}


def fetch_bench(ctx):
    z = zipfile.ZipFile(io.BytesIO(C.http(URL + "benchmark_data.zip", timeout=180)))
    out = {}
    for k, (fn, col, scale, _) in TESTS.items():
        rows = []
        for r in csv.DictReader(io.StringIO(z.read(fn).decode("utf-8", "replace"))):
            d, v = (r.get("Release date") or "")[:10], r.get(col)
            if not d or v in (None, ""):
                continue
            try:
                rows.append([d, float(v) * scale, r.get("Model version") or r.get("Display name") or "?"])
            except ValueError:
                pass
        out[k] = sorted(rows)
    if not out["metr"] or not out["math_t4"]:
        raise ValueError("benchmark_data.zip: expected files empty")
    return out


def records(rows):
    """[[date, v, model]] oldest first -> only the rows that beat everything before them."""
    best, out = -1e18, []
    for d, v, m in sorted(rows):
        if v > best:
            best = v
            out.append({"p": d, "v": round(v, 2), "model": m})
    return out


def eci_records(rows, pred):
    return records([(d, e, m) for d, e, m, c, g, o in rows if pred(c, g)])


def lag_months(leader, follower, day):
    """months since the leader's record first reached the follower's current best."""
    cur = [x["v"] for x in follower if x["p"] <= day][-1]
    first = next(x["p"] for x in leader if x["v"] >= cur)
    return round((dt.date.fromisoformat(day) - dt.date.fromisoformat(first)).days / 30.44, 1)


def doubling_months(series, years=3):
    """least-squares doubling time (months) of ln(v) over the records of the last `years` years."""
    last = dt.date.fromisoformat(series[-1]["p"])
    pts = [((dt.date.fromisoformat(x["p"]) - last).days / 30.44, math.log2(x["v"])) for x in series
           if x["v"] > 0 and (last - dt.date.fromisoformat(x["p"])).days <= 365.25 * years]
    if len(pts) < 4:
        return None
    n = len(pts)
    mx, my = sum(p[0] for p in pts) / n, sum(p[1] for p in pts) / n
    sxx = sum((p[0] - mx) ** 2 for p in pts)
    if not sxx:
        return None
    slope = sum((p[0] - mx) * (p[1] - my) for p in pts) / sxx
    return round(1 / slope, 1) if slope > 0 else None

"""Chapter 1 — who is ahead: PCT by country, AI papers by country, best model by country, open vs closed, notable models, developers."""
import csv
import io
import json
import urllib.parse

from . import common as C
from . import epoch as E

ISO3 = {"CHN": "cn", "USA": "us", "JPN": "jp", "KOR": "kr", "DEU": "de", "GBR": "gb", "FRA": "fr", "IND": "in", "CHE": "ch"}
OA_CC = ("cn", "us", "in", "gb", "de")
IG_CC = ("US", "CN", "IN", "GB", "DE", "BR", "JP", "EU")
OECD = "https://sdmx.oecd.org/public/rest/data/OECD.STI.PIE,DSD_PATENTS@"
OA = "https://api.openalex.org/works?"


def oa_group(filter_, extra=None):
    q = {"filter": filter_, "group_by": "publication_year", "per-page": 200}
    d = C.retry(lambda: C.http_json(OA + urllib.parse.urlencode(q, safe=":,|/")), gap=8)
    C.sleep(1.0)
    return {str(g["key"]): int(g["count"]) for g in d.get("group_by", []) if str(g.get("key", "")).isdigit()}


# ------------------------------------------------------------------ sources
def fetch_oecd_pct(ctx):
    cs = "+".join(ISO3)
    w = C.retry(lambda: C.csv_rows(f"{OECD}DF_PATENTS_WIPO,/9P50_1.A.AP..APPLICATION.{cs}._Z.APPLICANT._Z..?startPeriod=2015&dimensionAtObservation=AllDimensions&format=csv", timeout=150), gap=10)
    C.sleep(2)
    a = C.retry(lambda: C.csv_rows(f"{OECD}DF_PATENTS,/9P50_1.A.AP..APPLICATION.{cs}._Z.APPLICANT._Z._Z.AI?startPeriod=2015&dimensionAtObservation=AllDimensions&format=csv", timeout=150), gap=10)
    out = {}
    for r in w:
        if r["WIPO"] in ("_T", "WIPO_13", "WIPO_16") and r["REF_AREA"] in ISO3:
            out.setdefault(ISO3[r["REF_AREA"]], {}).setdefault(r["WIPO"], {})[r["TIME_PERIOD"]] = float(r["OBS_VALUE"])
    for r in a:
        if r["REF_AREA"] in ISO3:
            out.setdefault(ISO3[r["REF_AREA"]], {}).setdefault("AI", {})[r["TIME_PERIOD"]] = float(r["OBS_VALUE"])
    if "cn" not in out or "us" not in out or not out["cn"].get("_T"):
        raise ValueError("OECD PCT: China/US totals missing")
    return out


def fetch_oa_ai_papers(ctx):
    return {cc: oa_group(f"primary_topic.subfield.id:subfields/1702,authorships.countries:countries/{cc},publication_year:2012-{ctx.today.year}") for cc in OA_CC}


def fetch_ig(ctx):
    out = {"pushes": {}, "developers": {}}
    for k, fn, col in (("pushes", "git_pushes.csv", "git_pushes"), ("developers", "developers.csv", "developers")):
        for r in C.csv_rows("https://raw.githubusercontent.com/github/innovationgraph/main/data/" + fn):
            if r["iso2_code"] in IG_CC:
                out[k].setdefault(r["iso2_code"].lower(), {})[f"{r['year']}Q{r['quarter']}"] = int(r[col])
    if not out["pushes"].get("us"):
        raise ValueError("Innovation Graph: no US rows")
    return out


SOURCES = (("oecd_pct", 25, fetch_oecd_pct), ("oa_ai_papers", 7, fetch_oa_ai_papers), ("epoch_eci", 1, E.fetch_eci),
           ("epoch_notable", 1, E.fetch_notable), ("ig", 7, fetch_ig))


# ------------------------------------------------------------------ blocks
def b_pct(ctx):
    d = ctx.data("oecd_pct")
    if not d:
        return None
    ys = lambda m: ser_year(m)
    by, last = {}, "0"
    for cc, f in d.items():
        med = {y: f.get("WIPO_13", {}).get(y, 0) + f.get("WIPO_16", {}).get(y, 0) for y in f.get("WIPO_13", {})}
        by[cc] = {"total": ys(f.get("_T", {})), "medicine": ys(med), "ai": ys(f.get("AI", {}))}
        last = max([last] + list(f.get("_T", {})))
    cn, us = ({x["p"]: x["v"] for x in by[c]["total"]} for c in ("cn", "us"))
    passes = None
    for y in sorted(set(cn) & set(us)):
        if cn[y] > us[y] and passes is None:
            passes = y
        elif cn[y] <= us[y]:
            passes = None
    return C.env(ctx, ["oecd_pct"], "not-published-yet", "patent filings (PCT) by applicant country",
                 "PCT international applications, fractional count by applicant's country, by filing year", "year",
                 C.src("OECD patent statistics", "https://sdmx.oecd.org/public/rest/data/OECD.STI.PIE,DSD_PATENTS@DF_PATENTS_WIPO", "CC BY 4.0"),
                 "Filings, not grants or worth. China's far larger home-office filings are not in it. WIPO counts by filing date and has China ahead a year earlier (2019).",
                 last, by_country=by, lead={"cn_passes_us": passes},
                 not_yet={"from": str(int(last) + 1), "why": "OECD publishes PCT counts 2–3 years late"})


def ser_year(m):
    return C.ser({y: round(v) for y, v in m.items()}, keep=lambda p: p >= "2015")


def b_ai_papers(ctx):
    d = ctx.data("oa_ai_papers")
    if not d:
        return None
    run = str(ctx.today.year)
    by = {cc: C.ser({y: v for y, v in m.items() if y <= run}, partial=run) for cc, m in d.items()}
    cn, us = ({x["p"]: x["v"] for x in by[c] if not x.get("partial")} for c in ("cn", "us"))
    passes = None
    for y in sorted(set(cn) & set(us)):
        if cn[y] > us[y] and passes is None:
            passes = y
        elif cn[y] <= us[y]:
            passes = None
    return C.env(ctx, ["oa_ai_papers"], "still-running", "AI papers by the authors' country", "papers a year with at least one author in the country", "year",
                 C.src("OpenAlex", "https://api.openalex.org/works?filter=primary_topic.subfield.id:subfields/1702&group_by=publication_year", "CC0"),
                 "A shared paper counts once for each country. Volume, not quality. The newest year keeps filling for months.", run,
                 by_country=by, lead={"cn_passes_us": passes})


def b_best_model(ctx):
    d = ctx.data("epoch_eci")
    if not d:
        return None
    rows = d["rows"]
    us = E.eci_records(rows, lambda c, g: "United States" in c)
    cn = E.eci_records(rows, lambda c, g: "China" in c)
    as_of = max(r[0] for r in rows)
    return C.env(ctx, ["epoch_eci"], "measured", "best model each country has", "Epoch Capabilities Index points", "record",
                 C.src("Epoch AI · Capabilities Index", "https://epoch.ai/data/eci_scores.csv", "CC BY 4.0"),
                 "One index fitted over many tests. Closed Chinese models may be under-tested.", as_of, record=True, by_country={"us": us, "cn": cn},
                 now={"us": us[-1]["v"], "cn": cn[-1]["v"], "as_of": as_of}, lag_months={"cn_behind_us": E.lag_months(us, cn, as_of)})


def b_open_closed(ctx):
    d = ctx.data("epoch_eci")
    if not d:
        return None
    rows = d["rows"]
    op = E.eci_records(rows, lambda c, g: g.lower().startswith("open"))
    cl = E.eci_records(rows, lambda c, g: g.lower().startswith("closed"))
    as_of = max(r[0] for r in rows)
    country = {m: c for _, _, m, c, _, _ in rows}
    n, since = 0, None
    for x in reversed(op):  # the run of Chinese records at the end of the open series
        if "China" not in country.get(x["model"], ""):
            break
        n += 1
        since = x["p"][:7]
    return C.env(ctx, ["epoch_eci"], "measured", "best open-weights model against best closed", "Epoch Capabilities Index points", "record",
                 C.src("Epoch AI · Capabilities Index", "https://epoch.ai/data/eci_scores.csv", "CC BY 4.0"),
                 "The cleanest ruler of what is given away. “Open” means the weights, not the training data.", as_of, record=True,
                 series={"open": op, "closed": cl},
                 lag_months={"open_behind_closed": E.lag_months(cl, op, as_of), "open_behind_closed_2025_03": E.lag_months(cl, op, "2025-03-31")},
                 open_cn_streak={"n": n, "since": since})


def b_notable(ctx):
    d = ctx.data("epoch_notable")
    if not d:
        return None
    by = {y: v for y, v in d["by_year"].items() if y >= "2015"}
    run = max(by)
    return C.env(ctx, ["epoch_notable"], "still-running", "notable AI models a year by country", "models", "year",
                 C.src("Epoch AI · notable models", "https://epoch.ai/data/notable_ai_models.csv", "CC BY 4.0"),
                 "“Notable” is Epoch's editorial pick. Epoch adds models after release, so the newest year fills in.", run,
                 by_country={c: C.ser({y: by[y][c] for y in by}, partial=run) for c in ("us", "cn")}, all=C.ser({y: by[y]["n"] for y in by}, partial=run))


def b_dev(ctx):
    d = ctx.data("ig")
    if not d:
        return None
    last = max(q for m in d["pushes"].values() for q in m)
    ny, nq = int(last[:4]), int(last[5:])
    nxt = f"{ny + (nq == 4)}Q{nq % 4 + 1}"
    return C.env(ctx, ["ig"], "measured", "git pushes and developers by country", "git pushes a quarter · developers active in the quarter", "quarter",
                 C.src("GitHub Innovation Graph", "https://github.com/github/innovationgraph", "CC0"),
                 "China codes mostly on other platforms: this reads low for China.", last,
                 pushes={c: C.ser(m) for c, m in d["pushes"].items()}, developers={c: C.ser(m) for c, m in d["developers"].items()},
                 not_yet={"from": nxt, "why": "GitHub publishes with a lag of about two quarters"})


def blocks(ctx):
    return {"c1_pct_country": b_pct(ctx), "c1_ai_papers_country": b_ai_papers(ctx), "c1_best_model_country": b_best_model(ctx),
            "c1_open_closed": b_open_closed(ctx), "c1_notable_country": b_notable(ctx), "c1_dev_country": b_dev(ctx)}

"""Chapter 6 — owners: Orange Book patents per drug and late patents (monthly snapshot kept), Federal Register rules on AI, music and games (reported)."""
import csv
import datetime as dt
import io
import json
import re
import statistics
import urllib.parse
import zipfile
from collections import Counter, defaultdict
from pathlib import Path

from . import common as C

OB_URL = "https://www.fda.gov/media/76860/download"
SNAP_DIR = C.DATA / "orange-snapshots"
FR = "https://www.federalregister.gov/api/v1/documents.json?"
FR_AGENCIES = ("patent-and-trademark-office", "copyright-office-library-of-congress")


def _tab(z, name):
    return list(csv.DictReader(io.StringIO(z.read(name).decode("latin-1")), delimiter="~"))


def _d(s):
    return dt.datetime.strptime(s.strip(), "%b %d, %Y").date()


def summarise_orange(zbytes):
    """Orange Book zip -> the numbers the blocks need. Rows repeat per strength, so everything counts distinct drug × patent pairs."""
    z = zipfile.ZipFile(io.BytesIO(zbytes))
    pat, prod = _tab(z, "patent.txt"), _tab(z, "products.txt")
    owner, appr, prior = {}, {}, set()
    for r in prod:
        if r["Appl_Type"] != "N":
            continue
        a = r["Appl_No"]
        owner.setdefault(a, r["Applicant_Full_Name"].strip())
        try:
            d = _d(r["Approval_Date"])
            if a not in appr or d < appr[a]:
                appr[a] = d
        except Exception:  # noqa: BLE001 — "Approved Prior to Jan 1, 1982"
            prior.add(a)
    for a in prior:
        appr.setdefault(a, dt.date(1981, 12, 31))
    first_sub, expiry, by_app = {}, {}, defaultdict(set)
    for r in pat:
        if r["Appl_Type"] != "N":
            continue
        a, p = r["Appl_No"], r["Patent_No"].replace("*PED", "").strip()
        k = (a, p)
        by_app[a].add(p)
        try:
            s = _d(r["Submission_Date"])
            if k not in first_sub or s < first_sub[k]:
                first_sub[k] = s
        except Exception:  # noqa: BLE001
            first_sub.setdefault(k, None)
        try:
            e = _d(r["Patent_Expire_Date_Text"])
            if k not in expiry or e > expiry[k]:
                expiry[k] = e
        except Exception:  # noqa: BLE001
            pass
    if len(by_app) < 500:
        raise ValueError(f"Orange Book: only {len(by_app)} drugs with patents")
    n = sorted(len(v) for v in by_app.values())
    pairs = sum(n)
    holders = Counter()
    for a, v in by_app.items():
        holders[owner.get(a, "?")] += len(v)
    tot = sum(holders.values())
    last_exp = defaultdict(list)
    for (a, p), e in expiry.items():
        last_exp[a].append(e)
    calendar = Counter(max(v).year for v in last_exp.values())
    exp_pairs = Counter(e.year for e in expiry.values())
    sub, late, lag, first_y, ntot = Counter(), Counter(), defaultdict(list), Counter(), Counter()
    for (a, p), s in first_sub.items():
        sub[s.year if s else 0] += 1
        if s and a in appr:
            g = (s - appr[a]).days / 365.25
            ntot[s.year] += 1
            lag[s.year].append(g)
            late[s.year] += g >= 5
            first_y[s.year] += g < 1
    return {"drugs": len(by_app), "patents": len(set().union(*by_app.values())), "pairs": pairs,
            "median": statistics.median(n), "mean": round(statistics.mean(n), 2), "p90": n[int(len(n) * 0.9)],
            "top10_share": round(100 * sum(c for _, c in holders.most_common(10)) / tot, 1),
            "holders_top": [{"holder": k, "pairs": c} for k, c in holders.most_common(10)],
            "calendar": {str(y): c for y, c in sorted(calendar.items())}, "expiring_pairs": {str(y): c for y, c in sorted(exp_pairs.items())},
            "added": {str(y): c for y, c in sorted(sub.items())},
            "late": {str(y): {"n": ntot[y], "late5": late[y], "first_year": first_y[y], "median_lag_years": round(statistics.median(lag[y]), 1)} for y in sorted(ntot) if y >= 2010}}


def fetch_orange(ctx):
    s = summarise_orange(C.http(OB_URL, timeout=180))
    SNAP_DIR.mkdir(exist_ok=True)
    snap = {"month": ctx.today.strftime("%Y-%m"), "read": ctx.today.isoformat(), **{k: s[k] for k in ("drugs", "patents", "pairs", "calendar", "added")}}
    (SNAP_DIR / (snap["month"] + ".json")).write_text(json.dumps(snap, separators=(",", ":"), sort_keys=True) + "\n")  # the history: expired listings vanish from the FDA file
    return s


def fr_docs(agency):
    out, page = [], 1
    while page <= 5:
        q = [("conditions[term]", '"artificial intelligence"'), ("conditions[agencies][]", agency), ("per_page", 100), ("page", page), ("order", "oldest"),
             ("fields[]", "title"), ("fields[]", "type"), ("fields[]", "publication_date"), ("fields[]", "html_url"), ("fields[]", "agency_names")]
        d = C.http_json(FR + urllib.parse.urlencode(q))
        out += d.get("results", [])
        if page >= int(d.get("total_pages") or 1):
            break
        page += 1
        C.sleep(1)
    return out


def fetch_fedreg(ctx):
    docs = []
    for ag in FR_AGENCIES:
        docs += fr_docs(ag)
        C.sleep(1)
    seen, out = set(), []
    for x in docs:
        if x["html_url"] in seen:
            continue
        seen.add(x["html_url"])
        out.append({"date": x["publication_date"], "title": x["title"], "type": x["type"], "agency": ", ".join(x.get("agency_names") or []), "url": x["html_url"]})
    if not out:
        raise ValueError("Federal Register: nothing returned")
    return {"documents": sorted(out, key=lambda z: z["date"])}


SOURCES = (("orange_zip", 7, fetch_orange), ("fedreg_ai", 7, fetch_fedreg))


def snapshots(snap_dir=None):
    out = []
    for f in sorted(Path(snap_dir or SNAP_DIR).glob("20??-??.json")):
        try:
            s = json.loads(f.read_text())
            out.append({"p": s["month"], "drugs": s["drugs"], "patents": s["patents"], "pairs": s["pairs"]})
        except Exception:  # noqa: BLE001
            pass
    return out


def b_patents(ctx):
    d = ctx.data("orange_zip")
    if not d:
        return None
    snaps = snapshots(getattr(ctx, "snap_dir", None))
    return C.env(ctx, ["orange_zip"], "measured", "patents on each approved drug (US)", "distinct drug × patent pairs (rows repeat per strength and are not counted)", "snapshot",
                 C.src("FDA Orange Book", "https://www.fda.gov/drugs/drug-approvals-and-databases/orange-book-data-files", "public domain"),
                 "US only. Rows repeat per strength, so we count drug × patent. Expired listings vanish: snapshots are kept from December 2026.",
                 snaps[-1]["p"] if snaps else ctx.today.strftime("%Y-%m"),
                 now={"drugs": d["drugs"], "patents": d["patents"], "pairs": d["pairs"], "median_per_drug": d["median"], "mean_per_drug": d["mean"],
                      "p90_per_drug": d["p90"], "top10_holder_share": d["top10_share"]},
                 snapshots=snaps, holders_top=d["holders_top"])


def b_late(ctx):
    d = ctx.data("orange_zip")
    if not d:
        return None
    cur = str(ctx.today.year)
    ys = [dict({"p": y}, **v, **({"partial": True} if y == cur else {})) for y, v in sorted(d["late"].items()) if "2014" <= y <= cur]
    since = [v for v in ys if "2020" <= v["p"] <= cur]
    share = round(100 * sum(v["late5"] for v in since) / sum(v["n"] for v in since)) if since else None
    return C.env(ctx, ["orange_zip"], "still-running", "late patents on old drugs", "distinct drug × patent pairs first listed in the year", "year",
                 C.src("FDA Orange Book", "https://www.fda.gov/drugs/drug-approvals-and-databases/orange-book-data-files", "public domain"),
                 "Late = listed 5 or more years after the drug's approval: the closest open ruler of “evergreening”. No AI signal in it yet.", cur,
                 years=ys, late_share_since_2020=share)


AI_TERM = re.compile(r"\bartificial intelligence\b|\bAI\b|\bmachine learning\b", re.I)
OWN_TERM = re.compile(r"inventor|invention|patent(?!\s+and\s+trademark)|copyright|authorship|intellectual property|ownership|prior art|\bIP\b", re.I)
AGENCY_NAMES = re.compile(r"patent and trademark office|patent cases|copyright office", re.I)


def relevant(title):
    """the rule: the title names artificial intelligence AND names authorship, inventorship, ownership or a right (patent, copyright, IP, prior art).
    The agency's own name does not count as a right ('Patent and Trademark Office')."""
    return bool(AI_TERM.search(title) and OWN_TERM.search(AGENCY_NAMES.sub("", title)))


def b_rules(ctx):
    d = ctx.data("fedreg_ai")
    if not d:
        return None
    h = C.handkept()["c6_ai_rules"]
    allow, deny = {x["url"] for x in h["allow"]}, {x["url"] for x in h["deny"]}
    raw = d["documents"]
    keep = [dict(x, source="federal-register", via="allow" if x["url"] in allow else "rule") for x in raw
            if x["url"] in allow or (x["url"] not in deny and relevant(x["title"]))]
    courts = [{"date": x["date"], "title": x["text"], "type": "Court", "agency": None, "url": x["url"], "source": "hand-kept", "via": "hand-kept", "read": h["read"]} for x in h["dockets"]]
    docs = sorted(keep + courts, key=lambda z: (z["date"], z["url"]))
    cnt = Counter(x["date"][:4] for x in keep)
    cur = str(ctx.today.year)
    return C.env(ctx, ["fedreg_ai"], "measured", "rulings and notices on who owns what an AI makes, from the patent and copyright offices and the courts", "documents", "event",
                 C.src("Federal Register API v1; court dockets kept by hand", "https://www.federalregister.gov/developers/documentation/api/v1", "public domain"),
                 "Law arrives as events, not as a series. Kept: titles that name AI and a right (patent, copyright, inventorship). The raw search is raw_hits.", docs[-1]["date"],
                 documents=docs, raw_hits=len(raw), federal_register_kept=len(keep),
                 count_by_year=[dict({"p": y, "v": cnt[y]}, **({"partial": True} if y == cur else {})) for y in sorted(cnt)],
                 relevance_rule="title names artificial intelligence (or AI, machine learning) AND a right: inventor, invention, patent, copyright, authorship, intellectual property, ownership, prior art; "
                                "the agency's own name does not count; hand-kept allow and deny lists settle the rest")


def b_media(ctx):
    h = C.handkept()["c6_reported_media"]
    return C.env(ctx, [], "reported", "AI share of new music and games", "percent", "event",
                 C.src("Deezer newsroom; volunteer counts of Steam disclosures", h["music"][0]["url"], "links only"),
                 "Reported or self-disclosed, not our count. Two counts of Steam differ by about ten points.", h["music"][-1]["date"], **h)


def blocks(ctx):
    return {"c6_orange_patents": b_patents(ctx), "c6_orange_late": b_late(ctx), "c6_ai_rules": b_rules(ctx), "c6_reported_media": b_media(ctx)}

"""Chapter 7 — what is next: patent expiry calendar, the drug-patents projection, open-access share, human Wikipedia visits, and the hand-kept law table and models."""
import datetime as dt
import urllib.parse

from . import common as C
from .ch1 import oa_group


def fetch_oa_share(ctx):
    y = ctx.today.year
    return {"all": oa_group(f"type:article,publication_year:2012-{y}"), "oa": oa_group(f"type:article,is_oa:true,publication_year:2012-{y}")}


def fetch_wiki(ctx):
    end = ctx.today.replace(day=1).strftime("%Y%m%d00")
    d = C.http_json("https://wikimedia.org/api/rest_v1/metrics/pageviews/aggregate/en.wikipedia/all-access/user/monthly/2015070100/" + end)
    out = {i["timestamp"][:4] + "-" + i["timestamp"][4:6]: int(i["views"]) for i in d["items"]}
    if len(out) < 100:
        raise ValueError(f"Wikimedia: only {len(out)} months")
    return {"months": out}


SOURCES = (("oa_share", 7, fetch_oa_share), ("wiki_views", 7, fetch_wiki))


def b_expiry(ctx):
    d = ctx.data("orange_zip")
    if not d:
        return None
    cur = ctx.today.year
    ys = [dict({"p": y, "v": v}, **({"partial": True} if int(y) == cur else {})) for y, v in sorted(d["calendar"].items()) if cur <= int(y) <= 2045]
    ex = [dict({"p": y, "v": v}, **({"partial": True} if int(y) == cur else {})) for y, v in sorted(d["expiring_pairs"].items()) if cur <= int(y) <= 2045]
    return C.env(ctx, ["orange_zip"], "measured", "medicines losing their last patent, by year", "drugs whose last listed patent expires in the year", "year",
                 C.src("FDA Orange Book", "https://www.fda.gov/drugs/drug-approvals-and-databases/orange-book-data-files", "public domain"),
                 "A schedule on file. Extensions and new listings move it.", ys[-1]["p"] if ys else None, years=ys, expiring_pairs=ex)


def b_projection(ctx):
    d = ctx.data("orange_zip")
    if not d:
        return None
    last = ctx.today.year - 1
    added = {int(y): v for y, v in d["added"].items() if y != "0"}
    if last not in added or last - 5 not in added:
        return None
    rate = (added[last] / added[last - 5]) ** (1 / 5) - 1
    obs = [{"p": str(y), "v": added[y]} for y in range(2014, last + 1) if y in added]
    proj, v = [], added[last]
    for k in range(1, 7):
        v *= 1 + rate
        proj.append({"ahead": k, "v": round(v), "proj": True})
    return C.env(ctx, ["orange_zip"], "projection", "drug patents added a year, continued at the last five years' rate", "distinct drug × patent pairs first listed in the year", "year",
                 C.src("FDA Orange Book (the rate is ours)", "https://www.fda.gov/drugs/drug-approvals-and-databases/orange-book-data-files", "public domain"),
                 "A straight continuation of the last five years' rate: a projection, not a forecast.", str(last),
                 observed=obs, projected=proj, last_measured=str(last), basis={"from": str(last - 5), "to": str(last), "rate_pct_a_year": round(100 * rate, 1)},
                 method="compound growth of the yearly count between the two basis years, continued; points are indexed by years ahead of the last measured year, not by calendar year")


def b_oa(ctx):
    d = ctx.data("oa_share")
    if not d:
        return None
    cur = str(ctx.today.year)
    ys = [dict({"p": y, "v": round(100 * d["oa"].get(y, 0) / n, 1), "oa": d["oa"].get(y, 0), "all": n}, **({"partial": True} if y == cur else {}))
          for y, n in sorted(d["all"].items()) if n and y <= cur]
    return C.env(ctx, ["oa_share"], "still-running", "open-access share of new papers", "percent of journal articles free to read", "year",
                 C.src("OpenAlex", "https://api.openalex.org/works?filter=is_oa:true", "CC0"), "Free to read is not free to reuse.", cur, years=ys)


def b_wiki(ctx):
    d = ctx.data("wiki_views")
    if not d:
        return None
    cur = ctx.today.strftime("%Y-%m")
    mo = {k: v for k, v in d["months"].items() if k <= cur}
    ms = C.ser(mo, partial=cur)
    last = [x for x in ms if not x.get("partial")][-1]
    ch = {"from": "2022-11", "to": last["p"], "pct": round(100 * (last["v"] / mo["2022-11"] - 1), 1)} if "2022-11" in mo else None
    return C.env(ctx, ["wiki_views"], "still-running", "human visits to Wikipedia", "page views by users (agent=user), English Wikipedia, all access", "month",
                 C.src("Wikimedia REST API (pageviews)", "https://wikimedia.org/api/rest_v1/metrics/pageviews", "CC0"),
                 "Visits, not edits.", ms[-1]["p"], months=ms, change=ch)


def b_owned(ctx):
    h = C.handkept()["c7_may_be_owned"]
    return C.env(ctx, [], "reported", "what may be owned, field by field", "table", "event",
                 C.src("US patent manual §2106 · European Patent Convention Art. 52", h["rows"][0]["url"], "links only"),
                 "Law, not data: it says what may be patented, not what is.", h["read"], rows=[dict(r, read=h["read"]) for r in h["rows"]])


def b_order(ctx):
    h = C.handkept()["c7_model_order"]
    return C.env(ctx, [], "model", "the order in which fields fall: what a machine can check, AI takes first", "order", "event",
                 C.src("this page's own model", "https://veraldar.org/world-tree.html#evolution", "CC BY 4.0"),
                 "Can be proven wrong: physics has to bend before biology does.", h["read"], rule=h["rule"], fields=h["fields"])


def b_branches(ctx):
    h = C.handkept()["c7_model_branches"]
    o = ctx.out
    trips = []

    def add(n, name, lean, kind, text, ref=None, **kw):
        trips.append(dict({"n": n, "name": name, "lean": lean, "kind": kind, "text": text}, **({"ref": ref} if ref else {}), **kw))
    oc, pr, ex, so, wk, oa = (o.get(k) for k in ("c1_open_closed", "c7_drug_projection", "c7_orange_expiry", "c3_stackoverflow", "c7_wiki_visits", "c7_oa_share"))
    if oc:
        a, b = oc["lag_months"]["open_behind_closed_2025_03"], oc["lag_months"]["open_behind_closed"]
        add(1, "the open gap", "enclosed" if b > a else "shared", "measured", f"best open model behind the best closed: {a} → {b} months", {"block": "c1_open_closed", "path": "lag_months"})
    if pr and ex and pr["observed"]:
        ob = {x["p"]: x["v"] for x in pr["observed"]}
        due = [x["v"] for x in ex["expiring_pairs"] if int(x["p"]) <= ctx.today.year + 9]
        avg = round(sum(due) / len(due)) if due else None
        y0, y1 = pr["basis"]["from"], pr["basis"]["to"]
        if avg:
            add(2, "the medicine fence", "enclosed" if ob[y1] > avg else "shared", "measured", f"drug patents added a year: {ob[y0]} → {ob[y1]} · falling due: about {avg}", {"block": "c7_drug_projection"})
    for r in h["reported_tripwires"]:
        add(r["n"], r["name"], r["lean"], "reported", r["text"], None, url=r["url"], date=r["date"])
    if so and so.get("change") and wk and wk.get("change"):
        s, w = so["change"]["pct"], wk["change"]["pct"]
        add(5, "the commons people wrote", "enclosed" if s < -10 and w < -10 else "shared", "measured",
            f"Stack Overflow questions {s:+.0f}% · Wikipedia visits {w:+.0f}% since Nov 2022".replace("-", "−"), {"block": "c3_stackoverflow"})
    if oa:
        fin = [x for x in oa["years"] if not x.get("partial") and x["p"] >= "2015"]
        first, last = fin[0], fin[-1]
        add(6, "open papers", "shared" if last["v"] >= 50 else "enclosed", "measured", f"free to read: {first['v']:.0f}% ({first['p']}) → {last['v']:.0f}% ({last['p']}) of articles", {"block": "c7_oa_share"})
    trips.sort(key=lambda t: t["n"])
    lean = {"enclosed": sum(t["lean"] == "enclosed" for t in trips), "shared": sum(t["lean"] == "shared" for t in trips)}
    return C.env(ctx, [], "model", "six tripwires and two branches", "lean", "event", C.src("this page's own model", "https://veraldar.org/world-tree.html#evolution", "CC BY 4.0"),
                 "States conditions, never dates. A reading of six counts, not a forecast.", h["read"], tripwires=trips, branches=h["branches"], lean_count=lean,
                 rule="a tripwire leans “enclosed” when its count moves toward ownership by a few, “shared” when it stays open; the lean is recomputed from the counts each night")


def blocks(ctx):
    got = {"c7_orange_expiry": b_expiry(ctx), "c7_drug_projection": b_projection(ctx), "c7_oa_share": b_oa(ctx), "c7_wiki_visits": b_wiki(ctx),
           "c7_may_be_owned": b_owned(ctx), "c7_model_order": b_order(ctx)}
    ctx.out.update({k: v for k, v in got.items() if v})
    got["c7_model_branches"] = b_branches(ctx)
    return got

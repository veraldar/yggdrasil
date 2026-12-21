"""evolution v2 blocks (docs/evolution-v2-contract.md): every block from offline fixtures, stale stamps, caps, the envelope contract."""
import contextlib
import csv
import datetime as dt
import importlib
import io
import json
import re
import sys
import zipfile
from pathlib import Path

import pytest

SCRIPTS = Path(__file__).resolve().parent.parent / "scripts"
sys.path.insert(0, str(SCRIPTS))
C = importlib.import_module("evo2.common")
E = importlib.import_module("evo2.epoch")
ch1, ch2, ch3, ch4, ch5, ch6, ch7 = (importlib.import_module("evo2.ch%d" % i) for i in range(1, 8))
V2 = importlib.import_module("evolution_v2")
TODAY = dt.date(2026, 12, 21)
KINDS = {"measured", "still-running", "not-published-yet", "reported", "projection", "model"}


# ------------------------------------------------------------------ the fake network
class Net:
    def __init__(self, routes):
        self.routes, self.calls = routes, []

    @contextlib.contextmanager
    def open_url(self, url, accept=None, timeout=90):
        self.calls.append(url)
        for key, body in self.routes:
            if key in url:
                b = body(url) if callable(body) else body
                if isinstance(b, Exception):
                    raise b
                yield io.BytesIO(b if isinstance(b, bytes) else b.encode())
                return
        raise AssertionError("no fake route for " + url)


def rows_csv(header, rows):
    s = io.StringIO()
    w = csv.writer(s)
    w.writerow(header)
    w.writerows(rows)
    return s.getvalue()


@pytest.fixture(autouse=True)
def quiet(monkeypatch):
    monkeypatch.setattr(C, "sleep", lambda s: None)


def install(monkeypatch, routes):
    n = Net(routes)
    monkeypatch.setattr(C, "open_url", n.open_url)
    return n


def ctx_with(**src):
    c = C.Ctx(TODAY, {}, 600, save=None)
    for k, v in src.items():
        c.src[k] = {"fetched": TODAY.isoformat(), "data": v, "error": None}
    return c


# ------------------------------------------------------------------ fixtures of each source
def eci_csv():
    rows = []
    for i in range(70):  # alternating US / China / open Chinese models, rising index
        d = (dt.date(2024, 1, 1) + dt.timedelta(days=15 * i)).isoformat()
        if i % 3 == 0:
            rows.append([f"US{i}", f"US{i}", 100 + i * 1.2, 0, 0, d, "OpenAI", "United States of America", "API access", "Closed weights", ""])
        elif i % 3 == 1:
            rows.append([f"CN{i}", f"CN{i}", 95 + i * 1.1, 0, 0, d, "DeepSeek", "China", "Open weights (unrestricted)", "Open weights", ""])
        else:
            rows.append([f"CC{i}", f"CC{i}", 90 + i * 1.0, 0, 0, d, "Alibaba", "China", "API access", "Closed weights", ""])
    return rows_csv(["Model", "Display name", "eci", "eci_ci_low", "eci_ci_high", "date", "Organization", "Country (of organization)", "Model accessibility", "Accessibility group", "model_versions"], rows)


def notable_csv():
    rows = [["m%d" % i, "X", "%d-06-01" % (2015 + i % 12), "United States of America" if i % 3 else "China"] for i in range(60)]
    return rows_csv(["Model", "Organization", "Publication date", "Country (of organization)"], rows)


def bench_zip():
    z = io.BytesIO()
    with zipfile.ZipFile(z, "w") as f:
        def put(name, col, vals, datecol="Release date", extra=None):
            f.writestr(name, rows_csv(["Model version", datecol, col], [[f"m{i}", d, v] for i, (d, v) in enumerate(vals)]))
        put("frontiermath_tiers_1_3_v2.csv", "Best score (across scorers)", [("2025-01-01", 0.1), ("2026-01-01", 0.9)])
        put("frontiermath_tier_4_v2.csv", "Best score (across scorers)", [("2025-01-31", 0.0), ("2025-06-01", 0.05), ("2026-09-30", 1.0)])
        put("frontiermath_erdos.csv", "Best score (across scorers)", [("2026-04-23", 0.0), ("2026-12-11", 0.3)])
        put("critpt_v2_external.csv", "Accuracy", [("2025-09-01", 0.057), ("2026-11-09", 0.86)])
        put("swe_bench_verified.csv", "Best score (across scorers)", [("2024-03-01", 0.0196), ("2026-04-16", 0.83)])
        put("gpqa_diamond.csv", "Best score (across scorers)", [("2023-01-01", 0.3), ("2026-11-17", 0.97)])
        put("metr_time_horizons_external.csv", "Time horizon", [(f"{2023 + i // 12}-{i % 12 + 1:02d}-01", 2 * 1.2 ** i) for i in range(40)])
    return z.getvalue()


OECD_W = rows_csv(["PATENT_AUTHORITIES", "REF_AREA", "WIPO", "TIME_PERIOD", "OBS_VALUE"],
                  [["9P50_1", c, w, y, v * f] for c, v in (("CHN", 100), ("USA", 90)) for y in range(2015, 2024) for w, f in (("_T", 1), ("WIPO_13", .1), ("WIPO_16", .05), ("WIPO_01", .2))
                   for v in [v + (y - 2015) * (12 if c == "CHN" else 2)]])
OECD_AI = rows_csv(["PATENT_AUTHORITIES", "REF_AREA", "WIPO", "TIME_PERIOD", "OBS_VALUE"], [["9P50_1", c, "_Z", y, 10 + y - 2015] for c in ("CHN", "USA") for y in range(2015, 2024)])
IG = lambda col: rows_csv([col, "iso2_code", "year", "quarter"], [[1000 * (i + 1), cc, 2025 + (i + 3) // 4, (i + 3) % 4 + 1] for cc in ("US", "CN", "XX") for i in range(6)])


def oa_json(url):
    years = {str(y): 1000 + (y - 2012) * 10 for y in range(2012, 2027)}
    if "is_oa:true" in url:
        years = {y: v // 2 for y, v in years.items()}
    return json.dumps({"group_by": [{"key": y, "count": v} for y, v in years.items()]})


ARXIV = lambda url: '<feed xmlns:opensearch="x"><opensearch:totalResults xmlns:opensearch="http://a9.com/-/spec/opensearch/1.1/">%d</opensearch:totalResults></feed>' % (50 if "tool" in url else 200)


def gh_json(url):
    return json.dumps({"total_count": 100 if "Co-Authored-By" in url or "Co-authored" in url or "noreply" in url or "Generated" in url else 1000, "incomplete_results": False})


PUBMED = lambda url: json.dumps({"esearchresult": {"count": "1000" if "hasabstract" in url and "delve" not in url else "5"}})
SO = lambda url: json.dumps({"total": 777})
RW = rows_csv(["RetractionDate", "RetractionNature", "Reason"],
              [[f"1/1/{2015 + i % 12} 0:00", "Retraction", "+Paper Mill;+Computer-Aided Content or Computer-Generated Content" if i % 5 == 0 else "+Error in Data"] for i in range(11000)])
YAML = "\n".join('- number: "%d"\n  status:\n    state: "%s"\n    last_update: "2026-0%d-01"\n  informal_status:\n    state: "%s"\n    last_update: "2025-0%d-15"\n' %
                 (i, "proved (Lean)" if i % 2 else "open", i % 9 + 1, "proved" if i % 2 else "open", i % 9 + 1) for i in range(1, 801))
WIKI = "**The wiki is no longer updated. The latest data is as of Jun 30, 2026.**\n\n## 1. Primary contributions\n\n### 1(a)\n\n| Problem | AI | Date | Outcome |\n| - | - | - | - |\n" \
       "| [[38]](https://www.erdosproblems.com/38) | GPT | 25 Apr, 2026 | 🟢 Full solution\n| [[90]](https://www.erdosproblems.com/90) | A | 20 May, 2026 | 🟢 Full solution\n| [[90]](https://www.erdosproblems.com/90) | B | 26 May, 2026 | 🟢 Full solution\n| [[11]](u) | C | 24 Jan, 2026 | 🔴 Incorrect claim made\n\n## 2. Secondary\n| [[5]](u) | D | 1 Jan, 2026 | 🟢 Full solution\n"
CT = lambda url: json.dumps({"totalCount": 4842, "studies": [{"protocolSection": {"identificationModule": {"nctId": "NCT01", "briefTitle": "t"}, "statusModule": {"overallStatus": "RECRUITING", "startDateStruct": {"date": "2026-09-09"}},
                                                                                          "sponsorCollaboratorsModule": {"leadSponsor": {"name": "S"}}, "designModule": {"phases": ["PHASE3"]}}}]})
FR_ = json.dumps({"results": [{"title": "Revised Inventorship Guidance", "type": "Notice", "publication_date": "2025-11-28", "html_url": "https://fr/1", "agency_names": ["Patent and Trademark Office"]}], "total_pages": 1})
WV = json.dumps({"items": [{"timestamp": "%d%02d0100" % (2015 + (6 + i) // 12, (6 + i) % 12 + 1), "views": 7_000_000_000 - i * 5_000_000} for i in range(138)]})


def orange_zip(n=520):
    pat, prod = [], []
    for i in range(n):
        a = "N%05d" % i
        appr = dt.date(2005 + i % 20, 3, 1)
        prod.append(["N", a, "Holder %d" % (i % 7), "Drug%d" % i, appr.strftime("%b %d, %Y")])
        prod.append(["N", a, "Holder %d" % (i % 7), "Drug%d" % i, appr.strftime("%b %d, %Y")])  # a second strength: rows repeat
        for j in range(1 + i % 4):
            p = "%d" % (7000000 + i * 10 + j)
            sub = (appr + dt.timedelta(days=400 * j + 30)).strftime("%b %d, %Y")
            exp = dt.date(2027 + (i + j) % 15, 6, 1).strftime("%b %d, %Y")
            for _ in range(2):  # repeated per strength
                pat.append(["N", a, p + ("*PED" if j == 3 else ""), exp, sub])
    z = io.BytesIO()
    with zipfile.ZipFile(z, "w") as f:
        f.writestr("patent.txt", "~".join(["Appl_Type", "Appl_No", "Patent_No", "Patent_Expire_Date_Text", "Submission_Date"]) + "\n" + "\n".join("~".join(r) for r in pat))
        f.writestr("products.txt", "~".join(["Appl_Type", "Appl_No", "Applicant_Full_Name", "Trade_Name", "Approval_Date"]) + "\n" + "\n".join("~".join(r) for r in prod))
    return z.getvalue()


ROUTES = [("eci_scores.csv", eci_csv()), ("notable_ai_models.csv", notable_csv()), ("benchmark_data.zip", bench_zip()),
          ("DF_PATENTS_WIPO", OECD_W), ("DF_PATENTS,", OECD_AI), ("git_pushes.csv", IG("git_pushes")), ("developers.csv", IG("developers")),
          ("api.openalex.org", oa_json), ("export.arxiv.org", ARXIV), ("api.github.com/search/commits", gh_json), ("eutils.ncbi", PUBMED),
          ("api.stackexchange.com", SO), ("retraction_watch.csv", RW), ("problems.yaml", YAML), ("AI-contributions", WIKI),
          ("clinicaltrials.gov/api", CT), ("fda.gov/media", orange_zip()), ("federalregister.gov/api", FR_), ("wikimedia.org", WV)]


# ------------------------------------------------------------------ pure pieces
def test_records_and_lag():
    rows = [("2024-01-01", 10, "a"), ("2024-02-01", 8, "b"), ("2024-03-01", 12, "c")]
    r = E.records(rows)
    assert [x["model"] for x in r] == ["a", "c"]
    lead = [{"p": "2024-01-01", "v": 10}, {"p": "2024-06-01", "v": 20}]
    foll = [{"p": "2024-09-01", "v": 15}]
    assert E.lag_months(lead, foll, "2024-12-01") == round((dt.date(2024, 12, 1) - dt.date(2024, 6, 1)).days / 30.44, 1)


def test_doubling_months():
    s = [{"p": f"2025-{m:02d}-01", "v": 2.0 ** (m / 4)} for m in range(1, 13)]
    assert E.doubling_months(s) == 4.0
    assert E.doubling_months(s[:2]) is None


def test_sample_months_and_day():
    assert ch3.sample_day(2026, 12) == dt.date(2026, 12, 16)
    ms = ch3.sample_months(dt.date(2026, 12, 21))
    assert ms[0] == (2023, 1) and (2024, 10) in ms and (2024, 11) not in ms and ms[-1] == (2026, 12)
    assert (2026, 12) not in ch3.sample_months(dt.date(2026, 12, 15))  # the sample day has not passed yet


def test_agent_commit_share_uses_complete_windows_only():
    w = {}
    for hh, (t, s) in {"03": (1000, 10), "15": (3000, 30)}.items():
        w[f"2026-11|{hh}|total"] = {"day": "2026-11-18", "n": t}
        w[f"2026-11|{hh}|claude"] = {"day": "2026-11-18", "n": s}
    w["2026-10|03|total"] = {"day": "2026-10-14", "n": 500}  # a month with only half its pair: not drawn
    w["2026-11|03|any_coauthor"] = {"day": "x", "n": 20}
    w["2026-11|15|any_coauthor"] = {"day": "x", "n": 40}
    b = ch3.b_agent_commits(ctx_with(gh_commits={"windows": w}))
    assert [m["p"] for m in b["months"]] == ["2026-11"] and b["months"][0]["v"] == 1.0
    assert b["signatures_latest"]["any_coauthor"] == 60 and "partial" not in b["months"][0]


def test_wikipedia_and_stackoverflow_change():
    c = ctx_with(so_questions={"months": {"2022-11": 100000, "2026-11": 1000, "2026-12": 5}})
    b = ch3.b_so(c)
    assert b["change"] == {"from": "2022-11", "to": "2026-11", "pct": -99.0} and b["months"][-1]["partial"]


def test_parse_problems_and_wiki():
    probs = ch5.parse_problems(YAML)
    assert len(probs) == 800 and probs[0]["state"] == "proved (Lean)" and probs[0]["informal"] == "proved"
    w = ch5.parse_wiki(WIKI)
    assert w["full_first"] == {"38": "2026-04-25", "90": "2026-05-20"}  # the earliest per problem, section 1 only
    assert "no longer updated" in w["note"]


def test_orange_counts_pairs_not_rows():
    s = ch6.summarise_orange(orange_zip(520))
    assert s["drugs"] == 520 and s["pairs"] == sum(1 + i % 4 for i in range(520))  # rows repeat per strength, pairs do not
    assert s["patents"] == s["pairs"]
    assert sum(s["added"].values()) == s["pairs"] and sum(s["calendar"].values()) == 520
    assert s["late"]["2010"]["n"] >= 0 and all(v["late5"] <= v["n"] for v in s["late"].values())


def test_projection_is_indexed_by_years_ahead():
    c = ctx_with(orange_zip={"added": {"2020": 658, "2024": 812, "2025": 909, "2026": 732, "0": 157}, "calendar": {}, "expiring_pairs": {}})
    b = ch7.b_projection(c)
    assert b["last_measured"] == "2025" and b["basis"]["rate_pct_a_year"] == 6.7
    assert [x["ahead"] for x in b["projected"]] == [1, 2, 3, 4, 5, 6] and all(x["proj"] and "p" not in x for x in b["projected"])
    assert b["projected"][0]["v"] == round(909 * (909 / 658) ** 0.2)
    assert [x["p"] for x in b["observed"]][-1] == "2025"


def test_rw_summary():
    s = ch4.summarise_rw(io.StringIO(RW))
    assert sum(s["total"].values()) == 11000 and s["machine"]["2015"] > 0 and s["mill"]["2015"] > 0


def test_spike_flag():
    rows = [{"p": str(y), "v": v} for y, v in zip(range(2019, 2024), (1, 1, 5, 1, 1))] + [{"p": "2024", "v": 9, "partial": True}]
    ch4.flag_spikes(rows)
    assert [r.get("spike") for r in rows] == [None, None, True, None, None, None]


# ------------------------------------------------------------------ sources: failure, stale, caps
def test_failed_source_keeps_last_good_and_stamps(monkeypatch):
    install(monkeypatch, [("eci_scores.csv", eci_csv()), ("notable_ai_models.csv", notable_csv())])
    cache = {}
    c = C.Ctx(TODAY, cache, 600)
    c.source("epoch_eci", 1, E.fetch_eci)
    good = json.dumps(c.data("epoch_eci"))
    install(monkeypatch, [("eci_scores.csv", OSError("down"))])
    c2 = C.Ctx(TODAY + dt.timedelta(days=2), cache, 600)
    c2.source("epoch_eci", 1, E.fetch_eci)
    assert json.dumps(c2.data("epoch_eci")) == good and c2.src["epoch_eci"]["error"]["why"].startswith("OSError")
    b = ch1.b_best_model(c2)
    assert b and b["stale"]["since"] == (TODAY + dt.timedelta(days=2)).isoformat() and b["fetched"] == TODAY.isoformat()
    install(monkeypatch, [("eci_scores.csv", eci_csv())])
    c3 = C.Ctx(TODAY + dt.timedelta(days=3), cache, 600)
    c3.source("epoch_eci", 1, E.fetch_eci)
    assert ch1.b_best_model(c3)["stale"] is None  # a good night clears the stamp


def test_block_missing_without_any_data():
    assert ch1.b_best_model(ctx_with()) is None and ch7.b_wiki(ctx_with()) is None


def test_a_source_not_due_is_not_fetched(monkeypatch):
    n = install(monkeypatch, [])
    c = ctx_with(ig={"pushes": {}, "developers": {}})
    c.source("ig", 7, ch1.fetch_ig)
    assert n.calls == []


def test_arxiv_backfill_resumes(monkeypatch):
    n = install(monkeypatch, [("export.arxiv.org", ARXIV)])
    monkeypatch.setattr(ch2, "AX_CAP", 30)
    cache = {}
    c = C.Ctx(TODAY, cache, 600)
    c.source("arxiv_agents", 1, ch2.fetch_arxiv_agents)
    assert len(n.calls) == 30 and "arxiv_agents" in c.report["deferred"]
    have = len(cache["src"]["arxiv_agents"]["data"]["llm_agent"]) + len(cache["src"]["arxiv_agents"]["data"]["tool_use"])
    assert have == 30 and cache["src"]["arxiv_agents"]["fetched"] is None
    monkeypatch.setattr(ch2, "AX_CAP", 500)
    c2 = C.Ctx(TODAY, cache, 600)
    c2.source("arxiv_agents", 1, ch2.fetch_arxiv_agents)
    d = cache["src"]["arxiv_agents"]["data"]
    assert len(d["llm_agent"]) == len(ch2.months_to(TODAY)) and cache["src"]["arxiv_agents"]["fetched"] == TODAY.isoformat()
    assert ch2.b_agent_papers(c2)["months"][-1]["partial"]  # the running month


def test_github_rate_limit_stops_the_night_without_losing_progress(monkeypatch):
    import urllib.error
    calls = []

    def fake(q):
        calls.append(q)
        if len(calls) > 3:
            raise ch3.RateLimited("403")
        return 1000, False
    monkeypatch.setattr(ch3, "gh_get", fake)
    cache = {}
    c = C.Ctx(TODAY, cache, 600)
    c.source("gh_commits", 1, ch3.fetch_gh_commits)
    assert c.report["failed"] == [] and len(calls) == 4  # stopped on the 4th, no failure stamp
    assert cache["src"]["gh_commits"]["fetched"] is None  # unfinished: it runs again at the next run, not "fetched today"
    assert sum(1 for k in cache["src"]["gh_commits"]["data"]["windows"] if k.startswith("2026-12|")) == 3


def test_incomplete_github_window_is_not_kept(monkeypatch):
    monkeypatch.setattr(ch3, "gh_get", lambda q: (999, True))
    c = C.Ctx(TODAY, {}, 600)
    c.source("gh_commits", 1, ch3.fetch_gh_commits)
    assert not any(k.startswith("2026-12|") for k in c.data("gh_commits")["windows"])


# ------------------------------------------------------------------ the whole thing, offline
@pytest.fixture(scope="module")
def built(tmp_path_factory):
    mp = pytest.MonkeyPatch()
    n = install(mp, ROUTES)
    mp.setattr(ch6, "SNAP_DIR", tmp_path_factory.mktemp("snap"))
    mp.setattr(ch3, "GH_CAP", 100)
    mp.setattr(ch2, "AX_CAP", 1000)
    mp.setattr(C, "sleep", lambda s: None)
    blocks, v2 = V2.build(TODAY, cache={}, fetch=True, save=False)
    yield blocks, v2, n
    mp.undo()


ALL = ["c1_pct_country", "c1_ai_papers_country", "c1_best_model_country", "c1_open_closed", "c1_notable_country", "c1_dev_country",
       "c2_agent_papers", "c2_metr_horizon", "c2_marks", "c3_agent_commits", "c3_stackoverflow", "c3_reported",
       "c4_marker_words", "c4_ai_method_field", "c4_retractions", "c5_research_tests", "c5_erdos", "c5_ai_drugs",
       "c6_orange_patents", "c6_orange_late", "c6_ai_rules", "c6_reported_media",
       "c7_orange_expiry", "c7_drug_projection", "c7_oa_share", "c7_wiki_visits", "c7_may_be_owned", "c7_model_order", "c7_model_branches"]


def test_every_block_is_built(built):
    blocks, v2, _ = built
    assert sorted(blocks) == sorted(ALL) and v2["missing"] == [] and v2["stale"] == [] and v2["blocks"] == sorted(ALL)


def test_envelope_contract(built):
    blocks, _, _ = built
    for k, b in blocks.items():
        assert b["kind"] in KINDS, k
        for f in ("what", "unit", "grain", "source", "caveat", "fetched", "through", "stale"):
            assert f in b, (k, f)
        assert set(b["source"]) == {"name", "url", "licence"} and b["source"]["url"].startswith("https://"), k
        assert 0 < len(b["caveat"]) <= 220, k
        json.dumps(b)
        assert re.match(r"\d{4}-\d\d-\d\d$", b["fetched"]), k


def test_series_shapes(built):
    blocks, _, _ = built

    def walk(x, path):
        if isinstance(x, list) and x and isinstance(x[0], dict) and "p" in x[0] and "v" in x[0]:
            ps = [i["p"] for i in x]
            assert ps == sorted(ps), path
            assert all(i["v"] is not None for i in x), path
        elif isinstance(x, dict):
            for k, v in x.items():
                walk(v, path + "/" + k)
        elif isinstance(x, list):
            for i, v in enumerate(x):
                walk(v, path + "/%d" % i)
    for k, b in blocks.items():
        walk(b, k)


def test_ch1_numbers(built):
    b = built[0]
    assert b["c1_pct_country"]["lead"]["cn_passes_us"] == "2015" or b["c1_pct_country"]["lead"]["cn_passes_us"]
    assert b["c1_pct_country"]["not_yet"]["from"] == "2024" and b["c1_pct_country"]["kind"] == "not-published-yet"
    assert b["c1_ai_papers_country"]["by_country"]["cn"][-1].get("partial")
    oc = b["c1_open_closed"]
    assert oc["open_cn_streak"]["n"] >= 1 and oc["record"] and set(oc["series"]) == {"open", "closed"}
    assert set(b["c1_dev_country"]["pushes"]) == {"us", "cn"} and b["c1_dev_country"]["not_yet"]["from"] == "2027Q2"  # the fixture runs to 2027Q1


def test_ch3_ch4_numbers(built):
    b = built[0]
    m = b["c3_agent_commits"]["months"]
    assert m[-1]["p"] == "2026-12" and m[-1]["v"] == 10.0 and m[-1]["partial"] and b["c3_agent_commits"]["claude_share_of_signatures"] == 100
    assert b["c4_marker_words"]["words"]["delve"][-1]["partial"] and b["c4_marker_words"]["words"]["delve"][0]["v"] == 0.5
    assert b["c4_ai_method_field"]["by_field"]["physics"][-1]["partial"]
    assert b["c4_retractions"]["total"][0]["p"] == "2015" and b["c4_retractions"]["machine"][-1]["p"] == "2026"


def test_ch5_ch6_ch7_numbers(built):
    b = built[0]
    t = b["c5_research_tests"]
    assert t["zero_to_100_months"] == 20 and t["now"]["math_t4"] == 100.0 and set(t["tests"]) == {"math_t13", "math_t4", "erdos", "physics", "code", "gpqa"}
    e = b["c5_erdos"]
    assert e["cumulative"][0]["baseline"] and e["ai"]["n"] == 2 and e["total_problems"] == 800
    assert b["c5_ai_drugs"]["trials"][0]["phase"] == "PHASE3" and b["c5_ai_drugs"]["search_total"] == 4842
    assert b["c6_orange_patents"]["now"]["drugs"] == 520 and b["c6_orange_patents"]["snapshots"][-1]["p"] == "2026-12"
    assert b["c6_ai_rules"]["documents"][0]["date"] == "2025-11-28" and b["c6_ai_rules"]["dockets"]
    assert b["c6_reported_media"]["kind"] == "reported" and "drawn" in b["c6_reported_media"]["games_other_count"]
    assert b["c7_wiki_visits"]["months"][-1]["partial"] and b["c7_wiki_visits"]["change"]["from"] == "2022-11"
    assert b["c7_oa_share"]["years"][0]["v"] == 50.0
    assert b["c7_drug_projection"]["kind"] == "projection" and all("ahead" in x for x in b["c7_drug_projection"]["projected"])


def test_branches_follow_the_counts(built):
    br = built[0]["c7_model_branches"]
    assert [t["n"] for t in br["tripwires"]] == [1, 2, 3, 4, 5, 6]
    assert br["lean_count"]["enclosed"] + br["lean_count"]["shared"] == 6
    assert {t["n"] for t in br["tripwires"] if t["kind"] == "reported"} == {3, 4} and all(t["url"] for t in br["tripwires"] if t["kind"] == "reported")
    assert all(t["lean"] in ("enclosed", "shared") for t in br["tripwires"])


def test_handkept_entries_have_url_and_date():
    h = C.handkept()

    def walk(x, path=""):
        if isinstance(x, dict):
            if "url" in x and isinstance(x["url"], str):
                assert x["url"].startswith("https://"), path
                assert any(k in x for k in ("date", "read", "claim_date")) or "read" in h.get(path.split("/")[1], {}), path
            for k, v in x.items():
                walk(v, path + "/" + k)
        elif isinstance(x, list):
            for i, v in enumerate(x):
                walk(v, path + "/%d" % i)
    walk({k: v for k, v in h.items() if k != "_about"}, "")
    assert [m["date"] for m in h["c2_marks"]["marks"]] == ["2021-08-10", "2022-06-21", "2022-11-30", "2023-06-13", "2024-11-25", "2025-02-24"]


def test_build_never_raises(monkeypatch):
    install(monkeypatch, [])  # every route unknown -> every fetch fails
    blocks, v2 = V2.build(TODAY, cache={}, fetch=True, save=False, only=["ch1", "ch7"])
    assert "c2_marks" not in blocks and "c7_may_be_owned" in blocks  # hand-kept blocks survive a dead network
    assert "c1_pct_country" in v2["missing"]


def test_evolution_data_merges_v2(monkeypatch):
    spec = importlib.util.spec_from_file_location("evolution_data", SCRIPTS / "evolution_data.py")
    ed = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(ed)
    monkeypatch.setattr(V2, "build", lambda today, **kw: ({"c2_marks": {"kind": "reported"}}, {"blocks": ["c2_marks"]}))
    assert ed.v2_blocks(TODAY) == {"v2": {"blocks": ["c2_marks"]}, "c2_marks": {"kind": "reported"}}
    monkeypatch.setattr(V2, "build", lambda today, **kw: 1 / 0)
    assert ed.v2_blocks(TODAY) == {}  # the cycle goes on without them

"""evolution_data.build_fields: held years (running year, catalogue jump), one-year spikes, close scales from the cache, no false zeros."""
import datetime as dt
import importlib.util
from pathlib import Path

spec = importlib.util.spec_from_file_location("evolution_data", Path(__file__).resolve().parent.parent / "scripts" / "evolution_data.py")
E = importlib.util.module_from_spec(spec)
spec.loader.exec_module(E)

BASE = {str(y): 1000 + 10 * (y - 2015) for y in range(2010, 2027)}


def run(monkeypatch, tables, cache=None, today=dt.date(2026, 12, 17)):
    monkeypatch.setattr(E, "oa_years", lambda kind, fid: dict(tables[fid]))
    monkeypatch.setattr(E, "axq_count", lambda q, a, b: 7)
    monkeypatch.setattr(E, "pm_count", lambda q, a, b: 9)
    monkeypatch.setattr(E.time, "sleep", lambda s: None)
    monkeypatch.setattr(E, "FX_CAP", 0)
    monkeypatch.setattr(E, "PM_CAP", 0)
    weeks = [dt.date(2026, 12, 7) - dt.timedelta(weeks=i) for i in range(3)][::-1]
    days = [dt.date(2026, 12, 16) - dt.timedelta(days=i) for i in range(3)][::-1]
    return E.build_fields(cache if cache is not None else {}, today, weeks, days)


def tables(**over):
    t = {fid: dict(BASE) for _, _, _, fid in E.OA_FIELDS}
    for fid, d in over.items():
        t[int(fid[1:])].update(d)
    return t


def test_running_year_held_and_spike_flagged(monkeypatch):
    F = run(monkeypatch, tables(f13={"2022": 5000}))
    assert set(F["held"]) == {"2026"}
    bio = next(x for x in F["list"] if x["key"] == "biology")
    y = {x["p"]: x for x in bio["years"]}
    assert y["2022"].get("spike") and not y["2021"].get("spike")
    assert y["2026"].get("held")
    assert bio["years"][0]["p"] == "2015"


def test_catalogue_jump_in_every_field_is_held(monkeypatch):
    t = tables()
    for d in t.values():
        d["2020"] = int(d["2019"] * 1.4)
    F = run(monkeypatch, t)
    assert "2020" in F["held"] and "catalogue" in F["held"]["2020"]
    t = tables()
    for fid, d in t.items():
        if fid != 16:  # chemistry does not jump: no catalogue change
            d["2020"] = int(d["2019"] * 1.4)
    assert "2020" not in run(monkeypatch, t)["held"]


def test_close_scales_only_what_is_cached_and_failed_openalex_keeps_cache(monkeypatch):
    cache = {"f:cs": {"m:2019-01": 100, "d:2026-12-16": 5, "d:2026-12-15": 6}, "openalex": {"ai": {"2015": 1, "2016": 2}}}
    def boom(kind, fid):
        raise OSError("down")
    monkeypatch.setattr(E, "oa_years", boom)
    monkeypatch.setattr(E, "axq_count", lambda q, a, b: 7)
    monkeypatch.setattr(E, "pm_count", lambda q, a, b: 9)
    monkeypatch.setattr(E.time, "sleep", lambda s: None)
    monkeypatch.setattr(E, "FX_CAP", 0)
    monkeypatch.setattr(E, "PM_CAP", 0)
    F = E.build_fields(cache, dt.date(2026, 12, 17), [dt.date(2026, 12, 7)], [dt.date(2026, 12, 15), dt.date(2026, 12, 16)])
    assert [x["key"] for x in F["list"]] == ["ai"]  # kept from the cache, the others never invented
    cs = F["close"]["cs"]
    assert cs["months"] == [{"p": "2019-01", "v": 100}]
    assert cs["days"][-1] == {"p": "2026-12-16", "v": 5, "partial": True, "why": "arXiv still announcing"}
    assert "partial" not in cs["days"][0]
    assert F["close"]["math"]["days"] == []  # not fetched yet: no points, never zeros
    assert "chemistry" not in F["close"]


def test_fetch_fills_newest_first_under_cap(monkeypatch):
    monkeypatch.setattr(E, "oa_years", lambda kind, fid: dict(BASE))
    monkeypatch.setattr(E, "axq_count", lambda q, a, b: 7)
    monkeypatch.setattr(E, "pm_count", lambda q, a, b: 9)
    monkeypatch.setattr(E.time, "sleep", lambda s: None)
    monkeypatch.setattr(E, "FX_CAP", 2)
    monkeypatch.setattr(E, "PM_CAP", 1)
    cache = {}
    E.build_fields(cache, dt.date(2026, 12, 17), [dt.date(2026, 12, 7)], [dt.date(2026, 12, 15), dt.date(2026, 12, 16)])
    assert cache["f:cs"] == {"d:2026-12-16": 7, "d:2026-12-15": 7}
    assert cache["f:biology"] == {"d:2026-12-16": 9}


def test_patents_split_adds_up_medicine_apart_and_cache_kept(monkeypatch):
    def fake(df, key):
        rows = []
        for a, m, d in (("9P50_1", "AP", "APPLICATION"), ("US50", "GR", "GRANT")):
            for y in ("2014", "2015", "2016"):
                if df == "DF_PATENTS_WIPO":
                    rows.append({"PATENT_AUTHORITIES": a, "MEASURE": m, "DATE_TYPE": d, "WIPO": "_T", "OECD_TECHNOLOGY_PATENT": "_Z", "TIME_PERIOD": y, "OBS_VALUE": "350"})
                    for w in range(1, 36):
                        rows.append({"PATENT_AUTHORITIES": a, "MEASURE": m, "DATE_TYPE": d, "WIPO": f"WIPO_{w:02d}", "OECD_TECHNOLOGY_PATENT": "_Z", "TIME_PERIOD": y, "OBS_VALUE": str(w)})
                else:
                    rows.append({"PATENT_AUTHORITIES": a, "MEASURE": m, "DATE_TYPE": d, "WIPO": "_Z", "OECD_TECHNOLOGY_PATENT": "AI", "TIME_PERIOD": y, "OBS_VALUE": "7"})
        return rows
    monkeypatch.setattr(E, "oecd_csv", fake)
    monkeypatch.setattr(E.time, "sleep", lambda s: None)
    cache = {}
    P = E.build_patents(cache, dt.date(2026, 12, 17))
    w = P["scopes"]["world"]
    assert w["last"] == "2016" and list(w["rows"]["total"]["v"]) == ["2015", "2016"]  # from the base year on
    assert w["rows"]["medicine"]["v"]["2015"] == 13 + 16
    assert w["rows"]["medicine"]["parts"]["pharmaceuticals"]["2016"] == 16
    parts = sum(w["rows"][k]["v"]["2015"] for k in ("medicine", "elec", "instr", "chem", "mech", "other"))
    assert parts == sum(range(1, 36))  # every WIPO field once: the split adds up
    assert w["rows"]["ai"]["overlaps"] and w["rows"]["ai"]["v"]["2016"] == 7
    def boom(df, key):
        raise OSError("down")
    monkeypatch.setattr(E, "oecd_csv", boom)
    assert E.build_patents(cache, dt.date(2026, 12, 18))["scopes"]["us"]["rows"]["total"]["v"]["2016"] == 350  # cached
    assert E.build_patents({}, dt.date(2026, 12, 18)) is None  # nothing ever fetched: no block, no zeros

#!/usr/bin/env python3
"""The v2 blocks of out/evolution.json (docs/evolution-v2-contract.md). evolution_data.py calls build(); never raises.
Standalone: python3 scripts/evolution_v2.py [--no-fetch] [--out FILE] [--only c1,c3] [--budget SECONDS]  (writes the blocks only, for looking)."""
import datetime as dt
import importlib
import json
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from evo2 import common as C  # noqa: E402

CACHE = C.ROOT / "state" / "evolution-v2-cache.json"
MODULES = ["ch1", "ch2", "ch3", "ch4", "ch5", "ch6", "ch7", "ch0"]  # ch0 last: it reads every other block


def load_cache():
    try:
        return json.loads(CACHE.read_text())
    except Exception:  # noqa: BLE001
        return {}


def save_cache(cache):
    CACHE.parent.mkdir(exist_ok=True)
    tmp = CACHE.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(cache, separators=(",", ":"), sort_keys=True) + "\n")
    tmp.replace(CACHE)


def build(today=None, cache=None, budget_s=900, fetch=True, only=None, save=True, doc=None):
    """-> (blocks, v2 index). Every source and every block is isolated: a failure leaves the last good data and a stale stamp."""
    today = today or dt.datetime.now(dt.timezone.utc).date()
    cache = load_cache() if cache is None else cache
    ctx = C.Ctx(today, cache, budget_s, save=(lambda: save_cache(cache)) if save else None, fetch=fetch)
    ctx.doc = doc or {}
    mods = []
    for name in MODULES:
        if only and name not in only:
            continue
        try:
            mods.append(importlib.import_module("evo2." + name))
        except ModuleNotFoundError as e:
            if e.name != "evo2." + name:
                C.log(f"FAILED import {name}: {e}")
        except Exception as e:  # noqa: BLE001
            C.log(f"FAILED import {name}: {e!r}")
    for m in mods:
        for sname, max_age, fn in getattr(m, "SOURCES", ()):
            ctx.source(sname, max_age, fn)
    out, missing = {}, []
    for m in mods:
        try:
            got = m.blocks(ctx)
        except Exception as e:  # noqa: BLE001
            C.log(f"FAILED blocks {m.__name__}: {e!r}")
            got = {}
        for k, v in got.items():
            (out.__setitem__(k, v) if v else missing.append(k))
        ctx.out.update(out)
    if save:
        save_cache(cache)
    v2 = {"schema": "worldtree.evolution.v2/1", "built": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
          "blocks": sorted(out), "missing": sorted(missing), "stale": sorted(k for k, v in out.items() if v.get("stale"))}
    C.log(f"{len(out)} blocks · missing {missing or '-'} · stale {v2['stale'] or '-'} · fetched {ctx.report['fetched']} · failed {ctx.report['failed']} · deferred {ctx.report['deferred']}")
    return out, v2


if __name__ == "__main__":
    a = sys.argv[1:]
    only = a[a.index("--only") + 1].split(",") if "--only" in a else None
    only = ["ch" + x.lstrip("c") if x[0] == "c" and x[1:].isdigit() else x for x in only] if only else None
    budget = int(a[a.index("--budget") + 1]) if "--budget" in a else 900
    blocks, v2 = build(fetch="--no-fetch" not in a, only=only, budget_s=budget)
    out = a[a.index("--out") + 1] if "--out" in a else None
    if out:
        Path(out).write_text(json.dumps({"v2": v2, **blocks}, separators=(",", ":"), ensure_ascii=False))
        print(out, Path(out).stat().st_size // 1024, "KB")

"""Chapter 3 — code: agent-signed commit share (GitHub search, complete one-hour windows), Stack Overflow questions, reported shares."""
import datetime as dt
import json
import os
import urllib.parse

from . import common as C

GH_CAP = int(os.environ.get("EVO_V2_GH_CAP", "40"))  # keyless commit search: 10 a minute, shared with the other nightly callers
GH_GAP = 10.0
SO_CAP = 100                                           # Stack Exchange keyless: 300 a day
SO_M0 = "2020-01"
SIGS = {"claude": "Co-Authored-By: Claude", "anthropic_mail": "noreply@anthropic.com", "claudecode_line": "Generated with Claude Code",
        "copilot": "Co-authored-by: Copilot", "cursor": "Co-authored-by: Cursor", "codex": "Co-authored-by: Codex", "gemini": "Co-authored-by: Gemini",
        "aider": "Co-authored-by: aider", "opencode": "Co-authored-by: opencode", "amp": "Co-authored-by: Amp", "openhands": "Co-authored-by: openhands",
        "any_coauthor": "Co-authored-by"}
HOURS = ("03", "15")


def seed():
    return json.loads((C.DATA / "evolution_v2_seed.json").read_text())


def sample_day(y, m):
    """the Wednesday nearest the 15th."""
    d = dt.date(y, m, 15)
    off = (2 - d.weekday()) % 7
    if off > 3:
        off -= 7
    return d + dt.timedelta(days=off)


def sample_months(today):
    """quarterly from 2023-01 to 2024-12, monthly from 2025-01; only months whose sample day is over."""
    out, y, m = [], 2023, 1
    while True:
        if sample_day(y, m) >= today:
            break
        out.append((y, m))
        m += 3 if (y, m) < (2025, 1) else 1
        while m > 12:
            y, m = y + 1, m - 12
    return out


def gh_total(q):
    url = "https://api.github.com/search/commits?per_page=1&q=" + urllib.parse.quote(q)
    d = C.http_json(url, "application/vnd.github+json", timeout=45)
    return d.get("total_count"), bool(d.get("incomplete_results"))


class RateLimited(Exception):
    pass


def gh_get(q):
    """(total, incomplete); one 65 s wait on a rate-limit answer, then RateLimited (the caller stops for the night)."""
    for i in range(2):
        try:
            return gh_total(q)
        except Exception as e:  # noqa: BLE001
            if getattr(e, "code", None) in (403, 429):
                if i == 0:
                    C.sleep(65)
                    continue
                body = ""
                try:
                    body = e.read().decode("utf-8", "replace")[:120]
                except Exception:  # noqa: BLE001
                    pass
                raise RateLimited(f"{e} {body}")
            raise


def fetch_gh_commits(ctx):
    d = ctx.data("gh_commits")
    if d is None:
        d = {"windows": dict(seed()["gh_windows"])}
        ctx.partial("gh_commits", d)
    w = d["windows"]
    months = sample_months(ctx.today)
    jobs = []
    for y, m in reversed(months):
        for hh in HOURS:
            for lab in ("total", "claude"):
                if f"{y}-{m:02d}|{hh}|{lab}" not in w:
                    jobs.append((y, m, hh, lab))
    if months:  # the other signatures, once, for the newest sampled month
        y, m = months[-1]
        for hh in HOURS:
            for lab in SIGS:
                if lab not in ("claude",) and f"{y}-{m:02d}|{hh}|{lab}" not in w:
                    jobs.append((y, m, hh, lab))
    done = 0
    for y, m, hh, lab in jobs[:GH_CAP]:
        if not ctx.ok(30):
            break
        day = sample_day(y, m).isoformat()
        win = f"committer-date:{day}T{hh}:00:00Z..{day}T{hh}:59:59Z"
        q = win if lab == "total" else f'"{SIGS[lab]}" {win}'
        try:
            n, inc = gh_get(q)
        except RateLimited as e:
            C.log(f"gh_commits: rate limited, the rest waits a night ({e})")
            break
        except Exception as e:  # noqa: BLE001 — a network error: stop here, keep what we have
            C.log(f"gh_commits: stopped ({e})")
            break
        if n is not None and not inc:  # only complete windows are kept
            w[f"{y}-{m:02d}|{hh}|{lab}"] = {"day": day, "n": n}
        done += 1
        C.sleep(GH_GAP)
    if done < len(jobs):  # unfinished: keep what we have, try again at the next run
        ctx.report["deferred"].append(f"gh_commits({len(jobs) - done})")
        ctx.partial("gh_commits", d)
        return None
    return d


def so_count(month):
    y, m = int(month[:4]), int(month[5:])
    a = dt.datetime(y, m, 1, tzinfo=dt.timezone.utc)
    b = dt.datetime(y + (m == 12), m % 12 + 1, 1, tzinfo=dt.timezone.utc) - dt.timedelta(seconds=1)
    url = "https://api.stackexchange.com/2.3/questions?" + urllib.parse.urlencode(
        {"site": "stackoverflow", "fromdate": int(a.timestamp()), "todate": int(b.timestamp()), "filter": "total"})
    d = C.http_json(url)
    if d.get("backoff"):
        C.sleep(min(int(d["backoff"]), 60))
    return int(d["total"])


def fetch_so(ctx):
    d = ctx.data("so_questions")
    if d is None:
        d = {"months": dict(seed()["so_months"])}
        ctx.partial("so_questions", d)
    mo = d["months"]
    y, m = int(SO_M0[:4]), int(SO_M0[5:])
    want = []
    while (y, m) <= (ctx.today.year, ctx.today.month):
        want.append(f"{y}-{m:02d}")
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)
    cur = ctx.today.strftime("%Y-%m")
    jobs = [x for x in reversed(want) if x not in mo or x == cur]
    done = 0
    for x in jobs[:SO_CAP]:
        if not ctx.ok(10):
            break
        mo[x] = retry_so(x)
        done += 1
        C.sleep(1.2)
        if done % 25 == 0:
            ctx.partial("so_questions", d)
    if any(j not in mo for j in jobs):
        ctx.report["deferred"].append("so_questions")
        ctx.partial("so_questions", d)
        return None
    return d


def retry_so(x):
    return C.retry(lambda: so_count(x), gap=10)


SOURCES = (("gh_commits", 1, fetch_gh_commits), ("so_questions", 1, fetch_so))


def b_agent_commits(ctx):
    d = ctx.data("gh_commits")
    if not d:
        return None
    w = d["windows"]
    mons = sorted({k.split("|")[0] for k in w})
    cur = ctx.today.strftime("%Y-%m")
    out, latest = [], None
    for mo in mons:
        tot = sig = n = 0
        day = None
        for hh in HOURS:
            t, s = w.get(f"{mo}|{hh}|total"), w.get(f"{mo}|{hh}|claude")
            if t and s and t["n"]:
                tot, sig, n, day = tot + t["n"], sig + s["n"], n + 1, t["day"]
        if not n:
            continue
        x = {"p": mo, "v": round(100 * sig / tot, 2), "signed": sig, "total": tot, "windows": n, "day": day}
        if mo >= cur:
            x["partial"] = True  # the month is still running: one sampled day of it
        out.append(x)
        latest = mo
    if not out:
        return None
    sigs = {}
    for lab in SIGS:
        vals = [w.get(f"{latest}|{hh}|{lab}") for hh in HOURS]
        if all(vals):
            sigs[lab] = sum(v["n"] for v in vals)
    share = round(100 * sigs["claude"] / sigs["any_coauthor"]) if sigs.get("claude") and sigs.get("any_coauthor") else None
    return C.env(ctx, ["gh_commits"], "still-running", "commits signed by an agent, share of public commits",
                 "percent of public GitHub commits whose message carries a Claude co-author trailer, sampled over complete one-hour windows", "month",
                 C.src("GitHub commit search", "https://docs.github.com/en/rest/search/search#search-commits", "GitHub API terms; counts only"),
                 "A floor: only agents that sign, only public code. Claude Code alone is most of all co-author trailers, so this is mostly one product's footprint. Two hours a month are sampled.",
                 latest, months=out, signatures_latest=dict({"p": latest}, **sigs), claude_share_of_signatures=share,
                 sampling="the Wednesday nearest the 15th, 03:00Z and 15:00Z; quarterly points before 2025")


def b_so(ctx):
    d = ctx.data("so_questions")
    if not d or not d["months"]:
        return None
    cur = ctx.today.strftime("%Y-%m")
    mo = {k: v for k, v in d["months"].items() if k >= SO_M0}
    months = C.ser(mo, partial=cur)
    ch = None
    if "2022-11" in mo and months:
        last = [x for x in months if not x.get("partial")][-1]
        ch = {"from": "2022-11", "to": last["p"], "pct": round(100 * (last["v"] / mo["2022-11"] - 1), 1)}
    return C.env(ctx, ["so_questions"], "still-running", "questions asked on Stack Overflow", "questions asked in the month", "month",
                 C.src("Stack Exchange API", "https://api.stackexchange.com/docs", "CC BY-SA 4.0"),
                 "Where developers asked each other. It was already falling before 2022.", months[-1]["p"], months=months, change=ch)


def b_reported(ctx):
    h = C.handkept()["c3_reported"]
    return C.env(ctx, [], "reported", "what others report about AI-written code", "percent", "event",
                 C.src("GitHub Octoverse 2026; Daniotti et al.; press", h["octoverse"][0]["url"], "links only"),
                 "Reported by the platforms and the labs: not our count, not checkable.", h["octoverse"][-1]["date"], **h)


def blocks(ctx):
    return {"c3_agent_commits": b_agent_commits(ctx), "c3_stackoverflow": b_so(ctx), "c3_reported": b_reported(ctx)}

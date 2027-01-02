"""The browser page /layer: four views, rendered here, complete without JavaScript.
It travels through the public door, so it carries no question text and no session title (not even in a
link): per root only how many wait, since when, and the link to the root's MAIN (its address says the root's name).
Every string from a root goes through `e` (HTML escape); every address through `href`."""
import base64
import hashlib
import re
import time
from html import escape
from pathlib import Path

VIEWS = {"": "Roots", "network": "Network", "tokens": "Tokens", "trunk": "Trunk"}
STALE_MS = 45_000
OS_NAMES = {"linux": "Linux", "macos": "macOS", "windows": "Windows"}
CHECK_NAMES = {"roots": "Roots data fresh", "panel": "Desktop panel", "menu": "Omarchy menu rows", "agents": "Agents usage and sync", "page": "Browser page /layer"}


def e(value):
    return escape(str(value), quote=True)


def tree_svg(source):
    """The still Yggdrasil of branch/components/ygg.tsx as SVG (read, never copied into the layer)."""
    try:
        text = Path(source).read_text(encoding="utf-8")
        base = re.search(r"const BASE = \[(.*?)\];", text, re.S).group(1)
        paths = [p for p in re.findall(r"'([^']*)'", base) if p.startswith("M")]
        signals = re.findall(r"d: '(M[^']*)'", re.search(r"const SIGS.*?=\s*\[(.*?)\];", text, re.S).group(1))
    except (OSError, AttributeError):
        return ""
    if not paths or not all(re.fullmatch(r"[MLHVZCQAmlhvzcqa0-9 .,-]+", p) for p in paths + signals):
        return ""
    return (
        '<svg class="ygg" viewBox="0 0 1408 768" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">'
        + '<g class="base">' + "".join(f'<path d="{p}"/>' for p in paths) + "</g><g>"
        + "".join(f'<path class="sig" pathLength="1" style="animation-delay:{i}s" d="{p}"/>' for i, p in enumerate(signals))
        + "</g></svg>"
    )


def installed_tree():
    here = Path(__file__).resolve()
    release = here.parents[2] / "tree.svg"
    if release.is_file():
        return release.read_text(encoding="utf-8")
    return tree_svg(here.parents[3] / "branch/components/ygg.tsx")


# ---------------------------------------------------------------- words

def age(ms):
    s = max(0, int(ms / 1000))
    for limit, size, unit in ((90, 1, "s"), (5400, 60, "min"), (129600, 3600, "h")):
        if s < limit:
            return f"{s // size} {unit}"
    return f"{s // 86400} d"


def big(n):
    if n is None:
        return "not known"
    for size, unit, digits in ((1e9, "B", 2), (1e6, "M", 1), (1e3, "K", 1)):
        if n >= size:
            return f"{n / size:.{digits}f}{unit}"
    return str(int(n))


def plural(n, word, verb=""):
    return f"{n} {word}{'' if n == 1 else 's'}" + (f" {verb}{'s' if n == 1 else ''}" if verb else "")


def when(ms):
    t = time.localtime(ms / 1000)
    return f"{t.tm_mday} {time.strftime('%b %H:%M', t)}"


HOUR_MS = 3600_000


class Page:
    def __init__(self, snapshot, door, now):
        self.s, self.door, self.now = snapshot, door.rstrip("/"), now
        self.roots = snapshot["roots"]
        self.computers = {c["id"]: c for c in snapshot["computers"]}
        self.home = next((r["name"] for r in self.roots if r["home"]), "")

    def href(self, url):
        """Stay on the door the reader is on: the door's own addresses become paths."""
        if not isinstance(url, str) or not url.startswith(("http://", "https://")):
            return "#"
        return e(url[len(self.door):] if url.startswith(self.door + "/") else url)

    def health_word(self):
        h = self.s["health"]
        known = any(c["ok"] is not None for c in h["checks"])
        return f"{h['ok']}/{h['total']} checks" if known else "checks not run"

    def working_word(self):
        n = self.s["counts"]["working"]
        return "working sessions not known" if n is None else plural(n, "session") + " working"

    def counted(self):
        """The token count's age, once it is over an hour."""
        old = self.now - self.s["tokens"]["at"]
        return f" · counted {age(old)} ago" if old > HOUR_MS else ""

    def counted_today(self):
        return time.localtime(self.s["tokens"]["at"] / 1000)[:3] == time.localtime(self.now / 1000)[:3]

    def today(self):
        return big(self.s["tokens"]["today"]) if self.counted_today() else "not counted yet today"

    def freshness(self):
        old = self.now - self.s["at"]
        words = age(old).replace(" ", "\u00a0")  # the number stays with its unit
        return f"data {words} old" if old > STALE_MS else f"layer fresh {words}"

    # ------------------------------------------------------------ roots

    def state_word(self, r):
        if r["state"] == "off":
            return "off"
        if r["working"] is None:
            return "not known"
        return f"{r['working']} working" if r["working"] else "quiet"

    def row(self, r):
        c = self.computers.get(r["computer"], {})
        n = r["questions_total"]
        kind = "r" if r["state"] == "off" else "a" if n else "wk" if r["working"] else ""
        line = ["home"] if r["home"] else []
        if r["state"] == "off":
            seen = f"last seen {age(self.now - r['seen_at'])} ago" if r["seen_at"] else "never seen"
            line += [seen, r["off_reason"] or "no reason given"]
        else:
            if r["behind"]:
                line.append("behind home")
            if n is None:
                line.append("questions not known")
            elif n:
                line.append("a question waits" if n == 1 else f"{n} questions wait")
        dot = '<i class="lvq" role="img" aria-label="has a question for you"></i>' if n else ""
        facts = [
            ("Computer", ", ".join(x for x in (
                c.get("name"), OS_NAMES.get(c.get("os"), c.get("os")),
                c.get("cpus") and f"{c['cpus']} cores", c.get("mem_gb") and f"{c['mem_gb']} GB") if x)),
            ("Release", (r["release"] or "not known") + (", behind home" if r["behind"] else "")),
            ("Network", r["network"] or "not known"),
            ("World", r["world"] or "not known"),
            ("Models", "not known" if r["models"] is None else r["models"]),
        ]
        oldest = r.get("oldest_question_at")
        waiting = "not known" if n is None else "none" if not n else str(n) + (f", oldest {age(self.now - oldest)}" if oldest else "")
        facts.append(("Questions", waiting))
        dl = "".join(f"<div><dt>{k}</dt><dd>{e(v)}</dd></div>" for k, v in facts)
        return (
            f'<details class="lr {kind}" data-k="{e(r["id"])}"><summary><b>{e(r["name"])}{dot}</b>'
            f'<span class="ls">{self.state_word(r)}</span><small>{e(" · ".join(line))}</small></summary>'
            f'<dl class="pk">{dl}</dl>'
            f'<a class="ob" href="{self.href(r.get("main_url") or r["url"])}">open {e(r["name"])} in browser ↗</a></details>'
        )

    def hardware(self, c):
        parts = [c["cpus"] and f"{c['cpus']} cores", c["mem_gb"] and f"{c['mem_gb']} GB", c["link"]]
        return e(" · ".join(x for x in parts if x))

    def summary_line(self):
        n = self.s["counts"]
        if not n["roots"]:
            return "no roots known"
        answering = "all answering" if n["answering"] == n["roots"] else f"{n['answering']} answering"
        asking = f" · {plural(n['asking'], 'root')} {'has' if n['asking'] == 1 else 'have'} a question for you" if n["asking"] else ""
        unknown = n.get("asking_unknown")
        if unknown:
            asking += f" · questions of {plural(unknown, 'root')} not known"
        return f"{plural(n['roots'], 'root')}, {answering}{asking}"

    def roots_view(self):
        groups = ""
        for c in self.s["computers"]:
            rows = "".join(self.row(r) for r in self.roots if r["computer"] == c["id"])
            if rows:
                groups += f'<section class="lg{" here" if c["here"] else ""}"><h2><span>{e(c["name"])}</span><span class="hw">{self.hardware(c)}</span></h2>{rows}</section>'
        t = self.s["tokens"]
        if not t:
            today = "tokens not known"
        else:
            today = (f"tokens today {self.today()}" if self.counted_today() else "tokens: not counted yet today") + self.counted()
        return (
            f'<div class="lvt">{installed_tree()}<span class="lvp"><i></i>{self.working_word()} · {when(self.s["at"])}</span></div>'
            f'<div class="lvb"><div class="lvbar"><h1>roots</h1><span class="pg">{e(self.home)}</span><small>{self.summary_line()}</small></div>'
            f'<div class="lds">{groups}</div></div>'
            f'<p class="lvft"><span>{today} · {self.freshness()} · {self.health_word()}</span>'
            + (f'<a href="{self.href(self.s["links"]["trunk"])}">trunk ↗</a>' if self.s["links"]["trunk"] else "")
            + "</p>"
        )

    # ------------------------------------------------------------ network, tokens, trunk

    def kpis(self):
        n, t = self.s["counts"], self.s["tokens"]
        cards = [
            ("Roots", f"{n['answering']} / {n['roots']}", self.working_word()),
            ("All tokens today", self.today() if t else "not known", f"{big(t['week'])} in 7 days{self.counted()}" if t else ""),
            ("Layer v1", self.health_word(), self.freshness()),
        ]
        return '<div class="kpis">' + "".join(
            f'<div class="kpi"><span>{a}</span><b>{e(b)}</b><small>{e(c)}</small></div>' for a, b, c in cards
        ) + "</div>"

    def network_view(self):
        boxes = ""
        for c in self.s["computers"]:
            names = "".join(
                f'<li class="{r["state"]}">{e(r["name"])}{" (home)" if r["home"] else ""}</li>'
                for r in self.roots if r["computer"] == c["id"]
            )
            link = "" if c["here"] else f'<div class="wire">{e(c["link"] or "link not known")}</div>'
            boxes += f'<div class="node{" here" if c["here"] else ""}">{link}<h3>{e(c["name"])}</h3><small>{self.hardware(c)}</small><ul>{names}</ul></div>'
        rows = "".join(
            f'<tr><td><b>{e(r["name"])}</b></td><td>{e(self.computers.get(r["computer"], {}).get("name", ""))}<br>'
            f'<code>{e(r["network"] or "not known")}</code></td><td>'
            + (f"off · {e(r['off_reason'] or 'no reason given')}" if r["state"] == "off" else "answers") + "</td></tr>"
            for r in self.roots
        )
        return (
            f'<div class="cols"><section><h2>This computer and the others</h2><div class="topo">{boxes}</div></section>'
            f'<section><h2>Links</h2><table><thead><tr><th>Root</th><th>Computer / link</th><th>State</th></tr></thead><tbody>{rows}</tbody></table></section></div>'
        )

    def root_name(self, rid):
        if rid.startswith("other:"):
            c = self.computers.get(rid[6:])
            return "other on " + ("this computer" if c and c["here"] else c["name"] if c else rid[6:])
        return next((r["name"] for r in self.roots if r["id"] == rid), rid)

    def bars(self, items):
        total = sum(v for _, v in items if v) or 0
        out = ""
        for name, value in sorted(items, key=lambda i: -(i[1] or 0)):
            share = round(100 * value / total) if value and total else 0
            word = big(value) + (f" · {share}%" if value else "")
            out += f'<div class="bl"><div><span>{e(name)}</span><span>{word}</span></div><div class="track"><i style="width:{share}%"></i></div></div>'
        return out or "<p>nothing counted yet</p>"

    def tokens_view(self):
        limits = ""
        for q in self.s["limits"]:
            left = f" · resets in {age(q['resets_at'] - self.now)}" if q["resets_at"] and q["resets_at"] > self.now else ""
            used = "not known" if q["percent"] is None else f"{round(q['percent'])}% used"
            limits += f'<div class="bl"><div><span>{e(q["name"])}</span><span>{used}{left}</span></div><div class="track"><i style="width:{round(q["percent"] or 0)}%"></i></div></div>'
        limits = f'<section class="box"><h2>Limits</h2>{limits or "<p>not known</p>"}</section>'
        t = self.s["tokens"]
        if not t:
            return f'<div class="cols"><section class="box"><h2>Tokens</h2><p>not known: the token counts have not arrived yet.</p></section>{limits}</div>'
        panes = ""
        for key, title in (("today", "today"), ("week", "in 7 days")):
            if key == "today" and not self.counted_today():
                panes += f'<div class="per {key}"><p class="total"><b>not counted yet today</b></p></div>'
                continue
            by_root = self.bars([(self.root_name(r["id"]), r[key]) for r in t["roots"]])
            by_computer = self.bars([(self.computers.get(c["id"], {}).get("name", c["id"]), c[key]) for c in t["computers"]])
            panes += f'<div class="per {key}"><p class="total"><b>{big(t[key])}</b> tokens {title}</p><h2>By root</h2>{by_root}<h2>By computer</h2>{by_computer}</div>'
        models = self.bars([(m["name"], m["week"]) for m in t.get("models", [])]) if t.get("models") else ""
        missing = "".join(f"<li>{e(x)}</li>" for x in t["not_counted"])
        return (
            '<input type="radio" name="per" id="per-today" checked><input type="radio" name="per" id="per-week">'
            '<div class="pills"><label for="per-today">Today</label><label for="per-week">Last 7 days</label></div>'
            f'<div class="cols"><section class="box">{panes}<ul class="missing">{missing}</ul><small>counted {age(self.now - t["at"])} ago</small></section>'
            f'<div>{limits}' + (f'<section class="box"><h2>Models, 7 days</h2>{models}</section>' if models else "") + "</div></div>"
        )

    def trunk_view(self):
        h, links = self.s["health"], self.s["links"]
        doors = f'<a class="door" href="{self.href(links["trunk"])}"><b>Trunk — tree walk</b><small>device pairing, tree onboarding, roots waiting to join</small></a>' if links["trunk"] else ""
        if links.get("relay"):
            doors += f'<a class="door" href="{self.href(links["relay"])}"><b>Trunk relay shell ↗</b><small>account, paired devices, log</small></a>'
        lines = "".join(
            f'<li class="chk"><span>{CHECK_NAMES.get(c["id"], c["id"])}</span><span class="{ {True: "ok", False: "bad"}.get(c["ok"], "na") }">'
            + {True: "✓ passing", False: "✕ " + e(c["note"] or "failing")}.get(c["ok"], "– " + e(c["note"] or "not run"))
            + "</span></li>"
            for c in h["checks"]
        )
        facts = [("Omarchy version", h.get("omarchy")), ("Home root release", h.get("home_release")), ("Contract", "layer v1")]
        lines += "".join(f'<li class="chk"><span>{k}</span><span>{e(v or "not known")}</span></li>' for k, v in facts)
        paused = f'<p class="warn">Paused: {e(", ".join(h["paused"]))}. Everything else keeps running.</p>' if h["paused"] else ""
        return (
            f'<div class="cols"><section class="box"><h2>Trunk doors</h2>{doors or "<p>none configured</p>"}</section>'
            f'<section class="box"><h2>Layer self-checks</h2><ul>{lines}</ul>{paused}</section></div>'
        )


# The door answers an ended sign-in with a redirect or with its sign-in page: a reload signs in again. Only a
# page open for a minute reloads, and waits a minute before it asks again (a slow reload is not restarted),
# so it can never loop. A service that is down answers an error: no reload.
SCRIPT = """(function(){var live=document.getElementById('live'),born=performance.now();function signin(){if(performance.now()-born>6e4){born=performance.now();location.reload()}throw 0}
setInterval(function(){if(document.hidden)return;
fetch(location.href,{cache:'no-store',redirect:'manual'}).then(function(r){if(r.type==='opaqueredirect')signin();if(!r.ok)throw 0;return r.text()}).then(function(t){
var next=new DOMParser().parseFromString(t,'text/html').getElementById('live');if(!next)signin();
var open={},on=[],a=document.activeElement,d=a&&live.contains(a)&&a.closest('details'),key=d&&d.dataset.k,href=a&&a.getAttribute('href'),id=a&&a.id;
live.querySelectorAll('details').forEach(function(x){open[x.dataset.k]=x.open});
live.querySelectorAll('input:checked').forEach(function(x){on.push(x.id)});
live.innerHTML=next.innerHTML;live.className='';
live.querySelectorAll('details').forEach(function(x){if(open[x.dataset.k])x.open=true;
if(x.dataset.k===key){var f=x.querySelector(href?'a[href="'+CSS.escape(href)+'"]':'summary');if(f)f.focus({preventScroll:true})}});
on.concat(id&&!key?[id]:[]).forEach(function(i){var x=document.getElementById(i);if(x){x.checked=true;if(i===id)x.focus({preventScroll:true})}});
}).catch(function(){live.className='lost'})},10000)})();"""

CSP = (
    "default-src 'none'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; "
    "frame-ancestors 'none'; script-src 'sha256-" + base64.b64encode(hashlib.sha256(SCRIPT.encode()).digest()).decode() + "'"
)

STYLE = """
:root{--bg:#e9efd8;--sf:#f6f8ee;--hv:#e2ead0;--bd:rgba(26,46,28,.18);--bd2:rgba(26,46,28,.34);--tx:#1a2e1c;--dm:#495b45;--ok:#236133;--as:#8a5609;--er:#a63526;--in:#1f5c78;--pg:#7a3f9a}
@media(prefers-color-scheme:dark){:root{--bg:#111c18;--sf:#172720;--hv:#23372B;--bd:rgba(129,184,168,.24);--bd2:rgba(129,184,168,.45);--tx:#D6D5BC;--dm:#81B8A8;--ok:#2DD5B7;--as:#E5C736;--er:#ff7a6e;--in:#ACD4CF;--pg:#2DD5B7}}
*{box-sizing:border-box}
html,body{margin:0;padding:0}
body{font:14px/1.55 "Commit Mono","JetBrainsMono Nerd Font","JetBrains Mono",ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;background:var(--bg);color:var(--tx);overflow-wrap:anywhere}
main{max-width:1120px;margin:0 auto;padding:10px 12px 40px}
a{color:var(--in);text-underline-offset:3px}
a:focus-visible,summary:focus-visible,input:focus-visible+*{outline:2px solid var(--in);outline-offset:-2px}
h1,h2,h3{font-size:inherit;margin:0}
ul{margin:0;padding:0;list-style:none}
small{font-size:11px;color:var(--dm)}
nav{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin-bottom:10px}
nav a{display:flex;align-items:center;justify-content:center;min-height:38px;border:1px solid var(--bd2);background:var(--sf);color:var(--dm);font-weight:700;font-size:11.5px;text-decoration:none}
nav a[aria-current]{background:var(--ok);border-color:var(--ok);color:var(--sf)}
.stale,.lost::before{display:block;border:1px solid var(--as);color:var(--as);padding:7px 10px;margin-bottom:10px;font-size:12px}
.lost::before{content:"The layer does not answer. These numbers are old."}
.grey,.lost{filter:grayscale(1);opacity:.7}
.lvt{text-align:right;padding:2px 0}
.ygg{display:block;width:100%;height:auto;max-height:260px}
.ygg .base{fill:var(--dm);opacity:.42}
.ygg .sig{fill:none;stroke:var(--ok);stroke-width:6;stroke-linecap:round;stroke-dasharray:.14 2;stroke-dashoffset:.14;animation:sig 7.5s infinite}
@keyframes sig{0%{stroke-dashoffset:.14}70%,100%{stroke-dashoffset:-1.1}}
@media(prefers-reduced-motion:reduce){.ygg .sig{animation:none}}
.lvp{display:inline-flex;align-items:center;gap:6px;margin-top:6px;padding:2px 7px;border:1px solid var(--bd2);background:var(--sf);font-size:10.5px}
.lvp i{width:6px;height:6px;border-radius:50%;background:var(--ok)}
.lvb{margin:8px 0 10px;border:1.5px dashed var(--pg)}
.lvbar{display:flex;align-items:center;flex-wrap:wrap;gap:4px 8px;padding:8px 10px;border-bottom:1px solid var(--bd)}
.pg{margin-left:auto;font-size:11px;padding:1px 8px;border:1px solid var(--pg);color:var(--pg);border-radius:99px}
.lvbar small{flex-basis:100%}
.lds{padding:8px 10px}
.lg{min-width:0;margin-bottom:12px;break-inside:avoid}
.lg h2{display:flex;justify-content:space-between;flex-wrap:wrap;gap:0 8px;margin:2px 0 5px;font-size:11px;letter-spacing:.1em;text-transform:uppercase;color:var(--dm)}
.hw{font-weight:400;letter-spacing:0;text-transform:none}
.lr{margin:0 0 6px;border:1px solid var(--bd);border-left:3px solid var(--bd2);background:var(--sf)}
.lr summary{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:0 8px;align-items:baseline;padding:7px 9px;cursor:pointer;list-style:none;font-size:13px}
.lr summary::-webkit-details-marker{display:none}
.lr summary:hover{background:var(--hv)}
.lr b{min-width:0}
.lvq{display:inline-block;width:8px;height:8px;margin-left:8px;border-radius:50%;background:var(--as)}
.ls{font-size:11px;color:var(--dm)}
.ls::after{content:"+";display:inline-block;width:10px;margin-left:8px;text-align:right;font-weight:700;color:var(--tx)}
.lr[open] .ls::after{content:"\\2212"}
.lr small{grid-column:1/-1}
.lr.wk{border-left-color:var(--ok)}
.lr.a{border-left-color:var(--as)}.lr.a .ls{color:var(--as)}
.lr.r{border-left-color:var(--er)}.lr.r .ls{color:var(--er)}
.pk{margin:0;padding:6px 9px 8px;border-top:1px solid var(--bd);font-size:12px}
.pk div{display:grid;grid-template-columns:76px minmax(0,1fr);gap:8px;padding:2px 0}
dt{color:var(--dm)}dd{margin:0}
.ob{display:flex;align-items:center;justify-content:center;text-align:center;min-height:46px;margin:2px 9px 9px;padding:6px 9px;border:1px solid var(--ok);color:var(--ok);font-size:12.5px;font-weight:700;text-decoration:none}
.ob:hover{background:var(--hv)}
.lvft{display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px;font-size:11px;color:var(--dm);margin:0}
.lvft a{display:inline-block;min-height:24px}
@media(min-width:700px){.lds{columns:3 280px;column-gap:16px}.lg h2{margin-top:0}}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(90px,1fr));gap:8px;margin-bottom:12px}
.kpi{border:1px solid var(--bd);background:var(--sf);padding:9px 10px}.kpi span{display:block;font-size:10px;text-transform:uppercase;color:var(--dm)}.kpi b{display:block;font-size:17px}
.cols{display:grid;grid-template-columns:minmax(0,1fr);gap:12px;align-items:start}
@media(min-width:840px){.cols{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}}
.cols h2{font-size:11px;letter-spacing:.1em;text-transform:uppercase;color:var(--dm);margin:4px 0 8px}
.box{border:1px solid var(--bd2);background:var(--sf);padding:11px 12px;margin-bottom:12px}
.topo .node{border:1px solid var(--bd2);background:var(--sf);padding:9px 10px;margin-bottom:8px}
.topo .node.here{border-left:3px solid var(--ok)}
.topo .node:not(.here){margin-left:22px}
.wire{font-size:10.5px;color:var(--ok);margin-bottom:3px}.wire::before{content:"\\2514\\2500 "}
.topo li{display:inline-block;margin:5px 5px 0 0;padding:1px 7px;border:1px solid var(--bd2);font-size:12px}
.topo li.working{border-color:var(--ok)}.topo li.off{border-color:var(--er);color:var(--er)}
table{width:100%;border-collapse:collapse;font-size:11.5px;background:var(--sf)}
th,td{text-align:left;vertical-align:top;padding:6px 7px;border:1px solid var(--bd)}
.bl{margin-bottom:8px;font-size:11.5px}.bl>div:first-child{display:flex;justify-content:space-between;flex-wrap:wrap;gap:0 8px}
.track{height:8px;border:1px solid var(--bd);background:var(--hv)}.track i{display:block;height:100%;background:var(--ok)}
.total b{font-size:22px}
.missing{font-size:11.5px;color:var(--dm)}
input[type=radio]{position:absolute;opacity:0}
.pills{display:inline-flex;border:1px solid var(--bd2);margin-bottom:10px}
.pills label{padding:8px 12px;cursor:pointer;font-size:11px;font-weight:700;color:var(--dm)}
.per{display:none}
#per-today:checked~.cols .per.today,#per-week:checked~.cols .per.week{display:block}
#per-today:checked~.pills label[for=per-today],#per-week:checked~.pills label[for=per-week]{background:var(--ok);color:var(--sf)}
#per-today:focus-visible~.pills label[for=per-today],#per-week:focus-visible~.pills label[for=per-week]{outline:2px solid var(--in)}
.door{display:block;border:1px solid var(--bd2);background:var(--hv);padding:10px;margin-bottom:7px;text-decoration:none}.door b,.door small{display:block}
.chk{display:flex;justify-content:space-between;flex-wrap:wrap;gap:0 8px;padding:6px 0;border-bottom:1px solid var(--bd);font-size:11.5px}
.ok{color:var(--ok);font-weight:700}.bad{color:var(--er);font-weight:700}.na{color:var(--dm)}
.warn{border:1px solid var(--as);padding:8px 9px;font-size:12px}
"""


def render(snapshot, view, door, now=None):
    now = int(time.time() * 1000) if now is None else now
    # the last view holds the health checks too: without a trunk it is named by those
    links = (snapshot or {}).get("links") or {}
    names = dict(VIEWS) if links.get("trunk") or links.get("relay") else dict(VIEWS, trunk="Health")
    nav = "".join(
        f'<a href="/layer{"/" + v if v else ""}"{" aria-current=page" if v == view else ""}>{name}</a>' for v, name in names.items()
    )
    if snapshot is None:
        body = '<p class="stale">Not known yet: the home root has not answered.</p>'
    else:
        p = Page(snapshot, door, now)
        stale = now - snapshot["at"] > STALE_MS
        content = p.roots_view() if not view else p.kpis() + {"network": p.network_view, "tokens": p.tokens_view, "trunk": p.trunk_view}[view]()
        body = (
            f'<p class="stale">Not fresh: these numbers are {age(now - snapshot["at"])} old.</p><div class="grey">{content}</div>'
            if stale else content
        )
    return (
        '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
        f"<title>Yggdrasil layer — {names[view]}</title><style>{STYLE}</style></head>"
        f'<body><main data-layer="1"><nav aria-label="Layer views">{nav}</nav><div id="live">{body}</div></main>'
        f"<script>{SCRIPT}</script></body></html>"
    )

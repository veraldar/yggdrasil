#!/usr/bin/env python3
"""release-note.py [FILE.md …] — a release note as an html page, beside its .md: `release-X.md` → `release-X.html`.

Without a file: every release-*.md of the artifacts folder whose page is missing or older. The release plan's scan runs
that each minute, so a note written as markdown always has its page. The page has no script, takes the phone's light or
dark, and carries the note's own time, so an old note does not come up as new. A page somebody made by hand is left alone.
"""
import html, os, re, sys

ART = os.environ.get("RELEASE_PLAN_ART") or os.path.expanduser("~/Work/root-coord-pwa/artifacts")
MARK = '<meta name="generator" content="release-note.py 1">'
CSS = """:root{color-scheme:light dark;--bg:#fbfaf7;--fg:#24211a;--dim:#6c6656;--line:#ddd8ca;--card:#f1eee5;--go:#1f6f5c}
@media(prefers-color-scheme:dark){:root{--bg:#14130f;--fg:#ece6d6;--dim:#a39c88;--line:#37332a;--card:#1f1d17;--go:#7fc9b4}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.55 system-ui,-apple-system,Roboto,sans-serif;overflow-wrap:break-word}
main{max-width:680px;margin:0 auto;padding:20px 16px 56px}h1{font-size:23px;line-height:1.25;margin:4px 0 12px}h2{font-size:18px;margin:32px 0 8px}h3{font-size:16px;margin:24px 0 6px}
p,ul,ol{margin:10px 0}ul,ol{padding-left:22px}li{margin:6px 0}a{color:var(--go)}img{max-width:100%;height:auto}hr{border:0;border-top:1px solid var(--line);margin:24px 0}
code{font:.88em ui-monospace,Menlo,monospace;background:var(--card);padding:1px 4px}pre{background:var(--card);padding:10px 12px;overflow-x:auto}pre code{padding:0;background:none}
.t{overflow-x:auto;margin:12px 0}table{border-collapse:collapse;width:100%;font-size:15px}td,th{border-top:1px solid var(--line);padding:7px 12px 7px 0;text-align:left;vertical-align:top}th{color:var(--dim);font-weight:500;font-size:13px;border-top:0}
blockquote{margin:12px 0;padding-left:12px;border-left:3px solid var(--line);color:var(--dim)}"""

SAFE = re.compile(r"(?:https?://|/api/artifact/|#)[^\s\"'<>]*")


def target(url, folder):
    """A link's address, or None when it is not one a note may have. A note's .md goes to its page."""
    if re.fullmatch(r"[\w.-]+\.(?:md|html|png|jpe?g|webp|svg|pdf|json|mp4)", url):
        url = "/api/artifact/" + url
    if not SAFE.fullmatch(url):
        return None
    m = re.fullmatch(r"(/api/artifact/)(release-[\w.-]+)\.md(#.*)?", url)
    if m and os.path.exists(os.path.join(folder, m[2] + ".md")):
        return f"{m[1]}{m[2]}.html{m[3] or ''}"
    return url


def inline(text, folder):
    kept = []

    def keep(h):
        kept.append(h)
        return f"\x00{len(kept) - 1}\x00"

    def link(m):
        url = target(m[3], folder)
        if not url:
            return m[0]
        if m[1]:
            return keep(f'<img alt="{html.escape(m[2])}" src="{html.escape(url)}">')
        return keep(f'<a href="{html.escape(url)}">') + m[2] + keep("</a>")

    text = text.replace("\x00", "")
    text = re.sub(r"(`+)(.+?)\1", lambda m: keep(f"<code>{html.escape(m[2].strip())}</code>"), text)
    text = re.sub(r"(!?)\[([^\]]*)\]\(([^)\s]+)\)", link, text)
    text = html.escape(text, quote=False)
    text = re.sub(r"\*\*(.+?)\*\*", r"<strong>\1</strong>", text)
    text = re.sub(r"(?<![\w*])\*([^*\s][^*]*)\*(?![\w*])", r"<em>\1</em>", text)
    return re.sub(r"\x00(\d+)\x00", lambda m: kept[int(m[1])], text)


ITEM = re.compile(r"(\s*)([-*]|\d+[.)])\s+(.*)")


def blocks(lines, folder):
    out, i = [], 0
    say = lambda t: inline(t, folder)
    while i < len(lines):
        s = lines[i]
        if not s.strip():
            i += 1
        elif s.startswith("```"):
            end = next((k for k in range(i + 1, len(lines)) if lines[k].startswith("```")), len(lines))
            out.append("<pre><code>" + html.escape("\n".join(lines[i + 1 : end])) + "</code></pre>")
            i = end + 1
        elif m := re.match(r"(#{1,4})\s+(.*)", s):
            n = len(m[1])
            out.append(f"<h{n}>{say(m[2])}</h{n}>")
            i += 1
        elif re.fullmatch(r"\s*(-{3,}|\*{3,})\s*", s):
            out.append("<hr>")
            i += 1
        elif s.startswith("|"):
            rows = []
            while i < len(lines) and lines[i].startswith("|"):
                rows.append([c.strip().replace("\\|", "|") for c in re.split(r"(?<!\\)\|", lines[i].strip().strip("|"))])
                i += 1
            ruled = len(rows) > 1 and all(re.fullmatch(r":?-+:?", c) for c in rows[1])
            head = rows[0] if ruled and any(rows[0]) else None
            body = rows[2:] if ruled else rows
            row = lambda r, t: "<tr>" + "".join(f"<{t}>{say(c)}</{t}>" for c in r) + "</tr>"
            out.append('<div class="t"><table>' + (row(head, "th") if head else "") + "".join(row(r, "td") for r in body) + "</table></div>")
        elif s.startswith(">"):
            part = []
            while i < len(lines) and lines[i].startswith(">"):
                part.append(lines[i][1:].removeprefix(" "))
                i += 1
            out.append("<blockquote>" + "".join(blocks(part, folder)) + "</blockquote>")
        elif m := ITEM.match(s):
            pad, tag = len(m[1]), "ol" if m[2][0].isdigit() else "ul"
            items = []
            while i < len(lines):
                m = ITEM.match(lines[i])
                if m and len(m[1]) <= pad:
                    items.append([m[3]])
                elif lines[i].strip() and (lines[i].startswith(" ") or m):
                    items[-1].append(lines[i][pad + 2 :] if lines[i][: pad + 2].isspace() else lines[i].strip())
                else:
                    break
                i += 1
            li = lambda it: say(it[0]) + (" " + say(" ".join(x.strip() for x in it[1:])) if len(it) > 1 and not ITEM.match(it[1]) else "".join(blocks(it[1:], folder)))
            out.append(f"<{tag}>" + "".join(f"<li>{li(it)}</li>" for it in items) + f"</{tag}>")
        else:
            part = []
            while i < len(lines) and lines[i].strip() and not re.match(r"```|#{1,4}\s|\||>", lines[i]) and not (part and ITEM.match(lines[i])):
                part.append(lines[i].strip())
                i += 1
            if not part:  # a line none of the rules took (`#hash`): said as it is
                part, i = [s.strip()], i + 1
            out.append(f"<p>{say(' '.join(part))}</p>")
    return out


def page(md, folder, name="release note"):
    lines = md.replace("\r\n", "\n").split("\n")
    title = next((re.sub(r"[*`#]", "", s).strip() for s in lines if s.startswith("# ")), name)
    return f'<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">{MARK}<title>{html.escape(title)}</title><style>{CSS}</style></head><body><main>\n' + "\n".join(blocks(lines, folder)) + "\n</main></body></html>\n"


def render(src):
    """Writes the page of one note. Returns its path, or None when a hand-made page stands there."""
    dst = src[: -len(".md")] + ".html"
    if os.path.exists(dst):
        with open(dst, errors="replace") as f:
            if MARK not in f.read(4096):
                return None
    st = os.stat(src)
    with open(src, encoding="utf-8", errors="replace") as f:
        text = page(f.read(), os.path.dirname(os.path.abspath(src)), os.path.basename(src)[: -len(".md")])
    tmp = f"{dst}.{os.getpid()}.tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(text)
    os.utime(tmp, ns=(st.st_atime_ns, st.st_mtime_ns))
    os.replace(tmp, dst)
    return dst


def render_all(folder=ART):
    made = []
    for f in sorted(os.listdir(folder)) if os.path.isdir(folder) else []:
        if not re.fullmatch(r"release-[\w.-]+\.md", f):
            continue
        src, dst = os.path.join(folder, f), os.path.join(folder, f[: -len(".md")] + ".html")
        if os.path.exists(dst) and os.stat(dst).st_mtime_ns == os.stat(src).st_mtime_ns:
            continue
        if render(src):
            made.append(os.path.basename(dst))
    return made


if __name__ == "__main__":
    for made in [render(f) for f in sys.argv[1:]] if sys.argv[1:] else render_all():
        if made:
            print(made)

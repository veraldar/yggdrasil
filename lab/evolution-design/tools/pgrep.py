#!/usr/bin/env python3
"""grep a saved page (probe/pages/<id>) as plain text. usage: pgrep.py <id> <regex> [ctx] [max]"""
import sys, re, html
fn, pat = sys.argv[1], sys.argv[2]
ctx = int(sys.argv[3]) if len(sys.argv) > 3 else 120
mx = int(sys.argv[4]) if len(sys.argv) > 4 else 6
t = open(fn, "rb").read().decode("utf-8", "replace")
t = re.sub(r"(?is)<(script|style|noscript|svg)\b.*?</\1>", " ", t)
t = html.unescape(re.sub(r"(?s)<[^>]+>", " ", t))
t = re.sub(r"\s+", " ", t)
n = 0
for m in re.finditer(pat, t, flags=re.I):
    print("…" + t[max(0, m.start() - ctx):m.end() + ctx] + "…\n"); n += 1
    if n >= mx: break
if not n: print("(no match)", pat)

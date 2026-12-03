#!/usr/bin/env python3
"""qr-decode.py — decode the terminal QR (unicode half blocks) found in a text log, for real:
render it to an image and run `zbarimg`. Prints the decoded text (one line per code) and exits 0, or exits 1.

    qr-decode.py LOGFILE [--png OUT.png]

Terminals differ in polarity (a QR on a dark terminal is drawn with the blocks as the LIGHT modules), so both
renderings are tried; whichever zbar can read is the answer. Needs only zbarimg: the image is a plain binary PGM
written here (no Pillow — the ladder's allowlisted environment runs the system python, which has none)."""
import subprocess, sys, tempfile, os

BLOCKS = {"█": (1, 1), "▀": (1, 0), "▄": (0, 1), " ": (0, 0)}


def grid(text):
    rows, cur = [], []
    for ln in text.splitlines():
        if any(c in ln for c in "█▀▄") and all(c in BLOCKS for c in ln.rstrip("\n")):
            cur.append(ln)
        elif cur and ln.strip() == "":
            cur.append(ln)  # a blank row inside the code's quiet zone
        elif cur:
            rows.append(cur)
            cur = []
    if cur:
        rows.append(cur)
    return [[l for l in blk] for blk in rows]


def render(block, invert, scale=8, quiet=4):
    while block and block[-1].strip() == "":
        block = block[:-1]
    w = max(len(l) for l in block)
    mods = []
    for ln in block:
        ln = ln.ljust(w)
        top, bot = [], []
        for ch in ln:
            t, b = BLOCKS[ch]
            top.append(t), bot.append(b)
        mods += [top, bot]
    h = len(mods)
    W, H = (w + 2 * quiet) * scale, (h + 2 * quiet) * scale
    px = bytearray([255]) * (W * H)
    for y in range(h):
        for x in range(w):
            dark = (mods[y][x] == 1) != invert
            if dark:
                for dy in range(scale):
                    row = ((y + quiet) * scale + dy) * W + (x + quiet) * scale
                    px[row:row + scale] = bytes(scale)
    return b"P5\n%d %d\n255\n" % (W, H) + bytes(px)


def main():
    text = open(sys.argv[1], encoding="utf-8", errors="replace").read()
    png = sys.argv[sys.argv.index("--png") + 1] if "--png" in sys.argv else None
    blocks = grid(text)
    if not blocks:
        print("no QR block in the text", file=sys.stderr)
        return 1
    for block in blocks:
        for invert in (False, True):
            img = render(block, invert)
            out = png or tempfile.mktemp(suffix=".pgm", dir=os.environ.get("TMPDIR"))
            with open(out, "wb") as f:
                f.write(img)
            r = subprocess.run(["zbarimg", "-q", "--raw", out], capture_output=True, text=True)
            if not png:
                os.remove(out)
            if r.returncode == 0 and r.stdout.strip():
                print(r.stdout.strip())
                return 0
    print("zbarimg could not read the QR (either polarity)", file=sys.stderr)
    return 1


sys.exit(main())

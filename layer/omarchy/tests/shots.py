#!/usr/bin/env python3
"""Pictures of the bar mark and the open panel in every state, taken on the
test desktop of desk.py: nothing shows on the real one.

    python3 shots.py <out dir> [--mark brand.svg]
"""

import argparse
import time
from pathlib import Path

import desk

STATES = [
    # name, fixture, age of the data in seconds, root to open
    ("calm", "calm", 0, None),
    ("running", "running", 0, None),
    ("asking", "asking", 0, "ash"),
    ("off", "off", 0, "elm"),
    ("stale", "running", 190, None),
    ("paused", "paused", 0, None),
    ("hostile", "hostile", 0, "ash"),
    ("mismatch", "calm", 0, None),
    ("nodata", None, 0, None),
]
LIGHT = 'accent = "#236133"\nbackground = "#e9efd8"\nforeground = "#1a2e1c"\nred = "#a63526"\nyellow = "#8a5609"\n'


def shoot(out, name, mark, fixture, age, root, **options):
    with desk.Desk(settings={"markPath": mark}, **options) as d:
        if fixture:
            doc = desk.fixture(fixture, age)
            if name == "mismatch":
                doc["contract"] = 2
            d.write(doc)
        else:
            d.snapshot.parent.mkdir(parents=True)
        time.sleep(6 if fixture else 0.5)
        widget = d.state()["widget"]
        width, height = d.size
        if d.bar == "top":
            d.shot(out / f"{name}-bar.png", crop=(widget["x"] - 30, 0, widget["width"] + 60, widget["height"]))
            d.run("magick", str(out / f"{name}-bar.png"), "-resize", "300%", str(out / f"{name}-bar.png"))
        d.open()
        if root:
            for _ in range(d.state()["ids"].index(root)):
                d.key("Down")
            d.key("space")
        time.sleep(0.6)
        state = d.state()
        # The panel hangs under the mark; cut the picture to what is drawn.
        d.shot(out / f"{name}-panel.png", crop=(width - 440, 0, 440, height) if d.bar == "top" else None)
        d.run("magick", str(out / f"{name}-panel.png"), "-background", "black", "-gravity", "south", "-splice", "0x1",
              "-trim", "+repage", str(out / f"{name}-panel.png"))
        bad = [line for line in d.log().splitlines()
               if ("WARN" in line or "ERROR" in line) and "HYPRLAND_INSTANCE_SIGNATURE" not in line]
        print(f"{name}: bar {state['bar']['text']!r} dot={state['bar']['dot']} dim={state['bar']['dim']} mode={state['mode']}")
        for line in bad:
            print("   ", line)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("out", type=Path)
    parser.add_argument("--mark", default="")
    parser.add_argument("--only", nargs="*")
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    extra = [
        ("light-asking", "asking", 0, "oak", {"theme": LIGHT}),
        ("small-screen", "off", 0, "elm", {"size": (900, 560)}),
        ("vertical-bar", "asking", 0, None, {"bar": "right"}),
    ]
    for name, fixture, age, root, options in [(*s, {}) for s in STATES] + extra:
        if not args.only or name in args.only:
            shoot(args.out, name, args.mark, fixture, age, root, **options)


if __name__ == "__main__":
    main()

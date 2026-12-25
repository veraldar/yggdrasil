#!/usr/bin/env bash
# make.sh RUN [OUT] — the main film, "what yggdrasil is" (rev 2, 12-15), from a recording run of record.sh.
#   STORY=talk|tree|file make.sh RUN OUT   a close-up film instead (story-<name>.js → <name>.mp4 …; MAX_KB 700)
#   RUN = the run's folder (raw/<film>.ffconcat + <film>.json: the real app's frames and marks, state/films-qr.png)
#   OUT = where the film goes (default RUN/movie): yggdrasil.mp4 (H.264 + AAC, faststart) · yggdrasil.webm ·
#         yggdrasil.jpg (poster, 720 wide) · yggdrasil-sheet.jpg (a frame every 2 s)
# STILLS="3,12,30" make.sh RUN   only writes those seconds as pictures (to look before a full render).
# The story (times, words, voice, cuts, camera) is story.js; the drawing is movie.html.
# Checks: the length, ≤ MAX_KB (3 MB), no blank frame, sound present, both files play to the end. Then look at the sheet.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); ROOT=$(cd "$HERE/../../.." && pwd)
RUN=${1:?the recording run}; OUT=${2:-$RUN/movie}
FONT=${FILMS_FONT:-$ROOT/branch/public/commit-mono-400-regular.woff}
DISPLAY_FONT=${FILMS_DISPLAY_FONT:-/usr/share/fonts/Adwaita/AdwaitaSans-Regular.ttf}   # variable, 100–900 (OFL)
NAME=${STORY:-yggdrasil}; SRC=story.js; [ -n "${STORY:-}" ] && SRC=story-$STORY.js
MAX_KB=${MAX_KB:-$([ -n "${STORY:-}" ] && echo 700 || echo 3000)}
[ -f "$FONT" ] || FONT=$HOME/Work/veraldar-site/fonts/commit-mono-400-regular.woff
for n in talk tree file; do [ -f "$RUN/$n.json" ] && [ -f "$RUN/raw/$n.ffconcat" ] || { echo "no $n recording in $RUN"; exit 1; }; done
mkdir -p "$OUT/footage"
cp "$HERE/movie.html" "$OUT/"; python3 -I "$ROOT/docs/brand/icons.py" --stamp "$OUT/movie.html"; cp "$HERE/$SRC" "$OUT/story.js"; cp "$FONT" "$OUT/font.woff"; cp "$DISPLAY_FONT" "$OUT/display.ttf"
cp "$RUN/state/films-qr.png" "$OUT/footage/qr.png"
# the footage: every recording from its first picture, 30 a second, at the size it was shot (824 wide)
for n in talk tree file; do
  if [ ! -f "$OUT/footage/$n/00001.jpg" ]; then
    mkdir -p "$OUT/footage/$n"
    ffmpeg -v error -y -f concat -safe 0 -i "$RUN/raw/$n.ffconcat" -vf "fps=30,setpts=PTS-STARTPTS" -q:v 2 "$OUT/footage/$n/%05d.jpg"
  fi
done
# the recordings' own marks (start, poster, end, captions) for story.js: window.REC
python3 -I - "$RUN" "$OUT/rec.js" <<'PY'
import json, sys
run, out = sys.argv[1], sys.argv[2]
rec = {}
for n in ("talk", "tree", "file"):
    j = json.load(open(f"{run}/{n}.json"))
    r = {m["mark"]: m["t"] for m in j["marks"] if "mark" in m}
    r["caps"] = [[m["t"], m["cap"]] for m in j["marks"] if "cap" in m]
    r["length"] = j["length"]
    rec[n] = r
open(out, "w").write("window.REC = " + json.dumps(rec, indent=1) + ";\n")
PY
grep -q 'src="rec.js"' "$OUT/movie.html" || sed -i 's#<script src="story.js"></script>#<script src="rec.js"></script>\n<script src="story.js"></script>#' "$OUT/movie.html"
if [ -n "${STILLS:-}" ]; then RENDER_STILLS=$STILLS APP_DIR="$ROOT/branch" node "$HERE/render.mjs" "$OUT"; ls "$OUT"/still-*.png; exit 0; fi
# the frames depend on movie.html, story.js and the marks: another one = shoot again
sig=$(cat "$HERE/movie.html" "$HERE/$SRC" "$OUT/rec.js" | sha256sum | cut -c1-16)
[ "$(cat "$OUT/frames.sig" 2>/dev/null)" = "$sig" ] || { rm -rf "$OUT/frames"; echo "$sig" > "$OUT/frames.sig"; }
# another brand mark (docs/brand/MARK): only the end card shows it, so only its frames are shot again
mark=$(cat "$ROOT/docs/brand/MARK" "$ROOT/docs/brand/"*-mono.svg "$ROOT/docs/brand/marks.json" | sha256sum | cut -c1-16)
if [ "$(cat "$OUT/mark.sig" 2>/dev/null)" != "$mark" ]; then
  at=$(node -e 'const fs=require("fs");globalThis.window=globalThis;for(const f of process.argv.slice(1))(0,eval)(fs.readFileSync(f,"utf8"));console.log(window.ENDC?Math.floor(window.ENDC.at*30):-1)' "$OUT/rec.js" "$OUT/story.js")
  [ "$at" -lt 0 ] || [ ! -d "$OUT/frames" ] || for f in "$OUT/frames"/*.jpg; do n=$(basename "$f" .jpg); [ $((10#$n)) -lt "$at" ] || rm -f "$f"; done
  echo "$mark" > "$OUT/mark.sig"
fi
APP_DIR="$ROOT/branch" nice -n 10 node "$HERE/render.mjs" "$OUT"
cd "$OUT"
ffmpeg -v error -y -framerate 30 -i frames/%05d.jpg -c:v libx264 -preset fast -crf 12 -pix_fmt yuv420p movie-raw.mp4
# the picture: the best quality that keeps the whole file under MAX_KB (the sound is ~64 kb/s)
len=$(ffprobe -v error -show_entries format=duration -of csv=p=0 movie-raw.mp4)
for crf in ${CRFS:-24 25 26 27 28 29 30 31 32 33 34}; do
  ffmpeg -v error -y -i movie-raw.mp4 -an -c:v libx264 -preset slow -crf "$crf" -tune animation -profile:v high -pix_fmt yuv420p -movflags +faststart yggdrasil-silent.mp4
  kb=$(( $(stat -c %s yggdrasil-silent.mp4) / 1024 + $(python3 -c "print(int($len * 64 / 8 * 1000 / 1024))") + 20 ))
  echo "crf $crf → ~$kb kB"
  [ "$kb" -le "$MAX_KB" ] && break
done
# the voice (vo.json: the lines story.js names, written by render.mjs) → yggdrasil.mp4 + yggdrasil.webm
python3 -I "$HERE/../voice/sound.py" yggdrasil-silent.mp4 vo.json "$NAME"
ffmpeg -v error -y -ss "${POSTER_AT:-6.3}" -i movie-raw.mp4 -frames:v 1 -vf scale=720:-2:flags=lanczos -q:v 3 "$NAME.jpg"
ffmpeg -v error -y -i movie-raw.mp4 -vf "fps=1/2,scale=270:-2,tile=7x3:padding=6:color=0x202028" -frames:v 1 -q:v 4 "$NAME-sheet.jpg"
python3 -I - "$MAX_KB" "$NAME" <<'PY'
import os, re, subprocess, sys
d = lambda f: float(subprocess.run(["ffprobe","-v","error","-show_entries","format=duration","-of","csv=p=0",f],capture_output=True,text=True).stdout)
bad = []
N = sys.argv[2]
a, b = d(f"{N}.mp4"), d(f"{N}.webm")
if abs(a - b) > 0.5: bad.append(f"mp4 {a:.1f} s, webm {b:.1f} s")
if a > 60: bad.append(f"{a:.1f} s is too long")
kb = os.path.getsize(f"{N}.mp4") // 1024
if kb > int(sys.argv[1]): bad.append(f"mp4 is {kb} kB")
for f in (f"{N}.mp4", f"{N}.webm"):
    if not subprocess.run(["ffprobe","-v","error","-select_streams","a","-show_entries","stream=codec_name","-of","csv=p=0",f],capture_output=True,text=True).stdout.strip(): bad.append(f"{f} has no sound")
    e = subprocess.run(["ffmpeg","-v","error","-i",f,"-f","null","-"],capture_output=True,text=True).stderr.strip()
    if e: bad.append(f"{f} does not play clean: {e[:200]}")
st = subprocess.run(["ffmpeg","-v","error","-i",f"{N}.mp4","-vf","fps=4,signalstats,metadata=print:file=-","-f","null","-"],capture_output=True,text=True).stdout
t, blank = 0.0, []
for line in st.splitlines():
    m = re.match(r"frame:\d+\s+pts:\S+\s+pts_time:(\S+)", line)
    if m: t = float(m.group(1))
    m = re.match(r"lavfi\.signalstats\.YMAX=(\S+)", line)
    if m and float(m.group(1)) < 60 and 0.3 < t < a - 0.3: blank.append(t)
if blank: bad.append("blank frames at " + ", ".join(f"{x:.1f}" for x in blank[:8]))
print(("PASS" if not bad else "FAIL") + f"  {N}: {a:.1f} s · mp4 {kb} kB · webm {os.path.getsize(f'{N}.webm')//1024} kB · poster {os.path.getsize(f'{N}.jpg')//1024} kB")
for x in bad: print("      ↳ " + x)
sys.exit(1 if bad else 0)
PY

# Humanoit head — a woman's face for the app's states (experiment)

Candidate realistic face next to the Mochi and Vanta skins, made with
[Humanoit](https://github.com/azakhary/humanoit) (pin in `UPSTREAM`).
Owner page: `/api/artifact/humanoit-head.html`, film `/api/artifact/humanoit-head-tour.mp4`.

## What Humanoit is
A browser 3D character editor (MIT JavaScript, three.js, Vite): body, face, strand hair, clothing,
GLB/OBJ/PNG export, an automation dispatcher (`src/automation/`) that its MCP bridge uses.
The realistic head is **MetaHuman data** (Epic, Unreal Engine EULA) fetched separately — so the
upstream code is pinned and fetched by `setup.sh` rather than copied here (36 MB, and the data may
never enter this public repo). Only our glue lives in this folder.

## What we made
- Face: library preset **Lexi** (+ **Sora 05** for comparison), Face fidelity on, strand hair
  **Shadow Blonde · Layered Waves**, top dyed `#2b2d33`, Realistic fill with portrait lighting.
- States: `states/lexi.json` + `states/lexi-extra.json` — one expression recipe per app state
  (skin-spec's ten: idle, listening, speaking, working, delegating, needs you, done, error,
  file in, file out), written only with the rig's own `expression.*` controls.
- Film: `states/film-tour.json` — keyframes + a viseme cycle + blinks, 15 fps, 8.4 s.

## Run it
```sh
HUMANOIT_ACCEPT_TERMS=1 ./setup.sh                      # clone at pin, npm ci, data → ~/.local/share/humanoit-private
~/Work/tree-next/scripts/detach-job.sh humanoit-petite -- ./serve.sh   # editor on 127.0.0.1:5848
export HUMANOIT_DIR=~/.local/share/humanoit/src
cd render
node shoot.mjs ../states/lexi.json /tmp/hm-lexi         # one PNG per state (768x960)
node shoot.mjs ../states/lexi-extra.json /tmp/hm-lexi
node shoot.mjs ../states/sora.json /tmp/hm-sora
node film.mjs ../states/film-tour.json /tmp/hm-film     # PNG frames, ~1 s per frame on the AMD iGPU
ffmpeg -framerate 15 -i /tmp/hm-film/f%04d.png -vf "crop=432:540:72:90,fps=30" \
  -c:v libx264 -pix_fmt yuv420p -crf 23 -movflags +faststart humanoit-head-tour.mp4
cd .. && python3 build-artifact.py /tmp/hm-lexi /tmp/hm-sora humanoit-head.html   # < 100 KB, no scripts
```
`shoot.mjs`/`film.mjs` drive headless Chrome (real GPU via ANGLE/Vulkan) and call
`runEditorCommand(ctx,'control','humanoit_set_controls'|'humanoit_capture',…)` — the same tool calls
the upstream MCP server makes. Library UI steps (face preset, Face fidelity, hairstyle) are clicks.

## Limits seen
- Rendering needs a WebGL2 GPU browser and ~1 s/frame: fit for pre-rendered stills/clips, not a
  live 3D face on the phone.
- Head motion: only pitch posture is exposed; the film moves the face, not the head.
- Teeth read slightly grey at 576 px in fast speech frames.

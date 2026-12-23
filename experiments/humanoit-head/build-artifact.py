#!/usr/bin/env python3
"""build-artifact.py <lexi-stills> <sora-stills> <out.html> — script-free phone page (<100 KB):
one CSS radio tab per app state (skin-spec's ten), images inlined as data: WebP."""
import base64, io, sys
from PIL import Image
lexi, sora, out = sys.argv[1:4]
# app state -> (still, expression recipe in words)
STATES = [
 ("idle","idle","resting, a faint smile"),
 ("listening","listening","brows lifted, eyes on you, soft smile"),
 ("speaking","speaking","jaw open mid-word (the film shows lips moving)"),
 ("working","thinking","eyes up and aside, one brow up, lips pursed"),
 ("delegating","delegating","glance to the side, small smile"),
 ("needs you","needs-you","brows up, eyes wide, lips just parted"),
 ("done","happy","full smile, cheeks up"),
 ("error","concerned","inner brows up, mouth corners down"),
 ("file in","file-in","glance down, brows up: something arrived"),
 ("file out","file-out","pleased look down: sent"),
]
def webp(path, box=(174,190,594,715), size=(288,360), q=36):
    im = Image.open(path).convert("RGB").crop(box).resize(size, Image.LANCZOS)
    b = io.BytesIO(); im.save(b, "WEBP", quality=q, method=6)
    return "data:image/webp;base64," + base64.b64encode(b.getvalue()).decode()
def strip(paths, q=40):
    tiles = [Image.open(p).convert("RGB").crop((144,150,624,750)).resize((130,162), Image.LANCZOS) for p in paths]
    c = Image.new("RGB", (130*len(tiles), 162))
    for i, t in enumerate(tiles): c.paste(t, (130*i, 0))
    b = io.BytesIO(); c.save(b, "WEBP", quality=q, method=6)
    return "data:image/webp;base64," + base64.b64encode(b.getvalue()).decode()
ids = [s[0].replace(" ","-") for s in STATES]
radios = "".join(f'<input type="radio" name="s" id="r-{i}"{" checked" if n==0 else ""}>' for n,i in enumerate(ids))
chips = "".join(f'<label for="r-{i}">{s[0]}</label>' for i,s in zip(ids,STATES))
figs = "".join(f'<figure class="f-{i}"><img alt="{s[0]}" src="{webp(f"{lexi}/{s[1]}.png")}"><figcaption><b>{s[0]}</b> · {s[2]}</figcaption></figure>' for i,s in zip(ids,STATES))
css_show = ",".join(f"#r-{i}:checked~.stage .f-{i}" for i in ids)
css_chip = ",".join(f'#r-{i}:checked~.chips label[for="r-{i}"]' for i in ids)
sora_strip = strip([f"{sora}/idle.png", f"{sora}/happy.png", f"{sora}/speaking.png", f"{lexi}/idle-34.png"])
html = f'''<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Humanoit head · a woman's face in the app's states</title><style>
body{{margin:0;background:#101014;color:#e8e6e1;font:16px/1.5 system-ui,sans-serif}}main{{max-width:560px;margin:0 auto;padding:24px 16px 40px}}h1{{font-size:20px;margin:0 0 6px}}h2{{font-size:17px;margin:28px 0 8px}}a{{color:#ffb35c}}.s{{color:#a9a6a0;font-size:14px}}
input{{position:absolute;opacity:0;pointer-events:none}}.chips{{display:flex;flex-wrap:wrap;gap:6px;margin:14px 0 10px}}.chips label{{padding:6px 11px;border-radius:16px;background:#1d1d24;border:1px solid #2e2e38;font-size:14px;cursor:pointer}}
{css_chip}{{background:#ffb35c;color:#101014;border-color:#ffb35c}}figure{{display:none;margin:0}}{css_show}{{display:block}}
.stage img{{width:100%;max-width:288px;display:block;margin:0 auto;border-radius:14px;aspect-ratio:4/5;background:#1a2030}}figcaption{{text-align:center;font-size:14px;color:#c9c6c0;margin-top:8px}}
.strip{{width:100%;border-radius:10px;display:block}}.cap4{{display:grid;grid-template-columns:repeat(4,1fr);font-size:12px;color:#a9a6a0;text-align:center}}details{{margin:10px 0;background:#17171d;border-radius:10px;padding:8px 12px}}summary{{cursor:pointer;font-weight:600}}li{{margin:6px 0}}
</style></head><body><main>
<h1>A woman's face for the app, made with Humanoit</h1>
<p class="s">23 Dec · candidate face next to Mochi and Vanta · rendered on this computer, nothing live changed</p>
<p>Tap a state. Each picture is the same head, posed only with the library's own face rig (MetaHuman-style muscle controls), in the ten states the app draws.</p>
{radios}<div class="chips">{chips}</div><div class="stage">{figs}</div>
<h2>The film</h2>
<p><a href="/api/artifact/humanoit-head-tour.mp4">Watch the 8-second tour</a>: idle → listening → working → speaking (lips moving) → done → idle, with blinks.</p>
<h2>A second face to compare</h2>
<img class="strip" alt="Sora 05 idle, happy, speaking; Lexi three-quarter" src="{sora_strip}">
<div class="cap4"><span>Sora 05 idle</span><span>Sora 05 done</span><span>Sora 05 speaking</span><span>Lexi from the side</span></div>
<p class="s">Sora 05 is the plainer, more natural face (no eyeliner or freckles). The tabs above use Lexi.</p>
<h2>What Humanoit is</h2>
<details><summary>A 3D character editor in the browser, not a ready-made face</summary><ul>
<li>Open source (MIT code), JavaScript + three.js, runs in Chrome. Body, face, strand hair and clothing in one editor; exports GLB/OBJ and PNG.</li>
<li>The realistic head is <b>MetaHuman data from Epic Games</b>, downloaded separately (83 MB) under the Unreal Engine terms. It cannot go into our repo; rendered pictures and films of it can be used.</li>
<li>Faces: presets (Lexi, Sora 05 and others) on one rig with 40 named expressions and about 250 raw muscle channels. Hair: real strands ("Shadow Blonde · Layered Waves").</li>
<li>So yes, it makes a near-photoreal head. The catch: it needs a GPU browser to render it, about 1 second per frame here. For the app that means pre-rendered pictures or clips, not a live 3D face on the phone.</li></ul></details>
<h2>Open questions</h2>
<ul><li><b>Which face:</b> Lexi (made-up, stylised beauty) or Sora 05 (natural)? Or shape our own from the sliders.</li>
<li><b>Stills or motion:</b> one picture per state (small, under 10 KB each), or a short loop per state (about 50–100 KB each)?</li>
<li><b>Which states matter most:</b> the ten here follow the app's state rule; the brief also named thinking and waiting, drawn here as working and needs you.</li></ul>
<p class="s">Code: branch feature/humanoit-head, folder experiments/humanoit-head (setup, render scripts, the state recipes).</p>
</main></body></html>'''
open(out, "w").write(html)
print(out, len(html.encode()), "bytes")

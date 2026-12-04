"""Segments of reply.txt -> audio/seg-N.pcm (int16 24 kHz) + audio/meta.json, local Kokoro af_heart."""
import json, os, sys, numpy as np

from kokoro import KPipeline
raw = open(os.path.join(os.path.dirname(__file__), 'reply.txt')).read().strip()
import re
parts = re.split(r'\[(calm|curious|focused|determined|frustrated|proud|happy)\]\s*', raw)
segs = []  # (emo, text)
for i in range(1, len(parts), 2):
    segs.append((parts[i], parts[i+1].strip()))
pipe = KPipeline(lang_code='a')
out = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'audio')
os.makedirs(out, exist_ok=True)
meta = []
import torch
for i, (emo, text) in enumerate(segs):
    torch.manual_seed(7)
    chunks = [np.asarray(a, dtype=np.float32) for _, _, a in pipe(text, voice='af_heart')]
    a = np.clip(np.concatenate(chunks), -1, 1)
    pcm = (a * 32767).astype(np.int16)
    open(f'{out}/seg-{i}.pcm', 'wb').write(pcm.tobytes())
    meta.append({'i': i, 'emo': emo, 'text': text, 'samples': int(len(pcm))})
    print(i, emo, len(text), len(pcm) / 24000, flush=True)
json.dump(meta, open(f'{out}/meta.json', 'w'), indent=1)

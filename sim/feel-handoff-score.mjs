// feel-handoff-score.mjs TURNS.json [LIB_DIR] — scores sim/feel-handoff-model.py's turns with the phone's own parser
// (LIB_DIR default branch/lib; pass an older lib to see what that phone would have shown).
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const lib = pathToFileURL(path.resolve(process.argv[3] || path.join(import.meta.dirname, '../branch/lib')) + '/').href;
registerHooks({ resolve: (s, c, n) => (s.startsWith('@/lib/') ? n(new URL(`./${s.slice(6)}.ts`, lib).href, c) : n(s, c)) });
const { buildSpeechRequest } = await import(new URL('./speech-request.ts', lib).href);
const { feelBlocks, parseFeelBlock, findQuoteSpan } = await import(new URL('./feel-plan.ts', lib).href);
const rows = JSON.parse(fs.readFileSync(process.argv[2]));
for (const arm of ['old', 'new']) {
  const mine = rows.filter((r) => r.arm === arm);
  let tool = 0, block = 0, usable = 0, quotes = 0, valid = 0;
  const feelings = new Set(), first = [];
  for (const r of mine) {
    const raw = r.texts.join('\n');
    const req = buildSpeechRequest(raw);
    const qs = feelBlocks(raw).flatMap((b) => parseFeelBlock(b.body).lines).filter((l) => l.quote !== null);
    const ok = qs.filter((l) => findQuoteSpan(req.text, l.quote));
    tool += r.shape.some((s) => s !== 'text');
    block += feelBlocks(raw).length > 0;
    usable += req.cues.length > 0;
    quotes += qs.length;
    valid += ok.length;
    req.cues.forEach((c) => feelings.add(c.emo));
    if (r.latency?.ttfb_ms) first.push(r.latency.ttfb_ms);
    console.log(`${arm} ${r.turn}: ${r.shape.join(' ')} | ${req.cues.map((c) => c.emo).join(' → ') || '(blank card)'} | quotes ${ok.length}/${qs.length} | first word ${r.latency?.ttfb_ms} ms${r.error ? ' | ERROR' : ''}`);
  }
  first.sort((a, b) => a - b);
  const med = first.length % 2 ? first[(first.length - 1) / 2] : (first[first.length / 2 - 1] + first[first.length / 2]) / 2;
  console.log(`== ${arm}: turns ${mine.length}, with a tool ${tool}, plan written ${block}, card has a feeling ${usable}, quotes found word for word ${valid}/${quotes}, distinct feelings ${feelings.size} (${[...feelings].join(', ')}), first word median ${med} ms (${first[0]}–${first.at(-1)})\n`);
}

#!/usr/bin/env node
/** Populated pages for the skins rig (group y, flag off): sessions written into the brain's data dir BEFORE it starts
 *  (cards can't be set through the brain's API — same trick as branch/e2e/tree-seed.mjs).
 *
 *    node sim/skins/seed-populated.mjs <YGG_DATA_DIR>      (rig.sh runs it; the artifacts dir is its sibling, ../artifacts)
 *
 *  Four sessions, every one 5 days old (the row says "5d ago" — it cannot tick over between the baseline's shot and the candidate's):
 *    pop working   card working          pop failed   card failed          pop asks   card blocked, needs you
 *    pop transcript  a user message with a file chip, a reply with a code block, an image, a link to a file in artifacts/
 *  Never point it at a real brain's data dir. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import path from 'node:path';

const dir = process.argv[2];
if (!dir) {
  console.error('usage: seed-populated.mjs <YGG_DATA_DIR>');
  process.exit(2);
}
mkdirSync(path.join(dir, 'session'), { recursive: true });
const art = path.join(dir, '..', 'artifacts');
mkdirSync(art, { recursive: true });

// a small striped PNG (96×54) and a note, in artifacts/
function png(w, h) {
  const crc = (b) => {
    let c = ~0;
    for (const x of b) {
      c ^= x;
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return ~c >>> 0;
  };
  const chunk = (t, d) => {
    const b = Buffer.alloc(12 + d.length);
    b.writeUInt32BE(d.length, 0);
    b.write(t, 4, 'ascii');
    d.copy(b, 8);
    b.writeUInt32BE(crc(b.subarray(4, 8 + d.length)), 8 + d.length);
    return b;
  };
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const o = y * (w * 3 + 1) + 1 + x * 3;
      const s = ((x >> 3) + (y >> 3)) & 1;
      raw[o] = s ? 90 : 40;
      raw[o + 1] = s ? 140 : 70;
      raw[o + 2] = 200;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
writeFileSync(path.join(art, 'pop-shot.png'), png(96, 54));
writeFileSync(path.join(art, 'pop-note.html'), '<!doctype html><title>pop note</title><p>a note for the populated session</p>');

const now = Date.now();
const MODEL = { id: 'glm-5.3-flash', providerID: 'yggdrasil', variant: 'off' };
const AGE = 5 * 24 * 3600_000;
let n = 0;
const mid = () => `msg_pop${String(++n).padStart(4, '0')}`;
function msg(sid, role, parts, at, meta) {
  const id = mid();
  const info = { id, role, sessionID: sid, time: { created: at } };
  if (role === 'assistant') info.time.completed = at + 900;
  if (meta) info.meta = meta;
  return { info, parts: parts.map((p, i) => ({ id: `prt_${id.slice(4)}_${i}`, messageID: id, sessionID: sid, ...p })) };
}
const text = (t) => ({ type: 'text', text: t });
function write(info, messages) {
  writeFileSync(path.join(dir, 'session', `${info.id}.json`), JSON.stringify({ info, messages }, null, 2));
}
function row(id, title, agent, card, messages) {
  const at = now - AGE;
  write(
    {
      id,
      title,
      agent,
      model: MODEL,
      time: { created: at - 600_000, updated: at },
      ...(card && { card: { topic: title, brief: `work on ${title}`, created: at - 600_000, updated: at, needs: '', ...card } }),
    },
    messages(at)
  );
}
const simple = (id, title) => (at) => [msg(id, 'user', [text(`Brief: ${title}.`)], at - 600_000), msg(id, 'assistant', [text(`${title}: on it.`)], at - 300_000)];

row('ses_popworking', 'pop working', 'build', { status: 'working', headline: 'writing the pages', summary: 'pages 1 and 2 are in; 3 is next.' }, simple('ses_popworking', 'pop working'));
row('ses_popfailed', 'pop failed', 'build', { status: 'failed', headline: 'the build failed', summary: 'the test run stopped on a missing file.' }, simple('ses_popfailed', 'pop failed'));
row('ses_popasks', 'pop asks', 'research', { status: 'blocked', headline: 'needs an answer', needs: 'ship the blue skin or the green one? I suggest blue.', summary: 'both are ready.' }, simple('ses_popasks', 'pop asks'));
const hash = 'ab'.repeat(32);
row('ses_poptranscript', 'pop transcript', 'build', null, (at) => [
  msg('ses_poptranscript', 'user', [text('Here are my notes; please check the loop.'), { type: 'file', mime: 'text/plain', filename: 'pop-notes.txt', url: `/file/${hash}`, hash, size: 2048 }], at - 600_000),
  msg(
    'ses_poptranscript',
    'assistant',
    [text('Checked. The loop is fine:\n\n```js\nfor (let i = 0; i < 3; i++) {\n  console.log(i);\n}\n```\n\nThe shape of it, drawn: ![the shot](/api/artifact/pop-shot.png)\n\nThe note is here: [pop-note.html](/api/artifact/pop-note.html)\n')],
    at - 300_000
  ),
]);

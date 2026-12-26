// A fake speech door for the voice cursor (12-07): it answers like the Mac's speech-compat shim with piece
// marks, from a synthetic voice whose every word time is known. NEVER talks to a live service.
//
//   node door.mjs [port] [mode]     a standalone Mac door: POST /audio/speech_stream (body {input, frames,
//                                   segments, …}) — point a twin's SPEACHES_URL at http://127.0.0.1:<port>
//   GET  /truth                     the last reply's pieces and word times (seconds), for the judges
//   POST /mode {mode}               framed | raw (an old door: ignores frames) | onepiece (French: one piece)
//                                   | fixture:<dir> (recorded audio + words.json, framed by its pieces)
//   GET  /reqs                      every request body received
//   GET  /audio/voices              the voices it has: {complete, voices: [{id, lang, model, lang_code}]} (404 in the
//                                   default `voices: null`, as a Mac door from before voice per root)
//   POST /mode {voices, complete, refuse}   which voice ids it has · is the list whole · ids it answers 500 for
// Each voice but the usual one sounds different (its own words' lengths and tones).
//
// The synthetic voice: each word is a tone burst; its length follows the word (letters), commas and
// sentence ends leave pauses, each piece has a little silence at both ends — the rhythm of a TTS voice,
// so the phone's in-piece estimate has a real error to be judged by. The pieces follow speech-cpu's rule
// (first piece ≤ 120 chars, then ≤ 300, cut at sentence ends) — the shim's natural cuts only: since spec
// rev 4 it never cuts at a mood (a `segments` field from an older phone is accepted and ignored).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

export const RATE = 24000;

const KOKORO = 'mlx-community/Kokoro-82M-bf16';
/** a voice's row in GET /audio/voices */
const voiceRow = (id) =>
  id === 'elise'
    ? { id, lang: 'fr', model: 'thaddeusk/Qwen3-TTS-12Hz-1.7B-Elise-v2', lang_code: 'french' }
    : { id, lang: id[0] === 'f' ? 'fr' : 'en', model: KOKORO, lang_code: id[0] };
const seedOf = (voice) => (!voice || voice === 'af_heart' ? 7 : [...voice].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 1));

function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

/** speech-cpu's sentences(): first piece ≤ first chars, then ≤ max; returns [start, end) of each piece in `text` */
function sentencePieces(text, base, firstPiece, maxChars = 300, firstChars = 120) {
  const out = [];
  const re = /(?<=[.!?…:;])\s+|\n+/g;
  const sents = [];
  let pos = 0;
  let m;
  while ((m = re.exec(text))) {
    if (m.index > pos) sents.push([pos, m.index]);
    pos = m.index + m[0].length;
  }
  if (pos < text.length) sents.push([pos, text.length]);
  let cur = null; // [start, end]
  for (let [a, b] of sents) {
    while (b - a > (firstPiece && !out.length ? firstChars : maxChars)) {
      const lim = firstPiece && !out.length ? firstChars : maxChars;
      let cut = text.lastIndexOf(' ', a + lim);
      cut = cut > a ? cut : a + lim;
      out.push(cur ? [cur[0], cut] : [a, cut]);
      cur = null;
      a = cut;
      while (a < b && text[a] === ' ') a++;
    }
    const limit = firstPiece && !out.length ? firstChars : maxChars;
    if (cur && (b - cur[0] > limit || (firstPiece && !out.length))) {
      out.push(cur);
      cur = [a, b];
    } else cur = cur ? [cur[0], b] : [a, b];
  }
  if (cur) out.push(cur);
  return out.map(([a, b]) => ({ charStart: a + base, charEnd: b + base }));
}

/** the door's pieces for `text`: a forced cut at every segment start, speech-cpu's rule inside */
export function macPieces(text, segStarts = []) {
  const cuts = [...new Set([0, ...segStarts.filter((c) => c > 0 && c < text.length)])].sort((a, b) => a - b);
  const out = [];
  for (let k = 0; k < cuts.length; k++) {
    const a = cuts[k];
    let b = k + 1 < cuts.length ? cuts[k + 1] : text.length;
    while (b > a && /\s/.test(text[b - 1])) b--;
    out.push(...sentencePieces(text.slice(a, b), a, k === 0));
  }
  return out;
}

/** synthetic speech of text[cs, ce): PCM + each word's start/end in samples (relative) */
function synthPiece(text, cs, ce, rand) {
  const words = [];
  const segs = [];
  let t = Math.round(0.08 * RATE); // lead silence
  const re = /\S+/g;
  const body = text.slice(cs, ce);
  let m;
  while ((m = re.exec(body))) {
    const w = m[0];
    const letters = w.replace(/[^\p{L}\p{N}]/gu, '').length || 1;
    const dur = Math.round((0.07 + 0.058 * letters) * (0.8 + 0.4 * rand()) * RATE);
    words.push({ charStart: cs + m.index, charEnd: cs + m.index + w.length, start: t, end: t + dur });
    segs.push([t, dur, 170 + 90 * rand()]);
    t += dur;
    if (/[.!?…]["'’”)]*$/.test(w)) t += Math.round((0.36 + 0.12 * rand()) * RATE);
    else if (/[,;:]$/.test(w)) t += Math.round((0.18 + 0.08 * rand()) * RATE);
    else t += Math.round(0.035 * RATE);
  }
  t += Math.round(0.12 * RATE); // tail silence
  const pcm = new Int16Array(t);
  for (const [a, n, f] of segs) {
    for (let i = 0; i < n; i++) {
      const env = Math.min(1, i / 240, (n - i) / 240);
      pcm[a + i] = Math.round(9000 * env * Math.sin((2 * Math.PI * f * i) / RATE));
    }
  }
  return { pcm, words };
}

/** each piece's voice onset, by the deck's rule (lib/speech-marks.ts onsetIn, written again here): the
 *  first 10 ms window of the REPLY's grid at/after the piece's first sample whose RMS reaches 0.012 of
 *  full scale, at most 0.6 s in (or the piece's end); none = the piece's first sample */
export function withOnsets(reply) {
  const w = Math.round(reply.rate * 0.01);
  const thr2 = (0.012 * 32768) ** 2;
  for (const p of reply.pieces) {
    const cap = Math.min(p.sample + 0.6 * reply.rate, p.sample + p.samples);
    p.onset = p.sample;
    for (let k = Math.ceil(p.sample / w); k < Math.ceil(cap / w); k++) {
      let e = 0;
      const b = Math.min(reply.pcm.length, (k + 1) * w);
      for (let i = k * w; i < b; i++) e += reply.pcm[i] * reply.pcm[i];
      if (b > k * w && e / (b - k * w) >= thr2) {
        p.onset = k * w;
        break;
      }
    }
  }
  return reply;
}

/** one reply as the door speaks it: pieces (sample = first sample), word times (seconds), PCM */
export function makeReply(text, segStarts, mode = 'framed', seed = 7) {
  const rand = rng(seed);
  const cut = mode === 'onepiece' ? [{ charStart: 0, charEnd: text.trimEnd().length }] : macPieces(text, segStarts);
  const parts = [];
  const pieces = [];
  const words = [];
  let sample = 0;
  for (const p of cut) {
    const s = synthPiece(text, p.charStart, p.charEnd, rand);
    pieces.push({ ...p, sample, samples: s.pcm.length });
    for (const w of s.words) words.push({ charStart: w.charStart, charEnd: w.charEnd, start: (sample + w.start) / RATE, end: (sample + w.end) / RATE });
    parts.push(s.pcm);
    sample += s.pcm.length;
  }
  const pcm = new Int16Array(sample);
  let o = 0;
  for (const p of parts) pcm.set(p, (o += p.length) - p.length);
  return { text, pieces, words, pcm, rate: RATE };
}

/** the PCM of a 16-bit mono WAV */
function wavPcm(file) {
  const b = fs.readFileSync(file);
  let o = 12;
  while (o + 8 <= b.length) {
    const id = b.toString('ascii', o, o + 4);
    const n = b.readUInt32LE(o + 4);
    if (id === 'data') {
      const data = b.subarray(o + 8, o + 8 + n);
      return new Int16Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.length - (data.length % 2)));
    }
    o += 8 + n + (n % 2);
  }
  throw new Error(`no data chunk in ${file}`);
}

/** a recorded reply: the Mac builder's fixture (iot mac/speech-compat/fixtures/voice-cursor: words.json +
 *  piece-N.wav; word times in seconds from each piece's first sample, real Kokoro) */
export function loadFixture(dir) {
  const j = JSON.parse(fs.readFileSync(path.join(dir, 'words.json'), 'utf8'));
  const parts = j.pieces.map((p) => wavPcm(path.join(dir, p.wav)));
  const pcm = new Int16Array(parts.reduce((a, x) => a + x.length, 0));
  const pieces = [];
  const words = [];
  let o = 0;
  j.pieces.forEach((p, k) => {
    pcm.set(parts[k], o);
    pieces.push({ charStart: p.charStart, charEnd: p.charEnd, sample: o, samples: parts[k].length });
    for (const w of p.words) words.push({ charStart: w.charStart, charEnd: w.charEnd, start: o / j.rate + w.start_s, end: o / j.rate + w.end_s });
    o += parts[k].length;
  });
  return { text: j.text, pieces, words, pcm, rate: j.rate || RATE };
}

const frame = (t, p) => {
  const h = Buffer.alloc(5);
  h[0] = t;
  h.writeUInt32LE(p.length, 1);
  return Buffer.concat([h, p]);
};

/** stream a reply: framed (PIECE before each piece's PCM) or raw, `speed` × realtime, 0.2 s writes */
export async function streamReply(res, reply, { framed, speed = 4, stall = null }) {
  const head = { 'content-type': 'application/octet-stream', 'X-Sample-Rate': String(reply.rate), 'cache-control': 'no-store' };
  if (framed) head['X-Tts-Framing'] = 'v1';
  res.writeHead(200, head);
  const bytes = Buffer.from(reply.pcm.buffer, reply.pcm.byteOffset, reply.pcm.byteLength);
  const step = Math.round(0.2 * reply.rate) * 2;
  let closed = false;
  res.on('close', () => (closed = true));
  for (let k = 0; k < reply.pieces.length && !closed; k++) {
    const p = reply.pieces[k];
    if (framed) res.write(frame(3, Buffer.from(JSON.stringify({ i: k, charStart: p.charStart, charEnd: p.charEnd, sample: p.sample, via: 'cpu' }))));
    const a = p.sample * 2;
    const b = (p.sample + p.samples) * 2;
    for (let o = a; o < b && !closed; o += step) {
      const part = bytes.subarray(o, Math.min(b, o + step));
      res.write(framed ? frame(1, part) : part);
      await new Promise((r) => setTimeout(r, (1000 * 0.2) / speed));
      if (stall && o >= stall.atByte && !stall.done) {
        stall.done = true;
        await new Promise((r) => setTimeout(r, stall.ms));
      }
    }
  }
  res.end();
}

export function readJson(req) {
  return new Promise((ok, bad) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      try {
        ok(JSON.parse(b || '{}'));
      } catch (e) {
        bad(e);
      }
    });
  });
}

/** the door's state + its request handler (`route`: which path is the TTS POST, and which field holds the text) */
export function door({ mode = 'framed', speed = 4 } = {}) {
  const st = { mode, speed, reqs: [], truth: null, voices: null, complete: true, refuse: [] };
  async function handle(req, res, { textField }) {
    const body = await readJson(req);
    st.reqs.push(body);
    if (st.refuse.includes(body.voice)) return void res.writeHead(500).end('no such voice');
    const text = String(body[textField] || '');
    const framedAsk = body.frames === true;
    let reply;
    const fixture = /^fixture(raw)?:(.+)$/.exec(st.mode); // fixture:<dir> framed · fixtureraw:<dir> as an old door
    if (fixture) reply = loadFixture(fixture[2]);
    else reply = makeReply(text, [], st.mode === 'onepiece' ? 'onepiece' : 'framed', seedOf(body.voice));
    if (fixture && reply.text !== text) {
      res.writeHead(409).end('the fixture speaks another text');
      return;
    }
    const raw = st.mode === 'raw' || (fixture && fixture[1]);
    withOnsets(reply);
    st.truth = { text: reply.text, pieces: reply.pieces, words: reply.words, rate: reply.rate, framed: framedAsk && !raw };
    return streamReply(res, reply, { framed: st.truth.framed, speed: st.speed });
  }
  async function control(req, res, u) {
    if (u.pathname === '/truth') return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(st.truth)), true;
    if (u.pathname === '/reqs') return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(st.reqs)), true;
    if (u.pathname.endsWith('/audio/voices') && st.voices)
      return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ complete: st.complete, voices: st.voices.map(voiceRow) })), true;
    if (u.pathname === '/mode' && req.method === 'POST') {
      const b = await readJson(req);
      if (b.mode) st.mode = b.mode;
      if (b.speed) st.speed = b.speed;
      for (const k of ['voices', 'complete', 'refuse']) if (k in b) st[k] = b[k];
      res.writeHead(200).end('ok');
      return true;
    }
    return false;
  }
  return { st, handle, control };
}

// standalone: a Mac door at /audio/speech_stream (the twin's SPEACHES_URL)
if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.argv[2] || 27741);
  const d = door({ mode: process.argv[3] || 'framed' });
  http
    .createServer(async (req, res) => {
      const u = new URL(req.url, 'http://x');
      try {
        if (await d.control(req, res, u)) return;
        if (u.pathname.endsWith('/audio/speech_stream') && req.method === 'POST') return await d.handle(req, res, { textField: 'input' });
        res.writeHead(404).end();
      } catch (e) {
        res.writeHead(500).end(String(e));
      }
    })
    .listen(port, '127.0.0.1', () => console.log(`voice-marks door on ${port} (${d.st.mode})`));
}

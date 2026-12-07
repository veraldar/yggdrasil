// Voice-cursor timing proof: the REAL lib/speech.ts in headless Chromium against the fake door (server.mjs).
//   node proof.mjs [port] [scenario-name-filter]      (start server.mjs on the port first)
//   → results/proof-<stamp>.json + a table on stdout; exit 0 = every judged scenario PASS
//
// What is judged (plan 12-07 test plan; spec rev 4 rules 2–7):
//   piece starts  the lit word switches to a piece's first word at the FIRST animation frame whose media time
//                 is at/after the piece's first sample (0 frames late)
//   cues          the feel plan's cues (ygg:mood + the deck's state, emotion AND stance): a cue on a piece's
//                 first word switches the same way; a cue inside a piece within 0.3 s of its word's true start
//   in-piece      every other word lights within 0.3 s of its true start (framed replies)
//   pause         nothing moves while paused; seek: the caption lands on the target word with the feeling in
//                 force there, with no wrong word in between
//   estimate      old door / one piece: plays to the end, every cue fires in order, the caption follows
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const here = path.dirname(new URL(import.meta.url).pathname);
const require = createRequire(path.join(here, '../../branch/package.json'));
const { chromium } = require('playwright-core');
const PORT = Number(process.argv[2] || 27740);
const ONLY = process.argv[3] || '';
const BASE = `http://127.0.0.1:${PORT}`;
// the long reply (pieces of several sentences, cues mid-sentence) and the spec's example, each with its plan
const LONG = process.env.REPLY_FILE ? fs.readFileSync(process.env.REPLY_FILE, 'utf8').trim() : fs.readFileSync(path.join(here, 'reply.txt'), 'utf8').trim();
const EXAMPLE = fs.readFileSync(path.join(here, 'example.txt'), 'utf8').trim();
const WORD_MAX_S = 0.3;

const SCENARIOS = [
  { name: 'example 1x', mode: 'framed', rate: 1, reply: 'example' },
  { name: 'example 2x', mode: 'framed', rate: 2, reply: 'example' },
  { name: 'framed 1x', mode: 'framed', rate: 1 },
  { name: 'framed 1.5x', mode: 'framed', rate: 1.5 },
  { name: 'framed 2x', mode: 'framed', rate: 2 },
  { name: 'framed 1x, two pauses', mode: 'framed', rate: 1, acts: [{ kind: 'pause', at: 9.3 }, { kind: 'pause', at: 31.7 }] },
  { name: 'framed 1x, seek back + forward', mode: 'framed', rate: 1, acts: [{ kind: 'seek', at: 14, to: 1.6 }, { kind: 'seek', at: 6, to: 40 }] },
  { name: 'framed 2x, pause + seek', mode: 'framed', rate: 2, acts: [{ kind: 'pause', at: 12.2 }, { kind: 'seek', at: 24, to: 8 }] },
  { name: 'old door (raw), 1x', mode: 'raw', rate: 1, estimate: true },
  { name: 'one piece (French-like), 1.5x', mode: 'onepiece', rate: 1.5, estimate: true },
  // the same after one finished reply taught the deck the voice's pace (localStorage oz-tts-spc)
  { name: 'one piece (French-like), 1.5x, learned pace', mode: 'onepiece', rate: 1.5, estimate: true, warm: true },
  { name: 'old door (raw), 1x, learned pace', mode: 'raw', rate: 1, estimate: true, warm: true },
];
// the Mac builder's real Kokoro fixture of the spec example (words.json + piece WAVs, exact word times)
const FIXTURE = process.env.FIXTURE || path.join(process.env.HOME, 'Work/iot-voice-marks/mac/speech-compat/fixtures/voice-cursor');
if (fs.existsSync(path.join(FIXTURE, 'words.json'))) {
  SCENARIOS.unshift(
    { name: 'kokoro example 1x', mode: `fixture:${FIXTURE}`, rate: 1, reply: 'example' },
    { name: 'kokoro example 1.5x', mode: `fixture:${FIXTURE}`, rate: 1.5, reply: 'example' },
    { name: 'kokoro example 2x', mode: `fixture:${FIXTURE}`, rate: 2, reply: 'example' },
    { name: 'kokoro example 1x, pause + seek', mode: `fixture:${FIXTURE}`, rate: 1, reply: 'example', acts: [{ kind: 'pause', at: 6.9 }, { kind: 'seek', at: 9, to: 1.2 }] },
    { name: 'kokoro example, old door (raw), 1x', mode: `fixtureraw:${FIXTURE}`, rate: 1, reply: 'example', estimate: true }
  );
}

async function scenario(browser, sc) {
  const REPLY = sc.reply === 'example' ? EXAMPLE : LONG;
  await fetch(`${BASE}/mode`, { method: 'POST', body: JSON.stringify({ mode: sc.mode, speed: 4 }) });
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.addInitScript(() => {
    // an independent clock: which blob plays, where its samples start (from the blob sizes), its currentTime
    const auds = [];
    const blobs = new Map();
    let starts = 0;
    const A = window.Audio;
    window.Audio = function (...a) {
      const el = new A(...a);
      auds.push(el);
      return el;
    };
    window.Audio.prototype = A.prototype;
    const cu = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (b) => {
      const u = cu(b);
      const samples = (b.size - 44) / 2;
      blobs.set(u, starts);
      starts += samples;
      return u;
    };
    // the element playing now; paused (by the user, or waiting at a seek): the one that played last, if
    // it still holds the same piece
    let last = null;
    window.__resetClock = () => {
      blobs.clear();
      starts = 0;
      last = null;
    };
    window.__abs = () => {
      let el = auds.find((a) => a.src && !a.paused && !a.ended && blobs.has(a.src));
      if (el) last = { el, src: el.src };
      else if (last && last.el.src === last.src && !last.el.ended) el = last.el;
      if (!el) return null;
      return (blobs.get(el.src) + el.currentTime * 24000) / 24000;
    };
    window.__log = { cap: [], frames: [], mood: [], emo: [], acts: [] };
    window.__arm = (sp) => {
      sp.subscribeCaption(() => {
        const c = sp.getCaption();
        window.__log.cap.push({ abs: window.__abs(), ft: document.timeline.currentTime, at: c ? c.at : null, w: c && c.word ? [c.word.start, c.word.end] : null, s: c ? [c.sentence.start, c.sentence.end] : null, ph: sp.getSpeech().phase });
      });
      let emo = null;
      let stance = null;
      sp.subscribeSpeech(() => {
        const st = sp.getSpeech();
        if (st.emo !== emo || st.stance !== stance) {
          emo = st.emo;
          stance = st.stance;
          window.__log.emo.push({ abs: window.__abs(), ft: document.timeline.currentTime, emo, stance, mood: st.mood });
        }
      });
      window.addEventListener('ygg:mood', (e) =>
        window.__log.mood.push({ abs: window.__abs(), ft: document.timeline.currentTime, emo: e.detail.emo, stance: e.detail.stance })
      );
      window.addEventListener('ygg:mood-end', () => window.__log.mood.push({ abs: window.__abs(), end: true }));
      const loop = (ts) => {
        const a = window.__abs();
        if (a !== null) window.__log.frames.push({ abs: a, ts, ph: sp.getSpeech().phase });
        if (!window.__stopFrames) requestAnimationFrame(loop);
      };
      requestAnimationFrame(loop);
    };
  });
  await page.goto(BASE + '/');
  await page.waitForFunction(() => window.__ready === true);
  if (sc.warm) {
    // one reply played to its end first (at 2x, unjudged): the deck learns the voice's pace
    await page.evaluate((reply) => {
      window.__sp.rateSpeech(2);
      window.__sp.startSpeech(reply, 'warm');
    }, REPLY);
    await page.waitForFunction(() => window.__sp.getSpeech().phase === 'playing', null, { timeout: 60_000 });
    await page.waitForFunction(() => window.__sp.getSpeech().phase === 'idle', null, { timeout: 120_000, polling: 200 });
  }
  await page.evaluate(({ reply, rate }) => {
    localStorage.setItem('oz-tts-rate', String(rate));
    window.__resetClock();
    window.__arm(window.__sp);
    window.__sp.rateSpeech(rate);
    window.__sp.startSpeech(reply, 'proof');
  }, { reply: REPLY, rate: sc.rate });

  const waitAbs = (t) => page.waitForFunction((t) => (window.__abs() ?? -1) >= t && window.__sp.getSpeech().phase === 'playing', t, { timeout: 120_000, polling: 'raf' });
  // actions in the listed order, each when the playing media time reaches its `at` after the previous one
  const done = [];
  for (const a of sc.acts || []) {
    await waitAbs(a.at);
    if (a.kind === 'pause') {
      const r = await page.evaluate(() => {
        window.__sp.pauseSpeech();
        return { abs: window.__abs(), cap: window.__log.cap.length, mood: window.__log.mood.length, emo: window.__sp.getSpeech().emo };
      });
      // the element settles on the sample it really stopped at (Chromium may move currentTime by a few
      // tens of ms after pause()): the caption may follow that once; from then on nothing moves
      await page.waitForTimeout(200);
      const snap = () =>
        page.evaluate(() => ({ abs: window.__abs(), cap: window.__log.cap.length, mood: window.__log.mood.length, emo: window.__sp.getSpeech().emo, ph: window.__sp.getSpeech().phase, c: window.__sp.getCaption() }));
      const r1 = await snap();
      await page.waitForTimeout(1300);
      const r2 = await snap();
      await page.evaluate(() => window.__sp.resumeSpeech());
      const settle = { ms: +((r1.abs - r.abs) * 1000).toFixed(1), caps: r1.cap - r.cap, moods: r1.mood - r.mood };
      done.push({
        kind: 'pause',
        at: r.abs,
        settle,
        held:
          r2.cap === r1.cap && r2.mood === r1.mood && r2.emo === r1.emo && Math.abs(r2.abs - r1.abs) < 0.001 && r2.ph === 'paused' && !!r2.c &&
          Math.abs(settle.ms) < 100 && settle.caps <= 1 && settle.moods === 0 && r1.emo === r.emo,
        emo: r.emo,
      });
    } else {
      const r = await page.evaluate((to) => {
        const st = window.__sp.getSpeech();
        const total = Math.max(st.totalEstSec * 24000, st.receivedSec * 24000 + 1);
        const capAt = window.__log.cap.length;
        const from = window.__abs();
        const ft = document.timeline.currentTime;
        window.__sp.seekSpeech((to * 24000) / total);
        return { from, ft, capAt, to: Math.round(((to * 24000) / total) * total) / 24000 };
      }, a.to);
      await page.waitForTimeout(600);
      const after = await page.evaluate((capAt) => ({ caps: window.__log.cap.slice(capAt), emo: window.__sp.getSpeech().emo }), r.capAt);
      done.push({ kind: 'seek', from: r.from, ft: r.ft, to: r.to, caps: after.caps.slice(0, 4), emo: after.emo });
    }
  }
  await page.waitForFunction(() => window.__sp.getSpeech().phase === 'idle', null, { timeout: 180_000, polling: 200 });
  await page.evaluate(() => (window.__stopFrames = true));
  const log = await page.evaluate((reply) => ({
    ...window.__log,
    diag: window.__diag || [],
    capEnd: window.__sp.getCaption(),
    emoEnd: window.__sp.getSpeech().emo,
    cues: window.__sr.buildSpeechRequest(reply).cues, // the feel plan's cues, as the deck read them
  }), REPLY);
  const truth = await (await fetch(`${BASE}/truth`)).json();
  const reqs = await (await fetch(`${BASE}/reqs`)).json();
  await ctx.close();
  return judge(sc, truth, log, done, errors, reqs[reqs.length - 1]);
}

function judge(sc, truth, log, done, errors, req) {
  const R = truth.rate;
  const text = truth.text;
  const frames = log.frames.filter((f) => f.ph === 'playing');
  const firstLit = new Map(); // word charStart → first abs it was lit naturally
  const firstFt = new Map(); // … and the animation frame it happened in
  // the first caption after each seek lands mid-word by design: not a natural switch (by the seek's own
  // frame time, not a guess from the gap — a lead-in silence makes long natural gaps)
  const seekAt = done.filter((d) => d.kind === 'seek').map((d) => d.ft);
  let prevFt = -Infinity;
  for (const c of log.cap) {
    if (c.abs === null) continue;
    const jumped = seekAt.some((ft) => ft > prevFt && ft <= c.ft);
    prevFt = c.ft;
    if (!c.w || jumped) continue;
    if (!firstLit.has(c.w[0])) firstLit.set(c.w[0], c.abs), firstFt.set(c.w[0], c.ft);
  }
  // animation frames that already played at/after the boundary before the one that switched (by the
  // frame's own timestamp: two callbacks of one frame may read the media clock a hair apart)
  const seekFts = done.filter((d) => d.kind === 'seek').map((d) => d.ft);
  const runStart = (ft) => Math.max(-Infinity, ...seekFts.filter((x) => x < ft));
  const framesLate = (boundary, ft) => {
    const from = runStart(ft);
    return frames.filter((f) => f.abs >= boundary - 1e-9 && f.ts < ft - 0.01 && f.ts > from).length;
  };
  const frameStep = (() => {
    const d = [];
    for (let k = 1; k < frames.length; k++) if (frames[k].abs > frames[k - 1].abs) d.push(frames[k].abs - frames[k - 1].abs);
    d.sort((a, b) => a - b);
    return d.length ? d[Math.floor(d.length / 2)] : 0;
  })();
  const out = { name: sc.name, framed: truth.framed, pieces: truth.pieces.length, words: truth.words.length, errors, checks: [], frameMs: +(frameStep * 1000).toFixed(1) };
  const check = (name, ok, detail = '') => out.checks.push({ name, ok, detail });

  // the request: frames, and the words only (no cut points, no feeling: spec rev 4)
  check('request asks for frames, words only', req.frames === true && req.segments === undefined && !/<feel>|sarcastic/.test(req.text), JSON.stringify({ frames: req.frames, segs: req.segments }));
  check('no page errors', errors.length === 0, errors.join(' | '));

  // piece starts (framed): a piece's first word lights at its VOICE ONSET (the door's onset, by the deck's
  // rule), at the first animation frame at/after it — never earlier; the lead-in before it changes nothing
  const pieceRows = [];
  const exact = truth.framed && !sc.estimate; // the door says where each piece starts
  if (exact) {
    const natural = log.cap.filter((c, k) => c.abs !== null && !seekAt.some((ft) => ft > (k > 0 ? log.cap[k - 1].ft : -Infinity) && ft <= c.ft));
    for (const p of truth.pieces) {
      const w = truth.words.find((x) => x.charStart >= p.charStart);
      const b = p.onset / R;
      const at = firstLit.get(w.charStart);
      if (at === undefined) continue; // skipped by a seek
      // in the lead-in: a later piece keeps the previous word (no change at all); the reply's first piece
      // may only show its first sentence with nothing lit yet
      const first = p === truth.pieces[0];
      const leadIn = natural.filter((c) => c.abs >= p.sample / R + 0.0005 && c.abs < b - 0.0005 && (!first || c.w)).length;
      pieceRows.push({
        at: b,
        leadMs: +(((p.onset - p.sample) / R) * 1000).toFixed(0),
        heardMs: +((b - w.start) * 1000).toFixed(0), // onset − the word's true start (reported)
        errMs: +((at - b) * 1000).toFixed(1),
        late: framesLate(b, firstFt.get(w.charStart)),
        leadIn,
        word: text.slice(w.charStart, w.charEnd),
      });
    }
    const bad = pieceRows.filter((r) => r.errMs < -0.5 || r.late > 0 || r.leadIn > 0);
    check(`piece starts: lit at the voice onset's first frame, nothing new in the lead-in (${pieceRows.length} judged)`, pieceRows.length >= Math.min(3, truth.pieces.length) && bad.length === 0, JSON.stringify(bad));
  }
  out.pieceRows = pieceRows;

  // cues: when each one's word is said — a piece's first sample when a piece starts at its word (exact),
  // else the word's true start; the ygg:mood event and the card's state must switch there, stance included
  const cues = log.cues;
  const fired = log.mood.filter((m) => !m.end);
  const seeked = (sc.acts || []).some((a) => a.kind === 'seek');
  const startsPiece = (c) =>
    truth.pieces.find((p) => {
      const [a, b] = [Math.min(p.charStart, c), Math.max(p.charStart, c)];
      return !/\S/.test(text.slice(a, b));
    });
  // a cue on a piece's first word fires at that piece's voice onset; on the reply's first word, at the
  // reply's first sample (the card opens with the planned feeling)
  const cueAt = (c) => {
    const p = truth.framed && !sc.estimate ? startsPiece(c.charStart) : null;
    const w = truth.words.find((x) => x.charStart >= c.charStart);
    const t = p ? (p === truth.pieces[0] ? p.sample : p.onset) / R : w.start;
    return { exact: !!p, t, word: text.slice(w.charStart, w.charEnd) };
  };
  const emoRows = [];
  for (const c of cues) {
    const { exact: ex, t, word } = cueAt(c);
    const same = (m) => m.emo === c.emo && m.stance === c.stance && m.abs >= t - (ex ? 0.001 : WORD_MAX_S + 0.5) && m.abs < t + 1;
    const ev = fired.find(same);
    const st = log.emo.find(same);
    if (!ev && seeked) continue; // a seek jumped over it
    emoRows.push({
      cue: `${c.emo}${c.stance === 'sincere' ? '' : `·${c.stance}`}`,
      word,
      exact: ex,
      at: t,
      evMs: ev ? +((ev.abs - t) * 1000).toFixed(1) : null,
      late: ev && ex ? framesLate(t, ev.ft) : null,
      cardMs: st ? +((st.abs - t) * 1000).toFixed(1) : null,
    });
  }
  if (!sc.estimate) {
    const bad = emoRows.filter(
      (r) =>
        r.evMs === null ||
        r.cardMs === null ||
        Math.abs(r.cardMs - r.evMs) > 0.5 ||
        (r.exact ? r.evMs < -0.5 || r.late > 0 : Math.abs(r.evMs) > WORD_MAX_S * 1000)
    );
    const nx = emoRows.filter((r) => r.exact).length;
    check(
      `cues: event + card at the first frame (${nx} at a piece start), inside a piece within ${WORD_MAX_S}s (${emoRows.length - nx})`,
      emoRows.length >= 2 && bad.length === 0,
      JSON.stringify(bad)
    );
  }
  out.emoRows = emoRows;
  if (!seeked) {
    const key = (m) => `${m.emo}·${m.stance}`;
    const order = fired.map(key).filter((e, k, a) => e !== a[k - 1]);
    const want = cues.map(key).filter((e, k, a) => e !== a[k - 1]);
    check('every cue fires, in order, with its stance', JSON.stringify(order) === JSON.stringify(want), `${order} vs ${want}`);
  }

  // in-piece words
  const pieceFirst = new Set(exact ? truth.pieces.map((p) => truth.words.find((x) => x.charStart >= p.charStart).charStart) : [0]);
  const errs = [];
  for (const w of truth.words) {
    if (pieceFirst.has(w.charStart)) continue;
    const at = firstLit.get(w.charStart);
    if (at === undefined) continue;
    errs.push({ w: text.slice(w.charStart, w.charEnd), err: at - w.start });
  }
  const abs = errs.map((e) => Math.abs(e.err)).sort((a, b) => a - b);
  out.word = {
    judged: errs.length,
    lit: firstLit.size,
    worstS: abs.length ? +abs[abs.length - 1].toFixed(3) : null,
    p95S: abs.length ? +abs[Math.floor(abs.length * 0.95)].toFixed(3) : null,
    meanS: abs.length ? +(abs.reduce((a, b) => a + b, 0) / abs.length).toFixed(3) : null,
    worst: errs.sort((a, b) => Math.abs(b.err) - Math.abs(a.err)).slice(0, 3).map((e) => `${e.w} ${e.err.toFixed(2)}s`),
  };
  if (!sc.estimate) check(`in-piece words within ${WORD_MAX_S}s (worst ${out.word.worstS}s)`, out.word.worstS !== null && out.word.worstS <= WORD_MAX_S);
  const coverage = firstLit.size / truth.words.length;
  if (!(sc.acts || []).some((a) => a.kind === 'seek')) check(`the caption lit the words (${(coverage * 100).toFixed(0)}%)`, coverage >= 0.95);

  // pauses: everything held
  for (const d of done.filter((x) => x.kind === 'pause'))
    check(`pause at ${d.at.toFixed(2)}s holds word + mood (${d.emo}; settled ${d.settle.ms} ms, ${d.settle.caps} caption step)`, d.held, JSON.stringify(d.settle));
  // seeks: the first caption after the seek is the word at the target; the mood is the one in force there
  for (const d of done.filter((x) => x.kind === 'seek')) {
    const tw = [...truth.words].reverse().find((w) => w.start <= d.to + 1e-6) || truth.words[0];
    const first = d.caps.find((c) => c.w);
    const firstW = first ? truth.words.find((w) => w.charStart === first.w[0]) : null;
    const near = firstW && Math.abs(firstW.start - tw.start) <= WORD_MAX_S + 0.05;
    const emoAt = (() => {
      let e = null;
      for (const c of cues) if (cueAt(c).t <= d.to + 1e-6) e = c.emo;
      return e;
    })();
    check(
      `seek ${d.from.toFixed(1)}s → ${d.to.toFixed(1)}s: lands on "${text.slice(tw.charStart, tw.charEnd)}" (got "${firstW ? text.slice(firstW.charStart, firstW.charEnd) : '-'}"), mood ${emoAt}`,
      near && d.emo === emoAt && (!first || first.at >= d.to - 0.05),
      JSON.stringify(d.caps.slice(0, 2))
    );
  }
  // the end: the card goes, the mood clears
  check('the end clears the caption and the mood', log.capEnd === null && log.emoEnd === null && log.mood.some((m) => m.end));
  out.diag = log.diag.filter((x) => x.includes('marks'));
  out.pass = out.checks.every((c) => c.ok);
  return out;
}

const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--no-sandbox'] });
const results = [];
for (const sc of SCENARIOS) {
  if (ONLY && !sc.name.includes(ONLY)) continue;
  const r = await scenario(browser, sc);
  results.push(r);
  console.log(`\n== ${r.name}: ${r.pass ? 'PASS' : 'FAIL'}   (${r.framed ? 'framed' : 'raw'}, ${r.pieces} pieces, ${r.words} words, frame ${r.frameMs} ms media; ${r.diag.join('; ')})`);
  for (const c of r.checks) console.log(`  ${c.ok ? 'ok  ' : 'FAIL'} ${c.name}${c.ok || !c.detail ? '' : `  — ${c.detail.slice(0, 300)}`}`);
  if (r.pieceRows.length)
    console.log(
      `  piece starts (lead-in ms · lit ms after the onset / frames late · onset − true word start ms): ${r.pieceRows
        .map((x) => `${x.word}@${x.at.toFixed(2)} lead ${x.leadMs} · +${x.errMs}/${x.late} · ${x.heardMs}`)
        .join('  ')}`
    );
  if (r.emoRows.length)
    console.log(
      `  cues (ms after the word: event / card / frames late; * = at a piece start): ${r.emoRows
        .map((x) => `${x.cue}@"${x.word}"${x.exact ? '*' : ''} ${x.evMs}/${x.cardMs}${x.exact ? `/${x.late}` : ''}`)
        .join('  ')}`
    );
  console.log(`  words: ${r.word.judged} judged, worst ${r.word.worstS}s, p95 ${r.word.p95S}s, mean ${r.word.meanS}s  (${r.word.worst.join(', ')})`);
}
await browser.close();
fs.mkdirSync(path.join(here, 'results'), { recursive: true });
const file = path.join(here, 'results', `proof-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
fs.writeFileSync(file, JSON.stringify(results, null, 1));
const allPass = results.every((r) => r.pass);
console.log(`\n${allPass ? 'GREEN' : 'RED'}: ${results.filter((r) => r.pass).length}/${results.length} scenarios  → ${file}`);
process.exit(allPass ? 0 : 1);

// Timing proof: the real lib/speech.ts in headless Chromium against the fake wrapper (server.mjs).
//   node proof.mjs [port]     (start server.mjs first)   -> results/proof.json + a table on stdout
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const here = path.dirname(new URL(import.meta.url).pathname);
const require = createRequire(path.join(here, '../../branch/package.json'));
const { chromium } = require('playwright-core');
const PORT = Number(process.argv[2] || 27733);
const BASE = `http://127.0.0.1:${PORT}`;
const meta = JSON.parse(fs.readFileSync(path.join(here, 'audio/meta.json'), 'utf8'));
const reply = fs.readFileSync(path.join(here, 'reply.txt'), 'utf8').trim();
let run = 0;
const expected = meta.map((m) => {
  const s = run;
  run += m.samples;
  return { emo: m.emo, sec: s / 24000 };
});

const SCENARIOS = [
  { name: 'framed 1.0x', mode: 'framed', rate: 1, pauses: [] },
  { name: 'framed 1.5x', mode: 'framed', rate: 1.5, pauses: [] },
  { name: 'framed 1.0x + 2 pauses', mode: 'framed', rate: 1, pauses: [15.5, 29.9] },
  { name: 'framed 1.5x + 2 pauses', mode: 'framed', rate: 1.5, pauses: [15.5, 29.9] },
  { name: 'estimate 1.0x', mode: 'raw', rate: 1, pauses: [] },
  { name: 'estimate 1.5x', mode: 'raw', rate: 1.5, pauses: [] },
];

async function scenario(browser, sc) {
  await fetch(`${BASE}/mode`, { method: 'POST', body: JSON.stringify({ mode: sc.mode }) });
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('pageerror', String(e)));
  await page.addInitScript(() => {
    window.__auds = [];
    window.__urls = [];
    window.__ev = [];
    const A = window.Audio;
    window.Audio = function (...a) {
      const el = new A(...a);
      window.__auds.push(el);
      return el;
    };
    window.Audio.prototype = A.prototype;
    const cu = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (b) => {
      const u = cu(b);
      window.__urls.push(u);
      return u;
    };
    // independent reading of the PLAYING element at the moment the event is delivered
    const where = () => {
      const el = window.__auds.find((a) => !a.paused && a.src);
      if (!el) return null;
      const i = window.__urls.indexOf(el.src);
      return { abs: i * 10 + el.currentTime, rate: el.playbackRate, piece: i };
    };
    window.__where = where;
    window.addEventListener('ygg:mood', (e) => window.__ev.push({ d: e.detail, w: where(), wall: performance.now(), root: [document.documentElement.style.getPropertyValue('--emo'), document.documentElement.style.getPropertyValue('--mood')] }));
    window.addEventListener('ygg:mood-end', () => window.__ev.push({ end: true, wall: performance.now() }));
  });
  await page.goto(BASE + '/');
  await page.waitForFunction(() => window.__ready === true);
  await page.evaluate(({ reply, rate }) => {
    localStorage.setItem('oz-tts-rate', String(rate));
    window.__sp.startSpeech(reply, 'proof');
    window.__sp.rateSpeech(rate);
  }, { reply, rate: sc.rate });
  // pauses: pause when the playing element crosses a media position, hold 2 s, resume
  const paused = [];
  for (const at of sc.pauses) {
    await page.waitForFunction((at) => (window.__where()?.abs ?? 0) >= at, at, { timeout: 90_000, polling: 10 });
    const t0 = await page.evaluate(() => (window.__sp.pauseSpeech(), performance.now()));
    await page.waitForTimeout(2000);
    const t1 = await page.evaluate(() => (window.__sp.resumeSpeech(), performance.now()));
    paused.push({ at, heldMs: Math.round(t1 - t0) });
  }
  await page.waitForFunction(() => window.__sp.getSpeech().phase === 'idle', null, { timeout: 120_000, polling: 100 });
  const ev = await page.evaluate(() => window.__ev);
  const diag = await page.evaluate(() => window.__diag || []);
  const reqs = await (await fetch(`${BASE}/reqs`)).json();
  await ctx.close();
  const fired = ev.filter((e) => e.d);
  const rows = fired.map((e, k) => {
    const exp = expected.find((x) => x.emo === e.d.emo);
    return {
      emo: e.d.emo, mood: e.d.mood, via: e.d.via, expectedSec: exp.sec, firedAtSec: e.w?.abs ?? null,
      errMs: e.w ? Math.round((e.w.abs - exp.sec) * 1000) : null, eventT: +e.d.t.toFixed(3), eventCt: +e.d.ct.toFixed(3),
      rate: e.w?.rate, css: e.root.join('/'), wallMs: Math.round(e.wall),
    };
  });
  return { sc, rows, paused, diag, ended: ev.some((e) => e.end), lastReq: reqs[reqs.length - 1] };
}

const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--no-sandbox'] });
const out = [];
for (const sc of SCENARIOS) {
  const r = await scenario(browser, sc);
  out.push(r);
  console.log(`\n== ${sc.name}  (diag: ${r.diag.filter((d) => d.startsWith('tts: mood')).join('; ')})  pauses: ${JSON.stringify(r.paused)}`);
  for (const x of r.rows) console.log(`  ${x.emo.padEnd(11)} via=${x.via.padEnd(8)} expect ${x.expectedSec.toFixed(3)}s  fired@ ${x.firedAtSec?.toFixed(3)}s  err ${String(x.errMs).padStart(5)} ms  rate ${x.rate}  css=${x.css}`);
  console.log(`  fired ${r.rows.length}/${expected.length}, mood-end seen: ${r.ended}`);
}
await browser.close();
fs.mkdirSync(path.join(here, 'results'), { recursive: true });
fs.writeFileSync(path.join(here, 'results/proof.json'), JSON.stringify({ expected, out }, null, 1));

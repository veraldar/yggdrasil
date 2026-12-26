// An agent with feelings on the rig (owner 12-26: "simulate as agent interacting with emotions"): MAIN plays the conversations of
// emotion-scenes.json while a page wears the REAL Mochi or Vanta, and the figure on the screen is watched — the feeling it is told,
// when, what it paints, how it looks while work runs — in text mode (the reply is played with its listen key) and in hands-free B
// (the turn comes in as speech, the page speaks the answer by itself). Everything on sim/skins/rig.sh; never a live door, never a live voice.
// LOOK=<look> wears another look of the pack (LOOK=silver: Vanta's second head); PACK_VANTA=<dir> takes the pack from a folder instead of its repo.
// CDP=<http://…> drives a browser that is already running (mac-gpu.sh: one on a machine with a GPU, through a tunnel).
//   node emotions.cjs <outdir>    env: PW · SLOT · RIG · APP · SKINS=blob,vanta · MODES=text,free · SCENES=<ids> · ROUNDS=1 · GPU=0 (software)
// Numbers in <outdir>/numbers.json and at the end: fps (the stage's own `perf` and the page's frames), first byte per route, turn → first
// words, turn → voice, unanswered turns, how far each feeling is from its word, processor time.
const { chromium, devices } = require(process.env.PW || 'playwright');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const HOME = process.env.HOME;
const OUT = path.resolve(process.argv[2] || path.join(HOME, '.cache/skin-emotions/out'));
const SLOT = Number(process.env.SLOT || 0);
const PORT = (n) => n + 100 * SLOT;
const APP = process.env.APP || `http://127.0.0.1:${PORT(8300)}`;
const BRAIN = `http://127.0.0.1:${PORT(4300)}`;
const DOOR = `http://127.0.0.1:${PORT(4302)}`;
const RIG = process.env.RIG || path.join(HOME, `.cache/skins-apphost/rig${SLOT ? `-s${SLOT}` : ''}`);
const SKINS = (process.env.SKINS || 'blob,vanta').split(',');
const MODES = (process.env.MODES || 'text,free').split(',');
const ROUNDS = Number(process.env.ROUNDS || 1);
const GPU = process.env.GPU !== '0';
const ALL = JSON.parse(fs.readFileSync(path.join(__dirname, 'emotion-scenes.json'), 'utf8')).scenes;
const SCENES = process.env.SCENES ? ALL.filter((s) => process.env.SCENES.split(',').includes(s.id)) : ALL;
const NAMES = { blob: 'Mochi', vanta: 'Vanta' };
fs.mkdirSync(OUT, { recursive: true });
const TOKEN = fs.readFileSync(path.join(RIG, 'door-token'), 'utf8').trim();
const SID = fs.readFileSync(path.join(RIG, 'main-id'), 'utf8').trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const load = () => Number(fs.readFileSync('/proc/loadavg', 'utf8').split(' ')[0]);
const j = async (u, o = {}) => {
  const r = await fetch(u, { ...o, headers: { 'content-type': 'application/json', ...(o.headers || {}) } });
  const t = await r.text();
  try { return JSON.parse(t); } catch { return t; }
};
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail: String(detail) });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === '' ? '' : `  — ${String(detail).slice(0, 700)}`}`);
};
const pct = (a, q) => { const s = a.filter(Number.isFinite).sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : null; };
const stat = (a) => ({ n: a.length, p50: pct(a, 0.5), p95: pct(a, 0.95), max: pct(a, 1) });

async function realPacks() {
  const { packDir } = await import(path.join(process.env.YGG_SKIN || path.join(HOME, 'Work/skins/ygg-skin'), 'kit/lib/pack.mjs'));
  const pins = JSON.parse(fs.readFileSync(path.join(__dirname, 'real-packs.json'), 'utf8'));
  const out = {};
  for (const n of SKINS) {
    const repo = path.join(process.env.SKIN_REPOS || path.join(HOME, 'Work/skins'), pins[n].repo);
    const rev = process.env[`REAL_${n.toUpperCase()}`] || pins[n].rev;
    const commit = execFileSync('git', ['-C', repo, 'rev-parse', rev]).toString().trim();
    const dir = path.join(OUT, `.real-${n}`);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const local = process.env[`PACK_${n.toUpperCase()}`];
    if (local) fs.cpSync(local, path.join(dir, 'pack'), { recursive: true });
    else execFileSync('bash', ['-c', `git -C '${repo}' archive ${commit} pack | tar -x -C '${dir}'`]);
    const m = JSON.parse(fs.readFileSync(path.join(dir, 'pack/skin.json'), 'utf8'));
    const { id: sha256, text } = packDir(path.join(dir, 'pack'));
    if (local) fs.writeFileSync(path.join(dir, 'PACK.sha256'), text);
    else execFileSync('bash', ['-c', `git -C '${repo}' show ${commit}:PACK.sha256 > '${dir}/PACK.sha256'`]);
    const r = await fetch(`${BRAIN}/skins/install`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ygg-door': TOKEN }, body: JSON.stringify({ dir }) });
    if (r.status !== 200) console.log(`  install ${n}: ${r.status} ${(await r.text()).slice(0, 200)}`);
    out[n] = { id: m.id, sha256, look: m.looks.includes(process.env.LOOK) ? process.env.LOOK : m.looks[0], theme: null, version: m.version };
  }
  return out;
}

/** in the page, before it starts: every feeling the app fires, everything the figure is told (a drawn stage's attributes, a live stage's
 *  messages, both read in the figure's own document), its fps, the page's frames, long tasks */
const spy = () => {
  if (window !== top) return;
  localStorage.setItem('bifrost-door', 'v2');
  localStorage.setItem('bifrost-first-turn', '1');
  const E = (window.__emo = { fired: [], told: [], perf: [], frames: [], long: [] });
  const now = () => performance.now();
  addEventListener('ygg:mood', (e) => E.fired.push({ t: now(), emo: e.detail.emo, stance: e.detail.stance === 'sincere' ? null : e.detail.stance, at: e.detail.t }));
  addEventListener('ygg:mood-end', () => E.fired.push({ t: now(), emo: null, stance: null }));
  addEventListener('message', (e) => {
    const d = e.data;
    if (!d || d.ygg !== 'skin/1' || d.kind !== 'perf') return;
    if (!d.kept) E.perf.push([now(), d.fps]);
    // KEEP=1 (WebGL drawn by the processor): the host's "under 15 fps for 10 s" would end the run, so it hears 20; what is recorded is the real rate
    if (window.__keep && !d.kept && d.fps < 20) { e.stopImmediatePropagation(); dispatchEvent(new MessageEvent('message', { data: { ...d, fps: 20, kept: true }, source: e.source, origin: e.origin })); }
  }, true);
  try { new PerformanceObserver((l) => { for (const x of l.getEntries()) E.long.push([x.startTime, x.duration]); }).observe({ type: 'longtask', buffered: true }); } catch { /* no long tasks */ }
  let last = '';
  const tell = (x) => { const k = JSON.stringify(x); if (k !== last) { last = k; E.told.push({ t: now(), ...x }); } };
  let live = { pose: 'idle', state: 'idle', needs: false, subs: 0, emo: null, stance: null };
  const seen = new WeakSet();
  let prev = 0;
  const tick = (ts) => {
    if (prev) E.frames.push(Math.round((ts - prev) * 10) / 10);
    prev = ts;
    const f = [...document.querySelectorAll('.oz-skin-stage')].find((x) => getComputedStyle(x).visibility === 'visible')?.querySelector('iframe');
    const h = f?.contentDocument?.documentElement;
    if (h?.dataset.kind === 'drawn') {
      const d = h.dataset;
      tell({ pose: d.pose, state: d.state, needs: d.needs === '1', subs: Number(h.style.getPropertyValue('--subs') || 0), emo: d.emo ?? null, stance: d.stance ?? null });
    } else if (f && f.srcdoc && f.contentWindow && !seen.has(f.contentWindow)) {
      seen.add(f.contentWindow);
      f.contentWindow.addEventListener('message', (e) => {
        const d = e.data;
        if (e.source !== window || !d || d.ygg !== 'skin/1') return;
        if (d.kind === 'snap') live = { ...live, pose: d.pose, state: d.state, needs: d.needs, subs: d.counts.subs };
        else if (d.kind === 'mood') live = { ...live, emo: d.emo, stance: d.stance };
        else return;
        tell(live);
      });
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
};

/** the voice door's word times for a phrase of the reply: seconds from the start of the voice */
async function wordAt(phrase, from = 0) {
  const t = await j(`${DOOR}/truth`);
  const i = t?.text?.indexOf(phrase, from) ?? -1;
  if (i < 0) return null;
  const p = t.pieces.find((x) => i >= x.charStart && i < x.charEnd);
  const w = t.words.find((x) => x.charEnd > i);
  return w ? { sec: (w.start ?? w.sample ?? 0) / t.rate, i, piece: p } : null;
}
const phrasesOf = (s) => {
  const plan = s.reply.split('<feel>')[1];
  if (plan) return [s.reply.slice(0, 14), ...[...plan.matchAll(/"([^"]+)"/g)].map((m) => m[1])];
  return [...s.reply.matchAll(/\[mood:\w+\]\s*([^[]{4,14})/g)].map((m) => m[1]);
};

const drain = (p) => p.evaluate(() => { const e = window.__emo; const o = { ...e, now: performance.now(), res: performance.getEntriesByType('resource').filter((r) => /\/api\//.test(r.name)).map((r) => [new URL(r.name).pathname, r.requestStart, r.responseStart, r.responseEnd]) }; window.__emo.fired = []; window.__emo.told = []; window.__emo.perf = []; window.__emo.frames = []; window.__emo.long = []; performance.clearResourceTimings(); return o; });
const dismiss = async (p) => { for (let k = 0; k < 4; k++) { const d = p.locator('button', { hasText: /^(dismiss|fine|ok, got it)$/ }); if (!(await d.count())) break; await d.first().click({ timeout: 2000 }).catch(() => {}); await p.waitForTimeout(200); } };
const lastTold = (p, f) => p.waitForFunction(f, null, { timeout: 60000, polling: 50 }).then(() => true, () => false);

async function run(b, n, skin, mode, round, nums) {
  const who = `${NAMES[n]} · ${mode}`;
  const c = await b.newContext({ ...devices['Pixel 7'], viewport: { width: 360, height: 640 }, screen: { width: 360, height: 640 }, deviceScaleFactor: 2, serviceWorkers: 'block', permissions: ['microphone'] });
  if (nums.keep) await c.addInitScript(() => { window.__keep = true; window.__YGG_HOLD_3D = true; }); // the second head would go flat on a machine without a GPU
  await c.addInitScript(spy);
  const p = await c.newPage();
  const errs = [];
  p.on('pageerror', (e) => { if (!/sandbox|serviceWorker|localStorage/i.test(String(e))) errs.push(String(e).slice(0, 200)); });
  await p.goto(`${APP}/session/main`, { waitUntil: 'domcontentloaded' });
  await p.waitForSelector('textarea, [data-testid="free-strip"]', { timeout: 60000 });
  await p.evaluate(() => performance.setResourceTimingBufferSize(4000));
  await p.locator('button', { hasText: /^(dismiss|fine|ok, got it)$/ }).first().waitFor({ timeout: 4000 }).catch(() => {});
  await dismiss(p);
  const fig = n === 'vanta' ? '[data-testid="skin-main"]' : mode === 'free' ? '[data-testid="skin-dock"]' : '[data-testid="skin-text-spot"] [data-testid="skin-home"]';
  if (mode === 'free') {
    await p.locator('[data-testid="composer-mic"]').click({ timeout: 15000 });
    await p.waitForSelector('[data-testid="free-strip"]', { timeout: 60000 });
  }
  const up = await p.waitForSelector(`${fig}[data-state="ready"]`, { timeout: 60000 }).then(() => true, () => false);
  check(`[${who}] the figure is on the page`, up);
  if (!up) { await c.close(); return; }
  await p.waitForTimeout(2500);
  const cdp = await b.newBrowserCDPSession();
  const cpu = async () => (await cdp.send('SystemInfo.getProcessInfo')).processInfo.reduce((m, x) => m.set(x.id, { type: x.type, t: x.cpuTime }), new Map());
  const shot = async (name) => { const r = await p.locator(fig).first().boundingBox().catch(() => null); if (r) return p.screenshot({ path: path.join(OUT, name), clip: { x: Math.max(0, r.x), y: Math.max(0, r.y), width: Math.min(360, r.width), height: Math.min(640, r.height) } }).catch(() => {}); };

  for (const s of SCENES) {
    const tag = `[${who} · ${s.id}]`;
    // his words carry their number, so the brain never takes the same words for a repeat
    const say = s.say;
    fs.writeFileSync(path.join(RIG, 'mock-script.json'), JSON.stringify({ turns: [{ say: '[inbox] Rep', reply: '(quiet)' }, ...ALL.map(({ say, reply, nap, pace, tools, fail }) => ({ say, reply, nap, pace, tools, fail }))] }));
    await lastTold(p, () => !['speaking', 'working'].includes(document.querySelector('.oz-skin-stage')?.dataset.pose));
    await drain(p);
    const a0 = await cpu();
    const w0 = Date.now();
    const count = (await j(`${BRAIN}/session/${SID}/message`)).length;
    const t0 = await p.evaluate(() => performance.now());
    if (mode === 'text') {
      await p.locator('textarea').last().fill(say);
      await p.getByRole('button', { name: 'send', exact: true }).click();
    } else {
      const r = await fetch(`${BRAIN}/session/${SID}/message?async=1`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ygg-door': TOKEN }, body: JSON.stringify({ parts: [{ type: 'text', text: say }], modality: 'voice' }) });
      if (r.status >= 300) console.log(`  ${tag} post ${r.status} ${(await r.text()).slice(0, 160)}`);
    }
    if (s.sub) {
      const sub = await j(`${BRAIN}/session`, { method: 'POST', body: JSON.stringify({ title: `emotions ${s.id}`, parentID: SID, agent: 'build', engine: 'root' }) });
      await j(`${BRAIN}/session/${sub.id}/message?async=1`, { method: 'POST', body: JSON.stringify({ parts: [{ type: 'text', text: `sleep ${s.sub} reply with exactly: found` }] }) });
    }
    // answered = the brain holds a finished answer (or, for a failing scene, an error)
    let answer = null;
    for (const end = Date.now() + 60000; Date.now() < end; await sleep(150)) {
      const ms = await j(`${BRAIN}/session/${SID}/message`).catch(() => []);
      const m = Array.isArray(ms) ? ms.slice(count).reverse().find((x) => x.info?.role === 'assistant' && (x.info?.time?.completed || x.info?.error)) : null;
      const text = m && (m.parts || []).filter((x) => x.type === 'text').map((x) => x.text || '').join('');
      if (m && (m.info.error || text.trim())) { answer = { ms: Date.now() - w0, text, error: m.info.error || null }; break; }
    }
    nums.turns.push({ n, mode, scene: s.id, answered: !!answer && (s.fail ? !!answer.error : !answer.error), ms: answer?.ms, wanted: s.fail ? 'an error' : 'an answer' });
    if (s.fail) {
      await lastTold(p, () => window.__emo.told.some((x) => x.state === 'error'));
      await p.waitForTimeout(3500);
      const d = await drain(p);
      const shown = d.told.find((x) => x.state === 'error');
      nums.failed.push({ n, mode, ms: shown ? Math.round(shown.t - t0) : null });
      await shot(`${n}-${mode}-${s.id}.png`);
      const held = await p.evaluate(() => document.querySelector('.oz-skin-stage')?.dataset.pose);
      check(`${tag} a run that fails: the figure shows it and holds it`, d.told.some((x) => x.state === 'error') && held === 'error', JSON.stringify({ held, shownMs: shown && Math.round(shown.t - t0), brainMs: answer?.ms, told: d.told.map((x) => x.pose) }));
      await dismiss(p);
      continue;
    }
    if (!answer) { check(`${tag} the turn is answered`, false, 'no answer in 60 s'); continue; }
    const asked = mode === 'text' ? await p.evaluate(() => performance.now()) : null;
    if (mode === 'text') await p.getByTestId('listen-chip').click({ timeout: 15000 }).catch((e) => console.log(`  ${tag} no listen key: ${String(e).slice(0, 120)}`));
    const spoke = await p.waitForFunction(() => document.querySelector('.oz-skin-stage')?.dataset.pose === 'speaking', null, { timeout: 30000, polling: 30 }).then(() => p.evaluate(() => performance.now()), () => null);
    // a picture of each feeling, 600 ms into it
    const shots = [];
    let have = 0;
    for (const end = Date.now() + 120000; spoke && Date.now() < end; ) {
      const st = await p.evaluate(() => ({ told: window.__emo.told.filter((x) => x.pose === 'speaking' && x.emo).length, last: window.__emo.told.at(-1), pose: document.querySelector('.oz-skin-stage')?.dataset.pose, t: performance.now() }));
      if (st.pose !== 'speaking' && !(await p.evaluate(async () => { await new Promise((r) => setTimeout(r, 900)); return document.querySelector('.oz-skin-stage')?.dataset.pose === 'speaking'; }))) break;
      if (round === 0 && st.told > have && st.last?.emo && st.t - st.last.t > 600) { have = st.told; const f = `${n}-${mode}-${s.id}-${have}-${st.last.emo}${st.last.stance ? '-' + st.last.stance : ''}.png`; await shot(f); shots.push(f); }
      await sleep(60);
    }
    await p.waitForTimeout(1200);
    const d = await drain(p);
    const a1 = await cpu();
    const wall = (Date.now() - w0) / 1000;
    const ms = (re) => Math.round([...a1].reduce((m, [id, x]) => (re.test(x.type) ? m + x.t - (a0.get(id)?.t ?? 0) : m), 0) * 1000 / wall);
    nums.cpu.push({ n, mode, gpu: ms(/gpu/i), page: ms(/renderer/i) });
    nums.perf.push(...d.perf.map(([t, fps]) => ({ n, mode, fps, load: load(), speaking: spoke != null && t >= spoke })));
    nums.frames.push({ n, mode, scene: s.id, load: load(), f: d.frames, long: d.long.map((x) => Math.round(x[1])) });
    for (const [u, q, r] of d.res) if (r > 0 && q > 0) nums.bytes.push({ n, mode, route: u.replace(/ses_\w+|[0-9a-f]{40,}|\/main-[\w-]+/g, '*'), ms: r - q });
    nums.voice.push({ n, mode, scene: s.id, answerMs: answer.ms, voiceMs: spoke == null ? null : Math.round(spoke - t0), listenMs: spoke == null || asked == null ? null : Math.round(spoke - asked) });
    // the feelings: what the page fired and what the figure was told, runs of the same one taken together
    const key = (x) => `${x.emo}${x.stance ? ' ' + x.stance : ''}`;
    const seq = (l) => l.map(key).filter((x, i, a) => i === 0 || a[i - 1] !== x);
    const want = seq(s.cues.map(([emo, stance]) => ({ emo, stance })));
    const fired = seq(d.fired.filter((x) => x.emo));
    const toldL = d.told.filter((x) => x.pose === 'speaking' && x.emo);
    const told = seq(toldL);
    const eq = (a, z) => JSON.stringify(a) === JSON.stringify(z);
    // a drawn stage wears calm while it speaks without a feeling; a feeling shown before the first cue counts as wrong only if it is not calm
    const strip = (a) => (want[0] !== 'calm' && a[0] === 'calm' ? a.slice(1) : a);
    check(`${tag} spoken, and the figure is told exactly the feelings of the answer, in their order`, spoke != null && eq(fired, want) && eq(strip(told), want), JSON.stringify({ want, fired, told, voiceMs: spoke && Math.round(spoke - t0) }));
    // a reply that opens with a feeling: how long the figure speaks with another face first
    const i0 = toldL.findIndex((x) => key(x) === want[0]);
    if (want.length && i0 > 0) nums.wrongFirst.push({ n, mode, scene: s.id, ms: Math.round(toldL[i0].t - toldL[0].t), face: toldL[0].emo });
    else if (want.length && i0 === 0) nums.wrongFirst.push({ n, mode, scene: s.id, ms: 0 });
    // from the page's event to the figure, and from the word to the event
    const lag = [];
    for (const f of d.fired.filter((x) => x.emo)) { const g = d.told.find((x) => x.t >= f.t - 1 && x.emo === f.emo && x.stance === f.stance); if (g) lag.push(Math.round((g.t - f.t) * 10) / 10); }
    nums.lag.push(...lag.map((x) => ({ n, mode, ms: x })));
    const ph = phrasesOf(s);
    const off = [];
    let from = 0;
    const fires = d.fired.filter((x) => x.emo);
    for (let k = 0; k < Math.min(ph.length, fires.length); k++) { const w = await wordAt(ph[k].trim(), from); if (!w) continue; from = w.i + 1; off.push(Math.round((fires[k].at - w.sec) * 1000)); }
    if (fires.length === ph.length) nums.word.push(...off.map((x) => ({ n, mode, scene: s.id, ms: x })));
    // after the voice: no feeling is left on the face
    const end = d.told.at(-1);
    check(`${tag} after the last word the face is let go`, end && end.pose !== 'speaking' && end.emo === null, JSON.stringify(end));
    // in hands-free the page did not send the turn: it learns of the work by its read every 2.5 s, so only a longer piece of work must show
    if (s.tools || (s.nap || 0) >= (mode === 'text' ? 1 : 4)) check(`${tag} it works before it speaks`, d.told.some((x) => x.pose === 'working'), JSON.stringify(d.told.map((x) => x.pose).filter((x, i, a) => a[i - 1] !== x)));
    if (s.sub) check(`${tag} a sub-session goes on: the figure delegates`, d.told.some((x) => x.subs > 0) && d.told.some((x) => x.pose === 'delegating' || x.state === 'delegating'), JSON.stringify(d.told.map((x) => [x.pose, x.state, x.subs])));
    if (n === 'vanta' && !nums.keep) check(`${tag} never dropped for its frame rate`, await p.evaluate(() => !!document.querySelector('[data-testid="skin-main"][data-state="ready"]')));
  }
  check(`[${who}] no error on the page`, errs.length === 0, [...new Set(errs)].join(' | '));
  const heap = await p.evaluate(() => Math.round((performance.memory?.usedJSHeapSize ?? 0) / 1e6));
  nums.heap.push({ n, mode, round, mb: heap });
  await c.close();
}

(async () => {
  const real = await realPacks();
  const args = ['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--enable-precise-memory-info'];
  // his microphone is silent: Chromium's own fake one beeps every second, and a reply waits until he has stopped talking
  const wav = path.join(OUT, 'silence.wav');
  const h = Buffer.alloc(44 + 96000); h.write('RIFF', 0); h.writeUInt32LE(36 + 96000, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(48000, 24); h.writeUInt32LE(96000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(96000, 40);
  fs.writeFileSync(wav, h);
  if (process.env.MIC !== 'beep') args.push(`--use-file-for-fake-audio-capture=${wav}`);
  const nums = { load: [load()], turns: [], perf: [], frames: [], bytes: [], voice: [], lag: [], word: [], cpu: [], heap: [], failed: [], wrongFirst: [] };
  const t0 = Date.now();
  for (const n of SKINS) {
    const { version, ...choice } = real[n];
    // the GPU flags only for the skin that draws WebGL: they now and then paint Mochi's body (an SVG filter) beside his face on a machine without one
    const b = process.env.CDP ? await chromium.connectOverCDP(process.env.CDP) : await chromium.launch({ args: n === 'vanta' && GPU ? [...args, '--use-gl=angle', '--use-angle=gl-egl', '--ignore-gpu-blocklist', '--enable-gpu'] : args });
    const q = await b.newPage();
    const gl = await q.evaluate(() => { const g = document.createElement('canvas').getContext('webgl'); const x = g?.getExtension('WEBGL_debug_renderer_info'); return g ? String(g.getParameter(x ? x.UNMASKED_RENDERER_WEBGL : g.RENDERER)) : 'none'; });
    await q.close();
    console.log(`\n── ${NAMES[n]} ${version} · webgl ${gl} · load ${load()} ──`);
    nums[`gl_${n}`] = gl;
    nums.keep = n === 'vanta' && /llvmpipe|swiftshader|softpipe/i.test(gl);
    if (nums.keep) console.log('  NOT on a GPU: her frame rate here says nothing about a phone, and the host\'s fps rule is held off');
    const w = await j(`${APP}/api/roots/skin0/skin`, { method: 'PUT', body: JSON.stringify(choice) });
    check(`[${NAMES[n]}] home wears the real pack`, w?.skin?.id === choice.id, JSON.stringify(w).slice(0, 200));
    for (let r = 0; r < ROUNDS; r++) for (const mode of MODES) await run(b, n, choice, mode, r, nums).catch((e) => check(`[${NAMES[n]} · ${mode}] ran to its end`, false, e.stack || e));
    await b.close();
  }
  await j(`${APP}/api/roots/skin0/skin`, { method: 'PUT', body: JSON.stringify({ id: null }) });
  nums.load.push(load());
  // the numbers
  const sum = { minutes: Math.round((Date.now() - t0) / 6000) / 10, load: nums.load };
  const lost = nums.turns.filter((t) => !t.answered);
  sum.unanswered = { turns: nums.turns.length, lost: lost.length, rate: lost.length / Math.max(1, nums.turns.length), which: lost };
  for (const n of SKINS) for (const m of MODES) {
    const of = (l) => l.filter((x) => x.n === n && x.mode === m);
    const fr = of(nums.frames).flatMap((x) => x.f);
    sum[`${NAMES[n]} ${m}`] = {
      stageFps: n === 'vanta' ? { all: { min: pct(of(nums.perf).map((x) => x.fps), 0), ...stat(of(nums.perf).map((x) => x.fps)) }, speaking: { min: pct(of(nums.perf).filter((x) => x.speaking).map((x) => x.fps), 0), p50: pct(of(nums.perf).filter((x) => x.speaking).map((x) => x.fps), 0.5) } } : undefined,
      pageFps: fr.length ? Math.round((1000 * fr.length * 10) / fr.reduce((a, x) => a + x, 0)) / 10 : null, frameMs: stat(fr), over50: fr.filter((x) => x > 50).length,
      longTasks: stat(of(nums.frames).flatMap((x) => x.long)),
      answerMs: stat(of(nums.voice).map((x) => x.answerMs)), voiceMs: stat(of(nums.voice).map((x) => x.voiceMs).filter((x) => x != null)),
      listenToVoiceMs: stat(of(nums.voice).map((x) => x.listenMs).filter((x) => x != null)), wrongFaceFirstMs: stat(of(nums.wrongFirst).map((x) => x.ms)),
      feelingToFigureMs: stat(of(nums.lag).map((x) => x.ms)), feelingFromItsWordMs: { ...stat(of(nums.word).map((x) => x.ms)), worst: of(nums.word).reduce((a, x) => (Math.abs(x.ms) > Math.abs(a) ? x.ms : a), 0) },
      cpuMsPerS: { gpu: pct(of(nums.cpu).map((x) => x.gpu), 0.5), page: pct(of(nums.cpu).map((x) => x.page), 0.5) }, heapMb: of(nums.heap).map((x) => x.mb),
    };
  }
  sum.failureShownMs = nums.failed;
  sum.firstByteMs = Object.fromEntries([...new Set(nums.bytes.map((x) => x.route))].map((r) => [r, stat(nums.bytes.filter((x) => x.route === r).map((x) => Math.round(x.ms)))]).filter(([, s]) => s.n >= 3).sort((a, z) => z[1].n - a[1].n));
  const bad = results.filter((r) => !r.ok);
  sum.checks = { passed: results.length - bad.length, of: results.length, failed: bad.map((r) => r.name) };
  fs.writeFileSync(path.join(OUT, 'raw.json'), JSON.stringify(nums));
  fs.writeFileSync(path.join(OUT, 'numbers.json'), JSON.stringify(sum, null, 1));
  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(results, null, 1));
  console.log(`\n${JSON.stringify(sum, null, 1)}\n${results.length - bad.length}/${results.length} passed`);
  process.exit(bad.length ? 1 : 0);
})();

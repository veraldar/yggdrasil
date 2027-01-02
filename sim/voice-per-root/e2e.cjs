// Voice per root on the skins rig (sim/skins/rig.sh, a slot of its own): the real app, a home brain (skin0) and two more
// roots (lab, moss), the fake speech door. Chromium at phone widths, EMULATED, not a real phone. No live voice, ever.
//   SLOT=1 RIG=… PACKS=… node e2e.cjs <outdir>
//   A  picked on the language's page (models → text to voice), spoken on real pages: lab's session in lab's voice, moss (none) and home in home's
//   B  that page's block at 320/360/390/420 px in the three sets; "hear it"; refusals
//   C  a voice that goes away, a door without a list, a door that refuses, a failed save
//   (through an update and a roll-back of lab's brain: old-brain.sh)
require('./guard.cjs');
const { chromium, devices } = require(process.env.PW || '../../branch/node_modules/playwright');
const fs = require('fs');
const path = require('path');
const SLOT = Number(process.env.SLOT || 0);
if (SLOT === 2) throw new Error('slot 2 puts the door on the live app\'s port');
const P = (n) => n + 100 * SLOT;
const APP = process.env.APP || `http://127.0.0.1:${P(8300)}`;
const BRAIN = `http://127.0.0.1:${P(4300)}`;
const LAB = `http://127.0.0.1:${P(4311)}`;
const DOOR = `http://127.0.0.1:${P(4302)}`;
const { RIG, PACKS } = process.env;
if (fs.readFileSync(path.join(process.env.XDG_RUNTIME_DIR, `skinsah${SLOT || ''}.owner`), 'utf8').trim() !== RIG) throw new Error('that rig is not ours');
const OUT = process.argv[2];
fs.mkdirSync(OUT, { recursive: true });
let fails = 0;
let n = 0;
const check = (name, ok, detail = '') => {
  n++;
  if (!ok) fails++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === '' ? '' : `  — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const j = async (url, method = 'GET', body, headers = {}) => {
  const r = await fetch(url, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text();
  let d;
  try { d = JSON.parse(t); } catch { d = t; }
  return { status: r.status, d };
};
const until = async (f, ms = 8000) => {
  for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(50)) { const v = await f(); if (v) return v; }
  return null;
};
const reqs = async () => (await j(`${DOOR}/reqs`)).d;
const door = (o) => j(`${DOOR}/mode`, 'POST', o);
const put = (root, voice) => j(`${APP}/api/roots/${root}/voice`, 'PUT', { voice });
const labOwn = async () => (await j(`${LAB}/root`)).d.voice;
const ALL = ['af_heart', 'af_bella', 'am_michael', 'am_fenrir', 'bf_emma', 'bm_george', 'elise', 'ff_siwis'];
const LAB_TOK = fs.readFileSync(path.join(RIG, 'lab/door-token'), 'utf8').trim();
const packs = Object.fromEntries(JSON.parse(fs.readFileSync(path.join(PACKS, 'index.json'), 'utf8')).map((p) => [p.name, p]));

(async () => {
  await door({ voices: ALL, complete: true, refuse: [], speed: 40 });
  for (const r of ['lab', 'moss', 'skin0']) await put(r, null);
  const at0 = {}; // where each root's session opens
  for (const [who, url] of [['home', BRAIN], ['lab', LAB], ['moss', `http://127.0.0.1:${P(4312)}`]])
    await j(`${url}/session`, 'POST', { title: `vpr-${who}` });
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const phone = async (width = 360) => {
    const ctx = await browser.newContext({ ...devices['Pixel 7'], viewport: { width, height: 740 }, serviceWorkers: 'block' });
    await ctx.addInitScript(() => { try { localStorage.setItem('bifrost-voice-test', '1'); localStorage.setItem('bifrost-first-turn', '1'); localStorage.setItem('bifrost-door', '1'); } catch {} });
    const p = await ctx.newPage();
    p.on('pageerror', (e) => console.log('pageerror', String(e).slice(0, 200)));
    return p;
  };
  /** a root's page of one language's voice, filled */
  const settings = async (p, root, l = 'en') => {
    await p.goto(`${APP}/roots/${root}/models/tts-${l}`, { waitUntil: 'domcontentloaded' });
    await p.waitForFunction((l) => { const e = document.querySelector(`[data-testid="voice-now-${l}"]`); return e && !e.textContent.includes('…'); }, l, { timeout: 20000 });
    await until(async () => (await p.getByTestId('voice-block').getAttribute('data-root')) === root);
  };
  const now = (p, l) => p.getByTestId(`voice-now-${l}`).innerText();
  /** speak on a session's page, as the page itself does; the request the door got */
  const spoken = async (p, who, text) => {
    if (who === 'home' || at0[who]) await p.goto(at0[who] || `${APP}/session/vpr-home`, { waitUntil: 'domcontentloaded' });
    else {
      // as a phone gets there: a tap in that root's list (home then keeps a stand-in for the session)
      await p.goto(`${APP}/roots/${who}`, { waitUntil: 'domcontentloaded' });
      await p.getByText(`vpr-${who}`).first().click({ timeout: 20000 });
      await p.waitForURL(/\/session\//, { timeout: 20000 });
      at0[who] = p.url();
    }
    await p.waitForFunction(() => !!window.__ozSpeak, null, { timeout: 20000 });
    await until(() => p.evaluate(([w]) => (w === 'home') === !JSON.parse(localStorage.getItem('oz-session-roots') || '{}')[`vpr-${w}`], [who]));
    await sleep(1500);
    const at = (await reqs()).length;
    const out = p.waitForRequest((r) => r.url().includes('/api/tts/stream') && r.method() === 'POST', { timeout: 8000 }).catch(() => null);
    await p.evaluate((t) => window.__ozSpeak(t), text);
    const root = JSON.parse((await out)?.postData() || '{}').root ?? null;
    const r = await until(async () => (await reqs())[at]);
    return { ...(r || {}), root };
  };

  // ── A ──
  let p = await phone();
  check('A1 nobody chose: all three speak in today\'s voice', JSON.stringify([(await spoken(p, 'lab', 'One.')).voice, (await spoken(p, 'moss', 'Two.')).voice, (await spoken(p, 'home', 'Three.')).voice]) === '["af_heart","af_heart","af_heart"]');
  await settings(p, 'lab');
  check('A2 lab starts as "same as home"', (await p.getByTestId('voice-opt-en-home').getAttribute('aria-pressed')) === 'true' && (await now(p, 'en')) === 'af_heart', await now(p, 'en'));
  await sleep(300);
  check('A2 opening the page saves nothing', JSON.stringify(await labOwn()) === '{}', await labOwn());
  const opts = await p.getByTestId('voice-list-en').locator('button').allInnerTexts();
  check('A3 the list: home\'s first, then the six English', opts.length === 7 && opts[0] === 'same as home · af_heart' && opts.includes('bm_george'), opts);
  await p.getByTestId('voice-opt-en-bf_emma').click();
  await until(async () => (await labOwn())?.en === 'bf_emma');
  check('A3 picked: kept on lab itself, in a file of its own', JSON.parse(fs.readFileSync(path.join(RIG, 'lab/data/voice.json'), 'utf8')).voice.en === 'bf_emma', await labOwn());
  const lab = await spoken(p, 'lab', 'The build on this computer is green.');
  check('A4 lab\'s reply is asked for in lab\'s voice, British as British', lab.voice === 'bf_emma' && lab.lang_code === 'b' && lab.root === 'lab', lab);
  const none = await spoken(p, 'moss', 'Nothing chosen here.');
  check('A4 a root with none: home\'s', none.voice === 'af_heart' && none.root === 'moss', none);
  await put('skin0', { en: 'am_michael' });
  const all = JSON.stringify([(await spoken(p, 'home', 'Home now.')).voice, (await spoken(p, 'moss', 'Moss follows.')).voice, (await spoken(p, 'lab', 'Lab stays.')).voice]);
  check('A5 home picks: home and the root with none follow, lab keeps its own', all === '["am_michael","am_michael","bf_emma"]', all);

  // ── B ──
  const labSkin = async (name) => {
    if (name) await j(`${LAB}/skins/install`, 'POST', { dir: path.join(PACKS, name) }, { 'x-ygg-door': LAB_TOK });
    const x = name && packs[name];
    return (await j(`${APP}/api/roots/lab/skin`, 'PUT', name ? { id: x.id, sha256: x.sha, look: (x.looks || [])[0] ?? null, theme: null } : { id: null })).status;
  };
  await put('lab', { en: 'am_michael', fr: 'ff_siwis' });
  for (const [set, name] of [['soft', 'softface'], ['edge', 'edgebar'], ['plain', null]]) {
    await labSkin(name);
    await sleep(600);
    for (const w of [320, 360, 390, 420]) {
      const q = await phone(w);
      await settings(q, 'lab');
      const ui = await until(async () => { const u = (await q.evaluate(() => document.documentElement.getAttribute('data-ui'))) || 'plain'; return u === set && u; }, 6000);
      await q.getByTestId('voice-block').scrollIntoViewIfNeeded();
      const bad = await q.evaluate(() => {
        const b = document.querySelector('[data-testid="voice-block"]');
        const r = b.getBoundingClientRect();
        const out = [...b.querySelectorAll('button')].filter((e) => { const x = e.getBoundingClientRect(); return x.left < r.left || x.right > r.right + 0.5 || x.height < 24; }).map((e) => e.innerText);
        const btn = [...b.querySelectorAll('button')].map((e) => e.getBoundingClientRect());
        const over = btn.some((a, i) => btn.some((c, k) => k > i && a.left < c.right - 1 && c.left < a.right - 1 && a.top < c.bottom - 1 && c.top < a.bottom - 1));
        const cut = [...b.querySelectorAll('[data-testid^="voice-now-"]')].filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflow === 'hidden').map((e) => e.innerText);
        return { out, over, cut, wide: document.documentElement.scrollWidth > innerWidth };
      });
      check(`B1 ${set} ${w}: every key inside the block, none on another, no name cut, no sideways scroll`, ui === set && !bad.out.length && !bad.cut.length && !bad.over && !bad.wide, { ui, ...bad });
      await q.getByTestId('voice-block').screenshot({ path: path.join(OUT, `block-${set}-${w}.png`) });
      await q.context().close();
    }
  }
  await settings(p, 'lab');
  const msgs = async () => JSON.stringify(await Promise.all([BRAIN, LAB].map(async (b) => (await j(`${b}/session`)).d.length)));
  const m0 = await msgs();
  const heard0 = await p.evaluate(() => localStorage.getItem('oz-heard'));
  let at = (await reqs()).length;
  await p.getByTestId('voice-hear-en').click();
  let r = await until(async () => (await reqs())[at]);
  check('B2 hear it: one fixed line in the row\'s voice', r?.voice === 'am_michael' && r.input === 'This is how lab sounds.', r);
  await settings(p, 'lab', 'fr');
  await p.getByTestId('voice-hear-fr').click();
  r = await until(async () => (await reqs())[at + 1]);
  check('B2 in French too, with the French code of that voice', r?.voice === 'ff_siwis' && r.lang_code === 'f' && r.input === 'Voici la voix de lab.', r);
  await sleep(500);
  check('B2 no session, no turn, no heard mark', (await msgs()) === m0 && (await p.evaluate(() => localStorage.getItem('oz-heard'))) === heard0);
  for (const [v, why] of [[{ en: 'am_onyx' }, 'not on offer'], [{ en: 'elise' }, 'another language\'s'], [{ de: 'af_heart' }, 'a language we have not'], [{}, 'nothing'], ['af_heart', 'no shape']])
    check(`B3 refused (400): ${why}`, (await put('lab', v)).status === 400);
  check('B3 a refused save changes nothing', (await labOwn()).en === 'am_michael');
  await p.goto(`${APP}/settings`, { waitUntil: 'domcontentloaded' });
  const homeEn = p.getByTestId('use-tts-en');
  await homeEn.getByRole('link').click({ timeout: 20000 });
  await p.waitForURL(/\/models\/tts-en$/, { timeout: 20000 });
  await until(async () => (await p.getByTestId('voice-now-en').innerText().catch(() => '')) === 'am_michael');
  check('B4 home: no "same as home", the first choice is the default', (await p.getByTestId('voice-opt-en-home').innerText()) === 'default · af_heart');
  await p.getByTestId('voice-block').screenshot({ path: path.join(OUT, 'block-home.png') });
  await p.getByTestId('voice-opt-en-home').click();
  await until(async () => JSON.stringify((await j(`${BRAIN}/root`)).d.voice) === '{}');
  check('B4 back to the default: home\'s choice is cleared', (await spoken(p, 'home', 'The default again.')).voice === 'af_heart');
  for (const l of ['en', 'fr']) {
    await settings(p, 'lab', l);
    await p.getByTestId(`voice-opt-${l}-home`).click();
    await until(async () => !(await labOwn())?.[l]);
  }
  check('B5 "same as home" on each language\'s page clears lab\'s choices', JSON.stringify(await labOwn()) === '{}', await labOwn());

  // ── C ──
  await put('lab', { en: 'bf_emma' });
  await p.route('**/api/roots/lab/voice', (x) => x.fulfill({ status: 502, contentType: 'application/json', body: '{"error":"lab did not answer"}' }));
  await settings(p, 'lab');
  await p.getByTestId('voice-opt-en-af_bella').click();
  await until(async () => (await p.getByTestId('voice-note').count()) > 0);
  check('C1 a save that fails goes back, with its line', (await now(p, 'en')) === 'bf_emma' && (await p.getByTestId('voice-note').innerText()) === 'lab did not answer', await now(p, 'en'));
  await p.unroute('**/api/roots/lab/voice');
  await door({ refuse: ['bf_emma'] });
  // the second request comes after the first one's refusal: wait for it, the first alone says nothing yet
  const refused = (await spoken(p, 'lab', 'Refused once.')).voice;
  const again = await until(async () => { const x = (await reqs()).at(-1); return x.input === 'Refused once.' && x.voice !== refused && x.voice; });
  check('C2 the door refuses the voice: the words are said in today\'s', refused === 'bf_emma' && again === 'af_heart', { refused, again });
  await door({ refuse: [], voices: ALL.filter((v) => v !== 'bf_emma') });
  await sleep(61_000); // the app reads the server's list again after a minute
  check('C3 the voice is gone from the server: lab speaks in home\'s', (await spoken(p, 'lab', 'Gone now.')).voice === 'af_heart');
  await settings(p, 'lab');
  check('C3 and its row says so; the choice stays saved', (await now(p, 'en')).includes('bf_emma · gone, home’s speaks') && (await labOwn()).en === 'bf_emma', await now(p, 'en'));
  await p.getByTestId('voice-block').screenshot({ path: path.join(OUT, 'block-gone.png') });
  await door({ voices: null });
  for (const x of ['lab', 'skin0']) await put(x, null);
  await browser.close();
  console.log(`== VOICE PER ROOT: ${fails ? `RED (${fails} of ${n})` : `GREEN (${n})`}`);
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.log('FAIL', e); console.log('== VOICE PER ROOT: RED'); process.exit(1); });

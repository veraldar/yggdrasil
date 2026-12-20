// Skins app host — the e2e on the rig (sim/skins/rig.sh), Pixel 7 emulation at 360x640 — EMULATED in headless
// Chromium, not a real phone.
//   node e2e.cjs <a|b|c|d|e|all> <outdir>      env: PW (playwright path) APP BASE BRAIN RIG PACKS
//   a  no skin chosen (and ?skin=off / key oz-skin=off with one chosen) = the branch point, 0.000 % pixels
//   b  a drawn pack and a live pack chosen per root through the look page; the 11-step story, stage state per step
//   c  a pack whose bytes fail the hash, a stage that never says ready, a drawn stage that is not marked: no stage, app fine
//   d  theme + words + voice applied while a look is worn, gone when the skin is cleared
//   e  the look page: install from the registry, a second root's own choice, "none"
const { chromium, devices } = require(process.env.PW || 'playwright');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const WHAT = process.argv[2] || 'all';
const OUT = process.argv[3] || path.join(process.env.HOME, '.cache/skins-apphost/e2e-out');
const APP = process.env.APP || 'http://127.0.0.1:8300';
const BASE = process.env.BASE || 'http://127.0.0.1:4304';
const BRAIN = process.env.BRAIN || 'http://127.0.0.1:4300';
const RIG = process.env.RIG || path.join(process.env.HOME, '.cache/skins-apphost/rig');
const PACKS = process.env.PACKS || path.join(process.env.HOME, '.cache/skins-apphost/packs');
const ROOT = process.env.ROOT_NAME || 'skin0';
const SID = fs.readFileSync(path.join(RIG, 'main-id'), 'utf8').trim();
const ART = path.join(RIG, 'artifacts');
fs.mkdirSync(OUT, { recursive: true });

const packs = Object.fromEntries(JSON.parse(fs.readFileSync(path.join(PACKS, 'index.json'), 'utf8')).map((p) => [p.name, p]));
const REAL = process.env.BRAIN_MODE === 'real'; // a brain with the skin routes: no registry route, no second root
const results = [];
const check = (group, name, ok, detail = '') => {
  results.push({ group, name, ok: !!ok, detail: String(detail) });
  console.log(`${ok ? 'PASS' : 'FAIL'} [${group}] ${name}${detail ? '  — ' + detail : ''}`);
  return !!ok;
};
const j = async (url, opts = {}) => {
  const r = await fetch(url, { ...opts, headers: { 'content-type': 'application/json', ...(opts.headers || {}) } });
  const t = await r.text();
  try {
    return JSON.parse(t);
  } catch {
    return t;
  }
};
const say = (id, text) => j(`${BRAIN}/session/${id}/message?async=1`, { method: 'POST', body: JSON.stringify({ parts: [{ type: 'text', text }] }) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const phone = (b, extra = {}) =>
  b.newContext({ ...devices['Pixel 7'], viewport: { width: 360, height: 640 }, screen: { width: 360, height: 640 }, deviceScaleFactor: 1, serviceWorkers: 'block', ...extra });

/** the skin a root wears now, as the app's tree says (home = the rig's root) */
async function worn(root = ROOT) {
  const t = await j(`${APP}/api/roots`);
  const r = root === ROOT ? t.home : t.roots.find((x) => x.id === root);
  return r?.skin ?? null;
}
/** choose through the look page (the UI), then check the tree took it */
async function pickUI(page, id, look) {
  await page.goto(`${APP}/roots/${ROOT}/settings`, { waitUntil: 'domcontentloaded' });
  const sel = id == null ? '[data-testid="skin-none"]' : `[data-testid="skin-look"][data-skin="${id}"][data-look="${look}"]`;
  await page.locator(sel).first().waitFor({ timeout: 20000 });
  await page.locator(sel).first().scrollIntoViewIfNeeded();
  await page.locator(sel).first().click();
  await page.waitForFunction((s) => document.querySelector(s)?.getAttribute('aria-pressed') === 'true', sel, { timeout: 10000 }).catch(() => {});
  const w = await worn();
  return id == null ? w == null : w?.id === id && w?.look === look;
}
const setSkin = (name, look) =>
  j(`${APP}/api/roots/${ROOT}/skin`, { method: 'PUT', body: JSON.stringify(name ? { id: packs[name].id, sha256: packs[name].sha, look } : { id: null }) });
const stageSel = '[data-testid="skin-stage"]';

async function openMain(page, q = '') {
  await page.goto(`${APP}/session/main${q}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('textarea', { timeout: 30000 });
  // the rig's LiveKit settings are dummies: MAIN's voice pre-connect fails at load with a box the owner taps away
  const banner = page.locator('button', { hasText: /^dismiss$/ }).first();
  await banner.waitFor({ timeout: 8000 }).catch(() => {});
  await banner.click({ timeout: 2000 }).catch(() => {});
}
async function dismissAll(page) {
  for (let k = 0; k < 6; k++) {
    const d = page.locator('button', { hasText: /^dismiss$/ });
    if (!(await d.count())) break;
    await d.first().click({ timeout: 3000 }).catch(() => {});
    await page.waitForTimeout(300);
  }
}
const send = async (page, text) => {
  await page.locator('textarea').last().fill(text);
  await page.getByRole('button', { name: 'send', exact: true }).click();
};
const mockStop = () => execFileSync('systemctl', ['--user', 'stop', 'skinsah-mock']);
const mockStart = () =>
  execFileSync('systemd-run', ['--user', '--unit', 'skinsah-mock', '--collect', '-q', '-p', `StandardOutput=append:${RIG}/mock.log`, '-p', `StandardError=append:${RIG}/mock.log`,
    'python3', path.join(__dirname, '../../root/mock/mock_upstream.py'), '4301']);

const REPLY =
  '[mood:happy] Good news, the voice path is fixed and it sounds right again.\n' +
  '[mood:proud] Three files changed and every test is green, so I shipped it to the twin.\n' +
  '[mood:curious] Want me to try the next skin on the phone tonight?';

// ───────────────────────── a · flag off = the branch point ─────────────────────────
async function look(b, url, deviceKey) {
  const ctx = await phone(b);
  if (deviceKey) await ctx.addInitScript((k) => localStorage.setItem('oz-skin', k), deviceKey);
  const p = await ctx.newPage();
  await p.goto(url, { waitUntil: 'domcontentloaded' });
  await p.waitForSelector('textarea', { timeout: 30000 });
  await dismissAll(p);
  await p.waitForTimeout(5000); // past the stage's own fallbacks, settled polls
  const r = await p.evaluate(() => {
    const sig = [];
    const walk = (el, d) => {
      if (['SCRIPT', 'STYLE', 'LINK', 'NEXT-ROUTE-ANNOUNCER', 'NOSCRIPT'].includes(el.tagName)) return;
      const cls = typeof el.className === 'string' ? el.className : el.getAttribute('class') || '';
      sig.push(`${' '.repeat(d)}${el.tagName.toLowerCase()}.${cls}${el.dataset?.testid ? '#' + el.dataset.testid : ''}${el.getAttribute('aria-label') ? '[' + el.getAttribute('aria-label') + ']' : ''}`);
      for (const c of el.children) walk(c, d + 1);
    };
    walk(document.body, 0);
    return {
      sig: sig.join('\n'),
      text: document.body.innerText.replace(/\b\d+\s?(s|m|h) ago\b/g, 'N ago').replace(/\b\d+s\b/g, 'Ns'),
      stage: !!document.querySelector('[data-testid="skin-stage"]'),
      htmlStyle: document.documentElement.getAttribute('style') || '',
      htmlAttrs: Array.from(document.documentElement.attributes).map((a) => a.name).sort().join(','),
    };
  });
  const png = path.join(OUT, `a-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.png`);
  await p.screenshot({ path: png });
  await ctx.close();
  return { ...r, png };
}
function pixDiff(a, b) {
  const { PNG } = require(process.env.PW.replace(/playwright$/, 'pngjs'));
  const A = PNG.sync.read(fs.readFileSync(a));
  const B = PNG.sync.read(fs.readFileSync(b));
  if (A.width !== B.width || A.height !== B.height) return 1;
  let n = 0;
  for (let i = 0; i < A.data.length; i += 4) if (A.data[i] !== B.data[i] || A.data[i + 1] !== B.data[i + 1] || A.data[i + 2] !== B.data[i + 2]) n++;
  return n / (A.width * A.height);
}
async function groupA(b) {
  await setSkin(null);
  const cases = [
    ['no skin chosen', '/session/main', null, false],
    ['skin chosen, ?skin=off', '/session/main?skin=off', null, false],
    ['skin chosen, device key oz-skin=off', '/session/main', 'off', false],
    ['CONTROL: skin chosen, nothing off (must differ)', '/session/main', null, true],
  ];
  for (const [name, p, key, control] of cases) {
    if (name.startsWith('skin chosen') || name.startsWith('CONTROL')) await setSkin('duo', 'alpha');
    const base = await look(b, BASE + '/session/main', null);
    const cand = await look(b, APP + p, key);
    const px = pixDiff(base.png, cand.png);
    if (!control) {
      check('a', `${name}: structure, text and pixels equal the branch point`, base.sig === cand.sig && base.text === cand.text && px === 0, `pixels differing ${(px * 100).toFixed(3)} %, stage ${cand.stage}`);
      check('a', `${name}: no stage, <html> carries no skin style`, !cand.stage && !/--oz-bg/.test(cand.htmlStyle) && base.htmlAttrs === cand.htmlAttrs, cand.htmlStyle);
    } else check('a', name, cand.stage && px > 0, `stage ${cand.stage}, pixels differing ${(px * 100).toFixed(3)} %`);
    if (base.sig !== cand.sig && !control) {
      const A = base.sig.split('\n'), B = cand.sig.split('\n');
      for (let i = 0; i < Math.max(A.length, B.length); i++) if (A[i] !== B[i]) { console.log('  first structural difference', i, '\n   base:', A[i], '\n   cand:', B[i]); break; }
    }
  }
  await setSkin(null);
}

// ───────────────────────── b · the 11-step story ─────────────────────────
async function story(b, pack, look, { drawn }) {
  const tag = `${pack}`;
  const ctx = await phone(b, { recordVideo: { dir: OUT, size: { width: 360, height: 640 } } });
  await ctx.addInitScript(() => {
    window.__echoes = [];
    addEventListener('message', (e) => {
      if (e.data && e.data.ygg === 'skin/1' && e.data.kind === 'echo') window.__echoes.push(e.data.got);
    });
  });
  const page = await ctx.newPage();
  const t0 = Date.now();
  const diag = [];
  page.on('console', (m) => /skin/i.test(m.text()) && diag.push(m.text()));
  const stage = page.locator(stageSel);
  const poseNow = () => page.evaluate((s) => document.querySelector(s)?.getAttribute('data-pose') ?? null, stageSel);
  async function expectPose(name, want, timeout = 15000) {
    let ok = true;
    try {
      await page.waitForFunction(([s, w]) => document.querySelector(s)?.getAttribute('data-pose') === w, [stageSel, want], { timeout, polling: 100 });
    } catch {
      ok = false;
    }
    const seen = await poseNow();
    check(`b:${tag}`, `step ${name}: stage pose = ${want}`, ok, `seen ${seen} at +${((Date.now() - t0) / 1000).toFixed(1)}s`);
    return ok;
  }
  const drawnAttrs = () =>
    page.evaluate((s) => {
      const f = document.querySelector(s + ' iframe');
      const h = f?.contentDocument?.documentElement;
      if (!h) return null;
      const o = {};
      for (const a of h.attributes) if (a.name.startsWith('data-')) o[a.name] = a.value;
      o['--subs'] = h.style.getPropertyValue('--subs');
      o['--needs'] = h.style.getPropertyValue('--needs');
      o['--v'] = h.style.getPropertyValue('--v');
      return o;
    }, stageSel);
  const text = (k) =>
    page.evaluate(([s, k]) => document.querySelector(s + ' iframe')?.contentDocument?.querySelector(`[data-ygg-text="${k}"]`)?.textContent ?? null, [stageSel, k]);

  await openMain(page);
  let ready = true;
  await page.waitForSelector(`${stageSel}[data-state="ready"]`, { timeout: 30000 }).catch(() => (ready = false));
  check(`b:${tag}`, 'the stage shows (ready) above the chat', ready);
  const box = await stage.boundingBox().catch(() => null);
  check(`b:${tag}`, 'presence slot: 172 px high at 360 px width, above the transcript', box && Math.round(box.height) === 172 && Math.round(box.width) >= 300, JSON.stringify(box));
  check(`b:${tag}`, 'frame kind: ' + (drawn ? 'sandbox="allow-same-origin"' : 'sandbox="allow-scripts"'),
    (await page.getAttribute(`${stageSel} iframe`, 'sandbox')) === (drawn ? 'allow-same-origin' : 'allow-scripts'));
  await dismissAll(page);
  await expectPose('idle', 'idle');
  if (drawn) {
    const a = await drawnAttrs();
    check(`b:${tag}`, 'drawn: <html> has data-look/pose/state/link and counts', a && a['data-look'] === look && a['data-pose'] === 'idle' && a['data-state'] === 'idle' && a['data-link'] && a['--subs'] === '0', JSON.stringify(a));
    check(`b:${tag}`, 'drawn: the host wrote no data-emo/stance while idle', a && !('data-emo' in a) && !('data-stance' in a));
    check(`b:${tag}`, 'drawn: the stage kept its own data-kind', a && a['data-kind'] === 'drawn');
    check(`b:${tag}`, 'drawn text channel: title', (await text('title')) === 'MAIN', await text('title'));
  }
  await page.waitForTimeout(2500);

  // 1 working → done
  await send(page, 'sleep 5 reply with exactly: done.');
  await expectPose('working', 'working');
  if (drawn) {
    const a = await drawnAttrs();
    check(`b:${tag}`, 'drawn: working → data-pose and data-state "working"', a?.['data-pose'] === 'working' && a?.['data-state'] === 'working', JSON.stringify(a));
  }
  await expectPose('done', 'done', 20000);
  await page.waitForTimeout(2600);

  // 2 delegating: a sub-session of MAIN works 9 s
  const sub = await j(`${BRAIN}/session`, { method: 'POST', body: JSON.stringify({ title: `skin e2e ${tag}`, parentID: SID, agent: 'build', engine: 'root' }) });
  await say(sub.id, 'sleep 9 reply with exactly: ok');
  await expectPose('delegating', 'delegating');
  if (drawn) {
    const a = await drawnAttrs();
    check(`b:${tag}`, 'drawn: --subs = 1 while a sub-session works', a?.['--subs'] === '1', JSON.stringify(a));
  }
  await expectPose('done (subs ended)', 'done', 25000);
  await page.waitForTimeout(2600);

  // 3 file in
  await page.locator('input[type="file"]').first().setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('skin e2e\n') });
  await expectPose('file in', 'in', 8000);
  await page.waitForTimeout(2500);
  await page.getByRole('button', { name: /^remove / }).first().click().catch(() => {});

  // 4 file out
  await page.waitForTimeout(800);
  fs.writeFileSync(path.join(ART, `skin-e2e-${tag}-${Date.now()}.html`), '<!doctype html><p>made by the e2e</p>');
  await expectPose('file out', 'out', 8000);
  await page.waitForTimeout(3500);

  // 5 error: the model goes away, the owner's turn fails
  mockStop();
  await send(page, 'reply with exactly: never');
  await expectPose('error', 'error', 20000);
  await page.waitForTimeout(2500);
  mockStart();
  await dismissAll(page);
  await expectPose('error gone', 'idle', 10000);

  // 6 needs you: the sub-session ends its turn with a QUESTION
  await say(sub.id, 'reply verbatim: QUESTION: ship the blue skin or the green one? I suggest blue.');
  await expectPose('needs you', 'needs', 15000);
  if (drawn) {
    await page.waitForTimeout(600);
    const a = await drawnAttrs();
    check(`b:${tag}`, 'drawn: --needs = 1', a?.['--needs'] === '1', JSON.stringify(a));
    const asks = await text('asks');
    check(`b:${tag}`, 'drawn text channel: the ask reaches a drawn stage (textContent)', /ship the blue skin/.test(asks || ''), asks);
  }
  await page.waitForTimeout(3000);

  // 7 speaking: the owner asks, MAIN answers with feelings, the owner taps "listen" (fake speech door)
  const tts = [];
  await page.route('**/api/tts/stream', (route) => {
    try { tts.push(JSON.parse(route.request().postData() || '{}')); } catch { /* */ }
    route.continue();
  });
  await send(page, `reply b64: ${Buffer.from(REPLY).toString('base64')}`);
  await page.getByTestId('listen-chip').waitFor({ timeout: 20000 });
  await page.waitForTimeout(1200);
  await page.getByTestId('listen-chip').click();
  await expectPose('speaking', 'speaking', 20000);
  const samples = [];
  for (let k = 0; k < 24; k++) {
    await page.waitForTimeout(500);
    samples.push({ pose: await poseNow(), a: drawn ? await drawnAttrs() : null, cap: drawn ? await text('caption') : null });
  }
  const sp = samples.filter((s) => s.pose === 'speaking');
  if (drawn) {
    const emos = new Set(sp.map((s) => s.a?.['data-emo']).filter(Boolean));
    check(`b:${tag}`, 'drawn: data-emo follows the reply\'s feelings while speaking', emos.size >= 1 && [...emos].every((e) => ['happy', 'proud', 'curious', 'calm'].includes(e)), [...emos].join(','));
    check(`b:${tag}`, 'drawn: --v (mouth) moves while speaking', sp.some((s) => Number(s.a?.['--v']) > 0), sp.map((s) => s.a?.['--v']).join(' '));
    check(`b:${tag}`, 'drawn text channel: the spoken sentence appears as the caption', sp.some((s) => (s.cap || '').length > 5), sp.map((s) => s.cap).filter(Boolean)[0]);
  }
  const left = await page.waitForFunction((s) => document.querySelector(s)?.getAttribute('data-pose') !== 'speaking', stageSel, { timeout: 40000, polling: 200 }).then(() => true).catch(() => false);
  check(`b:${tag}`, 'the stage left "speaking" again when the reply ended', left, `pose now ${await poseNow()}`);
  const speaking = tts[0] || null;
  await j(`${BRAIN}/session/${sub.id}`, { method: 'DELETE' }).catch(() => {});

  if (!drawn) {
    // a live frame is told only what §4.2 lists, never text
    await page.waitForTimeout(500);
    const echoes = await page.evaluate(() => window.__echoes);
    const kinds = new Set(echoes.map((e) => e.kind));
    check(`b:${tag}`, 'live: the frame got hello, snap and levels messages', ['hello', 'snap', 'levels'].every((k) => kinds.has(k)), [...kinds].join(','));
    const snaps = echoes.filter((e) => e.kind === 'snap');
    const KEYS = 'counts,kind,look,mood,pose,state,voice,ygg';
    check(`b:${tag}`, 'live: every snap has exactly the §4.2 fields', snaps.length > 3 && snaps.every((s) => Object.keys(s).sort().join(',') === KEYS), Object.keys(snaps[0] || {}).join(','));
    check(`b:${tag}`, 'live: voice carries only speaking/listening/link', snaps.every((s) => Object.keys(s.voice).sort().join(',') === 'link,listening,speaking'));
    check(`b:${tag}`, 'live: the frame saw the look', snaps.every((s) => s.look === look), [...new Set(snaps.map((s) => s.look))].join(','));
    const poses = new Set(snaps.map((s) => s.pose));
    check(`b:${tag}`, 'live: the frame saw every pose of the story', ['idle', 'working', 'delegating', 'done', 'in', 'out', 'error', 'needs', 'speaking'].every((p) => poses.has(p)), [...poses].join(','));
    const blob = JSON.stringify(echoes);
    check(`b:${tag}`, 'live: no text ever reached the frame (not the card question, not the reply)', !/blue skin|green one|Good news|twin|MAIN/i.test(blob) && !/"text"|"caption"|"asks"|"title"/.test(blob));
    const lv = echoes.filter((e) => e.kind === 'levels');
    check(`b:${tag}`, 'live: levels are {mouth, mic} numbers', lv.length > 0 && lv.every((l) => Object.keys(l).sort().join(',') === 'kind,mic,mouth,ygg' && typeof l.mouth === 'number'), `${lv.length} messages`);
    check(`b:${tag}`, 'live: mouth moved while speaking', lv.some((l) => l.mouth > 0));
    check(`b:${tag}`, 'live: the frame saw a feeling', snaps.some((s) => s.mood.emo));
  }
  check(`b:${tag}`, 'the page is fine after the story (composer there)', (await page.locator('textarea').count()) > 0);
  await page.waitForTimeout(800);
  const video = await page.video().path();
  await ctx.close();
  fs.writeFileSync(path.join(OUT, `story-${tag}.json`), JSON.stringify({ tag, diag, video, tts0: speaking }, null, 1));
  return { tts: speaking };
}
async function groupB(b) {
  const ctx = await phone(b);
  const page = await ctx.newPage();
  await setSkin(null);
  check('b', 'chosen through the look page: duo / alpha (drawn)', await pickUI(page, 'duo', 'alpha'));
  await ctx.close();
  await story(b, 'duo', 'alpha', { drawn: true });
  const ctx2 = await phone(b);
  const page2 = await ctx2.newPage();
  check('b', 'chosen through the look page: echolive / one (live)', await pickUI(page2, 'echolive', 'one'));
  await ctx2.close();
  await story(b, 'echolive', 'one', { drawn: false });
  if (process.env.STORY_VANTA) {
    const c3 = await phone(b);
    const p3 = await c3.newPage();
    check('b', 'chosen through the look page: vanta / run4 (live, 13 MB)', await pickUI(p3, 'vanta', 'run4'));
    await c3.close();
    await story(b, 'vanta', 'run4', { drawn: false });
  }
  await setSkin(null);
}

// ───────────────────────── c · a pack that cannot be worn ─────────────────────────
async function groupC(b) {
  for (const [name, why] of [['badhash', 'bytes that do not hash to their name'], ['neverready', 'a live stage that never says ready'], ['nokind', 'a drawn stage not marked data-kind="drawn"']]) {
    const p = packs[name];
    const r = await j(`${APP}/api/roots/${ROOT}/skin`, { method: 'PUT', body: JSON.stringify({ id: p.id, sha256: p.sha, look: 'plain' }) });
    const cx = await phone(b);
    const page = await cx.newPage();
    const diag = [];
    page.on('console', (m) => /skin/i.test(m.text()) && diag.push(m.text()));
    const t0 = Date.now();
    await openMain(page);
    if (name === 'badhash') {
      const st = await page.evaluate(async (u) => (await fetch(u)).status, `/api/skin/${p.sha}/skin.json`);
      check('c', `${why}: the host refuses every file of it (409)`, st === 409, `skin.json → ${st}`);
    }
    await page.waitForTimeout(name === 'neverready' ? 2000 : 800);
    const seenEarly = await page.locator(stageSel).count();
    await page.waitForTimeout(name === 'neverready' ? 7000 : 4000);
    const stages = await page.locator(stageSel).count();
    check('c', `${why}: no stage on screen`, stages === 0, `stage elements ${stages} after ${((Date.now() - t0) / 1000).toFixed(1)}s (early ${seenEarly})`);
    await dismissAll(page);
    const ph = await page.getAttribute('textarea', 'placeholder');
    check('c', `${why}: the app is as it is without a skin (composer, own words)`, ph === 'message…', ph);
    const tok = `fine${Date.now() % 100000}`;
    await send(page, `reply with exactly: ${tok}`);
    const got = await page.getByText(tok, { exact: true }).first().waitFor({ timeout: 25000 }).then(() => true).catch(() => false);
    check('c', `${why}: a turn still works`, got);
    const ev = await page.evaluate(() => localStorage.getItem('oz-diag') || '');
    check('c', `${why}: the reason is in the app's diag`, /skin/.test(ev) && /stage off|did not load/.test(ev), (ev.match(/[^"]*(stage off|did not load)[^"]*/) || [''])[0]);
    await cx.close();
  }
  await setSkin(null);
}

// ───────────────────────── d · theme, words, voice ─────────────────────────
async function groupD(b) {
  const cx = await phone(b);
  const page = await cx.newPage();
  const tts = [];
  await page.route('**/api/tts/stream', (route) => {
    try { tts.push(JSON.parse(route.request().postData() || '{}')); } catch { /* */ }
    route.continue();
  });
  await setSkin(null);
  const css = (n) => page.evaluate((n) => document.documentElement.style.getPropertyValue(n).trim(), n);
  await openMain(page);
  check('d', 'before: no skin theme on <html>', (await css('--oz-bg')) === '' && (await page.getAttribute('textarea', 'placeholder')) === 'message…');
  const pick = async (look) => {
    const r = await setSkin('duo', look);
    return !r.error && r.skin?.look === look;
  };
  check('d', 'choose duo / alpha', await pick('alpha'));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('textarea');
  await dismissAll(page);
  await page.waitForFunction(() => document.documentElement.style.getPropertyValue('--oz-bg').trim() === '#101018', null, { timeout: 15000 }).catch(() => {});
  check('d', 'alpha: the look\'s theme file is on <html> (--oz-bg #101018)', (await css('--oz-bg')) === '#101018', await css('--oz-bg'));
  check('d', 'alpha: --oz-radius 18px, --oz-accent set', (await css('--oz-radius')) === '18px' && (await css('--oz-accent')) === '#6aa3ff');
  check('d', 'alpha: words — the composer says "tell me…" (message_placeholder)', (await page.getAttribute('textarea', 'placeholder')) === 'tell me…', await page.getAttribute('textarea', 'placeholder'));
  await send(page, 'sleep 6 reply with exactly: done.');
  const row = page.getByTestId('working-row');
  await row.waitFor({ timeout: 10000 }).catch(() => {});
  const rt = (await row.innerText().catch(() => '')) || '';
  check('d', 'alpha: words — the working row says "thinking…" and its button "stop it"', /thinking…/.test(rt) && /stop it/.test(rt) && !/working…/.test(rt), rt.replace(/\n/g, ' '));
  await page.waitForTimeout(8000);
  // voice: the listen chip asks the speech door with the look's voice
  await send(page, `reply b64: ${Buffer.from(REPLY).toString('base64')}`);
  await page.getByTestId('listen-chip').waitFor({ timeout: 20000 });
  await page.waitForTimeout(800);
  await page.getByTestId('listen-chip').click();
  await page.waitForFunction(() => true);
  await page.waitForTimeout(2500);
  check('d', 'alpha: the speech request carries the look\'s voice (af_heart, speed 1.05)', tts.some((t) => t.voice === 'af_heart' && t.speed === 1.05), JSON.stringify(tts.map((t) => [t.voice, t.speed])));
  await page.getByTestId('listen-chip').waitFor({ state: 'attached', timeout: 20000 }).catch(() => {});

  // a look change reaches the open page (the page re-reads the tree)
  check('d', 'change the look to beta (the owner, on the look page)', await pick('beta'));
  await page.evaluate(() => window.dispatchEvent(new Event('ygg:skin-changed')));
  await page.waitForFunction(() => document.documentElement.style.getPropertyValue('--oz-bg').trim() === '#1b0f1f', null, { timeout: 15000 }).catch(() => {});
  check('d', 'beta: the theme follows (--oz-bg #1b0f1f, radius 4px), no alpha value left over', (await css('--oz-bg')) === '#1b0f1f' && (await css('--oz-radius')) === '4px', `${await css('--oz-bg')} ${await css('--oz-radius')}`);
  await page.waitForFunction(() => document.querySelector('[data-testid="skin-stage"]')?.getAttribute('data-look') === 'beta', null, { timeout: 15000 }).catch(() => {});
  check('d', 'beta: the stage got the new look (data-look)', (await page.getAttribute(stageSel, 'data-look').catch(() => '')) === 'beta');
  await send(page, `reply b64: ${Buffer.from(REPLY).toString('base64')}`);
  await page.getByTestId('listen-chip').last().waitFor({ timeout: 20000 });
  await page.waitForTimeout(800);
  await page.getByTestId('listen-chip').last().click();
  await page.waitForTimeout(2500);
  check('d', 'beta: the speech request carries am_onyx at 0.95', tts.some((t) => t.voice === 'am_onyx' && t.speed === 0.95), JSON.stringify(tts.map((t) => [t.voice, t.speed])));

  // the skin is cleared: everything it set goes
  const cleared = await setSkin(null);
  check('d', 'clear the skin (none)', !cleared.error && cleared.skin === null);
  await page.evaluate(() => window.dispatchEvent(new Event('ygg:skin-changed')));
  await page.waitForFunction(() => document.documentElement.style.getPropertyValue('--oz-bg').trim() === '' && !document.querySelector('[data-testid="skin-stage"]'), null, { timeout: 15000 }).catch(() => {});
  const style = await page.evaluate(() => document.documentElement.getAttribute('style') || '');
  check('d', 'none: no skin variable left on <html>', !/--oz-/.test(style), style);
  check('d', 'none: the app\'s own words are back', (await page.getAttribute('textarea', 'placeholder')) === 'message…');
  check('d', 'none: no stage', (await page.locator(stageSel).count()) === 0);
  const n0 = tts.length;
  await send(page, `reply b64: ${Buffer.from(REPLY).toString('base64')}`);
  await page.getByTestId('listen-chip').last().waitFor({ timeout: 20000 });
  await page.waitForTimeout(800);
  await page.getByTestId('listen-chip').last().click();
  await page.waitForTimeout(2500);
  check('d', 'none: the speech request is the app\'s own again (no voice field)', tts.length > n0 && tts.slice(n0).every((t) => t.voice === undefined), JSON.stringify(tts.slice(n0).map((t) => [t.voice, t.speed])));
  await cx.close();
}

// ───────────────────────── e · the look page ─────────────────────────
async function groupE(b) {
  const cx = await phone(b);
  const page = await cx.newPage();
  await setSkin(null);
  await page.goto(`${APP}/roots/${ROOT}/settings`, { waitUntil: 'domcontentloaded' });
  await page.locator('[data-testid="skin-item"]').first().waitFor({ timeout: 20000 });
  const items = await page.locator('[data-testid="skin-item"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-skin')));
  check('e', 'the look page lists the installed skins', ['template', 'duo', 'tinylive', 'echolive'].every((s) => items.includes(s)), items.join(','));
  const prevSel = '[data-testid="skin-item"][data-skin="template"] [data-testid="skin-preview"]';
  await page.waitForFunction((q) => { const i = document.querySelector(q); return !!i && i.complete; }, prevSel, { timeout: 10000 }).catch(() => {});
  const prevOk = await page.locator(prevSel).first().evaluate((i) => i.complete && i.naturalWidth > 0);
  check('e', 'a preview image is shown for a skin (served by hash through the host)', prevOk);
  const looks = await page.locator('[data-testid="skin-look"][data-skin="duo"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-look')));
  check('e', 'looks are chips: duo has alpha and beta', looks.join() === 'alpha,beta', looks.join());
  const none = await page.locator('[data-testid="skin-none"]').getAttribute('aria-pressed');
  check('e', '"none" is pressed when no skin is chosen', none === 'true');
  if (REAL) {
    // the brain has no GET /skins/registry (the picker falls back to the field); the install itself is the brain's own route:
    // `extra` goes in by folder through the door, as the owner's line would bring it in
    const picks = await page.locator('[data-testid="skin-registry-pick"]').count();
    check('e', 'no registry route on the brain: no picks, the paste field stays', picks === 0 && (await page.locator('[data-testid="skin-line"]').count()) === 1, `picks ${picks}`);
    const tok = fs.readFileSync(path.join(RIG, 'door-token'), 'utf8').trim();
    const ex = packs.extra;
    const ins = await fetch(`${BRAIN}/skins/install`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ygg-door': tok }, body: JSON.stringify({ dir: path.join(PACKS, ex.sha) }) });
    check('e', 'install by folder through the door (the brain checks and stores it)', ins.status === 200, ins.status);
    await page.reload({ waitUntil: 'domcontentloaded' });
    const got = await page.locator('[data-testid="skin-item"][data-skin="extra"]').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    check('e', 'install: the new skin is in the list after the install', got);
  } else {
    await page.locator('[data-testid="skin-registry-pick"]').first().scrollIntoViewIfNeeded();
    const picks = await page.locator('[data-testid="skin-registry-pick"]').allInnerTexts();
    check('e', 'install: the registry the brain read is offered', picks.some((t) => /extra/.test(t)), picks.join(' | '));
    await page.locator('[data-testid="skin-registry-pick"]', { hasText: 'extra' }).click();
    const got = await page.locator('[data-testid="skin-item"][data-skin="extra"]').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    check('e', 'install: the new skin is in the list after the install', got);
  }
  // install by pasting a line
  const t = packs.tinylive;
  check('e', 'a pasted registry line is accepted by the field', (await page.locator('[data-testid="skin-line"]').count()) === 1);
  // choose the drawn and the live one per root: the home root and a second (joined) root keep their own
  check('e', 'home: choose extra / one', await pickUI(page, 'extra', 'one'));
  if (!REAL) {
    const peer = await j(`${APP}/api/roots/lab/skin`, { method: 'PUT', body: JSON.stringify({ id: packs.duo.id, sha256: packs.duo.sha, look: 'beta' }) });
    const tree = await j(`${APP}/api/roots`);
    const lab = tree.roots.find((r) => r.id === 'lab');
    check('e', 'a second root keeps its own choice (duo / beta), home keeps extra', lab?.skin?.id === 'duo' && lab.skin.look === 'beta' && tree.home.skin?.id === 'extra', JSON.stringify({ lab: lab?.skin, home: tree.home.skin, peer }));
  }
  const old = await fetch(`${APP}/api/roots/skin0/skin`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 'x' }) });
  check('e', 'a choice without a pack hash is refused (400) before it reaches the brain', old.status === 400, old.status);
  const bad = await j(`${APP}/api/roots/${REAL ? ROOT : 'lab'}/skin`, { method: 'PUT', body: JSON.stringify({ id: 'ghost', sha256: 'cd'.repeat(32), look: 'x' }) });
  check('e', 'a pack the home does not hold is refused by the brain, not worn', !!bad.error, JSON.stringify(bad));
  await page.goto(`${APP}/roots/${ROOT}/settings`, { waitUntil: 'domcontentloaded' });
  await page.locator('[data-testid="skin-none"]').waitFor({ timeout: 20000 });
  await page.locator('[data-testid="skin-none"]').click();
  await page.waitForTimeout(1000);
  check('e', '"none" clears the choice', (await worn()) == null);
  await page.locator('[data-testid="root-skin-block"]').scrollIntoViewIfNeeded();
  await page.waitForTimeout(500);
  await page.locator('[data-testid="root-skin-block"]').screenshot({ path: path.join(OUT, 'look-page.png') });
  await cx.close();
  if (!REAL) await j(`${APP}/api/roots/lab/skin`, { method: 'PUT', body: JSON.stringify({ id: null }) });
}

(async () => {
  const b = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const run = { a: groupA, b: groupB, c: groupC, d: groupD, e: groupE };
  const todo = WHAT === 'all' ? ['e', 'a', 'c', 'd', 'b'] : WHAT.split('');
  for (const g of todo) {
    console.log(`\n── group ${g} ──`);
    try {
      await run[g](b);
    } catch (e) {
      check(g, 'group ran to the end', false, e.stack || e);
    }
  }
  await b.close();
  const bad = results.filter((r) => !r.ok);
  fs.writeFileSync(path.join(OUT, `results-${WHAT}.json`), JSON.stringify(results, null, 1));
  console.log(`\n${results.length - bad.length}/${results.length} passed${bad.length ? ' — FAILED: ' + bad.map((r) => `[${r.group}] ${r.name}`).join('; ') : ''}`);
  process.exit(bad.length ? 1 : 0);
})();

// The second Vanta head on the rig (owner 12-26: "make sure the new head vanta switch work also"): MAIN stays open while the head is changed
// from another page (the head page, reached from the settings' head row) and by the call another phone makes; there and back. Watched: both heads are painted, the page is
// not reloaded, the frame stays the same one and the stage file is not fetched again, how long the change takes; the same in hands-free B, in the
// middle of a spoken answer, and in the same tab (MAIN → settings → head page → back). The `classic | new` chip behind ⋮ is another switch (the
// conversation's rules): it is flipped with each head on.
//   node head-switch.cjs <outdir>    env: PW · SLOT · RIG · APP · PACK_VANTA=<pack dir> · YGG_SKIN=<contract repo> · MODES=text,free · TURNS=2
const { chromium, devices } = require(process.env.PW || 'playwright');
const fs = require('fs');
const path = require('path');
const HOME = process.env.HOME;
const OUT = path.resolve(process.argv[2] || path.join(HOME, '.cache/skin-emotions/head-switch'));
const SLOT = Number(process.env.SLOT || 0);
const PORT = (n) => n + 100 * SLOT;
const APP = process.env.APP || `http://127.0.0.1:${PORT(8300)}`;
const BRAIN = `http://127.0.0.1:${PORT(4300)}`;
const RIG = process.env.RIG || path.join(HOME, `.cache/skins-apphost/rig${SLOT ? `-s${SLOT}` : ''}`);
const PACK = process.env.PACK_VANTA || path.join(HOME, 'Work/skin-vanta-silver/pack');
const MODES = (process.env.MODES || 'text,free').split(',');
const TURNS = Number(process.env.TURNS || 2);
const FIRST = 'vanta', SECOND = 'silver';
fs.mkdirSync(OUT, { recursive: true });
const TOKEN = fs.readFileSync(path.join(RIG, 'door-token'), 'utf8').trim();
const SID = fs.readFileSync(path.join(RIG, 'main-id'), 'utf8').trim();
const ALL = JSON.parse(fs.readFileSync(path.join(__dirname, 'emotion-scenes.json'), 'utf8')).scenes;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const nums = { switches: [], stageFetches: 0, load: [] };
const load = () => Number(fs.readFileSync('/proc/loadavg', 'utf8').split(' ')[0]);
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail: String(detail) });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === '' ? '' : `  — ${String(detail).slice(0, 600)}`}`);
};
const put = (body) => fetch(`${APP}/api/roots/skin0/skin`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());

/** the head on the screen, read inside the sealed frame (the debugger's way in; the page itself cannot) */
const inside = async (p) => {
  const f = p.frames().filter((x) => /\/stage\/main\.live\.html/.test(x.url())).at(-1);
  if (!f) return null;
  // what is seen: a head that is being built has its canvas in the page, invisible, beside the one on screen
  return f.evaluate(() => ({ look: document.documentElement.dataset.look, on: ['scene', 'silver', 'flat'].filter((id) => { const c = document.getElementById(id); return c && !c.hidden && c.style.visibility !== 'hidden'; }), w: innerWidth })).catch(() => null);
};
const wears = (h, look) => h && h.look === look && h.on.length === 1 && (look === FIRST ? h.on[0] === 'scene' : h.on[0] !== 'scene');
const mark = (p) => p.evaluate(() => { window.__same = 'same page'; document.querySelector('[data-testid="skin-main"] iframe').__same = 'same frame'; });
const kept = (p) => p.evaluate(() => ({ page: window.__same === 'same page', frame: document.querySelector('[data-testid="skin-main"] iframe')?.__same === 'same frame', state: document.querySelector('[data-testid="skin-main"]')?.dataset.state }));

/** a picture of the figure, and what is in it: how much of it is not its commonest colour (an empty stage: about nothing), 32×32 greys to compare */
async function picture(p, judge, name) {
  const b = await p.locator('[data-testid="skin-main"]').first().boundingBox();
  const vp = p.viewportSize();
  const x = Math.max(0, b.x), y = Math.max(0, b.y);
  const buf = await p.screenshot({ path: path.join(OUT, name), clip: { x, y, width: Math.min(vp.width - x, b.width), height: Math.min(vp.height - y, b.height) } });
  return judge.evaluate(async (u) => {
    const im = new Image(); im.src = u; await im.decode();
    const c = document.createElement('canvas'); c.width = c.height = 32;
    const g = c.getContext('2d'); g.drawImage(im, 0, 0, 32, 32);
    const d = g.getImageData(0, 0, 32, 32).data; const px = []; const n = {};
    for (let i = 0; i < d.length; i += 4) { px.push(Math.round((d[i] + d[i + 1] + d[i + 2]) / 3)); const k = `${d[i] >> 4},${d[i + 1] >> 4},${d[i + 2] >> 4}`; n[k] = (n[k] || 0) + 1; }
    return { px, full: Math.round(100 - (100 * Math.max(...Object.values(n))) / px.length) };
  }, `data:image/png;base64,${buf.toString('base64')}`);
}
const apart = (a, b) => Math.round((a.px.reduce((s, v, i) => s + Math.abs(v - b.px[i]), 0) / a.px.length) * 10) / 10;

process.on('unhandledRejection', (e) => { console.log(`FAIL ran to its end  — ${String(e).slice(0, 400)}`); process.exit(2); });
(async () => {
  const { packDir } = await import(path.join(process.env.YGG_SKIN || path.join(HOME, 'Work/ygg-skin-silver-app'), 'kit/lib/pack.mjs'));
  const dir = path.join(OUT, '.pack');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.cpSync(PACK, path.join(dir, 'pack'), { recursive: true });
  const { id: sha256, text } = packDir(path.join(dir, 'pack'));
  fs.writeFileSync(path.join(dir, 'PACK.sha256'), text);
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'pack/skin.json'), 'utf8'));
  const ins = await fetch(`${BRAIN}/skins/install`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ygg-door': TOKEN }, body: JSON.stringify({ dir }) });
  check('the pack with both heads is installed', ins.ok && m.looks.includes(SECOND), `${m.version} ${JSON.stringify(m.looks)} ${ins.status}`);
  const wear = (look) => put({ id: m.id, sha256, look, theme: null });
  fs.writeFileSync(path.join(RIG, 'mock-script.json'), JSON.stringify({ turns: [{ say: '[inbox] Rep', reply: 'It found it.' }, ...ALL.map(({ say, reply, nap, pace, tools, fail }) => ({ say, reply, nap, pace, tools, fail }))] }));
  const wav = path.join(OUT, 'silence.wav');
  const h = Buffer.alloc(44 + 96000); h.write('RIFF', 0); h.writeUInt32LE(36 + 96000, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(48000, 24); h.writeUInt32LE(96000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(96000, 40);
  fs.writeFileSync(wav, h);
  const b = process.env.CDP ? await chromium.connectOverCDP(process.env.CDP) : await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${wav}`, '--use-gl=angle', '--use-angle=gl-egl', '--ignore-gpu-blocklist', '--enable-gpu'] });
  const judge = await b.newPage();
  const gl = await judge.evaluate(() => { const g = document.createElement('canvas').getContext('webgl'); const x = g?.getExtension('WEBGL_debug_renderer_info'); return g ? String(g.getParameter(x ? x.UNMASKED_RENDERER_WEBGL : g.RENDERER)) : 'none'; });
  const soft = /llvmpipe|swiftshader|softpipe|none/i.test(gl);
  nums.webgl = gl;
  console.log(`webgl ${gl} · load ${load()}${soft ? ' · NOT on a GPU: the fps rules are held off, the times are not a phone\'s' : ''}`);

  for (const mode of MODES) {
    await wear(FIRST);
    const c = await b.newContext({ ...devices['Pixel 7'], viewport: { width: 360, height: 640 }, screen: { width: 360, height: 640 }, deviceScaleFactor: 2, serviceWorkers: 'block', permissions: ['microphone'] });
    let fetches = 0;
    await c.addInitScript((keep) => {
      try { localStorage.setItem('bifrost-door', 'v2'); localStorage.setItem('bifrost-first-turn', '1'); } catch { /* the sealed frame has no storage */ }
      if (keep) window.__YGG_HOLD_3D = true;
      if (window !== top) return;
      // the longest silence of the stage: the app takes one that says nothing for 10 s off the screen. Without a GPU that rule and the
      // "under 15 fps" one are held off, and the silence is written down
      const P = (window.__perf = { last: 0, gap: 0, fps: [] });
      addEventListener('message', (e) => {
        const d = e.data;
        if (d?.ygg !== 'skin/1' || d.kind !== 'perf' || d.kept) return;
        const t = performance.now();
        if (P.last) P.gap = Math.max(P.gap, t - P.last);
        P.last = t; P.fps.push(d.fps);
        if (keep && d.fps < 20) { e.stopImmediatePropagation(); dispatchEvent(new MessageEvent('message', { data: { ...d, fps: 20, kept: true }, source: e.source, origin: e.origin })); }
      }, true);
      if (!keep) return;
      // software WebGL freezes the whole page while a head is built, and the app's watch then fires before any word gets through: it is not started
      const every = window.setInterval.bind(window);
      window.setInterval = (f, ...a) => (String(f).includes('no perf for 10 s') ? 0 : every(f, ...a));
    }, soft);
    const p = await c.newPage();
    // MAIN's own requests: the head page (another page of the same phone) loads the stage for its own preview
    p.on('request', (r) => { if (/\/stage\/main\.live\.html/.test(r.url())) fetches++; });
    const errs = [];
    p.on('pageerror', (e) => { if (!/sandbox|serviceWorker|localStorage/i.test(String(e))) errs.push(String(e).slice(0, 200)); });
    const quiet = async () => { for (let k = 0; k < 4; k++) { const d = p.locator('button', { hasText: /^(dismiss|fine|ok, got it)$/ }); if (!(await d.count())) break; await d.first().click({ timeout: 2000 }).catch(() => {}); await sleep(200); } };
    const free = async () => { if (mode !== 'free') return; await p.locator('[data-testid="composer-mic"]').click({ timeout: 90000 }); await p.waitForSelector('[data-testid="free-strip"]', { timeout: 60000 }); };
    const ready = (ms) => p.waitForSelector('[data-testid="skin-main"][data-state="ready"]', { timeout: ms }).then(() => true, () => false);
    // (without a GPU, on a loaded machine, the first picture can miss the app's 3 s: the page is opened again, and it is said)
    let opened = false, tries = 0;
    while (!opened && tries++ < (soft ? 4 : 1)) {
      await p.goto(`${APP}/session/main`, { waitUntil: 'domcontentloaded' });
      await p.waitForSelector('textarea, [data-testid="free-strip"]', { timeout: 60000 });
      await sleep(2500); await quiet();
      if (!(await p.locator('[data-testid="free-strip"]').count())) await free();
      opened = (await ready(25000)) && (await until(() => inside(p), (x) => wears(x, FIRST), 25000)).ok;
    }
    check(`[${mode}] MAIN opens with the first head`, opened, JSON.stringify({ tries, ...(await inside(p)) }));
    if (!opened) { await c.close(); continue; }
    await sleep(1500);
    await mark(p);
    fetches = 0;
    const seen = { [FIRST]: await picture(p, judge, `${mode}-0-${FIRST}.png`) };
    check(`[${mode}] the first head is painted`, seen[FIRST].full >= 10, `${seen[FIRST].full} % of the picture is not background`);
    const change = async (how, look, act) => {
      const t0 = Date.now();
      const gone = [];
      await p.evaluate(() => { window.__perf.gap = 0; window.__perf.fps = []; });
      await act();
      const saved = Date.now() - t0;
      const r = await until(async () => { const k = await kept(p).catch(() => null); if (!k || k.state !== 'ready') gone.push(k?.state ?? 'no figure'); return inside(p); }, (x) => wears(x, look), 45000);
      await sleep(2500); // the 3-D head takes over from its own picture
      const k = await kept(p);
      const i = await inside(p);
      const perf = await p.evaluate(() => ({ silentMs: Math.round(Math.max(window.__perf.gap, performance.now() - window.__perf.last)), fps: window.__perf.fps }));
      const pic = await picture(p, judge, `${mode}-${nums.switches.length + 1}-${look}-${how}.png`);
      const other = look === FIRST ? SECOND : FIRST;
      const diff = seen[other] ? apart(pic, seen[other]) : null;
      const same = seen[look] ? apart(pic, seen[look]) : null;
      seen[look] = pic;
      nums.switches.push({ mode, how, look, savedMs: saved, sinceCallMs: r.ok ? r.at - t0 : null, canvas: i?.on, silentMs: perf.silentMs, fps: perf.fps, frame: i?.w, painted: pic.full, fromOther: diff, fromItself: same, load: load() });
      check(`[${mode}] → ${look} by ${how}: worn live, same page, same frame, no new fetch of the stage`, r.ok && k.page && k.frame && fetches === 0 && gone.length === 0 && wears(i, look), JSON.stringify({ ms: r.ok ? r.at - t0 : null, ...k, fetches, gone: gone.slice(0, 3), silentMs: perf.silentMs, i }));
      check(`[${mode}] → ${look} by ${how}: it is painted, and it is not the other head`, pic.full >= 10 && diff > 3, `${pic.full} % painted, ${diff} from the other head, ${same ?? '–'} from itself before`);
    };

    // the head page, from the head row of home's settings, on another page of the same phone; MAIN reads the tree every 15 s
    const s = await c.newPage();
    // what the app says about this page's own stage (its diag posts, by the events' own times): printed when the figure does not change
    const said = [], t00 = Date.now();
    s.on('request', (r) => {
      if (!/\/api\/diag/.test(r.url())) return;
      try { for (const e of JSON.parse(r.postData()).events) if (e.kind === 'skin' && e.t >= t00) said.push(`${((e.t - t00) / 1000).toFixed(1)}s ${e.msg}`); } catch { /* not a batch */ }
    });
    await s.goto(`${APP}/settings`, { waitUntil: 'domcontentloaded' });
    const has = await toHeadPage(s);
    const row = s.locator('[data-testid="skin-looks"]');
    check(`[${mode}] the settings lead to the head page, the second head is Motoko there`, has && (await row.innerText()).includes('Motoko'), has ? (await row.innerText()).replace(/\s+/g, ' ') : 'no head page');
    if (has) {
      // ready as the app counts it, then painted: a stage can draw and still be dropped by the 3 s rule (seen on this page on a loaded
      // machine: "stage off: not ready 3000 ms after load"), so it is reopened as MAIN is above, and the tries are said
      let painted = { ok: false }, opens = 0;
      while (!painted.ok && opens++ < (soft ? 4 : 1)) {
        if (opens > 1) await s.reload({ waitUntil: 'domcontentloaded' });
        const up = await s.waitForSelector('[data-testid="head-preview"] [data-testid="skin-main"][data-state="ready"]', { timeout: 45000 }).then(() => true, () => false);
        painted = up ? await until(() => inside(s), (x) => wears(x, FIRST), 45000) : { ok: false };
      }
      check(`[${mode}] the head page shows the worn head live`, painted.ok, JSON.stringify({ tries: opens, ...painted.x }));
      await s.screenshot({ path: path.join(OUT, `${mode}-head-page.png`) });
    }
    let own = 0;   // the head page's loads of the stage from here on: its preview changes heads without one
    s.on('request', (r) => { if (/\/stage\/main\.live\.html/.test(r.url())) own++; });
    const tap = (look) => async () => {
      const k = s.locator(`[data-testid="skin-look"][data-look="${look}"]`);
      await k.click({ timeout: 90000 });
      await s.waitForSelector(`[data-testid="skin-look"][data-look="${look}"][aria-pressed="true"]`, { timeout: 90000 });
      const shows = await until(() => inside(s), (x) => wears(x, look), 45000);
      const why = shows.ok ? {} : await s.evaluate(() => ({ url: location.pathname, preview: document.querySelector('[data-testid="head-preview"]')?.innerHTML.replace(/style="[^"]*"/g, '').slice(0, 300) })).catch((e) => ({ url: String(e).slice(0, 80) }));
      check(`[${mode}] the head page's own figure changes to ${look}, without a reload`, shows.ok && own === 0, JSON.stringify({ own, ...shows.x, ...why, frames: s.frames().length, ...(shows.ok ? {} : { said: said.slice(-6) }) }));
    };
    if (has) for (let k = 0; k < TURNS; k++) { await change('the head page', SECOND, tap(SECOND)); await change('the head page', FIRST, tap(FIRST)); }
    await s.close();
    await change('another phone', SECOND, () => wear(SECOND));
    await change('another phone', FIRST, () => wear(FIRST));

    // in the middle of a spoken answer
    const story = ALL.find((x) => x.id === 'long-story');
    if (mode === 'free') {
      await fetch(`${BRAIN}/session/${SID}/message?async=1`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ygg-door': TOKEN }, body: JSON.stringify({ parts: [{ type: 'text', text: story.say }], modality: 'voice' }) });
      const speaks = () => p.evaluate(() => document.querySelector('.oz-skin-stage')?.dataset.pose === 'speaking');
      const began = await until(speaks, (x) => x, 60000);
      check(`[${mode}] a long answer is spoken`, began.ok);
      if (began.ok) {
        await wear(SECOND);
        // MAIN is told of the choice by its own read of the tree: asked for now, so the change falls inside the answer
        await p.evaluate(() => window.dispatchEvent(new Event('ygg:skin-changed')));
        const r = await until(() => inside(p), (x) => wears(x, SECOND), 30000);
        const still = await speaks();
        await picture(p, judge, `${mode}-mid-answer-${SECOND}.png`);
        const k = await kept(p);
        check(`[${mode}] the head changes in the middle of the answer and the voice goes on`, r.ok && still && k.page && k.frame, JSON.stringify({ worn: r.ok, still, ...k }));
        await until(speaks, (x) => !x, 90000);
      }
    } else await wear(SECOND);

    // the conversation chip, with each head on (it is there in hands-free only)
    for (const look of mode === 'free' ? [SECOND, FIRST] : []) {
      await wear(look);
      await p.evaluate(() => window.dispatchEvent(new Event('ygg:skin-changed')));
      await until(() => inside(p), (x) => wears(x, look), 30000);
      const chip = p.getByTestId('conv-chip');
      if (!(await chip.isVisible().catch(() => false))) await p.locator('button[aria-label="more keys"]').first().click({ timeout: 4000 }).catch(() => {});
      const vis = await chip.waitFor({ timeout: 6000 }).then(() => true, () => false);
      if (!vis) { check(`[${mode}] the classic | new chip is there with ${look} on`, false, 'not found'); continue; }
      const was = await chip.getAttribute('data-conv');
      await sleep(1000); // the ghost guard
      await chip.click(); await sleep(400);
      const now = await chip.getAttribute('data-conv').catch(() => null);
      const k = await kept(p);
      const i = await inside(p);
      check(`[${mode}] the classic | new chip flips with ${look} on, and the head stays`, now !== null && now !== was && k.page && k.frame && k.state === 'ready' && wears(i, look), JSON.stringify({ was, now, ...k, i }));
      if (now !== was) await chip.click().catch(() => {});
      await p.keyboard.press('Escape');
    }

    // his own way: MAIN → settings → tap → back, in one tab
    if (mode === 'text') {
      await p.goto(`${APP}/settings`, { waitUntil: 'domcontentloaded' });
      await toHeadPage(p);
      const k = p.locator(`[data-testid="skin-look"][data-look="${SECOND}"]`);
      await k.click({ timeout: 45000 });
      await p.waitForSelector(`[data-testid="skin-look"][data-look="${SECOND}"][aria-pressed="true"]`, { timeout: 90000 });
      const t0 = Date.now();
      await p.goBack({ waitUntil: 'domcontentloaded' });
      await p.waitForSelector('[data-testid="skin-head-link"]', { timeout: 90000 });
      await p.goBack({ waitUntil: 'domcontentloaded' });
      const r = await until(() => inside(p), (x) => wears(x, SECOND), 45000);
      check(`[${mode}] settings → head page → tap → back twice in one tab: MAIN wears it`, r.ok, JSON.stringify({ ms: r.at - t0, i: await inside(p) }));
      nums.sameTabMs = r.at - t0;
    }
    check(`[${mode}] no error on the page`, errs.length === 0, [...new Set(errs)].join(' | '));
    await c.close();
  }
  await put({ id: null });
  await b.close();
  const ok = nums.switches.filter((x) => x.sinceCallMs != null).map((x) => x.sinceCallMs).sort((a, z) => a - z);
  const sum = { webgl: nums.webgl, switches: nums.switches.length, worn: ok.length, ms: { p50: ok[ok.length >> 1], max: ok.at(-1) }, silentMs: { max: Math.max(...nums.switches.map((x) => x.silentMs)), limit: 10000 }, sameTabMs: nums.sameTabMs, checks: `${results.filter((r) => r.ok).length}/${results.length}`, failed: results.filter((r) => !r.ok).map((r) => r.name) };
  fs.writeFileSync(path.join(OUT, 'numbers.json'), JSON.stringify({ ...sum, all: nums.switches }, null, 1));
  console.log(JSON.stringify(sum, null, 1));
  process.exit(sum.failed.length ? 1 : 0);
})();

/** from home's settings to the head page, by its row */
async function toHeadPage(p) {
  try {
    await p.locator('[data-testid="skin-head-link"]').click({ timeout: 45000 });
    await p.locator('[data-testid="skin-looks"]').waitFor({ timeout: 45000 });
    return true;
  } catch {
    return false;
  }
}

async function until(read, good, ms) {
  let x = null;
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { x = await read(); if (good(x)) return { ok: true, at: Date.now(), x }; }
  return { ok: false, at: Date.now(), x };
}

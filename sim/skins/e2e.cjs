// Skins app host — the e2e on the rig (sim/skins/rig.sh), Pixel 7 emulation at 360x640 — EMULATED in headless
// Chromium, not a real phone.
//   node e2e.cjs <a|b|c|d|e|f|g|all> <outdir>      env: PW (playwright path) APP BASE BRAIN RIG PACKS
//   b  a drawn pack and a live pack chosen per root through the look page; the 11-step story, stage state per step
//   c  a pack whose bytes fail the hash, a stage that never says ready, a drawn stage that is not marked: no stage, app fine
//   d  theme + words + voice applied while a look is worn, gone when the skin is cleared
//   e  the look page: install, looks + themes as chips, a pasted line, "none"
//   q  the registry: a fresh library, the two skins offered by name, a tap installs, a tap wears; GitHub out of reach (E2E_REG_RED)
//   s  a live stage that navigates itself reaches nothing; the control in the same run is the direct frame of before the envelope
//   f  the main slot: a full-page live stage under the UI, scrim, bottom-anchored chat, hands-free with the messages away, the line and its card, drops
//   g  the home slot: MAIN's figure in the roots bar, the header figure when the keyboard is open
//   z  slice H: the header is editable (long press · × · + tray · drag · limits · reset · back · store, per set) and soft / edge lists carry the counts band; identity with the skins head (REF) before any long press; E2E_Z_RED=<mode> (see the group)
//   y  H7: the header app-wide, flag off (no skin chosen · ?skin=off · key oz-skin=off): per page pixels equal the branch point outside the header's own box; its keys; ⋮; reach of every old key
//   x  the rev 2.8 header (addendum 15/16), per set: roots · title … artifacts · sessions icon + badge · ⋮ (no back key anywhere); the phone's back walks session → list → MAIN → roots; E2E_HEADER_RED=outside|badge|back|roots, E2E_NAV_RED=replace make one arm go red
const { chromium, devices } = require(process.env.PW || 'playwright');
const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const { execFileSync } = require('child_process');
const os = require('os');

const WHAT = process.argv[2] || 'all';
const OUT = process.argv[3] || path.join(process.env.HOME, '.cache/skins-apphost/e2e-out');
// SLOT=<n> (rig.sh's): a rig beside slot 0 — unit prefix skinsah<n>-, every port +100·n, its own rig dir and lock. Slot 0 is as it always was.
const SLOT = Number(process.env.SLOT || 0);
if (!Number.isInteger(SLOT) || SLOT < 0) throw new Error(`SLOT must be a whole number, got ${process.env.SLOT}`);
const PORT = (n) => n + 100 * SLOT;
const PFX = SLOT ? `skinsah${SLOT}-` : 'skinsah-';
const APP = process.env.APP || `http://127.0.0.1:${PORT(8300)}`;
const BASE = process.env.BASE || `http://127.0.0.1:${PORT(4304)}`;
const BRAIN = process.env.BRAIN || `http://127.0.0.1:${PORT(4300)}`;
const LAB = `http://127.0.0.1:${PORT(4311)}`; // the rig's second computer
const DOOR = `http://127.0.0.1:${PORT(4302)}`; // the framed speech door
const RIG = process.env.RIG || path.join(process.env.HOME, `.cache/skins-apphost/rig${SLOT ? `-s${SLOT}` : ''}`);
// the skinsah-* units are one set per user (rig.sh's owner lock): a run against a rig that is another RIG's would test (and
// change) someone else's gate — the ports are shared, so the lock is the only way to know.
try {
  const lock = path.join(process.env.XDG_RUNTIME_DIR || '/tmp', `skinsah${SLOT || ''}.owner`);
  const owner = fs.readFileSync(lock, 'utf8').split('\n')[0].trim();
  if (owner && owner !== RIG) {
    console.error(`the skinsah rig on these ports belongs to RIG=${owner}, this run is RIG=${RIG}: not running (RIG=${owner} tests that one on purpose)`);
    process.exit(2);
  }
} catch {
  /* no lock: a rig from an older rig.sh, or none — the run goes on */
}
const PACKS = process.env.PACKS || path.join(process.env.HOME, '.cache/skins-apphost/packs');
const ROOT = process.env.ROOT_NAME || 'skin0';
const SID = fs.readFileSync(path.join(RIG, 'main-id'), 'utf8').trim();
const ART = path.join(RIG, 'artifacts');
fs.mkdirSync(OUT, { recursive: true });

const packs = Object.fromEntries(JSON.parse(fs.readFileSync(path.join(PACKS, 'index.json'), 'utf8')).map((p) => [p.name, p]));
const results = [];
// the timing arms (tap, hands-free; groups f, i, r) carry the machine's load next to the result, in the line and in the JSON:
// a red under load reads as such (1-minute load average / cpus when the check was written)
const TIMED = /tap|hands-free|spoken|speaking/i;
const check = (group, name, ok, detail = '', extra = null) => {
  if ('fir'.includes(group) && TIMED.test(name)) {
    const load = Number(os.loadavg()[0].toFixed(2));
    extra = { ...(extra || {}), load, cpus: os.cpus().length };
    detail = `${detail}${detail ? ' · ' : ''}load ${load}/${extra.cpus}`;
  }
  results.push({ group, name, ok: !!ok, detail: String(detail), ...(extra ? { extra } : {}) });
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
// rev 2.7/2.9 (addendums 15, 17): a session's log / context keys live in the bar ⋮ opens, closed by default (search: in the row, addendum 22)
const BAR = (p) => p.getByRole('navigation', { name: 'session keys' }); // rev 3.0 (owner 12-24): ⋮ opens a nav of icon keys (addendum 22: log · context)
const openMore = async (p) => {
  if (!(await BAR(p).count())) await p.getByTestId('more-key').click();
  await BAR(p).waitFor({ timeout: 5000 });
};
const clickMore = async (p, id) => {
  await openMore(p);
  await p.getByTestId(id).click();
};

/** hands-free with a figure (owner 12-26 18:30, "build hand free B"): what is in the footer, whether the messages are away, and the line */
const FREEB = () => {
  const sc = document.querySelector('.oz-skin-bottom, [data-testid="skin-text-lead"]')?.closest('.overflow-y-auto') || document.querySelector('main .overflow-y-auto');
  const line = document.querySelector('[data-testid="free-line"]');
  const shown = (e) => { const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2 && getComputedStyle(e).visibility === 'visible'; };
  return {
    keys: [...document.querySelectorAll('.oz-dock button, .oz-dock textarea, .oz-dock iframe')].filter(shown).map((e) => e.dataset.testid || e.tagName),
    chat: sc ? getComputedStyle(sc).visibility : null, inert: !!sc?.inert,
    line: line ? { say: line.dataset.say, text: line.innerText.replace(/\s+/g, ' ').trim() } : null,
    deck: document.querySelectorAll('.oz-deck').length, head: Number(getComputedStyle(document.querySelector('.oz-head')).opacity),
  };
};
const onlyBars = (x) => JSON.stringify(x.keys) === '["free-exit","free-strip"]' && x.chat === 'hidden' && x.inert;
// E2E_GPU=1 (default off): groups i and r — the ones that wear the real live pack — run in a browser of their own that draws WebGL on the
// machine's GPU. Headless Chromium draws it on the CPU otherwise, and a busy machine then takes her under the host's 15 fps rule. Every
// other group keeps the plain browser (their pixel compares must not change).
// E2E_CDP=<url> with it: that browser is a Chrome started elsewhere (its debugging port and the rig's ports tunnelled), on a machine with a GPU.
const GPU = process.env.E2E_GPU === '1';
const GPU_ARGS = ['--use-gl=angle', '--use-angle=gl-egl', '--ignore-gpu-blocklist', '--enable-gpu'];
const LIVE_GROUPS = 'ir';
let fpsLog = null; // [{ skin, fps, page }] while a live group runs
let fpsPage = 0;
const watchFps = async (ctx) => {
  const page = ++fpsPage;
  await ctx.exposeBinding('__e2eFps', (_s, skin, fps) => { fpsLog?.push({ page, skin, fps }); });
  await ctx.addInitScript(() => {
    if (window.top !== window) return;
    window.addEventListener('message', (e) => { const d = e.data; if (d && d.ygg === 'skin/1' && d.kind === 'perf' && typeof d.fps === 'number') window.__e2eFps(document.querySelector('[data-testid="skin-main"]')?.dataset.skin || '?', d.fps); });
  });
};
const webglOf = async (b) => {
  const p = await b.newPage();
  const r = await p.evaluate(() => { const g = document.createElement('canvas').getContext('webgl'); const x = g && g.getExtension('WEBGL_debug_renderer_info'); return g ? String(g.getParameter(x ? x.UNMASKED_RENDERER_WEBGL : g.RENDERER)) : 'no webgl'; });
  await p.close();
  return r;
};
const phone = async (b, extra = {}) => {
  const ctx = await b.newContext({ ...devices['Pixel 7'], viewport: { width: 360, height: 640 }, screen: { width: 360, height: 640 }, deviceScaleFactor: 1, serviceWorkers: 'block', ...extra });
  if (fpsLog) await watchFps(ctx);
  return ctx;
};

/** the skin a root wears now, as the app's tree says (home = the rig's root) */
async function worn(root = ROOT) {
  const t = await j(`${APP}/api/roots`);
  const r = root === ROOT ? t.home : t.roots.find((x) => x.id === root);
  return r?.skin && r.skin.id !== 'yggdrasil' ? r.skin : null; // every root wears yggdrasil until another skin is chosen
}
/** choose through the skin block (the UI): a tap on that skin's first card wears it (with its first look) — `id` null: a tap on yggdrasil's card
 *  of the root's own world wears yggdrasil again. Then check the tree took it. (rev 3.x: no look chips, no "none" key) */
async function pickUI(page, id, look) {
  await page.goto(`${APP}/roots/${ROOT}/settings`, { waitUntil: 'domcontentloaded' });
  let sel;
  if (id == null) {
    const world = (await j(`${APP}/api/roots`)).home?.theme || 'aether';
    sel = `[data-testid="skin-theme"][data-skin="yggdrasil"][data-theme-id="${world}"]`;
  } else sel = `[data-testid="skin-theme"][data-skin="${id}"]`;
  await page.locator(sel).first().waitFor({ timeout: 20000 });
  await page.locator(sel).first().scrollIntoViewIfNeeded();
  await page.locator(sel).first().click();
  await page.waitForFunction((s) => document.querySelector(s)?.getAttribute('aria-pressed') === 'true', sel, { timeout: 10000 }).catch(() => {});
  const w = await worn();
  return id == null ? w == null : w?.id === id && w?.look === look;
}
const setSkin = (name, look, theme = null) =>
  j(`${APP}/api/roots/${ROOT}/skin`, { method: 'PUT', body: JSON.stringify(name ? { id: packs[name].id, sha256: packs[name].sha, look, theme } : { id: null }) });
/** a fixture pack is in the home brain's library (by folder through the door, as the owner's line would bring it in);
 *  a group that needs one brings it itself, so it passes alone on a fresh rig */
async function ensureInstalled(name) {
  const have = await j(`${BRAIN}/skins`).catch(() => null);
  const list = Array.isArray(have) ? have : have?.skins || [];
  if (list.some((x) => x.sha256 === packs[name].sha)) return true;
  const tok = fs.readFileSync(path.join(RIG, 'door-token'), 'utf8').trim();
  const r = await fetch(`${BRAIN}/skins/install`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ygg-door': tok }, body: JSON.stringify({ dir: path.join(PACKS, name) }) });
  return r.status === 200;
}
// owner 12-26 16:26: outside hands-free MAIN shows a skin only as a figure at the right of its text, never in the header; 17:52: no circle round it
const stageSel = '[data-testid="skin-text-spot"] [data-testid="skin-home"]';
/** its size on a 360 px page: a drawn pack's presence drawing, a pack that has only its own small `home` stage there, a `main` stage's bust */
const TEXT_FIG = { drawn: [128, 99.2], home: [96, 96], bust: [128, 144] };
/** the figure is in the text: one of these sizes, not round, under the header, at the right edge of the 360 px page's text */
const inText = (r, kind) => {
  const w = r ? (r.width ?? r.w) : 0, h = r ? (r.height ?? r.h) : 0;
  return (kind ? [TEXT_FIG[kind]] : Object.values(TEXT_FIG)).some(([a, b]) => Math.abs(w - a) < 1 && Math.abs(h - b) < 1) && r.y >= 56 && Math.round(r.x + w) === 348;
};

// ── the real packs: ids from real-packs.json (ONE place), installed into the library by registry line ──
const REAL_REV = JSON.parse(fs.readFileSync(path.join(__dirname, 'real-packs.json'), 'utf8'));
let realCache = null;
/** both real packs, read at their commit: dir, pack hash, manifest and the registry line the owner would paste */
async function realPacks() {
  if (realCache) return realCache;
  const SKR = process.env.YGG_SKIN || path.join(process.env.HOME, 'Work/skins/ygg-skin');
  const { packDir } = await import(path.join(SKR, 'kit/lib/pack.mjs'));
  const SKINS = path.join(process.env.HOME, 'Work/skins');
  const out = {};
  for (const [name, { repo, rev: pinned }] of Object.entries(REAL_REV).filter(([k]) => k !== '_')) {
    const rev = process.env[`REAL_${name.toUpperCase()}`] || pinned;
    if (!fs.existsSync(path.join(SKINS, repo, '.git'))) throw new Error(`${repo}: no local repo at ${path.join(SKINS, repo)}`);
    const full = execFileSync('git', ['-C', path.join(SKINS, repo), 'rev-parse', rev]).toString().trim();
    const dir = path.join(OUT, `real-${name}`);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    execFileSync('bash', ['-c', `git -C '${path.join(SKINS, repo)}' archive ${full} pack PACK.sha256 | tar -x -C '${dir}'`]);
    const { id: sha } = packDir(path.join(dir, 'pack'));
    const m = JSON.parse(fs.readFileSync(path.join(dir, 'pack/skin.json'), 'utf8'));
    out[name] = { dir, sha, m, id: m.id, line: { id: name, repo: `dweeb-xyz/${repo}`, commit: full, sha256: sha } };
    console.log(`  real ${name} ${m.version} @ ${full.slice(0, 7)} pack ${sha.slice(0, 8)} kind ${m.kind} slots ${m.slots} flow ${m.flow || 'list'}`);
  }
  return (realCache = out);
}
const heldSkins = async (base = BRAIN) => {
  const h = await j(`${base}/skins`).catch(() => null);
  return Array.isArray(h) ? h : h?.skins || [];
};
/** the field for a registry line stands behind "other skin…" (closed by default) */
const openOther = async (page) => {
  await page.locator('[data-testid="skin-other"] summary').click({ timeout: 20000 });
  await page.locator('[data-testid="skin-line"]').waitFor({ timeout: 5000 });
};
/** the real packs are in the home brain's library: through the look page's paste field when missing (a git fetch by the brain) */
async function ensureReal(b, group) {
  const real = await realPacks();
  let ctx = null;
  let page = null;
  for (const [n, r] of Object.entries(real)) {
    if ((await heldSkins()).some((x) => x.sha256 === r.sha)) continue;
    if (!page) {
      ctx = await phone(b);
      page = await ctx.newPage();
      await page.goto(`${APP}/roots/${ROOT}/settings`, { waitUntil: 'domcontentloaded' });
      await openOther(page);
    }
    await page.locator('[data-testid="skin-line"]').fill(JSON.stringify(r.line));
    await page.locator('[data-testid="skin-install-go"]').click();
    await page.waitForFunction(() => document.querySelector('[data-testid="skin-line"]')?.value === '', null, { timeout: 120000 }).catch(() => {});
    const ok = (await heldSkins()).some((x) => x.sha256 === r.sha);
    check(group, `${n} ${r.m.version}: a pasted registry line installs it from the local repo (the brain fetches, hashes, checks and stores it)`, ok, ok ? r.sha.slice(0, 8) : (await page.locator('[data-testid="root-skin-block"]').innerText().catch(() => '')).replace(/\n/g, ' | ').slice(-200));
  }
  if (ctx) await ctx.close();
  return real;
}
const setReal = async (n, look, theme = null) => {
  const r = (await realPacks())[n];
  return j(`${APP}/api/roots/${ROOT}/skin`, { method: 'PUT', body: JSON.stringify({ id: r.id, sha256: r.sha, look, theme }) });
};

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
/** hands-free, the owner's way: a tap on the composer's mic key (the context needs the microphone permission) */
async function goFree(page) {
  await page.locator('[data-testid="composer-mic"]').click({ timeout: 10000 });
  const on = await page.waitForSelector('[data-testid="free-strip"]', { timeout: 40000 }).then(() => true, () => false);
  await page.waitForTimeout(900);
  return on;
}
const endFree = async (page) => {
  await page.waitForTimeout(700); // the strip ignores taps right after it came up (a gesture's ghost)
  await page.locator('[data-testid="free-exit"]').click({ timeout: 10000 });
  return page.waitForSelector('textarea', { timeout: 15000 }).then(() => true, () => false);
};
/** window.__ozSpeak (the app's own sim hook, "sim rooms have no agent") without the voice-test room: the app installs it only when voice
 *  tests are on — and then opens MAIN's test twin. Its FIRST read of that flag (at mount) says yes, every later one says no. */
const speakHook = () => {
  const get = Storage.prototype.getItem;
  let n = 0;
  Storage.prototype.getItem = function (k) { return k === 'bifrost-voice-test' ? (++n === 1 ? '1' : null) : get.call(this, k); };
};
/** a live stage's seal: the frame in the envelope runs scripts with no origin, and the envelope's policy names that one file */
const sealOf = (page, sel) =>
  page.evaluate((s) => {
    const d = document.querySelector(`${s} iframe`)?.contentDocument;
    const f = d?.querySelector('iframe');
    const src = f?.src ?? '';
    const policy = (d?.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content ?? '').split('; ').find((x) => x.startsWith('frame-src')) ?? '';
    const sandbox = f?.getAttribute('sandbox') ?? null;
    return { ok: sandbox === 'allow-scripts' && /\/api\/skin\/[0-9a-f]{64}\/stage\/[a-z]+\.live\.html$/.test(src) && policy === `frame-src ${src}`, sandbox, policy: policy.replace(/[0-9a-f]{56}\//, '…/') };
  }, sel);
const send = async (page, text) => {
  await page.locator('textarea').last().fill(text);
  await page.getByRole('button', { name: 'send', exact: true }).click();
};
const mockStop = () => execFileSync('systemctl', ['--user', 'stop', `${PFX}mock`]);
const mockStart = () =>
  execFileSync('systemd-run', ['--user', '--unit', `${PFX}mock`, '--collect', '-q', '-p', `StandardOutput=append:${RIG}/mock.log`, '-p', `StandardError=append:${RIG}/mock.log`,
    'python3', path.join(__dirname, '../../root/mock/mock_upstream.py'), String(PORT(4301))]);

const REPLY =
  '[mood:happy] Good news, the voice path is fixed and it sounds right again.\n' +
  '[mood:proud] Three files changed and every test is green, so I shipped it to the twin.\n' +
  '[mood:curious] Want me to try the next skin on the phone tonight?';

// (group a — flag off = the branch point, MAIN only — is retired: group y does it for every page and every flag-off path)

// ───────────────────────── b · the 11-step story ─────────────────────────
async function story(b, pack, look, { drawn, channels = null }) {
  // a pack lists the channels it wants (manifest `channels`); the text channel is checked only for a pack that lists it
  const wantsText = !channels || channels.includes('text');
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
    if (!ok) { console.log('  pose trail', JSON.stringify(await page.evaluate(() => window.__trail.slice(-14))), '\n  signals [t, busy, error, subs, in, out]', JSON.stringify(await page.evaluate(() => (window.__ozSig || []).slice(-12)))); const ms = await j(`${BRAIN}/session/${SID}/message`).catch(() => []); console.log('  last messages', JSON.stringify((Array.isArray(ms) ? ms : []).slice(-4).map((m) => [m.info?.role, m.info?.error?.name || m.info?.error || '', (m.parts || []).map((p) => p.type).join('+'), (m.parts || []).map((p) => (p.text || '').slice(0, 40)).join('|')]))); }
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
      const lv = f.contentDocument.querySelector('[data-levels]');
      o['--v'] = (lv ?? h).style.getPropertyValue('--v');
      o['--v-html'] = h.style.getPropertyValue('--v'); // must stay empty when the stage marks an element data-levels
      o['levels-el'] = lv ? lv.tagName.toLowerCase() : '';
      return o;
    }, stageSel);
  const text = (k) =>
    page.evaluate(([s, k]) => document.querySelector(s + ' iframe')?.contentDocument?.querySelector(`[data-ygg-text="${k}"]`)?.textContent ?? null, [stageSel, k]);

  await openMain(page, '?skin-debug=1');
  // every pose change the host makes, with its time: printed when a pose step fails
  await page.evaluate(() => {
    window.__trail = [];
    new MutationObserver((ms) => { for (const m of ms) if (m.attributeName === 'data-pose') window.__trail.push([Math.round(performance.now()), m.target.getAttribute('data-pose')]); }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-pose'] });
  });
  let ready = true;
  await page.waitForSelector(`${stageSel}[data-state="ready"]`, { timeout: 30000 }).catch(() => (ready = false));
  check(`b:${tag}`, 'the stage shows (ready) in MAIN\'s header', ready);
  const box = await stage.boundingBox().catch(() => null);
  check(`b:${tag}`, 'outside hands-free it stands at the right of the text, without a circle, and nothing of it is in the header', inText(box) && (await stage.evaluate((e) => getComputedStyle(e).borderRadius)) === '0px' && (await page.locator('.oz-head .oz-skin-stage').count()) === 0 && (await page.locator('.oz-skin-stage').count()) === 1, JSON.stringify(box));
  check(`b:${tag}`, 'frame kind: ' + (drawn ? 'sandbox="allow-same-origin"' : 'sandbox="allow-scripts"'),
    drawn ? (await page.getAttribute(`${stageSel} iframe`, 'sandbox')) === 'allow-same-origin' : (await sealOf(page, stageSel)).ok);
  await dismissAll(page);
  await expectPose('idle', 'idle');
  if (drawn) {
    const a = await drawnAttrs();
    check(`b:${tag}`, 'drawn: <html> has data-look/pose/state/link and counts', a && a['data-look'] === look && a['data-pose'] === 'idle' && a['data-state'] === 'idle' && a['data-link'] && a['--subs'] === '0', JSON.stringify(a));
    check(`b:${tag}`, 'drawn: the host wrote no data-emo/stance while idle', a && !('data-emo' in a) && !('data-stance' in a));
    check(`b:${tag}`, 'drawn: the stage kept its own data-kind', a && a['data-kind'] === 'drawn');
    if (wantsText)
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

  // 5 error: the model goes away, the owner's turn fails; the error is HELD until the next run starts (spec §3.2)
  // nothing may start a run behind the step's back (an artifact's wake turn, a late hold): the stage shows a resting pose for 5 polls (4 s) first —
  // a run starting right after the error would clear it (held only "until the next run starts"), which is the rule working, not a flake of it
  for (let q = 0, n = 0; q < 60 && n < 5; q++) {
    n = ['idle', 'done'].includes(await poseNow()) ? n + 1 : 0;
    await page.waitForTimeout(800);
  }
  // The brain answers a refused connection with an engine-fallback attempt of its own (a second run ~50 ms after the first failed),
  // and a reset one without: that second run starts a run, so it clears the error — the rule working. Seen as 1 flake in ~10 stories.
  // The step is therefore made again (up to 3 tries) when the trail shows a run started right after the error; the check itself is strict.
  let held = false;
  let tries = 0;
  for (; tries < 3 && !held; tries++) {
    mockStop();
    await send(page, 'reply with exactly: never');
    await page.waitForFunction(([s]) => document.querySelector(s)?.getAttribute('data-pose') === 'error', [stageSel], { timeout: 20000, polling: 100 }).catch(() => {});
    await page.waitForTimeout(2500);
    mockStart();
    await dismissAll(page);
    await page.waitForTimeout(4500);
    held = (await poseNow()) === 'error';
    if (!held) {
      const tr = await page.evaluate(() => window.__trail.slice(-4));
      console.log(`  error step try ${tries + 1}: the error cleared by itself (trail ${JSON.stringify(tr)}) — a fallback run of the brain; once more`);
      await send(page, 'reply with exactly: settle');
      await page.waitForTimeout(8000);
      for (let q = 0, n = 0; q < 40 && n < 5; q++) { n = ['idle', 'done'].includes(await poseNow()) ? n + 1 : 0; await page.waitForTimeout(800); }
    }
  }
  check(`b:${tag}`, 'step error: stage pose = error', held, `tries ${tries}`);
  check(`b:${tag}`, 'error is held: still "error" 7 s later, with the banner dismissed', held, `pose ${await poseNow()}`);
  await send(page, 'reply with exactly: calm again');
  await expectPose('next run clears the error (working)', 'working', 20000);
  await expectPose('done after the next run', 'done', 20000);
  await page.waitForTimeout(3600);

  // 6 needs you: the sub-session ends its turn with a QUESTION — an overlay over the work state, not a pose
  await say(sub.id, 'reply verbatim: QUESTION: ship the blue skin or the green one? I suggest blue.');
  if (drawn) {
    await page.waitForFunction(([s]) => document.querySelector(s + ' iframe')?.contentDocument?.documentElement.getAttribute('data-needs') === '1', [stageSel], { timeout: 20000, polling: 100 }).catch(() => {});
    const a = await drawnAttrs();
    check(`b:${tag}`, 'needs you: data-needs="1" over a work state (idle or done), --needs = 1', a?.['data-needs'] === '1' && ['idle', 'done'].includes(a?.['data-state']) && a?.['data-pose'] === a?.['data-state'] && a?.['--needs'] === '1', JSON.stringify(a));
    // the ask text is read from the tree while a card asks (polled every 3 s): it may trail the needs flag a little
    await page.waitForFunction(([s]) => /ship the blue skin/.test(document.querySelector(s + ' iframe')?.contentDocument?.querySelector('[data-ygg-text="asks"]')?.textContent || ''), [stageSel], { timeout: 9000, polling: 200 }).catch(() => {});
    const asks = await text('asks');
    if (wantsText)
      check(`b:${tag}`, 'drawn text channel: the ask reaches a drawn stage (textContent)', /ship the blue skin/.test(asks || ''), asks);
  } else {
    const ok = await page.waitForFunction(() => window.__echoes.some((e) => e.kind === 'snap' && e.needs === true), null, { timeout: 20000, polling: 100 }).then(() => true).catch(() => false);
    check(`b:${tag}`, 'needs you: a snap with needs: true while the state is a work state', ok);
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
    // contract §4.1 (125447b): a stage that marks one element data-levels gets --v / --m there, quantised to 1/64, and <html> is left alone
    const lvs = sp.filter((s) => s.a?.['levels-el']);
    check(`b:${tag}`, 'drawn: the levels are written on the data-levels element, not on <html>, quantised to 1/64', lvs.length > 0 && lvs.every((s) => s.a['--v-html'] === '') && lvs.some((s) => Number(s.a['--v']) > 0) && lvs.every((s) => Number.isInteger(Number(s.a['--v']) * 64)), lvs.map((s) => `${s.a['levels-el']}:${s.a['--v']}`).join(' '));
    if (wantsText)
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
    const KEYS = 'counts,kbd,kind,look,mood,needs,pose,since,state,voice,ygg';
    check(`b:${tag}`, 'live: every snap has exactly the §4.2 fields', snaps.length > 3 && snaps.every((s) => Object.keys(s).sort().join(',') === KEYS), Object.keys(snaps[0] || {}).join(','));
    check(`b:${tag}`, 'live: voice carries only speaking/listening/link', snaps.every((s) => Object.keys(s.voice).sort().join(',') === 'link,listening,speaking'));
    check(`b:${tag}`, 'live: the frame saw the look', snaps.every((s) => s.look === look), [...new Set(snaps.map((s) => s.look))].join(','));
    const hello = echoes.find((e) => e.kind === 'hello');
    check(`b:${tag}`, 'live: hello says the slot, the frame size and the motion', hello && hello.slot === 'home' && hello.w === 96 && hello.h === 96 && hello.motion === 'full', JSON.stringify(hello));
    const poses = new Set(snaps.map((s) => s.pose));
    check(`b:${tag}`, 'live: the frame saw every pose of the story', ['idle', 'working', 'delegating', 'done', 'in', 'out', 'error', 'speaking'].every((p) => poses.has(p)) && !poses.has('needs'), [...poses].join(','));
    const blob = JSON.stringify(echoes);
    check(`b:${tag}`, 'live: no text ever reached the frame (not the card question, not the reply)', !/blue skin|green one|Good news|twin|MAIN/i.test(blob) && !/"text"|"caption"|"asks"|"title"/.test(blob));
    const lv = echoes.filter((e) => e.kind === 'levels');
    // contract 1.1: while the reply is heard the voice's mouth shape rides along, four weights 0..1; otherwise the message is 1.0's
    const w01 = (v) => typeof v === 'number' && v >= 0 && v <= 1;
    const shaped = lv.filter((l) => 'shape' in l);
    const badLv = lv.filter((l) => !['kind,mic,mouth,ygg', 'kind,mic,mouth,shape,ygg'].includes(Object.keys(l).sort().join(',')) || !w01(l.mouth) || !w01(l.mic));
    const badShape = shaped.filter((l) => !l.shape || Object.keys(l.shape).sort().join(',') !== 'closed,open,round,wide' || !Object.values(l.shape).every(w01));
    check(`b:${tag}`, 'live: levels are {mouth, mic} 0..1, with the mouth shape {open, wide, round, closed} while the voice is heard, and nothing else', lv.length > 0 && !badLv.length && shaped.length > 0 && !badShape.length, `${lv.length} messages, ${shaped.length} with a shape, bad ${JSON.stringify([...badLv, ...badShape].slice(0, 2))}`);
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
  const only = process.env.ONLY_STORY; // debugging: ONLY_STORY=blob runs just that story
  if (!only || only === 'duo') {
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
  }
  // the real Mochi (drawn): the same eleven steps
  await ensureReal(b, 'b');
  if (!only || only === 'blob') {
  const ctx3 = await phone(b);
  const page3 = await ctx3.newPage();
  check('b', 'chosen through the look page: the real Mochi (blob / mochi, drawn)', await pickUI(page3, 'blob', 'mochi'));
  await ctx3.close();
  await story(b, 'blob', 'mochi', { drawn: true, channels: (await realPacks()).blob.m.channels, });
  }
  if (!only || only === 'vanta') await storyVanta(b);
  await setSkin(null);
}

/** The real Vanta (live, slot main) through the same turns as the story. Her states are her own pixels: the host cannot read a pose
 *  off a frame it does not share a document with. So what is checked is what the host can see — she stays up (one sealed frame, ready)
 *  through a turn, a file, an error and its recovery, a delegation, a question and a spoken reply, with no page error and the app whole. */
async function storyVanta(b) {
  const real = await ensureReal(b, 'b');
  const v = real.vanta;
  const ctx0 = await phone(b);
  const p0 = await ctx0.newPage();
  check('b', 'chosen through the look page: the real Vanta (live, slot main)', await pickUI(p0, 'vanta', v.m.looks[0]));
  await ctx0.close();
  const ctx = await phone(b);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await openMain(page);
  const up = () => page.evaluate(() => ({ n: document.querySelectorAll('[data-testid="skin-main"]').length, st: document.querySelector('[data-testid="skin-main"]')?.getAttribute('data-state'), sb: document.querySelector('[data-testid="skin-main"] iframe')?.contentDocument?.querySelector('iframe')?.getAttribute('sandbox') }));
  const ready = await page.waitForSelector('[data-testid="skin-main"][data-state="ready"]', { timeout: 60000 }).then(() => true, () => false);
  check('b:vanta', 'her stage shows (ready), one sealed frame (sandbox allow-scripts)', ready && (await up()).sb === 'allow-scripts');
  await dismissAll(page);
  const holds = async (name, ms = 3500) => {
    await page.waitForTimeout(ms);
    const u = await up();
    // headless Chromium draws her WebGL in software: the host's own rule (a stage under 15 fps for 10 s is dropped, today's UI shows)
    // may fire under the load of a spoken reply. That is the rule working, and the page stays whole; any OTHER reason a stage is
    // gone (a frame error, a failed write, never ready) is a failure.
    const off = u.n === 0 ? await page.evaluate(() => (localStorage.getItem('oz-diag') || '').match(/vanta main stage off: [^"]*/g)?.slice(-1)[0] || '') : '';
    const byRule = /under \d+ fps for 10 s/.test(off);
    if (byRule) console.log(`  vanta (after ${name}): dropped by the host's fps rule in software GL — ${off}`);
    check('b:vanta', `still up after: ${name}${byRule ? ' (or dropped by the host\'s 15 fps rule: software GL)' : ''}`, (u.n === 1 && u.st === 'ready' && u.sb === 'allow-scripts') || byRule, JSON.stringify(u) + off);
  };
  await send(page, 'reply with exactly: first');
  await page.getByText('first', { exact: true }).first().waitFor({ timeout: 30000 }).catch(() => {});
  await holds('a turn (working → done)');
  await page.locator('input[type="file"]').first().setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('skin e2e\n') });
  await holds('a file in', 3000);
  await page.getByRole('button', { name: /^remove / }).first().click().catch(() => {});
  fs.writeFileSync(path.join(ART, `skin-e2e-vanta-${Date.now()}.html`), '<!doctype html><p>made by the e2e</p>');
  await holds('a file out', 4500);
  mockStop();
  await send(page, 'reply with exactly: never');
  await page.waitForTimeout(6000);
  mockStart();
  await dismissAll(page);
  await holds('an error (the model gone)', 3000);
  await send(page, 'reply with exactly: calm again');
  await page.getByText('calm', { exact: false }).last().waitFor({ timeout: 30000 }).catch(() => {});
  await holds('the next run after the error', 4000);
  const sub = await j(`${BRAIN}/session`, { method: 'POST', body: JSON.stringify({ title: 'skin e2e vanta', parentID: SID, agent: 'build', engine: 'root' }) });
  await say(sub.id, 'sleep 6 reply with exactly: ok');
  await holds('a sub-session working', 4000);
  await say(sub.id, 'reply verbatim: QUESTION: ship the blue skin or the green one? I suggest blue.');
  await holds('a question that needs the owner', 6000);
  await send(page, `reply b64: ${Buffer.from(REPLY).toString('base64')}`);
  await page.getByTestId('listen-chip').last().waitFor({ timeout: 25000 });
  await page.waitForTimeout(800);
  await page.getByTestId('listen-chip').last().click();
  await page.getByRole('button', { name: 'stop speaking' }).waitFor({ timeout: 20000 }).catch(() => {});
  await holds('a spoken reply', 6000);
  await page.getByRole('button', { name: 'stop speaking' }).click({ timeout: 3000 }).catch(() => {});
  await j(`${BRAIN}/session/${sub.id}`, { method: 'DELETE' }).catch(() => {});
  // Playwright's own service-worker block (the contexts here use serviceWorkers:'block') reads navigator.serviceWorker inside every
  // opaque sandboxed frame and throws a SecurityError there: a harness artefact, not the pack's (skin-vanta has no serviceWorker
  // code; her main.live.html in sandbox="allow-scripts" gives 0 errors with serviceWorkers:'allow', 1 with 'block'). The filter is
  // that one message; any other page error is counted.
  const frameErrs = errors.filter((e) => /Failed to read the 'serviceWorker' property from 'Navigator'.*sandboxed/s.test(e));
  const hostErrs = errors.filter((e) => !frameErrs.includes(e));
  if (frameErrs.length) console.log(`  vanta ${v.m.version}: ${frameErrs.length} uncaught error(s) inside her sealed frame (Playwright's SW-block shim, not the pack): ${[...new Set(frameErrs)].join(' | ').slice(0, 220)}`);
  check('b:vanta', 'no host page error through the whole story, and the composer is there', hostErrs.length === 0 && (await page.locator('textarea').count()) >= 1, hostErrs.join(' | ').slice(0, 300));
  await ctx.close();
}

// ───────────────────────── c · a pack that cannot be worn ─────────────────────────
async function groupC(b) {
  const packArms = process.env.E2E_C_PART === 'stall' ? [] : [['badhash', 'bytes that do not hash to their name'], ['neverready', 'a live stage that never says ready'], ['nokind', 'a drawn stage not marked data-kind="drawn"']];
  for (const [name, why] of packArms) {
    const p = packs[name];
    const r = await j(`${APP}/api/roots/${ROOT}/skin`, { method: 'PUT', body: JSON.stringify({ id: p.id, sha256: p.sha }) });
    const cx = await phone(b);
    const page = await cx.newPage();
    const diag = [];
    page.on('console', (m) => /skin/i.test(m.text()) && diag.push(m.text()));
    const t0 = Date.now();
    await openMain(page);
    if (name === 'badhash') {
      const st = await page.evaluate(async (u) => (await fetch(u, { cache: 'no-store' })).status, `/api/skin/${p.sha}/stage/presence.html`);
      check('c', `${why}: the host refuses the altered file (409)`, st === 409, `stage/presence.html → ${st}`);
      const st2 = await page.evaluate(async (u) => (await fetch(u, { cache: 'no-store' })).status, `/api/skin/${p.sha}/skin.json`);
      check('c', `${why}: and then every file of that pack (409)`, st2 === 409, `skin.json → ${st2}`);
    }
    await page.waitForTimeout(name === 'neverready' ? 2000 : 800);
    const seenEarly = await page.locator(stageSel).count();
    await page.waitForTimeout(name === 'neverready' ? 7000 : 4000);
    const stages = await page.locator(stageSel).count();
    check('c', `${why}: no stage on screen`, stages === 0, `stage elements ${stages} after ${((Date.now() - t0) / 1000).toFixed(1)}s (early ${seenEarly})`);
    const ev = await page.evaluate(() => localStorage.getItem('oz-diag') || '');
    await dismissAll(page);
    const ph = await page.getAttribute('textarea', 'placeholder');
    check('c', `${why}: the app is as it is without a skin (composer, own words)`, ph === 'message…', ph);
    const tok = `fine${Date.now() % 100000}`;
    await send(page, `reply with exactly: ${tok}`);
    const got = await page.getByText(tok, { exact: true }).first().waitFor({ timeout: 25000 }).then(() => true).catch(() => false);
    check('c', `${why}: a turn still works`, got);
    let evs = [];
    try { evs = JSON.parse(ev); } catch {}
    const sk = evs.filter((e) => e.kind === 'skin');
    check('c', `${why}: the reason is in the app's diag`, sk.some((e) => /stage off|did not load/.test(e.msg)), sk.length ? sk.map((e) => e.msg).join(' | ') : `no skin line among ${evs.length} entries (kinds ${[...new Set(evs.map((e) => e.kind))].join(',')}; raw ${ev.length} chars)`);
    check('c', `${why}: the theme stays (the root's own world), no skin variable on <html>`, !/--oz-bg/.test(await page.evaluate(() => document.documentElement.getAttribute('style') || '')));
    await cx.close();
  }
  await stalled(b);
  await setSkin(null);
}

/** C8 (addendum 22): the page's main thread is blocked for 4 s from 100 ms after the stage frame's `load` (a sealed frame shares that
 *  thread), so the host's 3 s limit is over before anything that waits is handled. `oncelate` says ready ONCE, 800 ms after the hello:
 *  in time, and it must be kept, never called off; `neverready` under the same stall is still dropped. The stall is measured (a 50 ms
 *  beat), so an arm without one does not pass. E2E_C_PART=stall runs these arms alone. */
async function stalled(b) {
  for (const name of ['oncelate', 'neverready']) {
    await ensureInstalled(name);
    await setSkin(name);
    const cx = await phone(b);
    await cx.addInitScript(() => {
      if (window !== top) return;
      window.__gap = 0;
      let last = performance.now();
      setInterval(() => {
        const t = performance.now();
        window.__gap = Math.max(window.__gap, t - last);
        last = t;
      }, 50);
      let done = false;
      // a frame's `load` never reaches window: listen on the document, on the way down
      document.addEventListener('load', (e) => {
        if (done || e.target?.tagName !== 'IFRAME' || !e.target.closest('[data-testid="skin-text-spot"] [data-testid="skin-home"]')) return;
        done = true;
        setTimeout(() => {
          const end = performance.now() + 4000;
          while (performance.now() < end);
          window.__stalled = true;
        }, 100);
      }, true);
    });
    const page = await cx.newPage();
    await openMain(page);
    await page.waitForFunction(() => window.__stalled, null, { timeout: 30000 }).catch(() => {});
    await page.waitForTimeout(2500);
    const gap = await page.evaluate(() => Math.round(window.__gap));
    const state = await page.evaluate((s) => document.querySelector(s)?.getAttribute('data-state') ?? 'gone', stageSel);
    const said = await page.evaluate((id) => JSON.parse(localStorage.getItem('oz-diag') || '[]').filter((e) => e.kind === 'skin' && e.msg.startsWith(id)).map((e) => e.msg), packs[name].id);
    const off = said.filter((m) => /stage off/.test(m));
    check('c', `stall (${name}): the page's main thread was blocked for more than 3 s`, gap > 3000, `longest gap ${gap} ms`);
    if (name === 'neverready') check('c', 'a stage that never says ready is still dropped after a stall (C8)', state === 'gone' && off.some((m) => /not ready 3000 ms after load/.test(m)), `state ${state} · ${said.join(' | ')}`);
    else check('c', 'a stage that said ready ONCE, in time, is kept through a stall and never called off (C8)', state === 'ready' && off.length === 0 && said.some((m) => /stage ready in/.test(m)), `state ${state} · ${said.join(' | ')}`);
    await cx.close();
  }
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
  check('d', 'alpha: the default theme is worn (tokens → --oz-bg #101018, text, surface)', (await css('--oz-bg')) === '#101018' && (await css('--oz-text')) === '#e9ebf5' && (await css('--oz-surface')) === '#171b25', await css('--oz-bg'));
  check('d', 'alpha: the rule and the tick come with it (dotted, 1), and the colour scheme', (await css('--oz-rule')) === 'dotted' && (await css('--oz-tick')) === '1' && (await page.evaluate(() => document.documentElement.style.colorScheme)) === 'dark');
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
  // a word of the wider list (spec §6): the speech deck, paused, says the skin's "paused"
  const pauseBtn = page.getByRole('button', { name: 'pause speech' });
  await pauseBtn.waitFor({ timeout: 6000 }).catch(() => {});
  if (await pauseBtn.count()) {
    await pauseBtn.click();
    await page.waitForTimeout(600);
    const l1 = (await page.locator('.oz-dk1 .l1').first().innerText().catch(() => '')) || '';
    check('d', 'alpha: words — the paused speech deck says "on hold" (the skin\'s `paused`)', /^on hold ·/.test(l1), l1);
    await page.getByRole('button', { name: 'resume speech' }).click().catch(() => {});
  } else check('d', 'alpha: words — the paused speech deck says "on hold"', false, 'no pause button: the reply was not playing');
  await page.waitForTimeout(2500);
  check('d', 'alpha: the speech request carries the look\'s voice (af_heart, speed 1.05)', tts.some((t) => t.voice === 'af_heart' && t.speed === 1.05), JSON.stringify(tts.map((t) => [t.voice, t.speed])));
  await page.getByTestId('listen-chip').waitFor({ state: 'attached', timeout: 20000 }).catch(() => {});

  // a look change reaches the open page (the page re-reads the tree)
  check('d', 'change the look to beta (the owner, on the look page)', await pick('beta'));
  await page.evaluate(() => window.dispatchEvent(new Event('ygg:skin-changed')));
  await page.waitForFunction(() => document.documentElement.style.getPropertyValue('--oz-bg').trim() === '#1b0f1f', null, { timeout: 15000 }).catch(() => {});
  check('d', 'beta: a look is not a theme — changing the look leaves the theme as it was (alpha, #101018)', (await css('--oz-bg')) === '#101018', await css('--oz-bg'));
  await page.waitForFunction(() => document.querySelector('[data-testid="skin-text-spot"] [data-testid="skin-home"]')?.getAttribute('data-look') === 'beta', null, { timeout: 15000 }).catch(() => {});
  check('d', 'beta: the stage got the new look (data-look)', (await page.getAttribute(stageSel, 'data-look').catch(() => '')) === 'beta');
  await send(page, `reply b64: ${Buffer.from(REPLY).toString('base64')}`);
  await page.getByTestId('listen-chip').last().waitFor({ timeout: 20000 });
  await page.waitForTimeout(800);
  await page.getByTestId('listen-chip').last().click();
  await page.waitForTimeout(2500);
  check('d', 'beta: the speech request carries am_onyx at 0.95', tts.some((t) => t.voice === 'am_onyx' && t.speed === 0.95), JSON.stringify(tts.map((t) => [t.voice, t.speed])));

  // the theme is chosen separately, per root, through the look page
  const pg = await cx.newPage();
  await pg.goto(`${APP}/roots/${ROOT}/settings`, { waitUntil: 'domcontentloaded' });
  const tchip = pg.locator('[data-testid="skin-theme"][data-skin="duo"][data-theme-id="alpha"]');
  await tchip.waitFor({ timeout: 20000 });
  check('d', 'look page: duo\'s themes are chips, alpha (its default) pressed', (await tchip.getAttribute('aria-pressed')) === 'true');
  await pg.locator('[data-testid="skin-theme"][data-skin="duo"][data-theme-id="beta"]').click();
  await pg.waitForFunction(() => document.querySelector('[data-testid="skin-theme"][data-theme-id="beta"]')?.getAttribute('aria-pressed') === 'true', null, { timeout: 10000 }).catch(() => {});
  const w1 = await worn();
  check('d', 'theme chip: the root now wears duo / beta (look) / beta (theme)', w1?.id === 'duo' && w1.look === 'beta' && w1.theme === 'beta', JSON.stringify(w1));
  await pg.close();
  await page.evaluate(() => window.dispatchEvent(new Event('ygg:skin-changed')));
  await page.waitForFunction(() => document.documentElement.style.getPropertyValue('--oz-bg').trim() === '#1b0f1f', null, { timeout: 15000 }).catch(() => {});
  check('d', 'beta theme: --oz-bg #1b0f1f, rule dashed, tick 0 — nothing of alpha left', (await css('--oz-bg')) === '#1b0f1f' && (await css('--oz-rule')) === 'dashed' && (await css('--oz-tick')) === '0', `${await css('--oz-bg')} ${await css('--oz-rule')} ${await css('--oz-tick')}`);

  // a plain skin: no stage at all, a theme (light, so the colour scheme flips), its words
  const pl = await setSkin('ink', '', 'ink'); // theme named: a null one follows the phone (rule (a)) and Playwright's phone is light
  check('d', 'ink (plain skin): chosen', !pl.error && pl.skin?.id === 'ink', JSON.stringify(pl));
  await page.evaluate(() => window.dispatchEvent(new Event('ygg:skin-changed')));
  await page.waitForFunction(() => document.documentElement.style.getPropertyValue('--oz-bg').trim() === '#05060a', null, { timeout: 15000 }).catch(() => {});
  check('d', 'ink: its default theme, rule double, and no stage anywhere', (await css('--oz-bg')) === '#05060a' && (await css('--oz-rule')) === 'double' && (await page.locator(stageSel).count()) === 0 && (await page.locator('[data-testid="skin-main"],[data-testid="skin-home"],[data-testid="skin-dock"]').count()) === 0, await css('--oz-bg'));
  const pp = await setSkin('ink', '', 'paper');
  await page.evaluate(() => window.dispatchEvent(new Event('ygg:skin-changed')));
  await page.waitForFunction(() => document.documentElement.style.getPropertyValue('--oz-bg').trim() === '#f3efe6', null, { timeout: 15000 }).catch(() => {});
  check('d', 'ink / paper: a light theme (bg #f3efe6, color-scheme light)', !pp.error && (await css('--oz-bg')) === '#f3efe6' && (await page.evaluate(() => document.documentElement.style.colorScheme)) === 'light', await css('--oz-bg'));

  // the skin is cleared: everything it set goes
  const cleared = await setSkin(null);
  check('d', 'clear the skin (none)', !cleared.error && cleared.skin?.id === 'yggdrasil');
  await page.evaluate(() => window.dispatchEvent(new Event('ygg:skin-changed')));
  await page.waitForFunction(() => document.documentElement.style.getPropertyValue('--oz-bg').trim() === '' && !document.querySelector('[data-testid="skin-text-spot"] [data-testid="skin-home"]'), null, { timeout: 15000 }).catch(() => {});
  const style = await page.evaluate(() => document.documentElement.getAttribute('style') || '');
  check('d', 'none: no skin variable (and no colour scheme) left on <html>', !/--oz-|color-scheme/.test(style), style);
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
  check('e', 'the look page lists the installed skins (and not the built-in one: that is "none")', ['template', 'duo', 'tinylive', 'echolive', 'ink'].every((s) => items.includes(s)) && !items.includes('yggdrasil'), items.join(','));
  const prevSel = '[data-testid="skin-item"][data-skin="template"] [data-testid="skin-preview"]';
  await page.waitForFunction((q) => { const i = document.querySelector(q); return !!i && i.complete; }, prevSel, { timeout: 10000 }).catch(() => {});
  const prevOk = await page.locator(prevSel).first().evaluate((i) => i.complete && i.naturalWidth > 0);
  check('e', 'a preview image is shown for a skin (served by hash through the host)', prevOk);
  // rev 3.x: no look chips and no "none" key (retired); a skin's row is its themes as cards, yggdrasil is the worn row when no skin is chosen
  const duoCards = await page.locator('[data-testid="skin-theme"][data-skin="duo"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-theme-id')));
  check('e', 'a pack\'s row is its themes as cards (duo: alpha, beta) — no look chips', duoCards.join().replace('as-the-phone,', '') === 'alpha,beta' && (await page.locator('[data-testid="skin-look"]').count()) === 0, duoCards.join());
  const wornFirst = await page.evaluate(() => { const r = document.querySelector('[data-testid="skin-list"] > li'); return { id: r?.getAttribute('data-skin') ?? null, worn: r?.hasAttribute('data-worn') ?? false, none: document.querySelectorAll('[data-testid="skin-none"]').length }; });
  check('e', 'no skin chosen: yggdrasil\'s row is the worn one (first), and there is no "none" key', wornFirst.id === 'yggdrasil' && wornFirst.worn && wornFirst.none === 0, JSON.stringify(wornFirst));
  // addendum 3: today's look is the built-in skin `yggdrasil`; its themes are the root's eight worlds, picked on the look page
  const worlds = await page.locator('[data-testid="skin-theme"][data-skin="yggdrasil"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-theme-id')));
  check('e', 'the built-in yggdrasil row lists today\'s eight worlds as its themes', worlds.join() === 'aether,terminus,drift,divergence,transcendence,control,utopia,stagnation', worlds.join());
  await page.locator('[data-testid="skin-theme"][data-skin="yggdrasil"][data-theme-id="terminus"]').click();
  await page.waitForFunction(() => document.querySelector('[data-testid="skin-theme"][data-skin="yggdrasil"][data-theme-id="terminus"]')?.getAttribute('aria-pressed') === 'true', null, { timeout: 10000 }).catch(() => {});
  const rt = await (await fetch(`${BRAIN}/root`)).json();
  check('e', 'picking a world there is `PUT /root/skin {id:"yggdrasil", theme}`: the brain keeps it as the root\'s world (skin and theme agree)', rt.skin?.id === 'yggdrasil' && rt.skin?.theme === 'terminus' && (rt.theme === undefined || rt.theme === 'terminus'), JSON.stringify({ skin: rt.skin, theme: rt.theme }));
  await page.locator('[data-testid="skin-theme"][data-skin="yggdrasil"][data-theme-id="aether"]').click();
  await page.waitForFunction(() => document.querySelector('[data-testid="skin-theme"][data-skin="yggdrasil"][data-theme-id="aether"]')?.getAttribute('aria-pressed') === 'true', null, { timeout: 10000 }).catch(() => {});
  // the picks of the registry have a group of their own (q); here only: the field stands behind "other skin…".
  // `extra` goes in by folder through the door, as the owner's line would bring it in
  check('e', 'the field for a registry line is there, closed behind "other skin…"', (await page.locator('[data-testid="skin-line"]').count()) === 1 && !(await page.locator('[data-testid="skin-line"]').isVisible()));
  const tok = fs.readFileSync(path.join(RIG, 'door-token'), 'utf8').trim();
  const ins = await fetch(`${BRAIN}/skins/install`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ygg-door': tok }, body: JSON.stringify({ dir: path.join(PACKS, 'extra') }) });
  check('e', 'install by folder through the door (the brain checks and stores it)', ins.status === 200, ins.status);
  await page.reload({ waitUntil: 'domcontentloaded' });
  const got = await page.locator('[data-testid="skin-item"][data-skin="extra"]').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
  check('e', 'install: the new skin is in the list after the install', got);
  await page.waitForFunction(() => !!document.querySelector('[data-testid="skin-theme"][data-skin="ink"][data-theme-id="as-the-phone"]'), null, { timeout: 10000 }).catch(() => {}); // the pack's theme files tell light from dark
  const themes = await page.locator('[data-testid="skin-theme"][data-skin="ink"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-theme-id')));
  check('e', 'a plain skin shows its themes as cards (no looks): ink has as-the-phone (a light and a dark theme), ink and paper', themes.join() === 'as-the-phone,ink,paper', themes.join());
  await openOther(page);
  await page.locator('[data-testid="skin-line"]').fill('{"id":"x"}');
  check('e', 'a registry line can be pasted: "other skin…" opens the field and its install key goes on', await page.locator('[data-testid="skin-install-go"]').isEnabled());
  check('e', 'home: choose extra / one', await pickUI(page, 'extra', 'one'));
  const w = await worn();
  check('e', 'the root now wears extra / one; the built-in default theme/skin read as none', w?.id === 'extra' && w.look === 'one');
  const old = await fetch(`${APP}/api/roots/skin0/skin`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 'x' }) });
  check('e', 'a choice without a pack hash is refused (400) before it reaches the brain', old.status === 400, old.status);
  const bad = await j(`${APP}/api/roots/${ROOT}/skin`, { method: 'PUT', body: JSON.stringify({ id: 'ghost', sha256: 'cd'.repeat(32), look: 'x' }) });
  check('e', 'a pack the home does not hold is refused by the brain, not worn', !!bad.error, JSON.stringify(bad));
  await page.goto(`${APP}/roots/${ROOT}/settings`, { waitUntil: 'domcontentloaded' });
  check('e', 'a tap on yggdrasil\'s own world card wears yggdrasil again: the choice is cleared', await pickUI(page, null));
  await page.locator('[data-testid="root-skin-block"]').scrollIntoViewIfNeeded();
  await page.waitForTimeout(500);
  await page.locator('[data-testid="root-skin-block"]').screenshot({ path: path.join(OUT, 'look-page.png') });

  // the real packs, installed by registry line: the look page lists them by name and kind, with their own looks and themes, and wears them
  const real = await ensureReal(b, 'e');
  await page.goto(`${APP}/roots/${ROOT}/settings`, { waitUntil: 'domcontentloaded' });
  await page.locator('[data-testid="skin-item"][data-skin="vanta"]').last().waitFor({ timeout: 20000 });
  const rowText = async (id) => (await page.locator(`[data-testid="skin-item"][data-skin="${id}"]`).last().innerText()).replace(/\n/g, ' | ');
  const chips = (id, kind) => page.locator(`[data-testid="skin-${kind}"][data-skin="${id}"]`).evaluateAll((els, k) => els.map((e) => e.getAttribute(k === 'look' ? 'data-look' : 'data-theme-id')), kind);
  const mt = await rowText('blob');
  const vt = await rowText('vanta');
  check('e', 'real packs: the look page names them (Mochi, Vanta) with their kind (drawn / live)', /Mochi/.test(mt) && /drawn/i.test(mt) && /Vanta/.test(vt) && /live/i.test(vt), `${mt.slice(0, 80)} // ${vt.slice(0, 80)}`);
  await page.waitForFunction(() => !!document.querySelector('[data-testid="skin-theme"][data-skin="blob"][data-theme-id="as-the-phone"]'), null, { timeout: 10000 }).catch(() => {}); // the theme files tell light from dark
  const mThemes = await chips('blob', 'theme');
  check('e', 'real Mochi: the cards are the manifest\'s own themes, "as the phone" first (a light and a dark theme)', mThemes.join() === ['as-the-phone', ...real.blob.m.themes].join(), `${mThemes}`);
  // the split card's words stand on the night half: each line reads on that ground (12-26: the day's dark words were on it, 1.0 to 2.2 : 1)
  const phoneWords = await page.evaluate(() => {
    const card = document.querySelector('[data-testid="skin-theme"][data-skin="blob"][data-theme-id="as-the-phone"]');
    if (!card) return null;
    const cv = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const rgb = (c) => { cv.clearRect(0, 0, 1, 1); cv.fillStyle = c; cv.fillRect(0, 0, 1, 1); return [...cv.getImageData(0, 0, 1, 1).data].slice(0, 3); };
    const lum = (c) => { const [r, g, b] = rgb(c).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const ground = getComputedStyle(card).getPropertyValue('--oz-night-bg').trim(), g = lum(ground), box = card.getBoundingClientRect();
    const words = ['b', '[data-testid="theme-desc"]', '.cur'].map((q) => { const l = lum(getComputedStyle(card.querySelector(q)).color); return Math.round((Math.max(l, g) + 0.05) / (Math.min(l, g) + 0.05) * 10) / 10; });
    const stop = Number((getComputedStyle(card).backgroundImage.match(/([\d.]+)%/) || [])[1]);
    return { ground, words, stop, from: Math.round((card.querySelector('b').getBoundingClientRect().left - box.left) / box.width * 1000) / 10 };
  });
  check('e', 'real Mochi: every line of the "as the phone" card reads on the night half it stands on (4.5 : 1 or more, and starts right of the split)', !!phoneWords && phoneWords.words.every((x) => x >= 4.5) && phoneWords.from > phoneWords.stop, JSON.stringify(phoneWords));
  const vThemes = await chips('vanta', 'theme');
  check('e', 'real Vanta: the cards are the manifest\'s own themes (both dark: no "as the phone")', vThemes.join() === real.vanta.m.themes.join(), vThemes.join());
  const prevReal = await page.locator('[data-testid="skin-item"][data-skin="blob"] [data-testid="skin-row-preview"]').last().evaluate((i) => new Promise((ok) => (i.complete ? ok(i.naturalWidth > 0) : (i.onload = () => ok(true), i.onerror = () => ok(false), setTimeout(() => ok(false), 8000)))));
  check('e', 'real Mochi: her preview image is served by hash through the host', prevReal);
  check('e', 'real Mochi: choose her look through the page → the root wears blob / mochi', await pickUI(page, 'blob', real.blob.m.looks[0]));
  const th = real.blob.m.themes.find((t) => t !== real.blob.m.default) || real.blob.m.themes[0];
  await page.locator(`[data-testid="skin-theme"][data-skin="blob"][data-theme-id="${th}"]`).first().click();
  await page.waitForFunction((t) => document.querySelector(`[data-testid="skin-theme"][data-skin="blob"][data-theme-id="${t}"]`)?.getAttribute('aria-pressed') === 'true', th, { timeout: 10000 }).catch(() => {});
  const w1 = await worn();
  check('e', `real Mochi: a theme chip (${th}) is the root's theme`, w1?.id === 'blob' && w1.theme === th, JSON.stringify(w1));
  check('e', 'real Vanta: choose her through the page → the root wears vanta', await pickUI(page, 'vanta', real.vanta.m.looks[0]));
  await page.goto(`${APP}/roots/${ROOT}/settings`, { waitUntil: 'domcontentloaded' });
  check('e', 'real packs: a tap on yggdrasil\'s world card clears the choice again', await pickUI(page, null));
  await cx.close();
}


// ───────────────────────── f · the main slot ─────────────────────────
const echoInit = () => {
  window.__echoes = [];
  window.__echoT = []; // when each echo arrived (page clock), index-aligned with __echoes
  window.__perfs = 0;
  addEventListener('message', (e) => {
    const d = e.data;
    if (!d || d.ygg !== 'skin/1') return;
    if (d.kind === 'echo') (window.__echoes.push(d.got), window.__echoT.push(performance.now()));
    if (d.kind === 'perf') window.__perfs++;
  });
};
const mainSel = '[data-testid="skin-main"]';
const rect = (page, sel) => page.evaluate((s) => { const r = document.querySelector(s)?.getBoundingClientRect(); return r && { x: r.x, y: r.y, w: r.width, h: r.height }; }, sel);
const opacityOf = (page, sel) => page.evaluate((s) => { const e = document.querySelector(s); return e ? Number(getComputedStyle(e).opacity) : null; }, sel);
async function zoomKeyboard(ctx, page, on) {
  // The on-screen keyboard shrinks the visual viewport and leaves the layout viewport alone. CDP page-scale emulation
  // does not move visualViewport in this Chromium, so the page's visualViewport.height is overridden (+ its resize
  // event): the app's own kbd rule (visual height < layout height - 120) then runs for real. EMULATED, not a real keyboard.
  await page.evaluate((open) => {
    const vv = window.visualViewport;
    const real = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(vv), 'height').get;
    window.__vvh = open ? Math.round(document.documentElement.clientHeight / 2) : null;
    Object.defineProperty(vv, 'height', { configurable: true, get() { return window.__vvh ?? real.call(vv); } });
    vv.dispatchEvent(new Event('resize'));
  }, on);
  await page.waitForTimeout(600);
}
async function groupF(b) {
  await setSkin(null);
  const cx = await phone(b);
  const pg0 = await cx.newPage();
  check('f', 'chosen through the look page: echomain / one (a live main-slot stage)', await pickUI(pg0, 'echomain', 'one'));
  await pg0.close();
  await cx.close();

  const ctx = await phone(b, { permissions: ['microphone'] });
  await ctx.addInitScript(echoInit);
  await ctx.addInitScript(speakHook);
  const page = await ctx.newPage();
  await openMain(page);
  const ready = await page.waitForSelector(`${mainSel}[data-state="ready"]`, { timeout: 30000 }).then(() => true).catch(() => false);
  check('f', 'the main stage is up (ready) on MAIN\'s page', ready);
  await dismissAll(page);
  // owner 12-26: outside hands-free she is a bust in the text (footer-mini.cjs has the rest); the full page is hands-free's
  const small = await rect(page, mainSel);
  check('f', 'outside hands-free: a bust at the right of the text, no scrim, the page not dressed as a full page', inText(small, 'bust') && (await page.locator('[data-testid="skin-main-scrim"], main[data-skin-main]').count()) === 0, JSON.stringify(small));
  const t1 = Date.now();
  await send(page, 'reply with exactly: firstline');
  await page.getByText('firstline', { exact: true }).first().waitFor({ timeout: 25000 });
  // the words are there before the page has seen the turn end (its next look at the run, up to 3 s later). Hands-free switched on
  // in between speaks that reply when it settles, over the sentence spoken below: the turn is over first
  const over1 = await page.waitForFunction((t) => JSON.parse(localStorage.getItem('oz-diag') || '[]').some((e) => (e.t || e.at) > t && /^clear main after/.test(e.msg)), t1, { timeout: 15000 }).then(() => true, () => false);
  check('f', 'the first turn is over before hands-free starts', over1);
  check('f', 'hands-free on (a tap on the mic key)', await goFree(page));
  const r = await rect(page, mainSel);
  check('f', 'main slot: fixed, full width, 100lvh high (360 × 640), at the top of the screen', r && Math.round(r.x) === 0 && Math.round(r.y) === 0 && Math.round(r.w) === 360 && Math.round(r.h) === 640, JSON.stringify(r));
  check('f', 'the frame is sealed (sandbox allow-scripts, framed for its own file only) and has no pointer events', (await sealOf(page, mainSel)).ok && (await page.evaluate((s) => getComputedStyle(document.querySelector(s)).pointerEvents, mainSel)) === 'none');
  const hello = await page.evaluate(() => window.__echoes.filter((e) => e.kind === 'hello').pop());
  check('f', 'hello says slot "main", the frame size and the motion', hello && hello.slot === 'main' && hello.w === 360 && hello.h === 640 && hello.motion === 'full', JSON.stringify(hello));
  check('f', 'no presence frame and no separate stage above the chat while a main stage is worn (it has no presence slot)', (await page.locator('[data-testid="skin-stage"]').count()) === 0);
  const over = await page.evaluate(() => ['[data-testid="free-strip"]', '[data-testid="sessions-key-header"]'].map((s) => {
    const r = document.querySelector(s).getBoundingClientRect();
    const e = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return { s, box: [r.x, r.y, r.width, r.height].map(Math.round), ok: !!e && !e.closest('.oz-skin-stage') && !!e.closest(s), hit: e?.outerHTML.slice(0, 160) };
  }));
  check('f', 'the app\'s UI sits above it: header, transcript, dock are visible and tappable', over.every((x) => x.ok), JSON.stringify(over));
  // the context sheet covers MAIN's page: the main layer is hidden while it is open (contract §5), and back when it closes
  const visOf = () => page.evaluate((x) => getComputedStyle(document.querySelector(x)).visibility, mainSel);
  check('f', 'nothing covers the page: the main layer is visible', (await visOf()) === 'visible');
  await clickMore(page, 'ctx-key');
  await page.getByTestId('ctx-sheet').waitFor({ timeout: 10000 });
  check('f', 'a sheet covers MAIN: the main layer is visibility:hidden (the frame stops rendering)', (await visOf()) === 'hidden');
  await page.getByTestId('ctx-close').click();
  await page.waitForTimeout(400);
  check('f', 'the sheet closed: the main layer is visible again, still ready', (await visOf()) === 'visible' && (await page.locator(`${mainSel}[data-state="ready"]`).count()) === 1);
  const scrim = await page.locator('[data-testid="skin-main-scrim"]').count();
  check('f', 'a scrim lies between the frame and the UI (clear in the upper half)', scrim === 1 && (await page.evaluate(() => getComputedStyle(document.querySelector('[data-testid="skin-main-scrim"]')).backgroundImage.includes('gradient'))));
  const anchor = await page.evaluate(() => {
    const t = document.querySelector('.oz-skin-bottom');
    const kids = [...t.children].filter((c) => c.getAttribute('aria-hidden') !== 'true');
    const last = kids[kids.length - 1];
    return { gap: Math.round(t.getBoundingClientRect().bottom - last.getBoundingClientRect().bottom), cs: getComputedStyle(t).display };
  });
  check('f', 'MAIN\'s message list is anchored to the bottom (last message within 40 px of the list\'s end)', anchor.cs === 'flex' && anchor.gap >= 0 && anchor.gap <= 40, JSON.stringify(anchor));
  check('f', 'the stage sent perf once a second (the host keeps it)', (await page.evaluate(() => window.__perfs)) >= 1);
  const snaps0 = await page.evaluate(() => window.__echoes.filter((e) => e.kind === 'snap'));
  check('f', 'the stage was told the state (snap with kbd:false, needs:false)', snaps0.length > 0 && snaps0.every((s) => s.kbd === false && typeof s.needs === 'boolean'));

  // hands-free B: she has the place of the messages; the footer is ■ · bars (no mute key on "classic"); one line says what is spoken, a tap on it opens the card
  const hdr = await page.evaluate(() => { const k = document.querySelector('.oz-head [data-testid="sessions-key-header"]'); return { has: !!k, icon: !!k && !!k.querySelector('svg') && !(k.textContent || '').trim().replace(/\d+/g, ''), label: k && k.getAttribute('aria-label'), href: k && k.getAttribute('href') }; });
  check('f', 'MAIN\'s header has the sessions key as an icon (the bulleted list, no word)', hdr.has && hdr.icon && /^sessions/.test(hdr.label), JSON.stringify(hdr));
  const b0 = await page.evaluate(FREEB);
  check('f', 'hands-free: the footer has only ■ and the bars; the messages are away and take no taps; the header stays', onlyBars(b0) && b0.head === 1 && b0.deck === 0, JSON.stringify(b0));
  // `classic | new` stands behind ⋮
  await page.getByTestId('more-key').click();
  const chip = page.getByTestId('session-bar').getByTestId('conv-chip');
  const c0 = await chip.getAttribute('data-conv', { timeout: 5000 }).catch(() => null);
  await chip.click({ timeout: 5000 }).catch(() => {});
  const c1 = await chip.getAttribute('data-conv', { timeout: 5000 }).catch(() => null);
  await chip.click({ timeout: 5000 }).catch(() => {});
  check('f', 'hands-free: classic | new is behind ⋮, and a tap flips it', c0 === 'classic' && c1 === 'new' && (await chip.getAttribute('data-conv').catch(() => null)) === 'classic', `${c0} → ${c1}`);
  await page.getByTestId('more-key').click();
  const sends = () => page.evaluate(() => JSON.parse(localStorage.getItem('oz-diag') || '[]').filter((e) => /tap-to-send/.test(e.msg)).length);
  const lineSays = (w, ms = 20000) => page.waitForSelector(`[data-testid="free-line"][data-say="${w}"]`, { timeout: ms }).then(() => true, () => false);
  await page.evaluate((t) => window.__ozSpeak(t), REPLY);
  const said = await lineSays('reply');
  await page.waitForTimeout(600);
  const b1 = await page.evaluate(FREEB);
  check('f', 'a reply is spoken: its sentence is the line under her, no card, the footer and the header as they were', said && onlyBars(b1) && b1.deck === 0 && b1.head === 1 && /^Good news/.test(b1.line?.text || ''), JSON.stringify(b1));
  await page.touchscreen.tap(180, 200);
  await page.waitForTimeout(600);
  const b2 = await page.evaluate(FREEB);
  check('f', 'a tap on her does nothing: still spoken, no card, nothing sent', b2.line?.say === 'reply' && b2.deck === 0 && (await sends()) === 0, JSON.stringify(b2));
  await page.getByTestId('free-line').click();
  await page.waitForTimeout(400);
  const b3 = await page.evaluate(FREEB);
  const deckOrder = await page.evaluate(() => [...(document.querySelector('.oz-dk3')?.children || [])].map((e) => e.dataset.testid || e.getAttribute('aria-label') || e.className));
  check('f', 'a tap on the line opens the speech card (■, pause, speed), still spoken, the messages still away', b3.deck === 1 && b3.line === null && b3.chat === 'hidden' && (await page.getByRole('button', { name: 'stop speaking' }).isVisible()), JSON.stringify(b3));
  check('f', 'the card\'s control row starts with the sessions key (the same icon as the header\'s, no word)', deckOrder[0] === 'sessions-key-deck' && (await page.locator('[data-testid="sessions-key-deck"] svg').count()) === 1, JSON.stringify(deckOrder));
  const snapsSp = await page.evaluate(() => window.__echoes.filter((e) => e.kind === 'snap' && e.pose === 'speaking').length);
  check('f', 'and the stage still hears "speaking"', snapsSp > 0);
  // the speech phase dips (here: pause → resume, as between sentences): the card he opened stays for the whole reply
  await page.getByRole('button', { name: 'pause speech' }).click();
  await page.waitForTimeout(700);
  await page.getByRole('button', { name: 'resume speech' }).click();
  await page.waitForTimeout(1200);
  check('f', 'across a pause → playing dip the card stays', (await page.evaluate(FREEB)).deck === 1 && (await page.getByRole('button', { name: 'stop speaking' }).count()) === 1);
  // addendum 6: the frame gets the reply's feeling track as `mood {emo, stance, weights}` — enums and numbers, never text;
  // contract 1.1: with the model's own word as `face`, here the tag's own (happy, proud, curious)
  const moods = await page.evaluate(() => window.__echoes.filter((e) => e.kind === 'mood'));
  const emos = [...new Set(moods.map((m) => m.emo).filter(Boolean))];
  check('f', 'mood messages reach the main stage while the reply is spoken (the reply tagged happy, proud, curious)', emos.length >= 1 && emos.every((e) => ['calm', 'curious', 'focused', 'determined', 'frustrated', 'proud', 'happy'].includes(e)) && moods.every((m) => Object.keys(m).every((k) => ['ygg', 'kind', 'emo', 'stance', 'weights', 'face'].includes(k)) && !JSON.stringify(m).includes('voice path')) && moods.every((m) => (m.emo ? m.face === m.emo : !('face' in m))), JSON.stringify({ emos, n: moods.length, first: moods[0] }));
  await page.getByRole('button', { name: 'stop speaking' }).click().catch(() => {});

  // the next reply: the card is closed again, and the line is empty once it is over
  await page.waitForTimeout(800);
  await page.evaluate((t) => window.__ozSpeak(t), '[mood:calm] Short one. And that is all.');
  const again = await lineSays('reply');
  const b4 = await page.evaluate(FREEB);
  const over2 = await page.waitForFunction(() => !document.querySelector('[data-testid="free-line"][data-say="reply"], [data-testid="free-line"][data-say="synth"]'), null, { timeout: 40000 }).then(() => true, () => false);
  const b5 = await page.evaluate(FREEB);
  check('f', 'the next reply starts as a line again (no card), and the line leaves with its end', again && b4.deck === 0 && over2 && b5.deck === 0 && onlyBars(b5), JSON.stringify({ b4, b5 }));

  // keyboard: the layer stays at full height, only the scrim deepens (data-kbd)
  await page.getByTestId('sessions-key-header').click();
  await page.waitForFunction(() => !/^\/session\/main/.test(location.pathname), null, { timeout: 15000 }).catch(() => {});
  check('f', 'the sessions key leaves MAIN for the session list (the app\'s own page, no stage on it)', !/^\/session\/main/.test(new URL(page.url()).pathname) && (await page.locator('[data-testid="skin-main"], [data-testid="skin-stage"], [data-testid="skin-home"]').count()) === 0, new URL(page.url()).pathname);
  await page.goto(`${APP}/session/main`, { waitUntil: 'domcontentloaded' }); // hands-free is kept: the page comes back in it
  await page.waitForSelector('[data-testid="free-strip"]', { timeout: 40000 }).catch(() => {});
  await page.waitForSelector(`${mainSel}[data-state="ready"]`, { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(1000);
  await zoomKeyboard(ctx, page, true);
  const kb = await page.evaluate(() => ({ scrim: document.querySelector('[data-testid="skin-main-scrim"]')?.getAttribute('data-kbd'), snap: window.__echoes.filter((e) => e.kind === 'snap').pop()?.kbd }));
  const r2 = await rect(page, mainSel);
  check('f', 'keyboard open: the main frame is not resized, the scrim deepens (data-kbd) and the stage hears kbd:true', kb.scrim === '1' && kb.snap === true && r2 && Math.round(r2.h) === 640, JSON.stringify({ ...kb, r2 }));
  await zoomKeyboard(ctx, page, false);
  await ctx.close();

  // reduced motion: a cut
  const cr = await phone(b, { reducedMotion: 'reduce', permissions: ['microphone'] });
  await cr.addInitScript(echoInit);
  const pr = await cr.newPage();
  await openMain(pr);
  await pr.waitForSelector(`${mainSel}[data-state="ready"]`, { timeout: 30000 }).catch(() => {});
  await dismissAll(pr);
  await goFree(pr);
  const hr = await pr.evaluate(() => window.__echoes.find((e) => e.kind === 'hello'));
  check('f', 'reduced motion: the stage is told (hello motion: reduce)', hr?.motion === 'reduce' && (await pr.locator('main[data-skin-main]').count()) === 1, JSON.stringify(hr));
  await cr.close();

  // a main stage that is too slow, one that sends no perf: both are dropped after 10 s, MAIN's page is today's page
  for (const [name, why] of [['slowmain', '8 fps for 10 s'], ['silentmain', 'no perf for 10 s']]) {
    await setSkin(name, 'one');
    const c = await phone(b);
    const pp = await c.newPage();
    const t1 = Date.now(); // from the load: openMain may wait a while for a banner, the stage is already running
    await openMain(pp);
    const shown = await pp.waitForSelector(`${mainSel}[data-state="ready"]`, { timeout: 30000 }).then(() => true).catch(() => false);
    const gone = await pp.waitForFunction((s) => !document.querySelector(s), mainSel, { timeout: 25000, polling: 250 }).then(() => true).catch(() => false);
    const after = ((Date.now() - t1) / 1000).toFixed(1);
    await dismissAll(pp);
    check('f', `${name} (${why}): shown first, then dropped by the host`, shown && gone && Date.now() - t1 >= 9000, `ready, gone ${after} s after the load`);
    check('f', `${name}: MAIN's page is today's page again (no data-skin-main, no scrim, composer usable)`, (await pp.locator('main[data-skin-main]').count()) === 0 && (await pp.locator('[data-testid="skin-main-scrim"]').count()) === 0 && (await pp.getAttribute('textarea', 'placeholder')) === 'message…' && (await pp.locator('[data-testid="skin-text-spot"], [data-testid="skin-text-lead"], [data-skin]').count()) === 0);
    check('f', `${name}: the stage fell back but the sessions icon stays in MAIN's header (addendum 13 I)`, (await pp.locator('.oz-head [data-testid="sessions-key-header"]').count()) === 1);
    const ev = await pp.evaluate(() => localStorage.getItem('oz-diag') || '');
    check('f', `${name}: the reason is in the diag`, /stage off/.test(ev) && /fps|perf/.test(ev), (ev.match(/[^"]*stage off[^"]*/) || [''])[0]);
    await c.close();
  }
  // a hidden layer is not judged: a stage that sends no perf is NOT dropped while a sheet covers it; once the sheet is closed the
  // 10 s run again (the control is the loop above: the same stage, no sheet, dropped at 10 s)
  await setSkin('silentmain', 'one');
  const cc = await phone(b);
  const pc = await cc.newPage();
  await openMain(pc);
  await pc.waitForSelector(`${mainSel}[data-state="ready"]`, { timeout: 30000 }).catch(() => {});
  await dismissAll(pc);
  await clickMore(pc, 'ctx-key');
  await pc.getByTestId('ctx-sheet').waitFor({ timeout: 10000 });
  await pc.waitForTimeout(14000);
  check('f', 'silentmain under a sheet for 14 s: not dropped (a hidden frame is not judged)', (await pc.locator(`${mainSel}[data-state="ready"]`).count()) === 1);
  await pc.getByTestId('ctx-close').click();
  const dropped = await pc.waitForFunction((x) => !document.querySelector(x), mainSel, { timeout: 25000, polling: 250 }).then(() => true).catch(() => false);
  check('f', 'the sheet closed: the 10 s run again and the silent stage is dropped', dropped);
  await cc.close();
  await setSkin(null);
}

// ───────────────────────── g · the home slot ─────────────────────────
async function groupG(b) {
  check('g', 'the pack this group wears without a home stage (extra) is in the library: installed here, no order between groups', await ensureInstalled('extra'));
  await setSkin('template', 'plain');
  const ctx = await phone(b);
  await ctx.addInitScript(() => localStorage.setItem('bifrost-door', 'v2'));
  await ctx.addInitScript(echoInit);
  const page = await ctx.newPage();
  await page.goto(`${APP}/roots/${ROOT}`, { waitUntil: 'domcontentloaded' });
  const bar = await page.waitForSelector('.oz-roots', { timeout: 30000 }).then(() => true).catch(() => false);
  check('g', 'the home page has its roots bar', bar);
  const homeSel = '.oz-roots [data-testid="skin-home"]';
  const up = await page.waitForSelector(`${homeSel}[data-state="ready"]`, { timeout: 30000 }).then(() => true).catch(() => false);
  check('g', 'a drawn home stage (template) shows in the roots bar', up);
  const r = await rect(page, homeSel);
  check('g', 'MAIN\'s figure: 54 × 54 px, a circle, inside the 84 px bar', r && Math.round(r.w) === 54 && Math.round(r.h) === 54 && (await page.evaluate((s) => getComputedStyle(document.querySelector(s)).borderRadius, homeSel)).startsWith('50%'), JSON.stringify(r));
  const at = await page.evaluate((s) => { const h = document.querySelector(s + ' iframe').contentDocument.documentElement; return { slot: h.getAttribute('data-slot'), state: h.getAttribute('data-state'), motion: h.getAttribute('data-motion'), kind: h.getAttribute('data-kind') }; }, homeSel);
  check('g', 'the drawn home stage got data-slot="home", a state and the motion', at.slot === 'home' && at.state === 'idle' && at.motion === 'full' && at.kind === 'drawn', JSON.stringify(at));
  check('g', 'taps pass through the figure to the bar (pointer-events none)', (await page.evaluate((s) => getComputedStyle(document.querySelector(s)).pointerEvents, homeSel)) === 'none');
  await ctx.close();

  // a live home stage
  await setSkin('echolive', 'one');
  const c2 = await phone(b);
  await c2.addInitScript(() => localStorage.setItem('bifrost-door', 'v2'));
  await c2.addInitScript(echoInit);
  const p2 = await c2.newPage();
  await p2.goto(`${APP}/roots/${ROOT}`, { waitUntil: 'domcontentloaded' });
  await p2.waitForSelector(`${homeSel}[data-state="ready"]`, { timeout: 30000 }).catch(() => {});
  const h2 = await p2.evaluate(() => window.__echoes.find((e) => e.kind === 'hello'));
  check('g', 'a live home stage is told hello {slot: "home", w: 54, h: 54}', h2 && h2.slot === 'home' && h2.w === 54 && h2.h === 54, JSON.stringify(h2));
  const sn = await p2.evaluate(() => window.__echoes.find((e) => e.kind === 'snap'));
  check('g', 'and a snap (the same fields as everywhere: no text)', sn && sn.state === 'idle' && !JSON.stringify(sn).includes('MAIN'), JSON.stringify(sn));
  await c2.close();

  // a skin without a home stage: the app's own bar, nothing added
  await setSkin('extra', 'one');
  const c3 = await phone(b);
  await c3.addInitScript(() => localStorage.setItem('bifrost-door', 'v2'));
  const p3 = await c3.newPage();
  await p3.goto(`${APP}/roots/${ROOT}`, { waitUntil: 'domcontentloaded' });
  await p3.waitForSelector('.oz-roots', { timeout: 30000 }).catch(() => {});
  await p3.waitForTimeout(3000);
  check('g', 'a skin with no home stage adds nothing to the roots bar', (await p3.locator('[data-testid="skin-home"]').count()) === 0);
  await c3.close();

  // the root list (contract §5, rev 4): the app's own page; a root wearing another skin than yggdrasil gets one plain word
  for (const [name, want] of [['duo', 'skin Duo'], [null, '']]) {
    await setSkin(name, name ? 'alpha' : null);
    const c5 = await phone(b);
    await c5.addInitScript(() => localStorage.setItem('bifrost-door', 'v2'));
    const p5 = await c5.newPage();
    await p5.goto(`${APP}/roots`, { waitUntil: 'domcontentloaded' });
    await p5.waitForSelector('[data-testid="root-row"]', { timeout: 30000 }).catch(() => {});
    // the pack's name comes with a second read; until then the row shows the id
    if (name) await p5.waitForFunction((w) => document.querySelector('[data-testid="root-row"]')?.innerText.includes(w), want, { timeout: 10000 }).catch(() => {});
    const row = await p5.locator('[data-testid="root-row"]').first().innerText().catch(() => '');
    const figures = await p5.locator('[data-testid="skin-home"], [data-testid="skin-stage"]').count();
    check('g', name ? 'root list: the row of a root wearing a skin says "skin Duo" (the pack name, not its id) in its second line, no figure in the list' : 'root list: a root on yggdrasil has no skin word', name ? row.includes(want) && !row.includes('skin duo') && figures === 0 : !/skin /.test(row), row.replace(/\n/g, ' | '));
    await c5.close();
  }

  // MAIN outside hands-free (owner 12-26): the figure in the text and nothing above the chat; the keyboard changes nothing about it
  await setSkin('echolive', 'one');
  const c4 = await phone(b);
  await c4.addInitScript(echoInit);
  const p4 = await c4.newPage();
  await openMain(p4);
  await p4.waitForSelector(`${stageSel}[data-state="ready"]`, { timeout: 30000 }).catch(() => {});
  const rh0 = await rect(p4, stageSel);
  check('g', 'MAIN: the figure at the right of the text, no other stage on the page', inText(rh0) && (await p4.locator('.oz-skin-stage').count()) === 1, JSON.stringify(rh0));
  await dismissAll(p4);
  await p4.evaluate((s) => { document.querySelector(s + ' iframe').__same = 1; }, stageSel);
  await zoomKeyboard(c4, p4, true);
  const rh = await rect(p4, stageSel);
  check('g', 'keyboard open: the same figure, where it was (the frame is not made again)', JSON.stringify(rh) === JSON.stringify(rh0) && (await p4.evaluate((s) => document.querySelector(s + ' iframe').__same, stageSel)) === 1, JSON.stringify(rh));
  const hk = await p4.evaluate(() => window.__echoes.filter((e) => e.kind === 'hello' && e.slot === 'home').pop());
  const sk = await p4.evaluate(() => window.__echoes.filter((e) => e.kind === 'snap').pop());
  check('g', 'the figure is told hello {slot: "home", w: 96} and kbd:true', hk && hk.w === 96 && sk?.kbd === true, JSON.stringify({ hk, kbd: sk?.kbd }));
  await zoomKeyboard(c4, p4, false);
  check('g', 'keyboard closed: still that one figure, nothing above the chat', JSON.stringify(await rect(p4, stageSel)) === JSON.stringify(rh0) && (await p4.locator('.oz-skin-stage').count()) === 1);
  await c4.close();
  await setSkin(null);
}


// ───────────────────────── h · `flow` is retired (addendum 14, Q): a skin dresses every page of its root ─────────────────────────
async function groupH(b) {
  const htmlVar = (page, v) => page.evaluate((k) => document.documentElement.style.getPropertyValue(k), v);
  // a legacy pack that still says flow "main" (accepted, ignored): its theme dresses the root's home screen and its MAIN bar has the figure
  await setSkin('flowmain', 'one');
  const c1 = await phone(b);
  await c1.addInitScript(echoInit);
  await c1.addInitScript(() => localStorage.setItem('bifrost-door', 'v2'));
  const p1 = await c1.newPage();
  await p1.goto(`${APP}/roots/${ROOT}`, { waitUntil: 'domcontentloaded' });
  await p1.waitForSelector('.oz-roots', { timeout: 30000 });
  await p1.waitForSelector('[data-testid="skin-home"]', { timeout: 30000 }).catch(() => {});
  await p1.waitForTimeout(2500);
  check('h', 'flow "main" is ignored: the root\'s home screen (list) has MAIN\'s figure in the bar (the skin has a home stage, set plain)', (await p1.locator('[data-testid="skin-home"]').count()) === 1);
  check('h', 'and the skin\'s theme dresses the list page too', (await htmlVar(p1, '--oz-rule')) === 'dotted' && (await htmlVar(p1, '--oz-bg')) === '#0d1b2a', `${await htmlVar(p1, '--oz-rule')} ${await htmlVar(p1, '--oz-bg')}`);
  await c1.close();
  const c2 = await phone(b);
  await c2.addInitScript(echoInit);
  const p2 = await c2.newPage();
  await openMain(p2);
  await p2.waitForSelector(`${stageSel}[data-state="ready"]`, { timeout: 30000 }).catch(() => {});
  check('h', 'MAIN\'s page wears the skin (its home stage in the header, no full page outside hands-free; the theme)', (await p2.locator(stageSel).count()) === 1 && (await p2.locator('[data-testid="skin-main"]').count()) === 0 && (await htmlVar(p2, '--oz-rule')) === 'dotted' && (await htmlVar(p2, '--oz-bg')) === '#0d1b2a', `${await htmlVar(p2, '--oz-rule')} ${await htmlVar(p2, '--oz-bg')}`);
  await dismissAll(p2);
  await p2.getByTestId('sessions-key-header').click();
  await p2.waitForFunction(() => !/^\/session\/main/.test(location.pathname), null, { timeout: 15000 }).catch(() => {});
  await p2.waitForTimeout(2500);
  check('h', 'one step out of MAIN (the sessions key): the list has no main stage, and the theme STAYS (it dresses every page of the root)', (await p2.locator('[data-testid="skin-main"]').count()) === 0 && (await htmlVar(p2, '--oz-rule')) === 'dotted', `${new URL(p2.url()).pathname} rule=${await htmlVar(p2, '--oz-rule')}`);
  await c2.close();

  // a pack with no stage in the list: its theme dresses the root's home screen, MAIN's figure is in the bar once
  await setSkin('duo', 'alpha', 'alpha');
  const c3 = await phone(b);
  await c3.addInitScript(() => localStorage.setItem('bifrost-door', 'v2'));
  const p3 = await c3.newPage();
  await p3.goto(`${APP}/roots/${ROOT}`, { waitUntil: 'domcontentloaded' });
  await p3.waitForSelector('.oz-roots', { timeout: 30000 });
  await p3.waitForTimeout(3500);
  check('h', 'the skin\'s theme is on the root\'s home screen', (await htmlVar(p3, '--oz-rule')) === 'dotted', await htmlVar(p3, '--oz-rule'));
  await c3.close();
  await setSkin(null);
}

// ───────────────────────── j · the story (addendum 13): every skin starts on the root list; where a root tap goes; the list is plain ─────────────────────────
async function groupJ(b) {
  // rev 2.6 (addendum 14): ONE walk for every skin, and the app's three UI sets — plain (yggdrasil), soft (a Mochi-like fixture),
  // edge (a Vanta-like fixture). Fixture packs name their set; the real packs name theirs from their next tags on.
  const LAB_TOK = fs.readFileSync(path.join(RIG, 'lab/door-token'), 'utf8').trim();
  const pathOf = (p) => new URL(p.url()).pathname;
  const urlIs = (p, re) => p.waitForFunction((src) => new RegExp(src).test(location.pathname), re.source, { timeout: 20000 }).then(() => true, () => false);
  const walked = async (c) => c.addInitScript(() => localStorage.setItem('bifrost-door', 'v2'));
  const htmlVar = (p, v) => p.evaluate((k) => document.documentElement.style.getPropertyValue(k), v);
  const lookOf = (n) => (n === 'softface' ? 'plain' : 'one');
  const setLab = (name) => j(`${APP}/api/roots/lab/skin`, { method: 'PUT', body: JSON.stringify(name ? { id: packs[name].id, sha256: packs[name].sha, look: lookOf(name), theme: null } : { id: null }) });
  for (const n of ['softface', 'edgebar', 'softbad', 'edgedead']) {
    await ensureInstalled(n);
  }
  // sessions with roles on both roots (the app's own route keeps a 60 s list cache that its own create / delete drop)
  const mk = async (title, agent, root) => (await j(`${APP}/api/session`, { method: 'POST', body: JSON.stringify({ name: title, agent, ...(root ? { root } : {}) }) })).id;
  const ids = [await mk('story one', 'build'), await mk('story two', 'fix'), await mk('lab one', 'build', 'lab'), await mk('lab two', 'fix', 'lab')];
  const lists = (p) =>
    p.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('.oz-sw .oz-row, [data-testid="root-sess"]'));
      const first = (r) => {
        const t = r.querySelector('.oz-r1 .t');
        const tag = t?.firstElementChild;
        return { tag: tag?.dataset?.testid === 'role-tag' ? (tag.innerText || '').trim() : null, title: (t?.innerText || '').trim() };
      };
      return {
        rows: rows.map(first),
        inRows: rows.reduce((n, r) => n + r.querySelectorAll('iframe, img, canvas, svg image, [data-testid^="skin-"]').length, 0),
        all: document.querySelectorAll('main iframe, main img, main canvas, [data-testid^="skin-"]').length,
        ui: document.documentElement.getAttribute('data-ui'),
        bg: document.documentElement.style.getPropertyValue('--oz-bg'),
      };
    });
  // `seen`: how far the figure is really painted — the opacity of its frame and of all it stands in (a stage says "ready" behind an
  // opacity of 0 too: the owner's sigyn tile, 12-26 16:30)
  const tilesOf = (p) =>
    p.evaluate(() =>
      Array.from(document.querySelectorAll('[data-testid="root-row"]')).map((r) => ({
        root: r.dataset.root,
        ui: r.dataset.tileUi || 'plain',
        faces: r.querySelectorAll('[data-testid="skin-home"]').length,
        frames: r.querySelectorAll('iframe, img, canvas').length,
        seen: (() => {
          let o = 1;
          for (let e = r.querySelector('[data-testid="skin-home"] iframe'); e; e = e.parentElement) o *= getComputedStyle(e).visibility === 'visible' ? Number(getComputedStyle(e).opacity) : 0;
          return o;
        })(),
        bg: getComputedStyle(r).backgroundColor,
        h: Math.round(r.getBoundingClientRect().height),
        w: Math.round(r.getBoundingClientRect().width),
        text: (r.innerText || '').replace(/\n/g, ' | '),
      }))
    );
  const roleRe = { plain: /^\[[A-Z]{3}\]$/, edge: /^\[[A-Z]{3}\]$/, soft: /^(main|lead|build|fix|review|research|terminal|[a-z-]{2,20})$/ };
  const walkArm = async (label, { home, lab, set, root = 'home', face = false }) => {
    const chk = (name, ok, detail = '') => check('j', `[${label}] ${name}`, ok, detail);
    await setSkin(home, home ? lookOf(home) : null);
    await setLab(lab);
    const c = await phone(b);
    await walked(c);
    await c.addInitScript(echoInit);
    const p = await c.newPage();
    await p.goto(`${APP}/`, { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('[data-testid="root-row"][data-root="lab"]', { timeout: 30000 });
    // the tiles wear their skins once each pack's manifest is in (cold: a few fetches)
    const setOfName = (n) => (n === 'softface' || n === 'softbad' ? 'soft' : n === 'edgebar' || n === 'edgedead' ? 'edge' : 'plain');
    await p.waitForFunction(([h, l, root]) => {
      const t = (r) => document.querySelector(`[data-testid="root-row"][data-root="${r}"]`)?.dataset.tileUi || 'plain';
      return t(root) === h && t('lab') === l;
    }, [setOfName(home), setOfName(lab), ROOT], { timeout: 20000 }).catch(() => {});
    await p.waitForTimeout(1200);
    chk('cold start lands on the root list', pathOf(p) === '/roots', pathOf(p));
    // the root list: the page wears the HOME root's set, each tile its own root's
    await p.screenshot({ path: path.join(OUT, `j-${label.replace(/\W+/g, '-')}-roots.png`) });
    const rl = await lists(p);
    const tiles = await tilesOf(p);
    const tHome = tiles.find((t) => t.root === ROOT);
    const tLab = tiles.find((t) => t.root === 'lab');
    const setOf = (n) => (n === 'softface' || n === 'softbad' ? 'soft' : n === 'edgebar' || n === 'edgedead' ? 'edge' : 'plain');
    chk(`the page wears the home root's set (${set})`, (rl.ui ?? 'plain') === set, `data-ui=${rl.ui}`);
    chk(`each tile wears its own root's set (home ${setOf(home)}, lab ${setOf(lab)})`, tHome?.ui === setOf(home) && tLab?.ui === setOf(lab), JSON.stringify(tiles.map((t) => [t.root, t.ui])));
    if (setOf(home) !== 'plain' || setOf(lab) !== 'plain') {
      // a skin's tile is in its colours: the tile's own background is its theme's surface (soft: cream, edge: dark), not the page's
      const want = { soft: 'rgb(255, 253, 248)', edge: 'rgb(23, 27, 37)' };
      const bad = tiles.filter((t) => t.ui !== 'plain' && t.bg !== want[t.ui]);
      chk('a tile wears its skin\'s colours (soft: cream surface, edge: dark surface)', bad.length === 0, JSON.stringify(bad.map((t) => [t.root, t.bg])));
    }
    // no image of an edge skin in any list; a soft tile has exactly its face (its home stage), a plain or edge tile none
    const faceOk = tiles.every((t) => (t.ui === 'soft' && t.faces + t.frames >= 0) || (t.ui !== 'soft' && t.frames === 0 && t.faces === 0));
    chk('no img/iframe/canvas on a plain or edge tile', faceOk, JSON.stringify(tiles.map((t) => [t.root, t.ui, t.frames])));
    for (const t of tiles.filter((x) => x.ui === 'soft')) {
      await p.waitForSelector(`[data-testid="root-row"][data-root="${t.root}"] [data-testid="skin-home"][data-state="ready"]`, { timeout: 30000 }).catch(() => {});
    }
    await p.waitForTimeout(600); // the figure fades in
    const tiles2 = await tilesOf(p);
    for (const t of tiles2.filter((x) => x.ui === 'soft')) {
      chk(`soft tile ${t.root}: its face is painted, not only loaded`, t.faces === 1 && t.seen === 1, `opacity ${t.seen}`);
      chk(`soft tile ${t.root}: exactly one face (its home stage), ${set === 'soft' ? '72' : '52'} px in a ${set === 'soft' ? 'two-column grid' : 'one-column list'}`, t.faces === 1 && t.frames === 1, JSON.stringify(t));
    }
    if (set === 'soft') {
      const grid = await p.evaluate(() => getComputedStyle(document.querySelector('[data-testid="roots-list"]')).gridTemplateColumns.split(' ').length);
      chk('soft page: tiles two per row', grid === 2, `${grid} columns`);
    }
    if (set !== 'plain') chk('the page is not white (it wears the home skin\'s colours)', rl.bg !== '', rl.bg);
    else chk('the plain page is the app\'s own white page', rl.bg === '' && (await p.locator('.oz-white').count()) === 1);
    // the walk: root tile → MAIN
    const target = root === 'home' ? ROOT : 'lab';
    await p.locator(`[data-testid="root-row"][data-root="${target}"]`).click();
    const onMain = await urlIs(p, /^\/session\//);
    chk(`a tap on the ${root} root opens ITS MAIN, not its list`, onMain && (root === 'home' ? /^\/session\/main/.test(pathOf(p)) : !/^\/session\/main(\/|$)/.test(pathOf(p))), pathOf(p));
    await p.waitForSelector('textarea', { timeout: 30000 });
    await dismissAll(p);
    await p.waitForTimeout(1500);
    const mset = setOf(root === 'home' ? home : lab);
    chk(`MAIN wears its root's set (${mset}) and the skin's colours`, ((await p.evaluate(() => document.documentElement.getAttribute('data-ui'))) ?? 'plain') === mset && (mset === 'plain' || (await htmlVar(p, '--oz-bg')) !== ''));
    await p.screenshot({ path: path.join(OUT, `j-${label.replace(/\W+/g, '-')}-main.png`) });
    const key = p.getByTestId('sessions-key-header');
    chk('the `sessions` icon is in MAIN\'s header (yggdrasil\'s too): the list icon, no word', (await key.count()) === 1 && (await key.locator('svg').count()) === 1 && /^sessions/.test((await key.getAttribute('aria-label')) || ''), String(await key.count()));
    const listRe = root === 'home' ? new RegExp(`^/${ROOT}/?$`) : /^\/roots\/lab\/?$/;
    await key.click();
    chk('`sessions` opens that root\'s session list', await urlIs(p, listRe), pathOf(p));
    await p.waitForSelector('.oz-r1 .t', { timeout: 30000 }).catch(() => {});
    await p.waitForTimeout(2500);
    const l = await lists(p);
    chk(`the list wears the set (${mset})`, (l.ui ?? 'plain') === mset, `data-ui=${l.ui}`);
    chk('every row starts with its role (soft: a word chip, plain/edge: [ROLE])', l.rows.length >= 2 && l.rows.every((r) => r.tag && roleRe[mset].test(r.tag)), JSON.stringify(l.rows));
    chk('no figure, image or frame on any row', l.inRows === 0, String(l.inRows));
    if (mset === 'edge') chk('edge: no image of the skin anywhere in the list (no img, iframe, canvas, no stage)', l.all === 0, String(l.all));
    // rev 2.8 (owner 12-23): no back key and no back pill on a list in any set
    chk('no back key and no back pill in the list header (back is the phone\'s)', (await p.locator('[data-testid="list-back"], [data-testid="back-key"], .oz-back, .oz-backkey').count()) === 0);
    // owner 12-26 (over rev 2.8's "sets have no bar"): the MAIN bar is at the foot of the list in every set; soft's has the skin's figure at its right end
    const figs = await p.locator('.oz-roots [data-testid="skin-home"]').count();
    chk(`${mset}: the MAIN bar is at the foot of the list${mset === 'soft' ? ', with the skin\'s figure' : ''}`, (await p.locator('.oz-roots').count()) === 1 && figs === (mset === 'soft' ? 1 : 0), `figures ${figs}`);
    const shot = path.join(OUT, `j-${label.replace(/\W+/g, '-')}-list.png`);
    await p.screenshot({ path: shot });
    // a row opens a session; back, back, back: list, MAIN, root list (one level each)
    await p.locator('.oz-r1 .t', { hasText: root === 'home' ? 'story one' : 'lab one' }).first().click();
    await urlIs(p, /^\/session\//);
    await p.waitForSelector('textarea', { timeout: 20000 });
    await p.waitForTimeout(1500);
    const sess = await p.evaluate(() => ({ ui: document.documentElement.getAttribute('data-ui'), main: document.querySelectorAll('[data-testid="skin-main"]').length }));
    chk(`a session's page wears the set too, with no MAIN stage`, (sess.ui ?? 'plain') === mset && sess.main === 0, JSON.stringify(sess));
    await p.goBack(); const b1 = await urlIs(p, listRe);
    await p.goBack(); const b2 = await urlIs(p, /^\/session\//);
    await p.waitForTimeout(800);
    await p.goBack(); const b3 = await urlIs(p, /^\/roots\/?$/);
    chk('back, back, back: the list, MAIN, the root list', b1 && b2 && b3, `${b1} ${b2} ${b3} ${pathOf(p)}`);
    // MAIN → list → the way back to MAIN (the pill / key / bar) goes BACK, it pushes nothing
    await p.locator(`[data-testid="root-row"][data-root="${target}"]`).click();
    await urlIs(p, /^\/session\//);
    await p.waitForSelector('textarea', { timeout: 30000 });
    await dismissAll(p);
    await p.getByTestId('sessions-key-header').click();
    await urlIs(p, listRe);
    const backSel = root === 'home' ? '[data-testid="roots-hit"]' : '[data-testid="root-main"] .oz-roots-hit';
    await p.waitForSelector(backSel, { timeout: 20000 }).catch(() => {});
    const len0 = await p.evaluate(() => history.length);
    await p.locator(backSel).click({ timeout: 10000 }).catch(() => {});
    const again = await urlIs(p, /^\/session\//);
    const len1 = await p.evaluate(() => history.length);
    await p.goBack();
    chk('the list\'s MAIN bar goes back to MAIN and pushes nothing: the next back is the root list', again && len1 === len0 && (await urlIs(p, /^\/roots\/?$/)), `${again} history ${len0}→${len1} ${pathOf(p)}`);
    await c.close();
  };
  try {
    // nothing chosen on any root (what every new install is): the same walk (owner 12-25: a tile opened the list)
    await walkArm('no skin anywhere · home', { home: null, lab: null, set: 'plain', root: 'home' });
    await walkArm('no skin anywhere · lab', { home: null, lab: null, set: 'plain', root: 'lab' });
    // yggdrasil (plain) on home; the lab root wears a soft skin
    await walkArm('plain · yggdrasil', { home: null, lab: 'softface', set: 'plain', root: 'home' });
    // soft (Mochi): the page, the tile (face, 72 px, two per row), the back pill with MAIN's face
    await walkArm('soft · Mochi', { home: 'softface', lab: null, set: 'soft', face: true });
    // edge (Vanta): bars, state edge, `[ROLE]` codes, NO image of the skin in any list
    await walkArm('edge · Vanta', { home: 'edgebar', lab: null, set: 'edge' });
    // mixed: the page is edge (home), the lab tile keeps its own soft set with its face (52 px, one column); the lab root walks too
    await walkArm('mixed · edge page, soft tile', { home: 'edgebar', lab: 'softface', set: 'edge', root: 'lab', face: true });
    // fallback (U): a figure that fails — the tile keeps its set and colours, the pill keeps its word
    {
      await setSkin('softbad', 'one');
      await setLab(null);
      const c = await phone(b);
      await walked(c);
      const p = await c.newPage();
      await p.goto(`${APP}/`, { waitUntil: 'domcontentloaded' });
      await p.waitForSelector('[data-testid="root-row"]', { timeout: 30000 });
      await p.waitForTimeout(8000);
      const t = (await tilesOf(p)).find((x) => x.root === ROOT);
      check('j', '[fallback · soft] the home stage fails: the tile has no figure but keeps its soft set and cream colours', t.ui === 'soft' && t.frames === 0 && t.bg === 'rgb(255, 253, 248)', JSON.stringify(t));
      await c.close();
    }
    {
      await setSkin('edgedead', 'one');
      const c = await phone(b);
      await walked(c);
      const p = await c.newPage();
      await p.goto(`${APP}/session/main`, { waitUntil: 'domcontentloaded' });
      await p.waitForSelector('textarea', { timeout: 30000 });
      // sampled every 100 ms for 9 s: the page is dressed (set + colours) before the stage fails, and stays so; the stage is
      // present while it loads, then gone at its 3 s ready limit — and at that very moment the page is the edge page in her colours
      const samples = [];
      for (let k = 0; k < 90; k++) {
        samples.push(await p.evaluate(() => ({ t: Math.round(performance.now()), ui: document.documentElement.getAttribute('data-ui'), bg: document.documentElement.style.getPropertyValue('--oz-bg'), stage: document.querySelectorAll('[data-testid="skin-main"]').length })));
        await sleep(100);
      }
      const dressedAt = samples.findIndex((x) => x.ui === 'edge' && x.bg === '#0a0a10');
      const seen = samples.findIndex((x) => x.stage > 0);
      const gone = seen < 0 ? -1 : samples.findIndex((x, i) => i > seen && x.stage === 0);
      check('j', '[fallback · edge] the stage loads, then fails at its limit (a stage was there, then none)', seen >= 0 && gone > seen, `present@${seen} gone@${gone}`);
      check('j', '[fallback · edge] when it fails the page is ALREADY the edge page in her colours (dressed before the stage went, never undressed after)', dressedAt >= 0 && gone >= 0 && dressedAt <= gone && samples.slice(dressedAt).every((x) => x.ui === 'edge' && x.bg === '#0a0a10'), `dressed@${dressedAt} gone@${gone}`);
      await dismissAll(p);
      const late = await p.evaluate(() => ({ ui: document.documentElement.getAttribute('data-ui'), bg: document.documentElement.style.getPropertyValue('--oz-bg'), stage: document.querySelectorAll('[data-testid="skin-main"]').length, key: !!document.querySelector('[data-testid="sessions-key-header"]') }));
      check('j', '[fallback · edge] no stage, still the edge page in her colours, the sessions key stays', late.ui === 'edge' && late.bg === '#0a0a10' && late.stage === 0 && late.key, JSON.stringify(late));
      await c.close();
    }
    // flag off (the device key) with skins chosen: the app without skins — white root list, no set; the walk is the same (owner 12-25)
    {
      await setSkin('softface', 'plain');
      await setLab('edgebar');
      const c = await phone(b);
      await walked(c);
      await c.addInitScript(() => localStorage.setItem('oz-skin', 'off'));
      const p = await c.newPage();
      await p.goto(`${APP}/`, { waitUntil: 'domcontentloaded' });
      await p.waitForSelector('[data-testid="root-row"]', { timeout: 30000 });
      await p.waitForTimeout(3000);
      const t = await tilesOf(p);
      const attrs = await p.evaluate(() => ({ ui: document.documentElement.getAttribute('data-ui'), white: document.querySelectorAll('.oz-white').length, frames: document.querySelectorAll('iframe').length }));
      check('j', '[flag off] the root list is today\'s: white page, no set, no tile skin, no frame', attrs.ui === null && attrs.white === 1 && attrs.frames === 0 && t.every((x) => x.ui === 'plain'), JSON.stringify({ attrs, t: t.map((x) => x.ui) }));
      await p.locator(`[data-testid="root-row"][data-root="${ROOT}"]`).click();
      check('j', '[flag off] a root tap opens its MAIN all the same, not its list', await urlIs(p, /^\/session\/main\/?$/), pathOf(p));
      await p.waitForSelector('textarea', { timeout: 30000 });
      await dismissAll(p);
      await p.getByTestId('sessions-key-header').click();
      check('j', "[flag off] …and `sessions` opens its list", await urlIs(p, new RegExp(`^/${ROOT}/?$`)), pathOf(p));
      await p.waitForSelector('.oz-r1 .t', { timeout: 30000 });
      const l = await p.evaluate(() => ({ ui: document.documentElement.getAttribute('data-ui'), back: !!document.querySelector('[data-testid="list-back"], [data-testid="back-key"]'), bar: !!document.querySelector('.oz-roots') }));
      // H7 (ruled): the header is app-wide; rev 2.8: no back key in it (flag off too)
      check('j', "[flag off] the list is today's: its MAIN bar, no back key in the header (rev 2.8, app-wide), no set", l.ui === null && !l.back && l.bar, JSON.stringify(l));
      await c.close();
    }
  } finally {
    await setSkin(null);
    await setLab(null);
    for (const id of ids) await j(`${APP}/api/session/${id}`, { method: 'DELETE' }).catch(() => {});
  }
}

// ───────────────────────── k · pre-paint of a flow-list skin's theme (ruling 7) ─────────────────────────
// A Mochi root must not flash the app's world before mochi-day: the last theme worn on the scope is kept on the phone and an inline
// script in the layout puts it on <html> before the first paint. The arms differ: a cold phone (no entry) gets it only when the
// provider has the answer, after the first paint; a warm one has it before.
async function groupK(b) {
  await ensureReal(b, 'k');
  const WELL = '#ffeaf0';
  const probe = () => {
    window.__bg = null;
    new MutationObserver(() => {
      const v = document.documentElement.style.getPropertyValue('--oz-bg');
      if (v && !window.__bg) window.__bg = { v, t: performance.now() };
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ['style'] });
  };
  const read = (p) => p.evaluate(() => ({ bg: window.__bg, fp: (performance.getEntriesByType('paint').find((e) => e.name === 'first-paint') || {}).startTime ?? null, now: document.documentElement.style.getPropertyValue('--oz-bg'), cache: localStorage.getItem('oz-skin-paint') }));
  await setReal('blob', 'mochi', 'mochi-day');
  const c = await phone(b);
  await c.addInitScript(() => localStorage.setItem('bifrost-door', 'v2'));
  await c.addInitScript(probe);
  const p = await c.newPage();
  // cold: the phone knows the home root's name but has worn nothing yet (the root list would keep an entry too: it wears home's skin)
  await c.addInitScript((r) => { if (!localStorage.getItem('oz-home-root')) localStorage.setItem('oz-home-root', r); }, ROOT);
  await p.goto(`${APP}/${ROOT}`, { waitUntil: 'domcontentloaded' });
  await p.waitForSelector('.oz-roots', { timeout: 30000 });
  await p.waitForFunction((v) => document.documentElement.style.getPropertyValue('--oz-bg') === v, WELL, { timeout: 20000 }).catch(() => {});
  await p.waitForTimeout(1000);
  const cold = await read(p);
  check('k', 'cold phone: the theme arrives AFTER the first paint (the flash this fixes), and is worn', cold.now === WELL && cold.bg && cold.fp != null && cold.bg.t > cold.fp, JSON.stringify({ first: cold.bg, firstPaint: cold.fp }));
  check('k', 'and the phone keeps it (scope home)', /"home"/.test(cold.cache || '') && (cold.cache || '').includes(WELL), cold.cache);
  // warm: reload — the tokens are on <html> before the first paint
  await p.reload({ waitUntil: 'domcontentloaded' });
  await p.waitForSelector('.oz-roots', { timeout: 30000 });
  await p.waitForTimeout(2500);
  const warm = await read(p);
  check('k', 'warm phone: mochi-day is on <html> BEFORE the first paint', warm.bg && warm.bg.v === WELL && warm.fp != null && warm.bg.t < warm.fp, JSON.stringify({ first: warm.bg, firstPaint: warm.fp }));
  check('k', 'and the provider\'s answer leaves it worn', warm.now === WELL, warm.now);
  // the device turns skins off: nothing painted, whatever the phone kept
  const pOff = await c.newPage();
  await pOff.goto(`${APP}/${ROOT}?skin=off`, { waitUntil: 'domcontentloaded' });
  await pOff.waitForSelector('.oz-roots', { timeout: 30000 });
  await pOff.waitForTimeout(2500);
  const off = await read(pOff);
  check('k', '?skin=off: nothing is painted before or after', off.bg === null && off.now === '', JSON.stringify(off.bg));
  await pOff.close();
  // the root stops wearing it: the stale entry paints once, the provider's answer takes it off and the phone forgets it
  await setSkin(null);
  await p.reload({ waitUntil: 'domcontentloaded' });
  await p.waitForSelector('.oz-roots', { timeout: 30000 });
  await p.waitForFunction(() => document.documentElement.style.getPropertyValue('--oz-bg') === '', null, { timeout: 20000 }).catch(() => {});
  await p.waitForTimeout(1000);
  const gone = await read(p);
  check('k', 'the root wears no skin any more: the pre-painted tokens are taken off and the phone forgets the entry', gone.now === '' && !/"home"/.test(gone.cache || ''), JSON.stringify({ now: gone.now, cache: gone.cache }));
  // the root list wears the HOME root's skin (addendum 14, R): it is pre-painted with it, like home's own screen
  await setReal('blob', 'mochi', 'mochi-day');
  await p.goto(`${APP}/${ROOT}`, { waitUntil: 'domcontentloaded' });
  await p.waitForFunction((v) => document.documentElement.style.getPropertyValue('--oz-bg') === v, WELL, { timeout: 20000 }).catch(() => {});
  const p2 = await c.newPage();
  await p2.goto(`${APP}/roots`, { waitUntil: 'domcontentloaded' });
  await p2.waitForSelector('[data-testid="root-row"]', { timeout: 30000 });
  await p2.waitForTimeout(1500);
  const rl = await read(p2);
  check('k', 'the root list is pre-painted with the home root\'s skin (mochi-day on <html> before the first paint)', rl.bg && rl.bg.v === WELL && rl.fp != null && rl.bg.t < rl.fp && rl.now === WELL, JSON.stringify({ first: rl.bg, firstPaint: rl.fp, now: rl.now }));
  await c.close();
  await setSkin(null);
}

// ───────────────────────── l · a skin is per ROOT: another computer's MAIN wears its own (ruling 9) ─────────────────────────
// The rig has a second brain, `lab` (:4311, a peer of the home brain: another root in the tree). It wears the flow-main fixture; home
// wears nothing. Its MAIN is a proxy session on the home brain (`/session/main-lab?id=…`), never the slug `main`.
async function groupL(b) {
  const LAB_TOK = fs.readFileSync(path.join(RIG, 'lab/door-token'), 'utf8').trim();
  const pathOf = (p) => new URL(p.url()).pathname;
  const urlIs = (p, re) => p.waitForFunction((src) => new RegExp(src).test(location.pathname), re.source, { timeout: 20000 }).then(() => true, () => false);
  const htmlVar = (p, v) => p.evaluate((k) => document.documentElement.style.getPropertyValue(k), v);
  const setLab = (name, look) => j(`${APP}/api/roots/lab/skin`, { method: 'PUT', body: JSON.stringify(name ? { id: packs[name].id, sha256: packs[name].sha, look, theme: null } : { id: null }) });
  // the packs are on home only: lab is a v1 joined root (rig.sh), it keeps the choice and never the bytes (owner 12-26, sigyn)
  await setSkin(null);
  // the owner's own tap (12-26, "on sigyn root can not change skin"): a card on that root's settings page
  {
    const c0 = await phone(b);
    await c0.addInitScript(() => localStorage.setItem('bifrost-door', 'v2'));
    const p0 = await c0.newPage();
    await p0.goto(`${APP}/roots/lab/settings`, { waitUntil: 'domcontentloaded' });
    const card = p0.locator('[data-testid="skin-theme"]:not([data-skin="yggdrasil"])').first();
    await card.waitFor({ timeout: 30000 });
    const id = await card.getAttribute('data-skin');
    const ans = p0.waitForResponse((x) => x.url().endsWith('/api/roots/lab/skin') && x.request().method() === 'PUT', { timeout: 20000 }).then((x) => x.status(), () => 0);
    await card.click();
    const st = await ans;
    await p0.waitForTimeout(1200);
    const said = await p0.evaluate(() => [...document.querySelectorAll('[data-testid="skin-root-old"],[data-testid="skin-err"]')].map((e) => e.textContent.trim()).join(' | '));
    const worn = (await j(`${LAB}/root`))?.skin?.id;
    check('l', "a tap on a skin's card on the lab root's settings page: lab wears it, no refusal line, and the pack is on home only", st === 200 && !said && worn === id && (await heldSkins(`${LAB}`)).length === 0, JSON.stringify({ st, said, worn, id }));
    // a root whose brain still asks for the bytes: it needs an update, it is not "too old for skins"
    await p0.route('**/api/roots/lab/skin', (rt) => (rt.request().method() === 'PUT' ? rt.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'root lab needs an update before it can wear this skin', needs_update: true }) }) : rt.continue()));
    await p0.locator('[data-testid="skin-theme"]:not([data-skin="yggdrasil"])').nth(1).click();
    await p0.waitForTimeout(1200);
    const upd = await p0.evaluate(() => ({ old: !!document.querySelector('[data-testid="skin-root-old"]'), err: document.querySelector('[data-testid="skin-err"]')?.textContent.trim() || '' }));
    check('l', 'a root that only needs an update says so, not "too old for skins"', !upd.old && /needs an update before it can wear this skin/.test(upd.err), JSON.stringify(upd));
    await c0.close();
    await setLab(null);
  }
  const r = await setLab('flowmain', 'one');
  check('l', 'the lab root wears flowmain (a choice per root, through the app)', !r.error && r.skin?.id === 'flowmain', JSON.stringify(r).slice(0, 160));
  const c = await phone(b);
  await c.addInitScript(() => localStorage.setItem('bifrost-door', 'v2'));
  await c.addInitScript(echoInit);
  // E2E_L_RED=mainwrite: a write meant for lab's MAIN block reaches home's MAIN (the proxy slug swapped for "main" on the way out)
  if (process.env.E2E_L_RED === 'mainwrite') await c.route(/\/api\/session\/main-[^/?]+/, (rt) => { const r = rt.request(); return r.method() === 'GET' ? rt.continue() : rt.continue({ url: r.url().replace(/\/api\/session\/main-[^/?]+/, '/api/session/main') }); });
  const p = await c.newPage();
  await p.goto(`${APP}/roots`, { waitUntil: 'domcontentloaded' });
  await p.waitForSelector('[data-testid="root-row"][data-root="lab"]', { timeout: 30000 });
  await p.waitForTimeout(2500);
  const rows = (await p.locator('[data-testid="root-row"]').allInnerTexts()).map((t) => t.replace(/\n/g, ' | '));
  check('l', 'root list: lab says "skin flowmain", home (no skin) says nothing', rows.some((t) => /lab/.test(t) && t.includes('skin flowmain')) && rows.filter((t) => /skin /.test(t)).length === 1, JSON.stringify(rows));
  await p.locator('[data-testid="root-row"][data-root="lab"]').click();
  const onSess = await urlIs(p, /^\/session\//);
  const ready = await p.waitForSelector(`${stageSel}[data-state="ready"]`, { timeout: 30000 }).then(() => true, () => false);
  check('l', 'a tap on the lab root opens ITS MAIN (a proxy session, not the slug "main") with her figure ready in the header', onSess && !/^\/session\/main(\/|$)/.test(pathOf(p)) && ready, `${pathOf(p)} ready ${ready}`);
  await dismissAll(p);
  await p.waitForTimeout(1500);
  check('l', 'her theme is on that MAIN page (the lab root\'s own skin)', (await htmlVar(p, '--oz-rule')) === 'dotted' && (await htmlVar(p, '--oz-bg')) === '#0d1b2a', `${await htmlVar(p, '--oz-rule')} ${await htmlVar(p, '--oz-bg')}`);
  const hello = await p.evaluate(() => window.__echoes.find((e) => e.kind === 'hello'));
  check('l', 'her stage is told hello slot "home" at the figure\'s size', hello && hello.slot === 'home' && hello.w === 96, JSON.stringify(hello));
  check('l', 'the sessions icon is in that MAIN\'s header and leads to the lab root\'s own list', (await p.getByTestId('sessions-key-header').getAttribute('href')) === '/roots/lab', await p.getByTestId('sessions-key-header').getAttribute('href'));
  // rev 3.1 (P1/P5): another root's MAIN names its root; the name is a link to THAT root's settings page at #main, whose last block is that MAIN's
  // own settings (its proxy main-lab); the old /session/main-lab/settings address replaces itself with that page; a write lands on lab
  {
    const slugL = pathOf(p).replace(/^\/session\//, '');
    const nl = await p.evaluate(() => { const a = document.querySelector('header.oz-head a[aria-label="session settings"]'); return a ? { href: a.getAttribute('href'), text: a.textContent.trim() } : null; });
    check('l', '(r7) the lab MAIN\'s header says "lab" (not its slug) and is a link to lab\'s settings page at #main', !!nl && nl.text === 'lab' && nl.href === '/roots/lab/settings#main', JSON.stringify({ nl, slugL }));
    await p.getByRole('link', { name: 'session settings', exact: true }).click();
    await p.waitForSelector('[data-testid="main-block"] h2', { timeout: 30000 }).catch(() => {});
    await p.waitForTimeout(2500);
    const at = await p.evaluate(() => { const e = document.querySelector('[data-testid="main-block"]'); const r = e?.getBoundingClientRect(); return { path: location.pathname, hash: location.hash, slug: e?.getAttribute('data-main-slug'), top: r ? Math.round(r.top) : null, h: innerHeight, y: Math.round(scrollY) }; });
    check('l', '(r7) a tap on it opens /roots/lab/settings#main with lab\'s MAIN block (its proxy) in view', at.path === '/roots/lab/settings' && at.hash === '#main' && at.slug === slugL && at.top != null && at.top >= -4 && at.top < at.h - 80 && at.y > 50, JSON.stringify({ at, slugL }));
    // a write in that block lands on THAT root: the steps cap of lab's MAIN, read back from lab's own brain
    const labMain = JSON.parse(fs.readFileSync(path.join(RIG, 'lab/main.json'), 'utf8')).id;
    const stepsOf = async (base, id, h = {}) => (await j(`${base}/session/${id}`, { headers: h }))?.steps ?? null;
    const before = await stepsOf(LAB, labMain, { 'x-ygg-door': LAB_TOK });
    await p.locator('[data-testid="steps-block"] button', { hasText: /^200$/ }).first().click();
    let got = null;
    for (let i = 0; i < 20 && got !== 200; i++) { await sleep(500); got = await stepsOf(LAB, labMain, { 'x-ygg-door': LAB_TOK }); }
    const homeSteps = await stepsOf(BRAIN, SID);
    check('l', '(r7) a write in lab\'s MAIN block (steps 200) lands on lab\'s own brain, not home\'s MAIN', got === 200 && homeSteps !== 200, JSON.stringify({ before, got, homeSteps }));
    await p.locator('[data-testid="steps-block"] button', { hasText: /default/ }).first().click().catch(() => {});
    const q = await p.context().newPage();
    await q.goto(`${APP}/session/${slugL}/settings`, { waitUntil: 'domcontentloaded' });
    await urlIs(q, /^\/roots\/lab\/settings\/?$/);
    await q.waitForSelector('[data-testid="main-block"]', { timeout: 30000 }).catch(() => {});
    check('l', '(r7) /session/main-lab/settings replaces itself with /roots/lab/settings#main', q.url().endsWith('/roots/lab/settings#main'), q.url());
    await q.close();
    await p.goBack(); // back to lab's MAIN
    await p.waitForSelector('[data-testid="sessions-key-header"]', { timeout: 30000 });
    await dismissAll(p);
    await p.waitForTimeout(1500);
  }
  await p.getByTestId('sessions-key-header').click();
  const onList = await urlIs(p, /^\/roots\/lab\/?$/);
  await p.waitForTimeout(2500);
  check('l', 'the lab root\'s list wears her theme (every page of the root) and has no main stage', onList && (await p.locator('[data-testid="skin-main"]').count()) === 0 && (await htmlVar(p, '--oz-rule')) === 'dotted' && (await htmlVar(p, '--oz-bg')) === '#0d1b2a', pathOf(p));
  // the MAIN bar of that list steps back to MAIN (it is the entry before) — no second MAIN is pushed
  const len0 = await p.evaluate(() => history.length);
  await p.locator('[data-testid="root-main"] .oz-roots-hit').click();
  const back = await urlIs(p, /^\/session\//);
  const len1 = await p.evaluate(() => history.length);
  check('l', 'the lab list\'s MAIN bar goes back to its MAIN (no second entry)', back && len1 === len0, `${pathOf(p)} history ${len0}→${len1}`);
  await p.goBack();
  check('l', 'and the next back is the root list', await urlIs(p, /^\/roots\/?$/), pathOf(p));
  // the control: home wears nothing, so home's MAIN has no stage — a skin is per root
  const q = await c.newPage();
  await openMain(q);
  await q.waitForTimeout(3000);
  check('l', 'control: home\'s MAIN (no skin on home) shows no stage and none of her theme', (await q.locator('[data-testid="skin-main"]').count()) === 0 && (await htmlVar(q, '--oz-bg')) === '');
  await c.close();
  await setLab(null);

  // the REAL Vanta on the other computer: its root wears her, home does not; the tap opens that root's MAIN with her page
  const real = await ensureReal(b, 'l');
  const labHeld = await heldSkins(`${LAB}`);
  check('l', 'the lab brain holds no pack at all: what it wears comes from the home brain', labHeld.length === 0, JSON.stringify(labHeld).slice(0, 160));
  const rl = await j(`${APP}/api/roots/lab/skin`, { method: 'PUT', body: JSON.stringify({ id: real.vanta.id, sha256: real.vanta.sha, look: real.vanta.m.looks[0], theme: real.vanta.m.default || null }) });
  check('l', 'the lab root wears the real Vanta', !rl.error && rl.skin?.id === 'vanta', JSON.stringify(rl).slice(0, 140));
  const c2 = await phone(b);
  await c2.addInitScript(() => localStorage.setItem('bifrost-door', 'v2'));
  const p2 = await c2.newPage();
  await p2.goto(`${APP}/roots`, { waitUntil: 'domcontentloaded' });
  await p2.waitForSelector('[data-testid="root-row"][data-root="lab"]', { timeout: 30000 });
  await p2.waitForTimeout(2500);
  const rows2 = (await p2.locator('[data-testid="root-row"]').allInnerTexts()).map((t) => t.replace(/\n/g, ' | '));
  const tiles2 = await p2.evaluate(() => [...document.querySelectorAll('[data-testid="root-row"]')].map((r) => ({ root: r.getAttribute('data-root'), ui: r.getAttribute('data-tile-ui') })));
  check('l', 'root list: the lab tile is an edge bar (Vanta 1.3.1 ui edge, no image), the home tile (no skin) stays plain', tiles2.find((t) => t.root === 'lab')?.ui === 'edge' && tiles2.filter((t) => t.root !== 'lab').every((t) => !t.ui || t.ui === 'plain') && (await p2.locator('.oz-roots iframe, .oz-roots img, .oz-roots canvas').count()) === 0, JSON.stringify(tiles2) + JSON.stringify(rows2));
  await p2.locator('[data-testid="root-row"][data-root="lab"]').click();
  const on2 = await urlIs(p2, /^\/session\//);
  const ready2 = await p2.waitForSelector('[data-testid="skin-main"][data-state="ready"]', { timeout: 60000 }).then(() => true, () => false);
  check('l', 'a tap on the lab root opens ITS MAIN with the real Vanta ready and sealed', on2 && !/^\/session\/main(\/|$)/.test(pathOf(p2)) && ready2 && (await sealOf(p2, '[data-testid="skin-main"]')).ok, `${pathOf(p2)} ready ${ready2}`);
  await dismissAll(p2);
  await p2.waitForTimeout(1500);
  check('l', 'her theme is on that MAIN page and its sessions key leads to the lab root\'s own list', (await htmlVar(p2, '--oz-bg')) !== '' && (await p2.getByTestId('sessions-key-header').getAttribute('href')) === '/roots/lab', `${await htmlVar(p2, '--oz-bg')} ${await p2.getByTestId('sessions-key-header').getAttribute('href')}`);
  await c2.close();
  await setLab(null);
}

// ───────────────────────── m · the feeling track over one long reply ─────────────────────────
// The rig's speech door speaks at 4 × real time by default (it keeps the other groups short). Here it speaks at 1 ×: a reply of
// three sentences takes seconds to say, so the frame can be seen to receive happy → proud → curious IN ORDER, one after the
// other on the audio clock, not all at once. Nothing but enums and numbers may cross.
async function groupM(b) {
  await setSkin('echomain', 'one');
  await j(`${DOOR}/mode`, { method: 'POST', body: JSON.stringify({ speed: Number(process.env.M_SPEED || 1) }) });
  try {
    const ctx = await phone(b);
    await ctx.addInitScript(echoInit);
    const page = await ctx.newPage();
    await openMain(page);
    await page.waitForSelector(`${mainSel}[data-state="ready"]`, { timeout: 30000 }).catch(() => {});
    await dismissAll(page);
    await send(page, `reply b64: ${Buffer.from(REPLY).toString('base64')}`);
    await page.getByTestId('listen-chip').last().waitFor({ timeout: 25000 });
    await page.waitForTimeout(800);
    const tClick = await page.evaluate(() => performance.now());
    await page.getByTestId('listen-chip').last().click();
    // one reply: wait until the frame has heard the last feeling (or 60 s), then until the voice ends
    await page.waitForFunction(() => window.__echoes.some((e) => e.kind === 'mood' && e.emo === 'curious'), null, { timeout: 60000, polling: 100 }).catch(() => {});
    const got = await page.evaluate(() => window.__echoes.map((e, i) => ({ e, t: window.__echoT[i] })).filter((x) => x.e.kind === 'mood'));
    const seq = [];
    for (const { e, t } of got) if (e.emo && seq[seq.length - 1]?.emo !== e.emo) seq.push({ emo: e.emo, t: t - tClick });
    check('m', 'the frame hears the feelings of ONE reply in the order they were said: happy → proud → curious', seq.map((x) => x.emo).join() === 'happy,proud,curious', JSON.stringify(seq.map((x) => [x.emo, Math.round(x.t)])));
    const gaps = seq.slice(1).map((x, i) => x.t - seq[i].t);
    check('m', 'and on the audio clock, not all at once: each next feeling comes ≥ 1.5 s after the last (the voice is saying a sentence)', gaps.length === 2 && gaps.every((g) => g >= 1500), JSON.stringify(gaps.map(Math.round)));
    const ENUM = ['calm', 'curious', 'focused', 'determined', 'frustrated', 'proud', 'happy'];
    const clean = got.every(({ e }) => {
      const keys = Object.keys(e).every((k) => ['ygg', 'kind', 'emo', 'stance', 'weights', 'face'].includes(k)); // face: contract 1.1, the feeling as one plain word
      const emo = e.emo === null || ENUM.includes(e.emo);
      const stance = e.stance === null || e.stance === undefined || typeof e.stance === 'string' && /^[a-z-]{1,20}$/.test(e.stance);
      const w = e.weights === undefined || e.weights === null || (typeof e.weights === 'object' && Object.values(e.weights).every((v) => typeof v === 'number' && Number.isFinite(v)));
      const face = e.face === null || e.face === undefined || (typeof e.face === 'string' && /^[a-z][a-z-]{0,23}$/.test(e.face));
      return keys && emo && stance && w && face;
    });
    const leaked = got.some(({ e }) => /voice path|shipped|skin on the phone/i.test(JSON.stringify(e)));
    check('m', 'nothing but enums, numbers and one plain feeling word crossed (keys ygg/kind/emo/stance/weights/face; emo in the enum, weights numbers, none of the reply\'s words)', got.length >= 3 && clean && !leaked, JSON.stringify({ n: got.length, first: got[0]?.e }));
    await page.getByRole('button', { name: 'stop speaking' }).click({ timeout: 3000 }).catch(() => {});
    await ctx.close();
  } finally {
    await j(`${DOOR}/mode`, { method: 'POST', body: JSON.stringify({ speed: 4 }) });
  }
}


// ───────────────────────── n · the host's level loop costs nothing while nothing moves ─────────────────────────
// The host writes levels from a loop; a main-thread frame every 16 ms makes Blink restyle every element with a running CSS animation.
// So the loop exists only while the mouth, the mic or a caption line can move (stage-cost.ts levelLoopOn), on a visible, uncovered stage,
// at 25 Hz. The page counts its ticks under ?skin-debug (window.__ozTicks). Nothing scheduled at all: 0 ticks in idle and in working.
async function loopArm(b, label, wear, { drawn, covers = false }) {
  const chk = (name, ok, detail = '') => check('n', `[${label}] ${name}`, ok, detail);
  await wear();
  const ctx = await phone(b);
  await ctx.addInitScript(echoInit);
  const page = await ctx.newPage();
  await openMain(page, '?skin-debug=1');
  await page.waitForSelector(drawn ? `${stageSel}[data-state="ready"]` : `${mainSel}[data-state="ready"]`, { timeout: 60000 }).catch(() => {});
  await dismissAll(page);
  const ticks = () => page.evaluate(() => window.__ozTicks ?? 0);
  const over = async (ms) => { const a = await ticks(); await page.waitForTimeout(ms); return (await ticks()) - a; };
  const lipV = () => page.evaluate(([sel]) => { const d = document.querySelector(sel + ' iframe')?.contentDocument; if (!d) return null; return (d.querySelector('[data-levels]') ?? d.documentElement).style.getPropertyValue('--v'); }, [stageSel]);
  await page.waitForTimeout(1500);
  chk('idle: 0 host ticks in 3 s (no loop is scheduled)', (await over(3000)) === 0, `${await ticks()} in all`);
  await send(page, 'sleep 9 reply with exactly: ok');
  await page.waitForTimeout(1500);
  chk('working: 0 host ticks in 3 s', (await over(3000)) === 0);
  await page.getByText('ok', { exact: true }).last().waitFor({ timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(4500); // done, then idle
  chk('after the turn (done, idle): 0 host ticks in 3 s', (await over(3000)) === 0);
  await send(page, `reply b64: ${Buffer.from(REPLY).toString('base64')}`);
  await page.getByTestId('listen-chip').last().waitFor({ timeout: 25000 });
  await page.waitForTimeout(800);
  await page.getByTestId('listen-chip').last().click();
  await page.getByRole('button', { name: 'stop speaking' }).waitFor({ timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(1200);
  const n = await over(3000);
  chk('speaking: about 25 host ticks a second (the 40 ms timer, not a frame loop)', n >= 55 && n <= 95, `${n} in 3 s`);
  if (drawn) {
    const vs = [];
    for (let k = 0; k < 20; k++) { vs.push(await lipV()); await page.waitForTimeout(120); }
    chk('speaking: the mouth still moves (--v written, quantised)', vs.some((v) => Number(v) > 0), vs.join(' '));
  }
  if (drawn) {
    // hidden document: the loop stops, and comes back with it
    await page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')); });
    await page.waitForTimeout(300);
    chk('document hidden while speaking: 0 host ticks in 2 s', (await over(2000)) === 0);
    await page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => false }); document.dispatchEvent(new Event('visibilitychange')); });
    chk('visible again: the loop is back (about 25 a second)', (await over(2000)) >= 30);
  }
  if (covers) {
    // a second reply, so that the sheet opens and closes well inside one spoken reply
    await page.getByRole('button', { name: 'stop speaking' }).click({ timeout: 3000 }).catch(() => {});
    await page.getByRole('button', { name: 'stop speaking' }).waitFor({ state: 'detached', timeout: 20000 }).catch(() => {});
    await page.waitForTimeout(1500);
    await send(page, `reply b64: ${Buffer.from(REPLY).toString('base64')}`);
    await page.getByTestId('listen-chip').last().waitFor({ timeout: 25000 });
    await page.waitForTimeout(800);
    await page.getByTestId('listen-chip').last().click();
    await page.getByRole('button', { name: 'stop speaking' }).waitFor({ timeout: 30000 }).catch(() => {});
    await page.waitForTimeout(800);
    const dbg = async (w) => console.log('  ', w, 'pose', await page.evaluate(() => window.__echoes.filter((e) => e.kind === 'snap').slice(-1)[0]?.pose), 'btn', await page.getByRole('button', { name: 'stop speaking' }).count());
    await dbg('before sheet');
    // REAL taps (a finger on the key's place). Outside hands-free the page stays whole (owner 12-26): the header's keys act at the first tap
    // (the tap that only brings the UI back: groups f and i, in hands-free)
    const speaking = () => page.getByRole('button', { name: 'stop speaking' }).count();
    chk('outside hands-free the UI does not step back while the reply is spoken', (await opacityOf(page, '.oz-head')) === 1 && (await speaking()) === 1);
    const bb = await page.getByTestId('more-key').boundingBox();
    await page.mouse.click(bb.x + bb.width / 2, bb.y + bb.height / 2);
    await BAR(page).waitFor({ timeout: 5000 });
    const ci = await page.getByTestId('ctx-key').boundingBox();
    await page.mouse.click(ci.x + ci.width / 2, ci.y + ci.height / 2);
    await page.getByTestId('ctx-sheet').waitFor({ timeout: 10000 });
    await page.waitForTimeout(300);
    chk('one real tap opens ⋮, the next its context item: the sheet, and the voice is NOT ended', (await speaking()) === 1, `speaking ${await speaking()}`);
    await dbg('sheet open');
    chk('a sheet covers the stage while speaking: 0 host ticks in 2 s', (await over(2000)) === 0);
    await page.getByTestId('ctx-close').click();
    const still = await page.getByRole('button', { name: 'stop speaking' }).count();
    const back = await over(2000);
    chk('the sheet closed: the loop is back (about 25 a second)', back >= 30, `${back} in 2 s, still speaking ${still}`);
  }
  // the reply ends: the loop stops within a tick, the mouth is shut (zero levels written once), and nothing runs after
  await page.getByRole('button', { name: 'stop speaking' }).waitFor({ state: 'detached', timeout: 60000 }).catch(() => {});
  await page.waitForTimeout(250);
  const after = await over(3000);
  chk('the reply ended: at most one more tick, then 0 for 3 s', after <= 1, `${after}`);
  if (drawn) chk('and the mouth is shut: --v is 0, not frozen mid-word', Number(await lipV()) === 0, `--v ${await lipV()}`);
  await ctx.close();
}

async function groupN(b) {
  await setSkin('duo', 'alpha');
  if (!process.env.ONLY_ARM || process.env.ONLY_ARM === 'duo') await loopArm(b, 'drawn: duo', async () => {}, { drawn: true });
  const real = await ensureReal(b, 'n');
  if (!process.env.ONLY_ARM || process.env.ONLY_ARM === 'mochi') await loopArm(b, 'real Mochi', () => setReal('blob', real.blob.m.looks[0], real.blob.m.default || null), { drawn: true });
  await loopArm(b, 'live main: echomain', () => setSkin('echomain', 'one'), { drawn: false, covers: true });
  // flag off: no stage, no loop at all — even while a reply is spoken
  await setSkin('duo', 'alpha');
  const ctx = await phone(b);
  const page = await ctx.newPage();
  await openMain(page, '?skin=off&skin-debug=1');
  await send(page, `reply b64: ${Buffer.from(REPLY).toString('base64')}`);
  await page.getByTestId('listen-chip').last().waitFor({ timeout: 25000 });
  await page.getByTestId('listen-chip').last().click();
  await page.getByRole('button', { name: 'stop speaking' }).waitFor({ timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(3000);
  check('n', 'flag off (?skin=off): no loop at all while a reply is spoken (the counter was never made)', (await page.evaluate(() => window.__ozTicks)) === undefined && (await page.locator('[data-testid="skin-stage"], [data-testid="skin-main"]').count()) === 0);
  await page.getByRole('button', { name: 'stop speaking' }).click({ timeout: 3000 }).catch(() => {});
  await ctx.close();
  await setSkin(null);
}

// ───────────────────────── r · the REAL packs, installed by registry line from the local skin repos ─────────────────────────
// The rig's brain is pointed at bare clones of the local repos (YGG_SKIN_GIT_BASE, rig.sh): a pasted line {id, repo, commit, sha256}
// installs exactly as the owner's would. blob (Mochi, flow list) and vanta (live, flow main), by commit: REAL_BLOB / REAL_VANTA.
async function groupR(b) {
  await setSkin(null);
  const lines = await ensureReal(b, 'r');
  const urlIs = (p, re) => p.waitForFunction((src) => new RegExp(src).test(location.pathname), re.source, { timeout: 20000 }).then(() => true, () => false);
  const htmlVar = (p, v) => p.evaluate((k) => document.documentElement.style.getPropertyValue(k), v);
  const c0 = await phone(b);
  const page = await c0.newPage();
  await page.goto(`${APP}/roots/${ROOT}/settings`, { waitUntil: 'domcontentloaded' });
  await page.locator('[data-testid="skin-item"][data-skin="blob"]').last().waitFor({ timeout: 20000 });
  const look = await page.locator('[data-testid="skin-item"][data-skin="blob"]').last().innerText();
  check('r', 'the look page lists Mochi by its name and kind', /Mochi/.test(look) && /drawn/i.test(look), look.replace(/\n/g, ' | ').slice(0, 120));
  await c0.close();

  // Mochi, the real pack: the list wears mochi-day, one figure in MAIN's bar, none on a row; and the stage is up
  const mk = async (title, agent) => (await j(`${APP}/api/session`, { method: 'POST', body: JSON.stringify({ name: title, agent }) })).id;
  const ids = [await mk('real one', 'build'), await mk('real two', 'fix')];
  try {
    const r1 = await setReal('blob', 'mochi', 'mochi-day');
    check('r', 'the root wears blob / mochi / mochi-day', !r1.error && r1.skin?.id === 'blob', JSON.stringify(r1).slice(0, 120));
    const c1 = await phone(b);
    await c1.addInitScript(() => localStorage.setItem('bifrost-door', 'v2'));
    const p1 = await c1.newPage();
    await p1.goto(`${APP}/roots`, { waitUntil: 'domcontentloaded' });
    await p1.waitForSelector('[data-testid="root-row"]', { timeout: 30000 });
    await p1.waitForSelector('[data-testid="root-row"][data-tile-ui="soft"] [data-testid="skin-home"][data-state="ready"]', { timeout: 40000 }).catch(() => {});
    await p1.waitForTimeout(1000);
    const row = (await p1.locator('[data-testid="root-row"]').first().innerText()).replace(/\n/g, ' | ');
    const t1 = await p1.evaluate(() => ({ soft: document.querySelectorAll('[data-testid="root-row"][data-tile-ui="soft"]').length, faces: document.querySelectorAll('[data-testid="root-row"] [data-testid="skin-home"]').length, bar: document.querySelectorAll('.oz-roots [data-testid="skin-home"]').length }));
    check('r', 'Mochi (real 1.3.0, ui soft): the home root\'s tile is a soft tile with her home-slot face (one), no skin word, and the page wears her theme', t1.soft >= 1 && t1.faces === 1 && t1.bar === 0 && !row.includes('skin blob') && (await htmlVar(p1, '--oz-bg')) !== '', JSON.stringify(t1) + ' ' + row);
    // her picture on the tile: the blue of her body is there (the live defect: the stage was "ready" and nothing was painted)
    const face = p1.locator('[data-testid="root-row"][data-tile-ui="soft"] [data-testid="skin-home"]').first();
    const blue = await p1.evaluate(async (b64) => {
      const im = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
      const x = new OffscreenCanvas(im.width, im.height).getContext('2d');
      x.drawImage(im, 0, 0);
      const d = x.getImageData(0, 0, im.width, im.height).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i + 2] > 200 && d[i + 2] - d[i] > 60) n++;
      return n / (d.length / 4);
    }, (await face.screenshot()).toString('base64')).catch((e) => String(e).slice(0, 200));
    check('r', 'Mochi is painted on the root tile: her blue fills a good part of the face', typeof blue === 'number' && blue > 0.15, `${typeof blue === 'number' ? Math.round(blue * 100) + ' %' : blue}`);
    await p1.locator('[data-testid="root-row"]').first().click();
    await urlIs(p1, /^\/session\/main/);
    await p1.waitForSelector('textarea', { timeout: 30000 });
    await p1.waitForTimeout(1500);
    await p1.getByTestId('sessions-key-header').click();
    await urlIs(p1, new RegExp(`^/${ROOT}/?$`));
    // owner 12-26: the MAIN bar is on her list, with her face at its right end; no face on a row
    const up = await p1.waitForSelector('.oz-r1 .t', { timeout: 40000 }).then(() => true, () => false);
    await p1.waitForTimeout(2500);
    const info = await p1.evaluate(() => ({ bg: document.documentElement.style.getPropertyValue('--oz-bg'), home: document.querySelectorAll('[data-testid="skin-home"]').length, rows: Array.from(document.querySelectorAll('.oz-r1 .t')).filter((t) => !t.closest('.oz-roots')).map((t) => t.innerText.trim()), roles: document.querySelectorAll('.oz-r1 [data-testid="role-tag"]').length, set: document.documentElement.getAttribute('data-ui'), back: document.querySelectorAll('[data-testid="list-back"] [data-testid="skin-home"]').length, inRows: Array.from(document.querySelectorAll('.oz-r1')).filter((r) => !r.closest('.oz-roots')).reduce((n, r) => n + r.querySelectorAll('[data-testid^="skin-"], iframe, img, canvas').length, 0) }));
    check('r', 'Mochi (real, soft): the list has no back pill, one face (in the MAIN bar), mochi-day is worn, every row has its role chip, no figure on a row', up && info.set === 'soft' && info.home === 1 && info.back === 0 && info.bg !== '' && info.inRows === 0 && info.rows.length >= 2 && info.roles === info.rows.length, JSON.stringify(info));
    // MAIN with her real home stage in the header, nothing above the chat
    await p1.goto(`${APP}/session/main`, { waitUntil: 'domcontentloaded' });
    await p1.waitForSelector('textarea', { timeout: 30000 });
    const stage = await p1.waitForSelector(`${stageSel}[data-state="ready"]`, { timeout: 40000 }).then(() => true, () => false);
    const bx = await p1.locator(stageSel).boundingBox().catch(() => null);
    check('r', 'Mochi (real) on MAIN: her figure is ready at the right of the text, 128 px wide, the only stage on the page', stage && inText(bx, 'drawn') && (await p1.locator('.oz-skin-stage').count()) === 1, JSON.stringify(bx));
    check('r', 'Mochi (real) on MAIN: the page wears the soft set (data-ui="soft")', (await p1.evaluate(() => document.documentElement.getAttribute('data-ui'))) === 'soft');
    // (l7) Mochi 1.3: no theme chosen → her own default mochi-day tokens (bg #ffeaf0), nothing of well-day left
    const MR = process.env.E2E_MOCHI_RED || ''; // bg | chip: test-side reds (the page keeps the old well-day bg / no chip is on)
    if (MR) await p1.addInitScript((m) => { setInterval(() => { if (m === 'bg') document.documentElement.style.setProperty('--oz-bg', '#fdf5ea'); if (m === 'chip') document.querySelectorAll('[data-testid="skin-theme"][aria-pressed="true"]').forEach((e) => e.setAttribute('aria-pressed', 'false')); }, 50); }, MR);
    const l7set = await setReal('blob', 'mochi', null);
    await p1.goto(`${APP}/session/main`, { waitUntil: 'domcontentloaded' });
    await p1.waitForSelector('textarea', { timeout: 30000 });
    await p1.waitForFunction(() => document.documentElement.style.getPropertyValue('--oz-bg') !== '', null, { timeout: 20000 }).catch(() => {});
    await p1.waitForTimeout(1200);
    const l7 = await p1.evaluate(() => ({ style: document.documentElement.style.getPropertyValue('--oz-bg').trim().toLowerCase(), computed: getComputedStyle(document.documentElement).getPropertyValue('--oz-bg').trim().toLowerCase() }));
    check('r', '(l7) Mochi 1.3 with no theme chosen paints her default mochi-day: --oz-bg #ffeaf0 on <html>', !l7set.error && l7.style === '#ffeaf0' && l7.computed === '#ffeaf0', JSON.stringify({ l7, stored: l7set.skin?.theme ?? null }));
    // (l8) a root that still stores the old well-day on Mochi 1.3 wears mochi-day, and that chip is on. The brain refuses to STORE
    //      an unknown theme (400), so the stale word reaches the phone as an older save would: in the tree answer.
    const treeRe8 = /\/api\/roots(\?.*)?$/;
    await setReal('blob', 'mochi', 'mochi-day');
    await p1.route(treeRe8, async (rt) => {
      const resp = await rt.fetch();
      const t = await resp.json().catch(() => null);
      if (t?.home?.skin && typeof t.home.skin === 'object') t.home.skin.theme = 'well-day';
      await rt.fulfill({ response: resp, json: t });
    });
    const refused = await j(`${APP}/api/roots/${ROOT}/skin`, { method: 'PUT', body: JSON.stringify({ id: (await realPacks()).blob.id, sha256: (await realPacks()).blob.sha, look: 'mochi', theme: 'well-day' }) });
    await p1.goto(`${APP}/roots/${ROOT}/settings`, { waitUntil: 'domcontentloaded' });
    await p1.waitForSelector('[data-testid="skin-theme"][data-skin="blob"]', { timeout: 30000 });
    await p1.waitForTimeout(2500);
    const l8r = await p1.evaluate(() => ({ on: [...document.querySelectorAll('[data-testid="skin-theme"][data-skin="blob"]')].filter((e) => e.getAttribute('aria-pressed') === 'true').map((e) => e.dataset.themeId), all: [...document.querySelectorAll('[data-testid="skin-theme"][data-skin="blob"]')].map((e) => e.dataset.themeId), bg: document.documentElement.style.getPropertyValue('--oz-bg').trim().toLowerCase() }));
    check('r', '(l8) a root storing well-day on Mochi 1.3 (a lost id) wears rule (a): on a light phone mochi-day paints #ffeaf0, and the card on is "as the phone" (exactly one), no well-day card', l8r.on.length === 1 && l8r.on[0] === 'as-the-phone' && l8r.bg === '#ffeaf0' && !l8r.all.includes('well-day'), JSON.stringify({ l8r, brainWouldStoreIt: refused.error ? 'refused' : 'stored' }));
    await p1.unroute(treeRe8);
    await c1.close();

    // Vanta, the real pack: root tap → MAIN with her page; sessions → the plain list; back, back
    const r2 = await setReal('vanta', lines.vanta.m.looks[0], lines.vanta.m.default || null);
    check('r', 'the root wears vanta (live, flow main)', !r2.error && r2.skin?.id === 'vanta', JSON.stringify(r2).slice(0, 140));
    const c2 = await phone(b, { permissions: ['microphone'] });
    await c2.addInitScript(() => {
      localStorage.setItem('bifrost-door', 'v2');
      localStorage.setItem('bifrost-first-turn', '1'); // this phone has talked once: a tap on the mic is hands-free (a new phone's first tap teaches the hold)
    });
    await c2.addInitScript(echoInit);
    await c2.addInitScript(speakHook);
    const p2 = await c2.newPage();
    await p2.goto(`${APP}/roots`, { waitUntil: 'domcontentloaded' });
    await p2.waitForSelector('[data-testid="root-row"]', { timeout: 30000 });
    await p2.waitForSelector('[data-testid="root-row"][data-tile-ui="edge"]', { timeout: 40000 }).catch(() => {});
    await p2.waitForTimeout(1000);
    const row2 = (await p2.locator('[data-testid="root-row"]').first().innerText()).replace(/\n/g, ' | ');
    const t2 = await p2.evaluate(() => ({ edge: document.querySelectorAll('[data-testid="root-row"][data-tile-ui="edge"]').length, set: document.documentElement.getAttribute('data-ui') }));
    check('r', 'Vanta (real 1.3.1, ui edge): the home root\'s tile is an edge bar, the page is the edge set in her colours, NO image/frame/canvas anywhere in the list', t2.edge >= 1 && t2.set === 'edge' && (await p2.locator('iframe, img, canvas').count()) === 0 && (await htmlVar(p2, '--oz-bg')) !== '', JSON.stringify(t2) + ' ' + row2);
    await p2.locator('[data-testid="root-row"]').first().click();
    const onMain = await urlIs(p2, /^\/session\/main/);
    const t0 = Date.now();
    const ready = await p2.waitForSelector('[data-testid="skin-main"][data-state="ready"]', { timeout: 60000 }).then(() => true, () => false);
    const tReady = Date.now() - t0;
    const hello = await p2.evaluate(() => window.__echoes && 0).catch(() => 0);
    await dismissAll(p2);
    await p2.waitForTimeout(1500);
    check('r', 'Vanta (real): a root tap opens MAIN and her stage is ready', onMain && ready, `ready ${ready} after ${tReady} ms`);
    const theme = await p2.evaluate(() => ({ bg: document.documentElement.style.getPropertyValue('--oz-bg'), scheme: document.documentElement.style.colorScheme }));
    check('r', 'Vanta (real): her theme is on MAIN\'s page', theme.bg !== '', JSON.stringify(theme));
    check('r', 'Vanta (real) on MAIN: the page wears the edge set (data-ui="edge")', (await p2.evaluate(() => document.documentElement.getAttribute('data-ui'))) === 'edge');
    const fr = await sealOf(p2, '[data-testid="skin-main"]');
    check('r', 'Vanta (real): the frame is sealed (sandbox allow-scripts only, no same-origin, framed for its own file only)', fr.ok, JSON.stringify(fr));
    // does the host keep her? (headless Chromium renders in software: the 15 fps rule may drop her — measured, reported)
    await p2.waitForTimeout(14000);
    const kept = (await p2.locator('[data-testid="skin-main"]').count()) === 1;
    const diag = await p2.evaluate(() => (localStorage.getItem('oz-diag') || '').match(/[^"]*stage[^"]*/g)?.slice(-3).join(' // ') || '');
    console.log(`  vanta ${lines.vanta.m.version} after 14 s in headless: ${kept ? 'still worn' : 'dropped by the host'} · ${diag.slice(0, 220)}`);
    if (kept) {
      check('r', 'Vanta (real): hands-free on', await goFree(p2));
      // the main-slot rules on the REAL pack (the f-group checks, without an echo stage): geometry, covered → hidden, the line and its card
      const mr = await p2.evaluate(() => { const r = document.querySelector('[data-testid="skin-main"]').getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; });
      check('r', 'Vanta (real): the main layer is fixed, full width, 100lvh (360 × 640) at the top', mr.x === 0 && mr.y === 0 && mr.w === 360 && mr.h === 640, JSON.stringify(mr));
      const vis = () => p2.evaluate(() => getComputedStyle(document.querySelector('[data-testid="skin-main"]')).visibility);
      const v0 = await vis();
      await clickMore(p2, 'ctx-key');
      await p2.getByTestId('ctx-sheet').waitFor({ timeout: 10000 });
      const v1 = await vis();
      await p2.getByTestId('ctx-close').click();
      await p2.waitForTimeout(500);
      const v2 = await vis();
      check('r', 'Vanta (real): a sheet covers MAIN → the layer is visibility:hidden (her frame stops rendering), visible again when it closes', v0 === 'visible' && v1 === 'hidden' && v2 === 'visible', `${v0} → ${v1} → ${v2}`);
      await p2.evaluate((t) => window.__ozSpeak(t), '[mood:happy] The real Vanta hears this reply while the messages are away. She says a second sentence too, so that it lasts.');
      const rec = await p2.waitForSelector('[data-testid="free-line"][data-say="reply"]', { timeout: 20000 }).then(() => true, () => false);
      const rb = await p2.evaluate(FREEB);
      check('r', 'Vanta (real): while a reply is spoken she has the page, its sentence is the line, the footer has only ■ and the bars', rec && onlyBars(rb) && rb.deck === 0 && rb.head === 1, JSON.stringify(rb));
      await p2.getByTestId('free-line').click({ timeout: 8000 }).catch(() => {});
      check('r', 'Vanta (real): a tap on the line opens the speech card', await p2.getByRole('button', { name: 'stop speaking' }).waitFor({ timeout: 8000 }).then(() => true, () => false));
      await p2.getByRole('button', { name: 'stop speaking' }).click({ timeout: 3000 }).catch(() => {});
      // her stage drawn by the CPU starves the page: 11 to more than 20 s here on two builds alike (12-26, 9 runs); the time is in the line. On a GPU: 20 s
      const tN = Date.now();
      await p2.getByTestId('sessions-key-header').click();
      const tC = Date.now() - tN;
      const onList = await p2.waitForURL(new RegExp(`/${ROOT}/?$`), { timeout: GPU ? 20000 : 60000, waitUntil: 'commit' }).then(() => true, (e) => String(e.message).slice(0, 200));
      const tL = Date.now() - tN;
      await p2.waitForSelector('.oz-r1 .t', { timeout: 20000 }).catch(() => {});
      await p2.waitForTimeout(1500);
      const l = await p2.evaluate(() => ({ at: location.pathname, ui: document.documentElement.getAttribute('data-ui'), frames: document.querySelectorAll('iframe, img, canvas').length, bg: document.documentElement.style.getPropertyValue('--oz-bg'), rows: Array.from(document.querySelectorAll('.oz-r1 .t')).filter((t) => !t.closest('.oz-roots')).map((t) => t.innerText.trim()) }));
      check('r', 'Vanta (real): `sessions` opens the session list — no frame, her colours stay (every page of the root), every row starts with its role tag', onList === true && l.ui === 'edge' && l.frames === 0 && l.bg !== '' && l.rows.length >= 2 && l.rows.every((t) => /^\[[A-Z]{3}\]/.test(t)), JSON.stringify({ onList, click: tC, list: tL, ...l }));
      await p2.goBack();
      const m2 = await urlIs(p2, /^\/session\/main/);
      await p2.goBack();
      const rl = await urlIs(p2, /^\/roots\/?$/);
      check('r', 'Vanta (real): back, back = MAIN, root list', m2 && rl, `${m2} ${rl}`);
    } else check('r', 'Vanta (real): still worn after 14 s', false, 'dropped by the host — see the line above');
    await c2.close();
  } finally {
    await setSkin(null);
    for (const id of ids) await j(`${APP}/api/session/${id}`, { method: 'DELETE' }).catch(() => {});
  }
}

// ───────────────────────── i · hands-free under a main skin (B, owner 12-26 18:30) ─────────────────────────
// The rig has a real LiveKit server (no voice agent): hands-free connects and the dock exists. A reply is spoken through the
// app's own sim hook (window.__ozSpeak, "sim rooms have no agent"). The dock's "tap = send" calls commitFreeTurn, whose first act
// asks the room for the voice agent and, finding none, logs `tap-to-send: no voice agent …` — that line is how a send is seen
// here. The control arm is a context of its own and goes first (a room identity is one at a time, and a long-idle room on
// this rig is dropped by the app's own re-join).
async function iArm(b, label, wear) {
  await wear();
  const chk = (name, ok, detail = '', extra = null) => check('i', label ? `[${label}] ${name}` : name, ok, detail, extra);
  const hfPage = async (c) => {
    await c.addInitScript(() => localStorage.setItem('oz-mode', 'free'));
    await c.addInitScript(speakHook);
    await c.addInitScript(echoInit);
    const p = await c.newPage();
    await p.goto(`${APP}/session/main`, { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('[data-testid="free-strip"]', { timeout: 40000 }).catch(() => {});
    await p.waitForSelector('[data-testid="skin-main"][data-state="ready"]', { timeout: 30000 }).catch(() => {});
    return p;
  };
  const REPLY3 = 'This is the first sentence of a reply. Here is a second one that goes on a little longer. And a third so that it keeps playing for a while.';
  const ctx = await phone(b, { permissions: ['microphone'] });
  const page = await hfPage(ctx);
  const strip = (await page.locator('[data-testid="free-strip"]').count()) === 1;
  chk('hands-free is on (the dock strip exists, LiveKit connected)', strip);
  chk('she stays full screen in hands-free (the main stage is ready), the dock sits on an opaque card', (await page.locator('[data-testid="skin-main"]').count()) === 1 && (await page.evaluate(() => { const c = getComputedStyle(document.querySelector('.oz-dock')); return c.backgroundColor !== 'rgba(0, 0, 0, 0)' && c.backgroundColor !== 'transparent'; })));
  const sends = () => page.evaluate(() => JSON.parse(localStorage.getItem('oz-diag') || '[]').filter((e) => /tap-to-send/.test(e.msg)).length);
  const b0 = await page.evaluate(FREEB);
  chk('the footer has only ■ and the bars, the messages are away', onlyBars(b0), JSON.stringify(b0));
  await page.evaluate((t) => window.__ozSpeak(t), REPLY3);
  const spoken = await page.waitForSelector('[data-testid="free-line"][data-say="reply"]', { timeout: 20000 }).then(() => true, () => false);
  const b1 = await page.evaluate(FREEB);
  chk('a reply is spoken: its sentence is the line, no card', spoken && b1.deck === 0 && onlyBars(b1), JSON.stringify(b1));
  await page.touchscreen.tap(180, 150);
  await page.waitForTimeout(700);
  const b2 = await page.evaluate(FREEB);
  chk('a tap on her does nothing: the reply is still spoken, nothing is sent', b2.line?.say === 'reply' && b2.deck === 0 && (await sends()) === 0, JSON.stringify({ b2, sends: await sends() }));
  // the reply is said to its end (the strip's badge clears), then a tap on the bars sends: the footer works
  const ended = await page.waitForFunction(() => !document.querySelector('[data-testid="free-strip"]')?.getAttribute('data-badge'), null, { timeout: 60000, polling: 250 }).then(() => true, () => false);
  await page.waitForTimeout(500);
  const box = await page.locator('[data-testid="free-strip"]').boundingBox();
  const tapAt = Date.now();
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('oz-diag') || '[]').some((e) => /tap-to-send/.test(e.msg)), null, { timeout: 30000, polling: 250 }).catch(() => {}); // the send looks 4 s for the agent, re-arms it and looks 10 s more before it logs
  const n = await sends();
  const said = n ? '' : await page.evaluate((t) => JSON.stringify({ tapped: t, strip: { ...document.querySelector('[data-testid="free-strip"]')?.dataset }, log: JSON.parse(localStorage.getItem('oz-diag') || '[]').filter((e) => e.kind !== 'net').slice(-14) }), tapAt);
  chk('once the reply is over, one tap on the bars is a send (the app goes looking for the voice agent: tap-to-send)', ended && n >= 1, `ended ${ended}, sends ${n}, ${Date.now() - tapAt} ms ${said}`);
  await ctx.close();
  await setSkin(null);
}

async function groupI(b) {
  await iArm(b, '', () => setSkin('echomain', 'one'));
  // the same story under the real Vanta (flow main, slot main): she is the page behind the dock
  const real = await ensureReal(b, 'i');
  await iArm(b, 'real Vanta', () => setReal('vanta', real.vanta.m.looks[0], real.vanta.m.default || null));
}

// the cache never outlives a refusal (addendum 14, R): a phone kept a pack, the host no longer holds it — and the kept-pack id check
async function refusalArm(b) {
  await ensureInstalled('softgone');
  await ensureInstalled('softface');
  const shaG = packs.softgone.sha;
  const goneDir = path.join(RIG, 'data/skins', shaG);
  const parkDir = path.join(RIG, 'data/skins-parked-' + shaG.slice(0, 8));
  const sampler = () => {
    window.__ts = [];
    window.__resp = [];
    const rec = () => {
      const row = document.querySelector('[data-testid="root-row"]');
      if (row) window.__ts.push([Math.round(performance.now()), row.dataset.tileUi || 'plain']);
    };
    new MutationObserver(rec).observe(document, { subtree: true, childList: true, attributes: true });
    const tick = () => { rec(); requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
    try {
      new PerformanceObserver((l) => {
        for (const e of l.getEntries()) if (/\/skin\.json/.test(e.name)) window.__resp.push([Math.round(e.responseEnd), e.responseStatus]);
      }).observe({ type: 'resource', buffered: true });
    } catch { /* no resource timing */ }
  };
  const c = await phone(b);
  await c.addInitScript(() => localStorage.setItem('bifrost-door', 'v2'));
  await c.addInitScript(sampler);
  const settle = async (p) => { await p.waitForSelector('[data-testid="root-row"]', { timeout: 30000 }); await p.waitForTimeout(3500); };
  const states = (p) => p.evaluate(() => ({ ts: window.__ts, resp: window.__resp }));
  const cacheHas = (p, sha) => p.evaluate((x) => { const v = JSON.parse(localStorage.getItem('oz-tile-cache') || '{"m":{}}'); return !!v.m[x]; }, sha);
  try {
    // 1. the home root wears softgone; the phone loads the root list once (dressed, and it keeps the pack)
    const s1 = await setSkin('softgone', 'plain');
    check('t', 'refusal: home wears the soft fixture "softgone"', s1.skin?.id === 'softgone', JSON.stringify(s1).slice(0, 160));
    const p1 = await c.newPage();
    await p1.goto(`${APP}/roots`, { waitUntil: 'domcontentloaded' });
    await settle(p1);
    const a1 = await states(p1);
    check('t', 'refusal: first load: the tile is soft and the phone kept the pack', a1.ts.some(([, u]) => u === 'soft') && (await cacheHas(p1, shaG)), JSON.stringify(a1.ts.slice(-2)));
    await p1.close();
    // 2. the host forgets it: push 7 other packs through the host's verified-pack cache (it keeps 6), then take the pack away from the brain
    for (const n of ['duo', 'ink', 'tinylive', 'mainlive', 'echolive', 'echomain', 'flowmain', 'slowmain']) {
      await ensureInstalled(n);
      await fetch(`${APP}/api/skin/${packs[n].sha}/skin.json`).catch(() => {});
    }
    fs.renameSync(goneDir, parkDir);
    let status = 0;
    for (let i = 0; i < 10 && status !== 404; i++) { status = (await fetch(`${APP}/api/skin/${shaG}/skin.json`, { cache: 'no-store' }).catch(() => ({ status: 0 }))).status; if (status !== 404) await sleep(500); }
    check('t', 'refusal: the host now refuses the pack (404: the brain no longer holds it)', status === 404, `status ${status}`);
    // 3. the same phone loads the root list again: sampled from navigation start
    const p2 = await c.newPage();
    await p2.goto(`${APP}/roots`, { waitUntil: 'domcontentloaded' });
    await settle(p2);
    const a2 = await states(p2);
    // the page asks twice (the tile, the page's own skin): the tile can only react to its own answer, so the bound is the LAST 404
    const r404 = a2.resp.filter(([, st]) => st === 404).map(([t]) => t);
    const refusedAt = r404.length ? Math.max(...r404) : null;
    const last = a2.ts[a2.ts.length - 1];
    check('t', 'refusal: the manifest request got the 404 (the browser did not answer from its own immutable cache)', refusedAt !== null, JSON.stringify(a2.resp));
    check('t', 'refusal: the tile ends plain', last && last[1] === 'plain', JSON.stringify(a2.ts.slice(-3)));
    const late = refusedAt === null ? a2.ts : a2.ts.filter(([t]) => t > refusedAt + 150);
    check('t', 'refusal: no soft state is sampled from 150 ms after the refusal arrived (the kept pack dresses only until the host answers)', late.length > 0 && late.every(([, u]) => u === 'plain'), `refused at ${refusedAt}, states after: ${JSON.stringify([...new Set(late.map((x) => x[1]))])}`);
    const early = a2.ts.filter(([t]) => refusedAt !== null && t <= refusedAt);
    console.log(`  refusal arm: ${early.length} states before the 404 (${[...new Set(early.map((x) => x[1]))].join('/') || '—'}), 404 at ${refusedAt} ms, ${late.length} after`);
    check('t', 'refusal: the kept entry is gone from the phone', !(await cacheHas(p2, shaG)));
    await p2.close();
    // 4. and the next load starts plain: nothing kept may outlive the refusal
    const p3 = await c.newPage();
    await p3.goto(`${APP}/roots`, { waitUntil: 'domcontentloaded' });
    await settle(p3);
    const a3 = await states(p3);
    check('t', 'refusal: the next load never paints the tile soft (from navigation start)', a3.ts.length > 0 && a3.ts.every(([, u]) => u === 'plain'), JSON.stringify([...new Set(a3.ts.map((x) => x[1]))]));
    await p3.close();
  } finally {
    if (fs.existsSync(parkDir)) fs.renameSync(parkDir, goneDir);
  }
  // 5. only the pack this root's choice names: a kept manifest that says another id is not worn (until the host's own answer)
  await setSkin('softface', 'plain');
  const shaF = packs.softface.sha;
  const p4 = await c.newPage();
  await p4.goto(`${APP}/roots`, { waitUntil: 'domcontentloaded' });
  await settle(p4);
  await p4.evaluate((x) => {
    const v = JSON.parse(localStorage.getItem('oz-tile-cache'));
    const m = JSON.parse(v.m[x]);
    m.id = 'imposter';
    v.m[x] = JSON.stringify(m);
    localStorage.setItem('oz-tile-cache', JSON.stringify(v));
  }, shaF);
  await p4.close();
  const p5 = await c.newPage();
  await p5.goto(`${APP}/roots`, { waitUntil: 'domcontentloaded' });
  await settle(p5);
  const a5 = await states(p5);
  check('t', 'kept manifest of another id: the tile is not dressed from it (the first sampled state is plain)', a5.ts.length > 0 && a5.ts[0][1] === 'plain', JSON.stringify(a5.ts.slice(0, 2)));
  check('t', 'and it is dressed once the host has answered with the real pack (ends soft)', a5.ts[a5.ts.length - 1]?.[1] === 'soft', JSON.stringify(a5.ts.slice(-2)));
  await p5.close();
  await c.close();
  await setSkin(null);
}

// ───────────────────────── x · the rev 2.7 header (addendum 15) ─────────────────────────
// One header in all three sets, on MAIN and every session page: [roots] title … [artifacts] [search] [sessions icon + asks badge] [⋮]
// (addendum 22 C1). The log / context keys live behind ⋮, closed by default. Every arm per set (plain, soft, edge); the NEW arms can each go red once:
//   E2E_HEADER_RED=outside  a key (head-toggle) is drawn in the header row outside ⋮      → "closed by default" goes red
//   E2E_HEADER_RED=badge    the sessions icon's badge is dropped                           → "badge == the asks count" goes red
//   E2E_HEADER_RED=back     a back key is drawn in every header (rev 2.8 has none)         → "no back key" goes red
//   E2E_TILE_RED=wide       the root list's cells are 2:1 (not squares)                    → "(n3) every root a square tile" goes red
//   E2E_NAV_RED=replace     a tap on the sessions icon REPLACES the entry (MAIN leaves the history) → "the phone's back walks" goes red
//   E2E_HEADER_RED=roots    a tap on the roots key is misrouted to MAIN                    → "roots key → the root list" goes red
//   addendum 22:
//   E2E_HEADER_RED=order     search stands after sessions in the row                         → "left to right" goes red
//   E2E_HEADER_RED=barsearch a search key is drawn in the ⋮ bar too                          → "the bar holds log · context" goes red
//   E2E_HEADER_RED=searchdead a tap on the row's search key never reaches the app            → "search opens from row 1" goes red
//   E2E_HEADER_RED=nocaps    nothing in a header is drawn in caps                            → "(c2) a root's name in caps" goes red
//   E2E_HEADER_RED=allcaps   everything in a header is drawn in caps                         → "(c3) an ordinary title as typed" goes red
//   E2E_HEADER_RED=wide      the header's keys are 76 px wide                                → "(320)" goes red
//   E2E_HEADER_RED=notap     soft's keys lose their full-height tap area                     → "(c5) no dead space" goes red
//   E2E_HEADER_RED=mark      the sessions key marks "came from MAIN" on every page           → "(c1) the MAIN bar goes to MAIN" goes red
//   E2E_HEADER_RED=badge17   edge's sessions badge as before addendum 22 C9 (17 px)           → "(c9) … at most a quarter of the icon" goes red
const HEADER_RED = process.env.E2E_HEADER_RED || '';
const redInit = (mode) => {
  if (!mode) return;
  const tick = () => {
    if (mode === 'outside') {
      const hk = document.querySelector('[data-testid="session-head"] .oz-hk, .oz-head .oz-hk');
      if (document.querySelector('[data-testid="session-bar"]')) document.querySelectorAll('[data-red-key]').forEach((e) => e.remove());
      if (hk && !hk.querySelector('[data-red-key]') && !document.querySelector('[data-testid="session-bar"]')) {
        const k = document.createElement('button');
        k.setAttribute('data-testid', 'head-toggle');
        k.setAttribute('data-red-key', '1');
        k.textContent = 'log';
        hk.prepend(k);
      }
    }
    if (mode === 'badge') document.querySelectorAll('[data-testid="sessions-badge"]').forEach((e) => e.remove());
    if (mode === 'back') {
      const hl = document.querySelector('header.oz-head .oz-hl, header.oz-head');
      if (hl && !hl.querySelector('[data-red-back]')) {
        const k = document.createElement('button');
        k.setAttribute('data-testid', 'back-key');
        k.setAttribute('data-red-back', '1');
        k.setAttribute('aria-label', 'back');
        k.textContent = '←';
        hl.appendChild(k);
      }
    }
  };
  new MutationObserver(tick).observe(document, { childList: true, subtree: true });
  setInterval(tick, 100);
  const css = {
    order: '[data-testid="search-key"] { order: 1; } [data-testid="more-key"] { order: 2; }',
    nocaps: 'header.oz-head, header.oz-head * { text-transform: none !important; }',
    allcaps: 'header.oz-head, header.oz-head * { text-transform: uppercase !important; }',
    wide: 'header.oz-head .oz-hk > .oz-k, header.oz-head .oz-hl > .oz-k { width: 76px !important; min-width: 76px !important; }',
    notap: 'header.oz-head .oz-k::before { display: none !important; }',
    badge17: "html[data-ui='edge'] .oz-sessions-key .oz-badge { right: 1px !important; bottom: 1px !important; min-width: 17px !important; max-width: none !important; height: 17px !important; padding: 0 4px !important; font-size: 10px !important; line-height: 17px !important; }",
  }[mode];
  if (css) addEventListener('DOMContentLoaded', () => { const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st); });
  if (mode === 'barsearch') {
    setInterval(() => {
      const n = document.querySelector('nav[aria-label="session keys"]');
      if (n && !n.querySelector('[data-testid="search-key"]')) { const b = document.createElement('button'); b.type = 'button'; b.className = 'oz-k sm'; b.setAttribute('aria-label', 'search transcript'); b.setAttribute('data-testid', 'search-key'); b.innerHTML = '<svg width="15" height="15"></svg>'; n.appendChild(b); }
    }, 40);
  }
  if (mode === 'searchdead') addEventListener('click', (e) => { if (e.target instanceof Element && e.target.closest('header [data-testid="search-key"]')) (e.preventDefault(), e.stopPropagation()); }, true);
  if (mode === 'mark') addEventListener('click', (e) => { if (e.target instanceof Element && e.target.closest('[data-testid="sessions-key-header"]')) setTimeout(() => sessionStorage.setItem('oz-list-from-main', '1'), 50); }, true);
  if (mode === 'roots') {
    addEventListener(
      'click',
      (e) => {
        const t = e.target instanceof Element ? e.target.closest('[data-testid="roots-key"]') : null;
        if (!t) return;
        (e.preventDefault(), e.stopPropagation(), location.assign('/session/main'));
      },
      true
    );
  }
};
// E2E_TILE_RED=wide|cut: the root list's cells are twice as wide as tall (a tile that is not a square) → (n3) goes red
const TILE_RED = process.env.E2E_TILE_RED || '';
const tileRedInit = (mode) => {
  if (mode !== 'wide' && mode !== 'cut') return;
  addEventListener('DOMContentLoaded', () => {
    const st = document.createElement('style');
    st.textContent =
      mode === 'wide'
        ? '.oz-tiles > li { aspect-ratio: 2 / 1 !important; }'
        : // the old way a long word was dealt with: one line, clipped
          '.oz-sq .oz-tile-name, .oz-sq .oz-sq-name, .oz-sq .oz-tile-sub, .oz-sq > .oz-r2 { white-space: nowrap !important; overflow: hidden !important; overflow-wrap: normal !important; font-size: 17px !important; }';
    document.head.appendChild(st);
  });
};
// E2E_NAV_RED=replace: the sessions icon REPLACES the history entry (the way an old `router.replace` on this path would): MAIN is gone from the walk
const NAV_RED = process.env.E2E_NAV_RED || '';
const navRedInit = (mode) => {
  if (mode !== 'replace') return;
  addEventListener(
    'click',
    (e) => {
      const t = e.target instanceof Element ? e.target.closest('[data-testid="sessions-key-header"]') : null;
      if (!t) return;
      (e.preventDefault(), e.stopPropagation(), location.replace(t.getAttribute('href')));
    },
    true
  );
};

// ── rev 2.8 (ADDENDUM-16): no back key anywhere; back is the phone's; forward steps push; overlays and cold entry own history entries ──
//   E2E_TILE_RED=cut        the tiles' text is nowrap + clipped (the way a long name was once cut with an ellipsis)  → "(n3) no word cut" goes red
//   E2E_SEED_RED=double     a reload counts as a cold entry too (the page seeds its parent again on every load)    → "(n2b)" goes red
//   E2E_OVERLAY_RED=none    the overlay's history entry is never pushed (the page then leaves on back; the group aborts)  → (n2c) / the walk go red
//   E2E_OVERLAY_RED=stay    a back never reaches the app while an overlay is up                                      → "(n2c) back … closes it" goes red
//   E2E_HEADER_RED=back     (above) draws a back key in every header                                                → "(n1)" goes red everywhere
const SEED_RED = process.env.E2E_SEED_RED || '';
// E2E_BAR_RED (test-side, rev 2.9): what a broken bar would show
//   text      a visible text node is put into a bar key                      → "(b1) innerText is empty" goes red
//   dropdown  a role=menu list of text rows is put next to the bar           → "(b2) no dropdown anywhere" goes red
//   fixed     the bar is taken out of the flow (position:absolute)           → "(b3) …next sibling / not absolute" + "rail moves down" go red
//   one       the bar loses its 4th key                                      → "(b1) exactly 4 buttons" goes red
//   same      every set draws the plain bar (the set's rules are overridden) → "(b6) the bar wears <set>" + "pairwise different" go red
const BAR_RED = process.env.E2E_BAR_RED || '';
const barRedInit = (mode) => {
  if (!mode) return;
  const tick = () => {
    const bar = document.querySelector('nav[aria-label="session keys"]');
    if (mode === 'text' && bar && !bar.querySelector('[data-red]')) {
      const k = bar.querySelector('button');
      if (k) { const t = document.createElement('span'); t.setAttribute('data-red', '1'); t.textContent = 'details'; k.appendChild(t); }
    }
    if (mode === 'dropdown' && bar && !document.querySelector('[data-red-menu]')) {
      const m = document.createElement('div');
      m.setAttribute('role', 'menu'); m.setAttribute('data-red-menu', '1'); m.textContent = 'show details';
      bar.insertAdjacentElement('afterend', m);
    }
    if (mode === 'fixed' && bar) { bar.style.position = 'absolute'; bar.style.top = '60px'; bar.style.left = '0'; bar.style.right = '0'; }
    if (mode === 'one' && bar) for (const k of [...bar.querySelectorAll('button')].slice(3)) k.remove();
    if (mode === 'same' && bar) {
      bar.style.cssText = 'display:flex;justify-content:flex-end;gap:6px;border:0;border-bottom:1px solid #888;background:transparent;border-radius:0;margin:0;padding:0 0 8px';
      for (const k of bar.querySelectorAll('button')) k.style.cssText = 'width:44px;height:28px;border:1px solid #888;border-radius:0;clip-path:none;padding:0;box-shadow:none;background:transparent';
      for (const i of bar.querySelectorAll('svg')) i.style.cssText = 'stroke-width:1.5;stroke-linecap:square';
    }
  };
  setInterval(tick, 40);
};
const OVERLAY_RED = process.env.E2E_OVERLAY_RED || '';
const historyRedInit = ({ seedMode, overlayMode }) => {
  if (seedMode === 'double') {
    // every page believes it stands at the first entry
    try { Object.defineProperty(window.navigation, 'currentEntry', { get: () => ({ index: 0 }), configurable: true }); } catch {}
  }
  if (overlayMode === 'stay') {
    // the overlay's entry is made, but a back never reaches the app while ⋮ / a sheet / the viewer is up (the way a page without the hook behaves)
    window.addEventListener('popstate', (e) => { if (document.querySelector('[data-testid="session-bar"], [data-testid="ctx-sheet"], [data-testid="head-more"], [data-testid="artifact-viewer"]')) e.stopImmediatePropagation(); }, true);
  }
  if (overlayMode === 'none') {
    const push = History.prototype.pushState;
    const guard = function (state, ...rest) {
      if (state && state.ozOv) return undefined; // the marker entry is never made
      return push.call(this, state, ...rest);
    };
    // Next's patch calls through the instance's own original (the prototype method); a hook on the prototype sees every push
    History.prototype.pushState = guard;
  }
};
/** runs in the page: everything that is, or draws, a back key (the message sender label `← main` is not one) */
const backishIn = () => {
  const hits = new Set();
  const skip = (e) => e.closest('[data-testid="msg-from"], .oz-who');
  document.querySelectorAll('[data-testid="back-key"], [data-testid="list-back"], [data-testid="roots-close"], [data-testid$="-back"], .oz-back, .oz-backkey').forEach((e) => hits.add(e));
  document.querySelectorAll('svg').forEach((s) => { if (s.querySelector('path[d^="M13.5 8h-11"]') && !skip(s)) hits.add(s); });
  document.querySelectorAll('a, button, [role="button"]').forEach((e) => {
    if (skip(e)) return;
    const al = (e.getAttribute('aria-label') || '').trim();
    const tx = (e.textContent || '').trim();
    if (/^(back\b|←|‹|<-)/i.test(al) || /^(back\b|←|‹|<-)/i.test(tx)) hits.add(e);
  });
  return [...hits].map((e) => e.tagName.toLowerCase() + '[' + (e.getAttribute('data-testid') || e.getAttribute('aria-label') || (e.textContent || '').trim().slice(0, 12)) + ']');
};
const backList = (p) => p.evaluate(backishIn);
const backCount = async (p) => (await backList(p)).length;

async function groupX(b) {
  const pathOf = (p) => new URL(p.url()).pathname;
  const urlIs = (p, re) => p.waitForFunction((src) => new RegExp(src).test(location.pathname), re.source, { timeout: 20000 }).then(() => true, () => false);
  const lookOf = (n) => (n === 'softface' ? 'plain' : 'one');
  const mk = async (title, agent) => (await j(`${APP}/api/session`, { method: 'POST', body: JSON.stringify({ name: title, agent }) })).id;
  for (const n of ['softface', 'edgebar']) await ensureInstalled(n);
  const sid = await mk('header one', 'build');
  // an ask: a session on the engine "root" ends its turn with a QUESTION (its card then says what it needs)
  const ask = await j(`${BRAIN}/session`, { method: 'POST', body: JSON.stringify({ title: 'header asks', agent: 'build', engine: 'root' }) });
  await say(ask.id, 'reply verbatim: QUESTION: ship the blue skin or the green one? I suggest blue.');
  const asksNow = async () => {
    const v = await j(`${APP}/api/session`).catch(() => null);
    return (Array.isArray(v) ? v : []).filter((x) => !x.archived && x.card?.kind !== 'root-main' && (x.card?.needs || '').trim()).length;
  };
  let want = 0;
  for (let i = 0; i < 40 && !want; i++) { want = await asksNow(); if (!want) await sleep(1000); }
  check('x', 'setup: a session on home asks (the brain card says so)', want >= 1, `asks ${want}`);
  const barIds = ['incognito-key', 'head-toggle', 'ctx-key']; // rev 3.0: no settings key (the name is the way into a session's settings); addendum 22: search is in the row
  const ROW1 = ['roots-key', 'title', 'artifacts-key', 'search-key', 'sessions-key-header', 'more-key']; // addendum 22 C1
  const xs = async (p, ids) => {
    const out = {};
    for (const id of ids) out[id] = await p.evaluate((i) => { const e = document.querySelector(i === 'title' ? '.oz-head .oz-slug' : `[data-testid="${i}"]`); const r = e?.getBoundingClientRect(); return r && r.width > 0 ? Math.round(r.x) : null; }, id);
    return out;
  };
  const inOrder = (m, ids) => ids.every((id, i) => m[id] != null && (i === 0 || m[id] > m[ids[i - 1]]));
  // ── rev 2.9 (addendum 17 B1–B6): the ⋮ bar. Written against roles (aria-expanded / aria-controls, the nav by its name, the keys by aria-label), never text.
  const BARLOOK = {};
  // (b1, b2, b4-look, b6) on a page that has ⋮ (MAIN): toggles, three labelled icon buttons without text, no dropdown, the set's own look
  const barKeys = async (p, chk, { set }) => {
    const k = p.getByTestId('more-key');
    const c0 = { count: await BAR(p).count(), exp: await k.getAttribute('aria-expanded'), ctl: await k.getAttribute('aria-controls') };
    chk('(b1) closed by default: no bar, ⋮ aria-expanded=false, aria-controls names the bar', c0.count === 0 && c0.exp === 'false' && !!c0.ctl, JSON.stringify(c0));
    await k.click();
    await BAR(p).waitFor({ timeout: 5000 }).catch(() => {});
    await p.waitForTimeout(250);
    const o = await p.evaluate(() => {
      const bar = document.querySelector('nav[aria-label="session keys"]');
      const kk = document.querySelector('[data-testid="more-key"]');
      if (!bar) return null;
      const bs = [...bar.children];
      return {
        id: bar.id, exp: kk.getAttribute('aria-expanded'), ctl: kk.getAttribute('aria-controls'), on: kk.classList.contains('on'),
        kids: bs.map((e) => e.tagName.toLowerCase() + ':' + e.getAttribute('type')),
        labels: bs.map((e) => e.getAttribute('aria-label')),
        svgs: bs.map((e) => e.querySelectorAll('svg').length),
        title: bs.some((e) => e.hasAttribute('title') || !!e.querySelector('[title], title')),
        inner: bar.innerText, text: (bar.textContent || '').trim(),
        ids: bs.map((e) => e.getAttribute('data-testid')),
      };
    });
    chk('(b1) ⋮ opens it: aria-expanded=true, aria-controls = the bar\'s id, ⋮ shows `on`', !!o && o.exp === 'true' && o.ctl === o.id && o.on, JSON.stringify(o && { exp: o.exp, ctl: o.ctl, id: o.id, on: o.on }));
    chk('(b1) exactly 3 <button type="button"> in the bar, each with an aria-label and one icon', !!o && o.kids.length === 3 && o.kids.every((x) => x === 'button:button') && o.labels.every((x) => x && x.length > 2) && o.svgs.every((n) => n === 1), JSON.stringify(o && { kids: o.kids, labels: o.labels, svgs: o.svgs }));
    const want = ['incognito', 'show details', 'what this session knows'];
    chk(`(b1) the labels are ${want.join(' · ')}, with their test ids, in that order; no settings key, no search key`, !!o && JSON.stringify(o.labels) === JSON.stringify(want) && JSON.stringify(o.ids) === JSON.stringify(barIds), JSON.stringify(o && { labels: o.labels, ids: o.ids }));
    chk('(b1) the bar\'s innerText is empty: no text node, no title, no tooltip', !!o && o.inner.trim() === '' && o.text === '' && !o.title, JSON.stringify(o && { inner: o.inner, text: o.text, title: o.title }));
    const dd = await p.evaluate(() => [...document.querySelectorAll('[role="menu"], [role="menuitem"], [role="listbox"], .oz-mn, .oz-mshade, [data-testid="more-menu"], [data-testid="more-shade"], [aria-haspopup]:not([aria-haspopup="false"])')].map((e) => e.outerHTML.slice(0, 160)));
    chk('(b2) no dropdown anywhere while the bar is open: no role=menu / menuitem / listbox, no aria-haspopup, no old menu or shade', dd.length === 0, JSON.stringify(dd));
    // (b6) the look, per set: computed styles + a pixel probe of the bar's own box
    const look = await p.evaluate(() => {
      const bar = document.querySelector('nav[aria-label="session keys"]');
      const kb = bar.querySelector('button');
      const cs = getComputedStyle(bar), ks = getComputedStyle(kb), is = getComputedStyle(kb.querySelector('svg'));
      const bb = bar.getBoundingClientRect(), kr = kb.getBoundingClientRect();
      const cols = cs.display === 'grid' ? cs.gridTemplateColumns.split(' ').length : 0;
      const widths = [...bar.children].map((e) => Math.round(e.getBoundingClientRect().width));
      const lefts = [...bar.children].map((e) => e.getBoundingClientRect().left);
      return {
        display: cs.display, justify: cs.justifyContent, borderB: cs.borderBottomWidth, radius: cs.borderTopLeftRadius, bg: cs.backgroundColor, h: Math.round(bb.height),
        keyW: Math.round(kr.width), keyH: Math.round(kr.height), keyBorder: ks.borderTopWidth, keyBorderColor: ks.borderTopColor, keyRadius: ks.borderTopLeftRadius, keyClip: ks.clipPath,
        stroke: is.strokeWidth, cap: is.strokeLinecap, cols, widths, edge: getComputedStyle(bar, '::before').width,
        side: lefts[0] - bb.left < 4 ? 'left' : (bb.right - (kr.right + 0)) < 40 && lefts[0] - bb.left > 100 ? 'right' : 'centre',
        lastRight: Math.round(bb.right - [...bar.children].slice(-1)[0].getBoundingClientRect().right), firstLeft: Math.round(lefts[0] - bb.left),
        box: { x: bb.x, y: bb.y, w: bb.width, h: bb.height },
      };
    });
    const png = await p.screenshot({ clip: { x: look.box.x, y: look.box.y, width: look.box.w, height: Math.max(1, look.box.h) } });
    look.sha = crypto.createHash('sha1').update(png).digest('hex').slice(0, 12);
    fs.writeFileSync(path.join(OUT, `x-${set}-bar.png`), png);
    BARLOOK[set] = look;
    const ok = set === 'soft'
      ? look.justify === 'center' && look.h === 46 && look.keyW === 44 && look.keyH === 34 && look.keyBorder === '0px' && look.stroke === '1.75px' && look.cap === 'round' && look.bg !== 'rgba(0, 0, 0, 0)' && parseFloat(look.radius) >= 20
      : set === 'edge'
        ? look.display === 'grid' && look.cols === 3 && new Set(look.widths).size === 1 && look.edge === '3px' && /8px/.test(look.keyClip) && look.stroke === '1.25px' && look.cap === 'square' && look.borderB === '0px'
        : look.display === 'flex' && look.justify === 'flex-end' && look.borderB === '1px' && look.keyBorder === '1px' && look.stroke === '1.5px' && look.cap === 'square' && look.keyRadius === '0px' && look.lastRight <= 2;
    chk(`(b6) the bar wears ${set}: ${set === 'soft' ? 'centred round 34×44 keys on a 46 px tinted tray, stroke 1.75 round' : set === 'edge' ? 'a 3×1fr grid of equal cut-8 keys, a 3 px edge, stroke 1.25 square' : 'right-aligned square line keys, a 1 px rule under it, stroke 1.5 square'}`, ok, JSON.stringify({ ...look, box: undefined }));
  };
  // (b3) in the flow: the bar is the header row's next sibling, not absolute / fixed; it pushes the rail and the first message down by its own height; nothing overlaps
  const barFlow = async (p, chk, { set }) => {
    const geo = () => p.evaluate(() => {
      const bar = document.querySelector('nav[aria-label="session keys"]');
      const head = document.querySelector('header.oz-head2');
      const rail = document.querySelector('.oz-rail');
      const msg = document.querySelector('[data-mid]');
      let sc = msg && msg.parentElement;
      while (sc && sc !== document.body && !(sc.scrollHeight > sc.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(sc).overflowY))) sc = sc.parentElement;
      const r = (e) => { const b = e?.getBoundingClientRect(); return b ? { t: Math.round(b.top * 10) / 10, b: Math.round(b.bottom * 10) / 10, h: Math.round(b.height * 10) / 10 } : null; };
      const cs = bar && getComputedStyle(bar);
      const mg = cs ? parseFloat(cs.marginTop) + parseFloat(cs.marginBottom) : 0;
      let over = null;
      if (bar) { const bb = bar.getBoundingClientRect(); const hit = document.elementFromPoint(bb.left + bb.width / 2, bb.top + bb.height / 2); over = !!hit && bar.contains(hit); }
      return { bar: r(bar), head: r(head), rail: r(rail), msg: r(msg), st: sc && sc !== document.body ? sc.scrollTop : 0, hasMsg: !!msg,
        next: !!bar && !!head && head.nextElementSibling === bar, pos: cs && cs.position, over, mg };
    });
    const k = p.getByTestId('more-key');
    if ((await BAR(p).count()) === 0) await k.click();
    await BAR(p).waitFor({ timeout: 5000 });
    await p.waitForTimeout(300);
    const go = await geo();
    await k.click();
    await BAR(p).waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
    await p.waitForTimeout(300);
    const gc = await geo();
    chk('(b3) the bar is the header row\'s next sibling and is not absolute / fixed', go.next && /^(static|relative)$/.test(go.pos), JSON.stringify({ next: go.next, pos: go.pos }));
    chk('(b3) nothing overlaps: the bar starts at or below the header, the rail at or below the bar, and the bar is on top at its own centre', !!go.bar && !!go.head && go.bar.t >= go.head.b - 0.5 && go.rail.t >= go.bar.b - 0.5 && go.over === true, JSON.stringify({ head: go.head, bar: go.bar, rail: go.rail, over: go.over }));
    chk('(b3) the rail moves down by the bar\'s block (height + its own margins; closed → open)', !!go.bar && go.bar.h > 20 && Math.abs((go.rail.t - gc.rail.t) - (go.bar.h + go.mg)) <= 1.5, JSON.stringify({ closed: gc.rail?.t, open: go.rail?.t, barH: go.bar?.h, margins: go.mg }));
    const dm = go.msg && gc.msg ? go.msg.t - gc.msg.t + (go.st - gc.st) : null;
    chk(`(b3, ${set}) the first message's top moves down by the bar's height (scroll offset accounted for), and sits below the bar`, go.hasMsg && dm != null && Math.abs(dm - (go.bar.h + go.mg)) <= 1.5, JSON.stringify({ msgClosed: gc.msg?.t, msgOpen: go.msg?.t, scroll: [gc.st, go.st], barH: go.bar?.h, moved: dm }));
  };
  // ── rev 3.0 (owner 12-24, audit M1–M14): the taps that already worked are back; rev 2.9's gear, key 4, look page, "look · per root" and MAIN's row are gone.
  //    Test-side red flags: E2E_L_RED = namelink | listlink | gear | key4 | norequests | look | nocards | nofirst | mainname | rootrow | agents | rootstitle | trunkhref | trunkskin | hdrsearch | computers | trunkaria | rowwrap | nosub | oldmsg | offput | skinhead | sethead | setorder | mainfield | hometitle | mainhref | skincard | noyggtree | skinsorder | histpush | mainwrite
  const L_RED = process.env.E2E_L_RED || '';
  const lRedInit = (mode) => {
    if (!mode) return;
    const tick = () => {
      const path = location.pathname;
      if (mode === 'namelink') document.querySelectorAll('header a[aria-label="session settings"]').forEach((e) => e.setAttribute('href', '/devices'));
      if (mode === 'listlink') document.querySelectorAll('a[data-testid="home-title"]').forEach((e) => e.setAttribute('href', '/devices'));
      if (mode === 'gear' && path === '/roots') { const h = document.querySelector('[data-testid="roots-sheet"] > header'); if (h && !h.querySelector('[data-testid="settings-gear"]')) { const a = document.createElement('a'); a.href = '/settings'; a.setAttribute('aria-label', 'app settings'); a.setAttribute('data-testid', 'settings-gear'); a.className = 'oz-k sm'; a.innerHTML = '<svg width="15" height="15"></svg>'; h.appendChild(a); } }
      if (mode === 'key4') { const n = document.querySelector('nav[aria-label="session keys"]'); if (n && !n.querySelector('[data-testid="settings-key"]')) { const b = document.createElement('button'); b.type = 'button'; b.className = 'oz-k sm'; b.setAttribute('aria-label', 'session settings'); b.setAttribute('data-testid', 'settings-key'); b.innerHTML = '<svg width="15" height="15"></svg>'; n.appendChild(b); } }
      if (mode === 'norequests') document.querySelectorAll('[data-testid="requests-key"], [data-testid="refresh-key"]').forEach((e) => e.remove());
      if (mode === 'nocards') document.querySelectorAll('[data-testid="skin-theme"] .sw6').forEach((e) => e.remove());
      if (mode === 'nofirst') { const b = document.querySelector('[data-testid="root-skin-block"]'); if (b && b.parentElement) { b.parentElement.style.display = 'flex'; b.parentElement.style.flexDirection = 'column'; b.style.order = '9'; } }
      if (mode === 'mainname') { const a = document.querySelector('header a[aria-label="session settings"]'); if (a && path.startsWith('/session/main')) a.textContent = 'main'; }
      if (mode === 'rootrow') document.querySelectorAll('[data-testid="root-settings-link"]').forEach((e) => e.remove());
      if (mode === 'agents') document.querySelectorAll('[data-testid="agents-link"] span, [data-testid="roles-link"] span').forEach((e) => { e.textContent = 'agents ›'; });
      if (mode === 'rootstitle') document.querySelectorAll('[data-testid="roots-title"]').forEach((e) => { e.textContent = 'computers'; });
      if (mode === 'trunkhref') document.querySelectorAll('[data-testid="trunk-link"]').forEach((e) => e.setAttribute('href', '/devices'));
      if (mode === 'hdrsearch') { const h = document.querySelector('header.oz-listhead, header.oz-head'); if (h && !h.querySelector('[data-testid="list-search"]') && document.querySelector('[data-testid="home-title"]')) { const b = document.createElement('button'); b.setAttribute('aria-label', 'search all sessions'); b.setAttribute('data-testid', 'list-search'); b.className = 'oz-k sm'; h.appendChild(b); } }
      if (mode === 'computers' && path === '/roots') { const t = document.querySelector('[data-testid="roots-title"]'); if (t && !document.querySelector('.red-computers')) { const sp = document.createElement('p'); sp.className = 'red-computers'; sp.textContent = '4 computers'; t.parentElement.appendChild(sp); } }
      if (mode === 'trunkaria') document.querySelectorAll('[data-testid="trunk-link"]').forEach((e) => e.setAttribute('aria-label', 'the trunk'));
      if (mode === 'rowwrap') document.querySelectorAll('[data-testid="theme-row"]').forEach((e) => { e.style.flexWrap = 'wrap'; e.style.overflowX = 'visible'; });
      if (mode === 'nosub') document.querySelectorAll('[data-testid="root-settings-sub"]').forEach((e) => e.remove());
      if (mode === 'oldmsg') document.querySelectorAll('[data-testid="skin-root-old"]').forEach((e) => e.remove());
      if (mode === 'offput') document.querySelectorAll('[data-testid="skin-theme"]').forEach((e) => e.removeAttribute('disabled'));
      if (mode === 'skinhead') document.querySelectorAll('[data-testid="root-skin-block"] > h2').forEach((e) => { e.textContent = 'look'; });
      if (mode === 'trunkskin' && path === '/trunk') document.documentElement.setAttribute('data-ui', 'soft');
      // rev 3.x (settings pages, MAIN block, per-skin cards)
      if (mode === 'sethead' && /^\/(settings|roots\/[^/]+\/settings)$/.test(path)) { const h = document.querySelector('header.oz-head'); if (h && !h.querySelector('.red-k')) { const a = document.createElement('a'); a.className = 'red-k oz-k sm'; a.href = '/roots'; a.setAttribute('data-testid', 'roots-key'); a.textContent = 'roots'; h.appendChild(a); } }
      if (mode === 'setorder') document.querySelectorAll('[data-testid="main-block"]').forEach((e) => { const par = e.parentElement; par.style.display = 'flex'; par.style.flexDirection = 'column'; e.style.order = '-1'; });
      if (mode === 'mainfield') document.querySelectorAll('[data-testid="main-block"] section').forEach((e) => { if (e.querySelector(':scope > h2')?.textContent.trim() === 'notifications') e.remove(); });
      if (mode === 'hometitle') document.querySelectorAll('[data-testid="home-title"] h1').forEach((e) => { e.textContent = 'BIFROST'; });
      if (mode === 'mainhref' && path.startsWith('/session/main')) document.querySelectorAll('header a[aria-label="session settings"]').forEach((e) => e.setAttribute('href', '/session/main/settings'));
      if (mode === 'skincard') document.querySelectorAll('[data-testid="skin-theme"]:not([data-skin="yggdrasil"])').forEach((e) => { if (!e.querySelector('svg')) e.insertAdjacentHTML('afterbegin', '<svg width="8" height="8"></svg>'); });
      if (mode === 'noyggtree') document.querySelectorAll('[data-testid="skin-theme"][data-skin="yggdrasil"] svg').forEach((e) => e.remove());
      if (mode === 'skinsorder') { const b = document.querySelector('[data-testid="root-skin-block"] [data-testid="skin-list"]'); if (b) { b.style.display = 'flex'; b.style.flexDirection = 'column-reverse'; } }
    };
    if (mode === 'histpush') history.replaceState = function (st, t, u) { return history.pushState.call(history, st, t, u); };
    setInterval(tick, 40);
  };
  const L_CFG = {
    plain: { pack: 'ink', theme: 'paper', world: 'terminus' },
    soft: { pack: 'softface', theme: 'cream', bg: '#fdf5ea' },
    edge: { pack: 'edgebar', theme: 'night', bg: '#0a0a10' },
  };
  const LAB_TOK_X = fs.readFileSync(path.join(RIG, 'lab/door-token'), 'utf8').trim();
  const setLabSkin = (body) => j(`${APP}/api/roots/lab/skin`, { method: 'PUT', body: JSON.stringify(body) });
  /** the rev 3.0 arms, one set (flagOff: the phone has the device key oz-skin=off — items 1, 2, 4, 7, 8, 9 hold there too) */
  const rev3Arms = async (p, chk, { set, sidL, flagOff = false }) => {
    const tag = flagOff ? 'flag off' : set;
    const cfg = L_CFG[set] || L_CFG.plain;
    const go = async (u, sel = 'header, h2') => {
      const r = await p.goto(`${APP}${u}`, { waitUntil: 'domcontentloaded' });
      await p.waitForSelector(sel, { timeout: 30000 }).catch(() => {});
      await p.waitForTimeout(1500);
      return r;
    };
    const uiOf = (q) => q.evaluate(() => document.documentElement.getAttribute('data-ui') ?? 'plain');
    const nameLink = () => p.evaluate(() => { const h = document.querySelector('header.oz-head'); const a = h && h.querySelector('a[aria-label="session settings"]'); return a ? { href: a.getAttribute('href'), text: a.textContent.trim(), aria: a.getAttribute('aria-label'), inH1: !!a.closest('h1') || !!a.querySelector('h1') } : null; });
    const titleLink = () => p.evaluate(() => { const a = document.querySelector('[data-testid="home-title"]'); return a ? { tag: a.tagName, href: a.getAttribute('href'), text: a.textContent.trim().toLowerCase(), aria: a.getAttribute('aria-label'), h1: !!a.querySelector('h1'), name: (a.querySelector('h1')?.textContent || '').trim().toLowerCase() } : null; });
    // (r1, M1/M2) the session name and the list title are links again; on a MAIN page the name shows the root's display name and opens the root's
    //     settings page at #main (rev 3.1), every other session keeps its slug and its own settings
    await go('/session/main', 'textarea');
    const mainL = await nameLink();
    chk(`(r1, ${tag}) MAIN's name is a link to the root's settings page at #main (/settings#main), aria "session settings", and it shows the root's display name (${ROOT}), not "main"`, !!mainL && mainL.href === '/settings#main' && mainL.aria === 'session settings' && mainL.text === ROOT, JSON.stringify(mainL));
    await go(`/session/${sidL}`, 'textarea');
    const sessL = await nameLink();
    chk(`(r1, ${tag}) a normal session's name is a link to /session/<slug>/settings, aria "session settings", and it keeps its slug`, !!sessL && sessL.href === `/session/${sidL}/settings` && sessL.aria === 'session settings' && sessL.text === sidL, JSON.stringify(sessL));
    await p.getByRole('link', { name: 'session settings', exact: true }).click();
    chk(`(r1, ${tag}) …and a tap on it opens that session's own settings`, await urlIs(p, new RegExp(`^/session/${sidL}/settings/?$`)), pathOf(p));
    // a tap on MAIN's name lands on the root page with its MAIN block IN VIEW (the page opened at #main)
    await go('/session/main', 'textarea');
    await p.getByRole('link', { name: 'session settings', exact: true }).click();
    await p.waitForSelector('[data-testid="main-block"]', { timeout: 30000 }).catch(() => {});
    await p.waitForTimeout(2500);
    const inView = await p.evaluate(() => { const e = document.querySelector('[data-testid="main-block"]'); const r = e?.getBoundingClientRect(); return r ? { top: Math.round(r.top), h: innerHeight, hash: location.hash, y: Math.round(scrollY), path: location.pathname } : null; });
    chk(`(r1, ${tag}) …and lands on /settings with the MAIN block in view (its top on screen, the page scrolled to it)`, !!inView && inView.path === '/settings' && inView.hash === '#main' && inView.top >= -4 && inView.top < inView.h - 80 && inView.y > 100, JSON.stringify(inView));
    // the old addresses REPLACE themselves: phone back does not return to them
    await go('/roots', '[data-testid="root-row"]');
    await p.goto(`${APP}/session/main/settings`, { waitUntil: 'domcontentloaded' });
    await urlIs(p, /^\/settings\/?$/);
    await p.waitForTimeout(800);
    const redirU = p.url();
    await p.goBack();
    await p.waitForTimeout(1200);
    chk(`(r1, ${tag}) /session/main/settings lands on /settings#main and the phone's back does not return to it (it is replaced: back is /roots)`, /\/settings#main$/.test(redirU) && (await urlIs(p, /^\/roots\/?$/)), `${redirU} → ${pathOf(p)}`);
    await go(`/${ROOT}`, '.oz-r1 .t');
    const homeT = await titleLink();
    chk(`(r1, ${tag}) home's list: the title is a link to /settings and reads the home root's own name (${ROOT}), never BIFROST`, !!homeT && homeT.tag === 'A' && homeT.href === '/settings' && /settings/.test(homeT.aria || '') && homeT.name === ROOT.toLowerCase() && !/bifrost/i.test(homeT.text), JSON.stringify(homeT));
    // (r4, M12) the home list header keeps requests and refresh
    const hk = await p.evaluate(() => { const r = (id) => { const e = document.querySelector(`header.oz-head [data-testid="${id}"]`); const b = e?.getBoundingClientRect(); return e && b.width > 0 ? { href: e.getAttribute('href'), aria: e.getAttribute('aria-label'), x: Math.round(b.x), r: Math.round(b.right), tag: e.tagName } : null; }; const t = document.querySelector('header.oz-head [data-testid="home-title"]')?.getBoundingClientRect(); return { req: r('requests-key'), ref: r('refresh-key'), art: r('artifacts-key'), roots: r('roots-key'), titleR: t ? Math.round(t.right) : 0, cut: (() => { const h = document.querySelector('header.oz-head [data-testid="home-title"] h1, header.oz-head [data-testid="home-title"] .t'); return h ? h.scrollWidth > h.clientWidth + 1 : null; })(), vw: innerWidth }; });
    const hs2 = await p.evaluate(() => ({ inHead: !!document.querySelector('header.oz-head [aria-label="search all sessions"], header.oz-head [data-testid="list-search"]'), inRow: !!document.querySelector('main [aria-label="search all sessions"]:not(header *)') }));
    chk(`(r4, ${tag}) home's list: search is not in the header; it stays in the list's own row`, !hs2.inHead && hs2.inRow, JSON.stringify(hs2));
    chk(`(r4, ${tag}) home's list header has the requests key (→ /requests) and the refresh key, inside the screen, and the title is whole (not cut) and ends before them`, !!hk.req && hk.req.href === '/requests' && hk.req.tag === 'A' && !!hk.ref && hk.ref.tag === 'BUTTON' && hk.ref.r <= hk.vw && hk.req.r <= hk.vw && hk.cut === false && hk.titleR <= hk.req.x && !!hk.art && !!hk.roots, JSON.stringify(hk));
    await p.screenshot({ path: path.join(OUT, `x-${tag.replace(/\W+/g, '-')}-home-list.png`) });
    await p.getByTestId('home-title').click();
    chk(`(r1, ${tag}) …and a tap on the title opens /settings`, await urlIs(p, /^\/settings\/?$/), pathOf(p));
    await go('/roots/lab', '.oz-r1 .t, [data-testid="root-view"]');
    const labT = await titleLink();
    chk(`(r1, ${tag}) a joined root's list: the title is that root's name, a link to /roots/lab/settings`, !!labT && labT.tag === 'A' && labT.href === '/roots/lab/settings' && labT.text.includes('lab'), JSON.stringify(labT));
    const labK = await p.evaluate(() => ({ req: !!document.querySelector('header.oz-head [data-testid="requests-key"]'), ref: !!document.querySelector('header.oz-head [data-testid="refresh-key"]') }));
    const labH = await p.evaluate(() => ({ art: !!document.querySelector('header.oz-head [data-testid="artifacts-key"]'), search: !!document.querySelector('header.oz-head [aria-label="search all sessions"], header.oz-head [data-testid="list-search"]') }));
    chk(`(r4, ${tag}) a joined root's list header: artifacts and refresh, no requests key (home only), no search`, labK.ref && !labK.req && labH.art && !labH.search, JSON.stringify({ labK, labH }));
    await p.getByTestId('home-title').click();
    chk(`(r1, ${tag}) …and a tap on it opens /roots/lab/settings`, await urlIs(p, /^\/roots\/lab\/settings\/?$/), pathOf(p));
    // (r2, M3) /roots: no gear, no settings key of any shape; titled "roots"; the trunk key keeps opening /trunk
    await go('/roots', '[data-testid="root-row"]');
    const rr = await p.evaluate(() => {
      const h = document.querySelector('[data-testid="roots-sheet"] > header');
      const keys = [...h.querySelectorAll('a, button')];
      const tl = document.querySelector('[data-testid="trunk-link"]');
      return { gear: document.querySelectorAll('[data-testid="settings-gear"]').length, settingsKeys: keys.filter((e) => /settings/i.test(e.getAttribute('aria-label') || '') || /^\/settings/.test(e.getAttribute('href') || '')).length, keys: keys.map((e) => e.getAttribute('data-testid') || e.getAttribute('aria-label')), title: document.querySelector('[data-testid="roots-title"]')?.textContent.trim(), trunk: tl ? { href: tl.getAttribute('href'), text: tl.textContent.trim(), aria: tl.getAttribute('aria-label') } : null, sub: document.querySelector('[data-testid="roots-sub"]')?.textContent.trim() ?? null, computers: (document.querySelector('[data-testid="roots-sheet"]')?.innerText || '').match(/computers?/gi) || [], titleLink: !!document.querySelector('[data-testid="roots-title"]')?.closest('a') };
    });
    chk(`(r2, ${tag}) /roots has no gear and no settings key in any shape (the header's keys: ${JSON.stringify(rr.keys)})`, rr.gear === 0 && rr.settingsKeys === 0, JSON.stringify(rr));
    chk(`(r8, ${tag}) /roots is titled "roots" (not a link) and the trunk key — text "trunk", aria "trunk · computers, devices, owner" — opens /trunk`, rr.title === 'roots' && !rr.titleLink && !!rr.trunk && rr.trunk.href === '/trunk' && rr.trunk.text === 'trunk' && rr.trunk.aria === 'trunk · computers, devices, owner', JSON.stringify(rr));
    chk(`(r8, ${tag}) /roots says "computers" nowhere in its text${flagOff || set === 'plain' ? '' : ', and its sub line counts roots ("N roots · M asks you")'}`, rr.computers.length === 0 && (flagOff || set === 'plain' || /^\d+ roots?( · \d+ asks you)?$/.test(rr.sub || '')), JSON.stringify({ sub: rr.sub, computers: rr.computers }));
    chk(`(r9, ${tag}) /roots: no back key of any shape`, (await backCount(p)) === 0, JSON.stringify(await backList(p)));
    // (r8) /trunk never wears a skin: no skin attribute, inline token, class or stylesheet of a skin on it, though home wears one
    await go('/trunk', 'body');
    await p.waitForTimeout(1500);
    const tk = await p.evaluate(() => {
      const h = document.documentElement;
      return {
        ui: h.getAttribute('data-ui'), attrs: [...h.attributes].map((a) => a.name).filter((n) => /skin|^data-ui$/.test(n)), style: (h.getAttribute('style') || '').includes('--oz-'),
        cls: [...h.classList].filter((c) => /skin/.test(c)), els: document.querySelectorAll('[data-skin], [data-skin-main], [data-tile-ui], [data-testid^="skin"], .oz-skin-stage').length,
        sheets: [...document.querySelectorAll('link[rel="stylesheet"]')].map((l) => l.getAttribute('href') || '').filter((x) => /\/api\/skin\//.test(x)).length + document.querySelectorAll('style[data-skin]').length,
      };
    });
    chk(`(r8, ${tag}) /trunk wears no skin (home wears ${flagOff ? 'one, device key off' : set}): no data-ui, no skin attribute or class, no inline theme token on <html>, no skin element, no skin stylesheet`, !tk.ui && tk.attrs.length === 0 && !tk.style && tk.cls.length === 0 && tk.els === 0 && tk.sheets === 0, JSON.stringify(tk));
    // (r5/r6, M6/M7) no look page; the SkinPicker is the first block of /settings and of a root's settings; no "look · per root"; the rows below it
    const nf = async (u) => { const r = await p.goto(`${APP}${u}`, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(1800); return { status: r.status(), text: (await p.evaluate(() => document.body.innerText)).trim().slice(0, 160), skin: await p.getByTestId('root-skin-block').count() }; };
    const lk = await nf(`/roots/${ROOT}/look`), lk2 = await nf('/roots/lab/look'), no = await nf(`/roots/${ROOT}/nowhere-xyz`);
    chk(`(r5, ${tag}) /roots/<root>/look is the app's normal not-found (same status and words as any unknown page under a root; no skin block)`, lk.status === 404 && lk2.status === 404 && no.status === 404 && lk.text === no.text && lk.skin === 0 && lk2.skin === 0, JSON.stringify({ lk, lk2, no }));
    // the settings page of a root (rev 3.1): its blocks by test id, top to bottom, and where the rows sit
    const blocks = () => p.evaluate(() => {
      const top = (e) => (e ? Math.round(e.getBoundingClientRect().top + scrollY) : null);
      const pos = (sel) => top(document.querySelector(sel));
      const main = document.querySelector('main');
      // the page's own blocks (children of <main>), in document order, by test id (the MAIN block's inner sections are inside main-block)
      const order = [...main.children].map((e) => ({ id: e.getAttribute('data-testid') || e.tagName.toLowerCase(), top: top(e) })).filter((x) => x.id !== 'header' && x.id !== 'settings-head');
      const heads = [...document.querySelectorAll('[data-testid="main-block"] h2')].map((x) => x.textContent.trim());
      const sec0 = [...main.children].filter((e) => e.tagName === 'SECTION');
      return {
        skinHead: document.querySelector('[data-testid="root-skin-block"] > h2')?.textContent.trim(),
        first: sec0[0]?.getAttribute('data-testid'), order, heads,
        skin: pos('[data-testid="root-skin-block"]'), harn: pos('[data-testid="harnesses-link"]'), roles: pos('[data-testid="agents-link"], [data-testid="roles-link"]'),
        host: top([...document.querySelectorAll('main h2')].find((x) => x.textContent.trim() === 'this host')), about: top([...document.querySelectorAll('main h2')].find((x) => x.textContent.trim() === 'about')),
        walk: pos('[data-testid="walk-again"]'), vt: pos('[data-testid="voice-test-toggle"]'), mainBlock: pos('[data-testid="main-block"]'),
        look: document.querySelectorAll('[data-testid="look-block"], [data-testid="look-row"], [data-testid="main-session-link"], [data-testid="root-settings-link"], [data-testid="main-root-block"]').length,
        harnHref: document.querySelector('[data-testid="harnesses-link"]')?.getAttribute('href'), rolesHref: document.querySelector('[data-testid="agents-link"], [data-testid="roles-link"]')?.getAttribute('href'),
        rolesText: document.querySelector('[data-testid="agents-link"], [data-testid="roles-link"]')?.textContent.trim(), root: document.querySelector('[data-testid="root-settings"]')?.getAttribute('data-root'),
        settingsRowsSlug: document.querySelector('[data-testid="main-block"]')?.getAttribute('data-main-slug'),
      };
    });
    const hdrOf = () => p.evaluate(() => { const h = document.querySelector('header.oz-head'); return { keys: h ? h.querySelectorAll('a, button').length : -1, roots: document.querySelectorAll('header.oz-head [data-testid="roots-key"]').length, title: (() => { const t = document.querySelector('[data-testid="settings-title"]'); return t ? { text: t.textContent.trim(), link: !!t.closest('a') || !!t.querySelector('a'), tag: t.tagName } : null; })(), more: document.querySelectorAll('[data-testid="more-key"]').length }; });
    const cardParts = () => p.evaluate(() => [...document.querySelectorAll('[data-testid="skin-theme"]')].map((c) => {
      const sub = c.querySelector('small')?.textContent.trim() || '';
      const tree = !!c.querySelector('svg, .oz-ygg, [data-testid="theme-preview"]');
      const prev = c.querySelector('[data-testid="theme-preview"] svg') || c.querySelector('[data-testid="card-mark"]') || c.querySelector('img[data-testid="skin-preview"][src]');
      const cur = c.querySelector('.cur');
      return { skin: c.dataset.skin, id: c.dataset.themeId, prev: !!prev, tree, name: c.querySelector('b')?.textContent.trim() === c.dataset.themeId, sub: sub.length > 0, sw: c.querySelectorAll('.sw6 i').length, cur: /^(current|kept)$/.test(cur?.textContent.trim() || ''), word: cur?.textContent.trim(), hidden: cur ? getComputedStyle(cur).visibility : null, pressed: c.getAttribute('aria-pressed'), cls: c.className };
    }));
    for (const u of ['/settings', `/roots/${ROOT}/settings`, '/roots/lab/settings']) {
      await go(u, '[data-testid="skin-theme"]');
      await p.waitForSelector('[data-testid="main-block"] h2', { timeout: 30000 }).catch(() => {});
      await p.waitForTimeout(3500);
      const bl = await blocks();
      const ids = bl.order.map((x) => x.id);
      const ascending = (l) => l.every((v, i) => v != null && (i === 0 || v > l[i - 1]));
      // (r5/rev 3.1 S1) the skin block is headed `skin`, on every settings page
      chk(`(r5, ${tag}) ${u}: the skin block is headed "skin" (not "skin and theme", not "theme")`, bl.skinHead === 'skin', String(bl.skinHead));
      // (rev 3.1 P3/P4) block order by test id
      if (u === '/settings') {
        const want = ['settings-about', 'root-skin-block', 'models-block', 'settings-rows', 'main-block'];
        const at = want.map((id) => bl.order.find((x) => x.id === id)?.top);
        chk(`(r5, ${tag}) /settings: about · skin · models · the rows · MAIN, in that order (by test id: ${ids.join(' › ')})`, ascending(at) && bl.mainBlock != null && bl.skin != null, JSON.stringify({ at, ids }));
        chk(`(r5, ${tag}) /settings: the rows in the app's own order — harnesses ›, roles ›, walk-through, voice tests (all before MAIN, after the skin block)`, bl.skin < bl.harn && bl.roles > bl.harn && bl.walk > bl.roles && bl.vt > bl.walk && bl.vt < bl.mainBlock && /\/harnesses$/.test(bl.harnHref || '') && /\/roles$/.test(bl.rolesHref || ''), JSON.stringify(bl));
      } else {
        const want = u === '/roots/lab/settings' ? ['root-skin-block', 'models-block', 'root-rows-block', 'root-info-block', 'main-block', 'root-danger-block'] : ['root-skin-block', 'models-block', 'root-rows-block', 'root-info-block', 'main-block'];
        const at = want.map((id) => bl.order.find((x) => x.id === id)?.top);
        chk(`(r5, ${tag}) ${u}: skin · models · harnesses ›/roles › · this host · MAIN${u === '/roots/lab/settings' ? ' · remove lab (last)' : ' (no remove: home)'}, in that order (by test id: ${ids.join(' › ')})`, ascending(at) && bl.first === 'root-skin-block' && bl.harnHref === `/roots/${bl.root}/harnesses` && bl.rolesHref === `/roots/${bl.root}/roles` && bl.host > bl.roles, JSON.stringify({ at, ids, bl }));
        chk(`(r5, ${tag}) ${u}: the MAIN block is that root's MAIN (${u === '/roots/lab/settings' ? 'its proxy main-lab' : 'main'})`, bl.settingsRowsSlug === (u === '/roots/lab/settings' ? 'main-lab' : 'main'), String(bl.settingsRowsSlug));
      }
      // (rev 3.1 P2) the header is the title only: no a, no button, no roots key, no back key, no ⋮, not a link
      const hd = await hdrOf();
      chk(`(r9, ${tag}) ${u}: the header is the title only — no a, no button, no roots key, no ⋮, no back key of any shape; the title "settings…" is no link`, hd.keys === 0 && hd.roots === 0 && hd.more === 0 && (await backCount(p)) === 0 && !!hd.title && !hd.title.link && /^settings/.test(hd.title.text), JSON.stringify({ hd, back: await backList(p) }));
      chk(`(r6, ${tag}) ${u}: no "look · per root" block, no look row, no "MAIN's session ›" row, no "· settings ›" row anywhere`, bl.look === 0 && !(await p.getByText(/look · per root|MAIN.s session|· settings ›/).count()), JSON.stringify(bl.look));
      // the MAIN block: its own session settings, in MAIN's order, with MAIN's locks and no delete block
      const mh = bl.heads.filter((h) => h !== 'think' && h !== 'what changes');
      chk(`(r6, ${tag}) ${u}: the MAIN block shows MAIN · name · role · runs on · steps · notifications, in that order (think and "what changes" only when there is something; its model is the models block's), and no "session" (delete) block`, JSON.stringify(mh) === JSON.stringify(['MAIN', 'name', 'role', 'runs on', 'steps', 'notifications']), JSON.stringify(bl.heads));
      const mm = await p.evaluate(() => { const b = document.querySelector('[data-testid="main-block"]'); const nameIn = b.querySelector('input[aria-label="session name"]'); return { ro: nameIn?.readOnly === true, role: b.querySelector('[data-testid="role-block"]')?.innerText.replace(/\s+/g, ' ') || '', del: [...b.querySelectorAll('h2')].some((h) => h.textContent.trim() === 'session'), fb: b.querySelector('[data-testid="session-fallback-block"]')?.innerText.replace(/\s+/g, ' ') || '', engine: b.querySelector('[data-testid="engine-block"]')?.innerText.replace(/\s+/g, ' ') || '' }; });
      chk(`(r6, ${tag}) ${u}: MAIN's name is read-only, its role is locked ("MAIN is the coordinator"), it has no fallback to pick, and it runs on the root`, mm.ro && /locked: MAIN is the coordinator/.test(mm.role) && mm.fb === '' && /locked: MAIN always runs on the root/.test(mm.engine) && !mm.del, JSON.stringify(mm).slice(0, 400));
      const cards = await cardParts();
      const bad = cards.filter((c) => !(c.prev && c.name && c.sub && c.sw === 6 && c.cur && /oz-world/.test(c.cls)));
      chk(`(r5, ${tag}) ${u}: every theme is a card of today's world-card shape — picture, name, one line, six swatches, "current" or "kept" (${cards.length} cards)`, cards.length >= 8 && bad.length === 0, JSON.stringify(bad.slice(0, 3)));
      chk(`(r5, ${tag}) ${u}: exactly one card is "current" (aria-pressed), the words "current" / "kept" show only there, every other card says nothing`, cards.filter((c) => c.pressed === 'true').length === 1 && cards.filter((c) => c.pressed === 'true').every((c) => c.hidden === 'visible' && c.word === 'current') && cards.filter((c) => c.pressed !== 'true' && c.word === 'kept').every((c) => c.hidden === 'visible') && cards.filter((c) => c.pressed !== 'true' && c.word !== 'kept').every((c) => c.hidden === 'hidden'), JSON.stringify(cards.map((c) => c.skin + '/' + c.id + ':' + c.pressed + ':' + c.word + ':' + c.hidden).slice(0, 24)));
      // (rev 3.3, owner 12-24 16:54) the tree is yggdrasil's alone: no tree svg in any other skin's card; every yggdrasil card keeps its tree
      chk(`(r11, ${tag}) ${u}: no tree inside any Mochi / Vanta / other skin's theme card (${cards.filter((c) => c.skin !== 'yggdrasil').length} cards), and every yggdrasil card keeps its tree (${cards.filter((c) => c.skin === 'yggdrasil').length})`, cards.some((c) => c.skin !== 'yggdrasil') && cards.filter((c) => c.skin !== 'yggdrasil').every((c) => !c.tree) && cards.filter((c) => c.skin === 'yggdrasil').length === 8 && cards.filter((c) => c.skin === 'yggdrasil').every((c) => c.tree), JSON.stringify(cards.filter((c) => (c.skin !== 'yggdrasil') === c.tree).map((c) => c.skin + '/' + c.id)));
      if (!flagOff && u !== '/roots/lab/settings') chk(`(l6, ${tag}) ${u} wears the home root's set (${set}) and its skin block is dressed: ${set === 'soft' ? 'radius 20, no rule' : set === 'edge' ? 'cut 12, no rule' : 'square, 1 px rule'}`, await p.evaluate((s) => {
        const b = document.querySelector('[data-testid="root-skin-block"]'); const c = getComputedStyle(b);
        const ui = document.documentElement.getAttribute('data-ui') ?? 'plain';
        return ui === s && (s === 'soft' ? c.borderTopLeftRadius === '20px' && c.borderTopWidth === '1px' && /rgba\(0, 0, 0, 0\)|transparent/.test(c.borderTopColor) : s === 'edge' ? /12px/.test(c.clipPath) && c.borderTopWidth === '0px' : c.borderTopLeftRadius === '0px' && c.borderTopWidth === '1px' && c.clipPath === 'none');
      }, set), `ui ${await uiOf(p)}`);
      chk(`(r8, ${tag}) ${u}: the row says "roles ›"`, bl.rolesText === 'roles ›', bl.rolesText);
      if (u === `/roots/${ROOT}/settings`) await p.screenshot({ path: path.join(OUT, `x-${tag.replace(/\W+/g, '-')}-root-settings.png`) });
      if (u === '/settings') await p.screenshot({ path: path.join(OUT, `x-${tag.replace(/\W+/g, '-')}-settings.png`) });
    }
    // (r10, K3) one row per installed skin, themes as cards in the world picker's layout, each in its own colours; the row scrolls sideways
    await go(`/roots/${ROOT}/settings`, '[data-testid="skin-theme"]');
    await p.waitForTimeout(2500);
    // the page fetches each pack's theme files after it is up: on a busy machine the last cards get their colours later than that
    await p.waitForFunction(() => [...document.querySelectorAll('[data-testid="theme-row"] [data-testid="skin-theme"]')].filter((c) => c.dataset.skin !== 'yggdrasil' && c.dataset.themeId !== 'wear').every((c) => /--oz-bg/.test(c.getAttribute('style') || '')), null, { timeout: 20000 }).catch(() => {});
    const k3 = await p.evaluate(() => {
      const rows = [...document.querySelectorAll('[data-testid="theme-row"]')].map((r) => {
        const li = r.closest('li');
        const rb = r.getBoundingClientRect();
        const cur = r.querySelector('[aria-pressed="true"]');
        const cb = cur?.getBoundingClientRect();
        const cs = [...r.querySelectorAll('[data-testid="skin-theme"]')];
        return {
          skin: li?.dataset.skin, n: cs.length, sw: r.scrollWidth, cw: r.clientWidth, ox: getComputedStyle(r).overflowX, wrap: getComputedStyle(r).flexWrap,
          curIn: cb ? cb.left >= rb.left - 2 && cb.right <= rb.right + 2 : null, hasCur: !!cur,
          preview: !!li?.querySelector('[data-testid="skin-row-preview"]'), head: li?.querySelector('[data-testid="skin-none"], [data-testid="skin-look"]') ? true : null,
          liText: (li?.innerText || '').replace(/\s+/g, ' ').slice(0, 160),
          dt: cs.filter((c) => c.dataset.skin === 'yggdrasil').every((c) => c.getAttribute('data-theme') === c.dataset.themeId),
          vars: cs.filter((c) => c.dataset.skin !== 'yggdrasil' && c.dataset.themeId !== 'wear').every((c) => /--oz-bg/.test(c.getAttribute('style') || '')), // a pack with no themes has one `wear` card and no tokens to draw
        };
      });
      const lisA = [...document.querySelectorAll('[data-testid="skin-builtin"], [data-testid="skin-item"]')].sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top); /* the order on the screen, not in the markup */ return { rows, lis: lisA.length, allPrev: lisA.filter((l) => l.querySelector('[data-testid="skin-row-preview"]')).length, firstWorn: lisA[0]?.hasAttribute('data-worn') === true, worn: lisA.filter((l) => l.hasAttribute('data-worn')).length };
    });
    const ygg = k3.rows.find((r) => r.skin === 'yggdrasil');
    chk(`(r10, ${tag}) one row per installed skin (${k3.lis} rows), each with its small preview, a card row under every skin that has themes (${k3.rows.length}), and the worn skin's row first (one row is \`worn\`)`, k3.lis >= 2 && k3.allPrev === k3.lis && k3.rows.length >= 2 && k3.firstWorn && k3.worn === 1, JSON.stringify(k3.rows.map((r) => [r.skin, r.n, r.preview])));
    chk(`(r10, ${tag}) yggdrasil's row has its eight worlds as cards, each wearing its own theme (data-theme = its id); a pack's cards carry that theme's own colours`, !!ygg && ygg.n === 8 && ygg.dt && k3.rows.filter((r) => r.skin !== 'yggdrasil').every((r) => r.vars), JSON.stringify(k3.rows));
    chk(`(r10, ${tag}) a row scrolls sideways (one line, wider than the screen, overflow-x auto) and never wraps`, !!ygg && ygg.ox === 'auto' && ygg.wrap === 'nowrap' && ygg.sw > ygg.cw, JSON.stringify(ygg));
    chk(`(r10, ${tag}) the row that wears a card opens on it: that card is inside the row's visible bounds`, k3.rows.filter((r) => r.hasCur).length >= 1 && k3.rows.filter((r) => r.hasCur).every((r) => r.curIn), JSON.stringify(k3.rows.map((r) => [r.skin, r.hasCur, r.curIn])));
    chk(`(r10, ${tag}) a pack's row says "kind · set"`, k3.rows.filter((r) => r.skin !== 'yggdrasil').every((r) => /\b(plain|soft|edge)\b/.test(r.liText) && / · /.test(r.liText)), JSON.stringify(k3.rows.map((r) => r.liText)));
    // (r10, K4) a root that is off, or too old: the existing line, nothing queued
    if (!flagOff) {
      const puts = [];
      const onReq = (rq) => { if (rq.method() === 'PUT' && /\/api\/roots\/lab\/(skin|theme)/.test(rq.url())) puts.push(rq.url()); };
      await p.route('**/api/roots/lab/skin', async (rt) => { if (rt.request().method() === 'PUT') await rt.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ outdated: true }) }); else await rt.continue(); });
      p.on('request', onReq);
      await go('/roots/lab/settings', '[data-testid="skin-theme"]');
      await p.waitForTimeout(2000);
      const target = p.locator('[data-testid="skin-theme"][data-skin="yggdrasil"][aria-pressed="false"]').first();
      await target.click();
      await p.waitForTimeout(1500);
      const old = await p.evaluate(() => ({ msg: document.querySelector('[data-testid="skin-root-old"]')?.textContent.trim() || '', pressed: [...document.querySelectorAll('[data-testid="skin-theme"][data-skin="yggdrasil"]')].filter((e) => e.getAttribute('aria-pressed') === 'true').length }));
      chk(`(r10, ${tag}) K4 a root too old for skins: a card tap shows "this root's brain is too old for skins", wears nothing and sends one request only (no /theme call after it)`, /too old for skins/.test(old.msg) && puts.length === 1 && puts[0].endsWith('/skin'), JSON.stringify({ old, puts }));
      await p.unroute('**/api/roots/lab/skin');
      puts.length = 0;
      await p.route('**/api/roots/lab/settings', async (rt) => { const resp = await rt.fetch().catch(() => null); const d = resp ? await resp.json().catch(() => null) : null; await rt.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...(d || {}), reachable: false }) }); });
      await go('/roots/lab/settings', '[data-testid="skin-theme"]');
      await p.waitForTimeout(2000);
      const off = await p.evaluate(() => { const cs = [...document.querySelectorAll('[data-testid="skin-theme"]')]; return { n: cs.length, disabled: cs.filter((c) => c.disabled).length }; });
      await p.locator('[data-testid="skin-theme"]').first().click({ force: true, timeout: 3000 }).catch(() => {});
      await p.waitForTimeout(1000);
      chk(`(r10, ${tag}) K4 a root that is off: every card is disabled, a tap sends nothing and queues nothing`, off.n >= 8 && off.disabled === off.n && puts.length === 0, JSON.stringify({ off, puts }));
      await p.unroute('**/api/roots/lab/settings');
      p.off('request', onReq);
    }
    // (r8/item 7) /trunk is unskinned with any skin worn by any root: lab wears a pack too
    if (!flagOff) {
      await setLabSkin({ id: null });
      await setLabSkin({ id: packs[cfg.pack].id, sha256: packs[cfg.pack].sha, look: null, theme: null });
      await go('/trunk', 'body');
      await p.waitForTimeout(1500);
      const tk2 = await p.evaluate(() => { const h = document.documentElement; return { ui: h.getAttribute('data-ui'), skinAttr: [...h.attributes].map((a) => a.name).filter((n) => /skin|^data-ui$/.test(n)).length, inline: (h.getAttribute('style') || '').includes('--oz-'), els: document.querySelectorAll('[data-skin], [data-skin-main], .oz-skin-stage').length }; });
      chk(`(r8, ${tag}) /trunk is unskinned while lab wears a skin too (home wears ${set})`, !tk2.ui && tk2.skinAttr === 0 && !tk2.inline && tk2.els === 0, JSON.stringify(tk2));
      await setLabSkin({ id: null });
    }
    // (r8, M5) "roles", never "agents", in what the settings pages say (the feed's speaker pill "agent" is not one of them)
    const said = {};
    for (const u of ['/settings', `/roots/${ROOT}/settings`, `/session/${sidL}/settings`]) {
      await go(u, 'main h2, header');
      await p.waitForTimeout(2500);
      said[u] = await p.evaluate(() => [...document.body.innerText.matchAll(/.{0,24}\bagents?\b.{0,24}/gi)].map((m) => m[0].replace(/\s+/g, ' ')));
    }
    chk(`(r8, ${tag}) no "agents" in the visible text of /settings (MAIN's block included), a root's settings and a session's settings`, Object.values(said).every((a) => a.length === 0), JSON.stringify(said));
    // (r7, rev 3.1 P1/P6) MAIN's session settings are no page and no row any more: the old address replaces itself with the root's page at #main
    await go('/roots', '[data-testid="root-row"]');
    await p.goto(`${APP}/session/main/settings`, { waitUntil: 'domcontentloaded' });
    await urlIs(p, /^\/settings\/?$/);
    await p.waitForSelector('[data-testid="main-block"] h2', { timeout: 30000 }).catch(() => {});
    chk(`(r7, ${tag}) /session/main/settings opens the root's page /settings#main, and no "${ROOT} · settings ›" row exists on it`, /\/settings#main$/.test(p.url()) && (await p.getByText(/· settings ›/).count()) === 0 && (await p.getByTestId('root-settings-link').count()) === 0, p.url());
    await go(`/session/${sidL}/settings`, 'main h2');
    chk(`(r7, ${tag}) a normal session's settings stay its own page: name, role, runs on … and a delete block, no MAIN block, no such row`, (await p.getByTestId('main-block').count()) === 0 && (await p.getByTestId('root-settings-link').count()) === 0 && (await p.locator('main h2').allTextContents()).includes('session'), String(await p.locator('main h2').allTextContents()));
  };
  /** (r5) a card tap on /settings wears the home root at once — last in the arm: it changes home's world, which the arms above read */
  const homeCardArm = async (p, chk, { set }) => {
    const tag = set;
    const cfg = L_CFG[set];
    const go = async (u, sel) => { await p.goto(`${APP}${u}`, { waitUntil: 'domcontentloaded' }); await p.waitForSelector(sel, { timeout: 30000 }).catch(() => {}); await p.waitForTimeout(1500); };
    const chipT = (q) => cfg.world ? q.locator(`[data-testid="skin-theme"][data-skin="yggdrasil"][data-theme-id="${cfg.world}"]`) : q.locator(`[data-testid="skin-theme"][data-skin="${cfg.pack}"][data-theme-id="${cfg.theme}"]`);
    await go('/settings', '[data-testid="skin-theme"]');
    await p.waitForTimeout(1500);
    const before = await chipT(p).getAttribute('aria-pressed');
    await chipT(p).click();
    await p.waitForFunction((a) => document.querySelector(`[data-testid="skin-theme"][data-skin="${a.skin}"][data-theme-id="${a.t}"]`)?.getAttribute('aria-pressed') === 'true', { skin: cfg.world ? 'yggdrasil' : cfg.pack, t: cfg.world || cfg.theme }, { timeout: 10000 }).catch(() => {});
    chk(`(r5, ${tag}) /settings: a tap on a theme card wears it on the home root at once (the card is current)`, (await chipT(p).getAttribute('aria-pressed')) === 'true', `before ${before}`);
  };
  // the settings pages have no roots key (rev 3.x): the phone gets to /roots through the router (no reload), else a plain load
  const gotoRoots = async (q) => {
    const ok = await q.evaluate(() => { try { window.next.router.push('/roots'); return true; } catch { return false; } });
    if (!ok) await q.goto(`${APP}/roots`, { waitUntil: 'domcontentloaded' });
  };
  const lArms = async (p, chk, { set, label, settle, skinName, sidL }) => {
    const cfg = L_CFG[set];
    for (const n of [cfg.pack]) {
      await ensureInstalled(n);
    }
    const uiOf = (q) => q.evaluate(() => document.documentElement.getAttribute('data-ui') ?? 'plain');
    await rev3Arms(p, chk, { set, sidL });
    // (l5) the phone's back: nothing of this release adds a back key (checked per page above); the chip taps below are the rest of the picker
    // (l3) a chip tap wears skin + theme on THAT root at once; the root list's tile follows (the whole page when it is home)
    const bgOf = (q, sel) => q.evaluate((s) => getComputedStyle(document.querySelector(s)).getPropertyValue('--oz-bg').trim().toLowerCase(), sel);
    const chip = (q) => cfg.world ? q.locator(`[data-testid="skin-theme"][data-skin="yggdrasil"][data-theme-id="${cfg.world}"]`) : q.locator(`[data-testid="skin-theme"][data-skin="${cfg.pack}"][data-theme-id="${cfg.theme}"]`);
    // the world is kept across skins (rev 3.x), so lab's own world is set to another one first: the tap below has to change something
    if (cfg.world) await setLabSkin({ id: 'yggdrasil', theme: cfg.world === 'aether' ? 'drift' : 'aether' });
    await setLabSkin({ id: null });
    await p.goto(`${APP}/roots/lab/settings`, { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('[data-testid="skin-theme"]', { timeout: 30000 });
    await p.waitForTimeout(1000);
    const pressedBefore = await chip(p).getAttribute('aria-pressed');
    await chip(p).click();
    await p.waitForFunction((a) => document.querySelector(`[data-testid="skin-theme"][data-skin="${a.skin}"][data-theme-id="${a.t}"]`)?.getAttribute('aria-pressed') === 'true', { skin: cfg.world ? 'yggdrasil' : cfg.pack, t: cfg.world || cfg.theme }, { timeout: 10000 }).catch(() => {});
    chk('(l3) a chip tap on lab: the chip is on (the skin and its theme in one tap)', (await chip(p).getAttribute('aria-pressed')) === 'true' && pressedBefore !== 'true', `before ${pressedBefore}`);
    const t6 = Date.now();
    await p.waitForFunction((x) => (document.documentElement.getAttribute('data-ui') ?? 'plain') === x, set, { timeout: 6000 }).catch(() => {});
    chk(`(l6) lab's settings wears lab's own set (${set}) after the tap, no reload`, set === 'plain' || (await uiOf(p)) === set, `${await uiOf(p)} after ${Date.now() - t6} ms`);
    await gotoRoots(p);
    await p.waitForSelector('[data-testid="root-row"][data-root="lab"]', { timeout: 30000 });
    await p.waitForTimeout(1200);
    const tile = await p.evaluate(() => { const r = document.querySelector('[data-testid="root-row"][data-root="lab"]'); return { tileUi: r?.dataset.tileUi ?? null, theme: r?.getAttribute('data-theme') ?? null, bg: r ? getComputedStyle(r).getPropertyValue('--oz-bg').trim().toLowerCase() : null }; });
    chk(`(l3) the root list: lab's tile follows (no reload) — ${set === 'plain' ? 'its world is now ' + cfg.world : 'it wears ' + set + ' and ' + cfg.theme + ' (' + cfg.bg + ')'}`, set === 'plain' ? tile.theme === cfg.world : tile.tileUi === set && tile.bg === cfg.bg, JSON.stringify(tile));
    // home: from no skin, the same tap; the whole /roots page takes the new skin
    await setSkin(null);
    await p.goto(`${APP}/roots/${ROOT}/settings`, { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('[data-testid="skin-theme"]', { timeout: 30000 });
    await p.waitForTimeout(1000);
    await chip(p).click();
    await p.waitForFunction((a) => document.querySelector(`[data-testid="skin-theme"][data-skin="${a.skin}"][data-theme-id="${a.t}"]`)?.getAttribute('aria-pressed') === 'true', { skin: cfg.world ? 'yggdrasil' : cfg.pack, t: cfg.world || cfg.theme }, { timeout: 10000 }).catch(() => {});
    await p.waitForTimeout(800);
    await gotoRoots(p);
    await p.waitForSelector('[data-testid="root-row"]', { timeout: 30000 });
    await p.waitForTimeout(1500);
    const page = { ui: await uiOf(p), bg: await p.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--oz-bg').trim().toLowerCase()), whiteish: await p.evaluate(() => !!document.querySelector('.oz-white')) };
    chk(`(l3) home: the whole /roots page takes the new skin — ${set === 'plain' ? 'plain set, no stage' : set + ' + ' + cfg.theme + ' (' + cfg.bg + ')'}`, set === 'plain' ? page.ui === 'plain' : page.ui === set && page.bg === cfg.bg, JSON.stringify(page));
    await p.screenshot({ path: path.join(OUT, `x-${label.replace(/\W+/g, '-')}-roots-after.png`) });
    // (l8) a root that stores a theme its pack does not have (the old well-day) wears the pack's default, and that chip is on (no alias, no map).
    //      The brain refuses to STORE an unknown theme (400), so the stored word reaches the phone the way an older save would: in the tree answer.
    await setSkin(cfg.pack, set === 'plain' ? null : lookOf(cfg.pack), null);
    // rev 3.2: a stored id the pack lacks is worn by rule (a) — the pack's default when it fits this phone (light, here), else its first light theme: ink's
    // default is dark, so a light phone wears `paper` and the card on is "as the phone"; the one-theme packs wear their only theme
    await p.emulateMedia({ colorScheme: 'light' });
    const dflt = { plain: 'as-the-phone', soft: 'cream', edge: 'night' }[set];
    const dfltBg = { plain: '#f3efe6', soft: '#fdf5ea', edge: '#0a0a10' }[set];
    const treeRe = /\/api\/roots(\?.*)?$/;
    const wellDay = 'well-day';
    await p.route(treeRe, async (rt) => {
      const resp = await rt.fetch();
      const t = await resp.json().catch(() => null);
      if (t?.home?.skin && typeof t.home.skin === 'object') t.home.skin.theme = wellDay;
      await rt.fulfill({ response: resp, json: t });
    });
    await p.goto(`${APP}/roots/${ROOT}/settings`, { waitUntil: 'domcontentloaded' });
    await p.waitForSelector(`[data-testid="skin-theme"][data-skin="${cfg.pack}"]`, { timeout: 30000 });
    await p.waitForTimeout(2500);
    const l8 = await p.evaluate((pk) => ({ on: [...document.querySelectorAll(`[data-testid="skin-theme"][data-skin="${pk}"]`)].filter((e) => e.getAttribute('aria-pressed') === 'true').map((e) => e.dataset.themeId), bg: getComputedStyle(document.documentElement).getPropertyValue('--oz-bg').trim().toLowerCase() }), cfg.pack);
    chk(`(l8) a root storing well-day on ${cfg.pack} wears the theme rule (a) picks (${dflt}, ${dfltBg}): exactly that card is on and the page paints it`, l8.on.length === 1 && l8.on[0] === dflt && l8.bg === dfltBg, JSON.stringify(l8));
    await p.unroute(treeRe);
    await homeCardArm(p, chk, { set });
    // restore the arm's own state
    await setLabSkin({ id: null });
    await setSkin(skinName, skinName ? lookOf(skinName) : null);
  };
  // ── addendum 22 (owner 12-25 09:24, "the menu should be like that … and the name should be full caps"): a root's name in full caps in every
  //    header that carries it, by CSS alone; an ordinary title as typed; the default header on a 320 px phone; from a session the list's MAIN bar
  const capsAt = (p, sel) => p.evaluate((q) => { const e = document.querySelector(q); return e ? { tt: getComputedStyle(e).textTransform, text: e.textContent.trim(), aria: (e.closest('a') || e).getAttribute('aria-label') } : null; }, sel);
  const headGeo = (p) => p.evaluate(() => {
    const h = document.querySelector('header.oz-head');
    const t = h.querySelector('.oz-slug');
    const keys = [...h.querySelectorAll('.oz-hl > *, .oz-hk > *')].map((e) => { const r = e.getBoundingClientRect(); return { id: e.dataset.testid, x: Math.round(r.x * 10) / 10, r: Math.round(r.right * 10) / 10, w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10 }; });
    return { vw: innerWidth, sw: document.documentElement.scrollWidth, hsw: h.scrollWidth, hcw: h.clientWidth, keys, name: t.clientWidth, need: t.scrollWidth };
  });
  /** the header's name read as each of the owner's two longest root names: is it whole (not cut)? the text is put back */
  const wholeAs = (p, names) => p.evaluate((ns) => {
    const t = document.querySelector('header.oz-head .oz-slug');
    const a = t.querySelector('a');
    const keep = a.textContent;
    const out = ns.map((n) => { a.textContent = n; const r = document.createRange(); r.selectNodeContents(a); return { n, need: Math.ceil(r.getBoundingClientRect().width), room: t.clientWidth, cut: t.scrollWidth > t.clientWidth }; });
    a.textContent = keep;
    return out;
  }, names);
  /** the sessions key's badge against the key and its list icon: the badge's size, how far its edges stand from the key's inner right /
   *  top / bottom edges, and the share of the icon's box it covers. `text`: the figures put in for the reading (React's node is kept) */
  const badgeAt = (p, text) => p.evaluate((t) => {
    const key = document.querySelector('header.oz-head [data-testid="sessions-key-header"]');
    const badge = key?.querySelector('[data-testid="sessions-badge"]');
    if (!badge) return null;
    const node = badge.firstChild;
    const keep = node.nodeValue;
    if (t) node.nodeValue = t;
    const k = key.getBoundingClientRect(), i = key.querySelector('svg').getBoundingClientRect(), g = badge.getBoundingClientRect();
    const border = parseFloat(getComputedStyle(key).borderRightWidth);
    const over = Math.max(0, Math.min(i.right, g.right) - Math.max(i.left, g.left)) * Math.max(0, Math.min(i.bottom, g.bottom) - Math.max(i.top, g.top));
    const n = (v) => Math.round(v * 10) / 10;
    const out = { text: node.nodeValue, w: n(g.width), h: n(g.height), font: getComputedStyle(badge).fontSize, right: n(g.right - (k.right - border)), bottom: n(g.bottom - (k.bottom - border)), top: n(g.top - (k.top + border)), share: n((100 * over) / (i.width * i.height)), key: [n(k.width), n(k.height)], icon: [n(i.width), n(i.height)], cut: badge.scrollWidth > badge.clientWidth };
    node.nodeValue = keep;
    return out;
  }, text);
  //    E2E_X_PART=head runs these alone (a red proof does not need the hour around them)
  const headerArms = async (p, chk, { set, skinName, sid }) => {
    const NAME = 'header.oz-head [data-testid="session-name-link"]';
    const TITLE = 'header.oz-head [data-testid="home-title"] h1';
    const go = async (u, sel) => { await p.goto(`${APP}${u}`, { waitUntil: 'domcontentloaded' }); await p.waitForSelector(sel, { timeout: 30000 }).catch(() => {}); await dismissAll(p); await p.waitForTimeout(1500); };
    await p.setViewportSize({ width: 360, height: 640 });
    // lab has a colour theme of its own picked (kept across skins): under a worn skin none of it may show
    await setLabSkin({ id: 'yggdrasil', theme: 'terminus' });
    if (set === 'plain') await setLabSkin({ id: null });
    // lab wears the same set while its pages are read
    if (skinName) await setLabSkin({ id: packs[skinName].id, sha256: packs[skinName].sha, look: lookOf(skinName), theme: null });
    const caps = async (label, url, sel, text, aria) => {
      await go(url, sel);
      const c = await capsAt(p, sel);
      chk(`(c2) a root's name in caps — ${label}: drawn uppercase, the text itself "${text}" and the link's name unchanged`, !!c && c.tt === 'uppercase' && c.text === text && (aria === undefined || c.aria === aria), JSON.stringify(c));
    };
    await caps('MAIN', '/session/main', NAME, ROOT, 'session settings');
    chk(`(c2) …read in the ${set} set`, ((await p.evaluate(() => document.documentElement.getAttribute('data-ui'))) ?? 'plain') === set);
    await go(`/session/${sid}`, NAME);
    const own = await capsAt(p, NAME);
    chk('(c3) an ordinary title as typed: a session\'s own name is not drawn in caps', !!own && own.tt === 'none' && own.text === sid && own.aria === 'session settings', JSON.stringify(own));
    await caps("home's list", `/${ROOT}`, TITLE, ROOT, `${ROOT} — settings`);
    await caps("a root's list", '/roots/lab', TITLE, 'lab', 'lab — settings');
    const proxyOf = async () => (await j(`${APP}/api/roots`))?.roots?.find((r) => r.id === 'lab')?.main_proxy;
    if (!(await proxyOf())) { await go('/roots', '[data-testid="root-row"][data-root="lab"]'); await p.locator('[data-testid="root-row"][data-root="lab"]').click(); await p.waitForTimeout(3000); }
    const proxy = await proxyOf();
    chk('setup: the lab root has a MAIN proxy', !!proxy, String(proxy));
    await caps("another root's MAIN", `/session/main-lab?id=${proxy}`, NAME, 'lab', 'session settings');
    // a browser that has never opened a list or the roots page: the home root's name is asked of the tree, and asked again when that fails
    // (here nobody answers /api/roots for 5 s). E2E_X_RED=onename: nobody ever answers → the name stays "main".
    if (set === 'plain') {
      const cx = await b.newContext({ ...devices['Pixel 7'], serviceWorkers: 'block' });
      const q = await cx.newPage();
      const t0 = Date.now();
      await q.route(/\/api\/roots(\?|$)/, (r) => (process.env.E2E_X_RED === 'onename' || Date.now() - t0 < 5000 ? r.fulfill({ status: 429, body: '{}' }) : r.continue()));
      await q.goto(`${APP}/session/main`, { waitUntil: 'domcontentloaded' });
      await q.waitForSelector(NAME, { timeout: 30000 }).catch(() => {});
      const early = await q.evaluate((s) => document.querySelector(s)?.textContent, NAME);
      const named = await q.waitForFunction(([s, n]) => document.querySelector(s)?.textContent === n, [NAME, ROOT], { timeout: 20000 }).then(() => true, () => false);
      chk('a fresh browser opens MAIN first and the roots do not answer at once: its name comes as soon as they do', early === 'main' && named, JSON.stringify({ early, now: await q.evaluate((s) => document.querySelector(s)?.textContent, NAME), ms: Date.now() - t0 }));
      await cx.close();
    }
    // owner 12-25 21:03: "should have same css as main session page" — a list's trunk key and name stand where its MAIN's stand, in the same
    // type and the same colours, under a header of the same height. E2E_X_RED=listname: the list's name in the type it had before (20 px).
    const headOf = async (url, sel) => {
      await go(url, sel);
      if (process.env.E2E_X_RED === 'listname') await p.evaluate(() => { const h = document.querySelector('[data-testid="home-title"] h1'); if (h) h.style.fontSize = '20px'; });
      // red "ownworld": the list's page box wears the root's own colour theme a second time, as it did before
      if (process.env.E2E_X_RED === 'ownworld') await p.evaluate(() => { const h = document.querySelector('header.oz-head'); if (document.querySelector('[data-testid="home-title"]')) h.closest('.min-h-dvh').setAttribute('data-theme', 'terminus'); });
      return p.evaluate((s) => {
        const n = (v) => Math.round(v * 10) / 10;
        const box = (r) => [n(r.x), n(r.y), n(r.width), n(r.height)];
        const a = document.querySelector(s);
        if (!a) return null;
        const words = document.createTreeWalker(a, NodeFilter.SHOW_TEXT).nextNode();
        const line = document.createRange();
        line.selectNodeContents(words);
        const cs = getComputedStyle(words.parentElement);
        const rk = document.querySelector('header.oz-head [data-testid="roots-key"]');
        const tap = getComputedStyle(rk, '::before');
        return { text: words.data, head: box(document.querySelector('header.oz-head').getBoundingClientRect()), roots: box(rk.getBoundingClientRect()), tap: [tap.content, tap.top, tap.bottom], name: box(line.getBoundingClientRect()), link: box(a.getBoundingClientRect()),
          type: [cs.fontFamily, cs.fontSize, cs.fontWeight, cs.letterSpacing, cs.textTransform, cs.color],
          vars: ['--oz-bg', '--oz-text', '--oz-dim', '--oz-border'].map((v) => cs.getPropertyValue(v).trim()) };
      }, sel);
    };
    for (const width of [360, 412]) {
      await p.setViewportSize({ width, height: 780 });
      for (const [who, mainUrl, listUrl] of [['home', '/session/main', `/${ROOT}`], ["a root's", `/session/main-lab?id=${proxy}`, '/roots/lab']]) {
        const m = await headOf(mainUrl, NAME);
        const l = await headOf(listUrl, TITLE.replace(/ h1$/, ''));
        if (width === 360 && who === 'home') await p.screenshot({ path: path.join(OUT, `x-${set}-listname.png`) });
        chk(`(list = MAIN, ${width} px) ${who} list: header, trunk key and name stand where its MAIN's stand, in the same type`, !!m && JSON.stringify(m) === JSON.stringify(l), JSON.stringify(m) === JSON.stringify(l) ? JSON.stringify(l) : `MAIN ${JSON.stringify(m)} ≠ list ${JSON.stringify(l)}`);
      }
    }
    await p.setViewportSize({ width: 360, height: 640 });
    await caps("a root's settings", '/roots/lab/settings', 'header.oz-head [data-testid="settings-title"] .uppercase', 'lab');
    await caps("a root's harnesses", '/roots/lab/harnesses', 'header.oz-head .uppercase', 'lab');
    await caps("a root's artifacts", '/roots/lab/artifacts', 'header.oz-head h1 .uppercase', 'lab');
    // soft's keys (C5, frame M7): 34 px wide, the header's full height to the tap, nothing dead between two neighbours
    const tapMap = () => p.evaluate(() => {
      const h = document.querySelector('header.oz-head').getBoundingClientRect();
      const ks = [...document.querySelectorAll('header.oz-head .oz-hk > *')];
      const at = (x, y) => document.elementFromPoint(x, y)?.closest('[data-testid]')?.getAttribute('data-testid') ?? null;
      const bad = [];
      for (const k of [...document.querySelectorAll('header.oz-head .oz-hl > *'), ...ks]) {
        const r = k.getBoundingClientRect();
        for (const y of [h.top + 2, h.bottom - 2]) if (at(r.x + r.width / 2, y) !== k.dataset.testid) bad.push({ key: k.dataset.testid, y: Math.round(y), hit: at(r.x + r.width / 2, y) });
      }
      for (let i = 1; i < ks.length; i++) {
        const a = ks[i - 1].getBoundingClientRect(), b = ks[i].getBoundingClientRect();
        const hit = at((a.right + b.left) / 2, a.y + a.height / 2);
        if (hit !== ks[i - 1].dataset.testid && hit !== ks[i].dataset.testid) bad.push({ gap: [ks[i - 1].dataset.testid, ks[i].dataset.testid], hit });
      }
      return { bad, w: [...document.querySelectorAll('header.oz-head .oz-hl > *, header.oz-head .oz-hk > *')].map((e) => Math.round(e.getBoundingClientRect().width)), head: Math.round(h.height) };
    });
    if (set === 'soft') {
      await go('/session/main', NAME);
      const t = await tapMap();
      chk('(c5) soft at 360 px: every header key is 34 px wide', t.w.length >= 5 && t.w.every((w) => w === 34), JSON.stringify(t.w));
      chk('(c5) no dead space: a tap anywhere down a key\'s column of the 56 px header, or between two neighbours, lands on a key', t.head === 56 && t.bad.length === 0, JSON.stringify(t));
    }
    // (320) the narrowest phone: MAIN and a session
    await p.setViewportSize({ width: 320, height: 640 });
    for (const [label, url] of [['MAIN', '/session/main'], ['a session', `/session/${sid}`]]) {
      await go(url, NAME);
      const g = await headGeo(p);
      const laid = g.sw <= g.vw && g.hsw <= g.hcw && g.keys.length >= 5 && g.keys.every((k, i) => k.w >= 28 && k.h >= 28 && k.x >= 0 && k.r <= g.vw && (i === 0 || k.x >= g.keys[i - 1].r));
      chk(`(320, ${label}) no horizontal overflow; five keys on screen, each at least 28×28, none overlapping; the name keeps ${g.name} px`, laid && g.name >= 48, JSON.stringify(g));
      if (set === 'soft') chk(`(c5) 320 px, ${label}: soft's keys are 28 px wide`, g.keys.every((k) => k.w === 28), JSON.stringify(g.keys.map((k) => k.w)));
      await p.screenshot({ path: path.join(OUT, `x-${set}-head320-${label.replace(/\W+/g, '-')}.png`), clip: { x: 0, y: 0, width: 320, height: 110 } });
    }
    await go('/session/main', NAME);
    const names = await wholeAs(p, ['thor', 'omarchy']);
    chk('(320) MAIN: THOR and OMARCHY stay whole beside the five keys', names.every((n) => !n.cut), JSON.stringify(names));
    if (set === 'soft') {
      // …and with the keyboard up: the figure stays in the text, the header has none (emulated keyboard, as group g)
      await zoomKeyboard(null, p, true);
      const face = await p.waitForSelector(stageSel, { timeout: 15000 }).then(() => true, () => false);
      await p.waitForTimeout(600);
      const f = await rect(p, stageSel);
      const inHead = await p.locator('header.oz-head .oz-skin-stage').count();
      const withFace = await wholeAs(p, ['thor', 'omarchy']);
      const g = await headGeo(p);
      chk('(c5) 320 px, keyboard up: the figure in the text, none in the header; five keys, THOR and OMARCHY whole, no overflow', face && !!f && f.w > 80 && f.w < 117 && f.y >= 56 && inHead === 0 && withFace.every((n) => !n.cut) && g.sw <= g.vw && g.hsw <= g.hcw, JSON.stringify({ f, withFace, g }));
      await p.screenshot({ path: path.join(OUT, `x-${set}-head320-face.png`), clip: { x: 0, y: 0, width: 320, height: 110 } });
      await zoomKeyboard(null, p, false);
    }
    // (c9) the asks badge: in edge it leaves the sessions icon readable; plain and soft keep the box they had (17 × 17, 7 px past the
    // key's inner top right corner)
    for (const w of [320, 390]) {
      await p.setViewportSize({ width: w, height: 640 });
      await go('/session/main', NAME);
      await p.getByTestId('sessions-badge').first().waitFor({ timeout: 30000 }).catch(() => {});
      const one = await badgeAt(p, null);
      const plus = await badgeAt(p, '9+');
      const two = await badgeAt(p, '28');
      if (set === 'edge') {
        chk(`(c9) ${w} px: with one figure the badge covers at most a quarter of the icon's box (${one?.share} %)`, !!one && one.text.length === 1 && one.share <= 25, JSON.stringify(one));
        chk(`(c9) ${w} px: 13 px high, 13 px wide, 9 px figures, flush with the key's bottom right corner`, !!one && one.h === 13 && one.w === 13 && one.font === '9px' && one.right === 0 && one.bottom === 0, JSON.stringify(one));
        for (const x of [plus, two]) chk(`(c9) ${w} px: "${x?.text}" grows to the left, at most 18 px, whole, still on the corner (${x?.w} px)`, !!x && x.w >= 13 && x.w <= 18 && x.h === 13 && !x.cut && x.right === 0 && x.bottom === 0, JSON.stringify(x));
        await p.screenshot({ path: path.join(OUT, `x-${set}-badge-${w}.png`), clip: { x: 0, y: 0, width: w, height: 70 } });
      } else chk(`(c9) ${w} px: ${set}'s badge is the box it was (17 × 17, 7 px past the inner top right corner)`, !!one && one.w === 17 && one.h === 17 && one.font === '10px' && one.right === 7 && one.top === -7, JSON.stringify(one));
    }
    await p.setViewportSize({ width: 360, height: 640 });
    // the sessions key on a session page: the entry before the list is that session, so the list's MAIN bar (every set has it) must not just go back
    {
      await go('/session/main', 'textarea');
      await dismissAll(p);
      await p.getByTestId('sessions-key-header').click();
      await urlIs(p, new RegExp(`^/${ROOT}/?$`));
      await p.locator('.oz-r1 .t', { hasText: 'header one' }).first().click();
      await urlIs(p, new RegExp(`^/session/${sid}/?$`));
      await p.waitForSelector('textarea', { timeout: 20000 });
      await p.getByTestId('sessions-key-header').click();
      const listed = await urlIs(p, new RegExp(`^/${ROOT}/?$`));
      await p.getByTestId('roots-hit').click({ timeout: 10000 }).catch(() => {});
      chk('(c1) a session\'s sessions key opens the list, and the MAIN bar there goes to MAIN (not back to the session)', listed && (await urlIs(p, /^\/session\/main\/?$/)), pathOf(p));
    }
    await setLabSkin({ id: null });
  };
  const arm = async (label, { skin, set }) => {
    if (process.env.E2E_X_ONLY && !process.env.E2E_X_ONLY.split(',').includes(set)) return; // a red proof runs one set
    const chk = (name, ok, detail = '') => check('x', `[${label}] ${name}`, ok, detail);
    await setSkin(skin, skin ? lookOf(skin) : null);
    const c = await phone(b);
    await c.addInitScript(() => localStorage.setItem('bifrost-door', 'v2'));
    await c.addInitScript(echoInit);
    await c.addInitScript(redInit, HEADER_RED);
    await c.addInitScript(navRedInit, NAV_RED);
    await c.addInitScript(tileRedInit, TILE_RED);
    await c.addInitScript(historyRedInit, { seedMode: SEED_RED, overlayMode: OVERLAY_RED });
    await c.addInitScript(barRedInit, BAR_RED);
    await c.addInitScript(lRedInit, L_RED);
    if (L_RED === 'stale') await c.route('**/api/roots/lab/skin', (r) => r.abort());
    // the red for "no look page": a look page that answers 200 (the way a built one would)
    if (L_RED === 'look') await c.route(/\/roots\/[^/]+\/look(\?.*)?$/, (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<html><body><main data-testid="root-skin-block">look</main></body></html>' }));
    if (process.env.E2E_X_PART === 'head') {
      await headerArms(await c.newPage(), chk, { set, skinName: skin, sid });
      await c.close();
      return;
    }
    // a cold phone: empty localStorage, straight onto /session/main (no root list before it) — `sessions` must open THIS root's list.
    // E2E_HOME_LOOKUP=old stands for the old lookup (localStorage only, no brain): the tree is refused to this page
    {
      const cc = await phone(b);
      await cc.addInitScript(() => localStorage.setItem('bifrost-door', 'v2'));
      if (process.env.E2E_HOME_LOOKUP === 'old') await cc.route('**/api/roots', (r) => r.abort());
      const q = await cc.newPage();
      await q.goto(`${APP}/session/main`, { waitUntil: 'domcontentloaded' });
      await q.waitForSelector('textarea', { timeout: 30000 });
      await dismissAll(q);
      await q.waitForTimeout(1500);
      const ls = await q.evaluate(() => localStorage.getItem('oz-home-root'));
      await q.getByTestId('sessions-key-header').click();
      const ok = await urlIs(q, new RegExp(`^/${ROOT}/?$`));
      chk('a cold phone (empty localStorage) on /session/main: the sessions icon opens this root\'s list, not the root list', ok, `${new URL(q.url()).pathname}, oz-home-root ${ls}`);
      await cc.close();
    }
    const p = await c.newPage();
    const settle = async () => { await p.waitForSelector('textarea', { timeout: 30000 }); await dismissAll(p); await p.waitForTimeout(1200); };
    const none = async (ids) => { const o = []; for (const id of ids) if ((await p.getByTestId(id).count()) && (await p.getByTestId(id).first().isVisible())) o.push(id); return o; };
    // a phone has been on the root list before (that is where it learns its home root's name for the list link)
    await p.goto(`${APP}/roots`, { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('[data-testid="root-row"]', { timeout: 30000 });
    await p.waitForTimeout(800);
    // (n3) the root list: every root a square tile, two per row, at 320 / 360 / 412 px — in this set
    if (set !== 'plain') await p.waitForFunction((u) => document.querySelector('[data-testid="root-row"][data-root="skin0"]')?.dataset.tileUi === u, set, { timeout: 30000 }).catch(() => {});
    for (const w of [320, 360, 412]) {
      await p.setViewportSize({ width: w, height: 640 });
      await p.waitForTimeout(700);
      const t = await p.evaluate(() => [...document.querySelectorAll('[data-testid="root-row"]')].map((r) => { const b = r.getBoundingClientRect(); return { root: r.dataset.root, ui: r.dataset.tileUi || 'plain', w: Math.round(b.width * 10) / 10, h: Math.round(b.height * 10) / 10, x: Math.round(b.x), y: Math.round(b.y) }; }));
      const cols = new Set(t.map((r) => r.x)).size;
      const firstRow = t.filter((r) => r.y === t[0].y).length;
      chk(`(n3) ${w} px: every root is a square tile (|w−h| ≤ 1), two per row, ≥ 3 roots; home wears ${set}`, t.length >= 3 && t.every((r) => Math.abs(r.w - r.h) <= 1) && cols === 2 && firstRow === 2 && (t.find((r) => r.root === ROOT)?.ui ?? '') === set, JSON.stringify(t));
      if (w === 360) await p.screenshot({ path: path.join(OUT, `x-${label.replace(/\W+/g, '-')}-roots.png`) });
      // (n3) no word is cut: every text in a tile fits its box (scrollWidth ≤ clientWidth) and stays inside the square — as the roots are named, and with a long name put in
      const cut = () => p.evaluate(() => {
        const bad = [];
        for (const r of document.querySelectorAll('[data-testid="root-row"]')) {
          const tb = r.getBoundingClientRect();
          for (const e of r.querySelectorAll('*')) {
            if (![...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
            const eb = e.getBoundingClientRect();
            if (eb.width === 0) continue;
            if (e.scrollWidth > e.clientWidth + 0.5 || eb.right > tb.right + 0.5 || eb.bottom > tb.bottom + 0.5) bad.push(`${r.dataset.root}:${(e.className || e.tagName).toString().slice(0, 24)} "${e.textContent.trim().slice(0, 18)}" sw ${e.scrollWidth} cw ${e.clientWidth}`);
          }
        }
        return bad;
      });
      chk(`(n3) ${w} px: no word is cut in any tile (scrollWidth ≤ clientWidth, inside the square)`, (await cut()).length === 0, JSON.stringify(await cut()));
      const longName = await p.evaluate((roots) => {
        const out = [];
        for (const root of roots) {
          const r = document.querySelector(`[data-testid="root-row"][data-root="${root}"]`);
          const nm = r?.querySelector('.oz-tile-name, .oz-sq-name');
          if (!nm) continue;
          out.push({ root, keep: nm.textContent });
          nm.textContent = 'hydraziel-verylongname';
        }
        return out;
      }, [ROOT, 'moss']);
      await p.waitForTimeout(200);
      const cut2 = await cut();
      const sizes = await p.evaluate(() => [...document.querySelectorAll('[data-testid="root-row"]')].map((r) => { const b = r.getBoundingClientRect(); return Math.abs(b.width - b.height) <= 1; }));
      chk(`(n3) ${w} px: a long name ("hydraziel-verylongname") on the home tile (${set}) and the plain one is not cut and no tile grows`, longName.length === 2 && sizes.every(Boolean) && cut2.length === 0, JSON.stringify({ longName: longName.map((x) => x.root), sizes, cut2 }));
      await p.evaluate((keeps) => { for (const k of keeps) { const nm = document.querySelector(`[data-testid="root-row"][data-root="${k.root}"] :is(.oz-tile-name, .oz-sq-name)`); if (nm) nm.textContent = k.keep; } }, longName);
    }
    await p.setViewportSize({ width: 360, height: 640 });
    // (n3, dress) the set's exact tile dress (ADDENDUM-16 b): soft = radius 24 + a 54 px face · edge = cut 16 + a 3 px edge + a two-digit running count · plain = a flat square
    {
      const d = await p.evaluate((root) => {
        const r = document.querySelector(`[data-testid="root-row"][data-root="${root}"]`);
        if (!r) return null;
        const cs = getComputedStyle(r);
        const face = r.querySelector('.oz-tile-face')?.getBoundingClientRect();
        return { radius: cs.borderTopLeftRadius, clip: cs.clipPath, faceW: face ? Math.round(face.width) : null, faceH: face ? Math.round(face.height) : null, edgeW: getComputedStyle(r, '::before').width, cnt: r.querySelector('.oz-tile-count b')?.textContent.trim() ?? null };
      }, ROOT);
      const ok = !d ? false : set === 'soft' ? d.radius === '24px' && d.faceW === 54 && d.faceH === 54 : set === 'edge' ? /16px/.test(d.clip) && d.edgeW === '3px' && /^\d\d$/.test(d.cnt ?? '') : d.radius === '0px' && d.clip === 'none';
      chk(`(n3, dress) the home tile wears ${set === 'soft' ? 'soft: radius 24, face 54 px' : set === 'edge' ? 'edge: cut 16, edge 3 px, a two-digit running count' : 'plain: a flat square, no radius, no cut'}`, ok, JSON.stringify(d));
    }
    // ── MAIN
    await p.goto(`${APP}/session/main`, { waitUntil: 'domcontentloaded' });
    await settle();
    chk(`MAIN wears the set (${set})`, ((await p.evaluate(() => document.documentElement.getAttribute('data-ui'))) ?? 'plain') === set);
    const mx = await xs(p, ROW1);
    chk('(c1) MAIN header, left to right: roots · title … artifacts · search · sessions · ⋮', inOrder(mx, ROW1), JSON.stringify(mx));
    chk('(n1) MAIN: no back key of any shape in the page', (await backCount(p)) === 0, String(await backCount(p)));
    const vis0 = await none(barIds);
    chk('⋮ is closed by default: none of its keys is visible, no bar', vis0.length === 0 && (await BAR(p).count()) === 0, JSON.stringify(vis0));
    await p.screenshot({ path: path.join(OUT, `x-${label.replace(/\W+/g, '-')}-main-closed.png`) });
    await barKeys(p, chk, { set });
    await p.screenshot({ path: path.join(OUT, `x-${label.replace(/\W+/g, '-')}-main-open.png`) });
    chk('(c1) ⋮ open: the bar holds incognito · log · context and nothing else — no search key, no settings key', (await none(barIds)).length === 3 && (await BAR(p).locator('button, a').count()) === 3 && (await BAR(p).locator('[data-testid="search-key"]').count()) === 0 && (await p.getByTestId('settings-key').count()) === 0, JSON.stringify(await BAR(p).locator('button, a').evaluateAll((es) => es.map((e) => e.getAttribute('data-testid')))));
    // (b4) each of the two does what its old key did, and folds the bar
    await p.getByTestId('head-toggle').click();
    chk('(b4) show details opens the session\'s details', await p.getByTestId('head-more').waitFor({ timeout: 5000 }).then(() => true, () => false));
    chk('(b4) …and the key folds the bar', (await BAR(p).count()) === 0 && (await p.getByTestId('more-key').getAttribute('aria-expanded')) === 'false');
    await clickMore(p, 'head-toggle');
    chk('(b4) …and the same key hides them again', await p.getByTestId('head-more').waitFor({ state: 'detached', timeout: 5000 }).then(() => true, () => false));
    await clickMore(p, 'ctx-key');
    chk('(b4) what this session knows opens the context sheet', await p.getByTestId('ctx-sheet').waitFor({ timeout: 10000 }).then(() => true, () => false));
    chk('(b4) …and folds the bar', (await BAR(p).count()) === 0);
    await p.getByTestId('ctx-close').click();
    // (c1) search is a key of the row: one tap opens the box, the key shows on, a second tap closes it
    const sKey = p.locator('header.oz-head [data-testid="search-key"]');
    const sIn = p.locator('input[placeholder^="search"]');
    await sKey.click({ timeout: 8000 }).catch(() => {});
    chk('(c1) search opens from row 1, no ⋮ in between', await sIn.first().waitFor({ timeout: 5000 }).then(() => true, () => false) && (await sKey.getAttribute('aria-pressed')) === 'true' && (await BAR(p).count()) === 0);
    await sKey.click({ timeout: 8000 }).catch(() => {});
    chk('(c1) …and the same key closes it', await sIn.first().waitFor({ state: 'detached', timeout: 5000 }).then(() => true, () => false) && (await sKey.getAttribute('aria-pressed')) === 'false');
    // (r1) rev 3.0: MAIN's name is the way into MAIN's own session settings (there is no settings key in the bar)
    await p.getByRole('link', { name: 'session settings', exact: true }).click();
    chk('(r1) on MAIN the name opens the root\'s settings page /settings at #main (rev 3.1: one page per root, MAIN\'s settings its last block)', await urlIs(p, /^\/settings\/?$/) && new URL(p.url()).hash === '#main', p.url());
    await p.goBack();
    await settle();
    chk('(b4) …and the bar is folded when the page comes back', (await BAR(p).count()) === 0);
    // closing: ⋮ again, Esc (a tap elsewhere is no longer a way: there is no shade)
    await openMore(p);
    await p.getByTestId('more-key').click();
    chk('a tap on ⋮ again closes it', await BAR(p).waitFor({ state: 'detached', timeout: 3000 }).then(() => true, () => false));
    await openMore(p);
    await p.keyboard.press('Escape');
    chk('Esc closes it', await BAR(p).waitFor({ state: 'detached', timeout: 3000 }).then(() => true, () => false));
        // the sessions icon: opens the list, its badge is the asks count
    const key = p.getByTestId('sessions-key-header');
    let badge = null;
    for (let i = 0; i < 30; i++) {
      want = await asksNow();
      badge = (await p.getByTestId('sessions-badge').count()) ? (await p.getByTestId('sessions-badge').first().innerText()).trim() : null;
      if (badge === String(want) && want >= 1) break;
      await sleep(1000);
    }
    chk('the sessions icon\'s badge is the asks count', want >= 1 && badge === String(want), `badge ${badge} asks ${want}`);
    await key.click();
    chk('the sessions icon opens the session list', await urlIs(p, new RegExp(`^/${ROOT}/?$`)), pathOf(p));
    await p.waitForSelector('.oz-r1 .t', { timeout: 30000 }).catch(() => {});
    await p.waitForTimeout(1200);
    // ── the list
    const lx = await xs(p, ['roots-key']);
    chk('(n1) list header: the roots key, and no back key or pill of any shape (soft/edge/plain)', lx['roots-key'] != null && (await backCount(p)) === 0, JSON.stringify(lx) + ' back-ish ' + JSON.stringify(await backList(p)));
    chk('the list has no sessions key and no ⋮', (await p.getByTestId('sessions-key-header').count()) === 0 && (await p.getByTestId('more-key').count()) === 0);
    await p.screenshot({ path: path.join(OUT, `x-${label.replace(/\W+/g, '-')}-list.png`) });
    await p.getByTestId("roots-key").first().click();
    chk('the roots key on the list → the root list', await urlIs(p, /^\/roots\/?$/), pathOf(p));
    // ── a session
    await p.goto(`${APP}/session/${sid}`, { waitUntil: 'domcontentloaded' });
    await settle();
    const sx = await xs(p, ROW1);
    chk('(c1) a session header is MAIN\'s: roots · title … artifacts · search · sessions · ⋮, no back key of any shape', inOrder(sx, ROW1) && (await backCount(p)) === 0, JSON.stringify(sx) + ' back-ish ' + JSON.stringify(await backList(p)));
    const hrefs = await p.evaluate(() => ({ art: document.querySelector('header.oz-head [data-testid="artifacts-key"]')?.getAttribute('href'), list: document.querySelector('header.oz-head [data-testid="sessions-key-header"]')?.getAttribute('href') }));
    chk('(c1) a home session\'s artifacts key returns to that session, its sessions key leads to this root\'s list', hrefs.art === `/artifacts?from=${sid}` && hrefs.list === `/${ROOT}`, JSON.stringify(hrefs));
    const sv = await none(barIds);
    chk('a session\'s ⋮ is closed by default too', sv.length === 0 && (await BAR(p).count()) === 0, JSON.stringify(sv));
    await p.getByRole('link', { name: 'session settings', exact: true }).click();
    chk('(r1) a session\'s name → its session settings', await urlIs(p, new RegExp(`^/session/${sid}/settings/?$`)), pathOf(p));
    await p.goBack();
    await settle();
    chk('(b1) a session\'s bar: incognito · log · context, no "session settings" key, no search', await openMore(p).then(async () => (await BAR(p).getByRole('button', { name: /settings|search/i }).count()) === 0 && (await BAR(p).getByRole('button').count()) === 3));
    await p.getByTestId('more-key').click();
    await p.screenshot({ path: path.join(OUT, `x-${label.replace(/\W+/g, '-')}-session.png`) });
    // (b3) on a session with messages: the first message moves down by the bar's height
    await p.goto(`${APP}/session/${ask.id}`, { waitUntil: 'domcontentloaded' });
    await settle();
    await p.waitForSelector('[data-mid]', { timeout: 20000 }).catch(() => {});
    await barFlow(p, chk, { set });
    await p.goto(`${APP}/session/${sid}`, { waitUntil: 'domcontentloaded' });
    await settle();
    await p.getByTestId("roots-key").first().click();
    chk('the roots key in a session → the root list', await urlIs(p, /^\/roots\/?$/), pathOf(p));
    // (n1) the app's own pages (ADDENDUM-16 a): settings, profiles, devices, artifacts, requests, a root's settings / harnesses / roles, a session's settings — none draws a back key
    for (const u of ['/settings', '/settings/profiles', '/devices', '/artifacts', '/requests', `/roots/${ROOT}/settings`, `/roots/${ROOT}/harnesses`, `/roots/${ROOT}/roles`, `/session/${sid}/settings`]) {
      await p.goto(`${APP}${u}`, { waitUntil: 'domcontentloaded' });
      await p.waitForSelector('header.oz-head', { timeout: 30000 }).catch(() => {});
      await p.waitForTimeout(1200);
      chk(`(n1) ${u}: a header, and no back key of any shape`, (await p.locator('header.oz-head').count()) > 0 && (await backCount(p)) === 0, pathOf(p) + ' ' + JSON.stringify(await backList(p)));
    }
    // (n2c) back closes what is open on top of the page and the page stays (ADDENDUM-16 c): ⋮, its sheets, the artifacts viewer — one history entry each
    {
      await p.goto(`${APP}/roots`, { waitUntil: 'domcontentloaded' });
      await p.waitForSelector('[data-testid="root-row"]', { timeout: 30000 });
      await p.goto(`${APP}/session/main`, { waitUntil: 'domcontentloaded' });
      await settle();
      const nav = () => p.evaluate(() => ({ n: navigation.entries().length, i: navigation.currentEntry.index, path: location.pathname, m: window.__same ?? null }));
      await p.evaluate(() => { window.__same = 1; });
      const n0 = await nav();
      await openMore(p);
      await p.waitForTimeout(250);
      const n1 = await nav();
      chk('(b5, n2c) the bar open takes one history entry', n1.n === n0.n + 1 && n1.i === n0.i + 1, JSON.stringify({ n0, n1 }));
      await p.goBack();
      const closed = await BAR(p).waitFor({ state: 'detached', timeout: 5000 }).then(() => true, () => false);
      const n2 = await nav();
      chk('(b5, n2c) the phone\'s back with the bar open closes it and stays on the page (same URL, same document)', closed && n2.path === '/session/main' && n2.m === 1 && n2.i === n0.i, JSON.stringify({ closed, n0, n2 }));
      // a close by its own key leaves nothing behind
      await openMore(p);
      await p.waitForTimeout(200);
      await p.keyboard.press('Escape');
      await BAR(p).waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
      await p.waitForTimeout(600);
      const n3 = await nav();
      chk('(n2c) ⋮ closed by Esc: its entry is popped with it (the walk is as before: same index)', n3.i === n0.i && n3.path === '/session/main', JSON.stringify({ n0, n3 }));
      // the name → settings is a plain push: one back returns to the page, the bar closed
      await p.getByRole('link', { name: 'session settings', exact: true }).click();
      await urlIs(p, /^\/session\/main\/settings\/?$/);
      await p.waitForTimeout(500);
      const ns = await nav();
      await p.goBack();
      await urlIs(p, /^\/session\/main\/?$/);
      await settle();
      const nb = await nav();
      chk('(n2c) the name → settings, then back: the page again (no stale bar entry in between), bar closed', ns.i === n0.i + 1 && nb.path === '/session/main' && nb.i === n0.i && (await BAR(p).count()) === 0, JSON.stringify({ n0, ns, nb }));
      // a ⋮ sheet: what this session knows (context), details, search
      for (const [id, up, label] of [['ctx-key', 'ctx-sheet', 'the context sheet'], ['head-toggle', 'head-more', 'the details'], ['search-key', 'input[placeholder^="search"]', 'search']]) {
        if (id === 'search-key') await p.locator('header.oz-head [data-testid="search-key"]').click({ timeout: 8000 }).catch(() => {});
        else await clickMore(p, id);
        const sel = up.includes('[') ? p.locator(up).first() : p.getByTestId(up);
        const opened = await sel.waitFor({ timeout: 5000 }).then(() => true, () => false);
        await p.waitForTimeout(250);
        await p.goBack();
        const gone = await sel.waitFor({ state: 'detached', timeout: 5000 }).then(() => true, () => false);
        await p.waitForTimeout(300);
        const nq = await nav();
        chk(`(n2c) back with ${label} open closes it and stays on the page`, opened && gone && nq.path === '/session/main' && nq.m === 1 && nq.i === n0.i && (await BAR(p).count()) === 0, JSON.stringify({ opened, gone, n0, nq }));
      }
      // the artifacts viewer
      fs.mkdirSync(ART, { recursive: true });
      fs.writeFileSync(path.join(ART, 'rev28-viewer.md'), '# viewer\n\nrev 2.8 overlay proof\n');
      await p.goto(`${APP}/roots`, { waitUntil: 'domcontentloaded' });
      await p.waitForSelector('[data-testid="root-row"]', { timeout: 30000 });
      await p.goto(`${APP}/artifacts`, { waitUntil: 'domcontentloaded' });
      await p.waitForSelector('[data-testid="artifacts-view"]', { timeout: 30000 });
      await p.evaluate(() => { window.__same = 1; });
      await p.getByRole('button', { name: /^all( \d+)?$/ }).click();
      const art0 = await nav();
      await p.locator('[data-testid="artifact-row"][data-name="rev28-viewer.md"]').click({ timeout: 20000 });
      const vOpen = await p.getByTestId('artifact-viewer').waitFor({ timeout: 10000 }).then(() => true, () => false);
      await p.waitForTimeout(250);
      const art1 = await nav();
      await p.goBack();
      const vGone = await p.getByTestId('artifact-viewer').waitFor({ state: 'detached', timeout: 5000 }).then(() => true, () => false);
      const art2 = await nav();
      chk('(n2c) back with the artifacts viewer open closes it: the gallery stays (one entry for the viewer, none left behind)', vOpen && vGone && art1.n === art0.n + 1 && art2.path === '/artifacts' && art2.m === 1 && art2.i === art0.i && (await backCount(p)) === 0, JSON.stringify({ vOpen, vGone, art0, art1, art2 }));
      fs.unlinkSync(path.join(ART, 'rev28-viewer.md'));
    }
    // (n2) the phone's back walks session → list → MAIN → roots (each a real entry, none replaced)
    await p.goto(`${APP}/roots`, { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('[data-testid="root-row"]', { timeout: 30000 });
    await p.goto(`${APP}/session/main`, { waitUntil: 'domcontentloaded' });
    await settle();
    await p.getByTestId('sessions-key-header').click();
    await urlIs(p, new RegExp(`^/${ROOT}/?$`));
    await p.waitForSelector('.oz-r1 .t', { timeout: 30000 }).catch(() => {});
    await p.locator('.oz-r1 .t', { hasText: 'header one' }).first().click();
    await urlIs(p, new RegExp(`^/session/${sid}/?$`));
    await p.waitForSelector('textarea', { timeout: 20000 });
    await p.goBack();
    const toList = await urlIs(p, new RegExp(`^/${ROOT}/?$`));
    await p.goBack();
    const toMain = await urlIs(p, /^\/session\/main\/?$/);
    await p.goBack();
    const toRoots = await urlIs(p, /^\/roots\/?$/);
    chk('(n2) the phone\'s back walks session → its list → MAIN → the root list, one entry each', toList && toMain && toRoots, `${toList} ${toMain} ${toRoots} ${pathOf(p)}`);
    await p.goto(`${APP}/session/main`, { waitUntil: 'domcontentloaded' });
    await settle();
    await p.getByTestId('roots-key').first().click({ timeout: 8000 }).catch(() => {});
    chk('the roots key on MAIN → the root list', await urlIs(p, /^\/roots\/?$/), pathOf(p));
    // (n2, cold) a deep link opened first (empty history): the missing parents are seeded ONCE (ADDENDUM-16 c) — raw replaceState to the parent, then a push of the page —
    // and the phone's back walks them soft (a replace into the seed, no reload): session → its list → MAIN → roots
    {
      const coldPage = async () => {
        const cc = await phone(b);
        await cc.addInitScript(() => localStorage.setItem('bifrost-door', 'v2'));
        await cc.addInitScript(historyRedInit, { seedMode: SEED_RED, overlayMode: OVERLAY_RED });
        const q = await cc.newPage();
        await q.goto(`${APP}/session/${sid}`, { waitUntil: 'domcontentloaded' });
        await q.waitForSelector('textarea', { timeout: 30000 });
        await dismissAll(q);
        return { cc, q };
      };
      const seeded = (q, v = 'seeded') => q.waitForFunction((x) => window.__ozSeed?.seed === x && window.__ozSeed?.for === location.pathname, v, { timeout: 20000 }).then(() => true, () => false);
      const paths = (q) => q.evaluate(() => navigation.entries().map((e) => new URL(e.url).pathname.replace(/(.)\/$/, '$1')));
      const { cc, q } = await coldPage();
      chk('(n2, cold) a session URL opened first: its list is seeded under it', await seeded(q), await q.evaluate(() => window.__ozSeed?.seed ?? 'none'));
      await q.evaluate(() => { window.__same = 1; });
      const e0 = await paths(q);
      chk('(n2, cold) …the entries are [its list, the session]: seeded once, nothing else', JSON.stringify(e0) === JSON.stringify([`/${ROOT}`, `/session/${sid}`]), JSON.stringify(e0));
      chk('(n2, cold) the deep link has no back key to be stuck behind', (await backCount(q)) === 0 && pathOf(q) === `/session/${sid}`, pathOf(q));
      const stepBack = async (re, next) => { await q.goBack(); const ok = await urlIs(q, re); const sd = next ? await seeded(q) : true; return ok && sd; };
      const toList = await stepBack(new RegExp(`^/${ROOT}/?$`), true);
      const e1 = await paths(q);
      const toMain = await stepBack(/^\/session\/main\/?$/, true);
      const toRoots = await stepBack(/^\/roots\/?$/, false);
      const e2 = await paths(q);
      chk('(n2, cold) goBack ×3 walks session → its list → MAIN → the root list', toList && toMain && toRoots, `${toList} ${toMain} ${toRoots} ${pathOf(q)} entries ${JSON.stringify(e0)} → ${JSON.stringify(e1)} → ${JSON.stringify(e2)}`);
      chk('(n2, cold) …every step a soft replace into the seed: the page was never reloaded (its own script state lives)', (await q.evaluate(() => window.__same ?? null)) === 1);
      await q.getByTestId('roots-key').count();
      await cc.close();
    }
    // (n2b) a reload does not seed again: reload a session URL twice, then goBack ×3 lands on the root list, not twice on the list
    {
      const cc = await phone(b);
      await cc.addInitScript(() => localStorage.setItem('bifrost-door', 'v2'));
      await cc.addInitScript(historyRedInit, { seedMode: SEED_RED, overlayMode: OVERLAY_RED });
      const q = await cc.newPage();
      await q.goto(`${APP}/session/${sid}`, { waitUntil: 'domcontentloaded' });
      await q.waitForSelector('textarea', { timeout: 30000 });
      await q.waitForFunction(() => window.__ozSeed?.seed === 'seeded', null, { timeout: 20000 }).catch(() => {});
      for (let i = 0; i < 2; i++) {
        await q.reload({ waitUntil: 'domcontentloaded' });
        await q.waitForSelector('textarea', { timeout: 30000 });
        await q.waitForFunction(() => !!window.__ozSeed, null, { timeout: 20000 }).catch(() => {});
        await q.waitForTimeout(800);
      }
      const ent = await q.evaluate(() => navigation.entries().length);
      const seedAfter = await q.evaluate(() => window.__ozSeed?.seed ?? 'none');
      const walk = [];
      for (let i = 0; i < 3; i++) {
        await q.goBack().catch(() => {});
        await q.waitForTimeout(1500);
        walk.push(new URL(q.url()).pathname.replace(/(.)\/$/, '$1'));
      }
      chk('(n2b) a session URL reloaded twice still has the two entries it was seeded with (a reload seeds nothing)', ent === 2 && seedAfter === 'warm', `entries ${ent} seed ${seedAfter}`);
      chk('(n2b) …and goBack ×3 ends on the root list, not twice on the list', walk[0] === `/${ROOT}` && walk[1] === '/session/main' && walk[2] === '/roots', JSON.stringify(walk));
      await cc.close();
    }
    await lArms(p, chk, { set, label, settle, skinName: skin, sidL: sid });
    await headerArms(p, chk, { set, skinName: skin, sid });
    await c.close();
  };
  try {
    await arm('plain · no skin', { skin: null, set: 'plain' });
    await arm('soft · Mochi', { skin: 'softface', set: 'soft' });
    await arm('edge · Vanta', { skin: 'edgebar', set: 'edge' });
    if (process.env.E2E_X_PART) return;
    // (b6) the three bars differ pairwise: computed look and the pixels of the bar's own box
    {
      const L = BARLOOK;
      const sig = (l) => JSON.stringify([l.display, l.justify, l.borderB, l.radius, l.keyW, l.keyH, l.keyBorder, l.stroke, l.cap, l.cols, l.edge]);
      const sets = ['plain', 'soft', 'edge'];
      const pairs = [['plain', 'soft'], ['plain', 'edge'], ['soft', 'edge']];
      const have = sets.every((x) => L[x]);
      check('x', '(b6) the look differs per set, pairwise: plain ≠ soft ≠ edge ≠ plain, by computed style AND by the pixels of the bar\'s box', have && pairs.every(([a, b2]) => sig(L[a]) !== sig(L[b2]) && L[a].sha !== L[b2].sha), JSON.stringify(Object.fromEntries(sets.map((x) => [x, L[x] && { sig: sig(L[x]).slice(0, 80), sha: L[x].sha }]))));
    }
    // (b6) flag off: a skin chosen but the device key oz-skin=off → the plain bar, as the plain app has it
    {
      await setSkin('softface', lookOf('softface'));
      const c = await phone(b);
      await c.addInitScript(() => { localStorage.setItem('bifrost-door', 'v2'); localStorage.setItem('oz-skin', 'off'); });
      await c.addInitScript(lRedInit, L_RED);
      const p = await c.newPage();
      const chk = (name, ok, detail = '') => check('x', `[flag off · oz-skin=off] ${name}`, ok, detail);
      await p.goto(`${APP}/session/main`, { waitUntil: 'domcontentloaded' });
      await p.waitForSelector('textarea', { timeout: 30000 });
      await dismissAll(p);
      await p.waitForTimeout(1200);
      const ui = (await p.evaluate(() => document.documentElement.getAttribute('data-ui'))) ?? 'plain';
      chk('the page is the plain set', ui === 'plain', ui);
      const keep = { ...BARLOOK };
      await barKeys(p, chk, { set: 'plain' });
      chk('(b6) the plain bar: the same look as the plain arm (computed style equal)', JSON.stringify({ ...BARLOOK.plain, box: undefined, sha: undefined }) === JSON.stringify({ ...keep.plain, box: undefined, sha: undefined }), JSON.stringify({ off: BARLOOK.plain.display + BARLOOK.plain.justify, plain: keep.plain.display + keep.plain.justify }));
      // rev 3.0, flag off too: items 1, 2, 4, 7, 8, 9 — the name links, no gear, requests + refresh, MAIN names its root, the words, no back key, /trunk bare
      await rev3Arms(p, chk, { set: 'plain', sidL: sid, flagOff: true });
      await c.close();
    }
  } finally {
    await setSkin(null);
    for (const id of [sid, ask.id]) await j(`${APP}/api/session/${id}`, { method: 'DELETE' }).catch(() => {});
  }
}

// ───────────────────────── y · H7: the app-wide header, flag off (addendum 15 ruling) ─────────────────────────
// No skin chosen. Per page (root list, MAIN, session list, a session, artifacts, session settings) the candidate is set against the
// branch point (BASE): (1) pixels identical OUTSIDE the header's own bounding box (measured per page, in both builds, never a fixed number);
// (2) the header's keys per page (H1); (3) ⋮ closed by default, opened it holds exactly the three keys. Control: skins on still differs.
// Allowed differences (named; everything else is pixel-identical, 2-level tolerance), by page:
//   every page with a header (root list, a root's list, MAIN, a session, /roots, session settings): the header's own box (measured per page, in both builds) —
//     the owner's changes inside it: the home title is the home root's name (rev 3.1 item 2), no back key anywhere (item 6), MAIN's name is the root's name (item 1),
//     settings headers are the title only (item 7);
//   /roots: the tile list (rev 2.8);
//   a session's settings: the live "reachable N ms" readout (a declared hole, named in its line);
//   /settings, /roots/<root>/settings: NOT a whole-page compare (the new blocks shift everything under them): the blocks both builds share (about, rows,
//     this host, remove) are compared element by element, snapped to whole pixels; the named differences are the skin block (heading `skin`, replaces `theme`),
//     the MAIN block (new, last) and a header with no key — one arm names them and nothing else.
// Test-side red flags: E2E_BAND_PAD=40 (the band widened past the header box → the band-is-the-box arm fails),
//   E2E_HEADER_RED=outside (a session key drawn outside ⋮ → (3) fails; same flag as group x),
//   E2E_FLAGOFF_RED=chip (the old bare `.oz-chip` rule back in the candidate → the pixel arm fails where the app's own chips are: MAIN's listen chip, the transcript's file chip),
//   E2E_FLAGOFF_RED=band (a 40×6 px mark INSIDE the live tree band's box, candidate only → the session-list pixel arm fails: the band is in the compare, not a hole),
//   E2E_FLAGOFF_RED=flicker (a 10×10 box outside the header whose colour alternates per load between the page's own ground and magenta, candidate only → the arm "the page paints stably (≤ 64 noise pixels)" fails: a flicker is never masked as noise),
//   E2E_FLAGOFF_RED=setblock (a 40×6 px mark inside each compared settings block, candidate only → every block arm of /settings and the root pages fails),
//   E2E_FLAGOFF_RED=named (the MAIN block taken out in the candidate → the named-differences arm of the settings pages fails),
//   E2E_FLAGOFF_RED=content (a 40×6 px mark at the foot of the page, outside every allowed box (header, ⋮, tile list), in the candidate only → (1) fails: the pixel arm has teeth).
const BAND_PAD = Number(process.env.E2E_BAND_PAD || 0);
const NOISE_MAX = 64;
const FLAGOFF_RED = process.env.E2E_FLAGOFF_RED || '';
let flickN = 0;
async function groupY(b) {
  await setSkin(null);
  // the app serves its roots tree from a short cache: the candidate must see NO skin before the first page loads (the branch point never sees one)
  for (let i = 0; i < 90 && (await worn()); i++) await sleep(1000);
  // …and a fresh phone must SEE none: a cleared skin is still dressed on a new page for up to a minute (the app's skin cache), arriving late (after ~5 s)
  let clean = false;
  for (let i = 0; i < 20 && !clean; i++) {
    const c = await phone(b);
    const p = await c.newPage();
    await p.goto(`${APP}/session/main`, { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('textarea', { timeout: 30000 });
    await p.waitForTimeout(8000);
    clean = await p.evaluate(() => !document.documentElement.getAttribute('data-ui') && !document.querySelector('[data-testid^="skin"]') && document.querySelector('textarea')?.placeholder === 'message…');
    await c.close();
  }
  check('y', 'setup: no skin is worn on the home root, and a fresh phone sees none (8 s after load)', !(await worn()) && clean);
  const urlIs = (p, re) => p.waitForFunction((src) => new RegExp(src).test(location.pathname + location.search), re.source, { timeout: 20000 }).then(() => true, () => false);
  const mkS = async (title, agent) => (await j(`${APP}/api/session`, { method: 'POST', body: JSON.stringify({ name: title, agent }) })).id;
  const sid = await mkS('flagoff one', 'build');
  // MAIN with a conversation in it (a reply carries the `listen` chip): the plain app's own widgets are in the compare, not an empty page
  // (the way group x does it: a session on the engine "root" ends its turn with a QUESTION, MAIN reports it to the owner)
  const askY = await j(`${BRAIN}/session`, { method: 'POST', body: JSON.stringify({ title: 'flagoff asks', agent: 'build', engine: 'root' }) });
  await say(askY.id, 'reply verbatim: QUESTION: ship the blue skin or the green one? I suggest blue.');
  {
    let seen = false;
    for (let i = 0; i < 40 && !seen; i++) {
      await sleep(3000);
      const c = await phone(b);
      const p = await c.newPage();
      await p.goto(`${APP}/session/main`, { waitUntil: 'domcontentloaded' });
      await p.waitForSelector('textarea', { timeout: 30000 });
      await p.waitForTimeout(2500);
      seen = (await p.getByTestId('listen-chip').count()) > 0;
      await c.close();
    }
    check('y', 'setup: MAIN has a reply on it (the listen chip shows)', seen);
  }
  // MAIN gets a file chip too: the owner sends a file from the composer (a send straight to MAIN's brain route stays queued; the app's own path stores it), then wait until MAIN is quiet
  {
    const c0 = await phone(b);
    await c0.addInitScript(() => localStorage.setItem('bifrost-door', 'v2'));
    const p0 = await c0.newPage();
    await p0.goto(`${APP}/session/main`, { waitUntil: 'domcontentloaded' });
    await p0.waitForSelector('textarea', { timeout: 30000 });
    await dismissAll(p0);
    await p0.locator('input[type=file]').first().setInputFiles({ name: 'flagoff-notes.txt', mimeType: 'text/plain', buffer: Buffer.from('flag-off notes\nline two\n') });
    await p0.waitForTimeout(1500);
    await send(p0, 'my notes are attached');
    await p0.waitForTimeout(3000);
    await c0.close();
    const f = true;
    let chip = 0;
    let quiet = 0;
    for (let i = 0; i < 40 && quiet < 3; i++) {
      await sleep(3000);
      const c = await phone(b);
      const p = await c.newPage();
      await p.goto(`${APP}/session/main`, { waitUntil: 'domcontentloaded' });
      await p.waitForSelector('textarea', { timeout: 30000 });
      await p.waitForTimeout(2500);
      chip = await p.getByTestId('msg-file').count();
      const busy = await p.locator('[aria-label="working"]').count();
      quiet = chip > 0 && !busy ? quiet + 1 : 0;
      await c.close();
    }
    check('y', 'setup: MAIN carries a file chip beside its reply, and is quiet (three looks, 3 s apart)', !!f && chip > 0 && quiet >= 3, `file ${!!f} chips ${chip} quiet ${quiet}`);
  }
  const boxOf = (p) => p.evaluate(() => { const h = document.querySelector('header.oz-head'); if (!h) return null; const r = h.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; });
  const keyIds = ['roots-key', 'back-key', 'list-back', 'artifacts-key', 'search-key', 'sessions-key-header', 'more-key'];
  const keysOf = (p) =>
    p.evaluate((ids) => {
      const h = document.querySelector('header.oz-head');
      const out = {};
      if (!h) return out;
      for (const id of ids) {
        const e = h.querySelector(`[data-testid="${id}"]`);
        const r = e?.getBoundingClientRect();
        if (r && r.width > 0 && r.height > 0) out[id] = Math.round(r.x);
      }
      const t = h.querySelector('.oz-slug');
      const tr = t?.getBoundingClientRect();
      if (tr && tr.width > 0) out.title = Math.round(tr.x);
      return out;
    }, keyIds);
  const shot = async (base, spec, via = null) => {
    const c = await phone(b);
    await c.addInitScript(() => localStorage.setItem('bifrost-door', 'v2')); // the walked door, both builds alike
    if (!base) {
      await c.addInitScript(redInit, HEADER_RED);
      await c.addInitScript(tileRedInit, TILE_RED);
      // the leak this group once caught: the soft tile's bare `.oz-chip` rule (before it was scoped under .oz-tile-body) restored in the candidate only
      if (FLAGOFF_RED === 'chip')
        await c.addInitScript(() => addEventListener('DOMContentLoaded', () => { const st = document.createElement('style'); st.textContent = ".oz-chip{display:inline-block;margin-top:6px;font-size:11.5px;font-weight:700;padding:2px 10px;border-radius:999px;background:color-mix(in srgb,var(--oz-dim) 12%,transparent);color:var(--oz-dim)}"; document.head.appendChild(st); }));
      // a mark INSIDE the live tree band's box (the region this group once declared a hole): the compare has teeth there
      if (FLAGOFF_RED === 'band')
        await c.addInitScript(() => setInterval(() => { const b = document.querySelector('.oz-band'); if (b && !b.querySelector('.red-mark')) { const d = document.createElement('div'); d.className = 'red-mark'; d.style.cssText = 'position:absolute;left:30px;top:30px;width:40px;height:6px;background:#f0f;pointer-events:none'; b.appendChild(d); } }, 50));
      // item 16: a 10×10 box outside the header whose colour alternates per load between the page's own background (what the base paints there)
      // and magenta: the self-disagreement sets would mask it (some load of the candidate equals some load of the base) — the noise cap must not
      if (FLAGOFF_RED === 'flicker')
        await c.addInitScript((on) => addEventListener('DOMContentLoaded', () => { const d = document.createElement('div'); d.style.cssText = `position:fixed;left:150px;top:560px;width:10px;height:10px;z-index:99999;pointer-events:none;${on ? 'background:#f0f' : 'background:transparent'}`; document.body.appendChild(d); }), ++flickN % 2 === 1);
      if (FLAGOFF_RED === 'content')
        await c.addInitScript(() => addEventListener('DOMContentLoaded', () => { const d = document.createElement('div'); d.style.cssText = 'position:fixed;left:150px;top:606px;width:40px;height:6px;background:#f0f;z-index:99999;pointer-events:none'; document.body.appendChild(d); }));
    }
    // the flag-off paths: `?skin=off` on the URL, or the device key oz-skin=off. BOTH builds take the path: the base of slice H is the release
    // head, which has skins itself (a base without them ignores both)
    if (via?.key) await c.addInitScript((k) => localStorage.setItem('oz-skin', k), via.key);
    const p = await c.newPage();
    await p.goto((base ? BASE : APP) + spec.url + (via?.suffix ? (spec.url.includes('?') ? '&' : '?') + via.suffix : ''), { waitUntil: 'domcontentloaded' });
    await p.waitForSelector(spec.ready, { timeout: 30000 });
    await dismissAll(p);
    await p.waitForTimeout(4000);
    // a mic key still dim is a page still connecting to voice: both builds alike get up to 10 s more. One that stays dim is compared as it is
    await p.waitForFunction(() => { const m = document.querySelector('[data-testid="composer-mic"]'); return !m || !m.classList.contains('opacity-50'); }, null, { timeout: 10000 }).catch(() => {});
    // a live readout that is never the same twice (settings: "reachable 4 ms") is a declared hole in the compare, named in the line
    const hole = spec.volatile
      ? await p.evaluate((src) => { const re = new RegExp(src); const all = []; for (const e of document.querySelectorAll('body *')) { if (e.children.length) continue; if (!re.test(e.textContent || '')) continue; const r = e.getBoundingClientRect(); all.push({ x: Math.floor(r.x) - 2, y: Math.floor(r.y) - 2, w: Math.ceil(r.width) + 4, h: Math.ceil(r.height) + 4 }); } return all; }, spec.volatile.source)
      : [];
    const wear = await p.evaluate(async () => { const t = await fetch('/api/roots', { cache: 'no-store' }).then((r) => r.json()).catch(() => null); return { ui: document.documentElement.getAttribute('data-ui'), stage: document.querySelectorAll('[data-testid^="skin"]').length, treeSkin: t?.home?.skin?.id ?? null, ls: localStorage.getItem('oz-skin'), ph: document.querySelector('textarea')?.placeholder, hit: (() => { const e = document.elementFromPoint(180, 150); return e ? e.tagName.toLowerCase() + '.' + (e.getAttribute('class') || '').slice(0, 40) + '#' + (e.getAttribute('data-testid') || '') + ' in ' + (e.closest('[data-testid]')?.getAttribute('data-testid') || '') : null; })() }; });
    const listen = await p.getByTestId('listen-chip').count();
    const flat = await p.evaluate(() => ({ stage: !!document.querySelector('[data-testid^="skin-"]'), htmlStyle: document.documentElement.getAttribute('style') || '', htmlAttrs: Array.from(document.documentElement.attributes).map((a) => a.name).sort().join(',') }));
    const hdr = await boxOf(p);
    const keys = await keysOf(p);
    const png = path.join(OUT, `y-${base ? 'base' : 'cand'}-${spec.name.replace(/\W+/g, '-')}-${Date.now()}.png`);
    // the live tree band at the top of a list is IN the compare (no hole): animations are frozen alike in both builds below, and the
    // pixel arm ignores 1-2 level anti-aliasing; E2E_FLAGOFF_RED=band puts a mark inside its box to show the arm sees it
    await p.screenshot({ path: png, animations: 'disabled' }); // the working dot breathes: frozen alike in both builds
    const fresh = await boxOf(p);
    // full-precision geometry of the live band, its art and the header: a sub-pixel shift shows up here before it shows in a pixel
    const geo = await p.evaluate(() => { const r = (e) => { if (!e) return null; const b = e.getBoundingClientRect(); return [b.x, b.y, b.width, b.height].map((v) => +v.toFixed(4)); }; const band = document.querySelector('.oz-band'); return { band: r(band), svg: r(band && band.querySelector('svg')), head: r(document.querySelector('header.oz-head')), dpr: devicePixelRatio, scroll: [document.documentElement.scrollWidth, window.scrollY], sig: [...document.querySelectorAll('.oz-band .sig')].map((e) => { const c = getComputedStyle(e); return [c.opacity, c.strokeDashoffset, c.animationName, c.animationPlayState].join('/'); }).join(' '), at: [[347, 54], [346, 55]].map(([x, y]) => { const e = document.elementFromPoint(x, y); if (!e) return null; const c = getComputedStyle(e); const hd = document.querySelector('header.oz-head'); return [e.tagName.toLowerCase() + '.' + String(e.getAttribute('class') || '').slice(0, 30), c.boxShadow.slice(0, 30), c.outlineStyle, !!(hd && hd.contains(e))].join('|'); }), headShadow: getComputedStyle(document.querySelector('header.oz-head') || document.body).boxShadow.slice(0, 40), theme: document.documentElement.getAttribute('data-theme'), font: getComputedStyle(document.body).fontFamily.slice(0, 40) }; });
    // the root list's own region (rev 2.8: every root a square tile, app-wide — the one place the list differs from the branch point on purpose):
    // measured per build (the list, and the page header whose ← key is gone with the back keys), its pixels and text are out of the compare; everything around it is in
    const regSels = spec.regions || [];
    const reg = [];
    for (const sel of regSels) {
      const r1 = await p.evaluate((q) => { const e = document.querySelector(q); if (!e) return null; const r = e.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y + scrollY), w: Math.round(r.width), h: Math.round(r.height) }; }, sel);
      if (r1) reg.push(r1);
    }
    await p.addStyleTag({ content: 'header.oz-head, header.oz-head * { visibility: hidden !important; }' + regSels.map((q) => ` ${q}, ${q} * { visibility: hidden !important; }`).join('') });
    const text = await p.evaluate(() => document.body.innerText.replace(/\b\d+\s?(s|m|h) ago\b/g, 'N ago').replace(/\b\d+s\b/g, 'Ns'));
    await p.addStyleTag({ content: 'header.oz-head, header.oz-head * { visibility: visible !important; }' + regSels.map((q) => ` ${q}, ${q} * { visibility: visible !important; }`).join('') });
    const pop = await p.evaluate(() => ({
      roots: document.querySelectorAll('[data-testid="root-row"]').length,
      rs: Array.from(document.querySelectorAll('[data-rs]')).map((e) => e.getAttribute('data-rs')),
      code: document.querySelectorAll('pre').length,
      img: document.querySelectorAll('img[src*="pop-shot"]').length,
      file: document.querySelectorAll('[data-testid="msg-file"]').length,
      question: /QUESTION/.test(document.body.innerText),
      text: document.body.innerText,
    }));
    return { c, p, png, hdr, fresh, geo, keys, pop, reg, backish: await p.evaluate(backishIn), text: spec.volatile ? text.replace(/\b\d+\s?ms\b/g, 'N ms') : text, hole, wear, listen, flat };
  };
  /** pixels that differ by more than 2 levels on a channel outside the bands (rects), as a fraction of the pixels outside; 1-2 level deltas are anti-aliasing: counted as `soft`, never a failure */
  /** indices of the pixels (outside the rects) that two shots of the SAME build paint differently: renderer noise, not the build */
  const noisePixels = (a, bb, rects) => {
    const { PNG } = require(process.env.PW.replace(/playwright$/, 'pngjs'));
    const A = PNG.sync.read(fs.readFileSync(a));
    const B = PNG.sync.read(fs.readFileSync(bb));
    const out = new Set();
    if (A.width !== B.width || A.height !== B.height) return out;
    for (let y = 0; y < A.height; y++)
      for (let x = 0; x < A.width; x++) {
        if (rects.some((r) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h)) continue;
        const i = (y * A.width + x) * 4;
        if (A.data[i] !== B.data[i] || A.data[i + 1] !== B.data[i + 1] || A.data[i + 2] !== B.data[i + 2]) out.add(y * A.width + x);
      }
    return out;
  };
  /** pixels (outside the rects) where some shot of A and some shot of B agree within 2 levels on every channel, though the first pair does not: renderer noise */
  const matchedPixels = (as, bs, rects) => {
    const { PNG } = require(process.env.PW.replace(/playwright$/, 'pngjs'));
    const rd = (f) => PNG.sync.read(fs.readFileSync(f));
    const A = as.map(rd), B = bs.map(rd);
    const out = new Set();
    const w = A[0].width, h = A[0].height;
    if (A.concat(B).some((x) => x.width !== w || x.height !== h)) return out;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        if (rects.some((r) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h)) continue;
        const i = (y * w + x) * 4;
        const d0 = Math.max(Math.abs(A[0].data[i] - B[0].data[i]), Math.abs(A[0].data[i + 1] - B[0].data[i + 1]), Math.abs(A[0].data[i + 2] - B[0].data[i + 2]));
        if (d0 <= 2) continue;
        outer: for (const a of A) for (const b of B) if (Math.max(Math.abs(a.data[i] - b.data[i]), Math.abs(a.data[i + 1] - b.data[i + 1]), Math.abs(a.data[i + 2] - b.data[i + 2])) <= 2) { out.add(y * w + x); break outer; }
      }
    return out;
  };
  const pixOutside = (a, bb, rects, skip = null) => {
    const { PNG } = require(process.env.PW.replace(/playwright$/, 'pngjs'));
    const A = PNG.sync.read(fs.readFileSync(a));
    const B = PNG.sync.read(fs.readFileSync(bb));
    if (A.width !== B.width || A.height !== B.height) return { frac: 1, n: -1, outside: 0 };
    let n = 0, soft = 0, outside = 0;
    const rowsDiff = new Set();
    for (let y = 0; y < A.height; y++)
      for (let x = 0; x < A.width; x++) {
        if (rects.some((r) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h)) continue;
        outside++;
        if (skip && skip.has(y * A.width + x)) continue;
        const i = (y * A.width + x) * 4;
        const d = Math.max(Math.abs(A.data[i] - B.data[i]), Math.abs(A.data[i + 1] - B.data[i + 1]), Math.abs(A.data[i + 2] - B.data[i + 2]));
        if (d > 2) (n++, rowsDiff.add(y));
        else if (d > 0) soft++; // 1-2 levels on a channel: anti-aliasing under load (counted and reported, never a failure)
      }
    return { frac: n / Math.max(1, outside), n, soft, outside, rows: rowsDiff };
  };
  const BARIDS = ['ctx-key', 'head-toggle']; // the bar's two keys (rev 3.0: no settings key; addendum 22: search is in the row)
  // the header a session page carries, MAIN's and every other's (addendum 22 C1)
  const SESSION_KEYS = { has: ['roots-key', 'artifacts-key', 'search-key', 'sessions-key-header', 'more-key'], not: ['back-key', 'list-back'], order: ['roots-key', 'title', 'artifacts-key', 'search-key', 'sessions-key-header', 'more-key'], more: true };
  const pages = [
    { name: 'root list', url: '/roots', ready: '[data-testid="root-row"][data-root="moss"]', regions: ['[data-testid="roots-list"]', '[data-testid="roots-sheet"] > header'], keys: null, populated: (q) => q.roots >= 3 },
    { name: 'MAIN', url: '/session/main', ready: 'textarea', populated: (q, listen) => listen > 0 && q.file >= 1 && q.question, keys: SESSION_KEYS },
    { name: 'session list', url: `/${ROOT}`, ready: '.oz-r1 .t', populated: (q) => ['pop working', 'pop failed', 'pop asks', 'failed'].every((t) => q.text.includes(t)), keys: { has: ['roots-key'], not: ['back-key', 'list-back', 'search-key', 'sessions-key-header', 'more-key'], order: ['roots-key'], more: false } },
    { name: 'a session', url: `/session/${sid}`, ready: 'textarea', keys: SESSION_KEYS },
    { name: 'a session with messages', url: '/session/pop-transcript?id=ses_poptranscript', ready: 'textarea', populated: (q) => q.code >= 1 && q.img >= 1 && q.file >= 1, keys: SESSION_KEYS },
    { name: 'artifacts', url: '/artifacts', ready: 'header.oz-head', keys: { has: [], not: ['roots-key', 'more-key', 'sessions-key-header'], order: [], more: false } },
    // (/settings is left out on purpose: it prints the build's own version line, which differs between the two builds by definition)
    { name: 'devices', url: '/devices', ready: 'header.oz-head', keys: { has: [], not: ['roots-key', 'more-key', 'sessions-key-header'], order: [], more: false } },
    // a root's own list (rev 3.x: its title is a link; no back key): the compare is the header box and nothing else
    { name: 'a root\'s list', url: '/roots/lab', ready: '.oz-r1 .t, [data-testid="root-view"]', keys: { has: ['roots-key'], not: ['back-key', 'list-back', 'search-key', 'sessions-key-header', 'more-key'], order: ['roots-key'], more: false } },
    // a session's own settings page (rev 3.1: the component is shared with MAIN's block; a normal session's page is the same page as before)
    { name: 'session settings', url: `/session/${sid}/settings`, ready: 'header.oz-head', volatile: /reachable \d+\s?ms/, keys: { has: [], not: ['roots-key', 'more-key', 'sessions-key-header'], order: [], more: false } },
  ];
  try {
    // the three flag-off paths: no skin chosen · a skin chosen, `?skin=off` · a skin chosen, the device key oz-skin=off (the control below: nothing off)
    const flagOffPaths = [
      { label: 'no skin chosen', via: null, setup: async () => {} },
      { label: 'skin chosen, ?skin=off', via: { suffix: 'skin=off' }, setup: async () => { await ensureInstalled('duo'); await setSkin('duo', 'alpha'); } },
      { label: 'skin chosen, device key oz-skin=off', via: { key: 'off' }, setup: async () => {} },
    ];
    for (const fp of flagOffPaths) {
    if (process.env.E2E_Y_PATHS && !process.env.E2E_Y_PATHS.split(',').includes(fp.label)) continue;
    await fp.setup();
    for (const spec of pages) {
      if (process.env.E2E_Y_PAGES && !process.env.E2E_Y_PAGES.split(',').includes(spec.name)) continue;
      const chk = (name, ok, detail = '') => check('y', `[${fp.label}] [${spec.name}] ${name}`, ok, detail);
      const base = await shot(true, spec, fp.via);
      await base.c.close();
      const cand = await shot(false, spec, fp.via);
      // (1) the band is the header's own box, in both builds; pixels outside it are identical
      const mk = (h) => (h ? [{ x: h.x, y: h.y, w: h.w, h: h.h + BAND_PAD }] : []);
      const holes = [...base.hole, ...cand.hole];
      const bands = [...mk(base.hdr), ...mk(cand.hdr), ...holes, ...base.reg, ...cand.reg];
      const same = (a, f) => (!a && !f) || (a && f && Math.abs(a.x - f.x) <= 1 && Math.abs(a.y - f.y) <= 1 && Math.abs(a.w - f.w) <= 1 && Math.abs(a.h - f.h) <= 1);
      const bandIsBox = (h, f) => (!h && !f) || (h && f && same({ ...h, h: h.h + BAND_PAD }, f));
      if (spec.name === 'MAIN') chk('MAIN has a reply on it with the listen chip (the compare covers the app\'s own widgets)', cand.listen > 0 && base.listen > 0, `listen chips: base ${base.listen}, cand ${cand.listen}`);
      if (spec.name === 'session list') chk('the candidate\'s rows carry the three states (working · asks · failed)', ['working', 'asks', 'failed'].every((k) => cand.pop.rs.includes(k)), JSON.stringify(cand.pop.rs));
      if (spec.populated) chk('the page is populated, in both builds (root list 3 roots · MAIN reply + listen chip + file chip + the QUESTION card · list working/asks/failed rows · transcript code block + image + file chip)', spec.populated(base.pop, base.listen) && spec.populated(cand.pop, cand.listen), `base ${JSON.stringify({ ...base.pop, text: undefined })} listen ${base.listen}; cand ${JSON.stringify({ ...cand.pop, text: undefined })} listen ${cand.listen}`);
      chk('the band is the header\'s own bounding box (not wider), in both builds', bandIsBox(base.hdr, base.fresh) && bandIsBox(cand.hdr, cand.fresh) , `base ${JSON.stringify(base.hdr)}+${BAND_PAD} vs box ${JSON.stringify(base.fresh)}; cand ${JSON.stringify(cand.hdr)}+${BAND_PAD} vs box ${JSON.stringify(cand.fresh)}`);
      chk('the header box is the same size in both builds (nothing below moves)', same(base.hdr, cand.hdr), `${JSON.stringify(base.hdr)} vs ${JSON.stringify(cand.hdr)}`);
      let px = pixOutside(base.png, cand.png, bands);
      // the same build can paint a few anti-aliased edge pixels two ways on two loads (measured: base vs base, geometry identical to 4 decimals).
      // On a difference only, shoot each build once more and take out the pixels a build disagrees with ITSELF on — counted and reported, never the rest
      let noisy = 0;
      if (px.n > 0) {
        // (a few edge pixels flip between two values: a diff is noise when SOME load of the base paints what SOME load of the candidate paints, within 2 levels;
        //  a real difference — a mark, a shifted edge — is the same on every load and never matches)
        const bs = [base.png], cs = [cand.png];
        for (let k = 0; k < 3; k++) {
          const b2 = await shot(true, spec, fp.via); await b2.c.close(); bs.push(b2.png);
          const c2 = await shot(false, spec, fp.via); await c2.c.close(); cs.push(c2.png);
        }
        const noise = new Set([...noisePixels(bs[0], bs[1], bands), ...noisePixels(cs[0], cs[1], bands), ...matchedPixels(bs, cs, bands)]);
        noisy = noise.size;
        // the cap (master item 16): more than NOISE_MAX such pixels on one page is a flicker or an animation, never "renderer noise" — it is not masked, it fails
        const calm = noise.size <= NOISE_MAX;
        const rowsN = [...new Set([...noise].map((i) => Math.floor(i / 360)))].sort((a, b) => a - b);
        chk(`the page paints stably (≤ ${NOISE_MAX} noise pixels)`, calm, `${noise.size} pixel${noise.size === 1 ? '' : 's'} that some load of a build paints two ways${noise.size ? `; first rows ${rowsN.slice(0, 8).join(',')}${rowsN.length > 8 ? '…' : ''}` : ''}`);
        px = pixOutside(base.png, cand.png, bands, calm ? noise : null);
      } else {
        chk(`the page paints stably (≤ ${NOISE_MAX} noise pixels)`, true, '0 pixels: the first two loads agree');
      }
      chk('pixels outside the header band equal the branch point', px.frac === 0, `geo base ${JSON.stringify(base.geo)} cand ${JSON.stringify(cand.geo)} · ${px.n} of ${px.outside} differ by more than 2 levels${noisy ? ` (after taking out ${noisy} pixels a build paints two ways on two loads)` : ''} (${(px.frac * 100).toFixed(3)} %; ${px.soft} more by 1-2 levels, anti-aliasing, not counted), band ${JSON.stringify(bands)}${' · cand wears ' + JSON.stringify(cand.wear)}${holes.length ? ' (the last ' + holes.length + ' are live latency readouts, not the header)' : ''}${px.n > 0 ? ', rows ' + [...px.rows].slice(0, 6).join(',') + '…' : ''}`);
      chk('the text outside the header equals the branch point', base.text === cand.text, base.text === cand.text ? '' : (() => { const A = base.text.split('\n'), B = cand.text.split('\n'); const i = A.findIndex((l, k) => l !== B[k]); return `line ${i}: ${JSON.stringify(A[i])} vs ${JSON.stringify(B[i])}`; })());
      chk('no stage, <html> carries no skin style and the branch point\'s attributes', !cand.flat.stage && !/--oz-bg/.test(cand.flat.htmlStyle) && base.flat.htmlAttrs === cand.flat.htmlAttrs, JSON.stringify({ base: base.flat.htmlAttrs, cand: cand.flat }));
      chk('(n1) no back key of any shape on the page (back-key, list-back, roots-close, .oz-back, .oz-backkey), flag off', cand.backish.length === 0, JSON.stringify(cand.backish));
      if (spec.name === 'root list') {
        // (n3) flag off too: every root a square tile (|w−h| ≤ 1), two per row, at 320 / 360 / 412 px
        for (const w of [320, 360, 412]) {
          await cand.p.setViewportSize({ width: w, height: 640 });
          await cand.p.waitForTimeout(700);
          const t = await cand.p.evaluate(() => [...document.querySelectorAll('[data-testid="root-row"]')].map((r) => { const b = r.getBoundingClientRect(); return { root: r.dataset.root, ui: r.dataset.tileUi || 'plain', w: Math.round(b.width * 10) / 10, h: Math.round(b.height * 10) / 10, x: Math.round(b.x), y: Math.round(b.y) }; }));
          const cols = new Set(t.map((r) => r.x)).size;
          chk(`(n3) ${w} px: every root is a square tile (|w−h| ≤ 1), two per row, ≥ 3 roots, none dressed`, t.length >= 3 && t.every((r) => Math.abs(r.w - r.h) <= 1 && r.ui === 'plain') && cols === 2 && t.filter((r) => r.y === t[0].y).length === 2, JSON.stringify(t));
        }
        await cand.p.setViewportSize({ width: 360, height: 640 });
      }
      // (2) the header's keys
      const w = spec.keys;
      if (w) {
        const miss = w.has.filter((k) => cand.keys[k] == null);
        const extra = w.not.filter((k) => cand.keys[k] != null);
        const ord = w.order.every((k, i) => cand.keys[k] != null && (i === 0 || cand.keys[k] > cand.keys[w.order[i - 1]]));
        chk(`header keys: ${w.order.join(' · ') || '(none of the new header\'s keys)'}`, !miss.length && !extra.length && ord, `missing ${JSON.stringify(miss)} extra ${JSON.stringify(extra)} x ${JSON.stringify(cand.keys)}`);
      }
      // (3) ⋮ closed by default; opened: exactly the three
      const p = cand.p;
      const vis = async (id) => (await p.getByTestId(id).count()) > 0 && (await p.getByTestId(id).first().isVisible());
      if (w?.more) {
        const shown = [];
        for (const id of BARIDS) if (await vis(id)) shown.push(id);
        chk('⋮ is closed by default (no bar, neither of its keys visible)', (await BAR(p).count()) === 0 && !shown.length, JSON.stringify(shown));
        await p.getByTestId('more-key').click();
        await BAR(p).waitFor({ timeout: 5000 }).catch(() => {});
        const got = await BAR(p).locator('[data-testid]').evaluateAll((es) => es.map((e) => e.getAttribute('data-testid')).sort());
        chk('⋮ opened holds exactly the two keys (log, context; search is in the row) and no text', JSON.stringify(got) === JSON.stringify([...BARIDS].sort()), JSON.stringify(got));
      } else if (w) {
        chk('no ⋮ on this page', (await p.getByTestId('more-key').count()) === 0);
      }
      await cand.c.close();
    }
    // the settings pages (rev 3.1, master "Group y"): their blocks are compared one element at a time. The base is the release head (slice H),
    // which has the skin block and the MAIN block itself; the named differences are the `models` block (where the "models ›" row and the voice
    // block were) and MAIN's block without "if it runs out" and "model". The version line ("bifrost · <version>") differs
    // between two builds by definition and is hidden in both.
    if (!process.env.E2E_Y_PAGES || process.env.E2E_Y_PAGES.split(',').includes('settings')) {
      const rowsSel = '[data-testid="root-rows-block"]';
      const settingsPages = [
        { name: '/settings', url: '/settings', ready: 'header.oz-head', blocks: [{ name: 'about', sel: 'main section:has(> h2:text-is("about"))' }, { name: 'rows', sel: 'main section:has([data-testid="harnesses-link"])' }] },
        { name: `/roots/${ROOT}/settings`, url: `/roots/${ROOT}/settings`, ready: '[data-testid="root-settings"]', blocks: [{ name: 'rows', sel: rowsSel }, { name: 'this host', sel: '[data-testid="root-info-block"]' }] },
        { name: '/roots/lab/settings', url: '/roots/lab/settings', ready: '[data-testid="root-settings"]', blocks: [{ name: 'rows', sel: rowsSel }, { name: 'this host', sel: '[data-testid="root-info-block"]' }, { name: 'remove', sel: '[data-testid="root-danger-block"]' }] },
      ];
      const take = async (base, sp, sel, via) => {
        const c = await phone(b);
        await c.addInitScript(() => localStorage.setItem('bifrost-door', 'v2'));
        if (via?.key) await c.addInitScript((k) => localStorage.setItem('oz-skin', k), via.key);
        const q = await c.newPage();
        await q.goto((base ? BASE : APP) + sp.url + (via?.suffix ? '?' + via.suffix : ''), { waitUntil: 'domcontentloaded' });
        await q.waitForSelector(sp.ready, { timeout: 30000 });
        await q.waitForTimeout(4500);
        await q.addStyleTag({ content: '*, *::before, *::after { animation: none !important; transition: none !important; caret-color: transparent !important; }' });
        // reds, candidate only: `named` takes the MAIN block out (the named-differences arm must see it gone); `setblock` is a 40×6 mark inside the compared block
        if (!base && FLAGOFF_RED === 'named') await q.evaluate(() => document.querySelector('[data-testid="main-block"]')?.remove());
        const info = await q.evaluate(() => {
          for (const li of document.querySelectorAll('.oz-kv li')) if (/bifrost/i.test(li.textContent || '')) li.style.visibility = 'hidden';
          // named difference: the "models ›" row is gone (the `models` block says it all); out of the base too, before the shot
          document.querySelector('[data-testid="models-link"]')?.closest('li')?.remove();
          const h2 = [...document.querySelectorAll('main > section > h2, main > div > section > h2')].map((x) => x.textContent.trim());
          return { h2, skin: document.querySelector('[data-testid="root-skin-block"] > h2')?.textContent.trim() ?? null, main: !!document.querySelector('[data-testid="main-block"]'), keys: document.querySelector('header.oz-head')?.querySelectorAll('a, button').length ?? -1, ui: document.documentElement.getAttribute('data-ui') };
        });
        const png = path.join(OUT, `y-set-${base ? 'base' : 'cand'}-${(sp.name + '-' + sel).replace(/\W+/g, '-').slice(0, 60)}-${Date.now()}.png`);
        const n = await q.locator(sel).count();
        // the block sits at a fractional page offset (the blocks above it differ by builds): the same box paints its text a pixel off. Both builds are
        // snapped to whole pixels first, so the compare is of the block, not of where it happens to stand
        const snapBlock = () => q.locator(sel).evaluate((e) => { const r = e.getBoundingClientRect(); const dy = Math.ceil(r.top + scrollY) - (r.top + scrollY); const dx = Math.ceil(r.left + scrollX) - (r.left + scrollX); if (dy > 0.001 || dx > 0.001) { e.style.position = 'relative'; e.style.top = dy + 'px'; e.style.left = dx + 'px'; } });
        if (n === 1) await snapBlock();
        if (n === 1 && !base && FLAGOFF_RED === 'setblock') await q.locator(sel).evaluate((e) => { e.style.position = 'relative'; const d = document.createElement('div'); d.style.cssText = 'position:absolute;left:30px;top:8px;width:40px;height:6px;background:#f0f'; e.appendChild(d); });
        // the page above may still settle after the snap (the block is then a fraction off again and its shot one row taller): snap and shoot again,
        // both builds alike, until the block stood on whole pixels before and after the shot (5 tries; then it is compared as it is)
        for (let k = 0; n === 1 && k < 5; k++) {
          await q.locator(sel).screenshot({ path: png, animations: 'disabled' });
          const off = await q.locator(sel).evaluate((e) => { const r = e.getBoundingClientRect(); const f = (v) => Math.abs(v - Math.round(v)); return Math.max(f(r.top + scrollY), f(r.left + scrollX)); });
          if (off < 0.01) break;
          await q.locator(sel).evaluate((e) => { e.style.top = ''; e.style.left = ''; });
          await snapBlock();
        }
        await c.close();
        return { png: n === 1 ? png : null, n, info };
      };
      for (const sp of settingsPages) {
        const chk = (name, ok, detail = '') => check('y', `[${fp.label}] [${sp.name}] ${name}`, ok, detail);
        let first = null;
        for (const bl of sp.blocks) {
          const bs = await take(true, sp, bl.sel, fp.via);
          const cs = await take(false, sp, bl.sel, fp.via);
          first = first || { b: bs.info, c: cs.info };
          const both = bs.png && cs.png;
          let px = both ? pixOutside(bs.png, cs.png, []) : { frac: 1, n: -1, outside: 0, soft: 0, rows: new Set() };
          let noisy = 0;
          if (both && px.n > 0) {
            const B = [bs.png], C = [cs.png];
            for (let k = 0; k < 3; k++) { B.push((await take(true, sp, bl.sel, fp.via)).png); C.push((await take(false, sp, bl.sel, fp.via)).png); }
            const noise = new Set([...noisePixels(B[0], B[1], []), ...noisePixels(C[0], C[1], []), ...matchedPixels(B, C, [])]);
            noisy = noise.size;
            chk(`${bl.name}: the block paints stably (≤ ${NOISE_MAX} noise pixels)`, noise.size <= NOISE_MAX, `${noise.size} pixels`);
            px = pixOutside(bs.png, cs.png, [], noise.size <= NOISE_MAX ? noise : null);
          }
          chk(`${bl.name}: the block both builds share is pixel-equal to the branch point (2-level tolerance)`, !!both && px.frac === 0, `${bs.n}/${cs.n} element(s); ${px.n} of ${px.outside} px differ by more than 2 levels${noisy ? ` (after taking out ${noisy} noise pixels)` : ''}; ${px.soft} more by 1-2 levels${px.n > 0 ? ', rows ' + [...px.rows].slice(0, 6).join(',') : ''}`);
        }
        // named differences: `models` right after the skin block (the voice block's place); MAIN's block has no "if it runs out" and no "model"
        const same = (h2) => h2.filter((h) => !['voice', 'models', 'if it runs out', 'model'].includes(h)).join();
        const c2 = first.c.h2;
        chk('the same blocks in both builds, in one order (skin block, then the models block, MAIN block last, a header with no key)', same(first.b.h2) === same(c2) && c2[c2.indexOf('skin') + 1] === 'models' && !c2.includes('voice') && first.b.skin === 'skin' && first.c.skin === 'skin' && first.b.main && first.c.main && first.b.keys === 0 && first.c.keys === 0, JSON.stringify(first));
      }
    }
    }
    // control: skins on still differs from the same page with skins off (the stage, the set): the compare can tell the two apart
    await ensureInstalled('duo');
    await setSkin('duo', 'alpha');
    const spec = pages[1];
    const base = await shot(true, spec, { key: 'off' });
    await base.c.close();
    const cand = await shot(false, spec);
    const px = pixOutside(base.png, cand.png, [...(base.hdr ? [base.hdr] : []), ...(cand.hdr ? [cand.hdr] : [])]);
    const stage = await cand.p.locator(stageSel).count();
    check('y', 'CONTROL: skins on, MAIN differs from the base with skins off outside the header (a stage, pixels)', !base.flat.stage && stage > 0 && px.frac > 0, `base stage ${base.flat.stage}, cand stage ${stage}, ${(px.frac * 100).toFixed(3)} % differ`);
    await cand.c.close();
    await setSkin(null);

    // every old key's function is still reachable (log, context, search, settings: group x, via ⋮, per set)
    {
      const c = await phone(b);
      await c.addInitScript(() => localStorage.setItem('bifrost-door', 'v2'));
      const p = await c.newPage();
      await p.goto(`${APP}/session/main`, { waitUntil: 'domcontentloaded' });
      await p.waitForSelector('textarea', { timeout: 30000 });
      await dismissAll(p);
      await p.getByTestId('artifacts-key').click();
      check('y', '[reach] the artifacts key (in the row, not behind ⋮) opens the artifacts page', await urlIs(p, /^\/artifacts\?from=main/), new URL(p.url()).pathname);
      await c.close();
    }
    // the working dot: after the title, inside the header, while the session works
    {
      const c = await phone(b);
      const p = await c.newPage();
      await p.goto(`${APP}/session/flagoff-one`, { waitUntil: 'domcontentloaded' }); // by its short slug: a long id would clip the dot (title is `truncate`, as before)
      await p.waitForSelector('textarea', { timeout: 30000 });
      await dismissAll(p);
      const idle = await p.locator('header.oz-head [aria-label="working"]').count();
      await send(p, 'slow count from 1 to 40');
      const dot = p.locator('header.oz-head .oz-slug [aria-label="working"]');
      const seen = await dot.waitFor({ timeout: 15000 }).then(() => true, () => false);
      const where = seen ? await p.evaluate(() => { const h = document.querySelector('header.oz-head').getBoundingClientRect(); const d = document.querySelector('header.oz-head [aria-label="working"]').getBoundingClientRect(); const t = document.querySelector('header.oz-head .oz-slug').getBoundingClientRect(); const q = (r) => [Math.round(r.x), Math.round(r.y), Math.round(r.right), Math.round(r.bottom)]; return { inHeader: d.x >= h.x && d.right <= h.right && d.y >= h.y && d.bottom <= h.bottom, afterTitleText: d.x > t.x, dot: q(d), head: q(h), title: q(t) }; }) : null;
      check('y', '[dot] the working dot is not there while idle, is in the header (after the title text) while it works', idle === 0 && seen && where.inHeader && where.afterTitleText, JSON.stringify({ idle, seen, where }));
      await c.close();
    }
    // "voice tests on": the test-room chip stays in the header row (before the keys), and still goes back to MAIN
    {
      const room = await j(`${APP}/api/session`, { method: 'POST', body: JSON.stringify({ name: 'voice-test', test: true }) });
      const c = await phone(b);
      await c.addInitScript(() => localStorage.setItem('bifrost-voice-test', '1'));
      const p = await c.newPage();
      await p.goto(`${APP}/session/voice-test`, { waitUntil: 'domcontentloaded' });
      await p.waitForSelector('textarea', { timeout: 30000 });
      await dismissAll(p);
      const chip = p.getByTestId('voice-test-chip');
      const seen = await chip.waitFor({ timeout: 15000 }).then(() => true, () => false);
      const where = seen ? await p.evaluate(() => { const h = document.querySelector('header.oz-head').getBoundingClientRect(); const d = document.querySelector('[data-testid="voice-test-chip"]').getBoundingClientRect(); const m = document.querySelector('[data-testid="more-key"]').getBoundingClientRect(); const t = document.querySelector('header.oz-head .oz-slug').getBoundingClientRect(); return { inHeader: d.x >= h.x && d.right <= h.right && d.y >= h.y && d.bottom <= h.bottom, betweenTitleAndKeys: d.x >= t.x && d.right <= m.x }; }) : null;
      check('y', '[voice tests on] the `test room ✕` chip is in the header row, between the title and the keys', seen && where.inHeader && where.betweenTitleAndKeys, JSON.stringify(where));
      if (seen) { await chip.click(); check('y', '[voice tests on] a tap on the chip goes back to MAIN', await urlIs(p, /^\/session\/main/), new URL(p.url()).pathname); }
      await c.close();
      if (room?.id) await j(`${APP}/api/session/${room.id}`, { method: 'DELETE' }).catch(() => {});
    }
  } finally {
    await setSkin(null);
    for (const id of [sid, askY?.id]) if (id) await j(`${APP}/api/session/${id}`, { method: 'DELETE' }).catch(() => {});
  }
}

// ── group w: rev 3.x's skin block and per-skin themes on the REAL packs (Mochi 1.3.0 soft, Vanta 1.3.1 edge) ──
//   counts · scrolled to current · Mochi under a light/dark phone · Vanta's ember · the kept world · tree art is yggdrasil's alone
//   E2E_W_RED=count|tree|bg|world|store|art makes its arms go red (test-side: DOM or request edits)
async function groupW(b) {
  await setSkin(null);
  const real = await ensureReal(b, 'w');
  const RED = process.env.E2E_W_RED || '';
  const BG = { mochiDay: '#ffeaf0', mochiNight: '#33263a', ember: '#140a09' };
  const tree = () => j(`${APP}/api/roots`);
  const cssBg = (p) => p.evaluate(() => document.documentElement.style.getPropertyValue('--oz-bg').trim().toLowerCase());
  const bgIs = (p, v) => p.waitForFunction((x) => document.documentElement.style.getPropertyValue('--oz-bg').trim().toLowerCase() === x, v, { timeout: 8000 }).then(() => true, () => false);
  const putSkin = (body) => j(`${APP}/api/roots/${ROOT}/skin`, { method: 'PUT', body: JSON.stringify(body) });
  const start = await tree();
  const world0 = start.home?.theme || null;
  const putWorld = (w) => putSkin({ id: 'yggdrasil', theme: w });
  const redInit = (mode) => {
    if (!mode) return;
    setInterval(() => {
      if (mode === 'count') document.querySelectorAll('[data-testid="skin-theme"][data-skin="vanta"][data-theme-id="ember"], [data-testid="skin-theme"][data-skin="yggdrasil"][data-theme-id="drift"]').forEach((e) => e.remove());
      if (mode === 'tree') document.querySelectorAll('[data-testid="skin-theme"][data-skin="blob"], [data-testid="skin-theme"][data-skin="vanta"]').forEach((e) => { if (!e.querySelector('svg')) e.insertAdjacentHTML('afterbegin', '<span class="oz-ygg"><svg width="8" height="8"></svg></span>'); });
      if (mode === 'bg') document.documentElement.style.setProperty('--oz-bg', '#000000');
      if (mode === 'art') document.querySelectorAll('[data-testid="skin-theme"][data-skin="blob"], [data-testid="skin-theme"][data-skin="vanta"]').forEach((e) => e.setAttribute('data-ui-card', 'plain'));
    }, 50);
  };
  const chk_w18 = (label, name, ok, detail) => check('w', `(w18, ${label}) ${name}`, ok, JSON.stringify(detail));
  const phoneW = async (scheme) => {
    const c = await phone(b, { colorScheme: scheme });
    await c.addInitScript(() => localStorage.setItem('bifrost-door', 'v2'));
    await c.addInitScript(redInit, RED);
    // world: the keep-world tap on yggdrasil reaches the brain with another world; store: Vanta's tap reaches it without its theme
    if (RED === 'world') await c.route(/\/api\/roots\/[^/]+\/skin$/, (rt) => { const r = rt.request(); const bd = r.method() === 'PUT' ? JSON.parse(r.postData() || '{}') : null; if (bd && bd.id === 'yggdrasil' && bd.theme) bd.theme = 'aether'; return rt.continue(bd ? { postData: JSON.stringify(bd) } : {}); });
    if (RED === 'store') await c.route(/\/api\/roots\/[^/]+\/skin$/, (rt) => { const r = rt.request(); const bd = r.method() === 'PUT' ? JSON.parse(r.postData() || '{}') : null; if (bd && bd.id === 'vanta') delete bd.theme; return rt.continue(bd ? { postData: JSON.stringify(bd) } : {}); });
    return c;
  };
  const settle = async (p) => {
    await p.waitForSelector('[data-testid="skin-theme"]', { timeout: 30000 });
    await p.waitForTimeout(1200);
  };
  const ids = (p, skin) => p.evaluate((sk) => [...document.querySelectorAll(`[data-testid="skin-theme"][data-skin="${sk}"]`)].map((e) => e.dataset.themeId), skin);
  const card = (p, skin, id) => p.locator(`[data-testid="skin-theme"][data-skin="${skin}"][data-theme-id="${id}"]`);
  const on = (p, skin, id) => card(p, skin, id).getAttribute('aria-pressed');

  // ── the counts, and the yggdrasil row opened on the card that is current (a late world, so a row left at 0 would show it)
  await putWorld('stagnation');
  {
    const c = await phoneW('dark');
    const p = await c.newPage();
    await p.goto(`${APP}/settings`, { waitUntil: 'domcontentloaded' });
    await settle(p);
    const y = await ids(p, 'yggdrasil');
    const m = await ids(p, 'blob');
    const v = await ids(p, 'vanta');
    check('w', '(w1) yggdrasil\'s row has its 8 worlds', y.length === 8, y.join());
    check('w', '(w2) Mochi\'s row has 3 cards: as the phone, mochi-day, mochi-night', m.join() === 'as-the-phone,mochi-day,mochi-night', m.join());
    check('w', '(w3) Vanta\'s row has 2 cards: vanta, ember', v.join() === 'vanta,ember', v.join());
    check('w', '(w4) ember is in Vanta\'s row and in no other', (await p.locator('[data-testid="skin-theme"][data-theme-id="ember"]').count()) === 1 && v.includes('ember'), String(await p.locator('[data-testid="skin-theme"][data-theme-id="ember"]').count()));
    const vis = await p.evaluate(() => {
      const cur = document.querySelector('[data-testid="skin-theme"][data-skin="yggdrasil"][aria-pressed="true"]');
      const row = cur?.closest('[data-testid="theme-row"]');
      if (!cur || !row) return null;
      const a = cur.getBoundingClientRect();
      const r = row.getBoundingClientRect();
      return { id: cur.dataset.themeId, left: Math.round(a.left - r.left), right: Math.round(a.right - r.right), scrollLeft: Math.round(row.scrollLeft) };
    });
    check('w', '(w5) yggdrasil\'s row is scrolled to the current world (stagnation, the last card): fully inside its row', !!vis && vis.id === 'stagnation' && vis.left >= -1 && vis.right <= 1 && vis.scrollLeft > 0, JSON.stringify(vis));
    // tree art is yggdrasil's alone (owner 16:54): none in a Mochi / Vanta card, one in every yggdrasil card
    const art = await p.evaluate(() => {
      const q = (sk) => [...document.querySelectorAll(`[data-testid="skin-theme"][data-skin="${sk}"]`)];
      const tree = (e) => !!e.querySelector('svg, .oz-ygg, [data-testid="theme-preview"]');
      return { yggAll: q('yggdrasil').every(tree), yggN: q('yggdrasil').length, mochi: q('blob').filter(tree).length, vanta: q('vanta').filter(tree).length };
    });
    check('w', '(w6) no tree svg in any Mochi or Vanta card; every yggdrasil card keeps its tree', art.yggAll && art.yggN === 8 && art.mochi === 0 && art.vanta === 0, JSON.stringify(art));
    // the known state first (bounded): a card is judged once its set has landed (the arm below holds that moment open and reads it)
    await p.waitForFunction(() => [['blob', 'soft'], ['vanta', 'edge']].every(([sk, ui]) => { const es = [...document.querySelectorAll(`[data-testid="skin-theme"][data-skin="${sk}"]`)]; return es.length > 0 && es.every((e) => e.dataset.uiCard === ui); }), null, { timeout: 10000 }).catch(() => {});
    const look = await p.evaluate(() => {
      const q = (sk) => [...document.querySelectorAll(`[data-testid="skin-theme"][data-skin="${sk}"]`)];
      const sw = (e) => [...e.querySelectorAll('[data-testid="theme-swatches"] i')].map((i) => { const cs = getComputedStyle(i); const r = i.getBoundingClientRect(); return { rad: cs.borderRadius, w: Math.round(r.width), h: Math.round(r.height) }; });
      const mk = (e) => e.querySelector('[data-testid="card-mark"]')?.getAttribute('data-ui-card') ?? null;
      return { mochi: q('blob').map((e) => ({ ui: e.dataset.uiCard, mark: mk(e), rad: getComputedStyle(e).borderRadius, round: sw(e).every((s) => s.rad.includes('50%') || parseFloat(s.rad) >= s.w / 2) })), vanta: q('vanta').map((e) => ({ ui: e.dataset.uiCard, mark: mk(e), clip: getComputedStyle(e).clipPath !== 'none', bars: sw(e).every((s) => s.h > s.w * 2), caps: getComputedStyle(e.querySelector('b')).textTransform })) };
    });
    check('w', '(w7) Mochi\'s cards are ui soft: rounded, a bead mark, round swatches', look.mochi.length === 3 && look.mochi.every((e) => e.ui === 'soft' && e.mark === 'soft' && parseFloat(e.rad) >= 12 && e.round), JSON.stringify(look.mochi));
    check('w', '(w8) Vanta\'s cards are ui edge: cut corner, an edge line mark, spaced caps, bar swatches', look.vanta.length === 2 && look.vanta.every((e) => e.ui === 'edge' && e.mark === 'edge' && e.clip && e.bars && e.caps === 'uppercase'), JSON.stringify(look.vanta));
    await p.screenshot({ path: path.join(OUT, 'w-skin-block.png'), fullPage: false });
    await c.close();
  }

  // ── (w18) a pack's cards never draw as plain first (addendum 22 build, C3-fix): the manifest is held back, on purpose
  //    listed   = the library listing names the pack's UI set: the card has its final shape and size from the first paint
  //    unlisted = a listing without it (an older brain): a neutral box of the same size waits for the manifest
  //    E2E_W_RED=uiplain: while the manifest is held, the cards are drawn as before the fix (plain, 24 px taller)
  for (const listed of [true, false]) {
    const label = listed ? 'listed' : 'unlisted';
    const c = await phoneW('dark');
    let release;
    const gate = new Promise((r) => (release = r));
    let held = 0;
    await c.route(/\/api\/skin\/[0-9a-f]{64}\/skin\.json$/, async (rt) => { held++; await gate; await rt.continue(); });
    if (!listed)
      await c.route(/\/api\/skins$/, async (rt) => {
        const r = await rt.fetch();
        const body = await r.json();
        for (const x of Array.isArray(body) ? body : body.skins || []) delete x.ui;
        await rt.fulfill({ response: r, json: body });
      });
    if (RED === 'uiplain') await c.addInitScript(() => setInterval(() => { if (window.__landed) return; for (const e of document.querySelectorAll('[data-testid="skin-theme"][data-skin="blob"], [data-testid="skin-theme"][data-skin="vanta"]')) { e.setAttribute('data-ui-card', 'plain'); e.style.paddingBottom = '32px'; } }, 30));
    const p = await c.newPage();
    await p.goto(`${APP}/settings`, { waitUntil: 'domcontentloaded' });
    // the cards, their themes' own lines and colours read (those files are not held): only the manifest is missing
    await p.waitForFunction(() => { const es = [...document.querySelectorAll('[data-testid="skin-theme"][data-skin="blob"], [data-testid="skin-theme"][data-skin="vanta"]')]; return es.length === 5 && es.every((e) => (e.querySelector('[data-testid="theme-desc"]')?.textContent || '').length > 0); }, null, { timeout: 30000 }).catch(() => {});
    await p.waitForFunction(() => [...document.querySelectorAll('[data-testid="skin-theme"]')].every((e) => (e.querySelector('[data-testid="theme-desc"]')?.textContent || '').length > 0), null, { timeout: 10000 }).catch(() => {});
    await p.waitForTimeout(1500);
    const read = () => p.evaluate(() => [...document.querySelectorAll('[data-testid="skin-theme"][data-skin="blob"], [data-testid="skin-theme"][data-skin="vanta"]')].map((e) => { const r = e.getBoundingClientRect(); return { card: `${e.dataset.skin}/${e.dataset.themeId}`, ui: e.dataset.uiCard, img: !!e.querySelector('img'), mark: !!e.querySelector('[data-testid="card-mark"]'), box: [Math.round(e.offsetLeft), Math.round(r.y + scrollY), Math.round(r.width), Math.round(r.height)] }; }));
    const setOfCard = (x) => (x.card.startsWith('blob/') ? 'soft' : 'edge');
    const rowsNow = () => p.evaluate(() => [...document.querySelectorAll('[data-testid="skin-item"]')].map((e) => [e.dataset.skin, Math.round(e.querySelector('[data-testid="theme-row"]').getBoundingClientRect().height)]));
    const before = await read();
    const rows0 = await rowsNow();
    chk_w18(label, 'the manifest is really held: no card says "plain", none draws a preview picture', (listed || held > 0) && before.length === 5 && before.every((x) => x.ui !== 'plain' && !x.img), { held, before });
    chk_w18(label, listed ? 'each card already wears its final set (soft / edge) with its mark' : 'each card is the neutral box (ui "wait", no mark)', before.length === 5 && before.every((x) => (listed ? x.ui === setOfCard(x) && x.mark : x.ui === 'wait' && !x.mark)), before.map((x) => `${x.card}:${x.ui}${x.mark ? '+mark' : ''}`));
    await p.evaluate(() => (window.__landed = true));
    if (RED === 'uiplain') await p.evaluate(() => document.querySelectorAll('[data-testid="skin-theme"]').forEach((e) => (e.style.paddingBottom = '')));
    release();
    await p.waitForFunction(() => [...document.querySelectorAll('[data-testid="skin-theme"][data-skin="blob"], [data-testid="skin-theme"][data-skin="vanta"]')].every((e) => e.dataset.uiCard === (e.dataset.skin === 'blob' ? 'soft' : 'edge') && !!e.querySelector('[data-testid="card-mark"]')), null, { timeout: 10000 }).catch(() => {});
    await p.waitForTimeout(800);
    const after = await read();
    // listed or not, nothing on the page moves: every pack row (this rig's plain fixture packs among them) has its final height before
    const rows1 = await rowsNow();
    chk_w18(label, `every pack's row has its final height before the manifest arrives (${rows0.length} rows)`, rows0.length > 5 && JSON.stringify(rows0) === JSON.stringify(rows1), { moved: rows0.map((r, i) => [r[0], r[1], rows1[i]?.[1]]).filter((r) => r[1] !== r[2]) });
    chk_w18(label, 'the manifest lands: soft / edge, and no card box on the page moves or changes size', after.length === 5 && after.every((x) => x.ui === setOfCard(x)) && after.every((x, i) => x.box.every((v, k) => Math.abs(v - before[i].box[k]) <= 1)), { before: before.map((x) => x.box), after: after.map((x) => x.box) });
    await c.close();
  }

  // ── Mochi on the phone's own scheme: a stored theme wins over the phone; null follows it, live
  {
    const page = (c) => c.newPage();
    await putWorld(world0 || 'aether');
    const set1 = await setReal('blob', 'mochi', 'mochi-night');
    const cL = await phoneW('light');
    const pL = await page(cL);
    await pL.goto(`${APP}/${ROOT}`, { waitUntil: 'domcontentloaded' });
    await pL.waitForSelector('.oz-r1 .t', { timeout: 30000 });
    const ok1 = await bgIs(pL, BG.mochiNight);
    check('w', '(w9) Mochi with mochi-night stored, on a LIGHT phone → mochi-night (#33263a)', !set1.error && ok1, `${await cssBg(pL)} stored ${JSON.stringify(set1.skin?.theme ?? set1.error)}`);
    await cL.close();
    const set2 = await setReal('blob', 'mochi', null);
    const cD = await phoneW('dark');
    const pD = await page(cD);
    await pD.goto(`${APP}/${ROOT}`, { waitUntil: 'domcontentloaded' });
    await pD.waitForSelector('.oz-r1 .t', { timeout: 30000 });
    await pD.evaluate(() => { window.__same = 1; });
    const ok2 = await bgIs(pD, BG.mochiNight);
    check('w', '(w10) Mochi with no theme chosen (as the phone), on a DARK phone → mochi-night (#33263a)', !set2.error && ok2, `${await cssBg(pD)} stored ${JSON.stringify(set2.skin?.theme ?? null)}`);
    await pD.emulateMedia({ colorScheme: 'light' });
    const ok3 = await bgIs(pD, BG.mochiDay);
    check('w', '(w11) …the phone turns LIGHT with the page open: mochi-day (#ffeaf0), no reload', ok3 && (await pD.evaluate(() => window.__same ?? null)) === 1, `${await cssBg(pD)}`);
    await pD.emulateMedia({ colorScheme: 'dark' });
    check('w', '(w12) …and dark again: mochi-night, live', await bgIs(pD, BG.mochiNight), await cssBg(pD));
    await cD.close();
  }

  // ── Vanta's ember by a tap; the root stores it; then the kept world
  {
    // Vanta's kept entry starts at null (its default), so the ember tap has to STORE something; Mochi is the skin worn
    await setReal('vanta', real.vanta.m.looks[0], null);
    await setReal('blob', 'mochi', 'mochi-day');
    const c = await phoneW('dark');
    const p = await c.newPage();
    await p.goto(`${APP}/settings`, { waitUntil: 'domcontentloaded' });
    await settle(p);
    await card(p, 'vanta', 'ember').scrollIntoViewIfNeeded().catch(() => {});
    await card(p, 'vanta', 'ember').click().catch(() => {});
    await p.waitForFunction(() => document.querySelector('[data-testid="skin-theme"][data-skin="vanta"][data-theme-id="ember"]')?.getAttribute('aria-pressed') === 'true', null, { timeout: 8000 }).catch(() => {});
    const okBg = await bgIs(p, BG.ember);
    const t1 = (await tree()).home;
    check('w', '(w13) Vanta: tap ember → the page paints #140a09 and the root stores vanta: ember', okBg && t1.skin?.id === 'vanta' && t1.skin_themes?.vanta === 'ember', `${await cssBg(p)} skin ${t1.skin?.id} themes ${JSON.stringify(t1.skin_themes)}`);
    // keep-world: terminus → Mochi (night) → yggdrasil → terminus is back → Mochi again brings its theme back
    await putWorld('terminus');
    await p.reload({ waitUntil: 'domcontentloaded' });
    await settle(p);
    await card(p, 'blob', 'mochi-night').scrollIntoViewIfNeeded().catch(() => {});
    await card(p, 'blob', 'mochi-night').click().catch(() => {});
    const m1 = await bgIs(p, BG.mochiNight);
    const t2 = (await tree()).home;
    check('w', '(w14) keep-world: tap Mochi\'s mochi-night → she wears it (#33263a) and terminus stays on the root as the kept world', m1 && t2.skin?.id === 'blob' && t2.theme === 'terminus' && t2.skin_themes?.blob === 'mochi-night' && t2.skin_themes?.vanta === 'ember', `${await cssBg(p)} ${JSON.stringify({ skin: t2.skin?.id, theme: t2.theme, st: t2.skin_themes })}`);
    await card(p, 'yggdrasil', 'terminus').scrollIntoViewIfNeeded().catch(() => {});
    await card(p, 'yggdrasil', 'terminus').click().catch(() => {});
    await p.waitForFunction(() => document.documentElement.getAttribute('data-theme') === 'terminus', null, { timeout: 8000 }).catch(() => {});
    const t3 = (await tree()).home;
    const pageWorld = await p.evaluate(() => document.documentElement.getAttribute('data-theme'));
    check('w', '(w15) …tap yggdrasil\'s terminus → terminus is worn again (the page and the root), no skin worn, and the other skins\' themes are untouched', pageWorld === 'terminus' && t3.theme === 'terminus' && (!t3.skin || t3.skin.id === 'yggdrasil') && t3.skin_themes?.blob === 'mochi-night' && t3.skin_themes?.vanta === 'ember', `${pageWorld} ${JSON.stringify({ skin: t3.skin?.id, theme: t3.theme, st: t3.skin_themes })}`);
    await p.waitForFunction(() => /kept/i.test(document.querySelector('[data-testid="skin-theme"][data-skin="blob"][data-theme-id="mochi-night"]')?.textContent || ''), null, { timeout: 8000 }).catch(() => {});
    const keptWord = await card(p, 'blob', 'mochi-night').innerText().catch(() => '');
    check('w', '(w16) …Mochi\'s mochi-night card now says kept', /kept/i.test(keptWord), keptWord.replace(/\n/g, ' | '));
    await card(p, 'blob', 'mochi-night').scrollIntoViewIfNeeded().catch(() => {});
    await card(p, 'blob', 'mochi-night').click().catch(() => {});
    const back = await bgIs(p, BG.mochiNight);
    const t4 = (await tree()).home;
    check('w', '(w17) …tap Mochi again → her mochi-night is back (#33263a), no re-choosing, terminus still the kept world', back && t4.skin?.id === 'blob' && t4.theme === 'terminus', `${await cssBg(p)} ${JSON.stringify({ skin: t4.skin?.id, theme: t4.theme })}`);
    await c.close();
  }
  await setSkin(null);
  if (world0) await putWorld(world0);
}

async function groupT(b) {
  // addendum 14 (R): a root tile is dressed from the device's cache on its first frame (no plain flash), and shows the asks count.
  const LAB_TOK = fs.readFileSync(path.join(RIG, 'lab/door-token'), 'utf8').trim();
  const lookOf = (n) => (n === 'softface' ? 'plain' : 'one');
  const setLab = (name) => j(`${APP}/api/roots/lab/skin`, { method: 'PUT', body: JSON.stringify(name ? { id: packs[name].id, sha256: packs[name].sha, look: lookOf(name), theme: null } : { id: null }) });
  for (const n of ['softface', 'edgebar']) {
    await ensureInstalled(n);
  }
  const s1 = await setSkin('softface', 'plain');
  const s2 = await setLab('edgebar');
  check('t', 'home wears the soft fixture, lab the edge one', s1.skin?.id === 'softface' && s2.skin?.id === 'edgebar', JSON.stringify([s1, s2]).slice(0, 300));
  // every DOM state the root list is in, from navigation start (a MutationObserver sees each state before it can be painted, plus every frame)
  const sampler = () => {
    window.__tf = [];
    const rec = () => {
      const rows = [...document.querySelectorAll('[data-testid="root-row"]')].map((r) => [r.dataset.root, r.dataset.tileUi || 'plain']);
      if (rows.length) window.__tf.push(rows);
    };
    new MutationObserver(rec).observe(document, { subtree: true, childList: true, attributes: true });
    const tick = () => { rec(); requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  };
  const c = await phone(b);
  await c.addInitScript(() => localStorage.setItem('bifrost-door', 'v2'));
  await c.addInitScript(sampler);
  const dressed = (p) => p.waitForFunction(() => { const t = (r) => document.querySelector(`[data-testid="root-row"][data-root="${r}"]`)?.dataset.tileUi; const rows = [...document.querySelectorAll('[data-testid="root-row"]')].filter((r) => r.dataset.root !== 'moss'); return rows.length >= 2 && rows.every((r) => r.dataset.tileUi); }, null, { timeout: 30000 }).then(() => true, () => false);
  const framesOf = (p) => p.evaluate(() => window.__tf);
  // `moss` (the rig's third computer) wears no skin: its tile is plain by design, so it is out of every dressed / plain count here
  const plainFrames = (fr) => fr.filter((rows) => rows.some(([r, ui]) => r !== 'moss' && ui === 'plain')).length;
  // load 1: cold (nothing kept yet)
  const p1 = await c.newPage();
  await p1.goto(`${APP}/roots`, { waitUntil: 'domcontentloaded' });
  check('t', 'cold load: both tiles end up dressed (home soft, lab edge)', await dressed(p1));
  const tiles1 = await p1.evaluate(() => [...document.querySelectorAll('[data-testid="root-row"]')].map((r) => [r.dataset.root, r.dataset.tileUi]));
  check('t', 'home is a soft tile, lab an edge tile', tiles1.some(([, u]) => u === 'soft') && tiles1.some(([r, u]) => r === 'lab' && u === 'edge'), JSON.stringify(tiles1));
  const kept = await p1.evaluate(() => localStorage.getItem('oz-tile-cache'));
  check('t', 'the device kept both packs\' manifests and themes for the next load', !!kept && Object.keys(JSON.parse(kept).m).length >= 2, (kept || '').slice(0, 80));
  await p1.close();
  // load 2: the same phone again — sampled from navigation start
  const p2 = await c.newPage();
  await p2.goto(`${APP}/roots`, { waitUntil: 'domcontentloaded' });
  await dressed(p2);
  await p2.waitForTimeout(1500);
  const f2 = await framesOf(p2);
  check('t', 'second load, sampled from navigation start: tiles exist in the sampled states and not one of them is plain', f2.length >= 1 && plainFrames(f2) === 0, `${f2.length} states, ${plainFrames(f2)} with a plain tile; first ${JSON.stringify(f2[0])}`);
  check('t', 'the first state with tiles already has both dressed (soft + edge)', f2.length > 0 && f2[0].some(([, u]) => u === 'soft') && f2[0].some(([r, u]) => r === 'lab' && u === 'edge'), JSON.stringify(f2[0]));
  await p2.close();
  // control: the same load with the kept packs erased — the sampler DOES see plain tiles then (the check can differ)
  const p3 = await c.newPage();
  await p3.goto(`${APP}/roots`, { waitUntil: 'domcontentloaded' });
  await dressed(p3);
  await p3.evaluate(() => localStorage.removeItem('oz-tile-cache'));
  await p3.close();
  const p4 = await c.newPage();
  await p4.goto(`${APP}/roots`, { waitUntil: 'domcontentloaded' });
  await dressed(p4);
  const f4 = await framesOf(p4);
  check('t', 'control (kept packs erased): the sampler sees plain tiles before the packs load', plainFrames(f4) >= 1, `${plainFrames(f4)} of ${f4.length} states`);
  await p4.close();

  // asks: a session on each computer ends its turn with a question
  // the same recipe as group b: a session on the engine "root" ends its turn with a QUESTION (its card then says what it needs)
  const labH = { 'x-ygg-door': LAB_TOK };
  const homeAsk = await j(`${BRAIN}/session`, { method: 'POST', body: JSON.stringify({ title: 'asks home', agent: 'build', engine: 'root' }) });
  const labAsk = await j(`${LAB}/session`, { method: 'POST', headers: labH, body: JSON.stringify({ title: 'asks lab', agent: 'build', engine: 'root' }) });
  const QUESTION = 'reply verbatim: QUESTION: ship the blue skin or the green one? I suggest blue.';
  await say(homeAsk.id, QUESTION);
  await j(`${LAB}/session/${labAsk.id}/message?async=1`, { method: 'POST', headers: labH, body: JSON.stringify({ parts: [{ type: 'text', text: QUESTION }] }) });
  const ids = [homeAsk.id];
  const asking = async (url) => { for (let i = 0; i < 40; i++) { const v = await j(url).catch(() => null); const l = Array.isArray(v) ? v : v?.sessions; if ((l || []).some((x) => (x.card?.needs || '').trim())) return true; await sleep(1000); } return false; };
  check('t', 'a session on home asks (the brain card says so)', await asking(`${APP}/api/session`));
  check('t', 'a session on lab asks', await asking(`${APP}/api/roots/lab/sessions`));
  const p5 = await c.newPage();
  await p5.goto(`${APP}/roots`, { waitUntil: 'domcontentloaded' });
  await dressed(p5);
  await p5.waitForFunction(() => document.querySelectorAll('[data-testid="root-row"][data-asks]').length >= 2, null, { timeout: 25000 }).catch(() => {});
  const at = await p5.evaluate(() => [...document.querySelectorAll('[data-testid="root-row"]')].map((r) => ({ root: r.dataset.root, ui: r.dataset.tileUi, s: r.dataset.tileS, asks: r.dataset.asks, st: (r.querySelector('[data-testid="root-state"]')?.textContent || '').trim(), color: getComputedStyle(r.querySelector('[data-testid="root-state"]')).color })));
  const soft = at.find((t) => t.ui === 'soft'), edge = at.find((t) => t.ui === 'edge');
  check('t', 'soft tile: the chip reads "asks 1", the tile state is asks', soft && soft.st === 'asks 1' && soft.s === 'asks' && soft.asks === '1', JSON.stringify(soft));
  check('t', 'edge tile: the line reads "1 asks you", the tile state is asks', edge && edge.st === '1 asks you' && edge.s === 'asks' && edge.asks === '1', JSON.stringify(edge));
  const amber = await p5.evaluate(() => { const v = getComputedStyle(document.querySelector('[data-testid="root-row"][data-tile-ui="edge"]')).getPropertyValue('--oz-active').trim(); return v; });
  const hex = (amber.match(/[0-9a-f]{2}/gi) || []).map((x) => parseInt(x, 16));
  check('t', 'the asks line is the root\'s amber (--oz-active of that tile)', hex.length === 3 && edge && edge.color === `rgb(${hex.join(', ')})`, `${amber} ${edge?.color}`);
  const sub = (await p5.getByTestId('roots-sub').innerText().catch(() => '')).replace(/\n/g, ' ');
  check('t', 'the page line counts them: "· 2 asks you"', /2 asks you/.test(sub), sub);
  await p5.waitForTimeout(1500);
  const bgEdge = await p5.evaluate(() => getComputedStyle(document.querySelector('[data-testid="root-row"][data-tile-ui="edge"]')).backgroundColor);
  const lum = (bgEdge.startsWith('color(') ? (bgEdge.match(/[\d.]+/g) || []).slice(-3).map((x) => Number(x) * 255) : (bgEdge.match(/\d+/g) || [255, 255, 255]).slice(0, 3).map(Number)).reduce((x, y) => x + y, 0) / 3;
  check('t', 'the asking edge tile keeps its dark surface (amber is a tint, not a wash)', lum < 80, bgEdge);
  await p5.screenshot({ path: path.join(OUT, 't-roots-asks.png') });
  await p5.close();
  // a root with no skin keeps today's tile: no asks word (the count belongs to the soft and edge tiles)
  await setLab(null);
  const p6 = await c.newPage();
  await p6.goto(`${APP}/roots`, { waitUntil: 'domcontentloaded' });
  await p6.waitForSelector('[data-testid="root-row"][data-root="lab"]', { timeout: 30000 });
  await p6.waitForTimeout(2500);
  const labRow = (await p6.locator('[data-testid="root-row"][data-root="lab"]').innerText()).replace(/\n/g, ' | ');
  const labUi = await p6.locator('[data-testid="root-row"][data-root="lab"]').getAttribute('data-tile-ui');
  check('t', 'control: lab without a skin is today\'s plain tile and says nothing about asks', !labUi && !/asks/i.test(labRow), labRow);
  await p6.close();
  // kept counts are shown only while polled: flag off (device key oz-skin=off) with this phone's kept "oz-root-asks" says nothing about asks
  const keptAsks = await (async () => { const p = await c.newPage(); await p.goto(`${APP}/roots`, { waitUntil: 'domcontentloaded' }); const v = await p.evaluate(() => localStorage.getItem('oz-root-asks')); await p.close(); return v; })();
  const keptN = Object.values(JSON.parse(keptAsks || '{}')).reduce((n, x) => n + Number(x || 0), 0);
  await c.addInitScript(() => localStorage.setItem('oz-skin', 'off'));
  const p7 = await c.newPage();
  await p7.goto(`${APP}/roots`, { waitUntil: 'domcontentloaded' });
  await p7.waitForSelector('[data-testid="root-row"]', { timeout: 30000 });
  await p7.waitForTimeout(2500);
  const off = await p7.evaluate(() => ({ asksEls: document.querySelectorAll('[data-asks], [data-testid="roots-asks"]').length, text: (document.querySelector('[data-testid="roots-list"]')?.innerText || '') + ' ' + (document.querySelector('[data-testid="roots-sub"]')?.innerText || ''), ui: document.documentElement.getAttribute('data-ui') }));
  check('t', 'flag off with kept asks counts on the phone: no asks count, no asks word, no UI set (today\'s list)', keptN >= 1 && off.asksEls === 0 && !/asks/i.test(off.text) && !off.ui, `kept ${keptN}: ${JSON.stringify(off).slice(0, 300)}`);
  await p7.close();
  await c.close();
  for (const id of ids) await j(`${APP}/api/session/${id}`, { method: 'DELETE' }).catch(() => {});
  await j(`${LAB}/session/${labAsk.id}`, { method: 'DELETE', headers: labH }).catch(() => {});
  await setLab(null);
  await setSkin(null);
  await refusalArm(b);
}

// ───────────────────────── q · the registry: a fresh library, the skins offered by name ─────────────────────────
// The rig's brain reads registry.json of a bare ygg-skin beside the skin repos (rig.sh): Mochi, Vanta, the built-in and one line that pins
// a branch. The home library is set aside for the group (nothing installed, as on a new computer) and put back after it.
//   E2E_REG_RED=id     the lines lose their names                      → "offered by name" goes red
//   E2E_REG_RED=bad    the branch line reaches the page                → "the bad line is left out" goes red
//   E2E_REG_RED=open   "other skin…" starts open                       → "closed by default" goes red
//   E2E_REG_RED=auto   the first skin is installed as the page loads   → "nothing is installed without a tap" goes red
//   E2E_REG_RED=shift  the picks have no height of their own           → "nothing below moves" goes red
//   E2E_REG_RED=mute   the reason is dropped on the way                → "says why" goes red
async function groupQ(b) {
  const RED = process.env.E2E_REG_RED || '';
  const LIB = path.join(RIG, 'data/skins');
  const ASIDE = path.join(RIG, 'data/skins.aside');
  const KEPT = path.join(LIB, 'registry.json');
  const GIT = path.join(RIG, 'git/dweeb-xyz/ygg-skin.git');
  const REG = /\/api\/skins\/registry$/;
  await setSkin(null);
  fs.renameSync(LIB, ASIDE);
  fs.mkdirSync(LIB);
  const c = await phone(b);
  try {
    const lines = JSON.parse(execFileSync('git', ['-C', GIT, 'show', 'main:registry.json']).toString());
    const mochi = lines.find((l) => l.id === 'blob');
    const vanta = lines.find((l) => l.id === 'vanta');
    check('q', 'the rig: the library is empty, the registry holds two skins, the built-in and a line that pins a branch', (await heldSkins()).length === 0 && !!mochi && !!vanta && lines.length === 4, lines.map((l) => l.id).join());
    const page = await c.newPage();
    if (RED === 'open') await page.addInitScript(() => setInterval(() => document.querySelector('[data-testid="skin-other"]')?.setAttribute('open', ''), 50));
    if (RED === 'shift') await page.addInitScript(() => setInterval(() => { const e = document.querySelector('[data-testid="skin-picks"]'); if (e) e.style.minHeight = '0'; }, 20));
    let hold = 2500; // GitHub takes its time: the page is up before the list is
    await page.route(REG, async (rt) => {
      const resp = await rt.fetch();
      const d = await resp.json();
      if (RED === 'id') d.lines.forEach((l) => delete l.name);
      if (RED === 'bad') d.lines.push(lines.find((l) => l.id === 'broken'));
      if (RED === 'mute') d.reason = null;
      if (RED === 'auto') await fetch(`${APP}/api/skins/install`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ line: d.lines[0] }) });
      await sleep(hold);
      await rt.fulfill({ response: resp, json: d });
    });
    const picks = page.locator('[data-testid="skin-registry-pick"]');
    const none = page.locator('[data-testid="skin-no-picks"]');
    const top = () => page.locator('[data-testid="skin-other"]').evaluate((e) => Math.round(e.getBoundingClientRect().top + scrollY));
    await page.goto(`${APP}/roots/${ROOT}/settings`, { waitUntil: 'domcontentloaded' });
    await page.locator('[data-testid="skin-theme"][data-skin="yggdrasil"]').first().waitFor({ timeout: 20000 });
    await none.waitFor({ timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(700);
    const [saysWait, top0] = [await none.innerText().catch(() => ''), await top()];
    await picks.first().waitFor({ timeout: 20000 }).catch(() => {});
    await page.waitForTimeout(300);
    const top1 = await top();
    const words = (await picks.allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());
    check('q', 'a fresh library: the two skins are offered by name and kind, not by id', words.join(' | ') === `install ${mochi.name} · drawn | install ${vanta.name} · live`, words.join(' | '));
    check('q', 'the line that pins a branch is left out, and so is the built-in', !(await picks.evaluateAll((els) => els.map((e) => e.dataset.skin))).some((x) => x === 'broken' || x === 'yggdrasil'));
    check('q', 'the page is up before the list (it says it is reading), and nothing below moves when the picks come', /reading/.test(saysWait) && top0 === top1, JSON.stringify({ saysWait, top0, top1 }));
    check('q', 'the field for a registry line is closed behind "other skin…"', !(await page.locator('[data-testid="skin-line"]').isVisible()));
    check('q', 'nothing is installed without a tap', (await heldSkins()).length === 0, (await heldSkins()).map((s) => s.id).join());
    const noDoor = await fetch(`${BRAIN}/skins/install`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ line: mochi }) });
    check('q', 'an install without the door is refused', noDoor.status === 403, noDoor.status);
    await page.locator('[data-testid="root-skin-block"]').screenshot({ path: path.join(OUT, 'registry-picks.png') });
    if (RED && RED !== 'mute') return; // the other red arms are about the page as it opens

    // a tap on Mochi: installed, her row with her theme cards appears, her pick goes, Vanta's stays; one more tap wears her
    const pick = (id) => page.locator(`[data-testid="skin-registry-pick"][data-skin="${id}"]`);
    await pick('blob').click({ timeout: 5000 });
    const busy = await page.waitForFunction((n) => (document.querySelector('[data-testid="skin-registry-pick"][data-skin="blob"]')?.innerText || '').startsWith(`installing ${n}`), mochi.name, { timeout: 3000, polling: 'raf' }).then(() => true, () => false);
    const row = page.locator('[data-testid="skin-item"][data-skin="blob"]');
    await row.waitFor({ timeout: 60000 }).catch(() => {});
    const card = page.locator('[data-testid="skin-theme"][data-skin="blob"][data-theme-id="mochi-day"]');
    await card.waitFor({ timeout: 15000 }).catch(() => {});
    check('q', 'a tap installs it: the pick says so meanwhile, then her row and her theme cards are there', busy && (await row.count()) === 1 && (await card.count()) === 1 && (await heldSkins()).some((s) => s.sha256 === mochi.sha256), `busy ${busy} rows ${await row.count()} cards ${await card.count()}`);
    check('q', 'the installed skin is no pick any more, the other one still is', (await pick('blob').count()) === 0 && (await pick('vanta').count()) === 1 && (await page.locator('[data-testid="skin-note"]').innerText().catch(() => '')) === `${mochi.name} is installed`);
    check('q', 'installing is not wearing: the root still wears its own look', (await worn()) == null);
    await card.click({ timeout: 10000 }).catch(() => {});
    await page.waitForFunction(() => document.querySelector('[data-testid="skin-theme"][data-skin="blob"][data-theme-id="mochi-day"]')?.getAttribute('aria-pressed') === 'true', null, { timeout: 15000 }).catch(() => {});
    const w = await worn();
    check('q', 'a tap on her card wears her', w?.id === 'blob' && w.sha256 === mochi.sha256 && w.theme === 'mochi-day', JSON.stringify(w));
    await setSkin(null);
    await pick('vanta').click({ timeout: 5000 });
    await page.locator('[data-testid="skin-item"][data-skin="vanta"]').waitFor({ timeout: 90000 }).catch(() => {});
    const last = await none.innerText({ timeout: 5000 }).catch(() => '');
    check('q', 'both installed: no pick is left and the line says so', (await picks.count()) === 0 && /installed/.test(last), last);

    // GitHub out of reach. A copy that is still kept: the picks stay and the page says why they may be old; none kept: no picks, the reason
    hold = 0;
    fs.rmSync(path.join(LIB, mochi.sha256), { recursive: true });
    fs.renameSync(GIT, `${GIT}.away`);
    const old = JSON.parse(fs.readFileSync(KEPT, 'utf8'));
    fs.writeFileSync(KEPT, JSON.stringify({ ...old, at: Date.now() - 11 * 60000 }));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await picks.first().waitFor({ timeout: 20000 }).catch(() => {});
    const why = await page.locator('[data-testid="skin-registry-reason"]').innerText({ timeout: 5000 }).catch(() => '');
    check('q', 'GitHub out of reach: the last good list stays, and the block says why it may be old', (await picks.count()) === 1 && /could not be read/.test(why), why);
    fs.rmSync(KEPT);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => { const t = document.querySelector('[data-testid="skin-no-picks"]')?.innerText || ''; return t && !/reading/.test(t); }, null, { timeout: 20000 }).catch(() => {});
    const alone = await none.innerText().catch(() => '');
    check('q', 'GitHub out of reach and no list yet: no pick, it says why, and the rest of the block works', (await picks.count()) === 0 && /could not be read/.test(alone) && (await page.locator('[data-testid="skin-theme"][data-skin="yggdrasil"]').count()) === 8, alone);
    fs.renameSync(`${GIT}.away`, GIT);

    // a brain from before the route, and another root's settings
    await page.unroute(REG);
    await page.route(REG, (rt) => rt.fulfill({ json: { available: false, lines: [] } }));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => /no skin list/.test(document.querySelector('[data-testid="skin-no-picks"]')?.innerText || ''), null, { timeout: 20000 }).catch(() => {});
    await openOther(page);
    check('q', 'a brain without the route: it says so, and the field is still there behind "other skin…"', /no skin list/.test(await none.innerText().catch(() => '')) && (await page.locator('[data-testid="skin-line"]').isVisible()));
    await page.goto(`${APP}/roots/lab/settings`, { waitUntil: 'domcontentloaded' });
    await page.locator('[data-testid="root-skin-block"] [data-testid="skin-theme"]').first().waitFor({ timeout: 20000 });
    check('q', 'another root offers no install: the library is the home computer\'s', (await page.locator('[data-testid="skin-install"]').count()) === 0);
  } finally {
    if (fs.existsSync(`${GIT}.away`)) fs.renameSync(`${GIT}.away`, GIT);
    await c.close();
    await setSkin(null);
    fs.rmSync(LIB, { recursive: true, force: true });
    fs.renameSync(ASIDE, LIB);
  }
}

// ───────────────────────── s · a live stage goes nowhere ─────────────────────────
// `runaway` says ready and then sends its own frame away: location, a link, meta refresh → a listener on 127.0.0.1:4390; `api` → a route of
// the app. Each way runs twice: as the app frames it (0 requests may come), and in the direct frame of before the envelope — the control,
// in the same page, with the envelope swapped for the bare stage: its request MUST come, or the check proves nothing.
async function groupS(b) {
  const http = require('http');
  const tok = fs.readFileSync(path.join(RIG, 'door-token'), 'utf8').trim();
  const hits = [];
  const srv = http.createServer((q, r) => { hits.push(new URL(q.url, 'http://x').searchParams.get('way')); r.end('<html>gone'); });
  let conns = 0;
  srv.on('connection', () => conns++);
  await new Promise((ok, no) => srv.once('error', no).listen(4390, '127.0.0.1', ok));
  const bare = () => {
    const set = Element.prototype.setAttribute;
    Element.prototype.setAttribute = function (k, v) {
      if (this.tagName === 'IFRAME' && /^srcdoc$/i.test(k)) return set.call(this, 'src', /<iframe [^>]*src="([^"]+)"/.exec(v)[1]);
      if (this.tagName === 'IFRAME' && k === 'sandbox' && /allow-scripts/.test(v)) return set.call(this, k, 'allow-scripts');
      return set.call(this, k, v);
    };
  };
  const heard = () => { window.__heard = []; window.addEventListener('message', (e) => { if (e.data?.ygg === 'skin/1') window.__heard.push(e.data.kind); }); };
  try {
    const ins = await fetch(`${BRAIN}/skins/install`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ygg-door': tok }, body: JSON.stringify({ dir: path.join(PACKS, 'runaway') }) });
    check('s', 'the runaway pack is installed (it passes the static checks: nothing in its text gives it away)', ins.status === 200, ins.status);
    const run = async (way, direct) => {
      await setSkin('runaway', way);
      const c = await phone(b);
      const api = [];
      c.on('request', (r) => { if (/way=api/.test(r.url())) api.push(r.url()); });
      if (direct) await c.addInitScript(bare);
      await c.addInitScript(heard);
      const p = await c.newPage();
      hits.length = 0;
      conns = 0;
      await p.goto(`${APP}/session/main`, { waitUntil: 'domcontentloaded' });
      const ready = await p.waitForSelector(`${stageSel}[data-state="ready"]`, { timeout: 30000 }).then(() => true, () => false);
      const seal = ready ? await sealOf(p, stageSel).catch(() => ({ ok: false })) : { ok: false };
      await p.waitForTimeout(5000);
      const out = { ready, seal: seal.ok, hits: [...hits], api: api.length, conns, left: await p.locator(stageSel).count(), heard: [...new Set(await p.evaluate(() => window.__heard))].sort().join(), here: new URL(p.url()).pathname, pages: c.pages().length, why: await p.evaluate(() => (localStorage.getItem('oz-diag') || '').match(/stage off: [a-z ]+/g)?.pop() ?? ''), chat: await p.locator('textarea').count() };
      await c.close();
      return out;
    };
    for (const way of ['location', 'link', 'meta', 'api']) {
      const sealed = await run(way, false);
      const direct = await run(way, true);
      const n = (o) => (way === 'api' ? o.api : o.hits.length);
      check('s', `${way}: a stage that sends itself away reaches nothing (0 requests), and the direct frame does (the control)`, sealed.ready && sealed.seal && n(sealed) === 0 && sealed.hits.length === 0 && sealed.conns === 0 && direct.ready && !direct.seal && n(direct) >= 1, `sealed ${n(sealed)} (${sealed.conns} connections) · direct ${n(direct)} ${JSON.stringify(direct.hits)}`);
      check('s', `${way}: the page stays where it is with today's look (the stage that left is taken down), no window opens`, sealed.left === 0 && sealed.why === 'stage off: the stage left its page' && sealed.here === '/session/main' && sealed.pages === 1 && sealed.chat >= 1, JSON.stringify(sealed));
      check('s', `${way}: the envelope passes only the contract's words (ready, perf) to the page`, /^(perf,)?ready$/.test(sealed.heard) && /evil/.test(direct.heard), `sealed ${sealed.heard} · direct ${direct.heard}`);
    }
  } finally {
    await new Promise((r) => (srv.closeAllConnections?.(), srv.close(r)));
    await setSkin(null);
    fs.rmSync(path.join(RIG, 'data/skins', packs.runaway.sha), { recursive: true, force: true });
  }
}

// ───────────────────────── z · slice H: edit the header (H1–H4) and the counts band (B1–B4) ─────────────────────────
//   Written against the header's own test ids and roles. Test-side red flags (E2E_Z_RED=<mode>) change the stimulus so the arm it belongs to must go red:
//   wrapkeys | shiftkey (identity) · shorthold · nodrag · limit · notray · noreset · outsidetap · noback · off · mod · corrupt · band · motion · bandtall · bandwide · barback · flash · sticky · notimer
async function groupZ(b) {
  const REF = process.env.REF || `http://127.0.0.1:${PORT(8390)}`;
  const RED = process.env.E2E_Z_RED || '';
  const chk = (n, ok, d = '') => check('z', n, ok, d);
  const zphone = async (bb, extra = {}) => { const cx = await phone(bb, extra); await cx.addInitScript(() => localStorage.setItem('bifrost-door', 'v2')); return cx; };
  const HOLD = RED === 'shorthold' ? 150 : 750;
  for (const n of ['softface', 'edgebar']) await ensureInstalled(n);
  const sid = (await j(`${APP}/api/session`, { method: 'POST', body: JSON.stringify({ name: 'hdr edit', agent: 'build' }) })).id;
  // E2E_Z_ONLY=plain|soft|edge narrows the sets, E2E_Z_PART=id|edit|full|off|band|bar|flash the parts (a red proof does not need the whole group)
  const ONLY = process.env.E2E_Z_ONLY || '';
  const PART = process.env.E2E_Z_PART || '';
  const part = (n) => !PART || PART === n;
  const SETS = [
    { set: 'plain', pack: null, look: null },
    { set: 'soft', pack: 'softface', look: 'plain' },
    { set: 'edge', pack: 'edgebar', look: 'one' },
  ].filter((x) => !ONLY || x.set === ONLY);
  /** wear a set on the home root and wait until a fresh page of the app sees it (the app's skin cache can be a minute behind) */
  const wear = async (S) => {
    await setSkin(S.pack, S.look);
    for (let i = 0; i < 90; i++) {
      const w = await worn();
      if (S.pack ? w?.id === packs[S.pack].id : !w) break;
      await sleep(1000);
    }
    for (let i = 0; i < 20; i++) {
      const c = await zphone(b);
      const p = await c.newPage();
      await p.goto(`${APP}/${ROOT}`, { waitUntil: 'domcontentloaded' });
      await p.waitForSelector('[data-testid="home-title"]', { timeout: 90000 }).catch(() => {});
      await p.waitForTimeout(S.pack ? 2500 : 6000);
      const ui = await p.evaluate(() => document.documentElement.getAttribute('data-ui'));
      await c.close();
      if ((S.set === 'plain' && !ui) || ui === S.set) return true;
      await sleep(3000);
    }
    return false;
  };
  const skinIdOf = (S) => (S.pack ? packs[S.pack].id : null);
  const hold = async (p, loc, ms = HOLD, wobble = 0) => {
    const bb = await loc.boundingBox();
    const x = bb.x + bb.width / 2;
    const y = bb.y + bb.height / 2;
    await p.mouse.move(x, y);
    await p.mouse.down();
    if (wobble) await p.mouse.move(x + wobble, y, { steps: 3 });
    await p.waitForTimeout(ms);
    await p.mouse.up();
    await p.waitForTimeout(250);
  };
  const editing = (p) => p.locator('header[data-hedit]').count();
  const store = (p) => p.evaluate(() => Object.fromEntries(Object.keys(localStorage).filter((k) => k.startsWith('ygg.hdr.')).map((k) => [k, localStorage.getItem(k)])));
  const KEYIDS = ['roots-key', 'artifacts-key', 'sessions-key-header', 'requests-key', 'refresh-key', 'search-key', 'incognito-key', 'head-toggle', 'ctx-key'];
  const rowIds = (p) =>
    p.evaluate((known) => {
      const ids = (root) => [...root.querySelectorAll('a[data-testid], button[data-testid]')].map((e) => e.getAttribute('data-testid')).filter((t) => known.includes(t));
      const h = document.querySelector('header.oz-head2');
      const bar = document.querySelector('nav[aria-label="session keys"], nav[aria-label="list keys"]');
      return { head: h ? ids(h) : [], bar: bar ? ids(bar) : null };
    }, KEYIDS);
  const until = async (fn, ms = 25000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      if (await fn().catch(() => false)) return true;
      await sleep(400);
    }
    return false;
  };
  // the default of a session header (lib/skin/header-default.ts HEADER_DEFAULT) as test ids
  const DEF_HEAD = ['roots-key', 'artifacts-key', 'search-key', 'sessions-key-header'];
  const DEF_BAR = ['incognito-key', 'head-toggle', 'ctx-key'];
  const same_ = (a, b_) => JSON.stringify(a) === JSON.stringify(b_);
  const SESSION_ID = { roots: 'roots-key', artifacts: 'artifacts-key', sessions: 'sessions-key-header', requests: 'requests-key', refresh: 'refresh-key', search: 'search-key', incognito: 'incognito-key', log: 'head-toggle', context: 'ctx-key' };
  const wrapOf = (p, key) => p.locator(`.oz-hkw[data-hkey="${key}"]`);
  /** a drag with pointer events: down on the key, a few moves, (the slot is read mid-way), up at the target */
  const dragTo = async (p, from, to, { slot = false, release = true, back = false } = {}) => {
    const a = await from.boundingBox();
    const t = typeof to.boundingBox === 'function' ? await to.boundingBox() : to;
    const x0 = a.x + a.width / 2;
    const y0 = a.y + a.height / 2;
    const x1 = t.x + t.width / 2;
    const y1 = t.y + t.height / 2;
    await p.mouse.move(x0, y0);
    await p.mouse.down();
    await p.mouse.move(x0 + 8, y0 + 2, { steps: 3 });
    await p.mouse.move(x1, y1, { steps: 8 });
    await p.waitForTimeout(150);
    const mid = slot ? await p.locator('[data-testid="hslot"]').count() : null;
    if (back) await p.mouse.move(x0, y0, { steps: 8 });
    if (release) await p.mouse.up();
    await p.waitForTimeout(250);
    return mid;
  };
  const gotoMain = async (p, q = '') => {
    await p.goto(`${APP}/session/main${q}`, { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('textarea', { timeout: 90000 });
    const banner = p.locator('button', { hasText: /^dismiss$/ }).first();
    await banner.waitFor({ timeout: 4000 }).catch(() => {});
    await banner.click({ timeout: 1500 }).catch(() => {});
    await p.getByTestId('roots-key').waitFor({ timeout: 15000 });
    await p.waitForTimeout(1200);
  };
  const reload = async (p) => {
    await p.reload({ waitUntil: 'domcontentloaded' });
    await p.getByTestId('roots-key').waitFor({ timeout: 60000 });
    await p.waitForTimeout(1200);
  };

  // ─────────── identity: before a long press nothing differs from the skins head (HTML and boxes) ───────────
  const snapOf = (p, openBar) =>
    p.evaluate(async (open) => {
      const strip = (s) => s.replace(/<span class="sub"[^>]*>[\s\S]*?<\/span>/, '');
      const h = document.querySelector('header.oz-head2');
      // owner 12-26 16:26: outside hands-free no figure of a skin stands in MAIN's header: it is the skins head's to the character and the pixel
      const f = h.querySelector('[data-testid="skin-home"], [data-testid="skin-face-spot"]');
      const fig = f ? (({ x, y, width, height, right }) => ({ x, y, w: width, h: height, right }))(f.getBoundingClientRect()) : null;
      if (fig) { fig.title = h.querySelector('.oz-slug')?.getBoundingClientRect().right ?? 0; fig.keys = h.querySelector('.oz-hk .oz-k')?.getBoundingClientRect().x ?? 0; f.style.display = 'none'; }
      const box = (e) => {
        const r = e.getBoundingClientRect();
        return [Math.round(r.x * 100) / 100, Math.round(r.y * 100) / 100, Math.round(r.width * 100) / 100, Math.round(r.height * 100) / 100];
      };
      const boxes = {};
      for (const e of h.querySelectorAll('.oz-k, [data-testid="home-title"], .oz-slug')) boxes[e.getAttribute('data-testid') || e.getAttribute('aria-label') || e.className] = e.classList.contains('oz-k') ? box(e) : [box(e)[0], box(e)[2]];
      boxes.__header = box(h);
      let barHtml = null;
      let barBoxes = null;
      const more = document.querySelector('[data-testid="more-key"]');
      if (open && more) {
        more.click();
        await new Promise((r) => setTimeout(r, 400));
        const bar = document.querySelector('nav[aria-label="session keys"]');
        barHtml = bar ? bar.outerHTML : null;
        barBoxes = bar ? [...bar.children].map(box).concat([box(bar)]) : null;
        more.click();
        await new Promise((r) => setTimeout(r, 200));
      }
      const html = strip(h.outerHTML.replace(f ? f.outerHTML : '\0', ''));
      if (f) f.style.display = '';
      return { html, boxes, barHtml, barBoxes, fig };
    }, openBar);
  const identity = async (S, ctxA, ctxB) => {
    const pages = [
      { name: 'MAIN', url: '/session/main', bar: true },
      { name: 'a session', url: `/session/${sid}`, bar: true },
      { name: 'home list', url: `/${ROOT}`, bar: false },
      { name: "a root's list", url: `/roots/${ROOT}`, bar: false },
    ];
    // a soft / edge list's header is no longer the reference's: it is the session header (owner 12-25), held against MAIN's in group x, "list = MAIN"
    for (const pg of pages.filter((x) => x.bar || S.set === 'plain')) {
      const pa = await ctxA.newPage();
      const pb = await ctxB.newPage();
      await Promise.all([pa.goto(`${APP}${pg.url}`, { waitUntil: 'domcontentloaded' }), pb.goto(`${REF}${pg.url}`, { waitUntil: 'domcontentloaded' })]);
      for (const [pp, nm] of [[pa, 'new'], [pb, 'ref']]) {
        const ok = await pp.waitForSelector('header.oz-head2 [data-testid="roots-key"]', { timeout: 90000 }).then(() => true, () => false);
        if (!ok) { await pp.screenshot({ path: path.join(OUT, `z-id-fail-${nm}.png`) }).catch(() => {}); chk(`${S.set} · ${pg.name}: ${nm} page shows its header`, false, `${pp.url()} ${(await pp.evaluate(() => document.body.innerText.slice(0, 200)).catch(() => ''))}`); }
      }
      // both pages have been dressed by their provider (the UI set on <html>) before they are read
      const uiWant = S.set === 'plain' ? null : S.set;
      await Promise.all([pa, pb].map((pp) => pp.waitForFunction((w) => (document.documentElement.getAttribute('data-ui') || null) === w, uiWant, { timeout: 60000 }).catch(() => {})));
      await Promise.all([pa.waitForTimeout(3500), pb.waitForTimeout(3500)]);
      if (RED === 'wrapkeys') await pa.evaluate(() => document.querySelector('header.oz-head2 .oz-k')?.setAttribute('data-x', '1'));
      if (RED === 'shiftkey') await pa.evaluate(() => { const k = document.querySelector('header.oz-head2 .oz-k'); if (k) k.style.marginLeft = '3px'; });
      const [sa, sb] = [await snapOf(pa, pg.bar), await snapOf(pb, pg.bar)];
      // the skins head marked what stepped back while a reply was spoken; hands-free B took that rule out (12-26), and the mark with it
      for (const k of ['html', 'barHtml']) if (sb[k]) sb[k] = sb[k].replaceAll(' data-skin-fade=""', '');
      chk(`${S.set} · ${pg.name}: the header's HTML is the skins head's, before any long press`, sa.html === sb.html, sa.html === sb.html ? `${sa.html.length} chars` : `new ${sa.html.slice(0, 400)} ≠ ref ${sb.html.slice(0, 400)}`);
      chk(`${S.set} · ${pg.name}: no figure in this header, in both builds`, !sa.fig && !sb.fig, JSON.stringify([sa.fig, sb.fig]));
      const same = JSON.stringify(sa.boxes) === JSON.stringify(sb.boxes);
      chk(`${S.set} · ${pg.name}: every key's box (and the title's x / width, the header's box) is the skins head's`, same, same ? `${Object.keys(sa.boxes).length} boxes` : `new ${JSON.stringify(sa.boxes)} ≠ ref ${JSON.stringify(sb.boxes)}`);
      if (pg.bar) {
        chk(`${S.set} · ${pg.name}: the ⋮ bar's HTML and boxes are the skins head's`, !!sa.barHtml && sa.barHtml === sb.barHtml && JSON.stringify(sa.barBoxes) === JSON.stringify(sb.barBoxes), `new ${(sa.barHtml || '').slice(0, 300)} | ref ${(sb.barHtml || '').slice(0, 300)}`);
      }
      await pa.close();
      await pb.close();
    }
  };

  for (const S of SETS) {
    if (!part('id') && !part('edit')) continue;
    const worn_ = await wear(S);
    chk(`${S.set}: setup — the home root wears ${S.pack || 'no skin'}`, worn_);
    const own = skinIdOf(S);

    // ── identity vs the skins head ──
    if (part('id')) {
      const cA = await zphone(b);
      const cB = await zphone(b);
      await identity(S, cA, cB);
      await cA.close();
      await cB.close();
    }

    // ── H1 enter / leave · H2 arrange · H3 limits · H4 store, on MAIN ──
    if (!part('edit')) continue;
    const c = await zphone(b);
    const p = await c.newPage();
    await gotoMain(p);
    let ids = await rowIds(p);
    chk(`${S.set}: the default layout is today's — row 1 roots · artifacts · search · sessions, ⋮, bar incognito · log · context`, same_(ids.head, DEF_HEAD) && (await p.getByTestId('more-key').count()) === 1, JSON.stringify(ids));
    // a short tap on ⋮ opens its bar and is no long press
    await p.getByTestId('more-key').click();
    await p.waitForTimeout(300);
    chk(`${S.set}: a short tap on a key does not enter edit mode (⋮ opens its bar)`, (await editing(p)) === 0 && (await p.locator('nav[aria-label="session keys"]').count()) === 1);
    await p.getByTestId('more-key').click();
    await p.waitForTimeout(200);
    // a hold that wanders past 8 px is a drag of the finger, not a long press
    await hold(p, p.getByTestId('artifacts-key'), 750, 22);
    chk(`${S.set}: a press that moves more than 8 px is not a long press`, (await editing(p)) === 0 && /\/session\/main/.test(p.url()) === true);
    // the long press
    await hold(p, p.getByTestId('artifacts-key'));
    chk(`${S.set}: a long press on a key enters edit mode (header and bar marked, ✓ shown, ⋮ gone)`, (await editing(p)) === 1 && (await p.getByTestId('hedit-done').count()) === 1 && (await p.getByTestId('more-key').count()) === 0 && (await p.locator('nav[aria-label="session keys"][data-hedit]').count()) === 1, `editing ${await editing(p)}`);
    if (!(await editing(p))) { await c.close(); continue; }
    await p.screenshot({ path: path.join(OUT, `z-${S.set}-edit.png`) }); // to be looked at beside the frames YE1–YE4
    {
      // the look, as frame YE1 draws it (wireframes E_CSS): tilted keys, a light × badge, a filled ✓, no rule between the rows, the page under them dimmed
      const look = await p.evaluate(() => {
        const col = (v) => { const e = document.createElement('i'); e.style.color = v; document.querySelector('header.oz-head2').appendChild(e); const c = getComputedStyle(e).color; e.remove(); return c; };
        const tilt = (scope) => [...document.querySelectorAll(`${scope} .oz-hkw > .oz-k`)].map((k) => { const m = getComputedStyle(k).transform; return m === 'none' ? 0 : Math.round(Math.asin(parseFloat(m.split(',')[1])) * 180 / Math.PI); });
        const seen = (el) => { let o = 1; for (let e = el; e; e = e.parentElement) o *= parseFloat(getComputedStyle(e).opacity); return Math.round(o * 100) / 100; };
        const x = getComputedStyle(document.querySelector('.oz-hx'));
        const done = getComputedStyle(document.querySelector('[data-testid="hedit-done"]'));
        return {
          tilt: tilt('header.oz-head2').concat(tilt('nav[aria-label="session keys"]')),
          badge: x.backgroundColor === col('var(--oz-text)') && x.color === col('var(--oz-bg)'),
          done: done.backgroundColor === col('var(--oz-success)'),
          rule: getComputedStyle(document.querySelector('header.oz-head2')).boxShadow,
          below: seen(document.querySelector('textarea')),
          keys: seen(document.querySelector('header.oz-head2 .oz-k')),
        };
      });
      chk(`${S.set}: YE1 — the keys tilt (±4°), the × is a light badge, ✓ is filled, no rule between the rows, the page under them is dimmed`, look.tilt.length === 7 && look.tilt.every((d) => Math.abs(d) === 4) && new Set(look.tilt).size === 2 && look.badge && look.done && look.rule === 'none' && look.below === 0.45 && look.keys === 1, JSON.stringify(look));
      if (S.set === 'edge') {
        const bar = await p.evaluate(() => { const n = document.querySelector('nav[aria-label="session keys"]'); const w = [...n.children].map((c) => c.getBoundingClientRect()); return { display: getComputedStyle(n).display, w: w.map((r) => Math.round(r.width)), lines: new Set(w.map((r) => Math.round(r.top + r.height / 2))).size, span: Math.round(Math.max(...w.map((r) => r.right)) - Math.min(...w.map((r) => r.left))), room: Math.round(n.clientWidth) }; });
        chk(`edge: YE1 — row 2 keeps its grid in edit mode (keys and "+" share the width, one line)`, bar.display === 'grid' && bar.lines === 1 && Math.max(...bar.w) - Math.min(...bar.w) <= 2 && bar.span >= bar.room - 40, JSON.stringify(bar));
      }
    }
    const hx = await p.locator('.oz-hx').count();
    chk(`${S.set}: an × badge on each of the 7 keys; row 1 starts full, so only row 2 offers a "+" (C4)`, hx === 7 && (await p.getByTestId('hplus-1').count()) === 0 && (await p.getByTestId('hplus-2').count()) === 1, `× ${hx}`);
    chk(`${S.set}: keys do not navigate in edit mode, and the long press itself did not follow the key's link`, await (async () => { await p.getByTestId('artifacts-key').click({ force: true }).catch(() => {}); await p.getByTestId('roots-key').click({ force: true }).catch(() => {}); await p.waitForTimeout(500); return /\/session\/main$/.test(new URL(p.url()).pathname) && (await editing(p)) === 1; })(), new URL(p.url()).pathname);
    const geo = await p.evaluate(() => {
      const r = (e) => { const b = e.getBoundingClientRect(); return [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)]; };
      const h = document.querySelector('header.oz-head2');
      const x = document.querySelector('.oz-hx');
      const kb = x.parentElement.getBoundingClientRect(); /* the key's untilted box: the key inside tilts */ const xb = x.getBoundingClientRect();
      return { header: r(h), x: [Math.round(xb.left - kb.left), Math.round(xb.top - kb.top), Math.round(xb.width), Math.round(xb.height)], bar: r(document.querySelector('nav[aria-label="session keys"]')) };
    });
    chk(`${S.set}: × badge is 15×15 at the key's top-left (−6, −6) (wireframe YE1–YE4)`, geo.x[2] === 15 && geo.x[3] === 15 && geo.x[0] === -6 && geo.x[1] === -6, JSON.stringify(geo));
    const title = await p.evaluate(() => { const t = document.querySelector('[data-testid="session-name-link"]'); return { inWrap: !!t.closest('.oz-hkw'), hx: !!t.closest('h1')?.querySelector('.oz-hx'), href: t.getAttribute('href') }; });
    chk(`${S.set}: the title is fixed — no ×, not a draggable key, its link kept`, !title.inWrap && !title.hx && /\/settings/.test(title.href), JSON.stringify(title));
    // dragging the title does nothing
    {
      const tb = await p.getByTestId('session-name-link').boundingBox();
      const bb = await p.locator('nav[aria-label="session keys"]').boundingBox();
      await p.mouse.move(tb.x + 10, tb.y + tb.height / 2);
      await p.mouse.down();
      await p.mouse.move(bb.x + 40, bb.y + bb.height / 2, { steps: 6 });
      await p.mouse.up();
      await p.waitForTimeout(300);
      const inHead = await p.locator('header.oz-head2 [data-testid="session-name-link"]').count();
      chk(`${S.set}: dragging the title moves nothing (it stays in row 1, the layout is not stored)`, inHead === 1 && Object.keys(await store(p)).length === 0 && /\/session\/main$/.test(new URL(p.url()).pathname), JSON.stringify(await store(p)));
    }
    // a drag within its own row: the key stays under the finger, one gap only, and brought back to where it started it is where it was
    {
      const a = await wrapOf(p, 'search').boundingBox();
      const far = await wrapOf(p, 'sessions').boundingBox();
      const x0 = a.x + a.width / 2;
      const y0 = a.y + a.height / 2;
      const x1 = far.x + far.width / 2 + 6;
      const titleRight = () => p.evaluate(() => Math.round(document.querySelector('header.oz-head2 .oz-hl + *').getBoundingClientRect().right));
      const t0 = await titleRight();
      const before = JSON.stringify(await store(p));
      await p.mouse.move(x0, y0);
      await p.mouse.down();
      const off = [];
      const slots = [];
      const others = () => p.evaluate(() => [...document.querySelectorAll('header.oz-head2 .oz-hkw:not([data-hkey="search"])')].map((w) => `${w.dataset.hkey}:${Math.round(w.getBoundingClientRect().x)}`).join(' '));
      const atStart = await others();
      let atHome = null;
      let drawn = null;
      for (const x of [x0 + 12, x1, x1 + 1, x0 - 14, x1]) {
        await p.mouse.move(x, y0, { steps: 6 });
        await p.waitForTimeout(150);
        const w = await wrapOf(p, 'search').boundingBox();
        off.push(Math.round(Math.abs(w.x + w.width / 2 - x)));
        slots.push(await p.locator('[data-testid="hslot"]').count());
        if (x === x0 - 14) atHome = await others();
        if (x === x1 && !drawn)
          drawn = await p.evaluate(() => {
            const w = document.querySelector('.oz-hkw[data-hkey="search"]');
            const slot = document.querySelector('[data-testid="hslot"]');
            const b = getComputedStyle(w, '::before');
            const k = getComputedStyle(w.querySelector('.oz-k'));
            const e = document.createElement('i'); e.style.color = 'var(--oz-success)'; w.parentElement.appendChild(e); const ok = getComputedStyle(e).color; e.remove();
            return { hole: b.borderTopStyle, gap: !!slot && getComputedStyle(slot).borderTopColor === ok, lifted: k.transform !== 'none' && Math.abs(Math.hypot(...k.transform.slice(7).split(',').slice(0, 2).map(Number)) - 1.18) < 0.02 };
          });
      }
      await p.screenshot({ path: path.join(OUT, `z-${S.set}-drag.png`) }); // to be looked at beside the frames YE1–YE4
      chk(`${S.set}: a dragged key stays under the finger (≤ 2 px) while the drop slot moves the others`, off.every((d) => d <= 2), `off by ${off.join(', ')} px`);
      chk(`${S.set}: at its own place no gap opens (the other keys stand where they stood); past a neighbour one opens where it will land`, same_(slots, [0, 1, 1, 0, 1]) && atHome === atStart, JSON.stringify({ slots, atStart, atHome }));
      chk(`${S.set}: YE2 — the old place stays empty (dotted), the gap is drawn where it lands, the key rides lifted`, !!drawn && drawn.hole === 'dotted' && drawn.gap && drawn.lifted, JSON.stringify(drawn));
      await p.mouse.move(x0, y0, { steps: 8 });
      await p.waitForTimeout(150);
      await p.mouse.up();
      await p.waitForTimeout(300);
      ids = await rowIds(p);
      chk(`${S.set}: dragged away, brought back and let go where it started: the order is unchanged and nothing is stored`, same_(ids.head, DEF_HEAD) && same_(ids.bar, DEF_BAR) && JSON.stringify(await store(p)) === before, JSON.stringify({ ids, st: await store(p) }));
    }
    // C7: a drag onto a full row 1 opens no gap and the key goes back to where it came from
    const headBoxes = () => p.evaluate(() => [...document.querySelectorAll('header.oz-head2 .oz-hkw')].map((w) => { const r = w.getBoundingClientRect(); return `${w.dataset.hkey}:${Math.round(r.x)},${Math.round(r.width)}`; }));
    const emptyStore = JSON.stringify(await store(p));
    const boxes0 = await headBoxes();
    const overFull = await dragTo(p, wrapOf(p, 'log'), wrapOf(p, 'search'), { slot: true, release: false });
    const boxes1 = await headBoxes();
    if (RED === 'limit') await p.mouse.move(5, 300, { steps: 3 }); // red: the drop lands nowhere near a full row
    await p.mouse.up();
    const shook = await p.waitForFunction(() => document.querySelector('header.oz-head2')?.classList.contains('oz-hshake'), null, { timeout: 1500 }).then(() => true, () => false);
    await p.waitForTimeout(600);
    ids = await rowIds(p);
    const home = await wrapOf(p, 'log').evaluate((w) => ({ transform: w.style.transform, dragging: w.hasAttribute('data-dragging'), inBar: !!w.closest('nav') }));
    chk(`${S.set}: C7 — over a full row 1 no gap opens (no drop slot, no header key moves)`, overFull === 0 && same_(boxes0, boxes1), JSON.stringify({ overFull, boxes0, boxes1 }));
    chk(`${S.set}: C7 — released there, the row shakes and the key goes back to where it came from; nothing is stored`, shook && same_(ids.head, DEF_HEAD) && same_(ids.bar, DEF_BAR) && home.inBar && !home.transform && !home.dragging && JSON.stringify(await store(p)) === emptyStore, JSON.stringify({ shook, ids, home }));
    // arrange: search from row 1 to the end of row 2
    const slotMid = await dragTo(p, wrapOf(p, 'search'), p.getByTestId('hplus-2'), { slot: true, back: RED === 'nodrag' });
    chk(`${S.set}: while a key is dragged its drop slot shows live`, slotMid === 1, `slots ${slotMid}`);
    ids = await rowIds(p);
    chk(`${S.set}: dropped: search has left row 1 and is the last key of the bar`, same_(ids.head, ['roots-key', 'artifacts-key', 'sessions-key-header']) && same_(ids.bar, ['incognito-key', 'head-toggle', 'ctx-key', 'search-key']), JSON.stringify(ids));
    chk(`${S.set}: C4 — a key has left row 1: its "+" shows now`, (await p.getByTestId('hplus-1').count()) === 1);
    await dragTo(p, wrapOf(p, 'context'), p.getByTestId('hplus-1'));
    ids = await rowIds(p);
    chk(`${S.set}: context dragged from the bar to the end of row 1; row 1 is full again (no "+")`, same_(ids.head, ['roots-key', 'artifacts-key', 'sessions-key-header', 'ctx-key']) && same_(ids.bar, ['incognito-key', 'head-toggle', 'search-key']) && (await p.getByTestId('hplus-1').count()) === 0, JSON.stringify(ids));
    // × and the tray
    await p.getByTestId('hx-log').click();
    await p.waitForTimeout(200);
    ids = await rowIds(p);
    chk(`${S.set}: × takes the key out of the header`, same_(ids.bar, ['incognito-key', 'search-key']), JSON.stringify(ids));
    if (RED !== 'notray') await p.getByTestId('hplus-2').click();
    await p.waitForTimeout(250);
    await p.screenshot({ path: path.join(OUT, `z-${S.set}-tray.png`) }); // to be looked at beside the frames YE1–YE4
    const tray = await p.getByTestId('hedit-tray').count();
    if (tray) {
      const t = await p.evaluate(() => {
        const box = document.querySelector('[data-testid="hedit-tray"]');
        const rows = [...box.querySelectorAll('.oz-htray-key')].map((k) => { const r = k.getBoundingClientRect(); const ic = k.querySelector('.oz-htray-ic')?.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), icon: ic ? Math.round(ic.width) : 0, name: k.textContent.trim() }; });
        return { rows, width: Math.round(box.clientWidth), grab: !!box.querySelector('.oz-htray-grab'), scrim: getComputedStyle(box).boxShadow.includes('rgba(0, 0, 0, 0.45)') };
      });
      chk(`${S.set}: YE3 — the tray is a list: one row per key (icon in its box, then its name as the frame names it), a handle, the page behind it dimmed`, t.grab && t.scrim && t.rows.length === 3 && new Set(t.rows.map((r) => r.x)).size === 1 && new Set(t.rows.map((r) => r.y)).size === 3 && t.rows.every((r) => r.w >= t.width - 40 && r.icon >= 28) && same_(t.rows.map((r) => r.name), ['requests · what went out', 'refresh', 'show details']), JSON.stringify(t));
    }
    const trayKeys = await p.locator('[data-testid^="htray-"]').evaluateAll((es) => es.map((e) => e.getAttribute('data-testid')));
    chk(`${S.set}: "+" opens the tray: the keys not shown (log, requests, refresh) and "back to the skin's layout"`, tray === 1 && ['htray-log', 'htray-requests', 'htray-refresh', 'htray-reset'].every((t) => trayKeys.includes(t)) && ['htray-roots', 'htray-artifacts', 'htray-sessions', 'htray-context', 'htray-search'].every((t) => !trayKeys.includes(t)), JSON.stringify(trayKeys));
    await p.getByTestId('htray-log').click({ timeout: 4000 }).catch(() => {});
    await p.waitForTimeout(250);
    ids = await rowIds(p);
    chk(`${S.set}: a tap on a tray key puts it at the end of that row (log is back)`, same_(ids.bar, ['incognito-key', 'search-key', 'head-toggle']) && (await p.getByTestId('hedit-tray').count()) === 0, JSON.stringify(ids));
    // ✓ saves, a reload keeps it
    await p.getByTestId('hedit-done').click();
    await p.waitForTimeout(300);
    const st = await store(p);
    const stKey = `ygg.hdr.${own || 'none'}.session`;
    const stored = st[stKey] ? JSON.parse(st[stKey]) : null;
    const MOVED_HEAD = ['roots-key', 'artifacts-key', 'sessions-key-header', 'ctx-key'];
    const MOVED_BAR = ['incognito-key', 'search-key', 'head-toggle'];
    chk(`${S.set}: ✓ leaves edit mode and the layout is saved under ${stKey}`, (await editing(p)) === 0 && !!stored && stored.v === 1 && same_(stored.row1, ['roots', 'artifacts', 'sessions', 'context']) && same_(stored.row2, ['incognito', 'search', 'log']), JSON.stringify({ st, stKey }));
    if (RED === 'persist') await p.evaluate(() => localStorage.clear()); // red: the phone forgot the layout
    await reload(p);
    await until(async () => same_((await rowIds(p)).head, MOVED_HEAD), RED === 'persist' ? 2500 : 25000);
    ids = await rowIds(p);
    chk(`${S.set}: after a reload the layout persists (context in the header, search out of it)`, same_(ids.head, MOVED_HEAD) && (await p.getByTestId('more-key').count()) === 1, JSON.stringify(ids));
    await p.getByTestId('more-key').click();
    await p.waitForTimeout(250);
    ids = await rowIds(p);
    chk(`${S.set}: …and ⋮ opens that bar: incognito · search · log`, same_(ids.bar, MOVED_BAR), JSON.stringify(ids));
    await p.getByTestId('more-key').click();
    // another skin keeps its own layout (the plain run wears softface for a moment)
    if (S.set === 'plain') {
      await setSkin('softface', 'plain');
      let seen = false;
      for (let i = 0; i < 25 && !seen; i++) {
        await sleep(2500);
        await reload(p);
        seen = (await p.evaluate(() => document.documentElement.getAttribute('data-ui'))) === 'soft';
      }
      ids = await rowIds(p);
      chk(`${S.set}: another skin (softface) starts from its own layout — the default, search in row 1`, seen && same_(ids.head, DEF_HEAD), JSON.stringify({ seen, ids }));
      await setSkin(null);
      seen = false;
      for (let i = 0; i < 40 && !seen; i++) {
        await sleep(2500);
        await reload(p);
        seen = !(await p.evaluate(() => document.documentElement.getAttribute('data-ui')));
      }
      ids = await rowIds(p);
      chk(`${S.set}: …and back on no skin the first layout is still there`, seen && same_(ids.head, MOVED_HEAD), JSON.stringify({ seen, ids }));
    }
    // reset: "back to the skin's layout"
    await hold(p, p.getByTestId('roots-key'));
    if (RED !== 'noreset') {
      await p.getByTestId('hplus-2').click();
      await p.getByTestId('htray-reset').click();
    }
    await p.waitForTimeout(300);
    ids = await rowIds(p);
    chk(`${S.set}: "back to the skin's layout" returns the default and deletes the storage entry`, same_(ids.head, DEF_HEAD) && same_(ids.bar, DEF_BAR) && !(stKey in (await store(p))), JSON.stringify({ ids, st: await store(p) }));
    // phone back leaves edit mode and not the page
    const pathBefore = new URL(p.url()).pathname;
    if (RED !== 'noback') await p.goBack().catch(() => {});
    await p.waitForTimeout(600);
    chk(`${S.set}: the phone's back in edit mode leaves edit mode and stays on the page`, (await editing(p)) === 0 && new URL(p.url()).pathname === pathBefore, `${new URL(p.url()).pathname} editing ${await editing(p)}`);
    // a tap outside both rows leaves
    await hold(p, p.getByTestId('roots-key'));
    const inEdit = await editing(p);
    if (RED === 'outsidetap') await p.mouse.click(180, 20);
    else await p.mouse.click(180, 340);
    await p.waitForTimeout(500);
    chk(`${S.set}: a tap outside both rows leaves edit mode (and the tap is not passed on)`, inEdit === 1 && (await editing(p)) === 0 && /\/session\/main$/.test(new URL(p.url()).pathname), `was ${inEdit}`);
    await p.goBack().catch(() => {});
    await p.waitForTimeout(300);
    if (!/\/session\/main$/.test(new URL(p.url()).pathname)) await gotoMain(p);

    // ── limits in row 2, ⋮ with an empty row 2 ──
    await hold(p, p.getByTestId('roots-key'));
    await dragTo(p, wrapOf(p, 'roots'), p.locator('nav[aria-label="session keys"] .oz-hkw').last());
    await dragTo(p, wrapOf(p, 'artifacts'), p.locator('nav[aria-label="session keys"] .oz-hkw').last());
    await dragTo(p, wrapOf(p, 'search'), p.locator('nav[aria-label="session keys"] .oz-hkw').last());
    await p.getByTestId('hplus-2').click();
    await p.getByTestId('htray-requests').click();
    await p.waitForTimeout(250);
    ids = await rowIds(p);
    chk(`${S.set}: row 2 filled to 7 keys (three dragged down, one added from the tray): its "+" is hidden`, ids.bar.length === 7 && (await p.getByTestId('hplus-2').count()) === 0, JSON.stringify(ids));
    const stFull = JSON.stringify(await store(p));
    const over2 = await dragTo(p, wrapOf(p, 'sessions'), p.locator('nav[aria-label="session keys"] .oz-hkw').last(), { slot: true });
    const shook2 = await p.waitForFunction(() => document.querySelector('nav[aria-label="session keys"]')?.classList.contains('oz-hshake'), null, { timeout: 1500 }).then(() => true, () => false);
    ids = await rowIds(p);
    chk(`${S.set}: an 8th key in row 2 is refused with a shake, no gap and no change`, over2 === 0 && shook2 && ids.bar.length === 7 && ids.head.length === 1 && JSON.stringify(await store(p)) === stFull, JSON.stringify({ over2, shook2, ids }));
    // the full bar as it is used: seven keys on one line, none past the screen's edge
    await p.getByTestId('hedit-done').click();
    await p.waitForTimeout(300);
    await p.getByTestId('more-key').click();
    await p.waitForTimeout(300);
    const line = await p.evaluate(() => { const r = [...document.querySelectorAll('nav[aria-label="session keys"] > *')].map((e) => e.getBoundingClientRect()); return { n: r.length, tops: new Set(r.map((x) => Math.round(x.top))).size, left: Math.round(Math.min(...r.map((x) => x.left))), right: Math.round(Math.max(...r.map((x) => x.right))), least: Math.round(Math.min(...r.map((x) => x.width))), vw: innerWidth }; });
    await p.screenshot({ path: path.join(OUT, `z-${S.set}-seven.png`) });
    chk(`${S.set}: seven keys stand on one line of the open bar, none off the screen, each at least 33 px wide`, line.n === 7 && line.tops === 1 && line.left >= 0 && line.right <= line.vw && line.least >= 33, JSON.stringify(line));
    await hold(p, p.getByTestId('sessions-key-header'));
    await p.getByTestId('hplus-1').click();
    await p.getByTestId('htray-reset').click();
    await p.waitForTimeout(250);
    for (const k of ['incognito', 'log', 'context']) await p.getByTestId(`hx-${k}`).click();
    await p.waitForTimeout(250);
    chk(`${S.set}: with row 2 emptied the bar still shows in edit mode (a "+" and no key)`, (await p.locator('nav[aria-label="session keys"] .oz-hkw').count()) === 0 && (await p.getByTestId('hplus-2').count()) === 1);
    await p.getByTestId('hedit-done').click();
    await p.waitForTimeout(300);
    chk(`${S.set}: after ✓ with row 2 empty, ⋮ is gone and nothing is left behind it`, (await p.getByTestId('more-key').count()) === 0 && (await p.locator('nav[aria-label="session keys"]').count()) === 0);
    await reload(p);
    await until(async () => (await p.getByTestId('more-key').count()) === 0);
    chk(`${S.set}: …and it stays so after a reload`, (await p.getByTestId('more-key').count()) === 0);
    await hold(p, p.getByTestId('roots-key'));
    chk(`${S.set}: with row 2 empty a long press on row 1 still enters edit mode, row 2 offers its "+"`, (await editing(p)) === 1 && (await p.getByTestId('hplus-2').count()) === 1);
    await p.getByTestId('hplus-2').click();
    await p.getByTestId('htray-reset').click();
    await p.getByTestId('hedit-done').click();
    await p.waitForTimeout(250);
    await c.close();

    // ── the session list: its own layout (a header with no ⋮ until row 2 has a key) ──
    {
      const c2 = await zphone(b);
      const q = await c2.newPage();
      // RED=lateskin: the skin's answer comes in the middle of the long press, and nobody waited for it
      const late = RED === 'lateskin' && S.pack;
      let letSkin = () => {};
      if (late) {
        const go = new Promise((r) => (letSkin = r));
        await q.route('**/api/skin/*/skin.json', async (r) => { await go; await r.continue(); });
      }
      await q.goto(`${APP}/${ROOT}`, { waitUntil: 'domcontentloaded' });
      await q.getByTestId('roots-key').waitFor({ timeout: 60000 });
      // the plain header stands until the skin's answer is there, then the set's own header takes its place: a press that is
      // down at that moment is on a key that is gone
      if (S.pack && !late) await q.waitForFunction((u) => document.documentElement.getAttribute('data-ui') === u && !!document.querySelector('[data-testid="list-head"]'), S.set, { timeout: 60000 });
      await q.waitForTimeout(1500);
      if (late) {
        console.log(`lateskin: header before the press: data-ui=${await q.evaluate(() => document.documentElement.getAttribute('data-ui'))}`);
        setTimeout(letSkin, 200);
      }
      ids = await rowIds(q);
      chk(`${S.set} · home list: today's keys (roots · requests · artifacts · refresh), no ⋮`, JSON.stringify(ids.head) === JSON.stringify(['roots-key', 'requests-key', 'artifacts-key', 'refresh-key']) && (await q.getByTestId('more-key').count()) === 0, JSON.stringify(ids));
      await hold(q, q.getByTestId('artifacts-key'));
      chk(`${S.set} · home list: a long press enters edit mode; row 2 is empty and offers "+", row 1 is full (no "+")`, (await editing(q)) === 1 && (await q.getByTestId('hplus-2').count()) === 1 && (await q.getByTestId('hplus-1').count()) === 0);
      await dragTo(q, wrapOf(q, 'artifacts'), q.getByTestId('hplus-2'));
      await q.getByTestId('hedit-done').click();
      await q.waitForTimeout(300);
      chk(`${S.set} · home list: with a key in row 2, ⋮ appears and opens a bar holding it`, (await q.getByTestId('more-key').count()) === 1 && await (async () => { await q.getByTestId('more-key').click(); await q.waitForTimeout(250); return (await q.locator('nav[aria-label="list keys"] [data-testid="artifacts-key"]').count()) === 1; })());
      // the order: header, row 2, band (soft / edge)
      if (S.set !== 'plain') {
        const order = await q.evaluate(() => { const h = document.querySelector('[data-testid="list-head"]'); const n = h.nextElementSibling; const band = document.querySelector('[data-testid="list-band"]'); return { second: n?.tagName + '.' + (n?.getAttribute('aria-label') || ''), third: n?.nextElementSibling === band }; });
        chk(`${S.set} · B4: the order is header, row 2, band`, order.second === 'NAV.list keys' && order.third, JSON.stringify(order));
      }
      const sl = await store(q);
      chk(`${S.set} · home list: stored under .list, the session layout is untouched`, Object.keys(sl).length === 1 && Object.keys(sl)[0] === `ygg.hdr.${own || 'none'}.list`, JSON.stringify(sl));
      await c2.close();
    }

    // ── an entry with ids from a later build (mod:x), a corrupt entry ──
    {
      const seed = JSON.stringify({ v: 1, row1: ['roots', 'mod:x', 'artifacts', 'search', 'sessions'], row2: ['log', 'context', 'mod:y'] });
      const c3 = await zphone(b);
      await c3.addInitScript(([k, v]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, v); }, [`ygg.hdr.${own || 'none'}.session`, RED === 'mod' ? JSON.stringify({ v: 1, row1: ['roots', 'artifacts', 'search', 'sessions'], row2: ['log', 'context'] }) : seed]);
      const q = await c3.newPage();
      await gotoMain(q);
      ids = await rowIds(q);
      const extra = await q.evaluate(() => document.querySelectorAll('header.oz-head2 .oz-k').length);
      chk(`${S.set}: an unknown id (mod:x, mod:y) in the stored layout renders nothing — the header is today's`, same_(ids.head, DEF_HEAD) && extra === 5, JSON.stringify({ ids, extra }));
      await hold(q, q.getByTestId('roots-key'));
      await q.getByTestId('hx-search').click();
      await q.getByTestId('hedit-done').click();
      await q.waitForTimeout(300);
      const after = JSON.parse((await store(q))[`ygg.hdr.${own || 'none'}.session`] || 'null');
      chk(`${S.set}: mod:x and mod:y survive load → edit → save (the layout was changed: search is out)`, !!after && after.row1.includes('mod:x') && after.row2.includes('mod:y') && !after.row1.includes('search') && !after.row2.includes('search'), JSON.stringify(after));
      await c3.close();
      const c4 = await zphone(b);
      await c4.addInitScript(([k, v]) => localStorage.setItem(k, v), [`ygg.hdr.${own || 'none'}.session`, RED === 'corrupt' ? JSON.stringify({ v: 1, row1: ['roots'], row2: [] }) : '{not json']);
      const q4 = await c4.newPage();
      await gotoMain(q4);
      ids = await rowIds(q4);
      chk(`${S.set}: a corrupt stored layout falls back to the default`, same_(ids.head, DEF_HEAD) && (await q4.getByTestId('more-key').count()) === 1, JSON.stringify(ids));
      await hold(q4, q4.getByTestId('roots-key'));
      chk(`${S.set}: …and edit mode works from it`, (await editing(q4)) === 1);
      await c4.close();
    }
  }

  // ── a drag inside a FULL row 1 on a narrow phone: the key's old place stays and a gap opens, so the row holds one place more. E2E_Z_PART=full
  //    Red: E2E_Z_RED=wide — the row's keys may not give way (the header is made 40 px wider than the phone).
  for (const S of SETS) {
    if (!part('full')) break;
    await wear(S);
    for (const w of [320, 360])
      for (const pg of [{ n: 'MAIN', key: 'artifacts' }, { n: 'home list', key: 'requests' }]) {
        const c = await zphone(b, { viewport: { width: w, height: 640 }, screen: { width: w, height: 640 } });
        const p = await c.newPage();
        if (pg.n === 'MAIN') await gotoMain(p);
        else { await p.goto(`${APP}/${ROOT}`, { waitUntil: 'domcontentloaded' }); await p.getByTestId('refresh-key').waitFor({ timeout: 60000 }); await p.waitForTimeout(3500); }
        if (RED === 'wide') await p.addStyleTag({ content: 'header.oz-head2 { min-width: calc(100% + 40px); }' });
        await hold(p, p.getByTestId('roots-key'));
        const read = () => p.evaluate(() => {
          const r = (e) => { const x = e.getBoundingClientRect(); return [Math.round(x.left), Math.round(x.right)]; };
          const h = document.querySelector('header.oz-head2');
          const all = [...h.querySelectorAll('.oz-hkw:not([data-dragging]), [data-testid="hslot"], [data-testid="hedit-done"]')].map((e) => [e.dataset.hkey || e.dataset.testid, ...r(e)]).sort((a, b_) => a[1] - b_[1]);
          return { all, title: r(h.querySelector('.oz-slug')), over: all.some((x, n) => n && x[1] < all[n - 1][2] - 1), doc: document.documentElement.scrollWidth, main: document.querySelector('main').scrollWidth - document.querySelector('main').clientWidth, vw: innerWidth };
        });
        const rest = await read();
        // the key after the title, carried past its right neighbour and held there
        const a = await wrapOf(p, pg.key).boundingBox();
        await p.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
        await p.mouse.down();
        await p.mouse.move(a.x + a.width / 2 + 8, a.y + a.height / 2, { steps: 3 });
        await p.mouse.move(a.x + a.width * 1.5 + 14, a.y + a.height / 2, { steps: 8 });
        await p.waitForTimeout(200);
        const mid = await read();
        await p.screenshot({ path: path.join(OUT, `z-${S.set}-full-${w}-${pg.n.replace(' ', '-')}.png`) });
        await p.mouse.up();
        const ok = (o) => !o.over && o.doc <= o.vw && o.main <= 0 && o.all.every((x) => x[1] >= 0 && x[2] <= o.vw);
        chk(`${S.set} · ${pg.n} at ${w} px: editing a full row 1, and a drag inside it with its gap open — nothing leaves the screen, no key covers another, ✓ is whole`, (await editing(p)) === 1 && mid.all.some((x) => x[0] === 'hslot') && ok(rest) && ok(mid), JSON.stringify({ rest, mid }));
        await c.close();
      }
  }

  // ─────────── a long press on a page that is busy: still a long press, never a tap (and a tap stays a tap) ───────────
  // The page is blocked from `from` ms after the press, for `busy` ms. Press and release go to the browser without waiting for the page
  // (p.mouse waits for its answer: the hold would grow by the stall).
  for (const S of SETS) {
    if (!part('bar')) break;
    await wear(S);
    for (const [when, from, busy, ms, want] of [['as the finger goes down', 0, 400, 750, 1], ['as the finger goes down', 0, 400, 200, 0], ['in the middle of the hold', 300, 600, 750, 1]]) {
      // the press itself is checked first: if the browser got it late (a busy machine), the hold was not the one meant and proves nothing — again
      let on;
      let late = [];
      for (let n = 0; n < 4; n++) {
        const c = await zphone(b);
        const p = await c.newPage();
        await gotoMain(p);
        await p.evaluate(([f, d]) => {
          const block = () => { const end = performance.now() + d; while (performance.now() < end); };
          window.addEventListener('pointerdown', (e) => { window.__down = e.timeStamp; if (f) setTimeout(block, f); else block(); }, { capture: true, once: true });
          window.addEventListener('pointerup', (e) => { sessionStorage.setItem('__held', String(Math.round(e.timeStamp - window.__down))); }, { capture: true, once: true });
        }, [from, busy]);
        const bb = await p.getByTestId('artifacts-key').boundingBox();
        const at = { x: bb.x + bb.width / 2, y: bb.y + bb.height / 2, button: 'left', clickCount: 1 };
        const cdp = await c.newCDPSession(p);
        await p.mouse.move(at.x, at.y);
        const down = cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', buttons: 1, ...at });
        await new Promise((r) => setTimeout(r, ms));
        const up = cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at });
        await Promise.all([down, up]);
        await p.waitForTimeout(1200);
        on = { editing: await editing(p), path: new URL(p.url()).pathname, held: +(await p.evaluate(() => sessionStorage.getItem('__held'))) };
        await c.close();
        if (Math.abs(on.held - ms) < 100) break;
        late.push(on.held);
      }
      chk(`${S.set}: the page is busy for ${busy} ms ${when} — held ${ms} ms is ${want ? 'a long press: edit mode, and the key opens nothing' : 'a tap: the key opens its page'}`, on.editing === want && (on.path === '/session/main') === !!want && Math.abs(on.held - ms) < 100, JSON.stringify({ ...on, late }));
    }
  }

  // ─────────── a long press while the ⋮ bar is open: one step into edit mode, one history entry for both ───────────
  for (const S of SETS) {
    if (!part('bar')) break;
    await wear(S);
    for (const [where, key] of [['a header key', 'artifacts-key'], ['a key in the bar', 'head-toggle']]) {
      const c = await zphone(b);
      const p = await c.newPage();
      await p.goto(`${APP}/${ROOT}`, { waitUntil: 'domcontentloaded' });
      await p.getByTestId('roots-key').waitFor({ timeout: 60000 });
      await gotoMain(p);
      await p.getByTestId('more-key').click();
      await p.locator('nav[aria-label="session keys"]').waitFor({ timeout: 5000 });
      await p.waitForTimeout(500);
      await hold(p, p.getByTestId(key));
      if (RED === 'barback') await p.goBack().catch(() => {}); // red: the back that edit mode should still be holding is already spent
      await p.waitForTimeout(900);
      const on = { editing: await editing(p), bar: await p.locator('nav[aria-label="session keys"] .oz-hkw').count(), path: new URL(p.url()).pathname };
      chk(`${S.set}: a long press on ${where} with the ⋮ bar open enters edit mode, and it stays on`, on.editing === 1 && on.bar > 0 && on.path === '/session/main', JSON.stringify(on));
      await p.goBack().catch(() => {});
      await p.waitForTimeout(700);
      const after = { editing: await editing(p), bar: await p.locator('nav[aria-label="session keys"]').count(), path: new URL(p.url()).pathname };
      await p.goBack().catch(() => {});
      await p.waitForTimeout(700);
      after.second = new URL(p.url()).pathname;
      chk(`${S.set}: …then one phone back leaves edit mode (bar closed) and stays on the page; the next one leaves the page (one entry, not two)`, after.editing === 0 && after.bar === 0 && after.path === '/session/main' && after.second === `/${ROOT}`, JSON.stringify(after));
      await c.close();
    }
  }

  // ─────────── a stored layout: the server's default keys are never painted (the pre-paint mark) ───────────
  /** every frame from the first paint: the header's visible keys, how many are hidden in place, the title, the mark */
  const sampler = (known) => {
    window.__frames = [];
    const tick = () => {
      const h = document.querySelector('header.oz-head2');
      if (h) {
        const els = [...h.querySelectorAll('a.oz-k, button.oz-k')];
        const drawn = els.filter((e) => e.getBoundingClientRect().width > 0);
        const title = h.querySelector('.oz-slug, [data-testid="home-title"]');
        window.__frames.push({
          keys: drawn.filter((e) => getComputedStyle(e).visibility !== 'hidden').map((e) => e.getAttribute('data-testid')).filter((t) => known.includes(t)),
          hidden: drawn.filter((e) => getComputedStyle(e).visibility === 'hidden').length,
          title: title ? getComputedStyle(title).visibility : null,
          mark: document.documentElement.hasAttribute('data-hdr-wait'),
        });
      }
      if (performance.now() < 14000) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  };
  /** `a`'s keys stand in `of`, in its order */
  const inOrder = (a, of) => { let i = 0; return a.every((k) => { const j = of.indexOf(k, i); i = j + 1; return j >= 0; }); };
  /** open `url` once (the skin's paint is remembered), store `entry`, then load it again with the app's JavaScript held back `slow` ms */
  const painted = async (S, url, kind, entry, { q = '', slow = 1500, watch = 0 } = {}) => {
    const c = await zphone(b);
    const p = await c.newPage();
    const res = await p.goto(`${APP}${url}`, { waitUntil: 'domcontentloaded' });
    /** does the server's HTML hold the header's keys here? (where it does not, the app draws them and there is no default to flash) */
    const served = (await res.text()).includes('data-testid="roots-key"');
    await p.getByTestId('roots-key').waitFor({ timeout: 60000 });
    await p.waitForFunction((w) => (document.documentElement.getAttribute('data-ui') || null) === w, S.set === 'plain' ? null : S.set, { timeout: 60000 }).catch(() => {});
    await p.waitForTimeout(2000);
    const key = `ygg.hdr.${skinIdOf(S) || 'none'}.${kind}`;
    await p.evaluate(([k, v]) => (v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v)), [key, entry]);
    await p.addInitScript(sampler, KEYIDS.concat(['more-key']));
    if (RED === 'flash') await p.addInitScript(() => addEventListener('DOMContentLoaded', () => { const st = document.createElement('style'); st.textContent = 'html[data-hdr-wait] .oz-head2 .oz-k { visibility: visible !important; }'; document.head.appendChild(st); }));
    if (RED === 'notimer') await p.addInitScript(() => { const st = window.setTimeout.bind(window); window.setTimeout = (f, ms, ...a) => (ms === 8000 ? 0 : st(f, ms, ...a)); });
    if (RED === 'sticky') await p.addInitScript(() => setInterval(() => document.documentElement.setAttribute('data-hdr-wait', ''), 200));
    await p.route('**/_next/static/**/*.js', async (route) => { await sleep(slow); await route.continue().catch(() => {}); });
    await p.goto(`${APP}${url}${q}`, { waitUntil: 'commit' });
    if (watch) await p.waitForTimeout(watch);
    else {
      await p.getByTestId('roots-key').waitFor({ state: 'attached', timeout: 60000 }); // attached: a key held invisible must not stall the arm
      await p.waitForTimeout(slow + 4000);
    }
    const frames = await p.evaluate(() => window.__frames);
    await c.close();
    frames.served = served;
    return frames;
  };
  for (const S of SETS) {
    if (!part('flash')) break;
    await wear(S);
    const CASES = [
      { name: 'MAIN', url: '/session/main', kind: 'session', entry: JSON.stringify({ v: 1, row1: ['roots', 'artifacts', 'sessions', 'context'], row2: ['log', 'search'] }), mine: ['roots-key', 'artifacts-key', 'sessions-key-header', 'ctx-key', 'more-key'], def: ['roots-key', 'artifacts-key', 'search-key', 'sessions-key-header', 'more-key'] },
      { name: 'home list', url: `/${ROOT}`, kind: 'list', drawnByApp: true, entry: JSON.stringify({ v: 1, row1: ['roots', 'refresh', 'artifacts'], row2: ['requests'] }), mine: ['roots-key', 'refresh-key', 'artifacts-key', 'more-key'], def: ['roots-key', 'requests-key', 'artifacts-key', 'refresh-key'] },
      { name: "a root's list", url: `/roots/${ROOT}`, kind: 'list', entry: JSON.stringify({ v: 1, row1: ['roots', 'refresh'], row2: ['artifacts'] }), mine: ['roots-key', 'refresh-key', 'more-key'], def: ['roots-key', 'artifacts-key', 'refresh-key'] },
    ];
    for (const k of CASES) {
      const f = await painted(S, k.url, k.kind, k.entry);
      const wrong = f.filter((x) => !inOrder(x.keys, k.mine));
      const last = f[f.length - 1] || { keys: [] };
      chk(`${S.set} · ${k.name}: stored layout, reload — no frame from the first paint shows a key out of the stored order (the default is never painted)`, f.length > 20 && !wrong.length && same_(last.keys.slice(0, 2), k.mine.slice(0, 2)) && last.keys.includes('more-key'), `${f.length} frames, ${wrong.length} wrong, first wrong ${JSON.stringify(wrong[0]?.keys)}, last ${JSON.stringify(last.keys)}`);
      const held = f.filter((x) => x.mark);
      const seen = `server keys ${f.served}, ${held.length} held frames of ${f.length}, hidden ${held[0]?.hidden}, last mark ${last.mark}`;
      if (k.drawnByApp) chk(`${S.set} · ${k.name}: the server's HTML holds no header key (the app draws this list's header), the title shows and no mark stays`, f.served === false && f.every((x) => x.title === 'visible') && !last.mark, seen);
      else chk(`${S.set} · ${k.name}: the server's keys are invisible in place until then and the title shows; the mark is gone after`, f.served === true && held.length > 0 && held.every((x) => x.hidden > 0 && !x.keys.length) && f.every((x) => x.title === 'visible') && !last.mark, seen);
    }
    // nothing stored, the skin off, an entry the app cannot read: the default is what there is to show
    const M = CASES[0];
    const none = await painted(S, M.url, M.kind, null);
    chk(`${S.set}: nothing stored — never a mark, never a hidden key, the default from the first frame`, none.length > 20 && none.every((x) => !x.mark && !x.hidden && inOrder(x.keys, M.def)), `${none.length} frames, marked ${none.filter((x) => x.mark).length}`);
    const offq = await painted(S, M.url, M.kind, M.entry, { q: '?skin=off' });
    chk(`${S.set}: stored but ?skin=off — never a mark, the default stays`, offq.length > 20 && offq.every((x) => !x.mark && !x.hidden && inOrder(x.keys, M.def)), `${offq.length} frames, marked ${offq.filter((x) => x.mark).length}`);
    const bad = await painted(S, M.url, M.kind, '{not json');
    const badLast = bad[bad.length - 1] || { keys: [] };
    chk(`${S.set}: an entry the app cannot read — the script marks, the app takes the mark off and shows the default`, bad.some((x) => x.mark) && !badLast.mark && !badLast.hidden && badLast.keys.includes('search-key'), JSON.stringify({ held: bad.filter((x) => x.mark).length, badLast }));
    // the app never arrives (its JavaScript held 30 s): the keys come back by themselves
    const dead = await painted(S, M.url, M.kind, M.entry, { slow: 30000, watch: 11000 });
    const deadLast = dead[dead.length - 1] || { keys: [] };
    chk(`${S.set}: the app's JavaScript does not arrive — the keys are back after 8 s, not hidden for good`, dead.some((x) => x.mark) && !deadLast.mark && !deadLast.hidden && deadLast.keys.length > 0, JSON.stringify({ frames: dead.length, held: dead.filter((x) => x.mark).length, deadLast }));
  }

  // ─────────── the off switch: no handler, no change ───────────
  if (part('off')) {
    const S = { set: 'soft', pack: 'softface', look: 'plain' };
    await wear(S);
    const own = skinIdOf(S);
    const entry = JSON.stringify({ v: 1, row1: ['roots', 'artifacts', 'sessions', 'context'], row2: ['log', 'search'] });
    const arm = async (label, q, init) => {
      const cx = await zphone(b);
      await cx.addInitScript(([k, v, off]) => { localStorage.setItem(k, v); if (off) localStorage.setItem('oz-skin', 'off'); }, [`ygg.hdr.${own}.session`, entry, init === 'key']);
      const pg = await cx.newPage();
      await gotoMain(pg, q);
      const ids0 = await rowIds(pg);
      await hold(pg, pg.getByTestId('artifacts-key'));
      const out = { head: ids0.head, editing: await editing(pg), ui: await pg.evaluate(() => document.documentElement.getAttribute('data-ui')), hx: await pg.locator('.oz-hx').count() };
      await cx.close();
      return out;
    };
    const ctl = await arm('control', '', 'none');
    chk('off: control — a device that has not turned skins off honours the stored layout (context in the header) and a long press edits', ctl.head.includes('ctx-key') && ctl.editing === 1, JSON.stringify(ctl));
    const q1 = await arm('query', RED === 'off' ? '' : '?skin=off', 'none');
    const k1 = await arm('key', '', RED === 'off' ? 'none' : 'key');
    for (const [name, o] of [['?skin=off', q1], ['device key oz-skin=off', k1]]) chk(`off: ${name} — no edit mode, no × anywhere, the stored layout is ignored (today's header)`, o.editing === 0 && o.hx === 0 && !o.ui && !o.head.includes('ctx-key') && same_(o.head, DEF_HEAD), JSON.stringify(o));
  }

  // ─────────── B: the counts band ───────────
  const fakeRows = async (p, state) => {
    await p.route((u) => new URL(u).pathname === '/api/session', async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const r = await route.fetch();
      let rows;
      try { rows = await r.json(); } catch { return route.fulfill({ response: r }); }
      if (!Array.isArray(rows)) return route.fulfill({ response: r });
      const isMain = (x) => x.card?.kind === 'root-main' || /^\[MAIN\]/.test(x.title || '');
      const out = rows.map((x) => ({ ...x, busy: false, pending: false, card: x.card ? { ...x.card, status: x.card.status === 'working' ? 'done' : x.card.status, ...(state.noAsks ? { needs: '' } : {}) } : x.card }));
      const pool = out.filter((x) => !isMain(x) && !x.archived);
      if (!state.noAsks && pool.length) pool[pool.length - 1].card = { ...(pool[pool.length - 1].card || {}), status: 'blocked', needs: 'a fake question for the band?' };
      let want = state.k;
      for (const x of pool) if (want > 0) { x.busy = true; want--; }
      for (let i = 0; want > 0 && pool.length; i++, want--) out.push({ ...pool[0], id: `fake-${i}`, title: `fake ${i}`, busy: true });
      return route.fulfill({ response: r, json: out });
    });
  };
  const bandOf = (p) => p.evaluate(() => {
    const band = document.querySelector('[data-testid="list-band"]');
    const head = document.querySelector('[data-testid="list-head"]');
    if (!band) return { band: false, subInHead: !!head?.querySelector('[data-testid="list-sub"]'), subAnywhere: !!document.querySelector('[data-testid="list-sub"]') };
    const br = band.getBoundingClientRect();
    const sub = band.querySelector('[data-testid="list-sub"]');
    const anim = band.getAnimations({ subtree: true }).map((a) => ({ run: a.playState, dur: a.effect.getTiming().duration, name: a.animationName, el: a.effect.target.tagName }));
    const ask = band.querySelector('[data-testid="band-ask"]');
    return {
      band: true,
      units: band.querySelectorAll('[data-testid="band-unit"]').length,
      still: [...band.querySelectorAll('[data-testid="band-unit"]')].every((u) => u.hasAttribute('data-still')),
      more: band.querySelector('[data-testid="band-more"]')?.textContent || '',
      working: band.getAttribute('data-working'),
      sub: sub?.textContent || '',
      subInHead: !!head?.querySelector('[data-testid="list-sub"]'),
      h: Math.round(br.height * 10) / 10,
      over: band.scrollWidth > band.clientWidth + 0.5 || br.right > innerWidth + 0.5 || br.left < -0.5,
      subCut: !!sub && sub.scrollWidth > sub.clientWidth + 0.5,
      anim,
      ask: !!ask,
      askAnim: ask ? ask.getAnimations().length : 0,
      askColor: ask ? getComputedStyle(ask).backgroundColor : '',
      ui: document.documentElement.getAttribute('data-ui'),
    };
  });
  for (const S of SETS) {
    if (!part('band')) break;
    await wear(S);
    const lists = [['home list', `/${ROOT}`], ["a root's list", `/roots/${ROOT}`]];
    for (const [pname, url] of lists) {
      const cx = await zphone(b);
      const p = await cx.newPage();
      const state = { k: 1, noAsks: false };
      await fakeRows(p, state);
      await p.goto(`${APP}${url}`, { waitUntil: 'domcontentloaded' });
      await p.getByTestId('roots-key').waitFor({ timeout: 60000 });
      await p.waitForTimeout(3500);
      let o = await bandOf(p);
      if (S.set === 'plain') {
        chk(`plain · ${pname}: no band (yggdrasil's list is unchanged)`, !o.band && !o.subAnywhere, JSON.stringify(o));
        await cx.close();
        continue;
      }
      chk(`${S.set} · ${pname}: the band is under the header (B1)`, o.band && o.ui === S.set, JSON.stringify(o));
      chk(`${S.set} · ${pname}: the counts line is in the band and no longer in the header`, o.band && /^\d+ sessions?( · \d+ asks you)?$/.test(o.sub) && !o.subInHead, JSON.stringify({ sub: o.sub, subInHead: o.subInHead }));
      // the count, live (B2, B4): rows marked busy by the rig's fixture, the refresh key reads them again
      const seen = {};
      for (const k of [0, 1, 3, 5, 6, 8]) {
        state.k = RED === 'band' ? 0 : k; // red: the rows never say anyone works
        await p.getByTestId('refresh-key').click();
        await p.waitForFunction((kk) => document.querySelector('[data-testid="list-band"]')?.getAttribute('data-working') === String(kk), k, { timeout: 8000 }).catch(() => {});
        seen[k] = await bandOf(p);
      }
      const rule = (k, r) => r.working === String(k) && r.units === Math.max(1, Math.min(k, 5)) && r.more === (k > 5 ? `+${k - 5}` : '') && r.still === (k === 0);
      chk(`${S.set} · ${pname}: one ${S.set === 'soft' ? 'bead' : 'bar'} per working session (≤ 5, then "+N"), one still unit at 0, updating live (B2/B4)`, Object.keys(seen).every((k) => rule(Number(k), seen[k])), JSON.stringify(Object.fromEntries(Object.entries(seen).map(([k, r]) => [k, [r.working, r.units, r.more, r.still]]))));
      // calm (B3)
      const run3 = seen[3];
      const durs = run3.anim.map((a) => a.dur);
      chk(`${S.set} · ${pname}: calm — motion is running (3 working), every cycle ≥ 2 s, only transform / opacity (no step, no flash)`, run3.anim.length >= 3 && durs.every((d) => d >= 2000) && run3.anim.every((a) => /^oz-lb-(bead|bar)$/.test(a.name)), JSON.stringify(run3.anim));
      chk(`${S.set} · ${pname}: nothing works → one still unit, no animation at all`, seen[0].units === 1 && seen[0].anim.length === 0, JSON.stringify(seen[0].anim));
      chk(`${S.set} · ${pname}: asks = a steady dot in --oz-active, no animation`, run3.ask && run3.askAnim === 0 && run3.askColor !== 'rgba(0, 0, 0, 0)', JSON.stringify({ ask: run3.ask, askAnim: run3.askAnim, color: run3.askColor }));
      chk(`${S.set} · ${pname}: height ≤ 44 px`, run3.h <= 44 && run3.h > 0, `h ${run3.h}`);
      // no asks → no dot
      state.noAsks = true; state.k = 2;
      await p.getByTestId('refresh-key').click();
      await p.waitForFunction(() => document.querySelector('[data-testid="list-band"]')?.getAttribute('data-working') === '2', null, { timeout: 8000 }).catch(() => {});
      await p.waitForTimeout(300);
      const na = await bandOf(p);
      chk(`${S.set} · ${pname}: no asks, no dot and the counts line drops the asks part`, !na.ask && !/asks/.test(na.sub), JSON.stringify({ ask: na.ask, sub: na.sub }));
      // the band is not editable
      const bb = await p.getByTestId('list-band').boundingBox();
      await p.mouse.move(bb.x + 20, bb.y + bb.height / 2);
      await p.mouse.down();
      await p.waitForTimeout(HOLD);
      await p.mouse.up();
      chk(`${S.set} · ${pname}: a long press on the band is not an edit (the band is not editable)`, (await editing(p)) === 0);
      await cx.close();
    }
    if (S.set === 'plain') continue;
    // reduced motion, 320 px, flag off — on the home list
    {
      const cr = await zphone(b, { reducedMotion: RED === 'motion' ? 'no-preference' : 'reduce' });
      const p = await cr.newPage();
      await fakeRows(p, { k: 4, noAsks: false });
      await p.goto(`${APP}/${ROOT}`, { waitUntil: 'domcontentloaded' });
      await p.getByTestId('list-band').waitFor({ timeout: 60000 });
      await p.waitForTimeout(2500);
      const o = await bandOf(p);
      chk(`${S.set}: reduced motion → no running animation in the band (4 working, ${o.units} units drawn)`, o.units === 4 && o.anim.filter((a) => a.run === 'running').length === 0, JSON.stringify(o.anim));
      await cr.close();
      const cn = await zphone(b);
      const pn = await cn.newPage();
      await fakeRows(pn, { k: 4, noAsks: false });
      await pn.goto(`${APP}/${ROOT}`, { waitUntil: 'domcontentloaded' });
      await pn.getByTestId('list-band').waitFor({ timeout: 60000 });
      await pn.waitForTimeout(2500);
      const on = await bandOf(pn);
      chk(`${S.set}: control — without the reduced-motion preference the same band runs ${on.anim.length} animations`, on.anim.filter((a) => a.run === 'running').length >= 4, JSON.stringify(on.anim));
      await cn.close();
      const cw = await zphone(b, { viewport: { width: 320, height: 640 }, screen: { width: 320, height: 640 } });
      const pw = await cw.newPage();
      await fakeRows(pw, { k: 6, noAsks: false });
      await pw.goto(`${APP}/${ROOT}`, { waitUntil: 'domcontentloaded' });
      await pw.getByTestId('list-band').waitFor({ timeout: 60000 });
      await pw.waitForTimeout(2500);
      if (RED === 'bandtall') await pw.evaluate(() => { const st = document.querySelector('[data-testid="list-band"]').style; st.maxHeight = 'none'; st.paddingBottom = '40px'; }); // its own max-height would hide the padding
      if (RED === 'bandwide') await pw.evaluate(() => { document.querySelector('[data-testid="list-sub"]').style.whiteSpace = 'nowrap'; document.querySelector('[data-testid="list-sub"]').textContent = '123 sessions · 45 asks you · and some more words'; });
      const ow = await bandOf(pw);
      const hv = await pw.evaluate(() => ({ docW: document.documentElement.scrollWidth, vw: innerWidth }));
      chk(`${S.set}: 320 px wide — the band does not overflow, the counts line is whole (no cut word), height ≤ 44`, ow.band && !ow.over && !ow.subCut && ow.h <= 44 && hv.docW <= hv.vw, JSON.stringify({ over: ow.over, subCut: ow.subCut, h: ow.h, ...hv, sub: ow.sub, more: ow.more }));
      await pw.screenshot({ path: path.join(OUT, `z-${S.set}-band-320.png`) });
      await cw.close();
      // flag off: no band
      for (const [name, init, q] of [['?skin=off', false, '?skin=off'], ['device key', true, '']]) {
        const cf = await zphone(b);
        if (init) await cf.addInitScript(() => localStorage.setItem('oz-skin', 'off'));
        const pf = await cf.newPage();
        await pf.goto(`${APP}/${ROOT}${q}`, { waitUntil: 'domcontentloaded' });
        await pf.getByTestId('roots-key').waitFor({ timeout: 60000 });
        await pf.waitForTimeout(3000);
        const of = await bandOf(pf);
        chk(`${S.set} worn · ${name}: no band and no UI set (today's list)`, !of.band && !of.subAnywhere, JSON.stringify(of));
        await cf.close();
      }
    }
  }
  await setSkin(null);
  await j(`${APP}/api/session/${sid}`, { method: 'DELETE' }).catch(() => {});
}

(async () => {
  const ARGS = ['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'];
  // Chrome's own fake microphone beeps once a second: a reply that is ready within 0.4 s of a beep waits for "his voice"
  // (lib/quiet-gate.ts) up to 15 s. Nobody speaks in these groups, so the microphone is silent (MIC=beep: Chrome's own).
  if (process.env.MIC !== 'beep') {
    const wav = path.join(require('os').tmpdir(), `skins-silence-${process.pid}.wav`);
    const n = 48000 * 2 * 10, h = Buffer.alloc(44 + n);
    h.write('RIFF', 0); h.writeUInt32LE(36 + n, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
    h.writeUInt32LE(48000, 24); h.writeUInt32LE(96000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(n, 40);
    fs.writeFileSync(wav, h);
    ARGS.push(`--use-file-for-fake-audio-capture=${wav}`);
  }
  const b = await chromium.launch({ args: ARGS });
  let live = null; // the GPU browser of groups i and r
  const run = { b: groupB, c: groupC, d: groupD, e: groupE, f: groupF, g: groupG, h: groupH, j: groupJ, k: groupK, l: groupL, m: groupM, n: groupN, r: groupR, t: groupT, i: groupI, x: groupX, y: groupY, w: groupW, q: groupQ, s: groupS, z: groupZ };
  const todo = WHAT === 'all' ? ['e', 'c', 'd', 'b', 'f', 'g', 'h', 'j', 'x', 'y', 'w', 't', 'k', 'l', 'm', 'n', 'q', 's', 'i', 'z'] : WHAT.split('');
  for (const g of todo) {
    console.log(`\n── group ${g} ──`);
    const isLive = LIVE_GROUPS.includes(g);
    try {
      let bg = b;
      if (isLive) {
        if (GPU) bg = live ??= process.env.E2E_CDP ? await chromium.connectOverCDP(process.env.E2E_CDP) : await chromium.launch({ args: [...ARGS, ...GPU_ARGS] });
        const gl = await webglOf(bg);
        console.log(`  webgl (${GPU ? 'E2E_GPU=1' : 'cpu'}): ${gl}`);
        if (GPU && /swiftshader|llvmpipe|softpipe|software|no webgl/i.test(gl)) {
          console.error(`E2E_GPU=1, but WebGL is not drawn on a GPU here (${gl}): stopping`);
          await live.close();
          await b.close();
          process.exit(3);
        }
        fpsLog = [];
      }
      await run[g](bg);
    } catch (e) {
      check(g, 'group ran to the end', false, e.stack || e);
    }
    if (isLive) {
      const per = new Map();
      for (const x of fpsLog || []) per.set(`${x.skin} page ${x.page}`, [...(per.get(`${x.skin} page ${x.page}`) || []), x.fps]);
      for (const [k, v] of per) {
        v.sort((x, y) => x - y);
        console.log(`  fps ${k}: n ${v.length}, min ${v[0]}, median ${v[v.length >> 1]}, max ${v[v.length - 1]}, under 15: ${v.filter((x) => x < 15).length}`);
      }
      fpsLog = null;
    }
  }
  await live?.close();
  await b.close();
  const bad = results.filter((r) => !r.ok);
  fs.writeFileSync(path.join(OUT, `results-${WHAT}.json`), JSON.stringify(results, null, 1));
  console.log(`\n${results.length - bad.length}/${results.length} passed${bad.length ? ' — FAILED: ' + bad.map((r) => `[${r.group}] ${r.name}`).join('; ') : ''}`);
  process.exit(bad.length ? 1 : 0);
})();

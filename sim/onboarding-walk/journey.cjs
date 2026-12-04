// journey.cjs — the rev 6 journey's own browser commands (spec onboarding-target-spec.md rev 6). The shared ones
// (claim, approve, login, line, use, trunk-nav, pair-mint, pair-scan, remove-device, kill, remove, unclaim, open) stay in
// phone.cjs; this file only adds what the rev 6 order needs, so the voice branch's edits to phone.cjs never collide.
//
//   node journey.cjs <command> <who> [args…]       (inside the ow-phone container; journey.sh runs it)
//     who:  desktop  the HOME PC's browser (desktop Chromium, 1280×800) — claims, gives the install line, approves, manages
//           phone-c  the phone, Chromium (Pixel 7) · phone-f the phone, Firefox at phone size (shipped prefs)
//     install-line              S3: the trunk's home page in the signed-in browser — the one install line it shows
//     scan-door <url> [ms]      S8: a fresh phone opens an "add your phone" QR's link and must reach the door BY ITSELF
//                               (no tap, no sign-in), while the computer is still coming up. Every main-frame document is
//                               recorded; a bare 5xx that is not a page (D13: "bifrost: upstream …", 502) is the red.
// Same state as phone.cjs: profiles in $WALK_STATE/browsers/<who>, the account in $WALK_STATE/secret, shots, a RESULT line.
'use strict';
const { chromium, firefox, devices } = require('playwright');
const fs = require('fs');
const path = require('path');

const ST = process.env.WALK_STATE || '/walk/state';
const ORIGIN = (process.env.WALK_ORIGIN || '').replace(/\/$/, '');
const TAG = process.env.WALK_TAG || 'j';
const [cmd, who, ...args] = process.argv.slice(2);
const SHOTS = path.join(ST, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
const t0 = Date.now();
const log = (...m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${who} ${cmd}:`, ...m);
const first = (s, n = 160) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const result = { cmd, who, ok: false, shots: [] };
let shotN = 0;
const PIXEL = (() => { const d = { ...devices['Pixel 7'] }; delete d.defaultBrowserType; return d; })();
const FF = { viewport: { width: 412, height: 839 }, deviceScaleFactor: 2.625, hasTouch: true };
const WHO = {
  desktop: { engine: 'chromium', opts: { viewport: { width: 1280, height: 800 } } },
  'phone-c': { engine: 'chromium', opts: PIXEL },
  'phone-f': { engine: 'firefox', opts: FF, prefs: { 'media.peerconnection.ice.loopback': false } },
};
async function open() {
  const w = WHO[who];
  if (!w) throw new Error(`who: ${Object.keys(WHO).join('|')}`);
  const dir = path.join(ST, 'browsers', who);
  fs.mkdirSync(dir, { recursive: true });
  const opts = { ...w.opts, ignoreHTTPSErrors: false, acceptDownloads: false };
  if (w.prefs) opts.firefoxUserPrefs = w.prefs;
  return (w.engine === 'firefox' ? firefox : chromium).launchPersistentContext(dir, opts);
}
async function shot(page, what) {
  shotN += 1;
  const f = path.join(SHOTS, `${TAG}-${who}-${shotN}-${what}.png`);
  await page.screenshot({ path: f, fullPage: false }).catch(() => {});
  result.shots.push(path.relative(ST, f));
}
const textOf = async (page) => first(await page.locator('body').innerText().catch(() => ''), 2000);

const C = {};

C['install-line'] = async (page) => {
  await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded', timeout: 20000 });
  let line = '', text = '';
  for (let i = 0; i < 30 && !line; i++) {
    text = await textOf(page);
    const m = text.match(/curl -fsSL (https:\/\/\S+\/install\/root\.sh) \| bash(?! -s)/);
    if (m) line = m[0];
    else await page.waitForTimeout(500);
  }
  result.line = line;
  result.landed = page.url().replace(ORIGIN, '');
  result.no_roots_words = /no roots connected yet/i.test(text);
  result.phone_words = /phone|scan/i.test(text.replace(/no QR or connect line/i, ''));
  await shot(page, 'install-line');
  log(`home page ${result.landed}: "${line || '(no install line)'}" · no-roots words ${result.no_roots_words}`);
  result.ok = !!line;
};

C['scan-door'] = async (page, url, ms = '60000') => {
  const nav = [];
  let hitLogin = false;
  page.on('response', async (r) => {
    try {
      const req = r.request();
      if (!req.isNavigationRequest() || r.frame() !== page.mainFrame()) return;
      const st = r.status(), ct = (r.headers()['content-type'] || '').split(';')[0];
      const p = r.url().replace(ORIGIN, '');
      const rec = { ms: Date.now() - t0, path: p.slice(0, 60), st, ct };
      if (st >= 500) rec.body = first(await r.text().catch(() => ''), 120);
      // D13's bare error: a 5xx that is not a page a person can wait on (text, no retry)
      rec.bare = st >= 500 && ct !== 'text/html';
      nav.push(rec);
      if (p.startsWith('/login')) hitLogin = true;
    } catch { /* a response we could not read */ }
  });
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  result.joined_banner = await page.waitForSelector('#p-joined', { state: 'visible', timeout: 10000 }).then(() => true, () => false);
  await shot(page, 'scanned');
  const until = Date.now() + Number(ms);
  let door = false, strandedFrom = 0;
  while (Date.now() < until) {
    door = await page.locator('[data-testid="tree-first"], [data-testid="pin-state"]').first().isVisible().catch(() => false);
    if (door) break;
    const last = nav[nav.length - 1];
    if (last && last.bare) {   // a bare error on screen: nothing reloads it — give up after 15 s of it
      strandedFrom = strandedFrom || Date.now();
      if (Date.now() - strandedFrom > 15000) { await shot(page, 'stranded'); break; }
    } else strandedFrom = 0;
    await page.waitForTimeout(400);
  }
  const me = await page.evaluate(async () => {
    try { const r = await fetch('/t/me', { cache: 'no-store' }); return { s: r.status, b: await r.json().catch(() => null) }; }
    catch (e) { return { s: 0, b: null }; }
  }).catch(() => ({ s: 0, b: null }));
  result.door = door;
  result.ms_to_door = door ? Date.now() - t0 : null;
  result.nav = nav;
  result.bare = nav.filter((n) => n.bare);
  result.offline_pages = nav.filter((n) => n.path.startsWith('/offline')).length;
  result.hit_login = hitLogin;
  result.role = (me.b && me.b.device && me.b.device.role) || '';
  result.device_id = (me.b && me.b.device && me.b.device.id) || '';
  result.landed = page.url().replace(ORIGIN, '');
  result.text = first(await textOf(page), 200);
  await shot(page, door ? 'door' : 'no-door');
  log(`scan → joined ${result.joined_banner} · ${nav.map((n) => `${n.path.split('#')[0]} ${n.st}${n.bare ? ' BARE' : ''}`).join(' → ')} · door ${door}${door ? ` in ${(result.ms_to_door / 1000).toFixed(1)} s` : ''} · role ${result.role || '-'}${result.bare.length ? ` · bare error: "${result.bare[0].body}"` : ''}`);
  result.ok = door && !hitLogin && result.bare.length === 0;
};

(async () => {
  if (!C[cmd]) { console.error('commands: ' + Object.keys(C).join(' ')); process.exit(64); }
  let ctx = null, rc = 1;
  try {
    ctx = await open();
    const page = ctx.pages()[0] || (await ctx.newPage());
    await C[cmd](page, ...args);
    rc = result.ok ? 0 : 1;
  } catch (e) {
    result.error = first(String(e && e.message).split('\n')[0], 300);
    log('ERROR', result.error);
    try { const p = ctx && ctx.pages()[0]; if (p) await shot(p, 'error'); } catch (x) { /* best effort */ }
  }
  result.ms = Date.now() - t0;
  console.log('RESULT ' + JSON.stringify(result));
  if (ctx) await ctx.close().catch(() => {});
  process.exit(rc);
})();

// Owner 12-26: "there is no footer to go from session list to main. Also if not in hand free mochi/vanta should be minimized".
// The two defects on a rig (sim/skins/rig.sh, SLOT), with the REAL Mochi and Vanta (real-packs.json), her WebGL on the GPU.
//   node footer-mini.cjs <outdir>     env: PW · SLOT · RIG · APP (point it at the branch point's app, :4304 + 100·SLOT, to see it red)
//     PARTS=list,main,narrow,drop,cost,leave  SKINS=blob,vanta   (cost, leave: only when named; BASE_APP=<the branch point's app>)
//   list    the MAIN bar on home's list and on another root's: there, in the set's look, opens MAIN, hold = talk, nothing under it
//   main    outside hands-free: only the 36 px figure in the header; on → full, off → small, the same frame, one fetch; recede only in it
//   narrow  320 px: five keys, long names, edit mode; no overflow, no key moved by the figure
//   drop    a main stage the host drops (slow · never ready): the header as without a skin
const { chromium, devices } = require(process.env.PW || 'playwright');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const HOME = process.env.HOME;
const OUT = process.argv[2] || path.join(HOME, '.cache/skins-apphost/footer-mini');
const SLOT = Number(process.env.SLOT || 0);
const PORT = (n) => n + 100 * SLOT;
const APP = process.env.APP || `http://127.0.0.1:${PORT(8300)}`;
const RIG = process.env.RIG || path.join(HOME, `.cache/skins-apphost/rig${SLOT ? `-s${SLOT}` : ''}`);
const PACKS = process.env.PACKS || path.join(HOME, '.cache/skins-apphost/packs');
const PARTS = (process.env.PARTS || 'list,main,narrow,drop').split(',');
const SKINS = (process.env.SKINS || 'blob,vanta').split(',');
const ROOT = 'skin0';
fs.mkdirSync(OUT, { recursive: true });
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail: String(detail) });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === '' ? '' : `  — ${String(detail).slice(0, 420)}`}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const j = async (u, o = {}) => {
  const r = await fetch(u, { ...o, headers: { 'content-type': 'application/json', ...(o.headers || {}) } });
  const t = await r.text();
  try { return JSON.parse(t); } catch { return t; }
};
const wear = (root, skin) => j(`${APP}/api/roots/${root}/skin`, { method: 'PUT', body: JSON.stringify(skin ?? { id: null }) });
const pathOf = (p) => new URL(p.url()).pathname;
const urlIs = (p, re) => p.waitForFunction((s) => new RegExp(s).test(location.pathname), re.source, { timeout: 20000 }).then(() => true, () => false);

async function realPacks() {
  const { packDir } = await import(path.join(process.env.YGG_SKIN || path.join(HOME, 'Work/skins/ygg-skin'), 'kit/lib/pack.mjs'));
  const pins = JSON.parse(fs.readFileSync(path.join(__dirname, 'real-packs.json'), 'utf8'));
  const out = {};
  for (const n of SKINS) {
    const repo = path.join(HOME, 'Work/skins', pins[n].repo);
    const commit = execFileSync('git', ['-C', repo, 'rev-parse', pins[n].rev]).toString().trim();
    const dir = path.join(OUT, `.real-${n}`);
    fs.mkdirSync(dir, { recursive: true });
    execFileSync('bash', ['-c', `git -C '${repo}' archive ${commit} pack | tar -x -C '${dir}'`]);
    const m = JSON.parse(fs.readFileSync(path.join(dir, 'pack/skin.json'), 'utf8'));
    const sha256 = packDir(path.join(dir, 'pack')).id;
    const line = { id: n, repo: `dweeb-xyz/${pins[n].repo}`, commit, sha256 };
    // both brains hold it: a root wears a pack from its own library
    for (const [base, tok] of [[PORT(4300), 'door-token'], [PORT(4311), 'lab/door-token']]) {
      const r = await fetch(`http://127.0.0.1:${base}/skins/install`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ygg-door': fs.readFileSync(path.join(RIG, tok), 'utf8').trim() }, body: JSON.stringify({ line }) });
      if (r.status !== 200) console.log(`  install ${n} on :${base}: ${r.status} ${(await r.text()).slice(0, 160)}`);
    }
    out[n] = { id: m.id, sha256, look: m.looks[0], theme: null, ui: m.ui };
  }
  return out;
}

const phone = async (b, w = 360, extra = {}) => {
  const c = await b.newContext({ ...devices['Pixel 7'], viewport: { width: w, height: 640 }, screen: { width: w, height: 640 }, deviceScaleFactor: 2, serviceWorkers: 'block', permissions: ['microphone'], ...extra });
  await c.addInitScript(() => {
    localStorage.setItem('bifrost-door', 'v2');
    localStorage.setItem('bifrost-first-turn', '1'); // this phone has talked once: a hold on the bar talks (its first talk is MAIN's card)
    // window.__ozSpeak without the voice-test room (e2e.cjs speakHook): only the first read of the flag says yes
    if (window.__hook === undefined && window === top && /[?&]hook\b/.test(location.search)) {
      const get = Storage.prototype.getItem;
      let n = 0;
      Storage.prototype.getItem = function (k) { return k === 'bifrost-voice-test' ? (++n === 1 ? '1' : null) : get.call(this, k); };
    }
  });
  return c;
};
const dismissAll = async (p) => {
  for (let k = 0; k < 6; k++) {
    const d = p.locator('button', { hasText: /^(dismiss|fine|ok, got it)$/ });
    if (!(await d.count())) break;
    await d.first().click({ timeout: 3000 }).catch(() => {});
    await p.waitForTimeout(250);
  }
};
const openMain = async (p, url = '/session/main?hook') => {
  await p.goto(APP + url, { waitUntil: 'domcontentloaded' });
  await p.waitForSelector('textarea, [data-testid="free-strip"]', { timeout: 40000 });
  await p.locator('button', { hasText: /^(dismiss|fine|ok, got it)$/ }).first().waitFor({ timeout: 5000 }).catch(() => {});
  await dismissAll(p);
};
const goFree = async (p) => {
  await p.locator('[data-testid="composer-mic"]').click({ timeout: 10000 });
  const ok = await p.waitForSelector('[data-testid="free-strip"]', { timeout: 40000 }).then(() => true, () => false);
  return ok;
};
const endFree = async (p) => {
  await p.waitForTimeout(900); // the strip ignores a tap right after it came up
  await p.locator('[data-testid="free-exit"]').click({ timeout: 10000 });
  return p.waitForSelector('textarea', { timeout: 15000 }).then(() => true, () => false);
};
const box = (p, sel) => p.evaluate((s) => { const r = document.querySelector(s)?.getBoundingClientRect(); return r ? { x: r.x, y: r.y, w: r.width, h: r.height, r: r.right, b: r.bottom } : null; }, sel);

// ── the list ──
async function list(b, n, skin) {
  const soft = skin.ui === 'soft';
  for (const [where, root, url, hit, main] of [
    ["home's list", ROOT, `/${ROOT}`, '[data-testid="roots-hit"]', /^\/session\/main\/?$/],
    ["another root's list", 'lab', '/roots/lab', '[data-testid="root-main"] .oz-roots-hit', /^\/session\/(?!main\/?$)/],
  ]) {
    const chk = (name, ok, d) => check(`[${n} · ${where}] ${name}`, ok, d);
    const c = await phone(b);
    const p = await c.newPage();
    // from MAIN by its sessions key, as the owner comes: the bar then goes BACK to it
    await p.goto(`${APP}/roots`, { waitUntil: 'domcontentloaded' });
    await p.locator(`[data-testid="root-row"][data-root="${root}"]`).click({ timeout: 40000 });
    await p.waitForSelector('textarea', { timeout: 40000 });
    await dismissAll(p);
    await p.getByTestId('sessions-key-header').click();
    await urlIs(p, new RegExp(`^${url}/?$`));
    await p.waitForSelector('.oz-r1 .t', { timeout: 30000 }).catch(() => {});
    await p.waitForTimeout(3000);
    await p.screenshot({ path: path.join(OUT, `${n}-360-list-${root}.png`) });
    const g = await p.evaluate(() => {
      const bar = document.querySelector('.oz-roots');
      const r = bar?.getBoundingClientRect();
      const cs = bar && getComputedStyle(bar);
      return { ui: document.documentElement.dataset.ui, bar: r && { x: r.x, r: r.right, y: r.y, b: r.bottom, h: r.height, w: r.width }, trees: bar?.querySelectorAll('.oz-roots-hit > svg').length, hitH: bar?.querySelector('.oz-roots-hit').getBoundingClientRect().height, font: cs?.fontFamily.slice(0, 40), round: cs?.borderRadius, clip: bar && getComputedStyle(bar.querySelector('.oz-roots-hit')).clipPath.slice(0, 12), text: bar?.innerText.replace(/\n+/g, ' | '), figs: document.querySelectorAll('[data-testid="skin-home"]').length, cut: !!bar && [...bar.querySelectorAll('.nm')].some((e) => e.scrollWidth > e.clientWidth) };
    });
    chk('the MAIN bar is at the foot of the list, on the screen', g.bar && g.bar.b <= 640 && g.bar.b >= 625 && g.bar.h >= 56 && g.bar.w >= 330, JSON.stringify(g));
    if (!g.bar) { await c.close(); continue; }
    // another root's bar is a <button> (home's is a link): its text was centred under the name. The painted text, not the boxes
    const left = await p.evaluate(() => { const x = (s) => { const r = document.createRange(); r.selectNodeContents(document.querySelector(s)); return Math.min(...[...r.getClientRects()].filter((q) => q.width > 0).map((q) => q.x)); }; return { nm: x('.oz-roots .nm'), ln: x('.oz-roots .ln') }; });
    chk('the name and the line under it start at the same place at the left', Math.abs(left.nm - left.ln) <= 1, JSON.stringify(left));
    chk(`it wears the set (${skin.ui}), no tree roots drawing, its name whole`, g.ui === skin.ui && g.trees === 0 && !g.cut && (soft ? parseInt(g.round) >= 20 && /Rounded/.test(g.font) : /polygon/.test(g.clip) && /Commit/.test(g.font)) && /main/i.test(g.text), JSON.stringify(g));
    if (soft) {
      const f = await p.waitForSelector('.oz-roots [data-testid="skin-home"][data-state="ready"]', { timeout: 20000 }).then(() => box(p, '.oz-roots [data-testid="skin-home"]'), () => null);
      const ln = await box(p, '.oz-roots .ln');
      chk("Mochi's figure is in it, at the right end, and the line of text stops before it", f && f.x >= g.bar.x && f.r <= g.bar.r && f.r > g.bar.r - 20 && f.y >= g.bar.y && f.b <= g.bar.b && ln.r <= f.x, JSON.stringify({ f, ln }));
      const plus = await box(p, '.oz-newkey');
      const hitPlus = await p.evaluate(() => { const r = document.querySelector('.oz-newkey').getBoundingClientRect(); return [[.5, .5], [.5, .97], [.2, .85], [.8, .85]].every(([x, y]) => document.elementFromPoint(r.x + r.width * x, r.y + r.height * y)?.closest('.oz-newkey')); });
      chk('the round + stands clear above the bar and takes the taps at its own place', plus && plus.b <= g.bar.y - 4 && hitPlus, JSON.stringify({ plus, bar: g.bar, hitPlus }));
    } else chk('no figure: she has no home stage', g.figs === 0, g.figs);
    // the end of the list
    await p.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await p.waitForTimeout(300);
    const last = await p.evaluate(() => { const rows = [...document.querySelectorAll('main ul > li')]; const r = rows[rows.length - 1].getBoundingClientRect(); return { b: r.bottom, bar: document.querySelector('.oz-roots').getBoundingClientRect().y, rows: rows.length, scrolled: scrollY }; });
    chk('the last row scrolls clear of the bar', last.b <= last.bar && last.scrolled > 0, JSON.stringify(last));
    if (root === ROOT) {
      // hold = talk (the same machine as plain's), slid off = dropped
      const h = await box(p, hit);
      await p.mouse.move(h.x + 80, h.y + 25);
      await p.mouse.down();
      const heard = await p.evaluate(() => document.querySelector('.oz-roots').classList.contains('heard'));
      await p.waitForFunction(() => { const d = document.querySelector('.oz-roots').dataset; return d.armed === 'hold' && ['opening', 'talk'].includes(d.phase); }, null, { timeout: 15000 }).catch(() => {});
      const held = await p.evaluate(() => ({ ...document.querySelector('.oz-roots').dataset }));
      await p.screenshot({ path: path.join(OUT, `${n}-360-list-held.png`) });
      await p.mouse.move(h.x + 80, 200);
      const drop = await p.evaluate(() => document.querySelector('.oz-roots').dataset.s);
      await p.mouse.up();
      chk('hold: heard in the press, the talk opens; slid off: dropped, the page stays the list', heard && held.armed === 'hold' && ['opening', 'talk'].includes(held.phase) && drop === 'drop' && pathOf(p).startsWith(url), JSON.stringify({ heard, held, drop }));
      await p.waitForTimeout(2500);
      const stop = await p.locator('[data-testid="roots-stop"]').count();
      if (stop) await p.locator('[data-testid="roots-stop"]').click().catch(() => {});
      // the undo toast stands over the bar
      const row = p.locator('.oz-sw:not([data-locked]) .oz-row').first();
      await row.scrollIntoViewIfNeeded();
      const rb = await row.boundingBox();
      await p.mouse.move(rb.x + 250, rb.y + 15);
      await p.mouse.down();
      await p.mouse.move(rb.x + 200, rb.y + 15, { steps: 3 });
      await p.mouse.move(rb.x + 120, rb.y + 15, { steps: 5 });
      await p.mouse.up();
      const t = await p.waitForSelector('.oz-toast', { timeout: 6000 }).then(() => box(p, '.oz-toast'), () => null);
      const bar = await box(p, '.oz-roots');
      chk('the undo toast stands clear above the bar', t && t.b <= bar.y, JSON.stringify({ t, bar }));
      await p.locator('.oz-toast button').click({ timeout: 3000 }).catch(() => {});
    }
    const len0 = await p.evaluate(() => history.length);
    await p.locator(hit).click({ timeout: 10000 });
    const on = await urlIs(p, main);
    const len1 = await p.evaluate(() => history.length);
    chk('a tap opens MAIN — a step back to the one the list came from, no new entry', on && len0 === len1, `${pathOf(p)} history ${len0}→${len1}`);
    await c.close();
  }
  // voice tests on: the bar is the test room's, as in plain
  const c = await phone(b);
  await c.addInitScript(() => localStorage.setItem('bifrost-voice-test', '1'));
  const p = await c.newPage();
  await p.goto(`${APP}/${ROOT}`, { waitUntil: 'domcontentloaded' });
  const vt = await p.waitForSelector('.oz-roots[data-vt]', { timeout: 20000 }).then(() => p.locator('.oz-roots .nm').innerText(), () => null);
  check(`[${n} · home's list] voice tests on: the bar says voice-test`, /voice-test/i.test(vt || ''), vt);
  await c.close();
}

// ── MAIN ──
const HEAD = `(() => { const h = document.querySelector('[data-testid="session-head"]'); const q = (s) => { const r = document.querySelector(s)?.getBoundingClientRect(); return r ? [r.x, r.y, r.width, r.height].map((v) => Math.round(v * 10) / 10) : null; }; return { keys: [...h.querySelectorAll('.oz-hl .oz-k, .oz-hk .oz-k')].map((k) => { const r = k.getBoundingClientRect(); return [k.dataset.testid, Math.round(r.x * 10) / 10, Math.round(r.y * 10) / 10, Math.round(r.width * 10) / 10]; }), head: q('[data-testid="session-head"]'), over: h.scrollWidth - h.clientWidth, page: document.documentElement.scrollWidth - innerWidth }; })()`;
const state = (p) => p.evaluate(() => {
  const head = document.querySelector('[data-testid="session-head"]').getBoundingClientRect();
  const chat = document.querySelector('main .overscroll-contain').getBoundingClientRect();
  const stages = [...document.querySelectorAll('.oz-skin-stage')].map((e) => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return { id: e.dataset.testid, st: e.dataset.state, pose: e.dataset.pose, x: r.x, y: r.y, w: r.width, h: r.height, b: r.bottom, vis: cs.visibility, round: cs.borderRadius, clip: cs.overflow }; });
  return { head: head.bottom, gap: chat.top - head.bottom, chatTop: chat.top, stages, scrim: document.querySelectorAll('[data-testid="skin-main-scrim"]').length, dressed: document.querySelectorAll('main[data-skin-main]').length, receded: document.querySelectorAll('main[data-recede]').length };
});
/** every painted frame while `act` runs: where the chat starts, where its last message sits against the chat's own end, the scroll distance from the end */
async function watchChat(p, act, ms = 1500) {
  await p.evaluate(() => {
    window.__chat = [];
    const t = document.querySelector('main .overscroll-contain');
    // what is painted, not what a task sees in between: a frame's sample is taken in its rAF, and taken again after the resize
    // observers of that frame when the chat's box changed (this observer is younger than the app's own, which keeps the chat at its end)
    const read = () => {
      const r = t.getBoundingClientRect();
      const kids = [...t.children].filter((c) => c.getAttribute('aria-hidden') !== 'true');
      const l = kids[kids.length - 1]?.getBoundingClientRect();
      return [Math.round(r.top), Math.round(l ? r.bottom - l.bottom : 0), Math.round(t.scrollHeight - t.clientHeight - t.scrollTop), Math.round(document.querySelector('[data-testid="sessions-key-header"]').getBoundingClientRect().x)];
    };
    window.__chatRo = new ResizeObserver(() => { if (window.__chat.length) window.__chat[window.__chat.length - 1] = read(); });
    window.__chatRo.observe(t);
    const tick = () => { window.__chat.push(read()); window.__chatRaf = requestAnimationFrame(tick); };
    tick();
  });
  const r = await act();
  await p.waitForTimeout(ms);
  const f = await p.evaluate(() => (cancelAnimationFrame(window.__chatRaf), window.__chatRo.disconnect(), window.__chat));
  const span = (i) => Math.max(...f.map((x) => x[i])) - Math.min(...f.map((x) => x[i]));
  return { r, frames: f.length, top: span(0), end: span(1), scroll: span(2), key: span(3) };
}
async function mainPage(b, n, skin) {
  const full = n === 'vanta';
  const sel = full ? '[data-testid="skin-main"]' : '.oz-head [data-testid="skin-home"]';
  for (const [where, root, url] of [["home's MAIN", ROOT, null], ["another root's MAIN", 'lab', 'lab']]) {
    const chk = (name, ok, d) => check(`[${n} · ${where}] ${name}`, ok, d);
    const c = await phone(b);
    const p = await c.newPage();
    const fetched = [];
    p.on('request', (r) => /\/api\/skin\/.*\/stage\/main\.live\.html/.test(r.url()) && fetched.push(r.url()));
    if (url) {
      await p.goto(`${APP}/roots`, { waitUntil: 'domcontentloaded' });
      await p.locator('[data-testid="root-row"][data-root="lab"]').click({ timeout: 40000 });
      await p.waitForSelector('textarea', { timeout: 40000 });
      await p.locator('button', { hasText: /^(dismiss|fine|ok, got it)$/ }).first().waitFor({ timeout: 4000 }).catch(() => {});
      await dismissAll(p);
    } else await openMain(p);
    const up = await p.waitForSelector(`${sel}[data-state="ready"]`, { timeout: 60000 }).then(() => true, () => false);
    await p.waitForTimeout(full ? 2500 : 1200);
    // a chat longer than the screen, as his is: it sticks to its end
    const say = async (t) => { await p.locator('textarea').last().fill(t); await p.getByRole('button', { name: 'send', exact: true }).click(); };
    await say(`reply b64: ${Buffer.from(Array.from({ length: 26 }, (_, i) => `- line ${i + 1} of a long answer`).join('\n')).toString('base64')}`);
    await p.getByText('line 26 of a long answer').first().waitFor({ timeout: 30000 }).catch(() => {});
    await p.waitForTimeout(1500);
    const s0 = await state(p);
    const f0 = s0.stages[0];
    await p.screenshot({ path: path.join(OUT, `${n}-360-main-${root}.png`) });
    chk('nothing of the skin above the chat: the chat starts right under the header', s0.gap <= 2 && s0.stages.every((x) => x.vis === 'hidden' || x.b <= s0.head), JSON.stringify(s0));
    chk('the skin is one 36 px circle inside the header; no scrim, no full page behind', up && s0.stages.length === 1 && Math.round(f0.w) === 36 && Math.round(f0.h) === 36 && f0.round === '50%' && f0.clip === 'hidden' && f0.vis === 'visible' && f0.y >= 0 && f0.b <= s0.head && s0.scrim === 0 && s0.dressed === 0, JSON.stringify({ up, ...s0 }));
    if (!full) {
      // MAIN's voice link is warm outside hands-free too; the pack's light for it must not lie on a 36 px face
      const lamp = await p.evaluate((q) => { const d = document.querySelector(q + ' iframe')?.contentDocument; const l = d?.querySelector('.lk'); return l ? { link: d.documentElement.dataset.link, seen: getComputedStyle(l).display !== 'none' && Number(getComputedStyle(l).opacity) > 0 } : null; }, sel);
      chk('no link light on the small face', lamp && !lamp.seen, JSON.stringify(lamp));
    }
    if (!url) {
      // a typed turn, then its reply spoken outside hands-free: small, moving, nothing recedes
      await say('sleep 3 reply with exactly: typed turn');
      const wk = await p.waitForFunction((s) => document.querySelector(s)?.dataset.pose === 'working', sel, { timeout: 12000 }).then(() => true, () => false);
      const s1 = await state(p);
      await p.getByText('typed turn', { exact: true }).first().waitFor({ timeout: 30000 }).catch(() => {});
      chk('a typed turn: the small figure shows "working", nothing else changes place', wk && s1.gap === s0.gap && s1.stages.length === 1 && Math.round(s1.stages[0].w) === 36, JSON.stringify(s1.stages));
      await p.evaluate((t) => window.__ozSpeak?.(t), '[mood:happy] A reply that is spoken while the phone is not in hands-free. And a second sentence after it, so that it lasts a while. And a third one.');
      const sp = await p.waitForFunction((s) => document.querySelector(s)?.dataset.pose === 'speaking', sel, { timeout: 20000 }).then(() => true, () => false);
      await p.waitForTimeout(900);
      const s2 = await state(p);
      chk('a spoken reply outside hands-free ("listen"): still small, it shows "speaking", the UI does not step back', sp && s2.receded === 0 && s2.stages.length === 1 && Math.round(s2.stages[0].w) === 36 && s2.dressed === 0, JSON.stringify(s2));
      await p.getByRole('button', { name: 'stop speaking' }).click({ timeout: 4000 }).catch(() => {});
      await p.getByRole('button', { name: 'stop speaking' }).waitFor({ state: 'detached', timeout: 10000 }).catch(() => {});
      await p.waitForTimeout(600);
    }
    const geo0 = await p.evaluate(HEAD);
    await p.evaluate((s) => { const f = document.querySelector(s + ' iframe'); if (f) f.__same = 'yes'; }, sel);
    // hands-free on
    const w1 = await watchChat(p, () => goFree(p));
    await p.waitForTimeout(1200);
    const s3 = await state(p);
    await p.screenshot({ path: path.join(OUT, `${n}-360-free-${root}.png`) });
    if (full) chk('hands-free on: the full page, as today (360 × 640 behind the UI, its scrim)', w1.r && s3.stages.length === 1 && s3.stages[0].w === 360 && s3.stages[0].h === 640 && s3.stages[0].st === 'ready' && s3.scrim === 1 && s3.dressed === 1, JSON.stringify(s3));
    else chk('hands-free on: she sits in the dock, as today, and no longer in the header', w1.r && s3.stages.length === 1 && s3.stages[0].id === 'skin-dock' && s3.stages[0].st === 'ready' && s3.stages[0].h >= 120, JSON.stringify(s3));
    chk('switching on: the chat starts at the same place in every frame, its end stays at its end, the header keys do not move', w1.top === 0 && w1.end <= 2 && w1.scroll <= 2 && w1.key === 0, JSON.stringify(w1));
    if (full && !url) {
      await p.evaluate((t) => window.__ozSpeak?.(t), 'The first sentence of a reply in hands-free. And a second one that goes on a little longer.');
      const rec = await p.waitForSelector('main[data-recede="1"]', { timeout: 20000 }).then(() => true, () => false);
      chk('hands-free: while the reply is spoken the UI steps back', rec);
      await p.touchscreen.tap(180, 200);
      await p.getByRole('button', { name: 'stop speaking' }).click({ timeout: 4000 }).catch(() => {});
      await p.waitForSelector('main:not([data-recede])', { timeout: 5000 }).catch(() => {});
      await p.waitForTimeout(500);
    }
    // off again, twice round (the rig has no voice agent: its red note under the header goes first)
    await p.getByRole('button', { name: /^(dismiss|fine|ok, got it)$/ }).first().click({ timeout: 15000 }).catch(() => {});
    await p.waitForTimeout(300);
    const w2 = await watchChat(p, () => endFree(p));
    await p.waitForTimeout(800);
    const s4 = await state(p);
    const geo1 = await p.evaluate(HEAD);
    await p.screenshot({ path: path.join(OUT, `${n}-360-after-${root}.png`) });
    chk('hands-free off: the small figure again, where it was, nothing left behind (no scrim, no dress)', w2.r && s4.stages.length === 1 && Math.abs(s4.stages[0].x - f0.x) < 0.6 && Math.abs(s4.stages[0].y - f0.y) < 0.6 && Math.round(s4.stages[0].w) === 36 && s4.scrim === 0 && s4.dressed === 0 && s4.gap === s0.gap, JSON.stringify(s4));
    chk('switching off: the chat and the header keys stay put', w2.top === 0 && w2.end <= 2 && w2.scroll <= 2 && w2.key === 0 && JSON.stringify(geo0) === JSON.stringify(geo1), JSON.stringify({ w2, geo0, geo1 }));
    if (full) {
      await goFree(p); await p.waitForTimeout(500); await endFree(p); await p.waitForTimeout(500);
      const same = await p.evaluate((s) => document.querySelector(s + ' iframe')?.__same, sel);
      chk('on, off, on, off: the same frame all along, her stage fetched once', same === 'yes' && fetched.length === 1, `same ${same}, fetched ${fetched.length}`);
      // her face in the circle, by picture: 3 × the figure, at the phone widths she is worn on
      if (!url) {
        const said = await p.evaluate(() => JSON.parse(localStorage.getItem('oz-diag') || '[]').filter((e) => e.kind === 'skin' && /off/.test(e.msg)).map((e) => e.msg));
        chk('she was never taken down', said.length === 0, said.join(' | '));
        const crops = [];
        for (const w of [320, 360, 390, 420]) {
          await p.setViewportSize({ width: w, height: 640 });
          await p.waitForTimeout(1500);
          const f = await p.evaluate((s) => { const r = document.querySelector(s).getBoundingClientRect(); const i = document.querySelector(s + ' iframe').getBoundingClientRect(); const e = document.querySelector('[data-testid="skin-face-spot"]').getBoundingClientRect(); return { d: r.width, off: Math.abs(r.x - e.x) + Math.abs(r.y - e.y) + Math.abs(r.width - e.width) + Math.abs(r.height - e.height), rel: [(i.x - r.x) / r.width, (i.y - r.y) / r.width, i.width / r.width, i.height / r.width].map((v) => Math.round(v * 100)), x: r.x, y: r.y }; }, sel);
          crops.push({ w, ...f });
          await p.screenshot({ path: path.join(OUT, `vanta-face-${w}.png`), clip: { x: f.x - 6, y: Math.max(0, f.y - 6), width: f.d + 12, height: f.d + 12 }, scale: 'device' });
        }
        await p.setViewportSize({ width: 360, height: 640 });
        chk('the figure lies on its place in the header, as large as it (28 px at 320, 36 above), and shows the same part of her at 320, 360, 390 and 420 px', crops.every((x) => x.off < 1 && Math.round(x.d) === (x.w < 350 ? 28 : 36) && JSON.stringify(x.rel) === JSON.stringify(crops[0].rel)), JSON.stringify(crops));
      }
    }
    await c.close();
  }
  await fsKeyboard(b, n, sel);
}
/** the keyboard (emulated: the visual viewport shrinks) changes nothing about the small figure */
async function fsKeyboard(b, n, sel) {
  const c = await phone(b);
  const p = await c.newPage();
  await openMain(p);
  await p.waitForSelector(`${sel}[data-state="ready"]`, { timeout: 60000 }).catch(() => {});
  const a = await box(p, sel);
  await p.evaluate(() => { const vv = window.visualViewport; Object.defineProperty(vv, 'height', { configurable: true, get: () => 320 }); vv.dispatchEvent(new Event('resize')); });
  await p.waitForTimeout(900);
  const k = await box(p, sel);
  check(`[${n} · home's MAIN] the keyboard opens: the small figure stays where it is`, a && Math.round(a.w) === 36 && JSON.stringify(a) === JSON.stringify(k), JSON.stringify({ a, k }));
  await c.close();
}

// ── 320 px, long names, edit mode ──
async function narrow(b, n) {
  const sel = n === 'vanta' ? '[data-testid="skin-main"]' : '.oz-head [data-testid="skin-home"]';
  for (const w of [320, 360]) {
    const c = await phone(b, w);
    const p = await c.newPage();
    await openMain(p);
    await p.waitForSelector(`${sel}[data-state="ready"]`, { timeout: 60000 }).catch(() => {});
    await p.waitForTimeout(1500);
    const chk = (name, ok, d) => check(`[${n} · ${w} px] ${name}`, ok, d);
    const g = await p.evaluate(HEAD);
    const f = await box(p, sel);
    const inOrder = g.keys.every((k, i) => k[1] >= 0 && k[1] + k[3] <= w && (i === 0 || k[1] >= g.keys[i - 1][1] + g.keys[i - 1][3]));
    const clear = f && g.keys.every((k) => k[1] + k[3] <= f.x || k[1] >= f.r);
    chk('five keys and the figure in one row, none over another, no overflow', g.keys.length >= 5 && inOrder && clear && g.over <= 0 && g.page <= 0, JSON.stringify({ g, f }));
    // the name: whole or ended with …, never over the figure
    const names = [];
    for (const t of ['thor', 'omarchy', 'a-very-long-root-name-of-somebody']) {
      names.push(await p.evaluate((t) => {
        const a = document.querySelector('[data-testid="session-title"] a');
        const was = a.textContent; a.textContent = t; a.classList.add('uppercase');
        const h = document.querySelector('[data-testid="session-title"]');
        const fig = document.querySelector('[data-testid="skin-main"], .oz-head [data-testid="skin-home"]').getBoundingClientRect();
        const o = { t, cut: h.scrollWidth > h.clientWidth, w: Math.round(h.clientWidth), clear: h.getBoundingClientRect().right <= fig.x + 0.5, over: h.closest('header').scrollWidth - h.closest('header').clientWidth };
        a.textContent = was; return o;
      }, t));
    }
    // owner 12-25 / 12-26: the trunk key and the name stand in the same place on the list and on MAIN, hands-free on and off, the name as wide
    const place = (q) => q.evaluate(() => {
      const h = document.querySelector('.oz-head');
      let n = h.querySelector('[data-testid="session-title"], [data-testid="home-title"]');
      const slug = n.closest('.oz-slug');
      while (n.firstChild) n = n.firstChild; // the name's own text node
      const tx = (s) => {
        const was = n.nodeValue; if (s) n.nodeValue = s;
        const r = document.createRange(); r.selectNodeContents(n); const b = r.getBoundingClientRect();
        let cut = false; for (let e = n.parentElement; e; e = e === slug ? null : e.parentElement) cut ||= e.scrollWidth > e.clientWidth && getComputedStyle(e).display !== 'inline';
        n.nodeValue = was; return [Math.round(b.x * 10) / 10, Math.round(b.width * 10) / 10, cut];
      };
      const k = h.querySelector('[data-testid="roots-key"]').getBoundingClientRect();
      return { key: [k.x, k.y, k.width], name: tx(), omarchy: tx('omarchy') };
    });
    const onMainSmall = await place(p);
    const l0 = await c.newPage();
    await l0.goto(`${APP}/${ROOT}`, { waitUntil: 'domcontentloaded' });
    await l0.waitForSelector('[data-testid="home-title"]', { timeout: 30000 });
    await l0.waitForTimeout(1200);
    const onList = await place(l0);
    await l0.close();
    const fr = await goFree(p);
    await p.waitForTimeout(1200);
    const onMainFree = await place(p);
    await p.getByRole('button', { name: /^(dismiss|fine|ok, got it)$/ }).first().click({ timeout: 15000 }).catch(() => {});
    await endFree(p);
    await p.waitForTimeout(800);
    chk('the trunk key and the name: same place, same width on the list, on MAIN and on MAIN in hands-free; OMARCHY whole on each', fr && JSON.stringify(onList) === JSON.stringify(onMainSmall) && JSON.stringify(onList) === JSON.stringify(onMainFree) && !onList.omarchy[2], JSON.stringify({ onList, onMainSmall, onMainFree }));
    chk('THOR and OMARCHY stay whole; a longer name ends in …; none reaches the figure', !names[0].cut && !names[1].cut && names.every((x) => x.clear && x.over <= 0), JSON.stringify(names));
    await p.screenshot({ path: path.join(OUT, `${n}-${w}-main.png`) });
    // edit mode by a long press on a key; the figure stays in the row and nothing overflows
    const key = await p.getByTestId('sessions-key-header').boundingBox();
    await p.mouse.move(key.x + key.width / 2, key.y + key.height / 2);
    await p.mouse.down();
    await p.waitForTimeout(800);
    await p.mouse.up();
    const ed = await p.waitForSelector('.oz-head[data-hedit]', { timeout: 5000 }).then(() => true, () => false);
    await p.waitForTimeout(700);
    const e = await p.evaluate((s) => { const h = document.querySelector('.oz-head'); const r = document.querySelector(s).getBoundingClientRect(); const ks = [...h.querySelectorAll('.oz-hkw, .oz-hplus, .oz-hdone')].map((k) => k.getBoundingClientRect()); return { over: h.scrollWidth - h.clientWidth, page: document.documentElement.scrollWidth - innerWidth, fig: [r.x, r.y, r.width], hits: ks.filter((k) => k.left < r.right - 1 && k.right > r.left + 1 && k.top < r.bottom && k.bottom > r.top).length }; }, sel);
    await p.screenshot({ path: path.join(OUT, `${n}-${w}-edit.png`) });
    chk('a long press opens edit mode: the figure is clear of the keys, no overflow', ed && e.hits === 0 && e.page <= 0, JSON.stringify(e));
    await p.keyboard.press('Escape');
    // the list at this width
    await p.goto(`${APP}/${ROOT}`, { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('.oz-r1 .t', { timeout: 30000 }).catch(() => {});
    await p.waitForTimeout(2500);
    await p.screenshot({ path: path.join(OUT, `${n}-${w}-list.png`) });
    chk('the list: the bar is there, the page does not overflow', (await p.locator('.oz-roots').count()) === 1 && (await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0);
    await c.close();
  }
}

// ── a stage the host drops ──
/** leaving MAIN for the list by the sessions key, her stage up: tap → the list's address and its first row, this build beside BASE_APP */
async function leave(b, n) {
  const out = {};
  for (let round = 0; round < 2; round++) for (const [arm, app] of [['base', process.env.BASE_APP], ['new', APP]]) for (const mode of ['small', 'free', 'spoken']) {
    if (!app) continue;
    const c = await phone(b);
    const p = await c.newPage();
    await p.goto(`${app}/session/main?hook`, { waitUntil: 'domcontentloaded' });
    const up = await p.waitForSelector('[data-testid="skin-main"][data-state="ready"]', { timeout: 60000 }).then(() => true, () => false);
    await dismissAll(p);
    await p.waitForTimeout(1500);
    const on = mode === 'small' ? null : await goFree(p);
    await p.waitForTimeout(1500);
    if (mode === 'spoken') { // right after a reply spoken in hands-free: the UI stepped back, a tap brought it back, ■ stop
      await p.evaluate((t) => window.__ozSpeak?.(t), 'The first sentence of a reply in hands-free. And a second one that goes on a little longer.');
      await p.waitForSelector('main[data-recede="1"]', { timeout: 20000 }).catch(() => {});
      await p.waitForTimeout(600);
      await p.touchscreen.tap(180, 200);
      await p.getByRole('button', { name: 'stop speaking' }).click({ timeout: 3000 }).catch(() => {});
    }
    const still = await p.locator('[data-testid="skin-main"]').count();
    const t = Date.now();
    await p.getByTestId('sessions-key-header').click();
    await p.waitForURL(new RegExp(`/${ROOT}/?$`), { timeout: 40000, waitUntil: 'commit' }).catch(() => {});
    const at = Date.now() - t;
    await p.waitForSelector('.oz-r1 .t', { timeout: 20000 }).catch(() => {});
    (out[`${arm} ${mode}`] ??= []).push({ up, on, still, ms: at, row: Date.now() - t });
    await c.close();
  }
  for (const [k, v] of Object.entries(out)) console.log(`  leave ${n} · ${k}: ${JSON.stringify(v)}`);
  const best = (k) => Math.min(...(out[k] || [{ ms: Infinity }]).map((x) => x.ms));
  check(`[${n} · leave] from MAIN to the list by the sessions key: no slower than the branch point`, ['small', 'free', 'spoken'].every((m) => best(`new ${m}`) <= Math.max(1000, best(`base ${m}`) * 1.3)), JSON.stringify(Object.fromEntries(Object.keys(out).map((k) => [k, best(k)]))));
}
/** what a main stage costs to draw, on MAIN outside hands-free and in it: her own fps messages, and the processor time of the
 *  browser's processes per second (this build against BASE_APP, one page at a time in the same browser, two rounds) */
async function cost(b, n) {
  const cdp = await b.newBrowserCDPSession();
  const cpu = async () => (await cdp.send('SystemInfo.getProcessInfo')).processInfo.reduce((m, x) => m.set(x.id, { type: x.type, t: x.cpuTime }), new Map());
  const out = {};
  for (let round = 0; round < 2; round++) for (const [arm, app] of [['base', process.env.BASE_APP], ['new', APP]]) {
    if (!app) continue;
    const c = await phone(b);
    await c.addInitScript(() => { if (window === top) { window.__fps = []; addEventListener('message', (e) => { const d = e.data; if (d?.ygg === 'skin/1' && d.kind === 'perf' && typeof d.fps === 'number') window.__fps.push(d.fps); }); } });
    const p = await c.newPage();
    await p.goto(`${app}/session/main`, { waitUntil: 'domcontentloaded' });
    const up = await p.waitForSelector('[data-testid="skin-main"][data-state="ready"]', { timeout: 60000 }).then(() => true, () => false);
    await p.waitForTimeout(3000);
    for (const mode of ['small', 'free']) {
      if (mode === 'free') { await goFree(p); await p.waitForTimeout(1500); }
      await p.evaluate(() => { window.__fps.length = 0; });
      const t0 = Date.now(), a = await cpu();
      await p.waitForTimeout(8000);
      const z = await cpu(), dt = (Date.now() - t0) / 1000;
      const ms = (re) => Math.round([...z].reduce((m, [id, x]) => (re.test(x.type) ? m + x.t - (a.get(id)?.t ?? 0) : m), 0) * 1000 / dt);
      const fps = await p.evaluate(() => window.__fps);
      (out[`${arm} ${mode}`] ??= []).push({ up, fps: { n: fps.length, min: Math.min(...fps), med: [...fps].sort((x, y) => x - y)[fps.length >> 1] }, gpu: ms(/gpu/i), renderer: ms(/renderer/i), off: await p.evaluate(() => /stage off/.test(localStorage.getItem('oz-diag') || '')) });
    }
    await c.close();
  }
  for (const [k, v] of Object.entries(out)) console.log(`  cost ${n} · ${k}: ${JSON.stringify(v)}`);
  const sum = (k) => out[k]?.reduce((m, x) => m + x.gpu + x.renderer, 0) / 2;
  check(`[${n} · cost] this build: she draws in both modes and the fps rule never takes her down`, ['new small', 'new free'].every((k) => out[k].every((x) => x.up && !x.off && x.fps.min >= 15)));
  if (process.env.BASE_APP) check(`[${n} · cost] outside hands-free she costs no more than the full page did`, sum('new small') <= sum('base small') * 1.05, `ms of processor per second: new ${sum('new small')} / base ${sum('base small')}; hands-free: new ${sum('new free')} / base ${sum('base free')}`);
}
async function drop(b) {
  const packs = Object.fromEntries(JSON.parse(fs.readFileSync(path.join(PACKS, 'index.json'), 'utf8')).map((p) => [p.name, p]));
  await Promise.all(['slowmain', 'edgedead'].map(async () => {})); // (one after the other: a root wears one skin at a time)
  for (const [name, why] of [['slowmain', 'under 15 fps for 10 s'], ['edgedead', 'never says it draws']]) {
    await wear(ROOT, { id: packs[name].id, sha256: packs[name].sha, look: 'one', theme: null });
    const c = await phone(b);
    const p = await c.newPage();
    await p.goto(`${APP}/session/main`, { waitUntil: 'domcontentloaded' });
    const spot = await p.waitForSelector('[data-testid="skin-face-spot"]', { timeout: 30000 }).then(() => true, () => false);
    const gone = await p.waitForFunction(() => !document.querySelector('[data-testid="skin-main"], [data-testid="skin-face-spot"]') && /stage off/.test(localStorage.getItem('oz-diag') || ''), null, { timeout: 30000, polling: 250 }).then(() => true, () => false);
    await dismissAll(p);
    const g = await p.evaluate(HEAD);
    const q = await c.newPage();
    await openMain(q, '/session/main?skin=off');
    const h = await q.evaluate(HEAD);
    // edge draws other keys than plain: only the plain one (slowmain) can be compared with the page without a skin
    const t = await p.evaluate(() => { const n = document.querySelector('[data-testid="session-title"]').getBoundingClientRect(); const k = document.querySelector('.oz-hk .oz-k').getBoundingClientRect(); return Math.round(k.x - n.right); });
    check(`[drop · ${name}] ${why}: no figure and no empty place; the header is as without a skin`, spot && gone && t <= 9 && (name !== 'slowmain' || JSON.stringify(g) === JSON.stringify(h)), JSON.stringify({ spot, gone, t, g, h }));
    await c.close();
  }
  await wear(ROOT, null);
}

(async () => {
  const real = await realPacks();
  const args = ['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'];
  // only a live pack needs WebGL; on a machine without a GPU these flags now and then paint Mochi's body (an SVG filter) beside his face, on every build
  if (SKINS.includes('vanta')) args.push('--use-gl=angle', '--use-angle=gl-egl', '--ignore-gpu-blocklist', '--enable-gpu');
  // E2E_CDP=<url>: a Chrome started elsewhere with a GPU, its debugging port and the rig's ports tunnelled (a machine without one)
  const b = process.env.E2E_CDP ? await chromium.connectOverCDP(process.env.E2E_CDP) : await chromium.launch({ args });
  const gl = await (async () => { const p = await b.newPage(); const r = await p.evaluate(() => { const g = document.createElement('canvas').getContext('webgl'); const x = g?.getExtension('WEBGL_debug_renderer_info'); return g ? String(g.getParameter(x ? x.UNMASKED_RENDERER_WEBGL : g.RENDERER)) : 'none'; }); await p.close(); return r; })();
  console.log(`app ${APP} · webgl ${gl}`);
  if (process.env.E2E_CDP && !/metal/i.test(gl)) { console.error(`not drawn on the GPU (${gl}): stopping`); process.exit(3); }
  // enough rows on both lists that they scroll
  const made = [];
  for (let i = 1; i <= 14; i++) made.push((await j(`${APP}/api/session`, { method: 'POST', body: JSON.stringify({ name: `row number ${i}`, agent: 'build' }) })).id);
  const LAB = `http://127.0.0.1:${PORT(4311)}`;
  const door = { 'x-ygg-door': fs.readFileSync(path.join(RIG, 'lab/door-token'), 'utf8').trim() };
  for (let i = 1; i <= 14; i++) made.push('lab:' + (await j(`${LAB}/session`, { method: 'POST', headers: door, body: JSON.stringify({ title: `lab row ${i}` }) })).id);
  const part = async (name, f) => { if (PARTS.includes(name.split(' ')[0])) await f().catch((e) => check(`${name} ran to its end`, false, e.stack || e)); };
  try {
    for (const n of SKINS) {
      const s = real[n];
      const { ui, ...choice } = s;
      const a = await wear(ROOT, choice), l = await wear('lab', choice);
      check(`[${n}] home and the other root wear the real pack`, a?.skin?.id === s.id && l?.skin?.id === s.id, JSON.stringify([a, l]).slice(0, 200));
      await part(`list ${n}`, () => list(b, n, s));
      await part(`main ${n}`, () => mainPage(b, n, s));
      await part(`narrow ${n}`, () => narrow(b, n));
      if (n === 'vanta') await part(`cost ${n}`, () => cost(b, n));
      if (n === 'vanta') await part(`leave ${n}`, () => leave(b, n));
    }
    await part('drop', () => drop(b));
  } finally {
    await wear(ROOT, null); await wear('lab', null);
    for (const id of made) await (id.startsWith('lab:') ? j(`${LAB}/session/${id.slice(4)}`, { method: 'DELETE', headers: door }) : j(`${APP}/api/session/${id}`, { method: 'DELETE' })).catch(() => {});
  }
  await b.close();
  const bad = results.filter((r) => !r.ok);
  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(results, null, 1));
  console.log(`${results.length - bad.length}/${results.length} passed${bad.length ? ` — FAILED: ${bad.map((r) => r.name).join('; ')}` : ''}`);
  process.exit(bad.length ? 1 : 0);
})();

// Owner 12-26: "there is no footer to go from session list to main. Also if not in hand free mochi/vanta should be minimized".
// The two defects on a rig (sim/skins/rig.sh, SLOT), with the REAL Mochi and Vanta (real-packs.json), her WebGL on the GPU.
//   node footer-mini.cjs <outdir>     env: PW · SLOT · RIG · APP (point it at the branch point's app, :4304 + 100·SLOT, to see it red)
//     PARTS=list,main,text,free,narrow,drop,cost,leave  SKINS=blob,vanta   (cost, leave: only when named; BASE_APP=<the branch point's app>)
//   list    the MAIN bar on home's list and on another root's: there, in the set's look, opens MAIN, hold = talk, nothing under it
//   main    outside hands-free: only the figure in the text (128 px wide, no plate round it), nothing in the header; on → full, off → small, the same frame, one fetch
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
const PARTS = (process.env.PARTS || 'list,main,text,free,narrow,drop').split(',');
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
    // home alone holds it: a joined root keeps only its choice
    for (const [base, tok] of [[PORT(4300), 'door-token']]) {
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
// these parts are about where the figure stands, for longer than the 10 s of the fps rule (e2e.cjs tests that rule): a busy test machine that
// draws her at 5 fps must not end it, so the page hears 20
const keepFps = async (p) => {
  await p.addInitScript(() => {
    if (window !== top) return;
    addEventListener('message', (e) => { const d = e.data; if (!d || d.kind !== 'perf' || !(d.fps < 20)) return; e.stopImmediatePropagation(); window.dispatchEvent(new MessageEvent('message', { data: { ...d, fps: 20 }, source: e.source, origin: e.origin })); }, true);
  });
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
/** the figure's size at a page width (owner 12-26 17:52: no circle, "you choose a size that looks good") */
const FIG = (n, w = 360) => { const x = Math.min(128, w * 0.36); return { w: x, h: x * (n === 'vanta' ? 1.125 : 0.775) }; };
const isFig = (r, n, w = 360) => !!r && Math.abs(r.w - FIG(n, w).w) < 1 && Math.abs(r.h - FIG(n, w).h) < 1;
async function mainPage(b, n, skin) {
  const full = n === 'vanta';
  const sel = full ? '[data-testid="skin-main"]' : '[data-testid="skin-text-spot"] [data-testid="skin-home"]';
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
    chk('nothing of the skin above the chat: the chat starts right under the header', s0.gap <= 2 && s0.stages.every((x) => x.vis === 'hidden' || x.y >= s0.chatTop), JSON.stringify(s0));
    chk('the skin is one figure in the text, at its right edge, no circle; no scrim, no full page behind', up && s0.stages.length === 1 && isFig(f0, n) && Math.round(f0.x + f0.w) === 348 && f0.round === '0px' && f0.clip === 'hidden' && f0.vis === 'visible' && f0.y >= s0.chatTop && f0.y <= s0.chatTop + 34 && s0.scrim === 0 && s0.dressed === 0, JSON.stringify({ up, ...s0 }));
    if (!full) {
      // MAIN's voice link is warm outside hands-free too; the pack's light for it must not lie on a small face
      const lamp = await p.evaluate((q) => { const d = document.querySelector(q + ' iframe')?.contentDocument; const l = d?.querySelector('.lk'); return l ? { link: d.documentElement.dataset.link, seen: getComputedStyle(l).display !== 'none' && Number(getComputedStyle(l).opacity) > 0 } : null; }, sel);
      chk('no link light on the small face', lamp && !lamp.seen, JSON.stringify(lamp));
    }
    if (!url) {
      // a typed turn, then its reply spoken outside hands-free: small, moving, nothing recedes
      await say('sleep 3 reply with exactly: typed turn');
      const wk = await p.waitForFunction((s) => document.querySelector(s)?.dataset.pose === 'working', sel, { timeout: 12000 }).then(() => true, () => false);
      const s1 = await state(p);
      await p.getByText('typed turn', { exact: true }).first().waitFor({ timeout: 30000 }).catch(() => {});
      chk('a typed turn: the small figure shows "working", nothing else changes place', wk && s1.gap === s0.gap && s1.stages.length === 1 && isFig(s1.stages[0], n), JSON.stringify(s1.stages));
      await p.evaluate((t) => window.__ozSpeak?.(t), '[mood:happy] A reply that is spoken while the phone is not in hands-free. And a second sentence after it, so that it lasts a while. And a third one.');
      const sp = await p.waitForFunction((s) => document.querySelector(s)?.dataset.pose === 'speaking', sel, { timeout: 20000 }).then(() => true, () => false);
      await p.waitForTimeout(900);
      const s2 = await state(p);
      chk('a spoken reply outside hands-free ("listen"): still small, it shows "speaking", the UI does not step back', sp && s2.receded === 0 && s2.stages.length === 1 && isFig(s2.stages[0], n) && s2.dressed === 0, JSON.stringify(s2));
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
    else chk('hands-free on: she stands in place of the messages, large, and no longer in the text or in the footer', w1.r && s3.stages.length === 1 && s3.stages[0].id === 'skin-dock' && s3.stages[0].st === 'ready' && s3.stages[0].w === 336 && s3.stages[0].h >= 350 && s3.stages[0].y >= s3.chatTop, JSON.stringify(s3));
    chk('switching on: the chat starts at the same place in every frame, its end stays at its end, the header keys do not move', w1.top === 0 && w1.end <= 2 && w1.scroll <= 2 && w1.key === 0, JSON.stringify(w1));
    if (full && !url) {
      await p.evaluate((t) => window.__ozSpeak?.(t), 'The first sentence of a reply in hands-free. And a second one that goes on a little longer.');
      const rec = await p.waitForSelector('[data-testid="free-line"][data-say="reply"]', { timeout: 20000 }).then(() => true, () => false);
      chk('hands-free: while the reply is spoken its sentence is the line under her', rec);
      await p.getByTestId('free-line').click({ timeout: 4000 }).catch(() => {});
      await p.getByRole('button', { name: 'stop speaking' }).click({ timeout: 4000 }).catch(() => {});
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
    chk('hands-free off: the small figure again, at its place in the text (within a line), nothing left behind (no scrim, no dress)', w2.r && s4.stages.length === 1 && Math.abs(s4.stages[0].x - f0.x) < 0.6 && s4.stages[0].y >= s4.chatTop && s4.stages[0].y <= s4.chatTop + 34 && isFig(s4.stages[0], n) && s4.scrim === 0 && s4.dressed === 0 && s4.gap === s0.gap, JSON.stringify(s4));
    chk('switching off: the chat and the header keys stay put', w2.top === 0 && w2.end <= 2 && w2.scroll <= 2 && w2.key === 0 && JSON.stringify(geo0) === JSON.stringify(geo1), JSON.stringify({ w2, geo0, geo1 }));
    if (full) {
      await goFree(p); await p.waitForTimeout(500); await endFree(p); await p.waitForTimeout(500);
      const same = await p.evaluate((s) => document.querySelector(s + ' iframe')?.__same, sel);
      chk('on, off, on, off: the same frame all along, her stage fetched once', same === 'yes' && fetched.length === 1, `same ${same}, fetched ${fetched.length}`);
      // her head in the text, by picture: 3 × the figure, at the phone widths she is worn on
      if (!url) {
        const said = await p.evaluate(() => JSON.parse(localStorage.getItem('oz-diag') || '[]').filter((e) => e.kind === 'skin' && /off/.test(e.msg)).map((e) => e.msg));
        chk('she was never taken down', said.length === 0, said.join(' | '));
        const crops = [];
        for (const w of [320, 360, 390, 420]) {
          await p.setViewportSize({ width: w, height: 640 });
          await p.waitForTimeout(1500);
          if (!(await p.locator(sel + ' iframe').count())) { // she is gone: say why, not "null"
            const why = await p.evaluate(() => JSON.parse(localStorage.getItem('oz-diag') || '[]').filter((e) => e.kind === 'skin').slice(-4).map((e) => e.msg).join(' | '));
            throw new Error(`no figure at ${w} px: ${why}`);
          }
          const f = await p.evaluate((s) => { const r = document.querySelector(s).getBoundingClientRect(); const i = document.querySelector(s + ' iframe').getBoundingClientRect(); const e = document.querySelector('[data-testid="skin-text-spot"]').getBoundingClientRect(); return { d: r.width, off: Math.abs(r.x - e.x) + Math.abs(r.y - e.y) + Math.abs(r.width - e.width) + Math.abs(r.height - e.height), rel: [(i.x - r.x) / r.width, (i.y - r.y) / r.width, i.width / r.width, i.height / r.width].map((v) => Math.round(v * 100)), x: r.x, y: r.y }; }, sel);
          crops.push({ w, ...f });
          await p.screenshot({ path: path.join(OUT, `vanta-face-${w}.png`), clip: { x: f.x - 6, y: Math.max(0, f.y - 6), width: Math.min(f.d + 12, w - f.x + 6), height: f.d * 1.125 + 12 }, scale: 'device' });
        }
        await p.setViewportSize({ width: 360, height: 640 });
        chk('the figure lies on its place in the text, 128 px wide (115 at 320), and shows the same part of her at 320, 360, 390 and 420 px', crops.every((x) => x.off < 1 && Math.abs(x.d - FIG(n, x.w).w) < 1 && JSON.stringify(x.rel) === JSON.stringify(crops[0].rel)), JSON.stringify(crops));
      }
    }
    await c.close();
  }
  await fsKeyboard(b, n, sel);
}
// ── the figure in the text ── (owner 12-26 16:26: "should not be in header, should be to right (maybe twise currwnt size) with the text going aroujd it")
const CHAT = (() => {
  const t0 = Date.now() - 9e6;
  let n = 0;
  const m = (role, text) => ({ id: `msg_t${++n}`, role, text, time: t0 + n * 6e4, images: [], done: role === 'assistant' });
  const say = (k) => Array.from({ length: k }, (_, i) => `Sentence ${i + 1} of this answer is made of plain words that fill the line up to its end.`).join(' ');
  return {
    empty: [],
    short: [m('user', 'where are we?'), m('assistant', 'The release is live. Every health check passed and nothing was rolled back, so there is nothing for you to do right now.')],
    few: [m('user', 'update the roots please'), m('assistant', 'All six roots run the new version. Each one was backed up first, then restarted, and home can reach every one of them.'), m('user', 'and the upload?'), m('assistant', `Done too. ${say(3)}`)],
    long: [m('user', 'tell me everything'), m('assistant', say(6)), m('user', 'more'), m('assistant', Array.from({ length: 9 }, (_, i) => `**Point ${i + 1}.** ${say(2)}`).join('\n\n'))],
    mixed: [m('user', 'show the numbers'), m('assistant', say(5)), m('assistant', `Here they are:\n\n| root | answer | time |\n|---|---|---|\n| sigyn | 200 | 262 ms |\n| hub | 200 | 362 ms |\n| net | 200 | 277 ms |\n\n- first point, with a few more words so that it breaks\n- second point, with a few more words so that it breaks\n\n\`\`\`\nnode footer-mini.cjs --part text --and-a-long-line-that-scrolls\n\`\`\`\n\n${say(4)}`)],
  };
})();
/** the figure, the transcript and the header, and every painted piece of text that comes nearer than `near` px to the figure's oval */
const TEXTFIG = (sel) => {
  const el = document.querySelector(sel);
  const sc = document.querySelector('[data-testid="skin-text-spot"]')?.parentElement;
  const h = document.querySelector('[data-testid="session-head"]').getBoundingClientRect();
  if (!el || !sc) return { fig: null, spot: !!sc };
  const q = (r) => ({ x: r.x, y: r.y, w: r.width, h: r.height, r: r.right, b: r.bottom });
  const f = q(el.getBoundingClientRect()), s = q(sc.getBoundingClientRect()), c = { x: f.x + f.w / 2, y: f.y + f.h / 2 };
  const rim = Array.from({ length: 90 }, (_, i) => [c.x + (f.w / 2) * Math.cos((i * Math.PI) / 45), c.y + (f.h / 2) * Math.sin((i * Math.PI) / 45)]);
  const lines = [];
  const tw = document.createTreeWalker(sc, NodeFilter.SHOW_TEXT);
  while (tw.nextNode()) {
    if (!tw.currentNode.textContent.trim() || tw.currentNode.parentElement.closest('[data-testid="skin-text-spot"]')) continue;
    const g = document.createRange(); g.selectNodeContents(tw.currentNode);
    const own = tw.currentNode.parentElement.closest('pre, [class*="overflow-"]'); // a table or code scrolls in its own box: its text ends there
    const o = own && own !== sc && sc.contains(own) ? own.getBoundingClientRect() : null;
    for (const r of g.getClientRects()) if (r.width > 1 && r.height > 1) { const v = q(r); if (o) { v.r = Math.min(v.r, o.right); v.w = v.r - v.x; } if (v.w > 1) lines.push(v); }
  }
  const dist = (r) => (c.x > r.x && c.x < r.r && c.y > r.y && c.y < r.b ? -1 : Math.min(...rim.map(([x, y]) => Math.hypot(Math.max(r.x - x, 0, x - r.r), Math.max(r.y - y, 0, y - r.b)))));
  const by = lines.filter((r) => r.b > f.y && r.y < f.b);
  // a paragraph's line that ends early although nothing stands beside it (the next line's first word would have fitted): a wrap round nothing
  const early = [];
  for (const el of sc.querySelectorAll('p')) {
    const g = document.createRange(), ws = [];
    const w2 = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    while (w2.nextNode()) for (const x of w2.currentNode.data.matchAll(/\S+/g)) { g.setStart(w2.currentNode, x.index); g.setEnd(w2.currentNode, x.index + x[0].length); ws.push([x[0], g.getBoundingClientRect()]); }
    const right = el.getBoundingClientRect().right;
    for (let i = 1; i < ws.length; i++) { const [a, b3] = [ws[i - 1][1], ws[i][1]]; if (b3.top > a.top + 5 && a.right + 8 + b3.width < right - 2 && (a.top > f.b + 14 || a.bottom < f.y - 14)) early.push(ws[i - 1][0] + ' / ' + ws[i][0]); }
  }
  return {
    fig: f, box: s, head: h.bottom, inHead: document.querySelectorAll('[data-testid="session-head"] [data-testid="skin-home"], [data-testid="session-head"] [data-testid="skin-face-spot"]').length,
    vis: getComputedStyle(el).visibility, near: lines.length ? Math.round(Math.min(...lines.map(dist)) * 10) / 10 : null,
    under: ((b) => (b.length ? Math.round(f.y - Math.max(...b)) : null))([...sc.querySelectorAll('table, pre')].map((e) => e.getBoundingClientRect().bottom).filter((y) => y <= f.y + 1)),
    early, beside: by.length, besideR: by.length ? Math.round(Math.max(...by.map((r) => r.r))) : null, wide: lines.length ? Math.round(Math.max(...lines.map((r) => r.r))) : null,
    end: Math.round(sc.scrollHeight - sc.scrollTop - sc.clientHeight), over: sc.scrollWidth - sc.clientWidth, scrolls: sc.scrollHeight - sc.clientHeight,
  };
};
async function textFigure(b, n) {
  const sel = n === 'vanta' ? '[data-testid="skin-main"]' : '[data-testid="skin-text-spot"] [data-testid="skin-home"]';
  const chk = (name, ok, d) => check(`[${n} · text] ${name}`, ok, d);
  const c = await phone(b);
  const p = await c.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));
  await keepFps(p);
  let msgs = CHAT.few;
  await p.route(/\/api\/session\/main\/messages\?/, async (r) => {
    if (r.request().method() !== 'GET') return r.continue();
    const a = await r.fetch().catch(() => null);
    if (!a) return r.abort().catch(() => {});
    return r.fulfill({ response: a, headers: { ...a.headers(), 'x-total-count': String(msgs.length) }, body: JSON.stringify(msgs) }).catch(() => {});
  });
  const show = async (k) => { msgs = Array.isArray(k) ? k : CHAT[k]; await openMain(p); await p.waitForSelector(`${sel}[data-state="ready"]`, { timeout: 60000 }).catch(() => {}); await p.waitForTimeout(1500); };
  const wrapped = (g, w) => isFig(g.fig, n, w) && g.vis === 'visible' && g.inHead === 0 && g.fig.y >= g.box.y && Math.abs(g.fig.r - g.box.r) <= 1 && (g.near === null || g.near >= 5) && g.early.length === 0 && g.over <= 0;
  // owner 12-26 17:52: "no cricle aeouns it should be better integrated": by picture, at the border of its place there is only the page's
  // own ground (a plate, a ring or a cut edge would show there), while the figure itself is painted inside
  await show('empty');
  const at0 = await box(p, sel);
  const plate = await p.evaluate(async ([b64, bg]) => {
    const im = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
    const x = new OffscreenCanvas(im.width, im.height).getContext('2d');
    x.drawImage(im, 0, 0);
    const px = (i, j) => x.getImageData(i, j, 1, 1).data;
    const page = bg.match(/[\d.]+/g).map(Number);
    const far = (c) => Math.max(...[0, 1, 2].map((k) => Math.abs(c[k] - page[k])));
    const rim = [], inner = [];
    for (let i = 0; i < im.width; i += 4) rim.push(far(px(i, 0)), far(px(i, im.height - 1)));
    for (let j = 0; j < im.height; j += 4) rim.push(far(px(0, j)), far(px(im.width - 1, j)));
    for (let i = 0; i < 400; i++) inner.push(far(px(Math.round(im.width * (0.35 + 0.3 * ((i % 20) / 20))), Math.round(im.height * (0.35 + 0.3 * (Math.floor(i / 20) / 20))))));
    return { page: bg, rim: Math.max(...rim), off: rim.filter((d) => d > 8).length, of: rim.length, inner: inner.filter((d) => d > 40).length / inner.length };
  }, [(await p.screenshot({ clip: { x: at0.x, y: at0.y, width: at0.w, height: at0.h } })).toString('base64'), await p.evaluate(() => { for (let e = document.querySelector('[data-testid="skin-text-spot"]'); e; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; if (!/, 0\)$|transparent/.test(c)) return c; } return 'rgb(255, 255, 255)'; })]);
  chk('no plate, no ring, no cut edge: the page\'s own ground at the border of its place, the figure painted inside', plate.off <= plate.of * 0.03 && plate.inner > 0.6, JSON.stringify(plate));
  for (const w of [320, 360, 412]) {
    await p.setViewportSize({ width: w, height: 640 });
    for (const k of ['empty', 'short', 'few', 'long', 'mixed']) {
      await show(k);
      const g = await p.evaluate(TEXTFIG, sel);
      await p.screenshot({ path: path.join(OUT, `${n}-${w}-text-${k}.png`) });
      const top = g.fig && g.scrolls > 4 ? g.fig.y - g.box.y <= 34 || (k === 'mixed' && g.under !== null && g.under <= 40) : true; // a chat longer than the screen: at the top of what is seen, within a line; a table or code too wide to stand beside it: right under that
      chk(`${w} px, ${k}: ${Math.round(FIG(n, w).w)} px wide, at the right edge of the text, not in the header; no word nearer than 5 px, no line cut short elsewhere${k === 'long' || k === 'few' ? ', lines beside it' : ''}; the end stays in sight`, wrapped(g, w) && top && g.end <= 2 && (k !== 'long' && !(k === 'few' && n !== 'vanta') ? true : g.beside >= 2 && g.besideR <= g.fig.r - 10 && g.wide > g.fig.x + 10), JSON.stringify(g));
    }
  }
  await p.setViewportSize({ width: 360, height: 640 });
  // reading back: it goes with the words it stands at, to the pixel, and is there again at the end
  await show('long');
  const a0 = await p.evaluate(TEXTFIG, sel);
  const steps = [];
  for (const d of [-60, -200, -9999]) {
    const r = await p.evaluate(async ([s, dy]) => {
      const spot = document.querySelector('[data-testid="skin-text-spot"]'), sc = spot.parentElement;
      sc.scrollTop = dy < -5000 ? 0 : sc.scrollTop + dy;
      await new Promise((f) => requestAnimationFrame(() => requestAnimationFrame(f)));
      const e = document.querySelector(s).getBoundingClientRect(), t = spot.getBoundingClientRect(), b2 = sc.getBoundingClientRect();
      return { off: Math.abs(e.y - t.y) + Math.abs(e.x - t.x), y: Math.round(t.y - b2.y), seen: t.y < b2.bottom && t.bottom > b2.y };
    }, [sel, d]);
    steps.push(r);
  }
  chk('scrolled up: it goes with the text (on its place to the pixel at every stop)', steps.slice(0, 2).every((x) => x.off < 1) && steps[1].y > steps[0].y && !steps[2].seen, JSON.stringify(steps));
  await p.waitForTimeout(12000); // she is out of sight longer than the fps rule waits
  await p.screenshot({ path: path.join(OUT, `${n}-360-text-up.png`) });
  const upY = await p.evaluate(() => document.querySelector('[data-testid="skin-text-spot"]').parentElement.scrollTop);
  // a message comes while he reads: nothing he reads moves
  msgs = [...CHAT.long, { ...CHAT.long[1], id: 'msg_new1', text: 'A new answer that came while you were reading further up.', time: Date.now() }];
  await p.getByTestId('new-below').waitFor({ timeout: 15000 }).catch(() => {});
  const upY2 = await p.evaluate(() => document.querySelector('[data-testid="skin-text-spot"]').parentElement.scrollTop);
  await p.getByTestId('new-below').click({ timeout: 5000 }).catch(() => {});
  await p.waitForTimeout(2500);
  const a1 = await p.evaluate(TEXTFIG, sel);
  const st = await p.evaluate((s) => document.querySelector(s)?.dataset.state, sel);
  chk('a message that comes while he reads further up moves nothing; back at the end it stands at the top of the visible text again, still drawn', upY === upY2 && wrapped(a1) && a1.fig.y - a1.box.y <= 34 && a1.end <= 2 && st === 'ready', JSON.stringify({ upY, upY2, st, a0: a0.fig, a1 }));
  // up and back to the end by hand, with a message in between: it comes back to the visible text by itself
  await p.evaluate(() => { const sc = document.querySelector('[data-testid="skin-text-spot"]').parentElement; sc.scrollTop = 0; });
  await p.waitForTimeout(600);
  msgs = [...msgs, { ...CHAT.long[3], id: 'msg_new2', time: Date.now() }];
  await p.getByTestId('new-below').waitFor({ timeout: 15000 }).catch(() => {});
  await p.evaluate(() => { const sc = document.querySelector('[data-testid="skin-text-spot"]').parentElement; sc.scrollTo({ top: sc.scrollHeight, behavior: 'smooth' }); });
  await p.waitForTimeout(2500);
  const a2 = await p.evaluate(TEXTFIG, sel);
  chk('scrolled back to the end by hand: it is at the top of the visible text again', wrapped(a2) && a2.fig.y - a2.box.y <= 34 && a2.end <= 2, JSON.stringify(a2));
  // an answer that grows line by line: the figure keeps its place on the screen within a line, the end stays in sight
  const ys = [];
  for (let i = 2; i <= 9; i++) {
    msgs = [...CHAT.long, { ...CHAT.long[1], id: 'msg_new1', done: i === 9, text: Array.from({ length: i * 2 }, (_, k) => `Streamed sentence ${k + 1} with a handful of words.`).join(' '), time: Date.now() }];
    await p.waitForTimeout(1300);
    const g = await p.evaluate(TEXTFIG, sel);
    ys.push({ y: g.fig && Math.round(g.fig.y - g.box.y), near: g.near, end: g.end });
  }
  chk('an answer that grows: the figure stays at the top of the visible text (within a line), no word touches it', ys.every((x) => x.y !== null && x.y >= 0 && x.y <= 34 && x.near >= 6) && ys.at(-1).end <= 2, JSON.stringify(ys));
  // two of the harness's own scripts run inside the pack's sealed frame too (Playwright's service-worker block and phone()'s
  // localStorage seed) and are refused there: not the pack's, not the app's (the same filter as e2e.cjs b:vanta)
  const own = errs.filter((e) => !/Failed to read the '(serviceWorker|localStorage)' property from '(Navigator|Window)'.*sandboxed/s.test(e));
  chk('no error on the page', own.length === 0, own.join(' | '));
  await c.close();
}
/** the keyboard (emulated: the visual viewport shrinks) changes nothing about the small figure */
// ── hands-free B (owner 12-26 18:30: "build hand free B"): the footer has only ■, his bars and mute; the figure stands in place of the
// messages; one line says what was heard or said; an open search brings the messages back until it is closed ──
async function freeB(b, n) {
  const fig = n === 'vanta' ? '[data-testid="skin-main"]' : '[data-testid="skin-dock"]';
  const chk = (name, ok, d) => check(`[${n} · free] ${name}`, ok, d);
  const c = await phone(b);
  const p = await c.newPage();
  const errs = [];
  p.on('pageerror', (e) => { if (!/sandbox|serviceWorker|localStorage/i.test(String(e))) errs.push(String(e).slice(0, 160)); });
  let msgs = CHAT.long;
  await keepFps(p);
  await p.route(/\/api\/session\/main\/messages\?/, async (r) => {
    if (r.request().method() !== 'GET') return r.continue();
    const a = await r.fetch().catch(() => null);
    if (!a) return r.abort().catch(() => {});
    return r.fulfill({ response: a, headers: { ...a.headers(), 'x-total-count': String(msgs.length) }, body: JSON.stringify(msgs) }).catch(() => {});
  });
  await openMain(p);
  await p.waitForTimeout(1500);
  const LOOK = (s) => {
    const q = (e) => { if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, r: r.right, b: r.bottom }; };
    const seen = (e) => { const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2 && getComputedStyle(e).visibility === 'visible'; };
    const f = document.querySelector(s), sc = document.querySelector('[data-mid]').parentElement, l = document.querySelector('[data-testid="free-line"]');
    return {
      keys: [...document.querySelectorAll('.oz-dock button, .oz-dock textarea, .oz-dock iframe')].filter(seen).map((e) => e.dataset.testid || e.tagName),
      fig: q(f), st: f?.dataset.state, figVis: f ? getComputedStyle(f).visibility : null, chat: getComputedStyle(sc).visibility, inert: sc.inert,
      line: l ? { say: l.dataset.say, text: l.innerText.replace(/\s+/g, ' ').trim(), ...q(l) } : null,
      head: q(document.querySelector('[data-testid="session-head"]')).b, dock: q(document.querySelector('.oz-dock')), strip: q(document.querySelector('[data-testid="free-strip"]')),
      bars: document.querySelectorAll('[data-testid="free-strip"] .oz-bars i, [data-testid="free-strip"] .oz-breathe').length, over: document.documentElement.scrollWidth - innerWidth,
    };
  };
  const only3 = (g) => JSON.stringify(g.keys) === '["free-exit","free-strip","free-mute"]';
  chk('hands-free on', await goFree(p));
  await p.waitForSelector(`${fig}[data-state="ready"]`, { timeout: 60000 }).catch(() => {});
  await p.waitForTimeout(1500);
  await dismissAll(p);
  for (const w of [320, 360, 412]) {
    await p.setViewportSize({ width: w, height: 640 });
    await p.waitForTimeout(700);
    const g = await p.evaluate(LOOK, fig);
    await p.screenshot({ path: path.join(OUT, `${n}-${w}-freeb.png`) });
    const place = n === 'vanta' ? g.fig && Math.round(g.fig.w) === w && Math.round(g.fig.h) === 640 : g.fig && g.fig.y >= g.head && g.fig.b <= g.dock.y && Math.round(g.fig.w) === w - 24 && g.fig.h >= 350;
    chk(`${w} px: the footer has only ■, the bars and mute, ${n === 'vanta' ? 'she has the whole page' : 'she stands between the header and the footer'}, no message is seen, nothing hangs over`, only3(g) && g.st === 'ready' && g.figVis === 'visible' && g.chat === 'hidden' && g.inert && place && g.bars > 0 && g.strip.h < 60 && g.over <= 0, JSON.stringify(g));
  }
  await p.setViewportSize({ width: 360, height: 640 });
  // no ground of her own behind Mochi: the corners of her place are the page's own colour
  if (n !== 'vanta') {
    const f = await box(p, fig);
    const edge = await p.evaluate(async (b64) => {
      const im = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
      const x = Object.assign(document.createElement('canvas'), { width: im.width, height: im.height }).getContext('2d'); x.drawImage(im, 0, 0);
      const page = getComputedStyle(document.body).backgroundColor.match(/[\d.]+/g).map(Number);
      const at = (i, j) => [...x.getImageData(i, j, 1, 1).data].slice(0, 3);
      const far = (v) => Math.max(...v.map((q, k) => Math.abs(q - page[k])));
      const W = im.width - 1, H = im.height - 1;
      let blue = 0; const all = x.getImageData(0, 0, im.width, im.height).data;
      for (let i = 0; i < all.length; i += 4) if (all[i + 2] > 190 && all[i] < 170) blue++;
      return { page, corners: [[2, 2], [W - 2, 2], [2, H - 2], [W - 2, H - 2]].map(([i, j]) => far(at(i, j))), blue: blue / (all.length / 4) };
    }, (await p.screenshot({ clip: { x: f.x, y: f.y, width: f.w, height: f.h } })).toString('base64'));
    const link = await p.evaluate((x) => document.querySelector(x + ' iframe').contentDocument.documentElement.dataset.link, fig);
    chk('no circle, no box, no light behind her: the corners are the page, she is painted large', edge.corners.every((d) => d <= 8) && edge.blue > 0.1 && link === 'off', JSON.stringify({ ...edge, link }));
  }
  const g0 = await p.evaluate(LOOK, fig);
  chk('nothing was said yet in this hands-free: no old message on the line', g0.line === null, JSON.stringify(g0.line));
  const last = (role, text, k) => ({ ...CHAT.long[1], id: `msg_fb${k}`, role, text, time: Date.now() + k, done: role === 'assistant' });
  msgs = [...CHAT.long, last('user', 'and the upload?', 1)];
  const heard = await p.waitForFunction(() => /heard: “and the upload\?”/.test(document.querySelector('[data-testid="free-line"]')?.innerText || ''), null, { timeout: 20000 }).then(() => true, () => false);
  const g1 = await p.evaluate(LOOK, fig);
  await p.screenshot({ path: path.join(OUT, `${n}-360-freeb-heard.png`) });
  chk('what was heard is the line under the figure, on one line, clear of the footer', heard && g1.line.h <= 52 && g1.line.b <= g1.dock.y + 1 && g1.line.x >= 0 && g1.line.r <= 360, JSON.stringify(g1.line));
  msgs = [...msgs, last('assistant', '**Also live.** A file of 60 MB now goes up in about `half a minute`, and the chip shows how far it is while you wait.', 2)];
  const said = await p.waitForFunction(() => /said: “Also live\. A file of 60 MB now goes up in about half a minute/.test(document.querySelector('[data-testid="free-line"]')?.innerText || ''), null, { timeout: 20000 }).then(() => true, () => false);
  const g2 = await p.evaluate(LOOK, fig);
  chk('the answer is the line next, without its marks, still one line', said && g2.line.h <= 52, JSON.stringify(g2.line));
  // an open search needs the messages
  await p.getByTestId('search-key').click({ timeout: 5000 }).catch(async () => { await p.getByRole('button', { name: /search/i }).first().click({ timeout: 5000 }).catch(() => {}); });
  await p.waitForTimeout(600);
  const g3 = await p.evaluate(LOOK, fig);
  await p.screenshot({ path: path.join(OUT, `${n}-360-freeb-search.png`) });
  chk('an open search brings the messages back, the footer stays', g3.chat === 'visible' && !g3.inert && g3.line === null && only3(g3) && (n === 'vanta' || g3.figVis === 'hidden'), JSON.stringify(g3));
  await p.getByTestId('search-key').click({ timeout: 5000 }).catch(async () => { await p.getByRole('button', { name: /search/i }).first().click({ timeout: 5000 }).catch(() => {}); });
  await p.waitForTimeout(600);
  const g4 = await p.evaluate(LOOK, fig);
  chk('search closed: the figure again', g4.chat === 'hidden' && g4.figVis === 'visible' && g4.st === 'ready', JSON.stringify(g4));
  // off: the messages at their end, the footer with the text field
  chk('hands-free off', await endFree(p));
  await p.waitForTimeout(1500);
  const g5 = await p.evaluate(() => { const sc = document.querySelector('[data-mid]').parentElement; return { chat: getComputedStyle(sc).visibility, inert: sc.inert, end: Math.round(sc.scrollHeight - sc.scrollTop - sc.clientHeight), text: sc.innerText.includes('Also live') }; });
  chk('the messages are back, at their end, with what was said meanwhile', g5.chat === 'visible' && !g5.inert && g5.end <= 2 && g5.text, JSON.stringify(g5));
  chk('no error on the page', errs.length === 0, errs.join(' | '));
  await c.close();
}

async function fsKeyboard(b, n, sel) {
  const c = await phone(b);
  const p = await c.newPage();
  await openMain(p);
  await p.waitForSelector(`${sel}[data-state="ready"]`, { timeout: 60000 }).catch(() => {});
  const a = await box(p, sel);
  await p.evaluate(() => { const vv = window.visualViewport; Object.defineProperty(vv, 'height', { configurable: true, get: () => 320 }); vv.dispatchEvent(new Event('resize')); });
  await p.waitForTimeout(900);
  const k = await box(p, sel);
  check(`[${n} · home's MAIN] the keyboard opens: the small figure stays where it is`, isFig(a, n) && JSON.stringify(a) === JSON.stringify(k), JSON.stringify({ a, k }));
  await c.close();
}

// ── 320 px, long names, edit mode ──
async function narrow(b, n) {
  const sel = n === 'vanta' ? '[data-testid="skin-main"]' : '[data-testid="skin-text-spot"] [data-testid="skin-home"]';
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
    const clear = f && f.y >= g.head[1] + g.head[3] && f.r <= w && isFig(f, n, w);
    chk('five keys in one row, none over another, no overflow; the figure under the header', g.keys.length >= 5 && inOrder && clear && g.over <= 0 && g.page <= 0, JSON.stringify({ g, f }));
    // the name: whole or ended with …, never over the figure
    const names = [];
    for (const t of ['thor', 'omarchy', 'a-very-long-root-name-of-somebody']) {
      names.push(await p.evaluate((t) => {
        const a = document.querySelector('[data-testid="session-title"] a');
        const was = a.textContent; a.textContent = t; a.classList.add('uppercase');
        const h = document.querySelector('[data-testid="session-title"]');
        const key = document.querySelector('.oz-hk .oz-k').getBoundingClientRect();
        const o = { t, cut: h.scrollWidth > h.clientWidth, w: Math.round(h.clientWidth), clear: h.getBoundingClientRect().right <= key.x + 0.5, over: h.closest('header').scrollWidth - h.closest('header').clientWidth };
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
    chk('THOR and OMARCHY stay whole; a longer name ends in …; none reaches the keys', !names[0].cut && !names[1].cut && names.every((x) => x.clear && x.over <= 0), JSON.stringify(names));
    await p.screenshot({ path: path.join(OUT, `${n}-${w}-main.png`) });
    // edit mode by a long press on a key; the figure is not in the row and nothing overflows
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
    if (mode === 'spoken') { // right after a reply spoken in hands-free: the line opened the card, ■ stop
      await p.evaluate((t) => window.__ozSpeak?.(t), 'The first sentence of a reply in hands-free. And a second one that goes on a little longer.');
      await p.locator('[data-testid="free-line"][data-say="reply"]').click({ timeout: 20000 }).catch(() => {});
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
    const spot = await p.waitForSelector('[data-testid="skin-text-spot"]', { state: 'attached', timeout: 30000 }).then(() => true, () => false);
    const gone = await p.waitForFunction(() => !document.querySelector('[data-testid="skin-main"], [data-testid="skin-text-spot"], [data-testid="skin-text-lead"]') && /stage off/.test(localStorage.getItem('oz-diag') || ''), null, { timeout: 30000, polling: 250 }).then(() => true, () => false);
    await dismissAll(p);
    const g = await p.evaluate(HEAD);
    const q = await c.newPage();
    await openMain(q, '/session/main?skin=off');
    const h = await q.evaluate(HEAD);
    // edge draws other keys than plain: only the plain one (slowmain) can be compared with the page without a skin
    const t = await p.evaluate(() => { const n = document.querySelector('[data-testid="session-title"]').getBoundingClientRect(); const k = document.querySelector('.oz-hk .oz-k').getBoundingClientRect(); return Math.round(k.x - n.right); });
    check(`[drop · ${name}] ${why}: no figure and no gap in the text; the header is as without a skin`, spot && gone && t <= 9 && (name !== 'slowmain' || JSON.stringify(g) === JSON.stringify(h)), JSON.stringify({ spot, gone, t, g, h }));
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
      await part(`text ${n}`, () => textFigure(b, n));
      await part(`free ${n}`, () => freeB(b, n));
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

// R1230-2: opening a root that wears a skin shows
// a loading screen, then the complete page: its name, the skin's words and the figure. Every painted frame is read; one frame of a
// half-dressed page fails. The roots tree and the pack's files are slowed on the way, as on a phone far from home.
//   load   a page load of the other root's MAIN by a phone that knows it        tap    the same page by a tap on the root list
//   stuck  the figure's file never comes: the page is shown all the same, inside the cap       bare   a root without a skin: no loading screen
//   node one-page.cjs [rounds]      env: PW APP BRAIN SLOT RIG PACKS SLOW (ms, default 700)
const { chromium, devices } = require(process.env.PW || 'playwright');
const fs = require('fs');
const path = require('path');
const SLOT = Number(process.env.SLOT || 0);
const APP = process.env.APP || `http://127.0.0.1:${8300 + 100 * SLOT}`;
const BRAIN = process.env.BRAIN || `http://127.0.0.1:${4300 + 100 * SLOT}`;
const { RIG, PACKS } = process.env;
const N = Number(process.argv[2] || 3);
const SLOW = Number(process.env.SLOW || 700);
const j = async (u, o) => (await fetch(u, { headers: { 'content-type': 'application/json', origin: APP }, ...o })).json();
const wear = (root, s) => j(`${APP}/api/roots/${root}/skin`, { method: 'PUT', body: JSON.stringify(s ? { id: s.id, sha256: s.sha256, look: s.looks[0], theme: null } : { id: null }) });
const WORD = 'tell me…'; // duo's message_placeholder (make-packs.mjs)

// in the page: what each painted frame shows
const eye = () => {
  const seen = (window.__seen = []);
  const f = () => {
    const main = document.querySelector('[data-testid="session-title"]');
    if (/^\/session\//.test(location.pathname) && main) {
      const w = document.querySelector('[data-testid="skin-wait"]');
      const fig = document.querySelector('[data-testid="skin-text-spot"] [data-testid="skin-home"]');
      const s = {
        wait: !!w && getComputedStyle(w).display !== 'none' && w.getBoundingClientRect().height >= innerHeight,
        name: main.textContent.trim().toLowerCase(),
        word: document.querySelector('textarea, input[placeholder]')?.placeholder || '',
        fig: !!fig && fig.dataset.state === 'ready' && Number(getComputedStyle(fig).opacity) === 1,
      };
      const k = JSON.stringify(s);
      if (seen.at(-1)?.k !== k) seen.push({ k, t: Math.round(performance.now()), ...s });
    }
    requestAnimationFrame(f);
  };
  requestAnimationFrame(f);
};

(async () => {
  const list = async () => { const s = await j(`${BRAIN}/skins`); return Array.isArray(s) ? s : s.skins || []; };
  if (!(await list()).some((x) => x.id === 'duo'))
    await fetch(`${BRAIN}/skins/install`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ygg-door': fs.readFileSync(path.join(RIG, 'door-token'), 'utf8').trim() }, body: JSON.stringify({ dir: path.join(PACKS, 'duo') }) });
  const duo = (await list()).find((x) => x.id === 'duo');
  if (!duo) throw new Error('duo is not in the library');
  const tree = await j(`${APP}/api/roots`);
  const lab = tree.roots.find((r) => r.id === 'lab');
  const url = `${APP}/session/main-lab?id=${lab.main_proxy}`;
  await wear(tree.home.name, null);
  const b = await chromium.launch();
  let bad = 0;
  const say = (ok, name, detail) => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}  — ${detail}`); };
  const phone = async (hang) => {
    const c = await b.newContext({ ...devices['Pixel 7'], deviceScaleFactor: 1, serviceWorkers: 'block' });
    await c.addInitScript(() => localStorage.setItem('bifrost-door', 'v2'));
    await c.addInitScript(eye);
    const p = await c.newPage();
    const slow = async () => {
      await p.route(/\/api\/(roots|tree)(\?|$)|\/api\/skin\//, async (r) => {
        if (hang && /\/stage\//.test(r.request().url())) return; // never answered
        await new Promise((ok) => setTimeout(ok, SLOW));
        await r.continue().catch(() => {});
      });
    };
    return { c, p, slow };
  };
  const whole = (s) => s.name === 'lab' && s.word === WORD && s.fig;
  const frames = async (p, ms) => { await p.waitForFunction(() => { const s = window.__seen?.at(-1); return s && !s.wait && s.fig; }, null, { timeout: ms }).catch(() => {}); await p.waitForTimeout(400); return p.evaluate(() => window.__seen); };
  const short = (s) => s.map((x) => `${x.t}:${x.wait ? 'loading' : `${x.name}/${x.word}/${x.fig ? 'figure' : 'no figure'}`}`).join(' → ');
  const judge = (name, s) => {
    const half = s.filter((x) => !x.wait && !whole(x));
    const ok = s.length > 0 && !half.length && s.some((x) => x.wait) && !s.at(-1).wait && whole(s.at(-1));
    say(ok, name, short(s));
  };
  const visit = async (p) => { await p.goto(url, { waitUntil: 'domcontentloaded' }); await frames(p, 20000); };

  await wear('lab', duo);
  await Promise.all([
    (async () => {
      const { c, p, slow } = await phone();
      await visit(p);
      await slow();
      for (let i = 0; i < N; i++) { await p.goto(url, { waitUntil: 'domcontentloaded' }); judge(`load ${i + 1}`, await frames(p, 20000)); }
      await c.close();
    })(),
    (async () => {
      for (let i = 0; i < N; i++) { // a new phone each time: the pack is not in its cache
        const { c, p, slow } = await phone();
        await slow();
        await p.goto(`${APP}/roots`, { waitUntil: 'domcontentloaded' });
        await p.locator('[data-testid="root-row"][data-root="lab"]').click({ timeout: 20000 });
        await p.waitForURL(/\/session\/main-lab/, { timeout: 20000 });
        judge(`tap ${i + 1}`, await frames(p, 20000));
        await c.close();
      }
    })(),
    (async () => {
      const { c, p, slow } = await phone(true);
      await slow();
      await p.goto(`${APP}/roots`, { waitUntil: 'domcontentloaded' });
      await p.locator('[data-testid="root-row"][data-root="lab"]').click({ timeout: 20000 });
      await p.waitForURL(/\/session\/main-lab/, { timeout: 20000 });
      await p.waitForTimeout(11000);
      const s = await p.evaluate(() => window.__seen);
      const up = s.findIndex((x) => x.wait);
      const down = s.find((x, i) => i > up && !x.wait);
      say(up >= 0 && !!down && down.t - s[up].t <= 8600 && !s.at(-1).wait && s.at(-1).word === WORD, 'stuck: the page is shown without its figure', short(s));
      await c.close();
    })(),
  ]);
  await wear('lab', null);
  const { c, p, slow } = await phone();
  await visit(p).catch(() => {});
  await slow();
  await p.goto(url, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(4000);
  const s = await p.evaluate(() => window.__seen);
  say(s.length > 0 && !s.some((x) => x.wait) && s.at(-1).name === 'lab', 'bare: no skin, no loading screen', short(s));
  await c.close();
  await b.close();
  process.exit(bad ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

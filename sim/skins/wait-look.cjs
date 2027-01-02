// The loading screen shows the drawing of the skin that is worn (owner 01-01), from its first frame. Stand-in packs: duo's files under
// the ids of the real skins, each in a ground colour of its own, so a drawing over another skin's colours is seen too. `blob` brings its own
// picture (contract 1.3 `wait`): a phone that has it shows it, a new phone shows the logo. BLOB=<a skin repo> wears that one's real pack.
//   load     a page load of a root by a phone that has been there     tap   by a tap on the root list, a new phone
//   changed  the root has put on another skin since the phone was there: never one skin's drawing on the other's colours, and it ends right
//   alike    the screens of two skins, in the same colours and at the same moment, are not the same picture
//   node wait-look.cjs [shots dir]      env: PW APP BRAIN SLOT RIG PACKS YGG_SKIN SLOW (ms, default 700)
const { chromium, devices } = require(process.env.PW || 'playwright');
const fs = require('fs');
const os = require('os');
const path = require('path');
const SLOT = Number(process.env.SLOT || 0);
const APP = process.env.APP || `http://127.0.0.1:${8300 + 100 * SLOT}`;
const BRAIN = process.env.BRAIN || `http://127.0.0.1:${4300 + 100 * SLOT}`;
const { RIG, PACKS } = process.env;
const SHOTS = process.argv[2];
const SLOW = Number(process.env.SLOW || 700);
const j = async (u, o) => (await fetch(u, { headers: { 'content-type': 'application/json', origin: APP }, ...o })).json();
// id of the pack → its colours and the drawing it must get
const SKINS = {
  blob: { look: 'pic3', fresh: 'yggdrasil', ui: 'soft', bg: '#ffeaf0', text: '#3a1f3b', info: '#5b3fc0', active: '#964b06', success: '#1d7350' },
  akari: { look: 'akari', ui: 'soft', bg: '#13122b', text: '#fff6e8', info: '#6fdcff', active: '#ffd23f', success: '#6ff0b4' },
  vanta: { look: 'vanta', ui: 'edge', bg: '#0c0b14', text: '#efeaff', info: '#a898ff', active: '#e6b86a', success: '#8fd6b4' },
  other: { look: 'yggdrasil', ui: 'plain', bg: '#07180e', text: '#e9ebf5', info: '#7ab4e6', active: '#e6b35a', success: '#72d19a' },
};
const rgb = (h) => `rgb(${[1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)).join(', ')})`;

const eye = () => {
  const seen = (window.__seen = []);
  const f = () => {
    const w = document.querySelector('[data-testid="page-wait"]');
    if (/^\/session\//.test(location.pathname) && w) {
      const up = getComputedStyle(w).display !== 'none';
      const s = {
        up,
        look: up ? [...w.children].filter((e) => e.getBoundingClientRect().height > 0).map((e) => (e.dataset.wait === 'pic' ? document.documentElement.getAttribute('data-skin-wait') : e.dataset.wait) ?? e.tagName.toLowerCase()).join('+') : '',
        bg: up ? getComputedStyle(w).backgroundColor : '',
        fig: document.querySelector('[data-testid="skin-text-spot"] [data-testid="skin-home"]')?.dataset.state === 'ready',
      };
      const k = JSON.stringify(s);
      if (seen.at(-1)?.k !== k) seen.push({ k, t: Math.round(performance.now()), ...s });
    }
    requestAnimationFrame(f);
  };
  requestAnimationFrame(f);
};

let clean = () => {};
(async () => {
  const { packDir } = await import(path.join(process.env.YGG_SKIN || path.join(os.homedir(), 'Work/skins/ygg-skin'), 'kit/lib/pack.mjs'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wait-look-'));
  const tok = fs.readFileSync(path.join(RIG, 'door-token'), 'utf8').trim();
  const pack = {};
  // the stand-ins carry the real skins' ids: they leave the rig's library again, or a check after this one meets them instead of the real packs
  const mine = [];
  clean = () => mine.splice(0).forEach((sha) => fs.rmSync(path.join(RIG, 'data/skins', sha), { recursive: true, force: true }));
  const b = await chromium.launch();
  // the stand-in picture: three transparent squares (a canvas with alpha is written as the .webp the contract asks for)
  const art = await b.newPage();
  const wait = Buffer.from(await art.evaluate(() => {
    const c = Object.assign(document.createElement('canvas'), { width: 360, height: 120 });
    const g = c.getContext('2d');
    for (const [i, col] of ['#3a7bff', '#ff7b3a', '#7bff3a'].entries()) { g.fillStyle = col; g.beginPath(); g.arc(120 * i + 60, 70, 40 - 12 * i, 0, 7); g.fill(); }
    return c.toDataURL('image/webp', 0.8).split(',')[1];
  }), 'base64');
  await art.close();
  for (const [id, c] of Object.entries(SKINS)) {
    const d = path.join(dir, id);
    const real = id === 'blob' && process.env.BLOB;
    fs.cpSync(path.join(real || path.join(PACKS, 'duo'), 'pack'), path.join(d, 'pack'), { recursive: true });
    const m = JSON.parse(fs.readFileSync(path.join(d, 'pack/skin.json'), 'utf8'));
    if (id === 'blob' && !real) fs.writeFileSync(path.join(d, 'pack/wait.webp'), wait);
    if (!real) fs.writeFileSync(path.join(d, 'pack/skin.json'), JSON.stringify({ ...m, ...(id === 'blob' ? { wait: 'wait.webp' } : {}), id, name: `Stand-in ${id}`, version: '0.0.1', ui: c.ui }));
    for (const t of real ? [] : m.themes) {
      const f = path.join(d, `pack/themes/${t}.json`);
      const th = JSON.parse(fs.readFileSync(f, 'utf8'));
      for (const k of ['bg', 'text', 'info', 'active', 'success']) th.tokens[k] = c[k];
      fs.writeFileSync(f, JSON.stringify(th));
    }
    const { id: sha256, text } = packDir(path.join(d, 'pack'));
    fs.writeFileSync(path.join(d, 'PACK.sha256'), text);
    const r = await fetch(`${BRAIN}/skins/install`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ygg-door': tok }, body: JSON.stringify({ dir: d }) });
    if (!r.ok) throw new Error(`${id} did not install: ${r.status} ${await r.text()}`);
    if (!real) mine.push(sha256);
    pack[id] = { id, sha256, look: m.looks[0], theme: null };
  }
  fs.rmSync(dir, { recursive: true });
  const wear = (id) => j(`${APP}/api/roots/lab/skin`, { method: 'PUT', body: JSON.stringify(id ? pack[id] : { id: null }) });
  const lab = (await j(`${APP}/api/roots`)).roots.find((r) => r.id === 'lab');
  const url = `${APP}/session/main-lab?id=${lab.main_proxy}`;
  let bad = 0;
  const say = (ok, name, detail) => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}  — ${detail}`); };
  const phone = async () => {
    const c = await b.newContext({ ...devices['Pixel 7'], deviceScaleFactor: 2, serviceWorkers: 'block' });
    await c.addInitScript(() => localStorage.setItem('bifrost-door', 'v2'));
    await c.addInitScript(eye);
    const p = await c.newPage();
    // for a page that is never dressed: what it was still waiting for, and its app's own lines
    p.open = new Set();
    p.lines = [];
    p.on('request', (r) => p.open.add(r));
    for (const e of ['requestfinished', 'requestfailed']) p.on(e, (r) => p.open.delete(r));
    p.on('console', (m) => p.lines.push(m.text().slice(0, 160)));
    p.on('pageerror', (e) => p.lines.push(`error: ${e.message.slice(0, 160)}`));
    const slow = () => p.route(/\/api\/(roots|tree)(\?|$)|\/api\/skin\//, async (r) => {
      await new Promise((ok) => setTimeout(ok, SLOW));
      await r.continue().catch(() => {});
    });
    return { c, p, slow };
  };
  const seen = async (p) => {
    await p.waitForFunction(() => { const s = window.__seen?.at(-1); return s && !s.up && s.fig; }, null, { timeout: 15000 }).catch(async () => {
      bad++;
      console.log(`FAIL the page is never complete  — open: ${[...p.open].map((r) => r.url().replace(APP, '').slice(0, 90)).join(' · ')}\n     lines: ${p.lines.filter((l) => !/ivekit|signal|connection state/i.test(l)).slice(-8).join(' · ')}`);
    });
    return (await p.evaluate(() => window.__seen)).filter((s) => s.up);
  };
  const short = (s) => s.map((x) => `${x.t}:${x.look || 'nothing'} on ${x.bg}`).join(' → ') || 'no loading screen';
  const right = (id, s) => s.length > 0 && s.every((x) => x.look === SKINS[id].look && x.bg === rgb(SKINS[id].bg));

  const pics = {};
  const keep = await phone(); // the phone that has been there
  await keep.p.goto(url, { waitUntil: 'domcontentloaded' });
  await keep.slow();
  for (const id of Object.keys(SKINS)) {
    await wear(id);
    const before = Object.keys(pics).at(-1);
    await keep.p.goto(url, { waitUntil: 'domcontentloaded' });
    const ch = await seen(keep.p);
    if (id === 'blob') await keep.p.waitForFunction(() => /"pic":"3\|data:/.test(localStorage.getItem('oz-skin-paint') ?? ''), null, { timeout: 10000 }).catch(() => say(false, 'kept: the picture is on the phone', 'not within 10 s'));
    if (before) {
      const of = (x) => [before, id].find((k) => x.look === SKINS[k].look && x.bg === rgb(SKINS[k].bg));
      say(ch.length > 0 && ch.every(of) && of(ch.at(-1)) === id, `changed ${before} → ${id}`, short(ch));
    }
    await keep.p.goto(url, { waitUntil: 'domcontentloaded' });
    // the picture: this moment of the animation, first as it is, then in one set of colours for all
    await keep.p.evaluate(() => { const w = document.querySelector('[data-testid="page-wait"]'); window.__copy = w.cloneNode(true); window.__copyPic = document.documentElement.style.getPropertyValue('--skin-wait-pic'); window.__copyMark = document.documentElement.getAttribute('data-skin-wait'); window.__copyUi = document.documentElement.getAttribute('data-ui'); });
    const s = await seen(keep.p);
    say(right(id, s), `load ${id}: ${SKINS[id].look}`, short(s));
    const picture = async (own) => {
      await keep.p.evaluate(([own, c]) => {
        document.querySelector('#copy')?.remove();
        const w = window.__copy.cloneNode(true);
        w.id = 'copy';
        for (const [k, v] of Object.entries(own ?? c)) if (k !== 'look' && k !== 'ui' && k !== 'fresh') w.style.setProperty(`--oz-${k}`, v);
        document.body.append(w);
        document.documentElement.setAttribute('data-skin-wait', window.__copyMark);
        document.documentElement.style.setProperty('--skin-wait-pic', window.__copyPic);
        if (window.__copyUi) document.documentElement.setAttribute('data-ui', window.__copyUi);
        for (const a of document.getAnimations()) if (w.contains(a.effect.target)) { a.pause(); a.currentTime = 1250; }
      }, [own, SKINS.other]);
      const box = { x: (412 - 180) / 2, y: (keep.p.viewportSize().height - 180) / 2, width: 180, height: 180 };
      return keep.p.screenshot({ clip: box });
    };
    if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); fs.writeFileSync(path.join(SHOTS, `${id}.png`), await picture(SKINS[id])); }
    pics[id] = (await picture(null)).toString('base64');
  }
  await keep.c.close();
  const ids = Object.keys(pics);
  const same = ids.flatMap((a, i) => ids.slice(i + 1).filter((c) => pics[a] === pics[c]).map((c) => `${a} = ${c}`));
  say(!same.length, 'alike: every skin has a picture of its own', same.join(', ') || ids.join(', '));

  for (const id of ids) {
    await wear(id);
    const { c, p, slow } = await phone();
    await slow();
    await p.goto(`${APP}/roots`, { waitUntil: 'domcontentloaded' });
    await p.locator('[data-testid="root-row"][data-root="lab"]').click({ timeout: 20000 });
    await p.waitForURL(/\/session\/main-lab/, { timeout: 20000 });
    const s = await seen(p);
    // a new phone has no colours of this root yet: the drawing is right from the first frame, its colours come with the theme
    say(s.length > 0 && s.every((x) => x.look === (SKINS[id].fresh ?? SKINS[id].look)) && s.at(-1).bg === rgb(SKINS[id].bg), `tap ${id}, a new phone: ${SKINS[id].fresh ?? SKINS[id].look}`, short(s));
    await c.close();
  }
  await wear(null);
  await b.close();
  clean();
  process.exit(bad ? 1 : 0);
})().catch((e) => {
  console.error(e);
  clean();
  process.exit(1);
});

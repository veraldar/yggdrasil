// A live figure hears which theme the root wears (contract 1.2, `hello.theme`) and dresses in it, in the real chat page, on sim/skins/rig.sh:
//   1. the theme it opens with   2. a theme picked while the page is open: the same frame, not loaded again   3. no theme stored: the phone's light/dark decides, also when it is known late
//   PACK_DIR=<a live skin whose figure changes colour with its theme> A=<theme> B=<theme of the other scheme> SHOTS=<dir> node theme-dress.cjs
//   env as read-mood.cjs: PW · SLOT · RIG · APP=<url> (the rig's BASE_WT app, :4304 + 100·SLOT, from before the field: it must fail)
const { chromium, devices } = require(process.env.PW || 'playwright');
const fs = require('fs');
const path = require('path');
const { softGl, shown } = require('./soft-gl.cjs');
const SLOT = Number(process.env.SLOT || 0);
const P = (n) => n + 100 * SLOT;
const APP = process.env.APP || `http://127.0.0.1:${P(8300)}`;
const BRAIN = `http://127.0.0.1:${P(4300)}`;
const RIG = process.env.RIG || path.join(process.env.HOME, `.cache/skins-apphost/rig${SLOT ? `-s${SLOT}` : ''}`);
const TOKEN = fs.readFileSync(path.join(RIG, 'door-token'), 'utf8').trim();
const { PACK_DIR, SHOTS } = process.env;
const [A, B] = [process.env.A || 'ink-night', process.env.B || 'paper-day'];
let bad = 0;
const check = (name, ok, detail = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  — ${detail}` : ''}`); };
const send = async (u, method, body) => (await fetch(u, { method, body: JSON.stringify(body), headers: { 'content-type': 'application/json', 'x-ygg-door': TOKEN } })).json();

(async () => {
  const m = JSON.parse(fs.readFileSync(path.join(PACK_DIR, 'pack/skin.json'), 'utf8'));
  const { sha256 } = await send(`${BRAIN}/skins/install`, 'POST', { dir: PACK_DIR });
  const wear = (theme) => send(`${APP}/api/roots/skin0/skin`, 'PUT', { id: m.id, sha256, look: m.looks[0], theme });
  const b = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined, args: ['--enable-unsafe-swiftshader'] });
  const open = async (scheme) => {
    const c = await b.newContext({ ...devices['Pixel 7'], serviceWorkers: 'block', colorScheme: scheme });
    await c.addInitScript(softGl);
    await c.addInitScript(() => { if (window === top) { localStorage.setItem('bifrost-door', 'v2'); localStorage.setItem('bifrost-first-turn', '1'); } });
    const p = await c.newPage();
    p.stages = 0;
    p.on('request', (r) => { if (/\/api\/skin\/.*\.live\.html/.test(r.url())) p.stages++; });
    await p.goto(`${APP}/session/main`, { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('[data-testid="skin-main"][data-state="ready"]', { timeout: 60000 });
    // the app fades her out towards her edges: there the page's own colour shows through, and a new page colour would pass for new clothes
    await p.addStyleTag({ content: '*{mask-image:none!important;-webkit-mask-image:none!important}' });
    return p;
  };
  /** the colour of her chest: the median of a patch in the middle, under the collar and above the fade (higher up it is her neck, the same in every theme) */
  const chest = async (p, shot) => {
    await shown(p);
    const box = await p.locator('[data-testid="skin-main"]').boundingBox();
    const pic = await p.screenshot({ path: shot && SHOTS ? path.join(SHOTS, `${shot}-${new URL(APP).port}.png`) : undefined });
    await shown(p);
    return p.evaluate(async ([d, x, y, w, h, vw]) => {
      const i = new Image(); i.src = `data:image/png;base64,${d}`; await i.decode();
      const k = i.width / vw, g = new OffscreenCanvas(i.width, i.height).getContext('2d'); g.drawImage(i, 0, 0);
      const q = g.getImageData((x + w * 0.42) * k, (y + h * 0.79) * k, w * 0.16 * k, h * 0.05 * k).data;
      return [0, 1, 2].map((c) => { const l = []; for (let j = c; j < q.length; j += 4) l.push(q[j]); return l.sort((a, z) => a - z)[l.length >> 1]; });
    }, [pic.toString('base64'), box.x, box.y, box.width, box.height, p.viewportSize().width]);
  };
  const far = (a, z) => Math.hypot(...a.map((v, i) => v - z[i]));
  const until = async (p, ok) => { let c; for (const t0 = Date.now(); Date.now() - t0 < 20000; ) { c = await chest(p); if (ok(c)) return c; await p.waitForTimeout(400); } return c; };

  await wear(A);
  const p = await open('dark');
  await p.waitForTimeout(1500);
  const a = await chest(p, 'dress-a');
  await p.evaluate(() => { document.querySelector('[data-testid="skin-main"] iframe, iframe[data-testid="skin-main"]')?.setAttribute('data-same', '1'); });
  await wear(B);
  const z = await until(p, (c) => far(c, a) > 90);
  await p.waitForTimeout(900);
  const z2 = await chest(p, 'dress-b');
  check(`theme ${A} → ${B} on the open page: the clothes change colour`, far(z2, a) > 90, `${a} → ${z2}`);
  check('in the same frame: the stage was loaded once', p.stages === 1, `${p.stages} load(s)`);
  await p.context().close();

  const o = await open('dark'); // stored theme B on a dark phone, opened fresh
  const f = await until(o, (c) => far(c, z2) < 40);
  check(`a page opened in ${B} has its clothes`, far(f, z2) < 40, `${f}`);
  await o.context().close();

  await wear(null); // none stored: this phone's light/dark decides
  for (const [scheme, want, not] of [['light', z2, a], ['dark', a, z2]]) {
    const q = await open(scheme);
    const c = await until(q, (v) => far(v, want) < 40);
    check(`no theme stored, a ${scheme} phone: the clothes of its theme`, far(c, want) < 40 && far(c, not) > 90, `${c}`);
    await q.context().close();
  }
  await send(`${APP}/api/roots/skin0/skin`, 'PUT', { id: null });
  await b.close();
  console.log(bad ? `${bad} FAILED` : 'ALL PASS');
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });

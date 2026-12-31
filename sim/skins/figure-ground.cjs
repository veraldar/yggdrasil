// Two things a real live pack shows only in the real app, on sim/skins/rig.sh:
//   1. on a dark theme there is no light ground round the figure in the chat (a frame whose colour scheme is not its page's is painted white)
//   2. an updated skin is one row of the skin list, the worn older version beside it only until the new one is worn
//   OLD_DIR=<skin folder, an older version> PACK_DIR=<the same skin, newer> THEME=<a dark theme of it> SHOTS=<dir> node figure-ground.cjs
//   env as read-mood.cjs: PW · SLOT · RIG · APP=<url> (the rig's BASE_WT app is :4304 + 100·SLOT: from before the fix it must fail)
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
const { OLD_DIR, PACK_DIR, THEME, SHOTS } = process.env;
let bad = 0;
const check = (name, ok, detail = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  — ${detail}` : ''}`); };
const send = async (u, method, body) => (await fetch(u, { method, body: JSON.stringify(body), headers: { 'content-type': 'application/json', 'x-ygg-door': TOKEN } })).json();

(async () => {
  const m = JSON.parse(fs.readFileSync(path.join(PACK_DIR, 'pack/skin.json'), 'utf8'));
  const old = await send(`${BRAIN}/skins/install`, 'POST', { dir: OLD_DIR });
  const now = await send(`${BRAIN}/skins/install`, 'POST', { dir: PACK_DIR });
  const wear = (sha256) => send(`${APP}/api/roots/skin0/skin`, 'PUT', { id: m.id, sha256, look: m.looks[0], theme: THEME });
  const b = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined, args: ['--enable-unsafe-swiftshader'] });
  for (const phone of ['light', 'dark']) {
    const c = await b.newContext({ ...devices['Pixel 7'], serviceWorkers: 'block', colorScheme: phone });
    await c.addInitScript(softGl);
    await c.addInitScript(() => { if (window === top) { localStorage.setItem('bifrost-door', 'v2'); localStorage.setItem('bifrost-first-turn', '1'); } });
    const p = await c.newPage();
    if (phone === 'light')
      for (const [worn, want] of [[old, 2], [now, 1]]) {
        await wear(worn.sha256);
        await p.goto(`${APP}/settings`, { waitUntil: 'domcontentloaded' });
        await p.waitForSelector(`[data-testid="skin-item"][data-skin="${m.id}"][data-worn]`, { timeout: 60000 });
        const rows = await p.$$eval(`[data-testid="skin-item"][data-skin="${m.id}"]`, (e) => e.map((x) => x.querySelector('[data-testid="skin-kind"]').textContent));
        check(`skin list, ${worn === old ? 'the older' : 'the newer'} version worn: ${want} row(s)`, rows.length === want, rows.join(' / '));
      }
    await p.goto(`${APP}/session/main`, { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('[data-testid="skin-main"][data-state="ready"]', { timeout: 60000 });
    await p.waitForTimeout(600);
    const box = await p.locator('[data-testid="skin-main"]').boundingBox();
    const pic = await p.screenshot({ path: SHOTS ? path.join(SHOTS, `ground-${phone}-${new URL(APP).port}.png`) : undefined });
    await shown(p); // an empty chat has no glow either
    // beside her face, inside the fade: nothing of hers is there, so it is the page's own colour
    const [side, page] = await p.evaluate(async ([d, x, y, w, h, vw]) => {
      const i = new Image(); i.src = `data:image/png;base64,${d}`; await i.decode();
      const k = i.width / vw, g = new OffscreenCanvas(i.width, i.height).getContext('2d'); g.drawImage(i, 0, 0);
      const at = (px, py, pw, ph) => { const q = g.getImageData(px * k, py * k, pw * k, ph * k).data; const l = []; for (let j = 0; j < q.length; j += 4) l.push((q[j] + q[j + 1] + q[j + 2]) / 3); return l.sort((a, z) => a - z)[l.length >> 1]; };
      return [at(x + w * 0.13, y + h * 0.38, w * 0.05, h * 0.14), at(2, y + h * 0.4, 6, 6)];
    }, [pic.toString('base64'), box.x, box.y, box.width, box.height, p.viewportSize().width]);
    check(`phone ${phone}, theme ${THEME}: no light ground beside the figure`, Math.abs(side - page) < 14, `beside her ${side.toFixed(0)}, page ${page.toFixed(0)}`);
    await c.close();
  }
  await b.close();
  console.log(bad ? `${bad} FAILED` : 'ALL PASS');
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });

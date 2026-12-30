// A typed turn on MAIN's page: the answer arrives as text, nobody asks to hear it, and the live figure beside it still shows the
// feelings the model gave it, in their order, then lets the face go. On a rig just started it is the chat's first answer (FIRST=1 checks that). Opening the page again shows none. On sim/skins/rig.sh.
//   node read-mood.cjs    env: PW · SLOT · RIG · PACKS · APP=<url> (default the candidate; the rig's BASE_WT app is :4304 + 100·SLOT)
//   PACK=<name in PACKS> or PACK_DIR=<folder with pack/ and PACK.sha256> + SHOTS=<dir>: a real pack instead of the one that echoes
const { chromium, devices } = require(process.env.PW || 'playwright');
const fs = require('fs');
const path = require('path');
const { softGl, shown } = require('./soft-gl.cjs');
const SLOT = Number(process.env.SLOT || 0);
const P = (n) => n + 100 * SLOT;
const APP = process.env.APP || `http://127.0.0.1:${P(8300)}`;
const BRAIN = `http://127.0.0.1:${P(4300)}`;
const RIG = process.env.RIG || path.join(process.env.HOME, `.cache/skins-apphost/rig${SLOT ? `-s${SLOT}` : ''}`);
const PACKS = process.env.PACKS || path.join(process.env.HOME, '.cache/skins-apphost/packs');
const TOKEN = fs.readFileSync(path.join(RIG, 'door-token'), 'utf8').trim();
const DIR = process.env.PACK_DIR || path.join(PACKS, process.env.PACK || 'echomain');
const REPLY = 'The build is green again. It took three tries to get there, though.\n\n<feel>\nproud\n"It took three tries": tired\n</feel>';
let bad = 0;
const check = (name, ok, detail = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  — ${detail}` : ''}`); };
const send = (u, o) => fetch(u, { ...o, headers: { 'content-type': 'application/json', 'x-ygg-door': TOKEN } });

(async () => {
  const { packDir } = await import(path.join(process.env.YGG_SKIN || path.join(process.env.HOME, 'Work/skins/ygg-skin'), 'kit/lib/pack.mjs'));
  const m = JSON.parse(fs.readFileSync(path.join(DIR, 'pack/skin.json'), 'utf8'));
  await send(`${BRAIN}/skins/install`, { method: 'POST', body: JSON.stringify({ dir: DIR }) });
  const w = await (await send(`${APP}/api/roots/skin0/skin`, { method: 'PUT', body: JSON.stringify({ id: m.id, sha256: packDir(path.join(DIR, 'pack')).id, look: m.looks[0], theme: null }) })).json();
  check('home wears the pack', w?.skin?.id === m.id, w?.skin?.id === m.id ? '' : JSON.stringify(w).slice(0, 200));
  const say = `is the build green? (${Date.now()})`;
  fs.writeFileSync(path.join(RIG, 'mock-script.json'), JSON.stringify({ turns: [{ say: '[inbox] Rep', reply: '(quiet)' }, { say, reply: REPLY, nap: 2 }] }));

  const b = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined, args: ['--enable-unsafe-swiftshader'] });
  const c = await b.newContext({ ...devices['Pixel 7'], serviceWorkers: 'block' });
  await c.addInitScript(softGl);
  await c.addInitScript(() => {
    if (window !== top) return;
    localStorage.setItem('bifrost-door', 'v2');
    localStorage.setItem('bifrost-first-turn', '1');
    window.__faces = [];
    window.__poses = [];
    const add = (l, x) => { if (l.at(-1) !== x) l.push(x); };
    addEventListener('ygg:mood', (e) => add(__faces, e.detail.face ?? e.detail.emo));
    addEventListener('ygg:mood-end', () => add(__faces, null));
    window.__told = []; // what the stage itself says it was sent
    addEventListener('message', (e) => {
      const got = e.data?.ygg === 'skin/1' && e.data.kind === 'echo' ? e.data.got : null;
      const mood = got?.kind === 'mood' ? got : got?.kind === 'snap' ? got.mood : null;
      if (mood) add(__told, mood.face ?? mood.emo ?? null);
    });
    setInterval(() => { const p = document.querySelector('.oz-skin-stage')?.dataset.pose; if (p) add(__poses, p); }, 50);
  });
  const p = await c.newPage();
  const errs = [];
  p.on('pageerror', (e) => { if (!/sandbox|serviceWorker|localStorage/i.test(String(e))) errs.push(String(e).slice(0, 200)); });
  const open = async () => {
    await p.goto(`${APP}/session/main`, { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('[data-testid="skin-text-spot"]', { state: 'attached', timeout: 60000 });
    await p.waitForSelector('[data-testid="skin-main"][data-state="ready"]', { timeout: 60000 }); // it lies over the spot, not in it
  };
  const shot = async (n) => { if (process.env.SHOTS) { fs.mkdirSync(process.env.SHOTS, { recursive: true }); await p.screenshot({ path: path.join(process.env.SHOTS, `${n}.png`) }).catch((e) => console.log(`  no picture ${n}: ${String(e).slice(0, 80)}`)); } };
  await open();
  for (let k = 0; k < 4; k++) { const d = p.locator('button', { hasText: /^(dismiss|fine|ok, got it)$/ }); if (!(await d.count())) break; await d.first().click({ timeout: 2000 }).catch(() => {}); await p.waitForTimeout(200); }
  if (process.env.FIRST) check('the chat has no answer yet', !(await (await send(`${BRAIN}/session/${fs.readFileSync(path.join(RIG, 'main-id'), 'utf8').trim()}/message`)).json()).some((x) => (x.info?.role ?? x.role) === 'assistant'));
  await p.locator('textarea').last().fill(say);
  await p.getByRole('button', { name: 'send', exact: true }).click();
  await p.getByText('The build is green again').first().waitFor({ timeout: 60000 });
  await p.waitForFunction(() => window.__faces.includes('proud'), null, { timeout: 8000 }).catch(() => {});
  await p.waitForTimeout(900);
  await shot('proud');
  await p.waitForFunction(() => window.__faces.includes('tired'), null, { timeout: 8000 }).catch(() => {});
  await p.waitForTimeout(900);
  await shot('tired');
  await p.waitForFunction(() => window.__faces.at(-1) === null, null, { timeout: 8000 }).catch(() => {});
  await p.waitForTimeout(500);
  const d = await p.evaluate(() => ({ faces: window.__faces, told: window.__told, poses: window.__poses }));
  await shown(p);
  const want = JSON.stringify(['proud', 'tired', null]);
  check('a typed answer is felt while it is read, in its order, then the face is let go', JSON.stringify(d.faces) === want, JSON.stringify(d.faces));
  if (!process.env.PACK_DIR) check('the stage itself was told so', JSON.stringify(d.told.filter((x, i) => i || x)) === want, JSON.stringify(d.told));
  check('nothing was spoken', !d.poses.includes('speaking') && d.poses.includes('working'), JSON.stringify(d.poses));
  check('the plan is not shown as text', !(await p.locator('body').innerText()).includes('<feel>'));
  await open();
  await p.getByText('The build is green again').first().waitFor({ timeout: 60000 });
  await p.waitForTimeout(3000);
  const again = await p.evaluate(() => window.__faces);
  check('the page opened again: the old answer is not felt twice', again.length === 0, JSON.stringify(again));
  check('no error on the page', errs.length === 0, errs.join(' | '));
  await send(`${APP}/api/roots/skin0/skin`, { method: 'PUT', body: JSON.stringify({ id: null }) });
  await b.close();
  console.log(bad ? `${bad} FAILED` : 'ALL PASS');
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.log(`FAIL ran to its end  — ${e.stack || e}`); process.exit(1); });

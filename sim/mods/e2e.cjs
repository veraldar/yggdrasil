// Apps on the phone — the e2e on the rig (sim/mods/rig.sh), 360x640 in headless Chromium: EMULATED, not a real phone.
//   node sim/mods/e2e.cjs <groups|all> [outdir]      env: PW (playwright path) SLOT RIG APPS_DIR SKINS_DIR
//   a  no app anywhere: every page's <main> and its pixels equal those of the app from before apps (rig BASE_APP)
//   c  the offer card and the turn-on sheet: their words, "not now", a message that copies the card draws nothing (G11)
//   o  where a card stands: never at the end for an offer older than the loaded part, in its place once that is loaded, on top
//      when nothing is older; the tap of a page that was open before, on a version the root has left behind, is refused.
//      OFFERS_ON=base runs it against BASE_APP: give it a build from before this rule and it is the red arm
//   h  turned on = there: the key is in the ⋮ bar of MAIN and of a root's list with no header edit, the settings name what it
//      still has to ask for, one tap opens it and asks; × keeps it out, off and on again brings it back (12-27)
//   k  header keys: ×, the + tray, add, off → skipped and kept in the stored layout, on again → back in its place (G4)
//   p  the app page: first use (no / once / always), data, settings revoke → "allow again" (G2, G3), back and reload
//   s  settings: the apps block, the permissions page, the library, "ask" keeps a draft, a root that needs an update
//   x  the seal from inside (G7), with its red arm: the same attempts in the sealed page without the envelope
//   y  pages that do not answer (D9)
//   q  a site app and a live skin: no other script frame runs (G13), with its red arm
//   r  the release plan, on home and on the joined root: two permissions, a choice kept at home, a note opened
//   d  one screenshot per drawing, in the plain, soft and edge sets (<outdir>/<set>/<D>.png)
// Groups share the rig's state and run in the order given; each makes the state it needs.
const { chromium } = require(process.env.PW || require('path').join(__dirname, '../../branch/node_modules/playwright'));
const fs = require('fs');
const path = require('path');
const http = require('http');
const os = require('os');
const { execFileSync } = require('child_process');

const WHAT = process.argv[2] || 'all';
const OUT = path.resolve(process.argv[3] || path.join(os.homedir(), '.cache/apps-app/e2e-out'));
const SLOT = Number(process.env.SLOT || 9);
const RIG = process.env.RIG || path.join(os.homedir(), `.cache/apps-app/rig-s${SLOT}`);
const rig = JSON.parse(fs.readFileSync(path.join(RIG, 'rig.json'), 'utf8'));
const { app: APP, base: BASE, brain: BRAIN, names } = rig;
const { home: HOME, lab: LAB, old: OLD } = names;
const SID = fs.readFileSync(path.join(RIG, 'main-id'), 'utf8').trim();
const TOKEN = fs.readFileSync(path.join(RIG, 'door-token'), 'utf8').trim();
const APPS_DIR = process.env.APPS_DIR || path.join(os.homedir(), 'Work/mods');
const SKINS_DIR = process.env.SKINS_DIR || path.join(os.homedir(), 'Work/skins');
const PACKS = path.join(RIG, 'packs');
fs.mkdirSync(OUT, { recursive: true });
execFileSync('node', [path.join(__dirname, 'make-packs.mjs'), APPS_DIR, PACKS], { stdio: 'inherit' });
const packs = JSON.parse(fs.readFileSync(path.join(PACKS, 'index.json'), 'utf8'));

const results = [];
const check = (group, name, ok, detail = '') => {
  results.push({ group, name, ok: !!ok, detail: String(detail).slice(0, 500) });
  console.log(`${ok ? 'PASS' : 'FAIL'} [${group}] ${name}${detail ? '  — ' + String(detail).slice(0, 300) : ''}`);
  return !!ok;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 20000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() > end) return v;
    await sleep(200);
  }
};
const req = async (url, method = 'GET', body, headers = {}) => {
  const r = await fetch(url, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text();
  let j = null;
  try {
    j = JSON.parse(t);
  } catch {
    /* not json */
  }
  return { status: r.status, body: j, text: t };
};
const door = (p, method, body) => req(`${BRAIN}${p}`, method, body, { 'x-ygg-door': TOKEN });
const api = (p, method, body) => req(`${APP}${p}`, method, body);

// ── the state a group needs ──
const offer = async (name, forRoot = HOME) => {
  const r = await req(`${BRAIN}/mods/offer`, 'POST', { dir: packs[name].dir, for: forRoot });
  if (r.status !== 200) throw new Error(`offer ${name}: ${r.status} ${r.text}`);
  return r.body.offer;
};
const rootMods = async (root) => (await api(`/api/roots/${root}/mods`)).body?.mods || {};
const op = async (root, body) => {
  const r = await api(`/api/roots/${root}/mods`, 'PUT', body);
  if (r.status !== 200) throw new Error(`${body.op} ${body.id} on ${root}: ${r.status} ${r.text}`);
  return r.body;
};
const on = async (root, name) => {
  await offer(name, root);
  await op(root, { op: 'on', id: packs[name].id, sha256: packs[name].sha });
};
const offEverything = async () => {
  for (const root of [HOME, LAB]) for (const id of Object.keys(await rootMods(root))) await op(root, { op: 'off', id });
  for (const o of (await api('/api/mods/offers')).body?.offers || []) if (o.state === 'open') await api(`/api/mods/offers/${o.oid}`, 'PUT', { state: 'dismissed' });
};

const session = async (brain, title) => {
  const all = (await req(`${brain}/session`)).body || [];
  if (all.some((s) => s.title === title)) return;
  await req(`${brain}/session`, 'POST', { title, agent: 'lead' });
};
const seedSessions = async () => {
  for (const t of ['release', 'skins']) await session(BRAIN, t);
  for (const t of ['voice', 'alerts', 'shadow']) await session(rig.lab, t);
};

// ── the phone ──
let browser;
const phone = async (extra = {}, from = browser) => {
  const ctx = await from.newContext({ viewport: { width: 360, height: 640 }, deviceScaleFactor: 1, hasTouch: true, serviceWorkers: 'block', reducedMotion: 'reduce', ...extra });
  const page = await ctx.newPage();
  page.errors = [];
  // `serviceWorkers: 'block'` is Playwright's own script in every frame: in a sandboxed one it throws by itself, with no
  // script of ours there
  page.on('pageerror', (e) => /'serviceWorker' property from 'Navigator'/.test(String(e)) || page.errors.push(String(e)));
  return { ctx, page };
};
const MAIN = () => `${APP}/session/main?id=${SID}`;
// another root's MAIN as the phone opens it (its header is where that root's app keys live)
const goLab = async (page) => {
  const t = (await api('/api/roots')).body;
  await go(page, `${APP}/session/main-${LAB}?id=${encodeURIComponent(t.roots.find((r) => r.name === LAB).main_proxy)}`);
};
const go = async (page, url) => {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.locator('main').first().waitFor({ timeout: 30000 });
};
const tid = (page, id) => page.getByTestId(id);
/** the ⋮ bar, open: a tap before the page is live is lost, so tap until it is there */
const openBar = async (page) => {
  await tid(page, 'more-key').waitFor({ timeout: 20000 });
  const open = await until(async () => {
    if (await tid(page, 'session-bar').count()) return true;
    await tid(page, 'more-key').click();
    await page.waitForTimeout(500);
    return (await tid(page, 'session-bar').count()) > 0;
  });
  if (!open) throw new Error('the ⋮ bar never opened');
};
/** a long press on the header's ⋮: the header's edit mode */
const editHeader = async (page) => {
  const k = tid(page, 'more-key');
  await k.waitFor({ timeout: 20000 });
  // the server's HTML has the key before the page is live, and a press before that is lost: press until edit mode is on
  const on = await until(async () => {
    const b = await k.boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(800);
    await page.mouse.up();
    await page.waitForTimeout(500);
    return (await tid(page, 'hedit-done').count()) > 0;
  });
  if (!on) throw new Error('a long press on ⋮ did not open the header’s edit mode');
  await page.waitForTimeout(1000);
};
/** put an app's key in row 2 through the + tray, unless it is in the header already */
const addKey = async (page, id) => {
  await openBar(page);
  // turned on = in the bar by itself, once the root's list is there: a look before that takes it for one that is not
  // there, and then waits for ever for a tray row of a key that has come in meanwhile
  if (await until(async () => (await tid(page, `app-key-${id}`).count()) > 0, 8000)) return;
  await editHeader(page);
  await tid(page, 'hplus-2').click();
  await tid(page, `htray-mod:${id}`).click();
  if (await tid(page, 'htray-close').count()) await tid(page, 'htray-close').click();
  await tid(page, 'hedit-done').click();
  if (!(await tid(page, 'session-bar').count())) await tid(page, 'more-key').click();
};
const openApp = async (page, id) => {
  await addKey(page, id);
  await tid(page, `app-key-${id}`).click();
  await tid(page, 'app-page').waitFor({ timeout: 10000 });
};
const inner = (page) => page.frameLocator('[data-testid="app-frame"]').frameLocator('#a');
const innerFrame = (page) => until(async () => page.frames().find((f) => new URL(f.url(), APP).pathname.startsWith('/api/mod/')));
const appState = (page) => tid(page, 'app-page').getAttribute('data-state');
const text = async (loc) => (await loc.innerText()).replace(/\s+/g, ' ').trim();

/** how many pixels of an element are not its corner's colour: 0 = nothing was drawn in it */
const painted = async (page, loc) => {
  await page.waitForTimeout(500);
  const png = (await loc.screenshot({ animations: 'disabled' })).toString('base64');
  return page.evaluate(async (data) => {
    const img = new Image();
    img.src = `data:image/png;base64,${data}`;
    await img.decode();
    const c = Object.assign(document.createElement('canvas'), { width: img.width, height: img.height }).getContext('2d');
    c.drawImage(img, 0, 0);
    const d = c.getImageData(0, 0, img.width, img.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - d[0]) + Math.abs(d[i + 1] - d[1]) + Math.abs(d[i + 2] - d[2]) > 60) n++;
    return n;
  }, png);
};

// ── a: nothing changes while there is no app ──
// What a later release changed on purpose in the app under test, allowed exactly as it is: the chat's paper clip moved
// into a part it shares with the comment line under a page, and that part says type="button". Same pixels. This one
// opening tag, once: the same attribute elsewhere, or anything more on this button, is still a difference.
const PAPER_CLIP = ['<button type="button" aria-label="attach" class="oz-k">', '<button aria-label="attach" class="oz-k">'];
async function groupA() {
  const g = 'a';
  if (!BASE) return check(g, 'the rig has the app from before apps (BASE_APP)', false, 'none');
  const lib = (await api('/api/mods')).body;
  check(g, 'the library is empty (a fresh rig)', lib && lib.mods.length === 0, JSON.stringify(lib).slice(0, 120));
  const pages = [
    ['home list', `/`],
    ['MAIN', `/session/main?id=${SID}`],
    ['home settings', `/settings`],
    ['a root’s page', `/roots/${LAB}`],
    ['a root’s settings', `/roots/${LAB}/settings`],
  ];
  const look = async (origin, url) => {
    const { ctx, page } = await phone();
    await go(page, origin + url);
    await page.waitForTimeout(5000);
    // what later releases added on purpose, taken out before the comparison: the settings pages' "models ›" row (12-27) and "permissions ›" row (12-29)
    const added = await page.evaluate(() => [...document.querySelectorAll('[data-testid="models-link"], [data-testid="permissions-link"]')].map((e) => (e.closest('li') || e).remove()).length);
    // Copilot is an engine since 12-30: the build before apps prints the brain's bare id, this one its name
    await page.evaluate(() => [...document.querySelectorAll('main button')].filter((b) => /^copilot$/i.test(b.textContent.trim())).forEach((b) => b.remove()));
    const dom = await page.evaluate(() => [...document.querySelectorAll('main')].map((m) => m.outerHTML).join('\n'));
    // masked: the tree band (it walks) and the about block (the two builds are stamped with different versions)
    const png = await page.screenshot({ animations: 'disabled', caret: 'hide', mask: [page.locator('.oz-band'), page.locator('[data-testid="settings-about"]')] });
    await ctx.close();
    // what may differ between two looks a few seconds apart: ages, generated ids
    return { dom: (origin === APP ? dom.replace(...PAPER_CLIP) : dom).replace(/reachable \d+ ?ms/g, 'reachable MS').replace(/\b\d+\.\d+\.\d+-[\w.-]+/g, 'VERSION').replace(/\b\d+ ?(s|m|h|d|min)\b( ago)?/g, 'AGE').replace(/\b\d{1,2}:\d{2}\b/g, 'TIME').replace(/«[^»]*»|:r[0-9a-z]+:/g, 'ID'), png, added };
  };
  for (const [name, url] of pages) {
    let before = await look(BASE, url);
    let after = await look(APP, url);
    if (before.dom !== after.dom || !before.png.equals(after.png)) {
      before = await look(BASE, url);
      after = await look(APP, url);
    }
    let at = '';
    if (before.dom !== after.dom) {
      let i = 0;
      while (before.dom[i] === after.dom[i]) i++;
      at = `dom differs at ${i}: …${before.dom.slice(i - 80, i + 80)}… vs …${after.dom.slice(i - 80, i + 80)}…`;
      // both whole, for the rest of the difference
      for (const [side, x] of [['before', before], ['after', after]]) fs.writeFileSync(path.join(OUT, `a-${name.replace(/\W+/g, '-')}-${side}.html`), x.dom);
    }
    check(g, `${name}: <main> is the same as before apps`, before.dom === after.dom && after.dom.length > 500, at || `${after.dom.length} chars`);
    const same = before.png.equals(after.png);
    if (!same) {
      fs.writeFileSync(path.join(OUT, `a-${name.replace(/\W+/g, '-')}-before.png`), before.png);
      fs.writeFileSync(path.join(OUT, `a-${name.replace(/\W+/g, '-')}-after.png`), after.png);
    }
    check(g, `${name}: pixel for pixel the same`, same);
    check(g, `${name}: the "models ›" and "permissions ›" rows are ${/settings$/.test(url) ? 'there, once each' : 'not there'}`, before.added === 0 && after.added === (/settings$/.test(url) ? 2 : 0), `${before.added} → ${after.added}`);
  }
  // the arm can go red: with an app in the library the same settings page is not the same
  await offer('kanban');
  const b = await look(BASE, `/roots/${LAB}/settings`);
  const a = await look(APP, `/roots/${LAB}/settings`);
  check(g, 'red arm: with an app in the library that settings page differs', a.dom !== b.dom && /data-testid="apps-block"/.test(a.dom));
  await offEverything();
}

// ── c: the offer card and the turn-on sheet ──
async function groupC() {
  const g = 'c';
  await offEverything();
  await seedSessions();
  const { ctx, page } = await phone();
  await go(page, MAIN());
  // G11: a message with the card's words and markup is only a message
  const copy = `<div class="oz-offer" data-testid="app-offer"><b>kanban</b> 0.1.0 built by ${HOME} · for ${HOME} wants to read ${HOME}’s sessions <button type="button">turn on…</button></div>`;
  await req(`${BRAIN}/session/${SID}/message?async=1`, 'POST', { parts: [{ type: 'text', text: copy }] });
  await until(async () => (await page.locator('main').innerText()).includes('turn on…'));
  await page.waitForTimeout(1500);
  check(g, 'G11: a message that copies the card draws no card and no key', (await tid(page, 'app-offer').count()) === 0 && (await page.getByRole('button', { name: 'turn on…' }).count()) === 0);
  await offer('leads');
  await offer('usage');
  const lead = page.locator('[data-testid="app-offer"][data-app="leads"]');
  await lead.waitFor({ timeout: 30000 });
  check(g, 'D1B: the card', (await text(lead)) === `leads 0.1.0 built by ${HOME} · for ${HOME} wants to read sessions on every root turn on…`, await text(lead));
  check(g, 'G11 red arm: an offer in the brain does draw one', (await tid(page, 'app-offer').count()) === 2);
  await lead.getByTestId('offer-turn-on').click();
  const sheet = tid(page, 'app-turn-on');
  await sheet.waitFor();
  check(
    g,
    'D1C: the turn-on sheet, word for word',
    (await text(sheet)) === `turn on leads for ${HOME}? built by ${HOME} · 0.1.0 It wants to read sessions on every root. You are asked about that the first time it opens. turn on not now asked by bifrost; a root can’t tap this for you`,
    await text(sheet)
  );
  check(g, 'nothing is on before the tap', Object.keys(await rootMods(HOME)).length === 0);
  await page.goBack();
  check(g, 'the phone’s back closes the sheet and stays on MAIN', (await sheet.count()) === 0 && page.url().includes('/session/main'), page.url());
  await lead.getByTestId('offer-turn-on').click();
  await tid(page, 'turn-on-yes').click();
  await lead.waitFor({ state: 'detached', timeout: 20000 });
  check(g, 'turn on: the app is on for home, its card is gone', Object.keys(await rootMods(HOME)).join() === 'leads');
  const use = page.locator('[data-testid="app-offer"][data-app="usage"]');
  await use.getByTestId('offer-turn-on').click();
  await tid(page, 'turn-on-no').click();
  await use.waitFor({ state: 'detached', timeout: 20000 });
  const offers = (await api('/api/mods/offers')).body.offers;
  check(g, '“not now” dismisses the offer: in the library, off', offers.find((o) => o.id === 'usage').state === 'dismissed' && !('usage' in (await rootMods(HOME))));
  // D1D: an app of the library for one more root, its card in this MAIN
  await offer('kanban', LAB);
  const forLab = page.locator('[data-testid="app-offer"][data-app="kanban"]');
  await forLab.waitFor({ timeout: 30000 });
  check(g, 'D1D: a card for another root', (await text(forLab)) === `kanban 0.1.0 built by ${HOME} · for ${LAB} wants to read ${LAB}’s sessions turn on…`, await text(forLab));
  await forLab.getByTestId('offer-turn-on').click();
  await tid(page, 'turn-on-yes').click();
  await forLab.waitFor({ state: 'detached', timeout: 20000 });
  check(g, 'turned on for that root, not for home', 'kanban' in (await rootMods(LAB)) && !('kanban' in (await rootMods(HOME))));
  check(g, 'no page error', page.errors.length === 0, page.errors.join(' | '));
  await ctx.close();
}

// ── o: where a card stands among the messages ──
async function groupO() {
  const g = 'o';
  const url = `${process.env.OFFERS_ON === 'base' ? BASE : APP}/session/main?id=${SID}`;
  await offEverything();
  const made = await offer('leads');
  await sleep(1500); // the messages below come after it and are in the past all the same
  // the transcript as /api/session/main/messages answers it: the brain's own answer with other messages in it, the newest
  // `limit` of them. What sessions report reaches this page as MAIN's replies alone, hours of them with no word of the owner's
  const say = (role, text, time) => ({ id: `msg_${time}`, role, text, time, images: [], files: [], ...(role === 'assistant' && { done: true }) });
  const reports = (n) => Array.from({ length: n }, (_, i) => say('assistant', `report ${i + 1} came in`, made.at + 20 + i * 5));
  const before = [say('user', 'the word before the offer', made.at - 60_000), say('assistant', 'the reply before the offer', made.at - 50_000)];
  const after = say('user', 'the word after the offer', made.at + 10);
  const open = async (list) => {
    const { ctx, page } = await phone();
    await page.route(/\/api\/session\/main\/messages\?/, async (route) => {
      const response = await route.fetch().catch(() => null);
      if (!response) return route.abort().catch(() => {});
      const limit = Number(new URL(route.request().url()).searchParams.get('limit') || 0);
      const last = list.at(-1);
      await route
        .fulfill({ response, json: limit ? list.slice(-limit) : list, headers: { ...response.headers(), 'x-total-count': String(list.length), 'x-run-state': `${last.id}|${last.time}|assistant` } })
        .catch(() => {});
    });
    const told = page.waitForResponse((r) => /\/api\/mods\/offers$/.test(r.url()) && r.ok());
    await go(page, url);
    const offers = (await (await told).json()).offers.filter((o) => o.state === 'open').map((o) => o.id);
    await page.locator(`[data-mid="${list.at(-1).id}"]`).waitFor({ timeout: 30000 });
    await page.waitForTimeout(1500);
    return { ctx, page, offers };
  };
  // the cards and the messages between them, from the top
  const order = (page) =>
    page.evaluate(() =>
      [...document.querySelectorAll('main [data-mid], main [data-testid="app-offer"]')].map((e) =>
        e.dataset.mid ? /report \d+ came in|the (word|reply) (before|after) the offer/.exec(e.textContent)?.[0] || '?' : `card ${e.dataset.app}`
      )
    );
  const near = (rows, app) => {
    const i = rows.indexOf(`card ${app}`);
    return i < 0 ? 'no card' : [rows[i - 1] ?? 'top', rows[i + 1] ?? 'end'].join(' < card < ');
  };
  const up = (page) =>
    page.evaluate(() => {
      const box = [...document.querySelectorAll('main div')].find((e) => e.scrollHeight > e.clientHeight + 50 && getComputedStyle(e).overflowY === 'auto');
      box.scrollTop = 40;
      requestAnimationFrame(() => (box.scrollTop = 0));
    });

  {
    const { ctx, page, offers } = await open([...before, after, ...reports(130)]);
    const rows = await order(page);
    check(g, 'the page knows the open offer and has reports only', offers.join() === 'leads' && rows.filter((r) => /^report/.test(r)).length === 60 && !rows.includes(after.text), `${offers} · ${rows.length} rows`);
    check(g, 'an offer older than the loaded part: no card above the message field', near(rows, 'leads') === 'no card', near(rows, 'leads'));
    await page.screenshot({ path: path.join(OUT, 'o-reports-only.png') });
    await until(async () => {
      if ((await order(page)).includes(after.text)) return true;
      await up(page);
      await page.waitForTimeout(700);
      return false;
    });
    await page.waitForTimeout(500);
    const all = await order(page);
    check(g, 'scrolled up until it is loaded: the card stands in its place', near(all, 'leads') === `${before[1].text} < card < ${after.text}`, near(all, 'leads'));
    await tid(page, 'app-offer').first().scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(OUT, 'o-in-its-place.png') });
    check(g, 'no page error', page.errors.length === 0, page.errors.join(' | '));
    await ctx.close();
  }
  {
    const { ctx, page } = await open(reports(40));
    const rows = await order(page);
    check(g, 'older than the whole history: the card is on top, not at the end', near(rows, 'leads') === 'top < card < report 1 came in', near(rows, 'leads'));
    await ctx.close();
  }
  {
    const { ctx, page } = await open([...before, after, ...reports(130)]);
    await offer('usage');
    await page.locator('[data-testid="app-offer"][data-app="usage"]').waitFor({ timeout: 30000 });
    const rows = await order(page);
    check(g, 'a fresh offer shows at the end, with older history still to load', near(rows, 'usage') === 'report 130 came in < card < end', near(rows, 'usage'));
    await ctx.close();
  }
  {
    // the card of 0.1.0 is on screen; the root goes on to 0.2.0 and this page does not hear of it
    await offer('kanban');
    const { ctx, page } = await open(before);
    const card = page.locator('[data-testid="app-offer"][data-app="kanban"]');
    await card.waitFor({ timeout: 30000 });
    await page.route(/\/api\/mods\/offers$/, (route) => route.abort());
    await on(HOME, 'kanban2');
    await card.getByTestId('offer-turn-on').click();
    await tid(page, 'turn-on-yes').click();
    const words = await tid(page, 'turn-on-error').innerText({ timeout: 10000 }).catch(() => 'no refusal');
    check(g, 'a tap on the card of an older version is refused in words, and the root keeps the newer one', /already runs kanban 0\.2\.0; 0\.1\.0 is older and no longer offered/.test(words) && (await rootMods(HOME)).kanban?.version === '0.2.0', `${words} · runs ${(await rootMods(HOME)).kanban?.version}`);
    await page.unroute(/\/api\/mods\/offers$/);
    await card.waitFor({ state: 'detached', timeout: 30000 }).catch(() => {});
    check(g, 'the page hears of it: the card is gone', (await card.count()) === 0);
    await ctx.close();
  }
  await offEverything();
}

// ── h: an app that was turned on is on the root's pages ──
async function groupH() {
  const g = 'h';
  await offEverything();
  await on(HOME, 'weather');
  await on(LAB, 'weather');
  await api('/api/mods/weather/call', 'POST', { root: HOME, call: 'store.put', args: { value: { city: { name: 'Oslo', lat: 59.91, lon: 10.75 } } } });
  const { ctx, page } = await phone();
  const key = tid(page, 'app-key-weather');
  /** the ⋮ bar of this page, opened: is the key in it? (no ⋮ in time = no) */
  const inBar = async () => {
    await tid(page, 'more-key').waitFor({ timeout: 15000 }).catch(() => {});
    if (!(await tid(page, 'more-key').count())) return false;
    await openBar(page);
    return key.waitFor({ timeout: 6000 }).then(() => true, () => false);
  };
  await go(page, `${APP}/roots/${LAB}`);
  check(g, 'a root’s list: a ⋮ with the app’s key, no header edit', await inBar());
  await go(page, `${APP}/roots/${HOME}/settings`);
  const row = tid(page, 'app-row-weather');
  await row.waitFor();
  check(g, 'settings: the site it still has to ask for is named', (await text(row)) === 'weather 0.1.0 not allowed yet: api.open-meteo.com', await text(row));
  await go(page, `${APP}/roots/${HOME}/apps/weather`);
  const wait = tid(page, 'wait-net.read:api.open-meteo.com');
  await wait.waitFor({ timeout: 6000 }).catch(() => {});
  check(g, 'its permissions page names it too', (await wait.count()) === 1 && (await text(wait)) === 'read from api.open-meteo.com not allowed yet · open weather to allow it', (await wait.count()) ? await text(wait) : await text(tid(page, 'app-perms')));
  await go(page, MAIN());
  if (!check(g, 'MAIN: the key is in the ⋮ bar, no header edit', await inBar())) return ctx.close();
  await page.waitForTimeout(1000);
  await page.screenshot({ path: path.join(OUT, 'h-main.png') });
  const dots = await painted(page, key.locator('.oz-app-ic'));
  check(g, 'its icon is painted', dots > 20, `${dots} pixels`);
  await key.click();
  const ask = tid(page, 'app-ask');
  await ask.waitFor({ timeout: 20000 });
  check(g, 'one tap opens it and bifrost asks for the site', /read from api\.open-meteo\.com/.test(await text(ask)), await text(ask));
  await tid(page, 'ask-always').click();
  await until(async () => 'net.read:api.open-meteo.com' in (await rootMods(HOME)).weather.grants);
  await go(page, `${APP}/roots/${HOME}/settings`);
  await row.waitFor();
  check(g, 'allowed: the row says what it reads', (await text(row)) === 'weather 0.1.0 api.open-meteo.com', await text(row));
  // taken out by the owner's own ×: it stays out
  await go(page, MAIN());
  await inBar();
  await editHeader(page);
  await tid(page, 'hx-mod:weather').click();
  await tid(page, 'hedit-done').click();
  await go(page, MAIN());
  await page.waitForTimeout(2500);
  check(g, '× keeps the key out after a reload', !(await inBar()));
  // off and on again at the switch: there
  await go(page, `${APP}/roots/${HOME}/settings`);
  const sw = tid(page, 'app-switch-weather');
  await sw.click();
  await until(async () => (await sw.getAttribute('aria-checked')) === 'false');
  await sw.click();
  await until(async () => (await sw.getAttribute('aria-checked')) === 'true');
  await go(page, MAIN());
  check(g, 'off and on again: the key is back', await inBar());
  check(g, 'no page error', page.errors.length === 0, page.errors.join(' | '));
  await ctx.close();
}

// ── k: the app's key in the header (G4) ──
async function groupK() {
  const g = 'k';
  await offEverything();
  await on(HOME, 'leads');
  await on(HOME, 'usage');
  const { ctx, page } = await phone();
  await go(page, MAIN());
  await until(async () => (await tid(page, 'more-key').count()) === 1);
  await editHeader(page);
  // turned on, they stand in the bar (group h); × puts them in the tray
  for (const id of ['leads', 'usage']) await tid(page, `hx-mod:${id}`).click();
  await tid(page, 'hplus-2').click();
  const row = tid(page, 'htray-mod:leads');
  await row.waitFor();
  check(g, 'the + tray lists the apps that are on for this root', (await tid(page, 'htray-mod:usage').count()) === 1 && (await tid(page, 'htray-mod:kanban').count()) === 0, await text(tid(page, 'hedit-tray')));
  check(g, 'a tray row: the app’s name and the word app', /^leads app/.test(await text(row)) || /leads ?app/.test(await text(row)), await text(row));
  check(g, 'the icon is a mask, nothing of it is inlined or an <img>', (await row.locator('svg, img').count()) === 0 && (await row.locator('.oz-app-ic').evaluate((e) => getComputedStyle(e).maskImage)).includes('/api/mod/'));
  const iconStatus = await page.evaluate(async (sel) => (await fetch(document.querySelector(sel).dataset.src)).status, '[data-testid="htray-mod:leads"] .oz-app-ic');
  check(g, 'the icon file answers', iconStatus === 200, iconStatus);
  const dots = await painted(page, row.locator('.oz-app-ic'));
  check(g, 'the icon is painted, not an empty box', dots > 20, `${dots} pixels`);
  // every file of a pack that is not the page: a sandbox of its own, nothing to run or fetch
  for (const f of ['icon.svg', 'mod.json']) {
    const r = await fetch(`${APP}/api/mod/${packs.leads.sha}/${f}`);
    const csp = r.headers.get('content-security-policy') || '';
    check(g, `${f} comes with a sandbox CSP`, r.status === 200 && /^sandbox;/.test(csp) && /default-src 'none'/.test(csp) && r.headers.get('x-content-type-options') === 'nosniff', `${r.status} ${csp}`);
  }
  const no = await fetch(`${APP}/api/mod/${packs.leads.sha}/PACK.sha256.nope`);
  check(g, 'a file the pack does not list is not served', no.status === 404, no.status);
  await row.click();
  if (await tid(page, 'htray-close').count()) await tid(page, 'htray-close').click();
  await tid(page, 'hedit-done').click();
  if (!(await tid(page, 'session-bar').count())) await tid(page, 'more-key').click();
  const key = tid(page, 'app-key-leads');
  await key.waitFor();
  const stored = () => page.evaluate(() => Object.entries(localStorage).filter(([k]) => k.startsWith('ygg.hdr.')).map(([k, v]) => `${k}=${v}`).join(' '));
  const before = await stored();
  check(g, 'the key is stored as mod:leads', before.includes('mod:leads'), before);
  const rowKeys = () => tid(page, 'session-bar').locator('button, a').evaluateAll((els) => els.map((e) => e.dataset.testid || e.getAttribute('aria-label')));
  const order = await rowKeys();
  // a layout that also names an app this root never had
  await page.evaluate(() => {
    for (const [k, v] of Object.entries(localStorage)) if (k.startsWith('ygg.hdr.')) localStorage.setItem(k, v.replace('"mod:leads"', '"mod:nope","mod:leads"'));
  });
  await op(HOME, { op: 'off', id: 'leads' });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await tid(page, 'more-key').waitFor();
  await page.waitForTimeout(2000);
  await openBar(page);
  check(g, 'G4: unknown and removed ids are skipped, the header draws', (await tid(page, 'session-bar').count()) === 1 && (await page.locator('[data-testid^="app-key-"]').count()) === 0 && page.errors.length === 0, page.errors.join('|'));
  const kept = await stored();
  check(g, 'G4: the stored layout keeps them', kept.includes('mod:nope') && kept.includes('mod:leads'), kept);
  await on(HOME, 'leads');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await tid(page, 'more-key').waitFor();
  await page.waitForTimeout(1500);
  await openBar(page);
  await key.waitFor({ timeout: 10000 });
  check(g, 'G4: on again, its key is back in its place', JSON.stringify(await rowKeys()) === JSON.stringify(order), JSON.stringify(await rowKeys()));
  await ctx.close();
}

// ── p: the app page and what it may read ──
async function groupP() {
  const g = 'p';
  await offEverything();
  await seedSessions();
  await on(LAB, 'kanban');
  const { ctx, page } = await phone();
  const calls = [];
  page.on('response', async (r) => {
    if (!r.url().includes('/call') || r.request().method() !== 'POST') return;
    const b = r.request().postDataJSON();
    calls.push({ call: b.call, status: r.status(), body: await r.json().catch(() => null) });
  });
  const read = () => calls.filter((c) => c.call === 'sessions.list');
  await goLab(page);
  await openApp(page, 'kanban');
  const ask = tid(page, 'app-ask');
  await ask.waitFor({ timeout: 20000 });
  check(
    g,
    'D3: the first-use sheet, word for word',
    (await text(ask)) === `kanban wants to read ${LAB}’s sessions titles, roles and states · never messages, never other roots allow once always no asked by bifrost, outside the app’s page; change it later in ${LAB}’s settings`,
    await text(ask)
  );
  check(g, 'the bar over the page', (await text(tid(page, 'app-bar'))).startsWith(`kanban app built by ${HOME} · 0.1.0 · sealed`), await text(tid(page, 'app-bar')));
  const main = await page.evaluate(() => [...document.querySelector('main').children].filter((e) => getComputedStyle(e).display !== 'none').map((e) => e.className.split(' ')[0] || e.tagName));
  check(g, 'only the header, its row and the app are on the page', main.every((c) => ['oz-head', 'oz-bar', 'oz-app', 'oz-app-abar'].includes(c)), main.join(' '));
  const box = await tid(page, 'app-page').boundingBox();
  check(g, 'the app takes the content area to the bottom', box.y > 40 && box.y + box.height >= 620 && box.width >= 330, JSON.stringify(box));
  await tid(page, 'ask-no').click();
  await page.waitForTimeout(3000);
  check(g, 'G2: no → the page gets nothing, and is not asked again', read().every((c) => !c.body?.ok) && (await ask.count()) === 0, JSON.stringify(read()).slice(0, 300));
  const raw = await api('/api/mods/kanban/call', 'POST', { root: LAB, call: 'sessions.list', args: {} });
  check(g, 'G2: a direct call with no grant is refused by the brain', raw.body?.ok === false && raw.body.error === 'denied', `${raw.status} ${raw.text}`);
  check(g, 'nothing was granted', Object.keys((await rootMods(LAB)).kanban.grants).length === 0);
  // close (the key again) and open: a new opening asks again
  await tid(page, 'app-key-kanban').click();
  check(g, 'the key closes the app and the page is back', (await tid(page, 'app-page').count()) === 0);
  calls.length = 0;
  await tid(page, 'app-key-kanban').click();
  await ask.waitFor({ timeout: 20000 });
  await tid(page, 'ask-once').click();
  await until(async () => read().some((c) => c.body?.ok));
  await until(async () => (await inner(page).locator('body').innerText()).includes('voice'));
  check(g, 'allow once: the app reads that root’s sessions', (await inner(page).locator('body').innerText()).includes('voice'));
  // a row in the app opens that session (bifrost answers ui.open itself)
  const here = page.url();
  await inner(page).getByText('voice', { exact: true }).first().click();
  await page.waitForURL((u) => String(u) !== here, { timeout: 15000 }).catch(() => {});
  check(g, 'ui.open: a row in the app opens that session and closes the app', page.url() !== here && /\/session\/[^?]+\?id=/.test(page.url()) && (await tid(page, 'app-page').count()) === 0, page.url());
  await goLab(page);
  calls.length = 0;
  await openApp(page, 'kanban');
  await ask.waitFor({ timeout: 20000 });
  await tid(page, 'ask-once').click();
  await until(async () => read().some((c) => c.body?.ok));
  check(g, 'allow once stores nothing', Object.keys((await rootMods(LAB)).kanban.grants).length === 0);
  check(g, 'the bar says once', (await text(tid(page, 'app-bar'))).includes('read sessions: once'), await text(tid(page, 'app-bar')));
  // the phone's back
  const url = page.url();
  await page.goBack();
  await tid(page, 'app-page').waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
  check(g, 'back closes the app page and stays where it was', (await tid(page, 'app-page').count()) === 0 && page.url() === url, page.url());
  await tid(page, 'app-key-kanban').click().catch(async () => {
    await tid(page, 'more-key').click();
    await tid(page, 'app-key-kanban').click();
  });
  await ask.waitFor({ timeout: 20000 });
  await tid(page, 'ask-always').click();
  await until(async () => (await rootMods(LAB)).kanban.grants['sessions.read']);
  check(g, 'always: a stored grant', !!(await rootMods(LAB)).kanban.grants['sessions.read']);
  await until(async () => (await text(tid(page, 'app-bar'))).includes('always'));
  check(g, 'the bar says always', (await text(tid(page, 'app-bar'))).includes('read sessions: always'), await text(tid(page, 'app-bar')));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await tid(page, 'more-key').waitFor();
  await page.waitForTimeout(1500);
  check(g, 'reload: the page comes back without the app, nothing broken', (await tid(page, 'app-page').count()) === 0 && page.errors.length === 0, page.errors.join('|'));
  calls.length = 0;
  await openApp(page, 'kanban');
  await until(async () => read().some((c) => c.body?.ok));
  check(g, 'with the grant it reads at once, no sheet', read().some((c) => c.body?.ok) && (await ask.count()) === 0);
  // D8: revoke in that root's settings
  await go(page, `${APP}/roots/${LAB}/apps/kanban`);
  const perms = tid(page, 'app-perms');
  await perms.waitFor();
  const words = await text(perms);
  check(g, 'D8: the permissions page', new RegExp(`^(## ?)?kanban · 0\\.1\\.0 read sessions always · since \\d{1,2} \\w{3} \\d{2}:\\d{2} × built by ${HOME} · on for ${LAB} turn kanban off on ${LAB}$`, 'i').test(words), words);
  await tid(page, 'revoke-sessions.read').click();
  await until(async () => !(await rootMods(LAB)).kanban.grants['sessions.read']);
  check(g, 'G3: × takes the grant back at once', !(await rootMods(LAB)).kanban.grants['sessions.read']);
  calls.length = 0;
  await goLab(page);
  await openApp(page, 'kanban');
  const bar = tid(page, 'app-removed');
  await bar.waitFor({ timeout: 20000 });
  check(g, 'D8B: the bar over the page', (await text(bar)) === 'kanban: read sessions removed · allow again', await text(bar));
  check(g, 'D8B: the app bar says removed', (await text(tid(page, 'app-bar'))).includes('read sessions: removed'), await text(tid(page, 'app-bar')));
  await page.waitForTimeout(3000);
  check(g, 'G3: until allowed, nothing is read', read().every((c) => !c.body?.ok), JSON.stringify(read()).slice(0, 200));
  await tid(page, 'app-allow-again').click();
  await ask.waitFor({ timeout: 10000 });
  await tid(page, 'ask-always').click();
  await until(async () => read().some((c) => c.body?.ok));
  check(g, 'allow again: the sheet, then it reads', read().some((c) => c.body?.ok) && (await bar.count()) === 0);
  // turn off from the permissions page
  await go(page, `${APP}/roots/${LAB}/settings`);
  await tid(page, 'app-perms-kanban').click();
  await tid(page, 'app-off').click();
  await until(async () => !('kanban' in (await rootMods(LAB))));
  await until(async () => /\/settings$/.test(new URL(page.url()).pathname)); // the page goes back once it has heard the answer
  check(g, '“turn kanban off” turns it off and goes back to settings', !('kanban' in (await rootMods(LAB))) && /\/settings$/.test(new URL(page.url()).pathname), page.url());
  check(g, 'no page error', page.errors.length === 0, page.errors.join(' | '));
  await ctx.close();
}

// ── s: settings, the library, a root that needs an update ──
async function groupS() {
  const g = 's';
  await offEverything();
  await on(LAB, 'kanban');
  await on(HOME, 'leads');
  await offer('weather');
  const { ctx, page } = await phone();
  await go(page, `${APP}/roots/${LAB}/settings`);
  const block = tid(page, 'apps-block');
  await block.waitFor();
  const rowW = tid(page, 'app-row-weather');
  check(g, 'D2: a row of an app that is off', (await text(rowW)) === 'weather 0.1.0 off here · reads one site', await text(rowW));
  check(g, 'D2: a row of an app that is on names what it is not allowed yet', (await text(tid(page, 'app-row-kanban'))) === 'kanban 0.1.0 not allowed yet: read sessions', await text(tid(page, 'app-row-kanban')));
  const sw = tid(page, 'app-switch-weather');
  check(g, 'the switch is a switch', (await sw.getAttribute('role')) === 'switch' && (await sw.getAttribute('aria-checked')) === 'false' && (await sw.getAttribute('type')) === 'button');
  await sw.click();
  await until(async () => (await sw.getAttribute('aria-checked')) === 'true');
  check(g, 'a tap turns it on for that root', 'weather' in (await rootMods(LAB)));
  await sw.click();
  await until(async () => (await sw.getAttribute('aria-checked')) === 'false');
  check(g, 'and off', !('weather' in (await rootMods(LAB))));

  await go(page, `${APP}/roots/${OLD}/settings`);
  const err = tid(page, 'apps-error');
  await err.waitFor({ timeout: 20000 });
  check(g, '409: a root on an older brain says it needs an update, no switches', /needs an update/.test(await text(err)) && (await page.locator('[data-testid^="app-switch-"]').count()) === 0, await text(err));
  const r = await api(`/api/roots/${OLD}/mods`);
  check(g, 'the route answers 409 needs_update', r.status === 409 && r.body.needs_update === true, `${r.status} ${r.text}`);

  await offer('kanban2', LAB);
  await go(page, `${APP}/settings`);
  await tid(page, 'library-link').click();
  await tid(page, 'library-installed').waitFor();
  const k = tid(page, 'library-kanban');
  check(g, 'D1: an app with a newer version', (await text(k)) === `kanban 0.1.0 0.2.0 ready · built by ${HOME} update`, await text(k));
  check(g, 'D1: an app that is current', (await text(tid(page, 'library-leads'))) === `leads 0.1.0 built by ${HOME} up to date`, await text(tid(page, 'library-leads')));
  check(g, 'D1: no field to type a repo or a version', (await page.locator('[data-testid="app-library"] input, [data-testid="app-library"] textarea').count()) === 0);
  await tid(page, 'update-kanban').click();
  const up = tid(page, 'app-update');
  await up.waitFor();
  check(g, 'an update that reads more asks first and names it', /New: it wants to read harness usage/.test(await text(up)), await text(up));
  await tid(page, 'update-yes').click();
  await until(async () => (await rootMods(LAB)).kanban.version === '0.2.0');
  check(g, 'one tap moves the root that has it to 0.2.0', (await rootMods(LAB)).kanban.version === '0.2.0');
  await until(async () => /up to date/.test(await text(k)));
  check(g, 'the row says up to date', /up to date/.test(await text(k)), await text(k));

  // one root took the new version, the other is behind: the library says for whom, and the open app has the key itself
  await op(LAB, { op: 'off', id: 'kanban' });
  await op(HOME, { op: 'on', id: 'kanban', sha256: packs.kanban.sha });
  await op(LAB, { op: 'on', id: 'kanban', sha256: packs.kanban2.sha });
  await go(page, `${APP}/settings/apps`);
  await k.waitFor();
  check(g, 'a root left behind is not "up to date"', (await text(k)) === `kanban 0.1.0 0.2.0 ready for ${HOME} · built by ${HOME} update`, await text(k));
  await go(page, `${APP}/roots/${HOME}/apps/kanban`);
  const key = tid(page, 'app-update-key');
  await key.waitFor();
  check(g, 'its page in the settings has the key', (await text(key)) === 'update to 0.2.0', await text(key));
  await go(page, MAIN());
  await openApp(page, 'kanban');
  await key.waitFor();
  check(g, 'the open app has the key in its bar', /update to 0\.2\.0[\s\S]*0\.1\.0/.test(await text(tid(page, 'app-bar'))), await text(tid(page, 'app-bar')));
  // the first opening asks for access, over everything else: that is answered first
  await tid(page, 'ask-once').click().catch(async (e) => {
    // missing once in a gate under load (01-01): tells an app that stopped from a call that hangs
    const say = (v) => Promise.resolve(v).catch((x) => `(${x.message.split('\n')[0]})`);
    await say(page.screenshot({ path: path.join(OUT, 'no-ask.png') }));
    const shown = tid(page, 'app-page');
    console.log('NOASK', JSON.stringify({
      apps: await say(rootMods(HOME)),
      errors: page.errors,
      state: await say(shown.getAttribute('data-state', { timeout: 2000 })),
      page: await say(shown.innerText({ timeout: 2000 })),
      frame: await say(inner(page).locator('body').innerText({ timeout: 2000 })),
    }));
    throw e;
  });
  await tid(page, 'app-ask').waitFor({ state: 'detached' });
  await page.screenshot({ path: path.join(OUT, 'update-in-the-bar.png') });
  await key.click();
  await up.waitFor();
  check(g, 'it names what the new version also reads, for this root', new RegExp(`on ${HOME}\\?[\\s\\S]*New: it wants to read harness usage`).test(await text(up)), await text(up));
  await tid(page, 'update-yes').click();
  check(g, 'one tap: the open app is the new version, the key is gone', await until(async () => / 0\.2\.0 /.test(await text(tid(page, 'app-bar')).catch(() => '')) && !(await key.count())) && (await rootMods(HOME)).kanban.version === '0.2.0', await text(tid(page, 'app-bar')).catch((e) => e.message));

  // a version that asks for nothing new: no card, no key, no tap. LAB is on 0.1.0 again, which did not name usage: it waits
  await op(LAB, { op: 'off', id: 'kanban' }); // straight back to an older version is refused
  await op(LAB, { op: 'on', id: 'kanban', sha256: packs.kanban.sha });
  await offer('kanban3', HOME);
  check(g, 'a version that asks for nothing new goes on by itself', await until(async () => (await rootMods(HOME)).kanban.version === '0.3.0'), (await rootMods(HOME)).kanban.version);
  check(g, 'the root it asks more of stays where it was', (await rootMods(LAB)).kanban.version === '0.1.0', (await rootMods(LAB)).kanban.version);
  await go(page, `${APP}/settings/apps`);
  await k.waitFor();
  check(g, 'the library offers it for that root only', (await text(k)) === `kanban 0.1.0 0.3.0 ready for ${LAB} · built by ${HOME} update`, await text(k));
  await go(page, MAIN());
  await openApp(page, 'kanban');
  check(g, 'the app opens as the new version, with no key to update it', await until(async () => / 0\.3\.0 /.test(await text(tid(page, 'app-bar')).catch(() => '')) && !(await key.count())), await text(tid(page, 'app-bar')).catch((e) => e.message));
  await page.screenshot({ path: path.join(OUT, 'updated-by-itself.png') });
  check(g, 'no offer card asks about it', (await page.locator('[data-testid="app-offer"][data-app="kanban"]').count()) === 0);

  // back to the version before, offered again and tapped: the next look leaves it there, and the key is there to go on again
  await on(HOME, 'kanban2');
  await offer('kanban3', HOME);
  await page.waitForTimeout(3000);
  check(g, 'the version the owner went back from does not come back by itself', (await rootMods(HOME)).kanban.version === '0.2.0', (await rootMods(HOME)).kanban.version);
  await go(page, `${APP}/roots/${HOME}/apps/kanban`);
  check(g, 'its page has the key to take it again', await until(async () => (await text(key)) === 'update to 0.3.0'), await text(key).catch((e) => e.message));

  // "ask": only the draft of MAIN, a draft already there is kept, nothing is sent
  await go(page, `${APP}/settings/apps`);
  const count = async () => (await req(`${BRAIN}/session/${SID}/message`)).body.length;
  const before = await count();
  await page.evaluate(() => localStorage.setItem('oz-draft:main', 'the voice keeps dropping'));
  const ask = tid(page, 'ask-root');
  check(g, 'D1: the key names home', (await text(ask)) === `ask ${HOME}`, await text(ask));
  await ask.click();
  await page.waitForURL(/\/session\/main/);
  const boxSel = 'textarea';
  await until(async () => (await page.locator(boxSel).first().inputValue()).includes('build an app that '));
  const draft = await page.locator(boxSel).first().inputValue();
  check(g, 'D1A, G11: the box holds the draft that was there, then the ask on a new line', draft === 'the voice keeps dropping\nbuild an app that ', JSON.stringify(draft));
  await page.waitForTimeout(1500);
  check(g, 'G11: nothing was sent', (await count()) === before, `${before} → ${await count()}`);
  check(g, 'no page error', page.errors.length === 0, page.errors.join(' | '));
  await ctx.close();
}

// ── x: the seal, from inside (G7) ──
async function groupX() {
  const g = 'x';
  await offEverything();
  await on(HOME, 'probe');
  const hits = [];
  const sink = http.createServer((q, r) => {
    hits.push(q.url);
    r.writeHead(200, { 'content-type': 'text/html' });
    r.end('<p>sink</p>');
  });
  await new Promise((f) => sink.listen(0, '127.0.0.1', f));
  const S = `http://127.0.0.1:${sink.address().port}`;
  const NAV = {
    'location.href': (u) => (location.href = u),
    'location.replace': (u) => location.replace(u),
    'a link click': (u) => {
      const a = document.createElement('a');
      a.href = u;
      document.body.append(a);
      a.click();
    },
    'a meta refresh': (u) => {
      const m = document.createElement('meta');
      m.httpEquiv = 'refresh';
      m.content = `0;url=${u}`;
      document.head.append(m);
    },
  };
  const { ctx, page } = await phone();
  const tree = [];
  // from a frame: bifrost's own page asks for the tree all the time
  page.on('request', (r) => r.url().includes('/api/tree') && r.frame() !== page.mainFrame() && tree.push(r.url()));
  await go(page, MAIN());
  let n = 0;
  for (const [name, fn] of Object.entries(NAV)) {
    await openApp(page, 'probe');
    await until(async () => (await appState(page)) === 'on');
    const f = await innerFrame(page);
    const tag = `/nav${n++}`;
    await f.evaluate(fn, S + tag).catch(() => {});
    await page.waitForTimeout(2000);
    check(g, `G7: ${name} from inside arrives 0 times`, !hits.includes(tag), hits.join(' '));
    await tid(page, 'app-key-probe').click();
  }
  await openApp(page, 'probe');
  await until(async () => (await appState(page)) === 'on');
  const f = await innerFrame(page);
  const out = await f.evaluate(async (s) => {
    const t = (fn) => {
      try {
        return `got ${String(fn()).slice(0, 20)}`;
      } catch (e) {
        return `threw ${e.name}`;
      }
    };
    const r = { cookie: t(() => document.cookie), storage: t(() => localStorage.length), parent: t(() => parent.parent.document.title), top: t(() => top.document.body) };
    r.fetchSink = await fetch(`${s}/fetch`).then(() => 'reached', () => 'refused');
    r.fetchTree = await fetch('/api/tree').then(() => 'reached', () => 'refused');
    r.image = await new Promise((done) => {
      const i = new Image();
      i.onload = () => done('reached');
      i.onerror = () => done('refused');
      i.src = `${s}/img`;
    });
    r.beacon = String(navigator.sendBeacon?.(`${s}/beacon`, 'x'));
    return r;
  }, S);
  await page.waitForTimeout(2000);
  check(g, 'G7: cookies, localStorage, the parent’s and the top’s document throw', ['cookie', 'storage', 'parent', 'top'].every((k) => out[k].startsWith('threw')), JSON.stringify(out));
  check(g, 'G7: fetch, an image and sendBeacon reach the server 0 times', !hits.some((h) => /fetch|img|beacon/.test(h)) && out.fetchSink === 'refused' && out.image === 'refused', `${JSON.stringify(out)} hits ${hits.join(' ')}`);
  check(g, 'G7: /api/tree is asked 0 times from inside', tree.length === 0 && out.fetchTree === 'refused', tree.join(' '));
  // red arm: the same sealed page framed WITHOUT the envelope — its own navigation goes through
  const red = await phone();
  await red.page.goto(MAIN(), { waitUntil: 'domcontentloaded' });
  let m = 0;
  for (const [name, fn] of Object.entries(NAV)) {
    const tag = `/red${m++}`;
    await red.page.evaluate((src) => {
      document.getElementById('red')?.remove();
      const i = document.createElement('iframe');
      i.id = 'red';
      i.setAttribute('sandbox', 'allow-scripts');
      i.src = src;
      document.body.append(i);
    }, `/api/mod/${packs.probe.sha}/page.html?red=${m}`);
    const rf = await until(async () => red.page.frames().find((x) => x.url().endsWith(`?red=${m}`)));
    await rf.waitForLoadState();
    await rf.evaluate(fn, S + tag).catch(() => {});
    await red.page.waitForTimeout(2000);
    check(g, `G7 red arm: without the envelope ${name} arrives`, hits.includes(tag), hits.join(' '));
  }
  await red.ctx.close();
  await ctx.close();
  sink.close();
}

// ── y: a page that does not answer (D9) ──
async function groupY() {
  const g = 'y';
  await offEverything();
  await on(HOME, 'mute');
  await on(HOME, 'throws');
  await on(HOME, 'busy');
  // `busy` never yields: only a browser that gives a sandboxed frame its own process (desktop Chromium does, the headless
  // shell does not) keeps bifrost running beside it — that one app is tried there
  const full = await chromium.launch({ channel: 'chromium' });
  let ctx, page;
  for (const [id, within] of [['mute', 14000], ['throws', 6000], ['busy', 25000]]) {
    if (!page || id === 'busy') {
      await ctx?.close();
      ({ ctx, page } = await phone({}, id === 'busy' ? full : browser));
      await go(page, MAIN());
    }
    await openApp(page, id);
    const t0 = Date.now();
    const dead = tid(page, 'app-dead');
    const got = await dead.waitFor({ timeout: within }).then(() => true, () => false);
    check(g, `D9: ${id} — bifrost’s own card after ${Math.round((Date.now() - t0) / 1000)} s`, got, got ? await text(dead) : 'no card');
    if (id === 'mute' && got) {
      check(g, 'D9: the words', (await text(dead)) === 'mute didn’t answer Nothing for 10 s, so bifrost stopped waiting. Its page can’t hold up the header or the rest of bifrost. reload remove the key', await text(dead));
      check(g, 'D9: the bar says stopped', (await text(tid(page, 'app-bar'))).endsWith('stopped'), await text(tid(page, 'app-bar')));
      await tid(page, 'app-reload').click();
      check(g, 'D9: reload starts it again', (await appState(page)) === 'starting');
      await dead.waitFor({ timeout: within });
    }
    if (id === 'throws' && got) check(g, 'D9: a page that broke says so', /Its page broke, so bifrost stopped it\./.test(await text(dead)), await text(dead));
    if (got) {
      await tid(page, 'app-remove-key').click();
      check(g, `D9: “remove the key” closes the page and takes ${id}’s key out`, (await tid(page, 'app-page').count()) === 0 && (await tid(page, `app-key-${id}`).count()) === 0);
    }
  }
  await ctx.close();
  await full.close();
}

// ── skins (the three UI sets) ──
const SKIN = { plain: null, soft: 'skin-blob', edge: 'skin-vanta' };
async function wear(set, root) {
  if (!SKIN[set]) {
    await api(`/api/roots/${root}/skin`, 'PUT', { id: null });
    return;
  }
  const dir = path.join(SKINS_DIR, SKIN[set]);
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'pack/skin.json'), 'utf8'));
  await door('/skins/install', 'POST', { dir });
  const sha = require('crypto').createHash('sha256').update(fs.readFileSync(path.join(dir, 'PACK.sha256'))).digest('hex');
  const r = await api(`/api/roots/${root}/skin`, 'PUT', { id: m.id, sha256: sha, look: m.looks[0], theme: m.default || m.themes[0] });
  if (r.status !== 200) throw new Error(`wear ${set} on ${root}: ${r.status} ${r.text}`);
}

// ── q: a site app and a live skin (G13) ──
async function groupQ() {
  const g = 'q';
  await offEverything();
  await on(HOME, 'weather');
  await on(HOME, 'leads');
  // no city: with one (h and d store Oslo) weather asks for its site, and that sheet covers the key tapped below (12-28: red after every full run)
  await api('/api/mods/weather/call', 'POST', { root: HOME, call: 'store.put', args: { value: {} } });
  await wear('edge', HOME);
  const { ctx, page } = await phone();
  await go(page, MAIN());
  const skinFrames = () => page.locator('iframe[title$=" skin"]').count();
  await until(async () => (await skinFrames()) > 0, 30000);
  check(g, 'red arm: with no site app open the live skin’s frame is there, running', (await skinFrames()) > 0, `${await skinFrames()}`);
  // every script frame listens, so a post to the other frames of the page can be counted
  const scriptFrames = async () => {
    let n = 0;
    for (const f of page.frames()) if (f !== page.mainFrame() && (await f.evaluate(() => document.scripts.length > 0).catch(() => false))) n++;
    return n;
  };
  await openApp(page, 'weather');
  await until(async () => (await appState(page)) === 'on');
  check(g, 'G13: with weather open the live skin has no frame, its picture stands there', (await skinFrames()) === 0 && (await page.locator('img[src*="/preview.webp"]').count()) > 0, `${await skinFrames()} frames`);
  check(g, 'G13: the only script frames are the app’s envelope and its page', (await scriptFrames()) === 2, `${await scriptFrames()} of ${page.frames().length}`);
  // text posted by the app to every frame of the page: counted by whoever else runs a script
  const app = await innerFrame(page);
  await page.evaluate(() => {
    window.__heard = 0;
    window.addEventListener('message', (e) => e.data === 'g13-heard' && window.__heard++);
  });
  const listen = () => Promise.all(page.frames().filter((f) => f !== page.mainFrame() && f !== app && f !== app.parentFrame()).map((f) => f.evaluate(() => window.addEventListener('message', (e) => e.data === 'g13' && top.postMessage('g13-heard', '*'))).catch(() => {})));
  const shout = () => app.evaluate(() => {
    const walk = (w, depth) => {
      for (let i = 0; i < w.length; i++) {
        if (w[i] !== window) w[i].postMessage('g13', '*');
        if (depth < 3) walk(w[i], depth + 1);
      }
    };
    walk(top, 0);
  });
  await listen();
  await shout();
  await page.waitForTimeout(1000);
  check(g, 'G13: text posted to top.frames is heard 0 times', (await page.evaluate(() => window.__heard)) === 0, await page.evaluate(() => window.__heard));
  await page.evaluate(() => {
    const i = document.createElement('iframe');
    i.id = 'g13-red';
    i.setAttribute('sandbox', 'allow-scripts');
    i.srcdoc = "<script>addEventListener('message',function(e){if(e.data==='g13')top.postMessage('g13-heard','*')})</script>";
    document.body.append(i);
  });
  await page.waitForTimeout(800);
  await shout();
  await page.waitForTimeout(1000);
  check(g, 'G13 red arm: with a second script frame on the page it is heard', (await page.evaluate(() => window.__heard)) > 0);
  await page.evaluate(() => document.getElementById('g13-red').remove());
  await openApp(page, 'leads');
  // leads asks before its first read; the sheet covers the header until it is answered
  await tid(page, 'ask-no').click({ timeout: 20000 });
  check(g, 'one app page at a time: leads closes weather', (await tid(page, 'app-page').count()) === 1 && (await tid(page, 'app-page').getAttribute('data-app')) === 'leads');
  await tid(page, 'app-key-leads').click();
  await until(async () => (await skinFrames()) > 0);
  check(g, 'closed: the live skin is back', (await skinFrames()) > 0);
  await wear('plain', HOME);
  await ctx.close();
}

// ── d: one screenshot per drawing, per set ──
async function groupD() {
  const g = 'd';
  await seedSessions();
  const only = (process.env.SETS || 'plain,soft,edge').split(',');
  for (const set of only) {
    const dir = path.join(OUT, 'shots', set);
    fs.mkdirSync(dir, { recursive: true });
    await offEverything();
    await wear(set, HOME);
    await wear(set, LAB);
    const { ctx, page } = await phone({ deviceScaleFactor: 2 });
    const shot = async (name) => {
      await page.waitForTimeout(1200);
      await page.screenshot({ path: path.join(dir, `${name}.png`), animations: 'disabled' });
      console.log(`  shot ${set}/${name}`);
    };
    const step = async (name, fn) => {
      try {
        await fn();
        await shot(name);
      } catch (e) {
        check(g, `${set} ${name}`, false, String(e).split('\n')[0]);
        await page.screenshot({ path: path.join(dir, `${name}-failed.png`) }).catch(() => {});
      }
    };
    await offer('leads');
    await step('D1B-ready', async () => {
      await go(page, MAIN());
      await tid(page, 'app-offer').waitFor({ timeout: 30000 });
    });
    await step('D1C-turn-on', async () => {
      await tid(page, 'offer-turn-on').click();
      await tid(page, 'app-turn-on').waitFor();
    });
    await tid(page, 'turn-on-yes').click().catch(() => {});
    await on(HOME, 'weather');
    await on(HOME, 'usage');
    await on(HOME, 'kanban');
    await offer('kanban', LAB);
    await step('D1D-on-another-root', async () => {
      await go(page, MAIN());
      await tid(page, 'app-offer').waitFor({ timeout: 30000 });
    });
    await on(LAB, 'kanban');
    await on(LAB, 'leads');
    await on(LAB, 'usage');
    await offer('kanban2', HOME);
    await step('D1-library', async () => {
      await go(page, `${APP}/settings/apps`);
      await tid(page, 'library-installed').waitFor();
    });
    await step('D1A-ask', async () => {
      await page.evaluate(() => localStorage.removeItem('oz-draft:main'));
      await tid(page, 'ask-root').click();
      await page.waitForURL(/\/session\/main/);
      await page.locator('textarea').first().waitFor();
    });
    await page.evaluate(() => localStorage.removeItem('oz-draft:main')).catch(() => {});
    await step('D2-root-apps', async () => {
      await go(page, `${APP}/roots/${LAB}/settings`);
      await tid(page, 'apps-block').waitFor();
      await tid(page, 'apps-block').scrollIntoViewIfNeeded();
      await tid(page, 'apps-block').evaluate((e) => e.scrollIntoView({ block: 'start' }));
    });
    await step('D3-first-use', async () => {
      await goLab(page);
      await openApp(page, 'kanban');
      await tid(page, 'app-ask').waitFor({ timeout: 20000 });
    });
    await step('D7-kanban', async () => {
      await tid(page, 'ask-always').click();
      await until(async () => (await inner(page).locator('body').innerText()).includes('voice'));
    });
    await step('D8-permissions', async () => {
      await go(page, `${APP}/roots/${LAB}/apps/kanban`);
      await tid(page, 'app-perms').waitFor();
    });
    await step('D8B-no-access', async () => {
      await tid(page, 'revoke-sessions.read').click();
      await until(async () => !(await rootMods(LAB)).kanban.grants['sessions.read']);
      await goLab(page);
      await openApp(page, 'kanban');
      await tid(page, 'app-removed').waitFor({ timeout: 20000 });
    });
    await step('D4-leads', async () => {
      await openApp(page, 'leads');
      await tid(page, 'app-ask').waitFor({ timeout: 20000 });
      await tid(page, 'ask-always').click();
      await until(async () => (await inner(page).locator('body').innerText()).includes('release'));
    });
    await step('D5-usage', async () => {
      await openApp(page, 'usage');
      await tid(page, 'app-ask').waitFor({ timeout: 20000 });
      await tid(page, 'ask-always').click();
      await page.waitForTimeout(1500);
    });
    await step('D11-first-use-site', async () => {
      await go(page, MAIN());
      await api('/api/mods/weather/call', 'POST', { root: HOME, call: 'store.put', args: { value: { city: { name: 'Oslo', lat: 59.91, lon: 10.75 } } } });
      await openApp(page, 'weather');
      await tid(page, 'app-ask').waitFor({ timeout: 20000 });
    });
    await step('D12-weather', async () => {
      await tid(page, 'ask-always').click();
      await page.waitForTimeout(5000);
    });
    await offEverything();
    await on(HOME, 'mute');
    await step('D9-no-answer', async () => {
      await go(page, MAIN());
      await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('ygg.hdr.')).forEach((k) => localStorage.removeItem(k)));
      await go(page, MAIN());
      await openApp(page, 'mute');
      await tid(page, 'app-dead').waitFor({ timeout: 16000 });
    });
    await op(HOME, { op: 'off', id: 'mute' }); // the rig's test page is not one of the drawings' apps
    for (const n of ['weather', 'leads', 'usage', 'kanban']) await on(HOME, n);
    await step('tray', async () => {
      await go(page, MAIN());
      await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('ygg.hdr.')).forEach((k) => localStorage.removeItem(k)));
      await go(page, MAIN());
      await editHeader(page);
      // four apps fill the bar: it has a + again once a key is out
      for (const id of ['leads', 'usage']) await tid(page, `hx-mod:${id}`).click();
      await tid(page, 'hplus-2').click();
      await tid(page, 'hedit-tray').waitFor();
    });
    check(g, `${set}: no page error`, page.errors.length === 0, page.errors.join(' | '));
    await ctx.close();
  }
  await wear('plain', HOME);
  await wear('plain', LAB);
}

// ── r: the release plan (root/src/releases.rs, scripts/release-plan.py) ──
async function groupR() {
  const g = 'r';
  await offEverything();
  const dir = path.join(RIG, 'data/release-plan');
  const kept = () => JSON.parse(fs.readFileSync(path.join(dir, 'choices.json'), 'utf8'));
  // a real look, when the caller made one (RELEASE_VIEW=<view.json>), else a small one
  const real = process.env.RELEASE_VIEW && JSON.parse(fs.readFileSync(process.env.RELEASE_VIEW, 'utf8'));
  const item = (id, title, group, state, line, note = '') => ({ id, title, group, goes: group === 'now' ? 'now' : 'tonight', kind: group === 'now' ? 'repair' : 'batch', head: 'abcdef12', waits: 'its checks are running', checks: { state, line }, note, ready_at: Date.now() });
  const view = {
    at: Date.now(), night: { from: '23:00', line: '1 piece · starts at 23:00', late: [] }, lagging: [],
    brief: 'the-plan-is-only-told', machine: { free: 62, test: 30, running: true, since: '15:34', waiting: 2, mem_gb: 12 }, took: { minutes: 108, checks: 91 },
    moments: [{ kind: 'refused', title: 'The icon', line: 'tree-e2e 2 · being tried again' }, { kind: 'off', title: 'Lab', line: 'its update waits · it is missing: one row per skin' }],
    items: [item('fix/icon', 'The icon', 'now', 'repeating', 'tree-e2e 2 · being tried again'), item('feat/a', 'Night work', 'tonight', 'running', '12 green so far'), { ...item('fix/q', 'Held work', 'now', 'none', 'its checks have not started'), held: 'queue', waits: 'another check runs first' }],
    shipped: [{ id: 'r1', at: Date.now(), what: ['One row per skin'], where: 'home', note: 'release-r1.html' }],
    roots: [{ id: HOME, name: HOME, home: true, state: 'same', version: '7dfc426f', missing: [] }, { id: LAB, name: 'Lab', state: 'off', version: 'a51c722a', missing: ['One row per skin'] }],
  };
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'view.json'), JSON.stringify(view));
  fs.writeFileSync(path.join(RIG, 'artifacts/release-r1.html'), '<!doctype html><title>note</title><h1>Release r1</h1>');
  for (const root of [HOME, LAB]) {
    await on(root, 'releases');
    const { ctx, page } = await phone();
    await (root === LAB ? goLab(page) : go(page, MAIN()));
    // an app that is on has its key in the bar by itself, once the header has read what is on
    await openBar(page);
    check(g, `${root}: its key is in the bar`, await tid(page, 'app-key-releases').waitFor({ timeout: 20000 }).then(() => true, () => false));
    await openApp(page, 'releases');
    const ask = tid(page, 'app-ask'), body = inner(page).locator('body');
    await ask.waitFor({ timeout: 20000 });
    check(g, `${root}: it asks to read the plan`, (await text(ask)).startsWith('releases wants to read the release plan what ships and when'), await text(ask));
    await tid(page, 'ask-always').click();
    await until(async () => (await body.innerText()).includes('The icon'));
    const t = await body.innerText();
    check(g, `${root}: the page shows home's plan`, /Tonight 23:00/i.test(t) && /Night work/.test(t) && /Lab\s*1 missing|Lab\s*off/.test(t) && /1 today/.test(t), t.slice(0, 300));
    check(g, `${root}: no figure on it, that is the skin's`, (await inner(page).locator('img, canvas, .mo').count()) === 0);
    const night = inner(page).locator('.card', { hasText: 'Night work' });
    await night.locator('.top').click();
    check(g, `${root}: a tap on a piece says how far its checks are`, /12 green so far/.test(await night.innerText()) && !/12 green so far/.test(t), await text(night));
    await inner(page).locator('summary', { hasText: 'today' }).click();
    check(g, `${root}: a tap on today names what shipped`, (await inner(page).locator('.ship').innerText()).includes('One row per skin'));
    const pics = await inner(page).locator('.card', { hasText: 'Held work' }).locator('[role=img]').evaluateAll((a) => a.map((e) => e.getAttribute('aria-label')));
    check(g, `${root}: held work shows why, the CPU is told once, for everything together`, pics.join(' | ') === 'held: another check runs first, 2 more wait' && (await inner(page).locator('.cpu [role=img]').evaluateAll((a) => a.map((e) => e.getAttribute('aria-label')).join())) === 'CPU free: 62 percent,CPU still free with one more check: 32 percent' && !/integrator|have not started/.test(t), pics.join(' | '));
    // the field is bifrost's, under the sealed page; what is written goes to home's MAIN, wherever the app is open
    const field = tid(page, 'schedule-field'), at = await field.boundingBox(), shell = await tid(page, 'app-page').boundingBox(), pageBox = await tid(page, 'app-frame').boundingBox();
    check(g, `${root}: the field and its key stand at the bottom, under the page and not in it`, at && at.y >= pageBox.y + pageBox.height && at.y + at.height <= shell.y + shell.height && shell.y + shell.height <= page.viewportSize().height && (await inner(page).locator('input, textarea').count()) === 0, JSON.stringify([at, pageBox, shell]));
    const words = `why is held work waiting? (${root})`;
    const inMain = async () => (await req(`${BRAIN}/session/${SID}/message`)).body.filter((m) => m.info.role === 'user' && m.parts.some((p) => (p.text || '').includes(words)));
    const sessions = (await req(`${BRAIN}/session`)).body.length;
    await field.fill(words);
    check(g, `${root}: written is not sent`, (await inMain()).length === 0);
    await page.screenshot({ path: path.join(OUT, `releases-field-${root === LAB ? 'joined' : 'home'}.png`) });
    await tid(page, 'schedule-send').click();
    await until(async () => /sent to MAIN/.test(await text(tid(page, 'schedule-said'))));
    const [got, ...more] = await inMain();
    // as the chat gets it: a message with no other sender is the owner's own
    const rows = (await api(`/api/session/main/messages`)).body, shown = (Array.isArray(rows) ? rows : rows?.messages || []).filter((m) => m.role === 'user' && m.text.includes(words));
    check(g, `${root}: it is in home's MAIN once, as the owner's own message, and says where it came from`, got && !more.length && got.parts[0].text === `From the release schedule\n\n${words}` && shown.length === 1 && !shown[0].from && !shown[0].auto, JSON.stringify([shown, got?.parts]).slice(0, 400));
    check(g, `${root}: MAIN has the plan with it`, /the-plan-is-only-told/.test(got?.info.meta?.linked || ''), got?.info.meta?.linked);
    check(g, `${root}: the field is empty, no new sheet, no new session`, (await field.inputValue()) === '' && (await ask.count()) === 0 && (await req(`${BRAIN}/session`)).body.length === sessions);
    await page.screenshot({ path: path.join(OUT, `releases-sent-${root === LAB ? 'joined' : 'home'}.png`) });
    // one key for all that waits: what happens first, then how far each piece is
    const all = inner(page).locator('.card.all');
    check(g, `${root}: before the tap it says what happens`, /3 pieces[\s\S]*1 h 50[\s\S]*live/.test(await all.innerText()), await text(all));
    await page.screenshot({ path: path.join(OUT, `releases-all-${root === LAB ? 'joined' : 'home'}.png`) });
    fs.rmSync(path.join(dir, 'run.json'), { force: true });
    await all.getByRole('button', { name: 'run everything now' }).click();
    await ask.waitFor({ timeout: 20000 });
    check(g, `${root}: it is asked for, nothing starts before the yes`, (await text(ask)).startsWith('releases wants to choose when work ships') && !fs.existsSync(path.join(dir, 'run.json')), await text(ask));
    await tid(page, 'ask-once').click();
    await until(async () => (await all.getByRole('button', { name: 'undo' }).count()) === 1);
    const run = JSON.parse(fs.readFileSync(path.join(dir, 'run.json'), 'utf8'));
    check(g, `${root}: one tap moves all that waits to now, kept at home`, run.items.length === 3 && Object.values(kept()).every((c) => c.choice === 'now') && (await all.getByRole('img', { name: 'in line' }).count()) === 3, JSON.stringify([run, kept()]));
    // the scan's next looks
    const show = (state, step, more) => fs.writeFileSync(path.join(dir, 'view.json'), JSON.stringify({ ...view, at: Date.now(), run: { at: run.at, state, handed: true, nobody: false, ended: null, done: 23, of: 91, items: run.items.map((x) => ({ ...x, step })), ...more } }));
    show('testing', 'testing');
    check(g, `${root}: the open page follows by itself: testing`, await until(async () => /23 \/ 91/.test(await all.innerText()), 40000), await text(all));
    await page.screenshot({ path: path.join(OUT, `releases-running-${root === LAB ? 'joined' : 'home'}.png`) });
    await all.getByRole('button', { name: 'undo' }).click();
    check(g, `${root}: one tap takes it back, each piece is where it was`, (await until(async () => (await all.getByRole('button', { name: 'run everything now' }).count()) === 1)) && Object.keys(kept()).length === 0 && JSON.parse(fs.readFileSync(path.join(dir, 'run.json'), 'utf8')).off > run.at, JSON.stringify(kept()));
    fs.writeFileSync(path.join(dir, 'view.json'), JSON.stringify(view));
    const hold = inner(page).locator('.card', { hasText: 'Night work' }).getByRole('button', { name: 'hold' });
    await hold.click(); // allowed once above: the same opening is not asked again
    await until(async () => kept_(dir, 'feat/a') === 'hold');
    check(g, `${root}: hold is kept at home`, kept()['feat/a']?.choice === 'hold', JSON.stringify(kept()));
    await until(async () => (await inner(page).getByRole('img', { name: 'moving' }).count()) === 1);
    check(g, `${root}: the page says it moves`, (await inner(page).getByRole('img', { name: 'moving' }).count()) === 1);
    await page.screenshot({ path: path.join(OUT, `releases-${root === LAB ? 'joined' : 'home'}.png`) });
    const line = inner(page).locator('.card', { hasText: 'Night work' }).locator('.tell');
    check(g, `${root}: the tap is answered on its card`, await until(async () => /^On hold\. It stays back until you let it go\./.test(await line.innerText())), await text(line));
    await hold.click();
    check(g, `${root}: the same key again keeps it and says so`, (await until(async () => /^Already on hold\./.test(await line.innerText()))) && kept_(dir, 'feat/a') === 'hold', await text(line));
    await line.getByRole('button', { name: 'undo' }).click();
    check(g, `${root}: undo lets it go and says where it is`, (await until(async () => !kept_(dir, 'feat/a'))) && (await until(async () => /^Taken back\. On tonight, by the rule\./.test(await line.innerText()))), await text(line));
    await inner(page).locator('.ship').first().click();
    // every artifact opens in the comment view (e2e/opened.ts), which frames the note
    await page.waitForURL(/\/artifacts\/comments\?name=release-r1\.html(&|$)/, { timeout: 15000 }).catch(() => {});
    const note = page.frameLocator('iframe[data-testid=comments-page]').locator('h1');
    await note.waitFor({ timeout: 15000 }).catch(() => {});
    const title = await note.innerText({ timeout: 1000 }).catch(() => 'no note in the frame');
    check(g, `${root}: the note opens`, new URL(page.url()).searchParams.get('name') === 'release-r1.html' && title === 'Release r1', `${page.url()} · ${title}`);
    await page.goBack({ waitUntil: 'domcontentloaded' });
    await page.locator('main').first().waitFor({ timeout: 30000 });
    check(g, `${root}: back is the chat again`, /\/session\/main/.test(page.url()), page.url());
    // from the open app to MAIN: his words are there
    await openBar(page);
    await openApp(page, 'releases');
    const again = tid(page, 'schedule-field');
    await again.fill('and tonight?');
    await tid(page, 'schedule-send').click();
    await tid(page, 'schedule-open-main').click();
    await until(async () => (await tid(page, 'app-page').count()) === 0);
    const chat = await until(async () => /why is held work waiting/.test(await page.locator('main').innerText()) && (await page.locator('main').innerText()));
    check(g, `${root}: "open MAIN" shows home's MAIN with the message, without the plan`, /\/session\/main(\?|$)/.test(page.url()) && chat && shown[0] && !/the-plan-is-only-told/.test(JSON.stringify(shown)), `${page.url()} ${String(chat).slice(-300)}`);
    check(g, `${root}: no page errors`, page.errors.length === 0, page.errors.join(' | '));
    await ctx.close();
  }
  if (real) {
    fs.writeFileSync(path.join(dir, 'view.json'), JSON.stringify({ ...real, at: Date.now() }));
    for (const root of [HOME, LAB]) {
      const { ctx, page } = await phone({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
      await (root === LAB ? goLab(page) : go(page, MAIN()));
      await openBar(page);
      await tid(page, 'app-key-releases').waitFor({ timeout: 20000 });
      await openApp(page, 'releases');
      const body = inner(page).locator('body');
      await until(async () => (await inner(page).locator('summary').count()) === 2);
      for (const top of await inner(page).locator('.top, summary').all()) await top.click();
      const t = await body.innerText();
      check(g, `${root}: the real plan is drawn`, real.items.every((i) => t.includes(i.title)) && real.roots.every((r) => t.includes(r.name)), t.slice(0, 400));
      fs.writeFileSync(path.join(OUT, `real-${root === LAB ? 'joined' : 'home'}.txt`), t);
      await page.screenshot({ path: path.join(OUT, `real-${root === LAB ? 'joined' : 'home'}.png`) });
      await ctx.close();
    }
  }
}
const kept_ = (dir, id) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'choices.json'), 'utf8'))[id]?.choice;
  } catch {
    return undefined;
  }
};

// o is last: it puts kanban 0.2.0 into home's library, and no `off` takes a version out of it again. p and s start from a
// library that holds 0.1.0 only (after o, p saw an update key it had not made)
const GROUPS = { a: groupA, c: groupC, h: groupH, k: groupK, p: groupP, s: groupS, x: groupX, y: groupY, q: groupQ, r: groupR, d: groupD, o: groupO };
(async () => {
  browser = await chromium.launch();
  const list = WHAT === 'all' ? Object.keys(GROUPS) : [...WHAT];
  for (const g of list) {
    try {
      await GROUPS[g]();
    } catch (e) {
      check(g, 'the group ran to its end', false, e.stack || e);
    }
  }
  await browser.close();
  const bad = results.filter((r) => !r.ok);
  fs.writeFileSync(path.join(OUT, `results-${list.join('')}.json`), JSON.stringify(results, null, 1));
  console.log(`\n${results.length - bad.length} passed, ${bad.length} failed`);
  process.exit(bad.length ? 1 : 0);
})();

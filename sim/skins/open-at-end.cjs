// A long chat with a figure, opened again and again (rig.sh's app and brain; 320 px, emulated):
//   end   the first-turn hint takes its height in the frame of the opening scroll: the page still opens at the end, the figure is in view
//   up    the reader is up in the chat before the figure has a place: it stands in view there, and the page does not pull them down
//   node open-at-end.cjs [loads per arm]      env: PW APP BRAIN SLOT RIG
const { chromium, devices } = require(process.env.PW || 'playwright');
const SLOT = Number(process.env.SLOT || 0);
const APP = process.env.APP || `http://127.0.0.1:${8300 + 100 * SLOT}`;
const BRAIN = process.env.BRAIN || `http://127.0.0.1:${4300 + 100 * SLOT}`;
const N = Number(process.argv[2] || 8);
const j = async (u, o) => (await fetch(u, { headers: { 'content-type': 'application/json', origin: APP }, ...o })).json();

(async () => {
  const skins = await j(`${BRAIN}/skins`);
  const s = (Array.isArray(skins) ? skins : skins.skins).find((x) => x.id === 'softface');
  if (!s) throw new Error('softface is not in the library: run e2e.cjs x with E2E_X_PART=head first');
  const home = (await j(`${APP}/api/roots`)).home.name;
  await j(`${APP}/api/roots/${home}/skin`, { method: 'PUT', body: JSON.stringify({ id: s.id, sha256: s.sha256, look: s.looks[0], theme: null }) });
  // the chat has to be long: in one that fits the screen the end is always in view and nobody can be up in it
  // main-id and door-token are rig.sh's: without the token and a send key a message counts as a machine's and is not in the transcript
  const ofRig = (f) => require('fs').readFileSync(`${process.env.RIG}/${f}`, 'utf8').trim();
  const sid = ofRig('main-id');
  const headers = { 'content-type': 'application/json', origin: APP, 'x-ygg-door': ofRig('door-token') };
  const RUN = Date.now().toString(36) // the brain takes a key once; a second round needs its own
  for (let i = 0; i < 14; i++) {
    const said = `line ${i} of a long chat, said twice so that it takes its room on a small screen, line ${i} of a long chat`;
    const a = await j(`${BRAIN}/session/${sid}/message`, { method: 'POST', headers, body: JSON.stringify({ meta: { key: `open-at-end-${RUN}-${i}` }, parts: [{ type: 'text', text: `reply b64: ${Buffer.from(said).toString('base64')}` }] }) });
    if (!JSON.stringify(a).includes('of a long chat') || a.info?.meta?.internal) throw new Error(`the rig did not answer line ${i}: ${JSON.stringify(a).slice(0, 200)}`);
  }
  const b = await chromium.launch();
  const arm = async (name) => {
    const c = await b.newContext({ ...devices['Pixel 7'], viewport: { width: 320, height: 640 }, deviceScaleFactor: 1, serviceWorkers: 'block' });
    await c.addInitScript((up) => {
      localStorage.setItem('bifrost-door', 'v2');
      if (!up) return;
      const t0 = performance.now();
      let seen = 0;
      const f = () => {
        const sc = document.querySelector('[data-mid]')?.closest('.overflow-y-auto');
        if (sc) (seen ||= performance.now()), (sc.scrollTop = 120);
        if ((!seen || performance.now() - seen < 600) && performance.now() - t0 < 20000) requestAnimationFrame(f);
      };
      requestAnimationFrame(f);
    }, name === 'up');
    const p = await c.newPage();
    const out = [];
    for (let i = 0; i <= N; i++) {
      await p.goto(`${APP}/session/main`, { waitUntil: 'domcontentloaded' });
      await p.waitForSelector('[data-testid="skin-text-spot"]', { timeout: 30000 }).catch(() => {});
      await p.waitForTimeout(2200);
      out.push(await p.evaluate(() => {
        const r = document.querySelector('[data-testid="skin-text-spot"]')?.getBoundingClientRect();
        const sc = document.querySelector('[data-mid]')?.closest('.overflow-y-auto');
        const v = sc.getBoundingClientRect();
        return { inView: !!r && r.top >= v.top - 1 && r.bottom <= v.bottom + 1, y: r && Math.round(r.top), end: Math.round(sc.scrollHeight - sc.clientHeight - sc.scrollTop), len: sc.scrollHeight, view: sc.clientHeight };
      }));
    }
    await c.close();
    out.shift(); // the first load has no list of its own yet to paint at once
    const short = out.find((o) => o.len < 3 * o.view);
    if (short) return console.log(`FAIL ${name}: the chat is not long, nothing is proven  — ${JSON.stringify(short)}`), false;
    const ok = out.filter((o) => o.inView && (name === 'end' ? o.end <= 4 : o.end > 120));
    const bad = out.find((o) => !ok.includes(o));
    console.log(`${ok.length === out.length ? 'PASS' : 'FAIL'} ${name}: ${ok.length} of ${out.length} loads  — ${JSON.stringify(bad || out[0])}`);
    return ok.length === out.length;
  };
  const r = await Promise.all([arm('end'), arm('up')]);
  await b.close();
  process.exit(r.every(Boolean) ? 0 : 1);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

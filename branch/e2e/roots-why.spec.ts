import { type Page, expect, test } from '@playwright/test';
import fs from 'node:fs';
import { join } from 'node:path';

/**
 * "why slow?" and "why stale?" on the root tiles, at 360 px, on sim/roots-page-e2e.sh (never a live brain). Nothing is
 * mocked at /api/roots: the tree goes brain → app → page, and the rig's stand-in (sim/why-stub.mjs) adds the `why` to
 * the home brain's GET /root while the file says so.
 *   all well      no pill
 *   slow          the pill on that tile only; a tap shows the brain's line, the page stays; well again → gone
 *   stale         the grey pill on that tile; the same
 *   real brain    (WHY_REAL=1) nothing added: home is over its limit and makes a session's job wait, then lab is silent —
 *                 the brain says both itself
 */
const TOKEN = process.env.PW_DEVICE_TOKEN || '';
const SHOTS = process.env.PW_SHOTS || '';
const WHY_FILE = process.env.PW_WHY_FILE || '';
const LIVE = /:(4096|4100|4101|4191|4310|4501|4502|4503|8080|8090|8101|8191|8443|8447)\b/;
test.skip(!TOKEN || !WHY_FILE || LIVE.test(process.env.PW_BASE_URL || ''), 'needs its own rig (sim/roots-page-e2e.sh)');

const SLOW = {
  kind: 'slow',
  line: 'lab\'s "arm simulation" is using 10 of 16 cores, so it now waits behind your work.',
};
const STALE = { kind: 'stale', line: 'No answer for 6 min: the Mac is asleep, switched off or offline.' };

const say = (v: unknown) => fs.writeFileSync(WHY_FILE, JSON.stringify(v));
const staleLab = () => ({ roots: { lab: { why: STALE, reachable: false, seen: Date.now() - 6 * 60_000 } } });

test.afterEach(() => fs.rmSync(WHY_FILE, { force: true }));

async function open(page: Page) {
  const base = new URL(test.info().project.use.baseURL || 'http://127.0.0.1:18620');
  await page.context().addCookies([
    { name: 'bifrost_device', value: TOKEN, domain: base.hostname, path: '/', httpOnly: true },
  ]);
  await page.goto('/roots/');
  await expect(page.getByTestId('root-row')).toHaveCount(2, { timeout: 20_000 });
  await expect(tile(page, 'lab')).toHaveAttribute('data-state', 'on', { timeout: 20_000 });
}
const tile = (page: Page, id: string) => page.locator(`[data-testid="root-row"][data-root="${id}"]`);
const cell = (page: Page, id: string) => page.locator('[data-testid="roots-list"] > li').filter({ has: tile(page, id) });
const pill = (page: Page, id: string) => cell(page, id).getByTestId('root-why');
const line = (page: Page, id: string) => cell(page, id).getByTestId('root-why-line');
const box = async (page: Page, id: string) => (await tile(page, id).boundingBox())!;
const shot = async (page: Page, n: string) => {
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `roots-why-${n}.png`) });
};
/** the next answer comes within one poll (5 s) */
const SOON = { timeout: 10_000 };

test('all well: no pill', async ({ page }) => {
  say({ home: null });
  await open(page);
  await page.waitForResponse((r) => new URL(r.url()).pathname === '/api/roots', SOON);
  await expect(page.getByTestId('root-why')).toHaveCount(0);
  await expect(page.locator('li[data-why]')).toHaveCount(0);
  await shot(page, 'well');
});

test('slow: the pill appears on home by itself, a tap shows the line, and it goes by itself', async ({ page }) => {
  await open(page);
  const square = await box(page, 'home');
  await expect(page.getByTestId('root-why')).toHaveCount(0);
  say({ home: SLOW });
  const p = pill(page, 'home');
  await expect(p).toBeVisible(SOON);
  await expect(p).toHaveText('why slow?');
  await expect(p).toHaveAttribute('data-kind', 'slow');
  await expect(p.locator('span')).toHaveCSS('background-color', 'rgb(217, 119, 6)');
  await expect(tile(page, 'home').getByTestId('root-dot')).toHaveCSS('color', 'rgb(217, 119, 6)');
  await expect(page.getByTestId('root-why')).toHaveCount(1); // lab says nothing
  await expect(page.getByTestId('root-why-line')).toHaveCount(0);

  // on the tile's foot, big enough for a thumb; the tile keeps its square, the neighbour too
  const t = await box(page, 'home');
  const b = (await p.boundingBox())!;
  expect(b.height).toBeGreaterThanOrEqual(44);
  expect(b.y).toBeGreaterThan(t.y + t.height / 2);
  expect(b.y + b.height).toBeLessThanOrEqual(t.y + t.height);
  expect(Math.abs(t.width - square.width)).toBeLessThan(1);
  expect(Math.abs(t.height - t.width)).toBeLessThan(2);
  const lab = await box(page, 'lab');
  expect(Math.abs(lab.height - lab.width)).toBeLessThan(2);
  // nothing of the tile's own words lies under the pill
  const words = (await tile(page, 'home').locator('.oz-r2').boundingBox())!;
  expect(words.y + words.height).toBeLessThanOrEqual(b.y + 1);
  await shot(page, 'slow-closed');

  const url = page.url();
  await p.tap();
  await expect(line(page, 'home')).toHaveText(SLOW.line);
  await expect(p).toHaveAttribute('aria-expanded', 'true');
  const l = (await line(page, 'home').boundingBox())!;
  expect(l.y).toBeGreaterThanOrEqual(t.y + t.height);
  const labOpen = await box(page, 'lab');
  expect(Math.abs(labOpen.height - labOpen.width)).toBeLessThan(2);
  await shot(page, 'slow-open');
  // it stays open over the next answers, and the page has not moved
  await page.waitForResponse((r) => new URL(r.url()).pathname === '/api/roots', SOON);
  await expect(line(page, 'home')).toBeVisible();
  expect(page.url()).toBe(url);
  await p.tap();
  await expect(line(page, 'home')).toHaveCount(0);
  await p.tap();
  await expect(line(page, 'home')).toBeVisible();

  say({ home: null });
  await expect(page.getByTestId('root-why')).toHaveCount(0, SOON);
  await expect(page.getByTestId('root-why-line')).toHaveCount(0);
  await expect(page.locator('li[data-why]')).toHaveCount(0);
  const after = await box(page, 'home');
  expect(Math.abs(after.height - square.height)).toBeLessThan(1);
  await expect(tile(page, 'home').getByTestId('root-dot')).not.toHaveCSS('color', 'rgb(217, 119, 6)');
  expect(page.url()).toBe(url);

  // the next time it comes closed
  say({ home: SLOW });
  await expect(p).toBeVisible(SOON);
  await expect(page.getByTestId('root-why-line')).toHaveCount(0);
});

test('stale: a grey pill on the silent root, a tap shows the line, and it goes by itself', async ({ page }) => {
  await open(page);
  say(staleLab());
  const p = pill(page, 'lab');
  await expect(p).toBeVisible(SOON);
  await expect(p).toHaveText('why stale?');
  await expect(p).toHaveAttribute('data-kind', 'stale');
  await expect(p.locator('span')).toHaveCSS('background-color', 'rgb(107, 114, 128)');
  await expect(tile(page, 'lab')).toHaveAttribute('data-state', 'off');
  await expect(tile(page, 'lab').getByTestId('root-state')).toContainText('last seen');
  await expect(tile(page, 'lab')).toHaveCSS('opacity', '0.5');
  await expect(p).toHaveCSS('opacity', '1'); // the tile fades, its pill does not
  await expect(page.getByTestId('root-why')).toHaveCount(1);
  await shot(page, 'stale-closed');

  const url = page.url();
  await p.tap();
  await expect(line(page, 'lab')).toHaveText(STALE.line);
  expect(page.url()).toBe(url);
  await shot(page, 'stale-open');

  // a hold on the pill is no hold on the tile: nothing asks to remove the root
  const b = (await p.boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(800);
  await page.mouse.up();
  await expect(page.getByTestId('root-confirm')).toHaveCount(0);
  expect(page.url()).toBe(url);

  say({});
  await expect(page.getByTestId('root-why')).toHaveCount(0, SOON);
  await expect(page.getByTestId('root-why-line')).toHaveCount(0);
  await expect(tile(page, 'lab')).toHaveAttribute('data-state', 'on', SOON);
});

test('both at once, and a tile whose reason changes starts closed', async ({ page }) => {
  await open(page);
  say({ home: SLOW, ...staleLab() });
  await expect(page.getByTestId('root-why')).toHaveCount(2, SOON);
  await pill(page, 'home').tap();
  await pill(page, 'lab').tap();
  await expect(page.getByTestId('root-why-line')).toHaveCount(2);
  await shot(page, 'both-open');
  await page.setViewportSize({ width: 1280, height: 800 });
  await shot(page, 'desktop-open');
  await pill(page, 'home').click();
  await pill(page, 'lab').click();
  await shot(page, 'desktop-closed');
  await pill(page, 'home').click();
  say({ home: STALE });
  await expect(pill(page, 'home')).toHaveAttribute('data-kind', 'stale', SOON);
  await expect(page.getByTestId('root-why-line')).toHaveCount(0);
});

const PRESSURE = process.env.PW_WHY_PRESSURE || '';
const LAB_PID = Number(process.env.PW_LAB_PID || 0);
const CORE = process.env.PW_WHY_CORE || '0';
const JOB = process.env.PW_WHY_JOB || '';

test('the real brain: over its limit, then a silent root — the pills come and go with what the brain says', async ({
  page,
  request,
}) => {
  test.skip(!PRESSURE, 'needs a brain with load.rs (WHY_REAL=1)');
  test.setTimeout(240_000);
  const waiting = (pct: number) =>
    fs.writeFileSync(PRESSURE, `some avg10=0.00 avg60=${pct}.00 avg300=0.00 total=0\n`);
  const owner = { 'x-ygg-door': process.env.PW_DOOR_TOKEN || '' };
  const brain = async () => {
    const r = await request.get(`${process.env.PW_HOME_BRAIN}/root`, { headers: owner });
    const d = await r.json();
    return { home: d.why, lab: d.roots.find((x: { name: string }) => x.name === 'lab')?.why };
  };
  const says = async (id: 'home' | 'lab') => {
    await expect(line(page, id)).toBeVisible();
    await expect.poll(async () => (await line(page, id).textContent()) === (await brain())[id]?.line, SOON).toBe(true);
    return line(page, id).textContent();
  };
  // a pill needs a job to speak of: a session of home's whose harness keeps a core busy
  const at = `${process.env.PW_HOME_BRAIN}/session`;
  const session = (await (
    await request.post(at, { headers: owner, data: { title: 'arm simulation', agent: 'build' } })
  ).json()) as { id: string };
  // the turn lasts as long as the loop does: not awaited, ended by the abort below
  fs.rmSync(`${JOB}.job`, { force: true });
  void request
    .post(`${at}/${session.id}/message`, {
      headers: owner,
      data: { parts: [{ type: 'text', text: `BASH-BUSY ${CORE} PIDFILE=${JOB}` }] },
      timeout: 0,
    })
    .catch(() => {});
  try {
    await expect.poll(() => fs.existsSync(`${JOB}.job`), { timeout: 30_000 }).toBe(true);
    await open(page);
    await expect(page.getByTestId('root-why')).toHaveCount(0);

    waiting(90);
    await expect(pill(page, 'home')).toHaveAttribute('data-kind', 'slow', { timeout: 30_000 });
    await expect(page.getByTestId('root-why')).toHaveCount(1); // one machine, one slow pill
    await pill(page, 'home').tap();
    const slow = await says('home');
    expect(slow).toMatch(/^home's "arm simulation" .* so it now waits behind your work\.$/);
    console.log(`the brain says (slow): ${slow}`);
    await shot(page, 'real-slow');
    waiting(0);
    await expect(page.getByTestId('root-why')).toHaveCount(0, { timeout: 30_000 });

    process.kill(LAB_PID, 'SIGSTOP');
    await expect(pill(page, 'lab')).toHaveAttribute('data-kind', 'stale', { timeout: 90_000 });
    await pill(page, 'lab').tap();
    console.log(`the brain says (stale): ${await says('lab')}`);
    await shot(page, 'real-stale');
    process.kill(LAB_PID, 'SIGCONT');
    await expect(page.getByTestId('root-why')).toHaveCount(0, { timeout: 60_000 });
  } finally {
    process.kill(LAB_PID, 'SIGCONT');
    await request.post(`${at}/${session.id}/abort`, { headers: owner });
    await request.delete(`${at}/${session.id}`, { headers: owner });
  }
});

// the two dressed tile sets: home wears a pack of this spec's own (a face for soft, none for edge)
for (const ui of ['soft', 'edge'] as const) {
  test(`slow on a ${ui} tile`, async ({ page }) => {
    const sha = (ui === 'soft' ? 'a' : 'b').repeat(64);
    const id = `why-${ui}`;
    const face = ui === 'soft';
    await page.route('**/api/roots', async (route) => {
      const r = await route.fetch().catch(() => null);
      if (!r?.ok()) return route.abort();
      const t = await r.json();
      await route.fulfill({ json: { ...t, home: { ...t.home, skin: { id, sha256: sha, look: '', theme: '' } } } });
    });
    await page.route(`**/api/skin/${sha}/**`, (route) =>
      route.request().url().endsWith('/skin.json')
        ? route.fulfill({
            json: { id, name: 'Why', version: '1.0.0', kind: face ? 'live' : 'plain', slots: face ? ['home'] : [], looks: [], themes: [], ui },
          })
        : route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><body style="margin:0;background:radial-gradient(circle,#f4a 60%,#fde 62%)"><script>addEventListener('message',e=>{if(e.data&&e.data.kind==='hello')parent.postMessage({ygg:'skin/1',kind:'ready'},'*')});parent.postMessage({ygg:'skin/1',kind:'ready'},'*')</script></body>`,
          })
    );
    say({ home: SLOW });
    await open(page);
    await expect(tile(page, 'home')).toHaveAttribute('data-tile-ui', ui, SOON);
    const p = pill(page, 'home');
    await expect(p).toBeVisible(SOON);
    const t = await box(page, 'home');
    const b = (await p.boundingBox())!;
    expect(b.y + b.height).toBeLessThanOrEqual(t.y + t.height);
    // the square is the least it is; the pill costs it little
    expect(t.height).toBeGreaterThanOrEqual(t.width - 1);
    expect(t.height - t.width).toBeLessThan(24);
    // no word of the tile lies under the pill
    for (const sel of face ? ['.oz-tile-sub', '.oz-chip'] : ['.oz-tile-sub', '.oz-tile-state', '.oz-tile-count']) {
      const w = (await tile(page, 'home').locator(sel).boundingBox())!;
      const apart = w.y + w.height <= b.y + 1 || w.x >= b.x + b.width || w.x + w.width <= b.x;
      expect(apart, `${sel} is clear of the pill`).toBe(true);
    }
    await page.waitForTimeout(500);
    await shot(page, `${ui}-closed`);
    await p.tap();
    await expect(line(page, 'home')).toHaveText(SLOW.line);
    await shot(page, `${ui}-open`);
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });
}

import { readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { type APIRequestContext, type Locator, type Page, expect, test } from '@playwright/test';

/**
 * THE ROOTS SHEET + A COMPUTER'S OWN PAGE (E2 · the whole tree), driven like a person on a phone:
 * home → the roots key → one row per computer with its world swatch & state → tap lab →
 * /roots/lab: the home screen of that computer (11-24: the home header — its name → its
 * settings, roots, artifacts, refresh — no tab strip), same rows as home, bottom MAIN bar →
 * ＋ starts a session ON lab → back home: that session's row carries the [lab] tag + swatch →
 * its settings (/roots/lab/settings): change lab's world (saved on lab, wears it on reload & in
 * its session) → hold lab in roots sheet → "Remove lab?" → Remove → gone (roots.json marks it
 * revoked, the home brain forgets it).
 */
const HOME = process.env.PW_HOME_BRAIN || '';
const LAB = process.env.PW_LAB_BRAIN || '';
const TOKEN = process.env.PW_DEVICE_TOKEN || '';
const MEMBER = process.env.PW_MEMBER_TOKEN || '';
const STATE = process.env.PW_RIG_STATE || '';
const SHOTS = process.env.PW_SHOTS || '';
const TRUNK = process.env.PW_TRUNK_AUTH === '1';
const LIVE = /:(4096|4100|4101|4191|4310|4501|4502|4503|8080|8090|8101|8191|8443|8447)\b/;

test.skip(
  !HOME ||
    !LAB ||
    !TOKEN ||
    !STATE ||
    [HOME, LAB, process.env.PW_BASE_URL || ''].some((u) => LIVE.test(u)),
  'needs its own rig (sim/roots-sheet-e2e.sh) — never a live brain'
);

type Info = { id: string; title: string; card?: { root?: string; kind?: string } };
type RootJ = { name: string; reachable?: boolean; main?: string | null; theme?: string };

const sessionsOf = async (r: APIRequestContext, brain: string): Promise<Info[]> =>
  (await r.get(`${brain}/session`)).json();

async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `p3-roots-${name}.png`) });
}

/** the roots key → the sheet (a tap before the page is live is tried again) */
async function openSheet(page: Page) {
  await expect(async () => {
    await page.getByRole('link', { name: 'roots', exact: true }).tap();
    await expect(page.getByTestId('roots-sheet')).toBeVisible({ timeout: 1500 });
  }).toPass({ timeout: 20_000 });
}

/** a press held past the sheet's 0.5 s, by a finger that does not move */
async function hold(page: Page, el: Locator) {
  const b = await el.boundingBox();
  if (!b) throw new Error('nothing to hold');
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(800);
  await page.mouse.up();
}

/**
 * The roots key (the trunk drawing) is a real link, so a desktop browser offers "Copy link
 * address" and middle-click opens it in a new tab (owner 12-14: it was a script-only button).
 */
// @desktop: the config's `desktop` project (full Chromium, a mouse), not the phone
test.describe('@desktop', () => {

  test('the roots key is a link: href, own context menu, middle-click → new tab, click → roots', async ({
    page,
    context,
  }) => {
    const base = new URL(test.info().project.use.baseURL || 'http://127.0.0.1:18520');
    await context.addCookies([
      { name: 'bifrost_device', value: TOKEN, domain: base.hostname, path: '/', httpOnly: true },
    ]);
    // home's screen and another computer's screen share the header
    for (const path of ['/home', '/roots/lab']) {
      await page.goto(path);
      const key = page.getByRole('link', { name: 'roots', exact: true });
      await expect(key, path).toBeVisible({ timeout: 20_000 });
      await expect(key, path).toHaveAttribute('href', '/roots');
      await expect(key, path).toHaveAttribute('data-testid', 'roots-key');
      // nothing swallows the right-click: the browser's own menu (Copy link address) opens
      expect(
        await key.evaluate((el) =>
          el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
        ),
        path
      ).toBe(true);
    }

    const key = page.getByTestId('roots-key');
    const [tab] = await Promise.all([
      context.waitForEvent('page'),
      key.click({ button: 'middle' }),
    ]);
    await expect(tab).toHaveURL(/\/roots$/);
    await expect(tab.getByTestId('roots-sheet')).toBeVisible({ timeout: 20_000 });
    await tab.close();
    expect(new URL(page.url()).pathname).toBe('/roots/lab');

    // a plain click stays in this tab, without a full load
    await page.evaluate(() => ((window as unknown as { stayed: boolean }).stayed = true));
    await key.click();
    await expect(page.getByTestId('roots-sheet')).toBeVisible({ timeout: 20_000 });
    expect(new URL(page.url()).pathname).toBe('/roots');
    expect(await page.evaluate(() => (window as unknown as { stayed?: boolean }).stayed)).toBe(
      true
    );
  });
});

// R1227-22/23 (the owner's phone, 12-26): a live request read "expired" because the trunk sends `expires_in`, and a
// phone paired by QR (a member device) was offered a button the trunk refuses with "admin only"
test('a computer waiting to join: its time left; only an admin device gets the buttons, another reads how to become one', async ({
  page,
  context,
}) => {
  test.skip(!TRUNK, 'the trunk’s list (RIG_AUTH=trunk)');
  const base = new URL(test.info().project.use.baseURL || 'http://127.0.0.1:18520');
  const soft = expect.configure({ soft: true, timeout: 8000 }); // all of it told in one red run
  // as trunk/src/v1/roots/mod.rs card() writes it
  const card = { id: 'enr_sif01', hostname: 'mac-studio', name: 'sif', os: 'macos', arch: 'arm64', wg_fp: 'AB12CD34' };
  const file = join(STATE, 'roots-pending.json');
  writeFileSync(file, JSON.stringify([{ ...card, status: 'pending', created_at: Date.now(), expires_in: 1700 }]));
  const open = async (token: string) => {
    await context.clearCookies();
    await context.addCookies([
      { name: 'bifrost_device', value: token, domain: base.hostname, path: '/', httpOnly: true },
    ]);
    await page.goto('/roots');
    const row = page.locator('[data-testid="join-row"][data-join="sif"]');
    await expect(row).toBeVisible({ timeout: 20_000 });
    return row;
  };
  try {
    const admin = await open(TOKEN);
    await soft(admin.getByTestId('join-left')).toHaveText(/^2[78]:\d\d$/);
    await soft(admin.getByTestId('join-add')).toBeVisible();
    await soft(admin.getByTestId('join-refuse')).toBeVisible();
    await soft(page.getByTestId('join-needs-admin')).toHaveCount(0);
    await shot(page, 'join-admin');

    const member = await open(MEMBER);
    const how = page.getByTestId('join-needs-admin');
    await soft(how).toContainText(/admin device/);
    await soft(how).toContainText(/sign out.*password.*2FA/);
    await soft(how.getByRole('link')).toHaveAttribute('href', '/account');
    await soft(member.getByTestId('join-left')).toHaveText(/^2[78]:\d\d$/);
    await soft(member.getByTestId('join-add')).toHaveCount(0);
    await soft(member.getByTestId('join-refuse')).toHaveCount(0);
    await shot(page, 'join-member');
  } finally {
    writeFileSync(file, '[]');
  }
});

test('roots sheet → a computer\'s page: its settings, theme saved on lab, sessions, MAIN, hold → remove', async ({
  page,
  context,
  request,
}) => {
  test.setTimeout(180_000);
  const base = new URL(test.info().project.use.baseURL || 'http://127.0.0.1:18520');
  await context.addCookies([
    { name: 'bifrost_device', value: TOKEN, domain: base.hostname, path: '/', httpOnly: true },
  ]);

  await test.step('the rig: home sees lab (its MAIN is up), a session already lives on lab', async () => {
    if (!(await sessionsOf(request, HOME)).some((s) => s.title === '[MAIN]')) {
      expect((await request.post(`${HOME}/session`, { data: { title: '[MAIN]' } })).ok()).toBe(
        true
      );
    }
    if (!(await sessionsOf(request, LAB)).some((s) => s.title === 'lab notes')) {
      expect((await request.post(`${LAB}/session`, { data: { title: 'lab notes' } })).ok()).toBe(
        true
      );
    }
    await expect
      .poll(
        async () => {
          const r = (await (await request.get(`${HOME}/root`)).json()) as { roots?: RootJ[] };
          const lab = r.roots?.find((x) => x.name === 'lab');
          return !!lab?.reachable && !!lab.main;
        },
        { timeout: 60_000, intervals: [1000] }
      )
      .toBe(true);
  });

  await test.step('home → the roots key → home first (home · swatch · on), then lab (swatch · on · linux)', async () => {
    await page.goto('/home');
    await openSheet(page);
    const sheet = page.getByTestId('roots-sheet');
    await expect(sheet).toBeVisible();
    const rows = sheet.getByTestId('root-row');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toHaveAttribute('data-root', 'home');
    await expect(rows.nth(0)).toContainText('home');
    // the world the tree reports: home's own (the app's), lab's if one was picked for it, else home's
    const tree = (await (await page.request.get('/api/roots')).json()) as {
      home?: { theme?: string };
      roots?: { id?: string; name?: string; theme?: string; theme_rev?: number }[];
    };
    const labT = tree.roots?.find((x) => (x.id || x.name) === 'lab');
    // the home row and an unpicked root wear the app's own world, not tree.home.theme
    const appWorld = (await page.locator('html').getAttribute('data-theme')) ?? '';
    expect(appWorld).not.toBe('');
    await expect(rows.nth(0)).toHaveAttribute('data-theme', appWorld);
    const labWorld = labT && (labT.theme_rev ?? 0) > 0 && labT.theme ? labT.theme : appWorld;
    await expect(rows.nth(0).getByTestId('root-swatch')).toHaveCount(0);
    await expect(rows.nth(0).getByTestId('root-state')).toHaveText('on');
    await expect(rows.nth(1)).toHaveAttribute('data-root', 'lab');
    await expect(rows.nth(1)).toHaveAttribute('data-theme', labWorld);
    await expect(rows.nth(1).getByTestId('root-state')).toHaveText('on');
    await expect(rows.nth(1)).toContainText('linux');
    await shot(page, 'sheet');
  });

  await test.step('nothing chosen (no skin on any root): tap a root → ITS MAIN, never its list; back → the roots', async () => {
    const tree = (await (await page.request.get('/api/roots')).json()) as {
      home?: { skin?: unknown };
      roots?: { skin?: unknown }[];
    };
    expect([tree.home, ...(tree.roots ?? [])].some((r) => r?.skin), 'no skin is worn').toBe(false);
    await page.getByTestId('root-row').nth(0).tap();
    await page.waitForURL((u) => u.pathname.startsWith('/session/') || !u.pathname.startsWith('/roots'));
    expect(new URL(page.url()).pathname, "home's tile").toBe('/session/main');
    await expect(page.locator('textarea')).toBeVisible({ timeout: 20_000 });
    await page.getByTestId('sessions-key-header').tap();
    await page.waitForURL((u) => u.pathname === '/home', { timeout: 20_000 });
    await page.goBack();
    await page.waitForURL(/\/session\/main/, { timeout: 20_000 });
    await page.goBack();
    await page.waitForURL(/\/roots\/?$/, { timeout: 20_000 });
    await page.getByTestId('root-row').nth(1).tap();
    await page.waitForURL(/\/session\/main-lab\?id=/, { timeout: 20_000 });
    await expect(page.locator('textarea')).toBeVisible({ timeout: 20_000 });
    await shot(page, 'lab-main');
    await page.goBack();
    await page.waitForURL(/\/roots\/?$/, { timeout: 20_000 }); // one entry: its list was never in between
  });

  await test.step("lab's MAIN → sessions → /roots/lab: the home screen's header, lab's sessions, bottom MAIN bar", async () => {
    await page.getByTestId('root-row').nth(1).tap();
    await page.waitForURL(/\/session\/main-lab\?id=/, { timeout: 20_000 });
    await page.getByTestId('sessions-key-header').tap();
    await page.waitForURL(/\/roots\/lab$/, { timeout: 20_000 });
    // tapped at once, before the tree has answered: the list's MAIN bar still goes BACK to MAIN (no new entry)
    const entries = await page.evaluate(() => history.length);
    await expect(page.getByTestId('root-main').getByRole('button')).toBeEnabled({ timeout: 15_000 });
    await page.getByTestId('root-main').tap();
    await page.waitForURL(/\/session\/main-lab\?id=/, { timeout: 20_000 });
    expect(await page.evaluate(() => history.length), 'back, not a push').toBe(entries);
    await page.getByTestId('sessions-key-header').tap();
    await page.waitForURL(/\/roots\/lab$/, { timeout: 20_000 });
    const view = page.getByTestId('root-view');
    await expect(view).toHaveAttribute('data-root', 'lab');
    // 11-24: its name sits where BIFROST sits, with the home screen's three keys; no tab strip
    await expect(page.getByTestId('home-title')).toHaveText('lab');
    await expect(page.getByTestId('roots-key')).toBeVisible();
    await expect(page.getByTestId('artifacts-key')).toBeVisible();
    await expect(page.getByTestId('refresh-key')).toBeVisible();
    await expect(page.locator('[data-testid^="tab-"], [data-testid="roots-back"]')).toHaveCount(0);
    await expect(page.getByTestId('root-main')).toBeVisible();
    await expect(view.getByTestId('root-sess').filter({ hasText: 'lab notes' })).toBeVisible({
      timeout: 15_000,
    });
    await shot(page, 'lab');
  });

  await test.step('its settings (its name): pick terminus on lab → saved on lab brain + page wears terminus', async () => {
    await page.goto('/roots/lab/settings'); // no title is a link (rev 2.9)
    await page.waitForURL(/\/roots\/lab\/settings$/, { timeout: 20_000 });
    await expect(page.getByTestId('root-skin-block')).toBeVisible();
    await expect(page.getByTestId('roots-state')).toHaveText('on', { timeout: 20_000 });
    await page.locator('[data-testid="skin-theme"][data-skin="yggdrasil"][data-theme-id="terminus"]').tap();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'terminus');
    await expect
      .poll(async () => ((await (await request.get(`${LAB}/root`)).json()) as RootJ).theme, {
        timeout: 10_000,
      })
      .toBe('terminus');
    await shot(page, 'lab-settings');
    await page.goBack(); // no back key: the phone's back
    await page.waitForURL(/\/roots\/lab$/, { timeout: 20_000 });
  });

  await test.step("tap lab's MAIN bar → opens its proxy wearing lab's terminus theme", async () => {
    // the way back was a full page load (settings was opened by its address): the bar is off until the page has heard from lab
    await expect(page.getByTestId('root-main').getByRole('button')).toBeEnabled({ timeout: 15_000 });
    await page.getByTestId('root-main').tap();
    await page.waitForURL(/\/session\/main-lab\?id=/, { timeout: 20_000 });
    const id = new URL(page.url()).searchParams.get('id');
    const proxy = (await sessionsOf(request, HOME)).find((s) => s.id === id);
    expect(proxy?.card?.kind).toBe('root-main');
    expect(proxy?.card?.root).toBe('lab');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'terminus', { timeout: 10_000 });
    await expect(page.getByTestId('session-root-tag')).toHaveCount(0); // the root chip is gone (12-02)
    // its MAIN header carries lab's artifacts key in the row itself, the list button closed
    // (owner 12-03: "the button to access artifacts on MAIN is gone from the header")
    await expect(page.getByTestId('more-key')).toHaveAttribute('aria-expanded', 'false'); // ⋮ closed: the log key is behind it
    await expect(page.getByTestId('head-toggle')).toHaveCount(0);
    await expect(page.getByTestId('head-more')).toHaveCount(0);
    const key = page.locator('header.oz-head').getByTestId('artifacts-key');
    await expect(key).toBeVisible({ timeout: 20_000 });
    await expect(key).toHaveAttribute('href', '/roots/lab/artifacts?from=main-lab');
  });

  const TITLE = `made on lab ${Date.now() % 100000}`;
  await test.step('＋ on /roots/lab → a session there, opened here', async () => {
    await page.goto('/roots/lab');
    await expect(page.getByTestId('root-main')).toBeVisible();
    await page.getByTestId('roots-new').tap();
    await page.getByTestId('roots-new-name').fill(TITLE);
    await page.getByTestId('roots-create').tap();
    await page.waitForURL(/\/session\/[^?]+\?id=/, { timeout: 30_000 });
    await expect
      .poll(async () => (await sessionsOf(request, LAB)).some((s) => s.title === TITLE), {
        timeout: 15_000,
      })
      .toBe(true);
  });

  await test.step('back home: that session carries the [lab] tag + swatch; no MAIN of lab on the list', async () => {
    await page.goto('/home');
    const row = page.locator('.oz-row', { hasText: TITLE });
    await expect(row).toBeVisible({ timeout: 20_000 });
    await expect(row.getByTestId('root-tag')).toHaveText('[lab]');
    await expect(row.getByTestId('root-tag-swatch')).toHaveAttribute('data-theme', 'terminus');
    await expect(page.locator('.oz-row', { hasText: '[MAIN] lab' })).toHaveCount(0);
    await expect(page.getByTestId('root-tag')).toHaveCount(1);
    await shot(page, 'home-tag');
  });

  await test.step('hold lab → "Remove lab?" → Remove → the row is gone', async () => {
    await openSheet(page);
    const lab = page.locator('[data-testid="root-row"][data-root="lab"]');
    await expect(lab).toBeVisible();
    // a hold on home asks nothing: on release it opens home's MAIN, as a tap does
    await hold(page, page.locator('[data-testid="root-row"][data-root="home"]'));
    await expect(page.getByTestId('roots-sheet')).toHaveCount(0, { timeout: 15_000 });
    await expect(page.getByTestId('root-confirm')).toHaveCount(0);
    expect(new URL(page.url()).pathname).toBe('/session/main');
    await openSheet(page);
    await hold(page, lab);
    const ask = page.getByTestId('root-confirm');
    await expect(ask).toBeVisible();
    await expect(ask).toContainText('Remove lab?');
    await shot(page, 'remove');
    await page.getByTestId('root-keep').tap();
    await expect(ask).toHaveCount(0);
    await expect(lab).toBeVisible();
    await hold(page, lab);
    if (TRUNK) {
      const del = page.waitForResponse((r) => r.request().method() === 'DELETE' && r.url().includes('/t/roots/rt_lab'));
      await page.getByTestId('root-remove').tap();
      expect((await del).status()).toBe(200);
      await expect(page.getByTestId('root-confirm')).toHaveCount(0);
      const removed = readFileSync(join(STATE, 'roots-removed.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as { id?: string });
      expect(removed.some((r) => r.id === 'rt_lab')).toBe(true);
    } else {
      await page.getByTestId('root-remove').tap();
      await expect(lab).toHaveCount(0);
      await expect(page.getByTestId('root-row')).toHaveCount(1);
      const rec = JSON.parse(readFileSync(join(STATE, 'roots.json'), 'utf8')).roots.find(
        (r: { id: string }) => r.id === 'lab'
      );
      expect(rec.revoked).toBe(true);
      expect(Date.parse(rec.revoked_at)).toBeGreaterThan(Date.now() - 120_000);
      const after = (await (await request.get(`${HOME}/root`)).json()) as { roots?: RootJ[] };
      expect(after.roots?.some((x) => x.name === 'lab')).toBe(false);
      // a fresh load of the home screen (the bare `/` is the door's address and, walked, forwards to the roots list)
      await page.goto('/home');
      await openSheet(page);
      await expect(page.getByTestId('root-row')).toHaveCount(1);
    }
  });

  await test.step('pending joins show in the roots sheet with code & countdown and can be refused', async () => {
    if (TRUNK) {
      writeFileSync(
        join(STATE, 'roots-pending.json'),
        JSON.stringify([
          {
            id: 'enr_debian01',
            hostname: 'debian-box',
            name: 'debian-box',
            os: 'linux',
            wg_fp: 'AB12CD34',
            status: 'pending',
            expires_in: 240,
          },
        ])
      );
      await page.goto('/home'); // (`/` forwards a walked device to the roots list)
      await openSheet(page);
      const row = page.locator('[data-testid="join-row"][data-join="debian-box"]');
      await expect(row).toBeVisible({ timeout: 15_000 });
      await expect(row.getByTestId('join-left')).toContainText(':');
      await expect(row.getByTestId('join-add')).toBeVisible();
      const refRes = page.waitForResponse(
        (r) => r.request().method() === 'POST' && r.url().includes('/t/roots/enroll/enr_debian01/refuse')
      );
      await row.getByTestId('join-refuse').tap();
      expect((await refRes).status()).toBe(200);
      const removed = readFileSync(join(STATE, 'roots-removed.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as { enroll?: string; refused?: boolean });
      expect(removed.some((r) => r.enroll === 'enr_debian01' && r.refused === true)).toBe(true);
      return;
    }
    const wg = Buffer.alloc(32, 0x55).toString('base64');
    const res = await request.post(`${base.origin}/api/roots/join`, {
      data: { name: 'debian-box', os: 'linux', host: 'debian-box', wg_pub: wg },
    });
    expect(res.status()).toBe(201);
    const j = (await res.json()) as { req: string; secret: string; code: string };
    // renewal keeps the exact same req id
    const res2 = await request.post(`${base.origin}/api/roots/join`, {
      data: { name: 'debian-box', os: 'linux', host: 'debian-box', wg_pub: wg },
    });
    expect(res2.status()).toBe(201);
    const j2 = (await res2.json()) as { req: string; secret: string; code: string };
    expect(j2.req).toBe(j.req);
    expect(j2.code).toBe(j.code);

    const row = page.locator('[data-testid="join-row"][data-join="debian-box"]');
    await expect(row).toBeVisible({ timeout: 15_000 });
    await expect(row.getByTestId('join-code')).toHaveText(j.code);
    await expect(row.getByTestId('join-left')).toContainText(':');
    await expect(row.getByTestId('join-add')).toBeVisible();
    await row.getByTestId('join-refuse').tap();
    await expect(row).toHaveCount(0, { timeout: 10_000 });
    const poll = await request.get(`${base.origin}/api/roots/join/${j2.req}`, {
      headers: { 'x-join-secret': j2.secret },
    });
    expect(poll.status()).toBe(410);
    expect((await poll.json()).status).toBe('refused');
  });
});

test.describe('away', () => {
  test.use({ serviceWorkers: 'block' });

  test('a computer that is away: greyed, "last seen …", its detail page is read-only', async ({
    page,
    context,
  }) => {
    const base = new URL(test.info().project.use.baseURL || 'http://127.0.0.1:18520');
    await context.addCookies([
      { name: 'bifrost_device', value: TOKEN, domain: base.hostname, path: '/', httpOnly: true },
    ]);
    const seen = Date.now() - 5 * 60_000;
    await page.route('**/api/roots', (r) =>
      r.fulfill({
        json: {
          home: { name: 'home', os: 'linux', running: 1, theme: 'aether', main: null },
          roots: [
            {
              id: 'mac-studio',
              name: 'Mac Studio',
              os: 'macos',
              arch: 'arm64',
              cpus: 28,
              reachable: false,
              seen,
              running: 0,
              theme: 'terminus',
              theme_rev: 1, // picked for it: an away computer keeps its picked world
            },
            {
              id: 'old-box',
              name: 'old-box',
              os: 'linux',
              reachable: false,
              seen: null,
              running: 0,
              theme: 'stagnation',
            },
          ],
        },
      })
    );
    await page.route('**/api/roots/mac-studio/sessions', (r) =>
      r.fulfill({
        json: {
          root: 'mac-studio',
          reachable: false,
          main: { id: 'm1', proxy: 'p1', title: '[MAIN]' },
          sessions: [
            { id: 's1', title: 'render the site', agent: 'lead', status: 'done', updated: seen, proxy: 'p2' },
            { id: 's2', title: 'photos import', agent: 'fix', status: 'blocked', updated: seen - 3_600_000 },
          ],
        },
      })
    );
    await page.route('**/api/roots/mac-studio/settings', (r) =>
      r.fulfill({
        json: {
          root: 'mac-studio',
          home: false,
          reachable: false,
          seen,
          theme: 'terminus',
          theme_rev: 1,
          hardware: { os: 'macos', arch: 'arm64', cpus: 28 },
          models: ['glm-5.3'],
          roles: [{ name: 'lead', description: '', harness: 'claude', model: 'opus' }],
          engines: [],
        },
      })
    );
    await page.route('**/api/roots/mac-studio/artifacts', (r) =>
      r.fulfill({ json: { root: 'mac-studio', reachable: false, artifacts: [] } })
    );
    await page.goto('/home');
    await openSheet(page);
    const mac = page.locator('[data-testid="root-row"][data-root="mac-studio"]');
    await expect(mac.getByTestId('root-state')).toHaveText('last seen 5 min ago');
    await expect(mac).toHaveCSS('opacity', '0.5');
    await expect(
      page.locator('[data-testid="root-row"][data-root="old-box"]').getByTestId('root-state')
    ).toHaveText('off');
    await shot(page, 'away');
    await mac.tap();
    await page.waitForURL(/\/roots\/mac-studio$/, { timeout: 15_000 });
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'terminus');
    // when it was last seen: its MAIN bar says so (11-24: the header is the home screen's)
    await expect(page.getByTestId('root-main')).toContainText('last seen 5 min ago');
    await expect(page.getByTestId('root-sess')).toHaveCount(2);
    await expect(page.getByTestId('root-sess').first()).toHaveCSS('opacity', '0.5');
    await expect(page.getByTestId('root-readonly-note')).toBeVisible();
    await expect(page.getByTestId('roots-new')).toBeDisabled();
    await shot(page, 'away-view');
  });
});

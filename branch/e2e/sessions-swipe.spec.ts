import { mkdirSync } from 'fs';
import { type CDPSession, type Locator, type Page, devices, expect, test } from '@playwright/test';
import { OC } from './brain';
import { gotoHome } from './home';

/** The sessions page (12-30): what MAIN suggests to close, the open ones, and the closed ones folded
 *  at the end. A finger swipe left closes, right keeps (a suggested one) or reopens (a closed one);
 *  no buttons; nothing is ever erased. Every check of an act reads the brain, not only the page.
 *  Twin only (e2e/GUARD.md): PW_BASE_URL = an app whose brain is E2E_OC_URL. */
test.use({
  ...devices['Pixel 7'],
  viewport: { width: 360, height: 780 },
  serviceWorkers: 'block',
});
test.describe.configure({ mode: 'default' });

const SHOTS = process.env.E2E_SHOTS || '/tmp/sessions-swipe-shots';
mkdirSync(SHOTS, { recursive: true });
const TAG = `sw${Date.now().toString(36).slice(-5)}`;
type Info = {
  id: string;
  archived?: boolean;
  close_suggested?: { why?: string } | null;
  card?: { headline?: string };
};
const made: string[] = [];

async function brain(path: string, body?: object, method = body ? 'POST' : 'GET') {
  const r = await fetch(`${OC}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, json: await r.json().catch(() => null) };
}
const mk = async (name: string, over: object = {}) => {
  const r = await brain('/session', { title: `${TAG} ${name}`, ...over });
  expect(r.status, JSON.stringify(r.json)).toBeLessThan(300);
  made.push(r.json.id);
  return r.json.id as string;
};
const info = async (id: string) => (await brain(`/session/${id}`)).json as Info;
const suggest = async (id: string, reason = 'done 8 days ago') =>
  expect((await brain(`/session/${id}/suggest-close`, { by: 'MAIN', reason })).status).toBe(200);

const row = (page: Page, name: string) =>
  page.locator('.oz-row').filter({ has: page.locator('.t', { hasText: `${TAG} ${name}` }) });
const suggested = (page: Page) => page.getByTestId('suggested-row');
const closedKey = (page: Page) => page.getByTestId('closed-key');
const closedN = async (page: Page) => {
  if (!(await closedKey(page).count())) return 0;
  const t = await closedKey(page)
    .innerText({ timeout: 2000 })
    .catch(() => '');
  return Number(t.match(/\d+/)?.[0] ?? 0);
};
const toast = (page: Page) => page.locator('.oz-toast');

/** a finger, not a mouse: touch-action and pointercancel only show themselves to one */
async function swipe(page: Page, loc: Locator, dx: number, dy = 0) {
  await loc.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  const b = (await loc.boundingBox())!;
  const cdp: CDPSession = await page.context().newCDPSession(page);
  const x = b.x + b.width / 2;
  const y = b.y + b.height / 2;
  const at = (type: string, i: number) =>
    cdp.send('Input.dispatchTouchEvent', {
      type: type as 'touchMove',
      touchPoints: type === 'touchEnd' ? [] : [{ x: x + (dx * i) / 8, y: y + (dy * i) / 8 }],
    });
  await at('touchStart', 0);
  for (let i = 1; i <= 8; i++) {
    await at('touchMove', i);
    await page.waitForTimeout(16);
  }
  await at('touchEnd', 8);
  await cdp.detach();
}

const open = async (page: Page) => {
  // a new session busts the app's list cache, whatever the brain was told behind its back
  const r = await page.request.post('/api/session', { data: { name: `${TAG} bust` } });
  made.push((await r.json()).id);
  await gotoHome(page);
};

test.afterAll(async () => {
  for (const id of made) await brain(`/session/${id}`, undefined, 'DELETE').catch(() => {});
});

test('left closes a suggested session and keeps everything; undo is as before', async ({
  page,
}) => {
  const lead = await mk('old lead', { agent: 'lead' });
  const kid = await mk('its part', { parentID: lead });
  await suggest(lead);
  await open(page);
  const r = suggested(page).filter({ hasText: `${TAG} old lead` });
  await expect(r.locator('.oz-r2').first()).toHaveText('MAIN done 8 days ago');
  await expect(row(page, 'old lead')).toHaveCount(1); // apart, never twice
  await expect(r.locator('button:not(.oz-row)')).toHaveCount(0); // no keep / close buttons
  const before = (await closedKey(page).count()) ? await closedN(page) : 0;
  await page.screenshot({ path: `${SHOTS}/1-suggested.png` });

  await swipe(page, row(page, 'old lead'), -150);
  await expect(toast(page)).toContainText(`closed “${TAG} old lead”`);
  await expect(row(page, 'old lead')).toHaveCount(0);
  await expect.poll(async () => (await info(lead)).archived).toBe(true);
  expect((await info(kid)).archived).toBe(true);
  await expect.poll(() => closedN(page)).toBe(before + 1);
  await page.screenshot({ path: `${SHOTS}/2-closed.png` });

  await toast(page).getByRole('button', { name: 'undo' }).tap();
  await expect(r).toHaveCount(1); // suggested again, not merely open
  await expect.poll(async () => (await info(lead)).archived).toBe(false);
  const i = await info(lead);
  expect(i.close_suggested?.why).toBe('done 8 days ago');
  expect((await info(kid)).archived).toBe(false);
  await page.reload();
  await expect(r).toHaveCount(1);
});

test('right keeps: the mark goes, the session stays open; undo brings the mark back', async ({
  page,
}) => {
  const id = await mk('keep me');
  await suggest(id);
  await open(page);
  const r = suggested(page).filter({ hasText: `${TAG} keep me` });
  await swipe(page, r.locator('.oz-row'), 150);
  await expect(toast(page)).toContainText(`kept “${TAG} keep me”`);
  await expect(r).toHaveCount(0);
  await expect(row(page, 'keep me')).toHaveCount(1); // among the open ones
  await expect.poll(async () => !!(await info(id)).close_suggested).toBe(false);
  expect((await info(id)).archived ?? false).toBe(false);
  // not suggested again behind the owner's back
  expect((await brain(`/session/${id}/suggest-close`, { reason: 'again' })).status).toBe(409);
  await toast(page).getByRole('button', { name: 'undo' }).tap();
  await expect(r).toHaveCount(1);
  await expect.poll(async () => !!(await info(id)).close_suggested).toBe(true);
});

test('an open session closes too; closed is folded on every visit and reopens from there', async ({
  page,
}) => {
  const id = await mk('plain');
  await open(page);
  await swipe(page, row(page, 'plain'), 150); // nothing to keep: the row does not move, nor open
  await expect(toast(page)).toHaveCount(0);
  await swipe(page, row(page, 'plain'), -150);
  await expect.poll(async () => (await info(id)).archived).toBe(true);
  await page.reload();
  await expect(closedKey(page)).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByTestId('closed-row')).toHaveCount(0);
  await closedKey(page).evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await closedKey(page).tap();
  const c = page.getByTestId('closed-row').filter({ hasText: `${TAG} plain` });
  await expect(c).toHaveCount(1);
  await expect(c.locator('.oz-r2')).toContainText('closed: by you');
  await page.screenshot({ path: `${SHOTS}/3-closed-open.png` });
  const n = await closedN(page);
  await swipe(page, c.locator('.oz-row'), 150);
  await expect(toast(page)).toContainText(`reopened “${TAG} plain”`);
  await expect(c).toHaveCount(0);
  await expect.poll(async () => (await info(id)).archived).toBe(false);
  await expect.poll(() => closedN(page).catch(() => 0)).toBe(n - 1);
  await page.reload();
  await expect(row(page, 'plain')).toHaveCount(1);
});

test('a working session asks first; no leaves it alone', async ({ page }) => {
  const id = await mk('busy');
  await page.route('**/api/session', async (r) => {
    if (r.request().method() !== 'GET') return r.continue();
    try {
      const list = (await (await r.fetch()).json()) as { id: string }[];
      await r.fulfill({ json: list.map((s) => (s.id === id ? { ...s, pending: true } : s)) });
    } catch {
      /* page closed while a background refresh was in flight */
    }
  });
  await open(page);
  await swipe(page, row(page, 'busy'), -150);
  await expect(toast(page)).toContainText('is working. Stop it and close?');
  await page.screenshot({ path: `${SHOTS}/4-working.png` });
  await toast(page).getByRole('button', { name: 'no' }).tap();
  await expect(toast(page)).toHaveCount(0);
  expect((await info(id)).archived ?? false).toBe(false);
  await swipe(page, row(page, 'busy'), -150);
  await toast(page).getByRole('button', { name: 'close' }).tap();
  await expect.poll(async () => (await info(id)).archived).toBe(true);
  await page.unroute('**/api/session');
});

test('a short swipe, a scroll and a tap close nothing; a refused close says so', async ({
  page,
}) => {
  const id = await mk('careful');
  await open(page);
  const r = row(page, 'careful');
  await swipe(page, r, -40);
  await swipe(page, r, -30, -200);
  await expect(toast(page)).toHaveCount(0);
  expect((await info(id)).archived ?? false).toBe(false);
  // the brain says no (or nothing): the row comes back, and the toast says it
  await page.route(`**/api/session/${id}/close`, (x) =>
    x.fulfill({ status: 502, json: { error: 'brain 502' } })
  );
  await swipe(page, r, -150);
  await expect(toast(page)).toContainText('not done');
  await expect(r).toHaveCount(1);
  expect((await info(id)).archived ?? false).toBe(false);
  await page.unroute(`**/api/session/${id}/close`);
  await r.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await r.tap();
  await expect(page).toHaveURL(new RegExp(`id=${id}`));
});

test('an old list on its way does not bring a closed row back', async ({ page }) => {
  const id = await mk('stale');
  await open(page);
  await expect(row(page, 'stale')).toHaveCount(1);
  let held: (() => void) | null = null;
  let seen = 0;
  await page.route('**/api/session', async (r) => {
    if (r.request().method() !== 'GET') return r.continue();
    const res = await r.fetch(); // read BEFORE the close…
    const json = await res.json();
    if (seen++ === 0) await new Promise<void>((go) => (held = go)); // …delivered after it
    await r.fulfill({ json });
  });
  await page.getByRole('button', { name: 'refresh' }).first().click();
  await expect.poll(() => !!held).toBe(true);
  await swipe(page, row(page, 'stale'), -150);
  await expect.poll(async () => (await info(id)).archived).toBe(true);
  held!();
  for (let i = 0; i < 15; i++) {
    expect(await row(page, 'stale').count()).toBe(0);
    await page.waitForTimeout(100);
  }
  expect(seen).toBeGreaterThan(1); // and a fresh one was asked for
});

test('header, footer and "new session" are as they were; nothing wider than the phone', async ({
  page,
}) => {
  await suggest(await mk('a title long enough to run past the edge of a small phone screen'));
  await open(page);
  await expect(page.getByTestId('new-session-key')).toBeVisible();
  await expect(page.getByTestId('terminal-key')).toBeVisible();
  await expect(page.locator('.oz-roots')).toBeVisible();
  // the list starts after the keys: nothing was put between them and the header
  const y = async (sel: string) => (await page.locator(sel).first().boundingBox())!.y;
  expect(await y('.oz-newkey')).toBeLessThan(await y('.oz-sec.ask'));
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
});

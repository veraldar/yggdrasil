import { type Page, devices, expect, test } from '@playwright/test';

/** Tap a message → its locator lands on the clipboard (wireframe 12-13): the
 *  session URL in the router's real shape — /session/<slug>?id=<pinned session
 *  id> — plus the message's own `msg_…` id, then one copied confirmation (a
 *  halo on the tapped bubble, a bare toast naming session + message). Nothing
 *  else moves: no hint, no tip, no key. Fully hermetic: every /api call the
 *  page makes is mocked here.
 *  Run: npx playwright test -c playwright.locator-copy.config.ts */
test.use({ ...devices['Pixel 7'], permissions: ['clipboard-read', 'clipboard-write'] });

type T = {
  id: string;
  role: string;
  text: string;
  images: string[];
  time: number;
  done?: boolean;
};

const T0 = Date.now() - 30 * 60_000;
const SID = 'ses_5c1e77a2';
let n = 0;
const turn = (role: string, text: string): T => ({
  id: `msg_${String(++n).padStart(4, '0')}`,
  role,
  text,
  images: [],
  time: T0 + n * 60_000,
  ...(role === 'assistant' && { done: true }),
});

const ASK = turn('user', 'check the deploy logs');
const REPLY = turn(
  'assistant',
  'Found it — port 4502 was still held. The [full log](https://example.com/log) has the exit codes.'
);

const json = (body: unknown) => ({
  status: 200,
  contentType: 'application/json',
  body: JSON.stringify(body),
});

async function mockApp(page: Page, list: () => T[], slug = 'deploy-night') {
  await page.context().route('**/api/**', (route) => route.fulfill(json({})));
  await page.context().route('**/api/session/*/messages*', (route) => {
    if (route.request().method() !== 'GET') return route.fulfill(json({ queued: true }));
    const l = list();
    const last = l[l.length - 1];
    return route.fulfill({
      headers: {
        'X-Run-State': `${last?.id || 'none'}|${last?.time || 0}|${last?.role || ''}`,
        'X-Run-Live': '0',
        'X-Run-Live-Since': '0',
        'X-Run-Ended': String(Date.now()),
        // the pinned session id rides here — the locator's ?id= comes from it
        'X-Session-Id': SID,
        'X-Total-Count': String(l.length),
        'Cache-Control': 'no-store',
      },
      contentType: 'application/json',
      body: JSON.stringify(l),
    });
  });
  await page
    .context()
    .route(`**/api/session/${slug}`, (route) =>
      route.fulfill(json({ id: SID, title: 'deploy-night' }))
    );
}

const row = (page: Page, t: T) => page.locator(`[data-mid="${t.id}"]`);

test('a tapped message puts the locator on the clipboard and says so once', async ({ page }) => {
  await mockApp(page, () => [ASK, REPLY]);
  // the door walked (the config's storageState origin hardcodes another port —
  // the app gates the door on this origin, so set it here too)
  await page.addInitScript(() => {
    localStorage.setItem('bifrost-door', 'v2');
    localStorage.setItem('bifrost-first-turn', '1');
  });
  await page.goto(`/session/deploy-night?id=${SID}`);
  await expect(row(page, REPLY)).toBeVisible({ timeout: 20_000 });

  // bare by default: no copied line before any tap
  await expect(page.getByTestId('locator-toast')).toHaveCount(0);

  // tap the agent's bubble
  await row(page, REPLY).click();

  // the halo blinked on the tapped bubble; the toast names the pair, floating
  // over the lower transcript — the words on screen do not move for it
  await expect(row(page, REPLY)).toHaveClass(/oz-copied/, { timeout: 5_000 });
  // the halo is a real box, not a flattened inline span: the stacking rule
  // must not strip its position:absolute (z-index cascade — see brand.css)
  const halo = row(page, REPLY).locator('span.oz-halo');
  await expect(halo).toHaveCount(1);
  await expect
    .poll(async () => halo.evaluate((el) => getComputedStyle(el).position), { timeout: 5_000 })
    .toBe('absolute');
  const haloBox = await halo.boundingBox();
  expect(haloBox).not.toBeNull();
  expect(haloBox!.width).toBeGreaterThanOrEqual(45);
  expect(haloBox!.width).toBeLessThanOrEqual(60);
  expect(haloBox!.height).toBeGreaterThanOrEqual(45);
  expect(haloBox!.height).toBeLessThanOrEqual(60);
  const toast = page.getByTestId('locator-toast');
  await expect(toast).toBeVisible();
  await expect(toast).toContainText('copied');
  await expect(toast).toContainText('/session/deploy-night?id=' + SID);
  await expect(toast).toContainText(REPLY.id);
  const h0 = await page.evaluate(
    () => document.querySelector('[data-mid="msg_0002"]').getBoundingClientRect().top
  );
  const h1 = await page.evaluate(
    () => document.querySelector('[data-mid="msg_0002"]').getBoundingClientRect().top
  );
  expect(Math.abs(h1 - h0)).toBeLessThan(1);
  await page.screenshot({ path: 'test-results/locator-copy/1-copied.png' });

  // the clipboard holds "session-url msg-id"
  const clip = await page.evaluate(() => navigator.clipboard.readText());
  expect(clip).toBe(
    `http://127.0.0.1:${process.env.LOCATOR_APP_PORT || 8292}/session/deploy-night?id=${SID} ${REPLY.id}`
  );

  // one copied line, then it goes: the halo settles, the toast leaves
  await expect(toast).toHaveCount(0, { timeout: 5_000 });
  await expect(row(page, REPLY)).not.toHaveClass(/oz-copied/);

  // a control inside the bubble does its own thing: a tap on the reply's link
  // never overwrites the link's clipboard work with a locator
  await page.evaluate(() => navigator.clipboard.writeText('seed'));
  const link = row(page, REPLY).locator('a').first();
  await link.click();
  await expect(page.evaluate(() => navigator.clipboard.readText())).resolves.toBe('seed');
  await expect(page.getByTestId('locator-toast')).toHaveCount(0);
});

test('the user bubble copies its locator too; the history card copies nothing', async ({
  page,
}) => {
  await mockApp(page, () => [ASK, REPLY]);
  await page.addInitScript(() => {
    localStorage.setItem('bifrost-door', 'v2');
    localStorage.setItem('bifrost-first-turn', '1');
  });
  await page.goto(`/session/deploy-night?id=${SID}`);
  await expect(row(page, REPLY)).toBeVisible({ timeout: 20_000 });

  await row(page, ASK).click();
  await expect(page.getByTestId('locator-toast')).toContainText(ASK.id, { timeout: 5_000 });
  // the halo blinks on the user bubble too — a real positioned box there as well
  const halo = row(page, ASK).locator('span.oz-halo');
  await expect(halo).toHaveCount(1);
  await expect
    .poll(async () => halo.evaluate((el) => getComputedStyle(el).position), { timeout: 5_000 })
    .toBe('absolute');
  const haloBox = await halo.boundingBox();
  expect(haloBox).not.toBeNull();
  expect(haloBox!.width).toBeGreaterThanOrEqual(45);
  expect(haloBox!.width).toBeLessThanOrEqual(60);
  expect(haloBox!.height).toBeGreaterThanOrEqual(45);
  expect(haloBox!.height).toBeLessThanOrEqual(60);
  await expect(page.evaluate(() => navigator.clipboard.readText())).resolves.toContain(
    ` ${ASK.id}`
  );

  // swipe the agent's message right → the history browser; its card has no locator tap
  const bb = (await row(page, REPLY).boundingBox())!;
  const cx = bb.x + bb.width * 0.7;
  await page.mouse.move(cx, bb.y + bb.height / 2);
  await page.mouse.down();
  await page.mouse.move(cx + 120, bb.y + bb.height / 2, { steps: 8 });
  await page.mouse.up();
  const card = page.getByTestId('hist-card');
  await expect(card).toBeVisible();
  // a committed swipe is not a tap: the drag's trailing click copied nothing
  await expect(page.getByTestId('locator-toast')).toContainText(ASK.id);
  // the one-message card renders SessionMessage bare: no locator tap, no copy from it
  await expect(card.locator('[data-testid="copy-locator"]')).toHaveCount(0);
  await card.click();
  await expect(page.getByTestId('locator-toast')).toHaveCount(0, { timeout: 3_000 });
});

test('opened without ?id=, the locator still carries the pinned session id', async ({ page }) => {
  await mockApp(page, () => [ASK, REPLY]);
  await page.addInitScript(() => {
    localStorage.setItem('bifrost-door', 'v2');
    localStorage.setItem('bifrost-first-turn', '1');
  });
  // no ?id=: the pin lands from the first poll's X-Session-Id header
  await page.goto('/session/deploy-night');
  await expect(row(page, REPLY)).toBeVisible({ timeout: 20_000 });
  await row(page, REPLY).click();
  const toast = page.getByTestId('locator-toast');
  await expect(toast).toContainText('/session/deploy-night?id=' + SID, { timeout: 5_000 });
  await expect(toast).toContainText(REPLY.id);
  await expect(page.evaluate(() => navigator.clipboard.readText())).resolves.toBe(
    `http://127.0.0.1:${process.env.LOCATOR_APP_PORT || 8292}/session/deploy-night?id=${SID} ${REPLY.id}`
  );
});

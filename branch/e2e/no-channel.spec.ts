import { type Page, expect, test } from '@playwright/test';
import { noChannelDoor } from './fixtures/no-channel-door.mjs';

/**
 * A browser whose pinned channel never opens (12-31), behind a v1 trunk's door: playwright.no-channel.config.ts, the
 * app's real service worker, the browser's real WebRTC, a stand-in brain, never a live one.
 * The worker held every request until the next change of the channel's state (up to 16 s), so the root list took
 * seconds and a tap on another root gave up on its MAIN after 8 s and left its list.
 *   HUBOPEN_APP_URL=<another build>   the same checks against it (the release before the fix must fail 1 and 2).
 */
type Door = Awaited<ReturnType<typeof noChannelDoor>>;
let door: Door;
test.beforeEach(async () => {
  door = await noChannelDoor(process.env.HUBOPEN_APP || '');
});
test.afterEach(async () => {
  await door.close();
});

const offers = () => door.log.filter((r) => r.path === '/offer').length;
const walked = (page: Page) =>
  page.addInitScript(() => {
    localStorage.setItem('bifrost-door', 'v2');
    localStorage.setItem('bifrost-first-turn', '1');
  });
/** the app's worker is in charge and the first try of the channel has failed: the page tries again */
async function noChannel(page: Page) {
  await page.goto(`${door.url}/roots`);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 15_000 });
  await expect.poll(offers, { timeout: 25_000, intervals: [50] }).toBeGreaterThanOrEqual(2);
}

test('1 · the root list asks for its tree at once on the next load', async ({ page }) => {
  await walked(page);
  await noChannel(page);
  await page.goto('about:blank'); // the first page is gone, its own requests with it
  await page.waitForTimeout(500);
  const seen = door.log.length;
  await page.goto(`${door.url}/roots`);
  const mine = (path: string) => door.log.slice(seen).find((r) => r.path === path);
  await expect.poll(() => !!mine('/api/roots'), { timeout: 25_000, intervals: [50] }).toBe(true);
  const ms = mine('/api/roots')!.at - mine('/roots')!.at;
  // not before the box showed its key: that much of the wait stays
  expect(mine('/api/roots')!.at).toBeGreaterThanOrEqual(mine('/offer')!.at);
  console.log(`   /api/roots left the browser ${ms} ms after the load began`);
  expect(ms).toBeLessThan(4_000);
});

test('2 · a tap on another root opens its MAIN, not its list', async ({ page }) => {
  await walked(page);
  await noChannel(page);
  const row = page.locator('[data-testid="root-row"][data-root="hub"]');
  await expect(row).toBeVisible({ timeout: 25_000 });
  // right after a try began: the longest the old worker held a request
  const n = offers();
  await expect.poll(offers, { timeout: 25_000, intervals: [50] }).toBeGreaterThan(n);
  const t0 = Date.now();
  await row.click();
  await page.waitForURL((u) => u.pathname.startsWith('/session/'), { timeout: 12_000 }).catch(() => {});
  console.log(`   ${Date.now() - t0} ms after the tap: ${new URL(page.url()).pathname}`);
  expect(new URL(page.url()).pathname).toBe('/session/main-hub');
  expect(new URL(page.url()).searchParams.get('id')).toBe('ses_hubproxy');
});

test('the label says which road the requests take: the trunk\'s TLS once the worker sends them there', async ({ page, browser }) => {
  const label = (p: Page) => p.getByTestId('pin-state');
  await walked(page);
  await noChannel(page);
  await expect(label(page)).toHaveText("no channel yet — via the trunk's TLS");
  const ping = (p: Page) => p.evaluate(async () => (await fetch('/api/roots')).status);
  expect(await ping(page)).toBe(200);
  // no worker: the page answers its own requests with 503 between two tries, and keeps the old words
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  const bare = await ctx.newPage();
  await walked(bare);
  await bare.goto(`${door.url}/roots`);
  await expect(label(bare)).toHaveText('reconnecting — nothing sent meanwhile', { timeout: 25_000 });
  await ctx.close();
});

test('3 · a browser that never walked the door opens /roots/hub and stays there', async ({ page }) => {
  await page.goto(`${door.url}/roots/hub`);
  await page.waitForTimeout(3_000);
  expect(new URL(page.url()).pathname).toBe('/roots/hub');
  await expect(page.getByTestId('tree-first')).toHaveCount(0);
});

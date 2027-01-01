import { readFileSync } from 'fs';
import http from 'http';
import type { AddressInfo } from 'net';
import { join } from 'path';
import { type Page, expect, test } from '@playwright/test';

/**
 * R1231-49 · The trunk's "computer offline" page comes back by itself. The page, its script and its styles are
 * the files the trunk embeds (frontend/trunk/), under the very policy it sends (`CSP_SHELL`, read from its
 * source); a small server stands in for the trunk and its link to the computer. It needs no app and no brain.
 * What the real trunk sends is pinned by `trunk/src/v1/roots/tests.rs`.
 */
const TRUNK = join(__dirname, '..', '..', 'frontend', 'trunk');
const read = (...p: string[]) => readFileSync(join(TRUNK, ...p), 'utf8');
const CSP = readFileSync(join(__dirname, '..', '..', 'trunk', 'src', 'v1', 'http.rs'), 'utf8').match(/CSP_SHELL: &str = "([^"]+)"/)![1];

const LOST = `<!doctype html><html lang="en" data-theme="utopia"><head><meta charset="utf-8"><title>BIFROST · computer offline</title>
<link rel="stylesheet" href="/t/s/tokens.css"><link rel="stylesheet" href="/t/s/brand.css"><link rel="stylesheet" href="/t/s/shell.css">
<script src="/t/s/shell.js" defer></script></head>
<body class="oz" data-page="lost"><main>${read('lost.html').replace('{{WHY}}', 'it stopped answering').replace('{{ROOT}}', 'rt_mine')}</main></body></html>`;

/** `down`: the computer is away · `up`: it answers · `flaky`: it answers the question, and the page is lost again
 *  · `stale`: the sign-in's short token ran out while the page waited */
let mode: 'down' | 'up' | 'flaky' | 'stale' = 'down';
let asks: string[] = [];
let loads: number[] = [];
let renewals = 0;
/** the page's own computer, as the trunk lists it: linked, away, or taken off the trunk */
let mine: 'linked' | 'away' | 'removed' = 'linked';
let server: http.Server;
let base = '';

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const path = req.url!.split('?')[0];
    const send = (status: number, type: string, body: string, csp = CSP) => {
      res.writeHead(status, { 'content-type': type, 'content-security-policy': csp, 'cache-control': 'no-store' });
      res.end(req.method === 'HEAD' ? undefined : body);
    };
    if (path.startsWith('/t/s/')) {
      const name = path.slice(5);
      return send(200, name.endsWith('.js') ? 'text/javascript' : name.endsWith('.css') ? 'text/css' : 'font/otf', read(name));
    }
    if (path === '/t/auth/refresh') {
      renewals++;
      mode = 'down';
      return send(200, 'application/json', '{}');
    }
    if (path === '/t/me/roots') {
      const own = mine === 'removed' ? [] : [{ id: 'rt_mine', online: mine === 'linked' }];
      return send(200, 'application/json', JSON.stringify([...own, { id: 'rt_other', online: true }]));
    }
    if (path === '/framed') return send(200, 'text/html', '<!doctype html><iframe src="/some/page"></iframe>', "default-src 'self'");
    if (path === '/favicon.ico') return send(404, 'text/plain', '');
    if (req.method === 'HEAD' && path === '/') {
      asks.push(req.headers.accept || '');
      return send(mode === 'down' ? 503 : mode === 'stale' ? 401 : 200, 'application/json', '');
    }
    loads.push(Date.now());
    if (mode === 'up') return send(200, 'text/html', '<!doctype html><p id="app">the app</p>');
    return send(502, 'text/html', LOST);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
test.afterAll(() => {
  server.closeAllConnections();
  server.close();
});
test.beforeEach(() => {
  mode = 'down';
  asks = [];
  loads = [];
  renewals = 0;
  mine = 'linked';
});

const ADDRESS = '/some/page?x=1#door=7';
const hide = (page: Page, hidden: boolean) =>
  page.evaluate((h) => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);

test('the page loads the address that was asked for once the computer answers, without a tap', async ({ page }) => {
  const refusals: string[] = [];
  page.on('console', (m) => /Content Security Policy/i.test(m.text()) && refusals.push(m.text()));
  await page.goto(base + ADDRESS);
  await expect(page.getByRole('heading', { name: /your computer is not answering/ })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Try again' })).toBeVisible();
  await expect.poll(() => asks.length, { timeout: 10_000 }).toBeGreaterThan(0);
  expect(loads, 'while the computer is away the page itself is not loaded again').toHaveLength(1);
  mode = 'up';
  await expect(page.locator('#app')).toHaveText('the app', { timeout: 20_000 });
  expect(page.url()).toBe(base + ADDRESS);
  expect(asks[0]).toBe('application/json');
  expect(refusals).toEqual([]);
});

test('an hour away is about two asks a minute, and a hidden page asks nothing', async ({ page }) => {
  await page.clock.install();
  await page.goto(base + ADDRESS);
  await expect(page.getByRole('heading', { name: /not answering/ })).toBeVisible();
  // an hour of the page's own clock, in steps no longer than its longest wait. The clock moves only once the
  // page has its next wait set (an answer comes in real time)
  const waiting = () => expect(page.locator('#l-status')).toContainText(/waiting for|asking again/);
  for (let s = 0; s < 3600; s += 30) {
    await waiting();
    const before = asks.length;
    await page.clock.runFor(30_000);
    await expect.poll(() => asks.length).toBeGreaterThan(before);
  }
  expect(asks.length).toBeLessThanOrEqual(130);
  expect(loads).toHaveLength(1);

  await waiting();
  await hide(page, true);
  const quiet = asks.length;
  await page.clock.runFor(600_000);
  await page.waitForTimeout(500);
  expect(asks.length, 'hidden: nothing is asked').toBe(quiet);
  await hide(page, false);
  await page.clock.runFor(1_000);
  await expect.poll(() => asks.length, { message: 'seen again: it asks at once' }).toBe(quiet + 1);
});

test('“try again” asks at once, and loads nothing while the computer is away', async ({ page }) => {
  await page.clock.install(); // the page's own waits stand still: what is asked here, the tap asked
  await page.goto(base + ADDRESS);
  await page.getByRole('link', { name: 'Try again' }).click();
  await expect.poll(() => asks.length).toBe(1);
  await expect(page.getByText('not yet — asking again in 3 s')).toBeVisible();
  expect(loads).toHaveLength(1);
  expect(page.url()).toBe(base + ADDRESS);
  mode = 'up';
  await page.getByRole('link', { name: 'Try again' }).click();
  await expect(page.locator('#app')).toBeVisible();
  expect(page.url()).toBe(base + ADDRESS);
});

test('another computer answers while this page’s own is away: the page waits for its own', async ({ page }) => {
  mine = 'away';
  await page.clock.install(); // the page's own waits stand still: every ask here is a tap
  await page.goto(base + ADDRESS);
  await expect(page.getByRole('heading', { name: /not answering/ })).toBeVisible();
  mode = 'up'; // the trunk hands `HEAD /`, and any page, to the other computer
  for (let i = 1; i <= 3; i++) {
    await page.getByRole('link', { name: 'Try again' }).click();
    await expect.poll(() => asks.length).toBe(i);
    await expect(page.locator('#l-status')).toContainText('asking again');
  }
  expect(loads, 'nothing is asked of the other computer for this address').toHaveLength(1);
  mine = 'linked';
  await page.getByRole('link', { name: 'Try again' }).click();
  await expect(page.locator('#app')).toBeVisible();
  expect(page.url()).toBe(base + ADDRESS);
});

test('a computer that was taken off the trunk is not waited for', async ({ page }) => {
  await page.goto(base + ADDRESS);
  await expect(page.getByRole('heading', { name: /not answering/ })).toBeVisible();
  mine = 'removed';
  mode = 'up';
  await expect(page.locator('#app')).toBeVisible({ timeout: 20_000 });
});

test('a page that is lost again after each reload waits longer each time', async ({ page }) => {
  mode = 'flaky';
  await page.goto(base + ADDRESS);
  await expect.poll(() => loads.length, { timeout: 30_000 }).toBe(4);
  const gaps = loads.slice(1).map((t, i) => (t - loads[i]) / 1000);
  // 2 s, 3 s, 5 s: never a reload straight back
  expect(gaps[0]).toBeGreaterThan(1.8);
  expect(gaps[1]).toBeGreaterThan(2.8);
  expect(gaps[2]).toBeGreaterThan(4.8);
});

test('a sign-in that ran out while waiting is renewed in place', async ({ page }) => {
  mode = 'stale';
  await page.goto(base + ADDRESS);
  await expect.poll(() => renewals, { timeout: 10_000 }).toBe(1);
  expect(loads).toHaveLength(1);
  mode = 'up';
  await expect(page.locator('#app')).toBeVisible({ timeout: 20_000 });
  expect(page.url()).toBe(base + ADDRESS);
});

test('inside a frame the policy keeps the page out: nothing is drawn and nothing asks', async ({ page }) => {
  await page.goto(base + '/framed');
  await expect.poll(() => loads.length).toBe(1);
  await page.waitForTimeout(4_000);
  expect(asks).toEqual([]);
  await expect(page.frameLocator('iframe').getByRole('heading')).toHaveCount(0);
});

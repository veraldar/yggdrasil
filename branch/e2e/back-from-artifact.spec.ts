import { mkdir, unlink, writeFile } from 'fs/promises';
import path from 'path';
import { expect, test } from '@playwright/test';
import { OC } from './brain';
import { openedUrl } from './opened';

/** Back after opening an artifact from a session: the phone's back button must walk
 *  sessions list ← session ← (artifact), never land on the artifact again. */
test.use({ viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true });

const DIR = process.env.E2E_ARTIFACTS_DIR || path.join(process.cwd(), '..', 'artifacts');
const NAME = 'back-nav-proof.html';
let sid = '';

test.beforeAll(async () => {
  await mkdir(DIR, { recursive: true });
  await writeFile(path.join(DIR, NAME), '<!doctype html><title>p</title><p id="proof">back-nav-proof</p>');
  const c = await fetch(`${OC}/session`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'backnav' }),
  });
  sid = ((await c.json()) as { id: string }).id;
});
test.afterAll(async () => {
  await unlink(path.join(DIR, NAME)).catch(() => {});
  if (sid) await fetch(`${OC}/session/${sid}`, { method: 'DELETE' }).catch(() => {});
});

const pathOf = (u: string) => new URL(u).pathname;
const back = async (page: import('@playwright/test').Page) => {
  await page.evaluate(() => history.back());
  await page.waitForTimeout(1200);
  return pathOf(page.url());
};

test('list → main → artifacts → artifact; back ×3 walks artifact → gallery → MAIN → roots (no back key)', async ({
  page,
}) => {
  await page.goto('/roots');
  // the phone's way into MAIN: an in-app navigation (a pushed entry), as a tap on the row does
  await page.evaluate(() => (window as any).next.router.push('/session/main'));
  await page.waitForURL(/\/session\/main/);
  await page.getByRole('link', { name: /artifacts/ }).first().click();
  await page.waitForURL(/\/artifacts/);
  await page.getByRole('button', { name: NAME, exact: true }).click();
  await page.waitForURL(openedUrl(NAME));

  // the gallery has no arrow: each back is one entry, never the artifact again
  expect(await back(page)).toBe('/artifacts');
  expect(await back(page)).toBe('/session/main');
  expect(await back(page)).toBe('/roots');
});

test('cold open of the gallery: back walks to the session it was opened from (a seeded parent)', async ({
  page,
}) => {
  await page.goto('/artifacts?from=main');
  await page.waitForFunction(() => (window as any).__ozSeed?.seed === 'seeded', null, { timeout: 15_000 });
  expect(await back(page)).toBe('/session/main');
  await expect(page.getByTestId('artifacts-back')).toHaveCount(0);
});

const toMain = async (page: import('@playwright/test').Page) => {
  await page.goto('/roots');
  await page.evaluate(() => (window as any).next.router.push('/session/main'));
  await page.waitForURL(/\/session\/main/);
};

/** the phone's notification tap, as public/sw.js's notificationclick handler sees it */
async function tapNotification(page: import('@playwright/test').Page, slug: string) {
  // the page must be controlled for matchAll to find it with includeUncontrolled anyway
  await expect.poll(() => page.context().serviceWorkers().some((w) => w.url().endsWith('/sw.js'))).toBe(true);
  const sw = page.context().serviceWorkers().find((w) => w.url().endsWith('/sw.js'));
  expect(sw, 'service worker running').toBeTruthy();
  await sw!.evaluate(async (s) => {
    // focus() needs a user gesture a test cannot make
    (self as any).WindowClient.prototype.focus = async function () { return this; };
    const ev: any = new ExtendableEvent('notificationclick');
    ev.notification = { close() {}, data: { slug: s } };
    let p: Promise<unknown> = Promise.resolve();
    ev.waitUntil = (x: Promise<unknown>) => (p = x);
    self.dispatchEvent(ev);
    await p;
  }, slug);
  await page.waitForTimeout(1500);
}

test('a notification tap for MAIN while on the gallery: back from MAIN is the sessions list, not the gallery', async ({
  page,
}) => {
  await toMain(page);
  await page.getByRole('link', { name: /artifacts/ }).first().click();
  await page.waitForURL(/\/artifacts/);
  await tapNotification(page, 'main');
  expect(pathOf(page.url())).toBe('/session/main');
  expect(await back(page)).toBe('/roots');
});

test('a notification tap for the session the page is on changes nothing', async ({ page }) => {
  await toMain(page);
  await tapNotification(page, 'main');
  expect(pathOf(page.url())).toBe('/session/main');
  expect(await back(page)).toBe('/roots');
});

test('a notification tap while on an artifact document (no app page): navigated, still lands on MAIN', async ({
  page,
}) => {
  await page.goto('/roots');
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => 0));
  await page.goto(`/api/artifact/${NAME}`);
  await tapNotification(page, 'main');
  expect(pathOf(page.url())).toBe('/session/main');
});

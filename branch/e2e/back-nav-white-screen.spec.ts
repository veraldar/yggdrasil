import { mkdir, unlink, writeFile } from 'fs/promises';
import path from 'path';
import { expect, test } from '@playwright/test';
import { OC } from './brain';
import { opened, openedUrl } from './opened';

/** The white screen after an artifact back-press (owner 12-11 20:35): opening an
 *  html artifact is a full-page load away from the app; the back press re-loads
 *  the app document fresh (no bfcache — sw.js controls the page). When that
 *  document's body dies mid-flight (the pinned channel dying under the phone),
 *  Next's flight stream errors in the router root, ABOVE every app boundary,
 *  and Next's internal fallback painted the default white "Application error"
 *  screen — nothing recovered, only a manual refresh did. The boot guard now
 *  (a) auto-reloads once on that stream error, and (b) probes for a page whose
 *  app never mounted. These tests drive the real path: open the artifact,
 *  kill the back-load's document mid-body, and expect the app back — by itself.
 *  test.use: 360px phone. */
test.use({ viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true });

const DIR = process.env.E2E_ARTIFACTS_DIR || path.join(process.cwd(), '..', 'artifacts');
const NAME = 'back-nav-white-screen.html';
const BODY =
  '<!doctype html><title>p</title><style>body{background:#fff}</style>' +
  `<p id="proof">${'x'.repeat(400_000)}</p>`; // a fat page: the cut lands mid-body
let sid = '';

test.beforeAll(async () => {
  await mkdir(DIR, { recursive: true });
  await writeFile(path.join(DIR, NAME), BODY);
  const c = await fetch(`${OC}/session`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'bootprobe' }),
  });
  sid = ((await c.json()) as { id: string }).id;
});
test.afterAll(async () => {
  await unlink(path.join(DIR, NAME)).catch(() => {});
  if (sid) await fetch(`${OC}/session/${sid}`, { method: 'DELETE' }).catch(() => {});
});

test('back from an artifact with a mid-flight dead document: the boot guard reloads once and the app is back', async ({
  page,
}) => {
  await page.goto('/artifacts');
  await expect(page.getByTestId('artifacts-view')).toBeVisible();

  // open the artifact (html → window.location.assign, a full page load)
  await page.getByRole('button', { name: NAME, exact: true }).click();
  await page.waitForURL(openedUrl(NAME));
  await expect(opened(page).getByText('xxxx', { exact: false })).toBeVisible();

  // the owner's back press — and the document dies mid-body, once (the pinned
  // channel's death): most of the HTML arrived (Chromium painted the prefix),
  // then the stream ended early with content-length withheld
  let cut = true;
  await page.route('**/artifacts*', async (route) => {
    if (!cut) return route.continue();
    cut = false;
    const resp = await route.fetch();
    const body = await resp.body();
    const head = { ...resp.headers };
    delete head['content-length'];
    await route.fulfill({ status: resp.status(), headers: head, body: body.subarray(0, Math.floor(body.length * 0.85)) });
  });
  await page.evaluate(() => history.back());
  await page.waitForURL(/\/artifacts$/);

  // the app comes back BY ITSELF (the guard's stream-error reload), within the
  // probe's 12 s budget — never the default white screen, never a manual refresh
  await expect(page.getByTestId('artifacts-view')).toBeVisible({ timeout: 20_000 });
  expect(await page.evaluate(() => document.body?.innerText || '')).not.toMatch(
    /Application error: a client-side exception/
  );
});

test('a clean back from an artifact lands the gallery directly (no reload, no error screen)', async ({ page }) => {
  await page.goto('/artifacts');
  await expect(page.getByTestId('artifacts-view')).toBeVisible();
  await page.getByRole('button', { name: NAME, exact: true }).click();
  await page.waitForURL(openedUrl(NAME));
  await expect(opened(page).getByText('xxxx', { exact: false })).toBeVisible();
  await page.evaluate(() => history.back());
  await page.waitForURL(/\/artifacts$/);
  await expect(page.getByTestId('artifacts-view')).toBeVisible({ timeout: 10_000 });
  expect(await page.evaluate(() => document.body?.innerText || '')).not.toMatch(
    /Application error: a client-side exception/
  );
  // no boot-probe reload happened (the page never died): the diag has no probe line
  const diag = await page.evaluate(() => localStorage.getItem('oz-diag') || '[]');
  expect(diag).not.toMatch(/boot-probe/);
});

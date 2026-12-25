import { type Page, expect, test } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tapMore } from './more-menu';

/** The artifacts key in MAIN's session header (owner 11-26), 360 px, on sim/roots-page-e2e.sh:
 *  visible, the same badge as home's, tap → the artifacts screen, back → MAIN; and no overflow with
 *  the voice-test chip on. SHOT_MODE=before|after names the screenshot. */
const TOKEN = process.env.PW_DEVICE_TOKEN || '';
const HOME = process.env.PW_HOME_BRAIN || '';
const OUT = process.env.PW_SHOTS || '';
const MODE = process.env.SHOT_MODE || 'after';
test.skip(!TOKEN || !HOME, 'needs the roots-page rig');

const now = Date.now();
const ARTS = [1, 2, 3].map((i) => ({ name: `a${i}.html`, mtime: now - i * 1000, size: 10, ext: 'html', type: 'html' }));

async function setup(page: Page, voiceTest = false) {
  const base = new URL(test.info().project.use.baseURL || 'http://127.0.0.1:18620');
  await page.context().addCookies([{ name: 'bifrost_device', value: TOKEN, domain: base.hostname, path: '/', httpOnly: true }]);
  await page.addInitScript((vt) => {
    localStorage.setItem('oz-artifact-init', '1');
    localStorage.setItem('oz-home-root', 'home');
    if (vt) localStorage.setItem('bifrost-voice-test', '1');
  }, voiceTest);
  await page.route('**/api/artifact', (r) => (r.request().method() === 'GET' ? r.fulfill({ json: ARTS }) : r.fallback()));
}
const main = async (page: Page) => {
  await page.goto('/session/main');
  await expect(page.locator('header.oz-head')).toBeVisible({ timeout: 20_000 });
};
const noOverflow = async (page: Page) =>
  expect(await page.evaluate(() => {
    const h = document.querySelector('header.oz-head') as HTMLElement;
    return h.scrollWidth <= h.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth;
  })).toBe(true);

test('MAIN header: artifacts key, badge = home, opens artifacts, back → MAIN, no overflow', async ({ page, request }) => {
  test.setTimeout(120_000);
  const list = (await (await request.get(`${HOME}/session`)).json()) as { title: string }[];
  if (!list.some((s) => s.title === '[MAIN]')) await request.post(`${HOME}/session`, { data: { title: '[MAIN]' } });
  await setup(page);
  await page.goto(MODE === 'before' ? '/' : '/home');
  await expect(page.getByTestId('artifact-badge')).toHaveText('3', { timeout: 20_000 });
  await main(page);
  if (MODE === 'before') {
    await expect(page.getByTestId('artifacts-key')).toHaveCount(0);
    if (OUT) await page.screenshot({ path: join(OUT, 'before-5-main-header.png') });
    return;
  }
  // in the header row itself, the list button closed (owner 12-03: "the button to access
  // artifacts on MAIN is gone from the header"); the full log stays behind the list button
  await expect(page.getByTestId('more-key')).toHaveAttribute('aria-expanded', 'false'); // ⋮ closed: the log key is behind it
    await expect(page.getByTestId('head-toggle')).toHaveCount(0);
  await expect(page.getByTestId('head-more')).toHaveCount(0);
  const key = page.locator('header.oz-head').getByTestId('artifacts-key');
  await expect(key).toBeVisible();
  await expect(page.getByRole('button', { name: 'show the full log' })).toHaveCount(0);
  await expect(page.getByTestId('artifact-badge')).toHaveText('3');
  await noOverflow(page);
  if (OUT) await page.screenshot({ path: join(OUT, 'after-5-main-header.png') });
  await key.tap();
  await page.waitForURL(/\/artifacts/, { timeout: 15_000 });
  await expect(page.getByTestId('artifacts-view')).toBeVisible();
  await page.goBack(); // no back key: the phone's back
  await page.waitForURL(/\/session\/main/, { timeout: 15_000 });
  await expect(page.getByTestId('artifacts-key')).toBeVisible();
  // another session carries one too (addendum 22 C1), back to itself; none behind ⋮
  const other = `x-${Date.now() % 100000}`;
  await request.post(`${HOME}/session`, { data: { title: other } });
  await page.goto(`/session/${other}`);
  await expect(page.locator('header.oz-head')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('artifacts-key')).toHaveAttribute('href', `/artifacts?from=${other}`);
  await tapMore(page, 'head-toggle');
  await expect(page.getByTestId('head-more')).toBeVisible();
  await expect(page.getByTestId('artifacts-key')).toHaveCount(1);
});

test('voice tests on: /session/main opens the test room (not MAIN) — chip, the session keys, no overflow', async ({ page }) => {
  await setup(page, true);
  await main(page);
  if (MODE === 'before') return;
  await expect(page.getByTestId('voice-test-chip')).toBeVisible();
  await expect(page.getByTestId('artifacts-key')).toHaveCount(1);
  await noOverflow(page);
  if (OUT) await page.screenshot({ path: join(OUT, 'after-6-main-header-voicetest.png') });
});

/** 12-01, the owner's screenshot: the header of `main-omarchy-lab` — a session that lives on root
 *  omarchy-lab (home's proxy of that root's MAIN) — had no artifacts key; only home's MAIN had one.
 *  A session on another root now carries THAT root's key: its badge counts that root's unseen
 *  files, a tap opens that root's artifacts (listed by it, each served from it), back returns to
 *  the session. On the rig: `[MAIN] lab` (lab runs its own MAIN) and a session the phone placed on
 *  lab, at 360 px, no overflow — a home session's leads to the app's gallery (the test above). */
test("a session on another root: its header carries that root's artifacts key", async ({
  page,
  request,
}) => {
  test.setTimeout(150_000);
  const STATE = process.env.PW_RIG_STATE || '';
  test.skip(!STATE, 'needs the roots-page rig');
  // two files the lab made (its project's artifacts/ — brain files.rs artifact_dirs)
  const tag = Date.now().toString(36);
  const dir = join(STATE, 'lab', 'work', 'artifacts');
  mkdirSync(dir, { recursive: true });
  const names = [`lab-a-${tag}.html`, `lab-b-${tag}.html`];
  for (const n of names) writeFileSync(join(dir, n), `<!doctype html><h1>${n}</h1>`);
  type Row = { id: string; title: string; card?: { root?: string } | null };
  // home's proxy of the lab's MAIN (made from the lab's GET /root, polled every 5 s)
  let labMain: Row | undefined;
  await expect
    .poll(
      async () => {
        const rows = (await (await request.get(`${HOME}/tree`)).json()) as Row[];
        labMain = rows.find((r) => r.title === '[MAIN] lab');
        return labMain?.card?.root ?? '';
      },
      { timeout: 40_000 }
    )
    .toBe('lab');
  // and a session the phone places on lab (a top-level proxy here), with a long title
  const title = `labs main takeover ${tag} with a long title`;
  const placed = (await (
    await request.post(`${HOME}/session`, { data: { title, root: 'lab' } })
  ).json()) as Row;
  expect(placed.card?.root).toBe('lab');
  const slugOf = (t: string) =>
    t
      .toLowerCase()
      .replace(/\s+/g, '-')
      .replace(/[^a-z0-9_-]/g, '')
      .slice(0, 60);

  await setup(page);
  // this phone already met lab's files once: the two new ones are unseen
  await page.addInitScript(() => localStorage.setItem('oz-artifact-init:root:lab', '1'));
  for (const [row, n] of [
    [labMain!, 'main-lab'],
    [placed, slugOf(title)],
  ] as const) {
    await page.goto(`/session/${n}?id=${row.id}`);
    await expect(page.locator('header.oz-head')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('session-root-tag')).toHaveCount(0); // the root chip is gone (12-02)
    // in the header row, the list button closed (owner 12-03)
    await expect(page.getByTestId('more-key')).toHaveAttribute('aria-expanded', 'false'); // ⋮ closed: the log key is behind it
    await expect(page.getByTestId('head-toggle')).toHaveCount(0);
    const key = page.locator('header.oz-head').getByTestId('artifacts-key');
    await expect(key, `${n}: that root's artifacts key`).toBeVisible({ timeout: 20_000 });
    await expect(key).toHaveAttribute('href', `/roots/lab/artifacts?from=${n}`);
    await expect(page.getByTestId('artifact-badge')).toHaveText('2', { timeout: 20_000 });
    await noOverflow(page);
    if (OUT)
      await page.screenshot({
        path: join(OUT, `after-7-remote-header-${n === 'main-lab' ? 'main' : 'session'}.png`),
      });
  }
  // the lab MAIN's key: lab's files, listed and served from lab; back → that session
  await page.goto(`/session/main-lab?id=${labMain!.id}`);
  await page.getByTestId('artifacts-key').tap();
  await page.waitForURL(/\/roots\/lab\/artifacts/, { timeout: 15_000 });
  const view = page.getByTestId('artifacts-view');
  await expect(view).toHaveAttribute('data-root', 'lab');
  for (const n of names) await expect(view).toContainText(n, { timeout: 20_000 });
  const served = await page.request.get(`/api/artifact/${names[0]}?root=lab`);
  expect(served.ok(), `served from lab: ${served.status()}`).toBe(true);
  expect(await served.text()).toContain(`<h1>${names[0]}</h1>`);
  if (OUT) await page.screenshot({ path: join(OUT, 'after-8-remote-artifacts.png') });
  await page.goBack(); // no back key: the phone's back
  await page.waitForURL(/\/session\/main-lab/, { timeout: 15_000 });
  await expect(page.getByTestId('artifacts-key')).toBeVisible();
});

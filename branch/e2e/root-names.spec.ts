import { expect, test } from '@playwright/test';

/**
 * A root's NAME in the URL, the labels and the links (owner 12-17: "needs to be just thor
 * everywhere"): /roots/thor, /roots/sigyn — never /roots/thor-2, /roots/rt_mNHY_…. The old id still
 * opens the page and lands on the name. Fake hub brain (playwright.root-names.config.ts); nothing live.
 */
const BRAIN = `http://127.0.0.1:${process.env.RN_BRAIN_PORT || 18612}`;

test('the roots list shows names and opens /roots/<name>', async ({ page }) => {
  await page.goto('/roots');
  const rows = page.getByTestId('root-row');
  await expect(rows).toHaveCount(4);
  const text = await rows.allInnerTexts();
  const all = text.join('\n');
  expect(all).toContain('thor');
  expect(all).toContain('sigyn');
  expect(all).toContain('Loki');
  expect(all).not.toContain('thor-2');
  expect(all).not.toContain('rt_mNHY');
  await page.locator('[data-testid="root-row"][data-root="thor-2"]').click();
  await expect(page).toHaveURL(/\/roots\/thor$/);
  await expect(page.getByTestId('root-view')).toBeVisible();
  // the key of the page is still the id, the words are the name
  await expect(page.getByTestId('root-view')).toHaveAttribute('data-root', 'thor-2');
  await expect(page.locator('body')).not.toContainText('thor-2');
});

test('the random-id root reads sigyn', async ({ page }) => {
  await page.goto('/roots');
  await page.locator('[data-testid="root-row"][data-root="rt_mNHY_KilD2NGfq0F"]').click();
  await expect(page).toHaveURL(/\/roots\/sigyn$/);
  await expect(page.getByTestId('root-view')).toHaveAttribute('data-root', 'rt_mNHY_KilD2NGfq0F');
  await expect(page.locator('body')).not.toContainText('rt_mNHY');
});

test('an old link by id lands on the name, with its sub-page, query and all', async ({ page }) => {
  await page.goto('/roots/thor-2/settings?x=1');
  await expect(page).toHaveURL(/\/roots\/thor\/settings\?x=1$/);
  await expect(page.getByTestId('harnesses-link')).toHaveAttribute('href', '/roots/thor/harnesses');
  await expect(page.getByTestId('roles-link')).toHaveAttribute('href', '/roots/thor/roles');
  await expect(page.getByTestId('settings-back')).toHaveCount(0); // no back key (rev 2.8)
  await expect(page.locator('main')).toContainText('settings · thor');
  await expect(page.locator('body')).not.toContainText('thor-2');
  await page.goto('/roots/rt_mNHY_KilD2NGfq0F/harnesses');
  await expect(page).toHaveURL(/\/roots\/sigyn\/harnesses$/);
  await expect(page.locator('main')).toContainText('sigyn');
  await expect(page.locator('body')).not.toContainText('rt_mNHY');
});

test('a name in any case opens its root; a name that is no root is not one', async ({ page }) => {
  await page.goto('/roots/Thor/roles');
  await expect(page).toHaveURL(/\/roots\/thor\/roles$/);
  await page.goto('/roots/LOKI');
  await expect(page).toHaveURL(/\/roots\/loki$/);
  await expect(page.getByTestId('root-view')).toHaveAttribute('data-root', 'loki');
  await page.goto('/roots/nobody');
  await expect(page).toHaveURL(/\/roots\/nobody$/);
});

test('the app talks to the brain by id or name — both reach the root', async ({
  request,
  page,
}) => {
  await page.goto('/roots/sigyn/settings');
  await expect(page.locator('main')).toContainText('settings · sigyn');
  for (const x of ['sigyn', 'rt_mNHY_KilD2NGfq0F']) {
    const r = await request.get(`/api/roots/${x}/settings`);
    expect(r.status(), x).toBe(200);
    expect((await r.json()).root, x).toBe('rt_mNHY_KilD2NGfq0F');
  }
  const log = (await (await request.get(`${BRAIN}/__log`)).json()) as string[];
  // the app resolved the name before it asked: the brain only ever heard the id here
  expect(log.some((l) => l.includes('/root/rt_mNHY_KilD2NGfq0F/settings'))).toBe(true);
});

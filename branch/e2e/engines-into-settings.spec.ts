import { mkdirSync } from 'node:fs';
import { type Page, expect, test } from '@playwright/test';
import { OC } from './brain';
import { settled } from './home';

/** Where the harness controls live (360×780 Android touch). Engines first moved from /agents into
 *  /settings; settings v2 moved them again — /settings is a short list with a `harnesses ›` row that
 *  opens /roots/<home>/harnesses (one row per program, may-use switch), and each program's page
 *  (/roots/<home>/harnesses/<h>) holds its default-model pick. The roles page and the role editor
 *  stay free of any harness list. Runs against an isolated rig (PW_BASE_URL + E2E_OC_URL), never a
 *  live brain. */
test.describe.configure({ mode: 'serial' });

const SHOTS = process.env.E2E_SHOTS || '';
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

type Engine = { name: string; model: string | null; models: string[] };

async function noOverflow(page: Page, where: string) {
  const { sw, cw } = await page.evaluate(() => ({
    sw: document.documentElement.scrollWidth,
    cw: document.documentElement.clientWidth,
  }));
  expect(sw, `${where}: horizontal overflow (${sw}px > ${cw}px)`).toBeLessThanOrEqual(cw);
}

/** /settings → `harnesses ›` → the home root's harness list; returns the list's URL */
async function openHarnesses(page: Page) {
  await page.goto('/settings');
  await expect(page.getByTestId('engines-block')).toHaveCount(0); // no inline block any more
  const link = page.locator('a[data-testid="harnesses-link"]');
  await expect(link).toBeVisible();
  await expect(link).toBeEnabled();
  await (await settled(link)).tap();
  await page.waitForURL(/\/roots\/[^/]+\/harnesses$/);
  await expect(page.getByTestId('harnesses-page')).toBeVisible();
  return page.url();
}

test('settings opens the harness pages, a program saves its default model, and 360px fits cleanly', async ({
  page,
  request,
}) => {
  const beforeList = (await (await request.get(`${OC}/engine`)).json()) as Engine[];
  const before = beforeList.find((e) => e.name === 'claude')!;
  expect(before, 'brain exposes claude engine').toBeTruthy();
  // the page offers the first twelve ids as chips: pick among the base models
  const nextModel = ['sonnet', 'haiku', 'opus'].find((m) => m !== (before.model || 'default'))!;
  expect(before.models, 'claude offers the model').toContain(nextModel);

  const listUrl = await openHarnesses(page);
  const row = (n: string) => page.locator(`[data-testid="harness-row"][data-harness="${n}"]`);
  for (const n of ['root', 'claude', 'antigravity']) await expect(row(n)).toBeVisible();
  await expect(row('claude').getByTestId('harness-state')).toBeVisible();
  await expect(row('claude').getByTestId('may-use-claude')).toBeVisible();
  await noOverflow(page, 'the harness list');
  await shot(page, '1-harness-list');

  try {
    await page.getByTestId('harness-claude').tap();
    await page.waitForURL(/\/harnesses\/claude$/);
    await expect(page.getByTestId('harness-page')).toBeVisible();
    await noOverflow(page, "claude's page");
    await page.getByTestId('harness-model').tap();
    await shot(page, '2-harness-model-open');
    const put = page.waitForResponse(
      (r) => /\/api\/roots\/[^/]+\/engine\/claude$/.test(r.url()) && r.request().method() === 'PUT'
    );
    await page.getByTestId(`harness-model-${nextModel}`).tap();
    expect((await put).status()).toBe(200);
    await expect(page.getByTestId('model-saved')).toContainText(nextModel);
    await expect(page.getByTestId('harness-model')).toContainText(nextModel);

    await expect
      .poll(
        async () =>
          ((await (await request.get(`${OC}/engine`)).json()) as Engine[]).find(
            (e) => e.name === 'claude'
          )?.model
      )
      .toBe(nextModel);

    // reload the program's page: the saved default stays
    await page.reload();
    await expect(page.getByTestId('harness-model')).toContainText(nextModel);
    await shot(page, '3-harness-model-saved');
    expect(listUrl).toMatch(/\/harnesses$/);
  } finally {
    await request.put(`${OC}/engine/claude`, { data: { model: before.model } }).catch(() => {});
  }
});

test('roles page (/roots/<home>/roles) and role editor (…/roles/lead) carry no harness list', async ({
  page,
}) => {
  await page.goto('/settings');
  await expect(page.getByTestId('agents-link')).toBeEnabled();
  await (await settled(page.locator('a[data-testid="agents-link"]'))).tap();
  await page.waitForURL(/\/roots\/[^/]+\/roles$/);

  await expect(page.getByTestId('role-row').first()).toBeVisible();
  await expect(page.getByTestId('new-role')).toBeVisible();
  await expect(page.getByTestId('engines-block')).toHaveCount(0);
  await expect(page.getByTestId('engine-row')).toHaveCount(0);
  await expect(page.getByTestId('harness-row')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'engines', exact: true })).toHaveCount(0);
  await noOverflow(page, 'the roles page');
  await shot(page, '4-roles-no-engines');

  // open a role editor: its own harness pick stays, no harness list
  await page.locator('[data-testid="role-row"][data-role="lead"]').tap();
  await page.waitForURL(/\/roles\/lead$/);
  await expect(page.getByTestId('block-harness')).toBeVisible();
  await expect(page.getByTestId('harness-chip-root')).toBeVisible();
  await expect(page.getByTestId('engines-block')).toHaveCount(0);
  await expect(page.getByTestId('harness-row')).toHaveCount(0);
  await noOverflow(page, 'the role editor');
});

test('a refused default-model save shows inline; a root that lacks the harness route says it needs an update', async ({
  page,
}) => {
  await page.route(/\/api\/roots\/[^/]+\/engine\/claude$/, (route) =>
    route.request().method() === 'PUT'
      ? route.fulfill({
          status: 400,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'model not offered' }),
        })
      : route.fallback()
  );
  await openHarnesses(page);
  await page.getByTestId('harness-claude').tap();
  await page.waitForURL(/\/harnesses\/claude$/);
  await page.getByTestId('harness-model').tap();
  await page.getByTestId('harness-model-haiku').tap();
  await expect(page.getByTestId('save-error')).toHaveText('model not offered');

  // an older brain without GET /harness (the hub's 502 "404 Not Found" → 409 outdated): the list
  // is built from the root's settings, and the page says what needs the update — never blank
  await page.unroute(/\/api\/roots\/[^/]+\/engine\/claude$/);
  await page.route(/\/api\/roots\/[^/]+\/harness$/, (route) =>
    route.fulfill({
      status: 409,
      contentType: 'application/json',
      body: JSON.stringify({ outdated: true, error: 'needs an update' }),
    })
  );
  await page.goto('/settings');
  await expect(page.getByRole('heading', { name: 'about', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'skin', exact: true })).toBeVisible(); // the skin block (12-24) holds the themes too
  await expect(page.getByTestId('agents-link')).toBeVisible();
  await expect(page.getByTestId('harnesses-link')).toBeVisible();
  await expect(page.getByTestId('engines-block')).toHaveCount(0);
  await (await settled(page.locator('a[data-testid="harnesses-link"]'))).tap();
  await page.waitForURL(/\/harnesses$/);
  await expect(page.getByTestId('needs-update').first()).toContainText('needs an update');
  await expect(page.getByTestId('harness-row').first()).toBeVisible();
});

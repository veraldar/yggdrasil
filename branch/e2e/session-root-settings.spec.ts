import { join } from 'path';
import { type Page, expect, test } from '@playwright/test';

/**
 * A SESSION ON ANOTHER ROOT shows THAT root's "runs on" (12-08, the owner's screenshot of a loki
 * session: home's "root 30% · Claude Code 84% · Antigravity", home's z.ai group of ten glm models,
 * "the coordinator's default: root · glm-5.3-flash", model "yggdrasil/glm-5.3-flash" — loki runs
 * only Ollama qwen3.8-27b-uncensored and has none of the harness programs).
 * At 360 px on sim/session-root-settings-e2e.sh (never a live brain): home on glm with every
 * harness program, loki on qwen3.8-27b-uncensored with none; home's proxy of loki's MAIN.
 */
const TOKEN = process.env.PW_DEVICE_TOKEN || '';
const SHOTS = process.env.PW_SHOTS || '';
const LIVE = /:(4096|4100|4101|4191|4310|4501|4502|4503|8080|8090|8101|8191|8443|8447)\b/;
test.skip(
  !TOKEN || LIVE.test(process.env.PW_BASE_URL || ''),
  'needs its own rig (sim/session-root-settings-e2e.sh)'
);

async function open(page: Page, slug: string) {
  const base = new URL(test.info().project.use.baseURL || 'http://127.0.0.1:18790');
  await page
    .context()
    .addCookies([
      { name: 'bifrost_device', value: TOKEN, domain: base.hostname, path: '/', httpOnly: true },
    ]);
  await page.goto(`/session/${slug}/settings`);
}
const shot = async (page: Page, n: string) => {
  if (SHOTS)
    await page.screenshot({ path: join(SHOTS, `session-root-settings-${n}.png`), fullPage: true });
};

test("loki's MAIN: runs on loki's root alone, on qwen3.8-27b-uncensored — nothing of home's", async ({
  page,
}) => {
  await open(page, 'main-loki');
  const block = page.getByTestId('engine-block');
  await expect(block.getByTestId('engine-note')).toBeVisible({ timeout: 20_000 });
  await block.scrollIntoViewIfNeeded();
  await shot(page, 'loki-main');
  // the engines: loki offers the root alone
  const chips = block.locator(':scope > .oz-chips button');
  await expect(chips).toHaveText(['root']);
  await expect(block.getByTestId('more-engines')).toHaveCount(0);
  await expect(block.getByTestId('engine-note')).toHaveText('locked: MAIN always runs on the root');
  // MAIN's model is not picked here: it is the `text, MAIN` line of loki's models block
  await expect(page.getByTestId('main-block').getByTestId('runs-on-providers')).toHaveCount(0);
  await expect(page.getByTestId('use-main').getByTestId('use-model')).toHaveText(
    'qwen3.8-27b-uncensored'
  );
  // nothing of home's in loki's MAIN block or on its MAIN's page of models
  const nothingOfHomes = async (text: string) => {
    for (const home of ['glm', 'z.ai', 'Claude Code', 'Antigravity', 'opencode', 'Codex']) {
      expect(text, `home's ${home} on loki's settings`).not.toContain(home);
    }
  };
  await nothingOfHomes(await page.getByTestId('main-block').innerText());
  await page.goto('/roots/loki/models/main');
  const choices = page.getByTestId('choice');
  await expect(choices).toHaveCount(1, { timeout: 20_000 });
  await expect(choices).toHaveAttribute('data-model', /qwen3\.8-27b-uncensored$/);
  await expect(choices.getByRole('button')).toHaveAttribute('aria-pressed', 'true');
  await nothingOfHomes(await page.getByTestId('use-page').innerText());
});

test("a home session keeps home's engines and models (the fix reads another root only for its sessions)", async ({
  page,
}) => {
  const brain = process.env.PW_HOME_BRAIN || '';
  const made = await (
    await page.request.post(`${brain}/session`, { data: { title: 'home probe', agent: 'build' } })
  ).json();
  expect(made.id).toBeTruthy();
  await open(page, 'home-probe');
  const block = page.getByTestId('engine-block');
  await expect(block.locator(':scope > .oz-chips button').first()).toBeVisible({ timeout: 20_000 });
  await shot(page, 'home-session');
  await expect(block.locator(':scope > .oz-chips button')).toContainText([
    'Claude Code',
    'Antigravity',
  ]);
});

test("lab's MAIN: its second provider's model has one name and can be picked (12-26 omarchy-lab)", async ({
  page,
}) => {
  await open(page, 'main-lab'); // the cookie
  await page.goto('/roots/lab/models/main');
  // home has no such model: the pick is lab's to judge, not home's
  const row = page.locator('[data-testid="choice"][data-model="omlx/qwen4-35b"]');
  await expect(row).toBeVisible({ timeout: 20_000 });
  await shot(page, 'lab-list');
  await row.getByRole('button').click();
  await expect(row.getByRole('button')).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  await expect(row.getByRole('button')).toHaveAttribute('aria-pressed', 'true', { timeout: 20_000 });
  await shot(page, 'lab-picked');
  await expect(page.locator('body')).not.toContainText('unknown model');
});

test("lab's settings page: MAIN's block loads lab's MAIN though its id is not its name (12-26 sigyn)", async ({
  page,
}) => {
  await open(page, 'main-lab'); // the cookie
  await page.goto('/roots/lab/settings');
  const main = page.getByTestId('main-block');
  await expect(main.getByTestId('engine-note')).toBeVisible({ timeout: 20_000 });
  await shot(page, 'lab-root-page');
  await expect(main).toHaveAttribute('data-main-slug', 'main-lab');
  await expect(main).not.toContainText("couldn't load this session");
  // lab's own models, one line for each: the repeated one once, not home's glm-5.3
  await page.goto('/roots/lab/models/main');
  await expect(page.getByTestId('choice')).toHaveCount(2, { timeout: 20_000 });
  await expect(page.getByTestId('use-models')).toContainText('glm-5.3-flash');
  await expect(page.getByTestId('use-models')).toContainText('qwen4-35b');
});

test('home: a provider that repeats the upstream is one group, and a session saved on it shows its chip (12-26)', async ({
  page,
}) => {
  const brain = process.env.PW_HOME_BRAIN || '';
  const made = await (
    await page.request.post(`${brain}/session`, { data: { title: 'twin probe', agent: 'build' } })
  ).json();
  await page.request.post(`${brain}/api/session/${made.id}/engine`, { data: { engine: 'root' } });
  // the prefixed name is still taken, as roles and sessions have it saved
  const set = await page.request.post(`${brain}/api/session/${made.id}/model`, {
    data: { model: { id: 'glm-5.3-flash', providerID: 'again' } },
  });
  expect(set.status()).toBe(204);
  await open(page, 'twin-probe');
  const groups = page.getByTestId('runs-on-providers').locator('.oz-pgrp');
  await expect(groups.first()).toBeVisible({ timeout: 20_000 });
  await shot(page, 'home-twin');
  await expect(groups.locator('.oz-pl > span:first-child')).toHaveText(['Mac again']);
  await expect(groups.locator('.oz-chips button', { hasText: /^glm-5\.3-flash/ })).toHaveCount(1);
  await expect(groups.locator('.oz-chips button', { hasText: /^glm-5\.3-flash/ })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
});

test('home: the role editor lists the repeated model once, picked for a role saved on it (12-26)', async ({
  page,
}) => {
  const brain = process.env.PW_HOME_BRAIN || '';
  const put = await page.request.put(`${brain}/agent/build`, {
    data: { harness: 'root', model: 'again/glm-5.3-flash' },
  });
  expect(put.ok(), 'the prefixed name is still taken').toBeTruthy();
  await open(page, 'main'); // the cookie
  await page.goto('/roots/home/roles/build');
  await page.getByTestId('model-pick').click({ timeout: 20_000 });
  const rows = page.getByTestId('block-model').getByTestId('picker-list').locator('button');
  const flash = rows.filter({ hasText: /glm-5\.3-flash(?!-think)/ });
  await expect(flash).toHaveCount(1);
  await expect(flash).toHaveAttribute('aria-pressed', 'true');
  await shot(page, 'home-role');
});

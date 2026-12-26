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
  // its models: one group, loki's, with its one model (the one it runs)
  const groups = block.getByTestId('runs-on-providers').locator('.oz-pgrp');
  await expect(groups).toHaveCount(1);
  await expect(groups.first().locator('.oz-pl > span').first()).toHaveText('loki');
  const models = groups.first().locator('.oz-chips button');
  await expect(models).toHaveText(['qwen3.8-27b-uncensored']);
  await expect(models.first()).toHaveAttribute('aria-pressed', 'true');
  await expect(block.getByTestId('engine-note')).toHaveText('locked: MAIN always runs on the root');
  // the model block: loki's model, as the default
  const pick = page.locator('section.oz-blk:has(> h2:text-is("model")) .oz-pick');
  await expect(pick).toContainText('yggdrasil/qwen3.8-27b-uncensored');
  // nothing of home's anywhere on the page
  const text = await page.locator('main, body').first().innerText();
  for (const home of ['glm', 'z.ai', 'Claude Code', 'Antigravity', 'opencode', 'Codex']) {
    expect(text, `home's ${home} on loki's settings`).not.toContain(home);
  }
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
  await open(page, 'main-lab');
  const block = page.locator('section.oz-blk:has(> h2:text-is("model"))');
  const pick = block.locator('.oz-pick');
  await expect(pick).toContainText('yggdrasil/glm-5.3-flash', { timeout: 20_000 });
  await pick.click();
  const row = block.locator('.oz-mlist button', { hasText: 'qwen4-35b' });
  await shot(page, 'lab-list');
  // home has no such model: the pick is lab's to judge, not home's
  await row.click();
  await expect(pick).toContainText('qwen4-35b');
  await shot(page, 'lab-picked');
  expect((await pick.innerText()).match(/\S*qwen4-35b/)?.[0]).toBe('omlx/qwen4-35b');
  await expect(page.locator('body')).not.toContainText('unknown model');
});

test("lab's settings page: MAIN's block loads lab's MAIN though its id is not its name (12-26 sigyn)", async ({
  page,
}) => {
  await open(page, 'main-lab'); // the cookie
  await page.goto('/roots/lab/settings');
  const main = page.getByTestId('main-block');
  await expect(main.getByTestId('runs-on-providers')).toBeVisible({ timeout: 20_000 });
  await shot(page, 'lab-root-page');
  await expect(main).toHaveAttribute('data-main-slug', 'main-lab');
  // the group wears lab's name, not its id
  await expect(main.locator('.oz-pgrp .oz-pl > span').first()).toHaveText('lab');
  // lab's own models, as one group: not home's
  await expect(main.locator('.oz-pgrp .oz-chips button')).toHaveText([
    'glm-5.3-flash',
    'omlx/qwen4-35b',
  ]);
  await expect(main).not.toContainText("couldn't load this session");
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

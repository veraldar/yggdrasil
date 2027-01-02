import { join } from 'path';
import { type Page, expect, test } from '@playwright/test';

/**
 * Settings v2 at 390 px on a fake hub brain (playwright.settings-v2.config.ts; nothing live):
 * home A1→A2→A3→A4 (add)→A5→A6→A7→A8→A9→A10, one joined root H1→H6, an old root (thor-old: no
 * /harness, no GET /agent) and an off one (loki), the /agents redirects; models by use (the `models`
 * block, each use's page, the providers and a provider's page, MAIN's block). Shots: PW_SHOTS=<dir>.
 */
const SHOTS = process.env.PW_SHOTS || '';
const BRAIN = `http://127.0.0.1:${process.env.SV2_BRAIN_PORT || 18602}`;

async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });
}
/** a page of models by use is also held to the small phone's width, and shot at both */
async function shots(page: Page, name: string) {
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await noOverflow(page, `${name} at ${width}px`);
    await shot(page, `${name}-${width}`);
  }
}
async function noOverflow(page: Page, label: string) {
  const { sw, cw } = await page.evaluate(() => ({
    sw: document.documentElement.scrollWidth,
    cw: document.documentElement.clientWidth,
  }));
  expect(sw, `${label}: horizontal overflow`).toBeLessThanOrEqual(cw);
}
const brainLog = async (page: Page) =>
  (await (await page.request.get(`${BRAIN}/__log`)).json()) as string[];

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ request }) => {
  await request.get(`${BRAIN}/__reset`);
});

test('home: settings → harnesses → root → add provider → program → may use', async ({ page }) => {
  // A1 — the engines block is gone; harnesses › and roles › are rows
  await page.goto('/settings');
  await expect(page.getByTestId('harnesses-link')).toHaveAttribute('href', '/roots/omarchy/harnesses');
  await expect(page.getByTestId('agents-link')).toHaveAttribute('href', '/roots/omarchy/roles');
  await expect(page.getByText('engines', { exact: false })).toHaveCount(0);
  await noOverflow(page, 'A1');
  await shot(page, 'A1-settings');

  // A2 — the harness list
  await page.getByTestId('harnesses-link').click();
  await expect(page).toHaveURL(/\/roots\/omarchy\/harnesses$/);
  await expect(page.getByTestId('root-provider-names')).toHaveText(
    "runs on omarchy's own providers: z.ai · Mac oMLX"
  );
  const claude = page.locator('[data-testid="harness-row"][data-harness="claude"]');
  await expect(claude.getByTestId('harness-state')).toHaveText('signed in · Claude account');
  const codex = page.locator('[data-testid="harness-row"][data-harness="codex"]');
  await expect(codex.getByTestId('harness-state')).toHaveText('not signed in · codex login');
  // 12-30: GitHub's Copilot sits beside the others
  const copilot = page.locator('[data-testid="harness-row"][data-harness="copilot"]');
  await expect(copilot).toContainText('Copilot');
  await expect(copilot.getByTestId('harness-state')).toHaveText('signed in · GitHub account');
  await expect(page.getByTestId('may-use-claude')).toHaveText('may use · on');
  await expect(page.getByTestId('harness-absent')).toHaveCount(0); // all five are installed on omarchy
  // A8 — a role on a harness that is not signed in says it will not start
  await expect(page.getByTestId('stuck-roles').getByTestId('role-warn')).toHaveText(
    'oracle will not start: Codex is not signed in on this host'
  );
  await noOverflow(page, 'A2');
  await shot(page, 'A2-harnesses');

  // A3 — root's providers
  await page.getByTestId('harness-root').click();
  await expect(page).toHaveURL(/\/harnesses\/root$/);
  await expect(page.getByTestId('root-default-model')).toHaveText('glm-5.3-flash');
  const rows = page.getByTestId('provider-row');
  // the Mac's server is saved twice (start file and by hand): one line, under the saved name
  await expect(rows).toHaveCount(2);
  await expect(rows.first().getByTestId('provider-line')).toHaveText('api.z.ai');
  await expect(rows.nth(1)).toContainText('Mac oMLX');
  await expect(rows.nth(1).getByTestId('provider-line')).toHaveText('192.168.50.1:8000 · on the Mac');
  await expect(rows.nth(1)).toContainText('LAN');
  await expect(rows.nth(1)).toContainText('reachable ✓');
  await noOverflow(page, 'A3');
  await shot(page, 'A3-root-providers');

  // A4 — add provider: a preset fills name + type + url; check & save
  await page.getByTestId('add-provider-btn').click();
  await page.getByTestId('preset-openrouter').click();
  await expect(page.getByTestId('provider-name')).toHaveValue('openrouter');
  await expect(page.getByTestId('provider-url')).toHaveValue('https://openrouter.ai/api/v1');
  await expect(page.getByTestId('api-openai')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('provider-key').fill('sk-or-secret-1234');
  await noOverflow(page, 'A4');
  await shot(page, 'A4-add-provider');
  await page.getByTestId('provider-save').click();
  await expect(page.getByTestId('provider-saved')).toHaveText('saved on omarchy · reachable ✓ (42ms)');
  await expect(page.getByTestId('provider-row')).toHaveCount(3);
  // the key went to omarchy's provider route, as a PUT through the hub brain — nowhere else
  const puts = (await brainLog(page)).filter((l) => l.startsWith('PUT /root/omarchy/provider'));
  expect(puts).toHaveLength(1);
  expect(puts[0]).toContain('"type":"openrouter"');
  expect(puts[0]).toContain('sk-or-secret-1234');

  // A5 — a tap opens the provider's own page; edit then delete (two taps), back on the list
  await page.locator('[data-testid="provider-row"][data-provider="openrouter"] a').click();
  await expect(page).toHaveURL(/\/roots\/omarchy\/providers\/openrouter$/);
  await page.getByTestId('provider-edit-btn').click();
  await expect(page.getByTestId('provider-key')).toHaveAttribute('placeholder', /leave blank/);
  await page.getByTestId('provider-delete').click();
  await expect(page.getByTestId('provider-delete')).toHaveText('tap again to delete');
  await page.getByTestId('provider-delete').click();
  await expect(page).toHaveURL(/\/harnesses\/root$/);
  await expect(page.getByTestId('provider-saved')).toHaveText('openrouter removed from omarchy');
  await expect(page.getByTestId('provider-row')).toHaveCount(2);
  expect((await brainLog(page)).some((l) => l === 'DELETE /root/omarchy/provider/openrouter')).toBe(true);

  // A6 — one program, everything on one screen
  await page.goto('/roots/omarchy/harnesses');
  await page.getByTestId('harness-claude').click();
  await expect(page).toHaveURL(/\/harnesses\/claude$/);
  await expect(page.getByTestId('harness-status')).toHaveText('signed in · Claude account');
  await expect(page.getByTestId('sign-in-hint')).toContainText('claude → /login');
  await expect(page.getByTestId('harness-roles')).toContainText('8 roles run on it here: ');
  await expect(page.getByTestId('shares-row')).toHaveText('omarchy-lab · same host, same account, same quota');
  await noOverflow(page, 'A6');
  await shot(page, 'A6-claude');

  // A6 — the default model: every model this root lists, nothing saved until one is tapped
  const saves = async () => (await brainLog(page)).filter((l) => l.startsWith('PUT /root/omarchy/engine/claude'));
  const pick = page.getByTestId('harness-model');
  await expect(pick).toHaveText('its own pick → claude-opus-5-6');
  await expect(page.getByTestId('own-models')).toContainText('lead opus-think-high');
  await pick.click();
  for (const m of ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'haiku'])
    await expect(page.getByTestId(`harness-model-${m}`)).toBeVisible();
  await expect(page.getByTestId('harness-model-opus-think-high')).toHaveCount(0);
  await noOverflow(page, 'A6 models open');
  await shot(page, 'A6-claude-models');
  expect(await saves()).toEqual([]);
  await page.getByTestId('harness-model-claude-sonnet-5-6').click();
  await expect(page.getByTestId('model-saved')).toHaveText('default model: claude-sonnet-5-6');
  await expect(pick).toHaveText('claude-sonnet-5-6');
  expect(await saves()).toEqual(['PUT /root/omarchy/engine/claude {"model":"claude-sonnet-5-6"}']);
  // kept, and this root's only: the lab's page still shows its own
  await page.reload();
  await expect(pick).toHaveText('claude-sonnet-5-6');
  await page.goto('/roots/omarchy-lab/harnesses/claude');
  await expect(pick).toHaveText('its own pick → claude-opus-5-6');
  await page.goto('/roots/omarchy/harnesses/claude');

  // A7 — turning it off asks first, naming the roles
  await page.getByTestId('may-use-claude').click();
  await expect(page.getByTestId('may-use-sheet')).toBeVisible();
  await expect(page.getByTestId('may-use-sheet-roles')).toHaveText(
    '8 roles run on it here. They will not start until you give each one another harness in roles.'
  );
  await shot(page, 'A7-may-use-off');
  await page.getByTestId('may-use-cancel').click();
  await expect(page.getByTestId('may-use-sheet')).toHaveCount(0);
  await expect(page.getByTestId('may-use-claude')).toHaveText('on');
  await page.getByTestId('may-use-claude').click();
  await page.getByTestId('may-use-off').click();
  await expect(page.getByTestId('may-use-claude')).toHaveText('off');
  expect((await brainLog(page)).some((l) => l.startsWith('PUT /root/omarchy/harness/claude/may-use {"on":false}'))).toBe(true);
  // roles now say why they will not start
  await page.goto('/roots/omarchy/roles');
  await expect(page.locator('[data-testid="role-row"][data-role="build"] [data-testid="role-warn"]')).toContainText(
    'build will not start: Claude Code · may use is off'
  );
  // back on
  await page.goto('/roots/omarchy/harnesses/claude');
  await page.getByTestId('may-use-claude').click();
  await expect(page.getByTestId('may-use-claude')).toHaveText('on');
});

test('home: roles list and the full editor (A9 A10)', async ({ page }) => {
  await page.goto('/roots/omarchy/roles');
  await expect(page.getByTestId('role-row')).toHaveCount(12);
  // MAIN's model and think are home's own here (it runs on the Mac and thinks auto): that role is "set here"
  await expect(page.getByTestId('roles-count')).toHaveText('12 · 1 set here');
  const build = page.locator('[data-testid="role-row"][data-role="build"]');
  await expect(build.getByTestId('role-state')).toHaveText('default');
  await expect(build.getByTestId('role-line')).toHaveText('Claude Code · sonnet-think-high');
  await expect(page.locator('[data-testid="role-row"][data-role="coordinator"]')).toContainText('main');
  await expect(page.getByTestId('defaults-note')).toContainText('never a key');
  await noOverflow(page, 'A9');
  await shot(page, 'A9-roles');

  await build.locator('a').click();
  await expect(page).toHaveURL(/\/roots\/omarchy\/roles\/build$/);
  for (const f of ['harness', 'model', 'fallback', 'prompt'] as const)
    await expect(page.getByTestId(`tag-${f}`)).toHaveAttribute('data-state', 'default');
  await expect(page.getByTestId('harness-chip-claude')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('fallback-row')).toHaveCount(1);
  await expect(page.getByTestId('fallback-row')).toContainText('Antigravity');
  await noOverflow(page, 'A10');
  await shot(page, 'A10-role-build');

  // a role can run on Copilot, on one of its models (picked, not saved)
  await page.getByTestId('harness-chip-copilot').click();
  await expect(page.getByTestId('harness-chip-copilot')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('model-pick').click();
  await expect(page.getByTestId('picker-list').getByRole('button', { name: /claude-haiku-4.5/ })).toBeVisible();
  await page.getByTestId('picker-list').getByRole('button', { name: /gpt-6-astra/ }).click();
  await expect(page.getByTestId('model-pick')).toContainText('gpt-6-astra');
  await noOverflow(page, 'A10-copilot');
  await shot(page, 'A10-copilot');
  await page.reload();
  await expect(page.getByTestId('harness-chip-claude')).toHaveAttribute('aria-pressed', 'true');

  // change the model → save → the block says "set here · reset"; reset puts it back
  await page.getByTestId('model-pick').click();
  await page.getByTestId('picker-list').getByRole('button', { name: /^opus$/ }).click();
  await page.getByTestId('role-save').click();
  await expect(page.getByTestId('role-saved')).toHaveText('saved on omarchy');
  await expect(page.getByTestId('tag-model')).toHaveAttribute('data-state', 'set here');
  await expect(page.getByTestId('reset-model')).toBeVisible();
  await shot(page, 'A10-set-here');
  await page.getByTestId('reset-model').click();
  await expect(page.getByTestId('tag-model')).toHaveAttribute('data-state', 'default');
  await expect(page.getByTestId('model-pick')).toContainText('sonnet-think-high');

  // make default: omarchy-lab set its own build model (opus) → it keeps it, hub takes it; old / off roots are named
  await page.getByTestId('model-pick').click();
  await page.getByTestId('picker-list').getByRole('button', { name: /^sonnet$/ }).click();
  await page.getByTestId('make-default').click();
  await expect(page.getByTestId('defaults-note')).toContainText('now the default on omarchy · hub');
  await expect(page.getByTestId('defaults-note')).toContainText('omarchy-lab keeps its own (set here)');
  await expect(page.getByTestId('defaults-note')).toContainText('not reached: ');
  const log = await brainLog(page);
  expect(log.some((l) => l.startsWith('PUT /defaults/role/build') && l.includes('"apply":true') && l.includes('"model":"sonnet"'))).toBe(true);
  // reset to default (all fields) is back to what the defaults said before
  await page.getByTestId('reset-all').click();
  await expect(page.getByTestId('defaults-note')).toHaveText('back to my defaults');
});

test('a policy refusal shows inline; a role the root lacks is added from my defaults', async ({ page }) => {
  await page.goto('/roots/omarchy/roles/lead');
  await page.getByTestId('fallback-add-btn').click();
  // the chain never offers the root
  await expect(page.getByTestId('fallback-picker')).not.toContainText('root /');
  await expect(page.getByTestId('fallback-picker').getByRole('button', { name: /Copilot \/ gpt-6-astra/ })).toBeVisible();
  await page.getByTestId('fallback-picker').getByRole('button', { name: /Codex \/ gpt-6.3-astra/ }).click();
  await page.getByTestId('role-save').click();
  await expect(page.getByTestId('role-refused')).toContainText("codex/gpt-6.3-astra cannot sit in this role's fallback");
  await shot(page, 'A10-refused');

  await page.goto('/roots/omarchy-lab/roles');
  await expect(page.getByTestId('role-row')).toHaveCount(11);
  await expect(page.getByTestId('role-missing')).toContainText('scout');
  await expect(page.getByTestId('role-missing')).toContainText('not on this root');
  await shot(page, 'L-roles-missing');
  await page.getByTestId('role-add-scout').click();
  await expect(page.getByTestId('role-row')).toHaveCount(12);
  await expect(page.getByTestId('role-missing')).toHaveCount(0);
});

test('joined root hub: the same screens, the facts differ (H1–H6)', async ({ page }) => {
  await page.goto('/roots/hub/settings');
  // a joined root wears its own world
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'divergence');
  await expect(page.getByTestId('harnesses-link')).toBeVisible();
  await expect(page.getByTestId('roles-link')).toBeVisible();
  await expect(page.getByText('engines', { exact: false })).toHaveCount(0);
  await noOverflow(page, 'H1');
  await shot(page, 'H1-hub-settings');

  await page.getByTestId('harnesses-link').click();
  await expect(page.getByTestId('harness-row')).toHaveCount(2); // root + Claude Code
  await expect(page.getByTestId('harness-absent')).toHaveText(
    'Antigravity · Copilot · Codex · opencode — not installed for this account'
  );
  await expect(page.getByTestId('root-provider-names')).toHaveText("runs on hub's own providers: z.ai");
  await noOverflow(page, 'H2');
  await shot(page, 'H2-hub-harnesses');

  await page.getByTestId('harness-root').click();
  await expect(page.getByTestId('provider-row')).toHaveCount(1);
  await expect(page.getByTestId('providers-block')).toContainText('kept on hub');
  await shot(page, 'H3-hub-root');

  await page.goto('/roots/hub/roles');
  await expect(page.getByTestId('role-row')).toHaveCount(12);
  await expect(page.getByTestId('roles-count')).toHaveText('12 · same on every root');
  // oracle runs on Codex, which hub lacks
  await expect(page.locator('[data-testid="role-row"][data-role="oracle"] [data-testid="role-warn"]')).toHaveText(
    'oracle will not start: Codex is not on this host'
  );
  await noOverflow(page, 'H5');
  await shot(page, 'H5-hub-roles');

  await page.locator('[data-testid="role-row"][data-role="build"] a').click();
  await expect(page.getByTestId('harness-chip-antigravity')).toContainText('not here');
  await expect(page.getByTestId('harness-chip-antigravity')).toBeDisabled();
  await expect(page.getByTestId('fallback-skipped')).toHaveText('not here · skipped');
  await expect(page.getByTestId('tag-model')).toHaveAttribute('data-state', 'default');
  await noOverflow(page, 'H6');
  await shot(page, 'H6-hub-build');

  // L6 — omarchy-lab: its own build model says "set here", Codex / opencode "may use off"
  await page.goto('/roots/omarchy-lab/roles/build');
  await expect(page.getByTestId('tag-model')).toHaveAttribute('data-state', 'set here');
  await expect(page.getByTestId('harness-chip-codex')).toContainText('may use off');
  await expect(page.getByTestId('harness-chip-opencode')).toContainText('may use off');
  await noOverflow(page, 'L6');
  await shot(page, 'L6-lab-build');
});

test('an old root and an off root: one plain line, never a bare error', async ({ page }) => {
  // thor-old: no GET /harness → rows from its settings, "needs an update" for the sign-ins only
  await page.goto('/roots/thor-old/harnesses');
  await expect(page.getByTestId('harness-claude')).toBeVisible();
  await expect(page.getByTestId('needs-update')).toHaveText('thor-old needs an update for this');
  await shot(page, 'T-old-harnesses');
  await page.getByTestId('may-use-claude').click();
  await page.getByTestId('may-use-off').click();
  await expect(page.getByTestId('save-error')).toHaveText('thor-old needs an update for this');
  // its roles list works from the settings snapshot; its editor says it needs an update
  await page.goto('/roots/thor-old/roles/build');
  await expect(page.getByTestId('needs-update')).toHaveText('thor-old needs an update for this');
  await expect(page.getByTestId('last-known')).toBeVisible();
  await shot(page, 'T-old-role');
  // its providers
  await page.goto('/roots/thor-old/harnesses/root');
  await expect(page.getByTestId('needs-update')).toHaveText('thor-old needs an update for this');

  // loki is off: last known, read-only
  await page.goto('/roots/loki/roles/build');
  await expect(page.getByTestId('root-off')).toHaveText('loki is off: last known');
  await expect(page.getByTestId('last-known')).toBeVisible();
  await shot(page, 'L-off-role');
});

test('/agents moved under the home root', async ({ page }) => {
  await page.goto('/agents');
  await expect(page).toHaveURL(/\/roots\/omarchy\/roles$/);
  await page.goto('/agents/build');
  await expect(page).toHaveURL(/\/roots\/omarchy\/roles\/build$/);
  await expect(page.getByTestId('role-editor')).toBeVisible();
});

/** the speech server of the rig is the fake brain on loopback; on the page it stands on the Mac, as at home */
async function speechOnTheMac(page: Page) {
  await page.route('**/api/voices**', async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), host: '192.168.50.1' } });
  });
}
const use = (page: Page, id: string) => page.getByTestId(`use-${id}`);
const model = (page: Page, id: string) => use(page, id).getByTestId('use-model');
const where = (page: Page, id: string) => use(page, id).getByTestId('use-where');
const choice = (page: Page, id: string) => page.locator(`[data-testid="choice"][data-model="${id}"]`);
const puts = async (page: Page, start: string) => (await brainLog(page)).filter((l) => l.startsWith(start));

test('F1: one models block on both settings pages, a line per use; no models key, no voice block', async ({ page }) => {
  await page.request.get(`${BRAIN}/__reset`);
  await speechOnTheMac(page);
  await page.goto('/settings');
  const block = page.getByTestId('models-block');
  await expect(block).toHaveAttribute('data-state', 'ok');
  await expect(model(page, 'main')).toHaveText('qwen4-35b-uncensored');
  await expect(where(page, 'main')).toHaveText('on the Mac · Mac oMLX');
  await expect(use(page, 'main').getByRole('link')).toHaveAttribute('href', '/roots/omarchy/models/main');
  await expect(use(page, 'roles').getByRole('link')).toHaveAttribute('href', '/roots/omarchy/roles');
  await expect(model(page, 'stt')).toHaveText('Qwen3-ASR-1.7B-8bit');
  await expect(where(page, 'stt')).toHaveText('on the Mac · Mac oMLX');
  await expect(model(page, 'tts-en')).toHaveText('Kokoro-82M-bf16 · voice af_heart');
  await expect(model(page, 'tts-fr')).toHaveText('Qwen3-TTS-12Hz-1.7B-Elise · voice elise');
  await expect(model(page, 'decision')).toHaveText('same as MAIN');
  await expect(where(page, 'decision')).toHaveText('on: MAIN thinks auto');
  for (const id of ['rollup', 'card', 'hello']) await expect(model(page, id)).toHaveText('same as MAIN');
  // the order of the storyboard's F1
  expect(await block.locator('li[data-testid^="use-"]').evaluateAll((l) => l.map((e) => e.getAttribute('data-testid')))).toEqual(
    ['main', 'roles', 'stt', 'tts-en', 'tts-fr', 'decision', 'rollup', 'card', 'hello'].map((i) => `use-${i}`)
  );
  await expect(page.getByTestId('models-link')).toHaveCount(0);
  await expect(page.getByTestId('voice-block')).toHaveCount(0);
  await shots(page, 'F1-home');

  // a joined root: its own models; voice to text is home's to set; it thinks "long", so no first look
  await page.goto('/roots/omarchy-lab/settings');
  await expect(page.getByTestId('models-block')).toHaveAttribute('data-state', 'ok');
  await expect(model(page, 'main')).toHaveText('glm-5.3-flash');
  await expect(where(page, 'main')).toHaveText('z.ai');
  await expect(where(page, 'decision')).toHaveText('off: MAIN thinks “long”');
  await expect(where(page, 'stt')).toContainText('set on omarchy');
  await expect(use(page, 'stt').getByRole('link')).toHaveCount(0);
  await expect(use(page, 'tts-en').getByRole('link')).toHaveAttribute('href', '/roots/omarchy-lab/models/tts-en');
  await expect(page.getByTestId('models-link')).toHaveCount(0);
  await expect(page.getByTestId('root-info-block')).toContainText('glm-5.3-flash');
  await shots(page, 'F1-lab');

  // a root whose room has its own voice-to-text shows that one
  await page.goto('/roots/hub/settings');
  await expect(model(page, 'stt')).toHaveText('cohere-2-nano');
});

test('F2: a pick shows on the settings page; "same as MAIN" stores nothing; the old address leads here', async ({ page }) => {
  await page.request.get(`${BRAIN}/__reset`);
  await speechOnTheMac(page);
  await page.goto('/settings');
  await use(page, 'decision').getByRole('link').click();
  await expect(page).toHaveURL(/\/roots\/omarchy\/models\/decision$/);
  await expect(page.getByTestId('use-state')).toHaveText('on: MAIN thinks auto');
  await expect(page.getByTestId('use-models')).toContainText('Mac oMLX');
  await expect(choice(page, 'same').getByRole('button')).toHaveAttribute('aria-pressed', 'true');
  // not measured under today's prompt: the time only
  await expect(choice(page, 'same')).toContainText('qwen4-35b-uncensored · 0.8 s');
  await expect(choice(page, 'omlx/elephant-1-9B')).toContainText('not loaded');
  await expect(choice(page, 'omlx/elephant-1-9B')).toContainText('0.6 s · takes 5 GB more');
  await expect(page.getByTestId('use-models')).not.toContainText('right ');
  await shots(page, 'F2-decision');
  await choice(page, 'omlx/elephant-1-9B').getByRole('button').click();
  await expect(choice(page, 'omlx/elephant-1-9B').getByRole('button')).toHaveAttribute('aria-pressed', 'true');
  expect(await puts(page, 'PUT /root/omarchy/uses/')).toEqual(['PUT /root/omarchy/uses/decision {"model":"omlx/elephant-1-9B"}']);
  await page.goBack();
  await expect(model(page, 'decision')).toHaveText('elephant-1-9B');
  await use(page, 'decision').getByRole('link').click();
  await choice(page, 'same').getByRole('button').click();
  await expect(choice(page, 'same').getByRole('button')).toHaveAttribute('aria-pressed', 'true');
  expect((await puts(page, 'PUT /root/omarchy/uses/decision')).at(-1)).toBe('PUT /root/omarchy/uses/decision {"model":null}');

  // text, MAIN: no "same as MAIN"; one that does not fit cannot be picked, one that needs room can and says so
  await page.goto('/roots/omarchy/models/main');
  await expect(choice(page, 'omlx/qwen4-35b-uncensored').getByRole('button')).toHaveAttribute('aria-pressed', 'true');
  await expect(choice(page, 'same')).toHaveCount(0);
  await expect(choice(page, 'omlx/big-120b').getByRole('button')).toBeDisabled();
  await expect(choice(page, 'omlx/big-120b')).toContainText('too large for this server');
  const long = choice(page, 'omlx/a-model-with-a-very-long-name-that-must-not-push-the-page-wide-60B-8bit');
  await expect(long).toContainText('another model has to leave first');
  await expect(long.getByRole('button')).toBeEnabled();
  await shots(page, 'F2-main');
  await long.getByRole('button').click();
  await expect(long.getByRole('button')).toHaveAttribute('aria-pressed', 'true');
  await page.goto('/settings');
  await expect(model(page, 'main')).toContainText('a-model-with-a-very-long-name');
  await noOverflow(page, 'F1 long name');

  // the models page's old address is the settings page's block
  await page.goto('/roots/omarchy-lab/models');
  await expect(page).toHaveURL(/\/roots\/omarchy-lab\/settings#models$/);
  await page.goto('/roots/omarchy/models');
  await expect(page).toHaveURL(/\/settings#models$/);
  await expect(page).not.toHaveURL(/\/roots\//);
  await page.goto('/roots/omarchy/models/nonsense');
  await expect(page).toHaveURL(/\/roots\/omarchy\/settings#models$/);
});

test('F2 voice to text: picked on home, read on every other root', async ({ page }) => {
  await page.request.get(`${BRAIN}/__reset`);
  await speechOnTheMac(page);
  await page.goto('/roots/omarchy/models/stt');
  await expect(choice(page, 'same').getByRole('button')).toHaveAttribute('aria-pressed', 'true');
  await expect(choice(page, 'same')).toContainText('Qwen3-ASR-1.7B-8bit');
  await shots(page, 'F2-stt');
  await choice(page, 'omlx/parakeet-tdt-0.6b').getByRole('button').click();
  await expect(choice(page, 'omlx/parakeet-tdt-0.6b').getByRole('button')).toHaveAttribute('aria-pressed', 'true');
  expect(await puts(page, 'PUT /root/omarchy/uses/stt')).toEqual(['PUT /root/omarchy/uses/stt {"model":"omlx/parakeet-tdt-0.6b"}']);
  await page.goto('/settings');
  await expect(model(page, 'stt')).toHaveText('parakeet-tdt-0.6b');

  await page.goto('/roots/omarchy-lab/models/stt');
  await expect(page.getByTestId('stt-elsewhere')).toHaveText('set on omarchy');
  await expect(page.getByTestId('use-models')).toContainText('parakeet-tdt-0.6b');
  await expect(page.getByTestId('use-models').getByRole('button')).toBeDisabled();
});

test('F2 voices per language: the voice decides the model; "same as home" is the first choice', async ({ page }) => {
  await page.request.get(`${BRAIN}/__reset`);
  await page.goto('/roots/omarchy/models/tts-en');
  await expect(page.getByTestId('voice-now-en')).toHaveText('af_heart');
  await expect(page.getByTestId('voice-model')).toHaveText('Kokoro-82M-bf16');
  await expect(page.getByTestId('voice-opt-en-home')).toHaveText('default · af_heart');
  await expect(page.getByTestId('voice-list-en').getByRole('button')).toHaveCount(7);
  await page.getByTestId('voice-opt-en-bf_emma').click();
  await expect(page.getByTestId('voice-now-en')).toHaveText('bf_emma');
  expect(await puts(page, 'PUT /root/omarchy/voice')).toEqual(['PUT /root/omarchy/voice {"voice":{"en":"bf_emma"}}']);
  await shots(page, 'F2-voice-en');

  await page.goto('/roots/omarchy/models/tts-fr');
  await expect(page.getByTestId('voice-model')).toHaveText('Qwen3-TTS-12Hz-1.7B-Elise');
  await shots(page, 'F2-voice-fr');
  await page.getByTestId('voice-opt-fr-ff_siwis').click();
  await expect(page.getByTestId('voice-model')).toHaveText('Kokoro-82M-bf16');

  // a joined root that picked none speaks in home's
  await page.goto('/roots/hub/models/tts-en');
  await expect(page.getByTestId('voice-opt-en-home')).toHaveText('same as home · bf_emma');
  await expect(page.getByTestId('voice-opt-en-home')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('voice-now-en')).toHaveText('bf_emma');
  await page.getByTestId('voice-opt-en-am_michael').click();
  await expect(page.getByTestId('voice-now-en')).toHaveText('am_michael');
  await page.getByTestId('voice-opt-en-home').click();
  await expect(page.getByTestId('voice-now-en')).toHaveText('bf_emma');
  expect((await puts(page, 'PUT /root/hub/voice')).at(-1)).toBe('PUT /root/hub/voice {"voice":{"en":null}}');

  await page.goto('/roots/thor-old/models/tts-en');
  await expect(page.getByTestId('voice-note')).toHaveText('thor-old needs an update for this');
  await expect(page.getByTestId('voice-opt-en-home')).toBeDisabled();
});

test('F4: a provider’s page: where it runs, memory, every model with what it is for; MAIN’s stays', async ({ page }) => {
  await page.request.get(`${BRAIN}/__reset`);
  await speechOnTheMac(page);
  await page.goto('/roots/omarchy/harnesses/root');
  await shots(page, 'F3-providers');
  await page.locator('[data-testid="provider-row"][data-provider="omlx"] a').click();
  await expect(page).toHaveURL(/\/roots\/omarchy\/providers\/omlx$/);
  await expect(page.getByTestId('fact-runs-on')).toContainText('the Mac · 192.168.50.1:8000');
  await expect(page.getByTestId('provider-state')).toHaveText('reachable ✓');
  await expect(page.getByTestId('fact-memory')).toContainText('34 of 55 GB in use');
  const loaded = page.getByTestId('models-loaded').getByTestId('model-row');
  await expect(loaded).toHaveCount(3);
  await expect(loaded.filter({ hasText: 'qwen4-35b-uncensored' })).toContainText('used for: text, MAIN');
  await expect(loaded.filter({ hasText: 'Kokoro-82M' })).toContainText('used for: text to voice, english');
  await expect(loaded.filter({ hasText: 'Qwen3-ASR' })).toContainText('used for: voice to text');
  const could = page.getByTestId('models-could').getByTestId('model-row');
  await expect(could).toHaveCount(3);
  await expect(could.first()).toContainText('used for: text to voice, français');
  await expect(could.nth(1)).toContainText('not used by omarchy');
  const more = page.getByTestId('models-more');
  await expect(more.locator('summary')).toHaveText('+ 3 more ›');
  await more.locator('summary').click();
  await expect(more.getByTestId('model-row')).toHaveCount(3);
  await expect(more).toContainText('too large');
  await shots(page, 'F4-provider');

  // what MAIN runs on cannot be removed: the brain's own line
  await page.getByTestId('provider-edit-btn').click();
  await page.getByTestId('provider-delete').click();
  await page.getByTestId('provider-delete').click();
  await expect(page.getByTestId('provider-error')).toHaveText('MAIN runs on it');

  // the install provider alone (hub) is the start file's: a page with no edit
  await page.goto('/roots/hub/harnesses/root');
  await expect(page.getByTestId('provider-row')).toContainText('picked at install');
  await page.locator('[data-testid="provider-row"] a').click();
  await expect(page.getByTestId('provider-env')).toContainText("picked at install · set in hub's start file");
  await expect(page.getByTestId('provider-edit-btn')).toHaveCount(0);
});

test('F5: MAIN’s block has no model and no fallback; "think" is there', async ({ page }) => {
  await page.request.get(`${BRAIN}/__reset`);
  await page.goto('/settings');
  const main = page.getByTestId('main-block');
  const think = main.getByTestId('thinking');
  await expect(think.getByRole('button')).toHaveText(['off', 'short', 'medium', 'long', 'auto']);
  await expect(think.getByRole('button', { name: 'auto' })).toHaveAttribute('aria-pressed', 'true');
  await expect(main.getByTestId('runs-on-providers')).toHaveCount(0);
  await expect(main.getByTestId('session-fallback-block')).toHaveCount(0);
  await expect(main.locator('h2', { hasText: /^(model|if it runs out)$/ })).toHaveCount(0);
  await expect(main).not.toContainText('never falls back');
  await expect(main.getByTestId('engine-note')).toHaveText('locked: MAIN always runs on the root');
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await noOverflow(page, `F5 at ${width}px`);
    if (SHOTS) await main.screenshot({ path: join(SHOTS, `F5-main-${width}.png`) });
  }
  await think.getByRole('button', { name: 'long' }).click();
  await expect(think).toHaveAttribute('data-level', 'high');
  expect(await puts(page, 'PUT /root/omarchy/agent/coordinator')).toEqual([
    'PUT /root/omarchy/agent/coordinator {"variant":"high"}',
  ]);
  await page.reload();
  await expect(where(page, 'decision')).toHaveText('off: MAIN thinks “long”');
  await noOverflow(page, 'F5');

  // another root's MAIN: its own level, saved there; one whose server takes none says so
  await page.goto('/roots/omarchy-lab/settings');
  await page.getByTestId('main-block').getByTestId('thinking').getByRole('button', { name: 'short' }).click();
  await expect(page.getByTestId('thinking')).toHaveAttribute('data-level', 'low');
  await expect(page.getByTestId('thinking-note')).toHaveText('it thinks for up to 300 tokens, then it answers');
  expect(await puts(page, 'PUT /root/omarchy-lab/agent/coordinator')).toHaveLength(1);
  await page.goto('/roots/hub/settings');
  await expect(page.getByTestId('thinking').getByRole('button', { name: 'short' })).toBeDisabled();
  await expect(page.getByTestId('thinking-note')).toContainText('takes no thinking level');
});

test('models on an old root and an off one: MAIN’s model and the voices stay, one plain line', async ({ page }) => {
  await page.request.get(`${BRAIN}/__reset`);
  await page.goto('/roots/thor-old/settings');
  const block = page.getByTestId('models-block');
  await expect(block).toHaveAttribute('data-state', 'old');
  await expect(page.getByTestId('models-note')).toHaveText('thor-old needs an update for this');
  await expect(model(page, 'main')).toHaveText('glm-5.3-flash');
  await expect(use(page, 'main').getByRole('link')).toHaveCount(0);
  await expect(model(page, 'tts-en')).toContainText('voice af_heart');
  await expect(use(page, 'decision')).toHaveCount(0);
  await shots(page, 'F1-old');

  await page.goto('/roots/loki/settings');
  await expect(page.getByTestId('models-note')).toHaveText('loki is off: last known');
  await expect(use(page, 'main').getByRole('link')).toHaveCount(0);
  await expect(use(page, 'tts-en').getByRole('link')).toHaveCount(0);
  await shot(page, 'F1-off');
});

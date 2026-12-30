import { join } from 'path';
import { type Page, expect, test } from '@playwright/test';

/**
 * Settings v2 at 390 px on a fake hub brain (playwright.settings-v2.config.ts; nothing live):
 * home A1→A2→A3→A4 (add)→A5→A6→A7→A8→A9→A10, one joined root H1→H6, an old root (thor-old: no
 * /harness, no GET /agent) and an off one (loki), the /agents redirects. Shots: PW_SHOTS=<dir>.
 */
const SHOTS = process.env.PW_SHOTS || '';
const BRAIN = `http://127.0.0.1:${process.env.SV2_BRAIN_PORT || 18602}`;

async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });
}
async function noOverflow(page: Page, label: string) {
  const { sw, cw } = await page.evaluate(() => ({
    sw: document.documentElement.scrollWidth,
    cw: document.documentElement.clientWidth,
  }));
  expect(sw, `${label}: horizontal overflow at 390px`).toBeLessThanOrEqual(cw);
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
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('picked at install');
  await expect(rows.first().getByTestId('provider-line')).toHaveText(
    'anthropic API · api.z.ai/api/anthropic · key on omarchy'
  );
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

  // A5 — the install provider reads as a row; it is the start file's, so read-only
  await page.locator('[data-testid="provider-row"][data-provider="zai"] button').click();
  await expect(page.getByTestId('provider-env')).toContainText("picked at install · set in omarchy's start file");
  await shot(page, 'A5-install-provider');
  await page.getByTestId('provider-close').click();
  // edit then delete (two taps)
  await page.locator('[data-testid="provider-row"][data-provider="openrouter"] button').click();
  await expect(page.getByTestId('provider-key')).toHaveAttribute('placeholder', /leave blank/);
  await page.getByTestId('provider-delete').click();
  await expect(page.getByTestId('provider-delete')).toHaveText('tap again to delete');
  await page.getByTestId('provider-delete').click();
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
  await expect(page.getByTestId('roles-count')).toHaveText('12 · same on every root');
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

test('models: what is loaded, what could be, how fast; an old and an off root in one line', async ({ page }) => {
  await page.goto('/roots/omarchy-lab/settings');
  await page.getByTestId('models-link').click();
  await expect(page).toHaveURL(/\/roots\/omarchy-lab\/models$/);
  const mac = page.locator('[data-testid=model-server][data-host="192.168.50.1:8000"]');
  await expect(mac.getByTestId('models-loaded').getByTestId('model-row')).toHaveCount(2);
  const used = mac.getByTestId('models-loaded').getByTestId('model-row').first();
  await expect(used).toContainText('qwen4-35b-uncensored');
  await expect(used).toContainText('in use here');
  await expect(used).toContainText('llm · 21 GB · 256k context · loads in about 10 s');
  await expect(mac.getByTestId('models-could').getByTestId('model-row')).toHaveCount(3);
  await expect(mac.getByTestId('models-could')).toContainText('fits now');
  await expect(mac.getByTestId('models-could')).toContainText('needs room');
  await expect(mac.getByTestId('models-could')).toContainText('too large');
  await expect(mac.getByTestId('server-perf')).toContainText('34 GB of 78 GB');
  await expect(mac.getByTestId('server-perf')).toContainText('43 tokens/s');
  await expect(page.getByTestId('server-error')).toHaveText('10.0.0.9:11434 is not answering');
  // how long MAIN thinks: its own setting, saved on that root's coordinator and on nothing else
  const think = page.getByTestId('thinking');
  await expect(think.getByRole('button')).toHaveText(['off', 'short', 'medium', 'long', 'auto']);
  await expect(think.getByRole('button', { name: 'long' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('thinking-note')).toContainText('no limit');
  await think.getByRole('button', { name: 'short' }).click();
  await expect(think).toHaveAttribute('data-level', 'low');
  await expect(page.getByTestId('thinking-note')).toHaveText('it thinks for up to 300 tokens, then it answers');
  await expect(think.getByRole('button', { name: 'short' })).toHaveAttribute('aria-pressed', 'true');
  const saves = (await brainLog(page)).filter((l) => l.startsWith('PUT') && l.includes('/agent/coordinator'));
  expect(saves).toHaveLength(1);
  expect(saves[0]).toContain('/root/omarchy-lab/agent/coordinator');
  await page.reload();
  await expect(think).toHaveAttribute('data-level', 'low');
  await think.getByRole('button', { name: 'auto' }).click();
  await expect(page.getByTestId('thinking-note')).toContainText('ask and start nothing');
  await noOverflow(page, 'models');
  await shot(page, 'models-lab');

  await page.goto('/roots/hub/models');
  await expect(page.getByTestId('model-server')).toHaveCount(1);
  await expect(page.getByTestId('model-server')).toContainText('glm-5.3-flash');
  await expect(page.getByTestId('server-perf')).toHaveCount(0);
  // its model's server takes no level: nothing to press, and it says so
  await expect(page.getByTestId('thinking').getByRole('button', { name: 'short' })).toBeDisabled();
  await expect(page.getByTestId('thinking-note')).toContainText('takes no thinking level');

  await page.goto('/roots/thor-old/models');
  await expect(page.getByTestId('models-error')).toHaveText('thor-old needs an update for this');
  await page.goto('/roots/loki/models');
  await expect(page.getByTestId('models-error')).toHaveText('loki did not answer');

  await page.goto('/settings');
  await page.getByTestId('models-link').click();
  await expect(page).toHaveURL(/\/roots\/omarchy\/models$/);
  await expect(page.getByTestId('model-server')).toHaveCount(3);
});

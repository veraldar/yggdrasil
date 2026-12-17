import { devices, expect, test } from '@playwright/test';
import { OC } from './brain';

/** An existing role's default harness changes in the editor (owner 11-22: "I still can not change a
 *  agent type harness"). The harness picker (settings v2: the "harness" block of /roots/<home>/roles/<name>) was enabled for a new role only; the brain's
 *  upsert always took a harness change. Now: picked, saved, still there after a reload — and the
 *  model the editor sends is the NEW harness's own (the brain refuses one it does not offer).
 *  The coordinator stays on the root: the brain locks its harness, the picker says so.
 *  Twin only (e2e/GUARD.md): PW_BASE_URL = an app whose brain is E2E_OC_URL. */
test.use({ ...devices['Pixel 7'] });

const NAME = `e2e-harness-${Date.now().toString(36)}`;

test('an existing agent changes harness, and the change survives a reload', async ({
  page,
  request,
}) => {
  const made = await request.put(`${OC}/agent/${NAME}`, {
    data: { harness: 'root', description: 'e2e: harness change' },
  });
  expect(made.ok(), await made.text()).toBe(true);
  const brainAgent = async () => await (await request.get(`${OC}/agent/${NAME}`)).json();
  // settings v2: the role editor lives at /roots/<home>/roles/<name> (/agents/<name> forwards there)
  const runsOn = page.getByTestId('block-harness');
  const chip = (h: string) => page.getByTestId(`harness-chip-${h}`);
  try {
    await page.goto(`/agents/${NAME}`);
    await expect(chip('root')).toHaveAttribute('aria-pressed', 'true');
    await expect(chip('claude')).toBeEnabled();
    await expect(runsOn).toContainText(
      'a session can still take another harness in its own settings'
    );

    // root → Claude Code: saved with one of Claude Code's own models
    await chip('claude').tap();
    await expect(chip('claude')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('role-save').tap();
    await expect(page.getByTestId('role-saved')).toBeVisible();
    let a = await brainAgent();
    expect(a.harness).toBe('claude');
    expect(a.models_by_harness.claude).toContain(a.model || 'default');

    await page.reload();
    await expect(chip('claude')).toHaveAttribute('aria-pressed', 'true');
    await expect(chip('root')).toHaveAttribute('aria-pressed', 'false');

    // Claude Code → root: the root's served models, not Claude Code's
    await chip('root').tap();
    await page.getByTestId('role-save').tap();
    await expect(page.getByTestId('role-saved')).toBeVisible();
    a = await brainAgent();
    expect(a.harness).toBe('root');
    if (a.model) expect(a.models_by_harness.root).toContain(a.model);
    await page.reload();
    await expect(chip('root')).toHaveAttribute('aria-pressed', 'true');

    // the coordinator's harness is locked by the brain: the picker shows it, disabled
    await page.goto('/agents/coordinator');
    await expect(chip('root')).toHaveAttribute('aria-pressed', 'true');
    await expect(chip('claude')).toBeDisabled();
    await expect(page.getByTestId('locked-harness')).toBeVisible();
  } finally {
    await request.delete(`${OC}/agent/${NAME}`).catch(() => {});
  }
});

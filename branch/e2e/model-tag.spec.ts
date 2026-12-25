import { join } from 'path';
import { type Page, expect, test } from '@playwright/test';
import { tapMore } from './more-menu';

/** Owner 12-25: "we need a tag or something to see when opus/sonnet switch for sessions from 5.5 to
 *  5.6" — each row and the session's card name the exact model; a switch shows both for a day. */
const SHOTS = process.env.PW_SHOTS || '';
const HOUR = 3600_000;

type Runs = { role: string; engine: string; model: string; exact?: string; was?: string; since?: number };
const sess = (id: string, title: string, runs: Runs, n: number) => ({
  id, title, parentId: null, agent: runs.role, engine: runs.engine, runs, harness: null,
  model: { id: runs.model }, card: { status: 'done', headline: `${title}: the last headline of this session, long enough to be cut` },
  archived: false, updated: Date.now() - n * HOUR, userAt: Date.now() - n * HOUR, topicAt: Date.now() - n * HOUR,
  preview: 'x', lastRole: 'assistant', lastHasQ: false, lastAt: 1, msgs: 2, pending: false, state: 'idle',
});

async function serve(page: Page, list: () => ReturnType<typeof sess>[]) {
  await page.route(/\/api\/session(\?.*)?$/, (r) => r.fulfill({ json: list() }));
  await page.route(/\/api\/tree(\?.*)?$/, (r) => r.fulfill({ json: list() }));
}

test('the list names each session\'s model, a switch lights up, and the card says it too', async ({ page }) => {
  const claude = (exact: string, more = {}) => ({ role: 'lead', engine: 'claude', model: 'opus-think-high', exact, ...more });
  let settled = claude('claude-opus-5-5') as Runs;
  await serve(page, () => [
    sess('ses_a', 'voice lead', settled, 1),
    sess('ses_b', 'switched long ago', claude('claude-opus-5-6', { was: 'claude-opus-5-5', since: Date.now() - 30 * HOUR }), 2),
    sess('ses_c', 'a build', { role: 'build', engine: 'claude', model: 'claude-sonnet-5-6', exact: 'claude-sonnet-5-6' }, 3),
    sess('ses_d', 'a review on agy', { role: 'review', engine: 'antigravity', model: 'gemini-4-neon-high' }, 4),
    sess('ses_e', 'an older root', { role: 'fix', engine: 'claude', model: 'opus-think-high' }, 5),
  ]);
  await page.goto('/omarchy');
  const tag = (title: string) =>
    page.locator('.oz-row').filter({ hasText: title }).getByTestId('model-tag');
  await expect(tag('voice lead')).toHaveText('opus-5.5');
  await expect(tag('switched long ago')).toHaveText('opus-5.6');
  await expect(tag('a build')).toHaveText('sonnet-5.6');
  await expect(tag('a review on agy')).toHaveText('gemini-4-neon-high');
  await expect(tag('an older root')).toHaveText('opus');
  await expect(tag('voice lead')).not.toHaveClass(/sw/);
  // its next turn ran on 5.6: the list says so when it next refreshes (its key, or coming back to it)
  settled = claude('claude-opus-5-6', { was: 'claude-opus-5-5', since: Date.now() }) as Runs;
  await page.getByTestId('refresh-key').click();
  await expect(tag('voice lead')).toHaveText('opus-5.5 → opus-5.6');
  await expect(tag('voice lead')).toHaveClass(/sw/);
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(wide, 'no sideways scroll at 390 px').toBeLessThanOrEqual(0);
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'model-tag-list.png') });
  // the session's card
  await page.goto('/session/voice-lead?id=ses_a');
  const card = page.getByTestId('session-card');
  await tapMore(page, 'head-toggle'); // the details key is behind ⋮
  await expect(card.getByTestId('model-tag')).toHaveText('opus-5.5 → opus-5.6');
  const cut = await card.getByTestId('model-tag').evaluate((el) => el.scrollWidth > el.clientWidth);
  expect(cut, 'the card shows the whole tag').toBe(false);
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'model-tag-card.png') });
});

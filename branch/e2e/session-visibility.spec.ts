import { existsSync } from 'fs';
import { join } from 'path';
import { expect, test } from '@playwright/test';
import { type Brain, serveApp, standInBrain } from './fixtures/visibility-rig';

/**
 * SESSION-VISIBILITY (owner 11-30 15:34Z, hands-free with MAIN: "I don't see what you write.
 * I don't see if you are working"). Three app defects, each red on release 20261130-1232-ab554c44:
 *
 *  1. a turn the page did not send (an inbox report woke the coordinator, a hands-free "over"
 *     the voice agent committed) showed NO "working…" — the page only knew its own sends. The
 *     brain's run map now rides the poll (X-Run-Busy) and the page shows the working row.
 *  2. /api/run-events died for good after one refused reconnect: on the public door the service
 *     worker answers 503 pin-reconnecting while the pinned channel comes back, and an
 *     EventSource that gets a non-200 is CLOSED forever (no heartbeats, no idle → every
 *     hands-free wait ended "run-events stream dead 35s — mic back unspeaked").
 *  3. the narration filter hid every assistant message starting "→ " — on the root brain one
 *     message is a turn's whole answer (15:25:50: the answer to "go" was never shown).
 * The hands-free ones (working arm on a long session, empty bubbles, unspoken replies) are in
 * hf-visibility.spec.ts (a private LiveKit: sim/acceptance/visibility-e2e.sh).
 *
 * The BUILT app runs on a loopback port against a stand-in brain (e2e/fixtures/visibility-rig.ts);
 * nothing live is touched. A/B: SV_APP=<a release's app dir> runs the same spec on that build.
 *   npx playwright test -c playwright.session-visibility.config.ts
 */
const APP = process.env.SV_APP || join(__dirname, '..');
test.skip(!existsSync(join(APP, '.next/BUILD_ID')), 'needs the built app (npm run build)');
test.describe.configure({ mode: 'default' }); // every scenario runs: a red one never hides the next
test.use({ viewport: { width: 360, height: 780 }, serviceWorkers: 'block' });

let brain: Brain;
let app: Awaited<ReturnType<typeof serveApp>>;
let base = '';

test.beforeAll(async () => {
  brain = await standInBrain(90);
  app = await serveApp(brain.url);
  base = app.base;
});

test.afterAll(async () => {
  app?.close();
  brain?.close();
});

test('a turn the page did not send shows "working…" and clears when it ends', async ({ page }) => {
  await page.goto(`${base}/session/main`);
  await expect(page.getByText('reply number 89')).toBeVisible({ timeout: 20_000 });
  const working = page.getByText(/working…/);
  await expect(working).toHaveCount(0);
  // the coordinator wakes on an inbox report: its run is the brain's alone (no send here)
  const id = brain.startTurn('Reading the report from the lab lead…');
  await expect(working).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('header [aria-label="working"]')).toBeVisible();
  brain.endTurn(id);
  await expect(working).toHaveCount(0, { timeout: 10_000 });
});

test('run-events stays subscribed after a reconnect the worker refused (503 pin-reconnecting)', async ({ page }) => {
  let asks = 0;
  await page.route('**/api/run-events**', async (route) => {
    asks += 1;
    if (asks === 1) {
      // the stream through the old channel ends (the channel dropped)
      return route.fulfill({
        status: 200,
        headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store' },
        body: 'retry: 200\n\ndata: hb\n\n',
      });
    }
    if (asks === 2) {
      // public/sw.js reconnecting(): what the page gets while the channel is coming back
      return route.fulfill({
        status: 503,
        headers: { 'content-type': 'application/json', 'retry-after': '1' },
        body: '{"error":"pin-reconnecting","why":"the pinned channel is coming back"}',
      });
    }
    return route.continue();
  });
  await page.goto(`${base}/session/main`);
  await expect(page.getByText('reply number 89')).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => asks, { timeout: 12_000, message: 'run-events asked again after the 503' }).toBeGreaterThanOrEqual(3);
});

test('a "→ …" reply that answers the owner\'s own turn is shown; a lane ack on a wake stays hidden', async ({ page }) => {
  await page.goto(`${base}/session/main`);
  await expect(page.getByText('reply number 89')).toBeVisible({ timeout: 20_000 });
  // 11-30 15:25:46: the owner typed "go", MAIN's whole answer was one "→ <session>: …" line
  brain.exchange('go', '→ Ship lead: your go is passed — gate, publish, deploy. ~75 min.');
  // the brain's own wake (an inbox report) answered with a pure lane ack: narration, hidden
  brain.exchange('[inbox] a report', '→ Labs lead: on its way', { auto: true });
  await expect(page.getByText('your go is passed')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText('Labs lead: on its way')).toHaveCount(0);
});

import { expect, type Page, test } from '@playwright/test';
import { type Brain, privateLiveKit, serveApp, standInAgent, standInBrain, touchTap } from './fixtures/visibility-rig';

/**
 * MESSAGES REFETCH 12-25 — an ask that finds a poll out is followed by exactly one more (lib/poll-gate.ts).
 * A poll the timer started is held unanswered, the ask is made, and the poll is let go just AFTER
 * the next tick was dropped: the tick after that is ~2.3 s away, so a fetch inside 700 ms is the
 * owed one and nothing else.
 *   R1 the run ends (hands-free): the reply is asked for at once, one extra request        RED before
 *   R2 after a send: one extra request at once                                             RED before
 *   R3 load more: its own window is fetched at once and the older messages are shown       RED before
 *   R4 the held poll fails: the owed one still follows                                     RED before
 *   R5 a slow line (3 s an answer): the tick owes nothing, never back to back              guard
 *   R6 hidden and back while the poll is out: nothing owed to the resume                   guard
 *   R7 the session is left while the poll is out: nothing fetched for it                   guard
 * Run (private LiveKit for R1): DX_SPEC='msgs-refetch\.spec' DX_SKIP_AGENT=1 sim/acceptance/duplex-e2e.sh
 */
const LK = privateLiveKit();
test.describe.configure({ mode: 'default' });
test.use({
  viewport: { width: 360, height: 780 },
  isMobile: true,
  hasTouch: true,
  serviceWorkers: 'block',
  permissions: ['microphone'],
  launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] },
});

let brain: Brain;
let app: Awaited<ReturnType<typeof serveApp>>;

test.beforeEach(async () => {
  brain = await standInBrain(90);
  app = await serveApp(brain.url, LK?.appEnv);
});
test.afterEach(() => {
  app?.close();
  brain?.close();
});

const MESSAGES = /\/api\/session\/main\/messages(\?(?!.*log=1).*)?$/;

/** every read of the transcript: when it left, its window, when it was answered; one can be held */
async function watchPolls(page: Page) {
  const polls: { at: number; limit: string; done: number }[] = [];
  let holdNext = false;
  let held: { at: number; release: (how?: 'fail') => Promise<void> } | null = null;
  let slowMs = 0;
  await page.route(MESSAGES, async (route) => {
    const req = route.request();
    if (req.method() !== 'GET') return route.fulfill({ status: 200, json: { ok: true } }); // a send: taken
    const poll = { at: Date.now(), limit: new URL(req.url()).searchParams.get('limit') || '', done: 0 };
    polls.push(poll);
    if (holdNext) {
      holdNext = false;
      const response = await route.fetch(); // the answer as of now — stale by the time it lands
      held = {
        at: poll.at,
        release: async (how) => {
          if (how === 'fail') await route.abort('timedout');
          else await route.fulfill({ response });
          poll.done = Date.now();
        },
      };
      return;
    }
    if (slowMs) await new Promise((r) => setTimeout(r, slowMs));
    await route.continue().catch(() => {});
    poll.done = Date.now();
  });
  return {
    polls,
    slow: (ms: number) => (slowMs = ms),
    /** hold the next poll — with nothing else going on, the next one is the timer's */
    async hold() {
      held = null;
      holdNext = true;
      await expect.poll(() => !!held, { timeout: 8_000 }).toBe(true);
      const h = held!;
      return {
        /** let it go 200 ms after the tick that follows `from` was dropped; returns when */
        async letGo(how?: 'fail', from = h.at) {
          await page.waitForTimeout(Math.max(0, from + 2_700 - Date.now()));
          const at = Date.now();
          await h.release(how);
          return at;
        },
      };
    },
  };
}
const after = <P extends { at: number }>(polls: P[], at: number, ms: number) => polls.filter((p) => p.at >= at && p.at < at + ms);

async function open(page: Page) {
  await page.goto(`${app.base}/session/main`);
  const newest = brain.state.msgs[brain.state.msgs.length - 1];
  await expect(page.locator(`[data-mid="${newest.info.id}"]`)).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(3_000);
}

async function send(page: Page, text: string) {
  await page.getByRole('textbox', { name: 'message' }).fill(text);
  const taken = page.waitForResponse((r) => r.request().method() === 'POST' && MESSAGES.test(r.url()));
  await page.getByRole('button', { name: 'send' }).click();
  await taken;
  await page.waitForTimeout(200); // the send's own ask
}

const setHidden = (page: Page, hidden: boolean) =>
  page.evaluate((h) => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);

test('R1: the run ends while a poll is out — the reply is asked for right after it, one extra request', async ({ page, browser }) => {
  test.skip(!LK, 'needs the private LiveKit (sim/acceptance/duplex-e2e.sh)');
  const agent = await standInAgent(browser, LK!, 'main');
  try {
    let asked = 0;
    await page.route('**/api/tts/stream', async (route) => {
      if (!asked && (route.request().postData() || '').includes('refetch answer')) asked = Date.now();
      await route.fulfill({
        status: 200,
        headers: { 'content-type': 'application/octet-stream', 'x-sample-rate': '24000' },
        body: Buffer.alloc(48_000),
      });
    });
    await page.addInitScript(() => {
      (window as unknown as { __ozQuietIgnoreMic?: boolean }).__ozQuietIgnoreMic = true;
      (window as unknown as { __ozRig?: boolean }).__ozRig = true;
    });
    const watch = await watchPolls(page);
    const token = page.waitForResponse('**/api/token');
    await open(page);
    await token;
    const mic = page.getByRole('button', { name: 'push to talk' });
    await expect(mic).not.toHaveClass(/opacity-50/, { timeout: 30_000 });
    for (let attempt = 0; attempt < 3; attempt++) {
      await touchTap(page, mic);
      const entered = await page.getByTestId('free-phase').waitFor({ state: 'visible', timeout: 5_000 }).then(() => true, () => false);
      if (entered || !(await mic.isVisible())) break;
    }
    await expect(page.getByTestId('free-phase')).toBeVisible({ timeout: 10_000 });
    await page.waitForTimeout(2_500);
    // everything so far is heard; the next message is later than the mark
    await page.evaluate(() => localStorage.setItem('oz-heard', JSON.stringify({ main: Date.now() })));
    await page.waitForTimeout(20);
    brain.voiceTurn('R1 owner turn');
    await agent.freeState('processing');
    await agent.pushTurn(false);
    const run = brain.startTurn('');
    await page.waitForTimeout(3_000);
    const poll = await watch.hold();
    brain.endTurn(run, 'The refetch answer.');
    const at = await poll.letGo();
    await expect.poll(() => asked, { timeout: 8_000 }).toBeGreaterThan(0);
    console.log(`  [R1] reply asked for ${asked - at} ms after the held poll ended`);
    expect(asked - at).toBeLessThan(700);
    await page.waitForTimeout(Math.max(0, at + 1_500 - Date.now()));
    expect(after(watch.polls, at, 1_500), 'one extra request, no more').toHaveLength(1);
  } finally {
    await agent.close();
  }
});

for (const [id, how] of [['R2', undefined], ['R4', 'fail']] as const)
  test(`${id}: a send while a poll is out${how ? ' that then fails' : ''} — one more request right after it`, async ({ page }) => {
    const watch = await watchPolls(page);
    await open(page);
    const poll = await watch.hold();
    await send(page, `${id} typed`);
    const at = await poll.letGo(how);
    await page.waitForTimeout(700);
    expect(after(watch.polls, at, 700)).toHaveLength(1);
  });

test('R3: load more while a poll is out — its own window right after it, the older messages shown', async ({ page }) => {
  const watch = await watchPolls(page);
  await open(page);
  const oldest = page.locator(`[data-mid="${brain.state.msgs[0].info.id}"]`);
  await expect(oldest).toHaveCount(0);
  const poll = await watch.hold();
  const scrolled = Date.now(); // load more restarts the timer: the dropped tick is counted from here
  await page.evaluate(() => {
    const list = document.querySelector('[data-mid]')!.closest('.overflow-y-auto') as HTMLElement;
    list.scrollTop = 0;
    list.dispatchEvent(new Event('scroll'));
  });
  await expect(page.getByText('loading older…')).toBeVisible();
  const at = await poll.letGo(undefined, scrolled);
  await page.waitForTimeout(700);
  const next = after(watch.polls, at, 700);
  expect(next).toHaveLength(1);
  expect(next[0].limit).toBe('180');
  await expect(oldest).toHaveCount(1);
  await expect(page.getByText('loading older…')).toHaveCount(0);
});

test('R5: a slow line — the timer owes nothing, a poll never follows another back to back', async ({ page }) => {
  const watch = await watchPolls(page);
  await open(page);
  watch.slow(3_000);
  const from = Date.now();
  await page.waitForTimeout(16_000);
  const slow = watch.polls.filter((p) => p.at >= from);
  expect(slow.length).toBeGreaterThanOrEqual(3);
  const gaps = slow.slice(1).map((p, i) => p.at - slow[i].done);
  console.log(`  [R5] gaps between an answer and the next poll: ${gaps.join(', ')} ms`);
  expect(Math.min(...gaps)).toBeGreaterThan(1_000);
});

test('R6: hidden and back while the poll is out — nothing is owed to the resume', async ({ page }) => {
  const watch = await watchPolls(page);
  await open(page);
  const poll = await watch.hold();
  await send(page, 'R6 typed');
  await setHidden(page, true);
  await setHidden(page, false);
  const at = await poll.letGo();
  await page.waitForTimeout(700);
  expect(after(watch.polls, at, 700)).toHaveLength(0);
});

test('R7: the session is left while the poll is out — nothing is fetched for it', async ({ page }) => {
  const watch = await watchPolls(page);
  await open(page);
  const poll = await watch.hold();
  await send(page, 'R7 typed');
  await page.evaluate(() => (window as unknown as { next: { router: { push: (to: string) => void } } }).next.router.push('/'));
  await expect(page.getByRole('textbox', { name: 'message' })).toHaveCount(0, { timeout: 10_000 });
  const at = await poll.letGo();
  await page.waitForTimeout(3_000);
  expect(after(watch.polls, at, 3_000)).toHaveLength(0);
});

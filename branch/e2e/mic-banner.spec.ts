import { type Locator, type Page, expect, test } from '@playwright/test';

/** The owner's 12-09 report, from the phone, after a fresh root install without voice
 *  (has_voice:false): "it could have seen I was trying to use the mic and the mic was not
 *  working". Every voice control touched on such a root must show "voice isn't set up" AT
 *  ONCE, with the exact install command from /api/token and a copy button that copies it —
 *  never nothing, never an error box, never only after asking the agent in chat.
 *
 *  Controls: the composer mic (tap and hold), the listen chip, the roots' hold on `/`, and the
 *  same on a device whose first-turn walk is still up (the composer banner used to render only
 *  with no walk). A fresh page load is the hard case: nothing has asked /api/token yet when the
 *  finger lands, so the token answers late here (TOKEN_MS) on purpose.
 *
 *  Hermetic: playwright.mic-banner.config.ts serves the built app on its own port; every /api
 *  call is answered by the routes below. A phone: 360×800, touch, real CDP touch events. */

const FIX = 'curl -fsSL https://trunk.example.test/install/root.sh | bash -s -- --voice';
/** how late /api/token answers: a phone on the trunk, not a loopback */
const TOKEN_MS = 400;
/** "at once": the banner is up within this of the finger landing, token round trip included */
const AT_ONCE_MS = 1_500;
const SLUG = 'e2e-mic-banner';
const OLD = Date.now() - 60_000;
const TRANSCRIPT = [
  { role: 'user', text: 'hello', images: [], time: OLD },
  { role: 'assistant', text: 'hi there, how can I help?', images: [], time: OLD + 1_000 },
];

test.use({
  viewport: { width: 360, height: 800 },
  isMobile: true,
  hasTouch: true,
  deviceScaleFactor: 1,
  // page.route must keep seeing the app's calls (the service worker would take them over)
  serviceWorkers: 'block',
  permissions: ['clipboard-read', 'clipboard-write', 'microphone'],
});

const json = (body: unknown, status = 200) => ({
  status,
  contentType: 'application/json',
  body: JSON.stringify(body),
});

type World = { tokenCalls: string[] };

/** the page's world: a no-voice root (every /api/token answers voice-unavailable + the fix,
 *  TOKEN_MS late), a short transcript whose last word is the assistant's, a catch-all */
async function world(page: Page, keys: Record<string, string>, tokenMs = TOKEN_MS): Promise<World> {
  const w: World = { tokenCalls: [] };
  const ctx = page.context();
  await ctx.addInitScript((k: Record<string, string>) => {
    if (sessionStorage.getItem('mic-banner-seeded')) return;
    sessionStorage.setItem('mic-banner-seeded', '1');
    localStorage.clear();
    for (const [n, v] of Object.entries(k)) localStorage.setItem(n, v);
  }, keys);
  await ctx.route('**/api/**', (r) => r.fulfill(json({})));
  await ctx.route('**/api/session/*/messages*', (r) => {
    if (r.request().method() !== 'GET') return r.fulfill(json({ queued: true }));
    return r.fulfill({
      headers: {
        'X-Run-State': 'none|1|assistant',
        'X-Run-Live': '0',
        'X-Run-Live-Since': '0',
        'X-Run-Ended': String(OLD + 1_000),
        'Cache-Control': 'no-store',
      },
      contentType: 'application/json',
      body: JSON.stringify(TRANSCRIPT),
    });
  });
  await ctx.route('**/api/token*', async (r) => {
    w.tokenCalls.push(r.request().method());
    await new Promise((done) => setTimeout(done, tokenMs));
    return r.fulfill(
      json({ error: 'voice-unavailable', why: 'no LiveKit on this root', fix: FIX }, 503)
    );
  });
  // the speech server is part of the voice install: not there either
  await ctx.route('**/api/tts/stream', (r) =>
    r.fulfill(json({ error: 'voice-unavailable', why: 'voice is not installed', fix: FIX }, 503))
  );
  return w;
}

/** a returning device: the door walked, its first turn done (no walk card) */
const RETURNING = { 'bifrost-door': 'v2', 'bifrost-first-turn': '1' };
/** a device through the door whose first-turn walk is still up (a fresh install's phone) */
const WALKING = { 'bifrost-door': 'v2' };

/** a finger: raw touch events (Playwright's tap has no hold) */
async function touch(page: Page, target: Locator, holdMs: number, during?: () => Promise<void>) {
  const b = await target.boundingBox();
  if (!b) throw new Error('target not on screen');
  const p = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [p] });
  const at = Date.now();
  if (during) await during();
  const left = holdMs - (Date.now() - at);
  if (left > 0) await page.waitForTimeout(left);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

/** the banner: the calm line, the exact command, a copy button that copies it — on screen,
 *  inside `scope`, with no error box anywhere */
async function expectBanner(page: Page, scope: Locator, timeout = AT_ONCE_MS) {
  await expect(scope.getByTestId('first-voice-na')).toBeVisible({ timeout });
  await expect(scope.getByTestId('first-voice-na')).toContainText("Voice isn't set up");
  const cmd = scope.getByTestId('voice-fix-cmd');
  await expect(cmd).toBeVisible({ timeout });
  await expect(cmd).toHaveText(FIX);
  await expect(cmd).toBeInViewport();
  const copy = scope.getByTestId('voice-fix-copy');
  await expect(copy).toBeVisible();
  await expect(copy).toBeInViewport();
  // no error box (the route announcer is an empty alert of its own)
  await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toHaveCount(0);
}

async function expectCopies(page: Page, scope: Locator) {
  await page.evaluate(() => navigator.clipboard.writeText(''));
  await scope.getByTestId('voice-fix-copy').tap();
  await expect(scope.getByTestId('voice-fix-copy')).toHaveText('copied');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(FIX);
}

async function openSession(
  page: Page,
  keys: Record<string, string>,
  slug = SLUG,
  tokenMs = TOKEN_MS
) {
  const w = await world(page, keys, tokenMs);
  await page.goto(`/session/${slug}`);
  const mic = page.getByTestId('composer-mic');
  await expect(mic).toBeVisible();
  return { w, mic };
}

const composer = (page: Page) => page.getByTestId('voice-unavailable');

test.describe('voice not installed: a voice control shows the install banner at once', () => {
  test('composer mic: a tap the moment the page is up (nothing has answered yet)', async ({
    page,
  }) => {
    const { mic } = await openSession(page, RETURNING);
    // the finger lands before /api/token has said a word
    await touch(page, mic, 60);
    await expectBanner(page, composer(page));
    // the tap did not switch to hands-free, nor leave a "connecting" behind
    await expect(page.getByTestId('free-strip')).toHaveCount(0);
    await expect(mic).toHaveAttribute('data-voice', 'unavailable');
    await page.screenshot({ path: 'test-results/mic-banner/composer-tap-360.png' });
    await expectCopies(page, composer(page));
    // dismissed, then tapped again: back at once
    await composer(page).getByRole('button', { name: 'dismiss' }).tap();
    await expect(composer(page)).toHaveCount(0);
    await touch(page, mic, 60);
    await expectBanner(page, composer(page), 500);
  });

  test('composer mic: press-and-hold, fresh page and known-off page', async ({ page }) => {
    const { mic } = await openSession(page, RETURNING);
    // fresh: shown while the finger is still down
    await touch(page, mic, 1_200, () => expectBanner(page, composer(page)));
    await expectBanner(page, composer(page), 500);
    await expect(page.getByText('was still connecting')).toHaveCount(0);
    // known off now: a second hold shows it on contact
    await composer(page).getByRole('button', { name: 'dismiss' }).tap();
    await expect(composer(page)).toHaveCount(0);
    await touch(page, mic, 800, () => expectBanner(page, composer(page), 300));
  });

  test('composer mic: a quick hold released before /api/token answers', async ({ page }) => {
    const { mic } = await openSession(page, RETURNING);
    // past the 250 ms arm, let go long before the token's answer
    await touch(page, mic, 300);
    await expectBanner(page, composer(page));
    await expect(page.getByText('was still connecting')).toHaveCount(0);
  });

  test('listen chip', async ({ page }) => {
    // the link is slow: the speech fails before the voice connect has answered
    await openSession(page, RETURNING, SLUG, 1_000);
    const chip = page.getByTestId('listen-chip');
    await expect(chip).toBeVisible();
    await touch(page, chip, 60);
    for (let i = 0; i < 10; i++) {
      // never the wrong story: voice is missing, not a speech server that stopped answering
      await expect(
        page.getByText("the speech server on your computer isn't answering")
      ).toHaveCount(0);
      await page.waitForTimeout(100);
    }
    await expectBanner(page, composer(page));
    // and it stays (a note that leaves after a few seconds is gone before the command is copied)
    await page.waitForTimeout(11_000);
    await expectBanner(page, composer(page), 100);
    await expectCopies(page, composer(page));
  });

  test('first-turn walk still up: a mic tap still shows it', async ({ page }) => {
    const { mic } = await openSession(page, WALKING, 'main');
    await expect(page.getByTestId('first-turn')).toBeVisible();
    await touch(page, mic, 60);
    // wherever it is drawn, one banner with the command is on screen
    const shown = page.locator('[data-testid=voice-fix-cmd]:visible');
    await expect(shown.first()).toBeVisible({ timeout: AT_ONCE_MS });
    const note = page.locator('[role=status]:has([data-testid=voice-fix-cmd]:visible)').first();
    await expectBanner(page, note);
    // and not the walk's "hold the mic while you talk": there is no mic to hold
    await expect(page.getByText('hold the mic while you talk')).toHaveCount(0);
    await page.screenshot({ path: 'test-results/mic-banner/walk-tap-360.png' });
    await expectCopies(page, note);
  });

  test('first-turn walk: hold on a known-off page', async ({ page }) => {
    const { mic } = await openSession(page, WALKING, 'main');
    await expect(page.getByTestId('first-turn')).toBeVisible();
    await expect(mic).toHaveAttribute('data-voice', 'unavailable', { timeout: 3_000 });
    await touch(page, mic, 800);
    const note = page.locator('[role=status]:has([data-testid=voice-fix-cmd]:visible)').first();
    await expectBanner(page, note, 300);
  });

  for (const [who, keys, shot] of [
    ['a returning device', RETURNING, 'roots-hold'],
    ['a device whose first turn is not done', WALKING, 'roots-hold-first'],
  ] as const) {
    test(`roots on the home screen: a hold (${who})`, async ({ page }) => {
      await world(page, keys);
      // the home root's own screen (`/` forwards here once the door was walked)
      await page.goto('/omarchy');
      const hit = page.getByTestId('roots-hit');
      await expect(hit).toBeVisible();
      const roots = page.getByTestId('roots-voice-unavailable');
      await touch(page, hit, 1_200, () => expectBanner(page, roots));
      await expect(page.getByText('your first talk is inside main')).toHaveCount(0);
      await expectBanner(page, roots, 500);
      // the hold stayed on the list: MAIN did not open under the banner
      await expect(page).toHaveURL(/\/omarchy$/);
      await page.screenshot({ path: `test-results/mic-banner/${shot}-360.png` });
      await expectCopies(page, roots);
    });
  }
});

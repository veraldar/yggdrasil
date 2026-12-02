import { type Page, devices, expect, test } from '@playwright/test';

/** Owner 12-02, after the 19:04 turn "(← ljoolq friction forensics) INTERIM — retry is ready…"
 *  showed up in MAIN's chat on ap.veraldar.org: what a session sends the coordinator is work
 *  traffic, not the owner's conversation. MAIN shows the owner's own turns and the coordinator's
 *  replies; a turn another session wrote ("(← title)", here or on another root) or one the brain
 *  relayed ("(auto)": ASYNC-DONE) is hidden until the owner taps "session activity" — nothing is
 *  deleted, the key shows it again. Other sessions keep their "(← MAIN)" turns (they are the
 *  work those sessions do). Fully hermetic: every API call the page makes is mocked here.
 *  Run: npx playwright test -c playwright.session-noise.config.ts */
test.use({ ...devices['Pixel 7'] });

type T = {
  id: string;
  role: string;
  text: string;
  images: string[];
  time: number;
  parent?: string;
  from?: { session: string; title: string; root?: string };
  auto?: boolean;
  done?: boolean;
};

const T0 = Date.now() - 60 * 60_000;
let n = 0;
const turn = (role: string, text: string, extra: Partial<T> = {}): T => ({
  id: `msg_${String(++n).padStart(4, '0')}`,
  role,
  text,
  images: [],
  time: T0 + n * 60_000,
  ...(role === 'assistant' && { done: true }),
  ...extra,
});

const OWNER = turn('user', 'what is the friction on ljoolq?');
const ACK = turn('assistant', 'I asked the forensics session; its answer comes back here.', {
  parent: OWNER.id,
});
// the 19:04 shape (meta.from → `from` in the messages GET)
const LJOOLQ = turn(
  'user',
  '[ljoolq friction forensics] INTERIM — retry is ready (full report follows in my turn report).',
  { from: { session: 'ses_f9f78c23f5834dbd92a37467e1991c55', title: 'ljoolq friction forensics' } }
);
const ANSWER = turn('assistant', 'Your instinct was right: no authenticator app is enrolled.', {
  parent: LJOOLQ.id,
});
const ASYNC = turn('user', 'ASYNC-DONE turn=msg_a7d3 session=ses_d300 title="Ship" status=failed', {
  auto: true,
});
const ASYNC_ANSWER = turn('assistant', 'The ship session failed; I restarted it.', {
  parent: ASYNC.id,
});
const LAB = turn('user', '[lead] lab report: the theme route is in.', {
  from: { session: 'ses_lab_lead', title: 'lead', root: 'omarchy-lab' },
});
const LAB_ANSWER = turn('assistant', 'The lab has the theme route now.', { parent: LAB.id });
const MAIN_TRANSCRIPT = [OWNER, ACK, LJOOLQ, ANSWER, ASYNC, ASYNC_ANSWER, LAB, LAB_ANSWER];

const json = (body: unknown, status = 200) => ({
  status,
  contentType: 'application/json',
  body: JSON.stringify(body),
});

/** the page's world: a session record, its transcript (swappable), a catch-all */
async function mockApp(page: Page, record: { id: string; title: string }, slug: string, list: () => T[]) {
  await page.context().route('**/api/**', (route) => route.fulfill(json({})));
  await page.context().route('**/api/session/*/messages*', (route) => {
    if (route.request().method() !== 'GET') return route.fulfill(json({ queued: true }));
    const l = list();
    const last = l[l.length - 1];
    return route.fulfill({
      headers: {
        'X-Run-State': `${last.id}|${last.time}|${last.role}`,
        'X-Run-Live': '0',
        'X-Run-Live-Since': '0',
        'X-Run-Ended': String(Date.now()),
        'X-Total-Count': String(l.length),
        'Cache-Control': 'no-store',
      },
      contentType: 'application/json',
      body: JSON.stringify(l),
    });
  });
  await page.context().route(`**/api/session/${slug}`, (route) => route.fulfill(json(record)));
}

const row = (page: Page, t: T) => page.locator(`[data-mid="${t.id}"]`);

test('MAIN hides what sessions send; the coordinator replies stay; one key shows them', async ({ page }) => {
  await mockApp(page, { id: 'ses_main', title: '[MAIN]' }, 'main', () => MAIN_TRANSCRIPT);
  await page.goto('/session/main');

  // the owner's conversation: their turn and every coordinator reply
  await expect(row(page, OWNER)).toBeVisible({ timeout: 20_000 });
  await expect(row(page, OWNER).locator('.oz-who')).toContainText('(you)');
  for (const r of [ACK, ANSWER, ASYNC_ANSWER, LAB_ANSWER]) await expect(row(page, r)).toBeVisible();
  // the 19:04 leak: no "(← ljoolq friction forensics)", no ASYNC-DONE relay, no other root's report
  for (const s of [LJOOLQ, ASYNC, LAB]) await expect(row(page, s)).toHaveCount(0);
  await expect(page.getByTestId('msg-from')).toHaveCount(0);
  await expect(page.getByText('INTERIM — retry is ready')).toHaveCount(0);
  await page.screenshot({ path: 'test-results/session-noise/1-main-default.png' });

  // the key says how much is hidden; a tap shows it, in place, with its sender
  const key = page.getByTestId('session-activity');
  await expect(key).toBeVisible();
  await expect(key).toHaveAttribute('aria-pressed', 'false');
  await expect(key).toContainText('3');
  await key.tap();
  await expect(key).toHaveAttribute('aria-pressed', 'true');
  await expect(row(page, LJOOLQ).getByTestId('msg-from')).toHaveText('(← ljoolq friction forensics)');
  await expect(row(page, LAB).getByTestId('msg-from')).toHaveText('(← lead · omarchy-lab)');
  await expect(row(page, ASYNC).locator('.oz-who')).toContainText('(auto)');
  // in transcript order: the report sits right above the answer to it
  const order = await page.locator('[data-mid]').evaluateAll((els) => els.map((e) => e.getAttribute('data-mid')));
  expect(order).toEqual(MAIN_TRANSCRIPT.map((t) => t.id));
  await page.screenshot({ path: 'test-results/session-noise/2-main-revealed.png' });

  // tap again: back to the owner's conversation
  await key.tap();
  await expect(key).toHaveAttribute('aria-pressed', 'false');
  for (const s of [LJOOLQ, ASYNC, LAB]) await expect(row(page, s)).toHaveCount(0);
  await expect(row(page, ANSWER)).toBeVisible();
  // MAIN still has no per-writer strip (owner 11-20)
  await expect(page.getByTestId('who-filter')).toHaveCount(0);
});

test('a session arriving while the owner reads up rings no "new messages" — a reply does', async ({ page }) => {
  // a transcript tall enough to scroll, then the arrivals
  const filler = Array.from({ length: 24 }, (_, i) =>
    i % 2
      ? turn('assistant', `reply ${i}: ${'a calm line of coordinator prose. '.repeat(4)}`)
      : turn('user', `question ${i}`)
  );
  const LATE = turn('user', '[ship lead] INTERIM — still building', {
    from: { session: 'ses_ship', title: 'ship lead' },
  });
  const LATE_ANSWER = turn('assistant', 'The ship build is still going.', { parent: LATE.id });
  let list: T[] = filler;
  await mockApp(page, { id: 'ses_main', title: '[MAIN]' }, 'main', () => list);
  await page.goto('/session/main');
  await expect(row(page, filler[filler.length - 1])).toBeVisible({ timeout: 20_000 });

  // the reader scrolls up to an older turn
  await page.evaluate(() => {
    const first = document.querySelector('[data-mid]');
    let sc = first?.parentElement;
    while (sc && sc.scrollHeight <= sc.clientHeight) sc = sc.parentElement;
    if (sc) sc.scrollTop = 40; // not 0: the top edge loads older messages
    sc?.dispatchEvent(new Event('scroll'));
  });
  list = [...filler, LATE];
  // two polls (2.5 s each) see the hidden turn: no pill
  await page.waitForTimeout(6_000);
  await expect(row(page, LATE)).toHaveCount(0);
  await expect(page.getByTestId('new-below')).toHaveCount(0);
  // the coordinator's reply to it is the owner's to read: the pill rings
  list = [...filler, LATE, LATE_ANSWER];
  await expect(page.getByTestId('new-below')).toBeVisible({ timeout: 10_000 });
});

test('another session keeps its "(← MAIN)" turns and has no session-activity key', async ({ page }) => {
  const ASK = turn('user', 'Reply with exactly: worker-ok', {
    from: { session: 'ses_main', title: '[MAIN]' },
  });
  const OK = turn('assistant', 'worker-ok', { parent: ASK.id });
  await mockApp(page, { id: 'ses_worker', title: 'worker' }, 'worker', () => [ASK, OK]);
  await page.goto('/session/worker?id=ses_worker');
  await expect(row(page, ASK).getByTestId('msg-from')).toHaveText('(← MAIN)', { timeout: 20_000 });
  await expect(row(page, OK)).toBeVisible();
  await expect(page.getByTestId('session-activity')).toHaveCount(0);
});

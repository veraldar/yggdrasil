import { type Page, devices, expect, test } from '@playwright/test';
import { tapMore } from './more-menu';

/** Owner 12-02, after the 19:04 turn "(← ljoolq friction forensics) INTERIM — retry is ready…"
 *  showed up in MAIN's chat on ap.veraldar.org: what a session sends the coordinator is work
 *  traffic, not the owner's conversation. MAIN shows the owner's own turns and the coordinator's
 *  replies; a turn another session wrote ("(← title)", here or on another root) or one the brain
 *  relayed ("(auto)": ASYNC-DONE) stays out of the transcript and shows only in the full log
 *  (owner 12-03: "hide it by default, and only if I click on [the log button] — this is part of
 *  the logs for me"): no key of its own anywhere, nothing deleted. Other sessions keep their
 *  "(← MAIN)" turns (they are the work those sessions do). Fully hermetic: every API call the
 *  page makes is mocked here.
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
  internal?: boolean;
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
// what only the full log carries (?log=1 → the brain's ?internal=1): an [inbox] wake
const INBOX = turn('user', '[inbox] 1 report waiting', { auto: true, internal: true });

const json = (body: unknown, status = 200) => ({
  status,
  contentType: 'application/json',
  body: JSON.stringify(body),
});

/** the page's world: a session record, its transcript (swappable; `log` = what ?log=1 adds),
 *  a catch-all */
async function mockApp(
  page: Page,
  record: { id: string; title: string },
  slug: string,
  list: () => T[],
  log: T[] = []
) {
  await page.context().route('**/api/**', (route) => route.fulfill(json({})));
  await page.context().route('**/api/session/*/messages*', (route) => {
    if (route.request().method() !== 'GET') return route.fulfill(json({ queued: true }));
    const full = new URL(route.request().url()).searchParams.get('log') === '1';
    const l = full ? [...list(), ...log].sort((a, b) => a.time - b.time) : list();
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

test('MAIN keeps what sessions send out of the transcript; only the full log shows it', async ({ page }) => {
  await mockApp(page, { id: 'ses_main', title: '[MAIN]' }, 'main', () => MAIN_TRANSCRIPT, [INBOX]);
  await page.goto('/session/main');

  // the owner's conversation: their turn and every coordinator reply
  await expect(row(page, OWNER)).toBeVisible({ timeout: 20_000 });
  await expect(row(page, OWNER).locator('.oz-who .oz-wt')).toHaveText('you');
  for (const r of [ACK, ANSWER, ASYNC_ANSWER, LAB_ANSWER]) await expect(row(page, r)).toBeVisible();
  // the 19:04 leak: no "(← ljoolq friction forensics)", no ASYNC-DONE relay, no other root's report
  for (const s of [LJOOLQ, ASYNC, LAB]) await expect(row(page, s)).toHaveCount(0);
  await expect(page.getByTestId('msg-from')).toHaveCount(0);
  await expect(page.getByText('INTERIM — retry is ready')).toHaveCount(0);
  // no key of its own (owner 12-03): the 12-02 "session activity N" pill is gone
  await expect(page.getByTestId('session-activity')).toHaveCount(0);
  await expect(page.getByText(/session activity/i)).toHaveCount(0);
  await page.screenshot({ path: 'test-results/session-noise/1-main-default.png' });

  // the list button opens the header block: still no pill, no per-writer strip (owner 11-20) —
  // and the activity stays out until the log itself is open
  await tapMore(page, 'head-toggle');
  await expect(page.getByTestId('head-more')).toBeVisible();
  await expect(page.getByText(/session activity/i)).toHaveCount(0);
  await expect(page.getByTestId('who-filter')).toHaveCount(0);
  for (const s of [LJOOLQ, ASYNC, LAB]) await expect(row(page, s)).toHaveCount(0);

  // the full log: the brain's whole record — the activity with its sender, in transcript order
  const logKey = page.getByRole('button', { name: 'show the full log' });
  await logKey.tap();
  await expect(row(page, INBOX)).toBeVisible(); // the log view is what is on screen
  await expect(row(page, LJOOLQ).getByTestId('msg-from')).toHaveText('← ljoolq friction forensics');
  await expect(row(page, LAB).getByTestId('msg-from')).toHaveText('← lead · omarchy-lab');
  await expect(row(page, ASYNC).locator('.oz-who')).toHaveText(/auto/);
  const order = await page.locator('[data-mid]').evaluateAll((els) => els.map((e) => e.getAttribute('data-mid')));
  expect(order).toEqual([...MAIN_TRANSCRIPT, INBOX].sort((a, b) => a.time - b.time).map((t) => t.id));
  await page.screenshot({ path: 'test-results/session-noise/2-main-full-log.png' });

  // the log closed: back to the owner's conversation
  await page.getByRole('button', { name: 'hide the full log' }).tap();
  await expect(row(page, INBOX)).toHaveCount(0);
  for (const s of [LJOOLQ, ASYNC, LAB]) await expect(row(page, s)).toHaveCount(0);
  await expect(row(page, ANSWER)).toBeVisible();
  await expect(page.getByText(/session activity/i)).toHaveCount(0);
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

test('another session keeps its "(← MAIN)" turns in the transcript; no session-activity key', async ({ page }) => {
  const ASK = turn('user', 'Reply with exactly: worker-ok', {
    from: { session: 'ses_main', title: '[MAIN]' },
  });
  const OK = turn('assistant', 'worker-ok', { parent: ASK.id });
  await mockApp(page, { id: 'ses_worker', title: 'worker' }, 'worker', () => [ASK, OK]);
  await page.goto('/session/worker?id=ses_worker');
  await expect(row(page, ASK).getByTestId('msg-from')).toHaveText('← MAIN', { timeout: 20_000 });
  await expect(row(page, OK)).toBeVisible();
  await expect(page.getByTestId('session-activity')).toHaveCount(0);
});

/** Owner 12-03 14:53: "the button to access artifacts on MAIN is gone from the header" — the 12-02
 *  calm-header change had put it behind the list button. MAIN's artifacts key (with its unseen
 *  badge, as home's) sits in the header row itself; the list button still hides only the full log
 *  and the card, and session activity still shows only in the full log. */
test('MAIN header: the artifacts key + badge show without the list button; the full log stays behind it', async ({
  page,
}) => {
  const now = Date.now();
  const arts = [1, 2, 3].map((i) => ({
    name: `a${i}.html`,
    mtime: now - i * 1000,
    size: 10,
    ext: 'html',
    type: 'html',
  }));
  await mockApp(page, { id: 'ses_main', title: '[MAIN]' }, 'main', () => MAIN_TRANSCRIPT, [INBOX]);
  await page
    .context()
    .route('**/api/artifact', (route) =>
      route.request().method() === 'GET' ? route.fulfill(json(arts)) : route.fallback()
    );
  // this phone has opened none of the three: the badge counts them (home's rule)
  await page.addInitScript(() => localStorage.setItem('oz-artifact-init', '1'));
  await page.goto('/session/main');
  await expect(row(page, OWNER)).toBeVisible({ timeout: 20_000 });

  // closed header: the key is there, in the header row, with its badge — nothing opened
  const head = page.locator('header.oz-head');
  const more = page.getByTestId('more-key');
  await expect(more).toHaveAttribute('aria-expanded', 'false'); // ⋮ closed: the log key is behind it
  await expect(page.getByTestId('head-toggle')).toHaveCount(0);
  await expect(page.getByTestId('head-more')).toHaveCount(0);
  const key = head.getByTestId('artifacts-key');
  await expect(key).toBeVisible();
  await expect(key).toHaveAttribute('href', '/artifacts?from=main');
  await expect(key.getByTestId('artifact-badge')).toHaveText('3', { timeout: 15_000 });
  // the full log and the session activity stay behind the list button / the log
  await expect(page.getByRole('button', { name: 'show the full log' })).toHaveCount(0);
  for (const s of [LJOOLQ, ASYNC, LAB]) await expect(row(page, s)).toHaveCount(0);
  // one row with the other header keys, and nothing spills sideways at 412 px or 360 px
  const [k, t] = await Promise.all([key.boundingBox(), more.boundingBox()]);
  expect(k && t && Math.abs(k.y + k.height / 2 - (t.y + t.height / 2))).toBeLessThan(4);
  const fits = () =>
    page.evaluate(() => {
      const h = document.querySelector('header.oz-head') as HTMLElement;
      return (
        h.scrollWidth <= h.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth
      );
    });
  expect(await fits()).toBe(true);
  await page.screenshot({ path: 'test-results/session-noise/3-main-header-artifacts.png' });
  await page.setViewportSize({ width: 360, height: 780 });
  await expect(key).toBeVisible();
  expect(await fits()).toBe(true);
  await page.screenshot({ path: 'test-results/session-noise/4-main-header-artifacts-360.png' });

  // opening the block adds the full log, never a second artifacts key; the activity stays out
  await tapMore(page, 'head-toggle');
  await expect(page.getByTestId('head-more')).toBeVisible();
  await expect(page.getByRole('button', { name: 'show the full log' })).toBeVisible();
  await expect(page.getByTestId('artifacts-key')).toHaveCount(1);
  await expect(page.getByTestId('head-more').getByTestId('artifacts-key')).toHaveCount(0);
  for (const s of [LJOOLQ, ASYNC, LAB]) await expect(row(page, s)).toHaveCount(0);
  await page.getByRole('button', { name: 'show the full log' }).tap();
  await expect(row(page, LJOOLQ).getByTestId('msg-from')).toHaveText(
    '← ljoolq friction forensics'
  );
  // closed again: the log key hides, the artifacts key stays
  await page.getByRole('button', { name: 'hide the full log' }).tap();
  await tapMore(page, 'head-toggle');
  await expect(page.getByTestId('head-more')).toHaveCount(0);
  await expect(key).toBeVisible();
});

test('a session on home carries the artifacts key in the row, open or closed (addendum 15)', async ({
  page,
}) => {
  const ASK = turn('user', 'Reply with exactly: worker-ok', {
    from: { session: 'ses_main', title: '[MAIN]' },
  });
  await mockApp(page, { id: 'ses_worker', title: 'worker' }, 'worker', () => [ASK]);
  // the tree answers (no row for it: a session on home) — the key waits for that word, a session might be on another root
  await page.context().route('**/api/tree*', (route) => route.fulfill(json([])));
  await page.goto('/session/worker?id=ses_worker');
  await expect(row(page, ASK)).toBeVisible({ timeout: 20_000 });
  const key = page.locator('header.oz-head').getByTestId('artifacts-key');
  await expect(key).toBeVisible({ timeout: 20_000 });
  await expect(key).toHaveAttribute('href', /^\/artifacts\?from=/);
  await tapMore(page, 'head-toggle');
  await expect(page.getByTestId('head-more')).toBeVisible();
  await expect(page.getByTestId('artifacts-key')).toHaveCount(1);
  await expect(page.getByTestId('head-more').getByTestId('artifacts-key')).toHaveCount(0);
});

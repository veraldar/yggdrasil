import { devices, expect, test } from '@playwright/test';
import { slugify } from '../lib/slug';
import { tapMore } from './more-menu';

/** Who wrote it (owner 11-18: "I see (you) like if I wrote the message"). A message another
 *  session wrote names it — "(← MAIN)", a tap opens MAIN — and the owner's own stay "(you)"; with
 *  several writers, chips filter one writer's messages and the replies to them. MAIN itself never
 *  shows the strip (owner 11-20: the filter buttons are only useful in other sessions' pages), and
 *  keeps what sessions send it out of the transcript — the full log shows it (owner 12-02/03;
 *  the hermetic e2e/session-noise.spec.ts covers that in depth). Run
 *  against the stack the owner uses (PW_BASE_URL = :8447), a Pixel 7 with taps; the messages are
 *  posted to the brain (TS_BRAIN, default its loopback port) the way a session — or another
 *  root — sends them. */
test.use({ ...devices['Pixel 7'], viewport: { width: 360, height: 780 } });
test.describe.configure({ mode: 'serial' });
test.setTimeout(300_000);

const BRAIN = process.env.TS_BRAIN || 'http://127.0.0.1:4250'; // the twin (e2e/GUARD.md)
const tag = Date.now().toString(36);
const NAME = `e2e-who-${tag}`;
let id = '';
let slug = '';
let main: { id: string; title: string }; // the brain's MAIN — MAIN's own test posts into it

test.beforeAll(async ({ request }) => {
  const d = await (await request.post('/api/session', { data: { name: NAME } })).json();
  id = d.id;
  slug = slugify(d.title || NAME);
  expect(id, 'a scratch session').toBeTruthy();
  const list: { id: string; title: string }[] = await (await request.get(`${BRAIN}/session`)).json();
  main = list.find((s) => s.title === '[MAIN]')!;
  expect(main, "the brain's MAIN").toBeTruthy();
  const post = (text: string, meta?: object) =>
    request.post(`${BRAIN}/session/${id}/message`, {
      data: { parts: [{ type: 'text', text }], ...(meta && { meta }) },
      timeout: 120_000,
    });
  // the owner's turn as the app sends it: its send key (lib/oc-forward.ts) — a post with no
  // mark is a script's, never the owner's (owner 12-08 17:31)
  const key = { key: `whoyou${tag}`.padEnd(32, '0') };
  expect((await post(`Reply with exactly: who-you-${tag}`, key)).ok()).toBe(true);
  const fromMain = { from: { session: main.id, title: main.title } };
  expect((await post(`Reply with exactly: who-main-${tag}`, fromMain)).ok()).toBe(true);
  expect((await post(`Reply with exactly: who-bare-${tag}`)).ok()).toBe(true);
});

test.afterAll(async ({ request }) => {
  if (id) await request.delete(`/api/session/${id}`);
});

test('a message from MAIN says so; the filter shows one writer and the replies to them', async ({
  page,
}) => {
  await page.goto(`/session/${slug}`);
  const mine = page.locator('[data-from="you"]', { hasText: `who-you-${tag}` });
  const mains = page.locator('[data-from]:not([data-from="you"])', { hasText: `who-main-${tag}` });
  await expect(mine).toBeVisible({ timeout: 20_000 });
  await expect(mine.locator('.oz-who .oz-wt')).toHaveText('you');
  await expect(mains.getByTestId('msg-from')).toHaveText('← MAIN');
  // a bare post (no sender, no owner mark: a timer, a script) is never "(you)"
  const bare = page.locator('[data-mi]', { hasText: `who-bare-${tag}` }).first();
  await expect(bare).toHaveAttribute('data-from', 'auto');
  await expect(bare.locator('.oz-who')).toHaveText(/auto/);
  const reply = (t: string) =>
    page.locator('[data-mi]:not([data-from])', { hasText: new RegExp(`^agent[\\s\\S]*${t}`) });
  await expect(reply(`who-main-${tag}`)).toBeVisible({ timeout: 60_000 });
  await page.screenshot({ path: 'test-results/who-1-all.png' });

  // the strip hides with the rest of the header block (owner 12-02): closed on open, the list
  // button shows it, a second tap hides it again
  const chips = page.getByTestId('who-filter');
  await expect(chips).toHaveCount(0);
  await tapMore(page, 'head-toggle');
  await expect(chips).toBeVisible();
  const fits = () =>
    page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  expect(await fits()).toBe(true); // 360 px: nothing scrolls sideways
  await tapMore(page, 'head-toggle');
  await expect(chips).toHaveCount(0);
  await tapMore(page, 'head-toggle');
  await expect(chips.getByRole('button')).toHaveText(['all', 'you', 'MAIN', 'auto']);
  await chips.getByRole('button', { name: 'MAIN', exact: true }).tap();
  await expect(mains).toBeVisible();
  await expect(reply(`who-main-${tag}`)).toBeVisible();
  await expect(mine).toHaveCount(0);
  await expect(reply(`who-you-${tag}`)).toHaveCount(0);
  await page.screenshot({ path: 'test-results/who-2-main.png' });

  await chips.getByRole('button', { name: 'you', exact: true }).tap();
  await expect(mine).toBeVisible();
  await expect(mains).toHaveCount(0);
  await chips.getByRole('button', { name: 'all', exact: true }).tap();
  await expect(mine).toBeVisible();
  await expect(mains).toBeVisible();

  // the sender's name is a link to MAIN (a tap navigated there before; a goto is the same check
  // without a second page load)
  await expect(mains.getByTestId('msg-from')).toHaveAttribute('href', /\/session\/main$/);
});

test('MAIN shows no who-filter strip (owner 11-20); a session turn shows only in the full log (owner 12-03)', async ({
  page,
  request,
}) => {
  // never on live :8447 — it posts into MAIN; the twin (twin-up.sh) only
  test.setTimeout(120_000);
  // the twin's MAIN has no voices yet (the twin-up door only creates it), so seed a second
  // writer; a fresh context never walked the door — pin the first-turn key anyway so the
  // card can't cover the transcript
  await page.addInitScript(() => localStorage.setItem('bifrost-first-turn', '1'));
  await request.post(`${BRAIN}/session/${main.id}/message`, {
    data: {
      parts: [{ type: 'text', text: `main-filter-${tag}` }],
      meta: { from: { session: id, title: NAME } },
    },
    timeout: 120_000,
  });
  // 12-08 16:31: a session's own curl to MAIN, no meta at all — not the owner's, not shown
  await request.post(`${BRAIN}/session/${main.id}/message?async=1&origin=none`, {
    data: { parts: [{ type: 'text', text: `ASK from a script main-bare-${tag}` }] },
  });
  // the phone's own payload carries neither turn (only the full log does; the coordinator's
  // replies to them stay — the mock model's echo them)
  const payload = await (await request.get('/api/session/main/messages?limit=200')).json();
  const texts = payload
    .filter((m: { role: string }) => m.role === 'user')
    .map((m: { text: string }) => m.text)
    .join('\n');
  expect(texts).not.toContain(`main-filter-${tag}`);
  expect(texts).not.toContain(`main-bare-${tag}`);
  const full = await (await request.get('/api/session/main/messages?limit=200&log=1')).json();
  const bareTurn = full.find((m: { text: string }) => m.text.includes(`main-bare-${tag}`));
  expect(bareTurn, 'the full log keeps it').toBeTruthy();
  expect(bareTurn.auto, 'tagged as the machine, not the owner').toBe(true);

  await page.goto('/session/main');
  await tapMore(page, 'head-toggle'); // open the block: even then MAIN has no strip
  await expect(page.getByTestId('first-turn')).toHaveCount(0);
  const fromSession = page.locator('[data-from]:not([data-from="you"])', {
    hasText: `main-filter-${tag}`,
  });
  // out of the transcript, and no key of its own: the reply to it is what MAIN shows
  await expect(page.locator('[data-mi]').last()).toBeVisible({ timeout: 20_000 });
  await expect(fromSession).toHaveCount(0);
  // (a user turn carries data-from; the mock model's reply echoing it is the coordinator's)
  await expect(page.locator('[data-from]', { hasText: `main-bare-${tag}` })).toHaveCount(0);
  await expect(page.getByTestId('session-activity')).toHaveCount(0);
  await expect(page.getByTestId('who-filter')).toHaveCount(0);
  // the full log shows it, with its sender; closed again, it is gone
  await page.getByRole('button', { name: 'show the full log' }).tap();
  await expect(fromSession).toBeVisible({ timeout: 20_000 });
  await expect(fromSession.getByTestId('msg-from')).toHaveText(`← ${NAME}`);
  await page.getByRole('button', { name: 'hide the full log' }).tap();
  await expect(fromSession).toHaveCount(0);
});

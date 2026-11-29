import { type Page, expect, test } from '@playwright/test';

/** The owner's 11-28 report, as a UI test: a send (or upload) fails, the owner
 *  taps "fix this", and the auto-created fix session must NOT arrive empty —
 *  its brief carries the failing turn's text and the file(s) that rode it.
 *  Fully hermetic: every API call the page makes is mocked here, no brain.
 *
 *  11-29 10:01 (forensics-1001): the two-step flow (create, stamp, prompt) lost
 *  the race to the flapping channel — the create landed, the stamp and brief
 *  never left the phone. Now ONE request makes the session WITH its brief:
 *  POST /api/session {name, agent, key, brief}. The mocks answer it the way
 *  that morning's channel did — a connection death, then "503
 *  pin-reconnecting" — before it lands; every try carries the same key, and
 *  nothing else (no stamp, no second prompt) is ever sent. */

const PARENT = { id: 'sess_parent_main', title: '[MAIN]' };
const SLUG = `e2e-fixit-${Date.now().toString(36)}`;

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);
const REF = {
  hash: 'd62f37ae2d8ac72dcd38774f3052c4ca36daba67f0433476ca9076112a208041',
  name: 'photo.png',
  mime: 'image/png',
  size: PNG.length,
  root: 'omarchy',
};

type Prompt = { text?: string; refs?: { hash: string }[] };
type Create = { name?: string; agent?: string; key?: string; brief?: Prompt };

const json = (body: unknown, status = 200) => ({
  status,
  contentType: 'application/json',
  body: JSON.stringify(body),
});
const TRANSCRIPT = [{ role: 'user', text: 'hello', images: [], time: Date.now() }];

/** the page's world: a transcript, a session record, a catch-all */
async function mockApp(page: Page) {
  await page.context().route('**/api/**', (route) => route.fulfill(json({})));
  await page.context().route('**/api/session/*/messages*', (route) => {
    if (route.request().method() !== 'GET') return route.fulfill(json({ queued: true }));
    return route.fulfill({
      headers: {
        'X-Run-State': 'none|1|assistant',
        'X-Run-Live': '0',
        'X-Run-Live-Since': '0',
        'X-Run-Ended': String(Date.now()),
        'Cache-Control': 'no-store',
      },
      contentType: 'application/json',
      body: JSON.stringify(TRANSCRIPT),
    });
  });
  await page.context().route(`**/api/session/${SLUG}`, (route) => route.fulfill(json(PARENT)));
  await page.goto(`/session/${SLUG}?id=${PARENT.id}`);
  await expect(page.getByRole('textbox', { name: 'message' })).toBeVisible();
}

/** tap "fix this"; capture what the flow sent, through a flapping channel */
async function runFixFlow(page: Page, prompts: Prompt[], newTitle: string) {
  const creates: Create[] = [];
  const others: string[] = [];
  let tries = 0;
  await page.context().route('**/api/session', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const b = route.request().postDataJSON() as Create;
    creates.push(b);
    // the 10:01 channel: the first try dies in flight, the second meets the pin reconnecting
    if (++tries === 1) return route.abort('connectionreset');
    if (tries === 2)
      return route.fulfill({
        ...json({ error: 'pin-reconnecting' }, 503),
        headers: { 'x-bifrost-via': 'reconnecting' },
      });
    if (b.brief) prompts.push(b.brief);
    return route.fulfill(json({ id: 'sess_fixnew', title: newTitle, briefed: true }));
  });
  // nothing but that one request: no stamp, no second prompt
  await page.context().route('**/api/session/sess_fixnew**', (route) => {
    if (route.request().method() !== 'GET')
      others.push(`${route.request().method()} ${route.request().url()}`);
    return route.fulfill(json({ id: 'sess_fixnew', title: newTitle }));
  });
  await page.getByRole('button', { name: 'fix this' }).click();
  return { creates, others };
}

test('fix this on a failed picture send hands the new session the message and the picture', async ({
  page,
}) => {
  const prompts: Prompt[] = [];
  await mockApp(page);

  // the upload lands (the brain answers its REF)…
  await page
    .context()
    .route('**/api/file/upload', (route) =>
      route.fulfill(json({ upload: 'up_e2e', piece: 1_048_576 }))
    );
  await page
    .context()
    .route('**/api/file/upload/up_e2e*', (route) =>
      route.fulfill(json({ have: PNG.length, file: REF }))
    );
  // …but the send is refused (the bug the owner tapped "fix this" on)
  await page.context().route('**/api/session/*/messages', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    return route.fulfill(json({ error: 'send failed (500)' }, 500));
  });

  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'attach' }).click();
  await (await chooser).setFiles([{ name: 'photo.png', mimeType: 'image/png', buffer: PNG }]);
  await expect(page.locator('[data-testid=attachment][data-state=ready]')).toHaveCount(1);
  await page.getByRole('textbox', { name: 'message' }).fill('what is in this picture?');
  await page.getByRole('button', { name: 'send' }).click();

  // the error surface, with its fix offer
  await expect(page.getByText('send failed (500)')).toBeVisible();
  const { creates, others } = await runFixFlow(page, prompts, 'fix main 22:22:09');

  // the fix session was navigated to (slugify strips the colons)
  await expect(page).toHaveURL(/\/session\/fix-main-222209/, { timeout: 30_000 });
  // three tries of ONE report: same name, same key, the role, the brief in each
  expect(creates.length).toBe(3);
  expect(creates[0].name).toMatch(/^fix e2e-fixit-\S+ \d/);
  expect(new Set(creates.map((c) => c.key)).size).toBe(1);
  expect(new Set(creates.map((c) => c.name)).size).toBe(1);
  expect(creates.every((c) => c.agent === 'fix' && (c.brief?.text || '').length > 80)).toBe(true);
  expect(others).toEqual([]);
  // delivered: the outbox is empty again
  expect(await page.evaluate(() => localStorage.getItem('oz-outbox'))).toBeNull();
  // THE ASSERTION: the brief is non-empty and carries the failed turn — its
  // text, the error, and the picture (its REF)
  expect(prompts.length).toBe(1);
  const p = prompts[0];
  expect((p.text || '').length).toBeGreaterThan(80);
  expect(p.text).toContain('error: send failed (500)');
  expect(p.text).toContain('what is in this picture?');
  expect(p.text).toContain('photo.png');
  expect(p.refs?.map((r) => r.hash)).toEqual([REF.hash]);
});

test('fix this after a failed upload still names the file that never reached the brain', async ({
  page,
}) => {
  const prompts: Prompt[] = [];
  await mockApp(page);

  // the upload start itself is refused: no REF exists
  await page
    .context()
    .route('**/api/file/upload', (route) =>
      route.fulfill(json({ error: 'photo.png is over the limit', limit: 104857600 }, 413))
    );

  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'attach' }).click();
  await (await chooser).setFiles([{ name: 'photo.png', mimeType: 'image/png', buffer: PNG }]);
  await expect(page.getByText('photo.png is over the limit')).toBeVisible();

  await runFixFlow(page, prompts, 'fix main 22:23:00');
  await expect.poll(() => prompts.length, { timeout: 30_000 }).toBe(1);
  const p = prompts[0];
  expect(p.text).toContain('photo.png is over the limit');
  expect(p.text).toContain('photo.png (image/png)'); // the lost file, by name + mime
  expect(p.refs || []).toEqual([]); // nothing reached the brain: nothing to attach
});

test('the page dies mid-report (a reload, a swipe): the next boot sends it, once, same key', async ({
  page,
}) => {
  await mockApp(page);
  await page
    .context()
    .route('**/api/file/upload', (route) =>
      route.fulfill(json({ error: 'photo.png is over the limit', limit: 104857600 }, 413))
    );
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'attach' }).click();
  await (await chooser).setFiles([{ name: 'photo.png', mimeType: 'image/png', buffer: PNG }]);
  await expect(page.getByText('photo.png is over the limit')).toBeVisible();

  // the channel is down: every try dies
  const creates: Create[] = [];
  let up = false;
  await page.context().route('**/api/session', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    creates.push(route.request().postDataJSON() as Create);
    if (!up) return route.abort('connectionreset');
    return route.fulfill(json({ id: 'sess_fixnew', title: 'fix main 22:24:00', briefed: true }));
  });
  await page.getByRole('button', { name: 'fix this' }).click();
  await expect(page.getByText('bug report waits for the connection…')).toBeVisible();
  const queued = await page.evaluate(() => JSON.parse(localStorage.getItem('oz-outbox') || '[]'));
  expect(queued.length).toBe(1);
  const key = queued[0].key;
  expect(queued[0].body.brief.text).toContain('photo.png is over the limit');

  // the page goes (the 09:01:36 reload); the channel comes back; the new page sends it
  up = true;
  const before = creates.length;
  await page.reload();
  await expect.poll(() => creates.length - before, { timeout: 20_000 }).toBeGreaterThan(0);
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('oz-outbox')), { timeout: 20_000 })
    .toBeNull();
  const after = creates.slice(before);
  expect(after.every((c) => c.key === key)).toBe(true);
  expect(after.at(-1)?.brief?.text).toContain('photo.png (image/png)');
});

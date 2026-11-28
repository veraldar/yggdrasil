import { expect, test, type Page } from '@playwright/test';

/** The owner's 11-28 report, as a UI test: a send (or upload) fails, the owner
 *  taps "fix this", and the auto-created fix session must NOT arrive empty —
 *  its brief carries the failing turn's text and the file(s) that rode it.
 *  Fully hermetic: every API call the page makes is mocked here, no brain.
 *  The empty session of 22:22:09 happened because the pinned channel was
 *  flapping: the PATCH agent-stamp and the prompt POST died mid-flight, one
 *  step after the session shell was created. Both are retried now — the
 *  mocks answer the first attempt with a connection death and the second with
 *  success, which is exactly the shape of that night. */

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

type Prompt = { text?: string; refs?: { hash: string }[]; async?: boolean };

const json = (body: unknown, status = 200) => ({
  status,
  contentType: 'application/json',
  body: JSON.stringify(body),
});
const TRANSCRIPT = [
  { role: 'user', text: 'hello', images: [], time: Date.now() },
];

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

/** tap "fix this"; capture what the flow sent, after a first-attempt channel death */
async function runFixFlow(page: Page, prompts: Prompt[], newTitle: string) {
  const creates: string[] = [];
  await page.context().route('**/api/session', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    creates.push(String((route.request().postDataJSON() as { name?: string })?.name));
    return route.fulfill(json({ id: 'sess_fixnew', title: newTitle }));
  });
  let stampTry = 0;
  await page.context().route('**/api/session/sess_fixnew', (route) => {
    if (route.request().method() !== 'PATCH') return route.fulfill(json({ id: 'sess_fixnew', title: newTitle }));
    // the flapping channel: the first attempt dies in flight, the second lands
    if (++stampTry === 1) return route.abort('connectionreset');
    return route.fulfill(json({}));
  });
  let promptTry = 0;
  await page.context().route('**/api/session/*/messages', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    // the same flap on the report itself: first death, then success
    if (++promptTry === 1) return route.abort('connectionreset');
    prompts.push(route.request().postDataJSON() as Prompt);
    return route.fulfill(json({ queued: true }));
  });
  await page.getByRole('button', { name: 'fix this' }).click();
  return { creates };
}

test('fix this on a failed picture send hands the new session the message and the picture', async ({
  page,
}) => {
  const prompts: Prompt[] = [];
  await mockApp(page);

  // the upload lands (the brain answers its REF)…
  await page.context().route('**/api/file/upload', (route) =>
    route.fulfill(json({ upload: 'up_e2e', piece: 1_048_576 }))
  );
  await page.context().route('**/api/file/upload/up_e2e*', (route) =>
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
  const { creates } = await runFixFlow(page, prompts, 'fix main 22:22:09');

  // the session shell got a name (never the bug — the brief rides the prompt)
  await expect.poll(() => creates[0] || '').toMatch(/^fix e2e-fixit-\S+ \d/);
  // the fix session was navigated to (slugify strips the colons)
  await expect(page).toHaveURL(/\/session\/fix-main-222209/);
  // THE ASSERTION: the brief is non-empty and carries the failed turn — its
  // text, the error, and the picture (its REF) — and it is marked async so a
  // slow run cannot eat it
  await expect.poll(() => prompts.length).toBe(1);
  const p = prompts[0];
  expect(p.async).toBe(true);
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
  await page.context().route('**/api/file/upload', (route) =>
    route.fulfill(json({ error: 'photo.png is over the limit', limit: 104857600 }, 413))
  );

  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'attach' }).click();
  await (await chooser).setFiles([{ name: 'photo.png', mimeType: 'image/png', buffer: PNG }]);
  await expect(page.getByText('photo.png is over the limit')).toBeVisible();

  await runFixFlow(page, prompts, 'fix main 22:23:00');
  await expect.poll(() => prompts.length).toBe(1);
  const p = prompts[0];
  expect(p.async).toBe(true);
  expect(p.text).toContain('photo.png is over the limit');
  expect(p.text).toContain('photo.png (image/png)'); // the lost file, by name + mime
  expect(p.refs || []).toEqual([]); // nothing reached the brain: nothing to attach
});

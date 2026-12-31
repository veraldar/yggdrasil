import { type BrowserContext, type Page, expect, test } from '@playwright/test';

/** Owner 12-31, on a list of sessions MAIN would close: the ids could not be clicked; he wants a click to open the
 *  session in a new tab. MAIN writes them as code (`ses_…`), so that is what must link. Hermetic: every API call is mocked.
 *  Run: npx playwright test -c playwright.session-id-links.config.ts */
const SHOTS = process.env.SHOTS || '';
const DONE = 'ses_0a1b2c3d4e5f60718293a4b5c6d7e8f9';
const OLD = 'ses_9f8e7d6c5b4a39281706f5e4d3c2b1a0';
const GONE = 'ses_00000000000000000000000000000000';
const REPLY = [
  'These are done, in the order I would close them:',
  '',
  `1. **Garden planner lead** (done, shipped) — \`${DONE}\``,
  `2. **Old recipe draft** (done) — ${OLD}`,
  `3. **Erased one** — \`${GONE}\``,
  '',
  `Read one with \`session_read id=${DONE}\`.`,
].join('\n');

const json = (body: unknown) => ({
  status: 200,
  contentType: 'application/json',
  body: JSON.stringify(body),
});

/** `next dev` compiles the page at its first request: minutes on a busy machine, and not what is tested here */
test.beforeAll(async ({ request }) => {
  test.setTimeout(400_000);
  await request.get('/session/main', { timeout: 380_000 });
});

async function openMain(context: BrowserContext, page: Page) {
  const at = Date.now() - 60_000;
  await context.route('**/api/**', (r) => r.fulfill(json({})));
  await context.route('**/api/tree', (r) =>
    r.fulfill(
      json([
        { id: 'ses_main', title: '[MAIN]', parentID: null },
        { id: DONE, title: 'Garden planner lead', parentID: null },
        { id: OLD, title: 'Old recipe draft', parentID: null, archived: true },
      ])
    )
  );
  await context.route('**/api/session/*/messages*', (r) =>
    r.fulfill({
      headers: {
        'X-Run-State': `msg_a1|${at + 2000}|assistant`,
        'X-Run-Live': '0',
        'X-Run-Live-Since': '0',
        'X-Run-Ended': String(at + 2000),
        'Cache-Control': 'no-store',
      },
      contentType: 'application/json',
      body: JSON.stringify([
        { id: 'msg_u1', role: 'user', text: 'which can go?', images: [], time: at },
        {
          id: 'msg_a1',
          parent: 'msg_u1',
          role: 'assistant',
          text: REPLY,
          images: [],
          time: at + 2000,
          done: true,
        },
      ]),
    })
  );
  await page.goto('/session/main?id=ses_main');
  await expect(page.getByText('Erased one')).toBeVisible();
}

const idLink = (page: Page, id: string) => page.locator('[data-mid="msg_a1"] a', { hasText: id });

async function checkList(page: Page, shot: string) {
  await expect(page.getByText(GONE)).toBeVisible();
  if (SHOTS) {
    await page.waitForTimeout(1_500); // the tree has answered: what is no link now stays none
    await page.screenshot({ path: `${SHOTS}/${shot}.png` });
  }
  await expect(idLink(page, DONE)).toHaveCount(1); // the id inside a longer piece of code stays code
  await expect(idLink(page, DONE)).toHaveAttribute(
    'href',
    `/session/garden-planner-lead?id=${DONE}`
  );
  await expect(idLink(page, OLD)).toHaveAttribute('href', `/session/old-recipe-draft?id=${OLD}`);
  await expect(idLink(page, GONE)).toHaveCount(0); // no dead link
  // an id written as code looks like a link too, as a bare one does
  const color = (id: string) =>
    idLink(page, id).evaluate((a) => getComputedStyle(a.querySelector('code') ?? a).color);
  expect(await color(DONE)).toBe(await color(OLD));
  const fits = await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  expect(fits, 'nothing scrolls sideways').toBe(true);
}

test.describe('phone, 360 px', () => {
  test.use({
    viewport: { width: 360, height: 780 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
  });

  test('a tap on an id opens that session, in the app', async ({ context, page }) => {
    await openMain(context, page);
    await checkList(page, 'ids-360');
    await idLink(page, DONE).tap();
    await expect(page).toHaveURL(new RegExp(`/session/garden-planner-lead\\?id=${DONE}$`));
    expect(context.pages()).toHaveLength(1); // a new tab may hold none of the app's cookies there
  });
});

test.describe('desktop', () => {
  test('a click on an id opens that session in a new tab', async ({ context, page }) => {
    await openMain(context, page);
    await checkList(page, 'ids-desktop');
    for (const [id, slug] of [
      [DONE, 'garden-planner-lead'],
      [OLD, 'old-recipe-draft'],
    ]) {
      const [tab] = await Promise.all([context.waitForEvent('page'), idLink(page, id).click()]);
      await expect(tab).toHaveURL(new RegExp(`/session/${slug}\\?id=${id}$`));
    }
    await expect(page).toHaveURL(/\/session\/main/); // MAIN stays where it was
  });
});

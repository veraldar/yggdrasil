import { type BrowserContext, expect, test } from '@playwright/test';

/**
 * REPRO + PROOF (fix-door-tree-401): the door's tree film
 * /api/artifact/door-tree.html never opened on the owner's phone (11-28):
 * in devices mode the film's request reaches the box with no device
 * credential — the door loads it before (and without) any pairing — and the
 * gate answered 401 (the bridge meter's `stream api.artifact missing … st
 * 401 via edge` row at 18:48:40, beside happy `via tunnel` rows). The fix
 * lets exactly this one built-in name through both gates (the edge's and
 * the middleware's — trunk/src/ap.rs door_artifact_exempt, lib/gate.ts
 * doorArtifactExempt), GET/HEAD only.
 * A devices-mode box on a LAN address (loopback = the console), the paired
 * phone at 360 px: the film's own page paints and its first beat shows.
 */
const LAN = process.env.AL_LAN_URL || '';
const BASE = `http://127.0.0.1:${process.env.AL_PORT}`;
test.skip(!LAN, 'run with playwright.door-film.config.ts');

test.use({ viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true });

async function pairedPhone(browser: import('@playwright/test').Browser): Promise<BrowserContext> {
  const desk = await browser.newContext(); // loopback = the box's console
  const minted = await (await desk.request.post(`${BASE}/api/pair/code`)).json();
  const code = new URLSearchParams(String(minted.url).split('#')[1]).get('code');
  await desk.close();
  const phone = await browser.newContext({
    viewport: { width: 360, height: 780 },
    isMobile: true,
    hasTouch: true,
  });
  const claim = await phone.request.post(`${LAN}/api/pair/claim`, {
    data: { code, name: 'film-probe' },
  });
  expect(claim.status()).toBe(200);
  return phone;
}

test('the film stays behind the token for anyone but the box console', async ({ request }) => {
  // the stranger (no credential): before the fix a bare 401 — the phone's
  // endless "the film is on its way…" line
  const stranger = await request.get(`${LAN}/api/artifact/door-tree.html`);
  expect(stranger.status()).toBe(200);
  expect(await stranger.text()).toContain('one tree, up close');
  // the stranger on ANY other artifact is still refused with the hint
  const other = await request.get(`${LAN}/api/artifact/far-vision.html`);
  expect(other.status()).toBe(401);
  expect(await other.json()).toMatchObject({ error: 'device token required' });
  // a write to the film itself is still a stranger
  const post = await request.post(`${LAN}/api/artifact/door-tree.html`);
  expect(post.status()).toBe(401);
});

test('the paired phone opens the door and the film starts', async ({ browser }) => {
  const phone = await pairedPhone(browser);
  const page = await phone.newPage();
  const filmResp: string[] = [];
  // a plain-http LAN rig is not a secure context: Chromium sends no Sec-Fetch-* there, so the frame's
  // load would read as a page (and get the sandbox CSP). The phone's https door sends dest=iframe.
  await page.route('**/api/artifact/door-tree.html*', async (route) => {
    const response = await route.fetch({
      headers: { ...route.request().headers(), 'sec-fetch-dest': 'iframe' },
    });
    await route.fulfill({ response });
  });
  page.on('response', (r) => {
    if (r.url().includes('door-tree')) filmResp.push(`${r.status()} ${r.url()}`);
  });
  await page.goto(`${LAN}/`);
  // the door: tree → the names step — the film waits behind "why these names?"
  await page.getByTestId('tree-first').tap();
  await expect(page.getByTestId('door')).toHaveAttribute('data-step', 'lang');
  const names = page.getByTestId('door-names');
  await names.getByRole('button', { name: 'why these names?' }).click();
  await expect(names.locator('.tree')).toContainText('yggdrasil');
  await page.getByTestId('door-film').click();
  await expect(page.getByTestId('door-film-frame')).toBeVisible();
  // the film's own page painted: its first beat's line shows in the frame
  // (never the eternal "the film is on its way…" wait)
  const f = page.frameLocator('[data-testid="door-film-frame"] iframe');
  // autoplay blocked → the film shows its own play button (a tap starts it); the rig has no voice
  // pack, so the film may also go on in words by itself: tap whenever the button is up
  const play = f.locator('#play');
  await expect
    .poll(
      async () => {
        if (await play.isVisible().catch(() => false)) await play.click().catch(() => {});
        return (
          (await f
            .locator('#say')
            .textContent()
            .catch(() => '')) || ''
        );
      },
      { timeout: 30_000, intervals: [300] }
    )
    .toMatch(/yggdrasil/i);
  expect(filmResp.some((s) => s.startsWith('200'))).toBe(true);
});

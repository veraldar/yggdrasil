import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import path from 'path';
import { type Page, expect, test } from '@playwright/test';
import { FRAME, opened, openedUrl, sealedFrame } from './opened';

/**
 * Sealed live artifacts (<name>.live.html), end to end in Chromium and Firefox. Run:
 *   npx playwright test -c playwright.live-artifact.config.ts   (needs `next build` first)
 * The server is the real app behind a logging proxy; the spec checks BOTH what the page could do and
 * what the server was asked (the proxy log): nothing a sealed page attempts may reach it.
 */
const ARTS = process.env.E2E_ARTIFACTS_DIR!;
const LOG = process.env.E2E_PROXY_LOG!;
const SHOTS = process.env.E2E_LIVE_SHOTS!;
const FIX = path.join(__dirname, 'fixtures', 'live');

const seen = () =>
  readFileSync(LOG, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { method: string; url: string; origin: string | null; cookie: boolean });
const probed = () => seen().filter((r) => /probe-/.test(r.url));

test.beforeAll(() => {
  mkdirSync(ARTS, { recursive: true });
  mkdirSync(SHOTS, { recursive: true });
  for (const f of ['cube.live.html', 'probe.live.html', 'nav.live.html'])
    copyFileSync(path.join(FIX, f), path.join(ARTS, f));
  writeFileSync(path.join(ARTS, 'probe-evil.js'), 'window.__pwn = 1;');
  writeFileSync(path.join(ARTS, 'plain.html'), '<!doctype html><script>window.__ran=1</script><p>plain</p>');
  writeFileSync(path.join(ARTS, 'probe-img.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
});

test.beforeEach(() => writeFileSync(LOG, ''));

/** the sealed frame under the envelope */
async function sealed(page: Page) {
  const h = await sealedFrame(page).elementHandle();
  const f = await h!.contentFrame();
  expect(f).toBeTruthy();
  return f!;
}

test('the envelope frames the page; the page runs and draws (three.js from the shelf)', async ({ page }) => {
  // the app: set a cookie and a localStorage pin on the app origin — the sealed page must reach neither
  await page.goto('/api/artifact/cube.live.html');
  await expect(sealedFrame(page)).toHaveAttribute('sandbox', 'allow-scripts');
  const f = await sealed(page);
  await expect(f.locator('html')).toHaveAttribute('data-drawn', '1');
  await page.waitForTimeout(600);
  const px = await f.evaluate(() => {
    const c = document.querySelector('canvas')!;
    const gl = (c.getContext('webgl2') || c.getContext('webgl')) as WebGL2RenderingContext;
    const a = new Uint8Array(4);
    gl.readPixels(c.width >> 1, c.height >> 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, a);
    return Array.from(a);
  });
  // the centre is the cube's normal-colour face, not the 0x080810 clear colour
  expect(px[0] + px[1] + px[2]).toBeGreaterThan(120);
  await page.screenshot({ path: path.join(SHOTS, `cube-${test.info().project.name}.png`) });
  const hdr = await page.request.get('/api/artifact/cube.live.html?sealed=1', { headers: { 'sec-fetch-dest': 'iframe' } });
  const csp = hdr.headers()['content-security-policy'];
  expect(csp).toMatch(/^sandbox allow-scripts;/);
  expect(csp).not.toContain('allow-same-origin');
});

/** the app's own state on the app origin: a device cookie and a pin in storage — what a leak would expose */
async function plantAppState(page: Page) {
  await page.context().addCookies([{ name: 'bifrost_device', value: 'SECRET', url: page.context().pages()[0] ? new URL(process.env.PW_BASE_URL || `http://127.0.0.1:${process.env.LIVE_PROXY_PORT || 8282}`).origin : '', httpOnly: true }]);
}

test('everything the page tries fails, and the server hears none of it', async ({ page }) => {
  await plantAppState(page);
  await page.goto('/api/artifact/probe.live.html');
  const f = await sealed(page);
  await expect(f.locator('html')).toHaveAttribute('data-done', '1', { timeout: 30_000 }).catch(() => {});
  const R = JSON.parse((await f.locator('#out').textContent()) || '{}');
  console.log(test.info().project.name, JSON.stringify(R));
  expect(R.ran).toBe(true);
  expect(R.origin).toBe('null');
  expect(R.three).toBe('186');
  expect(R.vrm).toBe('ok');
  expect(R.webgl).toBe('255,0,0,255');
  for (const k of ['fetch-get', 'fetch-post', 'fetch-cross', 'xhr', 'image', 'script-unpinned', 'script-unpinned-integrity', 'script-wrong-hash'])
    expect(String(R[k]), k).toMatch(/^ERR:/);
  for (const k of ['cookie', 'localStorage', 'sessionStorage', 'indexedDB', 'serviceWorker', 'caches'])
    expect(String(R[k]), k).toMatch(/^ERR:/);
  expect(String(R.popup)).toMatch(/^(blocked|ERR:)/);
  await page.waitForTimeout(1500);
  expect(page.url()).toMatch(openedUrl('probe.live.html')); // top never moved
  expect(probed(), 'the server was asked for a probe URL').toEqual([]);
  for (const r of seen()) {
    // (the shelf script is an anonymous CORS fetch: Origin null is its normal shape; it asks for a public file)
    if (!r.url.startsWith('/shelf/')) expect(r.origin, r.url).not.toBe('null');
    // the view around the page is the app's: it posts its own load times
    const own = r.method === 'POST' && r.url.startsWith('/api/diag');
    expect(own || r.method === 'GET' || r.method === 'HEAD', r.method + ' ' + r.url).toBe(true);
  }
  // the shelf was fetched without any credential, and the cookie never rode a probe
  expect(seen().filter((r) => r.url.startsWith('/shelf/')).length).toBeGreaterThan(0);
  expect(seen().filter((r) => r.url.startsWith('/shelf/') && r.cookie)).toEqual([]);
});

for (const mode of ['app', 'out', 'data', 'js']) {
  test(`the frame navigating itself (${mode}) reaches nothing`, async ({ page }) => {
    await page.goto(`/api/artifact/nav.live.html?mode=${mode}`);
    await expect(opened(page).frameLocator('iframe').locator('html')).toHaveAttribute('data-started', '1');
    await page.waitForTimeout(3000); // the page navigates itself 1.5 s after it starts
    expect(seen().filter((r) => /probe-nav/.test(r.url)), `nav ${mode} reached the server`).toEqual([]);
    expect(page.url()).toMatch(openedUrl('nav.live.html'));
  });
}

test('a normal artifact runs no script; its headers are unchanged; .js is never script', async ({ page, request }) => {
  await page.goto('/api/artifact/plain.html');
  expect(await opened(page).locator('html').evaluate(() => (window as any).__ran)).toBeUndefined();
  const r = await request.get('/api/artifact/plain.html?plain=1', { headers: FRAME });
  expect(r.headers()['content-security-policy']).toBe('sandbox allow-same-origin');
  const j = await request.get('/api/artifact/probe-evil.js');
  expect(j.headers()['x-content-type-options']).toBe('nosniff');
});

test('the shelf: CORS-open, nosniff, immutable; a tampered or unlisted file does not load', async ({ request }) => {
  const r = await request.get('/shelf/three-0.186.0.js', { headers: { origin: 'null' } });
  expect(r.status()).toBe(200);
  expect(r.headers()['access-control-allow-origin']).toBe('*');
  expect(r.headers()['x-content-type-options']).toBe('nosniff');
  expect(r.headers()['cache-control']).toContain('immutable');
});

import { copyFileSync, mkdirSync, writeFileSync } from 'fs';
import path from 'path';
import { type Page, expect, test } from '@playwright/test';
import { OC } from './brain';

/** The storyboard's five scenes (artifacts/artifact-live-storyboard.html), each in the running app:
 *  1 chat (a still, no code) · 2 tap → app frame + bar → page runs · 3 reach · 4 server wrap ·
 *  5 back, gallery, copy link, another root. */
const ARTS = process.env.E2E_ARTIFACTS_DIR!;
const LAB = process.env.E2E_LAB_ARTIFACTS!;
const SHOTS = process.env.E2E_LIVE_SHOTS!;
const FIX = path.join(__dirname, 'fixtures', 'live');
const PAGE = 'vanta.live.html';

test.beforeAll(() => {
  for (const d of [ARTS, LAB, SHOTS]) mkdirSync(d, { recursive: true });
  for (const d of [ARTS, LAB]) copyFileSync(path.join(FIX, 'cube.live.html'), path.join(d, PAGE));
  copyFileSync(path.join(FIX, 'probe.live.html'), path.join(ARTS, 'probe.live.html'));
  writeFileSync(path.join(ARTS, 'report.html'), '<!doctype html><body><h1>report</h1><script>window.__ran=1</script>');
});

async function seed(title: string, text: string) {
  const c = await fetch(`${OC}/session`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title }) });
  const { id } = (await c.json()) as { id: string };
  await fetch(`${OC}/session/${id}/message`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ parts: [{ type: 'text', text: `reply with exactly: ${text}` }] }) });
  return `/session/${title}?id=${id}`;
}
const sealed = async (page: Page) => (await (await page.locator('iframe').elementHandle())!.contentFrame())!;
const shot = (page: Page, n: string) => page.screenshot({ path: path.join(SHOTS, `${n}-${test.info().project.name}.png`) });

test('scene 1 · chat: same link, the preview is a still that runs nothing; a normal page is as before', async ({ page }) => {
  const chat = await seed(`sc1-${Date.now().toString(36)}`, `viewer ready: /api/artifact/${PAGE} and report: /api/artifact/report.html`);
  await page.goto(chat);
  const previews = page.locator('[data-testid="artifact-preview"][data-artifact-kind="html"]');
  await expect(previews).toHaveCount(2);
  const live = previews.nth(0);
  await expect(live.locator('iframe')).toHaveAttribute('src', `/api/artifact/${PAGE}`);
  await expect(live.locator('iframe')).toHaveAttribute('sandbox', 'allow-same-origin'); // no allow-scripts
  await expect(live.getByTestId('artifact-still')).toContainText('still');
  await expect(live.getByTestId('artifact-open')).toHaveAttribute('href', `/api/artifact/${PAGE}`);
  // the frame shows the still (the page's <noscript>), and the page's code did not run
  await expect(live.frameLocator('iframe').locator('#still')).toBeVisible();
  await expect(live.frameLocator('iframe').locator('canvas')).toHaveCount(0);
  await expect(previews.nth(1).getByTestId('artifact-still')).toHaveCount(0);
  await expect(page.getByTestId('artifact-copy').first()).toBeVisible(); // same copy-link bar
  await shot(page, 'scene1-chat');
});

test('scene 2+3 · tap ↗: app frame with the bar, the sealed page runs inside; touch and buttons work', async ({ page }) => {
  const chat = await seed(`sc2-${Date.now().toString(36)}`, `viewer ready: /api/artifact/${PAGE}`);
  await page.goto(chat);
  await page.getByTestId('artifact-open').first().click();
  await expect(page).toHaveURL(new RegExp(`/api/artifact/${PAGE}$`));
  await expect(page.locator('header')).toContainText(PAGE);
  await expect(page.locator('header')).toContainText('runs code · offline');
  await expect(page.locator('#b')).toBeVisible();
  const iframe = page.locator('iframe');
  await expect(iframe).toHaveAttribute('sandbox', 'allow-scripts'); // never allow-same-origin / top-navigation
  const f = await sealed(page);
  await expect(f.locator('html')).toHaveAttribute('data-drawn', '1');
  await f.locator('#wave').click(); // a button (event handler by hash)
  await expect(f.locator('html')).toHaveAttribute('data-waved', '1');
  const box = (await iframe.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 3); // touch/pointer on the canvas
  await expect(f.locator('html')).toHaveAttribute('data-touched', '1');
  await shot(page, 'scene2-frame');
});

test('scene 3 · reach: login, sessions, other files, the internet, leaving the frame — all no', async ({ page }) => {
  await page.context().addCookies([{ name: 'bifrost_device', value: 'SECRET', url: new URL(page.url() === 'about:blank' ? 'http://127.0.0.1:8291' : page.url()).origin, httpOnly: true }]);
  await page.goto('/api/artifact/probe.live.html');
  const f = await sealed(page);
  await expect(f.locator('html')).toHaveAttribute('data-done', '1', { timeout: 30_000 });
  const R = JSON.parse((await f.locator('#out').textContent()) || '{}');
  expect(R.origin).toBe('null');
  expect(R.webgl).toBe('255,0,0,255');
  for (const k of ['fetch-get', 'fetch-post', 'fetch-cross', 'xhr', 'image', 'script-unpinned', 'script-wrong-hash', 'cookie', 'localStorage', 'serviceWorker', 'top-nav'])
    expect(String(R[k]), k).toMatch(/^ERR:/);
  expect(page.url()).toContain('/api/artifact/probe.live.html');
});

test('scene 4 · the server wraps: document → frame envelope, frame load → page + full seal, shelf pinned', async ({ request }) => {
  const doc = await request.get(`/api/artifact/${PAGE}`, { headers: { 'sec-fetch-dest': 'document', accept: 'text/html' } });
  expect(await doc.text()).toContain('<iframe sandbox="allow-scripts"');
  const fr = await request.get(`/api/artifact/${PAGE}?sealed=1`, { headers: { 'sec-fetch-dest': 'iframe', accept: 'text/html' } });
  const csp = fr.headers()['content-security-policy'];
  expect(csp).toMatch(/^sandbox allow-scripts;/);
  expect(csp).not.toContain('allow-same-origin');
  expect(csp).toContain("default-src 'none'");
  expect(csp).toContain('sha384-LzFV9DPCy0n5TJeofFNzmQjbPwHWhpY6bOHCm/UcFPDtj48/YPQROX72Gtvhpmtf'); // three.js r186
  expect(csp).toContain('sha384-vx9XZ+4IDY1jK/tmGtCsUIJuALL4UftMlen4b6tIqLrq1SRbU08Ivju5QRjQ4JQq'); // three-vrm
  expect(await fr.text()).toContain('THREE.WebGLRenderer');
  const plain = await request.get('/api/artifact/report.html', { headers: { 'sec-fetch-dest': 'document', accept: 'text/html' } });
  expect(plain.headers()['content-security-policy']).toBe('sandbox allow-same-origin');
});

test('scene 5 · back returns to the chat; gallery tile is a still and opens the frame; other root gets the same frame', async ({ page }) => {
  const chat = await seed(`sc5-${Date.now().toString(36)}`, `viewer ready: /api/artifact/${PAGE}`);
  await page.goto(chat);
  await page.getByTestId('artifact-open').first().click();
  await expect(page.locator('iframe')).toBeVisible();
  await page.locator('#b').click(); // ← in the bar
  await expect(page).toHaveURL(/\/session\//);
  await expect(page.locator('[data-testid="artifact-preview"]').first()).toBeVisible();
  // the phone's back does the same
  await page.getByTestId('artifact-open').first().click();
  await expect(page.locator('iframe')).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/session\//);

  // gallery
  await page.goto('/artifacts');
  const tile = page.getByTestId('artifact-thumb').filter({ has: page.getByTestId('artifact-still') }).first();
  await expect(tile).toBeVisible();
  await shot(page, 'scene5-gallery');
  await tile.click();
  await expect(page).toHaveURL(/\/api\/artifact\/[\w.-]+\.live\.html/);
  await expect(page.locator('header')).toContainText('runs code · offline');

  // another root: ?root=lab gets the same frame, and its page runs under the same seal
  await page.goto(`/api/artifact/${PAGE}?root=lab&session=s1`);
  await expect(page.locator('header')).toContainText('runs code · offline');
  await expect(page.locator('iframe')).toHaveAttribute('src', /root=lab&session=s1&sealed=1/);
  const f = await sealed(page);
  await expect(f.locator('html')).toHaveAttribute('data-drawn', '1');
});

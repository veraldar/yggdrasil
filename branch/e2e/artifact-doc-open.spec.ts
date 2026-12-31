import { execFileSync } from 'child_process';
import { mkdtempSync, writeFileSync } from 'fs';
import { mkdir, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { type Page, devices, expect, test } from '@playwright/test';
import { opened, openedUrl } from './opened';

/**
 * THE ARTIFACT DOCUMENT REPRO (owner 11-28): a PAIRED phone, pinned channel up, taps an
 * html artifact from the app's artifacts list — the document is a TOP-LEVEL navigation
 * whose client never announces a pin (components/app/artifacts-screen.tsx openArtifact:
 * window.location.assign). The document must OPEN — the artifact's own page, in the same
 * tab — never a bare 401, never an error page, never a hang.
 *
 * Two taps, exactly the phone's:
 *  · row tap: the list opens the document in the SAME tab (location.assign)
 *  · corner tap: the chat/preview pattern (a2346a88) opens a NEW tab (target=_blank)
 *
 * Runs on the devices-mode rig: V09_TLS=1 scripts/v09-ladder.sh e2e/artifact-doc-open.spec.ts
 * (the pinned channel is an https-only feature)
 * (PW_LAN_URL = the phone's door on the rig's dummy LAN; PW_BASE_URL = the console's
 * loopback door; PW_V09_STATE = the rig's state dir — its artifacts-app/ is the served
 * ARTIFACTS_DIR; BIFROST_ADMIN_TOKEN mints the pairing code like pair-ladder does).
 */

const BASE = process.env.PW_BASE_URL || 'http://127.0.0.1:8095';
const LAN = process.env.PW_LAN_URL || '';
const STATE = process.env.PW_V09_STATE || '';

test.skip(process.env.PW_DEVICES_MODE !== '1' || !LAN || !STATE, 'the devices-mode rig only');

const scratch = mkdtempSync(join(tmpdir(), 'artifact-doc-'));

async function scanQr(consolePage: Page): Promise<string> {
  await consolePage.goto(`${BASE}/pair`);
  const qr = consolePage.getByTestId('pair-qr');
  await expect(qr.locator('svg')).toBeVisible();
  const file = join(scratch, 'qr.png');
  writeFileSync(file, await qr.screenshot());
  return execFileSync('zbarimg', ['--raw', '-q', file]).toString().trim();
}

const ARTIFACT = 'artifact-doc-open.html';
const ARTIFACT_BODY =
  '<!doctype html><html><head><meta charset="utf-8"><title>doc open repro</title></head>' +
  '<body><h1 id="proof">the artifact document opened</h1></body></html>';

/** the words of the view and of the page inside it */
const seen = async (page: Page) =>
  `${await page.textContent('body')} ${await opened(page).locator('body').textContent()}`;

async function waitPinned(page: Page) {
  await expect(page.getByTestId('pin-state')).toHaveAttribute('data-state', 'pinned', {
    timeout: 45_000,
  });
}

test('paired phone opens an html artifact document from the artifacts list', async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const desk = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const box = await desk.newPage();
  const phoneCtx = await browser.newContext({ ...devices['Pixel 7'], ignoreHTTPSErrors: true });
  const phone = await phoneCtx.newPage();

  // ---- pair the phone (the QR, decoded — pair-ladder's way)
  const qrUrl = await scanQr(box);
  await phone.goto('about:blank');
  await phone.goto(qrUrl);
  await phone.waitForURL(`${LAN}/`, { timeout: 30_000 });
  await waitPinned(phone);

  // ---- the artifact on disk (the rig's served artifacts dir; the dir exists —
  // the app wrote it at boot)
  const dir = join(STATE, 'artifacts-app');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, ARTIFACT), ARTIFACT_BODY);

  // ---- the list, as the owner walks it (fresh page: no sessionStorage cache;
  // the first fetch happens right after the file landed on disk). The html
  // gallery renders CARDS (data-testid artifact-grid), the tap = openArtifact.
  await phone.goto(`${LAN}/artifacts`);
  const card = phone
    .getByTestId('artifact-grid')
    .getByRole('button', { name: ARTIFACT, exact: true });
  await expect(card).toBeVisible({ timeout: 30_000 });

  // ---- THE OWNER'S TAP: the row opens the document in this tab
  const nav = phone.waitForURL(openedUrl(ARTIFACT), { timeout: 30_000 });
  await card.click();
  await nav;
  // the document's own content painted — never a 401 JSON, never an error page
  await expect(opened(phone).locator('#proof')).toHaveText('the artifact document opened', {
    timeout: 20_000,
  });
  const body = await seen(phone);
  expect(
    body.includes('device token required'),
    'the phone got the auth gate instead of the artifact'
  ).toBe(false);
  await phone.screenshot({ path: join(scratch, 'row-tap-doc.png') });

  // ---- back to the list; the corner pattern: a NEW tab on the document
  await phone.goto(`${LAN}/artifacts`);
  await expect(card).toBeVisible({ timeout: 30_000 });
  const [doc] = await Promise.all([
    phoneCtx.waitForEvent('page'),
    phone.evaluate((name) => window.open(`/api/artifact/${name}`, '_blank', 'noopener'), ARTIFACT),
  ]);
  await doc.waitForURL(openedUrl(ARTIFACT), { timeout: 30_000 });
  await expect(opened(doc).locator('#proof')).toHaveText('the artifact document opened', {
    timeout: 20_000,
  });
  const body2 = await seen(doc);
  expect(body2.includes('device token required'), 'the new tab hit the auth gate').toBe(false);
  await doc.screenshot({ path: join(scratch, 'corner-tap-doc.png') });

  // ---- THE OWNER'S BROKEN CHAIN (11-28, the bridge meter's rows): the announcing window
  // is GONE (the owner's refresh-expiry storm threw the app away; on the phone the
  // navigation's own unload raced the SW's client list the same way). A tab parked on
  // about:blank is exactly that state: the SW stays registered, its pin cache still says
  // "pinned", but NO controlled client announces a pin. Now open the document:
  //  · today the SW's channelless fallback does fetch(e.request) — a synthetic request
  //    whose SameSite=Strict cookie Chromium withholds → the bridge answers 401 and the
  //    owner's tab shows the gate JSON (spin/blank page);
  //  · the fix must carry the credential (retry with credentials: 'include') and let the
  //    document through.
  await doc.close();
  // ---- THE OWNER'S BROKEN CHAIN (11-28, the bridge meter's rows): reload the document
  // after the ANNOUNCING WINDOW IS GONE. The doc tab is a top-level /api/* client the
  // channelless rule covers; with the app page closed, no live window announces a pin:
  //  · today the SW's fallback does fetch(e.request) — a synthetic request whose
  //    SameSite=Strict cookie Chromium withholds → 401, and the tab lands on the /pair
  //    rescue dead end (the owner's hang);
  //  · the fix hands the navigation back to the browser (302), whose own fetch carries
  //    the cookie — the document opens.
  // a quiet same-origin page (no app JS → nothing announces a pin; the app
  // page's pagehide fired bifrostPinGone): exactly the owner's state — a worker
  // still registered, its mode 'pinned', no live pinned window.
  await phone.route('**/quiet', (r) =>
    r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>q</title><body>q</body>' })
  );
  await phone.goto(`${LAN}/quiet`);
  await phone.waitForTimeout(500);
  const dbg = await phone.evaluate(async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    return reg?.active ? 'worker' : 'none';
  });
  console.log('SW present on quiet page:', dbg);
  const [doc2] = await Promise.all([
    phoneCtx.waitForEvent('page'),
    phone.evaluate((name) => window.open(`/api/artifact/${name}`, '_blank', 'noopener'), ARTIFACT),
  ]);
  // a tap opens in seconds; the old SW's 2×10 s wait (then a fallback that may
  // lose the credential on real phones) is the bug — 10 s is already a hang
  await doc2.waitForURL(openedUrl(ARTIFACT), { timeout: 10_000 });
  await expect(opened(doc2).locator('#proof')).toHaveText('the artifact document opened', {
    timeout: 10_000,
  });
  const body3 = await seen(doc2);
  expect(
    body3.includes('device token required'),
    'open with no pinned window lost the credential (the 11-28 bug)'
  ).toBe(false);
  await doc2.screenshot({ path: join(scratch, 'no-window-doc.png') });
});

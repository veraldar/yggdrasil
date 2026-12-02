import { execFileSync } from 'child_process';
import { writeFileSync } from 'fs';
import path from 'path';
import { crc32, deflateSync } from 'zlib';
import {
  type Browser,
  type BrowserContext,
  type Page,
  devices,
  expect,
  test,
} from '@playwright/test';

/**
 * THE OWNER'S TAP (12-02 18:17): the chat said [ljoolq-claim-qr-2.png](/api/artifact/ljoolq-claim-qr-2.png);
 * tapping it opened a page reading {"error":"device token required","reauth":"pair","why":"missing"}.
 * What the box saw (hub/obs/bridge-events-2026-12-02.jsonl, phone diag 4715b5e7):
 *   · every tap of a chat artifact link that afternoon (17:07:44, 17:15:08, 17:15:27, 17:16:59) put the
 *     app in the background and was followed by `api.artifact … gate missing st 401 via edge` rows —
 *     the trunk's edge gate (trunk/src/ap.rs), whose 401 is serde's (keys sorted: error, reauth, why);
 *   · the tab the tap opened carried NO credential at all: from it a whole app load (17:08:40,
 *     17:10:56) asked /api/pair/refresh with no refresh cookie either (app-events "refresh missing"),
 *     while the app's own refreshes passed (17:07:44, 17:22:45). The chat link is target=_blank, and
 *     the phone hands a new tab to a browsing context that holds none of the app's cookies.
 *   · the edge answered that page load with a bare JSON 401 — the app's /pair rescue for a page load
 *     (lib/gate.ts, 11-26) never ran: behind the trunk the edge refuses first.
 * Two halves, two fixes: the chat's link to the box's own file opens IN the app's window (where its
 * cookie and its pinned channel are), and the edge answers a page load it refuses with the /pair page
 * in place (the app gate's rule), never JSON.
 * And the owner's follow-up (via MAIN): "png in session should display, so do other artifacts" — a
 * picture the agent links shows in the chat (a film too, on play), and no tap on the box's own files —
 * the corner key, the pdf card, a file chip, the gallery's corner key — opens a new tab.
 *
 * Runs on sim/artifact-tap-e2e.sh: the phone talks ONLY to the trunk ap (AT_DOOR), the console mints
 * pairing codes on loopback (AT_BASE), the brain is the rig's (E2E_OC_URL).
 */
const DOOR = process.env.AT_DOOR || '';
const BASE = process.env.AT_BASE || '';
const STATE = process.env.AT_STATE || '';
const OC = process.env.E2E_OC_URL || '';
const ARTS = process.env.AT_ARTIFACTS || path.join(STATE, 'artifacts');
test.skip(!DOOR || !BASE || !STATE || !OC, 'run with sim/artifact-tap-e2e.sh');

const NAME = 'at-tap-proof.png';
const ART = `${DOOR}/api/artifact/${NAME}`;
const PHONE = { ...devices['Pixel 7'], ignoreHTTPSErrors: true };

/** a real 24×24 PNG (a document the browser draws: naturalWidth > 0) */
function png(w: number, h: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // truecolor
  const rows = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      rows.set([(x * 10) & 255, (y * 10) & 255, 200], y * (w * 3 + 1) + 1 + x * 3);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const SHOWN = 'at-tap-shown.png';
const PAGE = 'at-tap-page.html';
const NOTE = 'at-tap-note.md';
const FILM = 'at-tap-film.mp4';

test.beforeAll(() => {
  writeFileSync(path.join(ARTS, NAME), png(24, 24));
  writeFileSync(path.join(ARTS, SHOWN), png(24, 24));
  writeFileSync(
    path.join(ARTS, PAGE),
    '<!doctype html><meta charset="utf-8"><h1 id="page-proof">the page itself</h1>'
  );
  writeFileSync(path.join(ARTS, NOTE), '# a note\n\nthe note itself\n');
  // a one-second film: VP9 in mp4 (the store serves .mp4; Chromium here plays no H.264)
  execFileSync('ffmpeg', [
    '-loglevel',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    'testsrc=duration=1:size=64x48:rate=10',
    '-c:v',
    'libvpx-vp9',
    '-b:v',
    '50k',
    path.join(ARTS, FILM),
  ]);
});

/** a phone paired THROUGH THE DOOR (the code minted on the box's console, claimed via the trunk) */
async function pairedPhone(browser: Browser): Promise<BrowserContext> {
  const desk = await browser.newContext();
  const minted = await (await desk.request.post(`${BASE}/api/pair/code`)).json();
  const code = new URLSearchParams(String(minted.url).split('#')[1]).get('code');
  await desk.close();
  const phone = await browser.newContext(PHONE);
  const claim = await phone.request.post(`${DOOR}/api/pair/claim`, {
    data: { code, name: 'tap-probe' },
  });
  expect(claim.status(), 'pair through the trunk').toBe(200);
  expect((await phone.cookies()).find((c) => c.name === 'bifrost_device')?.sameSite).toBe('Strict');
  return phone;
}

/** MAIN (where the owner tapped: /session/main) answering with `reply` — artifacts linked the way the
 *  owner's were. "[MAIN]" is the coordinator, made once: it runs on the root's own model (the mock). */
let mainId = '';
async function seedChat(reply = `here it is [${NAME}](/api/artifact/${NAME})`): Promise<string> {
  if (!mainId) {
    const created = await fetch(`${OC}/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '[MAIN]' }),
    });
    expect(created.ok, `create MAIN → ${created.status}`).toBe(true);
    mainId = ((await created.json()) as { id: string }).id;
  }
  const msg = await fetch(`${OC}/session/${mainId}/message`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ parts: [{ type: 'text', text: `reply verbatim: ${reply}` }] }),
  });
  expect(msg.ok, `seed message → ${msg.status}`).toBe(true);
  return '/session/main';
}

/** what the owner must see: the file itself — never the JSON line */
async function expectArtifact(p: Page, what: string) {
  await p.waitForLoadState('domcontentloaded');
  await expect
    .poll(
      async () => {
        const [type, text] = await p
          .evaluate(() => [document.contentType, document.body?.innerText.slice(0, 160) || ''])
          .catch(() => ['', '']);
        return `${type} ${type === 'image/png' ? '' : text}`.trim();
      },
      {
        message: `${what}: the artifact must open (not a JSON 401, not the pair page)`,
        timeout: 20_000,
      }
    )
    .toBe('image/png');
  expect(await p.evaluate(() => document.images[0]?.naturalWidth || 0)).toBe(24);
}

test("the owner's tap (12-02 18:17): the chat's artifact link lands on the artifact", async ({
  browser,
}) => {
  const phone = await pairedPhone(browser);
  const chat = await phone.newPage();
  await chat.goto(`${DOOR}${await seedChat()}`);
  const link = chat.getByRole('link', { name: NAME, exact: true });
  await expect(link).toBeVisible({ timeout: 30_000 });
  const href = new URL((await link.getAttribute('href')) || '', DOOR).href;
  expect(href).toBe(ART);

  // The tap. A NEW browsing context is what the phone did with target=_blank: the address went to a
  // context holding none of the app's cookies (the meter above) — modelled exactly: any page the tap
  // opens is closed and its address opened in a fresh context, as the phone did.
  const popup = phone.waitForEvent('page', { timeout: 8_000 }).then(
    (p) => ({ p }),
    () => null
  );
  const inPlace = chat.waitForURL(/\/api\/artifact\//, { timeout: 8_000 }).then(
    () => 'in-place' as const,
    () => null
  );
  await link.tap();
  const opened = await Promise.race([popup, inPlace]);
  let view: Page;
  if (opened && opened !== 'in-place') {
    await opened.p.close();
    const elsewhere = await browser.newContext(PHONE);
    view = await elsewhere.newPage();
    await view.goto(href);
  } else {
    view = chat;
  }
  await expectArtifact(
    view,
    opened === 'in-place' ? 'the tap, in the app window' : 'the tap, in a new tab'
  );
  expect(opened, 'the tap stays in the app window (where its cookie and pinned channel are)').toBe(
    'in-place'
  );
  // and back is the chat again
  await chat.goBack();
  await expect(chat).toHaveURL(/\/session\/main/);
  await expect(chat.getByRole('link', { name: NAME, exact: true })).toBeVisible({
    timeout: 30_000,
  });
});

test('"png in session should display": a linked picture shows in the chat, a tap opens it full screen there', async ({
  browser,
}) => {
  const phone = await pairedPhone(browser);
  let popups = 0;
  phone.on('page', () => popups++);
  const chat = await phone.newPage();
  await chat.goto(`${DOOR}${await seedChat(`the code [${SHOWN}](/api/artifact/${SHOWN})`)}`);
  // drawn in the chat, its bytes loaded with the page's own credential through the door
  const shown = chat.locator('[data-testid="artifact-preview"][data-artifact-kind="image"]').last();
  await expect(shown).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(() => shown.locator('img').evaluate((i: HTMLImageElement) => i.naturalWidth), {
      message: 'the picture is drawn in the chat',
    })
    .toBe(24);
  // a tap: the app's own full-screen view — the chat stays where it is, no tab
  await shown.getByRole('button', { name: `view ${SHOWN}` }).tap();
  const full = chat.locator('[data-lightbox] img');
  await expect(full).toBeVisible();
  expect(await full.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(24);
  await expect(chat).toHaveURL(/\/session\/main/);
  expect(popups).toBe(1); // the chat page itself, nothing else
});

test("no tap on the box's own files opens a new tab — chat (link, corner key, pdf card) and gallery", async ({
  browser,
}) => {
  const phone = await pairedPhone(browser);
  let popups = 0;
  phone.on('page', () => popups++);
  const chat = await phone.newPage();
  await chat.goto(
    `${DOOR}${await seedChat(
      `files: [page](/api/artifact/${PAGE}) /api/artifact/${NOTE} /api/artifact/at-tap-paper.pdf /api/artifact/${FILM}`
    )}`
  );
  await expect(chat.getByRole('link', { name: `open ${NOTE}`, exact: true })).toBeVisible({
    timeout: 30_000,
  });
  // every way the chat offers into the box's own files stays in this window
  expect(await chat.locator('a[href^="/api/"]').count()).toBeGreaterThan(4);
  await expect(chat.locator('a[href^="/api/"][target]')).toHaveCount(0);
  // the film shows as a player, and plays from the box (nothing loads before)
  const film = chat.locator('video[data-artifact-kind="video"]').last();
  await expect(film).toHaveAttribute('src', `/api/artifact/${FILM}`);
  await expect(film).toHaveAttribute('preload', 'none');
  await film.evaluate((v: HTMLVideoElement) => v.load());
  await expect
    .poll(() => film.evaluate((v: HTMLVideoElement) => v.readyState), { message: 'the film loads' })
    .toBeGreaterThan(0);
  // the html preview's corner key: the page itself, here; back = the chat
  await chat.getByRole('link', { name: `open ${PAGE}`, exact: true }).tap();
  await expect(chat).toHaveURL(new RegExp(`/api/artifact/${PAGE}$`));
  await expect(chat.locator('#page-proof')).toHaveText('the page itself');
  await chat.goBack();
  await expect(chat).toHaveURL(/\/session\/main/);
  // the gallery's corner key, the same
  await chat.goto(`${DOOR}/artifacts`);
  await chat.getByRole('button', { name: `open ${PAGE}`, exact: true }).tap();
  await expect(chat).toHaveURL(new RegExp(`/api/artifact/${PAGE}$`));
  await expect(chat.locator('#page-proof')).toHaveText('the page itself');
  await chat.goBack();
  await expect(chat).toHaveURL(/\/artifacts$/);
  // and the gallery plays a film (it showed "loading…" for ever)
  await chat.getByRole('button', { name: 'all', exact: true }).tap();
  await chat.locator(`[data-testid="artifact-row"][data-name="${FILM}"]`).tap();
  const played = chat.locator(`video[src="/api/artifact/${FILM}"]`);
  await expect(played).toBeVisible();
  await expect
    .poll(() => played.evaluate((v: HTMLVideoElement) => v.readyState), {
      message: 'the gallery film loads',
    })
    .toBeGreaterThan(0);
  expect(popups, 'only the chat page itself — no tab').toBe(1);
});

test('a page load the edge refuses (cookie withheld on a link from another site): /pair in place, then the artifact', async ({
  browser,
}) => {
  const phone = await pairedPhone(browser);
  // the proof the premise holds: the tap's first request reaches the door with no cookie
  const firstCookie: Promise<string>[] = [];
  phone.on('request', (r) => {
    if (r.url() === ART) firstCookie.push(r.allHeaders().then((h) => h['cookie'] || ''));
  });
  const other = await phone.newPage();
  await other.route('http://elsewhere.test/**', (r) =>
    r.fulfill({
      contentType: 'text/html',
      body: `<a id="l" target="_blank" rel="noreferrer" href="${ART}">${NAME}</a>`,
    })
  );
  await other.goto('http://elsewhere.test/chat');
  const [tab] = await Promise.all([phone.waitForEvent('page'), other.click('#l')]);
  await expectArtifact(tab, 'a link from another site');
  expect(
    firstCookie.length,
    'the tab asked twice: the refused load, then the one after /pair'
  ).toBeGreaterThan(1);
  expect(await firstCookie[0], 'the first load of the tap carried no cookie').not.toContain(
    'bifrost_device'
  );
});

test('a stranger through the door: the pair page, never the file, never a JSON line — a script still gets its 401', async ({
  browser,
}) => {
  const ctx = await browser.newContext(PHONE);
  const tab = await ctx.newPage();
  const res = await tab.goto(ART);
  await expect(tab.getByTestId('pair-quiet')).toBeVisible({ timeout: 20_000 });
  expect(await tab.evaluate(() => document.contentType)).toBe('text/html');
  await expect(tab.locator('body')).not.toContainText('device token required');
  // the page served in place of the file is never kept under the file's address
  expect(res?.headers()['cache-control'] || '').toContain('no-store');
  // an app script's fetch still reads the status line it acts on
  const fetched = await ctx.request.get(ART, { headers: { accept: '*/*' } });
  expect(fetched.status()).toBe(401);
  expect(await fetched.json()).toMatchObject({ error: 'device token required', why: 'missing' });
});

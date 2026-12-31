import { execFileSync } from 'child_process';
import { readFileSync, readdirSync, writeFileSync } from 'fs';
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
import { opened, openedUrl } from './opened';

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
const BIG = 'at-tap-big-page.html';

/** a page the size of the owner's skins-pitch.html (53 KB, ~16 KB gzipped): an inline style, a
 *  dozen sections of varied words (gzip keeps a third), and its LAST element marks "all of it came" */
function bigPage(): string {
  const words =
    'tree root skin theme branch leaf voice phone pitch door channel pinned box file page'.split(
      ' '
    );
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const para = (n: number) =>
    Array.from({ length: n }, () =>
      rnd() < 0.3 ? Math.floor(rnd() * 1e6).toString(36) : words[Math.floor(rnd() * words.length)]
    ).join(' ');
  const css = Array.from(
    { length: 120 },
    (_, i) =>
      `.s${i}{color:#${Math.floor(rnd() * 0xffffff)
        .toString(16)
        .padStart(6, '0')};margin:${i % 7}px}`
  ).join('');
  const sections = Array.from(
    { length: 12 },
    (_, i) => `<section class="s${i}"><h2>${i + 1}. ${para(4)}</h2><p>${para(720)}</p></section>`
  ).join('');
  return (
    `<!doctype html><html><head><meta charset="utf-8"><title>big page</title><style>${css}</style></head>` +
    `<body><h1 id="page-top">the top of the page</h1>${sections}<p id="page-end">the end of the page</p></body></html>`
  );
}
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
  // the brain rewrites a reply that links a file that is not there
  writeFileSync(path.join(ARTS, 'at-tap-paper.pdf'), '%PDF-1.4\n%%EOF\n');
  writeFileSync(path.join(ARTS, BIG), bigPage());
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
    // the owner's turn, as the app sends it (the door's secret + the mark): a bare post is stored as
    // a hidden probe, and the chat these tests read would be empty
    headers: {
      'content-type': 'application/json',
      'x-ygg-door': readFileSync(path.join(STATE, '.config/yggdrasil/door-token'), 'utf8').trim(),
    },
    body: JSON.stringify({
      parts: [{ type: 'text', text: `reply verbatim: ${reply}` }],
      meta: { person: 'owner' },
    }),
  });
  expect(msg.ok, `seed message → ${msg.status}`).toBe(true);
  return '/session/main';
}

/** what the owner must see: the picture itself, over its comment field — never the JSON line */
async function expectArtifact(p: Page, what: string) {
  await p.waitForLoadState('domcontentloaded');
  const why = `${what}: the artifact must open (not a JSON 401, not the pair page)`;
  await expect(p, why).toHaveURL(openedUrl(NAME), { timeout: 20_000 });
  const img = p.locator('img[data-testid=comments-page]');
  await expect
    .poll(() => img.evaluate((e: HTMLImageElement) => e.naturalWidth).catch(() => 0), {
      message: why,
      timeout: 20_000,
    })
    .toBe(24);
  await expect(p.getByTestId('comment-field')).toBeVisible();
  await expect(p.getByTestId('comments-send')).toBeVisible();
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
  const inPlace = chat.waitForURL(openedUrl(NAME), { timeout: 8_000 }).then(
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
  await expect(chat).toHaveURL(openedUrl(PAGE));
  await expect(opened(chat).locator('#page-proof')).toHaveText('the page itself');
  await chat.goBack();
  await expect(chat).toHaveURL(/\/session\/main/);
  // the gallery's corner key, the same
  await chat.goto(`${DOOR}/artifacts`);
  await chat.getByRole('button', { name: `open ${PAGE}`, exact: true }).tap();
  await expect(chat).toHaveURL(openedUrl(PAGE));
  await expect(opened(chat).locator('#page-proof')).toHaveText('the page itself');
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

/**
 * THE OWNER'S OPEN (12-04 08:09:13, phone diag 4715b5e7 on the public door): the gallery's corner key
 * "open skins-pitch.html" (53 KB) — nothing showed for 12.6 s, then back (08:09:26 the gallery loads
 * again). The bridge meter: one `api.artifact` stream, 16 322 B (the whole gzipped page), 456 ms, ttfb
 * 3 ms, `via tunnel` — and in the same millisecond `peer.end … why: gone`: the phone's pinned channel.
 * The service worker carried the navigation over the pinned channel of the very window the navigation
 * replaces; the answer's body is a stream that window feeds, and the navigation commits on the head —
 * the window unloads, its channel closes, the body never completes. A ~70 B page (the test above)
 * rides in with the head, which is why nothing caught it. The page must paint WHOLE, fast.
 */
/** the phone is not on the box's loopback: every packet to or from the door's address (the phone ⇄ ap
 *  hop, the bridge ⇄ ap hop, the pinned channel's media path) waits `ms` each way — a WAN's round trip.
 *  In the rig's own network namespace only (AT_NETNS: sim/artifact-tap-e2e.sh runs us as its root). */
function wan(ms: number): () => void {
  if (process.env.AT_NETNS !== '1') return () => {};
  const tc = (...a: string[]) => execFileSync('tc', a, { stdio: 'ignore' });
  tc('qdisc', 'add', 'dev', 'lo', 'root', 'handle', '1:', 'prio');
  tc('qdisc', 'add', 'dev', 'lo', 'parent', '1:3', 'handle', '30:', 'netem', 'delay', `${ms}ms`);
  tc(
    'filter',
    'add',
    'dev',
    'lo',
    'protocol',
    'ip',
    'parent',
    '1:0',
    'prio',
    '3',
    'u32',
    'match',
    'ip',
    'dst',
    `${new URL(DOOR).hostname}/32`,
    'flowid',
    '1:3'
  );
  return () => {
    try {
      tc('qdisc', 'del', 'dev', 'lo', 'root');
    } catch {
      /* already gone */
    }
  };
}

test('a big html page opened in place from the gallery paints whole over the pinned channel (owner 12-04 08:09)', async ({
  playwright,
}) => {
  // the door's certificate is the rig's own: Chromium registers no service worker on a certificate
  // error, so no other test here runs the worker that carries the phone's requests — this one does
  const browser = await playwright.chromium.launch({ args: ['--ignore-certificate-errors'] });
  // the owner's phone: 4G/Wi-Fi to the VPS, the VPS to the box — 120 ms round trips, not loopback's
  // zero, at which the whole page arrives with its head and the fault hides
  const lan = wan(60);
  try {
    // paired the phone's way: the QR's address (its fragment pins the box key) opened through the door
    const desk = await browser.newContext();
    const minted = await (await desk.request.post(`${BASE}/api/pair/code`)).json();
    await desk.close();
    expect(String(minted.url), 'the QR pins the box key').toContain('fp=');
    const phone = await browser.newContext(PHONE);
    const page = await phone.newPage();
    await page.goto(String(minted.url));
    await page.waitForURL((u) => u.pathname !== '/pair', { timeout: 30_000 });
    await page.goto(`${DOOR}/artifacts`);
    await expect(page.getByTestId('pin-state')).toHaveAttribute('data-state', 'pinned', {
      timeout: 45_000,
    });
    // the worker carries the page's requests (the phone's case: the bridge meter said `via tunnel`)
    await expect
      .poll(() => page.evaluate(() => !!navigator.serviceWorker?.controller), {
        message: 'the service worker controls the page',
      })
      .toBe(true);
    const key = page.getByRole('button', { name: `open ${BIG}`, exact: true });
    await expect(key).toBeVisible({ timeout: 30_000 });
    const t0 = Date.now();
    await key.tap();
    await expect(page).toHaveURL(openedUrl(BIG), { timeout: 10_000 });
    await expect(opened(page).locator('#page-top')).toBeVisible({ timeout: 15_000 });
    const firstMs = Date.now() - t0;
    await expect(
      opened(page).locator('#page-end'),
      'the last element of the page arrives'
    ).toHaveText('the end of the page', { timeout: 15_000 });
    const wholeMs = Date.now() - t0;
    console.log(`[open] ${BIG}: top painted ${firstMs} ms, whole page ${wholeMs} ms after the tap`);
    test
      .info()
      .annotations.push({ type: 'open-ms', description: `top ${firstMs} · whole ${wholeMs}` });
    expect(wholeMs, 'the whole page is there within 5 s of the tap').toBeLessThan(5_000);
    await page.goBack();
    await expect(page).toHaveURL(/\/artifacts$/);
    // and the next time it does not open, the logs say why: the app's line for the request (status,
    // bytes, time, page or fetch, the pinned channel or not, which door) …
    const served = new RegExp(
      `\\[artifact\\] \\S+ GET /api/artifact/${BIG} 200 \\d+B \\d+ms dest=document via=pinned door=public`
    );
    await expect
      .poll(() => readFileSync(path.join(STATE, 'app.log'), 'utf8').match(served)?.[0] || '', {
        message: "the app's log has the open",
      })
      .not.toBe('');
    // … and the phone's: what the service worker did with the page (its diag log on the box), handed
    // to the app's next page — this run's line (its own time after the tap), not an older one
    const diag = path.join(process.env.AT_APP_DIR || process.cwd(), '.diag');
    const sw = new RegExp(
      `\\[sw\\] \\([^)]*\\) (\\S+) doc /api/artifact/${BIG} 200 \\d+ B via pinned: head \\d+ ms, whole \\d+ ms`,
      'g'
    );
    await expect
      .poll(
        () =>
          readdirSync(diag)
            .filter((f) => f.startsWith('diag-'))
            .flatMap((f) => [...readFileSync(path.join(diag, f), 'utf8').matchAll(sw)])
            .filter((m) => Date.parse(m[1]) >= t0)
            .map((m) => m[0])
            .join(''),
        { message: "the phone's diag log has the worker's line for this open", timeout: 30_000 }
      )
      .not.toBe('');
  } finally {
    lan();
    await browser.close();
  }
});

/**
 * COMMENTS ON A PLAN PAGE (owner 12-26: "need to be able to add comments in it for each point and a btn
 * send back"): the chat's link, tapped on a paired phone through the door with the pinned channel up,
 * lands on the app's view with a box under each point; the words survive a reload and reach MAIN.
 */
const PLAN = 'at-tap-plan.html';

test('a plan page tapped in the chat takes comments and sends them to MAIN over the pinned channel', async ({
  playwright,
}) => {
  writeFileSync(
    path.join(ARTS, PLAN),
    '<!doctype html><html><head><meta charset="utf-8"><meta name="ygg-comments" content="main"></head>' +
      '<body><details data-comment="1" open><summary>one</summary><p>first point</p></details>' +
      '<details data-comment="2"><summary>two</summary><p>second point</p></details></body></html>'
  );
  const browser = await playwright.chromium.launch({ args: ['--ignore-certificate-errors'] });
  const lan = wan(60);
  try {
    const desk = await browser.newContext();
    const minted = await (await desk.request.post(`${BASE}/api/pair/code`)).json();
    await desk.close();
    const phone = await browser.newContext(PHONE);
    const page = await phone.newPage();
    await page.goto(String(minted.url));
    await page.waitForURL((u) => u.pathname !== '/pair', { timeout: 30_000 });
    const chat = await seedChat(`the plan [${PLAN}](/api/artifact/${PLAN})`);
    await page.goto(`${DOOR}${chat}`);
    await expect(page.getByTestId('pin-state')).toHaveAttribute('data-state', 'pinned', {
      timeout: 45_000,
    });
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker?.controller)).toBe(true);

    const t0 = Date.now();
    await page.getByRole('link', { name: PLAN, exact: true }).tap();
    await expect(page).toHaveURL(new RegExp(`/artifacts/comments\\?name=${PLAN}$`), {
      timeout: 15_000,
    });
    const box = (n: number) =>
      page.frameLocator('[data-testid=comments-page]').locator(`textarea[data-point="${n}"]`);
    await expect(box(2)).toBeVisible({ timeout: 30_000 });
    console.log(`[comments] boxes ${Date.now() - t0} ms after the tap`);

    // the foot stands alone: "end to end" is not said over it
    await expect(page.getByTestId('pin-state')).toBeHidden();
    await expect(page.getByTestId('comments-said')).toBeHidden();
    const words = `over the pinned channel ${Date.now().toString(36)}`;
    await box(1).fill(words);
    await page.reload();
    await expect(box(1)).toHaveValue(words, { timeout: 30_000 });
    await expect(page.getByTestId('pin-state')).toHaveAttribute('data-state', 'pinned', {
      timeout: 45_000,
    });

    const posted = page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().endsWith('/api/session/main/messages')
    );
    await page.getByTestId('comments-send').tap();
    const res = await posted;
    expect(res.status()).toBe(200);
    expect(res.fromServiceWorker(), 'the send rides the worker (the pinned channel)').toBe(true);
    await expect(page.getByTestId('comments-said')).toHaveText(/sent to MAIN/);
    const mine = async () => {
      const list = (await (await fetch(`${OC}/session/${mainId}/message`)).json()) as Array<{
        info: { role: string };
        parts: Array<{ type: string; text?: string }>;
      }>;
      return list
        .filter((m) => m.info.role === 'user')
        .map((m) => m.parts.map((p) => p.text || '').join(''))
        .filter((t) => t.includes(words));
    };
    await expect
      .poll(mine, { timeout: 30_000 })
      .toEqual([`Comments on /api/artifact/${PLAN}\n\nPoint 1: ${words}`]);
    // the bridge saw it come through the tunnel, not the edge
    await expect
      .poll(
        () =>
          readdirSync(path.join(STATE, 'obs'))
            .filter((f) => f.startsWith('bridge-events'))
            .flatMap((f) => readFileSync(path.join(STATE, 'obs', f), 'utf8').split('\n'))
            .filter((l) => l.includes('api.session') && l.includes('"tunnel"')).length,
        { timeout: 30_000 }
      )
      .toBeGreaterThan(0);
    // and MAIN's chat shows the owner his own words
    await page.goto(`${DOOR}${chat}`);
    await expect(page.getByText(`Point 1: ${words}`, { exact: true })).toBeVisible({
      timeout: 30_000,
    });
  } finally {
    lan();
    await browser.close();
  }
});

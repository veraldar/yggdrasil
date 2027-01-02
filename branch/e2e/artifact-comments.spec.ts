/** Comments on an artifact page: a box under each point, kept over a reload, "send back" posts the
 *  owner's words to the session. Run against a twin (playwright.artifact-comments.config.ts). */
import { type ChildProcess, spawn } from 'child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'fs';
import * as http from 'http';
import type { AddressInfo } from 'net';
import { tmpdir } from 'os';
import path from 'path';
import { type Page, expect, test } from '@playwright/test';
import { opened, openedUrl, sealedFrame } from './opened';

const ART = process.env.AC_ARTIFACTS || '';
const RUN = Date.now().toString(36);
const NAME = `ac-${RUN}.html`;

// its script and handler would mark the page if anything of its own ran
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="ygg-comments" content="main"><title>Fixture</title>
<style>:root{--p:#fff;--l:#ccc;--ink:#111;--m:#555}html{height:100%}body{min-height:100vh;margin:0 auto;max-width:640px;padding:18px 14px 50px;background:#eee;color:#111;font:16px/1.45 system-ui}
details{border:1px solid #ccc;border-radius:12px;margin:8px 0;padding:8px}@media(prefers-color-scheme:dark){body{background:#111;color:#eee}}</style></head>
<body><h1>Fixture</h1>
<details data-comment="1" open><summary><b>Your yes is a tap</b></summary><p>first</p></details>
<details data-comment="2"><summary><b>Second</b></summary><p style="height:600px">tall</p></details>
<details data-comment="3" data-comment-to="nobody-lead-${RUN}"><summary><b>Third, a session that is gone</b></summary><p>third</p></details>
<script>parent.document.title='PWNED'</script><img src="x" onerror="parent.document.title='PWNED'">
<p id="end">the end of the page</p></body></html>`;

test.beforeAll(() => {
  expect(ART, 'AC_ARTIFACTS = the twin artifacts dir').not.toBe('');
  writeFileSync(path.join(ART, NAME), PAGE);
});
const copyFile = () => path.join(ART, 'comments', `${NAME}.json`);
test.afterAll(() => {
  rmSync(path.join(ART, NAME), { force: true });
  rmSync(copyFile(), { force: true });
});
const copied = () => (existsSync(copyFile()) ? readFileSync(copyFile(), 'utf8') : '');

const box = (page: Page, id: string) =>
  page.frameLocator('[data-testid=comments-page]').locator(`textarea[data-point="${id}"]`);
const send = (page: Page) => page.getByTestId('comments-send');
const said = (page: Page) => page.getByTestId('comments-said');
const field = (page: Page) => page.getByTestId('comment-field');
/** who gets the words stands in the empty field */
const target = field;

/** the owner's messages in the twin's MAIN that hold `mark` */
async function inMain(page: Page, mark: string): Promise<string[]> {
  const r = await page.request.get('/api/session/main/messages');
  expect(r.ok()).toBeTruthy();
  const d = await r.json();
  const list: Array<{ role: string; text: string }> = Array.isArray(d) ? d : d.messages;
  return list.filter((m) => m.role === 'user' && m.text.includes(mark)).map((m) => m.text);
}
const arrives = async (page: Page, mark: string, n: number) =>
  expect.poll(async () => (await inMain(page, mark)).length, { timeout: 30_000 }).toBe(n);

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('bifrost-door', 'done'));
});

test('the artifact link opens with a box under each point; the words survive a reload', async ({
  page,
}) => {
  await page.goto('/artifacts');
  await page.goto(`/api/artifact/${NAME}`);
  await expect(page).toHaveURL(new RegExp(`/artifacts/comments\\?name=${NAME}$`));
  for (const id of ['1', '2', '3']) await expect(box(page, id)).toBeVisible();
  await expect(send(page)).toBeDisabled();
  await box(page, '1').fill(`keep me ${RUN}`);
  await box(page, '2').fill('a second line\nand a third\nand a fourth');
  await expect(send(page)).toHaveText('2');
  await expect(target(page)).toHaveAttribute('placeholder', 'comment to MAIN');
  await page.reload();
  await expect(box(page, '1')).toHaveValue(`keep me ${RUN}`);
  await expect(box(page, '2')).toHaveValue('a second line\nand a third\nand a fourth');
  await expect(box(page, '3')).toHaveValue('');
  // nothing was sent by opening, typing or reloading
  expect(await inMain(page, RUN)).toHaveLength(0);
  // back goes where the link was tapped, not round the redirect
  await page.goBack();
  await expect(page).toHaveURL(/\/artifacts$/);
  // the page's own code never ran
  await page.goto(`/api/artifact/${NAME}`);
  await expect(box(page, '1')).toBeVisible();
  await page.waitForTimeout(600);
  expect(await page.title()).not.toBe('PWNED');
});

test('at 360 px: nothing wider than the screen, one scroll, the bar always there', async ({
  page,
}) => {
  await page.goto(`/api/artifact/${NAME}`);
  await expect(box(page, '1')).toBeVisible();
  const fits = () =>
    page.evaluate(() => {
      const f = document.querySelector('iframe')!;
      const d = f.contentDocument!;
      return {
        wide: document.documentElement.scrollWidth,
        frame: f.getBoundingClientRect().height,
        page: d.documentElement.getBoundingClientRect().height,
        boxes: [...d.querySelectorAll('textarea')].map((t) => t.getBoundingClientRect().right),
      };
    });
  const at = await fits();
  expect(at.wide).toBeLessThanOrEqual(360);
  for (const right of at.boxes) expect(right).toBeLessThanOrEqual(360);
  expect(Math.abs(at.frame - at.page)).toBeLessThan(2);
  // and it stays so: the fixture is sized by the screen (min-height:100vh), which must not feed back
  await page.waitForTimeout(1500);
  expect((await fits()).frame).toBe(at.frame);
  await expect(page.getByTestId('comment-field')).toBeInViewport({ ratio: 1 });
  await expect(send(page)).toBeInViewport({ ratio: 1 });
  // a point opened makes the page taller, and the frame with it (no scroll inside the frame)
  await page
    .frameLocator('[data-testid=comments-page]')
    .locator('[data-comment="2"] summary')
    .click();
  await expect.poll(async () => (await fits()).frame).toBeGreaterThan(at.frame + 500);
  const open = await fits();
  expect(Math.abs(open.frame - open.page)).toBeLessThan(2);
  await expect(send(page)).toBeInViewport({ ratio: 1 });
  // scrolled to the end, the bar covers nothing of the page
  await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
  const [frame, bar] = [
    (await page.getByTestId('comments-page').boundingBox())!,
    (await page.getByTestId('comment-bar').boundingBox())!,
  ];
  expect(frame.y + frame.height).toBeLessThanOrEqual(bar.y + 1);
  // and a long comment grows its box
  const h = () => box(page, '1').evaluate((t) => t.getBoundingClientRect().height);
  const short = await h();
  await box(page, '1').fill('word '.repeat(60));
  await expect.poll(h).toBeGreaterThan(short * 2);
});

test('a page with boxes of its own has the field for the whole of it too, sent with them', async ({
  page,
}) => {
  const name = `ac-both-${RUN}.html`; // a page no other test wrote on
  writeFileSync(path.join(ART, name), PAGE);
  await page.goto(`/api/artifact/${name}`);
  await expect(box(page, '1')).toBeVisible();
  const whole = page.getByTestId('comment-field');
  await whole.fill(`${RUN}-w all of it`);
  await box(page, '2').fill(`${RUN}-w second`);
  await expect(send(page)).toHaveText('2');
  await page.reload();
  await expect(whole).toHaveValue(`${RUN}-w all of it`);
  await send(page).click();
  await expect(said(page)).toHaveText(/^sent to MAIN/);
  await expect(whole).toHaveValue('');
  await arrives(page, `${RUN}-w`, 1);
  expect((await inMain(page, `${RUN}-w`))[0]).toBe(
    `Comments on /api/artifact/${name}\n\nPoint 2: ${RUN}-w second\n\n${RUN}-w all of it`
  );
  rmSync(path.join(ART, name), { force: true });
  rmSync(path.join(ART, 'comments', `${name}.json`), { force: true });
});

test('send back: the words reach MAIN once, a change goes alone, no page title goes', async ({
  page,
}) => {
  await page.goto(`/api/artifact/${NAME}`);
  await box(page, '1').fill(`no ${RUN}-a`);
  await box(page, '2').fill(`later ${RUN}-b`);
  await send(page).click();
  await expect(said(page)).toHaveText(/^sent to MAIN/);
  await arrives(page, `${RUN}-a`, 1);
  const [msg] = await inMain(page, `${RUN}-a`);
  expect(msg).toBe(
    `Comments on /api/artifact/${NAME}\n\nPoint 1: no ${RUN}-a\n\nPoint 2: later ${RUN}-b`
  );
  expect(msg).not.toContain('tap');
  await expect(send(page)).toBeDisabled();
  await expect(
    page.frameLocator('[data-testid=comments-page]').locator('.ygg-c small').first()
  ).toHaveText('sent ✓');
  // sent words are still there after a reload, and are not offered again
  await page.reload();
  await expect(box(page, '1')).toHaveValue(`no ${RUN}-a`);
  await expect(send(page)).toBeDisabled();
  await box(page, '2').fill(`now ${RUN}-c`);
  await expect(send(page)).toHaveText('');
  await send(page).click();
  await arrives(page, `${RUN}-c`, 1);
  expect((await inMain(page, `${RUN}-c`))[0]).toBe(
    `Comments on /api/artifact/${NAME}\n\nPoint 2 (changed): now ${RUN}-c`
  );
});

test.describe('a bad line', () => {
  // the app's service worker would carry the request past page.route
  test.use({ serviceWorkers: 'block' });
  test('a send that fails keeps the words; a lost answer does not send twice', async ({ page }) => {
    await page.goto(`/api/artifact/${NAME}`);
    await box(page, '1').fill(`${RUN}-d`);
    const POST = '**/api/session/main/messages';
    await page.route(POST, (r) => (r.request().method() === 'POST' ? r.abort() : r.continue()));
    await send(page).click();
    await expect(said(page)).toHaveText(/not sent to MAIN: no connection/);
    await expect(box(page, '1')).toHaveValue(`${RUN}-d`);
    await expect(send(page)).toBeEnabled();
    expect(await inMain(page, `${RUN}-d`)).toHaveLength(0);
    // the app gets it, the phone never hears: the second tap is the same message
    await page.unroute(POST);
    await page.route(POST, async (r) => {
      if (r.request().method() !== 'POST') return r.continue();
      await r.fetch();
      await r.abort();
    });
    await send(page).click();
    await expect(said(page)).toHaveText(/not sent/);
    await arrives(page, `${RUN}-d`, 1);
    await page.unroute(POST);
    await send(page).click();
    await expect(said(page)).toHaveText(/^sent to MAIN/);
    await page.waitForTimeout(3000);
    expect(await inMain(page, `${RUN}-d`)).toHaveLength(1);
  });
});

test('a point whose session is gone goes to MAIN, and says who it was for', async ({ page }) => {
  await page.goto(`/api/artifact/${NAME}`);
  await box(page, '3').fill(`${RUN}-e`);
  await expect(target(page)).toHaveAttribute('placeholder', new RegExp(`to nobody lead ${RUN}`));
  await send(page).click();
  await expect(said(page)).toHaveText(/^sent to MAIN/);
  await arrives(page, `${RUN}-e`, 1);
  expect((await inMain(page, `${RUN}-e`))[0]).toContain(
    `(meant for the session nobody-lead-${RUN}, which is gone)`
  );
});

test('a phone with an emptied cache shows the words again, sent ones as sent', async ({
  page,
  browser,
}) => {
  await page.goto(`/api/artifact/${NAME}`);
  await box(page, '1').fill(`${RUN}-f sent`);
  await send(page).click();
  await expect(said(page)).toHaveText(/^sent to MAIN/);
  await box(page, '2').fill(`${RUN}-g not sent`);
  await expect.poll(copied).toContain(`${RUN}-g not sent`);
  // another phone: nothing of this one's storage
  const other = await browser.newContext(test.info().project.use);
  const fresh = await other.newPage();
  await fresh.addInitScript(() => localStorage.setItem('bifrost-door', 'done'));
  await fresh.goto(`/api/artifact/${NAME}`);
  await expect(box(fresh, '1')).toHaveValue(`${RUN}-f sent`);
  await expect(box(fresh, '2')).toHaveValue(`${RUN}-g not sent`);
  await expect(
    fresh.frameLocator('[data-testid=comments-page]').locator('.ygg-c small').first()
  ).toHaveText('sent ✓');
  await expect(send(fresh)).toBeEnabled(); // the one that is not sent
  await expect(send(fresh)).toHaveText('');
  await other.close();
});

test('the plan page: twelve boxes, its own look kept', async ({ page }) => {
  await page.goto('/api/artifact/brain-plan-2026-12-25.html');
  const f = page.frameLocator('[data-testid=comments-page]');
  await expect(f.locator('textarea')).toHaveCount(12);
  await expect(send(page)).toBeVisible();
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.reload();
    await expect(f.locator('textarea')).toHaveCount(12);
    await page.waitForTimeout(700);
    await page.screenshot({ path: `test-results/plan-${scheme}.png`, fullPage: true });
  }
});

test('a page that comes in two pieces has a box under every point, not only the first ones', async ({
  page,
}) => {
  // the app behind a door that holds the second half of the page for 1.5 s (six ticks of the screen's timer)
  const app = new URL(test.info().project.use.baseURL || 'http://127.0.0.1:8250');
  let held = 0;
  const door = http.createServer((req, res) => {
    const headers = { ...req.headers, 'accept-encoding': 'identity' };
    const up = http.request(
      { host: app.hostname, port: app.port, path: req.url, method: req.method, headers },
      (r) => {
        if (!req.url?.startsWith(`/api/artifact/${NAME}?plain`)) {
          res.writeHead(r.statusCode ?? 502, r.headers);
          r.pipe(res);
          return;
        }
        const parts: Buffer[] = [];
        r.on('data', (d: Buffer) => parts.push(d));
        r.on('end', () => {
          const all = Buffer.concat(parts);
          const cut = all.indexOf('<details data-comment="2"');
          const h = { ...r.headers };
          delete h['content-length'];
          res.writeHead(r.statusCode ?? 502, h);
          res.write(all.subarray(0, cut));
          held++;
          setTimeout(() => res.end(all.subarray(cut)), 1500);
        });
      }
    );
    up.on('error', () => res.destroy());
    req.pipe(up);
  });
  await new Promise<void>((ok) => door.listen(0, '127.0.0.1', ok));
  try {
    const base = `http://127.0.0.1:${(door.address() as AddressInfo).port}`;
    await page.goto(`${base}/artifacts/comments?name=${NAME}`);
    // the held half alone is 1.5 s, and nothing comes from a cache through this door: 5 s is not enough on a busy computer
    await expect(box(page, '1')).toBeVisible({ timeout: 20_000 });
    await expect(page.frameLocator('[data-testid=comments-page]').locator('#end')).toBeVisible();
    await page.waitForTimeout(600);
    await expect(page.frameLocator('[data-testid=comments-page]').locator('textarea')).toHaveCount(
      3
    );
    expect(held, 'the page really came in two pieces').toBeGreaterThan(0);
  } finally {
    door.closeAllConnections();
    door.close();
  }
});

// ── a page that marks no points: one field for the whole of it, back to the session that made it ──
// needs e2e/artifact-comment-seed.mjs in the twin's data dir before its brain starts
const DECK = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Deck</title>
<style>a{color:red!important;display:block!important;position:static!important}body{margin:0}section{height:100vh;background:#eef}</style></head>
<body><section><h1>One</h1><a id="next" href="/api/artifact/ac-made.md">the notes</a></section><section id="two">Two</section>
<script>parent.document.title='PWNED'</script></body></html>`;
const LIVE = `<!doctype html><title>Live</title><p id="p">still</p><script>document.getElementById('p').textContent='alive '+location.search</script>`;
const PAGES: Record<string, string> = {
  'ac-made.html': DECK,
  'ac-made.live.html': LIVE,
  'ac-made.md': '# Some words\n\nmore',
  'ac-made.txt': 'some words',
  'ac-made.json': '{"some words": 1}',
  'ac-made.svg':
    '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80" fill="#22c55e"/></svg>',
  'ac-nomark.html':
    '<!doctype html><head><meta name="ygg-comments" content="ses_gone1"></head><body><h1>No point</h1><p data-comment="yes">x</p></body>',
  [`ac-nobody-${RUN}.html`]: DECK,
};
test.beforeAll(() => {
  for (const [n, text] of Object.entries(PAGES)) writeFileSync(path.join(ART, n), text);
});
test.afterAll(() => {
  for (const n of Object.keys(PAGES)) {
    rmSync(path.join(ART, n), { force: true });
    rmSync(path.join(ART, 'comments', `${n}.json`), { force: true });
  }
});
async function inMaker(page: Page, mark: string): Promise<string[]> {
  const r = await page.request.get('/api/session/ses_acpagemaker/messages');
  expect(r.ok()).toBeTruthy();
  const d = await r.json();
  const list: Array<{ role: string; text: string }> = Array.isArray(d) ? d : d.messages;
  return list.filter((m) => m.role === 'user' && m.text.includes(mark)).map((m) => m.text);
}

test('any page: itself, the field and "send back" on the first screen, to the session that made it', async ({
  page,
}) => {
  await page.goto('/artifacts');
  const t0 = Date.now();
  await page.goto('/api/artifact/ac-made.html#two');
  await expect(page).toHaveURL(openedUrl('ac-made.html'));
  await expect(opened(page).locator('h1')).toBeAttached();
  await expect(field(page)).toBeInViewport({ ratio: 1 });
  await expect(send(page)).toBeInViewport({ ratio: 1 });
  console.log(`[open] page and field ${Date.now() - t0} ms after the tap`);
  await expect(send(page)).toHaveText('');
  await expect(send(page)).toBeDisabled();
  await expect(target(page)).toHaveAttribute('placeholder', 'comment to Page maker');
  // no loading screen of a skin can stand over it (components/skin/skin-provider)
  await expect(page.getByTestId('page-wait')).toHaveCount(0);
  // the place in the page its link named
  await expect(opened(page).locator('#two')).toBeInViewport();
  // a slide sized by the screen is one frame tall, and no script of the page ran
  const inner = page.frameLocator('[data-testid=comments-page]');
  const [frame, slide] = [
    (await page.getByTestId('comments-page').boundingBox())!,
    (await inner.locator('section').first().boundingBox())!,
  ];
  expect(Math.abs(frame.height - slide.height)).toBeLessThan(2);
  await expect(page).toHaveTitle('ac-made.html');
  await field(page).fill(`bigger title ${RUN}`);
  if (process.env.AC_SHOTS)
    await page.screenshot({ path: `${process.env.AC_SHOTS}/2-comment.png` });
  await page.waitForTimeout(1200); // past the pause after which the box keeps a copy
  await page.evaluate(() => localStorage.removeItem('ygg-comments:ac-made.html'));
  await page.reload();
  await expect(field(page)).toHaveValue(`bigger title ${RUN}`);
  await send(page).tap();
  await expect(said(page)).toHaveText(/^sent to Page maker · \d\d:\d\d$/);
  await expect(field(page)).toHaveValue('');
  await expect
    .poll(() => inMaker(page, RUN), { timeout: 30_000 })
    .toEqual([`Comments on /api/artifact/ac-made.html\n\nbigger title ${RUN}`]);
  expect(await inMain(page, `bigger title ${RUN}`)).toEqual([]);
  // the same words again are a second message, not a repeat of the first
  await field(page).fill(`bigger title ${RUN}`);
  await send(page).tap();
  await expect.poll(async () => (await inMaker(page, RUN)).length, { timeout: 30_000 }).toBe(2);
});

/** a page nobody has written on: what another test typed is kept on the box and would be in its field */
const madePages: string[] = [];
function freshPage(what: string): string {
  const name = `ac-${what}-${Date.now().toString(36)}.html`;
  writeFileSync(path.join(ART, name), PAGE);
  madePages.push(name);
  return name;
}
test.afterAll(() => {
  for (const name of madePages) {
    rmSync(path.join(ART, name), { force: true });
    rmSync(path.join(ART, 'comments', `${name}.json`), { force: true });
  }
});

/** how the clip, the field and the send key look: what the eye can tell apart, size and colour */
const footLook = (page: Page) =>
  page.evaluate(() => {
    const dock = document.querySelector('.oz-dock')!;
    const parts = {
      dock,
      clip: dock.querySelector('[aria-label=attach]')!,
      'clip icon': dock.querySelector('[aria-label=attach] svg')!,
      field: dock.querySelector('textarea')!,
      send: dock.querySelector('.oz-k.ok')!,
      'send icon': dock.querySelector('.oz-k.ok svg')!,
    };
    return Object.fromEntries(
      Object.entries(parts).map(([name, el]) => {
        const c = getComputedStyle(el);
        const at = el.getBoundingClientRect();
        return [
          name,
          {
            size: [at.width, at.height],
            left: at.left,
            edge: [
              c.borderTopWidth,
              c.borderTopStyle,
              c.borderTopColor,
              c.borderRadius,
              c.clipPath,
            ],
            fill: c.backgroundColor,
            ink: [c.color, c.opacity],
            words: [c.fontFamily, c.fontSize, c.lineHeight],
            pad: [c.paddingTop, c.paddingLeft, c.paddingRight, c.gap],
          },
        ];
      })
    );
  });

test("the foot is a session's footer: the clip, the field and the send key, same size, same colour", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/session/main');
  const typed = page.getByRole('textbox', { name: 'message' });
  await typed.fill('s');
  await expect(page.locator('.oz-dock .oz-k.ok')).toBeEnabled();
  await page.waitForTimeout(400); // the keys' colours change over 240 ms
  const session = await footLook(page);
  await typed.fill('');
  const points = freshPage('foot');
  for (const url of ['/api/artifact/ac-made.html', `/api/artifact/${points}`]) {
    await page.goto(url);
    await expect(target(page)).toHaveAttribute('placeholder', /^comment to /);
    // the pinned channel's caption, as components/pin-state shows it on a paired phone
    await page.evaluate(() => {
      const pin = document.querySelector<HTMLElement>('[data-testid="pin-state"]')!;
      pin.hidden = false;
      pin.dataset.state = 'pinned';
      pin.append('end to end');
    });
    await expect(page.getByTestId('pin-state')).toBeHidden();
    await expect(said(page)).toBeHidden();
    await expect(send(page)).toHaveAccessibleName(/^send to /);
    await expect(field(page)).toHaveValue('');
    await field(page).fill('s');
    await expect(send(page)).toBeEnabled();
    await page.waitForTimeout(400);
    expect(await footLook(page)).toEqual(session);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    expect(wide).toBeLessThanOrEqual(0);
    if (process.env.AC_SHOTS)
      await page.screenshot({
        path: `${process.env.AC_SHOTS}/foot-${url.includes(points) ? 'points' : 'whole'}.png`,
      });
    await field(page).fill('');
    // and the box has it empty too, for the next one who opens this page
    const copy = `/api/artifact-comments?name=${path.basename(url)}`;
    await expect
      .poll(async () => (await (await page.request.get(copy)).json()).store?.page?.t, {
        timeout: 15_000,
      })
      .toBe('');
  }
});

test('a file goes with the comment, and stays over a reload until it is sent', async ({ page }) => {
  const mark = Date.now().toString(36); // its own on every repeat
  const chips = page.getByTestId('attachment');
  const pick = async (name: string) => {
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'attach', exact: true }).tap();
    await (
      await chooser
    ).setFiles([{ name, mimeType: 'text/plain', buffer: Buffer.from(`inside ${name}`) }]);
    await expect(
      page.locator('[data-testid=attachment][data-state=ready]').filter({ hasText: name })
    ).toBeVisible({ timeout: 30_000 });
  };
  const files = async (words: string) => {
    const r = await page.request.get('/api/session/main/messages');
    const d = await r.json();
    const list: Array<{ role: string; text: string; files?: { name: string; url: string }[] }> =
      Array.isArray(d) ? d : d.messages;
    return list
      .filter(
        (m) =>
          m.role === 'user' &&
          (m.text.includes(words) || JSON.stringify(m.files ?? []).includes(words))
      )
      .map((m) => ({ text: m.text, files: m.files ?? [] }));
  };
  await page.goto(`/api/artifact/${freshPage('file')}`);
  await expect(box(page, '1')).toBeVisible();
  await expect(field(page)).toHaveValue('');
  await expect(send(page)).toBeDisabled();
  await pick(`with-${mark}.txt`);
  await page.reload();
  await expect(page.locator('[data-testid=attachment][data-state=ready]')).toHaveCount(1);
  await field(page).fill(`look at this file ${mark}`);
  await send(page).tap();
  await expect(chips).toHaveCount(0);
  await expect.poll(() => files(`look at this file ${mark}`), { timeout: 30_000 }).toHaveLength(1);
  const [got] = await files(`look at this file ${mark}`);
  expect(got.files.map((f) => f.name)).toEqual([`with-${mark}.txt`]);
  // the brain has its bytes
  expect(await (await page.request.get(got.files[0].url)).text()).toBe(`inside with-${mark}.txt`);
  // a file with no words goes too, and says it is one
  await pick(`alone-${mark}.txt`);
  await expect(send(page)).toBeEnabled();
  await send(page).tap();
  await expect(chips).toHaveCount(0);
  await expect.poll(() => files(`alone-${mark}.txt`), { timeout: 30_000 }).toHaveLength(1);
  expect((await files(`alone-${mark}.txt`))[0].text).toMatch(/\(files attached\)$/);
});

test('nobody known to have made it: MAIN; a link in the page leaves the view', async ({ page }) => {
  await page.goto('/artifacts');
  await page.goto(`/artifacts/comments?name=ac-nobody-${RUN}.html`);
  await expect(target(page)).toHaveAttribute('placeholder', 'comment to MAIN');
  await field(page).fill(`nobody ${RUN}`);
  await send(page).tap();
  await arrives(page, `nobody ${RUN}`, 1);
  await page.frameLocator('[data-testid=comments-page]').locator('#next').tap();
  await expect(page).toHaveURL(openedUrl('ac-made.md'));
});

test.describe('a slow line', () => {
  test.use({ serviceWorkers: 'block' }); // a worker's own fetch passes the route below
  test('words typed before the page is there stay in the field, and the field stays the one typed in', async ({
    page,
  }) => {
    let go = () => {};
    const held = new Promise<void>((r) => {
      go = r;
    });
    await page.route(/\/api\/artifact\/ac-nobody-[^?]*\?plain=1$/, async (route) => {
      await held;
      await route.continue();
    });
    await page.goto(`/artifacts/comments?name=ac-nobody-${RUN}.html`);
    await field(page).fill(`early ${RUN}`);
    await expect(page.getByTestId('comment-whole')).toHaveCount(0); // still the view before
    go();
    await expect(page.getByTestId('comment-whole')).toBeVisible();
    await expect(field(page)).toHaveValue(`early ${RUN}`);
    await expect(field(page)).toBeFocused();
    await send(page).tap();
    await arrives(page, `early ${RUN}`, 1);
  });
});

test('a sealed live page still runs, sealed, with the field under it', async ({ page }) => {
  await page.goto('/artifacts');
  await page.goto('/api/artifact/ac-made.live.html?mode=x');
  await expect(sealedFrame(page)).toHaveAttribute('sandbox', 'allow-scripts');
  await expect(opened(page).frameLocator('iframe').locator('#p')).toHaveText(
    'alive ?mode=x&sealed=1'
  );
  await expect(send(page)).toBeInViewport({ ratio: 1 });
  await expect(target(page)).toHaveAttribute('placeholder', 'comment to Page maker');
  if (process.env.AC_SHOTS) await page.screenshot({ path: `${process.env.AC_SHOTS}/3-live.png` });
});

test('every other kind: the file, the field and the button on one screen', async ({ page }) => {
  await page.goto('/artifacts');
  for (const [n, shown] of [
    ['ac-made.md', 'h1'],
    ['ac-made.txt', 'body'],
    ['ac-made.json', 'body'],
  ]) {
    await page.goto(`/api/artifact/${n}`);
    await expect(opened(page).locator(shown)).toContainText(/some words/i);
    await expect(field(page)).toBeInViewport({ ratio: 1 });
    await expect(send(page)).toBeInViewport({ ratio: 1 });
  }
  await page.goto('/api/artifact/ac-made.svg');
  const img = page.locator('img[data-testid=comments-page]');
  await expect.poll(() => img.evaluate((e: HTMLImageElement) => e.naturalWidth)).toBe(120);
  await expect(send(page)).toBeInViewport({ ratio: 1 });
  if (process.env.AC_SHOTS) await page.screenshot({ path: `${process.env.AC_SHOTS}/4-image.png` });
});

test('a page that opts in and marks no point: one field; a file that is gone says so', async ({
  page,
}) => {
  await page.goto('/artifacts');
  // it says it marks one, and the mark is no point; it names its session by id
  await page.goto('/api/artifact/ac-nomark.html');
  await expect(field(page)).toBeInViewport({ ratio: 1 });
  await expect(opened(page).locator('h1')).toHaveText('No point');
  await expect(target(page)).toHaveAttribute('placeholder', 'comment to its session');
  await page.goto('/artifacts/comments?name=ac-gone.html&whole=1');
  await expect(page.getByTestId('comments-problem')).toHaveText('ac-gone.html could not be opened');
});

test.describe('a tap', () => {
  test.use({ serviceWorkers: 'block' }); // a worker's own fetch passes the route below
  test('a tap in the page is an answer: named in the foot, kept, sent once; what the page sets is not', async ({
    page,
  }) => {
    const name = `ac-tap-${RUN}.html`;
    const radio = (p: string, v: string, on = '') =>
      `<label><input type="radio" name="${p}" data-answer="${p}" value="${v}" ${on}>${v}</label>`;
    writeFileSync(
      path.join(ART, name),
      `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="ygg-comments" content="main"><title>Taps</title><style>.typed{display:block}[data-taps] .typed{display:none}</style></head><body>
<p class="typed">write</p>
<section data-comment="A1">${radio('A1', 'yes')}${radio('A1', 'no')}${radio('A1', 'none')}</section>
<section data-comment="A2">${radio('A2', 'yes', 'checked')}${radio('A2', 'no')}</section>
<section data-comment="A3">${radio('A3', 'yes')}${radio('A3', 'yes-delete-all')}</section>
<section data-comment="A5">${radio('A5', 'yes', 'checked')}${radio('A5', 'no')}</section>
<section data-comment="4">typed</section></body></html>`
    );
    try {
      await page.goto(`/api/artifact/${name}`);
      const tap = (p: string, v: string) =>
        page
          .frameLocator('[data-testid=comments-page]')
          .locator(`input[data-answer="${p}"][value="${v}"]`);
      await expect(box(page, '4')).toBeVisible();
      for (const id of ['A1', 'A2', 'A3']) await expect(box(page, id)).toHaveCount(0);
      await expect(page.frameLocator('[data-testid=comments-page]').locator('.typed')).toBeHidden();
      // the page's own "yes" on A2 is a picture of one
      await page.waitForTimeout(700);
      await expect(send(page)).toBeDisabled();
      await tap('A1', 'yes').check();
      await expect(said(page)).toHaveText('A1 yes');
      await tap('A1', 'none').check();
      await expect(send(page)).toBeDisabled();
      await tap('A1', 'no').check();
      await tap('A2', 'no').check();
      // a value of the page's own making says nothing
      await tap('A3', 'yes-delete-all').check();
      await expect(said(page)).toHaveText('A1 no · A2 no');
      await page.reload();
      await expect(tap('A1', 'no')).toBeChecked();
      await expect(said(page)).toHaveText('A1 no · A2 no');
      // back on what the page had: no news, and never a yes of his
      await tap('A2', 'yes').check();
      await expect(said(page)).toHaveText('A1 no');
      await tap('A2', 'no').check();
      await expect(said(page)).toHaveText('A1 no · A2 no');
      await send(page).click();
      await expect(said(page)).toContainText('sent to MAIN');
      await arrives(page, name, 1);
      expect((await inMain(page, name))[0]).toBe(
        `Comments on /api/artifact/${name}\n\nPoint A1: no\n\nPoint A2: no`
      );
      await page.reload();
      await expect(tap('A1', 'no')).toBeChecked();
      await page.waitForTimeout(700);
      await expect(send(page)).toBeDisabled();
      // taking back a change returns to what was sent; the page's own yes is news now
      await tap('A1', 'yes').check();
      await expect(said(page)).toHaveText('A1 yes');
      await tap('A1', 'none').click({ noWaitAfter: true });
      await expect(tap('A1', 'no')).toBeChecked();
      await expect(send(page)).toBeDisabled();
      await tap('A2', 'yes').check();
      await expect(said(page)).toHaveText('A2 yes');
      // a first answer taken back to the page's own while it is on its way: that is news now, not lost
      let go = () => {};
      const held = new Promise<void>((ok) => {
        go = ok;
      });
      let posts = 0;
      await page.route('**/api/session/*/messages', async (route) => {
        if (route.request().method() === 'POST') {
          posts += 1;
          await held;
        }
        await route.continue();
      });
      await tap('A5', 'no').check();
      await expect(said(page)).toHaveText('A2 yes · A5 no');
      await send(page).click();
      await expect.poll(() => posts).toBe(1);
      await tap('A5', 'yes').check();
      await page.waitForTimeout(400); // longer than the view's own look at the keys
      go();
      await expect(said(page)).toHaveText(/^sent to MAIN .* A5 yes$/);
      await page.unroute('**/api/session/*/messages');
      // words typed on a point before it had keys: in the foot's field, never sent unseen
      await page.evaluate((n) => {
        const k = `ygg-comments:${n}`;
        const d = JSON.parse(localStorage.getItem(k) || '{}');
        d.A3 = { t: 'an old draft', at: Date.now() };
        localStorage.setItem(k, JSON.stringify(d));
        window.addEventListener('pagehide', () => localStorage.setItem(k, JSON.stringify(d)));
      }, name);
      await page.reload();
      await expect(page.getByTestId('comment-field')).toHaveValue('A3: an old draft');
    } finally {
      rmSync(path.join(ART, name), { force: true });
      rmSync(path.join(ART, 'comments', `${name}.json`), { force: true });
    }
  });
});

/** Another root's page. The twin has no second root, so these run their own: a stand-in brain that knows
 *  home's MAIN, loki's MAIN and a thor with no MAIN here, and a second app in front of it (this build, or
 *  AC_APP_DIR's). Nothing of it reaches the twin or a live brain. */
test.describe('another root’s page', () => {
  test.use({ serviceWorkers: 'block' });
  const PAGE_OF_ROOT = `<!doctype html><html><head><meta charset="utf-8"><title>Theirs</title></head><body><h1>A page of another computer</h1></body></html>`;
  /** its points name sessions as loki knows them: its MAIN, and one of its own */
  const POINTS_OF_ROOT = `<!doctype html><html><head><meta charset="utf-8"><meta name="ygg-comments" content="main"><title>Theirs</title></head><body><h1>A page of another computer</h1><section data-comment="P1">one</section><section data-comment="P2" data-comment-to="ses_lokisownid">two</section></body></html>`;
  const HASH = 'a'.repeat(64);
  const rows = [
    { id: 'ses_homemain', title: '[MAIN]', time: { created: 1, updated: 4 } },
    {
      id: 'ses_lokimainproxy',
      title: '[MAIN] loki',
      remote: { root: 'loki' },
      card: { kind: 'root-main' },
      time: { created: 1, updated: 3 },
    },
    // that root's own sessions stand here as rows under ids of this brain
    {
      id: 'ses_lokiworkproxy',
      title: 'work',
      remote: { root: 'loki' },
      time: { created: 1, updated: 2 },
    },
    {
      id: 'ses_thorworkproxy',
      title: 'work',
      remote: { root: 'thor' },
      time: { created: 1, updated: 1 },
    },
  ];
  /** what the app posted to a session of the stand-in */
  let posted: Array<{ session: string; body: string }> = [];
  /** each session's log, as a brain keeps it: the app looks there after a send, and sends once more when
   *  its message is not in it (lib/oc-forward runVerified) */
  const log: Record<string, unknown[]> = {};
  let brain: http.Server;
  let app: ChildProcess;
  /** the stand-in does not say whose pages lie here */
  let copiesDown = false;
  let APP = '';
  let dir = '';

  const port = () =>
    new Promise<number>((ok) => {
      const s = http.createServer().listen(0, '127.0.0.1', () => {
        const p = (s.address() as AddressInfo).port;
        s.close(() => ok(p));
      });
    });

  test.beforeAll(async ({}, info) => {
    info.setTimeout(120_000);
    brain = http.createServer((req, res) => {
      let body = '';
      req.on('data', (d) => (body += d));
      req.on('end', () => {
        const at = new URL(req.url || '/', 'http://brain').pathname;
        const json = (v: unknown) => {
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify(v));
        };
        const to = /^\/session\/([^/]+)\/(message|prompt_async)$/.exec(at);
        if (req.method === 'POST' && to) {
          posted.push({ session: to[1], body });
          (log[to[1]] ??= []).push(
            { info: { role: 'user' }, parts: JSON.parse(body || '{}').parts || [] },
            { info: { role: 'assistant' }, parts: [{ type: 'text', text: 'ok' }] }
          );
        }
        if (at === '/session') return json(rows);
        if (at === '/root') return json({ name: 'omarchy' });
        if (at === '/artifacts/copies' && copiesDown) {
          res.statusCode = 503;
          return json({ error: 'busy' });
        }
        if (at === '/artifacts/copies')
          return json({
            root: 'omarchy',
            label: 'omarchy',
            copies: {
              'copied.html': 'loki',
              'copied-points.html': 'loki',
              'copied-thor.html': 'thor',
            },
          });
        if (at === '/file/artifact')
          return json({ hash: HASH, root: JSON.parse(body || '{}').root });
        if (at === `/file/${HASH}`) {
          res.setHeader('content-type', 'text/html');
          return res.end(PAGE_OF_ROOT);
        }
        if (req.method === 'POST' && to) return json({ parts: [{ type: 'text', text: 'ok' }] });
        if (to) return json(log[to[1]] || []);
        if (at.endsWith('/message')) return json([]);
        return json({});
      });
    });
    await new Promise<void>((ok) => brain.listen(0, '127.0.0.1', () => ok()));
    // the app keeps its queue files where it stands: a folder of its own, everything else linked
    const from = process.env.AC_APP_DIR || process.cwd();
    dir = mkdtempSync(path.join(tmpdir(), 'ac-root-'));
    for (const f of readdirSync(from))
      if (!/^\.(oc-|diag)/.test(f)) symlinkSync(path.join(from, f), path.join(dir, f));
    // pages of the other roots that lie in this one's folder too, and one of its own
    for (const f of ['copied.html', 'copied-thor.html', 'ours.html'])
      writeFileSync(path.join(dir, f), PAGE_OF_ROOT);
    writeFileSync(path.join(dir, 'copied-points.html'), POINTS_OF_ROOT);
    const p = await port();
    APP = `http://127.0.0.1:${p}`;
    // a bare environment: no push keys, no home of anyone's
    app = spawn(process.execPath, ['server.mjs'], {
      cwd: dir,
      stdio: 'ignore',
      env: {
        PATH: process.env.PATH || '',
        HOME: dir,
        NODE_ENV: 'production',
        PORT: String(p),
        HOST: '127.0.0.1',
        OPENCODE_URL: `http://127.0.0.1:${(brain.address() as AddressInfo).port}`,
        BIFROST_AUTH: 'tailnet',
        BIFROST_BRIDGE_URL: 'http://127.0.0.1:9',
        BIFROST_MAIN_TITLE: '[MAIN]',
        ARTIFACTS_DIR: dir,
        ARTIFACTS_MAIN_DIR: '',
      },
    });
    await expect
      .poll(
        () =>
          fetch(`${APP}/api/ping`)
            .then((r) => r.ok)
            .catch(() => false),
        {
          timeout: 60_000,
        }
      )
      .toBe(true);
  });
  test.afterAll(async () => {
    app?.kill();
    brain?.closeAllConnections();
    brain?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });
  test.beforeEach(() => {
    posted = [];
  });

  /** open another root's link, write, send back */
  async function sendFrom(page: Page, query: string, words: string, file = 'theirs.html') {
    await page.goto(`${APP}/api/artifact/${file}${query && `?${query}`}`);
    await expect(opened(page).locator('h1')).toHaveText('A page of another computer');
    await expect(target(page)).toHaveAttribute('placeholder', /^comment to /);
    const label = await target(page).getAttribute('placeholder');
    await field(page).fill(words);
    await send(page).click();
    await expect(said(page)).toContainText(/sent/);
    return label;
  }

  // first: the app keeps the last answer it got, and here it never had one
  test('nobody can say whose page it is: not sent; the next tap asks again', async ({
    context,
  }) => {
    copiesDown = true;
    const open = async (file: string, n = 0) => {
      const page = await context.newPage();
      await page.goto(`${APP}/api/artifact/${file}`);
      const box = file.includes('points') ? opened(page).locator('textarea').nth(n) : field(page);
      await box.fill(`${file} ${RUN}`);
      return { page, box, file };
    };
    try {
      const tabs = [
        await open('copied.html'),
        await open('copied-points.html', 1),
        await open('ours.html'),
      ];
      for (const { page, box, file } of tabs) {
        await send(page).click();
        await expect(said(page)).toContainText('not sent: could not look up who made this page');
        await expect(box).toHaveValue(`${file} ${RUN}`);
      }
      await tabs[0].page.waitForTimeout(1500);
      expect(posted).toEqual([]);

      copiesDown = false;
      for (const [i, to] of ['[MAIN] loki', '[MAIN] loki', 'MAIN'].entries()) {
        await send(tabs[i].page).click();
        await expect(said(tabs[i].page)).toContainText(`sent to ${to} ·`);
        await expect.poll(() => posted.length, { timeout: 15_000 }).toBe(i + 1);
      }
      expect(posted.map((x) => x.session)).toEqual([
        'ses_lokimainproxy',
        'ses_lokimainproxy',
        'ses_homemain',
      ]);
    } finally {
      copiesDown = false;
    }
  });

  for (const [how, query] of [
    ['with that root’s own session id', 'root=loki&session=ses_lokisownid'],
    ['with the root alone', 'root=loki'],
  ])
    test(`a link ${how}: the comment goes to that root’s MAIN`, async ({ page }) => {
      const words = `for loki ${RUN} ${query.length}`;
      expect(await sendFrom(page, query, words)).toBe('comment to [MAIN] loki');
      await expect(said(page)).toContainText('sent to [MAIN] loki');
      await expect.poll(() => posted.length, { timeout: 15_000 }).toBeGreaterThan(0);
      expect(posted.map((x) => x.session)).toEqual(['ses_lokimainproxy']);
      expect(posted[0].body).toContain(words);
    });

  test('a root with no MAIN here: the words stay, it says not sent, nothing is posted', async ({
    page,
  }) => {
    let tried = 0;
    page.on('request', (r) => {
      if (r.method() === 'POST' && /\/api\/session\//.test(r.url())) tried += 1;
    });
    const words = `for thor ${RUN}`;
    expect(await sendFrom(page, 'root=thor&session=ses_thorsownid', words)).toBe(
      "comment to that computer's MAIN"
    );
    await expect(said(page)).toContainText("not sent: that computer's MAIN is not known here");
    await expect(field(page)).toHaveValue(words);
    await page.waitForTimeout(1500);
    // above all not to home's MAIN
    expect(tried).toBe(0);
    expect(posted).toEqual([]);
  });

  test('a copy that lies here, opened by its bare name: to that root’s MAIN', async ({ page }) => {
    const words = `for the copy ${RUN}`;
    expect(await sendFrom(page, '', words, 'copied.html')).toBe('comment to [MAIN] loki');
    await expect(said(page)).toContainText('sent to [MAIN] loki');
    await expect.poll(() => posted.length, { timeout: 15_000 }).toBeGreaterThan(0);
    expect(posted.map((x) => x.session)).toEqual(['ses_lokimainproxy']);
    expect(posted[0].body).toContain(words);
  });

  test('a copy with points: every point goes to that root’s MAIN', async ({ page }) => {
    await page.goto(`${APP}/api/artifact/copied-points.html`);
    const boxes = opened(page).locator('textarea');
    await expect(boxes).toHaveCount(2);
    await boxes.nth(0).fill(`point one ${RUN}`);
    await boxes.nth(1).fill(`point two ${RUN}`);
    await send(page).click();
    await expect(said(page)).toContainText('sent to [MAIN] loki');
    await expect.poll(() => posted.length, { timeout: 15_000 }).toBeGreaterThan(0);
    expect([...new Set(posted.map((x) => x.session))]).toEqual(['ses_lokimainproxy']);
    const all = posted.map((x) => x.body).join();
    expect(all).toContain(`point one ${RUN}`);
    expect(all).toContain(`point two ${RUN}`);
  });

  test('a copy of a root with no MAIN here: not sent, nothing is posted', async ({ page }) => {
    const words = `for the thor copy ${RUN}`;
    await sendFrom(page, '', words, 'copied-thor.html');
    await expect(said(page)).toContainText("not sent: that computer's MAIN is not known here");
    await expect(field(page)).toHaveValue(words);
    await page.waitForTimeout(1500);
    expect(posted).toEqual([]);
  });

  test('a page of this root still goes to home’s MAIN', async ({ page }) => {
    await sendFrom(page, '', `for home ${RUN}`, 'ours.html');
    await expect(said(page)).toContainText('sent to MAIN');
    await expect.poll(() => posted.length, { timeout: 15_000 }).toBeGreaterThan(0);
    expect(posted.map((x) => x.session)).toEqual(['ses_homemain']);
  });
});

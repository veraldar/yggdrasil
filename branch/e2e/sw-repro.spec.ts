import { createHash } from 'crypto';
import path from 'path';
import { type APIRequestContext, type Page, expect, test } from '@playwright/test';

/** The owner's 11-29 10:01 failure, END TO END and honest (forensics-1001): a REAL browser, the
 *  app's REAL service worker, the real app server, a stand-in brain that receives every byte —
 *  and between the phone and the app a door that flaps the way that morning's channel did
 *  (e2e/fixtures/flap-proxy.mjs): connections that die, answers lost after the app did the
 *  work, "503 pin-reconnecting". The assertions read the BRAIN's store, never the page.
 *
 *  What broke live, and what each test holds:
 *    · the 2311 worker read the body before tunnelling, its network fallback then died at once
 *      ("TypeError: Failed to fetch"): every POST/PUT in a flap. → the lying carrier tests.
 *    · the upload start died first, not one byte left the phone. → the flapping picture.
 *    · the fix session was created, its stamp and brief never sent. → fix-it through the flap,
 *      exactly one session, born with its brief.
 *    · empty fix shells stayed. → the sweep.
 *    · the phone ran yesterday's worker and bundle. → the worker and bundle updates. */

const BRAIN = process.env.E2E_OC_URL || 'http://127.0.0.1:4263';
const PROXY = process.env.SWFIX_PROXY || 'http://127.0.0.1:8281';
const OLD_SW = path.join(__dirname, 'fixtures', 'sw-20261128-2311.js');

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAFklEQVR42mP8z8Dwn4GBgYGRAQIAABQgFv9IqhkAAAAASUVORK5CYII=',
  'base64'
);
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

type Msg = {
  info?: { role?: string; meta?: { key?: string } };
  parts?: { type?: string; text?: string; hash?: string }[];
};
type Ses = { id: string; title?: string; agent?: string; archived?: boolean };

async function ctx(baseURL: string) {
  const { request } = await import('@playwright/test');
  return request.newContext({ baseURL });
}
async function brainGet<T>(b: APIRequestContext, p: string): Promise<T> {
  return (await (await b.get(p)).json()) as T;
}

/** the flapping door: rules for the next matching requests */
async function flap(
  rules: { match: string; mode: string; n?: number; json?: unknown }[],
  sw?: string | null
) {
  const c = await ctx(PROXY);
  await c.post('/__flap', { data: { rules, ...(sw !== undefined ? { sw } : {}) } });
  await c.dispose();
}
async function flapLog(): Promise<{ req: string; mode: string; status: number }[]> {
  const c = await ctx(PROXY);
  const l = await (await c.get('/__flap/log')).json();
  await c.dispose();
  return l;
}

/** tell the real service worker this page is a pinned carrier — and let the app's own carry()
 *  answer {state:'off'}: the flap, compressed (the worker must fall back WITH the body) */
async function pinLie(page: Page, state = 'pinned') {
  await page.evaluate(async (s) => {
    const sw = navigator.serviceWorker;
    await sw.ready;
    for (let i = 0; i < 50 && !sw.controller; i++) await new Promise((ok) => setTimeout(ok, 100));
    sw.controller?.postMessage({ bifrostPin: s });
  }, state);
}

/** which worker controls the page ('none' = one that does not answer: the 2311 worker) */
async function swVersion(page: Page): Promise<string> {
  return page
    .evaluate(
      () =>
        new Promise<string>((done) => {
          const c = navigator.serviceWorker.controller;
          if (!c) return done('uncontrolled');
          const ch = new MessageChannel();
          ch.port1.onmessage = (m) => done(String(m.data));
          setTimeout(() => done('none'), 1500);
          c.postMessage({ bifrostSwVersion: true }, [ch.port2]);
        })
    )
    .catch(() => 'navigating');
}

async function openSession(page: Page, request: APIRequestContext, tag: string) {
  const r = await request.post('/api/session', { data: { name: `e2e-swfix-${tag}` } });
  expect(r.ok(), await r.text()).toBeTruthy();
  const s = (await r.json()) as { id: string; title: string };
  await page.goto(`/session/${s.title}?id=${s.id}`);
  await expect(page.getByRole('textbox', { name: 'message' })).toBeVisible();
  await page.evaluate(() => navigator.serviceWorker.ready);
  return s;
}

async function attach(page: Page, buffer: Buffer) {
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'attach' }).click();
  await (await chooser).setFiles([{ name: 'photo.png', mimeType: 'image/png', buffer }]);
}

/** the turn with this text AND the picture's file part is in the brain */
async function brainHasTurn(b: APIRequestContext, sid: string, text: string, hash: string) {
  const msgs = await brainGet<Msg[]>(b, `/session/${sid}/message`);
  return msgs.some(
    (m) =>
      m.info?.role === 'user' &&
      (m.parts || []).some((p) => p.type === 'file' && p.hash === hash) &&
      (m.parts || []).some((p) => p.type === 'text' && (p.text || '').includes(text))
  );
}

const made: string[] = [];
test.beforeEach(async () => {
  const c = await ctx(PROXY);
  await c.post('/__flap/reset');
  await c.dispose();
});
test.afterAll(async () => {
  const b = await ctx(BRAIN);
  for (const id of made) await b.delete(`/session/${id}`).catch(() => {});
  await b.dispose();
});

test('a picture upload+send survives the lying pinned carrier and the bytes land', async ({
  page,
  request,
}) => {
  const s = await openSession(page, request, 'send');
  made.push(s.id);
  await pinLie(page);
  await attach(page, PNG);
  await expect(page.locator('[data-testid=attachment][data-state=ready]')).toHaveCount(1, {
    timeout: 30_000,
  });
  const brain = await ctx(BRAIN);
  const got = await brain.get(`/file/${sha(PNG)}`);
  expect(got.status(), 'the uploaded blob is in the brain store').toBe(200);
  expect(Buffer.from(await got.body())).toEqual(PNG);
  await page.getByRole('textbox', { name: 'message' }).fill('what is in this picture?');
  await page.getByRole('button', { name: 'send' }).click();
  await expect
    .poll(() => brainHasTurn(brain, s.id, 'what is in this picture?', sha(PNG)))
    .toBe(true);
  await brain.dispose();
});

test('a picture through the 10:01 flap: the start dies and meets the pin reconnecting, a piece answer is lost — it lands', async ({
  page,
  request,
}) => {
  const s = await openSession(page, request, 'flap');
  made.push(s.id);
  await pinLie(page);
  // a different picture than the first test's (its hash must not be in the store already)
  const pic = Buffer.concat([PNG, Buffer.from('flap-' + Date.now())]);
  await flap([
    { match: '^POST /api/file/upload$', mode: 'refuse', n: 1 },
    { match: '^POST /api/file/upload$', mode: '503', n: 2 },
    { match: '^PUT /api/file/upload/', mode: 'lose', n: 1 },
    { match: '^GET /api/file/upload/', mode: 'refuse', n: 1 },
  ]);
  await attach(page, pic);
  try {
    await expect(page.locator('[data-testid=attachment][data-state=ready]')).toHaveCount(1, {
      timeout: 60_000,
    });
  } finally {
    if (process.env.SWFIX_DEBUG) {
      console.log(JSON.stringify(await flapLog(), null, 0));
      console.log((await page.locator('body').innerText()).slice(0, 1500));
    }
  }
  const log = await flapLog();
  // the flap really happened, every rule hit
  expect(log.filter((l) => l.req.startsWith('POST /api/file/upload')).map((l) => l.mode)).toEqual([
    'refuse',
    '503',
    '503',
    'pass',
  ]);
  expect(log.some((l) => l.req.startsWith('PUT') && l.mode === 'lose')).toBe(true);
  const brain = await ctx(BRAIN);
  const got = await brain.get(`/file/${sha(pic)}`);
  expect(got.status()).toBe(200);
  expect(Buffer.from(await got.body())).toEqual(pic);
  // and the message with it goes through a lost answer too: one turn, not two
  await flap([{ match: `^POST /api/session/[^/]+/messages$`, mode: 'refuse', n: 1 }]);
  await page.getByRole('textbox', { name: 'message' }).fill('the flapping picture');
  await page.getByRole('button', { name: 'send' }).click();
  await expect
    .poll(() => brainHasTurn(brain, s.id, 'the flapping picture', sha(pic)), { timeout: 60_000 })
    .toBe(true);
  await brain.dispose();
});

/** what the brain holds for fix sessions born after `before` */
async function newFixSessions(b: APIRequestContext, before: Set<string>) {
  const list = await brainGet<Ses[]>(b, '/session');
  return list.filter((x) => x.title?.startsWith('fix ') && !before.has(x.id));
}

async function fixIds(b: APIRequestContext) {
  return new Set(
    (await brainGet<Ses[]>(b, '/session'))
      .filter((x) => x.title?.startsWith('fix '))
      .map((x) => x.id)
  );
}

test('fix this through the 10:01 flap: ONE session, born with its brief — never an empty one', async ({
  page,
  request,
}) => {
  const s = await openSession(page, request, 'fixit');
  made.push(s.id);
  await pinLie(page);
  // the brain refuses this file outright (YGG_FILE_MAX_MB=1): the error surface
  await attach(page, Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024, 7)]));
  await expect(page.getByText(/is .* The limit is/)).toBeVisible({ timeout: 30_000 });

  const brain = await ctx(BRAIN);
  const before = await fixIds(brain);
  // the create: the app does the work and the answer is lost; then the pin reconnecting; then
  // a connection that dies — the shape of 09:01:33–09:01:45
  await flap([
    { match: '^POST /api/session$', mode: 'lose', n: 1 },
    { match: '^POST /api/session$', mode: '503', n: 1 },
    { match: '^POST /api/session$', mode: 'refuse', n: 1 },
  ]);
  await page.getByRole('button', { name: 'fix this' }).click();
  await expect(page).toHaveURL(/\/session\/fix-e2e-swfix-fixit-/, { timeout: 60_000 });

  const log = (await flapLog()).filter((l) => l.req === 'POST /api/session').map((l) => l.mode);
  // (the first pass is openSession's own create)
  expect(log).toEqual(['pass', 'lose', '503', 'refuse', 'pass']);
  // nothing else carried the report: no stamp, no second prompt
  expect((await flapLog()).filter((l) => /^(PATCH|POST) \/api\/session\/fix-/.test(l.req))).toEqual(
    []
  );

  const fresh = await newFixSessions(brain, before);
  made.push(...fresh.map((x) => x.id));
  expect(fresh.length, 'exactly one fix session, though the report went four times').toBe(1);
  expect(fresh[0].agent).toBe('fix');
  const msgs = await brainGet<Msg[]>(brain, `/session/${fresh[0].id}/message`);
  const user = msgs.filter((m) => m.info?.role === 'user');
  expect(user.length, 'one brief').toBe(1);
  expect(user[0].info?.meta?.key).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
  const brief = (user[0].parts || []).map((p) => p.text || '').join('\n');
  expect(brief).toContain('photo.png is'); // the brain's own refusal, word for word
  expect(brief).toContain('photo.png (image/png)'); // the lost file, named
  expect(await page.evaluate(() => localStorage.getItem('oz-outbox'))).toBeNull();
  await brain.dispose();
});

test('fix this while the worker holds the pin reconnecting (its own 503s for half a minute): delivered once', async ({
  page,
  request,
}) => {
  const s = await openSession(page, request, 'fixrc');
  made.push(s.id);
  await pinLie(page);
  await attach(page, Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024, 9)]));
  await expect(page.getByText(/is .* The limit is/)).toBeVisible({ timeout: 30_000 });
  const brain = await ctx(BRAIN);
  const before = await fixIds(brain);
  // the channel drops: the worker now holds every request of this page and answers 503
  await pinLie(page, 'reconnecting');
  await page.getByRole('button', { name: 'fix this' }).click();
  await expect(page.getByText('bug report waits for the connection…')).toBeVisible({
    timeout: 40_000,
  });
  expect(await newFixSessions(brain, before)).toEqual([]);
  // the channel is back
  await pinLie(page, 'pinned');
  await expect(page).toHaveURL(/\/session\/fix-e2e-swfix-fixrc-/, { timeout: 60_000 });
  const fresh = await newFixSessions(brain, before);
  made.push(...fresh.map((x) => x.id));
  expect(fresh.length).toBe(1);
  const msgs = await brainGet<Msg[]>(brain, `/session/${fresh[0].id}/message`);
  expect(msgs.filter((m) => m.info?.role === 'user').length).toBe(1);
  await brain.dispose();
});

test('the empty fix shells of the old flow are closed (archived, not deleted); a young or full one is kept', async ({
  request,
}) => {
  const brain = await ctx(BRAIN);
  const mk = async (title: string, age: number) =>
    ((await (await brain.post(`/session?age_ms=${age}`, { data: { title } })).json()) as Ses).id;
  const old = await mk('fix main 10:01:33', 3_600_000);
  const young = await mk('fix main 10:31:00', 60_000);
  const full = await mk('fix main 09:00:00', 3_600_000);
  await brain.post(`/session/${full}/message`, {
    data: { parts: [{ type: 'text', text: 'a brief' }] },
  });
  made.push(old, young, full);
  // the app's list sweeps (every list in this rig; once per ten minutes live)
  await request.get('/api/session');
  const state = async () => {
    const list = await brainGet<Ses[]>(brain, '/session');
    const a = (id: string) => list.find((x) => x.id === id)?.archived === true;
    return { old: a(old), young: a(young), full: a(full) };
  };
  await expect.poll(state).toEqual({ old: true, young: false, full: false });
  await brain.dispose();
});

test("a phone that cached yesterday's worker gets the new one on its next wake (one reload) — and the body bug is gone", async ({
  page,
  request,
}) => {
  // yesterday: the 2311 worker (the consumed-body bug) is what this phone registered
  await flap([], OLD_SW);
  const s = await openSession(page, request, 'swupd');
  made.push(s.id);
  await expect.poll(() => swVersion(page)).toBe('none'); // the 2311 worker answers no version
  // today's release: the server has the new worker; the phone wakes (visibility). The new
  // worker waits behind the old one (the page's streams ride the old worker): the page closes
  // them and reloads ONCE — then the new worker is in charge
  await flap([], null);
  let loads = 0;
  page.on('load', () => loads++);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  try {
    await expect.poll(() => swVersion(page), { timeout: 20_000 }).toBe('2026-11-29.1');
  } finally {
    if (process.env.SWFIX_DEBUG) {
      console.log(JSON.stringify((await flapLog()).filter((l) => /sw\.js|build/.test(l.req))));
      console.log(
        await page.evaluate(async () => {
          const r = await navigator.serviceWorker.getRegistration();
          return JSON.stringify({
            active: r?.active?.state,
            waiting: r?.waiting?.state,
            installing: r?.installing?.state,
            ctl: !!navigator.serviceWorker.controller,
            uvc: r?.updateViaCache,
          });
        })
      );
    }
  }
  expect(loads, 'one reload, no more').toBe(1);
  await expect(page.getByRole('textbox', { name: 'message' })).toBeVisible();
  // and it carries a body through the lying carrier now
  await pinLie(page);
  const pic = Buffer.concat([PNG, Buffer.from('swupd-' + Date.now())]);
  await attach(page, pic);
  await expect(page.locator('[data-testid=attachment][data-state=ready]')).toHaveCount(1, {
    timeout: 30_000,
  });
  const brain = await ctx(BRAIN);
  expect((await brain.get(`/file/${sha(pic)}`)).status()).toBe(200);
  await brain.dispose();
});

test('a tab on an old bundle reloads onto the new build when it wakes, even through a flap — once', async ({
  page,
  request,
}) => {
  const s = await openSession(page, request, 'bundle');
  made.push(s.id);
  const own = await page.evaluate(() => {
    const f = (window as unknown as { __next_f?: unknown[][] }).__next_f || [];
    for (const e of f) {
      const m = typeof e?.[1] === 'string' ? /"b":"([^"]+)"/.exec(e[1] as string) : null;
      if (m) return m[1];
    }
    return null;
  });
  expect(own, 'the tab knows the build it runs').toBeTruthy();
  // a deploy lands while the phone sleeps; its first wake meets the flap (/api/build eaten)
  await flap([
    { match: '^GET /api/build$', mode: 'refuse', n: 1 },
    { match: '^GET /api/build$', mode: '503', n: 1 },
    { match: '^GET /api/build$', mode: 'json', n: 1000, json: { id: 'a-newer-build-id' } },
  ]);
  let loads = 0;
  page.on('load', () => loads++);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  // the eaten check is tried again (10 s) — and the tab reloads
  await expect.poll(() => loads, { timeout: 40_000 }).toBe(1);
  await expect(page.getByRole('textbox', { name: 'message' })).toBeVisible();
  // the "new" build still disagrees with the page (a door on another build): no loop
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.waitForTimeout(4_000);
  expect(loads).toBe(1);
});

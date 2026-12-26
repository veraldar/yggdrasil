import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import path from 'path';
import { type APIRequestContext, type Page, expect, test } from '@playwright/test';

/** the worker this build ships (its version is bumped with every change of public/sw.js) */
const SW_NOW = /SW_VERSION = '([^']+)'/.exec(
  readFileSync(path.join(__dirname, '../public/sw.js'), 'utf8')
)![1];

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
type Rule = {
  match: string;
  mode: string;
  n?: number;
  ms?: number;
  json?: unknown;
  status?: number;
};
async function flap(rules: Rule[], sw?: string | null, target?: string) {
  const c = await ctx(PROXY);
  await c.post('/__flap', {
    data: { rules, ...(sw !== undefined ? { sw } : {}), ...(target ? { target } : {}) },
  });
  await c.dispose();
}
async function flapLog(): Promise<{ req: string; mode: string; status: number }[]> {
  const c = await ctx(PROXY);
  const l = await (await c.get('/__flap/log')).json();
  await c.dispose();
  return l;
}

/** tell the real service worker this page is a pinned carrier that cannot carry (on this http
 *  rig the app installs no carrier at all: the worker's 4 s wait runs out) — the flap,
 *  compressed: the worker must fall back WITH the body */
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
    await expect.poll(() => swVersion(page), { timeout: 20_000 }).toBe(SW_NOW);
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
  // the new worker may answer a moment before the reloaded page's load event
  await expect.poll(() => loads).toBeGreaterThan(0);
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

// ---- the integrator's proofs (round 2, 11-29): (a)–(d), the service worker ACTIVE --------------

/** the build the page RUNS: its own flight data (`"b":"<id>"`) */
async function pageBuild(page: Page): Promise<string> {
  return page
    .evaluate(() => {
      const f = (window as unknown as { __next_f?: unknown[][] }).__next_f || [];
      for (const e of f) {
        const m = typeof e?.[1] === 'string' ? /"b":"([^"]+)"/.exec(e[1] as string) : null;
        if (m) return m[1];
      }
      return '';
    })
    .catch(() => 'navigating');
}

test('(a) the upload CREATE lands but its answer is lost: the picture still lands', async ({
  page,
  request,
}) => {
  const s = await openSession(page, request, 'a-lost');
  made.push(s.id);
  await pinLie(page);
  const pic = Buffer.concat([PNG, Buffer.from('a-' + Date.now())]);
  await flap([{ match: '^POST /api/file/upload$', mode: 'lose', n: 1 }]);
  await attach(page, pic);
  await expect(page.locator('[data-testid=attachment][data-state=ready]')).toHaveCount(1, {
    timeout: 60_000,
  });
  const creates = (await flapLog()).filter((l) => l.req === 'POST /api/file/upload');
  expect(creates.map((l) => `${l.mode}:${l.status}`)).toEqual(['lose:200', 'pass:200']); // the brain made it, the answer died
  const brain = await ctx(BRAIN);
  const got = await brain.get(`/file/${sha(pic)}`);
  expect(got.status()).toBe(200);
  expect(Buffer.from(await got.body())).toEqual(pic);
  await brain.dispose();
});

test('(b) every /api request dies for ~20 s (connections, then 503 pin-reconnecting): the picture lands with no tap', async ({
  page,
  request,
}) => {
  const s = await openSession(page, request, 'b-down');
  made.push(s.id);
  await pinLie(page);
  const pic = Buffer.concat([PNG, Buffer.from('b-' + Date.now())]);
  const t0 = Date.now();
  await flap([
    { match: '^\\w+ /api/', mode: 'refuse', ms: 10_000 },
    { match: '^\\w+ /api/', mode: '503', ms: 20_000 },
  ]);
  await attach(page, pic);
  // while it is down the chip breathes (sending), it never turns failed or vanishes
  await page.waitForTimeout(5_000);
  await expect(page.locator('[data-testid=attachment][data-state=sending]')).toHaveCount(1);
  await expect(page.locator('[data-testid=attachment][data-state=ready]')).toHaveCount(1, {
    timeout: 60_000,
  });
  const ready = Date.now() - t0;
  expect(ready, 'it landed after the channel came back').toBeGreaterThan(20_000);
  const log = await flapLog();
  const up = log.filter((l) => l.req.startsWith('POST /api/file/upload'));
  expect(up.some((l) => l.mode === 'refuse')).toBe(true);
  expect(up.some((l) => l.mode === '503')).toBe(true);
  expect(up.at(-1)?.mode).toBe('pass');
  const brain = await ctx(BRAIN);
  expect((await brain.get(`/file/${sha(pic)}`)).status()).toBe(200);
  await brain.dispose();
});

/** a picture with the brain (its REF), then a send that fails: the error the owner taps on */
async function failedPictureSend(page: Page, request: APIRequestContext, tag: string) {
  const s = await openSession(page, request, tag);
  made.push(s.id);
  await pinLie(page);
  const pic = Buffer.concat([PNG, Buffer.from(`${tag}-${Date.now()}`)]);
  await attach(page, pic);
  await expect(page.locator('[data-testid=attachment][data-state=ready]')).toHaveCount(1, {
    timeout: 30_000,
  });
  await flap([
    {
      match: '^POST /api/session/[^/]+/messages$',
      mode: 'json',
      status: 500,
      json: { error: 'send failed (500)' },
      n: 20,
    },
  ]);
  await page.getByRole('textbox', { name: 'message' }).fill('what is in this picture?');
  await page.getByRole('button', { name: 'send' }).click();
  await expect(page.getByText('send failed (500)')).toBeVisible({ timeout: 30_000 });
  return { s, pic };
}

/** the fix sessions born since `before`: exactly one, holding the brief with the picture's REF —
 *  and not one empty fix session left anywhere */
async function oneBriefedFixSession(brain: APIRequestContext, before: Set<string>, hash: string) {
  // (the app makes the session and stores its brief a few ms apart, beside the brain — never
  // across the phone's channel; read once both are there)
  let fresh: Ses[] = [];
  let user: Msg[] = [];
  await expect
    .poll(
      async () => {
        fresh = await newFixSessions(brain, before);
        if (fresh.length !== 1) return `${fresh.length} sessions`;
        const msgs = await brainGet<Msg[]>(brain, `/session/${fresh[0].id}/message`);
        user = msgs.filter((m) => m.info?.role === 'user');
        return `1 session, ${user.length} brief(s)`;
      },
      { timeout: 60_000 }
    )
    .toBe('1 session, 1 brief(s)');
  const text = (user[0].parts || []).map((p) => p.text || '').join('\n');
  expect(text).toContain('what is in this picture?');
  expect(text).toContain('error: send failed (500)');
  expect(
    (user[0].parts || []).some((p) => p.type === 'file' && p.hash === hash),
    "the picture's REF"
  ).toBe(true);
  expect(fresh[0].agent).toBe('fix');
  // nothing empty from this flow: every fix session born since the tap holds its brief
  const all = await brainGet<Ses[]>(brain, '/session');
  for (const x of all.filter((x) => x.title?.startsWith('fix ') && !before.has(x.id))) {
    const m = await brainGet<Msg[]>(brain, `/session/${x.id}/message`);
    expect(m.length, `fix session ${x.title} is not empty`).toBeGreaterThan(0);
  }
  return fresh[0];
}

test('(c) "fix this", then a FULL reload 2 s later, the report\'s answer lost and the channel down: after the reload it is delivered — one session, brief + REF, nothing empty', async ({
  page,
  request,
}) => {
  const { pic } = await failedPictureSend(page, request, 'c-reload');
  const brain = await ctx(BRAIN);
  const before = await fixIds(brain);
  // the first try lands (the app makes the session WITH the brief) and its answer dies; every
  // later try dies for 8 s — the page reloads inside that window (the 09:01:36 reload)
  await flap([
    { match: '^POST /api/session$', mode: 'lose', n: 1 },
    { match: '^POST /api/session$', mode: 'refuse', ms: 8_000 },
  ]);
  await page.getByRole('button', { name: 'fix this' }).click();
  await page.waitForTimeout(2_000);
  const queued = await page.evaluate(() => JSON.parse(localStorage.getItem('oz-outbox') || '[]'));
  expect(queued.length, 'the report is in the outbox before the reload').toBe(1);
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'message' })).toBeVisible();
  const fix = await oneBriefedFixSession(brain, before, sha(pic));
  made.push(fix.id);
  // the new page delivered it (the outbox is cleared only on a 2xx) …
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('oz-outbox')), { timeout: 30_000 })
    .toBeNull();
  // … under the same key: the app answered the session it had made, no second one
  const tries = (await flapLog()).filter((l) => l.req === 'POST /api/session').map((l) => l.mode);
  expect(tries[0]).toBe('pass'); // openSession's own create
  expect(tries[1]).toBe('lose');
  expect(tries.includes('refuse'), 'the reload came while the channel was down').toBe(true);
  expect(tries.at(-1)).toBe('pass');
  expect((await newFixSessions(brain, before)).length).toBe(1);
  await brain.dispose();
});

test('(c2) "fix this", then a full reload 1 s later, nothing reached the box yet: the next page sends it', async ({
  page,
  request,
}) => {
  const { pic } = await failedPictureSend(page, request, 'c2-reload');
  const brain = await ctx(BRAIN);
  const before = await fixIds(brain);
  await flap([{ match: '^POST /api/session$', mode: 'refuse', ms: 6_000 }]);
  await page.getByRole('button', { name: 'fix this' }).click();
  await page.waitForTimeout(1_000);
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'message' })).toBeVisible();
  expect(await newFixSessions(brain, before), 'nothing yet: no shell was made').toEqual([]);
  const fix = await oneBriefedFixSession(brain, before, sha(pic));
  made.push(fix.id);
  await brain.dispose();
});

test("(d) a phone that loaded YESTERDAY's build (the deployed 2311 release) picks up the new bundle and worker on its next open", async ({
  page,
  request,
}) => {
  const OLD = process.env.SWFIX_OLD_APP;
  const NEW = process.env.SWFIX_APP;
  test.skip(!OLD || !NEW, 'needs the 2311 release copy (~/.cache/fix-picture-replay/old-app-2311)');
  // yesterday: the door serves the 2311 release — its bundle, its worker
  await flap([], null, OLD);
  const s = await openSession(page, request, 'd-update');
  made.push(s.id);
  const oldBuild = await pageBuild(page);
  expect(oldBuild).toBe('U11a8JVsyUZiA2USl9ZNO'); // the 2311 release's own build id
  await expect.poll(() => swVersion(page)).toBe('none'); // the 2311 worker
  // the deploy: the door now serves this build; the phone sleeps, then is opened again
  await flap([], null, NEW);
  const newBuild = ((await (await request.get('/api/build')).json()) as { id: string }).id;
  expect(newBuild).not.toBe(oldBuild);
  let loads = 0;
  page.on('load', () => loads++);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  // the old bundle's own check reloads it onto the new bundle; the new bundle then steps aside
  // for the new worker (lib/sw-swap.ts): no tap, a reload or two
  await expect.poll(() => pageBuild(page), { timeout: 40_000 }).toBe(newBuild);
  await expect.poll(() => swVersion(page), { timeout: 40_000 }).toBe(SW_NOW);
  expect(loads).toBeLessThanOrEqual(2);
  await expect(page.getByRole('textbox', { name: 'message' })).toBeVisible();
  // and the new worker carries a body through the lying carrier (yesterday's could not)
  await pinLie(page);
  const pic = Buffer.concat([PNG, Buffer.from('d-' + Date.now())]);
  await attach(page, pic);
  await expect(page.locator('[data-testid=attachment][data-state=ready]')).toHaveCount(1, {
    timeout: 30_000,
  });
  const brain = await ctx(BRAIN);
  expect((await brain.get(`/file/${sha(pic)}`)).status()).toBe(200);
  await brain.dispose();
});

test('R1: a picture whose upload gives up stays in the composer, failed — one tap sends it again', async ({
  page,
  request,
}) => {
  const s = await openSession(page, request, 'r1-retry');
  made.push(s.id);
  await pinLie(page);
  const pic = Buffer.concat([PNG, Buffer.from('r1-' + Date.now())]);
  // the brain keeps failing the pieces (its own 500s): the upload gives up after its tries
  await flap([
    {
      match: '^PUT /api/file/upload/',
      mode: 'json',
      status: 500,
      json: { error: 'could not store' },
      n: 100,
    },
  ]);
  await attach(page, pic);
  const chip = page.locator('[data-testid=attachment]');
  await expect(chip).toHaveAttribute('data-state', 'failed', { timeout: 150_000 });
  await expect(page.getByRole('alert').filter({ hasText: 'could not send photo' })).toBeVisible();
  // the box is well again: one tap
  await flap([]);
  await page.getByRole('button', { name: /^retry photo/ }).click();
  await expect(chip).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  const brain = await ctx(BRAIN);
  expect((await brain.get(`/file/${sha(pic)}`)).status()).toBe(200);
  await brain.dispose();
});

// ---- one request, one effect (integrator addendum 11-29): the tunnel DELIVERS, the answer is lost,
// the worker sends the same request again by TLS after 4 s --------------------------------------

/** a carrier that delivers every tunnelled request to the app for real (from here, with all its
 *  headers) and never answers: the worker's 4 s wait runs out and it falls back to the network —
 *  the app receives the request twice */
async function deliveringBlackhole(page: Page) {
  const APP = process.env.SWFIX_APP || 'http://127.0.0.1:8280';
  const delivered: string[] = [];
  await page.exposeFunction(
    '__ozTunnelDeliver',
    async (t: {
      method: string;
      url: string;
      headers: [string, string][];
      body: number[] | null;
    }) => {
      delivered.push(`${t.method} ${t.url}`);
      const h: Record<string, string> = {};
      for (const [k, v] of t.headers)
        if (!/^(host|connection|content-length|cookie|transfer-encoding|keep-alive)$/i.test(k))
          h[k] = v;
      await fetch(APP + t.url, {
        method: t.method,
        headers: h,
        body: t.body ? Buffer.from(t.body) : undefined,
      })
        .then((r) => r.arrayBuffer())
        .catch(() => null);
      // the answer is dropped: nothing goes back to the worker
    }
  );
  await page.addInitScript(() => {
    // registered first, before the app's own carrier (which, on an https page, it then hides)
    navigator.serviceWorker?.addEventListener('message', (e) => {
      const t = (e as MessageEvent).data?.bifrostTunnel;
      const w = window as unknown as {
        __ozBlackhole?: boolean;
        __ozTunnelDeliver: (x: unknown) => void;
      };
      if (!t || !w.__ozBlackhole) return;
      e.stopImmediatePropagation();
      w.__ozTunnelDeliver({
        method: t.method,
        url: t.url,
        headers: t.headers,
        body: t.body ? Array.from(new Uint8Array(t.body)) : null,
      });
      // delivered; the answer never comes back — the worker falls back after 4 s
    });
  });
  return {
    delivered,
    on: (page: Page) =>
      page.evaluate(() => ((window as unknown as { __ozBlackhole: boolean }).__ozBlackhole = true)),
  };
}

test('(e1) the tunnel delivers a message and loses its answer, the worker re-sends it by TLS: ONE turn', async ({
  page,
  request,
}) => {
  const hole = await deliveringBlackhole(page);
  const s = await openSession(page, request, 'e1-once');
  made.push(s.id);
  await pinLie(page);
  await hole.on(page);
  await page.getByRole('textbox', { name: 'message' }).fill('reply with exactly: once');
  await page.getByRole('button', { name: 'send' }).click();
  // both copies reached the app: the tunnel's, and the worker's fallback 4 s later
  await expect
    .poll(() => hole.delivered.filter((d) => /\/messages$/.test(d)).length, { timeout: 20_000 })
    .toBe(1);
  await expect
    .poll(
      async () =>
        (await flapLog()).filter((l) => /^POST \/api\/session\/[^/]+\/messages$/.test(l.req))
          .length,
      {
        timeout: 20_000,
      }
    )
    .toBe(1);
  const brain = await ctx(BRAIN);
  const turns = async () =>
    (await brainGet<Msg[]>(brain, `/session/${s.id}/message`)).filter(
      (m) =>
        m.info?.role === 'user' &&
        (m.parts || []).some((p) => (p.text || '').includes('reply with exactly: once'))
    ).length;
  await expect.poll(turns, { timeout: 20_000 }).toBe(1);
  await page.waitForTimeout(3_000);
  expect(await turns(), 'still one: no late second run').toBe(1);
  await expect(
    page.locator('[data-from=you]').filter({ hasText: 'reply with exactly: once' })
  ).toHaveCount(1);
  await brain.dispose();
});

test("(e2) a plain session create (the list's ＋, no body key) delivered by the tunnel and re-sent by TLS: ONE session", async ({
  page,
  request,
}) => {
  // (A/B: SWFIX_SW_OVERRIDE serves another worker — one that stamps no request id must fail here)
  if (process.env.SWFIX_SW_OVERRIDE) await flap([], process.env.SWFIX_SW_OVERRIDE);
  const hole = await deliveringBlackhole(page);
  const s = await openSession(page, request, 'e2-host');
  made.push(s.id);
  await pinLie(page);
  await hole.on(page);
  const name = `e2e-idem-${Date.now().toString(36)}`;
  const answer = await page.evaluate(async (n) => {
    const r = await fetch('/api/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: n }),
    });
    return { status: r.status, body: await r.json() };
  }, name);
  expect(answer.status).toBe(200);
  expect(
    hole.delivered.filter((d) => d === 'POST /api/session').length,
    'the tunnel delivered it'
  ).toBe(1);
  expect(
    (await flapLog()).filter((l) => l.req === 'POST /api/session').length,
    'and the worker re-sent it'
  ).toBe(2); // + openSession's
  const brain = await ctx(BRAIN);
  const same = (await brainGet<Ses[]>(brain, '/session')).filter((x) => x.title === name);
  made.push(...same.map((x) => x.id));
  expect(same.length, 'one session, though the app got the create twice').toBe(1);
  expect(same[0].id).toBe(answer.body.id);
  await brain.dispose();
});

test('(e3) fix this, the tunnel delivers the report and loses its answer, the worker re-sends it: ONE fix session with its brief', async ({
  page,
  request,
}) => {
  const hole = await deliveringBlackhole(page);
  const { pic } = await failedPictureSend(page, request, 'e3-fix');
  const brain = await ctx(BRAIN);
  const before = await fixIds(brain);
  await flap([]);
  await hole.on(page);
  await page.getByRole('button', { name: 'fix this' }).click();
  await expect(page).toHaveURL(/\/session\/fix-e2e-swfix-e3-fix-/, { timeout: 40_000 });
  expect(hole.delivered.filter((d) => d === 'POST /api/session').length).toBe(1);
  // openSession's create, then the worker's re-send of the report
  expect((await flapLog()).filter((l) => l.req === 'POST /api/session').length).toBe(2);
  const fix = await oneBriefedFixSession(brain, before, sha(pic));
  made.push(fix.id);
  await brain.dispose();
});

import { createHash } from 'crypto';
import { type APIRequestContext, type Page, expect, test } from '@playwright/test';

/** The 11-29 10:01 amendments against the REAL brain (a twin: sim/acceptance/twin-up.sh on the
 *  mock model), through the flapping door (e2e/fixtures/flap-proxy.mjs) and the app's real
 *  service worker. What the stand-in brain only imitates is the real thing here: the role at
 *  birth, `?async=1`, a turn key taken once (`meta.key`), close = archive, the file store.
 *  Config: playwright.twin-fixit.config.ts (TWIN_BRAIN, the app under test, the proxy). */

const BRAIN = process.env.TWIN_BRAIN || 'http://127.0.0.1:4250';
const PROXY = process.env.SWFIX_PROXY || 'http://127.0.0.1:8292';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAFklEQVR42mP8z8Dwn4GBgYGRAQIAABQgFv9IqhkAAAAASUVORK5CYII=',
  'base64'
);
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

type Part = { type?: string; text?: string; hash?: string };
type Msg = { info?: { role?: string; meta?: { key?: string } }; parts?: Part[] };
type Ses = { id: string; title?: string; agent?: string; archived?: boolean };

async function ctx(baseURL: string) {
  const { request } = await import('@playwright/test');
  return request.newContext({ baseURL });
}
async function get<T>(b: APIRequestContext, p: string): Promise<T> {
  return (await (await b.get(p)).json()) as T;
}
async function flap(
  rules: { match: string; mode: string; n?: number; json?: unknown; status?: number }[]
) {
  const c = await ctx(PROXY);
  await c.post('/__flap', { data: { rules } });
  await c.dispose();
}
async function flapLog(): Promise<{ req: string; mode: string; status: number }[]> {
  const c = await ctx(PROXY);
  const l = await (await c.get('/__flap/log')).json();
  await c.dispose();
  return l;
}
async function pinLie(page: Page) {
  await page.evaluate(async () => {
    const sw = navigator.serviceWorker;
    await sw.ready;
    for (let i = 0; i < 50 && !sw.controller; i++) await new Promise((ok) => setTimeout(ok, 100));
    sw.controller?.postMessage({ bifrostPin: 'pinned' });
  });
}
async function openSession(page: Page, request: APIRequestContext, tag: string) {
  const r = await request.post('/api/session', {
    data: { name: `twin-fix-${tag}-${Date.now().toString(36)}` },
  });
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
const userTurns = (msgs: Msg[]) => msgs.filter((m) => m.info?.role === 'user');
const textOf = (m: Msg) =>
  (m.parts || [])
    .filter((p) => p.type === 'text')
    .map((p) => p.text || '')
    .join('\n');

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

test('real brain: a picture through the 10:01 flap lands, and its turn lands ONCE though its answer was lost', async ({
  page,
  request,
}) => {
  const s = await openSession(page, request, 'pic');
  made.push(s.id);
  await pinLie(page);
  const pic = Buffer.concat([PNG, Buffer.from('twin-' + Date.now())]);
  await flap([
    { match: '^POST /api/file/upload$', mode: 'refuse', n: 1 },
    { match: '^POST /api/file/upload$', mode: '503', n: 2 },
    { match: '^PUT /api/file/upload/', mode: 'lose', n: 1 },
  ]);
  await attach(page, pic);
  await expect(page.locator('[data-testid=attachment][data-state=ready]')).toHaveCount(1, {
    timeout: 60_000,
  });
  const brain = await ctx(BRAIN);
  const got = await brain.get(`/file/${sha(pic)}`);
  expect(got.status(), 'the real brain stores the picture').toBe(200);
  expect(Buffer.from(await got.body())).toEqual(pic);

  // the send: the app forwards it, the answer is lost on the way back; the phone sends it again
  await flap([{ match: '^POST /api/session/[^/]+/messages$', mode: 'lose', n: 1 }]);
  await page.getByRole('textbox', { name: 'message' }).fill('reply with exactly: twin-ok');
  await page.getByRole('button', { name: 'send' }).click();
  await expect
    .poll(
      async () =>
        (await flapLog()).filter((l) => /^POST \/api\/session\/[^/]+\/messages$/.test(l.req))
          .length,
      {
        timeout: 30_000,
      }
    )
    .toBeGreaterThanOrEqual(2);
  await expect
    .poll(async () => userTurns(await get<Msg[]>(brain, `/session/${s.id}/message`)).length, {
      timeout: 30_000,
    })
    .toBe(1);
  // and it stays one (no late second run)
  await page.waitForTimeout(3_000);
  const turns = userTurns(await get<Msg[]>(brain, `/session/${s.id}/message`));
  expect(turns.length).toBe(1);
  expect(textOf(turns[0])).toContain('twin-ok');
  expect((turns[0].parts || []).some((p) => p.type === 'file' && p.hash === sha(pic))).toBe(true);
  await brain.dispose();
});

test('real brain: fix this through the flap — one session, the fix role, its brief with the picture', async ({
  page,
  request,
}) => {
  const s = await openSession(page, request, 'fix');
  made.push(s.id);
  await pinLie(page);
  const pic = Buffer.concat([PNG, Buffer.from('twinfix-' + Date.now())]);
  await attach(page, pic);
  await expect(page.locator('[data-testid=attachment][data-state=ready]')).toHaveCount(1, {
    timeout: 30_000,
  });
  // the send fails for real (the app answers 500 every time): the error the owner taps "fix this" on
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

  const brain = await ctx(BRAIN);
  const before = new Set((await get<Ses[]>(brain, '/session')).map((x) => x.id));
  await flap([
    { match: '^POST /api/session$', mode: 'lose', n: 1 },
    { match: '^POST /api/session$', mode: '503', n: 1 },
    { match: '^POST /api/session$', mode: 'refuse', n: 1 },
  ]);
  await page.getByRole('button', { name: 'fix this' }).click();
  await expect(page).toHaveURL(/\/session\/fix-twin-fix-fix-/, { timeout: 60_000 });
  expect((await flapLog()).filter((l) => l.req === 'POST /api/session').map((l) => l.mode)).toEqual(
    ['pass', 'lose', '503', 'refuse', 'pass'] // the first: openSession's own create
  );
  const fresh = (await get<Ses[]>(brain, '/session')).filter(
    (x) => !before.has(x.id) && x.title?.startsWith('fix ')
  );
  made.push(...fresh.map((x) => x.id));
  expect(fresh.length, 'one fix session on the real brain').toBe(1);
  const info = await get<Ses & { agent?: unknown }>(brain, `/session/${fresh[0].id}`);
  expect(JSON.stringify(info)).toContain('"fix"'); // the role, at birth
  const turns = userTurns(await get<Msg[]>(brain, `/session/${fresh[0].id}/message`));
  expect(turns.length, 'one brief').toBe(1);
  expect(turns[0].info?.meta?.key).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
  const brief = textOf(turns[0]);
  expect(brief).toContain('error: send failed (500)');
  expect(brief).toContain('what is in this picture?');
  expect((turns[0].parts || []).some((p) => p.type === 'file' && p.hash === sha(pic))).toBe(true);
  await brain.dispose();
});

test('real brain: an empty fix shell is closed (archived) by the sweep; the same title with a brief is kept', async ({
  request,
}) => {
  const brain = await ctx(BRAIN);
  const mk = async (title: string) =>
    ((await (await brain.post('/session', { data: { title } })).json()) as Ses).id;
  const empty = await mk('fix main 10:01:33');
  const full = await mk('fix main 10:01:34');
  await brain.post(`/session/${full}/message?async=1`, {
    data: { parts: [{ type: 'text', text: 'reply with exactly: kept' }] },
  });
  made.push(empty, full);
  // this rig's app: YGG_FIX_ORPHAN_MS=2000, YGG_FIX_SWEEP_MS=0
  await new Promise((ok) => setTimeout(ok, 2_500));
  await request.get('/api/session');
  const closed = async (id: string) => {
    const s = await get<Ses & { card?: { status?: string } }>(brain, `/session/${id}`);
    return s.archived === true || s.card?.status === 'archived';
  };
  await expect.poll(() => closed(empty), { timeout: 15_000 }).toBe(true);
  expect(await closed(full)).toBe(false);
  await brain.dispose();
});

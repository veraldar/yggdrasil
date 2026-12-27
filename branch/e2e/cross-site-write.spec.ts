import { type ChildProcess, spawn } from 'node:child_process';
import { mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { type Page, expect, test } from '@playwright/test';

/** Regression (R1227-1, the 12-26 trunk security review, finding 1): the :8447 app has no login (the
 *  tailnet is the gate) and never asked which site a request comes from. Any website open in a browser
 *  on the box or on a tailnet device could POST text/plain to /api/session/main/messages — no preflight —
 *  and the app passed it to the brain with its owner mark: MAIN read it as the owner's own words. The
 *  same for a new session with its brief. lib/gate.ts fromOtherSite refuses it now.
 *  Judged at the brain (a fake that keeps every write it gets), not by the page: a no-cors answer is
 *  opaque to the website either way.
 *  Stack: playwright.cross-site.config.ts */

const APP = Number(process.env.E2E_XSITE_PORT || 8286);
const BRAIN = Number(process.env.E2E_XSITE_BRAIN_PORT || 4286);
const SITE = Number(process.env.E2E_XSITE_SITE_PORT || 8287);
const APP_DIR = path.resolve(process.env.E2E_XSITE_APP_DIR || path.join(__dirname, '..'));

const writes: string[] = []; // what the brain was told, "POST /path body"
const reads: string[] = [];
let app: ChildProcess;
let state = '';
const servers: http.Server[] = [];

const serve = (port: number, h: http.RequestListener) =>
  new Promise<void>((ok, no) => {
    const s = http.createServer(h);
    servers.push(s);
    s.once('error', no); // a taken port is a failure, never somebody else's server
    s.listen(port, '127.0.0.1', () => ok());
  });

test.beforeAll(async () => {
  await serve(BRAIN, (req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const p = (req.url || '').split('?')[0];
      (req.method === 'GET' ? reads : writes).push(`${req.method} ${p} ${raw}`);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (p === '/event') return res.write('\n'); // the app's event stream: open, silent
      if (req.method === 'GET' && p === '/session')
        return res.end('[{"id":"ses_main","title":"main","slug":"main"}]');
      if (req.method === 'GET') return res.end('[]');
      res.end(
        p === '/session'
          ? '{"id":"ses_new","title":"new"}'
          : '{"info":{"id":"a","role":"assistant"},"parts":[]}'
      );
    });
  });
  await serve(SITE, (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<!doctype html><title>some website</title>');
  });
  state = mkdtempSync(path.join(os.tmpdir(), 'xsite-'));
  const log = openSync(path.join(state, 'app.log'), 'a');
  app = spawn(process.execPath, ['server.mjs'], {
    cwd: APP_DIR,
    env: {
      PATH: process.env.PATH || '',
      HOME: state,
      NODE_ENV: 'production',
      PORT: String(APP),
      HOST: '127.0.0.1',
      OPENCODE_URL: `http://127.0.0.1:${BRAIN}`,
      BIFROST_AUTH: 'tailnet',
      BIFROST_OBS: 'off',
      ARTIFACTS_DIR: path.join(state, 'artifacts'),
    },
    stdio: ['ignore', log, log],
  });
  await expect
    .poll(
      () =>
        fetch(`http://127.0.0.1:${APP}/api/build`).then(
          (r) => r.ok,
          () => false
        ),
      { timeout: 25_000 }
    )
    .toBe(true);
  expect(app.exitCode).toBeNull(); // the one that answers is ours
});

// a red run says what the app said, not only the number
test.afterEach(async ({}, info) => {
  if (info.status !== info.expectedStatus) console.log(`the app's log:\n${readFileSync(path.join(state, 'app.log'), 'utf8').slice(-4000)}`);
});

test.afterAll(async () => {
  app?.kill('SIGKILL'); // nothing to hold: a polite stop waits up to 20 s
  for (const s of servers) {
    s.closeAllConnections();
    s.close();
  }
  if (state) rmSync(state, { recursive: true, force: true });
});

// never async: the answer comes only once the brain has the turn, so a write that got through is there to
// count the moment the page's fetch ends
const send = (page: Page, to: string, text: string, how: RequestInit) =>
  page.evaluate(
    ([url, body, init]) =>
      fetch(url as string, { ...(init as RequestInit), method: 'POST', body: body as string }).then(
        async (r) => (r.status < 500 ? r.status : `${r.status} ${(await r.text()).slice(0, 500)}`),
        (e) => String(e)
      ),
    [to, JSON.stringify({ text }), how] as const
  );
const got = (text: string) => writes.filter((w) => w.includes(text)).length;

for (const [name, host, site] of [
  ['Sec-Fetch-Site (secure address)', '127.0.0.1', 'evil.test'],
  ['Origin only (plain-http name)', 'app.test', 'evil.test'],
  ['another port of the same host', '127.0.0.1', '127.0.0.1'],
] as const) {
  test(`a website cannot message MAIN or start a session: ${name}`, async ({ page }) => {
    const base = `http://${host}:${APP}`;
    writes.length = 0;
    const tag = `xs-${host}-${site}`;
    await page.goto(`http://${site}:${SITE}/`);
    await send(page, `${base}/api/session/main/messages`, `${tag}-main`, { mode: 'no-cors' });
    await send(page, `${base}/api/session`, `${tag}-new`, { mode: 'no-cors' });
    // a read from the same page does arrive: the road is open, the write alone was refused
    const seen = reads.length;
    await page.evaluate((u) => fetch(u, { mode: 'no-cors' }).then(() => 0), `${base}/api/session`);
    expect(reads.length).toBeGreaterThan(seen);
    // the app's own page at the same address: its message lands, after the website's would have
    await page.goto(`${base}/api/build`);
    const own = await send(page, `${base}/api/session/main/messages`, `${tag}-own`, {
      headers: { 'Content-Type': 'application/json' },
    });
    expect(own).toBeLessThan(300);
    expect(got(`${tag}-own`)).toBe(1);
    expect.soft(got(`${tag}-main`), 'the website’s message to MAIN').toBe(0);
    expect
      .soft(
        writes.filter((w) => w.startsWith('POST /session ')),
        'a session the website started'
      )
      .toEqual([]);
  });
}

test('a terminal still writes: no Origin, no Sec-Fetch-*', async () => {
  writes.length = 0;
  const status = await new Promise<number>((ok, no) => {
    const r = http.request(
      {
        host: '127.0.0.1',
        port: APP,
        path: '/api/session/main/messages',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      },
      (res) => ok(res.resume().statusCode || 0)
    );
    r.on('error', no);
    r.end(JSON.stringify({ text: 'xs-terminal' }));
  });
  expect(status).toBeLessThan(300);
  expect(got('xs-terminal')).toBe(1);
});

import { type ChildProcess, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';

/** Regression (trunk day 12-04, 14:35:50Z): the phone's POST /api/diag (17 KB, the first batch of a
 *  page that had just loaded, over the pinned channel) got Next's HTML 500 page. app.log:
 *    ⨯ TypeError: Response body object should not be disturbed or locked
 *        at l.fromNodeNextRequest (…) at H (.next/server/app/api/diag/route.js)
 *  Cause: Next 15's node-runtime middleware runs on a COPY of the request body and swaps the copy in
 *  for the route only once the original body has ended — but it does not wait for that
 *  (next-server.js runMiddleware: `finally { requestData.body.finalize() }`, no await; Next 16
 *  awaits it). A body still coming in when the middleware is done (the trunk's bridge relays a
 *  pinned-channel body in pieces) reached its route already read: a 500, the body lost.
 *  094ec3f0 (11-20) took the upload pieces out of the middleware for this; every other POST stayed
 *  exposed. Here: POSTs written in pieces, with pauses, the way the bridge relays them — each must
 *  land whole, and the server must never log the error.
 *  Stack: playwright.body-race.config.ts */

const PORT = Number(process.env.E2E_BODYRACE_PORT || 8276);
const DEAD_BRAIN = Number(process.env.E2E_BODYRACE_BRAIN_PORT || 4276); // nothing listens: no brain
const APP_DIR = path.resolve(process.env.E2E_BODYRACE_APP_DIR || path.join(__dirname, '..'));
const BAD = /should not be disturbed or locked/;
const ADMIN = 'body-race-admin';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let app: ChildProcess;
const log: string[] = [];
let state = '';
let token = '';
/** the server's log since this test began */
let mark = 0;
const logOfTest = () => log.join('').slice(mark);
test.beforeEach(() => {
  mark = log.join('').length;
});

test.beforeAll(async () => {
  state = mkdtempSync(path.join(os.tmpdir(), 'body-race-'));
  app = spawn(process.execPath, ['server.mjs'], {
    cwd: APP_DIR,
    env: {
      PATH: process.env.PATH || '',
      HOME: process.env.HOME || '',
      NODE_ENV: 'production',
      PORT: String(PORT),
      HOST: '127.0.0.1',
      OPENCODE_URL: `http://127.0.0.1:${DEAD_BRAIN}`,
      BIFROST_AUTH: 'devices',
      BIFROST_ADMIN_TOKEN: ADMIN,
      BIFROST_DEVICES_FILE: path.join(state, 'devices.json'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  app.stdout!.on('data', (d) => log.push(String(d)));
  app.stderr!.on('data', (d) => log.push(String(d)));
  await expect
    .poll(
      async () =>
        (await fetch(`http://127.0.0.1:${PORT}/api/build`).catch(() => null))?.ok ?? false,
      {
        timeout: 60_000,
        message: 'the app never answered',
      }
    )
    .toBe(true);
  // a device of this rig's own (as the phone is): its requests pass the full gate
  const mint = await fetch(`http://127.0.0.1:${PORT}/api/pair`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'body-race' }),
  });
  expect(mint.status).toBe(200);
  token = ((await mint.json()) as { token: string }).token;
  expect(token).toMatch(/^bfnd-/);
});
test.afterAll(async () => {
  app?.kill('SIGTERM');
  if (state) rmSync(state, { recursive: true, force: true });
});

type Shape = {
  /** the body goes out in this many pieces: the first with the headers, each next after `gapMs` */
  pieces: number;
  gapMs: number;
  /** end our side once the body is out, as the trunk's bridge does (one request per stream) */
  halfClose?: boolean;
  /** cut the connection before this piece goes out (a phone that went away mid-request) */
  cutBefore?: number;
};

function dechunk(s: string): string {
  let out = '';
  for (let o = 0; o < s.length;) {
    const eol = s.indexOf('\r\n', o);
    const n = parseInt(s.slice(o, eol), 16);
    if (!n) break;
    out += s.slice(eol + 2, eol + 2 + n);
    o = eol + 2 + n + 2;
  }
  return out;
}

/** one raw HTTP/1.1 POST, its body written in timed pieces → status + body text */
function post(
  urlPath: string,
  body: string,
  shape: Shape
): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const s = net.connect(PORT, '127.0.0.1');
    let raw = '';
    s.setEncoding('utf8');
    s.on('data', (d) => (raw += d));
    s.on('error', (e) =>
      shape.cutBefore === undefined ? reject(e) : resolve({ status: 0, text: '' })
    );
    s.on('close', () => {
      const m = /^HTTP\/1\.1 (\d{3})/.exec(raw);
      const i = raw.indexOf('\r\n\r\n');
      let text = i >= 0 ? raw.slice(i + 4) : raw;
      if (/\r\ntransfer-encoding: chunked\r\n/i.test(raw.slice(0, i + 2))) text = dechunk(text);
      resolve({ status: m ? Number(m[1]) : 0, text });
    });
    s.on('connect', async () => {
      const b = Buffer.from(body);
      s.write(
        `POST ${urlPath} HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\nContent-Type: application/json\r\n` +
          `Authorization: Bearer ${token}\r\nContent-Length: ${b.length}\r\nConnection: close\r\n\r\n`
      );
      const step = Math.ceil(b.length / shape.pieces);
      for (let n = 0, o = 0; o < b.length; n++, o += step) {
        if (n) await sleep(shape.gapMs);
        if (shape.cutBefore === n) {
          s.destroy();
          return;
        }
        s.write(b.subarray(o, o + step));
      }
      if (shape.halfClose) s.end();
    });
  });
}

/** a diag batch like a page's first one (~17 KB live: 115 events) */
function batch(tag: string, events = 120) {
  return JSON.stringify({
    client: `body-race-${tag}`,
    page: '/body-race',
    reason: 'full',
    events: Array.from({ length: events }, (_, i) => ({
      t: Date.now(),
      kind: 'net',
      msg: `200 ${i}ms GET /api/body-race/${tag}/${i} `.padEnd(130, '·'),
    })),
  });
}

test('a body that is still coming in when the middleware is done reaches the route whole', async () => {
  for (let i = 0; i < 10; i++) {
    const body = batch(`gap-${i}`);
    const r = await post('/api/diag', body, { pieces: 4, gapMs: 150 });
    expect(r.status, `try ${i}: ${r.text.slice(0, 120)}`).toBe(200);
    expect(JSON.parse(r.text)).toEqual({ ok: true, stored: 120 });
  }
  expect(logOfTest()).not.toMatch(BAD);
});

test('the bridge shape: pieces, then our side half-closed', async () => {
  for (let i = 0; i < 5; i++) {
    const r = await post('/api/diag', batch(`half-${i}`), {
      pieces: 3,
      gapMs: 200,
      halfClose: true,
    });
    expect(r.status, `try ${i}: ${r.text.slice(0, 120)}`).toBe(200);
    expect(JSON.parse(r.text)).toEqual({ ok: true, stored: 120 });
  }
  expect(logOfTest()).not.toMatch(BAD);
});

test('a body that never ends (the phone went away) leaves the app answering', async () => {
  for (let i = 0; i < 3; i++) {
    await post('/api/diag', batch(`cut-${i}`), { pieces: 4, gapMs: 100, cutBefore: 2 });
  }
  const started = Date.now();
  const r = await post('/api/diag', batch('after-cut'), { pieces: 1, gapMs: 0 });
  expect(r.status).toBe(200);
  expect(Date.now() - started).toBeLessThan(5_000);
  expect(logOfTest()).not.toMatch(BAD);
});

test('a GET and a whole-at-once POST are as before', async () => {
  expect((await fetch(`http://127.0.0.1:${PORT}/api/build`)).status).toBe(200);
  const r = await post('/api/diag', batch('whole'), { pieces: 1, gapMs: 0 });
  expect(r.status).toBe(200);
  expect(JSON.parse(r.text)).toEqual({ ok: true, stored: 120 });
});

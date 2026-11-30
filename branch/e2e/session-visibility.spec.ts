import { type ChildProcess, spawn } from 'child_process';
import { existsSync, mkdtempSync } from 'fs';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { expect, test } from '@playwright/test';

/**
 * SESSION-VISIBILITY (owner 11-30 15:34Z, hands-free with MAIN: "I don't see what you write.
 * I don't see if you are working"). Two app defects, each red on release 20261130-1232-ab554c44:
 *
 *  1. a turn the page did not send (an inbox report woke the coordinator, a hands-free "over"
 *     the voice agent committed) showed NO "working…" — the page only knew its own sends. The
 *     brain's run map now rides the poll (X-Run-Busy) and the page shows the working row.
 *  2. /api/run-events died for good after one refused reconnect: on the public door the service
 *     worker answers 503 pin-reconnecting while the pinned channel comes back, and an
 *     EventSource that gets a non-200 is CLOSED forever (no heartbeats, no idle → every
 *     hands-free wait ended "run-events stream dead 35s — mic back unspeaked").
 *
 * The BUILT app runs on a loopback port against an in-spec stand-in brain (synthetic messages);
 * nothing live is touched. A/B: SV_APP=<a release's app dir> runs the same spec on that build.
 *   npx playwright test -c playwright.session-visibility.config.ts
 */
const APP = process.env.SV_APP || resolve(__dirname, '..');
test.skip(!existsSync(join(APP, '.next/BUILD_ID')), 'needs the built app (npm run build)');
test.describe.configure({ mode: 'serial' });
test.use({ viewport: { width: 360, height: 780 }, serviceWorkers: 'block' });

const SID = 'ses_sv0000000000000000000000000001';

function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const s = net.createServer();
    s.on('error', fail);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => done(port));
    });
  });
}

type BrainMsg = {
  info: {
    id: string;
    role: string;
    sessionID: string;
    parentID?: string;
    meta?: Record<string, unknown>;
    time: { created: number; completed?: number };
  };
  parts: Array<{ type: string; text: string }>;
};

function message(
  n: number,
  role: 'user' | 'assistant',
  text: string,
  created: number,
  done = true,
  extra: { parentID?: string; meta?: Record<string, unknown> } = {}
): BrainMsg {
  return {
    info: {
      id: `msg_sv${String(n).padStart(6, '0')}`,
      role,
      sessionID: SID,
      ...extra,
      time: role === 'assistant' && done ? { created, completed: created + 2_000 } : { created },
    },
    parts: [{ type: 'text', text }],
  };
}

/** the stand-in brain: a long transcript (more than the page's 60-message window, like MAIN),
 *  a run map (GET /session/status) and an event stream the test drives */
async function standInBrain() {
  const t0 = Date.now() - 3_600_000;
  const state = {
    busy: false,
    msgs: Array.from({ length: 90 }, (_, i) =>
      message(i, i % 2 ? 'assistant' : 'user', i % 2 ? `reply number ${i}` : `question number ${i}`, t0 + i * 30_000)
    ),
  };
  const streams = new Set<http.ServerResponse>();
  const emit = (o: unknown) => {
    for (const r of streams) r.write(`data: ${JSON.stringify(o)}\n\n`);
  };
  const port = await freePort();
  const srv = http.createServer((req, res) => {
    const p = (req.url || '').split('?')[0];
    const json = (code: number, o: unknown) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(o));
    };
    if (req.method === 'GET' && p === '/session') return json(200, [{ id: SID, title: '[MAIN]', time: { updated: Date.now() } }]);
    if (req.method === 'GET' && p === `/session/${SID}`) return json(200, { id: SID, title: '[MAIN]' });
    if (req.method === 'GET' && p === `/session/${SID}/message`) return json(200, state.msgs);
    if (req.method === 'GET' && p === '/session/status') return json(200, state.busy ? { [SID]: { type: 'busy' } } : {});
    if (req.method === 'GET' && p === '/event') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      res.write('data: {"type":"server.connected"}\n\n');
      streams.add(res);
      req.on('close', () => streams.delete(res));
      return;
    }
    if (req.method === 'POST' && p === `/session/${SID}/abort`) {
      state.busy = false;
      return json(200, true);
    }
    return json(404, { error: 'not in the stand-in' });
  });
  await new Promise<void>((done) => srv.listen(port, '127.0.0.1', done));
  return {
    url: `http://127.0.0.1:${port}`,
    state,
    /** the brain starts a turn nobody on this page sent (an inbox report woke it) */
    startTurn(text: string) {
      state.busy = true;
      const m = message(state.msgs.length, 'assistant', text, Date.now(), false);
      state.msgs.push(m);
      emit({ type: 'message.updated', properties: { sessionID: SID, info: m.info } });
      return m.info.id;
    },
    endTurn(id: string) {
      const m = state.msgs.find((x) => x.info.id === id);
      if (m) m.info.time.completed = Date.now();
      state.busy = false;
      emit({ type: 'message.updated', properties: { sessionID: SID, info: m?.info } });
      emit({ type: 'session.idle', properties: { sessionID: SID } });
    },
    /** one finished exchange: a turn (the owner's, or the brain's own wake) and its one reply */
    exchange(ask: string, reply: string, meta?: Record<string, unknown>) {
      const now = Date.now();
      const q = message(state.msgs.length, 'user', ask, now, true, meta ? { meta } : {});
      state.msgs.push(q);
      state.msgs.push(message(state.msgs.length, 'assistant', reply, now + 500, true, { parentID: q.info.id }));
    },
    close() {
      for (const r of streams) r.end();
      srv.close();
    },
  };
}

let brain: Awaited<ReturnType<typeof standInBrain>>;
let app: ChildProcess;
let base = '';

test.beforeAll(async () => {
  brain = await standInBrain();
  const port = await freePort();
  app = spawn(process.execPath, ['server.mjs'], {
    cwd: APP,
    env: {
      PATH: process.env.PATH || '',
      HOME: mkdtempSync(join(tmpdir(), 'sv-home-')),
      NODE_ENV: 'production',
      PORT: String(port),
      HOST: '127.0.0.1',
      BIFROST_AUTH: 'tailnet',
      OPENCODE_URL: brain.url,
      ARTIFACTS_DIR: mkdtempSync(join(tmpdir(), 'sv-art-')),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 120; i++) {
    const ok = await fetch(`${base}/api/build`).then((r) => r.ok).catch(() => false);
    if (ok) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('the app did not come up');
});

test.afterAll(async () => {
  app?.kill('SIGTERM');
  brain?.close();
});

test('a turn the page did not send shows "working…" and clears when it ends', async ({ page }) => {
  await page.goto(`${base}/session/main`);
  await expect(page.getByText('reply number 89')).toBeVisible({ timeout: 20_000 });
  const working = page.getByText(/working…/);
  await expect(working).toHaveCount(0);
  // the coordinator wakes on an inbox report: its run is the brain's alone (no send here)
  const id = brain.startTurn('Reading the report from the lab lead…');
  await expect(working).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('header [aria-label="working"]')).toBeVisible();
  brain.endTurn(id);
  await expect(working).toHaveCount(0, { timeout: 10_000 });
});

test('run-events stays subscribed after a reconnect the worker refused (503 pin-reconnecting)', async ({ page }) => {
  let asks = 0;
  await page.route('**/api/run-events**', async (route) => {
    asks += 1;
    if (asks === 1) {
      // the stream through the old channel ends (the channel dropped)
      return route.fulfill({
        status: 200,
        headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store' },
        body: 'retry: 200\n\ndata: hb\n\n',
      });
    }
    if (asks === 2) {
      // public/sw.js reconnecting(): what the page gets while the channel is coming back
      return route.fulfill({
        status: 503,
        headers: { 'content-type': 'application/json', 'retry-after': '1' },
        body: '{"error":"pin-reconnecting","why":"the pinned channel is coming back"}',
      });
    }
    return route.continue();
  });
  await page.goto(`${base}/session/main`);
  await expect(page.getByText('reply number 89')).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => asks, { timeout: 12_000, message: 'run-events asked again after the 503' }).toBeGreaterThanOrEqual(3);
});

test('a "→ …" reply that answers the owner\'s own turn is shown; a lane ack on a wake stays hidden', async ({ page }) => {
  await page.goto(`${base}/session/main`);
  await expect(page.getByText('reply number 89')).toBeVisible({ timeout: 20_000 });
  // 11-30 15:25:46: the owner typed "go", MAIN's whole answer was one "→ <session>: …" line
  brain.exchange('go', '→ Ship lead: your go is passed — gate, publish, deploy. ~75 min.');
  // the brain's own wake (an inbox report) answered with a pure lane ack: narration, hidden
  brain.exchange('[inbox] a report', '→ Labs lead: on its way', { auto: true });
  await expect(page.getByText('your go is passed')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText('Labs lead: on its way')).toHaveCount(0);
});

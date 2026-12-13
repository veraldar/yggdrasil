import { spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { expect, test } from '@playwright/test';

/** Regression (11-23 15:41Z, MAIN): a deploy drained the brain (hub-units.sh → /admin/drain:
 *  503 {"draining":true,"retry_after":5} to every NEW turn for up to 60s, then a restart). Two of
 *  the owner's turns to MAIN landed in that window; the app failed both at once — "the reply
 *  failed: Error: opencode 503 on /session/…/message" — and the turns were gone. "opencode" was
 *  the app's old name for its brain: the error was read as MAIN being wired to the opencode
 *  engine. MAIN ran on root all along.
 *
 *  12-02 15:40:41Z the same again, live (release 20261202-1639 being deployed): MAIN's turn failed
 *  "opencode 503" 14 s before the brain restarted. And hub-units.sh deploy restarts the apps right
 *  behind the brain (16:40:55.996 brain started, 16:40:57.552 the public app stopped): a turn the
 *  app holds through the drain must not die with the app's own stop.
 *
 *  Here the app's brain is a fake on cue: it drains, then goes down (connection refused = the
 *  restart), then comes back. A turn sent into that must WAIT and land once, never fail; a drain
 *  that never ends fails by name (no "opencode"); any other 503 fails at once, as before. The app
 *  stopped (SIGTERM, as systemd does) while it holds a turn ends only once the brain took it, or
 *  fails it by name — never silently.
 *  Stack: playwright.brain-drain.config.ts */

const FAKE_PORT = Number(process.env.E2E_FAKE_BRAIN_PORT || 4274);
/** the second app the stop cases start and SIGTERM themselves (same build as the config's) */
const STOP_PORT = Number(process.env.E2E_DRAIN_STOP_PORT || 8275);
const APP_DIR = path.resolve(process.env.E2E_DRAIN_APP_DIR || path.join(__dirname, '..'));

type Mode = 'up' | 'drain' | 'busy503' | 'stall' | 'down503';
const brain = {
  mode: 'up' as Mode,
  posts: [] as { sid: string; at: number; answered: number }[],
  landed: new Map<string, string[]>(), // sid → texts of turns the brain took
  onPost: null as null | ((n: number) => void), // the n-th POST answered (scripted phases)
};
const RUN = Date.now().toString(36);
const SESSIONS = [
  { id: 'ses_drain_lands', title: 'drain lands' },
  { id: 'ses_drain_forever', title: 'drain forever' },
  { id: 'ses_plain_503', title: 'plain 503' },
  // the stop cases kill an app on purpose, and its state files (.oc-live.json, .oc-queue.json)
  // live in the build folder: ids of their own per run, so no earlier run's leftovers count
  { id: `ses_stop_lands_${RUN}`, title: `stop lands ${RUN}` },
  { id: `ses_stop_gives_up_${RUN}`, title: `stop gives up ${RUN}` },
  // the C4 stall (12-13 main-loki): the brain refuses the turn for a wedged-but-alive root
  { id: 'ses_stall_lands', title: 'stall lands' },
  { id: 'ses_stall_down', title: 'stall down' },
];

let server: http.Server;
function listen(): Promise<void> {
  return new Promise((resolve) => server.listen(FAKE_PORT, '127.0.0.1', () => resolve()));
}
function down(): Promise<void> {
  // the restart: every connection cut, nothing listening (the app's next try is REFUSED)
  return new Promise((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });
}

function json(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function handler(req: http.IncomingMessage, res: http.ServerResponse) {
  const url = new URL(req.url || '/', 'http://x');
  if (req.method === 'GET' && url.pathname === '/session') return json(res, 200, SESSIONS);
  const m = /^\/session\/([^/]+)\/message$/.exec(url.pathname);
  if (m && req.method === 'GET') {
    // the transcript: each taken turn + its answer (forward()'s run check reads this)
    const out: unknown[] = [];
    for (const [i, t] of (brain.landed.get(m[1]) || []).entries()) {
      out.push({ info: { id: `u${i}`, role: 'user' }, parts: [{ type: 'text', text: t }] });
      out.push({ info: { id: `a${i}`, role: 'assistant' }, parts: [{ type: 'text', text: 'ok' }] });
    }
    return json(res, 200, out);
  }
  if (m && req.method === 'POST') {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const n = brain.posts.push({ sid: m[1], at: Date.now(), answered: 0 });
      let status = 200;
      if (brain.mode === 'drain') {
        status = 503;
        json(res, 503, { draining: true, retry_after: 1 });
      } else if (brain.mode === 'stall') {
        // the C4 refusal for a root whose brain is wedged behind an UP tunnel (12-13 main-loki:
        // loki ~15 s) — nothing was sent, but it answers again on its own
        status = 503;
        json(res, 503, {
          error: 'loki is not answering',
          code: 'root_unreachable',
          root: 'loki',
          sent: false,
          stalled: true,
        });
      } else if (brain.mode === 'down503') {
        // the same refusal for a root that is really gone (connect refused behind the door)
        status = 503;
        json(res, 503, {
          error: 'loki is not answering',
          code: 'root_unreachable',
          root: 'loki',
          sent: false,
          stalled: false,
        });
      } else if (brain.mode === 'busy503') {
        status = 503;
        json(res, 503, { error: 'upstream overloaded' });
      } else {
        const text = (JSON.parse(raw).parts || [])
          .map((p: { text?: string }) => p.text || '')
          .join('');
        brain.landed.set(m[1], [...(brain.landed.get(m[1]) || []), text]);
        json(res, 200, { info: { id: 'a', role: 'assistant' }, parts: [] });
      }
      brain.posts[n - 1].answered = status;
      brain.onPost?.(n);
    });
    return;
  }
  json(res, 404, {}); // /event, /session/status, … — nothing the drain path needs
}

/** the run-events stream the phone listens on: every frame, collected */
function runEvents(baseURL: string, slug: string) {
  const frames: string[] = [];
  const st = { open: false };
  const ac = new AbortController();
  void (async () => {
    try {
      const r = await fetch(`${baseURL}/api/run-events?slug=${encodeURIComponent(slug)}`, {
        signal: ac.signal,
      });
      st.open = r.ok;
      const rd = r.body!.getReader();
      const dec = new TextDecoder();
      for (;;) {
        const { value, done } = await rd.read();
        if (done) break;
        for (const l of dec.decode(value).split('\n'))
          if (l.startsWith('data: ')) frames.push(l.slice(6));
      }
    } catch {
      /* closed */
    }
  })();
  return { frames, opened: () => st.open, close: () => ac.abort() };
}

const slug = (title: string) => title.replace(/\s+/g, '-');

/** an app of its own (node server.mjs, as the hub units run it) — the stop cases SIGTERM it */
async function startApp(env: Record<string, string>) {
  const url = `http://127.0.0.1:${STOP_PORT}`;
  const log: string[] = [];
  const p = spawn(process.execPath, ['server.mjs'], {
    cwd: APP_DIR,
    env: {
      ...process.env,
      PORT: String(STOP_PORT),
      HOST: '127.0.0.1',
      OPENCODE_URL: `http://127.0.0.1:${FAKE_PORT}`,
      BIFROST_AUTH: 'tailnet',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  p.stdout!.on('data', (d) => log.push(String(d)));
  p.stderr!.on('data', (d) => log.push(String(d)));
  const exited = new Promise<{ code: number | null; signal: string | null; at: number }>((r) =>
    p.on('exit', (code, signal) => r({ code, signal, at: Date.now() }))
  );
  await expect
    .poll(async () => (await fetch(`${url}/api/build`).catch(() => null))?.ok ?? false, {
      timeout: 60_000,
      message: 'the second app never answered',
    })
    .toBe(true);
  return { p, url, log, exited };
}

test.beforeAll(async () => {
  server = http.createServer(handler);
  await listen();
});
test.afterAll(async () => {
  brain.onPost = null;
  if (server.listening) await down();
});
test.beforeEach(() => {
  brain.posts = [];
  brain.onPost = null;
});

test('a turn sent into a drain waits through the restart and lands once', async ({
  request,
  baseURL,
}) => {
  const s = SESSIONS[0];
  const ev = runEvents(baseURL!, slug(s.title));
  await expect.poll(ev.opened, { message: 'run-events stream never opened' }).toBe(true);
  brain.mode = 'drain';
  // the script of 11-23 16:41: two drained tries, then the brain is gone 2.5s, then back
  brain.onPost = (n) => {
    if (n !== 2) return;
    brain.onPost = null;
    void (async () => {
      await down();
      await new Promise((r) => setTimeout(r, 2_500));
      brain.mode = 'up';
      await listen();
    })();
  };
  const text = `drained turn ${Date.now()}`;
  const r = await request.post(`/api/session/${slug(s.title)}/messages`, {
    data: { text, async: true },
  });
  expect(r.ok()).toBe(true);
  await expect
    .poll(() => brain.landed.get(s.id) || [], { timeout: 20_000, message: 'the turn never landed' })
    .toEqual([text]);
  // it went through the whole outage: two drained answers before it landed
  expect(brain.posts.filter((p) => p.sid === s.id && p.answered === 503).length).toBe(2);
  await new Promise((r) => setTimeout(r, 1_500)); // a late error frame would show here
  expect(ev.frames.filter((f) => f.startsWith('error|'))).toEqual([]);
  expect(brain.landed.get(s.id)).toEqual([text]); // once — never twice
  ev.close();
});

test('a drain that never ends fails the turn by name, never as "opencode"', async ({
  request,
  baseURL,
}) => {
  const s = SESSIONS[1];
  const ev = runEvents(baseURL!, slug(s.title));
  await expect.poll(ev.opened).toBe(true);
  brain.mode = 'drain';
  const r = await request.post(`/api/session/${slug(s.title)}/messages`, {
    data: { text: 'into an endless drain', async: true },
  });
  expect(r.ok()).toBe(true);
  // OC_DRAIN_WAIT_MS=8000 (config): it keeps trying, then gives up with the reason
  await expect
    .poll(() => ev.frames.find((f) => f.startsWith('error|')) || '', { timeout: 20_000 })
    .toContain('restarting');
  const err = ev.frames.find((f) => f.startsWith('error|'))!;
  expect(err).not.toContain('opencode');
  // it waited, trying, before it gave up
  expect(brain.posts.filter((p) => p.sid === s.id).length).toBeGreaterThan(3);
  expect(brain.landed.get(s.id)).toBeUndefined();
  ev.close();
  brain.mode = 'up';
});

test('any other 503 fails at once, as before — only the drain is waited out', async ({
  request,
  baseURL,
}) => {
  const s = SESSIONS[2];
  const ev = runEvents(baseURL!, slug(s.title));
  await expect.poll(ev.opened).toBe(true);
  brain.mode = 'busy503';
  const r = await request.post(`/api/session/${slug(s.title)}/messages`, {
    data: { text: 'into a plain 503', async: true },
  });
  expect(r.ok()).toBe(true);
  await expect
    .poll(() => ev.frames.find((f) => f.startsWith('error|')) || '', { timeout: 10_000 })
    .toContain('upstream overloaded'); // the brain's own reason, as before
  expect(brain.posts.filter((p) => p.sid === s.id).length).toBe(1);
  ev.close();
  brain.mode = 'up';
});

test('a stalled root holds the turn until the root answers again (12-13 main-loki)', async ({
  request,
  baseURL,
}) => {
  const s = SESSIONS[5];
  const ev = runEvents(baseURL!, slug(s.title));
  await expect.poll(ev.opened, { message: 'run-events stream never opened' }).toBe(true);
  // 10:03Z: the gate refuses while loki's brain is wedged — the old app ate the turn here
  brain.mode = 'stall';
  const text = `stalled turn ${Date.now()}`;
  const r = await request.post(`/api/session/${slug(s.title)}/messages`, {
    data: { text, async: true },
  });
  expect(r.ok()).toBe(true);
  // after two refused tries the root comes back (as loki's did ~15 s in)
  brain.onPost = (n) => {
    if (n !== 2) return;
    brain.onPost = null;
    brain.mode = 'up';
  };
  await expect
    .poll(() => brain.landed.get(s.id) || [], { timeout: 20_000, message: 'the turn never landed' })
    .toEqual([text]);
  expect(brain.posts.filter((p) => p.sid === s.id && p.answered === 503).length).toBe(2);
  await new Promise((r) => setTimeout(r, 1_500)); // a late error frame would show here
  expect(ev.frames.filter((f) => f.startsWith('error|'))).toEqual([]); // never "not answering"
  expect(brain.landed.get(s.id)).toEqual([text]); // once — never twice
  ev.close();
});

test('a root that is really down still fails at once (stalled false)', async ({
  request,
  baseURL,
}) => {
  const s = SESSIONS[6];
  const ev = runEvents(baseURL!, slug(s.title));
  await expect.poll(ev.opened).toBe(true);
  brain.mode = 'down503';
  const r = await request.post(`/api/session/${slug(s.title)}/messages`, {
    data: { text: 'into a dead root', async: true },
  });
  expect(r.ok()).toBe(true);
  await expect
    .poll(() => ev.frames.find((f) => f.startsWith('error|')) || '', { timeout: 10_000 })
    .toContain('loki is not answering');
  expect(brain.posts.filter((p) => p.sid === s.id).length).toBe(1); // one try, no holding
  ev.close();
  brain.mode = 'up';
});

test('the app stopped while it holds a turn ends only once the brain took it', async () => {
  const s = SESSIONS[3];
  const app = await startApp({ OC_DRAIN_WAIT_MS: '60000', OC_STOP_HOLD_MS: '15000' });
  try {
    const ev = runEvents(app.url, slug(s.title));
    await expect.poll(ev.opened).toBe(true);
    brain.mode = 'drain';
    const text = `held at the stop ${Date.now()}`;
    const r = await fetch(`${app.url}/api/session/${slug(s.title)}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, async: true }),
    });
    expect(r.ok).toBe(true);
    await expect
      .poll(() => brain.posts.filter((p) => p.sid === s.id && p.answered === 503).length)
      .toBeGreaterThan(0);
    // 12-02 16:40:55: the brain restarts (refused), and the deploy stops the app right behind it
    await down();
    await new Promise((r) => setTimeout(r, 200)); // the app's pool sees its sockets closed, as live
    const stoppedAt = Date.now();
    app.p.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 1_000));
    brain.mode = 'up';
    await listen();
    const end = await app.exited;
    expect(
      brain.landed.get(s.id),
      `the held turn died with the app — log:\n${app.log.join('')}`
    ).toEqual([text]);
    const landedAt = brain.posts.find((p) => p.sid === s.id && p.answered === 200)!.at;
    expect(end.at).toBeGreaterThanOrEqual(landedAt); // it waited for the brain to take it
    expect(end.at - stoppedAt).toBeLessThan(10_000); // …and not a moment longer than it had to
    expect(end.code).toBe(0);
    expect(ev.frames.filter((f) => f.startsWith('error|'))).toEqual([]);
    ev.close();
  } finally {
    if (app.p.exitCode === null && app.p.signalCode === null) app.p.kill('SIGKILL');
    if (!server.listening) await listen();
    brain.mode = 'up';
  }
});

test('a stop that outlasts the brain fails the held turn by name, never silently', async () => {
  const s = SESSIONS[4];
  const app = await startApp({ OC_DRAIN_WAIT_MS: '60000', OC_STOP_HOLD_MS: '2500' });
  try {
    const ev = runEvents(app.url, slug(s.title));
    await expect.poll(ev.opened).toBe(true);
    brain.mode = 'drain';
    const r = await fetch(`${app.url}/api/session/${slug(s.title)}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'held, the brain never comes back', async: true }),
    });
    expect(r.ok).toBe(true);
    await expect
      .poll(() => brain.posts.filter((p) => p.sid === s.id && p.answered === 503).length)
      .toBeGreaterThan(0);
    await down(); // and it stays down past the app's stop hold
    await new Promise((r) => setTimeout(r, 200));
    const stoppedAt = Date.now();
    app.p.kill('SIGTERM');
    const end = await app.exited;
    expect(end.code).toBe(0);
    expect(end.at - stoppedAt).toBeGreaterThanOrEqual(2_000); // it held for the brain first
    expect(end.at - stoppedAt).toBeLessThan(6_000); // and gave up at its cap
    await expect
      .poll(() => ev.frames.find((f) => f.startsWith('error|')) || '', {
        timeout: 2_000,
        message: `no error frame reached the phone — log:\n${app.log.join('')}`,
      })
      .toContain('send it again');
    expect(ev.frames.find((f) => f.startsWith('error|'))).not.toContain('opencode');
    expect(brain.landed.get(s.id)).toBeUndefined();
    ev.close();
  } finally {
    if (app.p.exitCode === null && app.p.signalCode === null) app.p.kill('SIGKILL');
    if (!server.listening) await listen();
    brain.mode = 'up';
  }
});

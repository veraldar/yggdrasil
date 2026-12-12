import http from 'node:http';
import { expect, test } from '@playwright/test';

/** Regression (12-02 19:59:42 CET, "ljoolq friction forensics"): a lead's turn on claude, started
 *  18:52, was still running when MAIN's next prompt (19:53) stacked on top of it. The owner opened
 *  the session on the phone; the page saw `|0|user` (the route skipped the turn's 67-minute-old
 *  step as debris: 10-minute TTL), took the stacked prompt for "the runner never picked it up",
 *  and aborted the LIVE turn within a second ("wedge … after 378s (auto-abort)"); its written
 *  answer was lost. Two places changed: the route reports the step while the brain says the
 *  session is busy (lib/run-step), and the page's |0|user guard stands down while the brain says
 *  it runs the session (X-Run-Busy).
 *
 *  The brain here is a fake that serves those transcripts and records every abort the app sends.
 *  Stack: playwright.wedge-brain-busy.config.ts (the built app's own `node server.mjs`). */

const FAKE_PORT = Number(process.env.E2E_FAKE_BRAIN_PORT || 4276);
const min = 60_000;

type Msg = { info: Record<string, unknown>; parts: unknown[] };
const text = (t: string) => [{ type: 'text', text: t }];
const MAIN_FROM = { from: { session: 'ses_main', title: '[MAIN]' }, origin: 'ses_main' };

/** id → [title, busy in the brain's /session/status, transcript (built per request: times are "ago")] */
const SESSIONS: Record<string, { title: string; busy: boolean; msgs: (now: number) => Msg[] }> = {
  // the 19:59 shape: a turn running for 67 minutes, MAIN's prompt stacked 6 minutes ago
  ses_wedgelong: {
    title: 'wedge long turn',
    busy: true,
    msgs: (now) => [
      {
        info: { id: 'msg_brief', role: 'user', time: { created: now - 67 * min }, meta: MAIN_FROM },
        parts: text('dig, then report'),
      },
      {
        info: {
          id: 'msg_turn1',
          role: 'assistant',
          parentID: 'msg_brief',
          time: { created: now - 67 * min },
        },
        parts: [
          {
            type: 'tool',
            tool: 'Bash',
            state: {
              status: 'completed',
              input: { command: 'ls' },
              output: '',
              time: { start: now - 60 * min, end: now - 60 * min },
            },
          },
        ],
      },
      {
        info: {
          id: 'msg_stacked',
          role: 'user',
          time: { created: now - 6 * min },
          meta: MAIN_FROM,
        },
        parts: text('the owner is ready NOW'),
      },
    ],
  },
  // the brain runs the session but its turn has no step yet (files still being fetched for it)
  ses_wedgegap: {
    title: 'wedge no step yet',
    busy: true,
    msgs: (now) => [
      {
        info: { id: 'msg_a', role: 'user', time: { created: now - 4 * min } },
        parts: text('first'),
      },
      {
        info: {
          id: 'msg_b',
          role: 'assistant',
          parentID: 'msg_a',
          time: { created: now - 4 * min, completed: now - 3 * min },
        },
        parts: text('first answer'),
      },
      {
        info: { id: 'msg_c', role: 'user', time: { created: now - 1 * min }, meta: MAIN_FROM },
        parts: text('next, with a big file'),
      },
    ],
  },
  // control — what the guard is for: nothing runs the session and the prompt was never answered
  ses_wedgedead: {
    title: 'wedge dead queue',
    busy: false,
    msgs: (now) => [
      {
        info: { id: 'msg_lost', role: 'user', time: { created: now - 2 * min }, meta: MAIN_FROM },
        parts: text('never picked up'),
      },
    ],
  },
};

const aborts: { sid: string; at: number }[] = [];
let server: http.Server;
const streams = new Set<http.ServerResponse>();
let beat: NodeJS.Timeout;

function json(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function handler(req: http.IncomingMessage, res: http.ServerResponse) {
  const url = new URL(req.url || '/', 'http://x');
  const now = Date.now();
  if (req.method === 'GET' && url.pathname === '/session')
    return json(
      res,
      200,
      Object.entries(SESSIONS).map(([id, s]) => ({
        id,
        title: s.title,
        time: { created: now - 70 * min, updated: now },
      }))
    );
  if (req.method === 'GET' && url.pathname === '/session/status')
    return json(
      res,
      200,
      Object.fromEntries(
        Object.entries(SESSIONS)
          .filter(([, s]) => s.busy)
          .map(([id]) => [id, { type: 'busy' }])
      )
    );
  if (req.method === 'GET' && url.pathname === '/event') {
    // the brain's event stream: a busy session says so once a minute (harness_loop's beat) —
    // here every 2 s, so the app's last-event clock for it is always fresh
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
    res.write(': hi\n\n');
    streams.add(res);
    req.on('close', () => streams.delete(res));
    return;
  }
  const m = /^\/session\/([^/]+)(\/message|\/abort)?$/.exec(url.pathname);
  const s = m && SESSIONS[m[1]];
  if (m && s && m[2] === '/message' && req.method === 'GET') return json(res, 200, s.msgs(now));
  if (m && s && m[2] === '/abort' && req.method === 'POST') {
    aborts.push({ sid: m[1], at: now });
    return json(res, 200, true);
  }
  if (m && s && !m[2] && req.method === 'GET') return json(res, 200, { id: m[1], title: s.title });
  json(res, 404, {});
}

let beats = 0;
test.beforeAll(async () => {
  server = http.createServer(handler);
  await new Promise<void>((r) => server.listen(FAKE_PORT, '127.0.0.1', () => r()));
  beat = setInterval(() => {
    for (const [id, s] of Object.entries(SESSIONS))
      if (s.busy)
        for (const res of streams) {
          res.write(
            `data: ${JSON.stringify({ type: 'session.status', properties: { sessionID: id, status: { type: 'busy' } } })}\n\n`
          );
          beats++;
        }
  }, 2_000);
  // as on the live hub, the app has been following the brain's events before the owner opens a
  // page: its watchdog (armed by the first API call) is connected and has heard a beat
  const app = `http://127.0.0.1:${Number(process.env.E2E_WEDGE_PORT || 8276)}`;
  await fetch(`${app}/api/session`).catch(() => {});
  const t0 = Date.now();
  while (!(streams.size > 0 && beats > 0) && Date.now() - t0 < 20_000)
    await new Promise((r) => setTimeout(r, 100));
  expect(beats, "the app's watchdog follows the fake brain's events").toBeGreaterThan(0);
});

test.afterAll(async () => {
  clearInterval(beat);
  for (const r of streams) r.end();
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
});

const slug = (title: string) => title.replace(/\s+/g, '-');

/** open the session page and watch it for `ms`: the aborts the app sent the brain for it, and
 *  whether the page told the owner "the run seemed stuck" */
async function watch(page: import('@playwright/test').Page, sid: string, ms: number) {
  const before = aborts.length;
  await page.goto(`/session/${slug(SESSIONS[sid].title)}?id=${sid}`);
  // the page has polled the transcript and read its run state (its first good poll)
  await expect
    .poll(async () => page.evaluate(() => document.readyState), { timeout: 30_000 })
    .toBe('complete');
  const stuck = page.getByText('no reply — the run seemed stuck');
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (aborts.slice(before).some((a) => a.sid === sid)) break;
    await page.waitForTimeout(250);
  }
  return {
    aborted: aborts.slice(before).filter((a) => a.sid === sid).length,
    stuckShown: await stuck.count(),
  };
}

test('19:59 shape: a prompt stacked on an hour-long turn the brain still runs is NOT aborted', async ({
  page,
}) => {
  const r = await watch(page, 'ses_wedgelong', 20_000);
  expect(r, 'the page left the live turn alone').toEqual({ aborted: 0, stuckShown: 0 });
});

test('the brain runs the session but its turn has no step yet: NOT aborted', async ({ page }) => {
  const r = await watch(page, 'ses_wedgegap', 20_000);
  expect(r, 'the page left the live turn alone').toEqual({ aborted: 0, stuckShown: 0 });
});

test('control: nothing runs the session and the prompt was never picked up: the guard still aborts', async ({
  page,
}) => {
  const r = await watch(page, 'ses_wedgedead', 20_000);
  expect(r.aborted, 'the guard un-wedged the dead queue').toBe(1);
  await expect(page.getByText('no reply — the run seemed stuck')).toBeVisible();
});

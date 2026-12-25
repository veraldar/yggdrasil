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
  // 12-15 shape: the root this session lives on is unreachable and the brain serves its last known
  // transcript — which ends in the owner's unanswered prompt (the answer was written while the
  // line was down). Same transcript as the control below; the fake marks it `x-peer-offline`
  ses_offlinedead: {
    title: 'offline copy',
    busy: false,
    msgs: (now) => [
      {
        info: { id: 'msg_lost', role: 'user', time: { created: now - 2 * min }, meta: MAIN_FROM },
        parts: text('never picked up'),
      },
    ],
  },
  // the same, but the line drops AFTER the page armed its busy indicator on the live answer
  ses_offlinemid: {
    title: 'offline mid run',
    busy: false,
    // a prompt the owner just sent (a fresh one arms the page's busy indicator with ~0 s elapsed)
    msgs: (now) => [
      {
        info: { id: 'msg_lost', role: 'user', time: { created: now - 2_000 }, meta: MAIN_FROM },
        parts: text('asked, then the line dropped'),
      },
    ],
  },
  // control for the above: the same fresh prompt, the line never drops — the guard fires ~30 s on
  ses_livemid: {
    title: 'live mid run',
    busy: false,
    msgs: (now) => [
      {
        info: { id: 'msg_lost', role: 'user', time: { created: now - 2_000 }, meta: MAIN_FROM },
        parts: text('asked, never answered'),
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

// duplex 12-23 21:24:59: run 1 had worked for a minute when the owner's 2nd voice turn arrived; run 1
// ended and the 2nd prompt (seconds old) was the newest message in the gap before the brain started
// it. `/__flip/ses_gapnew` is that moment: the brain goes idle, a fresh prompt is the last message.
let gapFlippedAt = 0;
SESSIONS.ses_gapnew = {
  title: 'wedge fresh second turn',
  busy: true,
  msgs: (now) =>
    gapFlippedAt
      ? [
          { info: { id: 'msg_g1', role: 'user', time: { created: now - 90_000 } }, parts: text('first turn') },
          {
            info: { id: 'msg_g1a', role: 'assistant', parentID: 'msg_g1', time: { created: now - 90_000, completed: gapFlippedAt - 1_000 } },
            parts: text('first answer'),
          },
          { info: { id: 'msg_g2', role: 'user', time: { created: gapFlippedAt } }, parts: text('the second turn, spoken meanwhile') },
        ]
      : [
          { info: { id: 'msg_g1', role: 'user', time: { created: now - 90_000 } }, parts: text('first turn') },
          { info: { id: 'msg_g1a', role: 'assistant', parentID: 'msg_g1', time: { created: now - 90_000 } }, parts: text('working…') },
        ],
};

const aborts: { sid: string; at: number }[] = [];
let server: http.Server;
const streams = new Set<http.ServerResponse>();
let beat: NodeJS.Timeout;

function json(res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}

/** sessions whose transcript the fake serves as the brain's last known copy (root unreachable) */
const offline = new Set<string>();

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
  if (url.pathname === '/__flip/ses_gapnew') {
    gapFlippedAt = now;
    SESSIONS.ses_gapnew.busy = false;
    return json(res, 200, true);
  }
  // test control: the line to a session's root goes down / comes back
  const ctl = /^\/__offline\/([^/]+)\/(on|off)$/.exec(url.pathname);
  if (ctl) {
    if (ctl[2] === 'on') offline.add(ctl[1]);
    else offline.delete(ctl[1]);
    return json(res, 200, true);
  }
  const m = /^\/session\/([^/]+)(\/message|\/abort)?$/.exec(url.pathname);
  const s = m && SESSIONS[m[1]];
  if (m && s && m[2] === '/message' && req.method === 'GET')
    return json(res, 200, s.msgs(now), offline.has(m[1]) ? { 'x-peer-offline': '7200000' } : {});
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
  // the guard counts 30 s from when THIS prompt-state was first seen idle (not from the busy start): ~31–33 s
  const r = await watch(page, 'ses_wedgedead', 45_000);
  expect(r.aborted, 'the guard un-wedged the dead queue').toBe(1);
  await expect(page.getByText('no reply — the run seemed stuck')).toBeVisible();
});

// ── the root this session lives on cannot be reached (12-15 06:17–08:17 CET: loki's tunnel down
// two hours, every poll a 500). The brain serves the last known transcript, marked; the page shows
// it with a line saying so and takes NOTHING from it as run state: the control above shows the same
// transcript, unmarked, is aborted after 30 s.

test('offline copy: an unanswered prompt in the last known transcript is NOT aborted, and the page says it is offline', async ({
  page,
}) => {
  offline.add('ses_offlinedead');
  const r = await watch(page, 'ses_offlinedead', 40_000);
  expect(r, 'the wedge guard stayed inert on the stale run state').toEqual({ aborted: 0, stuckShown: 0 });
  await expect(page.getByTestId('peer-offline')).toContainText('root offline — showing last known');
  await expect(page.getByText('never picked up').first(), 'the last known transcript is shown').toBeVisible();
  await expect(page.getByTestId('working-row'), 'a stale copy never reads as a run').toHaveCount(0);
});

test('control: the same fresh prompt on a line that stays up IS aborted by the guard at ~30 s', async ({
  page,
}) => {
  const before = aborts.length;
  await page.goto(`/session/${slug(SESSIONS.ses_livemid.title)}?id=ses_livemid`);
  await expect(page.getByTestId('working-row'), 'armed on the live poll').toBeVisible({ timeout: 15_000 });
  await expect
    .poll(() => aborts.slice(before).filter((a) => a.sid === 'ses_livemid').length, { timeout: 45_000 })
    .toBe(1);
});

test('the line drops after the page armed its busy indicator: the guard stands down, nothing aborts', async ({
  page,
}) => {
  const ctl = (state: 'on' | 'off') => fetch(`http://127.0.0.1:${FAKE_PORT}/__offline/ses_offlinemid/${state}`);
  await ctl('off');
  const before = aborts.length;
  await page.goto(`/session/${slug(SESSIONS.ses_offlinemid.title)}?id=ses_offlinemid`);
  // live answer first: the fresh unanswered prompt arms "working" exactly as in the control
  await expect(page.getByTestId('working-row'), 'armed on the live poll').toBeVisible({ timeout: 15_000 });
  await ctl('on');
  await expect(page.getByTestId('peer-offline')).toBeVisible({ timeout: 15_000 });
  // the control aborts 30 s after arming; wait past that (and past the 15 s fresh-poll window)
  await page.waitForTimeout(40_000);
  expect(aborts.slice(before).filter((a) => a.sid === 'ses_offlinemid'), 'no abort while the copy is served').toHaveLength(0);
  await expect(page.getByText('no reply — the run seemed stuck')).toHaveCount(0);
  // the line is back: the page returns to live answers, banner gone
  await ctl('off');
  await expect(page.getByTestId('peer-offline')).toHaveCount(0, { timeout: 15_000 });
});

test('a 2nd prompt that is only seconds old when run 1 ends is NOT aborted at once; a prompt the runner never takes still is at 30 s', async ({
  page,
}) => {
  const before = aborts.length;
  const mine = () => aborts.slice(before).filter((a) => a.sid === 'ses_gapnew');
  await page.goto(`/session/${slug(SESSIONS.ses_gapnew.title)}?id=ses_gapnew`);
  await expect(page.getByTestId('working-row'), 'armed on run 1 (busy for 90 s already)').toBeVisible({ timeout: 15_000 });
  await fetch(`http://127.0.0.1:${FAKE_PORT}/__flip/ses_gapnew`);
  const flipped = Date.now();
  // the old guard counted from the first send: it aborted within a poll or two of the flip
  await page.waitForTimeout(20_000);
  expect(mine(), 'a seconds-old prompt is not a wedge').toHaveLength(0);
  // …and a prompt nobody picks up is still un-wedged once ITS state has stood 30 s
  await expect.poll(() => mine().length, { timeout: 30_000 }).toBe(1);
  const after = (mine()[0].at - flipped) / 1000;
  expect(after, `the abort came ${after.toFixed(1)} s after the prompt appeared`).toBeGreaterThanOrEqual(29);
});

import { expect, test, type Page } from '@playwright/test';
import {
  type Brain,
  privateLiveKit,
  serveApp,
  standInAgent,
  standInBrain,
  touchTap,
} from './fixtures/visibility-rig';

/**
 * HANDS-FREE VISIBILITY (owner 11-30 15:26–15:40Z, MAIN hands-free): what no sim drove before —
 * the page IN hands-free (a real LiveKit room, a live mic track, the level meter running), on a
 * transcript longer than its 60-message window, with turns the page never sent. Each scenario was
 * red on release 20261130-1232-ab554c44:
 *   HF-2  a hands-free "over" (the voice agent posts the words straight to the brain) never armed
 *         "working…": the arrival test was `fresh.length > seen`, and a capped window never grows
 *   HF-5  replies landing while hands-free is on render EMPTY: the mic meter set page state every
 *         animation frame (checked directly: transcript re-renders per second), so React never
 *         committed Streamdown's transition (and the symptom, CPU throttled to the phone's ~4–5 fps)
 *   HF-6  two replies landing together: only the newest was spoken, the older one never (L16:
 *         every answer is spoken while hands-free is on)
 *   HF-7  …but a long backlog is capped (MAIN 11-30): 8 waiting → the 5 most recent, oldest first,
 *         then "3 older replies skipped — say 'catch up' to hear all"; "catch up" reads those 3
 *   HF-8  "stop" (the agent's voice command) ends the backlog: nothing more is said, nothing to catch up
 * Needs the private LiveKit of sim/acceptance/visibility-e2e.sh (SV_LK_*); without it: skipped.
 * The voice agent is a silent stand-in participant; TTS is answered here (silent PCM) and recorded.
 */
const LK = privateLiveKit();
test.skip(!LK, 'needs the private LiveKit (SV_LK_URL/KEY/SECRET — sim/acceptance/visibility-e2e.sh)');
test.describe.configure({ mode: 'default' }); // every scenario runs: a red one never hides the next
test.use({
  viewport: { width: 360, height: 780 },
  isMobile: true,
  hasTouch: true,
  serviceWorkers: 'block',
  permissions: ['microphone'],
  launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] },
});

let brain: Brain;
let app: Awaited<ReturnType<typeof serveApp>>;
let agent: Awaited<ReturnType<typeof standInAgent>> | null = null;

test.beforeAll(async ({ browser }) => {
  brain = await standInBrain(90);
  app = await serveApp(brain.url, LK!.appEnv);
  agent = await standInAgent(browser, LK!, 'main');
});
test.afterAll(async () => {
  await agent?.close();
  app?.close();
  brain?.close();
});

/** every TTS request the deck makes: its text, answered with 0.4 s of silence (int16 LE, 24 kHz) */
async function recordSpeech(page: Page) {
  const said: string[] = [];
  await page.route('**/api/tts/stream', async (route) => {
    try {
      said.push(String(JSON.parse(route.request().postData() || '{}').text || ''));
    } catch {
      said.push('?');
    }
    await route.fulfill({
      status: 200,
      headers: { 'content-type': 'application/octet-stream', 'x-sample-rate': '24000' },
      body: Buffer.alloc(24_000 * 2 * 0.4),
    });
  });
  return said;
}

/** open MAIN, let the room settle, one tap: hands-free on, the mic track live */
async function enterHandsFree(page: Page) {
  const token = page.waitForResponse('**/api/token');
  await page.goto(`${app.base}/session/main`);
  const newest = brain.state.msgs[brain.state.msgs.length - 1];
  await expect(page.locator(`[data-mid="${newest.info.id}"]`)).toBeVisible({ timeout: 20_000 });
  const mic = page.getByRole('button', { name: 'push to talk' });
  await token;
  await expect(mic).not.toHaveClass(/opacity-50/, { timeout: 30_000 });
  await page.waitForTimeout(800);
  await touchTap(page, mic);
  await expect(page.getByTestId('free-phase')).toBeVisible({ timeout: 10_000 });
  // the meter only runs once the mic track is published (useMicLevels polls for it)
  await page.waitForTimeout(2_500);
}

test('HF-2: a hands-free "over" on a long session shows "working…"', async ({ page }) => {
  await recordSpeech(page);
  await enterHandsFree(page);
  const working = page.getByText(/working…/);
  await expect(working).toHaveCount(0);
  // the voice agent committed the owner's words; the brain has not started the run yet
  brain.voiceTurn('HF-2 please check the lab leads over');
  await expect(working, 'the poll must arm "working…" for a turn it did not send').toBeVisible({ timeout: 10_000 });
  brain.reply('HF-2 reply: the lab leads are fine');
  await expect(working).toHaveCount(0, { timeout: 15_000 });
});

test('HF-5: hands-free never re-renders the transcript every frame; a reply that lands renders its text', async ({ page }) => {
  await recordSpeech(page);
  await enterHandsFree(page);
  // the CAUSE, deterministic: a transcript row re-rendered = React gave its root element a new
  // props object. While hands-free just listens, only the 2.5 s poll may do that — the 11-30 meter
  // did it every animation frame (60/s), which is what starved Streamdown's transition.
  const rerenders = await page.evaluate(async () => {
    const row = document.querySelector('[data-mid]') as HTMLElement;
    const key = Object.keys(row).find((k) => k.startsWith('__reactProps$'))!;
    const bag = row as unknown as Record<string, unknown>;
    let last = bag[key];
    let n = 0;
    const t0 = performance.now();
    await new Promise<void>((done) => {
      const f = () => {
        if (bag[key] !== last) {
          n++;
          last = bag[key];
        }
        if (performance.now() - t0 < 3_000) requestAnimationFrame(f);
        else done();
      };
      requestAnimationFrame(f);
    });
    return n;
  });
  expect(rerenders, 'transcript re-renders in 3 s of hands-free listening (a poll is ≤ 2)').toBeLessThanOrEqual(6);
  // the SYMPTOM, as the owner saw it: CPU throttled to the phone's ~4–5 frames/s on a MAIN-sized
  // transcript, a reply lands — its body must show (red only some of the time on the old build:
  // the cause check above is the one that always catches it)
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: Number(process.env.SV_CPU || 6) });
  try {
    await page.waitForTimeout(2_000);
    const id = brain.reply('HF-5 BODY: the handoff doc is ready, open it from here.');
    await expect(
      page.locator(`[data-mid="${id}"]`),
      'the body text must render while the mic meter runs'
    ).toContainText('HF-5 BODY', { timeout: 15_000 });
  } finally {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 }).catch(() => {});
    await cdp.detach().catch(() => {});
  }
});

test('HF-6: two replies landing together are BOTH spoken, oldest first', async ({ page }) => {
  const said = await recordSpeech(page);
  await enterHandsFree(page);
  const before = said.length;
  // two finished replies between two polls (15:36:47 + 15:38:18 on 11-30: only the newest spoke)
  brain.reply('HF-6 first reply A: the labs moved to debian-box.');
  brain.reply('HF-6 second reply B: the handoff doc is ready.');
  await expect
    .poll(() => said.slice(before).filter((t) => t.includes('HF-6')).length, {
      timeout: 25_000,
      message: 'both replies spoken',
    })
    .toBe(2);
  const order = said.slice(before).filter((t) => t.includes('HF-6'));
  expect(order[0]).toContain('first reply A');
  expect(order[1]).toContain('second reply B');
});

test('HF-7: a backlog of 8 → the 5 most recent (oldest first) + the count line; "catch up" reads the 3 older', async ({ page }) => {
  const said = await recordSpeech(page);
  await enterHandsFree(page);
  const before = said.length;
  for (let i = 1; i <= 8; i++) brain.reply(`HF-7 reply ${i} of 8.`);
  const mine = () => said.slice(before).filter((t) => t.includes('HF-7') || t.includes('older repl'));
  await expect.poll(() => mine().length, { timeout: 45_000, message: '5 replies + the count line' }).toBe(6);
  await page.waitForTimeout(2_500); // …and nothing more until asked
  const first = mine();
  expect(first).toHaveLength(6);
  expect(first.slice(0, 5).map((t) => t.match(/reply (\d) of 8/)?.[1])).toEqual(['4', '5', '6', '7', '8']);
  expect(first[5]).toContain("3 older replies skipped — say 'catch up' to hear all");
  await agent!.command('catchup');
  await expect.poll(() => mine().length, { timeout: 30_000, message: '"catch up" reads the 3 older' }).toBe(9);
  expect(mine().slice(6).map((t) => t.match(/reply (\d) of 8/)?.[1])).toEqual(['1', '2', '3']);
});

test('HF-8: "stop" during a backlog ends it — nothing more said, nothing left to catch up', async ({ page }) => {
  const said = await recordSpeech(page);
  await enterHandsFree(page);
  const before = said.length;
  for (let i = 1; i <= 8; i++) brain.reply(`HF-8 reply ${i} of 8.`);
  const mine = () => said.slice(before).filter((t) => t.includes('HF-8') || t.includes('older repl'));
  await expect.poll(() => mine().length, { timeout: 30_000 }).toBeGreaterThanOrEqual(1);
  await agent!.command('stop');
  const atStop = mine().length;
  await page.waitForTimeout(4_000);
  expect(mine().length, 'nothing more after "stop" (one in flight may finish)').toBeLessThanOrEqual(atStop + 1);
  const settled = mine().length;
  await agent!.command('catchup');
  await page.waitForTimeout(4_000);
  expect(mine().length, '"catch up" after "stop" has nothing to read').toBe(settled);
});

/** Android Chrome's rule, as the phone showed it (live 12-07 18:51:52, mic permission "granted"):
 *  a page that is not on screen gets NotAllowedError from getUserMedia. The page's visibility is
 *  the test's to flip (window.__setVis); every getUserMedia records the visibility it was asked in. */
async function offScreenRule(page: Page, start: 'visible' | 'hidden') {
  await page.addInitScript((start) => {
    const w = window as unknown as {
      __vis: string;
      __setVis: (v: string) => void;
      __gum: string[];
    };
    w.__vis = start;
    w.__gum = [];
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => w.__vis });
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      get: () => w.__vis !== 'visible',
    });
    w.__setVis = (v) => {
      w.__vis = v;
      document.dispatchEvent(new Event('visibilitychange'));
    };
    const md = navigator.mediaDevices;
    const real = md.getUserMedia.bind(md);
    md.getUserMedia = (c) => {
      w.__gum.push(w.__vis);
      if (w.__vis !== 'visible')
        return Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));
      return real(c);
    };
  }, start);
  // the refresh: hands-free was on when the page reloaded (seeded once, before the page reads it)
  await page.addInitScript(() => {
    if (sessionStorage.getItem('hf9-seeded')) return;
    localStorage.setItem('oz-mode', 'free');
    sessionStorage.setItem('hf9-seeded', '1');
  });
}

test('HF-9: refresh with hands-free on, the window off screen until voice is ready → hands-free is back on screen, no tap', async ({
  page,
}) => {
  // live 12-07 18:51: the owner refreshed, switched to the other window while voice connected
  // (~5 s); the restore asked for the mic off screen → "hands-free needs one tap after a refresh",
  // and oz-mode was rewritten to "text", so the next refresh did not even try
  await recordSpeech(page);
  await offScreenRule(page, 'hidden');
  const token = page.waitForResponse('**/api/token');
  await page.goto(`${app.base}/session/main`);
  await token;
  const mic = page.getByRole('button', { name: 'push to talk' });
  await expect(mic, 'voice ready while the window is off screen').not.toHaveClass(/opacity-50/, {
    timeout: 30_000,
  });
  await page.waitForTimeout(3_000); // the old restore failed within ~0.3 s of ready
  await expect(page.getByText('hands-free needs one tap after a refresh')).toHaveCount(0);
  expect(
    await page.evaluate(() => localStorage.getItem('oz-mode')),
    'hands-free stays the stored mode'
  ).toBe('free');
  // the owner comes back to this window: hands-free on, the mic asked for on screen, no tap
  await page.evaluate(() =>
    (window as unknown as { __setVis: (v: string) => void }).__setVis('visible')
  );
  await expect(page.getByTestId('free-phase'), 'hands-free back without a tap').toBeVisible({
    timeout: 10_000,
  });
  await expect
    .poll(
      () =>
        page.evaluate(() => (window as unknown as { __gum: string[] }).__gum.includes('visible')),
      {
        timeout: 15_000,
        message: 'the mic is asked for once the window is on screen',
      }
    )
    .toBe(true);
  await expect(page.getByText('hands-free needs one tap after a refresh')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('oz-mode'))).toBe('free');
});

test('HF-9b: the window goes off screen while the restore asks for the mic → it asks again on screen', async ({
  page,
}) => {
  await recordSpeech(page);
  await offScreenRule(page, 'visible');
  // the owner switches away at the very moment the mic is asked for: that one call is refused
  await page.addInitScript(() => {
    const w = window as unknown as { __vis: string; __setVis: (v: string) => void };
    const md = navigator.mediaDevices;
    const ask = md.getUserMedia.bind(md);
    let once = true;
    md.getUserMedia = (c) => {
      if (once) {
        once = false;
        w.__setVis('hidden');
      }
      return ask(c);
    };
  });
  const token = page.waitForResponse('**/api/token');
  await page.goto(`${app.base}/session/main`);
  await token;
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __gum: string[] }).__gum.length), {
      timeout: 30_000,
      message: 'the restore asked for the mic',
    })
    .toBeGreaterThan(0);
  await page.waitForTimeout(1_500);
  await expect(page.getByText('hands-free needs one tap after a refresh')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('oz-mode'))).toBe('free');
  await page.evaluate(() =>
    (window as unknown as { __setVis: (v: string) => void }).__setVis('visible')
  );
  await expect(page.getByTestId('free-phase'), 'hands-free back without a tap').toBeVisible({
    timeout: 10_000,
  });
  await expect
    .poll(
      () =>
        page.evaluate(() => (window as unknown as { __gum: string[] }).__gum.includes('visible')),
      {
        timeout: 15_000,
      }
    )
    .toBe(true);
});

test('HF-9c: a real refusal on screen still falls back to the keyboard and says so', async ({
  page,
}) => {
  await recordSpeech(page);
  await offScreenRule(page, 'visible');
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () =>
      Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));
  });
  await page.goto(`${app.base}/session/main`);
  await expect(page.getByText('hands-free needs one tap after a refresh')).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByTestId('free-phase')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('oz-mode')), 'a refusal is sticky').toBe(
    'text'
  );
});

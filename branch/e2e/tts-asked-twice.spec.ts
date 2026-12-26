import { type Page, expect, test } from '@playwright/test';
import { type Ask, pairedPhone, pinnedBox, speechDoor } from './fixtures/pinned-box';
import { type Brain, privateLiveKit, serveApp, standInAgent, standInBrain, touchTap } from './fixtures/visibility-rig';

/** ONE SPEECH, ASKED ONCE (owner, 12-25 16:36: "synthesizing…" and never a sound). The reply's first
 *  audio took 3.9 s; the service worker gave the pinned channel 4 s, dropped the answer that was
 *  arriving and asked again over the trunk's TLS; the route made the speech a second time, after the
 *  first. A first byte near 4 s is normal (p50 4.3 s that week).
 *
 *  A real browser, the app's real worker (public/sw.js), carrier (lib/pinned.ts), deck and route; the
 *  wire and the speech server are stand-ins on loopback (e2e/fixtures/pinned-box.ts).
 *  A/B: SV_APP=<a built app dir of another commit> npx playwright test --config=playwright.tts-twice.config.ts
 *  The (hf-…) arms are the session page IN hands-free, whose own watch on a deck that makes no sound sits on
 *  top of the deck's: they need a private LiveKit (sim/acceptance/tts-twice-e2e.sh); without it: skipped. */

const TTS = '/api/tts/stream';
const LK = privateLiveKit();
let brain: Brain;
let app: Awaited<ReturnType<typeof serveApp>>;
let door: Awaited<ReturnType<typeof speechDoor>>;
let box: Awaited<ReturnType<typeof pinnedBox>>;

test.beforeEach(async () => {
  brain = await standInBrain(6);
  door = await speechDoor();
  app = await serveApp(brain.url, { SPEACHES_URL: door.url, BIFROST_OBS: 'off', ...LK?.appEnv });
  box = await pinnedBox(app.base);
});
test.afterEach(async ({ page }, info) => {
  if (info.status !== info.expectedStatus) {
    // what happened, in order: the asks on both roads, the generations, the phone's own lines
    const t = (n: number) => (n ? new Date(n).toISOString().slice(14, 23) : '-');
    for (const a of box.asks.filter((x) => x.path.startsWith(TTS))) console.log(`ask ${t(a.at)} ${a.via} ${a.method}`);
    for (const g of door.gens) console.log(`gen ${t(g.at)} first ${t(g.firstAt)} end ${t(g.endedAt)} ${g.end || 'running'} "${g.text.slice(0, 30)}"`);
    const dump = await page.evaluate(() => (window as unknown as { ozDiagDump: () => string }).ozDiagDump()).catch(() => '');
    console.log(dump.split('\n').filter((l) => /tts|speech|pin|sw\]|play/i.test(l)).slice(-25).join('\n'));
  }
  box?.close();
  app?.close();
  door?.close();
  brain?.close();
});

type W = { __heard: number[]; __ozSpeak?: (t: string) => void; __ozVoiceCommand?: (c: string) => boolean };
/** the times the speech itself was asked for (a give-up is a DELETE on the same path) */
const asks = () => box.of(TTS).filter((a) => a.method === 'POST');
const heard = (page: Page) => page.evaluate(() => (window as unknown as W).__heard.length);
const via = (asks: Ask[]) => asks.map((a) => a.via);
const ends = () => door.gens.map((g) => g.end || 'running');

/** the page, its worker in charge and its channel pinned */
async function phone(page: Page): Promise<string[]> {
  const lines: string[] = [];
  page.on('console', (m) => lines.push(m.text()));
  await pairedPhone(page);
  await page.goto(`${box.origin}/session/main`);
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          if (!navigator.serviceWorker?.controller) return 'no worker';
          if (!(window as unknown as W).__ozSpeak) return 'no deck';
          return (await fetch('/api/build')).headers.get('x-bifrost-via');
        }),
      { timeout: 30_000 }
    )
    .toBe('pinned');
  // the page stops the deck once while its (voice-test) room loads: speak after that
  await expect.poll(() => box.asks.some((x) => /voice-test\/messages/.test(x.path)), { timeout: 20_000 }).toBe(true);
  await page.waitForTimeout(1_500);
  return lines;
}
/** say it; returns when it was asked */
async function speak(page: Page, text: string): Promise<number> {
  const t0 = Date.now();
  await page.evaluate((t) => (window as unknown as W).__ozSpeak!(t), text);
  await expect.poll(() => door.gens.length + asks().length, { timeout: 25_000 }).toBeGreaterThan(0);
  return t0;
}
const swLines = (page: Page) =>
  page.evaluate(() => (window as unknown as { ozDiagDump: () => string }).ozDiagDump().split('\n').filter((l) => /\[sw\].*speech/.test(l)));

test('(a) the first sound takes 5 s on a living channel: asked once, made once, heard', async ({ page }) => {
  await phone(page);
  door.firstByteMs = 5_000;
  await speak(page, 'The first sound of this reply takes five seconds to make.');
  await expect.poll(() => heard(page), { timeout: 18_000 }).toBeGreaterThan(0);
  expect(via(asks())).toEqual(['pinned']);
  expect(ends()).toEqual(['done']);
  expect(await swLines(page)).toEqual([]);
});

test('(b1) the channel goes silent during the wait: the speech takes the edge, one generation wins', async ({ page }) => {
  await phone(page);
  door.firstByteMs = 8_000; // still being made when the loss is found
  const t0 = await speak(page, 'The channel dies while this reply is being made.');
  await page.waitForTimeout(1_000);
  box.stall();
  await expect.poll(() => heard(page), { timeout: 19_000 }).toBeGreaterThan(0);
  const sent = asks();
  expect(via(sent)).toEqual(['pinned', 'edge']);
  expect(sent[1].at - t0, 'the edge is asked quickly').toBeLessThan(7_500);
  await expect.poll(ends).toEqual(['aborted', 'done']);
  expect(door.gens[1].at - sent[1].at, 'the second copy does not wait for the first').toBeLessThan(700);
  const l = await swLines(page);
  expect(l).toHaveLength(1);
  expect(l[0]).toMatch(/speech .*edge.* \d+ ms/);
});

test('(b2) the channel closes during the wait: the edge at once, never a 503 and silence', async ({ page }) => {
  const lines = await phone(page);
  door.firstByteMs = 3_000;
  await speak(page, 'The channel closes while this reply is being made.');
  await page.waitForTimeout(1_000);
  box.box.offers = false; // and it does not come back
  const cutAt = Date.now();
  box.cut();
  await expect.poll(() => heard(page), { timeout: 15_000 }).toBeGreaterThan(0);
  const sent = asks();
  expect(via(sent)).toEqual(['pinned', 'edge']);
  expect(sent[1].at - cutAt).toBeLessThan(1_000);
  await expect.poll(ends).toEqual(['aborted', 'done']);
  expect(lines.filter((l) => /tts stream failed/.test(l))).toEqual([]);
});

test('(b3) the channel is already lost when the speech is asked: the edge, at once', async ({ page }) => {
  await phone(page);
  box.box.offers = false;
  box.cut();
  await page.waitForTimeout(1_000);
  const t0 = await speak(page, 'The channel was lost before this reply was asked for.');
  await expect.poll(() => heard(page), { timeout: 15_000 }).toBeGreaterThan(0);
  const sent = asks();
  expect(via(sent)).toEqual(['edge']);
  expect(sent[0].at - t0).toBeLessThan(1_500);
  expect(ends()).toEqual(['done']);
});

test('(b4) an answer whose head came and whose sound never did (the channel closed between): the edge', async ({ page }) => {
  await phone(page);
  door.headFirst = true;
  door.firstByteMs = 3_000;
  await speak(page, 'The head of this answer came and then the channel closed.');
  await page.waitForTimeout(1_500);
  box.cut();
  await expect.poll(() => heard(page), { timeout: 15_000 }).toBeGreaterThan(0);
  expect(via(asks())).toEqual(['pinned', 'edge']);
  await expect.poll(ends).toEqual(['aborted', 'done']);
});

test('(b6) the head came, then the channel went silent before the first sound: the edge', async ({ page }) => {
  await phone(page);
  door.headFirst = true;
  door.firstByteMs = 7_000;
  const t0 = await speak(page, 'The head of this answer came and then the radio died.');
  await page.waitForTimeout(1_000);
  box.stall();
  await expect.poll(() => via(asks()), { timeout: 10_000 }).toEqual(['pinned', 'edge']);
  expect(asks()[1].at - t0).toBeLessThan(7_500);
  await expect.poll(() => heard(page), { timeout: 14_000 }).toBeGreaterThan(0);
  await expect.poll(ends).toEqual(['aborted', 'done']);
});

test('(b5) a carrier page that says nothing (frozen, or an older build): the 4 s rule, one generation wins', async ({ page }) => {
  // registered before the app's own listener: the ask reaches the page and dies there
  await page.addInitScript(() => {
    navigator.serviceWorker?.addEventListener('message', (e) => {
      if (e.data?.bifrostTunnel?.url === '/api/tts/stream') e.stopImmediatePropagation();
    });
  });
  await phone(page);
  const t0 = await speak(page, 'The page that should carry this one is frozen.');
  await expect.poll(() => heard(page), { timeout: 15_000 }).toBeGreaterThan(0);
  const sent = asks();
  expect(via(sent)).toEqual(['edge']);
  expect(sent[0].at - t0).toBeGreaterThan(3_500);
  expect(sent[0].at - t0).toBeLessThan(5_500);
});

test('(d1) stop during the wait: the pinned copy is cancelled to the end, the next reply starts normally', async ({ page }) => {
  await phone(page);
  door.firstByteMs = 8_000;
  await speak(page, 'This reply is stopped before it makes a sound.');
  await expect.poll(() => door.gens.length).toBe(1);
  await page.waitForTimeout(1_500);
  const stopAt = Date.now();
  await page.evaluate(() => (window as unknown as W).__ozVoiceCommand!('stop'));
  await expect.poll(ends, { timeout: 2_000 }).toEqual(['aborted']);
  expect(door.gens[0].endedAt - stopAt).toBeLessThan(1_000);
  door.firstByteMs = 300;
  const t1 = Date.now();
  await speak(page, 'The next reply starts as usual.');
  await expect.poll(() => heard(page), { timeout: 10_000 }).toBeGreaterThan(0);
  expect(door.gens[1].at - t1).toBeLessThan(1_000);
  await expect.poll(ends).toEqual(['aborted', 'done']);
  await page.waitForTimeout(3_000); // past the old 4 s: nobody asks for the stopped one again
  expect(via(asks())).toEqual(['pinned', 'pinned']);
});

test('(d2) stop after the switch: both copies are cancelled, the slot is free', async ({ page }) => {
  await phone(page);
  door.firstByteMs = 9_000;
  await speak(page, 'This reply is stopped after it changed its road.');
  await page.waitForTimeout(500);
  box.stall();
  await expect.poll(() => via(asks()), { timeout: 12_000 }).toEqual(['pinned', 'edge']);
  await expect.poll(() => door.gens.length, { timeout: 3_000 }).toBe(2);
  await page.evaluate(() => (window as unknown as W).__ozVoiceCommand!('stop'));
  await expect.poll(ends, { timeout: 2_000 }).toEqual(['aborted', 'aborted']);
  door.firstByteMs = 300;
  const t1 = Date.now();
  await speak(page, 'The next reply starts as usual.');
  await expect.poll(() => heard(page), { timeout: 10_000 }).toBeGreaterThan(0);
  expect(door.gens[2].at - t1).toBeLessThan(1_500);
  expect(door.gens[2].end).not.toBe('reset');
});

test('(e) every other route keeps the 4 s rule, reads and writes', async ({ page }) => {
  await phone(page);
  box.box.hold = (p) => (/slow=1/.test(p) ? 6_000 : 0);
  const r = await page.evaluate(async () => {
    const one = async (url: string, init?: RequestInit) => {
      const t0 = performance.now();
      const a = await fetch(url, init);
      return { via: a.headers.get('x-bifrost-via') || 'edge', status: a.status, ms: Math.round(performance.now() - t0) };
    };
    return Promise.all([
      one('/api/build?slow=1'),
      one('/api/diag?slow=1', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{"client":"t","events":[]}' }),
    ]);
  });
  for (const x of r) {
    expect(x.via).toBe('edge');
    expect(x.status).toBe(200);
    expect(x.ms).toBeGreaterThan(3_800);
    expect(x.ms).toBeLessThan(5_500);
  }
  const post = box.asks.filter((a) => a.path === '/api/diag?slow=1');
  expect(post.map((a) => a.via)).toEqual(['pinned', 'edge']);
  const id = (h: string) => /x-bifrost-idem"?: ?"?([a-z0-9]+)/i.exec(h)?.[1];
  expect(id(post[0].head)).toBeTruthy();
  expect(id(post[0].head)).toBe(id(post[1].head));
});

// ---- the speech server under load (12-25 16:43: its first sentence took 9.7 to 18.9 s) ------------
for (const [arm, sec] of [
  ['s13', 13],
  ['s25', 25],
] as const)
  test(`(${arm}) a living channel, the first sound after ${sec} s: one generation, heard`, async ({ page }) => {
    await phone(page);
    door.firstByteMs = sec * 1_000;
    await speak(page, 'The speech server is busy and this one takes its time.');
    await expect.poll(() => heard(page), { timeout: (sec + 10) * 1_000 }).toBeGreaterThan(0);
    expect(via(asks())).toEqual(['pinned']);
    expect(ends()).toEqual(['done']);
  });

test('(g) tap, stop before the first sound, tap the same again: the second does not queue behind the first', async ({ page }) => {
  await phone(page);
  door.firstByteMs = 15_000;
  const text = 'The same reply, tapped twice.';
  await speak(page, text);
  await expect.poll(() => door.gens.length).toBe(1);
  await page.waitForTimeout(1_000);
  door.firstByteMs = 300;
  const at = Date.now();
  await page.evaluate((t) => {
    (window as unknown as W).__ozVoiceCommand!('stop');
    (window as unknown as W).__ozSpeak!(t);
  }, text);
  await expect.poll(() => heard(page), { timeout: 8_000 }).toBeGreaterThan(0);
  await expect.poll(ends).toEqual(['aborted', 'done']);
  expect(door.gens[0].endedAt - at).toBeLessThan(1_000);
  expect(door.gens[1].at - at).toBeLessThan(1_000);
});

for (const [arm, what] of [
  ['h1', 'answers an error'],
  ['h2', 'is not there'],
] as const)
  test(`(${arm}) the speech server ${what}: the phone says so within 2 s`, async ({ page }) => {
    await phone(page);
    if (arm === 'h1') door.fail = true;
    else door.close();
    const t0 = Date.now();
    await page.evaluate(() => (window as unknown as W).__ozSpeak!('Nobody can say this one.'));
    await expect(page.getByTestId('tts-failed')).toBeVisible({ timeout: 10_000 });
    expect(Date.now() - t0).toBeLessThan(2_000);
  });

test('(p) a reply that was heard, or stopped, says nothing about the channel: the next one is pinned again', async ({ page }) => {
  await phone(page);
  door.secs = 1;
  await speak(page, 'This one is heard to its end.');
  await expect.poll(ends, { timeout: 10_000 }).toEqual(['done']);
  await page.waitForTimeout(5_000);
  door.firstByteMs = 8_000;
  await page.evaluate(() => (window as unknown as W).__ozSpeak!('This one is stopped while it is made.'));
  await expect.poll(() => door.gens.length).toBe(2);
  await page.waitForTimeout(1_200);
  await page.evaluate(() => (window as unknown as W).__ozVoiceCommand!('stop'));
  await page.waitForTimeout(5_000);
  door.firstByteMs = 300;
  await page.evaluate(() => (window as unknown as W).__ozSpeak!('And this one goes over the same channel.'));
  await expect.poll(ends, { timeout: 5_000 }).toEqual(['done', 'aborted', 'done']);
  expect(via(asks())).toEqual(['pinned', 'pinned', 'pinned']);
  expect(await swLines(page)).toEqual([]);
});

test('(v) a worn look\'s voice and speed reach the speech server on the pinned copy and on the edge copy', async ({ page }) => {
  // no skin pack in this rig: the two fields join the page's request where a worn look puts them
  // (that the page's own code passes them on: lib/voice-tts.test.mjs)
  await page.addInitScript(() => {
    const real = window.fetch;
    window.fetch = (u, o) =>
      u === '/api/tts/stream' && o?.method === 'POST'
        ? real(u, { ...o, body: JSON.stringify({ ...JSON.parse(o.body as string), voice: 'am_onyx', speed: 0.95 }) })
        : real(u, o);
  });
  await phone(page);
  door.firstByteMs = 8_000;
  await speak(page, 'A look with its own voice says this one.');
  await page.waitForTimeout(1_000);
  box.stall();
  await expect.poll(() => heard(page), { timeout: 19_000 }).toBeGreaterThan(0);
  expect(via(asks())).toEqual(['pinned', 'edge']);
  expect(door.gens.map((g) => [g.voice, g.speed])).toEqual([['am_onyx', 0.95], ['am_onyx', 0.95]]);
});

test('(w) the root that speaks reaches the route on the pinned copy and on the edge copy: thor in his voice, a root with none in home\'s', async ({ page }) => {
  // the root joins the page's request where the page of a session on thor puts it (that it does: sim/voice-per-root)
  const root = (id: string, voice: object) => ({ id, name: id, voice, voice_rev: 1 });
  brain.state.root = { name: 'omarchy', voice: { en: 'am_michael' }, roots: [root('thor', { en: 'bf_emma' }), root('loki', {})] };
  await page.addInitScript(() => {
    const real = window.fetch;
    window.fetch = (u, o) =>
      u === '/api/tts/stream' && o?.method === 'POST'
        ? real(u, { ...o, body: JSON.stringify({ ...JSON.parse(o.body as string), root: (window as unknown as { __root: string }).__root }) })
        : real(u, o);
  });
  await phone(page);
  await page.evaluate(() => ((window as unknown as { __root: string }).__root = 'loki'));
  await speak(page, 'Loki has picked no voice.');
  await expect.poll(() => heard(page), { timeout: 19_000 }).toBeGreaterThan(0);
  await page.evaluate(() => ((window as unknown as { __root: string }).__root = 'thor'));
  door.firstByteMs = 8_000;
  await speak(page, 'Thor says this one himself.');
  await expect.poll(() => door.gens.length, { timeout: 10_000 }).toBe(2);
  await page.waitForTimeout(1_000);
  box.stall();
  const before = await heard(page);
  await expect.poll(() => heard(page), { timeout: 19_000 }).toBeGreaterThan(before);
  expect(via(asks())).toEqual(['pinned', 'pinned', 'edge']);
  expect(door.gens.map((g) => g.voice)).toEqual(['am_michael', 'bf_emma', 'bf_emma']);
});

test.describe('hands-free', () => {
  test.skip(!LK, 'needs the private LiveKit (SV_LK_URL/KEY/SECRET — sim/acceptance/tts-twice-e2e.sh)');
  test.use({ hasTouch: true, permissions: ['microphone'] });
  let agent: Awaited<ReturnType<typeof standInAgent>> | null = null;
  test.beforeEach(async ({ browser }) => {
    agent = await standInAgent(browser, LK!, 'main');
  });
  test.afterEach(async () => {
    await agent?.close();
  });

  const cycle = (page: Page) => page.getByTestId('free-phase').getAttribute('data-cycle');
  const stuck = (page: Page) =>
    page.evaluate(() => (window as unknown as { ozDiagDump: () => string }).ozDiagDump().split('\n').filter((l) => /deck stuck in/.test(l)));

  /** MAIN over the pinned channel, one tap: hands-free on, listening */
  async function handsFree(page: Page) {
    // Chromium's fake mic beeps all the time: to the quiet gate that is him talking on (it would wait its 15 s cap)
    await page.addInitScript(() => ((window as unknown as { __ozQuietIgnoreMic?: boolean }).__ozQuietIgnoreMic = true));
    await pairedPhone(page, { room: true });
    const token = page.waitForResponse('**/api/token');
    await page.goto(`${box.origin}/session/main`);
    await expect
      .poll(() => page.evaluate(async () => (navigator.serviceWorker?.controller ? (await fetch('/api/build')).headers.get('x-bifrost-via') : 'no worker')), {
        timeout: 30_000,
      })
      .toBe('pinned');
    await token;
    const mic = page.getByRole('button', { name: 'push to talk' });
    await expect(mic).not.toHaveClass(/opacity-50/, { timeout: 30_000 });
    await page.waitForTimeout(800);
    await touchTap(page, mic);
    await expect(page.getByTestId('free-phase')).toBeVisible({ timeout: 10_000 });
    await expect.poll(() => cycle(page), { timeout: 10_000 }).toBe('listening');
    await page.waitForTimeout(1_500);
  }

  for (const sec of [13, 25])
    test(`(hf-${sec}) the first sound after ${sec} s: made once, heard, and the mic comes back after it`, async ({ page }) => {
      await handsFree(page);
      door.firstByteMs = sec * 1_000;
      brain.voiceTurn('is the lab awake over');
      brain.reply('The lab is awake, and the speech server is busy.');
      await expect.poll(() => door.gens.length, { timeout: 20_000 }).toBe(1);
      expect(await cycle(page)).toBe('processing');
      await expect.poll(() => heard(page), { timeout: (sec + 10) * 1_000 }).toBeGreaterThan(0);
      expect(via(asks())).toEqual(['pinned']);
      expect(ends()).toEqual(['done']);
      expect(await stuck(page)).toEqual([]);
      await expect.poll(() => cycle(page), { timeout: 20_000 }).toBe('listening');
    });

  test('(hf-never) no sound at all: the phone says so at the limit and the mic comes back, once', async ({ page }) => {
    await handsFree(page);
    door.firstByteMs = 80_000;
    brain.voiceTurn('is the lab awake over');
    brain.reply('Nobody will ever hear this one.');
    await expect.poll(() => door.gens.length, { timeout: 20_000 }).toBe(1);
    const t0 = Date.now();
    await expect(page.getByTestId('tts-failed')).toBeVisible({ timeout: 50_000 });
    expect(Date.now() - t0).toBeGreaterThan(40_000);
    await expect.poll(() => cycle(page), { timeout: 3_000 }).toBe('listening');
    await expect.poll(ends).toEqual(['aborted']);
  });
});

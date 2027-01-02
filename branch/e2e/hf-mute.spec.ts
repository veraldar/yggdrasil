import { expect, test, type Page } from '@playwright/test';
import { type Brain, privateLiveKit, serveApp, standInAgent, standInBrain, touchTap } from './fixtures/visibility-rig';

/**
 * THE MIC OF HANDS-FREE. The page IN hands-free on a private LiveKit, a stand-in agent; the ROOM says whether
 * the owner's mic is there, the page whether the phone's capture device runs.
 *     DX_SPEC='hf-mute\.spec\.ts$' DX_PORT=17820 sim/acceptance/duplex-e2e.sh
 * A mic turned off BY HAND (12-25), in both conversations — "classic": a tap on the bars with nothing said;
 * "new": the mute key:
 *   MU-1 off is really off, and nothing the page does by itself opens it: a reply, a line cue, the background, a reconnect
 *   MU-2 it outlives a refresh and a voice-room restart; leaving hands-free clears it
 *   MU-4 a reply plays to its end while off, the open turn does not pause it; its red ■ stops it
 *   MU-5 on again: the bars are not live before the mic is in the room; a tap during the opening wins; a refusal says so
 *   MU-6 the agent is told, also one that joins later; 15 s of silence start no reconnect
 *   MU-7 label, state and size, everything fits at 360 px with the "classic | new" chip; no tap reaches the key
 *        that lands under the finger when the bars swap
 *   MU-8 with a skin worn the bar is the same: its picture stands above it; "mic off" is readable in the bar
 * "new" only:
 *   MU-3 muted while a turn is open: the held reply plays; what was said is not sent until a tap on the bars
 *   MU-9 an early reply starts and plays whole while the words are kept, unsent
 *   MU-10 muting while a reply is lowered under the owner's voice brings it back to full volume
 * "classic" only — a sent turn turns the mic off (01-01):
 *   MO-1 a tap with words: sent, "mic off" at once, the device released only once the agent has the tap
 *   MO-2 "over": off; a bare "over" (nothing sent): it stays on
 *   MO-3 one tap on the bars: off by hand, on, send — and the label says which
 *   MO-4 off through the run and the reply; on by itself when the reply has ended
 *   MO-5 a tap opens it over the reply, which keeps playing; turned off by hand it stays off after the reply
 *   MO-6 the reply stopped with its red ■: on again
 *   MO-7 two replies wait: on after the last one
 *   MO-8 no speech comes: a failed run, failed speech, a run that says nothing, nothing at all, a discarded echo,
 *        a send that fails, a switch the other root dropped
 *   MO-9 a reply that comes by itself while the mic is on leaves it on
 *   MO-7b a run that is not theirs, right behind their reply, does not hold the mic; MO-7c a report spoken
 *         while their turn waits behind it does not open it
 *   MO-10 a refresh and a room restart keep "sent"; with nothing left to come it opens
 *   MO-11 the chip flipped in the middle leaves nothing stuck
 *   MO-12 words kept under a mic that is off: opening keeps them and does not pause the reply
 *   MO-13 a tap while the mic opens by itself wins; their own opening is not cut or doubled by it
 *   MO-14 a second tap while the send is on its way keeps the mic
 */
const LK = privateLiveKit();
test.skip(!LK, 'needs the private LiveKit (SV_LK_* — sim/acceptance/duplex-e2e.sh)');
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
let agent: Awaited<ReturnType<typeof standInAgent>>;
test.beforeAll(async ({ browser }) => {
  brain = await standInBrain(20);
  app = await serveApp(brain.url, LK!.appEnv);
  agent = await standInAgent(browser, LK!, 'main');
});
test.afterEach(async ({ page }, info) => {
  if (info.status === 'passed') return;
  const ev = await page.evaluate(() => JSON.parse(localStorage.getItem('oz-diag') || '[]')).catch(() => []);
  console.log((ev as { t: number; kind: string; msg: string }[]).filter((e) => /voice|tts/.test(e.kind)).slice(-30).map((e) => `  ${new Date(e.t).toISOString().slice(14, 23)} ${e.kind}: ${e.msg}`).join('\n'));
});
test.afterAll(async () => {
  await agent?.close();
  app?.close();
  brain?.close();
});

type Conv = 'classic' | 'new';
type Rig = { __micDelay: number; __micRefuse: boolean; __caps: MediaStreamTrack[]; __plays: number; __els: HTMLMediaElement[]; __setVis: (v: string) => void; __ozRoom: { emit: (e: string) => void } };
const key = (p: Page) => p.getByTestId('free-mute');
const strip = (p: Page) => p.getByTestId('free-strip');
const speaking = (p: Page) => p.getByRole('status', { name: 'speaking' });
const plays = (p: Page) => p.evaluate(() => (window as unknown as Rig).__plays);
/** capture tracks of the phone still running = its own mic indicator is lit */
const capturing = (p: Page) => p.evaluate(() => (window as unknown as Rig).__caps.filter((t) => t.readyState === 'live').length);
const inRoom = async () => (await agent.micMuted()) === false;
const opens = async () => (await agent.micPubs()).filter((e) => e.on).length;

async function rig(page: Page, secs = 3, conv: Conv = 'classic') {
  // once per tab, so that a chip flipped in a scenario survives its reload
  await page.addInitScript((c) => {
    if (sessionStorage.getItem('rig-conv')) return;
    sessionStorage.setItem('rig-conv', c);
    localStorage.setItem('oz-conv', c);
  }, conv);
  await page.route('**/api/tts/stream', (route) =>
    route.fulfill({ status: 200, headers: { 'content-type': 'application/octet-stream', 'x-sample-rate': '24000' }, body: Buffer.alloc(Math.round(48_000 * secs)) })
  );
  await page.addInitScript(() => {
    const w = window as unknown as Rig & Record<string, unknown>;
    w.__ozQuietIgnoreMic = true; // the fake device beeps all the time
    w.__ozRig = true;
    w.__caps = [];
    w.__plays = 0;
    w.__els = [];
    w.__micDelay = 0;
    const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (c) => {
      if (w.__micDelay) await new Promise((r) => setTimeout(r, w.__micDelay));
      if (w.__micRefuse) throw new DOMException('Could not start audio source', 'NotReadableError');
      const s = await gum(c);
      w.__caps.push(...s.getAudioTracks());
      return s;
    };
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (...a: []) {
      w.__plays++;
      if (!w.__els.includes(this)) w.__els.push(this);
      return play.apply(this, a);
    };
    let vis = 'visible';
    Object.defineProperty(document, 'visibilityState', { get: () => vis });
    Object.defineProperty(document, 'hidden', { get: () => vis === 'hidden' });
    w.__setVis = (v) => {
      vis = v;
      document.dispatchEvent(new Event('visibilitychange'));
    };
  });
}
async function heardAll(page: Page) {
  await page.evaluate(() => localStorage.setItem('oz-heard', JSON.stringify({ main: Date.now() })));
}
async function enter(page: Page) {
  const token = page.waitForResponse('**/api/token');
  await page.goto(`${app.base}/session/main`);
  await token;
  const mic = page.getByTestId('composer-mic');
  await expect(mic).not.toHaveClass(/opacity-50/, { timeout: 30_000 });
  await heardAll(page);
  await page.waitForTimeout(800);
  await tapIn(page);
}
async function tapIn(page: Page) {
  const mic = page.getByTestId('composer-mic');
  for (let i = 0; i < 3 && (await mic.isVisible()); i++) {
    await touchTap(page, mic);
    await strip(page).waitFor({ state: 'visible', timeout: 4_000 }).catch(() => {});
    // a loaded machine can take a tap for a hold, which sends a turn: let its "working" end first, or the
    // next tap enters mid-run
    if (await mic.isVisible()) await expect(page.getByTestId('working-row')).toHaveCount(0, { timeout: 15_000 });
  }
  await expect.poll(inRoom, { timeout: 10_000, message: 'hands-free: his mic is in the room' }).toBe(true);
  await agent.pushTurn(false);
  await page.waitForTimeout(500);
}
/** the one control that turns the mic off and on by hand: the mute key on "new", the bars on "classic" */
const control = async (p: Page) => ((await key(p).count()) ? key(p) : strip(p));
const tapControl = async (p: Page) => touchTap(p, await control(p));
async function mute(page: Page) {
  await tapControl(page);
  await isOff(page);
}
async function isOff(page: Page) {
  await expect(strip(page)).toHaveAttribute('data-mic', 'off', { timeout: 2_000 });
  await expect.poll(() => agent.micMuted(), { timeout: 3_000, message: 'the room: no mic of his' }).toBeNull();
  await expect.poll(() => capturing(page), { timeout: 2_000, message: 'the phone: the capture device is stopped' }).toBe(0);
}
async function isOn(page: Page, timeout = 5_000, message = 'the mic is on') {
  await expect(strip(page), message).toHaveAttribute('data-mic', 'on', { timeout });
  await expect.poll(inRoom, { timeout: 5_000, message }).toBe(true);
  await expect.poll(() => capturing(page), { timeout: 2_000, message }).toBe(1);
}
const stillOff = async (page: Page, n: number, why: string) => {
  expect.soft(await opens(), `${why}: his mic never came back into the room`).toBe(n);
  expect.soft(await capturing(page), `${why}: the capture device stays off`).toBe(0);
  expect.soft(await strip(page).getAttribute('data-mic'), why).toBe('off');
};

for (const conv of ['classic', 'new'] as const) {
  test.describe(`off by hand · ${conv}`, () => {
    test('MU-1: muted is really off, and nothing the page does by itself opens it', async ({ page }) => {
      await rig(page, 3, conv);
      await enter(page);
      await mute(page);
      await expect(strip(page)).toContainText('mic off');
      const n = await opens();
      // a turn's answer: working → speaking → the cycle ends (the page gives "the mic back" there)
      const p0 = await plays(page);
      await agent.freeState('processing');
      const run = brain.startTurn('');
      await page.waitForTimeout(1_500);
      brain.endTurn(run, 'MU-1 the backup ran at six.');
      await expect.poll(() => plays(page), { timeout: 15_000, message: 'the reply is spoken while muted' }).toBeGreaterThan(p0);
      await page.waitForTimeout(500);
      await stillOff(page, n, 'a reply playing');
      await expect(speaking(page)).toHaveCount(0, { timeout: 10_000 });
      await page.waitForTimeout(800);
      await stillOff(page, n, 'after the reply');
      // the line flaps (its cue plays), the page goes to the background and back
      await page.evaluate(() => (window as unknown as Rig).__ozRoom.emit('reconnecting'));
      await page.waitForTimeout(2_300);
      await page.evaluate(() => (window as unknown as Rig).__ozRoom.emit('reconnected'));
      await page.waitForTimeout(1_000);
      await stillOff(page, n, 'the line back, its cue');
      await page.evaluate(() => (window as unknown as Rig).__setVis('hidden'));
      await page.waitForTimeout(1_300);
      await page.evaluate(() => (window as unknown as Rig).__setVis('visible'));
      await page.waitForTimeout(1_500);
      await stillOff(page, n, 'the screen off and on');
      // his tap, and only that, opens it
      await tapControl(page);
      await expect.poll(inRoom, { timeout: 5_000 }).toBe(true);
      await expect(strip(page)).toHaveAttribute('data-mic', 'on');
    });

    test('MU-2: muted outlives a refresh and a voice-room restart; leaving hands-free clears it', async ({ page }) => {
      await rig(page, 3, conv);
      await enter(page);
      await mute(page);
      let n = await opens();
      await page.reload();
      await expect(strip(page)).toHaveAttribute('data-mic', 'off', { timeout: 20_000 });
      await page.waitForTimeout(1_500);
      await stillOff(page, n, 'after the refresh');
      // the room drops him (a restart): the page joins again by itself
      const { RoomServiceClient } = await import('livekit-server-sdk');
      const rooms = new RoomServiceClient(LK!.url.replace(/^ws/, 'http'), LK!.key, LK!.secret);
      const again = page.waitForResponse('**/api/token', { timeout: 15_000 });
      await rooms.removeParticipant('main', 'user_main');
      await again;
      await expect(strip(page)).toHaveClass(/muted/);
      await expect(strip(page)).toContainText('mic off', { timeout: 10_000 }); // the new room is up
      await page.waitForTimeout(1_500);
      await stillOff(page, n, 'after the room restart');
      // the red square ends hands-free; the next one starts with the mic on — and stays so over a refresh
      await touchTap(page, page.getByTestId('free-exit'));
      await expect(strip(page)).toHaveCount(0);
      await page.waitForTimeout(600);
      await tapIn(page);
      await isOn(page);
      n = await opens();
      await page.reload();
      await expect.poll(opens, { timeout: 20_000, message: 'not muted: the refresh brings the mic back as before' }).toBeGreaterThan(n);
      await expect(strip(page)).toHaveAttribute('data-mic', 'on');
    });

    test('MU-4: a reply plays to its end while muted — his open turn does not pause it; its red square stops it', async ({ page }) => {
      await rig(page, 8, conv);
      await enter(page);
      await mute(page);
      brain.reply('MU-4 a long reply.');
      await expect(speaking(page)).toBeVisible({ timeout: 20_000 });
      await agent.pushTurn(true); // the last words before the tap come out of recognition now
      for (let i = 0; i < 10; i++) {
        // no retry: a pause that ends by itself is a pause
        expect(await page.getByRole('status', { name: 'paused' }).count(), `no pause (${i * 250} ms on)`).toBe(0);
        await page.waitForTimeout(250);
      }
      expect(await speaking(page).count(), 'it plays on').toBe(1);
      await expect(speaking(page), 'to its end').toHaveCount(0, { timeout: 12_000 });
      brain.reply('MU-4 another one, stopped by hand.');
      await expect(speaking(page)).toBeVisible({ timeout: 20_000 });
      await page.getByRole('button', { name: /^stop/i }).first().click();
      await expect(speaking(page)).toHaveCount(0, { timeout: 1_500 });
      await page.waitForTimeout(1_500);
      await expect(strip(page), 'off by hand: neither the end of a reply nor its stop opens it').toHaveAttribute('data-mic', 'off');
      await agent.pushTurn(false);
    });

    test('MU-5: unmute — the bars are live only once the mic is; a mute during the opening wins; a refusal says so', async ({ page }) => {
      await rig(page, 3, conv);
      await enter(page);
      await mute(page);
      const n = await opens();
      await page.evaluate(() => ((window as unknown as Rig).__micDelay = 1_500));
      await tapControl(page);
      await expect(strip(page)).toHaveAttribute('data-mic', 'opening');
      await expect(strip(page)).toHaveClass(/wait/);
      expect(await strip(page).locator('.oz-bars.flat').count(), 'flat bars while it opens').toBe(1);
      expect(await opens()).toBe(n);
      await expect(strip(page)).toHaveAttribute('data-mic', 'on', { timeout: 5_000 });
      expect(await capturing(page), 'live bars = the mic is live').toBe(1);
      await expect.poll(inRoom, { timeout: 1_000 }).toBe(true);
      await mute(page);
      // muted again while the device is still coming up
      await tapControl(page);
      await expect(strip(page)).toHaveAttribute('data-mic', 'opening');
      await tapControl(page);
      await expect(strip(page)).toHaveAttribute('data-mic', 'off');
      await page.waitForTimeout(2_500);
      expect(await capturing(page), 'the late device is released').toBe(0);
      expect(await agent.micMuted()).toBeNull();
      // the phone refuses the mic: still muted, and told
      await page.evaluate(() => ((window as unknown as Rig).__micRefuse = true));
      await tapControl(page);
      await expect(page.getByText('microphone is busy in another app')).toBeVisible({ timeout: 5_000 });
      await expect(strip(page)).toHaveAttribute('data-mic', 'off');
    });

    test('MU-6: the agent is told, also one that joins later; a long silence starts no reconnect', async ({ page, browser }) => {
      await rig(page, 3, conv);
      await enter(page);
      await mute(page);
      await expect.poll(async () => (await agent.phoneModes()).at(-1), { timeout: 3_000 }).toEqual({ mode: 'free', muted: true });
      const l0 = (await agent.lineBacks()).length;
      let tokens = 0;
      page.on('request', (r) => void (r.url().endsWith('/api/token') && tokens++));
      await page.waitForTimeout(18_000); // past the page's 15 s silence watch
      expect(tokens, 'the silence is no lost line').toBe(0);
      expect((await agent.lineBacks()).length).toBe(l0);
      await agent.close(); // the agent is replaced (a restart of the voice service)
      agent = await standInAgent(browser, LK!, 'main'); // the room still lists the old one: it is told, not this one
      await agent.serve();
      await expect.poll(async () => (await agent.phoneModes()).at(-1), { timeout: 12_000, message: 'the new agent learns it' }).toEqual({ mode: 'free', muted: true });
      await tapControl(page);
      await expect.poll(async () => (await agent.phoneModes()).at(-1), { timeout: 3_000 }).toEqual({ mode: 'free' });
      // neither the one closed above nor this serving one may still be listed when the next test runs: its
      // page would tell that one, not its own
      await agent.leave();
      agent = await standInAgent(browser, LK!, 'main');
      await expect.poll(() => agent.otherAgents(), { timeout: 45_000, message: 'the room holds this agent alone' }).toEqual([]);
    });

    test('MU-7: label, state, size, 360 px with the chip; no tap reaches the key that lands under the finger', async ({ page }) => {
      let pickers = 0;
      page.on('filechooser', () => void pickers++);
      await rig(page, 3, conv);
      await enter(page); // the finger is still where the bars or the mute key now are
      await expect(strip(page), 'the tap that came in did not mute').toHaveAttribute('data-mic', 'on');
      const isNew = conv === 'new';
      await expect(key(page), 'the mute key is drawn on "new" only').toHaveCount(isNew ? 1 : 0);
      await expect(await control(page)).toHaveAccessibleName(isNew ? 'mute microphone' : 'turn the mic off');
      const box = async (id: string) => (await page.getByTestId(id).boundingBox())!;
      const [x, s, c] = [await box('free-exit'), await box('free-strip'), await box('conv-chip')];
      expect(x.x + x.width <= s.x && s.x + s.width <= c.x, 'red square | bars | classic|new').toBe(true);
      if (isNew) expect(c.x + c.width <= (await box('free-mute')).x, '… | microphone').toBe(true);
      for (const b of [x, s, ...(isNew ? [await box('free-mute')] : [])]) expect(Math.min(b.width, b.height)).toBeGreaterThanOrEqual(40);
      await mute(page);
      await expect(await control(page)).toHaveAccessibleName(isNew ? 'unmute microphone' : 'turn the mic on');
      const fit = await page.evaluate(() => {
        const at = (id: string) => document.querySelector(`[data-testid=${id}]`)!;
        const [st, ch] = [at('free-strip'), at('conv-chip').getBoundingClientRect()];
        const k = document.querySelector('[data-testid=free-mute]');
        return {
          words: st.querySelector('.oz-micoff')!.scrollWidth, room: st.clientWidth, chip: Math.round(ch.width),
          right: (k ?? at('conv-chip')).getBoundingClientRect().right, high: ch.height,
        };
      });
      console.log(`  [MU-7] ${conv}: beside the ${fit.chip} px chip "mic off" takes ${fit.words} of ${fit.room} px`);
      expect(fit.high).toBeGreaterThanOrEqual(40);
      expect(fit.words, 'the flat line and "mic off" fit').toBeLessThanOrEqual(fit.room - 4);
      expect(fit.right).toBeLessThanOrEqual(360);
      // out: the red square is where the attach key comes up. A hasty second tap must not open the file picker
      const cdp = await page.context().newCDPSession(page);
      const p = { x: x.x + x.width / 2, y: x.y + x.height / 2 };
      for (let i = 0; i < 2; i++) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [p] });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await page.waitForTimeout(90);
      }
      await expect(page.getByTestId('composer-mic')).toBeVisible();
      const at = (await page.getByRole('button', { name: 'attach' }).boundingBox())!;
      expect(p.x > at.x && p.x < at.x + at.width, 'the attach key is under that finger').toBe(true);
      await page.waitForTimeout(500);
      expect(pickers, 'the taps that left did not reach the attach key').toBe(0);
      await touchTap(page, page.getByRole('button', { name: 'attach' }));
      await expect.poll(() => pickers, { message: 'a tap of its own does' }).toBe(1);
    });

    test('MU-8: a worn skin stands in place of the messages — same bar, same order, no A/B chip, and "mic off" is readable in it', async ({ page }) => {
      await rig(page, 3, conv);
      const sha = 'a'.repeat(64);
      await page.route('**/api/roots', async (route) => {
        const r = await route.fetch().catch(() => null);
        const t = r?.ok() ? await r.json().catch(() => ({})) : {};
        await route.fulfill({ json: { ...t, home: { name: 'home', ...t.home, skin: { id: 'redbox', sha256: sha, look: '', theme: '' } } } });
      });
      await page.route(`**/api/skin/${sha}/**`, (route) =>
        route.request().url().endsWith('/skin.json')
          ? route.fulfill({ json: { id: 'redbox', name: 'Red box', kind: 'drawn', slots: ['presence'], looks: [], themes: [] } })
          : route.fulfill({ contentType: 'text/html', body: '<!doctype html><html data-kind="drawn"><body style="margin:0;height:100vh;background:#f00"></body></html>' })
      );
      await enter(page);
      await expect(page.getByTestId('skin-dock')).toHaveAttribute('data-state', 'ready', { timeout: 10_000 });
      const box = async (id: string) => (await page.getByTestId(id).boundingBox())!;
      const [x, s] = [await box('free-exit'), await box('free-strip')];
      expect(x.x + x.width <= s.x, 'red square | the bars').toBe(true);
      await expect(key(page)).toHaveCount(conv === 'new' ? 1 : 0);
      if (conv === 'new') expect(s.x + s.width <= (await box('free-mute')).x, '… | microphone').toBe(true);
      const fig = await box('skin-dock');
      expect(fig.y + fig.height <= s.y && fig.height > 250, 'the picture stands above the bar').toBe(true);
      await expect(page.getByTestId('conv-chip')).toHaveCount(0);
      await mute(page);
      await page.waitForTimeout(500);
      const off = strip(page).getByText('mic off', { exact: true });
      await expect(off).toBeVisible();
      const png = (await page.screenshot({ clip: (await off.boundingBox())! })).toString('base64');
      if (process.env.HM_SHOTS) await page.screenshot({ path: `${process.env.HM_SHOTS}/hf-mute-4-muted-skin.png` });
      const red = await page.evaluate(async (b64) => {
        const img = new Image();
        img.src = `data:image/png;base64,${b64}`;
        await img.decode();
        const c = document.createElement('canvas');
        [c.width, c.height] = [img.width, img.height];
        const g = c.getContext('2d')!;
        g.drawImage(img, 0, 0);
        const d = g.getImageData(0, 0, c.width, c.height).data;
        let n = 0;
        for (let i = 0; i < d.length; i += 4) if (d[i] > 200 && d[i + 1] < 40 && d[i + 2] < 40) n++;
        return n / (d.length / 4);
      }, png);
      expect(red, 'the skin\'s picture does not cover the words').toBeLessThan(0.1);
    });
  });
}

// ── "new" only ──

test('MU-3: muted while a turn is open — the held reply plays, his words wait for a tap on the bars', async ({ page }) => {
  await rig(page, 3, 'new');
  await enter(page);
  const p0 = await plays(page);
  await agent.pushTurn(true); // he is talking
  brain.reply('MU-3 reply held for his turn.');
  await expect(page.getByTestId('wants-to-speak')).toBeVisible({ timeout: 20_000 });
  expect(await plays(page)).toBe(p0);
  const c0 = await agent.commits();
  await mute(page);
  await expect.poll(() => plays(page), { timeout: 2_000, message: 'the held reply plays' }).toBeGreaterThan(p0);
  await expect(speaking(page)).toHaveCount(0, { timeout: 10_000 });
  expect(await agent.commits(), 'nothing is sent by itself').toBe(c0);
  await expect(strip(page), 'his words are kept: the turn is still open').toHaveAttribute('data-turn', 'open');
  await touchTap(page, strip(page));
  await expect.poll(() => agent.commits(), { timeout: 6_000, message: 'the tap on the bars sends them' }).toBe(c0 + 1);
  await agent.pushTurn(false);
  expect(await agent.micMuted(), 'sending does not open the mic').toBeNull();
  // nothing kept: a tap has nothing to send, and starts no wait
  await page.reload();
  await expect(strip(page)).toHaveAttribute('data-mic', 'off', { timeout: 20_000 });
  await touchTap(page, strip(page));
  await page.waitForTimeout(1_500);
  expect(await agent.commits(), 'muted, nothing said: nothing is sent').toBe(c0 + 1);
});

const volume = (page: Page) =>
  page.evaluate(() => {
    const els = (window as unknown as Rig).__els;
    const on = els.filter((e) => !e.paused && !e.ended);
    return (on[on.length - 1] ?? els[els.length - 1])?.volume ?? -1;
  });

test('MU-9: "new" — muted with words kept: an early reply starts and plays whole, and the words stay unsent', async ({ page }) => {
  await rig(page, 3, 'new');
  const said: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/api/tts/stream')) said.push(String(r.postDataJSON()?.text || ''));
  });
  await enter(page);
  // a turn was sent, its run is going; he says more, and mutes before "over"
  await agent.freeState('processing');
  await agent.pushTurn(false);
  const run = brain.startTurn('');
  await expect(page.getByTestId('working-row')).toBeVisible({ timeout: 15_000 });
  await agent.pushTurn(true);
  await mute(page);
  const p0 = await plays(page);
  const [S1, S2, S3] = ['MU-9 first sentence is ready.', 'The second sentence follows it.', 'And the closing tail comes last.'];
  expect(await agent.early('T9', 1, S1), 'the phone takes the early sentence').toBe('ok');
  await expect.poll(() => plays(page), { timeout: 6_000, message: 'it is spoken while the run is still being written' }).toBeGreaterThan(p0);
  expect(await agent.early('T9', 2, S2)).toBe('ok');
  let paused = 0;
  const watch = setInterval(() => void page.getByRole('status', { name: 'paused' }).count().then((n) => (paused += n), () => {}), 200);
  await page.waitForTimeout(6_500);
  brain.endTurn(run, `${S1} ${S2} ${S3}`);
  await expect.poll(() => said.filter((t) => t.includes('closing tail')).length, { timeout: 15_000, message: 'the tail follows the run' }).toBe(1);
  await expect(speaking(page)).toHaveCount(0, { timeout: 12_000 });
  clearInterval(watch);
  expect(paused, 'never paused').toBe(0);
  for (const w of ['first sentence', 'second sentence', 'closing tail']) expect(said.filter((t) => t.includes(w)), `"${w}" once`).toHaveLength(1);
  await expect(strip(page), 'his words are still there, unsent').toHaveAttribute('data-turn', 'open');
  expect(await capturing(page), 'and the mic is still off').toBe(0);
});

test('MU-10: "new" — muting while a reply is lowered under his voice brings it back to full volume', async ({ page }) => {
  await rig(page, 40, 'new');
  await enter(page);
  brain.reply('MU-10 a long reply to talk over.');
  await expect(speaking(page)).toBeVisible({ timeout: 25_000 });
  expect(await agent.call('duck', { on: true, seq: 1 })).toBe('ok');
  await expect.poll(() => volume(page), { timeout: 1_000, message: 'lowered under his voice' }).toBeCloseTo(0.3, 1);
  await mute(page);
  expect(await volume(page), 'muted: full volume').toBe(1);
  await agent.call('duck', { on: true, seq: 2 }); // a push that crossed the tap
  await page.waitForTimeout(500);
  expect(await volume(page), 'nothing lowers it while muted').toBe(1);
  await expect(speaking(page)).toBeVisible();
  await touchTap(page, key(page));
  await expect.poll(inRoom, { timeout: 5_000 }).toBe(true);
  await agent.call('duck', { on: true, seq: 3 });
  await expect.poll(() => volume(page), { timeout: 1_000, message: 'unmuted: his voice lowers it again' }).toBeCloseTo(0.3, 1);
});

// ── "classic": a sent turn turns the mic off ──

/** every text the deck asks speech for; `fail` answers with an error */
async function speech(page: Page, secs = 3, fail = false) {
  await rig(page, secs);
  const said: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/api/tts/stream')) said.push(String(r.postDataJSON()?.text || ''));
  });
  if (fail) await page.route('**/api/tts/stream', (route) => route.fulfill({ status: 500, body: 'no voice today' }));
  return said;
}
/** words wait in the turn, and a tap on the bars sends them; the run it starts is going */
async function tapSends(page: Page, words = 'Did the backup run?') {
  await agent.pushTurn(true);
  await expect(strip(page)).toHaveAttribute('data-turn', 'open');
  const c0 = await agent.commits();
  await touchTap(page, strip(page));
  await expect.poll(() => agent.commits(), { timeout: 6_000, message: 'the tap sends' }).toBe(c0 + 1);
  await agent.pushTurn(false);
  brain.voiceTurn(words);
  return brain.startTurn('');
}
/** "over": the agent sends the words itself and says so */
async function overSends(page: Page, words = 'Did the backup run?') {
  await agent.pushTurn(true);
  await agent.freeState('processing');
  await agent.pushTurn(false);
  brain.voiceTurn(words);
  return brain.startTurn('');
}
const mic = (p: Page) => strip(p).getAttribute('data-mic');

test('MO-1: a tap with words sends them and the mic goes off — released only once the agent has the tap', async ({ page }) => {
  await speech(page);
  await enter(page);
  await agent.pushTurn(true);
  await expect(strip(page)).toHaveAccessibleName('send what you said');
  const c0 = await agent.commits();
  await agent.setCommit({ delayMs: 3_000 }); // the words are still being recognized
  await touchTap(page, strip(page));
  await expect(strip(page), '"mic off" at once').toContainText('mic off', { timeout: 1_000 });
  await expect.poll(() => capturing(page), { timeout: 2_000, message: 'the device goes while the agent still works on it' }).toBe(0);
  await expect.poll(() => agent.micMuted()).toBeNull();
  expect(await agent.commits()).toBe(c0 + 1);
  const at = (await agent.commitTimes()).at(-1)!;
  const off = (await agent.micPubs()).filter((e) => !e.on).at(-1)!.at;
  console.log(`  [MO-1] the mic left the room ${off - at} ms after the agent had the tap`);
  expect(off - at, 'not before the agent had the tap and the end of the words').toBeGreaterThanOrEqual(200);
  expect((await agent.phoneModes()).at(-1), 'the agent is told').toEqual({ mode: 'free', muted: true });
  await expect(strip(page)).toHaveAccessibleName('turn the mic on');
  await agent.pushTurn(false);
  await page.waitForTimeout(1_500);
  expect(await mic(page), 'still off while the send is unanswered').toBe('off');
  brain.voiceTurn('Did the backup run?');
  brain.endTurn(brain.startTurn(''), 'It ran at six.');
  await isOn(page, 20_000, 'and on again after the reply');
  await agent.setCommit({});
});

test('MO-2: "over" turns the mic off; a bare "over" that sent nothing leaves it on', async ({ page }) => {
  await speech(page);
  await enter(page);
  await agent.freeState('processing', { words: false });
  await page.waitForTimeout(1_500);
  expect(await mic(page), 'nothing was sent').toBe('on');
  expect(await capturing(page)).toBe(1);
  const run = await overSends(page);
  await isOff(page);
  await expect(strip(page)).toContainText('mic off');
  brain.endTurn(run, 'It ran at six.');
  await isOn(page, 20_000);
});

test('MO-3: one tap on the bars — off by hand, on again, send — and the label says which', async ({ page }) => {
  await speech(page);
  await enter(page);
  const c0 = await agent.commits();
  await expect(strip(page)).toHaveAccessibleName('turn the mic off');
  await touchTap(page, strip(page));
  await isOff(page);
  await expect(strip(page)).toHaveAccessibleName('turn the mic on');
  await page.waitForTimeout(2_000);
  expect(await mic(page), 'off by hand: it waits for a tap').toBe('off');
  await touchTap(page, strip(page));
  await isOn(page);
  await agent.pushTurn(true);
  await expect(strip(page)).toHaveAccessibleName('send what you said');
  expect(await agent.commits(), 'neither tap sent anything').toBe(c0);
  await touchTap(page, strip(page));
  await expect.poll(() => agent.commits(), { timeout: 6_000 }).toBe(c0 + 1);
  await isOff(page);
  await agent.pushTurn(false);
});

test('MO-4: the mic is off through the run and the reply, and on by itself when the reply has ended', async ({ page }) => {
  const said = await speech(page, 5);
  await enter(page);
  const run = await tapSends(page);
  await isOff(page);
  await expect(page.getByTestId('working-row')).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(2_000);
  expect(await mic(page), 'off while it works').toBe('off');
  brain.endTurn(run, 'It ran at six.');
  await expect(speaking(page)).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(2_000);
  expect(await mic(page), 'off while it speaks').toBe('off');
  expect(await capturing(page)).toBe(0);
  await expect(speaking(page)).toHaveCount(0, { timeout: 10_000 });
  const t0 = Date.now();
  await isOn(page, 4_000, 'the reply is over: on by itself');
  console.log(`  [MO-4] on ${Date.now() - t0} ms after the reply ended`);
  await expect(strip(page)).toHaveAccessibleName('turn the mic off');
  expect(said.filter((t) => t.includes('ran at six'))).toHaveLength(1);
});

test('MO-5: a tap opens it over the reply, which keeps playing; turned off by hand it stays off', async ({ page }) => {
  await speech(page, 10);
  await enter(page);
  const run = await tapSends(page);
  await isOff(page);
  brain.endTurn(run, 'It ran at six, and it is complete.');
  await expect(speaking(page)).toBeVisible({ timeout: 20_000 });
  await touchTap(page, strip(page));
  await isOn(page);
  for (let i = 0; i < 6; i++) {
    expect(await page.getByRole('status', { name: 'paused' }).count(), 'the reply is not paused').toBe(0);
    await page.waitForTimeout(250);
  }
  await expect(speaking(page)).toBeVisible();
  await touchTap(page, strip(page));
  await isOff(page);
  await expect(speaking(page), 'the reply plays on').toBeVisible();
  await expect(speaking(page)).toHaveCount(0, { timeout: 15_000 });
  await page.waitForTimeout(3_000);
  expect(await mic(page), 'turned off by hand: the end of the reply does not open it').toBe('off');
  await touchTap(page, page.getByTestId('free-exit'));
  await expect(strip(page)).toHaveCount(0);
  await page.waitForTimeout(600);
  await tapIn(page);
  expect(await mic(page), 'leaving hands-free cleared it').toBe('on');
});

test('MO-6: the reply stopped with its red square: the mic is on again', async ({ page }) => {
  await speech(page, 30);
  await enter(page);
  const run = await tapSends(page);
  await isOff(page);
  brain.endTurn(run, 'A very long reply about the backup.');
  await expect(speaking(page)).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: /^stop/i }).first().click();
  await expect(speaking(page)).toHaveCount(0, { timeout: 2_000 });
  await isOn(page, 3_000);
});

test('MO-7: two replies wait: the mic is on after the last one', async ({ page }) => {
  const said = await speech(page, 4);
  await enter(page);
  const run = await tapSends(page);
  await isOff(page);
  brain.reply('MO-7 the first reply.');
  brain.endTurn(run, 'MO-7 the second reply.');
  const early: string[] = [];
  const watch = setInterval(() => void mic(page).then((m) => {
    if (m === 'on' && said.length < 2) early.push(said.join('|'));
  }, () => {}), 150);
  await expect(strip(page)).toHaveAttribute('data-mic', 'on', { timeout: 30_000 });
  clearInterval(watch);
  expect(said.filter((t) => /first reply|second reply/.test(t)), 'both were said').toHaveLength(2);
  expect(await speaking(page).count(), 'and the last one is over').toBe(0);
  expect(early).toEqual([]);
});

test('MO-7b: a run that is not theirs starts on the heels of their reply and lasts: the mic is on all the same', async ({ page }) => {
  await speech(page, 4);
  await enter(page);
  const run = await tapSends(page);
  await isOff(page);
  brain.endTurn(run, 'It ran at six.');
  await expect(speaking(page)).toBeVisible({ timeout: 20_000 });
  const other = brain.startTurn(''); // a report, another session: nothing they sent
  await expect(speaking(page)).toHaveCount(0, { timeout: 10_000 });
  await isOn(page, 2_500, 'their reply is over');
  const n = await opens();
  for (let i = 0; i < 20; i++) {
    expect(await mic(page), 'the other run goes on').toBe('on');
    await page.waitForTimeout(500);
  }
  await expect(page.getByTestId('working-row'), 'it did last').toBeVisible();
  brain.endTurn(other, 'MO-7b the build is done.');
  await expect(speaking(page)).toBeVisible({ timeout: 20_000 });
  expect(await mic(page), 'its reply does not turn it off').toBe('on');
  await expect(speaking(page)).toHaveCount(0, { timeout: 10_000 });
  await page.waitForTimeout(1_500);
  expect(await mic(page)).toBe('on');
  expect(await opens(), 'it never left the room again').toBe(n);
});

test('MO-7c: a report spoken while their turn still waits behind it does not open the mic — their reply does', async ({ page }) => {
  await speech(page, 3);
  await enter(page);
  await agent.pushTurn(true);
  await agent.freeState('processing'); // "over"
  await agent.pushTurn(false);
  brain.voiceTurn('Did the backup run?'); // …queued behind a run that is just ending
  await isOff(page);
  brain.reply('OWNER-ACTION: MO-7c a report that wants them.', { autoReply: true }); // the run before theirs ends
  await expect(speaking(page)).toBeVisible({ timeout: 20_000 });
  const own = brain.startTurn(''); // now theirs
  await expect(speaking(page)).toHaveCount(0, { timeout: 10_000 });
  await page.waitForTimeout(4_000);
  expect(await mic(page), 'their reply is still to come').toBe('off');
  brain.endTurn(own, 'MO-7c it ran at six.');
  await expect(speaking(page)).toBeVisible({ timeout: 20_000 });
  expect(await mic(page)).toBe('off');
  await isOn(page, 10_000, 'their reply is over');
});

test('MO-8a: a run that fails: on again within seconds', async ({ page }) => {
  await speech(page);
  await enter(page);
  await overSends(page);
  await isOff(page);
  await page.waitForTimeout(1_500);
  brain.fail('the model refused');
  await isOn(page, 6_000, 'a failed run');
});

test('MO-8b: speech that fails: on again', async ({ page }) => {
  await speech(page, 3, true);
  await enter(page);
  const run = await overSends(page);
  await isOff(page);
  brain.endTurn(run, 'This one has no voice.');
  await isOn(page, 20_000, 'failed speech');
});

test('MO-8c: a run that says nothing: on again', async ({ page }) => {
  await speech(page);
  await enter(page);
  const run = await overSends(page);
  await isOff(page);
  brain.endTurn(run, '');
  await isOn(page, 25_000, 'a quiet run');
});

test('MO-8d: nothing at all comes after "over": on again, not at once', async ({ page }) => {
  await speech(page);
  await enter(page);
  await agent.freeState('processing');
  await isOff(page);
  await page.waitForTimeout(8_000);
  expect(await mic(page), 'a run may still come').toBe('off');
  await isOn(page, 15_000, 'none came');
});

test('MO-8e: a discarded echo: on again', async ({ page }) => {
  await speech(page);
  await enter(page);
  const line = 'the backup ran at six and it is complete';
  brain.reply(line);
  await expect(speaking(page)).toBeVisible({ timeout: 20_000 });
  await expect(speaking(page)).toHaveCount(0, { timeout: 10_000 });
  await page.waitForTimeout(1_000);
  await agent.freeState('processing');
  await isOff(page);
  brain.voiceTurn(line);
  brain.endTurn(brain.startTurn(''), 'An answer to the echo.');
  await isOn(page, 25_000, 'the echo was discarded');
});

test('MO-8f: a tap whose send fails: on again', async ({ page }) => {
  await speech(page);
  await enter(page);
  await agent.setCommit({ answer: 'not-running' });
  await agent.pushTurn(true);
  await touchTap(page, strip(page));
  await agent.pushTurn(false);
  await expect(page.getByText(/reconnecting/)).toBeVisible({ timeout: 6_000 });
  await isOn(page, 20_000, 'nothing was sent');
  await agent.setCommit({});
});

test('MO-8g: a switch the other root dropped: on again', async ({ page }) => {
  await speech(page);
  await enter(page);
  await agent.pushTurn(true);
  await touchTap(page, strip(page));
  await agent.pushTurn(false);
  await isOff(page);
  expect(await agent.call('voice_command', { cmd: 'switch_dropped', root: 'lab', lang: 'en' })).toBe('ok');
  await isOn(page, 20_000, 'the switch was dropped');
});

test('MO-9: a reply that comes by itself while the mic is on leaves it on', async ({ page }) => {
  await speech(page);
  await enter(page);
  const n = await opens();
  brain.reply('A report nobody asked for.');
  await expect(speaking(page)).toBeVisible({ timeout: 20_000 });
  expect(await mic(page)).toBe('on');
  await expect(speaking(page)).toHaveCount(0, { timeout: 10_000 });
  await page.waitForTimeout(1_500);
  expect(await mic(page)).toBe('on');
  expect(await opens(), 'it never left the room').toBe(n);
  await expect(key(page)).toHaveCount(0);
});

test('MO-10: a refresh and a room restart keep "sent"; with nothing left to come it opens', async ({ page }) => {
  await speech(page);
  await enter(page);
  const run = await tapSends(page);
  await isOff(page);
  await page.reload();
  await expect(strip(page)).toHaveAttribute('data-mic', 'off', { timeout: 20_000 });
  await page.waitForTimeout(3_000);
  expect(await mic(page), 'the run is still going').toBe('off');
  expect(await capturing(page)).toBe(0);
  const { RoomServiceClient } = await import('livekit-server-sdk');
  const rooms = new RoomServiceClient(LK!.url.replace(/^ws/, 'http'), LK!.key, LK!.secret);
  const again = page.waitForResponse('**/api/token', { timeout: 15_000 });
  await rooms.removeParticipant('main', 'user_main');
  await again;
  await expect(strip(page)).toContainText('mic off', { timeout: 10_000 });
  await page.waitForTimeout(3_000);
  expect(await mic(page), 'after the room restart').toBe('off');
  brain.endTurn(run, 'It ran at six.');
  await isOn(page, 30_000, 'the reply is heard: on');
  // sent, and the reply lands and is over while the page is gone: nothing is left to come
  const run2 = await tapSends(page);
  await isOff(page);
  await page.evaluate(() => localStorage.setItem('oz-heard', JSON.stringify({ main: Date.now() + 3_600_000 })));
  brain.endTurn(run2, 'Heard elsewhere.');
  await page.reload();
  await expect(strip(page)).toHaveAttribute('data-mic', 'on', { timeout: 30_000 });
});

test('MO-11: the chip flipped in the middle leaves nothing stuck', async ({ page }) => {
  await speech(page);
  await enter(page);
  const chip = page.getByTestId('conv-chip');
  const run = await tapSends(page);
  await isOff(page);
  await touchTap(page, chip); // "new": a sent turn never shuts the mic there
  await isOn(page);
  await expect(key(page)).toHaveAttribute('aria-pressed', 'false');
  await mute(page); // by the key now
  await touchTap(page, chip); // back to "classic": off by hand stays, the bars open it
  await expect(key(page)).toHaveCount(0);
  await expect(strip(page)).toHaveAccessibleName('turn the mic on');
  brain.endTurn(run, 'It ran at six.');
  await page.waitForTimeout(6_000);
  expect(await mic(page), 'by hand: the reply does not open it').toBe('off');
  await touchTap(page, strip(page));
  await isOn(page);
});

test('MO-12: words kept under a mic that is off: opening keeps them and does not pause the reply', async ({ page }) => {
  await speech(page, 10);
  await enter(page);
  const chip = page.getByTestId('conv-chip');
  await touchTap(page, chip); // "new" …
  await agent.pushTurn(true);
  await mute(page); // … muted with words kept
  await touchTap(page, chip); // … and on "classic"
  brain.reply('A long report about the backup.');
  await expect(speaking(page)).toBeVisible({ timeout: 20_000 });
  const c0 = await agent.commits();
  await touchTap(page, strip(page));
  await isOn(page);
  for (let i = 0; i < 8; i++) {
    expect(await page.getByRole('status', { name: 'paused' }).count(), 'kept words do not pause it').toBe(0);
    await page.waitForTimeout(250);
  }
  await expect(strip(page)).toHaveAttribute('data-turn', 'open');
  expect(await agent.commits(), 'opening sends nothing').toBe(c0);
  await touchTap(page, strip(page));
  await expect.poll(() => agent.commits(), { timeout: 6_000 }).toBe(c0 + 1);
  await isOff(page);
  await agent.pushTurn(false);
});

test('MO-13: a tap while the mic opens by itself wins; a tapped opening is not cut or doubled by it', async ({ page }) => {
  await speech(page, 3);
  await enter(page);
  const run = await tapSends(page);
  await isOff(page);
  await page.evaluate(() => ((window as unknown as Rig).__micDelay = 2_000));
  brain.endTurn(run, 'It ran at six.');
  await expect(strip(page), 'opening by itself').toHaveAttribute('data-mic', 'opening', { timeout: 20_000 });
  await touchTap(page, strip(page));
  await isOff(page);
  await page.waitForTimeout(3_000);
  expect(await mic(page), 'their tap wins').toBe('off');
  expect(await capturing(page)).toBe(0);
  // on by their tap over a reply; the reply ends while the device is still coming up
  await page.evaluate(() => ((window as unknown as Rig).__micDelay = 0));
  await touchTap(page, strip(page));
  await isOn(page);
  const run2 = await tapSends(page);
  await isOff(page);
  await page.evaluate(() => ((window as unknown as Rig).__micDelay = 5_000));
  brain.endTurn(run2, 'And the photos too.');
  await expect(speaking(page)).toBeVisible({ timeout: 20_000 });
  const n = await opens();
  await touchTap(page, strip(page));
  await expect(strip(page)).toHaveAttribute('data-mic', 'opening');
  await expect(speaking(page)).toHaveCount(0, { timeout: 10_000 });
  await isOn(page, 8_000);
  await page.waitForTimeout(2_000);
  expect(await opens(), 'one opening, no flicker').toBe(n + 1);
  expect(await mic(page)).toBe('on');
});

test('MO-14: a second tap while the send is on its way keeps the mic', async ({ page }) => {
  await speech(page);
  await enter(page);
  await agent.pushTurn(true);
  const c0 = await agent.commits();
  const n = await opens();
  await strip(page).evaluate((el: HTMLElement) => {
    el.click();
    setTimeout(() => el.click(), 60);
  });
  await expect.poll(() => agent.commits(), { timeout: 6_000 }).toBe(c0 + 1);
  await page.waitForTimeout(1_500);
  expect(await mic(page)).toBe('on');
  expect(await capturing(page)).toBe(1);
  expect(await opens()).toBe(n);
  await agent.pushTurn(false);
});

test('MO-shots: the frames of the page at 360 px (HM_SHOTS=<dir>)', async ({ page }) => {
  const dir = process.env.HM_SHOTS;
  test.skip(!dir, 'only for a picture');
  await speech(page, 9);
  brain.exchange('Is the backup done?', 'Ready when you are.');
  await enter(page);
  await page.waitForTimeout(1_500);
  await page.screenshot({ path: `${dir}/mo-1-mic-on.png` });
  const run = await tapSends(page, 'Did the backup run last night?');
  await isOff(page);
  await page.waitForTimeout(2_000);
  await page.screenshot({ path: `${dir}/mo-2-just-sent.png` });
  brain.endTurn(run, 'Yes. It ran at six and it is complete.');
  await expect(speaking(page)).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(1_200);
  await page.screenshot({ path: `${dir}/mo-3-reply-mic-off.png` });
  await touchTap(page, strip(page));
  await isOn(page);
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${dir}/mo-4-opened-over-reply.png` });
  await touchTap(page, strip(page));
  await isOff(page);
  await expect(speaking(page)).toHaveCount(0, { timeout: 15_000 });
  await page.waitForTimeout(1_000);
  await page.screenshot({ path: `${dir}/mo-5-off-by-hand.png` });
});

import { expect, test, type Page } from '@playwright/test';
import { type Brain, privateLiveKit, serveApp, standInAgent, standInBrain, touchTap } from './fixtures/visibility-rig';

/**
 * THE MUTE KEY of hands-free (owner 12-25). The page IN hands-free on a private LiveKit, a stand-in agent; the ROOM
 * says whether his mic is there, the page whether the phone's capture device runs.
 *     DX_SPEC='hf-mute\.spec\.ts$' DX_PORT=17820 sim/acceptance/duplex-e2e.sh
 *   MU-1 muted is really off, and nothing the page does by itself opens it: a reply, a line cue, the background, a reconnect
 *   MU-2 it outlives a refresh and a voice-room restart; leaving hands-free clears it
 *   MU-3 muted while a turn is open: the held reply plays; what he said is not sent until he taps the bars
 *   MU-4 a reply plays to its end while muted, his open turn does not pause it; its red ■ stops it
 *   MU-5 unmute: the bars are not live before the mic is in the room; a mute during the opening wins; a refusal says so
 *   MU-6 the agent is told, also one that joins later; 15 s of silence start no reconnect
 *   MU-7 the key's label, state and size, everything fits at 360 px with the "classic | new" chip; no tap reaches the
 *        key that lands under the finger when the bars swap
 *   MU-9 the "new" conversation: an early reply starts and plays whole while his words are kept, unsent
 *   MU-10 …and muting while a reply is lowered under his voice brings it back to full volume
 *   MU-8 with a skin worn the bar is the same: its picture stands above it, in place of the messages; "mic off" is readable in the bar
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

type Rig = { __micDelay: number; __micRefuse: boolean; __caps: MediaStreamTrack[]; __plays: number; __els: HTMLMediaElement[]; __setVis: (v: string) => void; __ozRoom: { emit: (e: string) => void } };
const key = (p: Page) => p.getByTestId('free-mute');
const strip = (p: Page) => p.getByTestId('free-strip');
const speaking = (p: Page) => p.getByRole('status', { name: 'speaking' });
const plays = (p: Page) => p.evaluate(() => (window as unknown as Rig).__plays);
/** capture tracks of the phone still running = its own mic indicator is lit */
const capturing = (p: Page) => p.evaluate(() => (window as unknown as Rig).__caps.filter((t) => t.readyState === 'live').length);
const inRoom = async () => (await agent.micMuted()) === false;
const opens = async () => (await agent.micPubs()).filter((e) => e.on).length;

async function rig(page: Page, secs = 3) {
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
  }
  await expect.poll(inRoom, { timeout: 10_000, message: 'hands-free: his mic is in the room' }).toBe(true);
  await agent.pushTurn(false);
  await page.waitForTimeout(500);
}
async function mute(page: Page) {
  await touchTap(page, key(page));
  await expect(key(page)).toHaveAttribute('aria-pressed', 'true', { timeout: 2_000 });
  await expect.poll(() => agent.micMuted(), { timeout: 3_000, message: 'the room: no mic of his' }).toBeNull();
  await expect.poll(() => capturing(page), { timeout: 2_000, message: 'the phone: the capture device is stopped' }).toBe(0);
}
const stillOff = async (page: Page, n: number, why: string) => {
  expect.soft(await opens(), `${why}: his mic never came back into the room`).toBe(n);
  expect.soft(await capturing(page), `${why}: the capture device stays off`).toBe(0);
  expect.soft(await strip(page).getAttribute('data-mic'), why).toBe('off');
};

test('MU-1: muted is really off, and nothing the page does by itself opens it', async ({ page }) => {
  await rig(page);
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
  await touchTap(page, key(page));
  await expect.poll(inRoom, { timeout: 5_000 }).toBe(true);
  await expect(strip(page)).toHaveAttribute('data-mic', 'on');
});

test('MU-2: muted outlives a refresh and a voice-room restart; leaving hands-free clears it', async ({ page }) => {
  await rig(page);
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
  await expect(key(page)).toHaveAttribute('aria-pressed', 'false');
  n = await opens();
  await page.reload();
  await expect.poll(opens, { timeout: 20_000, message: 'not muted: the refresh brings the mic back as before' }).toBeGreaterThan(n);
  await expect(key(page)).toHaveAttribute('aria-pressed', 'false');
});

test('MU-3: muted while a turn is open — the held reply plays, his words wait for a tap on the bars', async ({ page }) => {
  await rig(page);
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

test('MU-4: a reply plays to its end while muted — his open turn does not pause it; its red square stops it', async ({ page }) => {
  await rig(page, 8);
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
  await agent.pushTurn(false);
});

test('MU-5: unmute — the bars are live only once the mic is; a mute during the opening wins; a refusal says so', async ({ page }) => {
  await rig(page);
  await enter(page);
  await mute(page);
  const n = await opens();
  await page.evaluate(() => ((window as unknown as Rig).__micDelay = 1_500));
  await touchTap(page, key(page));
  await expect(strip(page)).toHaveAttribute('data-mic', 'opening');
  await expect(key(page)).toHaveAttribute('aria-pressed', 'false');
  await expect(strip(page)).toHaveClass(/wait/);
  expect(await strip(page).locator('.oz-bars.flat').count(), 'flat bars while it opens').toBe(1);
  expect(await opens()).toBe(n);
  await expect(strip(page)).toHaveAttribute('data-mic', 'on', { timeout: 5_000 });
  expect(await capturing(page), 'live bars = the mic is live').toBe(1);
  await expect.poll(inRoom, { timeout: 1_000 }).toBe(true);
  await mute(page);
  // muted again while the device is still coming up
  await touchTap(page, key(page));
  await expect(strip(page)).toHaveAttribute('data-mic', 'opening');
  await touchTap(page, key(page));
  await expect(strip(page)).toHaveAttribute('data-mic', 'off');
  await page.waitForTimeout(2_500);
  expect(await capturing(page), 'the late device is released').toBe(0);
  expect(await agent.micMuted()).toBeNull();
  // the phone refuses the mic: still muted, and told
  await page.evaluate(() => ((window as unknown as Rig).__micRefuse = true));
  await touchTap(page, key(page));
  await expect(page.getByText('microphone is busy in another app')).toBeVisible({ timeout: 5_000 });
  await expect(key(page)).toHaveAttribute('aria-pressed', 'true');
});

test('MU-6: the agent is told, also one that joins later; a long silence starts no reconnect', async ({ page, browser }) => {
  await rig(page);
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
  await touchTap(page, key(page));
  await expect.poll(async () => (await agent.phoneModes()).at(-1), { timeout: 3_000 }).toEqual({ mode: 'free' });
});

test('MU-7: label, state, size, 360 px with the chip; no tap reaches the key that lands under the finger', async ({ page }) => {
  let pickers = 0;
  page.on('filechooser', () => void pickers++);
  await rig(page);
  await enter(page); // the finger is still where the mute key now is
  await expect(key(page), 'the tap that came in did not mute').toHaveAttribute('aria-pressed', 'false');
  await expect(key(page)).toHaveAccessibleName('mute microphone');
  const box = async (id: string) => (await page.getByTestId(id).boundingBox())!;
  const [x, s, m] = [await box('free-exit'), await box('free-strip'), await box('free-mute')];
  expect(x.x + x.width <= s.x && s.x + s.width <= m.x, 'red square | bars | microphone').toBe(true);
  for (const b of [x, s, m]) expect(Math.min(b.width, b.height)).toBeGreaterThanOrEqual(40);
  await mute(page);
  await expect(key(page)).toHaveAccessibleName('unmute microphone');
  // the "classic | new" chip stands between the bars and the key
  const fit = await page.evaluate(() => {
    const at = (id: string) => document.querySelector(`[data-testid=${id}]`)!;
    const [st, c, k] = [at('free-strip'), at('conv-chip').getBoundingClientRect(), at('free-mute').getBoundingClientRect()];
    return {
      words: st.querySelector('.oz-micoff')!.scrollWidth, room: st.clientWidth, right: k.right, chip: Math.round(c.width),
      order: st.getBoundingClientRect().right <= c.left && c.right <= k.left, high: c.height,
    };
  });
  console.log(`  [MU-7] beside the ${fit.chip} px chip: "mic off" takes ${fit.words} of ${fit.room} px`);
  expect(fit.order, 'bars | classic|new | microphone').toBe(true);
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
  await rig(page);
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
  const [x, s, m] = [await box('free-exit'), await box('free-strip'), await box('free-mute')];
  expect(x.x + x.width <= s.x && s.x + s.width <= m.x, 'red square | the bars | microphone').toBe(true);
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

/** this phone is on the "new" conversation rules before the page loads */
const onNew = (page: Page) => page.addInitScript(() => localStorage.setItem('oz-conv', 'new'));
const volume = (page: Page) =>
  page.evaluate(() => {
    const els = (window as unknown as Rig).__els;
    const on = els.filter((e) => !e.paused && !e.ended);
    return (on[on.length - 1] ?? els[els.length - 1])?.volume ?? -1;
  });

test('MU-9: "new" — muted with words kept: an early reply starts and plays whole, and the words stay unsent', async ({ page }) => {
  await onNew(page);
  await rig(page, 3);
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
  await onNew(page);
  await rig(page, 40);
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

test('MU-shots: the three frames of the drawing at 360 px (HM_SHOTS=<dir>)', async ({ page }) => {
  const dir = process.env.HM_SHOTS;
  test.skip(!dir, 'only for a picture');
  await rig(page, 9);
  brain.exchange('Is the backup done?', 'Ready when you are.');
  await enter(page);
  await page.waitForTimeout(1_500);
  await page.screenshot({ path: `${dir}/hf-mute-1-mic-on.png` });
  await mute(page);
  await page.waitForTimeout(400); // the key's 0.24 s fade
  await page.screenshot({ path: `${dir}/hf-mute-2-muted.png` });
  brain.reply('The backup ran at six, and it is complete.');
  await expect(speaking(page)).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(1_200);
  await page.screenshot({ path: `${dir}/hf-mute-3-muted-reply.png` });
});

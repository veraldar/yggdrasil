import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { type Brain, privateLiveKit, serveApp, standInAgent, standInBrain, touchTap } from './fixtures/visibility-rig';

/**
 * Slice 2 of the conversation spec — ON HOLD (brief5b, architect verdict 12-24): the code is kept, not wired
 * (lib/slice2.ts: this device's localStorage oz-slice2=1; the agent's DUPLEX_SLICE2=1). Not behind "new".
 *   HD-0 by default (a phone on "new", no oz-slice2) none of it happens: the card is ignored, the reply resumes
 *   HD-1 W3 the agent's send_offer shows "send? N words" on the card, silently; withdrawn → gone
 *   HD-2 O4 a talk-over turn closed with "answer": the rest is not spoken, ▶ "rest" on its bubble plays it (HD-2b "resume": today's)
 *   HD-3 T2 a reply held ≥ hold and he pauses ≥ 2 s: one soft two-note tone, never over his voice, once per turn
 */
const LK = privateLiveKit();
test.skip(!LK, 'needs the private LiveKit (SV_LK_URL/KEY/SECRET — sim/acceptance/duplex-e2e.sh)');
test.describe.configure({ mode: 'default' });
test.use({
  viewport: { width: 360, height: 780 },
  isMobile: true,
  hasTouch: true,
  serviceWorkers: 'block',
  permissions: ['microphone'],
  launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] },
});

const SHOTS = join(homedir(), '.cache', 'duplex-ab', 'shots');

let brain: Brain;
let app: Awaited<ReturnType<typeof serveApp>>;
let agent: Awaited<ReturnType<typeof standInAgent>> | null = null;

test.beforeAll(async ({ browser }) => {
  mkdirSync(SHOTS, { recursive: true });
  brain = await standInBrain(90);
  app = await serveApp(brain.url, LK!.appEnv);
  agent = await standInAgent(browser, LK!, 'main');
});
test.afterAll(async () => {
  await agent?.close();
  app?.close();
  brain?.close();
});

/** the TTS the deck asks for: its text, answered with `secs` of silence; and every media element the page plays */
async function rig(page: Page, secs: number) {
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
      body: Buffer.alloc(Math.round(24_000 * 2 * secs)),
    });
  });
  await page.addInitScript(() => {
    const w = window as unknown as { __plays: number; __els: HTMLMediaElement[]; __ozQuietIgnoreMic: boolean; __tones: number[] };
    w.__tones = [];
    const oscStart = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (...a: [number?]) {
      w.__tones.push(Date.now());
      return oscStart.apply(this, a);
    };
    w.__ozQuietIgnoreMic = true; // the fake capture device beeps all the time (the S2 gate would hold every reply)
    w.__plays = 0;
    w.__els = [];
    const orig = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (...a: []) {
      w.__plays++;
      if (!w.__els.includes(this)) w.__els.push(this);
      return orig.apply(this, a);
    };
  });
  return said;
}
const plays = (page: Page) => page.evaluate(() => (window as unknown as { __plays: number }).__plays);
/** the volume of the element that is playing (the last one the page played) */
const volume = (page: Page) =>
  page.evaluate(() => {
    const els = (window as unknown as { __els: HTMLMediaElement[] }).__els;
    const playing = els.filter((e) => !e.paused && !e.ended);
    return (playing[playing.length - 1] ?? els[els.length - 1])?.volume ?? -1;
  });
const speaking = (page: Page) => page.getByRole('status', { name: 'speaking' });
const paused = (page: Page) => page.getByRole('status', { name: 'paused' });
const stored = (page: Page) => page.evaluate(() => localStorage.getItem('oz-conv'));

async function enterHandsFree(page: Page) {
  const token = page.waitForResponse('**/api/token');
  await page.goto(`${app.base}/session/main`);
  const newest = brain.state.msgs[brain.state.msgs.length - 1];
  await expect(page.locator(`[data-mid="${newest.info.id}"]`)).toBeVisible({ timeout: 20_000 });
  const mic = page.getByRole('button', { name: 'push to talk' });
  await token;
  await expect(mic).not.toHaveClass(/opacity-50/, { timeout: 30_000 });
  await page.waitForTimeout(800);
  // the tap that enters hands-free sometimes does not take (a rig entry flake, ~1 in 30); try again while the mic is still push-to-talk
  for (let attempt = 0; attempt < 3; attempt++) {
    await touchTap(page, mic);
    const entered = await page.getByTestId('free-phase').waitFor({ state: 'visible', timeout: 5_000 }).then(() => true, () => false);
    if (entered || !(await mic.isVisible())) break;
  }
  await expect(page.getByTestId('free-phase')).toBeVisible({ timeout: 10_000 });
  await page.waitForTimeout(2_500);
  await agent!.pushTurn(false);
}

/** slice 2 on for this device, before the page loads (nothing in the app sets it) */
async function sliceOn(page: Page) {
  await page.addInitScript(() => localStorage.setItem('oz-slice2', '1'));
}
const speakingNone = (page: Page) => expect(speaking(page)).toHaveCount(0);

test('HD-1: W3 — the "send?" card: shown silently with the word count, gone when withdrawn', async ({ page }) => {
  await sliceOn(page);
  const said = await rig(page, 3);
  await enterHandsFree(page);
  const n = said.length;
  const ans = await agent!.call('send_offer', { on: true, words: 7 });
  expect.soft(ans).toBe('ok');
  await expect(page.getByTestId('send-offer')).toHaveText(/send\? 7 words/, { timeout: 2_000 });
  await page.screenshot({ path: join(SHOTS, 'hold-send-offer-360.png') });
  await page.waitForTimeout(1_000);
  expect(said.length, 'nothing is said aloud').toBe(n);
  await agent!.call('send_offer', { on: false });
  await expect(page.getByTestId('send-offer')).toHaveCount(0, { timeout: 2_000 });
});

const FOUR = 'HD-2 one is the first sentence here. Two is the second sentence here. Three is the third sentence here. Four is the last sentence here.';

test('HD-2: O4 — a turn closed with an answer after a talk-over: the rest is not spoken, ▶ rest on its bubble plays it', async ({ page }) => {
  await sliceOn(page);
  const said = await rig(page, 40);
  await enterHandsFree(page);
  brain.reply(FOUR);
  await expect.poll(() => said.filter((t) => t.includes('HD-2')).length, { timeout: 25_000 }).toBe(1);
  await expect(speaking(page)).toBeVisible({ timeout: 10_000 });
  await page.waitForTimeout(4_500); // some of it is said
  await agent!.pushTurn(true); // real words over it
  await expect(paused(page)).toBeVisible({ timeout: 2_000 });
  await agent!.pushTurn(false, 'answer'); // a question / correction, closed: an answer comes
  await page.waitForTimeout(1_500);
  await speakingNone(page);
  const chip = page.getByTestId('rest-chip');
  await expect(chip, '▶ rest on the old reply\'s bubble').toBeVisible({ timeout: 3_000 });
  await page.screenshot({ path: join(SHOTS, 'hold-rest-chip-360.png') });
  await touchTap(page, chip);
  await expect.poll(() => said.filter((t) => t !== said[0] && FOUR.includes(t.trim().slice(0, 40))).length, { timeout: 10_000, message: 'the rest is said' }).toBe(1);
  const rest = said[said.length - 1];
  console.log(`  [HD-2] rest = ${JSON.stringify(rest)}`);
  expect(FOUR.endsWith(rest.trim()), 'the rest is the end of the old reply').toBe(true);
  expect(rest.length, 'and not all of it').toBeLessThan(FOUR.length);
});

test('HD-2b: a closed talk-over turn that says "resume" (go on) — the old reply goes on, today\'s way', async ({ page }) => {
  await sliceOn(page);
  const said = await rig(page, 40);
  await enterHandsFree(page);
  brain.reply('HD-2b ' + FOUR.slice(6));
  await expect.poll(() => said.filter((t) => t.includes('HD-2b')).length, { timeout: 25_000 }).toBe(1);
  await expect(speaking(page)).toBeVisible({ timeout: 10_000 });
  await agent!.pushTurn(true);
  await expect(paused(page)).toBeVisible({ timeout: 2_000 });
  await agent!.pushTurn(false, 'resume');
  await expect(speaking(page)).toBeVisible({ timeout: 2_000 });
  await expect(page.getByTestId('rest-chip')).toHaveCount(0);
});

test('HD-3: T2 — one soft tone for a reply held ≥ hold when he pauses ≥ 2 s; never over his sound; once per turn', async ({ page }) => {
  await sliceOn(page);
  await page.addInitScript(() => localStorage.setItem('oz-tone-hold-ms', '1500'));
  const said = await rig(page, 5);
  await enterHandsFree(page);
  const tones = () => page.evaluate(() => (window as unknown as { __tones: number[] }).__tones);
  await agent!.pushTurn(true);
  brain.reply('HD-3 reply: waits for you.');
  await expect(page.getByTestId('wants-to-speak')).toBeVisible({ timeout: 25_000 });
  expect(said.filter((t) => t.includes('HD-3'))).toHaveLength(1);
  // he keeps making sound for 4 s (well past the hold): no tone over his voice
  const lastSound = { at: 0 };
  for (let i = 0; i < 8; i++) {
    lastSound.at = await page.evaluate(() => {
      const t = Date.now();
      (window as unknown as { __ozQuiet: { noteSound: () => void } }).__ozQuiet.noteSound();
      return t;
    });
    await page.waitForTimeout(500);
  }
  expect((await tones()).filter((t) => t < lastSound.at + 1_900), 'never over his sound').toHaveLength(0);
  await expect.poll(async () => (await tones()).length, { timeout: 6_000, message: 'one tone after his pause' }).toBeGreaterThan(0);
  const first = (await tones())[0];
  console.log(`  [HD-3] tone ${first - lastSound.at} ms after his last sound; ${(await tones()).length} oscillator starts`);
  expect(first - lastSound.at, 'only once he has paused ≥ 2 s').toBeGreaterThanOrEqual(1_900);
  const n = (await tones()).length;
  expect(n, 'two notes').toBe(2);
  await page.waitForTimeout(4_000);
  expect((await tones()).length, 'once per turn').toBe(n);
  await agent!.pushTurn(false);
});

test('HD-0: not wired by default — a phone on "new" without oz-slice2 ignores the card and the answer: today\'s way', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('oz-conv', 'new')); // "new" does not turn slice 2 on
  const said = await rig(page, 40);
  await enterHandsFree(page);
  expect(await agent!.call('send_offer', { on: true, words: 7 }), 'the phone ignores the card').toBe('ignored');
  await expect(page.getByTestId('send-offer')).toHaveCount(0);
  brain.reply(FOUR.replace('HD-2', 'HD-0'));
  await expect.poll(() => said.filter((t) => t.includes('HD-0')).length, { timeout: 25_000 }).toBe(1);
  await expect(speaking(page)).toBeVisible({ timeout: 10_000 });
  await agent!.pushTurn(true);
  await expect(paused(page)).toBeVisible({ timeout: 2_000 });
  await agent!.pushTurn(false, 'answer'); // a phone with slice 2 would drop the rest here
  await expect(speaking(page), 'the old reply goes on, today\'s way').toBeVisible({ timeout: 2_000 });
  await expect(page.getByTestId('rest-chip')).toHaveCount(0);
});

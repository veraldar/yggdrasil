import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { type Brain, privateLiveKit, serveApp, standInAgent, standInBrain, touchTap } from './fixtures/visibility-rig';

/**
 * A/B 12-24 (brief5b) — the switch "classic | new" on the hands-free dock, and the phone's half of "new" (the duck).
 * "new" is exactly two things — early start (the agent's, DX-6/7) and the duck (T4); the turn-taking fixes hold in both
 * (e2e/turn-fixes.spec.ts). The page IN hands-free on a private LiveKit; the voice agent is a stand-in that says what the
 * real one does (duck, turn_state) and records what the phone tells it (conv_mode).
 *   CV-1 the chip: always on the hands-free dock, `classic` by default, one tap flips it (a one-line toast), it persists on
 *        this device, the agent is told on every flip and with every room
 *   CV-1b flipping mid-reply does not touch the reply
 *   CV-3b flipping the chip while a reply is lowered puts it back to full volume — the page by itself, and the agent's own "off" is taken too
 *   CV-2 an agent from before the switch (no conv_mode): flipping is harmless — hands-free goes on, no error
 *   CV-3 T4 the duck: the agent's `duck` lowers the playing reply to 30 % within 0.3 s, off puts it back; real words pause it
 *        (CV_MODE=classic runs the arm against a classic phone: it must go RED — the phone ignores the duck)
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

const MODE = process.env.CV_MODE === 'classic' ? 'classic' : 'new';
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
    const w = window as unknown as { __plays: number; __els: HTMLMediaElement[]; __ozQuietIgnoreMic: boolean };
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

/** this phone is on `mode` before the page loads (the owner flipped the chip on an earlier visit) */
async function phoneOn(page: Page, mode: 'classic' | 'new') {
  await page.addInitScript((m) => localStorage.setItem('oz-conv', m), mode);
}

test('CV-1: the chip — on the hands-free dock, classic by default, one tap flips it, it persists, the agent is told', async ({ page }) => {
  await rig(page, 40);
  await enterHandsFree(page);
  const chip = page.getByTestId('conv-chip');
  await expect(chip, 'always visible while hands-free is on').toBeVisible();
  await expect(chip).toHaveAttribute('data-conv', 'classic');
  await expect(chip).toContainText('classic');
  await expect(chip).toContainText('new');
  const box = (await chip.boundingBox())!;
  expect(box.x + box.width, 'inside the 360 px column').toBeLessThanOrEqual(360);
  expect(box.height, 'a thumb-sized key').toBeGreaterThanOrEqual(36);
  await page.screenshot({ path: join(SHOTS, 'conv-chip-360-classic.png') });
  await expect.poll(() => agent!.convModes(), { message: 'the agent is told the mode with the room' }).toContain('classic');
  // one tap flips it
  await touchTap(page, chip);
  await expect(chip).toHaveAttribute('data-conv', 'new');
  await expect(page.getByTestId('switch-note'), 'a one-line toast').toHaveText('new conversation rules');
  await page.screenshot({ path: join(SHOTS, 'conv-chip-360-new-toast.png') });
  expect(await stored(page)).toBe('new');
  await expect.poll(() => agent!.convModes(), { message: 'the agent hears the flip' }).toContain('new');
  // …and back
  await page.waitForTimeout(500);
  await touchTap(page, chip);
  await expect(chip).toHaveAttribute('data-conv', 'classic');
  await expect(page.getByTestId('switch-note')).toHaveText('classic');
  expect(await stored(page)).toBe('classic');
  const told = await agent!.convModes();
  expect(told[told.length - 1], 'the last thing the agent heard is the chip').toBe('classic');
  // it persists per device: a fresh page (a reload) starts where it was left
  await touchTap(page, chip);
  await expect(chip).toHaveAttribute('data-conv', 'new');
  await page.reload();
  await expect(page.getByTestId('free-phase').or(page.getByRole('button', { name: 'push to talk' }))).toBeVisible({ timeout: 20_000 });
  expect(await stored(page), 'oz-conv survives a reload').toBe('new');
});

test('CV-1b: flipping the chip mid-reply does not touch the reply', async ({ page }) => {
  const said = await rig(page, 40);
  await enterHandsFree(page);
  brain.reply('CV-1b reply: a long one that keeps playing.');
  await expect.poll(() => said.filter((t) => t.includes('CV-1b')).length, { timeout: 25_000 }).toBe(1);
  await expect(speaking(page)).toBeVisible({ timeout: 10_000 });
  const p0 = await plays(page);
  await touchTap(page, page.getByTestId('conv-chip'));
  await page.waitForTimeout(1_500);
  await expect(speaking(page), 'the reply goes on').toBeVisible();
  expect(await plays(page), 'and is not restarted').toBe(p0);
  await touchTap(page, page.getByTestId('conv-chip')); // leave it classic for the next arm
});

test('CV-2: an agent from before the switch has no conv_mode — flipping the chip is harmless', async ({ page }) => {
  await agent!.convSupport(false); // this room's agent predates the switch: conv_mode = UNSUPPORTED_METHOD
  try {
    await rig(page, 5);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await enterHandsFree(page);
    await touchTap(page, page.getByTestId('conv-chip'));
    await expect(page.getByTestId('conv-chip')).toHaveAttribute('data-conv', 'new');
    await touchTap(page, page.getByTestId('conv-chip'));
    await page.waitForTimeout(1_000);
    await expect(page.getByTestId('free-phase'), 'hands-free goes on').toBeVisible();
    await expect(page.getByText(/voice connection lost|voice connect failed/)).toHaveCount(0);
    expect(errors, 'no uncaught error from a method the agent does not have').toEqual([]);
    // and the old agent's own protocol still works: a turn closes, a reply plays
    await agent!.pushTurn(true);
    await agent!.pushTurn(false);
    expect(await agent!.micMuted(), 'the mic is live').toBe(false);
  } finally {
    await agent!.convSupport(true);
  }
});

test('CV-3: T4 — the agent\'s duck lowers the playing reply to 30 % within 0.3 s; real words pause it, the resume is full', async ({ page }) => {
  await phoneOn(page, MODE);
  const said = await rig(page, 40);
  await enterHandsFree(page);
  brain.reply('CV-3 reply: a long one to talk over.');
  await expect.poll(() => said.filter((t) => t.includes('CV-3')).length, { timeout: 25_000 }).toBe(1);
  await expect(speaking(page)).toBeVisible({ timeout: 10_000 });
  expect(await volume(page), 'full volume before').toBe(1);
  const t0 = Date.now();
  const ans = await agent!.call('duck', { on: true, seq: 1 });
  expect.soft(ans, 'the phone takes the duck').toBe(MODE === 'new' ? 'ok' : 'ignored');
  await expect.poll(() => volume(page), { timeout: 300, message: 'the reply is at 30 % within 0.3 s of the agent saying so' }).toBeCloseTo(0.3, 1);
  console.log(`  [CV-3] duck applied ${Date.now() - t0} ms after the agent's push`);
  await expect(speaking(page), 'still playing, only lower').toBeVisible();
  await agent!.call('duck', { on: false, seq: 2 }); // its echo / a backchannel / noise
  await expect.poll(() => volume(page), { timeout: 1_000, message: 'back to full volume' }).toBe(1);
  // real words: duck, then the turn opens → the reply pauses; "over" → it goes on at full volume
  await agent!.call('duck', { on: true, seq: 3 });
  await agent!.pushTurn(true);
  await expect(paused(page)).toBeVisible({ timeout: 2_000 });
  await agent!.call('duck', { on: false, seq: 4 });
  await agent!.pushTurn(false);
  await expect(speaking(page)).toBeVisible({ timeout: 2_000 });
  expect(await volume(page), 'the resumed reply is at full volume').toBe(1);
});

test('CV-3b: flipping the chip while a reply is lowered puts it back to full volume', async ({ page }) => {
  await phoneOn(page, 'new');
  const said = await rig(page, 40);
  await enterHandsFree(page);
  brain.reply('CV-3b reply: a long one, lowered when the chip is flipped.');
  await expect.poll(() => said.filter((t) => t.includes('CV-3b')).length, { timeout: 25_000 }).toBe(1);
  await expect(speaking(page)).toBeVisible({ timeout: 10_000 });
  expect(await agent!.call('duck', { on: true, seq: 1 })).toBe('ok');
  await expect.poll(() => volume(page), { timeout: 1_000 }).toBeCloseTo(0.3, 1);
  await touchTap(page, page.getByTestId('conv-chip'));
  await expect(page.getByTestId('conv-chip')).toHaveAttribute('data-conv', 'classic');
  await expect.poll(() => volume(page), { timeout: 1_000, message: 'classic: full volume' }).toBe(1);
  await expect(speaking(page), 'and it plays on').toBeVisible();
  expect(await agent!.call('duck', { on: false, seq: 2 }), "the agent's \"off\" is taken in classic").toBe('ok');
  expect(await agent!.call('duck', { on: true, seq: 3 }), 'an "on" is not').toBe('ignored');
  expect(await volume(page)).toBe(1);
});

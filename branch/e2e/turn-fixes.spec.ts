import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { type Brain, privateLiveKit, serveApp, standInAgent, standInBrain, touchTap } from './fixtures/visibility-rig';

/**
 * Turn-taking FIXES 12-24 (brief5b) — the phone's half. The page IN hands-free on a private LiveKit; the voice agent is
 * a stand-in that says what the real one does (voice_command lost_end, turn_state) and records what the phone tells it
 * (line_back). Both hold in every conversation — there is no switch. RED on the live release (the build before them),
 * GREEN on this branch (sim/acceptance/duplex-e2e.sh APP_DIR=<release app> shows it):
 *   TF-1 S2 the quiet gate: a reply released 0.0 s after the owner's last sound starts ≥ 0.4 s after it
 *   TF-2 F1 the agent's lost_end shows the card line and says the line once; never over his open turn;
 *        a page back from the background tells the agent how long it was cut off (line_back)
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

/** the TTS the deck asks for: its text, answered with `secs` of silence; and the time of each play() */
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
    const w = window as unknown as { __plays: number; __playAt: number[]; __ozQuietIgnoreMic: boolean };
    // the fake capture device beeps all the time: the quiet gate reads only the sounds the arm makes itself
    w.__ozQuietIgnoreMic = true;
    w.__plays = 0;
    w.__playAt = [];
    const orig = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (...a: []) {
      w.__plays++;
      w.__playAt.push(Date.now());
      return orig.apply(this, a);
    };
  });
  return said;
}
const plays = (page: Page) => page.evaluate(() => (window as unknown as { __plays: number }).__plays);
const speaking = (page: Page) => page.getByRole('status', { name: 'speaking' });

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

test('TF-1: S2 — a reply starts 0.4 s after the owner\'s last sound, not before', async ({ page }) => {
  const said = await rig(page, 5);
  await enterHandsFree(page);
  await agent!.pushTurn(true); // he is talking: the reply is made and held
  brain.reply('TF-1 reply: made while you talk.');
  await expect(page.getByTestId('wants-to-speak')).toBeVisible({ timeout: 25_000 });
  expect(said.filter((t) => t.includes('TF-1'))).toHaveLength(1);
  const p0 = await plays(page);
  // the owner's last sound is NOW; his turn closes at the same moment (the agent pushes it)
  const soundAt = await page.evaluate(() => {
    const w = window as unknown as { __ozQuiet?: { noteSound: () => void } };
    const t = Date.now();
    w.__ozQuiet?.noteSound(); // (the build before the fix has no gate and no hook: the arm then measures from now)
    return t;
  });
  await agent!.pushTurn(false);
  await expect.poll(() => plays(page), { timeout: 3_000 }).toBeGreaterThan(p0);
  const startedAt = await page.evaluate(() => {
    const a = (window as unknown as { __playAt: number[] }).__playAt;
    return a[a.length - 1];
  });
  const lag = startedAt - soundAt;
  console.log(`  [TF-1] the reply started ${lag} ms after the owner's last sound`);
  expect(lag, 'it never steps on the tail of his last sound: ≥ 0.4 s (a 30 ms margin for the clock of the RPC)').toBeGreaterThanOrEqual(370);
  await expect(speaking(page)).toBeVisible();
});

test('TF-2: F1 — the agent\'s "lost the end" shows the card line and says it once; never over his open turn; a page back from the background is told', async ({ page }) => {
  const said = await rig(page, 3);
  await enterHandsFree(page);
  const ans = await agent!.call('voice_command', { cmd: 'lost_end', lang: 'en' });
  expect.soft(ans, 'the phone takes it').toBe('ok');
  await expect(page.getByTestId('switch-note'), 'the card says it').toHaveText('lost the end of that', { timeout: 3_000 });
  await expect.poll(() => said.filter((t) => /lost the end/i.test(t)).length, { timeout: 5_000, message: 'and the line is said, once' }).toBe(1);
  await page.waitForTimeout(1_500);
  expect(said.filter((t) => /lost the end/i.test(t))).toHaveLength(1);
  await page.screenshot({ path: join(SHOTS, 'fix-lost-end-360.png') });
  // his turn is open (he started again): the card line only, nothing said over his voice
  await expect(speaking(page)).toHaveCount(0, { timeout: 10_000 });
  await agent!.pushTurn(true);
  const n = said.length;
  await agent!.call('voice_command', { cmd: 'lost_end', lang: 'en' });
  await expect(page.getByTestId('switch-note')).toHaveText('lost the end of that');
  await page.waitForTimeout(1_200);
  expect(said.length, 'nothing is said over his open turn').toBe(n);
  await agent!.pushTurn(false);
  // the page was in the background for 1.4 s: back, it tells the agent (cut_ms)
  const before = (await agent!.lineBacks()).length;
  await page.evaluate(async () => {
    const hide = (v: boolean) => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => v });
      document.dispatchEvent(new Event('visibilitychange'));
    };
    hide(true);
    await new Promise((r) => setTimeout(r, 1_400));
    hide(false);
  });
  await page.waitForTimeout(1_000);
  const lb = await agent!.lineBacks();
  expect(lb.length, 'the agent is told the page was cut off').toBe(before + 1);
  expect(lb[lb.length - 1]?.why).toBe('background');
  expect(lb[lb.length - 1]?.cut_ms).toBeGreaterThanOrEqual(1_300);
});

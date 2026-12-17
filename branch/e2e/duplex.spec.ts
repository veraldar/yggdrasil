import { expect, test, type Page } from '@playwright/test';
import { type Brain, privateLiveKit, serveApp, standInAgent, standInBrain, touchTap } from './fixtures/visibility-rig';

/**
 * DUPLEX 12-17 — hands-free where nothing shuts the owner's mic (spec voice-duplex-spec.md rev 2).
 * The page IN hands-free on a private LiveKit; the voice agent is a stand-in that pushes what the
 * real one does (turn_state, free_state) and the room's view of the owner's mic is recorded: any
 * mute is a cut mid-sentence. Red on the live release (B1/B2 of 12-16), green on fix-duplex-voice:
 *   DX-1 a long turn is open while a run starts and a reply lands: the mic is never muted, the reply
 *        is synthesized (card: synthesizing → wants to speak) but nothing plays; "over" (free_state
 *        + turn closed) → it plays within ~1 s; the mic stays live; the next words hold the next reply
 *   DX-2 D1: a reply playing, the owner's real words open the turn → it pauses (no push for echo →
 *        no pause), stays paused through silence (D2), goes on at "over"
 *   DX-3 the tap on the bars while a turn is open sends it and never mutes
 *   DX-4 D3: ▶ on the "wants to speak" card plays it now, the open turn does not pause it again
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

/** every TTS request the deck makes: its text, answered after `delayMs` with `secs` of silence */
async function recordSpeech(page: Page, secs: number, delayMs = 0) {
  const said: string[] = [];
  await page.route('**/api/tts/stream', async (route) => {
    try {
      said.push(String(JSON.parse(route.request().postData() || '{}').text || ''));
    } catch {
      said.push('?');
    }
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    await route.fulfill({
      status: 200,
      headers: { 'content-type': 'application/octet-stream', 'x-sample-rate': '24000' },
      body: Buffer.alloc(Math.round(24_000 * 2 * secs)),
    });
  });
  // audio the page starts: every play() of a media element, counted (any build of the page)
  await page.addInitScript(() => {
    const w = window as unknown as { __plays: number };
    w.__plays = 0;
    const orig = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (...a: []) {
      w.__plays++;
      return orig.apply(this, a);
    };
  });
  return said;
}
const plays = (page: Page) => page.evaluate(() => (window as unknown as { __plays: number }).__plays);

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
  await page.waitForTimeout(2_500);
  await agent!.pushTurn(false);
}
const mutes = async () => (await agent!.micEvents()).filter((e) => e.muted).length;
const speaking = (page: Page) => page.getByRole('status', { name: 'speaking' });
const paused = (page: Page) => page.getByRole('status', { name: 'paused' });

test('DX-1: a turn is open while a run starts and a reply lands — the mic is never shut, the reply waits, "over" plays it', async ({ page }) => {
  const said = await recordSpeech(page, 3, 1_200);
  await enterHandsFree(page);
  const m0 = await mutes();
  const p0 = await plays(page); // the page unlocks its audio once with a silent play: the baseline
  await agent!.pushTurn(true); // the owner is mid-sentence: the agent holds words, no "over"
  await page.waitForTimeout(600);
  // a report wakes MAIN: a run starts nobody here sent
  const run = brain.startTurn('DX-1 reply: the report is read, the handoff is ready.');
  await expect(page.getByTestId('working-row')).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(2_500);
  expect.soft(await agent!.micMuted(), 'the mic is live while a run starts over the open turn').toBe(false);
  brain.endTurn(run); // …and its reply lands while he still talks
  await expect.soft.poll(() => said.filter((t) => t.includes('DX-1')).length, { timeout: 20_000, message: 'the reply is synthesized while the turn is open (R3)' }).toBe(1);
  await expect.soft(page.getByTestId('synthesizing'), 'the card says synthesizing').toBeVisible({ timeout: 5_000 });
  await expect.soft(page.getByTestId('wants-to-speak'), 'then "wants to speak"').toBeVisible({ timeout: 15_000 });
  expect.soft(await plays(page), 'nothing plays into the open turn (R2)').toBe(p0);
  await page.waitForTimeout(3_000);
  expect.soft(await plays(page), 'and it keeps waiting through his pause (D2)').toBe(p0);
  expect.soft(await agent!.micMuted(), 'the mic is live while it waits').toBe(false);
  // "over": the agent's free_state, then the turn closes
  await agent!.freeState('processing');
  await page.waitForTimeout(500);
  expect.soft(await agent!.micMuted(), 'free_state after "over" never shuts the mic (B1)').toBe(false);
  expect.soft(await plays(page), 'free_state alone plays nothing').toBe(p0);
  await agent!.pushTurn(false);
  await expect.soft.poll(() => plays(page), { timeout: 1_500, message: 'the held reply plays within ~1 s of "over"' }).toBeGreaterThan(p0);
  await expect.soft(speaking(page)).toBeVisible({ timeout: 3_000 });
  expect.soft(await agent!.micMuted(), 'the mic stays live while it speaks (B2)').toBe(false);
  // the reply ends; he talks again: a new turn, and the next reply is held again
  await expect(speaking(page)).toHaveCount(0, { timeout: 8_000 });
  await agent!.pushTurn(true);
  brain.reply('DX-1 second reply: a follow-up.');
  await expect.soft.poll(() => said.filter((t) => t.includes('second reply')).length, { timeout: 25_000 }).toBe(1);
  const p1 = await plays(page);
  await page.waitForTimeout(2_000);
  expect.soft(await plays(page), 'the second reply waits for the next "over" too').toBe(p1);
  await agent!.pushTurn(false);
  expect.soft(await mutes() - m0, 'not one mute of the owner\'s mic in the whole scenario').toBe(0);
});

test('DX-2: D1 — real words over a playing reply pause it; silence keeps it waiting; "over" goes on', async ({ page }) => {
  const said = await recordSpeech(page, 40);
  await enterHandsFree(page);
  const m0 = await mutes();
  brain.reply('DX-2 reply: a long one.');
  await expect.poll(() => said.filter((t) => t.includes('DX-2')).length, { timeout: 25_000 }).toBe(1);
  await expect(speaking(page)).toBeVisible({ timeout: 10_000 });
  await page.waitForTimeout(2_500); // its own echo reaches the agent: it pushes nothing, the deck plays on
  await expect(speaking(page), 'no push for echo → no pause').toBeVisible();
  const t0 = Date.now();
  await agent!.pushTurn(true); // real words (not its echo): the agent opens the turn
  await expect(paused(page), 'the reply pauses').toBeVisible({ timeout: 1_500 });
  console.log(`  [DX-2] paused ${Date.now() - t0} ms after the turn opened`);
  await page.waitForTimeout(3_500);
  await expect(paused(page), 'silence without "over" keeps it waiting (D2)').toBeVisible();
  expect.soft(await agent!.micMuted()).toBe(false);
  await agent!.pushTurn(false); // "over"
  await expect(speaking(page), 'it goes on after his over').toBeVisible({ timeout: 1_500 });
  expect.soft(await mutes() - m0).toBe(0);
});

test('DX-3: the tap on the bars while a turn is open sends it and never shuts the mic', async ({ page }) => {
  await recordSpeech(page, 3);
  await enterHandsFree(page);
  const m0 = await mutes();
  await agent!.pushTurn(true);
  await page.waitForTimeout(500);
  await touchTap(page, page.getByTestId('free-strip'));
  await expect.poll(() => agent!.commits(), { timeout: 8_000 }).toBe(1);
  await page.waitForTimeout(2_500);
  expect.soft(await agent!.micMuted(), 'the tap-send never mutes (B)').toBe(false);
  await expect.soft(page.getByTestId('free-exit'), 'the red ■ is there in every state').toBeVisible();
  await agent!.pushTurn(false);
  expect.soft(await mutes() - m0).toBe(0);
});

test('DX-4: D3 — ▶ on "wants to speak" plays it now; the open turn does not pause it', async ({ page }) => {
  const said = await recordSpeech(page, 30);
  await enterHandsFree(page);
  const p0 = await plays(page);
  await agent!.pushTurn(true);
  brain.reply('DX-4 reply: play me now.');
  await expect.soft(page.getByTestId('wants-to-speak')).toBeVisible({ timeout: 25_000 });
  expect(said.filter((t) => t.includes('DX-4'))).toHaveLength(1);
  expect.soft(await plays(page)).toBe(p0);
  await page.getByTestId('want-play').click();
  await expect(speaking(page), 'plays at once').toBeVisible({ timeout: 3_000 });
  await agent!.pushTurn(false);
  await agent!.pushTurn(true); // his words go on in his turn
  await page.waitForTimeout(2_500);
  await expect(speaking(page), 'his open turn does not pause what he chose to hear').toBeVisible();
  await agent!.pushTurn(false);
});

test('DX-5: the turn opens WHILE the reply is being made — it is held at its first audio, not played into the open turn', async ({ page }) => {
  const said = await recordSpeech(page, 3, 4_000); // the speech server takes 4 s
  await enterHandsFree(page);
  const p0 = await plays(page);
  await agent!.pushTurn(false);
  brain.reply('DX-5 reply: made while you start to talk.');
  await expect.poll(() => said.filter((t) => t.includes('DX-5')).length, { timeout: 20_000 }).toBe(1);
  await page.waitForTimeout(800);
  await agent!.pushTurn(true); // he starts talking during the synthesis
  await expect.soft(page.getByTestId('wants-to-speak'), 'held when its audio arrives').toBeVisible({ timeout: 15_000 });
  expect.soft(await plays(page), 'nothing played into his turn').toBe(p0);
  await agent!.pushTurn(false);
  await expect.soft.poll(() => plays(page), { timeout: 1_500 }).toBeGreaterThan(p0);
});

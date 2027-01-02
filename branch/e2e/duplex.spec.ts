import { expect, test, type Page } from '@playwright/test';
import { type Brain, message, privateLiveKit, serveApp, standInAgent, standInBrain, touchTap } from './fixtures/visibility-rig';

/**
 * DUPLEX 12-17 — hands-free where nothing shuts the owner's mic (spec voice-duplex-spec.md rev 2). That holds on
 * "new"; on "classic" (the default here) a turn they sent turns the mic off until the reply is over (lib/hf-mute.ts,
 * e2e/hf-mute.spec.ts): the scenarios that talk over the reply after "over" tap the mic on first (tapMicOn).
 * The page IN hands-free on a private LiveKit; the voice agent is a stand-in that pushes what the
 * real one does (turn_state, free_state) and the room's view of the owner's mic is recorded: any
 * mute is a cut mid-sentence. Red on the live release (B1/B2 of 12-16), green on fix-duplex-voice:
 *   DX-1 a long turn is open while a run starts and a reply lands: the mic is not muted by them, the reply
 *        is synthesized (card: synthesizing → wants to speak) but nothing plays; "over" (free_state
 *        + turn closed) → it plays within ~1 s; the mic stays live ("classic": off until the reply is over);
 *        the next words hold the next reply
 *   DX-2 D1: a reply playing, the owner's real words open the turn → it pauses (no push for echo →
 *        no pause), stays paused through silence (D2), goes on at "over"
 *   DX-3 the tap on the bars while a turn is open sends it and never mutes ("classic": the mic goes off)
 *   DX-4 D3: ▶ on the "wants to speak" card plays it now, the open turn does not pause it again
 *   DX-5 the turn opens while the reply is being made: held at its first audio
 *   DX-6 EARLY-START SPEECH (12-23): a reply streams — the agent forwards its first sentence while the run is
 *        still going; it is spoken BEFORE the run completes, the second sentence's audio is asked for ahead,
 *        and when the run ends only the rest follows: every sentence once, none lost, the mic never shut.
 *        (DX_EARLY=off turns the phone's switch off: this arm must then go RED — nothing before the end)
 *   DX-7 the switch off (oz-early-speech=0): today's behaviour verbatim — the whole reply, once, at the end
 *   DX-8 the owner's turn is open while the early sentence lands: held, "wants to speak", ▶ plays it
 *   DX-9 a finished reply still waits to be said (two runs back to back, the tap case): the newer reply's early sentence
 *        does not start ahead of it — oldest first, each once, none lost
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
// a red scenario prints what the page itself logged (voice / tts events), newest last
test.afterEach(async ({ page }, info) => {
  if (info.status === 'passed' || !process.env.DX_DIAG) return;
  const ev = await page.evaluate(() => JSON.parse(localStorage.getItem('oz-diag') || '[]')).catch(() => []);
  const t0 = ev[0]?.t || 0;
  console.log((ev as { t: number; kind: string; msg: string }[]).filter((e) => /voice|tts|busy|net-fail|error|console/.test(e.kind)).slice(-40).map((e) => `  ${((e.t - t0) / 1000).toFixed(1)}s ${e.kind}: ${e.msg}`).join('\n'));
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
    // S2 (lib/quiet-gate.ts): the fake capture device beeps all the time — the rig says when the room is quiet
    (window as unknown as { __ozQuietIgnoreMic?: boolean }).__ozQuietIgnoreMic = true;
    (window as unknown as { __ozRig?: boolean }).__ozRig = true; // the page then hands the specs its LiveKit room (window.__ozRoom)
    // every oscillator the page starts = a note of one of its own cues (lib/tone.ts): a tick is one, a two-note cue two
    const w = window as unknown as { __plays: number; __notes: number[] };
    w.__notes = [];
    const oscStart = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (...a: [number?]) {
      w.__notes.push(Date.now());
      return oscStart.apply(this, a);
    };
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
  // the tap that enters hands-free sometimes does not take (a rig entry flake, ~1 in 30); try again while the mic is still push-to-talk
  for (let attempt = 0; attempt < 3; attempt++) {
    await touchTap(page, mic);
    const entered = await page.getByTestId('free-phase').waitFor({ state: 'visible', timeout: 5_000 }).then(() => true, () => false);
    if (entered || !(await mic.isVisible())) break;
    // a loaded machine can take a tap for a hold, which sends a turn: let its "working" end first, or the
    // next tap enters mid-run and the reply before this test's own is read first
    await expect(page.getByTestId('working-row')).toHaveCount(0, { timeout: 15_000 });
  }
  await expect(page.getByTestId('free-phase')).toBeVisible({ timeout: 10_000 });
  await page.waitForTimeout(2_500);
  await agent!.pushTurn(false);
}
const mutes = async () => (await agent!.micEvents()).filter((e) => e.muted).length;
const speaking = (page: Page) => page.getByRole('status', { name: 'speaking' });
const bars = (page: Page) => page.getByTestId('free-strip');
/** how often the owner's mic left the room: a mic that is off is released, not muted */
const releases = async () => (await agent!.micPubs()).filter((e) => !e.on).length;
/** "classic": "over" turned the mic off — to talk over what follows they tap the bars first */
async function tapMicOn(page: Page) {
  await expect(bars(page)).toHaveAttribute('data-mic', 'off');
  await touchTap(page, bars(page));
  await expect(bars(page)).toHaveAttribute('data-mic', 'on', { timeout: 5_000 });
}
/** the mic hears his voice (the fake capture device only beeps, and the page is told to ignore it) */
const heSpeaks = (page: Page) => page.evaluate(() => (window as unknown as { __ozQuiet: { noteSound: () => void } }).__ozQuiet.noteSound());
const paused = (page: Page) => page.getByRole('status', { name: 'paused' });

for (const c of ['classic', 'new'] as const)
test(`DX-1 ${c}: a turn is open while a run starts and a reply lands — the mic stays on, the reply waits, "over" plays it`, async ({ page }) => {
  await conv(page, c);
  const said = await recordSpeech(page, 3, 1_200);
  await enterHandsFree(page);
  const m0 = await mutes();
  const r0 = await releases();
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
  // (the room learns of a released mic only after a renegotiation: wait for it, not for a fixed moment)
  if (c === 'classic') await expect.soft.poll(() => agent!.micMuted(), { timeout: 3_000, message: 'classic: "over" releases the mic' }).toBeNull();
  else {
    expect.soft(await agent!.micMuted(), 'free_state after "over" never shuts the mic (B1)').toBe(false);
    expect.soft(await plays(page), 'free_state alone plays nothing').toBe(p0);
  }
  await agent!.pushTurn(false);
  await expect.soft.poll(() => plays(page), { timeout: 1_500, message: 'the held reply plays within ~1 s of "over"' }).toBeGreaterThan(p0);
  await expect.soft(speaking(page)).toBeVisible({ timeout: 3_000 });
  expect.soft(await agent!.micMuted(), c === 'classic' ? 'classic: off while it speaks' : 'the mic stays live while it speaks (B2)').toBe(c === 'classic' ? null : false);
  // the reply ends; he talks again: a new turn, and the next reply is held again
  await expect(speaking(page)).toHaveCount(0, { timeout: 8_000 });
  await expect(bars(page), 'the reply is over: the mic is on').toHaveAttribute('data-mic', 'on', { timeout: 5_000 });
  await agent!.pushTurn(true);
  brain.reply('DX-1 second reply: a follow-up.');
  await expect.soft.poll(() => said.filter((t) => t.includes('second reply')).length, { timeout: 25_000 }).toBe(1);
  const p1 = await plays(page);
  await page.waitForTimeout(2_000);
  expect.soft(await plays(page), 'the second reply waits for the next "over" too').toBe(p1);
  await agent!.pushTurn(false);
  expect.soft(await mutes() - m0, 'not one mute of the owner\'s mic in the whole scenario').toBe(0);
  expect.soft(await releases() - r0, 'times the mic left the room').toBe(c === 'classic' ? 1 : 0);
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

test('DX-2b: his turn opens and closes again at once over a playing reply — the reply is not left paused', async ({ page }) => {
  const said = await recordSpeech(page, 60);
  await enterHandsFree(page);
  brain.reply('DX-2b reply: a long one.');
  await expect.poll(() => said.filter((t) => t.includes('DX-2b')).length, { timeout: 25_000 }).toBe(1);
  await expect(speaking(page)).toBeVisible({ timeout: 10_000 });
  const stuck: number[] = [];
  for (let i = 0; i < 20; i++) {
    await Promise.all([agent!.pushTurn(true), agent!.pushTurn(false)]);
    await page.waitForTimeout(500);
    if (await paused(page).isVisible()) {
      stuck.push(i);
      await expect(speaking(page), 'the 3 s query lets it go on').toBeVisible({ timeout: 8_000 });
    }
  }
  expect(stuck, 'pairs that left the reply paused under a closed turn').toEqual([]);
  // and a turn that stays open still pauses it
  await agent!.pushTurn(true);
  await expect(paused(page)).toBeVisible({ timeout: 1_500 });
  await agent!.pushTurn(false);
  await expect(speaking(page)).toBeVisible({ timeout: 1_500 });
});

for (const c of ['classic', 'new'] as const)
test(`DX-3 ${c}: the tap on the bars while a turn is open sends it — the mic ${c === 'classic' ? 'goes off' : 'is never shut'}`, async ({ page }) => {
  await conv(page, c);
  await recordSpeech(page, 3);
  await enterHandsFree(page);
  const m0 = await mutes();
  const r0 = await releases();
  const c0 = await agent!.commits();
  await agent!.pushTurn(true);
  await page.waitForTimeout(500);
  await touchTap(page, page.getByTestId('free-strip'));
  await expect.poll(() => agent!.commits(), { timeout: 8_000 }).toBe(c0 + 1);
  await page.waitForTimeout(2_500);
  expect.soft(await agent!.micMuted(), c === 'classic' ? 'classic: the tap-send releases the mic' : 'the tap-send never mutes (B)').toBe(c === 'classic' ? null : false);
  await expect.soft(page.getByTestId('free-exit'), 'the red ■ is there in every state').toBeVisible();
  await agent!.pushTurn(false);
  expect.soft(await mutes() - m0).toBe(0);
  expect.soft(await releases() - r0, 'times the mic left the room').toBe(c === 'classic' ? 1 : 0);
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

test('DX-28: the push that says his turn opened is lost once — it is sent again while the reply is being made, and the reply is held', async ({ page }) => {
  const said = await recordSpeech(page, 3, 4_000); // the speech server takes 4 s: the second push has the time
  await enterHandsFree(page);
  const p0 = await plays(page);
  await agent!.pushTurn(false);
  brain.reply('DX-28 reply: made while you start to talk.');
  await expect.poll(() => said.filter((t) => t.includes('DX-28')).length, { timeout: 20_000 }).toBe(1);
  await page.waitForTimeout(500);
  await agent!.loseTurns(1, process.env.DX_RESEND !== 'off'); // DX_RESEND=off: the agent of before — this arm goes RED
  try {
    expect(await agent!.pushTurn(true), 'one push was lost').toBe(1);
    await expect(page.getByTestId('wants-to-speak'), 'held when its audio arrives').toBeVisible({ timeout: 10_000 });
    expect(await plays(page), 'nothing played into his turn').toBe(p0);
  } finally {
    await agent!.loseTurns(0);
    await agent!.pushTurn(false);
  }
  await expect.poll(() => plays(page), { timeout: 1_500 }).toBeGreaterThan(p0);
});

// ── DX-6…8 early-start speech ────────────────────────────────────────────────────────────────────
const EARLY_OFF = process.env.DX_EARLY === 'off';
/** the replies of the scenarios before this one are in the shared stand-in brain's transcript: on this fresh page they
 *  read as unheard, and a finished reply that waits to be said goes BEFORE a newer reply's early start (as it always did) */
async function allHeard(page: Page) {
  await page.evaluate(() => localStorage.setItem('oz-heard', JSON.stringify({ main: Date.now(), [location.pathname.split('/').pop() || '']: Date.now() })));
  // the next message must be LATER than the mark: stamped in the same millisecond it counts as heard already
  // (DX-24a: the guard then left message 1 out of its count)
  await page.waitForTimeout(20);
}
async function earlySwitchOff(page: Page) {
  await page.addInitScript(() => localStorage.setItem('oz-early-speech', '0'));
}

for (const c of ['classic', 'new'] as const)
test(`DX-6 ${c}: a streaming reply — its first sentence is spoken before the run completes; the rest follows once`, async ({ page }) => {
  await conv(page, c);
  if (EARLY_OFF) await earlySwitchOff(page);
  const said = await recordSpeech(page, 3, 500);
  await enterHandsFree(page);
  await allHeard(page);
  const m0 = await mutes();
  const r0 = await releases();
  const p0 = await plays(page);
  const S1 = 'DX-6 first sentence is ready.';
  const S2 = 'The second sentence follows it.';
  const S3 = 'And the closing tail comes last.';
  // "over": the agent commits the turn, the brain starts the run (it will write for ~14 s, tools between)
  await agent!.freeState('processing');
  await agent!.pushTurn(false);
  const run = brain.startTurn('');
  await expect(page.getByTestId('working-row')).toBeVisible({ timeout: 15_000 });
  const t0 = Date.now();
  expect.soft(await agent!.early('T6', 1, S1), 'the phone takes the early sentence').toBe(EARLY_OFF ? 'ignored' : 'ok');
  let firstSound = -1;
  await expect
    .poll(async () => ((await plays(page)) > p0 ? (firstSound = Date.now() - t0) : -1), {
      timeout: 6_000,
      message: 'the first sentence is spoken while the run is still being written',
    })
    .toBeGreaterThan(0)
    .catch((e) => {
      if (!EARLY_OFF) throw e;
    });
  if (EARLY_OFF) {
    // red proof of the arm: nothing is said before the run ends
    expect(firstSound, 'EARLY off: no sound before the run ends').toBeGreaterThan(0);
    return;
  }
  console.log(`  [DX-6] first sound ${firstSound} ms after the first sentence arrived — the run is still going`);
  expect.soft(said.filter((t) => t.includes('DX-6 first'))).toHaveLength(1);
  // the second sentence lands while the first plays: its audio is asked for AHEAD (no gap between units)
  expect(await agent!.early('T6', 2, S2)).toBe('ok');
  await expect.poll(() => said.filter((t) => t.includes('second sentence')).length, { timeout: 5_000, message: 'the next unit is synthesized while the first plays' }).toBe(1);
  await expect(speaking(page)).toBeVisible();
  // the first unit ends (3 s), the second plays (3 s): the run is STILL going — the strip keeps working
  await page.waitForTimeout(3_400);
  await expect(page.getByTestId('working-row'), 'the run is still being written: working stays honest').toBeVisible();
  await page.waitForTimeout(3_200);
  expect.soft(await agent!.micMuted(), c === 'classic' ? 'classic: off since "over", while the reply is made and said' : 'the mic stays live').toBe(c === 'classic' ? null : false);
  // the agent strips the echo of ALL the units said so far (a unit's recognition comes back after the next one began)
  const ds = (await agent!.deckStates()).filter((d) => d.speaking && d.text);
  expect.soft(ds.length, 'deck_state told the agent its words').toBeGreaterThan(0);
  expect.soft(ds[ds.length - 1]?.text || '', 'the last deck_state carries the words of both units').toMatch(/first sentence[\s\S]*second sentence/);
  // the run ends: the brain stores the whole reply; only the tail is said, once
  const tEnd = Date.now();
  brain.endTurn(run, `${S1} ${S2} ${S3}`);
  await expect.poll(() => said.filter((t) => t.includes('closing tail')).length, { timeout: 15_000, message: 'the tail is said after the run ends' }).toBe(1);
  console.log(`  [DX-6] run ended ${tEnd - t0} ms after the first sentence; the tail was asked for ${Date.now() - tEnd} ms later`);
  await expect(speaking(page)).toHaveCount(0, { timeout: 12_000 });
  await page.waitForTimeout(1_500);
  expect(said.filter((t) => /first sentence/.test(t)), 'sentence 1 once').toHaveLength(1);
  expect(said.filter((t) => /second sentence/.test(t)), 'sentence 2 once').toHaveLength(1);
  expect(said.filter((t) => /closing tail/.test(t)), 'sentence 3 once').toHaveLength(1);
  expect(said.filter((t) => /DX-6|second sentence|closing tail/.test(t)).join(' | ')).not.toMatch(/first sentence[\s\S]*first sentence/);
  expect(said.some((t) => /first sentence/.test(t) && /closing tail/.test(t)), 'no unit repeats an earlier one').toBe(false);
  expect(said.some((t) => /feel|calm/i.test(t)), 'no plan in the words').toBe(false);
  expect.soft(await mutes() - m0, 'not one mute of the owner\'s mic').toBe(0);
  expect.soft(await releases() - r0, 'times the mic left the room').toBe(c === 'classic' ? 1 : 0);
  await expect(bars(page), 'the whole reply is said: the mic is on').toHaveAttribute('data-mic', 'on', { timeout: 5_000 });
  // the mic is back and nothing replays on the next idle
  const n = said.length;
  await page.waitForTimeout(3_000);
  expect(said.length, 'nothing is said again').toBe(n);
});

test('DX-7: the switch off (oz-early-speech=0) is today — nothing before the end, then the whole reply once', async ({ page }) => {
  await earlySwitchOff(page);
  const said = await recordSpeech(page, 3, 500);
  await enterHandsFree(page);
  await allHeard(page);
  const p0 = await plays(page);
  await agent!.freeState('processing');
  await agent!.pushTurn(false);
  const run = brain.startTurn('');
  await expect(page.getByTestId('working-row')).toBeVisible({ timeout: 15_000 });
  expect(await agent!.early('T7', 1, 'DX-7 early sentence.')).toBe('ignored');
  await page.waitForTimeout(3_000);
  expect(said.filter((t) => t.includes('DX-7'))).toHaveLength(0);
  expect(await plays(page), 'no sound before the run ends').toBe(p0);
  brain.endTurn(run, 'DX-7 early sentence. And the rest of it.');
  await expect.poll(() => said.filter((t) => t.includes('DX-7')).length, { timeout: 15_000 }).toBe(1);
  expect(said.find((t) => t.includes('DX-7'))).toBe('DX-7 early sentence. And the rest of it.');
});

test('DX-8: the owner is talking when the early sentence lands — held, "wants to speak", ▶ plays it; the rest follows after', async ({ page }) => {
  const said = await recordSpeech(page, 3, 300);
  await enterHandsFree(page);
  await allHeard(page);
  const p0 = await plays(page);
  await agent!.pushTurn(true); // he is already saying his next turn
  const run = brain.startTurn('');
  await agent!.freeState('processing');
  await tapMicOn(page); // he goes on talking: the mic is on again by his tap
  await page.waitForTimeout(500);
  expect(await agent!.early('T8', 1, 'DX-8 held sentence.')).toBe('ok');
  await expect(page.getByTestId('wants-to-speak')).toBeVisible({ timeout: 15_000 });
  expect(await plays(page), 'nothing plays into his open turn').toBe(p0);
  await page.getByTestId('want-play').click();
  await expect(speaking(page)).toBeVisible({ timeout: 3_000 });
  await agent!.pushTurn(false);
  brain.endTurn(run, 'DX-8 held sentence. Then the end.');
  await expect.poll(() => said.filter((t) => t.includes('Then the end')).length, { timeout: 15_000 }).toBe(1);
  expect(said.filter((t) => t.includes('held sentence'))).toHaveLength(1);
});

test('DX-9: a finished reply waits to be said — the newer reply\'s early sentence does not start ahead of it', async ({ page }) => {
  const said = await recordSpeech(page, 2, 300);
  await enterHandsFree(page);
  await allHeard(page);
  await agent!.freeState('processing');
  await agent!.pushTurn(false);
  // run A finished while run B (queued behind it) is going: A's reply is in the transcript, no idle yet
  const t = Math.max(Date.now(), (brain.state.msgs[brain.state.msgs.length - 1]?.info.time.created || 0) + 1);
  brain.state.msgs.push(message(brain.state.msgs.length, 'assistant', 'DX-9 older reply first.', t, true));
  const run = brain.startTurn('');
  await expect(page.getByTestId('working-row')).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(2_500); // the poll shows A's reply
  expect(await agent!.early('T9', 1, 'DX-9 newer reply second.'), 'the newer early sentence waits behind the finished reply').toBe('ignored');
  await page.waitForTimeout(1_000);
  expect(said.filter((x) => x.includes('DX-9')), 'nothing is said while the run goes on').toHaveLength(0);
  brain.endTurn(run, 'DX-9 newer reply second.');
  await expect.poll(() => said.filter((x) => x.includes('DX-9')).length, { timeout: 25_000 }).toBe(2);
  await page.waitForTimeout(6_000);
  const nine = said.filter((x) => x.includes('DX-9'));
  expect(nine, 'oldest first, each once').toEqual(['DX-9 older reply first.', 'DX-9 newer reply second.']);
});

// ── DX-15: replay R2 (12-25): his words land in the gap between two units of a reply that was already playing ──────────────
test('DX-15: his words come while the next unit of a playing early reply is being made — it pauses (not "wants to speak"), and goes on at "over"', async ({ page }) => {
  const said = await recordSpeech(page, 3, 1_500);
  await enterHandsFree(page);
  await allHeard(page);
  await agent!.freeState('processing');
  await agent!.pushTurn(false);
  await tapMicOn(page);
  const run = brain.startTurn('');
  await expect(page.getByTestId('working-row')).toBeVisible({ timeout: 15_000 });
  expect(await agent!.early('T15', 1, 'DX-15 one is playing.')).toBe('ok');
  await expect(speaking(page)).toBeVisible({ timeout: 8_000 });
  // unit 1 is said; the next sentence of the same reply lands after it (the model was slow): its audio is made from
  // scratch, and his words open the turn while that is going on
  await expect(speaking(page)).toBeHidden({ timeout: 12_000 });
  expect(await agent!.early('T15', 2, 'DX-15 two follows it.')).toBe('ok');
  await expect.poll(() => said.filter((t) => t.includes('two follows')).length, { timeout: 15_000 }).toBe(1);
  await agent!.pushTurn(true);
  await expect(paused(page), 'the reply was playing a moment ago: it pauses under his words').toBeVisible({ timeout: 8_000 });
  await expect(page.getByTestId('wants-to-speak'), 'not the "wants to speak" card of a reply that never started').toHaveCount(0);
  await page.waitForTimeout(1_000);
  await expect(paused(page), 'silence without "over" keeps it paused').toBeVisible();
  await agent!.pushTurn(false);
  await expect(speaking(page), 'at "over" it goes on').toBeVisible({ timeout: 5_000 });
  brain.endTurn(run, 'DX-15 one is playing. DX-15 two follows it.');
  await expect.poll(() => said.filter((t) => t.includes('DX-15')).length, { timeout: 20_000 }).toBeGreaterThan(1);
});

// ── DX-16: replay c05 final pass (12-25): the early reply the owner talked over never matches its finished reply ────────
// The first reply's early sentence is said, he talks over it (turn opens, reply pauses), says "over"; the first reply's
// finished text does not read as the continuation of what was said (the recogniser-side shaping differs), so that early reply
// stays unfinished and busy: the new turn's early sentences are refused and its finished reply was matched against the old
// reply's words as "none" (8 s wait, or never spoken). The new reply wins: the old rest is dropped, the new one is said whole.
test('DX-16: talked over, the old early reply never finishes — the new reply is said at once and whole, the old rest is dropped', async ({ page }) => {
  const said = await recordSpeech(page, 3, 300);
  const at: Record<string, number> = {};
  page.on('request', (r) => {
    if (!r.url().includes('/api/tts/stream')) return;
    try {
      const t = String(JSON.parse(r.postData() || '{}').text || '');
      for (const k of ['first one speaks', 'second one answers']) if (t.includes(k) && !at[k]) at[k] = Date.now();
    } catch {
      /* not json */
    }
  });
  await enterHandsFree(page);
  await allHeard(page);
  brain.ask('DX-16 owner turn one');
  await agent!.freeState('processing');
  await agent!.pushTurn(false);
  await tapMicOn(page);
  const run1 = brain.startTurn('');
  await expect(page.getByTestId('working-row')).toBeVisible({ timeout: 15_000 });
  expect(await agent!.early('T16a', 1, 'DX-16 first one speaks for a while, then more words follow it.')).toBe('ok');
  await expect(speaking(page)).toBeVisible({ timeout: 8_000 });
  // the finished text of reply 1 is NOT what was said (the page cannot match it)
  brain.endTurn(run1, 'DX-16 a quite different final wording that shares nothing with the sentence said.');
  await page.waitForTimeout(600);
  await heSpeaks(page);
  await agent!.pushTurn(true); // he talks over it: the phone pauses it
  await page.waitForTimeout(1_500);
  brain.ask('DX-16 owner turn two');
  await agent!.pushTurn(false);
  const run2 = brain.startTurn('');
  await page.waitForTimeout(600);
  const tOver = Date.now();
  await agent!.early('T16b', 1, 'DX-16 second one answers you.');
  await page.waitForTimeout(1_200);
  brain.endTurn(run2, 'DX-16 second one answers you. And that is all.');
  await expect.poll(() => said.filter((t) => t.includes('second one answers')).length, { timeout: 30_000, message: 'the second reply is said' }).toBeGreaterThan(0);
  const late = at['second one answers'] - tOver;
  console.log(`  [DX-16] over → second reply asked for after ${late} ms`);
  expect(late, 'the new reply is not held behind the reply he talked over').toBeLessThan(4_000);
  await page.waitForTimeout(6_000);
  expect(said.join(' '), 'the new reply said whole').toContain('And that is all');
  expect(said.filter((t) => t.includes('second one answers')), 'its first sentence once').toHaveLength(1);
  expect(said.filter((t) => t.includes('quite different final')), 'the old reply is not repeated in full').toHaveLength(0);
});

// DX-17: the same, but the new turn's reply comes only as a finished reply (its early sentences never arrived)
test('DX-17: talked over, the old early reply never finishes — the new turn\'s finished reply is said at once, never left unspoken', async ({ page }) => {
  const said = await recordSpeech(page, 3, 300);
  let asked = 0; // when the new reply's speech was asked for (the request itself, not a poll of the list)
  page.on('request', (r) => {
    if (!asked && r.url().includes('/api/tts/stream') && (r.postData() || '').includes('second one answers')) asked = Date.now();
  });
  await enterHandsFree(page);
  await allHeard(page);
  brain.ask('DX-17 owner turn one');
  await agent!.freeState('processing');
  await agent!.pushTurn(false);
  await tapMicOn(page);
  const run1 = brain.startTurn('');
  await expect(page.getByTestId('working-row')).toBeVisible({ timeout: 15_000 });
  expect(await agent!.early('T17a', 1, 'DX-17 first one speaks for a while, then more words follow it.')).toBe('ok');
  await expect(speaking(page)).toBeVisible({ timeout: 8_000 });
  brain.endTurn(run1, 'DX-17 a quite different final wording that shares nothing with the sentence said.');
  await page.waitForTimeout(600);
  await heSpeaks(page); // he talks over it
  await agent!.pushTurn(true);
  await page.waitForTimeout(1_500);
  brain.ask('DX-17 owner turn two');
  await agent!.pushTurn(false);
  const run2 = brain.startTurn('');
  await page.waitForTimeout(1_200);
  const t0 = Date.now();
  brain.endTurn(run2, 'DX-17 second one answers you whole.');
  await expect.poll(() => said.filter((t) => t.includes('second one answers')).length, { timeout: 20_000, message: 'the new reply is said, not left unspoken' }).toBe(1);
  console.log(`  [DX-17] finished reply → asked for after ${asked - t0} ms`);
  expect(asked - t0, 'not held for the none-wait behind the reply he talked over').toBeLessThan(2_000);
  await page.waitForTimeout(4_000);
  expect(said.filter((t) => t.includes('quite different final')), 'the old reply is not read out behind it').toHaveLength(0);
  expect(said.filter((t) => t.includes('second one answers')), 'once').toHaveLength(1);
});

// ── DX-18 / DX-19 (lead's review of c16dfecc, 12-25): superseding the talked-over reply must lose no other reply ─────────
const deckSaid = async (part: string) => (await agent!.deckStates()).filter((d) => d.speaking && !!d.text && d.text.includes(part)).length;

for (const [id, oneGo, when] of [
  ['DX-18', false, 'a session report lands, then his new turn is answered'],
  ['DX-20', true, 'the old reply ends, his new turn and a session report land in ONE poll (the report newest)'],
] as const)
test(`${id}: talked over, ${when} — the answer at once, the report kept for "catch up", only the talked-over rest dropped`, async ({ page }) => {
  test.setTimeout(180_000);
  const said = await recordSpeech(page, 8, 300); // long units: the talked-over one is still playing when his next answer comes
  const at: Record<string, number> = {};
  page.on('request', (r) => {
    if (!r.url().includes('/api/tts/stream')) return;
    try {
      const t = String(JSON.parse(r.postData() || '{}').text || '');
      if (t.includes(`${id} third`) && !at.c) at.c = Date.now();
    } catch {
      /* not json */
    }
  });
  await enterHandsFree(page);
  await allHeard(page);
  const q1 = brain.ask(`${id} owner turn one`);
  await agent!.freeState('processing');
  await agent!.pushTurn(false);
  await tapMicOn(page);
  const run1 = brain.startTurn('', q1);
  await expect(page.getByTestId('working-row')).toBeVisible({ timeout: 15_000 });
  expect(await agent!.early('T18a', 1, `${id} first one speaks for a while.`)).toBe('ok');
  await expect(speaking(page)).toBeVisible({ timeout: 8_000 });
  await heSpeaks(page);
  await agent!.pushTurn(true); // he talks over it
  await page.waitForTimeout(500);
  brain.endTurn(run1, `${id} first one speaks for a while. The ${id} rest of one that he talked over.`);
  if (!oneGo) await page.waitForTimeout(1_000);
  const q3 = brain.ask(`${id} owner turn three`);
  if (!oneGo) await agent!.pushTurn(false);
  brain.exchange('[inbox] a session report', `${id} report from a session.`, { auto: true });
  if (oneGo) await agent!.pushTurn(false);
  await page.waitForTimeout(2_500); // the poll shows the report
  const run3 = brain.startTurn('', q3);
  const t0 = Date.now();
  await agent!.early('T18c', 1, `${id} third one answers you.`);
  await expect.poll(() => said.filter((t) => t.includes('third one answers')).length, { timeout: 20_000, message: 'the new reply is said' }).toBeGreaterThan(0);
  expect(at.c - t0, 'at once, not behind the report or the talked-over rest').toBeLessThan(4_000);
  brain.endTurn(run3, `${id} third one answers you. And that is all.`);
  await expect.poll(() => said.filter((t) => t.includes('And that is all')).length, { timeout: 15_000 }).toBeGreaterThan(0);
  // (the line comes after the whole new reply has PLAYED: two 8 s units here, so the wait is long)
  const tAll = Date.now();
  await expect.poll(() => said.filter((t) => t.includes('older repl')).length, { timeout: 45_000, message: 'the report is counted aloud' }).toBe(1);
  console.log(`  [${id}] count line asked for ${Date.now() - tAll} ms after the new reply's last sentence`);
  expect(said.filter((t) => t.includes('report from a session')), 'not read by itself').toHaveLength(0);
  expect(await agent!.command('catchup')).toBeTruthy();
  await expect.poll(() => said.filter((t) => t.includes('report from a session')).length, { timeout: 45_000, message: 'reachable by "catch up"' }).toBe(1);
  expect(await deckSaid(`The ${id} rest`), 'the talked-over rest is not spoken').toBe(0);
});

test('DX-19: talked over but nothing sent, then a report lands — the reply goes on, the report follows', async ({ page }) => {
  const said = await recordSpeech(page, 2, 300);
  await enterHandsFree(page);
  await allHeard(page);
  const q1 = brain.ask('DX-19 owner turn one');
  await agent!.freeState('processing');
  await agent!.pushTurn(false);
  await tapMicOn(page);
  const run1 = brain.startTurn('', q1);
  await expect(page.getByTestId('working-row')).toBeVisible({ timeout: 15_000 });
  expect(await agent!.early('T19a', 1, 'DX-19 first one speaks for a while.')).toBe('ok');
  await expect(speaking(page)).toBeVisible({ timeout: 8_000 });
  await heSpeaks(page);
  await agent!.pushTurn(true); // he talks over it, then nothing is sent
  await page.waitForTimeout(1_500);
  await agent!.pushTurn(false);
  // the finished text does not read as what was said; a report's reply lands right behind it
  brain.endTurn(run1, 'DX-19 the final wording of reply one, shaped differently altogether.');
  brain.exchange('[inbox] a session report', 'DX-19 report from a session.', { auto: true });
  await expect.poll(() => deckSaid('final wording of reply one'), { timeout: 20_000, message: 'the reply goes on' }).toBeGreaterThan(0);
  await expect.poll(() => deckSaid('DX-19 report from a session'), { timeout: 25_000, message: 'the report follows' }).toBeGreaterThan(0);
  const order = (await agent!.deckStates()).filter((d) => d.speaking && d.text).map((d) => d.text!);
  expect(order.findIndex((t) => t.includes('final wording of reply one')), 'the reply first').toBeLessThan(order.findIndex((t) => t.includes('DX-19 report from a session')));
  expect(said.filter((t) => t.includes('DX-19 report from a session')), 'the report once').toHaveLength(1);
});

// ── DX-21 … DX-23 (lead's review of fce79fc4, 12-25): the brain's link (parentID) decides which reply an early one is
// reading, never shared words. The report ends like the reply that is being said ("is done.").
const REPORT = (id: string) => `${id} your build session finished. The check of the page is done. Two tests failed.`;
const times = (said: string[], part: string) => said.filter((t) => t.includes(part)).length;

/** his turn is out and the first sentence of its reply is being said; the reply itself is not in the transcript */
async function earlyOpen(page: Page, id: string) {
  await enterHandsFree(page);
  await allHeard(page);
  const q1 = brain.ask(`${id} owner turn one`);
  await agent!.freeState('processing');
  await agent!.pushTurn(false);
  expect(await agent!.early(`T${id}`, 1, `${id} okay. The release is done.`)).toBe('ok');
  await expect(speaking(page)).toBeVisible({ timeout: 8_000 });
  return q1;
}

test('DX-21: talked over, a report that shares words lands before the old reply, then his new turn — the report kept for "catch up", whole, once', async ({ page }) => {
  test.setTimeout(180_000);
  const id = 'DX-21';
  const said = await recordSpeech(page, 8, 300);
  const q1 = await earlyOpen(page, id);
  await tapMicOn(page); // over the reply: it keeps playing
  await heSpeaks(page);
  await agent!.pushTurn(true); // he talks over it
  await page.waitForTimeout(500);
  brain.exchange('[inbox] a session report', REPORT(id), { auto: true });
  await page.waitForTimeout(1_000);
  const run1 = brain.startTurn('', q1);
  brain.endTurn(run1, `${id} okay. The release is done. The ${id} rest of one that he talked over.`);
  await page.waitForTimeout(1_000);
  const q3 = brain.ask(`${id} owner turn three`);
  await agent!.pushTurn(false);
  await page.waitForTimeout(2_500);
  const run3 = brain.startTurn('', q3);
  await agent!.early(`T${id}b`, 1, `${id} third one answers you.`);
  await expect.poll(() => times(said, `${id} third one`), { timeout: 20_000, message: 'the new reply is said' }).toBeGreaterThan(0);
  brain.endTurn(run3, `${id} third one answers you. And that is all.`);
  await expect.poll(() => times(said, 'older repl'), { timeout: 45_000, message: 'the report is counted aloud' }).toBe(1);
  expect(times(said, 'Two tests failed'), 'no part of the report is read by itself').toBe(0);
  expect(await agent!.command('catchup')).toBeTruthy();
  await expect.poll(() => times(said, 'Two tests failed'), { timeout: 45_000, message: 'the report, its end' }).toBe(1);
  expect(times(said, 'build session finished'), 'the report, its start: whole, once').toBe(1);
  expect(await deckSaid(`The ${id} rest`), 'the talked-over rest is not spoken').toBe(0);
});

test('DX-22: a report that shares words lands while the early reply is still being written — its own rest is said, then the whole report', async ({ page }) => {
  test.setTimeout(180_000);
  const id = 'DX-22';
  const said = await recordSpeech(page, 3, 300);
  const q1 = await earlyOpen(page, id);
  const run1 = brain.startTurn('', q1); // the reply, still being written
  await page.waitForTimeout(600);
  brain.exchange('[inbox] a session report', REPORT(id), { auto: true });
  brain.idle();
  await page.waitForTimeout(3_000);
  expect(times(said, 'Two tests failed'), 'the report is not taken for the rest of his reply').toBe(0);
  brain.endTurn(run1, `${id} okay. The release is done. And the ${id} early rest follows it.`);
  await expect.poll(() => times(said, `${id} early rest`), { timeout: 20_000, message: 'his reply, its own rest' }).toBe(1);
  await expect.poll(() => times(said, 'Two tests failed'), { timeout: 45_000, message: 'then the report' }).toBe(1);
  expect(times(said, 'build session finished'), 'the whole report, once').toBe(1);
  const order = (await agent!.deckStates()).filter((d) => d.speaking && d.text).map((d) => d.text!);
  expect(order.findIndex((t) => t.includes(`${id} early rest`)), 'the rest first').toBeLessThan(order.findIndex((t) => t.includes(`${id} your build`)));
});

test('DX-23: the reply names a message the page does not have — not taken on its words; said whole a few seconds later, nothing hangs', async ({ page }) => {
  test.setTimeout(180_000);
  const id = 'DX-23';
  const said = await recordSpeech(page, 2, 300);
  await earlyOpen(page, id);
  const run1 = brain.startTurn('', 'msg_not_in_the_list');
  brain.endTurn(run1, `${id} okay. The release is done. And the ${id} rest of it.`);
  await page.waitForTimeout(4_000);
  expect(times(said, `${id} rest of it`), 'not yet: it may be a report').toBe(0);
  await expect.poll(() => times(said, `${id} rest of it`), { timeout: 30_000, message: 'said whole after the wait' }).toBe(1);
});

// ── DX-24 (lead 12-25): his waits are long, so a second message goes out BEFORE the first reply's first sentence.
// The brain queues it; run 1 ends (its reply names message 1), goes idle, run 2 starts at once and answers message 2.
for (const [arm, inText, next] of [
  ['a', '', ''], // the reply being written has no text in the list yet
  ['b', 'DX-24b first reply starts here.', ''], // …or already shows some (words before a tool)
  ['c', 'DX-24c first reply starts here.', 'DX-24c second reply'], // …and so does run 2, before reply 1 is read
] as const)
test(`DX-24${arm}: message 2 lands before reply 1's first sentence — reply 1 whole, once, at once, then reply 2`, async ({ page }) => {
  test.setTimeout(120_000);
  const id = `DX-24${arm}`;
  const said = await recordSpeech(page, 2, 300);
  let endAsked = 0;
  page.on('request', (r) => {
    if (!endAsked && r.url().includes('/api/tts/stream') && (r.postData() || '').includes(`${id} first reply ends`)) endAsked = Date.now();
  });
  await enterHandsFree(page);
  await allHeard(page);
  const q1 = brain.ask(`${id} owner message one`);
  await agent!.freeState('processing');
  await agent!.pushTurn(false);
  const run1 = brain.startTurn(inText, q1);
  await expect(page.getByTestId('working-row')).toBeVisible({ timeout: 15_000 });
  await agent!.pushTurn(true);
  const q2 = brain.ask(`${id} owner message two`);
  await agent!.pushTurn(false);
  await expect(page.locator(`[data-mid="${q2}"]`)).toBeVisible({ timeout: 15_000 }); // the poll has it
  const took = await agent!.early(`T${id}`, 1, `${id} first reply starts here.`);
  await page.waitForTimeout(1_000);
  const t0 = Date.now();
  brain.endTurn(run1, `${id} first reply starts here. And the ${id} first reply ends here.`);
  const run2 = brain.startTurn(next, q2);
  await expect.poll(() => times(said, `${id} first reply ends`), { timeout: 30_000, message: 'reply 1 is said while run 2 still works' }).toBe(1);
  console.log(`  [${id}] early: ${took}; reply 1 asked for ${endAsked - t0} ms after its run ended`);
  expect(endAsked - t0, 'not held for reply 2 or the 8 s wait').toBeLessThan(5_000);
  await page.waitForTimeout(5_000);
  brain.endTurn(run2, `${id} second reply answers message two.`);
  await expect.poll(() => times(said, `${id} second reply`), { timeout: 30_000, message: 'then reply 2' }).toBe(1);
  await page.waitForTimeout(4_000);
  expect(times(said, `${id} first reply starts`), 'reply 1, its start: once').toBe(1);
  expect(times(said, `${id} first reply ends`), 'reply 1, its end: once').toBe(1);
  expect(times(said, `${id} second reply`), 'reply 2 once').toBe(1);
  const order = (await agent!.deckStates()).filter((d) => d.speaking && d.text).map((d) => d.text!);
  expect(order.findIndex((t) => t.includes(`${id} first reply`)), 'in order').toBeLessThan(order.findIndex((t) => t.includes(`${id} second reply`)));
});

// ---- the audible cues (owner 12-24: "can try 2"): E1 the tick, E2 the line notes — lib/cues.ts, lib/tone.ts -------------------
const notes = (page: Page) => page.evaluate(() => (window as unknown as { __notes: number[] }).__notes.length);
/** the line to the voice room, cut and given back the way the SDK reports it (the room the page hands the rig) */
const lineEvent = (page: Page, ev: 'reconnecting' | 'reconnected') =>
  page.evaluate((e) => (window as unknown as { __ozRoom: { emit: (ev: string) => void } }).__ozRoom.emit(e), ev);

test('DX-10: E1 — one soft tick when his turn is sent; none for anything the agent did not send; oz-cues=0 silences it', async ({ page }) => {
  await recordSpeech(page, 2);
  await enterHandsFree(page);
  await expect.poll(() => agent!.call('cue', { kind: 'probe' }), { message: 'the page has registered its cue method' }).toBe('ignored');
  const n0 = await notes(page);
  // a backchannel / junk / echo never reaches a commit: the agent says nothing, the phone plays nothing — and its own
  // protocol (turn open, closed, "processing") is no cue
  await agent!.pushTurn(true);
  await agent!.pushTurn(false);
  await agent!.freeState('processing');
  await page.waitForTimeout(800);
  expect(await notes(page), 'no tick without the agent\'s cue').toBe(n0);
  expect(await agent!.call('cue', { kind: 'sent' }), 'the phone takes it').toBe('ok');
  await expect.poll(() => notes(page), { timeout: 2_000 }).toBe(n0 + 1);
  expect(await agent!.call('cue', { kind: 'sent' }), 'a second one within 300 ms is the same turn').toBe('ignored');
  await page.waitForTimeout(500);
  expect(await notes(page), 'one tick for one turn').toBe(n0 + 1);
  expect(await agent!.call('cue', { kind: 'bogus' }), 'an unknown cue is ignored').toBe('ignored');
  await agent!.call('cue', { kind: 'sent' });
  await expect.poll(() => notes(page), { timeout: 2_000 }).toBe(n0 + 2); // the next turn ticks again
  // the switch
  await page.evaluate(() => localStorage.setItem('oz-cues', '0'));
  await page.waitForTimeout(400);
  expect(await agent!.call('cue', { kind: 'sent' })).toBe('ignored');
  await page.waitForTimeout(500);
  expect(await notes(page), 'oz-cues=0: silence').toBe(n0 + 2);
});

test('DX-11: E2 — the line lost for > 2 s: two notes down; back: two notes up, the agent told; a blip < 2 s is silent', async ({ page }) => {
  await recordSpeech(page, 2);
  await enterHandsFree(page);
  const n0 = await notes(page);
  const told0 = (await agent!.cuePlayed()).length;
  // a blip
  await lineEvent(page, 'reconnecting');
  await page.waitForTimeout(900);
  await lineEvent(page, 'reconnected');
  await page.waitForTimeout(600);
  expect(await notes(page), 'a drop shorter than 2 s is silent, and so is its return').toBe(n0);
  // a real drop
  await lineEvent(page, 'reconnecting');
  await page.waitForTimeout(1_500);
  expect(await notes(page), 'not yet: the line has been gone 1.5 s').toBe(n0);
  await expect.poll(() => notes(page), { timeout: 2_000, message: 'past 2 s: the drop cue (two notes)' }).toBe(n0 + 2);
  await page.waitForTimeout(700);
  expect(await notes(page), 'once per drop').toBe(n0 + 2);
  await lineEvent(page, 'reconnected');
  await expect.poll(() => notes(page), { timeout: 2_000, message: 'back: the reverse two notes' }).toBe(n0 + 4);
  await expect.poll(async () => (await agent!.cuePlayed()).length, { message: 'the agent is told the notes played (its echo window)' }).toBe(told0 + 1);
  expect((await agent!.cuePlayed()).pop()?.kind).toBe('back');
});

test('DX-12: E2 — a flapping line chirps once per 30 s, not once per flap', async ({ page }) => {
  await recordSpeech(page, 2);
  await enterHandsFree(page);
  const n0 = await notes(page);
  for (let i = 0; i < 3; i++) {
    await lineEvent(page, 'reconnecting');
    await page.waitForTimeout(2_300);
    await lineEvent(page, 'reconnected');
    await page.waitForTimeout(400);
  }
  expect(await notes(page), 'three flaps: one pair going down, one pair coming back — nothing more').toBe(n0 + 4);
});

test('DX-13: E2 — oz-cues=0 silences the line notes too; and no line cue outside hands-free', async ({ page }) => {
  await recordSpeech(page, 2);
  await page.addInitScript(() => localStorage.setItem('oz-cues', '0'));
  await enterHandsFree(page);
  const n0 = await notes(page);
  await lineEvent(page, 'reconnecting');
  await page.waitForTimeout(2_600);
  await lineEvent(page, 'reconnected');
  await page.waitForTimeout(600);
  expect(await notes(page), 'oz-cues=0: silence').toBe(n0);
});

// ── DX-14: replay c05/R5 (12-25): the owner talks over an early-start reply and sends a new turn ──────────────────────────
test('DX-14: talk-over of an early reply, then a new turn — the old reply\'s rest is said, the new reply follows at once (not 8 s late)', async ({ page }) => {
  const said = await recordSpeech(page, 3, 300);
  const at: Record<string, number> = {};
  page.on('request', (r) => {
    if (!r.url().includes('/api/tts/stream')) return;
    try {
      const t = String(JSON.parse(r.postData() || '{}').text || '');
      for (const k of ['first reply', 'rest of the first', 'second reply']) if (t.includes(k) && !at[k]) at[k] = Date.now();
    } catch {
      /* not json */
    }
  });
  await enterHandsFree(page);
  await allHeard(page);
  // turn 1 is sent, its run starts, its first sentence is spoken early
  brain.ask('DX-14 owner turn one');
  await agent!.freeState('processing');
  await agent!.pushTurn(false);
  await tapMicOn(page);
  const run1 = brain.startTurn('');
  await expect(page.getByTestId('working-row')).toBeVisible({ timeout: 15_000 });
  expect(await agent!.early('T14a', 1, 'DX-14 first reply starts here.')).toBe('ok');
  await expect.poll(() => said.filter((t) => t.includes('first reply')).length, { timeout: 8_000 }).toBe(1);
  await expect(speaking(page)).toBeVisible({ timeout: 4_000 });
  // the run of turn 1 ends right behind its first sentence (the replay's short reply), then he talks over the playing
  // reply: real words open his turn, the phone pauses it
  await page.waitForTimeout(700);
  await heSpeaks(page);
  await agent!.pushTurn(true);
  await page.waitForTimeout(1_800);
  // he says "over": turn 2 is sent while turn 1's run is still going (the brain queues it: the page stays
  // 'processing'); turn 1's run ends right after, then turn 2's starts and its first sentence is forwarded early
  brain.ask('DX-14 owner turn two, a correction');
  await agent!.pushTurn(false);
  await page.waitForTimeout(500);
  brain.endTurn(run1, 'DX-14 first reply starts here. And the rest of the first goes on.');
  await page.waitForTimeout(500);
  const run2 = brain.startTurn('');
  await page.waitForTimeout(800);
  const tOver = Date.now();
  await agent!.early('T14b', 1, 'DX-14 second reply answers you.'); // the page may take it or ask for the whole reply
  await page.waitForTimeout(1_500);
  brain.endTurn(run2, 'DX-14 second reply answers you. Nothing more.');
  await expect.poll(() => said.filter((t) => t.includes('second reply')).length, { timeout: 30_000, message: 'the second reply is said' }).toBeGreaterThan(0);
  const late = at['second reply'] - tOver;
  console.log(`  [DX-14] over → second reply asked for after ${late} ms; first-reply rest said: ${!!at['rest of the first']}`);
  expect(late, 'the new reply is not held for seconds behind a reply the owner talked over').toBeLessThan(8_000);
  expect(said.filter((t) => t.includes('second reply')), 'the second reply once, whole').toHaveLength(1);
});

// ── DX-25 (lead's replay s01, 12-25): a reply ALREADY ON THE DECK (a report, a "catch up" reply, the count line) is
// never cut and lost by his answer. Talked over → his answer at once, that reply whole in "catch up". Not talked over
// → it plays to its end first.
const conv = (page: Page, c: 'new' | 'classic') => page.addInitScript((m) => localStorage.setItem('oz-conv', m), c);
const report = (id: string, n = '') => `${id} report${n} from a session, long enough to be talked over.`;
/** his question is out and its run is going (no early sentence yet) */
async function asks(id: string) {
  const q = brain.ask(`${id} owner question`);
  await agent!.freeState('processing');
  return { q, run: () => brain.startTurn('', q) };
}
/** he talks while something is on the deck: it pauses; "over": it goes on */
async function talkOver(page: Page, then: () => Promise<void> = async () => {}) {
  await heSpeaks(page);
  await agent!.pushTurn(true);
  await expect(paused(page)).toBeVisible({ timeout: 5_000 });
  await then();
  await agent!.pushTurn(false);
  await expect(speaking(page)).toBeVisible({ timeout: 5_000 });
}
async function onDeck(page: Page, said: string[], part: string) {
  await expect.poll(() => times(said, part), { timeout: 45_000, message: `"${part}" is read` }).toBeGreaterThan(0);
  await expect(speaking(page)).toBeVisible({ timeout: 8_000 });
  await page.waitForTimeout(800);
}
/** the early answer's first sentence: taken, and on the deck now — not behind what was there */
async function earlyAtOnce(id: string, said: string[]) {
  const t0 = Date.now();
  expect(await agent!.early(`T${id}`, 1, `${id} answer starts here.`), 'the early answer is taken').toBe('ok');
  await expect.poll(() => deckSaid(`${id} answer starts`), { timeout: 4_000, message: 'his answer at once' }).toBeGreaterThan(0);
  console.log(`  [${id}] answer on the deck ${Date.now() - t0} ms after its first sentence`);
  expect(times(said, `${id} answer starts`)).toBe(1);
}
async function playing(page: Page, id: string) {
  await enterHandsFree(page);
  await allHeard(page);
  brain.exchange('[inbox] a session report', report(id), { auto: true });
}

test('DX-25a: a report on the deck, talked over, then the early answer — the answer at once, the report counted once and read whole by "catch up"', async ({ page }) => {
  test.setTimeout(150_000);
  const id = 'DX-25a';
  await conv(page, 'new');
  const said = await recordSpeech(page, 8, 300);
  await playing(page, id);
  await onDeck(page, said, `${id} report`);
  let run = '';
  await talkOver(page, async () => {
    const a = await asks(id);
    run = a.run();
  });
  await earlyAtOnce(id, said);
  brain.endTurn(run, `${id} answer starts here. And the ${id} answer ends here.`);
  await expect.poll(() => times(said, 'older repl'), { timeout: 45_000, message: 'the cut report is counted aloud' }).toBe(1);
  await page.waitForTimeout(9_000); // the count line is said
  expect(await agent!.command('catchup')).toBeTruthy();
  await expect.poll(() => times(said, `${id} report`), { timeout: 30_000, message: '"catch up" reads the report, whole, once' }).toBe(2);
  await page.waitForTimeout(10_000);
  expect(times(said, `${id} report`), 'once').toBe(2);
  expect(times(said, 'older repl'), 'counted once').toBe(1);
});

test('DX-25b: a report on the deck, NOT talked over, the early answer arrives — refused; the report to its end, then the answer', async ({ page }) => {
  test.setTimeout(150_000);
  const id = 'DX-25b';
  await conv(page, 'new');
  const said = await recordSpeech(page, 8, 300);
  await playing(page, id);
  await onDeck(page, said, `${id} report`);
  const t0 = Date.now(); // the report has at most 8 s of sound left
  const a = await asks(id);
  const run = a.run();
  expect(await agent!.early(`T${id}`, 1, `${id} answer starts here.`), 'refused: the report plays to its end').toBe('ignored');
  await page.waitForTimeout(1_000);
  await expect(speaking(page)).toBeVisible();
  brain.endTurn(run, `${id} answer starts here. And the ${id} answer ends here.`);
  await expect.poll(() => times(said, `${id} answer ends`), { timeout: 30_000, message: 'then the answer' }).toBe(1);
  expect(Date.now() - t0, 'not before the report was over').toBeGreaterThan(5_000);
  await page.waitForTimeout(10_000);
  expect(times(said, 'older repl'), 'nothing was skipped').toBe(0);
  expect(times(said, `${id} report`), 'the report once').toBe(1);
});

for (const [id, what] of [
  ['DX-25c', 'a "catch up" reply'],
  ['DX-25d', 'the skipped-count line'],
] as const)
test(`${id}: ${what} on the deck, talked over, then the early answer — the answer at once, nothing lost`, async ({ page }) => {
  test.setTimeout(180_000);
  await conv(page, 'new');
  const said = await recordSpeech(page, 8, 300);
  await enterHandsFree(page);
  await allHeard(page);
  brain.exchange('[inbox] a session report', report(id, ' one'), { auto: true });
  brain.exchange('[inbox] another report', report(id, ' two'), { auto: true });
  await onDeck(page, said, `${id} report one`);
  expect(await agent!.command('stop')).toBeTruthy(); // the second one waits for "catch up", counted
  await onDeck(page, said, 'older repl');
  if (id === 'DX-25c') {
    await page.waitForTimeout(8_000); // the count line is over
    expect(await agent!.command('catchup')).toBeTruthy();
    await onDeck(page, said, `${id} report two`);
  }
  let run = '';
  await talkOver(page, async () => {
    const a = await asks(id);
    run = a.run();
  });
  await earlyAtOnce(id, said);
  brain.endTurn(run, `${id} answer starts here. And the ${id} answer ends here.`);
  await expect.poll(() => times(said, 'older repl'), { timeout: 45_000, message: 'the count is (still) due' }).toBe(2);
  await page.waitForTimeout(9_000);
  const before = times(said, `${id} report two`);
  expect(before).toBe(id === 'DX-25c' ? 1 : 0);
  expect(await agent!.command('catchup')).toBeTruthy();
  await expect.poll(() => times(said, `${id} report two`), { timeout: 30_000, message: '"catch up" reads it' }).toBe(before + 1);
});

for (const [id, mode] of [
  ['DX-25e', 'new'],
  ['DX-25f', 'classic'],
] as const)
test(`${id}: a report on the deck, talked over, then a FINISHED answer (${mode}) — ${mode === 'new' ? 'the answer at once, the report kept for "catch up"' : 'as ever: the report goes on, then the answer'}`, async ({ page }) => {
  test.setTimeout(150_000);
  await conv(page, mode);
  const said = await recordSpeech(page, 8, 300);
  await playing(page, id);
  await onDeck(page, said, `${id} report`);
  let run = '';
  await talkOver(page, async () => {
    const a = await asks(id);
    run = a.run();
  });
  const t0 = Date.now();
  brain.endTurn(run, `${id} answer starts here. And the ${id} answer ends here.`);
  await expect.poll(() => times(said, `${id} answer ends`), { timeout: 30_000, message: 'the answer is said' }).toBe(1);
  console.log(`  [${id}] finished answer asked for after ${Date.now() - t0} ms`);
  if (mode === 'new') {
    expect(Date.now() - t0, 'at once').toBeLessThan(4_000);
    await expect.poll(() => times(said, 'older repl'), { timeout: 45_000, message: 'the cut report is counted aloud' }).toBe(1);
    await page.waitForTimeout(9_000);
    expect(await agent!.command('catchup')).toBeTruthy();
    await expect.poll(() => times(said, `${id} report`), { timeout: 30_000 }).toBe(2);
  } else {
    expect(Date.now() - t0, 'after the report').toBeGreaterThan(4_000);
    await page.waitForTimeout(10_000);
    expect(times(said, 'older repl'), 'nothing skipped').toBe(0);
    expect(times(said, `${id} report`)).toBe(1);
  }
});

// ── DX-26 (lead's replay s01 on db913cf0, 12-25): the turn push comes 2-3 s after his last sound, and a reply may have
// begun in between. Talked over = he made a sound AFTER that reply's first audio; the push alone says nothing.
for (const [id, when] of [
  ['DX-26a', 'still loading when the open and the close push land together'],
  ['DX-26b', 'sounding, but his last word came before its first audio'],
] as const)
test(`${id}: a report ${when} — not talked over: the report whole, then the answer, nothing counted`, async ({ page }) => {
  test.setTimeout(150_000);
  await conv(page, 'new');
  const said = await recordSpeech(page, 8, 4_000);
  await playing(page, id);
  await expect.poll(() => times(said, `${id} report`), { timeout: 45_000 }).toBe(1); // asked for: loading
  await heSpeaks(page); // his last sound — the report is not audible yet
  if (id === 'DX-26b') await expect(speaking(page)).toBeVisible({ timeout: 10_000 });
  const a = await asks(id);
  await agent!.pushTurn(true); // the words reach the agent late
  await agent!.pushTurn(false);
  const run = a.run();
  await expect(speaking(page)).toBeVisible({ timeout: 10_000 });
  await page.waitForTimeout(500);
  const t0 = Date.now(); // the report has over 5 s of sound left
  expect(await agent!.early(`T${id}`, 1, `${id} answer starts here.`), 'refused: the report plays to its end').toBe('ignored');
  brain.endTurn(run, `${id} answer starts here. And the ${id} answer ends here.`);
  await expect.poll(() => times(said, `${id} answer ends`), { timeout: 30_000, message: 'then the answer' }).toBe(1);
  expect(Date.now() - t0, 'not before the report was over').toBeGreaterThan(5_000);
  await page.waitForTimeout(12_000);
  expect(times(said, 'older repl'), 'nothing was skipped').toBe(0);
  expect(times(said, `${id} report`), 'the report once').toBe(1);
});

test('DX-26c: the report starts in his pause and he goes on talking over it — talked over: the answer at once, the report kept', async ({ page }) => {
  test.setTimeout(150_000);
  const id = 'DX-26c';
  await conv(page, 'new');
  const said = await recordSpeech(page, 8, 4_000);
  await playing(page, id);
  await expect.poll(() => times(said, `${id} report`), { timeout: 45_000 }).toBe(1);
  await heSpeaks(page); // before the report is heard
  await expect(speaking(page)).toBeVisible({ timeout: 10_000 });
  await agent!.pushTurn(true); // the words of the first part land: the report pauses
  await expect(paused(page)).toBeVisible({ timeout: 5_000 });
  await heSpeaks(page); // he goes on, over it
  const a = await asks(id);
  const run = a.run();
  await agent!.pushTurn(false);
  await expect(speaking(page)).toBeVisible({ timeout: 5_000 });
  const t0 = Date.now();
  expect(await agent!.early(`T${id}`, 1, `${id} answer starts here.`), 'the early answer is taken').toBe('ok');
  // (the speech request itself: deck_state goes to whichever stand-in agent the page sees, a departed one after a restart)
  await expect.poll(() => times(said, `${id} answer starts`), { timeout: 10_000, message: 'his answer at once' }).toBe(1);
  expect(Date.now() - t0, 'not behind the report').toBeLessThan(2_500); // the report had over 5 s left
  brain.endTurn(run, `${id} answer starts here. And the ${id} answer ends here.`);
  await expect.poll(() => times(said, 'older repl'), { timeout: 45_000, message: 'the cut report is counted aloud' }).toBe(1);
});

for (const [id, when] of [
  ['DX-26d', 'still loading'],
  ['DX-26e', 'sounding, but his last word came before its first audio'],
] as const)
test(`${id}: an EARLY reply ${when} when the text of his second message lands — not talked over: reply 1 whole, then reply 2`, async ({ page }) => {
  test.setTimeout(180_000);
  await conv(page, 'new');
  const said = await recordSpeech(page, 8, 4_000);
  await enterHandsFree(page);
  await allHeard(page);
  const q1 = brain.ask(`${id} owner turn one`);
  await agent!.freeState('processing');
  await agent!.pushTurn(false);
  const run1 = brain.startTurn('', q1);
  expect(await agent!.early(`T${id}`, 1, `${id} first one speaks for a while.`)).toBe('ok');
  await expect.poll(() => times(said, `${id} first one speaks`), { timeout: 15_000 }).toBe(1); // loading
  await heSpeaks(page); // his second message: the last sound of it — reply 1 is not audible yet
  brain.endTurn(run1, `${id} first one speaks for a while. And the ${id} first one ends here.`);
  const q2 = brain.ask(`${id} owner turn two`);
  if (id === 'DX-26e') await expect(speaking(page)).toBeVisible({ timeout: 10_000 });
  await agent!.pushTurn(true); // its words reach the agent late
  await agent!.pushTurn(false);
  const run2 = brain.startTurn('', q2);
  await expect(speaking(page)).toBeVisible({ timeout: 10_000 });
  await page.waitForTimeout(500);
  expect(await agent!.early(`T${id}b`, 1, `${id} second one answers you.`), 'refused: reply 1 plays to its end').toBe('ignored');
  brain.endTurn(run2, `${id} second one answers you. And that is all.`);
  await expect.poll(() => times(said, `${id} first one ends`), { timeout: 30_000, message: 'reply 1, its end' }).toBe(1);
  await expect.poll(() => times(said, `${id} second one`), { timeout: 45_000, message: 'then reply 2' }).toBe(1);
  await page.waitForTimeout(12_000);
  const order = (await agent!.deckStates()).filter((d) => d.speaking && d.text).map((d) => d.text!);
  expect(order.findIndex((t) => t.includes(`${id} first one ends`)), 'in order').toBeLessThan(order.findIndex((t) => t.includes(`${id} second one`)));
  expect(times(said, `${id} first one speaks`), 'once').toBe(1);
  expect(times(said, 'older repl'), 'nothing was skipped').toBe(0);
});

// ── DX-27 (lead's replay s04, 12-25): a reply's audio is in while he is still saying his next message. The quiet gate
// asked once, 400 ms, and started it in the middle of his sentence. Now it waits for him to finish.
type Start = { t: number; v: number; src: string };
/** every reply sound the page starts (a blob URL = a piece of the deck), and at what volume */
async function hearStarts(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __starts: { t: number; v: number; src: string }[] };
    w.__starts = [];
    const orig = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (...a: []) {
      if (this.src.startsWith('blob:')) (window as unknown as { __el: HTMLMediaElement }).__el = this;
      if (this.src.startsWith('blob:') && !w.__starts.some((s) => s.src === this.src)) w.__starts.push({ t: Date.now(), v: this.volume, src: this.src });
      return orig.apply(this, a);
    };
  });
}
const starts = (page: Page) => page.evaluate(() => (window as unknown as { __starts: Start[] }).__starts);
/** the mic hears a sound every 100 ms for `ms` — his voice unless `level` (the bars' scale) says how loud */
const talks = (page: Page, ms: number, level?: number) =>
  page.evaluate(
    ([ms, level]) => {
      const w = window as unknown as { __ozQuiet: { noteSound: (at?: number, level?: number) => void }; __talk?: number; __lastSound: number };
      const end = Date.now() + (ms as number);
      clearInterval(w.__talk);
      const beat = () => {
        if (Date.now() >= end) return clearInterval(w.__talk);
        w.__lastSound = Date.now();
        w.__ozQuiet.noteSound(w.__lastSound, level ?? Infinity);
      };
      beat();
      w.__talk = window.setInterval(beat, 100);
    },
    [ms, level ?? null] as const,
  );
const lastSoundAt = (page: Page) => page.evaluate(() => (window as unknown as { __lastSound: number }).__lastSound);
/** the page's own line: a reply's audio is in and it waits for the owner to stop (lib/speech.ts, waitForHim) */
const waitsForHim = (page: Page, since: number) =>
  page.evaluate((since) => (JSON.parse(localStorage.getItem('oz-diag') || '[]') as { t: number; msg: string }[]).some((e) => e.t >= since && e.msg.startsWith('quiet gate: the reply starts')), since);
/** a report is posted; the node's clock when its speech was asked for */
async function reportAsked(page: Page, said: string[], id: string, n = '') {
  brain.exchange('[inbox] a session report', report(id, n), { auto: true });
  await expect.poll(() => times(said, `${id} report${n}`), { timeout: 45_000, intervals: [50] }).toBe(1);
  return Date.now();
}
async function gateRig(page: Page, c: 'new' | 'classic', secs: number, delayMs: number) {
  test.setTimeout(150_000);
  await conv(page, c);
  const said = await recordSpeech(page, secs, delayMs);
  await hearStarts(page);
  await enterHandsFree(page);
  await allHeard(page);
  return said;
}
/** nothing sounds while he talks, then the reply starts 0.4 s or more after his last word, and soon */
async function startsAfterHim(page: Page, since: number) {
  await expect.poll(async () => (await starts(page)).filter((s) => s.t > since).length, { timeout: 30_000, message: 'the reply starts' }).toBeGreaterThan(0);
  const first = (await starts(page)).filter((s) => s.t > since)[0];
  const last = await lastSoundAt(page);
  expect(first.t - last, 'starts after his last word (400 ms of quiet)').toBeGreaterThanOrEqual(370);
  expect(first.t - last, 'and not long after').toBeLessThan(2_000);
  return first;
}

for (const c of ['new', 'classic'] as const)
test(`DX-27a ${c}: he speaks on for 3 s after the reply's audio is in — reply 1 starts after his last word, whole, then answer 2`, async ({ page }) => {
  const id = `DX-27a${c}`;
  const said = await gateRig(page, c, 6, 4_000);
  const q1 = brain.ask(`${id} owner turn one`);
  await agent!.freeState('processing');
  await agent!.pushTurn(false);
  const run1 = brain.startTurn('', q1);
  if (c === 'new') expect(await agent!.early(`T${id}`, 1, `${id} first one speaks for a while.`)).toBe('ok');
  brain.endTurn(run1, `${id} first one speaks for a while. And the ${id} first one ends here.`);
  await expect.poll(() => times(said, `${id} first one`), { timeout: 30_000, intervals: [50] }).toBeGreaterThan(0);
  const t0 = Date.now();
  await talks(page, 7_000); // the audio is in at ~4 s, he goes on 3 s more
  const first = await startsAfterHim(page, t0);
  await page.waitForTimeout(800);
  const q2 = brain.ask(`${id} owner turn two`);
  await agent!.pushTurn(true); // its words reach the agent late
  await page.waitForTimeout(300);
  await agent!.pushTurn(false);
  const run2 = brain.startTurn('', q2);
  if (c === 'new') await agent!.early(`T${id}b`, 1, `${id} second one answers you.`);
  brain.endTurn(run2, `${id} second one answers you. And that is all.`);
  await expect.poll(() => times(said, `${id} second one`), { timeout: 45_000, message: 'then answer 2' }).toBeGreaterThan(0);
  await page.waitForTimeout(14_000);
  const all = (await starts(page)).filter((s) => s.t >= first.t);
  // new: reply 1 is two units (6 s each); classic: one. Answer 2 sounds only when reply 1 has had its whole length
  const own = c === 'new' ? 2 : 1;
  expect(all.length, 'answer 2 sounded after reply 1').toBeGreaterThan(own);
  expect(all[own].t - first.t, 'reply 1 had its whole length first').toBeGreaterThanOrEqual(own * 6_000 - 300);
  expect(times(said, 'older repl'), 'nothing was skipped').toBe(0);
});

test('DX-27b: his turn opens while the reply waits — held like any reply, it plays when the turn closes', async ({ page }) => {
  const id = 'DX-27b';
  const said = await gateRig(page, 'new', 6, 3_000);
  const asked = await reportAsked(page, said, id);
  await talks(page, 60_000); // he speaks until the reply is in and waiting, however long that takes
  await expect.poll(() => waitsForHim(page, asked), { timeout: 30_000, message: 'the reply is in and waits for him' }).toBe(true);
  await agent!.pushTurn(true); // the turn opens while he is still speaking
  await talks(page, 1_000); // about a second more, then he stops
  await page.waitForTimeout(4_000); // he has stopped; the turn is still open
  expect((await starts(page)).filter((s) => s.t > asked), 'nothing sounded').toHaveLength(0);
  await expect(page.getByTestId('wants-to-speak')).toBeVisible();
  const t0 = Date.now();
  await agent!.pushTurn(false);
  await expect(speaking(page)).toBeVisible({ timeout: 3_000 });
  const first = (await starts(page)).filter((s) => s.t > asked)[0];
  expect(first.t, 'at the close').toBeGreaterThanOrEqual(t0);
  expect(first.v).toBe(1);
});

test('DX-27c: a steady noise under his voice level does not starve the reply', async ({ page }) => {
  const id = 'DX-27c';
  const said = await gateRig(page, 'new', 6, 3_000);
  const asked = await reportAsked(page, said, id);
  await talks(page, 25_000, 1.0);
  await expect.poll(async () => (await starts(page)).filter((s) => s.t > asked).length, { timeout: 30_000 }).toBeGreaterThan(0);
  const first = (await starts(page)).filter((s) => s.t > asked)[0];
  expect(first.t - (asked + 3_000), 'after the first wait, as before').toBeLessThan(1_500);
});

test('DX-27d: a sound over his voice level that never stops — the reply starts at the cap, and no stall watch kills it', async ({ page }) => {
  const id = 'DX-27d';
  const LATE = 32_000;
  const said = await gateRig(page, 'classic', 6, LATE); // synthesis + 15 s of waiting is past both FIRST_AUDIO_MS (45 s) watches
  const q = brain.ask(`${id} owner turn one`);
  await agent!.freeState('processing');
  await agent!.pushTurn(false);
  brain.endTurn(brain.startTurn('', q), `${id} the answer to what you said.`);
  await expect.poll(() => times(said, `${id} the answer`), { timeout: 45_000, intervals: [50] }).toBe(1);
  const asked = Date.now();
  await talks(page, LATE + 32_000, 2.0);
  await expect.poll(async () => (await starts(page)).filter((s) => s.t > asked).length, { timeout: LATE + 27_000, message: 'it starts in the end' }).toBeGreaterThan(0);
  const first = (await starts(page)).filter((s) => s.t > asked)[0];
  expect(first.t - (asked + LATE), 'not before the cap').toBeGreaterThan(14_000);
  expect(first.t - (asked + LATE), 'at the cap').toBeLessThan(17_000);
  await expect(speaking(page)).toBeVisible({ timeout: 3_000 });
});

test('DX-27e: a duck asked while nothing sounds — the reply that starts after him is at full volume', async ({ page }) => {
  const id = 'DX-27e';
  const said = await gateRig(page, 'new', 8, 3_000);
  const asked = await reportAsked(page, said, id);
  await talks(page, 5_000);
  await page.waitForTimeout(1_000);
  await agent!.call('duck', { on: true, seq: 1 }); // while synthesizing
  await page.waitForTimeout(3_000);
  await agent!.call('duck', { on: true, seq: 2 }); // while it waits for him
  const first = await startsAfterHim(page, asked);
  expect(first.v, 'full volume at the start').toBe(1);
  await expect(speaking(page)).toBeVisible({ timeout: 3_000 });
  const vol = () => page.evaluate(() => (window as unknown as { __el?: HTMLMediaElement }).__el?.volume ?? -1);
  expect(await vol(), 'full while it sounds').toBe(1);
  await agent!.call('duck', { on: true, seq: 3 }); // and a duck over a sounding reply does lower it: the reading can differ
  await expect.poll(vol, { timeout: 1_000 }).toBeCloseTo(0.3, 1);
});

test('DX-27f: stop while the reply waits — silent for good, and the next reply is spoken', async ({ page }) => {
  const id = 'DX-27f';
  const said = await gateRig(page, 'new', 6, 3_000);
  const asked = await reportAsked(page, said, id);
  await talks(page, 7_000);
  await page.waitForTimeout(4_500); // the audio is in, it waits
  await agent!.command('stop');
  await page.waitForTimeout(8_000);
  expect((await starts(page)).filter((s) => s.t > asked), 'never sounded').toHaveLength(0);
  await expect(speaking(page)).toHaveCount(0);
  const again = await reportAsked(page, said, id, ' two');
  await expect.poll(async () => (await starts(page)).filter((s) => s.t > again).length, { timeout: 15_000, message: 'the next reply is not swallowed' }).toBeGreaterThan(0);
  await page.waitForTimeout(3_000);
  expect((await starts(page)).filter((s) => s.t > asked), 'only the new one').toHaveLength(1);
});

test('DX-27g: a long reply whose later pieces arrive while it waits still waits', async ({ page }) => {
  await page.addInitScript(() => {
    const f = window.fetch.bind(window);
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!String(input instanceof Request ? input.url : input).includes('/api/tts/stream')) return f(input, init);
      let n = 0;
      const body = new ReadableStream<Uint8Array>({
        async pull(c) {
          if (n >= 4) return c.close();
          if (n) await new Promise((r) => setTimeout(r, 1_000));
          n++;
          c.enqueue(new Uint8Array(24_000 * 2 * 10)); // one 10 s piece
        },
      });
      return new Response(body, { headers: { 'x-sample-rate': '24000' } });
    };
  });
  await gateRig(page, 'new', 6, 0);
  const t0 = Date.now();
  await talks(page, 9_000);
  brain.exchange('[inbox] a session report', report('DX-27g'), { auto: true });
  await startsAfterHim(page, t0);
});

test('DX-27h: ▶ on a held reply plays it now, his voice or not', async ({ page }) => {
  const id = 'DX-27h';
  const said = await gateRig(page, 'new', 6, 1_000);
  await agent!.pushTurn(true);
  await reportAsked(page, said, id);
  await expect(page.getByTestId('wants-to-speak')).toBeVisible({ timeout: 8_000 });
  await talks(page, 12_000);
  const t0 = Date.now();
  await page.getByTestId('want-play').tap();
  await expect.poll(async () => (await starts(page)).filter((s) => s.t > t0).length, { timeout: 15_000 }).toBeGreaterThan(0);
  expect((await starts(page)).filter((s) => s.t > t0)[0].t - t0, 'his own tap: at once').toBeLessThan(1_500);
});

test('DX-27i: a later unit of an early reply that is already sounding is asked once, as before', async ({ page }) => {
  const id = 'DX-27i';
  const said = await gateRig(page, 'new', 5, 300);
  const q = brain.ask(`${id} owner turn one`);
  await agent!.freeState('processing');
  await agent!.pushTurn(false);
  const run = brain.startTurn('', q);
  expect(await agent!.early(`T${id}`, 1, `${id} first unit of the reply.`)).toBe('ok');
  await expect(speaking(page)).toBeVisible({ timeout: 8_000 });
  await talks(page, 15_000); // over the reply, no turn yet
  expect(await agent!.early(`T${id}`, 2, `${id} second unit of the reply.`)).toBe('ok');
  await expect.poll(async () => (await starts(page)).length, { timeout: 30_000 }).toBeGreaterThan(1);
  const s = await starts(page);
  expect(times(said, `${id} second unit`)).toBe(1);
  expect(s[1].t - s[0].t, 'the second unit follows the first, not his silence').toBeLessThan(7_000);
  brain.endTurn(run, `${id} first unit of the reply. ${id} second unit of the reply.`); // an open run would be the next test's newest (and unshown) message
});

// ── DX-29 FIRST PIECE (12-25): in "new" a reply plays as soon as its first sentence is made. The speech door here is a
// fake in the page: a framed v1 stream whose piece i is written `at[i]` ms after the ask (when it "is made"), `secs[i]`
// of one constant level per piece — so what was HEARD is read back from the wavs that played to their end.
type Door = { at: number[]; secs: number[]; done?: number; old?: boolean; say?: string[] };
type Heard = { asked: number[]; sent: number[]; done: number; plays: { t: number; src: string; v: number }[]; ended: { t: number; runs: [number, number][] }[] };
async function fakeDoor(page: Page, first: Door, later: Door = first) {
  await page.addInitScript(([first, later]: Door[]) => {
    const w = window as unknown as { __ozQuietIgnoreMic: boolean; __ozRig: boolean; __door: { sent: number[]; done: number; asks: number; asked: number[]; plays: unknown[]; ended: unknown[] } };
    w.__ozQuietIgnoreMic = true;
    w.__ozRig = true;
    w.__door = { sent: [], done: 0, asks: 0, asked: [], plays: [], ended: [] };
    const frame = (type: number, payload: Uint8Array) => {
      const f = new Uint8Array(5 + payload.length);
      f[0] = type;
      new DataView(f.buffer).setUint32(1, payload.length, true);
      f.set(payload, 5);
      return f;
    };
    const fetch0 = window.fetch.bind(window);
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!String(input instanceof Request ? input.url : input).includes('/api/tts/stream')) return fetch0(input, init);
      const text = String(JSON.parse(String(init?.body || '{}')).text || '');
      if (!text.includes('zulu')) return new Response(new Uint8Array(4_800), { headers: { 'x-sample-rate': '24000' } });
      const plan = w.__door.asks++ ? later : first;
      w.__door.asked.push(Date.now());
      const parts = plan.say || text.split(/(?<=[.!?])\s+/);
      const timers: number[] = [];
      let sample = 0;
      let from = 0;
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          plan.at.forEach((at, i) => {
            const n = Math.round(plan.secs[i] * 24_000);
            const charStart = text.indexOf(parts[i], from);
            from = charStart + parts[i].length;
            const meta = { i, charStart, charEnd: from, sample, via: 'rig', ...(plan.old ? {} : { samples: n }) };
            sample += n;
            timers.push(window.setTimeout(() => {
              c.enqueue(frame(3, new TextEncoder().encode(JSON.stringify(meta))));
              c.enqueue(frame(1, new Uint8Array(new Int16Array(n).fill((i + 1) * 1000).buffer)));
              w.__door.sent[i] = Date.now();
            }, at));
          });
          timers.push(window.setTimeout(() => {
            w.__door.done = Date.now();
            c.close();
          }, plan.done ?? plan.at[plan.at.length - 1] + 20));
          init?.signal?.addEventListener('abort', () => {
            timers.forEach(clearTimeout);
            c.error(new DOMException('aborted', 'AbortError'));
          });
        },
      });
      return new Response(body, { headers: { 'x-sample-rate': '24000', 'x-tts-framing': 'v1' } });
    };
    // what the deck played: every blob wav it started, and — once it played to its END — the levels in it
    const blobs = new Map<string, Blob>();
    const make = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (b: Blob | MediaSource) => {
      const url = make(b);
      if (b instanceof Blob && b.type === 'audio/wav') blobs.set(url, b);
      return url;
    };
    const play = HTMLMediaElement.prototype.play;
    const hooked = new WeakSet<HTMLMediaElement>();
    // what each element was told to play: by the time 'ended' reaches us the deck has refilled or cleared its src
    const saying = new WeakMap<HTMLMediaElement, Blob | undefined>();
    HTMLMediaElement.prototype.play = function (...a: []) {
      if (this.src.startsWith('blob:')) {
        w.__door.plays.push({ t: Date.now(), src: this.src, v: this.volume });
        saying.set(this, blobs.get(this.src));
        if (!hooked.has(this)) {
          hooked.add(this);
          this.addEventListener('ended', () => {
            const b = saying.get(this);
            const e = { t: Date.now(), runs: [] as [number, number][] };
            w.__door.ended.push(e);
            void b?.arrayBuffer().then((buf) => {
              const runs: [number, number][] = [];
              for (const s of new Int16Array(buf, 44)) {
                const v = Math.round(s / 1000);
                const last = runs[runs.length - 1];
                if (last && last[0] === v) last[1]++;
                else runs.push([v, 1]);
              }
              e.runs = runs;
            });
          }, true); // capture: before the deck's own listener — its microtasks may already be playing the next speech
        }
      }
      return play.apply(this, a);
    };
  }, [first, later]);
}
const door = (page: Page) => page.evaluate(() => (window as unknown as { __door: Heard }).__door);
/** [piece number, samples] of everything that played to its end, in the order it sounded */
const heard = async (page: Page) =>
  (await door(page)).ended.flatMap((e) => e.runs).reduce<[number, number][]>((out, [v, n]) => {
    const last = out[out.length - 1];
    if (last && last[0] === v) last[1] += n;
    else out.push([v, n]);
    return out;
  }, []);
const whole = (secs: number[]) => secs.map((s, i) => [i + 1, s * 24_000]);
/** a report that the fake door will speak, `n` sentences */
const SENT = ['The zulu report begins here.', 'Then the second sentence follows.', 'And the third one ends it.'];
async function firstRig(page: Page, c: 'new' | 'classic', plan: Door, text = SENT.slice(0, plan.at.length).join(' ')) {
  test.setTimeout(150_000);
  await conv(page, c);
  await fakeDoor(page, plan);
  await enterHandsFree(page);
  await allHeard(page);
  brain.exchange('[inbox] a session report', text, { auto: true });
  await expect.poll(async () => page.evaluate(() => (window as unknown as { __door: { asks: number } }).__door.asks), { timeout: 45_000, intervals: [50] }).toBe(1);
}
const sent = async (page: Page, i: number) => {
  await expect.poll(async () => (await door(page)).sent[i] || 0, { timeout: 30_000, intervals: [50] }).toBeGreaterThan(0);
  return (await door(page)).sent[i];
};
const played = async (page: Page) => (await door(page)).plays.length;
const ends = async (page: Page, n: number) => expect.poll(async () => (await door(page)).ended.filter((e) => e.runs.length).length, { timeout: 30_000, intervals: [100] }).toBeGreaterThanOrEqual(n);
/** nothing on the deck any more */
async function idle(page: Page) {
  await expect(speaking(page)).toBeHidden({ timeout: 3_000 });
  await expect(paused(page)).toBeHidden({ timeout: 3_000 });
}

test('DX-29a new: the first sentence sounds before the second is made; a pause, then each sentence once, whole, in order', async ({ page }) => {
  await firstRig(page, 'new', { at: [600, 4_600], secs: [2, 2] });
  await ends(page, 2);
  await page.waitForTimeout(500);
  const d = await door(page);
  console.log(`  [DX-29a] first sound ${d.plays[0].t - d.sent[0]} ms after piece 1 was made, ${d.sent[1] - d.plays[0].t} ms before piece 2; silence between them ${d.plays[1].t - d.ended[0].t} ms; piece 2 → sound ${d.plays[1].t - d.sent[1]} ms`);
  expect(d.plays[0].t, 'sounds before piece 2 is made').toBeLessThan(d.sent[1]);
  expect(d.plays[1].t - d.sent[1], 'the next sentence plays by itself').toBeLessThan(600);
  expect(await heard(page)).toEqual(whole([2, 2]));
  expect(d.plays.length).toBe(2);
});

test('DX-29b classic: as today — nothing sounds until the stream is done, one wav', async ({ page }) => {
  await firstRig(page, 'classic', { at: [600, 4_600], secs: [2, 2] });
  await ends(page, 1);
  const d = await door(page);
  console.log(`  [DX-29b] first sound ${d.plays[0].t - d.sent[0]} ms after piece 1 was made`);
  expect(d.plays[0].t, 'not before the stream is done').toBeGreaterThanOrEqual(d.done);
  expect(d.plays.length).toBe(1);
  expect(await heard(page)).toEqual(whole([2, 2]));
});

test('DX-29b2 classic: the third 10 s wav arrives while the second plays (a slow voice) — it is played, not the first one again', async ({ page }) => {
  await firstRig(page, 'classic', { at: [300, 600, 16_000], secs: [10, 10, 10] });
  await ends(page, 2);
  await sent(page, 2);
  await expect.poll(async () => (await door(page)).ended.filter((e) => e.runs.length).length, { timeout: 30_000 }).toBeGreaterThanOrEqual(3);
  await page.waitForTimeout(1_000);
  expect(await heard(page)).toEqual(whole([10, 10, 10]));
  expect(await played(page)).toBe(3);
});

test('DX-29c new, a door that says no lengths (today’s Mac): a sentence plays when the next one’s mark says it is in', async ({ page }) => {
  await firstRig(page, 'new', { old: true, at: [600, 1_600, 6_600], secs: [2, 2, 2] });
  await ends(page, 3);
  const d = await door(page);
  console.log(`  [DX-29c] first sound ${d.plays[0].t - d.sent[1]} ms after piece 2 was made`);
  expect(d.plays[0].t).toBeGreaterThanOrEqual(d.sent[1]);
  expect(d.plays[0].t, 'before the third').toBeLessThan(d.sent[2]);
  expect(await heard(page)).toEqual(whole([2, 2, 2]));
});

test('DX-29d new: talked over in the gap — paused, the next sentence comes in silently, "over" plays it once; a duck holds too', async ({ page }) => {
  await firstRig(page, 'new', { at: [600, 7_000], secs: [1.5, 2] });
  await ends(page, 1);
  await expect(speaking(page), 'the gap is part of the speech').toBeVisible();
  await agent!.call('duck', { on: true, seq: 1 });
  await agent!.pushTurn(true);
  await expect(paused(page)).toBeVisible({ timeout: 1_500 });
  await sent(page, 1);
  await page.waitForTimeout(2_000);
  expect(await played(page), 'nothing sounds over him').toBe(1);
  await expect(paused(page)).toBeVisible();
  await agent!.pushTurn(false);
  await ends(page, 2);
  expect(await heard(page)).toEqual(whole([1.5, 2]));
  expect(await played(page)).toBe(2);
});

test('DX-29d2 new: a duck that lands in the gap is on the next sentence', async ({ page }) => {
  await firstRig(page, 'new', { at: [600, 5_000], secs: [1.5, 2] });
  await ends(page, 1);
  await agent!.call('duck', { on: true, seq: 1 });
  await ends(page, 2);
  const d = await door(page);
  expect(d.plays[1].v).toBeCloseTo(0.3 * d.plays[0].v, 2);
  expect(await heard(page)).toEqual(whole([1.5, 2]));
});

test('DX-29e new: stopped in the gap — what comes after never sounds', async ({ page }) => {
  await firstRig(page, 'new', { at: [600, 6_000], secs: [1.5, 2], done: 6_500 });
  await ends(page, 1);
  await page.getByRole('button', { name: 'stop speaking' }).tap();
  await idle(page);
  await page.waitForTimeout(7_000);
  expect(await played(page)).toBe(1);
  await idle(page);
});

test('DX-29f new: the last sentence late, the stream done well after it — both sound, then the deck closes by itself', async ({ page }) => {
  await firstRig(page, 'new', { at: [600, 5_000], secs: [1.5, 1.5], done: 9_000 });
  await ends(page, 2);
  await expect(speaking(page), 'waiting for the stream’s end').toBeVisible();
  await expect.poll(async () => (await door(page)).done, { timeout: 15_000 }).toBeGreaterThan(0);
  await idle(page);
  expect(await heard(page)).toEqual(whole([1.5, 1.5]));
});

test('DX-29g new: a door piece cut inside a sentence is never played on its own', async ({ page }) => {
  const say = ['The zulu report is one very long sentence that the door', 'cuts at a space because it is long.'];
  await firstRig(page, 'new', { at: [600, 4_600], secs: [2, 2], say }, say.join(' '));
  await ends(page, 1);
  const d = await door(page);
  expect(d.plays[0].t).toBeGreaterThanOrEqual(d.sent[1]);
  expect(await heard(page)).toEqual(whole([2, 2]));
  expect(d.plays.length).toBe(1);
});

test('DX-29h new: a sentence that arrives after the one before it started is not replaced by an older one', async ({ page }) => {
  // piece 3 arrives while piece 2 plays: the twin element still holds piece 1
  await firstRig(page, 'new', { at: [300, 600, 3_600], secs: [2, 2, 2] });
  await ends(page, 3);
  await page.waitForTimeout(1_000);
  expect(await heard(page)).toEqual(whole([2, 2, 2]));
  expect(await played(page)).toBe(3);
});

test('DX-29i new: paused and resumed in the gap — the next sentence once, at its time', async ({ page }) => {
  await firstRig(page, 'new', { at: [600, 6_000], secs: [1.5, 2] });
  await ends(page, 1);
  await page.getByRole('button', { name: 'pause speech' }).tap();
  await expect(paused(page)).toBeVisible();
  await page.getByRole('button', { name: 'resume speech' }).tap();
  await expect(speaking(page)).toBeVisible();
  await page.waitForTimeout(500);
  expect(await played(page), 'the finished sentence is not said again').toBe(1);
  await ends(page, 2);
  expect(await heard(page)).toEqual(whole([1.5, 2]));
  expect(await played(page)).toBe(2);
});

test('DX-29j new: an early unit of two sentences sounds before its second sentence is made', async ({ page }) => {
  const id = 'DX-29j';
  test.setTimeout(150_000);
  await conv(page, 'new');
  await fakeDoor(page, { at: [700, 4_700], secs: [2, 2] });
  await enterHandsFree(page);
  await allHeard(page);
  const q = brain.ask(`${id} owner turn one`);
  await agent!.freeState('processing');
  await agent!.pushTurn(false);
  const run = brain.startTurn('', q);
  expect(await agent!.early(`T${id}`, 1, `${SENT[0]} ${SENT[1]}`)).toBe('ok');
  await ends(page, 2);
  const d = await door(page);
  console.log(`  [DX-29j] early unit: first sound ${d.plays[0].t - d.sent[0]} ms after sentence 1 was made, ${d.sent[1] - d.plays[0].t} ms before sentence 2`);
  expect(d.plays[0].t).toBeLessThan(d.sent[1]);
  expect(await heard(page)).toEqual(whole([2, 2]));
  brain.endTurn(run, `${SENT[0]} ${SENT[1]}`);
});

test('DX-29k new: a seek past what has been cut waits for the sentence that holds it, and starts there', async ({ page }) => {
  await firstRig(page, 'new', { at: [600, 6_000], secs: [2, 6] });
  await expect.poll(() => played(page), { timeout: 30_000, intervals: [50] }).toBe(1);
  const bar = await page.locator('.oz-seek').boundingBox();
  await page.mouse.click(bar!.x + bar!.width * 0.85, bar!.y + bar!.height / 2);
  await sent(page, 1);
  await ends(page, 1);
  await expect.poll(() => played(page), { timeout: 10_000 }).toBeGreaterThan(1);
  await expect.poll(async () => (await door(page)).ended.filter((e) => e.runs.some(([v]) => v === 2)).length, { timeout: 20_000 }).toBe(1);
  const d = await door(page);
  const on = d.plays[d.plays.length - 1];
  const end = d.ended.find((e) => e.runs.some(([v]) => v === 2))!;
  console.log(`  [DX-29k] after the seek the second sentence played ${end.t - on.t} ms of its 6000`);
  expect(on.t, 'not before the sentence is in').toBeGreaterThanOrEqual(d.sent[1]);
  expect(end.t - on.t, 'from the point he chose, not from its start').toBeLessThan(5_300);
  await idle(page);
});

// the numbers of the report: one reply, two early units. Unit 1 is one sentence (made in 0.5 s, 2 s long); unit 2 is
// two sentences and arrives while unit 1 plays: sentence 1 made 0.9 s after the ask, sentence 2 4 s later (the Mac's
// pace in replay c04). Prints first sound and the silence between the units; run it on both apps.
test('DX-29m measure: first sound of a unit, and the silence before the next one', async ({ page }) => {
  const id = 'DX-29m';
  test.setTimeout(150_000);
  await conv(page, 'new');
  const two = ['Then the zulu second sentence follows.', SENT[2]];
  await fakeDoor(page, { at: [500], secs: [2] }, { at: [900, 4_900], secs: [3, 3], say: two });
  await enterHandsFree(page);
  await allHeard(page);
  const q = brain.ask(`${id} owner turn one`);
  await agent!.freeState('processing');
  await agent!.pushTurn(false);
  const run = brain.startTurn('', q);
  expect(await agent!.early(`T${id}`, 1, SENT[0])).toBe('ok');
  await expect.poll(() => played(page), { timeout: 30_000, intervals: [50] }).toBeGreaterThan(0);
  await page.waitForTimeout(800);
  expect(await agent!.early(`T${id}`, 2, two.join(' '))).toBe('ok');
  await expect.poll(async () => (await heard(page)).reduce((n, [, x]) => n + x, 0), { timeout: 40_000 }).toBe(8 * 24_000);
  const d = await door(page);
  const next = d.plays[1];
  console.log(`  [DX-29m] unit 1: first sound ${d.plays[0].t - d.asked[0]} ms after its ask · unit 2: ${next.t - d.asked[1]} ms after its ask, silence after unit 1 = ${next.t - d.ended[0].t} ms · silence inside unit 2 = ${d.plays.length > 2 ? d.plays[2].t - d.ended[1].t : 0} ms`);
  brain.endTurn(run, [SENT[0], ...two].join(' '));
});

// DX-30 (R1231-27, 12-30 19:01): the "run over" event of a spoken reply never reached the phone. The reply had been said
// to its end, but the page went on waiting for it: the next turn's sentences were all refused, and its reply stayed silent.
for (const [arm, pauseMs] of [['a: the next turn comes a while later', 9_000], ['b: the next turn comes at once', 0]] as const)
  test(`DX-30${arm} — the reply before it is over, the new one speaks from its first sentence`, async ({ page }) => {
    test.setTimeout(150_000);
    const said = await recordSpeech(page, 1, 200);
    await page.addInitScript(() => {
      const w = window as unknown as { __lostIdle: number; EventSource: typeof EventSource };
      w.__lostIdle = 0;
      w.EventSource = class extends EventSource {
        set onmessage(f: ((ev: MessageEvent) => void) | null) {
          super.onmessage = f && ((ev: MessageEvent) => (this.url.includes('/api/run-events') && ev.data === 'idle' ? void w.__lostIdle++ : f(ev)));
        }
      } as typeof EventSource;
    });
    await enterHandsFree(page);
    await allHeard(page);
    brain.ask(`DX-30${arm[0]} owner turn one`);
    await agent!.freeState('processing');
    await agent!.pushTurn(false);
    const run1 = brain.startTurn('');
    await expect(page.getByTestId('working-row')).toBeVisible({ timeout: 15_000 });
    const one = ['DX-30 they did not take.', 'The rule asks for a name.'];
    for (const [i, t] of one.entries()) expect(await agent!.early(`T30${arm[0]}1`, i + 1, t)).toBe('ok');
    await agent!.early(`T30${arm[0]}1`, 3, '', true);
    await expect.poll(() => said.filter((t) => t.includes('asks for a name')).length, { timeout: 10_000 }).toBe(1);
    brain.endTurn(run1, `${one.join(' ')} The list has not started.`); // the brain's own last line never came as a sentence
    await expect(speaking(page)).toHaveCount(0, { timeout: 15_000 });
    await page.waitForTimeout(pauseMs);
    if (pauseMs) {
      expect(said.filter((t) => t.includes('list has not started')), 'the rest of reply 1 is said without waiting for a next turn').toHaveLength(1);
      await expect(bars(page), 'reply 1 is over, its event lost: the mic is on by itself').toHaveAttribute('data-mic', 'on', { timeout: 5_000 });
    } else if ((await bars(page).getAttribute('data-mic')) === 'off') {
      await touchTap(page, bars(page)); // at once = they tap the mic on to say it
      await expect(bars(page)).toHaveAttribute('data-mic', 'on', { timeout: 5_000 });
    }

    brain.ask(`DX-30${arm[0]} owner turn two`);
    await agent!.freeState('processing');
    await agent!.pushTurn(false);
    const run2 = brain.startTurn('');
    await page.waitForTimeout(3_000); // the model thinks; the page has polled
    const took = [await agent!.early(`T30${arm[0]}2`, 1, 'DX-30 two of them are leads.')];
    await page.waitForTimeout(2_500);
    if (pauseMs) {
      expect(took[0], 'the new turn is not refused').toBe('ok');
      expect(said.filter((t) => t.includes('two of them are leads')), 'and speaks while it is still being written').toHaveLength(1);
    }
    await expect(bars(page), 'reply 2 is still being written: the mic stays off, whatever of reply 1 was said meanwhile').toHaveAttribute('data-mic', 'off');
    brain.endTurn(run2, 'DX-30 two of them are leads. Only you can close them.');
    await expect.poll(() => said.join(' '), { timeout: 20_000, message: 'reply 2 is said to its end' }).toContain('Only you can close them');
    await expect(speaking(page)).toHaveCount(0, { timeout: 15_000 });
    await expect(bars(page), 'reply 2 is over, its event lost: the mic is on by itself').toHaveAttribute('data-mic', 'on', { timeout: 5_000 });
    await page.waitForTimeout(3_000);
    for (const t of [...one, 'list has not started', 'two of them are leads', 'Only you can close them'])
      expect(said.filter((x) => x.includes(t.replace('DX-30 ', ''))), `once: ${t}`).toHaveLength(1);
    expect(await page.evaluate(() => (window as unknown as { __lostIdle: number }).__lostIdle), 'the rig did lose the event').toBeGreaterThan(0);
  });

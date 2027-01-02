// A spoken reply keeps its feeling plan through the brain (owner 12-08: "all I see is green"). A REAL voice
// turn (modality voice, YGG_VOICE=1) on MAIN — the coordinator, on the root engine — whose reply is words +
// a <feel> plan (the mock upstream's `reply b64:`) goes through Run::flush_text's speech shaping. Then:
// the stored reply keeps the plan, verbatim, after the words; the bubble and the voice never show or say
// it; the phone at 360 px shows the planned feelings at their words, in ≥ 3 colours.
// Run by sim/feel-voice-e2e.sh (its own brain, mock, fake door, app). Never the live brain.
import { type Page, expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const BRAIN = process.env.FV_BRAIN || 'http://127.0.0.1:27760';
const DOOR = process.env.FV_DOOR || 'http://127.0.0.1:27762';
const SID = process.env.FV_SESSION || '';
const SLUG = process.env.FV_SLUG || 'main';
const THEME = process.env.FV_THEME ?? 'utopia'; // the owner's world
// gate = assert the fix; before = only capture how a brain without it looks (no assertions on the plan);
// degraded = the flattened plan; tags = inline [mood:x] tags (spec rev 6, MAIN's reply of 12-08 18:25)
const MODE = process.env.FV_MODE || 'gate';
// voice = a spoken turn (modality voice: the voice note, the brain's speech shaping); typed = a written one
// (no modality: stored as written — the owner's 18:25 turn)
const TURN = process.env.FV_TURN || 'voice';
const SHOTS = process.env.FV_SHOTS || path.join(__dirname, '..', 'test-results', 'feel-voice');
fs.mkdirSync(SHOTS, { recursive: true });

// The sample promises nothing: a reply that says "I'll …" and starts nothing gets the brain's own note
// (claims::mark_promise), which is spoken too, so the voice would not get exactly these words
const WORDS =
  "I checked the voice path tonight and the marks travel with the audio. Each sentence now carries its own start, so the caption knows where it is. Then the room road test failed again, which is just great. We fix it tonight, and after that everything is green.";
const PLAN = `<feel>
calm
"Each sentence": focused
"Then the room road": frustrated
"just great": frustrated sarcastic
"We fix": determined
</feel>`;
// degraded = the plan as a stored reply holds it after the old speech shaping flattened it (unknown words
// and a stance-only cue included): the phone must still hide it, never speak it, and read it as the plan
const FLAT =
  'feel calm "Each sentence": focused, informative "Then the room road": frustrated "just great": sarcastic "We fix": determined, inviting /feel';
// tags: MAIN's reply of 12-08 18:25 (msg_63224e4e…, a typed turn), verbatim — one keyed tag per line; live
// the bubble showed every tag, the voice said them, one colour (owner's screenshot 18:26)
const TAG_LINES = [
  "Well, finally — I've been waiting all day to try this!",
  'That colour fix we shipped tonight? That was us, and now I get to show it off.',
  'Every little tag here should light your screen up as I speak — watch the words walk through my moods.',
  'And when you answer me out loud, my watcher catches what your voice does to mine, and paints the after-picture for you.',
];
const OWNER_1825 = ['[mood:happy] ', '[mood:proud] ', '[mood:playful] ', '[mood:curious] '].map((t, k) => t + TAG_LINES[k]).join('\n');
// FV_REPLY_FILE (before mode): answer with that text instead — e.g. a live reply as it was stored
const REPLY = process.env.FV_REPLY_FILE
  ? fs.readFileSync(process.env.FV_REPLY_FILE, 'utf8')
  : MODE === 'degraded'
    ? `${WORDS} ${FLAT}`
    : MODE === 'tags'
      ? OWNER_1825
      : `${WORDS}\n\n${PLAN}`;
// a tag the phone must hide (backticked code mentions aside): [mood:x] [emotion: x] [feel=x] [happy]…, or one
// whose brackets an old speech shaping took off ("mood:happy")
const TAG_SHOWN = /\[(?:mood|emotion|feel)\s*[:=][^\]]*\]|\[(?:calm|curious|focused|determined|frustrated|proud|happy|playful)\]|(?<![\w`[])(?:mood|emotion|feel)[:=]\w/i;

test.beforeEach(async ({ page }) => {
  if (THEME) await page.addInitScript((t) => localStorage.setItem('theme', t), THEME);
});

const deck = (page: Page) => page.locator('.oz-deck:has(.oz-dk1)');

const look = (page: Page) =>
  page.evaluate(() => {
    const d = document.querySelector('.oz-deck');
    const m = document.querySelector('[data-testid="speech-caption"] .oz-mark');
    const l1 = document.querySelector('.oz-deck .l1');
    return {
      emo: d?.getAttribute('data-emo') ?? null,
      stance: d?.getAttribute('data-stance') ?? null,
      l1: l1?.textContent || '',
      word: m?.textContent || '',
      color: m ? getComputedStyle(m).color : '',
      wave: m && getComputedStyle(m, '::after').content !== 'none' ? getComputedStyle(m, '::after').backgroundColor : '',
    };
  });

/** play the stored reply: the listen chip (the deck's own path, the reply's text as stored), or, while the
 *  deck is open, seek back to its start */
async function play(page: Page) {
  if (await deck(page).count()) {
    const bar = await page.locator('.oz-deck .oz-seek').boundingBox();
    if (bar) {
      await page.mouse.move(bar.x + bar.width * 0.01, bar.y + bar.height / 2);
      await page.mouse.down();
      await page.mouse.up();
      return;
    }
  }
  await page.getByTestId('listen-chip').click();
}

/** the card while it shows `want` at a word matching `word`, after the 250 ms fade; a screenshot then */
async function capture(page: Page, name: string, want: { emo: string; stance: string; word: RegExp }) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const ok = await page
      .waitForFunction(
        (w) => {
          const d = document.querySelector('.oz-deck');
          const m = document.querySelector('[data-testid="speech-caption"] .oz-mark');
          return d?.getAttribute('data-emo') === w.emo && d?.getAttribute('data-stance') === w.stance && new RegExp(w.word).test(m?.textContent || '');
        },
        { emo: want.emo, stance: want.stance, word: want.word.source },
        { timeout: 20_000, polling: 'raf' }
      )
      .then(() => true)
      .catch(() => false);
    if (ok) {
      await page.waitForTimeout(280);
      // the lit word's colour fades in over 250 ms (brand.css): read it once the fade is over, also on a busy machine
      await page
        .waitForFunction(
          () => !document.querySelector('[data-testid="speech-caption"] .oz-mark')?.getAnimations().length,
          null,
          { timeout: 5_000, polling: 'raf' }
        )
        .catch(() => {});
      const s = await look(page);
      if (s.emo === want.emo && s.stance === want.stance && want.word.test(s.word)) {
        await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
        await deck(page).screenshot({ path: path.join(SHOTS, `${name}-card.png`) }).catch(() => {});
        return s;
      }
    }
    await play(page);
  }
  throw new Error(`the card never showed ${JSON.stringify({ ...want, word: want.word.source })}`);
}

/** the look without the fix: the bubble, and every lit colour and line the card shows over the reply */
async function captureBefore(page: Page) {
  await page.goto(`/session/${SLUG}`);
  if (THEME) await expect(page.locator('html')).toHaveAttribute('data-theme', THEME);
  await expect(page.getByText(REPLY.slice(0, 40), { exact: false }).first()).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: path.join(SHOTS, 'before-bubble.png') });
  await play(page);
  await expect(deck(page)).toBeVisible({ timeout: 30_000 });
  const seen: { word: string; color: string; l1: string; emo: string | null }[] = [];
  let shot = false;
  const end = Date.now() + 25_000;
  while (Date.now() < end && (await deck(page).count())) {
    const s = await look(page).catch(() => null);
    if (!s) break;
    if (s.word && (!seen.length || seen[seen.length - 1].word !== s.word)) seen.push({ word: s.word, color: s.color, l1: s.l1, emo: s.emo });
    if (!shot && (/^(failed|again|just|great)$/.test(s.word) || (process.env.FV_REPLY_FILE && seen.length > 12))) {
      await page.screenshot({ path: path.join(SHOTS, 'before-card-page.png') });
      await deck(page).screenshot({ path: path.join(SHOTS, 'before-card.png') }).catch(() => {});
      shot = true;
    }
    await page.waitForTimeout(80);
  }
  const colours = [...new Set(seen.map((x) => x.color))];
  fs.writeFileSync(path.join(SHOTS, 'before-states.json'), JSON.stringify({ colours, emos: [...new Set(seen.map((x) => x.emo))], seen }, null, 1));
}

const tok = (page: Page, n: string) =>
  page.evaluate((n) => {
    const p = document.createElement('span');
    p.style.color = `color-mix(in srgb, var(${n}) 78%, var(--oz-text))`;
    document.body.appendChild(p);
    const c = getComputedStyle(p).color;
    p.remove();
    return c;
  }, n);

/** lit word colour as brand.css resolves it for a deck wearing data-emo (+ optional data-stance) */
const deckLit = (page: Page, emo: string, stance = 'sincere') =>
  page.evaluate(
    ({ e, st }) => {
      const d = document.createElement('div');
      d.className = 'oz-deck';
      d.setAttribute('data-emo', e);
      d.setAttribute('data-stance', st);
      const cap = document.createElement('div');
      cap.className = 'oz-caption';
      const m = document.createElement('span');
      m.className = 'oz-mark';
      m.textContent = 'x';
      cap.appendChild(m);
      d.appendChild(cap);
      document.body.appendChild(d);
      const c = getComputedStyle(m).color;
      d.remove();
      return c;
    },
    { e: emo, st: stance }
  );

/** spec rev 6: MAIN's 18:25 reply with its [mood:x] tags — stored (typed: as written; voice: the speech
 *  shaping kept every tag, brackets and all), the bubble and the voice never show or say a tag, and the
 *  card wears each line's feeling at its words: happy, proud, happy (playful), curious */
async function tagsGate(page: Page, stored: string) {
  expect(REPLY, 'tags mode answers with MAIN\'s 18:25 reply').toBe(OWNER_1825);
  if (TURN === 'typed') expect(stored, 'a typed turn is stored as written').toBe(REPLY);
  else if (process.env.FV_BRAIN_OLD === '1') {
    // a brain before fix/mood-tag-forms (BIN = the release's): its speech shaping took the brackets off —
    // stored as "mood:happy Well, finally , …": the phone must still hide them and read them
    expect(stored.startsWith("mood:happy Well, finally , I've been waiting"), stored).toBe(true);
  } else {
    expect(stored.startsWith("[mood:happy] Well, finally , I've been waiting"), stored).toBe(true);
    expect(stored, 'no tag lost its brackets').not.toMatch(/(?<![\w[])(?:mood|emotion|feel)[:=]\w/);
  }
  // the 4th line is there unless the voice word cap cut it (live: 60 words, the reply has 68)
  const fourth = stored.includes('And when you answer');
  fs.writeFileSync(path.join(SHOTS, 'turn.json'), JSON.stringify({ turn: TURN, fourth, stored }, null, 1));

  await page.goto(`/session/${SLUG}`);
  if (THEME) await expect(page.locator('html')).toHaveAttribute('data-theme', THEME);
  await expect(page.getByText('That colour fix', { exact: false }).first()).toBeVisible({ timeout: 30_000 });
  const pageText = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
  expect(pageText, 'the bubble never shows a tag').not.toMatch(TAG_SHOWN);
  expect(pageText).toContain('Well, finally');
  await page.screenshot({ path: path.join(SHOTS, 'bubble.png') });

  const reqsBefore = ((await (await fetch(`${DOOR}/reqs`)).json()) as unknown[]).length;
  await play(page);
  await expect(deck(page)).toBeVisible({ timeout: 30_000 });
  const shots = [
    { name: 'happy', want: { emo: 'happy', stance: 'sincere', word: /^(finally|been|waiting|all|day|try)$/ } },
    { name: 'proud', want: { emo: 'proud', stance: 'sincere', word: /^(colour|fix|shipped|tonight|was|us|now|get|show)$/ } },
    { name: 'playful', want: { emo: 'happy', stance: 'sincere', word: /^(little|tag|here|should|light|screen|speak|watch|words|walk|through|moods)$/ } },
    ...(fourth ? [{ name: 'curious', want: { emo: 'curious', stance: 'sincere', word: /^(answer|out|loud|watcher|catches|voice|does|mine|paints)$/ } }] : []),
  ];
  const colours = new Set<string>();
  const seen: Record<string, unknown> = {};
  const greenLit = await tok(page, '--oz-success');
  const infoLit = await tok(page, '--oz-info');
  for (const s of shots) {
    const got = await capture(page, s.name, s.want);
    expect(got.color, `${s.name}: the lit word wears ${s.want.emo}'s colour`).toBe(await deckLit(page, s.want.emo, s.want.stance));
    expect(got.color, `${s.name}: derived colour differs from --oz-success`).not.toBe(greenLit);
    expect(got.color, `${s.name}: derived colour differs from --oz-info`).not.toBe(infoLit);
    expect(got.l1.startsWith(`${s.want.emo} · `), got.l1).toBe(true);
    const cap = await page.getByTestId('speech-caption').innerText();
    expect(cap, `${s.name}: the caption never shows a tag`).not.toMatch(TAG_SHOWN);
    colours.add(got.color);
    seen[s.name] = { ...got, caption: cap };
  }
  fs.writeFileSync(path.join(SHOTS, 'states.json'), JSON.stringify(seen, null, 1));
  expect(colours.size, `distinct feeling colours: ${[...colours].join(' ')}`).toBeGreaterThanOrEqual(fourth ? 3 : 2);

  // the voice got the words only
  const words = (TURN === 'typed' ? TAG_LINES.join(' ') : stored.replace(/\[[^\]\n]{1,60}\]\s?|(?<![\w[])(?:mood|emotion|feel)[:=][A-Za-z]+\s?/g, ''))
    .replace(/\s+/g, ' ')
    .trim();
  const reqs = (await (await fetch(`${DOOR}/reqs`)).json()) as { input?: string }[];
  expect(reqs.length).toBeGreaterThan(reqsBefore);
  for (const q of reqs.slice(reqsBefore)) {
    expect(q.input, 'the voice never says a tag').not.toMatch(TAG_SHOWN);
    expect(q.input, 'the voice never says "mood"').not.toMatch(/\bmood\b/i);
    expect(q.input, 'the voice says the words, all of them').toBe(words);
  }
  await page.getByRole('button', { name: 'stop speaking' }).click();
}

/** 12-09 (home MAIN on qwen4: "the cursor stays green"): what a REAL model's reply to FV_PROMPT looks like on
 *  the card — its plan never shown or spoken; every feeling the card takes while it plays, with its word and
 *  colour, into model-result.json (no cue asserted: the model decides; the summary compares engines) */
async function modelRun(page: Page, stored: string) {
  const plan = [...stored.matchAll(/<feel>([\s\S]*?)(?:<\/feel>|$)/gi)].flatMap((m) => m[1].split('\n').map((l) => l.trim()).filter((l) => l.length > 5));
  await page.goto(`/session/${SLUG}`);
  if (THEME) await expect(page.locator('html')).toHaveAttribute('data-theme', THEME);
  const lead = stored.replace(/\s+/g, ' ').trim().split(' ').slice(0, 4).join(' ').replace(/[*_`#]/g, '');
  await expect(page.getByText(lead, { exact: false }).first()).toBeVisible({ timeout: 30_000 });
  const pageText = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
  expect(pageText, 'the bubble never shows a plan').not.toMatch(/<\/?feel>/i);
  for (const l of plan) expect(pageText, `the bubble never shows "${l}"`).not.toContain(l.replace(/\s+/g, ' '));
  await page.screenshot({ path: path.join(SHOTS, 'bubble.png') });
  const reqsBefore = ((await (await fetch(`${DOOR}/reqs`)).json()) as unknown[]).length;
  await play(page);
  await expect(deck(page)).toBeVisible({ timeout: 30_000 });
  const seen: { emo: string | null; stance: string | null; word: string; color: string; l1: string }[] = [];
  const end = Date.now() + 150_000;
  while (Date.now() < end) {
    if (!(await deck(page).count())) break;
    const s = await look(page).catch(() => null);
    if (!s) break;
    const last = seen[seen.length - 1];
    if (s.word && (!last || last.emo !== s.emo || last.stance !== s.stance)) {
      await page.waitForTimeout(300); // the card's 250 ms fade
      const settled = await look(page).catch(() => s);
      seen.push({ emo: s.emo, stance: s.stance, word: s.word, color: settled.color || s.color, l1: s.l1.split(' · ')[0] });
      await deck(page).screenshot({ path: path.join(SHOTS, `feel-${seen.length - 1}-${s.emo || 'none'}.png`) }).catch(() => {});
    }
    await page.waitForTimeout(100);
  }
  const reqs = (await (await fetch(`${DOOR}/reqs`)).json()) as { input?: string }[];
  expect(reqs.length).toBeGreaterThan(reqsBefore);
  for (const q of reqs.slice(reqsBefore)) {
    expect(q.input, 'the voice never says the plan').not.toMatch(/<\/?feel>/i);
    for (const l of plan) expect(q.input, `the voice never says "${l}"`).not.toContain(l);
  }
  fs.writeFileSync(
    path.join(SHOTS, 'model-result.json'),
    JSON.stringify(
      { model: process.env.FV_MODEL || '', prompt: process.env.FV_PROMPT || '', turn: TURN, reply: stored, plan, seen, feelings: seen.map((x) => `${x.emo}/${x.stance}@${x.word}`), colours: [...new Set(seen.map((x) => x.color))] },
      null,
      1
    )
  );
}

// direct theme tokens (spec rev 7: happy/proud/curious are derived via relative oklch(), deadpan dims any feeling)
const DIRECT_TOKEN: Record<string, string> = {
  calm: '--oz-success',
  focused: '--oz-info',
  determined: '--oz-active',
  frustrated: '--oz-danger',
};

/** 12-09: a root's stored reply as the phone gets it (FV_REPLY_FILE, a typed turn: stored as written) —
 *  the bubble and the voice never show or say its plan, and the card shows the feelings of FV_EXPECT
 *  (JSON [{emo, stance, word}], in order; [] = no plan: the card stays "speaking") at their words */
async function replayGate(page: Page, stored: string) {
  const want = JSON.parse(process.env.FV_EXPECT || 'null') as { emo: string; stance: string; word: string }[] | null;
  expect(want, 'FV_EXPECT').not.toBeNull();
  expect(stored, 'a typed turn is stored as written').toBe(REPLY);
  const plan = [...REPLY.matchAll(/<feel>([\s\S]*?)(?:<\/feel>|$)/gi)].flatMap((m) => m[1].split('\n').map((l) => l.trim()).filter((l) => l.length > 5));
  const words = REPLY.replace(/\s*<feel>[\s\S]*$/i, '').replace(/\s+/g, ' ').trim();

  await page.goto(`/session/${SLUG}`);
  if (THEME) await expect(page.locator('html')).toHaveAttribute('data-theme', THEME);
  await expect(page.getByText(words.slice(0, 30), { exact: false }).first()).toBeVisible({ timeout: 30_000 });
  const pageText = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
  expect(pageText, 'the bubble never shows a plan').not.toMatch(/<\/?feel>/i);
  for (const l of plan) expect(pageText, `the bubble never shows "${l}"`).not.toContain(l.replace(/\s+/g, ' '));
  await page.screenshot({ path: path.join(SHOTS, 'bubble.png') });

  const reqsBefore = ((await (await fetch(`${DOOR}/reqs`)).json()) as unknown[]).length;
  await play(page);
  await expect(deck(page)).toBeVisible({ timeout: 30_000 });
  const seen: Record<string, unknown>[] = [];
  if (!want!.length) {
    // no plan: today's look — the card never takes a feeling while the reply plays
    for (let i = 0; i < 20; i++) {
      const s = await look(page);
      expect(s.emo, 'no feeling without a plan').toBeNull();
      if (i === 5) await deck(page).screenshot({ path: path.join(SHOTS, 'speaking-card.png') }).catch(() => {});
      await page.waitForTimeout(250);
    }
  }
  const replayColours = new Map<string, string>();
  for (const [k, w] of want!.entries()) {
    const got = await capture(page, `${k}-${w.emo}`, { emo: w.emo, stance: w.stance, word: new RegExp(w.word) });
    if (w.stance === 'deadpan') {
      expect(got.color, `${w.emo} deadpan: wears --oz-dim`).toBe(await tok(page, '--oz-dim'));
    } else if (DIRECT_TOKEN[w.emo]) {
      expect(got.color, `${w.emo}: wears ${DIRECT_TOKEN[w.emo]}`).toBe(await tok(page, DIRECT_TOKEN[w.emo]));
    } else {
      expect(got.color, `${w.emo}: wears its own derived colour`).toBe(await deckLit(page, w.emo, w.stance));
      expect(got.color, `${w.emo}: differs from --oz-success`).not.toBe(await tok(page, '--oz-success'));
      expect(got.color, `${w.emo}: differs from --oz-info`).not.toBe(await tok(page, '--oz-info'));
    }
    replayColours.set(w.stance === 'deadpan' ? 'deadpan' : w.emo, got.color);
    seen.push({ ...got });
  }
  expect(new Set(replayColours.values()).size, 'every distinct feeling in replay renders a distinct colour').toBe(replayColours.size);
  fs.writeFileSync(path.join(SHOTS, 'states.json'), JSON.stringify(seen, null, 1));

  const reqs = (await (await fetch(`${DOOR}/reqs`)).json()) as { input?: string }[];
  expect(reqs.length).toBeGreaterThan(reqsBefore);
  for (const q of reqs.slice(reqsBefore)) expect(q.input, 'the voice says the words, and only them').toBe(words);
  await page.getByRole('button', { name: 'stop speaking' }).click();
}

test('a voice turn on the root engine: the plan survives the brain, is never shown or spoken, and colours the card', async ({
  page,
  request,
}) => {
  test.setTimeout(MODE === 'model' ? 420_000 : 240_000);
  expect(SID, 'FV_SESSION (the sim MAIN id)').not.toBe('');

  // 1. the voice turn, through the app as the phone's voice path sends it
  const b64 = Buffer.from(REPLY, 'utf8').toString('base64');
  const r = await request.post(`/api/session/${SID}/messages`, {
    data: { text: MODE === 'model' ? process.env.FV_PROMPT || '' : `reply b64: ${b64}`, ...(TURN === 'voice' ? { modality: 'voice' } : {}),
      // the phone's send key: without it the brain files a typed post as a probe and hides it
      key: `feelvoice${Date.now()}`.padEnd(32, '0') },
    timeout: MODE === 'model' ? 360_000 : 180_000,
  });
  expect(r.ok(), await r.text()).toBe(true);

  // 2. the brain's own store: a voice turn, answered with the words shaped for speech and the plan
  //    after them, verbatim (before the fix: "… feel calm \"Each sentence\": focused … /feel")
  const msgs = (await (await fetch(`${BRAIN}/session/${SID}/message`)).json()) as {
    info: { role: string; modality?: string };
    parts: { type: string; text?: string }[];
  }[];
  const user = [...msgs].reverse().find((m) => m.info.role === 'user')!;
  if (TURN === 'voice') expect(user.info.modality, 'the turn is a voice turn').toBe('voice');
  else expect(user.info.modality, 'the turn is a typed turn').not.toBe('voice');
  const last = [...msgs].reverse().find((m) => m.info.role === 'assistant')!;
  const stored = last.parts.filter((p) => p.type === 'text').map((p) => p.text).join('\n');
  fs.writeFileSync(path.join(SHOTS, 'stored-reply.txt'), stored);
  if (MODE === 'before') return captureBefore(page);
  if (MODE === 'tags') return tagsGate(page, stored);
  if (MODE === 'replay') return replayGate(page, stored);
  if (MODE === 'model') return modelRun(page, stored);
  if (MODE === 'degraded') expect(stored, 'the stored reply holds the flattened plan').toBe(`${WORDS} ${FLAT}`);
  else expect(stored, 'the plan is kept, verbatim, after the words').toContain(`\n\n${PLAN}`);
  expect(stored.startsWith(WORDS), 'the words, as shaped for speech').toBe(true);

  // 3. the phone at 360 px: the bubble shows the words, never the plan
  await page.goto(`/session/${SLUG}`);
  if (THEME) await expect(page.locator('html')).toHaveAttribute('data-theme', THEME);
  await expect(page.getByText('which is just great.', { exact: false }).first()).toBeVisible({ timeout: 30_000 });
  const pageText = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
  for (const leak of ['<feel>', 'feel calm', '"Each sentence": focused', 'frustrated sarcastic', '/feel', 'informative', 'inviting'])
    expect(pageText, `the bubble never shows "${leak}"`).not.toContain(leak);
  await page.screenshot({ path: path.join(SHOTS, 'bubble.png') });

  // 4. it speaks the stored reply: the feelings change at their words, in their colours
  const reqsBefore = ((await (await fetch(`${DOOR}/reqs`)).json()) as unknown[]).length;
  await play(page);
  await expect(deck(page)).toBeVisible({ timeout: 30_000 });
  const tok = (n: string) =>
    page.evaluate((n) => {
      const p = document.createElement('span');
      p.style.color = `color-mix(in srgb, var(${n}) 78%, var(--oz-text))`;
      document.body.appendChild(p);
      const c = getComputedStyle(p).color;
      p.remove();
      return c;
    }, n);
  const shots = [
    { name: 'calm', want: { emo: 'calm', stance: 'sincere', word: /^(checked|voice|path|marks|travel)$/ }, token: '--oz-success' },
    { name: 'focused', want: { emo: 'focused', stance: 'sincere', word: /^(sentence|carries|caption|knows)$/ }, token: '--oz-info' },
    { name: 'frustrated', want: { emo: 'frustrated', stance: 'sincere', word: /^(room|road|test|failed)$/ }, token: '--oz-danger' },
    { name: 'sarcastic', want: { emo: 'frustrated', stance: 'sarcastic', word: /^great$/ }, token: '--oz-danger' },
    { name: 'determined', want: { emo: 'determined', stance: 'sincere', word: /^(fix|it|tonight)$/ }, token: '--oz-active' },
  ];
  const colours = new Set<string>();
  const seen: Record<string, unknown> = {};
  for (const s of shots) {
    const got = await capture(page, s.name, s.want);
    expect(got.color, `${s.name}: the lit word wears ${s.token}`).toBe(await tok(s.token));
    if (s.name === 'sarcastic') {
      expect(got.l1).toMatch(/^sarcastic · /);
      expect(got.wave, 'the wavy line under "great"').not.toBe('');
    } else expect(got.l1.startsWith(`${s.want.emo} · `), got.l1).toBe(true);
    colours.add(got.color);
    seen[s.name] = got;
  }
  fs.writeFileSync(path.join(SHOTS, 'states.json'), JSON.stringify(seen, null, 1));
  expect(colours.size, `distinct feeling colours: ${[...colours].join(' ')}`).toBeGreaterThanOrEqual(3);

  // 5. the voice got the words only (through the real app route, to the door)
  const reqs = (await (await fetch(`${DOOR}/reqs`)).json()) as { input?: string }[];
  expect(reqs.length).toBeGreaterThan(reqsBefore);
  for (const q of reqs.slice(reqsBefore)) {
    expect(q.input, 'the voice never says the plan').toBe(WORDS);
  }
  await page.getByRole('button', { name: 'stop speaking' }).click();
});

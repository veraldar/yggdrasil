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
// gate = assert the fix; before = only capture how a brain without it looks (no assertions on the plan)
const MODE = process.env.FV_MODE || 'gate';
const SHOTS = process.env.FV_SHOTS || path.join(__dirname, '..', 'test-results', 'feel-voice');
fs.mkdirSync(SHOTS, { recursive: true });

const WORDS =
  "I checked the voice path tonight and the marks travel with the audio. Each sentence now carries its own start, so the caption knows where it is. Then the room road test failed again, which is just great. I'll fix it tonight, and after that everything is green.";
const PLAN = `<feel>
calm
"Each sentence": focused
"Then the room road": frustrated
"just great": frustrated sarcastic
"I'll fix": determined
</feel>`;
// degraded = the plan as a stored reply holds it after the old speech shaping flattened it (unknown words
// and a stance-only cue included): the phone must still hide it, never speak it, and read it as the plan
const FLAT =
  'feel calm "Each sentence": focused, informative "Then the room road": frustrated "just great": sarcastic "I\'ll fix": determined, inviting /feel';
// FV_REPLY_FILE (before mode): answer with that text instead — e.g. a live reply as it was stored
const REPLY = process.env.FV_REPLY_FILE
  ? fs.readFileSync(process.env.FV_REPLY_FILE, 'utf8')
  : MODE === 'degraded'
    ? `${WORDS} ${FLAT}`
    : `${WORDS}\n\n${PLAN}`;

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

test('a voice turn on the root engine: the plan survives the brain, is never shown or spoken, and colours the card', async ({
  page,
  request,
}) => {
  test.setTimeout(240_000);
  expect(SID, 'FV_SESSION (the sim MAIN id)').not.toBe('');

  // 1. the voice turn, through the app as the phone's voice path sends it
  const b64 = Buffer.from(REPLY, 'utf8').toString('base64');
  const r = await request.post(`/api/session/${SID}/messages`, {
    data: { text: `reply b64: ${b64}`, modality: 'voice' },
    timeout: 180_000,
  });
  expect(r.ok(), await r.text()).toBe(true);

  // 2. the brain's own store: a voice turn, answered with the words shaped for speech and the plan
  //    after them, verbatim (before the fix: "… feel calm \"Each sentence\": focused … /feel")
  const msgs = (await (await fetch(`${BRAIN}/session/${SID}/message`)).json()) as {
    info: { role: string; modality?: string };
    parts: { type: string; text?: string }[];
  }[];
  const user = [...msgs].reverse().find((m) => m.info.role === 'user')!;
  expect(user.info.modality, 'the turn is a voice turn').toBe('voice');
  const last = [...msgs].reverse().find((m) => m.info.role === 'assistant')!;
  const stored = last.parts.filter((p) => p.type === 'text').map((p) => p.text).join('\n');
  fs.writeFileSync(path.join(SHOTS, 'stored-reply.txt'), stored);
  if (MODE === 'before') return captureBefore(page);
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

// The voice cursor on the phone (spec artifacts/voice-cursor-spec.md rev 4, steps S2–S7): the speaking card
// shows the sentence being said with its word lit, ≤ 2 lines, and the FEELING planned for that moment — the
// emotion and the stance from the reply's <feel> plan, which may contradict the words (sarcasm) — at 360 px,
// through the REAL app route and deck, against a fake framed door (sim/voice-marks/door.mjs). Config and
// rig: playwright.voice-cursor.config.ts. Never the live brain, never the Mac's :8001.
import { type Locator, type Page, expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const DOOR = process.env.VC_DOOR || 'http://127.0.0.1:27741';
const SHOTS = process.env.VC_SHOTS || path.join(__dirname, '..', 'test-results', 'voice-cursor');
fs.mkdirSync(SHOTS, { recursive: true });

// the spec's example: the words, then the plan MAIN writes next to them (never shown, never spoken)
const WORDS =
  "The voice path is done and the marks now travel with the audio. Then the room road test failed again, which is just great. I'll fix it tonight, and after that everything is green.";
const plan = (sarcasm: string) => `<feel>
calm
"Then the room road": frustrated
"just great": frustrated ${sarcasm}
"I'll fix": determined
"everything is green": proud
</feel>`;
const EXAMPLE = `${WORDS}\n\n${plan('sarcastic')}`;
const DEADPAN = `${WORDS}\n\n${plan('deadpan')}`; // S4a-v: the same words, planned deadpan
const PLAIN =
  'The build finished and all the tests are green now. Nothing about the voice changed, and the caption follows the sentence that is being said.';

// the world the card is shot in (next-themes `localStorage.theme` → <html data-theme>): none = the app's
// default (aether); the owner's home is `utopia` (light), Thor's root `control`
const THEME = process.env.VC_THEME || '';
test.beforeEach(async ({ page }) => {
  if (THEME) await page.addInitScript((t) => localStorage.setItem('theme', t), THEME);
});

const made: string[] = [];
test.afterEach(async ({ page }) => {
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[aria-label="stop speaking"]')?.click()).catch(() => {});
  for (const id of made.splice(0)) await page.request.delete(`/api/session/${id}`).catch(() => {});
  await fetch(`${DOOR}/mode`, { method: 'POST', body: JSON.stringify({ mode: 'framed' }) });
});

async function open(page: Page, tag: string, extra: Record<string, unknown> = {}): Promise<{ id: string; name: string }> {
  const name = `e2e-vcursor-${tag}-${Date.now().toString(36)}`;
  const r = await page.request.post('/api/session', { data: { name, ...extra } });
  expect(r.ok()).toBe(true);
  const j = (await r.json()) as { id?: string };
  if (j.id) made.push(j.id);
  await page.goto(`/session/${name}${j.id ? `?id=${j.id}` : ''}`);
  if (THEME) await expect(page.locator('html')).toHaveAttribute('data-theme', THEME);
  await page.waitForFunction(() => typeof (window as unknown as { __ozSpeak?: unknown }).__ozSpeak === 'function', null, {
    timeout: 30_000,
  });
  return { id: j.id || name, name };
}

const speak = (page: Page, text: string) =>
  page.evaluate((t) => (window as unknown as { __ozSpeak: (t: string) => void }).__ozSpeak(t), text);

const deck = (page: Page) => page.locator('.oz-deck:has(.oz-dk1)');
const cap = (page: Page) => page.getByTestId('speech-caption');
const lit = (page: Page) => cap(page).locator('.oz-mark');

/** the caption's geometry: lines it uses, and the lit word inside its box */
async function captionBox(c: Locator) {
  return c.evaluate((el) => {
    const lh = parseFloat(getComputedStyle(el).lineHeight);
    const b = el.getBoundingClientRect();
    const on = el.querySelector('.oz-mark')?.getBoundingClientRect();
    return {
      lines: Math.round(b.height / lh),
      litInside: !!on && on.top >= b.top - 1 && on.bottom <= b.bottom + 1 && on.right <= b.right + 2,
      text: el.textContent || '',
    };
  });
}

/** a theme token's colour as the browser computes it */
const token = (page: Page, name: string) =>
  page.evaluate((n) => {
    const probe = document.createElement('span');
    probe.style.color = `var(${n})`;
    document.body.appendChild(probe);
    const c = getComputedStyle(probe).color;
    probe.remove();
    return c;
  }, name);

/** the lit word's colour for a feeling token: that colour with a little ink in it (brand.css .oz-mark) */
const litOf = (page: Page, name: string) =>
  page.evaluate((n) => {
    const probe = document.createElement('span');
    probe.style.color = `color-mix(in srgb, var(${n}) 78%, var(--oz-text))`;
    document.body.appendChild(probe);
    const c = getComputedStyle(probe).color;
    probe.remove();
    return c;
  }, name);

/** the lit word's colour as brand.css resolves it for a deck wearing data-emo (+ optional data-stance) */
const litOfDeck = (page: Page, emo: string, stance = 'sincere') =>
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

/** sRGB [0..255] -> OKLab [L, a, b] for perceptual ΔE */
function srgbToOklab([r, g, b]: number[]): [number, number, number] {
  const lin = (c: number) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const [lr, lg, lb] = [lin(r), lin(g), lin(b)];
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}
const oklabDeltaE = (a: number[], b: number[]) => {
  const [L1, a1, b1] = srgbToOklab(a);
  const [L2, a2, b2] = srgbToOklab(b);
  return +Math.hypot(L1 - L2, a1 - a2, b1 - b2).toFixed(4);
};
const rgbHex = (rgb: number[]) => '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('');

// Pairwise OKLab ΔE floor: ≥ 0.08 for every derived colour pair in all worlds (and all pairs in aether and
// utopia). In control, the two untouched theme tokens --oz-success (#6fbcb8, calm) and --oz-info (#a0b0c4,
// focused) sit at ΔE = 0.0686 in tokens.css, so that fixed pair uses 0.065.
const MIN_DELTA_E = 0.08;
const CONTROL_FIXED_MIN_DELTA_E = 0.065;

/** the measured contrast floor of the card's text (WCAG, as painted) */
const MIN_CONTRAST = 4.5;

/** what the card shows right now */
const look = (page: Page) =>
  page.evaluate(() => {
    const d = document.querySelector('.oz-deck');
    const m = document.querySelector('[data-testid="speech-caption"] .oz-mark');
    const l1 = document.querySelector('.oz-deck .l1');
    const ms = m ? getComputedStyle(m) : null;
    return {
      emo: d?.getAttribute('data-emo') ?? null,
      mood: d?.getAttribute('data-mood') ?? null,
      stance: d?.getAttribute('data-stance') ?? null,
      l1: l1?.textContent || '',
      l1Color: l1 ? getComputedStyle(l1).color : '',
      word: m?.textContent || '',
      color: ms?.color || '',
      // the sarcastic wave: a masked strip under the word, in the feeling's colour ('' = none)
      wave: m && getComputedStyle(m, '::after').content !== 'none' ? getComputedStyle(m, '::after').backgroundColor : '',
      // WCAG contrast of what is read, as painted: each text's colour (its opacity applied) over what lies
      // under it (the card's surface; the lit word over its own tint) — composited on a canvas
      contrast: (() => {
        const deck = d as HTMLElement | null;
        if (!deck) return null;
        const cv = document.createElement('canvas');
        cv.width = cv.height = 1;
        const g = cv.getContext('2d', { willReadFrequently: true })!;
        const paint = (layers: { color: string; alpha?: number }[]) => {
          g.globalAlpha = 1;
          g.clearRect(0, 0, 1, 1);
          for (const l of layers) {
            g.globalAlpha = l.alpha ?? 1;
            g.fillStyle = l.color;
            g.fillRect(0, 0, 1, 1);
          }
          return Array.from(g.getImageData(0, 0, 1, 1).data.slice(0, 3));
        };
        const lum = ([r, gg, b]: number[]) => {
          const f = (c: number) => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
          return 0.2126 * f(r) + 0.7152 * f(gg) + 0.0722 * f(b);
        };
        const ratio = (a: number[], b: number[]) => {
          const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
          return +((x + 0.05) / (y + 0.05)).toFixed(2);
        };
        const surface = getComputedStyle(deck).backgroundColor;
        const under = paint([{ color: surface }]);
        const text = (el: Element | null, base = [{ color: surface }]) => {
          if (!el) return null;
          const cs = getComputedStyle(el);
          return ratio(paint([...base, { color: cs.color, alpha: Number(cs.opacity) }]), paint(base));
        };
        const tc = deck.querySelector('[data-testid="speech-caption"] .tc');
        const said = deck.querySelector('[data-testid="speech-caption"] .said');
        const bar = deck.querySelector('.oz-eq i');
        const markBase = m ? [{ color: surface }, { color: getComputedStyle(m).backgroundColor }] : undefined;
        const barColor = bar ? getComputedStyle(bar).backgroundColor : null;
        const l1Rgb = l1 ? paint([{ color: surface }, { color: getComputedStyle(l1).color }]) : null;
        return {
          said: said && said.textContent ? text(said) : null,
          toCome: tc && tc.textContent ? text(tc) : null,
          lit: m ? text(m, markBase) : null,
          line: text(l1),
          bars: barColor ? ratio(paint([{ color: surface }, { color: barColor }]), under) : null,
          surface: under.join(','),
          l1Rgb,
        };
      })(),
      waveClipped: (() => {
        if (!m) return false;
        const box = m.closest('[data-testid="speech-caption"]')!.getBoundingClientRect();
        return m.getBoundingClientRect().bottom + 1 > box.bottom + 0.5; // the strip ends 1 px below the word
      })(),
    };
  });

/** the lit words seen over `ms`, in order, without repeats */
async function litWords(page: Page, ms: number): Promise<string[]> {
  const seen: string[] = [];
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const w = (await lit(page).textContent().catch(() => null)) || '';
    if (w && w !== seen[seen.length - 1]) seen.push(w);
    await page.waitForTimeout(60);
  }
  return seen;
}

/** seek by the bar, as a finger would (a fraction of its width) */
async function seekTo(page: Page, frac: number) {
  const bar = await page.locator('.oz-deck .oz-seek').boundingBox();
  expect(bar).not.toBeNull();
  await page.mouse.move(bar!.x + bar!.width * frac, bar!.y + bar!.height / 2);
  await page.mouse.down();
  await page.mouse.up();
}

/** wait until the card shows `want` (emotion, stance, lit word), then a screenshot while it still does; a
 *  state shorter than the shot is caught on a replay (seek back to the start, or speak `text` again) */
/** what each shot measured, written next to the shots (contrast.json) */
const contrasts: Record<string, Record<string, unknown> | null> = {};
test.afterAll(() => {
  fs.writeFileSync(path.join(SHOTS, 'contrast.json'), JSON.stringify({ theme: THEME || 'aether', ...contrasts }, null, 1));
});

async function capture(page: Page, name: string, want: { emo: string; stance: string; word?: RegExp }, text = EXAMPLE) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const ok = await page
      .waitForFunction(
        (w) => {
          const d = document.querySelector('.oz-deck');
          const m = document.querySelector('[data-testid="speech-caption"] .oz-mark');
          return (
            d?.getAttribute('data-emo') === w.emo &&
            d?.getAttribute('data-stance') === w.stance &&
            (!w.word || new RegExp(w.word).test(m?.textContent || ''))
          );
        },
        { emo: want.emo, stance: want.stance, word: want.word?.source },
        { timeout: 15_000, polling: 'raf' }
      )
      .then(() => true)
      .catch(() => false);
    if (ok) {
      await page.waitForTimeout(280); // the 250 ms colour fade
      const holds = (l: Awaited<ReturnType<typeof look>>) =>
        l.emo === want.emo && l.stance === want.stance && (!want.word || want.word.test(l.word));
      const before = await look(page);
      if (!holds(before)) continue;
      contrasts[name] = before.contrast;
      for (const [part, v] of Object.entries(before.contrast || {})) {
        if (typeof v === 'number') expect(v, `${name}: ${part} contrast ${v} (${THEME || 'aether'})`).toBeGreaterThanOrEqual(MIN_CONTRAST);
      }
      await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
      const after = await look(page);
      if (holds(after)) {
        await deck(page).screenshot({ path: path.join(SHOTS, `${name}-card.png`) }).catch(() => {});
        return before;
      }
    }
    if (await deck(page).count()) await seekTo(page, 0.01); // replay from the start
    else await speak(page, text); // it ended: say it again
  }
  throw new Error(`the card never held ${JSON.stringify(want)} for a screenshot`);
}

test('the example: the caption follows, the feeling names and colours the card, sarcasm and all; pause, seek, stop', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await open(page, 'example');
  await speak(page, EXAMPLE);

  // S2a: speaking starts calm — the line names it, the card green as today
  await expect(deck(page)).toBeVisible({ timeout: 30_000 });
  await expect(deck(page)).toHaveAttribute('data-emo', 'calm', { timeout: 10_000 });
  await expect(deck(page)).toHaveAttribute('data-mood', 'idle');
  await expect(deck(page)).toHaveAttribute('data-stance', 'sincere');
  await expect(deck(page).locator('.l1')).toHaveText(/^calm · last reply · \d+s \/ ~\d+s$/);
  const first = await litWords(page, 1500);
  expect(first.length, `the word advances (${first.join(' ')})`).toBeGreaterThanOrEqual(3);
  let from = 0;
  for (const w of first) {
    const at = WORDS.indexOf(w, from);
    expect(at, `"${w}" in order`).toBeGreaterThanOrEqual(from);
    from = at + w.length;
  }
  const g = await captionBox(cap(page));
  expect(g.lines).toBeLessThanOrEqual(2);
  expect(g.litInside).toBe(true);
  const ok = await token(page, '--oz-success');
  const danger = await token(page, '--oz-danger');
  const okLit = await litOf(page, '--oz-success');
  const dangerLit = await litOf(page, '--oz-danger');
  const activeLit = await litOf(page, '--oz-active');
  let s = await capture(page, 'calm', { emo: 'calm', stance: 'sincere', word: /\w/ });
  expect(s.color).toBe(okLit);

  // performance: per word, only the caption renders; the page (its deck header) keeps its 500 ms tick.
  // Each React render hands an element a new props object: count them on both over 2 s of speech.
  const renders = await page.evaluate(
    () =>
      new Promise<{ page: number; caption: number; frames: number }>((done) => {
        const props = (el: Element | null) => {
          const k = el && Object.keys(el).find((x) => x.startsWith('__reactProps$'));
          return k ? (el as unknown as Record<string, unknown>)[k] : null;
        };
        let p0 = props(document.querySelector('.oz-deck .oz-dk1'));
        let c0 = props(document.querySelector('[data-testid="speech-caption"] .oz-mark'));
        const n = { page: 0, caption: 0, frames: 0 };
        const t0 = performance.now();
        const loop = () => {
          n.frames++;
          const p = props(document.querySelector('.oz-deck .oz-dk1'));
          const c = props(document.querySelector('[data-testid="speech-caption"] .oz-mark'));
          if (p !== p0) (n.page++, (p0 = p));
          if (c !== c0) (n.caption++, (c0 = c));
          if (performance.now() - t0 < 2000) requestAnimationFrame(loop);
          else done(n);
        };
        requestAnimationFrame(loop);
      })
  );
  expect(renders.caption, `the caption renders per word (${JSON.stringify(renders)})`).toBeGreaterThanOrEqual(3);
  expect(renders.page, `the page does not render per frame (${JSON.stringify(renders)})`).toBeLessThanOrEqual(8);

  // S3b: a new sentence, and the cue on "Then the room road": frustrated, the danger colour
  s = await capture(page, 'frustrated', { emo: 'frustrated', stance: 'sincere', word: /^(room|road|test|failed)$/ });
  expect(s.mood).toBe('err');
  expect(s.l1).toMatch(/^frustrated · /);
  expect(s.color).toBe(dangerLit);
  expect(s.wave).toBe('');
  await expect(cap(page)).toContainText('Then the room road test failed again');

  // S4a: mid-sentence, the words say "just great", the plan says frustrated + sarcastic: red, `sarcastic`,
  // "great" lit with a wavy underline
  s = await capture(page, 'sarcastic', { emo: 'frustrated', stance: 'sarcastic', word: /^great$/ });
  expect(s.l1).toMatch(/^sarcastic · last reply · /);
  expect(s.l1Color).toBe(danger);
  expect(s.color).toBe(dangerLit);
  expect(s.word, 'the mark holds "great"; its stop stays with the dim rest').toBe('great');
  expect(s.wave, 'a wavy line under "great", in the danger colour').toBe(danger);
  expect(s.waveClipped, 'the wave is inside the caption, not cut by its 2-line clip').toBe(false);

  // S4b: "I'll fix it tonight": determined, sincere again — the wavy line is gone
  s = await capture(page, 'determined', { emo: 'determined', stance: 'sincere', word: /^(fix|it|tonight)$/ });
  expect(s.mood).toBe('deleg');
  expect(s.l1).toMatch(/^determined · /);
  expect(s.color).toBe(activeLit);
  expect(s.wave).toBe('');

  // S4c: "everything is green": proud — spec rev 7 gives proud its own violet (derived from --oz-info),
  // distinct from calm's green while data-mood stays "done" for skins
  s = await capture(page, 'proud', { emo: 'proud', stance: 'sincere', word: /^(everything|is|green)$/ });
  expect(s.mood).toBe('done');
  expect(s.color).toBe(await litOfDeck(page, 'proud'));
  expect(s.color, 'proud is distinct from calm').not.toBe(okLit);

  // S5a: pause in the sarcastic part — the word and the feeling hold, the line says paused
  await seekTo(page, 0.01);
  await capture(page, 'sarcastic-2', { emo: 'frustrated', stance: 'sarcastic' });
  await page.getByRole('button', { name: 'pause speech' }).click();
  await expect(deck(page).locator('.l1')).toHaveText(/^paused · /);
  const held = await look(page);
  await page.waitForTimeout(1500);
  const still = await look(page);
  expect(still.word, 'pause holds the lit word').toBe(held.word);
  expect([still.emo, still.stance]).toEqual(['frustrated', 'sarcastic']);
  expect(still.color, 'the colour stays the feeling’s').toBe(dangerLit);
  contrasts.paused = (await look(page)).contrast;
  for (const [part, v] of Object.entries(contrasts.paused || {}))
    if (typeof v === 'number') expect(v, `paused: ${part} contrast ${v} (${THEME || 'aether'})`).toBeGreaterThanOrEqual(MIN_CONTRAST);
  await page.screenshot({ path: path.join(SHOTS, 'paused.png') });
  await deck(page).screenshot({ path: path.join(SHOTS, 'paused-card.png') });

  // S5c: seek back into the first sentence (still paused): the caption jumps there, the feeling is calm
  await seekTo(page, 0.08);
  await expect(cap(page)).toContainText('The voice path is done', { timeout: 5_000 });
  await expect(deck(page)).toHaveAttribute('data-emo', 'calm', { timeout: 5_000 });
  await expect(deck(page)).toHaveAttribute('data-stance', 'sincere');
  await page.getByRole('button', { name: 'resume speech' }).click();
  const after = await litWords(page, 1200);
  expect(after.length, `plays on from the seek (${after.join(' ')})`).toBeGreaterThanOrEqual(2);

  // S6b: stop in the middle — the card goes at once, the feeling clears
  await page.getByRole('button', { name: 'stop speaking' }).click();
  await expect(page.locator('.oz-deck')).toHaveCount(0, { timeout: 2_000 });
  const rootVars = await page.evaluate(() => ['--emo', '--mood', '--stance'].map((k) => document.documentElement.style.getPropertyValue(k)));
  expect(rootVars).toEqual(['', '', '']);

  // the phone asked the door for marks with the words only (through the real app route)
  const reqs = (await (await fetch(`${DOOR}/reqs`)).json()) as { frames?: boolean; segments?: unknown; input?: string }[];
  const last = reqs[reqs.length - 1];
  expect(last.frames).toBe(true);
  expect(last.segments).toBeUndefined();
  expect(last.input).toBe(WORDS);
});

test('S4a-v: the same words planned deadpan — flat grey, `deadpan`, no wavy line', async ({ page }) => {
  test.setTimeout(180_000);
  await open(page, 'deadpan');
  await speak(page, DEADPAN);
  await expect(deck(page)).toBeVisible({ timeout: 30_000 });
  const s = await capture(page, 'deadpan', { emo: 'frustrated', stance: 'deadpan', word: /^great$/ }, DEADPAN);
  expect(s.l1).toMatch(/^deadpan · last reply · /);
  const dim = await token(page, '--oz-dim');
  expect(s.color).toBe(await litOf(page, '--oz-dim'));
  expect(s.l1Color).toBe(dim);
  expect(s.wave).toBe('');
});

test('a reply without a plan looks as today: "speaking", the card green, the caption still follows', async ({ page }) => {
  await open(page, 'plain');
  await speak(page, PLAIN);
  await expect(deck(page)).toBeVisible({ timeout: 30_000 });
  await expect(deck(page).locator('.l1')).toHaveText(/^speaking · last reply · /);
  for (const a of ['data-emo', 'data-mood', 'data-stance']) expect(await deck(page).getAttribute(a)).toBeNull();
  const words = await litWords(page, 1800);
  expect(words.length).toBeGreaterThanOrEqual(3);
  const g = await captionBox(cap(page));
  expect(g.lines).toBeLessThanOrEqual(2);
  expect(g.litInside).toBe(true);
  expect((await look(page)).color).toBe(await litOf(page, '--oz-success'));
  // the card's border and line: exactly today's (the success colour, at 50 % for the border)
  const [border, l1] = await deck(page).evaluate((el) => [getComputedStyle(el).borderTopColor, getComputedStyle(el.querySelector('.l1')!).color]);
  const today = await page.evaluate(() => {
    const p = document.createElement('div');
    p.style.borderTop = '1px solid color-mix(in srgb, var(--oz-success) 50%, transparent)';
    document.body.appendChild(p);
    const c = getComputedStyle(p).borderTopColor;
    p.remove();
    return c;
  });
  expect(border).toBe(today);
  expect(l1).toBe(await token(page, '--oz-success'));
  contrasts.neutral = (await look(page)).contrast;
  for (const [part, v] of Object.entries(contrasts.neutral || {}))
    if (typeof v === 'number') expect(v, `neutral: ${part} contrast ${v} (${THEME || 'aether'})`).toBeGreaterThanOrEqual(MIN_CONTRAST);
  await page.screenshot({ path: path.join(SHOTS, 'neutral.png') });
  await deck(page).screenshot({ path: path.join(SHOTS, 'neutral-card.png') });
  const reqs = (await (await fetch(`${DOOR}/reqs`)).json()) as { frames?: boolean; segments?: unknown }[];
  expect(reqs[reqs.length - 1].frames).toBe(true);
});

test('an old door (no frames): the same card, caption and feeling, by estimate', async ({ page }) => {
  await fetch(`${DOOR}/mode`, { method: 'POST', body: JSON.stringify({ mode: 'raw' }) });
  await open(page, 'olddoor');
  await speak(page, EXAMPLE);
  await expect(deck(page)).toBeVisible({ timeout: 30_000 });
  await expect(deck(page)).toHaveAttribute('data-emo', 'calm', { timeout: 10_000 });
  const words = await litWords(page, 1500);
  expect(words.length).toBeGreaterThanOrEqual(3);
  await expect(deck(page)).toHaveAttribute('data-stance', 'sarcastic', { timeout: 20_000 });
  const g = await captionBox(cap(page));
  expect(g.lines).toBeLessThanOrEqual(2);
  expect(g.litInside).toBe(true);
});

test('a long sentence keeps its lit word on screen with a leading "…"', async ({ page }) => {
  await open(page, 'long');
  const long =
    'This sentence is deliberately much longer than two lines of the speaking card on a phone, so the caption has to page through it while it is being said, keeping the word that is lit on screen at every moment and showing where words were cut with an ellipsis at the start, until the very last word of it has been spoken out loud.';
  await speak(page, long);
  await expect(deck(page)).toBeVisible({ timeout: 30_000 });
  let sawCut = false;
  const end = Date.now() + 20_000;
  while (Date.now() < end && (await deck(page).count())) {
    const g = await captionBox(cap(page)).catch(() => null);
    if (!g) break;
    expect(g.lines).toBeLessThanOrEqual(2);
    expect(g.litInside, `lit word visible: ${g.text}`).toBe(true);
    if (g.text.startsWith('…')) sawCut = true;
    await page.waitForTimeout(150);
  }
  expect(sawCut, 'the window moved on with a leading "…"').toBe(true);
});

// Spec rev 7 ("The colours"): every one of the 7 feelings + deadpan renders through the real deck with
// >= 4.5:1 contrast on lit word, .l1 and bars, and the 7 feelings are pairwise distinct in OKLab.
const ALL_STATES_WORDS = [
  'Steady rain falls softly on the quiet morning glass.',
  'Sunlight breaks through the clouds and warms the whole yard.',
  'Every bridge we built this year still carries the weight.',
  'Wait, why does that signal bend twice before the gate.',
  'Check each wire in order until the timing matches.',
  'We patch the fault tonight and rerun the suite.',
  'That same flaky lock timed out right at the end.',
  'Sure, another routine Friday evening on the build box.',
].join(' ');
const ALL_STATES_PLAN = `<feel>
calm
"Sunlight breaks": happy
"Every bridge": proud
"Wait, why": curious
"Check each": focused
"We patch": determined
"That same": frustrated
"Sure, another": happy deadpan
</feel>`;
const ALL_STATES = `${ALL_STATES_WORDS}\n\n${ALL_STATES_PLAN}`;

test('spec rev 7: all 7 feelings + deadpan have >= 4.5:1 contrast (lit, l1, bars) and pairwise distinct colours', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await open(page, 'all-colours');
  await speak(page, ALL_STATES);
  await expect(deck(page)).toBeVisible({ timeout: 30_000 });

  const states = [
    { key: 'calm', emo: 'calm', mood: 'idle', stance: 'sincere', word: /^(Steady|rain|falls|softly|quiet|morning|glass)$/ },
    { key: 'happy', emo: 'happy', mood: 'idle', stance: 'sincere', word: /^(Sunlight|breaks|through|clouds|warms|whole|yard)$/ },
    { key: 'proud', emo: 'proud', mood: 'done', stance: 'sincere', word: /^(Every|bridge|built|this|year|still|carries|weight)$/ },
    { key: 'curious', emo: 'curious', mood: 'work', stance: 'sincere', word: /^(Wait|why|does|that|signal|bend|twice|before|gate)$/ },
    { key: 'focused', emo: 'focused', mood: 'work', stance: 'sincere', word: /^(Check|each|wire|order|until|timing|matches)$/ },
    { key: 'determined', emo: 'determined', mood: 'deleg', stance: 'sincere', word: /^(patch|fault|tonight|rerun|suite)$/ },
    { key: 'frustrated', emo: 'frustrated', mood: 'err', stance: 'sincere', word: /^(same|flaky|lock|timed|right|end)$/ },
    { key: 'deadpan', emo: 'happy', mood: 'idle', stance: 'deadpan', word: /^(Sure|another|routine|Friday|evening|build|box)$/ },
  ];

  const palette: Record<string, { hex: string; rgb: number[]; contrast: Record<string, unknown> | null }> = {};
  for (const st of states) {
    const s = await capture(page, `all-${st.key}`, { emo: st.emo, stance: st.stance, word: st.word }, ALL_STATES);
    expect(s.mood, `${st.key}: data-mood keeps the 5 groups for skins`).toBe(st.mood);
    expect(s.l1, `${st.key}: first line names feeling/stance`).toMatch(
      new RegExp(`^${st.stance === 'deadpan' ? 'deadpan' : st.emo} · `)
    );
    expect(s.contrast?.lit, `${st.key}: lit contrast`).toBeGreaterThanOrEqual(MIN_CONTRAST);
    expect(s.contrast?.line, `${st.key}: l1 contrast`).toBeGreaterThanOrEqual(MIN_CONTRAST);
    expect(s.contrast?.bars, `${st.key}: bars contrast`).toBeGreaterThanOrEqual(MIN_CONTRAST);
    const rgb = (s.contrast?.l1Rgb as number[] | null) || [];
    expect(rgb.length, `${st.key}: measured RGB`).toBe(3);
    palette[st.key] = { hex: rgbHex(rgb), rgb, contrast: s.contrast };
  }

  // deadpan matches --oz-dim
  const dim = await token(page, '--oz-dim');
  expect(await litOf(page, '--oz-dim')).toBe(await litOfDeck(page, 'happy', 'deadpan'));
  expect(dim).not.toBe('');

  // Pairwise OKLab ΔE across all 7 sincere feelings
  const seven = ['calm', 'happy', 'proud', 'curious', 'focused', 'determined', 'frustrated'];
  expect(new Set(seven.map((k) => palette[k].hex)).size, '7 distinct rendered hex colours').toBe(7);

  const world = THEME || 'aether';
  const pairs: { a: string; b: string; dE: number }[] = [];
  for (let i = 0; i < seven.length; i++) {
    for (let j = i + 1; j < seven.length; j++) {
      const a = seven[i];
      const b = seven[j];
      const dE = oklabDeltaE(palette[a].rgb, palette[b].rgb);
      pairs.push({ a, b, dE });
      const fixedControlPair = world === 'control' && a === 'calm' && b === 'focused';
      const floor = fixedControlPair ? CONTROL_FIXED_MIN_DELTA_E : MIN_DELTA_E;
      expect(dE, `${world}: ΔE(${a} ${palette[a].hex}, ${b} ${palette[b].hex}) = ${dE} < ${floor}`).toBeGreaterThanOrEqual(floor);
    }
  }
  pairs.sort((x, y) => x.dE - y.dE);
  contrasts._palette = Object.fromEntries(Object.entries(palette).map(([k, v]) => [k, { hex: v.hex, ...v.contrast }]));
  contrasts._deltaE = { world, min: pairs[0], pairs };
});

// Spoken-side tags (owner voice -> analyzer -> meta.voice_emo -> rendered on (you) + persisted in log +
// ygg:user-mood skin event): all 7 feelings render at 360 px with per-emotion colours (gold/violet/teal),
// WCAG >= 4.5:1 contrast, pairwise OKLab ΔE, zero overflow, and survive a full page reload.
test('owner spoken voice turns render per-emotion tags in all 7 colours, persist across reload, and emit ygg:user-mood', async ({
  page,
}) => {
  test.setTimeout(180_000);
  // Twin MAIN runs on the root engine (mock_upstream.py) — the exact coordinator session the owner speaks to
  const id = 'main';
  const runTag = Date.now().toString(36);
  const turns = [
    { emo: 'calm', mood: 'idle', energy: 'low', conf: 0.72, raw: 'neutral', text: `Checking the status now (${runTag}-0).` },
    { emo: 'happy', mood: 'idle', energy: 'high', conf: 0.81, raw: 'happy', text: `That deploy came back clean (${runTag}-1)!` },
    { emo: 'proud', mood: 'done', energy: 'mid', conf: 0.77, raw: 'proud', text: `Every gate passed on the first run (${runTag}-2).` },
    { emo: 'curious', mood: 'work', energy: 'mid', conf: 0.69, raw: 'surprise', text: `Wait, why did that branch diverge (${runTag}-3)?` },
    { emo: 'focused', mood: 'work', energy: 'mid', conf: 0.75, raw: 'focused', text: `Walk me through the second trace (${runTag}-4).` },
    { emo: 'determined', mood: 'deleg', energy: 'high', conf: 0.79, raw: 'determined', text: `Patch that race and rerun it tonight (${runTag}-5).` },
    { emo: 'frustrated', mood: 'err', energy: 'high', conf: 0.84, raw: 'angry', text: `The same lock timed out again (${runTag}-6).` },
  ];

  // Post all 7 real spoken user turns through /api/session/main/messages with meta.voice_emo
  for (let i = 0; i < turns.length; i++) {
    const t = turns[i];
    const r = await page.request.post(`/api/session/${id}/messages`, {
      data: {
        text: t.text,
        modality: 'voice',
        key: `e2e-spoken-${runTag}-${i}`,
        voiceEmo: { emo: t.emo, energy: t.energy, conf: t.conf, raw: t.raw, normalised: true },
      },
    });
    expect(r.ok(), `post spoken turn ${t.emo}: HTTP ${r.status()} ${await r.text().catch(() => '')}`).toBe(true);
  }

  // Full log (?log=1) persists voiceEmo on every spoken user turn from this run
  const logRes = await page.request.get(`/api/session/${id}/messages?log=1`);
  expect(logRes.ok()).toBe(true);
  const logJson = (await logRes.json()) as Array<{
    role?: string;
    text?: string;
    voiceEmo?: { emo?: string; mood?: string; energy?: string };
  }>;
  const logEmos = (Array.isArray(logJson) ? logJson : [])
    .filter((m) => m.role === 'user' && (m.text || '').includes(runTag) && m.voiceEmo)
    .map((m) => m.voiceEmo!.emo);
  expect(logEmos).toEqual(turns.map((t) => t.emo));

  // Open / reload MAIN to prove every rendered tag comes from the persisted brain log, and observe ygg:user-mood
  // Clear bifrost-voice-test so /session/main stays on MAIN rather than redirecting to /session/voice-test
  await page.addInitScript(() => {
    localStorage.removeItem('bifrost-voice-test');
    const w = window as unknown as { __userMoodEvents?: unknown[] };
    w.__userMoodEvents = [];
    window.addEventListener('ygg:user-mood', (ev) => w.__userMoodEvents!.push((ev as CustomEvent).detail));
  });
  await page.goto(`/session/${id}`);
  if (THEME) await expect(page.locator('html')).toHaveAttribute('data-theme', THEME);

  const tags = page.getByTestId('voice-emo-tag');
  await expect
    .poll(async () => await tags.count(), { timeout: 30_000 })
    .toBeGreaterThanOrEqual(turns.length);
  await expect(page.getByText(`(${runTag}-6)`, { exact: false }).first()).toBeVisible({ timeout: 30_000 });

  // Measure painted contrast, accent RGB, geometry, overflow, and skin CSS vars at 360 px on this run's 7 tags
  const measured = await page.evaluate((count) => {
    const cv = document.createElement('canvas');
    cv.width = cv.height = 1;
    const g = cv.getContext('2d', { willReadFrequently: true })!;
    const paint = (layers: { color: string; alpha?: number }[]) => {
      g.globalAlpha = 1;
      g.clearRect(0, 0, 1, 1);
      for (const l of layers) {
        g.globalAlpha = l.alpha ?? 1;
        g.fillStyle = l.color;
        g.fillRect(0, 0, 1, 1);
      }
      return Array.from(g.getImageData(0, 0, 1, 1).data.slice(0, 3));
    };
    const lum = ([r, gg, b]: number[]) => {
      const f = (c: number) => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
      return 0.2126 * f(r) + 0.7152 * f(gg) + 0.0722 * f(b);
    };
    const ratio = (a: number[], b: number[]) => {
      const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
      return +((x + 0.05) / (y + 0.05)).toFixed(2);
    };
    const pageBg = getComputedStyle(document.body).backgroundColor;
    const els = Array.from(document.querySelectorAll('[data-testid="voice-emo-tag"]')).slice(-count);
    const rows = els.map((el) => {
      const cs = getComputedStyle(el);
      const pillBg = paint([{ color: pageBg }, { color: cs.backgroundColor }]);
      const fgRgb = paint([{ color: pageBg }, { color: cs.backgroundColor }, { color: cs.color, alpha: Number(cs.opacity) }]);
      const probe = document.createElement('span');
      probe.style.color = cs.getPropertyValue('--mc');
      el.appendChild(probe);
      const mcRgb = paint([{ color: pageBg }, { color: getComputedStyle(probe).color }]);
      probe.remove();
      const box = el.getBoundingClientRect();
      return {
        emo: el.getAttribute('data-emo'),
        mood: el.getAttribute('data-mood'),
        energy: el.getAttribute('data-energy'),
        text: (el.textContent || '').trim(),
        contrast: ratio(fgRgb, pillBg),
        mcRgb,
        right: Math.round(box.right),
      };
    });
    const rootStyle = document.documentElement.style;
    const w = window as unknown as { __userMoodEvents?: Array<{ emo?: string; mood?: string; energy?: string; source?: string }> };
    return {
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      viewport: document.documentElement.clientWidth,
      userEmo: rootStyle.getPropertyValue('--user-emo').trim(),
      userMood: rootStyle.getPropertyValue('--user-mood').trim(),
      userEnergy: rootStyle.getPropertyValue('--user-energy').trim(),
      events: w.__userMoodEvents || [],
      rows,
    };
  }, turns.length);

  expect(measured.overflow, `no horizontal overflow at 360 px (viewport=${measured.viewport})`).toBeLessThanOrEqual(0);
  expect(measured.userEmo, '--user-emo reflects latest spoken turn').toBe('frustrated');
  expect(measured.userMood, '--user-mood reflects latest spoken turn').toBe('err');
  expect(measured.userEnergy, '--user-energy reflects latest spoken turn').toBe('high');
  expect(measured.events.some((e) => e.emo === 'frustrated' && e.source === 'voice'), 'ygg:user-mood fired').toBe(true);

  const byEmo: Record<string, { hex: string; rgb: number[]; contrast: number }> = {};
  for (let i = 0; i < turns.length; i++) {
    const t = turns[i];
    const row = measured.rows[i];
    expect(row.emo).toBe(t.emo);
    expect(row.mood).toBe(t.mood);
    expect(row.energy).toBe(t.energy);
    expect(row.text).toBe(t.emo);
    expect(row.right, `${t.emo} fits inside 360 px`).toBeLessThanOrEqual(measured.viewport);
    expect(row.contrast, `${t.emo}: spoken tag contrast >= ${MIN_CONTRAST}`).toBeGreaterThanOrEqual(MIN_CONTRAST);
    byEmo[t.emo] = { hex: rgbHex(row.mcRgb), rgb: row.mcRgb, contrast: row.contrast };
  }

  // All 7 spoken tag colours are distinct & meet the pairwise OKLab ΔE floor
  const seven = turns.map((t) => t.emo);
  expect(new Set(seven.map((k) => byEmo[k].hex)).size, '7 distinct spoken tag colours').toBe(7);
  const world = THEME || 'aether';
  const pairs: { a: string; b: string; dE: number }[] = [];
  for (let i = 0; i < seven.length; i++) {
    for (let j = i + 1; j < seven.length; j++) {
      const a = seven[i];
      const b = seven[j];
      const dE = oklabDeltaE(byEmo[a].rgb, byEmo[b].rgb);
      pairs.push({ a, b, dE });
      const fixedControlPair = world === 'control' && a === 'calm' && b === 'focused';
      const floor = fixedControlPair ? CONTROL_FIXED_MIN_DELTA_E : MIN_DELTA_E;
      expect(dE, `${world} spoken tag: ΔE(${a} ${byEmo[a].hex}, ${b} ${byEmo[b].hex}) = ${dE} < ${floor}`).toBeGreaterThanOrEqual(floor);
    }
  }
  pairs.sort((x, y) => x.dE - y.dE);
  contrasts._spokenTags = { world, minDeltaE: pairs[0], byEmo };

  // Capture a 360 px screenshot showing the spoken tags for visual inspection
  await tags.last().scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(SHOTS, 'spoken-tags.png'), fullPage: true });
});

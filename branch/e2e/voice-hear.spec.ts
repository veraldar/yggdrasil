import { join } from 'path';
import { type Page, type Route, expect, test } from '@playwright/test';

/** The "hear it" key of each language's page shows it is waiting from the tap until the preview's first sound. The speech answer is
 *  held by the test, so "waiting" lasts as long as the test says. (playwright.voice-hear.config.ts) */
const SHOTS = process.env.PW_SHOTS || '';
const key = (p: Page, l: 'en' | 'fr') => p.getByTestId(`voice-hear-${l}`);

/** what the page did, on its own clock: each change of a key's wait, and the moment audio really plays */
type Ev = { t: number; what: string };
const evs = (p: Page) => p.evaluate(() => (window as unknown as { __ev: Ev[] }).__ev);

async function open(page: Page, l: 'en' | 'fr' = 'en') {
  const asks: Route[] = [];
  let own: Record<string, string> = {};
  await page.route('**/api/voices**', (r) =>
    r.fulfill({
      json: {
        on: true,
        voices: [
          { id: 'af_heart', lang: 'en' },
          { id: 'am_michael', lang: 'en' },
          { id: 'ff_siwis', lang: 'fr' },
        ],
        today: { en: 'af_heart', fr: 'ff_siwis' },
        home: own,
        own,
      },
    })
  );
  await page.route('**/api/roots/omarchy/voice', (r) => {
    own = r.request().postDataJSON().voice;
    return r.fulfill({ json: { voice: own } });
  });
  // a line given up is also told to the route (DELETE, lib/speech-ask.ts): that is no second ask
  await page.route('**/api/tts/stream', (r) =>
    r.request().method() === 'POST' ? void asks.push(r) : r.fulfill({ status: 204 })
  );
  await page.addInitScript(() => {
    const w = window as unknown as { __ev: { t: number; what: string }[] };
    w.__ev = [];
    const note = (what: string) => w.__ev.push({ t: performance.now(), what });
    const play = HTMLMediaElement.prototype.play;
    const seen = new WeakSet<HTMLMediaElement>();
    HTMLMediaElement.prototype.play = function () {
      if (!seen.has(this)) {
        seen.add(this);
        this.addEventListener('playing', () => note('sound'));
      }
      return play.call(this);
    };
    new MutationObserver((ms) => {
      for (const m of ms) {
        const el = m.target as HTMLElement;
        if (el.dataset.testid?.startsWith('voice-hear-'))
          note(`${el.dataset.testid} ${el.getAttribute('aria-busy')}`);
      }
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ['aria-busy'] });
  });
  await page.goto(`/roots/omarchy/models/tts-${l}`);
  await expect(key(page, l)).toBeEnabled();
  return asks;
}
/** 1.5 s of a tone, as the app's route answers */
const say = (r: Route) => {
  const pcm = Buffer.alloc(24000 * 3);
  for (let i = 0; i < pcm.length / 2; i++)
    pcm.writeInt16LE(Math.round(6000 * Math.sin(i / 12)), i * 2);
  return r.fulfill({
    status: 200,
    headers: { 'content-type': 'application/octet-stream', 'x-sample-rate': '24000' },
    body: pcm,
  });
};
const look = (p: Page, l: 'en' | 'fr') =>
  key(p, l).evaluate((e) => {
    const b = e.getBoundingClientRect();
    return {
      text: (e as HTMLElement).innerText,
      w: b.width,
      h: b.height,
      x: b.x,
      moves: getComputedStyle(e, '::after').animationName,
    };
  });

for (const l of ['en', 'fr'] as const) {
  test(`${l}: the key waits from the tap until the first sound, its words and size as before`, async ({
    page,
  }) => {
    const asks = await open(page, l);
    const still = await look(page, l);
    await key(page, l).click();
    await expect(key(page, l)).toHaveAttribute('aria-busy', 'true', { timeout: 1000 });
    await expect.poll(() => asks.length).toBe(1);
    await page.waitForTimeout(1500); // the voice is still being made
    await expect(key(page, l)).toHaveAttribute('aria-busy', 'true');
    await expect(key(page, l === 'en' ? 'fr' : 'en')).toHaveCount(0); // one language a page
    const waiting = await look(page, l);
    expect(still.moves).toBe('none');
    expect(waiting).toEqual({ ...still, moves: 'oz-glide' });
    expect((await evs(page)).filter((e) => e.what === 'sound')).toHaveLength(0);
    if (SHOTS)
      await page.getByTestId('voice-block').screenshot({ path: join(SHOTS, `hear-${l}.png`) });

    await say(asks[0]);
    await expect(key(page, l)).toHaveAttribute('aria-busy', 'false', { timeout: 5000 });
    expect(await look(page, l)).toEqual(still);
    await expect.poll(async () => (await evs(page)).some((e) => e.what === 'sound')).toBe(true);
    const all = await evs(page);
    const sound = all.find((e) => e.what === 'sound')!.t;
    const over = all.find((e) => e.what === `voice-hear-${l} false`)!.t;
    expect(Math.abs(over - sound), 'the wait ends with the first sound').toBeLessThan(250);
  });
}

test('no voice comes (the server refuses): the key does not wait on', async ({ page }) => {
  const asks = await open(page);
  await key(page, 'en').click();
  await expect(key(page, 'en')).toHaveAttribute('aria-busy', 'true', { timeout: 1000 });
  await expect.poll(() => asks.length).toBe(1);
  await asks[0].fulfill({ status: 502, body: 'no' });
  await expect(key(page, 'en')).toHaveAttribute('aria-busy', 'false', { timeout: 5000 });
});

test('another voice heard while the first one waits: the key waits on, until the new voice’s sound', async ({
  page,
}) => {
  const asks = await open(page);
  await key(page, 'en').click();
  await expect.poll(() => asks.length).toBe(1);
  await page.getByTestId('voice-opt-en-am_michael').click();
  await expect(page.getByTestId('voice-now-en')).toHaveText('am_michael');
  await key(page, 'en').click();
  await expect.poll(() => asks.length).toBe(2);
  expect(asks[1].request().postData()).toContain('am_michael');
  await page.waitForTimeout(500);
  await expect(key(page, 'en')).toHaveAttribute('aria-busy', 'true'); // the first line's end is not this one's
  await say(asks[1]);
  await expect(key(page, 'en')).toHaveAttribute('aria-busy', 'false', { timeout: 5000 });
});

test('reduced motion: nothing moves, the wait still shows', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const asks = await open(page);
  const border = () => key(page, 'en').evaluate((e) => getComputedStyle(e).borderColor);
  const was = await border();
  await key(page, 'en').click();
  await expect.poll(() => asks.length).toBe(1);
  await expect(key(page, 'en')).toHaveAttribute('aria-busy', 'true');
  expect((await look(page, 'en')).moves).toBe('none');
  expect(await border()).not.toBe(was);
});

// Vanta's second head, the app's side (contract 1.1). A REAL voice turn on MAIN whose plan says sad / angry / smug / tired;
// a live stage of our own records every message the app posts into it. Then: `mood.face` carries the model's word while
// `emo` stays one of the seven, the `levels` messages carry the mouth shape while the voice plays and none after; and the
// head page, reached from the settings' head row, shows the heads by name and sends the look's id. Run by `FV_MODE=face sim/feel-voice-e2e.sh` (its own brain, mock, fake
// door, app). Never the live brain.
import { type Page, expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const BRAIN = process.env.FV_BRAIN || 'http://127.0.0.1:27760';
const SID = process.env.FV_SESSION || '';
const SLUG = process.env.FV_SLUG || 'main';
const SHOTS = process.env.FV_SHOTS || path.join(__dirname, '..', 'test-results', 'skin-face');
fs.mkdirSync(SHOTS, { recursive: true });

const WORDS =
  "I checked the voice path tonight and the marks travel with the audio. Each sentence now carries its own start, so the caption knows where it is. Then the room road test failed again, which is just great. I'll fix it tonight, and after that everything is green.";
const REPLY = `${WORDS}

<feel>
sad
"Then the room road": angry
"just great": smug sarcastic
"I'll fix": tired
</feel>`;
const FACES = [
  ['sad', 'calm'],
  ['angry', 'frustrated'],
  ['smug', 'proud'],
  ['tired', 'calm'],
];

const SHA = 'f'.repeat(64);
const STAGE = `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;background:#246"><script>
window.__got = [];
addEventListener('message', (e) => {
  const d = e.data;
  if (!d || d.ygg !== 'skin/1') return;
  window.__got.push(d);
  if (d.kind === 'hello') parent.postMessage({ ygg: 'skin/1', kind: 'ready' }, '*');
});
setInterval(() => parent.postMessage({ ygg: 'skin/1', kind: 'perf', fps: 30 }, '*'), 1000);
parent.postMessage({ ygg: 'skin/1', kind: 'ready' }, '*');
</script></body></html>`;

type Msg = {
  kind: string;
  emo?: string | null;
  face?: string;
  mood?: { emo: string | null; face?: string };
  look?: string;
  mouth?: number;
  shape?: Record<string, number>;
};

/** the root wears our stage: the tree and the pack's files are answered here, the rest is the sim's own */
async function wear(page: Page, looks: string[], stored: { look: string }, id = 'facer') {
  const skin = () => ({ id, sha256: SHA, look: stored.look, theme: '' });
  await page.route('**/api/roots', async (route) => {
    const r = await route.fetch().catch(() => null);
    const t = r?.ok() ? await r.json().catch(() => ({})) : {};
    await route.fulfill({ json: { ...t, home: { name: 'home', ...t.home, skin: skin() } } });
  });
  await page.route(`**/api/skin/${SHA}/**`, (route) =>
    route.request().url().endsWith('/skin.json')
      ? route.fulfill({
          json: { id, name: 'Facer', version: '1.0.0', interface: '>=1.0 <2', kind: 'live', slots: ['home'], looks, themes: [] },
        })
      : route.fulfill({ contentType: 'text/html', body: STAGE })
  );
  await page.route('**/api/skins', (route) =>
    route.fulfill({ json: { skins: [{ id, sha256: SHA, name: 'Facer', kind: 'live', looks, themes: [], slots: ['home'] }] } })
  );
  await page.route('**/api/skins/registry', (route) => route.fulfill({ json: { lines: [] } }));
}

const got = async (page: Page): Promise<Msg[]> => {
  const f = page.frames().find((x) => x.url().includes(`/api/skin/${SHA}/stage/`));
  return f ? ((await f.evaluate(() => (window as unknown as { __got: unknown[] }).__got)) as Msg[]) : [];
};
/** runs of the same value as one */
const runs = <T>(a: T[]) => a.filter((x, i) => !i || JSON.stringify(x) !== JSON.stringify(a[i - 1]));

test('a spoken "sad" sentence reaches the stage as mood.face = sad, with the mouth shape beside the level', async ({ page, request }) => {
  expect(SID, 'FV_SESSION (the sim MAIN id)').not.toBe('');
  const r = await request.post(`/api/session/${SID}/messages`, {
    data: { text: `reply b64: ${Buffer.from(REPLY, 'utf8').toString('base64')}`, modality: 'voice', key: `skinface${Date.now()}`.padEnd(32, '0') },
    timeout: 180_000,
  });
  expect(r.ok(), await r.text()).toBe(true);
  const msgs = (await (await fetch(`${BRAIN}/session/${SID}/message`)).json()) as { info: { role: string }; parts: { type: string; text?: string }[] }[];
  const stored = [...msgs].reverse().find((m) => m.info.role === 'assistant')!.parts.filter((p) => p.type === 'text').map((p) => p.text).join('\n');
  expect(stored, 'the brain keeps the plan with its new words').toContain('<feel>\nsad\n"Then the room road": angry');

  await wear(page, ['vanta', 'silver'], { look: 'silver' });
  await page.goto(`/session/${SLUG}`);
  await expect(page.getByTestId('skin-home')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await page.getByTestId('listen-chip').click();
  // "angry" was already read before there was a face: once it is here the stage is up and the reply is playing
  await expect
    .poll(async () => (await got(page)).some((m) => m.kind === 'mood' && m.emo === 'frustrated'), { timeout: 60_000, message: 'the second feeling reaches the stage' })
    .toBe(true);
  // the reply ends by itself: the feeling goes, and one quiet levels message with no shape
  await expect
    .poll(async () => {
      const all = await got(page);
      const mood = all.filter((m) => m.kind === 'mood').at(-1);
      const lv = all.filter((m) => m.kind === 'levels').at(-1);
      return mood?.emo === null && lv?.mouth === 0 && !lv?.shape;
    }, { timeout: 60_000, message: 'quiet again' })
    .toBe(true);

  const all = await got(page);
  fs.writeFileSync(path.join(SHOTS, 'stage-messages.json'), JSON.stringify(all));
  const moods = all.filter((m) => m.kind === 'mood' && m.emo);
  expect(runs(moods.map((m) => [m.face, m.emo])), 'mood: the word as written, the emotion one of the seven').toEqual(FACES);
  const snaps = all.filter((m) => m.kind === 'snap' && m.mood?.emo);
  expect(runs(snaps.map((m) => [m.mood!.face, m.mood!.emo])), 'the snap says the same').toEqual(FACES);
  expect(all.filter((m) => m.kind === 'mood' && !m.emo && 'face' in m), 'no feeling, no face').toEqual([]);
  expect(all.find((m) => m.kind === 'snap')!.look).toBe('silver');
  expect(all.find((m) => m.kind === 'hello')!.look, 'the hello names the worn look: the stage draws it first').toBe('silver');

  const shapes = all.filter((m) => m.kind === 'levels' && m.shape).map((m) => m.shape!);
  expect(shapes.length, 'levels carry a shape while the voice plays').toBeGreaterThan(20);
  for (const s of shapes) {
    expect(Object.keys(s).sort()).toEqual(['closed', 'open', 'round', 'wide']);
    for (const v of Object.values(s)) expect(v >= 0 && v <= 1, JSON.stringify(s)).toBe(true);
  }
  expect(shapes.some((s) => s.closed < 0.5), 'the mouth opens on the voice').toBe(true);
});

test('the head is chosen on its own page: names, the look id on the wire, the settings row says which is on; one look has no row', async ({ page }) => {
  const stored = { look: '' };
  const puts: Record<string, unknown>[] = [];
  await wear(page, ['vanta', 'ember', 'silver'], stored, 'vanta');
  await page.route('**/api/roots/*/skin', async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    puts.push(body);
    stored.look = String(body.look);
    await route.fulfill({ json: { ok: true } });
  });
  await page.goto('/settings');
  const link = page.getByTestId('skin-head-link');
  await expect(link).toContainText('head · Vanta', { timeout: 30_000 });
  await expect(page.getByTestId('skin-look'), 'the settings page holds no head chips any more').toHaveCount(0);
  await page.getByTestId('root-skin-block').screenshot({ path: path.join(SHOTS, 'settings-head-row.png') });
  await link.click();
  await expect(page).toHaveURL(/\/roots\/[^/]+\/head$/);
  const row = page.getByTestId('skin-looks');
  await expect(row).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('head-name')).toHaveText(['Vanta', 'Ember', 'Motoko']);
  await expect(page.getByTestId('head-page'), 'the id is never shown').not.toContainText(/silver head|^silver$/);
  const chip = (id: string) => row.locator(`[data-look="${id}"]`);
  await expect(chip('vanta'), 'the default is the first look').toHaveAttribute('aria-pressed', 'true');
  await chip('silver').click();
  await expect(chip('silver')).toHaveAttribute('aria-pressed', 'true');
  await expect(chip('vanta')).toHaveAttribute('aria-pressed', 'false');
  expect(puts, 'the look id, and no theme: the root keeps the one the skin has').toEqual([{ id: 'vanta', sha256: SHA, look: 'silver' }]);
  await page.screenshot({ path: path.join(SHOTS, 'head-page.png') });
  await page.goBack();
  await expect(page.getByTestId('skin-head-link')).toContainText('head · Motoko', { timeout: 30_000 });

  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await wear(page, ['vanta'], { look: '' }, 'vanta');
  await page.goto('/settings');
  await expect(page.locator('[data-testid="skin-item"][data-skin="vanta"][data-worn]')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('skin-head-link')).toHaveCount(0);
});

import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

/** How long MAIN thinks, end to end on a twin (sim/think-level/twin.sh): the phone's tap, the twin's real brain and
 *  the real model server. Each level is tapped in MAIN's block of the settings page, then MAIN gets one message, and the brain's own
 *  log says what its turn asked of the server (`think=`; high sends nothing = 0). */
const T = process.env.TWIN_DIR!;
const BRAIN = 'http://127.0.0.1:4250';

async function turn(page: Page, text = 'Which is larger, 17 times 23 or 19 times 21? One line.', phone = false): Promise<{ think: number; reasoned: number; first: number }> {
  const door = readFileSync(`${T}/door-token`, 'utf8').trim();
  const all = await (await page.request.get(`${BRAIN}/session`)).json();
  const main = all.find((s: { title: string }) => s.title === '[MAIN]').id;
  const lines = () => readFileSync(`${T}/brain.log`, 'utf8').split('\n').filter((l) => l.includes('LAT phase=') && l.includes(`session=${main}`));
  const before = lines().length;
  const r = await page.request.post(`${BRAIN}/session/${main}/message`, {
    headers: { 'x-ygg-door': door },
    // the app's send key marks the owner's own message: `auto` decides on those alone
    data: { parts: [{ type: 'text', text }], ...(phone ? { meta: { key: `twin-${Date.now()}` } } : {}) },
    timeout: 240_000,
  });
  expect(r.ok()).toBe(true);
  await expect.poll(() => lines().length, { timeout: 20_000 }).toBe(before + 1);
  const l = lines()[before];
  const n = (k: string) => Number(l.match(new RegExp(` ${k}=(\\d+)`))?.[1] ?? NaN);
  expect(l).toContain('phase=ok');
  const out = { think: n('think'), reasoned: n('reasoning_chars'), first: n('ttfb_ms') };
  console.log(JSON.stringify(out));
  return out;
}

test('a tap in MAIN’s block changes what MAIN asks of the model', async ({ page }) => {
  await page.goto('/roots/twin/settings#main');
  const think = page.getByTestId('thinking');
  const tap = async (name: string, level: string) => {
    await think.getByRole('button', { name }).click();
    await expect(think).toHaveAttribute('data-level', level);
    await page.reload();
    await expect(think.getByRole('button', { name })).toHaveAttribute('aria-pressed', 'true');
    const saved = JSON.parse(readFileSync(`${T}/agents.json`, 'utf8'));
    expect(saved.agent.coordinator.variant).toBe(level);
  };
  await expect(think.getByRole('button', { name: 'long' })).toHaveAttribute('aria-pressed', 'true');
  const long = await turn(page);
  expect(long.think).toBe(0);
  expect(long.reasoned).toBeGreaterThan(0); // else "off thinks nothing" below proves nothing
  await tap('short', 'low');
  expect((await turn(page)).think).toBe(300);
  if (process.env.PW_SHOTS) await page.screenshot({ path: `${process.env.PW_SHOTS}/models-twin.png`, fullPage: true });
  await tap('medium', 'medium');
  expect((await turn(page)).think).toBe(1024);
  await tap('off', 'off');
  const off = await turn(page);
  expect(off.reasoned).toBe(0);
  // auto: the first pass decides, on the real model; its decision is in the log
  await tap('auto', 'auto');
  expect((await turn(page, 'where is the invoice page at?', true)).think).toBe(1024);
  const log = () => readFileSync(`${T}/brain.log`, 'utf8').split('\n').filter((l) => l.includes('FIRST session='));
  expect(log().at(-1)).toContain('"next":"answer"');
  await tap('long', 'high');
  expect((await turn(page)).think).toBe(0);
});

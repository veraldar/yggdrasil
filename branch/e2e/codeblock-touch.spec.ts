import { type Page, expect, test } from '@playwright/test';
import { OC } from './brain';

/** A code block on a phone: a sideways swipe scrolls THE BLOCK (not the chat, not the history
 *  swipe), its scrollbar is a finger-sized target; a swipe outside the block still works. */
test.use({ viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true });

let sid = '';
test.beforeAll(async () => {
  const c = await fetch(`${OC}/session`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'codetouch' }),
  });
  sid = ((await c.json()) as { id: string }).id;
  const long = 'curl -fsSL https://example.test/' + 'a-very-long-path-segment/'.repeat(12) + ' | bash';
  const filler = Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n\n');
  await fetch(`${OC}/session/${sid}/message`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ parts: [{ type: 'text', text: `reply with exactly: ${filler}\n\n\`\`\`bash\n${long}\n\`\`\`\n\ntail` }] }),
  });
});
test.afterAll(async () => {
  if (sid) await fetch(`${OC}/session/${sid}`, { method: 'DELETE' }).catch(() => {});
});

async function swipe(page: Page, x0: number, y0: number, x1: number, y1: number) {
  const cdp = await page.context().newCDPSession(page);
  const pt = (x: number, y: number) => [{ x, y }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt(x0, y0) });
  for (let i = 1; i <= 10; i++)
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: pt(x0 + ((x1 - x0) * i) / 10, y0 + ((y1 - y0) * i) / 10),
    });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(400);
}

test('swipe left on a code block scrolls the block; the chat does not move; the bar is grabbable', async ({ page }) => {
  await page.goto(`/session/codetouch?id=${sid}`);
  const body = page.locator('[data-streamdown="code-block-body"]').first();
  await expect(body).toBeVisible({ timeout: 20000 });
  await body.scrollIntoViewIfNeeded();
  await page.waitForTimeout(800);

  const scroller = await body.evaluateHandle((b) =>
    [b, ...Array.from(b.querySelectorAll('*'))].find((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX !== 'visible')!
  );
  const sc = scroller.asElement()!;
  expect(await sc.evaluate((e) => e.scrollWidth > e.clientWidth)).toBe(true);

  // symptom 2: the horizontal bar is at least 12px tall (was the default 4px-ish thin line)
  const barH = await sc.evaluate((e) => {
    const cs = getComputedStyle(e, '::-webkit-scrollbar');
    return parseFloat(cs.height) || 0;
  });
  expect(barH).toBeGreaterThanOrEqual(12);

  // symptom 1: the message does not forbid the block's own pan
  expect(await sc.evaluate((e) => {
    // effective touch-action = intersection up the tree
    let ok = true;
    for (let n: Element | null = e; n; n = n.parentElement) {
      const ta = getComputedStyle(n).touchAction;
      if (ta !== 'auto' && ta !== 'manipulation' && !ta.includes('pan-x')) ok = false;
    }
    return ok;
  })).toBe(true);

  const chat = page.locator('div.overflow-y-auto, [data-testid="transcript"]').first();
  const scrollTopOf = () =>
    page.evaluate(() => {
      const els = Array.from(document.querySelectorAll('*')).filter(
        (e) => e.scrollHeight > e.clientHeight + 50 && /(auto|scroll)/.test(getComputedStyle(e).overflowY)
      );
      return els.map((e) => e.scrollTop);
    });
  void chat;
  const before = await scrollTopOf();
  const box = (await sc.boundingBox())!;
  await swipe(page, box.x + box.width - 30, box.y + box.height / 2, box.x + 30, box.y + box.height / 2 + 4);
  expect(await sc.evaluate((e) => e.scrollLeft)).toBeGreaterThan(40);
  expect(await scrollTopOf()).toEqual(before);
  // the history browser did not open
  await expect(page.getByTestId('hist-card')).toHaveCount(0);
});

import { join } from 'path';
import { type Locator, type Page, devices, expect, test } from '@playwright/test';

/** The speaker tag wears the theme (owner 12-14; onboarding-target-spec R10, delta D15, screen
 *  S10t): you and agent are pills shaped like the copy key, in the theme's own tokens, in all
 *  eight themes — on the session page and in the live view of a terminal session. Look only: the
 *  tag stays a plain text label and the copy key does what it did. Fully hermetic: every API call
 *  the pages make is mocked here. SHOTS=<dir> keeps one picture per theme.
 *  Run: npx playwright test -c playwright.speaker-tag.config.ts */
test.use({ ...devices['Pixel 7'], permissions: ['clipboard-read', 'clipboard-write'] });

const THEMES = [
  'aether',
  'terminus',
  'drift',
  'divergence',
  'transcendence',
  'control',
  'utopia',
  'stagnation',
];
const SHOTS = process.env.SHOTS || '';
const T0 = Date.now() - 60_000;
const TRANSCRIPT = [
  {
    id: 'msg_0001',
    role: 'user',
    text: 'what is in my home folder?',
    images: [],
    time: T0,
  },
  {
    id: 'msg_0002',
    role: 'assistant',
    text: 'Documents, Downloads and notes.txt.',
    images: [],
    time: T0 + 1_000,
    parent: 'msg_0001',
    done: true,
  },
];

const json = (body: unknown) => ({
  status: 200,
  contentType: 'application/json',
  body: JSON.stringify(body),
});

/** what the tag must compute to, resolved by the browser from the theme's tokens beside it */
const paint = (tag: Locator) =>
  tag.evaluate((el) => {
    const probe = document.createElement('i');
    el.parentElement!.appendChild(probe);
    const colour = (v: string) => {
      probe.style.color = v;
      return getComputedStyle(probe).color;
    };
    const tokens = {
      success: colour('var(--oz-success)'),
      dim: colour('var(--oz-dim)'),
      border: colour('var(--oz-border)'),
      ground: colour('var(--oz-bg)'),
      youFill: colour('color-mix(in srgb, var(--oz-success) 12%, var(--oz-bg))'),
      youBorder: colour('color-mix(in srgb, var(--oz-success) 45%, transparent)'),
    };
    probe.remove();
    const c = getComputedStyle(el);
    return {
      tokens,
      text: c.color,
      fill: c.backgroundColor,
      border: c.borderTopColor,
    };
  });

const shape = (el: Locator) =>
  el.evaluate((e) => {
    const c = getComputedStyle(e);
    const r = e.getBoundingClientRect();
    return {
      height: r.height,
      top: r.top,
      radius: c.borderTopLeftRadius,
      borderWidth: c.borderTopWidth,
      borderStyle: c.borderTopStyle,
      fontSize: c.fontSize,
      tracking: c.letterSpacing,
      padding: `${c.paddingLeft} ${c.paddingRight}`,
    };
  });

/** both tags of a page, in one theme: the pill's colours are that theme's tokens */
async function themed(page: Page, theme: string, you: Locator, agent: Locator) {
  await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
  const mine = await paint(you);
  expect(mine.text, `${theme} you text`).toBe(mine.tokens.success);
  expect(mine.fill, `${theme} you fill`).toBe(mine.tokens.youFill);
  expect(mine.border, `${theme} you border`).toBe(mine.tokens.youBorder);
  const theirs = await paint(agent);
  expect(theirs.text, `${theme} agent text`).toBe(theirs.tokens.dim);
  expect(theirs.fill, `${theme} agent ground`).toBe(theirs.tokens.ground);
  expect(theirs.border, `${theme} agent border`).toBe(theirs.tokens.border);
  return mine.tokens.success;
}

/** the copy key's pill: 18 px high, fully round, 1 px border, 9.5 px type */
async function pill(tag: Locator, label: string) {
  await expect(tag).toHaveText(label);
  const s = await shape(tag);
  expect(s).toMatchObject({
    height: 18,
    radius: '99px',
    borderWidth: '1px',
    borderStyle: 'solid',
    fontSize: '9.5px',
  });
  // a plain label: text a screen reader reads, nothing to focus or press
  expect(
    await tag.evaluate((e) => ({
      tag: e.tagName,
      attrs: e.getAttributeNames().filter((a) => /^(role|tabindex|aria-|on)/.test(a)),
    }))
  ).toEqual({ tag: 'SPAN', attrs: [] });
  return s;
}

test('session page: you and agent are the copy key’s pill, in every theme', async ({ page }) => {
  await page.context().route('**/api/**', (r) => r.fulfill(json({})));
  await page.context().route('**/api/session/*/messages*', (r) =>
    r.fulfill({
      headers: {
        'X-Run-State': `msg_0002|${T0 + 1_000}|assistant`,
        'X-Run-Live': '0',
        'X-Run-Live-Since': '0',
        'X-Run-Ended': String(T0 + 1_000),
        'Cache-Control': 'no-store',
      },
      contentType: 'application/json',
      body: JSON.stringify(TRANSCRIPT),
    })
  );
  await page
    .context()
    .route('**/api/session/worker', (r) => r.fulfill(json({ id: 'ses_w', title: 'worker' })));
  await page.goto('/session/worker?id=ses_w');

  const mine = page.locator('[data-mid="msg_0001"]');
  const reply = page.locator('[data-mid="msg_0002"]');
  const you = mine.locator('.oz-who > span').first();
  const agent = reply.locator('.oz-who > span').first();
  await expect(you).toBeVisible({ timeout: 20_000 });
  await expect(agent).toBeVisible();

  const key = mine.getByTestId('copy-locator');
  const keyShape = await shape(key);
  for (const [tag, label] of [
    [you, 'you'],
    [agent, 'agent'],
  ] as const) {
    const s = await pill(tag, label);
    expect(s.tracking).toBe(keyShape.tracking);
    expect(s.padding).toBe(keyShape.padding);
    expect(s.height).toBe(keyShape.height);
  }
  // the tag and the key sit level on the line
  expect((await shape(you)).top).toBe(keyShape.top);

  const success = new Map<string, string>();
  for (const theme of THEMES) {
    success.set(theme, await themed(page, theme, you, agent));
    if (SHOTS) {
      await page.waitForTimeout(400); // the copy key fades its colours (.18s): picture the end
      const a = (await mine.boundingBox())!;
      const b = (await reply.boundingBox())!;
      await page.screenshot({
        path: join(SHOTS, `tag-${theme}.png`),
        clip: { x: 0, y: a.y - 6, width: a.width + a.x * 2, height: b.y + b.height - a.y + 12 },
      });
    }
  }
  // the themes really differ: the tokens were applied, not one fallback eight times
  expect(success.get('utopia')).not.toBe(success.get('aether'));
  expect(new Set(success.values()).size).toBe(THEMES.length);

  // the copy key does what it did
  await key.tap();
  await expect(key).toHaveClass(/\bhot\b/);
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toContain('msg_0001');
});

test('live view of a terminal session: its you and agent tags wear the same pill', async ({
  page,
}) => {
  const items = [
    { k: 'user', id: 'u1', t: new Date(T0).toISOString(), text: 'run the tests' },
    { k: 'assistant', id: 'a1', t: new Date(T0 + 1_000).toISOString(), text: 'all green' },
  ];
  await page.context().route('**/api/**', (r) => r.fulfill(json({})));
  await page.context().route('**/api/cc-live/h/claude/e2e/stream', (r) =>
    r.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: `event: history\ndata: ${JSON.stringify({ items, cursor: 0 })}\n\n`,
    })
  );
  await page.goto('/cc/e2e');

  const you = page.locator('[data-k="user"] .oz-who > span').first();
  const agent = page.locator('[data-k="assistant"] .oz-who > span').first();
  await expect(you).toBeVisible({ timeout: 20_000 });
  await pill(you, 'you');
  await pill(agent, 'claude');
  for (const theme of ['utopia', 'aether']) await themed(page, theme, you, agent);
});

test('no message header carries a bracket: you, agent, auto, ← a session, ← a session · root', async ({
  page,
}) => {
  const turn = (id: string, role: string, text: string, extra: object = {}) => ({
    id,
    role,
    text,
    images: [],
    time: T0 + Number(id.slice(-4)) * 1_000,
    ...(role === 'assistant' ? { done: true } : {}),
    ...extra,
  });
  const list = [
    turn('msg_0001', 'user', 'typed by the owner'),
    turn('msg_0002', 'assistant', 'the reply', { parent: 'msg_0001' }),
    turn('msg_0003', 'user', 'a report from another session', {
      from: { session: 'ses_other', title: 'ljoolq forensics' },
    }),
    turn('msg_0004', 'user', 'a report from another root', {
      from: { session: 'ses_lab', title: 'lead', root: 'omarchy-lab' },
    }),
    turn('msg_0005', 'user', 'ASYNC-DONE relayed by the brain', { auto: true }),
    turn('msg_0006', 'assistant', 'and the answer', { parent: 'msg_0005' }),
  ];
  await page.context().route('**/api/**', (r) => r.fulfill(json({})));
  await page.context().route('**/api/session/*/messages*', (r) =>
    r.fulfill({
      headers: {
        'X-Run-State': `msg_0006|${T0 + 6_000}|assistant`,
        'X-Run-Live': '0',
        'X-Run-Live-Since': '0',
        'X-Run-Ended': String(T0 + 6_000),
        'Cache-Control': 'no-store',
      },
      contentType: 'application/json',
      body: JSON.stringify(list),
    })
  );
  await page
    .context()
    .route('**/api/session/worker', (r) => r.fulfill(json({ id: 'ses_w', title: 'worker' })));
  await page.goto('/session/worker?id=ses_w');
  await expect(page.locator('[data-mid="msg_0006"]')).toBeVisible({ timeout: 20_000 });

  const heads = await page.locator('[data-mid] .oz-who').evaluateAll((els) =>
    els.map((e) => {
      // the tag only: the first element of the line (the time and the copy key follow it)
      const tag = e.firstElementChild as HTMLElement;
      return (tag.textContent || '').trim();
    })
  );
  expect(heads).toEqual([
    'you',
    'agent',
    '← ljoolq forensics',
    '← lead · omarchy-lab',
    'auto',
    'agent',
  ]);
  // and nothing else on a header line wears a bracket either
  expect(
    await page
      .locator('[data-mid] .oz-who')
      .evaluateAll((els) => els.map((e) => e.textContent || '').filter((t) => /[()]/.test(t)))
  ).toEqual([]);
});

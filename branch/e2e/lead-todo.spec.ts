/** A lead's to-do list in the app: "2 of 5" on its row, one list above its chat (lib/todo.ts).
 *
 *  Run by sim/lead-todo-rig.py test — a scratch brain whose lists were written by the real `todowrite`, the app in
 *  front of it (LT_STATE names the addresses). With --old-bin also a brain without the lead tools, with --base-app
 *  also the app built without this feature: "no list" and "an older brain" are then compared pixel for pixel. */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { type Browser, type Page, expect, test } from '@playwright/test';

type State = {
  state: string;
  rig: string;
  brain: string;
  app: string;
  base?: string;
  oldBrain?: string;
  old?: string;
  oldBase?: string;
  ids: Record<string, string>;
  skins: Record<'soft' | 'edge', { id: string; sha256: string }>;
  far: { app: string; home: string; lab: string };
};
const st = JSON.parse(readFileSync(process.env.LT_STATE!, 'utf8')) as State;

const TITLE: Record<string, string> = {
  photos: 'Photos: upload, albums, sharing',
  sharing: 'Photos: sharing',
  kitchen: 'Kitchen timer',
  search: 'Recipe search',
  notes: 'Release notes',
  profile: 'profile picture broke',
};
const slug = (t: string) =>
  t
    .toLowerCase()
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 60);
const chat = (k: string, app = st.app) => `${app}/session/${slug(TITLE[k])}?id=${st.ids[k]}`;

const PHONES = [
  { name: '360', width: 360, height: 740 },
  { name: '390', width: 390, height: 844 },
];
const LOOKS = [
  { name: 'light', theme: 'drift' },
  { name: 'dark', theme: 'aether' },
];

async function phone(browser: Browser, app: string, p = PHONES[0], theme = 'aether') {
  const ctx = await browser.newContext({
    viewport: { width: p.width, height: p.height },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    serviceWorkers: 'block',
    baseURL: app,
  });
  await ctx.addInitScript((t) => {
    localStorage.setItem('bifrost-door', 'v2');
    localStorage.setItem('bifrost-first-turn', '1');
    localStorage.setItem('theme', t);
  }, theme);
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const asked: string[] = [];
  page.on('request', (r) => {
    if (/\/api\/session\/[^/]+\/todo/.test(r.url())) asked.push(r.url());
  });
  return { ctx, page, errors, asked };
}

/** the list of sessions, every sub-tree open */
async function rows(page: Page, app: string) {
  await page.goto(`${app}/home`);
  await expect(page.locator('.oz-row').filter({ hasText: 'Release notes' })).toBeVisible();
  const shut = page.locator('.oz-subs[aria-expanded=false]');
  const open = page.locator('.oz-subs[aria-expanded=true]');
  for (let i = 0; i < 8 && (await shut.count()); i++) {
    const before = await open.count();
    await shut.first().click();
    await expect.poll(() => open.count()).toBeGreaterThan(before); // what it opens may hold shut ones
  }
  await expect(page.locator('.oz-row').filter({ hasText: 'share by link' })).toBeVisible();
}

const row = (page: Page, title: string | RegExp) =>
  page
    .locator('.oz-row')
    .filter({ has: page.locator('.oz-r1 .t', { hasText: title }) })
    .first();

const rig = (...args: string[]) =>
  execFileSync('python3', [st.rig, ...args], { stdio: 'pipe', timeout: 90_000 });
const set = (name: string, items: object[]) => rig('set', st.state, name, JSON.stringify(items));

const PHOTOS = [
  { content: 'Upload button and storage', status: 'completed', session: '@upload' },
  { content: 'Upload holds on a slow line', status: 'completed', session: '@slow' },
  { content: 'Profile picture saves again', status: 'in_progress', session: '@profile' },
  {
    content: 'Albums',
    status: 'pending',
    session: '@albums',
    waiting_on: 'the profile picture fix',
  },
  {
    content: 'Sharing an album by a link',
    status: 'pending',
    session: '@sharing',
    waiting_on: 'albums',
  },
  { content: 'An old idea, dropped', status: 'cancelled' },
];

/** nothing sticks out sideways: the page, the list, every item */
async function fits(page: Page) {
  const out = await page.evaluate(() => {
    const w = document.documentElement.clientWidth;
    const bad = [
      ...document.querySelectorAll<HTMLElement>('[data-testid="todo"] *, [data-testid="todo"]'),
    ]
      .filter(
        (e) => e.getBoundingClientRect().right > w + 0.5 || e.getBoundingClientRect().left < -0.5
      )
      .map((e) => e.className || e.tagName);
    const ol = document.querySelector('[data-testid="todo-items"]');
    return {
      bad,
      page: document.documentElement.scrollWidth - w,
      list: ol ? ol.scrollWidth - ol.clientWidth : 0,
    };
  });
  expect(out).toEqual({ bad: [], page: 0, list: 0 });
}

const items = (page: Page) => page.getByTestId('todo-item');
const key = (page: Page) => page.getByTestId('todo-key');

for (const p of PHONES)
  for (const look of LOOKS)
    test.describe(`${p.name} ${look.name}`, () => {
      test('the row says how far, only on rows with a list', async ({ browser }) => {
        const { ctx, page, errors } = await phone(browser, st.app, p, look.theme);
        await rows(page, st.app);
        await expect(row(page, 'Photos: upload').getByTestId('todo-count')).toHaveText('2 of 5');
        await expect(row(page, 'Photos: sharing').getByTestId('todo-count')).toHaveText('0 of 2');
        await expect(row(page, 'Kitchen timer').getByTestId('todo-count')).toHaveText('1 of 3');
        await expect(row(page, 'Recipe search').getByTestId('todo-count')).toHaveText('6 of 15');
        await expect(page.getByTestId('todo-count')).toHaveCount(4);
        // the title keeps its room: the count sits on the second line
        await expect(
          row(page, 'Photos: upload').locator('.oz-r2w').getByTestId('todo-count')
        ).toBeVisible();
        expect(errors).toEqual([]);
        await ctx.close();
      });

      test('the list: folded, then each item with its mark, who and what it waits for', async ({
        browser,
      }) => {
        const { ctx, page, errors } = await phone(browser, st.app, p, look.theme);
        await page.goto(chat('photos'));
        await expect(key(page)).toHaveAttribute('aria-expanded', 'false');
        await expect(key(page)).toContainText('to do · 2 of 5');
        await expect(key(page)).toContainText('Profile picture saves again');
        await expect(items(page)).toHaveCount(0);
        // folded it is one line: the chat keeps the screen
        expect((await page.getByTestId('todo').boundingBox())!.height).toBeLessThan(48);
        await fits(page);

        await key(page).click();
        await expect(items(page)).toHaveCount(5); // the dropped one is not counted and not shown
        expect(
          await items(page).evaluateAll((l) => l.map((e) => e.getAttribute('data-status')))
        ).toEqual(['done', 'done', 'work', 'open', 'open']);
        await expect(items(page).nth(0).getByRole('img', { name: 'done' })).toHaveText('✓');
        await expect(items(page).nth(2).getByRole('img', { name: 'in work' })).toHaveText('●');
        await expect(items(page).nth(3).getByRole('img', { name: 'open' })).toHaveText('○');
        // under each item the role, not the worker's title again; a lead under the lead is its own lead
        await expect(page.getByTestId('todo-who').locator('span')).toHaveText([
          'build',
          'review',
          'fix',
          'build',
          'own lead',
        ]);
        await expect(page.getByTestId('todo-who').locator('i')).toHaveText(Array(5).fill('›'));
        await expect(page.getByTestId('todo-items')).not.toContainText('profile picture broke');
        await expect(items(page).nth(2).getByTestId('todo-who')).toHaveAttribute(
          'title',
          'profile picture broke'
        );
        await expect(items(page).nth(3).getByTestId('todo-waits')).toHaveText(
          'waits for the profile picture fix'
        );
        await expect(page.getByTestId('todo-waits')).toHaveCount(2);
        const tap = await items(page).nth(2).getByTestId('todo-who').boundingBox();
        expect(tap!.height).toBeGreaterThanOrEqual(28);
        expect(tap!.width).toBeGreaterThanOrEqual(44);
        await fits(page);
        await key(page).click();
        await expect(items(page)).toHaveCount(0);
        expect(errors).toEqual([]);
        await ctx.close();
      });

      test('a long item wraps; a worker that is gone is said gone and is no link', async ({
        browser,
      }) => {
        const { ctx, page, errors } = await phone(browser, st.app, p, look.theme);
        await page.goto(chat('kitchen'));
        await key(page).click();
        await expect(items(page)).toHaveCount(3);
        // deleted since the list was written: the role the list kept
        await expect(items(page).nth(0).getByTestId('todo-gone')).toHaveText('research · gone');
        await expect(items(page).nth(0).getByRole('link')).toHaveCount(0);
        const long = items(page).nth(2);
        await expect(long).toContainText('0123456789abcdef');
        expect((await long.boundingBox())!.height).toBeGreaterThan(90);
        await fits(page);
        expect(errors).toEqual([]);
        await ctx.close();
      });

      test('fifteen items scroll inside the list; the chat and the composer stay', async ({
        browser,
      }) => {
        const { ctx, page, errors } = await phone(browser, st.app, p, look.theme);
        await page.goto(chat('search'));
        await key(page).click();
        await expect(items(page)).toHaveCount(15);
        const ol = page.getByTestId('todo-items');
        const m = await ol.evaluate((e) => ({
          h: e.clientHeight,
          all: e.scrollHeight,
          vh: window.innerHeight,
        }));
        expect(m.all).toBeGreaterThan(m.h);
        expect(m.h).toBeLessThanOrEqual(Math.ceil(m.vh * 0.45));
        await items(page).nth(14).scrollIntoViewIfNeeded();
        await expect(items(page).nth(14)).toBeInViewport();
        await expect(page.getByText('Fifteen parts; the index first.')).toBeInViewport();
        await expect(page.locator('textarea')).toBeInViewport();
        await fits(page);
        expect(errors).toEqual([]);
        await ctx.close();
      });
    });

test('a name that is no session is text', async ({ browser }) => {
  const { ctx, page } = await phone(browser, st.app);
  await page.goto(chat('sharing'));
  await key(page).click();
  await expect(items(page).nth(1).getByTestId('todo-name')).toHaveText('the designer');
  await expect(items(page).nth(1).getByRole('link')).toHaveCount(0);
  await ctx.close();
});

test('a lead on a joined machine: count and list at home, and the change arrives', async ({
  browser,
}) => {
  const lab = (status: string) =>
    set('labfar', [
      { content: 'Recipes open without a line', status: 'completed', session: '@labfix' },
      { content: 'Their pictures too', status, session: '@labnew' },
    ]);
  const { ctx, page, errors } = await phone(browser, st.far.app);
  await page.goto(`${st.far.app}/home`);
  await expect(row(page, 'Offline recipes').getByTestId('todo-count')).toHaveText('1 of 2');
  await page.goto(`${st.far.app}/session/offline-recipes?id=${st.ids.far}`);
  await key(page).click();
  await expect(items(page)).toHaveCount(2);
  // the worker home has a copy of: its role, and the tap opens that copy
  await expect(items(page).nth(0).getByTestId('todo-who').locator('span')).toHaveText('fix');
  await expect(items(page).nth(0).getByTestId('todo-who')).toHaveAttribute(
    'href',
    new RegExp(`id=${st.ids.farfix}$`)
  );
  // the one with no copy here: its role as the list says it, and no link
  await expect(items(page).nth(1).getByTestId('todo-name')).toHaveText('build');
  await expect(items(page).nth(1).getByRole('link')).toHaveCount(0);
  try {
    lab('completed');
    await expect(key(page)).toContainText('2 of 2');
    await expect(items(page).nth(1)).toHaveAttribute('data-status', 'done');
  } finally {
    lab('in_progress');
  }
  await expect(key(page)).toContainText('1 of 2');
  expect(errors).toEqual([]);
  await ctx.close();
});

test('tap opens the worker, and back is the lead with its list', async ({ browser }) => {
  const { ctx, page, errors } = await phone(browser, st.app);
  await page.goto(chat('photos'));
  await key(page).click();
  await items(page).nth(2).getByTestId('todo-who').tap();
  await expect(page).toHaveURL(new RegExp(`/session/profile-picture-broke\\?id=${st.ids.profile}`));
  await expect(page.getByText('On it.')).toBeVisible();
  await expect(page.getByTestId('todo')).toHaveCount(0); // the worker has no list
  await page.goBack();
  await expect(key(page)).toContainText('to do · 2 of 5');
  expect(errors).toEqual([]);
  await ctx.close();
});

test('a worker renamed since the list was written shows under its current title', async ({
  browser,
}) => {
  const rename = (title: string) =>
    fetch(`${st.brain}/session/${st.ids.profile}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title }),
    });
  await rename('Profile picture · fixed');
  try {
    const { ctx, page } = await phone(browser, st.app);
    await page.goto(chat('photos'));
    await key(page).click();
    const who = items(page).nth(2).getByTestId('todo-who');
    await expect(who).toHaveAttribute('title', 'Profile picture · fixed');
    await expect(who).toHaveAttribute('href', /\/session\/profile-picture-/);
    await who.tap();
    await expect(page).toHaveURL(new RegExp(`id=${st.ids.profile}`));
    await ctx.close();
  } finally {
    await rename(TITLE.profile);
  }
});

test('the list changes in place while the chat is open, and the chat gains nothing', async ({
  browser,
}) => {
  const { ctx, page, errors } = await phone(browser, st.app);
  await page.goto(chat('photos'));
  await key(page).click();
  await expect(items(page)).toHaveCount(5);
  await page.evaluate(() => ((window as unknown as { same: number }).same = 1));
  const chatText = () => page.getByText('Also albums, and sharing an album by a link.').count();
  const before = await chatText();
  try {
    set('photos', [
      ...PHOTOS.slice(0, 2),
      { ...PHOTOS[2], status: 'completed' },
      { content: 'Albums', status: 'in_progress', session: '@albums' },
      PHOTOS[4],
    ]);
    await expect(key(page)).toContainText('3 of 5');
    await expect(items(page).nth(2)).toHaveAttribute('data-status', 'done');
    await expect(items(page).nth(3)).toHaveAttribute('data-status', 'work');
    await expect(items(page).nth(3).getByTestId('todo-waits')).toHaveCount(0);
    await expect(page.getByTestId('todo')).toHaveCount(1);
    expect(await chatText()).toBe(before);
    expect(await page.evaluate(() => (window as unknown as { same?: number }).same)).toBe(1); // no reload
  } finally {
    set('photos', PHOTOS);
  }
  await expect(key(page)).toContainText('2 of 5');
  expect(errors).toEqual([]);
  await ctx.close();
});

test('the change is pushed: with every timer of the page stopped it still arrives', async ({
  browser,
}) => {
  const { ctx, page } = await phone(browser, st.app);
  await page.clock.install();
  await page.goto(chat('photos'));
  await key(page).click();
  await expect(items(page)).toHaveCount(5);
  await page.waitForTimeout(1500);
  await page.clock.pauseAt(new Date(Date.now() + 5_000));
  try {
    set('photos', [
      ...PHOTOS.slice(0, 2),
      { ...PHOTOS[2], status: 'completed' },
      PHOTOS[3],
      PHOTOS[4],
    ]);
    await expect(key(page)).toContainText('3 of 5');
  } finally {
    set('photos', PHOTOS);
    await ctx.close();
  }
});

test('a first list appears on an open chat; an emptied one leaves the screen', async ({
  browser,
}) => {
  const { ctx, page, asked } = await phone(browser, st.app);
  await page.goto(chat('notes'));
  await expect(page.getByText('Written and sent.')).toBeVisible();
  await page.waitForTimeout(3000);
  await expect(page.getByTestId('todo')).toHaveCount(0);
  expect(asked).toEqual([]); // no list: nothing is even asked
  try {
    set('notes', [{ content: 'Notes for the next one', status: 'pending' }]);
    await expect(key(page)).toContainText('to do · 0 of 1');
  } finally {
    set('notes', []);
  }
  await expect(page.getByTestId('todo')).toHaveCount(0);
  await ctx.close();
});

test('a reader at the newest message stays there when the list takes its room', async ({
  browser,
}) => {
  const { ctx, page } = await phone(browser, st.app, { name: 'short', width: 360, height: 520 });
  await page.goto(chat('photos'));
  await expect(key(page)).toBeVisible();
  const newest = page.getByText('Both are under way. Sharing has its own lead');
  await expect(newest).toBeInViewport();
  await key(page).click();
  await expect(newest).toBeInViewport();
  await ctx.close();
});

for (const ui of ['soft', 'edge'] as const)
  test(`skin ${ui}: row, fold and list, nothing sticking out`, async ({ browser }) => {
    const wear = async (skin: object) => {
      const r = await fetch(`${st.brain}/root/skin`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'x-ygg-door': 'sim-door' },
        body: JSON.stringify(skin),
      });
      expect(r.status).toBe(200);
    };
    await wear({ id: st.skins[ui].id, sha256: st.skins[ui].sha256 });
    try {
      for (const p of PHONES) {
        const { ctx, page, errors } = await phone(browser, st.app, p);
        await rows(page, st.app);
        await expect(page.locator('html')).toHaveAttribute('data-ui', ui);
        await expect(row(page, 'Photos: upload').getByTestId('todo-count')).toHaveText('2 of 5');
        await page.goto(chat('kitchen'));
        await expect(page.locator('html')).toHaveAttribute('data-ui', ui);
        await key(page).click();
        await expect(items(page)).toHaveCount(3);
        await fits(page);
        expect(errors).toEqual([]);
        await ctx.close();
      }
    } finally {
      await wear({ id: null });
    }
  });

/** the same screen in two apps; null = identical */
async function differs(
  browser: Browser,
  a: string,
  b: string,
  show: (page: Page, app: string) => Promise<void>
) {
  for (const p of PHONES)
    for (const look of LOOKS) {
      const shots: Buffer[] = [];
      for (const app of [a, b]) {
        const { ctx, page } = await phone(browser, app, p, look.theme);
        await show(page, app);
        await page.evaluate(() => document.fonts.ready);
        // a dev server's own badge, which turns by itself
        await page.addStyleTag({ content: 'nextjs-portal{display:none!important}' });
        await page.waitForTimeout(1500);
        await page.mouse.move(0, 0);
        shots.push(await page.screenshot({ animations: 'disabled', caret: 'hide' }));
        await ctx.close();
      }
      if (!shots[0].equals(shots[1])) {
        writeFileSync(test.info().outputPath('this.png'), shots[0]);
        writeFileSync(test.info().outputPath('without.png'), shots[1]);
        return `${p.name} ${look.name}`;
      }
    }
  return null;
}

const chatOf = (k: string, said: string) => async (page: Page, app: string) => {
  await page.goto(chat(k, app));
  await expect(page.getByText(said).last()).toBeVisible();
};

test('no list: the chat is today’s screen, pixel for pixel', async ({ browser }) => {
  test.skip(!st.base, 'needs --base-app');
  expect(await differs(browser, st.app, st.base!, chatOf('notes', 'Written and sent.'))).toBeNull();
});

test('no list: its row is today’s row, pixel for pixel', async ({ browser }) => {
  test.skip(!st.base, 'needs --base-app');
  for (const p of PHONES) {
    const shots: Buffer[][] = [];
    for (const app of [st.app, st.base!]) {
      const { ctx, page } = await phone(browser, app, p);
      await rows(page, app);
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(1500);
      const of: Buffer[] = [];
      for (const t of ['Release notes', 'albums', 'share by link', 'search index']) {
        // to the title's end: "albums" is also a word in a lead's title, and that row does have a list
        const one = row(page, new RegExp(`${t}$`));
        await expect(one.getByTestId('todo-count')).toHaveCount(0);
        of.push(await one.screenshot({ animations: 'disabled' }));
      }
      shots.push(of);
      await ctx.close();
    }
    shots[0].forEach((s, i) => expect(s.equals(shots[1][i]), `${p.name} row ${i}`).toBe(true));
  }
});

test.describe('a brain without the new fields (today’s)', () => {
  test.skip(!st.old, 'needs --old-bin');

  test('keeps a list of its own, and the app shows nothing of it and never asks', async ({
    browser,
  }) => {
    // the arm differs: the route does answer this brain's list, so an app that went by the route would show it
    const own = (await (
      await fetch(`${st.oldBrain}/session/${st.ids.photos}/todo`)
    ).json()) as unknown[];
    expect(own.length).toBeGreaterThan(0);
    const { ctx, page, errors, asked } = await phone(browser, st.old!);
    await rows(page, st.old!);
    await expect(page.getByTestId('todo-count')).toHaveCount(0);
    await chatOf('photos', 'Both are under way.')(page, st.old!);
    await page.waitForTimeout(4000);
    await expect(page.getByTestId('todo')).toHaveCount(0);
    expect(asked).toEqual([]);
    const route = (await (
      await page.request.get(`${st.old}/api/session/${st.ids.photos}/todo`)
    ).json()) as object;
    expect(route).toEqual({ items: [] });
    expect(errors).toEqual([]);
    await ctx.close();
  });

  test('list and chat are today’s screens, pixel for pixel', async ({ browser }) => {
    test.skip(!st.oldBase, 'needs --base-app');
    expect(await differs(browser, st.old!, st.oldBase!, rows)).toBeNull();
    expect(
      await differs(browser, st.old!, st.oldBase!, chatOf('photos', 'Both are under way.'))
    ).toBeNull();
  });
});

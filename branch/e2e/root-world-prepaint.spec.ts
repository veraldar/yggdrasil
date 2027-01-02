import { execSync } from 'child_process';
import * as http from 'http';
import type { AddressInfo } from 'net';
import { type Page, expect, test } from '@playwright/test';

/**
 * A COMPUTER'S PAGE WEARS ITS WORLD FROM THE FIRST FRAME (owner 12-03 10:01, filmed on the phone:
 * main-omarchy-lab painted home's world first, then swapped to the lab's once the data came —
 * "only the theme of the omarchy lab should be loaded and shown").
 *
 * On the root-home-layout rig (sim/root-home-layout-e2e.sh: home, lab, old; the app's world =
 * utopia), lab's world picked = terminus. Every frame the browser renders is sampled
 * (requestAnimationFrame from the document's start: <html data-theme> + theme-color), while the
 * page's own GET /api/roots and /api/tree are HELD for HOLD_MS — so no frame can owe its world to
 * those fetches: only the server's word in the page (lib/world-seed.ts) can paint it.
 *   1. lab's page, settings, artifacts and a session living on lab: lab's world on every frame,
 *      the first one included — with no cache on the phone, and with a stale one (server wins)
 *   2. home's pages (its root page, MAIN, the tree, /settings) keep the app's world on every frame
 *   3. in the app: lab's page → its MAIN (no cache, fetches held: the world comes with the page)
 *      → back → the tree: lab's world on every lab frame, the app's on every frame after leaving;
 *      next-themes' stored choice is never written
 *   4. the brain does not answer (stopped): the page goes out without the world, and the phone's
 *      last word paints it from the first frame; the page settles once the brain is back
 *   5. the HTML comes in two pieces, on purpose (R1228-16): on a busy machine or a slow line the
 *      browser can get the page up to <body> and not yet the scripts that name the world, and it
 *      painted that empty body — in no world, or in home's on lab's page. By chance that was one
 *      frame, and any test above went red with it, now and then; here the second piece is SPLIT_MS
 *      late, so a page that lets the browser paint too early is red every time
 *   6. the stylesheet comes late: the scripts in the page wait for it, the first frame must too
 */
const HOME = process.env.PW_HOME_BRAIN || '';
const LAB = process.env.PW_LAB_BRAIN || '';
const TOKEN = process.env.PW_DEVICE_TOKEN || '';
const LIVE = /:(4096|4100|4101|4191|4310|4501|4502|4503|8080|8090|8101|8191|8443|8447)\b/;

test.skip(
  !HOME || !LAB || !TOKEN || [HOME, LAB, process.env.PW_BASE_URL || ''].some((u) => LIVE.test(u)),
  'needs its own rig (sim/root-home-layout-e2e.sh) — never a live brain'
);
test.describe.configure({ mode: 'serial' });
// the app's /api calls must reach page.route: no service worker in between
test.use({ serviceWorkers: 'block' });

const APP_WORLD = 'utopia';
const LAB_WORLD = 'terminus';
const HOLD_MS = 2500;
/** A busy machine paints its first frame late. Frames are waited for, up to this cap, before they are
 *  judged: a page that never paints still fails, and every frame it did paint is judged as before. */
const FRAMES_CAP_MS = 10_000;
const ENOUGH_FRAMES = 6;
const LAB_MAIN = '/session/main-lab'; // "[MAIN] lab", home's mirror of lab's MAIN (card.root = lab)

type Frame = { t: number; path: string; theme: string | null; meta: string | null };

// every rendered frame from the document's start, and every write to data-theme
const RECORDER = `(() => {
  const f = (window.__frames = []);
  const tick = (t) => {
    const h = document.documentElement;
    if (h)
      f.push({
        t: Math.round(t),
        path: location.pathname,
        theme: h.getAttribute('data-theme'),
        meta: document.querySelector('meta[name="theme-color"]')?.getAttribute('content') ?? null,
      });
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
})();`;

async function paired(page: Page) {
  const base = new URL(test.info().project.use.baseURL || 'http://127.0.0.1:18560');
  await page
    .context()
    .addCookies([
      { name: 'bifrost_device', value: TOKEN, domain: base.hostname, path: '/', httpOnly: true },
    ]);
}

/** The page's own reads of the tree answer after HOLD_MS, and not before `open()`: however late the
 *  frames come, none of those painted while it is shut can owe its world to them. `shut()` holds the
 *  reads asked from then on. */
async function holdFetches(page: Page) {
  let open = () => {};
  let gate = Promise.resolve();
  const shut = () => {
    gate = new Promise<void>((ok) => (open = ok));
  };
  shut();
  await page.route(/\/api\/(roots|tree)(\/[^/?]+)?(\?|$)/, async (route) => {
    await Promise.all([new Promise((ok) => setTimeout(ok, HOLD_MS)), gate]);
    await route.continue().catch(() => {});
  });
  return { shut, open: () => open() };
}

const frames = (page: Page) =>
  page.evaluate(() => (window as unknown as { __frames: Frame[] }).__frames);
const clearFrames = (page: Page) =>
  page.evaluate(() => ((window as unknown as { __frames: Frame[] }).__frames.length = 0));

/** a world's --oz-bg as tokens.css paints it (what theme-color must carry) */
const bgOf = (page: Page, world: string) =>
  page.evaluate((w) => {
    const el = document.createElement('div');
    el.setAttribute('data-theme', w);
    document.body.append(el);
    const bg = getComputedStyle(el).getPropertyValue('--oz-bg').trim();
    el.remove();
    return bg;
  }, world);

/** until `path` has painted enough frames to judge, or the cap is over (the count then says so) */
async function framesThere(page: Page, path: string) {
  await page
    .waitForFunction(
      ([p, n]) =>
        ((window as unknown as { __frames?: Frame[] }).__frames ?? []).filter((f) => f.path === p)
          .length >= n,
      [path, ENOUGH_FRAMES] as const,
      { timeout: FRAMES_CAP_MS, polling: 100 }
    )
    .catch(() => {});
}

/** where a late first frame came from, for the log: the page's answer, its stylesheets, or after both */
async function logTimes(page: Page, label: string, mine: Frame[]) {
  const load = await page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming;
    const css = performance
      .getEntriesByType('resource')
      .filter((e) => /\.css(\?|$)/.test(e.name)) as PerformanceResourceTiming[];
    return {
      answer: Math.round(nav?.responseStart ?? -1),
      css: Math.round(Math.max(-1, ...css.map((e) => e.responseEnd))),
    };
  });
  console.log(
    `FRAMES ${label} ${mine[0].path}: answer ${load.answer} ms, stylesheets ${load.css} ms, first frame ${mine[0].t} ms, ` +
      `sixth ${mine[ENOUGH_FRAMES - 1].t} ms, ${mine.length} frames`
  );
}

/** every frame on `path` wore `world` — theme-color too, unless `meta` is false — and there were
 *  frames to judge. (Home's pages: theme-color is the build's static one until ThemeColor runs on
 *  hydration — as before this change, not what this spec is about.) */
async function expectFrames(page: Page, path: string, world: string, label: string, meta = true) {
  await framesThere(page, path);
  const all = await frames(page);
  const mine = all.filter((f) => f.path === path);
  expect(mine.length, `${label}: frames were rendered on ${path}`).toBeGreaterThanOrEqual(
    ENOUGH_FRAMES
  );
  await logTimes(page, label, mine);
  const wrong = mine.filter((f) => f.theme !== world);
  expect(
    wrong,
    `${label}: every frame on ${path} wears ${world} (first: ${JSON.stringify(mine[0])})`
  ).toEqual([]);
  if (meta) {
    const bg = await bgOf(page, world);
    const wrongMeta = mine.filter((f) => f.meta !== bg);
    expect(wrongMeta, `${label}: theme-color is ${world}'s ${bg} on every frame`).toEqual([]);
  }
  return mine;
}

/** opens `path` as a fresh load, the page's fetches held: lab's world must be on before they answer.
 *  Returns with frames painted and the fetches still held — the caller opens them. */
async function load(page: Page, path: string) {
  await page.addInitScript(RECORDER);
  const hold = await holdFetches(page);
  const t0 = Date.now();
  await page.goto(path, { waitUntil: 'commit' });
  // most of the hold: everything rendered so far painted without the fetches' answer
  await page.waitForTimeout(HOLD_MS - 600);
  expect(Date.now() - t0, 'still inside the hold').toBeLessThan(HOLD_MS + 1500);
  await framesThere(page, path);
  return hold;
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(120_000);
  // lab's world, picked through the app (as the settings tab does) — idempotent
  // the app answers 429 when the theme route was hit a lot in the last minute (the spec before this one picks lab's world too): wait it out
  let r = await request.put('/api/roots/lab/theme', {
    data: { theme: LAB_WORLD },
    headers: { Cookie: `bifrost_device=${TOKEN}` },
  });
  for (let i = 0; i < 14 && r.status() === 429; i++) {
    await new Promise((ok) => setTimeout(ok, 5_000));
    r = await request.put('/api/roots/lab/theme', {
      data: { theme: LAB_WORLD },
      headers: { Cookie: `bifrost_device=${TOKEN}` },
    });
  }
  expect(r.status(), await r.text()).toBe(200);
  await expect
    .poll(async () => {
      const t = await (await request.get(`${HOME}/root`)).json();
      const lab = (t.roots ?? []).find((x: { name: string }) => x.name === 'lab');
      return [lab?.theme, (lab?.theme_rev ?? 0) > 0];
    })
    .toEqual([LAB_WORLD, true]);
  // home mirrors lab's MAIN once it has seen lab (a fresh rig: some seconds after it is up)
  await expect
    .poll(
      async () => {
        const tree = await (await request.get(`${HOME}/tree`)).json();
        return tree.some(
          (r: { title?: string; card?: { root?: string } }) =>
            r.title === '[MAIN] lab' && r.card?.root === 'lab'
        );
      },
      { message: "home's tree carries lab's MAIN, living on lab", timeout: 90_000 }
    )
    .toBe(true);
});

test.beforeEach(async ({ page }) => paired(page));

for (const path of ['/roots/lab', '/roots/lab/settings', '/roots/lab/artifacts', LAB_MAIN]) {
  test(`1. ${path}: lab's world from the first frame, before the fetches answer — no cache on the phone`, async ({
    page,
  }) => {
    const hold = await load(page, path);
    const mine = await expectFrames(page, path, LAB_WORLD, 'cold phone');
    // after the hold: the fetched truth agrees, nothing flips
    hold.open();
    await page.waitForTimeout(1500);
    await expectFrames(page, path, LAB_WORLD, 'after the fetches');
    expect(await page.evaluate(() => localStorage.getItem('theme'))).toBe(APP_WORLD);
    test.info().annotations.push({
      type: 'frames',
      description: `${path}: first frame at ${mine[0].t} ms = ${mine[0].theme}; ${mine.length} frames inside the hold`,
    });
  });
}

test('1b. a stale cache on the phone paints nothing the server does not say: server wins', async ({
  page,
}) => {
  await page.addInitScript(() => {
    if (sessionStorage.getItem('seeded')) return;
    sessionStorage.setItem('seeded', '1');
    localStorage.setItem('oz-root-worlds', JSON.stringify({ lab: 'drift' }));
    localStorage.setItem('oz-session-roots', JSON.stringify({ 'main-lab': 'old' }));
  });
  const hold = await load(page, LAB_MAIN);
  await expectFrames(page, LAB_MAIN, LAB_WORLD, 'stale cache');
  hold.open();
  await page.waitForTimeout(1500);
  // the server's word replaced the phone's
  expect(
    await page.evaluate(() => JSON.parse(localStorage.getItem('oz-root-worlds') || '{}').lab)
  ).toBe(LAB_WORLD);
  expect(
    await page.evaluate(
      () => JSON.parse(localStorage.getItem('oz-session-roots') || '{}')['main-lab']
    )
  ).toBe('lab');
});

for (const path of ['/roots/home', '/session/main', '/roots', '/settings']) {
  test(`2. ${path}: home keeps the app's world on every frame`, async ({ page }) => {
    // even with lab's world (and a bogus one for home) in the cache
    await page.addInitScript(() =>
      localStorage.setItem('oz-root-worlds', JSON.stringify({ lab: 'terminus', home: 'drift' }))
    );
    const hold = await load(page, path);
    hold.open();
    await page.waitForTimeout(1500);
    await expectFrames(page, path, APP_WORLD, 'home', false);
  });
}

test('3. in the app: lab → its MAIN → back → the tree — lab on every lab frame, the app world after', async ({
  page,
}) => {
  await page.addInitScript(RECORDER);
  await page.goto('/roots/lab');
  await expect(page.getByTestId('root-view')).toHaveAttribute('data-root-theme', LAB_WORLD, {
    timeout: 20_000,
  });
  const main = page.getByTestId('root-main').getByRole('button');
  await expect(main).toBeEnabled({ timeout: 20_000 });
  // nothing on the phone knows where lab's MAIN lives, and the fetches that would say are held:
  // the world can only come with the page itself (the session layout's seed)
  await page.evaluate(() => {
    localStorage.removeItem('oz-root-worlds');
    localStorage.removeItem('oz-session-roots');
  });
  const hold = await holdFetches(page);
  await clearFrames(page);
  await main.click();
  await page.waitForURL((u) => u.pathname === LAB_MAIN, { timeout: 20_000 });
  await page.waitForTimeout(HOLD_MS - 500);
  await expectFrames(page, LAB_MAIN, LAB_WORLD, 'in-app into lab MAIN');
  expect(
    (await frames(page)).filter((f) => f.path === '/roots/lab' && f.theme !== LAB_WORLD)
  ).toEqual([]);

  // what lab's MAIN asked for may answer now; what the way back asks is held again
  hold.open();
  hold.shut();
  await clearFrames(page);
  await page.goBack();
  await page.waitForURL((u) => u.pathname === '/roots/lab');
  await page.waitForTimeout(1500);
  await expectFrames(page, '/roots/lab', LAB_WORLD, 'back to lab');

  // leaving lab for a home page gives the app's world back
  hold.open();
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await clearFrames(page);
  await page.getByTestId('roots-key').click();
  await page.waitForURL((u) => u.pathname === '/roots', { timeout: 20_000 });
  await page.waitForTimeout(1500);
  // (the tree's status bar is white by design — app/roots/page.tsx — so only: never lab's)
  const left = await expectFrames(page, '/roots', APP_WORLD, 'left lab', false);
  const labBg = await bgOf(page, LAB_WORLD);
  expect(
    left.filter((f) => f.meta === labBg),
    "theme-color keeps nothing of lab's"
  ).toEqual([]);
  expect(
    await page.evaluate(() => localStorage.getItem('theme')),
    "next-themes' choice untouched"
  ).toBe(APP_WORLD);
});

/** Where the page is cut: the byte the second piece starts at */
const CUTS: Record<string, (html: string) => number> = {
  // nothing has named a world yet
  'after <body>': (h) => h.indexOf('>', h.indexOf('<body')) + 1,
  // next-themes has painted the app's world; a computer's own is still to come
  "after next-themes' script": (h) =>
    h.indexOf('</script>', h.indexOf('("data-theme","theme",')) + '</script>'.length,
  // the script that names a computer's world is there by half
  "inside the computer's own script": (h) =>
    Math.max(h.indexOf('window.__ozPrePaint=g'), h.indexOf('("data-theme","theme",')),
};
const SPLIT_MS = 700;

/** the app behind a door that sends each page (documents only) in two pieces, SPLIT_MS apart */
async function splitDoor(cut: (html: string) => number) {
  const app = new URL(test.info().project.use.baseURL || 'http://127.0.0.1:18560');
  const cuts: Array<{ at: number; of: number }> = [];
  const door = http.createServer((req, res) => {
    const up = http.request(
      {
        host: app.hostname,
        port: app.port,
        path: req.url,
        method: req.method,
        headers: { ...req.headers, 'accept-encoding': 'identity' },
      },
      (r) => {
        if (req.headers['sec-fetch-dest'] !== 'document') {
          res.writeHead(r.statusCode ?? 502, r.headers);
          r.pipe(res);
          return;
        }
        const parts: Buffer[] = [];
        r.on('data', (d: Buffer) => parts.push(d));
        r.on('end', () => {
          const all = Buffer.concat(parts);
          const html = all.toString();
          const at = Buffer.byteLength(html.slice(0, cut(html)));
          cuts.push({ at, of: all.length });
          const headers = { ...r.headers };
          delete headers['content-length'];
          res.writeHead(r.statusCode ?? 502, headers);
          res.write(all.subarray(0, at));
          setTimeout(() => res.end(all.subarray(at)), SPLIT_MS);
        });
      }
    );
    up.on('error', () => res.destroy());
    req.pipe(up);
  });
  await new Promise<void>((ok) => door.listen(0, '127.0.0.1', ok));
  return {
    base: `http://127.0.0.1:${(door.address() as AddressInfo).port}`,
    cuts,
    close: () => {
      door.closeAllConnections();
      door.close();
    },
  };
}

// Red on a page that lets the browser paint too early, except /roots cut after a script that has painted
// the app's world: home's page wears that one, so it is green on the old page too — a control, it shows
// that the door by itself turns nothing red.
for (const [where, cut] of Object.entries(CUTS)) {
  for (const [path, world] of [
    ['/roots/lab', LAB_WORLD],
    [LAB_MAIN, LAB_WORLD],
    ['/roots', APP_WORLD],
  ]) {
    test(`5. ${path}, its HTML in two pieces (cut ${where}): no frame before its world is known`, async ({
      page,
    }) => {
      const door = await splitDoor(cut);
      try {
        // the door is another origin: what the phone keeps for the app (the config's storageState) goes with it
        await page.addInitScript((w) => {
          localStorage.setItem('theme', w);
          localStorage.setItem('bifrost-door', 'v2');
          localStorage.setItem('bifrost-first-turn', '1');
        }, APP_WORLD);
        await page.addInitScript(RECORDER);
        await page.goto(door.base + path, { waitUntil: 'commit' });
        await page.waitForTimeout(SPLIT_MS + 1500);
        // the page really came in two pieces, cut inside it
        expect(door.cuts).toHaveLength(1);
        expect(door.cuts[0].at).toBeGreaterThan(1000);
        expect(door.cuts[0].at).toBeLessThan(door.cuts[0].of - 1000);
        await expectFrames(page, path, world, `cut ${where}`, world === LAB_WORLD);
      } finally {
        door.close();
      }
    });
  }
}

/** The page is all there, its stylesheet is late: an inline script waits for the stylesheets before it,
 *  so "its tag is parsed" is not "it has run". A mark on the script itself let one frame go in home's
 *  world now and then (12-29: 1 load in 30). */
for (const [path, world] of [
  ['/roots/lab', LAB_WORLD],
  [LAB_MAIN, LAB_WORLD],
]) {
  test(`6. ${path}, its stylesheet late: no frame before its world is known`, async ({ page }) => {
    await paired(page);
    let held = 0;
    await page.route(/\/_next\/static\/.*\.css/, async (route) => {
      held++;
      await new Promise((ok) => setTimeout(ok, SPLIT_MS));
      await route.continue().catch(() => {});
    });
    await page.addInitScript(RECORDER);
    for (let i = 0; i < 6; i++) {
      await page.goto(path, { waitUntil: 'commit' });
      await page.waitForTimeout(SPLIT_MS + 1200);
      await expectFrames(page, path, world, `late stylesheet, load ${i + 1}`);
    }
    expect(held, 'the stylesheets really came late').toBeGreaterThan(0);
  });
}

/** the pid of the rig's home brain (started by the rig, i.e. by this run) */
function homeBrainPid(): number {
  const port = new URL(HOME).port;
  const out = execSync(`ss -ltnpH "sport = :${port}"`).toString();
  const m = out.match(/pid=(\d+)/);
  if (!m) throw new Error(`no listener on ${port}: ${out}`);
  return Number(m[1]);
}

test("4. the brain does not answer: the phone's last word paints from the first frame", async ({
  page,
}) => {
  // the phone has been here before
  await page.addInitScript(() => {
    if (sessionStorage.getItem('seeded')) return;
    sessionStorage.setItem('seeded', '1');
    localStorage.setItem('oz-root-worlds', JSON.stringify({ lab: 'terminus' }));
    localStorage.setItem('oz-session-roots', JSON.stringify({ 'main-lab': 'lab' }));
  });
  await page.addInitScript(RECORDER);
  const pid = homeBrainPid();
  process.kill(pid, 'SIGSTOP');
  try {
    for (const path of [LAB_MAIN, '/roots/lab']) {
      // start from a blank page. Coming straight from the page before, /roots/lab was sent 1.3 s after
      // the clock started, and 0-2 ms after it from a blank one. A blank page does not rule out every
      // such wait: one run from it also took 1.2 s before the request was sent
      await page.goto('about:blank');
      const t0 = Date.now();
      const resp = await page.goto(path, { waitUntil: 'commit' });
      expect(resp?.status()).toBe(200);
      // the page did not wait for the brain longer than its bound (lib/root-world.ts WAIT_MS)
      expect(Date.now() - t0, `${path} went out without the brain`).toBeLessThan(3000);
      const html = await resp!.text();
      expect(html, 'the page went out without the world').not.toContain('"world":"');
      expect(html).not.toContain('"world":null');
      await page.waitForTimeout(1500);
      await expectFrames(page, path, LAB_WORLD, `brain away, ${path}`);
    }
  } finally {
    process.kill(pid, 'SIGCONT');
  }
  await page.waitForTimeout(2000);
  await expectFrames(page, '/roots/lab', LAB_WORLD, 'brain back');
});

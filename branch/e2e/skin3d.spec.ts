import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type Page, expect, test } from '@playwright/test';

/** The 3D skin, end to end on this tree's brain + app (playwright.skin3d.config.ts):
 *  no pack → the app as without skins; a pack installed through the brain's file store → the poster
 *  first, then the 3D canvas fades in (SwiftShader), the [skin3d] diag line, the service worker keeps
 *  the files under their hashes; a broken model → the 2D loop; skin off → nothing again.
 *  The pack (SKIN3D_PACK) is private: the owner's art never enters this repo. */
const BRAIN = process.env.SKIN3D_BRAIN_URL || 'http://127.0.0.1:4271';
const PACK = process.env.SKIN3D_PACK || '';
/** a pack with drawn views (view-dependent texturing): the private repo's tools/testpack-vdt.mjs — a
 *  synthetic sphere whose front drawing is red and side drawing blue */
const VDT_PACK = process.env.SKIN3D_VDT_PACK || '';
/** a pack whose model has face cells (the private repo's tools/testpack-cells.mjs: a sphere with a
 *  2×2 cell atlas — neutral base, happy, angry, sad — one expression per cell) */
const CELLS_PACK = process.env.SKIN3D_CELLS_PACK || '';
/** a pack with face films (tools/testpack-films.mjs: the cell sphere, a red happy cell, and a green
 *  "happy" film + a grey "neutral" film) */
const FILMS_PACK = process.env.SKIN3D_FILMS_PACK || '';
/** a pack with parts (tools/testpack-parts.mjs: a body VRM, heads a/b, a dark "test" hair; defaults
 *  head a, no hair) */
const PARTS_PACK = process.env.SKIN3D_PARTS_PACK || '';
/** the parts pack's own description (its ids and defaults): the synthetic test pack, or a real one
 *  (tools/pack.mjs --part …), whose tests are generic (chips from its ids, pixel changes) */
type PartsSrc = {
  skin: string;
  parts: {
    head?: Record<string, string>;
    hair?: Record<string, string>;
    face?: Record<string, string | object>;
    defaults?: { head?: string | null; hair?: string | null; face?: string | null };
  };
};
const partsSrc: PartsSrc | null = PARTS_PACK
  ? JSON.parse(fs.readFileSync(PARTS_PACK, 'utf8'))
  : null;
const SYNTH_PARTS = partsSrc?.skin === 'vanta3d-parts-test';
const pack = (...a: string[]) =>
  execFileSync(
    process.execPath,
    ['--no-warnings', 'scripts/skin-pack.mjs', ...a, '--brain', BRAIN],
    { encoding: 'utf8' }
  );

test.describe.configure({ mode: 'serial' });

/** the slot's own word (canvas data-parts / data-films), then two of the page's frames so the player has
 *  drawn it: a machine under load gets there later, never wrongly */
const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wearing = async (page: Page, slot: string, id: string | null) => {
  await expect(page.getByTestId('skin3d-canvas')).toHaveAttribute(
    'data-parts',
    new RegExp(`(^|,)${slot}:${esc(id ?? '-')}(,|$)`),
    { timeout: 90_000 }
  );
  await frames(page);
};
const filmIn = async (page: Page, face: string) => {
  await expect(page.getByTestId('skin3d-canvas')).toHaveAttribute(
    'data-films',
    new RegExp(`(^|,)${esc(face)}(,|$)`),
    { timeout: 90_000 }
  );
  await frames(page);
};
const frames = (page: Page) =>
  page.evaluate(
    () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
  );

test('no skin pack: /api/skin is null and nothing is drawn', async ({ page, request }) => {
  pack('off');
  expect(await (await request.get('/api/skin')).json()).toEqual({ skin: null, parts: {} });
  await page.goto('/skin#chain=happy/work,confused/idle,angry/idle');
  await expect(page.getByTestId('skin-none')).toBeVisible();
  await expect(page.getByTestId('skin-slot')).toHaveCount(0);
  await expect(page.locator('canvas')).toHaveCount(0);
  // the composer still parsed the owner's chain (aliases: confused → curious, angry → frustrated)
  await expect(page.getByTestId('skin-steps')).toContainText('happy / working');
  await expect(page.getByTestId('skin-steps')).toContainText('confused / idle');
  await expect(page.getByTestId('skin-steps')).toContainText('angry / idle');
});

test('a pack installed: poster first, then the 3D fades in; diag line; SW cache; 2D loop on a broken model', async ({
  page,
  request,
}) => {
  test.skip(!PACK, 'SKIN3D_PACK not set (a private skin pack description)');
  const out = pack('install', PACK, '--over-budget');
  const manifest = /manifest ([a-f0-9]{64})/.exec(out)![1];
  const skin = (await (await request.get('/api/skin')).json()).skin;
  expect(skin.pack).toBe(manifest);
  const m = await (await request.get(`/api/file/${manifest}?mime=application/json`)).json();
  expect(m.format).toBe(1);

  // first visit: the manifest comes over the network, the poster paints, then the 3D
  await page.goto('/skin#chain=happy/work,confused/idle,angry/idle');
  const slot = page.getByTestId('skin-slot');
  await expect(page.getByTestId('skin-poster')).toBeVisible();
  await expect(slot).toHaveAttribute('data-skin', /loading|live/);
  await expect(slot).toHaveAttribute('data-skin', 'live', { timeout: 120_000 });
  await expect(page.getByTestId('skin3d-canvas')).toHaveCSS('opacity', '1');
  await page.screenshot({ path: test.info().outputPath('live.png') });

  // the [skin3d] line: hiding the page sends it (lib/diag.ts ring → /api/diag)
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const line = await page.evaluate(() => {
    const ring = JSON.parse(localStorage.getItem('oz-diag') || '[]') as {
      kind: string;
      msg: string;
    }[];
    return ring.filter((e) => e.kind === 'skin3d').map((e) => e.msg);
  });
  expect(line.join('\n')).toMatch(
    /hidden load_ms=\d+ first_paint_ms=\d+ fps_med=[\d.]+ fps_p5=[\d.]+ frames=\d+ gpu="[^"]+" tex_mb=[\d.]+/
  );
  test.info().annotations.push({ type: 'skin3d', description: line.join(' | ') });

  // second visit: the manifest is cached (no round trip before the poster) and the SW holds the files
  const warm = async () => {
    await page.goto('about:blank');
    await page.goto('/skin');
    await expect(page.getByTestId('skin-poster')).toBeVisible();
    return Number(await page.getByTestId('skin-stage').getAttribute('data-poster-ms'));
  };
  const tries = [await warm()];
  // the cache is under test, not the machine: a loaded machine may stall one paint, so the better of two visits
  if (tries[0] >= 300) tries.push(await warm());
  const ms = Math.min(...tries);
  test.info().annotations.push({ type: 'poster-ms (warm)', description: tries.join(', ') });
  expect(ms).toBeLessThan(300);
  await expect(slot).toHaveAttribute('data-skin', 'live', { timeout: 120_000 });
  const cached = await page.evaluate(async () =>
    (await (await caches.open('ygg-skin-v1')).keys()).map((r) => r.url)
  );
  expect(cached.some((u) => u.includes(m.model.hash))).toBe(true);
  expect(cached.some((u) => u.includes(m.posters.idle.hash))).toBe(true);

  // a model that is not a VRM: the slot shows the pack's 2D loop instead, never an error
  const dir = fs.mkdtempSync(path.join(os.homedir(), '.cache', 'skin3d-e2e-broken-'));
  try {
    const src = JSON.parse(fs.readFileSync(PACK, 'utf8'));
    const from = path.dirname(PACK);
    for (const f of [
      ...Object.values(src.posters),
      ...Object.values(src.fallback2d ?? {}),
    ] as string[])
      fs.copyFileSync(path.join(from, f), path.join(dir, f));
    fs.writeFileSync(path.join(dir, 'broken.vrm'), Buffer.from('not a vrm at all'));
    fs.writeFileSync(
      path.join(dir, 'pack.src.json'),
      // posters + 2D loops + a broken model only (a real pack's views, parts and films stay out)
      JSON.stringify({
        ...src,
        skin: 'broken-test',
        model: 'broken.vrm',
        clips: undefined,
        views: undefined,
        parts: undefined,
        face_films: undefined,
      })
    );
    pack('install', path.join(dir, 'pack.src.json'), '--over-budget');
    await page.goto('about:blank');
    await page.goto('/skin');
    await expect(slot).toHaveAttribute('data-skin', 'fallback', { timeout: 60_000 });
    await expect(page.getByTestId('skin-fallback')).toBeVisible();
    await expect(page.getByTestId('skin3d-canvas')).toHaveCount(0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // off again: nothing drawn — once the root says so (a slow machine read the installed stage before)
  pack('off');
  await expect
    .poll(async () => (await (await page.request.get('/api/skin')).json()).skin, {
      timeout: 30_000,
    })
    .toBeNull();
  await page.goto('about:blank');
  await page.goto('/skin');
  await expect(page.getByTestId('skin-none')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('skin-slot')).toHaveCount(0);
});

test('a pack with drawn views: the head wears the drawings (VDT), views_mb on the diag line, SW keeps them', async ({
  page,
}) => {
  test.skip(!VDT_PACK, 'SKIN3D_VDT_PACK not set (tools/testpack-vdt.mjs in the private repo)');
  const out = pack('install', VDT_PACK, '--over-budget');
  const manifest = /manifest ([a-f0-9]{64})/.exec(out)![1];
  const m = await (await page.request.get(`/api/file/${manifest}?mime=application/json`)).json();
  expect(m.views.atlas.mime).toBe('image/webp');
  await page.goto('/skin');
  const slot = page.getByTestId('skin-slot');
  await expect(slot).toHaveAttribute('data-skin', 'live', { timeout: 120_000 });
  await page.waitForTimeout(500);
  // the canvas centre: the sphere seen from the front wears the front drawing (red), not its grey
  const shot = (await page.getByTestId('skin3d-canvas').screenshot()).toString('base64');
  const rgb = await page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const g = c.getContext('2d')!;
    g.drawImage(img, 0, 0);
    return [...g.getImageData(img.width >> 1, img.height >> 1, 1, 1).data.slice(0, 3)];
  }, shot);
  test.info().annotations.push({ type: 'centre rgb', description: rgb.join(',') });
  // the sphere pack's front drawing is red; a real pack (SKIN3D_VDT_RGB=any) only has to load its views
  if (process.env.SKIN3D_VDT_RGB !== 'any') {
    expect(rgb[0]).toBeGreaterThan(200);
    expect(rgb[1]).toBeLessThan(40);
    expect(rgb[2]).toBeLessThan(60);
  }
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const line = await page.evaluate(() =>
    (JSON.parse(localStorage.getItem('oz-diag') || '[]') as { kind: string; msg: string }[])
      .filter((e) => e.kind === 'skin3d')
      .map((e) => e.msg)
      .join('\n')
  );
  test.info().annotations.push({ type: 'skin3d', description: line });
  expect(line).toMatch(/views_mb=[\d.]+/);
  expect(line).not.toMatch(/^views /m);
  const cached = await page.evaluate(async () =>
    (await (await caches.open('ygg-skin-v1')).keys()).map((r) => r.url)
  );
  expect(cached.some((u) => u.includes(m.views.atlas.hash))).toBe(true);
  expect(cached.some((u) => u.includes(m.views.bundle.hash))).toBe(true);
  pack('off');
});

test('face cells cross-fade: a chain face by name (sad) is half way at 125 ms, between the base face and sad', async ({
  page,
}) => {
  test.skip(
    !CELLS_PACK,
    'SKIN3D_CELLS_PACK not set (tools/testpack-cells.mjs in the private repo)'
  );
  pack('install', CELLS_PACK, '--over-budget');
  const centreAt = async (t: number) => {
    await page.goto('about:blank');
    await page.goto(`/skin?t=${t}#chain=sad/idle`);
    await expect(page.getByTestId('skin-slot')).toHaveAttribute('data-skin', 'live', {
      timeout: 120_000,
    });
    await page.waitForTimeout(400);
    const shot = (await page.getByTestId('skin3d-canvas').screenshot()).toString('base64');
    return page.evaluate(async (b64) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      const g = c.getContext('2d')!;
      g.drawImage(img, 0, 0);
      return [...g.getImageData(img.width >> 1, img.height >> 1, 1, 1).data.slice(0, 3)];
    }, shot);
  };
  const base = await centreAt(0);
  const mid = await centreAt(0.125);
  const sad = await centreAt(1);
  test.info().annotations.push({
    type: 'centre base / mid / sad',
    description: `${base} / ${mid} / ${sad}`,
  });
  expect(sad[1] - base[1]).toBeGreaterThan(20); // sad is the green cell
  for (let k = 0; k < 3; k++) {
    const lo = Math.min(base[k], sad[k]);
    const hi = Math.max(base[k], sad[k]);
    if (hi - lo > 20) {
      expect(mid[k]).toBeGreaterThan(lo + 5);
      expect(mid[k]).toBeLessThan(hi - 5);
    }
  }
  pack('off');
});

test('face films: the happy film loads when happy first shows and plays on the plate instead of the cell', async ({
  page,
}) => {
  test.skip(
    !FILMS_PACK,
    'SKIN3D_FILMS_PACK not set (tools/testpack-films.mjs in the private repo)'
  );
  const out = pack('install', FILMS_PACK, '--over-budget');
  const manifest = /manifest ([a-f0-9]{64})/.exec(out)![1];
  const m = await (await page.request.get(`/api/file/${manifest}?mime=application/json`)).json();
  const strips: string[] = [];
  page.on('request', (r) => {
    for (const [f, file] of Object.entries(m.face_films.strips as Record<string, { hash: string }>))
      if (r.url().includes(file.hash)) strips.push(f);
  });
  await page.goto('/skin#chain=happy/idle@60s');
  await expect(page.getByTestId('skin-slot')).toHaveAttribute('data-skin', 'live', {
    timeout: 120_000,
  });
  const centre = async () => {
    const shot = (await page.getByTestId('skin3d-canvas').screenshot()).toString('base64');
    return page.evaluate(async (b64) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      const g = c.getContext('2d')!;
      g.drawImage(img, 0, 0);
      return [...g.getImageData(img.width >> 1, img.height >> 1, 1, 1).data.slice(0, 3)];
    }, shot);
  };
  // the strip is fetched when happy first shows (no screenshots while waiting: a capture stalls the
  // software renderer's loop and its frame-rate watchdog would fall back to the 2D)
  await expect.poll(() => strips.includes('happy'), { timeout: 30_000 }).toBe(true);
  await filmIn(page, 'happy');
  await page.waitForTimeout(1500);
  // the film's frames are green; the happy cell is red
  const rgb = await centre();
  expect(rgb[1]).toBeGreaterThan(120);
  test.info().annotations.push({ type: 'centre rgb', description: rgb.join(',') });
  expect(rgb[0]).toBeLessThan(80);
  expect(strips).toContain('happy');
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const line = await page.evaluate(() =>
    (JSON.parse(localStorage.getItem('oz-diag') || '[]') as { kind: string; msg: string }[])
      .filter((e) => e.kind === 'skin3d')
      .map((e) => e.msg)
      .join('\n')
  );
  test.info().annotations.push({ type: 'skin3d', description: line });
  expect(line).toMatch(/films_mb=[\d.]+/);
  const cached = await page.evaluate(async () =>
    (await (await caches.open('ygg-skin-v1')).keys()).map((r) => r.url)
  );
  expect(cached.some((u) => u.includes(m.face_films.strips.happy.hash))).toBe(true);
  pack('off');
});

test("parts: the composer offers the pack's parts, a tap swaps the hair live and saves the pick on the root", async ({
  page,
  request,
}) => {
  test.skip(
    !PARTS_PACK,
    'SKIN3D_PARTS_PACK not set (tools/testpack-parts.mjs in the private repo)'
  );
  pack('install', PARTS_PACK, '--over-budget');
  // a real pack runs at a few fps on SwiftShader: hold the frame-rate watchdog off (it would fall to 2D)
  await page.addInitScript(() => localStorage.setItem('skin3d.e2e.noWatchdog', '1'));
  await request.put('/api/skin/parts', { data: {} });
  expect((await (await request.get('/api/skin')).json()).parts).toEqual({});
  // canvas snapshots (kept here: a reload clears the page); a diff counts pixels moved > 40 levels
  const shots: Record<string, string> = {};
  const snap = async (name: string) => {
    shots[name] = (await page.getByTestId('skin3d-canvas').screenshot()).toString('base64');
    // SKIN3D_DUMP=<dir>: keep the snapshots as files (debugging a diff)
    if (process.env.SKIN3D_DUMP) {
      fs.writeFileSync(
        `${process.env.SKIN3D_DUMP}/${name}.png`,
        Buffer.from(shots[name], 'base64')
      );
      const box = await page.getByTestId('skin3d-canvas').evaluate((c: HTMLCanvasElement) => {
        const r = c.getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.width, h: r.height, bw: c.width, bh: c.height };
      });
      fs.appendFileSync(`${process.env.SKIN3D_DUMP}/boxes.txt`, `${name} ${JSON.stringify(box)}\n`);
    }
  };
  const diff = (a: string, b: string) =>
    page.evaluate(
      async ([x, y]) => {
        const px = async (b64: string) => {
          const img = new Image();
          img.src = `data:image/png;base64,${b64}`;
          await img.decode();
          const c = document.createElement('canvas');
          c.width = img.width;
          c.height = img.height;
          const g = c.getContext('2d')!;
          g.drawImage(img, 0, 0);
          return g.getImageData(0, 0, img.width, img.height).data;
        };
        const A = await px(x);
        const B = await px(y);
        let n = 0;
        for (let i = 0; i < Math.min(A.length, B.length); i += 4)
          if (
            Math.max(
              Math.abs(A[i] - B[i]),
              Math.abs(A[i + 1] - B[i + 1]),
              Math.abs(A[i + 2] - B[i + 2])
            ) > 40
          )
            n++;
        return n;
      },
      [shots[a], shots[b]] as const
    );
  const STILL = '/skin?t=1#chain=calm/idle@60s';
  await page.goto(STILL);
  const slot = page.getByTestId('skin-slot');
  await expect(slot).toHaveAttribute('data-skin', 'live', { timeout: 120_000 });
  const P = partsSrc!.parts;
  const hairIds = Object.keys(P.hair ?? {});
  const headIds = Object.keys(P.head ?? {});
  const defHead = P.defaults?.head ?? null;
  const defFace = P.defaults?.face ?? null;
  // the tap: a hair when the pack wears none by default, else none
  const tapHair = P.defaults?.hair ? null : hairIds[0];
  await expect(page.getByTestId('skin-part-hair').getByRole('button')).toHaveText([
    'none',
    ...hairIds,
  ]);
  await expect(page.getByTestId('skin-part-head').getByRole('button')).toHaveText(headIds);
  await wearing(page, 'hair', P.defaults?.hair ?? null);
  await page.waitForTimeout(500);
  await snap('a0');
  await page.waitForTimeout(500);
  await snap('a1');
  // a tap: the hair goes on without a reload, and the pick is saved on the root
  const saved = page.waitForResponse(
    (r) => r.url().includes('/api/skin/parts') && r.request().method() === 'PUT'
  );
  await page
    .getByTestId('skin-part-hair')
    .getByRole('button', { name: tapHair ?? 'none', exact: true })
    .click();
  expect((await saved).ok()).toBe(true);
  // the click scrolled the chip into view: back to the top, so the canvas sits where a reload puts it
  // (a few CSS px at a 2.625 device ratio shift its screenshot by a device pixel)
  await page.evaluate(() => window.scrollTo(0, 0));
  await wearing(page, 'hair', tapHair);
  await page.waitForTimeout(1500);
  await snap('hair');
  const still = await diff('a0', 'a1');
  const changed = await diff('a0', 'hair');
  test
    .info()
    .annotations.push({ type: 'changed px', description: `still ${still}, hair on ${changed}` });
  if (SYNTH_PARTS) {
    expect(still).toBeLessThan(20);
    expect(changed).toBeGreaterThan(150);
  } else {
    // a real pack moves (its idle loop): the swap must stand well above that motion
    expect(changed).toBeGreaterThan(Math.max(150, 4 * still));
  }
  expect((await (await request.get('/api/skin')).json()).parts).toEqual({
    head: defHead,
    hair: tapHair,
    face: defFace,
  });
  // a reload wears the saved pick (the same picture); the diag line names the parts
  await page.goto('about:blank');
  await page.goto(STILL);
  await expect(slot).toHaveAttribute('data-skin', 'live', { timeout: 120_000 });
  await wearing(page, 'hair', tapHair);
  await page.waitForTimeout(1500);
  await snap('reloaded');
  const reloaded = await diff('hair', 'reloaded');
  test.info().annotations.push({ type: 'reload px', description: `${reloaded}` });
  // the same picture (a real pack's idle loop moves on: there the saved pick and the diag line say it)
  if (SYNTH_PARTS) expect(reloaded).toBeLessThan(30);
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const line = await page.evaluate(() =>
    (JSON.parse(localStorage.getItem('oz-diag') || '[]') as { kind: string; msg: string }[])
      .filter((e) => e.kind === 'skin3d')
      .map((e) => e.msg)
      .join('\n')
  );
  test.info().annotations.push({ type: 'skin3d', description: line });
  expect(line).toContain(
    `parts=head:${defHead ?? '-'},hair:${tapHair ?? '-'},face:${defFace ?? '-'}`
  );
  await request.put('/api/skin/parts', { data: {} });
  pack('off');
});

test('a rigged face part (plan rev 3): picked on the root, its own expressions take the [mood] tags; plate goes back; its extras load lazily', async ({
  page,
  request,
}) => {
  test.skip(
    !PARTS_PACK,
    'SKIN3D_PARTS_PACK not set (tools/testpack-parts.mjs in the private repo)'
  );
  const P = partsSrc!.parts;
  const faceIds = Object.keys(P.face ?? {});
  // the rigged face: a part file (a films face is {bundle, strips})
  const rigId = faceIds.find((id) => typeof P.face![id] === 'string')!;
  test.skip(!rigId, 'the parts pack has no rigged face');
  pack('install', PARTS_PACK, '--over-budget');
  // five page loads: on a loaded machine each can take a minute
  test.setTimeout(420_000);
  await page.addInitScript(() => localStorage.setItem('skin3d.e2e.noWatchdog', '1'));
  /** a shot of the slot on a fixed clock, once it wears `face` (the rig's id, or null: the head's plate) */
  const grab = async (chain: string, face: string | null, waitFor?: string, film?: string) => {
    await page.goto('about:blank');
    const seen: string[] = [];
    const onReq = (r: { url(): string }) => {
      if (waitFor && r.url().includes(waitFor)) seen.push('asked');
    };
    const onFail = (r: { url(): string; failure(): { errorText: string } | null }) => {
      if (waitFor && r.url().includes(waitFor)) seen.push(`failed ${r.failure()?.errorText}`);
    };
    page.on('request', onReq);
    page.on('requestfailed', onFail);
    const got = waitFor
      ? // the wait starts before the page: it covers going live too
        page
          .waitForResponse((r) => r.url().includes(waitFor), { timeout: 150_000 })
          .then(() => 'ok')
          .catch(() => 'none')
      : null;
    await page.goto(`/skin?t=1#chain=${chain}`);
    await expect(page.getByTestId('skin-slot')).toHaveAttribute('data-skin', 'live', {
      timeout: 120_000,
    });
    await wearing(page, 'face', face);
    if (got && (await got) !== 'ok') {
      // say what the slot was doing instead of a bare timeout
      const state = await page.evaluate(() => {
        const c = document.querySelector('[data-testid=skin3d-canvas]');
        return {
          skin: document.querySelector('[data-testid=skin-slot]')?.getAttribute('data-skin'),
          parts: c?.getAttribute('data-parts'),
          films: c?.getAttribute('data-films'),
          diag: (JSON.parse(localStorage.getItem('oz-diag') || '[]') as { msg: string }[])
            .slice(-6)
            .map((e) => e.msg),
        };
      });
      throw new Error(
        `no answer for ${waitFor} (${seen.join(', ') || 'never asked'}): ${JSON.stringify(state)}`
      );
    }
    page.off('request', onReq);
    page.off('requestfailed', onFail);
    if (film) await filmIn(page, film);
    await page.waitForTimeout(1200);
    return (await page.getByTestId('skin3d-canvas').screenshot()).toString('base64');
  };
  /** per shot: [pixels like the synthetic rig's yellow happy cell, its cream base, its cyan extra] */
  const colours = (b64: string) =>
    page.evaluate(async (x) => {
      const img = new Image();
      img.src = `data:image/png;base64,${x}`;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      const g = c.getContext('2d')!;
      g.drawImage(img, 0, 0);
      const d = g.getImageData(0, 0, img.width, img.height).data;
      let yellow = 0;
      let cream = 0;
      let cyan = 0;
      for (let i = 0; i < d.length; i += 4) {
        if (d[i] > 170 && d[i + 1] > 150 && d[i + 2] < 90) yellow++;
        if (d[i] > 170 && d[i + 1] > 150 && d[i + 2] > 120 && d[i] > d[i + 2] + 25) cream++;
        if (d[i] < 80 && d[i + 1] > 170 && d[i + 2] > 190) cyan++;
      }
      return { yellow, cream, cyan };
    }, b64);
  /** pixels moved > 40 levels between two shots */
  const moved = (a: string, b: string) =>
    page.evaluate(
      async ([x, y]) => {
        const px = async (b64: string) => {
          const img = new Image();
          img.src = `data:image/png;base64,${b64}`;
          await img.decode();
          const c = document.createElement('canvas');
          c.width = img.width;
          c.height = img.height;
          const g = c.getContext('2d')!;
          g.drawImage(img, 0, 0);
          return g.getImageData(0, 0, img.width, img.height).data;
        };
        const A = await px(x);
        const B = await px(y);
        let n = 0;
        for (let i = 0; i < Math.min(A.length, B.length); i += 4)
          if (
            Math.max(
              Math.abs(A[i] - B[i]),
              Math.abs(A[i + 1] - B[i + 1]),
              Math.abs(A[i + 2] - B[i + 2])
            ) > 40
          )
            n++;
        return n;
      },
      [a, b] as const
    );
  await request.put('/api/skin/parts', { data: { face: rigId } });
  await page.goto('/skin');
  await expect(page.getByTestId('skin-part-face').getByRole('button')).toHaveText([
    'plate',
    ...faceIds,
  ]);
  const calm = await grab('calm/idle', rigId);
  const happy = await grab('happy/idle', rigId);
  await request.put('/api/skin/parts', { data: { face: null } });
  const plate = await grab('happy/idle', null);
  const tagMoved = await moved(calm, happy);
  const plateMoved = await moved(happy, plate);
  test.info().annotations.push({
    type: 'face',
    description: `${rigId}: calm → happy moves ${tagMoved} px; rig → plate (happy) ${plateMoved} px`,
  });
  if (SYNTH_PARTS) {
    // the synthetic rig: base cream (235,215,190), its happy cell yellow (240,215,30)
    const [c, h, pl] = [await colours(calm), await colours(happy), await colours(plate)];
    expect(c.cream).toBeGreaterThan(300);
    expect(c.yellow).toBeLessThan(20);
    expect(h.yellow).toBeGreaterThan(300); // [happy] → the rig's own happy expression (its cell)
    expect(pl.yellow).toBeLessThan(20); // face null: the head's own plate, no rig
  } else {
    expect(tagMoved).toBeGreaterThan(20); // [happy] changes the face
    expect(plateMoved).toBeGreaterThan(20); // the plate is another face
  }
  // the rig's lazy extras (<face file>.extras.json): an extra face's strip is fetched only when that face
  // first shows; calm never fetches it
  const faceFile = path.join(path.dirname(PARTS_PACK), P.face![rigId] as string);
  const exFile = faceFile.replace(/\.(vrm|glb)$/i, '.extras.json');
  if (!fs.existsSync(exFile))
    return void test.info().annotations.push({ type: 'extras', description: 'none' });
  const ex = JSON.parse(fs.readFileSync(exFile, 'utf8')) as {
    films: Record<string, { strip: string }>;
  };
  const extra = 'greed' in ex.films ? 'greed' : Object.keys(ex.films)[0];
  const strip = crypto
    .createHash('sha256')
    .update(fs.readFileSync(path.join(path.dirname(exFile), ex.films[extra].strip)))
    .digest('hex');
  await request.put('/api/skin/parts', { data: { face: rigId } });
  const asked: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes(strip)) asked.push(r.url());
  });
  const calm2 = await grab('calm/idle', rigId);
  const calmAsked = asked.length;
  const shown = await grab(`${extra}/idle`, rigId, strip, extra);
  const extraMoved = await moved(calm2, shown);
  test.info().annotations.push({
    type: 'extras',
    description: `${extra}: strip asked ${calmAsked} under calm, ${asked.length} once it shows; calm → ${extra} moves ${extraMoved} px`,
  });
  expect(calmAsked).toBe(0);
  expect(asked.length).toBeGreaterThan(0);
  if (SYNTH_PARTS) expect((await colours(shown)).cyan).toBeGreaterThan(300);
  else expect(extraMoved).toBeGreaterThan(20);
  await request.put('/api/skin/parts', { data: {} });
  pack('off');
});

test('a session in text mode is untouched even with a pack installed: no slot, no skin request', async ({
  page,
}) => {
  test.skip(!PACK, 'SKIN3D_PACK not set (a private skin pack description)');
  pack('install', PACK, '--over-budget');
  const skinCalls: string[] = [];
  page.on('request', (r) => {
    if (/\/api\/skin|cache=skin/.test(r.url())) skinCalls.push(r.url());
  });
  const r = await page.request.post('/api/session', {
    data: { name: `e2e-skin3d-${Date.now().toString(36)}` },
  });
  expect(r.ok(), await r.text()).toBeTruthy();
  const s = (await r.json()) as { id: string; title: string };
  try {
    await page.goto(`/session/${encodeURIComponent(s.title)}?id=${s.id}`);
    await expect(page.getByRole('textbox', { name: 'message' })).toBeVisible();
    await page.waitForTimeout(1500);
    await expect(page.getByTestId('skin-slot')).toHaveCount(0);
    expect(skinCalls, 'the skin loads only on the hands-free screen').toEqual([]);
  } finally {
    await page.request.delete(`/api/session/${s.id}`).catch(() => {});
    pack('off');
  }
});

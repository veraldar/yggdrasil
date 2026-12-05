import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';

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
const pack = (...a: string[]) =>
  execFileSync(
    process.execPath,
    ['--no-warnings', 'scripts/skin-pack.mjs', ...a, '--brain', BRAIN],
    { encoding: 'utf8' }
  );

test.describe.configure({ mode: 'serial' });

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
  await page.goto('about:blank');
  await page.goto('/skin');
  await expect(page.getByTestId('skin-poster')).toBeVisible();
  const ms = Number(await page.getByTestId('skin-stage').getAttribute('data-poster-ms'));
  test.info().annotations.push({ type: 'poster-ms (warm)', description: String(ms) });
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
      JSON.stringify({ ...src, skin: 'broken-test', model: 'broken.vrm', clips: undefined })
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

  // off again: nothing drawn
  pack('off');
  await page.goto('about:blank');
  await page.goto('/skin');
  await expect(page.getByTestId('skin-none')).toBeVisible();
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
  await page.goto('/skin');
  const slot = page.getByTestId('skin-slot');
  await expect(slot).toHaveAttribute('data-skin', 'live', { timeout: 120_000 });
  await expect(page.getByTestId('skin-part-hair').getByRole('button')).toHaveText(['none', 'test']);
  await expect(page.getByTestId('skin-part-head').getByRole('button')).toHaveText(['a', 'b']);
  await page.waitForTimeout(500);
  await snap('a0');
  await page.waitForTimeout(500);
  await snap('a1');
  // a tap: the hair goes on without a reload, and the pick is saved on the root
  const saved = page.waitForResponse(
    (r) => r.url().includes('/api/skin/parts') && r.request().method() === 'PUT'
  );
  await page.getByTestId('skin-part-hair').getByRole('button', { name: 'test' }).click();
  expect((await saved).ok()).toBe(true);
  // the click scrolled the chip into view: back to the top, so the canvas sits where a reload puts it
  // (a few CSS px at a 2.625 device ratio shift its screenshot by a device pixel)
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(1500);
  await snap('hair');
  const still = await diff('a0', 'a1');
  const changed = await diff('a0', 'hair');
  test
    .info()
    .annotations.push({ type: 'changed px', description: `still ${still}, hair on ${changed}` });
  expect(still).toBeLessThan(20);
  expect(changed).toBeGreaterThan(150);
  expect((await (await request.get('/api/skin')).json()).parts).toEqual({
    head: 'a',
    hair: 'test',
    face: null,
  });
  // a reload wears the saved pick (the same picture); the diag line names the parts
  await page.goto('about:blank');
  await page.goto('/skin');
  await expect(slot).toHaveAttribute('data-skin', 'live', { timeout: 120_000 });
  await page.waitForTimeout(1500);
  await snap('reloaded');
  const reloaded = await diff('hair', 'reloaded');
  test.info().annotations.push({ type: 'reload px', description: `${reloaded}` });
  expect(reloaded).toBeLessThan(30);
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
  expect(line).toContain('parts=head:a,hair:test,face:-');
  await request.put('/api/skin/parts', { data: {} });
  pack('off');
});

test('a rigged face part (plan rev 3): picked on the root, its own expressions take the [mood] tags; plate goes back', async ({
  page,
  request,
}) => {
  test.skip(
    !PARTS_PACK,
    'SKIN3D_PARTS_PACK not set (tools/testpack-parts.mjs in the private repo)'
  );
  pack('install', PARTS_PACK, '--over-budget');
  // the rig's face quad: base cream (235,215,190), its happy cell yellow (240,215,30); counted on the canvas
  const count = async (chain: string, t: number) => {
    await page.goto('about:blank');
    await page.goto(`/skin?t=${t}#chain=${chain}`);
    await expect(page.getByTestId('skin-slot')).toHaveAttribute('data-skin', 'live', {
      timeout: 120_000,
    });
    await page.waitForTimeout(600);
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
      const d = g.getImageData(0, 0, img.width, img.height).data;
      let yellow = 0;
      let cream = 0;
      for (let i = 0; i < d.length; i += 4) {
        if (d[i] > 170 && d[i + 1] > 150 && d[i + 2] < 90) yellow++;
        if (d[i] > 170 && d[i + 1] > 150 && d[i + 2] > 120 && d[i] > d[i + 2] + 25) cream++;
      }
      return { yellow, cream };
    }, shot);
  };
  await request.put('/api/skin/parts', { data: { face: 'rig' } });
  await page.goto('/skin');
  await expect(page.getByTestId('skin-part-face').getByRole('button')).toHaveText(['plate', 'rig']);
  const calm = await count('calm/idle', 1);
  const happy = await count('happy/idle', 1);
  await request.put('/api/skin/parts', { data: { face: null } });
  const plate = await count('happy/idle', 1);
  test.info().annotations.push({
    type: 'yellow / cream px',
    description: `rig calm ${JSON.stringify(calm)}, rig happy ${JSON.stringify(happy)}, plate happy ${JSON.stringify(plate)}`,
  });
  expect(calm.cream).toBeGreaterThan(300); // the rig's base cell
  expect(calm.yellow).toBeLessThan(20);
  expect(happy.yellow).toBeGreaterThan(300); // [happy] → the rig's own happy expression (its cell)
  expect(plate.yellow).toBeLessThan(20); // face null: the head's own plate, no rig
  // the rig's lazy extras (face.rig.extras.json): greed's strip is fetched only when greed first shows,
  // then paints the rig cyan (20,210,230); calm never fetches it
  await request.put('/api/skin/parts', { data: { face: 'rig' } });
  const strip = crypto
    .createHash('sha256')
    .update(fs.readFileSync(path.join(path.dirname(PARTS_PACK), 'face.rig.extras.greed.webp')))
    .digest('hex');
  const asked: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes(strip)) asked.push(r.url());
  });
  const cyan = async (chain: string, strip_?: string) => {
    await page.goto('about:blank');
    // the lazy strip: wait for it to arrive (a fixed wait lost the race on a loaded machine)
    const got = strip_
      ? page.waitForResponse((r) => r.url().includes(strip_), { timeout: 60_000 })
      : null;
    await page.goto(`/skin?t=1#chain=${chain}`);
    await expect(page.getByTestId('skin-slot')).toHaveAttribute('data-skin', 'live', {
      timeout: 120_000,
    });
    if (got) await got;
    await page.waitForTimeout(1200);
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
      const d = g.getImageData(0, 0, img.width, img.height).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] < 80 && d[i + 1] > 170 && d[i + 2] > 190) n++;
      return n;
    }, shot);
  };
  const calmCyan = await cyan('calm/idle');
  const calmAsked = asked.length;
  const greedCyan = await cyan('greed/idle', strip);
  test.info().annotations.push({
    type: 'extras',
    description: `calm: cyan ${calmCyan}, strip asked ${calmAsked}; greed: cyan ${greedCyan}, strip asked ${asked.length}`,
  });
  expect(calmAsked).toBe(0);
  expect(calmCyan).toBeLessThan(20);
  expect(asked.length).toBeGreaterThan(0);
  expect(greedCyan).toBeGreaterThan(300);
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

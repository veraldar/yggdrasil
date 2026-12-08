import { mkdir, unlink, writeFile } from 'fs/promises';
import path from 'path';
import { expect, test } from '@playwright/test';
import { OC } from './brain';

/** 12-08 12:13 (owner's phone, MAIN): "voice connect failed: no voice token (429 — rate limited)".
 *  The chat put a live frame on every html artifact link of the last 60 messages AT ONCE — 23 frames,
 *  nine of vanta-3d-hunyuan.html, a page that names 150 pictures — and every frame pulled every
 *  picture: ~1,400 artifact reads in seconds spent the device's request budget (lib/gate.ts), so the
 *  voice token, the speech, the transcript and the diag answered 429 for a minute.
 *  Now a chat frame loads only near the screen, 4 at a time (lib/use-queued-mount.ts, the gallery's
 *  rule). This spec opens a chat of 12 replies that each link one page naming 40 pictures, at the
 *  phone's 360×780, and counts the picture reads: the old chat made all 480; the screen holds ~2. */
test.use({
  viewport: { width: 360, height: 780 },
  deviceScaleFactor: 3,
  isMobile: true,
  hasTouch: true,
});

const DIR = process.env.E2E_ARTIFACTS_DIR || path.join(process.cwd(), '..', 'artifacts');
const REPLIES = 12;
const PICTURES = 40;
const made: string[] = [];
const madeSessions: string[] = [];

test.afterAll(async () => {
  for (const f of made) await unlink(path.join(DIR, f)).catch(() => {});
  for (const sid of madeSessions) {
    await fetch(`${OC}/session/${sid}`, { method: 'DELETE' }).catch(() => {});
  }
});

test('a chat full of heavy html links loads only the frames near the screen (12-08 voice token 429)', async ({
  page,
}) => {
  const tag = `flood-${Date.now().toString(36)}`;
  await mkdir(DIR, { recursive: true });
  const pic = (n: number) => `${tag}-p${n}.svg`;
  for (let n = 0; n < PICTURES; n++) {
    made.push(pic(n));
    await writeFile(
      path.join(DIR, pic(n)),
      `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><text y="15">${n}</text></svg>`
    );
  }
  const page1 = `${tag}.html`;
  made.push(page1);
  await writeFile(
    path.join(DIR, page1),
    `<!doctype html><meta charset="utf-8"><h1 id="flood">${tag}</h1>` +
      Array.from(
        { length: PICTURES },
        (_, n) => `<img src="${pic(n)}" width="40" height="20">`
      ).join('')
  );

  const created = await fetch(`${OC}/session`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: tag }),
  });
  expect(created.ok).toBe(true);
  const { id } = (await created.json()) as { id: string };
  madeSessions.push(id);
  for (let i = 0; i < REPLIES; i++) {
    const r = await fetch(`${OC}/session/${id}/message`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        parts: [{ type: 'text', text: `reply with exactly: page ${i}: /api/artifact/${page1}` }],
      }),
    });
    expect(r.ok).toBe(true);
  }

  const pictureReads: string[] = [];
  const pageReads: string[] = [];
  page.on('request', (r) => {
    const u = new URL(r.url()).pathname;
    if (u.startsWith(`/api/artifact/${tag}-p`)) pictureReads.push(u);
    else if (u === `/api/artifact/${page1}`) pageReads.push(u);
  });

  await page.goto(`/session/${tag}?id=${id}`);
  const previews = page.locator('[data-testid="artifact-preview"][data-artifact-kind="html"]');
  await expect(previews).toHaveCount(REPLIES);
  // the chat sits at its newest reply: that frame loads, with its pictures
  await expect(previews.last().locator('iframe')).toHaveAttribute('src', `/api/artifact/${page1}`);
  await expect
    .poll(() => pictureReads.length, { message: 'the visible frame pulls its pictures' })
    .toBeGreaterThanOrEqual(PICTURES);
  await page.waitForTimeout(2_500); // let anything else that wants to load, load

  const frames = await page.locator('[data-testid="artifact-preview"] iframe').count();
  console.log(
    `frames ${frames}/${REPLIES}, page reads ${pageReads.length}, picture reads ${pictureReads.length}/${REPLIES * PICTURES}`
  );
  expect(frames, 'only the frames near the screen load').toBeLessThanOrEqual(4);
  expect(pictureReads.length, 'picture reads stay with those frames').toBeLessThanOrEqual(
    4 * PICTURES
  );

  // a frame scrolled to still loads: the oldest reply's preview, at the top of the chat
  await previews.first().scrollIntoViewIfNeeded();
  await expect(previews.first().locator('iframe')).toHaveAttribute('src', `/api/artifact/${page1}`);
  await expect(previews.first().frameLocator('iframe').locator('#flood')).toHaveText(tag);
});

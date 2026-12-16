import { deflateSync } from 'zlib';
import { type Page, devices, expect, test } from '@playwright/test';

/** Owner 12-16: "when I paste an image it should show in the message where the image was pasted,
 *  where the cursor was, so the agent knows where the image was referenced." A pasted picture
 *  leaves `[image N]` in the draft at the caret; the sent message carries that text unchanged and
 *  its bubble shows each picture where its marker stands; removing a chip takes its marker.
 *  Hermetic: every API call is mocked. SHOTS=<dir> keeps pictures.
 *  Run: npx playwright test -c playwright.paste-marker.config.ts */
test.use({ ...devices['Pixel 7'] });

const SHOTS = process.env.SHOTS || '';
const json = (body: unknown) => ({
  status: 200,
  contentType: 'application/json',
  body: JSON.stringify(body),
});

/** a solid-colour 96x72 PNG (no libraries: zlib + crc) */
function png(r: number, g: number, b: number): Buffer {
  const crcT = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const x of buf) c = crcT[(c ^ x) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (t: string, d: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(d.length);
    const td = Buffer.concat([Buffer.from(t), d]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const W = 96;
  const H = 72;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0);
  ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array(W).fill([r, g, b]).flat())]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.concat(Array(H).fill(row)))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const COLOURS = [png(220, 70, 60), png(60, 140, 220), png(70, 190, 110)];
const HASHES = ['a', 'b', 'c'].map((c) => c.repeat(64));

/** paste one picture into the composer, caret at `caret` (null = leave the caret where it is) */
async function pasteImage(page: Page, n: number, caret: number | null) {
  const b64 = COLOURS[n].toString('base64');
  await page.getByLabel('message').evaluate(
    (el, a) => {
      const ta = el as HTMLTextAreaElement;
      ta.focus();
      if (a.caret !== null) ta.setSelectionRange(a.caret, a.caret);
      const bin = atob(a.b64);
      const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
      const dt = new DataTransfer();
      dt.items.add(new File([bytes], `shot${a.n}.png`, { type: 'image/png' }));
      ta.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })
      );
    },
    { b64, n, caret }
  );
}

test('paste leaves [image N] at the caret; the bubble shows the picture there', async ({ page }) => {
  const T0 = Date.now();
  const sent: { text: string; refs: { hash: string; mime: string }[] }[] = [];
  const uploads: string[] = [];
  let transcript: unknown[] = [];
  const msgsRoute = (r: import('@playwright/test').Route) => {
    if (r.request().method() === 'POST') {
      const body = JSON.parse(r.request().postData() || '{}');
      sent.push(body);
      const imgs = body.refs.map((x: { hash: string }) => `/api/file/${x.hash}?mime=image%2Fjpeg`);
      transcript = [
        { id: 'msg_u1', role: 'user', text: body.text, images: imgs, time: T0 + 1000 },
        {
          id: 'msg_a1',
          role: 'assistant',
          text: 'I see both.',
          images: [],
          time: T0 + 2000,
          done: true,
        },
      ];
      return r.fulfill(json({ ok: true }));
    }
    return r.fulfill({
      headers: {
        'X-Run-State': transcript.length ? `msg_a1|${T0 + 2000}|assistant` : 'none|0|',
        'X-Run-Live': '0',
        'X-Run-Live-Since': '0',
        'X-Run-Ended': String(T0 + 2000),
        'Cache-Control': 'no-store',
      },
      contentType: 'application/json',
      body: JSON.stringify(transcript),
    });
  };
  await page.context().route('**/api/**', (r) => r.fulfill(json({})));
  await page.context().route('**/api/file/upload', (r) => {
    const i = uploads.length;
    uploads.push('x');
    return r.fulfill(
      json({
        upload: `u${i}`,
        file: { hash: HASHES[i], name: `shot${i}.jpg`, mime: 'image/jpeg', size: 1 },
      })
    );
  });
  await page.context().route(/\/api\/file\/[a-f0-9]{64}/, (r) => {
    const h = r.request().url().match(/file\/([a-f0-9])/)![1];
    return r.fulfill({ contentType: 'image/png', body: COLOURS['abc'.indexOf(h)] });
  });
  await page.context().route('**/api/session/*/messages*', msgsRoute);
  await page
    .context()
    .route('**/api/session/worker', (r) => r.fulfill(json({ id: 'ses_w', title: 'worker' })));
  await page.goto('/session/worker?id=ses_w');

  const box = page.getByLabel('message');
  await box.fill('compare this with that please');
  // 1. the caret is after "compare" → the marker lands there
  await pasteImage(page, 0, 'compare'.length);
  await expect(box).toHaveValue('compare [image 1] this with that please');
  // the caret sits just after the marker, so the next word goes on from there
  expect(await box.evaluate((e) => (e as HTMLTextAreaElement).selectionStart)).toBe(
    'compare [image 1]'.length
  );
  // 2. a second picture at the end
  await pasteImage(page, 1, 'compare [image 1] this with that please'.length);
  await expect(box).toHaveValue('compare [image 1] this with that please [image 2]');
  await expect(page.getByTestId('attachment')).toHaveCount(2);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/paste-marker-composer.png` });

  // 3. removing the first chip takes its marker; the second is image 1 now
  await page.getByLabel(/remove shot0/).click();
  await expect(box).toHaveValue('compare this with that please [image 1]');
  // put it back (a third picture, mid-text): numbering goes on from the chips that are left
  await pasteImage(page, 2, 'compare this'.length);
  await expect(box).toHaveValue('compare this [image 2] with that please [image 1]');
  await expect(page.getByTestId('attachment')).toHaveCount(2);
  await expect(page.locator('[data-testid="attachment"][data-state="ready"]')).toHaveCount(2);

  // 4. sent: the text goes through unchanged, the files ride as refs in chip order
  await box.press('Enter');
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0].text).toBe('compare this [image 2] with that please [image 1]');
  expect(sent[0].refs.map((r) => r.hash)).toEqual([HASHES[1], HASHES[2]]);

  // 5. the bubble: each picture stands where its marker was; none again at the end
  const mine = page.locator('[data-mid="msg_u1"]');
  const inline = mine.getByTestId('msg-inline-img');
  await expect(inline).toHaveCount(2);
  await expect(inline.nth(0).locator('img')).toHaveAttribute('src', new RegExp(HASHES[2])); // image 2 first
  await expect(inline.nth(1).locator('img')).toHaveAttribute('src', new RegExp(HASHES[1]));
  await expect(mine.locator('img')).toHaveCount(2);
  await expect(mine).toContainText('compare this');
  await expect(mine).not.toContainText('[image');
  // inline = in the text line: the first picture sits between "this" and "with"
  const order = await mine.evaluate((el) => {
    const t = el.textContent || '';
    return [t.indexOf('compare this'), t.indexOf('with that please')];
  });
  expect(order[0]).toBeLessThan(order[1]);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/paste-marker-bubble.png` });
});

test('a message with no markers keeps the pictures at the end (old display)', async ({ page }) => {
  const T0 = Date.now() - 60_000;
  await page.context().route('**/api/**', (r) => r.fulfill(json({})));
  await page.context().route(/\/api\/file\/[a-f0-9]{64}/, (r) =>
    r.fulfill({ contentType: 'image/png', body: COLOURS[0] })
  );
  await page.context().route('**/api/session/*/messages*', (r) =>
    r.fulfill({
      headers: { 'X-Run-State': `m2|${T0}|assistant`, 'X-Run-Live': '0', 'X-Run-Ended': String(T0) },
      contentType: 'application/json',
      body: JSON.stringify([
        {
          id: 'm1',
          role: 'user',
          text: 'what is this [image 5]',
          images: [`/api/file/${HASHES[0]}`],
          time: T0,
        },
        { id: 'm2', role: 'assistant', text: 'a red box', images: [], time: T0 + 1, done: true },
      ]),
    })
  );
  await page
    .context()
    .route('**/api/session/worker', (r) => r.fulfill(json({ id: 'ses_w', title: 'worker' })));
  await page.goto('/session/worker?id=ses_w');
  const mine = page.locator('[data-mid="m1"]');
  await expect(mine).toContainText('what is this [image 5]'); // names no image: stays text
  await expect(mine.getByTestId('msg-inline-img')).toHaveCount(0);
  await expect(mine.locator('img')).toHaveCount(1); // at the end, as before
});

import { deflateSync } from 'zlib';
import { type Page, devices, expect, test } from '@playwright/test';

/** Owner 12-16: "when I paste an image it should show in the message where the image was pasted,
 *  where the cursor was, so the agent knows where the image was referenced." A pasted picture
 *  leaves `📷 image N` in the draft at the caret; the sent message carries that text unchanged and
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

test('paste leaves 📷 image N at the caret; the bubble shows the picture there', async ({ page }) => {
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
  await expect(box).toHaveValue('compare 📷 image 1 this with that please');
  // the caret sits just after the marker, so the next word goes on from there
  expect(await box.evaluate((e) => (e as HTMLTextAreaElement).selectionStart)).toBe(
    'compare 📷 image 1'.length
  );
  // 2. a second picture at the end
  await pasteImage(page, 1, 'compare 📷 image 1 this with that please'.length);
  await expect(box).toHaveValue('compare 📷 image 1 this with that please 📷 image 2 ');
  await expect(page.getByTestId('attachment')).toHaveCount(2);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/paste-marker-composer.png` });

  // 3. removing the first chip takes its marker; the second is image 1 now
  await page.getByLabel(/remove shot0/).click();
  await expect(box).toHaveValue('compare this with that please 📷 image 1 ');
  // put it back (a third picture, mid-text): numbering goes on from the chips that are left
  await pasteImage(page, 2, 'compare this'.length);
  await expect(box).toHaveValue('compare this 📷 image 2 with that please 📷 image 1 ');
  await expect(page.getByTestId('attachment')).toHaveCount(2);
  await expect(page.locator('[data-testid="attachment"][data-state="ready"]')).toHaveCount(2);

  // 4. sent: the text goes through unchanged, the files ride as refs in chip order
  await box.press('Enter');
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0].text).toBe('compare this 📷 image 2 with that please 📷 image 1');
  expect(sent[0].refs.map((r) => r.hash)).toEqual([HASHES[1], HASHES[2]]);

  // 5. the bubble: each picture stands where its marker was; none again at the end
  const mine = page.locator('[data-mid="msg_u1"]');
  const inline = mine.getByTestId('msg-inline-img');
  await expect(inline).toHaveCount(2);
  await expect(inline.nth(0).locator('img')).toHaveAttribute('src', new RegExp(HASHES[2])); // image 2 first
  await expect(inline.nth(1).locator('img')).toHaveAttribute('src', new RegExp(HASHES[1]));
  await expect(mine.locator('img')).toHaveCount(2);
  await expect(mine).toContainText('compare this');
  await expect(mine).not.toContainText(/\[|📷/);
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
          text: 'what is this [image 5]', // the marker as it was stored until 12-27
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
  await expect(mine).toContainText('what is this image 5'); // names no image: stays words, no brackets
  await expect(mine).not.toContainText('[');
  await expect(mine.getByTestId('msg-inline-img')).toHaveCount(0);
  await expect(mine.locator('img')).toHaveCount(1); // at the end, as before
});

/** Owner 12-26 21:46 and 12-27: no square brackets in the chat, in his bubbles or the replies. The brain stores its marks in brackets
 *  (its own code reads them); the chat paints plain labels, in his bubble, a session's and a reply. */
test('no machine mark reaches the chat in brackets', async ({ page }) => {
  const T0 = Date.now() - 60_000;
  const m = (id: string, role: string, text: string, more = {}) => ({ id, role, text, images: [], time: T0, done: true, ...more });
  const shown: [ReturnType<typeof m>, string][] = [
    [m('m1', 'user', '[sent again after a brain restart] why is it slow'), 'Sent again after a brain restart: why is it slow'],
    [m('m2', 'assistant', '[trunk alert] the channel went down at 19:08'), 'Trunk alert: the channel went down at 19:08'],
    [
      m('m3', 'user', '[image 1] the tile is empty', {
        images: [`/api/file/${HASHES[0]}`],
        from: { session: 'ses_t', title: '[MAIN] thor' },
      }),
      'the tile is empty',
    ],
    [m('m4', 'user', '[inbox] Your sub-sessions reported:\n- "a" (done)', { auto: true }), 'Inbox: Your sub-sessions reported:'],
    [
      m('m5', 'user', '[clock 2026-12-27 16:40 CET] [gap since last user turn 2m]\n[tree] your sessions now', { auto: true }),
      'Clock 2026-12-27 16:40 CET · gap since last user turn 2m',
    ],
    [m('m6', 'assistant', 'I told [MAIN]; the `[tree]` code stays.'), 'I told MAIN; the [tree] code stays.'],
  ];
  await page.context().route('**/api/**', (r) => r.fulfill(json({})));
  await page.context().route(/\/api\/file\/[a-f0-9]{64}/, (r) => r.fulfill({ contentType: 'image/png', body: COLOURS[0] }));
  await page.context().route('**/api/session/*/messages*', (r) =>
    r.fulfill({
      headers: { 'X-Run-State': `m6|${T0}|assistant`, 'X-Run-Live': '0', 'X-Run-Ended': String(T0) },
      contentType: 'application/json',
      body: JSON.stringify(shown.map(([x]) => x)),
    })
  );
  await page.context().route('**/api/session/worker', (r) => r.fulfill(json({ id: 'ses_w', title: 'worker' })));
  await page.goto('/session/worker?id=ses_w');
  await expect(page.locator('[data-mid="m6"]')).toBeVisible();
  for (const [x, words] of shown) {
    const bubble = page.locator(`[data-mid="${x.id}"]`);
    await expect.soft(bubble).toContainText(words);
    if (x.id !== 'm6') await expect.soft(bubble, x.text).not.toContainText('[');
  }
  await expect.soft(page.locator('[data-mid="m5"]')).toContainText('Tree: your sessions now');
  await expect.soft(page.locator('[data-mid="m3"]')).toContainText('← MAIN thor');
  await expect.soft(page.locator('[data-mid="m3"]').getByTestId('msg-inline-img')).toHaveCount(1); // the picture stays at its mark
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/plain-marks.png` });
});

/** Owner 12-17: the marker must show for every way a picture reaches the composer — the paper
 *  clip, the keyboard's clipboard chip (a `beforeinput` that carries files), a drop — not only
 *  the long-press paste. One chip + one marker at the caret each, numbered in order. */
test('every insert route leaves 📷 image N at the caret and a chip', async ({ page }) => {
  const uploads: string[] = [];
  await page.context().route('**/api/**', (r) => r.fulfill(json({})));
  await page.context().route('**/api/file/upload', (r) => {
    const i = uploads.length;
    uploads.push('x');
    return r.fulfill(
      json({
        upload: `u${i}`,
        file: { hash: HASHES[i % 3], name: `shot${i}.jpg`, mime: 'image/jpeg', size: 1 },
      })
    );
  });
  await page.context().route(/\/api\/file\/[a-f0-9]{64}/, (r) =>
    r.fulfill({ contentType: 'image/png', body: COLOURS[0] })
  );
  await page.context().route('**/api/session/*/messages*', (r) =>
    r.fulfill({
      headers: { 'X-Run-State': 'none|0|', 'X-Run-Live': '0' },
      contentType: 'application/json',
      body: '[]',
    })
  );
  await page
    .context()
    .route('**/api/session/worker', (r) => r.fulfill(json({ id: 'ses_w', title: 'worker' })));
  await page.goto('/session/worker?id=ses_w');

  const box = page.getByLabel('message');
  const caretAt = (n: number) =>
    box.evaluate((el, at) => {
      const ta = el as HTMLTextAreaElement;
      ta.focus();
      ta.setSelectionRange(at, at);
    }, n);
  await box.fill('one two three four');

  // 1. the paper clip (the hidden file input), caret after "one"
  await caretAt(3);
  await page.locator('input[type="file"]').setInputFiles({
    name: 'clip.png',
    mimeType: 'image/png',
    buffer: COLOURS[0],
  });
  await expect(box).toHaveValue('one 📷 image 1 two three four');
  await expect(page.getByTestId('attachment')).toHaveCount(1);

  // 2. the keyboard's clipboard chip: a cancelable beforeinput whose dataTransfer holds the file
  await caretAt('one 📷 image 1 two'.length);
  await box.evaluate((el, b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], 'kb.png', { type: 'image/png' }));
    el.dispatchEvent(
      new InputEvent('beforeinput', {
        inputType: 'insertFromPaste',
        dataTransfer: dt,
        bubbles: true,
        cancelable: true,
      })
    );
  }, COLOURS[1].toString('base64'));
  await expect(box).toHaveValue('one 📷 image 1 two 📷 image 2 three four');
  await expect(page.getByTestId('attachment')).toHaveCount(2);

  // 3. a drop on the composer, caret at the end
  await caretAt('one 📷 image 1 two 📷 image 2 three four'.length);
  await box.evaluate((el, b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], 'drop.png', { type: 'image/png' }));
    el.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, COLOURS[2].toString('base64'));
  await expect(box).toHaveValue('one 📷 image 1 two 📷 image 2 three four 📷 image 3 ');
  await expect(page.getByTestId('attachment')).toHaveCount(3);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/paste-marker-all-routes.png` });

  // 4. a non-image file leaves no marker
  await page.locator('input[type="file"]').setInputFiles({
    name: 'notes.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('hi'),
  });
  await expect(page.getByTestId('attachment')).toHaveCount(4);
  await expect(box).toHaveValue('one 📷 image 1 two 📷 image 2 three four 📷 image 3 ');
});

/** R1221-12: a draft saved with `📷 image N` came back without its picture — the text was kept
 *  per session (oz-draft:<slug>), the chips only in memory. Leaving and coming back (a reload,
 *  another session in between) must bring the chip back, ready, and the send must carry its REF. */
test('a restored draft keeps its picture', async ({ page }) => {
  const sent: { text: string; refs: { hash: string }[] }[] = [];
  const uploads: string[] = [];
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
  await page
    .context()
    .route(/\/api\/file\/[a-f0-9]{64}/, (r) =>
      r.fulfill({ contentType: 'image/png', body: COLOURS[0] })
    );
  await page.context().route('**/api/session/*/messages*', (r) => {
    if (r.request().method() === 'POST') {
      sent.push(JSON.parse(r.request().postData() || '{}'));
      return r.fulfill(json({ ok: true }));
    }
    return r.fulfill({
      headers: { 'X-Run-State': 'none|0|', 'X-Run-Live': '0' },
      contentType: 'application/json',
      body: '[]',
    });
  });
  for (const s of ['worker', 'other']) {
    await page
      .context()
      .route(`**/api/session/${s}`, (r) => r.fulfill(json({ id: `ses_${s}`, title: s })));
  }
  await page.goto('/session/worker?id=ses_worker');
  const box = page.getByLabel('message');
  await box.fill('what is this');
  await pasteImage(page, 0, null);
  await expect(box).toHaveValue('what is this 📷 image 1 ');
  await expect(page.locator('[data-testid="attachment"][data-state="ready"]')).toHaveCount(1);

  // 1. a reload: the text AND the picture come back, ready to go, with its thumbnail
  await page.reload();
  await expect(box).toHaveValue('what is this 📷 image 1 ');
  const chip = page.locator('[data-testid="attachment"][data-state="ready"]');
  await expect(chip).toHaveCount(1);
  await expect(chip).toContainText('shot0.jpg');
  await expect(chip.locator('img')).toHaveAttribute('src', new RegExp(HASHES[0]));

  // 2. another session shows neither the text nor the chip
  await page.goto('/session/other?id=ses_other');
  await expect(box).toHaveValue('');
  await expect(page.getByTestId('attachment')).toHaveCount(0);

  // 3. back: still there; the send carries the picture's REF with the marker
  await page.goto('/session/worker?id=ses_worker');
  await expect(box).toHaveValue('what is this 📷 image 1 ');
  await expect(chip).toHaveCount(1);
  await box.press('Enter');
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0].text).toBe('what is this 📷 image 1');
  expect(sent[0].refs.map((r) => r.hash)).toEqual([HASHES[0]]);
  await expect(page.getByTestId('attachment')).toHaveCount(0);

  // 4. sent = gone from the draft: a reload brings back no chip
  await page.reload();
  await expect(box).toHaveValue('');
  await expect(page.getByTestId('attachment')).toHaveCount(0);
});

/** a chip removed before leaving stays removed */
test('a removed picture does not come back with the draft', async ({ page }) => {
  await page.context().route('**/api/**', (r) => r.fulfill(json({})));
  let n = 0;
  await page.context().route('**/api/file/upload', (r) =>
    r.fulfill(
      json({
        upload: 'u',
        file: { hash: HASHES[n++], name: `s${n}.jpg`, mime: 'image/jpeg', size: 1 },
      })
    )
  );
  await page
    .context()
    .route(/\/api\/file\/[a-f0-9]{64}/, (r) =>
      r.fulfill({ contentType: 'image/png', body: COLOURS[0] })
    );
  await page.context().route('**/api/session/*/messages*', (r) =>
    r.fulfill({
      headers: { 'X-Run-State': 'none|0|', 'X-Run-Live': '0' },
      contentType: 'application/json',
      body: '[]',
    })
  );
  await page
    .context()
    .route('**/api/session/worker', (r) => r.fulfill(json({ id: 'ses_w', title: 'worker' })));
  await page.goto('/session/worker?id=ses_w');
  const box = page.getByLabel('message');
  await box.fill('a b');
  await pasteImage(page, 0, 1);
  await pasteImage(page, 1, 'a 📷 image 1 b'.length);
  await expect(box).toHaveValue('a 📷 image 1 b 📷 image 2 ');
  await expect(page.locator('[data-testid="attachment"][data-state="ready"]')).toHaveCount(2);
  await page.getByLabel(/remove shot0/).click();
  await expect(box).toHaveValue('a b 📷 image 1 ');
  await page.reload();
  await expect(box).toHaveValue('a b 📷 image 1 ');
  const chips = page.locator('[data-testid="attachment"][data-state="ready"]');
  await expect(chips).toHaveCount(1);
  await expect(chips.locator('img')).toHaveAttribute('src', new RegExp(HASHES[1]));
});

/** The delete of a session takes its draft with it, picture included (57a33b6e). The settings page is
 *  components/app/session-settings.tsx since skins rev 3.1: this is the check that the line moved along. */
test('deleting a session from its settings removes its draft picture', async ({ page }) => {
  const deleted: string[] = [];
  await page.context().route('**/api/**', (r) => r.fulfill(json({})));
  await page.context().route('**/api/file/upload', (r) =>
    r.fulfill(
      json({ upload: 'u0', file: { hash: HASHES[0], name: 'shot0.jpg', mime: 'image/jpeg', size: 1 } })
    )
  );
  await page
    .context()
    .route(/\/api\/file\/[a-f0-9]{64}/, (r) =>
      r.fulfill({ contentType: 'image/png', body: COLOURS[0] })
    );
  await page.context().route('**/api/session/*/messages*', (r) =>
    r.fulfill({
      headers: { 'X-Run-State': 'none|0|', 'X-Run-Live': '0' },
      contentType: 'application/json',
      body: '[]',
    })
  );
  for (const s of ['worker', 'other']) {
    await page.context().route(`**/api/session/${s}`, (r) => {
      if (r.request().method() === 'DELETE') deleted.push(s);
      return r.fulfill(json({ id: `ses_${s}`, title: s }));
    });
  }
  const kept = (s: string) =>
    page.evaluate(
      (k) => [localStorage.getItem('oz-draft:' + k), localStorage.getItem('oz-draft-files:' + k)],
      s
    );
  for (const s of ['other', 'worker']) {
    await page.goto(`/session/${s}?id=ses_${s}`);
    await page.getByLabel('message').fill('what is this');
    await pasteImage(page, 0, null);
    await expect(page.locator('[data-testid="attachment"][data-state="ready"]')).toHaveCount(1);
    await expect.poll(async () => (await kept(s))[1] || '').toContain(HASHES[0]);
  }
  await page.goto('/session/worker/settings');
  await page.getByRole('button', { name: 'delete session' }).click();
  await page.getByRole('button', { name: 'tap again to delete' }).click();
  await expect.poll(() => deleted).toEqual(['worker']);
  await expect.poll(() => kept('worker')).toEqual([null, null]);
  expect((await kept('other'))[1]).toContain(HASHES[0]); // another session keeps its own
});

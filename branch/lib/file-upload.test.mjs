// Upload with a flapping channel (owner 11-28): every piece answer was lost
// while the pieces themselves landed, and the client gave up on a file the
// brain actually had. The client must recover by ASKING where the upload
// stands (GET /api/file/upload/<id>) instead of restarting or giving up.
// Run: node --test lib/file-upload.test.mjs
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { mock, test } from 'node:test';

// extensionless local imports (bundler resolution) resolve for node --test
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === './file-upload.ts')
      return next(new URL('./file-upload.ts', import.meta.url).href, ctx);
    if (spec === './file-ref') return next(new URL('./file-ref.ts', import.meta.url).href, ctx);
    if (spec === './wire') return next(new URL('./wire.ts', import.meta.url).href, ctx);
    return next(spec, ctx);
  },
});

// minimal fetch stub: per-URL handlers, sequential
function stubFetch(routes) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET' });
    for (const r of [].concat(routes)) {
      const hit = typeof r === 'function' ? r(calls.at(-1), calls) : null;
      if (hit) return hit;
    }
    throw new TypeError('Failed to fetch');
  };
  return calls;
}

const REF = (hash) => ({ hash, name: 'picture.jpg', mime: 'image/jpeg', size: 8 });

test('a lost piece answer is recovered from the brain status, upload completes', async () => {
  const { uploadFile } = await import('./file-upload.ts');
  const json = (body, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  let pieceSent = false;
  stubFetch([
    // POST /api/file/upload — start
    (c) =>
      c.method === 'POST' && c.url.endsWith('/api/file/upload')
        ? json({ upload: 'up_test', piece: 1048576 })
        : null,
    // PUT — the piece lands (the brain takes it) but the answer is lost
    (c) => {
      if (c.method === 'PUT') {
        pieceSent = true;
        throw new TypeError('Failed to fetch');
      }
      return null;
    },
    // GET status — the brain HAS the bytes, done
    (c) => (c.method === 'GET' && c.url.includes('/api/file/upload/up_test') ? json({ have: 8, size: 8, file: REF('a'.repeat(64)) }) : null),
  ]);
  const res = await uploadFile(new Blob([new Uint8Array(8)]), 'picture.jpg', 'image/jpeg');
  assert.deepEqual(res, { ref: REF('a'.repeat(64)) });
  assert.ok(pieceSent, 'the piece was sent before the answer was lost');
});

test('a lost piece with nothing yet recorded: the same piece is sent again', async () => {
  const { uploadFile } = await import('./file-upload.ts');
  const json = (body, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  let puts = 0;
  stubFetch([
    (c) =>
      c.method === 'POST' && c.url.endsWith('/api/file/upload')
        ? json({ upload: 'up_t2', piece: 1048576 })
        : null,
    (c) => {
      if (c.method === 'PUT') {
        puts++;
        if (puts === 1) throw new TypeError('Failed to fetch'); // first one lost
        return json({ have: 8, file: REF('b'.repeat(64)) }); // retry lands
      }
      return null;
    },
    (c) => (c.method === 'GET' ? json({ have: 0, size: 8 }) : null),
  ]);
  const res = await uploadFile(new Blob([new Uint8Array(8)]), 'picture.jpg', 'image/jpeg');
  assert.deepEqual(res, { ref: REF('b'.repeat(64)) });
  assert.equal(puts, 2);
});

test('a server refusal still comes back as its own words, no retry storm', async () => {
  const { uploadFile } = await import('./file-upload.ts');
  const json = (body, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  stubFetch([
    (c) => (c.method === 'POST' ? json({ error: 'picture.jpg is over the limit', limit: 100 }, 413) : null),
  ]);
  const res = await uploadFile(new Blob([new Uint8Array(8)]), 'picture.jpg', 'image/jpeg');
  // a refusal in the brain's words: final (the composer drops the chip, the words stay)
  assert.deepEqual(res, { error: 'picture.jpg is over the limit', refused: true });
});

// the budget (integrator review 11-28): a failing ANSWER must never restart it, or a brain that
// keeps answering 5xx (or 409 without moving) is retried forever. Time is mocked: setTimeout +
// Date, driven in 1 s steps with the real event loop in between.
async function drive(p, maxSteps = 2000) {
  let res;
  p.then((v) => (res = v));
  let steps = 0;
  while (res === undefined && steps++ < maxSteps) {
    await new Promise((ok) => setImmediate(ok));
    mock.timers.tick(1000);
  }
  return { res, steps };
}

test('a brain that keeps answering 5xx: the upload gives up inside its budget', async () => {
  const { uploadFile } = await import('./file-upload.ts');
  const json = (body, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    let puts = 0;
    stubFetch([
      (c) => (c.method === 'POST' ? json({ upload: 'up_5xx', piece: 1048576 }) : null),
      (c) => (c.method === 'PUT' ? (puts++, json({ error: 'could not store' }, 500)) : null),
    ]);
    const { res, steps } = await drive(uploadFile(new Blob([new Uint8Array(8)]), 'picture.jpg', 'image/jpeg'));
    assert.deepEqual(res, { error: 'could not send picture.jpg' });
    // 120 s of budget, backoff up to 8 s: it stops near the budget, never "forever"
    assert.ok(steps <= 140, `gave up after ${steps} s`);
    assert.ok(puts >= 10 && puts <= 40, `${puts} tries`);
  } finally {
    mock.timers.reset();
  }
});

test('a 5xx burst (the brain restarting) still lands the picture', async () => {
  const { uploadFile } = await import('./file-upload.ts');
  const json = (body, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    let puts = 0;
    stubFetch([
      (c) => (c.method === 'POST' ? json({ upload: 'up_burst', piece: 1048576 }) : null),
      (c) =>
        c.method === 'PUT'
          ? ++puts <= 8
            ? json({ error: 'brain down' }, 502)
            : json({ have: 8, file: REF('c'.repeat(64)) })
          : null,
    ]);
    const { res } = await drive(uploadFile(new Blob([new Uint8Array(8)]), 'picture.jpg', 'image/jpeg'));
    assert.deepEqual(res, { ref: REF('c'.repeat(64)) });
    assert.equal(puts, 9);
  } finally {
    mock.timers.reset();
  }
});

test('a 409 that never moves is a stuck upload: it gives up, no request storm', async () => {
  const { uploadFile } = await import('./file-upload.ts');
  const json = (body, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  let puts = 0;
  stubFetch([
    (c) => (c.method === 'POST' ? json({ upload: 'up_409', piece: 4 }) : null),
    (c) => (c.method === 'PUT' ? (puts++, json({ have: 0 }, 409)) : null),
  ]);
  const res = await uploadFile(new Blob([new Uint8Array(8)]), 'picture.jpg', 'image/jpeg');
  assert.deepEqual(res, { error: 'could not send picture.jpg' });
  assert.ok(puts <= 13, `${puts} PUTs`);
});

// 11-29 10:01 (the forensics): the channel was DOWN for minutes — "503 pin-reconnecting", fetches
// that died "Failed to fetch" — and the upload's START died first: not one byte left the phone.
// The upload now waits the channel out and goes on when it is back.
const reconnecting = () =>
  new Response(JSON.stringify({ error: 'pin-reconnecting' }), {
    status: 503,
    headers: { 'content-type': 'application/json', 'x-bifrost-via': 'reconnecting' },
  });

test('the start dies in the flap (Failed to fetch, then 503 pin-reconnecting): the picture still lands', async () => {
  const { uploadFile } = await import('./file-upload.ts');
  const json = (body, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    let starts = 0;
    stubFetch([
      (c) => {
        if (c.method !== 'POST') return null;
        starts++;
        if (starts <= 2) throw new TypeError('Failed to fetch');
        if (starts <= 6) return reconnecting();
        return json({ upload: 'up_flap', piece: 1048576 });
      },
      (c) => (c.method === 'PUT' ? json({ have: 8, file: REF('d'.repeat(64)) }) : null),
    ]);
    const { res } = await drive(uploadFile(new Blob([new Uint8Array(8)]), 'picture.jpg', 'image/jpeg'));
    assert.deepEqual(res, { ref: REF('d'.repeat(64)) });
    assert.equal(starts, 7);
  } finally {
    mock.timers.reset();
  }
});

test('a channel down for five minutes mid-upload: it waits, resumes where the brain is, lands', async () => {
  const { uploadFile } = await import('./file-upload.ts');
  const json = (body, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const t0 = Date.now();
    const down = () => Date.now() - t0 < 300_000;
    const offsets = [];
    stubFetch([
      (c) => (c.method === 'POST' ? json({ upload: 'up_down', piece: 4 }) : null),
      (c) => {
        if (c.method !== 'PUT') return null;
        offsets.push(Number(new URL(c.url, 'http://x').searchParams.get('offset')));
        if (offsets.length === 1) return json({ have: 4 }); // the first piece is taken
        if (down()) return offsets.length % 2 ? reconnecting() : (() => { throw new TypeError('Failed to fetch'); })();
        return json({ have: 8, file: REF('e'.repeat(64)) });
      },
      // the status asks also die while the channel is down, then tell where the brain is
      (c) => {
        if (c.method !== 'GET') return null;
        if (down()) throw new TypeError('Failed to fetch');
        return json({ have: 4, size: 8 });
      },
    ]);
    const { res, steps } = await drive(uploadFile(new Blob([new Uint8Array(8)]), 'picture.jpg', 'image/jpeg'), 2000);
    assert.deepEqual(res, { ref: REF('e'.repeat(64)) });
    assert.ok(steps >= 300 && steps < 330, `landed ${steps} s in (the channel came back at 300 s)`);
    assert.equal(offsets.at(-1), 4, 'the last piece went from where the brain was, not from 0');
    // waiting, not hammering: backoff up to 8 s
    assert.ok(offsets.length < 80, `${offsets.length} PUTs in 5 min`);
  } finally {
    mock.timers.reset();
  }
});

test('a channel that never comes back: the upload gives up after its 10 minutes, not forever', async () => {
  const { uploadFile } = await import('./file-upload.ts');
  const json = (body, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    stubFetch([
      (c) => (c.method === 'POST' ? json({ upload: 'up_gone', piece: 1048576 }) : null),
      (c) => (c.method === 'PUT' ? reconnecting() : null),
      // GET: no route → Failed to fetch
    ]);
    const { res, steps } = await drive(uploadFile(new Blob([new Uint8Array(8)]), 'picture.jpg', 'image/jpeg'), 3000);
    assert.deepEqual(res, { error: 'could not send picture.jpg' });
    assert.ok(steps >= 600 && steps <= 620, `gave up after ${steps} s`);
  } finally {
    mock.timers.reset();
  }
});

test('the channel coming back wakes a waiting upload at once (no full backoff)', async () => {
  const { uploadFile } = await import('./file-upload.ts');
  const { channelMayBeBack } = await import('./wire');
  const json = (body, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  let up = false;
  let puts = 0;
  stubFetch([
    (c) => (c.method === 'POST' ? json({ upload: 'up_wake', piece: 1048576 }) : null),
    (c) => (c.method === 'PUT' ? (puts++, up ? json({ have: 8, file: REF('f'.repeat(64)) }) : reconnecting()) : null),
    (c) => (c.method === 'GET' ? json({ have: 0, size: 8 }) : null),
  ]);
  const p = uploadFile(new Blob([new Uint8Array(8)]), 'picture.jpg', 'image/jpeg');
  // let it fall into a few waits (backoff 0.5, 1, 2, 4 s ...)
  await new Promise((ok) => setTimeout(ok, 1800));
  up = true;
  const t = Date.now();
  channelMayBeBack();
  const res = await p;
  assert.deepEqual(res, { ref: REF('f'.repeat(64)) });
  assert.ok(Date.now() - t < 500, `woke in ${Date.now() - t} ms`);
});

test('the CREATE landed but its answer was lost (11-29 09:01): a new create, the picture lands', async () => {
  const { uploadFile } = await import('./file-upload.ts');
  const json = (body, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const made = [];
  const puts = [];
  stubFetch([
    (c) => {
      if (c.method !== 'POST') return null;
      made.push(`up_${made.length + 1}`); // the brain makes an upload each time
      if (made.length === 1) throw new TypeError('Failed to fetch'); // ...the first answer is lost
      return json({ upload: made.at(-1), piece: 1048576 });
    },
    (c) => {
      if (c.method !== 'PUT') return null;
      puts.push(c.url);
      return json({ have: 8, file: REF('9'.repeat(64)) });
    },
  ]);
  const res = await uploadFile(new Blob([new Uint8Array(8)]), 'picture.jpg', 'image/jpeg');
  assert.deepEqual(res, { ref: REF('9'.repeat(64)) });
  assert.equal(made.length, 2, 'the create was sent again (the first upload is left to expire)');
  assert.ok(puts.every((u) => u.includes('/up_2')), 'the pieces went to the upload whose answer came');
});

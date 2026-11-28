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
  assert.deepEqual(res, { error: 'picture.jpg is over the limit' });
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

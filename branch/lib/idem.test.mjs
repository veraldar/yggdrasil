// One request, one effect (integrator 11-29): the worker's tunnel delivered a request, its
// answer was lost, the worker sent the same request again over TLS. The app runs an id once.
// Run: node --test lib/idem.test.mjs
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === './idem.ts') return next(new URL('./idem.ts', import.meta.url).href, ctx);
    return next(spec, ctx);
  },
});
const { idem, IDEM_HEADER } = await import('./idem.ts');

const req = (id, path = '/api/session') =>
  new Request(`http://app${path}`, {
    method: 'POST',
    headers: id ? { [IDEM_HEADER]: id } : {},
    body: '{}',
  });

test('the same id twice — the second while the first still runs: one run, one answer for both', async () => {
  let runs = 0;
  let release;
  const h = idem(async () => {
    runs++;
    await new Promise((ok) => (release = ok));
    return Response.json({ id: `ses_${runs}` });
  });
  const a = h(req('idemtest0001'));
  const b = h(req('idemtest0001'));
  await new Promise((ok) => setImmediate(ok));
  release();
  const [ra, rb] = await Promise.all([a, b]);
  assert.equal(runs, 1);
  assert.deepEqual(await ra.json(), { id: 'ses_1' });
  assert.deepEqual(await rb.json(), { id: 'ses_1' });
  // and later (the fallback lands seconds after): still the first answer
  assert.deepEqual(await (await h(req('idemtest0001'))).json(), { id: 'ses_1' });
  assert.equal(runs, 1);
});

test('no id, another id or another route: each runs; a failure is not kept', async () => {
  let runs = 0;
  let fail = true;
  const h = idem(
    async () => (
      runs++,
      fail ? Response.json({ error: 'busy' }, { status: 503 }) : Response.json({ ok: runs })
    )
  );
  await h(req(''));
  await h(req(''));
  assert.equal(runs, 2, 'no header: untouched');
  await h(req('idemtest0002'));
  fail = false;
  const r = await h(req('idemtest0002'));
  assert.equal(r.status, 200, 'a 503 is not kept: the same id runs again');
  assert.equal(runs, 4);
  await h(req('idemtest0002', '/api/file/upload'));
  assert.equal(runs, 5, 'the id is per route');
  await h(req('short'));
  assert.equal(runs, 6, 'a malformed id is ignored');
});

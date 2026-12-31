// lib/home-proof.ts: what home's list may answer without a page falling over it. Run: node --test lib/home-proof.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';

const { homeList } = await import('./home-proof.ts');
const answer = (status, body) => {
  globalThis.fetch = async () => new Response(body, { status });
};
const LIST = { me: 'd1', asks: [], devices: [], roots: [], nonce: 'n' };

test('a list is a list, and 404 or 403 is "none here"', async () => {
  answer(200, JSON.stringify(LIST));
  assert.deepEqual(await homeList(), LIST);
  for (const s of [404, 403]) {
    answer(s, '{}');
    assert.equal(await homeList(), null);
  }
});

test('anything else is no answer, never a list with holes (HomeAsks is on every page)', async () => {
  for (const body of ['{}', '[]', 'null', '"x"', '<html>', '{"asks":[]}', '{"asks":[],"devices":{},"roots":[]}']) {
    answer(200, body);
    await assert.rejects(homeList(), /did not answer/, body);
  }
  answer(502, '');
  await assert.rejects(homeList(), /502/);
});

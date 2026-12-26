// what a root's refusal of a skin means (owner 12-26: sigyn has skins, and the page said its brain was too old for them)
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@/lib/')) return next(new URL(`../${spec.slice(6)}.ts`, import.meta.url).href, ctx);
    if (spec.startsWith('./') && !spec.includes('.', 2) && ctx.parentURL?.includes('/lib/skin/'))
      return next(new URL(`${spec}.ts`, import.meta.url).href, ctx);
    return next(spec, ctx);
  },
});
const { refusalKind } = await import('./choice.ts');

test('no such route: too old for skins', () => {
  assert.equal(refusalKind(404, null), 'old');
  assert.equal(refusalKind(409, { error: 'thor needs an update for this', outdated: true }), 'old');
  assert.equal(refusalKind(404, { error: "root thor's brain is too old for skins", too_old: true, peer: 'root thor: 404 Not Found ' }), 'old');
});
test('the root asks for the bytes home keeps: an update, never "too old"', () => {
  assert.equal(refusalKind(409, { error: 'x', needs_update: true }), 'update');
  // the answer sigyn's tap got on 12-26 13:40 (a home brain from before the fix)
  const peer = 'root rt_mNHY_KilD2NGfq0F: 404 Not Found {"error":"skin blob (906dce64bebb) is not installed on the home root"}';
  assert.equal(refusalKind(404, { error: 'too old', too_old: true, peer }), 'update');
});
test('anything else is said in its own words', () => {
  assert.equal(refusalKind(404, { error: 'skin x (000000000000) is not installed on the home root' }), '');
  assert.equal(refusalKind(502, { error: 'root thor: no answer' }), '');
});

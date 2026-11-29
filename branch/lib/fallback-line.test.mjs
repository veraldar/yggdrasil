// The fallback line on the role page and the session settings (owner 11-29: the architect's
// "none" showed as "none set — automatic fallback"). Run: node --test lib/fallback-line.test.mjs
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === './agents.ts') return next(new URL('./agents.ts', import.meta.url).href, ctx);
    return next(spec, ctx);
  },
});

test('"none" is no fallback at all — never "automatic"', async () => {
  const { noChainLine, fallbackOff, parseFallbackChain } = await import('./agents.ts');
  assert.equal(fallbackOff('none'), true);
  assert.equal(fallbackOff('off'), true);
  assert.equal(fallbackOff([]), false);
  assert.equal(noChainLine('none', []), 'no fallback — waits for its engine’s reset');
  assert.equal(noChainLine('off'), 'no fallback — waits for its engine’s reset');
  assert.doesNotMatch(noChainLine('none', ['antigravity/gemini-4-neon-high']), /automatic/);
  // the editor still shows no rows for it (nothing to reorder)
  assert.deepEqual(parseFallbackChain('none'), []);
});

test('an empty chain IS automatic: it names the chain the brain would walk', async () => {
  const { noChainLine } = await import('./agents.ts');
  assert.equal(
    noChainLine([], ['antigravity/gemini-4-neon-high']),
    'automatic — antigravity/gemini-4-neon-high'
  );
  assert.equal(noChainLine(null, ['a/x', 'b/y']), 'automatic — a/x → b/y');
  assert.equal(noChainLine([], []), 'automatic fallback');
  assert.equal(noChainLine(undefined, undefined), 'automatic fallback');
});

// The flattened feeling plan, in the cases the brain is tested with too (root/src/plan_tail.rs): where this rule and
// the brain's disagree, a note of the brain's lands after a plan and the plan shows in the chat.
// Run: node --test lib/flat-plan-cases.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@/lib/')) return next(new URL(`./${spec.slice(6)}.ts`, import.meta.url).href, ctx);
    return next(spec, ctx);
  },
});
const { degradedFeel, chatText } = await import('./feel-plan.ts');
const cases = JSON.parse(readFileSync(new URL('./flat-plan-cases.json', import.meta.url), 'utf8'));

test('the phone finds a flat plan exactly where the brain does', () => {
  for (const { words, plan } of cases) {
    const text = plan ? `${words} ${plan}` : words;
    const d = degradedFeel(text);
    assert.equal(d ? text.slice(0, d.start).trimEnd() : null, plan ? words : null, text);
  }
});

test('a note ahead of the flat plan is shown, the plan is not', () => {
  const note = '(not started yet: I will do it)';
  const plan = cases[0].plan;
  assert.equal(chatText(`All done.\n\n${note} ${plan}`), `All done.\n\n${note}`);
  assert.notEqual(chatText(`All done. ${plan} ${note}`), `All done. ${note}`); // after the plan it showed
});

import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (/^\.\/(route-tags|slug)$/.test(spec)) return next(new URL(`${spec}.ts`, import.meta.url).href, ctx);
    return next(spec, ctx);
  },
});
const { isIdLink, linkSessionIds } = await import('./session-ids.ts');

const A = 'ses_0a1b2c3d4e5f60718293a4b5c6d7e8f9';
const B = 'ses_9f8e7d6c5b4a39281706f5e4d3c2b1a0';
const known = [
  { id: A, title: 'Garden planner lead 2' },
  { id: B, title: '[LAB] Old "draft" (2)' },
];
const link = (label, id, slug) => `[${label}](/session/${slug}?id=${id} "${id}")`;
const go = (text, list = known) => linkSessionIds(text, list);

test('a list of ids as code, the way MAIN writes it: each one links to its session', () => {
  assert.equal(
    go(`1. **Garden planner lead 2** (done) — \`${A}\`\n2. **Old draft** — \`${B}\``),
    `1. **Garden planner lead 2** (done) — ${link(A, A, 'garden-planner-lead-2')}\n` +
      `2. **Old draft** — ${link(B, B, 'lab-old-draft-2')}`
  );
});

test('a bare id links too, whatever stands beside it', () => {
  const l = link(A, A, 'garden-planner-lead-2');
  for (const [a, b] of [['', ''], ['(', ')'], ['see ', '.'], ['**', '**'], ['| ', ' |'], ['"', '",']])
    assert.equal(go(a + A + b), a + l + b);
});

test('an id nobody here has, or a longer or shorter one, stays text', () => {
  for (const t of ['ses_0000000000', `\`${A}0\``, `${A}0`, A.slice(0, 20), `x${A}`, 'ses_', '`ses_…`'])
    assert.equal(go(t), t);
  assert.equal(go(A, []), A); // the tree is not read yet
});

test('code, links and addresses are left as they are', () => {
  for (const t of [
    '```\n' + A + '\n```',
    '```sh\ncurl x/' + A, // a fence still streaming
    `\`session_read id=${A}\``,
    `[the session](/session/x?id=${A})`,
    `[${A}](/session/x?id=${A})`,
    `[\`${A}\`](/session/x?id=${A})`,
    `https://home.example/session/x?id=${A}&msg=msg_1`,
    `<https://home.example/session/x?id=${A}>`,
    `/session/x?id=${A}`,
    `id=${A}`,
  ])
    assert.equal(go(t), t);
  assert.equal(go(`[a](/b) ${A}`), `[a](/b) ${link(A, A, 'garden-planner-lead-2')}`);
});

test('only a link made here counts as one', () => {
  assert.equal(isIdLink(`/session/x?id=${A}`, A), true);
  for (const [h, t] of [[`/session/x?id=${A}`, undefined], [`/session/x?id=${A}`, B], [`/session/x?id=${A}`, 'open'], ['/session/x', A]])
    assert.equal(isIdLink(h, t), false);
});

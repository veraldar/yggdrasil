// A session that renamed itself is still found by what it was called: its address, the "→ name" tags
// written before, and search. Run: node --test lib/old-names.test.mjs
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { bySlug, formerNameHits } from './slug.ts';

// lib/route-tags.ts names its import without the extension, as Next wants it
registerHooks({ resolve: (spec, ctx, next) => next(spec === './slug' ? './slug.ts' : spec, ctx) });

const rows = [
  { id: 'ses_a', title: 'Export · CSV, PDF and import', formerTitles: ['CSV totals'] },
  { id: 'ses_b', title: 'Voice' },
];

test('an address made from an old name finds the session, and today’s name goes first', () => {
  assert.equal(bySlug(rows, 'csv-totals')?.id, 'ses_a');
  assert.equal(bySlug(rows, 'voice')?.id, 'ses_b');
  assert.equal(bySlug([...rows, { id: 'ses_c', title: 'CSV totals' }], 'csv-totals')?.id, 'ses_c');
  assert.equal(bySlug(rows, 'nothing'), undefined);
});

test('a tag written before the rename still links to it', async () => {
  const { linkRouteTags } = await import('./route-tags.ts');
  assert.equal(
    linkRouteTags('→ CSV totals: started', rows),
    '→ [CSV totals](/session/csv-totals?id=ses_a): started'
  );
  assert.match(linkRouteTags('→ Export · CSV, PDF and import', rows), /\?id=ses_a\)$/);
});

test('search finds it by the old name', () => {
  assert.deepEqual(
    formerNameHits(rows, 'totals').map((s) => s.id),
    ['ses_a']
  );
  assert.deepEqual(formerNameHits(rows, 'voice'), []);
  assert.deepEqual(formerNameHits(rows, 'c'), []);
});

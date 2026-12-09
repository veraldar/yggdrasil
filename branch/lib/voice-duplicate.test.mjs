// Two pages of one phone on one voice room kicked each other (live 12-09 06:17:55): a page that
// the server displaced (DUPLICATE_IDENTITY) must not self-heal, every other loss still does.
// Run: node --test lib/voice-duplicate.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DUPLICATE_IDENTITY, displaced } from './voice-duplicate.ts';

test('only a duplicate-identity kick is a displacement', () => {
  assert.equal(DUPLICATE_IDENTITY, 2);
  assert.equal(displaced(2), true);
  for (const r of [undefined, 0, 1, 3, 4, 'DUPLICATE_IDENTITY', null])
    assert.equal(displaced(r), false, String(r));
});

// wiring guard: both voice rooms of the page must ask before they self-heal
import { readFileSync } from 'node:fs';
for (const f of ['../app/session/[slug]/page.tsx', './roots-voice.ts'])
  test(`${f}: the Disconnected handler does not reconnect a displaced page`, () => {
    const src = readFileSync(new URL(f, import.meta.url), 'utf8');
    const at = src.indexOf('RoomEvent.Disconnected, (reason)');
    assert.ok(at > 0, 'handler takes the reason');
    assert.match(src.slice(at, at + 3500), /displaced\(reason\)/);
  });

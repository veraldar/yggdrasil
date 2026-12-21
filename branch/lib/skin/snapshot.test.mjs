// What the app adds to the contract's snapshot (lib/skin/contract/snapshot.ts has the rule and its own tests) and the device flag.
// Run: node --test lib/skin/snapshot.test.mjs
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('./') && !/\.[a-z]+$/.test(spec) && ctx.parentURL?.includes('/lib/skin/'))
      return next(new URL(`${spec}.ts`, ctx.parentURL).href, ctx);
    return next(spec, ctx);
  },
});

const S = await import('./snapshot.ts');
const F = await import('./flag.ts');
const voice = (o = {}) => ({
  link: 'off',
  mode: 'text',
  turnOpen: false,
  holding: false,
  tone: 'idle',
  badge: '',
  speech: 'idle',
  ...o,
});
const sig = (o = {}) => ({
  busy: false,
  error: false,
  needs: 0,
  subs: 0,
  filesIn: 0,
  filesOut: 0,
  kbd: false,
  voice: voice(),
  mood: { emo: null, stance: null },
  ...o,
});

test("the app's snapshot IS the contract's: same functions, one state rule", async () => {
  const C = await import('./contract/snapshot.ts');
  for (const k of [
    'buildSnapshot',
    'nextStamps',
    'workStateOf',
    'needsOverlay',
    'poseOf',
    'liveMessage',
    'drawnAttrs',
    'HOLD',
  ])
    assert.equal(S[k], C[k], k);
});

test('text rides only on a snapshot for a drawn stage; a live message is built field by field (no text, whatever the snapshot holds)', () => {
  const snap = S.buildSnapshot(sig(), {}, 1000, 1000, {
    look: 'mochi',
    text: { title: 'MAIN', asks: ['ship it?'], caption: 'hello there' },
  });
  assert.deepEqual(S.drawnText(snap), {
    title: 'MAIN',
    asks: ['ship it?'],
    caption: 'hello there',
  });
  const live = S.liveMessage(snap);
  assert.ok(
    !JSON.stringify(live).includes('ship it') &&
      !JSON.stringify(live).includes('hello there') &&
      !('text' in live)
  );
  assert.deepEqual(Object.keys(live).sort(), [
    'counts',
    'kbd',
    'kind',
    'look',
    'mood',
    'needs',
    'pose',
    'since',
    'state',
    'voice',
    'ygg',
  ]);
});

test('drawn attributes carry the slot, the motion, the overlay and the keyboard (spec §4.1); the dock is the presence again', () => {
  const snap = S.buildSnapshot(sig({ needs: 1, kbd: true, busy: true }), {}, 1000, 1000, {
    look: 'mochi',
  });
  const w = S.drawnAttrs(snap, { slot: 'dock', motion: 'reduce' });
  assert.equal(w.attrs['data-slot'], 'dock');
  assert.equal(w.attrs['data-motion'], 'reduce');
  assert.equal(w.attrs['data-needs'], '1');
  assert.equal(w.attrs['data-kbd'], '1');
  assert.equal(w.attrs['data-state'], 'working');
  assert.deepEqual(w.vars, { '--subs': '0', '--needs': '1' });
  assert.ok(
    S.DRAWN_ATTR_KEYS.includes('data-needs') &&
      S.DRAWN_ATTR_KEYS.includes('data-kbd') &&
      S.DRAWN_ATTR_KEYS.includes('data-slot')
  );
  const h = S.liveHello('home', 54, 54, 'full');
  assert.deepEqual(h, { ygg: 'skin/1', kind: 'hello', slot: 'home', w: 54, h: 54, motion: 'full' });
});

test('flag: the device can only turn a skin OFF; ?skin=off beats the key; nothing turns one on', () => {
  assert.equal(F.skinOff('?skin=off', null), true);
  assert.equal(F.skinOff('?skin=mochi', null), false, 'a name in the URL is no longer a way in');
  assert.equal(F.skinOff('', 'off'), true);
  assert.equal(F.skinOff('', 'mochi'), false);
  assert.equal(
    F.skinOff('?skin=on', 'off'),
    false,
    'anything but off in the URL looks at the skin once'
  );
  assert.equal(F.skinOff('?skin=off', 'mochi'), true);
});

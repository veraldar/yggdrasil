// ygg-skin/1 snapshot v0 — pure, fake clock. Run: node --test lib/skin/snapshot.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';

const S = await import('./snapshot.ts');
const F = await import('./flag.ts');

const voice = (o = {}) => ({ link: 'off', mode: 'text', turnOpen: false, holding: false, tone: 'idle', badge: '', speech: 'idle', ...o });
const sig = (o = {}) => ({ busy: false, error: false, needs: 0, subs: 0, filesIn: 0, filesOut: 0, voice: voice(), mood: { emo: null, stance: null }, ...o });

/** a little driver: feed signals at times, read the work state */
function story() {
  let prev = null;
  let st = {};
  return (t, s) => {
    st = S.nextStamps(prev, s, st, t);
    prev = s;
    return { state: S.workStateOf(s, st, t), st };
  };
}

test('idle → working → done (held 2 s) → idle', () => {
  const at = story();
  assert.equal(at(0, sig()).state, 'idle');
  assert.equal(at(100, sig({ busy: true })).state, 'working');
  assert.equal(at(5000, sig()).state, 'done');
  assert.equal(at(6999, sig()).state, 'done');
  assert.equal(at(7000, sig()).state, 'idle');
});

test('delegating while subs work, and done when the last one ends', () => {
  const at = story();
  at(0, sig());
  assert.equal(at(10, sig({ busy: true })).state, 'working');
  assert.equal(at(20, sig({ busy: false, subs: 2 })).state, 'delegating', 'MAIN ended its turn but two subs work: no done yet');
  assert.equal(at(30, sig({ subs: 1 })).state, 'delegating');
  assert.equal(at(40, sig({ subs: 0 })).state, 'done');
});

test('error wins and holds 4 s after it clears', () => {
  const at = story();
  at(0, sig({ busy: true }));
  assert.equal(at(10, sig({ busy: true, error: true, needs: 1 })).state, 'error');
  assert.equal(at(20, sig({ busy: false })).state, 'error', 'held');
  assert.equal(at(4009, sig()).state, 'error');
  assert.equal(at(4010, sig()).state, 'idle', 'a turn that ended in an error is not "done"');
});

test('file in (2.5 s) and file out (4 s) are one-shots on a growing count', () => {
  const at = story();
  at(0, sig());
  assert.equal(at(100, sig({ filesIn: 1 })).state, 'in');
  assert.equal(at(2599, sig({ filesIn: 1 })).state, 'in');
  assert.equal(at(2600, sig({ filesIn: 1 })).state, 'idle');
  assert.equal(at(3000, sig({ filesIn: 0 })).state, 'idle', 'chips cleared after a send: no edge');
  assert.equal(at(4000, sig({ filesIn: 0, filesOut: 5 })).state, 'out');
  assert.equal(at(7999, sig({ filesIn: 0, filesOut: 5 })).state, 'out');
  assert.equal(at(8000, sig({ filesIn: 0, filesOut: 5 })).state, 'idle');
});

test('the first artifact poll is not a file out (no previous signals)', () => {
  const at = story();
  assert.equal(at(0, sig({ filesOut: 12 })).state, 'idle');
});

test('needs you beats files and work, not error', () => {
  const at = story();
  at(0, sig());
  assert.equal(at(10, sig({ busy: true, needs: 1, filesIn: 1 })).state, 'needs');
  assert.equal(at(20, sig({ busy: true, needs: 1, error: true })).state, 'error');
});

test('nextChangeIn = the nearest hold left', () => {
  assert.equal(S.nextChangeIn({}, 0), null);
  assert.equal(S.nextChangeIn({ doneAt: 0, outAt: 1000 }, 500), 1500);
  assert.equal(S.nextChangeIn({ doneAt: 0 }, 3000), null);
});

test('pose: speaking and listening sit on top of the work state, error sits on top of them', () => {
  const now = 0;
  const speak = S.buildSnapshot(sig({ busy: true, voice: voice({ speech: 'playing' }) }), {}, now, now);
  assert.equal(speak.state.main, 'working');
  assert.equal(speak.state.pose, 'speaking');
  const held = S.buildSnapshot(sig({ voice: voice({ holding: true, tone: 'heard', link: 'ready', mode: 'ptt' }) }), {}, now, now);
  assert.equal(held.state.pose, 'listening');
  const free = S.buildSnapshot(sig({ voice: voice({ mode: 'free', link: 'ready', turnOpen: true }) }), {}, now, now);
  assert.equal(free.state.pose, 'listening');
  const freeBusy = S.buildSnapshot(sig({ busy: true, voice: voice({ mode: 'free', link: 'ready', turnOpen: true, badge: 'working' }) }), {}, now, now);
  assert.equal(freeBusy.state.pose, 'working');
  const err = S.buildSnapshot(sig({ error: true, voice: voice({ speech: 'playing' }) }), {}, now, now);
  assert.equal(err.state.pose, 'error');
});

test('a live frame never gets text: liveMessage is built field by field', () => {
  const s = S.buildSnapshot(sig({ needs: 1, mood: { emo: 'happy', stance: 'sarcastic' } }), {}, 0, 0, {
    caption: 'SECRET caption',
    asks: ['SECRET ask'],
  });
  assert.equal(s.text.caption, 'SECRET caption', 'the drawn snapshot may carry text');
  const m = S.liveMessage(s);
  assert.deepEqual(Object.keys(m).sort(), ['counts', 'kind', 'mood', 'pose', 'state', 'voice', 'ygg']);
  assert.ok(!JSON.stringify(m).includes('SECRET'));
  assert.deepEqual(m.mood, { emo: 'happy', stance: 'sarcastic' });
  assert.equal(m.state, 'needs');
});

test('drawn classes: one pose class, feeling + stance only while speaking', () => {
  const at = (o) => S.drawnClasses(S.buildSnapshot(sig(o), {}, 0, 0));
  assert.equal(at({}), 's-idle');
  assert.equal(at({ busy: true }), 's-work');
  assert.equal(at({ subs: 2 }), 's-deleg');
  assert.equal(at({ error: true }), 's-err');
  assert.equal(at({ needs: 1 }), 's-needs');
  assert.equal(at({ busy: true, mood: { emo: 'happy', stance: null } }), 's-work');
  assert.equal(at({ voice: voice({ speech: 'playing' }), mood: { emo: 'proud', stance: 'deadpan' } }), 's-speak e-proud t-dead');
  assert.equal(at({ voice: voice({ speech: 'playing' }), mood: { emo: 'weird', stance: 'sincere' } }), 's-speak e-calm');
  assert.equal(at({ voice: voice({ tone: 'heard' }) }), 's-listen');
});

test('flag: off by default; ?skin= wins over the device key; unknown names are off', () => {
  assert.equal(F.skinFrom('', null), null);
  assert.equal(F.skinFrom('?skin=mochi', null), 'mochi');
  assert.equal(F.skinFrom('?a=1&skin=vanta', 'deep'), 'vanta');
  assert.equal(F.skinFrom('', 'deep'), 'deep');
  assert.equal(F.skinFrom('?skin=off', 'deep'), null);
  assert.equal(F.skinFrom('?skin=../etc', null), null);
  assert.equal(F.skinFrom('', 'nope'), null);
  assert.equal(F.SKINS.vanta.kind, 'live');
  assert.equal(F.SKINS.mochi.kind, 'drawn');
});

// ygg-skin/1 snapshot — pure, fake clock. Run: node --test lib/skin/snapshot.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';

const S = await import('./snapshot.ts');
const LOOK = { look: 'mochi' };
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
  const speak = S.buildSnapshot(sig({ busy: true, voice: voice({ speech: 'playing' }) }), {}, now, now, LOOK);
  assert.equal(speak.state.main, 'working');
  assert.equal(speak.state.pose, 'speaking');
  const held = S.buildSnapshot(sig({ voice: voice({ holding: true, tone: 'heard', link: 'ready', mode: 'ptt' }) }), {}, now, now, LOOK);
  assert.equal(held.state.pose, 'listening');
  const free = S.buildSnapshot(sig({ voice: voice({ mode: 'free', link: 'ready', turnOpen: true }) }), {}, now, now, LOOK);
  assert.equal(free.state.pose, 'listening');
  const freeBusy = S.buildSnapshot(sig({ busy: true, voice: voice({ mode: 'free', link: 'ready', turnOpen: true, badge: 'working' }) }), {}, now, now, LOOK);
  assert.equal(freeBusy.state.pose, 'working');
  const err = S.buildSnapshot(sig({ error: true, voice: voice({ speech: 'playing' }) }), {}, now, now, LOOK);
  assert.equal(err.state.pose, 'error');
});

test('a live frame never gets text: liveMessage is built field by field (spec §4.2)', () => {
  const s = S.buildSnapshot(sig({ needs: 1, mood: { emo: 'happy', stance: 'sarcastic' } }), {}, 0, 0, {
    look: 'mochi',
    text: { caption: 'SECRET caption', asks: ['SECRET ask'], title: 'SECRET title' },
  });
  assert.equal(s.text.caption, 'SECRET caption', 'the drawn snapshot may carry text');
  const m = S.liveMessage(s);
  assert.deepEqual(Object.keys(m).sort(), ['counts', 'kind', 'look', 'mood', 'pose', 'state', 'voice', 'ygg']);
  assert.ok(!JSON.stringify(m).includes('SECRET'));
  assert.deepEqual(m.mood, { emo: 'happy', stance: 'sarcastic' });
  assert.equal(m.state, 'needs');
  assert.equal(m.look, 'mochi');
  assert.deepEqual(Object.keys(m.voice).sort(), ['link', 'listening', 'speaking']);
  assert.deepEqual(S.liveHello(), { ygg: 'skin/1', kind: 'hello' });
  assert.deepEqual(S.liveLevels(0.5, 0), { ygg: 'skin/1', kind: 'levels', mouth: 0.5, mic: 0 });
});

test('the snapshot names the look and keeps text out of the live message even when text is long', () => {
  const s = S.buildSnapshot(sig(), {}, 0, 0, { look: 'deep' });
  assert.equal(s.look, 'deep');
  assert.equal(s.v, 1);
  assert.equal(s.text, undefined);
});

test('drawn attributes (spec §4.1): look, pose, state, link; feeling + stance only while speaking', () => {
  const at = (o) => S.drawnAttrs(S.buildSnapshot(sig(o), {}, 0, 0, { look: 'mochi' }));
  assert.deepEqual(at({}).attrs, { 'data-look': 'mochi', 'data-pose': 'idle', 'data-state': 'idle', 'data-link': 'off' });
  assert.deepEqual(at({}).vars, { '--subs': '0', '--needs': '0' });
  assert.equal(at({ busy: true }).attrs['data-pose'], 'working');
  assert.equal(at({ subs: 2 }).attrs['data-pose'], 'delegating');
  assert.equal(at({ subs: 2 }).vars['--subs'], '2');
  assert.equal(at({ error: true }).attrs['data-pose'], 'error');
  assert.equal(at({ needs: 1 }).attrs['data-pose'], 'needs');
  assert.equal(at({ needs: 3 }).vars['--needs'], '3');
  // a feeling while not speaking is not written
  const calm = at({ busy: true, mood: { emo: 'happy', stance: null } }).attrs;
  assert.equal(calm['data-emo'], undefined);
  assert.equal(calm['data-stance'], undefined);
  const sp = at({ voice: voice({ speech: 'playing', link: 'ready' }), mood: { emo: 'proud', stance: 'deadpan' } }).attrs;
  assert.equal(sp['data-pose'], 'speaking');
  assert.equal(sp['data-emo'], 'proud');
  assert.equal(sp['data-stance'], 'deadpan');
  assert.equal(sp['data-link'], 'ready');
  // an unknown feeling is calm; "sincere" is no stance; the short stance names are mapped
  const odd = at({ voice: voice({ speech: 'playing' }), mood: { emo: 'weird', stance: 'sincere' } }).attrs;
  assert.equal(odd['data-emo'], 'calm');
  assert.equal(odd['data-stance'], undefined);
  assert.equal(at({ voice: voice({ speech: 'playing' }), mood: { emo: 'happy', stance: 'sarc' } }).attrs['data-stance'], 'sarcastic');
  assert.equal(at({ voice: voice({ tone: 'heard' }) }).attrs['data-pose'], 'listening');
  // the host never writes data-kind (the skin's own mark)
  assert.ok(!('data-kind' in sp));
  assert.ok(Object.keys(sp).every((k) => S.DRAWN_ATTR_KEYS.includes(k)));
});

test('caps: a root that cannot pass sub-session events never shows a skin `delegating`', () => {
  const caps = { ...S.ALL_CAPS, delegating: false };
  const s = S.buildSnapshot(sig({ busy: true, subs: 2 }), {}, 0, 0, { look: 'mochi', caps });
  assert.equal(s.state.main, 'working');
  assert.equal(s.state.pose, 'working');
  assert.equal(s.counts.subs, 0);
  assert.equal(s.caps.delegating, false);
  const idle = S.buildSnapshot(sig({ subs: 1 }), {}, 0, 0, { look: 'mochi', caps });
  assert.equal(idle.state.main, 'idle');
});

test('flag: the device can only turn a skin OFF; ?skin=off beats the key; nothing turns one on', () => {
  assert.equal(F.skinOff('', null), false);
  assert.equal(F.skinOff('?skin=off', null), true);
  assert.equal(F.skinOff('?a=1&skin=OFF', null), true);
  assert.equal(F.skinOff('', 'off'), true);
  assert.equal(F.skinOff('?skin=mochi', 'off'), false, 'a query that is not off looks at the skin once');
  assert.equal(F.skinOff('', 'mochi'), false, 'the old device names are ignored');
  assert.equal(F.skinOff('?skin=../etc', null), false);
});

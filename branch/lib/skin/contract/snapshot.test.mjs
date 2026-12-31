// The state rule as code (contract/snapshot.ts) — pure, fake clock.  Run: node --test contract/snapshot.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const S = await import('./snapshot.ts');
const voice = (o = {}) => ({ link: 'off', mode: 'text', turnOpen: false, holding: false, tone: 'idle', badge: '', speech: 'idle', ...o });
const sig = (o = {}) => ({ busy: false, error: false, needs: 0, subs: 0, filesIn: 0, filesOut: 0, kbd: false, voice: voice(), mood: { emo: null, stance: null }, ...o });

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

test('precedence: error > in > out > working > delegating > done > idle', () => {
  const st = { error: true, inAt: 0, outAt: 0, doneAt: 0 };
  const s = sig({ busy: true, subs: 2 });
  assert.equal(S.workStateOf(s, st, 100), 'error');
  assert.equal(S.workStateOf(s, { ...st, error: false }, 100), 'in');
  assert.equal(S.workStateOf(s, { ...st, error: false, inAt: undefined }, 100), 'out');
  assert.equal(S.workStateOf(s, { doneAt: 0 }, 100), 'working'); // working beats delegating and done
  assert.equal(S.workStateOf(sig({ subs: 2 }), { doneAt: 0 }, 100), 'delegating');
  assert.equal(S.workStateOf(sig(), { doneAt: 0 }, 100), 'done');
  assert.equal(S.workStateOf(sig(), {}, 100), 'idle');
});

test('holds: in 2.5 s, out 4 s, done 3.2 s', () => {
  assert.deepEqual({ ...S.HOLD }, { in: 2500, out: 4000, done: 3200 });
  const done = { doneAt: 1000 };
  assert.equal(S.workStateOf(sig(), done, 4199), 'done');
  assert.equal(S.workStateOf(sig(), done, 4200), 'idle');
  assert.equal(S.workStateOf(sig(), { inAt: 0 }, 2499), 'in');
  assert.equal(S.workStateOf(sig(), { inAt: 0 }, 2500), 'idle');
  assert.equal(S.workStateOf(sig(), { outAt: 0 }, 3999), 'out');
  assert.equal(S.workStateOf(sig(), { outAt: 0 }, 4000), 'idle');
});

test('idle → working → done (3.2 s) → idle', () => {
  const at = story();
  assert.equal(at(0, sig()).state, 'idle');
  assert.equal(at(100, sig({ busy: true })).state, 'working');
  assert.equal(at(5000, sig()).state, 'done');
  assert.equal(at(8199, sig()).state, 'done');
  assert.equal(at(8200, sig()).state, 'idle');
});

test('error is held until the next run starts — not by time, not by the banner going away', () => {
  const at = story();
  at(0, sig({ busy: true }));
  assert.equal(at(1000, sig({ busy: false, error: true })).state, 'error');
  assert.equal(at(60_000, sig({ error: true })).state, 'error');
  assert.equal(at(600_000, sig({ error: false })).state, 'error'); // the banner was dismissed: still held
  assert.equal(at(600_100, sig({ busy: true })).state, 'working'); // the next run clears it
  assert.equal(at(601_000, sig({ busy: false })).state, 'done'); // and a clean end is "done"
});

test('a turn that fails is error, not done', () => {
  const at = story();
  at(0, sig({ busy: true }));
  const r = at(500, sig({ busy: false, error: true }));
  assert.equal(r.state, 'error');
  assert.equal(r.st.doneAt, undefined);
});

test('a failed turn already on screen at load is an error', () => {
  const st = S.nextStamps(null, sig({ error: true }), {}, 0);
  assert.equal(S.workStateOf(sig({ error: true }), st, 0), 'error');
});

test('a file in (a count that grows) holds 2.5 s; a file out holds 4 s; in beats out', () => {
  const at = story();
  at(0, sig());
  assert.equal(at(100, sig({ filesIn: 1 })).state, 'in');
  assert.equal(at(2599, sig({ filesIn: 1 })).state, 'in');
  assert.equal(at(2600, sig({ filesIn: 1 })).state, 'idle');
  assert.equal(at(3000, sig({ filesIn: 1, filesOut: 1 })).state, 'out');
  assert.equal(at(6999, sig({ filesIn: 1, filesOut: 1 })).state, 'out');
  assert.equal(at(7000, sig({ filesIn: 1, filesOut: 1 })).state, 'idle');
  const both = story();
  both(0, sig());
  assert.equal(both(10, sig({ filesIn: 1, filesOut: 1 })).state, 'in');
});

test('delegating: the main turn ended while sub-sessions work; done only when the last one ends', () => {
  const at = story();
  at(0, sig({ busy: true }));
  assert.equal(at(1000, sig({ busy: false, subs: 2 })).state, 'delegating');
  assert.equal(at(2000, sig({ subs: 1 })).state, 'delegating');
  assert.equal(at(3000, sig({ subs: 0 })).state, 'done');
});

test('needs you is an overlay: on over idle, done and working; it waits in error, in, out and delegating', () => {
  for (const [main, on] of [['idle', true], ['done', true], ['working', true], ['delegating', false], ['in', false], ['out', false], ['error', false]]) assert.equal(S.needsOverlay(main, 1), on, main);
  assert.equal(S.needsOverlay('idle', 0), false);
  const snap = (o, st = {}) => S.buildSnapshot(sig(o), st, 0, 0, { look: 'x' });
  const w = snap({ busy: true, needs: 2 });
  assert.equal(w.state.main, 'working'); // never replaced by a 'needs' state
  assert.equal(w.needs, true);
  assert.equal(w.counts.needs, 2);
  const d = snap({ subs: 1, needs: 2 });
  assert.equal(d.state.main, 'delegating');
  assert.equal(d.needs, false); // waits…
  assert.equal(d.counts.needs, 2); // …but is still counted
});

test('pose: speaking > listening > the work state; a held error stays as a badge under the voice', () => {
  const speaking = voice({ link: 'ready', mode: 'free', tone: 'speaking', badge: 'speaking', speech: 'playing' });
  const heard = voice({ link: 'ready', mode: 'free', turnOpen: true, tone: 'heard' });
  assert.equal(S.poseOf('working', speaking), 'speaking');
  assert.equal(S.poseOf('done', heard), 'listening');
  assert.equal(S.poseOf('working', voice()), 'working');
  assert.equal(S.poseOf('error', voice()), 'error'); // no voice: the error is the pose
  assert.equal(S.poseOf('error', heard), 'listening'); // voice on: the voice takes the stage…
  const s = S.buildSnapshot(sig({ voice: heard }), { error: true }, 0, 0, { look: 'x' });
  assert.equal(s.state.main, 'error'); // …and the error stays in state.main, for the badge
  assert.equal(s.state.pose, 'listening');
  const a = S.drawnAttrs(s, { slot: 'presence', motion: 'full' }).attrs;
  assert.equal(a['data-state'], 'error');
  assert.equal(a['data-pose'], 'listening');
  const ok = S.buildSnapshot(sig({ voice: speaking }), { doneAt: 0 }, 100, 0, { look: 'x' });
  assert.equal(ok.state.main, 'done'); // the work state resumes when the voice part ends
  assert.equal(ok.state.pose, 'speaking');
  assert.equal(S.buildSnapshot(sig(), { doneAt: 0 }, 100, 0, { look: 'x' }).state.pose, 'done');
});

test('a root that cannot pass sub-session events: delegating never reaches a skin', () => {
  const caps = { ...S.ALL_CAPS, delegating: false };
  const s = S.buildSnapshot(sig({ subs: 3 }), {}, 0, 0, { look: 'x', caps });
  assert.equal(s.state.main, 'idle');
  assert.equal(s.counts.subs, 0);
});

test('nextChangeIn: when the next hold runs out', () => {
  assert.equal(S.nextChangeIn({}, 0), null);
  assert.equal(S.nextChangeIn({ doneAt: 0 }, 1000), 2200);
  assert.equal(S.nextChangeIn({ doneAt: 0, inAt: 500 }, 1000), 2000);
  assert.equal(S.nextChangeIn({ error: true }, 1000), null); // an error holds until a run, not for a time
});

test('mood words: anything unknown (sincere included) is null', () => {
  assert.deepEqual(S.normMood({ emo: 'proud', stance: 'sarc' }), { emo: 'proud', stance: 'sarcastic' });
  assert.deepEqual(S.normMood({ emo: 'sulky', stance: 'sincere' }), { emo: null, stance: null });
});

test('the live message carries no text and every field of contract §4.2; drawn attributes follow §4.1', () => {
  const s = S.buildSnapshot(sig({ busy: true, needs: 1, kbd: true }), {}, 0, 7, { look: 'mochi', text: { caption: 'secret words' } });
  const m = S.liveMessage(s);
  assert.deepEqual(Object.keys(m).sort(), ['counts', 'kbd', 'kind', 'look', 'mood', 'needs', 'pose', 'since', 'state', 'voice', 'ygg']);
  assert.ok(!JSON.stringify(m).includes('secret'));
  assert.equal(m.needs, true);
  assert.equal(m.kbd, true);
  assert.equal(m.since, 7);
  const d = S.drawnAttrs(s, { slot: 'main', motion: 'reduce' });
  assert.equal(d.attrs['data-needs'], '1');
  assert.equal(d.attrs['data-kbd'], '1');
  assert.equal(d.attrs['data-slot'], 'main');
  assert.equal(d.attrs['data-motion'], 'reduce');
  assert.ok(!('data-emo' in d.attrs)); // only while speaking
  assert.deepEqual(S.liveHello('presence', 360, 172, 'full'), { ygg: 'skin/1', kind: 'hello', slot: 'presence', w: 360, h: 172, motion: 'full' });
  // 1.1: the worn look comes with the hello, so a stage draws the right one first
  assert.deepEqual(S.liveHello('main', 360, 640, 'full', 'silver'), { ygg: 'skin/1', kind: 'hello', slot: 'main', w: 360, h: 640, motion: 'full', look: 'silver' });
  // 1.2: and the worn theme, so a stage can dress in its colours
  assert.deepEqual(S.liveHello('main', 360, 640, 'full', 'silver', 'dusk'), { ygg: 'skin/1', kind: 'hello', slot: 'main', w: 360, h: 640, motion: 'full', look: 'silver', theme: 'dusk' });
  assert.deepEqual(S.liveMood({ emo: 'calm', stance: null }), { ygg: 'skin/1', kind: 'mood', emo: 'calm', stance: null, weights: { calm: 1 } });
});

test('story.json obeys the rule: every step is a snapshot the rule can make', () => {
  const story = JSON.parse(readFileSync(new URL('./story.json', import.meta.url), 'utf8'));
  assert.equal(story.duration_ms, 31000);
  for (const { at, name, snap } of story.steps) {
    const where = `${name}@${at}`;
    const main = snap.state.main;
    assert.ok(['idle', 'working', 'delegating', 'done', 'error', 'in', 'out'].includes(main), `${where}: state ${main}`);
    assert.equal(snap.voice.speaking, S.isSpeaking(snap.voice), `${where}: speaking flag`);
    assert.equal(snap.voice.listening, S.isListening(snap.voice), `${where}: listening flag`);
    assert.equal(snap.state.pose, S.poseOf(main, snap.voice), `${where}: pose`);
    assert.equal(snap.needs, snap.needs && S.needsOverlay(main, snap.counts.needs), `${where}: needs overlay on over ${main}`);
    if (main === 'delegating') assert.ok(snap.counts.subs > 0, `${where}: delegating with no sub-sessions`);
  }
  // the held error, the voice during it, and the work state after: in order, with the error badge under the voice
  const names = story.steps.map((x) => `${x.snap.state.main}/${x.snap.state.pose}`);
  assert.ok(names.includes('error/error') && names.includes('error/listening'));
});

test('quantiseLevel: 1/64 steps, clamped to 0..1 (§4.1)', () => {
  assert.equal(S.LEVEL_STEPS, 64);
  assert.equal(S.quantiseLevel(0), 0);
  assert.equal(S.quantiseLevel(1), 1);
  assert.equal(S.quantiseLevel(0.5), 0.5);
  assert.equal(S.quantiseLevel(-3), 0);
  assert.equal(S.quantiseLevel(7), 1);
  assert.equal(S.quantiseLevel(0.5 + 1 / 200), 0.5); // below half a step: same value, so the host skips the write
  assert.equal(S.quantiseLevel(0.5 + 1 / 100), 33 / 64);
  for (let i = 0; i <= 1000; i++) assert.equal((S.quantiseLevel(i / 1000) * 64) % 1, 0);
});

test('UI sets: plain | soft | edge, unknown or absent means plain (§2 ui)', () => {
  assert.deepEqual([...S.UI_SETS], ['plain', 'soft', 'edge']);
  assert.equal(S.DEFAULT_UI, 'plain');
  for (const u of ['plain', 'soft', 'edge']) assert.equal(S.uiSetOf(u), u);
  for (const u of [undefined, null, '', 'cozy', 'EDGE', 7]) assert.equal(S.uiSetOf(u), 'plain');
});

test('1.1 mood.face: one lowercase word rides the snap and the mood message; absent or bad, the messages are 1.0\'s', () => {
  const snapOf = (mood) => S.buildSnapshot(sig({ mood }), {}, 0, 0, { look: 'x' });
  const sad = snapOf({ emo: 'calm', stance: null, face: 'sad' });
  assert.deepEqual(S.liveMessage(sad).mood, { emo: 'calm', stance: null, face: 'sad' });
  assert.equal(S.liveMood(sad.mood).face, 'sad');
  assert.deepEqual(S.liveMood(sad.mood).weights, { calm: 1 }); // the seven stay what they were
  assert.notEqual(S.snapKey(sad), S.snapKey(snapOf({ emo: 'calm', stance: null, face: 'tired' }))); // a new word is a change
  for (const face of [undefined, null, '', 'Sad', 'very sad', 'x'.repeat(25), 7]) {
    const s = snapOf({ emo: 'calm', stance: null, face });
    assert.deepEqual(S.liveMessage(s).mood, { emo: 'calm', stance: null }, String(face));
    assert.ok(!('face' in S.liveMood(s.mood)), String(face));
  }
});

test('1.1 levels.shape: there only when the host has one', () => {
  const shape = { open: 0.9, wide: 0.2, round: 0, closed: 0 };
  assert.deepEqual(S.liveLevels(0.5, 0, shape), { ygg: 'skin/1', kind: 'levels', mouth: 0.5, mic: 0, shape });
  for (const none of [undefined, null]) assert.deepEqual(S.liveLevels(0.5, 0, none), { ygg: 'skin/1', kind: 'levels', mouth: 0.5, mic: 0 });
});

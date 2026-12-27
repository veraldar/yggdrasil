// Contract 1.1 on the app's side: the model's feeling word reaches the stage as `mood.face` while the seven feelings stay
// what they were, and the voice's mouth shape is read off its own audio. Run: node --test lib/skin/face-shape.test.mjs
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@/lib/')) return next(new URL(`../${spec.slice(6)}.ts`, import.meta.url).href, ctx);
    if (ctx.parentURL?.includes('/lib/') && /^\.\.?\//.test(spec) && !/\.[a-z]+$/.test(spec)) return next(`${spec}.ts`, ctx);
    return next(spec, ctx);
  },
});

const { buildSpeechRequest } = await import('../speech-request.ts');
const { EMOS } = await import('../mood-tags.ts');
const { MoodQueue } = await import('./mood-queue.ts');
const { estimateItems, mouthShaper, mouthLevels } = await import('./mood-sources.ts');
const S = await import('./contract/snapshot.ts');

const SAID = 'The build broke again tonight.';
const planned = (...lines) => buildSpeechRequest(`${SAID}\n<feel>\n${lines.join('\n')}\n</feel>`);

/** what the app posts to a stage once the reply's cues have played: the queue's last fired item, through the snapshot rule */
function posted(reply) {
  const req = buildSpeechRequest(reply);
  const fired = [];
  const q = new MoodQueue({ fire: (e) => fired.push(e), end: () => {} });
  q.enqueue(estimateItems(req.cues, req.text.length));
  q.tick(1000);
  return fired.map((f) => {
    const voice = { link: 'off', mode: 'text', turnOpen: false, holding: false, tone: 'idle', badge: '', speech: 'playing' };
    const sig = { busy: false, error: false, needs: 0, subs: 0, filesIn: 0, filesOut: 0, kbd: false, voice, mood: { emo: f.emo, stance: f.stance === 'sincere' ? null : f.stance, face: f.face ?? null } };
    const snap = S.buildSnapshot(sig, {}, 0, 0, { look: 'silver' });
    return { snap: S.liveMessage(snap).mood, mood: S.liveMood(snap.mood) };
  });
}

test('a spoken "sad" sentence posts mood.face = sad; the feeling stays one of the seven', () => {
  const [p] = posted(`${SAID}\n<feel>\nsad\n</feel>`);
  assert.equal(p.mood.face, 'sad');
  assert.equal(p.mood.emo, 'calm'); // what sad was read as before: the same colour, the same voice
  assert.deepEqual(p.mood.weights, { calm: 1 });
  assert.deepEqual(p.snap, { emo: 'calm', stance: null, face: 'sad' });
});

test('every word the stage knows arrives as written, and is read as one of the seven', () => {
  const want = {
    neutral: 'calm', calm: 'calm', happy: 'happy', determined: 'determined', focused: 'focused', surprised: 'curious',
    curious: 'curious', skeptical: 'curious', angry: 'frustrated', frustrated: 'frustrated', sad: 'calm', smug: 'proud',
    exhausted: 'calm', tired: 'calm', proud: 'proud', pride: 'proud', sly: 'determined', greed: 'determined', shy: 'calm',
    jealous: 'frustrated', envy: 'frustrated', suspicious: 'curious', eager: 'determined', furious: 'frustrated', bored: 'calm',
  };
  for (const [word, emo] of Object.entries(want)) {
    const { cues, dropped, text } = planned(word[0].toUpperCase() + word.slice(1)); // any case
    assert.deepEqual(cues.map((c) => [c.emo, c.face]), [[emo, word]], word);
    assert.deepEqual(dropped, [], word);
    assert.equal(text, SAID, 'the voice says the words, and only them');
    assert.ok(EMOS.includes(cues[0].emo));
  }
  for (const stance of ['sarcastic', 'deadpan']) assert.equal(planned('calm', `"tonight": ${stance}`).cues[1].face, stance, stance);
});

test('a face is carried like the feeling: a stance alone shows its own, sincere brings the feeling’s back', () => {
  const t = 'One thing. Two things. Three things. Four things.';
  const r = buildSpeechRequest(`${t}\n<feel>\nsmug\n"Two": sarcastic\n"Three": sincere\n"Four": bored deadpan\n</feel>`);
  assert.deepEqual(r.cues.map((c) => [c.emo, c.stance, c.face]), [
    ['proud', 'sincere', 'smug'],
    ['proud', 'sarcastic', 'sarcastic'],
    ['proud', 'sincere', 'smug'],
    ['calm', 'deadpan', 'bored'],
  ]);
});

test('inline tags carry the word too', () => {
  for (const [reply, face, emo] of [
    [`[sad] ${SAID}`, 'sad', 'calm'],
    [`[mood:smug] ${SAID}`, 'smug', 'proud'],
    [`mood:tired ${SAID}`, 'tired', 'calm'],
    [`[furious sarcastic] ${SAID}`, 'furious', 'frustrated'],
  ]) {
    const r = buildSpeechRequest(reply);
    assert.deepEqual(r.cues.map((c) => [c.emo, c.face]), [[emo, face]], reply);
    assert.equal(r.text, SAID, reply);
  }
  const two = buildSpeechRequest(`[angry] One. [sarcastic] Two.`);
  assert.deepEqual(two.cues.map((c) => [c.emo, c.face]), [['frustrated', 'angry'], ['frustrated', 'sarcastic']]);
});

test('no plan, no face', () => {
  assert.deepEqual(buildSpeechRequest(SAID).cues, []);
  const q = new MoodQueue({ fire: () => assert.fail('nothing to fire'), end: () => {} });
  q.tick(10);
});

// ---- the mouth shape, on vowels made of their resonances ----------------------------------------------------------
const RATE = 24000;
/** 0.4 s of a voice at 120 Hz through resonances at `formants` (Hz) */
function voiced(formants, { tilt = 1, amp = 0.35, seconds = 0.4 } = {}) {
  const n = Math.round(RATE * seconds);
  const out = new Float32Array(n);
  const F0 = 120;
  for (let f = F0; f < 5000; f += F0) {
    let g = (F0 / f) ** tilt;
    for (const [F, B] of formants) g *= (F * F) / Math.hypot(F * F - f * f, f * B);
    for (let i = 0; i < n; i++) out[i] += g * Math.sin((2 * Math.PI * f * i) / RATE + f);
  }
  const peak = out.reduce((p, v) => Math.max(p, Math.abs(v)), 0);
  return out.map((v) => (v / peak) * amp);
}
const shapeOf = (pcm) => mouthShaper(pcm, RATE)(0.2);
// the two fixed upper resonances stand in for the rest of the throat: without them the upper band is far weaker than a voice's
const throat = (...f) => voiced([...f, [3500, 200], [4500, 250]]);
const AH = throat([730, 90], [1090, 110], [2440, 160]);
const EE = throat([270, 60], [2290, 100], [3010, 150]);
const OO = throat([300, 60], [870, 90], [2240, 160]);
const MM = voiced([[250, 60]], { tilt: 2.5, amp: 0.2 });

test('mouth shapes: ah opens, ee spreads, oo rounds, mm and silence close', () => {
  const [a, i, u, m, rest] = [AH, EE, OO, MM, new Float32Array(RATE)].map(shapeOf);
  const say = JSON.stringify({ a, i, u, m, rest });
  assert.ok(a.open > 0.6 && a.wide < 0.3 && a.round < 0.3 && a.closed < 0.2, say);
  assert.ok(i.wide > 0.6 && i.open < 0.3 && i.round < 0.3 && i.closed < 0.3, say);
  assert.ok(u.round > 0.6 && u.wide < 0.3 && u.open < 0.3 && u.closed < 0.3, say);
  assert.ok(m.closed > 0.7 && m.open < 0.2 && m.wide < 0.2, say);
  assert.deepEqual(rest, { open: 0, wide: 0, round: 0, closed: 1 });
});

test('mouth shapes: every value in 0..1, on the level’s own windows, past the end shut; 16-bit reads the same', () => {
  const pcm = new Float32Array([...AH, ...EE, ...OO]);
  const at = mouthShaper(pcm, RATE);
  for (let k = 0; k < mouthLevels(pcm, RATE).length; k++) {
    const s = at(k * 0.04 + 0.001);
    assert.deepEqual(Object.keys(s).sort(), ['closed', 'open', 'round', 'wide']);
    for (const v of Object.values(s)) assert.ok(v >= 0 && v <= 1, `${k}: ${JSON.stringify(s)}`);
  }
  assert.ok(at(0.2).open > 0.6 && at(0.6).wide > 0.6 && at(1.0).round > 0.6, 'each stretch of the audio has its own');
  for (const t of [-1, 5, NaN]) assert.equal(at(t).closed, 1, String(t));
  const i16 = Int16Array.from(pcm, (v) => v * 32767);
  assert.deepEqual(mouthShaper(i16, RATE)(0.2), at(0.2));
  // it keeps its own copy: the deck reuses the buffer it hands in
  const reused = Float32Array.from(AH);
  const kept = mouthShaper(reused, RATE);
  reused.fill(0);
  assert.ok(kept(0.2).open > 0.6);
});

// Speech marks (voice cursor 12-07): samples ↔ characters ↔ words, from the Mac's pieces.
// Run: node --test lib/speech-marks.test.mjs
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@/lib/')) return next(new URL(`./${spec.slice(6)}.ts`, import.meta.url).href, ctx);
    if (spec === '../mood-tags') return next(new URL('./mood-tags.ts', import.meta.url).href, ctx);
    return next(spec, ctx);
  },
});
const { SpeechMarks, wordSpans, sentenceSpans } = await import('./speech-marks.ts');
const { buildSpeechRequest } = await import('./speech-request.ts');
const { MoodQueue } = await import('./skin/mood-queue.ts');

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} !~ ${b}`);
const TEXT = 'The build is done. All tests pass.'; // the plan's wire example
const word = (m, s) => {
  const w = m.words[m.wordAt(s)];
  return m.text.slice(w.start, w.end);
};

test('words and sentences of a text', () => {
  assert.deepEqual(
    wordSpans(TEXT).map((w) => TEXT.slice(w.start, w.end)),
    ['The', 'build', 'is', 'done.', 'All', 'tests', 'pass.']
  );
  assert.deepEqual(sentenceSpans(TEXT).map((s) => TEXT.slice(s.start, s.end)), ['The build is done.', 'All tests pass.']);
  assert.deepEqual(
    sentenceSpans('Is it? Yes! "Done." Then… more').map((s) => s.start),
    [0, 7, 12, 20, 26] // an ellipsis then a space ends a sentence, as in lib/mood-tags.ts
  );
});

test('two finished pieces: each piece start is exact, inside linear by characters', () => {
  const m = new SpeechMarks(TEXT);
  m.addPiece({ charStart: 0, charEnd: 18, sample: 0 });
  m.addPiece({ charStart: 19, charEnd: 34, sample: 31200 });
  m.setReceived(31200 + 15 * 2000, true); // piece 1: 15 chars over 30000 samples
  assert.equal(m.charAt(0), 0);
  assert.equal(m.charAt(31200), 19); // the exact switch
  assert.equal(word(m, 31199), 'done.');
  assert.equal(word(m, 31200), 'All'); // lit at the piece's first sample, not a frame later
  near(m.charAt(15600), 9); // half of piece 0 = half of its 18 chars
  near(m.sampleOf(9), 15600);
  near(m.sampleOf(23), 31200 + 4 * 2000); // 'tests' starts 4 chars into piece 1
  assert.equal(m.sampleOf(19), 31200);
  assert.equal(m.sampleOf(18.5), 31200); // the space between pieces belongs to the next start
  assert.equal(word(m, 61199), 'pass.');
  assert.equal(m.sentences[m.sentenceOfWord(m.wordAt(40000))].start, 19);
});

test('the piece still streaming: measured rate so far, never less than what came, corrected at the next PIECE', () => {
  const m = new SpeechMarks(TEXT, { samplesPerChar: 1000 });
  m.addPiece({ charStart: 0, charEnd: 18, sample: 0 });
  m.setReceived(9000); // nothing measured yet: the assumed rate (18 × 1000 = 18000 samples)
  near(m.charAt(9000), 9);
  m.setReceived(24000); // more audio than the guess: the piece is at least this long
  near(m.charAt(12000), 9);
  m.addPiece({ charStart: 19, charEnd: 34, sample: 36000 }); // the real end of piece 0 → 2000/char
  m.setReceived(40000);
  near(m.charAt(18000), 9);
  near(m.samplesPerChar(), 2000);
  // piece 1 streams with the measured 2000/char: 15 chars ≈ 30000 samples
  near(m.charAt(36000 + 15000), 19 + 7.5);
  m.setReceived(36000 + 20000, true); // it ended early: 20000 samples for 15 chars
  near(m.charAt(36000 + 10000), 19 + 7.5);
});

test('no pieces (an old door, unframed): one piece over the whole text, estimate then exact length', () => {
  const m = new SpeechMarks(TEXT, { samplesPerChar: 1000 });
  m.setReceived(5000);
  near(m.charAt(17000), 17); // assumed rate
  m.setReceived(68000, true); // the real length: 2000 samples per char
  near(m.charAt(34000), 17);
  near(m.sampleOf(17), 34000);
});

test('UTF-16 end to end: "é" is one unit, 😀 is two; word spans and pieces agree', () => {
  const text = 'Café 😀 prêt. Ça marche bien 😀 ok.';
  assert.equal(text.indexOf('prêt'), 8); // 'Café ' = 5, '😀' = 2 units, ' ' = 1
  const m = new SpeechMarks(text);
  assert.deepEqual(
    m.words.map((w) => text.slice(w.start, w.end)),
    ['Café', '😀', 'prêt.', 'Ça', 'marche', 'bien', '😀', 'ok.']
  );
  const second = text.indexOf('Ça');
  m.addPiece({ charStart: 0, charEnd: second - 1, sample: 0 });
  m.addPiece({ charStart: second, charEnd: text.length, sample: 24000 });
  m.setReceived(48000, true);
  assert.equal(word(m, 24000), 'Ça');
  assert.equal(word(m, 23999), 'prêt.');
  // a cue at "Ça" lands on piece 1's first sample, exactly
  assert.deepEqual(
    m.cueSamples([{ charStart: second, emo: 'proud' }]).map((g) => [g.sample, g.cue.emo, g.exact]),
    [[24000, 'proud', true]]
  );
  // the lit word never splits a surrogate pair: every lit span is a whole word
  for (let s = 0; s < 48000; s += 97) {
    const w = m.words[m.wordAt(s)];
    assert.ok(!/[\uD800-\uDBFF]$/.test(text.slice(w.start, w.end)));
  }
});

test('the spec example: cue times from the pieces (exact at a piece start, estimated inside) through the queue', () => {
  const WORDS =
    "The voice path is done and the marks now travel with the audio. Then the room road test failed again, which is just great. I'll fix it tonight, and after that everything is green.";
  const req = buildSpeechRequest(
    `${WORDS}\n<feel>\ncalm\n"Then the room road": frustrated\n"just great": frustrated sarcastic\n"I'll fix": determined\n"everything is green": proud\n</feel>`
  );
  assert.equal(req.text, WORDS);
  // the door's natural cuts: sentence 1 alone, sentences 2–3 in one piece
  const m = new SpeechMarks(req.text);
  const s2 = WORDS.indexOf('Then');
  m.addPiece({ charStart: 0, charEnd: s2 - 1, sample: 0, via: 'cpu' });
  m.addPiece({ charStart: s2, charEnd: WORDS.length, sample: 96000, via: 'cpu' });
  m.setReceived(96000 + (WORDS.length - s2) * 1500, true);
  const got = m.cueSamples(req.cues);
  assert.deepEqual(got.map((g) => [g.cue.emo, g.cue.stance, g.exact]), [
    ['calm', 'sincere', true],
    ['frustrated', 'sincere', true],
    ['frustrated', 'sarcastic', false],
    ['determined', 'sincere', false],
    ['proud', 'sincere', false],
  ]);
  assert.equal(got[1].sample, 96000); // "Then the room road" starts piece 2: exact
  near(got[2].sample, 96000 + (WORDS.indexOf('just great') - s2) * 1500, 1e-6); // inside: by the word's place
  // through the real queue on the media clock: each cue fires at its sample, stance with it
  const fired = [];
  const q = new MoodQueue({ fire: (e) => fired.push([e.emo, e.stance, e.t]), end() {} });
  q.enqueue(got.map((g) => ({ at_media_seconds: g.sample / 24000, emo: g.cue.emo, stance: g.cue.stance })));
  for (let t = 0; t < 12; t += 1 / 60) q.tick(t);
  assert.deepEqual(fired.map((f) => f.slice(0, 2)), [
    ['calm', 'sincere'],
    ['frustrated', 'sincere'],
    ['frustrated', 'sarcastic'],
    ['determined', 'sincere'],
    ['proud', 'sincere'],
  ]);
  fired.forEach((f, k) => near(f[2], got[k].sample / 24000));
});

test('a cue with no piece at its start (French in one piece): estimated inside the piece', () => {
  const m = new SpeechMarks(TEXT);
  m.addPiece({ charStart: 0, charEnd: TEXT.length, sample: 0 });
  m.setReceived(34 * 2000, true);
  const [g] = m.cueSamples([{ charStart: 19, emo: 'proud' }]);
  assert.equal(g.exact, false);
  near(g.sample, 19 * 2000);
});

test('out-of-order or backwards pieces are dropped', () => {
  const m = new SpeechMarks(TEXT);
  assert.equal(m.addPiece({ charStart: 0, charEnd: 18, sample: 0 }), true);
  assert.equal(m.addPiece({ charStart: 19, charEnd: 34, sample: 100 }), true);
  assert.equal(m.addPiece({ charStart: 0, charEnd: 5, sample: 200 }), false);
  assert.equal(m.addPiece({ charStart: 25, charEnd: 30, sample: 50 }), false);
  assert.equal(m.pieceCount, 2);
});

test('the caption window: a short sentence whole; a long one pages and keeps the lit word inside the budget', async () => {
  const { captionWindow } = await import('./speech-marks.ts');
  const text =
    'Each sentence carries its own start so the caption knows where it is even when the reply is very long and keeps going past two lines on a phone.';
  const m = new SpeechMarks(text);
  const sent = m.sentences[0];
  assert.equal(captionWindow(text, sent, m.words[3], 400), 0); // fits
  const budget = 60;
  let prev = -1;
  const starts = new Set();
  for (const w of m.words) {
    const s = captionWindow(text, sent, w, budget, prev);
    assert.ok(s <= w.start, 'the lit word is never before the window');
    assert.ok(w.end - s <= budget, `the lit word fits: ${w.end - s} ≤ ${budget}`);
    assert.ok(s === 0 || /\s/.test(text[s - 1]), 'the window starts on a word');
    starts.add(s);
    prev = s;
  }
  assert.ok(starts.size >= 2 && starts.size <= 4, `pages, not a shift per word (${starts.size} windows)`);
  // a seek back to the first word: back to the sentence start
  assert.equal(captionWindow(text, sent, m.words[0], budget, prev), 0);
});

test('VoiceMap: pauses from the PCM (≥ 100 ms of quiet), short gaps stay voice; any chunking', async () => {
  const { VoiceMap } = await import('./speech-marks.ts');
  const R = 24000;
  const tone = (sec) => Int16Array.from({ length: Math.round(sec * R) }, (_, i) => Math.round(8000 * Math.sin(i / 3)));
  const quiet = (sec) => new Int16Array(Math.round(sec * R));
  const parts = [tone(1), quiet(0.4), tone(0.5), quiet(0.06), tone(0.5), quiet(0.2)];
  const all = new Int16Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of parts) all.set(p, (o += p.length) - p.length);
  for (const chunk of [all.length, 4800, 479, 1]) {
    const v = new VoiceMap(R);
    for (let k = 0; k < all.length; k += chunk) v.push(all.subarray(k, k + chunk));
    v.finish();
    near(v.voicedTo(R) / R, 1, 1e-3); // the first second is voice
    near(v.voicedTo(1.4 * R) / R, 1, 0.021); // …then 0.4 s of pause adds nothing
    near(v.voicedTo(1.9 * R) / R, 1.5, 0.021);
    near(v.voicedTo(2.46 * R) / R, 2.06, 0.021); // a 60 ms gap counts as voice
    near(v.sampleAtVoiced(1.2 * R) / R, 1.6, 0.021); // 0.2 s into the second burst
  }
});

test('voiced mapping: the cursor holds through a pause and the next sentence lights when the voice comes back', async () => {
  const { VoiceMap } = await import('./speech-marks.ts');
  const R = 24000;
  // one piece, two sentences: 2 s of voice, a 1 s pause, 2 s of voice; 0.1 s lead and tail silence
  const text = 'One two three, four. Five six seven, eight.';
  const six = text.indexOf('Five');
  const segs = [[0.1, 2.1], [3.1, 5.1]];
  const pcm = new Int16Array(Math.round(5.2 * R));
  for (const [a, b] of segs) for (let i = Math.round(a * R); i < Math.round(b * R); i++) pcm[i] = Math.round(8000 * Math.sin(i / 3));
  for (const chunked of [false, true]) {
    const m = new SpeechMarks(text);
    const v = new VoiceMap(R);
    if (chunked) for (let k = 0; k < pcm.length; k += 1000) v.push(pcm.subarray(k, k + 1000));
    else v.push(pcm);
    v.finish();
    m.setVoice(v);
    m.addPiece({ charStart: 0, charEnd: text.length, sample: 0 });
    m.setReceived(pcm.length, true);
    const at = (sec) => {
      const i = m.wordAt(sec * R);
      return i < 0 ? null : text.slice(m.words[i].start, m.words[i].end);
    };
    assert.equal(at(0), null); // the reply's lead-in: nothing heard, nothing lit
    assert.equal(at(0.11), 'One'); // the voice onset (0.10 s): its first word
    assert.equal(at(2.05), 'four.');
    assert.equal(at(2.6), 'four.'); // the pause: no drift into the next sentence
    assert.equal(at(3.08), 'four.');
    assert.equal(at(3.11), 'Five'); // …which lights when the voice comes back
    near(m.sampleOf(six) / R, 3.1, 0.021);
    assert.equal(at(5.15), 'eight.');
  }
  // time-linear (no voice map) would have lit "Five" inside the pause
  const lin = new SpeechMarks(text);
  lin.addPiece({ charStart: 0, charEnd: text.length, sample: 0 });
  lin.setReceived(pcm.length, true);
  assert.ok(lin.sampleOf(six) / R < 2.6);
});

test('a cue inside one piece (French) lands where the voice resumes after its sentence break', async () => {
  const { VoiceMap } = await import('./speech-marks.ts');
  const R = 24000;
  const text = 'Le build est fini. Tous les tests passent.';
  const at = text.indexOf('Tous');
  const pcm = new Int16Array(4 * R);
  for (const [a, b] of [[0.05, 1.6], [2.3, 3.9]]) for (let i = Math.round(a * R); i < Math.round(b * R); i++) pcm[i] = Math.round(8000 * Math.sin(i / 3));
  const m = new SpeechMarks(text);
  const v = new VoiceMap(R);
  v.push(pcm);
  v.finish();
  m.setVoice(v);
  m.addPiece({ charStart: 0, charEnd: text.length, sample: 0 });
  m.setReceived(pcm.length, true);
  const [g] = m.cueSamples([{ charStart: at, emo: 'proud' }]);
  assert.equal(g.exact, false);
  near(g.sample / R, 2.3, 0.021);
});

test('real-Kokoro pause pattern (12-07 fixture): the long pause wins over a stop gap; a breath with no comma anchors its word', async () => {
  const { VoiceMap } = await import('./speech-marks.ts');
  const R = 24000;
  // piece 2 of the spec example, its voiced spans and silences as the Mac's Kokoro made them (seconds from
  // the piece start): lead-in to 0.27, comma pause before "which", a 0.10 s stop inside "just great",
  // the 0.58 s pause after "great.", a comma pause before "and", a 0.12 s gap later
  const text = "Then the room road test failed again, which is just great. I'll fix it tonight, and after that everything is green.";
  const voiced = [[0.27, 2.30], [2.46, 2.96], [3.06, 3.36], [3.94, 4.74], [5.06, 5.58], [5.70, 7.10]];
  const pcm = new Int16Array(Math.round(7.2 * R));
  for (const [a, b] of voiced) for (let i = Math.round(a * R); i < Math.round(b * R); i++) pcm[i] = Math.round(8000 * Math.sin(i / 3));
  const v = new VoiceMap(R);
  v.push(pcm);
  v.finish();
  const m = new SpeechMarks(text);
  m.setVoice(v);
  m.addPiece({ charStart: 0, charEnd: text.length, sample: 0 });
  m.setReceived(pcm.length, true);
  const at = (w) => m.sampleOf(text.indexOf(w)) / R;
  near(at("I'll"), 3.94, 0.021); // the 0.58 s pause, not the stop inside "just great"
  near(at('which'), 2.46, 0.021); // the comma, in its own sentence's span
  near(at('and after'), 5.06, 0.021);

  // piece 1: "…is done and the marks…" — a 0.30 s breath with no comma anchors "and"
  const t1 = 'The voice path is done and the marks now travel with the audio.';
  const p1 = new Int16Array(Math.round(4.0 * R));
  for (const [a, b] of [[0.28, 1.40], [1.70, 3.85]]) for (let i = Math.round(a * R); i < Math.round(b * R); i++) p1[i] = Math.round(8000 * Math.sin(i / 3));
  const v1 = new VoiceMap(R);
  v1.push(p1);
  v1.finish();
  const m1 = new SpeechMarks(t1);
  m1.setVoice(v1);
  m1.addPiece({ charStart: 0, charEnd: t1.length, sample: 0 });
  m1.setReceived(p1.length, true);
  near(m1.sampleOf(t1.indexOf('and')) / R, 1.70, 0.021);
  const w = m1.words[m1.wordAt(1.55 * R)];
  assert.equal(t1.slice(w.start, w.end), 'done'); // during the breath, the word before it stays lit
});

test('a piece that ends in silence (e.g. 0.45 s padding before the next piece): its words stay on its speech', async () => {
  const { VoiceMap } = await import('./speech-marks.ts');
  const R = 24000;
  const text = 'One two three four five. Six seven.';
  const second = text.indexOf('Six');
  // piece 0: 2 s of voice then 0.45 s of zeros; piece 1 starts at 2.45 s
  const pcm = new Int16Array(Math.round(3.45 * R));
  for (const [a, b] of [[0, 2.0], [2.45, 3.4]]) for (let i = Math.round(a * R); i < Math.round(b * R); i++) pcm[i] = Math.round(8000 * Math.sin(i / 3));
  const v = new VoiceMap(R);
  v.push(pcm);
  v.finish();
  const m = new SpeechMarks(text);
  m.setVoice(v);
  m.addPiece({ charStart: 0, charEnd: second - 1, sample: 0 });
  m.addPiece({ charStart: second, charEnd: text.length, sample: Math.round(2.45 * R) });
  m.setReceived(pcm.length, true);
  // "five." is the last 4 letters of 19 in piece 0: it starts at 15/19 of its 2 s of voice, not of 2.45 s
  near(m.sampleOf(text.indexOf('five')) / R, (15 / 19) * 2.0, 0.021);
  const lit = (sec) => {
    const w = m.words[m.wordAt(sec * R)];
    return text.slice(w.start, w.end);
  };
  assert.equal(lit(2.3), 'five.'); // the silence holds the last word
  assert.equal(lit(2.45), 'Six'); // the next piece's first sample: exact
});

test('onsetIn: the first 10 ms window above the threshold; no lead-in = 0; all quiet or too late = 0 (the first sample)', async () => {
  const { onsetIn } = await import('./speech-marks.ts');
  const R = 24000;
  const voice = (n, from = 0) => Int16Array.from({ length: n }, (_, i) => (i >= from ? Math.round(8000 * Math.sin(i / 3)) : 0));
  assert.equal(onsetIn(voice(R, Math.round(0.28 * R)), R), Math.round(0.28 * R)); // Kokoro's lead-in
  assert.equal(onsetIn(voice(R, 0), R), 0); // no silence
  assert.equal(onsetIn(new Int16Array(R), R), 0); // all quiet: the first sample
  assert.equal(onsetIn(Int16Array.from({ length: R }, (_, i) => (i % 2 ? 60 : -60)), R), 0); // a hiss under the threshold
  assert.equal(onsetIn(voice(R, Math.round(0.8 * R)), R), 0); // past the 0.6 s cap: a quiet word cannot push it late
  // inside the cap but mid-window: the window holding the first loud samples (10 ms granularity)
  const at = onsetIn(voice(R, 1234), R);
  assert.ok(at <= 1234 && 1234 - at < 240, String(at));
});

test('a piece starts when its voice does: the previous word holds through the lead-in, the cue fires with the word', async () => {
  const { VoiceMap } = await import('./speech-marks.ts');
  const R = 24000;
  const text = 'One two three. Four five six.';
  const second = text.indexOf('Four');
  // piece 0: lead-in 0.28 s, voice to 1.5 s; piece 1 from 1.5 s: lead-in 0.28 s, voice to 3.0 s
  const pcm = new Int16Array(Math.round(3.0 * R));
  for (const [a, b] of [[0.28, 1.5], [1.78, 3.0]]) for (let i = Math.round(a * R); i < Math.round(b * R); i++) pcm[i] = Math.round(8000 * Math.sin(i / 3));
  const v = new VoiceMap(R);
  v.push(pcm);
  v.finish();
  const m = new SpeechMarks(text);
  m.setVoice(v);
  m.addPiece({ charStart: 0, charEnd: second - 1, sample: 0 });
  m.addPiece({ charStart: second, charEnd: text.length, sample: Math.round(1.5 * R) });
  m.setReceived(pcm.length, true);
  const lit = (sec) => {
    const i = m.wordAt(Math.round(sec * R));
    return i < 0 ? null : text.slice(m.words[i].start, m.words[i].end);
  };
  assert.equal(lit(0.1), null); // the reply's own lead-in: nothing lit yet
  assert.equal(lit(0.28), 'One'); // its onset
  assert.equal(lit(1.5), 'three.'); // piece 2 has started, its voice has not: the previous word holds
  assert.equal(lit(1.77), 'three.');
  assert.equal(lit(1.78), 'Four'); // the onset, 0.28 s into the piece
  near(m.sampleOf(second) / R, 1.78, 1e-6);
  // cues: on piece 2's first word at its onset; on the reply's first word at the first sample (the card
  // opens with the planned feeling, no "speaking" flash)
  assert.deepEqual(
    m.cueSamples([{ charStart: 0, emo: 'calm' }, { charStart: second, emo: 'proud' }]).map((g) => [+(g.sample / R).toFixed(3), g.exact]),
    [[0, true], [1.78, true]]
  );
});

test('the onset is decided only when its audio is in: a streaming piece does not light early', async () => {
  const { VoiceMap } = await import('./speech-marks.ts');
  const R = 24000;
  const text = 'One two. Three four.';
  const second = text.indexOf('Three');
  const v = new VoiceMap(R);
  const m = new SpeechMarks(text);
  m.setVoice(v);
  m.addPiece({ charStart: 0, charEnd: second - 1, sample: 0 });
  v.push(Int16Array.from({ length: R }, (_, i) => Math.round(8000 * Math.sin(i / 3))));
  m.addPiece({ charStart: second, charEnd: text.length, sample: R });
  v.push(new Int16Array(Math.round(0.1 * R))); // piece 2's first 0.1 s: quiet so far
  m.setReceived(Math.round(1.1 * R));
  const w = m.words[m.wordAt(Math.round(1.05 * R))];
  assert.equal(text.slice(w.start, w.end), 'two.'); // not "Three": its voice has not been heard
  v.push(Int16Array.from({ length: R }, (_, i) => Math.round(8000 * Math.sin(i / 3)))); // the voice comes at 1.1 s
  m.setReceived(Math.round(2.1 * R), true);
  v.finish();
  near(m.sampleOf(second) / R, 1.1, 0.011);
});

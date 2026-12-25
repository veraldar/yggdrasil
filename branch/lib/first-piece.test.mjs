// The deck's cut points in the "new" conversation. Run: node --test lib/first-piece.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { PieceCuts, endsSentence } = await import('./first-piece.ts');
const { FrameDecoder, encodeJsonFrame, FRAME_PIECE } = await import('./tts-frames.ts');

const TWO = 'First sentence here. Second one follows.';
const mark = (i, charStart, charEnd, sample, samples) => ({ i, charStart, charEnd, sample, via: 'cpu', ...(samples === undefined ? {} : { samples }) });

test('FP-U1 a door that says the length: the first piece is cut the moment its last sample is in', () => {
  const c = new PieceCuts(TWO);
  c.add(mark(0, 0, 20, 0, 1000), 0);
  assert.equal(c.bySentence, true);
  assert.equal(c.end(999), 0, 'not one sample early');
  assert.equal(c.end(1000), 1000);
});

test('FP-U2 an old door (no length): a piece is complete only at the next mark', () => {
  const c = new PieceCuts(TWO);
  c.add(mark(0, 0, 20, 0), 0);
  assert.equal(c.bySentence, true);
  assert.equal(c.end(1000), 0, 'its audio may not be all in');
  c.add(mark(1, 21, 40, 1000), 1000);
  assert.equal(c.end(1000), 1000);
  assert.equal(c.end(5000), 1000, 'the last one waits for the stream');
});

test('FP-U3 a long first sentence cut at a space is not a place to stop', () => {
  const text = 'This sentence is long enough that the door has to cut it somewhere in the middle of its words. Then it ends.';
  const c = new PieceCuts(text);
  c.add(mark(0, 0, 40, 0, 1000), 0);
  assert.equal(c.end(1000), 0);
  const stop = text.indexOf('words.') + 6;
  c.add(mark(1, 41, stop, 1000, 800), 1000);
  assert.equal(c.end(1800), 1800, 'both, together, up to the full stop');
});

test('FP-U4 what ends a sentence', () => {
  for (const [t, n] of [['Yes. No', 4], ['Really? "Yes." Then', 14], ['one line\nnext', 8], ['the whole text', 14], ['Wait… what', 5]]) assert.equal(endsSentence(t, n), true, JSON.stringify(t));
  for (const [t, n] of [['a list: one', 7], ['first, then', 6], ['cut here now', 8], ['version 3.5 is out', 9]]) assert.equal(endsSentence(t, n), false, JSON.stringify(t));
});

test('FP-U5 one piece over the whole text without a length: the old rule', () => {
  const c = new PieceCuts(TWO);
  c.add(mark(0, 0, TWO.length, 0), 0);
  assert.equal(c.bySentence, false);
  assert.equal(c.end(1e9), 0);
});

test('FP-U6 a mark whose sample count disagrees with what came: cut nowhere from then on', () => {
  const c = new PieceCuts(TWO);
  c.add(mark(0, 0, 20, 0, 1000), 0);
  c.add(mark(1, 21, 40, 1000, 500), 990);
  assert.equal(c.bySentence, false);
});

test('FP-U7 the length travels in the PIECE frame; junk is dropped', () => {
  const d = new FrameDecoder();
  const out = d.push(encodeJsonFrame(FRAME_PIECE, { i: 0, charStart: 0, charEnd: 4, sample: 0, via: 'cpu', samples: 77 }));
  assert.equal(out[0].piece.samples, 77);
  for (const bad of [-1, 1.5, '9', null]) {
    const [f] = new FrameDecoder().push(encodeJsonFrame(FRAME_PIECE, { i: 0, charStart: 0, charEnd: 4, sample: 0, via: 'cpu', samples: bad }));
    assert.equal('samples' in f.piece, false, String(bad));
  }
});

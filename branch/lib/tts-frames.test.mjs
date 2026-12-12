// The v1 frame decoder (voice cursor 12-07): any chunk split gives the same PCM and pieces.
// Run: node --test lib/tts-frames.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { FrameDecoder, encodeFrame, encodeJsonFrame, FRAME_PCM, FRAME_MARK, FRAME_PIECE } = await import('./tts-frames.ts');

const pcm = (n, seed) => Uint8Array.from({ length: n }, (_, k) => (k * 7 + seed) & 255);
const P0 = { i: 0, charStart: 0, charEnd: 18, sample: 0, via: 'cpu' };
const P1 = { i: 1, charStart: 19, charEnd: 34, sample: 10, via: 'cpu' };
const A = pcm(20, 1);
const B = pcm(15, 9); // odd: the caller's carry joins the halves
const cat = (...xs) => {
  const out = new Uint8Array(xs.reduce((a, x) => a + x.length, 0));
  let o = 0;
  for (const x of xs) out.set(x, (o += x.length) - x.length);
  return out;
};
const STREAM = cat(
  encodeJsonFrame(FRAME_PIECE, P0),
  encodeFrame(FRAME_PCM, A),
  encodeJsonFrame(FRAME_MARK, { i: 1, emo: 'proud', mood: 'done', sample: 10 }), // accepted, ignored
  encodeFrame(0x04, pcm(9, 3)), // unknown: skipped (kept free for word times)
  encodeFrame(FRAME_PCM, new Uint8Array(0)), // empty PCM: harmless
  encodeJsonFrame(FRAME_PIECE, P1),
  encodeFrame(FRAME_PCM, B)
);

function decodeAll(chunks) {
  const d = new FrameDecoder();
  const pcmOut = [];
  const pieces = [];
  const order = [];
  for (const c of chunks) {
    for (const f of d.push(c)) {
      if (f.type === 'pcm') {
        pcmOut.push(...f.data);
        if (f.data.length) order.push('pcm');
      } else {
        pieces.push(f.piece);
        order.push(`piece${f.piece.i}`);
      }
    }
  }
  return { pcm: Uint8Array.from(pcmOut), pieces, order: order.filter((x, k) => x !== order[k - 1]), d };
}

test('whole stream: PCM concatenated, two pieces, MARK and unknown types skipped', () => {
  const r = decodeAll([STREAM]);
  assert.deepEqual(r.pcm, cat(A, B));
  assert.deepEqual(r.pieces, [P0, P1]);
  assert.deepEqual(r.order, ['piece0', 'pcm', 'piece1', 'pcm']);
  assert.equal(r.d.pcmBytes, A.length + B.length);
  assert.equal(r.d.pieces, 2);
});

test('split at EVERY byte position (two chunks), and one byte at a time: identical result', () => {
  const want = decodeAll([STREAM]);
  for (let k = 0; k <= STREAM.length; k++) {
    const r = decodeAll([STREAM.subarray(0, k), STREAM.subarray(k)]);
    assert.deepEqual(r.pcm, want.pcm, `split at ${k}`);
    assert.deepEqual(r.pieces, want.pieces, `split at ${k}`);
    assert.deepEqual(r.order, want.order, `split at ${k}`);
  }
  const bytes = Array.from(STREAM, (b) => Uint8Array.of(b));
  const r = decodeAll(bytes);
  assert.deepEqual(r.pcm, want.pcm);
  assert.deepEqual(r.pieces, want.pieces);
});

test('a piece always comes out before the PCM after it, at every split', () => {
  for (let k = 1; k < STREAM.length; k++) {
    const d = new FrameDecoder();
    let pcmBefore = 0;
    let seenP1At = -1;
    for (const c of [STREAM.subarray(0, k), STREAM.subarray(k)]) {
      for (const f of d.push(c)) {
        if (f.type === 'pcm') pcmBefore += f.data.length;
        else if (f.piece.i === 1) seenP1At = pcmBefore;
      }
    }
    assert.equal(seenP1At, A.length, `split ${k}: piece 1 lands after exactly A's bytes`);
  }
});

test('a malformed PIECE is dropped, the stream goes on', () => {
  const s = cat(
    encodeFrame(FRAME_PIECE, new TextEncoder().encode('{not json')),
    encodeJsonFrame(FRAME_PIECE, { i: 2, charStart: 5, charEnd: 2, sample: 0 }), // end before start
    encodeJsonFrame(FRAME_PIECE, { i: 3, charStart: 0, charEnd: 2, sample: -1 }),
    encodeFrame(FRAME_PCM, A)
  );
  const r = decodeAll([s]);
  assert.deepEqual(r.pieces, []);
  assert.deepEqual(r.pcm, A);
});

test('a corrupt header throws (no v1 stream carries a 4 GB frame)', () => {
  const d = new FrameDecoder();
  assert.throws(() => d.push(Uint8Array.of(1, 255, 255, 255, 255)), /too large/);
});

test('UTF-8 in a piece JSON split mid-character still parses', () => {
  const p = { i: 0, charStart: 0, charEnd: 3, sample: 0, via: 'gpü' };
  const s = encodeJsonFrame(FRAME_PIECE, p);
  for (let k = 0; k <= s.length; k++) assert.deepEqual(decodeAll([s.subarray(0, k), s.subarray(k)]).pieces, [p]);
});

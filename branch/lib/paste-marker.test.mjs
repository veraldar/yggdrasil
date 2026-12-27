// The paste marker: insertion at the caret, removal with renumbering, splitting for the bubble.
// Run: node --test lib/paste-marker.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { insertMarkers, removeMarker, splitMarkers, withoutMarkers } from './paste-marker.ts';

test('inserted at the caret, spaced from the words around it', () => {
  const r = insertMarkers('look at this', 7, 1, 1); // after "look at"
  assert.equal(r.text, 'look at 📷 image 1 this');
  assert.equal(r.caret, 'look at 📷 image 1'.length); // right after the marker
});

test('caret in the middle of a word run: blank on both sides', () => {
  const r = insertMarkers('abcdef', 3, 1, 1);
  assert.equal(r.text, 'abc 📷 image 1 def');
  assert.equal(r.caret, 'abc 📷 image 1 '.length);
});

test('caret beside a blank: no doubled blank', () => {
  assert.equal(insertMarkers('see now', 4, 2, 1).text, 'see 📷 image 2 now');
  assert.equal(insertMarkers('see ', 4, 2, 1).text, 'see 📷 image 2 ');
});

test('empty draft: just the marker and a blank; caret after it', () => {
  const r = insertMarkers('', 0, 1, 1);
  assert.deepEqual(r, { text: '📷 image 1 ', caret: '📷 image 1 '.length });
});

test('no caret (selectionStart unavailable) or out of range: the end', () => {
  assert.equal(insertMarkers('hello', null, 1, 1).text, 'hello 📷 image 1 ');
  assert.equal(insertMarkers('hello', undefined, 1, 1).text, 'hello 📷 image 1 ');
  assert.equal(insertMarkers('hello', 99, 1, 1).text, 'hello 📷 image 1 ');
});

test('two images pasted at once: numbered on, side by side', () => {
  assert.equal(insertMarkers('a b', 1, 3, 2).text, 'a 📷 image 3 📷 image 4 b');
});

test('count 0 changes nothing', () => {
  assert.deepEqual(insertMarkers('x', 0, 1, 0), { text: 'x', caret: 0 });
});

test('removing an image takes its marker and renumbers the ones after', () => {
  const t = 'one 📷 image 1 two 📷 image 2 three 📷 image 3';
  assert.equal(removeMarker(t, 2), 'one 📷 image 1 two three 📷 image 2');
  assert.equal(removeMarker(t, 1), 'one two 📷 image 1 three 📷 image 2');
  assert.equal(removeMarker(t, 3), 'one 📷 image 1 two 📷 image 2 three');
});

test('removing an image whose marker the user already deleted still renumbers', () => {
  assert.equal(removeMarker('a 📷 image 2', 1), 'a 📷 image 1');
  assert.equal(removeMarker('plain', 1), 'plain');
});

test('marker alone in the draft goes with its blank', () => {
  assert.equal(removeMarker('📷 image 1', 1), '');
  assert.equal(removeMarker('x 📷 image 1', 1), 'x');
});

test('insert then remove round-trips', () => {
  const r = insertMarkers('before after', 7, 1, 1);
  assert.equal(removeMarker(r.text, 1), 'before after');
});

test('splitMarkers: thumbnails at the markers, the rest prose', () => {
  const { pieces, used } = splitMarkers('top 📷 image 1 mid 📷 image 2 end', 2);
  assert.deepEqual(pieces, [
    { text: 'top ' },
    { img: 0 },
    { text: ' mid ' },
    { img: 1 },
    { text: ' end' },
  ]);
  assert.deepEqual([...used], [0, 1]);
});

test('splitMarkers: a marker naming no image stays prose; no markers = one piece', () => {
  assert.deepEqual(splitMarkers('see 📷 image 3', 1).pieces, [{ text: 'see 📷 image 3' }]);
  assert.deepEqual(splitMarkers('see 📷 image 0', 1).pieces, [{ text: 'see 📷 image 0' }]);
  const none = splitMarkers('hello', 2);
  assert.deepEqual(none.pieces, [{ text: 'hello' }]);
  assert.equal(none.used.size, 0);
});

test('splitMarkers: an image with no marker is not in used (it falls back to the end)', () => {
  assert.deepEqual([...splitMarkers('a 📷 image 2', 2).used], [1]);
});

test('withoutMarkers: a recalled message loses its markers and their blanks', () => {
  assert.equal(withoutMarkers('look 📷 image 1 here'), 'look here');
  assert.equal(withoutMarkers('📷 image 1 📷 image 2 what'), 'what');
  assert.equal(withoutMarkers('plain'), 'plain');
});

// until 12-27 the marker was `[image N]`: stored messages and drafts still carry it
test('the old bracketed marker still places, renumbers and leaves; it is never shown', () => {
  assert.deepEqual(splitMarkers('top [image 1] end', 1).pieces, [{ text: 'top ' }, { img: 0 }, { text: ' end' }]);
  assert.deepEqual(splitMarkers('see [image 3]', 1).pieces, [{ text: 'see image 3' }]);
  assert.equal(removeMarker('one [image 1] two [image 2]', 1), 'one two 📷 image 1');
  assert.equal(withoutMarkers('look [image 1] here'), 'look here');
});

test('a digit typed after a marker is not part of its number; "image 1" typed by hand is words', () => {
  const r = insertMarkers('', 0, 1, 1);
  assert.deepEqual([...splitMarkers(r.text + '3 pears', 1).used], [0]);
  assert.equal(splitMarkers('in image 1 the sky', 1).used.size, 0);
});

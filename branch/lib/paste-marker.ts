/** Where a pasted image sits in the message (owner 12-16: "when I paste an image it should show
 *  in the message where the image was pasted, where the cursor was, so the agent knows where the
 *  image was referenced"). Pasting inserts a plain-text marker `📷 image N` at the caret; N is the
 *  image's place among the message's image attachments (the Nth image ref), so the agent reads the
 *  marker in the text, the file rides as a ref, and the bubble puts the thumbnail at the marker.
 *  It was `[image N]` until 12-27 (owner: no brackets in the chat); stored messages and drafts still
 *  carry that form, so both are read and only the new one is written. The picture sign keeps the marker
 *  apart from the words "image 1" typed by hand. No node imports — it runs on the phone. */

export const imageMarker = (n: number) => `📷 image ${n}`;

const MARKER = '(?:\\[image (\\d+)\\]|📷 image (\\d+))';
const MARKER_G = new RegExp(MARKER, 'g');
const numberOf = (m: RegExpMatchArray) => Number(m[1] ?? m[2]);

/** Insert the markers for images `from` … `from+count-1` at `caret` (null/undefined/out of range → the
 *  end). One space is kept between a marker and a word next to it — at the end of the draft too, so a
 *  digit typed next is not read into the marker's number. Returns the new text and the caret after it. */
export function insertMarkers(
  text: string,
  caret: number | null | undefined,
  from: number,
  count: number
): { text: string; caret: number } {
  if (count <= 0) return { text, caret: caret ?? text.length };
  const at = typeof caret === 'number' && caret >= 0 && caret <= text.length ? caret : text.length;
  const before = text.slice(0, at);
  const after = text.slice(at);
  const marks = Array.from({ length: count }, (_, i) => imageMarker(from + i)).join(' ');
  const lead = before && !/\s$/.test(before) ? ' ' : '';
  const trail = /^\s/.test(after) ? '' : ' ';
  const ins = lead + marks + trail;
  return {
    text: before + ins + after,
    caret: before.length + lead.length + marks.length + trail.length,
  };
}

/** Image `n` was taken out of the message: its marker (first occurrence) goes, one space with it,
 *  and the markers of the images after it move down by one, so marker N stays the Nth image. */
export function removeMarker(text: string, n: number): string {
  const mark = [...text.matchAll(MARKER_G)].find((m) => numberOf(m) === n);
  let out = text;
  if (mark) {
    let a = mark.index;
    let b = a + mark[0].length;
    // take one neighbouring blank with it, so words do not end up double-spaced
    if (b < out.length && out[b] === ' ') b++;
    else if (a > 0 && out[a - 1] === ' ') a--;
    out = out.slice(0, a) + out.slice(b);
  }
  return out.replace(MARKER_G, (all, old, now) => {
    const k = Number(old ?? now);
    return k > n ? imageMarker(k - 1) : all;
  });
}

/** The text without its markers (a recalled message has no pictures with it). */
export function withoutMarkers(text: string): string {
  return text
    .replace(new RegExp(` ?${MARKER}`, 'g'), '')
    .replace(/^ +/, '')
    .trim();
}

/** A message's text cut at its markers: prose pieces and `img` pieces (0-based index into the
 *  message's images). Only markers that name an image the message has count; any other
 *  marker stays prose, without its brackets. `used` = images that got a marker (the rest fall back to the end). */
export type MarkedPiece = { text: string } | { img: number };
export function splitMarkers(
  text: string,
  imageCount: number
): { pieces: MarkedPiece[]; used: Set<number> } {
  const pieces: MarkedPiece[] = [];
  const prose = (s: string) => pieces.push({ text: s.replace(/\[(image \d+)\]/g, '$1') });
  const used = new Set<number>();
  let last = 0;
  for (const m of text.matchAll(MARKER_G)) {
    const n = numberOf(m);
    if (n < 1 || n > imageCount) continue;
    if (m.index > last) prose(text.slice(last, m.index));
    pieces.push({ img: n - 1 });
    used.add(n - 1);
    last = m.index + m[0].length;
  }
  if (last < text.length) prose(text.slice(last));
  return { pieces, used };
}

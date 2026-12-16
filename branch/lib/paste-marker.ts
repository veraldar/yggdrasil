/** Where a pasted image sits in the message (owner 12-16: "when I paste an image it should show
 *  in the message where the image was pasted, where the cursor was, so the agent knows where the
 *  image was referenced"). Pasting inserts a plain-text marker `[image N]` at the caret; N is the
 *  image's place among the message's image attachments (the Nth image ref), so the agent reads the
 *  marker in the text, the file rides as a ref, and the bubble puts the thumbnail at the marker.
 *  No node imports — it runs on the phone. */

export const imageMarker = (n: number) => `[image ${n}]`;

const MARKER_G = /\[image (\d+)\]/g;

/** Insert the markers `[image from]` … `[image from+count-1]` at `caret` (null/undefined/out of
 *  range → the end). One space is kept between a marker and a word next to it. Returns the new
 *  text and the caret just after the last marker. */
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
  const trail = after && !/^\s/.test(after) ? ' ' : '';
  const ins = lead + marks + trail;
  return {
    text: before + ins + after,
    caret: before.length + lead.length + marks.length + trail.length,
  };
}

/** Image `n` was taken out of the message: its marker (first occurrence) goes, one space with it,
 *  and the markers of the images after it move down by one, so [image N] stays the Nth image. */
export function removeMarker(text: string, n: number): string {
  const mark = imageMarker(n);
  const i = text.indexOf(mark);
  let out = text;
  if (i >= 0) {
    let a = i;
    let b = i + mark.length;
    // take one neighbouring blank with it, so words do not end up double-spaced
    if (b < out.length && out[b] === ' ') b++;
    else if (a > 0 && out[a - 1] === ' ') a--;
    out = out.slice(0, a) + out.slice(b);
  }
  return out.replace(MARKER_G, (all, d) => (Number(d) > n ? imageMarker(Number(d) - 1) : all));
}

/** The text without its markers (a recalled message has no pictures with it). */
export function withoutMarkers(text: string): string {
  return text
    .replace(/ ?\[image \d+\]/g, '')
    .replace(/^ +/, '')
    .trim();
}

/** A message's text cut at its markers: prose pieces and `img` pieces (0-based index into the
 *  message's images). Only markers that name an image the message has count; any other
 *  `[image N]` stays prose. `used` = images that got a marker (the rest fall back to the end). */
export type MarkedPiece = { text: string } | { img: number };
export function splitMarkers(
  text: string,
  imageCount: number
): { pieces: MarkedPiece[]; used: Set<number> } {
  const pieces: MarkedPiece[] = [];
  const used = new Set<number>();
  let last = 0;
  for (const m of text.matchAll(MARKER_G)) {
    const n = Number(m[1]);
    if (n < 1 || n > imageCount) continue;
    if (m.index > last) pieces.push({ text: text.slice(last, m.index) });
    pieces.push({ img: n - 1 });
    used.add(n - 1);
    last = m.index + m[0].length;
  }
  if (last < text.length) pieces.push({ text: text.slice(last) });
  return { pieces, used };
}

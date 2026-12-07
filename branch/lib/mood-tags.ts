/** Mood tags: the emotion protocol of the speaking skins (verdict vanta-emotion-transport, §3/§7).
 *
 *  A reply may carry inline tags — `[calm] [curious] [focused] [determined] [frustrated] [proud]
 *  [happy]`, case-insensitive. Anything else in brackets stays plain text; a tag inside code
 *  (fenced or inline) is never read. Pure module: no DOM, no imports — the chat renderer, the speech
 *  deck and the tests all use the same parse.
 *
 *    raw      the text as written (kept for the full-log view)
 *    display  raw minus tags (the chat bubble)
 *    speech   what is sent to the voice: tags gone, `clean` applied, segments joined by one space
 *    segments the speech cut at the tags: { text, emo, mood, charStart } — charStart indexes `speech`
 *
 *  Rules (§7.3): a tag in the middle of a sentence moves to the next sentence start (no later
 *  sentence: back to the start of its own); segments under ~60 characters merge forward and keep the
 *  first tag; an untagged lead has emo null (the skin keeps its current pose until the first tag). */

export const EMOS = ['calm', 'curious', 'focused', 'determined', 'frustrated', 'proud', 'happy'] as const;
export type Emo = (typeof EMOS)[number];
export type Mood = 'idle' | 'work' | 'deleg' | 'err' | 'done';

const MOOD_OF: Record<Emo, Mood> = {
  calm: 'idle',
  happy: 'idle',
  curious: 'work',
  focused: 'work',
  determined: 'deleg',
  frustrated: 'err',
  proud: 'done',
};

/** The base state of an emotion; null for anything unknown (the caller holds its current look). */
export function moodOf(emo: unknown): Mood | null {
  if (typeof emo !== 'string') return null;
  const k = emo.toLowerCase();
  return Object.prototype.hasOwnProperty.call(MOOD_OF, k) ? MOOD_OF[k as Emo] : null;
}

export type Segment = { text: string; emo: Emo | null; mood: Mood | null; charStart: number };
export type MoodParse = { raw: string; display: string; speech: string; segments: Segment[] };

export const MIN_SEGMENT_CHARS = 60;

const TAG = new RegExp(`\\[(${EMOS.join('|')})\\]`, 'gi');

/** [start, end) of every code region: fenced blocks (an unclosed fence runs to the end), then inline spans. */
function codeRanges(s: string): [number, number][] {
  const out: [number, number][] = [];
  const fence = /```/g;
  let m: RegExpExecArray | null;
  let open = -1;
  while ((m = fence.exec(s))) {
    if (open < 0) open = m.index;
    else {
      out.push([open, m.index + 3]);
      open = -1;
    }
  }
  if (open >= 0) out.push([open, s.length]);
  const inFence = (i: number) => out.some(([a, b]) => i >= a && i < b);
  const tick = /`/g;
  let from = -1;
  while ((m = tick.exec(s))) {
    if (inFence(m.index)) continue;
    if (from < 0) from = m.index;
    else {
      out.push([from, m.index + 1]);
      from = -1;
    }
  }
  return out;
}

type Hit = { start: number; end: number; emo: Emo };

function findTags(s: string): Hit[] {
  const code = codeRanges(s);
  const hits: Hit[] = [];
  TAG.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TAG.exec(s))) {
    const at = m.index;
    if (code.some(([a, b]) => at >= a && at < b)) continue;
    hits.push({ start: at, end: at + m[0].length, emo: m[1].toLowerCase() as Emo });
  }
  return hits;
}

/** [start, end) of every code region (fenced, an unclosed fence to the end; inline spans) */
export function codeSpans(s: string): [number, number][] {
  return typeof s === 'string' && s.includes('`') ? codeRanges(s) : [];
}

/** every tag outside code, in order: [start, end) in `s` and its emotion (the feel plan reads them as cues) */
export function moodTagHits(s: string): { start: number; end: number; emo: Emo }[] {
  return typeof s === 'string' && s.includes('[') ? findTags(s) : [];
}

/** s minus the tag spans; the space a tag leaves behind is closed ("a [calm] b" → "a b"). */
function removeSpans(s: string, hits: Hit[]): string {
  let out = '';
  let pos = 0;
  for (const h of hits) {
    out += s.slice(pos, h.start);
    pos = h.end;
    const before = out.length === 0 ? '\n' : out[out.length - 1];
    if (/[ \t\n]/.test(before) && (s[pos] === ' ' || s[pos] === '\t')) pos++;
  }
  return out + s.slice(pos);
}

/** The chat bubble's text: tags removed. `streaming` also hides a tag still being typed ("… [cal"). */
export function stripMoodTags(text: string, opts: { streaming?: boolean } = {}): string {
  if (typeof text !== 'string' || !text.includes('[')) return text;
  let out = removeSpans(text, findTags(text));
  if (opts.streaming) {
    const m = /\[([a-z]{0,10})$/i.exec(out);
    if (m && (m[1] === '' || EMOS.some((e) => e.startsWith(m[1].toLowerCase())))) out = out.slice(0, m.index).trimEnd();
  }
  return out;
}

/** Is a sentence starting at index i of s (after whitespace-skipping)? */
function atSentenceStart(s: string, i: number): boolean {
  let k = i - 1;
  while (k >= 0 && (s[k] === ' ' || s[k] === '\t')) k--;
  if (k < 0 || s[k] === '\n') return true;
  let c = s[k];
  while (k > 0 && /["'’”)\]*_]/.test(c)) c = s[--k]; // a closing quote/bracket after the stop
  return /[.!?…:;]/.test(c) || (k >= 0 && s[k] === '\n');
}

/** First index > i that starts a sentence (a stop, then whitespace, then a word; or a newline), else -1. */
function nextSentenceStart(s: string, i: number): number {
  const re = /(?:[.!?…]["'’”)\]*_]*[ \t]+|\n[ \t]*)(?=\S)/g;
  re.lastIndex = i;
  const m = re.exec(s);
  return m ? m.index + m[0].length : -1;
}

/** The start of the sentence containing i. */
function sentenceStartBefore(s: string, i: number): number {
  let best = 0;
  const re = /(?:[.!?…]["'’”)\]*_]*[ \t]+|\n[ \t]*)(?=\S)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s)) && m.index + m[0].length <= i) best = m.index + m[0].length;
  return best;
}

/** Parse a reply. `clean` (optional) is the speech deck's markdown cleaner, applied per segment. */
export function parseMoodTags(raw: string, opts: { clean?: (s: string) => string } = {}): MoodParse {
  const src = typeof raw === 'string' ? raw : '';
  const hits = findTags(src);
  const display = removeSpans(src, hits);
  const clean = opts.clean ?? ((s: string) => s.replace(/\s+/g, ' ').trim());

  if (!hits.length) {
    const t = clean(display).trim();
    return { raw: src, display, speech: t, segments: t ? [{ text: t, emo: null, mood: null, charStart: 0 }] : [] };
  }

  // cut points in `display` coordinates, each with its emo
  const cuts: { at: number; emo: Emo }[] = hits.map((h, k) => ({
    // the display offset of tag k: the tag-free length of everything before it
    at: removeSpans(src.slice(0, h.start), hits.slice(0, k)).length,
    emo: h.emo,
  }));
  // mid-sentence tags land on the next sentence start
  for (const c of cuts) {
    if (atSentenceStart(display, c.at)) continue;
    const nx = nextSentenceStart(display, c.at);
    c.at = nx >= 0 ? nx : sentenceStartBefore(display, c.at);
  }
  cuts.sort((a, b) => a.at - b.at); // stable: equal positions keep written order — the last one wins below

  // slice the display text at the cuts
  type Raw = { text: string; emo: Emo | null };
  const parts: Raw[] = [];
  let pos = 0;
  let emo: Emo | null = null;
  for (const c of cuts) {
    parts.push({ text: display.slice(pos, c.at), emo });
    pos = c.at;
    emo = c.emo;
  }
  parts.push({ text: display.slice(pos), emo });

  // clean each, drop the empty (a tag with nothing after it: the next tag takes over)
  const cleaned = parts
    .map((p) => ({ text: clean(p.text).trim(), emo: p.emo }))
    .filter((p) => p.text.length > 0);

  // merge short segments forward, keeping the first tag
  const merged: Raw[] = [];
  let carry: Raw | null = null;
  for (let i = 0; i < cleaned.length; i++) {
    const cur: Raw = carry ? { text: `${carry.text} ${cleaned[i].text}`, emo: carry.emo ?? cleaned[i].emo } : cleaned[i];
    carry = null;
    if (cur.text.length < MIN_SEGMENT_CHARS && i < cleaned.length - 1) carry = cur;
    else merged.push(cur);
  }

  let speech = '';
  const segments: Segment[] = merged.map((p) => {
    if (speech) speech += ' ';
    const seg: Segment = { text: p.text, emo: p.emo, mood: p.emo ? MOOD_OF[p.emo] : null, charStart: speech.length };
    speech += p.text;
    return seg;
  });
  return { raw: src, display, speech, segments };
}

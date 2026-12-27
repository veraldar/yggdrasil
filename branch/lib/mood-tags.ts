/** Mood tags: the emotion protocol of the speaking skins (verdict vanta-emotion-transport, §3/§7; voice
 *  cursor spec rev 6, "the feeling may arrive in any form").
 *
 *  A reply may carry inline tags, case-insensitive, read as a cue at their exact word and NEVER shown or
 *  spoken:
 *    [happy]                   one of the seven emotions, or a word that means one (EMO_SYNONYMS);
 *    [frustrated sarcastic]    …optionally followed by a stance ([sarcastic] alone: the stance only);
 *    [mood:happy] [mood: happy] [mood=happy] [emotion:happy] [feel:happy]   a KEYED tag, same words
 *                              (also "frustrated, sarcastic") — always taken out, even when its word is
 *                              unknown ([mood:wistful]: no cue, named in the deck's log);
 *    mood:happy                a keyed tag whose brackets an old speech shaping took off (stored replies
 *                              of voice turns before fix/mood-tag-forms; it also took the "=" out): a
 *                              word of the vocabulary right after the colon ("mood:" takes any word —
 *                              glm's own key), or after one space at a sentence start with a lowercase
 *                              key — "My mood: happy", "Set emotion=happy", "emotion:joy" stay prose.
 *  Besides the emotion (one of the seven: colours, state, voice) a tag keeps its FACE: the word as written
 *  ("sad", "smug"), which a skin with more faces than seven draws (contract 1.1 `mood.face`).
 *
 *  A bare [word] is a tag only when every word maps to the vocabulary — [1], [sic], [x] stay; so do
 *  links ([happy](url), [happy][ref]) and anything inside code (fenced or inline). Pure module: no DOM, no
 *  imports — the chat renderer, the speech deck and the tests all use the same parse.
 *
 *    raw      the text as written (kept for the full-log view)
 *    display  raw minus tags (the chat bubble)
 *    speech   what is sent to the voice: tags gone, `clean` applied, segments joined by one space
 *    segments the speech cut at the tags: { text, emo, mood, charStart } — charStart indexes `speech`
 *
 *  Rules (§7.3, the legacy segments): a tag in the middle of a sentence moves to the next sentence start
 *  (no later sentence: back to the start of its own); segments under ~60 characters merge forward and keep
 *  the first tag; an untagged lead has emo null (the skin keeps its current pose until the first tag). */

export const EMOS = ['calm', 'curious', 'focused', 'determined', 'frustrated', 'proud', 'happy'] as const;
export type Emo = (typeof EMOS)[number];
export type Mood = 'idle' | 'work' | 'deleg' | 'err' | 'done';
/** how the words are meant: sincere (the default), sarcastic, deadpan */
export const STANCES = ['sincere', 'sarcastic', 'deadpan'] as const;
export type Stance = (typeof STANCES)[number];

/** the words models write instead of the seven (glm: "playful", "informative"…): read as that emotion,
 *  in a tag and in a <feel> plan line alike */
export const EMO_SYNONYMS: Readonly<Record<string, Emo>> = {
  playful: 'happy',
  excited: 'happy',
  joyful: 'happy',
  cheerful: 'happy',
  delighted: 'happy',
  glad: 'happy',
  warm: 'happy',
  pleased: 'proud',
  accomplished: 'proud',
  satisfied: 'proud',
  interested: 'curious',
  inquisitive: 'curious',
  wondering: 'curious',
  serious: 'focused',
  concentrated: 'focused',
  attentive: 'focused',
  thoughtful: 'focused',
  resolute: 'determined',
  eager: 'determined',
  motivated: 'determined',
  confident: 'determined',
  annoyed: 'frustrated',
  irritated: 'frustrated',
  angry: 'frustrated',
  upset: 'frustrated',
  disappointed: 'frustrated',
  relaxed: 'calm',
  neutral: 'calm',
  peaceful: 'calm',
  gentle: 'calm',
  informative: 'calm',
  // 12-09: what qwen4 (home MAIN) and others plan in — the sad family is calm, the quiet group (no sad colour)
  hopeful: 'happy',
  grateful: 'happy',
  amused: 'happy',
  loving: 'happy',
  affectionate: 'happy',
  joyous: 'happy',
  elated: 'happy',
  enthusiastic: 'happy',
  upbeat: 'happy',
  cheery: 'happy',
  triumphant: 'proud',
  fulfilled: 'proud',
  surprised: 'curious',
  intrigued: 'curious',
  puzzled: 'curious',
  amazed: 'curious',
  fascinated: 'curious',
  analytical: 'focused',
  resolved: 'determined',
  committed: 'determined',
  decisive: 'determined',
  brave: 'determined',
  worried: 'frustrated',
  anxious: 'frustrated',
  nervous: 'frustrated',
  tense: 'frustrated',
  exasperated: 'frustrated',
  relieved: 'calm',
  serene: 'calm',
  tender: 'calm',
  reflective: 'calm',
  wistful: 'calm',
  nostalgic: 'calm',
  melancholy: 'calm',
  melancholic: 'calm',
  sad: 'calm',
  somber: 'calm',
  sombre: 'calm',
  solemn: 'calm',
  sorrowful: 'calm',
  // the faces a skin draws beyond the seven (Vanta's second head): each is read as one of the seven
  tired: 'calm',
  exhausted: 'calm',
  bored: 'calm',
  shy: 'calm',
  skeptical: 'curious',
  suspicious: 'curious',
  smug: 'proud',
  pride: 'proud',
  sly: 'determined',
  greed: 'determined',
  furious: 'frustrated',
  jealous: 'frustrated',
  envy: 'frustrated',
};
export const STANCE_SYNONYMS: Readonly<Record<string, Stance>> = { ironic: 'sarcastic', dry: 'deadpan' };

const MOOD_OF: Record<Emo, Mood> = {
  calm: 'idle',
  happy: 'idle',
  curious: 'work',
  focused: 'work',
  determined: 'deleg',
  frustrated: 'err',
  proud: 'done',
};

const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/** The base state of an emotion (one of the seven); null for anything unknown (the caller holds its current look). */
export function moodOf(emo: unknown): Mood | null {
  if (typeof emo !== 'string') return null;
  const k = emo.toLowerCase();
  return own(MOOD_OF, k) ? MOOD_OF[k as Emo] : null;
}

/** the emotion a word names: one of the seven or a synonym, any case; else null */
export function emoOf(word: unknown): Emo | null {
  if (typeof word !== 'string') return null;
  const k = word.toLowerCase();
  if (own(MOOD_OF, k)) return k as Emo;
  return own(EMO_SYNONYMS, k) ? EMO_SYNONYMS[k] : null;
}

/** the face a tag or a plan line asks of a skin: the emotion word as written, lowercased; with none, a stance that is more
 *  than sincere ("sarcastic", "deadpan": faces of their own); else nothing */
export function faceOf(emoWord: string | null, stance: Stance | null): string | undefined {
  return emoWord?.toLowerCase() ?? (stance && stance !== 'sincere' ? stance : undefined);
}

/** the stance a word names (sincere, sarcastic, deadpan, or a synonym), any case; else null */
export function stanceOf(word: unknown): Stance | null {
  if (typeof word !== 'string') return null;
  const k = word.toLowerCase();
  if ((STANCES as readonly string[]).includes(k)) return k as Stance;
  return own(STANCE_SYNONYMS, k) ? STANCE_SYNONYMS[k] : null;
}

export type Segment = { text: string; emo: Emo | null; mood: Mood | null; charStart: number };
export type MoodParse = { raw: string; display: string; speech: string; segments: Segment[] };

export const MIN_SEGMENT_CHARS = 60;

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

/** a tag in the text: [start, end), what it says (emo and/or stance; both null = an unknown keyed tag),
 *  and its words that mean nothing (named in the deck's log); `face` = faceOf what it says */
export type TagHit = { start: number; end: number; emo: Emo | null; stance: Stance | null; face?: string; unknown: string[] };

const KEYED = /^\s*(?:mood|emotion|feel)\s*[:=]\s*([\s\S]*)$/i;
const BRACKET = /\[([^[\]\n]{1,60})\]/g;
// the brackets taken off by an old speech shaping: "mood:happy", "emotion:proud", "mood: curious"
const BARE_KEYED = /(?<![\p{L}\p{N}_/.:=@#-])(mood|emotion|feel):([ \t]?)([A-Za-z]+)(?:(,?[ \t])([A-Za-z]+))?/giu;

/** what the words of a tag say: the first emotion, the first stance, the rest unknown */
function readWords(words: string[]): { emo: Emo | null; stance: Stance | null; face?: string; unknown: string[] } {
  let emo: Emo | null = null;
  let emoWord: string | null = null;
  let stance: Stance | null = null;
  const unknown: string[] = [];
  for (const w of words) {
    const e = emoOf(w);
    const st = stanceOf(w);
    if (e && !emo) [emo, emoWord] = [e, w];
    else if (st && !stance) stance = st;
    else unknown.push(w);
  }
  const face = faceOf(emoWord, stance);
  return { emo, stance, ...(face ? { face } : {}), unknown };
}

/** what a bracket's inside says as a tag; null = not a tag (stays text) */
function readBracket(inner: string): Omit<TagHit, 'start' | 'end'> | null {
  const keyed = KEYED.exec(inner);
  if (keyed) {
    const words = keyed[1]
      .split(/[\s,;/+&|]+/)
      .map((w) => w.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, ''))
      .filter(Boolean);
    const r = readWords(words);
    if (!words.length) r.unknown.push(keyed[1].trim() || '(empty)');
    return r;
  }
  // a bare tag: one or two words, every one in the vocabulary, at most one emotion and one stance
  const words = inner.trim().split(/[\s,]+/).filter(Boolean);
  if (!words.length || words.length > 2) return null;
  const r = readWords(words);
  return r.unknown.length ? null : r;
}

function findTags(s: string): TagHit[] {
  const code = codeRanges(s);
  const inCode = (at: number) => code.some(([a, b]) => at >= a && at < b);
  const hits: TagHit[] = [];
  BRACKET.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = BRACKET.exec(s))) {
    const at = m.index;
    const end = at + m[0].length;
    const tag = inCode(at) ? null : readBracket(m[1]);
    if (!tag) {
      BRACKET.lastIndex = at + 1;
      continue;
    }
    // a link is never a tag: [x](url), ![img], a reference link [x][ref] — unless the next bracket is a
    // tag too ("[calm][happy]"), or this one follows a tag
    const next = s[end] === '[' ? /^\[([^[\]\n]{1,60})\]/.exec(s.slice(end)) : null;
    const link =
      s[end] === '(' ||
      s[at - 1] === '!' ||
      (s[end] === '[' && !(next && readBracket(next[1]))) ||
      (s[at - 1] === ']' && hits[hits.length - 1]?.end !== at);
    if (link) continue;
    hits.push({ start: at, end, ...tag });
  }
  BARE_KEYED.lastIndex = 0;
  while ((m = BARE_KEYED.exec(s))) {
    const at = m.index;
    const [, key, space, word, sep, second] = m;
    const e = emoOf(word);
    const st = stanceOf(word);
    // a word outside the vocabulary: only right after "mood:" (glm's key; "emotion:joy" may be prose)
    if (!(e || st) && (space || key.toLowerCase() !== 'mood')) continue;
    // with a space after the colon it could be prose ("My mood: happy"): only a lowercase key at a sentence start
    if (space && (key !== key.toLowerCase() || !atSentenceStart(s, at))) continue;
    let end = at + key.length + 1 + space.length + word.length;
    let stance = st;
    if (second && !st && stanceOf(second)) {
      stance = stanceOf(second);
      end += (sep || '').length + second.length;
    }
    if (inCode(at) || hits.some((h) => at < h.end && end > h.start)) continue;
    const face = faceOf(e ? word : null, stance);
    hits.push({ start: at, end, emo: e, stance, ...(face ? { face } : {}), unknown: e || st ? [] : [word] });
  }
  return hits.sort((a, b) => a.start - b.start);
}

/** [start, end) of every code region (fenced, an unclosed fence to the end; inline spans) */
export function codeSpans(s: string): [number, number][] {
  return typeof s === 'string' && s.includes('`') ? codeRanges(s) : [];
}

const mayHaveTag = (s: string) => s.includes('[') || /(?:mood|emotion|feel):/i.test(s);

/** every tag outside code, in order: [start, end) in `s` and what it says (the speech deck reads them as cues) */
export function moodTagHits(s: string): TagHit[] {
  return typeof s === 'string' && mayHaveTag(s) ? findTags(s) : [];
}

/** s minus the tag spans; the space a tag leaves behind is closed ("a [calm] b" → "a b"). */
function removeSpans(s: string, hits: { start: number; end: number }[]): string {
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

const VOCAB = [...EMOS, ...STANCES, ...Object.keys(EMO_SYNONYMS), ...Object.keys(STANCE_SYNONYMS)];

/** a tag still being typed at the end of a streaming reply ("… [cal", "… [mood:pla", "… [mo") */
function typingTag(out: string): number {
  const m = /\[([^[\]\n]{0,60})$/.exec(out);
  if (!m) return -1;
  const c = m[1].toLowerCase();
  if (!c.trim()) return m.index;
  if (/^\s*(?:mood|emotion|feel)\s*[:=]/.test(c)) return m.index;
  if (/^[a-z]+$/.test(c) && ['mood', 'emotion', 'feel'].some((k) => k.startsWith(c))) return m.index;
  const words = c.trim().split(/[\s,]+/);
  if (words.length > 2) return -1;
  const last = words[words.length - 1];
  const done = words.slice(0, -1).every((w) => emoOf(w) || stanceOf(w));
  return done && (!last || VOCAB.some((v) => v.startsWith(last))) ? m.index : -1;
}

/** The chat bubble's text: tags removed. `streaming` also hides a tag still being typed ("… [mood:hap"). */
export function stripMoodTags(text: string, opts: { streaming?: boolean } = {}): string {
  if (typeof text !== 'string' || !mayHaveTag(text)) return text;
  let out = removeSpans(text, findTags(text));
  if (opts.streaming) {
    const at = typingTag(out);
    if (at >= 0) out = out.slice(0, at).trimEnd();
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

  if (!hits.some((h) => h.emo)) {
    const t = clean(display).trim();
    return { raw: src, display, speech: t, segments: t ? [{ text: t, emo: null, mood: null, charStart: 0 }] : [] };
  }

  // cut points in `display` coordinates, each with its emo
  // (a tag with no emotion — a stance alone, an unknown keyed word — is only taken out)
  const cuts: { at: number; emo: Emo }[] = hits.flatMap((h, k) =>
    h.emo
      ? [{ at: removeSpans(src.slice(0, h.start), hits.slice(0, k)).length, emo: h.emo }] // the display offset of tag k
      : []
  );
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

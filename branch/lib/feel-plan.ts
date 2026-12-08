/** The feeling track (voice cursor spec rev 4, "The two tracks"): how a spoken reply is MEANT, planned by
 *  the replying agent next to its words — never read off them, so it can agree with the words or
 *  contradict them (sarcasm). MAIN writes it after the words, as its own block, never shown or spoken:
 *
 *    <feel>
 *    calm                                    ← no quotes: the feeling from the first word
 *    "Then the room road": frustrated        ← a cue at the first of those words…
 *    "just great": frustrated sarcastic      ← …searched forward from the previous cue; a stance may follow
 *    </feel>
 *
 *  Seven emotions (lib/mood-tags.ts EMOS), three stances (sincere = default, sarcastic, deadpan); any
 *  other line, or a quote that is not in the reply, is dropped and reported. A cue lasts until the next.
 *  Pure module: the chat (strip), the speech deck (parse + place) and the tests share it. */
import { EMOS, type Emo, type Mood, codeSpans, moodOf, stripMoodTags } from '@/lib/mood-tags';

export const STANCES = ['sincere', 'sarcastic', 'deadpan'] as const;
export type Stance = (typeof STANCES)[number];
/** a cue on the spoken text: from `charStart` (UTF-16 index into the speech text) on, until the next */
export type Cue = { charStart: number; emo: Emo; mood: Mood; stance: Stance };
/** emo null = a stance change only: the feeling keeps the previous cue's emotion */
export type PlanLine = { quote: string | null; emo: Emo | null; stance: Stance };

const BLOCK = /<feel>([\s\S]*?)(?:<\/feel>|$)/gi;

/** every <feel> block outside code: [start, end) in `s` and its body (an unclosed one runs to the end) */
export function feelBlocks(s: string): { start: number; end: number; body: string }[] {
  if (typeof s !== 'string' || !/<feel>/i.test(s)) return [];
  const code = codeSpans(s);
  const out: { start: number; end: number; body: string }[] = [];
  BLOCK.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = BLOCK.exec(s))) {
    const at = m.index;
    if (code.some(([a, b]) => at >= a && at < b)) {
      BLOCK.lastIndex = at + 6;
      continue;
    }
    out.push({ start: at, end: at + m[0].length, body: m[1] });
  }
  return out;
}

/** THE FLATTENED PLAN (owner 12-08: "those words into the voice"). Before fix/feel-sanitize the brain's
 *  speech shaping turned a spoken reply's plan into words at its end — `<feel>` → `feel`, `</feel>` →
 *  `/feel`, lines joined, maybe cut mid-quote by the word cap:
 *    … green. feel calm "Each sentence": focused, informative "just great": sarcastic /feel
 *  Stored replies keep that form. It is found only as a TAIL that reads exactly like that from a bare
 *  `feel` to the end — at most 3 words, then `"words": word[, word]…` items, then `/feel` or the end —
 *  so prose ("I feel calm about it", "Stay calm, I'm happy to help") is never touched. Returns where it
 *  starts and the plan it held (one line per item, as a <feel> body), else null. */
export function degradedFeel(s: string): { start: number; body: string } | null {
  if (typeof s !== 'string' || !/\bfeel\b/i.test(s)) return null;
  const re = /(^|\s)feel(?=\s)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    const start = m.index + m[1].length;
    const body = flattenedBody(s.slice(start + 4));
    if (body !== null) return { start, body };
  }
  return null;
}

/** the plan of a flattened tail (after its `feel`), or null when the tail is not exactly one */
function flattenedBody(t: string): string | null {
  let i = 0;
  const n = t.length;
  const space = () => {
    while (i < n && /\s/.test(t[i])) i++;
  };
  const words = (): string[] => {
    const out: string[] = [];
    for (;;) {
      space();
      const w = /^[A-Za-z]+/.exec(t.slice(i));
      if (!w) break;
      out.push(w[0]);
      i += w[0].length;
      if (t[i] === ',') i++;
    }
    return out;
  };
  const lines: string[] = [];
  const head = words();
  if (head.length > 3) return null;
  if (head.length) lines.push(head.join(' '));
  let items = 0;
  let closed = false;
  for (;;) {
    space();
    if (i >= n) break;
    if (t.startsWith('/feel', i)) {
      i += 5;
      space();
      if (i < n) return null; // more text after the plan: not a tail
      closed = true;
      break;
    }
    if (t[i] !== '"') return null;
    const q = t.indexOf('"', i + 1);
    if (q < 0) break; // a quote cut by the word cap: that item is lost, the tail ends here
    const quote = t.slice(i + 1, q).trim();
    i = q + 1;
    space();
    if (t[i] !== ':') {
      if (i >= n) break; // cut after the quote
      return null;
    }
    i++;
    const w = words();
    if (!quote || !w.length) {
      if (i >= n) break; // cut after the colon
      return null;
    }
    lines.push(`"${quote}": ${w.join(' ')}`);
    items++;
  }
  // a plan, not prose: at least one "words": item, or a start feeling closed by /feel
  return items > 0 || (closed && head.length) ? lines.join('\n') : null;
}

/** the text without its feel plan (the chat bubble, the voice); `streaming` also hides a block's start
 *  still being typed ("… <fe"). The full log keeps the raw text. */
export function stripFeel(text: string, opts: { streaming?: boolean } = {}): string {
  if (typeof text !== 'string') return text;
  if (!text.includes('<')) {
    const d = degradedFeel(text); // a plan the speech shaping flattened (stored replies before the fix)
    return d ? text.slice(0, d.start).trimEnd() : text;
  }
  let out = text;
  const blocks = feelBlocks(text);
  if (blocks.length) {
    out = '';
    let pos = 0;
    for (const b of blocks) {
      out += text.slice(pos, b.start);
      pos = b.end;
    }
    out += text.slice(pos);
    if (!text.slice(blocks[blocks.length - 1].end).trim()) out = out.trimEnd(); // the plan closed the reply
  } else {
    const d = degradedFeel(text);
    if (d) out = text.slice(0, d.start).trimEnd();
  }
  if (opts.streaming) {
    const m = /<(?:f(?:e(?:e(?:l)?)?)?)?$/i.exec(out);
    if (m) out = out.slice(0, m.index).trimEnd();
  }
  return out;
}

/** what the chat bubble shows of a reply: the words only — no feel plan, no legacy tag */
export function chatText(text: string, opts: { streaming?: boolean } = {}): string {
  return stripMoodTags(stripFeel(text, opts), opts);
}

const isEmo = (w: string): w is Emo => (EMOS as readonly string[]).includes(w);
const isStance = (w: string): w is Stance => (STANCES as readonly string[]).includes(w);

/** the plan's lines; anything that is not `[“words”:] emotion [stance]` is dropped (and named) */
export function parseFeelBlock(body: string): { lines: PlanLine[]; dropped: string[] } {
  const lines: PlanLine[] = [];
  const dropped: string[] = [];
  for (const rawLine of String(body || '').split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const q = /^["“„«](.+?)["”“»]\s*:?\s*(.*)$/.exec(line);
    const quote = q ? q[1].trim() : null;
    const words = (q ? q[2] : line).toLowerCase().replace(/[,;.]+/g, ' ').split(/\s+/).filter(Boolean);
    // the first emotion and the first stance count; any other word is dropped (and named): glm writes
    // "informative", "inviting"… — never spoken, never a cue of its own
    const emo = words.find(isEmo) ?? null;
    const stance = words.find(isStance) ?? null;
    for (const w of words) if (w !== emo && w !== stance) dropped.push(`word "${w}"`);
    if ((!emo && !stance) || (q && !quote)) {
      dropped.push(line);
      continue;
    }
    lines.push({ quote, emo, stance: stance ?? 'sincere' });
  }
  return { lines, dropped };
}

/** the first place, at or after `from`, where `quote`'s words stand in `text` (case and spacing free,
 *  markdown marks ignored, starting on a word), else -1 */
export function findQuote(text: string, quote: string, from = 0): number {
  // an ellipsis in a quote ("the dark slot … are gone", glm writes ". . .") skips a few words
  const parts = quote
    .replace(/[*_`~]+/g, '')
    .split(/\s*(?:…|\.(?:\s*\.){2,})\s*/)
    .map((p) => p.trim().split(/\s+/).filter(Boolean))
    .filter((p) => p.length);
  if (!parts.length) return -1;
  const esc = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/['’]/g, "['’]");
  const body = parts.map((p) => p.map(esc).join('\\s+')).join('[\\s\\S]{1,160}?');
  const re = new RegExp(`(?<![\\p{L}\\p{N}])${body}`, 'giu');
  re.lastIndex = Math.max(0, from);
  const m = re.exec(text);
  return m ? m.index : -1;
}

/** the plan's cues on the spoken text: a line without quotes at 0, each quote searched forward from
 *  the previous cue; a quote not in the text is dropped. One cue per place (the later line wins). */
export function placeCues(speech: string, lines: PlanLine[]): { cues: Cue[]; dropped: string[] } {
  const cues: Cue[] = [];
  const dropped: string[] = [];
  let from = 0;
  let lastEmo: Emo | null = null;
  for (const l of lines) {
    // a stance alone changes how the words are meant, not the emotion (none before it: nothing to keep)
    const emo: Emo | null = l.emo ?? lastEmo;
    if (!emo) {
      dropped.push(`${l.quote === null ? 'the start' : `"${l.quote}"`}: a stance with no emotion before it`);
      continue;
    }
    let at = 0;
    if (l.quote !== null) {
      at = findQuote(speech, l.quote, from);
      if (at < 0) {
        dropped.push(`"${l.quote}" is not in the reply`);
        continue;
      }
      from = at + 1;
    }
    cues.push({ charStart: at, emo, mood: moodOf(emo)!, stance: l.stance });
    lastEmo = emo;
  }
  return { cues: dedupe(cues), dropped };
}

/** ascending, one per place: the later of two cues on the same word wins */
export function dedupe(cues: Cue[]): Cue[] {
  const sorted = cues.map((c, k) => ({ c, k })).sort((a, b) => a.c.charStart - b.c.charStart || a.k - b.k);
  const out: Cue[] = [];
  for (const { c } of sorted) {
    if (out.length && out[out.length - 1].charStart === c.charStart) out[out.length - 1] = c;
    else out.push(c);
  }
  return out;
}

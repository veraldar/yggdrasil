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
export type PlanLine = { quote: string | null; emo: Emo; stance: Stance };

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

/** the text without its feel plan (the chat bubble, the voice); `streaming` also hides a block's start
 *  still being typed ("… <fe"). The full log keeps the raw text. */
export function stripFeel(text: string, opts: { streaming?: boolean } = {}): string {
  if (typeof text !== 'string' || !text.includes('<')) return text;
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
    const [emo, stance, ...rest] = words;
    if (!emo || !isEmo(emo) || (stance !== undefined && !isStance(stance)) || rest.length || (q && !quote)) {
      dropped.push(line);
      continue;
    }
    lines.push({ quote, emo, stance: (stance as Stance | undefined) ?? 'sincere' });
  }
  return { lines, dropped };
}

/** the first place, at or after `from`, where `quote`'s words stand in `text` (case and spacing free,
 *  markdown marks ignored, starting on a word), else -1 */
export function findQuote(text: string, quote: string, from = 0): number {
  const words = quote.replace(/[*_`~]+/g, '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return -1;
  const esc = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/['’]/g, "['’]"));
  const re = new RegExp(`(?<![\\p{L}\\p{N}])${esc.join('\\s+')}`, 'giu');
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
  for (const l of lines) {
    let at = 0;
    if (l.quote !== null) {
      at = findQuote(speech, l.quote, from);
      if (at < 0) {
        dropped.push(`"${l.quote}" is not in the reply`);
        continue;
      }
      from = at + 1;
    }
    cues.push({ charStart: at, emo: l.emo, mood: moodOf(l.emo)!, stance: l.stance });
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

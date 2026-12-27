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
 *  Seven emotions (lib/mood-tags.ts EMOS), three stances (sincere = default, sarcastic, deadpan), and the
 *  words that mean one of them (EMO_SYNONYMS: "playful" is happy); any other line, or a quote that is not
 *  in the reply, is dropped and reported. A cue lasts until the next.
 *  Pure module: the chat (strip), the speech deck (parse + place) and the tests share it. */
import { type Emo, type Mood, type Stance, codeSpans, emoOf, faceOf, moodOf, stanceOf, stripMoodTags } from '@/lib/mood-tags';

export { STANCES, type Stance } from '@/lib/mood-tags';
/** a cue on the spoken text: from `charStart` (UTF-16 index into the speech text) on, until the next.
 *  `face`: the model's own feeling word ("sad"), for a skin's face; `emo` is what colours and the voice go by */
export type Cue = { charStart: number; emo: Emo; mood: Mood; stance: Stance; face?: string };
/** emo null = a stance change only: the feeling keeps the previous cue's emotion. `then`: the later
 *  feelings of an in-line chain (`"words": calm → proud`), shared out over the quoted words */
export type PlanLine = { quote: string | null; emo: Emo | null; stance: Stance; face?: string; then?: Feeling[]; end?: true };
type Feeling = { emo: Emo | null; stance: Stance; face?: string };

// an arrow stands wherever ":" does (thor writes `"words" → calm`), and chains feelings (`calm → proud`)
const ARROW = /\s*(?:→|->|=>|⇒|⟶)\s*/;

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

/** the plan's lines; anything that is not `[“words”: | →] emotion [stance] [→ emotion [stance]]…` is
 *  dropped (and named) */
export function parseFeelBlock(body: string): { lines: PlanLine[]; dropped: string[] } {
  const lines: PlanLine[] = [];
  const dropped: string[] = [];
  for (const rawLine of String(body || '').split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    let q = /^["“„«](.+?)["”“»]\s*(?::|→|->|=>|⇒|⟶)?\s*(.*)$/.exec(line);
    // a feeling in quotes and nothing after it (qwen4 12-09: `"determined"`): that feeling, as a line
    // without quotes
    if (q && !q[2].trim() && (emoOf(q[1].trim()) || stanceOf(q[1].trim()))) q = null;
    const text = q ? q[2] : line.replace(/^["“„«]|["”“»]$/g, '');
    const quote = q ? q[1].trim() : null;
    // the first emotion and the first stance count (a synonym is read as its emotion: "informative" is
    // calm); any other word is dropped (and named): glm writes "inviting"… — never spoken, never a cue.
    // An arrow chains feelings: each part is read so
    const feelings: Feeling[] = [];
    for (const part of text.split(ARROW)) {
      const words = part.toLowerCase().replace(/[,;.]+/g, ' ').split(/\s+/).filter(Boolean);
      let emo: Emo | null = null;
      let emoWord: string | null = null;
      let stance: Stance | null = null;
      for (const w of words) {
        const e = emoOf(w);
        const st = stanceOf(w);
        if (e && !emo) [emo, emoWord] = [e, w];
        else if (st && !stance) stance = st;
        else dropped.push(`word "${w}"`);
      }
      const face = faceOf(emoWord, stance);
      if (emo || stance) feelings.push({ emo, stance: stance ?? 'sincere', ...(face ? { face } : {}) });
    }
    if (!feelings.length || (q && !quote)) {
      dropped.push(line);
      continue;
    }
    const [first, ...then] = feelings;
    const pl: PlanLine = then.length ? { quote, ...first, then } : { quote, ...first };
    // an unquoted line that says where: "happy at the end, deadpan as the close" (qwen4 12-09)
    if (!q && /\b(?:end|ending|close|closing|last|finally|final)\b/i.test(line)) pl.end = true;
    lines.push(pl);
  }
  return { lines, dropped };
}

/** the first place, at or after `from`, where `quote`'s words stand in `text` (case and spacing free,
 *  markdown marks ignored, starting on a word), else -1 */
export function findQuote(text: string, quote: string, from = 0): number {
  return findQuoteSpan(text, quote, from)?.[0] ?? -1;
}

/** findQuote's [start, end) in `text`, or null */
export function findQuoteSpan(text: string, quote: string, from = 0): [number, number] | null {
  // an ellipsis in a quote ("the dark slot … are gone", glm writes ". . .") skips a few words
  const parts = quote
    .replace(/[*_`~]+/g, '')
    .split(/\s*(?:…|\.(?:\s*\.){2,})\s*/)
    .map((p) => p.trim().split(/\s+/).filter(Boolean))
    .filter((p) => p.length);
  if (!parts.length) return null;
  const esc = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/['’]/g, "['’]");
  const body = parts.map((p) => p.map(esc).join('\\s+')).join('[\\s\\S]{1,160}?');
  const re = new RegExp(`(?<![\\p{L}\\p{N}])${body}`, 'giu');
  re.lastIndex = Math.max(0, from);
  const m = re.exec(text);
  return m ? [m.index, m.index + m[0].length] : null;
}

const SENTENCE = /(?:[.!?…]["'’”)\]*_]*\s+|\n\s*)(?=["'“(]?[\p{L}\p{N}])/gu;
const CLAUSE = /(?:[,;:]["'’”)]*\s+|\s+(?:—|–|--|-)\s+|—|–)(?=["'“(]?[\p{L}\p{N}])/gu;

/** every match end of `re` in (s, e) */
function startsIn(text: string, re: RegExp, s: number, e: number): number[] {
  const out: number[] = [];
  re.lastIndex = s;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) && m.index < e) {
    const at = m.index + m[0].length;
    if (at > s && at < e) out.push(at);
  }
  return out;
}

/** Where n feelings start in text[s, e): the first at s; then sentence k when the span has enough
 *  sentences; else each at the first clause start (after , ; : or a dash) at or past its share of the
 *  span (k/n) — no such clause: the last one before it, then the word the share falls in. Fewer than
 *  n places when the span is too short (the caller drops what has no room). */
export function sharePoints(text: string, s: number, e: number, n: number): number[] {
  if (n <= 1) return [s];
  const sentences = startsIn(text, SENTENCE, s, e);
  if (sentences.length >= n - 1) return [s, ...sentences.slice(0, n - 1)];
  const clauses = [...new Set([...sentences, ...startsIn(text, CLAUSE, s, e)])].sort((a, b) => a - b);
  const out = [s];
  for (let k = 1; k < n; k++) {
    const prev = out[out.length - 1];
    const share = s + ((e - s) * k) / n;
    const after = clauses.filter((c) => c > prev);
    let at = after.find((c) => c >= share) ?? after.filter((c) => c < share).pop();
    if (at === undefined) {
      // the word the share falls in (or the next one): never at or before the previous place
      let w = Math.floor(share);
      while (w > prev + 1 && !/\s/.test(text[w - 1])) w--;
      if (w <= prev || /\s/.test(text[w] ?? ' ') || !/\s/.test(text[w - 1] ?? ' ')) {
        const next = /(?<=\s)\S/g;
        next.lastIndex = Math.max(prev + 1, Math.floor(share));
        const m = next.exec(text);
        w = m ? m.index : e;
      }
      at = w < e ? w : undefined;
    }
    if (at === undefined) break;
    out.push(at);
  }
  return out;
}

// words that carry no meaning of their own for a loose quote match
const STOP = new Set(
  ('a an the and or but so to of in on at for with from by as is are was were be been being am do does did ' +
    'have has had will would can could should shall may might must i me my mine we us our you your it its this that ' +
    'these those he him his she her they them their there here then than just very too also not no yes up out off ' +
    'over again all any some one now still even really only own').split(' ')
);
const WORD = /[\p{L}\p{N}]+(?:['’]\p{L}+)?/gu;
const norm = (w: string) => w.toLowerCase().replace(/['’]\p{L}+$/u, '');
/** the same word, give or take an ending: fail/fails/failed, fix/fixed, test/tests */
function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  const [s, l] = a.length <= b.length ? [a, b] : [b, a];
  if (s.length >= 3 && l.startsWith(s) && l.length - s.length <= 3) return true;
  const n = Math.max(4, s.length - 2);
  return s.length >= 4 && s.slice(0, n) === l.slice(0, n);
}

/** A quote that is not in the reply word for word (qwen4 12-09 quoted "but the test failed" for its
 *  "the test fails"): the sentence, at or after `from`, that holds the most of its meaningful words — at
 *  least half — read from the clause where the first of them stands; [start, sentence end) or null. */
export function looseQuoteSpan(text: string, quote: string, from = 0): [number, number] | null {
  const want = [...new Set([...quote.matchAll(WORD)].map((m) => norm(m[0])).filter((w) => w.length > 1 && !STOP.has(w)))];
  if (!want.length) return null;
  const need = Math.max(1, Math.ceil(want.length / 2));
  const starts = [0, ...startsIn(text, SENTENCE, 0, text.length)];
  let best: { score: number; s: number; e: number; first: number } | null = null;
  for (let k = 0; k < starts.length; k++) {
    const s = starts[k];
    const e = k + 1 < starts.length ? starts[k + 1] : text.length;
    if (e <= from) continue;
    const hit = new Set<string>();
    let first = -1;
    for (const m of text.slice(Math.max(s, from), e).matchAll(WORD)) {
      const w = norm(m[0]);
      const x = want.find((x) => sameWord(w, x));
      if (!x) continue;
      hit.add(x);
      if (first < 0) first = Math.max(s, from) + m.index!;
    }
    if (hit.size >= need && (!best || hit.size > best.score)) best = { score: hit.size, s, e, first };
  }
  if (!best) return null;
  const b = best;
  const at = [b.s, ...startsIn(text, CLAUSE, b.s, b.first + 1)].filter((c) => c <= b.first && c >= from).pop() ?? b.first;
  return [at, b.e];
}

/** the plan's cues on the spoken text: the first line without quotes at 0, each quote searched forward
 *  from the previous cue — word for word, else loosely (looseQuoteSpan); a quote not in the text at all is
 *  dropped. A later line without quotes never takes the start back: it starts at the sentence after the
 *  previous cue (the last sentence when it says "at the end", "as the close"…). One cue per place (the
 *  later line wins). An in-line chain (`"words": calm → proud`, debian-box 12-09) shares the quoted words
 *  out (sharePoints); unquoted, the whole reply. */
export function placeCues(speech: string, lines: PlanLine[]): { cues: Cue[]; dropped: string[] } {
  const cues: Cue[] = [];
  const dropped: string[] = [];
  let from = 0;
  let lastEmo: Emo | null = null;
  let lastFace: string | undefined; // the face of the last feeling that named one of its own
  const put = (at: number, f: Feeling, where: string) => {
    // a stance alone changes how the words are meant, not the emotion (none before it: nothing to keep)
    const emo: Emo | null = f.emo ?? lastEmo;
    if (!emo) {
      dropped.push(`${where}: a stance with no emotion before it`);
      return;
    }
    const face = f.face ?? lastFace;
    cues.push({ charStart: at, emo, mood: moodOf(emo)!, stance: f.stance, ...(face ? { face } : {}) });
    lastEmo = emo;
    if (f.emo) lastFace = f.face;
  };
  for (const l of lines) {
    const where = l.quote === null ? (cues.length ? 'a line without quotes' : 'the start') : `"${l.quote}"`;
    let span: [number, number] = [0, speech.length];
    if (l.quote !== null) {
      let q = findQuoteSpan(speech, l.quote, from);
      if (!q) {
        q = looseQuoteSpan(speech, l.quote, from);
        if (q) dropped.push(`"${l.quote}" is not in the reply word for word: read at "${speech.slice(q[0], q[0] + 30)}"`);
      }
      if (!q) {
        dropped.push(`"${l.quote}" is not in the reply`);
        continue;
      }
      span = q;
      from = q[0] + 1;
    } else if (cues.length) {
      const prev = cues[cues.length - 1].charStart;
      const next = startsIn(speech, SENTENCE, prev, speech.length);
      const at = l.end ? next[next.length - 1] : next[0];
      if (at === undefined) {
        dropped.push(`${where}: no sentence left after the previous feeling`);
        continue;
      }
      span = [at, speech.length];
      from = at + 1;
    }
    const chain = [l, ...(l.then || [])];
    const at = chain.length > 1 ? sharePoints(speech, span[0], span[1], chain.length) : [span[0]];
    chain.forEach((f, k) => (k < at.length ? put(at[k], f, where) : dropped.push(`${where}: no room for feeling ${k + 1}`)));
  }
  // every quote missed and no line named the start: the plan's first feeling opens the reply (never a blank card)
  if (!cues.length && speech) {
    const f = lines.find((l) => l.emo);
    if (f) put(0, { emo: f.emo, stance: f.stance, face: f.face }, 'the start');
  }
  return { cues: dedupe(cues), dropped };
}

/** The cues of a reply's plan blocks. The last block counts (a plan is one block) — unless no line quotes
 *  any words and they name several feelings (loki 12-09: `<feel>calm</feel><feel>proud</feel>`, or one
 *  block `calm` / `proud`): then the feelings share the reply out in order, feeling k from sentence k
 *  (sharePoints). */
export function placePlan(speech: string, bodies: string[]): { cues: Cue[]; dropped: string[] } {
  const plans = bodies.map(parseFeelBlock);
  const lines = plans.flatMap((p) => p.lines);
  const anchored = lines.some((l) => l.quote !== null);
  const feelings = lines.flatMap((l) => [{ emo: l.emo, stance: l.stance, face: l.face } as Feeling, ...(l.then || [])]);
  if (anchored || feelings.length < 2) {
    const last = plans[plans.length - 1] ?? { lines: [], dropped: [] };
    const placed = placeCues(speech, last.lines);
    return { cues: placed.cues, dropped: [...last.dropped.map((l) => `plan line "${l}"`), ...placed.dropped] };
  }
  // read as one unquoted chain over the whole reply
  const placed = placeCues(speech, [{ quote: null, ...feelings[0], then: feelings.slice(1) }]);
  return { cues: placed.cues, dropped: [...plans.flatMap((p) => p.dropped).map((l) => `plan line "${l}"`), ...placed.dropped] };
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

/** What the speech deck sends to the voice, built from a reply's text (pure; tested).
 *  The voice gets the reply's words only: its feel plan (lib/feel-plan.ts) and any inline tag —
 *  [proud], [mood:happy], [emotion: curious], a bare mood:happy (lib/mood-tags.ts) — are never spoken,
 *  never a "bracket proud" or "mood happy". The cues come back beside the words. */
import { type Cue, dedupe, degradedFeel, feelBlocks, placePlan, stripFeel } from '@/lib/feel-plan';
import { type Emo, moodOf, moodTagHits } from '@/lib/mood-tags';

export const SPEECH_MAX_CHARS = 4000;
const MARK = '\uE000'; // a legacy tag's place, carried through the cleaning (private use: never in a reply)

/** the markdown the voice must not read aloud (code, links, tables, emphasis) */
export function cleanForSpeech(s: string): string {
  return s
    .replace(/```[\s\S]*?```/g, ' (code block) ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!?\[([^\]]*)\]\(([^)]*)\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/(\*\*|__|\*|_|~~)/g, '')
    .replace(/^\s*\|.*\|\s*$/gm, ' (table) ')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export type SpeechRequest = {
  /** the words the voice says */
  text: string;
  /** the feeling track on `text` (charStart = UTF-16 index): the <feel> plan, else the legacy tags at
   *  their exact word (never moved, never merged); empty = no plan, today's look */
  cues: Cue[];
  /** plan lines or quotes that were dropped (the deck logs them) */
  dropped: string[];
};

export function buildSpeechRequest(textNoMarkers: string): SpeechRequest {
  const raw = typeof textNoMarkers === 'string' ? textNoMarkers : '';
  const blocks = feelBlocks(raw);
  // a plan the brain's speech shaping flattened into words (stored replies before fix/feel-sanitize):
  // never spoken, and still read as the plan it was
  const flat = blocks.length ? null : degradedFeel(raw);
  const body = flat ? raw.slice(0, flat.start).trimEnd() : stripFeel(raw);
  // legacy tags: their place survives the cleaning as a mark, the tag itself is never spoken
  const hits = moodTagHits(body);
  let marked = '';
  let pos = 0;
  for (const h of hits) {
    marked += body.slice(pos, h.start) + MARK;
    pos = h.end;
  }
  marked += body.slice(pos);
  const cleaned = cleanForSpeech(marked);
  let text = '';
  const tagAt: number[] = [];
  for (let i = 0; i < cleaned.length; i++) {
    if (cleaned[i] !== MARK) {
      text += cleaned[i];
      continue;
    }
    tagAt.push(text.length);
    if (cleaned[i + 1] === ' ' && (!text || text.endsWith(' '))) i++; // "a [calm] b" reads "a b"
  }
  const lead = text.length - text.trimStart().length;
  text = text.slice(0, SPEECH_MAX_CHARS).trim();
  let cues: Cue[] = [];
  let dropped: string[] = [];
  if (blocks.length || flat) {
    const placed = placePlan(text, flat ? [flat.body] : blocks.map((b) => b.body));
    cues = placed.cues;
    dropped = placed.dropped;
  } else if (hits.length) {
    // each tag is a cue at its exact word; a stance alone keeps the emotion before it; a tag that names
    // nothing known is only taken out (and named)
    const placed: Cue[] = [];
    let lastEmo: Emo | null = null;
    let lastFace: string | undefined;
    hits.forEach((h, k) => {
      for (const w of h.unknown) dropped.push(`tag word "${w}"`);
      const emo = h.emo ?? lastEmo;
      if (tagAt[k] === undefined) return; // its mark went with the markdown around it (a link's text)
      if (!emo) {
        if (h.stance) dropped.push(`tag "${body.slice(h.start, h.end)}": a stance with no emotion before it`);
        return;
      }
      let at = Math.max(0, tagAt[k] - lead);
      while (at < text.length && text[at] === ' ') at++; // the tag's word
      const face = h.face ?? lastFace;
      placed.push({ charStart: at, emo, mood: moodOf(emo)!, stance: h.stance ?? 'sincere', ...(face ? { face } : {}) });
      lastEmo = emo;
      if (h.emo) lastFace = h.face;
    });
    cues = dedupe(placed);
  }
  return { text, cues: cues.filter((c) => c.charStart < text.length), dropped };
}

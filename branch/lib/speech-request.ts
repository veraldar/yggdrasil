/** What the speech deck sends to the voice, built from a reply's text (pure; tested).
 *
 *  The voice gets the reply with its [mood] tags stripped — never a "bracket proud" — plus, when the
 *  reply carries tags, the cut points `segments: [{emo, mood, charStart}]` into that same text, and
 *  `frames: true` (ask for the framed stream, lib/tts-frames.ts; an old wrapper ignores both and
 *  answers raw PCM). A reply with no tag is sent exactly as before: { text }. */
import { type Segment, parseMoodTags } from '@/lib/mood-tags';

export const SPEECH_MAX_CHARS = 4000;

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
  /** the words to speak (no tags) */
  text: string;
  /** the tagged reply's cut points into `text`; absent when the reply has no tag */
  segments?: { emo: string | null; mood: string | null; charStart: number }[];
  frames?: true;
  /** the parse the deck keeps for its mark table (not sent) */
  parsed: Segment[];
};

export function buildSpeechRequest(textNoMarkers: string): SpeechRequest {
  const p = parseMoodTags(textNoMarkers, { clean: cleanForSpeech });
  let text = p.speech;
  let segs = p.segments;
  if (text.length > SPEECH_MAX_CHARS) {
    text = text.slice(0, SPEECH_MAX_CHARS).trim();
    segs = segs
      .filter((s) => s.charStart < text.length)
      .map((s) => ({ ...s, text: s.text.slice(0, text.length - s.charStart) }));
  }
  const tagged = segs.some((s) => s.emo);
  if (!tagged) return { text, parsed: segs };
  return {
    text,
    segments: segs.map((s) => ({ emo: s.emo, mood: s.mood, charStart: s.charStart })),
    frames: true,
    parsed: segs,
  };
}

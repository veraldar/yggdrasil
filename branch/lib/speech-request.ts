/** What the speech deck sends to the voice, built from a reply's text (pure; tested).
 *  The voice gets the reply with its [mood] tags stripped — never a "bracket proud". */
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

/** `text` goes to the voice; `segments` (charStart indexes `text`) feed the skin's mood queue and are never sent */
export function buildSpeechRequest(textNoMarkers: string): { text: string; segments: Segment[] } {
  const p = parseMoodTags(textNoMarkers, { clean: cleanForSpeech });
  const text = p.speech.slice(0, SPEECH_MAX_CHARS).trim();
  return { text, segments: p.segments.filter((s) => s.charStart < text.length) };
}

/** The owner's words for states and emotions (plan §5): "confused" is curious, "angry" is
 *  frustrated, "working" is work, "file in" is in… Case, spaces, `-` and `_` do not matter. */
import { EMOS, type Emo } from '../mood-tags';
import { EXTRA_FACES, type Face, SKIN_STATES, type SkinState } from './types';

const norm = (w: string) => w.toLowerCase().replace(/[\s_-]+/g, '');

const STATE_WORDS: Record<string, SkinState> = {
  idle: 'idle',
  rest: 'idle',
  waiting: 'idle',
  work: 'work',
  working: 'work',
  busy: 'work',
  thinking: 'work',
  deleg: 'deleg',
  delegate: 'deleg',
  delegating: 'deleg',
  delegation: 'deleg',
  done: 'done',
  finished: 'done',
  complete: 'done',
  success: 'done',
  err: 'err',
  error: 'err',
  fail: 'err',
  failed: 'err',
  in: 'in',
  filein: 'in',
  fileinput: 'in',
  out: 'out',
  fileout: 'out',
  fileoutput: 'out',
};

const EMO_WORDS: Record<string, Emo> = {
  neutral: 'calm',
  confused: 'curious',
  skeptical: 'curious',
  serious: 'focused',
  smug: 'determined',
  playful: 'determined',
  angry: 'frustrated',
  furious: 'frustrated',
  pride: 'proud',
};
for (const e of EMOS) EMO_WORDS[e] = e;
for (const s of SKIN_STATES) STATE_WORDS[s] = s;
/** the drawn faces beyond the tags, by name (`envy-glare` = `envy_glare`) */
const FACE_WORDS: Record<string, Face> = Object.fromEntries(EXTRA_FACES.map((f) => [norm(f), f]));

export type Token =
  { kind: 'state'; state: SkinState } | { kind: 'emo'; emo: Emo } | { kind: 'face'; face: Face };

/** A word → a state, an emotion or a drawn face, or null when it is none of them. */
export function readToken(word: string): Token | null {
  const k = norm(word);
  if (Object.prototype.hasOwnProperty.call(STATE_WORDS, k))
    return { kind: 'state', state: STATE_WORDS[k] };
  if (Object.prototype.hasOwnProperty.call(EMO_WORDS, k)) return { kind: 'emo', emo: EMO_WORDS[k] };
  if (Object.prototype.hasOwnProperty.call(FACE_WORDS, k))
    return { kind: 'face', face: FACE_WORDS[k] };
  return null;
}

export const stateOf = (word: string): SkinState | null => {
  const t = readToken(word);
  return t?.kind === 'state' ? t.state : null;
};

export const emoOf = (word: string): Emo | null => {
  const t = readToken(word);
  return t?.kind === 'emo' ? t.emo : null;
};

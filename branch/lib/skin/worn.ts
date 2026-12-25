/** What the worn skin hands the rest of the app besides its stage (spec §6, §2.1): the skin's words for
 *  app strings and the voice its look speaks with. A tiny module-level store (no React in its core) so
 *  plain code — lib/speech.ts, the voice transport — reads it without a hook, and components subscribe
 *  with `useWord`. Everything here is cleared when the skin is (nothing is kept on this device). */
import { useSyncExternalStore } from 'react';
import keys from './words-keys.json';

/** the app strings a skin may re-word: the interface repo's kit/words-keys.json (spec §6), as it was copied here */
export const WORD_KEYS: readonly string[] = Object.keys(keys.keys);

export type WornVoice = { voice: string; speed?: number };
type State = { words: Record<string, string>; voice: WornVoice | null };

let state: State = { words: {}, voice: null };
const subs = new Set<() => void>();

/** the provider sets both (already cleaned: lib/skin/pack.ts cleanWords / voiceOf) */
export function setWorn(next: {
  words?: Record<string, string> | null;
  voice?: WornVoice | null;
}): void {
  const words = next.words ?? {};
  const voice = next.voice ?? null;
  const same =
    JSON.stringify(words) === JSON.stringify(state.words) &&
    JSON.stringify(voice) === JSON.stringify(state.voice);
  if (same) return;
  state = { words, voice };
  for (const f of subs) f();
}

/** the voice the worn look asks the speech door for (null: the app's own) */
export const wornVoice = (): WornVoice | null => state.voice;

/** `{ voice, speed }` for a speech request body, or nothing */
export function wornVoiceBody(): { voice?: string; speed?: number } {
  const v = state.voice;
  return v ? { voice: v.voice, ...(v.speed ? { speed: v.speed } : {}) } : {};
}

const subscribe = (f: () => void) => {
  subs.add(f);
  return () => {
    subs.delete(f);
  };
};

/** the skin's word for an app string key, else the app's own words */
export function useWord(key: string, fallback: string): string {
  return useSyncExternalStore(
    subscribe,
    () => state.words[key] ?? fallback,
    () => fallback
  );
}

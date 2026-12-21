import type { Snapshot } from './contract/snapshot';

/** The snapshot and the state rule are the contract's code, copied at a pin (lib/skin/contract/snapshot.ts, written
 *  by scripts/skin-pin.sh): the app builds its snapshot with the same file the kit tests against story.json. This
 *  file adds only what is the host's own: the text channel's contents (spec §4.4). */
export * from './contract/snapshot';

export function drawnText(s: Snapshot): { caption?: string; title?: string; asks?: string[] } {
  return s.text ?? {};
}

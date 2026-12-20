/** The snapshot the page publishes while a skin is worn (components/skin/skin-stage.tsx SkinFeed), read by
 *  the stage slots — the presence above MAIN's chat and the hands-free dock — so one snapshot feeds
 *  whichever frame is on screen. */
import { useSyncExternalStore } from 'react';
import type { Snapshot } from './snapshot';

let snap: Snapshot | null = null;
const subs = new Set<() => void>();

export function publishSnapshot(s: Snapshot | null): void {
  if (s === snap) return;
  snap = s;
  subs.forEach((f) => f());
}

const subscribe = (f: () => void) => {
  subs.add(f);
  return () => void subs.delete(f);
};

export const useSnapshot = (): Snapshot | null =>
  useSyncExternalStore(
    subscribe,
    () => snap,
    () => null
  );

/** which slots show a ready stage right now (the hands-free dock hides its mic bars only behind a ready one) */
export type Slot = 'presence' | 'dock' | 'home' | 'main';
const ready: Record<Slot, boolean> = { presence: false, dock: false, home: false, main: false };
const readySubs = new Set<() => void>();
export function setSlotReady(slot: Slot, v: boolean): void {
  if (ready[slot] === v) return;
  ready[slot] = v;
  readySubs.forEach((f) => f());
}
export const useSlotReady = (slot: Slot): boolean =>
  useSyncExternalStore(
    (f) => {
      readySubs.add(f);
      return () => void readySubs.delete(f);
    },
    () => ready[slot],
    () => false
  );

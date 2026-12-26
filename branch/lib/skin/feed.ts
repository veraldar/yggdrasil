/** The snapshot the page publishes while a skin is worn (components/skin/skin-stage.tsx SkinFeed), read by
 *  the stage slots — the header's figure, the hands-free dock, the full page — so one snapshot feeds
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
export type Slot = 'dock' | 'home' | 'main';
const ready: Record<Slot, boolean> = { dock: false, home: false, main: false };
const readySubs = new Set<() => void>();
export function setSlotReady(slot: Slot, v: boolean): void {
  if (ready[slot] === v) return;
  ready[slot] = v;
  readySubs.forEach((f) => f());
}
const subscribeReady = (f: () => void) => {
  readySubs.add(f);
  return () => void readySubs.delete(f);
};
export const useSlotReady = (slot: Slot): boolean =>
  useSyncExternalStore(
    subscribeReady,
    () => ready[slot],
    () => false
  );

/** which slots gave up on their stage (too slow, broken): the place it had closes again */
const off: Record<Slot, boolean> = { dock: false, home: false, main: false };
export function setSlotOff(slot: Slot, v: boolean): void {
  if (off[slot] === v) return;
  off[slot] = v;
  readySubs.forEach((f) => f());
}
export const useSlotOff = (slot: Slot): boolean =>
  useSyncExternalStore(
    subscribeReady,
    () => off[slot],
    () => false
  );

/** the empty circle in MAIN's text where a `main` stage shows its face outside hands-free (TextFigure → SkinMainLayer) */
let spot: HTMLElement | null = null;
const spotSubs = new Set<() => void>();
export function setFaceSpot(el: HTMLElement | null): void {
  if (el === spot) return;
  spot = el;
  spotSubs.forEach((f) => f());
}
const subscribeSpot = (f: () => void) => {
  spotSubs.add(f);
  return () => void spotSubs.delete(f);
};
/** the circle went elsewhere in the text (a new message, the keyboard): the element is the same one, its place is not */
const moveSubs = new Set<() => void>();
export const faceMoved = (): void => moveSubs.forEach((f) => f());
export const onFaceMoved = (f: () => void) => {
  moveSubs.add(f);
  return () => void moveSubs.delete(f);
};
export const useFaceSpot = (): HTMLElement | null =>
  useSyncExternalStore(
    subscribeSpot,
    () => spot,
    () => null
  );

'use client';

/** Recede (spec §5 `main`, `"recede": true`): while a reply is spoken the skin gets the screen. A host rule: the app's
 *  header, message list and composer fade away; the caption and the deck's own controls stay. The UI comes back
 *  within 250 ms on any tap on the screen or a key — and at the end of the reply. **That tap never stops the voice**,
 *  and in hands-free it never counts as the dock's "tap = send": the first tap only brings the UI back (`guard()` is
 *  true for a moment after it, and the dock's click handler checks it). The deck's own controls act as usual: the
 *  listener never prevents the event. */
import { useCallback, useEffect, useRef, useState } from 'react';

export const GUARD_MS = 700;

/** the listeners of one receded reply: the first tap or key brings the UI back (`onBack` once) and starts the guard
 *  window; the event itself is never touched (no preventDefault, no stopPropagation) */
export function createRecede(
  win: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>,
  onBack: () => void,
  now: () => number = Date.now
): { guard: () => boolean; stop: () => void } {
  let back = false;
  let stamp = -Infinity;
  const hit = () => {
    if (back) return;
    back = true;
    stamp = now();
    onBack();
  };
  win.addEventListener('pointerdown', hit, true);
  win.addEventListener('keydown', hit, true);
  return {
    guard: () => now() - stamp < GUARD_MS,
    stop: () => {
      win.removeEventListener('pointerdown', hit, true);
      win.removeEventListener('keydown', hit, true);
    },
  };
}

export function useRecede(on: boolean): { receded: boolean; guard: () => boolean } {
  const [back, setBack] = useState(false); // the owner brought the UI back during this reply
  const last = useRef<() => boolean>(() => false);
  useEffect(() => {
    setBack(false);
    if (!on) return;
    const c = createRecede(window, () => setBack(true));
    last.current = c.guard; // the guard outlives the reply: the tap that brought the UI back may be the reply's last
    return c.stop;
  }, [on]);
  const guard = useCallback(() => last.current(), []);
  return { receded: on && !back, guard };
}

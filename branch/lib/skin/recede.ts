'use client';

/** Recede (spec §5 `main`, `"recede": true`): while a reply is spoken the skin gets the screen. A host rule: the app's
 *  header, message list and composer fade away; the caption and the deck's own controls stay. The UI comes back
 *  within 250 ms on any tap on the screen or a key — and at the end of the reply. **That tap never stops the voice**,
 *  and in hands-free it never counts as the dock's "tap = send": the click that follows the bringing-back pointerdown
 *  is swallowed (capture phase, ~700 ms, everywhere except the deck's own controls, which act as usual), and
 *  `guard()` is true for the same moment for any handler that still looks. Between the sentences of one reply the
 *  speech phase dips (playing → loading/paused): the reply is "on" from its first playing phase until the phase is
 *  idle, so a tap that brought the UI back is not forgotten at a dip and the UI does not hide again. */
import { useCallback, useEffect, useRef, useState } from 'react';

export const GUARD_MS = 700;

const inDeck = (t: EventTarget | null): boolean =>
  typeof Element !== 'undefined' && t instanceof Element && !!t.closest('.oz-deck');

/** the listeners of one receded reply: the first tap or key brings the UI back (`onBack` once) and starts the guard
 *  window; the click after a tap is swallowed unless it is on the deck (`isDeck`); keys and the deck are never touched */
export function createRecede(
  win: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>,
  onBack: () => void,
  now: () => number = Date.now,
  isDeck: (t: EventTarget | null) => boolean = inDeck
): { guard: () => boolean; stop: () => void } {
  let back = false;
  let stamp = -Infinity;
  let swallow = false;
  const hit = (ev: Event) => {
    if (back) return;
    back = true;
    stamp = now();
    swallow = ev.type === 'pointerdown' && !isDeck(ev.target);
    onBack();
  };
  const click = (ev: Event) => {
    if (!swallow) return;
    swallow = false;
    if (now() - stamp >= GUARD_MS || isDeck(ev.target)) return;
    ev.preventDefault();
    ev.stopPropagation();
  };
  win.addEventListener('pointerdown', hit, true);
  win.addEventListener('keydown', hit, true);
  win.addEventListener('click', click, true);
  return {
    guard: () => now() - stamp < GUARD_MS,
    stop: () => {
      win.removeEventListener('pointerdown', hit, true);
      win.removeEventListener('keydown', hit, true);
      win.removeEventListener('click', click, true);
    },
  };
}

/** the reply is on from its first `playing` to `idle`: the dips between its sentences (loading, paused) keep it on */
export const nextActive = (active: boolean, eligible: boolean, phase: string): boolean =>
  !eligible || phase === 'idle' ? false : phase === 'playing' ? true : active;

/** `eligible`: a skin with `recede` is worn on MAIN's page; `phase`: the speech deck's phase. The reply is on from its
 *  first `playing` until `idle`; the owner's bringing-back tap holds for all of it. */
export function useRecede(
  eligible: boolean,
  phase: string
): { receded: boolean; guard: () => boolean } {
  const [active, setActive] = useState(false);
  useEffect(() => {
    setActive((a) => nextActive(a, eligible, phase));
  }, [eligible, phase]);
  const [back, setBack] = useState(false); // the owner brought the UI back during this reply
  const last = useRef<() => boolean>(() => false);
  useEffect(() => {
    setBack(false);
    if (!active) return;
    const c = createRecede(window, () => setBack(true));
    last.current = c.guard; // the guard outlives the reply: the tap that brought the UI back may be the reply's last
    return c.stop;
  }, [active]);
  const guard = useCallback(() => last.current(), []);
  return { receded: active && !back, guard };
}

'use client';

/** Recede (spec §5 `main`, `"recede": true`): while a reply is spoken the skin gets the screen. A host rule: the app's
 *  header, message list and composer fade away; the caption and the deck's own controls stay. The UI comes back
 *  within 250 ms on any tap on the screen or a key — and at the end of the reply. **That tap never stops the voice**,
 *  and in hands-free it never counts as the dock's "tap = send": the first tap only brings the UI back (`guard()` is
 *  true for a moment after it, and the dock's click handler checks it). The deck's own controls act as usual: the
 *  listener never prevents the event. */
import { useCallback, useEffect, useRef, useState } from 'react';

const GUARD_MS = 700;

export function useRecede(on: boolean): { receded: boolean; guard: () => boolean } {
  const [back, setBack] = useState(false); // the owner brought the UI back during this reply
  const backRef = useRef(false);
  const stamp = useRef(0);
  useEffect(() => {
    backRef.current = false;
    setBack(false);
    if (!on) return;
    const back = () => {
      if (backRef.current) return;
      backRef.current = true;
      stamp.current = Date.now();
      setBack(true);
    };
    window.addEventListener('pointerdown', back, true);
    window.addEventListener('keydown', back, true);
    return () => {
      window.removeEventListener('pointerdown', back, true);
      window.removeEventListener('keydown', back, true);
    };
  }, [on]);
  const guard = useCallback(() => Date.now() - stamp.current < GUARD_MS, []);
  return { receded: on && !back, guard };
}

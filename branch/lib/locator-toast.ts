'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

/** One copied locator, held for the page to toast: the tapped message's
 *  `mid` (its real `msg_…` id) and the session id the locator named. */
export type LocatorCopy = { mid: string; sid: string };

/** The copied locator a tap left behind, page-level so the toast reads the
 *  same event whatever message fired it (`clear` takes it back down). */
export function useLocatorToast(): {
  copy: LocatorCopy | null;
  show: (c: LocatorCopy) => void;
  clear: () => void;
} {
  const [copy, setCopy] = useState<LocatorCopy | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  const show = useCallback((c: LocatorCopy) => {
    setCopy(c);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopy(null), 2400);
  }, []);
  const clear = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopy(null), 0);
  }, []);
  return { copy, show, clear };
}

/** A block that an old address lands on (`…/settings#main`, `#models`) scrolls itself into view. What sits above it lands after the first
 *  paint and moves it: it is kept in view until the owner scrolls. */
import { useEffect } from 'react';

export function useHashHold(id: string): void {
  useEffect(() => {
    if (location.hash !== `#${id}`) return;
    let held = true;
    const stop = () => {
      held = false;
    };
    const go = () => {
      if (held && location.hash === `#${id}`) document.getElementById(id)?.scrollIntoView({ block: 'start' });
    };
    window.addEventListener('wheel', stop, { passive: true });
    window.addEventListener('touchstart', stop, { passive: true });
    go();
    const t = setInterval(go, 250);
    const end = setTimeout(() => clearInterval(t), 4000);
    return () => {
      clearInterval(t);
      clearTimeout(end);
      window.removeEventListener('wheel', stop);
      window.removeEventListener('touchstart', stop);
    };
  }, [id]);
}

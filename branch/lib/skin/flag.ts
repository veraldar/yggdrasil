/** Skins: the device's one override. A skin is worn when the root's snapshot names one (`skin` in the
 *  root, lib/skin/choice.ts); there is no flag to turn it on. This device can turn it OFF, for testing:
 *  `?skin=off` in the page URL (that page only), or the device key `oz-skin` set to `off`.
 *  Anything else in either place is ignored. `?skin=off` always wins; `?skin=<anything else>` clears
 *  the device key's `off` for that page (so a tester can look at the skin once). */

export const SKIN_KEY = 'oz-skin';

/** pure: the query string and the device key → is the skin turned off on this device? */
export function skinOff(search: string, deviceKey: string | null): boolean {
  let q: string | null = null;
  try {
    q = new URLSearchParams(search).get('skin');
  } catch {
    q = null;
  }
  if (q != null) return q.trim().toLowerCase() === 'off';
  return (deviceKey ?? '').trim().toLowerCase() === 'off';
}

/** the browser's answer (client only) */
export function currentSkinOff(): boolean {
  if (typeof window === 'undefined') return false;
  let key: string | null = null;
  try {
    key = localStorage.getItem(SKIN_KEY);
  } catch {
    /* private mode */
  }
  return skinOff(window.location.search, key);
}

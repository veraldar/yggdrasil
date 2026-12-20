/** Skins phase 0: which skin this device wears, if any. OFF by default.
 *  On with `?skin=mochi|deep|vanta` in the page URL, or the device key `oz-skin` (localStorage).
 *  `?skin=off` turns it off for that page even when the key is set. Unknown names are off. */

export type SkinKind = 'drawn' | 'live';
export type SkinId = 'mochi' | 'deep' | 'vanta';

export const SKIN_KEY = 'oz-skin';

/** presence = a 172 px stage above MAIN's chat; main = the whole page behind MAIN's UI (owner 12-20 19:34) */
export type SkinSlot = 'presence' | 'main';

export const SKINS: Record<SkinId, { kind: SkinKind; name: string; slot: SkinSlot }> = {
  mochi: { kind: 'drawn', name: 'Mochi', slot: 'presence' },
  deep: { kind: 'drawn', name: 'Deep', slot: 'presence' },
  vanta: { kind: 'live', name: 'Vanta', slot: 'main' },
};

const known = (s: string | null | undefined): SkinId | null =>
  s && Object.prototype.hasOwnProperty.call(SKINS, s) ? (s as SkinId) : null;

/** pure: the query string and the device key → the skin, or null */
export function skinFrom(search: string, deviceKey: string | null): SkinId | null {
  let q: string | null = null;
  try {
    q = new URLSearchParams(search).get('skin');
  } catch {
    q = null;
  }
  if (q != null) return known(q.trim().toLowerCase());
  return known(deviceKey?.trim().toLowerCase());
}

/** the browser's answer (client only) */
export function currentSkin(): SkinId | null {
  if (typeof window === 'undefined') return null;
  let key: string | null = null;
  try {
    key = localStorage.getItem(SKIN_KEY);
  } catch {
    /* private mode */
  }
  return skinFrom(window.location.search, key);
}

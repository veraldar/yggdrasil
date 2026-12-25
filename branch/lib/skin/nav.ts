/** The one walk (addendum 14, ruling Q): a tap on a root opens its MAIN, whatever skin it wears, none included;
 *  `sessions` on MAIN pushes the list; the MAIN bar on that list goes BACK when MAIN is the entry before it, else it
 *  pushes — so back, back, back from a session is: list, MAIN, root list. */

const KEY = 'oz-list-from-main';
const set = (v: string | null) => {
  try {
    if (v) sessionStorage.setItem(KEY, v);
    else sessionStorage.removeItem(KEY);
  } catch {
    /* private mode: the bar pushes, as it always did */
  }
};

/** the `sessions` key was tapped on MAIN: the entry before the list is MAIN */
export const markListFromMain = () => set('1');
/** the owner is somewhere else than that pair now (MAIN's page mounted, or a root was tapped) */
export const clearListFromMain = () => set(null);
/** the MAIN bar on the list: true = MAIN is the previous entry (go back), and the mark is spent */
export function takeListFromMain(): boolean {
  try {
    const v = sessionStorage.getItem(KEY) === '1';
    if (v) set(null);
    return v;
  } catch {
    return false;
  }
}

// another root's MAIN page only learns that it is one when the tree has answered (up to seconds); the page that opened it knew.
// Kept per tab, by slug, so its `sessions` key is a MAIN's key from the first moment.
const MAINS = 'oz-main-pages';
const mains = (): string[] => {
  try {
    const v = JSON.parse(sessionStorage.getItem(MAINS) || '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};
export function openedAsMain(slug: string) {
  try {
    sessionStorage.setItem(MAINS, JSON.stringify([slug, ...mains().filter((x) => x !== slug)].slice(0, 20)));
  } catch {
    /* private mode: the tree's answer decides, as before */
  }
}
export const wasOpenedAsMain = (slug: string): boolean => !!slug && mains().includes(slug);

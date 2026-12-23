/** Which keys the header carries on each page (addendum 15, H1) — pure, so a unit test holds the matrix.
 *  Rule: a key that would lead where another key on the same page leads is left out. */

export type HeadPage = 'main' | 'list' | 'session';
export type HeadKeys = {
  /** the roots key (the trunk drawing → the root list): first on the left, every page */
  roots: true;
  /** back: MAIN has none (one level up from MAIN is the root list, which roots opens); the list goes to MAIN, a session to its list */
  back: boolean;
  /** the sessions icon: only MAIN (a list is the list; a session's back already goes there) */
  sessions: boolean;
  /** ⋮ holds a session's four keys: MAIN and a session, never the list */
  more: boolean;
};

export function headKeys(page: HeadPage): HeadKeys {
  return {
    roots: true,
    back: page !== 'main',
    sessions: page === 'main',
    more: page !== 'list',
  };
}

/** the four items ⋮ holds, in order (H2) */
export const MORE_ITEMS = ['details', 'context', 'search', 'settings'] as const;
export type MoreItem = (typeof MORE_ITEMS)[number];

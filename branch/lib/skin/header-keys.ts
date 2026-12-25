/** Which keys the header carries on each page (addendum 15, H1) — pure, so a unit test holds the matrix.
 *  Rule: a key that would lead where another key on the same page leads is left out. No back key anywhere (rev 2.8, owner 12-23): back is the phone's. */

export type HeadPage = 'main' | 'list' | 'session';
export type HeadKeys = {
  /** the roots key (the trunk drawing → the root list): first on the left, every page */
  roots: true;
  /** the sessions icon: MAIN and every session (addendum 22 C1); never a list, which is the list */
  sessions: boolean;
  /** ⋮ holds a session's two keys: MAIN and a session, never the list */
  more: boolean;
};

export function headKeys(page: HeadPage): HeadKeys {
  return {
    roots: true,
    sessions: page !== 'list',
    more: page !== 'list',
  };
}

/** the two items ⋮ holds, in order (H2; rev 3.0: the settings key is gone, the name is the way in; addendum 22: search is in the row) */
export const MORE_ITEMS = ['details', 'context'] as const;
export type MoreItem = (typeof MORE_ITEMS)[number];

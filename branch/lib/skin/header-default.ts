/** The session header's default layout (addendum 22 C1, owner 25 Dec 09:24: trunk · name · artifacts · search · sessions · ⋮), on
 *  MAIN and every session page, in every UI set. ONE constant: the header and the ⋮ bar render from it, and the editable header
 *  (slice H) starts from it — its "back to the skin's layout" returns here. `row1` is the header row (the title sits after its
 *  first key, ⋮ after its last), `row2` is the ⋮ bar. The session lists keep their own keys (C3). */
export const HEADER_DEFAULT = {
  row1: ['roots', 'artifacts', 'search', 'sessions'],
  row2: ['log', 'context'],
} as const;

export type HeaderKey = (typeof HEADER_DEFAULT.row1)[number] | (typeof HEADER_DEFAULT.row2)[number];
export type BarKey = (typeof HEADER_DEFAULT.row2)[number];

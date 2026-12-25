/** A draft's files (R1221-12): the draft's text is kept per session (`oz-draft:<slug>`), and a
 *  pasted picture leaves `[image N]` in it — so the picture must be kept with it, or a restored
 *  draft names an image it no longer has. Kept: the REFs the brain gave (the bytes are with the
 *  brain already), in chip order, under `oz-draft-files:<slug>`. A file still uploading has no
 *  REF yet and is written when its REF lands. No node imports: it runs on the phone. */
import { type FileRef, cleanRefs } from './file-ref';

export const draftFilesKey = (slug: string) => 'oz-draft-files:' + slug;

/** What is stored for these chips: only the ones the brain has ('' = nothing to keep). */
export function encodeDraftFiles(chips: { ref?: FileRef }[]): string {
  const refs = chips.map((c) => c.ref).filter((r): r is FileRef => !!r);
  return refs.length ? JSON.stringify(refs) : '';
}

/** The stored REFs back, checked like a send body's; anything unreadable = none. */
export function decodeDraftFiles(raw: string | null | undefined): FileRef[] {
  if (!raw) return [];
  try {
    return cleanRefs(JSON.parse(raw)) || [];
  } catch {
    return [];
  }
}

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function saveDraftFiles(store: Store, slug: string, chips: { ref?: FileRef }[]) {
  if (!slug) return;
  const v = encodeDraftFiles(chips);
  if (v) store.setItem(draftFilesKey(slug), v);
  else store.removeItem(draftFilesKey(slug));
}

export function loadDraftFiles(store: Store, slug: string): FileRef[] {
  return slug ? decodeDraftFiles(store.getItem(draftFilesKey(slug))) : [];
}

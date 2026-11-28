/** A "back" arrow must walk the history, not extend it (owner 11-28: session → artifacts →
 *  artifact, then back, back landed on the artifact again). The artifacts screen's arrow was a
 *  plain link: it PUSHED the page the phone had just come from, so the stack read
 *  [list, session, gallery, session] and the next back went to the gallery — and one more to the
 *  artifact opened from it. When the entry right below this one already is the arrow's target,
 *  the arrow pops it (history.back()); otherwise (a cold open of the screen) it replaces its own
 *  entry, so it never stays in the stack either.
 *
 *  Pure: the entries are the Navigation API's (`navigation.entries()` / `currentEntry.index`). */

/** `/` and `/roots` are the same screen (the door forwards the first to the second) */
const norm = (p: string) => {
  const t = p.replace(/\/+$/, '') || '/';
  return t === '/roots' ? '/' : t;
};

const pathOf = (u: string) => {
  try {
    return new URL(u, 'http://x').pathname;
  } catch {
    return u.split(/[?#]/)[0];
  }
};

/** 'back' when the entry below the current one is `target`'s page, else 'replace' */
export function backStep(
  target: string,
  entries: { url?: string | null }[] | null | undefined,
  index: number | null | undefined
): 'back' | 'replace' {
  if (!entries || index == null || index < 1) return 'replace';
  const prev = entries[index - 1]?.url;
  if (!prev) return 'replace';
  return norm(pathOf(prev)) === norm(pathOf(target)) ? 'back' : 'replace';
}

type Nav = { entries(): { url?: string | null }[]; currentEntry?: { index: number } | null };

/** the arrow's action, run in the browser (a no-op where the Navigation API is missing: 'replace') */
export function goBackTo(target: string, replace: (href: string) => void): void {
  const nav = (globalThis as { navigation?: Nav }).navigation;
  let step: 'back' | 'replace' = 'replace';
  try {
    step = backStep(target, nav?.entries(), nav?.currentEntry?.index);
  } catch {
    /* fall through to replace */
  }
  if (step === 'back') window.history.back();
  else replace(target);
}

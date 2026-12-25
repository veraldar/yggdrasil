/** The home root's name for a phone that has never heard it: MAIN opened first, no list and no root list visited yet, so nothing is
 *  stored. The brain's tree has it, but one request can fail (a slow first answer, the app's request limit) — and the header then said
 *  "main" for as long as the page stood. So it is asked again, ever more slowly, until the tree has answered.
 *
 *  `ask`: the tree, or null when it did not answer. Returns the name; '' when the tree answered without one; null when the page left. */
export async function learnHomeName(
  ask: () => Promise<{ home?: { name?: string | null } | null } | null>,
  live: () => boolean,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))
): Promise<string | null> {
  for (let i = 0; live(); i++) {
    const t = await ask().catch(() => null);
    if (!live()) return null;
    if (t) return t.home?.name ?? '';
    await wait(Math.min(2_000 * 2 ** i, 30_000));
  }
  return null;
}

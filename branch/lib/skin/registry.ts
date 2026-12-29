/** The picks of the home root's skin block: the registry lines the home brain read (`GET /api/skins/registry`). */

export type RegistryLine = {
  id: string;
  repo: string;
  commit: string;
  sha256: string;
  kind?: string;
  /** the skin's display name; a line without one is shown by its id */
  name?: string;
  version?: string;
};

/** what a pick says: the skin's name (a line without one: its id) */
export const pickName = (l: RegistryLine): string => l.name?.trim() || l.id;

/** the lines that can still be installed: not the packs the library already holds */
export const picksOf = (lines: RegistryLine[], installed: { sha256: string }[]): RegistryLine[] =>
  lines.filter((l) => !installed.some((s) => s.sha256 === l.sha256));

/** the rows of the skin list: an update is a pack of its own beside the one it replaces, so of each skin only the pack installed last
 *  is shown, and the worn one while it is an older one (it is what the root wears until the new one is tapped) */
export const rowsOf = <T extends { id: string; sha256: string; installed?: number }>(
  packs: T[],
  worn?: string | null
): T[] =>
  packs.filter(
    (p) =>
      p.sha256 === worn ||
      !packs.some((o) => o.id === p.id && (o.installed ?? 0) > (p.installed ?? 0))
  );

/** what stands where the picks would be, when there is none to show */
export function noPicks(reg: { available: boolean; reason: string } | null): string {
  if (!reg) return 'reading the skin list…';
  if (!reg.available) return 'the home brain has no skin list';
  return reg.reason || 'every listed skin is installed';
}

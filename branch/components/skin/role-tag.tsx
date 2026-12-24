'use client';

/** The role at the head of a session row (ADDENDUM-13 B, "role first"; rev 2.6 sets): plain and edge keep the badge
 *  `[LEA]` (edge draws it in spaced caps, CSS), soft says the word as a chip (`lead`, `build`, …). One per row, first. */
import { roleOf, sessionTag } from '@/lib/agents';
import type { UiSet } from '@/lib/skin/pack';

type S = Parameters<typeof sessionTag>[0];

export function RoleTag({ s, isMain = false, ui }: { s: S; isMain?: boolean; ui: UiSet }) {
  const title = s.harness ? 'your terminal conversation' : roleOf(s.agent);
  if (ui === 'soft') {
    const word = isMain ? 'main' : s.harness ? 'terminal' : roleOf(s.agent);
    return (
      <span className="oz-role" data-testid="role-tag" title={title}>
        {word}
      </span>
    );
  }
  return (
    <span className="mr-1 opacity-60" aria-hidden="true" data-testid="role-tag" title={title}>
      [{sessionTag(s, isMain)}]
    </span>
  );
}

'use client';

/** The settings row of a root's permissions: "permissions ›" and the rule in force. */
import Link from 'next/link';
import { ruleWord } from '@/lib/permissions';
import { usePermissions } from '@/lib/permissions-client';

/** `root`: its id or name ('' = not known yet); `slug`: the word its pages wear */
export function PermsRow({ root, slug }: { root: string; slug: string }) {
  const { answer, unsure } = usePermissions(root);
  const inner = (
    <>
      <span className="truncate">permissions ›</span>
      <span className="oz-rule-word" data-testid="permissions-rule">
        {ruleWord(answer)}
        {unsure && ' · not sure'}
      </span>
    </>
  );
  return root ? (
    <Link
      href={`/roots/${slug}/permissions`}
      data-testid="permissions-link"
      className="oz-k bar on"
    >
      {inner}
    </Link>
  ) : (
    <span className="oz-k bar opacity-50" aria-disabled="true" data-testid="permissions-link">
      {inner}
    </span>
  );
}

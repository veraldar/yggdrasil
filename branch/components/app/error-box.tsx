'use client';

/** The one error surface, used by every page (user req: same mechanism
 *  everywhere): the message, "fix this" and "dismiss". "fix this" packages
 *  error + page + parent-session identity + diagnostics into a fresh fix
 *  session run by the `fix` agent (user 11-13: the fixing session has its own
 *  agent — it reproduces, finds the root cause, proves the fix with a test). The commit verdict is agent-to-agent (user req 10-01:
 *  the user pressed "fix this" and moved on — they can't rule on a diff): the
 *  fix session asks the PARENT session once, via a blocking opencode API
 *  call, and only an explicit APPROVE commits or pushes. Loop-guards keep
 *  that from becoming a spawn/validate token spiral (user req 10-01): one
 *  ask max, anything-but-APPROVE leaves the patch uncommitted, and a fix
 *  session never validates another fix session. */
import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { diagDump } from '@/lib/diag';
import { type ErrorDetail, fixJob, sendFix } from '@/lib/fixit-client';
import { slugify } from '@/lib/slug';
import { useWord } from '@/lib/skin/worn';
import { type OutboxJob } from '@/lib/wire';

const WAITS = 'the bug report waits for the connection — it goes out by itself';

export type { ErrorDetail };

export function ErrorBox({
  error,
  onDismiss,
  slug,
  detail,
  parentId,
}: {
  error: string;
  onDismiss: () => void;
  slug?: string;
  detail?: ErrorDetail | null;
  /** the errored session's id, as the page holds it (no network call before the report is
   *  safe in the outbox) */
  parentId?: string;
}) {
  const wordDismiss = useWord('dismiss', 'dismiss');
  const router = useRouter();
  const reportingRef = useRef(false);
  /** this error's one report: a second tap sends THE SAME job again (same key, same session) */
  const jobRef = useRef<OutboxJob | null>(null);
  const [phase, setPhase] = useState<'idle' | 'sending' | 'waiting' | Error>('idle');

  async function fixWithSession() {
    if (reportingRef.current) return;
    reportingRef.current = true;
    setPhase('sending');
    try {
      // the report is in the outbox BEFORE any request (11-29 10:01: the page reloaded 3 s after
      // the tap and everything still in its memory was gone): built from what the page holds,
      // written to localStorage in this same tick
      if (!jobRef.current) jobRef.current = buildJob();
      const r = await sendFix(jobRef.current, {
        untilMs: 10 * 60_000,
        onWait: () => setPhase('waiting'),
      });
      const s = (await r.json().catch(() => null)) as {
        id?: string;
        title?: string;
        error?: string;
      } | null;
      if (!r.ok || !s?.id) {
        throw new Error(r.status >= 500 ? WAITS : s?.error || `bug report failed (${r.status})`);
      }
      router.push(`/session/${slugify(s.title || '')}?id=${s.id}`);
    } catch (e) {
      setPhase(
        e instanceof TypeError ? new Error(WAITS) : e instanceof Error ? e : new Error(String(e))
      );
    } finally {
      reportingRef.current = false;
    }
  }

  function buildJob(): OutboxJob {
    return fixJob({
      error,
      detail,
      slug,
      // the errored session: who rules on the fix — its id as the page holds it (or the url's)
      parentId: parentId || new URLSearchParams(location.search).get('id') || '',
      page: `${location.pathname}${location.search}`,
      ua: navigator.userAgent,
      diag: diagDump(),
    });
  }

  return (
    <div
      role="alert"
      className="mb-2 border px-3 py-2 text-xs text-[var(--oz-danger)]"
      style={{ borderColor: 'color-mix(in srgb, var(--oz-danger) 60%, transparent)' }}
    >
      {phase === 'sending'
        ? 'sending bug report…'
        : phase === 'waiting'
          ? 'bug report waits for the connection…'
          : phase instanceof Error
            ? `bug report failed: ${phase.message} — `
            : ''}
      {phase !== 'sending' && phase !== 'waiting' && (
        <>
          {error}{' '}
          <button onClick={() => void fixWithSession()} className="underline">
            fix this
          </button>{' '}
          <button onClick={onDismiss} className="underline">
            {wordDismiss}
          </button>
        </>
      )}
    </div>
  );
}

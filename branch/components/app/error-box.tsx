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
import { type FileRef } from '@/lib/file-ref';
import { slugify } from '@/lib/slug';
import { type OutboxJob, newKey, outboxSend, patientFetch } from '@/lib/wire';

type FixCfg = { id?: string; title?: string };

const WAITS = 'the bug report waits for the connection — it goes out by itself';

/** the turn that failed, so the fix session starts knowing the bug (the
 *  owner's 11-28 report: the auto-created fix session arrived EMPTY — brief
 *  "-", no message, no attachment — it knew nothing about what it was to fix) */
export type ErrorDetail = {
  /** the user's own text of the message that failed to send */
  text?: string;
  /** the files that rode it (already with the brain: their REFs) */
  refs?: FileRef[];
  /** a file whose UPLOAD failed (never reached the brain: no REF, name only) */
  lostFile?: string;
};

export function ErrorBox({
  error,
  onDismiss,
  slug,
  detail,
}: {
  error: string;
  onDismiss: () => void;
  slug?: string;
  detail?: ErrorDetail | null;
}) {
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
      if (!jobRef.current) jobRef.current = await buildJob();
      const r = await outboxSend(jobRef.current, {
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

  async function buildJob(): Promise<OutboxJob> {
    {
      // (one block: the report as it was built inside the old try)
      // the errored session: who rules on the fix (its id + title)
      // (waited out a short while: the same flap that made the error may hold it)
      const cfg: FixCfg | null = slug
        ? await patientFetch(`/api/session/${slug}`, { cache: 'no-store' }, { untilMs: 15_000 })
            .then((r) => (r.ok ? r.json() : null))
            .catch(() => null)
        : null;
      const report = [
        'A frontend error occurred in the voice PWA — context below. You are in',
        'charge of this fix session; the workflow after the context is a suggestion,',
        'adapt it if your judgment says otherwise.',
        '',
        `error: ${error}`,
        ...(detail?.text ? [`the message that failed to send: "${detail.text}"`] : []),
        ...(detail?.refs?.length
          ? [
              `the file(s) that rode it (stored on this root; view at /api/file/<hash>):`,
              ...detail.refs.map(
                (r) =>
                  `- ${r.name} (${r.mime}, ${r.size} bytes) hash ${r.hash}${r.root ? `, root ${r.root}` : ''}`
              ),
            ]
          : []),
        ...(detail?.lostFile
          ? [`the file that failed to upload (never reached the brain): ${detail.lostFile}`]
          : []),
        `page: ${location.pathname}${location.search}`,
        ...(slug
          ? [
              `parent session (the one the error happened in): slug ${slug}, title`,
              `"${cfg?.title || slug}"${cfg?.id ? `, opencode id ${cfg.id}` : ''}.`,
              'It knows what it was doing when the error hit — it rules on your fix.',
            ]
          : []),
        `time: ${new Date().toISOString()}`,
        `ua: ${navigator.userAgent}`,
        '',
        'recent diagnostics (last events):',
        diagDump().split('\n').slice(-12).join('\n'),
        '',
        'Suggested flow: find the root cause in ~/Work/bifrost/branch, fix it, and',
        'verify with `cd branch && npx playwright test`. Then get the commit decision',
        'from the PARENT session, agent to agent. The user is NOT part of this:',
        "they pressed 'fix this' and moved on — never wait on them, never ask",
        'them to review a diff.',
        ...(cfg?.id
          ? [
              '',
              "Ask the parent with ONE blocking call — it returns the parent's reply:",
              `  curl -s --max-time 600 -X POST http://127.0.0.1:4096/session/${cfg.id}/message \\`,
              "    -H 'Content-Type: application/json' \\",
              '    -d \'{"parts":[{"type":"text","text":"<root cause + summary of the',
              '    diff + test evidence +: Reply APPROVE or REJECT with a one-line',
              "    reason. Do not edit code, do not spawn fix sessions.'\">}]}'",
            ]
          : []),
        '',
        'Hard loop-guards — breaking these burns tokens in a spawn/validate spiral:',
        '- Ask the parent AT MOST ONCE. One message in, one verdict out.',
        '- Only an explicit APPROVE commits or pushes. REJECT, a vague reply, a',
        '  timeout or an error all mean the same thing: do NOT commit, do NOT',
        '  re-ask, do NOT spawn anything — leave the patch uncommitted (git diff',
        '  is the record) and write up root cause + patch + evidence here.',
        ...(cfg?.title
          ? [
              `- If the parent's title starts with 'fix' it is itself a spawned fix`,
              '  session: never ask it to validate — stop at the uncommitted patch',
              '  and report.',
            ]
          : []),
        ...(cfg?.id
          ? []
          : [
              '- No parent session is known: leave the fix uncommitted and report',
              '  it here — never commit without a ruling.',
            ]),
        '- On APPROVE: stage only the files you changed (parallel sessions may',
        '  hold unrelated dirty files — docs/claims.md + git status tell you),',
        '  commit with a req-linked message, push to GitHub. If push fails,',
        '  propose the fix as a GitHub issue (`gh issue create` in',
        '~/Work/bifrost) with the error, root cause, patch and test evidence,',
        'so the dev team can land it.',
      ].join('\n');
      const name = `fix ${slug || location.pathname} ${new Date().toLocaleTimeString()}`;
      // ONE request makes the fix session WITH its brief (owner 11-29 10:01): the two-step
      // create-then-prompt lost the race to a flapping channel twice — the shell landed, the
      // brief never left the phone. The report is written to the outbox before its first try
      // (a page that reloads or dies sends it on its next boot), waits out a channel that is
      // down, and carries its key: the box makes one session for it however often it arrives.
      const key = newKey();
      return {
        key,
        url: '/api/session',
        at: Date.now(),
        body: { name, agent: 'fix', key, brief: { text: report, refs: detail?.refs || [] } },
      };
    }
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
            dismiss
          </button>
        </>
      )}
    </div>
  );
}

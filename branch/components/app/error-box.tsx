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
import { slugify } from '@/lib/slug';
import { diagDump } from '@/lib/diag';
import { type FileRef } from '@/lib/file-ref';

type FixCfg = { id?: string; title?: string };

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
  const [phase, setPhase] = useState<'idle' | 'sending' | Error>('idle');

  async function fixWithSession() {
    if (reportingRef.current) return;
    reportingRef.current = true;
    setPhase('sending');
    try {
      // the errored session: who rules on the fix (its id + title)
      const cfg: FixCfg | null = slug
        ? await fetch(`/api/session/${slug}`, { cache: 'no-store' })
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
        ...(detail?.lostFile ? [`the file that failed to upload (never reached the brain): ${detail.lostFile}`] : []),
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
              'Ask the parent with ONE blocking call — it returns the parent\'s reply:',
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
      const cr = await fetch('/api/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      });
      const s = await cr.json();
      if (!s.id) throw new Error(s.error || 'session create failed');
      const fsSlug = slugify(s.title);
      // the fix agent, on its own default model (switching stamps it) — retried:
      // a flapping channel must not strand a created session with no agent stamp
      for (let i = 0; i < 4; i++) {
        try {
          const pr = await fetch(`/api/session/${fsSlug}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ agent: 'fix' }),
            signal: AbortSignal.timeout(30_000),
          });
          if (pr.ok) break;
        } catch {
          /* try again */
        }
        await new Promise((ok) => setTimeout(ok, 1_000 * (i + 1)));
      }
      // the report: the failing turn's text AND its files (their REFs ride the
      // message, the same as a composer send) — the fix session must start
      // knowing the bug, not empty (owner 11-28)
      const body = {
        text: report,
        refs: detail?.refs || [],
        async: true,
      };
      // a phone whose pinned channel is flapping (the same hang that produced
      // this error) drops one request: retry with backoff, the brain takes the
      // message once — a POST that never landed is safe to send again
      let pr: Response | null = null;
      let lastErr: unknown = null;
      for (let i = 0; i < 4; i++) {
        try {
          const r = await fetch(`/api/session/${fsSlug}/messages`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(30_000),
          });
          if (r.ok) {
            pr = r;
            break;
          }
          if (r.status >= 500) {
            lastErr = new Error(`prompt failed (${r.status})`);
            await new Promise((ok) => setTimeout(ok, 1_000 * (i + 1)));
            continue;
          }
          throw new Error(`prompt failed (${r.status})`);
        } catch (e) {
          lastErr = e;
          await new Promise((ok) => setTimeout(ok, 1_000 * (i + 1)));
        }
      }
      if (!pr) throw lastErr instanceof Error ? lastErr : new Error('prompt failed');
      router.push(`/session/${fsSlug}?id=${s.id}`);
    } catch (e) {
      setPhase(e instanceof Error ? e : new Error(String(e)));
    } finally {
      reportingRef.current = false;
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
        : phase instanceof Error
          ? `bug report failed: ${phase.message} — `
          : ''}
      {phase !== 'sending' && (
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

/** "fix this", the phone's half (owner 11-29 10:01): the report is built from what the page
 *  holds — no request first — and is in the outbox (localStorage, lib/wire.ts) before anything
 *  goes out. A page that reloads or dies sends it on its next boot (DiagBoot), under the same
 *  key, until the box answers 2xx (or refuses it in its own words). The box makes the session
 *  WITH its role and this brief in one request (POST /api/session, lib/fixit.ts).
 *  No React, no Next: unit-tested in lib/fixit-client.test.mjs. */
import { type FileRef } from './file-ref';
import { type OutboxJob, type PatientOpts, newKey, outboxPut, outboxSend } from './wire';

/** the turn that failed, so the fix session starts knowing the bug (the owner's 11-28 report:
 *  the auto-created fix session arrived EMPTY — brief "-", no message, no attachment) */
export type ErrorDetail = {
  /** the user's own text of the message that failed to send */
  text?: string;
  /** the files that rode it (already with the brain: their REFs) */
  refs?: FileRef[];
  /** a file whose UPLOAD failed (never reached the brain: no REF, name only) */
  lostFile?: string;
};

export type FixContext = {
  error: string;
  detail?: ErrorDetail | null;
  /** the errored session's slug and id, as the page holds them */
  slug?: string;
  parentId?: string;
  /** where and when (the page's location, its user agent, its last diagnostics) */
  page: string;
  ua: string;
  diag: string;
  now?: Date;
};

type FixCfg = { id?: string; title?: string };

/** the report and its job — pure: nothing is fetched, nothing is sent */
export function fixJob(c: FixContext): OutboxJob {
  const { error, detail, slug } = c;
  const now = c.now || new Date();
  const cfg: FixCfg | null = slug
    ? { ...(c.parentId ? { id: c.parentId } : {}), title: slug }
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
    `page: ${c.page}`,
    ...(slug
      ? [
          `session the error happened in: slug ${slug}${cfg?.id ? `, session id ${cfg.id}` : ''}.`,
          'It is context only — it does not rule on your fix, and you never ask it to.',
        ]
      : []),
    `time: ${now.toISOString()}`,
    `ua: ${c.ua}`,
    '',
    'recent diagnostics (last events):',
    c.diag.split('\n').slice(-12).join('\n'),
    '',
    'Where things are (the product lives in ~/Work/tree-next, git branch tree-next):',
    '- app (this PWA) in branch/, brain in root/src, trunk in trunk/, sims in sim/.',
    '- The brain you run inside is on http://127.0.0.1:4101. It is live: never',
    '  stop, restart or deploy it by hand, never pkill/killall.',
    '- Never edit or build inside ~/Work/tree-next itself. Work in a worktree:',
    '  `git -C ~/Work/tree-next worktree add -b <name> ~/Work/<name> tree-next`.',
    '',
    'Flow: reproduce the failure first (a command or a test that shows it), find',
    'the root cause, make the smallest change that removes it, add a test that',
    'would have caught it, run it and the related tests until green (app:',
    '`cd branch && node --test lib/<file>.test.mjs`, e2e `npx playwright test`;',
    'brain: `cd root && cargo test`). Commit (stage only your own files, a',
    'req-linked message) and push your branch.',
    'The user is NOT part of this: they pressed "fix this" and moved on — never',
    'wait on them, never ask them to review a diff, never ask any session for a',
    'verdict, and never spawn another fix session for this error.',
    'Only the integrator the coordinator names deploys, with',
    '`~/Work/tree-next/scripts/hub-units.sh release` then `deploy <id>` — a push',
    'alone is NOT live.',
    '',
    'End your report with: the root cause (path:line), the change, the evidence',
    '(commands and results), what is left open. If you stop at a push — nothing',
    'merged or deployed — the LAST line of your report must be exactly',
    '`UNSHIPPED: <branch>@<sha>` (the pushed branch and commit), so nobody reads',
    'the fix as live. If you could not push either: `UNSHIPPED: none — <why>`.',
  ].join('\n');
  const name = `fix ${slug || c.page.split('?')[0]} ${now.toLocaleTimeString()}`;
  const key = newKey();
  return {
    key,
    url: '/api/session',
    at: now.getTime(),
    body: { name, agent: 'fix', key, brief: { text: report, refs: detail?.refs || [] } },
  };
}

/** the job into the outbox NOW (this tick), then out — waiting out a channel that is down */
export function sendFix(job: OutboxJob, opts: PatientOpts = {}): Promise<Response> {
  outboxPut(job);
  return outboxSend(job, opts);
}

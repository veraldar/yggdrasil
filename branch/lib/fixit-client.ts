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
          `parent session (the one the error happened in): slug ${slug}, title`,
          `"${cfg?.title || slug}"${cfg?.id ? `, opencode id ${cfg.id}` : ''}.`,
          'It knows what it was doing when the error hit — it rules on your fix.',
        ]
      : []),
    `time: ${now.toISOString()}`,
    `ua: ${c.ua}`,
    '',
    'recent diagnostics (last events):',
    c.diag.split('\n').slice(-12).join('\n'),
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

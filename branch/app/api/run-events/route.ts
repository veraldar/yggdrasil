/**
 * GET /api/run-events?slug=… → SSE stream of run-completion nudges.
 *
 * The watchdog's opencode SSE sees every run finish the moment it happens;
 * this channel lets a connected page refresh instantly instead of waiting
 * for its next transcript poll (the hands-free auto-listen used to lag up
 * to one poll interval behind the completed reply).
 */
import { resolveId } from '@/lib/oc';
import { ensureWatchdog } from '@/lib/oc-watchdog';
import { onRunDone, onRunError, onRunLine } from '@/lib/run-events';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const sid = await resolveId(searchParams.get('slug') || '').catch(() => '');
  if (!sid) return new Response('unknown session', { status: 400 });
  ensureWatchdog(); // global-guarded: exactly one watchdog per process

  const enc = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      const push = (s: string) => {
        try {
          controller.enqueue(enc.encode(s));
        } catch {
          /* client vanished */
        }
      };
      const off = onRunDone((doneSid, reason) => {
        if (doneSid === sid) push(`data: ${reason}\n\n`);
      });
      // failures arrive with the same urgency as completions: a rejected
      // prompt or a watchdog stall abort must reach the phone at once
      // ("working…" held 15 min on 09-30 while the run was already dead)
      const offErr = onRunError((errSid, message) => {
        if (errSid === sid) {
          // single line — SSE data frames cannot contain raw newlines
          push(`data: error|${message.replace(/\s+/g, ' ')}\n\n`);
        }
      });
      // the brain's own lines (skins, root/src/run_lines.rs): tree|…, file|in|…, file|out|…, error|…
      const offLine = onRunLine((lineSid, line) => {
        if (lineSid === sid) push(`data: ${line}\n\n`);
      });
      // heartbeat as a REAL message (comments are invisible to
      // EventSource.onmessage): the hands-free page reads any traffic as
      // proof the stream is alive and only escapes on true silence
      const hb = setInterval(() => push('data: hb\n\n'), 25_000);
      req.signal.addEventListener('abort', () => {
        clearInterval(hb);
        off();
        offErr();
        offLine();
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      });
      controller.enqueue(enc.encode('retry: 3000\n\n'));
    },
  });
  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
    },
  });
}

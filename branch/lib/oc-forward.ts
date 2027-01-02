/** Async prompt lifecycle shared by the messages + abort routes: fire-and-
 *  forget one message at opencode, track it in the live registry, pick up the
 *  next queued message when the run ends (abort included — the proxy owns
 *  queue pickup because opencode's own queue stalls forever after an abort). */
import { type FileRef, cleanRefs, refPart } from './file-ref';
import { ocFetch } from './oc';
import { bustCache } from './oc-cache';
import { abortedAt, markRunEnd, markRunStart } from './oc-live';
import { dequeue } from './oc-queue';
import { emitRunError } from './run-events';
import { pushRunDone } from './push';

export type SendBody = {
  text?: string;
  images?: string[];
  files?: { name: string; content: string }[];
  /** files the brain keeps (uploaded through /api/file/upload): REF each */
  refs?: FileRef[];
  modality?: string;
  /** the phone's key for this turn: the brain runs a turn with a key it has seen once */
  key?: string;
  /** when the app got it (a turn held back in lib/oc-queue.ts) */
  at?: number;
  /** test traffic (a rig's `x-ygg-test` header): the brain keeps it out of the chat and the context */
  test?: boolean;
};

export function buildParts(body: SendBody): any[] {
  const parts: any[] = [];
  const text = String(body.text || '').trim();
  if (text) parts.push({ type: 'text', text });
  for (const dataUrl of body.images || []) {
    // opencode accepts attachments as file parts with a data: url
    // ({type:'image'} is rejected with 400 — verified against the live server)
    const mime = /^data:([^;,]+)/.exec(String(dataUrl))?.[1] || 'image/png';
    parts.push({ type: 'file', mime, url: dataUrl });
  }
  // a file the brain keeps travels as its REF: the stored part names it by hash (contract B)
  for (const r of cleanRefs(body.refs) || []) parts.push(refPart(r));
  for (const f of body.files || []) {
    // md/txt/html arrive as fenced content so the model sees them verbatim
    parts.push({
      type: 'text',
      text: `\n\n--- attached file: ${f.name} ---\n\`\`\`\n${String(f.content).slice(0, 200_000)}\n\`\`\``,
    });
  }
  return parts;
}

/** Positive verification that opencode actually ran the prompt: it is in the
 *  transcript AND an assistant message follows it. Only positive evidence of
 *  a swallow re-fires — a failed verify GET must not duplicate a real run. */
async function runVerified(sid: string, sentText: string): Promise<boolean> {
  try {
    const msgs = (await ocFetch(`/session/${sid}/message`)) as any[];
    const parsed = (msgs || [])
      .map((m: any) => ({
        role: m.info?.role || m.role,
        text: (m.parts || [])
          .filter((p: any) => p.type === 'text')
          .map((p: any) => p.text || '')
          .join('\n')
          .trim(),
      }))
      .filter((m: any) => m.text);
    // the sent message wherever it is: one stored after it (waiting its turn, or sent here by
    // another session) is no swallow (11-17: that made this re-send a message that had run)
    const mine = parsed.map((m: any) => m.role === 'user' && m.text.includes(sentText)).lastIndexOf(true);
    if (mine === -1) return false;
    return parsed.slice(mine + 1).some((m: any) => m.role === 'assistant');
  } catch {
    return true; // can't verify → assume fine, a retry could double-send
  }
}

/** How long a turn waits out a brain drain (+ the restart behind it) before it fails. A deploy
 *  drains up to 60s (hub-units.sh: /admin/drain max_s 60), then the brain restarts in seconds. */
const DRAIN_WAIT_MS = Number(process.env.OC_DRAIN_WAIT_MS) || 180_000;
/** While the brain is down (connection refused) a held turn tries this often: it must land in the
 *  ~1.5s between the brain's start and the app's own restart (12-02: brain started 16:40:55.996,
 *  the public app stopped 16:40:57.552 — hub-units.sh deploy restarts the units in a row). */
const RESTART_PACE_MS = 500;
/** The brain refuses a drained try at once (503, nothing stored). A try still out after this was
 *  TAKEN: a turn's POST answers only when its run ends, and the run goes on without the app. */
const TAKEN_MS = 2_000;

/** A turn held through a drain that the brain has not taken yet. `dropped`: the app is stopping
 *  and the brain never took it — it fails by name instead of being sent from a dying process. */
type Held = { sid: string; wake: () => void; dropped?: boolean };
/** On globalThis, read by server.mjs on SIGTERM: Next bundles each route as its own module graph,
 *  and the deploy stops the app right after the brain restarts — a turn still held then would die
 *  with the process, never sent and never reported. */
const g = globalThis as unknown as {
  __ozHeld?: Set<Held>;
  __ozHeldStop?: (maxMs: number) => Promise<number>;
};
const held = (g.__ozHeld ??= new Set());
/** SIGTERM (server.mjs): every held turn tries again now, the process waits until the brain has
 *  taken them all (or `maxMs`); one still held then fails by name on the phone ("send it again")
 *  through forward()'s own error path instead of vanishing. Answers how many failed. */
g.__ozHeldStop ??= async (maxMs: number) => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const end = Date.now() + maxMs;
  for (const h of held) h.wake();
  while (held.size && Date.now() < end) await sleep(100);
  const left = [...held];
  for (const h of left) {
    h.dropped = true;
    h.wake();
  }
  if (left.length) await sleep(300); // their run-error frames go out before the process ends
  return left.length;
};
const dropped = () =>
  Object.assign(new Error('the app stopped with the turn still held'), {
    brainError: 'the app restarted while the brain was restarting (a deploy) — send it again',
  });

/** The brain's C5 drain is a wait, not a failure: while a deploy drains it, it refuses NEW turns
 *  with 503 {draining, retry_after} and then restarts (unreachable for a moment). Its own comment
 *  (root/src/main.rs post_message) says "the app treats 503 draining like a busy session"; the app
 *  never did: 11-23 15:41Z and 12-02 15:40:41Z the owner's turn to MAIN failed at once as "the
 *  reply failed: opencode 503" (read as MAIN running on opencode). So: once the brain said
 *  "draining", the turn goes again every retry_after, and every RESTART_PACE_MS while the
 *  connection is refused (the restart), until the brain takes it, the owner presses stop, or
 *  DRAIN_WAIT_MS runs out. The run stays live meanwhile ("working…" on the phone, never an orphan
 *  to the watchdog). Any other failure throws at once, as before.
 *
 *  A STALLED root waits the same way (12-13 main-loki): a turn to another root's MAIN whose brain
 *  is wedged behind an up tunnel (an is_using lock, a compile — loki ~15 s at 10:03Z) comes back
 *  503 {code:"root_unreachable", stalled:true} — nothing was sent, and the root answers again on
 *  its own. Eating that turn threw "loki is not answering. Send again." at a hands-free owner who
 *  could not send again: the turn goes again every STALL_PACE_MS instead until the brain takes
 *  it, the owner presses stop, or DRAIN_WAIT_MS runs out. A DOWN root (stalled false) still
 *  fails at once, as before. */
const STALL_PACE_MS = 3_000;

async function postThroughDrain(sid: string, t0: number, post: () => Promise<unknown>) {
  let drainSeen = 0;
  let pace = 5_000; // ms between tries: the brain's own retry_after
  let wake = () => {};
  const h: Held = { sid, wake: () => wake() };
  try {
    for (;;) {
      if (h.dropped) throw dropped();
      let taken: ReturnType<typeof setTimeout> | undefined;
      if (drainSeen) taken = setTimeout(() => held.delete(h), TAKEN_MS);
      try {
        return await post();
      } catch (e) {
        const err = e as {
          draining?: boolean;
          retryAfter?: number;
          stalled?: boolean;
          cause?: { code?: string };
        };
        // the restart: the connection is REFUSED, so the turn never reached a brain. A cut
        // connection (a run already taken, then the brain stopped) is never sent again here —
        // the brain hands cut turns back itself after a restart
        const restarting = drainSeen > 0 && err.cause?.code === 'ECONNREFUSED';
        if (!err.draining && !err.stalled && !restarting) throw e;
        pace = restarting
          ? RESTART_PACE_MS
          : err.stalled
            ? STALL_PACE_MS
            : Math.max(1, Math.min(err.retryAfter || 5, 15)) * 1000;
        if (!drainSeen) {
          drainSeen = Date.now();
          console.warn(
            `[oc] brain ${err.stalled ? 'stalled' : 'draining'} — ${sid}'s turn waits for it`
          );
        }
        if (Date.now() - drainSeen > DRAIN_WAIT_MS) {
          throw Object.assign(
            new Error(
              err.stalled
                ? `root still stalled after ${Math.round(DRAIN_WAIT_MS / 1000)}s`
                : `brain still restarting after ${Math.round(DRAIN_WAIT_MS / 1000)}s`
            ),
            {
              brainError:
                err.stalled
                  ? `the other root stayed wedged for ${Math.round(DRAIN_WAIT_MS / 1000)}s — send it again`
                  : `the brain was restarting (a deploy) and did not come back in ${Math.round(DRAIN_WAIT_MS / 1000)}s — send it again`,
            }
          );
        }
        if (h.dropped) throw dropped();
        held.add(h);
        await new Promise<void>((r) => {
          const t = setTimeout(r, pace);
          wake = () => {
            clearTimeout(t);
            r();
          };
        });
        wake = () => {};
        if (abortedAt(sid) > t0) return null; // stopped while it waited: never send it after all
      } finally {
        clearTimeout(taken);
      }
    }
  } finally {
    held.delete(h);
  }
}

/** Fire-and-forget one message at opencode. Its end (abort included) is what
 *  lets the next queued message through — the proxy owns queue pickup. */
export function forward(sid: string, slug: string, body: SendBody, isRetry = false) {
  void (async () => {
    const t0 = Date.now();
    const at = body.at ?? t0;
    markRunStart(sid, t0);
    const sentText = String(body.text || '').trim();
    let refire = false;
    try {
      await postThroughDrain(sid, t0, () => {
        // R0102-22: how long this app held it back (the queue, a drain), so the brain knows when it was
        // written. Counted here at both ends: the phone's clock and the brain's are never compared
        const held = Date.now() - at;
        const meta = {
          ...(body.key ? { key: body.key } : {}),
          ...(body.test ? { test: true } : {}),
          ...(held >= 1000 ? { held_ms: held } : {}),
        };
        return ocFetch(`/session/${sid}/message`, {
          method: 'POST',
          // modality rides through when a caller tags the turn (voice-turn-brevity);
          // plain text sends carry none
          body: JSON.stringify({
            parts: buildParts(body),
            ...(body.modality === 'voice' ? { modality: 'voice' } : {}),
            ...(Object.keys(meta).length ? { meta } : {}),
          }),
        });
      });
      console.log(`[oc] async prompt done ${Date.now() - t0}ms`);
      // opencode v1.18 occasionally swallows a POST right after an abort
      // (200, no run, no reply — seen live: prompt done in ~200ms that
      // should take 20s). Verify the run happened; one bounded silent
      // retry, never for a deliberate stop (spec rule 5).
      if (!isRetry && sentText && abortedAt(sid) < t0 && !(await runVerified(sid, sentText))) {
        console.warn(`[oc] run not verified for ${sid} — refiring once`);
        refire = true;
      }
    } catch (e) {
      // sid in the log: a bare "fetch failed" is unattributable when several
      // sessions are failing at once (2026-09-30 diagnosis blocker)
      console.error(`[oc] async prompt failed for ${sid}: ${e}`);
      // the phone must not sit on "working…" for a prompt opencode rejected —
      // surface it now (2026-09-30: a dead prompt held busy for 15 minutes)
      // the brain's own reason when it gave one (a harness not signed in, a CLI that failed)
      const why = (e as { brainError?: string })?.brainError;
      emitRunError(sid, `the reply failed: ${why ? why.slice(0, 300) : String(e).slice(0, 120)}`);
    }
    if (refire) {
      forward(sid, slug, { ...body, at }, true); // the retry owns run-end + queue pickup
      return;
    }
    // entry already cleared (abort route or poll heal got there first)?
    // that path owns the queue pickup — double-draining would fire two
    // messages at opencode at once, and its own queue stalls after aborts
    if (!markRunEnd(sid)) return;
    bustCache(); // list drops the "awaiting answer" state
    void pushRunDone(slug, sid);
    // queue pickup: an abort also lands here, so stop advances to the
    // next queued message instead of stalling the session
    const next = dequeue(sid);
    if (next) forward(sid, slug, next);
  })();
}

/** End-of-run bookkeeping for runs whose owning fetch is gone (a proxy
 *  restart orphans the in-flight POST, so its .finally can never fire and
 *  the registry entry goes zombie: blinking dot + "queued" everything,
 *  forever). Also drains the queue when nothing else will. */
export function runEnded(sid: string, slug: string) {
  markRunEnd(sid);
  bustCache();
  const next = dequeue(sid);
  if (next) forward(sid, slug, next);
}

/** The composer's upload (contract C): one file to the brain, in pieces of the size it answers
 *  (never more than 1 MiB), through /api/file/upload. Resumes where the brain says it has got
 *  to (409 {have}); a refusal comes back as the brain's own words.
 *
 *  The channel between the phone and the box (the pinned WebRTC data channel) can flap: the
 *  owner's 11-28 hang was pieces that ALL landed (the brain logged 200 each time) while every
 *  answer was lost, and the client gave up on a file the brain actually had. So: the browser
 *  fetch's own failure is retried harder than a server refusal, a lost answer is recovered by
 *  asking the brain where the upload stands (GET /api/file/upload/<id>) instead of restarting,
 *  and "gave up" only ever happens after the whole budget of quiet time — the same patience
 *  the message send already shows.
 *
 *  11-29 (10:01, the forensics): the channel was down for minutes and the START died first —
 *  no byte left the phone. Every step now waits out a channel that is down (lib/wire.ts) and
 *  goes again when it is back; only the brain's own refusals and failures end an upload.
 *
 *  12-26 (a 60 MB file, "I don't see how far it's at"): a piece is as big as this line carries in
 *  about a second, so `onProgress` moves about once a second on any line, and what else the phone
 *  asks the box for waits behind one second of file at most (they share the pinned channel). */
import { type FileRef, PIECE_MAX } from './file-ref';
import { holdWire, patientFetch, verdictOf, waitForChannel } from './wire';

/** `refused`: the brain said no in its own words (a 4xx: over the limit, a bad file) — sending it
 *  again cannot help. Without it the failure was the channel's or the brain's: a retry can. */
export type Uploaded = { ref: FileRef } | { error: string; refused?: boolean };

/** the BRAIN's failures that do not move us (a 5xx of its own, a 409 standing still): this many
 *  since the last piece taken, then its answer stands */
const PIECE_TRIES = 12;
/** a brain that answers but takes nothing inside this → give up (the send path's patience) */
const DEAD_MS = 120_000;
/** no answer at all — the CHANNEL is down (owner 11-29 10:01: "503 pin-reconnecting", a fetch
 *  that died "Failed to fetch" for minutes): the upload waits for it this long, and goes on the
 *  moment it is back (lib/wire.ts), from where the brain says it got to */
const CHANNEL_MS = 600_000;
/** the first piece, the smallest one, and how long one should take */
const PIECE_FIRST = 256 * 1024;
const PIECE_MIN = 64 * 1024;
const PIECE_AIM_MS = 1_000;
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

async function answer(r: Response): Promise<Record<string, unknown>> {
  return (
    ((await r
      .clone()
      .json()
      .catch(() => null)) as Record<string, unknown> | null) || {}
  );
}

/** where the brain says this upload stands: `{have, file?}`, or null (gone — start again) */
async function statusOf(upload: string): Promise<{ have: number; file?: FileRef } | null> {
  try {
    const r = await fetch(`/api/file/upload/${encodeURIComponent(upload)}`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(15_000),
    });
    if (!r.ok) return null;
    const d = await answer(r);
    const file = d.file as FileRef | undefined;
    return {
      have: typeof d.have === 'number' ? d.have : 0,
      ...(file && typeof file.hash === 'string' ? { file } : {}),
    };
  } catch {
    return null;
  }
}

export type UploadOpts = {
  /** bytes the brain has so far, after every piece it took */
  onProgress?: (have: number) => void;
  /** nobody wants this file any more (its chip was removed): no further piece is sent */
  signal?: AbortSignal;
};

export async function uploadFile(
  blob: Blob,
  name: string,
  mime: string,
  opts: UploadOpts = {}
): Promise<Uploaded> {
  // a stale-bundle reload waits while a file is on its way (components/fresh-reload.tsx)
  const done = holdWire();
  try {
    return await send(blob, name, mime, opts);
  } finally {
    done();
  }
}

async function send(blob: Blob, name: string, mime: string, opts: UploadOpts): Promise<Uploaded> {
  let start: Response;
  try {
    // the start waits out the channel like the pieces (11-29: it died at 4 s, "Failed to fetch",
    // and the picture was lost before a single byte went)
    start = await patientFetch(
      '/api/file/upload',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, mime, size: blob.size }),
      },
      { untilMs: CHANNEL_MS }
    );
  } catch {
    return { error: `could not send ${name}` };
  }
  const s = await answer(start);
  if (!start.ok || typeof s.upload !== 'string') {
    return {
      error: typeof s.error === 'string' ? s.error : `could not send ${name} (${start.status})`,
      ...(start.status >= 400 && start.status < 500 ? { refused: true } : {}),
    };
  }
  // an empty file is done at the start (the brain answers its REF there)
  const done = s.file as FileRef | undefined;
  if (done && typeof done.hash === 'string') return { ref: done };
  const upload = s.upload;
  const most = Math.max(1, Math.min(Number(s.piece) || PIECE_MAX, PIECE_MAX));
  let piece = Math.min(PIECE_FIRST, most);
  let have = 0;
  let deadAt = Date.now() + DEAD_MS;
  let quietUntil = Date.now() + CHANNEL_MS;
  let tries = 0;
  let backoff = 500;
  for (;;) {
    if (opts.signal?.aborted) return { error: `${name} was removed` };
    if (Date.now() > deadAt || Date.now() > quietUntil) return { error: `could not send ${name}` };
    let r: Response | null = null;
    const t0 = Date.now();
    try {
      r = await fetch(`/api/file/upload/${encodeURIComponent(upload)}?offset=${have}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: blob.slice(have, have + piece),
        signal: AbortSignal.timeout(60_000),
      });
    } catch {
      r = null;
    }
    const v = verdictOf(r);
    if (v === 'channel') {
      // no answer (the radio dropped, the peer ended "gone") or the channel's own 503: the piece
      // may have landed or not. Wait for the channel, then ask the brain where the upload stands
      // and go on from there — the pieces often ride one way fine (11-28: the brain had them
      // all, only the answers were lost). Channel time is not the brain's: its budget waits.
      await waitForChannel(backoff);
      backoff = Math.min(8_000, backoff * 2);
      piece = Math.min(most, Math.max(PIECE_MIN, piece >> 1));
      deadAt = Math.max(deadAt, Date.now() + DEAD_MS);
      const st = await statusOf(upload);
      if (st?.file && st.file.size === blob.size) return { ref: st.file };
      if (st && st.have !== have) {
        have = Math.min(st.have, blob.size);
        opts.onProgress?.(have);
      }
      continue;
    }
    // only progress (a piece taken, below) starts the budgets again: a failing answer never does,
    // or a brain that keeps answering 5xx (or 409 without moving) would be retried forever
    const d = await answer(r!);
    if (r!.status === 409 && typeof d.have === 'number') {
      // the brain has a different amount than we thought: go on from there
      if (++tries > PIECE_TRIES) return { error: `could not send ${name}` };
      have = d.have;
      opts.onProgress?.(have);
      continue;
    }
    if (v === 'brain') {
      // the brain's own 5xx: sending the piece again is safe — it takes each piece once and says
      // where it is (409 {have}); bounded by tries and the whole-upload budget
      if (++tries > PIECE_TRIES) return { error: `could not send ${name}` };
      await sleep(Math.min(8_000, 400 * tries));
      continue;
    }
    if (!r!.ok) {
      return {
        error: typeof d.error === 'string' ? d.error : `could not send ${name} (${r!.status})`,
        ...(r!.status >= 400 && r!.status < 500 ? { refused: true } : {}),
      };
    }
    const file = d.file as FileRef | undefined;
    if (file && typeof file.hash === 'string') return { ref: file };
    const next = Number(d.have);
    if (!(next > have) || next >= blob.size) return { error: `could not send ${name}` };
    // the next piece: what this line just carried in PIECE_AIM_MS, at most twice this one
    const fit = Math.round(((next - have) * PIECE_AIM_MS) / Math.max(1, Date.now() - t0));
    piece = Math.min(most, Math.max(PIECE_MIN, Math.min(piece * 2, fit)));
    have = next;
    opts.onProgress?.(have);
    tries = 0;
    backoff = 500;
    deadAt = Date.now() + DEAD_MS;
    quietUntil = Date.now() + CHANNEL_MS;
  }
}

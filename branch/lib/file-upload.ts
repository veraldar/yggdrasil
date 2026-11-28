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
 *  the message send already shows. */
import { type FileRef, PIECE_MAX } from './file-ref';

export type Uploaded = { ref: FileRef } | { error: string };

/** a lost piece (browser fetch failed, no answer at all): retries with backoff */
const PIECE_TRIES = 12;
/** whole-upload budget: no piece progress inside this → give up (the send path's patience) */
const DEAD_MS = 120_000;
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

async function answer(r: Response): Promise<Record<string, unknown>> {
  return ((await r.json().catch(() => null)) as Record<string, unknown> | null) || {};
}

/** where the brain says this upload stands: `{have, file?}`, or null (gone — start again) */
async function statusOf(upload: string): Promise<{ have: number; file?: FileRef } | null> {
  try {
    const r = await fetch(`/api/file/upload/${encodeURIComponent(upload)}`, {
      cache: 'no-store',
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

export async function uploadFile(blob: Blob, name: string, mime: string): Promise<Uploaded> {
  let start: Response;
  try {
    start = await fetch('/api/file/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, mime, size: blob.size }),
    });
  } catch {
    return { error: `could not send ${name}` };
  }
  const s = await answer(start);
  if (!start.ok || typeof s.upload !== 'string') {
    return {
      error: typeof s.error === 'string' ? s.error : `could not send ${name} (${start.status})`,
    };
  }
  // an empty file is done at the start (the brain answers its REF there)
  const done = s.file as FileRef | undefined;
  if (done && typeof done.hash === 'string') return { ref: done };
  const upload = s.upload;
  const piece = Math.max(1, Math.min(Number(s.piece) || PIECE_MAX, PIECE_MAX));
  let have = 0;
  let deadAt = Date.now() + DEAD_MS;
  let tries = 0;
  for (;;) {
    if (Date.now() > deadAt) return { error: `could not send ${name}` };
    let r: Response;
    try {
      r = await fetch(`/api/file/upload/${encodeURIComponent(upload)}?offset=${have}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: blob.slice(have, have + piece),
      });
    } catch {
      // the radio dropped: ask the brain where the piece landed, go on from there.
      // The pieces ride one way fine (the brain had them all, 11-28) — only the
      // answers were lost, and this GET is the smallest thing to lose again.
      if (++tries > PIECE_TRIES) return { error: `could not send ${name}` };
      await sleep(Math.min(8_000, 500 * tries));
      const st = await statusOf(upload);
      if (st?.file && st.file.size === blob.size) return { ref: st.file };
      if (st && st.have > have) have = Math.min(st.have, blob.size);
      else if (st && st.have < have) have = st.have; // the brain undid us: go from there
      continue;
    }
    // only progress (a piece taken, below) starts the budget again: a failing answer never does,
    // or a brain that keeps answering 5xx (or 409 without moving) would be retried forever
    const d = await answer(r);
    if (r.status === 409 && typeof d.have === 'number') {
      // the brain has a different amount than we thought: go on from there
      if (++tries > PIECE_TRIES) return { error: `could not send ${name}` };
      have = d.have;
      continue;
    }
    if (r.status >= 500) {
      // a piece that failed on the way (the trunk's channel, a busy server, the brain restarting):
      // sending it again is safe — the brain takes each piece once and says where it is
      // (409 {have}); bounded by the whole-upload budget above
      tries++;
      await sleep(Math.min(8_000, 400 * tries));
      continue;
    }
    if (!r.ok) {
      return {
        error: typeof d.error === 'string' ? d.error : `could not send ${name} (${r.status})`,
      };
    }
    const file = d.file as FileRef | undefined;
    if (file && typeof file.hash === 'string') return { ref: file };
    const next = Number(d.have);
    if (!(next > have) || next >= blob.size) return { error: `could not send ${name}` };
    have = next;
    tries = 0;
    deadAt = Date.now() + DEAD_MS;
  }
}

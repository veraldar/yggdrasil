/** GET /api/artifact/[name] → files the agents dropped (this checkout's
 *  artifacts/, the main tree's when running from a worktree) or the app's
 *  own built-ins (branch/artifacts-builtin — the door's tree film), so the
 *  phone can render them inline in the chat (markdown images / sandboxed
 *  iframes). Name is sanitized; which file a name means is decided by
 *  lib/artifacts' one rule, shared with the /artifacts gallery.
 *  `?root=<r>&session=<s>` with r another root (a session there made it): the brain fetches it
 *  from that root (POST /file/artifact) and its bytes go out with the same headers a local
 *  artifact of that extension gets. No root, or the home root's own name: the local file. */
import { NextResponse } from 'next/server';
import { readFile, stat } from 'fs/promises';
import path from 'path';
import {
  type Where,
  commentsBounce,
  commentsHref,
  isPage,
  marksPoints,
  whereOf,
  withCommentKey,
} from '@/lib/artifact-comments';
import { isCompressibleType, maybeGzip } from '@/lib/artifact-gzip';
import { bytesWithRoot, linksRoot } from '@/lib/artifact-root-links';
import { ARTIFACT_TYPES, resolveArtifact, safeArtifactName } from '@/lib/artifacts';
import { ROOT_RE } from '@/lib/file-ref';
import {
  SEALED_PERMISSIONS,
  envelopeCsp,
  envelopeHtml,
  isLiveName,
  sealedBody,
  sealedCsp,
} from '@/lib/live-artifact';
import { ocFetch, ocRaw } from '@/lib/oc';
import { renderMdPage } from '@/lib/render-md';

export const dynamic = 'force-dynamic';

const notFound = () => NextResponse.json({ error: 'not found' }, { status: 404 });

/** the home root's name (the brain's GET /root), a minute at a time; null = it gives none */
let home: { name: string | null; at: number } | null = null;
async function homeRoot(): Promise<string | null> {
  if (home && Date.now() - home.at < 60_000) return home.name;
  const d = (await ocFetch('/root').catch(() => null)) as { name?: unknown } | null;
  const name = typeof d?.name === 'string' && d.name ? d.name : null;
  home = { name, at: Date.now() };
  return name;
}

async function respondCompressed(
  req: Request,
  type: string,
  raw: Uint8Array,
  headers: Record<string, string>,
  cacheKey?: string
): Promise<Response> {
  if (isCompressibleType(type)) headers['Vary'] = 'Accept-Encoding';
  const gz = await maybeGzip(req.headers.get('accept-encoding'), type, raw, cacheKey);
  if (gz) {
    headers['Content-Encoding'] = 'gzip';
    return new Response(new Uint8Array(gz).buffer as ArrayBuffer, { headers });
  }
  return new Response(new Uint8Array(raw).buffer as ArrayBuffer, { headers });
}

/** One artifact's answer, wherever its bytes came from (local file or another root). */
async function serve(
  req: Request,
  name: string,
  type: string,
  bytes: () => Promise<Uint8Array>,
  stream: (() => ReadableStream<Uint8Array>) | null,
  source: string,
  tag?: string,
  at: Where = {}
): Promise<Response> {
  // top-level navigation (address bar / new tab / gallery corner button):
  // md renders as a phone-readable page, other text wraps raw in the
  // app's black — browsers paint raw text white, and an opened .log must
  // still read like bifrost. Chat fetches (sec-fetch-dest: empty, accept: */*)
  // get the raw bytes they .text() — the md viewer in the chat renders markdown
  // itself. Through the pinned tunnel Chromium's sec-fetch-dest is unreadable
  // (the SW stamps e.request.destination as x-bifrost-dest — lib/pinned.ts
  // forwards it). An iframe load carries Accept: text/html too, so exclude
  // dest === 'iframe' to avoid sending CSP sandbox onto thumbnail frames.
  const dest = req.headers.get('x-bifrost-dest') || req.headers.get('sec-fetch-dest');
  const accept = req.headers.get('accept') || '';
  const doc =
    dest === 'document' ||
    (dest !== 'iframe' && (!dest || dest === 'empty') && accept.includes('text/html'));
  const html = type.startsWith('text/html');
  const svg = type.startsWith('image/svg+xml');
  const md = type.startsWith('text/markdown');
  const q = new URL(req.url).searchParams;
  const sealedFlag = q.get('sealed') === '1';
  // a page opened on its own carries the key to its comment field (lib/artifact-comments). Only a load that
  // says it is one: a frame, a fetch, ?plain=1 and the app's own films are the file as it is.
  const keyed = dest === 'document' && isPage(name) && source !== 'builtin' && !q.has('plain');
  // a sealed live page (<name>.live.html): top-level loads get the app's envelope that frames it
  // (an explicit document load always; an ambiguous one unless it IS the frame, ?sealed=1)
  if (html && isLiveName(name) && (dest === 'document' || (doc && !sealedFlag))) {
    const href = keyed ? commentsHref(name, at) : undefined;
    return new Response(envelopeHtml(name, new URL(req.url).search, href), {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-Artifact-Source': source,
        'Content-Security-Policy': envelopeCsp(
          name,
          req.headers.get('x-forwarded-host') || req.headers.get('host')
        ),
      },
    });
  }
  // a page that marks its points (lib/artifact-comments), opened on its own: on to the app's view of
  // it. Only this box's own files (they carry a tag): another root's points name its own sessions.
  if (html && doc && tag && !isLiveName(name) && !q.has('plain')) {
    if (marksPoints(Buffer.from(await bytes()).toString('utf-8'))) {
      return new Response(commentsBounce(name), {
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'X-Artifact-Source': source,
        },
      });
    }
  }
  // ?page=1: the comment view frames the readable page, not the source
  if (md && (doc || q.get('page') === '1')) {
    try {
      const page = new TextEncoder().encode(
        renderMdPage(name, Buffer.from(await bytes()).toString('utf-8'))
      );
      const rendered = keyed ? withCommentKey(page, name, at) : page;
      return await respondCompressed(
        req,
        'text/html; charset=utf-8',
        rendered,
        {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Artifact-Source': source,
          // no scripts, origin stays so embedded media rides the SW's pinned channel
          'Content-Security-Policy': 'sandbox allow-same-origin',
          'X-Content-Type-Options': 'nosniff',
        },
        tag ? `${name}:${tag}:md-doc${keyed ? ':key' : ''}` : undefined
      );
    } catch {
      /* the parser refused the file: it still reads, below, as plain text */
    }
  }
  // Html is NOT text to wrap (it is text/html too — opened, it showed
  // its source): it goes out as itself, below. (An .md whose render threw
  // lands here too — the source still reads, wrapped, never white.)
  if (type.startsWith('text/') && !html && doc) {
    const esc = Buffer.from(await bytes())
      .toString('utf-8')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
    const page = new TextEncoder().encode(
      `<!doctype html><meta charset="utf-8">` +
        `<meta name="viewport" content="width=device-width,initial-scale=1">` +
        `<title>${name}</title>` +
        `<style>html{background:#080810}body{margin:0;background:#080810;color:#fff;` +
        `font:13px/1.6 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;padding:16px;` +
        `white-space:pre-wrap;word-break:break-word}</style>` +
        `<body>${esc}</body>`
    );
    return await respondCompressed(
      req,
      'text/html; charset=utf-8',
      page,
      {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
      tag ? `${name}:${tag}:txt-doc` : undefined
    );
  }
  // a sealed page's seal is built from its own text (lib/live-artifact: its inline scripts' hashes)
  const live = html && isLiveName(name);
  const liveBytes = live ? await bytes() : null;
  const liveText = liveBytes ? Buffer.from(liveBytes).toString('utf-8') : null;
  const headers: Record<string, string> = {
    'Content-Type': type,
    // long enough to cache during a chat, short enough to pick up rewrites
    'Cache-Control': 'no-store',
    'X-Artifact-Source': source,
    // an html page opened on its own (gallery tap, new tab) — and any svg — renders
    // as sandboxed as the chat's frames (allow-same-origin, no allow-scripts):
    // no scripts, and the origin stays so its media rides the SW's pinned channel
    // (without it a text/plain .js artifact would run as a classic script: review F2)
    'X-Content-Type-Options': 'nosniff',
    ...(liveBytes
      ? // the seal, on every response for the file — frame, fetch or direct (see lib/live-artifact.ts)
        {
          'Content-Security-Policy': sealedCsp(liveText!),
          'Permissions-Policy': SEALED_PERMISSIONS,
        }
      : (html && doc) || svg
        ? { 'Content-Security-Policy': 'sandbox allow-same-origin' }
        : {}),
  };
  // media: iOS Safari's <video>/<audio> probes with `Range: bytes=0-1` and refuses to play
  // anything that is not a 206 with Content-Range — answer ranges for audio/video
  if (!liveBytes && (type.startsWith('video/') || type.startsWith('audio/'))) {
    const all = await bytes();
    const size = all.byteLength;
    headers['Accept-Ranges'] = 'bytes';
    const m = /^bytes=(\d*)-(\d*)$/.exec((req.headers.get('range') || '').trim());
    if (m && (m[1] || m[2])) {
      const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
      const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
      if (start >= size || start > end) {
        return new Response(null, {
          status: 416,
          headers: { ...headers, 'Content-Range': `bytes */${size}` },
        });
      }
      const part = all.slice(start, end + 1);
      return new Response(new Uint8Array(part).buffer as ArrayBuffer, {
        status: 206,
        headers: {
          ...headers,
          'Content-Range': `bytes ${start}-${end}/${size}`,
          'Content-Length': String(part.byteLength),
        },
      });
    }
    headers['Content-Length'] = String(size);
    return new Response(new Uint8Array(all).buffer as ArrayBuffer, { headers });
  }
  if (stream && !liveBytes) {
    return new Response(stream(), { headers });
  }
  // a sealed page goes out behind the WebRTC lock-out prelude (lib/live-artifact: sealedBody)
  const withKey = html && !live && keyed;
  const raw = liveText !== null ? new TextEncoder().encode(sealedBody(liveText)) : await bytes();
  return await respondCompressed(
    req,
    type,
    withKey ? withCommentKey(raw, name, at) : raw,
    headers,
    tag ? `${name}:${tag}:${live ? 'sealed' : withKey ? 'key' : 'raw'}` : undefined
  );
}

/** an artifact a session on another root made: the brain brings it here, then its bytes */
async function remote(req: Request, name: string, type: string, root: string, session: string) {
  let ref: { hash?: unknown; root?: unknown } | null;
  try {
    ref = await ocFetch('/file/artifact', {
      method: 'POST',
      body: JSON.stringify({ name, root, ...(session && { session }) }),
    });
  } catch {
    return notFound();
  }
  const hash = typeof ref?.hash === 'string' && /^[a-f0-9]{64}$/.test(ref.hash) ? ref.hash : '';
  if (!hash) return notFound();
  const at = typeof ref?.root === 'string' && ROOT_RE.test(ref.root) ? `?root=${ref.root}` : '';
  let r: Awaited<ReturnType<typeof ocRaw>>;
  try {
    r = await ocRaw(`/file/${hash}${at}`);
  } catch {
    return notFound();
  }
  if (!r.ok || !r.body) return notFound();
  const body = r.body as unknown as ReadableStream<Uint8Array>;
  // a page from that root: its links to its own files carry the root (lib/artifact-root-links),
  // so it is read whole; the body is read once, however often serve() asks for the bytes
  const pageLinks = linksRoot(type);
  let read: Promise<Uint8Array> | null = null;
  const bytes = () =>
    (read ??= r
      .arrayBuffer()
      .then((b) =>
        pageLinks ? bytesWithRoot(new Uint8Array(b), root, session) : new Uint8Array(b)
      ));
  const from = whereOf(new URLSearchParams({ root, session }));
  return serve(req, name, type, bytes, pageLinks ? null : () => body, root, undefined, from);
}

export async function GET(req: Request, ctx: { params: Promise<{ name: string }> }) {
  const { name } = await ctx.params;
  if (!safeArtifactName(name)) {
    return NextResponse.json({ error: 'bad name' }, { status: 400 });
  }
  const ext = path.extname(name).toLowerCase();
  // the type comes from the extension alone — no extension is no file we
  // could serve, which is a 404 (a 415 read as "wrong format" for a name
  // that never existed, 10-24 /api/artifact/the-tree-film)
  if (!ext) {
    return NextResponse.json(
      {
        error:
          'not found — artifact names carry their extension (the door film: door-tree.html)',
      },
      { status: 404 }
    );
  }
  const type = ARTIFACT_TYPES[ext];
  if (!type) return NextResponse.json({ error: 'unsupported type' }, { status: 415 });
  const q = new URL(req.url).searchParams;
  const root = q.get('root') || '';
  // a brain that names no root of its own (opencode) reaches no other: the local file
  const here = root ? await homeRoot() : null;
  if (root && ROOT_RE.test(root) && here && root !== here) {
    const session = q.get('session') || '';
    return remote(req, name, type, root, /^[A-Za-z0-9_-]{1,128}$/.test(session) ? session : '');
  }
  const hit = await resolveArtifact(name);
  if (hit) {
    try {
      const [data, st] = await Promise.all([readFile(hit.file), stat(hit.file).catch(() => null)]);
      const tag = st ? `${st.mtimeMs}:${st.size}` : `${data.length}`;
      return await serve(req, name, hit.type, async () => data, null, hit.source, tag);
    } catch {
      /* raced a delete */
    }
  }
  return notFound();
}

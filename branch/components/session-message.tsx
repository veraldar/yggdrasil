'use client';

import { type ComponentProps, useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Streamdown } from 'streamdown';
import { LineIcon } from '@/components/line-icon';
import { Marked } from '@/components/marked';
import { artifactName, artifactRefs, openLabel } from '@/lib/artifact-refs';
import { copyText, useCopyLink } from '@/lib/copy-link';
import { chatText } from '@/lib/feel-plan';
import { type FileChip, fmtSize } from '@/lib/file-ref';
import { type LocatorCopy } from '@/lib/locator-toast';
import { msgLink, ownSessionPath } from '@/lib/msg-link';
import { splitMarkers } from '@/lib/paste-marker';
import { plainMarks } from '@/lib/plain-marks';
import { type RouteTarget, linkRouteTags } from '@/lib/route-tags';
import { isIdLink, linkSessionIds } from '@/lib/session-ids';
import { slugify } from '@/lib/slug';
import { inSideScroller } from '@/lib/swipe-guard';
import { useQueuedMount } from '@/lib/use-queued-mount';
import { useSwipeX } from '@/lib/use-swipe-x';

export type Msg = {
  role: string;
  text: string;
  images: string[];
  files?: FileChip[]; // files the brain keeps (not images): chips that open them
  time: number;
  written?: number; // user: held back by the app (time = let go): the time to show
  queued?: boolean;
  autoReply?: boolean; // assistant: answered an auto-verdict request (quiet-assess: no auto-speak)
  done?: boolean; // assistant: run completed (hands-free auto-listen gate)
  internal?: boolean; // full log only: a turn the brain keeps out of the conversation
  log?: string[]; // full log only: this message's tool calls, one line each
  id?: string;
  parent?: string; // assistant: the message it answers
  modality?: 'voice'; // user: a turn that was spoken (held or hands-free), not typed
  stopped?: boolean; // assistant: its run was stopped or failed (what is there is partial)
  from?: Sender; // user: another session wrote it, not the owner
  auto?: boolean; // user: the brain itself (a report, a wake-up)
  switchLine?: boolean; // assistant: the line said at a voice switch (lib/root-switch.ts) — never auto-spoken
};

/** Who wrote a message the owner did not: a session here, or on another root. */
export type Sender = { session: string; title: string; root?: string };

/** "MAIN", "MAIN thor", "lead · lab" — a sender as the transcript names it. */
export function senderName(f: Sender): string {
  const t = (f.title || f.session.slice(0, 12)).replace(/^\[([^\]]+)\]/, '$1');
  return f.root ? `${t} · ${f.root}` : t;
}

/** Markdown links: a session of this box (`/session/…`, the route tags)
 *  opens in place — the phone app never spawns a browser tab for its own
 *  pages. Nor for its own files: an address of this box (`/api/artifact/…`)
 *  opens in this window too, where the device cookie and the pinned channel
 *  are. A new tab is a browsing context the phone may hand to a browser that
 *  holds none of the app's cookies — the owner's 12-02 18:17 tap opened
 *  `{"error":"device token required"}` there (e2e/artifact-tap.spec.ts).
 *  With a mouse a session's id opens in a new tab (owner 12-31): that is the
 *  desktop's own browser, which holds the cookies; a finger opens it in place.
 *  Any other link keeps Streamdown's own look and opens outside. */
function MdLink({ href, children, className, ...rest }: ComponentProps<'a'> & { node?: unknown }) {
  delete rest.node;
  const session = ownSessionPath(href, typeof window === 'undefined' ? '' : window.location.origin);
  if (session) {
    const byId = isIdLink(session, rest.title);
    const tab = byId && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
    return (
      <Link
        href={session}
        target={tab ? '_blank' : undefined}
        data-streamdown="link"
        data-route={byId ? undefined : ''}
        data-session-id={byId ? rest.title : undefined}
        className="oz-route"
      >
        {children}
      </Link>
    );
  }
  const own = !!href && href.startsWith('/') && !href.startsWith('//');
  return (
    <a
      {...rest}
      href={href}
      className={`text-primary font-medium wrap-anywhere underline ${className || ''}`}
      data-incomplete={href === 'streamdown:incomplete-link'}
      data-streamdown="link"
      rel="noreferrer"
      target={own ? undefined : '_blank'}
    >
      {children}
    </a>
  );
}
const MD = { a: MdLink };

function htmlBlocks(text: string): string[] {
  const out: string[] = [];
  const re = /```html\n([\s\S]*?)```/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) out.push(m[1]);
  return out;
}

/** Small corner key inside an inline artifact preview that opens the artifact
 *  full screen — in this window (back = the chat), never a new tab: on the phone
 *  a new tab is a browsing context without the app's cookies (the owner's 12-02
 *  tap read `{"error":"device token required"}` there). Matches the artifacts
 *  list page's corner key (components/app/artifacts-screen.tsx). */
function OpenLink({
  src,
  name,
  className = '',
}: {
  src: string;
  name: string;
  className?: string;
}) {
  const label = openLabel(name);
  return (
    <a
      href={src}
      data-artifact-open=""
      data-testid="artifact-open"
      onPointerDown={(e) => e.stopPropagation()}
      aria-label={label}
      title={label}
      className={`oz-k sm text-[var(--oz-text)] ${className}`}
    >
      <LineIcon name="external" size={12} />
    </a>
  );
}

/** Full-width key under an inline artifact: tap = its full URL on the clipboard. */
function CopyLinkBar({ src, name }: { src: string; name: string }) {
  const { copied, copy } = useCopyLink(src);
  return (
    <button
      type="button"
      onClick={copy}
      onPointerDown={(e) => e.stopPropagation()}
      data-artifact-open=""
      data-testid="artifact-copy"
      aria-label={copied ? `${name} link copied` : `copy link to ${name}`}
      className={`oz-k sm mt-1 w-full ${copied ? 'ok' : 'text-[var(--oz-text)]'}`}
    >
      <LineIcon name={copied ? 'check' : 'copy'} size={12} />
      {copied ? 'copied' : 'copy link'}
    </button>
  );
}

/** An html artifact in the chat: the page in a scriptless frame. The frame loads only near the
 *  screen, 4 at a time across the page (useQueuedMount, the gallery's rule): every frame of the last
 *  60 messages loaded at once, each with every picture its page names — 23 frames on MAIN on 12-08
 *  12:13, nine of a page naming 150 pictures — and that flood spent the phone's request budget (the
 *  voice token then answered 429). Until then an empty box of the frame's size holds its place. */
function HtmlPreview({ src, name }: { src: string; name: string }) {
  const { hostRef, mounted, finish } = useQueuedMount<HTMLDivElement>();
  return (
    <>
      <div
        ref={hostRef}
        data-testid="artifact-preview"
        data-artifact-kind="html"
        data-frame-mounted={mounted ? '1' : '0'}
        className="relative mt-1"
      >
        {mounted ? (
          <iframe
            // allow-same-origin (11-24): the load must ride the pinned channel —
            // a fully sandboxed iframe is opaque-origin, invisible to sw.js, and
            // went straight to the edge relay. allow-scripts stays off.
            sandbox="allow-same-origin"
            src={src}
            title={name}
            onLoad={finish}
            onError={finish}
            className="block h-64 w-full border border-[var(--oz-border)] bg-white"
          />
        ) : (
          <div className="block h-64 w-full border border-[var(--oz-border)] bg-white" />
        )}
        <OpenLink src={src} name={name} className="absolute top-1.5 right-1.5 z-10" />
      </div>
      <CopyLinkBar src={src} name={name} />
    </>
  );
}

/** Inline viewer for one artifact reference. md/text are fetched and shown
 *  (md via markdown); html/audio/pdf/image/video get native-ish embeds — an image
 *  taps open in the chat's own full-screen view (`onZoom`). Silent while the
 *  file is missing (agent may still be writing it mid-stream). */
function ArtifactView({
  src,
  kind,
  onZoom,
}: {
  src: string;
  kind: string;
  onZoom?: (src: string) => void;
}) {
  const name = artifactName(src);
  const [text, setText] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const needsText = kind === 'md' || kind === 'text';
  useEffect(() => {
    if (!needsText) return;
    let live = true;
    fetch(src)
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
      .then((t) => live && setText(t))
      .catch(() => live && setText(null));
    return () => {
      live = false;
    };
  }, [src, needsText]);

  if (kind === 'html') return <HtmlPreview src={src} name={name} />;
  if (kind === 'image') {
    // a picture the agent linked shows in the chat (owner 12-02: "png in session should display");
    // its load rides the page's own credential (the pinned channel / the cookie), as the html frame's
    if (missing) return null;
    return (
      <>
        <div data-testid="artifact-preview" data-artifact-kind="image" className="relative mt-1">
          <button
            type="button"
            onClick={() => onZoom?.(src)}
            aria-label={`view ${name}`}
            className="block"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={src}
              alt={name}
              onError={() => setMissing(true)}
              className="max-h-64 max-w-full border border-[var(--oz-border)]"
            />
          </button>
          <OpenLink src={src} name={name} className="absolute top-1.5 right-1.5 z-10" />
        </div>
        <CopyLinkBar src={src} name={name} />
      </>
    );
  }
  if (kind === 'audio') {
    return (
      <>
        <audio controls src={src} className="mt-1 w-full" preload="none" />
        <CopyLinkBar src={src} name={name} />
      </>
    );
  }
  if (kind === 'video') {
    // nothing loads until play (the route serves no ranges: a film is one whole answer)
    return (
      <>
        <video
          controls
          playsInline
          preload="none"
          src={src}
          data-testid="artifact-preview"
          data-artifact-kind="video"
          className="mt-1 max-h-64 w-full border border-[var(--oz-border)]"
        />
        <CopyLinkBar src={src} name={name} />
      </>
    );
  }
  if (kind === 'pdf') {
    return (
      <>
        <a href={src} className="oz-chip mt-1 text-[var(--oz-info)]">
          <LineIcon name="artifact" size={13} />
          {name} — tap to view
        </a>
        <CopyLinkBar src={src} name={name} />
      </>
    );
  }
  if (text === null) return null;
  const body = text.length > 20000 ? `${text.slice(0, 20000)}…` : text;
  return (
    <>
      <div
        data-testid="artifact-preview"
        data-artifact-kind={kind}
        className="oz-box mt-1 px-2 py-1"
      >
        <div className="flex min-w-0 items-center gap-1.5 text-[10px] text-[var(--oz-dim)]">
          <LineIcon name="attach" size={11} className="shrink-0" />
          <span className="min-w-0 flex-1 truncate">{name}</span>
          <OpenLink src={src} name={name} className="shrink-0" />
        </div>
        {kind === 'md' ? (
          <div className="mt-1 max-h-96 overflow-auto">
            <Streamdown mode="static">{body}</Streamdown>
          </div>
        ) : (
          <pre className="mt-1 max-h-64 overflow-auto text-[10px] whitespace-pre-wrap text-[var(--oz-dim)]">
            {body}
          </pre>
        )}
      </div>
      <CopyLinkBar src={src} name={name} />
    </>
  );
}

/** Split a user message into prose and attached-file segments (proxy fences files). */
function fileChunks(text: string): { kind: 'prose' | 'file'; name?: string; body: string }[] {
  const out: { kind: 'prose' | 'file'; name?: string; body: string }[] = [];
  const re = /\n?--- attached file: ([^\n]+) ---\n```[^\n]*\n([\s\S]*?)```/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push({ kind: 'prose', body: text.slice(last, m.index) });
    out.push({ kind: 'file', name: m[1], body: m[2] });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ kind: 'prose', body: text.slice(last) });
  return out;
}

/** What the user actually typed in a sent message — attached-file fences
 *  stripped (composer history recall). Empty for attachment-only sends. */
export function userProse(text: string): string {
  return fileChunks(text)
    .filter((c) => c.kind === 'prose')
    .map((c) => c.body)
    .join('\n')
    .trim();
}

function fmtTime(t: number): string {
  if (!t) return '';
  return new Date(t).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** Committed horizontal swipe on a message opens the history browser; the
 *  threshold itself lives in useSwipeX (48px default). */

export function SessionMessage({
  m,
  queued,
  mi,
  hit,
  q = '',
  routes,
  sessions,
  onOpenHistory,
  raw,
  onCopyLocator,
  sessionHref,
  rest,
}: {
  m: Msg;
  queued?: boolean;
  /** index in the session's message list — the search jump target anchor */
  mi?: number;
  /** transcript search hit — ring the whole message (markdown-safe) */
  hit?: boolean;
  /** active search term — marked inside user prose (assistant goes through
   *  markdown, only ringed) */
  q?: string;
  /** sessions a `→ <title>` route tag in an assistant reply links to */
  routes?: RouteTarget[];
  /** the sessions of this computer: an id of one of them in an assistant reply links to it */
  sessions?: RouteTarget[];
  /** the full-log view: the reply exactly as written, [mood] tags visible */
  raw?: boolean;
  /** horizontal swipe on the message: 'older' = dragged right (into the
   *  past), 'newer' = dragged left (back toward the present) */
  onOpenHistory?: (mi: number, dir: 'older' | 'newer') => void;
  /** offer copying the message's locator (the session URL the page is on with
   *  the message's id in it: it opens that message, lib/msg-link.ts) — the component puts the copy chip on the meta line (option B,
   *  message-copy-options wireframe). Left off in surfaces without the page
   *  context: the history browser's one-message card, the full log. */
  onCopyLocator?: (c: LocatorCopy) => void;
  /** the real session id (pinRef) the locator URL names */
  sessionHref?: string | null;
  /** O4 (slice 2, on hold): the owner talked over this reply and an answer came instead — the rest was not spoken;
   *  ▶ plays it */
  rest?: { onPlay: () => void } | null;
}) {
  const [lightbox, setLightbox] = useState<string | null>(null);
  // html blocks render directly (sandboxed); this holds the one showing code
  const [rawIdx, setRawIdx] = useState(-1);
  // the copy chip's amber flash: this message's locator just landed on the clipboard
  const [hot, setHot] = useState(false);
  const hotTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (hotTimer.current) clearTimeout(hotTimer.current);
    },
    []
  );
  const isUser = m.role === 'user';
  // who wrote it decides which marks are painted as plain labels (lib/plain-marks.ts)
  const by = !isUser ? 'agent' : m.from || m.auto || m.internal ? 'machine' : 'owner';
  // images a user's text names with a marker (they show inline, not again at the end)
  const inlineImgs = new Set<number>();
  if (isUser && m.images?.length)
    for (const c of fileChunks(m.text))
      if (c.kind === 'prose')
        for (const k of splitMarkers(c.body, m.images.length).used) inlineImgs.add(k);
  // the two speakers wear the theme's pill (R10); (auto), (internal) and another role's name stay
  // bare words. No tag carries brackets (owner 12-15): "you", "agent", "auto", "← MAIN"
  const pill = !m.internal && (isUser ? !m.auto : m.role === 'assistant');
  const htmls = isUser ? [] : htmlBlocks(m.text);
  const stamp = fmtTime(m.written || m.time);
  const copyable = !!onCopyLocator && !!sessionHref && !!m.id;
  // option B (owner, message-copy-options wireframe): the meta line's chip is the ONLY copy
  // target — the bubble stays pure text, so Android's native selection on it is never fought.
  // A swipe that starts on the chip is retargeted by the swipe hook's pointer capture and
  // never lands here as a click.
  const copyLocator = useCallback(() => {
    if (!onCopyLocator || !sessionHref || !m.id) return;
    void copyText(msgLink(sessionHref, m.id)).then((ok) => {
      if (!ok) return;
      setHot(true);
      if (hotTimer.current) clearTimeout(hotTimer.current);
      hotTimer.current = setTimeout(() => setHot(false), 600);
      onCopyLocator({ mid: m.id!, sid: sessionHref });
    });
  }, [onCopyLocator, sessionHref, m.id]);
  // horizontal swipe on the message → history browser (touch-safe: the hook
  // preventDefaults native scroll before it claims the gesture)
  const swipeRef = useSwipeX<HTMLDivElement>({
    onCommit: (dir) => {
      if (onOpenHistory && mi !== undefined) onOpenHistory(mi, dir);
    },
    ignoreStart: (t) =>
      !!(
        t instanceof Element && t.closest('[data-lightbox], [data-artifact-open], [data-copy-chip]')
      ) || inSideScroller(t),
  });

  return (
    <div
      ref={swipeRef}
      data-mi={mi}
      // the message's id: the transcript keeps a scrolled-up reader's place by it
      data-mid={m.id}
      // pan-x too: an ancestor's pan-y would forbid a code block's own sideways pan
      style={{ touchAction: 'pan-x pan-y' }}
      data-from={isUser ? (m.from ? m.from.session : m.auto ? 'auto' : 'you') : undefined}
      className={`scroll-mt-24 text-[13.5px] leading-relaxed break-words ${hit ? 'oz-hit' : ''} ${m.internal ? 'oz-internal' : ''} ${isUser && m.from ? 'oz-from' : ''} ${isUser && m.auto && !m.from ? 'oz-auto' : ''}`}
    >
      {/* "you" / "← MAIN" / "agent" — the word list says agent, not assistant; a message
          another session wrote names it (a tap opens that session). No brackets (owner 12-15) */}
      <div className="oz-who">
        {isUser && m.from && !m.internal ? (
          m.from.root ? (
            <span data-testid="msg-from" className="text-[var(--oz-info)]">
              ← {senderName(m.from)}
            </span>
          ) : (
            <Link
              href={`/session/${slugify(m.from.title) || m.from.session}`}
              data-testid="msg-from"
            >
              ← {senderName(m.from)}
            </Link>
          )
        ) : (
          <span
            className={
              pill
                ? isUser
                  ? 'oz-wt you'
                  : 'oz-wt'
                : isUser && !m.auto
                  ? 'text-[var(--oz-success)]'
                  : 'text-[var(--oz-dim)]'
            }
          >
            {m.internal
              ? 'internal'
              : isUser
                ? m.auto
                  ? 'auto'
                  : 'you'
                : m.role === 'assistant'
                  ? 'agent'
                  : m.role}
          </span>
        )}
        {m.switchLine && (
          <span data-testid="switch-line" className="text-[10px] text-[var(--oz-dim)]">
            · said at the switch
          </span>
        )}
        {stamp && <time>{stamp}</time>}
        {queued && (
          <span className="oz-breathe text-[10px] text-[var(--oz-success)]">● queued</span>
        )}
        {/* option B (message-copy-options wireframe): the meta line's chip is the only copy
            target — the bubble stays pure text, so Android's native selection is never fought */}
        {copyable && (
          <button
            type="button"
            data-copy-chip=""
            data-testid="copy-locator"
            aria-label={`copy locator for ${stamp || 'message'}`}
            onClick={copyLocator}
            className={`oz-cbtn ${hot ? 'hot' : ''}`}
          >
            <LineIcon name={hot ? 'check' : 'copy'} size={9} />
            copy
          </button>
        )}
      </div>
      {isUser ? (
        fileChunks(m.text).map((c, i) =>
          c.kind === 'prose' ? (
            <span key={i} className="whitespace-pre-wrap">
              {/* a pasted picture's `📷 image N` marker shows the picture itself, at the place the
                  owner pasted it (the old end-of-message list still shows any with no marker) */}
              {splitMarkers(
                i && by === 'owner' ? c.body : plainMarks(c.body, by),
                m.images?.length || 0
              ).pieces.map((p, k) =>
                'img' in p ? (
                  <button
                    key={k}
                    type="button"
                    data-testid="msg-inline-img"
                    aria-label={`image ${p.img + 1}`}
                    onClick={() => setLightbox(m.images[p.img])}
                    className="mx-0.5 inline-block align-middle"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={m.images[p.img]}
                      alt={`image ${p.img + 1}`}
                      className="max-h-24 max-w-[60%] border border-[var(--oz-border)]"
                    />
                  </button>
                ) : (
                  <Marked key={k} text={p.text} q={q} />
                )
              )}
            </span>
          ) : (
            <details key={i} className="oz-box my-1 px-2 py-1 text-xs">
              <summary className="flex cursor-pointer items-center gap-1.5 text-[var(--oz-dim)]">
                <LineIcon name="attach" size={11} />
                {c.name}
              </summary>
              <pre className="mt-1 max-h-40 overflow-auto text-[10px] whitespace-pre-wrap text-[var(--oz-dim)]">
                {c.body.slice(0, 4000)}
                {c.body.length > 4000 ? '…' : ''}
              </pre>
            </details>
          )
        )
      ) : (
        // a finished reply renders static: streaming mode shows NOTHING until its
        // startTransition commits, and while the page re-renders every frame (hands-free
        // mic meter) no transition ever commits — 11-30 empty "(agent)" bubbles. The app
        // gets whole texts by polling; only a reply still running keeps streaming mode.
        <Streamdown components={MD} mode={m.done === false ? 'streaming' : 'static'}>
          {(() => {
            // mood tags never show as brackets in the chat; the raw text stays in m.text (the
            // speech deck reads it) and in the full-log view (raw)
            const words = raw ? m.text : chatText(m.text, { streaming: m.done === false });
            const shown = plainMarks(words, by);
            const tagged = routes ? linkRouteTags(shown, routes) : shown;
            return sessions ? linkSessionIds(tagged, sessions) : tagged;
          })()}
        </Streamdown>
      )}

      {/* full log: the tool calls this message made, compact and muted */}
      {m.log?.length ? (
        <div className="oz-log">
          {m.log.map((l, i) => (
            <div key={i}>· {l}</div>
          ))}
        </div>
      ) : null}

      {/* html blocks render inline by default (sandbox="" — no scripts, no
          forms, no same-origin); tap toggles the raw code view */}
      {htmls.map((src, i) => (
        <div key={`h${i}`} className="mt-1">
          <button onClick={() => setRawIdx(rawIdx === i ? -1 : i)} className="oz-k sm">
            {rawIdx === i ? 'show rendered' : 'show code'}
          </button>
          {rawIdx === i ? (
            <pre className="mt-1 max-h-40 overflow-auto text-[10px] whitespace-pre-wrap text-[var(--oz-dim)]">
              {src.slice(0, 4000)}
              {src.length > 4000 ? '…' : ''}
            </pre>
          ) : (
            <iframe
              sandbox=""
              srcDoc={src}
              title={`html preview ${i + 1}`}
              className="mt-1 h-64 w-full border border-[var(--oz-border)] bg-white"
            />
          )}
        </div>
      ))}

      {/* artifact files the agent linked — every file type arrives through
          the chat (html frame, rendered md, text, pdf card, audio player) */}
      {!isUser &&
        artifactRefs(m.text).map((a) => (
          <ArtifactView key={a.src} src={a.src} kind={a.kind} onZoom={setLightbox} />
        ))}

      {m.images?.map((src, j) =>
        src && !inlineImgs.has(j) ? (
          <button key={`i${j}`} onClick={() => setLightbox(src)} className="block">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={src}
              alt="attachment"
              className="mt-1 max-h-48 border border-[var(--oz-border)]"
            />
          </button>
        ) : null
      )}

      {/* files the brain keeps: a tap opens the file in this window (the pdf card's way — a new
          tab on the phone holds none of the app's cookies) */}
      {m.files?.map((f, j) => (
        <a
          key={`f${j}`}
          href={f.url}
          target={f.url.startsWith('/') && !f.url.startsWith('//') ? undefined : '_blank'}
          rel="noreferrer"
          data-testid="msg-file"
          className="oz-chip mt-1 mr-1 max-w-full text-[var(--oz-info)]"
        >
          <LineIcon name="attach" size={13} />
          <span className="truncate">{f.name}</span>
          <span className="text-[var(--oz-dim)] tabular-nums">{fmtSize(f.size)}</span>
        </a>
      ))}

      {rest && (
        <button type="button" onClick={rest.onPlay} data-testid="rest-chip" className="oz-chip mt-1 text-[var(--oz-info)]">
          ▶ rest
        </button>
      )}

      {lightbox && (
        <div
          data-lightbox
          onClick={() => setLightbox(null)}
          onPointerDown={(e) => e.stopPropagation()}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 p-4"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={lightbox} alt="attachment" className="max-h-full max-w-full object-contain" />
        </div>
      )}
    </div>
  );
}

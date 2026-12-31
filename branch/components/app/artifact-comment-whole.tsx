'use client';

/** An artifact opened on its own, as it is, with the comment field and "send back" under it
 *  (components/app/artifact-comment-bar). Every such load lands here (lib/artifact-comments,
 *  opensOnItsOwn), but for a page that marks points of its own.
 *
 *  The artifact keeps a screen of its own above the field, so a slide deck or a page sized by the screen
 *  looks as it does alone. A page's frame runs nothing; a sealed live page (.live.html) stays in the app's
 *  envelope, which is what keeps it from walking its frame to another address (lib/live-artifact). */
import { useCallback, useEffect, useState } from 'react';
import { ArtifactCommentBar, type Typed } from '@/components/app/artifact-comment-bar';
import { type Where, addressOf } from '@/lib/artifact-comments';
import { kindOf } from '@/lib/artifact-kind';

function srcOf(name: string, at: Where, flag: string): string {
  const [file, query = ''] = addressOf(name, at).split('?');
  return `/api/artifact/${file}?${query ? `${query}&` : ''}${flag}`;
}

export function ArtifactCommentWhole({
  name,
  at,
  to = null,
  ask = '',
  typed,
}: {
  name: string;
  at: Where;
  /** the session the page itself names, if it does */
  to?: string | null;
  /** a live page's own query */
  ask?: string;
  typed?: Typed;
}) {
  /** the file did not come: asked once more when the box has answered, as that renews a run-out sign-in,
   *  which a frame's own load cannot do */
  const [failed, setFailed] = useState(false);
  const [renewed, setRenewed] = useState(false);
  const [tries, setTries] = useState(0);
  const again = failed && renewed && tries === 0;
  useEffect(() => {
    if (!again) return;
    setTries(1);
    setFailed(false);
  }, [again]);
  // again once the box has answered: the app writes its own title when it wakes
  useEffect(() => {
    document.title = name;
  }, [name, renewed]);
  const onLoaded = useCallback(() => setRenewed(true), []);

  return (
    <main className="flex h-dvh w-full flex-col" data-testid="comment-whole">
      {failed && renewed && tries > 0 ? (
        <p className="min-h-0 flex-1 px-3 py-6 text-[13px]" data-testid="comments-problem">
          {name} could not be opened
        </p>
      ) : (
        <Shown key={tries} name={name} at={at} ask={ask} onFail={() => setFailed(true)} />
      )}
      <div className="border-t border-[var(--oz-border)] px-2 pt-1.5 pb-[max(0.375rem,env(safe-area-inset-bottom))]">
        <ArtifactCommentBar name={name} at={at} to={to} onLoaded={onLoaded} typed={typed} />
      </div>
    </main>
  );
}

const FILL = 'min-h-0 w-full flex-1';

function Shown({
  name,
  at,
  ask,
  onFail,
}: {
  name: string;
  at: Where;
  ask: string;
  onFail: () => void;
}) {
  const kind = kindOf(name);
  const live = /\.live\.html$/i.test(name);
  const plain = srcOf(name, at, 'plain=1');
  // the place in the page the link named (#…)
  const [hash] = useState(() => (typeof location === 'undefined' ? '' : location.hash));

  /** an answer in json is the server's refusal: every file comes as a page. And a link in the page leaves
   *  this view: inside the frame it would open over a field that still belongs to the page before it */
  const onLoad = (e: React.SyntheticEvent<HTMLIFrameElement>) => {
    const doc = e.currentTarget.contentDocument;
    if (doc?.contentType === 'application/json') return onFail();
    if (live) return;
    doc?.addEventListener('click', (ev) => {
      const a = (ev.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!a || a.getAttribute('href')?.startsWith('#') || !/^https?:$/.test(a.protocol)) return;
      ev.preventDefault();
      if (a.target === '_blank') window.open(a.href, '_blank', 'noopener');
      else location.assign(a.href);
    });
  };

  if (kind === 'image')
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={plain}
        alt={name}
        onError={onFail}
        data-testid="comments-page"
        className={`${FILL} object-scale-down`}
      />
    );
  if (kind === 'video')
    return (
      <video
        controls
        playsInline
        preload="metadata"
        src={plain}
        onError={onFail}
        data-testid="comments-page"
        className={`${FILL} bg-black`}
      />
    );
  if (kind === 'audio')
    return (
      <div className={`${FILL} flex items-center px-3`}>
        <audio
          controls
          preload="metadata"
          src={plain}
          onError={onFail}
          data-testid="comments-page"
          className="w-full"
        />
      </div>
    );
  if (kind === 'pdf')
    // no phone draws a pdf inside a page: its link opens the file itself
    return (
      <div className={`${FILL} flex items-center justify-center px-3`}>
        <a href={plain} data-testid="comments-page" className="underline">
          open {name}
        </a>
      </div>
    );
  return (
    <iframe
      data-testid="comments-page"
      // the envelope is the app's own page and holds the sealed one; any other page runs nothing
      sandbox={live ? undefined : 'allow-same-origin'}
      allow={live ? '' : 'fullscreen; autoplay; picture-in-picture'}
      src={`${live ? srcOf(name, at, ask ? `${ask}&framed=1` : 'framed=1') : kind === 'html' ? plain : `${plain}&page=1`}${hash}`}
      title={name}
      onLoad={onLoad}
      className={`${FILL} border-0 bg-white`}
      style={{ colorScheme: 'light dark' }}
    />
  );
}

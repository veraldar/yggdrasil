'use client';

/** The `models` block of a root's settings page (both of them): one line per use — the job, the model that does it and where that runs. A tap
 *  opens that use's own page (/roots/<root>/models/<use>). The brain answers which model does what from memory, and the app adds what only it
 *  knows: the voices. A root whose brain is older shows MAIN's model and the voices, and says it needs an update; one that is off keeps what
 *  home last knew of it, read-only. */
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { type ProviderInfo, normalizeProvidersResponse } from '@/lib/providers';
import { useHashHold } from '@/lib/use-hash-hold';
import {
  USE_WORDS,
  type Uses,
  type Voices,
  decisionState,
  hostname,
  isLoopback,
  mergeProviders,
  normalizeUses,
  sameModel,
  shownName,
  sttNow,
  voiceNow,
  whereLine,
} from '@/lib/uses';

/** what home last knew of a root: enough for MAIN's model while its brain cannot say which model does what */
type Known = {
  models?: string[];
  roles?: { name: string; model?: string | null }[];
  engines?: { name: string; model?: string | null }[];
};

type State = 'loading' | 'ok' | 'old' | 'unread';

export function ModelsBlock({
  rootId,
  slug,
  rootName,
  isHome,
  homeName,
  reachable,
}: {
  rootId: string;
  slug: string;
  rootName: string;
  isHome: boolean;
  /** the home root's name: speech-to-text is set there */
  homeName: string;
  reachable: boolean;
}) {
  useHashHold('models');
  const enc = encodeURIComponent(rootId);
  const [uses, setUses] = useState<Uses | null>(null);
  const [state, setState] = useState<State>('loading');
  const [voices, setVoices] = useState<Voices | null>(null);
  const [speech, setSpeech] = useState<ProviderInfo[]>([]);
  const [known, setKnown] = useState<Known | null>(null);

  const load = useCallback(async () => {
    const get = async (url: string) => {
      const r = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(14_000) }).catch(() => null);
      return { status: r?.status ?? 0, body: r ? ((await r.json().catch(() => null)) as unknown) : null };
    };
    const u = get(`/api/roots/${enc}/uses`).then(async (r) => {
      const d = r.status === 200 ? normalizeUses(r.body) : null;
      setUses(d);
      setState(d ? 'ok' : (r.body as { outdated?: boolean } | null)?.outdated ? 'old' : 'unread');
      if (!d) {
        const s = await get(`/api/roots/${enc}/settings`);
        if (s.status === 200) setKnown(s.body as Known);
      }
    });
    const v = get(`/api/voices${isHome ? '' : `?root=${enc}`}`).then((r) => {
      const d = r.status === 200 ? (r.body as Voices | null) : null;
      if (d && Array.isArray(d.voices)) setVoices(d);
    });
    // the speech server is home's: its name and what its computer is called are home's provider's
    const p = get('/api/provider').then((r) => setSpeech(normalizeProvidersResponse(r.body).providers));
    await Promise.all([u, v, p]);
  }, [enc, isHome]);

  useEffect(() => {
    void load();
    const again = () => {
      if (!document.hidden) void load();
    };
    const every = setInterval(again, 15_000);
    document.addEventListener('visibilitychange', again);
    return () => {
      clearInterval(every);
      document.removeEventListener('visibilitychange', again);
    };
  }, [load]);

  const base = `/roots/${slug}`;
  const live = reachable && state === 'ok';
  const main = uses?.uses.find((u) => u.id === 'main');
  const text = (id: string) => uses?.uses.find((u) => u.id === id);
  const names = [
    ...(uses?.uses.map((u) => u.runs) ?? []),
    ...(voices?.voices.map((v) => v.model || '') ?? []),
    voices ? sttNow(voices) : '',
  ];

  const voiceServer = (): string => {
    if (!voices?.host) return '';
    const p = mergeProviders(speech).find(({ p }) => hostname(p.baseURL) === hostname(voices.host!))?.p;
    if (p) return whereLine(p.runsOn, p.name);
    return isLoopback(voices.host) ? `on ${homeName || 'this computer'}` : `on ${voices.host}`;
  };

  const knownMain =
    main?.runs ||
    known?.roles?.find((r) => r.name === 'coordinator')?.model ||
    known?.engines?.find((e) => e.name === 'root')?.model ||
    known?.models?.[0] ||
    '';

  const jobRow = (id: 'decision' | 'rollup' | 'card' | 'hello') => {
    const u = text(id);
    if (!u) return null;
    const same = !u.model && !!main && sameModel(u.runs, main.runs);
    const where =
      id === 'decision' ? decisionState(uses!.level) : same ? '' : whereLine(u.runs_on, u.provider_name);
    return (
      <Row
        key={id}
        id={id}
        label={USE_WORDS[id].line}
        model={same ? 'same as MAIN' : shownName(u.runs, names)}
        dim={same}
        where={where}
        href={live ? `${base}/models/${id}` : ''}
      />
    );
  };

  return (
    <section
      id="models"
      className={`oz-blk ${reachable ? '' : 'oz-gone'}`}
      data-testid="models-block"
      data-root={rootId}
      data-state={state}
      style={{ scrollMarginTop: 8 }}
    >
      <h2>models</h2>
      <div>
        <p className="oz-grp pt-0!">in a session</p>
        <ul className="sv-list use">
          <Row
            id="main"
            label={USE_WORDS.main.line}
            model={knownMain ? shownName(knownMain, names) : '…'}
            where={main ? whereLine(main.runs_on, main.provider_name) : ''}
            href={live ? `${base}/models/main` : ''}
          />
          <Row id="roles" label="text, other roles" model="each role has its own" dim where="opens roles" href={`${base}/roles`} />
          {voices?.on && (
            <>
              <Row
                id="stt"
                label={USE_WORDS.stt.line}
                model={sttNow(voices) ? shownName(sttNow(voices), names) : '…'}
                where={isHome ? voiceServer() : [`set on ${homeName || 'home'}`, voiceServer()].filter(Boolean).join(' · ')}
                // voice to text is home's agent's: another root's line is read-only
                href={isHome && reachable && state === 'ok' ? `${base}/models/stt` : ''}
              />
              {(['en', 'fr'] as const).map((lang) => {
                const now = voiceNow(voices, lang);
                return (
                  <Row
                    key={lang}
                    id={`tts-${lang}`}
                    label={USE_WORDS[`tts-${lang}`].line}
                    model={[now.model ? shownName(now.model, names) : '', `voice ${now.id}`].filter(Boolean).join(' · ')}
                    where={now.gone ? `${voices.own?.[lang]} · gone, ${isHome ? 'the default' : 'home’s'} speaks` : voiceServer()}
                    href={reachable ? `${base}/models/tts-${lang}` : ''}
                  />
                );
              })}
            </>
          )}
        </ul>

        {uses && (
          <>
            {text('decision') && (
              <>
                <p className="oz-grp">decisions</p>
                <ul className="sv-list use">{jobRow('decision')}</ul>
              </>
            )}
            <p className="oz-grp">small jobs</p>
            <ul className="sv-list use">
              {jobRow('rollup')}
              {jobRow('card')}
              {jobRow('hello')}
            </ul>
          </>
        )}

        {state === 'old' && (
          <p className="pt-2 text-[11px] text-[var(--oz-dim)]" data-testid="models-note">
            {rootName} needs an update for this
          </p>
        )}
        {state === 'unread' && (
          <p className="pt-2 text-[11px] text-[var(--oz-dim)]" data-testid="models-note">
            {reachable ? `${rootName} did not answer` : `${rootName} is off: last known`}
          </p>
        )}
      </div>
    </section>
  );
}

/** one use: a link to its own page, or a line to read (`href` empty) */
function Row({
  id,
  label,
  model,
  where,
  href,
  dim = false,
}: {
  id: string;
  label: string;
  model: string;
  where: string;
  href: string;
  dim?: boolean;
}) {
  const body = (
    <>
      <span className="t">
        <small>{label}</small>
        <em className={dim ? 'dim' : undefined} data-testid="use-model">
          {model}
        </em>
        {where && <small data-testid="use-where">{where}</small>}
      </span>
      {href && (
        <span className="go" aria-hidden="true">
          ›
        </span>
      )}
    </>
  );
  return (
    <li data-testid={`use-${id}`}>
      {href ? (
        <Link href={href} className="hit">
          {body}
        </Link>
      ) : (
        <span className="hit">{body}</span>
      )}
    </li>
  );
}

'use client';

/** The voice one root speaks ONE language in (/roots/[root]/models/tts-en · tts-fr, skin-spec §13.6). The first choice is "same as home"
 *  (home: the app's own default); a root that picked none speaks in home's. The choice is kept on that root (`PUT /api/roots/<root>/voice`),
 *  nothing on this device. The voice decides the model. "hear it" says one fixed line in the voice shown through the one player
 *  (lib/speech.ts): it stops with everything else, sends no turn and marks nothing heard. Its key shows it is waiting from the tap until
 *  the first sound (or until there will be none). */
import { useCallback, useEffect, useRef, useState } from 'react';
import { type VoiceLang, type Voices, shownName, voiceNow } from '@/lib/uses';

const LABEL: Record<VoiceLang, string> = { en: 'english', fr: 'français' };
const line = (lang: VoiceLang, name: string) =>
  lang === 'fr' ? `Voici la voix de ${name}.` : `This is how ${name} sounds.`;

export function VoiceChoice({
  lang,
  rootId,
  rootName,
  isHome,
  reachable,
}: {
  lang: VoiceLang;
  rootId: string;
  rootName: string;
  isHome: boolean;
  reachable: boolean;
}) {
  const [data, setData] = useState<Voices | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const url = `/api/voices${isHome ? '' : `?root=${encodeURIComponent(rootId)}`}`;

  const load = useCallback(async () => {
    const r = await fetch(url, { cache: 'no-store' }).catch(() => null);
    const d = r?.ok ? ((await r.json().catch(() => null)) as Voices | null) : null;
    if (d && Array.isArray(d.voices)) setData(d);
  }, [url]);
  useEffect(() => void load(), [load]);

  // the line being heard ends with the page
  const heard = useRef<(() => void) | null>(null);
  const [wait, setWait] = useState(false); // tapped, no sound yet
  const unwatch = useRef<(() => void) | null>(null);
  const tap = useRef(0);
  useEffect(
    () => () => {
      tap.current++;
      unwatch.current?.();
      heard.current?.();
    },
    []
  );

  const save = async (id: string | null) => {
    if (busy || !data) return;
    const was = data;
    const own = { ...data.own };
    if (id) own[lang] = id;
    else delete own[lang];
    setErr('');
    setBusy(true);
    setData({ ...data, own, ...(isHome ? { home: own } : {}) }); // shown at once, taken back if it was not saved
    const r = await fetch(`/api/roots/${encodeURIComponent(rootId)}/voice`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ voice: { [lang]: id } }),
    }).catch(() => null);
    if (!r?.ok) {
      const d = (await r?.json().catch(() => null)) as { error?: string } | null;
      setData(was);
      setErr(r ? d?.error || `${rootName} did not save it (${r.status})` : `${rootName} did not answer`);
    } else await load();
    setBusy(false);
  };

  const own = data?.own?.[lang] ?? '';
  const old = !!data && !data.own && reachable;
  const fixed = !data || busy || !reachable || old;
  const now = data ? voiceNow(data, lang) : null;
  /** what the first choice gives: home's voice, else the default */
  const without = data ? voiceNow({ ...data, own: {} }, lang).id : '…';
  const first = isHome ? `default · ${data?.today[lang] ?? '…'}` : `same as home · ${without}`;
  const shown = !now
    ? '…'
    : now.gone
      ? `${own} · gone, ${isHome ? 'the default' : 'home’s'} speaks`
      : now.id;

  const hear = async () => {
    if (!data || !now) return;
    const offered = data.voices.some((v) => v.id === now.id && v.lang === lang);
    const mine = ++tap.current;
    unwatch.current?.(); // the line before this one: its end is not this one's
    unwatch.current = null;
    setWait(true);
    const m = await import('@/lib/speech').catch(() => null);
    if (mine !== tap.current) return; // tapped again meanwhile, or the page is gone
    if (!m) return setWait(false);
    heard.current = m.stopSpeech;
    // a voice the list does not have (the app's own on a small speech server) needs no naming: it is what speaks anyway
    m.startSpeech(line(lang, rootName), '', { root: '', sample: { voice: offered ? now.id : '', lang } });
    // 'loading' until the first sound; it plays, or it failed or was stopped: either way the wait is over
    const over = () => {
      if (m.getSpeech().phase === 'loading') return;
      unwatch.current?.();
      unwatch.current = null;
      setWait(false);
    };
    unwatch.current = m.subscribeSpeech(over);
    over();
  };

  if (data && !data.on) {
    return (
      <p className="note" data-testid="voice-none">
        no speech server on this computer
      </p>
    );
  }

  return (
    <section className={`oz-blk ${reachable ? '' : 'oz-gone'}`} data-testid="voice-block" data-root={rootId}>
      <h2 className="hd">
        voice
        <span className="r" data-testid="voice-model">
          {now?.model ? shownName(now.model) : ''}
        </span>
      </h2>
      <div>
        <div className="flex min-h-[34px] items-center gap-2 pb-2">
          <span className="min-w-0 flex-1 text-[13px] break-words" data-testid={`voice-now-${lang}`}>
            {shown}
          </span>
          <button
            type="button"
            className={wait ? 'oz-k wait' : 'oz-k'}
            style={{ flex: 'none', padding: '0 8px', fontSize: 11 }}
            disabled={!data}
            aria-busy={wait}
            aria-label={`hear it · ${LABEL[lang]}`}
            data-testid={`voice-hear-${lang}`}
            onClick={() => void hear()}
          >
            hear it
          </button>
        </div>
        <div className="oz-chips" role="group" aria-label={LABEL[lang]} data-testid={`voice-list-${lang}`}>
          {[{ id: '' }, ...(data?.voices.filter((v) => v.lang === lang) ?? [])].map((v) => (
            <button
              key={v.id || 'home'}
              type="button"
              disabled={fixed}
              aria-pressed={!!data && own === v.id}
              data-testid={`voice-opt-${lang}-${v.id || 'home'}`}
              onClick={() => {
                if (own !== v.id) void save(v.id || null);
              }}
            >
              {v.id || first}
            </button>
          ))}
        </div>
        {(err || old) && (
          <p
            role={err ? 'alert' : undefined}
            className="pt-2 text-[11px]"
            style={{ color: err ? 'var(--oz-danger)' : 'var(--oz-dim)' }}
            data-testid="voice-note"
          >
            {err || `${rootName} needs an update for this`}
          </p>
        )}
      </div>
    </section>
  );
}

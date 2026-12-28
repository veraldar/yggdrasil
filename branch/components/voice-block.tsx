'use client';

/** The voice block of a root's settings page (skin-spec §13.6): which voice this root speaks in, per language. A root that picked none
 *  speaks in home's; home that picked none speaks in the app's own ("default"). The choice is kept on that root (`PUT /api/roots/<root>/voice`),
 *  nothing on this device. "hear it" says one fixed line in the row's voice through the one player (lib/speech.ts): it stops with everything
 *  else, sends no turn and marks nothing heard. Its key shows it is waiting from the tap until the first sound (or until there will be none). */
import { useCallback, useEffect, useRef, useState } from 'react';

type Lang = 'en' | 'fr';
type Choice = Partial<Record<Lang, string>>;
type Data = {
  on: boolean;
  voices: { id: string; lang: Lang }[];
  today: Record<Lang, string>;
  home: Choice;
  /** null: that root's brain is from before voices, or home has not heard from it since */
  own: Choice | null;
};
const LANGS: [Lang, string][] = [
  ['en', 'english'],
  ['fr', 'français'],
];
const line = (lang: Lang, name: string) =>
  lang === 'fr' ? `Voici la voix de ${name}.` : `This is how ${name} sounds.`;

const ROW = { display: 'flex', alignItems: 'center', gap: 8, minHeight: 34, padding: '3px 0' } as const;
const LABEL = { minWidth: '5em', whiteSpace: 'nowrap', flex: 'none', fontSize: 11.5, color: 'var(--oz-dim)' } as const;

export function VoiceBlock({
  rootId,
  rootName,
  isHome,
  reachable,
}: {
  rootId: string;
  rootName: string;
  isHome: boolean;
  reachable: boolean;
}) {
  const [data, setData] = useState<Data | null>(null);
  const [apart, setApart] = useState(false); // "same as home: off" tapped, nothing picked yet: nothing is saved
  const [open, setOpen] = useState<Lang | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const url = `/api/voices${isHome ? '' : `?root=${encodeURIComponent(rootId)}`}`;

  const load = useCallback(async () => {
    const r = await fetch(url, { cache: 'no-store' }).catch(() => null);
    const d = r?.ok ? ((await r.json().catch(() => null)) as Data | null) : null;
    if (d && Array.isArray(d.voices)) setData(d);
  }, [url]);
  useEffect(() => void load(), [load]);

  // the line being heard ends with the page
  const heard = useRef<(() => void) | null>(null);
  const [wait, setWait] = useState<Lang | null>(null); // tapped, no sound yet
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

  const save = async (voice: Partial<Record<Lang, string | null>> | null) => {
    if (busy || !data) return;
    const was = data;
    const own: Choice = voice ? { ...data.own } : {};
    for (const [l, id] of Object.entries(voice ?? {}) as [Lang, string | null][])
      if (id) own[l] = id;
      else delete own[l];
    setErr('');
    setBusy(true);
    setData({ ...data, own, ...(isHome ? { home: own } : {}) }); // shown at once, taken back if it was not saved
    const r = await fetch(`/api/roots/${encodeURIComponent(rootId)}/voice`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ voice }),
    }).catch(() => null);
    if (!r?.ok) {
      const d = (await r?.json().catch(() => null)) as { error?: string } | null;
      setData(was);
      setErr(r ? d?.error || `${rootName} did not save it (${r.status})` : `${rootName} did not answer`);
    }
    setBusy(false);
  };

  if (data && !data.on) return null; // no speech server on this computer: no voice to pick

  const own = data?.own ?? {};
  const old = !!data && !data.own && reachable;
  const same = !isHome && !apart && !own.en && !own.fr;
  const fixed = !data || busy || !reachable || old;
  const offered = (l: Lang, id?: string) => !!id && !!data?.voices.some((v) => v.id === id && v.lang === l);
  /** the voice a root with no choice of its own speaks in */
  const homes = (l: Lang) => (data ? (offered(l, data.home[l]) ? data.home[l]! : data.today[l]) : '…');

  const hear = async (l: Lang) => {
    const id = offered(l, own[l]) ? own[l]! : offered(l, data?.home[l]) ? data!.home[l]! : data?.today[l];
    const mine = ++tap.current;
    unwatch.current?.(); // the line before this one: its end is not this one's
    unwatch.current = null;
    setWait(l);
    const m = await import('@/lib/speech').catch(() => null);
    if (mine !== tap.current) return; // the other key was tapped meanwhile, or the page is gone
    if (!m) return setWait(null);
    heard.current = m.stopSpeech;
    // a voice the list does not have (the app's own on a small speech server) needs no naming: it is what speaks anyway
    m.startSpeech(line(l, rootName), '', { root: '', sample: { voice: offered(l, id) ? id! : '', lang: l } });
    // 'loading' until the first sound; it plays, or it failed or was stopped: either way the wait is over
    const over = () => {
      if (m.getSpeech().phase === 'loading') return;
      unwatch.current?.();
      unwatch.current = null;
      setWait(null);
    };
    unwatch.current = m.subscribeSpeech(over);
    over();
  };

  return (
    <section className="oz-blk" data-testid="voice-block" data-root={rootId}>
      <h2>voice</h2>
      <div>
        {!isHome && (
          <div style={ROW}>
            <span style={LABEL}>same as home</span>
            <div className="oz-chips" role="group" aria-label="same as home">
              <button
                type="button"
                aria-pressed={same}
                disabled={fixed}
                data-testid="voice-same-on"
                onClick={() => {
                  setApart(false);
                  setOpen(null);
                  if (own.en || own.fr) void save(null);
                }}
              >
                on
              </button>
              <button
                type="button"
                aria-pressed={!same}
                disabled={fixed}
                data-testid="voice-same-off"
                onClick={() => setApart(true)}
              >
                off
              </button>
            </div>
          </div>
        )}
        {LANGS.map(([l, label]) => {
          const mine = data?.voices.filter((v) => v.lang === l) ?? [];
          const gone = !!data && !!own[l] && !offered(l, own[l]);
          const shown = gone
            ? `${own[l]} · gone, ${isHome ? 'the default' : 'home’s'} speaks`
            : (own[l] ?? homes(l));
          const pick = mine.length > 1 || gone;
          const first = isHome ? `default · ${data?.today[l]}` : `home’s · ${homes(l)}`;
          return (
            <div key={l} data-testid={`voice-row-${l}`}>
              <div style={ROW}>
                <span style={LABEL}>{label}</span>
                <span style={{ flex: 1, minWidth: 0, opacity: same || !reachable || old ? 0.5 : 1 }}>
                  {pick ? (
                    <button
                      type="button"
                      className="oz-k bar"
                      style={{
                        width: '100%',
                        fontSize: 11.5,
                        letterSpacing: 'normal',
                        justifyContent: 'flex-start',
                        // what a voice that is gone says is longer than the key: it takes a second line
                        ...(gone ? { height: 'auto', padding: '6px 8px', textAlign: 'left', whiteSpace: 'normal' } : { padding: '0 8px' }),
                      }}
                      disabled={fixed || same}
                      aria-expanded={open === l}
                      data-testid={`voice-pick-${l}`}
                      onClick={() => setOpen(open === l ? null : l)}
                    >
                      <span className={gone ? '' : 'truncate'} data-testid={`voice-now-${l}`}>
                        {shown}
                      </span>
                      <span aria-hidden="true">›</span>
                    </button>
                  ) : (
                    <span className="truncate text-[12px]" data-testid={`voice-now-${l}`}>
                      {shown}
                    </span>
                  )}
                </span>
                <button
                  type="button"
                  className={wait === l ? 'oz-k wait' : 'oz-k'}
                  style={{ flex: 'none', padding: '0 8px', fontSize: 11 }}
                  disabled={!data}
                  aria-busy={wait === l}
                  aria-label={`hear it · ${label}`}
                  data-testid={`voice-hear-${l}`}
                  onClick={() => void hear(l)}
                >
                  hear it
                </button>
              </div>
              {open === l && !fixed && !same && (
                <div
                  className="oz-chips"
                  style={{ padding: '4px 0 8px' }}
                  role="group"
                  aria-label={label}
                  data-testid={`voice-list-${l}`}
                >
                  {[{ id: '' }, ...mine].map((v) => (
                    <button
                      key={v.id || 'home'}
                      type="button"
                      aria-pressed={(own[l] ?? '') === v.id}
                      data-testid={`voice-opt-${l}-${v.id || 'home'}`}
                      onClick={() => {
                        setOpen(null);
                        if ((own[l] ?? '') !== v.id) void save({ [l]: v.id || null });
                      }}
                    >
                      {v.id || first}
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}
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

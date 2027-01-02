'use client';

/** /roots/[root]/models/[use]: one use of a model on one root — what the job is, then the models that can do it (the language pages hold the
 *  voices instead: the voice decides the model). A tap picks; it is in force at once. "same as MAIN" stores nothing, so it follows MAIN.
 *  Voice to text is set on home alone (home's agent does it for every root). No model is ever unloaded from here: the server is shared. */
import { useCallback, useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useRootIdentity } from '@/components/root-identity';
import { SvHead } from '@/components/sv';
import { VoiceChoice } from '@/components/voice-choice';
import { useHomeName } from '@/lib/use-home-name';
import { useRootBundle } from '@/lib/use-root-bundle';
import {
  type Offer,
  USE_WORDS,
  type UseDetail,
  type Voices,
  decisionState,
  loadedWord,
  normalizeUseDetail,
  offerOf,
  scoreLine,
  shownName,
  sttNow,
  takesLine,
} from '@/lib/uses';

const POLL_MS = 10_000;

const TITLE: Record<string, string> = {
  main: 'text, MAIN',
  decision: 'answer, hand over, or ask back',
  rollup: 'shorten a long chat',
  card: 'card summaries',
  hello: 'hello on root switch',
  stt: 'voice to text',
  'tts-en': 'text to voice, english',
  'tts-fr': 'text to voice, français',
};

export default function Page() {
  const root = useRootIdentity().id;
  const { use } = useParams<{ use: string }>();
  const { slug } = useRootIdentity();
  const router = useRouter();
  const known = !!TITLE[use];
  useEffect(() => {
    if (!known) router.replace(`/roots/${encodeURIComponent(slug)}/settings#models`);
  }, [known, slug, router]);
  return known ? <UsePage key={`${root}/${use}`} rootId={root} use={use} /> : null;
}

function UsePage({ rootId, use }: { rootId: string; use: string }) {
  const { label } = useRootIdentity();
  const b = useRootBundle(rootId);
  const lang = use === 'tts-en' ? 'en' : use === 'tts-fr' ? 'fr' : null;
  const words = USE_WORDS[use];
  const [level, setLevel] = useState('');
  return (
    <main
      className="mx-auto flex min-h-dvh max-w-md flex-col px-3 pb-6"
      data-testid="use-page"
      data-root={rootId}
      data-use={use}
    >
      <SvHead what={TITLE[use]} root={label} />
      <section className="oz-blk">
        <h2>what it does</h2>
        <ul className="oz-kv">
          <li>
            <span>job</span>
            <span>{words.job}</span>
            <span />
          </li>
          <li>
            <span>when</span>
            <span>{words.when}</span>
            <span />
          </li>
          {use === 'decision' && level && (
            <li>
              <span>state</span>
              <span data-testid="use-state">{decisionState(level)}</span>
              <span />
            </li>
          )}
        </ul>
      </section>
      {!b.reachable && !b.isHome && b.loaded && (
        <p className="note" data-testid="root-off">
          {label} is off: last known
        </p>
      )}
      {!b.loaded ? (
        <p className="pt-6 text-center text-xs text-[var(--oz-dim)]">loading…</p>
      ) : lang ? (
        <VoiceChoice
          lang={lang}
          rootId={rootId}
          rootName={label}
          isHome={b.isHome}
          reachable={b.reachable || b.isHome}
        />
      ) : use === 'stt' ? (
        <Stt rootId={rootId} root={label} isHome={b.isHome} reachable={b.reachable || b.isHome} />
      ) : (
        <Models rootId={rootId} root={label} use={use} reachable={b.reachable || b.isHome} onLevel={setLevel} />
      )}
    </main>
  );
}

/** what `GET …/uses/<use>` answers, again every 10 s while the page is seen */
function useDetail(rootId: string, root: string, use: string, on: boolean) {
  const [detail, setDetail] = useState<UseDetail | null>(null);
  const [err, setErr] = useState('');
  const url = `/api/roots/${encodeURIComponent(rootId)}/uses/${use}`;
  const load = useCallback(async () => {
    const r = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(22_000) }).catch(() => null);
    const d = (await r?.json().catch(() => null)) as { outdated?: boolean } | null;
    if (!r?.ok) return setErr(d?.outdated ? `${root} needs an update for this` : `${root} did not answer`);
    const next = normalizeUseDetail(d, use);
    if (!next) return setErr(`${root} needs an update for this`);
    setDetail(next);
    setErr('');
  }, [url, root, use]);
  useEffect(() => {
    if (!on) return;
    void load();
    const again = () => {
      if (!document.hidden) void load();
    };
    const every = setInterval(again, POLL_MS);
    document.addEventListener('visibilitychange', again);
    return () => {
      clearInterval(every);
      document.removeEventListener('visibilitychange', again);
    };
  }, [load, on]);
  return { detail, err, load, url };
}

/** one save; `picking` holds what was tapped until the server answered */
function useSave(url: string, root: string, after: () => Promise<void>) {
  const [picking, setPicking] = useState<{ model: string | null } | null>(null);
  const [refused, setRefused] = useState('');
  const save = async (model: string | null) => {
    if (picking) return;
    setPicking({ model });
    setRefused('');
    try {
      const r = await fetch(url, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model }),
      });
      const d = (await r.json().catch(() => null)) as { error?: string } | null;
      if (!r.ok) setRefused(d?.error || `${root} did not save it (${r.status})`);
      await after();
    } catch {
      setRefused(`${root} did not answer`);
    } finally {
      setPicking(null);
    }
  };
  return { picking, refused, save };
}

type Choice = {
  key: string;
  name: string;
  tag: string;
  sub: string;
  picked: boolean;
  disabled?: boolean;
  /** what a tap saves; undefined: a line to read */
  save?: string | null;
};

function Choices({
  choices,
  head,
  stale,
  busy,
  onPick,
  children,
}: {
  choices: Choice[];
  head: string;
  stale: boolean;
  busy: boolean;
  onPick: (model: string | null) => void;
  children?: React.ReactNode;
}) {
  return (
    <section className={`oz-blk ${stale ? 'oz-gone' : ''}`} data-testid="use-models">
      <h2 className="hd">
        model<span className="r">{head}</span>
      </h2>
      <div>
        <ul className="sv-list">
          {choices.map((c) => (
            <li key={c.key} data-testid="choice" data-model={c.key}>
              <button
                type="button"
                className="sv-pick"
                aria-pressed={c.picked}
                disabled={stale || busy || c.disabled || c.save === undefined}
                onClick={() => {
                  if (!c.picked && c.save !== undefined) onPick(c.save);
                }}
              >
                <span className="sv-r1">
                  <span className="nm">{c.name}</span>
                  {c.picked && <b className="sv-tag set">picked</b>}
                  <span className="go dim">{c.tag}</span>
                </span>
                {c.sub && <span className="sv-sub block">{c.sub}</span>}
              </button>
            </li>
          ))}
        </ul>
        {children}
      </div>
    </section>
  );
}

function offerChoices(offers: Offer[], saved: string | null): Choice[] {
  const ids = offers.map((o) => o.name || o.id);
  const picked = offerOf(offers, saved);
  return offers.map((o) => ({
    key: o.id,
    name: shownName(o.name || o.id, ids),
    tag: loadedWord(o),
    sub: [scoreLine(o), takesLine(o)].filter(Boolean).join(' · '),
    picked: o === picked,
    disabled: o.fits === 'no',
    save: o.id,
  }));
}

function Models({
  rootId,
  root,
  use,
  reachable,
  onLevel,
}: {
  rootId: string;
  root: string;
  use: string;
  reachable: boolean;
  onLevel: (level: string) => void;
}) {
  const { detail, err, load, url } = useDetail(rootId, root, use, true);
  const { picking, refused, save } = useSave(url, root, load);
  useEffect(() => {
    if (detail?.level) onLevel(detail.level);
  }, [detail?.level, onLevel]);

  if (!detail) {
    return (
      <p className="pt-4 text-center text-xs text-[var(--oz-dim)]" data-testid="use-note" role={err ? 'alert' : undefined}>
        {err || 'asking the server…'}
      </p>
    );
  }
  const { use: u, offers, main } = detail;
  const isMain = use === 'main';
  // the picked offer is the one the use runs on; a job with nothing saved of its own is "same as MAIN"
  const saved = picking ? picking.model : isMain || u.model ? (u.runs ?? u.model) : null;
  const choices = offerChoices(offers, saved);
  // a model the server does not list (or a name it spells its own way) still has its line: never "gone"
  if (saved && !offerOf(offers, saved)) {
    choices.unshift({ key: saved, name: shownName(saved), tag: '', sub: '', picked: true });
  }
  if (!isMain) {
    const mains = offerOf(offers, main);
    choices.unshift({
      key: 'same',
      name: 'same as MAIN',
      tag: '',
      sub: [main ? shownName(main) : '', mains ? scoreLine(mains) : ''].filter(Boolean).join(' · '),
      picked: !saved,
      save: null,
    });
  }
  return (
    <Choices
      choices={choices}
      head={u.provider_name}
      stale={!reachable || !!err}
      busy={!!picking}
      onPick={(m) => void save(m)}
    >
      {(refused || err) && (
        <p className="pt-2 text-[11px] text-[var(--oz-danger)]" role="alert" data-testid="use-error">
          {refused || err}
        </p>
      )}
    </Choices>
  );
}

/** voice to text: picked on home, read on every other root; a room with its own (the agent's env) says so */
function Stt({ rootId, root, isHome, reachable }: { rootId: string; root: string; isHome: boolean; reachable: boolean }) {
  const home = useHomeName();
  const [voices, setVoices] = useState<Voices | null>(null);
  const loadVoices = useCallback(async () => {
    const r = await fetch(`/api/voices${isHome ? '' : `?root=${encodeURIComponent(rootId)}`}`, { cache: 'no-store' }).catch(
      () => null
    );
    const d = r?.ok ? ((await r.json().catch(() => null)) as Voices | null) : null;
    if (d?.stt) setVoices(d);
  }, [isHome, rootId]);
  useEffect(() => void loadVoices(), [loadVoices]);

  const { detail, err, load, url } = useDetail(rootId, root, 'stt', isHome);
  const after = useCallback(async () => {
    await Promise.all([load(), loadVoices()]);
  }, [load, loadVoices]);
  const { picking, refused, save } = useSave(url, root, after);

  if (!voices) return <p className="pt-4 text-center text-xs text-[var(--oz-dim)]">loading…</p>;
  const now = sttNow(voices);
  const own = voices.stt?.room ?? null;

  if (!isHome) {
    return (
      <Choices
        choices={[{ key: now, name: shownName(now), tag: '', sub: own ? `${root}’s own` : '', picked: true }]}
        head=""
        stale={!reachable}
        busy={false}
        onPick={() => {}}
      >
        <p className="pt-2 text-[11px] text-[var(--oz-dim)]" data-testid="stt-elsewhere">
          set on {home || 'home'}
        </p>
      </Choices>
    );
  }

  const offers = detail?.offers ?? [];
  const saved = picking ? picking.model : detail ? detail.use.model : (voices.stt?.chosen ?? null);
  const choices = offerChoices(offers, saved);
  if (saved && !offerOf(offers, saved)) {
    choices.unshift({ key: saved, name: shownName(saved), tag: '', sub: '', picked: true });
  }
  const env = voices.stt?.env ?? '';
  choices.unshift({
    key: 'same',
    name: 'default',
    tag: '',
    sub: env ? shownName(env) : '',
    picked: !saved,
    save: detail ? null : undefined,
  });
  return (
    <Choices
      choices={choices}
      head={detail?.use.provider_name ?? ''}
      stale={!!err}
      busy={!!picking}
      onPick={(m) => void save(m)}
    >
      {own && (
        <p className="pt-2 text-[11px] text-[var(--oz-dim)]" data-testid="stt-own">
          {root}’s own room runs on {shownName(own)}
        </p>
      )}
      <p className="pt-2 text-[11px] text-[var(--oz-dim)]">counts from the next time the phone joins a voice room</p>
      {(refused || err) && (
        <p className="pt-2 text-[11px] text-[var(--oz-danger)]" role="alert" data-testid="use-error">
          {refused || err}
        </p>
      )}
    </Choices>
  );
}

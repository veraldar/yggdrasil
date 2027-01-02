/** Models by use: which model does which job, and the words for it. What `GET /api/roots/<root>/uses` says (root/src/uses.rs) and what
 *  only the app knows (the voices) come together here. Self-contained: the node test runs this file bare. */

export type UseId = 'main' | 'decision' | 'rollup' | 'card' | 'hello' | 'stt';
export type VoiceLang = 'en' | 'fr';

export type Use = {
  id: UseId;
  /** what was chosen; null: nothing, it follows MAIN (`stt`: the voice agent's own setting) */
  model: string | null;
  /** the model it really runs on */
  runs: string;
  provider: string;
  provider_name: string;
  runs_on: string | null;
  place: string;
};

export type Uses = { root: string; main: string; level: string; uses: Use[] };

export type Offer = {
  /** what a pick sends: "<provider>/<name>", or the bare name */
  id: string;
  /** what its server calls it */
  name?: string | null;
  loaded?: boolean | null;
  loading?: boolean;
  size?: number | null;
  fits?: 'now' | 'room' | 'no' | null;
  load_s?: number | null;
  /** median time of the first look */
  ms?: number | null;
  /** measured: right `right` of `of`, on `day` */
  right?: number | null;
  of?: number | null;
  day?: string | null;
};

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const obj = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

function useOf(raw: unknown): Use | null {
  const u = obj(raw);
  if (!u || !str(u.id)) return null;
  return {
    id: str(u.id) as UseId,
    model: str(u.model) || null,
    runs: str(u.runs) || str(u.model),
    provider: str(u.provider),
    provider_name: str(u.provider_name),
    runs_on: str(u.runs_on) || null,
    place: str(u.place),
  };
}

/** null: not an answer to go by */
export function normalizeUses(raw: unknown): Uses | null {
  const d = obj(raw);
  if (!d || !Array.isArray(d.uses)) return null;
  const uses = d.uses.map(useOf).filter((u): u is Use => !!u);
  return {
    root: str(d.root),
    main: str(d.main) || uses.find((u) => u.id === 'main')?.runs || '',
    level: str(d.level),
    uses,
  };
}

export type UseDetail = { use: Use; main: string; level: string; offers: Offer[] };

/** `GET …/uses/<use>`: the use and what can be picked for it */
export function normalizeUseDetail(raw: unknown, id: string): UseDetail | null {
  const d = obj(raw);
  if (!d) return null;
  const listed = Array.isArray(d.uses) ? d.uses.find((u) => obj(u)?.id === id) : undefined;
  const entry = obj(listed ?? d.use ?? (d.id === id ? d : null));
  const use = useOf(entry);
  if (!use) return null;
  const list = (Array.isArray(d.offers) ? d.offers : Array.isArray(entry?.offers) ? entry.offers : []) as unknown[];
  return {
    use,
    main: str(d.main),
    level: str(d.level),
    offers: list.filter((o): o is Offer => !!str(obj(o)?.id)),
  };
}

/** One model has many names: `omlx/Kokoro-82M-bf16`, `mlx-community/Kokoro-82M-bf16`, `mlx-community--Kokoro-82M-bf16`,
 *  `Kokoro-82M-bf16`. They are compared and shown without the provider and the owner part. */
export function shortName(id: string): string {
  const last = id.slice(id.lastIndexOf('/') + 1);
  const owner = last.indexOf('--');
  return owner > 0 ? last.slice(owner + 2) : last;
}

export const sameModel = (a?: string | null, b?: string | null): boolean =>
  !!a && !!b && shortName(a).toLowerCase() === shortName(b).toLowerCase();

/** the short name; two different models that share one (`others`: every id beside it) keep the whole id */
export function shownName(id: string, others: readonly string[] = []): string {
  const short = shortName(id);
  // the same model under a second spelling is no other model: only another owner part makes it one
  const owner = (m: string) => {
    const bare = m.includes('--') ? m.replace('--', '/') : m;
    return bare.includes('/') ? bare.slice(0, bare.lastIndexOf('/')).toLowerCase() : '';
  };
  const mine = owner(id);
  const clash = others.some(
    (o) => sameModel(o, id) && !!owner(o) && !!mine && owner(o) !== mine
  );
  return clash ? id : short;
}

/** "http://192.168.50.1:8000/v1" → "192.168.50.1:8000" */
export function address(baseURL: string): string {
  return baseURL.replace(/^[a-z]+:\/\//i, '').replace(/\/.*$/, '');
}

/** the host of an address, without its port */
export function hostname(hostPort: string): string {
  const h = address(hostPort).toLowerCase();
  if (h.startsWith('[')) return h.slice(1, h.indexOf(']'));
  return h.split(':').length > 2 ? h : h.split(':')[0];
}

export const isLoopback = (host: string): boolean =>
  /^(localhost|::1|127\.\d+\.\d+\.\d+|0\.0\.0\.0)$/.test(hostname(host));

export type Mergeable = { id: string; env?: boolean; sameAs?: string | null };

/** The provider list, one server one line: the install provider goes when a saved one is the same server (same address, dialect and
 *  key), and the saved one stands for both (`twin`: the install provider's id, whose uses are this line's). */
export function mergeProviders<P extends Mergeable>(all: readonly P[]): { p: P; twin: string | null }[] {
  const repeated = new Map<string, string>(); // install id → the line that stands for it
  for (const p of all) {
    if (p.env || !p.sameAs || repeated.has(p.sameAs)) continue;
    if (all.some((e) => e.env && e.id === p.sameAs)) repeated.set(p.sameAs, p.id);
  }
  return all
    .filter((p) => !(p.env && repeated.has(p.id)))
    .map((p) => ({ p, twin: [...repeated].find(([, line]) => line === p.id)?.[0] ?? null }));
}

/** "on the Mac · Mac oMLX" */
export function whereLine(runsOn: string | null | undefined, providerName: string): string {
  return [runsOn ? `on ${runsOn}` : '', providerName].filter(Boolean).join(' · ');
}

const THINK: Record<string, string> = { off: 'off', low: 'short', medium: 'medium', high: 'long', auto: 'auto' };

/** the first look runs only when MAIN thinks "auto" */
export function decisionState(level: string): string {
  if (!level) return '';
  return level === 'auto' ? 'on: MAIN thinks auto' : `off: MAIN thinks “${THINK[level] ?? level}”`;
}

/** the words of each use: the small line of the settings page, and what its own page says about the job */
export const USE_WORDS: Record<string, { line: string; job: string; when: string }> = {
  main: { line: 'text, MAIN', job: 'answers you and runs MAIN’s turns', when: 'every message to MAIN' },
  decision: {
    line: 'answer your message, hand it over, or ask back',
    job: 'first look at each message you send MAIN',
    when: 'before MAIN’s own model starts',
  },
  rollup: { line: 'shorten a long chat', job: 'writes a short version of a chat', when: 'when the chat gets too long' },
  card: { line: 'write the summary on a session’s card', job: 'writes the summary on a session’s card', when: 'as the session works' },
  hello: { line: 'say hello when you switch root', job: 'says hello', when: 'when you switch root' },
  stt: { line: 'voice to text', job: 'writes down what you say', when: 'while you talk' },
  'tts-en': { line: 'text to voice, english', job: 'says the english replies', when: 'when a reply is spoken' },
  'tts-fr': { line: 'text to voice, français', job: 'says the french replies', when: 'when a reply is spoken' },
};

// ---------------------------------------------------------------------------------------------- voices

/** What `GET /api/voices[?root=]` says */
export type Voices = {
  on: boolean;
  voices: { id: string; lang: VoiceLang; model?: string }[];
  today: Record<VoiceLang, string>;
  home: Partial<Record<VoiceLang, string>>;
  /** null: that root's brain is from before voices, or home has not heard from it since */
  own: Partial<Record<VoiceLang, string>> | null;
  /** the speech server's model per language, for a voice its list does not have */
  models?: Record<VoiceLang, string>;
  /** the speech server's host name */
  host?: string;
  /** voice to text: home's agent's own setting, this root's own room, and what was picked on the page */
  stt?: { env: string; room: string | null; chosen: string | null };
};

/** the voice a root speaks a language in now, and the model that voice runs on (the voice decides it) */
export function voiceNow(d: Voices, lang: VoiceLang): { id: string; model: string; gone: boolean } {
  const offered = (id?: string) => !!id && d.voices.some((v) => v.id === id && v.lang === lang);
  const own = d.own?.[lang];
  const id = offered(own) ? own! : offered(d.home[lang]) ? d.home[lang]! : d.today[lang];
  const model = d.voices.find((v) => v.id === id && v.lang === lang)?.model || d.models?.[lang] || '';
  return { id, model, gone: !!own && !offered(own) };
}

/** STT_MODEL_ROOMS, "room=model,room=model", as the agent reads it (branch/voice/agent.py) */
export function roomsOf(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of raw.split(',')) {
    const i = part.indexOf('=');
    const room = part.slice(0, i).trim().toLowerCase();
    const model = part.slice(i + 1).trim();
    if (i > 0 && room && model) out[room] = model;
  }
  return out;
}

/** the model voice to text runs on: a room's own wins, then the pick, then the agent's setting */
export const sttNow = (d: Voices): string => d.stt?.room || d.stt?.chosen || d.stt?.env || '';

// ---------------------------------------------------------------------------------------------- a provider's models

export type UsedContext = {
  uses: readonly Use[];
  /** provider id → "host:port" */
  hosts: Record<string, string>;
  voices: Voices | null;
  root: string;
  isHome: boolean;
};

type ServerLike = { host: string; names: string[] };
type ModelLike = { id: string; alias?: string | null; used?: boolean };

const SHORT_USE: Record<UseId, string> = {
  main: 'text, MAIN',
  decision: 'decisions',
  rollup: 'shortening chats',
  card: 'card summaries',
  hello: 'hello',
  stt: 'voice to text',
};

const is = (m: ModelLike, id: string) => sameModel(m.id, id) || sameModel(m.alias, id);

/** what a model on a server is used for: "used for: text, MAIN", else "not used by <root>" */
export function usedFor(server: ServerLike, m: ModelLike, ctx: UsedContext): string {
  const out: string[] = [];
  const main = ctx.uses.find((u) => u.id === 'main');
  for (const u of ctx.uses) {
    if (u.id === 'stt') continue; // the voices below know it
    // a job that follows MAIN is MAIN's line: only one with a model of its own is said
    if (u.id !== 'main' && main && sameModel(u.runs, main.runs) && u.provider === main.provider) continue;
    const here =
      ctx.hosts[u.provider] === server.host ||
      server.names.includes(u.provider) ||
      (!!u.provider_name && server.names.includes(u.provider_name));
    if (here && is(m, u.runs)) out.push(SHORT_USE[u.id] ?? u.id);
  }
  const v = ctx.voices;
  // speech is on another port of the same computer; a loopback address is another computer's on another root
  if (v?.on && v.host && hostname(v.host) === hostname(server.host) && (ctx.isHome || !isLoopback(server.host))) {
    const stt = sttNow(v);
    if (stt && is(m, stt)) out.push(SHORT_USE.stt);
    for (const [lang, name] of [['en', 'english'], ['fr', 'français']] as const)
      if (is(m, voiceNow(v, lang).model)) out.push(`text to voice, ${name}`);
  }
  if (out.length) return `used for: ${out.join(' · ')}`;
  return m.used ? 'used by its sessions' : `not used by ${ctx.root}`;
}

// ---------------------------------------------------------------------------------------------- what can be picked

/** which offer a saved model is: its own id first, else the model under another of its names. One offer at most. */
export function offerOf(offers: readonly Offer[], saved: string | null | undefined): Offer | undefined {
  if (!saved) return undefined;
  return (
    offers.find((o) => o.id === saved) ??
    offers.find((o) => sameModel(o.id, saved) || sameModel(o.name, saved))
  );
}

const GB = 2 ** 30;

/** "right 26 of 30 · 0.7 s"; a model not measured under today's prompt says its time only, or nothing */
export function scoreLine(o: Offer): string {
  const right = typeof o.right === 'number' && o.of ? `right ${o.right} of ${o.of}` : '';
  const time = typeof o.ms === 'number' ? `${(o.ms / 1000).toFixed(1)} s` : '';
  return [right, time].filter(Boolean).join(' · ');
}

/** what picking a model that is not in memory takes */
export function takesLine(o: Offer): string {
  if (o.fits === 'no') return 'too large for this server';
  if (o.loaded !== false || o.loading) return '';
  const n = o.size ? o.size / GB : 0;
  const takes = n ? `takes ${n >= 10 ? Math.round(n) : Math.round(n * 10) / 10} GB more` : '';
  return [takes, o.fits === 'room' ? 'another model has to leave first' : ''].filter(Boolean).join(' · ');
}

export function loadedWord(o: Offer): string {
  if (o.loading) return 'loading';
  return o.loaded === true ? 'loaded' : o.loaded === false ? 'not loaded' : '';
}

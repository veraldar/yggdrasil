/** The voice line's one way in: POST /api/token (room = session slug) — shared
 *  by MAIN's composer (app/session/[slug]) and the roots (lib/roots-voice).
 *
 *  Voice is a STATE of the connection, never an error: where voice cannot work
 *  (no LiveKit on the box, or a browser that is not a paired device in devices
 *  mode) the route says so as
 *  `503 {error:"voice-unavailable", why}`; the first such answer is kept for
 *  the life of the page, so the mic and hands-free controls show one calm
 *  line and never ask again (no retry storm). Any other answer it cannot read
 *  — an empty 500, a proxy's HTML — is a plain error with a clear message,
 *  never the raw "Unexpected end of JSON input".
 *
 *  Over the trunk (devices mode) the token carries `iceTcp`: the access
 *  point's ICE-TCP address, which lib/trunk-ice.ts adds to every peer
 *  connection — the media then rides vps:443 to the box, DTLS-SRTP end to end. */
import { type IceTcp, trunkIce } from '@/lib/trunk-ice';

export const VOICE_UNAVAILABLE = 'voice-unavailable';

/** the one line the app shows for it */
export const VOICE_OFF_NOTE = {
  en: "Voice isn't set up on your home root — type instead",
  fr: "La voix n'est pas installée sur votre ordinateur — écrivez plutôt",
} as const;

/** voice is installed but a reply could not be spoken (the speech server is down or silent) */
export const TTS_FAILED_NOTE = {
  en: "couldn't speak that reply — the speech server on your computer isn't answering. it stays text",
  fr: "impossible de dire cette réponse à voix haute — le serveur de voix de votre ordinateur ne répond pas. elle reste en texte",
} as const;

/** what voice-missing says when the computer can be told what to run: the one way out */
export const VOICE_FIX_NOTE = {
  en: 'to add voice (about 1 GB, a few minutes), run this on your home computer:',
  fr: 'pour ajouter la voix (environ 1 Go, quelques minutes), lancez ceci sur votre ordinateur :',
} as const;

export type VoiceToken = {
  serverUrl: string;
  roomName: string;
  participantName: string;
  participantToken: string;
  iceTcp?: IceTcp[];
};

export class VoiceUnavailable extends Error {
  readonly why: string;
  /** the command that installs voice on the computer, when voice is simply not installed there */
  readonly fix: string;
  constructor(why: string, fix = '') {
    super(VOICE_UNAVAILABLE);
    this.name = 'VoiceUnavailable';
    this.why = why;
    this.fix = fix;
  }
}

export const isVoiceUnavailable = (e: unknown): e is VoiceUnavailable =>
  e instanceof VoiceUnavailable;

let off: VoiceUnavailable | null = null;

/** voice is known to be unavailable on this connection (this page load) */
export function voiceOff(): VoiceUnavailable | null {
  return off;
}

let probe: Promise<boolean> | null = null;

/** can voice work on this connection? Asked (GET /api/token: mints nothing)
 *  only where the app would otherwise ask for the mic first — a phone on the
 *  trunk is never prompted for a mic it cannot use. Once per page load; an
 *  answer it cannot read counts as "yes" (the mint itself will say). */
export function voiceProbe(): Promise<boolean> {
  if (off) return Promise.resolve(false);
  probe ??= fetch('/api/token', { cache: 'no-store' })
    .then(async (r) => {
      const d = parse(await r.text().catch(() => ''));
      if (d?.error !== VOICE_UNAVAILABLE) return true;
      off ??= new VoiceUnavailable(String(d.why || ''), String(d.fix || ''));
      return false;
    })
    .catch(() => true);
  return probe;
}

/** a body that may be empty, JSON, or neither */
function parse(text: string): Record<string, unknown> | null {
  if (!text.trim()) return null;
  try {
    const d = JSON.parse(text);
    return d && typeof d === 'object' ? (d as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** how long a voice token may take: the minting is ~0.2–2.5 s, and a page whose channel is still
 *  opening has its request held by the service worker up to ~20 s (public/sw.js waitState) */
export const TOKEN_MS = 25_000;

/** mint the room's join token — throws VoiceUnavailable (remembered) when
 *  voice cannot work on this connection */
export async function voiceToken(room: string, ms = TOKEN_MS): Promise<VoiceToken> {
  if (off) throw off;
  // bounded: live 12-07 14:49:29Z this request hung 136 s on a lost pinned channel (the service
  // worker's network detour went into a dead connection) while the owner spoke into a mic that
  // was going nowhere — then "Failed to fetch". Now the hold says so within `ms`.
  const signal = AbortSignal.timeout(ms);
  let r: Response;
  let text: string;
  try {
    r = await fetch('/api/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ room }),
      signal,
    });
    text = await r.text().catch(() => '');
  } catch (e) {
    if (signal.aborted)
      throw new Error(`no voice token (the link to home did not answer in ${ms / 1000} s)`);
    throw e;
  }
  const d = parse(text);
  if (d?.error === VOICE_UNAVAILABLE) {
    off = new VoiceUnavailable(String(d.why || ''), String(d.fix || ''));
    throw off;
  }
  if (!r.ok || typeof d?.serverUrl !== 'string' || typeof d?.participantToken !== 'string') {
    const raw = text.trim();
    const said = d
      ? String(d.why || d.error || 'no token in the answer')
      : !raw
        ? 'empty answer'
        : raw.startsWith('<')
          ? 'not JSON'
          : raw.slice(0, 120);
    throw new Error(`no voice token (${r.status} — ${said})`);
  }
  const t = d as unknown as VoiceToken;
  trunkIce(t.iceTcp);
  return t;
}

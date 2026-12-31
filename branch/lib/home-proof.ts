'use client';

/**
 * This browser's own key at home (trunk/src/v1/home.rs, R1227-37). Home keeps a list of the devices
 * it trusts and knows each by a key its browser made and cannot export; the trunk's word alone lets
 * nobody in. `proveHome` shows the key and gets the short pass (a cookie) the bridge asks for;
 * `sayHome` signs the owner's yes or no. The door page (trunk/src/v1/home-door.html) uses the same
 * key from the same store, before this app loads: change both together.
 */

export const HOME_DOOR = '/api/home/door';
export const PROVE = '/api/home/prove';

const b64u = (b: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(b)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

function store<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((ok, bad) => {
    const o = indexedDB.open('ygg-home', 1);
    o.onupgradeneeded = () => o.result.createObjectStore('keys');
    o.onerror = () => bad(o.error);
    o.onsuccess = () => {
      const t = o.result.transaction('keys', mode);
      const r = f(t.objectStore('keys'));
      t.oncomplete = () => {
        o.result.close();
        ok(r.result);
      };
      t.onabort = t.onerror = () => {
        o.result.close();
        bad(t.error);
      };
    };
  });
}

async function pair(): Promise<CryptoKeyPair> {
  const get = () => store<CryptoKeyPair | undefined>('readonly', (s) => s.get('device'));
  const held = await get();
  if (held) return held;
  const fresh = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  // another tab may have been first: what the store holds wins
  await store('readwrite', (s) => {
    const g = s.get('device');
    g.onsuccess = () => {
      if (!g.result) s.put(fresh, 'device');
    };
    return g;
  });
  return (await get()) ?? fresh;
}

const sign = async (k: CryptoKeyPair, lines: string[]) =>
  b64u(
    await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      k.privateKey,
      new TextEncoder().encode(lines.join('\n'))
    )
  );

export function deviceName(ua: string): string {
  const os = /iPhone|iPad/.test(ua)
    ? 'iPhone'
    : /Android/.test(ua)
      ? 'Android'
      : /Mac/.test(ua)
        ? 'Mac'
        : /Windows/.test(ua)
          ? 'Windows'
          : /Linux/.test(ua)
            ? 'Linux'
            : 'device';
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /Firefox\//.test(ua)
      ? 'Firefox'
      : /Chrome\//.test(ua)
        ? 'Chrome'
        : /Safari\//.test(ua)
          ? 'Safari'
          : 'browser';
  return `${os} (${browser})`;
}

/** what a 401 of home's list says (the bridge, trunk/src/ap.rs home_gate) */
export type HomeHint = { reauth: 'home'; did: string; nonce: string };
export const isHomeHint = (h: unknown): h is HomeHint =>
  !!h && typeof h === 'object' && (h as { reauth?: unknown }).reauth === 'home';

let inflight: Promise<boolean> | null = null;

/** Show the key; true = the pass is in the cookie now. One at a time per page. `orig`: a fetch that
 *  goes to the bridge's own door — the pass is a cookie, and a cookie cannot come through the pinned
 *  channel. False: home does not know this device (the door page says so and waits). */
export function proveHome(orig: typeof fetch): Promise<boolean> {
  inflight ??= (async () => {
    try {
      const k = await pair();
      const key = b64u(await crypto.subtle.exportKey('raw', k.publicKey));
      const post = async (b: object) => {
        const r = await orig(PROVE, { method: 'POST', body: JSON.stringify(b) });
        return (await r.json()) as { state?: string; did?: string; nonce?: string };
      };
      // the first answer brings the nonce; a nonce that ran out on the way brings the next one
      let r = await post({});
      for (let i = 0; i < 2 && r.state === 'again' && r.did && r.nonce; i++) {
        const sig = await sign(k, ['ygg-home prove', r.did, r.nonce, key]);
        r = await post({ key, name: deviceName(navigator.userAgent), nonce: r.nonce, sig });
      }
      return r.state === 'ok';
    } catch {
      return false;
    } finally {
      setTimeout(() => (inflight = null), 0);
    }
  })();
  return inflight;
}

export type HomeAsk = {
  code: string;
  kind: 'device' | 'root';
  name: string;
  at: number;
  again: boolean;
};
export type HomeEntry = { id: string; name: string; added: number; by: string; key?: boolean };
export type HomeList = {
  me: string;
  asks: HomeAsk[];
  devices: HomeEntry[];
  roots: HomeEntry[];
  nonce: string;
};

const isHomeList = (l: unknown): l is HomeList => {
  const x = l as Partial<HomeList> | null;
  return !!x && [x.asks, x.devices, x.roots].every(Array.isArray);
};

/** null = this app is not behind a home list (tailnet, v0.9, switched off). Anything that is not a list is
 *  no answer: HomeAsks stands on every page, and a page must not fall over it. */
export async function homeList(): Promise<HomeList | null> {
  const r = await fetch('/api/home/list', { cache: 'no-store' });
  if (r.status === 404 || r.status === 403) return null;
  if (!r.ok) throw new Error(`home did not answer (${r.status})`);
  const l: unknown = await r.json().catch(() => null);
  if (!isHomeList(l)) throw new Error('home did not answer with its list');
  return l;
}

/** The owner's answer, signed with this device's key. */
export async function sayHome(what: 'yes' | 'no' | 'forget', id: string): Promise<HomeList> {
  const k = await pair();
  for (let last = false; ; last = true) {
    const l = await homeList();
    if (!l) throw new Error('home keeps no list here');
    if (l.devices.some((d) => d.id === l.me && !d.key)) {
      await proveHome(window.fetch.bind(window));
    }
    const sig = await sign(k, ['ygg-home answer', l.me, l.nonce, what, id]);
    const r = await fetch('/api/home/answer', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ what, id, nonce: l.nonce, sig }),
    });
    const d = await r.json().catch(() => ({}));
    if (r.ok && isHomeList(d)) return d;
    if (r.status !== 409 || last) throw new Error(d.error || `home did not answer (${r.status})`);
  }
}

/**
 * The box console account — ap's side of the trunk's /t/auth contract (owner ruling 12-13:
 * "they should both allow the same logic of listing devices, setting admin user/password, adding
 * phone with QR, listing devices, removing devices,... everything admin trunk. The onboarding of
 * the trunk should be the same for both trunks.").
 *
 * ONE json file in ap's own data dir — BIFROST_CONSOLE_FILE, default `.console.json` beside the
 * registry, chmod 600, gitignored (names of files only in reports, never secrets). At rest:
 * scrypt hash + a TOTP secret + hashed refresh tokens; raw credentials leave this process once.
 *
 *   { version: 1,
 *     account?: { email, scrypt: { salt, hash, N, r, p }, createdAt },
 *     totp?: { secret, digits: 6, period: 30 },
 *     recovery?: [{ code, used? }],
 *     claim?: { code, ticket, exp, state: 'open'|'approved', pendingVia? },
 *     mfaTicket?: { ticket, exp, via, enroll? },
 *     refresh?: [{ hash, exp, retired? }] }
 *
 * The trunk's shapes this mirrors (trunk/src/v1/idp/api.rs): /t/claim/ticket → { code?, via,
 * state, expires_in, pending_email?, pending_via? }; /t/claim/begin → { ticket, url, expires_in };
 * /t/claim/approve|refuse → { ok: true }; /t/auth/signup|login → { ok, exp, access_token } with
 * session cookies, or 401 { error, mfa_ticket } when 2FA is on; /t/auth/mfa → { ok, exp,
 * access_token }; /t/state → { methods, providers: [] }; /t/me → { account:{id,email,role},
 * device, trunk, token, has_roots }; /t/account → account::view; /t/auth/refresh → { ok, exp,
 * access_token }; /t/auth/logout → { ok, next: '/login' }; /t/auth/step-up → { ok: true };
 * /t/pair/qr → { qr_svg, expires_in, url }. Passkeys and OAuth providers ship disabled (empty
 * lists) — ljoolq's own login.html carries them commented out; that precedent.
 */
import { createHash, createHmac, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'crypto';
import { promisify } from 'util';
import { chmod, readFile, rename, writeFile } from 'fs/promises';

const scrypt = promisify(scryptCb) as (
  password: string | Buffer,
  salt: string | Buffer,
  keylen: number,
  opts: { N: number; r: number; p: number; maxmem?: number }
) => Promise<Buffer>;
const SCRYPT_MAXMEM = 128 * 1024 * 1024; // node's default cap (32 MiB) rejected this cost; 128 MiB per the brief

// beside the device registry (the same data dir; BIFROST_CONSOLE_FILE overrides) — so the gate's
// claim probe and the adapters read the same file, and tests' tmpdir harness isolates it too
import { dirname, join as pathJoin } from 'node:path';
const CONSOLE_FILE =
  process.env.BIFROST_CONSOLE_FILE ||
  pathJoin(dirname(process.env.BIFROST_DEVICES_FILE || '.devices.json'), '.console.json');
const SCRYPT = { N: 2 ** 15, r: 8, p: 1 };
const SCRYPT_KEYLEN = 64; // the derived key length — scrypt's THIRD argument, never an option
const TICKET_TTL_S = 600; // a claim link lasts 10 minutes (the trunk's own wording)
const ACCESS_TTL_MS = 15 * 60 * 1000;
const REFRESH_TTL_MS = 30 * 86400 * 1000;
export const SESSION_COOKIE = 'oz_session';
const MFA_TICKET_TTL_MS = 5 * 60 * 1000;
const RECOVERY_COUNT = 10;

type ScryptRec = { salt: string; hash: string; N: number; r: number; p: number };
type ConsoleStore = {
  version: 1;
  account?: { email: string; scrypt: ScryptRec; createdAt: string };
  totp?: { secret: string; digits: 6; period: 30 };
  recovery?: Array<{ code: string; used?: string }>;
  claim?: { code: string; ticket: string; exp: number; state: 'open' | 'approved'; pendingVia?: string };
  mfaTicket?: { ticket: string; exp: number; via: string; enroll?: { qr_svg: string; secret: string } };
  access?: Array<{ hash: string; exp: number }>;
  refresh?: Array<{ hash: string; exp: number; retired?: boolean }>;
};

export const readStore = async (): Promise<ConsoleStore> => {
  try {
    const parsed = JSON.parse(await readFile(CONSOLE_FILE, 'utf8'));
    return parsed && parsed.version === 1 ? parsed : { version: 1 };
  } catch {
    return { version: 1 };
  }
};

const writeStore = async (s: ConsoleStore): Promise<void> => {
  const tmp = `${CONSOLE_FILE}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(s, null, 2) + '\n', { mode: 0o600 });
  await chmod(tmp, 0o600).catch(() => {});
  await rename(tmp, CONSOLE_FILE);
};

const mutate = async <T>(fn: (s: ConsoleStore) => T | Promise<T>): Promise<T> => {
  const s = await readStore();
  const out = await fn(s);
  await writeStore(s);
  return out;
};

const hashToken = (raw: string) => createHash('sha256').update(raw).digest('hex');

export async function hashPassword(password: string): Promise<ScryptRec> {
  const salt = randomBytes(16).toString('hex');
  const hash = (await scrypt(password, salt, SCRYPT_KEYLEN, { ...SCRYPT, maxmem: SCRYPT_MAXMEM })).toString('hex');
  return { salt, hash, N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p };
}

export async function verifyPassword(password: string, rec: ScryptRec): Promise<boolean> {
  const h = (await scrypt(password, rec.salt, SCRYPT_KEYLEN, {
    N: rec.N, r: rec.r, p: rec.p, maxmem: SCRYPT_MAXMEM,
  })).toString('hex');
  const a = Buffer.from(h, 'hex');
  const b = Buffer.from(rec.hash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The claim link: the console mints a one-time code; the person at the browser redeems it. */
export function mintClaim(): Promise<{ ticket: string; url: string; expires_in: number }> {
  return mutate((s) => {
    const code = `bfc-${randomBytes(6).toString('hex')}`;
    const ticket = `t-${randomBytes(16).toString('hex')}`;
    s.claim = { code, ticket, exp: Date.now() + TICKET_TTL_S * 1000, state: 'open' };
    return { ticket, url: `/claim#t=${ticket}`, expires_in: TICKET_TTL_S };
  });
}

export function redeemClaimCode(code: string): Promise<{ ok: boolean }> {
  return mutate((s) => {
    const ok = !!(s.claim && s.claim.state === 'open' && s.claim.exp > Date.now() && s.claim.code === code);
    if (ok) s.claim!.state = 'approved';
    return { ok };
  });
}

export function claimTicketInfo(ticket: string): Promise<Record<string, unknown> | null> {
  return mutate((s) => {
    if (!s.claim || s.claim.ticket !== ticket) return null;
    if (s.claim.exp <= Date.now()) return { error: 'this claim link expired', why: 'ticket', ticket: 'expired', fresh: 'mint it from the box console' };
    const c = s.claim;
    return {
      code: c.code,
      via: 'console',
      state: c.state,
      expires_in: Math.max(0, Math.round((c.exp - Date.now()) / 1000)),
    };
  });
}

export function claimApprove(ticket: string): Promise<{ ok: boolean }> {
  return mutate((s) => {
    const ok = !!(s.claim && s.claim.ticket === ticket && s.claim.exp > Date.now());
    if (ok) s.claim!.state = 'approved'; // the browser confirmed the console's link → signup may proceed
    return { ok };
  });
}

export function claimRefuse(ticket: string): Promise<{ ok: boolean }> {
  return mutate((s) => {
    const ok = !!(s.claim && s.claim.ticket === ticket);
    if (ok) delete s.claim;
    return { ok };
  });
}

export function consoleSignup(ticket: string, email: string, password: string): Promise<Record<string, unknown>> {
  return mutate(async (s) => {
    if (s.account) return { error: 'the admin account exists — sign in', status: 400 };
    if (!s.claim || s.claim.ticket !== ticket || s.claim.state !== 'approved' || s.claim.exp <= Date.now()) {
      return { error: 'this claim link was not approved', status: 401 };
    }
    s.account = { email, scrypt: await hashPassword(password), createdAt: new Date().toISOString() };
    delete s.claim;
    return { ok: true };
  });
}

/** The authenticator enrollment view (the trunk's /t/claim/totp): QR + secret on the ticket. */
export function enrollTotp(ticket: string): Promise<Record<string, unknown> | null> {
  return mutate(async (s) => {
    if (!s.claim || s.claim.ticket !== ticket || s.claim.exp <= Date.now()) return null;
    const secret = s.mfaTicket?.enroll?.secret || totpSecret();
    const email = s.account?.email || 'admin';
    const QRCode = (await import('qrcode')).default;
    const otpauth = `otpauth://totp/BIFROST:${encodeURIComponent(email)}?secret=${secret}&issuer=BIFROST`;
    const qr_svg = s.mfaTicket?.enroll?.qr_svg || (await QRCode.toString(otpauth, { type: 'svg', errorCorrectionLevel: 'M', margin: 1 }));
    s.mfaTicket = { ticket: s.claim.ticket, exp: s.claim.exp, via: 'claim', enroll: { qr_svg, secret } };
    return { qr_svg, secret };
  });
}

export function confirmTotpEnroll(ticket: string, code: string): Promise<Record<string, unknown>> {
  return mutate((s) => {
    if (!s.mfaTicket || s.mfaTicket.ticket !== ticket || !s.mfaTicket.enroll) return { error: 'enrollment expired', status: 401 };
    if (!totpCheck(s.mfaTicket.enroll.secret, code)) return { error: 'that code did not match', status: 401 };
    s.totp = { secret: s.mfaTicket.enroll.secret, digits: 6, period: 30 };
    s.recovery = Array.from({ length: RECOVERY_COUNT }, () => ({ code: randomBytes(4).toString('hex').toUpperCase() }));
    const codes = (s.recovery || []).map((r) => r.code);
    s.mfaTicket = undefined;
    return { ok: true, recovery_codes: codes };
  });
}

export async function consoleLogin(email: string, password: string): Promise<Record<string, unknown>> {
  const s = await readStore();
  if (!s.account || s.account.email !== email) return { error: 'email or password is wrong', status: 401 };
  if (!(await verifyPassword(password, s.account.scrypt))) return { error: 'email or password is wrong', status: 401 };
  if (s.totp) {
    const mfaTicket = `m-${randomBytes(12).toString('hex')}`;
    await mutate((st) => {
      st.mfaTicket = { ticket: mfaTicket, exp: Date.now() + MFA_TICKET_TTL_MS, via: 'totp' };
      return true;
    });
    return { error: 'one more step: your authenticator', mfa_ticket: mfaTicket, status: 401 };
  }
  // issueSession stamps the store (hashed access + refresh tokens) — persist through mutate,
  // or the login succeeds but the cookies never validate afterwards (found live, 12-13)
  let out: Record<string, unknown> = {};
  await mutate((st) => {
    out = issueSession(st);
    return true;
  });
  return out;
}

export function consoleMfa(mfaTicket: string, totp?: string, recovery?: string): Promise<Record<string, unknown>> {
  return mutate((s) => {
    if (!s.mfaTicket || s.mfaTicket.ticket !== mfaTicket || s.mfaTicket.exp <= Date.now()) {
      return { error: 'that sign-in expired — start again', status: 401 };
    }
    let ok = false;
    if (totp) ok = totpCheck(s.totp?.secret || '', totp);
    else if (recovery) {
      const rec = (s.recovery || []).find((r) => !r.used && r.code === recovery.trim().toUpperCase());
      if (rec) { rec.used = new Date().toISOString(); ok = true; }
    }
    if (!ok) return { error: 'that code did not match', status: 401 };
    s.mfaTicket = undefined;
    return issueSession(s);
  });
}

function issueSession(s: ConsoleStore): Record<string, unknown> {
  const access = `bfa-${randomBytes(24).toString('base64url')}`;
  const refresh = `bfr-${randomBytes(24).toString('base64url')}`;
  const now = Date.now();
  const exp = now + ACCESS_TTL_MS;
  s.access = [{ hash: hashToken(access), exp }, ...(s.access || []).filter((a) => a.exp > now).slice(0, 4)];
  s.refresh = [
    { hash: hashToken(refresh), exp: now + REFRESH_TTL_MS },
    ...(s.refresh || []).filter((r) => !r.retired && r.exp > now).slice(0, 4),
  ];
  (s as { _session?: { access: string; accessExp: number; refresh: string } })._session = {
    access, accessExp: exp, refresh,
  };
  return { ok: true, exp, access_token: access, _refresh: refresh };
}

/** Pull the credentials the route layer must set as cookies (and scrub them from the JSON). */
export function takeSession(r: Record<string, unknown>): { access: string; accessExp: number; refresh: string } | null {
  const s = r._session as { access: string; accessExp: number; refresh: string } | undefined;
  const refresh = r._refresh as string | undefined;
  delete r._session;
  delete r._refresh;
  if (!s || !refresh) return null;
  return { access: s.access, accessExp: s.accessExp, refresh };
}

/** Validate an access credential (the oz_access cookie / Bearer of a console session). */
export async function consoleWho(access: string): Promise<{ email: string; role: string } | null> {
  if (!access) return null;
  const s = await readStore();
  const h = hashToken(access);
  const live = (s.access || []).some((a) => a.hash === h && a.exp > Date.now());
  return live && s.account ? { email: s.account.email, role: 'admin' } : null;
}

/** The account view (the trunk's account::view, the face's account page reads it). */
export function consoleAccountView(): Promise<Record<string, unknown>> {
  return mutate((s) => ({
    account: { email: s.account?.email || '', role: 'admin' },
    methods: ['password'],
    totp: s.totp ? { enabled: true } : { enabled: false },
    recovery_left: (s.recovery || []).filter((r) => !r.used).length,
    providers: [],
  }));
}

/** Change the console password (POST /t/account/password { current, new }). */
export async function changePassword(current: string, next: string): Promise<Record<string, unknown>> {
  const s = await readStore();
  if (!s.account) return { error: 'no account yet', status: 400 };
  if (!(await verifyPassword(current, s.account.scrypt))) return { error: 'the current password is wrong', status: 401 };
  const rec = await hashPassword(next);
  return mutate((st) => {
    if (st.account) st.account.scrypt = rec;
    return { ok: true };
  });
}

/** A fresh authenticator (POST /t/account/totp/reset): secret + enrollment view until confirmed. */
export async function totpReset(): Promise<Record<string, unknown>> {
  const secret = totpSecret();
  const s = await readStore();
  const email = s.account?.email || 'admin';
  const QRCode = (await import('qrcode')).default;
  const otpauth = `otpauth://totp/BIFROST:${encodeURIComponent(email)}?secret=${secret}&issuer=BIFROST`;
  const qr_svg = await QRCode.toString(otpauth, { type: 'svg', errorCorrectionLevel: 'M', margin: 1 });
  return mutate((st) => {
    st.mfaTicket = { ticket: `t-${randomBytes(12).toString('hex')}`, exp: Date.now() + MFA_TICKET_TTL_MS, via: 'totp', enroll: { qr_svg, secret } };
    return { qr_svg, secret, ticket: st.mfaTicket!.ticket };
  });
}

export function totpResetConfirm(ticket: string, code: string): Promise<Record<string, unknown>> {
  return mutate((st) => {
    if (!st.mfaTicket || st.mfaTicket.ticket !== ticket || !st.mfaTicket.enroll) return { error: 'enrollment expired', status: 401 };
    if (!totpCheck(st.mfaTicket.enroll.secret, code)) return { error: 'that code did not match', status: 401 };
    st.totp = { secret: st.mfaTicket.enroll.secret, digits: 6, period: 30 };
    if (!st.recovery?.length) {
      st.recovery = Array.from({ length: RECOVERY_COUNT }, () => ({ code: randomBytes(4).toString('hex').toUpperCase() }));
    }
    const codes = (st.recovery || []).map((r) => r.code);
    st.mfaTicket = undefined;
    return { ok: true, recovery_codes: codes };
  });
}

/** New recovery codes (POST /t/account/recovery/regenerate) — shown once. */
export function recoveryRegenerate(): Promise<Record<string, unknown>> {
  return mutate((st) => {
    st.recovery = Array.from({ length: RECOVERY_COUNT }, () => ({ code: randomBytes(4).toString('hex').toUpperCase() }));
    return { ok: true, recovery_codes: (st.recovery || []).map((r) => r.code) };
  });
}

export function consoleRefresh(refreshCookie: string): Promise<Record<string, unknown>> {
  return mutate((s) => {
    const h = hashToken(refreshCookie);
    const rec = (s.refresh || []).find((r) => r.hash === h && !r.retired && r.exp > Date.now());
    if (!rec) return { error: 'refresh rejected', why: 'invalid', status: 401 };
    const access = `bfa-${randomBytes(24).toString('base64url')}`;
    return { ok: true, exp: Date.now() + ACCESS_TTL_MS, access_token: access, _access: access };
  });
}

export function takeAccess(r: Record<string, unknown>): string | null {
  const a = r._access as string | undefined;
  delete r._access;
  return a || null;
}

export function consoleLogout(): Promise<{ ok: true; next: string }> {
  return mutate((s) => {
    for (const r of s.refresh || []) r.retired = true;
    return { ok: true, next: '/login' };
  });
}

/** The box console's QR mint (the trunk's /t/pair/qr): a fresh pairing code, ap's own registry. */
export async function consoleQrMint(): Promise<{ qr_svg: string; url: string; expires_in: number }> {
  const { mintPairCode, PAIR_TTL_MS } = await import('./devices');
  const { bridgeIdentity } = await import('./pairing');
  const QRCode = (await import('qrcode')).default;
  const [{ code, exp }, id] = await Promise.all([mintPairCode('phone'), bridgeIdentity()]);
  const base = (process.env.BIFROST_PUBLIC_URL || '').replace(/\/$/, '');
  const frag = new URLSearchParams({ v: '1', code });
  if (id) { frag.set('fp', id.fingerprint); frag.set('bridge', id.signal); frag.set('box', id.name); }
  const url = `${base}/pair#${frag}`;
  const qr_svg = await QRCode.toString(url, { type: 'svg', errorCorrectionLevel: 'M', margin: 1 });
  return { qr_svg, url, expires_in: Math.round((exp - Date.now()) / 1000) };
}


/** Whether the admin claim exists (the walk's first-claim trigger reads it). */
export function hasClaim(): Promise<boolean> {
  return readStore().then((s) => !!s.account);
}

/** The adapters' law: the CONSOLE account (oz_access cookie / Bearer) or ap's device/admin law
 *  (lib/admin adminOrDevice). The trunk has the same two (session::who + the device registry). */
export async function adminConsoleOrDevice(req: Request): Promise<'console' | 'admin' | 'device' | null> {
  const { cookieOf, adminOrDevice } = await import('./admin');
  const who = await consoleWho(cookieOf(req, 'oz_access') || bearerOfLocal(req));
  if (who) return 'console';
  return adminOrDevice(req);
}
const bearerOfLocal = (req: Request) =>
  req.headers.get('authorization')?.replace(/^Bearer\s+/i, '').trim() || '';

// ————— TOTP (RFC 6238, node:crypto only; the trunk uses the same standard) —————
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function totpSecret(): string {
  const bytes = randomBytes(20);
  let bits = 0, value = 0, out = '';
  for (const b of bytes) {
    value = (value << 8) | b; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

const b32decode = (s: string): Buffer => {
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const ch of s.toUpperCase().replace(/=+$/, '')) {
    const i = B32.indexOf(ch);
    if (i < 0) continue;
    value = (value << 5) | i; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
};

function totpCheck(secret: string, code: string): boolean {
  if (!secret || !/^\d{6}$/.test(code)) return false;
  const key = b32decode(secret);
  const counter = Math.floor(Date.now() / 30000);
  const buf = Buffer.alloc(8);
  buf.writeUInt32BE(Math.floor(counter / 2 ** 32), 0);
  buf.writeUInt32BE(counter % 2 ** 32, 4);
  const hmac = createHmac('sha1', key).update(buf).digest();
  const off = hmac[hmac.length - 1] & 0xf;
  const bin = ((hmac[off] & 0x7f) << 24) | (hmac[off + 1] << 16) | (hmac[off + 2] << 8) | hmac[off + 3];
  const expect = String(bin % 1000000).padStart(6, '0');
  return timingSafeEqual(Buffer.from(expect), Buffer.from(code));
}

export function consoleState(): Promise<{ methods: string[]; providers: string[]; claimed: boolean }> {
  // a pure READ: mutate() would create the store file on an unclaimed install (the first-claim
  // probe must never materialize a claim file — the gate keys on its absence)
  return readStore().then((s) => ({
    methods: ['password'],
    providers: [],
    claimed: !!s.account,
  }));
}

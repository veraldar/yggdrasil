/**
 * Device registry — the S1 auth seam (v0.9 no-VPN), full semantics.
 *
 * ONE json file (default `pwa/.devices.json`, chmod 600, gitignored) shared
 * with the trunk bridge: the PWA mints / rotates / revokes, the bridge
 * only verifies. At rest there are ONLY sha256 hashes — a raw credential
 * leaves this process once (claim / refresh / mint response) and is never
 * written. sha256 is the right primitive here: every credential is 128-256
 * bits of CSPRNG output (slow KDFs exist for low-entropy passwords).
 *
 * Credentials:
 *   bfnp-…  pairing code   one-time, PAIR_TTL (5 min), admin-minted, in the QR
 *   bfnd-…  access token   ACCESS_TTL (15 min), bound to the network region it
 *                          was issued in (lib/region.ts)
 *   bfnr-…  refresh token  REFRESH_TTL (30 d), rotated on every use; a rotated
 *                          token presented again after ROTATE_GRACE = theft
 *                          signal → the whole device is revoked
 *
 * Kill switch: killEpoch++ + every device revoked + every pairing code burned.
 * The bridge watches the epoch and drops ALL live peers ("sever all bridges").
 *
 * v1 entries (non-expiring `tokenHash`, no region) carry no v2 credential and
 * read as revoked — the device re-pairs once.
 *
 * `roots` (the bridge's v4 TOKEN LAW allowlist, trunk/src/tokens.rs: which
 * roots this device may name; missing = the local root only) rides through
 * every rewrite untouched. A join approval adds to it with addDeviceRoot,
 * which edits that ONE record in the raw file and leaves every other record —
 * v1 or v2 — exactly as it was.
 */
import { createHash, randomBytes } from 'crypto';
import { chmod, readFile, rename, writeFile } from 'fs/promises';
import { event as obsEvent } from '@/lib/obs';

const DEVICES_FILE = process.env.BIFROST_DEVICES_FILE || '.devices.json';
const secs = (v: string | undefined, d: number) => (Number(v) > 0 ? Number(v) : d) * 1000;
export const ACCESS_TTL_MS = secs(process.env.BIFROST_ACCESS_TTL_S, 15 * 60);
export const REFRESH_TTL_MS = secs(process.env.BIFROST_REFRESH_TTL_S, 30 * 86400);
export const PAIR_TTL_MS = secs(process.env.BIFROST_PAIR_TTL_S, 5 * 60);
// two tabs refreshing at once is a race, not a theft — but with the client's
// refresh serialized on a Web Lock (device-auth.tsx) real races are one round
// trip wide; the grace is only the net for browsers without Web Locks. Owner
// call 12-12: short — an AI agent driving the web must not get a long replay
// window (a captured token replayed inside it pivots to fresh credentials).
// Past the grace, a replay is a theft signal, revoking the device.
const ROTATE_GRACE_MS = secs(process.env.BIFROST_ROTATE_GRACE_S, 60);
// refresh (default): a region change needs the refresh credential (re-auth);
// repair: a region change needs a fresh QR scan
const REGION_POLICY = process.env.BIFROST_REGION_POLICY === 'repair' ? 'repair' : 'refresh';

type Access = { hash: string; exp: number; region: string };

export type Device = {
  id: string;
  name: string;
  created: string;
  revoked: boolean;
  revokedAt?: string;
  revokedWhy?: string;
  /** first-seen network region (bound at claim) */
  region: string;
  lastRegion: string;
  regionChanges: number;
  lastSeen: string;
  refreshHash: string;
  refreshExp: number;
  prevRefresh: Array<{ hash: string; at: number }>;
  access: Access[];
  /** v4 root allowlist (trunk/src/tokens.rs); absent = local root only */
  roots?: string[];
};

type PairCode = { hash: string; exp: number; name: string; created: string; used?: string };

type Registry = {
  version: 2;
  killEpoch: number;
  killedAt?: string;
  devices: Device[];
  codes: PairCode[];
};

export type Issued = {
  id: string;
  name: string;
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
};

export type Deny = 'missing' | 'invalid' | 'expired' | 'revoked' | 'region' | 'used' | 'reuse';

export function hashToken(raw: string): string {
  return createHash('sha256').update(raw.trim()).digest('hex');
}

const secret = (prefix: string, bytes: number) =>
  `${prefix}${randomBytes(bytes).toString('base64url')}`;

function upgrade(d: Partial<Device> & { tokenHash?: string }): Device {
  const v2 = typeof d.refreshHash === 'string';
  return {
    id: String(d.id || `dev_${randomBytes(4).toString('hex')}`),
    name: String(d.name || 'device'),
    created: String(d.created || new Date(0).toISOString()),
    revoked: v2 ? Boolean(d.revoked) : true,
    revokedAt: d.revokedAt,
    revokedWhy: v2 ? d.revokedWhy : 'v1 token (no expiry/region) — re-pair',
    region: String(d.region || 'unknown'),
    lastRegion: String(d.lastRegion || d.region || 'unknown'),
    regionChanges: Number(d.regionChanges) || 0,
    lastSeen: String(d.lastSeen || ''),
    refreshHash: v2 ? String(d.refreshHash) : '',
    refreshExp: Number(d.refreshExp) || 0,
    prevRefresh: Array.isArray(d.prevRefresh) ? d.prevRefresh : [],
    access: Array.isArray(d.access) ? d.access : [],
    // the bridge reads it from this same file: dropping it on a token
    // rotation would silently cut the device off from its roots
    roots: Array.isArray(d.roots) ? d.roots.filter((r) => typeof r === 'string') : undefined,
  };
}

async function readRegistry(): Promise<Registry> {
  try {
    const parsed = JSON.parse(await readFile(DEVICES_FILE, 'utf8'));
    return {
      version: 2,
      killEpoch: Number(parsed.killEpoch) || 0,
      killedAt: parsed.killedAt,
      devices: (Array.isArray(parsed.devices) ? parsed.devices : []).map(upgrade),
      codes: Array.isArray(parsed.codes) ? parsed.codes : [],
    };
  } catch {
    return { version: 2, killEpoch: 0, devices: [], codes: [] };
  }
}

async function writeRegistry(reg: Registry | Record<string, unknown>): Promise<void> {
  const tmp = `${DEVICES_FILE}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(reg, null, 2) + '\n', { mode: 0o600 });
  await chmod(tmp, 0o600).catch(() => {});
  await rename(tmp, DEVICES_FILE); // atomic: the bridge never reads a torn file
}

function prune(reg: Registry) {
  const now = Date.now();
  for (const d of reg.devices) {
    d.access = d.access.filter((a) => a.exp > now);
    d.prevRefresh = d.prevRefresh.slice(-8);
  }
  // spent/expired codes linger an hour so a replay gets an honest "used"
  reg.codes = reg.codes.filter((c) => c.exp > now - 3600_000);
}

// one writer process; serialize read-modify-write so concurrent refreshes
// cannot lose each other's rotation. The chain lives on globalThis: every
// route bundle that imports this module must queue on the SAME chain.
const g = globalThis as { __bifrostDevicesChain?: Promise<unknown> };
function serialize<T>(fn: () => Promise<T>): Promise<T> {
  const run = (g.__bifrostDevicesChain ?? Promise.resolve()).then(fn);
  g.__bifrostDevicesChain = run.catch(() => {});
  return run;
}

function mutate<T>(fn: (reg: Registry) => T): Promise<T> {
  return serialize(async () => {
    const reg = await readRegistry();
    const out = fn(reg);
    prune(reg);
    await writeRegistry(reg);
    return out;
  });
}

function newDevice(reg: Registry, name: string, region: string): Device {
  const d = upgrade({
    id: `dev_${randomBytes(4).toString('hex')}`,
    name: String(name || 'device').slice(0, 40),
    created: new Date().toISOString(),
    revoked: false,
    region,
    refreshHash: '',
  });
  reg.devices.push(d);
  return d;
}

function issue(d: Device, region: string): Issued {
  const now = Date.now();
  const accessToken = secret('bfnd-', 24);
  const refreshToken = secret('bfnr-', 32);
  d.access.push({ hash: hashToken(accessToken), exp: now + ACCESS_TTL_MS, region });
  if (d.refreshHash) d.prevRefresh.push({ hash: d.refreshHash, at: now });
  d.refreshHash = hashToken(refreshToken);
  d.refreshExp = now + REFRESH_TTL_MS;
  d.lastSeen = new Date(now).toISOString();
  if (region !== d.lastRegion) {
    d.regionChanges += 1;
    d.lastRegion = region;
  }
  return {
    id: d.id,
    name: d.name,
    accessToken,
    refreshToken,
    expiresIn: Math.round(ACCESS_TTL_MS / 1000),
  };
}

function revokeIn(d: Device, why: string) {
  if (d.revoked) return;
  d.revoked = true;
  d.revokedAt = new Date().toISOString();
  d.revokedWhy = why;
  // the meter: revoke → cut is timed from this revokedAt by the bridge and the wg node
  obsEvent('revoke', { device: d.id, why });
}

/** Admin direct mint (CLI / headless devices): returns the credentials ONCE. */
export function mintDevice(name: string, region: string): Promise<Issued> {
  return mutate((reg) => issue(newDevice(reg, name, region), region));
}

/** Admin: one-time pairing code for the QR. */
export async function mintPairCode(name = 'phone'): Promise<{ code: string; exp: number }> {
  const code = secret('bfnp-', 16);
  const exp = Date.now() + PAIR_TTL_MS;
  await mutate((reg) => {
    reg.codes.push({
      hash: hashToken(code),
      exp,
      name: String(name).slice(0, 40),
      created: new Date().toISOString(),
    });
  });
  obsEvent('pair.code', { ttl_s: Math.round(PAIR_TTL_MS / 1000) });
  return { code, exp };
}

/** Re-pair: point everything `from` approved at `to` (lib/roots.ts handOverRoots — passed in,
 *  so this module never loads the roots registry). */
export type HandOver = (from: string, to: string) => Promise<unknown>;

const union = (a?: string[], b?: string[]) => [...new Set([...(a ?? []), ...(b ?? [])])];

/**
 * Phone: redeem a pairing code. Single use (replay → 'used'), expiring
 * ('expired'). `prevRefresh` = the phone's old refresh credential, if it still
 * holds one: revoke-on-repair retires the device it belonged to.
 *
 * A re-pair is the same phone, so the old device's trust passes to the new one
 * before it is retired: its `roots` allowlist, and (`handOver`) the roots it
 * approved — the hub pins a joined root only while its approving device is
 * live (trunk/src/wg.rs). Order, so the hub never sees a root without a live
 * approver: the new device is written live, then roots.json names it, then the
 * old device is revoked (the wg node reads roots.json, then devices.json). A
 * device already revoked (device list, theft signal) hands nothing over.
 */
export async function claimPairCode(
  code: string,
  name: string,
  region: string,
  prevRefresh?: string,
  handOver?: HandOver
): Promise<({ ok: true } & Issued) | { ok: false; why: Deny }> {
  let heir: { from: string; to: string } | undefined;
  const out = await mutate((reg) => {
    const no = (why: Deny) => {
      obsEvent('pair.claim', { ok: false, why, region });
      return { ok: false as const, why };
    };
    const c = reg.codes.find((x) => x.hash === hashToken(code || ''));
    if (!c || (code || '').length < 16) return no('invalid');
    if (c.used) return no('used');
    if (c.exp < Date.now()) return no('expired');
    const old = prevRefresh
      ? reg.devices.find((d) => d.refreshHash === hashToken(prevRefresh))
      : undefined;
    const d = newDevice(reg, name || c.name, region);
    c.used = d.id;
    if (old && !old.revoked) {
      if (old.roots) d.roots = [...old.roots];
      heir = { from: old.id, to: d.id };
    }
    // `from`: the phone's previous device — this claim was a QR reconnect, not a first pairing
    obsEvent('pair.claim', { ok: true, device: d.id, from: old?.id, region });
    return { ok: true as const, ...issue(d, region) };
  });
  if (!heir) return out;
  const { from, to } = heir;
  try {
    await handOver?.(from, to);
  } catch (e) {
    // the old device is retired all the same: revoke-on-repair never waits on the roots registry
    console.error(`re-pair ${from} → ${to}: roots not handed over: ${(e as Error).message}`);
  }
  await mutate((reg) => {
    const o = reg.devices.find((x) => x.id === from);
    const n = reg.devices.find((x) => x.id === to);
    if (!o) return;
    // a join the old device approved meanwhile rides along too
    if (n && !n.revoked && o.roots?.length) n.roots = union(n.roots, o.roots);
    revokeIn(o, 're-paired');
  });
  return out;
}

/** Rotate: old refresh dies, new access is bound to the CURRENT region. */
export function refreshDevice(
  raw: string,
  region: string
): Promise<({ ok: true; regionChanged: boolean } & Issued) | { ok: false; why: Deny }> {
  return mutate((reg) => {
    let device: string | undefined;
    const deny = (why: Deny) => {
      obsEvent('refresh', { src: 'app', ok: false, why, device, region });
      return { ok: false as const, why };
    };
    if (!raw || raw.length < 16) return deny('missing');
    const h = hashToken(raw);
    const now = Date.now();
    let d = reg.devices.find((x) => x.refreshHash === h);
    if (!d) {
      const stale = reg.devices.find((x) => x.prevRefresh.some((p) => p.hash === h));
      if (!stale) return deny('invalid');
      device = stale.id;
      if (stale.revoked) return deny('revoked');
      const at = stale.prevRefresh.find((p) => p.hash === h)!.at;
      if (now - at > ROTATE_GRACE_MS) {
        // the theft signal: a replaced refresh token presented again, past the grace
        obsEvent('reuse', { device: stale.id, theft: true, after_s: Math.round((now - at) / 1000) });
        revokeIn(stale, 'refresh token replayed (theft signal)');
        return deny('reuse');
      }
      obsEvent('reuse', { device: stale.id, theft: false, after_s: Math.round((now - at) / 1000) });
      d = stale; // benign race: rotate again, the newest cookie wins
    }
    device = d.id;
    if (d.revoked) return deny('revoked');
    if (d.refreshExp < now) return deny('expired');
    if (REGION_POLICY === 'repair' && region !== d.region) return deny('region');
    const regionChanged = region !== d.lastRegion;
    // how early: what the newest access token still had (negative = after it expired)
    const prevExp = d.access.reduce((m, a) => Math.max(m, a.exp), 0);
    const lead_s = prevExp > 0 ? Math.round((prevExp - now) / 1000) : undefined;
    obsEvent('refresh', { src: 'app', ok: true, device: d.id, lead_s, region_changed: regionChanged, region });
    return { ok: true as const, regionChanged, ...issue(d, region) };
  });
}

/** The gate: a live, unexpired access token issued in THIS region. */
export async function checkAccess(
  raw: string,
  region: string
): Promise<{ ok: true; device: Device } | { ok: false; why: Deny; device?: string }> {
  if (!raw || raw.length < 16) return { ok: false, why: 'missing' };
  const reg = await readRegistry();
  const h = hashToken(raw);
  for (const d of reg.devices) {
    const a = d.access.find((x) => x.hash === h);
    if (!a) continue;
    // `device` on a refusal: the meter follows a roam from its refusal to how it ended
    if (d.revoked) return { ok: false, why: 'revoked', device: d.id };
    if (a.exp < Date.now()) return { ok: false, why: 'expired', device: d.id };
    if (a.region !== region) return { ok: false, why: 'region', device: d.id };
    return { ok: true, device: d };
  }
  return { ok: false, why: 'invalid' };
}

export type DeviceView = Omit<Device, 'refreshHash' | 'prevRefresh' | 'access' | 'refreshExp'> & {
  liveTokens: number;
};

export async function listDevices(): Promise<{
  devices: DeviceView[];
  killEpoch: number;
  killedAt?: string;
}> {
  const reg = await readRegistry();
  const now = Date.now();
  return {
    killEpoch: reg.killEpoch,
    killedAt: reg.killedAt,
    devices: reg.devices.map(
      ({ refreshHash: _r, prevRefresh: _p, refreshExp: _e, access, ...rest }) => ({
        ...rest,
        liveTokens: rest.revoked ? 0 : access.filter((a) => a.exp > now).length,
      })
    ),
  };
}

/** The device exists and is not revoked (the kill-switch revokes every one) —
 *  re-read from the registry on every call, like the gate. */
export async function deviceLive(id: string): Promise<boolean> {
  const reg = await readRegistry();
  return reg.devices.some((d) => d.id === id && !d.revoked);
}

export function revokeDevice(id: string, why = 'revoked from the device list'): Promise<boolean> {
  return mutate((reg) => {
    const d = reg.devices.find((x) => x.id === id);
    if (!d) return false;
    revokeIn(d, why);
    return true;
  });
}

/** Rename a device (the trunk face's rename: PATCH /t/devices/:id {name} — the ap adapter calls
 *  this). False when the id is absent or already revoked. */
export function renameDevice(id: string, name: string): Promise<boolean> {
  return mutate((reg) => {
    const d = reg.devices.find((x) => x.id === id && !x.revoked);
    if (!d) return false;
    d.name = name;
    return true;
  });
}

/** KILL-SWITCH — sever all bridges: every device, every code, every live peer. */
export function killSwitch(): Promise<{ epoch: number; severed: number }> {
  return mutate((reg) => {
    let severed = 0;
    for (const d of reg.devices) {
      if (!d.revoked) severed += 1;
      revokeIn(d, 'kill-switch');
    }
    reg.codes = [];
    reg.killEpoch += 1;
    reg.killedAt = new Date().toISOString();
    obsEvent('kill', { epoch: reg.killEpoch, severed });
    return { epoch: reg.killEpoch, severed };
  });
}

/**
 * Every root id any device's allowlist names (v1 or v2 records) — a new root
 * id must never be one of these, or a device would reach a machine nobody
 * approved for it.
 */
export async function allowlistedRoots(): Promise<Set<string>> {
  const out = new Set<string>();
  try {
    const parsed = JSON.parse(await readFile(DEVICES_FILE, 'utf8'));
    for (const d of Array.isArray(parsed.devices) ? parsed.devices : []) {
      for (const r of Array.isArray(d?.roots) ? d.roots : []) {
        if (typeof r === 'string') out.add(r);
      }
    }
  } catch {
    /* no registry yet */
  }
  return out;
}

/**
 * Join approval: add `root` to ONE live v2 device's `roots` allowlist. Edits
 * that record in the raw file — every other record (v1 `tokenHash` entries
 * included) is written back exactly as read — on the same serialized chain as
 * every other registry write. false = no such live device.
 */
export function addDeviceRoot(id: string, root: string): Promise<boolean> {
  return serialize(async () => {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(await readFile(DEVICES_FILE, 'utf8'));
    } catch {
      return false;
    }
    const list = Array.isArray(parsed.devices) ? (parsed.devices as Array<Partial<Device>>) : [];
    const d = list.find((x) => x?.id === id);
    if (!d || d.revoked || typeof d.refreshHash !== 'string') return false;
    const roots = Array.isArray(d.roots) ? d.roots.filter((r) => typeof r === 'string') : [];
    if (!roots.includes(root)) roots.push(root);
    d.roots = roots;
    await writeRegistry(parsed);
    return true;
  });
}

/** The computers waiting to join, as the roots sheet shows them. No React here: lib/pending-joins.test.mjs runs it. */

/** a pending machine join waiting for the owner's tap (from GET /api/roots `joins`) */
export type PendingJoin = {
  req: string;
  name: string;
  os: string;
  host: string;
  code: string;
  wg_fp: string | null;
  model?: 'home' | null;
  status: string;
  /** '' when the trunk gave no readable time */
  expires_at: string;
  root_id?: string | null;
  approve_url?: string;
  /** v1: an enrollment pending on the trunk (pendingFromTrunk) */
  trunk?: boolean;
};

/**
 * v1 (trunk mode, spec §5.5, §13 C7/C8): the computers waiting to join come from the trunk
 * (GET /t/roots/pending, same origin, the device cookie rides it); "Add to my tree" opens the trunk's
 * own approval card (/auth/root?e=<id>: step-up, and the terminal code when the regions differ);
 * Refuse is POST /t/roots/enroll/<id>/refuse; hold-to-remove revokes the root on the trunk
 * (DELETE /t/roots/<trunk id>: the row's id, as GET /t/me/roots lists it). The trunk sends the time left as
 * `expires_in`, in seconds (trunk/src/v1/roots/mod.rs card()); `expires_at` (RFC 3339 or unix ms) is read too.
 */
type TrunkPending = {
  id?: string;
  name?: string;
  hostname?: string;
  host?: string;
  os?: string;
  wg_fp?: string | null;
  fingerprint?: string | null;
  expires_in?: number | null;
  expires_at?: string | number;
};
export const TRUNK_ID = /^[A-Za-z0-9_-]{1,64}$/;

function endOf(p: TrunkPending, now: number): string {
  const at =
    typeof p.expires_in === 'number'
      ? now + p.expires_in * 1000
      : new Date(p.expires_at ?? '').getTime();
  return Number.isFinite(at) ? new Date(at).toISOString() : '';
}

/** `now`: when the answer came (`expires_in` counts from there) */
export function pendingFromTrunk(list: unknown, now = Date.now()): PendingJoin[] {
  if (!Array.isArray(list)) return [];
  return (list as TrunkPending[])
    .filter((p) => p && typeof p.id === 'string' && TRUNK_ID.test(p.id))
    .map((p) => ({
      req: p.id!,
      name: String(p.name || p.hostname || p.id),
      os: String(p.os || ''),
      host: String(p.host || p.hostname || ''),
      code: '',
      wg_fp: p.wg_fp ?? p.fingerprint ?? null,
      status: 'pending',
      expires_at: endOf(p, now),
      approve_url: `/auth/root?e=${encodeURIComponent(p.id!)}`,
      trunk: true,
    }));
}

/** seconds until the request ends, 0 = over; null = no readable time (never shown as "expired") */
export function secondsLeft(j: Pick<PendingJoin, 'expires_at'>, now: number): number | null {
  const at = Date.parse(j.expires_at);
  return Number.isFinite(at) ? Math.max(0, Math.round((at - now) / 1000)) : null;
}

/** May this device add or refuse a computer on the trunk? Its own role in GET /t/me: a phone paired by QR is a
 *  member even though the account is an admin (trunk/src/v1/roots/mod.rs admin()). null = the answer does not say. */
export function mayApprove(me: unknown): boolean | null {
  const d = me as { device?: { role?: unknown }; may_join?: unknown } | null;
  // the trunk's permissions page can allow it to a user branch too (trunk/src/v1/roles.rs)
  if (typeof d?.may_join === 'boolean') return d.may_join;
  const role = d?.device?.role;
  return typeof role === 'string' ? role === 'admin' : null;
}

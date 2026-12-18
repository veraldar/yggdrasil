/**
 * GET → my defaults: the roles and prompts kept at home and copied to every root
 * (`GET /defaults/roles` → {roles: {<role>: {harness, model, variant, fallback, prompt}}, seeded_from}).
 * The first read on a brain with no file seeds it from home's current roles. A brain without the
 * route yet answers its bare 404 — the pages then show no default / set here tags.
 */
import { brain, gate } from '@/lib/roots-route';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: Request) {
  const no = await gate(req);
  if (no) return no;
  return brain('/defaults/roles', { timeoutMs: 12_000 });
}

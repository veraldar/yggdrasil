/**
 * PUT {voice: {en?, fr?} | null} → the voice this root speaks in, kept on that computer (`data/voice.json`).
 * A language left out stays; null clears it, `voice: null` clears both ("same as home"). A voice that is not
 * on offer is refused (400). Never queues while the root is off. An older brain answers 409 like the theme.
 */
import { NextResponse } from 'next/server';
import { badRoot, brainSave, gate, rootParam } from '@/lib/roots-route';
import { choiceSaved } from '@/lib/voice-of-root';
import { voicesOffered } from '@/lib/voices';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const bad = (error: string) => NextResponse.json({ error }, { status: 400 });

export async function PUT(req: Request, ctx: { params: Promise<{ root: string }> }) {
  const no = await gate(req);
  if (no) return no;
  const root = await rootParam(ctx);
  if (!root) return badRoot();
  const body = (await req.json().catch(() => null)) as { voice?: unknown } | null;
  const voice = body?.voice;
  if (voice === undefined || typeof voice !== 'object' || Array.isArray(voice)) return bad('voice required');
  if (voice) {
    const list = await voicesOffered();
    const asked = Object.entries(voice as Record<string, unknown>);
    if (!asked.length) return bad('voice required');
    for (const [lang, id] of asked) {
      if (lang !== 'en' && lang !== 'fr') return bad(`not a language: ${lang.slice(0, 20)}`);
      if (id !== null && !list.some((v) => v.id === id && v.lang === lang))
        return bad(`not a voice on offer: ${String(id).slice(0, 40)}`);
    }
  }
  const res = await brainSave(root, `/root/${encodeURIComponent(root)}/voice`, {
    method: 'PUT',
    body: { voice },
    timeoutMs: 12_000,
  });
  choiceSaved();
  return res;
}

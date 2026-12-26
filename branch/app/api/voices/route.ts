/**
 * GET ?root=<root> → what the voice block shows: the voices on offer, today's voice per language, home's
 * choice, and this root's (`own: null` = its brain is unknown here). Without `root`: home.
 */
import { NextResponse } from 'next/server';
import { NO_STORE } from '@/lib/pairing';
import { badRoot, gate, rootParam } from '@/lib/roots-route';
import { choicesFor } from '@/lib/voice-of-root';
import { BASE, VOICE_EN, VOICE_FR, voicesOffered } from '@/lib/voices';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: Request) {
  const no = await gate(req);
  if (no) return no;
  const asked = new URL(req.url).searchParams.get('root') || '';
  const root = asked ? await rootParam({ params: Promise.resolve({ root: asked }) }) : '';
  if (root === null) return badRoot();
  const [list, c] = await Promise.all([voicesOffered(), choicesFor(root)]);
  return NextResponse.json(
    {
      on: !!BASE,
      voices: list.map(({ id, lang }) => ({ id, lang })),
      today: { en: VOICE_EN, fr: VOICE_FR },
      ...c,
    },
    { headers: NO_STORE }
  );
}

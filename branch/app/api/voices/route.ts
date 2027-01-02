/**
 * GET ?root=<root> → what the voice pages show: the voices on offer and the model each runs on, today's voice per
 * language, home's choice and this root's (`own: null` = its brain is unknown here), the speech server's host, and what
 * voice to text runs on (`stt`: the agent's own setting, this root's room, the pick). Without `root`: home.
 */
import { NextResponse } from 'next/server';
import { NO_STORE } from '@/lib/pairing';
import { badRoot, gate, rootParam } from '@/lib/roots-route';
import { sttFor } from '@/lib/stt-env';
import { choicesFor } from '@/lib/voice-of-root';
import { BASE, MODEL_EN, MODEL_FR, VOICE_EN, VOICE_FR, voicesOffered } from '@/lib/voices';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: Request) {
  const no = await gate(req);
  if (no) return no;
  const asked = new URL(req.url).searchParams.get('root') || '';
  const root = asked ? await rootParam({ params: Promise.resolve({ root: asked }) }) : '';
  if (root === null) return badRoot();
  const [list, { name, ...c }] = await Promise.all([voicesOffered(), choicesFor(root)]);
  let host = '';
  try {
    host = new URL(BASE).hostname;
  } catch {
    /* no speech server */
  }
  return NextResponse.json(
    {
      on: !!BASE,
      voices: list.map(({ id, lang, model }) => ({ id, lang, model })),
      today: { en: VOICE_EN, fr: VOICE_FR },
      models: { en: MODEL_EN, fr: MODEL_FR },
      host,
      stt: await sttFor(c.isHome, [name, root]),
      ...c,
    },
    { headers: NO_STORE }
  );
}

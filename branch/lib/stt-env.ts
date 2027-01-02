/** The voice agent's own speech-to-text setting, as the app's env repeats it (`STT_MODEL`, `STT_MODEL_ROOMS`; branch/voice/agent.py reads
 *  the same two), and the model picked on the page (`stt` in home's `GET /root/uses`). The settings page shows what the agent will use.
 *  Server only. */
import { fetch as undiciFetch } from 'undici';
import { OC, doorHeaders } from '@/lib/oc';
import { proxySlug } from '@/lib/root-switch';
import { roomsOf } from '@/lib/uses';

/** the agent's default when STT_MODEL is not set */
const AGENT_DEFAULT = 'Systran/faster-whisper-small';

/** the room of a root's MAIN: `main` at home, `main-<root>` for another */
const roomsFor = (isHome: boolean, ids: string[]) =>
  isHome ? ['main'] : ids.filter(Boolean).map((r) => proxySlug(r));

async function picked(): Promise<string | null> {
  try {
    const r = await undiciFetch(`${OC}/root/uses`, { headers: doorHeaders(), signal: AbortSignal.timeout(1_500) });
    if (!r.ok) {
      await r.body?.cancel();
      return null;
    }
    const d = (await r.json()) as { uses?: { id?: unknown; model?: unknown }[] };
    const model = d.uses?.find((u) => u?.id === 'stt')?.model;
    return typeof model === 'string' && model ? model : null;
  } catch {
    return null;
  }
}

export async function sttFor(
  isHome: boolean,
  ids: string[]
): Promise<{ env: string; room: string | null; chosen: string | null }> {
  const rooms = roomsOf(process.env.STT_MODEL_ROOMS || '');
  const room = roomsFor(isHome, ids).map((r) => rooms[r.toLowerCase()]).find(Boolean) ?? null;
  return { env: process.env.STT_MODEL || AGENT_DEFAULT, room, chosen: await picked() };
}

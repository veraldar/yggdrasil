/** The pack id (spec §2.2), server side: `PACK.sha256` is one `<sha256 hex of the file>␣␣<path>\n` line per file of
 *  `pack/`, sorted bytewise by the UTF-8 path; **the pack id is the sha256 of that text**. The host's code and
 *  `kit/pack-hash` (ygg-skin repo) agree on kit/fixtures/hash-vectors.json (lib/skin/pack.test.mjs, YGG_SKIN_KIT). */
import { createHash } from 'node:crypto';

export const sha256hex = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');

const bytewise = (a: string, b: string) =>
  Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));

/** the PACK.sha256 text of these files */
export function sumsText(entries: [string, Uint8Array][]): string {
  return [...entries]
    .sort((a, b) => bytewise(a[0], b[0]))
    .map(([p, b]) => `${sha256hex(b)}  ${p}\n`)
    .join('');
}

/** the pack id of these files */
export const packId = (entries: [string, Uint8Array][]): string => sha256hex(sumsText(entries));

/** a PACK.sha256 text → path → hash (null when a line is not `<64 hex>␣␣<path>`, or paths repeat / are not sorted) */
export function parseSums(text: string): Map<string, string> | null {
  if (!text.endsWith('\n')) return null;
  const out = new Map<string, string>();
  let last: string | null = null;
  for (const line of text.slice(0, -1).split('\n')) {
    const m = /^([0-9a-f]{64}) {2}(.+)$/.exec(line);
    if (!m) return null;
    if (last !== null && bytewise(last, m[2]) >= 0) return null;
    last = m[2];
    out.set(m[2], m[1]);
  }
  return out;
}

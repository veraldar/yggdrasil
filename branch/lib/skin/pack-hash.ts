/** The pack hash (spec §2.2), server side: `sha256` over one `<path>\t<sha256 of the file>\n` line per pack file,
 *  sorted bytewise by path. The host's hash and `kit/pack-hash` (ygg-skin repo) agree on
 *  kit/fixtures/hash-vectors.json (lib/skin/pack.test.mjs, with YGG_SKIN_KIT set). */
import { createHash } from 'node:crypto';

export const sha256hex = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');

export function packHash(entries: [string, Uint8Array][]): string {
  const text = [...entries]
    .sort((a, b) => Buffer.compare(Buffer.from(a[0], 'utf8'), Buffer.from(b[0], 'utf8')))
    .map(([p, b]) => `${p}\t${sha256hex(b)}\n`)
    .join('');
  return sha256hex(text);
}

/** The box's own copy of the words written under a page's points (owner 12-27: they survive a
 *  fresh cache): <artifacts>/comments/<page>.json. A folder, so the gallery does not list it and
 *  /api/artifact, which takes a bare name, never serves it. Server only. */
import { mkdir, readFile, rename, writeFile } from 'fs/promises';
import path from 'path';
import { type Store, commentsTarget, mergeStores, parseStore } from '@/lib/artifact-comments';
import { ARTIFACTS_DIR, resolveArtifact } from '@/lib/artifacts';

export const STORE_MAX_BYTES = 1_000_000;

const fileOf = (name: string) => path.join(ARTIFACTS_DIR, 'comments', `${name}.json`);

/** a page that is here and takes comments: nothing else gets a file */
export async function takesComments(name: string): Promise<boolean> {
  if (!/\.html$/i.test(name)) return false;
  const a = await resolveArtifact(name);
  if (!a) return false;
  return commentsTarget(await readFile(a.file, 'utf8').catch(() => '')) !== null;
}

export async function readCopy(name: string): Promise<Store> {
  return parseStore(await readFile(fileOf(name), 'utf8').catch(() => null));
}

/** one writer at a time: two tabs saving at once must not drop each other's points */
let turn: Promise<unknown> = Promise.resolve();

export function writeCopy(name: string, incoming: Store): Promise<Store> {
  const run = turn.then(async () => {
    const file = fileOf(name);
    const merged = mergeStores(incoming, await readCopy(name));
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(merged, null, 2));
    await rename(tmp, file);
    return merged;
  });
  turn = run.catch(() => undefined);
  return run;
}

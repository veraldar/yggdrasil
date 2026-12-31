/**
 * trunk-state.json as the bridge last wrote it (contract C5), and the copy it writes first: the bridge
 * replaces `trunk-state.json.now` without waiting for the disk, then `trunk-state.json` with a sync. A
 * removed phone must lose its voice within a second, and a sync can stall longer than that (12-31: 1.5 s).
 * The `.now` copy counts when it is whole, of the same root and trunk, and not older; after a crash it may
 * be cut, and then the synced file stands. Without the synced file there is no state at all.
 * The same rule: trunk/src/v1/state.rs (StateFile::read).
 */
import { readFileSync, statSync } from 'node:fs';

type Raw = {
  version?: unknown;
  root?: { id?: unknown };
  trunk?: { trunk_key?: unknown };
  link?: { written?: unknown };
};

const early = (path: string) => `${path}.now`;

const parse = (text: string): Raw | null => {
  try {
    const v = JSON.parse(text);
    return v && typeof v === 'object' ? v : null;
  } catch {
    return null;
  }
};

const mark = (path: string) => {
  const st = statSync(path);
  return `${st.ino}:${st.mtimeMs}:${st.size}`;
};

/** Changes when either file does. Throws when there is no trunk-state.json. */
export function stateStamp(path: string): string {
  const kept = mark(path);
  try {
    return `${kept}|${mark(early(path))}`;
  } catch {
    return kept;
  }
}

/** The text of the newest state on disk. Throws when there is no trunk-state.json. */
export function readStateText(path: string): string {
  const kept = readFileSync(path, 'utf8');
  let text: string;
  try {
    text = readFileSync(early(path), 'utf8');
  } catch {
    return kept;
  }
  const a = parse(kept);
  const b = parse(text);
  const ahead =
    a &&
    b &&
    b.version === a.version &&
    b.root?.id === a.root?.id &&
    b.trunk?.trunk_key === a.trunk?.trunk_key &&
    Number(b.link?.written) >= Number(a.link?.written);
  return ahead ? text : kept;
}

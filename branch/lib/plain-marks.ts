/** The machine's marks as the owner reads them: plain labels, never square brackets (owner 12-26 21:46 and
 *  12-27). The brain opens messages with `[sent again after a brain restart] `, `[trunk alert] `, `[inbox] `,
 *  `[clock …] [gap since …]`; its own code, the model and the roll-ups read them in that form, so the stored
 *  text keeps it and only what is painted changes (as with mood tags, lib/feel-plan.ts). That also mends the
 *  messages stored before this.
 *
 *  Whose text it is decides how much may change:
 *  - `owner`: his words are his. Only a mark the brain put IN FRONT of them is reworded;
 *  - `machine` (a session's message, a script's, the brain's): the known marks anywhere, and whatever tag
 *    the message opens with (`[release-1226 ship2] rc=0` → `release-1226 ship2: rc=0`);
 *  - `agent` (a reply): the known marks only — `[calm]`, `[1]`, `[x]` and links are not ours to touch.
 *  Code (fences and `spans`) is never touched. No imports: it runs under `node --test`. */
export type MarkedBy = 'owner' | 'machine' | 'agent';

const REST = '[^\\]\\n`]*';
// marks that open a line, with whatever the brain writes inside them
const OPENERS = [
  `(?:not )?sent again\\b${REST}`,
  'trunk alert',
  'trunk',
  'inbox(?: since your last turn)?',
  'tree',
  'roots',
  `clock(?: \\d${REST})?`,
  `gap since last user turn${REST}`,
  `context ≈${REST}`,
  `rules: ${REST}`,
  'meanwhile',
  'station turn',
  'earlier turn',
  'voice turn',
  'brain note',
  'self-wake',
  'auto-verdict',
  `attached by the brain: ${REST}`,
  `(?:quoted: )?from session “[^”\\n]*”${REST}`,
  `yggdrasil roll-up${REST}`,
  `bifrost · ${REST}`,
].join('|');
// marks named in the middle of a sentence ("the [tree] shows it", "I told [MAIN]")
const NAMES = 'trunk alert|trunk|inbox|tree|roots|clock|station turn|brain note|MAIN';
// in a user turn `[image N]` places a picture: lib/paste-marker.ts reads it, and drops the brackets of the rest
const AGENT_NAMES = `${NAMES}|image(?: \\d+)?`;
// a tag nobody listed, at the very start of a machine's message: a script's or a session's own name
const ANY_TAG = `(?!image \\d+\\])[A-Za-z][^\\]\\n\`]{1,79}`;

const CODE = /```[\s\S]*?(?:```|$)|`[^`\n]*`/g;
const run = (tag: string) => `(?:\\[(?:${tag})\\](?![(\\w/.:])[ \\t]*)+`;
const LINE_RUN = new RegExp(`(^|\\n)([ \\t]*(?:[-*•>][ \\t]+)?)(${run(OPENERS)})`, 'g');
const OWNER_RUN = new RegExp(`^(\\s*)()(${run(OPENERS)})`);
const MACHINE_RUN = new RegExp(`^(\\s*)()(${run(`${OPENERS}|${ANY_TAG}`)})`);
const name = (names: string) => new RegExp(`(?<![\\w\\]])\\[(${names})\\](?![(\\w])`, 'g');
const NAME = { machine: name(NAMES), agent: name(AGENT_NAMES) };
const RESENT = /^\s*\[sent again\b[^\]\n]*\][ \t]*/;

/** `[clock …] [gap …] ` → `Clock … · gap …: ` (no colon when nothing follows on the line) */
function label(tags: string, more: boolean, known: boolean): string {
  // a mark's own ": " would read as a second label
  const names = [...tags.matchAll(/\[((?:“[^”\n]*”|[^\]])*)\]/g)].map((m) =>
    m[1].replace(/^((?:not )?sent again): /, '$1, ')
  );
  const text = names.join(' · ');
  return (known ? text.charAt(0).toUpperCase() + text.slice(1) : text) + (more ? ': ' : '');
}

const KNOWN_FIRST = new RegExp(`^\\[(?:${OPENERS})\\]`);

export function plainMarks(text: string, by: MarkedBy): string {
  if (typeof text !== 'string' || !text.includes('[')) return text;
  const paint = (
    _all: string,
    lead: string,
    bullet: string,
    tags: string,
    at: number,
    whole: string
  ) => {
    const next = whole.charAt(at + _all.length);
    return lead + bullet + label(tags, !!next && next !== '\n', KNOWN_FIRST.test(tags));
  };
  if (by === 'owner') return text.replace(OWNER_RUN, paint);
  const head = by === 'machine' ? text.replace(MACHINE_RUN, paint) : text;
  // the code pieces stay as they are; a line's start is only a start when the piece before did not end mid-line
  let out = '';
  let pos = 0;
  const prose = (s: string) => {
    const midLine = out !== '' && !out.endsWith('\n');
    const t = s.replace(LINE_RUN, (all, lead, bullet, tags, at, whole) =>
      midLine && at === 0 && lead === '' ? all : paint(all, lead, bullet, tags, at, whole)
    );
    out += t.replace(NAME[by], '$1');
  };
  for (const m of head.matchAll(CODE)) {
    prose(head.slice(pos, m.index));
    out += m[0];
    pos = m.index + m[0].length;
  }
  prose(head.slice(pos));
  return out;
}

/** …and where no picture can stand (a list row, a search hit, a terminal's page): the image marks are words too */
export function plainLine(text: string, by: MarkedBy): string {
  return plainMarks(text, by).replace(/\[(image(?: \d+)?)\]/g, '$1');
}

/** a message of his, recalled into the composer: his words, without the brain's "sent again" in front */
export function withoutResent(text: string): string {
  return text.replace(RESENT, '');
}

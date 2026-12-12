/** Every root keeps its own artifacts (owner 12-07): a page another root made links its files the
 *  way it sees them, `/api/artifact/<name>` or a bare `<name>`, and opened through this app it
 *  reached for those names here, on the home root (404, or the wrong file). Served from root R,
 *  such a page has each link to its files carry R: `/api/artifact/<name>` and `/api/file/<hash>`
 *  without a root, and relative names in html attributes, css url() and md link targets, become
 *  `/api/artifact/<name>?root=R` (with the session it came from). A link that names a root keeps it.
 *  Byte-safe: worked on as latin1, so UTF-8 text passes through unchanged. */

/** the types whose text links to files: html (pages, frames, sealed live pages), md, svg */
export function linksRoot(type: string): boolean {
  return /^(text\/html|text\/markdown|image\/svg\+xml)\b/.test(type);
}

const NAME = '[A-Za-z0-9][A-Za-z0-9._-]*';
// a URL token right after a quote, `(` (md link target, css url(), a call) or `=` (bare attribute)
const ABS = new RegExp(
  `(["'(=\`])(/api/(?:artifact/${NAME}|file/[a-f0-9]{64}))(\\?[^"'()\`\\s<>#]*)?`,
  'g'
);
// a bare relative file name: resolved against /api/artifact/<page>, it is /api/artifact/<name>
const REL = `(?:\\./)?(${NAME}\\.[A-Za-z0-9]+)(\\?[^"'()\\s<>#]*)?`;
const REL_ATTR = new RegExp(
  `(\\s(?:src|href|poster|data|xlink:href)\\s*=\\s*)(["'])${REL}(?=[#"'])`,
  'gi'
);
const REL_CSS = new RegExp(`(url\\(\\s*)(["']?)${REL}(?=["']?\\s*\\))`, 'g');
const REL_MD = new RegExp(`(\\]\\()()${REL}(?=[)\\s#])`, 'g');

export function withRoot(text: string, root: string, session?: string): string {
  const carry = `root=${root}${session ? `&session=${session}` : ''}`;
  const q = (query: string | undefined) =>
    query && query.length > 1 ? `?${carry}&${query.slice(1)}` : `?${carry}`;
  const named = (query: string | undefined) => !!query && /[?&]root=/.test(query);
  let out = text.replace(ABS, (all, pre: string, path: string, query?: string) =>
    named(query) ? all : `${pre}${path}${q(query)}`
  );
  const rel = (all: string, pre: string, quote: string, name: string, query?: string) =>
    named(query) || name.includes('..') ? all : `${pre}${quote}/api/artifact/${name}${q(query)}`;
  out = out.replace(REL_ATTR, rel).replace(REL_CSS, rel).replace(REL_MD, rel);
  return out;
}

/** the bytes of a page from `root`, its file links carrying that root */
export function bytesWithRoot(raw: Uint8Array, root: string, session?: string): Uint8Array {
  const text = Buffer.from(raw).toString('latin1');
  const out = withRoot(text, root, session);
  return out === text ? raw : new Uint8Array(Buffer.from(out, 'latin1'));
}

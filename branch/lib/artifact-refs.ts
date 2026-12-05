/** Artifact references the chat renders as rich inline viewers. An image the
 *  agent LINKS (`[shot.png](/api/artifact/shot.png)`, the usual way) shows as an
 *  image too (owner 12-02: "png in session should display, so do other
 *  artifacts") — one drawn as a markdown image (`![…](…)`) stays with
 *  Streamdown's own; ```html fences have their own iframe path. Everything else
 *  the agent drops into artifacts/ must arrive through the chat — the user is
 *  on the phone and cannot open paths. */

export type ViewerKind = 'html' | 'md' | 'text' | 'pdf' | 'audio' | 'image' | 'video';

export type ArtifactRef = {
  src: string;
  kind: ViewerKind;
  name: string;
};

export const VIEWER_KIND: Record<string, ViewerKind> = {
  html: 'html',
  md: 'md',
  txt: 'text',
  json: 'text',
  csv: 'text',
  log: 'text',
  xml: 'text',
  yaml: 'text',
  yml: 'text',
  toml: 'text',
  ini: 'text',
  conf: 'text',
  css: 'text',
  js: 'text',
  mjs: 'text',
  ts: 'text',
  tsx: 'text',
  jsx: 'text',
  py: 'text',
  sh: 'text',
  rb: 'text',
  go: 'text',
  rs: 'text',
  java: 'text',
  c: 'text',
  h: 'text',
  cpp: 'text',
  diff: 'text',
  patch: 'text',
  pdf: 'pdf',
  wav: 'audio',
  mp3: 'audio',
  // the artifacts page's image + video kinds (lib/artifact-kind.ts) — what the store serves (lib/artifacts.ts)
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  webp: 'image',
  svg: 'image',
  mp4: 'video',
};

/** Clean filename from an `/api/artifact/<name>?…` URL (without query params). */
export function artifactName(src: string): string {
  return src.split('?')[0].split('/').pop() || src;
}

/** Accessible label of the corner key that opens an artifact full screen — in the app's own
 *  window, never a new tab (a new tab on the phone is a browsing context without the app's
 *  cookies: the owner's 12-02 tap read `{"error":"device token required"}` there). Shared with
 *  the artifacts gallery's corner key. */
export function openLabel(name: string): string {
  return `open ${name}`;
}

/** Extract unique supported `/api/artifact/…` references from a chat message. */
export function artifactRefs(text: string): ArtifactRef[] {
  const out: ArtifactRef[] = [];
  const seen = new Set<string>();
  // the query rides along: `?root=<r>&session=<s>` names the root a session there made it on
  const re = /\/api\/artifact\/([a-zA-Z0-9][a-zA-Z0-9._-]*)(\?[^\s)\]"'<>`]*)?/g;
  // a markdown image (`![alt](/api/artifact/x.png)`) Streamdown draws itself: not drawn twice
  const drawn = new Set(
    [...text.matchAll(/!\[[^\]]*\]\((\/api\/artifact\/[^)\s]+)\)/g)].map((d) => d[1])
  );
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const name = m[1];
    const ext = (name.match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase();
    const kind = VIEWER_KIND[ext];
    const src = `/api/artifact/${name}${(m[2] || '').replace(/[.,;:!]+$/, '')}`;
    if (kind === 'image' && drawn.has(src)) continue;
    if (kind && !seen.has(src)) {
      seen.add(src);
      out.push({ src, kind, name });
    }
  }
  return out;
}

/** a sealed live page (<name>.live.html — lib/live-artifact.ts): its preview is a still, it runs only when opened */
export const isLiveArtifact = (name: string) => /\.live\.html$/i.test(name);

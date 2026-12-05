/** The vetted library shelf: the ONLY scripts a sealed `<name>.live.html` page may load besides its
 *  own inline code. Each is pinned by its sha384 fingerprint — the page's <script integrity=…> and
 *  the response's Content-Security-Policy both name it, so a changed or swapped file does not run.
 *  The files live in public/shelf/ (built by scripts/build-shelf.mjs, committed, changed only by a
 *  reviewed release — never by a session or another root). lib/live-artifact.test.mjs checks the
 *  fingerprints below against the bytes on disk. */
export type ShelfEntry = {
  /** file under /shelf/ (the version is in the name: a new version is a new URL) */
  file: string;
  /** `sha384-<base64>` — the integrity value */
  sha384: string;
  /** the global the file defines (a page uses it as `THREE`, `THREE_VRM`) */
  global: string;
};

export const SHELF: readonly ShelfEntry[] = [
  {
    file: 'three-0.186.0.js',
    sha384: 'sha384-LzFV9DPCy0n5TJeofFNzmQjbPwHWhpY6bOHCm/UcFPDtj48/YPQROX72Gtvhpmtf',
    global: 'THREE', // three + GLTFLoader, OrbitControls, MeshoptDecoder
  },
  {
    file: 'three-vrm-3.6.1.js',
    sha384: 'sha384-vx9XZ+4IDY1jK/tmGtCsUIJuALL4UftMlen4b6tIqLrq1SRbU08Ivju5QRjQ4JQq',
    global: 'THREE_VRM', // @pixiv/three-vrm, on the page's THREE (load three first)
  },
];

/** An app's icon: its pack's icon.svg as a CSS mask filled with the key's own colour. The file is another root's: it is
 *  never inlined, and a mask runs nothing in it. */
export function AppIcon({ src, size = 15 }: { src: string; size?: number }) {
  return <span className="oz-app-ic" style={{ width: size, height: size, maskImage: `url("${src}")`, WebkitMaskImage: `url("${src}")` }} data-src={src} aria-hidden="true" />;
}

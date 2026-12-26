/** An app's icon: its pack's icon.svg drawn as an <img> (never inlined: it is another root's file), in the key's own colour. */
export function AppIcon({ src, size = 15 }: { src: string; size?: number }) {
  return (
    <span className="oz-app-ic" style={{ width: size, height: size }} aria-hidden="true">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={src} alt="" width={size} height={size} draggable={false} style={{ left: -size, filter: `drop-shadow(${size}px 0 0 currentColor)` }} />
    </span>
  );
}

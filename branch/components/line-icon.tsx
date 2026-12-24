/** Line icons — 16-grid, 1.5 stroke, square caps. Geometry only, no pixels
 *  (cohesive-2 "signal path": line icons replace the pixel set). Server-safe:
 *  no hooks, renders in either tree. */

const ICONS = {
  mic: ['M6 1.75h4v7.5H6z', 'M3.25 7.5a4.75 4.75 0 0 0 9.5 0M8 12.25v2.5M5.5 14.75h5'],
  send: ['M2 8h11M9 4l4 4-4 4'],
  attach: [
    'M11 5 6 10a1.4 1.4 0 0 0 2 2l5-5a3 3 0 0 0-4.25-4.25l-5 5a4.6 4.6 0 0 0 6.5 6.5l3.5-3.5',
  ],
  search: ['M6.75 2.25a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9zM10 10l4 4'],
  plus: ['M8 2.5v11M2.5 8h11'],
  back: ['M13.5 8h-11M6.5 4l-4 4 4 4'],
  close: ['M3.5 3.5l9 9M12.5 3.5l-9 9'],
  // artifact: a found runestone — rounded crown, flat foot set in the ground
  // line, one carved rune (algiz, the warden's mark)
  artifact: [
    'M4.25 13.25V6.5a3.75 3.75 0 0 1 7.5 0v6.75',
    'M1.75 13.25h12.5',
    'M8 5.5v5.25M6 6.75l2 2 2-2',
  ],
  // refresh: one arc turning back on itself, an arrowhead at its end
  refresh: ['M13.25 8A5.25 5.25 0 1 1 11.7 4.3', 'M12.5 1.75v3h-3'],
  volume: ['M2 6h2.75L8.5 3v10L4.75 10H2zM11 5.5a3.5 3.5 0 0 1 0 5M12.75 3.5a6 6 0 0 1 0 9'],
  pause: ['M5.5 3v10M10.5 3v10'],
  play: ['M4.5 2.75v10.5L13 8z'],
  // copy: two overlapping squares — copy the link; check: it worked
  copy: ['M5.5 5.5h8v8h-8z', 'M10.5 5.5v-3h-8v8h3'],
  check: ['M3 8.5l3.5 3.5L13 4.5'],
  external: ['M9.5 2.5h4v4M13.5 2.5 7.5 8.5', 'M11.5 9.5v4h-9v-9h4'],
  // fork: a line that goes on, and a branch leaving it — "continue in a new session"
  fork: ['M4.5 2v12', 'M4.5 5.5c0 3.5 2.5 5 8.25 5', 'M10.25 8l2.5 2.5-2.5 2.5'],
  // terminal: a prompt — work started on the computer
  terminal: ['M2.5 4l3.5 3.5-3.5 3.5', 'M8 12h5.5'],
  // log: the full transcript, every line of it
  log: ['M2.5 3.5h11', 'M2.5 6.5h11', 'M2.5 9.5h11', 'M2.5 12.5h6.5'],
  // context: a lens over lines — what the model was actually sent (G1)
  context: ['M5.5 2.5h8v8h-2.5', 'M2.5 5.5h8v8h-8z', 'M4.5 8h4M6.5 6v4'],
  // roots: a trunk standing on the ground line, its roots spreading under it — every computer
  roots: [
    'M8 1.75v12.5',
    'M2.25 6.25h11.5',
    'M8 8.75c-2 0-4 1.25-5 4.5',
    'M8 8.75c2 0 4 1.25 5 4.5',
  ],
  // list: a bulleted list (the `sessions` key; not log's bare lines)
  list: ['M2.5 4h1M6.5 4h7', 'M2.5 8h1M6.5 8h7', 'M2.5 12h1M6.5 12h7'],
  // more: the three squares of the ⋮ menu key
  more: ['M7.4 2.9h1.2v1.2H7.4z', 'M7.4 7.4h1.2v1.2H7.4z', 'M7.4 11.9h1.2v1.2H7.4z'],
  // tune: two sliders — session settings
  /** app settings (rev 2.9, addendum 17 L1): a circle r 2.4 and eight ticks */
  gear: [
    'M8 5.6a2.4 2.4 0 1 0 0 4.8a2.4 2.4 0 1 0 0-4.8z',
    'M8 1.75v2M8 12.25v2M1.75 8h2M12.25 8h2',
    'M3.6 3.6l1.4 1.4M11 11l1.4 1.4M3.6 12.4l1.4-1.4M11 5l1.4-1.4',
  ],
  tune: ['M2.5 5h11', 'M2.5 11h11', 'M5.5 3.25v3.5', 'M10.5 9.25v3.5'],
} as const;

/** soft draws these with round caps and joins (CSS: `html[data-ui='soft'] .oz-ic[data-soft]`) */
const SOFT_ROUND: ReadonlySet<string> = new Set(['list', 'more', 'gear']);

export type LineIconName = keyof typeof ICONS;

export function LineIcon({
  name,
  size = 16,
  className,
}: {
  name: LineIconName;
  size?: number;
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 16 16"
      width={size}
      height={size}
      className={`oz-ic ${className || ''}`}
      data-soft={SOFT_ROUND.has(name) ? '' : undefined}
      aria-hidden="true"
    >
      {ICONS[name].map((d, i) => (
        <path key={i} d={d} />
      ))}
    </svg>
  );
}

/** The one stop glyph: a filled square (red ■ in the deck, hands-free exit). */
export function StopSquare({ size = 12 }: { size?: number }) {
  return <span aria-hidden="true" className="oz-sq" style={{ width: size, height: size }} />;
}

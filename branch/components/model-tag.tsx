import { type Runs, modelTag } from '@/lib/card';

/** The model a session runs on, as a small tag: `opus-5.6` — and for a day after it switched,
 *  `opus-5.5 → opus-5.6`, lit (owner 12-25). Nothing when the model is not known. */
export function ModelTag({ row }: { row: { runs?: Runs | null; model?: { id?: string } | null } }) {
  const t = modelTag(row);
  if (!t) return null;
  return (
    <span
      className={`oz-mtag ${t.was ? 'sw' : ''}`}
      data-testid="model-tag"
      title={t.was ? `switched from ${t.was} to ${t.name}` : `runs on ${t.name}`}
    >
      {t.was && `${t.was} → `}
      {t.name}
    </span>
  );
}

'use client';

/** /roots/<root>/permissions — what OTHER roots may do on this root (lib/permissions.ts; the root
 *  owns and enforces the rule). Four presets fill the table, a cell opens its choices in place,
 *  "your phone" holds the one thing the owner's own phone is not allowed until turned on (deleting
 *  artifacts), and "one by one" sets a single root apart (/permissions/<other>), with one tap back.
 *  A root that is off shows its last known rules, read-only; nothing is ever queued for later.
 *  A change shows only once the root said it saved it. */
import { useState } from 'react';
import Link from 'next/link';
import { LineIcon } from '@/components/line-icon';
import { IncognitoMark } from '@/components/perms/incognito';
import { useSkinScope } from '@/components/skin/skin-provider';
import {
  type Cells,
  HOME_DEFAULT,
  KINDS,
  type Kind,
  PRESETS,
  PRESET_WORD,
  type PairRule,
  type Permissions,
  type PermsChange,
  type Preset,
  type Rule,
  type RuleChange,
  type Scope,
  VERBS,
  VERB_WORD,
  type Verb,
  cellMeans,
  choices,
  pairWord,
  seenAgo,
} from '@/lib/permissions';
import { useHomeRootName, usePermissions } from '@/lib/permissions-client';
import { useRootWorld } from '@/lib/worlds';

type Open = { kind: Kind; verb: Verb } | null;

function Presets({ rule, off, onPick }: { rule: Rule; off: boolean; onPick: (p: Preset) => void }) {
  return (
    <div className="oz-chips oz-perm-chips" role="group" aria-label="presets">
      {PRESETS.map((p) => (
        <button
          key={p}
          type="button"
          aria-pressed={rule.preset === p}
          disabled={off}
          data-testid={`preset-${p}`}
          onClick={() => onPick(p)}
        >
          {p === 'closed' && <LineIcon name="mist" size={14} />}
          {PRESET_WORD[p]}
        </button>
      ))}
    </div>
  );
}

function Table({
  cells,
  changed,
  open,
  off,
  onOpen,
}: {
  cells: Cells;
  changed: ReadonlySet<string>;
  open: Open;
  off: boolean;
  onOpen: (o: Open) => void;
}) {
  return (
    <table className="oz-mx" data-testid="perms-table">
      <thead>
        <tr>
          <th aria-label="verb" />
          {KINDS.map((k) => (
            <th key={k} scope="col">
              {k}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {VERBS.map((verb) => (
          <tr key={verb}>
            <th scope="row">
              {verb}
              <small>{VERB_WORD[verb]}</small>
            </th>
            {KINDS.map((kind) => {
              const value = cells[kind][verb];
              const isOpen = open?.kind === kind && open.verb === verb;
              const set = changed.has(`${kind}.${verb}`);
              return (
                <td key={kind}>
                  <button
                    type="button"
                    className="oz-cell"
                    data-testid={`cell-${kind}-${verb}`}
                    data-v={value}
                    data-changed={set ? '' : undefined}
                    aria-label={`${verb} ${kind}: ${value}${set ? ', set here' : ''}`}
                    aria-expanded={isOpen}
                    disabled={off}
                    onClick={() => onOpen(isOpen ? null : { kind, verb })}
                  >
                    {value}
                  </button>
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** one rule: its presets, its table, and the open cell's choices in place */
function RuleBlock({
  title,
  rule,
  changed,
  who,
  root,
  dflt,
  off,
  note,
  onChange,
}: {
  title: string;
  rule: Rule;
  changed?: string[];
  /** whom the rule is about, in a sentence */
  who: string;
  root: string;
  /** the pair's own default, for the note under a cell (absent on "every other root") */
  dflt?: { cells: Cells; of: string };
  off: boolean;
  note?: React.ReactNode;
  onChange: (c: RuleChange) => void;
}) {
  const [open, setOpen] = useState<Open>(null);
  const marks = new Set(changed ?? []);
  const cell = open && !off ? open : null;
  const value = cell ? rule.cells[cell.kind][cell.verb] : null;
  return (
    <section className={`oz-blk ${off ? 'oz-gone' : ''}`} data-testid="rule-block">
      <h2>{title}</h2>
      <div>
        <Presets rule={rule} off={off} onPick={(preset) => onChange({ preset })} />
      </div>
      <div>
        <Table cells={rule.cells} changed={marks} open={cell} off={off} onOpen={setOpen} />
      </div>
      {cell && value && (
        <div className="oz-cell-open" data-testid="cell-open">
          <h3 className="oz-cell-title">
            {cell.verb.toUpperCase()} · {cell.kind}
          </h3>
          <div
            className="oz-chips oz-perm-chips"
            role="group"
            aria-label={`${cell.verb} ${cell.kind}`}
          >
            {choices(cell.kind, cell.verb).map((c: Scope) => (
              <button
                key={c}
                type="button"
                aria-pressed={value === c}
                className={cell.verb === 'delete' && c === 'all' ? 'warn' : undefined}
                data-testid={`choice-${c}`}
                onClick={() =>
                  value !== c && onChange({ cells: { [cell.kind]: { [cell.verb]: c } } })
                }
              >
                {c}
              </button>
            ))}
          </div>
          <p className="note pt-2" data-testid="cell-note">
            {marks.has(`${cell.kind}.${cell.verb}`) && '● set here. '}
            {dflt && `${dflt.cells[cell.kind][cell.verb]} is the default for ${dflt.of}. `}
            {cellMeans(cell.kind, value, cell.verb, who, root)}
          </p>
        </div>
      )}
      {note && <p className="note">{note}</p>}
    </section>
  );
}

export function PermissionsScreen({
  root,
  label,
  slug,
  pair,
}: {
  root: string;
  label: string;
  slug: string;
  /** one other root, by id: its own page */
  pair?: string;
}) {
  // this root's world and skin, as its settings page wears them
  useRootWorld(root);
  const home = useHomeRootName();
  useSkinScope(!home ? undefined : root === home ? null : root);
  const { answer, saving, error, unsure, save, dismiss } = usePermissions(root);
  const p: Permissions | null = answer?.kind === 'ok' ? answer.p : null;
  const offline =
    answer?.kind === 'off' ? { seen: answer.seen } : answer?.kind === 'ok' ? answer.off : null;
  const row: PairRule | null = pair ? (p?.roots.find((r) => r.id === pair) ?? null) : null;
  const disabled = !!offline || !!saving || unsure;
  const change = (c: PermsChange) => void save(c, label);

  const banner = (kind: string, text: React.ReactNode, bad = false, mist = false) => (
    <div className={`oz-banner ${bad ? 'bad' : ''}`} data-testid={`perms-${kind}`} role="status">
      {mist && <LineIcon name="mist" size={14} />}
      <span>{text}</span>
    </div>
  );

  return (
    <main
      className="mx-auto flex min-h-dvh max-w-md flex-col px-3 pb-6"
      data-testid="permissions-page"
      data-root={root}
      data-saving={saving ? '' : undefined}
    >
      <header className="oz-head oz-head2" data-testid="settings-head">
        <h1 className="oz-slug min-w-0 flex-1 truncate text-[13px]" data-testid="settings-title">
          <IncognitoMark root={root} label={label} />
          permissions
          <span className="text-[var(--oz-dim)]">
            {' '}
            · <span className="uppercase">{label}</span>
            {pair && <> · {row?.label ?? pair}</>}
          </span>
        </h1>
      </header>

      {offline &&
        banner(
          'off',
          answer?.kind === 'off'
            ? `${label} is off — its rules were never read here.`
            : `${label} is off${offline.seen ? ` · last seen ${seenAgo(offline.seen)}` : ''} · read-only`
        )}
      {unsure &&
        !offline &&
        banner('unsure', `No answer from ${label} — what is shown may be out of date.`, true)}
      {p?.state === 'unreadable' &&
        banner(
          'unreadable',
          `${label} cannot read its rules file, so it is closed to other roots. Setting a rule here writes a new one.`,
          true
        )}
      {p?.incognito &&
        banner(
          'incognito',
          `Incognito: other roots get nothing on ${label}, whatever is set here. These rules come back when it is off.`,
          false,
          true
        )}
      {/* the same line the header says it in (IncognitoMark), here where the tap was */}
      {error && (
        <button
          type="button"
          className="oz-banner bad text-left"
          data-testid="perms-error"
          onClick={dismiss}
        >
          {error}
        </button>
      )}

      {!answer && <p className="pt-6 text-center text-xs text-[var(--oz-dim)]">…</p>}
      {answer?.kind === 'unsupported' &&
        banner('unsupported', `${label} needs an update for this.`)}
      {answer?.kind === 'error' &&
        banner('no-answer', `No answer about ${label}’s rules: ${answer.why}. Trying again.`, true)}

      {p && !pair && (
        <>
          <RuleBlock
            title="every other root"
            rule={p.every}
            who="another root"
            root={label}
            off={disabled}
            note="own = only what that root made here"
            onChange={(every) => change({ every })}
          />
          <Phone p={p} label={label} off={disabled} onChange={change} />
          {p.roots.length > 0 && (
            <section className={`oz-blk ${offline ? 'oz-gone' : ''}`} data-testid="pairs-block">
              <h2>one by one</h2>
              <div>
                {p.roots.map((r) => (
                  <Link
                    key={r.id}
                    href={`/roots/${slug}/permissions/${encodeURIComponent(r.id)}`}
                    className="oz-perm-row"
                    data-testid="pair-row"
                    data-pair={r.id}
                  >
                    <span className="t">{r.label}</span>
                    {r.home && <span className="oz-subs">home</span>}
                    {r.set && <span className="oz-subs set">set here</span>}
                    <span className="e">{pairWord(r)}</span>
                  </Link>
                ))}
              </div>
            </section>
          )}
        </>
      )}

      {p && pair && !row && banner('no-pair', `${label} knows no root “${pair}”.`)}
      {p && row && (
        <>
          <RuleBlock
            title={`what ${row.label} may do on ${label}`}
            rule={row}
            changed={row.changed}
            who={row.label}
            root={label}
            dflt={
              row.home
                ? { cells: HOME_DEFAULT, of: row.label }
                : { cells: p.every.cells, of: 'every other root' }
            }
            off={disabled}
            note={row.set ? '● = set here' : undefined}
            onChange={(c) => change({ roots: { [row.id]: c } })}
          />
          <button
            type="button"
            className="oz-k bar h-11 w-full justify-start px-3"
            data-testid="pair-default"
            disabled={disabled || !row.set}
            onClick={() => change({ roots: { [row.id]: null } })}
          >
            back to {label}’s default
          </button>
        </>
      )}
    </main>
  );
}

/** the owner's own phone: everything, except deleting artifacts until it is turned on */
function Phone({
  p,
  label,
  off,
  onChange,
}: {
  p: Permissions;
  label: string;
  off: boolean;
  onChange: (c: PermsChange) => void;
}) {
  const [open, setOpen] = useState(false);
  const on = p.phone.delete_artifacts;
  return (
    <section className={`oz-blk ${off ? 'oz-gone' : ''}`} data-testid="phone-block">
      <h2>your phone</h2>
      <div>
        <button
          type="button"
          className="oz-perm-row"
          data-testid="phone-row"
          aria-expanded={open && !off}
          disabled={off}
          onClick={() => setOpen((o) => !o)}
        >
          <span className="t">everything</span>
          <span className="e">
            delete artifacts: <b>{on ? 'on' : 'off'}</b> ›
          </span>
        </button>
      </div>
      {open && !off && (
        <div className="oz-cell-open" data-testid="phone-open">
          <h3>delete artifacts · your phone</h3>
          <div
            className="oz-chips oz-perm-chips"
            role="group"
            aria-label="delete artifacts from your phone"
          >
            <button
              type="button"
              aria-pressed={!on}
              data-testid="phone-delete-off"
              onClick={() => on && onChange({ phone: { delete_artifacts: false } })}
            >
              off
            </button>
            <button
              type="button"
              aria-pressed={on}
              className="warn"
              data-testid="phone-delete-on"
              onClick={() => !on && onChange({ phone: { delete_artifacts: true } })}
            >
              on
            </button>
          </div>
          <p className="note pt-2">
            {on
              ? `on: you can delete ${label}’s files from the app, for good.`
              : `off: nobody deletes ${label}’s files by accident, you included.`}
          </p>
        </div>
      )}
    </section>
  );
}

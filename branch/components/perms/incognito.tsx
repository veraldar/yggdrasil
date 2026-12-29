'use client';

/** Incognito, the tree in the mist: one tap closes a root to every other root, one tap opens it
 *  again (lib/permissions.ts).
 *    IncognitoKey   the key of the ⋮ bar, on every root; filled while on
 *    IncognitoMark  beside the root's name on its pages while on (a tap turns it off), and where
 *                   a save that did not happen is said
 *    MistSign       the same mark where it only says so (a root's tile): not a key
 *  The key shows only what the root itself said: while a save is on its way it has not changed, and
 *  after one that failed it says what is true now, or that it cannot tell. */
import { createPortal } from 'react-dom';
import { LineIcon } from '@/components/line-icon';
import type { PermsAnswer } from '@/lib/permissions';
import { type PermsState, useMarkRoot, usePermissions } from '@/lib/permissions-client';

export type IncognitoState =
  'wait' | 'on' | 'off' | 'saving' | 'unsure' | 'root-off' | 'old' | 'unreadable' | 'no-answer';

const isOn = (a: PermsAnswer | null) => a?.kind === 'ok' && a.p.incognito;

export function incognitoState(s: PermsState): IncognitoState {
  const a = s.answer;
  if (s.saving) return 'saving';
  if (s.unsure) return 'unsure';
  if (!a) return 'wait';
  if (a.kind === 'unsupported') return 'old';
  if (a.kind === 'off') return 'root-off';
  if (a.kind === 'error') return 'no-answer';
  if (a.off) return 'root-off';
  if (a.p.state === 'unreadable') return 'unreadable';
  return a.p.incognito ? 'on' : 'off';
}

/** why the key cannot switch now */
const WHY: Partial<Record<IncognitoState, (root: string) => string>> = {
  old: (r) => `${r} needs an update for this.`,
  'root-off': (r) => `${r} is off — nothing can be changed there.`,
  unreadable: (r) =>
    `${r} cannot read its rules: it is closed to other roots. Set them again in its permissions.`,
};

function useIncognito(root: string, label: string) {
  const perms = usePermissions(root);
  const state = incognitoState(perms);
  const on = isOn(perms.answer);
  const tap = () => {
    if (state === 'saving') return;
    if (state === 'on' || state === 'off') return void perms.save({ incognito: !on }, label);
    const why = WHY[state];
    if (why) perms.say(why(label));
    else void perms.reload();
  };
  return { ...perms, state, on, tap };
}

export function IncognitoKey({ root, label }: { root: string; label: string }) {
  const { state, on, tap } = useIncognito(root, label);
  const grey = state === 'old' || state === 'root-off' || state === 'no-answer' || state === 'wait';
  return (
    <button
      type="button"
      aria-label="incognito"
      aria-pressed={state === 'unsure' ? 'mixed' : on}
      aria-busy={state === 'saving' || undefined}
      data-testid="incognito-key"
      data-state={state}
      className={`oz-k sm oz-inc ${on && state !== 'unsure' ? 'lit' : ''} ${grey ? 'oz-gone' : ''}`}
      onClick={tap}
    >
      <LineIcon name="mist" size={15} />
    </button>
  );
}

export function IncognitoMark({ root, label }: { root: string; label: string }) {
  const { state, on, tap, error, dismiss, unsureIncognito } = useIncognito(root, label);
  const unsure = state === 'unsure';
  return (
    <>
      {(on || (unsure && unsureIncognito)) && (
        <button
          type="button"
          aria-label={
            unsure
              ? `not sure whether ${label} is incognito — read it again`
              : `${label} is incognito — turn it off`
          }
          aria-pressed={unsure ? 'mixed' : undefined}
          aria-busy={state === 'saving' || undefined}
          data-testid="incognito-mark"
          data-state={state}
          className={`oz-k sm oz-inc oz-inc-mark ${unsure ? '' : 'lit'}`}
          onClick={tap}
        >
          <LineIcon name="mist" size={15} />
        </button>
      )}
      {error && typeof document !== 'undefined'
        ? createPortal(
            <button
              type="button"
              role="alert"
              data-testid="perms-note"
              className="oz-perms-note"
              onClick={dismiss}
            >
              {error}
            </button>,
            document.body
          )
        : null}
    </>
  );
}

/** the mark for a page that knows only its session's root: '' = a session of home, null = not known yet */
export function SessionRootMark({ root }: { root: string | null }) {
  const { id, label } = useMarkRoot(root);
  return id ? <IncognitoMark root={id} label={label} /> : null;
}

/** the sign alone, with no tap of its own (a root's tile sits inside a button) */
export function MistSign() {
  return (
    <span className="oz-mist-sign" data-testid="incognito-sign" role="img" aria-label="incognito">
      <LineIcon name="mist" size={13} />
    </span>
  );
}

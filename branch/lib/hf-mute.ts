/** The mute key of hands-free (owner 12-25): muted = the phone's mic is really off while hands-free stays
 *  on. It outlives a refresh, a reconnect and a jump to another session; only his tap on the key, or leaving
 *  hands-free, ends it. Kept beside `oz-mode`, in the same browser storage. No imports: `node --test`. */
export const MUTE_KEY = 'oz-mic-muted';

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const local = (): Store | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null; // private mode: the mute lives as long as the page
  }
};

export function savedMute(store: Store | null = local()): boolean {
  try {
    return store?.getItem(MUTE_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveMute(on: boolean, store: Store | null = local()): void {
  try {
    if (on) store?.setItem(MUTE_KEY, '1');
    else store?.removeItem(MUTE_KEY);
  } catch {
    /* private mode */
  }
}

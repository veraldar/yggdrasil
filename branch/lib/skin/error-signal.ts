/** The error signal the state rule reads. The page's error flag is its banner: it stays up until the owner dismisses it, through the
 *  next run. The rule (contract §3.2) wants it as "the failed turn": held until the next run STARTS, and a run that ends without an
 *  error of its own is `done`. So the flag a run starts under belongs to the run before: it is not an error of this one. Only an
 *  error that is NEW since the run started (another key) is read as this run's failure. `key` identifies the page's error (the pair
 *  of its message and its detail); one banner is one key. */
export function errorSignal() {
  let prevBusy = false;
  let stale = '';
  return (busy: boolean, error: boolean, key: string): boolean => {
    if (busy && !prevBusy) stale = error ? key : ''; // a run starts: the error on screen is the one of the run before
    prevBusy = busy;
    if (!error) stale = '';
    return error && key !== stale;
  };
}

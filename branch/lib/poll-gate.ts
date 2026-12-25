/** One messages fetch at a time. A tick that finds one out is dropped; an ask that matters (the run
 *  ended, a send, load more) is followed by exactly one more fetch when the one out ends, however
 *  it ended. `session.idle` lands right behind the `step` ask of the same run end: dropped, it left a
 *  finished reply to wait for the next 2.5 s tick.
 *
 *  Never while the page is hidden (frozen tabs fail their fetches in a burst on resume), never for a
 *  session that is no longer on screen. */
export type PollRun = (limit?: number) => Promise<void>;
export type PollAsk = {
  /** not the timer: must be answered by a fetch that starts after this call */
  follow?: boolean;
  /** load more's window */
  limit?: number;
};

type Owed = { key: string; run: PollRun; limit?: number; done: Promise<void>; settle: () => void };

export function pollGate(page: {
  hidden: () => boolean;
  /** the session on screen now; '' once the page is left */
  current: () => string;
}) {
  let out = false;
  let owed: Owed | null = null;

  const drop = () => {
    owed?.settle();
    owed = null;
  };

  async function start(run: PollRun, limit?: number) {
    out = true;
    try {
      await run(limit);
    } finally {
      out = false;
      follow();
    }
  }

  function follow() {
    const next = owed;
    if (!next) return;
    if (page.hidden() || page.current() !== next.key) return drop();
    owed = null;
    void start(next.run, next.limit)
      .catch(() => {})
      .finally(next.settle);
  }

  return {
    /** resolves once the fetch that answers this ask is done (at once when it is not answered) */
    ask(key: string, run: PollRun, { follow: must, limit }: PollAsk = {}): Promise<void> {
      if (!key || page.hidden()) return Promise.resolve();
      if (!out) return start(run, limit);
      if (!must) return Promise.resolve();
      if (!owed) {
        let settle = () => {};
        const done = new Promise<void>((resolve) => (settle = resolve));
        owed = { key, run, limit, done, settle };
      } else {
        // the newest ask wins; one without a window keeps the window already asked for
        owed.limit = limit ?? (owed.key === key ? owed.limit : undefined);
        owed.key = key;
        owed.run = run;
      }
      return owed.done;
    },
    /** the page went hidden: nothing is owed to the resume */
    drop,
  };
}

/** A lead's kept to-do list (the brain's lead tools, root/src/lead_tools.rs). The session record carries how far it
 *  is (`todo: {done, total, now}`) only while the brain has those tools on and the list is not empty; the items are
 *  `GET /session/:id/todo`. A brain without the field shows nothing of this, whatever that route answers (the brain's
 *  own engine keeps a list of its own there). */

export type TodoCount = { done: number; total: number };

export type TodoItem = {
  id: string;
  text: string;
  status: 'done' | 'work' | 'open';
  /** who does it. `id`: a session to open, named by what it is called now; `gone`: that session was deleted */
  who?: { title: string; id?: string; gone?: true };
  waits?: string;
};

const word = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const count = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

/** the record's `todo` field → the row's "2 of 5"; null = no list (or a brain without the field) */
export function todoCount(v: unknown): TodoCount | null {
  const t = v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  return t && count(t.done) && count(t.total) && t.total > 0
    ? { done: Math.min(t.done, t.total), total: t.total }
    : null;
}

const STATUS: Record<string, TodoItem['status']> = {
  completed: 'done',
  in_progress: 'work',
  pending: 'open',
};

/** The brain's items as the page shows them, in the lead's order, cancelled ones left out (the count leaves them out
 *  too). `titles`: every session the brain has, id → what it is called now. `unseen`: sessions this device may not
 *  know of — an item of theirs names nobody. */
export function todoItems(
  list: unknown,
  titles: ReadonlyMap<string, string>,
  unseen?: ReadonlySet<string>
): TodoItem[] {
  if (!Array.isArray(list)) return [];
  const out: TodoItem[] = [];
  list.forEach((raw, i) => {
    const t = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
    const text = word(t?.content);
    const status = STATUS[word(t?.status)];
    if (!t || !text || !status) return;
    const item: TodoItem = { id: word(t.id) || String(i + 1), text, status };
    const s =
      t.session && typeof t.session === 'object' ? (t.session as Record<string, unknown>) : null;
    const id = word(s?.id);
    // the title written in the list is the one of that day: by id, the current one
    if (id && !unseen?.has(id)) {
      const now = titles.get(id);
      const title = now || word(s?.title) || id;
      item.who = titles.has(id) ? { title, id } : { title, gone: true };
    } else if (!id && word(s?.title)) {
      item.who = { title: word(s?.title) };
    }
    const waits = word(t.waiting_on);
    // what a finished item waited for is history
    if (waits && status !== 'done') item.waits = waits;
    out.push(item);
  });
  return out;
}

/** the count of the items shown, and what the folded line says is being done */
export function todoHead(items: readonly TodoItem[]): TodoCount & { now: string } {
  const now = items.find((t) => t.status === 'work') ?? items.find((t) => t.status === 'open');
  return {
    done: items.filter((t) => t.status === 'done').length,
    total: items.length,
    now: now?.text ?? '',
  };
}

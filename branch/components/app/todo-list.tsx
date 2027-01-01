'use client';

/** A lead's kept to-do list above its chat: one line until tapped, then the whole of it, which scrolls inside
 *  itself. One list that changes in place (lib/todo.ts). */
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { slugify } from '@/lib/slug';
import { type TodoItem, todoCount, todoHead } from '@/lib/todo';

/** while a list is on the screen: for what no event said (a dead run-events stream) */
const REREAD_MS = 10_000;

/** The list of session `sid`. Asked for only when the brain's row says there is one (`summary`), or after a
 *  run-events `todo` line (`ping`): a session without one costs nothing. `beat` changes when the chat moved. */
export function useTodo(slug: string, sid: string | undefined, summary: unknown, beat: string) {
  const [got, setGot] = useState<{ sid: string; json: string; items: TodoItem[] } | null>(null);
  const [pings, setPings] = useState(0);
  const ping = useCallback(() => setPings((n) => n + 1), []);
  const items = got && got.sid === sid ? got.items : NONE;
  const said = todoCount(summary) ? JSON.stringify(summary) : '';
  const shown = items.length > 0;
  useEffect(() => {
    if (!slug || !sid || !(said || shown || pings)) return;
    let live = true;
    let asked = 0;
    const read = () => {
      const n = ++asked;
      fetch(`/api/session/${slug}/todo`, {
        cache: 'no-store',
        headers: { 'X-Session-Pin': sid },
        signal: AbortSignal.timeout(10_000),
      })
        .then((r) => (r.ok ? (r.json() as Promise<{ items?: TodoItem[] }>) : null))
        .then((d) => {
          // an answer overtaken by a later question is an old list
          if (!live || n !== asked || !Array.isArray(d?.items)) return;
          const items = d.items;
          const json = JSON.stringify(items);
          setGot((was) =>
            was && was.sid === sid && was.json === json ? was : { sid, json, items }
          );
        })
        .catch(() => {}); // offline: the list stays as it was
    };
    read();
    const again = () => {
      if (!document.hidden) read();
    };
    const t = shown || said ? setInterval(again, REREAD_MS) : null;
    document.addEventListener('visibilitychange', again);
    return () => {
      live = false;
      if (t) clearInterval(t);
      document.removeEventListener('visibilitychange', again);
    };
  }, [slug, sid, said, shown, pings, beat]);
  return { items, ping };
}

/** "2 of 5" on a session's row; nothing without a list */
export function TodoCountTag({ todo }: { todo?: unknown }) {
  const t = todoCount(todo);
  return t ? (
    <span
      className="oz-todo-n"
      data-testid="todo-count"
      aria-label={`to do: ${t.done} of ${t.total} done`}
    >
      {t.done} of {t.total}
    </span>
  ) : null;
}

const NONE: TodoItem[] = [];
const MARK = { done: '✓', work: '●', open: '○' } as const;
const SAY = { done: 'done', work: 'in work', open: 'open' } as const;

function Who({ who }: { who: NonNullable<TodoItem['who']> }) {
  if (who.id)
    return (
      <Link
        className="oz-todo-who"
        href={`/session/${slugify(who.title) || who.id}?id=${encodeURIComponent(who.id)}`}
        title={who.title}
        aria-label={`${who.role}, open ${who.title}`}
        data-testid="todo-who"
      >
        <span>{who.role}</span>
        <i aria-hidden="true">›</i>
      </Link>
    );
  if (who.gone)
    return <span data-testid="todo-gone">{who.role ? `${who.role} · gone` : 'gone'}</span>;
  return <span data-testid="todo-name">{who.role || who.title}</span>;
}

export function TodoList({
  items,
  open,
  onToggle,
}: {
  items: TodoItem[];
  open: boolean;
  onToggle: () => void;
}) {
  if (!items.length) return null;
  const head = todoHead(items);
  return (
    <section className="oz-box oz-todo" data-testid="todo">
      <button
        type="button"
        className="oz-todo-key"
        aria-expanded={open}
        onClick={onToggle}
        data-testid="todo-key"
      >
        <span className="n">
          to do · {head.done} of {head.total}
        </span>
        <span className="now">{open ? '' : head.now}</span>
        <span className="tw">{open ? 'hide' : 'show'}</span>
      </button>
      {open && (
        <ol data-testid="todo-items">
          {items.map((t) => (
            <li key={t.id} data-status={t.status} data-testid="todo-item">
              <span className="m" role="img" aria-label={SAY[t.status]}>
                {MARK[t.status]}
              </span>
              <div className="b">
                <div className="c">{t.text}</div>
                {(t.who || t.waits) && (
                  <div className="s">
                    {t.who && <Who who={t.who} />}
                    {t.waits && <span data-testid="todo-waits">waits for {t.waits}</span>}
                  </div>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

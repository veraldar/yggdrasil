'use client';

/** The system prompt every role reads first — stored once in the home brain, edited once, on the
 *  home root's roles page (it moved here from the old /agents page; settings v2 kept it). */
import { useEffect, useState } from 'react';

export function SharedPrompt() {
  const [got, setGot] = useState<{ prompt: string; default: string; custom: boolean } | null>(null);
  const [text, setText] = useState('');
  const [note, setNote] = useState('');
  useEffect(() => {
    fetch('/api/shared-prompt', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d) return;
        setGot(d);
        setText(d.prompt);
      })
      .catch(() => {});
  }, []);
  const save = async (prompt: string) => {
    const r = await fetch('/api/shared-prompt', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) return setNote(d.error || `save failed (${r.status})`);
    setGot(d);
    setText(d.prompt);
    setNote(
      prompt.trim() ? 'saved — every role reads it from its next turn' : 'back to the default'
    );
  };
  if (!got) return null;
  return (
    <section className="oz-blk" data-testid="shared-prompt-block">
      <h2>shared by all roles</h2>
      <div>
        <textarea
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setNote('');
          }}
          aria-label="shared prompt"
          rows={8}
          className="oz-field h-auto py-2 text-[12px] leading-relaxed"
        />
      </div>
      <div className="oz-chips pt-0">
        <button
          type="button"
          data-testid="shared-prompt-save"
          disabled={text === got.prompt}
          onClick={() => void save(text)}
        >
          save
        </button>
        {got.custom && (
          <button type="button" onClick={() => void save('')}>
            reset to default
          </button>
        )}
      </div>
      {note && <p className="note">{note}</p>}
    </section>
  );
}

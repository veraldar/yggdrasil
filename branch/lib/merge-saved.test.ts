import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeSaved } from '../lib/agents';

type D = { model: string | null; tools: Record<string, boolean>; prompt: string };

const mk = (): D => ({ model: 'glm-5.3', tools: { bash: false, write: false }, prompt: 'hi' });

test('only wrote fields move', () => {
  const cur = mk();
  const out = mergeSaved(cur, { model: 'other', tools: { bash: true }, prompt: 'CHANGED' }, [
    'tools',
  ]);
  assert.equal(out.model, 'glm-5.3'); // not written -> cur keeps
  assert.deepEqual(out.tools, { bash: true });
  assert.equal(out.prompt, 'hi'); // not written -> cur keeps
});

test('a field edited after the save keeps the cur value', () => {
  const cur = mk();
  cur.tools = { bash: true, write: false }; // user ticked bash while the save flew
  const base = mk(); // the draft the save was made from (bash still false)
  const out = mergeSaved(cur, { ...mk(), tools: { bash: false } }, ['tools'], base);
  assert.deepEqual(out.tools, { bash: true, write: false }); // user's edit survives the answer
});

test('wrote field missing from fresh is skipped', () => {
  const cur = mk();
  const out = mergeSaved(cur, { model: 'x', tools: { bash: true }, prompt: 'hi' }, [
    'tools',
    'steps' as keyof D & string,
  ]);
  assert.deepEqual(out.tools, { bash: true }); // present -> moved
  assert.equal((out as unknown as Record<string, unknown>).steps, undefined); // missing -> skipped
  assert.equal(out.model, 'glm-5.3'); // not in wrote -> untouched
});

test('wrote=[] changes nothing', () => {
  const cur = mk();
  const out = mergeSaved(cur, { model: 'x', tools: { bash: true }, prompt: 'CHANGED' }, []);
  assert.deepEqual(out, mk());
});

test('fresh values win for wrote fields (no base given)', () => {
  const cur = mk();
  const out = mergeSaved(cur, { model: 'other', tools: { bash: true }, prompt: 'hi' }, [
    'model',
    'tools',
  ]);
  assert.equal(out.model, 'other');
  assert.deepEqual(out.tools, { bash: true });
});

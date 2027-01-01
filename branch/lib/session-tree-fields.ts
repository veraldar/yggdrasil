import { engineOf } from '@/lib/agents';
import type { Runs } from '@/lib/card';
import { todoCount } from '@/lib/todo';

/** root-coord tree fields off a brain session info — absent on opencode */
export function treeFields(s: {
  agent?: unknown;
  engine?: unknown;
  card?: unknown;
  archived?: unknown;
  harness?: unknown;
  runs?: unknown;
  todo?: unknown;
}) {
  const h =
    s.harness && typeof s.harness === 'object' ? (s.harness as Record<string, unknown>) : null;
  // what effectively runs it, as the brain says (12-01): a proxy of another root's MAIN is its
  // coordinator, never this root's stand-in role or engine; after a fallback, who served
  const runs = s.runs && typeof s.runs === 'object' ? (s.runs as Runs) : null;
  return {
    // the role (the badge); the brain keeps the field name `agent`
    agent: runs?.role || s.agent || null,
    // what runs it (the grey word): root · claude · antigravity · copilot · opencode · codex
    engine: runs ? runs.engine || null : engineOf(s),
    runs,
    // the owner's own terminal conversation continued here: its kind (badge [TRM]), else null
    harness: h && h.attached === true && typeof h.kind === 'string' ? h.kind : null,
    card: s.card && typeof s.card === 'object' ? s.card : null,
    archived: s.archived === true,
    // how far a lead's kept to-do list is; absent without one (and on a brain without the lead tools)
    todo: todoCount(s.todo) ?? undefined,
  };
}

// The run state the messages route reports (X-Run-State) while a prompt waits behind a long turn.
// Run: node --test lib/run-step.test.mjs
// 12-02 19:59:42 CET: a lead's turn on claude (started 18:52) still ran; MAIN's prompt (19:53)
// stacked on top. The route skipped the 67-minute-old un-completed step as "debris" (10-min TTL),
// reported the stacked prompt (`|0|user`), and the owner's open page aborted the live turn
// ("wedge … after 378s (auto-abort)"). While the brain says it runs the session, the step counts.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === './pending-ttl')
      return next(new URL('./pending-ttl.ts', import.meta.url).href, ctx);
    return next(spec, ctx);
  },
});

const NOW = Date.parse('2026-12-02T18:59:42Z');
const min = 60_000;
const user = (id, ago) => ({ info: { id, role: 'user', time: { created: NOW - ago } } });
const step = (id, ago, completedAgo) => ({
  info: {
    id,
    role: 'assistant',
    time: {
      created: NOW - ago,
      ...(completedAgo !== undefined && { completed: NOW - completedAgo }),
    },
  },
});
const state = (m) => `${m.info.id}|${m.info.time.completed || 0}|${m.info.role}`;

test('12-02: a prompt stacked on a 67-minute turn the brain still runs reads as that turn, not as a dead queue', async () => {
  const { runStepMessage } = await import('./run-step.ts');
  const msgs = [user('brief', 67 * min), step('turn1', 67 * min), user('main-now', 6 * min)];
  assert.equal(state(runStepMessage(msgs, true, NOW)), 'turn1|0|assistant');
});

test('the same transcript with the brain NOT running it: the old step is debris, the prompt is last', async () => {
  const { runStepMessage } = await import('./run-step.ts');
  const msgs = [user('brief', 67 * min), step('turn1', 67 * min), user('main-now', 6 * min)];
  assert.equal(state(runStepMessage(msgs, false, NOW)), 'main-now|0|user');
});

test('unchanged: a fresh un-completed step counts without the brain saying so (opencode, voice turns)', async () => {
  const { runStepMessage } = await import('./run-step.ts');
  const msgs = [user('a', 2 * min), step('s', 1 * min), user('b', 0.5 * min)];
  assert.equal(state(runStepMessage(msgs, false, NOW)), 's|0|assistant');
});

test('unchanged: a completed last reply leaves the newest message as the state, busy or not', async () => {
  const { runStepMessage } = await import('./run-step.ts');
  const msgs = [user('a', 70 * min), step('done', 69 * min, 68 * min), user('b', 1 * min)];
  assert.equal(state(runStepMessage(msgs, true, NOW)), 'b|0|user');
  assert.equal(state(runStepMessage(msgs, false, NOW)), 'b|0|user');
  const ended = [user('a', 3 * min), step('done', 2 * min, 1 * min)];
  assert.equal(state(runStepMessage(ended, true, NOW)), `done|${NOW - min}|assistant`);
});

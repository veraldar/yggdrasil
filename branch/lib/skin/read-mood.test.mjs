// A reply that arrives as text (nobody asked to hear it) shows its feelings on a live figure while it is read.
// Run: node --test lib/skin/read-mood.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@/lib/')) return next(new URL(`../${spec.slice(6)}.ts`, import.meta.url).href, ctx);
    if (ctx.parentURL?.includes('/lib/') && /^\.\.?\//.test(spec) && !/\.[a-z]+$/.test(spec)) return next(`${spec}.ts`, ctx);
    return next(spec, ctx);
  },
});
const { ReadMood, readingPlan } = await import('./read-mood.ts');

const RAW = 'The build is green again. It took three tries to get there, though.\n\n<feel>\nproud\n"It took three tries": tired\n</feel>';
const said = (id, raw = RAW, done = true) => ({ id, raw, done });

/** a clock the test moves, and what the figure was told */
function rig() {
  let now = 0;
  let q = [];
  const told = [];
  const clock = { set: (fn, ms) => { const t = { fn, at: now + ms }; q.push(t); return t; }, clear: (t) => { q = q.filter((x) => x !== t); } };
  const m = new ReadMood({ fire: (f) => told.push(f.face ?? f.emo), end: () => told.push('end') }, clock);
  const wait = (ms) => {
    const end = now + ms;
    for (;;) {
      const t = q.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!t) break;
      now = t.at;
      q = q.filter((x) => x !== t);
      t.fn();
    }
    now = end;
  };
  const see = (reply, o = {}) => m.see({ reply, busy: false, voice: false, ...o });
  return { see, wait, told };
}

test('the plan: the model\'s own words, in order, each face long enough to be seen and none for ever', () => {
  const p = readingPlan(RAW);
  assert.deepEqual(p.faces.map((f) => f.face), ['proud', 'tired']);
  assert.equal(p.faces[0].atMs, 0);
  assert.ok(p.faces[1].atMs >= 2200 && p.faces[1].atMs <= 6000);
  const long = readingPlan(`${'word '.repeat(900)}\n<feel>\nhappy\n</feel>`);
  assert.equal(long.endMs, 6000);
  const many = readingPlan(Array.from({ length: 30 }, (_, i) => `[mood:${i % 2 ? 'happy' : 'curious'}] ${'word '.repeat(12)}`).join(''));
  assert.equal(many.endMs, 20000);
  assert.deepEqual(readingPlan('No feeling in this one.'), { faces: [], endMs: 0 });
});

test('a typed turn: its answer is felt once, then the face is let go', () => {
  const r = rig();
  r.see(said('old'));
  r.see(said('old'), { busy: true });
  r.see(said('new', 'The build is', false), { busy: true });
  r.see(said('new'), { busy: true }); // the last words are in, the run is not closed yet
  assert.deepEqual(r.told, []);
  r.see(said('new'));
  r.wait(0);
  assert.deepEqual(r.told, ['proud']);
  r.wait(30000);
  assert.deepEqual(r.told, ['proud', 'tired', 'end']);
  r.see(said('new'));
  r.wait(30000);
  assert.equal(r.told.length, 3);
});

test('the page may close the run before it shows the answer', () => {
  const r = rig();
  r.see(said('old'));
  r.see(said('old'), { busy: true });
  r.see(said('old'));
  r.see(said('new'));
  r.wait(0);
  assert.deepEqual(r.told, ['proud']);
});

test('opening a page plays nothing: neither the reply already there nor another one with no run', () => {
  const r = rig();
  r.see(null);
  r.see(said('there'));
  r.see(said('older'));
  r.wait(30000);
  assert.deepEqual(r.told, []);
});

test('the voice and a new run take the face at once', () => {
  for (const o of [{ voice: true }, { busy: true }]) {
    const r = rig();
    r.see(said('old'));
    r.see(said('old'), { busy: true });
    r.see(said('new'));
    r.wait(100);
    r.see(said('new'), o);
    r.wait(30000);
    assert.deepEqual(r.told, ['proud', 'end']);
  }
  // hands-free: the voice will say it, so it is not read first
  const r = rig();
  r.see(said('old'));
  r.see(said('old'), { busy: true, voice: true });
  r.see(said('new'), { voice: true });
  r.see(said('new'));
  r.wait(30000);
  assert.deepEqual(r.told, []);
});

test('wired: MAIN\'s page hands its last reply to the feed, and the feed reads it for a live figure', () => {
  const at = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
  assert.match(at('../../app/session/[slug]/page.tsx'), /<SkinFeed[\s\S]{0,700}reply: lastAssistant\?\.id/);
  assert.match(at('../../components/skin/skin-stage.tsx'), /useReadMood\(worn\.manifest\.kind === 'live', page\)/);
});

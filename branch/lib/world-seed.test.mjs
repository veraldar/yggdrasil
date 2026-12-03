// The pre-paint (owner 12-03 10:01: main-omarchy-lab painted home's world, then swapped to lab's) —
// the inline script a computer's page carries, run here against a small page: <html data-theme>
// as next-themes' own script left it, the theme-color meta, a MutationObserver, localStorage.
// Run: node --test lib/world-seed.test.mjs
import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import vm from 'node:vm';

const { WORLD_IDS, chosenWorld, prePaintScript, worldInTree } = await import('./world-seed.ts');

// each world's --oz-bg, as tokens.css paints it (any distinct value will do)
const BG = Object.fromEntries(WORLD_IDS.map((w, i) => [w, `#00000${i}`]));

/** a page as the parser has it when the pre-paint runs: next-themes' script already set the
 *  app's world; `app` null = it set none */
function page({ path = '/roots/lab', app = 'utopia', storage = {} } = {}) {
  const attrs = new Map(app ? [['data-theme', app]] : []);
  const observers = new Set();
  const html = {
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    setAttribute(k, v) {
      attrs.set(k, String(v));
      for (const o of observers) o.record(k);
    },
    removeAttribute(k) {
      attrs.delete(k);
      for (const o of observers) o.record(k);
    },
  };
  const meta = { content: '#080810', setAttribute: (_k, v) => (meta.content = v) };
  class MutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.queue = [];
    }
    observe() {
      observers.add(this);
    }
    disconnect() {
      observers.delete(this);
      this.queue = [];
    }
    record(attributeName) {
      if (this.queue.push({ attributeName }) > 1) return;
      queueMicrotask(() => {
        const recs = this.queue;
        this.queue = [];
        if (recs.length && observers.has(this)) this.cb(recs, this);
      });
    }
  }
  const store = new Map(Object.entries(storage));
  const win = {
    document: {
      documentElement: html,
      querySelector: (q) => (q === 'meta[name="theme-color"]' ? meta : null),
    },
    location: { pathname: path },
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null) },
    getComputedStyle: (el) => ({
      getPropertyValue: (p) =>
        p === '--oz-bg' ? BG[el.getAttribute('data-theme') || 'aether'] : '',
    }),
    MutationObserver,
    setTimeout: (...a) => setTimeout(...a),
    clearTimeout: (t) => clearTimeout(t),
  };
  win.window = win;
  vm.createContext(win);
  return {
    run: (seed, only) => vm.runInContext(prePaintScript(seed, only), win),
    theme: () => html.getAttribute('data-theme'),
    html,
    meta,
    win,
    observers,
  };
}

const tick = () => new Promise((ok) => setImmediate(ok));

test('the world the server named is on <html> before the first paint — theme-color too', () => {
  const p = page();
  p.run({ root: 'lab', world: 'terminus' });
  assert.equal(p.theme(), 'terminus');
  assert.equal(p.meta.content, BG.terminus);
  assert.equal(p.win.__ozPrePaint.w, 'terminus');
  assert.equal(p.win.__ozPrePaint.a, 'utopia'); // the app's world, kept aside — never written
});

test('next-themes re-applying the app world on hydration does not undo it; the app world is remembered', async () => {
  const p = page();
  p.run({ root: 'lab', world: 'terminus' });
  p.html.setAttribute('data-theme', 'drift'); // the stored app world, as next-themes' mount effect writes it
  await tick();
  assert.equal(p.theme(), 'terminus');
  assert.equal(p.meta.content, BG.terminus);
  const g = p.win.__ozPrePaint;
  assert.equal(g.a, 'drift');
  // the page takes the guard over (lib/worlds.ts useScopedTheme): it gives back the app world
  assert.equal(g.stop(), 'drift');
  p.html.setAttribute('data-theme', 'drift');
  await tick();
  assert.equal(p.theme(), 'drift'); // no guard any more
});

test('a guard no page takes over lets go 2 s after hydration: the app world comes back', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const p = page();
    p.run({ root: 'lab', world: 'terminus' });
    p.html.setAttribute('data-theme', 'utopia');
    await tick();
    assert.equal(p.theme(), 'terminus');
    mock.timers.tick(1999);
    assert.equal(p.theme(), 'terminus');
    mock.timers.tick(1);
    assert.equal(p.theme(), 'utopia');
    assert.equal(p.meta.content, BG.utopia);
    assert.equal(p.win.__ozPrePaint, undefined);
    assert.equal(p.observers.size, 0);
  } finally {
    mock.timers.reset();
  }
});

test('a page taken over in time keeps its world past 2 s', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const p = page();
    p.run({ root: 'lab', world: 'terminus' });
    p.html.setAttribute('data-theme', 'utopia');
    await tick();
    const g = p.win.__ozPrePaint;
    delete p.win.__ozPrePaint;
    g.stop();
    mock.timers.tick(5000);
    assert.equal(p.theme(), 'terminus');
  } finally {
    mock.timers.reset();
  }
});

test('nothing picked, or home: the page keeps the app world and no guard runs', () => {
  for (const seed of [
    { root: 'lab', world: null }, // lab, never picked
    { root: null, world: null, slug: 'build-x' }, // a session on home
    { root: null, world: null, slug: 'main' }, // MAIN
  ]) {
    const p = page({ storage: { 'oz-root-worlds': '{"lab":"terminus"}' } });
    p.run(seed);
    assert.equal(p.theme(), 'utopia', JSON.stringify(seed));
    assert.equal(p.meta.content, '#080810');
    assert.equal(p.win.__ozPrePaint, undefined);
  }
});

test('the server wins over this phone’s cache: a world un-picked since stays off', () => {
  const p = page({ storage: { 'oz-root-worlds': '{"lab":"terminus"}' } });
  p.run({ root: 'lab', world: null });
  assert.equal(p.theme(), 'utopia');
  const q = page({ storage: { 'oz-root-worlds': '{"lab":"terminus"}' } });
  q.run({ root: 'lab', world: 'drift' });
  assert.equal(q.theme(), 'drift');
});

test('the server could not say in time: this phone’s last word paints', () => {
  const storage = {
    'oz-root-worlds': '{"omarchy-lab":"terminus","debian-box":"control"}',
    'oz-session-roots': '{"main-omarchy-lab":"omarchy-lab"}',
  };
  const a = page({ storage });
  a.run({ root: 'debian-box' }); // a computer's page: its root is the URL, its world unknown
  assert.equal(a.theme(), 'control');
  const b = page({ path: '/session/main-omarchy-lab', storage });
  b.run({ slug: 'main-omarchy-lab' }); // a session: neither where it lives nor that world
  assert.equal(b.theme(), 'terminus');
  const c = page({ path: '/session/main-omarchy-lab', storage });
  c.run({ slug: 'main-omarchy-lab', root: 'omarchy-lab' }); // where it lives, not the world
  assert.equal(c.theme(), 'terminus');
  const d = page({ path: '/session/build-y', storage });
  d.run({ slug: 'build-y' }); // never seen: nothing to paint
  assert.equal(d.theme(), 'utopia');
  const e = page({ storage: { 'oz-root-worlds': '{broken' } });
  e.run({ root: 'lab' });
  assert.equal(e.theme(), 'utopia');
  const f = page({ storage: { 'oz-root-worlds': '{"lab":"neon"}' } }); // not a world
  f.run({ root: 'lab' });
  assert.equal(f.theme(), 'utopia');
});

test('the session layout paints the session view only — its settings page keeps the app world', () => {
  const only = '^/session/[^/]+/?$';
  const view = page({ path: '/session/main-omarchy-lab' });
  view.run({ slug: 'main-omarchy-lab', root: 'omarchy-lab', world: 'terminus' }, only);
  assert.equal(view.theme(), 'terminus');
  const settings = page({ path: '/session/main-omarchy-lab/settings' });
  settings.run({ slug: 'main-omarchy-lab', root: 'omarchy-lab', world: 'terminus' }, only);
  assert.equal(settings.theme(), 'utopia');
});

test('no app world set before it (next-themes found none): the world paints, and none is given back', () => {
  const p = page({ app: null });
  p.run({ root: 'lab', world: 'terminus' });
  assert.equal(p.theme(), 'terminus');
  assert.equal(p.win.__ozPrePaint.stop(), null);
});

test('what the URL brings in cannot close the script element', () => {
  const slug = '</script><script>alert(1)</script>\u2028';
  const s = prePaintScript({ slug, root: '</SCRIPT x>', world: null });
  assert.ok(!/<\//.test(s), s);
  assert.ok(!s.includes('\u2028'));
  new vm.Script(s); // still one valid script
  const p = page({
    path: `/session/${slug}`,
    storage: {
      'oz-session-roots': JSON.stringify({ [slug]: 'lab' }),
      'oz-root-worlds': '{"lab":"drift"}',
    },
  });
  p.run({ slug });
  assert.equal(p.theme(), 'drift'); // and it read the very same slug back
});

test('a broken page never throws out of the script', () => {
  const p = page();
  p.win.MutationObserver = undefined; // an old browser
  assert.doesNotThrow(() => p.run({ root: 'lab', world: 'terminus' }));
});

test('worldInTree: the same rule the page applies to GET /api/roots', () => {
  const t = {
    home: { name: 'omarchy' },
    roots: [
      { id: 'omarchy-lab', theme: 'terminus', theme_rev: 2 },
      { id: 'debian-box', theme: 'stagnation', theme_rev: 0 },
      { name: 'static-peer', theme: 'drift', theme_rev: 1 },
    ],
  };
  assert.equal(worldInTree(t, 'omarchy-lab'), 'terminus');
  assert.equal(worldInTree(t, 'debian-box'), null); // the brain's default, nobody's pick
  assert.equal(worldInTree(t, 'static-peer'), 'drift');
  assert.equal(worldInTree(t, 'omarchy'), null); // home's world is the app's
  assert.equal(worldInTree(t, 'gone'), null);
  assert.equal(worldInTree({}, 'omarchy-lab'), null);
  assert.equal(chosenWorld('terminus', 1), 'terminus');
});

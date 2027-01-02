// the skin pre-paint script: what it paints, from which scope, and that it never throws
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import vm from 'node:vm';

registerHooks({
  resolve(spec, ctx, next) {
    if (/^\.\.?\//.test(spec) && !/\.[a-z]+$/.test(spec)) {
      try {
        return next(spec + '.ts', ctx);
      } catch {}
    }
    return next(spec, ctx);
  },
});
const { skinPaintScript, HDR_WAIT, SKIN_WAIT } = await import('./paint.ts');
const { storeKey } = await import('./header-layout.ts');

const run = (pathname, store, search = '', win = {}) => {
  const props = {};
  const attrs = {};
  const meta = { content: '', setAttribute(k, v) { this[k] = v; } };
  const ctx = vm.createContext({
    window: win,
    location: { pathname, search },
    URLSearchParams,
    localStorage: { getItem: (k) => (k in store ? store[k] : null) },
    document: { documentElement: { style: { setProperty: (k, v) => (props[k] = v) }, setAttribute: (k, v) => (attrs[k] = v), removeAttribute: (k) => delete attrs[k] }, querySelector: () => meta },
    decodeURIComponent, encodeURIComponent, JSON, RegExp,
  });
  vm.runInContext(skinPaintScript('oz-home-root', 'oz-session-roots'), ctx);
  return { props, attrs, meta, win };
};
const entry = { vars: { '--oz-bg': '#fdf5ea', '--oz-text': '#222', '--evil': 'x' }, scheme: 'light' };
const store = {
  'oz-skin-paint': JSON.stringify({ home: entry, 'r:thor': { vars: { '--oz-bg': '#000000' }, scheme: 'dark' } }),
  'oz-home-root': 'omarchy',
  'oz-session-roots': JSON.stringify({ 'on-thor': 'thor' }),
};

test('the home root\'s screen, MAIN and a home session paint the home scope', () => {
  for (const p of ['/omarchy', '/omarchy/', '/session/main', '/session/main/settings', '/session/some-home-session']) {
    const r = run(p, store);
    assert.equal(r.props['--oz-bg'], '#fdf5ea', p);
    assert.equal(r.props['color-scheme'], 'light', p);
    assert.equal(r.meta.content, '#fdf5ea', p);
    assert.equal(r.win.__ozSkinScope(p), 'home');
  }
});
test('another computer: /roots/<root>/… and a session last seen on it', () => {
  assert.equal(run('/roots/thor', store).props['--oz-bg'], '#000000');
  assert.equal(run('/roots/thor/settings', store).props['--oz-bg'], '#000000');
  assert.equal(run('/session/on-thor', store).props['--oz-bg'], '#000000');
});
test('only --oz-* tokens are written', () => {
  const r = run('/omarchy', store);
  assert.ok(!('--evil' in r.props));
  assert.deepEqual([...r.win.__ozSkinPainted].sort(), ['--oz-bg', '--oz-text', 'color-scheme']);
});
test('the root list wears the HOME root\'s skin (addendum 14, R); the door and unknown pages paint nothing', () => {
  for (const p of ['/roots', '/roots/']) {
    const r = run(p, store);
    assert.equal(r.props['--oz-bg'], '#fdf5ea', p);
    assert.equal(r.win.__ozSkinScope(p), 'home', p);
  }
  for (const p of ['/', '/settings', '/pair', '/artifacts']) {
    const r = run(p, store);
    assert.deepEqual({ ...r.props }, {}, p);
    assert.equal(r.win.__ozSkinScope(p), null, p);
  }
});
test('the UI set is painted as data-ui (soft, edge); plain paints none; a theme-less skin still paints its set', () => {
  const st = (e) => ({ ...store, 'oz-skin-paint': JSON.stringify({ home: e }) });
  assert.equal(run('/omarchy', st({ ...entry, ui: 'soft' })).attrs['data-ui'], 'soft');
  assert.equal(run('/omarchy', st({ ...entry, ui: 'edge' })).attrs['data-ui'], 'edge');
  assert.ok(!('data-ui' in run('/omarchy', st({ ...entry, ui: 'plain' })).attrs));
  assert.ok(!('data-ui' in run('/omarchy', st({ ...entry, ui: 'glass' })).attrs));
  const bare = run('/omarchy', st({ vars: {}, scheme: null, ui: 'edge' }));
  assert.equal(bare.attrs['data-ui'], 'edge');
  assert.deepEqual([...bare.win.__ozSkinPainted], ['data-ui']);
});
test('no entry for the scope, or garbage in the store: nothing painted, nothing thrown', () => {
  assert.deepEqual({ ...run('/roots/nobody', store).props }, {});
  assert.deepEqual({ ...run('/omarchy', { ...store, 'oz-skin-paint': '{not json' }).props }, {});
  assert.deepEqual({ ...run('/omarchy', {}).props }, {});
});
test('a device that turned skins off (?skin=off or the device key) paints nothing, ?skin=<other> overrides the key', () => {
  assert.deepEqual({ ...run('/omarchy', store, '?skin=off').props }, {});
  assert.deepEqual({ ...run('/omarchy', { ...store, 'oz-skin': 'off' }).props }, {});
  assert.equal(run('/omarchy', { ...store, 'oz-skin': 'off' }, '?skin=on').props['--oz-bg'], '#fdf5ea');
});

// slice H: the server's HTML holds the header keys in the default order; the script marks <html> only when this device has its own
const worn = {
  ...store,
  'oz-skin-paint': JSON.stringify({ home: { ...entry, skin: 'mochi' }, 'r:thor': { vars: {}, scheme: null, skin: 'vanta' } }),
};
const marked = (path, st, search) => HDR_WAIT in run(path, st, search).attrs;
const own = (skin, kind) => ({ [storeKey(skin, kind)]: '{"v":1,"row1":[],"row2":[]}' });

test('a stored header layout for the skin and kind of this page marks <html>', () => {
  const m = { ...worn, ...own('mochi', 'session') };
  for (const p of ['/session/main', '/session/main/', '/session/some-home-session']) assert.ok(marked(p, m), p);
  assert.ok(marked('/omarchy', { ...worn, ...own('mochi', 'list') }), 'home list');
  assert.ok(marked('/roots/thor', { ...worn, ...own('vanta', 'list') }), "a root's list");
  assert.ok(marked('/session/on-thor', { ...worn, ...own('vanta', 'session') }), 'a session of that root');
  // nothing worn (no paint entry, or an entry without a skin): the layout of 'none'
  assert.ok(marked('/session/main', { ...own('none', 'session') }));
  assert.ok(marked('/session/main', { ...store, ...own('none', 'session') }));
  // an unreadable entry marks too: the app takes the mark off with the default layout
  assert.ok(marked('/session/main', { ...worn, [storeKey('mochi', 'session')]: '{nope' }));
});
test('no mark: nothing stored, another skin or kind, skins off, or a page without an editable header', () => {
  const all = { ...worn, ...own('mochi', 'session'), ...own('mochi', 'list'), ...own('vanta', 'list') };
  for (const p of ['/session/main', '/omarchy', '/roots/thor']) assert.ok(!marked(p, worn), p);
  assert.ok(!marked('/session/main', { ...worn, ...own('vanta', 'session') }), 'another skin');
  assert.ok(!marked('/session/main', { ...worn, ...own('none', 'session') }), 'the plain layout under a skin');
  assert.ok(!marked('/session/main', { ...worn, ...own('mochi', 'list') }), 'the other kind');
  assert.ok(!marked('/omarchy', { ...worn, ...own('mochi', 'session') }), 'the other kind, list');
  assert.ok(!marked('/session/main', all, '?skin=off'), '?skin=off');
  assert.ok(!marked('/session/main', { ...all, 'oz-skin': 'off' }), 'the device key');
  for (const p of ['/session/main/settings', '/roots', '/roots/', '/roots/thor/settings', '/', '/settings', '/artifacts', '/omarchy/artifacts'])
    assert.ok(!marked(p, all), p);
});
test('the mark takes itself off after 8 s (a page whose app never starts keeps its keys)', () => {
  const timers = [];
  const r = run('/session/main', { ...worn, ...own('mochi', 'session') }, '', { setTimeout: (f, ms) => timers.push([f, ms]) });
  assert.ok(HDR_WAIT in r.attrs);
  const own8 = timers.filter((t) => t[1] === 8000); // the skin's own mark has a timer too
  assert.equal(own8.length, 1);
  own8[0][0]();
  assert.ok(!(HDR_WAIT in r.attrs));
  // the mark is not part of what the skin painted (clearPainted leaves it alone)
  assert.ok(!r.win.__ozSkinPainted.includes(HDR_WAIT));
});

// R1230-2: the colours are not the page (name, words and figure come later): a scope that wore a skin opens on the loading screen
test('a page whose scope wore a skin is marked from the first frame; a scope without one is not', () => {
  const waits = (path, st, search) => SKIN_WAIT in run(path, st, search).attrs;
  for (const p of ['/session/main', '/omarchy', '/roots/thor', '/session/on-thor']) assert.ok(waits(p, worn), p);
  assert.ok(!waits('/session/main', store), 'an entry without a skin');
  assert.ok(!waits('/roots/nobody', worn), 'no entry');
  assert.ok(!waits('/pair', worn), 'a page of no root');
  assert.ok(!waits('/session/main', worn, '?skin=off'), 'skins off');
});
test("the skin's mark takes itself off when the app never starts", () => {
  const timers = [];
  const r = run('/session/main', worn, '', { setTimeout: (f, ms) => timers.push([f, ms]) });
  assert.deepEqual(timers.map((t) => t[1]), [10000]);
  timers[0][0]();
  assert.ok(!(SKIN_WAIT in r.attrs));
});

test("the loading screen's drawing is the one of the skin worn last, in the first frame; a skin without one gets yggdrasil's", () => {
  const page = (skin, pic) => run('/omarchy', { ...store, 'oz-skin-paint': JSON.stringify({ home: { ...entry, skin, pic } }) });
  const mark = (skin) => page(skin).attrs[SKIN_WAIT];
  assert.equal(mark('blob'), 'yggdrasil');
  const own = page('blob', '3|data:image/webp;base64,UklGRg==');
  assert.equal(own.attrs[SKIN_WAIT], 'pic3');
  assert.equal(own.props['--skin-wait-pic'], 'url("data:image/webp;base64,UklGRg==")');
  assert.ok(![...own.win.__ozSkinPainted].includes('--skin-wait-pic')); // it stays when the theme's own colours take over
  const bad = page('blob', '3|data:image/webp;base64,") , url(//x');
  assert.equal(bad.attrs[SKIN_WAIT], 'yggdrasil');
  assert.ok(!('--skin-wait-pic' in bad.props));
  assert.equal(mark('akari'), 'akari');
  assert.equal(mark('vanta'), 'vanta');
  assert.equal(mark('duo'), 'yggdrasil');
});

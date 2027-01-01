// The words and rules of apps on the phone (lib/mods.ts). The words are the drawings' (D1–D12).
import assert from 'node:assert/strict';
import { test } from 'node:test';

const M = await import('./mods.ts');
const { askedAtOpen, offersFor, offerSlot } = M;

const lib = (x) => ({ id: 'kanban', name: 'kanban', version: '0.1.0', sha256: 'a'.repeat(64), state: 'installed', built_by: 'omarchy', scope: 'all', wants: ['sessions.read'], sites: [], icon: 'icon.svg', page: 'page.html', update: null, roots: {}, ...x });
const weather = lib({ id: 'weather', name: 'weather', wants: [], sites: ['api.open-meteo.com'] });

test('the permissions of a pack: wants, then one net.read per site; the call each one is for', () => {
  assert.deepEqual(M.permsOf(lib({})), ['sessions.read']);
  assert.deepEqual(M.permsOf(weather), ['net.read:api.open-meteo.com']);
  assert.equal(M.permForCall('sessions.list', {}), 'sessions.read');
  assert.equal(M.permForCall('roots.sessions', {}), 'sessions.read.all');
  assert.equal(M.permForCall('usage.get', {}), 'usage.read');
  assert.deepEqual([M.permForCall('releases.get', {}), M.permForCall('releases.choose', {})], ['releases.read', 'releases.choose']);
  assert.equal(M.permForCall('net.get', { site: 'api.open-meteo.com', path: '/x' }), 'net.read:api.open-meteo.com');
  for (const c of ['store.get', 'store.put', 'ui.open', 'nope']) assert.equal(M.permForCall(c, {}), null);
});

test('D2 / D8: the short words of a permission', () => {
  assert.equal(M.permShort('sessions.read'), 'read sessions');
  assert.equal(M.permShort('sessions.read.all'), 'read sessions on every root');
  assert.equal(M.permShort('usage.read'), 'read harness usage');
  assert.equal(M.wantsLine(['releases.read', 'releases.choose'], [], 'thor'), 'wants to read the release plan and choose when work ships');
  assert.equal(M.permShort('net.read:api.open-meteo.com'), 'api.open-meteo.com');
  assert.equal(M.permRow('net.read:api.open-meteo.com'), 'read from api.open-meteo.com');
  assert.equal(M.permRow('sessions.read'), 'read sessions');
});

test('D1B / D1D: what the card says the app wants', () => {
  assert.equal(M.wantsLine(['sessions.read.all'], [], 'omarchy'), 'wants to read sessions on every root');
  assert.equal(M.wantsLine(['sessions.read'], [], 'thor'), 'wants to read thor’s sessions');
  assert.equal(M.wantsLine([], ['api.open-meteo.com'], 'omarchy'), 'wants to read from api.open-meteo.com');
  assert.equal(M.wantsLine(['sessions.read', 'usage.read'], [], 'thor'), 'wants to read thor’s sessions and harness usage');
  assert.equal(M.wantsLine([], [], 'omarchy'), 'reads nothing of yours');
});

test('D3 / D11: the first-use sheet, word for word', () => {
  assert.deepEqual(M.askWords('kanban', 'sessions.read', 'thor'), {
    what: 'read thor’s sessions',
    detail: 'titles, roles and states · never messages, never other roots',
    note: 'asked by bifrost, outside the app’s page; change it later in thor’s settings',
  });
  assert.deepEqual(M.askWords('weather', 'net.read:api.open-meteo.com', 'omarchy'), {
    what: 'read from api.open-meteo.com',
    detail: 'This site only. It sees what weather asks it for and your home’s internet address. It never gets your sessions, a cookie or a key.',
    note: 'asked by bifrost, outside the app’s page; change it later in omarchy’s settings',
  });
  assert.equal(M.askWords('leads', 'sessions.read.all', 'omarchy').what, 'read sessions on every root');
  assert.equal(M.askWords('leads', 'sessions.read.all', 'omarchy').detail, 'titles, roles and states · never messages');
  assert.equal(M.askWords('usage', 'usage.read', 'omarchy').what, 'read harness usage');
});

test('D2: the line under an app in a root’s apps block', () => {
  assert.equal(M.blockLine(weather, null), 'off here · reads one site');
  assert.equal(M.blockLine(lib({}), null), 'off here · reads sessions');
  assert.equal(M.blockLine(lib({ wants: ['sessions.read.all'] }), null), 'off here · reads sessions on every root');
  assert.equal(M.blockLine(lib({ wants: [] }), null), 'off here');
  assert.equal(M.blockLine(lib({}), { grants: { 'sessions.read': { at: 1 } } }), 'read sessions');
  assert.equal(M.blockLine(lib({}), { grants: {} }), 'not allowed yet: read sessions');
  assert.equal(M.blockLine(weather, { grants: {} }), 'not allowed yet: api.open-meteo.com', 'on, never opened: the site it will ask for is named');
  assert.equal(M.blockLine(weather, { grants: { 'net.read:api.open-meteo.com': { at: 1 } } }), 'api.open-meteo.com');
  assert.equal(M.blockLine(lib({ wants: ['sessions.read', 'usage.read'] }), { grants: { 'sessions.read': { at: 1 } } }), 'read sessions · not allowed yet: read harness usage');
  assert.equal(M.blockLine(lib({ wants: [] }), { grants: {} }), 'reads nothing of yours');
});

test('what an app still has to ask for is read off the version that root has on, never another one', () => {
  const m = lib({ sha256: 'b'.repeat(64), version: '0.2.0', wants: ['sessions.read', 'usage.read'], update: { sha256: 'c'.repeat(64), version: '0.3.0', wants: [], sites: [] } });
  assert.equal(M.packOn(m, 'b'.repeat(64)), m);
  assert.equal(M.packOn(m, 'c'.repeat(64)), m.update);
  assert.equal(M.packOn(m, 'a'.repeat(64)), null, 'that root is on 0.1.0: its words are not in the library any more');
  assert.equal(M.blockLine(null, { grants: { 'sessions.read': { at: 1 } } }), 'read sessions');
  assert.equal(M.blockLine(null, { grants: {} }), 'nothing allowed yet');
});

test('D1A: the ask writes a draft and keeps one that is there', () => {
  assert.equal(M.draftWithAsk(''), 'build an app that ');
  assert.equal(M.draftWithAsk('the voice keeps dropping'), 'the voice keeps dropping\nbuild an app that ');
  assert.equal(M.draftWithAsk('the voice keeps dropping\n'), 'the voice keeps dropping\nbuild an app that ');
  assert.equal(M.draftWithAsk('build an app that '), 'build an app that ', 'tapped twice: not written twice');
});

test('the apps on for a root: the root’s own version of each, from the library; its icon by hash', () => {
  const old = 'b'.repeat(64);
  const up = lib({ id: 'usage', name: 'usage', wants: ['usage.read'], sha256: old, version: '0.1.0', update: { sha256: 'c'.repeat(64), version: '0.2.0', wants: ['usage.read'], sites: [] }, roots: { thor: { sha256: 'c'.repeat(64) } } });
  const on = M.appsOn({ root: 'thor', rev: 3, mods: { kanban: { sha256: lib({}).sha256, version: '0.1.0', name: 'kanban', grants: {} }, usage: { sha256: 'c'.repeat(64), version: '0.2.0', name: 'usage', grants: {} }, gone: { sha256: old, version: '1.0.0', name: 'gone', grants: {} } } }, [lib({}), up]);
  assert.deepEqual(on.map((a) => [a.id, a.version, a.sha]), [['kanban', '0.1.0', 'a'.repeat(64)], ['usage', '0.2.0', 'c'.repeat(64)]]);
  assert.equal(on[0].icon, `/api/mod/${'a'.repeat(64)}/icon.svg`);
  assert.equal(on[0].page, `/api/mod/${'a'.repeat(64)}/page.html`);
  assert.equal(on[0].builtBy, 'omarchy');
});

test('D1: an app with a newer pack that some root has not moved to says so; what the new one also wants', () => {
  const up = lib({ update: { sha256: 'c'.repeat(64), version: '0.2.0', wants: ['sessions.read', 'usage.read'], sites: [] }, roots: { thor: { sha256: 'a'.repeat(64) } } });
  assert.equal(M.updatable(up), true);
  assert.deepEqual(M.updateNews(up), ['usage.read']);
  assert.equal(M.updatable(lib({ update: up.update, roots: {} })), false);
  assert.equal(M.updatable(lib({ update: up.update, roots: { thor: { sha256: 'c'.repeat(64) } } })), false);
  assert.equal(M.updatable(lib({})), false);
});

test('a root that took the new version alone leaves the others behind, and they say so', () => {
  const [a, b] = ['a'.repeat(64), 'b'.repeat(64)], words = { version: '0.1.0', wants: ['sessions.read'], sites: [] };
  const m = lib({ sha256: b, version: '0.2.0', wants: ['sessions.read', 'usage.read'], roots: { home: { sha256: a, ...words }, thor: { sha256: b } } });
  assert.deepEqual([M.updatable(m), M.behind(m), M.updateNews(m)], [true, ['home'], ['usage.read']]);
  const at = (root, sha256) => M.appsOn({ root, rev: 1, mods: { kanban: { sha256, version: 'x', name: 'kanban', grants: {} } } }, [m])[0];
  assert.deepEqual(at('home', a).next, { sha256: b, version: '0.2.0', wants: ['usage.read'], sites: [] });
  assert.deepEqual([at('home', a).wants, at('thor', b).next], [['sessions.read'], undefined]);
  // a brain that does not tell the old version's words: all the new one wants is named, never less
  const old = { ...m, roots: { home: { sha256: a } } };
  assert.deepEqual([M.updateNews(old), M.updatable(old)], [['sessions.read', 'usage.read'], true]);
});

test('D8: when a grant was given', () => {
  assert.equal(M.since(new Date(2026, 11, 24, 17, 2).getTime()), 'since 24 Dec 17:02');
});

test('turn-on sheet: what is asked at first open, none for an app that reads nothing', () => {
  assert.equal(askedAtOpen(['sessions.read.all'], [], 'omarchy'), 'read sessions on every root');
  assert.equal(askedAtOpen(['sessions.read'], [], 'thor'), 'read thor’s sessions');
  assert.equal(askedAtOpen([], [], 'thor'), '');
});

test('offer cards: a MAIN shows the open offers for its root and the ones it made for another', () => {
  const o = (oid, built_by, target, state = 'open') => ({ oid, built_by, for: target, state });
  const all = [o('a', 'home', 'home'), o('b', 'home', 'thor'), o('c', 'thor', 'thor'), o('d', 'home', 'home', 'on'), o('e', 'home', 'home', 'dismissed')];
  assert.deepEqual(offersFor(all, 'home').map((x) => x.oid), ['a', 'b']);
  assert.deepEqual(offersFor(all, 'thor').map((x) => x.oid), ['b', 'c']);
  assert.deepEqual(offersFor(all, ''), []);
  // a brain that records who offered it: the card is in that MAIN, not in the builder's
  assert.deepEqual(offersFor([{ ...o('f', 'thor', 'lab'), by: 'home' }], 'home').length, 1);
  assert.deepEqual(offersFor([{ ...o('f', 'thor', 'lab'), by: 'home' }], 'thor').length, 0);
});

test('offer cards: the card sits before the owner’s first message after the offer, else at the end', () => {
  const msgs = [
    { role: 'user', time: 10 },
    { role: 'assistant', time: 20 },
    { role: 'user', time: 40, from: { session: 's' } },
    { role: 'user', time: 41, auto: true },
    { role: 'assistant', time: 45 },
    { role: 'user', time: 60 },
  ];
  assert.equal(offerSlot(msgs, 30), 5);
  assert.equal(offerSlot(msgs, 70), 6);
  // a message just sent from here (no time yet) is newer than any offer
  assert.equal(offerSlot([...msgs.slice(0, 5), { role: 'user', time: 0 }], 50), 5);
  assert.equal(offerSlot([], 30), 0);
});

test('offer cards: an offer older than the loaded part waits for its place, and stands on top when nothing is older', () => {
  const report = (time) => ({ role: 'user', time, from: { session: 's' } });
  const reply = (time) => ({ role: 'assistant', time });
  const reports = [report(100), reply(101), report(110), reply(111)];
  // the loaded part is reports only, the offer is from before it
  assert.equal(offerSlot(reports, 50, true), -1);
  assert.equal(offerSlot(reports, 50, false), 0);
  // the owner's message in the loaded part came after it too, but others before it are not loaded
  assert.equal(offerSlot([...reports, { role: 'user', time: 120 }], 50, true), -1);
  // once that part is loaded the card has its place
  const older = [{ role: 'user', time: 40 }, reply(45), { role: 'user', time: 60 }, reply(61)];
  assert.equal(offerSlot([...older, ...reports], 50, true), 2);
  // newer than everything loaded: at the end, older history or not
  assert.equal(offerSlot(reports, 200, true), 4);
  assert.equal(offerSlot(reports, 200, false), 4);
  // inside the loaded part with no owner message after it: everything since is loaded, so the end is its place
  assert.equal(offerSlot(reports, 105, true), 4);
  // at the very time of the oldest one it is inside
  assert.equal(offerSlot(reports, 100, true), 4);
});

test('offer cards: a message without a time is not the oldest', () => {
  const at = 50;
  assert.equal(offerSlot([{ role: 'assistant' }, { role: 'assistant', time: 100 }], at, true), -1);
  assert.equal(offerSlot([{ role: 'assistant', time: 0 }, { role: 'assistant', time: 40 }], at, true), 2);
  // nothing loaded that says when: not drawn while there is more, as ever when there is not
  assert.equal(offerSlot([], at, true), -1);
  assert.equal(offerSlot([{ role: 'user', time: 0 }], at, true), -1);
  assert.equal(offerSlot([{ role: 'user', time: 0 }], at, false), 0);
});

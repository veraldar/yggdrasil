// The broker on the phone (lib/mod-broker.ts): it passes an app's calls to the brain — which judges every one — opens
// bifrost's first-use sheet on a denial, and keeps the "allow once" tickets of this opening.
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { createBroker } = await import('./mod-broker.ts');

const tick = () => new Promise((r) => setTimeout(r, 0));

function rig({ wants = ['sessions.read'], sites = [], answers = ['no'], brain, removed = () => false, granted = new Set() } = {}) {
  const r = { calls: [], sent: [], asked: [], tickets: [], grants: [], ended: [], opened: [], notes: [], removedSaid: [], ready: 0, t: 1000, q: [...answers] };
  let n = 0;
  const live = new Map(); // ticket -> perm
  // the brain: allows a call only with a grant or a live ticket of the permission it needs
  r.brain = brain || (async (b) => {
    const perm = { 'sessions.list': 'sessions.read', 'roots.sessions': 'sessions.read.all', 'usage.get': 'usage.read', 'releases.get': 'releases.read', 'releases.choose': 'releases.choose', 'releases.run': 'releases.choose', 'net.get': `net.read:${b.args.site}` }[b.call];
    if (!perm) return { ok: true, data: null };
    if (granted.has(perm) || live.get(b.ticket) === perm) {
      r.reads = (r.reads || 0) + 1;
      return { ok: true, data: b.call === 'roots.sessions' ? [{ root: 'thor', sessions: [{ id: 's9', title: 'shadow' }] }] : [{ id: 's1', title: 'feed' }] };
    }
    return { ok: false, error: 'denied', perm };
  });
  r.broker = createBroker({
    app: { id: 'kanban', wants, sites },
    root: 'thor',
    call: async (b) => (r.calls.push(b), r.brain(b)),
    ticket: async (perm) => { const t = `t${++n}`; live.set(t, perm); r.tickets.push(perm); return t; },
    endTicket: (t) => r.ended.push(t),
    grant: async (perm) => (r.grants.push(perm), granted.add(perm), true),
    ask: async (perm) => (r.asked.push(perm), r.q.shift() ?? 'no'),
    removed,
    onRemoved: (p) => r.removedSaid.push(p),
    onReady: () => r.ready++,
    open: (root, id, title) => r.opened.push([root, id, title]),
    openNote: (name) => r.notes.push(name),
    send: (m) => r.sent.push(m),
    now: () => r.t,
  });
  r.say = async (id, call, args = {}) => { r.broker.handle({ ygg: 'mod/1', id, call, args }); for (let i = 0; i < 12; i++) await tick(); };
  r.last = () => r.sent.at(-1);
  return r;
}

test('ready is heard; a granted call is passed on as the brain answers it', async () => {
  const r = rig({ granted: new Set(['sessions.read']) });
  r.broker.handle({ ygg: 'mod/1', kind: 'ready' });
  assert.equal(r.ready, 1);
  await r.say(7, 'sessions.list');
  assert.deepEqual(r.calls, [{ root: 'thor', call: 'sessions.list', args: {} }]);
  assert.deepEqual(r.last(), { ygg: 'mod/1', re: 7, ok: true, data: [{ id: 's1', title: 'feed' }] });
  assert.deepEqual(r.asked, []);
});

test('G2: denied opens the sheet once; "no" gives the page denied, reads nothing, and is not asked again in this opening', async () => {
  const r = rig({ answers: ['no', 'always'] });
  await r.say(1, 'sessions.list');
  assert.deepEqual(r.asked, ['sessions.read']);
  assert.deepEqual(r.last(), { ygg: 'mod/1', re: 1, ok: false, error: 'denied' });
  await r.say(2, 'sessions.list');
  assert.deepEqual(r.asked, ['sessions.read'], 'not asked again');
  assert.equal(r.last().error, 'denied');
  assert.equal(r.reads || 0, 0);
  assert.deepEqual([r.tickets, r.grants], [[], []]);
});

test('"allow once": a ticket for this opening, carried on every later call, ended when the page closes', async () => {
  const r = rig({ answers: ['once'] });
  await r.say(1, 'sessions.list');
  assert.equal(r.last().ok, true);
  assert.deepEqual(r.tickets, ['sessions.read']);
  assert.equal(r.calls.at(-1).ticket, 't1');
  await r.say(2, 'sessions.list');
  assert.equal(r.calls.at(-1).ticket, 't1');
  assert.deepEqual(r.asked, ['sessions.read']);
  assert.deepEqual(r.grants, []);
  r.broker.dispose();
  assert.deepEqual(r.ended, ['t1']);
});

test('"always": the grant is written, the call runs without a ticket', async () => {
  const r = rig({ answers: ['always'] });
  await r.say(1, 'sessions.list');
  assert.deepEqual(r.grants, ['sessions.read']);
  assert.equal(r.last().ok, true);
  assert.equal(r.calls.at(-1).ticket, undefined);
});

test('two calls that are denied together open one sheet, and both get the answer', async () => {
  const r = rig({ answers: ['once'] });
  r.broker.handle({ ygg: 'mod/1', id: 1, call: 'sessions.list', args: {} });
  r.broker.handle({ ygg: 'mod/1', id: 2, call: 'sessions.list', args: {} });
  for (let i = 0; i < 20; i++) await tick();
  assert.deepEqual(r.asked, ['sessions.read']);
  assert.deepEqual(r.sent.map((m) => [m.re, m.ok]).sort(), [[1, true], [2, true]]);
});

test('G3: a removed grant is not asked for by the app — bifrost says so instead, and nothing is read', async () => {
  const r = rig({ answers: ['always'], removed: (p) => p === 'sessions.read' });
  await r.say(1, 'sessions.list');
  assert.deepEqual(r.asked, []);
  assert.deepEqual(r.removedSaid, ['sessions.read']);
  assert.equal(r.last().error, 'denied');
  assert.equal(r.reads || 0, 0);
});

test('a permission the pack does not name is never asked about', async () => {
  const r = rig({ wants: [], sites: ['api.open-meteo.com'], answers: ['always'] });
  await r.say(1, 'sessions.list');
  assert.deepEqual(r.asked, []);
  assert.equal(r.last().error, 'denied');
  await r.say(2, 'net.get', { site: 'evil.test', path: '/' });
  assert.deepEqual(r.asked, []);
  await r.say(3, 'net.get', { site: 'api.open-meteo.com', path: '/v1' });
  assert.deepEqual(r.asked, ['net.read:api.open-meteo.com']);
});

test('20 calls a second: the 21st is refused with an error and never reaches the brain', async () => {
  const r = rig({ granted: new Set(['sessions.read']) });
  for (let i = 1; i <= 21; i++) r.broker.handle({ ygg: 'mod/1', id: i, call: 'sessions.list', args: {} });
  for (let i = 0; i < 20; i++) await tick();
  assert.equal(r.calls.length, 20);
  assert.deepEqual(r.sent.find((m) => m.re === 21), { ygg: 'mod/1', re: 21, ok: false, error: 'limit' });
  r.t += 1001;
  await r.say(22, 'sessions.list');
  assert.equal(r.last().ok, true);
});

test('an answer over 1 MB is not passed to the page', async () => {
  const r = rig({ brain: async () => ({ ok: true, data: 'x'.repeat((1 << 20) + 1) }) });
  await r.say(1, 'store.get');
  assert.deepEqual(r.last(), { ygg: 'mod/1', re: 1, ok: false, error: 'limit' });
});

test('ui.open opens only a session this opening was given, and only for an app that holds a sessions permission', async () => {
  const r = rig({ granted: new Set(['sessions.read']) });
  await r.say(1, 'ui.open', { root: 'thor', id: 's1' });
  assert.equal(r.last().ok, false, 'nothing listed yet');
  await r.say(2, 'sessions.list');
  await r.say(3, 'ui.open', { root: 'thor', id: 'other' });
  await r.say(4, 'ui.open', { root: 'lab', id: 's1' });
  assert.deepEqual(r.opened, []);
  await r.say(5, 'ui.open', { root: 'thor', id: 's1' });
  assert.deepEqual(r.opened, [['thor', 's1', 'feed']]);
  assert.equal(r.last().ok, true);
  assert.equal(r.calls.filter((c) => c.call === 'ui.open').length, 0, 'bifrost answers it itself');
  const w = rig({ wants: [], sites: ['api.open-meteo.com'], brain: async () => ({ ok: true, data: [{ id: 's1' }] }) });
  await w.say(1, 'store.get');
  await w.say(2, 'sessions.list');
  await w.say(3, 'ui.open', { root: 'thor', id: 's1' });
  assert.deepEqual(w.opened, []);
});

test('junk is ignored; a brain that does not answer reads as offline; after the page is gone nothing is sent', async () => {
  let fail = true;
  const r = rig({ brain: async () => { if (fail) throw new Error('down'); return { ok: true, data: 1 }; } });
  for (const m of [null, 'x', {}, { ygg: 'skin/1', id: 1, call: 'store.get' }, { ygg: 'mod/1' }, { ygg: 'mod/1', id: {}, call: 'store.get' }, { ygg: 'mod/1', id: 1, call: 5 }, { ygg: 'mod/1', kind: 'evil' }]) r.broker.handle(m);
  await tick();
  assert.deepEqual([r.sent, r.calls], [[], []]);
  await r.say(1, 'store.get');
  assert.equal(r.last().error, 'offline');
  fail = false;
  r.broker.handle({ ygg: 'mod/1', id: 2, call: 'store.get', args: {} });
  r.broker.dispose();
  for (let i = 0; i < 6; i++) await tick();
  assert.equal(r.sent.length, 1);
});

test('a denial that comes back after the owner already answered is retried, not asked again and the new ticket kept', async () => {
  for (const answer of ['once', 'always']) {
    let letLate;
    const granted = new Set();
    let n = 0;
    const r = rig({
      answers: [answer, 'no'],
      brain: async (b) => {
        n++;
        if (n === 2) await new Promise((f) => (letLate = f)); // the second call: judged before the answer, heard after it
        const ok = n > 2 && (b.ticket === 't1' || granted.has('sessions.read'));
        return ok ? { ok: true, data: [] } : { ok: false, error: 'denied', perm: 'sessions.read' };
      },
      granted,
    });
    r.broker.handle({ ygg: 'mod/1', id: 1, call: 'sessions.list', args: {} });
    r.broker.handle({ ygg: 'mod/1', id: 2, call: 'sessions.list', args: {} });
    for (let i = 0; i < 20; i++) await tick();
    letLate();
    for (let i = 0; i < 20; i++) await tick();
    assert.deepEqual(r.asked, ['sessions.read'], answer);
    assert.deepEqual(r.sent.map((m) => [m.re, m.ok]).sort(), [[1, true], [2, true]], answer);
  }
});

test('D8B "allow again": the same sheet opens, even after a "no"; a permission the pack does not name has none', async () => {
  const r = rig({ answers: ['no', 'once'], removed: () => false });
  await r.say(1, 'sessions.list');
  assert.equal(await r.broker.again('usage.read'), false);
  assert.equal(await r.broker.again('sessions.read'), true);
  assert.deepEqual(r.asked, ['sessions.read', 'sessions.read']);
  await r.say(2, 'sessions.list');
  assert.equal(r.last().ok, true);
});

test('the release plan: reading it and choosing are two permissions, each with its own sheet', async () => {
  const r = rig({ wants: ['releases.read', 'releases.choose'], answers: ['always', 'no'] });
  await r.say(1, 'releases.get');
  assert.deepEqual([r.asked, r.last().ok], [['releases.read'], true]);
  await r.say(2, 'releases.choose', { id: 'fix/x', choice: 'hold' });
  assert.deepEqual([r.asked, r.last().error], [['releases.read', 'releases.choose'], 'denied']);
  await r.say(3, 'releases.run', { on: true });
  assert.deepEqual([r.asked.length, r.last().error], [2, 'denied'], 'running everything is the same permission as moving one');
  const only = rig({ wants: ['releases.read'], answers: ['always', 'always'] });
  await only.say(1, 'releases.choose', { id: 'fix/x', choice: 'now' });
  assert.deepEqual([only.asked, only.last().error], [[], 'denied'], 'a pack that does not name it is not asked about');
});

test('ui.note opens only a note this opening was given, by its file name', async () => {
  const plan = { items: [{ note: 'think.html' }, { note: '' }], shipped: [{ note: 'release-1.html' }, { note: '../secret.html' }, { note: 'https://evil.test/a.html' }] };
  const r = rig({ wants: ['releases.read'], brain: async (b) => ({ ok: true, data: b.call === 'releases.get' ? plan : null }) });
  await r.say(1, 'ui.note', { name: 'release-1.html' });
  assert.equal(r.last().error, 'bad_args', 'nothing given yet');
  await r.say(2, 'releases.get');
  for (const name of ['../secret.html', 'https://evil.test/a.html', 'other.html']) {
    await r.say(3, 'ui.note', { name });
    assert.equal(r.last().ok, false, name);
  }
  await r.say(4, 'ui.note', { name: 'release-1.html' });
  await r.say(5, 'ui.note', { name: 'think.html' });
  assert.deepEqual([r.last().ok, r.notes], [true, ['release-1.html', 'think.html']]);
  assert.equal(r.calls.filter((c) => c.call === 'ui.note').length, 0, 'bifrost answers it itself');
  const w = rig({ wants: ['sessions.read'] });
  await w.say(1, 'ui.note', { name: 'release-1.html' });
  assert.equal(w.last().error, 'denied');
});

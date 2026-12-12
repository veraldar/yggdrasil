// "fix this", the box's half (owner 11-29 10:01): the fix session is born WITH its brief, the
// same report sent again never makes a second session, a refused brief leaves no shell behind,
// and the empty shells of the old two-step client are closed.
// Run: node --test lib/fixit.test.mjs
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === './fixit.ts') return next(new URL('./fixit.ts', import.meta.url).href, ctx);
    if (spec === './file-ref') return next(new URL('./file-ref.ts', import.meta.url).href, ctx);
    return next(spec, ctx);
  },
});

const { createBriefed, sweepOrphans, FixError } = await import('./fixit.ts');

/** an in-memory brain with the real one's laws: agent at birth, ?async=1, meta.key once */
function brain({ refuseBrief = false, loseBriefAnswer = false } = {}) {
  const sessions = new Map();
  const calls = [];
  let n = 0;
  const json = (b, status = 200) =>
    new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
  const add = (title, { age = 0, agent, messages = [], archived = false } = {}) => {
    const id = `ses_${++n}`;
    const t = Date.now() - age;
    sessions.set(id, {
      info: { id, title, agent, archived, time: { created: t, updated: t } },
      messages,
    });
    return id;
  };
  const oc = async (path, init = {}) => {
    const m = init.method || 'GET';
    calls.push(`${m} ${path}`);
    const body = init.body ? JSON.parse(init.body) : {};
    if (path === '/session' && m === 'GET') return json([...sessions.values()].map((s) => s.info));
    if (path === '/session' && m === 'POST') {
      const id = add(body.title, { agent: body.agent });
      return json(sessions.get(id).info);
    }
    const r = /^\/session\/(ses_\d+)(\/[a-z]+)?(\?.*)?$/.exec(path);
    const s = r && sessions.get(r[1]);
    if (!s) return json({ error: 'not found' }, 404);
    const rest = r[2] || '';
    if (!rest && m === 'PATCH') return (Object.assign(s.info, body), json(s.info));
    if (!rest && m === 'DELETE') return (sessions.delete(s.info.id), json(true));
    if (rest === '/close') return ((s.info.archived = true), json({ closed: 1 }));
    if (rest === '/message' && m === 'GET') return json(s.messages);
    if (rest === '/message' && m === 'POST') {
      if (refuseBrief)
        return json({ error: 'a file part names a file this root does not have' }, 400);
      const key = body.meta?.key;
      if (!s.messages.some((x) => x.info.meta?.key === key))
        s.messages.push({
          info: { id: `msg_${++n}`, role: 'user', meta: { key } },
          parts: body.parts,
        });
      if (loseBriefAnswer) throw new TypeError('fetch failed');
      return json({ status: 'queued' });
    }
    return json({ error: 'no route' }, 404);
  };
  return { oc, sessions, calls, add };
}

const REQ = (key = 'k0123456789', title = 'fix main 10:01:33') => ({
  title,
  agent: 'fix',
  key,
  text: 'A frontend error occurred — error: could not send photo.jpg',
  refs: [{ hash: 'a'.repeat(64), name: 'photo.jpg', mime: 'image/jpeg', size: 9 }],
});

test('born with its brief: one session, its role, the report and the file in one go', async () => {
  const b = brain();
  const out = await createBriefed(b.oc, REQ('fresh000001'));
  assert.equal(b.sessions.size, 1);
  const s = b.sessions.get(out.id);
  assert.equal(s.info.agent, 'fix');
  assert.equal(s.messages.length, 1);
  assert.match(s.messages[0].parts[0].text, /could not send photo\.jpg/);
  assert.equal(s.messages[0].parts[1].type, 'file');
  assert.ok(b.calls.includes(`POST /session/${out.id}/message?async=1`));
});

test('the same report twice at once (its answer lost, the phone sent it again): one session', async () => {
  const b = brain();
  const [x, y] = await Promise.all([
    createBriefed(b.oc, REQ('twice000001')),
    createBriefed(b.oc, REQ('twice000001')),
  ]);
  assert.equal(x.id, y.id);
  assert.equal(b.sessions.size, 1);
  assert.equal(b.sessions.get(x.id).messages.length, 1);
});

test("the same report after the app restarted (no memory of the key): the brain's copy is found", async () => {
  const b = brain();
  const first = await createBriefed(b.oc, REQ('restart0001'));
  // a different key-memory: a fresh module graph is what a restart is; the map is global,
  // so drop the key by hand
  globalThis.__ozFixKeys.delete('restart0001');
  const again = await createBriefed(b.oc, REQ('restart0001'));
  assert.equal(again.id, first.id);
  assert.equal(again.again, true);
  assert.equal(b.sessions.size, 1);
  assert.equal(b.sessions.get(first.id).messages.length, 1);
});

test("an empty shell with this title (the two-step client's orphan) is adopted, not doubled", async () => {
  const b = brain();
  const shell = b.add('fix main 10:01:33', { age: 60_000 });
  const out = await createBriefed(b.oc, REQ('adopt000001'));
  assert.equal(out.id, shell);
  assert.equal(out.adopted, true);
  assert.equal(b.sessions.size, 1);
  assert.equal(b.sessions.get(shell).info.agent, 'fix', 'the role it never got');
  assert.equal(b.sessions.get(shell).messages.length, 1);
});

test("a session of the same title that holds someone else's turn is never taken over", async () => {
  const b = brain();
  const busy = b.add('fix main 10:01:33', {
    messages: [{ info: { id: 'm1', role: 'user', meta: { key: 'otherkey0001' } }, parts: [] }],
  });
  const out = await createBriefed(b.oc, REQ('notmine0001'));
  assert.notEqual(out.id, busy);
  assert.equal(b.sessions.size, 2);
});

test('the brain refuses the brief: no empty session is left behind, the error says why', async () => {
  const b = brain({ refuseBrief: true });
  await assert.rejects(createBriefed(b.oc, REQ('refused0001')), (e) => {
    assert.ok(e instanceof FixError);
    assert.equal(e.status, 400);
    assert.match(e.message, /does not have/);
    return true;
  });
  assert.equal(b.sessions.size, 0, 'the shell went with the refused brief');
  // a failure is not remembered: the next try goes again
  assert.equal(globalThis.__ozFixKeys.has('refused0001'), false);
});

test('the brief landed but its answer was lost: it is found in the session, no second try', async () => {
  const b = brain({ loseBriefAnswer: true });
  const out = await createBriefed(b.oc, REQ('lostans0001'));
  assert.equal(b.sessions.size, 1);
  assert.equal(b.sessions.get(out.id).messages.length, 1);
});

test('the sweep closes empty fix sessions older than ten minutes — only those', async () => {
  const b = brain();
  const old = b.add('fix main 10:01:33', { age: 3_600_000 });
  const oldEn = b.add('fix /session/x 10:22:09 PM', { age: 3_600_000 });
  const young = b.add('fix main 10:31:00', { age: 60_000 });
  const full = b.add('fix main 09:00:00', {
    age: 3_600_000,
    messages: [{ info: { id: 'm', role: 'user' }, parts: [] }],
  });
  const other = b.add('Fix picture send', { age: 3_600_000 });
  const gone = b.add('fix main 08:00:00', { age: 3_600_000, archived: true });
  const closed = await sweepOrphans(b.oc, true);
  assert.deepEqual(closed.sort(), [old, oldEn].sort());
  for (const id of [young, full, other]) assert.equal(b.sessions.get(id).info.archived, false, id);
  assert.equal(b.sessions.get(gone).info.archived, true);
  // nothing is deleted: closing is the brain's archive
  assert.equal(b.sessions.size, 6);
  // and it runs at most once every ten minutes unless forced
  assert.deepEqual(await sweepOrphans(b.oc), []);
});

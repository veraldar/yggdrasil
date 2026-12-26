// GET /api/session reads the newest messages of each session, not every transcript whole, and one
// build at a time. 12-26 07:00Z: 20 builds in flight, 57 MB each, and the phone's root list hung on
// "…" because the brain answered nothing else meanwhile.
// The real route on a stand-in brain that answers `?last=` as root/src/main.rs list_messages does.
// Run: node --test lib/session-list-build.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { registerHooks } from 'node:module';
import { after, beforeEach, mock, test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@/lib/')) {
      return next(new URL(`./${spec.slice(6)}.ts`, import.meta.url).href, ctx);
    }
    if (spec === 'next/server') return next('next/server.js', ctx);
    if (
      /^\.\/[\w-]+(\/[\w-]+)*$/.test(spec) &&
      ctx.parentURL?.startsWith(new URL('./', import.meta.url).href)
    ) {
      return next(`${spec}.ts`, ctx);
    }
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (!url.endsWith('.json')) return next(url, ctx);
    return {
      format: 'module',
      source: `export default ${readFileSync(new URL(url), 'utf8')}`,
      shortCircuit: true,
    };
  },
});

// ---- the brain -------------------------------------------------------------------------------
const T0 = Date.now() - 3_600_000;
let deaf = false; // a brain from before `?last=`: answers whole
let bytes = 0; // of transcripts
let whole = []; // sessions read whole
let lists = 0; // GET /session
let building = 0; // transcript reads open now, per session
let most = 0;
let slowMs = 0;
let store = {};
let infos = [];
const brain = createServer(async (req, res) => {
  const u = new URL(req.url, 'http://brain');
  res.setHeader('content-type', 'application/json');
  if (u.pathname === '/session') {
    lists += 1;
    return res.end(JSON.stringify(infos));
  }
  if (u.pathname === '/root') return; // never answered
  const sid = /^\/session\/(ses_\w+)\/message$/.exec(u.pathname)?.[1];
  if (!sid) return res.end('null');
  if (sid === 'ses_main') most = Math.max(most, ++building);
  if (slowMs) await new Promise((ok) => setTimeout(ok, slowMs));
  const all = store[sid];
  const n = deaf ? 0 : Number(u.searchParams.get('last')) || 0;
  const at = n ? Math.max(0, all.length - n) : 0;
  if (!deaf) res.setHeader('x-transcript-at', at);
  if (at === 0) whole.push(sid);
  const body = JSON.stringify(all.slice(at));
  bytes += body.length;
  if (sid === 'ses_main') building -= 1;
  res.end(body);
});
await new Promise((ok) => brain.listen(0, '127.0.0.1', ok));
process.env.OPENCODE_URL = `http://127.0.0.1:${brain.address().port}`;
after(() => {
  brain.close();
  setImmediate(() => process.exit()); // the route's event-stream watchdog keeps trying
});
const { bustCache } = await import('./oc-cache.ts');
const route = await import('../app/api/session/route.ts');

let n = 0;
const msg = (role, text, meta, tool) => ({
  info: {
    id: `msg_${n}`,
    role,
    ...(meta ? { meta } : {}),
    time: { created: T0 + ++n, completed: T0 + n },
  },
  parts: [
    ...(tool ? [{ type: 'tool', tool: 'bash', state: { output: 'x'.repeat(3_000) } }] : []),
    ...(text ? [{ type: 'text', text }] : []),
  ],
});
const talk = (k) =>
  Array.from({ length: k }, (_, i) => [
    msg('user', `ask ${i}`),
    msg('assistant', `answer ${i}`, null, true),
  ]).flat();
const session = (id, title, msgs, over = {}) => {
  store[id] = msgs;
  const own = msgs.findLast((m) => m.info.role === 'user' && !m.info.meta);
  const user = over.remote ? T0 : own?.info.time.created || T0;
  infos.push({ id, title, agent: 'build', time: { created: T0, updated: T0 + n, user }, ...over });
};
beforeEach(() => {
  [deaf, bytes, whole, lists, building, most, slowMs] = [false, 0, [], 0, 0, 0, 0];
  store = {};
  infos = [];
  bustCache();
  session('ses_main', '[MAIN]', talk(600), { agent: 'coordinator' });
  session('ses_work', 'work', talk(100));
  session('ses_short', 'short', talk(2));
});
const list = async () => {
  const r = await route.GET();
  assert.equal(r.status, 200);
  return r.json();
};

test('a row says what the whole transcript says, for a fraction of its bytes', async () => {
  // reports after the owner's last word; the voice-switch line last; a run of tool steps with no
  // word in them; another root's session whose owner message is far back
  store.ses_work.push(
    ...Array.from({ length: 40 }, (_, i) => msg('user', `report ${i}?`, { auto: true }))
  );
  store.ses_work.push(msg('assistant', 'now in Vanta', { switch_line: true }));
  session('ses_tools', 'tools', [
    ...talk(3),
    ...Array.from({ length: 45 }, () => msg('assistant', '', null, true)),
  ]);
  session(
    'ses_proxy',
    'proxy',
    [...talk(3), ...Array.from({ length: 45 }, (_, i) => msg('assistant', `step ${i}`))],
    { remote: { root: 'loki', id: 'ses_r' } }
  );
  const tail = await list();
  const cost = bytes;
  assert.deepEqual([...new Set(whole)].sort(), ['ses_proxy', 'ses_short', 'ses_tools']);
  deaf = true;
  bytes = 0;
  bustCache();
  const full = await list();
  assert.deepEqual(tail, full);
  assert.equal(tail.find((s) => s.id === 'ses_main').msgs, 1200);
  assert.equal(tail.length, 5);
  assert.ok(cost < bytes / 4, `${cost} of ${bytes} bytes`);
});

test('polls that pile up while the list goes stale share a build: one at a time', async () => {
  slowMs = 60;
  const polls = [];
  for (let i = 0; i < 20; i++) {
    polls.push(list());
    bustCache(); // a run event of the brain's: live, one every few seconds
    await new Promise((ok) => setTimeout(ok, 5));
  }
  const rows = await Promise.all(polls);
  assert.equal(most, 1, 'builds in flight at once');
  assert.ok(lists <= 5, `${lists} builds for 20 polls`);
  assert.ok(rows.every((r) => r.length === 3));
});

test('a poll after a change never gets the answer from before it', async () => {
  slowMs = 40;
  const before = list();
  await new Promise((ok) => setTimeout(ok, 10));
  infos[1].title = 'renamed';
  bustCache();
  assert.equal((await list()).find((s) => s.id === 'ses_work').title, 'renamed');
  await before;
});

test('a build that fails fails its polls, and the next poll builds again', async () => {
  const good = infos;
  infos = null; // the brain answers null: the build throws
  const r = await Promise.all([route.GET(), route.GET()]);
  assert.deepEqual(
    r.map((x) => x.status),
    [500, 500]
  );
  infos = good;
  assert.equal((await list()).length, 3);
});

test('the root list says in the log that the brain did not answer', async () => {
  const { brainTree } = await import('./roots.ts');
  const warn = mock.method(console, 'warn', () => {});
  assert.deepEqual(await brainTree(), { home: null, roots: [] });
  const said = warn.mock.calls.map((c) => String(c.arguments[0]));
  warn.mock.restore();
  assert.ok(
    said.some((l) => /^\[slow\] \d{4}-.*GET \/root after [34]\d{3}ms \(TimeoutError\)$/.test(l)),
    said.join()
  );
});

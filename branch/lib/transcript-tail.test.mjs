// The messages route reads the TAIL of a transcript, and answers what it answered when it read it
// whole. 12-25: 27.8 MB of MAIN's transcript per poll, to send 77 KB.
// The real route (app/api/session/[id]/messages/route.ts) on a stand-in brain that answers `?from=`
// as root/src/main.rs list_messages does.
// Run: node --test lib/transcript-tail.test.mjs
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
const SID = 'ses_main';
let store = [];
let headers = {}; // more headers of a transcript answer
let old = false; // a brain that knows `from` but not x-transcript-at
let deaf = false; // a brain that knows neither
let reads = []; // [query, bytes] of every transcript read
const brain = createServer((req, res) => {
  const u = new URL(req.url, 'http://brain');
  res.setHeader('content-type', 'application/json');
  if (u.pathname === '/session') {
    return res.end(
      JSON.stringify([
        { id: SID, title: '[MAIN]', agent: 'coordinator' },
        { id: 'ses_work', title: 'work' },
      ])
    );
  }
  if (u.pathname === '/session/status') return res.end('{}');
  if (!/^\/session\/ses_\w+\/message$/.test(u.pathname)) return res.end('null');
  const internal = u.searchParams.get('internal') === '1';
  const seen = (m) => internal || m.info.meta?.internal !== true;
  const i = deaf ? -1 : store.findIndex((m) => m.info.id === u.searchParams.get('from'));
  const at = Math.max(0, i);
  if (!old && !deaf) res.setHeader('x-transcript-at', store.slice(0, at).filter(seen).length);
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  const body = JSON.stringify(store.slice(at).filter(seen));
  reads.push([u.search, body.length]);
  res.end(body);
});
await new Promise((ok) => brain.listen(0, '127.0.0.1', ok));
process.env.OPENCODE_URL = `http://127.0.0.1:${brain.address().port}`;
after(() => {
  brain.close();
  setImmediate(() => process.exit()); // the route's event-stream watchdog keeps trying
});

const { clearTranscripts, tailStart, OVERLAP } = await import('./transcript-tail.ts');
const route = await import('../app/api/session/[id]/messages/route.ts');

const T0 = Date.now() - 3_600_000;
let n = 0;
const user = (text, meta = { key: 'k12345678' }) => {
  const i = n++;
  return {
    info: { id: `msg_u${i}`, role: 'user', meta, time: { created: T0 + i } },
    parts: [{ type: 'text', text }],
  };
};
const reply = (to, text, over = {}) => {
  const i = n++;
  const time = { created: T0 + i, completed: T0 + i };
  const tool = {
    type: 'tool',
    tool: 'bash',
    state: { status: 'completed', input: { command: `ls ${i}` }, output: 'x'.repeat(4_000) },
  };
  return {
    info: { id: `msg_a${i}`, role: 'assistant', parentID: to.info.id, time, ...over },
    parts: [tool, { type: 'text', text }],
  };
};
/** `k` turns: the owner's and, between them, a session's report that MAIN hides from the phone */
function turns(k) {
  const out = [];
  for (let i = 0; i < k; i++) {
    const u =
      i % 3
        ? user(`report ${i}`, { from: { session: 'ses_work', title: 'work' } })
        : user(`ask ${i}`);
    out.push(u, reply(u, `answer ${i}`));
  }
  return out;
}
const get = async (q = '?limit=60', id = SID) => {
  const r = await route.GET(new Request(`https://hub.test/api/session/${id}/messages${q}`), {
    params: Promise.resolve({ id }),
  });
  const h = Object.fromEntries(
    ['x-total-count', 'x-run-state', 'x-peer-offline'].map((k) => [k, r.headers.get(k)])
  );
  return { status: r.status, rows: await r.json(), h };
};
/** the same poll with nothing kept: the whole transcript read, as before */
const whole = async (q, id) => {
  clearTranscripts();
  const r = await get(q, id);
  return r;
};
/** a poll from the copy equals a poll of the whole transcript; returns [its reads, its answer] */
async function same(q = '?limit=60', id = SID) {
  reads = [];
  const a = await get(q, id);
  const mine = [...reads];
  assert.deepEqual(a, await whole(q, id));
  return [mine, a];
}

beforeEach(() => {
  clearTranscripts();
  store = turns(400);
  headers = {};
  old = deaf = false;
  reads = [];
});

test('the second poll reads the tail only, and answers the same rows, total and run state', async () => {
  await get();
  const all = reads[0][1];
  const u = user('new question');
  store.push(u, reply(u, 'new answer'));
  const [mine, a] = await same();
  assert.equal(mine.length, 1);
  assert.match(mine[0][0], /^\?from=msg_/);
  assert.ok(mine[0][1] < all / 20, `${mine[0][1]} of ${all} B`);
  assert.equal(a.rows.at(-1).text, 'new answer');
  assert.equal(a.rows.length, 60);
});

test('a reply still open behind stacked prompts fills in at once', async () => {
  const u = user('a long job');
  const open = reply(u, 'half', { time: { created: Date.now() } });
  store.push(u, open);
  for (let i = 0; i < 45; i++) store.push(user(`stacked ${i}`));
  await get();
  open.parts[1].text = 'the whole answer';
  open.info.time.completed = Date.now();
  const [mine, a] = await same('?limit=200');
  assert.match(mine[0][0], /from=/);
  assert.ok(a.rows.some((m) => m.text === 'the whole answer'));
});

test('a pair written into the middle, or messages taken out: read whole at once', async () => {
  await get();
  const s = reply(user('x'), 'the roll-up summary');
  store.splice(300, 0, s);
  let [mine, a] = await same('?limit=0');
  assert.equal(mine.length, 2, 'the tail does not fit, then the whole');
  assert.ok(a.rows.some((m) => m.text === 'the roll-up summary'));
  await get();
  store.splice(100, 2);
  [mine] = await same('?limit=0');
  assert.equal(mine.length, 2);
  // the end cut off, the cursor with it: the brain answers whole
  await get();
  store = store.slice(0, 200);
  [mine] = await same('?limit=0');
  assert.equal(mine.length, 1);
});

test('a turn that became internal leaves the transcript', async () => {
  await get();
  store.at(-30).info.meta = { internal: true };
  await same('?limit=0');
  await get();
  store.at(-OVERLAP).info.meta = { ...store.at(-OVERLAP).info.meta, internal: true }; // the cursor itself
  await same('?limit=0');
});

test('an old message that changed in place is seen within five minutes', async () => {
  mock.timers.enable({ apis: ['Date'], now: Date.now() });
  try {
    await get();
    store[1].parts[1].text = 'changed long after';
    mock.timers.tick(5 * 60_000 + 1);
    const [mine, a] = await same('?limit=0');
    assert.equal(mine[0][0], '');
    assert.ok(a.rows.some((m) => m.text === 'changed long after'));
  } finally {
    mock.timers.reset();
  }
});

test('a reply far back keeps its turn, a resent turn its original (both older than the tail)', async () => {
  const asked = user('the owner asked');
  const orig = user('typed by the owner');
  store.push(asked, orig, ...turns(60));
  await get('?limit=0', 'work');
  store.push(reply(asked, 'late reply'), user('typed by the owner', { resent_of: orig.info.id }));
  const [mine, a] = await same('?limit=0', 'work');
  assert.match(mine[0][0], /from=/);
  assert.equal(a.rows.at(-1).auto, undefined, "still the owner's own");
  assert.equal(a.rows.at(-2).parent, asked.info.id);
});

test('the full log has its own copy: internal turns and tool calls', async () => {
  store.splice(-10, 0, reply(user('i'), 'internal work', { meta: { internal: true } }));
  await get('?limit=60&log=1');
  await get();
  store.push(reply(user('z'), 'more'));
  const [mine, a] = await same('?limit=60&log=1');
  assert.match(mine[0][0], /from=.*internal=1/);
  assert.ok(a.rows.some((m) => m.text === 'internal work' && m.internal));
  assert.match(a.rows.at(-1).log[0], /^bash → "ls \d+"/);
  await same();
});

test('a brain without x-transcript-at, or without `from`: the same answers', async () => {
  for (const set of [() => (old = true), () => (deaf = true)]) {
    old = deaf = false;
    set();
    clearTranscripts();
    await get();
    store.push(reply(user('q'), `more ${old}`));
    const [mine] = await same();
    assert.equal(mine.length, 1);
  }
});

test("another root's last known copy still says so", async () => {
  await get();
  headers = { 'x-peer-offline': '61000' };
  const [mine, a] = await same();
  assert.match(mine[0][0], /from=/);
  assert.equal(a.h['x-peer-offline'], '61000');
  assert.match(a.h['x-run-state'], /offline$/);
});

test('polls that overlap each answer a transcript that is whole', async () => {
  await get();
  const answers = await Promise.all(
    Array.from({ length: 12 }, async (_, i) => {
      const u = user(`burst ${i}`);
      store.push(u, reply(u, `burst answer ${i}`));
      return get('?limit=0');
    })
  );
  for (const a of answers) assert.equal(new Set(a.rows.map((m) => m.id)).size, a.rows.length);
  await same('?limit=0');
});

test('debris of a crash far back does not hold the tail', () => {
  store[2 * 10 + 1].info.time.completed = undefined;
  assert.equal(tailStart(store), store.length - OVERLAP);
  assert.equal(tailStart(store.slice(0, 5)), 0);
});

// The stall watchdog may count only the silence it was there to hear. 12-25/26 (friction 9068): it
// counted from the app's boot, but listens only from the first page request on. Opened 28 minutes
// after a boot, it cut every working session that sent no event in its first 30 seconds ("no events
// for 1687s"): 8 cuts in 6 sessions in one day.
// A real event stream over HTTP from a fake brain; only the clock is mocked, and the test calls each scan.
// Run: node --test lib/oc-watchdog.test.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, mock, test } from 'node:test';

const MIN = 60_000;
const SCAN = 30_000;
const LIB = new URL('./', import.meta.url).href;

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'next/server') return next('next/server.js', ctx);
    if (spec.startsWith('@/lib/')) return next(`${LIB}${spec.slice(6)}.ts`, ctx);
    // the app's own extensionless imports (next's bundler resolves them)
    if (/^\.\.?\//.test(spec) && !/\.\w+$/.test(spec) && ctx.parentURL?.startsWith(LIB)) {
      return next(`${spec}.ts`, ctx);
    }
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (!url.endsWith('.json')) return next(url, ctx);
    return next(url, { ...ctx, importAttributes: { type: 'json' } });
  },
});

const busy = {}; // what the fake brain says it is running
const aborted = [];
const cuts = []; // what each abort said
const streams = [];
let down = false; // the brain refuses its event stream
let refused = 0;
let asked = 0; // GET /session/status: one as a stream connects, one per scan
const brain = createServer((req, res) => {
  if (req.url === '/event' && down) {
    refused++;
    res.writeHead(503).end();
    return;
  }
  if (req.url === '/event') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: {"type":"server.connected"}\n\n');
    streams.push(res);
    return;
  }
  const abort = /^\/session\/(\w+)\/abort$/.exec(req.url);
  if (abort) {
    aborted.push(abort[1]);
    let body = '';
    req.on('data', (c) => (body += c)).on('end', () => cuts.push(body ? JSON.parse(body) : null));
  }
  if (req.url === '/session/status') asked++;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(req.url === '/session/status' ? busy : {}));
});
await new Promise((ok) => brain.listen(0, '127.0.0.1', ok));

// the app keeps .diag and .oc-live.json in its cwd: a folder of our own
const T0 = Date.now();
const cwd = mkdtempSync(path.join(tmpdir(), 'oc-watchdog-test-'));
process.chdir(cwd);
// a run of the process before this one, restored at boot (lib/oc-live.ts)
writeFileSync('.oc-live.json', JSON.stringify({ ses_restored: T0 - 14 * MIN }));
process.env.OPENCODE_URL = `http://127.0.0.1:${brain.address().port}`;
process.env.YGG_DOOR_TOKEN = 'test';
delete process.env.OC_STALL_MS;

const until = async (what, ok) => {
  for (let i = 0; i < 500; i++) {
    if (ok()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail(`timed out: ${what}`);
};
// the watchdog's own 30 s timer, taken over: a scan is awaited to its end, never guessed at
let scan;
const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (fn, ms, ...a) => {
  if (ms !== SCAN) return realSetInterval(fn, ms, ...a);
  scan = fn;
  return { unref() {} };
};
/** Time passes one scan at a time. */
const pass = async (ms) => {
  for (let t = 0; t < ms; t += SCAN) {
    mock.timers.tick(SCAN);
    await scan();
  }
};
const say = async (sid) => {
  streams.at(-1).write(`data: {"type":"message.part.updated","sessionID":"${sid}"}\n\n`);
  await until(`the event of ${sid} is heard`, () => lastEventAt(sid) === Date.now());
};

mock.timers.enable({ apis: ['Date'], now: T0 });
const { ensureWatchdog, lastEventAt } = await import('./oc-watchdog.ts'); // the app boots
const { liveSids } = await import('./oc-live.ts');
assert.deepEqual(liveSids(), ['ses_restored']); // read from disk now, at boot

after(() => {
  mock.timers.reset();
  for (const s of streams) s.destroy();
  brain.close();
  setImmediate(() => process.exit()); // the reconnect loop would dial the closed brain forever
});

test('armed 20 min after boot: runs that are merely quiet are not cut', async () => {
  busy.ses_quiet = { type: 'busy' };
  busy.ses_restored = { type: 'busy' };
  mock.timers.tick(20 * MIN);
  ensureWatchdog(); // the first page request
  await until('the event stream is up', () => asked === 1);
  await pass(MIN);
  assert.deepEqual(aborted, []);
});

test('a run silent for the whole limit while the watchdog listens is still cut, once', async () => {
  await pass(5 * MIN);
  await say('ses_restored'); // this one works
  await pass(3.5 * MIN);
  assert.deepEqual(aborted, [], '9.5 min of silence heard: inside the limit');
  await pass(1.5 * MIN);
  assert.deepEqual(aborted, ['ses_quiet'], '11 min of silence heard: wedged');
  await pass(MIN);
  assert.deepEqual(aborted, ['ses_quiet'], 'never cut again without new events');
  // R1227-12: the brain must tell this cut from the owner's Stop, or the message is never sent again
  await until('the abort is read whole', () => cuts.length === 1);
  assert.equal(cuts[0]?.by, 'watchdog');
  assert.match(cuts[0].reason, /^no events for 6\d\ds$/);
});

test('silence while the stream was down is not counted either', async () => {
  delete busy.ses_quiet;
  aborted.length = 0;
  busy.ses_gap = { type: 'busy' };
  await say('ses_gap');
  await say('ses_restored');
  down = true; // what the runs send from here on is lost
  streams[0].destroy();
  await until('the watchdog saw the stream drop', () => refused > 0);
  mock.timers.tick(12 * MIN);
  const n = asked;
  down = false;
  await until('the stream is back', () => asked > n);
  await pass(MIN);
  assert.deepEqual(aborted, []);
});

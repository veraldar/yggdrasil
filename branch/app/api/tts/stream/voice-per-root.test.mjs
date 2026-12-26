// Each root speaks in its own voice (skin-spec §13): what the speech server is asked for, per root and choice.
// Run: node --test app/api/tts/stream/voice-per-root.test.mjs   (a fake brain and a fake door on loopback)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { beforeEach, test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'next/server') return next('next/server.js', ctx);
    if (spec.startsWith('@/lib/')) return next(new URL(`../../../../lib/${spec.slice(6)}.ts`, import.meta.url).href, ctx);
    return next(spec, ctx);
  },
});

const serve = async (h) => {
  const s = http.createServer(h);
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  s.unref();
  return `http://127.0.0.1:${s.address().port}`;
};

const KOKORO = 'mlx-community/Kokoro-82M-bf16';
const ELISE = 'thaddeusk/Qwen3-TTS-12Hz-1.7B-Elise-v2';
const ALL = [
  ...['af_heart', 'af_bella', 'am_michael', 'am_fenrir', 'am_onyx'].map((id) => ({ id, lang: 'en', model: KOKORO, lang_code: 'a' })),
  ...['bf_emma', 'bm_george'].map((id) => ({ id, lang: 'en', model: KOKORO, lang_code: 'b' })),
  { id: 'elise', lang: 'fr', model: ELISE, lang_code: 'french' },
  { id: 'ff_siwis', lang: 'fr', model: KOKORO, lang_code: 'f' },
];
let brain; // {home, thor, loki, delay, down, reads}
let door; // {voices, complete, route, refuse, spoken[], asked}
const OC = await serve((req, res) => {
  brain.reads++;
  if (brain.down) return res.destroy();
  const root = (id, name, voice) => ({ id, name, ...(voice === undefined ? {} : { voice, voice_rev: 1 }) });
  const body = JSON.stringify({ name: 'omarchy', ...(brain.home === undefined ? {} : { voice: brain.home }), roots: [root('thor-2', 'thor', brain.thor), root('loki', 'loki', brain.loki)] });
  setTimeout(() => res.end(body), brain.delay);
});
const TTS = await serve(async (req, res) => {
  if (req.url === '/audio/voices') {
    door.asked++;
    if (!door.route) return res.writeHead(404).end('{"error":"not found"}');
    return res.end(JSON.stringify({ complete: door.complete, voices: door.voices }));
  }
  let raw = '';
  for await (const c of req) raw += c;
  door.spoken.push({ raw, at: performance.now(), ...JSON.parse(raw) });
  if (door.refuse.includes(JSON.parse(raw).voice)) return res.writeHead(500).end('no such voice');
  res.writeHead(200, { 'X-Sample-Rate': '24000' }).end(Buffer.alloc(4800));
});
Object.assign(process.env, { OPENCODE_URL: OC, SPEACHES_URL: TTS, TTS_MODEL_FR: ELISE, TTS_VOICE_FR: 'elise' });
const scratch = fs.mkdtempSync(path.join(os.homedir(), '.cache', 'tts-voice-test-'));
process.chdir(scratch); // .diag
process.on('exit', () => fs.rmSync(scratch, { recursive: true, force: true }));
const { POST } = await import('./route.ts');
const V = await import('../../../../lib/voices.ts');
const R = await import('../../../../lib/voice-of-root.ts');
const metrics = [];
console.log = (a) => String(a).startsWith('[tts-metrics]') && metrics.push(JSON.parse(String(a).slice(14)));
console.warn = () => {};

beforeEach(() => {
  brain = { home: {}, thor: {}, loki: undefined, delay: 0, down: false, reads: 0 };
  door = { voices: ALL, complete: true, route: true, refuse: [], spoken: [], asked: 0 };
  V.resetVoices();
  R.resetChoices();
});
const say = async (body = {}) => {
  const r = await POST(new Request('http://x/', { method: 'POST', body: JSON.stringify({ text: 'All green.', lang: 'en', ...body }) }));
  await r.arrayBuffer();
  const s = door.spoken.at(-1);
  return { status: r.status, said: r.headers.get('X-Tts-Voice'), voice: s?.voice, model: s?.model, code: s?.lang_code, speed: s?.speed, raw: s?.raw };
};

test('V1 nothing chosen: the request is the previous release\'s, byte for byte, and no voice is named', async () => {
  // written down from 1243fefe's route
  const tail = '"temperature":0.2,"top_k":20,"repetition_penalty":1.3,"streaming_interval":4';
  const en = `{"model":"${KOKORO}","voice":"af_heart","lang_code":"a",${tail},"input":"All green.","frames":true}`;
  const look = `{"model":"${KOKORO}","voice":"am_onyx","speed":0.95,"lang_code":"a",${tail},"input":"All green."}`;
  const fr = `{"model":"${ELISE}","voice":"elise","lang_code":"french",${tail},"seed":3,"input":"All green."}`;
  for (const root of [undefined, 'thor-2', 'loki', 'nobody', '../x', 7]) {
    let r = await say({ frames: true, root });
    assert.equal(r.raw, en, String(root));
    assert.equal(r.said, null);
    r = await say({ voice: 'am_onyx', speed: 0.95, root });
    assert.equal(r.raw, look, 'a worn look keeps its voice while nobody chose one');
    assert.equal((await say({ lang: 'fr', seed: 3, root })).raw, fr);
  }
  assert.equal(door.asked, 0, 'and the speech server is asked nothing new');
  assert.ok(metrics.every((m) => !('voice' in m) && !('root' in m)));
});

test('a root speaks in its own voice, by its id or its name; British brings its own language code', async () => {
  brain.thor = { en: 'bf_emma' };
  for (const root of ['thor-2', 'thor'])
    assert.deepEqual([(await say({ root })).voice, door.spoken.at(-1).lang_code, door.spoken.at(-1).model], ['bf_emma', 'b', KOKORO]);
  const r = await say({ root: 'thor-2', sid: 'm1' });
  assert.equal(r.said, 'bf_emma');
  const m = metrics.find((x) => x.sid === 'm1');
  assert.deepEqual([m.root, m.voice], ['thor-2', 'bf_emma']);
  assert.equal((await say({ root: 'loki' })).voice, 'af_heart');
  assert.equal((await say()).voice, 'af_heart');
  assert.equal((await say({ root: 'thor-2', lang: 'fr' })).voice, 'elise', 'a language it did not choose is home\'s');
});

test('a root with none, an older root and an unknown root speak in home\'s voice', async () => {
  brain.home = { en: 'am_michael', fr: 'ff_siwis' };
  for (const root of [undefined, 'thor-2', 'loki', 'nobody', 'omarchy']) {
    assert.equal((await say({ root })).voice, 'am_michael', String(root));
    const fr = await say({ root, lang: 'fr' });
    assert.deepEqual([fr.voice, fr.model, fr.code], ['ff_siwis', KOKORO, 'f']);
  }
});

test('a choice wins over the worn skin look, and the look\'s speed goes with its voice', async () => {
  brain.thor = { en: 'bf_emma' };
  const r = await say({ root: 'thor-2', voice: 'am_onyx', speed: 0.9 });
  assert.deepEqual([r.voice, r.speed], ['bf_emma', undefined]);
  assert.deepEqual([(await say({ voice: 'am_onyx', speed: 0.9 })).voice, door.spoken.at(-1).speed], ['am_onyx', 0.9]);
});

test('V7 a voice that is gone or unknown is home\'s; the server is never asked for it; it returns with the voice', async () => {
  brain.thor = { en: 'bf_emma' };
  brain.home = { en: 'am_michael' };
  door.voices = ALL.filter((v) => v.id !== 'bf_emma');
  assert.equal((await say({ root: 'thor-2' })).voice, 'am_michael');
  brain.thor = { en: 'no_such' };
  R.resetChoices();
  assert.equal((await say({ root: 'thor-2' })).voice, 'am_michael');
  brain.home = { en: 'gone_too' };
  R.resetChoices();
  const r = await say({ root: 'thor-2' });
  assert.deepEqual([r.voice, r.said], ['af_heart', null]);
  assert.ok(!door.spoken.some((s) => ['bf_emma', 'no_such', 'gone_too'].includes(s.voice)));
  brain.thor = { en: 'bf_emma' };
  door.voices = ALL;
  R.resetChoices();
  V.resetVoices();
  assert.equal((await say({ root: 'thor-2' })).voice, 'bf_emma');
});

test('V7 an incomplete or failed list keeps the last complete one', async () => {
  let t = 0;
  const now = () => t;
  assert.equal((await V.voicesOffered(4000, now)).length, 8);
  for (const broken of [() => (door.complete = false), () => (door.voices = null)]) {
    broken();
    door.voices &&= [];
    t += V.FRESH_MS + 1;
    assert.equal((await V.voicesOffered(4000, now)).length, 8);
  }
  door = { ...door, complete: true, voices: ALL.slice(0, 1) };
  t += V.FRESH_MS + 1;
  assert.deepEqual((await V.voicesOffered(4000, now)).map((v) => v.id), ['af_heart']);
});

test('a speech server without the voices route: the fixed short list, and a refused voice is said in today\'s', async () => {
  door.route = false;
  brain.thor = { en: 'bf_emma', fr: 'ff_siwis' };
  assert.deepEqual((await V.voicesOffered()).map((v) => v.id), V.SHORT.map((v) => v.id));
  assert.deepEqual([(await say({ root: 'thor-2' })).voice, door.spoken.at(-1).lang_code], ['bf_emma', 'b']);
  door.refuse = ['bf_emma'];
  const r = await say({ root: 'thor-2' });
  assert.deepEqual([r.status, r.voice, r.said], [200, 'af_heart', null]);
  brain.thor = { en: 'no_such' };
  R.resetChoices();
  assert.equal((await say({ root: 'thor-2' })).voice, 'af_heart');
});

test('hear it: any voice on offer, saved or not; one that is not on offer is refused', async () => {
  assert.equal((await say({ sample: 'bm_george' })).voice, 'bm_george');
  assert.equal((await say({ sample: 'elise', lang: 'fr' })).voice, 'elise');
  const n = door.spoken.length;
  for (const b of [{ sample: 'am_onyx' }, { sample: 'elise' }, { sample: 7 }, { sample: '' }]) assert.equal((await say(b)).status, 400);
  assert.equal(door.spoken.length, n);
});

test('V7 a save made through the other app process is heard after 5 s, and at once through this one', async () => {
  assert.equal((await say({ root: 'thor-2' })).voice, 'af_heart');
  brain.thor = { en: 'bf_emma' };
  R.choiceSaved();
  assert.equal((await say({ root: 'thor-2' })).voice, 'bf_emma');
  let t = 1e13;
  await R.voiceOfRoot('thor-2', 'en', () => t);
  brain.thor = { en: 'am_fenrir' };
  t += R.KEEP_MS + 1;
  assert.equal((await R.voiceOfRoot('thor-2', 'en', () => t)).id, 'am_fenrir', 'the old copy is not used while a fresh one is on its way');
});

test('V11 a slow or dead brain: the speech server is asked after 500 ms at most, in the last known voice or today\'s', async () => {
  brain.thor = { en: 'bf_emma' };
  brain.delay = 2000;
  let t0 = performance.now();
  assert.equal((await say({ root: 'thor-2' })).voice, 'af_heart', 'none known yet: today\'s');
  assert.ok(door.spoken.at(-1).at - t0 < 700, `asked after ${door.spoken.at(-1).at - t0} ms`);
  R.resetChoices();
  brain.delay = 0;
  await say({ root: 'thor-2' });
  R.choiceSaved(); // the copy is old
  brain.delay = 2000;
  t0 = performance.now();
  assert.equal((await say({ root: 'thor-2' })).voice, 'bf_emma', 'the last known voice');
  const took = door.spoken.at(-1).at - t0;
  assert.ok(took > 400 && took < 700, `asked after ${took} ms`);
  R.resetChoices();
  brain.down = true;
  const r = await say({ root: 'thor-2' });
  assert.deepEqual([r.status, r.voice], [200, 'af_heart']);
});

test('V11 the choice adds at most 30 ms at the median over 50 replies, each with the copy expired', async () => {
  brain.thor = { en: 'bf_emma' };
  await say({ root: 'thor-2' });
  const took = [];
  for (let i = 0; i < 50; i++) {
    R.choiceSaved();
    const t0 = performance.now();
    await say({ root: 'thor-2' });
    took.push(door.spoken.at(-1).at - t0);
  }
  took.sort((a, b) => a - b);
  assert.ok(took[25] <= 30, `median ${took[25].toFixed(1)} ms`);
});

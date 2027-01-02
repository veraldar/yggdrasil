// The words of the models page (lib/models-view.ts). Run: node --test lib/models-view.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fitsWord, gb, memoryLine, modelLine, modelName, normalizeServers, perfNote, normalizeThinking, perfRows, placeLine, split, thinkNote, thinkOrder, thinkWord } from './models-view.ts';

const G = 2 ** 30;
const [mac] = normalizeServers({
  servers: [
    {
      kind: 'omlx', host: '192.168.50.1:8000', place: 'lan', names: ['upstream', 'Mac oMLX'], error: null,
      memory: { used: 34 * G, max: 78 * G },
      speed: { read_tps: 912.4, write_tps: 43.2, requests: 120, since_s: 7200, loads: 3 },
      busy: { active: 1, waiting: 2 },
      models: [
        { id: 'qwen4-35b-4bit', alias: 'qwen4-35b-uncensored', loaded: true, used: true, size: 21 * G, type: 'llm', context: 262144, load_s: 10 },
        { id: 'small-9b', loaded: false, size: 6 * G, load_s: 3.2, fits: 'now' },
        { id: 'big-120b', loaded: false, size: 90 * G, load_s: 120, fits: 'no' },
        { id: 'half', loaded: false, loading: true, size: G },
      ],
    },
  ],
});

test('what is loaded (or loading) and what could be are two lists', () => {
  const s = split(mac);
  assert.deepEqual([s.loaded, s.could, s.rest].map((l) => l.map((m) => m.id)), [['qwen4-35b-4bit', 'half'], ['small-9b', 'big-120b'], []]);
  // a server that only lists names claims neither
  assert.equal(split({ ...mac, models: [{ id: 'm', loaded: null }] }).rest.length, 1);
});

test('a model line: type, size, context, load time', () => {
  assert.equal(modelName(mac.models[0]), 'qwen4-35b-uncensored');
  assert.equal(modelLine(mac.models[0]), 'llm · 21 GB · 256k context · loads in about 10 s');
  assert.equal(modelLine(mac.models[2]), '90 GB', 'one that never fits has no load time');
  assert.equal(modelLine({ ...mac.models[2], fits: 'room' }), '90 GB · loads in about 2 min');
  assert.equal(modelLine({ id: 'tts', loaded: true, load_s: 0.2 }), 'loads in under 1 s');
  assert.equal(modelLine(mac.models[3]), '1 GB · loading now');
  assert.equal(modelLine({ id: 'x', loaded: null }), '');
  assert.equal(modelLine({ id: 'q', loaded: true, context: 1048576 }), '1M context');
  assert.deepEqual(['now', 'room', 'no', null].map((fits) => fitsWord({ id: 'x', loaded: false, fits })), ['fits now', 'needs room', 'too large', '']);
});

test('perf: only what the server said', () => {
  assert.deepEqual(perfRows(mac), [['memory', '34 GB of 78 GB'], ['writes', '43 tokens/s'], ['reads', '912 tokens/s'], ['now', '1 running · 2 waiting']]);
  assert.equal(perfNote(mac), 'speed is the average of all its models in the last 2 h (120 calls); load times are worked out from 3 measured loads');
  assert.deepEqual(perfRows({ ...mac, memory: null, speed: null, busy: null }), []);
  assert.equal(perfNote({ ...mac, speed: null }), '');
  assert.match(perfNote({ ...mac, speed: { write_tps: 40, loads: 0 } }), /no load measured yet$/);
  assert.deepEqual(perfRows({ ...mac, memory: { used: 0, max: 78 * G }, speed: null, busy: { active: 0, waiting: 0 } }), [['memory', '0 GB of 78 GB'], ['now', 'idle']]);
});

test('sizes, places, and a brain that answers something else', () => {
  assert.deepEqual([gb(1.5 * G), gb(20 * G), gb(300 * 2 ** 20), gb(50 * 2 ** 20), gb(0), gb(null)], ['1.5 GB', '20 GB', '0.3 GB', '50 MB', '', '']);
  assert.equal(placeLine(mac, 'net'), 'another computer on this network');
  assert.equal(placeLine({ ...mac, place: 'local' }, 'hub'), 'on hub itself');
  for (const raw of [null, {}, { servers: 'x' }, { servers: [null] }]) assert.deepEqual(normalizeServers(raw), []);
  assert.deepEqual(normalizeServers({ servers: [{ host: 'h' }] })[0].models, []);
});

test('how long MAIN thinks: the words, and a brain that has no such setting', () => {
  const levels = [{ id: 'high', tokens: null }, { id: 'medium', tokens: 1024 }, { id: 'low', tokens: 300 }, { id: 'off', tokens: null }];
  const at = (level, settable = true) => normalizeThinking({ thinking: { level, settable, levels } });
  assert.deepEqual(levels.map((l) => thinkWord(l.id)), ['long', 'medium', 'short', 'off']);
  assert.equal(thinkNote(at('low')), 'it thinks for up to 300 tokens, then it answers');
  assert.equal(thinkNote(at('medium')), 'it thinks for up to 1,024 tokens, then it answers');
  assert.match(thinkNote(at('high')), /^no limit/);
  assert.match(thinkNote(at('off')), /answers are worse$/);
  assert.match(thinkNote(at('low', false)), /takes no thinking level/, 'a level that is not sent is never claimed');
  assert.deepEqual(thinkOrder([...levels, { id: 'auto' }]).map((l) => l.id), ['off', 'low', 'medium', 'high', 'auto']);
  assert.match(thinkNote(at('auto')), /ask and start nothing$/);
  assert.equal(normalizeThinking({ servers: [] }), null);
});

test('memory in one line: what is in it, of what the server allows now', () => {
  assert.equal(memoryLine({ used: 34 * G, max: 55 * G }), '34 of 55 GB in use');
  assert.equal(memoryLine({ used: 0, max: 55 * G }), '0 of 55 GB in use');
  assert.equal(memoryLine({ used: 2 * G }), '2 GB in use');
  assert.equal(memoryLine(null), '');
});

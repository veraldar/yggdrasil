// Models by use (lib/uses.ts): one name per model, one line per server, what a model is used for. Run: node --test lib/uses.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  address,
  decisionState,
  hostname,
  mergeProviders,
  normalizeUseDetail,
  normalizeUses,
  offerOf,
  roomsOf,
  sameModel,
  scoreLine,
  shortName,
  shownName,
  sttNow,
  takesLine,
  usedFor,
  voiceNow,
  whereLine,
} from './uses.ts';

const G = 2 ** 30;

test('the three spellings of Kokoro are one model', () => {
  const spellings = ['mlx-community/Kokoro-82M-bf16', 'Kokoro-82M-bf16', 'mlx-community--Kokoro-82M-bf16', 'omlx/Kokoro-82M-bf16'];
  for (const a of spellings) for (const b of spellings) assert.ok(sameModel(a, b), `${a} = ${b}`);
  assert.deepEqual([...new Set(spellings.map(shortName))], ['Kokoro-82M-bf16']);
  assert.ok(!sameModel('Kokoro-82M-bf16', 'Kokoro-82M-4bit'), 'another build is another model');
  assert.ok(!sameModel('', ''), 'no name is no model');
});

test('two models with one short name keep the whole id', () => {
  const ids = ['mlx-community/parakeet-tdt', 'nvidia/parakeet-tdt', 'mlx-community/whisper'];
  assert.equal(shownName(ids[0], ids), 'mlx-community/parakeet-tdt');
  assert.equal(shownName(ids[1], ids), 'nvidia/parakeet-tdt');
  assert.equal(shownName(ids[2], ids), 'whisper');
  // one model under two spellings is not two
  assert.equal(shownName('mlx-community--Kokoro', ['mlx-community/Kokoro', 'Kokoro']), 'Kokoro');
});

const MAC = { host: '192.168.50.1:8000', names: ['upstream', 'Mac oMLX'] };
const use = (id, runs, over = {}) => ({ id, model: null, runs, provider: 'omlx', provider_name: 'Mac oMLX', runs_on: 'the Mac', place: 'lan', ...over });
const voices = {
  on: true,
  host: '192.168.50.1', // the speech server: port 8001, the text server answers on 8000
  voices: [{ id: 'af_heart', lang: 'en', model: 'mlx-community/Kokoro-82M-bf16' }],
  today: { en: 'af_heart', fr: 'elise' },
  models: { en: 'mlx-community/Kokoro-82M-bf16', fr: 'mlx-community/Qwen3-TTS-Elise' },
  home: {},
  own: {},
  stt: { env: 'mlx-community/Qwen3-ASR-1.7B-8bit', room: null, chosen: null },
};
const ctx = (over = {}) => ({
  uses: [use('main', 'omlx/qwen4'), use('decision', 'omlx/qwen4'), use('card', 'omlx/qwen4'), use('stt', '', { provider: '' })],
  hosts: { omlx: '192.168.50.1:8000', yggdrasil: '192.168.50.1:8000' },
  voices,
  root: 'omarchy',
  isHome: true,
  ...over,
});

test('port 8001 counts for the Mac: the speech models of the server are used', () => {
  assert.equal(usedFor(MAC, { id: 'Kokoro-82M-bf16' }, ctx()), 'used for: text to voice, english');
  assert.equal(usedFor(MAC, { id: 'Qwen3-ASR-1.7B-8bit' }, ctx()), 'used for: voice to text');
  assert.equal(usedFor(MAC, { id: 'mlx-community--Qwen3-TTS-Elise' }, ctx()), 'used for: text to voice, français');
  // a speech server on another computer is not this one
  assert.equal(usedFor(MAC, { id: 'Kokoro-82M-bf16' }, ctx({ voices: { ...voices, host: '10.0.0.5' } })), 'not used by omarchy');
  // 127.0.0.1 on a joined root is that root's own computer, not home's
  const local = { host: '127.0.0.1:8000', names: ['local'] };
  const loop = { ...voices, host: '127.0.0.1' };
  assert.equal(usedFor(local, { id: 'Kokoro-82M-bf16' }, ctx({ voices: loop, isHome: false, root: 'loki', uses: [] })), 'not used by loki');
  assert.equal(usedFor(local, { id: 'Kokoro-82M-bf16' }, ctx({ voices: loop, uses: [] })), 'used for: text to voice, english');
});

test('a model says its jobs, and one with none "not used by <root>"', () => {
  const qwen = { id: 'mlx-community--qwen4-long-name', alias: 'qwen4', used: true };
  // the jobs that follow MAIN are MAIN's line
  assert.equal(usedFor(MAC, qwen, ctx()), 'used for: text, MAIN');
  const own = ctx({ uses: [use('main', 'omlx/qwen4'), use('decision', 'omlx/elephant-1-9B', { model: 'omlx/elephant-1-9B' }), use('card', 'omlx/elephant-1-9B')] });
  assert.equal(usedFor(MAC, { id: '0x36--elephant-1-9B' }, own), 'used for: decisions · card summaries');
  assert.equal(usedFor(MAC, { id: 'bge-small' }, ctx()), 'not used by omarchy');
  assert.equal(usedFor(MAC, { id: 'bge-small', used: true }, ctx()), 'used by its sessions');
  // the same name on another server is not this one
  assert.equal(usedFor({ host: '10.0.0.9:11434', names: ['old box'] }, qwen, ctx({ voices: null })), 'used by its sessions');
});

test('one server saved twice is one line, under the saved name', () => {
  const env = { id: 'yggdrasil', name: 'upstream', env: true, sameAs: null };
  const mac = { id: 'omlx', name: 'Mac oMLX', env: false, sameAs: 'yggdrasil' };
  const other = { id: 'openrouter', name: 'openrouter', env: false, sameAs: null };
  assert.deepEqual(mergeProviders([env, mac, other]).map((l) => [l.p.name, l.twin]), [['Mac oMLX', 'yggdrasil'], ['openrouter', null]]);
  // another key is another account: the brain says no sameAs, and both stay
  assert.equal(mergeProviders([env, { ...mac, sameAs: null }]).length, 2);
  // a brain from before sameAs: both stay
  assert.equal(mergeProviders([env, { id: 'omlx', name: 'Mac oMLX' }]).length, 2);
});

test('the decision says whether it runs: only when MAIN thinks auto', () => {
  assert.equal(decisionState('auto'), 'on: MAIN thinks auto');
  assert.equal(decisionState('high'), 'off: MAIN thinks “long”');
  assert.equal(decisionState(''), '');
});

test('what a pick says: measured or time only, and what loading takes', () => {
  assert.equal(scoreLine({ id: 'a', right: 26, of: 30, ms: 700 }), 'right 26 of 30 · 0.7 s');
  assert.equal(scoreLine({ id: 'a', ms: 812 }), '0.8 s');
  assert.equal(scoreLine({ id: 'a' }), '');
  assert.equal(takesLine({ id: 'a', loaded: false, size: 5 * G }), 'takes 5 GB more');
  assert.equal(takesLine({ id: 'a', loaded: false, size: 5 * G, fits: 'room' }), 'takes 5 GB more · another model has to leave first');
  assert.equal(takesLine({ id: 'a', loaded: true, size: 5 * G }), '');
  assert.equal(takesLine({ id: 'a', loaded: false, size: 90 * G, fits: 'no' }), 'too large for this server');
});

test('the picked offer: its own id first, else the model under another name', () => {
  const offers = [{ id: 'omlx/qwen4', name: 'qwen4' }, { id: 'omlx/elephant', name: 'elephant' }, { id: 'other/elephant', name: 'elephant' }];
  assert.equal(offerOf(offers, 'other/elephant').id, 'other/elephant');
  assert.equal(offerOf(offers, 'qwen4').id, 'omlx/qwen4');
  assert.equal(offerOf(offers, 'pokka-mini'), undefined);
  assert.equal(offerOf(offers, null), undefined);
});

test('the brain’s answers: the list, and one use with its offers', () => {
  const list = normalizeUses({ root: 'omarchy', main: 'omlx/qwen4', level: 'auto', uses: [{ id: 'main', model: 'omlx/qwen4', runs: 'omlx/qwen4' }, { id: 'stt', model: null, runs: null }] });
  assert.equal(list.level, 'auto');
  assert.deepEqual(list.uses.map((u) => [u.id, u.model, u.runs]), [['main', 'omlx/qwen4', 'omlx/qwen4'], ['stt', null, '']]);
  assert.equal(normalizeUses({ error: 'no' }), null);
  // GET …/uses/<use> is the row itself with main, level and offers beside it
  const one = normalizeUseDetail({ id: 'decision', model: null, runs: 'omlx/qwen4', provider_name: 'Mac oMLX', root: 'omarchy', main: 'omlx/qwen4', level: 'high', offers: [{ id: 'omlx/qwen4' }, { nope: 1 }] }, 'decision');
  assert.equal(one.use.provider_name, 'Mac oMLX');
  assert.deepEqual([one.main, one.level, one.offers.length], ['omlx/qwen4', 'high', 1]);
  assert.equal(normalizeUseDetail({ id: 'card' }, 'decision'), null);
});

test('voices: a root’s own, else home’s, else the default; the voice decides the model', () => {
  const d = {
    ...voices,
    voices: [{ id: 'af_heart', lang: 'en', model: 'kokoro' }, { id: 'bf_emma', lang: 'en', model: 'kokoro' }, { id: 'elise', lang: 'fr', model: 'elise-model' }],
    home: { en: 'bf_emma' },
    own: {},
  };
  assert.deepEqual(voiceNow(d, 'en'), { id: 'bf_emma', model: 'kokoro', gone: false });
  assert.deepEqual(voiceNow({ ...d, own: { en: 'am_onyx' } }, 'en'), { id: 'bf_emma', model: 'kokoro', gone: true });
  assert.deepEqual(voiceNow(d, 'fr'), { id: 'elise', model: 'elise-model', gone: false });
});

test('voice to text: a room’s own, then the pick, then the agent’s setting', () => {
  assert.equal(sttNow(voices), 'mlx-community/Qwen3-ASR-1.7B-8bit');
  assert.equal(sttNow({ ...voices, stt: { ...voices.stt, chosen: 'parakeet' } }), 'parakeet');
  assert.equal(sttNow({ ...voices, stt: { ...voices.stt, chosen: 'parakeet', room: 'cohere-2-nano' } }), 'cohere-2-nano');
  assert.deepEqual(roomsOf('main-sigyn=cohere-2-nano, Ses_A = fast ,broken,=x,y='), { 'main-sigyn': 'cohere-2-nano', ses_a: 'fast' });
});

test('addresses', () => {
  assert.equal(address('http://192.168.50.1:8000/v1'), '192.168.50.1:8000');
  assert.equal(hostname('192.168.50.1:8000'), '192.168.50.1');
  assert.equal(hostname('http://[::1]:11434/v1'), '::1');
  assert.equal(whereLine('the Mac', 'Mac oMLX'), 'on the Mac · Mac oMLX');
  assert.equal(whereLine(null, 'Mac oMLX'), 'Mac oMLX');
});

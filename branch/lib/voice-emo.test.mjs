// Unit tests for owner spoken emotion tag normalization & skin signal (lib/voice-emo.ts).
// Run: node --test lib/voice-emo.test.mjs
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    return next(spec === './mood-tags' ? './mood-tags.ts' : spec, ctx);
  },
});
const { clearUserMood, emitUserMood, voiceEmoOf, voiceEmoTitle } = await import('./voice-emo.ts');

test('voiceEmoOf normalizes canonical feelings and Voice Lab classes', () => {
  const fr = voiceEmoOf({ emo: 'angry', energy: 'HIGH', conf: 0.7819, arousal: 1.3, valence: -0.2, raw: 'angry', vanta: 'angry', normalised: true });
  assert.deepEqual(fr, {
    emo: 'frustrated',
    mood: 'err',
    energy: 'high',
    conf: 0.782,
    arousal: 1,
    valence: 0,
    raw: 'angry',
    vanta: 'angry',
    normalised: true,
  });
  assert.equal(voiceEmoOf({ emo: 'disgust' })?.emo, 'frustrated');
  assert.equal(voiceEmoOf({ emo: 'fear' })?.emo, 'frustrated');
  assert.equal(voiceEmoOf({ label: 'neutral' })?.emo, 'calm');
  assert.equal(voiceEmoOf({ label: 'sad' })?.emo, 'calm');
  assert.equal(voiceEmoOf({ label: 'surprise' })?.emo, 'curious');
  assert.equal(voiceEmoOf({ emo: 'happy' })?.mood, 'idle');
  assert.equal(voiceEmoOf({ emo: 'proud' })?.mood, 'done');
  assert.equal(voiceEmoOf({ emo: 'determined' })?.mood, 'deleg');
  assert.equal(voiceEmoOf({ emo: 'focused' })?.mood, 'work');
  assert.equal(voiceEmoOf({ emo: 'not-an-emotion' }), null);
  assert.equal(voiceEmoOf(null), null);
});

test('voiceEmoTitle formats concise human-readable tooltip', () => {
  const v = voiceEmoOf({ emo: 'frustrated', energy: 'high', conf: 0.71, raw: 'angry' });
  assert.equal(voiceEmoTitle(v), 'spoken mood: frustrated · high energy · 71% · raw: angry');
  const c = voiceEmoOf({ emo: 'calm' });
  assert.equal(voiceEmoTitle(c), 'spoken mood: calm');
});

test('emitUserMood and clearUserMood publish CSS properties and skin events', () => {
  const props = new Map();
  const events = [];
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const prevCE = globalThis.CustomEvent;
  globalThis.CustomEvent = class {
    constructor(type, init) {
      this.type = type;
      this.detail = init?.detail;
    }
  };
  globalThis.document = {
    documentElement: {
      style: {
        setProperty: (k, v) => props.set(k, v),
        getPropertyValue: (k) => props.get(k) || '',
        removeProperty: (k) => props.delete(k),
      },
    },
  };
  globalThis.window = {
    dispatchEvent: (ev) => events.push(ev),
  };
  try {
    const v = voiceEmoOf({ emo: 'proud', energy: 'mid', conf: 0.82 });
    emitUserMood(v, { messageId: 'msg_1', source: 'voice' });
    assert.equal(props.get('--user-emo'), 'proud');
    assert.equal(props.get('--user-mood'), 'done');
    assert.equal(props.get('--user-energy'), 'mid');
    assert.equal(events.length, 1);
    assert.equal(events[0].type, 'ygg:user-mood');
    assert.equal(events[0].detail.emo, 'proud');
    assert.equal(events[0].detail.messageId, 'msg_1');
    assert.equal(events[0].detail.source, 'voice');

    clearUserMood();
    assert.equal(props.has('--user-emo'), false);
    assert.equal(props.has('--user-mood'), false);
    assert.equal(props.has('--user-energy'), false);
    assert.equal(events.length, 2);
    assert.equal(events[1].type, 'ygg:user-mood-end');
  } finally {
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
    globalThis.CustomEvent = prevCE;
  }
});

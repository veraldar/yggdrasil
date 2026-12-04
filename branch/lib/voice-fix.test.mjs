// "Voice isn't installed" is a state with one way out: GET /api/token says `fix` (the --voice command of the
// trunk's installer) when LiveKit is not on this computer, lib/voice-token.ts keeps it, and the card shows it.
// Run: node --test lib/voice-fix.test.mjs   (node ≥ 23.6 strips the .ts types itself)
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@/lib/')) return next(new URL(`./${spec.slice(6)}.ts`, import.meta.url).href, ctx);
    return next(spec, ctx);
  },
});

const body = (d) => JSON.stringify(d);
const fetchWith = (status, d) => async () => new Response(body(d), { status });

test('the probe keeps the why and the fix of a computer with no voice', async () => {
  globalThis.fetch = fetchWith(503, {
    error: 'voice-unavailable',
    why: 'voice is not installed on this computer',
    fix: 'curl -fsSL https://trunk.example/install/root.sh | bash -s -- --voice',
  });
  const v = await import('./voice-token.ts');
  assert.equal(await v.voiceProbe(), false);
  const off = v.voiceOff();
  assert.ok(off && v.isVoiceUnavailable(off));
  assert.match(off.fix, /--voice$/);
  assert.match(off.why, /not installed/);
  assert.match(v.VOICE_FIX_NOTE.en, /1 GB/);
});

test('a VoiceUnavailable with no fix (the network is the reason) carries an empty fix', async () => {
  const v = await import('./voice-token.ts');
  const e = new v.VoiceUnavailable('voice needs BIFROST_AUTH=tailnet or devices');
  assert.equal(e.fix, '');
});

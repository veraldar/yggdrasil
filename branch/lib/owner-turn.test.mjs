// Who typed a stored user turn (owner 12-08 17:31: "Not from me should not show as 'you' and not
// visible for me"). Run: node --test lib/owner-turn.test.mjs   (node ≥ 23.6 strips the .ts types)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OWNER_MARKS_SINCE, isBarePost, ownerMarked } from './owner-turn.ts';

// MAIN's record, byte for byte (ses_d22c5891…, live data 12-08)
// #5226 16:31:14Z — thor's build session POSTed this through the root link with no meta at all
// (the stored digest is the brain's fold, added later)
const THOR_ASK = {
  id: 'msg_57b400395a4f475ab60fc93e0e65ab7b',
  role: 'user',
  time: { created: 1796747474762 },
  meta: { digest: "[earlier turn] ASK from thor's claude-install build session (raspi2)…" },
};
// #5170 14:21Z — an integrator's curl to MAIN, #2841 11-30 — a fix session's relay
const INTEGRATOR = { role: 'user', time: { created: 1796734893000 }, meta: { digest: '…' } };
const FIX_RELAY = { role: 'user', time: { created: 1796108380000 }, meta: { digest: '…' } };
// a lead's own self-wake timer (no meta, no digest)
const SELF_WAKE = { role: 'user', time: { created: 1796598609000 } };
// #5245 16:48:36Z — the owner's report of the bug, sent from the phone (its send key)
const OWNER_PHONE = { role: 'user', time: { created: 1796748516000 }, meta: { key: '116fe5f48d8d4c3b8a873b1bbd417f3c' } };
// #5222 16:25:39Z — the owner, hands-free
const OWNER_VOICE = { role: 'user', modality: 'voice', time: { created: 1796747139000 }, meta: { digest: '…' } };
// the owner through another root's relay (main.rs post_message's proxy branch)
const OWNER_RELAYED = { role: 'user', time: { created: 1796747139000 }, meta: { person: 'owner' } };
// #2296 11-28 14:13Z — the owner typed it before the app sent keys
const OWNER_BEFORE_KEYS = { role: 'user', time: { created: 1795875180000 }, meta: { digest: '…' } };

test('the first keyed send (11-29 11:34:13Z) is after the cut, the last keyless owner turn before it', () => {
  assert.ok(Date.UTC(2026, 10, 29, 11, 34, 13) >= OWNER_MARKS_SINCE);
  // #2462, 11-29 09:10Z: "I tryed again to install root from new trunk…" (the owner, no key yet)
  assert.ok(Date.UTC(2026, 10, 29, 9, 10) < OWNER_MARKS_SINCE);
});

test('the 16:31 ASK from thor is a bare post, not the owner', () => {
  assert.equal(ownerMarked(THOR_ASK), false);
  assert.equal(isBarePost(THOR_ASK), true);
});

test('scripts, timers and sessions curling MAIN are bare posts', () => {
  for (const t of [INTEGRATOR, FIX_RELAY, SELF_WAKE]) assert.equal(isBarePost(t), true);
});

test("the owner's turns carry the door's mark: phone key, voice, a relaying root", () => {
  for (const t of [OWNER_PHONE, OWNER_VOICE, OWNER_RELAYED]) {
    assert.equal(ownerMarked(t), true);
    assert.equal(isBarePost(t), false);
  }
  assert.equal(ownerMarked({ role: 'user', meta: { key: '' } }), false, 'an empty key is no key');
});

test('before the keys came in, an unmarked turn keeps its old reading (the owner)', () => {
  assert.equal(isBarePost(OWNER_BEFORE_KEYS), false);
});

test('a turn with a sender, or the brain\'s own, is not "bare" (it has its own label)', () => {
  const t = { role: 'user', time: { created: 1796747474762 } };
  assert.equal(isBarePost({ ...t, meta: { from: { session: 'ses_x', title: 'lead' } } }), false);
  assert.equal(isBarePost({ ...t, meta: { from: { session: '', title: 'a session', root: 'thor' } } }), false);
  assert.equal(isBarePost({ ...t, meta: { origin: 'ses_x' } }), false);
  assert.equal(isBarePost({ ...t, meta: { auto: true, internal: true } }), false);
  assert.equal(isBarePost({ ...t, role: 'assistant' }), false, 'replies are never bare posts');
});

test('a copy the brain sent again after a restart reads as its original', () => {
  const copy = { role: 'user', time: { created: 1796747500000 }, meta: { resent_of: 'msg_o' } };
  assert.equal(isBarePost(copy, { ...OWNER_PHONE, id: 'msg_o' }), false, "the owner's, sent again");
  assert.equal(isBarePost(copy, { ...SELF_WAKE, id: 'msg_o' }), true, 'a timer, sent again');
  assert.equal(isBarePost(copy), true, 'no original in sight: the copy alone carries no mark');
});

// 12-24 — the session list's limit and its retention priority.
// 13:10 "I dont see it in the sesion list" (the IoT fleet lead fell off the newest-50 list);
// 13:13 "lead shoyld stay lomguer than other sessions"; after the unbounded 13:29 list: "needs a
// limit like befor you need to order topics and not keepmall session open with leads having a
// differwnt priority to stay".
// Run: node --test lib/session-list-pick.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  LIST_MAX,
  TIER,
  nameHits,
  pickListed,
  plainPreview,
  retentionTier,
  subtreeAt,
  topicAt,
} from './session-list-pick.ts';

const H = 3_600_000;
const NOW = 1_800_000_000_000;
let n = 0;
/** a brain session `h` hours since it last moved */
function s(over = {}, h = 1) {
  const id = over.id || `ses_${n++}`;
  return {
    id,
    title: id,
    parentID: 'main',
    agent: 'build',
    card: { status: 'done' },
    time: { updated: NOW - h * H, user: NOW - h * H, created: NOW - h * H },
    ...over,
  };
}
const MAIN = s(
  { id: 'main', title: '[MAIN]', parentID: null, agent: 'coordinator', card: null },
  0
);

test('the list has a limit: at most 25 rows besides MAIN ("50 is too much max 25")', () => {
  const many = [MAIN, ...Array.from({ length: 300 }, (_, i) => s({}, i))];
  const kept = pickListed(many);
  assert.equal(LIST_MAX, 25);
  assert.ok(
    kept.some((x) => x.id === 'main'),
    'MAIN rides along'
  );
  assert.equal(kept.filter((x) => x.id !== 'main').length, LIST_MAX);
  // among equals the most recently active stay
  assert.deepEqual(
    kept.filter((x) => x.id !== 'main').map((x) => x.id),
    many.slice(1, 1 + LIST_MAX).map((x) => x.id)
  );
});

test('a lead is the last thing the limit drops — even a week-old done one', () => {
  const fleet = s(
    { id: 'iot', title: 'IoT fleet lead', agent: 'lead', card: { status: 'done' } },
    24 * 7
  );
  const fresh = Array.from({ length: 120 }, (_, i) => s({}, i / 10)); // 120 builds, all newer
  const kept = pickListed([MAIN, ...fresh, fleet]);
  assert.ok(
    kept.some((x) => x.id === 'iot'),
    'the old lead stays'
  );
  assert.equal(kept.filter((x) => x.id !== 'main').length, LIST_MAX);
});

test('the order of who stays: lead, asks the owner, running, the rest, closed', () => {
  assert.equal(retentionTier(s({ agent: 'lead' })), TIER.lead);
  assert.equal(retentionTier(s({ runs: { role: 'lead' }, agent: 'build' })), TIER.lead);
  assert.equal(retentionTier(s({ card: { status: 'done', needs: 'claim ljoolq?' } })), TIER.asks);
  assert.equal(retentionTier(s({ card: { status: 'blocked' } })), TIER.asks);
  assert.equal(retentionTier(s({ card: { status: 'working' } })), TIER.running);
  assert.equal(retentionTier(s({ card: { status: 'done' } }), true), TIER.running);
  assert.equal(retentionTier(s({ agent: 'fix', card: { status: 'failed' } })), TIER.open);
  assert.equal(retentionTier(s({ card: null })), TIER.open);
  assert.equal(retentionTier(s({ agent: 'lead', archived: true })), TIER.closed);
  assert.ok(TIER.lead < TIER.asks && TIER.asks < TIER.running && TIER.running < TIER.open);
  assert.ok(TIER.open < TIER.closed);
});

test('when even the leads do not fit, the most recently active leads stay', () => {
  const leads = Array.from({ length: 60 }, (_, i) => s({ id: `L${i}`, agent: 'lead' }, i));
  const kept = pickListed([MAIN, ...leads, s({ id: 'q', card: { needs: 'yes?' } }, 0)]);
  const rows = kept.filter((x) => x.id !== 'main');
  assert.equal(rows.length, LIST_MAX);
  assert.ok(
    rows.every((x) => x.agent === 'lead'),
    'nothing outranks a lead'
  );
  assert.ok(rows.some((x) => x.id === 'L0') && !rows.some((x) => x.id === 'L59'));
});

test('a question for the owner outlasts a newer done build; closed ones go first', () => {
  const asks = s({ id: 'asks', card: { status: 'done', needs: 'merge it?' } }, 200);
  const closed = Array.from({ length: 10 }, (_, i) => s({ archived: true }, i / 100));
  const builds = Array.from({ length: LIST_MAX - 1 }, (_, i) => s({}, i / 10 + 1));
  const kept = pickListed([MAIN, ...closed, ...builds, asks]);
  assert.ok(kept.some((x) => x.id === 'asks'));
  assert.ok(!kept.some((x) => x.archived === true), 'no room left for closed ones');
});

test('a sub-session never shows without its topic: its parents come with it', () => {
  const lead = s({ id: 'lead', agent: 'lead' }, 300);
  const mid = s({ id: 'mid', parentID: 'lead', agent: 'build', card: { status: 'done' } }, 300);
  const kid = s({ id: 'kid', parentID: 'mid', card: { status: 'working' } }, 0);
  const filler = Array.from({ length: 100 }, (_, i) => s({}, i / 10));
  const kept = pickListed([MAIN, ...filler, lead, mid, kid], 5);
  const ids = kept.map((x) => x.id);
  assert.ok(ids.includes('kid') && ids.includes('mid') && ids.includes('lead'));
  assert.equal(kept.filter((x) => x.id !== 'main').length, 5, 'parents count toward the limit');
});

test("other roots' MAINs ride along uncounted (the roots sheet reads them)", () => {
  const proxy = s({ id: 'pm', parentID: null, card: { kind: 'root-main', root: 'hub' } }, 900);
  const kept = pickListed([MAIN, ...Array.from({ length: 80 }, (_, i) => s({}, i)), proxy]);
  assert.ok(kept.some((x) => x.id === 'pm'));
  assert.equal(kept.filter((x) => x.id !== 'main' && x.id !== 'pm').length, LIST_MAX);
});

test('a run the app tracks itself counts as running', () => {
  const quiet = s({ id: 'voice', card: { status: 'done' } }, 500);
  const others = Array.from({ length: 60 }, (_, i) => s({}, i));
  const kept = pickListed([MAIN, ...others, quiet], 50, (id) => id === 'voice');
  assert.ok(kept.some((x) => x.id === 'voice'));
});

test('topics: a top row is placed by the newest word anywhere under it', () => {
  const rows = [
    { id: 'a', at: 10 },
    { id: 'b', at: 50 },
    { id: 'a1', at: 90 },
    { id: 'a11', at: 95 },
  ];
  const kids = { a: [rows[2]], a1: [rows[3]] };
  const at = (r) => r.at;
  assert.equal(
    topicAt(rows[0], (id) => kids[id], at),
    95
  );
  assert.equal(
    topicAt(rows[1], (id) => kids[id], at),
    50
  );
  // a loop in the parent links never hangs it
  const loop = { x: [{ id: 'y', at: 3 }], y: [{ id: 'x', at: 1 }] };
  assert.equal(
    topicAt({ id: 'x', at: 1 }, (id) => loop[id], at),
    3
  );
});

test('an older session shows its last headline', () => {
  assert.equal(
    plainPreview({ headline: 'hub runs b39b2c66,\n6 roots on v1.2.2' }),
    'hub runs b39b2c66, 6 roots on v1.2.2'
  );
  assert.equal(plainPreview({ headline: 'x'.repeat(200) }).length, 80);
  assert.equal(plainPreview(null), '');
});

test('search finds an older session by its name', () => {
  const brain = Array.from({ length: 200 }, (_, i) => ({
    id: `ses_${i}`,
    title: i === 135 ? 'IoT fleet lead' : `s${i}`,
  }));
  assert.deepEqual(
    nameHits(brain, 'iot FLEET').map((x) => x.id),
    ['ses_135']
  );
  assert.ok(!nameHits(brain, 's1').some((x) => Number(x.id.slice(4)) < 50));
  assert.deepEqual(nameHits(brain, 'i'), []);
});

test("a topic's time counts the sub-sessions the limit left out", () => {
  const lead = s({ id: 'duplex', agent: 'lead' }, 24 * 8);
  const sub = s({ id: 'ab', parentID: 'duplex' }, 1);
  const subsub = s({ id: 'abx', parentID: 'ab' }, 0.5);
  const at = subtreeAt([MAIN, lead, sub, subsub]);
  assert.equal(at.get('duplex'), subsub.time.user);
  assert.equal(at.get('ab'), subsub.time.user);
  // a parent loop never hangs it
  const a = s({ id: 'x1', parentID: 'x2' }, 2);
  const b = s({ id: 'x2', parentID: 'x1' }, 3);
  assert.equal(subtreeAt([a, b]).get('x2'), a.time.user);
});

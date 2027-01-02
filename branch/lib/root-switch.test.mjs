// Switch roots by voice — the phone's decisions (lib/root-switch.ts; spec root-switch-spec.md rev 4,
// plan PLAN-root-switch.md "The phone's flow"): where a switch lands, "already there", "not
// answering", the fixed notices EN/FR, C3's line raced against 1.5 s, the heard watermark it sends.
// Run: node --test lib/root-switch.test.mjs
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { beforeEach, test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === './heard' || spec === './slug')
      return next(new URL(`${spec}.ts`, import.meta.url).href, ctx);
    return next(spec, ctx);
  },
});

// the heard watermark lives in localStorage (lib/heard.ts): a plain one for node
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};

const S = await import('./root-switch.ts');
const { markHeard } = await import('./heard.ts');

const TREE = {
  home: { name: 'omarchy', main: 'ses_home_main' },
  roots: [
    {
      id: 'thor',
      name: 'thor',
      reachable: true,
      main: 'ses_thor_main',
      main_proxy: 'ses_proxy_thor',
    },
    { id: 'hub', name: 'hub', reachable: true, main: 'ses_hub_main', main_proxy: 'ses_proxy_hub' },
    {
      id: 'loki',
      name: 'loki',
      reachable: false,
      main: 'ses_loki_main',
      main_proxy: 'ses_proxy_loki',
    },
    {
      id: 'omarchy-lab',
      name: 'omarchy-lab',
      reachable: true,
      main: 'ses_lab_main',
      main_proxy: null,
    },
    { id: 'debian-box', name: 'debian-box', reachable: true, main: null, main_proxy: null },
  ],
};
const cmd = (root, o = {}) => ({
  cmd: 'switch',
  root,
  home: false,
  reachable: true,
  heard: `switch to ${root}`,
  lang: 'en',
  ...o,
});
const ON_MAIN = { slug: 'main', pin: 'ses_home_main' };
const ON_THOR = { slug: 'main-thor', pin: 'ses_proxy_thor' };

beforeEach(() => {
  store.clear();
  S.resetRootSwitch();
});

test('C1 parse: a switch keeps its fields, anything else is no switch', () => {
  assert.deepEqual(
    S.parseSwitch({
      cmd: 'switch',
      root: 'thor',
      home: false,
      reachable: true,
      heard: ' switch  to tour ',
      lang: 'en',
    }),
    {
      cmd: 'switch',
      root: 'thor',
      home: false,
      reachable: true,
      heard: 'switch to tour',
      lang: 'en',
    }
  );
  assert.equal(S.parseSwitch({ cmd: 'switch_dropped', root: 'thor', lang: 'fr' }).lang, 'fr');
  assert.equal(S.parseSwitch({ cmd: 'switch_dropped', root: 'thor' }).reachable, true);
  assert.equal(S.parseSwitch({ cmd: 'switch', root: 'loki', reachable: false }).reachable, false);
  assert.equal(S.parseSwitch({ cmd: 'stop' }), null);
  assert.equal(S.parseSwitch({ cmd: 'switch' }), null, 'no root, no switch');
  assert.equal(S.parseSwitch(null), null);
  assert.equal(S.parseSwitch({ cmd: 'switch', root: 'thor', lang: 'de' }).lang, 'en');
});

test('resolution: home = MAIN page; a root = its MAIN proxy page, as the roots page opens it', () => {
  assert.deepEqual(S.resolveTarget(cmd('omarchy', { home: true }), TREE), {
    root: 'omarchy',
    rootId: '',
    home: true,
    slug: 'main',
    id: 'ses_home_main',
    href: '/session/main',
    reachable: true,
  });
  // "main"/"home"/"back" reach the phone as the home root's name with home:true (C1)
  assert.equal(S.resolveTarget(cmd('omarchy'), TREE).home, true, 'the home name alone is home');
  assert.deepEqual(S.resolveTarget(cmd('thor'), TREE), {
    root: 'thor',
    rootId: 'thor',
    home: false,
    slug: 'main-thor',
    id: 'ses_proxy_thor',
    href: '/session/main-thor?id=ses_proxy_thor',
    reachable: true,
  });
  // a root that wears another name than its id: the id is what its voice is kept under
  const worn = { ...TREE, roots: [{ ...TREE.roots[0], id: 'thor-2' }] };
  assert.equal(S.resolveTarget(cmd('thor'), worn).rootId, 'thor-2');
  assert.equal(S.resolveTarget(cmd('Thor'), TREE).root, 'thor', 'case-blind');
  assert.equal(
    S.resolveTarget(cmd('omarchy-lab'), TREE).adopt,
    'ses_lab_main',
    'no proxy yet: adopt its MAIN'
  );
  assert.equal(S.resolveTarget(cmd('omarchy-lab'), TREE).slug, 'main-omarchy-lab');
  assert.equal(S.resolveTarget(cmd('nowhere'), TREE), null);
  // no roots data: home still resolves (C1 says home), a root does not
  assert.equal(S.resolveTarget(cmd('omarchy', { home: true }), null).id, 'main');
  assert.equal(S.resolveTarget(cmd('thor'), null), null);
  assert.equal(S.proxySlug('debian-box'), 'main-debian-box');
});

test('current root: MAIN page = home, a proxy page = its root, another session = its card root', () => {
  assert.equal(S.currentRoot(TREE, ON_MAIN), 'omarchy');
  assert.equal(S.currentRoot(TREE, ON_THOR), 'thor');
  assert.equal(S.currentRoot(TREE, { slug: 'main-hub' }), 'hub', 'by slug when not pinned yet');
  assert.equal(S.currentRoot(TREE, { slug: 'build-x', pin: 'ses_x', root: 'hub' }), 'hub');
  assert.equal(S.currentRoot(TREE, { slug: 'build-x', pin: 'ses_x' }), 'omarchy');
  assert.equal(S.currentRoot(null, ON_MAIN, 'omarchy'), 'omarchy', 'home name kept by the page');
});

test('already there: no jump, "You\'re already with Thor."', () => {
  const d = S.decide(cmd('thor'), TREE, ON_THOR);
  assert.equal(d.kind, 'already');
  assert.equal(d.say, "You're already with Thor.");
  assert.deepEqual(d.note, { glyph: '→', text: '“switch to thor” · thor · already here' });
  assert.equal(S.decide(cmd('omarchy', { home: true }), TREE, ON_MAIN).kind, 'already');
  assert.equal(
    S.decide(cmd('omarchy', { home: true, lang: 'fr' }), TREE, ON_MAIN).say,
    'Tu es déjà avec Omarchy.'
  );
  // MAIN's page, any other root: a jump; another session (not MAIN): "main" jumps home
  assert.equal(S.decide(cmd('thor'), TREE, ON_MAIN).kind, 'jump');
  assert.equal(
    S.decide(cmd('omarchy', { home: true }), TREE, { slug: 'build-x', pin: 'ses_x' }).kind,
    'jump'
  );
  // a proxy page pinned to ANOTHER session wearing the same slug is not thor's MAIN
  assert.equal(S.decide(cmd('thor'), TREE, { slug: 'main-thor', pin: 'ses_other' }).kind, 'jump');
});

test("not answering: C1 flag or the app's fresh data → no jump, the notice names where you stay", () => {
  const off = S.decide(cmd('loki'), TREE, ON_MAIN); // the app's data says off
  assert.equal(off.kind, 'unreachable');
  assert.equal(off.say, "Loki isn't answering — you're still on omarchy.");
  assert.deepEqual(off.note, { glyph: '×', text: "loki isn't answering · still here" });
  const flag = S.decide(cmd('hub', { reachable: false }), TREE, ON_THOR); // C1's flag says off
  assert.equal(flag.kind, 'unreachable');
  assert.equal(flag.say, "Hub isn't answering — you're still on thor.");
  assert.equal(
    S.decide(cmd('debian-box'), TREE, ON_MAIN).kind,
    'unreachable',
    'no MAIN to land on'
  );
  assert.equal(
    S.decide(cmd('thor'), null, ON_MAIN, 'omarchy').kind,
    'unreachable',
    'no roots data'
  );
  assert.equal(
    S.decide(cmd('loki', { lang: 'fr' }), TREE, ON_MAIN).say,
    'Loki ne répond pas — tu es toujours sur omarchy.'
  );
});

test('jump: the target, where it comes from, what was heard under the dock', () => {
  const d = S.decide(cmd('thor', { heard: 'switch to tour' }), TREE, ON_MAIN);
  assert.equal(d.kind, 'jump');
  assert.equal(d.target.href, '/session/main-thor?id=ses_proxy_thor');
  assert.equal(d.from, 'omarchy');
  assert.deepEqual(d.note, { glyph: '→', text: '“switch to tour” · thor' });
  const back = S.decide(cmd('omarchy', { home: true, heard: 'switch to main' }), TREE, ON_THOR);
  assert.equal(back.kind, 'jump');
  assert.equal(back.target.href, '/session/main');
  assert.equal(back.from, 'thor');
  const across = S.decide(cmd('hub'), TREE, ON_THOR); // S6a: root to root, home never in between
  assert.equal(across.target.href, '/session/main-hub?id=ses_proxy_hub');
});

test('notices EN/FR: status first, at most one question, never an order', () => {
  const all = [];
  for (const lang of ['en', 'fr'])
    for (const k of ['already', 'unreachable', 'dropped', 'fallback'])
      all.push([lang, k, S.notice(k, lang, 'thor', 'omarchy')]);
  assert.deepEqual(
    all.map(([, , s]) => s),
    [
      "You're already with Thor.",
      "Thor isn't answering — you're still on omarchy.",
      'Thor stopped answering; that was not sent. Back to omarchy?',
      'Thor here. Anything for me?',
      'Tu es déjà avec Thor.',
      'Thor ne répond pas — tu es toujours sur omarchy.',
      "Thor ne répond plus ; ça n'a pas été envoyé. On revient sur omarchy ?",
      'Thor ici. Quelque chose pour moi ?',
    ]
  );
  for (const [lang, k, s] of all) {
    assert.ok((s.match(/\?/g) || []).length <= 1, `${lang}/${k}: one question at most`);
    assert.ok(!/\b(say|dis|talk to|parle)\b/i.test(s), `${lang}/${k}: never tells what to say`);
    assert.ok(s.startsWith('Thor') || /already|déjà/.test(s), `${lang}/${k}: names the root`);
  }
});

test('dropped (S5b): the notice, and home asks to take you back (C2 then:"switch")', () => {
  const d = S.dropped(S.parseSwitch({ cmd: 'switch_dropped', root: 'thor' }), TREE);
  assert.equal(d.say, 'Thor stopped answering; that was not sent. Back to omarchy?');
  assert.deepEqual(d.note, { glyph: '×', text: 'thor stopped answering · not sent' });
  assert.deepEqual(d.yes, { then: 'switch', root: 'omarchy', ttl_ms: 20_000 });
  assert.deepEqual(S.YES_SEND, { then: 'send', ttl_ms: 20_000 });
});

/** a C3 stand-in: answers after `ms` with `status` + `body`, records what it was asked */
function fakeC3(ms, status, body) {
  const asked = [];
  const f = (url, init) => {
    asked.push({ url, body: JSON.parse(init.body) });
    return new Promise((done) =>
      setTimeout(
        () =>
          done(
            new Response(JSON.stringify(body), {
              status,
              headers: { 'content-type': 'application/json' },
            })
          ),
        ms
      )
    );
  };
  return { f, asked };
}

/** the test's own clock, for the checks that say WHEN a line is said: time moves only by `tick`, so
 *  a busy machine cannot change the answer. `watch` says whether a promise has settled, and on what */
function testClock(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_765_000_000_000 });
  // setImmediate stays real: it lets every pending promise (the body's json too) run first
  const settle = () => new Promise((r) => setImmediate(r));
  const tick = async (ms) => {
    await settle();
    t.mock.timers.tick(ms);
    await settle();
  };
  const watch = (p) => {
    const w = { done: false, value: undefined };
    p.then((value) => Object.assign(w, { done: true, value }));
    return w;
  };
  return { tick, watch };
}

test('the race: C3 in time → its line, said as written (mood tag kept for the tone)', async (t) => {
  const { tick, watch } = testClock(t);
  const { f } = fakeC3(200, 200, {
    line: '[calm] Thor here — two jobs running, both quiet. Want a summary?',
    root: 'thor',
    fallback: false,
    waiting: 2,
    id: 'msg_line1',
  });
  const said = watch(
    S.raceLine(
      S.askLine(
        'ses_proxy_thor',
        {
          heard_after: null,
          lang: 'en',
          from: 'omarchy',
          heard: 'switch to tour',
          budget_ms: 2300,
        },
        f
      ),
      { root: 'thor', lang: 'en', at: Date.now() }
    )
  );
  await tick(199);
  assert.equal(said.done, false, 'nothing said before it landed');
  await tick(1);
  assert.equal(said.done, true, 'said as soon as it landed');
  assert.deepEqual(said.value, {
    text: '[calm] Thor here — two jobs running, both quiet. Want a summary?',
    from: 'brain',
    fallback: false,
    id: 'msg_line1',
  });
});

test('C3 past 2 s (a slow hop) is waited on, not covered by a fallback: its line said when it lands', async (t) => {
  const { tick, watch } = testClock(t);
  const { f } = fakeC3(2_400, 200, {
    line: 'Thor here, a bit late. Anything for me?',
    fallback: false,
    id: 'msg_late',
  });
  const said = watch(
    S.raceLine(
      S.askLine(
        'ses_proxy_thor',
        { heard_after: null, lang: 'en', from: 'omarchy', heard: '', budget_ms: 2300 },
        f
      ),
      { root: 'thor', lang: 'en', at: Date.now() }
    )
  );
  await tick(2_399);
  assert.equal(said.done, false, 'no fallback while C3 is still on its way');
  await tick(1);
  assert.equal(said.done, true, 'said when it landed');
  assert.deepEqual(said.value, {
    text: 'Thor here, a bit late. Anything for me?',
    from: 'brain',
    fallback: false,
    id: 'msg_late',
  });
});

test("a hung root (B4 step 11): home's 504 at ~3.1 s is the verdict — the notice, no fallback before it", async (t) => {
  const { tick, watch } = testClock(t);
  const { f } = fakeC3(3_050, 504, { error: 'omarchy-lab did not answer in time' });
  const at = Date.now();
  const answer = S.askLine(
    'ses_proxy_lab',
    { heard_after: null, lang: 'en', from: 'omarchy', heard: '', budget_ms: 2300 },
    f
  );
  const said = watch(S.raceLine(answer, { root: 'omarchy-lab', lang: 'en', at, from: 'omarchy' }));
  await tick(3_049);
  assert.equal(said.done, false, 'no fallback before the verdict');
  await tick(1);
  assert.equal(said.done, true, 'at the verdict');
  assert.deepEqual(said.value, {
    text: "Omarchy-lab isn't answering — you're still on omarchy.",
    from: 'phone',
    fallback: true,
    dead: true,
  });
});

test('no answer at all → the fallback at 4.0 s, never later (the late answer still arrives)', async (t) => {
  const { tick, watch } = testClock(t);
  const { f } = fakeC3(4_200, 200, {
    line: 'Thor here, far too late?',
    fallback: false,
    id: 'msg_42',
  });
  const at = Date.now();
  const answer = S.askLine(
    'ses_proxy_thor',
    { heard_after: null, lang: 'en', from: 'omarchy', heard: '', budget_ms: 2300 },
    f
  );
  const said = watch(S.raceLine(answer, { root: 'thor', lang: 'en', at }));
  await tick(3_999);
  assert.equal(said.done, false, 'C3 is waited on up to the cap');
  await tick(1);
  assert.equal(said.done, true, 'fallback at the 4.0 s cap');
  assert.deepEqual(said.value, {
    text: 'Thor here. Anything for me?',
    from: 'phone',
    fallback: true,
  });
  await tick(200);
  assert.equal((await answer).id, 'msg_42', 'its message is still marked heard');
});

test('the race: C3 404 (an old root) or a failure that is no verdict → the fallback at once', async (t) => {
  const { tick, watch } = testClock(t);
  for (const [status, body] of [
    [404, { error: 'not found' }],
    [502, { error: 'an older root', root_status: 404 }],
    [504, { error: 'the brain did not answer in time', via: 'app' }],
    [200, { line: '' }],
  ]) {
    const { f } = fakeC3(30, status, body);
    const said = watch(
      S.raceLine(
        S.askLine(
          'ses_proxy_thor',
          { heard_after: null, lang: 'fr', from: 'omarchy', heard: '', budget_ms: 1300 },
          f
        ),
        { root: 'thor', lang: 'fr', at: Date.now() }
      )
    );
    await tick(30);
    assert.equal(said.done, true, `no wait for the budget on ${status}`);
    assert.deepEqual(
      said.value,
      { text: 'Thor ici. Quelque chose pour moi ?', from: 'phone', fallback: true },
      `status ${status}`
    );
  }
  const thrown = await S.raceLine(
    S.askLine('x', { heard_after: null, lang: 'en', from: '', heard: '', budget_ms: 1 }, () =>
      Promise.reject(new TypeError('Failed to fetch'))
    ),
    { root: 'hub', lang: 'en', at: Date.now() }
  );
  assert.equal(thrown.text, 'Hub here. Anything for me?');
});

test("startSwitch: C3 at once, heard_after = this device's watermark for the TARGET page", async () => {
  markHeard('main-thor', 1_765_000_000_000);
  markHeard('main', 1_765_000_999_000); // another page's mark never leaks in
  const { f, asked } = fakeC3(10, 200, {
    line: 'Thor. Markets closed, nothing moved. Shall I keep watching?',
    fallback: false,
    id: 'msg_l',
  });
  const d = S.decide(cmd('thor', { heard: 'switch to tour' }), TREE, ON_MAIN);
  const p = S.startSwitch(d.target, cmd('thor', { heard: 'switch to tour' }), d.from, Date.now(), {
    fetch: f,
  });
  assert.equal(asked.length, 1, 'asked before any navigation');
  assert.equal(asked[0].url, '/api/session/ses_proxy_thor/switch-line');
  assert.deepEqual(asked[0].body, {
    heard_after: 1_765_000_000_000,
    lang: 'en',
    from: 'omarchy',
    heard: 'switch to tour',
    budget_ms: 2300,
  });
  assert.equal(p.heardBefore, 1_765_000_000_000);
  assert.equal((await p.line).id, 'msg_l');
  // never heard anything there: null, not 0
  const home = S.decide(cmd('omarchy', { home: true }), TREE, ON_THOR);
  S.startSwitch(home.target, cmd('omarchy', { home: true }), home.from, Date.now(), { fetch: f });
  assert.equal(asked[1].url, '/api/session/ses_home_main/switch-line');
  assert.equal(asked[1].body.heard_after, 1_765_000_999_000);
  store.clear();
  S.startSwitch(home.target, cmd('omarchy', { home: true }), home.from, Date.now(), { fetch: f });
  assert.equal(asked[2].body.heard_after, null);
  assert.equal(S.heardAfter('main'), null);
});

test('pending: only the page the switch landed on takes it, once, and not forever', () => {
  const { f } = fakeC3(5, 404, {});
  const d = S.decide(cmd('thor'), TREE, ON_MAIN);
  const p = S.startSwitch(d.target, cmd('thor'), d.from, Date.now(), { fetch: f });
  assert.equal(S.pendingFor('main', ''), null, 'not the page it left');
  assert.equal(
    S.pendingFor('main-thor', 'ses_other'),
    null,
    'not another session wearing the slug'
  );
  assert.equal(S.pendingFor('main-thor', 'ses_proxy_thor'), p);
  assert.equal(S.pendingFor('main-thor', ''), p, 'pin not known yet: the slug decides');
  assert.equal(
    S.pendingFor('main-thor', 'ses_proxy_thor', Date.now() + 31_000),
    null,
    'stale after 30 s'
  );
  const q = S.startSwitch(d.target, cmd('thor'), d.from, Date.now(), { fetch: f });
  S.clearPending(p); // an older switch's page cannot clear the newer one
  assert.equal(S.pendingFor('main-thor'), q);
  S.clearPending(q);
  assert.equal(S.pendingFor('main-thor'), null);
});

test('roots data: fresh for 15 s, one request at a time, the last good copy kept on failure', async () => {
  let calls = 0;
  let fail = false;
  let t = 1_000;
  const f = async () => {
    calls++;
    if (fail) throw new TypeError('Failed to fetch');
    return new Response(JSON.stringify(TREE), { status: 200 });
  };
  const now = () => t;
  const [a, b] = await Promise.all([S.rootsTree(15_000, f, now), S.rootsTree(15_000, f, now)]);
  assert.equal(calls, 1);
  assert.equal(a.home.name, 'omarchy');
  assert.equal(b, a);
  t += 10_000;
  await S.rootsTree(15_000, f, now);
  assert.equal(calls, 1, 'fresh: no request');
  t += 10_000;
  fail = true;
  assert.equal(
    (await S.rootsTree(15_000, f, now)).home.name,
    'omarchy',
    'a failure keeps the last copy'
  );
  assert.equal(calls, 2);
});

test('the note under the dock: shown, then gone', async () => {
  const seen = [];
  const off = S.subscribeNote(() => seen.push(S.getNote()));
  S.showNote({ glyph: '→', text: '“switch to tour” · thor' }, 60);
  assert.deepEqual(S.getNote(), {
    glyph: '→',
    text: '“switch to tour” · thor',
    until: S.getNote().until,
  });
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(S.getNote(), null);
  assert.equal(seen.length, 2);
  off();
});

test('afterSpeech: waits for the deck to go quiet; nothing to say → nothing to wait for', async (t) => {
  let phase = 'loading';
  const subs = new Set();
  const set = (p) => {
    phase = p;
    subs.forEach((f) => f());
  };
  const sub = (f) => (subs.add(f), () => subs.delete(f));
  let done = false;
  const w = S.afterSpeech(() => ({ phase }), sub).then(() => (done = true));
  set('playing');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(done, false);
  set('idle');
  await w;
  assert.equal(subs.size, 0, 'unsubscribed');
  phase = 'idle';
  const { tick, watch } = testClock(t);
  const quiet = watch(S.afterSpeech(() => ({ phase }), sub));
  await tick(1_999);
  assert.equal(quiet.done, true, 'under 2 s, not the 60 s cap');
});

test("C3 dead-root rule: the brain's 502/503/504 without root_status = dead; 404-root / the app's own / 400 = fallback", async () => {
  // each race has its own 4 s window: one shared start would need all of them inside it
  const race = (status, body, o = {}) =>
    S.raceLine(
      S.askLine(
        'ses_proxy_thor',
        { heard_after: null, lang: 'en', from: 'omarchy', heard: '', budget_ms: 2300 },
        fakeC3(20, status, body).f
      ),
      { root: 'thor', lang: 'en', at: Date.now(), from: 'omarchy', ...o }
    );
  assert.deepEqual(await race(502, { error: 'thor is not answering' }), {
    text: "Thor isn't answering — you're still on omarchy.",
    from: 'phone',
    fallback: true,
    dead: true,
  });
  assert.equal((await race(503, { error: 'x' })).dead, true);
  assert.equal(
    (await race(503, { error: 'x' }, { lang: 'fr' })).text,
    'Thor ne répond pas — tu es toujours sur omarchy.'
  );
  // 12-08 amendment (B4 step 11, a hung root): home's 504 "did not answer in time" is a dead root too
  assert.equal((await race(504, { error: 'omarchy-lab did not answer in time' })).dead, true);
  for (const [status, body] of [
    [502, { error: 'old root', root_status: 404 }],
    [504, { error: 'the brain did not answer in time', via: 'app' }], // the app route's own failure
    [502, { error: 'the brain did not answer: fetch failed', via: 'app' }],
    [400, { error: 'not a MAIN' }],
    [404, {}],
  ]) {
    const l = await race(status, body);
    assert.equal(l.dead, undefined, `${status} ${JSON.stringify(body)}`);
    assert.equal(l.text, 'Thor here. Anything for me?');
  }
});

test('dead root: never for home (switch to main); the back notice goes to the page the owner left', async () => {
  const home = S.decide(cmd('omarchy', { home: true }), TREE, ON_THOR);
  const ph = S.startSwitch(home.target, cmd('omarchy', { home: true }), home.from, Date.now(), {
    fetch: fakeC3(10, 502, { error: 'x' }).f,
  });
  const lh = await ph.line;
  assert.equal(lh.dead, undefined, 'home is never "dead": the fallback');
  assert.equal(lh.text, 'Omarchy here. Anything for me?');

  const d = S.decide(cmd('thor'), TREE, ON_MAIN);
  const back = { path: '/session/main', slug: 'main', pin: 'ses_home_main' };
  const p = S.startSwitch(d.target, cmd('thor'), d.from, Date.now(), {
    fetch: fakeC3(10, 502, { error: 'x' }).f,
    back,
  });
  assert.equal((await p.line).dead, true);
  assert.deepEqual(S.goBackNotice(p, "Thor isn't answering — you're still on omarchy."), back);
  assert.equal(
    S.takeBackNotice({ slug: 'main-thor', pin: 'ses_proxy_thor', path: '/session/main-thor' }),
    null,
    'not the dead page'
  );
  const bn = S.takeBackNotice({ slug: 'main', pin: 'ses_home_main', path: '/session/main' });
  assert.equal(bn.text, "Thor isn't answering — you're still on omarchy.");
  assert.deepEqual(bn.note, { glyph: '×', text: "thor isn't answering · still here" });
  assert.equal(S.takeBackNotice({ slug: 'main' }), null, 'once');
  // the roots bar's home screen (no slug): matched by path; stale after 15 s
  S.goBackNotice({ ...p, back: { path: '/roots/omarchy' } }, 'x');
  assert.equal(S.takeBackNotice({ path: '/roots/omarchy' }, Date.now() + 16_000), null);
  S.goBackNotice({ ...p, back: { path: '/roots/omarchy' } }, 'x');
  assert.equal(S.takeBackNotice({ path: '/roots/omarchy' }).text, 'x');
});

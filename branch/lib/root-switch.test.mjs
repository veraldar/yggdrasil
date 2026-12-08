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
    home: false,
    slug: 'main-thor',
    id: 'ses_proxy_thor',
    href: '/session/main-thor?id=ses_proxy_thor',
    reachable: true,
  });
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

test('the 1.5 s race: C3 in time → its line, said as written (mood tag kept for the tone)', async () => {
  const { f } = fakeC3(200, 200, {
    line: '[calm] Thor here — two jobs running, both quiet. Want a summary?',
    root: 'thor',
    fallback: false,
    waiting: 2,
    id: 'msg_line1',
  });
  const at = Date.now();
  const l = await S.raceLine(
    S.askLine(
      'ses_proxy_thor',
      { heard_after: null, lang: 'en', from: 'omarchy', heard: 'switch to tour', budget_ms: 1800 },
      f
    ),
    { root: 'thor', lang: 'en', at }
  );
  assert.deepEqual(l, {
    text: '[calm] Thor here — two jobs running, both quiet. Want a summary?',
    from: 'brain',
    fallback: false,
    id: 'msg_line1',
  });
  assert.ok(Date.now() - at < 1_000, 'said as soon as it landed');
});

test("the 1.5 s race: C3 late → the phone's fallback at 1.5 s, not later", async () => {
  const { f } = fakeC3(2_400, 200, {
    line: 'Thor here, finally?',
    fallback: false,
    id: 'msg_late',
  });
  const at = Date.now();
  const answer = S.askLine(
    'ses_proxy_thor',
    { heard_after: null, lang: 'en', from: 'omarchy', heard: '', budget_ms: 1300 },
    f
  );
  const l = await S.raceLine(answer, { root: 'thor', lang: 'en', at });
  const took = Date.now() - at;
  assert.deepEqual(l, { text: 'Thor here. Anything for me?', from: 'phone', fallback: true });
  assert.ok(took >= 1_450 && took < 1_800, `fallback at ~1.5 s (took ${took} ms)`);
  // the late answer still arrives: its message is the one marked heard
  assert.equal((await answer).id, 'msg_late');
});

test('the window (lead 12-08): the room back late → a line at 1.7 s is still said', async () => {
  const { f } = fakeC3(1_700, 200, {
    line: 'Thor. Markets closed, nothing moved. Shall I keep watching?',
    fallback: false,
    id: 'msg_17',
  });
  const at = Date.now();
  const ready = new Promise((r) => setTimeout(r, 1_850)); // the reconnect took 1.85 s
  const l = await S.raceLine(
    S.askLine(
      'ses_proxy_thor',
      { heard_after: null, lang: 'en', from: 'omarchy', heard: '', budget_ms: 1800 },
      f
    ),
    { root: 'thor', lang: 'en', at, ready }
  );
  assert.equal(l.from, 'brain');
  assert.equal(l.id, 'msg_17');
});

test('the window: the room never back → the fallback at 2.0 s, never later', async () => {
  const { f } = fakeC3(2_600, 200, { line: 'Thor here, too late?', fallback: false, id: 'msg_26' });
  const at = Date.now();
  const l = await S.raceLine(
    S.askLine(
      'ses_proxy_thor',
      { heard_after: null, lang: 'en', from: 'omarchy', heard: '', budget_ms: 1800 },
      f
    ),
    { root: 'thor', lang: 'en', at, ready: new Promise(() => {}) }
  );
  const took = Date.now() - at;
  assert.equal(l.text, 'Thor here. Anything for me?');
  assert.ok(took >= 1_950 && took < 2_300, `fallback at the 2.0 s cap (took ${took} ms)`);
});

test("the window: the room back early → the fallback at 1.5 s (not the room's time, not 2.0 s)", async () => {
  const { f } = fakeC3(2_600, 200, { line: 'late', fallback: false });
  const at = Date.now();
  const l = await S.raceLine(
    S.askLine('x', { heard_after: null, lang: 'en', from: '', heard: '', budget_ms: 1800 }, f),
    { root: 'hub', lang: 'en', at, ready: Promise.resolve() }
  );
  const took = Date.now() - at;
  assert.equal(l.text, 'Hub here. Anything for me?');
  assert.ok(took >= 1_450 && took < 1_800, `took ${took} ms`);
});

test('startSwitch: the target page signals its room; the line waits for it within the window', async () => {
  const { f } = fakeC3(1_650, 200, {
    line: 'Hub here — mirror in sync. Back to the build?',
    fallback: false,
    id: 'msg_hub',
  });
  const d = S.decide(cmd('hub'), TREE, ON_MAIN);
  const at = Date.now();
  const p = S.startSwitch(d.target, cmd('hub'), d.from, at, { fetch: f });
  setTimeout(() => p.roomReady(), 1_800);
  const l = await p.line;
  assert.equal(l.id, 'msg_hub', 'said: the room came back after the line landed');
  assert.ok(Date.now() - at < 1_900);
});

test('the 1.5 s race: C3 404 (an old root) or a failure → the fallback at once', async () => {
  for (const [status, body] of [
    [404, { error: 'not found' }],
    [502, { error: 'an older root', root_status: 404 }],
    [504, { error: 'late' }],
    [200, { line: '' }],
  ]) {
    const { f } = fakeC3(30, status, body);
    const at = Date.now();
    const l = await S.raceLine(
      S.askLine(
        'ses_proxy_thor',
        { heard_after: null, lang: 'fr', from: 'omarchy', heard: '', budget_ms: 1300 },
        f
      ),
      { root: 'thor', lang: 'fr', at }
    );
    assert.deepEqual(
      l,
      { text: 'Thor ici. Quelque chose pour moi ?', from: 'phone', fallback: true },
      `status ${status}`
    );
    assert.ok(Date.now() - at < 500, `no wait for the budget on ${status}`);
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
    budget_ms: 1800,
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

test('afterSpeech: waits for the deck to go quiet; nothing to say → nothing to wait for', async () => {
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
  const at = Date.now();
  await S.afterSpeech(() => ({ phase }), sub);
  assert.ok(Date.now() - at < 2_000);
});

test('C3 dead-root rule: 502/503 without root_status = the root is dead; 404-root / 504 / 400 = fallback', async () => {
  const at = Date.now();
  const race = (status, body, o = {}) =>
    S.raceLine(
      S.askLine(
        'ses_proxy_thor',
        { heard_after: null, lang: 'en', from: 'omarchy', heard: '', budget_ms: 1800 },
        fakeC3(20, status, body).f
      ),
      { root: 'thor', lang: 'en', at, from: 'omarchy', ...o }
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
  for (const [status, body] of [
    [502, { error: 'old root', root_status: 404 }],
    [504, { error: 'late' }],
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

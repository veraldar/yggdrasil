// Pack manifest + face mixing + session feeds. Run: node --test lib/skin3d/pack.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import './_hooks.mjs';

const { validatePack, packUrl, posterFor, fallbackFor, packHashes, faceWeights, CAPS } =
  await import('./pack.ts');
const { skinStateOf, nextChangeIn, HOLD } = await import('./feeds.ts');

const h = (c) => c.repeat(64);
const f = (c, bytes = 1000, mime = 'image/webp') => ({ hash: h(c), bytes, mime });
const good = () => ({
  format: 1,
  skin: 'vanta3d',
  version: '2026-12-05.1',
  model: f('a', 2_400_000, 'model/gltf-binary'),
  posters: { idle: f('b', 50_000), work: f('c', 52_000) },
  fallback2d: { idle: f('d', 300_000) },
  expressions: { calm: { neutral: 1 }, happy: { happy: 1 }, frustrated: { angry: 0.8 } },
});

test('a good manifest passes; every field is checked', () => {
  assert.deepEqual(validatePack(good()).errors, []);
  const bad = good();
  bad.format = 2;
  bad.skin = 'Vanta 3D';
  bad.model.hash = 'x';
  bad.posters.sleepy = f('e');
  bad.expressions.sad = { sad: 1 };
  bad.expressions.happy = { happy: 2 };
  const { pack, errors } = validatePack(bad);
  assert.equal(pack, null);
  for (const want of [
    'format',
    'skin',
    'model.hash',
    'posters.sleepy',
    'expressions.sad',
    'expressions.happy',
  ])
    assert.ok(
      errors.some((e) => e.startsWith(want)),
      want
    );
  const big = good();
  big.model.bytes = CAPS.model + 1;
  assert.ok(validatePack(big).errors[0].includes('over'));
  const mime = good();
  mime.posters.idle.mime = 'text/html';
  assert.ok(validatePack(mime).errors.some((e) => e.startsWith('posters.idle.mime')));
  assert.deepEqual(validatePack(null).errors, ['not an object']);
});

test('urls, posters, fallbacks, hashes', () => {
  const p = validatePack(good()).pack;
  assert.equal(packUrl(p.model), `/api/file/${h('a')}?mime=model%2Fgltf-binary&cache=skin`);
  assert.equal(posterFor(p, 'work').hash, h('c'));
  assert.equal(posterFor(p, 'err').hash, h('b'), 'a state without its poster shows idle');
  assert.equal(fallbackFor(p, 'done').hash, h('d'));
  assert.equal(fallbackFor({ ...p, fallback2d: undefined }, 'idle'), null);
  assert.deepEqual(
    [...packHashes(p, h('f'))].sort(),
    [h('a'), h('b'), h('c'), h('d'), h('f')].sort()
  );
});

test('face: emotion weights mix the pack table; every named expression is set; unknown ones are left out', () => {
  const p = validatePack(good()).pack;
  assert.deepEqual(faceWeights(p, { calm: 1 }), { neutral: 1, happy: 0, angry: 0 });
  assert.deepEqual(faceWeights(p, { calm: 0.5, happy: 0.5 }), {
    neutral: 0.5,
    happy: 0.5,
    angry: 0,
  });
  assert.deepEqual(faceWeights(p, { frustrated: 1 }), { neutral: 0, happy: 0, angry: 0.8 });
  assert.deepEqual(
    faceWeights(p, { happy: 1 }, (n) => n === 'happy' || n === 'angry'),
    { happy: 1, angry: 0 }
  );
});

test('session → body: error > file in > file out > work > done > idle, with holds', () => {
  const now = 100_000;
  assert.equal(skinStateOf({ busy: false, now }), 'idle');
  assert.equal(skinStateOf({ busy: true, now }), 'work');
  assert.equal(skinStateOf({ busy: false, processing: true, now }), 'work');
  assert.equal(skinStateOf({ busy: false, doneAt: now - 500, now }), 'done');
  assert.equal(skinStateOf({ busy: false, doneAt: now - HOLD.done - 1, now }), 'idle');
  assert.equal(
    skinStateOf({ busy: true, doneAt: now - 10, now }),
    'work',
    'a new turn beats the done hold'
  );
  assert.equal(skinStateOf({ busy: true, inAt: now - 10, now }), 'in');
  assert.equal(skinStateOf({ busy: true, outAt: now - 10, inAt: now - 10, now }), 'in');
  assert.equal(skinStateOf({ busy: true, error: true, inAt: now, now }), 'err');
  assert.equal(skinStateOf({ busy: false, errorAt: now - 1000, now }), 'err');
  assert.equal(nextChangeIn({ busy: false, doneAt: now - 500, inAt: now - 2000, now }), 500);
  assert.equal(nextChangeIn({ busy: false, now }), null);
});

test('views: bundle (json) + atlas (image), capped, kept in the SW cache', () => {
  const p = {
    ...good(),
    views: { bundle: f('e', 4000, 'application/json'), atlas: f('9', 900_000) },
  };
  assert.deepEqual(validatePack(p).errors, []);
  assert.ok(packHashes(p, h('0')).has(h('e')) && packHashes(p, h('0')).has(h('9')));
  const bad = {
    ...good(),
    views: { bundle: f('e', 4000, 'image/webp'), atlas: f('9', CAPS.viewsAtlas + 1) },
  };
  const e = validatePack(bad).errors;
  assert.ok(
    e.some((x) => x.startsWith('views.bundle.mime')) && e.some((x) => x.startsWith('views.atlas:'))
  );
  assert.ok(validatePack({ ...good(), views: 'x' }).errors.includes('views: {bundle, atlas}'));
});

test('faceWeights: a chain face adds to the table (the scheduler splits the share); unknown faces show the base; faces never stick', () => {
  const p = good();
  const known = (n) => ['neutral', 'happy', 'angry', 'greed'].includes(n);
  assert.deepEqual(faceWeights(p, { happy: 0.75 }, known, { greed: 0.25 }), {
    neutral: 0,
    happy: 0.75,
    angry: 0,
    greed: 0.25,
  });
  assert.deepEqual(faceWeights(p, {}, known, { greed: 1 }), {
    neutral: 0,
    happy: 0,
    angry: 0,
    greed: 1,
  });
  // the model has no "sloth": its share shows the base face (every expression 0)
  assert.deepEqual(faceWeights(p, {}, known, { sloth: 1 }), {
    neutral: 0,
    happy: 0,
    angry: 0,
    greed: 0,
  });
  // no faces: greed (a face the model has) is set back to 0, so a chain's face never sticks
  assert.equal(faceWeights(p, { happy: 1 }, known).greed, 0);
});

test('face_films: a bundle (json) and a strip (image) per face, capped, kept in the SW cache', () => {
  const p = {
    ...good(),
    face_films: {
      bundle: f('7', 3000, 'application/json'),
      strips: { happy: f('8', 200_000), envy_glare: f('6', 180_000) },
    },
  };
  assert.deepEqual(validatePack(p).errors, []);
  const hs = packHashes(p, h('0'));
  assert.ok(hs.has(h('7')) && hs.has(h('8')) && hs.has(h('6')));
  const bad = {
    ...good(),
    face_films: { bundle: f('7', 3000, 'application/json'), strips: { 'Bad Name': f('8') } },
  };
  assert.ok(validatePack(bad).errors.some((e) => e.includes('a face name')));
  assert.ok(
    validatePack({ ...good(), face_films: { bundle: f('7', 3000, 'application/json') } }).errors
      .length
  );
});

test('parts: heads / hairs (glTF) and faces (bundles) by id, defaults must exist; the pick resolves with fallbacks', async () => {
  const { resolveParts } = await import('./pack.ts');
  const glb = (c) => f(c, 300_000, 'model/gltf-binary');
  const p = {
    ...good(),
    parts: {
      head: { a: glb('1'), b: glb('2') },
      hair: { 'ponytail-r4': glb('3') },
      face: { calm: { bundle: f('4', 2000, 'application/json'), strips: { neutral: f('5') } } },
      defaults: { head: 'a', hair: 'ponytail-r4', face: null },
    },
  };
  assert.deepEqual(validatePack(p).errors, []);
  const hs = packHashes(p, h('0'));
  for (const c of ['1', '2', '3', '4', '5']) assert.ok(hs.has(h(c)), c);
  assert.ok(
    validatePack({ ...p, parts: { ...p.parts, defaults: { head: 'zzz' } } }).errors.some((e) =>
      e.includes('not one of')
    )
  );
  assert.ok(
    validatePack({ ...p, parts: { head: { a: f('1') } } }).errors.length,
    'a head is a glTF'
  );
  // nothing picked → the defaults; a pick wins; an unknown id → the default; hair null = none
  const r0 = resolveParts(p, {});
  assert.deepEqual([r0.head.id, r0.hair.id, r0.face.id], ['a', 'ponytail-r4', null]);
  const r1 = resolveParts(p, { head: 'b', hair: null, face: 'calm' });
  assert.deepEqual([r1.head.id, r1.hair.id, r1.face.id], ['b', null, 'calm']);
  assert.equal(r1.head.file.hash, h('2'));
  assert.equal(resolveParts(p, { head: 'gone' }).head.id, 'a');
  // no parts in the pack: nothing to attach, the face is the pack's own face films
  const plain = resolveParts(good(), { head: 'a' });
  assert.deepEqual([plain.head.file, plain.hair.file, plain.face.file], [null, null, null]);
});

test('parts: a face is films or a rigged face part (glTF, plan rev 3); the pick resolves to one kind, never both', async () => {
  const { resolveParts, isFaceRig } = await import('./pack.ts');
  const glb = (c) => f(c, 700_000, 'model/gltf-binary');
  const films = { bundle: f('4', 2000, 'application/json'), strips: { neutral: f('5') } };
  const p = {
    ...good(),
    face_films: { bundle: f('6', 2000, 'application/json'), strips: { happy: f('7') } },
    parts: { face: { f14: glb('8'), plate: films }, defaults: { face: 'f14' } },
  };
  assert.deepEqual(validatePack(p).errors, []);
  const hs = packHashes(p, h('0'));
  for (const c of ['4', '5', '8']) assert.ok(hs.has(h(c)), c);
  assert.ok(
    validatePack({ ...p, parts: { face: { f14: f('8') } } }).errors.length,
    'a rigged face is a glTF'
  );
  const r0 = resolveParts(p, {});
  assert.deepEqual(
    [r0.face.id, r0.face.rig?.hash, r0.face.file, r0.face.on],
    ['f14', h('8'), null, 'rig']
  );
  // a rig's lazy extras: validated, cached, and the films to play on the rig
  const extras = { bundle: f('9', 500, 'application/json'), strips: { greed: f('a') } };
  const px = {
    ...p,
    parts: { ...p.parts, face: { ...p.parts.face, f14: { ...glb('8'), extras } } },
  };
  assert.deepEqual(validatePack(px).errors, []);
  assert.ok(packHashes(px, h('0')).has(h('9')) && packHashes(px, h('0')).has(h('a')));
  const rx = resolveParts(px, {});
  assert.deepEqual(
    [rx.face.rig.hash, rx.face.file.bundle.hash, rx.face.on],
    [h('8'), h('9'), 'rig']
  );
  assert.ok(
    validatePack({ ...px, parts: { face: { f14: { ...glb('8'), extras: { bundle: f('9') } } } } })
      .errors.length,
    'extras: {bundle (json), strips}'
  );
  assert.ok(isFaceRig(p.parts.face.f14) && !isFaceRig(films));
  const r1 = resolveParts(p, { face: 'plate' });
  assert.deepEqual(
    [r1.face.id, r1.face.rig, r1.face.file.bundle.hash, r1.face.on],
    ['plate', null, h('4'), 'plate']
  );
  // face null = the head's own face (the pack's films), even when the default is a rigged face
  const rn = resolveParts(p, { face: null });
  assert.deepEqual([rn.face.id, rn.face.rig, rn.face.file.bundle.hash], [null, null, h('6')]);
  // no face part: the pack's own films
  const r2 = resolveParts({ ...p, parts: {} }, {});
  assert.deepEqual([r2.face.id, r2.face.rig, r2.face.file.bundle.hash], [null, null, h('6')]);
});

test("tagTable: the pack's own table wins; else the 7 tags by name, else per tag the 2D's drawn face (focused = the determined face), else the presets", async () => {
  const { tagTable } = await import('./pack.ts');
  const has = (names) => (n) => names.includes(n);
  // the pack gives one: kept as is
  assert.deepEqual(tagTable(good(), has([])), good().expressions);
  const auto = { expressions: {} };
  // a face named after the 7 tags
  const tags = ['calm', 'curious', 'focused', 'determined', 'frustrated', 'proud', 'happy'];
  assert.deepEqual(tagTable(auto, has(tags)).determined, { determined: 1 });
  // the face part (f14): the 2D's cell names; `determined` is the focused face, smug the determined tag
  const f14 = [
    'neutral',
    'happy',
    'angry',
    'sad',
    'skeptical',
    'determined',
    'smug',
    'pride',
    'relaxed',
    'surprised',
  ];
  assert.deepEqual(tagTable(auto, has(f14)), {
    calm: { neutral: 1 },
    curious: { skeptical: 1 },
    focused: { determined: 1 },
    determined: { smug: 1 },
    frustrated: { angry: 1 },
    proud: { pride: 1 },
    happy: { happy: 1 },
  });
  // an older model names that face `serious`
  assert.deepEqual(tagTable(auto, has([...f14, 'serious'])).focused, { serious: 1 });
  // presets only (a plate model): the blends, unknown names left out
  const presets = tagTable(auto, has(['neutral', 'happy', 'angry', 'surprised']));
  assert.deepEqual(presets.curious, { surprised: 0.5 });
  assert.deepEqual(presets.proud, { happy: 0.5 });
});

test("clips: the router's join keys (loops' last movie keys, transfers' joins) are checked", () => {
  const clips = {
    ...f('c', 280_000, 'application/json'),
    kind: 'json',
    names: { 'loop:work': 'state_work' },
  };
  const ok = {
    ...good(),
    clips: { ...clips, keys: { state_work: 0.79167 }, joins: { 'work>deleg': [0.79167, 0] } },
  };
  assert.deepEqual(validatePack(ok).errors, []);
  assert.ok(
    validatePack({ ...ok, clips: { ...ok.clips, keys: { state_work: -1 } } }).errors.length
  );
  assert.ok(
    validatePack({ ...ok, clips: { ...ok.clips, joins: { 'work>deleg': [0.79] } } }).errors.length
  );
  assert.ok(validatePack({ ...ok, clips: { ...ok.clips, joins: { work: [0, 0] } } }).errors.length);
  // several start keys
  assert.deepEqual(
    validatePack({ ...ok, clips: { ...ok.clips, joins: { 'work>deleg': [[0.29, 0.79], 0] } } })
      .errors,
    []
  );
  assert.ok(
    validatePack({ ...ok, clips: { ...ok.clips, joins: { 'work>deleg': [[], 0] } } }).errors.length
  );
});

// A face part's jaw ink (FaceJawInk) fades where the surface faces the camera more than it faced the drawn view.
// Run: node --test lib/skin3d/inkfade.test.mjs (the rendered proof is the private runtime's test/inkfade.test.mjs)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BoxGeometry,
  Mesh,
  MeshBasicMaterial,
  Object3D,
  OrthographicCamera,
  Scene,
  Vector3,
} from 'three';
import './_hooks.mjs';

const { INK_FADE, headForward, inkFadeAlpha, inkFadeShader, inkYawAlpha, patchInkFade } =
  await import('./inkfade.ts');

test('the rule: opaque up to f0 over the drawn view, gone from f1, either face of the layer', () => {
  assert.equal(inkFadeAlpha(0.8, 0.8), 1);
  assert.equal(inkFadeAlpha(0.8 + INK_FADE.f0, 0.8), 1);
  assert.equal(inkFadeAlpha(0.8 + INK_FADE.f1, 0.8), 0);
  assert.ok(Math.abs(inkFadeAlpha(0.8 + (INK_FADE.f0 + INK_FADE.f1) / 2, 0.8) - 0.5) < 1e-9);
  assert.equal(inkFadeAlpha(0.3, 0.9), 1);
  assert.equal(inkFadeAlpha(-0.95, 0.6), inkFadeAlpha(0.95, 0.6));
});

test('the turn: the whole line stays up to ~50° of head turn and is gone past ~70° (either way; facing away: none)', () => {
  const c = (deg) => Math.cos((deg * Math.PI) / 180);
  for (const y of [0, 20, 40, 49]) assert.equal(inkYawAlpha(c(y)), 1, `yaw ${y}`);
  for (const y of [71, 90, 135]) assert.equal(inkYawAlpha(c(y)), 0, `yaw ${y}`);
  assert.equal(inkYawAlpha(-c(30)), 0);
  let last = 1;
  for (let y = 0; y <= 90; y += 1) {
    const a = inkYawAlpha(c(y));
    assert.ok(a <= last + 1e-12);
    last = a;
  }
});

test("the patch: only FaceJawInk, once, chaining the mesh's own hook; inert without the layer", () => {
  const scene = new Scene();
  const head = new Object3D();
  head.rotation.y = Math.PI / 2;
  scene.add(head);
  const ink = new MeshBasicMaterial({ name: 'FaceJawInk' });
  const other = new MeshBasicMaterial({ name: 'FaceSkin' });
  const a = new Mesh(new BoxGeometry(), ink);
  const calls = [];
  a.onBeforeRender = () => calls.push('own');
  scene.add(a, new Mesh(new BoxGeometry(), ink), new Mesh(new BoxGeometry(), other));
  const fwd = headForward(head);
  assert.ok(fwd.distanceTo(new Vector3(-1, 0, 0)) < 1e-6);
  assert.equal(patchInkFade(scene, head, fwd), 2);
  const compile = ink.onBeforeCompile;
  assert.equal(patchInkFade(scene, head, fwd), 2);
  assert.equal(ink.onBeforeCompile, compile);
  assert.equal(other.onBeforeCompile, MeshBasicMaterial.prototype.onBeforeCompile);
  assert.match(ink.customProgramCacheKey(), /\|inkfade$/);
  const cam = new OrthographicCamera();
  cam.position.set(0, 0, 5);
  cam.updateMatrixWorld();
  head.rotation.y = Math.PI / 2 + 0.5;
  head.updateMatrixWorld();
  const shader = {
    uniforms: {},
    fragmentShader: 'void main() {\n  #include <dithering_fragment>\n}',
  };
  ink.onBeforeCompile(shader, null);
  a.onBeforeRender(null, scene, cam, a.geometry, ink, null);
  assert.deepEqual(calls, ['own']);
  const f = shader.uniforms.uInkFront.value;
  assert.ok(Math.abs(f.x - Math.sin(0.5)) < 1e-6 && Math.abs(f.z - Math.cos(0.5)) < 1e-6);
  assert.match(shader.fragmentShader, /isOrthographic \? vec3\( 0\.0, 0\.0, 1\.0 \)/);
  assert.throws(() => inkFadeShader('void main() {}'), /dithering_fragment/);
  const plain = new Scene();
  plain.add(new Mesh(new BoxGeometry(), new MeshBasicMaterial({ name: 'Face' })));
  assert.equal(patchInkFade(plain, head, fwd), 0);
});

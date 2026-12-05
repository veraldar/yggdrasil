/** Vanta 3D player: loads one VRM (1.0, or 0.x turned to face +Z) and plays it with three-vrm.
 *  Framework-free; the skin component (components/skin/skin3d.tsx) wraps it, and the private repo's
 *  headless renderer drives the same code step by step to score frames (the judge rule: every scored
 *  frame is drawn by the phone's code). Nothing here reads the wall clock except the live loop.
 *  World: Y up, metres, the model stands on y = 0 at x = z = 0 and faces +Z (VRM 1.0).
 *  Lives in the lazy chunk only (three + three-vrm): never import it from a page directly. */
import {
  type AnimationAction,
  AnimationClip,
  AnimationMixer,
  type Camera,
  Color,
  DirectionalLight,
  Euler,
  LoopOnce,
  LoopRepeat,
  type Material,
  type Mesh,
  type Object3D,
  PerspectiveCamera,
  Quaternion,
  SRGBColorSpace,
  Scene,
  type Texture,
  Vector3,
  WebGLRenderer,
} from 'three';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { type GLTF, GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { type VRM, VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';
import { type FacesHandle, installFaces } from './faces';
import { type InkFadeOptions, headForward, patchInkFade } from './inkfade';
import { PART_SLOTS, type PartHandle, type PartSlot, attachPart, loadPart } from './parts';
import { type AtlasSource, type ViewsBundle, type ViewsHandle, installViews } from './views';

export type LightSpec = {
  space: 'camera' | 'world';
  dir: [number, number, number];
  intensity: number;
  color: string;
};
export const DEFAULT_LIGHT: LightSpec = Object.freeze({
  space: 'camera',
  dir: [1, 1, 1],
  intensity: Math.PI,
  color: '#ffffff',
}) as LightSpec;
export const APOSE_DEG = 40;

/** 'rest' | 'apose' | {apose_deg} | {bones: {humanBoneName: [x,y,z] degrees (XYZ euler) or a quaternion [x,y,z,w]}} */
export type Pose =
  'rest' | 'apose' | { apose_deg?: number; bones?: Record<string, number[]> } | null | undefined;
export type Look = 'camera' | { yaw_deg?: number; pitch_deg?: number } | null | undefined;
export type PlayerStats = {
  load_ms: number | null;
  fps_med: number | null;
  fps_p5: number | null;
  frames: number;
  gpu: string;
  tex_mb: number;
  /** the drawn views' atlas + depth maps (view-dependent texturing), when a pack has them */
  views_mb: number | null;
  /** the face films' strips loaded now, when a pack has them */
  films_mb: number | null;
  draw_calls: number;
  triangles: number;
};

const _v = new Vector3();
const _q = new Quaternion();
const _e = new Euler();
const DEG = Math.PI / 180;

export function poseBones(pose: Pose): Record<string, number[]> {
  if (pose == null || pose === 'rest') return {};
  const p = pose === 'apose' ? { apose_deg: APOSE_DEG } : pose;
  const out: Record<string, number[]> = {};
  if (typeof p.apose_deg === 'number') {
    // VRM 1.0 normalized space: her left arm points +X, right arm -X. Lower both by apose_deg.
    out.leftUpperArm = [0, 0, -p.apose_deg];
    out.rightUpperArm = [0, 0, p.apose_deg];
  }
  if (p.bones) Object.assign(out, p.bones);
  return out;
}

type PlayerOptions = {
  canvas?: HTMLCanvasElement | OffscreenCanvas;
  renderer?: WebGLRenderer;
  antialias?: boolean;
  alpha?: boolean;
  pixelRatio?: number;
  preserveDrawingBuffer?: boolean;
  /** drop to 30 fps after this long without markActive() */
  idleAfterMs?: number;
  /** keep each mesh's glTF mesh/primitive + a source→loaded vertex map (the renderer's landmarks) */
  sourceInfo?: boolean;
  /** a face part's jaw-ink fade (inkfade.ts): {f0, f1} over INK_FADE */
  inkFade?: InkFadeOptions;
};

type Rest = [Object3D, Vector3, Quaternion, Vector3];

export class VantaPlayer {
  renderer: WebGLRenderer;
  scene = new Scene();
  camera: Camera;
  light = new DirectionalLight(0xffffff, Math.PI);
  lightSpec: LightSpec = { ...DEFAULT_LIGHT };
  vrm: VRM | null = null;
  /** the faces on the face plate: films or cells, cross-faded (faces.ts), when the model has cells */
  faces: FacesHandle | null = null;
  /** view-dependent texturing (views.ts), when the pack has drawn views */
  views: ViewsHandle | null = null;
  /** the views' bundle + atlas, to put them on again after a part swap */
  viewsArgs: [ViewsBundle, AtlasSource] | null = null;
  /** the parts on the body (parts.ts) */
  parts: Partial<Record<PartSlot, PartHandle | null>> = {};
  /** meshes wearing a FaceJawInk layer (inkfade.ts) */
  inkFade = 0;
  private inkFadeOpts: InkFadeOptions = {};
  private inkHead: Object3D | null = null;
  private inkFwd: Vector3 | null = null;
  mixer: AnimationMixer | null = null;
  action: AnimationAction | null = null;
  springs = true;
  lookTarget: 'camera' | null = null;
  idleAfterMs: number;
  sourceInfo: boolean;
  loadMs: number | null = null;
  private _rest: Rest[] = [];
  private _raf = 0;
  private _running = false;
  private _lastActive = 0;
  private _lastFrame = 0;
  private _frameMs: number[] = [];
  private _loadStart = 0;
  private _onVis = () => {
    if (typeof document !== 'undefined' && document.hidden) this._halt();
    else if (this._running) this._kick();
  };
  /** called after each live frame is drawn (the skin's first-frame fade-in, its stats) */
  onFrame: ((dtMs: number) => void) | null = null;
  /** called before each live frame's update: feed the face, mouth and clips here */
  beforeFrame: ((dt: number) => void) | null = null;

  constructor(o: PlayerOptions = {}) {
    this.renderer =
      o.renderer ||
      new WebGLRenderer({
        canvas: o.canvas,
        antialias: o.antialias ?? true,
        alpha: o.alpha ?? true,
        preserveDrawingBuffer: o.preserveDrawingBuffer ?? false,
        powerPreference: 'high-performance',
      });
    this.renderer.outputColorSpace = SRGBColorSpace;
    const dpr = o.pixelRatio ?? (typeof devicePixelRatio === 'number' ? devicePixelRatio : 1);
    this.renderer.setPixelRatio(Math.min(dpr, 2));
    const cam = new PerspectiveCamera(30, 1, 0.05, 50);
    cam.position.set(0, 1.0, 4.5);
    this.camera = cam;
    this.scene.add(this.light, this.light.target);
    this.idleAfterMs = o.idleAfterMs ?? 20000;
    this.sourceInfo = !!o.sourceInfo;
    this.inkFadeOpts = o.inkFade ?? {};
  }

  /** Load a .vrm from a URL or an ArrayBuffer. Resolves with a short description of the model. */
  async load(
    src: string | ArrayBuffer,
    {
      signal,
      onProgress,
    }: { signal?: AbortSignal; onProgress?: (got: number, total: number) => void } = {}
  ) {
    this._loadStart = now();
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    loader.register((parser) => new VRMLoaderPlugin(parser, { autoUpdateHumanBones: true }));
    let gltf: GLTF;
    if (typeof src === 'string') {
      const res = await fetch(src, { signal });
      if (!res.ok) throw new Error(`vrm ${res.status} ${src}`);
      const buf = await readWithProgress(res, onProgress);
      gltf = await loader.parseAsync(buf, src.replace(/[^/]*$/, ''));
    } else {
      gltf = await loader.parseAsync(src, '');
    }
    const vrm = gltf.userData.vrm as VRM | undefined;
    if (!vrm) throw new Error('not a VRM (no VRMC_vrm / VRM extension)');
    if (this.vrm) this.unload();
    if (vrm.meta?.metaVersion === '0') VRMUtils.rotateVRM0(vrm);
    if (this.sourceInfo) recordSourceInfo(gltf);
    VRMUtils.removeUnnecessaryVertices(gltf.scene);
    VRMUtils.combineSkeletons(gltf.scene);
    VRMUtils.combineMorphs(vrm);
    vrm.scene.traverse((o) => {
      o.frustumCulled = false;
    });
    if (vrm.lookAt) vrm.lookAt.autoUpdate = false; // we drive yaw/pitch (or the camera) ourselves
    // face cells cross-fade instead of sliding (faces.ts)
    this.faces = installFaces(vrm);
    // a face's jaw ink fades with the view angle (inkfade.ts): the head's front is taken now, at rest
    this.inkHead = vrm.humanoid?.getRawBoneNode('head') ?? null;
    this.inkFwd = headForward(this.inkHead);
    this.inkFade = patchInkFade(vrm.scene, this.inkHead, this.inkFwd, this.inkFadeOpts);
    this.vrm = vrm;
    this.scene.add(vrm.scene);
    this.mixer = new AnimationMixer(vrm.scene);
    // every node's local transform as loaded: resetState() puts these back, so a state never depends on history
    this._rest = [];
    vrm.scene.traverse((o) =>
      this._rest.push([o, o.position.clone(), o.quaternion.clone(), o.scale.clone()])
    );
    this.resetState();
    return this.describe();
  }

  describe() {
    const vrm = this.need();
    const em = vrm.expressionManager;
    return {
      metaVersion: vrm.meta?.metaVersion,
      name:
        vrm.meta && 'name' in vrm.meta
          ? vrm.meta.name
          : vrm.meta && 'title' in vrm.meta
            ? vrm.meta.title
            : undefined,
      expressions: em ? em.expressions.map((e) => e.expressionName) : [],
      humanBones: Object.keys(vrm.humanoid?.humanBones ?? {}),
      springJoints: vrm.springBoneManager ? vrm.springBoneManager.joints.size : 0,
      materials: (vrm.materials ?? []).map((m) => m.name),
      faces: this.faces
        ? { ...this.faces.info, faces: this.faces.faces, films: this.faces.loaded() }
        : null,
      views: this.views?.info ?? null,
      parts: Object.fromEntries(
        Object.entries(this.parts).flatMap(([k, p]) => (p ? [[k, p.info]] : []))
      ),
    };
  }

  unload() {
    if (!this.vrm) return;
    this.stopClip();
    this.clearViews();
    for (const p of Object.values(this.parts)) p?.detach();
    this.parts = {};
    this.scene.remove(this.vrm.scene);
    VRMUtils.deepDispose(this.vrm.scene);
    this.vrm = null;
    this.mixer = null;
  }

  private need(): VRM {
    if (!this.vrm) throw new Error('no model loaded');
    return this.vrm;
  }

  /** Back to the authored rest: every node as loaded, normalized pose identity, all expressions 0, eyes ahead, springs reset. */
  resetState() {
    const vrm = this.need();
    for (const [o, p, q, sc] of this._rest) {
      o.position.copy(p);
      o.quaternion.copy(q);
      o.scale.copy(sc);
    }
    vrm.humanoid.resetNormalizedPose();
    vrm.expressionManager?.resetValues();
    if (vrm.lookAt) {
      vrm.lookAt.yaw = 0;
      vrm.lookAt.pitch = 0;
    }
    vrm.humanoid.update();
    vrm.scene.updateMatrixWorld(true);
    vrm.springBoneManager?.reset();
  }

  // ---------- face ----------
  hasExpression(name: string) {
    return !!this.vrm?.expressionManager?.getExpression(name);
  }

  /** Set expression weights {name: 0..1}. reset=true zeroes every other expression first. */
  setExpressions(
    weights: Record<string, number> | null | undefined,
    { reset = false }: { reset?: boolean } = {}
  ) {
    const em = this.need().expressionManager;
    if (reset) em?.resetValues();
    const filmOnly: Record<string, number> = {};
    for (const [name, w] of Object.entries(weights || {})) {
      if (!em?.getExpression(name)) {
        // a face that is a film only (faces.ts): weighted by name like an expression
        if (this.faces?.isFilmOnly(name)) {
          filmOnly[name] = clamp01(+w);
          continue;
        }
        throw new Error(
          `unknown expression "${name}"; model has: ${(em?.expressions ?? []).map((e) => e.expressionName).join(', ')}`
        );
      }
      em?.setValue(name, clamp01(+w));
    }
    this.faces?.setExtra(filmOnly);
  }

  /** Loudness mouth (today's app signal, 0..1) on the `aa` viseme (or `name`). Visemes replace it at M6. */
  setMouth(level: number, name = 'aa') {
    if (this.hasExpression(name)) this.need().expressionManager!.setValue(name, clamp01(level));
    if (level > 0.02) this.markActive();
  }

  /** Eyes: {yaw_deg, pitch_deg} (yaw + = her left), 'camera' to follow the camera, or null for straight ahead. */
  setLook(look: Look) {
    const la = this.need().lookAt;
    if (!la) return;
    if (look === 'camera') {
      this.lookTarget = 'camera';
      return;
    }
    this.lookTarget = null;
    la.yaw = look?.yaw_deg ?? 0;
    la.pitch = look?.pitch_deg ?? 0;
  }

  // ---------- body ----------
  /** Static pose on the normalized humanoid (see poseBones). Stops any clip. */
  setPose(pose: Pose) {
    this.stopClip();
    const h = this.need().humanoid;
    h.resetNormalizedPose();
    for (const [bone, deg] of Object.entries(poseBones(pose))) {
      const node = h.getNormalizedBoneNode(bone as Parameters<typeof h.getNormalizedBoneNode>[0]);
      if (!node) throw new Error(`unknown or missing humanoid bone "${bone}"`);
      if (deg.length === 4) node.quaternion.fromArray(deg);
      else node.quaternion.setFromEuler(_e.set(deg[0] * DEG, deg[1] * DEG, deg[2] * DEG, 'XYZ'));
    }
  }

  /** A clip: .vrma (VRM Animation, glTF) or .json (three AnimationClip JSON whose tracks are named
   *  `<humanBoneName>.quaternion|position` or `expression:<name>`). Returns a bound AnimationClip.
   *  `kind` overrides the guess from the URL (pack URLs carry no extension). */
  async loadClip(
    src: string | ArrayBuffer,
    { signal, kind }: { signal?: AbortSignal; kind?: 'json' | 'vrma' } = {}
  ): Promise<AnimationClip> {
    const url = typeof src === 'string' ? src : null;
    const isJson = kind ? kind === 'json' : !!url && /\.json(\?|$)/i.test(url);
    if (url && isJson) {
      const res = await fetch(url, { signal });
      if (!res.ok) throw new Error(`clip ${res.status} ${url}`);
      return this.bindClipJSON(await res.json());
    }
    const { VRMAnimationLoaderPlugin, VRMLookAtQuaternionProxy, createVRMAnimationClip } =
      await import('@pixiv/three-vrm-animation');
    const vrm = this.need();
    if (vrm.lookAt && !vrm.scene.getObjectByName('VRMLookAtQuaternionProxy')) {
      const proxy = new VRMLookAtQuaternionProxy(vrm.lookAt);
      proxy.name = 'VRMLookAtQuaternionProxy';
      vrm.scene.add(proxy);
    }
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    loader.register((parser) => new VRMAnimationLoaderPlugin(parser));
    let buf: ArrayBuffer = src as ArrayBuffer;
    if (url) {
      const res = await fetch(url, { signal });
      if (!res.ok) throw new Error(`clip ${res.status} ${url}`);
      buf = await res.arrayBuffer();
    }
    const gltf = await loader.parseAsync(buf, '');
    const anim = gltf.userData.vrmAnimations?.[0];
    if (!anim) throw new Error('no VRMC_vrm_animation in clip');
    return createVRMAnimationClip(anim, vrm);
  }

  bindClipJSON(json: Parameters<typeof AnimationClip.parse>[0]): AnimationClip {
    // parse() takes the uuid from the JSON: without one every parsed clip has uuid undefined and the mixer (which
    // caches actions by uuid) plays the first clip for all of them (3d-runtime 24d4f1a). A new clip gets its own.
    const parsed = AnimationClip.parse(json);
    const clip = new AnimationClip(parsed.name, parsed.duration, parsed.tracks, parsed.blendMode);
    const vrm = this.need();
    const h = vrm.humanoid,
      em = vrm.expressionManager;
    for (const t of clip.tracks) {
      const m = /^expression:(.+)$/.exec(t.name);
      if (m) {
        const tn = em?.getExpressionTrackName(m[1]);
        if (!tn) throw new Error(`clip track ${t.name}: no such expression`);
        t.name = tn;
        continue;
      }
      const [bone, prop] = t.name.split('.');
      const node = h.getNormalizedBoneNode(bone as Parameters<typeof h.getNormalizedBoneNode>[0]);
      if (!node) throw new Error(`clip track ${t.name}: no humanoid bone "${bone}"`);
      t.name = `${node.name}.${prop}`;
    }
    return clip;
  }

  playClip(
    clip: AnimationClip,
    {
      loop = true,
      fade = 0.25,
      timeScale = 1,
      from = 0,
    }: { loop?: boolean; fade?: number; timeScale?: number; from?: number } = {}
  ) {
    if (!this.mixer) throw new Error('no model loaded');
    const prev = this.action;
    const a = this.mixer.clipAction(clip);
    a.reset();
    a.setLoop(loop ? LoopRepeat : LoopOnce, Infinity);
    a.clampWhenFinished = !loop;
    a.timeScale = timeScale;
    // where to start (seconds): a loop wraps, a once-clip holds its last key
    const d = clip.duration;
    if (from > 0 && d > 0) a.time = loop ? from % d : Math.min(from, d);
    a.play();
    if (prev && prev !== a && fade > 0) prev.crossFadeTo(a, fade, false);
    else if (prev && prev !== a) prev.stop();
    this.action = a;
    this.markActive();
    return a;
  }

  stopClip() {
    this.mixer?.stopAllAction();
    this.action = null;
    this.accents.clear();
  }

  /** Where the current clip is (the router's phase): seconds into it, and whether it loops. */
  clipTime(): { time: number; loop: boolean } | null {
    const a = this.action;
    return a ? { time: a.time, loop: a.loop === LoopRepeat } : null;
  }

  private accents = new Map<AnimationClip, AnimationAction>();
  /** An additive accent (a blend mode 2501 clip, lib/skin3d/router.ts): played once from its start when
   *  its weight rises from 0, then held on its last key, weighing `weight` (its emotion's); 0 stops it. */
  setAccent(clip: AnimationClip, weight: number) {
    if (!this.mixer) return;
    let a = this.accents.get(clip);
    if (weight <= 1e-3) {
      if (a) {
        a.stop();
        this.accents.delete(clip);
      }
      return;
    }
    if (!a) {
      a = this.mixer.clipAction(clip);
      a.reset();
      a.setLoop(LoopOnce, 1);
      a.clampWhenFinished = true;
      a.play();
      this.accents.set(clip, a);
      this.markActive();
    }
    a.setEffectiveWeight(Math.min(1, weight));
  }

  /** Put the current clip at time t (seconds) exactly. */
  seek(t: number) {
    this.mixer?.setTime(t);
  }

  // ---------- simulation ----------
  /** One deterministic step of dt seconds: clip, humanoid, look-at, expressions, constraints, springs, materials. */
  update(
    dt: number,
    { advanceClip = true, materials = true }: { advanceClip?: boolean; materials?: boolean } = {}
  ) {
    const vrm = this.vrm;
    if (!vrm) return;
    if (advanceClip && this.mixer && (this.action || this.accents.size)) this.mixer.update(dt);
    vrm.humanoid.update();
    if (vrm.lookAt) {
      if (this.lookTarget === 'camera') vrm.lookAt.lookAt(this.camera.getWorldPosition(_v));
      vrm.lookAt.update(dt);
    }
    vrm.expressionManager?.update();
    vrm.nodeConstraintManager?.update();
    if (this.springs && vrm.springBoneManager && dt > 0) vrm.springBoneManager.update(dt);
    if (materials)
      for (const m of vrm.materials ?? [])
        (m as Material & { update?: (d: number) => void }).update?.(dt);
    if (materials) this.faces?.tick(dt); // the face films' clocks (not while springs settle)
  }

  /** Reset the springs to the authored rest under the current pose, then run `steps` fixed steps. */
  settleSprings(steps = 120, dt = 1 / 60) {
    const vrm = this.need();
    vrm.humanoid.update();
    vrm.scene.updateMatrixWorld(true);
    vrm.springBoneManager?.reset();
    if (!this.springs) this.update(0, { advanceClip: false, materials: false });
    else for (let i = 0; i < steps; i++) this.update(dt, { advanceClip: false, materials: false });
    // MToon copies texture offset/repeat (what textureTransformBinds expressions set: the face-cell
    // swaps) into its UV-transform uniforms only in material.update(); dt 0 advances no UV animation,
    // so a still stays deterministic (3d-runtime c88206a, found by the model session)
    for (const m of vrm.materials ?? [])
      (m as Material & { update?: (d: number) => void }).update?.(0);
  }

  // ---------- light ----------
  /** light: {space:'camera'|'world', dir:[x,y,z] (towards the light), intensity, color} */
  setLight(spec?: Partial<LightSpec>) {
    this.lightSpec = { ...DEFAULT_LIGHT, ...(spec || {}) };
  }

  syncLight() {
    const L = this.lightSpec;
    _v.fromArray(L.dir).normalize();
    if (L.space === 'camera') {
      this.camera.updateMatrixWorld();
      _v.applyQuaternion(this.camera.getWorldQuaternion(_q));
    }
    this.light.position.copy(_v);
    this.light.target.position.set(0, 0, 0);
    this.light.target.updateMatrixWorld();
    this.light.intensity = L.intensity;
    this.light.color = new Color(L.color);
  }

  // ---------- view ----------
  /** Full body, persp, fills the canvas height with a margin. */
  frameFullBody({ fov = 30, margin = 0.04 }: { fov?: number; margin?: number } = {}) {
    const b = this.extents();
    const h = b.top - b.sole,
      mid = (b.top + b.sole) / 2;
    const cam = this.camera as PerspectiveCamera;
    cam.fov = fov;
    const d = (h * (1 + 2 * margin)) / 2 / Math.tan((fov * DEG) / 2);
    cam.position.set(0, mid, d);
    cam.lookAt(0, mid, 0);
    cam.near = Math.max(0.01, d - 2);
    cam.far = d + 2;
    cam.updateProjectionMatrix();
  }

  /** World extents of every visible vertex (skinning and morphs applied). */
  extents() {
    const vrm = this.need();
    vrm.scene.updateMatrixWorld(true);
    let top = -Infinity,
      sole = Infinity,
      minX = Infinity,
      maxX = -Infinity,
      minZ = Infinity,
      maxZ = -Infinity;
    forEachWorldVertex(vrm.scene, (p) => {
      if (p.y > top) top = p.y;
      if (p.y < sole) sole = p.y;
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.z < minZ) minZ = p.z;
      if (p.z > maxZ) maxZ = p.z;
    });
    return { top, sole, minX, maxX, minZ, maxZ };
  }

  setSize(w: number, h: number) {
    this.renderer.setSize(w, h, false);
    const cam = this.camera as PerspectiveCamera;
    if (cam.isPerspectiveCamera) {
      cam.aspect = w / h;
      cam.updateProjectionMatrix();
    }
  }

  /** The drawings on the head and hair (views.ts). Returns what it set up. */
  setViews(bundle: ViewsBundle, atlas: AtlasSource) {
    this.clearViews();
    this.views = installViews(this, bundle, atlas, forEachWorldVertex);
    this.viewsArgs = [bundle, atlas];
    this.markActive();
    return this.views.info;
  }

  clearViews() {
    this.views?.dispose();
    this.views = null;
    this.viewsArgs = null;
  }

  /** Parts (parts.ts): a head or hair glTF (URL, ArrayBuffer or parsed) on the body by humanoid bone
   *  name, or null to take the slot off; the other parts stay; the drawn views are put on again. */
  async setPart(slot: PartSlot, src: string | ArrayBuffer | GLTF | null, signal?: AbortSignal) {
    if (!PART_SLOTS.includes(slot)) throw new Error(`parts: slot ${slot}`);
    if (src == null && !this.parts[slot]) return null; // nothing on, nothing to take off
    const gltf =
      src == null
        ? null
        : typeof src === 'object' && 'scene' in src
          ? src
          : await loadPart(src, signal);
    const views = this.viewsArgs;
    this.views?.dispose();
    this.views = null;
    this.stopClip();
    this.resetState();
    this.parts[slot]?.detach();
    this.parts[slot] = null;
    if (gltf) this.parts[slot] = attachPart(this, gltf, slot);
    // attachPart moved the part's meshes into the body's scene: its jaw ink (if any) fades too
    if (this.vrm)
      this.inkFade = patchInkFade(this.vrm.scene, this.inkHead, this.inkFwd, this.inkFadeOpts);
    if (views) this.views = installViews(this, views[0], views[1], forEachWorldVertex);
    this.resetState();
    this.markActive();
    return this.parts[slot]?.info ?? null;
  }

  render(camera: Camera = this.camera) {
    this.syncLight();
    this.faces?.sync();
    this.views?.sync(camera);
    this.renderer.render(this.scene, camera);
  }

  // ---------- live loop (phone) ----------
  markActive() {
    this._lastActive = now();
  }

  get running() {
    return this._running;
  }

  start() {
    if (this._running) return;
    this._running = true;
    this._lastActive = now();
    this._lastFrame = 0;
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', this._onVis);
    this._kick();
  }

  stop() {
    this._running = false;
    this._halt();
    if (typeof document !== 'undefined')
      document.removeEventListener('visibilitychange', this._onVis);
  }

  private _kick() {
    if (!this._raf && !(typeof document !== 'undefined' && document.hidden))
      this._raf = requestAnimationFrame((t) => this._tick(t));
  }

  private _halt() {
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = 0;
    this._lastFrame = 0;
  }

  private _tick(t: number) {
    this._raf = 0;
    if (!this._running) return;
    const idle = t - this._lastActive > this.idleAfterMs;
    const minGap = idle ? 1000 / 30 - 2 : 0;
    if (!this._lastFrame || t - this._lastFrame >= minGap) {
      const gapMs = this._lastFrame ? t - this._lastFrame : 1000 / 60;
      const dt = Math.min(gapMs / 1000, 0.1);
      if (this._lastFrame) {
        this._frameMs.push(gapMs);
        if (this._frameMs.length > 600) this._frameMs.shift();
      }
      this._lastFrame = t;
      this.beforeFrame?.(dt);
      this.update(dt);
      this.render();
      if (this.loadMs == null) this.loadMs = Math.round(now() - this._loadStart);
      this.onFrame?.(gapMs);
    }
    this._kick();
  }

  /** The numbers of the [skin3d] diag line. */
  stats(): PlayerStats {
    const f = [...this._frameMs].sort((a, b) => a - b);
    const q = (p: number) =>
      f.length ? f[Math.min(f.length - 1, Math.floor(p * f.length))] : null;
    const fps = (ms: number | null) => (ms ? Math.round(10000 / ms) / 10 : null);
    return {
      load_ms: this.loadMs,
      fps_med: fps(q(0.5)),
      fps_p5: fps(q(0.95)), // the worst 5 % of frames
      frames: f.length,
      gpu: gpuName(this.renderer),
      tex_mb:
        Math.round(
          (estimateTextureBytes(this.scene) +
            (this.views?.gpuBytes ?? 0) +
            (this.faces?.filmBytes ?? 0)) /
            1e5
        ) / 10,
      films_mb: this.faces?.loaded().length ? Math.round(this.faces.filmBytes / 1e5) / 10 : null,
      views_mb: this.views ? Math.round(this.views.gpuBytes / 1e5) / 10 : null,
      draw_calls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
    };
  }

  dispose() {
    this.stop();
    this.unload();
    this.renderer.dispose();
  }
}

// ---------- helpers ----------
type SourceInfo = {
  mesh: number | null;
  meshName: string | null;
  primitive: number;
  sourceVertices: number;
  vertexMap: Int32Array | null;
};

/** Before VRMUtils.removeUnnecessaryVertices compacts each geometry to the vertices its triangles use
 *  (same order), remember each mesh's glTF mesh/primitive and how source vertex indices map to loaded
 *  ones (-1 = never drawn, removed). combineSkeletons / combineMorphs keep the vertex order. */
function recordSourceInfo(gltf: GLTF) {
  const json = gltf.parser.json as { meshes?: { name?: string }[] };
  gltf.scene.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh) return;
    const a = (gltf.parser.associations.get(mesh) || {}) as {
      meshes?: number;
      primitives?: number;
    };
    const g = mesh.geometry,
      n = g.attributes.position.count;
    let map: Int32Array | null = null;
    if (g.index) {
      const used = new Uint8Array(n);
      const ix = g.index.array;
      for (let i = 0; i < ix.length; i++) used[ix[i]] = 1;
      let k = 0,
        all = true;
      map = new Int32Array(n);
      for (let i = 0; i < n; i++) {
        if (used[i]) map[i] = k++;
        else {
          map[i] = -1;
          all = false;
        }
      }
      if (all) map = null; // identity
    }
    const info: SourceInfo = {
      mesh: a.meshes ?? null,
      meshName: a.meshes != null ? (json.meshes?.[a.meshes]?.name ?? null) : null,
      primitive: a.primitives ?? 0,
      sourceVertices: n,
      vertexMap: map,
    };
    mesh.userData.gltf = info;
  });
}

export function forEachWorldVertex(root: Object3D, fn: (p: Vector3, o: Mesh, i: number) => void) {
  const p = new Vector3();
  root.traverseVisible((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh || !mesh.geometry?.attributes?.position) return;
    const n = mesh.geometry.attributes.position.count;
    for (let i = 0; i < n; i++) {
      mesh.getVertexPosition(i, p);
      p.applyMatrix4(mesh.matrixWorld);
      fn(p, mesh, i);
    }
  });
}

export function gpuName(renderer: WebGLRenderer): string {
  try {
    const gl = renderer.getContext();
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return String(
      ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)
    );
  } catch {
    return 'unknown';
  }
}

/** Rough GPU bytes of every texture in the scene (RGBA8, + 1/3 for mipmaps). */
/** three's Nearest/Linear MipmapNearest/MipmapLinear min filters */
const MIPMAP_MIN = new Set<number>([1004, 1005, 1007, 1008]);
export function estimateTextureBytes(root: Object3D): number {
  const seen = new Set<string>();
  let bytes = 0;
  root.traverse((o) => {
    const mat = (o as Mesh).material;
    const mats = mat ? (Array.isArray(mat) ? mat : [mat]) : [];
    for (const m of mats) {
      // the drawn views' and the face films' textures sit in the uniforms too: stats() counts them apart
      const u = (m as Material & { uniforms?: Record<string, { value: unknown }> }).uniforms;
      const vals: unknown[] = u
        ? Object.entries(u)
            .filter(([k]) => !/^(vdt|faceFilm)/.test(k))
            .map(([, x]) => x.value)
        : Object.values(m);
      for (const v of vals) {
        const t = v as Texture | null;
        if (!t || !(t as Texture).isTexture || t.isRenderTargetTexture) continue;
        const id = t.source?.uuid ?? t.uuid;
        if (seen.has(id)) continue;
        seen.add(id);
        const img = t.image as { width?: number; height?: number } | undefined;
        // three builds mipmaps only for a mipmap min filter (the models' samplers are LINEAR: none)
        const mips = t.generateMipmaps !== false && MIPMAP_MIN.has(t.minFilter);
        bytes += (img?.width || 0) * (img?.height || 0) * 4 * (mips ? 4 / 3 : 1);
      }
    }
  });
  return bytes;
}

async function readWithProgress(
  res: Response,
  onProgress?: (got: number, total: number) => void
): Promise<ArrayBuffer> {
  if (!onProgress || !res.body) return res.arrayBuffer();
  const total = +(res.headers.get('content-length') || 0);
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    got += value.length;
    onProgress(got, total);
  }
  const out = new Uint8Array(got);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out.buffer;
}

const clamp01 = (x: number) => (x > 1 ? 1 : x > 0 ? x : 0);
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

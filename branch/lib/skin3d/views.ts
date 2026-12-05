/** View-dependent texturing (VDT): the head (and body) wear the owner's drawings. Each drawn view is an
 *  RGBA crop with an orthographic matrix from model space IN THE DRAWING POSE to its uv. At load the
 *  model is posed as drawn (the bundle's pose clip), every vertex's skinned position is stored as an
 *  attribute (drawPos: the drawing then follows the skeleton) and one depth map per view is rendered
 *  on the drawing's own pixel grid. Per fragment, each view that may paint the material adds its texel
 *  at uv_i = M_i · drawPos if the point was visible in it, weighted priority_i · max(0, eye·dir_i)^k
 *  with the eye carried into drawing space through the material's follow bone. Flat shading, no MToon
 *  outline; the face cells (textureTransformBinds on their own material) are left alone. The private
 *  repo's renderer runs the same code (3d/runtime/player/views.js; format in its VIEWS.md). Lazy chunk. */
import {
  type AnimationClip,
  Box2,
  BufferAttribute,
  BufferGeometry,
  Camera,
  Color,
  DataTexture,
  DoubleSide,
  type IUniform,
  LinearFilter,
  LinearMipmapLinearFilter,
  type Material,
  Matrix3,
  Matrix4,
  MeshDepthMaterial,
  NearestFilter,
  type Object3D,
  RGBADepthPacking,
  RGBAFormat,
  SRGBColorSpace,
  type Scene,
  Texture,
  UnsignedByteType,
  Vector2,
  Vector3,
  Vector4,
  type WebGLProgramParametersWithUniforms,
  WebGLRenderTarget,
  type WebGLRenderer,
} from 'three';
import type { VRM } from '@pixiv/three-vrm';
import type { Pose } from './player';

/** views one material may loop over / views in one bundle */
export const VDT_MAX = 12;
export const VDT_TOTAL_MAX = 16;
export const VDT_DEFAULTS = {
  k: 8,
  depth_eps_m: 0.004,
  fallback: 0.05,
  depth_scale: 1,
  filter: 'linear',
  /** the views a fragment blends at most: the best `pick` that see it, each weighing what it has over
   *  the next best (0 = all; the 3D lead 12-05: 3, a phone's cost) */
  pick: 3,
  /** a view fades out where its texels would be stretched — (n·eye)/(n·dir) between these (n = the
   *  drawn surface's normal); 1 at its own camera, so the drawn views stay exact. [0, 0] = off */
  stretch: [2, 4] as readonly [number, number],
} as const;
/** the bone whose rotation carries the eye into drawing space when the bundle does not say: the head
 *  for head-ish materials, the chest for the rest */
export const followOf = (follow: string | Record<string, string> | undefined, material: string) =>
  (typeof follow === 'string' ? follow : follow?.[material]) ??
  (/head|hair|face|ear|brow|eye/i.test(material) ? 'head' : 'chest');
/** a view's weight for a material (0: the view does not paint it) */
export const priorityOf = (view: ViewsBundle['views'][number], material: string) => {
  if (!view.materials.includes(material)) return 0;
  const p = view.priority;
  return p == null ? 1 : typeof p === 'number' ? p : (p[material] ?? 1);
};

export type ViewsBundle = {
  format?: 1;
  version?: 1;
  views: {
    name: string;
    matrix: number[];
    materials: string[];
    rect: [number, number, number, number];
    dir?: [number, number, number];
    priority?: number | Record<string, number>;
  }[];
  atlas: { width: number; height: number };
  /** the drawing pose: a three AnimationClip JSON (at t = 0) or a still pose */
  pose_clip?: Parameters<typeof AnimationClip.parse>[0];
  pose?: Pose | string;
  cutout?: string[];
  follow?: string | Record<string, string>;
  k?: number;
  depth_eps_m?: number;
  depth_bias_m?: number;
  fallback?: number;
  depth_scale?: number;
  filter?: 'linear' | 'nearest';
  pick?: number;
  stretch?: [number, number];
};
export type AtlasSource =
  { data: Uint8Array; width: number; height: number } | ImageBitmap | HTMLImageElement;
export type ViewsInfo = {
  views: string[];
  materials: string[];
  per_material: Record<string, { views: string[]; follow: string }>;
  outlines_hidden: number;
  cutout: string[];
  atlas: [number, number];
  depth: [number, number];
  gpu_kb: number;
  k: number;
  fallback: number;
  filter: 'linear' | 'nearest';
  pose: 'clip' | 'still' | 'rest';
};
export type ViewsHandle = {
  info: ViewsInfo;
  gpuBytes: number;
  sync(camera: Camera): void;
  dispose(): void;
};
type Host = {
  vrm: VRM | null;
  renderer: WebGLRenderer;
  scene: Scene;
  resetState(): void;
  setPose(p: Pose): void;
  stopClip(): void;
  seek(t: number): void;
  bindClipJSON(json: Parameters<typeof AnimationClip.parse>[0]): AnimationClip;
  playClip(clip: AnimationClip, o?: { loop?: boolean; fade?: number }): unknown;
};
type Uniforms = Record<string, IUniform>;
type Patchable = Material & {
  name: string;
  isOutline?: boolean;
  isMToonMaterial?: boolean;
  onBeforeCompile: (shader: WebGLProgramParametersWithUniforms, renderer: WebGLRenderer) => void;
  customProgramCacheKey: () => string;
};

const PATCH = new WeakMap<
  Material,
  {
    N: number;
    shared: Uniforms;
    own: Uniforms;
    base: Patchable['onBeforeCompile'];
    baseKey: Patchable['customProgramCacheKey'];
    pick: number;
  }
>();

const DRAW_POS = 'vdtDrawPos';
const DRAW_NRM = 'vdtDrawNormal';
const VERT_PARS = `
attribute vec3 vdtDrawPos;
attribute vec3 vdtDrawNormal;
varying vec3 vVdtPos;
varying vec3 vVdtNormal;
`;
const VERT_MAIN = `
  vVdtPos = vdtDrawPos;
  vVdtNormal = vdtDrawNormal;
`;
const FRAG_PARS = (N: number, PICK: number) => `
#define VDT_N ${N}
#define VDT_PICK ${PICK}
varying vec3 vVdtPos;
varying vec3 vVdtNormal;
uniform sampler2D vdtAtlas;
uniform sampler2D vdtDepth;
uniform mat4 vdtM[ VDT_N ];
uniform vec4 vdtRect[ VDT_N ];
uniform vec4 vdtDRect[ VDT_N ];
uniform vec2 vdtDRange[ VDT_N ];
uniform vec3 vdtDir[ VDT_N ];
uniform float vdtPrio[ VDT_N ];
uniform int vdtOrder[ VDT_N ];
uniform int vdtActive;
uniform vec2 vdtTexel;
uniform mat3 vdtViewToDraw;
uniform float vdtK;
uniform float vdtEps;
uniform float vdtFallback;
uniform float vdtCutout;
uniform vec2 vdtStretch;

vec4 vdtShade( const in vec4 baked ) {
  vec3 eyeV = isOrthographic ? vec3( 0.0, 0.0, 1.0 ) : normalize( vViewPosition );
  vec3 eyeD = normalize( vdtViewToDraw * eyeV );
  // derivatives once, in uniform control flow: the views below are skipped per fragment
  vec3 dPx = dFdx( vVdtPos );
  vec3 dPy = dFdy( vVdtPos );
  // the surface as drawn: a texel drawn foreshortened (small n·dir) and seen squarely (large n·eye) stretches by
  // (n·eye) / (n·dir) — a view fades out between vdtStretch.x and .y of that (1 at its own camera: exact there)
  vec3 nD = normalize( vVdtNormal );
  float nE = max( dot( nD, eyeD ), 0.0 );
  // pass 1: the views that see this point (angle weight, inside the drawing, not occluded), the best VDT_PICK of
  // them kept, and the next best (bw[ VDT_PICK ])
  int bi[ VDT_PICK + 1 ];
  float bw[ VDT_PICK + 1 ];
  for ( int t = 0; t <= VDT_PICK; t ++ ) { bi[ t ] = -1; bw[ t ] = 0.0; }
  for ( int j = 0; j < VDT_N; j ++ ) {
    // the player lists the views that can matter from this camera first (vdtActive of them): the rest never run
    if ( j >= vdtActive ) break;
    int i = vdtOrder[ j ];
    // the angle weight before any fetch
    float w = vdtPrio[ i ] * pow( max( dot( eyeD, vdtDir[ i ] ), 0.0 ), vdtK );
    if ( vdtStretch.y > 0.0 ) w *= 1.0 - smoothstep( vdtStretch.x, vdtStretch.y, nE / max( dot( nD, vdtDir[ i ] ), 1e-3 ) );
    if ( w < 1e-4 || w <= bw[ VDT_PICK ] ) continue;
    vec4 q = vdtM[ i ] * vec4( vVdtPos, 1.0 );
    vec2 uv = q.xy / q.w;
    if ( uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0 ) continue;
    vec2 ds = vdtDRect[ i ].xy + vec2( uv.x, 1.0 - uv.y ) * vdtDRect[ i ].zw;
    float zmap = unpackRGBAToDepth( textureLod( vdtDepth, clamp( ds, vdtDRect[ i ].xy, vdtDRect[ i ].xy + vdtDRect[ i ].zw ), 0.0 ) );
    float z = ( q.z / q.w - vdtDRange[ i ].x ) * vdtDRange[ i ].y;
    if ( z > zmap + vdtEps * vdtDRange[ i ].y ) continue;
    // into the sorted list
    int k = VDT_PICK;
    for ( int t = VDT_PICK; t > 0; t -- ) {
      if ( bw[ t - 1 ] >= w ) break;
      bw[ t ] = bw[ t - 1 ];
      bi[ t ] = bi[ t - 1 ];
      k = t - 1;
    }
    bw[ k ] = w;
    bi[ k ] = i;
  }
  // pass 2: their drawings, each weighing what it has over the best one left out, so a view fades out as it falls
  // to that rank (no pop); with VDT_PICK or fewer views seeing the point the weights are the plain ones
  float floorW = bw[ VDT_PICK ];
  vec3 rgb = vec3( 0.0 );
  float a = 0.0;
  float wsum = 0.0;
  for ( int t = 0; t < VDT_PICK; t ++ ) {
    int i = bi[ t ];
    if ( i < 0 ) break;
    float w = bw[ t ] - floorW;
    if ( w < 1e-6 ) continue;
    vec4 q = vdtM[ i ] * vec4( vVdtPos, 1.0 );
    vec2 uv = q.xy / q.w;
    vec2 s = vdtRect[ i ].xy + uv * vdtRect[ i ].zw;
    mat3 L = mat3( vdtM[ i ] );
    vec4 c = textureGrad( vdtAtlas, clamp( s, vdtRect[ i ].xy + 0.5 * vdtTexel, vdtRect[ i ].xy + vdtRect[ i ].zw - 0.5 * vdtTexel ), ( L * dPx ).xy * vdtRect[ i ].zw, ( L * dPy ).xy * vdtRect[ i ].zw );
    rgb += w * c.a * c.rgb;
    a += w * c.a;
    wsum += w;
  }
  vec3 col = mix( baked.rgb, rgb / max( a, 1e-8 ), smoothstep( 0.0, vdtFallback, a ) );
  // the cut-out fades to the material's own alpha as the views fall away (no jump where the last weight drops out)
  float alpha = mix( baked.a, a / max( wsum, 1e-8 ), smoothstep( 0.0, vdtFallback, wsum ) );
  return vec4( col, alpha );
}
`;
const FRAG_BAKED = `  vec4 vdtBaked = diffuseColor;
  // VDT: the views' alpha decides (below)
`;
const FRAG_OUT = `  {
    vec4 vdt = vdtShade( vdtBaked );
    if ( vdtCutout > 0.5 && vdt.a < 0.5 ) discard;
    col = vdt.rgb;
    diffuseColor.a = 1.0;
  }
`;

/** Patch MToon's shaders for VDT (N views). Throws when MToon's sources moved (a three-vrm upgrade). */
export function vdtInject(
  shader: { vertexShader: string; fragmentShader: string },
  N: number,
  PICK: number = N
) {
  const once = (
    src: string,
    find: string,
    put: (x: string) => string,
    last: boolean,
    label: string
  ) => {
    const i = last ? src.lastIndexOf(find) : src.indexOf(find);
    if (i < 0) throw new Error(`VDT: MToon ${label} has no "${find.trim()}" (three-vrm changed?)`);
    return src.slice(0, i) + put(find) + src.slice(i + find.length);
  };
  let v = shader.vertexShader;
  let f = shader.fragmentShader;
  v = once(v, 'void main() {', (x) => VERT_PARS + x, false, 'vertex');
  v = once(v, '#include <begin_vertex>', (x) => x + VERT_MAIN, false, 'vertex');
  f = once(
    f,
    'void main() {',
    (x) => FRAG_PARS(N, Math.max(1, Math.min(PICK, N))) + x,
    false,
    'fragment'
  );
  f = once(f, '#include <alphatest_fragment>', () => FRAG_BAKED, false, 'fragment');
  f = once(
    f,
    'gl_FragColor = vec4( col, diffuseColor.a );',
    (x) => FRAG_OUT + '  ' + x,
    true,
    'fragment'
  );
  shader.vertexShader = v;
  shader.fragmentShader = f;
}

function patch(m: Patchable, N: number, shared: Uniforms, own: Uniforms, pick: number = N) {
  const base = m.onBeforeCompile;
  const baseKey = m.customProgramCacheKey;
  const P = pick > 0 ? Math.min(pick, N) : N;
  m.onBeforeCompile = function (shader, renderer) {
    base.call(this, shader, renderer);
    vdtInject(shader, N, P);
    Object.assign(shader.uniforms, shared, own);
  };
  m.customProgramCacheKey = function () {
    return `${baseKey.call(this)}|vdt${N}p${P}`;
  };
  // three keeps one uniforms object per material (its last compile): drop the cached programs so a
  // re-install never draws with stale textures
  m.dispose();
  m.needsUpdate = true;
  PATCH.set(m, { N, shared, own, base, baseKey, pick });
}

/** A clone of a VDT material gets the same patch, sharing the same textures. */
export function vdtAdopt(src: Material, clone: Material) {
  const p = PATCH.get(src);
  if (p) patch(clone as Patchable, p.N, p.shared, p.own, p.pick);
}

function depthCamera(M: Matrix4, dmin: number, dmax: number) {
  const cam = new Camera();
  cam.matrixAutoUpdate = false;
  cam.matrixWorldAutoUpdate = false;
  const span = dmax - dmin;
  const S = new Matrix4().set(
    2,
    0,
    0,
    -1,
    0,
    -2,
    0,
    1,
    0,
    0,
    2 / span,
    -1 - (2 * dmin) / span,
    0,
    0,
    0,
    1
  );
  cam.projectionMatrix.copy(S).multiply(M);
  cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
  return cam;
}

/** Shape checks for a bundle (the pack's views.bundle.json); throws on the first problem. */
export function checkBundle(b: unknown): asserts b is ViewsBundle {
  const x = b as ViewsBundle;
  if (!x || (x.format ?? x.version) !== 1) throw new Error('views: format (or version) 1');
  if (!Array.isArray(x.views) || !x.views.length || x.views.length > VDT_TOTAL_MAX)
    throw new Error(`views: 1..${VDT_TOTAL_MAX} views`);
  if (!(x.atlas?.width > 0 && x.atlas?.height > 0)) throw new Error('views: atlas size');
  for (const v of x.views) {
    if (!Array.isArray(v.matrix) || v.matrix.length !== 16 || !v.matrix.every(Number.isFinite))
      throw new Error(`views ${v.name}: matrix`);
    if (!Array.isArray(v.rect) || v.rect.length !== 4) throw new Error(`views ${v.name}: rect`);
    if (!Array.isArray(v.materials) || !v.materials.length)
      throw new Error(`views ${v.name}: materials`);
  }
}

/** the model as drawn: the bundle's pose clip at t = 0, a still pose object, or rest */
function drawingPose(host: Host, vrm: VRM, bundle: ViewsBundle) {
  host.stopClip(); // a clip left in the mixer would blend into the drawing pose
  host.resetState();
  vrm.expressionManager?.update(); // morphs at rest: drawPos is the neutral surface
  if (bundle.pose_clip) {
    host.playClip(host.bindClipJSON(bundle.pose_clip), { fade: 0, loop: false });
    host.seek(0);
  } else if (bundle.pose && typeof bundle.pose === 'object') host.setPose(bundle.pose);
  vrm.humanoid.update();
  vrm.scene.updateMatrixWorld(true);
}

type MeshLike = Object3D & {
  isMesh?: boolean;
  isSkinnedMesh?: boolean;
  material?: Material | Material[];
  geometry: BufferGeometry;
  getVertexPosition(i: number, target: Vector3): Vector3;
};

/** Install VDT on a loaded player (see the module comment). */
export function installViews(
  host: Host,
  bundle: ViewsBundle,
  atlas: AtlasSource,
  forEachWorldVertex: (root: Object3D, fn: (p: Vector3, o: Object3D) => void) => void
): ViewsHandle {
  const vrm = host.vrm;
  if (!vrm) throw new Error('VDT: load a model first');
  checkBundle(bundle);
  const o = {
    ...VDT_DEFAULTS,
    ...bundle,
    depth_eps_m: bundle.depth_eps_m ?? bundle.depth_bias_m ?? VDT_DEFAULTS.depth_eps_m,
  };
  const views = bundle.views;
  const AW = atlas.width;
  const AH = atlas.height;
  if (AW !== bundle.atlas.width || AH !== bundle.atlas.height)
    throw new Error(
      `VDT: atlas ${AW}x${AH}, the bundle says ${bundle.atlas.width}x${bundle.atlas.height}`
    );

  const nearest = o.filter === 'nearest';
  const tex =
    'data' in atlas
      ? new DataTexture(atlas.data, AW, AH, RGBAFormat, UnsignedByteType)
      : new Texture(atlas);
  tex.colorSpace = SRGBColorSpace;
  tex.flipY = false;
  tex.premultiplyAlpha = false;
  tex.generateMipmaps = !nearest;
  tex.minFilter = nearest ? NearestFilter : LinearMipmapLinearFilter;
  tex.magFilter = nearest ? NearestFilter : LinearFilter;
  tex.needsUpdate = true;

  const M = views.map((v) => new Matrix4().fromArray(v.matrix));
  const dirs = views.map((v, k) => {
    const e = M[k].elements;
    return (v.dir ? new Vector3(...v.dir) : new Vector3(-e[2], -e[6], -e[10])).normalize();
  });

  // which materials, on which meshes
  const names = new Set(views.flatMap((v) => v.materials));
  const targets: [MeshLike, Patchable][] = [];
  const outlines: Patchable[] = [];
  vrm.scene.traverse((obj) => {
    const mesh = obj as MeshLike;
    if (!mesh.isMesh || !mesh.material) return;
    for (const mat of ([] as Material[]).concat(mesh.material)) {
      const m = mat as Patchable;
      if (!m.isMToonMaterial) continue;
      if (m.isOutline) {
        if (names.has(m.name.replace(/ \(Outline\)$/, ''))) outlines.push(m);
        continue;
      }
      if (names.has(m.name)) targets.push([mesh, m]);
    }
  });
  if (!targets.length) throw new Error(`VDT: no MToon material named ${[...names].join(', ')}`);
  const mats = [...new Set(targets.map(([, m]) => m))];
  for (const m of mats) {
    const n = views.filter((v) => priorityOf(v, m.name) > 0).length;
    if (n > VDT_MAX) throw new Error(`VDT: ${n} views paint ${m.name}, at most ${VDT_MAX}`);
  }

  // the model as drawn: drawPos per vertex, the follow bones, the depth maps
  drawingPose(host, vrm, bundle);
  const geoms = new Set<BufferGeometry>();
  const v3 = new Vector3();
  for (const [mesh] of targets) {
    if (geoms.has(mesh.geometry)) continue;
    geoms.add(mesh.geometry);
    const n = mesh.geometry.attributes.position.count;
    const arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      mesh.getVertexPosition(i, v3).applyMatrix4(mesh.matrixWorld);
      arr[i * 3] = v3.x;
      arr[i * 3 + 1] = v3.y;
      arr[i * 3 + 2] = v3.z;
    }
    mesh.geometry.setAttribute(DRAW_POS, new BufferAttribute(arr, 3));
    // the drawn surface's own normals (smooth, from drawPos and the triangles): how squarely each view saw a point
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(arr, 3));
    if (mesh.geometry.index) g.setIndex(mesh.geometry.index);
    g.computeVertexNormals();
    mesh.geometry.setAttribute(DRAW_NRM, g.getAttribute('normal'));
    g.setIndex(null);
    g.dispose();
  }
  const follow = new Map<string, { node: Object3D; draw: Matrix4; uniform: IUniform<Matrix3> }>();
  for (const m of mats) {
    const b = followOf(o.follow, m.name);
    if (follow.has(b)) continue;
    const node = vrm.humanoid.getRawBoneNode(
      b as Parameters<typeof vrm.humanoid.getRawBoneNode>[0]
    );
    if (!node) throw new Error(`VDT: no humanoid bone "${b}" (follow for ${m.name})`);
    follow.set(b, { node, draw: node.matrixWorld.clone(), uniform: { value: new Matrix3() } });
  }
  // the depth maps' occluders: everything but a hair part the bundle does not paint. A swapped hair is not
  // the drawn surface: it neither hides the painted surface nor moves the depth ranges, so putting it on
  // changes only its own pixels; head and face parts are the drawn surface (PARTS.md).
  const painted = new Set<Object3D>(targets.map(([mesh]) => mesh as unknown as Object3D));
  const occludes = (o: Object3D) => o.userData?.vantaPart !== 'hair' || painted.has(o);
  const ranges = M.map(() => [Infinity, -Infinity]);
  forEachWorldVertex(vrm.scene, (p, o) => {
    if (!occludes(o)) return;
    for (let k = 0; k < views.length; k++) {
      const e = M[k].elements;
      const d = e[2] * p.x + e[6] * p.y + e[10] * p.z + e[14];
      if (d < ranges[k][0]) ranges[k][0] = d;
      if (d > ranges[k][1]) ranges[k][1] = d;
    }
  });
  for (const r of ranges) {
    const pad = Math.max(0.01, (r[1] - r[0]) * 0.02);
    r[0] -= pad;
    r[1] += pad;
  }
  // the depth atlas = the colour atlas's layout (scaled): each view's visibility on its own pixel grid
  const ds = Math.min(1, Math.max(0.125, o.depth_scale));
  const DW = Math.max(1, Math.round(AW * ds));
  const DH = Math.max(1, Math.round(AH * ds));
  // the atlas keeps no depth buffer: each view draws into a scratch target (with one) the size of the largest
  // view, then its pixels are copied into place — the depth buffer lives only while the maps are drawn
  const rt = new WebGLRenderTarget(DW, DH, {
    minFilter: NearestFilter,
    magFilter: NearestFilter,
    generateMipmaps: false,
    depthBuffer: false,
  });
  const sizes = views.map((v) => {
    const [x, y, w, h] = v.rect;
    const cx = Math.round(x * ds);
    const cw = Math.max(1, Math.round((x + w) * ds) - cx);
    const top = Math.round(y * ds);
    const ch = Math.max(1, Math.round((y + h) * ds) - top);
    return { cx, cw, ch, cy: DH - top - ch };
  });
  const scratch = new WebGLRenderTarget(
    Math.max(...sizes.map((z) => z.cw)),
    Math.max(...sizes.map((z) => z.ch)),
    {
      minFilter: NearestFilter,
      magFilter: NearestFilter,
      generateMipmaps: false,
      depthBuffer: true,
    }
  );
  const r = host.renderer;
  const saved = {
    target: r.getRenderTarget(),
    autoClear: r.autoClear,
    alpha: r.getClearAlpha(),
    color: r.getClearColor(new Color()),
  };
  const depthMat = new MeshDepthMaterial({ depthPacking: RGBADepthPacking, side: DoubleSide });
  const hiddenParts: Object3D[] = [];
  vrm.scene.traverse((o) => {
    if ((o as MeshLike).isMesh && o.visible && !occludes(o)) {
      o.visible = false;
      hiddenParts.push(o);
    }
  });
  const prevOverride = host.scene.overrideMaterial;
  host.scene.overrideMaterial = depthMat;
  r.autoClear = false;
  r.setClearColor(0xffffff, 1);
  r.setRenderTarget(rt);
  r.clear(true, false, false);
  const drect: Vector4[] = [];
  const region = new Box2();
  const at = new Vector2();
  for (let k = 0; k < views.length; k++) {
    // the view's rect in GL rows (bottom-up); integer pixels so the viewport and the sampling agree
    const { cx, cy, cw, ch } = sizes[k];
    scratch.viewport.set(0, 0, cw, ch);
    scratch.scissor.set(0, 0, cw, ch);
    scratch.scissorTest = true;
    r.setRenderTarget(scratch);
    r.clear(true, true, false);
    r.render(host.scene, depthCamera(M[k], ranges[k][0], ranges[k][1]));
    region.min.set(0, 0);
    region.max.set(cw, ch);
    r.copyTextureToTexture(scratch.texture, rt.texture, region, at.set(cx, cy));
    drect.push(new Vector4(cx / DW, cy / DH, cw / DW, ch / DH));
  }
  scratch.dispose();
  host.scene.overrideMaterial = prevOverride;
  for (const o of hiddenParts) o.visible = true;
  depthMat.dispose();
  r.setRenderTarget(saved.target);
  r.setClearColor(saved.color, saved.alpha);
  r.autoClear = saved.autoClear;
  host.stopClip();
  host.resetState();

  const shared: Uniforms = {
    vdtAtlas: { value: tex },
    vdtDepth: { value: rt.texture },
    vdtTexel: { value: new Vector2(1 / AW, 1 / AH) },
    vdtK: { value: o.k },
    vdtEps: { value: o.depth_eps_m },
    vdtFallback: { value: o.fallback },
    vdtStretch: { value: new Vector2(...(Array.isArray(o.stretch) ? o.stretch : [0, 0])) },
  };
  const rect = views.map(
    (v) => new Vector4(v.rect[0] / AW, v.rect[1] / AH, v.rect[2] / AW, v.rect[3] / AH)
  );
  const drange = ranges.map(([a, b]) => new Vector2(a, 1 / (b - a)));

  // each material gets ITS views only (fewer loop iterations); outlines hidden
  const cut = new Set(o.cutout ?? []);
  const patched: {
    m: Patchable;
    views: string[];
    follow: string;
    own: Uniforms;
    idx: number[];
  }[] = [];
  const hidden: Patchable[] = [];
  for (const m of mats) {
    if (PATCH.has(m)) continue;
    const idx = views.map((v, k) => (priorityOf(v, m.name) > 0 ? k : -1)).filter((k) => k >= 0);
    const fb = followOf(o.follow, m.name);
    const own: Uniforms = {
      vdtM: { value: idx.map((k) => M[k]) },
      vdtRect: { value: idx.map((k) => rect[k]) },
      vdtDRect: { value: idx.map((k) => drect[k]) },
      vdtDRange: { value: idx.map((k) => drange[k]) },
      vdtDir: { value: idx.map((k) => dirs[k]) },
      vdtPrio: { value: idx.map((k) => priorityOf(views[k], m.name)) },
      vdtViewToDraw: follow.get(fb)!.uniform,
      vdtCutout: { value: cut.has(m.name) ? 1 : 0 },
      vdtOrder: { value: idx.map((_, j) => j) },
      vdtActive: { value: idx.length },
    };
    patch(m, idx.length, shared, own, o.pick);
    patched.push({ m, views: idx.map((k) => views[k].name), follow: fb, own, idx });
  }
  for (const m of outlines)
    if (m.visible) {
      m.visible = false;
      hidden.push(m);
    }

  const gpuBytes = Math.round((AW * AH * 4 * (nearest ? 3 : 4)) / 3 + DW * DH * 4);
  const m4 = new Matrix4();
  const inv = new Matrix4();
  const eye = new Vector3();
  return {
    info: {
      views: views.map((v) => v.name),
      materials: patched.map((p) => p.m.name),
      per_material: Object.fromEntries(
        patched.map((p) => [p.m.name, { views: p.views, follow: p.follow }])
      ),
      outlines_hidden: hidden.length,
      cutout: [...cut],
      atlas: [AW, AH],
      depth: [DW, DH],
      gpu_kb: Math.round(gpuBytes / 1024),
      k: o.k,
      fallback: o.fallback,
      filter: nearest ? 'nearest' : 'linear',
      pose: bundle.pose_clip ? 'clip' : bundle.pose ? 'still' : 'rest',
    },
    gpuBytes,
    sync(camera: Camera) {
      camera.updateMatrixWorld();
      for (const f of follow.values()) {
        f.node.updateWorldMatrix(true, false);
        inv.copy(f.node.matrixWorld).invert();
        m4.copy(f.draw).multiply(inv).multiply(camera.matrixWorld);
        f.uniform.value.setFromMatrix4(m4);
      }
      // per material: the views that can matter from this camera, first (perspective: the eye swings
      // up to the half-diagonal field of view across the image)
      const cam = camera as Camera & {
        isPerspectiveCamera?: boolean;
        fov?: number;
        aspect?: number;
      };
      const margin = cam.isPerspectiveCamera
        ? Math.atan(Math.tan(((cam.fov ?? 30) * Math.PI) / 360) * Math.hypot(1, cam.aspect ?? 1))
        : 0;
      for (const p of patched) {
        const e = (follow.get(p.follow)!.uniform.value as Matrix3).elements;
        eye.set(e[6], e[7], e[8]).normalize();
        const live: number[] = [];
        const rest: number[] = [];
        p.idx.forEach((k, j) => {
          const ang = Math.max(0, Math.acos(Math.min(1, Math.max(-1, eye.dot(dirs[k])))) - margin);
          const w = ang >= Math.PI / 2 ? 0 : priorityOf(views[k], p.m.name) * Math.cos(ang) ** o.k;
          (w >= 1e-4 ? live : rest).push(j);
        });
        p.own.vdtOrder.value = [...live, ...rest];
        p.own.vdtActive.value = live.length;
      }
    },
    dispose() {
      for (const { m } of patched) {
        const p = PATCH.get(m);
        if (!p) continue;
        m.onBeforeCompile = p.base;
        m.customProgramCacheKey = p.baseKey;
        m.dispose();
        m.needsUpdate = true;
        PATCH.delete(m);
      }
      for (const g of geoms) {
        g.deleteAttribute(DRAW_POS);
        g.deleteAttribute(DRAW_NRM);
      }
      for (const m of hidden) m.visible = true;
      tex.dispose();
      rt.dispose();
    },
  };
}

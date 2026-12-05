/** View-dependent texturing (VDT): the head and hair wear the owner's drawings. Each drawn view is an
 *  RGBA crop with an orthographic matrix from bind space to its uv; per fragment, every view that may
 *  paint the material adds its texel at uv_i = M_i · (bind-pose position) if the point was visible in
 *  that view (depth maps rendered once at load), weighted by max(0, eye·dir_i)^k with the eye carried
 *  into bind space through the follow bone (the head). Flat shading, no MToon outline; the face cells
 *  (textureTransformBinds on their own material) are left alone. The private repo's renderer runs the
 *  same code (3d/runtime/player/views.js; format in its VIEWS.md). Lazy chunk only. */
import {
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

export const VDT_MAX = 8;
export const VDT_DEFAULTS = {
  k: 8,
  depth_bias_m: 0.004,
  fallback: 0.001,
  depth_px: 512,
  follow: 'head',
  filter: 'linear',
} as const;

export type ViewsBundle = {
  format: 1;
  views: {
    name: string;
    matrix: number[];
    materials: string[];
    rect: [number, number, number, number];
  }[];
  atlas: { width: number; height: number };
  cutout?: string[];
  follow?: string;
  depth_pose?: Pose;
  k?: number;
  depth_bias_m?: number;
  fallback?: number;
  depth_px?: number;
  filter?: 'linear' | 'nearest';
};
export type AtlasSource =
  { data: Uint8Array; width: number; height: number } | ImageBitmap | HTMLImageElement;
export type ViewsInfo = {
  views: string[];
  materials: string[];
  outlines_hidden: number;
  cutout: string[];
  atlas: [number, number];
  depth: [number, number];
  gpu_kb: number;
  k: number;
  follow: string;
  filter: 'linear' | 'nearest';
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
  }
>();

const VERT_PARS = `
varying vec3 vVdtPos;
uniform mat4 vdtModel;
`;
const VERT_MAIN = `
  #ifdef USE_SKINNING
    vVdtPos = ( bindMatrix * vec4( position, 1.0 ) ).xyz;
  #else
    vVdtPos = ( vdtModel * vec4( position, 1.0 ) ).xyz;
  #endif
`;
const FRAG_PARS = (N: number) => `
#define VDT_N ${N}
varying vec3 vVdtPos;
uniform sampler2D vdtAtlas;
uniform sampler2D vdtDepth;
uniform mat4 vdtM[ VDT_N ];
uniform vec4 vdtRect[ VDT_N ];
uniform vec4 vdtDRect[ VDT_N ];
uniform vec2 vdtDRange[ VDT_N ];
uniform vec3 vdtDir[ VDT_N ];
uniform float vdtUse[ VDT_N ];
uniform vec2 vdtTexel;
uniform mat3 vdtViewToBind;
uniform float vdtK;
uniform float vdtBias;
uniform float vdtFallback;
uniform float vdtCutout;

vec4 vdtShade( const in vec4 baked ) {
  vec3 eyeV = isOrthographic ? vec3( 0.0, 0.0, 1.0 ) : normalize( vViewPosition );
  vec3 eyeB = normalize( vdtViewToBind * eyeV );
  vec3 rgb = vec3( 0.0 );
  float a = 0.0;
  float wsum = 0.0;
  for ( int i = 0; i < VDT_N; i ++ ) {
    vec4 q = vdtM[ i ] * vec4( vVdtPos, 1.0 );
    vec2 uv = q.xy / q.w;
    float inside = step( 0.0, uv.x ) * step( uv.x, 1.0 ) * step( 0.0, uv.y ) * step( uv.y, 1.0 );
    vec2 s = vdtRect[ i ].xy + uv * vdtRect[ i ].zw;
    vec4 c = textureGrad( vdtAtlas, clamp( s, vdtRect[ i ].xy + 0.5 * vdtTexel, vdtRect[ i ].xy + vdtRect[ i ].zw - 0.5 * vdtTexel ), dFdx( s ), dFdy( s ) );
    vec2 ds = vdtDRect[ i ].xy + vec2( uv.x, 1.0 - uv.y ) * vdtDRect[ i ].zw;
    float zmap = unpackRGBAToDepth( texture2D( vdtDepth, clamp( ds, vdtDRect[ i ].xy, vdtDRect[ i ].xy + vdtDRect[ i ].zw ) ) );
    float z = ( q.z / q.w - vdtDRange[ i ].x ) * vdtDRange[ i ].y;
    float vis = step( z, zmap + vdtBias * vdtDRange[ i ].y );
    float w = vdtUse[ i ] * inside * vis * pow( max( dot( eyeB, vdtDir[ i ] ), 0.0 ), vdtK );
    rgb += w * c.a * c.rgb;
    a += w * c.a;
    wsum += w;
  }
  vec3 col = mix( baked.rgb, rgb / max( a, 1e-8 ), smoothstep( 0.0, vdtFallback, a ) );
  float alpha = wsum > 0.0 ? a / wsum : baked.a;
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
export function vdtInject(shader: { vertexShader: string; fragmentShader: string }, N: number) {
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
  f = once(f, 'void main() {', (x) => FRAG_PARS(N) + x, false, 'fragment');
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

function patch(m: Patchable, N: number, shared: Uniforms, own: Uniforms) {
  const base = m.onBeforeCompile;
  const baseKey = m.customProgramCacheKey;
  m.onBeforeCompile = function (shader, renderer) {
    base.call(this, shader, renderer);
    vdtInject(shader, N);
    Object.assign(shader.uniforms, shared, own);
  };
  m.customProgramCacheKey = function () {
    return `${baseKey.call(this)}|vdt${N}`;
  };
  // three keeps one uniforms object per material (its last compile): drop the cached programs so a
  // re-install never draws with stale textures
  m.dispose();
  m.needsUpdate = true;
  PATCH.set(m, { N, shared, own, base, baseKey });
}

/** A clone of a VDT material gets the same patch, sharing the same textures. */
export function vdtAdopt(src: Material, clone: Material) {
  const p = PATCH.get(src);
  if (p) patch(clone as Patchable, p.N, p.shared, p.own);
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
  if (!x || x.format !== 1) throw new Error('views: format 1');
  if (!Array.isArray(x.views) || !x.views.length || x.views.length > VDT_MAX)
    throw new Error(`views: 1..${VDT_MAX} views`);
  if (!(x.atlas?.width > 0 && x.atlas?.height > 0)) throw new Error('views: atlas size');
  for (const v of x.views) {
    if (!Array.isArray(v.matrix) || v.matrix.length !== 16 || !v.matrix.every(Number.isFinite))
      throw new Error(`views ${v.name}: matrix`);
    if (!Array.isArray(v.rect) || v.rect.length !== 4) throw new Error(`views ${v.name}: rect`);
    if (!Array.isArray(v.materials) || !v.materials.length)
      throw new Error(`views ${v.name}: materials`);
  }
}

/** Install VDT on a loaded player (see the module comment). */
export function installViews(
  host: Host,
  bundle: ViewsBundle,
  atlas: AtlasSource,
  forEachWorldVertex: (root: Object3D, fn: (p: Vector3) => void) => void
): ViewsHandle {
  const vrm = host.vrm;
  if (!vrm) throw new Error('VDT: load a model first');
  checkBundle(bundle);
  const o = { ...VDT_DEFAULTS, ...bundle };
  const views = bundle.views;
  const N = views.length;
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
  const dirs = M.map((m) => {
    const e = m.elements;
    return new Vector3(-e[2], -e[6], -e[10]).normalize();
  });

  host.resetState();
  const follow = vrm.humanoid.getRawBoneNode(
    o.follow as Parameters<typeof vrm.humanoid.getRawBoneNode>[0]
  );
  if (!follow) throw new Error(`VDT: no humanoid bone "${o.follow}"`);
  vrm.scene.updateMatrixWorld(true);
  const followBind = follow.matrixWorld.clone();

  if (o.depth_pose) host.setPose(o.depth_pose);
  vrm.humanoid.update();
  vrm.scene.updateMatrixWorld(true);
  const ranges = M.map(() => [Infinity, -Infinity]);
  forEachWorldVertex(vrm.scene, (p) => {
    for (let k = 0; k < N; k++) {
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
  const cell = o.depth_px;
  const cols = Math.ceil(Math.sqrt(N));
  const rows = Math.ceil(N / cols);
  const rt = new WebGLRenderTarget(cols * cell, rows * cell, {
    minFilter: NearestFilter,
    magFilter: NearestFilter,
    generateMipmaps: false,
    depthBuffer: true,
  });
  const r = host.renderer;
  const saved = {
    target: r.getRenderTarget(),
    autoClear: r.autoClear,
    alpha: r.getClearAlpha(),
    color: r.getClearColor(new Color()),
  };
  const depthMat = new MeshDepthMaterial({ depthPacking: RGBADepthPacking, side: DoubleSide });
  const prevOverride = host.scene.overrideMaterial;
  host.scene.overrideMaterial = depthMat;
  r.autoClear = false;
  r.setRenderTarget(rt);
  r.setClearColor(0xffffff, 1);
  r.clear(true, true, false);
  const drect: Vector4[] = [];
  for (let k = 0; k < N; k++) {
    const cx = (k % cols) * cell;
    const cy = Math.floor(k / cols) * cell;
    rt.viewport.set(cx, cy, cell, cell);
    rt.scissor.set(cx, cy, cell, cell);
    rt.scissorTest = true;
    r.setRenderTarget(rt);
    r.render(host.scene, depthCamera(M[k], ranges[k][0], ranges[k][1]));
    drect.push(new Vector4(cx / rt.width, cy / rt.height, cell / rt.width, cell / rt.height));
  }
  rt.scissorTest = false;
  rt.viewport.set(0, 0, rt.width, rt.height);
  rt.scissor.set(0, 0, rt.width, rt.height);
  host.scene.overrideMaterial = prevOverride;
  depthMat.dispose();
  r.setRenderTarget(saved.target);
  r.setClearColor(saved.color, saved.alpha);
  r.autoClear = saved.autoClear;
  host.resetState();

  const shared: Uniforms = {
    vdtAtlas: { value: tex },
    vdtDepth: { value: rt.texture },
    vdtM: { value: M },
    vdtRect: {
      value: views.map(
        (v) => new Vector4(v.rect[0] / AW, v.rect[1] / AH, v.rect[2] / AW, v.rect[3] / AH)
      ),
    },
    vdtDRect: { value: drect },
    vdtDRange: { value: ranges.map(([a, b]) => new Vector2(a, 1 / (b - a))) },
    vdtDir: { value: dirs },
    vdtTexel: { value: new Vector2(1 / AW, 1 / AH) },
    vdtViewToBind: { value: new Matrix3() },
    vdtK: { value: o.k },
    vdtBias: { value: o.depth_bias_m },
    vdtFallback: { value: o.fallback },
  };

  const names = new Set(views.flatMap((v) => v.materials));
  const cut = new Set(o.cutout ?? []);
  const patched: Patchable[] = [];
  const hidden: Patchable[] = [];
  vrm.scene.updateMatrixWorld(true);
  vrm.scene.traverse((obj) => {
    const mesh = obj as Object3D & {
      isMesh?: boolean;
      isSkinnedMesh?: boolean;
      material?: Material | Material[];
    };
    if (!mesh.isMesh || !mesh.material) return;
    for (const mat of ([] as Material[]).concat(mesh.material)) {
      const m = mat as Patchable;
      if (!m.isMToonMaterial) continue;
      if (m.isOutline) {
        if (names.has(m.name.replace(/ \(Outline\)$/, '')) && m.visible) {
          m.visible = false;
          hidden.push(m);
        }
        continue;
      }
      if (!names.has(m.name) || PATCH.has(m)) continue;
      const own: Uniforms = {
        vdtUse: { value: views.map((v) => (v.materials.includes(m.name) ? 1 : 0)) },
        vdtCutout: { value: cut.has(m.name) ? 1 : 0 },
        vdtModel: { value: mesh.isSkinnedMesh ? new Matrix4() : mesh.matrixWorld.clone() },
      };
      patch(m, N, shared, own);
      patched.push(m);
    }
  });
  if (!patched.length) {
    tex.dispose();
    rt.dispose();
    for (const m of hidden) m.visible = true;
    throw new Error(`VDT: no MToon material named ${[...names].join(', ')}`);
  }

  const gpuBytes = Math.round((AW * AH * 4 * (nearest ? 3 : 4)) / 3 + rt.width * rt.height * 8);
  const m4 = new Matrix4();
  const inv = new Matrix4();
  return {
    info: {
      views: views.map((v) => v.name),
      materials: patched.map((m) => m.name),
      outlines_hidden: hidden.length,
      cutout: [...cut],
      atlas: [AW, AH],
      depth: [rt.width, rt.height],
      gpu_kb: Math.round(gpuBytes / 1024),
      k: o.k,
      follow: o.follow,
      filter: nearest ? 'nearest' : 'linear',
    },
    gpuBytes,
    sync(camera: Camera) {
      follow.updateWorldMatrix(true, false);
      camera.updateMatrixWorld();
      inv.copy(follow.matrixWorld).invert();
      m4.copy(followBind).multiply(inv).multiply(camera.matrixWorld);
      (shared.vdtViewToBind.value as Matrix3).setFromMatrix4(m4);
    },
    dispose() {
      for (const m of patched) {
        const p = PATCH.get(m);
        if (!p) continue;
        m.onBeforeCompile = p.base;
        m.customProgramCacheKey = p.baseKey;
        m.dispose();
        m.needsUpdate = true;
        PATCH.delete(m);
      }
      for (const m of hidden) m.visible = true;
      tex.dispose();
      rt.dispose();
    },
  };
}

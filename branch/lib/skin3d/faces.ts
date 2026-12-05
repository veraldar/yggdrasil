/** Faces on the face plate (3d/EXPRESSIONS.md; owner steer 2: expressions ship as FILMS). The plate
 *  shows a mix of the two strongest faces; each side is the face's 2D film (frames tiled in a strip, at
 *  that film's own time, through its uv matrix) or, while no film is loaded for it, the face's cell of
 *  the Face atlas (a VRM expression's textureTransformBinds). At load the player takes the cells'
 *  binds over (expressions are still set by name; no UV slides) and patches the material's shader to
 *  sample both sides and blend them. A face's weight comes from its expression (bundle.faces may map
 *  one to another, calm → neutral) or, for faces that are films only, from weights set by that name;
 *  the base face takes 1 − Σ. A film's clock starts at frame 0 (= the sheet cell) when its face rises
 *  from 0. The private repo's renderer runs the same code (3d/runtime/player/faces.js). Lazy chunk.
 *  Talking stays the 2D films' job: no mouth morph is driven. */
import {
  DataTexture,
  type IUniform,
  LinearFilter,
  type Material,
  Matrix3,
  RGBAFormat,
  SRGBColorSpace,
  Texture,
  UnsignedByteType,
  Vector2,
  Vector4,
  type WebGLProgramParametersWithUniforms,
  type WebGLRenderer,
} from 'three';
import type { VRM, VRMExpression } from '@pixiv/three-vrm';

const BASE = '(base)';
type Cell = { offset: Vector2; scale: Vector2 };
type CellBind = {
  material: Material & { map?: Texture | null };
  offset: Vector2;
  scale: Vector2;
  _properties: { name: string; initialOffset: Vector2; initialScale: Vector2 }[];
  clearAppliedWeight(): void;
};
type Patchable = Material & {
  name: string;
  map?: Texture | null;
  onBeforeCompile: (shader: WebGLProgramParametersWithUniforms, renderer: WebGLRenderer) => void;
  customProgramCacheKey: () => string;
};
/** one film in a face-films bundle (the private repo's tools/face-films.mjs) */
export type FaceFilm = {
  strip: string;
  frames: number;
  fps: number;
  cols: number;
  rows: number;
  w: number;
  h: number;
  /** row-major 3×3: plate uv (u, v, 1) → the film frame's uv */
  uv_matrix: number[];
  loop?: boolean;
};
export type FaceFilmsBundle = {
  format: 1;
  base?: string;
  faces?: Record<string, string>;
  films: Record<string, FaceFilm>;
};
export type FacesInfo = { materials: string[]; cells: string[] };
export type FacesState = {
  a: string;
  b: string;
  t: number;
  film_a: string | null;
  film_b: string | null;
  frame_a: number | null;
  frame_b: number | null;
};
export type FacesHandle = {
  readonly info: FacesInfo;
  attachMaterial(m: Material): void;
  detachMaterial(m: Material): void;
  /** a rigged face part's expressions joined the manager: their texture cells become the handle's */
  addExpressions(exs: VRMExpression[]): void;
  /** …and left: their cells go, and plates only they had are let go */
  releaseExpressions(exs: VRMExpression[]): void;
  readonly state: FacesState;
  readonly faces: string[];
  readonly filmBytes: number;
  /** on: 'plate' (a head's face plate) or 'rig' (a rigged face part's extras, on its own materials) */
  setFilms(bundle: FaceFilmsBundle | null, opts?: { on?: 'plate' | 'rig' }): void;
  addFilm(
    face: string,
    image: ImageBitmap | { data: Uint8Array; width: number; height: number }
  ): void;
  removeFilm(face: string): void;
  wanted(): string[];
  showing(): string[];
  loaded(): string[];
  setExtra(weights: Record<string, number>): void;
  isFilmOnly(name: string): boolean;
  setTimes(t: number | Record<string, number> | null): void;
  tick(dt: number): void;
  sync(): void;
};

const PATCH = new WeakMap<
  Material,
  {
    uniforms: Record<string, IUniform>;
    base: Patchable['onBeforeCompile'];
    baseKey: Patchable['customProgramCacheKey'];
  }
>();

const isCellBind = (b: unknown): b is CellBind => {
  const x = b as Partial<CellBind> | null;
  return (
    !!x &&
    !!(x.offset as Vector2 | undefined)?.isVector2 &&
    !!(x.scale as Vector2 | undefined)?.isVector2 &&
    Array.isArray(x._properties) &&
    !!x.material
  );
};

/** the two strongest of [{key, w}] (ties: key order) and how much of the second to show */
export function pickCells(entries: { key: string; w: number }[]) {
  const e = entries
    .filter((x) => x.w > 0)
    .sort((p, q) => q.w - p.w || (p.key < q.key ? -1 : p.key > q.key ? 1 : 0));
  if (!e.length) return { a: BASE, b: BASE, t: 0 };
  const a = e[0];
  const b = e[1] ?? e[0];
  return { a: a.key, b: b.key, t: b === a ? 0 : b.w / (a.w + b.w) };
}

/** a film's frame at time t (seconds): looping, or held on its last frame */
export const frameAt = (film: { frames: number; fps: number; loop?: boolean }, t: number) => {
  const i = Math.floor(Math.max(0, t) * film.fps + 1e-6);
  return film.loop === false ? Math.min(i, film.frames - 1) : i % film.frames;
};

const FRAG_PARS = `
uniform mat3 faceA;
uniform mat3 faceB;
uniform float faceT;
uniform sampler2D faceFilmA;
uniform sampler2D faceFilmB;
uniform mat3 faceFilmMatA;
uniform mat3 faceFilmMatB;
uniform vec4 faceTileA;
uniform vec4 faceTileB;
uniform vec2 faceTexelA;
uniform vec2 faceTexelB;
vec4 faceSide( sampler2D cellMap, mat3 cell, sampler2D film, mat3 fm, vec4 tile, vec2 texel, vec2 uv0 ) {
  if ( tile.z > 0.0 ) {
    vec2 f = clamp( ( fm * vec3( uv0, 1.0 ) ).xy, 0.0, 1.0 );
    vec2 s = tile.xy + f * tile.zw;
    return texture2D( film, clamp( s, tile.xy + 0.5 * texel, tile.xy + tile.zw - 0.5 * texel ) );
  }
  return texture2D( cellMap, ( cell * vec3( uv0, 1.0 ) ).xy );
}
`;

/** Patch MToon's fragment shader: the map and the shade texture take the two sides and mix; the
 *  other textures of the material follow the stronger cell. Throws when MToon's sources moved. */
export function faceInject(shader: { fragmentShader: string }) {
  let f = shader.fragmentShader;
  const swap = (find: string, put: string) => {
    const i = f.indexOf(find);
    if (i < 0) throw new Error(`faces: MToon fragment has no "${find}" (three-vrm changed?)`);
    f = f.slice(0, i) + put + f.slice(i + find.length);
  };
  const both = (tex: string) =>
    `mix( faceSide( ${tex}, faceA, faceFilmA, faceFilmMatA, faceTileA, faceTexelA, uv ), faceSide( ${tex}, faceB, faceFilmB, faceFilmMatB, faceTileB, faceTexelB, uv ), faceT )`;
  swap('void main() {', FRAG_PARS + 'void main() {');
  swap(
    'vec4 sampledDiffuseColor = texture2D( map, mapUv );',
    `vec4 sampledDiffuseColor = ${both('map')};`
  );
  swap(
    'material.shadeColor *= texture2D( shadeMultiplyTexture, shadeMultiplyTextureUv ).rgb;',
    `material.shadeColor *= ${both('shadeMultiplyTexture')}.rgb;`
  );
  for (const t of ['normalMap', 'emissiveMap', 'rimMultiplyTexture'])
    f = f.split(`( ${t}UvTransform * vec3( uv, 1 ) )`).join('( faceA * vec3( uv, 1 ) )');
  shader.fragmentShader = f;
}

function patch(m: Patchable, uniforms: Record<string, IUniform>) {
  const base = m.onBeforeCompile;
  const baseKey = m.customProgramCacheKey;
  m.onBeforeCompile = function (shader, renderer) {
    base.call(this, shader, renderer);
    faceInject(shader);
    Object.assign(shader.uniforms, uniforms);
  };
  m.customProgramCacheKey = function () {
    return `${baseKey.call(this)}|faces2`;
  };
  m.dispose();
  m.needsUpdate = true;
  PATCH.set(m, { uniforms, base, baseKey });
}

/** a clone of a face material keeps the faces, sharing the uniforms */
export function faceAdopt(src: Material, clone: Material) {
  const p = PATCH.get(src);
  if (p) patch(clone as Patchable, p.uniforms);
}

let EMPTY: DataTexture | null = null;
const empty = () => {
  if (!EMPTY) {
    EMPTY = new DataTexture(
      new Uint8Array([255, 255, 255, 255]),
      1,
      1,
      RGBAFormat,
      UnsignedByteType
    );
    EMPTY.needsUpdate = true;
  }
  return EMPTY;
};

type Side = {
  film: IUniform<Texture>;
  mat: IUniform<Matrix3>;
  tile: IUniform<Vector4>;
  texel: IUniform<Vector2>;
};
type LoadedFilm = FaceFilm & {
  tex: Texture;
  SW: number;
  SH: number;
  matrix: Matrix3;
  bytes: number;
};

/** Take the faces over from three-vrm (see the module comment). The handle exists for every VRM: a
 *  head part's face material can join later (attachMaterial), a rigged face part's expressions too
 *  (addExpressions); faces without expressions come by name, as films. A cell belongs to its
 *  expression: while another expression of that name is on (a face part replaced the body's), the
 *  cell rests and its material shows its base. */
export function installFaces(vrm: VRM): FacesHandle {
  const emOf = () => vrm.expressionManager;
  type Found = { cells: Map<string, Cell>; owner: Map<string, VRMExpression>; base: Cell };
  type Plate = {
    m: Patchable;
    cellMtx: Map<string, Matrix3>;
    owner: Map<string, VRMExpression>;
    uniforms: Record<string, IUniform> & {
      faceA: IUniform<Matrix3>;
      faceB: IUniform<Matrix3>;
      faceT: IUniform<number>;
    };
    sides: [Side, Side];
    /** a rigged face's plate: its cells only, no films */
    rig: boolean;
  };
  const list: Plate[] = [];
  const matrixOf = (m: Patchable, c: Cell) => {
    const tex = m.map;
    return new Matrix3().setUvTransform(
      c.offset.x,
      c.offset.y,
      c.scale.x,
      c.scale.y,
      tex?.rotation ?? 0,
      tex?.center?.x ?? 0,
      tex?.center?.y ?? 0
    );
  };
  /** a face plate: the material's own texture is its base cell; its cells (if any) the expressions' */
  const plate = (m: Patchable, e: Found, rig: boolean) => {
    const cellMtx = new Map<string, Matrix3>([
      [BASE, matrixOf(m, e.base)],
      ...[...e.cells].map(([n, c]) => [n, matrixOf(m, c)] as [string, Matrix3]),
    ]);
    const side = (): Side => ({
      film: { value: empty() },
      mat: { value: new Matrix3() },
      tile: { value: new Vector4(0, 0, 0, 0) },
      texel: { value: new Vector2(1, 1) },
    });
    const A = side();
    const B = side();
    const uniforms = {
      faceA: { value: cellMtx.get(BASE)!.clone() },
      faceB: { value: cellMtx.get(BASE)!.clone() },
      faceT: { value: 0 },
      faceFilmA: A.film,
      faceFilmB: B.film,
      faceFilmMatA: A.mat,
      faceFilmMatB: B.mat,
      faceTileA: A.tile,
      faceTileB: B.tile,
      faceTexelA: A.texel,
      faceTexelB: B.texel,
    };
    patch(m, uniforms);
    list.push({ m, cellMtx, owner: new Map(e.owner), uniforms, sides: [A, B], rig });
  };
  /** take the texture cells of these expressions over: their materials become (or join) plates */
  const adopt = (exs: VRMExpression[], rig: boolean) => {
    const mats = new Map<Patchable, Found>();
    for (const ex of exs) {
      for (const b of [...ex.binds]) {
        if (!isCellBind(b)) continue;
        b.clearAppliedWeight();
        const m = b.material as Patchable;
        let e = mats.get(m);
        if (!e) {
          const p = b._properties.find((x) => x.name === 'map') ?? b._properties[0];
          e = {
            cells: new Map(),
            owner: new Map(),
            base: {
              offset: p ? p.initialOffset.clone() : new Vector2(),
              scale: p ? p.initialScale.clone() : new Vector2(1, 1),
            },
          };
          mats.set(m, e);
        }
        e.cells.set(ex.expressionName, { offset: b.offset.clone(), scale: b.scale.clone() });
        e.owner.set(ex.expressionName, ex);
        ex.deleteBind(b);
      }
    }
    for (const [m, e] of mats) {
      const x = list.find((y) => y.m === m);
      if (!x) {
        plate(m, e, rig);
        continue;
      }
      for (const [n, c] of e.cells) {
        x.cellMtx.set(n, matrixOf(m, c));
        x.owner.set(n, e.owner.get(n)!);
      }
    }
  };
  /** a plate's cell of that name counts while its own expression is the one on */
  const cellOk = (x: Plate, n: string) =>
    x.cellMtx.has(n) &&
    (n === BASE || !x.owner.has(n) || emOf()?.getExpression(n) === x.owner.get(n));
  const cellsOf = (x: Plate) => [...x.cellMtx.keys()].filter((n) => n !== BASE && cellOk(x, n));
  const unpatch = (m: Patchable) => {
    const p = PATCH.get(m);
    if (p) {
      m.onBeforeCompile = p.base;
      m.customProgramCacheKey = p.baseKey;
      m.dispose();
      m.needsUpdate = true;
      PATCH.delete(m);
    }
  };
  adopt(emOf()?.expressions ?? [], false);

  let filmsDecl: Record<string, FaceFilm> = {};
  let faceOf: Record<string, string> = {};
  let baseFace = 'neutral';
  let filmsOn: 'plate' | 'rig' = 'plate';
  const films = new Map<string, LoadedFilm>();
  const extra = new Map<string, number>();
  const clocks = new Map<string, number>();
  const lastW = new Map<string, number>();
  let fixedTimes: number | Record<string, number> | null = null;
  const exprNames = () => (emOf()?.expressions ?? []).map((x) => x.expressionName);
  const isCell = (n: string) => list.some((x) => cellOk(x, n));
  const faceOfExpr = (n: string) => faceOf[n] ?? n;
  const state: FacesState = {
    a: BASE,
    b: BASE,
    t: 0,
    film_a: null,
    film_b: null,
    frame_a: null,
    frame_b: null,
  };

  const faceWeights = () => {
    const w = new Map<string, number>();
    let sum = 0;
    for (const n of exprNames()) {
      const f = faceOfExpr(n);
      if (!isCell(n) && !films.has(f) && !(f in filmsDecl)) continue;
      const x = Math.max(0, Math.min(1, emOf()?.getExpression(n)?.weight ?? 0));
      if (!x) continue;
      w.set(f, (w.get(f) ?? 0) + x);
      sum += x;
    }
    for (const [f, x] of extra)
      if (x > 0) {
        w.set(f, (w.get(f) ?? 0) + x);
        sum += x;
      }
    const rest = Math.max(0, 1 - sum);
    const key = baseFace in filmsDecl || films.has(baseFace) ? baseFace : BASE;
    if (rest > 0) w.set(key, (w.get(key) ?? 0) + rest);
    return w;
  };
  const cellFor = (x: Plate, face: string) => {
    if (cellOk(x, face)) return x.cellMtx.get(face)!;
    for (const n of exprNames())
      if (faceOfExpr(n) === face && cellOk(x, n)) return x.cellMtx.get(n)!;
    return x.cellMtx.get(BASE)!;
  };
  const timeOf = (face: string) =>
    fixedTimes == null
      ? (clocks.get(face) ?? 0)
      : typeof fixedTimes === 'number'
        ? fixedTimes
        : (fixedTimes[face] ?? 0);

  const handle: FacesHandle = {
    get info() {
      return {
        materials: list.map((x) => x.m.name),
        cells: [...new Set(list.flatMap(cellsOf))].sort(),
      };
    },
    addExpressions(exs) {
      adopt(exs, true);
    },
    releaseExpressions(exs) {
      for (let i = list.length - 1; i >= 0; i--) {
        const x = list[i];
        for (const [n, ex] of [...x.owner])
          if (exs.includes(ex)) {
            x.owner.delete(n);
            x.cellMtx.delete(n);
          }
        if (x.rig && x.cellMtx.size === 1) {
          unpatch(x.m);
          list.splice(i, 1);
        }
      }
    },
    attachMaterial(mat) {
      const m = mat as Patchable;
      if (list.some((x) => x.m === m)) return;
      const t = m.map;
      plate(
        m,
        {
          cells: new Map(),
          owner: new Map(),
          base: {
            offset: t ? t.offset.clone() : new Vector2(),
            scale: t ? t.repeat.clone() : new Vector2(1, 1),
          },
        },
        false
      );
    },
    detachMaterial(mat) {
      const m = mat as Patchable;
      const i = list.findIndex((x) => x.m === m);
      if (i < 0) return;
      unpatch(m);
      list.splice(i, 1);
    },
    get state() {
      return { ...state };
    },
    get faces() {
      return [
        ...new Set([...list.flatMap(cellsOf).map(faceOfExpr), ...Object.keys(filmsDecl)]),
      ].sort();
    },
    get filmBytes() {
      let s = 0;
      for (const f of films.values()) s += f.bytes;
      return s;
    },
    setFilms(bundle, opts) {
      filmsOn = opts?.on === 'rig' ? 'rig' : 'plate';
      filmsDecl = { ...(bundle?.films ?? {}) };
      faceOf = { ...(bundle?.faces ?? {}) };
      baseFace = bundle?.base ?? 'neutral';
      for (const f of [...films.keys()]) if (!(f in filmsDecl)) handle.removeFilm(f);
    },
    addFilm(face, image) {
      const d = filmsDecl[face];
      if (!d) throw new Error(`faces: no film "${face}" declared`);
      handle.removeFilm(face);
      const tex =
        'data' in image
          ? new DataTexture(image.data, image.width, image.height, RGBAFormat, UnsignedByteType)
          : new Texture(image);
      tex.colorSpace = SRGBColorSpace;
      tex.flipY = false;
      tex.generateMipmaps = false;
      tex.minFilter = LinearFilter;
      tex.magFilter = LinearFilter;
      tex.needsUpdate = true;
      const SW = d.cols * d.w;
      const SH = d.rows * d.h;
      const um = d.uv_matrix;
      films.set(face, {
        ...d,
        tex,
        SW,
        SH,
        matrix: new Matrix3().set(um[0], um[1], um[2], um[3], um[4], um[5], um[6], um[7], um[8]),
        bytes: SW * SH * 4,
      });
    },
    removeFilm(face) {
      const f = films.get(face);
      if (f) {
        f.tex.dispose();
        films.delete(face);
      }
    },
    wanted() {
      return [...faceWeights().keys()].filter((f) => f in filmsDecl && !films.has(f));
    },
    showing() {
      return [...faceWeights().keys()];
    },
    loaded() {
      return [...films.keys()];
    },
    setExtra(weights) {
      extra.clear();
      for (const [f, x] of Object.entries(weights ?? {})) if (x > 0) extra.set(f, Math.min(1, x));
    },
    isFilmOnly(name) {
      return !emOf()?.getExpression(name) && name in filmsDecl;
    },
    setTimes(t) {
      fixedTimes = t ?? null;
    },
    tick(dt) {
      const w = faceWeights();
      for (const f of new Set([...w.keys(), ...lastW.keys()])) {
        const now = w.get(f) ?? 0;
        const before = lastW.get(f) ?? 0;
        if (now > 0) clocks.set(f, before > 0 ? (clocks.get(f) ?? 0) + dt : 0);
        else clocks.delete(f);
      }
      lastW.clear();
      for (const [f, x] of w) lastW.set(f, x);
    },
    sync() {
      const w = faceWeights();
      const p = pickCells([...w].map(([key, x]) => ({ key, w: x })));
      for (const x of list) {
        [p.a, p.b].forEach((face, k) => {
          const s = x.sides[k];
          // the plate's films on plates, a rig's extras on the rig
          const film = x.rig === (filmsOn === 'rig') ? films.get(face) : undefined;
          (k ? x.uniforms.faceB : x.uniforms.faceA).value.copy(cellFor(x, face));
          if (film) {
            const i = frameAt(film, timeOf(face));
            const col = i % film.cols;
            const row = Math.floor(i / film.cols);
            s.film.value = film.tex;
            s.mat.value.copy(film.matrix);
            s.tile.value.set(
              (col * film.w) / film.SW,
              (row * film.h) / film.SH,
              film.w / film.SW,
              film.h / film.SH
            );
            s.texel.value.set(1 / film.SW, 1 / film.SH);
            if (k) state.frame_b = i;
            else state.frame_a = i;
          } else {
            s.film.value = empty();
            s.tile.value.set(0, 0, 0, 0);
            if (k) state.frame_b = null;
            else state.frame_a = null;
          }
          if (k) state.film_b = film ? face : null;
          else state.film_a = film ? face : null;
        });
        x.uniforms.faceT.value = p.t;
      }
      state.a = p.a;
      state.b = p.b;
      state.t = p.t;
    },
  };
  return handle;
}

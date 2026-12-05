/** Face cells, cross-faded (3d/EXPRESSIONS.md). A drawn face is a cell of the Face material's atlas; a
 *  VRM expression shows it with textureTransformBinds. Left to three-vrm, a weight between 0 and 1
 *  slides the UVs part way — a mosaic of two cells. So at load the player takes those binds over:
 *  three-vrm keeps the expressions (weights are set by name as before) but no longer moves any UV;
 *  every frame the two strongest cells (the base cell counts with weight 1 − Σ cells) and their mix go
 *  to a small patch of the material's shader, which samples both cells and blends them. The private
 *  repo's renderer runs the same code (3d/runtime/player/faces.js). Lazy chunk only.
 *  Speech, later: a mouth-open morph (an expression with morph binds, still three-vrm's) and a
 *  mouth-interior cell would ride the same mix as a third sample. */
import {
  type IUniform,
  type Material,
  Matrix3,
  type Texture,
  Vector2,
  type WebGLProgramParametersWithUniforms,
  type WebGLRenderer,
} from 'three';
import type { VRM } from '@pixiv/three-vrm';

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
export type FacesInfo = { materials: string[]; cells: string[] };
export type FacesHandle = {
  info: FacesInfo;
  readonly state: { a: string; b: string; t: number };
  sync(): void;
};

const PATCH = new WeakMap<Material, Record<string, IUniform>>();

/** a three-vrm texture-transform bind (duck-typed: the class is not exported) */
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

const FRAG_PARS = `
uniform mat3 faceA;
uniform mat3 faceB;
uniform float faceT;
`;

/** Patch MToon's fragment shader: the map and the shade texture sample two cells and mix; the other
 *  textures of the material follow the stronger cell. Throws when MToon's sources moved. */
export function faceInject(shader: { fragmentShader: string }) {
  let f = shader.fragmentShader;
  const swap = (find: string, put: string) => {
    const i = f.indexOf(find);
    if (i < 0) throw new Error(`face cells: MToon fragment has no "${find}" (three-vrm changed?)`);
    f = f.slice(0, i) + put + f.slice(i + find.length);
  };
  swap('void main() {', FRAG_PARS + 'void main() {');
  swap(
    'vec4 sampledDiffuseColor = texture2D( map, mapUv );',
    'vec4 sampledDiffuseColor = mix( texture2D( map, ( faceA * vec3( uv, 1 ) ).xy ), texture2D( map, ( faceB * vec3( uv, 1 ) ).xy ), faceT );'
  );
  swap(
    'material.shadeColor *= texture2D( shadeMultiplyTexture, shadeMultiplyTextureUv ).rgb;',
    'material.shadeColor *= mix( texture2D( shadeMultiplyTexture, ( faceA * vec3( uv, 1 ) ).xy ), texture2D( shadeMultiplyTexture, ( faceB * vec3( uv, 1 ) ).xy ), faceT ).rgb;'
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
    return `${baseKey.call(this)}|facecells`;
  };
  m.dispose();
  m.needsUpdate = true;
  PATCH.set(m, uniforms);
}

/** a clone of a face material keeps the cross-fade, sharing the uniforms */
export function faceAdopt(src: Material, clone: Material) {
  const u = PATCH.get(src);
  if (u) patch(clone as Patchable, u);
}

/** Take the face cells over from three-vrm (see the module comment). null when the model has none. */
export function installFaces(vrm: VRM): FacesHandle | null {
  const em = vrm.expressionManager;
  if (!em) return null;
  const mats = new Map<Patchable, { cells: Map<string, Cell>; base: Cell }>();
  for (const ex of em.expressions) {
    for (const b of [...ex.binds]) {
      if (!isCellBind(b)) continue;
      b.clearAppliedWeight();
      const m = b.material as Patchable;
      let e = mats.get(m);
      if (!e) {
        const p = b._properties.find((x) => x.name === 'map') ?? b._properties[0];
        e = {
          cells: new Map(),
          base: {
            offset: p ? p.initialOffset.clone() : new Vector2(),
            scale: p ? p.initialScale.clone() : new Vector2(1, 1),
          },
        };
        mats.set(m, e);
      }
      e.cells.set(ex.expressionName, { offset: b.offset.clone(), scale: b.scale.clone() });
      ex.deleteBind(b);
    }
  }
  if (!mats.size) return null;
  const list: {
    m: Patchable;
    cells: string[];
    mtx: Map<string, Matrix3>;
    uniforms: { faceA: IUniform<Matrix3>; faceB: IUniform<Matrix3>; faceT: IUniform<number> };
  }[] = [];
  for (const [m, e] of mats) {
    const tex = m.map;
    const matrixOf = (c: Cell) =>
      new Matrix3().setUvTransform(
        c.offset.x,
        c.offset.y,
        c.scale.x,
        c.scale.y,
        tex?.rotation ?? 0,
        tex?.center?.x ?? 0,
        tex?.center?.y ?? 0
      );
    const mtx = new Map<string, Matrix3>([
      [BASE, matrixOf(e.base)],
      ...[...e.cells].map(([n, c]) => [n, matrixOf(c)] as [string, Matrix3]),
    ]);
    const uniforms = {
      faceA: { value: mtx.get(BASE)!.clone() },
      faceB: { value: mtx.get(BASE)!.clone() },
      faceT: { value: 0 },
    };
    patch(m, uniforms);
    list.push({ m, cells: [...e.cells.keys()], mtx, uniforms });
  }
  const state = { a: BASE, b: BASE, t: 0 };
  return {
    info: {
      materials: list.map((x) => x.m.name),
      cells: [...new Set(list.flatMap((x) => x.cells))].sort(),
    },
    get state() {
      return { ...state };
    },
    sync() {
      for (const x of list) {
        let sum = 0;
        const entries = x.cells.map((n) => {
          const w = Math.max(0, Math.min(1, em.getExpression(n)?.weight ?? 0));
          sum += w;
          return { key: n, w };
        });
        entries.push({ key: BASE, w: Math.max(0, 1 - sum) });
        const p = pickCells(entries);
        x.uniforms.faceA.value.copy(x.mtx.get(p.a)!);
        x.uniforms.faceB.value.copy(x.mtx.get(p.b)!);
        x.uniforms.faceT.value = p.t;
        Object.assign(state, p);
      }
    },
  };
}

/** A rigged face part's jaw ink (material FaceJawInk): at the drawn front view the jaw line is the face's
 *  silhouette; turned, the same painted line would lie across the near cheek. The layer fades where the surface
 *  faces the camera MORE than it faced the drawn view:
 *    Δ = |n·v| − |n·f|   (n the surface normal, v towards the camera, f the head's forward; view space)
 *    alpha *= 1 − smoothstep(f0, f1, Δ)
 *    alpha *= smoothstep(y1, y0, f·v)   (the whole line goes as the head turns past ~50°: at ±90 the chin's front
 *                                        is the profile, seen edge-on, where the band only broke into dashes)
 *  Δ is 0 at the drawn view, > 0 on the side turning to the camera (fades), < 0 on the far side (stays: there it
 *  runs along the visible contour). f follows the head bone each draw, so a clip's head turn counts like a camera
 *  turn. |…| because the layer is double-sided (vNormal is not flipped for back faces); v = (0, 0, 1) for an
 *  orthographic camera. Inert without a FaceJawInk material. The runtime's player/inkfade.js, ported. */
import {
  type Camera,
  type Material,
  type Object3D,
  Quaternion,
  Vector2,
  Vector3,
  type WebGLProgramParametersWithUniforms,
  type WebGLRenderer,
} from 'three';

/** y0 = cos 50°, y1 = cos 70° (the face session's turn window) */
export const INK_FADE = { f0: 0.09, f1: 0.2, y0: 0.643, y1: 0.342, debug: 0 } as const;
export const INK_MATERIAL = 'FaceJawInk';
export type InkFadeOptions = Partial<{
  f0: number;
  f1: number;
  y0: number;
  y1: number;
  debug: number;
}>;

type InkUniforms = {
  uInkFade: { value: Vector3 };
  uInkYaw: { value: Vector2 };
  uInkFront: { value: Vector3 };
};
const MATS = new WeakMap<Material, InkUniforms>();
const HOOKED = new WeakSet<Object3D>();
const _q = new Quaternion();

/** the alpha factor for one fragment (the shader's rule, for tests): nv = n·v, nf = n·f */
export function inkFadeAlpha(
  nv: number,
  nf: number,
  f0: number = INK_FADE.f0,
  f1: number = INK_FADE.f1
) {
  const d = Math.abs(nv) - Math.abs(nf);
  const t = Math.min(1, Math.max(0, (d - f0) / (f1 - f0)));
  return 1 - t * t * (3 - 2 * t);
}

/** the turn factor for the whole layer (the shader's rule, for tests): fv = f·v, the head's forward against the view */
export function inkYawAlpha(fv: number, y0: number = INK_FADE.y0, y1: number = INK_FADE.y1) {
  const t = Math.min(1, Math.max(0, (fv - y1) / (y0 - y1)));
  return t * t * (3 - 2 * t);
}

/** the head's forward in the head bone's own frame, taken at rest (the drawn pose faces +Z in model space): once,
 *  at load, before anything poses the body */
export function headForward(head: Object3D | null | undefined): Vector3 | null {
  if (!head) return null;
  head.updateWorldMatrix(true, false);
  return new Vector3(0, 0, 1).applyQuaternion(head.getWorldQuaternion(_q).invert());
}

/** Patch every FaceJawInk material under root (idempotent); returns how many meshes wear it now. */
export function patchInkFade(
  root: Object3D,
  head: Object3D | null | undefined,
  fLocal: Vector3 | null,
  opts: InkFadeOptions = {}
): number {
  const o = { ...INK_FADE, ...opts };
  let n = 0;
  root.traverse((obj) => {
    const mat = (obj as Object3D & { material?: Material | Material[] }).material;
    const mats = Array.isArray(mat) ? mat : mat ? [mat] : [];
    for (const m of mats) {
      if (!m || m.name !== INK_MATERIAL) continue;
      if (!MATS.has(m)) {
        const u: InkUniforms = {
          uInkFade: { value: new Vector3(o.f0, o.f1, o.debug) },
          uInkYaw: { value: new Vector2(o.y0, o.y1) },
          uInkFront: { value: new Vector3(0, 0, 1) },
        };
        MATS.set(m, u);
        const base = m.onBeforeCompile;
        const baseKey = m.customProgramCacheKey;
        m.onBeforeCompile = function (
          shader: WebGLProgramParametersWithUniforms,
          renderer: WebGLRenderer
        ) {
          base?.call(this, shader, renderer);
          Object.assign(shader.uniforms, u);
          shader.fragmentShader = inkFadeShader(shader.fragmentShader);
        };
        m.customProgramCacheKey = function () {
          return `${baseKey ? baseKey.call(this) : ''}|inkfade`;
        };
        m.needsUpdate = true;
      }
      n++;
      if (HOOKED.has(obj)) continue;
      HOOKED.add(obj);
      // the head's forward into the camera's space, per draw (any camera)
      const prev = obj.onBeforeRender;
      obj.onBeforeRender = function (renderer, scene, camera: Camera, geometry, material, group) {
        prev?.call(this, renderer, scene, camera, geometry, material, group);
        const f = MATS.get(material)?.uInkFront.value;
        if (!f) return;
        if (head && fLocal) f.copy(fLocal).applyQuaternion(head.getWorldQuaternion(_q));
        else f.set(0, 0, 1);
        f.transformDirection(camera.matrixWorldInverse);
      };
    }
  });
  return n;
}

/** MToon's fragment shader with the fade after its last colour write (throws when the anchor moved) */
export function inkFadeShader(src: string): string {
  const anchor = '#include <dithering_fragment>';
  if (!src.includes(anchor))
    throw new Error(`inkfade: "${anchor}" not in the shader (three-vrm moved it?)`);
  return `uniform vec3 uInkFade;\nuniform vec2 uInkYaw;\nuniform vec3 uInkFront;\n${src.replace(
    anchor,
    `${anchor}
  {
    vec3 inkN = normalize( vNormal );
    vec3 inkV = isOrthographic ? vec3( 0.0, 0.0, 1.0 ) : normalize( vViewPosition );
    float inkD = abs( dot( inkN, inkV ) ) - abs( dot( inkN, normalize( uInkFront ) ) );
    if ( uInkFade.z > 0.5 ) gl_FragColor = vec4( vec3( clamp( 0.5 + 4.0 * inkD, 0.0, 1.0 ) ), 1.0 );
    else gl_FragColor.a *= ( 1.0 - smoothstep( uInkFade.x, uInkFade.y, inkD ) )
      * smoothstep( uInkYaw.y, uInkYaw.x, dot( normalize( uInkFront ), inkV ) );
  }`
  )}`;
}

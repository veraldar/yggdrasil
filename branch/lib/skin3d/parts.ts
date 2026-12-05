/** Parts (plan rev 2 §7): the body is the VRM (skeleton, body mesh, expressions, springs, clips); a
 *  head and a hair are glTF parts that hang on the body's bones BY HUMANOID BONE NAME, so every clip,
 *  pose and look-at drives them; a face is pictures (the face films, faces.ts) on the head part's Face
 *  material. Attaching, at rest: part nodes named like a body humanoid bone ("head", "neck", any case)
 *  stand for the body's raw bone; each skinned mesh gets a skeleton of those bones (own inverse binds
 *  kept) and moves to the body's root; the part's own nodes under such a node (hair chain, colliders,
 *  ornaments) move under the body bone; VRMC_springBone joints join the body's spring manager; a
 *  material named "Face" joins the face plate; a part's VRM expressions (a rigged face, plan rev 3)
 *  join the body's expression manager, replacing the body's of the same names while it is on, so the
 *  [mood] tags and clips that address expressions by name drive whichever face is on. A VRM part binds
 *  through its own humanoid map, a plain glTF through node names. Detaching removes all of it and puts
 *  the body's replaced expressions back. The private repo's
 *  renderer runs the same code (3d/runtime/player/parts.js; contract in its PARTS.md). Lazy chunk. */
import {
  type AnimationMixer,
  type Material,
  type Object3D,
  Skeleton,
  type SkinnedMesh,
  Vector3,
} from 'three';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { type GLTF, GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  MToonMaterialLoaderPlugin,
  type VRM,
  type VRMExpression,
  VRMExpressionLoaderPlugin,
  VRMExpressionManager,
  type VRMHumanBoneName,
  type VRMSpringBoneJoint,
  VRMSpringBoneLoaderPlugin,
  VRMSpringBoneManager,
  VRMUtils,
} from '@pixiv/three-vrm';
import type { FacesHandle } from './faces';

export const PART_SLOTS = ['head', 'hair', 'face'] as const;
export type PartSlot = (typeof PART_SLOTS)[number];
export type PartInfo = {
  slot: PartSlot;
  meshes: string[];
  materials: string[];
  bones: string[];
  bind_delta_m: number;
  bind_delta_bone: string | null;
  spring_joints: number;
  colliders: number;
  face_plates: string[];
  expressions: number;
  replaced: string[];
};
export type PartHandle = { info: PartInfo; detach(): void };
type Host = { vrm: VRM | null; faces: FacesHandle | null; mixer: AnimationMixer | null };
const FACE_MATERIAL = /^face$/i;

/** a part file (URL or ArrayBuffer) → the parsed glTF, with MToon materials, its spring bones, its
 *  VRM expressions and, for a VRM, its humanoid map (userData.vantaHumanoid: node → bone name) */
export async function loadPart(src: string | ArrayBuffer, signal?: AbortSignal): Promise<GLTF> {
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  loader.register((parser) => new MToonMaterialLoaderPlugin(parser));
  loader.register((parser) => new VRMSpringBoneLoaderPlugin(parser));
  loader.register((parser) => new VRMExpressionLoaderPlugin(parser));
  let gltf: GLTF;
  if (typeof src === 'string') {
    const res = await fetch(src, { signal });
    if (!res.ok) throw new Error(`part ${res.status}`);
    gltf = await loader.parseAsync(await res.arrayBuffer(), src.replace(/[^/]*$/, ''));
  } else gltf = await loader.parseAsync(src, '');
  gltf.userData.vantaHumanoid = await humanoidOf(gltf);
  return gltf;
}

/** VRM 1.0 (VRMC_vrm.humanoid.humanBones {name: {node}}) or 0.x (VRM.humanoid.humanBones
 *  [{bone, node}]) → node → bone name */
async function humanoidOf(gltf: GLTF): Promise<Map<Object3D, string>> {
  type Ext = {
    VRMC_vrm?: { humanoid?: { humanBones?: Record<string, { node?: number }> } };
    VRM?: { humanoid?: { humanBones?: { bone: string; node?: number }[] } };
  };
  const ext = (gltf.parser.json.extensions ?? {}) as Ext;
  const v1 = ext.VRMC_vrm?.humanoid?.humanBones;
  const pairs: [string, number | undefined][] = v1
    ? Object.entries(v1).map(([name, b]) => [name, b?.node])
    : (ext.VRM?.humanoid?.humanBones ?? []).map((b) => [b.bone, b.node]);
  const map = new Map<Object3D, string>();
  for (const [name, node] of pairs)
    if (Number.isInteger(node))
      map.set((await gltf.parser.getDependency('node', node as number)) as Object3D, name);
  return map;
}

/** Attach a parsed part to the body (at rest). */
export function attachPart(host: Host, gltf: GLTF, slot: PartSlot): PartHandle {
  const vrm = host.vrm;
  if (!vrm) throw new Error('parts: load the body first');
  const byName = new Map<string, Object3D>();
  const nameOf = new Map<Object3D, string>();
  for (const [name, b] of Object.entries(vrm.humanoid.humanBones)) {
    if (!b?.node) continue;
    const raw = vrm.humanoid.getRawBoneNode(name as VRMHumanBoneName);
    if (!raw) continue;
    byName.set(name.toLowerCase(), raw);
    nameOf.set(raw, name);
  }
  gltf.scene.updateMatrixWorld(true);
  // the bind contract is measured at rest: the body may be posed when a part goes on
  const posed = vrm.humanoid.getNormalizedPose();
  vrm.humanoid.resetNormalizedPose();
  vrm.humanoid.update();
  vrm.scene.updateMatrixWorld(true);

  // by the part's humanoid map, else by node name
  const human = (gltf.userData.vantaHumanoid as Map<Object3D, string> | undefined) ?? new Map();
  const mapped = new Map<Object3D, Object3D>();
  let bindDelta = 0;
  let bindBone: string | null = null;
  const a = new Vector3();
  const b = new Vector3();
  gltf.scene.traverse((o) => {
    // a mesh never stands for a bone (a head mesh named "Head" is not the bone "head")
    const bone = (o as { isMesh?: boolean }).isMesh
      ? undefined
      : byName.get((human.get(o) ?? o.name ?? '').toLowerCase());
    if (!bone || o === gltf.scene) return;
    mapped.set(o, bone);
    const d = o.getWorldPosition(a).distanceTo(bone.getWorldPosition(b));
    if (d > bindDelta) {
      bindDelta = d;
      bindBone = nameOf.get(bone) ?? null;
    }
  });
  vrm.humanoid.setNormalizedPose(posed);
  vrm.humanoid.update();
  vrm.scene.updateMatrixWorld(true);
  if (!mapped.size) throw new Error(`parts: ${slot} has no node named like a humanoid bone`);

  const added: Object3D[] = [];
  const skinned: SkinnedMesh[] = [];
  gltf.scene.traverse((o) => {
    if ((o as SkinnedMesh).isSkinnedMesh) skinned.push(o as SkinnedMesh);
  });
  for (const m of skinned) {
    m.skeleton = new Skeleton(
      m.skeleton.bones.map((x) => (mapped.get(x) ?? x) as typeof x),
      m.skeleton.boneInverses
    );
    vrm.scene.attach(m);
    added.push(m);
  }
  for (const [node, bone] of mapped)
    for (const c of [...node.children]) {
      if (mapped.has(c) || (c as SkinnedMesh).isSkinnedMesh) continue;
      bone.add(c);
      added.push(c);
    }
  const pem = gltf.userData.vrmExpressionManager as VRMExpressionManager | null | undefined;
  const partExprs: VRMExpression[] = pem ? pem.expressions : [];
  for (const c of [...gltf.scene.children]) {
    if (mapped.has(c) || partExprs.includes(c as VRMExpression)) continue;
    let holdsMapped = false;
    c.traverse((o) => {
      if (mapped.has(o)) holdsMapped = true;
    });
    if (holdsMapped) continue;
    vrm.scene.attach(c);
    added.push(c);
  }
  const meshes: (Object3D & { material: Material | Material[] })[] = [];
  for (const o of added)
    o.traverse((x) => {
      const m = x as Object3D & { isMesh?: boolean; material: Material | Material[] };
      if (m.isMesh) {
        m.frustumCulled = false;
        m.userData.vantaPart = slot; // views.ts: a hair the drawn views do not paint is no occluder
        meshes.push(m);
      }
    });
  // the part's MToon materials join vrm.materials while it is on (VRM.update calls their update())
  const vmats = (vrm as { materials?: Material[] }).materials;
  const partMats = [
    ...new Set(meshes.flatMap((m) => ([] as Material[]).concat(m.material))),
  ].filter((m) => (m as Material & { isMToonMaterial?: boolean }).isMToonMaterial);
  if (Array.isArray(vmats)) for (const m of partMats) if (!vmats.includes(m)) vmats.push(m);

  const sbm = gltf.userData.vrmSpringBoneManager as VRMSpringBoneManager | null | undefined;
  const joints: VRMSpringBoneJoint[] = sbm ? [...sbm.joints] : [];
  if (joints.length) {
    if (!vrm.springBoneManager)
      (vrm as { springBoneManager: VRMSpringBoneManager | undefined }).springBoneManager =
        new VRMSpringBoneManager();
    for (const j of joints) vrm.springBoneManager!.addJoint(j);
    vrm.springBoneManager!.setInitState();
  }
  const colliders = sbm ? sbm.colliders.length : 0;

  const faceMats: Material[] = [];
  for (const m of meshes)
    for (const mat of ([] as Material[]).concat(m.material))
      if (
        mat &&
        FACE_MATERIAL.test(mat.name) &&
        !(mat as Material & { isOutline?: boolean }).isOutline &&
        !faceMats.includes(mat)
      )
        faceMats.push(mat);
  for (const mat of faceMats) host.faces?.attachMaterial(mat);

  // expressions (a rigged face): into the body's manager, replacing the body's of the same names
  const replaced: [VRMExpression, Object3D | null][] = [];
  let ownManager = false;
  const uncache = () => {
    const mx = host.mixer;
    if (mx) mx.uncacheRoot(mx.getRoot() as Object3D); // clips bound before re-bind to the faces now on
  };
  if (partExprs.length) {
    if (!vrm.expressionManager) {
      (vrm as { expressionManager?: VRMExpressionManager }).expressionManager =
        new VRMExpressionManager();
      ownManager = true;
    }
    const em = vrm.expressionManager!;
    for (const ex of partExprs) {
      const prev = em.getExpression(ex.expressionName);
      if (prev) {
        prev.weight = 0;
        prev.clearAppliedWeight();
        em.unregisterExpression(prev);
        replaced.push([prev, prev.parent]);
        prev.parent?.remove(prev);
      }
      em.registerExpression(ex);
      vrm.scene.add(ex); // clips find an expression by its object's name under the scene
    }
    host.faces?.addExpressions(partExprs);
    uncache();
  }

  return {
    info: {
      slot,
      meshes: meshes.map((m) => m.name),
      materials: [
        ...new Set(meshes.flatMap((m) => ([] as Material[]).concat(m.material).map((x) => x.name))),
      ],
      bones: [...new Set([...mapped.values()].map((x) => nameOf.get(x) ?? ''))].sort(),
      bind_delta_m: +bindDelta.toFixed(5),
      bind_delta_bone: bindBone,
      spring_joints: joints.length,
      colliders,
      face_plates: faceMats.map((m) => m.name),
      expressions: partExprs.length,
      replaced: replaced.map(([e]) => e.expressionName),
    },
    detach() {
      if (partExprs.length) {
        const em = vrm.expressionManager;
        host.faces?.releaseExpressions(partExprs);
        for (const ex of partExprs) {
          ex.weight = 0;
          ex.clearAppliedWeight();
          if (em?.getExpression(ex.expressionName) === ex) em.unregisterExpression(ex);
          ex.parent?.remove(ex);
        }
        for (const [prev, parent] of replaced) {
          em?.registerExpression(prev);
          parent?.add(prev);
        }
        if (ownManager && em && !em.expressions.length)
          (vrm as { expressionManager?: VRMExpressionManager }).expressionManager = undefined;
        uncache();
      }
      for (const mat of faceMats) host.faces?.detachMaterial(mat);
      if (Array.isArray(vmats))
        for (const m of partMats) {
          const i = vmats.indexOf(m);
          if (i >= 0) vmats.splice(i, 1);
        }
      for (const j of joints) vrm.springBoneManager?.deleteJoint(j);
      for (const o of added) o.parent?.remove(o);
      for (const o of added) VRMUtils.deepDispose(o);
    },
  };
}

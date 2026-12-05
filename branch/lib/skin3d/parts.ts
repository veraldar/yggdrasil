/** Parts (plan rev 2 §7): the body is the VRM (skeleton, body mesh, expressions, springs, clips); a
 *  head and a hair are glTF parts that hang on the body's bones BY HUMANOID BONE NAME, so every clip,
 *  pose and look-at drives them; a face is pictures (the face films, faces.ts) on the head part's Face
 *  material. Attaching, at rest: part nodes named like a body humanoid bone ("head", "neck", any case)
 *  stand for the body's raw bone; each skinned mesh gets a skeleton of those bones (own inverse binds
 *  kept) and moves to the body's root; the part's own nodes under such a node (hair chain, colliders,
 *  ornaments) move under the body bone; VRMC_springBone joints join the body's spring manager; a
 *  material named "Face" joins the face plate. Detaching removes all of it. The private repo's
 *  renderer runs the same code (3d/runtime/player/parts.js; contract in its PARTS.md). Lazy chunk. */
import { type Material, type Object3D, Skeleton, type SkinnedMesh, Vector3 } from 'three';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { type GLTF, GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  MToonMaterialLoaderPlugin,
  type VRM,
  type VRMHumanBoneName,
  type VRMSpringBoneJoint,
  VRMSpringBoneLoaderPlugin,
  VRMSpringBoneManager,
  VRMUtils,
} from '@pixiv/three-vrm';
import type { FacesHandle } from './faces';

export const PART_SLOTS = ['head', 'hair'] as const;
export type PartSlot = (typeof PART_SLOTS)[number];
export type PartInfo = {
  slot: PartSlot;
  meshes: string[];
  materials: string[];
  bones: string[];
  bind_delta_m: number;
  spring_joints: number;
  colliders: number;
  face_plates: string[];
};
export type PartHandle = { info: PartInfo; detach(): void };
type Host = { vrm: VRM | null; faces: FacesHandle | null };
const FACE_MATERIAL = /^face$/i;

/** a part file (URL or ArrayBuffer) → the parsed glTF, with MToon materials and its spring bones */
export async function loadPart(src: string | ArrayBuffer, signal?: AbortSignal): Promise<GLTF> {
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  loader.register((parser) => new MToonMaterialLoaderPlugin(parser));
  loader.register((parser) => new VRMSpringBoneLoaderPlugin(parser));
  if (typeof src === 'string') {
    const res = await fetch(src, { signal });
    if (!res.ok) throw new Error(`part ${res.status}`);
    return loader.parseAsync(await res.arrayBuffer(), src.replace(/[^/]*$/, ''));
  }
  return loader.parseAsync(src, '');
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
  vrm.scene.updateMatrixWorld(true);

  const mapped = new Map<Object3D, Object3D>();
  let bindDelta = 0;
  const a = new Vector3();
  const b = new Vector3();
  gltf.scene.traverse((o) => {
    const bone = byName.get((o.name || '').toLowerCase());
    if (!bone || o === gltf.scene) return;
    mapped.set(o, bone);
    bindDelta = Math.max(bindDelta, o.getWorldPosition(a).distanceTo(bone.getWorldPosition(b)));
  });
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
  for (const c of [...gltf.scene.children]) {
    if (mapped.has(c)) continue;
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
        m.userData.vantaPart = slot; // views.ts: a part the drawn views do not paint is no occluder
        meshes.push(m);
      }
    });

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

  return {
    info: {
      slot,
      meshes: meshes.map((m) => m.name),
      materials: [
        ...new Set(meshes.flatMap((m) => ([] as Material[]).concat(m.material).map((x) => x.name))),
      ],
      bones: [...new Set([...mapped.values()].map((x) => nameOf.get(x) ?? ''))].sort(),
      bind_delta_m: +bindDelta.toFixed(5),
      spring_joints: joints.length,
      colliders,
      face_plates: faceMats.map((m) => m.name),
    },
    detach() {
      for (const mat of faceMats) host.faces?.detachMaterial(mat);
      for (const j of joints) vrm.springBoneManager?.deleteJoint(j);
      for (const o of added) o.parent?.remove(o);
      for (const o of added) VRMUtils.deepDispose(o);
    },
  };
}

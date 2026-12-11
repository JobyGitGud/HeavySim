import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { AABBCollider } from '../types';
import { createGltfLoader } from '../utils/gltfLoader';
import { HU_PER_METER, remapPlanarFrontUv } from './supplyCrates';

export const MED_CABINET_LOCAL_BOUNDS = {
  minX: -27.4,
  maxX: 27.4,
  minY: 0,
  maxY: 84.51,
  minZ: -14.17,
  maxZ: 16.27,
} as const;

export interface MedCabinetPlacement {
  tag: string;
  x: number;
  y: number;
  z: number;
  rotY: number;
}

export const MED_CABINET_PLACEMENTS: readonly MedCabinetPlacement[] = [
  { tag: 'med-cabinet-east', x: 525, y: 0, z: 0, rotY: -Math.PI / 2 },
  { tag: 'med-cabinet-west', x: -525, y: 0, z: 0, rotY: Math.PI / 2 },
];

export function buildMedCabinetCollider(placement: MedCabinetPlacement): AABBCollider {
  const cos = Math.cos(placement.rotY);
  const sin = Math.sin(placement.rotY);
  const xs = [MED_CABINET_LOCAL_BOUNDS.minX, MED_CABINET_LOCAL_BOUNDS.maxX];
  const zs = [MED_CABINET_LOCAL_BOUNDS.minZ, MED_CABINET_LOCAL_BOUNDS.maxZ];

  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (const lx of xs) {
    for (const lz of zs) {
      const wx = placement.x + lx * cos + lz * sin;
      const wz = placement.z - lx * sin + lz * cos;
      if (wx < minX) minX = wx;
      if (wx > maxX) maxX = wx;
      if (wz < minZ) minZ = wz;
      if (wz > maxZ) maxZ = wz;
    }
  }

  return {
    kind: 'box',
    minX: Number(minX.toFixed(2)),
    maxX: Number(maxX.toFixed(2)),
    minY: placement.y + MED_CABINET_LOCAL_BOUNDS.minY,
    maxY: placement.y + MED_CABINET_LOCAL_BOUNDS.maxY,
    minZ: Number(minZ.toFixed(2)),
    maxZ: Number(maxZ.toFixed(2)),
    tag: placement.tag,
  };
}

async function loadPropTexture(
  loader: THREE.TextureLoader,
  path: string,
  srgb: boolean,
  repeat: readonly [number, number] = [1, 1]
): Promise<THREE.Texture> {
  const texture = await loader.loadAsync(path);
  texture.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  texture.anisotropy = 4;
  if (repeat[0] !== 1 || repeat[1] !== 1) {
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(repeat[0], repeat[1]);
  }
  return texture;
}

function normalizeGeometryForBatch(
  source: THREE.BufferGeometry,
  matrixWorld: THREE.Matrix4
): THREE.BufferGeometry {
  const cloned = source.clone();
  cloned.applyMatrix4(matrixWorld);
  const nonIndexed = cloned.index ? cloned.toNonIndexed() : cloned;
  if (nonIndexed !== cloned) cloned.dispose();
  for (const attr of Object.keys(nonIndexed.attributes)) {
    if (attr !== 'position' && attr !== 'normal' && attr !== 'uv') {
      nonIndexed.deleteAttribute(attr);
    }
  }
  return nonIndexed;
}

export function createMedCabinets(root: THREE.Group, raycastMeshes: THREE.Object3D[]) {
  if (typeof window === 'undefined' || typeof fetch === 'undefined') {
    return {
      waitForReady: () => Promise.resolve(),
      dispose: () => {},
    };
  }

  const group = new THREE.Group();
  group.name = 'med-cabinets';
  group.userData.noBatch = true;
  root.add(group);

  let disposed = false;
  const createdMeshes: THREE.InstancedMesh[] = [];
  const ownedGeometries: THREE.BufferGeometry[] = [];
  const ownedMaterials: THREE.Material[] = [];
  const ownedTextures: THREE.Texture[] = [];

  const cleanupResources = () => {
    for (const mesh of createdMeshes) {
      mesh.removeFromParent();
      mesh.dispose();
      const idx = raycastMeshes.indexOf(mesh);
      if (idx !== -1) raycastMeshes.splice(idx, 1);
    }
    createdMeshes.length = 0;
    for (const geo of ownedGeometries) geo.dispose();
    ownedGeometries.length = 0;
    for (const mat of ownedMaterials) mat.dispose();
    ownedMaterials.length = 0;
    for (const tex of ownedTextures) tex.dispose();
    ownedTextures.length = 0;
    group.removeFromParent();
  };

  const gltfLoader = createGltfLoader();
  const texLoader = new THREE.TextureLoader();

  const ready = Promise.all([
    gltfLoader.loadAsync('/models/field_med_cabinet.glb'),
    loadPropTexture(texLoader, '/textures/props/med_enamel_albedo.webp', true, [2, 2]),
    loadPropTexture(texLoader, '/textures/props/med_enamel_normal.webp', false, [2, 2]),
    loadPropTexture(texLoader, '/textures/props/med_enamel_roughness.webp', false, [2, 2]),
    loadPropTexture(texLoader, '/textures/props/med_placard_albedo.webp', true),
    loadPropTexture(texLoader, '/textures/props/med_placard_normal.webp', false),
    loadPropTexture(texLoader, '/textures/props/med_placard_roughness.webp', false),
  ]).then(([gltf, enamelAlb, enamelNrm, enamelRgh, placardAlb, placardNrm, placardRgh]) => {
    ownedTextures.push(enamelAlb, enamelNrm, enamelRgh, placardAlb, placardNrm, placardRgh);

    const disposeSourceScene = () => {
      const seenMats = new Set<THREE.Material>();
      gltf.scene.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        obj.geometry.dispose();
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if (!seenMats.has(m)) {
            seenMats.add(m);
            m.dispose();
          }
        }
      });
    };

    if (disposed) {
      disposeSourceScene();
      cleanupResources();
      return;
    }

    const prop = gltf.scene;
    prop.scale.setScalar(HU_PER_METER);
    prop.updateMatrixWorld(true);
    const scaledBox = new THREE.Box3().setFromObject(prop);
    prop.position.y -= scaledBox.min.y;
    prop.updateMatrixWorld(true);

    const byMaterial = new Map<
      string,
      { material: THREE.MeshStandardMaterial; geos: THREE.BufferGeometry[] }
    >();

    prop.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      if (obj.name === 'med_placard_face') {
        remapPlanarFrontUv(obj.geometry);
      }
      const orig = (
        Array.isArray(obj.material) ? obj.material[0] : obj.material
      ) as THREE.MeshStandardMaterial;
      const matName = orig.name || 'med_cabinet_default';
      let bucket = byMaterial.get(matName);
      if (!bucket) {
        const mapped = orig.clone();
        if (matName === 'med_cabinet_enamel') {
          mapped.color.setHex(0xffffff);
          mapped.map = enamelAlb;
          mapped.normalMap = enamelNrm;
          mapped.normalScale = new THREE.Vector2(0.7, 0.7);
          mapped.roughnessMap = enamelRgh;
          mapped.roughness = 1.0;
          mapped.metalness = 0.28;
        } else if (matName === 'med_placard_plate') {
          mapped.color.setHex(0xffffff);
          mapped.map = placardAlb;
          mapped.normalMap = placardNrm;
          mapped.normalScale = new THREE.Vector2(0.85, 0.85);
          mapped.roughnessMap = placardRgh;
          mapped.roughness = 1.0;
          mapped.metalness = 0.22;
          mapped.emissive = new THREE.Color(0x3a3228);
          mapped.emissiveMap = placardAlb;
          mapped.emissiveIntensity = 0.22;
          mapped.envMapIntensity = 0.85;
        } else if (matName === 'med_red_stripe') {
          mapped.normalMap = enamelNrm;
          mapped.normalScale = new THREE.Vector2(0.35, 0.35);
          mapped.roughnessMap = enamelRgh;
          mapped.roughness = 0.65;
        } else if (matName === 'gunmetal_trim' || matName === 'brushed_steel') {
          mapped.normalMap = enamelNrm;
          mapped.normalScale = new THREE.Vector2(0.3, 0.3);
          mapped.roughnessMap = enamelRgh;
        } else if (matName === 'status_lamp_green') {
          mapped.emissive = new THREE.Color(0x3cff7a);
          mapped.emissiveIntensity = 0.55;
        }
        ownedMaterials.push(mapped);
        bucket = { material: mapped, geos: [] };
        byMaterial.set(matName, bucket);
      }
      bucket.geos.push(normalizeGeometryForBatch(obj.geometry, obj.matrixWorld));
    });

    disposeSourceScene();

    const transform = new THREE.Object3D();
    for (const [matName, bucket] of byMaterial.entries()) {
      const merged = mergeGeometries(bucket.geos, false);
      for (const g of bucket.geos) g.dispose();
      if (!merged) continue;
      merged.computeBoundingBox();
      merged.computeBoundingSphere();
      ownedGeometries.push(merged);

      const instanced = new THREE.InstancedMesh(
        merged,
        bucket.material,
        MED_CABINET_PLACEMENTS.length
      );
      instanced.name = `med-cabinet-${matName}`;
      instanced.castShadow = true;
      instanced.receiveShadow = true;
      instanced.userData.noBatch = true;

      MED_CABINET_PLACEMENTS.forEach((p, index) => {
        transform.position.set(p.x, p.y, p.z);
        transform.rotation.set(0, p.rotY, 0);
        transform.scale.set(1, 1, 1);
        transform.updateMatrix();
        instanced.setMatrixAt(index, transform.matrix);
      });
      instanced.instanceMatrix.needsUpdate = true;
      instanced.matrixAutoUpdate = false;
      instanced.updateMatrix();

      group.add(instanced);
      createdMeshes.push(instanced);
      raycastMeshes.push(instanced);
    }
  });

  return {
    waitForReady: () => ready,
    dispose: () => {
      disposed = true;
      cleanupResources();
    },
  };
}

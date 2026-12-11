import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { AABBCollider } from '../types';
import { createGltfLoader } from '../utils/gltfLoader';

export const HU_PER_METER = 52.4934;

export const SUPPLY_CRATE_LOCAL_BOUNDS = {
  minX: -28.61,
  maxX: 28.61,
  minY: 0,
  maxY: 35.01,
  minZ: -17.43,
  maxZ: 17.01,
} as const;

export interface SupplyCratePlacement {
  tag: string;
  x: number;
  y: number;
  z: number;
  rotY: number;
}

export const SUPPLY_CRATE_PLACEMENTS: readonly SupplyCratePlacement[] = [
  { tag: 'supply-crate-north', x: 152, y: 0, z: -474, rotY: 0 },
  { tag: 'supply-crate-south', x: -152, y: 0, z: 474, rotY: Math.PI },
];

export function buildSupplyCrateCollider(placement: SupplyCratePlacement): AABBCollider {
  const cos = Math.cos(placement.rotY);
  const sin = Math.sin(placement.rotY);
  const xs = [SUPPLY_CRATE_LOCAL_BOUNDS.minX, SUPPLY_CRATE_LOCAL_BOUNDS.maxX];
  const zs = [SUPPLY_CRATE_LOCAL_BOUNDS.minZ, SUPPLY_CRATE_LOCAL_BOUNDS.maxZ];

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
    minY: placement.y + SUPPLY_CRATE_LOCAL_BOUNDS.minY,
    maxY: placement.y + SUPPLY_CRATE_LOCAL_BOUNDS.maxY,
    minZ: Number(minZ.toFixed(2)),
    maxZ: Number(maxZ.toFixed(2)),
    tag: placement.tag,
  };
}

export function remapPlanarFrontUv(geometry: THREE.BufferGeometry): void {
  const pos = geometry.attributes.position as THREE.BufferAttribute | undefined;
  const uv = geometry.attributes.uv as THREE.BufferAttribute | undefined;
  if (!pos || !uv) return;

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }

  const dx = Math.max(maxX - minX, 1e-5);
  const dy = Math.max(maxY - minY, 1e-5);
  for (let i = 0; i < pos.count; i++) {
    const u = (pos.getX(i) - minX) / dx;
    const v = (pos.getY(i) - minY) / dy;
    uv.setXY(i, u, v);
  }
  uv.needsUpdate = true;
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

export function createSupplyCrates(root: THREE.Group, raycastMeshes: THREE.Object3D[]) {
  if (typeof window === 'undefined' || typeof fetch === 'undefined') {
    return {
      waitForReady: () => Promise.resolve(),
      dispose: () => {},
    };
  }

  const group = new THREE.Group();
  group.name = 'supply-crates-v2';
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
    gltfLoader.loadAsync('/models/heavy_ammo_crate_v2.glb'),
    loadPropTexture(texLoader, '/textures/props/crate_olive_albedo.webp', true, [2, 2]),
    loadPropTexture(texLoader, '/textures/props/crate_olive_normal.webp', false, [2, 2]),
    loadPropTexture(texLoader, '/textures/props/crate_olive_roughness.webp', false, [2, 2]),
    loadPropTexture(texLoader, '/textures/props/crate_plate_albedo.webp', true),
    loadPropTexture(texLoader, '/textures/props/crate_plate_normal.webp', false),
    loadPropTexture(texLoader, '/textures/props/crate_plate_roughness.webp', false),
  ]).then(([gltf, oliveAlb, oliveNrm, oliveRgh, plateAlb, plateNrm, plateRgh]) => {
    ownedTextures.push(oliveAlb, oliveNrm, oliveRgh, plateAlb, plateNrm, plateRgh);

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
      if (obj.name === 'nameplate_face') {
        remapPlanarFrontUv(obj.geometry);
      }
      const orig = (
        Array.isArray(obj.material) ? obj.material[0] : obj.material
      ) as THREE.MeshStandardMaterial;
      const matName = orig.name || 'crate_default';
      let bucket = byMaterial.get(matName);
      if (!bucket) {
        const mapped = orig.clone();
        if (matName === 'tf2_olive_steel') {
          mapped.color.setHex(0xffffff);
          mapped.map = oliveAlb;
          mapped.normalMap = oliveNrm;
          mapped.normalScale = new THREE.Vector2(0.85, 0.85);
          mapped.roughnessMap = oliveRgh;
          mapped.roughness = 1.0;
          mapped.metalness = 0.42;
        } else if (matName === 'crate_stencil_plate') {
          mapped.color.setHex(0xffffff);
          mapped.map = plateAlb;
          mapped.normalMap = plateNrm;
          mapped.normalScale = new THREE.Vector2(0.95, 0.95);
          mapped.roughnessMap = plateRgh;
          mapped.roughness = 1.0;
          mapped.metalness = 0.25;
          mapped.emissive = new THREE.Color(0xffefd6);
          mapped.emissiveMap = plateAlb;
          mapped.emissiveIntensity = 0.44;
          mapped.envMapIntensity = 0.95;
        } else if (matName === 'sasha_drum_steel' || matName === 'gunmetal_trim') {
          mapped.normalMap = oliveNrm;
          mapped.normalScale = new THREE.Vector2(0.35, 0.35);
          mapped.roughnessMap = oliveRgh;
          mapped.roughness = matName === 'sasha_drum_steel' ? 0.62 : 0.72;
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
        SUPPLY_CRATE_PLACEMENTS.length
      );
      instanced.name = `supply-crate-${matName}`;
      instanced.castShadow = true;
      instanced.receiveShadow = true;
      instanced.userData.noBatch = true;

      SUPPLY_CRATE_PLACEMENTS.forEach((p, index) => {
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

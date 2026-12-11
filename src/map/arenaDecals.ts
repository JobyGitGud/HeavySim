import * as THREE from 'three';
import {
  createArenaDecalMaterial,
  DECAL_NORMAL_LIFT,
  type ArenaDecalKind,
} from '../utils/decalMaterial';

export interface ArenaDecalPlacement {
  x: number;
  y: number;
  z: number;
  normal: readonly [number, number, number];
  diameter: number;
  roll: number;
}

export interface ArenaDecalLayerSpec {
  kind: ArenaDecalKind;
  name: string;
  placements: readonly ArenaDecalPlacement[];
}

const FLOOR_NORMAL: readonly [number, number, number] = [0, 1, 0];
const NORTH_WALL_NORMAL: readonly [number, number, number] = [0, 0, 1];
const SOUTH_WALL_NORMAL: readonly [number, number, number] = [0, 0, -1];
const PLANE_FRONT = new THREE.Vector3(0, 0, 1);
const UP_AXIS = new THREE.Vector3(0, 1, 0);

export const ARENA_DECAL_SPECS: readonly ArenaDecalLayerSpec[] = [
  {
    kind: 'arena_crater',
    name: 'arena-floor-craters',
    placements: [
      { x: -120, y: 0.42, z: -264, normal: FLOOR_NORMAL, diameter: 94, roll: 0.28 },
      { x: 168, y: 0.42, z: -312, normal: FLOOR_NORMAL, diameter: 96, roll: 2.1 },
      { x: -240, y: 0.42, z: -96, normal: FLOOR_NORMAL, diameter: 102, roll: 4.76 },
      { x: 264, y: 0.42, z: 120, normal: FLOOR_NORMAL, diameter: 86, roll: 1.44 },
      { x: 48, y: 32, z: 92, normal: FLOOR_NORMAL, diameter: 62, roll: 3.52 },
    ],
  },
  {
    kind: 'wall_scorch',
    name: 'arena-wall-scorches',
    placements: [
      { x: -128, y: 54, z: -500, normal: NORTH_WALL_NORMAL, diameter: 76, roll: 0.82 },
      { x: 124, y: 52, z: 500, normal: SOUTH_WALL_NORMAL, diameter: 68, roll: 3.95 },
    ],
  },
  {
    kind: 'wall_stencil',
    name: 'arena-wall-stencils',
    placements: [
      { x: 0, y: 62, z: -500, normal: NORTH_WALL_NORMAL, diameter: 88, roll: 0 },
      { x: 0, y: 62, z: 500, normal: SOUTH_WALL_NORMAL, diameter: 88, roll: 0 },
    ],
  },
];

export function buildDecalQuaternion(
  normal: readonly [number, number, number],
  roll: number
): THREE.Quaternion {
  const unitNormal = new THREE.Vector3(normal[0], normal[1], normal[2]).normalize();
  const quat = new THREE.Quaternion();
  if (unitNormal.z < -0.999) {
    quat.setFromAxisAngle(UP_AXIS, Math.PI);
  } else {
    quat.setFromUnitVectors(PLANE_FRONT, unitNormal);
  }
  const rollQuat = new THREE.Quaternion().setFromAxisAngle(PLANE_FRONT, roll);
  return quat.multiply(rollQuat);
}

export function createArenaDecals(root: THREE.Group) {
  const geometry = new THREE.PlaneGeometry(1, 1);
  const transform = new THREE.Object3D();
  const normalVec = new THREE.Vector3();

  const layers = ARENA_DECAL_SPECS.map((spec) => {
    const decal = createArenaDecalMaterial(spec.kind);
    const mesh = new THREE.InstancedMesh(geometry, decal.material, spec.placements.length);
    mesh.name = spec.name;
    mesh.receiveShadow = true;
    mesh.renderOrder = 1;
    mesh.frustumCulled = false;

    spec.placements.forEach((p, index) => {
      normalVec.set(p.normal[0], p.normal[1], p.normal[2]).normalize();
      transform.position.set(p.x, p.y, p.z).addScaledVector(normalVec, DECAL_NORMAL_LIFT);
      transform.quaternion.copy(buildDecalQuaternion(p.normal, p.roll));
      transform.scale.set(p.diameter, p.diameter, 1);
      transform.updateMatrix();
      mesh.setMatrixAt(index, transform.matrix);
    });
    mesh.instanceMatrix.needsUpdate = true;
    root.add(mesh);
    return { decal, mesh };
  });

  return {
    async waitForReady(): Promise<void> {
      await Promise.all(layers.map((layer) => layer.decal.waitForReady()));
    },
    dispose(): void {
      for (const layer of layers) {
        layer.mesh.removeFromParent();
        layer.mesh.dispose();
        layer.decal.dispose();
      }
      geometry.dispose();
    },
  };
}

import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { EnemyClassId } from '../../src/types';
import { createGltfLoader } from '../../src/utils/gltfLoader';

export const CELL_HU = 0.5;
const MAX_GRID_CELLS = 1_000_000;

export interface Coverage {
  meshOnly: number;
  cylinderOnly: number;
  both: number;
  neither: number;
}

interface Cylinder {
  radius: number;
  height: number;
}

type HorizontalAxis = 'x' | 'z';

export async function loadActor(id: EnemyClassId) {
  const file = id === 'soldier' ? 'rocket_trooper' : id;
  const bytes = readFileSync(new URL(`../../public/models/${file}.glb`, import.meta.url));
  const loader = createGltfLoader();
  loader.register((parser) => {
    parser.assignTexture = async () => null;
    return { name: 'skipActorTextures' };
  });
  return loader.parseAsync(Uint8Array.from(bytes).buffer, '');
}

function posedTriangles(root: THREE.Object3D): THREE.Vector3[] {
  root.parent?.updateWorldMatrix(true, false);
  root.updateMatrixWorld(true);
  const triangles: THREE.Vector3[] = [];
  root.traverseVisible((mesh) => {
    if (!(mesh instanceof THREE.SkinnedMesh)) return;
    const { material, geometry } = mesh;
    const { index, attributes, drawRange, groups } = geometry;
    const draws = Array.isArray(material)
      ? groups.filter(({ materialIndex = 0 }) => material[materialIndex]?.visible)
      : material.visible ? [drawRange] : [];
    if (!draws.length) return;
    const bones = mesh.skeleton?.bones;
    if (!bones?.length || bones.length >= 64) throw new Error('Expected 1–63 joints per skin');
    for (const node of [mesh, ...bones]) {
      if (!node.matrixWorld.elements.every(Number.isFinite)) throw new Error('Nonfinite world transform');
    }

    const { position, skinIndex, skinWeight } = attributes;
    const count = index?.count ?? position?.count;
    if (
      !count || count % 3 !== 0 || position?.itemSize !== 3 ||
      skinIndex?.count !== position.count || skinWeight?.count !== position.count ||
      skinIndex.itemSize !== 4 || skinWeight.itemSize !== 4
    ) {
      throw new Error('Invalid skinned triangle geometry');
    }

    const vertices: THREE.Vector3[] = [];
    for (let i = 0; i < position.count; i++) {
      const p = mesh.getVertexPosition(i, new THREE.Vector3()).applyMatrix4(mesh.matrixWorld);
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) {
        throw new Error('Nonfinite posed vertex');
      }
      vertices.push(p);
    }
    for (const draw of draws) {
      const start = Math.max(0, draw.start, drawRange.start);
      const end = Math.min(count, draw.start + draw.count, drawRange.start + drawRange.count);
      const limit = end - (end - start) % 3;
      for (let i = start; i < limit; i++) {
        const vertex = vertices[index ? index.getX(i) : i];
        if (!vertex) throw new Error('Invalid triangle index');
        triangles.push(vertex);
      }
    }
  });
  if (!triangles.length) throw new Error('No visible skinned triangles');
  return triangles;
}

function unionGrid(triangles: THREE.Vector3[], axis: HorizontalAxis, { radius, height }: Cylinder) {
  let left = -radius;
  let right = radius;
  let bottom = 0;
  let top = height;
  for (const p of triangles) {
    left = Math.min(left, p[axis]);
    right = Math.max(right, p[axis]);
    bottom = Math.min(bottom, p.y);
    top = Math.max(top, p.y);
  }
  const x0 = Math.floor(left / CELL_HU);
  const y0 = Math.floor(bottom / CELL_HU);
  const columns = Math.ceil(right / CELL_HU) - x0;
  const rows = Math.ceil(top / CELL_HU) - y0;
  if (columns * rows > MAX_GRID_CELLS) throw new Error('Projection grid too large');
  return { x0, y0, columns, rows, mask: new Uint8Array(columns * rows) };
}

function edge(ax: number, ay: number, bx: number, by: number, x: number, y: number) {
  return (bx - ax) * (y - ay) - (by - ay) * (x - ax);
}

function rasterize(triangles: THREE.Vector3[], axis: HorizontalAxis, grid: ReturnType<typeof unionGrid>) {
  const { x0, y0, columns, mask } = grid;
  for (let i = 0; i < triangles.length; i += 3) {
    const a = triangles[i];
    const b = triangles[i + 1];
    const c = triangles[i + 2];
    const ax = a[axis], bx = b[axis], cx = c[axis];
    const winding = Math.sign(edge(ax, a.y, bx, b.y, cx, c.y));
    if (!winding) continue;
    const minX = Math.ceil(Math.min(ax, bx, cx) / CELL_HU - 0.5);
    const maxX = Math.floor(Math.max(ax, bx, cx) / CELL_HU - 0.5);
    const minY = Math.ceil(Math.min(a.y, b.y, c.y) / CELL_HU - 0.5);
    const maxY = Math.floor(Math.max(a.y, b.y, c.y) / CELL_HU - 0.5);
    for (let row = minY; row <= maxY; row++) {
      const y = (row + 0.5) * CELL_HU;
      for (let col = minX; col <= maxX; col++) {
        const x = (col + 0.5) * CELL_HU;
        if (edge(ax, a.y, bx, b.y, x, y) * winding < 0) continue;
        if (edge(bx, b.y, cx, c.y, x, y) * winding < 0) continue;
        if (edge(cx, c.y, ax, a.y, x, y) * winding < 0) continue;
        mask[(row - y0) * columns + col - x0] = 1;
      }
    }
  }
}

function project(triangles: THREE.Vector3[], axis: HorizontalAxis, cylinder: Cylinder): Coverage {
  const grid = unionGrid(triangles, axis, cylinder);
  rasterize(triangles, axis, grid);
  const { x0, y0, columns, rows, mask } = grid;
  const counts = { meshOnly: 0, cylinderOnly: 0, both: 0, neither: 0 };
  for (let row = 0; row < rows; row++) {
    const y = (y0 + row + 0.5) * CELL_HU;
    for (let col = 0; col < columns; col++) {
      const x = (x0 + col + 0.5) * CELL_HU;
      const insideCylinder = Math.abs(x) <= cylinder.radius && y >= 0 && y <= cylinder.height;
      const body = mask[row * columns + col];
      if (body) counts[insideCylinder ? 'both' : 'meshOnly']++;
      else counts[insideCylinder ? 'cylinderOnly' : 'neither']++;
    }
  }
  if (counts.both + counts.meshOnly === 0 || counts.both + counts.cylinderOnly === 0) {
    throw new Error(`Empty ${axis} projection of body or cylinder`);
  }
  return counts;
}

export function measurePose(root: THREE.Object3D, cylinder: Cylinder) {
  for (const value of [cylinder.radius, cylinder.height]) {
    if (!Number.isFinite(value) || value <= 0) throw new Error('Invalid cylinder dimensions');
  }
  const triangles = posedTriangles(root);
  return {
    front: project(triangles, 'x', cylinder),
    side: project(triangles, 'z', cylinder),
  };
}

export function sampleClip(
  { scene, animations }: Pick<GLTF, 'scene' | 'animations'>,
  cylinder: Cylinder,
  name: string,
  phases: readonly number[]
) {
  const clip = animations.find((candidate) => candidate.name === name);
  if (!clip?.tracks.length || !Number.isFinite(clip.duration) || clip.duration <= 0) {
    throw new Error(`Missing or invalid clip: ${name}`);
  }
  if (!phases.length || phases.some((t) => !Number.isFinite(t) || t < 0 || t > 1)) {
    throw new Error('Expected normalized sample times');
  }
  const mixer = new THREE.AnimationMixer(scene);
  const action = mixer.clipAction(clip).setLoop(THREE.LoopOnce, 1);
  action.clampWhenFinished = true;
  try {
    return phases.map((phase) => {
      action.reset().play();
      mixer.setTime(phase * clip.duration);
      return { name, phase, ...measurePose(scene, cylinder) };
    });
  } finally {
    mixer.stopAllAction();
  }
}

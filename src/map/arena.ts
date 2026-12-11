import * as THREE from 'three';
import { TF2 } from '../constants/tf2';
import type {
  AABBCollider,
  ArenaMap,
  GraphicsQuality,
  MapCollider,
  MedkitPad,
  RampCollider,
  SpawnPoint,
} from '../types';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { createGltfLoader } from '../utils/gltfLoader';
import { pbrDecalsEnabled } from '../utils/decalMaterial';
import { createArenaDecals } from './arenaDecals';
import {
  buildMedCabinetCollider,
  createMedCabinets,
  MED_CABINET_PLACEMENTS,
} from './medCabinets';
import {
  buildSupplyCrateCollider,
  createSupplyCrates,
  SUPPLY_CRATE_PLACEMENTS,
} from './supplyCrates';
import { createArenaTextures } from './textures';

function createWorldMappedBoxGeometry(
  w: number,
  h: number,
  d: number,
  tileU = 128,
  tileV = 128
): THREE.BoxGeometry {
  const geo = new THREE.BoxGeometry(w, h, d);
  const uv = geo.attributes.uv as THREE.BufferAttribute;

  const faceScales: Array<[number, number]> = [
    [d / tileU, h / tileV],
    [d / tileU, h / tileV],
    [w / tileU, d / tileV],
    [w / tileU, d / tileV],
    [w / tileU, h / tileV],
    [w / tileU, h / tileV],
  ];

  for (let face = 0; face < 6; face++) {
    const [su, sv] = faceScales[face];
    const base = face * 4;
    for (let i = 0; i < 4; i++) {
      const idx = base + i;
      uv.setXY(idx, uv.getX(idx) * su, uv.getY(idx) * sv);
    }
  }
  uv.needsUpdate = true;
  return geo;
}

function createRampGeometry(ramp: RampCollider, tileSize = 128): THREE.BufferGeometry {
  const { minX, maxX, minZ, maxZ, baseY, lowY, highY, uphillDir } = ramp;

  let yA = lowY;
  let yB = lowY;
  let yC = lowY;
  let yD = lowY;

  switch (uphillDir) {
    case '+x':
      yA = lowY;
      yB = lowY;
      yC = highY;
      yD = highY;
      break;
    case '-x':
      yA = highY;
      yB = highY;
      yC = lowY;
      yD = lowY;
      break;
    case '+z':
      yA = lowY;
      yD = lowY;
      yB = highY;
      yC = highY;
      break;
    case '-z':
      yA = highY;
      yD = highY;
      yB = lowY;
      yC = lowY;
      break;
  }

  const A0: [number, number, number] = [minX, baseY, minZ];
  const B0: [number, number, number] = [minX, baseY, maxZ];
  const C0: [number, number, number] = [maxX, baseY, maxZ];
  const D0: [number, number, number] = [maxX, baseY, minZ];

  const A: [number, number, number] = [minX, yA, minZ];
  const B: [number, number, number] = [minX, yB, maxZ];
  const C: [number, number, number] = [maxX, yC, maxZ];
  const D: [number, number, number] = [maxX, yD, minZ];

  const positions: number[] = [];
  const uvs: number[] = [];

  const pushTri = (
    p0: [number, number, number],
    p1: [number, number, number],
    p2: [number, number, number],
    uv0: [number, number],
    uv1: [number, number],
    uv2: [number, number]
  ) => {
    positions.push(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2]);
    uvs.push(uv0[0], uv0[1], uv1[0], uv1[1], uv2[0], uv2[1]);
  };

  const w = maxX - minX;
  const d = maxZ - minZ;
  const slopeLenX = Math.hypot(w, highY - lowY);
  const slopeLenZ = Math.hypot(d, highY - lowY);
  const topU = (uphillDir === '+x' || uphillDir === '-x' ? slopeLenX : w) / tileSize;
  const topV = (uphillDir === '+z' || uphillDir === '-z' ? slopeLenZ : d) / tileSize;

  pushTri(A, B, C, [0, 0], [0, topV], [topU, topV]);
  pushTri(A, C, D, [0, 0], [topU, topV], [topU, 0]);
  const topVertexCount = positions.length / 3;

  pushTri(A0, D0, C0, [0, 0], [w / tileSize, 0], [w / tileSize, d / tileSize]);
  pushTri(A0, C0, B0, [0, 0], [w / tileSize, d / tileSize], [0, d / tileSize]);

  if (yA > baseY || yB > baseY) {
    pushTri(
      A0,
      B0,
      B,
      [0, 0],
      [d / tileSize, 0],
      [d / tileSize, (yB - baseY) / tileSize]
    );
    pushTri(
      A0,
      B,
      A,
      [0, 0],
      [d / tileSize, (yB - baseY) / tileSize],
      [0, (yA - baseY) / tileSize]
    );
  }

  if (yC > baseY || yD > baseY) {
    pushTri(
      D0,
      D,
      C,
      [0, 0],
      [0, (yD - baseY) / tileSize],
      [d / tileSize, (yC - baseY) / tileSize]
    );
    pushTri(
      D0,
      C,
      C0,
      [0, 0],
      [d / tileSize, (yC - baseY) / tileSize],
      [d / tileSize, 0]
    );
  }

  if (yA > baseY || yD > baseY) {
    pushTri(
      A0,
      A,
      D,
      [0, 0],
      [0, (yA - baseY) / tileSize],
      [w / tileSize, (yD - baseY) / tileSize]
    );
    pushTri(
      A0,
      D,
      D0,
      [0, 0],
      [w / tileSize, (yD - baseY) / tileSize],
      [w / tileSize, 0]
    );
  }

  if (yB > baseY || yC > baseY) {
    pushTri(
      B0,
      C0,
      C,
      [0, 0],
      [w / tileSize, 0],
      [w / tileSize, (yC - baseY) / tileSize]
    );
    pushTri(
      B0,
      C,
      B,
      [0, 0],
      [w / tileSize, (yC - baseY) / tileSize],
      [0, (yB - baseY) / tileSize]
    );
  }

  const totalVertexCount = positions.length / 3;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  geo.addGroup(0, topVertexCount, 0);
  geo.addGroup(topVertexCount, totalVertexCount - topVertexCount, 1);
  return geo;
}

function extractGeometryGroup(
  geo: THREE.BufferGeometry,
  start: number,
  count: number
): THREE.BufferGeometry {
  const out = new THREE.BufferGeometry();
  if (geo.index) {
    const src = geo.index.array;
    const idx = new Uint32Array(count);
    for (let i = 0; i < count; i++) idx[i] = src[start + i];
    out.setIndex(new THREE.BufferAttribute(idx, 1));
    for (const name of Object.keys(geo.attributes)) {
      out.setAttribute(name, geo.attributes[name].clone());
    }
  } else {
    for (const name of Object.keys(geo.attributes)) {
      const attr = geo.attributes[name] as THREE.BufferAttribute;
      const size = attr.itemSize;
      const arr = (attr.array as Float32Array).slice(start * size, (start + count) * size);
      out.setAttribute(name, new THREE.BufferAttribute(arr, size, attr.normalized));
    }
  }
  return out;
}

interface BatchBucket {
  material: THREE.Material;
  geos: THREE.BufferGeometry[];
  castShadow: boolean;
  receiveShadow: boolean;
  raycast: boolean;
}

function batchStaticMeshes(
  container: THREE.Object3D,
  raycastSet: Set<THREE.Object3D>
): THREE.Mesh[] {
  container.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(container.matrixWorld).invert();
  const rel = new THREE.Matrix4();

  const candidates: THREE.Mesh[] = [];
  const visit = (obj: THREE.Object3D): void => {
    for (const child of obj.children) {
      if (child.userData.dynamic || child.userData.noBatch) continue;
      if (child instanceof THREE.Mesh) {
        candidates.push(child);
      }
      visit(child);
    }
  };
  visit(container);

  const buckets = new Map<string, BatchBucket>();
  const consumed: THREE.Mesh[] = [];

  for (const mesh of candidates) {
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    if (mats.some((m) => m.transparent || (m as THREE.ShaderMaterial).isShaderMaterial)) continue;
    const geo = mesh.geometry;
    if (!geo.attributes.position || !geo.attributes.normal || !geo.attributes.uv) continue;
    if (geo.attributes.position.count === 0) continue;

    rel.multiplyMatrices(inv, mesh.matrixWorld);
    const isArray = Array.isArray(mesh.material);

    const pieces: Array<{ mat: THREE.Material; g: THREE.BufferGeometry }> = [];
    if (isArray) {
      const groups = geo.groups.length
        ? geo.groups
        : [{ start: 0, count: geo.index ? geo.index.count : geo.attributes.position.count, materialIndex: 0 }];
      for (const grp of groups) {
        const mat = mats[grp.materialIndex ?? 0];
        if (!mat) continue;
        pieces.push({ mat, g: extractGeometryGroup(geo, grp.start, grp.count) });
      }
    } else {
      pieces.push({ mat: mats[0], g: geo.clone() });
    }

    for (const piece of pieces) {
      piece.g.applyMatrix4(rel);
      for (const name of Object.keys(piece.g.attributes)) {
        if (name !== 'position' && name !== 'normal' && name !== 'uv' && name !== 'uv1') {
          piece.g.deleteAttribute(name);
        }
      }
      const key = `${piece.mat.uuid}|${mesh.castShadow ? 1 : 0}|${mesh.receiveShadow ? 1 : 0}`;
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = {
          material: piece.mat,
          geos: [],
          castShadow: mesh.castShadow,
          receiveShadow: mesh.receiveShadow,
          raycast: false,
        };
        buckets.set(key, bucket);
      }
      bucket.geos.push(piece.g);
      if (raycastSet.has(mesh)) bucket.raycast = true;
    }
    consumed.push(mesh);
  }

  const merged: THREE.Mesh[] = [];
  for (const bucket of buckets.values()) {
    let geos = bucket.geos;
    const anyIndexed = geos.some((g) => g.index !== null);
    const allIndexed = geos.every((g) => g.index !== null);
    if (anyIndexed && !allIndexed) {
      geos = geos.map((g) => (g.index ? g.toNonIndexed() : g));
    }
    const geometry = mergeGeometries(geos, false);
    for (const g of bucket.geos) g.dispose();
    if (!geometry) continue;
    geometry.computeBoundingSphere();
    geometry.computeBoundingBox();
    const mesh = new THREE.Mesh(geometry, bucket.material);
    mesh.castShadow = bucket.castShadow;
    mesh.receiveShadow = bucket.receiveShadow;
    mesh.name = bucket.material.name ? `static-${bucket.material.name}` : 'static-batch';
    container.add(mesh);
    merged.push(mesh);
    if (bucket.raycast) raycastSet.add(mesh);
  }

  for (const mesh of consumed) {
    mesh.parent?.remove(mesh);
    mesh.geometry.dispose();
    raycastSet.delete(mesh);
  }
  return merged;
}

function freezeStaticTransforms(obj: THREE.Object3D): void {
  if (obj.userData.dynamic) {
    for (const child of obj.children) freezeStaticTransforms(child);
    return;
  }
  obj.updateMatrix();
  obj.matrixAutoUpdate = false;
  for (const child of obj.children) freezeStaticTransforms(child);
}

function createSkyDome(sunDir: THREE.Vector3): THREE.Mesh {
  const skyGeo = new THREE.SphereGeometry(3600, 32, 20);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uSunDir: { value: sunDir.clone().normalize() },
      uZenithColor: { value: new THREE.Color('#3e72a6') },
      uMidSkyColor: { value: new THREE.Color('#8cb4cf') },
      uHorizonColor: { value: new THREE.Color('#e4c093') },
      uGroundColor: { value: new THREE.Color('#9c6340') },
      uSunColor: { value: new THREE.Color('#fff0c8') },
    },
    vertexShader: `
      varying vec3 vWorldDir;
      void main() {
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldDir = normalize(position);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
        gl_Position.z = gl_Position.w;
      }
    `,
    fragmentShader: `
      uniform vec3 uSunDir;
      uniform vec3 uZenithColor;
      uniform vec3 uMidSkyColor;
      uniform vec3 uHorizonColor;
      uniform vec3 uGroundColor;
      uniform vec3 uSunColor;
      varying vec3 vWorldDir;

      void main() {
        vec3 dir = normalize(vWorldDir);
        float h = dir.y;
        vec3 col;
        if (h >= 0.0) {
          float t1 = smoothstep(0.0, 0.24, h);
          float t2 = smoothstep(0.18, 0.85, h);
          col = mix(uHorizonColor, uMidSkyColor, t1);
          col = mix(col, uZenithColor, t2);
        } else {
          col = mix(uHorizonColor, uGroundColor, smoothstep(0.0, -0.25, h));
        }

        float sunAmt = max(dot(dir, uSunDir), 0.0);
        col += uSunColor * pow(sunAmt, 20.0) * 0.24;
        col += uSunColor * smoothstep(0.9965, 0.9992, sunAmt) * 0.55;

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });

  const dome = new THREE.Mesh(skyGeo, skyMat);
  dome.name = 'sky-dome';
  dome.renderOrder = 10;
  dome.castShadow = false;
  dome.receiveShadow = false;
  dome.userData.noBatch = true;
  return dome;
}

function createMedkitVisual(): THREE.Group {
  const group = new THREE.Group();

  const whiteMat = new THREE.MeshStandardMaterial({
    color: 0xe6e1d7,
    roughness: 0.48,
    metalness: 0.08,
  });
  const trimMat = new THREE.MeshStandardMaterial({
    color: 0x3b3835,
    roughness: 0.58,
    metalness: 0.35,
  });
  const crossMat = new THREE.MeshStandardMaterial({
    color: 0xb62a24,
    emissive: 0x350808,
    emissiveIntensity: 0.25,
    roughness: 0.42,
    metalness: 0.05,
  });

  const body = new THREE.Mesh(new THREE.BoxGeometry(30, 20, 20), whiteMat);
  group.add(body);

  const seam = new THREE.Mesh(new THREE.BoxGeometry(30.6, 2.2, 20.6), trimMat);
  group.add(seam);

  const handleBar = new THREE.Mesh(new THREE.BoxGeometry(12, 2.4, 3), trimMat);
  handleBar.position.set(0, 12.6, 0);
  group.add(handleBar);

  for (const sx of [-5, 5]) {
    const post = new THREE.Mesh(new THREE.BoxGeometry(2.2, 3.2, 3), trimMat);
    post.position.set(sx, 11.1, 0);
    group.add(post);
  }

  for (const sz of [10.3, -10.3]) {
    const vBar = new THREE.Mesh(new THREE.BoxGeometry(4.2, 12.6, 0.8), crossMat);
    vBar.position.set(0, 0, sz);
    const hBar = new THREE.Mesh(new THREE.BoxGeometry(12.6, 4.2, 0.8), crossMat);
    hBar.position.set(0, 0, sz);
    group.add(vBar, hBar);
  }

  for (const sx of [15.3, -15.3]) {
    const vBar = new THREE.Mesh(new THREE.BoxGeometry(0.8, 11.4, 3.8), crossMat);
    vBar.position.set(sx, 0, 0);
    const hBar = new THREE.Mesh(new THREE.BoxGeometry(0.8, 3.8, 11.4), crossMat);
    hBar.position.set(sx, 0, 0);
    group.add(vBar, hBar);
  }

  return group;
}

export function buildArenaMap(onStaticReady?: () => void): ArenaMap {
  const root = new THREE.Group();
  root.name = 'tf2-arena-root';

  const playableStaticGroup = new THREE.Group();
  playableStaticGroup.name = 'playable-static';
  root.add(playableStaticGroup);

  const sceneryGroup = new THREE.Group();
  sceneryGroup.name = 'distant-scenery';
  root.add(sceneryGroup);

  const colliders: MapCollider[] = [];
  const raycastMeshes: THREE.Object3D[] = [];
  const lampLights: Array<{ x: number; y: number; z: number; power: number; radius: number }> = [];

  const textures = createArenaTextures();

  const desertMat = new THREE.MeshStandardMaterial({
    name: 'desert',
    map: textures.desertGround,
    roughness: 0.94,
    metalness: 0.02,
    envMapIntensity: 0.16,
  });

  const concreteMat = new THREE.MeshStandardMaterial({
    name: 'concrete',
    map: textures.concrete,
    roughness: 0.88,
    metalness: 0.04,
    envMapIntensity: 0.18,
  });

  const concreteWallMat = new THREE.MeshStandardMaterial({
    name: 'concreteWall',
    map: textures.concreteWall,
    roughness: 0.86,
    metalness: 0.04,
    envMapIntensity: 0.18,
  });

  const concreteRampTopMat = new THREE.MeshStandardMaterial({
    name: 'concreteRampTop',
    map: textures.concrete,
    color: 0xe6dac8,
    roughness: 0.84,
    metalness: 0.05,
    envMapIntensity: 0.2,
  });

  const redBarnMat = new THREE.MeshStandardMaterial({
    name: 'redBarn',
    map: textures.redBarnMetal,
    roughness: 0.66,
    metalness: 0.24,
    envMapIntensity: 0.56,
  });

  const woodMat = new THREE.MeshStandardMaterial({
    name: 'wood',
    map: textures.woodPlanks,
    roughness: 0.88,
    metalness: 0.03,
    envMapIntensity: 0.16,
  });

  const hazardMat = new THREE.MeshStandardMaterial({
    name: 'hazard',
    map: textures.hazardStripes,
    roughness: 0.72,
    metalness: 0.1,
    envMapIntensity: 0.26,
  });

  const containerMustardMat = new THREE.MeshStandardMaterial({
    name: 'containerMustard',
    map: textures.containerMustard,
    roughness: 0.62,
    metalness: 0.28,
    envMapIntensity: 0.58,
  });

  const containerSlateMat = new THREE.MeshStandardMaterial({
    name: 'containerSlate',
    map: textures.containerSlate,
    roughness: 0.62,
    metalness: 0.28,
    envMapIntensity: 0.58,
  });

  const darkSteelMat = new THREE.MeshStandardMaterial({
    name: 'darkSteel',
    map: textures.darkSteel,
    roughness: 0.52,
    metalness: 0.44,
    envMapIntensity: 0.72,
  });

  const hvacMat = new THREE.MeshStandardMaterial({
    name: 'hvac',
    map: textures.hvacMetal,
    roughness: 0.56,
    metalness: 0.36,
    envMapIntensity: 0.64,
  });

  const exitSignMat = new THREE.MeshStandardMaterial({
    name: 'exitSign',
    map: textures.exitSign,
    emissive: new THREE.Color('#84e8d2'),
    emissiveMap: textures.exitSign,
    emissiveIntensity: 0.85,
    roughness: 0.35,
  });

  const lockerFrontMat = new THREE.MeshStandardMaterial({
    name: 'lockerFront',
    map: textures.resupplyLocker,
    roughness: 0.56,
    metalness: 0.28,
    envMapIntensity: 0.52,
  });

  const lockerBodyMat = new THREE.MeshStandardMaterial({
    name: 'lockerBody',
    color: 0x7e7a72,
    roughness: 0.62,
    metalness: 0.26,
    envMapIntensity: 0.48,
  });

  const coneOrangeMat = new THREE.MeshStandardMaterial({
    name: 'coneOrange',
    color: 0xd45222,
    roughness: 0.58,
    metalness: 0.05,
    envMapIntensity: 0.22,
  });

  const spawnInteriorMat = new THREE.MeshStandardMaterial({
    name: 'spawnInterior',
    map: textures.concreteWall,
    color: 0x7c7469,
    roughness: 0.9,
    metalness: 0.06,
    envMapIntensity: 0.14,
  });

  const warmEmissiveMat = new THREE.MeshStandardMaterial({
    name: 'warmEmissive',
    color: 0xfff0d4,
    emissive: 0xffd296,
    emissiveIntensity: 1.75,
    roughness: 0.25,
  });

  const playableMaterialsByName = new Map<string, THREE.MeshStandardMaterial>([
    ['desert', desertMat],
    ['concrete', concreteMat],
    ['concreteWall', concreteWallMat],
    ['concreteRampTop', concreteRampTopMat],
    ['redBarn', redBarnMat],
    ['wood', woodMat],
    ['hazard', hazardMat],
    ['containerMustard', containerMustardMat],
    ['containerSlate', containerSlateMat],
    ['darkSteel', darkSteelMat],
    ['hvac', hvacMat],
    ['exitSign', exitSignMat],
    ['lockerFront', lockerFrontMat],
    ['lockerBody', lockerBodyMat],
    ['coneOrange', coneOrangeMat],
    ['spawnInterior', spawnInteriorMat],
    ['warmEmissive', warmEmissiveMat],
  ]);

  const contactAoMat = new THREE.MeshBasicMaterial({
    map: textures.contactAo,
    transparent: true,
    depthWrite: false,
    opacity: 0.85,
  });

  const addSolidBox = (
    minX: number,
    maxX: number,
    minY: number,
    maxY: number,
    minZ: number,
    maxZ: number,
    material: THREE.Material | THREE.Material[],
    options?: {
      tag?: string;
      tileU?: number;
      tileV?: number;
      castShadow?: boolean;
      receiveShadow?: boolean;
      raycast?: boolean;
    }
  ): THREE.Mesh => {
    const w = maxX - minX;
    const h = maxY - minY;
    const d = maxZ - minZ;
    const tileU = options?.tileU ?? 128;
    const tileV = options?.tileV ?? 128;

    const geo = createWorldMappedBoxGeometry(w, h, d, tileU, tileV);
    const mesh = new THREE.Mesh(geo, material);
    mesh.position.set((minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5);
    mesh.castShadow = options?.castShadow ?? true;
    mesh.receiveShadow = options?.receiveShadow ?? true;
    if (options?.tag) mesh.name = options.tag;

    playableStaticGroup.add(mesh);
    if (options?.raycast !== false) {
      raycastMeshes.push(mesh);
    }

    const box: AABBCollider = {
      kind: 'box',
      minX,
      maxX,
      minY,
      maxY,
      minZ,
      maxZ,
      tag: options?.tag,
    };
    colliders.push(box);
    return mesh;
  };

  const addSolidRamp = (
    minX: number,
    maxX: number,
    minZ: number,
    maxZ: number,
    baseY: number,
    lowY: number,
    highY: number,
    uphillDir: RampCollider['uphillDir'],
    tag?: string
  ): THREE.Mesh => {
    const ramp: RampCollider = {
      kind: 'ramp',
      minX,
      maxX,
      minZ,
      maxZ,
      baseY,
      lowY,
      highY,
      uphillDir,
      tag,
    };
    const geo = createRampGeometry(ramp, 128);
    const mesh = new THREE.Mesh(geo, [concreteRampTopMat, concreteWallMat]);
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    if (tag) mesh.name = tag;

    playableStaticGroup.add(mesh);
    raycastMeshes.push(mesh);
    colliders.push(ramp);
    return mesh;
  };

  const addDecorBox = (
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    material: THREE.Material,
    options?: {
      tileU?: number;
      tileV?: number;
      castShadow?: boolean;
      receiveShadow?: boolean;
      rotY?: number;
      rotZ?: number;
      rotX?: number;
      target?: THREE.Group;
    }
  ): THREE.Mesh => {
    const geo = createWorldMappedBoxGeometry(
      w,
      h,
      d,
      options?.tileU ?? 128,
      options?.tileV ?? 128
    );
    const mesh = new THREE.Mesh(geo, material);
    mesh.position.set(x, y, z);
    if (options?.rotX) mesh.rotation.x = options.rotX;
    if (options?.rotY) mesh.rotation.y = options.rotY;
    if (options?.rotZ) mesh.rotation.z = options.rotZ;
    mesh.castShadow = options?.castShadow ?? false;
    mesh.receiveShadow = options?.receiveShadow ?? true;
    (options?.target ?? playableStaticGroup).add(mesh);
    return mesh;
  };

  const aoGeos: THREE.BufferGeometry[] = [];
  const addFloorAoStrip = (
    cx: number,
    y: number,
    cz: number,
    length: number,
    depth: number,
    rotY: number
  ): void => {
    const g = new THREE.PlaneGeometry(length, depth);
    g.rotateX(-Math.PI / 2);
    if (rotY !== 0) g.rotateY(rotY);
    g.translate(cx, y, cz);
    aoGeos.push(g);
  };

  const addConduitPair = (x: number, z: number, h: number, facingAxis: 'x' | 'z'): void => {
    const pipeGeo = new THREE.CylinderGeometry(3.2, 3.2, h, 8);
    for (const off of [-8, 8]) {
      const m = new THREE.Mesh(pipeGeo, darkSteelMat);
      m.position.set(
        facingAxis === 'z' ? x + off : x,
        h * 0.5,
        facingAxis === 'x' ? z + off : z
      );
      m.castShadow = false;
      m.receiveShadow = true;
      playableStaticGroup.add(m);
    }
  };

  const addIndustrialLamp = (x: number, y: number, z: number): void => {
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(2.4, 2.4, 28, 8), darkSteelMat);
    stem.position.set(x, y + 14, z);
    playableStaticGroup.add(stem);

    const shade = new THREE.Mesh(new THREE.ConeGeometry(22, 14, 12), darkSteelMat);
    shade.position.set(x, y, z);
    playableStaticGroup.add(shade);

    const bulb = new THREE.Mesh(new THREE.CylinderGeometry(14, 16, 4, 12), warmEmissiveMat);
    bulb.position.set(x, y - 6, z);
    playableStaticGroup.add(bulb);

    lampLights.push({ x, y: y - 18, z, power: 145000, radius: 18 });
  };

  const addSafetyCone = (x: number, z: number): void => {
    const base = new THREE.Mesh(new THREE.BoxGeometry(16, 2.5, 16), coneOrangeMat);
    base.position.set(x, 1.25, z);
    base.castShadow = true;
    base.receiveShadow = true;
    playableStaticGroup.add(base);

    const cone = new THREE.Mesh(new THREE.ConeGeometry(6.5, 22, 10), coneOrangeMat);
    cone.position.set(x, 12.5, z);
    cone.castShadow = true;
    cone.receiveShadow = true;
    playableStaticGroup.add(cone);
  };

  const addResupplyLocker = (x: number, z: number, rotY: number): void => {
    const lockerMats = [
      lockerBodyMat,
      lockerBodyMat,
      lockerBodyMat,
      lockerBodyMat,
      lockerFrontMat,
      lockerBodyMat,
    ];
    const geo = new THREE.BoxGeometry(58, 92, 20);
    const mesh = new THREE.Mesh(geo, lockerMats);
    mesh.position.set(x, 46, z);
    mesh.rotation.y = rotY;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    playableStaticGroup.add(mesh);
  };

  const sunPos = new THREE.Vector3(520, 860, 360);
  const sunLight = new THREE.DirectionalLight(0xffe1b2, 2.15);
  sunLight.position.copy(sunPos);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(1024, 1024);
  sunLight.shadow.camera.near = 100;
  sunLight.shadow.camera.far = 2600;
  const shadowExtent = 1060;
  sunLight.shadow.camera.left = -shadowExtent;
  sunLight.shadow.camera.right = shadowExtent;
  sunLight.shadow.camera.top = shadowExtent;
  sunLight.shadow.camera.bottom = -shadowExtent;
  sunLight.shadow.bias = -0.0005;
  sunLight.shadow.normalBias = 2.0;
  root.add(sunLight);

  const hemiLight = new THREE.HemisphereLight(0x82b4df, 0xa6623a, 0.82);
  root.add(hemiLight);

  const fillLight = new THREE.DirectionalLight(0x89b4dc, 0.36);
  fillLight.position.set(-540, 440, -480);
  root.add(fillLight);

  root.add(createSkyDome(sunPos));

  addSolidBox(-984, 984, -64, 0, -984, 984, desertMat, {
    tag: 'arena-ground',
    tileU: 256,
    tileV: 256,
    castShadow: false,
    receiveShadow: true,
  });

  const midCourtyard = new THREE.Mesh(
    createWorldMappedBoxGeometry(1680, 0.6, 1680, 192, 192),
    concreteMat
  );
  midCourtyard.position.set(0, 0.12, 0);
  midCourtyard.receiveShadow = true;
  playableStaticGroup.add(midCourtyard);

  const outerDesert = new THREE.Mesh(
    createWorldMappedBoxGeometry(5200, 8, 5200, 320, 320),
    desertMat
  );
  outerDesert.position.set(0, -10, 0);
  outerDesert.receiveShadow = false;
  outerDesert.castShadow = false;
  sceneryGroup.add(outerDesert);

  addSolidBox(-180, 180, 0, 32, -180, 180, [
    darkSteelMat,
    darkSteelMat,
    concreteMat,
    concreteMat,
    darkSteelMat,
    darkSteelMat,
  ], {
    tag: 'cp-platform',
    tileU: 140,
    tileV: 140,
  });

  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      addDecorBox(sx * 130, 32.15, sz * 174, 96, 0.4, 12, hazardMat, {
        tileU: 48,
        tileV: 48,
      });
      addDecorBox(sx * 174, 32.15, sz * 130, 12, 0.4, 96, hazardMat, {
        tileU: 48,
        tileV: 48,
      });
    }
  }

  addFloorAoStrip(0, 0.45, -192, 364, 24, Math.PI);
  addFloorAoStrip(0, 0.45, 192, 364, 24, 0);
  addFloorAoStrip(-192, 0.45, 0, 364, 24, -Math.PI / 2);
  addFloorAoStrip(192, 0.45, 0, 364, 24, Math.PI / 2);

  const cpEmblemMat = new THREE.MeshStandardMaterial({
    map: textures.capturePointEmblem,
    emissive: new THREE.Color('#c8763e'),
    emissiveMap: textures.capturePointEmblem,
    emissiveIntensity: 0.16,
    transparent: true,
    roughness: 0.62,
    metalness: 0.32,
    depthWrite: false,
  });
  const cpDisc = new THREE.Mesh(new THREE.CircleGeometry(108, 48), cpEmblemMat);
  cpDisc.castShadow = false;
  cpDisc.rotation.x = -Math.PI / 2;
  cpDisc.position.set(0, 32.35, 0);
  cpDisc.receiveShadow = true;
  root.add(cpDisc);

  addSolidRamp(-60, 60, -308, -180, 0, 0, 32, '+z', 'cp-ramp-north');
  addSolidRamp(-60, 60, 180, 308, 0, 0, 32, '-z', 'cp-ramp-south');
  addSolidRamp(180, 308, -60, 60, 0, 0, 32, '-x', 'cp-ramp-east');
  addSolidRamp(-308, -180, -60, 60, 0, 0, 32, '+x', 'cp-ramp-west');

  const rampToeApronGroup = new THREE.Group();
  rampToeApronGroup.name = 'cp-ramp-toe-aprons';
  root.add(rampToeApronGroup);
  addDecorBox(0, 0.24, -308, 120, 0.48, 10, darkSteelMat, {
    tileU: 64,
    tileV: 32,
    target: rampToeApronGroup,
  });
  addDecorBox(0, 0.24, 308, 120, 0.48, 10, darkSteelMat, {
    tileU: 64,
    tileV: 32,
    target: rampToeApronGroup,
  });
  addDecorBox(308, 0.24, 0, 10, 0.48, 120, darkSteelMat, {
    tileU: 64,
    tileV: 32,
    target: rampToeApronGroup,
  });
  addDecorBox(-308, 0.24, 0, 10, 0.48, 120, darkSteelMat, {
    tileU: 64,
    tileV: 32,
    target: rampToeApronGroup,
  });

  const buildBattlement = (side: 'north' | 'south') => {
    const sign = side === 'north' ? -1 : 1;
    const minZ = side === 'north' ? -660 : 500;
    const maxZ = side === 'north' ? -500 : 660;
    const frontFaceZ = side === 'north' ? -500 : 500;

    addSolidBox(-210, 210, 0, 112, minZ, maxZ, [
      concreteWallMat,
      concreteWallMat,
      concreteMat,
      concreteMat,
      concreteWallMat,
      concreteWallMat,
    ], {
      tag: `battlement-${side}`,
      tileU: 160,
      tileV: 112,
    });

    addDecorBox(0, 108, frontFaceZ + (side === 'north' ? 0.6 : -0.6), 420, 8, 2, darkSteelMat, {
      tileU: 128,
      tileV: 32,
    });
    addDecorBox(0, 6, frontFaceZ + (side === 'north' ? 0.8 : -0.8), 420, 12, 2, darkSteelMat, {
      tileU: 128,
      tileV: 32,
    });

    addFloorAoStrip(
      0,
      0.45,
      frontFaceZ + (side === 'north' ? 14 : -14),
      424,
      28,
      side === 'north' ? 0 : Math.PI
    );

    const rampMinZ = side === 'north' ? -640 : 520;
    const rampMaxZ = side === 'north' ? -520 : 640;
    addSolidRamp(-450, -210, rampMinZ, rampMaxZ, 0, 0, 112, '+x', `battlement-${side}-ramp-west`);
    addSolidRamp(210, 450, rampMinZ, rampMaxZ, 0, 0, 112, '-x', `battlement-${side}-ramp-east`);

    const parapetMinZ = side === 'north' ? -516 : 500;
    const parapetMaxZ = side === 'north' ? -500 : 516;
    addSolidBox(-210, -70, 112, 154, parapetMinZ, parapetMaxZ, [
      darkSteelMat,
      darkSteelMat,
      concreteMat,
      concreteMat,
      concreteWallMat,
      concreteWallMat,
    ], {
      tag: `battlement-${side}-parapet-west`,
      tileU: 96,
      tileV: 96,
    });
    addSolidBox(70, 210, 112, 154, parapetMinZ, parapetMaxZ, [
      darkSteelMat,
      darkSteelMat,
      concreteMat,
      concreteMat,
      concreteWallMat,
      concreteWallMat,
    ], {
      tag: `battlement-${side}-parapet-east`,
      tileU: 96,
      tileV: 96,
    });

    addDecorBox(0, 112.15, frontFaceZ - sign * 8, 136, 0.35, 12, hazardMat, {
      tileU: 48,
      tileV: 48,
    });
  };

  buildBattlement('north');
  buildBattlement('south');

  const coverConfigs: Array<{
    id: string;
    sx: -1 | 1;
    sz: -1 | 1;
    mat: THREE.Material;
  }> = [
    { id: 'nw', sx: -1, sz: -1, mat: containerMustardMat },
    { id: 'ne', sx: 1, sz: -1, mat: containerSlateMat },
    { id: 'sw', sx: -1, sz: 1, mat: containerSlateMat },
    { id: 'se', sx: 1, sz: 1, mat: containerMustardMat },
  ];

  for (const cfg of coverConfigs) {
    const cMinX = cfg.sx < 0 ? -445 : 295;
    const cMaxX = cfg.sx < 0 ? -295 : 445;
    const cMinZ = cfg.sz < 0 ? -294 : 206;
    const cMaxZ = cfg.sz < 0 ? -206 : 294;

    addSolidBox(cMinX, cMaxX, 0, 104, cMinZ, cMaxZ, cfg.mat, {
      tag: `cover-container-${cfg.id}`,
      tileU: 150,
      tileV: 104,
    });

    const cx = (cMinX + cMaxX) * 0.5;
    const cz = (cMinZ + cMaxZ) * 0.5;
    addFloorAoStrip(cx, 0.45, cMinZ - 10, 154, 20, Math.PI);
    addFloorAoStrip(cx, 0.45, cMaxZ + 10, 154, 20, 0);
    addFloorAoStrip(cMinX - 10, 0.45, cz, 92, 20, -Math.PI / 2);
    addFloorAoStrip(cMaxX + 10, 0.45, cz, 92, 20, Math.PI / 2);

    const kMinX = cfg.sx < 0 ? -501 : 445;
    const kMaxX = cfg.sx < 0 ? -445 : 501;
    const kMinZ = cfg.sz < 0 ? -290 : 234;
    const kMaxZ = cfg.sz < 0 ? -234 : 290;

    addSolidBox(kMinX, kMaxX, 0, 56, kMinZ, kMaxZ, woodMat, {
      tag: `cover-crate-${cfg.id}`,
      tileU: 56,
      tileV: 56,
    });
  }

  const H = TF2.ARENA_HALF_SIZE;
  const WALL_H = 360;
  const WALL_T = 32;
  const CONCRETE_BAND_H = 224;
  const BAY_HALF_W = 100;
  const BAY_CENTERS_X = [-560, 560];
  const BAY_H = 192;
  const BAY_DEPTH = 120;

  const addIndustrialWallSegment = (
    minX: number,
    maxX: number,
    minY: number,
    maxY: number,
    minZ: number,
    maxZ: number,
    tag: string
  ) => {
    colliders.push({
      kind: 'box',
      minX,
      maxX,
      minY,
      maxY,
      minZ,
      maxZ,
      tag,
    });

    const w = maxX - minX;
    const d = maxZ - minZ;
    const cx = (minX + maxX) * 0.5;
    const cz = (minZ + maxZ) * 0.5;

    if (minY < CONCRETE_BAND_H && maxY > CONCRETE_BAND_H) {
      const lowerH = CONCRETE_BAND_H - minY;
      const lowerMesh = new THREE.Mesh(
        createWorldMappedBoxGeometry(w, lowerH, d, 224, 224),
        concreteWallMat
      );
      lowerMesh.position.set(cx, minY + lowerH * 0.5, cz);
      lowerMesh.castShadow = true;
      lowerMesh.receiveShadow = true;
      playableStaticGroup.add(lowerMesh);
      raycastMeshes.push(lowerMesh);

      const upperH = maxY - CONCRETE_BAND_H;
      const upperMesh = new THREE.Mesh(
        createWorldMappedBoxGeometry(w, upperH, d, 180, 140),
        redBarnMat
      );
      upperMesh.position.set(cx, CONCRETE_BAND_H + upperH * 0.5, cz);
      upperMesh.castShadow = true;
      upperMesh.receiveShadow = true;
      playableStaticGroup.add(upperMesh);
      raycastMeshes.push(upperMesh);
    } else {
      const h = maxY - minY;
      const mesh = new THREE.Mesh(
        createWorldMappedBoxGeometry(w, h, d, 224, 224),
        minY >= CONCRETE_BAND_H ? redBarnMat : concreteWallMat
      );
      mesh.position.set(cx, minY + h * 0.5, cz);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      playableStaticGroup.add(mesh);
      raycastMeshes.push(mesh);
    }
  };

  for (const side of ['north', 'south'] as const) {
    const isNorth = side === 'north';
    const wMinZ = isNorth ? -H - WALL_T : H;
    const wMaxZ = isNorth ? -H : H + WALL_T;
    const innerFaceZ = isNorth ? -H : H;
    const inwardSign = isNorth ? 1 : -1;

    addIndustrialWallSegment(-H - WALL_T, -660, 0, WALL_H, wMinZ, wMaxZ, `wall-${side}-west`);
    addIndustrialWallSegment(-460, 460, 0, WALL_H, wMinZ, wMaxZ, `wall-${side}-mid`);
    addIndustrialWallSegment(660, H + WALL_T, 0, WALL_H, wMinZ, wMaxZ, `wall-${side}-east`);

    addFloorAoStrip(-750, 0.45, innerFaceZ + inwardSign * 18, 180, 36, isNorth ? 0 : Math.PI);
    addFloorAoStrip(0, 0.45, innerFaceZ + inwardSign * 18, 920, 36, isNorth ? 0 : Math.PI);
    addFloorAoStrip(750, 0.45, innerFaceZ + inwardSign * 18, 180, 36, isNorth ? 0 : Math.PI);

    addDecorBox(0, CONCRETE_BAND_H, innerFaceZ + inwardSign * 2, H * 2, 10, 6, darkSteelMat, {
      tileU: 160,
      tileV: 32,
    });

    for (const bx of BAY_CENTERS_X) {
      const bayTag = `${side}-${bx < 0 ? 'west' : 'east'}`;
      const bMinX = bx - BAY_HALF_W;
      const bMaxX = bx + BAY_HALF_W;

      addIndustrialWallSegment(bMinX, bMaxX, BAY_H, WALL_H, wMinZ, wMaxZ, `wall-${bayTag}-header`);

      const bayDeepZ = isNorth ? -H - BAY_DEPTH : H + BAY_DEPTH;
      const sideMinZ = isNorth ? bayDeepZ : H + WALL_T;
      const sideMaxZ = isNorth ? -H - WALL_T : bayDeepZ;

      addSolidBox(bMinX - 24, bMinX, 0, BAY_H + 24, sideMinZ, sideMaxZ, spawnInteriorMat, {
        tag: `bay-${bayTag}-left`,
      });
      addSolidBox(bMaxX, bMaxX + 24, 0, BAY_H + 24, sideMinZ, sideMaxZ, spawnInteriorMat, {
        tag: `bay-${bayTag}-right`,
      });

      const backMinZ = isNorth ? bayDeepZ - 24 : bayDeepZ;
      const backMaxZ = isNorth ? bayDeepZ : bayDeepZ + 24;
      addSolidBox(bMinX - 24, bMaxX + 24, 0, BAY_H + 24, backMinZ, backMaxZ, spawnInteriorMat, {
        tag: `bay-${bayTag}-back`,
      });

      const roofMinZ = isNorth ? bayDeepZ - 24 : H;
      const roofMaxZ = isNorth ? -H : bayDeepZ + 24;
      addSolidBox(bMinX - 24, bMaxX + 24, BAY_H, BAY_H + 24, roofMinZ, roofMaxZ, darkSteelMat, {
        tag: `bay-${bayTag}-ceiling`,
      });

      addDecorBox(
        bx,
        BAY_H + 6,
        innerFaceZ + inwardSign * 2,
        BAY_HALF_W * 2 + 24,
        12,
        4,
        darkSteelMat,
        { tileU: 64, tileV: 32 }
      );
      addDecorBox(
        bMinX - 6,
        BAY_H * 0.5,
        innerFaceZ + inwardSign * 2,
        12,
        BAY_H,
        4,
        darkSteelMat,
        { tileU: 32, tileV: 128 }
      );
      addDecorBox(
        bMaxX + 6,
        BAY_H * 0.5,
        innerFaceZ + inwardSign * 2,
        12,
        BAY_H,
        4,
        darkSteelMat,
        { tileU: 32, tileV: 128 }
      );

      const exitMesh = new THREE.Mesh(new THREE.BoxGeometry(72, 24, 4), exitSignMat);
      exitMesh.position.set(bx, BAY_H + 26, innerFaceZ + inwardSign * 3.5);
      exitMesh.castShadow = false;
      exitMesh.receiveShadow = false;
      playableStaticGroup.add(exitMesh);

      addDecorBox(
        bx,
        0.35,
        innerFaceZ + inwardSign * 16,
        BAY_HALF_W * 2,
        0.4,
        14,
        hazardMat,
        { tileU: 48, tileV: 48 }
      );

      addSafetyCone(bMaxX + 24, innerFaceZ + inwardSign * 22);
      addConduitPair(bMinX - 36, innerFaceZ + inwardSign * 5, CONCRETE_BAND_H, 'z');

      const bayLightZ = isNorth ? -H - BAY_DEPTH * 0.5 : H + BAY_DEPTH * 0.5;
      addDecorBox(
        bx,
        BAY_H - 6,
        bayLightZ,
        110,
        6,
        14,
        warmEmissiveMat,
        { castShadow: false, receiveShadow: false }
      );
      lampLights.push({ x: bx, y: BAY_H - 18, z: bayLightZ, power: 195000, radius: 22 });

      addDecorBox(
        bx,
        292,
        innerFaceZ + inwardSign * 44,
        280,
        46,
        52,
        hvacMat,
        { tileU: 88, tileV: 48, castShadow: true }
      );
      addIndustrialLamp(bx, 258, innerFaceZ + inwardSign * 78);
    }

    addDecorBox(0, WALL_H + 8, (wMinZ + wMaxZ) * 0.5, (H + WALL_T) * 2, 16, WALL_T + 10, darkSteelMat, {
      tileU: 160,
      tileV: 32,
      castShadow: true,
    });
    for (const px of [-760, -340, 0, 340, 760]) {
      addDecorBox(px, 182, innerFaceZ + inwardSign * 4, 22, 356, 8, darkSteelMat, {
        tileU: 48,
        tileV: 128,
      });
    }
    addDecorBox(0, 304, innerFaceZ + inwardSign * 36, 820, 44, 48, hvacMat, {
      tileU: 96,
      tileV: 48,
      castShadow: true,
    });
    addIndustrialLamp(-220, 272, innerFaceZ + inwardSign * 64);
    addIndustrialLamp(220, 272, innerFaceZ + inwardSign * 64);
  }

  for (const side of ['west', 'east'] as const) {
    const isWest = side === 'west';
    const wMinX = isWest ? -H - WALL_T : H;
    const wMaxX = isWest ? -H : H + WALL_T;
    const innerFaceX = isWest ? -H : H;
    const inwardSign = isWest ? 1 : -1;
    const midX = (wMinX + wMaxX) * 0.5;

    addIndustrialWallSegment(wMinX, wMaxX, 0, WALL_H, -H, H, `wall-${side}`);
    addFloorAoStrip(
      innerFaceX + inwardSign * 18,
      0.45,
      0,
      H * 2,
      36,
      isWest ? Math.PI / 2 : -Math.PI / 2
    );

    addDecorBox(innerFaceX + inwardSign * 2, CONCRETE_BAND_H, 0, 6, 10, H * 2, darkSteelMat, {
      tileU: 160,
      tileV: 32,
    });

    addDecorBox(midX, WALL_H + 8, 0, WALL_T + 10, 16, H * 2, darkSteelMat, {
      tileU: 160,
      tileV: 32,
      castShadow: true,
    });

    addResupplyLocker(innerFaceX + inwardSign * 11, -180, isWest ? Math.PI / 2 : -Math.PI / 2);
    addResupplyLocker(innerFaceX + inwardSign * 11, 180, isWest ? Math.PI / 2 : -Math.PI / 2);
    addConduitPair(innerFaceX + inwardSign * 5, -390, CONCRETE_BAND_H, 'x');
    addConduitPair(innerFaceX + inwardSign * 5, 390, CONCRETE_BAND_H, 'x');

    addDecorBox(innerFaceX + inwardSign * 36, 304, 0, 48, 44, 1320, hvacMat, {
      tileU: 96,
      tileV: 48,
      castShadow: true,
    });
    for (const lz of [-440, 0, 440]) {
      addIndustrialLamp(innerFaceX + inwardSign * 64, 272, lz);
    }

    const gableShape = new THREE.Shape();
    gableShape.moveTo(-420, 0);
    gableShape.lineTo(0, 150);
    gableShape.lineTo(420, 0);
    gableShape.closePath();

    const gableGeo = new THREE.ExtrudeGeometry(gableShape, {
      depth: 26,
      bevelEnabled: false,
    });
    const gableMesh = new THREE.Mesh(gableGeo, redBarnMat);
    gableMesh.rotation.y = Math.PI / 2;
    gableMesh.position.set(midX - 13, WALL_H + 14, 0);
    gableMesh.castShadow = true;
    gableMesh.receiveShadow = true;
    playableStaticGroup.add(gableMesh);

    const eaveLen = Math.hypot(435, 155);
    const eaveAngle = Math.atan2(150, 420);
    addDecorBox(midX, WALL_H + 92, -212, 48, 12, eaveLen, darkSteelMat, {
      rotX: eaveAngle,
      castShadow: true,
    });
    addDecorBox(midX, WALL_H + 92, 212, 48, 12, eaveLen, darkSteelMat, {
      rotX: -eaveAngle,
      castShadow: true,
    });

    for (const pz of [-640, -320, 0, 320, 640]) {
      addDecorBox(innerFaceX + inwardSign * 4, 182, pz, 8, 356, 22, darkSteelMat, {
        tileU: 48,
        tileV: 128,
      });
    }
    for (const wz of [-480, -160, 160, 480]) {
      addDecorBox(innerFaceX + inwardSign * 2, 290, wz, 4, 42, 118, darkSteelMat);
      addDecorBox(innerFaceX + inwardSign * 3, 290, wz, 3, 30, 106, warmEmissiveMat, {
        castShadow: false,
        receiveShadow: false,
      });
    }
  }

  for (const placement of SUPPLY_CRATE_PLACEMENTS) {
    const box = buildSupplyCrateCollider(placement);
    colliders.push(box);
    const cx = (box.minX + box.maxX) * 0.5;
    const cz = (box.minZ + box.maxZ) * 0.5;
    const w = box.maxX - box.minX;
    const d = box.maxZ - box.minZ;
    addFloorAoStrip(cx, 0.45, box.minZ - 6, w + 4, 12, Math.PI);
    addFloorAoStrip(cx, 0.45, box.maxZ + 6, w + 4, 12, 0);
    addFloorAoStrip(box.minX - 6, 0.45, cz, d + 4, 12, -Math.PI / 2);
    addFloorAoStrip(box.maxX + 6, 0.45, cz, d + 4, 12, Math.PI / 2);
  }

  for (const placement of MED_CABINET_PLACEMENTS) {
    const box = buildMedCabinetCollider(placement);
    colliders.push(box);
    const cx = (box.minX + box.maxX) * 0.5;
    const cz = (box.minZ + box.maxZ) * 0.5;
    const w = box.maxX - box.minX;
    const d = box.maxZ - box.minZ;
    addFloorAoStrip(cx, 0.45, box.minZ - 6, w + 4, 12, Math.PI);
    addFloorAoStrip(cx, 0.45, box.maxZ + 6, w + 4, 12, 0);
    addFloorAoStrip(box.minX - 6, 0.45, cz, d + 4, 12, -Math.PI / 2);
    addFloorAoStrip(box.maxX + 6, 0.45, cz, d + 4, 12, Math.PI / 2);
  }

  if (aoGeos.length > 0) {
    const mergedAo = mergeGeometries(aoGeos, false);
    for (const g of aoGeos) g.dispose();
    if (mergedAo) {
      const aoMesh = new THREE.Mesh(mergedAo, contactAoMat);
      aoMesh.renderOrder = 1;
      aoMesh.userData.noBatch = true;
      root.add(aoMesh);
    }
  }

  const mesaMat = new THREE.MeshStandardMaterial({
    name: 'mesa',
    color: 0xb06c47,
    roughness: 0.96,
    metalness: 0.0,
    envMapIntensity: 0.14,
  });
  const farMesaMat = new THREE.MeshStandardMaterial({
    name: 'farMesa',
    color: 0xc68e6b,
    roughness: 0.98,
    metalness: 0.0,
    envMapIntensity: 0.12,
  });
  const siloMat = new THREE.MeshStandardMaterial({
    name: 'silo',
    color: 0x826554,
    roughness: 0.78,
    metalness: 0.16,
    envMapIntensity: 0.25,
  });
  const towerSteelMat = new THREE.MeshStandardMaterial({
    name: 'towerSteel',
    color: 0x5c5752,
    roughness: 0.72,
    metalness: 0.28,
    envMapIntensity: 0.35,
  });

  const mesas: Array<[number, number, number, number, number, boolean]> = [
    [-1650, -1550, 720, 480, 420, false],
    [1550, -1680, 840, 560, 480, true],
    [-1850, 1480, 760, 440, 460, true],
    [1720, 1600, 680, 520, 420, false],
    [0, -2100, 1100, 620, 380, true],
    [0, 2150, 960, 510, 380, true],
    [-2150, 120, 460, 540, 860, false],
    [2150, -180, 440, 580, 920, true],
  ];
  for (const [mx, mz, mw, mh, md, far] of mesas) {
    addDecorBox(mx, mh * 0.5 - 10, mz, mw, mh, md, far ? farMesaMat : mesaMat, {
      castShadow: false,
      receiveShadow: false,
      target: sceneryGroup,
    });
    addDecorBox(mx + 30, mh + mh * 0.14 - 10, mz - 20, mw * 0.68, mh * 0.28, md * 0.68, far ? farMesaMat : mesaMat, {
      castShadow: false,
      receiveShadow: false,
      target: sceneryGroup,
    });
  }

  const siloGeo = new THREE.CylinderGeometry(110, 110, 520, 16);
  for (const [sx, sz] of [
    [-1240, -1180],
    [-1080, -1310],
  ]) {
    const silo = new THREE.Mesh(siloGeo, siloMat);
    silo.position.set(sx, 250, sz);
    sceneryGroup.add(silo);

    const cap = new THREE.Mesh(new THREE.ConeGeometry(114, 70, 16), towerSteelMat);
    cap.position.set(sx, 545, sz);
    sceneryGroup.add(cap);
  }

  for (const [sx, sz, sh] of [
    [1220, -1160, 680],
    [1340, -1240, 590],
  ]) {
    const stack = new THREE.Mesh(new THREE.CylinderGeometry(28, 42, sh, 12), towerSteelMat);
    stack.position.set(sx, sh * 0.5, sz);
    sceneryGroup.add(stack);
  }

  const wtGroup = new THREE.Group();
  wtGroup.position.set(1260, 0, 1180);
  const wtTank = new THREE.Mesh(new THREE.CylinderGeometry(96, 96, 170, 16), woodMat);
  wtTank.position.y = 470;
  const wtRoof = new THREE.Mesh(new THREE.ConeGeometry(106, 65, 16), towerSteelMat);
  wtRoof.position.y = 586;
  wtGroup.add(wtTank, wtRoof);
  for (const lx of [-62, 62]) {
    for (const lz of [-62, 62]) {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(16, 400, 16), towerSteelMat);
      leg.position.set(lx, 195, lz);
      wtGroup.add(leg);
    }
  }
  sceneryGroup.add(wtGroup);

  const medkits: MedkitPad[] = [];

  const medkitSpecs: Array<{ id: string; x: number; z: number }> = [
    { id: 'medkit-east', x: 620, z: 0 },
    { id: 'medkit-west', x: -620, z: 0 },
  ];

  for (const spec of medkitSpecs) {
    const padBase = new THREE.Mesh(
      new THREE.CylinderGeometry(34, 38, 3, 24),
      darkSteelMat
    );
    padBase.position.set(spec.x, 1.5, spec.z);
    padBase.receiveShadow = true;
    root.add(padBase);

    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x4dff88,
      transparent: true,
      opacity: 0.72,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const ringMesh = new THREE.Mesh(new THREE.RingGeometry(24, 32, 32), ringMat);
    ringMesh.userData.dynamic = true;
    ringMesh.rotation.x = -Math.PI / 2;
    ringMesh.position.set(spec.x, 3.35, spec.z);
    root.add(ringMesh);

    const medkitMesh = createMedkitVisual();
    medkitMesh.userData.dynamic = true;
    medkitMesh.position.set(spec.x, 22, spec.z);
    root.add(medkitMesh);

    medkits.push({
      id: spec.id,
      x: spec.x,
      y: 0,
      z: spec.z,
      available: true,
      cooldownRemaining: 0,
      mesh: medkitMesh,
      ringMesh,
    });
  }

  const playerSpawn: SpawnPoint = {
    x: 0,
    y: 32,
    z: 120,
    facingYaw: 0,
  };

  const yawTowardOrigin = (x: number, z: number): number => Math.atan2(x, z);

  const enemySpawns: SpawnPoint[] = [
    { x: -560, y: 0, z: -885, facingYaw: yawTowardOrigin(-560, -885) },
    { x: 560, y: 0, z: -885, facingYaw: yawTowardOrigin(560, -885) },
    { x: -560, y: 0, z: 885, facingYaw: yawTowardOrigin(-560, 885) },
    { x: 560, y: 0, z: 885, facingYaw: yawTowardOrigin(560, 885) },
    { x: -610, y: 0, z: -745, facingYaw: yawTowardOrigin(-610, -745) },
    { x: 610, y: 0, z: -745, facingYaw: yawTowardOrigin(610, -745) },
    { x: -610, y: 0, z: 745, facingYaw: yawTowardOrigin(-610, 745) },
    { x: 610, y: 0, z: 745, facingYaw: yawTowardOrigin(610, 745) },
  ];

  const readyColor = new THREE.Color(0x4dff88);
  const cooldownColor = new THREE.Color(0xe69b3a);

  const update = (dt: number, elapsed: number): void => {
    cpEmblemMat.emissiveIntensity = 0.14 + 0.06 * Math.sin(elapsed * 2.2);

    for (let i = 0; i < medkits.length; i++) {
      const pad = medkits[i];
      const ringMat = pad.ringMesh.material as THREE.MeshBasicMaterial;
      const phase = i * Math.PI * 0.7;

      if (!pad.available) {
        pad.cooldownRemaining -= dt;
        if (pad.cooldownRemaining <= 0) {
          pad.cooldownRemaining = 0;
          pad.available = true;
        }
      }

      if (pad.available) {
        pad.mesh.visible = true;
        pad.mesh.rotation.y = elapsed * 1.85 + phase;
        pad.mesh.position.y = pad.y + 22 + Math.sin(elapsed * 2.8 + phase) * 3.5;

        const pulse = 1 + 0.045 * Math.sin(elapsed * 3.6 + phase);
        pad.ringMesh.scale.set(pulse, pulse, 1);
        ringMat.color.copy(readyColor);
        ringMat.opacity = 0.68 + 0.1 * Math.sin(elapsed * 3.6 + phase);
      } else {
        pad.mesh.visible = false;
        const frac =
          1 - Math.max(0, Math.min(1, pad.cooldownRemaining / TF2.MEDKIT_RESPAWN_SEC));
        const scale = 0.35 + 0.65 * frac;
        pad.ringMesh.scale.set(scale, scale, 1);
        ringMat.color.copy(cooldownColor);
        ringMat.opacity = 0.24 + 0.42 * frac;
      }
    }
  };

  const raycastSet = new Set<THREE.Object3D>(raycastMeshes);
  batchStaticMeshes(playableStaticGroup, raycastSet);
  batchStaticMeshes(rampToeApronGroup, raycastSet);
  batchStaticMeshes(sceneryGroup, raycastSet);
  for (const kit of medkits) {
    batchStaticMeshes(kit.mesh, raycastSet);
  }
  raycastMeshes.length = 0;
  for (const obj of raycastSet) raycastMeshes.push(obj);

  root.userData.playableStaticGroup = playableStaticGroup;
  root.userData.lampLights = lampLights;
  root.userData.sunPos = { x: sunPos.x, y: sunPos.y, z: sunPos.z };

  freezeStaticTransforms(root);
  root.updateMatrixWorld(true);

  if (typeof window !== 'undefined' && typeof fetch !== 'undefined') {
    const texLoader = new THREE.TextureLoader();
    const gltfLoader = createGltfLoader();
    Promise.all([
      gltfLoader.loadAsync('/models/arena_static.glb'),
      texLoader.loadAsync('/models/arena_lightmap.webp'),
      texLoader.loadAsync('/models/arena_ao.webp'),
    ])
      .then(([gltf, lightMapTex, aoMapTex]) => {
        lightMapTex.channel = 1;
        lightMapTex.flipY = false;
        lightMapTex.colorSpace = THREE.SRGBColorSpace;
        lightMapTex.anisotropy = 4;
        lightMapTex.needsUpdate = true;

        aoMapTex.channel = 1;
        aoMapTex.flipY = false;
        aoMapTex.colorSpace = THREE.NoColorSpace;
        aoMapTex.anisotropy = 4;
        aoMapTex.needsUpdate = true;

        const bakedGroup = new THREE.Group();
        bakedGroup.name = 'playable-static-baked';

        gltf.scene.updateMatrixWorld(true);
        const bakedMaterials = new Map<THREE.MeshStandardMaterial, THREE.MeshStandardMaterial>();
        const bakedMeshes: THREE.Mesh[] = [];
        gltf.scene.traverse((obj) => {
          if (obj instanceof THREE.Mesh) bakedMeshes.push(obj);
        });

        for (const srcMesh of bakedMeshes) {
          const matKey = srcMesh.name.replace(/^static-/, '').replace(/\.\d+$/, '');
          const rawMatName =
            !Array.isArray(srcMesh.material) && srcMesh.material?.name
              ? srcMesh.material.name.replace(/\.\d+$/, '')
              : '';
          const baseMat =
            playableMaterialsByName.get(matKey) ??
            playableMaterialsByName.get(rawMatName) ??
            concreteWallMat;
          let bakedMat = bakedMaterials.get(baseMat);
          if (!bakedMat) {
            bakedMat = baseMat.clone();
            if (bakedMat.name !== 'warmEmissive' && bakedMat.name !== 'exitSign') {
              bakedMat.lightMap = lightMapTex;
              bakedMat.lightMapIntensity = 1.95;
              bakedMat.aoMap = aoMapTex;
              bakedMat.aoMapIntensity = 0.85;
            }
            bakedMaterials.set(baseMat, bakedMat);
          }

          const geo = srcMesh.geometry.clone();
          geo.applyMatrix4(srcMesh.matrixWorld);
          const mesh = new THREE.Mesh(geo, bakedMat);
          mesh.name = srcMesh.name;
          mesh.castShadow = matKey !== 'desert' && matKey !== 'concrete' && matKey !== 'concreteRampTop' && matKey !== 'warmEmissive' && matKey !== 'exitSign';
          mesh.receiveShadow = matKey !== 'warmEmissive' && matKey !== 'exitSign';
          mesh.updateMatrix();
          mesh.matrixAutoUpdate = false;
          bakedGroup.add(mesh);
        }

        if (bakedGroup.children.length > 0) {
          root.remove(playableStaticGroup);
          playableStaticGroup.traverse((obj) => {
            if (obj instanceof THREE.Mesh) obj.geometry.dispose();
          });
          batchStaticMeshes(bakedGroup, new Set());
          freezeStaticTransforms(bakedGroup);
          root.add(bakedGroup);
          hemiLight.intensity = 0.28;
          fillLight.intensity = 0.16;
          contactAoMat.opacity = 0.35;
        }
      })
      .catch(() => {})
      .finally(onStaticReady);
  }

  const setShadowQuality = (quality: GraphicsQuality): void => {
    const wantShadows = quality !== 'fast';
    const size = quality === 'high' ? 2048 : 1024;
    const sizeChanged = sunLight.shadow.mapSize.x !== size;
    sunLight.castShadow = wantShadows;
    if (sizeChanged) {
      sunLight.shadow.mapSize.set(size, size);
      if (sunLight.shadow.map) {
        sunLight.shadow.map.dispose();
        sunLight.shadow.map = null;
      }
    }
  };

  const arenaDecals = pbrDecalsEnabled() ? createArenaDecals(root) : null;
  const supplyCrates = createSupplyCrates(root, raycastMeshes);
  const medCabinets = createMedCabinets(root, raycastMeshes);

  return {
    root,
    colliders,
    raycastMeshes,
    playerSpawn,
    enemySpawns,
    medkits,
    update,
    setShadowQuality,
    waitForDecalsReady: () =>
      Promise.all([
        arenaDecals?.waitForReady() ?? Promise.resolve(),
        supplyCrates.waitForReady(),
        medCabinets.waitForReady(),
      ]).then(() => undefined),
    dispose: () => {
      arenaDecals?.dispose();
      supplyCrates.dispose();
      medCabinets.dispose();
    },
  };
}

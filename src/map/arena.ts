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
import { createArenaTextures } from './textures';

/**
 * Create a BoxGeometry whose UVs are scaled in world Hammer Units per face,
 * preventing texture stretching on long walls, ramps, and platforms.
 */
function createWorldMappedBoxGeometry(
  w: number,
  h: number,
  d: number,
  tileU = 128,
  tileV = 128
): THREE.BoxGeometry {
  const geo = new THREE.BoxGeometry(w, h, d);
  const uv = geo.attributes.uv as THREE.BufferAttribute;

  // BoxGeometry face order: +X, -X, +Y, -Y, +Z, -Z (4 verts per face)
  const faceScales: Array<[number, number]> = [
    [d / tileU, h / tileV], // +X
    [d / tileU, h / tileV], // -X
    [w / tileU, d / tileV], // +Y
    [w / tileU, d / tileV], // -Y
    [w / tileU, h / tileV], // +Z
    [w / tileU, h / tileV], // -Z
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

/**
 * Build an exact wedge/prism BufferGeometry matching a RampCollider.
 * All triangle windings are outward CCW so normals and shadows render cleanly.
 */
function createRampGeometry(ramp: RampCollider, tileSize = 128): THREE.BufferGeometry {
  const { minX, maxX, minZ, maxZ, baseY, lowY, highY, uphillDir } = ramp;

  // Top corner heights:
  // A=(minX,minZ), B=(minX,maxZ), C=(maxX,maxZ), D=(maxX,minZ)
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

  // Group 0: Top sloped surface (2 triangles = 6 vertices)
  pushTri(A, B, C, [0, 0], [0, topV], [topU, topV]);
  pushTri(A, C, D, [0, 0], [topU, topV], [topU, 0]);
  const topVertexCount = positions.length / 3;

  // Group 1: Bottom & side faces
  // Bottom (-Y)
  pushTri(A0, D0, C0, [0, 0], [w / tileSize, 0], [w / tileSize, d / tileSize]);
  pushTri(A0, C0, B0, [0, 0], [w / tileSize, d / tileSize], [0, d / tileSize]);

  // Side -X (x = minX)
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

  // Side +X (x = maxX)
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

  // Side -Z (z = minZ)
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

  // Side +Z (z = maxZ)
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

/**
 * Extracts a draw-group [start, start+count) of a geometry into its own standalone geometry
 * (shares nothing with the source, safe to transform).
 */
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

/**
 * STATIC BATCHING: merges every static opaque mesh under `container` into one mesh per
 * (material, castShadow, receiveShadow). Collapses ~200 arena draw calls into a handful.
 * Subtrees flagged `userData.dynamic` are skipped. Returns the newly created merged meshes.
 */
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
      // Uniform attribute layout so mergeGeometries never fails
      for (const name of Object.keys(piece.g.attributes)) {
        if (name !== 'position' && name !== 'normal' && name !== 'uv') piece.g.deleteAttribute(name);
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
    mesh.name = 'static-batch';
    container.add(mesh);
    merged.push(mesh);
    if (bucket.raycast) raycastSet.add(mesh);
  }

  // Remove originals only if their replacements were created
  for (const mesh of consumed) {
    mesh.parent?.remove(mesh);
    mesh.geometry.dispose();
    raycastSet.delete(mesh);
  }
  return merged;
}

/** Freeze world transforms of static objects (skips `userData.dynamic` subtrees' roots). */
function freezeStaticTransforms(obj: THREE.Object3D): void {
  if (obj.userData.dynamic) {
    // Keep the animated root itself dynamic; its static children can still be frozen.
    for (const child of obj.children) freezeStaticTransforms(child);
    return;
  }
  obj.updateMatrix();
  obj.matrixAutoUpdate = false;
  for (const child of obj.children) freezeStaticTransforms(child);
}

/**
 * Create a warm TF2 Badlands/Dustbowl gradient sky dome with soft golden sun glow.
 */function createSkyDome(sunDir: THREE.Vector3): THREE.Mesh {
  const skyGeo = new THREE.SphereGeometry(3600, 32, 20);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uSunDir: { value: sunDir.clone().normalize() },
      uZenithColor: { value: new THREE.Color('#6b95b8') },
      uMidSkyColor: { value: new THREE.Color('#b6cad4') },
      uHorizonColor: { value: new THREE.Color('#ebd0aa') },
      uGroundColor: { value: new THREE.Color('#bd9066') },
      uSunColor: { value: new THREE.Color('#fff2cc') },
    },
    vertexShader: `
      varying vec3 vWorldDir;
      void main() {
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldDir = normalize(position);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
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
        col += uSunColor * pow(sunAmt, 24.0) * 0.32;
        col += uSunColor * smoothstep(0.9965, 0.9992, sunAmt) * 0.85;

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });

  const dome = new THREE.Mesh(skyGeo, skyMat);
  dome.name = 'sky-dome';
  dome.renderOrder = -10;
  dome.castShadow = false;
  dome.receiveShadow = false;
  dome.userData.noBatch = true;
  return dome;
}

/**
 * Create an animated TF2 medium medkit visual (white box + red cross on all faces).
 */
function createMedkitVisual(): THREE.Group {
  const group = new THREE.Group();

  const whiteMat = new THREE.MeshStandardMaterial({
    color: 0xf4f1ea,
    roughness: 0.35,
    metalness: 0.08,
  });
  const trimMat = new THREE.MeshStandardMaterial({
    color: 0x3b3835,
    roughness: 0.55,
    metalness: 0.35,
  });
  const redCrossMat = new THREE.MeshStandardMaterial({
    color: 0xd92626,
    emissive: 0x450909,
    emissiveIntensity: 0.35,
    roughness: 0.32,
    metalness: 0.05,
  });

  // Main white box (30 x 20 x 20 HU)
  const body = new THREE.Mesh(new THREE.BoxGeometry(30, 20, 20), whiteMat);
  body.castShadow = true;
  group.add(body);

  // Mid metal seam band
  const seam = new THREE.Mesh(new THREE.BoxGeometry(30.6, 2.2, 20.6), trimMat);
  group.add(seam);

  // Top carry handle
  const handleBar = new THREE.Mesh(new THREE.BoxGeometry(12, 2.4, 3), trimMat);
  handleBar.position.set(0, 12.6, 0);
  group.add(handleBar);

  for (const sx of [-5, 5]) {
    const post = new THREE.Mesh(new THREE.BoxGeometry(2.2, 3.2, 3), trimMat);
    post.position.set(sx, 11.1, 0);
    group.add(post);
  }

  // Front & back (+Z, -Z) red crosses
  for (const sz of [10.3, -10.3]) {
    const vBar = new THREE.Mesh(new THREE.BoxGeometry(4.2, 12.6, 0.8), redCrossMat);
    vBar.position.set(0, 0, sz);
    const hBar = new THREE.Mesh(new THREE.BoxGeometry(12.6, 4.2, 0.8), redCrossMat);
    hBar.position.set(0, 0, sz);
    group.add(vBar, hBar);
  }

  // Side (+X, -X) red crosses
  for (const sx of [15.3, -15.3]) {
    const vBar = new THREE.Mesh(new THREE.BoxGeometry(0.8, 11.4, 3.8), redCrossMat);
    vBar.position.set(sx, 0, 0);
    const hBar = new THREE.Mesh(new THREE.BoxGeometry(0.8, 3.8, 11.4), redCrossMat);
    hBar.position.set(sx, 0, 0);
    group.add(vBar, hBar);
  }

  return group;
}

/**
 * Build the complete playable TF2-inspired 1680 x 1680 HU arena map with exact
 * AABB & Ramp colliders, procedural TF2 textures, warm sunlight, and animated medkits.
 */
export function buildArenaMap(): ArenaMap {
  const root = new THREE.Group();
  root.name = 'tf2-arena-root';

  const colliders: MapCollider[] = [];
  const raycastMeshes: THREE.Object3D[] = [];

  const textures = createArenaTextures();

  // === Shared Materials ===
  const desertMat = new THREE.MeshStandardMaterial({
    map: textures.desertGround,
    roughness: 0.93,
    metalness: 0.02,
  });

  const concreteMat = new THREE.MeshStandardMaterial({
    map: textures.concrete,
    roughness: 0.85,
    metalness: 0.04,
  });

  const concreteRampTopMat = new THREE.MeshStandardMaterial({
    map: textures.concrete,
    color: 0xeae5dc,
    roughness: 0.8,
    metalness: 0.05,
  });

  const redBarnMat = new THREE.MeshStandardMaterial({
    map: textures.redBarnMetal,
    roughness: 0.68,
    metalness: 0.16,
  });

  const woodMat = new THREE.MeshStandardMaterial({
    map: textures.woodPlanks,
    roughness: 0.86,
    metalness: 0.03,
  });

  const hazardMat = new THREE.MeshStandardMaterial({
    map: textures.hazardStripes,
    roughness: 0.72,
    metalness: 0.08,
  });

  const containerMustardMat = new THREE.MeshStandardMaterial({
    map: textures.containerMustard,
    roughness: 0.62,
    metalness: 0.22,
  });

  const containerSlateMat = new THREE.MeshStandardMaterial({
    map: textures.containerSlate,
    roughness: 0.64,
    metalness: 0.22,
  });

  const darkSteelMat = new THREE.MeshStandardMaterial({
    map: textures.darkSteel,
    roughness: 0.56,
    metalness: 0.38,
  });

  const spawnInteriorMat = new THREE.MeshStandardMaterial({
    color: 0x3b3530,
    roughness: 0.88,
    metalness: 0.08,
  });

  const warmEmissiveMat = new THREE.MeshStandardMaterial({
    color: 0xffe2a8,
    emissive: 0xffb347,
    emissiveIntensity: 1.35,
    roughness: 0.3,
  });

  // === Helper: Solid Colliding Box ===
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

    root.add(mesh);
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

  // === Helper: Solid Colliding Ramp ===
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
    const mesh = new THREE.Mesh(geo, [concreteRampTopMat, darkSteelMat]);
    mesh.castShadow = false; // low ramps: shadow cost >> visual gain
    mesh.receiveShadow = true;
    if (tag) mesh.name = tag;

    root.add(mesh);
    raycastMeshes.push(mesh);
    colliders.push(ramp);
    return mesh;
  };

  // === Helper: Purely Visual Decorative Box (non-colliding, high or flush trim) ===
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
    root.add(mesh);
    return mesh;
  };

  // =========================================================================
  // 1. LIGHTING & SKY DOME (Warm Golden-Hour Key + Cool Sky Fill)
  // =========================================================================
  const sunPos = new THREE.Vector3(560, 820, 390);
  const sunLight = new THREE.DirectionalLight(0xfff1d4, 2.25);
  sunLight.position.copy(sunPos);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(1024, 1024); // 'balanced' default; setShadowQuality() adjusts live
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

  // Cool sky top fill / warm ochre ground bounce — iconic TF2 lighting separation
  const hemiLight = new THREE.HemisphereLight(0xb8d7f5, 0xa8764c, 0.95);
  root.add(hemiLight);

  // Soft opposite rim fill so shaded faces never go pitch black
  const fillLight = new THREE.DirectionalLight(0xffdfb8, 0.35);
  fillLight.position.set(-520, 420, -480);
  root.add(fillLight);

  root.add(createSkyDome(sunPos));

  // =========================================================================
  // 2. SOLID GROUND FLOOR & EXTERIOR DESERT APRON
  // =========================================================================
  // Exact floor collider covering arena + all 4 recessed spawn bays
  addSolidBox(-984, 984, -64, 0, -984, 984, desertMat, {
    tag: 'arena-ground',
    tileU: 240,
    tileV: 240,
    castShadow: false,
    receiveShadow: true,
  });

  // Subtle decorative concrete mid courtyard pad flush on ground (visual contrast)
  const midCourtyard = new THREE.Mesh(
    createWorldMappedBoxGeometry(740, 0.6, 740, 148, 148),
    concreteMat
  );
  midCourtyard.position.set(0, 0.15, 0);
  midCourtyard.receiveShadow = true;
  root.add(midCourtyard);

  // Subtle concrete lane runners leading East/West to Medkits & North/South to Battlements
  for (const [x, z, w, d] of [
    [0, -400, 160, 220],
    [0, 400, 160, 220],
    [-490, 0, 280, 140],
    [490, 0, 280, 140],
  ] as Array<[number, number, number, number]>) {
    const runner = new THREE.Mesh(createWorldMappedBoxGeometry(w, 0.6, d, 128, 128), concreteMat);
    runner.position.set(x, 0.12, z);
    runner.receiveShadow = true;
    root.add(runner);
  }

  // Outer desert skirt extending toward horizon silhouettes
  const outerDesert = new THREE.Mesh(
    createWorldMappedBoxGeometry(5200, 8, 5200, 320, 320),
    desertMat
  );
  outerDesert.position.set(0, -10, 0);
  outerDesert.receiveShadow = false;
  outerDesert.castShadow = false;
  root.add(outerDesert);

  // =========================================================================
  // 3. CENTRAL CAPTURE POINT PLATFORM (360 x 360 HU, y = 32 HU) + 4 RAMPS
  // =========================================================================
  addSolidBox(-180, 180, 0, 32, -180, 180, [
    darkSteelMat,
    darkSteelMat,
    concreteMat,
    concreteMat,
    darkSteelMat,
    darkSteelMat,
  ], {
    tag: 'cp-platform',
    tileU: 120,
    tileV: 120,
  });

  // Thin hazard corner trim strips flush along the top outer edges of the platform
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

  // Glowing Capture Point Emblem Disc resting cleanly on top of central platform
  const cpEmblemMat = new THREE.MeshStandardMaterial({
    map: textures.capturePointEmblem,
    emissive: new THREE.Color('#ff8c38'),
    emissiveMap: textures.capturePointEmblem,
    emissiveIntensity: 0.45,
    transparent: true,
    roughness: 0.42,
    metalness: 0.25,
    depthWrite: false,
  });
  const cpDisc = new THREE.Mesh(new THREE.CircleGeometry(108, 48), cpEmblemMat);
  cpDisc.castShadow = false;
  cpDisc.rotation.x = -Math.PI / 2;
  cpDisc.position.set(0, 32.35, 0);
  cpDisc.receiveShadow = true;
  root.add(cpDisc);

  // 4 Smooth Wide Walkable Ramps (120 HU wide x 128 HU long, lowY=0 -> highY=32)
  addSolidRamp(-60, 60, -308, -180, 0, 0, 32, '+z', 'cp-ramp-north');
  addSolidRamp(-60, 60, 180, 308, 0, 0, 32, '-z', 'cp-ramp-south');
  addSolidRamp(180, 308, -60, 60, 0, 0, 32, '-x', 'cp-ramp-east');
  addSolidRamp(-308, -180, -60, 60, 0, 0, 32, '+x', 'cp-ramp-west');

  // =========================================================================
  // 4. TWO ELEVATED FLANK BATTLEMENTS (North z=-580 & South z=+580, y=112 HU)
  // =========================================================================
  const buildBattlement = (side: 'north' | 'south') => {
    const sign = side === 'north' ? -1 : 1;
    const minZ = side === 'north' ? -660 : 500;
    const maxZ = side === 'north' ? -500 : 660;
    const frontFaceZ = side === 'north' ? -500 : 500;

    // Solid elevated concrete & RED-panel bunker deck (420 x 160 HU, y = 0..112)
    addSolidBox(-210, 210, 0, 112, minZ, maxZ, [
      redBarnMat,
      redBarnMat,
      concreteMat,
      concreteMat,
      redBarnMat,
      redBarnMat,
    ], {
      tag: `battlement-${side}`,
      tileU: 128,
      tileV: 112,
    });

    // Subtle steel deck fascia lip flush along top edge (visual polish)
    addDecorBox(0, 108, frontFaceZ + (side === 'north' ? 0.6 : -0.6), 420, 8, 1.5, darkSteelMat, {
      tileU: 128,
      tileV: 32,
    });

    // Two wide smooth walkable ramps (120 HU wide x 240 HU long, lowY=0 -> highY=112)
    const rampMinZ = side === 'north' ? -640 : 520;
    const rampMaxZ = side === 'north' ? -520 : 640;
    addSolidRamp(-450, -210, rampMinZ, rampMaxZ, 0, 0, 112, '+x', `battlement-${side}-ramp-west`);
    addSolidRamp(210, 450, rampMinZ, rampMaxZ, 0, 0, 112, '-x', `battlement-${side}-ramp-east`);

    // Waist-high partial parapet cover (42 HU tall, y = 112..154) with 140 HU open mid sightline
    const parapetMinZ = side === 'north' ? -516 : 500;
    const parapetMaxZ = side === 'north' ? -500 : 516;
    addSolidBox(-210, -70, 112, 154, parapetMinZ, parapetMaxZ, [
      darkSteelMat,
      darkSteelMat,
      concreteMat,
      concreteMat,
      concreteMat,
      concreteMat,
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
      concreteMat,
      concreteMat,
    ], {
      tag: `battlement-${side}-parapet-east`,
      tileU: 96,
      tileV: 96,
    });

    // Subtle hazard strip along the top edge of the open central firing embrasure
    addDecorBox(0, 112.15, frontFaceZ - sign * 8, 136, 0.35, 12, hazardMat, {
      tileU: 48,
      tileV: 48,
    });
  };

  buildBattlement('north');
  buildBattlement('south');

  // =========================================================================
  // 5. FOUR MID-RING TACTICAL COVER PROPS (±370, ±250 HU)
  //    Mustard & Warm Slate Shipping Containers + Weathered Wooden Crates
  // =========================================================================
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
    // Shipping container (150 x 104 x 88 HU) centered at (sx*370, 52, sz*250)
    const cMinX = cfg.sx < 0 ? -445 : 295;
    const cMaxX = cfg.sx < 0 ? -295 : 445;
    const cMinZ = cfg.sz < 0 ? -294 : 206;
    const cMaxZ = cfg.sz < 0 ? -206 : 294;

    addSolidBox(cMinX, cMaxX, 0, 104, cMinZ, cMaxZ, cfg.mat, {
      tag: `cover-container-${cfg.id}`,
      tileU: 150,
      tileV: 104,
    });

    // Companion weathered wood crate tucked on outer flank (56 x 56 x 56 HU)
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

  // =========================================================================
  // 6. PERIMETER WALLS (height = 360 HU at ±840 HU) & 4 RECESSED SPAWN BAYS
  // =========================================================================
  const H = TF2.ARENA_HALF_SIZE; // 840
  const WALL_H = 360;
  const WALL_T = 32;
  const PLINTH_H = 88;
  const BAY_HALF_W = 100; // 200 HU wide open doorway
  const BAY_CENTERS_X = [-560, 560];
  const BAY_H = 192;
  const BAY_DEPTH = 120; // Recessed from ±840 to ±960

  // Helper to build a two-tone TF2 barn wall segment (concrete plinth + RED corrugated steel)
  // while emitting ONE clean unified AABBCollider for rock-solid collision!
  const addBarnWallSegment = (
    minX: number,
    maxX: number,
    minY: number,
    maxY: number,
    minZ: number,
    maxZ: number,
    tag: string
  ) => {
    // Emit single exact collider for the full segment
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

    if (minY < PLINTH_H && maxY > PLINTH_H) {
      // Lower concrete plinth
      const lowerH = PLINTH_H - minY;
      const lowerMesh = new THREE.Mesh(
        createWorldMappedBoxGeometry(w, lowerH, d, 160, 128),
        concreteMat
      );
      lowerMesh.position.set(cx, minY + lowerH * 0.5, cz);
      lowerMesh.castShadow = true;
      lowerMesh.receiveShadow = true;
      root.add(lowerMesh);
      raycastMeshes.push(lowerMesh);

      // Upper RED corrugated barn steel
      const upperH = maxY - PLINTH_H;
      const upperMesh = new THREE.Mesh(
        createWorldMappedBoxGeometry(w, upperH, d, 160, 160),
        redBarnMat
      );
      upperMesh.position.set(cx, PLINTH_H + upperH * 0.5, cz);
      upperMesh.castShadow = true;
      upperMesh.receiveShadow = true;
      root.add(upperMesh);
      raycastMeshes.push(upperMesh);
    } else {
      const h = maxY - minY;
      const mesh = new THREE.Mesh(
        createWorldMappedBoxGeometry(w, h, d, 160, 160),
        minY >= PLINTH_H ? redBarnMat : concreteMat
      );
      mesh.position.set(cx, minY + h * 0.5, cz);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      root.add(mesh);
      raycastMeshes.push(mesh);
    }
  };

  // Build North (-Z) and South (+Z) walls with 2 recessed open-front Spawn Bays each
  for (const side of ['north', 'south'] as const) {
    const isNorth = side === 'north';
    const wMinZ = isNorth ? -H - WALL_T : H;
    const wMaxZ = isNorth ? -H : H + WALL_T;
    const innerFaceZ = isNorth ? -H : H;
    const inwardSign = isNorth ? 1 : -1;

    // 3 full-height wall sections around the two 200-HU bay openings at x = -560 & +560
    addBarnWallSegment(-H - WALL_T, -660, 0, WALL_H, wMinZ, wMaxZ, `wall-${side}-west`);
    addBarnWallSegment(-460, 460, 0, WALL_H, wMinZ, wMaxZ, `wall-${side}-mid`);
    addBarnWallSegment(660, H + WALL_T, 0, WALL_H, wMinZ, wMaxZ, `wall-${side}-east`);

    // Headers above the 2 bay openings + airtight recessed bay enclosures
    for (const bx of BAY_CENTERS_X) {
      const bayTag = `${side}-${bx < 0 ? 'west' : 'east'}`;
      const bMinX = bx - BAY_HALF_W;
      const bMaxX = bx + BAY_HALF_W;

      // Upper wall header above bay doorway
      addBarnWallSegment(bMinX, bMaxX, BAY_H, WALL_H, wMinZ, wMaxZ, `wall-${bayTag}-header`);

      // Recessed bay interior boundaries
      const bayDeepZ = isNorth ? -H - BAY_DEPTH : H + BAY_DEPTH;
      const sideMinZ = isNorth ? bayDeepZ : H + WALL_T;
      const sideMaxZ = isNorth ? -H - WALL_T : bayDeepZ;

      // Left & right bay walls
      addSolidBox(bMinX - 24, bMinX, 0, BAY_H + 24, sideMinZ, sideMaxZ, spawnInteriorMat, {
        tag: `bay-${bayTag}-left`,
      });
      addSolidBox(bMaxX, bMaxX + 24, 0, BAY_H + 24, sideMinZ, sideMaxZ, spawnInteriorMat, {
        tag: `bay-${bayTag}-right`,
      });

      // Back wall of recessed bay
      const backMinZ = isNorth ? bayDeepZ - 24 : bayDeepZ;
      const backMaxZ = isNorth ? bayDeepZ : bayDeepZ + 24;
      addSolidBox(bMinX - 24, bMaxX + 24, 0, BAY_H + 24, backMinZ, backMaxZ, spawnInteriorMat, {
        tag: `bay-${bayTag}-back`,
      });

      // Bay ceiling slab
      const roofMinZ = isNorth ? bayDeepZ - 24 : H;
      const roofMaxZ = isNorth ? -H : bayDeepZ + 24;
      addSolidBox(bMinX - 24, bMaxX + 24, BAY_H, BAY_H + 24, roofMinZ, roofMaxZ, darkSteelMat, {
        tag: `bay-${bayTag}-ceiling`,
      });

      // Bold TF2 hazard-striped doorway header & side framing (flush visual accent)
      addDecorBox(
        bx,
        BAY_H + 10,
        innerFaceZ + inwardSign * 1.2,
        BAY_HALF_W * 2 + 28,
        20,
        2.5,
        hazardMat,
        { tileU: 64, tileV: 64 }
      );
      addDecorBox(
        bMinX - 8,
        BAY_H * 0.5,
        innerFaceZ + inwardSign * 1.2,
        16,
        BAY_H,
        2.5,
        hazardMat,
        { tileU: 64, tileV: 64 }
      );
      addDecorBox(
        bMaxX + 8,
        BAY_H * 0.5,
        innerFaceZ + inwardSign * 1.2,
        16,
        BAY_H,
        2.5,
        hazardMat,
        { tileU: 64, tileV: 64 }
      );

      // Warm overhead industrial light bar inside bay so emerging BLU enemies are clearly lit
      addDecorBox(
        bx,
        BAY_H - 6,
        isNorth ? -H - BAY_DEPTH * 0.5 : H + BAY_DEPTH * 0.5,
        110,
        6,
        14,
        warmEmissiveMat,
        { castShadow: false, receiveShadow: false }
      );
    }

    // Top steel wall coping & high structural steel beams (above y = 240, non-obstructive)
    addDecorBox(0, WALL_H + 8, (wMinZ + wMaxZ) * 0.5, (H + WALL_T) * 2, 16, WALL_T + 10, darkSteelMat, {
      tileU: 160,
      tileV: 32,
      castShadow: true,
    });
    for (const px of [-760, -340, 0, 340, 760]) {
      addDecorBox(px, 260, innerFaceZ + inwardSign * 3, 22, 200, 6, darkSteelMat, {
        tileU: 48,
        tileV: 128,
      });
    }
  }

  // Build West (-X) and East (+X) solid RED industrial barn walls
  for (const side of ['west', 'east'] as const) {
    const isWest = side === 'west';
    const wMinX = isWest ? -H - WALL_T : H;
    const wMaxX = isWest ? -H : H + WALL_T;
    const innerFaceX = isWest ? -H : H;
    const inwardSign = isWest ? 1 : -1;
    const midX = (wMinX + wMaxX) * 0.5;

    addBarnWallSegment(wMinX, wMaxX, 0, WALL_H, -H, H, `wall-${side}`);

    // Top steel roof beam coping
    addDecorBox(midX, WALL_H + 8, 0, WALL_T + 10, 16, H * 2, darkSteelMat, {
      tileU: 160,
      tileV: 32,
      castShadow: true,
    });

    // Classic TF2 RED barn pitched gable silhouettes rising above East & West perimeter walls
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
    root.add(gableMesh);

    // Pitched dark-steel roof eaves framing each gable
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

    // High steel support ribs & clerestory glowing factory windows (above y = 235)
    for (const pz of [-640, -320, 0, 320, 640]) {
      addDecorBox(innerFaceX + inwardSign * 3, 260, pz, 6, 200, 22, darkSteelMat, {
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

  // =========================================================================
  // 7. DISTANT BADLANDS / FOUNDRY HORIZON SILHOUETTES (Outside Perimeter)
  // =========================================================================
  const mesaMat = new THREE.MeshStandardMaterial({
    color: 0xa46b47,
    roughness: 0.96,
    metalness: 0.0,
  });
  const farMesaMat = new THREE.MeshStandardMaterial({
    color: 0xb68a68,
    roughness: 0.98,
    metalness: 0.0,
  });
  const siloMat = new THREE.MeshStandardMaterial({
    color: 0x7c4134,
    roughness: 0.78,
    metalness: 0.12,
  });
  const towerSteelMat = new THREE.MeshStandardMaterial({
    color: 0x5c554f,
    roughness: 0.75,
    metalness: 0.2,
  });

  // Distant flat-top Badlands red-rock mesas & cliffs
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
    });
    // Stepped upper plateau cap
    addDecorBox(mx + 30, mh + mh * 0.14 - 10, mz - 20, mw * 0.68, mh * 0.28, md * 0.68, far ? farMesaMat : mesaMat, {
      castShadow: false,
      receiveShadow: false,
    });
  }

  // Classic TF2 Foundry/Badlands industrial horizon silhouettes (silos, water tower, smokestacks)
  const siloGeo = new THREE.CylinderGeometry(110, 110, 520, 16);
  for (const [sx, sz] of [
    [-1240, -1180],
    [-1080, -1310],
  ]) {
    const silo = new THREE.Mesh(siloGeo, siloMat);
    silo.position.set(sx, 250, sz);
    root.add(silo);

    const cap = new THREE.Mesh(new THREE.ConeGeometry(114, 70, 16), towerSteelMat);
    cap.position.set(sx, 545, sz);
    root.add(cap);
  }

  // Industrial smokestacks in the NE distance
  for (const [sx, sz, sh] of [
    [1220, -1160, 680],
    [1340, -1240, 590],
  ]) {
    const stack = new THREE.Mesh(new THREE.CylinderGeometry(28, 42, sh, 12), towerSteelMat);
    stack.position.set(sx, sh * 0.5, sz);
    root.add(stack);
  }

  // Iconic wooden/steel water tower in the SE distance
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
  root.add(wtGroup);

  // =========================================================================
  // 8. TWO ANIMATED TF2 MEDKIT PICKUPS (East x=+620, West x=-620, z=0)
  // =========================================================================
  const medkits: MedkitPad[] = [];

  const medkitSpecs: Array<{ id: string; x: number; z: number }> = [
    { id: 'medkit-east', x: 620, z: 0 },
    { id: 'medkit-west', x: -620, z: 0 },
  ];

  for (const spec of medkitSpecs) {
    // Low circular metal pickup pad (purely visual, flush on floor)
    const padBase = new THREE.Mesh(
      new THREE.CylinderGeometry(34, 38, 3, 24),
      darkSteelMat
    );
    padBase.position.set(spec.x, 1.5, spec.z);
    padBase.receiveShadow = true;
    root.add(padBase);

    // Glowing floor cooldown ring
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x4dff88,
      transparent: true,
      opacity: 0.78,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const ringMesh = new THREE.Mesh(new THREE.RingGeometry(24, 32, 32), ringMat);
    ringMesh.userData.dynamic = true;
    ringMesh.rotation.x = -Math.PI / 2;
    ringMesh.position.set(spec.x, 3.35, spec.z);
    root.add(ringMesh);

    // Spinning white medkit box with bright red cross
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

  // =========================================================================
  // 9. PLAYER SPAWN & 8 WELL-SPACED ENEMY SPAWNS
  // =========================================================================
  const playerSpawn: SpawnPoint = {
    x: 0,
    y: 32,
    z: 120,
    facingYaw: 0, // Looking North (-Z) across Capture Point & mid lane
  };

  // Helper: yaw in Three.js convention (0 = -Z) looking from (x, z) toward (0, 0)
  const yawTowardOrigin = (x: number, z: number): number => Math.atan2(x, z);

  const enemySpawns: SpawnPoint[] = [
    // Inside the 4 recessed Spawn Bays (natural emergence into the arena)
    { x: -560, y: 0, z: -885, facingYaw: yawTowardOrigin(-560, -885) }, // NW bay interior
    { x: 560, y: 0, z: -885, facingYaw: yawTowardOrigin(560, -885) }, // NE bay interior
    { x: -560, y: 0, z: 885, facingYaw: yawTowardOrigin(-560, 885) }, // SW bay interior
    { x: 560, y: 0, z: 885, facingYaw: yawTowardOrigin(560, 885) }, // SE bay interior
    // Just outside the 4 Spawn Bay exits (spaced well apart from interior spawns & walls)
    { x: -610, y: 0, z: -745, facingYaw: yawTowardOrigin(-610, -745) }, // NW bay apron
    { x: 610, y: 0, z: -745, facingYaw: yawTowardOrigin(610, -745) }, // NE bay apron
    { x: -610, y: 0, z: 745, facingYaw: yawTowardOrigin(-610, 745) }, // SW bay apron
    { x: 610, y: 0, z: 745, facingYaw: yawTowardOrigin(610, 745) }, // SE bay apron
  ];

  // =========================================================================
  // 10. ANIMATION UPDATE (Medkits spin/bob/cooldown ring + Capture Point pulse)
  // =========================================================================
  const readyColor = new THREE.Color(0x4dff88);
  const cooldownColor = new THREE.Color(0xe69b3a);

  const update = (dt: number, elapsed: number): void => {
    // Gentle warm glow pulse on central Capture Point emblem
    cpEmblemMat.emissiveIntensity = 0.42 + 0.14 * Math.sin(elapsed * 2.2);

    for (let i = 0; i < medkits.length; i++) {
      const pad = medkits[i];
      const ringMat = pad.ringMesh.material as THREE.MeshBasicMaterial;
      const phase = i * Math.PI * 0.7;

      if (!pad.available) {
        // Respawn countdown (medkits come back after TF2.MEDKIT_RESPAWN_SEC)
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
        ringMat.opacity = 0.74 + 0.12 * Math.sin(elapsed * 3.6 + phase);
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

  // =========================================================================
  // 11. STATIC BATCHING + TRANSFORM FREEZING + SHADOW QUALITY
  // =========================================================================
  const raycastSet = new Set<THREE.Object3D>(raycastMeshes);
  batchStaticMeshes(root, raycastSet);
  for (const kit of medkits) {
    batchStaticMeshes(kit.mesh, raycastSet);
  }
  raycastMeshes.length = 0;
  for (const obj of raycastSet) raycastMeshes.push(obj);

  // Everything except the spinning/bobbing medkits + pulsing cooldown rings never moves again
  freezeStaticTransforms(root);
  root.updateMatrixWorld(true);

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

  return {
    root,
    colliders,
    raycastMeshes,
    playerSpawn,
    enemySpawns,
    medkits,
    update,
    setShadowQuality,
  };
}
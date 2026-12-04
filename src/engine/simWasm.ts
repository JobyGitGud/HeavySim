import type { AABBCollider, MapCollider, RampCollider } from '../types';

export interface SimRayHit {
  dist: number;
  nx: number;
  ny: number;
  nz: number;
}

export interface SimEnemyRayHit {
  index: number;
  dist: number;
}

interface SimWasmExports {
  memory: WebAssembly.Memory;
  box_buf_ptr(): number;
  ramp_buf_ptr(): number;
  enemy_cyl_buf_ptr(): number;
  enemy_step_buf_ptr(): number;
  ray_out_ptr(): number;
  set_box_count(count: number): void;
  finalize_ramps(count: number): void;
  raycast_world(
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    maxDist: number,
    includeFloor: number
  ): number;
  raycast_enemies(
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    maxDist: number,
    enemyCount: number
  ): number;
  step_enemies_batch(
    count: number,
    dt: number,
    arenaHalfSize: number,
    stepHeight: number,
    gravity: number
  ): void;
}

const MAX_BOXES = 256;
const BOX_STRIDE = 6;
const MAX_RAMPS = 64;
const RAMP_STRIDE = 12;
const MAX_ENEMIES = 64;
export const ENEMY_CYL_STRIDE = 5;
export const ENEMY_STEP_STRIDE = 10;

let wasmExports: SimWasmExports | null = null;
let cachedBuffer: ArrayBuffer | null = null;
let boxView: Float32Array | null = null;
let rampView: Float32Array | null = null;
let enemyCylView: Float32Array | null = null;
let enemyStepView: Float32Array | null = null;
let rayOutView: Float32Array | null = null;

let activeColliders: MapCollider[] = [];
let collidersUploaded = false;
let initPromise: Promise<boolean> | null = null;

const sharedEnemyHit: SimEnemyRayHit = { index: -1, dist: 0 };

function refreshViews(): void {
  if (!wasmExports) return;
  const buf = wasmExports.memory.buffer;
  if (cachedBuffer === buf && boxView && rampView && enemyCylView && enemyStepView && rayOutView) {
    return;
  }
  cachedBuffer = buf;
  boxView = new Float32Array(buf, wasmExports.box_buf_ptr(), MAX_BOXES * BOX_STRIDE);
  rampView = new Float32Array(buf, wasmExports.ramp_buf_ptr(), MAX_RAMPS * RAMP_STRIDE);
  enemyCylView = new Float32Array(buf, wasmExports.enemy_cyl_buf_ptr(), MAX_ENEMIES * ENEMY_CYL_STRIDE);
  enemyStepView = new Float32Array(buf, wasmExports.enemy_step_buf_ptr(), MAX_ENEMIES * ENEMY_STEP_STRIDE);
  rayOutView = new Float32Array(buf, wasmExports.ray_out_ptr(), 4);
}

function uploadCollidersToWasm(colliders: MapCollider[]): void {
  if (!wasmExports) return;
  refreshViews();
  if (!boxView || !rampView) return;

  let bCount = 0;
  let rCount = 0;
  for (let i = 0; i < colliders.length; i++) {
    const col = colliders[i];
    if (col.kind === 'box') {
      if (bCount >= MAX_BOXES) continue;
      const o = bCount * BOX_STRIDE;
      boxView[o] = col.minX;
      boxView[o + 1] = col.maxX;
      boxView[o + 2] = col.minY;
      boxView[o + 3] = col.maxY;
      boxView[o + 4] = col.minZ;
      boxView[o + 5] = col.maxZ;
      bCount++;
    } else {
      if (rCount >= MAX_RAMPS) continue;
      const o = rCount * RAMP_STRIDE;
      rampView[o] = col.minX;
      rampView[o + 1] = col.maxX;
      rampView[o + 2] = col.minZ;
      rampView[o + 3] = col.maxZ;
      rampView[o + 4] = col.baseY;
      rampView[o + 5] = col.lowY;
      rampView[o + 6] = col.highY;
      rampView[o + 7] =
        col.uphillDir === '+x'
          ? 0
          : col.uphillDir === '-x'
            ? 1
            : col.uphillDir === '+z'
              ? 2
              : 3;
      rCount++;
    }
  }
  wasmExports.set_box_count(bCount);
  wasmExports.finalize_ramps(rCount);
  collidersUploaded = true;
}

export function initSimWasmFromBytes(bytes: BufferSource): Promise<boolean> {
  return WebAssembly.instantiate(bytes, {}).then((result) => {
    const instance = 'instance' in result ? result.instance : result;
    wasmExports = instance.exports as unknown as SimWasmExports;
    refreshViews();
    if (activeColliders.length > 0) {
      uploadCollidersToWasm(activeColliders);
    }
    return true;
  });
}

export function initSimWasm(url = '/wasm/heavysim_sim.wasm'): Promise<boolean> {
  if (initPromise) return initPromise;
  if (typeof WebAssembly === 'undefined' || typeof fetch === 'undefined') {
    initPromise = Promise.resolve(false);
    return initPromise;
  }

  initPromise = (async () => {
    try {
      const response = await fetch(url);
      if (!response.ok) return false;
      if (typeof WebAssembly.instantiateStreaming === 'function') {
        try {
          const streamed = await WebAssembly.instantiateStreaming(response.clone(), {});
          wasmExports = streamed.instance.exports as unknown as SimWasmExports;
        } catch {
          const bytes = await response.arrayBuffer();
          const inst = await WebAssembly.instantiate(bytes, {});
          wasmExports = inst.instance.exports as unknown as SimWasmExports;
        }
      } else {
        const bytes = await response.arrayBuffer();
        const inst = await WebAssembly.instantiate(bytes, {});
        wasmExports = inst.instance.exports as unknown as SimWasmExports;
      }
      refreshViews();
      if (activeColliders.length > 0) {
        uploadCollidersToWasm(activeColliders);
      }
      return true;
    } catch {
      wasmExports = null;
      return false;
    }
  })();

  return initPromise;
}

export function isSimWasmActive(): boolean {
  return wasmExports !== null && collidersUploaded;
}

export function syncWorldColliders(colliders: MapCollider[]): void {
  activeColliders = colliders;
  if (wasmExports) {
    uploadCollidersToWasm(colliders);
  }
}

export function getEnemyCylBuffer(): Float32Array | null {
  if (!wasmExports) return null;
  refreshViews();
  return enemyCylView;
}

export function getEnemyStepBuffer(): Float32Array | null {
  if (!wasmExports || !collidersUploaded) return null;
  refreshViews();
  return enemyStepView;
}

export function raycastEnemiesWasm(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  maxDist: number,
  enemyCount: number
): SimEnemyRayHit | null {
  if (!wasmExports) return null;
  refreshViews();
  if (!rayOutView) return null;
  const idx = wasmExports.raycast_enemies(ox, oy, oz, dx, dy, dz, maxDist, enemyCount);
  if (idx < 0) return null;
  sharedEnemyHit.index = idx;
  sharedEnemyHit.dist = rayOutView[0];
  return sharedEnemyHit;
}

export function stepEnemiesBatchWasm(
  count: number,
  dt: number,
  arenaHalfSize: number,
  stepHeight: number,
  gravity: number
): boolean {
  if (!wasmExports || !collidersUploaded) return false;
  wasmExports.step_enemies_batch(count, dt, arenaHalfSize, stepHeight, gravity);
  return true;
}

const jsBoxHit = { t: 0, nx: 0, ny: 0, nz: 0 };
let cpMin = 0;
let cpMax = 0;
let cpNx = 0;
let cpNy = 0;
let cpNz = 0;
let cpOx = 0;
let cpOy = 0;
let cpOz = 0;
let cpDx = 0;
let cpDy = 0;
let cpDz = 0;

function clipPlaneJs(nx: number, ny: number, nz: number, d: number): boolean {
  const denom = nx * cpDx + ny * cpDy + nz * cpDz;
  const dist = d - (nx * cpOx + ny * cpOy + nz * cpOz);
  if (Math.abs(denom) < 1e-8) {
    return dist >= 0;
  }
  const t = dist / denom;
  if (denom < 0) {
    if (t > cpMin) {
      cpMin = t;
      cpNx = nx;
      cpNy = ny;
      cpNz = nz;
    }
  } else if (t < cpMax) {
    cpMax = t;
  }
  return cpMin <= cpMax;
}

function raycastBoxJs(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  maxDist: number,
  box: AABBCollider
): { t: number; nx: number; ny: number; nz: number } | null {
  let tMin = 0;
  let tMax = maxDist;
  let hitNx = 0;
  let hitNy = 0;
  let hitNz = 0;

  if (Math.abs(dx) < 1e-8) {
    if (ox < box.minX || ox > box.maxX) return null;
  } else {
    const inv = 1 / dx;
    let t1 = (box.minX - ox) * inv;
    let t2 = (box.maxX - ox) * inv;
    let nx = -1;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
      nx = 1;
    }
    if (t1 > tMin) {
      tMin = t1;
      hitNx = nx;
      hitNy = 0;
      hitNz = 0;
    }
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return null;
  }

  if (Math.abs(dy) < 1e-8) {
    if (oy < box.minY || oy > box.maxY) return null;
  } else {
    const inv = 1 / dy;
    let t1 = (box.minY - oy) * inv;
    let t2 = (box.maxY - oy) * inv;
    let ny = -1;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
      ny = 1;
    }
    if (t1 > tMin) {
      tMin = t1;
      hitNx = 0;
      hitNy = ny;
      hitNz = 0;
    }
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return null;
  }

  if (Math.abs(dz) < 1e-8) {
    if (oz < box.minZ || oz > box.maxZ) return null;
  } else {
    const inv = 1 / dz;
    let t1 = (box.minZ - oz) * inv;
    let t2 = (box.maxZ - oz) * inv;
    let nz = -1;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
      nz = 1;
    }
    if (t1 > tMin) {
      tMin = t1;
      hitNx = 0;
      hitNy = 0;
      hitNz = nz;
    }
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return null;
  }

  if (tMin < 0 || tMin > maxDist) return null;
  jsBoxHit.t = tMin;
  jsBoxHit.nx = hitNx;
  jsBoxHit.ny = hitNy;
  jsBoxHit.nz = hitNz;
  return jsBoxHit;
}

function raycastRampJs(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  maxDist: number,
  ramp: RampCollider
): { t: number; nx: number; ny: number; nz: number } | null {
  cpMin = 0;
  cpMax = maxDist;
  cpNx = 0;
  cpNy = 1;
  cpNz = 0;
  cpOx = ox;
  cpOy = oy;
  cpOz = oz;
  cpDx = dx;
  cpDy = dy;
  cpDz = dz;

  if (!clipPlaneJs(-1, 0, 0, -ramp.minX)) return null;
  if (!clipPlaneJs(1, 0, 0, ramp.maxX)) return null;
  if (!clipPlaneJs(0, 0, -1, -ramp.minZ)) return null;
  if (!clipPlaneJs(0, 0, 1, ramp.maxZ)) return null;
  if (!clipPlaneJs(0, -1, 0, -ramp.baseY)) return null;

  const rise = ramp.highY - ramp.lowY;
  if (ramp.uphillDir === '+x') {
    const run = Math.max(0.001, ramp.maxX - ramp.minX);
    const slope = rise / run;
    const invLen = 1 / Math.hypot(slope, 1);
    const snx = -slope * invLen;
    const ny = invLen;
    if (!clipPlaneJs(snx, ny, 0, snx * ramp.minX + ny * ramp.lowY)) return null;
  } else if (ramp.uphillDir === '-x') {
    const run = Math.max(0.001, ramp.maxX - ramp.minX);
    const slope = rise / run;
    const invLen = 1 / Math.hypot(slope, 1);
    const snx = slope * invLen;
    const ny = invLen;
    if (!clipPlaneJs(snx, ny, 0, snx * ramp.maxX + ny * ramp.lowY)) return null;
  } else if (ramp.uphillDir === '+z') {
    const run = Math.max(0.001, ramp.maxZ - ramp.minZ);
    const slope = rise / run;
    const invLen = 1 / Math.hypot(slope, 1);
    const snz = -slope * invLen;
    const ny = invLen;
    if (!clipPlaneJs(0, ny, snz, snz * ramp.minZ + ny * ramp.lowY)) return null;
  } else {
    const run = Math.max(0.001, ramp.maxZ - ramp.minZ);
    const slope = rise / run;
    const invLen = 1 / Math.hypot(slope, 1);
    const snz = slope * invLen;
    const ny = invLen;
    if (!clipPlaneJs(0, ny, snz, snz * ramp.maxZ + ny * ramp.lowY)) return null;
  }

  if (cpMin < 0 || cpMin > maxDist) return null;
  jsBoxHit.t = cpMin;
  jsBoxHit.nx = cpNx;
  jsBoxHit.ny = cpNy;
  jsBoxHit.nz = cpNz;
  return jsBoxHit;
}

export function raycastWorldSim(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  maxDist: number,
  colliders: MapCollider[],
  includeFloor: boolean,
  out: SimRayHit
): boolean {
  if (wasmExports && collidersUploaded && colliders === activeColliders) {
    refreshViews();
    if (rayOutView) {
      const hit = wasmExports.raycast_world(ox, oy, oz, dx, dy, dz, maxDist, includeFloor ? 1 : 0);
      if (hit === 0) return false;
      out.dist = rayOutView[0];
      out.nx = rayOutView[1];
      out.ny = rayOutView[2];
      out.nz = rayOutView[3];
      return true;
    }
  }

  let bestT = maxDist;
  let found = false;
  let bnx = 0;
  let bny = 0;
  let bnz = 0;

  for (let i = 0; i < colliders.length; i++) {
    const col = colliders[i];
    const hit =
      col.kind === 'box'
        ? raycastBoxJs(ox, oy, oz, dx, dy, dz, bestT, col)
        : raycastRampJs(ox, oy, oz, dx, dy, dz, bestT, col);
    if (hit && hit.t < bestT) {
      bestT = hit.t;
      bnx = hit.nx;
      bny = hit.ny;
      bnz = hit.nz;
      found = true;
    }
  }

  if (includeFloor && dy < -1e-6 && oy > 0) {
    const tFloor = -oy / dy;
    if (tFloor >= 0 && tFloor < bestT) {
      bestT = tFloor;
      bnx = 0;
      bny = 1;
      bnz = 0;
      found = true;
    }
  }

  if (!found) return false;
  out.dist = bestT;
  out.nx = bnx;
  out.ny = bny;
  out.nz = bnz;
  return true;
}

const distScratch: SimRayHit = { dist: 0, nx: 0, ny: 0, nz: 0 };

export function raycastWorldDist(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  colliders: MapCollider[],
  maxDist: number
): number {
  const hit = raycastWorldSim(ox, oy, oz, dx, dy, dz, maxDist, colliders, false, distScratch);
  return hit ? distScratch.dist : maxDist;
}

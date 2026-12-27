import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TF2 } from '../src/constants/tf2';
import {
  initSimWasmFromBytes,
  isSimWasmActive,
  syncWorldColliders,
} from '../src/engine/simWasm';
import { buildArenaMap } from '../src/map/arena';
import {
  auditArenaSpawnsAndMedkits,
  auditColliderSet,
  auditSightlineSegments,
  isHullClearOfBoxes,
  LARGEST_ENEMY_HEIGHT,
  LARGEST_ENEMY_RADIUS,
  MAX_WALKABLE_RAMP_SLOPE,
  WASM_MAX_BOXES,
  WASM_MAX_RAMPS,
  type SightlineSegment,
} from '../src/map/arenaAudit';
import type { AABBCollider, ArenaMap, MapCollider, RampCollider, SpawnPoint } from '../src/types';

class StubGradient {
  addColorStop(): void {}
}

class StubCtx {
  fillStyle = '';
  strokeStyle = '';
  lineWidth = 1;
  font = '';
  textAlign = '';
  textBaseline = '';
  globalAlpha = 1;
  fillRect(): void {}
  strokeRect(): void {}
  clearRect(): void {}
  beginPath(): void {}
  closePath(): void {}
  moveTo(): void {}
  lineTo(): void {}
  bezierCurveTo(): void {}
  arc(): void {}
  ellipse(): void {}
  fill(): void {}
  stroke(): void {}
  save(): void {}
  restore(): void {}
  translate(): void {}
  rotate(): void {}
  scale(): void {}
  setLineDash(): void {}
  fillText(): void {}
  createLinearGradient(): StubGradient {
    return new StubGradient();
  }
  createRadialGradient(): StubGradient {
    return new StubGradient();
  }
  createImageData(w: number, h: number): { data: Uint8ClampedArray; width: number; height: number } {
    return { data: new Uint8ClampedArray(w * h * 4), width: w, height: h };
  }
  putImageData(): void {}
}

function makeStubCanvas() {
  return {
    width: 64,
    height: 64,
    style: {},
    getContext: () => new StubCtx(),
  };
}

function makeStubImage() {
  return {
    width: 1,
    height: 1,
    src: '',
    crossOrigin: '',
    style: {},
    addEventListener(): void {},
    removeEventListener(): void {},
  };
}

function makeBox(
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
  minZ: number,
  maxZ: number,
  tag?: string
): AABBCollider {
  return { kind: 'box', minX, maxX, minY, maxY, minZ, maxZ, tag };
}

function makeRamp(
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
  baseY: number,
  lowY: number,
  highY: number,
  uphillDir: RampCollider['uphillDir'],
  tag?: string
): RampCollider {
  return { kind: 'ramp', minX, maxX, minZ, maxZ, baseY, lowY, highY, uphillDir, tag };
}

describe('arenaAudit synthetic unit invariants', () => {
  it('validates clean collider sets and exact WASM capacity boundaries', () => {
    const colliders: MapCollider[] = [];
    for (let i = 0; i < WASM_MAX_BOXES; i++) {
      colliders.push(makeBox(i * 10, i * 10 + 8, 0, 16, 0, 8, `box-${i}`));
    }
    for (let i = 0; i < WASM_MAX_RAMPS; i++) {
      colliders.push(makeRamp(i * 20, i * 20 + 16, 20, 36, 0, 0, 16, '+x', `ramp-${i}`));
    }

    const report = auditColliderSet(colliders);
    expect(report.ok).toBe(true);
    expect(report.boxCount).toBe(WASM_MAX_BOXES);
    expect(report.rampCount).toBe(WASM_MAX_RAMPS);
    expect(report.boxBudgetOk).toBe(true);
    expect(report.rampBudgetOk).toBe(true);
    expect(report.maxRampSlope).toBeCloseTo(1.0, 6);
    expect(report.rampsWalkable).toBe(true);
    expect(report.issues).toEqual([]);
  });

  it('detects inverted bounds, NaN coordinates, invalid ramp elevations, and steep slopes', () => {
    const badColliders: MapCollider[] = [
      makeBox(10, 5, 0, 20, 0, 20, 'inverted-x'),
      makeBox(0, 10, 10, 10, 0, 10, 'zero-y'),
      makeBox(Number.NaN, 10, 0, 10, 0, 10, 'nan-box'),
      makeRamp(0, 100, 0, 50, 10, 5, 20, '+x', 'bad-base'),
      makeRamp(0, 100, 0, 50, 0, 40, 20, '+x', 'inverted-elevation'),
      makeRamp(0, 50, 0, 50, 0, 0, 75, '+x', 'too-steep'),
      makeRamp(0, Number.POSITIVE_INFINITY, 0, 50, 0, 0, 20, '+z', 'inf-ramp'),
    ];

    const report = auditColliderSet(badColliders);
    expect(report.ok).toBe(false);
    expect(report.boxCount).toBe(3);
    expect(report.rampCount).toBe(4);
    expect(report.maxRampSlope).toBeCloseTo(1.5, 6);
    expect(report.rampsWalkable).toBe(false);
    expect(report.issues.map((issue) => issue.code)).toEqual([
      'degenerate-bounds',
      'degenerate-bounds',
      'non-finite',
      'invalid-ramp-elevation',
      'invalid-ramp-elevation',
      'steep-ramp',
      'non-finite',
    ]);
  });

  it('detects WASM box and ramp buffer overflow', () => {
    const tooManyBoxes: MapCollider[] = Array.from({ length: WASM_MAX_BOXES + 1 }, (_, i) =>
      makeBox(i * 4, i * 4 + 2, 0, 10, 0, 10)
    );
    const boxReport = auditColliderSet(tooManyBoxes);
    expect(boxReport.ok).toBe(false);
    expect(boxReport.boxBudgetOk).toBe(false);
    expect(boxReport.rampBudgetOk).toBe(true);
    expect(boxReport.issues.some((issue) => issue.code === 'box-budget-exceeded')).toBe(true);

    const tooManyRamps: MapCollider[] = Array.from({ length: WASM_MAX_RAMPS + 1 }, (_, i) =>
      makeRamp(i * 4, i * 4 + 2, 0, 10, 0, 0, 1, '+x')
    );
    const rampReport = auditColliderSet(tooManyRamps);
    expect(rampReport.ok).toBe(false);
    expect(rampReport.boxBudgetOk).toBe(true);
    expect(rampReport.rampBudgetOk).toBe(false);
    expect(rampReport.issues.some((issue) => issue.code === 'ramp-budget-exceeded')).toBe(true);
  });

  it('checks hull clearance against solid boxes while ignoring ramps and flush floor support', () => {
    const colliders: MapCollider[] = [
      makeBox(-200, 200, -32, 0, -200, 200, 'floor'),
      makeBox(-60, 60, 0, 32, -60, 60, 'platform'),
      makeBox(120, 180, 0, 90, -30, 30, 'pillar'),
      makeRamp(-140, -60, -40, 40, 0, 0, 32, '+x', 'ramp'),
    ];

    expect(
      isHullClearOfBoxes(0, 32, 0, TF2.PLAYER_HALF_WIDTH, TF2.PLAYER_STAND_HEIGHT, colliders)
    ).toEqual({ clear: true, blockingBoxIndex: -1 });

    expect(
      isHullClearOfBoxes(-100, 0, 0, TF2.PLAYER_HALF_WIDTH, TF2.PLAYER_STAND_HEIGHT, colliders)
    ).toEqual({ clear: true, blockingBoxIndex: -1 });

    expect(
      isHullClearOfBoxes(105, 0, 0, TF2.PLAYER_HALF_WIDTH, TF2.PLAYER_STAND_HEIGHT, colliders)
    ).toEqual({ clear: false, blockingBoxIndex: 2 });

    expect(
      isHullClearOfBoxes(96, 0, 0, TF2.PLAYER_HALF_WIDTH, TF2.PLAYER_STAND_HEIGHT, colliders)
    ).toEqual({ clear: true, blockingBoxIndex: -1 });
  });

  it('flags invalid spawns, duplicate enemy spawns, and unreachable or blocked medkits', () => {
    const colliders: MapCollider[] = [
      makeBox(-900, 900, -32, 0, -900, 900, 'floor'),
      makeBox(100, 200, 0, 100, -50, 50, 'blocker'),
    ];

    const floatingPlayer: SpawnPoint = { x: 0, y: 48, z: 0, facingYaw: 0 };
    const badEnemySpawns: SpawnPoint[] = [
      { x: 150, y: 0, z: 0, facingYaw: 0 },
      { x: -300, y: 0, z: 0, facingYaw: 0 },
      { x: -300, y: 0, z: 0, facingYaw: Math.PI },
    ];
    const badMedkits = [
      { id: 'oob', x: 900, y: 0, z: 0 },
      { id: 'inside-box', x: 150, y: 0, z: 0 },
      { id: 'sky', x: -100, y: 240, z: 0 },
    ];

    const report = auditArenaSpawnsAndMedkits(
      colliders,
      floatingPlayer,
      badEnemySpawns,
      badMedkits,
      TF2.ARENA_HALF_SIZE
    );

    expect(report.ok).toBe(false);
    expect(report.playerSpawnOk).toBe(false);
    expect(report.enemySpawnsOk).toBe(false);
    expect(report.medkitsOk).toBe(false);
    expect(report.issues.some((i) => i.subject === 'playerSpawn' && i.code === 'missing-support')).toBe(true);
    expect(report.issues.some((i) => i.subject === 'enemySpawn' && i.code === 'hull-blocked')).toBe(true);
    expect(report.issues.some((i) => i.subject === 'enemySpawn' && i.code === 'duplicate-position')).toBe(true);
    expect(report.issues.some((i) => i.subject === 'medkit' && i.code === 'out-of-bounds')).toBe(true);
    expect(report.issues.some((i) => i.subject === 'medkit' && i.code === 'hull-blocked')).toBe(true);
    expect(report.issues.some((i) => i.subject === 'medkit' && i.code === 'unreachable-elevation')).toBe(true);
  });
});

describe('live Saltworks arena geometry, clearance, and JS-vs-WASM sightline parity', () => {
  let prevDocumentDescriptor: PropertyDescriptor | undefined;
  let hadOwnDocument = false;
  let arena: ArenaMap;

  beforeAll(() => {
    hadOwnDocument = Object.prototype.hasOwnProperty.call(globalThis, 'document');
    prevDocumentDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      writable: true,
      value: {
        createElement: () => makeStubCanvas(),
        createElementNS: (_ns: string, tag: string) =>
          tag === 'canvas' ? makeStubCanvas() : makeStubImage(),
      },
    });
    arena = buildArenaMap();
  });

  afterAll(() => {
    arena?.dispose?.();
    if (hadOwnDocument && prevDocumentDescriptor) {
      Object.defineProperty(globalThis, 'document', prevDocumentDescriptor);
    } else {
      delete (globalThis as { document?: unknown }).document;
    }
  });

  it('satisfies collider bounds, WASM box/ramp budgets, and walkable ramp slopes on buildArenaMap()', () => {
    const report = auditColliderSet(arena.colliders);
    expect(report.ok).toBe(true);
    expect(report.issues).toEqual([]);
    expect(report.boxCount).toBeGreaterThan(0);
    expect(report.boxCount).toBeLessThanOrEqual(WASM_MAX_BOXES);
    expect(report.rampCount).toBeGreaterThan(0);
    expect(report.rampCount).toBeLessThanOrEqual(WASM_MAX_RAMPS);
    expect(report.boxBudgetOk).toBe(true);
    expect(report.rampBudgetOk).toBe(true);
    expect(report.maxRampSlope).toBeGreaterThan(0);
    expect(report.maxRampSlope).toBeLessThanOrEqual(MAX_WALKABLE_RAMP_SLOPE);
    expect(report.rampsWalkable).toBe(true);
  });

  it('satisfies player spawn, all 8 enemy spawns, and all live medkit clearances on buildArenaMap()', () => {
    expect(arena.enemySpawns).toHaveLength(8);
    expect(arena.medkits.length).toBeGreaterThan(0);

    const report = auditArenaSpawnsAndMedkits(
      arena.colliders,
      arena.playerSpawn,
      arena.enemySpawns,
      arena.medkits,
      TF2.ARENA_HALF_SIZE
    );

    expect(report.ok).toBe(true);
    expect(report.issues).toEqual([]);
    expect(report.playerSpawnOk).toBe(true);
    expect(report.enemySpawnsOk).toBe(true);
    expect(report.enemySpawnCount).toBe(8);
    expect(report.medkitsOk).toBe(true);
    expect(report.medkitCount).toBe(arena.medkits.length);

    for (const spawn of arena.enemySpawns) {
      expect(
        isHullClearOfBoxes(
          spawn.x,
          spawn.y,
          spawn.z,
          LARGEST_ENEMY_RADIUS,
          LARGEST_ENEMY_HEIGHT,
          arena.colliders
        ).clear
      ).toBe(true);
    }
  });

  it('matches JS fallback and shipped heavysim_sim.wasm raycastWorldSim sightlines within 0.05 HU', async () => {
    const centerEye = { x: 0, y: 32 + TF2.PLAYER_EYE_STAND, z: 0 };
    const playerEye = {
      x: arena.playerSpawn.x,
      y: arena.playerSpawn.y + TF2.PLAYER_EYE_STAND,
      z: arena.playerSpawn.z,
    };

    const segments: SightlineSegment[] = [];

    arena.enemySpawns.forEach((spawn, idx) => {
      segments.push({
        id: `spawn-${idx}-to-center`,
        from: { x: spawn.x, y: spawn.y + 64, z: spawn.z },
        to: centerEye,
      });
      segments.push({
        id: `spawn-${idx}-to-player`,
        from: { x: spawn.x, y: spawn.y + 64, z: spawn.z },
        to: playerEye,
      });
    });

    arena.medkits.forEach((kit) => {
      segments.push({
        id: `${kit.id}-eye-to-center`,
        from: { x: kit.x, y: kit.y + TF2.PLAYER_EYE_STAND, z: kit.z },
        to: centerEye,
      });
      segments.push({
        id: `${kit.id}-waist-to-center`,
        from: { x: kit.x, y: kit.y + 40, z: kit.z },
        to: { x: 0, y: 72, z: 0 },
      });
      segments.push({
        id: `${kit.id}-high-to-center`,
        from: { x: kit.x, y: kit.y + 110, z: kit.z },
        to: { x: 0, y: 110, z: 0 },
      });
    });

    segments.push(
      { id: 'cover-nw-container', from: { x: -600, y: 52, z: -250 }, to: { x: -150, y: 52, z: -250 } },
      { id: 'cover-ne-container', from: { x: 600, y: 52, z: -250 }, to: { x: 150, y: 52, z: -250 } },
      { id: 'cover-sw-container', from: { x: -600, y: 52, z: 250 }, to: { x: -150, y: 52, z: 250 } },
      { id: 'cover-se-container', from: { x: 600, y: 52, z: 250 }, to: { x: 150, y: 52, z: 250 } },
      { id: 'cover-nw-crate', from: { x: -560, y: 28, z: -262 }, to: { x: -400, y: 28, z: -262 } },
      { id: 'cover-se-crate', from: { x: 560, y: 28, z: 262 }, to: { x: 400, y: 28, z: 262 } },
      { id: 'battlement-north-wall', from: { x: 0, y: 60, z: -400 }, to: { x: 0, y: 60, z: -720 } },
      { id: 'battlement-south-wall', from: { x: 0, y: 60, z: 400 }, to: { x: 0, y: 60, z: 720 } },
      { id: 'battlement-north-parapet-west', from: { x: -140, y: 132, z: -400 }, to: { x: -140, y: 132, z: -700 } },
      { id: 'battlement-north-center-gap', from: { x: 0, y: 132, z: -400 }, to: { x: 0, y: 132, z: -700 } },
      { id: 'ramp-cp-north', from: { x: 0, y: 40, z: -360 }, to: { x: 0, y: 2, z: -200 } },
      { id: 'ramp-battlement-north-west', from: { x: -480, y: 80, z: -580 }, to: { x: -250, y: 10, z: -580 } },
      { id: 'open-courtyard-diag-1', from: { x: -240, y: 96, z: -120 }, to: { x: 240, y: 96, z: 120 } },
      { id: 'open-courtyard-diag-2', from: { x: -240, y: 150, z: 360 }, to: { x: 240, y: 150, z: -360 } },
      { id: 'perimeter-east-wall', from: { x: 650, y: 120, z: 0 }, to: { x: 900, y: 120, z: 0 } },
      { id: 'perimeter-west-wall', from: { x: -650, y: 120, z: 0 }, to: { x: -900, y: 120, z: 0 } }
    );

    const jsFallbackColliders = arena.colliders.slice();
    const jsResults = auditSightlineSegments(segments, jsFallbackColliders);

    const wasmBytes = readFileSync(resolve(process.cwd(), 'public/wasm/heavysim_sim.wasm'));
    const loaded = await initSimWasmFromBytes(wasmBytes);
    expect(loaded).toBe(true);
    syncWorldColliders(arena.colliders);
    expect(isSimWasmActive()).toBe(true);

    const wasmResults = auditSightlineSegments(segments, arena.colliders);
    expect(wasmResults).toHaveLength(jsResults.length);

    let hitCount = 0;
    let clearCount = 0;
    for (let i = 0; i < segments.length; i++) {
      const js = jsResults[i];
      const wasm = wasmResults[i];
      expect(wasm.hit, `hit mismatch on ${segments[i].id}`).toBe(js.hit);
      expect(wasm.clear, `clear mismatch on ${segments[i].id}`).toBe(js.clear);
      expect(Math.abs(wasm.dist - js.dist), `dist mismatch on ${segments[i].id}`).toBeLessThanOrEqual(0.05);
      if (js.hit) {
        hitCount++;
        expect(Math.abs(wasm.nx - js.nx), `nx mismatch on ${segments[i].id}`).toBeLessThanOrEqual(0.02);
        expect(Math.abs(wasm.ny - js.ny), `ny mismatch on ${segments[i].id}`).toBeLessThanOrEqual(0.02);
        expect(Math.abs(wasm.nz - js.nz), `nz mismatch on ${segments[i].id}`).toBeLessThanOrEqual(0.02);
      } else {
        clearCount++;
      }
    }

    expect(hitCount).toBeGreaterThan(0);
    expect(clearCount).toBeGreaterThan(0);
  });
});

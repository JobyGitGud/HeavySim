import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import * as fc from 'fast-check';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { assert, beforeAll, describe, expect, test } from 'vitest';
import {
  CLASS_ASSET_CONFIGS,
  buildAdditiveUpperRecoilClip,
  computeFourWayLocoWeights,
  extractTrackBoneName,
  isLowerBodyBone,
  resolveDeathClipName,
  stepDampedSpring,
} from '../src/enemies/glbAssets';
import type { EnemyDeathVariant } from '../src/enemies/models';
import type { EnemyClassId } from '../src/types';

const MODELS_DIR = resolve(process.cwd(), 'public/models');
const MAX_BONE_BUDGET = 64;
const REQUIRED_CORE_BONES = ['weapon_R', 'pelvis', 'spine', 'chest', 'neck', 'head'] as const;
const EXPECTED_CLIP_NAMES = [
  'idle',
  'run',
  'jump_tuck',
  'fire_recoil',
  'death',
  'run_fwd',
  'run_back',
  'run_left',
  'run_right',
  'death_front',
  'death_back',
  'death_left',
  'death_right',
  'death_launch',
] as const;

const SHIPPED_CLASSES: ReadonlyArray<{ classId: EnemyClassId; glbFile: string }> = [
  { classId: 'scout', glbFile: 'scout.glb' },
  { classId: 'soldier', glbFile: 'rocket_trooper.glb' },
  { classId: 'pyro', glbFile: 'pyro.glb' },
  { classId: 'demoman', glbFile: 'demoman.glb' },
  { classId: 'heavy', glbFile: 'heavy.glb' },
  { classId: 'medic', glbFile: 'medic.glb' },
];

const FC_OPTIONS = { numRuns: 200, seed: 20261226 };

interface GltfJsonPrimitive {
  material?: number;
}

interface GltfJsonMesh {
  primitives: GltfJsonPrimitive[];
}

interface GltfJsonSkin {
  joints: number[];
}

interface GltfJsonBuffer {
  uri?: string;
}

interface GltfJsonDocument {
  materials?: unknown[];
  images?: unknown[];
  textures?: unknown[];
  meshes: GltfJsonMesh[];
  skins?: GltfJsonSkin[];
  buffers: GltfJsonBuffer[];
}

interface ParsedActorGlb {
  classId: EnemyClassId;
  glbFile: string;
  scene: THREE.Object3D;
  skinnedMeshes: THREE.SkinnedMesh[];
  skinJointCounts: number[];
  clips: Map<string, THREE.AnimationClip>;
}

function ensureNodeGltfGlobals(): void {
  const g = globalThis as Record<string, unknown>;
  if (!g.self) {
    g.self = globalThis;
  }
  if (!g.ProgressEvent) {
    g.ProgressEvent = class ProgressEvent extends Event {};
  }
}

async function parseShippedActorGlb(
  classId: EnemyClassId,
  glbFile: string
): Promise<ParsedActorGlb> {
  ensureNodeGltfGlobals();
  const bytes = await readFile(resolve(MODELS_DIR, glbFile));
  const jsonChunkLength = bytes.readUInt32LE(12);
  const doc = JSON.parse(bytes.subarray(20, 20 + jsonChunkLength).toString('utf8')) as GltfJsonDocument;
  const binaryData = bytes.subarray(jsonChunkLength + 28);

  delete doc.materials;
  delete doc.images;
  delete doc.textures;
  for (const mesh of doc.meshes) {
    for (const prim of mesh.primitives) {
      delete prim.material;
    }
  }
  doc.buffers[0].uri = `data:application/octet-stream;base64,${binaryData.toString('base64')}`;

  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const gltf = await loader.parseAsync(JSON.stringify(doc), '');
  const skinnedMeshes: THREE.SkinnedMesh[] = [];
  gltf.scene.traverse((obj) => {
    if (obj instanceof THREE.SkinnedMesh) {
      skinnedMeshes.push(obj);
    }
  });

  const clips = new Map<string, THREE.AnimationClip>();
  for (const clip of gltf.animations) {
    clips.set(clip.name, clip);
  }

  return {
    classId,
    glbFile,
    scene: gltf.scene,
    skinnedMeshes,
    skinJointCounts: (doc.skins ?? []).map((skin) => skin.joints.length),
    clips,
  };
}

describe('shipped BLU actor GLB structural budget & upper/lower recoil split', () => {
  const actors = new Map<EnemyClassId, ParsedActorGlb>();

  beforeAll(async () => {
    const loaded = await Promise.all(
      SHIPPED_CLASSES.map(({ classId, glbFile }) => parseShippedActorGlb(classId, glbFile))
    );
    for (const actor of loaded) {
      actors.set(actor.classId, actor);
    }
  });

  test('CLASS_ASSET_CONFIGS maps all 6 BLU classes to shipped actor GLBs and weapon_R socket', () => {
    expect(Object.isFrozen(CLASS_ASSET_CONFIGS)).toBe(true);
    expect(Object.keys(CLASS_ASSET_CONFIGS).sort()).toEqual(
      SHIPPED_CLASSES.map((c) => c.classId).sort()
    );
    for (const { classId, glbFile } of SHIPPED_CLASSES) {
      const cfg = CLASS_ASSET_CONFIGS[classId];
      expect(Object.isFrozen(cfg)).toBe(true);
      expect(cfg.actorUrl).toBe(`/models/${glbFile}`);
      expect(cfg.socketName).toBe('weapon_R');
    }
  });

  test.each(SHIPPED_CLASSES)(
    '$classId ($glbFile) meets <64-bone budget, normalized skin weights, core bones, and 14 clips',
    ({ classId }) => {
      const actor = actors.get(classId);
      expect(actor).toBeDefined();
      if (!actor) return;

      expect(actor.skinnedMeshes.length).toBeGreaterThan(0);
      expect(actor.skinJointCounts.length).toBeGreaterThan(0);
      for (const count of actor.skinJointCounts) {
        expect(count).toBeGreaterThan(0);
        expect(count).toBeLessThan(MAX_BONE_BUDGET);
      }

      for (const mesh of actor.skinnedMeshes) {
        const bones = mesh.skeleton.bones;
        const boneCount = bones.length;
        expect(boneCount).toBeGreaterThan(0);
        expect(boneCount).toBeLessThan(MAX_BONE_BUDGET);

        const skinIndex = mesh.geometry.attributes.skinIndex;
        const skinWeight = mesh.geometry.attributes.skinWeight;
        expect(skinIndex).toBeDefined();
        expect(skinWeight).toBeDefined();
        expect(skinIndex.count).toBe(mesh.geometry.attributes.position.count);
        expect(skinWeight.count).toBe(mesh.geometry.attributes.position.count);

        for (let v = 0; v < skinIndex.count; v++) {
          let quantizedSum = 0;
          for (let c = 0; c < 4; c++) {
            const joint = skinIndex.getComponent(v, c);
            const rawWeight = skinWeight.getComponent(v, c);
            const quantized = Math.round(255 * rawWeight);

            assert(
              Number.isInteger(joint) && joint >= 0 && joint < boneCount,
              `${classId} vertex ${v} influence ${c} has out-of-range joint ${joint} (bones=${boneCount})`
            );
            assert(
              Number.isFinite(rawWeight) && quantized >= 0,
              `${classId} vertex ${v} influence ${c} has invalid weight ${rawWeight}`
            );
            if (quantized > 0) {
              assert(
                bones[joint] !== undefined,
                `${classId} vertex ${v} influence ${c} references missing bone ${joint}`
              );
            }
            quantizedSum += quantized;
          }
          assert(
            quantizedSum === 255,
            `${classId} vertex ${v} quantized skin weight sum is ${quantizedSum}, expected 255`
          );
        }
      }

      for (const boneName of REQUIRED_CORE_BONES) {
        expect(actor.scene.getObjectByName(boneName), `missing ${boneName}`).toBeDefined();
      }

      for (const clipName of EXPECTED_CLIP_NAMES) {
        const clip = actor.clips.get(clipName);
        expect(clip, `missing clip ${clipName}`).toBeDefined();
        expect(Number.isFinite(clip?.duration)).toBe(true);
        expect(clip?.duration).toBeGreaterThan(0);
      }
    }
  );

  test.each(SHIPPED_CLASSES)(
    '$classId ($glbFile) additive recoil clip excludes lower-body and scale tracks',
    ({ classId }) => {
      const actor = actors.get(classId);
      expect(actor).toBeDefined();
      if (!actor) return;

      const recoilClip = actor.clips.get('fire_recoil');
      const idleClip = actor.clips.get('idle');
      const additive = buildAdditiveUpperRecoilClip(recoilClip, idleClip);

      expect(additive).not.toBeNull();
      if (!additive) return;

      expect(additive.name).toBe('fire_recoil_additive');
      expect(additive.tracks.length).toBeGreaterThan(0);
      expect(Number.isFinite(additive.duration)).toBe(true);
      expect(additive.duration).toBeGreaterThan(0);

      for (const track of additive.tracks) {
        expect(track.name.endsWith('.scale')).toBe(false);
        const boneName = extractTrackBoneName(track.name);
        expect(isLowerBodyBone(boneName), `unexpected lower-body track ${track.name}`).toBe(false);
        for (let i = 0; i < track.values.length; i++) {
          assert(
            Number.isFinite(track.values[i]),
            `${classId} track ${track.name} value[${i}] is non-finite`
          );
        }
      }
    }
  );
});

describe('upper/lower track classification and additive clip edge cases', () => {
  test('isLowerBodyBone separates lower-body prefixes from upper-body bones case-insensitively', () => {
    const lowerSamples = [
      'root',
      'Root',
      'pelvis',
      'Pelvis',
      'thigh_L',
      'thighR',
      'shin_R',
      'foot_L',
      'toe_R',
      'kneepad_L',
      'shorts_hem_R',
      'coat_back_L',
      'apron',
      'satchel_R',
    ];
    for (const bone of lowerSamples) {
      expect(isLowerBodyBone(bone), bone).toBe(true);
    }

    const upperSamples = [
      'spine',
      'chest',
      'neck',
      'head',
      'clavicle_L',
      'upper_arm_R',
      'forearm_L',
      'hand_R',
      'weapon_R',
      'backpack',
    ];
    for (const bone of upperSamples) {
      expect(isLowerBodyBone(bone), bone).toBe(false);
    }
  });

  test('extractTrackBoneName extracts terminal bone name from plain and hierarchical track paths', () => {
    expect(extractTrackBoneName('chest.quaternion')).toBe('chest');
    expect(extractTrackBoneName('Armature/pelvis/spine/chest.position')).toBe('chest');
    expect(extractTrackBoneName('thigh_L.scale')).toBe('thigh_L');
    expect(extractTrackBoneName('pelvis')).toBe('pelvis');
    expect(extractTrackBoneName('root/weapon_R')).toBe('weapon_R');
  });

  test('buildAdditiveUpperRecoilClip returns null when missing recoil or only lower/scale tracks exist', () => {
    expect(buildAdditiveUpperRecoilClip(undefined, undefined)).toBeNull();

    const lowerAndScaleOnly = new THREE.AnimationClip('fire_recoil', 0.25, [
      new THREE.QuaternionKeyframeTrack('pelvis.quaternion', [0, 0.25], [0, 0, 0, 1, 0, 0, 0, 1]),
      new THREE.VectorKeyframeTrack('chest.scale', [0, 0.25], [1, 1, 1, 1, 1, 1]),
    ]);
    expect(buildAdditiveUpperRecoilClip(lowerAndScaleOnly, undefined)).toBeNull();

    const mixedClip = new THREE.AnimationClip('fire_recoil', 0.25, [
      new THREE.QuaternionKeyframeTrack('pelvis.quaternion', [0, 0.25], [0, 0, 0, 1, 0, 0, 0, 1]),
      new THREE.VectorKeyframeTrack('chest.scale', [0, 0.25], [1, 1, 1, 1, 1, 1]),
      new THREE.QuaternionKeyframeTrack(
        'Armature/spine/chest.quaternion',
        [0, 0.25],
        [0, 0, 0, 1, 0, 0.1, 0, Math.sqrt(0.99)]
      ),
    ]);
    const builtWithoutIdle = buildAdditiveUpperRecoilClip(mixedClip, undefined);
    expect(builtWithoutIdle).not.toBeNull();
    expect(builtWithoutIdle?.tracks.map((t) => t.name)).toEqual(['Armature/spine/chest.quaternion']);
  });
});

describe('computeFourWayLocoWeights properties and directional separation', () => {
  test('outputs finite weights in [0, 1] summing to 1 across all inputs', () => {
    const anyNum = fc.oneof(
      fc.double({ min: -10, max: 10, noNaN: false, noDefaultInfinity: false }),
      fc.constant(0),
      fc.constant(1),
      fc.constant(-1)
    );

    fc.assert(
      fc.property(anyNum, anyNum, anyNum, anyNum, (x, z, moveBlend, jumpBlend) => {
        const w = computeFourWayLocoWeights(x, z, moveBlend, jumpBlend);
        const values = [w.idle, w.runFwd, w.runBack, w.runLeft, w.runRight, w.jump];
        for (const v of values) {
          expect(Number.isFinite(v)).toBe(true);
          expect(v).toBeGreaterThanOrEqual(0);
          expect(v).toBeLessThanOrEqual(1);
        }
        const sum = values.reduce((acc, v) => acc + v, 0);
        expect(Math.abs(sum - 1)).toBeLessThanOrEqual(1e-9);
      }),
      FC_OPTIONS
    );
  });

  test('cleanly separates cardinal directions, preserves diagonals, and zeroes ground weights at jumpBlend === 1', () => {
    const posMag = fc.double({ min: 0.01, max: 2, noNaN: true, noDefaultInfinity: true });
    const activeBlend = fc.double({ min: 0.01, max: 1, noNaN: true, noDefaultInfinity: true });

    fc.assert(
      fc.property(posMag, activeBlend, (mag, blend) => {
        const fwd = computeFourWayLocoWeights(0, mag, blend, 0);
        expect(fwd.runFwd).toBeCloseTo(blend, 9);
        expect(fwd.runBack).toBe(0);
        expect(fwd.runLeft).toBe(0);
        expect(fwd.runRight).toBe(0);
        expect(fwd.idle).toBeCloseTo(1 - blend, 9);
        expect(fwd.jump).toBe(0);

        const back = computeFourWayLocoWeights(0, -mag, blend, 0);
        expect(back.runBack).toBeCloseTo(blend, 9);
        expect(back.runFwd).toBe(0);
        expect(back.runLeft).toBe(0);
        expect(back.runRight).toBe(0);

        const left = computeFourWayLocoWeights(mag, 0, blend, 0);
        expect(left.runLeft).toBeCloseTo(blend, 9);
        expect(left.runRight).toBe(0);
        expect(left.runFwd).toBe(0);
        expect(left.runBack).toBe(0);

        const right = computeFourWayLocoWeights(-mag, 0, blend, 0);
        expect(right.runRight).toBeCloseTo(blend, 9);
        expect(right.runLeft).toBe(0);
        expect(right.runFwd).toBe(0);
        expect(right.runBack).toBe(0);

        const diagFL = computeFourWayLocoWeights(mag, mag, blend, 0);
        expect(diagFL.runFwd).toBeCloseTo(blend * 0.5, 9);
        expect(diagFL.runLeft).toBeCloseTo(blend * 0.5, 9);
        expect(diagFL.runBack).toBe(0);
        expect(diagFL.runRight).toBe(0);

        const diagBR = computeFourWayLocoWeights(-mag, -mag, blend, 0);
        expect(diagBR.runBack).toBeCloseTo(blend * 0.5, 9);
        expect(diagBR.runRight).toBeCloseTo(blend * 0.5, 9);
        expect(diagBR.runFwd).toBe(0);
        expect(diagBR.runLeft).toBe(0);

        const airborne = computeFourWayLocoWeights(mag, mag, blend, 1);
        expect(airborne.idle).toBe(0);
        expect(airborne.runFwd).toBe(0);
        expect(airborne.runBack).toBe(0);
        expect(airborne.runLeft).toBe(0);
        expect(airborne.runRight).toBe(0);
        expect(airborne.jump).toBe(1);
      }),
      FC_OPTIONS
    );
  });
});

describe('resolveDeathClipName directional quadrant mapping and fallback', () => {
  const ALL_DEATH_CLIPS: ReadonlySet<string> = new Set<EnemyDeathVariant>([
    'death',
    'death_front',
    'death_back',
    'death_left',
    'death_right',
    'death_launch',
  ]);

  test('maps front, back, left, right quadrants and launch kills accurately when clips exist', () => {
    const coord = fc.double({ min: -10, max: 10, noNaN: true, noDefaultInfinity: true });

    fc.assert(
      fc.property(coord, coord, fc.boolean(), (hitX, hitZ, isLaunch) => {
        const chosen = resolveDeathClipName(hitX, hitZ, isLaunch, ALL_DEATH_CLIPS);
        if (isLaunch) {
          expect(chosen).toBe('death_launch');
        } else if (Math.abs(hitZ) >= Math.abs(hitX)) {
          expect(chosen).toBe(hitZ <= 0 ? 'death_front' : 'death_back');
        } else {
          expect(chosen).toBe(hitX < 0 ? 'death_left' : 'death_right');
        }
      }),
      FC_OPTIONS
    );

    expect(resolveDeathClipName(0, 0, false, ALL_DEATH_CLIPS)).toBe('death_front');
    expect(resolveDeathClipName(0, -1, false, ALL_DEATH_CLIPS)).toBe('death_front');
    expect(resolveDeathClipName(0, 1, false, ALL_DEATH_CLIPS)).toBe('death_back');
    expect(resolveDeathClipName(-1, 0, false, ALL_DEATH_CLIPS)).toBe('death_left');
    expect(resolveDeathClipName(1, 0, false, ALL_DEATH_CLIPS)).toBe('death_right');
    expect(resolveDeathClipName(1, -1, true, ALL_DEATH_CLIPS)).toBe('death_launch');
  });

  test('falls back to death whenever the directional or launch clip is absent', () => {
    const coord = fc.double({ min: -10, max: 10, noNaN: true, noDefaultInfinity: true });
    const directionalNames: EnemyDeathVariant[] = [
      'death_front',
      'death_back',
      'death_left',
      'death_right',
      'death_launch',
    ];

    fc.assert(
      fc.property(
        coord,
        coord,
        fc.boolean(),
        fc.subarray(directionalNames),
        (hitX, hitZ, isLaunch, present) => {
          const available = new Set<string>(['death', ...present]);
          const expectedDesired = resolveDeathClipName(hitX, hitZ, isLaunch, ALL_DEATH_CLIPS);
          const actual = resolveDeathClipName(hitX, hitZ, isLaunch, available);
          expect(actual).toBe(available.has(expectedDesired) ? expectedDesired : 'death');
        }
      ),
      FC_OPTIONS
    );
  });
});

describe('stepDampedSpring stability and decay at 200 Hz', () => {
  const CONTROLLER_SPRINGS: ReadonlyArray<{
    name: string;
    stiffness: number;
    damping: number;
    maxInitVal: number;
    maxInitVel: number;
  }> = [
    { name: 'flinch pitch/roll', stiffness: 210, damping: 17, maxInitVal: 0.26, maxInitVel: 7.5 },
    { name: 'flinch yaw', stiffness: 190, damping: 16, maxInitVal: 0.2, maxInitVel: 5.5 },
    { name: 'landing dip', stiffness: 260, damping: 20, maxInitVal: 4.5, maxInitVel: 42 },
  ];

  test.each(CONTROLLER_SPRINGS)(
    '$name spring stays finite and decays toward 0 over 200 Hz ticks without blow-up',
    ({ stiffness, damping, maxInitVal, maxInitVel }) => {
      const dt = 1 / 200;
      const totalTicks = 500;

      fc.assert(
        fc.property(
          fc.double({ min: -maxInitVal, max: maxInitVal, noNaN: true, noDefaultInfinity: true }),
          fc.double({ min: -maxInitVel, max: maxInitVel, noNaN: true, noDefaultInfinity: true }),
          (initVal, initVel) => {
            let value = initVal;
            let vel = initVel;
            const initialEnergy = 0.5 * stiffness * value * value + 0.5 * vel * vel;
            let peakEnergy = initialEnergy;

            for (let i = 0; i < totalTicks; i++) {
              [value, vel] = stepDampedSpring(value, vel, stiffness, damping, dt);
              assert(
                Number.isFinite(value) && Number.isFinite(vel),
                `spring diverged to non-finite state at tick ${i}`
              );
              const energy = 0.5 * stiffness * value * value + 0.5 * vel * vel;
              peakEnergy = Math.max(peakEnergy, energy);
            }

            expect(peakEnergy).toBeLessThanOrEqual(initialEnergy * 1.15 + 1e-9);
            expect(Math.abs(value)).toBeLessThan(1e-3);
            expect(Math.abs(vel)).toBeLessThan(1e-2);
          }
        ),
        FC_OPTIONS
      );
    }
  );
});

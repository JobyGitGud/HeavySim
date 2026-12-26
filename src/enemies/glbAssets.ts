import * as THREE from 'three';
import type { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { createGltfLoader } from '../utils/gltfLoader';
import type { EnemyClassId, EnemyWeaponSlot } from '../types';
import type {
  EnemyDeathVariant,
  EnemyModelRig,
  EnemySkelAnimController,
  EnemySkelAnimInput,
  EnemySkelAnimState,
} from './models';

interface LoadedClassAsset {
  actorScene: THREE.Object3D;
  clips: Map<string, THREE.AnimationClip>;
  additiveRecoilClip: THREE.AnimationClip | null;
  weaponScene: THREE.Object3D;
}

export interface AssetBundleConfig {
  readonly actorUrl: string;
  readonly weaponUrl: string;
  readonly socketName: string;
  readonly muzzleLocalPos: [number, number, number];
  readonly muzzleColor: number;
  readonly weaponSlot: EnemyWeaponSlot;
}

export interface FourWayLocoWeights {
  idle: number;
  runFwd: number;
  runBack: number;
  runLeft: number;
  runRight: number;
  jump: number;
}

interface BoneSnapshot {
  bone: THREE.Object3D;
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
}

interface ArmChain {
  upper: THREE.Object3D;
  forearm: THREE.Object3D;
  hand: THREE.Object3D;
  gripLocalPos: THREE.Vector3;
}

const LOWER_BODY_PREFIXES = [
  'root',
  'pelvis',
  'thigh',
  'shin',
  'foot',
  'toe',
  'kneepad',
  'shorts_hem',
  'coat_',
  'apron',
  'satchel',
];

export const CLASS_ASSET_CONFIGS: Readonly<Record<EnemyClassId, Readonly<AssetBundleConfig>>> =
  Object.freeze({
    scout: Object.freeze({
      actorUrl: '/models/scout.glb',
      weaponUrl: '/models/scattergun.glb',
      socketName: 'weapon_R',
      muzzleLocalPos: [2.03, 23.82, -2.82] as [number, number, number],
      muzzleColor: 0xffd066,
      weaponSlot: 'primary',
    }),
    soldier: Object.freeze({
      actorUrl: '/models/rocket_trooper.glb',
      weaponUrl: '/models/rocket_launcher.glb',
      socketName: 'weapon_R',
      muzzleLocalPos: [-1.54, -26.17, 10.92] as [number, number, number],
      muzzleColor: 0xffa83c,
      weaponSlot: 'primary',
    }),
    pyro: Object.freeze({
      actorUrl: '/models/pyro.glb',
      weaponUrl: '/models/flamethrower.glb',
      socketName: 'weapon_R',
      muzzleLocalPos: [0.82, 28.81, 9.84] as [number, number, number],
      muzzleColor: 0xff7d28,
      weaponSlot: 'primary',
    }),
    demoman: Object.freeze({
      actorUrl: '/models/demoman.glb',
      weaponUrl: '/models/grenade_launcher.glb',
      socketName: 'weapon_R',
      muzzleLocalPos: [-0.27, -21.25, 8.94] as [number, number, number],
      muzzleColor: 0xffb44c,
      weaponSlot: 'primary',
    }),
    heavy: Object.freeze({
      actorUrl: '/models/heavy.glb',
      weaponUrl: '/models/minigun.glb',
      socketName: 'weapon_R',
      muzzleLocalPos: [17.0, -16.5, -0.32] as [number, number, number],
      muzzleColor: 0xffc24d,
      weaponSlot: 'primary',
    }),
    medic: Object.freeze({
      actorUrl: '/models/medic.glb',
      weaponUrl: '/models/medigun.glb',
      socketName: 'weapon_R',
      muzzleLocalPos: [2.91, 15.5, -11.09] as [number, number, number],
      muzzleColor: 0x46dcff,
      weaponSlot: 'secondary',
    }),
  });

const loadedAssets = new Map<EnemyClassId, LoadedClassAsset>();
const loadingPromises = new Map<EnemyClassId, Promise<boolean>>();
const allClasses = Object.keys(CLASS_ASSET_CONFIGS) as EnemyClassId[];

let sharedLoader: GLTFLoader | null = null;

const _axisX = new THREE.Vector3(1, 0, 0);
const _axisY = new THREE.Vector3(0, 1, 0);
const _axisZ = new THREE.Vector3(0, 0, 1);
const _qActorWorld = new THREE.Quaternion();
const _qActorWorldInv = new THREE.Quaternion();
const _qParentWorld = new THREE.Quaternion();
const _qParentInActor = new THREE.Quaternion();
const _qParentInActorInv = new THREE.Quaternion();
const _qDelta = new THREE.Quaternion();
const _qPitch = new THREE.Quaternion();
const _qYaw = new THREE.Quaternion();
const _qRoll = new THREE.Quaternion();
const _qLocalDelta = new THREE.Quaternion();
const _qTorsoCombined = new THREE.Quaternion();
const _vPivotWorld = new THREE.Vector3();
const _vGripWorld = new THREE.Vector3();
const _vOffset = new THREE.Vector3();
const _vTargetWorld = new THREE.Vector3();
const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _vAB = new THREE.Vector3();
const _vABUnit = new THREE.Vector3();
const _vAT = new THREE.Vector3();
const _vBC = new THREE.Vector3();
const _vBT = new THREE.Vector3();
const _vPole = new THREE.Vector3();
const _vPlaneNormal = new THREE.Vector3();
const _vPerp = new THREE.Vector3();
const _vDesiredAB = new THREE.Vector3();
const _qIkStep = new THREE.Quaternion();
const _qParentInv = new THREE.Quaternion();
const _mActorInv = new THREE.Matrix4();

function getLoader(): GLTFLoader {
  if (!sharedLoader) {
    sharedLoader = createGltfLoader();
  }
  return sharedLoader;
}

export function isLowerBodyBone(boneName: string): boolean {
  const lower = boneName.toLowerCase();
  for (let i = 0; i < LOWER_BODY_PREFIXES.length; i++) {
    if (lower === LOWER_BODY_PREFIXES[i] || lower.startsWith(LOWER_BODY_PREFIXES[i])) {
      return true;
    }
  }
  return false;
}

export function extractTrackBoneName(trackName: string): string {
  const propIdx = trackName.lastIndexOf('.');
  const nodePath = propIdx > 0 ? trackName.slice(0, propIdx) : trackName;
  const slashIdx = nodePath.lastIndexOf('/');
  return slashIdx >= 0 ? nodePath.slice(slashIdx + 1) : nodePath;
}

export function buildAdditiveUpperRecoilClip(
  recoilClip: THREE.AnimationClip | undefined,
  idleClip: THREE.AnimationClip | undefined
): THREE.AnimationClip | null {
  if (!recoilClip) return null;
  const upperTracks: THREE.KeyframeTrack[] = [];
  for (let i = 0; i < recoilClip.tracks.length; i++) {
    const src = recoilClip.tracks[i];
    if (src.name.endsWith('.scale')) continue;
    const boneName = extractTrackBoneName(src.name);
    if (isLowerBodyBone(boneName)) continue;
    const cloned = src.clone();
    cloned.setInterpolation(THREE.InterpolateLinear);
    upperTracks.push(cloned);
  }
  if (upperTracks.length === 0) return null;

  const upperClip = new THREE.AnimationClip(
    'fire_recoil_additive',
    recoilClip.duration,
    upperTracks
  );

  let refClip = upperClip;
  if (idleClip) {
    const refTracks: THREE.KeyframeTrack[] = [];
    for (let i = 0; i < idleClip.tracks.length; i++) {
      const src = idleClip.tracks[i];
      if (src.name.endsWith('.scale')) continue;
      const boneName = extractTrackBoneName(src.name);
      if (isLowerBodyBone(boneName)) continue;
      const cloned = src.clone();
      cloned.setInterpolation(THREE.InterpolateLinear);
      refTracks.push(cloned);
    }
    if (refTracks.length > 0) {
      refClip = new THREE.AnimationClip('idle_upper_ref', idleClip.duration, refTracks);
    }
  }

  THREE.AnimationUtils.makeClipAdditive(upperClip, 0, refClip, 30);
  return upperClip;
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

export function computeFourWayLocoWeights(
  localMoveX: number,
  localMoveZ: number,
  moveBlend: number,
  jumpBlend: number
): FourWayLocoWeights {
  const safeMoveX = Number.isFinite(localMoveX) ? localMoveX : 0;
  const safeMoveZ = Number.isFinite(localMoveZ) ? localMoveZ : 0;
  const clampedMove = clampUnit(moveBlend);
  const jump = clampUnit(jumpBlend);
  const groundScale = 1 - jump;

  let runFwd = 0;
  let runBack = 0;
  let runLeft = 0;
  let runRight = 0;
  const rawMag = Math.hypot(safeMoveX, safeMoveZ);
  if (rawMag > 1e-4 && clampedMove > 0.001 && groundScale > 0) {
    const absMax = Math.max(Math.abs(safeMoveX), Math.abs(safeMoveZ));
    const sx = safeMoveX / absMax;
    const sz = safeMoveZ / absMax;
    const cf = Math.max(0, sz);
    const cb = Math.max(0, -sz);
    const cl = Math.max(0, sx);
    const cr = Math.max(0, -sx);
    const sum = cf + cb + cl + cr;
    if (sum > 1e-5) {
      const factor = (clampedMove * groundScale) / sum;
      runFwd = cf * factor;
      runBack = cb * factor;
      runLeft = cl * factor;
      runRight = cr * factor;
    }
  }
  const locoSum = runFwd + runBack + runLeft + runRight;
  const idle = Math.max(0, groundScale - locoSum);
  return { idle, runFwd, runBack, runLeft, runRight, jump };
}

export function resolveDeathClipName(
  localHitX: number,
  localHitZ: number,
  isLaunch: boolean,
  availableClips: ReadonlySet<string>
): EnemyDeathVariant {
  let desired: EnemyDeathVariant;
  if (isLaunch) {
    desired = 'death_launch';
  } else if (Math.abs(localHitZ) >= Math.abs(localHitX)) {
    desired = localHitZ <= 0 ? 'death_front' : 'death_back';
  } else {
    desired = localHitX < 0 ? 'death_left' : 'death_right';
  }
  return availableClips.has(desired) ? desired : 'death';
}

export function stepDampedSpring(
  value: number,
  vel: number,
  stiffness: number,
  damping: number,
  dt: number
): [number, number] {
  const accel = -stiffness * value - damping * vel;
  const nextVel = vel + accel * dt;
  const nextVal = value + nextVel * dt;
  return [nextVal, nextVel];
}

function padSkinnedBounds(root: THREE.Object3D): void {
  root.traverse((obj) => {
    if (obj instanceof THREE.SkinnedMesh) {
      obj.geometry.computeBoundingSphere();
      if (obj.geometry.boundingSphere) {
        obj.geometry.boundingSphere.center.set(0, 40, 0);
        obj.geometry.boundingSphere.radius = Math.max(obj.geometry.boundingSphere.radius * 1.45, 72);
      }
    }
  });
}

function loadClassAsset(classId: EnemyClassId, config: AssetBundleConfig): Promise<boolean> {
  if (loadedAssets.has(classId)) return Promise.resolve(true);
  const existing = loadingPromises.get(classId);
  if (existing) return existing;

  const loader = getLoader();
  const promise = Promise.all([loader.loadAsync(config.actorUrl), loader.loadAsync(config.weaponUrl)])
    .then(([actorGltf, weaponGltf]) => {
      padSkinnedBounds(actorGltf.scene);
      const clips = new Map<string, THREE.AnimationClip>();
      for (const clip of actorGltf.animations) {
        clips.set(clip.name, clip);
      }
      const additiveRecoilClip = buildAdditiveUpperRecoilClip(
        clips.get('fire_recoil'),
        clips.get('idle')
      );
      weaponGltf.scene.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.castShadow = false;
          obj.receiveShadow = false;
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const mat of mats) {
            if (mat) mat.userData.shared = true;
          }
        }
      });
      loadedAssets.set(classId, {
        actorScene: actorGltf.scene,
        clips,
        additiveRecoilClip,
        weaponScene: weaponGltf.scene,
      });
      return true;
    })
    .catch(() => {
      loadingPromises.delete(classId);
      return false;
    });

  loadingPromises.set(classId, promise);
  return promise;
}

export function preloadEnemyGlbAsset(classId: EnemyClassId): Promise<boolean> {
  return loadClassAsset(classId, CLASS_ASSET_CONFIGS[classId]);
}

export async function preloadEnemyGlbAssets(classes: readonly EnemyClassId[] = allClasses): Promise<void> {
  await Promise.all(classes.map(preloadEnemyGlbAsset));
}

export async function prefetchLaterEnemyWaves(): Promise<void> {
  await preloadEnemyGlbAsset('pyro');
  await preloadEnemyGlbAssets(['medic', 'demoman']);
  await preloadEnemyGlbAsset('heavy');
}

export function hasEnemyGlbAsset(classId: EnemyClassId): boolean {
  return loadedAssets.has(classId);
}

export interface GlbRigBuildHooks {
  height: number;
  createHealthBar: (height: number) => { group: THREE.Group; fill: THREE.Mesh };
  createMuzzleGlow: (pos: [number, number, number], color: number) => THREE.Mesh;
  populateAltWeapons: (
    primary: THREE.Group,
    secondary: THREE.Group,
    melee: THREE.Group,
    glbSlot: EnemyWeaponSlot
  ) => void;
  styleActorMaterial: (mat: THREE.MeshStandardMaterial) => void;
  styleWeaponMaterial: (mat: THREE.MeshStandardMaterial) => void;
}

function findBoneByNames(root: THREE.Object3D, names: string[]): THREE.Object3D | null {
  for (let i = 0; i < names.length; i++) {
    const found = root.getObjectByName(names[i]);
    if (found) return found;
  }
  return null;
}

function isDescendantOf(node: THREE.Object3D, ancestor: THREE.Object3D): boolean {
  let cur: THREE.Object3D | null = node.parent;
  while (cur) {
    if (cur === ancestor) return true;
    cur = cur.parent;
  }
  return false;
}

function composeActorDelta(pitchRad: number, yawRad: number, rollRad: number, out: THREE.Quaternion): void {
  out.identity();
  if (Math.abs(yawRad) > 1e-5) {
    _qYaw.setFromAxisAngle(_axisY, yawRad);
    out.multiply(_qYaw);
  }
  if (Math.abs(pitchRad) > 1e-5) {
    _qPitch.setFromAxisAngle(_axisX, -pitchRad);
    out.multiply(_qPitch);
  }
  if (Math.abs(rollRad) > 1e-5) {
    _qRoll.setFromAxisAngle(_axisZ, rollRad);
    out.multiply(_qRoll);
  }
}

function applyActorSpaceRotation(
  bone: THREE.Object3D,
  actorWorldQuatInv: THREE.Quaternion,
  deltaInActor: THREE.Quaternion
): void {
  const parent = bone.parent;
  if (!parent) return;
  parent.getWorldQuaternion(_qParentWorld);
  _qParentInActor.copy(actorWorldQuatInv).multiply(_qParentWorld);
  _qParentInActorInv.copy(_qParentInActor).invert();
  _qLocalDelta.copy(_qParentInActorInv).multiply(deltaInActor).multiply(_qParentInActor);
  bone.quaternion.premultiply(_qLocalDelta);
}

function solveTwoBoneIk(chain: ArmChain, weaponSocket: THREE.Object3D): void {
  _vTargetWorld.copy(chain.gripLocalPos).applyMatrix4(weaponSocket.matrixWorld);
  chain.upper.getWorldPosition(_vA);
  chain.forearm.getWorldPosition(_vB);
  chain.hand.getWorldPosition(_vC);

  if (_vC.distanceToSquared(_vTargetWorld) < 0.0064) return;

  _vAB.subVectors(_vB, _vA);
  _vBC.subVectors(_vC, _vB);
  const len1 = _vAB.length();
  const len2 = _vBC.length();
  if (len1 < 0.5 || len2 < 0.5) return;

  _vAT.subVectors(_vTargetWorld, _vA);
  const rawDist = _vAT.length();
  if (rawDist < 0.1) return;
  const minDist = Math.abs(len1 - len2) + 0.5;
  const maxDist = (len1 + len2) * 0.992;
  const d = Math.max(minDist, Math.min(maxDist, rawDist));

  _vAT.multiplyScalar(1 / rawDist);
  _vABUnit.copy(_vAB).multiplyScalar(1 / len1);

  _vPole.copy(_vABUnit).addScaledVector(_vAT, -_vABUnit.dot(_vAT));
  if (_vPole.lengthSq() < 1e-5) {
    _vPlaneNormal.crossVectors(_vAT, _axisY);
    if (_vPlaneNormal.lengthSq() < 1e-5) _vPlaneNormal.set(1, 0, 0);
    _vPole.crossVectors(_vPlaneNormal, _vAT);
  }
  _vPole.normalize();

  const cosAlpha = Math.max(-1, Math.min(1, (len1 * len1 + d * d - len2 * len2) / (2 * len1 * d)));
  const sinAlpha = Math.sqrt(Math.max(0, 1 - cosAlpha * cosAlpha));
  _vDesiredAB.copy(_vAT).multiplyScalar(cosAlpha).addScaledVector(_vPole, sinAlpha).normalize();

  _qIkStep.setFromUnitVectors(_vABUnit, _vDesiredAB);
  if (chain.upper.parent) {
    chain.upper.parent.getWorldQuaternion(_qParentWorld);
    _qParentInv.copy(_qParentWorld).invert();
    _qLocalDelta.copy(_qParentInv).multiply(_qIkStep).multiply(_qParentWorld);
    chain.upper.quaternion.premultiply(_qLocalDelta);
    chain.upper.updateMatrixWorld(true);
  }

  chain.forearm.getWorldPosition(_vB);
  chain.hand.getWorldPosition(_vC);
  _vBC.subVectors(_vC, _vB);
  _vBT.subVectors(_vTargetWorld, _vB);
  const bcLen = _vBC.length();
  const btLen = _vBT.length();
  if (bcLen < 0.1 || btLen < 0.1) return;
  _vBC.multiplyScalar(1 / bcLen);
  _vBT.multiplyScalar(1 / btLen);

  _qIkStep.setFromUnitVectors(_vBC, _vBT);
  if (chain.forearm.parent) {
    chain.forearm.parent.getWorldQuaternion(_qParentWorld);
    _qParentInv.copy(_qParentWorld).invert();
    _qLocalDelta.copy(_qParentInv).multiply(_qIkStep).multiply(_qParentWorld);
    chain.forearm.quaternion.premultiply(_qLocalDelta);
    chain.forearm.updateMatrixWorld(true);
  }
}

interface ClassAimCorrection {
  torsoYaw: number;
  headCounterYaw: number;
  pitchBias: number;
}

const CLASS_AIM_CORRECTION: Record<EnemyClassId, ClassAimCorrection> = {
  scout: { torsoYaw: 0, headCounterYaw: 0, pitchBias: 0 },
  soldier: { torsoYaw: -0.05, headCounterYaw: 0.05, pitchBias: -0.04 },
  pyro: { torsoYaw: -0.94, headCounterYaw: 0.91, pitchBias: 0.04 },
  demoman: { torsoYaw: -0.85, headCounterYaw: 0.6, pitchBias: 0.02 },
  heavy: { torsoYaw: -0.91, headCounterYaw: 0.28, pitchBias: 0.15 },
  medic: { torsoYaw: -1.0, headCounterYaw: 0.96, pitchBias: 0.14 },
};

const CLASS_STRIDE_HU: Record<EnemyClassId, number> = {
  scout: 185,
  soldier: 148,
  pyro: 160,
  demoman: 156,
  heavy: 136,
  medic: 168,
};

const DEATH_CLIP_NAMES: ReadonlyArray<EnemyDeathVariant> = [
  'death_front',
  'death_back',
  'death_left',
  'death_right',
  'death_launch',
  'death',
];

const LOCO_CLIP_NAMES = ['run_fwd', 'run_back', 'run_left', 'run_right'] as const;

function createSkelController(
  classId: EnemyClassId,
  root: THREE.Object3D,
  clips: Map<string, THREE.AnimationClip>,
  additiveRecoilClip: THREE.AnimationClip | null,
  socketName: string
): EnemySkelAnimController {
  const mixer = new THREE.AnimationMixer(root);
  const actions = new Map<string, THREE.AnimationAction>();

  for (const [name, clip] of clips.entries()) {
    if (name === 'fire_recoil' && additiveRecoilClip) continue;
    const action = mixer.clipAction(clip);
    if (name === 'death' || name.startsWith('death_')) {
      action.setLoop(THREE.LoopOnce, 1);
      action.clampWhenFinished = true;
    } else if (name === 'fire_recoil') {
      action.setLoop(THREE.LoopOnce, 1);
      action.clampWhenFinished = false;
    } else {
      action.setLoop(THREE.LoopRepeat, Infinity);
    }
    actions.set(name, action);
  }

  const availableClipNames = new Set(actions.keys());

  const idleAction = actions.get('idle') ?? null;
  const jumpAction = actions.get('jump_tuck') ?? null;
  const runFwdAction = actions.get('run_fwd') ?? null;
  const runBackAction = actions.get('run_back') ?? null;
  const runLeftAction = actions.get('run_left') ?? null;
  const runRightAction = actions.get('run_right') ?? null;
  const hasFourWayLocomotion = Boolean(
    idleAction && runFwdAction && runBackAction && runLeftAction && runRightAction
  );
  const classStrideHu = CLASS_STRIDE_HU[classId] ?? 156;

  let additiveRecoilAction: THREE.AnimationAction | null = null;
  if (additiveRecoilClip) {
    additiveRecoilAction = mixer.clipAction(additiveRecoilClip);
    additiveRecoilAction.blendMode = THREE.AdditiveAnimationBlendMode;
    additiveRecoilAction.setLoop(THREE.LoopOnce, 1);
    additiveRecoilAction.clampWhenFinished = false;
  }

  const pelvisBone = findBoneByNames(root, ['pelvis']);
  const spineBone = findBoneByNames(root, ['spine']);
  const chestBone = findBoneByNames(root, ['chest']);
  const neckBone = findBoneByNames(root, ['neck']);
  const headBone = findBoneByNames(root, ['head']);
  const weaponSocket = findBoneByNames(root, [socketName]);
  const propGripBone = findBoneByNames(root, ['prop.grip', 'propgrip']);
  const propSpinBone = findBoneByNames(root, ['prop.spin', 'propspin']);
  const upperArmL = findBoneByNames(root, ['upper_arm_L', 'upper_arm.L', 'upper_armL']);
  const forearmL = findBoneByNames(root, ['forearm_L', 'forearm.L', 'forearmL']);
  const handL = findBoneByNames(root, ['hand_L', 'hand.L', 'handL']);
  const upperArmR = findBoneByNames(root, ['upper_arm_R', 'upper_arm.R', 'upper_armR']);
  const forearmR = findBoneByNames(root, ['forearm_R', 'forearm.R', 'forearmR']);
  const handR = findBoneByNames(root, ['hand_R', 'hand.R', 'handR']);

  const weaponUnderChest = Boolean(weaponSocket && chestBone && isDescendantOf(weaponSocket, chestBone));
  const couplePropGrip = Boolean(!weaponUnderChest && propGripBone && chestBone);
  const boostArmPitch = Boolean(weaponUnderChest && classId === 'medic' && upperArmR);

  const snapshotBones: BoneSnapshot[] = [];
  const seen = new Set<THREE.Object3D>();
  const registerBone = (bone: THREE.Object3D | null): void => {
    if (!bone || seen.has(bone)) return;
    seen.add(bone);
    snapshotBones.push({
      bone,
      pos: bone.position.clone(),
      quat: bone.quaternion.clone(),
    });
  };
  registerBone(pelvisBone);
  registerBone(spineBone);
  registerBone(chestBone);
  registerBone(neckBone);
  registerBone(headBone);
  registerBone(propGripBone);
  registerBone(propSpinBone);
  registerBone(upperArmL);
  registerBone(forearmL);
  registerBone(handL);
  if (couplePropGrip || boostArmPitch) {
    registerBone(upperArmR);
    registerBone(forearmR);
    registerBone(handR);
  }

  let currentBase: EnemySkelAnimState | null = null;
  let wasRecoiling = false;
  let deathStarted = false;
  let selectedDeathVariant: EnemyDeathVariant = 'death';
  let hasSnapshot = false;

  let locoPhase = 0;
  let smoothedMoveX = 0;
  let smoothedMoveZ = 0;
  let smoothedMoveBlend = 0;
  let smoothedJumpBlend = 0;

  let smoothedAimPitch = 0;
  let smoothedAimYaw = 0;
  let smoothedStrafeBank = 0;
  let smoothedFwdLean = 0;
  let flinchPitch = 0;
  let flinchPitchVel = 0;
  let flinchRoll = 0;
  let flinchRollVel = 0;
  let flinchYaw = 0;
  let flinchYawVel = 0;
  let landDip = 0;
  let landDipVel = 0;
  let propSpinAngle = 0;

  let offHandIk: ArmChain | null = null;
  let mainHandIk: ArmChain | null = null;

  const restoreSnapshots = (): void => {
    if (!hasSnapshot) return;
    for (let i = 0; i < snapshotBones.length; i++) {
      const s = snapshotBones[i];
      s.bone.position.copy(s.pos);
      s.bone.quaternion.copy(s.quat);
    }
  };

  const captureSnapshots = (): void => {
    for (let i = 0; i < snapshotBones.length; i++) {
      const s = snapshotBones[i];
      s.pos.copy(s.bone.position);
      s.quat.copy(s.bone.quaternion);
    }
    hasSnapshot = true;
  };

  const activateBase = (state: EnemySkelAnimState, fadeSec: number): void => {
    const nextAction = actions.get(state) ?? actions.get('idle');
    if (!nextAction) return;
    if (currentBase && currentBase !== state) {
      const prevAction = actions.get(currentBase);
      if (prevAction && prevAction !== nextAction) {
        prevAction.fadeOut(fadeSec);
      }
    }
    nextAction.enabled = true;
    nextAction.setEffectiveWeight(1);
    if (!nextAction.isRunning()) {
      nextAction.reset();
      nextAction.fadeIn(fadeSec);
      nextAction.play();
    } else if (currentBase !== state) {
      nextAction.fadeIn(fadeSec);
    }
    currentBase = state;
  };

  const initIkAnchors = (): void => {
    if (!weaponSocket) return;
    root.updateMatrixWorld(true);
    if (upperArmL && forearmL && handL) {
      handL.getWorldPosition(_vC);
      const localPos = weaponSocket.worldToLocal(_vC.clone());
      if (classId === 'scout') {
        localPos.x += 0.12;
        localPos.y -= 0.15;
        localPos.z -= 0.18;
      } else if (classId === 'demoman') {
        localPos.x -= 0.45;
        localPos.y += 4.2;
        localPos.z -= 4.45;
      } else if (classId === 'heavy') {
        localPos.x -= 1.6;
        localPos.y -= 1.6;
        localPos.z -= 2.2;
      }
      offHandIk = { upper: upperArmL, forearm: forearmL, hand: handL, gripLocalPos: localPos };
    }
    if (couplePropGrip && upperArmR && forearmR && handR) {
      handR.getWorldPosition(_vC);
      const localPos = weaponSocket.worldToLocal(_vC.clone());
      mainHandIk = { upper: upperArmR, forearm: forearmR, hand: handR, gripLocalPos: localPos };
    }
  };

  const reset = (): void => {
    restoreSnapshots();
    mixer.stopAllAction();
    currentBase = null;
    wasRecoiling = false;
    deathStarted = false;
    selectedDeathVariant = 'death';
    hasSnapshot = false;
    locoPhase = 0;
    smoothedMoveX = 0;
    smoothedMoveZ = 0;
    smoothedMoveBlend = 0;
    smoothedJumpBlend = 0;
    smoothedAimPitch = 0;
    smoothedAimYaw = 0;
    smoothedStrafeBank = 0;
    smoothedFwdLean = 0;
    flinchPitch = 0;
    flinchPitchVel = 0;
    flinchRoll = 0;
    flinchRollVel = 0;
    flinchYaw = 0;
    flinchYawVel = 0;
    landDip = 0;
    landDipVel = 0;
    propSpinAngle = 0;
    if (hasFourWayLocomotion && idleAction) {
      idleAction.enabled = true;
      idleAction.reset();
      idleAction.setEffectiveWeight(1);
      idleAction.setEffectiveTimeScale(1);
      idleAction.play();
      for (let i = 0; i < LOCO_CLIP_NAMES.length; i++) {
        const act = actions.get(LOCO_CLIP_NAMES[i]);
        if (act) {
          act.reset();
          act.setEffectiveTimeScale(0);
          act.setEffectiveWeight(0);
          act.enabled = false;
          act.play();
        }
      }
      if (jumpAction) {
        jumpAction.reset();
        jumpAction.setEffectiveWeight(0);
        jumpAction.enabled = false;
        jumpAction.play();
      }
      currentBase = 'idle';
    } else {
      activateBase('idle', 0);
    }
    mixer.update(0);
    captureSnapshots();
    if (!offHandIk) {
      initIkAnchors();
    }
  };

  reset();

  const triggerHitFlinch = (localDirX: number, localDirZ: number, strength: number): void => {
    const s = Math.max(0.15, Math.min(1.4, strength));
    flinchPitchVel = Math.max(-7.5, Math.min(7.5, flinchPitchVel - localDirZ * 5.2 * s));
    flinchRollVel = Math.max(-6.5, Math.min(6.5, flinchRollVel - localDirX * 4.4 * s));
    flinchYawVel = Math.max(-5.5, Math.min(5.5, flinchYawVel + localDirX * 3.1 * s));
  };

  const triggerLanding = (impactStrength: number): void => {
    const s = Math.max(0.2, Math.min(1.2, impactStrength));
    landDipVel = Math.min(landDipVel, -42 * s);
  };

  const triggerDeath = (localHitX: number, localHitZ: number, isLaunch: boolean): void => {
    selectedDeathVariant = resolveDeathClipName(localHitX, localHitZ, isLaunch, availableClipNames);
  };

  const setBlendedActionWeight = (
    action: THREE.AnimationAction | null,
    weight: number,
    phase?: number
  ): void => {
    if (!action) return;
    if (weight < 0.001) {
      action.setEffectiveWeight(0);
      action.enabled = false;
      return;
    }
    action.enabled = true;
    action.setEffectiveWeight(weight);
    if (phase !== undefined) {
      action.setEffectiveTimeScale(0);
      const dur = action.getClip().duration;
      action.time = dur > 1e-5 ? phase * dur : 0;
    } else {
      action.setEffectiveTimeScale(1);
    }
    if (!action.isRunning()) {
      action.play();
    }
  };

  const update = (input: EnemySkelAnimInput): void => {
    const safeDt = Math.min(0.05, Math.max(0, input.dt));
    restoreSnapshots();

    if (input.state === 'death') {
      if (!deathStarted) {
        deathStarted = true;
        additiveRecoilAction?.fadeOut(0.06);
        const deathName = actions.has(selectedDeathVariant) ? selectedDeathVariant : 'death';
        const deathAction = actions.get(deathName) ?? actions.get('death');
        if (deathAction) {
          for (const [name, act] of actions.entries()) {
            if (name !== deathName) act.fadeOut(0.08);
          }
          for (let i = 0; i < DEATH_CLIP_NAMES.length; i++) {
            const dn = DEATH_CLIP_NAMES[i];
            if (dn !== deathName) {
              const otherDeath = actions.get(dn);
              if (otherDeath) {
                otherDeath.setEffectiveWeight(0);
                otherDeath.enabled = false;
              }
            }
          }
          deathAction.enabled = true;
          deathAction.reset();
          deathAction.setEffectiveWeight(1);
          deathAction.setEffectiveTimeScale(1);
          deathAction.play();
        }
      }
      mixer.update(safeDt);
      captureSnapshots();
      return;
    }

    if (hasFourWayLocomotion && idleAction && runFwdAction && runBackAction && runLeftAction && runRightAction) {
      const moveAlpha = 1 - Math.exp(-15 * safeDt);
      const jumpAlpha = 1 - Math.exp(-16 * safeDt);
      const targetMoveX = input.state === 'run' ? Math.max(-1.25, Math.min(1.25, input.localMoveX)) : 0;
      const targetMoveZ = input.state === 'run' ? Math.max(-1.25, Math.min(1.25, input.localMoveZ)) : 0;
      smoothedMoveX += (targetMoveX - smoothedMoveX) * moveAlpha;
      smoothedMoveZ += (targetMoveZ - smoothedMoveZ) * moveAlpha;

      const rawMag = Math.hypot(smoothedMoveX, smoothedMoveZ);
      const targetMoveBlend = input.state === 'run' ? Math.max(0.18, Math.min(1, rawMag)) : 0;
      smoothedMoveBlend += (targetMoveBlend - smoothedMoveBlend) * moveAlpha;

      const targetJump = input.state === 'jump_tuck' && jumpAction ? 1 : 0;
      smoothedJumpBlend += (targetJump - smoothedJumpBlend) * jumpAlpha;
      const groundScale = 1 - smoothedJumpBlend;

      const effSpeed =
        input.horizSpeed !== undefined
          ? input.horizSpeed
          : Math.max(0, input.runTimeScale) * classStrideHu * 1.45;
      if (smoothedMoveBlend > 0.01 && groundScale > 0.01) {
        const strideRate = Math.max(0.55, Math.min(2.4, effSpeed / classStrideHu));
        locoPhase = (locoPhase + safeDt * strideRate) % 1;
      }

      const locoWeights = computeFourWayLocoWeights(
        smoothedMoveX,
        smoothedMoveZ,
        smoothedMoveBlend,
        smoothedJumpBlend
      );

      setBlendedActionWeight(idleAction, locoWeights.idle);
      setBlendedActionWeight(runFwdAction, locoWeights.runFwd, locoPhase);
      setBlendedActionWeight(runBackAction, locoWeights.runBack, locoPhase);
      setBlendedActionWeight(runLeftAction, locoWeights.runLeft, locoPhase);
      setBlendedActionWeight(runRightAction, locoWeights.runRight, locoPhase);
      setBlendedActionWeight(jumpAction, locoWeights.jump);

      const legacyRun = actions.get('run');
      if (legacyRun && legacyRun.enabled) {
        legacyRun.setEffectiveWeight(0);
        legacyRun.enabled = false;
      }
      currentBase = input.state;
    } else {
      if (currentBase !== input.state) {
        const fade = input.state === 'jump_tuck' || currentBase === 'jump_tuck' ? 0.1 : 0.14;
        activateBase(input.state, fade);
      }

      for (const [name, act] of actions.entries()) {
        if (name !== currentBase && act.getEffectiveWeight() < 0.001 && act.enabled) {
          act.enabled = false;
        }
      }

      const runAction = actions.get('run');
      if (runAction && input.state === 'run') {
        runAction.setEffectiveTimeScale(input.runTimeScale);
      }
    }

    if (input.fireKick > 0.78 && !wasRecoiling) {
      wasRecoiling = true;
      if (additiveRecoilAction) {
        additiveRecoilAction.enabled = true;
        additiveRecoilAction.reset();
        additiveRecoilAction.setEffectiveWeight(0.85);
        additiveRecoilAction.setEffectiveTimeScale(1);
        additiveRecoilAction.play();
      }
    } else if (input.fireKick < 0.42) {
      wasRecoiling = false;
    }

    mixer.update(safeDt);
    captureSnapshots();

    const aimAlpha = 1 - Math.exp(-14 * safeDt);
    const clampedAimPitch = Math.max(-0.52, Math.min(0.56, input.aimPitch));
    smoothedAimPitch += (clampedAimPitch - smoothedAimPitch) * aimAlpha;
    const clampedAimYaw = Math.max(-0.92, Math.min(0.92, input.aimYawDelta ?? 0));
    smoothedAimYaw += (clampedAimYaw - smoothedAimYaw) * aimAlpha;

    const bankAlpha = 1 - Math.exp(-10 * safeDt);
    const targetBank = Math.max(-0.14, Math.min(0.14, -input.localMoveX * 0.14));
    smoothedStrafeBank += (targetBank - smoothedStrafeBank) * bankAlpha;
    const rawMoveZ = input.state === 'run' ? Math.max(-1, Math.min(1, input.localMoveZ)) : 0;
    const targetFwdLean = rawMoveZ >= 0 ? rawMoveZ * 0.16 : rawMoveZ * 0.13;
    smoothedFwdLean += (targetFwdLean - smoothedFwdLean) * bankAlpha;

    [flinchPitch, flinchPitchVel] = stepDampedSpring(flinchPitch, flinchPitchVel, 210, 17, safeDt);
    [flinchRoll, flinchRollVel] = stepDampedSpring(flinchRoll, flinchRollVel, 210, 17, safeDt);
    [flinchYaw, flinchYawVel] = stepDampedSpring(flinchYaw, flinchYawVel, 190, 16, safeDt);
    [landDip, landDipVel] = stepDampedSpring(landDip, landDipVel, 260, 20, safeDt);

    flinchPitch = Math.max(-0.26, Math.min(0.26, flinchPitch));
    flinchRoll = Math.max(-0.22, Math.min(0.22, flinchRoll));
    flinchYaw = Math.max(-0.2, Math.min(0.2, flinchYaw));
    landDip = Math.max(-4.5, Math.min(1.5, landDip));

    if (propSpinBone && input.fireKick > 0.05) {
      propSpinAngle = (propSpinAngle + safeDt * 24 * Math.min(1, input.fireKick)) % (Math.PI * 2);
      _qDelta.setFromAxisAngle(_axisY, propSpinAngle);
      propSpinBone.quaternion.multiply(_qDelta);
    }

    const aimCorr = CLASS_AIM_CORRECTION[classId];
    const torsoPitch = smoothedAimPitch + aimCorr.pitchBias + smoothedFwdLean + flinchPitch;
    const headPitch = smoothedAimPitch - smoothedFwdLean * 0.85 + flinchPitch;
    const totalRoll = smoothedStrafeBank + flinchRoll;
    const dynamicYaw = smoothedAimYaw + flinchYaw;
    const baseTorsoYaw = aimCorr.torsoYaw;
    const baseHeadCounterYaw = aimCorr.headCounterYaw;
    const hasTorsoOverlay =
      Math.abs(torsoPitch) > 0.002 ||
      Math.abs(headPitch) > 0.002 ||
      Math.abs(totalRoll) > 0.002 ||
      Math.abs(dynamicYaw) > 0.002 ||
      Math.abs(baseTorsoYaw) > 0.002 ||
      Math.abs(baseHeadCounterYaw) > 0.002;
    const hasLandDip = Math.abs(landDip) > 0.02;

    if (!hasTorsoOverlay && !hasLandDip && !(additiveRecoilAction && additiveRecoilAction.isRunning())) {
      return;
    }

    root.updateMatrixWorld(true);
    root.getWorldQuaternion(_qActorWorld);
    _qActorWorldInv.copy(_qActorWorld).invert();

    if (hasLandDip && pelvisBone && pelvisBone.parent) {
      _vOffset.set(0, landDip, 0);
      pelvisBone.parent.getWorldQuaternion(_qParentWorld);
      _qParentInActor.copy(_qActorWorldInv).multiply(_qParentWorld);
      _qParentInActorInv.copy(_qParentInActor).invert();
      _vOffset.applyQuaternion(_qParentInActorInv);
      pelvisBone.position.add(_vOffset);
      pelvisBone.updateMatrixWorld(true);
    }

    if (hasTorsoOverlay) {
      if (spineBone) {
        composeActorDelta(
          torsoPitch * 0.35,
          baseTorsoYaw * 0.38 + dynamicYaw * 0.3,
          totalRoll * 0.45,
          _qDelta
        );
        applyActorSpaceRotation(spineBone, _qActorWorldInv, _qDelta);
        spineBone.updateMatrixWorld(true);
      }
      if (chestBone) {
        composeActorDelta(
          torsoPitch * 0.5,
          baseTorsoYaw * 0.62 + dynamicYaw * 0.4,
          totalRoll * 0.35,
          _qDelta
        );
        applyActorSpaceRotation(chestBone, _qActorWorldInv, _qDelta);
        chestBone.updateMatrixWorld(true);
      }
      if (neckBone) {
        composeActorDelta(
          headPitch * 0.075 - aimCorr.pitchBias * 0.42,
          baseHeadCounterYaw * 0.42 + dynamicYaw * 0.15,
          -smoothedStrafeBank * 0.2,
          _qDelta
        );
        applyActorSpaceRotation(neckBone, _qActorWorldInv, _qDelta);
        neckBone.updateMatrixWorld(true);
      }
      if (headBone) {
        composeActorDelta(
          headPitch * 0.075 - aimCorr.pitchBias * 0.43,
          baseHeadCounterYaw * 0.58 + dynamicYaw * 0.15,
          -smoothedStrafeBank * 0.3,
          _qDelta
        );
        applyActorSpaceRotation(headBone, _qActorWorldInv, _qDelta);
        headBone.updateMatrixWorld(true);
      }
      if (boostArmPitch && upperArmR && smoothedAimPitch + aimCorr.pitchBias > 0.02) {
        composeActorDelta((smoothedAimPitch + aimCorr.pitchBias) * 0.55, 0, 0, _qDelta);
        applyActorSpaceRotation(upperArmR, _qActorWorldInv, _qDelta);
        upperArmR.updateMatrixWorld(true);
      }

      if (couplePropGrip && propGripBone && chestBone) {
        _qYaw.setFromAxisAngle(_axisY, baseTorsoYaw + dynamicYaw * 0.7);
        _qPitch.setFromAxisAngle(_axisX, -(torsoPitch * 0.85));
        _qRoll.setFromAxisAngle(_axisZ, totalRoll * 0.8);
        _qTorsoCombined.copy(_qPitch).multiply(_qYaw).multiply(_qRoll);
        _mActorInv.copy(root.matrixWorld).invert();
        chestBone.getWorldPosition(_vPivotWorld).applyMatrix4(_mActorInv);
        propGripBone.getWorldPosition(_vGripWorld).applyMatrix4(_mActorInv);
        _vOffset.subVectors(_vGripWorld, _vPivotWorld).applyQuaternion(_qTorsoCombined);
        _vGripWorld.copy(_vPivotWorld).add(_vOffset);
        _vGripWorld.applyMatrix4(root.matrixWorld);
        if (propGripBone.parent) {
          propGripBone.parent.worldToLocal(_vGripWorld);
          propGripBone.position.copy(_vGripWorld);
        }
        applyActorSpaceRotation(propGripBone, _qActorWorldInv, _qTorsoCombined);
        propGripBone.updateMatrixWorld(true);
      }
    }

    if (weaponSocket) {
      weaponSocket.updateMatrixWorld(true);
      if (offHandIk) {
        solveTwoBoneIk(offHandIk, weaponSocket);
      }
      if (mainHandIk) {
        solveTwoBoneIk(mainHandIk, weaponSocket);
      }
    }
  };

  return {
    reset,
    update,
    triggerHitFlinch,
    triggerLanding,
    triggerDeath,
  };
}

export function createGlbEnemyModel(
  classId: EnemyClassId,
  hooks: GlbRigBuildHooks
): EnemyModelRig | null {
  const config = CLASS_ASSET_CONFIGS[classId];
  const asset = loadedAssets.get(classId);
  if (!config || !asset) return null;

  const group = new THREE.Group();
  const actorClone = SkeletonUtils.clone(asset.actorScene);
  group.add(actorClone);

  const hitFlashMeshes: THREE.Mesh[] = [];
  actorClone.traverse((obj) => {
    if (obj instanceof THREE.SkinnedMesh) {
      obj.castShadow = false;
      obj.receiveShadow = false;
      const srcMat = obj.material;
      if (srcMat instanceof THREE.MeshStandardMaterial) {
        const clonedMat = srcMat.clone();
        clonedMat.userData.shared = false;
        hooks.styleActorMaterial(clonedMat);
        obj.material = clonedMat;
        hitFlashMeshes.push(obj);
      }
    }
  });

  const weaponPrimary = new THREE.Group();
  const weaponSecondary = new THREE.Group();
  const weaponMelee = new THREE.Group();
  weaponSecondary.visible = false;
  weaponMelee.visible = false;

  const weaponClone = asset.weaponScene.clone(true);
  weaponClone.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.castShadow = false;
      obj.receiveShadow = false;
      if (obj.material instanceof THREE.MeshStandardMaterial && !obj.material.userData.northStarStyled) {
        obj.material.userData.northStarStyled = true;
        hooks.styleWeaponMaterial(obj.material);
      }
    }
  });
  const glbWeaponContainer =
    config.weaponSlot === 'secondary'
      ? weaponSecondary
      : config.weaponSlot === 'melee'
        ? weaponMelee
        : weaponPrimary;
  glbWeaponContainer.add(weaponClone);

  const muzzleGlow = hooks.createMuzzleGlow(config.muzzleLocalPos, config.muzzleColor);
  muzzleGlow.visible = false;
  glbWeaponContainer.add(muzzleGlow);

  hooks.populateAltWeapons(weaponPrimary, weaponSecondary, weaponMelee, config.weaponSlot);

  const socket = actorClone.getObjectByName(config.socketName);
  const weaponPivot = new THREE.Group();
  weaponPivot.add(weaponPrimary, weaponSecondary, weaponMelee);
  if (socket) {
    socket.add(weaponPivot);
  } else {
    group.add(weaponPivot);
  }

  const healthBar = hooks.createHealthBar(hooks.height);
  group.add(healthBar.group);

  const skelAnim = createSkelController(
    classId,
    actorClone,
    asset.clips,
    asset.additiveRecoilClip,
    config.socketName
  );

  const setWeaponSlot = (slot: EnemyWeaponSlot): void => {
    weaponPrimary.visible = slot === 'primary';
    weaponSecondary.visible = slot === 'secondary';
    weaponMelee.visible = slot === 'melee';
  };

  return {
    group,
    hitFlashMeshes,
    animParts: {
      leftLeg: new THREE.Group(),
      rightLeg: new THREE.Group(),
      leftArm: new THREE.Group(),
      rightArm: new THREE.Group(),
      torso: new THREE.Group(),
      weaponPivot,
      weaponPrimary,
      weaponSecondary,
      weaponMelee,
      muzzleGlow,
    },
    healthBarFill: healthBar.fill,
    healthBarGroup: healthBar.group,
    setWeaponSlot,
    skelAnim,
    isGlb: true,
  };
}

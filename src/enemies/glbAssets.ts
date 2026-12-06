import * as THREE from 'three';
import type { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { createGltfLoader } from '../utils/gltfLoader';
import type { EnemyClassId, EnemyWeaponSlot } from '../types';
import type { EnemyModelRig, EnemySkelAnimController, EnemySkelAnimState } from './models';

interface LoadedClassAsset {
  actorScene: THREE.Object3D;
  clips: Map<string, THREE.AnimationClip>;
  weaponScene: THREE.Object3D;
}

interface AssetBundleConfig {
  actorUrl: string;
  weaponUrl: string;
  socketName: string;
  muzzleLocalPos: [number, number, number];
  muzzleColor: number;
  weaponSlot: EnemyWeaponSlot;
}

const CLASS_ASSET_CONFIGS: Record<EnemyClassId, AssetBundleConfig> = {
  scout: {
    actorUrl: '/models/scout.glb',
    weaponUrl: '/models/scattergun.glb',
    socketName: 'weapon_R',
    muzzleLocalPos: [2.03, 23.82, -2.82],
    muzzleColor: 0xffd066,
    weaponSlot: 'primary',
  },
  soldier: {
    actorUrl: '/models/rocket_trooper.glb',
    weaponUrl: '/models/rocket_launcher.glb',
    socketName: 'weapon_R',
    muzzleLocalPos: [-1.54, -26.17, 10.92],
    muzzleColor: 0xffa83c,
    weaponSlot: 'primary',
  },
  pyro: {
    actorUrl: '/models/pyro.glb',
    weaponUrl: '/models/flamethrower.glb',
    socketName: 'weapon_R',
    muzzleLocalPos: [0.82, 28.81, 9.84],
    muzzleColor: 0xff7d28,
    weaponSlot: 'primary',
  },
  demoman: {
    actorUrl: '/models/demoman.glb',
    weaponUrl: '/models/grenade_launcher.glb',
    socketName: 'weapon_R',
    muzzleLocalPos: [-0.27, -21.25, 8.94],
    muzzleColor: 0xffb44c,
    weaponSlot: 'primary',
  },
  heavy: {
    actorUrl: '/models/heavy.glb',
    weaponUrl: '/models/minigun.glb',
    socketName: 'weapon_R',
    muzzleLocalPos: [17.0, -16.5, -0.32],
    muzzleColor: 0xffc24d,
    weaponSlot: 'primary',
  },
  medic: {
    actorUrl: '/models/medic.glb',
    weaponUrl: '/models/medigun.glb',
    socketName: 'weapon_R',
    muzzleLocalPos: [2.91, 15.5, -11.09],
    muzzleColor: 0x46dcff,
    weaponSlot: 'secondary',
  },
};

const loadedAssets = new Map<EnemyClassId, LoadedClassAsset>();
const loadingPromises = new Map<EnemyClassId, Promise<boolean>>();
const readyCallbacks: Array<(classId: EnemyClassId) => void> = [];

let sharedLoader: GLTFLoader | null = null;

function getLoader(): GLTFLoader {
  if (!sharedLoader) {
    sharedLoader = createGltfLoader();
  }
  return sharedLoader;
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
        weaponScene: weaponGltf.scene,
      });
      for (let i = 0; i < readyCallbacks.length; i++) {
        readyCallbacks[i](classId);
      }
      return true;
    })
    .catch(() => {
      loadingPromises.delete(classId);
      return false;
    });

  loadingPromises.set(classId, promise);
  return promise;
}

export function preloadEnemyGlbAssets(onReady?: (classId: EnemyClassId) => void): Promise<void> {
  if (onReady && !readyCallbacks.includes(onReady)) {
    readyCallbacks.push(onReady);
  }
  const tasks: Promise<boolean>[] = [];
  for (const [id, config] of Object.entries(CLASS_ASSET_CONFIGS) as Array<[EnemyClassId, AssetBundleConfig]>) {
    if (loadedAssets.has(id)) {
      onReady?.(id);
    } else {
      tasks.push(loadClassAsset(id, config));
    }
  }
  return Promise.all(tasks).then(() => undefined);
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

function createSkelController(
  root: THREE.Object3D,
  clips: Map<string, THREE.AnimationClip>
): EnemySkelAnimController {
  const mixer = new THREE.AnimationMixer(root);
  const actions = new Map<string, THREE.AnimationAction>();

  for (const [name, clip] of clips.entries()) {
    const action = mixer.clipAction(clip);
    if (name === 'fire_recoil') {
      action.setLoop(THREE.LoopOnce, 1);
      action.clampWhenFinished = false;
    } else if (name === 'death') {
      action.setLoop(THREE.LoopOnce, 1);
      action.clampWhenFinished = true;
    } else {
      action.setLoop(THREE.LoopRepeat, Infinity);
    }
    actions.set(name, action);
  }

  let currentBase: EnemySkelAnimState | null = null;
  let recoilRemaining = 0;
  let wasRecoiling = false;
  let deathStarted = false;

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

  const reset = (): void => {
    mixer.stopAllAction();
    currentBase = null;
    recoilRemaining = 0;
    wasRecoiling = false;
    deathStarted = false;
    activateBase('idle', 0);
    mixer.update(0);
  };

  reset();

  return {
    reset,
    update(state, dt, runTimeScale, fireKick) {
      const safeDt = Math.min(0.05, Math.max(0, dt));
      if (state === 'death') {
        if (!deathStarted) {
          deathStarted = true;
          const deathAction = actions.get('death');
          if (deathAction) {
            for (const [name, act] of actions.entries()) {
              if (name !== 'death') act.fadeOut(0.08);
            }
            deathAction.reset();
            deathAction.setEffectiveWeight(1);
            deathAction.setEffectiveTimeScale(1);
            deathAction.play();
          }
        }
        mixer.update(safeDt);
        return;
      }

      if (fireKick > 0.78 && !wasRecoiling) {
        wasRecoiling = true;
        const recoil = actions.get('fire_recoil');
        if (recoil) {
          recoilRemaining = recoil.getClip().duration;
          recoil.reset();
          recoil.setEffectiveWeight(1);
          recoil.setEffectiveTimeScale(1);
          recoil.play();
          if (currentBase) {
            actions.get(currentBase)?.fadeOut(0.04);
          }
        }
      } else if (fireKick < 0.42) {
        wasRecoiling = false;
      }

      if (recoilRemaining > 0) {
        recoilRemaining -= safeDt;
        if (recoilRemaining <= 0) {
          actions.get('fire_recoil')?.fadeOut(0.08);
          activateBase(state, 0.08);
        }
      } else if (currentBase !== state) {
        const fade = state === 'jump_tuck' || currentBase === 'jump_tuck' ? 0.1 : 0.14;
        activateBase(state, fade);
      }

      const runAction = actions.get('run');
      if (runAction && state === 'run') {
        runAction.setEffectiveTimeScale(runTimeScale);
      }

      mixer.update(safeDt);
    },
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
      obj.castShadow = true;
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

  const skelAnim = createSkelController(actorClone, asset.clips);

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

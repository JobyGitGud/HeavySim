import type { MinigunState } from '../types';

export const SHELL_POOL_SIZE = 24;
export const SHELL_GRAVITY = 6.8;
export const MUZZLE_WORLD_DISTANCE_HU = 36;
export const VIEWMODEL_MAX_DT = 0.1;
export const VIEWMODEL_HEAT_EMISSIVE_SCALE = 0.55;

export const VIEWMODEL_REST = Object.freeze({
  x: 0.135,
  y: -0.292,
  z: -0.44,
  pitch: 0.012,
  yaw: 0.145,
  roll: -0.015,
});

export type Vec3Tuple = [number, number, number];

export const VIEWMODEL_DEFAULT_EJECT_ORIGIN: readonly [number, number, number] = Object.freeze([
  0.13,
  -0.01,
  -0.02,
]);

export interface ViewmodelShellSlot {
  active: boolean;
  position: Vec3Tuple;
  velocity: Vec3Tuple;
  rotation: Vec3Tuple;
  angularVelocity: Vec3Tuple;
  age: number;
  maxAge: number;
}

export interface ViewmodelSimState {
  bobPhase: number;
  bobStrength: number;
  fireHeat: number;
  kickOffsetZ: number;
  kickPitch: number;
  rumbleTime: number;
  rumbleAmt: number;
  idleTime: number;
  flashRoll: number;
  flashScale: number;
  flashTongueScale: number;
  shellCursor: number;
  shellsDirty: boolean;
  shells: ViewmodelShellSlot[];
}

export interface ViewmodelStepInput {
  dt: number;
  minigunState: MinigunState;
  spinProgress: number;
  barrelAngle: number;
  muzzleFlashAlpha: number;
  moveSpeedRatio: number;
  isGrounded: boolean;
  didFireVolley: boolean;
  ejectOrigin?: readonly [number, number, number];
}

export interface ViewmodelMuzzleFlashOutput {
  visible: boolean;
  alpha: number;
  roll: number;
  scale: number;
  tongueScale: number;
  starOpacity: number;
  coreOpacity: number;
  tongueOpacity: number;
  lightIntensity: number;
}

export interface ViewmodelPoseOutput {
  position: Vec3Tuple;
  rotation: Vec3Tuple;
  barrelAngle: number;
  spinSmooth: number;
  sustainedPush: number;
  heatEmissiveIntensity: number;
  muzzleFlash: ViewmodelMuzzleFlashOutput;
  activeShellCount: number;
  shellsUpdated: boolean;
}

export interface ViewmodelSimSnapshot {
  bobPhase: number;
  bobStrength: number;
  fireHeat: number;
  kickOffsetZ: number;
  kickPitch: number;
  rumbleTime: number;
  rumbleAmt: number;
  idleTime: number;
  flashRoll: number;
  flashScale: number;
  flashTongueScale: number;
  shellCursor: number;
  shellsDirty: boolean;
  shells: ViewmodelShellSlot[];
}

function assertFinite(value: number, name: string): void {
  if (!Number.isFinite(value)) {
    throw new RangeError(`Expected finite ${name}, received ${value}`);
  }
}

function assertFiniteVec3(vec: readonly [number, number, number], name: string): void {
  assertFinite(vec[0], `${name}[0]`);
  assertFinite(vec[1], `${name}[1]`);
  assertFinite(vec[2], `${name}[2]`);
}

function nextRandom(random: () => number): number {
  const value = random();
  assertFinite(value, 'random()');
  return value;
}

function cloneVec3(vec: readonly [number, number, number]): Vec3Tuple {
  return [vec[0], vec[1], vec[2]];
}

function createInactiveShellSlot(): ViewmodelShellSlot {
  return {
    active: false,
    position: [0, 0, 0],
    velocity: [0, 0, 0],
    rotation: [0, 0, 0],
    angularVelocity: [0, 0, 0],
    age: 0,
    maxAge: 0,
  };
}

function cloneShellSlot(slot: ViewmodelShellSlot): ViewmodelShellSlot {
  return {
    active: slot.active,
    position: cloneVec3(slot.position),
    velocity: cloneVec3(slot.velocity),
    rotation: cloneVec3(slot.rotation),
    angularVelocity: cloneVec3(slot.angularVelocity),
    age: slot.age,
    maxAge: slot.maxAge,
  };
}

function validateShellSlot(slot: ViewmodelShellSlot, index: number): void {
  assertFiniteVec3(slot.position, `shells[${index}].position`);
  assertFiniteVec3(slot.velocity, `shells[${index}].velocity`);
  assertFiniteVec3(slot.rotation, `shells[${index}].rotation`);
  assertFiniteVec3(slot.angularVelocity, `shells[${index}].angularVelocity`);
  assertFinite(slot.age, `shells[${index}].age`);
  assertFinite(slot.maxAge, `shells[${index}].maxAge`);
}

export function createViewmodelSimState(): ViewmodelSimState {
  return {
    bobPhase: 0,
    bobStrength: 0,
    fireHeat: 0,
    kickOffsetZ: 0,
    kickPitch: 0,
    rumbleTime: 0,
    rumbleAmt: 0,
    idleTime: 0,
    flashRoll: 0,
    flashScale: 1,
    flashTongueScale: 1,
    shellCursor: 0,
    shellsDirty: false,
    shells: Array.from({ length: SHELL_POOL_SIZE }, createInactiveShellSlot),
  };
}

export function snapshotViewmodelSimState(state: ViewmodelSimState): ViewmodelSimSnapshot {
  return {
    bobPhase: state.bobPhase,
    bobStrength: state.bobStrength,
    fireHeat: state.fireHeat,
    kickOffsetZ: state.kickOffsetZ,
    kickPitch: state.kickPitch,
    rumbleTime: state.rumbleTime,
    rumbleAmt: state.rumbleAmt,
    idleTime: state.idleTime,
    flashRoll: state.flashRoll,
    flashScale: state.flashScale,
    flashTongueScale: state.flashTongueScale,
    shellCursor: state.shellCursor,
    shellsDirty: state.shellsDirty,
    shells: state.shells.map(cloneShellSlot),
  };
}

export function restoreViewmodelSimState(snapshot: ViewmodelSimSnapshot): ViewmodelSimState {
  assertFinite(snapshot.bobPhase, 'snapshot.bobPhase');
  assertFinite(snapshot.bobStrength, 'snapshot.bobStrength');
  assertFinite(snapshot.fireHeat, 'snapshot.fireHeat');
  assertFinite(snapshot.kickOffsetZ, 'snapshot.kickOffsetZ');
  assertFinite(snapshot.kickPitch, 'snapshot.kickPitch');
  assertFinite(snapshot.rumbleTime, 'snapshot.rumbleTime');
  assertFinite(snapshot.rumbleAmt, 'snapshot.rumbleAmt');
  assertFinite(snapshot.idleTime, 'snapshot.idleTime');
  assertFinite(snapshot.flashRoll, 'snapshot.flashRoll');
  assertFinite(snapshot.flashScale, 'snapshot.flashScale');
  assertFinite(snapshot.flashTongueScale, 'snapshot.flashTongueScale');

  if (
    !Number.isInteger(snapshot.shellCursor) ||
    snapshot.shellCursor < 0 ||
    snapshot.shellCursor >= SHELL_POOL_SIZE
  ) {
    throw new RangeError(
      `Expected integer snapshot.shellCursor in [0, ${SHELL_POOL_SIZE}), received ${snapshot.shellCursor}`
    );
  }
  if (snapshot.shells.length !== SHELL_POOL_SIZE) {
    throw new RangeError(
      `Expected snapshot.shells length ${SHELL_POOL_SIZE}, received ${snapshot.shells.length}`
    );
  }

  let hasActiveShell = false;
  const shells = snapshot.shells.map((slot, index) => {
    validateShellSlot(slot, index);
    if (slot.active) hasActiveShell = true;
    return cloneShellSlot(slot);
  });

  return {
    bobPhase: snapshot.bobPhase,
    bobStrength: snapshot.bobStrength,
    fireHeat: snapshot.fireHeat,
    kickOffsetZ: snapshot.kickOffsetZ,
    kickPitch: snapshot.kickPitch,
    rumbleTime: snapshot.rumbleTime,
    rumbleAmt: snapshot.rumbleAmt,
    idleTime: snapshot.idleTime,
    flashRoll: snapshot.flashRoll,
    flashScale: snapshot.flashScale,
    flashTongueScale: snapshot.flashTongueScale,
    shellCursor: snapshot.shellCursor,
    shellsDirty: snapshot.shellsDirty || hasActiveShell,
    shells,
  };
}

function spawnShellCasing(
  state: ViewmodelSimState,
  ejectOrigin: readonly [number, number, number],
  random: () => number
): void {
  const slot = state.shells[state.shellCursor];
  state.shellCursor = (state.shellCursor + 1) % SHELL_POOL_SIZE;

  slot.position[0] = ejectOrigin[0];
  slot.position[1] = ejectOrigin[1];
  slot.position[2] = ejectOrigin[2];

  slot.velocity[0] = 0.95 + nextRandom(random) * 0.5;
  slot.velocity[1] = 0.65 + nextRandom(random) * 0.4;
  slot.velocity[2] = -0.2 + nextRandom(random) * 0.24;

  slot.rotation[0] = nextRandom(random) * Math.PI;
  slot.rotation[1] = nextRandom(random) * Math.PI;
  slot.rotation[2] = Math.PI / 2 + (nextRandom(random) - 0.5) * 0.6;

  slot.angularVelocity[0] = (nextRandom(random) - 0.5) * 28;
  slot.angularVelocity[1] = (nextRandom(random) - 0.5) * 12;
  slot.angularVelocity[2] = (nextRandom(random) - 0.5) * 28;

  slot.age = 0;
  slot.maxAge = 0.42 + nextRandom(random) * 0.18;
  slot.active = true;
  state.shellsDirty = true;
}

function updateShells(
  state: ViewmodelSimState,
  dt: number
): { activeShellCount: number; shellsUpdated: boolean } {
  if (!state.shellsDirty) {
    return { activeShellCount: 0, shellsUpdated: false };
  }

  let activeShellCount = 0;
  for (let i = 0; i < SHELL_POOL_SIZE; i++) {
    const slot = state.shells[i];
    if (!slot.active) continue;

    slot.age += dt;
    if (slot.age >= slot.maxAge) {
      slot.active = false;
      continue;
    }

    activeShellCount += 1;
    slot.velocity[1] -= SHELL_GRAVITY * dt;
    slot.position[0] += slot.velocity[0] * dt;
    slot.position[1] += slot.velocity[1] * dt;
    slot.position[2] += slot.velocity[2] * dt;
    slot.rotation[0] += slot.angularVelocity[0] * dt;
    slot.rotation[1] += slot.angularVelocity[1] * dt;
    slot.rotation[2] += slot.angularVelocity[2] * dt;
  }

  state.shellsDirty = activeShellCount > 0;
  return { activeShellCount, shellsUpdated: true };
}

export function stepViewmodelSim(
  state: ViewmodelSimState,
  input: ViewmodelStepInput,
  random: () => number = Math.random
): ViewmodelPoseOutput {
  assertFinite(input.dt, 'dt');
  assertFinite(input.spinProgress, 'spinProgress');
  assertFinite(input.barrelAngle, 'barrelAngle');
  assertFinite(input.muzzleFlashAlpha, 'muzzleFlashAlpha');
  assertFinite(input.moveSpeedRatio, 'moveSpeedRatio');

  const ejectOrigin = input.ejectOrigin ?? VIEWMODEL_DEFAULT_EJECT_ORIGIN;
  assertFiniteVec3(ejectOrigin, 'ejectOrigin');

  const safeDt = Math.max(0, Math.min(input.dt, VIEWMODEL_MAX_DT));
  const spin = Math.max(0, Math.min(1, input.spinProgress));

  const targetBob = input.isGrounded ? Math.min(1, Math.max(0, input.moveSpeedRatio)) : 0;
  state.bobStrength += (targetBob - state.bobStrength) * (1 - Math.exp(-10 * safeDt));
  state.bobPhase += safeDt * (6.6 + state.bobStrength * 2.4);
  const revDamp = 1 - 0.55 * spin;
  const bobAmt = state.bobStrength * revDamp;
  const bobX = Math.cos(state.bobPhase) * 0.008 * bobAmt;
  const bobY = Math.abs(Math.sin(state.bobPhase)) * 0.0065 * bobAmt;
  const bobRoll = Math.cos(state.bobPhase) * 0.008 * bobAmt;

  state.idleTime += safeDt;
  const breathe = Math.sin(state.idleTime * 1.5) * 0.0014 * (1 - state.bobStrength);

  const spinSmooth = spin * spin * (3 - 2 * spin);
  const targetRumble =
    input.minigunState === 'firing' ? 1 : input.minigunState === 'spun_up' ? 0.28 : spin * 0.14;
  state.rumbleAmt += (targetRumble - state.rumbleAmt) * (1 - Math.exp(-14 * safeDt));
  state.rumbleTime += safeDt * (40 + 34 * spin);
  const rt = state.rumbleTime;
  const rumbleX = (Math.sin(rt * 1.31) + Math.sin(rt * 2.73) * 0.5) * 0.0018 * state.rumbleAmt;
  const rumbleY = (Math.cos(rt * 1.87) + Math.sin(rt * 3.11) * 0.5) * 0.0018 * state.rumbleAmt;
  const rumbleRoll = Math.sin(rt * 2.29) * 0.004 * state.rumbleAmt;

  if (input.minigunState === 'firing') {
    state.fireHeat = Math.min(1, state.fireHeat + safeDt * 0.45);
  } else {
    state.fireHeat = Math.max(0, state.fireHeat - safeDt * 0.6);
  }

  if (input.didFireVolley) {
    state.kickOffsetZ = Math.max(state.kickOffsetZ, 0.011);
    state.kickPitch = Math.max(state.kickPitch, 0.008);
    state.flashRoll = nextRandom(random) * Math.PI * 2;
    state.flashScale = 0.85 + nextRandom(random) * 0.32;
    state.flashTongueScale = 0.7 + nextRandom(random) * 0.55;
    spawnShellCasing(state, ejectOrigin, random);
  }

  const kickDecay = Math.exp(-24 * safeDt);
  state.kickOffsetZ *= kickDecay;
  state.kickPitch *= kickDecay;
  const sustainedPush = state.rumbleAmt * 0.0055;

  const baseX = VIEWMODEL_REST.x - spinSmooth * 0.018;
  const baseY = VIEWMODEL_REST.y + spinSmooth * 0.022;
  const baseZ = VIEWMODEL_REST.z - spinSmooth * 0.015 + state.kickOffsetZ + sustainedPush;

  const position: Vec3Tuple = [
    baseX + bobX + rumbleX,
    baseY - bobY + rumbleY + breathe,
    baseZ,
  ];
  const rotation: Vec3Tuple = [
    VIEWMODEL_REST.pitch - spinSmooth * 0.02 + state.kickPitch + rumbleY * 0.5 + breathe * 0.7,
    VIEWMODEL_REST.yaw - spinSmooth * 0.018,
    VIEWMODEL_REST.roll + spinSmooth * 0.015 + rumbleRoll + bobRoll,
  ];

  const flashVisible = input.muzzleFlashAlpha > 0.01;
  const flashAlpha = flashVisible ? Math.min(1, input.muzzleFlashAlpha) : 0;
  const muzzleFlash: ViewmodelMuzzleFlashOutput = {
    visible: flashVisible,
    alpha: flashAlpha,
    roll: state.flashRoll,
    scale: state.flashScale,
    tongueScale: state.flashTongueScale,
    starOpacity: flashVisible ? flashAlpha * 0.95 : 0,
    coreOpacity: flashVisible ? flashAlpha : 0,
    tongueOpacity: flashVisible ? flashAlpha * 0.85 : 0,
    lightIntensity: flashVisible ? flashAlpha * 0.55 : 0,
  };

  const { activeShellCount, shellsUpdated } = updateShells(state, safeDt);

  return {
    position,
    rotation,
    barrelAngle: input.barrelAngle,
    spinSmooth,
    sustainedPush,
    heatEmissiveIntensity: state.fireHeat * VIEWMODEL_HEAT_EMISSIVE_SCALE,
    muzzleFlash,
    activeShellCount,
    shellsUpdated,
  };
}

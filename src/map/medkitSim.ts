import { TF2 } from '../constants/tf2';
import type { MedkitPad } from '../types';

export const MEDKIT_PICKUP_RADIUS = 52;
export const MEDKIT_PICKUP_MAX_DY = 64;

const MEDKIT_PICKUP_RADIUS_SQ = MEDKIT_PICKUP_RADIUS * MEDKIT_PICKUP_RADIUS;

export type MedkitSimPad = Pick<
  MedkitPad,
  'id' | 'x' | 'y' | 'z' | 'available' | 'cooldownRemaining'
>;

export interface MedkitPadSnapshot {
  id: string;
  available: boolean;
  cooldownRemaining: number;
}

export type MedkitSimSnapshot = MedkitPadSnapshot[];

export type MedkitPickupResult = {
  pickedId: string;
  healedAmount: number;
  nextHp: number;
} | null;

function assertFiniteNumber(value: number, name: string): void {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`${name} must be a finite number`);
  }
}

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

export function resetMedkitPads(pads: readonly MedkitSimPad[]): void {
  for (let i = 0; i < pads.length; i++) {
    const pad = pads[i];
    pad.available = true;
    pad.cooldownRemaining = 0;
  }
}

export function stepMedkitCooldowns(pads: readonly MedkitSimPad[], dt: number): void {
  if (typeof dt !== 'number' || !Number.isFinite(dt) || dt < 0) {
    throw new RangeError('dt must be a finite non-negative number');
  }

  for (let i = 0; i < pads.length; i++) {
    const pad = pads[i];
    if (!pad.available) {
      pad.cooldownRemaining -= dt;
      if (pad.cooldownRemaining <= 0) {
        pad.cooldownRemaining = 0;
        pad.available = true;
      }
    }
  }
}

export function tryPickupMedkit(
  pads: readonly MedkitSimPad[],
  playerPos: { x: number; y: number; z: number },
  playerHp: number,
  maxHp: number = TF2.MAX_HP,
  healAmount: number = TF2.MEDKIT_HEAL,
  respawnSec: number = TF2.MEDKIT_RESPAWN_SEC
): MedkitPickupResult {
  if (playerPos === null || typeof playerPos !== 'object') {
    throw new RangeError('playerPos must be an object with finite coordinates');
  }
  assertFiniteNumber(playerPos.x, 'playerPos.x');
  assertFiniteNumber(playerPos.y, 'playerPos.y');
  assertFiniteNumber(playerPos.z, 'playerPos.z');
  assertFiniteNumber(playerHp, 'playerHp');
  assertFiniteNumber(maxHp, 'maxHp');
  assertFiniteNumber(healAmount, 'healAmount');
  assertFiniteNumber(respawnSec, 'respawnSec');

  if (maxHp <= 0) {
    throw new RangeError('maxHp must be greater than 0');
  }
  if (healAmount < 0) {
    throw new RangeError('healAmount must be non-negative');
  }
  if (respawnSec <= 0) {
    throw new RangeError('respawnSec must be greater than 0');
  }

  if (playerHp >= maxHp) {
    return null;
  }

  for (let i = 0; i < pads.length; i++) {
    const pad = pads[i];
    if (!pad.available) continue;

    const dx = playerPos.x - pad.x;
    const dz = playerPos.z - pad.z;
    const dy = Math.abs(playerPos.y - pad.y);
    if (dx * dx + dz * dz <= MEDKIT_PICKUP_RADIUS_SQ && dy <= MEDKIT_PICKUP_MAX_DY) {
      pad.available = false;
      pad.cooldownRemaining = respawnSec;
      const nextHp = normalizeZero(Math.min(maxHp, playerHp + healAmount));
      return {
        pickedId: pad.id,
        healedAmount: normalizeZero(nextHp - playerHp),
        nextHp,
      };
    }
  }

  return null;
}

export function captureMedkitSnapshot(pads: readonly MedkitSimPad[]): MedkitSimSnapshot {
  const snapshot: MedkitSimSnapshot = new Array(pads.length);
  for (let i = 0; i < pads.length; i++) {
    const pad = pads[i];
    snapshot[i] = {
      id: pad.id,
      available: pad.available,
      cooldownRemaining: normalizeZero(pad.cooldownRemaining),
    };
  }
  return snapshot;
}

export function restoreMedkitSnapshot(
  pads: readonly MedkitSimPad[],
  snapshot: MedkitSimSnapshot
): void {
  if (!Array.isArray(snapshot) || snapshot.length !== pads.length) {
    throw new RangeError('snapshot must be an array matching pads length');
  }

  const validatedAvailable = new Array<boolean>(pads.length);
  const validatedCooldown = new Array<number>(pads.length);

  for (let i = 0; i < pads.length; i++) {
    const entry = snapshot[i];
    if (entry === null || typeof entry !== 'object') {
      throw new RangeError(`snapshot[${i}] must be an object`);
    }
    if (typeof entry.id !== 'string' || entry.id !== pads[i].id) {
      throw new RangeError(`snapshot[${i}].id does not match pad id "${pads[i].id}"`);
    }
    if (typeof entry.available !== 'boolean') {
      throw new RangeError(`snapshot[${i}].available must be a boolean`);
    }
    if (
      typeof entry.cooldownRemaining !== 'number' ||
      !Number.isFinite(entry.cooldownRemaining) ||
      entry.cooldownRemaining < 0
    ) {
      throw new RangeError(`snapshot[${i}].cooldownRemaining must be a finite non-negative number`);
    }
    const isConsistent = entry.available
      ? entry.cooldownRemaining === 0
      : entry.cooldownRemaining > 0;
    if (!isConsistent) {
      throw new RangeError(
        `snapshot[${i}] has inconsistent available (${entry.available}) and cooldownRemaining (${entry.cooldownRemaining})`
      );
    }

    validatedAvailable[i] = entry.available;
    validatedCooldown[i] = normalizeZero(entry.cooldownRemaining);
  }

  for (let i = 0; i < pads.length; i++) {
    const pad = pads[i];
    pad.available = validatedAvailable[i];
    pad.cooldownRemaining = validatedCooldown[i];
  }
}

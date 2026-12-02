/**
 * Exact Team Fortress 2 (Source Engine) constants in Hammer Units (HU).
 * Coordinate space: Three.js right-handed Y-up (1 Three.js unit = 1 Hammer Unit).
 */
export const TF2 = {
  // === Source Engine Aiming ===
  M_YAW: 0.022, // degrees per mouse count (Source default)
  M_PITCH: 0.022, // degrees per mouse count (Source default)
  MAX_PITCH_DEG: 89,
  DEFAULT_SENSITIVITY: 1.75, // Dead-center of requested 1.5 - 2.0 range
  DEFAULT_FOV_DESIRED: 90, // TF2 fov_desired 90 (Hor+ from 4:3 -> 73.74 deg vertical)
  DEFAULT_VIEWMODEL_FOV: 70,

  // === Heavy Player Hull & Movement (HU, HU/s, HU/s^2) ===
  PLAYER_HALF_WIDTH: 24, // 48 HU total width/depth
  PLAYER_STAND_HEIGHT: 82,
  PLAYER_CROUCH_HEIGHT: 62,
  PLAYER_EYE_STAND: 68, // Heavy eye height
  PLAYER_EYE_CROUCH: 48,
  STEP_HEIGHT: 18, // Source sv_stepsize

  SPEED_WALK: 230, // Heavy unrevved forward/strafe (77%)
  SPEED_REVVED: 110, // Heavy spun-up forward/strafe (37%)
  SPEED_CROUCH: 76.67, // Heavy crouched speed
  BACKWARD_MULTIPLIER: 0.9, // Source backwards movement factor

  GRAVITY: 800, // sv_gravity
  JUMP_SPEED: 289, // Heavy jump impulse (~52 HU jump peak)
  ACCELERATE: 10, // sv_accelerate
  AIR_ACCELERATE: 10, // sv_airaccelerate
  AIR_WISH_CAP: 30, // Source air-strafe wishspeed cap
  FRICTION: 4, // sv_friction
  STOP_SPEED: 100, // sv_stopspeed

  // === Heavy Health & Sustain ===
  MAX_HP: 300,
  MAX_OVERHEAL_HP: 325,
  OVERHEAL_DECAY_PER_SEC: 4,
  HEAL_ON_HIT_PER_BULLET: 0.85, // Smooth reward for tracking accuracy (~12-28 HP/s on target)
  HEAL_ON_KILL: 18, // Mini-sandvich reward on kill
  MEDKIT_HEAL: 150, // Medium medkit (50% max HP)
  MEDKIT_RESPAWN_SEC: 15,

  // === Stock Minigun ("Sasha") ===
  MINIGUN_SPINUP_TIME: 0.87, // Exact TF2 spin-up time (seconds)
  MINIGUN_SPINDOWN_TIME: 0.87, // Exact TF2 spin-down time (seconds)
  MINIGUN_FIRE_INTERVAL: 0.1, // 10 volleys/second
  MINIGUN_BULLETS_PER_SHOT: 4, // 40 hitscan bullets/second
  MINIGUN_BASE_DAMAGE: 9, // 9 dmg/bullet at 512 HU (360 DPS)
  MINIGUN_MAX_RAMPUP: 1.5, // 13.5 dmg/bullet at point blank (540 DPS)
  MINIGUN_MIN_FALLOFF: 0.5, // 4.5 dmg/bullet at >= 1024 HU (180 DPS)
  MINIGUN_MID_DIST: 512, // Distance for 100% base damage
  MINIGUN_MAX_DIST: 1024, // Distance for 50% falloff floor
  MINIGUN_SPREAD_RATIO: 1 / 30, // 30:1 spread cone radius per distance (~1.91 deg half-angle)
  MINIGUN_RAMPUP_DURATION: 1.0, // 1s Love & War accuracy + damage ramp-up
  MINIGUN_INITIAL_DAMAGE_MULT: 0.55, // Starts at 55% dmg -> 100% over 1s firing/revving
  MINIGUN_INITIAL_SPREAD_MULT: 1.45, // Tightens from 1.45x -> 1.0x over 1s revving
  MINIGUN_MAX_RANGE: 4096,

  // === Arena Scale ===
  ARENA_HALF_SIZE: 840, // 1680 x 1680 HU arena
} as const;

/**
 * Exact Source Engine Hor+ vertical FOV conversion.
 * TF2's fov_desired is horizontal FOV at 4:3 aspect ratio.
 * At fov_desired = 90, returns 73.739795 deg vertical FOV (106.26 deg horizontal on 16:9).
 */
export function tf2DesiredFovToVerticalFov(fovDesired: number): number {
  const halfRad = (fovDesired * Math.PI) / 360;
  return (2 * Math.atan(Math.tan(halfRad) * (3 / 4)) * 180) / Math.PI;
}

/**
 * Compute exact TF2 Minigun per-bullet damage with distance ramp-up/falloff
 * and continuous spin/fire ramp-up multiplier.
 */
export function computeMinigunBulletDamage(
  distanceHU: number,
  fireRampFraction: number
): number {
  let distMult: number;
  if (distanceHU <= TF2.MINIGUN_MID_DIST) {
    const t = Math.max(0, Math.min(1, distanceHU / TF2.MINIGUN_MID_DIST));
    distMult = TF2.MINIGUN_MAX_RAMPUP + (1.0 - TF2.MINIGUN_MAX_RAMPUP) * t;
  } else {
    const t = Math.max(
      0,
      Math.min(1, (distanceHU - TF2.MINIGUN_MID_DIST) / (TF2.MINIGUN_MAX_DIST - TF2.MINIGUN_MID_DIST))
    );
    distMult = 1.0 + (TF2.MINIGUN_MIN_FALLOFF - 1.0) * t;
  }

  const rampMult =
    TF2.MINIGUN_INITIAL_DAMAGE_MULT +
    (1.0 - TF2.MINIGUN_INITIAL_DAMAGE_MULT) * Math.max(0, Math.min(1, fireRampFraction));

  return TF2.MINIGUN_BASE_DAMAGE * distMult * rampMult;
}

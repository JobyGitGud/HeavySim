import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { EnemyClassId, EnemyClassSpec, EnemyWeaponSlot } from '../types';
import { createGlbEnemyModel, hasEnemyGlbAsset, preloadEnemyGlbAssets } from './glbAssets';

export { hasEnemyGlbAsset, preloadEnemyGlbAssets };

export const ENEMY_SPECS: Record<EnemyClassId, EnemyClassSpec> = {
  scout: {
    id: 'scout',
    displayName: 'BLU SCOUT',
    maxHp: 125,
    moveSpeed: 400,
    height: 75,
    radius: 18,
    scoreValue: 100,
    accentColor: 0x56a3ff,
  },
  soldier: {
    id: 'soldier',
    displayName: 'BLU SOLDIER',
    maxHp: 200,
    moveSpeed: 240,
    height: 79,
    radius: 21,
    scoreValue: 175,
    accentColor: 0x3b7dd8,
  },
  pyro: {
    id: 'pyro',
    displayName: 'BLU PYRO',
    maxHp: 175,
    moveSpeed: 300,
    height: 77,
    radius: 20,
    scoreValue: 150,
    accentColor: 0xff8c3b,
  },
  demoman: {
    id: 'demoman',
    displayName: 'BLU DEMOMAN',
    maxHp: 175,
    moveSpeed: 280,
    height: 80,
    radius: 21,
    scoreValue: 160,
    accentColor: 0x6f8cff,
  },
  heavy: {
    id: 'heavy',
    displayName: 'BLU HEAVY',
    maxHp: 300,
    moveSpeed: 230,
    height: 83,
    radius: 24,
    scoreValue: 260,
    accentColor: 0x2a5fb5,
  },
  medic: {
    id: 'medic',
    displayName: 'BLU MEDIC',
    maxHp: 150,
    moveSpeed: 320,
    height: 81,
    radius: 19.5,
    scoreValue: 185,
    accentColor: 0x62d8ff,
  },
};

export interface EnemyAnimParts {
  leftLeg: THREE.Group;
  rightLeg: THREE.Group;
  leftArm: THREE.Group;
  rightArm: THREE.Group;
  torso: THREE.Group;
  weaponPivot: THREE.Group;
  weaponPrimary: THREE.Group;
  weaponSecondary: THREE.Group;
  weaponMelee: THREE.Group;
  muzzleGlow?: THREE.Mesh;
  shotFlash?: THREE.Mesh;
}

export type EnemySkelAnimState = 'idle' | 'run' | 'jump_tuck' | 'death';

export type EnemyDeathVariant =
  | 'death_front'
  | 'death_back'
  | 'death_left'
  | 'death_right'
  | 'death_launch'
  | 'death';

export interface EnemySkelAnimInput {
  state: EnemySkelAnimState;
  dt: number;
  runTimeScale: number;
  fireKick: number;
  shotSequence?: number;
  revSpin?: number;
  combatAim?: number;
  aimTarget?: THREE.Vector3;
  aimPitch: number;
  localMoveX: number;
  localMoveZ: number;
  aimYawDelta?: number;
  horizSpeed?: number;
}

export interface EnemySkelAnimController {
  update: (input: EnemySkelAnimInput) => void;
  triggerHitFlinch: (localDirX: number, localDirZ: number, strength: number) => void;
  triggerLanding: (impactStrength: number) => void;
  triggerDeath: (localHitX: number, localHitZ: number, isLaunch: boolean) => void;
  reset: () => void;
}

export interface EnemyModelRig {
  group: THREE.Group;
  hitFlashMeshes: THREE.Mesh[];
  animParts: EnemyAnimParts;
  healthBarFill: THREE.Mesh;
  healthBarGroup: THREE.Group;
  setWeaponSlot: (slot: EnemyWeaponSlot) => void;
  skelAnim?: EnemySkelAnimController;
  isGlb?: boolean;
}

/* ============================================================================
 * PERFORMANCE ARCHITECTURE
 * ----------------------------------------------------------------------------
 * Every class is sculpted ONCE (lazily, on first spawn) from smooth lathe /
 * capsule / sphere / torus / tube primitives. All parts of each animated rig
 * group (legs, arms, torso, weapon) are baked + merged per material into a
 * handful of shared BufferGeometries. Spawning an enemy therefore allocates
 * ZERO geometries: it only creates ~14-18 lightweight Mesh wrappers pointing
 * at the cached geometry, plus 2 cloned flash materials (uniform + skin).
 *
 * Colour variety comes from baked vertex colours multiplied with a few
 * globally cached painterly CanvasTextures, so the whole roster renders with
 * only 6 shared material types (cloth, skin, metal, matte, wood, glass).
 * ========================================================================== */

type V3 = [number, number, number];
type GroupKey = 'torso' | 'leftLeg' | 'rightLeg' | 'leftArm' | 'rightArm' | 'weapon' | 'weaponSecondary' | 'weaponMelee';
type MatKey = 'cloth' | 'skin' | 'metal' | 'matte' | 'wood' | 'glass';
type ColorSpec = number | ((x: number, y: number, z: number) => number);
type UVRect = [number, number, number, number];
type ProfileFn = (t: number) => number;

const TAU = Math.PI * 2;
const HEAD_ROWS = 12;
/** Clean skin swatch painted into the (hidden) under-chin cap of every face texture. */
const SKIN_SWATCH: UVRect = [0.012, 0.008, 0.12, 0.058];
/** Face-texture rect (u0, v0, u1, v1) for a sculpted facial feature spanning head-profile t0..t1. */
const faceRect = (u0: number, u1: number, t0: number, t1: number): UVRect => [
  u0,
  (t0 * HEAD_ROWS + 1) / (HEAD_ROWS + 2),
  u1,
  (t1 * HEAD_ROWS + 1) / (HEAD_ROWS + 2),
];

const C = {
  white: 0xffffff,
  neck: 0xd6b095,
  ear: 0xecceb8,
  bluShirt: 0x457ec9,
  bluMid: 0x356cb5,
  bluCoat: 0x2e5ca0,
  bluDark: 0x224173,
  bluNavy: 0x1e2e4f,
  bluSuit: 0x4e7cb8,
  bluSuitDark: 0x345588,
  khaki: 0xc4a46e,
  khakiDark: 0x8d744c,
  pantsGray: 0x5c6472,
  pantsDark: 0x4c5566,
  heavyPants: 0x555f70,
  vestSlate: 0x3e4d69,
  vestDark: 0x404652,
  leather: 0x845129,
  leatherDark: 0x49311d,
  boot: 0x2f2620,
  sole: 0x1c1917,
  black: 0x1f1e20,
  rubber: 0x2d2b29,
  sneaker: 0x2b3e60,
  sneakerSole: 0xebe5d8,
  sock: 0xf4efe4,
  olive: 0x626c42,
  oliveDark: 0x474f30,
  helmet: 0x56614c,
  gunmetal: 0x5e6772,
  steel: 0xaab2ba,
  darkSteel: 0x373c44,
  brass: 0xe8b243,
  copper: 0xcc763e,
  red: 0xc24030,
  yellow: 0xebb93f,
  bluMetal: 0x3d70cc,
  browHair: 0x614839,
};

/* ----------------------------------------------------------------------------
 * Small math helpers
 * ------------------------------------------------------------------------- */

const _v = (a: V3): THREE.Vector3 => new THREE.Vector3(a[0], a[1], a[2]);
const _t = (v: THREE.Vector3): V3 => [v.x, v.y, v.z];
const add3 = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const Z_AXIS = new THREE.Vector3(0, 0, 1);

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let r = Math.imul(s ^ (s >>> 15), 1 | s);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

/** Smooth (cosine-eased) profile through control points [t, radius]. */
function ctrlProfile(ctrl: Array<[number, number]>): ProfileFn {
  return (t: number) => {
    if (t <= ctrl[0][0]) return ctrl[0][1];
    for (let i = 1; i < ctrl.length; i++) {
      const [t1, r1] = ctrl[i];
      if (t <= t1) {
        const [t0, r0] = ctrl[i - 1];
        const k = (1 - Math.cos(Math.PI * ((t - t0) / (t1 - t0)))) * 0.5;
        return r0 + (r1 - r0) * k;
      }
    }
    return ctrl[ctrl.length - 1][1];
  };
}

/* ----------------------------------------------------------------------------
 * Painterly procedural CanvasTextures (generated ONCE, globally cached)
 * ------------------------------------------------------------------------- */

function makeCanvas(w: number, h: number): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function canvasTexture(c: HTMLCanvasElement, repeatX = 1, repeatY = 1, clampV = false): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = clampV ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

function rgba(hex: string, a: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

function grayCanvas(
  w: number,
  h: number,
  seed: number,
  shade: (x: number, y: number, noise: () => number) => number
): HTMLCanvasElement | null {
  const c = makeCanvas(w, h);
  const g = c?.getContext('2d');
  if (!c || !g) return null;
  const img = g.createImageData(w, h);
  const d = img.data;
  const rnd = rng(seed);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = clamp(Math.round(shade(x, y, rnd)), 0, 255);
      const i = (y * w + x) * 4;
      d[i] = v;
      d[i + 1] = v;
      d[i + 2] = v;
      d[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  return c;
}

interface SharedTextures {
  cloth: THREE.Texture | null;
  clothBump: THREE.Texture | null;
  metal: THREE.Texture | null;
  metalBump: THREE.Texture | null;
  matte: THREE.Texture | null;
  matteBump: THREE.Texture | null;
  wood: THREE.Texture | null;
}

let TEXTURES: SharedTextures | null = null;

function paintBrushStrokes(
  g: CanvasRenderingContext2D,
  w: number,
  h: number,
  seed: number,
  count: number,
  lightAlpha: number,
  darkAlpha: number,
  minLen: number,
  maxLen: number
): void {
  const r = rng(seed);
  g.lineCap = 'round';
  for (let i = 0; i < count; i++) {
    const x = r() * w;
    const y = r() * h;
    const angle = -0.55 + (r() - 0.5) * 0.65;
    const len = minLen + r() * (maxLen - minLen);
    const dx = Math.cos(angle) * len;
    const dy = Math.sin(angle) * len;
    g.strokeStyle =
      r() < 0.52
        ? `rgba(255,244,224,${lightAlpha * (0.5 + r() * 0.7)})`
        : `rgba(28,22,18,${darkAlpha * (0.5 + r() * 0.7)})`;
    g.lineWidth = 1.6 + r() * 3.8;
    for (const ox of [-w, 0, w]) {
      for (const oy of [-h, 0, h]) {
        const sx = x + ox;
        const sy = y + oy;
        if (sx + len < 0 || sx - len > w || sy + len < 0 || sy - len > h) continue;
        g.beginPath();
        g.moveTo(sx, sy);
        g.lineTo(sx + dx, sy + dy);
        g.stroke();
      }
    }
  }
}

function getTextures(): SharedTextures {
  if (TEXTURES) return TEXTURES;

  const rowN = rng(71);
  const rows: number[] = [];
  const cols: number[] = [];
  for (let i = 0; i < 256; i++) {
    rows.push(rowN() * 2 - 1);
    cols.push(rowN() * 2 - 1);
  }
  const clothC = grayCanvas(256, 256, 7, (x, y, n) => {
    const twill = ((x + y) & 3) < 2 ? 1 : -1;
    const fold =
      Math.sin(TAU * (x / 256 * 2 + y / 256)) * 0.55 +
      Math.sin(TAU * (x / 256 - y / 256 * 2) + 1.3) * 0.35 +
      Math.sin(TAU * (y / 256 * 3) + 0.4) * 0.2;
    return 216 + twill * 6 + rows[y] * 5 + cols[x] * 4 + (n() * 2 - 1) * 7 + fold * 16;
  });
  if (clothC) {
    const g = clothC.getContext('2d')!;
    paintBrushStrokes(g, 256, 256, 701, 130, 0.14, 0.13, 14, 38);
    g.strokeStyle = 'rgba(36,30,26,0.24)';
    g.lineWidth = 1.2;
    g.setLineDash([3, 3]);
    for (const x of [1.5, 129.5]) {
      g.beginPath();
      g.moveTo(x, 0);
      g.lineTo(x, 256);
      g.stroke();
    }
    g.setLineDash([]);
  }

  const streak: number[] = [];
  const sn = rng(91);
  let acc = 0;
  for (let y = 0; y < 128; y++) {
    acc = acc * 0.72 + (sn() * 2 - 1) * 0.6;
    streak.push(acc);
  }
  const metalC = grayCanvas(128, 128, 13, (x, y, n) => 204 + streak[y] * 17 + (n() * 2 - 1) * 7);
  if (metalC) {
    const g = metalC.getContext('2d')!;
    paintBrushStrokes(g, 128, 128, 902, 55, 0.13, 0.12, 10, 28);
    const r = rng(17);
    for (let i = 0; i < 52; i++) {
      g.strokeStyle = r() < 0.6 ? 'rgba(255,248,234,0.26)' : 'rgba(28,24,20,0.22)';
      g.lineWidth = 0.6 + r() * 0.7;
      const x = r() * 128;
      const y = r() * 128;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + (r() * 2 - 1) * 26, y + (r() * 2 - 1) * 6);
      g.stroke();
    }
    for (let i = 0; i < 10; i++) {
      const x = r() * 128;
      const y = r() * 128;
      const rad = 6 + r() * 16;
      const gr = g.createRadialGradient(x, y, 0, x, y, rad);
      gr.addColorStop(0, 'rgba(30,22,16,0.24)');
      gr.addColorStop(1, 'rgba(30,22,16,0)');
      g.fillStyle = gr;
      g.fillRect(x - rad, y - rad, rad * 2, rad * 2);
    }
  }

  const blk: number[] = [];
  const bn = rng(29);
  for (let i = 0; i < 64 * 64; i++) blk.push(bn() * 2 - 1);
  const matteC = grayCanvas(128, 128, 23, (x, y, n) => {
    const b = blk[(y >> 1) * 64 + (x >> 1)];
    return 206 + b * 12 + (n() * 2 - 1) * 9 + Math.sin(TAU * (x / 128 * 3 + y / 128 * 2)) * 7;
  });
  if (matteC) {
    const g = matteC.getContext('2d')!;
    paintBrushStrokes(g, 128, 128, 405, 65, 0.12, 0.14, 8, 22);
  }

  const woodC = makeCanvas(128, 128);
  const wg = woodC?.getContext('2d');
  if (woodC && wg) {
    const img = wg.createImageData(128, 128);
    const d = img.data;
    const r = rng(41);
    for (let y = 0; y < 128; y++) {
      for (let x = 0; x < 128; x++) {
        const wob = Math.sin(TAU * (y / 128) * 2 + x * 0.09) * 1.7 + Math.sin(TAU * (y / 128) * 5) * 0.4;
        const grain = Math.sin(TAU * (x / 128) * 7 + wob);
        const ring = Math.pow(0.5 + 0.5 * grain, 3);
        const k = 0.2 + 0.5 * ring + (r() * 2 - 1) * 0.06;
        const i = (y * 128 + x) * 4;
        d[i] = clamp(156 - k * 70, 0, 255);
        d[i + 1] = clamp(100 - k * 52, 0, 255);
        d[i + 2] = clamp(58 - k * 34, 0, 255);
        d[i + 3] = 255;
      }
    }
    wg.putImageData(img, 0, 0);
  }

  const clothTex = clothC ? canvasTexture(clothC, 2, 2) : null;
  const metalTex = metalC ? canvasTexture(metalC) : null;
  const matteTex = matteC ? canvasTexture(matteC, 2, 2) : null;

  TEXTURES = {
    cloth: clothTex,
    clothBump: clothTex,
    metal: metalTex,
    metalBump: metalTex,
    matte: matteTex,
    matteBump: matteTex,
    wood: woodC ? canvasTexture(woodC) : null,
  };
  return TEXTURES;
}

/* ---------------------------- Face painting ------------------------------ */

interface FaceStyle {
  seed: number;
  skin: string;
  shade: string;
  light: string;
  lip: string;
  blush: string;
  brow: string;
  browW: number;
  iris: string;
  lidDrop: number;
  mouth: 'smirk' | 'grit' | 'grin' | 'stern';
  hair?: { color: string; line: number; sideburns: boolean };
  stubble?: { color: string; alpha: number };
  bald?: boolean;
  eyepatch?: boolean;
  chinCleft?: boolean;
}

function paintFace(st: FaceStyle): THREE.Texture | null {
  const W = 512;
  const H = 256;
  const cv = makeCanvas(W, H);
  const g = cv?.getContext('2d');
  if (!cv || !g) return null;
  const rnd = rng(st.seed);
  const vk = HEAD_ROWS / (HEAD_ROWS + 2);
  const X = (u: number) => u * W;
  // Head lathe: profile parameter t (0 = chin, 1 = crown) -> texture V
  const Y = (t: number) => (1 - (t * HEAD_ROWS + 1) / (HEAD_ROWS + 2)) * H;
  const blob = (u: number, t: number, ru: number, rt: number, color: string, alpha: number) => {
    g.save();
    g.translate(X(u), Y(t));
    g.scale(Math.max(0.5, ru * W), Math.max(0.5, rt * H * vk));
    const gr = g.createRadialGradient(0, 0, 0, 0, 0, 1);
    gr.addColorStop(0, rgba(color, alpha));
    gr.addColorStop(1, rgba(color, 0));
    g.fillStyle = gr;
    g.beginPath();
    g.arc(0, 0, 1, 0, TAU);
    g.fill();
    g.restore();
  };

  // Base skin with soft mottling
  g.fillStyle = st.skin;
  g.fillRect(0, 0, W, H);
  for (let i = 0; i < 900; i++) {
    blob(rnd(), rnd(), 0.004 + rnd() * 0.012, 0.01 + rnd() * 0.03, rnd() < 0.5 ? st.shade : st.light, 0.08);
  }

  // Wrap-around lighting: back of head & under-jaw darker, crown lighter
  const hg = g.createLinearGradient(0, 0, W, 0);
  hg.addColorStop(0, rgba(st.shade, 0.42));
  hg.addColorStop(0.28, rgba(st.shade, 0.12));
  hg.addColorStop(0.5, rgba(st.shade, 0));
  hg.addColorStop(0.72, rgba(st.shade, 0.12));
  hg.addColorStop(1, rgba(st.shade, 0.42));
  g.fillStyle = hg;
  g.fillRect(0, 0, W, H);
  const vg = g.createLinearGradient(0, Y(0), 0, Y(1));
  vg.addColorStop(0, rgba(st.shade, 0.6));
  vg.addColorStop(0.16, rgba(st.shade, 0.18));
  vg.addColorStop(0.32, rgba(st.shade, 0));
  vg.addColorStop(0.85, rgba(st.light, 0.08));
  vg.addColorStop(1, rgba(st.light, 0.14));
  g.fillStyle = vg;
  g.fillRect(0, 0, W, H);

  // Sculpted planes of the face
  blob(0.5 - 0.11, 0.22, 0.04, 0.16, st.shade, 0.3); // jaw sides
  blob(0.5 + 0.11, 0.22, 0.04, 0.16, st.shade, 0.3);
  blob(0.5 - 0.085, 0.42, 0.04, 0.06, st.light, 0.16); // cheekbones
  blob(0.5 + 0.085, 0.42, 0.04, 0.06, st.light, 0.16);
  blob(0.5 - 0.075, 0.35, 0.045, 0.06, st.blush, 0.16); // warm cheeks
  blob(0.5 + 0.075, 0.35, 0.045, 0.06, st.blush, 0.16);
  blob(0.5, 0.46, 0.012, 0.11, st.light, 0.24); // nose bridge highlight
  blob(0.5 - 0.022, 0.42, 0.01, 0.06, st.shade, 0.2); // nose sides
  blob(0.5 + 0.022, 0.42, 0.01, 0.06, st.shade, 0.2);
  blob(0.5 - 0.014, 0.355, 0.008, 0.012, '#2a120a', 0.5); // nostrils
  blob(0.5 + 0.014, 0.355, 0.008, 0.012, '#2a120a', 0.5);
  blob(0.5, 0.64, 0.12, 0.08, st.light, 0.12); // forehead

  // Nasolabial folds (expression lines)
  g.strokeStyle = rgba(st.shade, 0.35);
  g.lineWidth = 1.6;
  g.lineCap = 'round';
  for (const s of [-1, 1]) {
    g.beginPath();
    g.moveTo(X(0.5 + s * 0.026), Y(0.37));
    g.quadraticCurveTo(X(0.5 + s * 0.05), Y(0.31), X(0.5 + s * 0.048), Y(0.24));
    g.stroke();
  }

  // Stubble / five-o'clock shadow
  if (st.stubble) {
    blob(0.5, 0.2, 0.15, 0.13, st.stubble.color, st.stubble.alpha * 0.65);
    blob(0.5, 0.29, 0.05, 0.02, st.stubble.color, st.stubble.alpha * 0.5);
    for (let i = 0; i < 2200; i++) {
      const u = 0.34 + rnd() * 0.32;
      const t = 0.05 + rnd() * 0.27;
      if (Math.abs(u - 0.5) < 0.045 && Math.abs(t - 0.245) < 0.016) continue;
      const fall = 1 - Math.abs(u - 0.5) / 0.16;
      g.fillStyle = rgba(st.stubble.color, st.stubble.alpha * clamp(fall, 0.15, 1));
      g.fillRect(X(u), Y(t), 1.3, 1.3);
    }
  }

  // Eyes: sockets, sclera, iris, pupil, glint, heavy stern lids
  for (const s of [-1, 1]) {
    const u = 0.5 + s * 0.064;
    blob(u, 0.5, 0.05, 0.06, st.shade, 0.42);
    const ex = X(u);
    const ey = Y(0.5);
    const rx = 0.021 * W;
    const ry = 6.4;
    g.save();
    g.beginPath();
    g.ellipse(ex, ey, rx, ry, 0, 0, TAU);
    g.clip();
    g.fillStyle = '#efe8de';
    g.fillRect(ex - rx, ey - ry, rx * 2, ry * 2);
    g.fillStyle = st.iris;
    g.beginPath();
    g.arc(ex - s * 1.2, ey + 0.6, 4.6, 0, TAU);
    g.fill();
    g.fillStyle = '#0d0907';
    g.beginPath();
    g.arc(ex - s * 1.2, ey + 0.6, 2.2, 0, TAU);
    g.fill();
    g.fillStyle = '#ffffff';
    g.beginPath();
    g.arc(ex - s * 1.2 - 1.3, ey - 0.9, 1.1, 0, TAU);
    g.fill();
    // stern lid
    g.fillStyle = st.skin;
    g.fillRect(ex - rx, ey - ry, rx * 2, ry * 2 * st.lidDrop);
    g.fillStyle = rgba(st.shade, 0.45);
    g.fillRect(ex - rx, ey - ry, rx * 2, ry * 2 * st.lidDrop);
    g.restore();
    g.strokeStyle = '#24140e';
    g.lineWidth = 2.2;
    g.beginPath();
    g.moveTo(ex - rx, ey + 0.5);
    g.quadraticCurveTo(ex, ey - ry + ry * 2 * st.lidDrop - 1.5, ex + rx, ey + 0.5);
    g.stroke();
    g.strokeStyle = rgba(st.shade, 0.5);
    g.lineWidth = 1;
    g.beginPath();
    g.ellipse(ex, ey + 1, rx * 0.9, ry, 0, Math.PI * 0.15, Math.PI * 0.85);
    g.stroke();

    // Brows (inner ends pulled low for a determined look)
    g.strokeStyle = st.brow;
    g.lineCap = 'round';
    g.lineWidth = st.browW;
    g.beginPath();
    g.moveTo(X(0.5 + s * 0.022), Y(0.565));
    g.quadraticCurveTo(X(0.5 + s * 0.062), Y(0.615), X(0.5 + s * 0.104), Y(0.585));
    g.stroke();
    g.lineWidth = 1;
    for (let k = 0; k < 14; k++) {
      const a = 0.02 + rnd() * 0.08;
      g.strokeStyle = rgba(st.brow, 0.6);
      g.beginPath();
      g.moveTo(X(0.5 + s * (0.022 + a)), Y(0.57 + a * 0.35 + (rnd() - 0.5) * 0.02));
      g.lineTo(X(0.5 + s * (0.032 + a)), Y(0.585 + a * 0.3 + (rnd() - 0.5) * 0.02));
      g.stroke();
    }
  }

  // Mouth
  const mouthPath = (l: [number, number], c: [number, number], r: [number, number]) => {
    g.beginPath();
    g.moveTo(X(l[0]), Y(l[1]));
    g.quadraticCurveTo(X(c[0]), Y(c[1]), X(r[0]), Y(r[1]));
  };
  blob(0.5, 0.262, 0.036, 0.014, st.shade, 0.3);
  blob(0.5, 0.226, 0.03, 0.018, st.lip, 0.4);
  if (st.mouth === 'grit' || st.mouth === 'grin') {
    const up = st.mouth === 'grin' ? 0.012 : 0;
    g.fillStyle = '#e8e0cc';
    mouthPath([0.453, 0.248 + up], [0.5, 0.232 - up * 1.5], [0.547, 0.248 + up]);
    g.quadraticCurveTo(X(0.5), Y(0.262 + up * 0.5), X(0.453), Y(0.248 + up));
    g.fill();
    g.strokeStyle = 'rgba(80,60,50,0.6)';
    g.lineWidth = 0.8;
    for (let k = -2; k <= 2; k++) {
      g.beginPath();
      g.moveTo(X(0.5 + k * 0.012), Y(0.256));
      g.lineTo(X(0.5 + k * 0.012), Y(0.238));
      g.stroke();
    }
    g.strokeStyle = '#3e1d16';
    g.lineWidth = 2;
    mouthPath([0.453, 0.248 + up], [0.5, 0.232 - up * 1.5], [0.547, 0.248 + up]);
    g.stroke();
    mouthPath([0.453, 0.248 + up], [0.5, 0.262 + up * 0.5], [0.547, 0.248 + up]);
    g.stroke();
  } else {
    g.strokeStyle = '#4a221a';
    g.lineWidth = 2.4;
    if (st.mouth === 'smirk') mouthPath([0.458, 0.244], [0.5, 0.238], [0.545, 0.258]);
    else mouthPath([0.46, 0.236], [0.5, 0.252], [0.54, 0.236]);
    g.stroke();
  }
  if (st.chinCleft) {
    g.strokeStyle = rgba(st.shade, 0.45);
    g.lineWidth = 1.6;
    g.beginPath();
    g.moveTo(X(0.5), Y(0.17));
    g.lineTo(X(0.5), Y(0.12));
    g.stroke();
  }

  // Hair
  if (st.hair) {
    const hr = st.hair;
    g.fillStyle = hr.color;
    g.beginPath();
    g.moveTo(0, 0);
    for (let i = 0; i <= 64; i++) {
      const u = i / 64;
      const t = hr.line - 0.16 * (1 - Math.cos(TAU * (u - 0.5))) * 0.5;
      g.lineTo(X(u), Y(t));
    }
    g.lineTo(W, 0);
    g.closePath();
    g.fill();
    g.lineWidth = 1;
    for (let i = 0; i < 520; i++) {
      const u = rnd();
      const t = hr.line - 0.16 * (1 - Math.cos(TAU * (u - 0.5))) * 0.5 + rnd() * 0.3;
      g.strokeStyle = rnd() < 0.5 ? 'rgba(0,0,0,0.25)' : 'rgba(255,220,180,0.12)';
      g.beginPath();
      g.moveTo(X(u), Y(t));
      g.lineTo(X(u + (rnd() - 0.5) * 0.01), Y(t + 0.05));
      g.stroke();
    }
    if (hr.sideburns) {
      for (const s of [-1, 1]) {
        g.fillStyle = hr.color;
        g.fillRect(X(0.5 + s * 0.17) - 5, Y(hr.line - 0.02), 10, Y(0.42) - Y(hr.line - 0.02));
      }
    }
  }
  if (st.bald) {
    blob(0.5, 0.9, 0.22, 0.12, st.light, 0.22);
    for (let i = 0; i < 900; i++) {
      g.fillStyle = rgba(st.shade, 0.12);
      g.fillRect(X(rnd()), Y(0.74 + rnd() * 0.26), 1.2, 1.2);
    }
  }
  if (st.eyepatch) {
    g.strokeStyle = '#151313';
    g.lineWidth = 6;
    g.beginPath();
    for (let i = 0; i <= 128; i++) {
      const u = i / 128;
      const t = 0.5 - 0.21 * Math.sin(TAU * (u - 0.564));
      if (i === 0) g.moveTo(X(u), Y(t));
      else g.lineTo(X(u), Y(t));
    }
    g.stroke();
    g.fillStyle = '#141212';
    g.beginPath();
    g.ellipse(X(0.564), Y(0.5), 0.03 * W, 11, 0, 0, TAU);
    g.fill();
  }

  // Plain skin swatch (used by noses, ears, necks, arms, hands)
  const sx0 = X(0);
  const sy0 = Y(0) - 0.07 * H;
  g.fillStyle = st.skin;
  g.fillRect(sx0, sy0, X(0.14), H - sy0);
  for (let i = 0; i < 120; i++) {
    g.fillStyle = rnd() < 0.5 ? rgba(st.shade, 0.08) : rgba(st.light, 0.08);
    g.fillRect(rnd() * X(0.14), sy0 + rnd() * (H - sy0), 2, 2);
  }

  return canvasTexture(cv, 1, 1, true);
}

/** Pyro's sculpted rubber gas-mask hood. */
function paintMask(): THREE.Texture | null {
  const W = 512;
  const H = 256;
  const cv = makeCanvas(W, H);
  const g = cv?.getContext('2d');
  if (!cv || !g) return null;
  const rnd = rng(55);
  const Y = (t: number) => (1 - (t * HEAD_ROWS + 1) / (HEAD_ROWS + 2)) * H;
  g.fillStyle = '#56514c';
  g.fillRect(0, 0, W, H);
  for (let i = 0; i < 700; i++) {
    g.fillStyle = rnd() < 0.5 ? 'rgba(0,0,0,0.07)' : 'rgba(255,255,255,0.05)';
    g.fillRect(rnd() * W, rnd() * H, 2 + rnd() * 6, 1 + rnd() * 3);
  }
  const hg = g.createLinearGradient(0, 0, W, 0);
  hg.addColorStop(0, 'rgba(0,0,0,0.35)');
  hg.addColorStop(0.5, 'rgba(0,0,0,0)');
  hg.addColorStop(1, 'rgba(0,0,0,0.35)');
  g.fillStyle = hg;
  g.fillRect(0, 0, W, H);
  // Neck wrinkles
  g.lineWidth = 1.4;
  for (let i = 0; i < 9; i++) {
    const t = 0.04 + i * 0.022;
    g.strokeStyle = 'rgba(15,12,10,0.4)';
    g.beginPath();
    for (let k = 0; k <= 32; k++) {
      const x = (k / 32) * W;
      const y = Y(t) + Math.sin(k * 1.3 + i) * 2;
      if (k === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.stroke();
  }
  // Raised face-plate outline
  g.strokeStyle = 'rgba(20,18,16,0.65)';
  g.lineWidth = 3;
  g.beginPath();
  g.ellipse(W * 0.5, (Y(0.3) + Y(0.64)) * 0.5, W * 0.13, (Y(0.3) - Y(0.64)) * 0.5, 0, 0, TAU);
  g.stroke();
  g.fillStyle = 'rgba(255,255,255,0.07)';
  g.fill();
  // Goggle strap all around
  g.fillStyle = '#2a2624';
  g.fillRect(0, Y(0.56), W, Y(0.47) - Y(0.56));
  g.fillStyle = 'rgba(255,255,255,0.08)';
  g.fillRect(0, Y(0.56), W, 2);
  // Stitched seams over the crown & back
  g.strokeStyle = 'rgba(200,190,170,0.35)';
  g.setLineDash([4, 4]);
  g.lineWidth = 1.5;
  for (const x of [W * 0.5, 2]) {
    g.beginPath();
    g.moveTo(x, Y(1));
    g.lineTo(x, Y(x < 10 ? 0.1 : 0.66));
    g.stroke();
  }
  g.setLineDash([]);
  // swatch
  g.fillStyle = '#56514c';
  g.fillRect(0, Y(0) - 0.07 * H, W * 0.14, H);
  return canvasTexture(cv, 1, 1, true);
}

/* ----------------------------------------------------------------------------
 * Shared materials (cached once)
 * ------------------------------------------------------------------------- */

interface NorthStarShaderPreset {
  key: string;
  rimStrength: number;
  warmLift: number;
  coolShadow: number;
}

function applyNorthStarShader(
  mat: THREE.MeshStandardMaterial,
  preset: NorthStarShaderPreset
): THREE.MeshStandardMaterial {
  mat.customProgramCacheKey = () => `ns_painterly_${preset.key}`;
  mat.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <opaque_fragment>',
      `
      vec3 nsViewDir = normalize(vViewPosition);
      float nsNdotV = clamp(dot(normal, nsViewDir), 0.0, 1.0);
      float nsRim = pow(1.0 - nsNdotV, 2.45);
      vec3 nsSunDir = normalize((viewMatrix * vec4(0.55, 0.72, 0.42, 0.0)).xyz);
      float nsWrap = clamp(dot(normal, nsSunDir) * 0.5 + 0.5, 0.0, 1.0);
      vec3 nsWorldN = normalize((vec4(normal, 0.0) * viewMatrix).xyz);
      float nsUpRim = smoothstep(-0.25, 0.8, nsWorldN.y) * 0.55 + 0.45;
      outgoingLight += diffuseColor.rgb * vec3(0.14, 0.2, 0.34) * (1.0 - nsWrap) * ${preset.coolShadow.toFixed(3)};
      outgoingLight += diffuseColor.rgb * vec3(1.12, 0.98, 0.82) * smoothstep(0.35, 0.9, nsWrap) * ${preset.warmLift.toFixed(3)};
      outgoingLight += vec3(1.0, 0.78, 0.46) * nsRim * nsUpRim * ${preset.rimStrength.toFixed(3)};
      #include <opaque_fragment>
      `
    );
  };
  return mat;
}

interface SharedMaterials {
  metal: THREE.MeshStandardMaterial;
  matte: THREE.MeshStandardMaterial;
  wood: THREE.MeshStandardMaterial;
  glass: THREE.MeshStandardMaterial;
}

let SHARED_MATS: SharedMaterials | null = null;

function sharedStd(
  p: THREE.MeshStandardMaterialParameters,
  preset?: NorthStarShaderPreset
): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial(p);
  if (preset) applyNorthStarShader(m, preset);
  m.userData.shared = true;
  return m;
}

function getSharedMaterials(): SharedMaterials {
  if (SHARED_MATS) return SHARED_MATS;
  const tex = getTextures();
  SHARED_MATS = {
    metal: sharedStd(
      {
        map: tex.metal,
        bumpMap: tex.metalBump,
        bumpScale: 0.35,
        vertexColors: true,
        metalness: 0.52,
        roughness: 0.34,
      },
      { key: 'metal', rimStrength: 0.48, warmLift: 0.2, coolShadow: 0.22 }
    ),
    matte: sharedStd(
      {
        map: tex.matte,
        bumpMap: tex.matteBump,
        bumpScale: 0.42,
        vertexColors: true,
        metalness: 0.05,
        roughness: 0.78,
      },
      { key: 'matte', rimStrength: 0.34, warmLift: 0.18, coolShadow: 0.28 }
    ),
    wood: sharedStd(
      {
        map: tex.wood,
        vertexColors: true,
        metalness: 0.03,
        roughness: 0.5,
      },
      { key: 'wood', rimStrength: 0.22, warmLift: 0.14, coolShadow: 0.15 }
    ),
    glass: sharedStd({
      vertexColors: true,
      metalness: 0.58,
      roughness: 0.08,
      emissive: 0x2492b5,
      emissiveIntensity: 1.15,
    }),
  };
  return SHARED_MATS;
}

/* ----------------------------------------------------------------------------
 * Unit primitive prototypes (cached once). All "segment" prototypes span
 * y in [-0.5, 0.5] with unit radius so they can be stretched between joints.
 * ------------------------------------------------------------------------- */

function lathe(points: Array<[number, number]>, segs: number, phiStart = Math.PI, phiLength = TAU): THREE.LatheGeometry {
  return new THREE.LatheGeometry(
    points.map(([r, y]) => new THREE.Vector2(Math.max(0, r), y)),
    segs,
    phiStart,
    phiLength
  );
}

function latheFn(fn: ProfileFn, rows: number, segs: number, closeBottom: boolean, closeTop: boolean): THREE.LatheGeometry {
  const pts: Array<[number, number]> = [];
  if (closeBottom) pts.push([0, -0.5]);
  for (let i = 0; i <= rows; i++) {
    const t = i / rows;
    pts.push([fn(t), t - 0.5]);
  }
  if (closeTop) pts.push([0, 0.5]);
  return lathe(pts, segs);
}

type TorsoKind = 'athletic' | 'barrel' | 'padded';

const TORSO_FN: Record<TorsoKind, ProfileFn> = {
  athletic: ctrlProfile([[0, 0.7], [0.18, 0.71], [0.38, 0.78], [0.6, 0.93], [0.78, 1.0], [0.88, 0.94], [0.95, 0.68], [1, 0.34]]),
  barrel: ctrlProfile([[0, 0.64], [0.12, 0.66], [0.3, 0.76], [0.5, 0.9], [0.68, 0.99], [0.8, 1.0], [0.9, 0.9], [0.96, 0.62], [1, 0.3]]),
  padded: ctrlProfile([[0, 0.78], [0.2, 0.82], [0.45, 0.89], [0.68, 0.96], [0.82, 0.98], [0.91, 0.84], [0.97, 0.56], [1, 0.32]]),
};

const HEAD_FN = {
  std: ctrlProfile([[0, 0.35], [0.08, 0.62], [0.18, 0.76], [0.32, 0.85], [0.48, 0.93], [0.62, 0.97], [0.75, 0.93], [0.86, 0.8], [0.94, 0.56], [1, 0.18]]),
  square: ctrlProfile([[0, 0.45], [0.08, 0.74], [0.18, 0.86], [0.32, 0.92], [0.48, 0.95], [0.62, 0.97], [0.75, 0.92], [0.86, 0.79], [0.94, 0.55], [1, 0.18]]),
};

interface Protos {
  ball: THREE.BufferGeometry;
  ballLo: THREE.BufferGeometry;
  cyl: THREE.BufferGeometry;
  cylLo: THREE.BufferGeometry;
  cylOpen: THREE.BufferGeometry;
  frustum: THREE.BufferGeometry;
  torus: THREE.BufferGeometry;
  torusThin: THREE.BufferGeometry;
  muscle: THREE.BufferGeometry;
  headStd: THREE.BufferGeometry;
  headSquare: THREE.BufferGeometry;
  dome: THREE.BufferGeometry;
  helmet: THREE.BufferGeometry;
  puck: THREE.BufferGeometry;
  puckLo: THREE.BufferGeometry;
  skirt: THREE.BufferGeometry;
  bell: THREE.BufferGeometry;
  tank: THREE.BufferGeometry;
  grenade: THREE.BufferGeometry;
  bullet: THREE.BufferGeometry;
  ribbed: THREE.BufferGeometry;
  collarOpen: THREE.BufferGeometry;
  pelvis: THREE.BufferGeometry;
  torso: Record<TorsoKind, THREE.BufferGeometry>;
}

let PROTOS: Protos | null = null;

function getProtos(): Protos {
  if (PROTOS) return PROTOS;
  const gap = 0.42;
  const tankPts: Array<[number, number]> = [[0, -0.5]];
  for (const y of [-0.49, -0.46, -0.42, -0.38, 0.38, 0.42, 0.46, 0.49]) {
    const e = Math.abs(y) > 0.38 ? (Math.abs(y) - 0.38) / 0.12 : 0;
    tankPts.push([Math.sqrt(Math.max(0, 1 - e * e)), y]);
  }
  tankPts.push([0, 0.5]);
  const grenadePts: Array<[number, number]> = [];
  for (let i = 0; i <= 10; i++) {
    const y = -0.5 + i / 10;
    const base = Math.sqrt(Math.max(0, 1 - (2 * y) * (2 * y)));
    grenadePts.push([base * (i % 2 === 0 ? 0.9 : 1.0), y]);
  }
  const ribbedPts: Array<[number, number]> = [];
  for (let i = 0; i <= 6; i++) ribbedPts.push([i % 2 === 0 ? 0.95 : 1.05, -0.5 + i / 6]);

  PROTOS = {
    ball: new THREE.SphereGeometry(1, 8, 6),
    ballLo: new THREE.SphereGeometry(1, 6, 4),
    cyl: new THREE.CylinderGeometry(1, 1, 1, 8, 1),
    cylLo: new THREE.CylinderGeometry(1, 1, 1, 6, 1),
    cylOpen: new THREE.CylinderGeometry(1, 1, 1, 12, 1, true),
    frustum: new THREE.CylinderGeometry(0.62, 1, 1, 8, 1),
    torus: new THREE.TorusGeometry(1, 0.2, 4, 10),
    torusThin: new THREE.TorusGeometry(1, 0.08, 3, 8),
    muscle: lathe([[0, -0.5], [0.8, -0.47], [1.0, -0.26], [0.93, 0.08], [0.82, 0.36], [0.74, 0.47], [0, 0.5]], 8),
    headStd: latheFn(HEAD_FN.std, HEAD_ROWS, 12, true, true),
    headSquare: latheFn(HEAD_FN.square, HEAD_ROWS, 12, true, true),
    dome: latheFn((t) => Math.sqrt(Math.max(0, 1 - t * t)), 5, 10, true, true),
    helmet: lathe(
      [[0, 0.42], [0.4, 0.39], [0.68, 0.28], [0.86, 0.08], [0.95, -0.2], [0.97, -0.42], [1.1, -0.5], [1.13, -0.44], [1.0, -0.33], [0.97, -0.1], [0.88, 0.15], [0.7, 0.36], [0.4, 0.47], [0, 0.5]],
      10
    ),
    puck: lathe([[0, -0.5], [0.86, -0.5], [1, -0.3], [1, 0.3], [0.86, 0.5], [0, 0.5]], 8),
    puckLo: lathe([[0, -0.5], [1, -0.42], [1, 0.42], [0, 0.5]], 6),
    skirt: lathe([[1.15, -0.5], [1.22, -0.5], [1.1, 0.0], [1.0, 0.5], [0.94, 0.5], [1.04, 0.0], [1.15, -0.5]], 12, gap, TAU - gap * 2),
    bell: lathe([[1.0, -0.5], [1.12, 0.05], [1.5, 0.5], [1.38, 0.5], [1.02, 0.05], [0.9, -0.5]], 10),
    tank: lathe(tankPts, 8),
    grenade: lathe(grenadePts, 7),
    bullet: lathe([[0, -0.5], [1, -0.5], [1, 0.18], [0.8, 0.32], [0.45, 0.45], [0, 0.5]], 5),
    ribbed: lathe(ribbedPts, 10),
    collarOpen: lathe([[0.92, -0.5], [1.0, -0.5], [1.14, 0.5], [1.05, 0.5], [0.92, -0.5]], 10, 0.62, TAU - 1.24),
    pelvis: lathe([[0, -0.5], [0.55, -0.45], [0.85, -0.3], [0.98, -0.05], [1.0, 0.2], [0.94, 0.5], [0, 0.5]], 10),
    torso: {
      athletic: latheFn(TORSO_FN.athletic, 11, 10, true, true),
      barrel: latheFn(TORSO_FN.barrel, 11, 10, true, true),
      padded: latheFn(TORSO_FN.padded, 11, 10, true, true),
    },
  };
  return PROTOS;
}

/* ----------------------------------------------------------------------------
 * Sculptor: collects transformed parts per rig group, then bakes them
 * ------------------------------------------------------------------------- */

interface PartOpts {
  uv?: UVRect;
  shadow?: boolean;
}

interface PartDef {
  geo: THREE.BufferGeometry;
  mat: MatKey;
  color: ColorSpec;
  m: THREE.Matrix4;
  uv?: UVRect;
  shadow: boolean;
}

class Sculptor {
  readonly parts = new Map<GroupKey, PartDef[]>();
  readonly temp: THREE.BufferGeometry[] = [];
  private g: GroupKey = 'torso';

  at(g: GroupKey): this {
    this.g = g;
    return this;
  }

  putMatrix(geo: THREE.BufferGeometry, mat: MatKey, color: ColorSpec, m: THREE.Matrix4, opts?: PartOpts): void {
    let list = this.parts.get(this.g);
    if (!list) {
      list = [];
      this.parts.set(this.g, list);
    }
    list.push({ geo, mat, color, m, uv: opts?.uv, shadow: !!opts?.shadow });
  }

  put(
    geo: THREE.BufferGeometry,
    mat: MatKey,
    color: ColorSpec,
    pos: V3,
    scale: V3 | number = 1,
    rot: V3 = [0, 0, 0],
    opts?: PartOpts
  ): void {
    const s = typeof scale === 'number' ? new THREE.Vector3(scale, scale, scale) : _v(scale);
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rot[0], rot[1], rot[2], 'YXZ'));
    this.putMatrix(geo, mat, color, new THREE.Matrix4().compose(_v(pos), q, s), opts);
  }

  /** Place a part with its local `axis` (y or z) aligned to `dir`. */
  aligned(
    geo: THREE.BufferGeometry,
    mat: MatKey,
    color: ColorSpec,
    pos: V3 | THREE.Vector3,
    dir: V3 | THREE.Vector3,
    axis: 'y' | 'z',
    scale: V3,
    opts?: PartOpts
  ): void {
    const d = (Array.isArray(dir) ? _v(dir) : dir.clone()).normalize();
    const q = new THREE.Quaternion().setFromUnitVectors(axis === 'y' ? Y_AXIS : Z_AXIS, d);
    const p = Array.isArray(pos) ? _v(pos) : pos.clone();
    this.putMatrix(geo, mat, color, new THREE.Matrix4().compose(p, q, _v(scale)), opts);
  }

  /** Stretch a unit segment prototype (y in [-0.5, 0.5]) from point a to point b. */
  seg(
    geo: THREE.BufferGeometry,
    mat: MatKey,
    color: ColorSpec,
    a: V3 | THREE.Vector3,
    b: V3 | THREE.Vector3,
    rx: number,
    rz = rx,
    opts?: PartOpts
  ): void {
    const va = Array.isArray(a) ? _v(a) : a.clone();
    const vb = Array.isArray(b) ? _v(b) : b.clone();
    const dir = vb.clone().sub(va);
    const len = Math.max(0.001, dir.length());
    const q = new THREE.Quaternion().setFromUnitVectors(Y_AXIS, dir.multiplyScalar(1 / len));
    const center = va.add(vb).multiplyScalar(0.5);
    this.putMatrix(geo, mat, color, new THREE.Matrix4().compose(center, q, new THREE.Vector3(rx, len, rz)), opts);
  }

  /** Horizontal ring (torus) around the vertical axis. `thick` = vertical half-thickness. */
  ring(mat: MatKey, color: number, pos: V3, rx: number, rz: number, thick: number, thin = false): void {
    const p = getProtos();
    this.put(thin ? p.torusThin : p.torus, mat, color, pos, [rx, rz, thick / (thin ? 0.08 : 0.2)], [Math.PI / 2, 0, 0]);
  }

  /** Torus ring with its axis aligned to dir (e.g. sleeve cuffs, muzzle rings). */
  ringAligned(mat: MatKey, color: number, pos: V3 | THREE.Vector3, dir: V3 | THREE.Vector3, r: number, depth = r): void {
    this.aligned(getProtos().torus, mat, color, pos, dir, 'z', [r, r, depth]);
  }

  /** Thin open band (cylinder sleeve) around an axis: clamps, stripes, cuffs. */
  band(mat: MatKey, color: number, pos: V3 | THREE.Vector3, dir: V3 | THREE.Vector3, r: number, h: number): void {
    this.aligned(getProtos().cylOpen, mat, color, pos, dir, 'y', [r, h, r]);
  }

  track<T extends THREE.BufferGeometry>(geo: T): T {
    this.temp.push(geo);
    return geo;
  }
}

/* -------------------------- Baking & merging ----------------------------- */

interface TemplateEntry {
  group: GroupKey;
  mat: MatKey;
  geo: THREE.BufferGeometry;
  shadow: boolean;
}

const _col = new THREE.Color();

function prepareGeometry(p: PartDef): THREE.BufferGeometry {
  const src = p.geo;
  const g = new THREE.BufferGeometry();
  const pos = src.getAttribute('position') as THREE.BufferAttribute;
  g.setAttribute('position', pos.clone());
  g.setAttribute('normal', (src.getAttribute('normal') as THREE.BufferAttribute).clone());
  const uv = (src.getAttribute('uv') as THREE.BufferAttribute).clone();
  if (p.uv) {
    const [u0, v0, u1, v1] = p.uv;
    for (let i = 0; i < uv.count; i++) {
      uv.setXY(i, u0 + uv.getX(i) * (u1 - u0), v0 + uv.getY(i) * (v1 - v0));
    }
  }
  g.setAttribute('uv', uv);
  const colors = new Float32Array(pos.count * 3);
  const fn = typeof p.color === 'function' ? p.color : null;
  if (!fn) _col.setHex(p.color as number);
  for (let i = 0; i < pos.count; i++) {
    if (fn) _col.setHex(fn(pos.getX(i), pos.getY(i), pos.getZ(i)));
    colors[i * 3] = _col.r;
    colors[i * 3 + 1] = _col.g;
    colors[i * 3 + 2] = _col.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const index = src.getIndex();
  // Rebuild the index, stripping zero-area triangles (lathe poles / closed caps) to save GPU work
  const out: number[] = [];
  const triCount = index ? index.count / 3 : pos.count / 3;
  const same = (a: number, b: number) =>
    Math.abs(pos.getX(a) - pos.getX(b)) < 1e-6 &&
    Math.abs(pos.getY(a) - pos.getY(b)) < 1e-6 &&
    Math.abs(pos.getZ(a) - pos.getZ(b)) < 1e-6;
  for (let t = 0; t < triCount; t++) {
    const a = index ? index.getX(t * 3) : t * 3;
    const b = index ? index.getX(t * 3 + 1) : t * 3 + 1;
    const c = index ? index.getX(t * 3 + 2) : t * 3 + 2;
    if (same(a, b) || same(b, c) || same(a, c)) continue;
    out.push(a, b, c);
  }
  g.setIndex(out);
  g.applyMatrix4(p.m);
  return g;
}

function applyVerticalValueGradient(geo: THREE.BufferGeometry, group: GroupKey, hipY: number): void {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute | undefined;
  const nrm = geo.getAttribute('normal') as THREE.BufferAttribute | undefined;
  const col = geo.getAttribute('color') as THREE.BufferAttribute | undefined;
  if (!pos || !col) return;
  const isLeg = group === 'leftLeg' || group === 'rightLeg';
  const yOffset = isLeg || group === 'torso' ? hipY : hipY + 18;
  for (let i = 0; i < pos.count; i++) {
    const charY = clamp(pos.getY(i) + yOffset, 0, 84);
    const heightFactor = 0.85 + 0.25 * (charY / 84);
    const ny = nrm ? nrm.getY(i) : 0;
    const creviceAo = ny < -0.2 ? 0.88 + 0.12 * clamp((ny + 1) / 0.8, 0, 1) : 1.0;
    const shade = heightFactor * creviceAo;
    col.setXYZ(
      i,
      clamp(col.getX(i) * shade, 0, 1),
      clamp(col.getY(i) * shade, 0, 1),
      clamp(col.getZ(i) * shade, 0, 1)
    );
  }
  col.needsUpdate = true;
}

function bake(s: Sculptor, hipY: number): TemplateEntry[] {
  const entries: TemplateEntry[] = [];
  for (const [group, parts] of s.parts) {
    const buckets = new Map<string, { mat: MatKey; shadow: boolean; geos: THREE.BufferGeometry[] }>();
    for (const p of parts) {
      let b = buckets.get(p.mat);
      if (!b) {
        b = { mat: p.mat, shadow: false, geos: [] };
        buckets.set(p.mat, b);
      }
      b.shadow = b.shadow || p.shadow;
      b.geos.push(prepareGeometry(p));
    }
    for (const b of buckets.values()) {
      const merged = b.geos.length === 1 ? b.geos[0] : mergeGeometries(b.geos, false);
      if (!merged) throw new Error(`[enemy models] failed to merge ${group}/${b.mat}`);
      if (merged !== b.geos[0]) for (const g of b.geos) g.dispose();
      if (b.mat !== 'glass') {
        applyVerticalValueGradient(merged, group, hipY);
      }
      merged.computeBoundingSphere();
      merged.computeBoundingBox();
      entries.push({ group, mat: b.mat, geo: merged, shadow: b.shadow });
    }
  }
  for (const g of s.temp) g.dispose();
  return entries;
}

/* ----------------------------------------------------------------------------
 * Anatomy builders
 * ------------------------------------------------------------------------- */

interface TorsoBuild {
  fn: ProfileFn;
  matrix: THREE.Matrix4;
  waistY: number;
  topY: number;
  sx: number;
  sz: number;
}

function buildTorso(s: Sculptor, kind: TorsoKind, waistY: number, topY: number, sx: number, sz: number, color: number): TorsoBuild {
  const m = new THREE.Matrix4().compose(
    new THREE.Vector3(0, (waistY + topY) * 0.5, 0),
    new THREE.Quaternion(),
    new THREE.Vector3(sx, topY - waistY, sz)
  );
  s.at('torso').putMatrix(getProtos().torso[kind], 'cloth', color, m, { shadow: true });
  return { fn: TORSO_FN[kind], matrix: m, waistY, topY, sx, sz };
}

const torsoY = (tb: TorsoBuild, t: number): number => tb.waistY + t * (tb.topY - tb.waistY);

/** Point on (an inflated copy of) the torso surface, torso-group space. phi = 0 is the chest front. */
function torsoPoint(tb: TorsoBuild, t: number, phi: number, inflate = 1): THREE.Vector3 {
  const r = tb.fn(clamp(t, 0, 1)) * inflate;
  return new THREE.Vector3(r * Math.sin(phi), t - 0.5, r * Math.cos(phi)).applyMatrix4(tb.matrix);
}

/** Garment layer (vest / coat panel) hugging the torso between t0..t1. */
function torsoLayer(s: Sculptor, tb: TorsoBuild, t0: number, t1: number, inflate: number, mat: MatKey, color: number): void {
  const pts: Array<[number, number]> = [];
  const rows = 7;
  for (let i = 0; i <= rows; i++) {
    const t = t0 + (t1 - t0) * (i / rows);
    pts.push([tb.fn(t) * inflate, t - 0.5]);
  }
  s.at('torso').putMatrix(s.track(lathe(pts, 12)), mat, color, tb.matrix);
}

/** Diagonal strap / bandolier that wraps the sculpted torso (shoulder to opposite hip). */
function torsoStrap(
  s: Sculptor,
  tb: TorsoBuild,
  tC: number,
  slope: number,
  halfW: number,
  inflate: number,
  mat: MatKey,
  color: number
): void {
  const segs = 18;
  const pos: number[] = [];
  const nrm: number[] = [];
  const uvs: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i <= segs; i++) {
    const phi = Math.PI + (i / segs) * TAU;
    const sx = Math.sin(phi);
    const cz = Math.cos(phi);
    const tc = tC + slope * sx;
    for (let j = 0; j < 2; j++) {
      const t = clamp(tc + (j === 0 ? -halfW : halfW), 0.02, 0.98);
      const r = tb.fn(t) * inflate;
      pos.push(r * sx, t - 0.5, r * cz);
      nrm.push(sx, 0, cz);
      uvs.push(i / segs, j);
    }
  }
  for (let i = 0; i < segs; i++) {
    const a = i * 2;
    idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(idx);
  s.at('torso').putMatrix(s.track(g), mat, color, tb.matrix);
}

/** Frame on a strap: position, outward normal and across-strap axis (torso space). */
function strapFrame(tb: TorsoBuild, tC: number, slope: number, phi: number, inflate: number) {
  const at = (p: number) => torsoPoint(tb, tC + slope * Math.sin(p), p, inflate);
  const p = at(phi);
  const tangent = at(phi + 0.02).sub(at(phi - 0.02)).normalize();
  const normal = new THREE.Vector3(p.x / (tb.sx * tb.sx), 0, p.z / (tb.sz * tb.sz)).normalize();
  const across = new THREE.Vector3().crossVectors(tangent, normal).normalize();
  if (across.y < 0) across.negate();
  return { p, normal, across };
}

function buildPelvis(s: Sculptor, color: number, scale: V3, y: number): void {
  s.at('torso').put(getProtos().pelvis, 'cloth', color, [0, y, 0], scale, [0, 0, 0], { shadow: true });
}

function buildBelt(s: Sculptor, y: number, rx: number, rz: number, h: number, color: number, buckle = true): void {
  const p = getProtos();
  s.at('torso').put(p.cylOpen, 'matte', color, [0, y, 0], [rx, h, rz]);
  if (buckle) {
    s.aligned(p.puckLo, 'metal', C.brass, [0, y, rz + 0.1], [0, 0, 1], 'y', [h * 0.62, 0.45, h * 0.5]);
  }
}

interface HeadCfg {
  shape: 'std' | 'square';
  cy: number;
  h: number;
  hx: number;
  hz: number;
  z?: number;
  nose: V3;
  ear: V3;
  neckR: number;
  neckBase: number;
  neckMat?: MatKey;
  neckColor?: number;
}

/** Sculpted oval head with jawline, neck, nose & ears. Returns face-surface helper. */
function buildHead(s: Sculptor, hc: HeadCfg): (t: number, u?: number) => THREE.Vector3 {
  const p = getProtos();
  const fn = HEAD_FN[hc.shape];
  const z0 = hc.z ?? 0.3;
  const chin = hc.cy - hc.h * 0.5;
  s.at('torso');
  // Neck
  s.seg(p.cyl, hc.neckMat ?? 'skin', hc.neckColor ?? C.neck, [0, hc.neckBase, z0 * 0.3], [0, chin + hc.h * 0.22, z0], hc.neckR, hc.neckR * 0.95, {
    uv: (hc.neckMat ?? 'skin') === 'skin' ? SKIN_SWATCH : undefined,
  });
  // Head
  s.put(hc.shape === 'std' ? p.headStd : p.headSquare, 'skin', C.white, [0, hc.cy, z0], [hc.hx, hc.h, hc.hz], [0, 0, 0], { shadow: true });
  const surface = (t: number, u = 0): THREE.Vector3 => {
    const phi = u * TAU;
    const r = fn(t);
    return new THREE.Vector3(r * hc.hx * Math.sin(phi), chin + t * hc.h, z0 + r * hc.hz * Math.cos(phi));
  };
  if (hc.nose[0] > 0) {
    const np = surface(0.43);
    np.z -= hc.nose[2] * 0.3;
    faceFeature(s, p.ballLo, np, hc.nose, faceRect(0.455, 0.545, 0.34, 0.5));
  }
  if (hc.ear[0] > 0) {
    for (const side of [-1, 1]) {
      const ep = surface(0.48, side * 0.25);
      ep.x -= side * 0.15;
      ep.z -= hc.hz * 0.06;
      s.put(p.ballLo, 'skin', C.ear, _t(ep), hc.ear, [0, side * 0.35, 0], { uv: SKIN_SWATCH });
    }
  }
  return surface;
}

/**
 * Sculpted facial feature (nose, brow ridge, chin) whose UVs sample the matching region of the
 * painted face texture, so stubble / brows / shading continue seamlessly over the 3D form.
 */
function faceFeature(s: Sculptor, geo: THREE.BufferGeometry, pos: THREE.Vector3, scale: V3, rect: UVRect): void {
  // Sphere UV u=0.5 faces +X; yaw -90deg so the rect centre faces forward (+Z).
  s.put(geo, 'skin', C.white, _t(pos), [scale[2], scale[1], scale[0]], [0, -Math.PI / 2, 0], { uv: rect });
}

interface LegCfg {
  hipY: number;
  thighR: number;
  calfR: number;
  kneeZ: number;
  pants: number;
  pantsEnd?: number;
  cuff?: number;
  sock?: { color: number; stripe: number; r: number; top: number };
  pocket?: number;
  kneePad?: number;
  boot: {
    shaftTop: number | null;
    shaftR: number;
    color: number;
    sole: number;
    footLen: number;
    footW: number;
    footH: number;
  };
}

function buildLeg(s: Sculptor, key: 'leftLeg' | 'rightLeg', L: LegCfg, side: number): void {
  const p = getProtos();
  const h = L.hipY;
  const knee: V3 = [0, -h * 0.5, L.kneeZ];
  const ankle: V3 = [0, -h + 3.4, 0];
  s.at(key);
  s.put(p.ballLo, 'cloth', L.pants, [0, -0.6, 0], [L.thighR * 1.02, L.thighR, L.thighR * 1.02], [0, 0, 0], { shadow: true });
  s.seg(p.muscle, 'cloth', L.pants, [0, 0.6, 0], knee, L.thighR, L.thighR * 1.06, { shadow: true });
  s.put(p.ballLo, 'cloth', L.pants, knee, L.calfR * 1.06);
  const calfEnd: V3 = L.pantsEnd !== undefined ? [0, L.pantsEnd, L.kneeZ * 0.4] : ankle;
  s.seg(p.muscle, 'cloth', L.pants, add3(knee, [0, 1.4, -0.2]), L.pantsEnd !== undefined ? [0, L.pantsEnd - 2.2, L.kneeZ * 0.3] : ankle, L.calfR, L.calfR * 1.05, {
    shadow: true,
  });
  if (L.cuff !== undefined) s.band('cloth', L.cuff, calfEnd, [0, 1, 0], L.calfR * 1.08, 1.1);
  if (L.pocket !== undefined) {
    s.aligned(p.puckLo, 'cloth', L.pocket, [side * L.thighR * 0.92, -h * 0.26, 0.3], [side, 0, 0], 'y', [1.8, 0.7, 2.4]);
  }
  if (L.kneePad !== undefined) {
    s.aligned(p.puckLo, 'matte', L.kneePad, [0, knee[1], knee[2] + L.calfR * 0.95], [0, 0.15, 1], 'y', [L.calfR * 0.8, 0.8, L.calfR * 0.9]);
  }
  if (L.sock) {
    const sk = L.sock;
    s.seg(p.cyl, 'cloth', sk.color, [0, sk.top, 0.3], [0, -h + 2.6, 0.05], sk.r);
    s.band('cloth', sk.stripe, [0, sk.top - 1.4, 0.28], [0, 1, 0], sk.r * 1.04, 0.85);
    s.band('cloth', sk.stripe, [0, sk.top - 3.0, 0.25], [0, 1, 0], sk.r * 1.04, 0.85);
  }
  const b = L.boot;
  if (b.shaftTop !== null) {
    s.seg(p.cyl, 'matte', b.color, [0, b.shaftTop, 0.2], [0, -h + 2.4, 0.1], b.shaftR);
    s.band('matte', C.leatherDark, [0, b.shaftTop - 0.4, 0.2], [0, 1, 0], b.shaftR * 1.07, 1.3);
  }
  s.put(p.ball, 'matte', b.color, [0, -h + 2.2, b.footLen * 0.42], [b.footW, b.footH, b.footLen]);
  s.put(p.puck, 'matte', b.sole, [0, -h + 0.6, b.footLen * 0.32], [b.footW * 1.08, 1.2, b.footLen * 1.06]);
}

interface ArmCfg {
  shoulder: V3;
  hand: V3;
  upperLen: number;
  foreLen: number;
  upperR: number;
  foreR: number;
  deltR: number;
  sleeve: 'full' | 'short' | 'rolled';
  sleeveColor: number;
  cuffColor: number;
  glove?: number;
  gauntlet?: boolean;
  wrap?: number;
  hs: number;
  pole?: V3;
}

const IK_WARNINGS: string[] = [];

function solveIK(target: THREE.Vector3, L1: number, L2: number, pole: THREE.Vector3) {
  const d0 = target.length();
  const d = clamp(d0, Math.abs(L1 - L2) + 0.05, L1 + L2 - 0.05);
  const dir = target.clone().normalize();
  const a = (L1 * L1 - L2 * L2 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, L1 * L1 - a * a));
  const pp = pole.clone().sub(dir.clone().multiplyScalar(pole.dot(dir)));
  if (pp.lengthSq() < 1e-6) pp.set(0, -1, 0);
  pp.normalize();
  return {
    elbow: dir.clone().multiplyScalar(a).add(pp.multiplyScalar(h)),
    hand: dir.clone().multiplyScalar(d),
    ratio: d0 / (L1 + L2),
  };
}

/** Anatomical arm: deltoid, bicep, elbow, forearm, cuff, hand - solved with 2-bone IK onto the weapon grip. */
function buildArm(s: Sculptor, key: 'leftArm' | 'rightArm', a: ArmCfg, tag: string): void {
  const p = getProtos();
  const side = Math.sign(a.shoulder[0]) || 1;
  const target = _v(a.hand).sub(_v(a.shoulder));
  const handOff = a.hs * 0.95;
  const pole = _v(a.pole ?? [side * 0.9, -0.75, -0.45]);
  const ik = solveIK(target, a.upperLen, a.foreLen + handOff, pole);
  if (ik.ratio > 1.0) IK_WARNINGS.push(`${tag}.${key} reach ${ik.ratio.toFixed(2)}`);
  const E = ik.elbow;
  const H = ik.hand;
  const fDir = H.clone().sub(E).normalize();
  const uDir = E.clone().normalize();
  const Wr = H.clone().sub(fDir.clone().multiplyScalar(handOff));
  const skinOpt: PartOpts = { uv: SKIN_SWATCH };
  s.at(key);

  // Sculpted deltoid
  s.put(p.ball, 'cloth', a.sleeveColor, [0, 0.2, 0], [a.deltR * 0.88, a.deltR * 0.8, a.deltR * 0.9], [0, 0, side * 0.2], { shadow: true });
  // Upper arm (bicep / tricep)
  const upperMat: MatKey = a.sleeve === 'short' ? 'skin' : 'cloth';
  s.seg(p.muscle, upperMat, upperMat === 'cloth' ? a.sleeveColor : C.white, [0, 0, 0], E, a.upperR, a.upperR * 0.95, {
    uv: upperMat === 'skin' ? SKIN_SWATCH : undefined,
    shadow: upperMat === 'cloth',
  });
  if (a.sleeve === 'short') {
    const sEnd = uDir.clone().multiplyScalar(E.length() * 0.48);
    s.seg(p.cyl, 'cloth', a.sleeveColor, uDir.clone().multiplyScalar(-0.5), sEnd, a.upperR * 1.16, a.upperR * 1.12, { shadow: true });
    s.band('cloth', a.cuffColor, sEnd, uDir, a.upperR * 1.2, 1.0);
  }
  // Elbow + forearm
  const foreMat: MatKey = a.sleeve === 'full' ? 'cloth' : 'skin';
  const foreCol = foreMat === 'cloth' ? a.sleeveColor : C.white;
  s.put(p.ballLo, foreMat, foreCol, _t(E), (a.upperR + a.foreR) * 0.47, [0, 0, 0], foreMat === 'skin' ? skinOpt : undefined);
  s.seg(p.muscle, foreMat, foreCol, E.clone().sub(fDir.clone().multiplyScalar(a.foreR * 0.5)), Wr, a.foreR, a.foreR * 0.92, foreMat === 'skin' ? skinOpt : undefined);
  if (a.sleeve === 'full') {
    s.band('cloth', a.cuffColor, Wr.clone().sub(fDir.clone().multiplyScalar(0.9)), fDir, a.foreR * 0.95, 1.4);
  } else if (a.sleeve === 'rolled') {
    s.band('cloth', a.sleeveColor, E.clone().add(fDir.clone().multiplyScalar(1.4)), fDir, a.foreR * 1.12, 1.8);
  }
  if (a.wrap !== undefined) {
    s.seg(p.cyl, 'cloth', a.wrap, Wr.clone().sub(fDir.clone().multiplyScalar(1.6)), Wr.clone().add(fDir.clone().multiplyScalar(0.3)), a.foreR * 0.8);
  }
  if (a.gauntlet && a.glove !== undefined) {
    s.seg(p.frustum, 'matte', a.glove, Wr.clone().sub(fDir.clone().multiplyScalar(3.4)), Wr.clone().add(fDir.clone().multiplyScalar(0.4)), a.foreR * 1.22);
  }
  // Hand (mitt + thumb)
  const handMat: MatKey = a.glove !== undefined ? 'matte' : 'skin';
  const handCol = a.glove !== undefined ? a.glove : C.white;
  const hOpt = handMat === 'skin' ? skinOpt : undefined;
  s.aligned(p.ball, handMat, handCol, H, fDir, 'y', [a.hs * 0.78, a.hs * 1.05, a.hs * 0.62], hOpt);
  const thumbDir = new THREE.Vector3().crossVectors(fDir, new THREE.Vector3(side, 0, 0)).normalize();
  if (thumbDir.y < 0) thumbDir.negate();
  s.aligned(p.ballLo, handMat, handCol, H.clone().add(thumbDir.multiplyScalar(a.hs * 0.55)), fDir, 'y', [a.hs * 0.3, a.hs * 0.6, a.hs * 0.3], hOpt);
}

/* ----------------------------------------------------------------------------
 * Class sculpts
 * ------------------------------------------------------------------------- */

interface GlowSpec {
  pos: V3;
  scale: V3;
  color: number;
  opacity: number;
}

interface ClassLayout {
  hipY: number;
  legX: number;
  shoulderL: V3;
  shoulderR: V3;
  weapon: V3;
  glow?: GlowSpec;
}

function buildScout(s: Sculptor): ClassLayout {
  const p = getProtos();
  const hipY = 30;
  const legX = 4.4;
  const leg: LegCfg = {
    hipY,
    thighR: 3.3,
    calfR: 2.6,
    kneeZ: 0.9,
    pants: C.khaki,
    pantsEnd: -20.8,
    cuff: C.khakiDark,
    pocket: C.khakiDark,
    sock: { color: C.sock, stripe: C.bluShirt, r: 2.3, top: -20.2 },
    boot: { shaftTop: null, shaftR: 0, color: C.sneaker, sole: C.sneakerSole, footLen: 4.9, footW: 2.5, footH: 2.0 },
  };
  buildLeg(s, 'leftLeg', leg, -1);
  buildLeg(s, 'rightLeg', leg, 1);

  buildPelvis(s, C.khaki, [7.0, 6.2, 5.0], 0.6);
  const tb = buildTorso(s, 'athletic', 2.5, 27, 8.0, 5.0, C.bluShirt);
  buildBelt(s, 3.2, 6.95, 5.05, 1.4, C.leatherDark);
  s.ring('cloth', C.bluDark, [0, 26.2, 0.15], 2.9, 2.5, 0.75);
  // Dog tags on a chain
  s.seg(p.cylLo, 'metal', C.steel, [-1.9, 26.2, 1.8], [-0.1, 19.3, 5.0], 0.13);
  s.seg(p.cylLo, 'metal', C.steel, [1.9, 26.2, 1.8], [0.1, 19.3, 5.0], 0.13);
  s.aligned(p.puckLo, 'metal', C.steel, [-0.35, 18.6, 5.0], [0, 0.1, 1], 'y', [0.7, 0.14, 1.0]);
  s.aligned(p.puckLo, 'metal', C.steel, [0.45, 18.3, 5.08], [0.1, 0.1, 1], 'y', [0.7, 0.14, 1.0]);
  // Messenger bag strap (left shoulder -> right hip) + satchel
  torsoStrap(s, tb, 0.5, 0.33, 0.045, 1.05, 'matte', C.leather);
  s.aligned(p.puck, 'matte', C.leather, [-7.3, 4.0, -0.6], [-1, 0, 0], 'y', [3.9, 1.7, 3.6]);
  s.aligned(p.puck, 'matte', C.leatherDark, [-8.0, 5.3, -0.6], [-1, 0.25, 0], 'y', [3.0, 0.5, 3.75]);
  s.aligned(p.puckLo, 'metal', C.brass, [-8.35, 4.0, -0.6], [-1, 0, 0], 'y', [0.6, 0.3, 0.5]);

  // Head, cap & headset
  const face = buildHead(s, {
    shape: 'std',
    cy: 33.6,
    h: 11.6,
    hx: 3.75,
    hz: 4.4,
    nose: [0.62, 1.05, 0.9],
    ear: [0.45, 1.15, 0.85],
    neckR: 2.2,
    neckBase: 25,
  });
  s.put(p.dome, 'cloth', C.bluShirt, [0, 39.4, 0.25], [4.15, 5.2, 4.75], [-0.05, 0, 0]);
  s.put(p.cylOpen, 'cloth', C.bluDark, [0, 37.25, 0.25], [4.2, 0.9, 4.8]);
  s.put(p.puck, 'cloth', C.bluDark, [0, 37.1, 6.0], [2.95, 0.38, 3.1], [0.18, 0, 0]);
  s.put(p.ballLo, 'cloth', C.bluDark, [0, 41.9, 0.25], 0.5);
  const earL = face(0.5, -0.25);
  s.aligned(p.puckLo, 'matte', C.black, [earL.x - 0.45, earL.y, earL.z], [-1, 0, 0], 'y', [1.5, 0.9, 1.5]);
  s.seg(p.cylLo, 'matte', C.black, [earL.x - 0.5, earL.y - 0.6, earL.z + 0.7], [-2.3, 30.2, 4.3], 0.22);
  s.put(p.ballLo, 'matte', C.black, [-2.2, 30.1, 4.4], 0.5);

  // Arms onto the scattergun
  const WP: V3 = [1.5, 12.5, 7.5];
  const shoulderR: V3 = [8.3, 22.6, 0.2];
  const shoulderL: V3 = [-8.3, 22.6, 0.2];
  const arm = {
    upperLen: 9.4,
    foreLen: 8.6,
    upperR: 2.2,
    foreR: 2.0,
    deltR: 2.7,
    sleeve: 'short' as const,
    sleeveColor: C.bluShirt,
    cuffColor: C.bluDark,
    wrap: C.sock,
    hs: 1.55,
  };
  buildArm(s, 'rightArm', { ...arm, shoulder: shoulderR, hand: add3(WP, [0, -0.9, -1.2]) }, 'scout');
  buildArm(s, 'leftArm', { ...arm, shoulder: shoulderL, hand: add3(WP, [0, -1.0, 5.0]) }, 'scout');

  // Double-barrel Scattergun
  s.at('weapon');
  s.seg(p.frustum, 'wood', C.white, [0, -2.3, -9.5], [0, -0.3, -2.2], 1.05, 1.9);
  s.seg(p.cyl, 'metal', C.gunmetal, [0, 0.3, -1.4], [0, 0.3, 2.6], 1.25, 1.45);
  s.seg(p.cylLo, 'metal', C.steel, [-1.35, 0.2, 2.2], [1.35, 0.2, 2.2], 0.55);
  for (const x of [-0.72, 0.72]) s.seg(p.cyl, 'metal', C.darkSteel, [x, 0.95, 2.4], [x, 0.95, 15.5], 0.72);
  s.seg(p.cylLo, 'metal', C.gunmetal, [0, 1.62, 2.6], [0, 1.62, 15.2], 0.24);
  s.put(p.ballLo, 'metal', C.brass, [0, 1.95, 15.1], 0.3);
  s.seg(p.cyl, 'wood', C.white, [0, -0.05, 3.0], [0, -0.05, 10.5], 1.35, 0.95);
  s.put(p.torusThin, 'metal', C.darkSteel, [0, -1.15, 0.1], [0.95, 0.95, 1.5], [0, Math.PI / 2, 0]);
  s.ringAligned('metal', C.darkSteel, [0, 0.95, 15.3], [0, 0, 1], 1.6, 0.5);

  buildStockPistol(s, 'weaponSecondary');
  buildStockBat(s, 'weaponMelee');

  return { hipY, legX, shoulderL, shoulderR, weapon: WP };
}

function buildSoldier(s: Sculptor): ClassLayout {
  const p = getProtos();
  const hipY = 30;
  const legX = 5.0;
  const leg: LegCfg = {
    hipY,
    thighR: 4.0,
    calfR: 3.2,
    kneeZ: 0.8,
    pants: C.khakiDark,
    boot: { shaftTop: -16.5, shaftR: 3.15, color: C.boot, sole: C.sole, footLen: 5.8, footW: 3.2, footH: 2.6 },
  };
  buildLeg(s, 'leftLeg', leg, -1);
  buildLeg(s, 'rightLeg', leg, 1);

  buildPelvis(s, C.khakiDark, [8.2, 6.5, 6.0], 0.5);
  const tb = buildTorso(s, 'athletic', 2.0, 30.5, 10.2, 6.6, C.bluCoat);
  s.put(p.skirt, 'cloth', C.bluCoat, [0, -4.5, 0], [8.4, 15, 6.6], [0, 0, 0], { shadow: true });
  buildBelt(s, 3.2, 8.6, 6.8, 1.8, C.leatherDark);
  s.put(p.puck, 'matte', C.khaki, [0, 17.0, -7.8], [5.8, 13.0, 4.2]);
  s.put(p.puck, 'matte', C.khakiDark, [0, 22.8, -8.2], [5.9, 3.2, 4.5]);
  for (const sx of [-2.4, 2.4]) {
    s.seg(p.cylLo, 'matte', C.leather, [sx, 10.5, -9.8], [sx, 23.2, -9.8], 0.48);
    s.put(p.puckLo, 'metal', C.brass, [sx, 16.5, -10.1], [0.85, 0.7, 0.4]);
  }
  // Two columns of brass coat buttons
  for (const yy of [9, 13, 17]) {
    const t = (yy - tb.waistY) / (tb.topY - tb.waistY);
    for (const sd of [-1, 1]) {
      const bp = torsoPoint(tb, t, sd * 0.36, 1.02);
      s.put(p.ballLo, 'metal', C.brass, _t(bp), 0.42);
    }
  }
  // Coat collar
  s.ring('cloth', C.bluDark, [0, 29.6, 0.1], 3.6, 3.2, 1.0);
  // Leather chest harness + 2 ribbed olive grenades
  const sC = 0.52;
  const sS = -0.3;
  torsoStrap(s, tb, sC, sS, 0.05, 1.05, 'matte', C.leather);
  for (const phi of [-0.3, 0.32]) {
    const f = strapFrame(tb, sC, sS, phi, 1.05);
    const c = f.p.clone().add(f.normal.clone().multiplyScalar(1.6));
    s.aligned(p.grenade, 'matte', C.olive, c, f.across, 'y', [1.45, 3.1, 1.45]);
    s.seg(p.cylLo, 'metal', C.darkSteel, c.clone().add(f.across.clone().multiplyScalar(1.3)), c.clone().add(f.across.clone().multiplyScalar(2.2)), 0.62);
    s.aligned(p.torusThin, 'metal', C.steel, c.clone().add(f.across.clone().multiplyScalar(2.3)).add(f.normal.clone().multiplyScalar(0.6)), f.normal, 'z', [0.55, 0.55, 2]);
  }

  // Stern head under a deep rounded M1 steel helmet
  buildHead(s, {
    shape: 'square',
    cy: 37.8,
    h: 12.5,
    hx: 4.2,
    hz: 4.8,
    nose: [0.7, 1.1, 0.95],
    ear: [0.5, 1.2, 0.9],
    neckR: 2.7,
    neckBase: 28.5,
  });
  faceFeature(s, p.ball, new THREE.Vector3(0, 33.1, 3.55), [1.7, 1.15, 1.3], faceRect(0.4, 0.6, 0.04, 0.24));
  s.put(p.helmet, 'metal', C.helmet, [0, 43.1, 0.15], [6.3, 10.6, 6.9], [0.04, 0, 0]);

  const WP: V3 = [9.8, 30.8, 1.0];
  const shoulderR: V3 = [10.3, 25.6, 0];
  const shoulderL: V3 = [-10.3, 25.6, 0];
  const arm = {
    upperLen: 10.4,
    foreLen: 9.6,
    upperR: 3.0,
    foreR: 2.6,
    deltR: 3.6,
    sleeve: 'full' as const,
    sleeveColor: C.bluCoat,
    cuffColor: C.bluDark,
    glove: C.leatherDark,
    hs: 1.8,
  };
  buildArm(s, 'rightArm', { ...arm, shoulder: shoulderR, hand: add3(WP, [0, -5.0, 4.0]), pole: [0.7, -1, 0.1] }, 'soldier');
  buildArm(s, 'leftArm', { ...arm, shoulder: shoulderL, hand: add3(WP, [-0.8, -6.0, 11.0]), pole: [-0.6, -1, -0.2] }, 'soldier');

  s.at('weapon');
  s.seg(p.cyl, 'metal', C.olive, [0, 0, -13], [0, 0, 14], 3.0);
  s.seg(p.frustum, 'metal', C.darkSteel, [0, 0, -13], [0, 0, -17.5], 2.95);
  s.seg(p.bell, 'metal', C.darkSteel, [0, 0, 13.5], [0, 0, 18.8], 3.0);
  s.ringAligned('metal', C.steel, [0, 0, 18.8], [0, 0, 1], 4.35, 0.9);
  s.seg(p.frustum, 'metal', C.brass, [0, 0, 16.5], [0, 0, 21.2], 1.65);
  for (const z of [-7, 4, 11]) s.band('metal', C.oliveDark, [0, 0, z], [0, 0, 1], 3.12, 1.3);
  s.seg(p.cylLo, 'matte', C.black, [0, -2.6, 4.6], [0, -7.0, 3.6], 0.95);
  s.put(p.torusThin, 'metal', C.darkSteel, [0, -3.7, 5.9], [1.1, 1.1, 1.5], [0, Math.PI / 2, 0]);
  s.seg(p.cyl, 'wood', C.white, [-0.8, -2.6, 10.6], [-0.8, -7.0, 11.3], 1.0);
  s.seg(p.cylLo, 'metal', C.darkSteel, [0, 2.7, 12], [0, 4.5, 12], 0.3);
  s.ringAligned('metal', C.darkSteel, [0, 4.9, 12], [0, 0, 1], 0.7, 0.3);
  s.seg(p.cylLo, 'metal', C.darkSteel, [0, 2.7, -5], [0, 4.0, -5], 0.35);
  s.aligned(p.puckLo, 'matte', C.leatherDark, [0, -2.9, -3.0], [0, 1, 0], 'y', [2.2, 0.8, 4.0]);

  buildStockShotgun(s, 'weaponSecondary', [0, -6.5, 4.5]);
  buildStockShovel(s, 'weaponMelee', [0, -5.5, 5.5]);

  return {
    hipY,
    legX,
    shoulderL,
    shoulderR,
    weapon: WP,
    glow: { pos: [0, 0, 19.2], scale: [3.8, 3.8, 3.8], color: 0xffaa44, opacity: 0 },
  };
}

function buildPyro(s: Sculptor): ClassLayout {
  const p = getProtos();
  const hipY = 29;
  const legX = 5.2;
  const leg: LegCfg = {
    hipY,
    thighR: 4.1,
    calfR: 3.4,
    kneeZ: 0.8,
    pants: C.bluSuit,
    kneePad: C.rubber,
    boot: { shaftTop: -17, shaftR: 3.4, color: C.rubber, sole: C.sole, footLen: 5.8, footW: 3.3, footH: 2.7 },
  };
  buildLeg(s, 'leftLeg', leg, -1);
  buildLeg(s, 'rightLeg', leg, 1);

  buildPelvis(s, C.bluSuit, [8.4, 6.5, 6.6], 0.5);
  const tb = buildTorso(s, 'padded', 2.0, 31.0, 10.0, 7.4, C.bluSuit);
  // Quilted padding bands across the insulated torso
  for (const t of [0.3, 0.5, 0.7]) {
    s.put(p.cylOpen, 'cloth', C.bluSuitDark, [0, torsoY(tb, t), 0], [tb.fn(t) * tb.sx * 1.015, 0.75, tb.fn(t) * tb.sz * 1.015]);
  }
  s.put(p.ribbed, 'cloth', C.bluSuitDark, [0, 32.3, 0.3], [4.5, 6.4, 4.6]);
  buildBelt(s, 4.0, 8.4, 6.5, 1.8, C.leatherDark);
  // Napalm canisters on the belt
  for (const a of [0.45, 0.9, -0.55]) {
    const x = Math.sin(a) * 8.9;
    const z = Math.cos(a) * 7.0;
    s.seg(p.cylLo, 'metal', C.red, [x, 2.4, z], [x, 6.0, z], 0.95);
    s.seg(p.cylLo, 'metal', C.darkSteel, [x, 6.0, z], [x, 6.6, z], 0.7);
  }
  // Chest harness strap holding the tank
  torsoLayer(s, tb, 0.6, 0.66, 1.03, 'matte', C.leatherDark);
  // Red/yellow banded propane tank on the back
  const tankZ = -10.0;
  s.put(p.tank, 'metal', C.red, [0, 16.5, tankZ], [3.8, 21, 3.8]);
  for (const y of [10, 23]) s.put(p.cylOpen, 'metal', C.yellow, [0, y, tankZ], [3.88, 1.1, 3.88]);
  s.seg(p.cylLo, 'metal', C.brass, [0, 26.8, tankZ], [0, 28.4, tankZ], 0.9);
  s.ring('metal', C.darkSteel, [0, 28.6, tankZ], 1.1, 1.1, 0.25, false);
  const hose = new THREE.TubeGeometry(
    new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 28.2, tankZ),
      new THREE.Vector3(5, 30.2, -8.6),
      new THREE.Vector3(12.4, 20, -5.5),
      new THREE.Vector3(11, 9, 0),
      new THREE.Vector3(6.5, 6.4, 4.5),
      new THREE.Vector3(3.6, 8.2, 3.2),
    ]),
    16,
    0.55,
    5,
    false
  );
  s.putMatrix(s.track(hose), 'matte', C.black, new THREE.Matrix4());

  // Sculpted rubber gas-mask hood
  const face = buildHead(s, {
    shape: 'std',
    cy: 40.75,
    h: 12.5,
    hx: 4.9,
    hz: 5.3,
    nose: [0, 0, 0],
    ear: [0, 0, 0],
    neckR: 3.7,
    neckBase: 28.5,
    neckMat: 'cloth',
    neckColor: C.bluSuitDark,
  });
  for (const sd of [-1, 1]) {
    const u = sd * 0.068;
    const gp = face(0.53, u);
    const dir = new THREE.Vector3(Math.sin(u * TAU) * 0.8, 0.05, Math.cos(u * TAU));
    s.aligned(p.puck, 'glass', 0xffc864, gp.clone().add(dir.clone().multiplyScalar(0.1)), dir, 'y', [1.62, 0.52, 1.62]);
    s.aligned(p.torus, 'metal', C.brass, gp.clone().add(dir.clone().multiplyScalar(0.16)), dir, 'z', [1.7, 1.7, 1.65]);
  }
  s.ring('metal', C.brass, [0, 30.6, 0.3], 4.8, 4.9, 0.65);
  const snA = face(0.36);
  snA.z -= 0.6;
  const snDir = new THREE.Vector3(0, -0.5, 1).normalize();
  const snB = snA.clone().add(snDir.clone().multiplyScalar(3.0));
  s.seg(p.frustum, 'matte', C.rubber, snA, snB, 1.95);
  s.seg(p.cyl, 'metal', C.darkSteel, snB.clone().sub(snDir.clone().multiplyScalar(0.3)), snB.clone().add(snDir.clone().multiplyScalar(1.5)), 1.55);
  s.ringAligned('metal', C.steel, snB.clone().add(snDir.clone().multiplyScalar(1.5)), snDir, 1.5, 0.8);

  const WP: V3 = [3.6, 12.5, 9.0];
  const shoulderR: V3 = [10.4, 25.5, 0];
  const shoulderL: V3 = [-10.4, 25.5, 0];
  const arm = {
    upperLen: 10.0,
    foreLen: 9.6,
    upperR: 3.1,
    foreR: 2.8,
    deltR: 3.7,
    sleeve: 'full' as const,
    sleeveColor: C.bluSuit,
    cuffColor: C.bluSuitDark,
    glove: C.rubber,
    gauntlet: true,
    hs: 1.95,
  };
  buildArm(s, 'rightArm', { ...arm, shoulder: shoulderR, hand: add3(WP, [0, -3.2, -4.0]) }, 'pyro');
  buildArm(s, 'leftArm', { ...arm, shoulder: shoulderL, hand: add3(WP, [-3.4, 1.4, 5.5]) }, 'pyro');

  // Industrial Flamethrower
  s.at('weapon');
  s.seg(p.cyl, 'metal', C.gunmetal, [0, 0, -6], [0, 0, 10], 1.55);
  s.put(p.ballLo, 'metal', C.gunmetal, [0, 0, -6], 1.55);
  s.seg(p.cyl, 'metal', C.darkSteel, [0, 0.2, 4], [0, 0.2, 12.5], 2.15);
  s.seg(p.bell, 'metal', C.darkSteel, [0, 0.2, 12.5], [0, 0.2, 15.6], 2.15);
  s.seg(p.tank, 'metal', C.red, [0, -3.3, -4.5], [0, -3.3, 7.5], 2.0);
  for (const z of [-1.2, 4.2]) s.band('metal', C.yellow, [0, -3.3, z], [0, 0, 1], 2.07, 1.1);
  const pipe1 = new THREE.TubeGeometry(
    new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, -2.0, 7.3),
      new THREE.Vector3(0, -1.6, 9.3),
      new THREE.Vector3(0, -1.9, 12.0),
      new THREE.Vector3(0, -1.5, 15.0),
    ]),
    8,
    0.32,
    5,
    false
  );
  const pipe2 = new THREE.TubeGeometry(
    new THREE.CatmullRomCurve3([
      new THREE.Vector3(1.2, -2.2, -3),
      new THREE.Vector3(1.8, -0.8, 2),
      new THREE.Vector3(1.6, 0.4, 7.5),
    ]),
    8,
    0.3,
    5,
    false
  );
  s.putMatrix(s.track(pipe1), 'metal', C.copper, new THREE.Matrix4());
  s.putMatrix(s.track(pipe2), 'metal', C.copper, new THREE.Matrix4());
  s.seg(p.cylLo, 'matte', C.black, [0, -1.0, -3.5], [0, -5.2, -4.6], 0.95);
  s.seg(p.cylLo, 'matte', C.black, [-1.4, 0.8, 5.5], [-4.2, 1.6, 5.5], 0.75);
  s.put(p.ballLo, 'metal', C.brass, [0, -1.5, 15.2], 0.6);

  buildStockShotgun(s, 'weaponSecondary', [0, 0.5, 2.0]);
  buildStockFireAxe(s, 'weaponMelee', [0, -1.0, 4.0]);

  return {
    hipY,
    legX,
    shoulderL,
    shoulderR,
    weapon: WP,
    glow: { pos: [0, -1.4, 16.3], scale: [0.95, 0.95, 1.6], color: 0xff7b24, opacity: 0.85 },
  };
}

function buildDemoman(s: Sculptor): ClassLayout {
  const p = getProtos();
  const hipY = 30;
  const legX = 5.1;
  const leg: LegCfg = {
    hipY,
    thighR: 3.9,
    calfR: 3.2,
    kneeZ: 0.8,
    pants: C.pantsDark,
    boot: { shaftTop: -18, shaftR: 3.05, color: C.boot, sole: C.sole, footLen: 5.6, footW: 3.1, footH: 2.6 },
  };
  buildLeg(s, 'leftLeg', leg, -1);
  buildLeg(s, 'rightLeg', leg, 1);

  buildPelvis(s, C.pantsDark, [8.0, 6.5, 6.0], 0.5);
  const tb = buildTorso(s, 'athletic', 2.0, 30.0, 9.8, 6.4, C.bluMid);
  // EOD blast vest + high protective collar
  torsoLayer(s, tb, 0.12, 0.86, 1.07, 'cloth', C.vestSlate);
  s.put(p.collarOpen, 'cloth', C.vestSlate, [0, 30.4, -0.1], [4.7, 3.4, 4.4]);
  // Chest armour plates with yellow trim
  for (const sd of [-1, 1]) {
    const cp = torsoPoint(tb, 0.6, sd * 0.33, 1.1);
    const n = new THREE.Vector3(sd * 0.3, 0.05, 1);
    s.aligned(p.puckLo, 'matte', C.yellow, cp, n, 'y', [3.0, 0.45, 3.4]);
    s.aligned(p.puckLo, 'matte', C.vestDark, cp.clone().add(n.clone().normalize().multiplyScalar(0.25)), n, 'y', [2.6, 0.5, 3.0]);
  }
  // Explosive pouches with yellow flaps
  for (const a of [-0.95, -0.35, 0.35, 0.95]) {
    const pp = torsoPoint(tb, 0.25, a, 1.12);
    const n = new THREE.Vector3(Math.sin(a), 0, Math.cos(a));
    s.aligned(p.puckLo, 'matte', C.vestDark, pp, n, 'y', [1.5, 1.0, 1.9]);
    s.aligned(p.puckLo, 'matte', C.yellow, pp.clone().add(new THREE.Vector3(0, 1.2, 0)).add(n.clone().multiplyScalar(0.25)), n, 'y', [1.55, 0.6, 0.75]);
  }
  // Belt with black/yellow grenades
  buildBelt(s, 3.0, 8.1, 6.3, 1.7, C.leatherDark);
  for (const a of [0.8, 1.25, -1.15]) {
    const gp: V3 = [Math.sin(a) * 9.0, 2.3, Math.cos(a) * 7.2];
    s.put(p.ballLo, 'metal', C.black, gp, [1.35, 1.5, 1.35]);
    s.band('metal', C.yellow, gp, [0, 1, 0], 1.38, 0.55);
  }
  torsoStrap(s, tb, 0.55, 0.3, 0.04, 1.13, 'matte', C.leather);

  // Head with iconic eyepatch & knit beanie
  const face = buildHead(s, {
    shape: 'std',
    cy: 37.6,
    h: 12.6,
    hx: 4.1,
    hz: 4.7,
    nose: [0.7, 1.1, 0.95],
    ear: [0.5, 1.2, 0.9],
    neckR: 2.6,
    neckBase: 28,
  });
  const patchP = face(0.5, 0.064);
  s.aligned(p.puckLo, 'matte', C.black, patchP.clone().add(new THREE.Vector3(0, 0, 0.05)), [0.4, 0, 1], 'y', [1.35, 0.42, 1.1]);
  s.put(p.dome, 'cloth', C.bluNavy, [0, 44.6, 0.3], [4.15, 6.8, 4.75]);
  s.ring('cloth', C.bluNavy, [0, 41.5, 0.3], 4.08, 4.7, 0.95);

  const WP: V3 = [1.5, 15.5, 6.5];
  const shoulderR: V3 = [10.0, 25.0, 0];
  const shoulderL: V3 = [-10.0, 25.0, 0];
  const arm = {
    upperLen: 10.5,
    foreLen: 9.8,
    upperR: 2.9,
    foreR: 2.6,
    deltR: 3.5,
    sleeve: 'full' as const,
    sleeveColor: C.bluMid,
    cuffColor: C.bluDark,
    hs: 1.75,
  };
  buildArm(s, 'rightArm', { ...arm, shoulder: shoulderR, hand: add3(WP, [0, -1.6, -2.2]) }, 'demoman');
  buildArm(s, 'leftArm', { ...arm, shoulder: shoulderL, hand: add3(WP, [0, -3.0, 6.8]) }, 'demoman');

  // Revolving 6-chamber Grenade Launcher
  s.at('weapon');
  s.seg(p.frustum, 'wood', C.white, [0, -2.4, -10], [0, -0.4, -2.8], 1.15, 2.0);
  s.seg(p.cyl, 'metal', C.gunmetal, [0, 0.2, -3], [0, 0.2, 0.8], 1.4, 1.7);
  s.seg(p.cyl, 'metal', C.darkSteel, [0, 0.4, 0.6], [0, 0.4, 6.4], 3.1);
  s.band('metal', C.bluMetal, [0, 0.4, 3.5], [0, 0, 1], 3.18, 1.6);
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU;
    const x = Math.cos(a) * 1.9;
    const y = 0.4 + Math.sin(a) * 1.9;
    s.seg(p.cylLo, 'metal', C.black, [x, y, 6.2], [x, y, 6.75], 0.72);
  }
  s.put(p.ballLo, 'metal', C.steel, [0, 0.4, 6.6], 0.65);
  s.seg(p.cyl, 'metal', C.gunmetal, [0, 1.3, 6.4], [0, 1.3, 14.5], 1.45);
  s.ringAligned('metal', C.darkSteel, [0, 1.3, 14.5], [0, 0, 1], 1.5, 0.8);
  s.seg(p.cylLo, 'wood', C.white, [0, -1.2, 6.6], [0, -4.4, 7.2], 0.9);
  s.put(p.torusThin, 'metal', C.darkSteel, [0, -1.3, -1.0], [1.0, 1.0, 1.5], [0, Math.PI / 2, 0]);

  buildStockStickyLauncher(s, 'weaponSecondary');
  buildStockBottle(s, 'weaponMelee');

  return { hipY, legX, shoulderL, shoulderR, weapon: WP };
}

function buildHeavy(s: Sculptor): ClassLayout {
  const p = getProtos();
  const hipY = 28;
  const legX = 6.6;
  const leg: LegCfg = {
    hipY,
    thighR: 5.0,
    calfR: 4.2,
    kneeZ: 1.0,
    pants: C.heavyPants,
    boot: { shaftTop: -16.5, shaftR: 4.0, color: C.boot, sole: C.sole, footLen: 6.3, footW: 3.8, footH: 3.0 },
  };
  buildLeg(s, 'leftLeg', leg, -1);
  buildLeg(s, 'rightLeg', leg, 1);

  buildPelvis(s, C.heavyPants, [10.5, 7.0, 8.0], 0.5);
  const tb = buildTorso(s, 'barrel', 2.5, 38.5, 15.0, 10.0, C.bluShirt);
  // Trapezius mass
  s.put(p.ball, 'cloth', C.bluShirt, [0, 37.4, -1.4], [8.4, 4.2, 6.0], [0, 0, 0], { shadow: true });
  // Dark tactical vest over the BLU shirt
  torsoLayer(s, tb, 0.08, 0.7, 1.045, 'cloth', C.vestDark);
  buildBelt(s, 3.0, 10.6, 7.6, 2.0, C.leatherDark);
  // Diagonal leather bandolier with brass/copper shells
  const bC = 0.55;
  const bS = -0.33;
  torsoStrap(s, tb, bC, bS, 0.045, 1.1, 'matte', C.leather);
  for (let i = 0; i < 7; i++) {
    const phi = -0.62 + i * (1.24 / 6);
    const f = strapFrame(tb, bC, bS, phi, 1.1);
    const c = f.p.clone().add(f.normal.clone().multiplyScalar(0.55));
    s.seg(
      p.bullet,
      'metal',
      (_x, y) => (y > 0.24 ? C.copper : C.brass),
      c.clone().sub(f.across.clone().multiplyScalar(1.7)),
      c.clone().add(f.across.clone().multiplyScalar(1.7)),
      0.58
    );
  }

  // Bald stern head with heavy brow and strong chin
  const face = buildHead(s, {
    shape: 'square',
    cy: 46.75,
    h: 14.5,
    hx: 4.9,
    hz: 5.5,
    z: 0.6,
    nose: [0.95, 1.4, 1.2],
    ear: [0.6, 1.5, 1.1],
    neckR: 4.2,
    neckBase: 35.5,
  });
  const brow = face(0.585);
  brow.z -= 0.75;
  faceFeature(s, p.ball, brow, [3.7, 0.95, 1.3], faceRect(0.34, 0.66, 0.53, 0.64));
  const chin = face(0.14);
  chin.z -= 0.9;
  faceFeature(s, p.ball, chin, [2.2, 1.45, 1.35], faceRect(0.4, 0.6, 0.04, 0.24));

  const WP: V3 = [5.0, 11.0, 12.5];
  const shoulderR: V3 = [15.6, 31.0, 0];
  const shoulderL: V3 = [-15.6, 31.0, 0];
  const arm = {
    upperLen: 12.8,
    foreLen: 11.8,
    upperR: 4.4,
    foreR: 4.0,
    deltR: 5.4,
    sleeve: 'short' as const,
    sleeveColor: C.bluShirt,
    cuffColor: C.bluDark,
    hs: 2.3,
  };
  buildArm(s, 'rightArm', { ...arm, shoulder: shoulderR, hand: add3(WP, [0, -3.6, -10.2]) }, 'heavy');
  buildArm(s, 'leftArm', { ...arm, shoulder: shoulderL, hand: add3(WP, [0, 8.2, -2.0]), pole: [-1, -0.4, -0.3] }, 'heavy');

  // Massive BLU Minigun
  s.at('weapon');
  s.seg(p.cyl, 'metal', C.gunmetal, [0, 0, -9], [0, 0, 4.5], 4.2, 4.6);
  s.put(p.ball, 'metal', C.gunmetal, [0, 0, -9], [4.2, 4.6, 2.6]);
  s.seg(p.cyl, 'metal', C.bluMetal, [0, 0, 4.5], [0, 0, 5.6], 3.4);
  s.seg(p.cyl, 'metal', C.bluMetal, [-3.6, -6.0, -3.5], [3.6, -6.0, -3.5], 4.6);
  for (const x of [-3.3, 3.3]) s.band('metal', C.steel, [x, -6.0, -3.5], [1, 0, 0], 4.72, 0.9);
  const handle = new THREE.TubeGeometry(
    new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 4.3, -6.5),
      new THREE.Vector3(0, 8.0, -4.5),
      new THREE.Vector3(0, 8.2, -0.5),
      new THREE.Vector3(0, 4.3, 2.0),
    ]),
    10,
    0.65,
    5,
    false
  );
  s.putMatrix(s.track(handle), 'matte', C.black, new THREE.Matrix4());
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU;
    const x = Math.cos(a) * 1.75;
    const y = Math.sin(a) * 1.75;
    s.seg(p.cylLo, 'metal', C.darkSteel, [x, y, 5.6], [x, y, 23], 0.62);
  }
  s.seg(p.cylLo, 'metal', C.steel, [0, 0, 5.6], [0, 0, 23.4], 0.7);
  s.seg(p.cyl, 'metal', C.darkSteel, [0, 0, 12.5], [0, 0, 13.6], 2.85);
  s.seg(p.cyl, 'metal', C.bluMetal, [0, 0, 21.2], [0, 0, 22.3], 2.85);
  s.seg(p.cylLo, 'matte', C.black, [0, -1.6, -9.8], [0, -6.0, -10.8], 1.0);

  buildStockShotgun(s, 'weaponSecondary', [0, 1.5, 0.5]);

  return {
    hipY,
    legX,
    shoulderL,
    shoulderR,
    weapon: WP,
    glow: { pos: [0, 0, 24.5], scale: [4.4, 4.4, 4.4], color: 0xffbb33, opacity: 0 },
  };
}

function buildStockPistol(s: Sculptor, group: GroupKey): void {
  const p = getProtos();
  s.at(group);
  s.seg(p.cyl, 'metal', C.darkSteel, [0, 0.9, -1.0], [0, 0.9, 8.2], 0.85, 1.15);
  s.seg(p.cylLo, 'metal', C.gunmetal, [0, 0.2, -0.8], [0, 0.2, 7.6], 0.68, 0.85);
  s.seg(p.cylLo, 'matte', C.black, [0, -0.1, -0.3], [0, -4.6, -1.7], 0.85, 1.1);
  s.put(p.torusThin, 'metal', C.darkSteel, [0, -1.0, 1.6], [0.75, 0.75, 1.2], [0, Math.PI / 2, 0]);
}

function buildStockShotgun(s: Sculptor, group: GroupKey, offset: V3 = [0, 0, 0]): void {
  const p = getProtos();
  const [ox, oy, oz] = offset;
  s.at(group);
  s.seg(p.frustum, 'wood', C.white, [ox, oy - 2.1, oz - 8.8], [ox, oy - 0.1, oz - 1.5], 0.95, 1.75);
  s.seg(p.cyl, 'metal', C.gunmetal, [ox, oy + 0.4, oz - 1.4], [ox, oy + 0.4, oz + 4.4], 1.15, 1.45);
  s.seg(p.cyl, 'metal', C.darkSteel, [ox, oy + 1.0, oz + 4.2], [ox, oy + 1.0, oz + 16.5], 0.65);
  s.seg(p.cylLo, 'metal', C.gunmetal, [ox, oy - 0.1, oz + 4.2], [ox, oy - 0.1, oz + 14.5], 0.52);
  s.seg(p.cyl, 'wood', C.white, [ox, oy - 0.2, oz + 5.2], [ox, oy - 0.2, oz + 11.4], 1.18, 0.95);
  s.put(p.torusThin, 'metal', C.darkSteel, [ox, oy - 1.0, oz + 0.4], [0.9, 0.9, 1.4], [0, Math.PI / 2, 0]);
}

function buildStockStickyLauncher(s: Sculptor, group: GroupKey): void {
  const p = getProtos();
  s.at(group);
  s.seg(p.frustum, 'matte', C.black, [0, -1.4, -7.8], [0, 0.1, -1.8], 1.1, 1.9);
  s.seg(p.cyl, 'metal', C.gunmetal, [0, 0.6, -1.8], [0, 0.6, 5.2], 2.2);
  s.seg(p.cyl, 'metal', C.darkSteel, [0, 0.8, 5.0], [0, 0.8, 15.8], 1.75);
  s.seg(p.cyl, 'metal', C.bluMetal, [0, 0.8, 14.2], [0, 0.8, 16.4], 2.15);
  s.put(p.ball, 'metal', C.bluMetal, [0, -2.8, 3.2], [2.8, 2.8, 3.0]);
  s.seg(p.cylLo, 'matte', C.black, [0, -1.0, 9.0], [0, -4.4, 9.6], 0.88);
}

function buildStockBat(s: Sculptor, group: GroupKey): void {
  const p = getProtos();
  s.at(group);
  s.seg(p.cylLo, 'matte', C.black, [0, -2.5, 2.0], [0, 2.2, 3.4], 0.72);
  s.seg(p.frustum, 'metal', C.steel, [0, 2.0, 3.3], [0, 17.5, 8.2], 0.78, 1.65);
  s.put(p.ballLo, 'metal', C.steel, [0, 17.8, 8.3], 1.62);
}

function buildStockShovel(s: Sculptor, group: GroupKey, offset: V3 = [0, 0, 0]): void {
  const p = getProtos();
  const [ox, oy, oz] = offset;
  s.at(group);
  s.seg(p.cyl, 'wood', C.white, [ox, oy - 3.5, oz - 1.0], [ox, oy + 12.5, oz + 5.0], 0.72);
  s.aligned(p.puck, 'metal', C.darkSteel, [ox, oy + 14.8, oz + 5.9], [0, 0.35, 0.92], 'y', [3.2, 0.45, 4.4]);
}

function buildStockFireAxe(s: Sculptor, group: GroupKey, offset: V3 = [0, 0, 0]): void {
  const p = getProtos();
  const [ox, oy, oz] = offset;
  s.at(group);
  s.seg(p.cyl, 'wood', C.white, [ox, oy - 4.5, oz - 1.2], [ox, oy + 15.5, oz + 5.8], 0.72, 0.92);
  s.aligned(p.puck, 'metal', C.red, [ox, oy + 14.5, oz + 7.2], [1, 0, 0], 'y', [3.8, 0.65, 2.6]);
  s.aligned(p.puckLo, 'metal', C.steel, [ox, oy + 14.5, oz + 9.2], [1, 0, 0], 'y', [4.2, 0.32, 1.3]);
}

function buildStockBottle(s: Sculptor, group: GroupKey): void {
  const p = getProtos();
  s.at(group);
  s.seg(p.cyl, 'glass', 0x3b6e3c, [0, -1.0, 2.0], [0, 4.5, 4.0], 1.7);
  s.seg(p.frustum, 'glass', 0x3b6e3c, [0, 4.4, 4.0], [0, 7.6, 5.1], 1.7, 0.72);
  s.seg(p.cylLo, 'glass', 0x4b874d, [0, 7.5, 5.1], [0, 10.2, 6.0], 0.68);
  s.band('matte', C.khaki, [0, 1.8, 3.0], [0, 0.94, 0.34], 1.78, 2.6);
}

function buildStockMediGun(s: Sculptor, group: GroupKey): void {
  const p = getProtos();
  s.at(group);
  s.seg(p.cyl, 'metal', C.bluMetal, [0, 0.3, -4.0], [0, 0.3, 6.5], 2.2, 2.5);
  s.seg(p.cyl, 'metal', C.steel, [0, 0.4, 6.5], [0, 0.4, 15.8], 1.35);
  s.seg(p.bell, 'metal', C.darkSteel, [0, 0.4, 14.8], [0, 0.4, 18.8], 1.35);
  s.put(p.ball, 'glass', 0x7ae8ff, [0, 0.4, 18.4], 1.45);
  s.seg(p.cylLo, 'matte', C.black, [0, -1.6, -2.5], [0, -5.4, -3.5], 0.85);
  s.seg(p.cylLo, 'matte', C.black, [0, 2.2, 1.0], [0, 3.8, 7.2], 0.58);
}

function buildStockBonesaw(s: Sculptor, group: GroupKey): void {
  const p = getProtos();
  s.at(group);
  s.seg(p.cylLo, 'wood', C.white, [0, -2.2, 1.5], [0, 1.8, 2.5], 0.85);
  s.seg(p.cyl, 'metal', C.steel, [0, 1.8, 2.6], [0, 14.8, 7.8], 0.35, 1.45);
  s.seg(p.cylLo, 'metal', C.darkSteel, [0, 2.2, 4.1], [0, 14.2, 9.0], 0.2, 0.35);
}

function buildMedic(s: Sculptor): ClassLayout {
  const p = getProtos();
  const hipY = 32;
  const legX = 4.6;
  const leg: LegCfg = {
    hipY,
    thighR: 3.5,
    calfR: 2.8,
    kneeZ: 0.8,
    pants: C.pantsDark,
    boot: { shaftTop: -17.5, shaftR: 2.85, color: C.boot, sole: C.sole, footLen: 5.4, footW: 2.8, footH: 2.3 },
  };
  buildLeg(s, 'leftLeg', leg, -1);
  buildLeg(s, 'rightLeg', leg, 1);

  buildPelvis(s, C.pantsDark, [7.6, 6.2, 5.4], 0.5);
  const coatColor = 0xebe4d8;
  const coatTrim = 0xc5d0dc;
  const tb = buildTorso(s, 'athletic', 2.2, 30.5, 9.0, 5.8, coatColor);
  s.put(p.skirt, 'cloth', coatColor, [0, -6.0, 0], [8.2, 18.0, 6.2], [0, 0, 0], { shadow: true });
  buildBelt(s, 3.2, 8.0, 6.1, 1.5, C.leatherDark);
  s.ring('cloth', coatTrim, [0, 29.8, 0.2], 3.3, 2.9, 1.0);
  s.seg(p.cylLo, 'cloth', C.bluCoat, [0, 28.0, 5.0], [0, 18.5, 5.7], 1.05, 0.38);

  torsoStrap(s, tb, 0.5, 0.28, 0.045, 1.06, 'matte', C.leather);
  s.put(p.puck, 'metal', C.gunmetal, [0, 17.5, -7.2], [5.8, 12.5, 3.6]);
  s.seg(p.cyl, 'glass', 0x62e6ff, [-2.4, 12.0, -8.8], [-2.4, 22.8, -8.8], 1.52);
  s.seg(p.cyl, 'glass', 0x4fd8ff, [2.4, 12.0, -8.8], [2.4, 22.8, -8.8], 1.52);
  s.put(p.ballLo, 'metal', C.brass, [-2.4, 23.2, -8.8], 1.55);
  s.put(p.ballLo, 'metal', C.brass, [2.4, 23.2, -8.8], 1.55);

  const face = buildHead(s, {
    shape: 'std',
    cy: 38.2,
    h: 12.4,
    hx: 3.9,
    hz: 4.5,
    nose: [0.68, 1.15, 0.95],
    ear: [0.46, 1.15, 0.85],
    neckR: 2.35,
    neckBase: 28.8,
  });
  s.put(p.dome, 'matte', C.black, [0, 42.2, -0.2], [4.15, 3.8, 4.65], [-0.12, 0, 0]);
  const eyeL = face(0.54, -0.35);
  const eyeR = face(0.54, 0.35);
  s.ringAligned('metal', C.darkSteel, [eyeL.x, eyeL.y, eyeL.z + 0.55], [0, 0, 1], 1.15, 0.25);
  s.ringAligned('metal', C.darkSteel, [eyeR.x, eyeR.y, eyeR.z + 0.55], [0, 0, 1], 1.15, 0.25);
  s.seg(p.cylLo, 'metal', C.darkSteel, [eyeL.x + 1.0, eyeL.y, eyeL.z + 0.55], [eyeR.x - 1.0, eyeR.y, eyeR.z + 0.55], 0.16);

  const WP: V3 = [3.6, 13.5, 9.2];
  const shoulderR: V3 = [9.2, 25.4, 0.1];
  const shoulderL: V3 = [-9.2, 25.4, 0.1];
  const arm = {
    upperLen: 10.2,
    foreLen: 9.4,
    upperR: 2.5,
    foreR: 2.2,
    deltR: 3.0,
    sleeve: 'full' as const,
    sleeveColor: coatColor,
    cuffColor: C.bluSuit,
    glove: C.bluSuitDark,
    gauntlet: true,
    hs: 1.65,
  };
  buildArm(s, 'rightArm', { ...arm, shoulder: shoulderR, hand: add3(WP, [0, -1.6, -2.0]) }, 'medic');
  buildArm(s, 'leftArm', { ...arm, shoulder: shoulderL, hand: add3(WP, [0, 1.8, 4.5]) }, 'medic');

  s.at('weapon');
  s.seg(p.cyl, 'metal', C.gunmetal, [0, 0.2, -3.5], [0, 0.2, 8.8], 1.55);
  s.seg(p.cyl, 'metal', C.darkSteel, [0, 0.2, 8.8], [0, 0.2, 14.5], 0.92);
  s.put(p.puck, 'glass', 0x6ce4ff, [0, 2.3, 3.0], [2.4, 1.5, 2.4]);
  s.ring('metal', C.steel, [0, 2.3, 3.0], 2.5, 2.5, 0.35);
  s.seg(p.cylLo, 'matte', C.black, [0, -1.2, -2.0], [0, -5.0, -3.0], 0.82);

  buildStockMediGun(s, 'weaponSecondary');
  buildStockBonesaw(s, 'weaponMelee');

  return {
    hipY,
    legX,
    shoulderL,
    shoulderR,
    weapon: WP,
    glow: { pos: [0, 0.4, 19.2], scale: [2.2, 2.2, 2.2], color: 0x62d8ff, opacity: 0 },
  };
}

const CLASS_BUILDERS: Record<EnemyClassId, (s: Sculptor) => ClassLayout> = {
  scout: buildScout,
  soldier: buildSoldier,
  pyro: buildPyro,
  demoman: buildDemoman,
  heavy: buildHeavy,
  medic: buildMedic,
};

const FACE_STYLES: Record<Exclude<EnemyClassId, 'pyro'>, FaceStyle> = {
  scout: {
    seed: 11,
    skin: '#eab58f',
    shade: '#a2603f',
    light: '#ffe0c4',
    lip: '#c47a66',
    blush: '#d8705a',
    brow: '#4a2e1a',
    browW: 3.6,
    iris: '#5a82ad',
    lidDrop: 0.28,
    mouth: 'smirk',
    hair: { color: '#5b3a22', line: 0.74, sideburns: true },
  },
  soldier: {
    seed: 22,
    skin: '#e4aa86',
    shade: '#9a5a3c',
    light: '#ffdcc0',
    lip: '#b8705e',
    blush: '#cc6a55',
    brow: '#3a2a1e',
    browW: 5,
    iris: '#4a5a6a',
    lidDrop: 0.42,
    mouth: 'grit',
    stubble: { color: '#4a3a30', alpha: 0.32 },
    chinCleft: true,
    hair: { color: '#3b2b20', line: 0.72, sideburns: false },
  },
  demoman: {
    seed: 33,
    skin: '#8f654a',
    shade: '#503322',
    light: '#c99c7e',
    lip: '#9d6a56',
    blush: '#a35c4a',
    brow: '#1e140e',
    browW: 4.6,
    iris: '#4a3522',
    lidDrop: 0.3,
    mouth: 'grin',
    stubble: { color: '#241810', alpha: 0.4 },
    eyepatch: true,
  },
  heavy: {
    seed: 44,
    skin: '#e2a883',
    shade: '#9a583a',
    light: '#ffdcc2',
    lip: '#b56e5a',
    blush: '#cc6a55',
    brow: '#4a3526',
    browW: 5.5,
    iris: '#5a6a7a',
    lidDrop: 0.45,
    mouth: 'stern',
    stubble: { color: '#5a4535', alpha: 0.26 },
    bald: true,
    chinCleft: true,
  },
  medic: {
    seed: 55,
    skin: '#ecd0bc',
    shade: '#a97a60',
    light: '#ffead8',
    lip: '#c07c6a',
    blush: '#cf7c6c',
    brow: '#2d2420',
    browW: 4.0,
    iris: '#4a6b8a',
    lidDrop: 0.25,
    mouth: 'smirk',
    hair: { color: '#241d19', line: 0.78, sideburns: true },
  },
};

interface ClassTemplate {
  modelScale: number;
  entries: TemplateEntry[];
  layout: ClassLayout;
  cloth: THREE.MeshStandardMaterial;
  skin: THREE.MeshStandardMaterial;
  glowMat?: THREE.MeshBasicMaterial;
  triangles: number;
}

const TEMPLATES: Partial<Record<EnemyClassId, ClassTemplate>> = {};

function getTemplate(classId: EnemyClassId): ClassTemplate {
  const cached = TEMPLATES[classId];
  if (cached) return cached;
  const s = new Sculptor();
  const layout = CLASS_BUILDERS[classId](s);
  const entries = bake(s, layout.hipY);

  let measuredTopY = 0;
  for (const e of entries) {
    if (e.group !== 'torso') continue;
    e.geo.computeBoundingBox();
    const bb = e.geo.boundingBox;
    if (bb) {
      const top = layout.hipY + bb.max.y;
      if (top > measuredTopY) measuredTopY = top;
    }
  }
  const targetHeight = ENEMY_SPECS[classId].height;
  const k = measuredTopY > 10 && Math.abs(measuredTopY - targetHeight) > 0.25 ? targetHeight / measuredTopY : 1;
  if (k !== 1) {
    for (const e of entries) {
      e.geo.scale(k, k, k);
      e.geo.computeBoundingSphere();
      e.geo.computeBoundingBox();
    }
    layout.hipY *= k;
    layout.legX *= k;
    layout.shoulderL = [layout.shoulderL[0] * k, layout.shoulderL[1] * k, layout.shoulderL[2] * k];
    layout.shoulderR = [layout.shoulderR[0] * k, layout.shoulderR[1] * k, layout.shoulderR[2] * k];
    layout.weapon = [layout.weapon[0] * k, layout.weapon[1] * k, layout.weapon[2] * k];
    if (layout.glow) {
      layout.glow = {
        ...layout.glow,
        pos: [layout.glow.pos[0] * k, layout.glow.pos[1] * k, layout.glow.pos[2] * k],
        scale: [layout.glow.scale[0] * k, layout.glow.scale[1] * k, layout.glow.scale[2] * k],
      };
    }
  }

  let triangles = 0;
  for (const e of entries) triangles += (e.geo.getIndex()?.count ?? 0) / 3;

  const tex = getTextures();
  const faceTex = classId === 'pyro' ? paintMask() : paintFace(FACE_STYLES[classId]);
  const cloth = sharedStd(
    {
      map: tex.cloth,
      bumpMap: tex.clothBump,
      bumpScale: 0.45,
      vertexColors: true,
      roughness: 0.82,
      metalness: 0,
    },
    { key: 'cloth', rimStrength: 0.46, warmLift: 0.22, coolShadow: 0.36 }
  );
  const skin = sharedStd(
    {
      map: faceTex,
      vertexColors: true,
      roughness: classId === 'pyro' ? 0.44 : 0.56,
      metalness: 0,
    },
    { key: classId === 'pyro' ? 'mask' : 'skin', rimStrength: 0.38, warmLift: 0.24, coolShadow: 0.28 }
  );
  let glowMat: THREE.MeshBasicMaterial | undefined;
  if (layout.glow) {
    glowMat = new THREE.MeshBasicMaterial({
      color: layout.glow.color,
      transparent: true,
      opacity: layout.glow.opacity,
      depthWrite: false,
    });
    glowMat.userData.shared = true;
  }
  const tpl: ClassTemplate = { entries, layout, cloth, skin, glowMat, triangles, modelScale: k };
  TEMPLATES[classId] = tpl;
  return tpl;
}

function cloneUnshared<T extends THREE.Material>(m: T): T {
  const c = m.clone() as T;
  c.userData = { shared: false };
  return c;
}

// Pre-sculpt every class (geometry bake + painted textures) during browser idle time at startup,
// one class per idle slice, so the first spawn of a class never causes a frame hitch.
if (typeof window !== 'undefined') {
  const queue = Object.keys(ENEMY_SPECS) as EnemyClassId[];
  const idle: (cb: () => void) => void =
    typeof window.requestIdleCallback === 'function'
      ? (cb) => window.requestIdleCallback(cb, { timeout: 1500 })
      : (cb) => window.setTimeout(cb, 60);
  const step = () => {
    const id = queue.shift();
    if (!id) return;
    getTemplate(id);
    getSharedMaterials();
    idle(step);
  };
  idle(step);
}

/* ----------------------------------------------------------------------------
 * Floating health bar resources (shared)
 * ------------------------------------------------------------------------- */

const HP_BAR_WIDTH = 34;
const HP_BAR_HEIGHT = 4.2;
const HP_BG_GEO = new THREE.PlaneGeometry(HP_BAR_WIDTH + 3, HP_BAR_HEIGHT + 3);
const HP_FILL_GEO = new THREE.PlaneGeometry(HP_BAR_WIDTH, HP_BAR_HEIGHT);
// Anchor fill geometry at its left edge so scale.x drains cleanly right-to-left
HP_FILL_GEO.translate(HP_BAR_WIDTH * 0.5, 0, 0);

const HP_BG_MAT = new THREE.MeshBasicMaterial({
  color: 0x161412,
  transparent: true,
  opacity: 0.82,
  side: THREE.DoubleSide,
  depthWrite: false,
});
HP_BG_MAT.userData.shared = true;

function createEnemyHealthBar(height: number): { group: THREE.Group; fill: THREE.Mesh } {
  const healthBarGroup = new THREE.Group();
  healthBarGroup.position.set(0, height + 13, 0);
  healthBarGroup.visible = false;

  const hpBgMesh = new THREE.Mesh(HP_BG_GEO, HP_BG_MAT);
  hpBgMesh.renderOrder = 20;
  healthBarGroup.add(hpBgMesh);

  const hpFillMat = new THREE.MeshBasicMaterial({
    color: 0x4be36d,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const healthBarFill = new THREE.Mesh(HP_FILL_GEO, hpFillMat);
  healthBarFill.position.set(-HP_BAR_WIDTH * 0.5, 0, 0.3);
  healthBarFill.renderOrder = 21;
  healthBarGroup.add(healthBarFill);

  return { group: healthBarGroup, fill: healthBarFill };
}

export function createEnemyModel(classId: EnemyClassId): EnemyModelRig {
  const spec = ENEMY_SPECS[classId];
  const shared = getSharedMaterials();

  if (hasEnemyGlbAsset(classId)) {
    const glbRig = createGlbEnemyModel(classId, {
      height: spec.height,
      createHealthBar: createEnemyHealthBar,
      createMuzzleGlow: (pos, color) => {
        const glowMat = new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: 0,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        });
        const mesh = new THREE.Mesh(getProtos().ball, glowMat);
        mesh.position.set(pos[0], pos[1], pos[2]);
        mesh.scale.set(4.0, 4.0, 5.0);
        mesh.castShadow = false;
        mesh.renderOrder = 5;
        mesh.updateMatrix();
        mesh.matrixAutoUpdate = false;
        return mesh;
      },
      populateAltWeapons: (primary, secondary, melee, glbSlot) => {
        const tpl = getTemplate(classId);
        for (let i = 0; i < tpl.entries.length; i++) {
          const e = tpl.entries[i];
          const target =
            e.group === 'weapon' && glbSlot !== 'primary'
              ? primary
              : e.group === 'weaponSecondary' && glbSlot !== 'secondary'
                ? secondary
                : e.group === 'weaponMelee' && glbSlot !== 'melee'
                  ? melee
                  : null;
          if (!target) continue;
          const mat: THREE.Material =
            e.mat === 'cloth' ? tpl.cloth : e.mat === 'skin' ? tpl.skin : shared[e.mat];
          const mesh = new THREE.Mesh(e.geo, mat);
          mesh.castShadow = false;
          mesh.receiveShadow = false;
          mesh.matrixAutoUpdate = false;
          target.add(mesh);
        }
        return tpl.modelScale;
      },
      styleActorMaterial: (mat) => {
        applyNorthStarShader(mat, { key: 'glb_actor', rimStrength: 0.34, warmLift: 0.14, coolShadow: 0.16 });
      },
      styleWeaponMaterial: (mat) => {
        applyNorthStarShader(mat, { key: 'glb_weapon', rimStrength: 0.42, warmLift: 0.16, coolShadow: 0.18 });
      },
    });
    if (glbRig) return glbRig;
  }

  const tpl = getTemplate(classId);
  const L = tpl.layout;

  const group = new THREE.Group();
  const leftLeg = new THREE.Group();
  const rightLeg = new THREE.Group();
  const torso = new THREE.Group();
  const leftArm = new THREE.Group();
  const rightArm = new THREE.Group();
  const weaponPivot = new THREE.Group();
  const weaponPrimary = new THREE.Group();
  const weaponSecondary = new THREE.Group();
  const weaponMelee = new THREE.Group();
  weaponSecondary.visible = false;
  weaponMelee.visible = false;
  weaponPivot.add(weaponPrimary, weaponSecondary, weaponMelee);

  group.add(leftLeg, rightLeg, torso);
  torso.add(leftArm, rightArm, weaponPivot);

  leftLeg.position.set(-L.legX, L.hipY, 0);
  rightLeg.position.set(L.legX, L.hipY, 0);
  torso.position.set(0, L.hipY, 0);
  leftArm.position.set(L.shoulderL[0], L.shoulderL[1], L.shoulderL[2]);
  rightArm.position.set(L.shoulderR[0], L.shoulderR[1], L.shoulderR[2]);
  weaponPivot.position.set(L.weapon[0], L.weapon[1], L.weapon[2]);

  const clothMat = cloneUnshared(tpl.cloth);
  const skinMat = cloneUnshared(tpl.skin);
  const groups: Record<GroupKey, THREE.Group> = {
    torso,
    leftLeg,
    rightLeg,
    leftArm,
    rightArm,
    weapon: weaponPrimary,
    weaponSecondary,
    weaponMelee,
  };

  const hitFlashMeshes: THREE.Mesh[] = [];
  for (let i = 0; i < tpl.entries.length; i++) {
    const e = tpl.entries[i];
    const mat: THREE.Material = e.mat === 'cloth' ? clothMat : e.mat === 'skin' ? skinMat : shared[e.mat];
    const mesh = new THREE.Mesh(e.geo, mat);
    mesh.castShadow =
      e.shadow && e.mat === 'cloth' && (e.group === 'torso' || e.group === 'leftLeg' || e.group === 'rightLeg');
    mesh.receiveShadow = false;
    mesh.matrixAutoUpdate = false;
    groups[e.group].add(mesh);
    if (e.mat === 'cloth' || e.mat === 'skin') hitFlashMeshes.push(mesh);
  }

  let muzzleGlow: THREE.Mesh | undefined;
  if (L.glow && tpl.glowMat) {
    muzzleGlow = new THREE.Mesh(getProtos().ballLo, cloneUnshared(tpl.glowMat));
    muzzleGlow.position.set(L.glow.pos[0], L.glow.pos[1], L.glow.pos[2]);
    muzzleGlow.scale.set(L.glow.scale[0], L.glow.scale[1], L.glow.scale[2]);
    muzzleGlow.castShadow = false;
    muzzleGlow.renderOrder = 5;
    muzzleGlow.updateMatrix();
    muzzleGlow.matrixAutoUpdate = false;
    weaponPivot.add(muzzleGlow);
  }

  const healthBar = createEnemyHealthBar(spec.height);
  const healthBarGroup = healthBar.group;
  const healthBarFill = healthBar.fill;
  group.add(healthBarGroup);

  const setWeaponSlot = (slot: EnemyWeaponSlot): void => {
    weaponPrimary.visible = slot === 'primary';
    weaponSecondary.visible = slot === 'secondary';
    weaponMelee.visible = slot === 'melee';
  };

  return {
    group,
    hitFlashMeshes,
    animParts: {
      leftLeg,
      rightLeg,
      leftArm,
      rightArm,
      torso,
      weaponPivot,
      weaponPrimary,
      weaponSecondary,
      weaponMelee,
      muzzleGlow,
    },
    healthBarFill,
    healthBarGroup,
    setWeaponSlot,
  };
}

/** Dev diagnostics: triangle/draw-call budget per class (does not affect gameplay). */
export function __enemyModelStats(): Record<string, { triangles: number; meshes: number; ikWarnings: string[]; breakdown: string[] }> {
  const out: Record<string, { triangles: number; meshes: number; ikWarnings: string[]; breakdown: string[] }> = {};
  for (const id of Object.keys(ENEMY_SPECS) as EnemyClassId[]) {
    const tpl = getTemplate(id);
    out[id] = {
      triangles: tpl.triangles,
      meshes: tpl.entries.length,
      ikWarnings: IK_WARNINGS.filter((w) => w.startsWith(id)),
      breakdown: tpl.entries.map((e) => `${e.group}/${e.mat}${e.shadow ? '*' : ''}:${(e.geo.getIndex()?.count ?? 0) / 3}`),
    };
  }
  return out;
}
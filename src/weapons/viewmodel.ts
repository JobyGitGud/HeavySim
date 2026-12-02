import * as THREE from 'three';
import { TF2, tf2DesiredFovToVerticalFov } from '../constants/tf2';
import type { MinigunState } from '../types';

/* ==========================================================================
 * TF2 Heavy "Sasha" Stock Minigun — first-person viewmodel
 *
 * Performance notes:
 *  - Every static part is built once, transformed into its parent's space and
 *    merged per-material (≈20 draw calls for the whole gun + both hands).
 *  - Brass shells are a single InstancedMesh driven by typed arrays.
 *  - All scratch math objects are pre-allocated: ZERO allocations per frame.
 * ======================================================================== */

const SHELL_POOL_SIZE = 24;
const SHELL_GRAVITY = 6.8;
const MUZZLE_WORLD_DISTANCE_HU = 36;

// Classic TF2 Heavy lower-right framing (viewmodel camera space, camera at origin).
const REST_X = 0.37;
const REST_Y = -0.30;
const REST_Z = -0.76;
const REST_PITCH = 0.03;
const REST_YAW = 0.165;
const REST_ROLL = -0.025;

// Barrel cluster dimensions (pose space, -Z = forward)
const RECEIVER_FRONT_Z = -0.28;
const BARREL_RING_R = 0.058;
const BARREL_R = 0.0185;
const BARREL_LEN = 0.95;
const TIP_LEN = 0.06;

// TF2 palette
const COL_RECEIVER = 0x2c3138;
const COL_DRUM = '#cec7b8';
const COL_SLEEVE = '#9d3527';

/* ---------------- construction-time scratch (never used per frame) ---------------- */
const _m4 = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _v = new THREE.Vector3();
const _AXIS_Y = new THREE.Vector3(0, 1, 0);

/** Apply a TRS transform (Euler XYZ) directly to a freshly created geometry. */
function xf<T extends THREE.BufferGeometry>(
  geo: T,
  x: number,
  y: number,
  z: number,
  rx = 0,
  ry = 0,
  rz = 0,
  sx = 1,
  sy = 1,
  sz = 1
): T {
  _e.set(rx, ry, rz);
  _q.setFromEuler(_e);
  _p.set(x, y, z);
  _s.set(sx, sy, sz);
  _m4.compose(_p, _q, _s);
  geo.applyMatrix4(_m4);
  return geo;
}

/** Apply translation + quaternion to a geometry. */
function xfQ<T extends THREE.BufferGeometry>(geo: T, pos: THREE.Vector3, quat: THREE.Quaternion): T {
  _s.set(1, 1, 1);
  _m4.compose(pos, quat, _s);
  geo.applyMatrix4(_m4);
  return geo;
}

/** Cylinder whose axis runs along Z (forward/back). */
function cylZ(rTop: number, rBot: number, len: number, segs: number): THREE.CylinderGeometry {
  const g = new THREE.CylinderGeometry(rTop, rBot, len, segs);
  g.rotateX(-Math.PI / 2); // +Y -> -Z  (rTop end faces forward)
  return g;
}

/** Cylinder whose axis runs along X (left/right). */
function cylX(r: number, len: number, segs: number): THREE.CylinderGeometry {
  const g = new THREE.CylinderGeometry(r, r, len, segs);
  g.rotateZ(Math.PI / 2);
  return g;
}

/**
 * Lathe revolved around the Z axis. `profile` = [r0, f0, r1, f1, ...] where `f`
 * is the forward distance (mapped to -Z). Points must be ordered rear -> front.
 */
function latheZ(profile: number[], segs: number): THREE.LatheGeometry {
  const pts: THREE.Vector2[] = [];
  for (let i = 0; i < profile.length; i += 2) {
    pts.push(new THREE.Vector2(profile[i], profile[i + 1]));
  }
  const g = new THREE.LatheGeometry(pts, segs);
  g.rotateX(-Math.PI / 2); // +Y (forward distance) -> -Z
  return g;
}

/** Merge many indexed/non-indexed geometries (position/normal/uv) into one. */
function mergeParts(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  let vCount = 0;
  let iCount = 0;
  for (const g of parts) {
    const c = g.getAttribute('position').count;
    vCount += c;
    iCount += g.index ? g.index.count : c;
  }

  const pos = new Float32Array(vCount * 3);
  const nor = new Float32Array(vCount * 3);
  const uvs = new Float32Array(vCount * 2);
  const idx = vCount > 65535 ? new Uint32Array(iCount) : new Uint16Array(iCount);

  let vo = 0;
  let io = 0;
  for (const g of parts) {
    const p = g.getAttribute('position');
    const n = g.getAttribute('normal');
    const t = g.getAttribute('uv');
    const c = p.count;
    for (let i = 0; i < c; i++) {
      const o3 = (vo + i) * 3;
      pos[o3] = p.getX(i);
      pos[o3 + 1] = p.getY(i);
      pos[o3 + 2] = p.getZ(i);
      if (n) {
        nor[o3] = n.getX(i);
        nor[o3 + 1] = n.getY(i);
        nor[o3 + 2] = n.getZ(i);
      } else {
        nor[o3 + 1] = 1;
      }
      if (t) {
        uvs[(vo + i) * 2] = t.getX(i);
        uvs[(vo + i) * 2 + 1] = t.getY(i);
      }
    }
    if (g.index) {
      const gi = g.index;
      for (let i = 0; i < gi.count; i++) idx[io + i] = gi.getX(i) + vo;
      io += gi.count;
    } else {
      for (let i = 0; i < c; i++) idx[io + i] = vo + i;
      io += c;
    }
    vo += c;
    g.dispose();
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  out.computeBoundingSphere();
  out.computeBoundingBox();
  return out;
}

/** Tiny deterministic PRNG so procedural textures look identical every run. */
function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Buckets = Map<THREE.Material, THREE.BufferGeometry[]>;

/**
 * Procedural 3D TF2 "Sasha" Minigun viewmodel rendered in a dedicated overlay scene
 * (`renderer.clearDepth()`) so it never clips into arena walls.
 */
export class MinigunViewmodel {
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly weaponRoot: THREE.Group;
  private readonly weaponPose: THREE.Group;
  private readonly barrelAssembly: THREE.Group;
  private readonly muzzleAnchor: THREE.Object3D;
  private readonly ejectAnchor: THREE.Object3D;
  private readonly muzzleFlashGroup: THREE.Group;
  private readonly flashTongues: THREE.Mesh;
  private readonly muzzleLight: THREE.PointLight;
  private readonly heatTipMat: THREE.MeshStandardMaterial;
  private readonly flashStarMat: THREE.MeshBasicMaterial;
  private readonly flashCoreMat: THREE.MeshBasicMaterial;
  private readonly flashTongueMat: THREE.MeshBasicMaterial;

  // Shell casing pool (single instanced draw call, typed-array state)
  private readonly shellMesh: THREE.InstancedMesh;
  private readonly shellPos = new Float32Array(SHELL_POOL_SIZE * 3);
  private readonly shellVel = new Float32Array(SHELL_POOL_SIZE * 3);
  private readonly shellRot = new Float32Array(SHELL_POOL_SIZE * 3);
  private readonly shellRotVel = new Float32Array(SHELL_POOL_SIZE * 3);
  private readonly shellAge = new Float32Array(SHELL_POOL_SIZE);
  private readonly shellMaxAge = new Float32Array(SHELL_POOL_SIZE);
  private readonly shellActive = new Uint8Array(SHELL_POOL_SIZE);
  private shellCursor = 0;
  private shellsDirty = false;

  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly textures: THREE.Texture[] = [];
  private envTexture: THREE.Texture | null = null;
  private envFailed = false;

  // Animation state
  private bobPhase = 0;
  private bobStrength = 0;
  private fireHeat = 0;
  private kickOffsetZ = 0;
  private kickPitch = 0;
  private rumbleTime = 0;
  private rumbleAmt = 0;
  private idleTime = 0;

  // Scratch objects (ZERO per-frame allocations)
  private readonly tmpVecA = new THREE.Vector3();
  private readonly tmpVecB = new THREE.Vector3();
  private readonly tmpVecC = new THREE.Vector3();
  private readonly tmpEuler = new THREE.Euler();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpMat = new THREE.Matrix4();
  private readonly unitScale = new THREE.Vector3(1, 1, 1);
  private readonly zeroMat = new THREE.Matrix4().makeScale(0, 0, 0);

  constructor(aspect: number = 16 / 9, viewmodelFov: number = TF2.DEFAULT_VIEWMODEL_FOV) {
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(
      tf2DesiredFovToVerticalFov(Math.max(54, Math.min(90, viewmodelFov))),
      aspect,
      0.05,
      12
    );
    this.camera.position.set(0, 0, 0);

    // === TF2 3-point viewmodel lighting: warm key sun + cool sky fill + bright rim ===
    const hemi = new THREE.HemisphereLight(0xdfe7f5, 0x4a3a2c, 0.75);
    this.scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xffe0b0, 2.2);
    keyLight.position.set(1.6, 2.8, 1.4);
    this.scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight(0x9db8e6, 0.75);
    fillLight.position.set(-2.4, 0.6, 1.2);
    this.scene.add(fillLight);

    const rimLight = new THREE.DirectionalLight(0xfff1dc, 2.2);
    rimLight.position.set(-1.2, 1.6, -3.0);
    this.scene.add(rimLight);

    // Root + pose transform hierarchy
    this.weaponRoot = new THREE.Group();
    this.weaponPose = new THREE.Group();
    this.weaponRoot.add(this.weaponPose);
    this.scene.add(this.weaponRoot);

    // === Procedural CanvasTextures ===
    const brushedTex = this.makeBrushedMetalTexture();
    const drumTex = this.makeDrumTexture();
    const skinTex = this.makeSkinTexture();
    const sleeveTex = this.makeSleeveTexture();
    const hoseTex = this.makeHoseTexture();
    const flashStarTex = this.makeFlashStarTexture();
    const flashFlameTex = this.makeFlashFlameTexture();

    // === Materials ===
    const receiverMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: COL_RECEIVER,
        map: brushedTex,
        metalness: 0.45,
        roughness: 0.5,
      })
    );
    const darkSteelMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x23272d,
        map: brushedTex,
        metalness: 0.75,
        roughness: 0.34,
      })
    );
    const brightSteelMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xc8ccd1,
        map: brushedTex,
        metalness: 0.92,
        roughness: 0.24,
      })
    );
    const brassMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xd6a03a,
        metalness: 0.85,
        roughness: 0.3,
      })
    );
    const copperMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xc0683a,
        metalness: 0.85,
        roughness: 0.3,
      })
    );
    const drumMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xe8e2d6,
        map: drumTex,
        metalness: 0.18,
        roughness: 0.6,
      })
    );
    const ventMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x111316,
        metalness: 0.4,
        roughness: 0.7,
      })
    );
    const rubberMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x1e1c1b,
        metalness: 0.05,
        roughness: 0.85,
      })
    );
    const hoseMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: hoseTex,
        metalness: 0.35,
        roughness: 0.6,
      })
    );
    const skinMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: skinTex,
        metalness: 0,
        roughness: 0.62,
      })
    );
    const sleeveMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: sleeveTex,
        metalness: 0,
        roughness: 0.92,
      })
    );
    const boreMat = this.trackMat(new THREE.MeshBasicMaterial({ color: 0x050505 }));
    this.heatTipMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x2a2e34,
        map: brushedTex,
        emissive: 0xff5a14,
        emissiveIntensity: 0,
        metalness: 0.8,
        roughness: 0.3,
      })
    );

    const mats = {
      receiverMat,
      darkSteelMat,
      brightSteelMat,
      brassMat,
      copperMat,
      drumMat,
      ventMat,
      rubberMat,
      hoseMat,
      skinMat,
      sleeveMat,
      boreMat,
    };

    // === Static body (receiver, drum, belt, handle, hands) ===
    const body: Buckets = new Map();
    this.buildReceiver(body, mats);
    this.buildAmmoDrum(body, mats);
    this.buildBulletBelt(body, mats);
    this.buildCarryHandleAndLeftArm(body, mats);
    this.buildRearGripAndRightArm(body, mats);
    this.flush(this.weaponPose, body);

    // === Rotating 6-barrel cluster ===
    this.barrelAssembly = new THREE.Group();
    this.barrelAssembly.position.set(0, 0, RECEIVER_FRONT_Z);
    this.weaponPose.add(this.barrelAssembly);
    const barrels: Buckets = new Map();
    this.buildBarrelCluster(barrels, mats);
    this.flush(this.barrelAssembly, barrels);

    // === Anchors ===
    const muzzleZ = RECEIVER_FRONT_Z - BARREL_LEN - TIP_LEN - 0.012;
    this.muzzleAnchor = new THREE.Object3D();
    this.muzzleAnchor.position.set(0, 0, muzzleZ);
    this.weaponPose.add(this.muzzleAnchor);

    this.ejectAnchor = new THREE.Object3D();
    this.ejectAnchor.position.set(0.16, 0.035, -0.1);
    this.weaponPose.add(this.ejectAnchor);

    // === Multi-layer TF2 radial star muzzle flash ===
    this.muzzleFlashGroup = new THREE.Group();
    this.muzzleAnchor.add(this.muzzleFlashGroup);

    const flashBase = {
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: false, // TF2-style flash sprite draws over the barrel cluster
      side: THREE.DoubleSide,
      toneMapped: false,
    } as const;
    this.flashStarMat = this.trackMat(
      new THREE.MeshBasicMaterial({ ...flashBase, map: flashStarTex, color: 0xffa040 })
    );
    this.flashCoreMat = this.trackMat(
      new THREE.MeshBasicMaterial({ ...flashBase, map: flashStarTex, color: 0xfff1c4 })
    );
    this.flashTongueMat = this.trackMat(
      new THREE.MeshBasicMaterial({ ...flashBase, map: flashFlameTex, color: 0xff9a36 })
    );

    const starMesh = new THREE.Mesh(this.trackGeo(new THREE.PlaneGeometry(0.4, 0.4)), this.flashStarMat);
    starMesh.position.z = -0.01;
    this.muzzleFlashGroup.add(starMesh);

    const coreGeo = this.trackGeo(new THREE.PlaneGeometry(0.19, 0.19));
    coreGeo.rotateZ(Math.PI / 8);
    const coreMesh = new THREE.Mesh(coreGeo, this.flashCoreMat);
    coreMesh.position.z = -0.016;
    this.muzzleFlashGroup.add(coreMesh);

    // Two crossed flame tongues extending forward from the barrel cluster
    const tongueA = new THREE.PlaneGeometry(0.09, 0.26);
    tongueA.translate(0, 0.12, 0);
    tongueA.rotateX(-Math.PI / 2);
    const tongueB = tongueA.clone();
    tongueB.rotateZ(Math.PI / 2);
    this.flashTongues = new THREE.Mesh(this.trackGeo(mergeParts([tongueA, tongueB])), this.flashTongueMat);
    this.muzzleFlashGroup.add(this.flashTongues);
    this.muzzleFlashGroup.traverse((o) => {
      o.renderOrder = 10;
    });
    this.muzzleFlashGroup.visible = false;

    // Always-present light (intensity animated) => no shader recompiles while firing
    this.muzzleLight = new THREE.PointLight(0xffa64a, 0, 2.2, 1);
    this.muzzleLight.position.set(0, 0.06, 0.12);
    this.muzzleAnchor.add(this.muzzleLight);

    // === Pooled brass shell casings (one InstancedMesh) ===
    const shellCase = new THREE.CylinderGeometry(0.0085, 0.0092, 0.04, 8);
    const shellNeck = xf(new THREE.CylinderGeometry(0.0062, 0.0085, 0.008, 8), 0, 0.024, 0);
    const shellGeo = this.trackGeo(mergeParts([shellCase, shellNeck]));
    const shellMat = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0xe2b44c, metalness: 0.88, roughness: 0.22 })
    );
    this.shellMesh = new THREE.InstancedMesh(shellGeo, shellMat, SHELL_POOL_SIZE);
    this.shellMesh.frustumCulled = false;
    this.shellMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < SHELL_POOL_SIZE; i++) this.shellMesh.setMatrixAt(i, this.zeroMat);
    this.shellMesh.instanceMatrix.needsUpdate = true;
    this.scene.add(this.shellMesh);

    // Initial resting pose
    this.weaponRoot.position.set(REST_X, REST_Y, REST_Z);
    this.weaponRoot.rotation.set(REST_PITCH, REST_YAW, REST_ROLL);
  }

  /* ======================================================================
   * Public API
   * ==================================================================== */

  public resize(aspect: number): void {
    if (!Number.isFinite(aspect) || aspect <= 0) return;
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  public setFov(viewmodelFov: number): void {
    const clamped = Math.max(54, Math.min(90, viewmodelFov));
    this.camera.fov = tf2DesiredFovToVerticalFov(clamped);
    this.camera.updateProjectionMatrix();
  }

  public update(
    dt: number,
    state: MinigunState,
    spinProgress: number,
    barrelAngle: number,
    muzzleFlashAlpha: number,
    moveSpeedRatio: number,
    isGrounded: boolean,
    didFireVolley: boolean
  ): void {
    const safeDt = Math.max(0, Math.min(dt, 0.1));
    const spin = Math.max(0, Math.min(1, spinProgress));

    // 1. Crisp 6-barrel rotation (driven by the weapon controller)
    this.barrelAssembly.rotation.z = barrelAngle;

    // 2. Smooth walk bob (figure-8, damped while airborne / revved)
    const targetBob = isGrounded ? Math.min(1, Math.max(0, moveSpeedRatio)) : 0;
    this.bobStrength += (targetBob - this.bobStrength) * (1 - Math.exp(-10 * safeDt));
    this.bobPhase += safeDt * (6.6 + this.bobStrength * 2.4);
    const revDamp = 1 - 0.55 * spin;
    const bobAmt = this.bobStrength * revDamp;
    const bobX = Math.cos(this.bobPhase) * 0.013 * bobAmt;
    const bobY = Math.abs(Math.sin(this.bobPhase)) * 0.011 * bobAmt;
    const bobRoll = Math.cos(this.bobPhase) * 0.012 * bobAmt;

    // Subtle idle breathing sway
    this.idleTime += safeDt;
    const breathe = Math.sin(this.idleTime * 1.6) * 0.0022 * (1 - this.bobStrength);

    // 3. Spin-up lift + firing micro-vibration (viewmodel only — NEVER touches aim)
    const spinSmooth = spin * spin * (3 - 2 * spin);
    const targetRumble = state === 'firing' ? 1 : state === 'spun_up' ? 0.28 : spin * 0.15;
    this.rumbleAmt += (targetRumble - this.rumbleAmt) * (1 - Math.exp(-14 * safeDt));
    this.rumbleTime += safeDt * (40 + 34 * spin);
    const rt = this.rumbleTime;
    const rumbleX = (Math.sin(rt * 1.31) + Math.sin(rt * 2.73) * 0.5) * 0.0028 * this.rumbleAmt;
    const rumbleY = (Math.cos(rt * 1.87) + Math.sin(rt * 3.11) * 0.5) * 0.0028 * this.rumbleAmt;
    const rumbleRoll = Math.sin(rt * 2.29) * 0.006 * this.rumbleAmt;

    if (state === 'firing') {
      this.fireHeat = Math.min(1, this.fireHeat + safeDt * 0.45);
    } else {
      this.fireHeat = Math.max(0, this.fireHeat - safeDt * 0.6);
    }

    if (didFireVolley) {
      this.kickOffsetZ = Math.max(this.kickOffsetZ, 0.016);
      this.kickPitch = Math.max(this.kickPitch, 0.012);
      this.muzzleFlashGroup.rotation.z = Math.random() * Math.PI * 2;
      const flashScale = 0.85 + Math.random() * 0.35;
      this.muzzleFlashGroup.scale.set(flashScale, flashScale, flashScale);
      this.flashTongues.scale.set(1, 1, 0.7 + Math.random() * 0.6);
      this.spawnShellCasing();
    }

    // Recoil settles quickly (critically-damped feel via exponential decay)
    const kickDecay = Math.exp(-24 * safeDt);
    this.kickOffsetZ *= kickDecay;
    this.kickPitch *= kickDecay;
    const sustainedPush = this.rumbleAmt * 0.008; // slight backward lean while firing

    const baseX = REST_X - spinSmooth * 0.035;
    const baseY = REST_Y + spinSmooth * 0.04;
    const baseZ = REST_Z - spinSmooth * 0.025 + this.kickOffsetZ + sustainedPush;

    this.weaponRoot.position.set(
      baseX + bobX + rumbleX,
      baseY - bobY + rumbleY + breathe,
      baseZ
    );
    this.weaponRoot.rotation.set(
      REST_PITCH - spinSmooth * 0.03 + this.kickPitch + rumbleY * 0.6 + breathe * 0.8,
      REST_YAW - spinSmooth * 0.03,
      REST_ROLL + spinSmooth * 0.025 + rumbleRoll + bobRoll
    );

    // 4. Muzzle flash, dynamic muzzle light & barrel heat glow
    const flashVisible = muzzleFlashAlpha > 0.01;
    this.muzzleFlashGroup.visible = flashVisible;
    if (flashVisible) {
      const a = Math.min(1, muzzleFlashAlpha);
      this.flashStarMat.opacity = a * 0.95;
      this.flashCoreMat.opacity = a;
      this.flashTongueMat.opacity = a * 0.85;
      this.muzzleLight.intensity = a * 0.6;
    } else {
      this.muzzleLight.intensity = 0;
    }
    this.heatTipMat.emissiveIntensity = this.fireHeat * 0.55;

    // 5. Pooled ejected brass shells
    this.updateShells(safeDt);
  }

  public render(renderer: THREE.WebGLRenderer, visible: boolean): void {
    if (!visible) return;
    if (!this.envTexture && !this.envFailed) this.buildEnvironment(renderer);

    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.clearDepth();
    renderer.render(this.scene, this.camera);
    renderer.autoClear = prevAutoClear;
  }

  /**
   * Projects Sasha's 3D muzzle anchor through the viewmodel camera into NDC,
   * then unprojects into the main world camera at `MUZZLE_WORLD_DISTANCE_HU` in front of the player
   * so bullet tracers originate cleanly from the spinning barrels.
   */
  public getMuzzleWorldPos(
    mainCamera: THREE.PerspectiveCamera,
    out?: THREE.Vector3
  ): THREE.Vector3 {
    const target = out ?? new THREE.Vector3();

    this.weaponRoot.updateMatrixWorld(true);
    this.camera.updateMatrixWorld(true);
    mainCamera.updateMatrixWorld(true);

    this.muzzleAnchor.getWorldPosition(this.tmpVecA);
    this.tmpVecA.project(this.camera);

    const ndcX = Math.max(-0.95, Math.min(0.95, this.tmpVecA.x));
    const ndcY = Math.max(-0.95, Math.min(0.95, this.tmpVecA.y));

    this.tmpVecB.set(ndcX, ndcY, 0.5).unproject(mainCamera);
    mainCamera.getWorldPosition(this.tmpVecC);
    const dir = this.tmpVecB.sub(this.tmpVecC).normalize();

    return target.copy(this.tmpVecC).addScaledVector(dir, MUZZLE_WORLD_DISTANCE_HU);
  }

  public dispose(): void {
    for (const geo of this.geometries) geo.dispose();
    for (const mat of this.materials) mat.dispose();
    for (const tex of this.textures) tex.dispose();
    if (this.envTexture) this.envTexture.dispose();
    this.envTexture = null;
    this.scene.environment = null;
    this.shellMesh.dispose();
    this.geometries.length = 0;
    this.materials.length = 0;
    this.textures.length = 0;
  }

  /* ======================================================================
   * Shell casings
   * ==================================================================== */

  private spawnShellCasing(): void {
    this.weaponRoot.updateMatrixWorld(true);
    const i = this.shellCursor;
    this.shellCursor = (this.shellCursor + 1) % SHELL_POOL_SIZE;
    const i3 = i * 3;

    this.ejectAnchor.getWorldPosition(this.tmpVecA);
    this.shellPos[i3] = this.tmpVecA.x;
    this.shellPos[i3 + 1] = this.tmpVecA.y;
    this.shellPos[i3 + 2] = this.tmpVecA.z;

    this.shellVel[i3] = 1.1 + Math.random() * 0.6;
    this.shellVel[i3 + 1] = 0.8 + Math.random() * 0.55;
    this.shellVel[i3 + 2] = -0.25 + Math.random() * 0.3;

    this.shellRot[i3] = Math.random() * Math.PI;
    this.shellRot[i3 + 1] = Math.random() * Math.PI;
    this.shellRot[i3 + 2] = Math.PI / 2 + (Math.random() - 0.5) * 0.6;

    this.shellRotVel[i3] = (Math.random() - 0.5) * 30;
    this.shellRotVel[i3 + 1] = (Math.random() - 0.5) * 12;
    this.shellRotVel[i3 + 2] = (Math.random() - 0.5) * 30;

    this.shellAge[i] = 0;
    this.shellMaxAge[i] = 0.45 + Math.random() * 0.2;
    this.shellActive[i] = 1;
    this.shellsDirty = true;
  }

  private updateShells(dt: number): void {
    if (!this.shellsDirty) return;
    let anyActive = false;

    for (let i = 0; i < SHELL_POOL_SIZE; i++) {
      if (this.shellActive[i] === 0) continue;
      const i3 = i * 3;

      this.shellAge[i] += dt;
      if (this.shellAge[i] >= this.shellMaxAge[i]) {
        this.shellActive[i] = 0;
        this.shellMesh.setMatrixAt(i, this.zeroMat);
        continue;
      }
      anyActive = true;

      this.shellVel[i3 + 1] -= SHELL_GRAVITY * dt;
      this.shellPos[i3] += this.shellVel[i3] * dt;
      this.shellPos[i3 + 1] += this.shellVel[i3 + 1] * dt;
      this.shellPos[i3 + 2] += this.shellVel[i3 + 2] * dt;
      this.shellRot[i3] += this.shellRotVel[i3] * dt;
      this.shellRot[i3 + 1] += this.shellRotVel[i3 + 1] * dt;
      this.shellRot[i3 + 2] += this.shellRotVel[i3 + 2] * dt;

      this.tmpVecA.set(this.shellPos[i3], this.shellPos[i3 + 1], this.shellPos[i3 + 2]);
      this.tmpEuler.set(this.shellRot[i3], this.shellRot[i3 + 1], this.shellRot[i3 + 2]);
      this.tmpQuat.setFromEuler(this.tmpEuler);
      this.tmpMat.compose(this.tmpVecA, this.tmpQuat, this.unitScale);
      this.shellMesh.setMatrixAt(i, this.tmpMat);
    }

    this.shellMesh.instanceMatrix.needsUpdate = true;
    this.shellsDirty = anyActive;
  }

  /* ======================================================================
   * Geometry builders (construction only)
   * ==================================================================== */

  private buildReceiver(b: Buckets, m: Record<string, THREE.Material>): void {
    // Tapered / chamfered heavy cylindrical motor housing (rear -> front)
    this.put(
      b,
      m.receiverMat,
      latheZ(
        [
          0.0, -0.3,
          0.07, -0.3,
          0.1, -0.29,
          0.112, -0.27,
          0.112, -0.225,
          0.13, -0.218,
          0.139, -0.2,
          0.139, 0.155,
          0.133, 0.185,
          0.12, 0.195,
          0.12, 0.24,
          0.112, 0.265,
          0.1, 0.28,
          0.0, 0.28,
        ],
        16
      )
    );

    // Machined horizontal cooling fins along both upper flanks
    const finAngles = [0.38, 0.62, 0.86, Math.PI - 0.38, Math.PI - 0.62, Math.PI - 0.86];
    for (const a of finAngles) {
      const r = 0.139 + 0.009;
      this.put(
        b,
        m.darkSteelMat,
        xf(new THREE.BoxGeometry(0.008, 0.02, 0.27), Math.cos(a) * r, Math.sin(a) * r, 0.0, 0, 0, a - Math.PI / 2)
      );
    }

    // Circumferential fin rings on the rear motor section
    for (let i = 0; i < 4; i++) {
      this.put(b, m.darkSteelMat, xf(cylZ(0.12, 0.12, 0.008, 16), 0, 0, 0.215 + i * 0.022));
    }

    // Riveted side plates (left & right)
    for (const side of [-1, 1]) {
      this.put(b, m.darkSteelMat, xf(new THREE.BoxGeometry(0.016, 0.105, 0.3), side * 0.141, -0.012, -0.01));
      for (let k = 0; k < 5; k++) {
        const z = -0.14 + k * 0.065;
        for (const yy of [0.03, -0.054]) {
          this.put(b, m.brightSteelMat, xf(new THREE.SphereGeometry(0.0072, 6, 4), side * 0.15, yy, z));
        }
      }
    }

    // Front receiver band where the barrels exit
    this.put(b, m.darkSteelMat, xf(cylZ(0.126, 0.126, 0.028, 16), 0, 0, -0.262));

    // Warm brass coupling ring + bolt heads
    this.put(b, m.brassMat, xf(cylZ(0.143, 0.143, 0.024, 16), 0, 0, -0.205));
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + 0.2;
      this.put(
        b,
        m.darkSteelMat,
        xf(new THREE.CylinderGeometry(0.0075, 0.0075, 0.012, 6), Math.cos(a) * 0.147, Math.sin(a) * 0.147, -0.205, 0, 0, a - Math.PI / 2)
      );
    }

    // Rear rotary motor cap with brass hub & bolts
    this.put(b, m.darkSteelMat, xf(cylZ(0.098, 0.084, 0.05, 16), 0, 0, 0.32));
    this.put(b, m.brassMat, xf(cylZ(0.04, 0.034, 0.03, 12), 0, 0, 0.355));
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      this.put(b, m.brightSteelMat, xf(cylZ(0.009, 0.009, 0.012, 6), Math.cos(a) * 0.066, Math.sin(a) * 0.066, 0.348));
    }

    // Brass/amber gear housing on the left side, with teeth & hub
    const gx = -0.158;
    const gy = 0.0;
    const gz = -0.15;
    this.put(b, m.brassMat, xf(cylX(0.064, 0.05, 16), gx, gy, gz));
    this.put(b, m.brassMat, xf(cylX(0.03, 0.03, 12), gx - 0.03, gy, gz));
    this.put(b, m.darkSteelMat, xf(cylX(0.012, 0.012, 8), gx - 0.048, gy, gz));
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2;
      this.put(
        b,
        m.brassMat,
        xf(new THREE.BoxGeometry(0.04, 0.014, 0.012), gx, gy + Math.cos(a) * 0.066, gz + Math.sin(a) * 0.066, -a)
      );
    }
    // Gear housing mounting block
    this.put(b, m.darkSteelMat, xf(new THREE.BoxGeometry(0.03, 0.09, 0.11), -0.128, 0.0, gz));

    // Braided hydraulic hose from the rear motor to the gear housing
    const hoseCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.07, -0.08, 0.33),
      new THREE.Vector3(-0.15, -0.1, 0.24),
      new THREE.Vector3(-0.19, -0.07, 0.08),
      new THREE.Vector3(-0.19, -0.035, -0.04),
      new THREE.Vector3(-0.17, -0.035, -0.11),
    ]);
    this.put(b, m.hoseMat, new THREE.TubeGeometry(hoseCurve, 32, 0.013, 6, false));
    // Brass hose fittings oriented along the curve tangents
    for (const t of [0, 1]) {
      hoseCurve.getPointAt(t, _p);
      hoseCurve.getTangentAt(t, _v);
      _q.setFromUnitVectors(_AXIS_Y, _v);
      this.put(b, m.brassMat, xfQ(new THREE.CylinderGeometry(0.018, 0.018, 0.03, 8), _p, _q));
    }

    // Right-side ejection port (dark recess + brass trim)
    this.put(b, m.boreMat, xf(new THREE.BoxGeometry(0.02, 0.05, 0.11), 0.142, 0.035, -0.1));
    this.put(b, m.brassMat, xf(new THREE.BoxGeometry(0.012, 0.064, 0.008), 0.149, 0.035, -0.158));
    this.put(b, m.brassMat, xf(new THREE.BoxGeometry(0.012, 0.064, 0.008), 0.149, 0.035, -0.042));

    // Left-side feed chute where the belt enters
    this.put(b, m.darkSteelMat, xf(new THREE.BoxGeometry(0.05, 0.07, 0.075), -0.145, -0.07, -0.025, 0, 0, 0.35));
    this.put(b, m.brassMat, xf(new THREE.BoxGeometry(0.056, 0.012, 0.081), -0.158, -0.105, -0.025, 0, 0, 0.35));
  }

  private buildBarrelCluster(b: Buckets, m: Record<string, THREE.Material>): void {
    // Central steel spindle
    this.put(b, m.darkSteelMat, xf(cylZ(0.024, 0.024, BARREL_LEN + 0.01, 12), 0, 0, -(BARREL_LEN + 0.01) / 2));
    this.put(b, m.brightSteelMat, xf(cylZ(0.016, 0.024, 0.02, 12), 0, 0, -BARREL_LEN - 0.015));

    // 6 long machined barrels + heat tips + bores
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const bx = Math.cos(a) * BARREL_RING_R;
      const by = Math.sin(a) * BARREL_RING_R;
      this.put(b, m.darkSteelMat, xf(cylZ(BARREL_R, BARREL_R, BARREL_LEN, 12), bx, by, -BARREL_LEN / 2));
      this.put(
        b,
        this.heatTipMat,
        xf(cylZ(BARREL_R + 0.0012, BARREL_R + 0.0012, TIP_LEN, 12), bx, by, -BARREL_LEN - TIP_LEN / 2)
      );
      this.put(b, m.boreMat, xf(cylZ(0.0105, 0.0105, 0.004, 8), bx, by, -BARREL_LEN - TIP_LEN - 0.002));
    }

    // 1) Rear breech collar
    this.put(
      b,
      m.receiverMat,
      xf(latheZ([0.0, 0.0, 0.086, 0.0, 0.097, 0.012, 0.097, 0.058, 0.086, 0.07, 0.0, 0.07], 16), 0, 0, -0.004)
    );
    for (let i = 0; i < 6; i++) {
      const a = ((i + 0.5) / 6) * Math.PI * 2;
      this.put(
        b,
        m.brassMat,
        xf(new THREE.BoxGeometry(0.016, 0.01, 0.04), Math.cos(a) * 0.098, Math.sin(a) * 0.098, -0.039, 0, 0, a - Math.PI / 2)
      );
    }

    // 2) Mid stabilizer ring with dark cooling vent cutouts
    const midZ = -0.46;
    this.put(
      b,
      m.receiverMat,
      xf(latheZ([0.0, 0.0, 0.08, 0.0, 0.089, 0.009, 0.089, 0.051, 0.08, 0.06, 0.0, 0.06], 16), 0, 0, midZ + 0.03)
    );
    this.put(b, m.ventMat, xf(cylZ(0.0905, 0.0905, 0.006, 16), 0, 0, midZ - 0.017));
    this.put(b, m.ventMat, xf(cylZ(0.0905, 0.0905, 0.006, 16), 0, 0, midZ + 0.017));
    for (let i = 0; i < 6; i++) {
      const a = ((i + 0.5) / 6) * Math.PI * 2;
      this.put(
        b,
        m.ventMat,
        xf(new THREE.BoxGeometry(0.024, 0.006, 0.022), Math.cos(a) * 0.088, Math.sin(a) * 0.088, midZ, 0, 0, a - Math.PI / 2)
      );
    }

    // 3) Iconic thick bright brushed-steel chamfered front muzzle collar
    const frontZ = -0.845;
    this.put(
      b,
      m.brightSteelMat,
      xf(
        latheZ(
          [
            0.0, 0.0,
            0.084, 0.0,
            0.094, 0.006,
            0.101, 0.018,
            0.101, 0.096,
            0.095, 0.108,
            0.085, 0.118,
            0.074, 0.124,
            0.0, 0.124,
          ],
          16
        ),
        0,
        0,
        frontZ
      )
    );
    // Machined groove + bolt heads (spin readability)
    this.put(b, m.ventMat, xf(cylZ(0.1022, 0.1022, 0.007, 16), 0, 0, frontZ - 0.057));
    for (let i = 0; i < 6; i++) {
      const a = ((i + 0.5) / 6) * Math.PI * 2;
      this.put(
        b,
        m.darkSteelMat,
        xf(new THREE.CylinderGeometry(0.0085, 0.0085, 0.01, 6), Math.cos(a) * 0.104, Math.sin(a) * 0.104, frontZ - 0.032, 0, 0, a - Math.PI / 2)
      );
    }
    // Dark bore holes in the collar face around each barrel
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      this.put(
        b,
        m.boreMat,
        xf(cylZ(0.022, 0.022, 0.003, 10), Math.cos(a) * BARREL_RING_R, Math.sin(a) * BARREL_RING_R, frontZ - 0.1255)
      );
    }
  }

  private buildAmmoDrum(b: Buckets, m: Record<string, THREE.Material>): void {
    // Oversized cream-gray drum under the receiver, axis along X, slightly tilted
    const dx = -0.015;
    const dy = -0.255;
    const dz = -0.07;
    const tilt = 0.1;
    const yaw = 0.06;
    const drumParts: { geo: THREE.BufferGeometry; mat: THREE.Material }[] = [];
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material): void => {
      drumParts.push({ geo, mat });
    };

    add(cylX(0.15, 0.25, 16), m.drumMat);
    // Dark steel mounting bands
    add(xf(cylX(0.1545, 0.022, 16), -0.085, 0, 0), m.darkSteelMat);
    add(xf(cylX(0.1545, 0.022, 16), 0.085, 0, 0), m.darkSteelMat);
    // Bolted end caps
    for (const side of [-1, 1]) {
      add(xf(cylX(0.132, 0.016, 16), side * 0.13, 0, 0), m.drumMat);
      add(xf(cylX(0.04, 0.018, 12), side * 0.142, 0, 0), m.darkSteelMat);
      add(xf(cylX(0.016, 0.01, 8), side * 0.153, 0, 0), m.brassMat);
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        add(xf(cylX(0.0085, 0.012, 6), side * 0.14, Math.cos(a) * 0.108, Math.sin(a) * 0.108), m.brightSteelMat);
      }
    }

    _e.set(0, yaw, tilt);
    _q2.setFromEuler(_e);
    _p.set(dx, dy, dz);
    _s.set(1, 1, 1);
    const drumMatrix = new THREE.Matrix4().compose(_p, _q2, _s);
    for (const part of drumParts) {
      part.geo.applyMatrix4(drumMatrix);
      this.put(b, part.mat, part.geo);
    }

    // Mounting saddle + straps tying the drum to the receiver
    this.put(b, m.receiverMat, xf(new THREE.BoxGeometry(0.11, 0.09, 0.15), -0.005, -0.125, -0.07));
    this.put(b, m.darkSteelMat, xf(new THREE.BoxGeometry(0.13, 0.018, 0.17), -0.005, -0.168, -0.07));
  }

  private buildBulletBelt(b: Buckets, m: Record<string, THREE.Material>): void {
    // Curved linked brass belt from the drum's top-left up into the left feed chute
    const p0 = new THREE.Vector3(-0.1, -0.165, -0.025);
    const p1 = new THREE.Vector3(-0.235, -0.16, -0.025);
    const p2 = new THREE.Vector3(-0.17, -0.1, -0.025);
    const curve = new THREE.QuadraticBezierCurve3(p0, p1, p2);
    const count = 9;
    const pt = new THREE.Vector3();
    const tan = new THREE.Vector3();

    for (let i = 0; i < count; i++) {
      const t = i / (count - 1);
      curve.getPointAt(t, pt);
      curve.getTangentAt(t, tan);
      // Cartridges lie parallel to the barrels (pointing forward), rolled with the belt
      const roll = Math.atan2(tan.y, tan.x);
      this.put(b, m.brassMat, xf(cylZ(0.0105, 0.0112, 0.05, 8), pt.x, pt.y, pt.z, 0, 0, roll));
      this.put(b, m.brassMat, xf(cylZ(0.0075, 0.0105, 0.01, 8), pt.x, pt.y, pt.z - 0.03, 0, 0, roll));
      this.put(b, m.copperMat, xf(cylZ(0.0015, 0.0075, 0.022, 8), pt.x, pt.y, pt.z - 0.046, 0, 0, roll));
      // Steel link clip around each case
      this.put(b, m.darkSteelMat, xf(cylZ(0.0126, 0.0126, 0.012, 8), pt.x, pt.y, pt.z + 0.008, 0, 0, roll));
    }
  }

  private buildCarryHandleAndLeftArm(b: Buckets, m: Record<string, THREE.Material>): void {
    // Thick bent dark-steel top-left carry bar arching over the receiver
    const handleCurve = new THREE.CatmullRomCurve3(
      [
        new THREE.Vector3(-0.02, 0.135, 0.15),
        new THREE.Vector3(-0.042, 0.215, 0.11),
        new THREE.Vector3(-0.062, 0.256, 0.03),
        new THREE.Vector3(-0.065, 0.26, -0.06),
        new THREE.Vector3(-0.062, 0.252, -0.15),
        new THREE.Vector3(-0.042, 0.205, -0.215),
        new THREE.Vector3(-0.02, 0.135, -0.25),
      ],
      false,
      'centripetal'
    );
    this.put(b, m.darkSteelMat, new THREE.TubeGeometry(handleCurve, 40, 0.018, 10, false));
    // Mount feet
    this.put(b, m.receiverMat, xf(new THREE.BoxGeometry(0.055, 0.03, 0.055), -0.018, 0.137, 0.15));
    this.put(b, m.receiverMat, xf(new THREE.BoxGeometry(0.055, 0.03, 0.055), -0.018, 0.137, -0.25));
    // Rubber grip wrap where Heavy's hand sits
    this.put(b, m.rubberMat, xf(cylZ(0.0215, 0.0215, 0.15, 12), -0.064, 0.259, -0.06));

    // Heavy's left hand wrapped around the bar (bar axis = local Z)
    const handOrigin = new THREE.Vector3(-0.064, 0.259, -0.06);
    _q2.identity();
    const wrist = new THREE.Vector3(-0.06, -0.004, 0.075).add(handOrigin);
    this.buildGripHand(b, m, handOrigin, _q2, 1.0);

    // Muscular forearm + RED rolled sleeve reaching in from the lower-left
    const elbow = new THREE.Vector3(-0.22, -0.14, 0.42);
    this.buildForearm(b, m, wrist, elbow, 1.0);
  }

  private buildRearGripAndRightArm(b: Buckets, m: Record<string, THREE.Material>): void {
    // Rear vertical trigger grip behind the housing
    const gx = 0.055;
    const gy = -0.155;
    const gz = 0.36;
    this.put(b, m.darkSteelMat, xf(new THREE.BoxGeometry(0.05, 0.06, 0.09), gx, -0.07, gz));
    this.put(b, m.darkSteelMat, xf(new THREE.BoxGeometry(0.03, 0.03, 0.1), gx * 0.5, -0.06, 0.3));
    this.put(b, m.rubberMat, xf(new THREE.CylinderGeometry(0.022, 0.024, 0.15, 12), gx, gy, gz, 0.22));
    this.put(b, m.brassMat, xf(new THREE.BoxGeometry(0.012, 0.03, 0.012), gx, -0.11, gz - 0.035));
    this.put(b, m.darkSteelMat, xf(new THREE.CylinderGeometry(0.026, 0.026, 0.012, 12), gx, gy - 0.075, gz + 0.017, 0.22));

    // Right hand: bar axis local Z -> pose -Y (tilted), palm facing the rear
    _e.set(Math.PI / 2 + 0.22, 0, 0);
    _q2.setFromEuler(_e);
    _q.setFromAxisAngle(_AXIS_Y, Math.PI / 2);
    _q2.premultiply(_q);
    const handOrigin = new THREE.Vector3(gx, gy, gz);
    const handQuat = _q2.clone();
    this.buildGripHand(b, m, handOrigin, handQuat, 0.95);

    const wrist = new THREE.Vector3(-0.06, -0.004, 0.075).applyQuaternion(handQuat).add(handOrigin);
    const elbow = new THREE.Vector3(0.2, -0.45, 0.62);
    this.buildForearm(b, m, wrist, elbow, 0.95);
  }

  /**
   * Heavy's big sculpted hand curled around a bar. Local frame: bar along Z through
   * the origin, back of the hand on the upper-left (-X/+Y) side.
   */
  private buildGripHand(
    b: Buckets,
    m: Record<string, THREE.Material>,
    origin: THREE.Vector3,
    quat: THREE.Quaternion,
    scale: number
  ): void {
    const parts: THREE.BufferGeometry[] = [];
    const startA = -1.9;
    const arc = 4.75;
    const fingerZ = [-0.047, -0.0155, 0.0155, 0.046];
    const fingerTube = [0.0168, 0.0172, 0.0166, 0.0148];

    for (let f = 0; f < 4; f++) {
      const tube = fingerTube[f];
      const R = 0.0215 + tube;
      const z = fingerZ[f];
      parts.push(xf(new THREE.TorusGeometry(R, tube, 6, 12, arc), 0, 0, z, 0, 0, startA));
      // Fingertip cap
      parts.push(xf(new THREE.SphereGeometry(tube, 8, 6), Math.cos(startA) * R, Math.sin(startA) * R, z));
      // Knuckles (MCP + PIP)
      const kA = 2.7;
      parts.push(
        xf(new THREE.SphereGeometry(tube * 1.12, 8, 6), Math.cos(kA) * (R + 0.003), Math.sin(kA) * (R + 0.003), z)
      );
      const pA = 0.55;
      parts.push(
        xf(new THREE.SphereGeometry(tube * 1.02, 8, 6), Math.cos(pA) * (R + 0.002), Math.sin(pA) * (R + 0.002), z)
      );
    }

    // Back of hand / palm (ellipsoid, thin axis radial)
    const palmA = 3.0;
    parts.push(
      xf(new THREE.SphereGeometry(1, 12, 8), Math.cos(palmA) * 0.047, Math.sin(palmA) * 0.047, 0.004, 0, 0, palmA, 0.028, 0.05, 0.072)
    );
    // Heel of the palm, under-left
    parts.push(xf(new THREE.SphereGeometry(1, 10, 6), -0.042, -0.006, 0.03, 0, 0, 3.1, 0.026, 0.04, 0.05));
    // Thumb wrapping under the bar ahead of the index finger
    parts.push(xf(new THREE.TorusGeometry(0.039, 0.0175, 6, 8, 1.5), 0, 0, -0.072, 0, 0, 2.75));
    parts.push(xf(new THREE.SphereGeometry(0.0178, 8, 6), Math.cos(4.25) * 0.039, Math.sin(4.25) * 0.039, -0.072));
    // Wrist
    parts.push(xf(new THREE.SphereGeometry(1, 10, 8), -0.056, -0.004, 0.064, 0, 0, 3.0, 0.032, 0.044, 0.05));

    _s.set(scale, scale, scale);
    const handMatrix = new THREE.Matrix4().compose(origin, quat, _s);
    for (const g of parts) {
      g.applyMatrix4(handMatrix);
      this.put(b, m.skinMat, g);
    }
  }

  /** Muscular forearm (lathe) from wrist to elbow with a RED rolled shirt cuff. */
  private buildForearm(
    b: Buckets,
    m: Record<string, THREE.Material>,
    wrist: THREE.Vector3,
    elbow: THREE.Vector3,
    scale: number
  ): void {
    _v.copy(elbow).sub(wrist);
    const len = _v.length();
    _v.normalize();
    const q = new THREE.Quaternion().setFromUnitVectors(_AXIS_Y, _v);
    const s = scale;

    const armProfile = [
      0.0, -0.01,
      0.034 * s, 0.0,
      0.04 * s, 0.03,
      0.05 * s, 0.11,
      0.062 * s, 0.24,
      0.066 * s, 0.32,
      0.064 * s, 0.38,
    ];
    const pts: THREE.Vector2[] = [];
    for (let i = 0; i < armProfile.length; i += 2) {
      pts.push(new THREE.Vector2(armProfile[i], (armProfile[i + 1] / 0.4) * len * 0.36));
    }
    const arm = new THREE.LatheGeometry(pts, 14);
    this.put(b, m.skinMat, xfQ(arm, wrist, q));

    // Rolled RED cuff (two thick folds) + sleeve continuing past the elbow
    const cuffStart = len * 0.28;
    const sleeve = new THREE.LatheGeometry(
      [
        new THREE.Vector2(0.06 * s, cuffStart),
        new THREE.Vector2(0.076 * s, cuffStart + 0.008),
        new THREE.Vector2(0.081 * s, cuffStart + 0.03),
        new THREE.Vector2(0.074 * s, cuffStart + 0.048),
        new THREE.Vector2(0.079 * s, cuffStart + 0.056),
        new THREE.Vector2(0.083 * s, cuffStart + 0.08),
        new THREE.Vector2(0.076 * s, cuffStart + 0.098),
        new THREE.Vector2(0.074 * s, cuffStart + 0.11),
        new THREE.Vector2(0.08 * s, len + 0.25),
        new THREE.Vector2(0.0, len + 0.26),
      ],
      14
    );
    this.put(b, m.sleeveMat, xfQ(sleeve, wrist, q));
  }

  /* ======================================================================
   * Environment (built lazily once — needs the renderer for PMREM)
   * ==================================================================== */

  private buildEnvironment(renderer: THREE.WebGLRenderer): void {
    try {
      const envScene = new THREE.Scene();
      const skyGeo = new THREE.SphereGeometry(10, 24, 12);
      const colors = new Float32Array(skyGeo.getAttribute('position').count * 3);
      const pos = skyGeo.getAttribute('position');
      const top = new THREE.Color(0xe8d6b8);
      const horizon = new THREE.Color(0x9a8a76);
      const bottom = new THREE.Color(0x2a221c);
      const c = new THREE.Color();
      for (let i = 0; i < pos.count; i++) {
        const t = pos.getY(i) / 10;
        if (t >= 0) c.copy(horizon).lerp(top, Math.pow(t, 0.7));
        else c.copy(horizon).lerp(bottom, Math.min(1, -t * 1.6));
        colors[i * 3] = c.r;
        colors[i * 3 + 1] = c.g;
        colors[i * 3 + 2] = c.b;
      }
      skyGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      const skyMat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide });
      envScene.add(new THREE.Mesh(skyGeo, skyMat));

      // Bright soft-box panels => crisp specular streaks on barrels & collar
      const panelGeo = new THREE.PlaneGeometry(6, 3);
      const warmMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(5, 4.2, 3.2), side: THREE.DoubleSide });
      const coolMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.6, 2.0, 2.8), side: THREE.DoubleSide });
      const warm = new THREE.Mesh(panelGeo, warmMat);
      warm.position.set(4, 6, 3);
      warm.lookAt(0, 0, 0);
      envScene.add(warm);
      const cool = new THREE.Mesh(panelGeo, coolMat);
      cool.position.set(-6, 2, -2);
      cool.lookAt(0, 0, 0);
      envScene.add(cool);

      const pmrem = new THREE.PMREMGenerator(renderer);
      const rt = pmrem.fromScene(envScene, 0.035);
      this.envTexture = rt.texture;
      this.scene.environment = this.envTexture;
      this.scene.environmentIntensity = 0.55;
      pmrem.dispose();

      skyGeo.dispose();
      skyMat.dispose();
      panelGeo.dispose();
      warmMat.dispose();
      coolMat.dispose();
    } catch {
      this.envFailed = true;
    }
  }

  /* ======================================================================
   * Procedural CanvasTextures (construction only)
   * ==================================================================== */

  private canvasTexture(
    w: number,
    h: number,
    draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void,
    srgb = true
  ): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (ctx) draw(ctx, w, h);
    const tex = new THREE.CanvasTexture(canvas);
    if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = 4;
    this.textures.push(tex);
    return tex;
  }

  private makeBrushedMetalTexture(): THREE.CanvasTexture {
    return this.canvasTexture(256, 256, (ctx, w, h) => {
      const rnd = makeRng(1337);
      ctx.fillStyle = 'rgb(226,228,232)';
      ctx.fillRect(0, 0, w, h);
      // Brushed streaks run along V (the length of barrels / receiver)
      for (let i = 0; i < 1400; i++) {
        const x = rnd() * w;
        const light = rnd() > 0.5;
        ctx.fillStyle = light
          ? `rgba(255,255,255,${0.05 + rnd() * 0.12})`
          : `rgba(70,74,82,${0.04 + rnd() * 0.1})`;
        ctx.fillRect(x, rnd() * h, rnd() < 0.3 ? 2 : 1, 30 + rnd() * h);
      }
      // A few machining scratches & tooling marks
      ctx.strokeStyle = 'rgba(255,255,255,0.18)';
      ctx.lineWidth = 1;
      for (let i = 0; i < 14; i++) {
        ctx.beginPath();
        const x = rnd() * w;
        const y = rnd() * h;
        ctx.moveTo(x, y);
        ctx.lineTo(x + (rnd() - 0.5) * 40, y + (rnd() - 0.5) * 12);
        ctx.stroke();
      }
    });
  }

  private makeDrumTexture(): THREE.CanvasTexture {
    return this.canvasTexture(512, 256, (ctx, w, h) => {
      const rnd = makeRng(4242);
      ctx.fillStyle = COL_DRUM;
      ctx.fillRect(0, 0, w, h);

      // Weathered paint mottling
      for (let i = 0; i < 500; i++) {
        const r = 4 + rnd() * 22;
        ctx.fillStyle = rnd() > 0.5 ? `rgba(255,252,240,${rnd() * 0.06})` : `rgba(90,80,64,${rnd() * 0.06})`;
        ctx.beginPath();
        ctx.arc(rnd() * w, rnd() * h, r, 0, Math.PI * 2);
        ctx.fill();
      }
      // Grime gradient toward both drum ends (canvas top/bottom = drum ends)
      const g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, 'rgba(60,52,42,0.32)');
      g.addColorStop(0.12, 'rgba(60,52,42,0)');
      g.addColorStop(0.88, 'rgba(60,52,42,0)');
      g.addColorStop(1, 'rgba(60,52,42,0.32)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);

      // Dark stencil stripe band around the circumference
      ctx.fillStyle = 'rgba(46,42,38,0.9)';
      ctx.fillRect(0, 168, w, 20);
      ctx.fillStyle = COL_DRUM;
      for (let i = 0; i < 40; i++) {
        ctx.globalAlpha = 0.5 + rnd() * 0.5;
        ctx.fillRect(rnd() * w, 168 + rnd() * 18, 2 + rnd() * 6, 1 + rnd() * 3);
      }
      ctx.globalAlpha = 1;

      // Stenciled lettering (twice around)
      ctx.fillStyle = 'rgba(42,38,34,0.82)';
      ctx.font = 'bold 34px Impact, "Arial Black", sans-serif';
      ctx.textBaseline = 'middle';
      ctx.fillText('7.62 x 51', 40, 112);
      ctx.fillText('7.62 x 51', 296, 112);
      ctx.font = 'bold 18px Impact, "Arial Black", sans-serif';
      ctx.fillText('LINKED  AMMO', 60, 146);
      ctx.fillText('LINKED  AMMO', 316, 146);
      // Stencil bridges
      ctx.fillStyle = COL_DRUM;
      for (let x = 46; x < w; x += 23) ctx.fillRect(x, 96, 2, 32);

      // Chipped edge wear (bare dark steel with a bright paint lip)
      for (let i = 0; i < 50; i++) {
        const nearTop = rnd() > 0.5;
        const y = nearTop ? rnd() * 18 : h - rnd() * 18;
        const x = rnd() * w;
        const r = 1.5 + rnd() * 4;
        ctx.fillStyle = 'rgba(240,236,226,0.7)';
        ctx.beginPath();
        ctx.ellipse(x, y, r * 1.6 + 1, r + 1, rnd() * Math.PI, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(86,84,80,0.8)';
        ctx.beginPath();
        ctx.ellipse(x, y, r * 1.6, r, rnd() * Math.PI, 0, Math.PI * 2);
        ctx.fill();
      }
      // Scattered small chips & scratches
      for (let i = 0; i < 40; i++) {
        ctx.fillStyle = 'rgba(80,76,72,0.75)';
        ctx.fillRect(rnd() * w, rnd() * h, 1 + rnd() * 4, 1 + rnd() * 2);
      }
    });
  }

  private makeSkinTexture(): THREE.CanvasTexture {
    return this.canvasTexture(128, 128, (ctx, w, h) => {
      const rnd = makeRng(777);
      ctx.fillStyle = '#c4876a';
      ctx.fillRect(0, 0, w, h);
      for (let i = 0; i < 260; i++) {
        const r = 2 + rnd() * 9;
        ctx.fillStyle = rnd() > 0.5 ? `rgba(240,190,160,${rnd() * 0.12})` : `rgba(160,92,70,${rnd() * 0.12})`;
        ctx.beginPath();
        ctx.arc(rnd() * w, rnd() * h, r, 0, Math.PI * 2);
        ctx.fill();
      }
      // Faint hair / pores
      ctx.fillStyle = 'rgba(110,70,54,0.18)';
      for (let i = 0; i < 160; i++) ctx.fillRect(rnd() * w, rnd() * h, 1, 2 + rnd() * 2);
    });
  }

  private makeSleeveTexture(): THREE.CanvasTexture {
    return this.canvasTexture(128, 128, (ctx, w, h) => {
      const rnd = makeRng(9001);
      ctx.fillStyle = COL_SLEEVE;
      ctx.fillRect(0, 0, w, h);
      // Woven fabric
      for (let y = 0; y < h; y += 2) {
        ctx.fillStyle = y % 4 === 0 ? 'rgba(255,200,180,0.06)' : 'rgba(40,6,4,0.1)';
        ctx.fillRect(0, y, w, 1);
      }
      for (let x = 0; x < w; x += 2) {
        ctx.fillStyle = x % 4 === 0 ? 'rgba(255,200,180,0.04)' : 'rgba(40,6,4,0.08)';
        ctx.fillRect(x, 0, 1, h);
      }
      // Soft fold shading
      for (let i = 0; i < 7; i++) {
        const y = rnd() * h;
        const gr = ctx.createLinearGradient(0, y - 8, 0, y + 8);
        gr.addColorStop(0, 'rgba(30,4,2,0)');
        gr.addColorStop(0.5, 'rgba(30,4,2,0.22)');
        gr.addColorStop(1, 'rgba(30,4,2,0)');
        ctx.fillStyle = gr;
        ctx.fillRect(0, y - 8, w, 16);
      }
    });
  }

  private makeHoseTexture(): THREE.CanvasTexture {
    const tex = this.canvasTexture(64, 64, (ctx, w, h) => {
      ctx.fillStyle = '#1b1b1d';
      ctx.fillRect(0, 0, w, h);
      ctx.lineWidth = 3;
      for (let i = -w; i < w * 2; i += 8) {
        ctx.strokeStyle = 'rgba(120,122,128,0.75)';
        ctx.beginPath();
        ctx.moveTo(i, 0);
        ctx.lineTo(i + h, h);
        ctx.stroke();
        ctx.strokeStyle = 'rgba(80,82,88,0.75)';
        ctx.beginPath();
        ctx.moveTo(i + h, 0);
        ctx.lineTo(i, h);
        ctx.stroke();
      }
    });
    tex.repeat.set(28, 2);
    return tex;
  }

  private makeFlashStarTexture(): THREE.CanvasTexture {
    return this.canvasTexture(128, 128, (ctx, w, h) => {
      const cx = w / 2;
      const cy = h / 2;
      ctx.globalCompositeOperation = 'lighter';
      // Stylized radial star spikes
      const spikes = 8;
      for (let i = 0; i < spikes; i++) {
        const a = (i / spikes) * Math.PI * 2;
        const len = (i % 2 === 0 ? 0.5 : 0.34) * w;
        const half = i % 2 === 0 ? 0.16 : 0.2;
        const gr = ctx.createRadialGradient(cx, cy, 0, cx, cy, len);
        gr.addColorStop(0, 'rgba(255,240,200,1)');
        gr.addColorStop(0.35, 'rgba(255,190,80,0.85)');
        gr.addColorStop(1, 'rgba(255,110,20,0)');
        ctx.fillStyle = gr;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a - half) * 6, cy + Math.sin(a - half) * 6);
        ctx.lineTo(cx + Math.cos(a) * len, cy + Math.sin(a) * len);
        ctx.lineTo(cx + Math.cos(a + half) * 6, cy + Math.sin(a + half) * 6);
        ctx.closePath();
        ctx.fill();
      }
      // Hot core glow
      const core = ctx.createRadialGradient(cx, cy, 0, cx, cy, w * 0.3);
      core.addColorStop(0, 'rgba(255,255,240,1)');
      core.addColorStop(0.3, 'rgba(255,215,120,0.9)');
      core.addColorStop(0.7, 'rgba(255,130,30,0.3)');
      core.addColorStop(1, 'rgba(255,90,10,0)');
      ctx.fillStyle = core;
      ctx.fillRect(0, 0, w, h);
    });
  }

  private makeFlashFlameTexture(): THREE.CanvasTexture {
    return this.canvasTexture(64, 128, (ctx, w, h) => {
      ctx.save();
      ctx.translate(w / 2, h * 0.12);
      ctx.scale(1, 3.2);
      const gr = ctx.createRadialGradient(0, 0, 0, 0, 0, w * 0.5);
      gr.addColorStop(0, 'rgba(255,250,220,1)');
      gr.addColorStop(0.3, 'rgba(255,200,90,0.85)');
      gr.addColorStop(0.7, 'rgba(255,120,25,0.35)');
      gr.addColorStop(1, 'rgba(255,80,10,0)');
      ctx.fillStyle = gr;
      ctx.beginPath();
      ctx.arc(0, 0, w * 0.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    });
  }

  /* ======================================================================
   * Bookkeeping
   * ==================================================================== */

  private put(b: Buckets, mat: THREE.Material, geo: THREE.BufferGeometry): void {
    let arr = b.get(mat);
    if (!arr) {
      arr = [];
      b.set(mat, arr);
    }
    arr.push(geo);
  }

  /** Merge every bucket into one static mesh per material and attach to `parent`. */
  private flush(parent: THREE.Object3D, b: Buckets): void {
    for (const [mat, parts] of b) {
      if (parts.length === 0) continue;
      const geo = this.trackGeo(mergeParts(parts));
      const mesh = new THREE.Mesh(geo, mat);
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      parent.add(mesh);
    }
    b.clear();
  }

  private trackGeo<T extends THREE.BufferGeometry>(geo: T): T {
    this.geometries.push(geo);
    return geo;
  }

  private trackMat<T extends THREE.Material>(mat: T): T {
    this.materials.push(mat);
    return mat;
  }
}

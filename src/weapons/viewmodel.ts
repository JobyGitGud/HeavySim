import * as THREE from 'three';
import { TF2, tf2DesiredFovToVerticalFov } from '../constants/tf2';
import type { MinigunState } from '../types';

const SHELL_POOL_SIZE = 24;
const SHELL_GRAVITY = 6.8;
const MUZZLE_WORLD_DISTANCE_HU = 36;

const REST_X = 0.125;
const REST_Y = -0.395;
const REST_Z = -0.63;
const REST_PITCH = 0.085;
const REST_YAW = 0.175;
const REST_ROLL = -0.025;

const RECEIVER_FRONT_Z = -0.18;
const BARREL_RING_R = 0.068;
const BARREL_R = 0.0215;
const BARREL_LEN = 0.64;
const SHROUD_FRONT_Z = -0.66;

const _m4 = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();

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

function cylZ(
  rTop: number,
  rBot: number,
  len: number,
  segs: number,
  openEnded = false
): THREE.CylinderGeometry {
  const g = new THREE.CylinderGeometry(rTop, rBot, len, segs, 1, openEnded);
  g.rotateX(-Math.PI / 2);
  return g;
}

function cylX(r: number, len: number, segs: number): THREE.CylinderGeometry {
  const g = new THREE.CylinderGeometry(r, r, len, segs);
  g.rotateZ(Math.PI / 2);
  return g;
}

function latheZ(profile: number[], segs: number): THREE.LatheGeometry {
  const pts: THREE.Vector2[] = [];
  for (let i = 0; i < profile.length; i += 2) {
    pts.push(new THREE.Vector2(profile[i], profile[i + 1]));
  }
  const g = new THREE.LatheGeometry(pts, segs);
  g.rotateX(-Math.PI / 2);
  return g;
}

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

interface ViewmodelMaterials {
  receiverMat: THREE.MeshStandardMaterial;
  shroudMat: THREE.MeshStandardMaterial;
  barrelSteelMat: THREE.MeshStandardMaterial;
  machinedSteelMat: THREE.MeshStandardMaterial;
  darkRecessMat: THREE.MeshStandardMaterial;
  drumMat: THREE.MeshStandardMaterial;
  brassMat: THREE.MeshStandardMaterial;
  boreMat: THREE.MeshBasicMaterial;
}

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

  private bobPhase = 0;
  private bobStrength = 0;
  private fireHeat = 0;
  private kickOffsetZ = 0;
  private kickPitch = 0;
  private rumbleTime = 0;
  private rumbleAmt = 0;
  private idleTime = 0;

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

    const hemi = new THREE.HemisphereLight(0xd8d3c8, 0x3b3530, 0.85);
    this.scene.add(hemi);

    const overheadWarmKey = new THREE.DirectionalLight(0xffd7b0, 1.85);
    overheadWarmKey.position.set(0.35, 3.2, 0.85);
    this.scene.add(overheadWarmKey);

    const coolSideFill = new THREE.DirectionalLight(0x9fb2cc, 0.65);
    coolSideFill.position.set(-2.4, 1.1, 1.0);
    this.scene.add(coolSideFill);

    const rimLight = new THREE.DirectionalLight(0xffe8cc, 1.35);
    rimLight.position.set(1.4, 1.4, -2.8);
    this.scene.add(rimLight);

    this.weaponRoot = new THREE.Group();
    this.weaponPose = new THREE.Group();
    this.weaponRoot.add(this.weaponPose);
    this.scene.add(this.weaponRoot);

    const metalAlbedoTex = this.makePainterlyMetalTexture();
    const metalRoughTex = this.makeMetalRoughnessTexture();
    const drumTex = this.makeDrumTexture();
    const flashStarTex = this.makeFlashStarTexture();
    const flashFlameTex = this.makeFlashFlameTexture();

    const receiverMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x555964,
        map: metalAlbedoTex,
        roughnessMap: metalRoughTex,
        metalness: 0.3,
        roughness: 0.62,
      })
    );
    const shroudMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x3b3e46,
        map: metalAlbedoTex,
        roughnessMap: metalRoughTex,
        metalness: 0.38,
        roughness: 0.56,
      })
    );
    const barrelSteelMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x2f333b,
        map: metalAlbedoTex,
        roughnessMap: metalRoughTex,
        metalness: 0.58,
        roughness: 0.44,
      })
    );
    const machinedSteelMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x767b86,
        map: metalAlbedoTex,
        roughnessMap: metalRoughTex,
        metalness: 0.66,
        roughness: 0.38,
      })
    );
    const darkRecessMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x181a1f,
        metalness: 0.35,
        roughness: 0.78,
      })
    );
    const drumMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xbfb8aa,
        map: drumTex,
        metalness: 0.14,
        roughness: 0.72,
      })
    );
    const brassMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xb9924b,
        metalness: 0.78,
        roughness: 0.34,
      })
    );
    const boreMat = this.trackMat(new THREE.MeshBasicMaterial({ color: 0x090a0d }));

    this.heatTipMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x2c3038,
        map: metalAlbedoTex,
        emissive: 0xff5a14,
        emissiveIntensity: 0,
        metalness: 0.62,
        roughness: 0.42,
      })
    );

    const mats: ViewmodelMaterials = {
      receiverMat,
      shroudMat,
      barrelSteelMat,
      machinedSteelMat,
      darkRecessMat,
      drumMat,
      brassMat,
      boreMat,
    };

    const body: Buckets = new Map();
    this.buildReceiverBody(body, mats);
    this.buildUnderDrum(body, mats);
    this.flush(this.weaponPose, body);

    this.barrelAssembly = new THREE.Group();
    this.barrelAssembly.position.set(0, 0, RECEIVER_FRONT_Z);
    this.weaponPose.add(this.barrelAssembly);
    const barrels: Buckets = new Map();
    this.buildBarrelCluster(barrels, mats);
    this.flush(this.barrelAssembly, barrels);

    const muzzleZ = RECEIVER_FRONT_Z + SHROUD_FRONT_Z - 0.02;
    this.muzzleAnchor = new THREE.Object3D();
    this.muzzleAnchor.position.set(0, 0, muzzleZ);
    this.weaponPose.add(this.muzzleAnchor);

    this.ejectAnchor = new THREE.Object3D();
    this.ejectAnchor.position.set(0.18, 0.01, -0.06);
    this.weaponPose.add(this.ejectAnchor);

    this.muzzleFlashGroup = new THREE.Group();
    this.muzzleAnchor.add(this.muzzleFlashGroup);

    const flashBase = {
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    } as const;
    this.flashStarMat = this.trackMat(
      new THREE.MeshBasicMaterial({ ...flashBase, map: flashStarTex, color: 0xff9f3f })
    );
    this.flashCoreMat = this.trackMat(
      new THREE.MeshBasicMaterial({ ...flashBase, map: flashStarTex, color: 0xfff1c4 })
    );
    this.flashTongueMat = this.trackMat(
      new THREE.MeshBasicMaterial({ ...flashBase, map: flashFlameTex, color: 0xff9430 })
    );

    const starMesh = new THREE.Mesh(this.trackGeo(new THREE.PlaneGeometry(0.38, 0.38)), this.flashStarMat);
    starMesh.position.z = -0.01;
    this.muzzleFlashGroup.add(starMesh);

    const coreGeo = this.trackGeo(new THREE.PlaneGeometry(0.18, 0.18));
    coreGeo.rotateZ(Math.PI / 8);
    const coreMesh = new THREE.Mesh(coreGeo, this.flashCoreMat);
    coreMesh.position.z = -0.016;
    this.muzzleFlashGroup.add(coreMesh);

    const tongueA = new THREE.PlaneGeometry(0.085, 0.24);
    tongueA.translate(0, 0.11, 0);
    tongueA.rotateX(-Math.PI / 2);
    const tongueB = tongueA.clone();
    tongueB.rotateZ(Math.PI / 2);
    this.flashTongues = new THREE.Mesh(this.trackGeo(mergeParts([tongueA, tongueB])), this.flashTongueMat);
    this.muzzleFlashGroup.add(this.flashTongues);
    this.muzzleFlashGroup.traverse((o) => {
      o.renderOrder = 10;
    });
    this.muzzleFlashGroup.visible = false;

    this.muzzleLight = new THREE.PointLight(0xffa64a, 0, 2.2, 1);
    this.muzzleLight.position.set(0, 0.08, 0.14);
    this.muzzleAnchor.add(this.muzzleLight);

    const shellCase = new THREE.CylinderGeometry(0.0085, 0.0092, 0.04, 8);
    const shellNeck = xf(new THREE.CylinderGeometry(0.0062, 0.0085, 0.008, 8), 0, 0.024, 0);
    const shellGeo = this.trackGeo(mergeParts([shellCase, shellNeck]));
    const shellMat = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0xd8ad4a, metalness: 0.85, roughness: 0.26 })
    );
    this.shellMesh = new THREE.InstancedMesh(shellGeo, shellMat, SHELL_POOL_SIZE);
    this.shellMesh.frustumCulled = false;
    this.shellMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < SHELL_POOL_SIZE; i++) this.shellMesh.setMatrixAt(i, this.zeroMat);
    this.shellMesh.instanceMatrix.needsUpdate = true;
    this.scene.add(this.shellMesh);

    this.weaponRoot.position.set(REST_X, REST_Y, REST_Z);
    this.weaponRoot.rotation.set(REST_PITCH, REST_YAW, REST_ROLL);
  }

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

    this.barrelAssembly.rotation.z = barrelAngle;

    const targetBob = isGrounded ? Math.min(1, Math.max(0, moveSpeedRatio)) : 0;
    this.bobStrength += (targetBob - this.bobStrength) * (1 - Math.exp(-10 * safeDt));
    this.bobPhase += safeDt * (6.6 + this.bobStrength * 2.4);
    const revDamp = 1 - 0.55 * spin;
    const bobAmt = this.bobStrength * revDamp;
    const bobX = Math.cos(this.bobPhase) * 0.011 * bobAmt;
    const bobY = Math.abs(Math.sin(this.bobPhase)) * 0.009 * bobAmt;
    const bobRoll = Math.cos(this.bobPhase) * 0.01 * bobAmt;

    this.idleTime += safeDt;
    const breathe = Math.sin(this.idleTime * 1.5) * 0.0018 * (1 - this.bobStrength);

    const spinSmooth = spin * spin * (3 - 2 * spin);
    const targetRumble = state === 'firing' ? 1 : state === 'spun_up' ? 0.28 : spin * 0.14;
    this.rumbleAmt += (targetRumble - this.rumbleAmt) * (1 - Math.exp(-14 * safeDt));
    this.rumbleTime += safeDt * (40 + 34 * spin);
    const rt = this.rumbleTime;
    const rumbleX = (Math.sin(rt * 1.31) + Math.sin(rt * 2.73) * 0.5) * 0.0024 * this.rumbleAmt;
    const rumbleY = (Math.cos(rt * 1.87) + Math.sin(rt * 3.11) * 0.5) * 0.0024 * this.rumbleAmt;
    const rumbleRoll = Math.sin(rt * 2.29) * 0.005 * this.rumbleAmt;

    if (state === 'firing') {
      this.fireHeat = Math.min(1, this.fireHeat + safeDt * 0.45);
    } else {
      this.fireHeat = Math.max(0, this.fireHeat - safeDt * 0.6);
    }

    if (didFireVolley) {
      this.kickOffsetZ = Math.max(this.kickOffsetZ, 0.014);
      this.kickPitch = Math.max(this.kickPitch, 0.01);
      this.muzzleFlashGroup.rotation.z = Math.random() * Math.PI * 2;
      const flashScale = 0.85 + Math.random() * 0.32;
      this.muzzleFlashGroup.scale.set(flashScale, flashScale, flashScale);
      this.flashTongues.scale.set(1, 1, 0.7 + Math.random() * 0.55);
      this.spawnShellCasing();
    }

    const kickDecay = Math.exp(-24 * safeDt);
    this.kickOffsetZ *= kickDecay;
    this.kickPitch *= kickDecay;
    const sustainedPush = this.rumbleAmt * 0.007;

    const baseX = REST_X - spinSmooth * 0.025;
    const baseY = REST_Y + spinSmooth * 0.032;
    const baseZ = REST_Z - spinSmooth * 0.02 + this.kickOffsetZ + sustainedPush;

    this.weaponRoot.position.set(
      baseX + bobX + rumbleX,
      baseY - bobY + rumbleY + breathe,
      baseZ
    );
    this.weaponRoot.rotation.set(
      REST_PITCH - spinSmooth * 0.025 + this.kickPitch + rumbleY * 0.5 + breathe * 0.7,
      REST_YAW - spinSmooth * 0.022,
      REST_ROLL + spinSmooth * 0.02 + rumbleRoll + bobRoll
    );

    const flashVisible = muzzleFlashAlpha > 0.01;
    this.muzzleFlashGroup.visible = flashVisible;
    if (flashVisible) {
      const a = Math.min(1, muzzleFlashAlpha);
      this.flashStarMat.opacity = a * 0.95;
      this.flashCoreMat.opacity = a;
      this.flashTongueMat.opacity = a * 0.85;
      this.muzzleLight.intensity = a * 0.55;
    } else {
      this.muzzleLight.intensity = 0;
    }
    this.heatTipMat.emissiveIntensity = this.fireHeat * 0.55;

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

  private spawnShellCasing(): void {
    this.weaponRoot.updateMatrixWorld(true);
    const i = this.shellCursor;
    this.shellCursor = (this.shellCursor + 1) % SHELL_POOL_SIZE;
    const i3 = i * 3;

    this.ejectAnchor.getWorldPosition(this.tmpVecA);
    this.shellPos[i3] = this.tmpVecA.x;
    this.shellPos[i3 + 1] = this.tmpVecA.y;
    this.shellPos[i3 + 2] = this.tmpVecA.z;

    this.shellVel[i3] = 1.05 + Math.random() * 0.55;
    this.shellVel[i3 + 1] = 0.72 + Math.random() * 0.45;
    this.shellVel[i3 + 2] = -0.22 + Math.random() * 0.26;

    this.shellRot[i3] = Math.random() * Math.PI;
    this.shellRot[i3 + 1] = Math.random() * Math.PI;
    this.shellRot[i3 + 2] = Math.PI / 2 + (Math.random() - 0.5) * 0.6;

    this.shellRotVel[i3] = (Math.random() - 0.5) * 28;
    this.shellRotVel[i3 + 1] = (Math.random() - 0.5) * 12;
    this.shellRotVel[i3 + 2] = (Math.random() - 0.5) * 28;

    this.shellAge[i] = 0;
    this.shellMaxAge[i] = 0.42 + Math.random() * 0.18;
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

  private buildReceiverBody(b: Buckets, m: ViewmodelMaterials): void {
    this.put(
      b,
      m.receiverMat,
      latheZ(
        [
          0.0, -0.22,
          0.116, -0.22,
          0.146, -0.195,
          0.166, -0.145,
          0.174, -0.05,
          0.174, 0.14,
          0.162, 0.185,
          0.136, 0.21,
          0.0, 0.21,
        ],
        32
      )
    );

    const topPlate = new THREE.BoxGeometry(0.118, 0.018, 0.17);
    this.put(b, m.receiverMat, xf(topPlate, 0, 0.174, 0.03, 0.02, 0, 0));

    this.put(b, m.shroudMat, xf(cylZ(0.132, 0.146, 0.055, 28), 0, 0, -0.19));
    this.put(b, m.darkRecessMat, xf(cylZ(0.114, 0.114, 0.026, 24), 0, 0, -0.212));

    this.put(b, m.machinedSteelMat, xf(new THREE.BoxGeometry(0.038, 0.062, 0.22), 0.156, 0.008, 0.04, 0, 0, -0.22));
    this.put(b, m.darkRecessMat, xf(new THREE.BoxGeometry(0.02, 0.036, 0.11), 0.174, 0.004, -0.01, 0, 0, -0.22));
    this.put(b, m.machinedSteelMat, xf(cylX(0.022, 0.048, 14), 0.176, 0.046, 0.11));
    this.put(b, m.shroudMat, xf(new THREE.BoxGeometry(0.052, 0.042, 0.08), 0.158, -0.045, 0.11, 0.08, 0, -0.24));
    for (let i = 0; i < 4; i++) {
      this.put(
        b,
        m.machinedSteelMat,
        xf(cylX(0.0075, 0.012, 8), 0.176, 0.038, -0.045 + i * 0.05)
      );
    }

    this.put(b, m.shroudMat, xf(new THREE.BoxGeometry(0.042, 0.068, 0.22), -0.152, -0.015, 0.03, 0, 0, 0.18));
    this.put(b, m.darkRecessMat, xf(new THREE.BoxGeometry(0.032, 0.042, 0.085), -0.165, -0.05, -0.03, 0, 0, 0.28));
  }

  private buildUnderDrum(b: Buckets, m: ViewmodelMaterials): void {
    this.put(b, m.drumMat, xf(cylX(0.145, 0.24, 20), -0.02, -0.25, -0.02, 0, 0.04, 0.06));
    this.put(b, m.shroudMat, xf(cylX(0.149, 0.024, 20), -0.09, -0.25, -0.02, 0, 0.04, 0.06));
    this.put(b, m.shroudMat, xf(cylX(0.149, 0.024, 20), 0.06, -0.25, -0.02, 0, 0.04, 0.06));
    this.put(b, m.darkRecessMat, xf(new THREE.BoxGeometry(0.12, 0.1, 0.16), -0.01, -0.135, -0.02));
  }

  private buildBarrelCluster(b: Buckets, m: ViewmodelMaterials): void {
    this.put(b, m.darkRecessMat, xf(cylZ(0.032, 0.032, BARREL_LEN + 0.02, 14), 0, 0, -(BARREL_LEN + 0.02) / 2));

    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + Math.PI / 6;
      const bx = Math.cos(a) * BARREL_RING_R;
      const by = Math.sin(a) * BARREL_RING_R;
      this.put(b, m.barrelSteelMat, xf(cylZ(BARREL_R, BARREL_R, BARREL_LEN, 14), bx, by, -BARREL_LEN / 2));
      this.put(b, this.heatTipMat, xf(cylZ(BARREL_R + 0.001, BARREL_R + 0.001, 0.05, 14), bx, by, -BARREL_LEN - 0.01));
      this.put(b, m.boreMat, xf(cylZ(0.012, 0.012, 0.006, 10), bx, by, -BARREL_LEN - 0.036));
    }

    const discOffsets = [-0.07, -0.21, -0.35];
    const discRadii = [0.118, 0.112, 0.116];
    for (let d = 0; d < discOffsets.length; d++) {
      const z = discOffsets[d];
      const r = discRadii[d];
      this.put(
        b,
        m.shroudMat,
        xf(
          latheZ(
            [
              0.0, 0.0,
              r - 0.008, 0.0,
              r, 0.006,
              r, 0.024,
              r - 0.008, 0.03,
              0.0, 0.03,
            ],
            24
          ),
          0,
          0,
          z
        )
      );
      this.put(b, m.darkRecessMat, xf(cylZ(r + 0.0012, r + 0.0012, 0.005, 24), 0, 0, z - 0.015));
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        this.put(
          b,
          m.machinedSteelMat,
          xf(
            new THREE.CylinderGeometry(0.007, 0.007, 0.008, 6),
            Math.cos(a) * (r + 0.002),
            Math.sin(a) * (r + 0.002),
            z - 0.015,
            0,
            0,
            a - Math.PI / 2
          )
        );
      }
    }

    const shroudRearZ = -0.37;
    this.put(
      b,
      m.shroudMat,
      xf(
        latheZ(
          [
            0.096, 0.0,
            0.12, 0.0,
            0.132, 0.014,
            0.136, 0.04,
            0.138, 0.255,
            0.132, 0.278,
            0.122, 0.29,
            0.098, 0.29,
            0.094, 0.274,
            0.094, 0.02,
          ],
          32
        ),
        0,
        0,
        shroudRearZ
      )
    );

    this.put(b, m.darkRecessMat, xf(cylZ(0.096, 0.096, 0.018, 28), 0, 0, shroudRearZ - 0.276));
    this.put(b, m.darkRecessMat, xf(cylZ(0.1372, 0.1372, 0.006, 32), 0, 0, shroudRearZ - 0.04));
  }

  private buildEnvironment(renderer: THREE.WebGLRenderer): void {
    try {
      const envScene = new THREE.Scene();
      const skyGeo = new THREE.SphereGeometry(10, 24, 12);
      const colors = new Float32Array(skyGeo.getAttribute('position').count * 3);
      const pos = skyGeo.getAttribute('position');
      const top = new THREE.Color(0xd6cfc2);
      const horizon = new THREE.Color(0x7c7870);
      const bottom = new THREE.Color(0x282624);
      const c = new THREE.Color();
      for (let i = 0; i < pos.count; i++) {
        const t = pos.getY(i) / 10;
        if (t >= 0) c.copy(horizon).lerp(top, Math.pow(t, 0.75));
        else c.copy(horizon).lerp(bottom, Math.min(1, -t * 1.5));
        colors[i * 3] = c.r;
        colors[i * 3 + 1] = c.g;
        colors[i * 3 + 2] = c.b;
      }
      skyGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      const skyMat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide });
      envScene.add(new THREE.Mesh(skyGeo, skyMat));

      const panelGeo = new THREE.PlaneGeometry(5.5, 2.8);
      const warmMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(4.2, 3.2, 2.3), side: THREE.DoubleSide });
      const coolMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.2, 1.4, 1.8), side: THREE.DoubleSide });
      const warm = new THREE.Mesh(panelGeo, warmMat);
      warm.position.set(1.5, 6.2, 2.2);
      warm.lookAt(0, 0, 0);
      envScene.add(warm);
      const cool = new THREE.Mesh(panelGeo, coolMat);
      cool.position.set(-5.5, 2.0, -1.5);
      cool.lookAt(0, 0, 0);
      envScene.add(cool);

      const pmrem = new THREE.PMREMGenerator(renderer);
      const rt = pmrem.fromScene(envScene, 0.038);
      this.envTexture = rt.texture;
      this.scene.environment = this.envTexture;
      this.scene.environmentIntensity = 0.65;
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

  private makePainterlyMetalTexture(): THREE.CanvasTexture {
    return this.canvasTexture(256, 256, (ctx, w, h) => {
      const rnd = makeRng(2401);
      ctx.fillStyle = 'rgb(214,216,220)';
      ctx.fillRect(0, 0, w, h);

      for (let i = 0; i < 85; i++) {
        const x = rnd() * w;
        const y = rnd() * h;
        const r = 16 + rnd() * 44;
        const g = ctx.createRadialGradient(x, y, 2, x, y, r);
        g.addColorStop(0, rnd() > 0.5 ? 'rgba(242,244,248,0.11)' : 'rgba(92,96,108,0.11)');
        g.addColorStop(1, 'rgba(214,216,220,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      }

      for (let i = 0; i < 900; i++) {
        const x = rnd() * w;
        ctx.fillStyle = rnd() > 0.5 ? 'rgba(255,255,255,0.05)' : 'rgba(60,64,72,0.06)';
        ctx.fillRect(x, rnd() * h, 1.5, 18 + rnd() * 64);
      }

      ctx.strokeStyle = 'rgba(240,242,248,0.14)';
      ctx.lineWidth = 1;
      for (let i = 0; i < 20; i++) {
        const x = rnd() * w;
        const y = rnd() * h;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + (rnd() - 0.5) * 32, y + (rnd() - 0.5) * 14);
        ctx.stroke();
      }
    });
  }

  private makeMetalRoughnessTexture(): THREE.CanvasTexture {
    return this.canvasTexture(
      256,
      256,
      (ctx, w, h) => {
        const rnd = makeRng(8842);
        ctx.fillStyle = 'rgb(176,176,176)';
        ctx.fillRect(0, 0, w, h);
        for (let i = 0; i < 140; i++) {
          const x = rnd() * w;
          const y = rnd() * h;
          const r = 10 + rnd() * 34;
          const v = rnd() > 0.5 ? 210 : 138;
          const g = ctx.createRadialGradient(x, y, 2, x, y, r);
          g.addColorStop(0, `rgba(${v},${v},${v},0.22)`);
          g.addColorStop(1, 'rgba(176,176,176,0)');
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI * 2);
          ctx.fill();
        }
      },
      false
    );
  }

  private makeDrumTexture(): THREE.CanvasTexture {
    return this.canvasTexture(256, 128, (ctx, w, h) => {
      const rnd = makeRng(4242);
      ctx.fillStyle = '#aba496';
      ctx.fillRect(0, 0, w, h);
      for (let i = 0; i < 220; i++) {
        const r = 4 + rnd() * 14;
        ctx.fillStyle = rnd() > 0.5 ? 'rgba(235,230,218,0.06)' : 'rgba(64,58,50,0.08)';
        ctx.beginPath();
        ctx.arc(rnd() * w, rnd() * h, r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = 'rgba(42,40,38,0.85)';
      ctx.fillRect(0, 84, w, 12);
    });
  }

  private makeFlashStarTexture(): THREE.CanvasTexture {
    return this.canvasTexture(128, 128, (ctx, w, h) => {
      const cx = w / 2;
      const cy = h / 2;
      ctx.globalCompositeOperation = 'lighter';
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

  private put(b: Buckets, mat: THREE.Material, geo: THREE.BufferGeometry): void {
    let arr = b.get(mat);
    if (!arr) {
      arr = [];
      b.set(mat, arr);
    }
    arr.push(geo);
  }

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

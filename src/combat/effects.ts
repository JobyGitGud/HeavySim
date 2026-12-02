import * as THREE from 'three';
import type { DamageNumberItem } from '../types';

/**
 * Zero-allocation pooled combat VFX.
 *  - ALL tracers  -> ONE LineSegments  (1 draw call, dynamic vertex buffer updated in place)
 *  - ALL sparks   -> ONE InstancedMesh (1 draw call, per-instance matrix + color)
 *  - Explosions   -> pre-pooled sphere/ring groups (no runtime geometry/material creation)
 */

interface TracerSlot {
  active: boolean;
  age: number;
  maxAge: number;
  // start/end points (world space)
  sx: number;
  sy: number;
  sz: number;
  ex: number;
  ey: number;
  ez: number;
  // base color
  r: number;
  g: number;
  b: number;
}

interface SparkSlot {
  active: boolean;
  px: number;
  py: number;
  pz: number;
  vx: number;
  vy: number;
  vz: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
  r: number;
  g: number;
  b: number;
  age: number;
  maxAge: number;
  baseScale: number;
  gravityScale: number;
}

interface ExplosionSlot {
  active: boolean;
  group: THREE.Group;
  coreMesh: THREE.Mesh;
  coreMat: THREE.MeshBasicMaterial;
  outerMesh: THREE.Mesh;
  outerMat: THREE.MeshBasicMaterial;
  ringMesh: THREE.Mesh;
  ringMat: THREE.MeshBasicMaterial;
  age: number;
  maxAge: number;
  maxRadius: number;
}

const MAX_TRACERS = 48;
const MAX_SPARKS = 96;
const MAX_EXPLOSIONS = 12;
const BATCH_WINDOW_SEC = 0.55;
const DAMAGE_NUM_LIFETIME = 0.95;
const MAX_DAMAGE_NUMBERS = 40;

const TRACER_TAIL_BRIGHTNESS = 0.25; // vertex-color fade at the barrel end of the streak
const TRACER_PEAK_OPACITY = 0.9;

// Module-level scratch (never allocated per call)
const _m4 = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _scale = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _euler = new THREE.Euler();
const _col = new THREE.Color();

export class CombatEffects {
  private readonly scene: THREE.Scene;
  private readonly root = new THREE.Group();

  // Shared geometries
  private readonly sparkGeo: THREE.OctahedronGeometry;
  private readonly sphereGeo: THREE.SphereGeometry;
  private readonly ringGeo: THREE.RingGeometry;

  // Tracers (single LineSegments)
  private readonly tracerGeo: THREE.BufferGeometry;
  private readonly tracerMat: THREE.LineBasicMaterial;
  private readonly tracerLines: THREE.LineSegments;
  private readonly tracerPos: Float32Array;
  private readonly tracerColor: Float32Array;
  private readonly tracerPosAttr: THREE.BufferAttribute;
  private readonly tracerColorAttr: THREE.BufferAttribute;
  private readonly tracers: TracerSlot[] = [];
  private tracerCursor = 0;

  // Sparks (single InstancedMesh)
  private readonly sparkMat: THREE.MeshBasicMaterial;
  private readonly sparkMesh: THREE.InstancedMesh;
  private readonly sparks: SparkSlot[] = [];
  private sparkCursor = 0;

  // Explosions
  private readonly explosions: ExplosionSlot[] = [];
  private explosionCursor = 0;

  // Floating damage numbers (pooled items; worldPos Vector3 reused)
  private damageNumbers: DamageNumberItem[] = [];
  private damageNumberPool: DamageNumberItem[] = [];
  private nextDamageId = 1;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.scene.add(this.root);

    this.sparkGeo = new THREE.OctahedronGeometry(1, 0);
    this.sphereGeo = new THREE.SphereGeometry(1, 14, 10);
    this.ringGeo = new THREE.RingGeometry(0.72, 1.0, 24);
    this.ringGeo.rotateX(-Math.PI * 0.5);

    // ---- Tracers: one LineSegments, 2 verts per slot ----
    this.tracerPos = new Float32Array(MAX_TRACERS * 2 * 3);
    this.tracerColor = new Float32Array(MAX_TRACERS * 2 * 3);
    this.tracerGeo = new THREE.BufferGeometry();
    this.tracerPosAttr = new THREE.BufferAttribute(this.tracerPos, 3);
    this.tracerColorAttr = new THREE.BufferAttribute(this.tracerColor, 3);
    this.tracerPosAttr.setUsage(THREE.DynamicDrawUsage);
    this.tracerColorAttr.setUsage(THREE.DynamicDrawUsage);
    this.tracerGeo.setAttribute('position', this.tracerPosAttr);
    this.tracerGeo.setAttribute('color', this.tracerColorAttr);
    this.tracerGeo.setDrawRange(0, 0);
    this.tracerMat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: TRACER_PEAK_OPACITY,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.tracerLines = new THREE.LineSegments(this.tracerGeo, this.tracerMat);
    this.tracerLines.frustumCulled = false;
    this.tracerLines.matrixAutoUpdate = false;
    this.tracerLines.renderOrder = 5;
    this.root.add(this.tracerLines);
    for (let i = 0; i < MAX_TRACERS; i++) {
      this.tracers.push({
        active: false, age: 0, maxAge: 0.06,
        sx: 0, sy: 0, sz: 0, ex: 0, ey: 0, ez: 0,
        r: 1, g: 1, b: 1,
      });
    }

    // ---- Sparks: one InstancedMesh ----
    this.sparkMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
    });
    this.sparkMesh = new THREE.InstancedMesh(this.sparkGeo, this.sparkMat, MAX_SPARKS);
    this.sparkMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.sparkMesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX_SPARKS * 3), 3);
    this.sparkMesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    this.sparkMesh.count = 0;
    this.sparkMesh.frustumCulled = false;
    this.sparkMesh.matrixAutoUpdate = false;
    this.sparkMesh.renderOrder = 5;
    this.root.add(this.sparkMesh);
    for (let i = 0; i < MAX_SPARKS; i++) {
      this.sparks.push({
        active: false,
        px: 0, py: 0, pz: 0, vx: 0, vy: 0, vz: 0,
        qx: 0, qy: 0, qz: 0, qw: 1,
        r: 1, g: 1, b: 1,
        age: 0, maxAge: 0.22, baseScale: 2, gravityScale: 1,
      });
    }

    // ---- Explosion pool ----
    for (let i = 0; i < MAX_EXPLOSIONS; i++) {
      const group = new THREE.Group();
      group.visible = false;

      const coreMat = new THREE.MeshBasicMaterial({
        color: 0xfff3b0,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const coreMesh = new THREE.Mesh(this.sphereGeo, coreMat);

      const outerMat = new THREE.MeshBasicMaterial({
        color: 0xff6e1a,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      const outerMesh = new THREE.Mesh(this.sphereGeo, outerMat);

      const ringMat = new THREE.MeshBasicMaterial({
        color: 0xffc44d,
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const ringMesh = new THREE.Mesh(this.ringGeo, ringMat);

      group.add(outerMesh, coreMesh, ringMesh);
      this.root.add(group);

      this.explosions.push({
        active: false,
        group,
        coreMesh,
        coreMat,
        outerMesh,
        outerMat,
        ringMesh,
        ringMat,
        age: 0,
        maxAge: 0.38,
        maxRadius: 120,
      });
    }

    // Pre-allocate damage number items
    for (let i = 0; i < MAX_DAMAGE_NUMBERS + 4; i++) {
      this.damageNumberPool.push({
        id: 0,
        enemyId: 0,
        amount: 0,
        worldPos: new THREE.Vector3(),
        age: 0,
        maxAge: DAMAGE_NUM_LIFETIME,
      });
    }
  }

  /**
   * Makes every pooled draw call visible for one `renderer.compile` so the first shot /
   * first explosion never triggers a shader compile or buffer upload hitch.
   */
  prewarm(renderer: THREE.WebGLRenderer, camera: THREE.Camera): void {
    const tracerWasVisible = this.tracerLines.visible;
    const sparkWasVisible = this.sparkMesh.visible;
    const sparkCount = this.sparkMesh.count;
    this.tracerLines.visible = true;
    this.sparkMesh.visible = true;
    this.sparkMesh.count = 1;
    for (const slot of this.explosions) slot.group.visible = true;
    try {
      renderer.compile(this.scene, camera);
    } catch {
      // Best effort only.
    }
    for (const slot of this.explosions) slot.group.visible = false;
    this.tracerLines.visible = tracerWasVisible;
    this.sparkMesh.visible = sparkWasVisible;
    this.sparkMesh.count = sparkCount;
  }

  // ----- Tracers -----

  addTracer(start: THREE.Vector3, end: THREE.Vector3): void {
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const dz = end.z - start.z;
    const totalLen = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (totalLen < 4) return;
    const inv = 1 / totalLen;

    const slot = this.tracers[this.tracerCursor];
    this.tracerCursor = (this.tracerCursor + 1) % MAX_TRACERS;

    // Offset slightly forward from barrel to avoid visual clutter near camera
    const startOffset = Math.min(26, totalLen * 0.25);

    slot.active = true;
    slot.age = 0;
    slot.maxAge = 0.06;
    slot.sx = start.x + dx * inv * startOffset;
    slot.sy = start.y + dy * inv * startOffset;
    slot.sz = start.z + dz * inv * startOffset;
    slot.ex = end.x;
    slot.ey = end.y;
    slot.ez = end.z;
    _col.setHex(Math.random() > 0.35 ? 0xffcb57 : 0xff9b32);
    slot.r = _col.r;
    slot.g = _col.g;
    slot.b = _col.b;
  }

  // ----- Sparks -----

  private spawnSpark(
    pos: THREE.Vector3,
    vx: number,
    vy: number,
    vz: number,
    hex: number,
    maxAge: number,
    baseScale: number,
    gravityScale: number
  ): void {
    const s = this.sparks[this.sparkCursor];
    this.sparkCursor = (this.sparkCursor + 1) % MAX_SPARKS;
    s.active = true;
    s.age = 0;
    s.maxAge = maxAge;
    s.baseScale = baseScale;
    s.gravityScale = gravityScale;
    s.px = pos.x;
    s.py = pos.y;
    s.pz = pos.z;
    s.vx = vx;
    s.vy = vy;
    s.vz = vz;
    _euler.set(Math.random() * 6.28, Math.random() * 6.28, Math.random() * 6.28);
    _quat.setFromEuler(_euler);
    s.qx = _quat.x;
    s.qy = _quat.y;
    s.qz = _quat.z;
    s.qw = _quat.w;
    _col.setHex(hex);
    s.r = _col.r;
    s.g = _col.g;
    s.b = _col.b;
  }

  addImpact(pos: THREE.Vector3, isEnemy: boolean): void {
    const count = isEnemy ? 4 : 5;
    for (let i = 0; i < count; i++) {
      const speed = isEnemy ? 85 + Math.random() * 125 : 70 + Math.random() * 140;
      const theta = Math.random() * Math.PI * 2;
      const phi = (Math.random() - 0.35) * Math.PI * 0.8;
      const cp = Math.cos(phi);
      this.spawnSpark(
        pos,
        Math.cos(theta) * cp * speed,
        (Math.sin(phi) * 0.7 + 0.35) * speed,
        Math.sin(theta) * cp * speed,
        isEnemy ? (i === 0 ? 0xfff2a6 : 0xff9f38) : i < 2 ? 0xffe484 : 0xcbc4b8,
        isEnemy ? 0.14 + Math.random() * 0.08 : 0.18 + Math.random() * 0.12,
        isEnemy ? 2.2 + Math.random() * 1.6 : 1.8 + Math.random() * 1.8,
        isEnemy ? 0.45 : 0.9
      );
    }
  }

  addExplosion(pos: THREE.Vector3, radius: number): void {
    const slot = this.explosions[this.explosionCursor];
    this.explosionCursor = (this.explosionCursor + 1) % MAX_EXPLOSIONS;

    slot.active = true;
    slot.age = 0;
    slot.maxAge = 0.38;
    slot.maxRadius = Math.max(30, radius * 0.82);

    slot.group.position.copy(pos);
    slot.group.visible = true;
    slot.group.updateMatrix();

    slot.coreMesh.scale.setScalar(8);
    slot.outerMesh.scale.setScalar(12);
    slot.ringMesh.scale.setScalar(14);
    slot.coreMat.opacity = 0.95;
    slot.outerMat.opacity = 0.82;
    slot.ringMat.opacity = 0.9;

    // Burst extra fiery sparks outward
    for (let i = 0; i < 8; i++) {
      const speed = 160 + Math.random() * 220;
      const a = Math.random() * Math.PI * 2;
      const elev = Math.random() * 1.1;
      const ce = Math.cos(elev);
      this.spawnSpark(
        pos,
        Math.cos(a) * ce * speed,
        Math.sin(elev) * speed + 70,
        Math.sin(a) * ce * speed,
        i % 2 === 0 ? 0xffb84d : 0xff5e1a,
        0.25 + Math.random() * 0.2,
        3.2 + Math.random() * 2.5,
        0.65
      );
    }
  }

  // ----- Damage numbers -----

  addDamageNumber(
    enemyId: number,
    amount: number,
    headPos: THREE.Vector3,
    batching: boolean
  ): void {
    const rounded = Math.max(1, Math.round(amount));

    if (batching) {
      for (let i = this.damageNumbers.length - 1; i >= 0; i--) {
        const item = this.damageNumbers[i];
        if (item.enemyId === enemyId && item.age <= BATCH_WINDOW_SEC) {
          item.amount += rounded;
          // Refresh fade timer slightly so sustained tracking stays crisp
          item.age = Math.min(item.age, 0.14);
          item.worldPos.copy(headPos);
          return;
        }
      }
    }

    // Cap list length defensively (recycle oldest)
    if (this.damageNumbers.length >= MAX_DAMAGE_NUMBERS) {
      const oldest = this.damageNumbers.shift();
      if (oldest) this.damageNumberPool.push(oldest);
    }

    const item =
      this.damageNumberPool.pop() ??
      ({
        id: 0,
        enemyId: 0,
        amount: 0,
        worldPos: new THREE.Vector3(),
        age: 0,
        maxAge: DAMAGE_NUM_LIFETIME,
      } as DamageNumberItem);
    item.id = this.nextDamageId++;
    item.enemyId = enemyId;
    item.amount = rounded;
    item.worldPos.copy(headPos);
    item.age = 0;
    item.maxAge = DAMAGE_NUM_LIFETIME;
    this.damageNumbers.push(item);
  }

  // ----- Update -----

  update(dt: number): void {
    const clampedDt = Math.min(dt, 0.1);

    // Tracers -> rebuild compact vertex buffer in place
    {
      let n = 0;
      const posArr = this.tracerPos;
      const colArr = this.tracerColor;
      for (let i = 0; i < MAX_TRACERS; i++) {
        const slot = this.tracers[i];
        if (!slot.active) continue;
        slot.age += clampedDt;
        if (slot.age >= slot.maxAge) {
          slot.active = false;
          continue;
        }
        const fade = 1 - slot.age / slot.maxAge;
        const o = n * 6;
        posArr[o] = slot.sx;
        posArr[o + 1] = slot.sy;
        posArr[o + 2] = slot.sz;
        posArr[o + 3] = slot.ex;
        posArr[o + 4] = slot.ey;
        posArr[o + 5] = slot.ez;
        // Additive blending: darker == more transparent. Tail dim, head bright.
        const tail = fade * TRACER_TAIL_BRIGHTNESS;
        colArr[o] = slot.r * tail;
        colArr[o + 1] = slot.g * tail;
        colArr[o + 2] = slot.b * tail;
        colArr[o + 3] = slot.r * fade;
        colArr[o + 4] = slot.g * fade;
        colArr[o + 5] = slot.b * fade;
        n++;
      }
      const prev = this.tracerGeo.drawRange.count;
      this.tracerGeo.setDrawRange(0, n * 2);
      this.tracerLines.visible = n > 0;
      if (n > 0 || prev > 0) {
        this.tracerPosAttr.needsUpdate = true;
        this.tracerColorAttr.needsUpdate = true;
      }
    }

    // Sparks -> compact instance buffer in place
    {
      let n = 0;
      const colAttr = this.sparkMesh.instanceColor as THREE.InstancedBufferAttribute;
      const colArr = colAttr.array as Float32Array;
      for (let i = 0; i < MAX_SPARKS; i++) {
        const s = this.sparks[i];
        if (!s.active) continue;
        s.age += clampedDt;
        if (s.age >= s.maxAge) {
          s.active = false;
          continue;
        }
        const t = s.age / s.maxAge;
        s.vy -= 520 * s.gravityScale * clampedDt;
        s.px += s.vx * clampedDt;
        s.py += s.vy * clampedDt;
        s.pz += s.vz * clampedDt;

        _pos.set(s.px, s.py, s.pz);
        _quat.set(s.qx, s.qy, s.qz, s.qw);
        // Normal blending: fade by shrinking toward zero (no per-instance alpha needed)
        _scale.setScalar(s.baseScale * (1 - t * t * 0.96));
        _m4.compose(_pos, _quat, _scale);
        this.sparkMesh.setMatrixAt(n, _m4);

        const co = n * 3;
        colArr[co] = s.r;
        colArr[co + 1] = s.g;
        colArr[co + 2] = s.b;
        n++;
      }
      this.sparkMesh.count = n;
      this.sparkMesh.visible = n > 0;
      if (n > 0) {
        this.sparkMesh.instanceMatrix.needsUpdate = true;
        colAttr.needsUpdate = true;
      }
    }

    // Explosions
    for (let i = 0; i < MAX_EXPLOSIONS; i++) {
      const slot = this.explosions[i];
      if (!slot.active) continue;
      slot.age += clampedDt;
      if (slot.age >= slot.maxAge) {
        slot.active = false;
        slot.group.visible = false;
      } else {
        const t = slot.age / slot.maxAge;
        const easeOut = 1 - (1 - t) * (1 - t) * (1 - t);
        const outerR = slot.maxRadius * (0.2 + 0.8 * easeOut);
        const coreR = slot.maxRadius * (0.14 + 0.45 * easeOut) * (1 - t * 0.45);
        const ringR = slot.maxRadius * (0.25 + 1.05 * easeOut);

        slot.outerMesh.scale.setScalar(outerR);
        slot.coreMesh.scale.setScalar(Math.max(1, coreR));
        slot.ringMesh.scale.setScalar(ringR);

        slot.outerMat.opacity = 0.78 * (1 - t) * (1 - t * 0.3);
        slot.coreMat.opacity = Math.max(0, 0.95 * (1 - t * 1.45));
        slot.ringMat.opacity = 0.85 * (1 - t);
      }
    }

    // Floating combat damage numbers
    for (let i = this.damageNumbers.length - 1; i >= 0; i--) {
      const item = this.damageNumbers[i];
      item.age += clampedDt;
      item.worldPos.y += 28 * clampedDt;
      if (item.age >= item.maxAge) {
        this.damageNumbers.splice(i, 1);
        this.damageNumberPool.push(item);
      }
    }
  }

  getDamageNumbers(): DamageNumberItem[] {
    return this.damageNumbers;
  }

  reset(): void {
    for (const slot of this.tracers) slot.active = false;
    for (const s of this.sparks) s.active = false;
    for (const slot of this.explosions) {
      slot.active = false;
      slot.group.visible = false;
    }
    this.tracerGeo.setDrawRange(0, 0);
    this.tracerLines.visible = false;
    this.sparkMesh.count = 0;
    this.sparkMesh.visible = false;
    while (this.damageNumbers.length > 0) {
      this.damageNumberPool.push(this.damageNumbers.pop() as DamageNumberItem);
    }
  }

  dispose(): void {
    this.reset();
    this.tracerMat.dispose();
    this.sparkMat.dispose();
    for (const slot of this.explosions) {
      slot.coreMat.dispose();
      slot.outerMat.dispose();
      slot.ringMat.dispose();
    }
    this.tracerGeo.dispose();
    this.sparkMesh.dispose();
    this.sparkGeo.dispose();
    this.sphereGeo.dispose();
    this.ringGeo.dispose();
    this.scene.remove(this.root);
  }
}

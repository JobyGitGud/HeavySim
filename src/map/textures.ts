import * as THREE from 'three';

export interface ArenaTextureSet {
  desertGround: THREE.CanvasTexture;
  concrete: THREE.CanvasTexture;
  concreteWall: THREE.CanvasTexture;
  redBarnMetal: THREE.CanvasTexture;
  woodPlanks: THREE.CanvasTexture;
  hazardStripes: THREE.CanvasTexture;
  containerMustard: THREE.CanvasTexture;
  containerSlate: THREE.CanvasTexture;
  darkSteel: THREE.CanvasTexture;
  hvacMetal: THREE.CanvasTexture;
  exitSign: THREE.CanvasTexture;
  resupplyLocker: THREE.CanvasTexture;
  contactAo: THREE.CanvasTexture;
  capturePointEmblem: THREE.CanvasTexture;
  dispose(): void;
}

function createRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeCanvas(
  w = 512,
  h = w
): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to acquire 2D context for procedural arena texture');
  }
  return { canvas, ctx };
}

function finalizeTexture(
  canvas: HTMLCanvasElement,
  repeat = true,
  anisotropy = 8,
  srgb = true
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.anisotropy = anisotropy;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.needsUpdate = true;
  return tex;
}

export function cloneRepeatedTexture(
  source: THREE.CanvasTexture,
  repeatX: number,
  repeatY: number
): THREE.CanvasTexture {
  const cloned = source.clone();
  cloned.wrapS = THREE.RepeatWrapping;
  cloned.wrapT = THREE.RepeatWrapping;
  cloned.repeat.set(repeatX, repeatY);
  cloned.colorSpace = source.colorSpace;
  cloned.anisotropy = source.anisotropy;
  cloned.needsUpdate = true;
  return cloned;
}

export function createDesertGroundTexture(): THREE.CanvasTexture {
  const size = 512;
  const { canvas, ctx } = makeCanvas(size);
  const rand = createRng(104729);

  ctx.fillStyle = '#b47f56';
  ctx.fillRect(0, 0, size, size);

  for (let i = 0; i < 64; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const rx = 48 + rand() * 118;
    const ry = 28 + rand() * 72;
    const tone = rand();
    const color =
      tone < 0.35
        ? 'rgba(214, 165, 118, 0.2)'
        : tone < 0.72
          ? 'rgba(128, 76, 48, 0.2)'
          : 'rgba(178, 118, 76, 0.16)';

    for (const ox of [-size, 0, size]) {
      for (const oy of [-size, 0, size]) {
        const px = x + ox;
        const py = y + oy;
        if (px + rx < 0 || px - rx > size || py + ry < 0 || py - ry > size) continue;
        const grad = ctx.createRadialGradient(px, py, 2, px, py, rx);
        grad.addColorStop(0, color);
        grad.addColorStop(1, 'rgba(180, 127, 86, 0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.ellipse(px, py, rx, ry, rand() * Math.PI, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  for (let i = 0; i < 240; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const len = 14 + rand() * 44;
    ctx.strokeStyle = rand() > 0.5 ? 'rgba(178, 166, 146, 0.1)' : 'rgba(72, 64, 54, 0.13)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + len, y + (rand() - 0.5) * 10);
    ctx.stroke();
  }

  for (let i = 0; i < 900; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 0.7 + rand() * 1.9;
    ctx.fillStyle = rand() > 0.45 ? 'rgba(68, 60, 52, 0.2)' : 'rgba(188, 178, 160, 0.18)';
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  return finalizeTexture(canvas, true);
}

export function createConcreteTexture(): THREE.CanvasTexture {
  const size = 512;
  const { canvas, ctx } = makeCanvas(size);
  const rand = createRng(22931);

  ctx.fillStyle = '#a49581';
  ctx.fillRect(0, 0, size, size);

  for (let i = 0; i < 110; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 24 + rand() * 96;
    const pick = rand();
    const tint =
      pick < 0.36
        ? 'rgba(164, 156, 142, 0.14)'
        : pick < 0.72
          ? 'rgba(84, 78, 70, 0.16)'
          : 'rgba(116, 102, 84, 0.13)';
    for (const ox of [-size, 0, size]) {
      for (const oy of [-size, 0, size]) {
        const px = x + ox;
        const py = y + oy;
        if (px + r < 0 || px - r > size || py + r < 0 || py - r > size) continue;
        const grad = ctx.createRadialGradient(px, py, 2, px, py, r);
        grad.addColorStop(0, tint);
        grad.addColorStop(1, 'rgba(139, 132, 121, 0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(px, py, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  for (let i = 0; i < 18; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const rx = 12 + rand() * 34;
    const ry = 8 + rand() * 22;
    const g = ctx.createRadialGradient(x, y, 1, x, y, rx);
    g.addColorStop(0, 'rgba(56, 51, 45, 0.16)');
    g.addColorStop(1, 'rgba(56, 51, 45, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, rand() * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }

  for (let i = 0; i < 950; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const s = 0.8 + rand() * 1.9;
    ctx.fillStyle = rand() > 0.5 ? 'rgba(196, 188, 174, 0.14)' : 'rgba(64, 58, 52, 0.18)';
    ctx.fillRect(x, y, s, s);
  }

  const joints = [0, size / 2];
  for (const pos of joints) {
    ctx.fillStyle = 'rgba(46, 42, 38, 0.42)';
    ctx.fillRect(0, pos, size, 3);
    ctx.fillStyle = 'rgba(192, 184, 170, 0.22)';
    ctx.fillRect(0, pos + 3, size, 1.5);

    ctx.fillStyle = 'rgba(46, 42, 38, 0.42)';
    ctx.fillRect(pos, 0, 3, size);
    ctx.fillStyle = 'rgba(192, 184, 170, 0.22)';
    ctx.fillRect(pos + 3, 0, 1.5, size);
  }

  ctx.strokeStyle = 'rgba(48, 43, 38, 0.24)';
  ctx.lineWidth = 1;
  for (let i = 0; i < 10; i++) {
    let cx = rand() * size;
    let cy = rand() * size;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    for (let s = 0; s < 5; s++) {
      cx += (rand() - 0.5) * 26;
      cy += (rand() - 0.5) * 26;
      ctx.lineTo(cx, cy);
    }
    ctx.stroke();
  }

  return finalizeTexture(canvas, true);
}

export function createConcreteWallTexture(): THREE.CanvasTexture {
  const size = 512;
  const { canvas, ctx } = makeCanvas(size);
  const rand = createRng(61803);

  ctx.fillStyle = '#a89c89';
  ctx.fillRect(0, 0, size, size);

  for (let i = 0; i < 95; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 24 + rand() * 88;
    const g = ctx.createRadialGradient(x, y, 2, x, y, r);
    g.addColorStop(0, rand() > 0.5 ? 'rgba(168, 162, 148, 0.13)' : 'rgba(84, 78, 68, 0.15)');
    g.addColorStop(1, 'rgba(143, 137, 126, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  for (let i = 0; i < 42; i++) {
    const x = rand() * size;
    const y = rand() * size * 0.65;
    const h = 40 + rand() * 170;
    const w = 2 + rand() * 8;
    const g = ctx.createLinearGradient(x, y, x, y + h);
    g.addColorStop(0, 'rgba(72, 64, 52, 0.16)');
    g.addColorStop(1, 'rgba(72, 64, 52, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(x, y, w, h);
  }

  const cols = [0, 170, 341];
  const rows = [0, 256];
  for (const cx of cols) {
    ctx.fillStyle = 'rgba(46, 42, 36, 0.52)';
    ctx.fillRect(cx, 0, 3, size);
    ctx.fillStyle = 'rgba(196, 189, 174, 0.24)';
    ctx.fillRect(cx + 3, 0, 1.5, size);
  }
  for (const ry of rows) {
    ctx.fillStyle = 'rgba(46, 42, 36, 0.48)';
    ctx.fillRect(0, ry, size, 3);
    ctx.fillStyle = 'rgba(196, 189, 174, 0.22)';
    ctx.fillRect(0, ry + 3, size, 1.5);
  }

  for (const cx of cols) {
    for (const dx of [24, 144]) {
      for (const dy of [36, 220, 292, 476]) {
        ctx.fillStyle = 'rgba(54, 49, 44, 0.42)';
        ctx.beginPath();
        ctx.arc((cx + dx) % size, dy, 3.2, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  const bottomGrime = ctx.createLinearGradient(0, size * 0.72, 0, size);
  bottomGrime.addColorStop(0, 'rgba(58, 52, 42, 0)');
  bottomGrime.addColorStop(0.75, 'rgba(54, 48, 38, 0.22)');
  bottomGrime.addColorStop(1, 'rgba(38, 34, 28, 0.44)');
  ctx.fillStyle = bottomGrime;
  ctx.fillRect(0, size * 0.72, size, size * 0.28);

  const topShade = ctx.createLinearGradient(0, 0, 0, size * 0.18);
  topShade.addColorStop(0, 'rgba(36, 33, 30, 0.28)');
  topShade.addColorStop(1, 'rgba(36, 33, 30, 0)');
  ctx.fillStyle = topShade;
  ctx.fillRect(0, 0, size, size * 0.18);

  return finalizeTexture(canvas, true);
}

export function createRedBarnMetalTexture(): THREE.CanvasTexture {
  const size = 512;
  const { canvas, ctx } = makeCanvas(size);
  const rand = createRng(88213);

  const ribCount = 16;
  const ribW = size / ribCount;

  for (let i = 0; i < ribCount; i++) {
    const x0 = i * ribW;
    const grad = ctx.createLinearGradient(x0, 0, x0 + ribW, 0);
    grad.addColorStop(0.0, '#6e2319');
    grad.addColorStop(0.2, '#993224');
    grad.addColorStop(0.46, '#be4633');
    grad.addColorStop(0.7, '#9e3526');
    grad.addColorStop(0.9, '#76261c');
    grad.addColorStop(1.0, '#5e1d15');
    ctx.fillStyle = grad;
    ctx.fillRect(x0, 0, ribW + 0.5, size);
  }

  for (let i = 0; i < 65; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 32 + rand() * 88;
    const grad = ctx.createRadialGradient(x, y, 2, x, y, r);
    grad.addColorStop(0, rand() > 0.5 ? 'rgba(156, 126, 102, 0.11)' : 'rgba(42, 24, 20, 0.14)');
    grad.addColorStop(1, 'rgba(110, 56, 46, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  const seamY = size * 0.5;
  ctx.fillStyle = 'rgba(32, 16, 13, 0.58)';
  ctx.fillRect(0, seamY, size, 4);
  ctx.fillStyle = 'rgba(182, 124, 104, 0.22)';
  ctx.fillRect(0, seamY - 2, size, 2);

  for (let i = 0; i < ribCount; i++) {
    const cx = i * ribW + ribW * 0.45;
    ctx.fillStyle = 'rgba(38, 18, 14, 0.65)';
    ctx.beginPath();
    ctx.arc(cx, seamY - 8, 2.2, 0, Math.PI * 2);
    ctx.fill();
  }

  const dustWash = ctx.createLinearGradient(0, size * 0.72, 0, size);
  dustWash.addColorStop(0, 'rgba(72, 62, 52, 0)');
  dustWash.addColorStop(1, 'rgba(54, 46, 38, 0.34)');
  ctx.fillStyle = dustWash;
  ctx.fillRect(0, size * 0.72, size, size * 0.28);

  return finalizeTexture(canvas, true);
}

export function createWoodPlanksTexture(): THREE.CanvasTexture {
  const size = 512;
  const { canvas, ctx } = makeCanvas(size);
  const rand = createRng(54109);

  const plankCount = 6;
  const plankH = size / plankCount;
  const palette = ['#87684b', '#7d5f43', '#8f7052', '#75583e', '#826347', '#896a4d'];

  for (let p = 0; p < plankCount; p++) {
    const y0 = p * plankH;
    ctx.fillStyle = palette[p % palette.length];
    ctx.fillRect(0, y0, size, plankH);

    const grad = ctx.createLinearGradient(0, y0, 0, y0 + plankH);
    grad.addColorStop(0, 'rgba(210, 182, 142, 0.12)');
    grad.addColorStop(0.5, 'rgba(0, 0, 0, 0)');
    grad.addColorStop(1, 'rgba(42, 26, 14, 0.2)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, y0, size, plankH);

    for (let g = 0; g < 18; g++) {
      const gy = y0 + 4 + rand() * (plankH - 8);
      ctx.strokeStyle = rand() > 0.45 ? 'rgba(58, 38, 22, 0.18)' : 'rgba(198, 166, 126, 0.12)';
      ctx.lineWidth = 1 + rand() * 2;
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.bezierCurveTo(
        size * 0.33,
        gy + (rand() - 0.5) * 6,
        size * 0.66,
        gy + (rand() - 0.5) * 6,
        size,
        gy
      );
      ctx.stroke();
    }

    ctx.fillStyle = 'rgba(38, 24, 14, 0.7)';
    ctx.fillRect(0, y0, size, 3);

    const jointX = ((p * 173 + 90) % (size - 64)) + 32;
    ctx.fillStyle = 'rgba(38, 24, 14, 0.55)';
    ctx.fillRect(jointX, y0, 2.5, plankH);
  }

  ctx.strokeStyle = 'rgba(44, 30, 18, 0.4)';
  ctx.lineWidth = 12;
  ctx.strokeRect(6, 6, size - 12, size - 12);

  return finalizeTexture(canvas, true);
}

export function createHazardStripesTexture(): THREE.CanvasTexture {
  const size = 256;
  const { canvas, ctx } = makeCanvas(size);
  const rand = createRng(77311);

  ctx.fillStyle = '#e0a426';
  ctx.fillRect(0, 0, size, size);

  ctx.fillStyle = '#1f1b18';
  const period = 56;
  const stripeW = 26;
  for (let offset = -size; offset < size * 2; offset += period) {
    ctx.beginPath();
    ctx.moveTo(offset, 0);
    ctx.lineTo(offset + stripeW, 0);
    ctx.lineTo(offset + stripeW - size, size);
    ctx.lineTo(offset - size, size);
    ctx.closePath();
    ctx.fill();
  }

  for (let i = 0; i < 240; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const w = 2 + rand() * 7;
    const h = 1 + rand() * 4;
    ctx.fillStyle = rand() > 0.45 ? 'rgba(98, 90, 78, 0.24)' : 'rgba(44, 38, 32, 0.22)';
    ctx.fillRect(x, y, w, h);
  }

  return finalizeTexture(canvas, true);
}

export function createContainerTexture(
  baseHex: string,
  shadowHex: string,
  highlightHex: string,
  seed = 31337
): THREE.CanvasTexture {
  const size = 512;
  const { canvas, ctx } = makeCanvas(size);
  const rand = createRng(seed);

  ctx.fillStyle = baseHex;
  ctx.fillRect(0, 0, size, size);

  const railH = 42;
  ctx.fillStyle = shadowHex;
  ctx.fillRect(0, 0, size, railH);
  ctx.fillRect(0, size - railH, size, railH);
  ctx.fillStyle = highlightHex;
  ctx.fillRect(0, railH, size, 3);
  ctx.fillRect(0, size - railH - 3, size, 3);

  const ribs = 12;
  const ribW = size / ribs;
  for (let i = 0; i < ribs; i++) {
    const x0 = i * ribW;
    const grad = ctx.createLinearGradient(x0, 0, x0 + ribW, 0);
    grad.addColorStop(0.0, shadowHex);
    grad.addColorStop(0.22, baseHex);
    grad.addColorStop(0.48, highlightHex);
    grad.addColorStop(0.74, baseHex);
    grad.addColorStop(1.0, shadowHex);
    ctx.fillStyle = grad;
    ctx.fillRect(x0, railH + 3, ribW + 0.5, size - (railH + 3) * 2);
  }

  const dust = ctx.createLinearGradient(0, size * 0.62, 0, size);
  dust.addColorStop(0, 'rgba(94, 84, 70, 0)');
  dust.addColorStop(1, 'rgba(68, 60, 50, 0.36)');
  ctx.fillStyle = dust;
  ctx.fillRect(0, size * 0.62, size, size * 0.38);

  for (let i = 0; i < 140; i++) {
    const x = rand() * size;
    const y = rand() * size;
    ctx.fillStyle = 'rgba(42, 38, 34, 0.16)';
    ctx.fillRect(x, y, 2 + rand() * 5, 1 + rand() * 3);
  }

  return finalizeTexture(canvas, true);
}

export function createDarkSteelTexture(): THREE.CanvasTexture {
  const size = 256;
  const { canvas, ctx } = makeCanvas(size);
  const rand = createRng(99103);

  ctx.fillStyle = '#474542';
  ctx.fillRect(0, 0, size, size);

  for (let i = 0; i < 90; i++) {
    const y = rand() * size;
    ctx.strokeStyle = rand() > 0.5 ? 'rgba(96, 92, 86, 0.2)' : 'rgba(32, 30, 28, 0.24)';
    ctx.lineWidth = 1 + rand() * 2;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(size, y);
    ctx.stroke();
  }

  ctx.fillStyle = 'rgba(24, 22, 20, 0.52)';
  ctx.fillRect(0, 0, size, 3);
  ctx.fillRect(0, size / 2, size, 2);

  for (let bx = 24; bx < size; bx += 48) {
    ctx.fillStyle = 'rgba(28, 26, 24, 0.65)';
    ctx.beginPath();
    ctx.arc(bx, 16, 3, 0, Math.PI * 2);
    ctx.fill();
  }

  return finalizeTexture(canvas, true);
}

export function createHvacMetalTexture(): THREE.CanvasTexture {
  const size = 256;
  const { canvas, ctx } = makeCanvas(size);
  const rand = createRng(33409);

  ctx.fillStyle = '#8b877f';
  ctx.fillRect(0, 0, size, size);

  for (let i = 0; i < 70; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 18 + rand() * 54;
    const g = ctx.createRadialGradient(x, y, 2, x, y, r);
    g.addColorStop(0, rand() > 0.5 ? 'rgba(176, 172, 164, 0.14)' : 'rgba(84, 80, 74, 0.16)');
    g.addColorStop(1, 'rgba(139, 135, 127, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.strokeStyle = 'rgba(54, 50, 46, 0.55)';
  ctx.lineWidth = 3;
  ctx.strokeRect(2, 2, size - 4, size - 4);
  ctx.strokeStyle = 'rgba(198, 194, 186, 0.25)';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(5, 5, size - 10, size - 10);

  ctx.strokeStyle = 'rgba(58, 54, 48, 0.22)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(8, 8);
  ctx.lineTo(size - 8, size - 8);
  ctx.moveTo(size - 8, 8);
  ctx.lineTo(8, size - 8);
  ctx.stroke();

  return finalizeTexture(canvas, true);
}

export function createExitSignTexture(): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(256, 96);

  ctx.fillStyle = '#252828';
  ctx.fillRect(0, 0, 256, 96);

  ctx.fillStyle = '#2e5d56';
  ctx.fillRect(10, 10, 236, 76);

  const glow = ctx.createRadialGradient(128, 48, 8, 128, 48, 118);
  glow.addColorStop(0, 'rgba(190, 248, 232, 0.45)');
  glow.addColorStop(1, 'rgba(46, 93, 86, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(10, 10, 236, 76);

  ctx.fillStyle = '#e8fff7';
  ctx.font = 'bold 42px "Arial Narrow", Impact, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('EXIT ↓', 128, 50);

  ctx.strokeStyle = '#181a1a';
  ctx.lineWidth = 8;
  ctx.strokeRect(4, 4, 248, 88);

  return finalizeTexture(canvas, false);
}

export function createResupplyLockerTexture(): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(256, 384);
  const rand = createRng(91204);

  ctx.fillStyle = '#8b8882';
  ctx.fillRect(0, 0, 256, 384);

  for (let i = 0; i < 60; i++) {
    const x = rand() * 256;
    const y = rand() * 384;
    const r = 14 + rand() * 44;
    const g = ctx.createRadialGradient(x, y, 2, x, y, r);
    g.addColorStop(0, rand() > 0.5 ? 'rgba(176, 172, 166, 0.14)' : 'rgba(66, 62, 58, 0.15)');
    g.addColorStop(1, 'rgba(139, 136, 130, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.strokeStyle = '#3c3a37';
  ctx.lineWidth = 6;
  ctx.strokeRect(8, 8, 240, 368);

  ctx.fillStyle = '#33312e';
  ctx.fillRect(126, 8, 4, 368);

  for (const cx of [68, 188]) {
    ctx.fillStyle = '#2d2b29';
    ctx.beginPath();
    ctx.arc(cx, 128, 36, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#cbc5b8';
    ctx.beginPath();
    ctx.arc(cx, 128, 31, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.fillStyle = '#2e2b28';
  for (const ox of [-11, 0, 11]) {
    ctx.fillRect(68 + ox - 3.5, 114, 7, 26);
    ctx.beginPath();
    ctx.arc(68 + ox, 114, 3.5, Math.PI, 0);
    ctx.fill();
  }

  ctx.fillStyle = '#9c2c24';
  ctx.fillRect(181, 108, 14, 40);
  ctx.fillRect(168, 121, 40, 14);

  ctx.fillStyle = '#252321';
  ctx.fillRect(106, 204, 10, 38);
  ctx.fillRect(140, 204, 10, 38);

  const bottom = ctx.createLinearGradient(0, 310, 0, 384);
  bottom.addColorStop(0, 'rgba(38, 35, 30, 0)');
  bottom.addColorStop(1, 'rgba(38, 35, 30, 0.36)');
  ctx.fillStyle = bottom;
  ctx.fillRect(0, 310, 256, 74);

  return finalizeTexture(canvas, false);
}

export function createContactAoTexture(): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(64, 64);
  const g = ctx.createLinearGradient(0, 0, 0, 64);
  g.addColorStop(0, 'rgba(18, 15, 12, 0.56)');
  g.addColorStop(0.42, 'rgba(18, 15, 12, 0.22)');
  g.addColorStop(1, 'rgba(18, 15, 12, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  return finalizeTexture(canvas, false, 4, false);
}

export function createCapturePointEmblemTexture(): THREE.CanvasTexture {
  const size = 512;
  const { canvas, ctx } = makeCanvas(size);
  const cx = size / 2;
  const cy = size / 2;

  ctx.clearRect(0, 0, size, size);

  ctx.beginPath();
  ctx.arc(cx, cy, 246, 0, Math.PI * 2);
  ctx.fillStyle = '#3b3936';
  ctx.fill();

  const plateGrad = ctx.createRadialGradient(cx, cy, 24, cx, cy, 230);
  plateGrad.addColorStop(0, '#5a5650');
  plateGrad.addColorStop(0.72, '#4a4742');
  plateGrad.addColorStop(1, '#34322e');
  ctx.beginPath();
  ctx.arc(cx, cy, 230, 0, Math.PI * 2);
  ctx.fillStyle = plateGrad;
  ctx.fill();

  const ticks = 24;
  for (let i = 0; i < ticks; i++) {
    const a0 = (i / ticks) * Math.PI * 2;
    const a1 = ((i + 0.48) / ticks) * Math.PI * 2;
    ctx.beginPath();
    ctx.arc(cx, cy, 212, a0, a1);
    ctx.strokeStyle = i % 2 === 0 ? '#a97b2c' : '#262422';
    ctx.lineWidth = 10;
    ctx.stroke();
  }

  ctx.beginPath();
  ctx.arc(cx, cy, 174, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(202, 118, 66, 0.65)';
  ctx.lineWidth = 12;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(cx, cy, 168, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(235, 198, 146, 0.72)';
  ctx.lineWidth = 3;
  ctx.stroke();

  ctx.save();
  ctx.translate(cx, cy);
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const angle = (i / 6) * Math.PI * 2 - Math.PI / 6;
    const px = Math.cos(angle) * 144;
    const py = Math.sin(angle) * 144;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fillStyle = '#312c28';
  ctx.fill();
  ctx.strokeStyle = '#c88c42';
  ctx.lineWidth = 6;
  ctx.stroke();

  const barrelRingRadius = 88;
  const barrelRadius = 29;
  for (let i = 0; i < 6; i++) {
    const angle = (i / 6) * Math.PI * 2;
    const bx = Math.cos(angle) * barrelRingRadius;
    const by = Math.sin(angle) * barrelRingRadius;

    ctx.beginPath();
    ctx.arc(bx, by, barrelRadius + 5, 0, Math.PI * 2);
    ctx.fillStyle = '#7c3d2e';
    ctx.fill();
    ctx.strokeStyle = '#d8b482';
    ctx.lineWidth = 3;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(bx, by, barrelRadius - 7, 0, Math.PI * 2);
    ctx.fillStyle = '#1b1815';
    ctx.fill();
  }
  ctx.restore();

  const coreGrad = ctx.createRadialGradient(cx, cy, 4, cx, cy, 46);
  coreGrad.addColorStop(0, '#c8b498');
  coreGrad.addColorStop(0.55, '#8c6244');
  coreGrad.addColorStop(1, '#483b32');
  ctx.beginPath();
  ctx.arc(cx, cy, 44, 0, Math.PI * 2);
  ctx.fillStyle = coreGrad;
  ctx.fill();

  return finalizeTexture(canvas, false);
}

export function createArenaTextures(): ArenaTextureSet {
  const desertGround = createDesertGroundTexture();
  const concrete = createConcreteTexture();
  const concreteWall = createConcreteWallTexture();
  const redBarnMetal = createRedBarnMetalTexture();
  const woodPlanks = createWoodPlanksTexture();
  const hazardStripes = createHazardStripesTexture();
  const containerMustard = createContainerTexture('#bb8a35', '#875f1f', '#d9a448', 4101);
  const containerSlate = createContainerTexture('#4e6880', '#364b5f', '#67849e', 4102);
  const darkSteel = createDarkSteelTexture();
  const hvacMetal = createHvacMetalTexture();
  const exitSign = createExitSignTexture();
  const resupplyLocker = createResupplyLockerTexture();
  const contactAo = createContactAoTexture();
  const capturePointEmblem = createCapturePointEmblemTexture();

  return {
    desertGround,
    concrete,
    concreteWall,
    redBarnMetal,
    woodPlanks,
    hazardStripes,
    containerMustard,
    containerSlate,
    darkSteel,
    hvacMetal,
    exitSign,
    resupplyLocker,
    contactAo,
    capturePointEmblem,
    dispose() {
      desertGround.dispose();
      concrete.dispose();
      concreteWall.dispose();
      redBarnMetal.dispose();
      woodPlanks.dispose();
      hazardStripes.dispose();
      containerMustard.dispose();
      containerSlate.dispose();
      darkSteel.dispose();
      hvacMetal.dispose();
      exitSign.dispose();
      resupplyLocker.dispose();
      contactAo.dispose();
      capturePointEmblem.dispose();
    },
  };
}

import * as THREE from 'three';

export interface ArenaTextureSet {
  desertGround: THREE.CanvasTexture;
  concrete: THREE.CanvasTexture;
  redBarnMetal: THREE.CanvasTexture;
  woodPlanks: THREE.CanvasTexture;
  hazardStripes: THREE.CanvasTexture;
  containerMustard: THREE.CanvasTexture;
  containerSlate: THREE.CanvasTexture;
  darkSteel: THREE.CanvasTexture;
  capturePointEmblem: THREE.CanvasTexture;
  dispose(): void;
}

/** Deterministic fast PRNG (Mulberry32) so textures look crisp & consistent every load */
function createRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeCanvas(size = 512): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to acquire 2D context for procedural TF2 texture');
  }
  return { canvas, ctx };
}

function finalizeTexture(
  canvas: HTMLCanvasElement,
  repeat = true,
  anisotropy = 8
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.anisotropy = anisotropy;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Create a lightweight cloned CanvasTexture sharing the underlying bitmap
 * with custom UV tiling repeat for world-scale material mapping.
 */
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

/**
 * Warm Dustbowl / Badlands ochre-terracotta packed earth with painterly
 * tonal patches and soft dirt grain. Low visual clutter so BLU silhouettes pop.
 */
export function createDesertGroundTexture(): THREE.CanvasTexture {
  const size = 512;
  const { canvas, ctx } = makeCanvas(size);
  const rand = createRng(104729);

  // Warm terracotta-ochre base
  ctx.fillStyle = '#b4875c';
  ctx.fillRect(0, 0, size, size);

  // Soft painterly wind-swept bands (wrapped seamlessly across edges)
  for (let i = 0; i < 42; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const rx = 55 + rand() * 110;
    const ry = 22 + rand() * 48;
    const tone = rand();
    const color =
      tone < 0.35
        ? 'rgba(196, 152, 106, 0.16)'
        : tone < 0.7
          ? 'rgba(148, 102, 64, 0.14)'
          : 'rgba(176, 124, 80, 0.13)';

    for (const ox of [-size, 0, size]) {
      for (const oy of [-size, 0, size]) {
        const px = x + ox;
        const py = y + oy;
        if (px + rx < 0 || px - rx > size || py + ry < 0 || py - ry > size) continue;
        const grad = ctx.createRadialGradient(px, py, 2, px, py, rx);
        grad.addColorStop(0, color);
        grad.addColorStop(1, 'rgba(180, 135, 92, 0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.ellipse(px, py, rx, ry, 0.15, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  // Subtle compressed dirt streaks
  ctx.lineWidth = 2;
  for (let i = 0; i < 120; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const len = 18 + rand() * 46;
    ctx.strokeStyle = rand() > 0.5 ? 'rgba(214, 174, 126, 0.12)' : 'rgba(125, 84, 52, 0.12)';
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + len, y + (rand() - 0.5) * 6);
    ctx.stroke();
  }

  // Gentle pebble & sand grain specks
  for (let i = 0; i < 650; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 0.8 + rand() * 2.1;
    ctx.fillStyle =
      rand() > 0.45 ? 'rgba(116, 78, 48, 0.22)' : 'rgba(222, 186, 142, 0.2)';
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  return finalizeTexture(canvas, true);
}

/**
 * Industrial warm-tinted poured concrete slab with crisp expansion joints,
 * subtle bevel shading, and light TF2 Foundry weathering.
 */
export function createConcreteTexture(): THREE.CanvasTexture {
  const size = 512;
  const { canvas, ctx } = makeCanvas(size);
  const rand = createRng(22931);

  ctx.fillStyle = '#978f83';
  ctx.fillRect(0, 0, size, size);

  // Soft trowel blotches
  for (let i = 0; i < 65; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 30 + rand() * 85;
    const light = rand() > 0.5;
    const grad = ctx.createRadialGradient(x, y, 2, x, y, r);
    grad.addColorStop(0, light ? 'rgba(176, 169, 158, 0.14)' : 'rgba(114, 107, 97, 0.13)');
    grad.addColorStop(1, 'rgba(151, 143, 131, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // Fine aggregate speckles
  for (let i = 0; i < 520; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const s = 1 + rand() * 1.8;
    ctx.fillStyle = rand() > 0.5 ? 'rgba(205, 198, 186, 0.16)' : 'rgba(84, 78, 70, 0.16)';
    ctx.fillRect(x, y, s, s);
  }

  // 2x2 slab expansion joints with recessed dark groove & warm sun bevel
  const joints = [0, size / 2];
  for (const pos of joints) {
    // Horizontal joint
    ctx.fillStyle = 'rgba(54, 49, 44, 0.62)';
    ctx.fillRect(0, pos, size, 4);
    ctx.fillStyle = 'rgba(210, 202, 188, 0.38)';
    ctx.fillRect(0, pos + 4, size, 2);

    // Vertical joint
    ctx.fillStyle = 'rgba(54, 49, 44, 0.62)';
    ctx.fillRect(pos, 0, 4, size);
    ctx.fillStyle = 'rgba(210, 202, 188, 0.38)';
    ctx.fillRect(pos + 4, 0, 2, size);
  }

  // Subtle corner tie-form dimples
  const offsets = [26, size / 2 - 26, size / 2 + 26, size - 26];
  for (const ox of offsets) {
    for (const oy of offsets) {
      ctx.fillStyle = 'rgba(68, 63, 57, 0.32)';
      ctx.beginPath();
      ctx.arc(ox, oy, 3, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  return finalizeTexture(canvas, true);
}

/**
 * Classic TF2 RED-team corrugated barn steel siding (#8f3728 / #a24130)
 * with crisp vertical ribs, subtle horizontal overlap seam, and rivets.
 */
export function createRedBarnMetalTexture(): THREE.CanvasTexture {
  const size = 512;
  const { canvas, ctx } = makeCanvas(size);
  const rand = createRng(88213);

  const ribCount = 16;
  const ribW = size / ribCount;

  // Vertical corrugated flutes
  for (let i = 0; i < ribCount; i++) {
    const x0 = i * ribW;
    const grad = ctx.createLinearGradient(x0, 0, x0 + ribW, 0);
    grad.addColorStop(0.0, '#72281c');
    grad.addColorStop(0.18, '#8f3728');
    grad.addColorStop(0.45, '#ae4936');
    grad.addColorStop(0.68, '#9b3d2c');
    grad.addColorStop(0.88, '#7a2b1e');
    grad.addColorStop(1.0, '#6a2419');
    ctx.fillStyle = grad;
    ctx.fillRect(x0, 0, ribW + 0.5, size);
  }

  // Subtle painterly sun-fading & warm dust wash
  for (let i = 0; i < 45; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 35 + rand() * 80;
    const grad = ctx.createRadialGradient(x, y, 2, x, y, r);
    grad.addColorStop(0, rand() > 0.5 ? 'rgba(195, 118, 84, 0.08)' : 'rgba(64, 22, 16, 0.08)');
    grad.addColorStop(1, 'rgba(143, 55, 40, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // Horizontal metal sheet overlap seam at mid-height
  const seamY = size * 0.5;
  ctx.fillStyle = 'rgba(42, 14, 10, 0.55)';
  ctx.fillRect(0, seamY, size, 4);
  ctx.fillStyle = 'rgba(220, 128, 102, 0.25)';
  ctx.fillRect(0, seamY - 2, size, 2);

  // Subtle rivets along horizontal lap seam
  for (let i = 0; i < ribCount; i++) {
    const cx = i * ribW + ribW * 0.45;
    ctx.fillStyle = 'rgba(48, 18, 14, 0.65)';
    ctx.beginPath();
    ctx.arc(cx, seamY - 8, 2.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(218, 136, 110, 0.35)';
    ctx.beginPath();
    ctx.arc(cx - 0.6, seamY - 8.6, 1.0, 0, Math.PI * 2);
    ctx.fill();
  }

  return finalizeTexture(canvas, true);
}

/**
 * Weathered warm TF2 wood planks for shipping crates & barn accents.
 */
export function createWoodPlanksTexture(): THREE.CanvasTexture {
  const size = 512;
  const { canvas, ctx } = makeCanvas(size);
  const rand = createRng(54109);

  const plankCount = 6;
  const plankH = size / plankCount;
  const palette = ['#9b7048', '#8f643e', '#a47950', '#875e3a', '#966b43', '#9e744c'];

  for (let p = 0; p < plankCount; p++) {
    const y0 = p * plankH;
    ctx.fillStyle = palette[p % palette.length];
    ctx.fillRect(0, y0, size, plankH);

    // Subtle vertical gradient per plank
    const grad = ctx.createLinearGradient(0, y0, 0, y0 + plankH);
    grad.addColorStop(0, 'rgba(232, 194, 142, 0.14)');
    grad.addColorStop(0.5, 'rgba(0, 0, 0, 0)');
    grad.addColorStop(1, 'rgba(48, 28, 14, 0.18)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, y0, size, plankH);

    // Painterly wood grain streaks
    for (let g = 0; g < 18; g++) {
      const gy = y0 + 4 + rand() * (plankH - 8);
      ctx.strokeStyle =
        rand() > 0.45 ? 'rgba(66, 40, 20, 0.18)' : 'rgba(218, 178, 128, 0.14)';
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

    // Plank seam
    ctx.fillStyle = 'rgba(42, 24, 12, 0.72)';
    ctx.fillRect(0, y0, size, 3);

    // Vertical end-butt seam offset per plank + nail heads
    const jointX = ((p * 173 + 90) % (size - 64)) + 32;
    ctx.fillStyle = 'rgba(42, 24, 12, 0.55)';
    ctx.fillRect(jointX, y0, 2.5, plankH);

    for (const nx of [jointX - 10, jointX + 12]) {
      for (const ny of [y0 + 16, y0 + plankH - 16]) {
        ctx.fillStyle = 'rgba(38, 24, 16, 0.75)';
        ctx.beginPath();
        ctx.arc(nx, ny, 2.4, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  // Subtle crate border frame tint
  ctx.strokeStyle = 'rgba(52, 32, 16, 0.35)';
  ctx.lineWidth = 12;
  ctx.strokeRect(6, 6, size - 12, size - 12);

  return finalizeTexture(canvas, true);
}

/**
 * Classic TF2 industrial weathered yellow-black diagonal hazard stripes.
 */
export function createHazardStripesTexture(): THREE.CanvasTexture {
  const size = 256;
  const { canvas, ctx } = makeCanvas(size);
  const rand = createRng(77311);

  // Industrial warm mustard yellow base
  ctx.fillStyle = '#d49d2a';
  ctx.fillRect(0, 0, size, size);

  // Seamless 45-degree charcoal-black stripes (period = 64 px)
  ctx.fillStyle = '#262320';
  const period = 64;
  const stripeW = 30;
  for (let offset = -size; offset < size * 2; offset += period) {
    ctx.beginPath();
    ctx.moveTo(offset, 0);
    ctx.lineTo(offset + stripeW, 0);
    ctx.lineTo(offset + stripeW - size, size);
    ctx.lineTo(offset - size, size);
    ctx.closePath();
    ctx.fill();
  }

  // Subtle grime & paint wear
  for (let i = 0; i < 140; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 1 + rand() * 3.5;
    ctx.fillStyle = rand() > 0.5 ? 'rgba(65, 54, 42, 0.16)' : 'rgba(235, 198, 108, 0.12)';
    ctx.fillRect(x, y, r, r);
  }

  return finalizeTexture(canvas, true);
}

/**
 * Corrugated industrial shipping container panel.
 * Always use warm mustard/ochre or neutral slate tones — NEVER cobalt blue —
 * so BLU team enemies maintain crisp silhouette contrast across the arena.
 */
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

  // Top & bottom heavy steel container rails
  const railH = 42;
  ctx.fillStyle = shadowHex;
  ctx.fillRect(0, 0, size, railH);
  ctx.fillRect(0, size - railH, size, railH);
  ctx.fillStyle = highlightHex;
  ctx.fillRect(0, railH, size, 4);
  ctx.fillRect(0, size - railH - 4, size, 4);

  // Deep vertical trapezoidal container corrugations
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
    ctx.fillRect(x0, railH + 4, ribW + 0.5, size - (railH + 4) * 2);
  }

  // Subtle horizontal stenciled industrial band
  ctx.fillStyle = 'rgba(244, 232, 206, 0.16)';
  ctx.fillRect(28, size * 0.34, 140, 14);
  ctx.fillRect(28, size * 0.39, 86, 8);

  // Subtle dust weathering near lower rail
  const dust = ctx.createLinearGradient(0, size * 0.65, 0, size);
  dust.addColorStop(0, 'rgba(165, 128, 86, 0)');
  dust.addColorStop(1, 'rgba(155, 118, 78, 0.24)');
  ctx.fillStyle = dust;
  ctx.fillRect(0, size * 0.65, size, size * 0.35);

  // Light paint chips
  for (let i = 0; i < 90; i++) {
    const x = rand() * size;
    const y = rand() * size;
    ctx.fillStyle = 'rgba(48, 42, 36, 0.14)';
    ctx.fillRect(x, y, 2 + rand() * 5, 1 + rand() * 3);
  }

  return finalizeTexture(canvas, true);
}

/**
 * Brushed dark charcoal structural steel for barn columns, roof trusses, and edge trims.
 */
export function createDarkSteelTexture(): THREE.CanvasTexture {
  const size = 256;
  const { canvas, ctx } = makeCanvas(size);
  const rand = createRng(99103);

  ctx.fillStyle = '#47433f';
  ctx.fillRect(0, 0, size, size);

  for (let i = 0; i < 80; i++) {
    const y = rand() * size;
    ctx.strokeStyle = rand() > 0.5 ? 'rgba(98, 92, 86, 0.22)' : 'rgba(36, 33, 30, 0.24)';
    ctx.lineWidth = 1 + rand() * 2;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(size, y);
    ctx.stroke();
  }

  // Subtle seam & bolts
  ctx.fillStyle = 'rgba(24, 22, 20, 0.5)';
  ctx.fillRect(0, 0, size, 3);
  ctx.fillRect(0, size / 2, size, 2);

  for (let bx = 24; bx < size; bx += 48) {
    ctx.fillStyle = 'rgba(28, 26, 24, 0.65)';
    ctx.beginPath();
    ctx.arc(bx, 16, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(130, 124, 116, 0.35)';
    ctx.beginPath();
    ctx.arc(bx - 0.8, 15.2, 1.3, 0, Math.PI * 2);
    ctx.fill();
  }

  return finalizeTexture(canvas, true);
}

/**
 * Glowing central TF2 Capture Point emblem disc texture.
 * Circular alpha-masked metallic bezel + warm RED-amber capture ring + directional notches.
 */
export function createCapturePointEmblemTexture(): THREE.CanvasTexture {
  const size = 512;
  const { canvas, ctx } = makeCanvas(size);
  const cx = size / 2;
  const cy = size / 2;

  ctx.clearRect(0, 0, size, size);

  // Outer dark steel housing ring
  ctx.beginPath();
  ctx.arc(cx, cy, 244, 0, Math.PI * 2);
  ctx.fillStyle = '#3c3834';
  ctx.fill();

  // Inner brushed metallic plate
  const plateGrad = ctx.createRadialGradient(cx, cy, 30, cx, cy, 226);
  plateGrad.addColorStop(0, '#5a534c');
  plateGrad.addColorStop(0.75, '#47423d');
  plateGrad.addColorStop(1, '#322e2a');
  ctx.beginPath();
  ctx.arc(cx, cy, 226, 0, Math.PI * 2);
  ctx.fillStyle = plateGrad;
  ctx.fill();

  // Subtle radial hazard-tick bezel ring
  const ticks = 24;
  for (let i = 0; i < ticks; i++) {
    const a0 = (i / ticks) * Math.PI * 2;
    const a1 = ((i + 0.48) / ticks) * Math.PI * 2;
    ctx.beginPath();
    ctx.arc(cx, cy, 214, a0, a1);
    ctx.strokeStyle = i % 2 === 0 ? '#d29a2b' : '#2b2724';
    ctx.lineWidth = 10;
    ctx.stroke();
  }

  // Warm RED-gold glowing capture ring
  const ringGlow = ctx.createRadialGradient(cx, cy, 138, cx, cy, 198);
  ringGlow.addColorStop(0, 'rgba(232, 92, 52, 0.0)');
  ringGlow.addColorStop(0.45, 'rgba(235, 118, 56, 0.85)');
  ringGlow.addColorStop(0.65, 'rgba(255, 206, 118, 0.96)');
  ringGlow.addColorStop(0.85, 'rgba(214, 78, 42, 0.72)');
  ringGlow.addColorStop(1, 'rgba(214, 78, 42, 0.0)');
  ctx.beginPath();
  ctx.arc(cx, cy, 198, 0, Math.PI * 2);
  ctx.fillStyle = ringGlow;
  ctx.fill();

  // Crisp inner ring
  ctx.beginPath();
  ctx.arc(cx, cy, 168, 0, Math.PI * 2);
  ctx.strokeStyle = '#ffdf9e';
  ctx.lineWidth = 6;
  ctx.stroke();

  // TF2-inspired stylized 4-segment emblem in the center
  ctx.save();
  ctx.translate(cx, cy);
  for (let i = 0; i < 4; i++) {
    ctx.rotate(Math.PI / 2);
    ctx.beginPath();
    ctx.arc(0, 0, 118, 0.14, Math.PI / 2 - 0.14);
    ctx.arc(0, 0, 56, Math.PI / 2 - 0.18, 0.18, true);
    ctx.closePath();
    ctx.fillStyle = '#c84b31';
    ctx.fill();
    ctx.strokeStyle = '#f2b866';
    ctx.lineWidth = 3;
    ctx.stroke();
  }
  ctx.restore();

  // Glowing core hub
  const coreGrad = ctx.createRadialGradient(cx, cy, 4, cx, cy, 48);
  coreGrad.addColorStop(0, '#fff2cc');
  coreGrad.addColorStop(0.55, '#f09a43');
  coreGrad.addColorStop(1, '#a93c28');
  ctx.beginPath();
  ctx.arc(cx, cy, 46, 0, Math.PI * 2);
  ctx.fillStyle = coreGrad;
  ctx.fill();

  return finalizeTexture(canvas, false);
}

/**
 * Build the complete set of procedural TF2 arena textures.
 */
export function createArenaTextures(): ArenaTextureSet {
  const desertGround = createDesertGroundTexture();
  const concrete = createConcreteTexture();
  const redBarnMetal = createRedBarnMetalTexture();
  const woodPlanks = createWoodPlanksTexture();
  const hazardStripes = createHazardStripesTexture();
  const containerMustard = createContainerTexture('#b88936', '#8d6420', '#cfa04c', 4101);
  const containerSlate = createContainerTexture('#706c66', '#55524d', '#86827b', 4102);
  const darkSteel = createDarkSteelTexture();
  const capturePointEmblem = createCapturePointEmblemTexture();

  return {
    desertGround,
    concrete,
    redBarnMetal,
    woodPlanks,
    hazardStripes,
    containerMustard,
    containerSlate,
    darkSteel,
    capturePointEmblem,
    dispose() {
      desertGround.dispose();
      concrete.dispose();
      redBarnMetal.dispose();
      woodPlanks.dispose();
      hazardStripes.dispose();
      containerMustard.dispose();
      containerSlate.dispose();
      darkSteel.dispose();
      capturePointEmblem.dispose();
    },
  };
}
